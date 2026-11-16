#!/usr/bin/env node
'use strict';

// Stellaflix Tauri PoC 真机测量（Batch 6A）。
//
// 口径与 B0-B5 对齐：
//   - 复用页面自带 __stellaflixPerf / __stellaflixRenderPerf 探针（B0-2 铁律），不新造第二套；
//   - 窗口 1600x900，前台帧率上限 60；
//   - S0 = 冷启动 + 前台空闲（预热后取样）；S1 = 固定 FLAC 本地播放；
//   - 进程指标取「根进程 + 全部子孙进程」的合计，而非只看主进程（B6A 必测项）。
//
// 驱动方式：CDP（WebView2 remote debugging）。页面 HTML/CSS/JS 不改动。

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const cdp = require('./cdp');

const ROOT = path.resolve(__dirname, '..', '..', '..');
process.env.STELLAFLIX_PERF_OUT = process.env.STELLAFLIX_PERF_OUT
  || path.join('outputs', 'perf', 'b6a');
const perfLib = require(path.join(ROOT, 'scripts', 'perf', 'lib', 'win-proc.js'));
const { killProcessTree } = perfLib;

const MUSIC_ROOT = process.env.POC_MUSIC_ROOT || 'C:/Users/Administrator/Music';
const FIXED_FLAC = process.env.POC_FIXED_FLAC || path.join(MUSIC_ROOT, '东风破 - 周杰伦.flac');
const FIXED_MP3 = process.env.POC_FIXED_MP3 || path.join(MUSIC_ROOT, 'Lighting (Deep inst) - Noevo.mp3');

function parseArgs(argv) {
  const out = { variant: 'rust-host', scenario: 'S0', reps: 3, port: 3000, cdpPort: 9222, tag: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const key = String(argv[i]).replace(/^--/, '');
    const value = argv[i + 1];
    if (key === 'variant') out.variant = String(value);
    else if (key === 'scenario') out.scenario = String(value);
    else if (key === 'reps') out.reps = Math.max(1, Number(value) || 1);
    else if (key === 'port') out.port = Number(value) || 3000;
    else if (key === 'cdp-port') out.cdpPort = Number(value) || 9222;
    else if (key === 'tag') out.tag = String(value);
  }
  return out;
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function psSync(command, timeoutMs) {
  try {
    return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
      windowsHide: true,
      timeout: Number(timeoutMs) || 20000,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 32 * 1024 * 1024,
    });
  } catch (err) {
    return '';
  }
}

function descendantPids(rootPid) {
  const pid = Math.round(Number(rootPid));
  if (!Number.isFinite(pid) || pid <= 0) return [];
  const raw = psSync('Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId | ConvertTo-Json -Compress');
  let rows = [];
  try { rows = JSON.parse(raw); } catch (_e) { rows = []; }
  if (!Array.isArray(rows)) rows = rows && rows.ProcessId ? [rows] : [];
  const children = new Map();
  for (const row of rows) {
    const parent = Number(row && row.ParentProcessId) || 0;
    const id = Number(row && row.ProcessId) || 0;
    if (!parent || !id) continue;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(id);
  }
  const out = [];
  const queue = [pid];
  const seen = new Set([pid]);
  while (queue.length) {
    const cur = queue.shift();
    out.push(cur);
    for (const child of children.get(cur) || []) {
      if (!seen.has(child)) { seen.add(child); queue.push(child); }
    }
  }
  return out;
}

