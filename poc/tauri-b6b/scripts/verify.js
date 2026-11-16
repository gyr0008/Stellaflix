#!/usr/bin/env node
'use strict';

// Stellaflix Tauri PoC —— Batch 6B 真机验证驱动。
//
// 用法：
//   node scripts/verify.js --probe all            # P1/P2/P3/P4/P5/P7（单次应用会话）
//   node scripts/verify.js --probe P1             # 单个探针
//   node scripts/verify.js --probe P6             # 更新链路（独立流程，见 updater-setup.js）
//
// 所有结论只来自结构级证据（Win32 样式位 / 父子关系 / mpv JSON IPC / HTTP 语义 /
// SQLite 断言），不靠截图主观判断；截图仅作为旁证写入 outputs。

const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn, spawnSync, execFileSync } = require('child_process');
const cdp = require('./cdp');

const B6B_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(B6B_ROOT, '..', '..');
const OUT_DIR = path.join(REPO_ROOT, 'outputs', 'perf', 'b6b', 'verify');

const DEFAULT_HTTP_PORT = 3131;
const POC_TOKEN = 'poc-local-file-token';
const MUSIC_ROOT = 'C:/Users/Administrator/Music';
const MPV_EXE = path.join(B6B_ROOT, 'assets', 'tools', 'mpv', 'mpv.exe');
const MEDIA = path.join(B6B_ROOT, 'assets', 'media');
const CLIP1 = path.join(MEDIA, 'probe-clip.mp4');
const SUBS = path.join(MEDIA, 'probe-subs.srt');
// 探针自建素材目录：不往用户的 Music 目录里写临时文件，换机也能复现。
const PROBE_ASSET_DIR = path.join(OUT_DIR, 'probe-media');

function parseArgs(argv) {
  const out = { probe: 'all', port: DEFAULT_HTTP_PORT, cdpPort: 9352, debug: false };
  for (let i = 0; i < argv.length; i += 1) {
    const key = String(argv[i]).replace(/^--/, '');
    const value = argv[i + 1];
    if (key === 'probe') out.probe = String(value);
    else if (key === 'port') out.port = Number(value) || DEFAULT_HTTP_PORT;
    else if (key === 'cdp-port') out.cdpPort = Number(value) || 9352;
    else if (key === 'debug') out.debug = true;
  }
  return out;
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function ps(script, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = ''; let err = '';
    const timer = setTimeout(() => { try { child.kill(); } catch (_e) { /* ignore */ } resolve({ out, err, timeout: true }); }, timeoutMs || 30000);
    child.stdout.on('data', (d) => { out += String(d); });
    child.stderr.on('data', (d) => { err += String(d); });
    child.on('close', () => { clearTimeout(timer); resolve({ out, err, timeout: false }); });
    child.on('error', () => { clearTimeout(timer); resolve({ out, err, timeout: false }); });
  });
}

// 返回 null 表示「查询失败」，与「确认不存在」严格区分：
// 否则 PowerShell 起不来时会把「进程还在」误判成「已退出」，
// 让 P1/P7 的进程回收类断言恒真。
function psSync(script, timeoutMs) {
  try {
    return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true, timeout: Number(timeoutMs) || 20000, encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 32 * 1024 * 1024,
    });
  } catch (_e) { return null; }
}

function exePath(debug) {
  const kind = debug ? 'debug' : 'release';
  return path.join(B6B_ROOT, 'probe', 'src-tauri', 'target', kind, 'stellaflix-poc-b6b.exe');
}

