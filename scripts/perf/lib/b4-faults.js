'use strict';

// Batch 4 · 稳定性与异常恢复故障注入。
// 复用 Batch 0 的 QA 启动通道（同一套 desktop/main.js 本体的 QA 环境），不新增第二套启动逻辑。
// 只驱动既有 UI 路径与既有主进程路径；所有采样有界；产物写 outputs/perf/b4/。
//
// 覆盖的故障：
//   renderer-gone        单次渲染进程崩溃 → 限额恢复 → 状态守恒
//   gpu-process-killed   GPU 进程被杀 → 自动重建 → 状态守恒
//   unresponsive         CDP Debugger.pause 制造主线程无响应 → 恢复
//   local-server        关闭进程内本地服务 → 崩溃恢复时重启服务并重新加载
//   media-process-exit   媒体（mpv）子进程被杀 → 应用不假死、可继续播放
//   renderer-gone-limit 连续崩溃触发恢复上限 → 必须安全退出且无僵尸进程（独立进程跑）

const fs = require('fs');
const path = require('path');
const http = require('http');
const { launch, windowsSnapshot } = require('./launch');
const { BoundedSampler } = require('./sampler');
const { createCtx, createCdp } = require('./driver');
const { FIXED, SETUP_JS, RESOLVE_TRACKS_JS } = require('./scenarios');
const {
  ROOT, OUT_ROOT, ensureDir, writeJson, readJson, sleep, truncate,
} = require('./util');

const TXT = 'function txt(v, n) { return String(v == null ? \'\' : v).slice(0, n || 160); }';

// ---------------------------------------------------------------- 状态快照

const STATE_JS = `(function () {
  ${TXT}
  var q = Array.isArray(window.playQueue) ? window.playQueue : [];
  var cur = null;
  try { var c = q[Number(window.currentIdx)] || null; cur = c ? txt(c.name || c.title || '', 80) : null; } catch (e) { }
  var store = {};
  try {
    var keys = ['apex-player-volume', 'fx.preset', 'fx.particleLyrics', 'fx.coverWallpaper', 'fx.coverWallpaperSurface', 'fx.desktopLyrics', 'fx.foregroundFpsMode'];
    for (var i = 0; i < keys.length; i++) { var v = localStorage.getItem(keys[i]); if (v !== null) store[keys[i]] = txt(v, 80); }
  } catch (e) { }
  var space = null;
  try { space = window.StellaflixVideo && window.StellaflixVideo.state ? window.StellaflixVideo.state.getSpace() : null; } catch (e) { }
  return JSON.stringify({
    queueLength: q.length, currentIdx: Number(window.currentIdx), currentName: cur,
    playing: !!window.playing, volume: Number(window.audio && window.audio.volume),
    targetVolume: Number(window.targetVolume),
    space: space, preset: window.fx ? window.fx.preset : null,
    lyrics: window.fx ? !!window.fx.particleLyrics : null,
    store: store, href: txt(location.href, 160),
    probe: !!window.__stellaflixBatch0ProbeInstalled,
    domNodes: document.getElementsByTagName('*').length
  });
})()`;

const PLAY_JS = `(async function () {
  ${TXT}
  var out = {};
  try {
    var q = Array.isArray(window.playQueue) ? window.playQueue : [];
    var idx = -1;
    for (var i = 0; i < q.length; i++) {
      var s = q[i] || {};
      var raw = String(s.localFilePathAbsolute || s.localPath || s.name || '').toLowerCase();
      if (raw.indexOf('.flac') >= 0 && raw.indexOf('${String(FIXED.music.flacName).toLowerCase()}') >= 0) { idx = i; break; }
    }
    if (idx < 0 && q.length) idx = 0;
    out.idx = idx;
    var r = window.playQueueAt(idx, { manual: true });
    if (r && r.catch) r.catch(function () {});
    // 走应用自身的音量设置路径：同时更新内存设置与 localStorage，避免只改音频元素瞬时值
    // 造成“设置已持久化但恢复后不一致”的假象。
    try {
      if (typeof window.setVolume === 'function') window.setVolume(0.42, true);
      else if (window.audio) window.audio.volume = 0.42;
      localStorage.setItem('apex-player-volume', '0.42');
    } catch (e) { out.volumeErr = txt(e.message, 120); }
    await new Promise(function (res) { setTimeout(res, 6000); });
    out.playing = !!window.playing;
    out.currentIdx = Number(window.currentIdx);
    out.volume = Number(window.audio && window.audio.volume);
  } catch (e) { out.error = txt(e && e.message || e, 200); }
  return JSON.stringify(out);
})()`;