async function sampleProcesses(pids) {
  const result = await perfLib.queryProcessMetrics(pids, { names: [] });
  const processes = Array.isArray(result.processes) ? result.processes : [];
  const alive = processes.filter((p) => !p.missing);
  const totalWorkingSet = alive.reduce((sum, p) => sum + Number(p.workingSetBytes || 0), 0);
  const totalPrivate = alive.reduce((sum, p) => sum + Number(p.privateBytes || 0), 0);
  const totalUserMs = alive.reduce((sum, p) => sum + Number(p.userModeMs || 0), 0);
  const totalKernelMs = alive.reduce((sum, p) => sum + Number(p.kernelModeMs || 0), 0);
  return {
    processes: alive.map((p) => ({
      pid: p.pid,
      name: p.name,
      workingSetBytes: Number(p.workingSetBytes || 0),
      privateBytes: Number(p.privateBytes || 0),
      handleCount: Number(p.handleCount || 0),
      threadCount: Number(p.threadCount || 0),
      userModeMs: Number(p.userModeMs || 0),
      kernelModeMs: Number(p.kernelModeMs || 0),
      executablePath: p.executablePath || '',
    })),
    totalWorkingSetBytes: totalWorkingSet,
    totalPrivateBytes: totalPrivate,
    totalUserMs: totalUserMs,
    totalKernelMs: totalKernelMs,
  };
}

// 启动前释放 PoC 自建端口：上一条 rep / 上一次超时中断可能留下孤儿 node 还在监听，
// 它会让本轮 node 绑定失败（EADDRINUSE），页面由孤儿服务 → 本轮进程树漏算它的内存。
function killPortListener(port) {
  const raw = psSync(`Get-NetTCPConnection -State Listen -LocalPort ${Number(port)} -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess`);
  const pids = raw.split(/\r?\n/).map((l) => Number(String(l).trim())).filter((n) => Number.isFinite(n) && n > 0);
  const results = [];
  for (const pid of pids) {
    const r = psSync(`taskkill /F /T /PID ${pid}`);
    results.push({ pid, ok: /SUCCESS|成功/.test(r) || !/not find|找不到/.test(r) });
  }
  return results;
}

function killStray(exeName) {
  const raw = psSync(`Get-CimInstance Win32_Process -Filter "Name='${exeName}'" | Select-Object -ExpandProperty ProcessId`);
  const pids = raw.split(/\r?\n/).map((l) => Number(String(l).trim())).filter((n) => Number.isFinite(n) && n > 0);
  const results = [];
  for (const pid of pids) {
    const r = psSync(`taskkill /F /T /PID ${pid}`);
    results.push({ pid, ok: /SUCCESS|成功/.test(r) || !/not find|找不到/.test(r) });
  }
  return results;
}

function exePath(variant) {
  return path.join(ROOT, 'poc', 'tauri-b6a', variant, 'src-tauri', 'target', 'release', `stellaflix-poc-${variant}.exe`);
}

function launch(variant, port, cdpPort) {
  const exe = exePath(variant);
  if (!fs.existsSync(exe)) throw new Error('PoC 可执行文件不存在，请先构建: ' + exe);
  const env = Object.assign({}, process.env, {
    POC_PORT: String(port),
    POC_MUSIC_ROOTS: MUSIC_ROOT,
    // 反节流参数与 B0/B5 harness 对齐：否则窗口未前台时 rAF 被限流，
    // 帧率 / 帧时间不可比。remote-debugging-port 用于 CDP 驱动。
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
      `--remote-debugging-port=${cdpPort} --enable-logging=stderr --v=0` +
      ' --disable-background-timer-throttling --disable-backgrounding-occluded-windows' +
      ' --disable-renderer-backgrounding --disable-features=CalculateNativeWinOcclusion',
  });
  const child = spawn(exe, [], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => { stdout += String(d); });
  child.stderr.on('data', (d) => { stderr += String(d); });
  return { child, getStdout: () => stdout, getStderr: () => stderr };
}

async function waitCdp(cdpPort, timeoutMs) {
  const deadline = Date.now() + (timeoutMs || 60000);
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const targets = await cdp.listTargets(cdpPort);
      if (Array.isArray(targets) && targets.length) return targets;
    } catch (err) { lastErr = err; }
    await sleep(400);
  }
  throw new Error('CDP 未就绪: ' + (lastErr ? lastErr.message : 'timeout'));
}

