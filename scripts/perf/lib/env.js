'use strict';

// 环境与提交信息。性能报告必须能定位到机器、系统、GPU/驱动、窗口尺寸、DPR、刷新率、电源状态、构建版本和数据集。
// 本模块只读，不修改系统状态。

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { ROOT, REAL_DB, QA_DIR, truncate, safeJsonParse } = require('./util');

function readPackageVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    return String(pkg.version || '');
  } catch (_e) {
    return '';
  }
}

function readBuildGitCommit() {
  const fromEnv = String(process.env.STELLAFLIX_BUILD_GIT_COMMIT || '').trim();
  if (fromEnv) return fromEnv;
  try {
    const { execFileSync } = require('child_process');
    const out = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8', timeout: 5000 });
    return String(out || '').trim();
  } catch (_e) {
    return '';
  }
}

function readBuildTime() {
  const fromEnv = String(process.env.STELLAFLIX_BUILD_TIME || '').trim();
  return fromEnv || '';
}

function fileExists(target) {
  try {
    return fs.existsSync(target) && fs.statSync(target).isFile();
  } catch (_e) {
    return false;
  }
}

function mediaResourcePresence() {
  const upRoot = path.join(ROOT, '_up_');
  return {
    mpvExe: fileExists(path.join(upRoot, 'mpv', 'mpv.exe')),
    ffmpegExe: fileExists(path.join(upRoot, 'ffmpeg', 'ffmpeg.exe')),
    ffprobeExe: fileExists(path.join(upRoot, 'ffmpeg', 'ffprobe.exe')),
    qbittorrentExe: fileExists(path.join(upRoot, 'resources', 'qbittorrent', 'qbittorrent.exe')),
    upRootExists: fs.existsSync(upRoot),
  };
}

function runPowerShellJson(scriptText, timeoutMs) {
  return new Promise((resolve) => {
    const tmp = path.join(QA_DIR, 'env-' + process.pid + '-' + Date.now() + '.ps1');
    try { fs.mkdirSync(QA_DIR, { recursive: true }); } catch (_e) { /* ignore */ }
    try {
      fs.writeFileSync(tmp, scriptText, 'utf8');
    } catch (_e) {
      resolve(null);
      return;
    }
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', tmp], {
      windowsHide: true,
      timeout: timeoutMs || 15000,
      maxBuffer: 2 * 1024 * 1024,
    }, (error, stdout) => {
      const text = String(stdout || '').replace(/^\uFEFF/, '').trim();
      const parsed = text ? safeJsonParse(text, null) : null;
      try { fs.unlinkSync(tmp); } catch (_e) { /* ignore */ }
      if (parsed) {
        resolve(parsed);
        return;
      }
      resolve({ error: String(error && error.message || 'POWERSHELL_FAILED').slice(0, 200) });
    });
  });
}

async function queryDisplayRefresh() {
  const script = [
    '$ErrorActionPreference = "SilentlyContinue"',
    '$rows = @()',
    'Get-CimInstance Win32_VideoController | ForEach-Object {',
    '  $rows += [ordered]@{',
    '    name = [string]$_.Name',
    '    currentRefreshRate = [int]$_.CurrentRefreshRate',
    '    minRefreshRate = [int]$_.MinRefreshRate',
    '    maxRefreshRate = [int]$_.MaxRefreshRate',
    '    videoModeDescription = [string]$_.VideoModeDescription',
    '    adapterRAMBytes = [uint64]($_.AdapterRAM)',
    '    driverVersion = [string]$_.DriverVersion',
    '    driverDate = [string]$_.DriverDate',
    '    videoProcessor = [string]$_.VideoProcessor',
    '    currentHorizontalResolution = [int]$_.CurrentHorizontalResolution',
    '    currentVerticalResolution = [int]$_.CurrentVerticalResolution',
    '    currentBitsPerPixel = [int]$_.CurrentBitsPerPixel',
    '  }',
    '}',
    '$battery = Get-CimInstance Win32_Battery',
    '$batteryInfo = if ($battery) { [ordered]@{ present = $true; status = [int]$battery.BatteryStatus; charge = [int]$battery.EstimatedChargeRemaining; name = [string]$battery.Name } } else { [ordered]@{ present = $false } }',
    '@{ controllers = $rows; battery = $batteryInfo } | ConvertTo-Json -Compress -Depth 5',
  ].join('\r\n');
  const result = await runPowerShellJson(script, 15000);
  if (!result || result.error) {
    return { controllers: [], battery: { present: false }, error: result && result.error ? truncate(result.error, 160) : '' };
  }
  return {
    controllers: Array.isArray(result.controllers) ? result.controllers : [],
    battery: result.battery || { present: false },
    error: '',
  };
}