const SET_SPACE_JS = `(async function () {
  ${TXT}
  try { if (window.StellaflixVideo && window.StellaflixVideo.state && window.StellaflixVideo.state.setSpace) window.StellaflixVideo.state.setSpace('music'); } catch (e) { }
  await new Promise(function (r) { setTimeout(r, 1500); });
  return JSON.stringify({ space: window.StellaflixVideo && window.StellaflixVideo.state ? window.StellaflixVideo.state.getSpace() : null });
})()`;

const VIDEO_OPEN_JS = `(async function () {
  ${TXT}
  try { if (window.StellaflixVideo && window.StellaflixVideo.state && window.StellaflixVideo.state.setSpace) window.StellaflixVideo.state.setSpace('video'); } catch (e) { }
  await new Promise(function (r) { setTimeout(r, 2000); });
  return JSON.stringify({ space: window.StellaflixVideo && window.StellaflixVideo.state ? window.StellaflixVideo.state.getSpace() : null });
})()`;

const VIDEO_STATE_JS = `(function () {
  ${TXT}
  var p = window.StellaflixVideo && window.StellaflixVideo.player;
  var out = { open: !!(p && p.isOpen && p.isOpen()) };
  try { out.state = p && p.getState ? p.getState() : null; } catch (e) { out.stateErr = txt(e.message, 120); }
  try { out.mpv = p && p.listPlayers ? p.listPlayers() : null; } catch (e) { out.mpvErr = txt(e.message, 120); }
  return JSON.stringify(out);
})()`;

const RECOVERED_JS = `(function () {
  ${TXT}
  return JSON.stringify({
    probe: !!window.__stellaflixBatch0ProbeInstalled,
    ready: document.readyState,
    url: txt(location.href, 160),
    playing: !!window.playing,
    volume: Number(window.audio && window.audio.volume),
    queueLength: Array.isArray(window.playQueue) ? window.playQueue.length : null,
    currentIdx: Number(window.currentIdx)
  });
})()`;

const STATE_KEYS = ['queueLength', 'currentIdx', 'currentName', 'playing', 'volume', 'targetVolume', 'space', 'preset', 'lyrics'];

function windowState(win) {
  try {
    const bounds = win.getBounds();
    return {
      x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height,
      fullscreen: !!win.isFullScreen(), minimized: !!win.isMinimized(), visible: !!win.isVisible(),
    };
  } catch (e) {
    return { error: truncate(e && e.message || e, 160) };
  }
}

// 主线程探针：返回一个独一无二的标记串。渲染主线程被 Debugger.pause 停住时，
// executeJavaScript 不会返回，ctx.js 会走超时分支（值变成 {__nonString:'null'}）。
// 因此「探针拿不到标记串」= 主线程真的停摆，而不是「发了一个 pause 命令就算注入成功」。
// 必须包成 IIFE + JSON.stringify：ctx.js 走 executeJavaScript，裸字符串字面量返回的是
// JS 字符串而不是 JSON 文本，会被 safeJsonParse 判成解析失败，恢复后探针永远 ok=false。
const MAIN_THREAD_PROBE_JS = '(function () { return JSON.stringify("__B4_MAINTHREAD_PROBE__"); })()';
async function probeMainThread(ctx, timeoutMs) {
  const startedAt = Date.now();
  let value = null;
  try { value = await ctx.js(MAIN_THREAD_PROBE_JS, timeoutMs); } catch (e) { value = { error: truncate(e && e.message || e, 160) }; }
  return { elapsedMs: Date.now() - startedAt, ok: value === '__B4_MAINTHREAD_PROBE__' };
}

// 进程计数（app.getAppMetrics 只统计本应用进程，与 Windows 侧计数互不影响）。
function procCount(ctx) {
  try { return (ctx.app.getAppMetrics() || []).length; } catch (e) { return null; }
}

