'use strict';

/**
 * B2：desktop/ipc-video.js stream-* 桥接契约测。
 * ----------------------------------------------------------------------------
 * 覆盖（计划 Batch B2 完成标准）：
 *   - 新通道全部经 handle() 注册 → 非可信 sender 一律 {ok:false,UNTRUSTED_SENDER}
 *     且不触达运行时；
 *   - add：成功 / 同 btih 命中缓存 / 非法 magnet / v2 拒绝 / metadata 超时清理；
 *   - url：可播前缀等待成功 / 停滞 STALLED / 任务不存在；
 *   - delete / list 基本形状；
 *   - 错误归一：内部绝对路径不外泄，只出固定码；
 *   - preload 白名单方法/通道静态对齐。
 *
 * 手法：vm 载入 ipc-video 源码 + stub 依赖 + _setStreamRuntimeForTest 注入假内核/store。
 * 运行：node --test tests/stream-kernel-ipc.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const IPC_SRC = fs.readFileSync(path.join(ROOT, 'desktop', 'ipc-video.js'), 'utf8');
const PRELOAD_SRC = fs.readFileSync(path.join(ROOT, 'desktop', 'preload-video.js'), 'utf8');
const realBtih = require('../desktop/stream-kernel/btih');

const MAGNET = 'magnet:?xt=urn:btih:43519d14444904f6015e1a0d92018068fb0a49fa&tr=https%3A%2F%2Fa%2Fannounce';
const BTIH = '43519d14444904f6015e1a0d92018068fb0a49fa';

function trustEnv() {
  const winContents = { isDestroyed: () => false, getURL: () => 'file:///app/index.html' };
  const mainWindow = { isDestroyed: () => false, webContents: winContents };
  const checker = (event) => {
    try {
      if (!event || !event.sender || !mainWindow || mainWindow.isDestroyed()) return false;
      if (event.sender !== mainWindow.webContents || event.sender.isDestroyed()) return false;
      if (event.senderFrame && event.senderFrame.parent) return false;
      const url = (event.senderFrame && event.senderFrame.url) || event.sender.getURL();
      return url === 'file:///app/index.html';
    } catch (_) { return false; }
  };
  return {
    checker,
    trusted: () => ({ sender: winContents, senderFrame: { url: 'file:///app/index.html' } }),
    forged: () => ({ sender: winContents, senderFrame: { url: 'https://evil.example/index.html' } }),
  };
}

function loadIpc(cfg) {
  const env = trustEnv();
  const handlers = {};
  const mpvStub = {
    setConfig: () => {}, setEventBroadcast: () => {},
    createPlayer: () => Promise.resolve({}), destroyPlayer: () => Promise.resolve(true),
    command: () => Promise.resolve({}), getProperty: () => Promise.resolve(0),
    setProperty: () => Promise.resolve({}), seek: () => Promise.resolve({}),
    stopAndClean: () => Promise.resolve({}), resolveMpvAssets: () => ({}), listPlayers: () => [],
    createOverlay: () => Promise.resolve({ ok: true, data: {} }), destroyOverlay: () => Promise.resolve(true),
    setOverlayRect: () => true,
  };
  const dlStub = {
    setConfig: () => {}, start: () => Promise.resolve(), addTorrent: () => Promise.resolve({}),
    listTorrents: () => Promise.resolve([]), getTorrentFiles: () => Promise.resolve([]),
    deleteTorrent: () => Promise.resolve(true), getProgress: () => Promise.resolve({}),
  };
  const stubs = {
    electron: { ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } } },
    './mpv-controller': mpvStub,
    './download-manager': dlStub,
    './ffprobe': { setConfig: () => {}, probe: () => Promise.resolve({}) },
    './video-config': { get: () => cfg },
    './protocol-adapters': { emby: {}, alist: {}, aliyun: {}, webdav: {} },
    './stream-kernel/btih': realBtih,
  };
  const sandbox = {
    require: (id) => (Object.prototype.hasOwnProperty.call(stubs, id) ? stubs[id] : {}),
    console, module: { exports: {} }, __dirname: path.join(ROOT, 'desktop'),
    // 桥接处理器会用到定时器与 ECMA 内建（vm 只自动带部分宿主全局）
    setTimeout, clearTimeout, setImmediate,
    Date, Map, Set, Number, String, Boolean, Array, Object, JSON, Promise, Error, RegExp, Math,
  };
  vm.createContext(sandbox);
  vm.runInContext(IPC_SRC, sandbox, { filename: 'ipc-video.js' });
  sandbox.module.exports.initIpc({ isTrustedSender: env.checker });
  return { mod: sandbox.module.exports, handlers, env };
}

/** 组装假运行时；可传入 client/kernel 行为覆盖。 */
function fakeRuntime(overrides) {
  const entries = new Map();
  const calls = { addMagnet: [], remove: [], info: [], stats: [], streamUrl: [], updateOnlyFiles: [], touch: [] };
  const client = {
    addMagnet: (magnet, opts) => { calls.addMagnet.push([magnet, opts]); return Promise.resolve({ ok: true, data: 'task-1' }); },
    info: () => Promise.resolve({
      ok: true,
      data: { name: '演示电影', files: [{ name: 'a.mkv', size: 1048576, included: true }] },
    }),
    stats: () => Promise.resolve({ ok: true, data: { progressBytes: 1, finished: false } }),
    list: () => Promise.resolve({ ok: true, data: [] }),
    updateOnlyFiles: (id, sel) => { calls.updateOnlyFiles.push([id, sel]); return Promise.resolve({ ok: true, data: {} }); },
    remove: (id, opts) => { calls.remove.push([id, opts]); return Promise.resolve({ ok: true, data: {} }); },
    streamUrl: (id, idx) => { calls.streamUrl.push([id, idx]); return 'http://127.0.0.1:9/torrents/' + id + '/stream/' + idx; },
  };
  const store = {
    storePath: (b) => '/fake/StellaMedia/cache/stream/' + b,
    get: (b) => entries.get(b) || null,
    put: (e) => { entries.set(e.btih, Object.assign({}, e)); return entries.get(e.btih); },
    list: () => Array.from(entries.values()),
    touch: (b) => { calls.touch.push(b); return entries.has(b); },
    remove: (b) => { entries.delete(b); return true; },
  };
  const kernel = { start: () => Promise.resolve(true), state: { running: true, available: true }, client };
  const rt = Object.assign({
    store, kernel, client, calls, entries,
    metadataTimeoutMs: 60000, stallTimeoutMs: 90000, metadataPollMs: 1, stallPollMs: 1,
  }, overrides || {});
  if (overrides && overrides.client) Object.assign(client, overrides.client);
  return rt;
}

