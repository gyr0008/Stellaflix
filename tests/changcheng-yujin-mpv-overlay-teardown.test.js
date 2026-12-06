'use strict';
/**
 * 长城·余烬 Batch E3：mpv overlayWin 销毁收口
 * ----------------------------------------------------------------------------
 * 目标：destroyPlayer / destroyAllPlayers 不再遗漏 overlay 子窗；所有回收路径统一复用
 * 幂等 helper `_teardownOverlay`（try/catch destroy + 置 null）。
 *
 * overlay 为 alwaysOnTop 未 parent 子窗（见 desktop/mpv-controller.js createOverlay）：
 * 若某条回收路径漏销毁，句柄被 delete 后渲染层 destroyOverlay 将永远触不到该窗，
 * 画面残留屏幕且无法经停播清理（泄漏）。
 *
 * 手法：vm 载入 mpv-controller 源码 + stub require（child_process/net/fs/electron），
 * 真跑 createOverlay 拿 overlay 句柄，再分别驱动 destroyPlayer（正常 / 已退出 / 兜底强杀）、
 * destroyAllPlayers（skipOverlays true/false）、进程 exit 回调、destroyOverlay，断言回收行为。
 * 不新增 desktop 公开面（仅用既有 _getHandlesForTest 观测/注入句柄表）。
 * 运行：node --test tests/changcheng-yujin-mpv-overlay-teardown.test.js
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

/**
 * vm 载入 mpv-controller 源码 + stub require。
 * opts.killNoop=true 时 FakeProc.kill 不置 killed/exitCode，用于驱动
 * _waitForExit 超时 → _killProcessTree 兜底强杀路径。
 */
function loadMpv(options) {
  const opts = options || {};
  const createdWins = [];
  const procs = [];
  const spawnCalls = [];
  const spawnSyncCalls = [];

  class FakeOverlayWin extends EventEmitter {
    constructor(config) {
      super();
      this._config = config;
      this.destroyed = false;
      this.destroyCount = 0;
      createdWins.push(this);
    }
    setIgnoreMouseEvents() {}
    loadURL() { return Promise.resolve(); }
    show() { this.shown = true; }
    getNativeWindowHandle() {
      return Buffer.from([0x2a, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00]);
    }
    setBounds() {}
    destroy() { this.destroyed = true; this.destroyCount += 1; this.emit('closed'); }
  }

  class FakeProc extends EventEmitter {
    constructor() {
      super();
      this.pid = 4321;
      this.exitCode = null;
      this.killed = false;
      this._killNoop = !!opts.killNoop;
    }
    kill() { if (this._killNoop) return; this.killed = true; }
  }

  function makeSock() {
    const s = new EventEmitter();
    s.setEncoding = () => {};
    s.destroy = () => {};
    s.write = () => {};
    return s;
  }

  const fakeFs = { existsSync: () => true, unlinkSync: () => {} };
  const fakeNet = {
    connect: (pipePath, cb) => {
      const sock = makeSock();
      if (typeof cb === 'function') setImmediate(cb);
      return sock;
    },
  };
  const fakeCp = {
    spawn: (cmd, args) => { spawnCalls.push(args); const p = new FakeProc(); procs.push(p); return p; },
    spawnSync: (cmd, args) => { spawnSyncCalls.push({ cmd, args }); return { status: 0 }; },
  };
  const fakeElectron = { BrowserWindow: FakeOverlayWin };

  const src = fs.readFileSync(path.join(__dirname, '..', 'desktop', 'mpv-controller.js'), 'utf8');
  const fakeJobObject = opts.jobObject !== undefined ? opts.jobObject : { assign: () => Promise.resolve({ ok: true }) };
  const stubs = {
    child_process: fakeCp, net: fakeNet, fs: fakeFs,
    path: realPath, os: realOs, crypto: realCrypto, electron: fakeElectron,
    './win32-job-object': fakeJobObject,
  };
  const sandbox = {
    require: (id) => stubs[id] || {},
    module: { exports: {} }, exports: {},
    __dirname: path.join(__dirname, '..', 'desktop'),
    console, Buffer, process, setImmediate, setTimeout, clearTimeout,
    Math, Number, String, Object, Array, JSON, Promise, Error, Date, Map, Set, RegExp,
  };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: 'mpv-controller.js' });
  const mpv = sandbox.module.exports;
  mpv.setConfig({ mpv: { enableLogging: false } });
  return { mpv, procs, createdWins, spawnCalls, spawnSyncCalls };
}

