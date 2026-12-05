'use strict';
/**
 * 「长城」Batch 5：影视态 IPC 安全加固契约测。
 * ----------------------------------------------------------------------------
 * 覆盖计划 Batch 5 完成标准：
 *   1. 伪造 senderFrame / 非可信 sender 的 IPC 调用被拒（{ok:false,error}），不触达下游；
 *   2. mpv-command / mpv-get-property / mpv-set-property 白名单：危险命令（run/subprocess/script 等）
 *      与危险属性（script/config/object 等）被拒，合法调用方（source-adapter-mpv、huilian-player-bar）
 *      用到的 loadfile / time-pos / duration / pause / volume / http-header-fields 全部放行；
 *   3. mpv-controller spawn argv 中 URL 之前存在 `--` 终止符，`-` 开头的 URL/extraArgs 不得被解析为选项；
 *   4. 静态契约：白名单逐个对齐 public/video 渲染层真实使用点；main.js 必须把 isTrustedMainWindowIpc
 *      注入 initVideoIpc（复用而非另写一套校验）。
 *
 * 手法：vm 载入 ipc-video.js 源码 + stub electron/控制器；mpv-controller 用假 spawn/net/fs harness。
 * 运行：node --test tests/changcheng-batch5-ipc-hardening.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');

// ---------------------------------------------------------------------------
// ipc-video.js 加载 harness
// ---------------------------------------------------------------------------

/** 构造一个复刻 desktop/main.js isTrustedMainWindowIpc 语义的校验器（仅用于驱动 handler 行为）。 */
function makeTrustEnv() {
  const winContents = { isDestroyed: () => false, getURL: () => 'file:///app/index.html' };
  const mainWindow = { isDestroyed: () => false, webContents: winContents };
  const checker = (event) => {
    try {
      if (!event || !event.sender || !mainWindow || mainWindow.isDestroyed()) return false;
      if (event.sender !== mainWindow.webContents || event.sender.isDestroyed()) return false;
      if (event.senderFrame && event.senderFrame.parent) return false;
      const url = (event.senderFrame && event.senderFrame.url) || event.sender.getURL();
      return url === 'file:///app/index.html';
    } catch (_) {
      return false;
    }
  };
  const trustedEvent = () => ({ sender: winContents, senderFrame: { url: 'file:///app/index.html' } });
  const forgedSubframe = () => ({ sender: winContents, senderFrame: { url: 'https://evil.example/x.html', parent: {} } });
  const forgedUrl = () => ({ sender: winContents, senderFrame: { url: 'https://evil.example/index.html' } });
  return { checker, trustedEvent, forgedSubframe, forgedUrl };
}

/**
 * vm 载入 ipc-video.js，initIpc(options) 后返回 { handlers, sandbox }。
 * mpvStub 记录 command/getProperty/setProperty/createPlayer 调用。
 */
function loadIpcVideo(opts) {
  const o = opts || {};
  const src = fs.readFileSync(path.join(ROOT, 'desktop', 'ipc-video.js'), 'utf8');
  const handlers = {};
  const calls = { command: [], getProperty: [], setProperty: [], createPlayer: [] };
  const mpvCtrlStub = {
    setConfig: () => {},
    setEventBroadcast: () => {},
    createPlayer: (opts2) => { calls.createPlayer.push(opts2); return Promise.resolve({ id: 'mpv-t', pid: 1 }); },
    destroyPlayer: () => Promise.resolve(true),
    command: (id, cmd) => { calls.command.push([id, cmd]); return Promise.resolve({ data: {} }); },
    getProperty: (id, name) => { calls.getProperty.push([id, name]); return Promise.resolve(0); },
    setProperty: (id, name, value) => { calls.setProperty.push([id, name, value]); return Promise.resolve({}); },
    seek: () => Promise.resolve({}),
    stopAndClean: () => Promise.resolve({}),
    resolveMpvAssets: () => ({}),
    listPlayers: () => [],
    createOverlay: () => Promise.resolve({ ok: true, data: {} }),
    destroyOverlay: () => Promise.resolve(true),
    setOverlayRect: () => true,
  };
  const stubs = {
    electron: { ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } } },
    './mpv-controller': mpvCtrlStub,
    './download-manager': { setConfig: () => {}, start: () => Promise.resolve(), addTorrent: () => Promise.resolve({}), listTorrents: () => Promise.resolve([]), getTorrentFiles: () => Promise.resolve([]), deleteTorrent: () => Promise.resolve(true), getProgress: () => Promise.resolve({}) },
    './ffprobe': { setConfig: () => {}, probe: () => Promise.resolve({}) },
    './video-config': { get: () => ({ mpv: {} }) },
    './protocol-adapters': { emby: {}, alist: {}, aliyun: {}, webdav: {} },
  };
  const sandbox = { require: (id) => stubs[id] || {}, console, module: { exports: {} }, __dirname: path.join(ROOT, 'desktop') };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: 'ipc-video.js' });
  sandbox.module.exports.initIpc(o.initOptions || {});
  return { handlers, sandbox, calls };
}

