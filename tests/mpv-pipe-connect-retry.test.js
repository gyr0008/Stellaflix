'use strict';

/**
 * R2-1c 回归：mpv IPC 命名管道连接的重试语义。
 * ----------------------------------------------------------------------------
 * 真机证据（2026-12-13，隔离 userData 的 Electron QA 实例）：
 *   spawn 后 ~7ms 发起 net.connect，而 mpv 实测 ~30~46ms 才创建
 *   \\.\pipe\<id>；Windows 对不存在管道立即 ENOENT 且不重试，
 *   导致 createPlayer 直接被拒（渲染层报 connect ENOENT）。
 *
 * 本测覆盖：
 *   - ENOENT 后重试成功 → 正常起播；
 *   - ECONNREFUSED 同样重试（管道已建、尚未 accept）；
 *   - 非瞬时错误（如 EACCES）不重试、立即上抛；
 *   - mpv 在管道就绪前退出 → 快速失败（code=MPV_EXITED），不空等满预算。
 *
 * 手法：vm 载入 mpv-controller 源码 + 假 child_process/net/fs。
 * 运行：node --test tests/mpv-pipe-connect-retry.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const ROOT = path.join(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'desktop', 'mpv-controller.js'), 'utf8');

function loadMpv(netBehavior, options) {
  const opts = options || {};
  const spawnCalls = [];
  class FakeProc extends EventEmitter {
    constructor() { super(); this.pid = 4321; this.exitCode = null; this.killed = false; }
    kill() { this.killed = true; this.exitCode = 0; }
  }
  const fakeFs = { existsSync: () => true, unlinkSync: () => {} };
  let connectCalls = 0;
  const fakeNet = {
    connect: (p, cb) => {
      connectCalls += 1;
      const s = new EventEmitter();
      s.setEncoding = () => {}; s.destroy = () => {}; s.write = () => {};
      netBehavior(s, connectCalls, cb);
      return s;
    },
  };
  const fakeCp = {
    spawn: (cmd, args) => {
      spawnCalls.push(args);
      const proc = new FakeProc();
      if (opts.exitBeforePipeReady) setImmediate(() => { proc.exitCode = 1; proc.emit('exit', 1); });
      return proc;
    },
    spawnSync: () => ({ status: 0 }),
  };
  const stubs = {
    child_process: fakeCp, net: fakeNet, fs: fakeFs,
    path: require('node:path'), os: require('node:os'), crypto: require('node:crypto'),
    electron: {},
    './win32-job-object': { assign: () => Promise.resolve({ ok: true }) },
  };
  const sandbox = {
    require: (id) => (Object.prototype.hasOwnProperty.call(stubs, id) ? stubs[id] : {}),
    module: { exports: {} }, exports: {},
    __dirname: path.join(ROOT, 'desktop'),
    console, Buffer, process, setImmediate, setTimeout, clearTimeout,
    Math, Number, String, Object, Array, JSON, Promise, Error, Date, Map, Set, RegExp,
  };
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox, { filename: 'mpv-controller.js' });
  const mpv = sandbox.module.exports;
  mpv.setConfig({ mpv: { enableLogging: false } });
  return { mpv, spawnCalls, connectCalls: () => connectCalls };
}

test('R2-1c-mpv：ENOENT 视为管道未就绪，重试后成功则正常起播', async () => {
  const h = loadMpv((sock, n, cb) => {
    if (n === 1) setImmediate(() => sock.emit('error', Object.assign(new Error('connect ENOENT'), { code: 'ENOENT' })));
    else setImmediate(cb);
  });
  const r = await h.mpv.createPlayer({ url: 'http://127.0.0.1:1/x.mp4', profile: 'stream' });
  assert.ok(r && r.id, '应返回 player id');
  assert.ok(h.connectCalls() >= 2, '应发生过重试（connect 调用次数=' + h.connectCalls() + '）');
});

test('R2-1c-mpv：ECONNREFUSED 同属瞬时未就绪，同样重试', async () => {
  const h = loadMpv((sock, n, cb) => {
    if (n <= 2) setImmediate(() => sock.emit('error', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })));
    else setImmediate(cb);
  });
  const r = await h.mpv.createPlayer({ url: 'x.mp4' });
  assert.ok(r && r.id);
  assert.strictEqual(h.connectCalls(), 3);
});

test('R2-1c-mpv：非瞬时错误不重试、立即上抛', async () => {
  const h = loadMpv((sock, _n, _cb) => {
    setImmediate(() => sock.emit('error', Object.assign(new Error('connect EACCES'), { code: 'EACCES' })));
  });
  await assert.rejects(
    () => h.mpv.createPlayer({ url: 'x.mp4' }),
    (err) => err && err.code === 'EACCES'
  );
  assert.strictEqual(h.connectCalls(), 1, 'EACCES 不应触发重试');
});

test('R2-1c-mpv：进程在管道就绪前退出 → 快速失败（MPV_EXITED），不空等预算', async () => {
  const h = loadMpv((sock, _n, _cb) => {
    // 每次都 ENOENT：若实现退化成无脑重试，本测会在 5s 预算后才失败
    setImmediate(() => sock.emit('error', Object.assign(new Error('connect ENOENT'), { code: 'ENOENT' })));
  }, { exitBeforePipeReady: true });
  const t0 = Date.now();
  await assert.rejects(
    () => h.mpv.createPlayer({ url: 'x.mp4' }),
    (err) => err && err.code === 'MPV_EXITED'
  );
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 2000, '应在进程退出后快速失败，实际 ' + elapsed + 'ms');
});