// CDP 就绪不等于导航完成：WebView 可能还停在 about:blank / 错误页。
// 轮询到出现目标 URL 的 page target 为止，否则会把未加载的窗口当成已加载。
async function attach(cdpPort, pagePort, timeoutMs) {
  const deadline = Date.now() + (timeoutMs || 30000);
  let last = [];
  while (Date.now() < deadline) {
    const targets = await waitCdp(cdpPort);
    last = targets;
    const page = targets.find((t) => t.type === 'page' && String(t.url || '').indexOf(`127.0.0.1:${pagePort}`) >= 0);
    if (page) {
      const client = await cdp.connect(page.webSocketDebuggerUrl);
      return { client, target: page };
    }
    await sleep(300);
  }
  throw new Error('未找到 PoC 页面 target: ' + JSON.stringify(last.map((t) => ({ type: t.type, url: t.url }))));
}

function probeHttp(port) {
  return new Promise((resolve) => {
    http
      .get({ host: '127.0.0.1', port, path: '/', timeout: 1200 }, (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      })
      .on('timeout', () => resolve(false))
      .on('error', () => resolve(false));
  });
}

// sidecar 变体的 node 服务冷启动约 0.5-2s，页面 target 出现时 HTTP 未必已就绪。
async function waitHttp(port, timeoutMs) {
  const deadline = Date.now() + (timeoutMs || 20000);
  while (Date.now() < deadline) {
    if (await probeHttp(port)) return true;
    await sleep(200);
  }
  return false;
}

// ──────────────────────────── 页面驱动片段（复用 B0 场景口径）

const SETUP_JS = `(async function () {
  var out = {};
  try { if (typeof dismissSplash === 'function') dismissSplash({ instant: true }); } catch (e) {}
  try { var sp = document.getElementById('splash'); if (sp) { sp.classList.add('hide'); sp.style.display = 'none'; } document.body.classList.remove('splash-active', 'splash-revealing'); } catch (e) {}
  try { if (window.stellaMlibPage && window.stellaMlibPage.close) window.stellaMlibPage.close(); } catch (e) {}
  try { if (window.StellaflixVideo && window.StellaflixVideo.player && window.StellaflixVideo.player.close) window.StellaflixVideo.player.close(); } catch (e) {}
  try { if (window.stellaflixFoliaHost && window.stellaflixFoliaHost.setInterface) window.stellaflixFoliaHost.setInterface('stellaflix'); } catch (e) {}
  try { if (window.StellaflixVideo && window.StellaflixVideo.state && window.StellaflixVideo.state.setSpace) window.StellaflixVideo.state.setSpace('music'); } catch (e) {}
  try { if (window.audio && window.audio.pause) window.audio.pause(); window.playing = false; } catch (e) {}
  try { if (typeof setForegroundFpsMode === 'function') setForegroundFpsMode('60', true); out.fpsMode = window.fx ? window.fx.foregroundFpsMode : null; } catch (e) { out.fpsModeErr = String(e && e.message || e).slice(0,160); }
  return JSON.stringify(out);
})()`;

const QUIET_JS = `(async function () {
  try { if (window.audio && window.audio.pause) window.audio.pause(); window.playing = false; } catch (e) {}
  await new Promise(function (r) { setTimeout(r, 1200); });
  return JSON.stringify({ playing: !!window.playing });
})()`;