function setup(overrides) {
  const cfg = {
    mediaLibrary: { rootDir: '/fake/StellaMedia', cacheDir: '/fake/StellaMedia/cache', maxCacheSize: 10737418240 },
    streamKernel: {},
  };
  const { mod, handlers, env } = loadIpc(cfg);
  const rt = fakeRuntime(overrides);
  mod._setStreamRuntimeForTest(rt);
  return { mod, handlers, rt, env };
}

const CH = {
  add: 'stellaflix-video:stream-add',
  list: 'stellaflix-video:stream-list',
  del: 'stellaflix-video:stream-delete',
  url: 'stellaflix-video:stream-url',
};

// vm 沙盒跨 realm：处理器返回/调用参数对象的原型与宿主不同，deepStrictEqual 前先归一
const norm = (v) => JSON.parse(JSON.stringify(v));

test('B2-ipc：stream-* 四通道均已注册且全部走发送方校验（伪造 sender 拒绝不触达运行时）', async () => {
  const s = setup();
  for (const [name, ch] of Object.entries(CH)) {
    assert.strictEqual(typeof s.handlers[ch], 'function', '缺少通道 ' + name);
    let touched = false;
    const guard = s.rt.store.get;
    s.rt.store.get = () => { touched = true; return null; };
    const r = await s.handlers[ch](s.env.forged(), name === 'list' ? undefined : {});
    assert.deepStrictEqual(JSON.parse(JSON.stringify(r)), { ok: false, error: 'UNTRUSTED_SENDER' });
    assert.strictEqual(touched, false, '被拒请求不得触达 store');
    s.rt.store.get = guard;
  }
});