async function captureEnvironment(options) {
  const opts = options || {};
  const app = opts.app || null;
  const screen = opts.screen || null;
  const win = opts.win || null;

  const cpus = os.cpus() || [];
  const displays = [];
  if (screen && typeof screen.getAllDisplays === 'function') {
    for (const d of screen.getAllDisplays()) {
      displays.push({
        id: Number(d.id),
        bounds: d.bounds,
        workArea: d.workArea,
        scaleFactor: Number(d.scaleFactor) || 1,
        rotation: Number(d.rotation) || 0,
        internal: !!d.internal,
        colorDepth: Number(d.colorDepth) || 0,
        touchSupport: d.touchSupport,
      });
    }
  }
  const primary = screen && typeof screen.getPrimaryDisplay === 'function' ? screen.getPrimaryDisplay() : null;

  let gpu = { featureStatus: null, basic: null, complete: null };
  if (app) {
    try { gpu.featureStatus = app.getGPUFeatureStatus(); } catch (_e) { /* ignore */ }
    try { gpu.basic = await app.getGPUInfo('basic'); } catch (_e) { /* ignore */ }
    try { gpu.complete = await app.getGPUInfo('complete'); } catch (_e) { /* ignore */ }
  }

  const refresh = await queryDisplayRefresh();

  let powerMonitor = null;
  if (app) {
    try {
      const pm = app.getPowerMonitor();
      powerMonitor = {
        onBatteryPower: !!pm.onBatteryPower,
        systemIdleTimeSeconds: Number(pm.getSystemIdleTime && pm.getSystemIdleTime()) || 0,
      };
    } catch (_e) {
      powerMonitor = { error: truncate(String(_e && _e.message || _e), 120) };
    }
  }

  const windowInfo = {
    width: 0,
    height: 0,
    opacity: null,
    minimized: null,
    visible: null,
    processId: null,
    url: '',
  };
  if (win) {
    try {
      const bounds = win.getBounds();
      windowInfo.width = bounds.width;
      windowInfo.height = bounds.height;
      windowInfo.opacity = Number(win.getOpacity());
      windowInfo.minimized = !!win.isMinimized();
      windowInfo.visible = !!win.isVisible();
      windowInfo.processId = win.webContents && win.webContents.getOSProcessId ? win.webContents.getOSProcessId() : null;
      windowInfo.url = String(win.webContents.getURL() || '');
    } catch (_e) {
      windowInfo.error = truncate(String(_e && _e.message || _e), 160);
    }
  }

  return {
    capturedAtEpochMs: Date.now(),
    capturedAt: new Date().toISOString(),
    host: {
      hostname: os.hostname(),
      platform: os.platform(),
      release: os.release(),
      version: os.version(),
      arch: os.arch(),
      uptimeSeconds: Math.round(os.uptime()),
    },
    cpu: {
      model: cpus.length ? String(cpus[0].model || '') : '',
      cores: cpus.length,
      speedMHz: cpus.length ? Number(cpus[0].speed) || 0 : 0,
    },
    memory: {
      totalBytes: os.totalmem(),
      freeBytes: os.freemem(),
    },
    electron: {
      version: process.versions.electron || '',
      chrome: process.versions.chrome || '',
      node: process.versions.node || '',
      v8: process.versions.v8 || '',
    },
    app: {
      name: 'Stellaflix',
      version: readPackageVersion(),
      buildGitCommit: readBuildGitCommit(),
      buildTime: readBuildTime(),
      buildType: String(process.env.STELLAFLIX_BUILD_TYPE || 'npm-start-dev'),
    },
    gpu,
    displays,
    primaryDisplay: primary ? {
      id: Number(primary.id),
      bounds: primary.bounds,
      scaleFactor: Number(primary.scaleFactor) || 1,
      rotation: Number(primary.rotation) || 0,
      internal: !!primary.internal,
    } : null,
    refresh: refresh,
    power: Object.assign({ onBatteryPower: null, systemIdleTimeSeconds: null }, powerMonitor || {}),
    mediaResources: mediaResourcePresence(),
    realLibrary: {
      path: REAL_DB,
      exists: fileExists(REAL_DB),
      bytes: fileExists(REAL_DB) ? fs.statSync(REAL_DB).size : 0,
    },
    qaChannel: {
      hidden: process.env.STELLAFLIX_STARTUP_QA_HIDDEN === '1',
      userData: process.env.STELLAFLIX_STARTUP_QA_USER_DATA || process.env.STELLAFLIX_USER_DATA || '',
      serverPort: Number(process.env.STELLAFLIX_QA_SERVER_PORT) || 0,
      exitAfterMs: Number(process.env.STELLAFLIX_STARTUP_QA_EXIT_MS) || 0,
    },
    window: windowInfo,
    caveats: [
      'QA 离屏通道窗口 opacity=0，仍参与合成与 RAF；GPU/合成数值可能与可见窗口存在小幅差异。',
      '单机器基线，仅作同机前后对比；D2 建议的低配/高刷双机数据未覆盖。',
    ],
  };
}

module.exports = {
  captureEnvironment,
  queryDisplayRefresh,
  mediaResourcePresence,
  readBuildGitCommit,
  readPackageVersion,
};