function diffState(before, after) {
  const diff = {};
  for (const key of STATE_KEYS) {
    const a = before ? before[key] : undefined;
    const b = after ? after[key] : undefined;
    if (JSON.stringify(a) !== JSON.stringify(b)) diff[key] = { before: a, after: b };
  }
  if (before && after && before.store && after.store) {
    // 合并两侧键集合：恢复后**新增**的设置键也是差异，不能只比注入前已有的键。
    const keys = new Set(Object.keys(before.store).concat(Object.keys(after.store)));
    for (const key of keys) {
      if (JSON.stringify(before.store[key]) !== JSON.stringify(after.store[key])) {
        diff['store.' + key] = { before: before.store[key], after: after.store[key] };
      }
    }
  }
  return diff;
}

// 窗口状态守恒：与 diffState 分开，因为 windowState() 返回的字段与 store 完全不同。
// 早期版本错用 diffState 比较两个 windowState，两边字段零交集 → windowDiff 恒为 {}。
const WINDOW_KEYS = ['x', 'y', 'width', 'height', 'fullscreen', 'minimized', 'visible'];
function diffWindowState(before, after) {
  if (!before || !after) return { before: before || null, after: after || null };
  const diff = {};
  for (const key of WINDOW_KEYS) {
    const a = before[key];
    const b = after[key];
    if (JSON.stringify(a) !== JSON.stringify(b)) diff[key] = { before: a, after: b };
  }
  return diff;
}

// 注入真实性：监听 `render-process-gone` 事件本身，而不是「调用没抛错」。
// 8s 内没收到事件就记 seen=false，避免把「命令发出去了」当成注入成功。
async function crashRendererAndObserve(win, timeoutMs) {
  let timer = null;
  const observed = new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (done) return; done = true; if (timer) clearTimeout(timer); resolve(v); };
    try { win.webContents.once('render-process-gone', () => finish(true)); } catch (e) { /* 监听失败则只靠超时判定 */ }
    timer = setTimeout(() => finish(false), timeoutMs);
  });
  let callError = null;
  try { win.webContents.forcefullyCrashRenderer(); } catch (e) { callError = truncate(e.message || e, 200); }
  const seen = await observed;
  return { seen, callError };
}

// 退出后的主机级证据：QA 实例本身也是 electron.exe，所以计数必然包含自身，
// 报告里必须写清口径（排除自身 pid 后的残留）。
function sampleResidualElectron() {
  const cp = require('child_process');
  const self = process.pid;
  try {
    const out = String(cp.execSync('tasklist /NH /FO CSV /FI "IMAGENAME eq electron.exe"', {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000,
    }));
    const pids = [];
    for (const line of out.split(/\r?\n/)) {
      const m = String(line).match(/"electron\.exe","(\d+)"/i);
      if (m) pids.push(Number(m[1]));
    }
    return { selfPid: self, pids, others: pids.filter((p) => p !== self), raw: out.slice(0, 1200) };
  } catch (e) {
    return { selfPid: self, error: truncate(e && e.message || e, 200) };
  }
}

function httpGet(url, timeoutMs) {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => {
      let bytes = 0;
      res.on('data', (chunk) => { bytes += chunk.length; });
      res.on('end', () => resolve({ ok: true, status: res.statusCode, bytes, headers: res.headers }));
    });
    req.on('error', (e) => resolve({ ok: false, error: truncate(e && e.message || e, 160) }));
    req.setTimeout(timeoutMs || 8000, () => { req.destroy(new Error('HTTP_TIMEOUT')); });
  });
}

// 裸 socket 请求：区分「Node http 客户端异常」与「服务端真的回了 404」。
function rawHttpGet(port, timeoutMs) {
  return new Promise((resolve) => {
    const net = require('net');
    const sock = net.connect(port, '127.0.0.1', () => {
      sock.write('GET / HTTP/1.0\r\nHost: 127.0.0.1\r\n\r\n');
    });
    let buf = '';
    sock.on('data', (c) => { buf += c.toString('utf8'); });
    sock.on('end', () => resolve(buf.split('\r\n\r\n')[0] || '(empty)'));
    sock.on('error', (e) => resolve('RAW_ERR ' + String(e.message || e)));
    setTimeout(() => { sock.destroy(); resolve(buf.split('\r\n\r\n')[0] || 'RAW_TIMEOUT'); }, timeoutMs || 5000);
  });
}