const CH = {
  create: 'stellaflix-video:mpv-create',
  command: 'stellaflix-video:mpv-command',
  get: 'stellaflix-video:mpv-get-property',
  set: 'stellaflix-video:mpv-set-property',
};

test('Batch5：未注入可信校验时保持既有派发行为（既有测试以无 sender 事件调用handler）', async () => {
  const { handlers } = loadIpcVideo();
  const r = await handlers[CH.create]({}, {});
  assert.strictEqual(r.ok, true, '无校验器时行为不变，避免破坏既有 harness 与未接线场景');
});

test('Batch5：注入可信校验后，伪造子框架 senderFrame → 拒绝且不触达 mpv-controller', async () => {
  const env = makeTrustEnv();
  const { handlers, calls } = loadIpcVideo({ initOptions: { isTrustedSender: env.checker } });
  const r = await handlers[CH.create](env.forgedSubframe(), {});
  assert.deepStrictEqual(JSON.parse(JSON.stringify(r)), { ok: false, error: 'UNTRUSTED_SENDER' });
  assert.strictEqual(calls.createPlayer.length, 0, '被拒请求不得触达控制器');
});

test('Batch5：senderFrame.url 非本地主文档 → 拒绝', async () => {
  const env = makeTrustEnv();
  const { handlers, calls } = loadIpcVideo({ initOptions: { isTrustedSender: env.checker } });
  const r = await handlers[CH.create](env.forgedUrl(), {});
  assert.strictEqual(r.ok, false);
  assert.strictEqual(calls.createPlayer.length, 0);
});

test('Batch5：可信 sender 正常放行（正常播放链路不受影响）', async () => {
  const env = makeTrustEnv();
  const { handlers, calls } = loadIpcVideo({ initOptions: { isTrustedSender: env.checker } });
  const r = await handlers[CH.create](env.trustedEvent(), { url: 'http://cdn/a.mp4' });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(calls.createPlayer.length, 1);
});

test('Batch5：mpv-command 危险命令（run/subprocess/script/set_property）被拒且不触达控制器', async () => {
  const env = makeTrustEnv();
  const { handlers, calls } = loadIpcVideo({ initOptions: { isTrustedSender: env.checker } });
  for (const cmd of [
    ['run', 'cmd /c calc'],
    ['subprocess', ['cmd /c calc']],
    ['script', 'evil.lua'],
    ['set_property', 'pause', true],
    ['loadfile', 'http://x/a.mp4', '--script=evil.lua'],
    'not-an-array',
    [],
  ]) {
    const before = calls.command.length;
    const r = await handlers[CH.command](env.trustedEvent(), { id: 'mpv-1', cmd });
    assert.strictEqual(r.ok, false, '应被拒：' + JSON.stringify(cmd));
    assert.strictEqual(calls.command.length, before, '被拒命令不得触达控制器');
  }
});

test('Batch5：mpv-command 合法 loadfile 放行并透传', async () => {
  const env = makeTrustEnv();
  const { handlers, calls } = loadIpcVideo({ initOptions: { isTrustedSender: env.checker } });
  const r = await handlers[CH.command](env.trustedEvent(), { id: 'mpv-1', cmd: ['loadfile', 'http://cdn/a.mp4'] });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(calls.command, [['mpv-1', ['loadfile', 'http://cdn/a.mp4']]]);
});