/** 建一个 overlay 实例，返回加载上下文（句柄表里应有且仅有一个玩家）。 */
async function createOverlayFixture(url) {
  const ctx = loadMpv();
  const r = await ctx.mpv.createOverlay({
    url: url || 'D:/dl/e3.mkv', title: 'e3.mkv', x: 0, y: 0, width: 640, height: 360,
  });
  assert.strictEqual(r.ok, true, '前置：overlay 应创建成功');
  return ctx;
}

/** 取当前句柄表里唯一句柄的 id。 */
function soleId(mpv) {
  const keys = Array.from(mpv._getHandlesForTest().keys());
  assert.strictEqual(keys.length, 1, '前置：句柄表应恰有一个句柄');
  return keys[0];
}

test('E3：destroyPlayer 正常路径（SIGTERM 生效）销毁 overlayWin 并移除句柄', async () => {
  const { mpv, createdWins } = await createOverlayFixture();
  const handles = mpv._getHandlesForTest();
  const id = soleId(mpv);
  const win = createdWins[0];
  assert.strictEqual(win.destroyed, false, '前置：overlay 尚未销毁');

  const ok = await mpv.destroyPlayer(id);

  assert.strictEqual(ok, true);
  assert.strictEqual(win.destroyed, true, '正常销毁必须回收 overlay 子窗');
  assert.strictEqual(handles.has(id), false, '句柄应从 _handles 移除');
});

test('E3：destroyPlayer 进程已退出分支（exitCode !== null）同样销毁 overlayWin', async () => {
  const { mpv, procs, createdWins } = await createOverlayFixture();
  const handles = mpv._getHandlesForTest();
  const id = soleId(mpv);
  const win = createdWins[0];
  // 模拟进程已退出但 exit 回调尚未消费：直接置 exitCode，走 !proc || exitCode!==null 分支
  procs[procs.length - 1].exitCode = 0;

  const ok = await mpv.destroyPlayer(id);

  assert.strictEqual(ok, true);
  assert.strictEqual(win.destroyed, true, '已退出分支也必须回收 overlay 子窗');
  assert.strictEqual(handles.has(id), false, '句柄应从 _handles 移除');
});

test('E3：destroyPlayer 兜底强杀路径（SIGTERM 无效 → taskkill/SIGKILL）仍销毁 overlayWin', async () => {
  const { mpv, procs, createdWins, spawnSyncCalls } = await (async () => {
    const ctx = loadMpv({ killNoop: true });
    const r = await ctx.mpv.createOverlay({
      url: 'D:/dl/e3-fallback.mkv', title: 'e3.mkv', x: 0, y: 0, width: 640, height: 360,
    });
    assert.strictEqual(r.ok, true, '前置：overlay 应创建成功');
    return ctx;
  })();
  const handles = mpv._getHandlesForTest();
  const id = soleId(mpv);
  const win = createdWins[0];

  const ok = await mpv.destroyPlayer(id);

  assert.strictEqual(ok, true);
  assert.strictEqual(win.destroyed, true, '兜底强杀路径也必须回收 overlay 子窗');
  assert.strictEqual(handles.has(id), false, '句柄应从 _handles 移除');
  // 佐证确实走了兜底：win32 调 taskkill，非 win32 调 proc.kill('SIGKILL')
  if (process.platform === 'win32') {
    assert.ok(spawnSyncCalls.some((c) => c.cmd === 'taskkill'), '兜底应调用 taskkill /T /F');
  } else {
    assert.strictEqual(procs[procs.length - 1].killed, true, '兜底应调 proc.kill(SIGKILL)');
  }
});