async function waitForRenderer(ctx, timeoutMs, referenceUrl) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    try {
      if (ctx.win.isDestroyed()) return { ok: false, reason: 'WINDOW_DESTROYED' };
      const state = await ctx.js(RECOVERED_JS, 8000);
      last = state;
      const reloaded = !!referenceUrl && !!state && typeof state.url === 'string' && state.url !== referenceUrl;
      if (state && state.ready === 'complete' && (state.probe || reloaded)) {
        await ctx.install();
        await sleep(1200);
        return { ok: true, at: Date.now(), reloaded, state };
      }
    } catch (e) { last = { error: truncate(e && e.message || e, 160) }; }
    await sleep(1500);
  }
  return { ok: false, reason: 'TIMEOUT', last };
}

async function findMpvPids() {
  const { queryProcessMetrics } = require('./win-proc');
  const res = await queryProcessMetrics([], { names: ['mpv'], timeoutMs: 20000 });
  return (res && Array.isArray(res.external) ? res.external : []).map((r) => ({ pid: Number(r.pid), name: r.name, workingSetBytes: r.workingSetBytes }));
}

// ---------------------------------------------------------------- 故障实现

const FAULTS = {
  'renderer-gone': {
    title: '渲染进程崩溃（单次）',
    needsApp: true,
    async run(ctx, rec) {
      const before = await ctx.js(STATE_JS);
      const winBefore = windowState(ctx.win);
      const hrefBefore = before && before.href;
      rec.procBefore = procCount(ctx);
      const injectedAt = Date.now();
      const crash = await crashRendererAndObserve(ctx.win, 8000);
      rec.injected = crash.seen;
      if (crash.callError) rec.injectError = crash.callError;
      const recovered = await waitForRenderer(ctx, 150000, hrefBefore);
      rec.recoveredMs = recovered && recovered.at ? recovered.at - injectedAt : null;
      await sleep(8000);
      rec.after = await ctx.js(STATE_JS);
      rec.winBefore = winBefore;
      rec.winAfter = windowState(ctx.win);
      rec.procAfter = procCount(ctx);
      rec.diff = diffState(before, rec.after);
      rec.windowDiff = diffWindowState(winBefore, rec.winAfter);
      rec.events = rec.events || {};
      return rec;
    },
  },
  'gpu-process-killed': {
    title: 'GPU 进程被杀',
    needsApp: true,
    async run(ctx, rec) {
      const before = await ctx.js(STATE_JS);
      const winBefore = windowState(ctx.win);
      const metrics = ctx.app.getAppMetrics() || [];
      const gpu = metrics.filter((m) => String(m.type || '') === 'GPU');
      rec.gpuPids = gpu.map((m) => Number(m.pid));
      rec.procBefore = procCount(ctx);
      let killed = 0;
      for (const pid of rec.gpuPids) { try { process.kill(pid, 'SIGKILL'); killed += 1; } catch (e) { /* 记录但继续 */ } }
      rec.killed = killed;
      // 没杀掉任何 GPU 进程就不能算注入成功（否则“GPU 故障恢复”是假通过）。
      rec.injected = killed > 0;
      await sleep(15000);
      const metricsAfter = ctx.app.getAppMetrics() || [];
      rec.gpuAfter = metricsAfter.filter((m) => String(m.type || '') === 'GPU').map((m) => ({ pid: Number(m.pid), workingSetKB: m.memory && m.memory.workingSetSize }));
      rec.after = await ctx.js(STATE_JS);
      rec.winBefore = winBefore;
      rec.winAfter = windowState(ctx.win);
      rec.procAfter = procCount(ctx);
      rec.diff = diffState(before, rec.after);
      rec.windowDiff = diffWindowState(winBefore, rec.winAfter);
      return rec;
    },
  },
  'unresponsive': {
    title: '渲染主线程无响应（CDP pause）',
    needsApp: true,
    async run(ctx, rec) {
      const before = await ctx.js(STATE_JS);
      const winBefore = windowState(ctx.win);
      rec.procBefore = procCount(ctx);
      const dbg = await ctx.cdp.attach();
      await ctx.cdp.send(dbg, 'Debugger.enable');
      await ctx.cdp.send(dbg, 'Debugger.pause');
      rec.paused = true;
      // 验证主线程真的停摆：探针必须超时（拿不到标记串）。
      const stall = await probeMainThread(ctx, 1500);
      rec.stall = stall;
      rec.injected = !stall.ok && stall.elapsedMs >= 1000;
      const holdMs = Math.max(0, 20000 - stall.elapsedMs);
      await sleep(holdMs);
      await ctx.cdp.send(dbg, 'Debugger.resume');
      rec.resumed = true;
      // 恢复后主线程必须重新可响应（否则只是把停顿延长了）。
      rec.afterResume = await probeMainThread(ctx, 5000);
      await sleep(8000);
      rec.after = await ctx.js(STATE_JS);
      rec.winBefore = winBefore;
      rec.winAfter = windowState(ctx.win);
      rec.procAfter = procCount(ctx);
      rec.diff = diffState(before, rec.after);
      rec.windowDiff = diffWindowState(winBefore, rec.winAfter);
      return rec;
    },
  },
  'local-server': {
    title: '本地服务关闭后崩溃恢复',
    needsApp: true,
    async run(ctx, rec) {
      const serverPath = path.join(ROOT, 'server.js');
      const base= `http://127.0.0.1:${ctx.port || 0}`;
      // 先记录关闭前的真实响应，避免把「别的东西在回 404」误当成「服务已停」
      rec.httpBeforeClose = await httpGet(`${base}/`, 5000);
      rec.rawBeforeClose = await rawHttpGet(ctx.port, 5000);
      rec.portDebug = {
        ctxPort: ctx.port,
        envPort: process.env.PORT,
        qaPortEnv: process.env.STELLAFLIX_QA_SERVER_PORT,
      };
      let closed = false;
      try {
        const srv = require(serverPath);
        rec.listeningBeforeClose = !!srv.listening;
        rec.serverAddress = srv.address && srv.address();
        if (srv && typeof srv.close === 'function') { srv.close(); closed = true; }
      } catch (e) { rec.closeError = truncate(e.message || e, 200); }
      rec.serverClosed = closed;
      await sleep(1500);
      try { rec.listeningAfterClose = !!require(serverPath).listening; } catch (e) { rec.listeningAfterClose = null; }
      // 关闭后必须拒绝连接（证明服务真的停了，而不是只关了一个旁路对象）
      rec.httpAfterClose = await httpGet(`${base}/`, 5000);
      // 拆分两个信号：serverClosed 只表示“关闭动作执行了”，injected 要求服务真的不可达。
      rec.injected = !!(closed && rec.listeningAfterClose === false && rec.httpAfterClose && !rec.httpAfterClose.ok);
      const before = await ctx.js(STATE_JS);
      const winBefore = windowState(ctx.win);
      rec.procBefore = procCount(ctx);
      const hrefBefore = before && before.href;
      const injectedAt = Date.now();
      const crash = await crashRendererAndObserve(ctx.win, 8000);
      rec.crashInjected = crash.seen;
      if (crash.callError) rec.injectError = crash.callError;
      const recovered = await waitForRenderer(ctx, 180000, hrefBefore);
      rec.recoveredMs = recovered && recovered.at ? recovered.at - injectedAt : null;
      await sleep(6000);
      // 恢复必须重新拉起本地服务，否则渲染层会加载到空白页
      rec.httpAfterRecover = await httpGet(`${base}/`, 8000);
      rec.httpIndexAfterRecover = await httpGet(`${base}/index.html`, 8000);
      rec.after = await ctx.js(STATE_JS);
      rec.winBefore = winBefore;
      rec.winAfter = windowState(ctx.win);
      rec.procAfter = procCount(ctx);
      rec.diff = diffState(before, rec.after);
      rec.windowDiff = diffWindowState(winBefore, rec.winAfter);
      return rec;
    },
  },
  'media-process-exit': {
    title: '媒体（mpv）子进程退出',
    needsApp: true,
    async run(ctx, rec) {
      // mpv 内核是打包资产（_up_/mpv/mpv.exe + _up_/ffmpeg/mpv-1.dll），开发工作区不一定随仓库提供。
      // 缺资产时如实记为未覆盖（附证据），绝不把「没杀掉任何进程」当成注入成功。
      const mpvCtrl = require(path.join(ROOT, 'desktop', 'mpv-controller'));
      let assets = null;
      try { assets = mpvCtrl.resolveMpvAssets(); } catch (e) { rec.assetError = truncate(e.message || e, 200); }
      rec.assets = assets ? { exe: !!assets.exe, dll: !!assets.dll, missing: assets.missing } : null;
      let players = [];
      try { players = mpvCtrl.listPlayers() || []; } catch (e) { rec.listError = truncate(e.message || e, 200); }
      rec.players = players.map((p) => ({ id: p.id, pid: Number(p.pid), title: truncate(p.title || '', 80) }));
      const canInject = !!assets && !assets.missing.length && players.length > 0;
      rec.canInject = canInject;
      if (!canInject) {
        rec.uncovered = 'MPV_ASSET_OR_PLAYER_MISSING';
        rec.uncoveredReason = !assets || assets.missing.length
          ? `mpv 资产缺失: ${(assets && assets.missing || []).join(',')}`
          : '当前无 mpv 播放实例';
      }
      await ctx.js(VIDEO_OPEN_JS, 30000);
      rec.open = await ctx.cdp.setFileInputFilesabsolutePath(FIXED.video.path);
      await sleep(12000);
      rec.stateDuring = await ctx.js(VIDEO_STATE_JS, 20000);
      let mpv = canInject ? await findMpvPids() : [];
      rec.mpvPids = mpv.map((m) => m.pid);
      rec.mpvWorkingSet = mpv.map((m) => m.workingSetBytes);
      let killed = 0;
      for (const m of mpv) { try { process.kill(m.pid, 'SIGKILL'); killed += 1; } catch (e) { /* 记录但继续 */ }
      }
      rec.killed = killed;
      // 杀不到任何 mpv 进程就不算注入成功（资产缺失时旧实现会把这个假通过记成成功）。
      rec.injected = canInject && killed > 0;
      rec.procBefore = procCount(ctx);
      await sleep(10000);
      rec.stateAfterKill = await ctx.js(VIDEO_STATE_JS, 20000);
      rec.appAlive = !ctx.win.isDestroyed();
      rec.windows = windowsSnapshot(ctx.BrowserWindow);
      rec.procAfter = procCount(ctx);
      // 恢复能力：回到音乐态并重新播放，确认没有假死
      await ctx.js(`(async function () { ${TXT} try { if (window.StellaflixVideo && window.StellaflixVideo.player && window.StellaflixVideo.player.close) window.StellaflixVideo.player.close(); } catch (e) {} try { window.StellaflixVideo.state.setSpace('music'); } catch (e) {} await new Promise(function (r) { setTimeout(r, 3000); }); return 'ok'; })()`, 30000);
      const replay = await ctx.js(PLAY_JS, 40000);
      rec.replay = replay;
      rec.after = await ctx.js(STATE_JS);
      return rec;
    },
  },
};