test('Batch5：mpv-set-property 白名单放行合法属性、拒绝危险属性与非原始值', async () => {
  const env = makeTrustEnv();
  const { handlers, calls } = loadIpcVideo({ initOptions: { isTrustedSender: env.checker } });
  for (const [name, value] of [['pause', true], ['volume', 80], ['http-header-fields', 'User-Agent: x']]) {
    const r = await handlers[CH.set](env.trustedEvent(), { id: 'mpv-1', name, value });
    assert.strictEqual(r.ok, true, '应放行：' + name);
  }
  assert.deepStrictEqual(calls.setProperty.map((c) => [c[1], c[2]]), [
    ['pause', true], ['volume', 80], ['http-header-fields', 'User-Agent: x'],
  ]);
  for (const [name, value] of [['script', 'evil.lua'], ['config', '/x'], ['object', { a: 1 }], ['user-data', { x: 1 }]]) {
    const before = calls.setProperty.length;
    const r = await handlers[CH.set](env.trustedEvent(), { id: 'mpv-1', name, value });
    assert.strictEqual(r.ok, false, '应被拒：' + name);
    assert.strictEqual(calls.setProperty.length, before);
  }
  // 值形态守卫：合法属性名 + 对象值仍拒（防结构体注入）
  const rBadValue = await handlers[CH.set](env.trustedEvent(), { id: 'mpv-1', name: 'pause', value: { x: 1 } });
  assert.strictEqual(rBadValue.ok, false);
});

test('Batch5：mpv-get-property 白名单放行 time-pos/duration、拒绝 script 等', async () => {
  const env = makeTrustEnv();
  const { handlers, calls } = loadIpcVideo({ initOptions: { isTrustedSender: env.checker } });
  for (const name of ['time-pos', 'duration']) {
    const r = await handlers[CH.get](env.trustedEvent(), { id: 'mpv-1', name });
    assert.strictEqual(r.ok, true, '应放行：' + name);
  }
  assert.deepStrictEqual(calls.getProperty, [['mpv-1', 'time-pos'], ['mpv-1', 'duration']]);
  const before = calls.getProperty.length;
  const r = await handlers[CH.get](env.trustedEvent(), { id: 'mpv-1', name: 'script' });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(calls.getProperty.length, before);
});

// ---------------------------------------------------------------------------
// 静态契约：白名单 vs 渲染层真实调用面 + main.js 注入接线
// ---------------------------------------------------------------------------

test('Batch5 静态契约：public/video 中 player.command/setProperty/getProperty 实际名字全部落在白名单内', () => {
  const { MPV_COMMAND_ALLOWLIST, MPV_PROPERTY_ALLOWLIST } = require('../desktop/ipc-video');
  const dir = path.join(ROOT, 'public', 'video');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.js'));
  const usedCommands = new Set();
  const usedProps = new Set();
  for (const f of files) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const m of text.matchAll(/player\.command\(\s*playerId\s*,\s*\[\s*'([^']+)'/g)) usedCommands.add(m[1]);
    for (const m of text.matchAll(/player\.setProperty\(\s*playerId\s*,\s*'([^']+)'/g)) usedProps.add(m[1]);
    for (const m of text.matchAll(/\.getProperty\(\s*playerId\s*,\s*'([^']+)'/g)) usedProps.add(m[1]);
    for (const m of text.matchAll(/pollOne\(\s*'([^']+)'/g)) usedProps.add(m[1]);
  }
  for (const c of usedCommands) assert.ok(MPV_COMMAND_ALLOWLIST.has(c), '命令不在白名单：' + c);
  for (const p of usedProps) assert.ok(MPV_PROPERTY_ALLOWLIST.has(p), '属性不在白名单：' + p);
  // 白名单必须覆盖 preload 桥全部合法使用点（逐个对齐结论）
  for (const c of ['loadfile']) assert.ok(MPV_COMMAND_ALLOWLIST.has(c), '缺少合法命令：' + c);
  for (const p of ['time-pos', 'duration', 'pause', 'volume', 'http-header-fields']) {
    assert.ok(MPV_PROPERTY_ALLOWLIST.has(p), '缺少合法属性：' + p);
  }
});

test('Batch5 静态契约：main.js 复用 isTrustedMainWindowIpc 注入 initVideoIpc', () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, 'desktop', 'main.js'), 'utf8');
  assert.ok(/initVideoIpc\(\{\s*isTrustedSender:\s*isTrustedMainWindowIpc\s*\}\)/.test(mainSrc),
    'main.js 必须以 isTrustedMainWindowIpc 注入 initVideoIpc（复用既有发送方校验）');
});

// ---------------------------------------------------------------------------
// mpv-controller spawn argv：`--` 终止符与 extraArgs 来源限制
// ---------------------------------------------------------------------------

const EventEmitter = require('node:events').EventEmitter;