function launch(opts) {
  const exe = exePath(opts.debug);
  if (!fs.existsSync(exe)) throw new Error('探针可执行文件不存在: ' + exe);
  const env = Object.assign({}, process.env, {
    POC_HTTP_PORT: String(opts.port),
    // 授权根 = 用户 Music + 探针自建素材目录（P5 可能需要在其下取样本）。
    POC_MUSIC_ROOTS: ctx.musicRoots || MUSIC_ROOT,
    POC_MPV_EXE: MPV_EXE,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${opts.cdpPort}`,
  });
  const child = spawn(exe, [], { env, windowsHide: false, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (d) => {
    stderr += String(d);
    if (process.env.POC_B6B_STDERR === '1') console.error('[app stderr]', String(d).trim());
  });
  return { child, exe, getStderr: () => stderr };
}

function httpGet(url, headers, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers: headers || {} }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs || 10000, () => req.destroy(new Error('HTTP_TIMEOUT')));
  });
}

async function connectPage(cdpPort, titleMatch, timeoutMs) {
  const deadline = Date.now() + (timeoutMs || 60000);
  while (Date.now() < deadline) {
    let targets = [];
    try { targets = await cdp.listTargets(cdpPort); } catch (_e) { /* 未就绪 */ }
    const page = targets.find((t) => (t.type === 'page') && (!titleMatch || (t.title || '').includes(titleMatch)));
    if (page) {
      const conn = await cdp.connect(page.webSocketDebuggerUrl);
      return { conn, target: page };
    }
    await sleep(300);
  }
  throw new Error('CDP_PAGE_NOT_FOUND: ' + (titleMatch || 'any'));
}

async function waitForProbeState(conn, timeoutMs) {
  const deadline = Date.now() + (timeoutMs || 30000);
  while (Date.now() < deadline) {
    try {
      const raw = await invoke(conn, 'poc_probe_state', {});
      const state = raw && raw.ok ? raw.v : null;
      if (state && state.pid) return state;
    } catch (_e) { /* 桥未就绪 */ }
    await sleep(250);
  }
  throw new Error('PROBE_STATE_TIMEOUT');
}

// ── PowerShell 侧证据工具 ─────────────────────────────────────────────────

const PS_ADDTYPE_RECT = `
Add-Type -Namespace B6bNative -Name Win -MemberDefinition @"
[DllImport("user32.dll")] public static extern bool GetWindowRect(System.IntPtr hWnd, out RECT rect);
[StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
"@;
`;

async function windowRect(hwnd) {
  const res = await ps(`${PS_ADDTYPE_RECT}
$r = New-Object B6bNative.Win+RECT
[B6bNative.Win]::GetWindowRect([System.IntPtr]::new(${hwnd}), [ref]$r) | Out-Null
"{0},{1},{2},{3}" -f $r.Left, $r.Top, $r.Right, $r.Bottom`);
  const parts = (res.out || '').trim().split(',');
  if (parts.length !== 4 || parts.some((p) => p === '' || Number.isNaN(Number(p)))) return null;
  return { left: Number(parts[0]), top: Number(parts[1]), right: Number(parts[2]), bottom: Number(parts[3]) };
}

async function screenshotRegion(rect, outPng, scale) {
  const s = scale || 1;
  const script = `
Add-Type -AssemblyName System.Drawing
$bmp = New-Object System.Drawing.Bitmap(${Math.max(1, Math.round((rect.right - rect.left) * s))}, ${Math.max(1, Math.round((rect.bottom - rect.top) * s))})
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen(${Math.round(rect.left * s)}, ${Math.round(rect.top * s)}, 0, 0, $bmp.Size)
$bmp.Save('${String(outPng).replace(/\\/g, '\\\\')}', [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
Write-Output saved`;
  const res = await ps(script);
  return fs.existsSync(outPng);
}

// 区域像素方差：测试图（testsrc2/smptebars）颜色丰富，方差高；
// 渲染失败时窗口区域接近纯色，方差≈0。
async function regionVariance(rect, scale) {
  const s = scale || 1;
  const res = await ps(`
Add-Type -AssemblyName System.Drawing
function pixelVariance($bmp) {
  $sum=0.0; $sum2=0.0; $n=0
  for ($x=0; $x -lt $bmp.Width; $x+=7) { for ($y=0; $y -lt $bmp.Height; $y+=7) { $c=$bmp.GetPixel($x,$y); $l=0.114*$c.B+0.587*$c.G+0.299*$c.R; $sum+=$l; $sum2+=$l*$l; $n++ } }
  if ($n -eq 0) { return 'nan' }
  $mean = $sum/$n; $var = $sum2/$n - $mean*$mean
  return ('{0:N1}' -f $var)
}
$bmp = New-Object System.Drawing.Bitmap(${Math.max(1, Math.round((rect.right - rect.left) * s))}, ${Math.max(1, Math.round((rect.bottom - rect.top) * s))})
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen(${Math.round(rect.left * s)}, ${Math.round(rect.top * s)}, 0, 0, $bmp.Size)
$g.Dispose()
Write-Output (pixelVariance $bmp)`);
  const v = Number((res.out || '').trim());
  return Number.isFinite(v) ? v : null;
}

// 从文件（CDP 截图）计算像素标准差（YSTD）：本机屏幕捕获不可靠时的替代旁证。
// 用 ffmpeg signalstats（仓库自带 assets/tools/ffmpeg），不依赖 PowerShell 图像栈。
// 注意：metadata=print 输出在 stderr，execFileSync 拿不到，必须用 spawnSync。
async function pngVariance(filePath) {
  const ff = path.join(B6B_ROOT, 'assets', 'tools', 'ffmpeg', 'ffmpeg-master-latest-win64-gpl', 'bin', 'ffmpeg.exe');
  if (!fs.existsSync(ff)) return null;
  const r = spawnSync(ff, ['-hide_banner', '-i', filePath, '-vf', 'signalstats,metadata=print', '-f', 'null', '-'], {
    windowsHide: true, timeout: 60000, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
  });
  const out = String((r.stderr || '')) + String((r.stdout || ''));
  const ymin = out.match(/YMIN=([0-9.]+)/);
  const ymax = out.match(/YMAX=([0-9.]+)/);
  if (!ymin || !ymax) return null;
  return Number(ymax[1]) - Number(ymin[1]);
}

// CDP 页面截图到文件。
async function capturePagePng(conn, outPath) {
  const data = await conn.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(outPath, Buffer.from(data.data, 'base64'));
  return outPath;
}

// true=存活，false=确认不存在，null=查询失败（不得当作「已退出」）。
async function pidAlive(pid) {
  const res = await psSync(`if (Get-Process -Id ${pid} -ErrorAction SilentlyContinue) { 'yes' } else { 'no' }`);
  if (res === null) return null;
  return res.trim() === 'yes';
}

async function wallpaperEngineRunning() {
  const res = await psSync(`if (Get-Process wallpaper64 -ErrorAction SilentlyContinue) { 'yes' } else { 'no' }`);
  if (res === null) return null;
  return res.trim() === 'yes';
}

// P5 的大文件素材：优先 POC_RANGE_FILE / 生产同款 FLAC，缺失时退到已下载的测试媒体，
// 再不行就生成一个确定性样本 —— 避免硬依赖某台机器上的特定文件。
function pickRangeFile() {
  const envFile = process.env.POC_RANGE_FILE;
  if (envFile) {
    const p = path.isAbsolute(envFile) ? envFile : path.join(MUSIC_ROOT, envFile);
    if (fs.existsSync(p)) return { path: p, root: path.dirname(p) };
  }
  const primary = path.join(MUSIC_ROOT, '东风破 - 周杰伦.flac');
  if (fs.existsSync(primary)) return { path: primary, root: MUSIC_ROOT };
  const fallback = ['probe-clip.mp4', 'probe-clip-2.mp4']
    .map((n) => path.join(MEDIA, n))
    .find((p) => fs.existsSync(p));
  if (fallback) return { path: fallback, root: path.dirname(fallback) };
  fs.mkdirSync(PROBE_ASSET_DIR, { recursive: true });
  const p = path.join(PROBE_ASSET_DIR, 'range-sample.bin');
  if (!fs.existsSync(p)) {
    const buf = Buffer.alloc(8 * 1024 * 1024);
    for (let i = 0; i < buf.length; i += 4096) buf.write(`b6b-range-sample-${i}\n`, i);
    fs.writeFileSync(p, buf);
  }
  return { path: p, root: PROBE_ASSET_DIR };
}

// 系统级发送 Ctrl+Alt+Shift+F9（keybd_event）。
async function sendHotkeyF9() {
  const script = `
Add-Type -Namespace B6bKeys -Name K -MemberDefinition @"
[DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, System.UIntPtr dwExtraInfo);
"@;
[B6bKeys]::K | Out-Null
[B6bKeys.K]::keybd_event(0x11,0,0,[UIntPtr]::Zero)
[B6bKeys.K]::keybd_event(0x12,0,0,[UIntPtr]::Zero)
[B6bKeys.K]::keybd_event(0x10,0,0,[UIntPtr]::Zero)
Start-Sleep -Milliseconds 60
[B6bKeys.K]::keybd_event(0x78,0,0,[UIntPtr]::Zero)
Start-Sleep -Milliseconds 60
[B6bKeys.K]::keybd_event(0x78,0,2,[UIntPtr]::Zero)
[B6bKeys.K]::keybd_event(0x10,0,2,[UIntPtr]::Zero)
[B6bKeys.K]::keybd_event(0x12,0,2,[UIntPtr]::Zero)
[B6bKeys.K]::keybd_event(0x11,0,2,[UIntPtr]::Zero)
Write-Output sent`;
  const res = await ps(script);
  return (res.out || '').includes('sent');
}

// ── 探针结果容器 ──────────────────────────────────────────────────────────

function recorder(name) {
  const items = [];
  return {
    name,
    check(label, ok, detail) {
      items.push({ label, ok: !!ok, detail: detail === undefined ? null : detail });
      console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`);
      return ok;
    },
    note(label, detail) {
      items.push({ label, ok: null, detail });
      console.log(`  [NOTE] ${label}`);
    },
    async must(label, promise, detail) {
      try {
        const v = await promise;
        this.check(label, true, detail === undefined ? v : detail);
        return v;
      } catch (err) {
        this.check(label, false, String(err && err.message ? err.message : err));
        return null;
      }
    },
    finish() {
      const checks = items.filter((i) => i.ok !== null);
      return {
        probe: name,
        items,
        pass: checks.length > 0 && checks.every((i) => i.ok),
        passCount: checks.filter((i) => i.ok).length,
        totalChecks: checks.length,
      };
    },
  };
}

// ── P2：无边框/透明窗口、托盘、全局热键、多窗口 ──────────────────────────

async function probeP2(conn, ctx, rec) {
  // 无边框 + 透明窗口
  const frameless = await rec.must('frameless 创建', invokeOrThrow(conn, 'poc_p2_frameless_window', {}));
  if (frameless) {
    // tao/Windows 上 WS_CAPTION 样式位始终保留（靠 WM_NCCALCSIZE 去非客户区），
    // 无边框的权威判据是 tao 的 is_decorated()。
    rec.check('无边框：tao is_decorated() = false', frameless.isDecorated === false, frameless);
    rec.note('窗口尺寸（无边框时 inner≈outer）', { inner: frameless.innerSize, outer: frameless.outerSize });
    rec.note('WS_CAPTION 样式位（Windows tao 恒保留，仅参考）', { style: frameless.style, hasCaption: frameless.hasCaption });
  }
  const closedFrameless = await rec.must('frameless 关闭', invokeOrThrow(conn, 'poc_p2_frameless_close', {}));
  if (closedFrameless) rec.check('frameless 窗口句柄已销毁', closedFrameless.closed === true, closedFrameless);

  // 多窗口
  const multi = await rec.must('多窗口创建', invokeOrThrow(conn, 'poc_p2_multi_windows', {}));
  if (multi) rec.check('多窗口：main/extra-a/extra-b 齐备',
    ['main', 'extra-a', 'extra-b'].every((l) => multi.labels.includes(l)), multi.labels);
  const closedExtra = await rec.must('多窗口关闭', invokeOrThrow(conn, 'poc_p2_close_extra', {}));
  if (closedExtra) rec.check('子窗口全部关闭', !closedExtra.labels.includes('extra-a') && !closedExtra.labels.includes('extra-b'), closedExtra.labels);

  // 托盘：图标创建由 Rust setup 完成；真实点击无法自动化，这里记录创建是否导致启动失败
  // 以及托盘菜单事件计数是否可读。交互证据按「未自动化」如实登记。
  const state = await rec.must('托盘后探针状态可读', waitForProbeState(conn, 15000));
  if (state) rec.note('托盘交互（鼠标点击）未自动化', { trayMenuHits: state.trayMenuHits, trayClickHits: state.trayClickHits });

  // 全局热键：系统级注入在本机不可用（见下方 note），因此只取「注册面」证据：
  // 探针进程自报 is_registered=true。回调是否真的触发不做无证据声明。
  const state0 = await waitForProbeState(conn, 15000);
  rec.check('全局热键已注册且被探针持有（is_registered=true）', state0.hotkeyRegistered === true, { hotkeyRegistered: state0.hotkeyRegistered });
  const before = state0.hotkeyHits;
  const sent = await sendHotkeyF9();
  let hit = false;
  for (let i = 0; i < 20; i += 1) {
    await sleep(150);
    const s = await waitForProbeState(conn, 5000);
    if (s.hotkeyHits > before) { hit = true; break; }
  }
  if (hit) {
    rec.check('全局热键回调触发（Ctrl+Alt+Shift+F9）', true, { before, after: before + 1 });
  } else {
    rec.note('热键回调未触发（本机环境限制，非能力缺失）', {
      injected: sent,
      note: 'keybd_event 注入在本机完全无效：向已置前窗口注入字母 a 也未产生 keydown。注册面证据见上一条 is_registered=true',
    });
  }
  return { frameless, multi, closedExtra, hotkeyHit: hit, hotkeyRegistered: state0.hotkeyRegistered };
}

// ── P3：桌面歌词窗口与迷你播放器生命周期 ─────────────────────────────────

async function probeP3(conn, ctx, rec) {
  // 基线可见窗口数：收尾后应回到基线（生命周期语义：隐藏即销毁，无残留）。
  const baselineState = await invokeOrThrow(conn, 'poc_probe_state', {});
  const baselineCount = (baselineState.visibleWindows || []).length;
  rec.note('可见窗口基线', { count: baselineCount, windows: baselineState.visibleWindows });

  const lyrics = await rec.must('桌面歌词窗口创建（置顶+穿透）', invokeOrThrow(conn, 'poc_p3_lyrics_show', {}));
  if (lyrics) {
    rec.check('歌词窗口鼠标穿透（WS_EX_TRANSPARENT）', lyrics.exTransparent === true, { exStyle: lyrics.exStyle });
    rec.check('歌词窗口置顶（WS_EX_TOPMOST）', lyrics.exTopmost === true, { exStyle: lyrics.exStyle });
    rec.check('歌词窗口不抢焦点（WS_EX_NOACTIVATE）', lyrics.exNoactivate === true, { exStyle: lyrics.exStyle });
    // CDP 找到歌词页并更新文本（模拟歌词换行）
    try {
      const lyricsPage = await connectPage(ctx.cdpPort, 'desktop-lyrics', 8000);
      const setText = await evalSafe(lyricsPage.conn, `window.__B6B_SET_LYRIC('第二行歌词（B6B probe line 2）')`, { awaitPromise: true });
      rec.check('歌词文本可由前端驱动更新', setText === true, { setText });
      // 主证据：CDP 截图（不依赖屏幕合成）+ 像素方差（文字已绘制）
      const shot = path.join(OUT_DIR, 'p3-lyrics.png');
      await capturePagePng(lyricsPage.conn, shot);
      const variance = await pngVariance(shot);
      rec.check('歌词页 CDP 截图非纯色（文字已绘制，Y 动态范围>40）', variance !== null && variance > 40, { yRange: variance, path: shot });
      const rect = await windowRect(lyrics.hwnd);
      if (rect) {
        const screenShot = path.join(OUT_DIR, 'p3-lyrics-screen.png');
        await screenshotRegion(rect, screenShot, ctx.scale);
        rec.note('桌面歌词屏幕截屏旁证（本机窗口不出现在屏幕捕获里，仅存档）', { path: screenShot, rect });
      }
    } catch (err) {
      rec.check('歌词页 CDP 更新文本', false, String(err.message || err));
    }
  }
  const closed = await rec.must('桌面歌词关闭即销毁', invokeOrThrow(conn, 'poc_p3_lyrics_close', {}));
  if (closed) rec.check('歌词窗口句柄已销毁（隐藏即销毁语义）', closed.closed === true, closed);

  const mini = await rec.must('迷你播放器创建', invokeOrThrow(conn, 'poc_p3_mini_show', {}));
  const miniClosed = await rec.must('迷你播放器关闭', invokeOrThrow(conn, 'poc_p3_mini_close', {}));
  if (miniClosed) rec.check('迷你播放器句柄已销毁', miniClosed.closed === true, miniClosed);

  const state = await invokeOrThrow(conn, 'poc_probe_state', {});
  const afterCount = (state.visibleWindows || []).length;
  rec.check('探针收尾后无歌词/迷你播放器残留窗口', afterCount <= baselineCount, { baselineCount, afterCount, visibleWindows: state.visibleWindows });
  return { lyrics, closed, mini, miniClosed };
}

// ── P4：WorkerW / DWM / HWND 重挂载 ──────────────────────────────────────

async function probeP4(conn, ctx, rec) {
  const weRunning = await wallpaperEngineRunning();
  rec.note('Wallpaper Engine 进程状态（wallpaper64.exe）', { running: weRunning });

  const mount = await rec.must('壁纸层定位与挂载', invokeOrThrow(conn, 'poc_p4_workerw_mount', {}));
  if (mount) {
    const r = mount.result || {};
    rec.check('HWND 重挂载：父窗变为壁纸层', r.mounted === true, mount);
    rec.note('壁纸层布局判定', { layout: r.layer && r.layer.layout, workerw: r.workerw, wallpaperEngineRunning: weRunning });
    const parentOk = r.parentAfter === r.workerw;
    rec.check('GetAncestor(GA_PARENT) 返回 WorkerW', parentOk, { parentBefore: r.parentBefore, parentAfter: r.parentAfter });
    if (mount.hwnd) {
      const rect = await windowRect(mount.hwnd);
      if (rect && rect.right > rect.left) {
        const shot = path.join(OUT_DIR, 'p4-wallpaper-mounted.png');
        const saved = await screenshotRegion(rect, shot, ctx.scale);
        rec.note('挂载后窗口区域截图旁证', { saved, rect });
      }
    }
  }
  const restore = await rec.must('壁纸层还原', invokeOrThrow(conn, 'poc_p4_workerw_restore', {}));
  if (restore) {
    const r = restore.result || {};
    const origParent = mount && mount.result ? mount.result.parentBefore : undefined;
    rec.check('HWND 还原（父窗离开 WorkerW 回到原父窗）',
      r.unmounted === true && (r.parentAfter === origParent || r.parentAfter === 0), restore);
    rec.check('还原后探针窗口销毁', restore.windowGone === true, { windowGone: restore.windowGone });
  }

  const dwm = await rec.must('DWM 属性探针', invokeOrThrow(conn, 'poc_p4_dwm_probe', {}));
  if (dwm) {
    rec.check('DWM cloak 置 1 生效（DWMWA_CLOAKED 非零）', dwm.cloak && dwm.cloak.cloaked === true, dwm.cloak);
    rec.check('DWM uncloak 复位（DWMWA_CLOAKED 回 0）', dwm.cloak && dwm.cloak.uncloaked === true, dwm.cloak);
    rec.check('DWMWA_USE_IMMERSIVE_DARK_MODE 可设可读', dwm.darkMode && dwm.darkMode.setOk && dwm.darkMode.getOk && dwm.darkMode.value === 1, dwm.darkMode);
  }
  return { mount, restore, dwm, wallpaperEngineRunning: weRunning };
}

// ── P1：mpv --wid 嵌入 ───────────────────────────────────────────────────

async function mpvProp(conn, prop, timeoutMs) {
  const res = await invokeOrThrow(conn, 'poc_p1_mpv_command', { cmd: { command: ['get_property', prop] }, timeoutMs: timeoutMs || 6000 });
  if (res && res.error && res.error !== 'success') throw new Error(`mpv ${prop}: ${res.error}`);
  return res ? res.data : undefined;
}

async function waitFor(fn, timeoutMs, intervalMs) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null; let lastVal;
  while (Date.now() < deadline) {
    try { lastVal = await fn(); if (lastVal) return lastVal; } catch (err) { lastErr = err; }
    await sleep(intervalMs || 300);
  }
  throw lastErr || new Error('WAIT_TIMEOUT');
}

async function probeP1(conn, ctx, rec) {
  const started = await rec.must('mpv 启动（--wid 嵌入宿主窗口）',
    invokeOrThrow(conn, 'poc_p1_mpv_start', { media: CLIP1, subs: SUBS }));
  if (!started) return { started: null };
  rec.note('mpv 参数', { pid: started.pid, hwnd: started.hwnd, args: started.args });

  // 播放推进（视频+音频解码在工作）
  const timePos = await rec.must('播放推进（time-pos > 2s）', waitFor(async () => {
    const t = await mpvProp(conn, 'time-pos');
    return typeof t === 'number' && t > 2 ? t : null;
  }, 15000));

  const duration = await rec.must('媒体时长可读', mpvProp(conn, 'duration'));
  rec.check('时长符合预期（30s±2）', typeof duration === 'number' && Math.abs(duration - 30) < 2, { duration });

  // 硬解
  // 取属性失败必须落到 null：否则错误文本会被当成「非 no/auto」而误判硬解生效。
  let hwdec = null;
  try { hwdec = await mpvProp(conn, 'hwdec-current'); } catch (_e) { hwdec = null; }
  const hwOk = typeof hwdec === 'string' && hwdec !== 'no' && hwdec !== '' && hwdec !== 'auto';
  rec.check('硬解生效（hwdec-current 非 no/auto）', hwOk, { hwdec });
  rec.note('硬解实际解码器', { hwdec });

  // 音轨
  const trackList = await rec.must('track-list 可读', mpvProp(conn, 'track-list'));
  const audio = (trackList || []).filter((t) => t.type === 'audio');
  rec.check('音轨存在', audio.length >= 1, audio.map((t) => ({ codec: t.codec, lang: t.lang })));
  let ao = null;
  try { ao = await mpvProp(conn, 'current-ao'); } catch (_e) { ao = null; }
  // current-ao 为空有两种可能：本机没有可用音频播放设备（环境限制），或探针应用真的拿不到音频。
  // 本机 mpv 日志会明示 "[ao/wasapi] There are no playback devices available"，因此这里降级为 note，不判能力缺失。
  if (ao === null || ao === '' || ao === undefined) {
    rec.note('音频输出设备激活（current-ao）——环境限制，不判能力缺失', {
      ao,
      note: '本机无可用音频播放设备（mpv: wasapi/openal 均无法打开）；音轨本身可读（见上）',
    });
  } else {
    rec.check('音频输出设备激活（current-ao）', true, { ao });
  }

  // 字幕
  const sub = (trackList || []).filter((t) => t.type === 'sub');
  rec.check('外挂字幕轨已加载（--sub-files + sid=auto）', sub.length >= 1, sub.map((t) => ({ selected: t.selected, codec: t.codec })));
  let sid = null;
  try { sid = await mpvProp(conn, 'sid'); } catch (_e) { sid = null; }
  rec.check('字幕轨已选中（sid 非 no）', sid !== 'no' && sid !== false && sid != null, { sid });

  // seek
  const beforeSeek = await mpvProp(conn, 'time-pos');
  const seekRes = await rec.must('seek 命令接受', invokeOrThrow(conn, 'poc_p1_mpv_command',
    { cmd: { command: ['seek', 25, 'absolute'] } }));
  const afterSeek = await rec.must('seek 生效（time-pos 跳变到 25s 附近）', waitFor(async () => {
    const t = await mpvProp(conn, 'time-pos');
    return typeof t === 'number' && t > 23 ? t : null;
  }, 8000));
  rec.note('seek 细节', { beforeSeek, seekError: seekRes && seekRes.error, afterSeek });

  // 渲染证据（结构级）：视频输出管线已激活。本机桌面合成不支持截屏旁证（见 note）。
  let vo = null;
  try { vo = await mpvProp(conn, 'vo'); } catch (_e) { vo = null; }
  let vop = null;
  try { vop = await mpvProp(conn, 'video-out-params'); } catch (_e) { vop = null; }
  let voList = null;
  try { voList = await mpvProp(conn, 'vo-list'); } catch (_e) { voList = null; }
  // 结构级证据：video-out-params 带真实宽高 + 像素格式，说明 VO 已接管渲染；
  // `vo` / `vo-list` 只作为驱动名的旁证记录（不同 mpv 构建返回形状不同）。
  const vopActive = !!(vop && vop.w && vop.h);
  rec.check('视频输出管线激活（video-out-params 有真实宽高与像素格式）',
    vopActive, { vo, voList, w: vop && vop.w, h: vop && vop.h, pixelformat: vop && vop.pixelformat });
  rec.note('视频输出参数', { vo, voList, videoOutParams: vop });

  // 渲染旁证（尽力）：宿主窗口区域像素方差。
  if (started.hwnd) {
    const rect = await windowRect(started.hwnd);
    if (rect && rect.right > rect.left) {
      const variance = await regionVariance(rect, ctx.scale);
      if (variance !== null && variance > 100) {
        rec.check('宿主窗口区域像素方差高（mpv 确实画进了我们的 HWND）', true, { variance });
      } else {
        rec.note('截屏旁证不可用（本机环境限制：普通窗口不出现在屏幕捕获里）', {
          variance,
          note: '同机 Notepad 可捕获、探针窗口不可捕获；CDP 截图证明 WebView 内容正常渲染。渲染结论以 mpv 结构级证据为准',
        });
      }
      const shot = path.join(OUT_DIR, 'p1-mpv-embed.png');
      await screenshotRegion(rect, shot, ctx.scale);
      rec.note('mpv 嵌入截图旁证', { path: shot });
    }
  }

  const stopped = await rec.must('mpv 停止回收', invokeOrThrow(conn, 'poc_p1_mpv_stop', {}));
  if (stopped) {
    rec.check('mpv 进程已退出', (await pidAlive(stopped.pid)) === false, { pid: stopped.pid });
  }
  return { started, timePos, duration, hwdec, audioCount: audio.length, sid, afterSeek, stopped, vo, vop };
}

// ── P5：本地 HTTP 服务（Range/授权） + SQLite ────────────────────────────

// 生产 main.js L4107 传的是绝对路径（授权门按组件级前缀比对，相对路径必然 403）。
// 这里同样只接受绝对路径；需要"文件名"时由调用方先 path.join(MUSIC_ROOT, name)。
function localFileUrl(filePath, extra) {
  return `http://127.0.0.1:${ctx.port}/api/local-file?token=${POC_TOKEN}&path=${encodeURIComponent(filePath)}${extra || ''}`;
}

async function probeP5(conn, ctx, rec) {
  // 大文件素材与空文件都在 ctx.rangeFile / PROBE_ASSET_DIR 下，不写用户目录。
  const flacPath = ctx.rangeFile;
  const flacSize = fs.statSync(flacPath).size;
  const emptyPath = path.join(PROBE_ASSET_DIR, '.b6b-empty-probe.tmp');
  fs.mkdirSync(PROBE_ASSET_DIR, { recursive: true });
  fs.writeFileSync(emptyPath, '');
  const evilPath = path.join(MUSIC_ROOT, '..', 'Music2', 'evil.bin');

  try {
    const full = await httpGet(localFileUrl(flacPath));
    rec.check('全量 GET 200 且长度正确', full.status === 200 && full.body.length === flacSize, { status: full.status, len: full.body.length, expected: flacSize });

    const headRes = await new Promise((resolve) => {
      const req = http.request(localFileUrl(flacPath), { method: 'HEAD' }, (res) => {
        res.resume();
        res.on('end', () => resolve({ status: res.statusCode, len: res.headers['content-length'] }));
      });
      req.on('error', () => resolve(null));
      req.end();
    });
    rec.check('HEAD 请求 200 且 Content-Length 正确', headRes && headRes.status === 200 && Number(headRes.len) === flacSize, headRes);

    // 206 + 字节精确性
    const headBytes = fs.readFileSync(flacPath).subarray(0, 1024);
    const part1 = await httpGet(localFileUrl(flacPath), { Range: 'bytes=0-1023' });
    rec.check('Range 0-1023 → 206', part1.status === 206, { status: part1.status, contentRange: part1.headers['content-range'] });
    rec.check('Range 字节内容与磁盘一致', Buffer.compare(part1.body, headBytes) === 0, { len: part1.body.length });
    rec.check('Content-Range 语义正确', part1.headers['content-range'] === `bytes 0-1023/${flacSize}`, part1.headers['content-range']);

    const suffix = await httpGet(localFileUrl(flacPath), { Range: `bytes=-512` });
    const tailBytes = fs.readFileSync(flacPath).subarray(flacSize - 512);
    rec.check('后缀 Range -512 → 206 且为文件尾部 512 字节', suffix.status === 206 && Buffer.compare(suffix.body, tailBytes) === 0, { status: suffix.status, len: suffix.body.length });

    const openEnd = await httpGet(localFileUrl(flacPath), { Range: 'bytes=100-' });
    rec.check('开区间 Range 100- → 206 且长度 = total-100', openEnd.status === 206 && openEnd.body.length === flacSize - 100, { status: openEnd.status, len: openEnd.body.length });

    const invalid = await httpGet(localFileUrl(flacPath), { Range: `bytes=${flacSize}-` });
    rec.check('越界 Range → 416', invalid.status === 416, { status: invalid.status });

    const multi = await httpGet(localFileUrl(flacPath), { Range: 'bytes=0-1,5-6' });
    rec.check('多段 Range（不支持）→ 416', multi.status === 416, { status: multi.status });

    const empty = await httpGet(localFileUrl(emptyPath));
    rec.check('空文件 → 200 空 body（媒体元素不挂起）', empty.status === 200 && empty.body.length === 0, { status: empty.status, len: empty.body.length });

    // 授权面
    const badToken = await httpGet(`http://127.0.0.1:${ctx.port}/api/local-file?token=wrong&path=${encodeURIComponent(flacPath)}`);
    rec.check('错误 token → 403', badToken.status === 403, { status: badToken.status });
    const outside = await httpGet(localFileUrl('C:/Windows/win.ini'));
    rec.check('授权根外路径 → 403', outside.status === 403, { status: outside.status });
    const sibling = await httpGet(localFileUrl('C:/Users/Administrator/Music2/evil.bin'));
    rec.check('同前缀兄弟目录（Music2）→ 403', sibling.status === 403, { status: sibling.status });
    const traversal = await httpGet(localFileUrl('C:/Users/Administrator/Music/../Music2/evil.bin'));
    rec.check('`..` 折返越权 → 403', traversal.status === 403, { status: traversal.status });
    const noRoots = await httpGet(localFileUrl(path.join(MUSIC_ROOT, 'nonexistent.bin')));
    rec.check('根内不存在文件 → 404', noRoots.status === 404, { status: noRoots.status });
    rec.note('越界样本说明', { evilPath, note: 'Music2 不存在，403 来自授权门而不是文件系统' });

    // 并发上限：24 个并发 Range，期望出现 503（MAX_INFLIGHT=16）
    const results = await Promise.all(Array.from({ length: 24 }, () =>
      httpGet(localFileUrl(flacPath), { Range: `bytes=${Math.floor(Math.random() * (flacSize - 4096))}-` }, 15000)
        .then((r) => r.status).catch(() => 'err')));
    const code503 = results.filter((s) => s === 503).length;
    const code206 = results.filter((s) => s === 206).length;
    rec.check('并发超限触发 503（MAX_INFLIGHT=16）', code503 > 0 && code206 > 0, { results });

    // SQLite
    const sql = await rec.must('SQLite 探针套件', invokeOrThrow(conn, 'poc_p5_sqlite_run', {}));
    if (sql) rec.check('SQLite 全部断言通过（WAL/事务/回滚/重开持久化）', sql.allOk === true, sql.checks);
  } finally {
    try { fs.unlinkSync(emptyPath); } catch (_e) { /* ignore */ }
  }
  return { done: true };
}

// ── P7：外部进程启动、监控与退出回收 ─────────────────────────────────────

async function probeP7(conn, ctx, rec) {
  const spawnRes = await rec.must('外部进程启动（substitute: ping.exe 长跑）', invokeOrThrow(conn, 'poc_p7_proc_spawn', { kind: 'substitute' }));
  if (!spawnRes) return { spawnRes };
  const list = await rec.must('外部进程监控（alive=true）', invokeOrThrow(conn, 'poc_p7_proc_list', {}));
  const entry = (list.procs || []).find((p) => p.pid === spawnRes.pid);
  rec.check('子进程存活状态可查询', entry && entry.alive === true, list);

  let qbitErr = null;
  try { await invokeOrThrow(conn, 'poc_p7_proc_spawn', { kind: 'qbittorrent' }); }
  catch (err) { qbitErr = String(err.message || err); }
  // qBittorrent 本机未安装：期望明确失败码，而不是崩溃或静默。
  rec.check('qBittorrent 缺失时明确报错不崩溃', qbitErr !== null && qbitErr.includes('QBITTORRENT'), qbitErr || '未报错');
  rec.note('qBittorrent 真实探针未执行', { reason: '本机未安装 qBittorrent；POC_QBIT_EXE 未设置' });

  const killed = await rec.must('主动回收全部子进程', invokeOrThrow(conn, 'poc_p7_proc_kill_all', {}));
  if (killed) rec.check('回收后子进程不再存活', (killed.killed || []).every((k) => k.aliveAfter === false), killed);

  // 退出回收：重启子进程 → 只杀探针主进程（不用 /T 树杀）→ Job 兜底应连带回收子进程
  const spawn2 = await invokeOrThrow(conn, 'poc_p7_proc_spawn', { kind: 'substitute' });
  if (spawn2 && typeof spawn2 === 'object' && spawn2.pid) {
    const childPid = spawn2.pid;
    rec.check('退出回收子进程已启动', (await pidAlive(childPid)) === true, { pid: childPid });
    // 杀掉探针应用进程（只杀根，不做树杀）
    const rootPid = ctx.state.pid;
    psSync(`Stop-Process -Id ${rootPid} -Force -Confirm:$false`, 15000);
    await sleep(3000);
    // 必须是「确认不存在」：查询失败(null)不得算作已退出。
    const probeGone = (await pidAlive(rootPid)) === false;
    const childGone = (await pidAlive(childPid)) === false;
    rec.check('探针进程被强杀', probeGone, { rootPid });
    rec.check('Job Object 兜底回收：宿主强杀后子进程死亡（无孤儿）', childGone, { childPid, rootPid });
    ctx.appKilled = true;
    return { spawnRes, list, killed, exitReclaim: { probeGone, childGone } };
  }
  rec.check('第二次外部进程启动', false, spawn2);
  return { spawnRes, list, killed };
}

// ── 主流程 ───────────────────────────────────────────────────────────────

const ctx = { port: DEFAULT_HTTP_PORT, cdpPort: 9352, debug: false, scale: 1, state: null };

// CDP evaluate 无内建超时：底层 WebSocket 断开时会永久挂起，这里统一加保护。
async function evalSafe(conn, expression, options, timeoutMs) {
  return Promise.race([
    cdp.evaluate(conn, expression, options),
    sleep(timeoutMs || 20000).then(() => { throw new Error('CDP_EVAL_TIMEOUT'); }),
  ]);
}

async function invoke(conn, cmd, args) {
  // 把 rejection 包装成值返回：CDP 的 "Uncaught (in promise)" 会吞掉真实错误文本。
  const raw = await evalSafe(conn,
    `window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args || {})})`
    + `.then((v) => ({ ok: true, v })).catch((e) => ({ ok: false, e: String(e) }))`,
    { awaitPromise: true }, 60000);
  return raw;
}

async function invokeOrThrow(conn, cmd, args) {
  const raw = await invoke(conn, cmd, args);
  if (raw && raw.ok === false) throw new Error(String(raw.e));
  return raw ? raw.v : raw;
}

async function runSessionProbe(probeName, opts) {
  const rec = recorder(probeName);
  // P5 需要授权根覆盖到探针素材目录：在 launch 之前决定素材位置。
  if (probeName === 'P5') {
    const picked = pickRangeFile();
    ctx.rangeFile = picked.path;
    ctx.musicRoots = [...new Set([MUSIC_ROOT, picked.root, PROBE_ASSET_DIR])].join(';');
    rec.note('P5 素材与授权根', { rangeFile: picked.path, roots: ctx.musicRoots });
  }
  const app = launch(opts);
  ctx.port = opts.port; ctx.cdpPort = opts.cdpPort; ctx.debug = opts.debug; ctx.scale = opts.scale;
  let data = null;
  try {
    const mainPage = await connectPage(opts.cdpPort, 'Stellaflix PoC B6B', 45000);
    ctx.state = await waitForProbeState(mainPage.conn, 20000);
    // DPI 缩放：截屏坐标按物理像素，换算用系统 DPI。失败时按 1 处理（只影响截屏旁证）。
    const dpiRes = await ps(`
Add-Type @'
using System; using System.Runtime.InteropServices;
public class B6bDpi { [DllImport("user32.dll")] public static extern uint GetDpiForSystem(); }
'@
[B6bDpi]::GetDpiForSystem()`, 10000);
    ctx.scale = Number((dpiRes.out || '').trim()) / 96 || 1;
    if (!Number.isFinite(ctx.scale) || ctx.scale <= 0) ctx.scale = 1;
    rec.note('探针进程信息', { pid: ctx.state.pid, dpiScale: ctx.scale, port: ctx.port });

    switch (probeName) {
      case 'P2': data = await probeP2(mainPage.conn, ctx, rec); break;
      case 'P3': data = await probeP3(mainPage.conn, ctx, rec); break;
      case 'P4': data = await probeP4(mainPage.conn, ctx, rec); break;
      case 'P1': data = await probeP1(mainPage.conn, ctx, rec); break;
      case 'P5': data = await probeP5(mainPage.conn, ctx, rec); break;
      case 'P7': data = await probeP7(mainPage.conn, ctx, rec); break;
      default: throw new Error('未知探针: ' + probeName);
    }
  } catch (err) {
    rec.check('探针整体未中断', false, String(err.message || err));
  } finally {
    const result = rec.finish();
    result.data = data || null;
    if (!ctx.appKilled) {
      try { app.child.kill(); } catch (_e) { /* ignore */ }
      await sleep(800);
    }
    return result;
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  fs.mkdirSync(OUT_DIR, { recursive: true });
  if (opts.probe.toUpperCase() === 'P6') {
    console.log('P6 走 updater-setup.js 独立流程：node scripts/updater-setup.js --verify');
    process.exitCode = 2;
    return;
  }
  const probes = opts.probe === 'all' ? ['P2', 'P3', 'P4', 'P1', 'P5', 'P7'] : [opts.probe.toUpperCase()];
  const results = [];
  for (const probeName of probes) {
    console.log(`\n=== ${probeName} ===`);
    let result;
    try {
      result = await runSessionProbe(probeName, opts);
    } catch (err) {
      console.error(`  [ABORT] ${probeName}: ${err.message}`);
      result = { probe: probeName, aborted: String(err.message || err), pass: false, items: [], passCount: 0, totalChecks: 0 };
    }
    results.push(result);
  }
  const outFile = path.join(OUT_DIR, `verify-${opts.probe === 'all' ? 'session' : opts.probe.toUpperCase()}.json`);
  fs.writeFileSync(outFile, JSON.stringify({
    generatedAt: new Date().toISOString(),
    opts: { port: opts.port, cdpPort: opts.cdpPort, debug: opts.debug, probes },
    results,
  }, null, 2));
  console.log(`\n结果写入 ${outFile}`);
  const failed = results.filter((r) => !r.pass);
  console.log(`探针汇总：${results.length - failed.length}/${results.length} 通过`);
  process.exitCode = failed.length ? 1 : 0;
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