const PERF_JS = `(function () {
  var out = {};
  var p = window.__stellaflixPerf && window.__stellaflixPerf.summary ? window.__stellaflixPerf.summary() : null;
  out.perf = p ? p.metrics : null;
  var rp = window.__stellaflixRenderPerf;
  out.renderPerf = rp ? { fps: rp.fps, frames: rp.frames, skipped: rp.skipped, longFrames: rp.longFrames, displayHz: rp.displayHz } : null;
  try {
    var canvas = document.querySelector('canvas');
    out.canvas = canvas ? { width: canvas.width, height: canvas.height } : null;
    var gl = canvas && (canvas.getContext('webgl2') || canvas.getContext('webgl'));
    out.webgl = gl ? { version: gl.getParameter(gl.VERSION), renderer: gl.getParameter(gl.RENDERER), vendor: gl.getParameter(gl.VENDOR) } : null;
  } catch (e) { out.webglErr = String(e && e.message || e).slice(0,160); }
  out.audio = window.audio ? { paused: !!window.audio.paused, time: Number(window.audio.currentTime), duration: Number(window.audio.duration), readyState: Number(window.audio.readyState), src: String(window.audio.src).slice(0,160) } : null;
  out.playing = !!window.playing;
  out.queueLength = Array.isArray(window.playQueue) ? window.playQueue.length : null;
  out.bridge = { pocReady: !!window.__pocReady, isDesktop: !!(window.desktopWindow && window.desktopWindow.isDesktop), version: window.__poc && window.__poc.version || null };
  return JSON.stringify(out);
})()`;

const PLAY_JS = `(async function () {
  var out = {};
  try {
    var target = ${JSON.stringify(FIXED_FLAC)};
    var url = await window.__poc.localFileUrl(target);
    out.localUrl = String(url).slice(0, 200);
    var song = {
      name: '东风破', title: '东风破', artist: '周杰伦', album: '叶惠美',
      type: 'local', source: 'local', localFormat: 'flac', format: 'flac',
      localKey: 'poc-' + target, localFileId: 'poc-' + target,
      localFilePathAbsolute: target, localPath: target, localUrl: url, cover: ''
    };
    window.playQueue = [song];
    window.currentIdx = 0;
    var r = window.playQueueAt(0, { manual: true });
    if (r && r.catch) r.catch(function () {});
    await new Promise(function (res) { setTimeout(res, 9000); });
    out.playing = !!window.playing;
    out.idx = Number(window.currentIdx);
    out.queueLength = Array.isArray(window.playQueue) ? window.playQueue.length : null;
    out.audio = window.audio ? { paused: !!window.audio.paused, time: Number(window.audio.currentTime), duration: Number(window.audio.duration), readyState: Number(window.audio.readyState), src: String(window.audio.src).slice(0,160) } : null;
    out.song = window.currentLocalSong ? { name: String(window.currentLocalSong.name || ''), format: String(window.currentLocalSong.format || window.currentLocalSong.localFormat || '') } : null;
  } catch (e) { out.error = String(e && e.message || e).slice(0, 240); }
  return JSON.stringify(out);
})()`;

// ──────────────────────────── 主流程