test('E3：destroyAllPlayers(skipOverlays:true) 保留 overlay 与句柄', async () => {
  const { mpv, createdWins } = await createOverlayFixture();
  const handles = mpv._getHandlesForTest();
  const id = soleId(mpv);

  const ok = await mpv.destroyAllPlayers({ skipOverlays: true });

  assert.strictEqual(ok, true);
  assert.strictEqual(createdWins[0].destroyed, false, 'skipOverlays=true 不得销毁 overlay');
  assert.strictEqual(handles.has(id), true, 'skipOverlays=true 应保留句柄（overlay 仍在屏幕上使用）');
});

test('E3：destroyAllPlayers(skipOverlays:false 与缺省) 委托 destroyPlayer 销毁 overlay', async () => {
  const a = await createOverlayFixture('D:/dl/e3-all-1.mkv');
  const okA = await a.mpv.destroyAllPlayers({ skipOverlays: false });
  assert.strictEqual(okA, true);
  assert.strictEqual(a.createdWins[0].destroyed, true, 'skipOverlays=false 应销毁 overlay');
  assert.strictEqual(a.mpv._getHandlesForTest().size, 0, '句柄应清空');

  const b = await createOverlayFixture('D:/dl/e3-all-2.mkv');
  const okB = await b.mpv.destroyAllPlayers();
  assert.strictEqual(okB, true);
  assert.strictEqual(b.createdWins[0].destroyed, true, '缺省（等价 skipOverlays=false）应销毁 overlay');
  assert.strictEqual(b.mpv._getHandlesForTest().size, 0, '句柄应清空');
});

test('E3：同一 handle 被 teardown 两次幂等——不抛错且不重复 destroy', async () => {
  const { mpv, createdWins } = await createOverlayFixture();
  const handles = mpv._getHandlesForTest();
  const id = soleId(mpv);
  const win = createdWins[0];
  const handle = handles.get(id);

  const first = await mpv.destroyOverlay(id);
  assert.strictEqual(first, true);
  assert.strictEqual(win.destroyed, true);
  assert.strictEqual(win.destroyCount, 1, '首次 teardown 应 destroy 一次');
  assert.strictEqual(handle.overlayWin, null, '首次 teardown 后引用须清空');

  // 模拟并发/重复回收：同一句柄再次进入 destroyPlayer（如 destroyPlayer 与进程 exit 回调竞争）
  handles.set(id, handle);
  let threw = null;
  try { await mpv.destroyPlayer(id); } catch (e) { threw = e; }
  assert.strictEqual(threw, null, '重复 teardown 不得抛错');
  assert.strictEqual(win.destroyCount, 1, 'overlayWin 已置 null，不得重复 destroy');
  assert.strictEqual(handles.has(id), false, '句柄应被回收');
});

test('E3 回归：进程 exit 回调 → _cleanupHandle 仍销毁 overlayWin 并移除句柄', async () => {
  const { mpv, procs, createdWins } = await createOverlayFixture();
  const handles = mpv._getHandlesForTest();
  const id = soleId(mpv);
  const win = createdWins[0];

  procs[procs.length - 1].exitCode = 1;
  procs[procs.length - 1].emit('exit', 1);

  assert.strictEqual(win.destroyed, true, '_cleanupHandle 必须销毁 overlay（复用 helper 后行为不变）');
  assert.strictEqual(handles.has(id), false, '句柄应从 _handles 移除');
});

test('E3：destroyOverlay 后 overlayWin 引用为 null', async () => {
  const { mpv, createdWins } = await createOverlayFixture();
  const handles = mpv._getHandlesForTest();
  const id = soleId(mpv);
  const handle = handles.get(id);
  assert.strictEqual(handle.overlayWin, createdWins[0], '前置：句柄应持有 overlayWin');

  const ok = await mpv.destroyOverlay(id);

  assert.strictEqual(ok, true);
  assert.strictEqual(handle.overlayWin, null, 'destroyOverlay 必须清空 overlayWin 引用');
  assert.strictEqual(createdWins[0].destroyed, true, 'overlay 窗应被销毁');
});