// ---------------------------------------------------------------- 套件

async function prepare(ctx, sampler) {
  await ctx.step('warmup', 40000, SETUP_JS, { timeoutMs: 120000 });
  const tracks = await ctx.js(RESOLVE_TRACKS_JS);
  await ctx.step('start-music', 12000, PLAY_JS, { timeoutMs: 60000 });
  await ctx.step('set-space', 5000, SET_SPACE_JS, { timeoutMs: 30000 });
  const base = await ctx.js(STATE_JS);
  return { tracks, base };
}

async function runFaults(faultIds, options) {
  const opts = options || {};
  const port = opts.port || 34151;
  const ctx = await launch({ port, windowTimeoutMs: 120000 });
  const sampler = new BoundedSampler({
    app: ctx.app, win: ctx.win, intervalMs: 1000, maxSamples: 6000, winProcEvery: 10, fullEvery: 30,
  });
  const driverCtx = createCtx(ctx.win, ctx.app, sampler, createCdp(ctx.win), { scenario: 'B4', rep: 1, port });
  // createCtx 不暴露 port/BrowserWindow：故障要按端口探活、枚举窗口，必须显式注入。
  driverCtx.port = port;
  driverCtx.BrowserWindow = ctx.BrowserWindow;
  await driverCtx.install();
  sampler.start();
  const report = {
    schema: 1,
    batch: 'B4',
    startedAt: Date.now(),
    port,
    faults: {},
    environment: null,
    uncovered: [],
  };
  try {
    const prepared = await prepare(driverCtx, sampler);
    report.base = prepared.base;
    report.tracks = prepared.tracks;
    driverCtx.base = prepared.base;
    for (const id of faultIds) {
      const def = FAULTS[id];
      if (!def) { report.faults[id] = { error: 'UNKNOWN_FAULT' }; continue; }
      const rec = { id, title: def.title, injectedAt: Date.now(), events: {} };
      try {
        await def.run(driverCtx, rec);
      } catch (e) {
        rec.error = truncate(e && e.stack || e, 500);
      }
      rec.finishedAt = Date.now();
      // 相对 prepare 之后基线的差异：判断故障是否把用户状态/窗口状态带偏。
      if (rec.after) rec.diffFromBase = diffState(prepared.base, rec.after);
      report.faults[id] = rec;
      console.log(`FAULT_DONE ${id} ${rec.error ? 'ERROR=' + rec.error.slice(0, 160) : 'ok'}`);
    }
    // 未覆盖项统一汇总（例：开发工作区缺 mpv 打包资产时不得静默算通过）。
    report.uncovered = Object.keys(report.faults)
      .map((id) => ({ id, reason: report.faults[id] && report.faults[id].uncovered, detail: report.faults[id] && report.faults[id].uncoveredReason }))
      .filter((row) => row.reason);
    const { app: electronApp, screen: electronScreen } = require('electron');
    const { captureEnvironment } = require('./env');
    report.environment = await captureEnvironment({ app: electronApp, screen: electronScreen, win: ctx.win });
  } catch (e) {
    report.error = truncate(e && e.stack || e, 800);
  } finally {
    try { sampler.stop(); } catch (_e) { /* ignore */ }
    try { await ctx.cdp.detach(); } catch (_e) { /* ignore */ }
    report.finishedAt = Date.now();
    const outFile = path.join(OUT_ROOT, 'faults', `faults-${faultIds.join('_')}.json`);
    ensureDir(path.dirname(outFile));
    writeJson(outFile, report);
    console.log('FAULTS_WRITTEN ' + outFile);
    await sleep(500);
    try { ctx.app.exit(0); } catch (_e) { /* ignore */ }
  }
  return report;
}

