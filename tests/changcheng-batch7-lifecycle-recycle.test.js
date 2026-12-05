'use strict';
/**
 * 「长城」Batch 7：播放器生命周期回收契约测。
 *
 * 覆盖计划 Batch 7 完成标准：
 *   1. mpv-controller.shutdown() 必须销毁 overlay 子窗（对齐 _cleanupHandle），
 *      不能只杀进程/丢句柄，否则 alwaysOnTop 未 parent 子窗残留屏幕。
 *   2. main.js 主窗口 render-process-gone / closed 回调必须触发 mpv 回收，
 *      避免崩溃重载后旧播放器成孤儿。
 *   3. source-adapter.onPlayerClose 必须调用 SFV.sourceAdapterMpv.close()，
 *      关闭播放器时同步回收在线 mpv 内核与 overlay。
 *   4. play-orchestrator.closeBrowseBehindPlayer 命中/早退时必须撤销 12s 兜底定时器，
 *      不得悬挂定时器持有监听引用。
 *   5. stopAndClean 的 h.meta.cacheFile 死分支已处置（全仓无赋值来源）。
 *
 * 运行：node --test tests/changcheng-batch7-lifecycle-recycle.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const realCrypto = require('node:crypto');
const realOs = require('node:os');
const realPath = require('node:path');
const EventEmitter = require('node:events').EventEmitter;

const ROOT = path.resolve(__dirname, '..');
const VIDEO_DIR = path.join(ROOT, 'public', 'video');

// -----------------------------------------------------------------------
// mpv-controller vm 夹具（沿用 huilian-mpv-exit-overlay 手法）
// -----------------------------------------------------------------------

function loadMpv(options) {
  const opts = options || {};
  const createdWins = [];
  const procs = [];
  const spawnCalls = [];
  const jobAssigns = [];
  const unlinkCalls = [];

  class FakeOverlayWin extends EventEmitter {
    constructor(config) {
      super();
      this._config = config;
      this.destroyed = false;
      createdWins.push(this);
    }
    setIgnoreMouseEvents() {}
    loadURL() { return Promise.resolve(); }
    show() { this.shown = true; }
    getNativeWindowHandle() {
      return Buffer.from([0x2a, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00]);
    }
    setBounds() {}
    destroy() { this.destroyed = true; this.emit('closed'); }
  }

  class FakeProc extends EventEmitter {
    constructor() {
      super();
      this.pid = 4321;
      this.exitCode = null;
      this.killed = false;
    }
    kill() { this.killed = true; }
  }

  function makeSock() {
    const s = new EventEmitter();
    s.setEncoding = () => {};
    s.destroy = () => {};
    s.write = () => {};
    return s;
  }

  const fakeFs = {
    existsSync: () => true,
    unlinkSync: (p) => { unlinkCalls.push(p); },
  };
  const fakeNet = {
    connect: (pipePath, cb) => {
      const sock = makeSock();
      if (typeof cb === 'function') setImmediate(cb);
      return sock;
    },
  };
  const fakeCp = {
    spawn: (cmd, args) => { spawnCalls.push(args); const p = new FakeProc(); procs.push(p); return p; },
    spawnSync: () => ({ status: 0 }),
  };
  const fakeElectron = { BrowserWindow: FakeOverlayWin };

  const src = fs.readFileSync(path.join(ROOT, 'desktop', 'mpv-controller.js'), 'utf8');
  const fakeJobObject = opts.jobObject !== undefined ? opts.jobObject : {
    assign: (pid) => { jobAssigns.push(pid); return Promise.resolve({ ok: true, pid }); },
  };
  const stubs = {
    child_process: fakeCp, net: fakeNet, fs: fakeFs,
    path: realPath, os: realOs, crypto: realCrypto, electron: fakeElectron,
    './win32-job-object': fakeJobObject,
  };
  const sandbox = {
    require: (id) => stubs[id] || {},
    module: { exports: {} }, exports: {},
    __dirname: path.join(ROOT, 'desktop'),
    console, Buffer, process, setImmediate,
    // unref 定时器：command() 响应后超时定时器仍挂着，避免测试进程被拖住 10s
    setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); if (t && t.unref) t.unref(); return t; },
    clearTimeout: (id) => clearTimeout(id),
    Math, Number, String, Object, Array, JSON, Promise, Error, Date, Map, Set, RegExp,
  };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: 'mpv-controller.js' });
  const mpv = sandbox.module.exports;
  mpv.setConfig({ mpv: { enableLogging: false } });
  return { mpv, procs, createdWins, spawnCalls, jobAssigns, unlinkCalls };
}

test('Batch7：shutdown() 遍历句柄必须销毁 overlay 子窗并移除句柄', async () => {
  const { mpv, createdWins } = loadMpv();
  const r = await mpv.createOverlay({ url: 'D:/dl/a.mkv', title: 'a.mkv', x: 0, y: 0, width: 640, height: 360 });
  assert.strictEqual(r.ok, true, '前置：overlay 应创建成功');
  const playerId = r.data.playerId;
  assert.strictEqual(createdWins.length, 1, '前置：应创建一个 overlay 子窗');
  assert.strictEqual(createdWins[0].destroyed, false, '前置：overlay 窗尚未销毁');

  await mpv.shutdown();

  assert.strictEqual(createdWins[0].destroyed, true,
    '修复后：退出路径必须销毁 overlay（否则 alwaysOnTop 未 parent 子窗残留且句柄丢弃后无法再清理）');
  assert.strictEqual(mpv._getHandlesForTest().has(playerId), false, 'shutdown 后句柄表应清空');
});

test('Batch7：stopAndClean 不再读取从未赋值的 cacheFile（死分支已删除）', async () => {
  const src = fs.readFileSync(path.join(ROOT, 'desktop', 'mpv-controller.js'), 'utf8');
  assert.doesNotMatch(src, /cacheFile/, 'mpv-controller 不得再保留无赋值来源的 cacheFile 死分支');

  const { mpv, unlinkCalls } = loadMpv();
  const written = [];
  const handle = {
    id: 'mpv-dead-cache',
    meta: { cacheFile: 'D:/cache/should-not-delete.bin' },
    proc: { exitCode: 0 },
    socket: {
      setEncoding: () => {},
      destroy: () => {},
      write: (payload) => {
        written.push(payload);
        const rid = JSON.parse(payload).request_id;
        const p = handle._pending.get(rid);
        handle._pending.delete(rid);
        if (p) p.resolve({ request_id: rid, error: 'success', data: null });
      },
    },
    pipePath: '',
    eventHandlers: new Map(),
    _reqId: 1,
    _pending: new Map(),
  };
  mpv._getHandlesForTest().set(handle.id, handle);

  await mpv.stopAndClean(handle.id);

  assert.strictEqual(written.length, 1, 'stopAndClean 应仍发送 stop 命令');
  assert.deepStrictEqual(JSON.parse(written[0]).command, ['stop'], '命令应为 stop');
  assert.deepStrictEqual(unlinkCalls, [], '不得再尝试删除未赋值的 cacheFile');
  mpv._getHandlesForTest().delete(handle.id);
});

// -----------------------------------------------------------------------
// main.js 生命周期回收（静态契约，沿用 main-window-runtime-recovery 手法）
// -----------------------------------------------------------------------

function sourceBlock(text, startNeedle, endNeedle) {
  const start = text.indexOf(startNeedle);
  assert(start >= 0, `missing source block: ${startNeedle}`);
  const end = text.indexOf(endNeedle, start + startNeedle.length);
  assert(end > start, `missing source block terminator: ${endNeedle}`);
  return text.slice(start, end);
}

test('Batch7：main.js render-process-gone 回调必须回收 mpv（含 overlay）', () => {
  const mainText = fs.readFileSync(path.join(ROOT, 'desktop', 'main.js'), 'utf8');
  const goneBlock = sourceBlock(mainText, "win.webContents.on('render-process-gone'", "win.on('unresponsive'");
  assert.match(goneBlock, /mpvController\.shutdown\(\)/,
    '渲染进程消失必须触发 mpv 回收，否则崩溃重载后旧播放器成孤儿');
});

test('Batch7：main.js 主窗口 closed 回调必须回收 mpv（含 overlay）', () => {
  const mainText = fs.readFileSync(path.join(ROOT, 'desktop', 'main.js'), 'utf8');
  const closedBlock = sourceBlock(mainText, "win.on('closed'", "win.on('enter-full-screen'");
  assert.match(closedBlock, /mpvController\.shutdown\(\)/,
    '主窗关闭必须回收 mpv，避免残留子窗/进程');
});

// -----------------------------------------------------------------------
// source-adapter.onPlayerClose 关闭在线 mpv 内核
// -----------------------------------------------------------------------

function makeRendererSandbox(extra) {
  const listeners = {};
  const sandbox = Object.assign({
    console: { log() {}, warn() {}, error() {}, info() {} },
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id),
    Promise: Promise,
    Date: Date,
    URL: URL,
    Math: Math,
    JSON: JSON,
    RegExp: RegExp,
    String: String,
    Number: Number,
    Object: Object,
    Array: Array,
    Error: Error,
    encodeURIComponent,
    decodeURIComponent,
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    removeEventListener(type, fn) {
      const arr = listeners[type] || [];
      const i = arr.indexOf(fn);
      if (i >= 0) arr.splice(i, 1);
    },
    __dispatch(type, detail) {
      (listeners[type] || []).slice().forEach((fn) => fn({ type, detail }));
    },
    __listenerCount(type) { return (listeners[type] || []).length; },
    __timers: new Set(),
  }, extra || {});
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  return sandbox;
}

function loadSourceAdapter(sandbox) {
  vm.runInContext(fs.readFileSync(path.join(VIDEO_DIR, 'source-adapter-core.js'), 'utf8'), sandbox);
  vm.runInContext(fs.readFileSync(path.join(VIDEO_DIR, 'source-adapter.js'), 'utf8'), sandbox);
  return sandbox.StellaflixVideo;
}

test('Batch7：onPlayerClose 必须调用 sourceAdapterMpv.close() 回收在线内核', () => {
  const calls = [];
  const sandbox = makeRendererSandbox({
    location: { href: 'http://localhost:3000/', origin: 'http://localhost:3000' },
    document: undefined,
    StellaflixVideo: {
      player: { getVideoEl: () => null },
      sourceAdapterHls: { destroy() { calls.push('hls:destroy'); } },
      sourceAdapterMpv: { close() { calls.push('mpv:close'); } },
    },
  });
  const SFV = loadSourceAdapter(sandbox);
  assert.strictEqual(typeof SFV.source.onPlayerClose, 'function', '前置：onPlayerClose 已导出');

  SFV.source.onPlayerClose();

  assert.ok(calls.indexOf('mpv:close') >= 0,
    '关闭播放器必须调用 sourceAdapterMpv.close()，否则 overlay/mpv 进程残留');
  assert.deepStrictEqual(calls, ['hls:destroy', 'mpv:close'], 'HLS 与 mpv 两个内核都应被回收');
});

test('Batch7：sourceAdapterMpv.close 缺失时 onPlayerClose 不抛（兼容旧加载序）', () => {
  const sandbox = makeRendererSandbox({
    location: { href: 'http://localhost:3000/', origin: 'http://localhost:3000' },
    document: undefined,
    StellaflixVideo: {
      player: { getVideoEl: () => null },
      sourceAdapterHls: { destroy() {} },
      // 无 sourceAdapterMpv
    },
  });
  const SFV = loadSourceAdapter(sandbox);
  assert.doesNotThrow(() => SFV.source.onPlayerClose());
});

// -----------------------------------------------------------------------
// play-orchestrator.closeBrowseBehindPlayer 定时器清理
// -----------------------------------------------------------------------

function loadOrchestrator(sandbox) {
  vm.runInContext(fs.readFileSync(path.join(VIDEO_DIR, 'play-orchestrator.js'), 'utf8'), sandbox);
  return sandbox.StellaflixVideo;
}

const fakeView = {
  key: 'cms:1', title: '测试片', year: '2026',
  source: { id: 'cms:1', name: '源1' }, vodId: '9',
};
const fakeEp = { index: 0, name: '第1集', url: 'http://elsewhere.example.com/share/hash123' };
const fakePlay = { episodes: [fakeEp] };

function baseDeps(counter) {
  return {
    toast() {},
    recordMeta() {},
    recordHistory() {},
    resolvePic() { return ''; },
    captureReturn() {},
    close() { counter.closeCount += 1; },
  };
}

test('Batch7：player-open 命中后必须撤销 12s 兜底定时器（不悬挂）', () => {
  const counter = { closeCount: 0 };
  const activeTimers = new Set();
  let nextTimerId = 1;
  const cleared = [];
  const sandbox = makeRendererSandbox({
    setTimeout: (fn, ms) => {
      const id = { id: nextTimerId++ };
      activeTimers.add(id);
      return id;
    },
    clearTimeout: (id) => { cleared.push(id); activeTimers.delete(id); },
    StellaflixVideo: {
      player: {
        isOpen: () => false,
        getVideoEl: () => null,
        setMeta() {}, setPlaylist() {}, setPlayEpisodeAt() {}, setRoads() {}, setPlayNext() {},
        openUrl() {},
      },
      source: { open: () => new Promise(() => {}) },
    },
  });
  const SFV = loadOrchestrator(sandbox);
  SFV.playOrchestrator.init(baseDeps(counter));
  SFV.playOrchestrator.play(fakeView, fakeEp, fakePlay);

  assert.strictEqual(activeTimers.size, 1, '前置：等待 player-open 期间应存在 1 个兜底定时器');
  const timer = Array.from(activeTimers)[0];

  sandbox.__dispatch('sfv:player-open', { id: 'cms:1:9:0' });

  assert.strictEqual(counter.closeCount, 1, '事件命中后应关闭浏览层');
  assert.deepStrictEqual(cleared, [timer], '命中后必须 clearTimeout 撤销兜底定时器');
  assert.strictEqual(activeTimers.size, 0, '不得遗留悬挂定时器');
});

test('Batch7：播放器已可见时立即关层且不安排兜底定时器', () => {
  const counter = { closeCount: 0 };
  const activeTimers = new Set();
  const sandbox = makeRendererSandbox({
    setTimeout: (fn, ms) => { const id = {}; activeTimers.add(id); return id; },
    clearTimeout: () => {},
    StellaflixVideo: {
      player: {
        isOpen: () => true,
        getVideoEl: () => null,
        setMeta() {}, setPlaylist() {}, setPlayEpisodeAt() {}, setRoads() {}, setPlayNext() {},
      },
      source: { open: () => true },
    },
  });
  const SFV = loadOrchestrator(sandbox);
  SFV.playOrchestrator.init(baseDeps(counter));
  SFV.playOrchestrator.play(fakeView, fakeEp, fakePlay);
  assert.strictEqual(counter.closeCount, 1, '应立即关层');
  assert.strictEqual(activeTimers.size, 0, '同步可见路径不应留下任何定时器');
});

// -----------------------------------------------------------------------
// source-adapter-mpv.open 在途关闭的失效守卫（reviewer 返修）
// -----------------------------------------------------------------------

function loadMpvAdapter(sandbox) {
  vm.runInContext(fs.readFileSync(path.join(VIDEO_DIR, 'source-adapter-mpv.js'), 'utf8'), sandbox);
  return sandbox.StellaflixVideo.sourceAdapterMpv;
}

test('Batch7 reviewer：createOverlay 在途 close() 后不得留下 session/overlay/命令', async () => {
  let resolveCreate = null;
  const destroyed = [];
  const commands = [];
  const properties = [];
  const events = [];
  const player = {
    createOverlay: () => new Promise((resolve) => { resolveCreate = resolve; }),
    destroyOverlay: (id) => { destroyed.push(id); return Promise.resolve({ ok: true }); },
    setProperty: (id, name) => { properties.push([name]); return Promise.resolve({ ok: true }); },
    command: (id, arr) => { commands.push(arr); return Promise.resolve({ ok: true }); },
    onEvent: (id, ev) => { events.push(ev); return () => {}; },
    setBounds: () => Promise.resolve({ ok: true }),
  };
  const store = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  const sandbox = makeRendererSandbox({
    localStorage: store,
    URL: URL,
    CustomEvent: function (o) { return o || {}; },
    Event: function () { return {}; },
    document: undefined,
    stellaflixVideo: { player },
    StellaflixVideo: { player },
  });
  const SFV = loadMpvAdapter(sandbox);

  const pending = SFV.open(
    () => ({ x: 0, y: 0, width: 800, height: 450 }),
    'http://elsewhere.example.com/a.mkv',
    { title: 'a.mkv' }
  );
  await new Promise((r) => setImmediate(r)); // 等 createOverlay 真正发出、处于在途
  assert.strictEqual(typeof resolveCreate, 'function', '前置：createOverlay 应已调用且在途');
  assert.strictEqual(SFV._test._getSession(), null, '前置：createOverlay 在途尚无会话');

  // 用户在 createOverlay IPC 在途时关闭播放器（session===null，旧实现直接返回）
  await SFV.close();
  resolveCreate({ ok: true, data: { playerId: 'ghost-player', overlayId: 'ghost-overlay' } });
  const result = await pending;

  assert.strictEqual(result, false, '被顶掉的续段应回退');
  assert.strictEqual(SFV._test._getSession(), null, '不得赋值新 session（否则成幽灵 alwaysOnTop 窗）');
  assert.deepStrictEqual(destroyed, ['ghost-player'], '必须回收刚建出的 overlay');
  assert.deepStrictEqual(properties, [], '放弃后不得再设属性');
  assert.deepStrictEqual(commands, [], '放弃后不得发 loadfile');
  assert.deepStrictEqual(events, [], '放弃后不得注册事件监听');
});

test('Batch7 reviewer：正常路径不受 open 代次守卫影响', async () => {
  const commands = [];
  const properties = [];
  const player = {
    createOverlay: () => Promise.resolve({ ok: true, data: { playerId: 'p1', overlayId: 'o1' } }),
    destroyOverlay: () => Promise.resolve({ ok: true }),
    setProperty: (id, name) => { properties.push(name); return Promise.resolve({ ok: true }); },
    command: (id, arr) => { commands.push(arr); return Promise.resolve({ ok: true }); },
    onEvent: () => () => {},
    setBounds: () => Promise.resolve({ ok: true }),
  };
  const store = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  const sandbox = makeRendererSandbox({
    localStorage: store,
    URL: URL,
    CustomEvent: function (o) { return o || {}; },
    Event: function () { return {}; },
    document: undefined,
    stellaflixVideo: { player },
    StellaflixVideo: { player },
  });
  const SFV = loadMpvAdapter(sandbox);

  const result = await SFV.open(
    () => ({ x: 0, y: 0, width: 800, height: 450 }),
    'http://elsewhere.example.com/b.mkv',
    { title: 'b.mkv' }
  );

  assert.strictEqual(result, true, '正常起播应成功接管');
  assert.ok(SFV._test._getSession() && SFV._test._getSession().playerId === 'p1', '会话应建立');
  assert.deepStrictEqual(properties, ['http-header-fields'], '先设头再 loadfile');
  assert.strictEqual(JSON.stringify(commands),
    JSON.stringify([['loadfile', 'http://elsewhere.example.com/b.mkv']]), '随后 loadfile');
  await SFV.close();
  assert.strictEqual(SFV._test._getSession(), null, 'close 后会话清空');
});