test('B2-ipc：add 成功——output_folder 指向 store 任务目录，索引落 btih/taskId/fileIndex', async () => {
  const s = setup();
  const r = await s.handlers[CH.add](s.env.trusted(), { magnet: MAGNET, name: '忽略我' });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.data.btih, BTIH);
  assert.strictEqual(r.data.taskId, 'task-1');
  assert.strictEqual(r.data.fileIndex, 0);
  assert.strictEqual(r.data.cached, false);
  assert.deepStrictEqual(norm(s.rt.calls.addMagnet[0][1]), { outputFolder: '/fake/StellaMedia/cache/stream/' + BTIH });
  const entry = s.rt.store.get(BTIH);
  assert.ok(entry, '索引应写入');
  assert.strictEqual(entry.name, '演示电影', '名称以 metadata 为准');
  assert.deepStrictEqual(norm(entry.selected), [0]);
});

test('B2-ipc：同 btih 再添加命中缓存，不重复调内核', async () => {
  const s = setup();
  await s.handlers[CH.add](s.env.trusted(), { magnet: MAGNET });
  const before = s.rt.calls.addMagnet.length;
  const r = await s.handlers[CH.add](s.env.trusted(), { magnet: MAGNET });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.data.cached, true);
  assert.strictEqual(s.rt.calls.addMagnet.length, before, '不得二次 addMagnet（去重占盘）');
});

test('B2-ipc：非法 magnet / v2 magnet 分别给出固定码且不触达内核', async () => {
  const s = setup();
  const bad = await s.handlers[CH.add](s.env.trusted(), { magnet: 'hello' });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(bad)), { ok: false, error: 'STREAM_INVALID_MAGNET' });
  const v2 = await s.handlers[CH.add](s.env.trusted(), { magnet: 'magnet:?xt=urn:btmh:12200000000000000000000000000000000000000000&tr=https%3A%2F%2Fa%2Fannounce' });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(v2)), { ok: false, error: 'STREAM_UNSUPPORTED_V2' });
  assert.strictEqual(s.rt.calls.addMagnet.length, 0);
});

test('B2-ipc：metadata 超时 → STREAM_METADATA_TIMEOUT，并 forget 清理内核任务', async () => {
  const s = setup({
    client: { info: () => Promise.resolve({ ok: true, data: { name: '', files: [] } }) },
    metadataTimeoutMs: 5,
  });
  const r = await s.handlers[CH.add](s.env.trusted(), { magnet: MAGNET });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(r)), { ok: false, error: 'STREAM_METADATA_TIMEOUT' });
  assert.deepStrictEqual(norm(s.rt.calls.remove), [['task-1', { deleteFiles: false }]], '认领失败应 forget（保留文件）');
});

test('B2-ipc：url 成功——等首个可读前缀后返回本地 Range URL 并 touch', async () => {
  const s = setup();
  await s.handlers[CH.add](s.env.trusted(), { magnet: MAGNET });
  const r = await s.handlers[CH.url](s.env.trusted(), { btih: BTIH });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.data.url, 'http://127.0.0.1:9/torrents/task-1/stream/0');
  assert.ok(s.rt.calls.touch.indexOf(BTIH) >= 0, '起播应更新 lastPlayedAt');
});

test('B2-ipc：url 停滞 → STREAM_STALLED（不把「URL 存在」当「可播」）', async () => {
  const s = setup({
    client: { stats: () => Promise.resolve({ ok: true, data: { progressBytes: 0, finished: false } }) },
    stallTimeoutMs: 5,
  });
  s.rt.store.put({ btih: BTIH, name: 'x', taskId: 'task-1', selected: [0] });
  const r = await s.handlers[CH.url](s.env.trusted(), { btih: BTIH });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(r)), { ok: false, error: 'STREAM_STALLED' });
});