async function runRep(opts, rep) {
  const exeName = `stellaflix-poc-${opts.variant}.exe`;
  const portReleased = killPortListener(opts.port);
  const strayBefore = killStray(exeName);
  await sleep(800);

  const launched = launch(opts.variant, opts.port, opts.cdpPort);
  const startedAt = Date.now();
  let result = {
    variant: opts.variant,
    scenario: opts.scenario,
    rep,
    startedAt,
    exe: exePath(opts.variant),
    strayBefore,
    portReleased,
  };

  let client = null;
  try {
    const { client: connected } = await attach(opts.cdpPort, opts.port);
    client = connected;
    result.cdpAttachedAt = Date.now();
    if (!(await waitHttp(opts.port, 20000))) throw new Error(`HTTP 未就绪: http://127.0.0.1:${opts.port}/`);
    result.httpReadyAt = Date.now();
    await cdp.waitFor(client, 'window.__pocReady === true', { timeoutMs: 90000 });
    result.bridgeReadyAt = Date.now();
    await cdp.waitFor(client, '!!(window.__stellaflixPerf && window.__stellaflixPerf.summary)', { timeoutMs: 90000 });
    result.perfReadyAt = Date.now();

    await cdp.evaluate(client, SETUP_JS, { awaitPromise: true });
    // 预热：与 B0 同量级，等主循环与音频栈稳定
    await sleep(15000);
    result.warmupDoneAt = Date.now();

    if (opts.scenario === 'S1') {
      const playOut = await cdp.evaluate(client, PLAY_JS, { awaitPromise: true });
      result.play = safeJson(playOut, null);
      await sleep(12000);
    } else {
      await cdp.evaluate(client, QUIET_JS, { awaitPromise: true });
      await sleep(8000);
    }

    // 进程采样：两次取样求 CPU 增量，取第二次的工作集
    const pids = descendantPids(launched.child.pid);
    result.processTreePids = pids;
    const sample1 = await sampleProcesses(pids);
    await sleep(3000);
    const sample2 = await sampleProcesses(pids);
    const elapsedMs = 3000;
    const dUser = sample2.totalUserMs - sample1.totalUserMs;
    const dKernel = sample2.totalKernelMs - sample1.totalKernelMs;
    result.process = {
      treePidCount: pids.length,
      totalWorkingSetBytes: sample2.totalWorkingSetBytes,
      totalPrivateBytes: sample2.totalPrivateBytes,
      cpuPercent: Number((((dUser + dKernel) / 1000) / (elapsedMs / 1000) / Math.max(1, os.cpus().length) * 100).toFixed(3)),
      cpuPercentRaw: Number((((dUser + dKernel) / 1000) / (elapsedMs / 1000) * 100).toFixed(3)),
      processes: sample2.processes,
    };

    result.page = safeJson(await cdp.evaluate(client, PERF_JS, { awaitPromise: false }), null);
    result.finishedAt = Date.now();
    result.ok = true;
  } catch (err) {
    result.ok = false;
    result.error = String(err && err.message || err).slice(0, 400);
    result.finishedAt = Date.now();
  } finally {
    if (client) client.close();
    // 必须收整棵进程树：Tauri 的 RunEvent::Exit 只在正常退出时触发，直接 kill
    // 主进程会绕过它。sidecar 的 node 子进程一旦遗留，就会占住端口，让下一条 rep
    // 的 node 绑定失败，且它的内存不再计入本轮进程树（全进程内存漏算）。
    try { await killProcessTree(launched.child.pid); } catch (_e) { /* ignore */ }
    try { launched.child.kill(); } catch (_e) { /* ignore */ }
    await sleep(600);
    result.strayAfter = killStray(exeName);
    result.stdoutTail = launched.getStdout().slice(-2000);
    result.stderrTail = launched.getStderr().slice(-2000);
  }
  return result;
}

function safeJson(text, fallback) {
  try { return JSON.parse(String(text)); } catch (_e) { return fallback; }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const outDir = path.join(ROOT, 'outputs', 'perf', 'b6a', 'runs', opts.scenario, opts.variant);
  fs.mkdirSync(outDir, { recursive: true });
  const results = [];
  for (let rep = 1; rep <= opts.reps; rep += 1) {
    const result = await runRep(opts, rep);
    results.push(result);
    const file = path.join(outDir, `rep${rep}.json`);
    fs.writeFileSync(file, JSON.stringify(result, null, 2));
    console.log(`[b6a] ${opts.variant} ${opts.scenario} rep${rep} ok=${result.ok} rss=${result.process ? Math.round(result.process.totalWorkingSetBytes / 1048576) + 'MB' : 'n/a'}`);
    await sleep(2000);
  }
  const summaryFile = path.join(outDir, 'summary.json');
  fs.writeFileSync(summaryFile, JSON.stringify({
    variant: opts.variant,
    scenario: opts.scenario,
    fixed: { flac: FIXED_FLAC, mp3: FIXED_MP3, musicRoot: MUSIC_ROOT },
    reps: results,
  }, null, 2));
  console.log('[b6a] 写出 ' + summaryFile);
}

main().catch((err) => {
  console.error('[b6a] 失败:', err && err.stack || err);
  process.exit(1);
});