function loadMpv() {
  const spawnCalls = [];
  class FakeProc extends EventEmitter {
    constructor() { super(); this.pid = 4321; this.exitCode = null; this.killed = false; }
    kill() { this.killed = true; }
  }
  function makeSock() {
    const s = new EventEmitter();
    s.setEncoding = () => {}; s.destroy = () => {}; s.write = () => {};
    return s;
  }
  const fakeFs = { existsSync: () => true, unlinkSync: () => {} };
  const fakeNet = { connect: (p, cb) => { const s = makeSock(); if (typeof cb === 'function') setImmediate(cb); return s; } };
  const fakeCp = { spawn: (cmd, args) => { spawnCalls.push(args); const p = new FakeProc(); return p; }, spawnSync: () => ({ status: 0 }) };
  const stubs = {
    child_process: fakeCp, net: fakeNet, fs: fakeFs,
    path: require('node:path'), os: require('node:os'), crypto: require('node:crypto'),
    electron: {},
    './win32-job-object': { assign: () => Promise.resolve({ ok: true }) },
  };
  const src = fs.readFileSync(path.join(ROOT, 'desktop', 'mpv-controller.js'), 'utf8');
  const sandbox = {
    require: (id) => stubs[id] || {},
    module: { exports: {} }, exports: {},
    __dirname: path.join(ROOT, 'desktop'),
    console, Buffer, process, setImmediate, setTimeout, clearTimeout,
    Math, Number, String, Object, Array, JSON, Promise, Error, Date, Map, Set, RegExp,
  };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: 'mpv-controller.js' });
  const mpv = sandbox.module.exports;
  mpv.setConfig({ mpv: { enableLogging: false } });
  return { mpv, spawnCalls };
}

/** 返回 args 中 '--' 的索引（不存在为 -1）。 */
function terminatorIndex(args) { return (args || []).indexOf('--'); }

test('Batch5 argv：extraArgs 之后、url 之前存在 `--` 终止符', async () => {
  const { mpv, spawnCalls } = loadMpv();
  await mpv.createPlayer({ url: 'http://cdn/a.mkv', extraArgs: ['--no-config', '--cache-pause=yes'] });
  const args = spawnCalls[spawnCalls.length - 1];
  const ti = terminatorIndex(args);
  assert.ok(ti >= 0, 'argv 必须含 -- 终止符，实际：' + JSON.stringify(args));
  assert.strictEqual(args[ti + 1], 'http://cdn/a.mkv', 'url 必须紧跟 -- 之后');
  assert.ok(args.indexOf('--no-config') < ti, '合法 extraArgs 位于 -- 之前');
  assert.ok(args.indexOf('--cache-pause=yes') < ti);
});

test('Batch5 argv：以 `-` 开头的 URL 仍位于 `--` 之后（不被 mpv 解析为选项）', async () => {
  const { mpv, spawnCalls } = loadMpv();
  await mpv.createPlayer({ url: '-evil.mkv' });
  const args = spawnCalls[spawnCalls.length - 1];
  const ti = terminatorIndex(args);
  assert.ok(ti >= 0);
  assert.strictEqual(args[ti + 1], '-evil.mkv');
});

test('Batch5 argv：extraArgs 能力型选项（--script/--input-ipc-server 等）被过滤，合法参数保留', async () => {
  const { mpv, spawnCalls } = loadMpv();
  const legit = ['--no-config', '--demuxer-max-bytes=128MiB', '--demuxer-readahead-secs=20', '--cache-pause=yes', '--cache-pause-initial=yes'];
  const dangerous = ['--script=evil.lua', '--input-ipc-server=/x', '--script-opts=a=b'];
  await mpv.createPlayer({ url: 'http://cdn/a.mkv', extraArgs: [...legit, ...dangerous] });
  const args = spawnCalls[spawnCalls.length - 1];
  for (const d of dangerous) assert.ok(args.indexOf(d) < 0, '危险参数须被拦截：' + d);
  for (const l of legit) assert.ok(args.indexOf(l) >= 0, '合法参数须保留：' + l);
});

test('Batch5 argv：extraArgs 非字符串元素被忽略，起播不受影响', async () => {
  const { mpv, spawnCalls } = loadMpv();
  const r = await mpv.createPlayer({ url: 'http://cdn/a.mkv', extraArgs: [null, 123, {}, '--no-config'] });
  assert.ok(r && r.id, '起播应成功');
  const args = spawnCalls[spawnCalls.length - 1];
  assert.strictEqual(args.filter((a) => a === null || a === 123).length, 0);
  assert.ok(args.indexOf('--no-config') >= 0);
});