test('B2-ipc：url 任务不存在 → STREAM_TASK_NOT_FOUND', async () => {
  const s = setup({ client: { list: () => Promise.resolve({ ok: true, data: [] }) } });
  const r = await s.handlers[CH.url](s.env.trusted(), { btih: BTIH });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(r)), { ok: false, error: 'STREAM_TASK_NOT_FOUND' });
});

test('B2-ipc：delete 转发 deleteFiles 并清索引；list 输出固定行形状', async () => {
  const s = setup();
  await s.handlers[CH.add](s.env.trusted(), { magnet: MAGNET });
  const del = await s.handlers[CH.del](s.env.trusted(), { btih: BTIH, deleteFiles: true });
  assert.strictEqual(del.ok, true);
  assert.strictEqual(del.data.kernelRemoved, true);
  assert.deepStrictEqual(norm(s.rt.calls.remove), [['task-1', { deleteFiles: true }]]);
  assert.strictEqual(s.rt.store.get(BTIH), null);

  await s.handlers[CH.add](s.env.trusted(), { magnet: MAGNET });
  const list = await s.handlers[CH.list](s.env.trusted());
  assert.strictEqual(list.ok, true);
  assert.strictEqual(list.data.length, 1);
  assert.strictEqual(list.data[0].btih, BTIH);
  for (const k of ['btih', 'taskId', 'name', 'state', 'progress', 'sizeBytes', 'peers', 'dlRate', 'ulRate', 'eta', 'selected']) {
    assert.ok(Object.prototype.hasOwnProperty.call(list.data[0], k), '列表行缺字段 ' + k);
  }
});

test('B2-ipc：错误归一——内部绝对路径不外泄，只出固定码', () => {
  const { normalizeStreamError, STREAM_ERR } = loadIpc({ mediaLibrary: {}, streamKernel: {} }).mod;
  assert.strictEqual(normalizeStreamError(new Error('ENOENT: C:\\secret\\path\\no-such-file')), STREAM_ERR.INTERNAL);
  const ioErr = new Error('boom'); ioErr.code = 'STREAM_STORE_IO';
  assert.strictEqual(normalizeStreamError(ioErr), STREAM_ERR.STORE_FAILED);
  assert.strictEqual(normalizeStreamError('RQBIT_INVALID_MAGNET'), STREAM_ERR.INVALID_MAGNET);
  assert.strictEqual(normalizeStreamError('RQBIT_TIMEOUT'), 'RQBIT_TIMEOUT', 'rqbit 固定串原样透传');
  assert.strictEqual(normalizeStreamError('HTTP_503'), STREAM_ERR.KERNEL_ERROR);
  // 渲染层拿到的字符串不得包含盘符路径
  assert.strictEqual(/[A-Za-z]:\\\\/.test(normalizeStreamError(new Error('fail D:/x/y'))), false);
});

test('B2-ipc：preload 白名单与通道名静态对齐', () => {
  for (const ch of ['stellaflix-video:stream-add', 'stellaflix-video:stream-list',
    'stellaflix-video:stream-delete', 'stellaflix-video:stream-url']) {
    assert.ok(PRELOAD_SRC.indexOf("'" + ch + "'") >= 0, 'preload 缺少通道 ' + ch);
  }
  assert.ok(/stream\s*=\s*\{[\s\S]*?addMagnet/.test(PRELOAD_SRC), 'preload 应暴露 stream.addMagnet');
  assert.ok(/stream\s*=\s*\{[\s\S]*?getUrl/.test(PRELOAD_SRC), 'preload 应暴露 stream.getUrl');
  assert.ok(/contextBridge\.exposeInMainWorld\('stellaflixVideo',\s*\{[\s\S]*?\bstream\b/.test(PRELOAD_SRC),
    'contextBridge 应导出 stream 命名空间');
});