// 连续崩溃触发恢复上限：必须安全退出，无 0 窗口僵尸进程。
async function runLimitFault(options) {
  const opts = options || {};
  const port = opts.port || 34152;
  const ctx = await launch({ port, windowTimeoutMs: 120000 });
  const sampler = new BoundedSampler({
    app: ctx.app, win: ctx.win, intervalMs: 1000, maxSamples: 3000, winProcEvery: 10, fullEvery: 30,
  });
  const driverCtx = createCtx(ctx.win, ctx.app, sampler, createCdp(ctx.win), { scenario: 'B4-LIMIT', rep: 1, port });
  driverCtx.port = port;
  driverCtx.BrowserWindow = ctx.BrowserWindow;
  await driverCtx.install();
  sampler.start();
  const report = { schema: 1, batch: 'B4', kind: 'renderer-gone-limit', startedAt: Date.now(), port, rounds: [] };
  // 上限值直接从产品源码解析，避免报告里的数字与实现脱节。
  try {
    const mainSrc = fs.readFileSync(path.join(ROOT, 'desktop', 'main.js'), 'utf8');
    const matched = mainSrc.match(/RENDERER_RECOVERY_MAX_ATTEMPTS\s*=\s*(\d+)/);
    report.maxAttempts = matched ? Number(matched[1]) : null;
  } catch (_e) { report.maxAttempts = null; }
  // quitAt 必须在 try 之外声明：finally 要读它，块级 let 会在 finally 里 ReferenceError。
  let quitAt = null;
  let windowAllClosedAt = null;
  let currentRound = 0;
  // 最后一次注入时刻：安全退出会终止**本进程**，round 对象可能来不及进报告，
  // 但退出延迟（注入 → 退出）是「有界退出」的关键证据，必须在 exit 事件里还能算出来。
  let lastInjectedAt = null;
  // 安全退出路径会直接终止主进程，finally 里的异步代码未必能跑完：
  // 必须把报告持久化挂到 quit 事件上同步落盘，否则拿不到「是否真的退出」的证据。
  const outFile = path.join(OUT_ROOT, 'faults', 'renderer-gone-limit.json');
  // 每轮都覆盖写：退出可能发生在任意时刻，只有最后一次写入的内容能活下来。
  function persist() {
    report.quitAt = quitAt;
    report.windowAllClosedAt = windowAllClosedAt;
    report.lastInjectedAt = lastInjectedAt;
    report.stillRunning = !quitAt;
    report.quitDelayMs = quitAt && lastInjectedAt ? quitAt - lastInjectedAt : null;
    try { writeJson(outFile, report); } catch (_e) { /* 进程正在退出，写不了就算了 */ }
  }
  // 兵底：退出信号一个都没收到（例如被硬杀）时，exit 事件仍然能落下最后一份证据。
  // 注意安全退出会**终止本进程**（QA 实例与工装同进程），finally 未必跑得到，
  // 而「退出后无残留 electron.exe」只能在进程内同步采样，所以挂到 exit 上。
  process.on('exit', () => {
    if (quitAt && !report.residualElectron) {
      try { report.residualElectron = sampleResidualElectron(); } catch (e) { report.residualElectron = { error: truncate(e && e.message || e, 200) }; }
    }
    persist();
  });
  try {
    await driverCtx.step('warmup', 40000, SETUP_JS, { timeoutMs: 120000 });
    await driverCtx.step('start-music', 12000, PLAY_JS, { timeoutMs: 60000 });
    ctx.app.on('quit', () => { quitAt = Date.now(); report.quitDuringRound = currentRound; persist(); });
    // 区分两个信号：window-all-closed 只表示“窗口没了”，quit 才是真的退出。
    ctx.app.on('window-all-closed', () => { windowAllClosedAt = windowAllClosedAt || Date.now(); report.windowAllClosedDuringRound = currentRound; persist(); });
    // 轮数上界从产品源码的上限推导：maxAttempts 次成功恢复后，下一次崩溃必须走到安全退出。
    const maxRounds = (report.maxAttempts || 3) + 1;
    for (let i = 1; i <= maxRounds; i += 1) {
      currentRound = i;
      const round = { i, at: Date.now() };
      const before = await driverCtx.js(RECOVERED_JS, 15000).catch(() => null);
      round.before = before;
      round.injectedAt = Date.now();
      lastInjectedAt = round.injectedAt;
      // 同样要求观测到 render-process-gone，否则「轮次计数」可能把没崩的轮也算进去。
      const crash = await crashRendererAndObserve(ctx.win, 8000);
      round.injected = crash.seen;
      if (crash.callError) round.injectError = truncate(crash.callError, 160);
      // 等恢复或退出，最多 90s
      const deadline = Date.now() + 90000;
      let outcome = 'TIMEOUT';
      while (Date.now() < deadline) {
        if (quitAt) { outcome = 'APP_QUIT'; break; }
        const wins = ctx.BrowserWindow.getAllWindows();
        if (!wins.length) { outcome = 'NO_WINDOWS'; break; }
        try {
          const st = await driverCtx.js(RECOVERED_JS, 8000);
          if (st && st.ready === 'complete' && (st.probe || st.url !== (before && before.url))) { outcome = 'RECOVERED'; break; }
        } catch (e) { /* 渲染进程刚死，查询会失败 */ }
        await sleep(2000);
      }
      round.outcome = outcome;
      round.windows = windowsSnapshot(ctx.BrowserWindow);
      report.rounds.push(round);
      // 退出可能发生在任意时刻，进程随即终止：每轮都落盘，避免证据丢失。
      round.quitDelayMs = quitAt ? quitAt - round.injectedAt : null;
      report.quitDelayMs = quitAt ? quitAt - round.injectedAt : null;
      persist();
      console.log(`LIMIT_ROUND ${i} ${outcome}`);
      if (outcome === 'APP_QUIT' || outcome === 'NO_WINDOWS') break;
      if (outcome === 'TIMEOUT') break;
      await sleep(2000);
    }
    const deadline = Date.now() + 40000;
    while (!quitAt && Date.now() < deadline) await sleep(1000);
    const lastRound = report.rounds[report.rounds.length - 1];
    report.quitDelayMs = quitAt && lastRound ? quitAt - lastRound.injectedAt : null;
  } catch (e) {
    report.error = truncate(e && e.stack || e, 600);
  } finally {
    try { sampler.stop(); } catch (_e) { /* ignore */ }
    report.finishedAt = Date.now();
    // 退出后的主机级残留证据（含自身 pid 的口径说明），避免只靠 stillRunning 自证。
    if (quitAt) report.residualElectron = sampleResidualElectron();
    persist();
    console.log('LIMIT_WRITTEN ' + outFile + ' quitAt=' + quitAt);
    if (quitAt) {
      // 已经退出：直接结束进程
      try { process.exit(0); } catch (_e) { /* ignore */ }
    }
    await sleep(500);
    try { ctx.app.exit(0); } catch (_e) { /* ignore */ }
  }
  return report;
}

module.exports = {
  FAULTS,
  STATE_JS,
  STATE_KEYS,
  runFaults,
  runLimitFault,
  diffState,
  diffWindowState,
  windowState,
  sampleResidualElectron,
};
