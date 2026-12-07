'use strict';

/**
 * 视频深度改革 · 二期收口 C1：遗留小修契约测。
 * ----------------------------------------------------------------------------
 * 覆盖计划 Batch C1 三项修复：
 *   1. mpv-overlay-destroy / mpv-overlay-set-bounds 的 catch 分支改走
 *      normalizeStreamError——渲染层只拿固定码，绝对路径等内部信息不外泄；
 *   2. add/元数据阶段预算：默认下限 ≥30s、可配置上浮，且显式下发到 addMagnet
 *      请求超时（客户端默认同步抬到 30s，避免弱网下客户端先超时）；
 *   3. forget(deleteFiles=false) 保留文件的「残留占用」记账：计入缓存总量、
 *      淘汰时最旧残留优先回收、随索引持久化、重新入索引不重复计数。
 *
 * 手法：ipc-video 用 vm 沙盒 + stub；stream-store / rqbit-client 直接真实模块 + 临时目录。
 * 运行：node --test tests/video-reform-c1.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const IPC_SRC = fs.readFileSync(path.join(ROOT, 'desktop', 'ipc-video.js'), 'utf8');
const realBtih = require('../desktop/stream-kernel/btih');
const route = require('../desktop/stream-kernel/route');
const { createStreamStore } = require('../desktop/stream-kernel/stream-store');
const { KERNEL_DEFAULTS } = require('../desktop/stream-kernel');
const rqbitClient = require('../desktop/stream-kernel/rqbit-client');

const MAGNET = 'magnet:?xt=urn:btih:43519d14444904f6015e1a0d92018068fb0a49fa&tr=https%3A%2F%2Fa%2Fannounce';
const BTIH = '43519d14444904f6015e1a0d92018068fb0a49fa';

// vm 沙盒跨 realm：比较前统一 JSON 往返
const norm = (v) => JSON.parse(JSON.stringify(v));

// ---------------------------------------------------------------------------
// 一、overlay destroy / set-bounds 错误归一
// ---------------------------------------------------------------------------

function loadIpc(opts) {
  const o = opts || {};
  const handlers = {};
  const mpvStub = Object.assign({
    setConfig: () => {}, setEventBroadcast: () => {},
    createPlayer: () => Promise.resolve({}), destroyPlayer: () => Promise.resolve(true),
    command: () => Promise.resolve({}), getProperty: () => Promise.resolve(0),
    setProperty: () => Promise.resolve({}), seek: () => Promise.resolve({}),
    stopAndClean: () => Promise.resolve({}), resolveMpvAssets: () => ({}), listPlayers: () => [],
    createOverlay: () => Promise.resolve({ ok: true, data: {} }),
    destroyOverlay: () => Promise.resolve(true),
    setOverlayRect: () => true,
  }, o.mpv || {});
  const stubs = {
    electron: { ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } } },
    './mpv-controller': mpvStub,
    './download-manager': {
      setConfig: () => {}, start: () => Promise.resolve(), addTorrent: () => Promise.resolve({}),
      listTorrents: () => Promise.resolve([]), getTorrentFiles: () => Promise.resolve([]),
      deleteTorrent: () => Promise.resolve(true), getProgress: () => Promise.resolve({}),
    },
    './ffprobe': { setConfig: () => {}, probe: () => Promise.resolve({}) },
    './video-config': { get: () => (o.cfg || {}) },
    './protocol-adapters': { emby: {}, alist: {}, aliyun: {}, webdav: {} },
    './stream-kernel/btih': realBtih,
    './stream-kernel/route': route,
  };
  const sandbox = {
    require: (id) => (Object.prototype.hasOwnProperty.call(stubs, id) ? stubs[id] : {}),
    console, module: { exports: {} }, __dirname: path.join(ROOT, 'desktop'),
    setTimeout, clearTimeout, setImmediate,
    Date, Map, Set, Number, String, Boolean, Array, Object, JSON, Promise, Error, RegExp, Math,
  };
  vm.createContext(sandbox);
  vm.runInContext(IPC_SRC, sandbox, { filename: 'ipc-video.js' });
  sandbox.module.exports.initIpc({});
  return { mod: sandbox.module.exports, handlers };
}

test('C1-ipc：overlay destroy/set-bounds 失败只回固定码，绝对路径不外泄', async () => {
  const secret = 'C:\\Users\\secret\\AppData\\StellaMedia\\overlay\\mpv-1';
  const { handlers } = loadIpc({
    mpv: {
      destroyOverlay: () => Promise.reject(new Error('destroy failed: ' + secret)),
      setOverlayRect: () => { throw new Error('bounds failed: ' + secret); },
    },
  });
  const dr = await handlers['stellaflix-video:mpv-overlay-destroy']({}, 'mpv-1');
  assert.deepStrictEqual(norm(dr), { ok: false, error: 'STREAM_INTERNAL' });
  const sb = await handlers['stellaflix-video:mpv-overlay-set-bounds']({}, { id: 'mpv-1', rect: { x: 0, y: 0, width: 1, height: 1 } });
  assert.deepStrictEqual(norm(sb), { ok: false, error: 'STREAM_INTERNAL' });

  const flat = JSON.stringify([dr, sb]);
  assert.strictEqual(flat.includes('C:\\'), false, '响应不得含盘符绝对路径');
  assert.strictEqual(flat.includes(secret), false, '响应不得含控制器原始异常文本');
});

// ---------------------------------------------------------------------------
// 二、add/元数据预算
// ---------------------------------------------------------------------------

function fakeRt(overrides) {
  const entries = new Map();
  const calls = { addMagnet: [], remove: [] };
  const client = {
    addMagnet: (magnet, opts) => { calls.addMagnet.push([magnet, opts]); return Promise.resolve({ ok: true, data: 'task-1' }); },
    info: () => Promise.resolve({ ok: true, data: { name: '演示电影', files: [{ name: 'a.mkv', size: 1, included: true }] } }),
    stats: () => Promise.resolve({ ok: true, data: { progressBytes: 1, finished: false } }),
    list: () => Promise.resolve({ ok: true, data: [{ id: 'task-1', infoHash: BTIH, name: '演示电影' }] }),
    updateOnlyFiles: () => Promise.resolve({ ok: true, data: {} }),
    remove: (id, opts) => { calls.remove.push([id, opts]); return Promise.resolve({ ok: true, data: {} }); },
    redactedStreamUrl: (id, idx) => 'http://127.0.0.1:9/torrents/' + id + '/stream/' + idx,
  };
  const store = {
    storePath: (b) => '/fake/StellaMedia/cache/stream/' + b,
    get: (b) => entries.get(b) || null,
    put: (e) => { entries.set(e.btih, Object.assign({}, e)); return entries.get(e.btih); },
    list: () => Array.from(entries.values()),
    touch: () => true, setLocked: () => true, remove: (b) => { entries.delete(b); return true; },
  };
  const kernel = { start: () => Promise.resolve(true), state: { running: true, available: true }, client };
  const rt = Object.assign({
    store, kernel, client, calls, entries,
    mode: 'on', maxCacheBytes: 10737418240,
    metadataTimeoutMs: 60000, stallTimeoutMs: 90000, metadataPollMs: 1, stallPollMs: 1,
  }, overrides || {});
  return rt;
}

function addVia(overrides) {
  const { mod, handlers } = loadIpc({ cfg: { mediaLibrary: {}, streamKernel: { mode: 'on' } } });
  const rt = fakeRt(overrides);
  mod._setStreamRuntimeForTest(rt);
  return handlers['stellaflix-video:stream-add']({}, { magnet: MAGNET }).then((r) => ({ r, rt }));
}

test('C1-ipc：add/元数据预算默认下限 30s，并随 addMagnet 请求显式下发', async () => {
  const { mod } = loadIpc({ cfg: { mediaLibrary: {}, streamKernel: { mode: 'on' } } });
  assert.ok(mod.STREAM_ADD_METADATA_TIMEOUT_MS >= 30000, '预算下限应 ≥30s');

  // 测试注入的 rt 未给 addMetadataTimeoutMs → 回落 metadataTimeoutMs / 下限
  const a = await addVia({ metadataTimeoutMs: undefined });
  assert.strictEqual(a.r.ok, true, JSON.stringify(a.r));
  assert.strictEqual(a.rt.calls.addMagnet[0][1].timeoutMs, 30000, '缺省应取 ≥30s 下限');

  const b = await addVia({ metadataTimeoutMs: 120000 });
  assert.strictEqual(b.rt.calls.addMagnet[0][1].timeoutMs, 120000, '允许配置上浮');

  const c = await addVia({ metadataTimeoutMs: 5 });
  assert.strictEqual(c.rt.calls.addMagnet[0][1].timeoutMs, 30000, '过小的配置值不得击穿下限');
});

test('C1-预算：内核与 rqbit-client 默认超时常量均 ≥30s（客户端不得先于桥接层超时）', () => {
  assert.ok(KERNEL_DEFAULTS.timeoutMs >= 30000, 'KERNEL_DEFAULTS.timeoutMs 应 ≥30s');
  assert.ok(rqbitClient.DEFAULT_TIMEOUT_MS >= 30000, 'rqbit-client 默认超时应 ≥30s');
});

test('C1-client：addMagnet 支持单次请求超时覆盖并透传到传输层', async () => {
  const seen = [];
  const transport = async (opts) => {
    seen.push(opts);
    return { status: 200, headers: {}, body: JSON.stringify({ id: 9 }) };
  };
  const c = rqbitClient.createRqbitClient({
    baseUrl: 'http://127.0.0.1:45678', authUser: 'u', authPassword: 'p', transport,
  });
  const r = await c.addMagnet(MAGNET, { outputFolder: '/tmp/x', timeoutMs: 45000 });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.data, 9);
  assert.strictEqual(seen[0].timeoutMs, 45000, '单次超时应透传到底层请求');
});

// ---------------------------------------------------------------------------
// 三、forget(false) 残留占用与 LRU
// ---------------------------------------------------------------------------

function mkTmp(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sfv-c1-' + name + '-'));
}

function seedDir(store, btih, bytes) {
  const dir = store.storePath(btih);
  fs.mkdirSync(dir, { recursive: true });
  if (bytes > 0) fs.writeFileSync(path.join(dir, 'blob.bin'), Buffer.alloc(bytes));
  return dir;
}

test('C1-store：forget(false) 残留计入总量，evict 优先回收最旧残留而非最新条目', () => {
  const tmp = mkTmp('residual-lru');
  try {
    const cacheDir = path.join(tmp, 'cache');
    const A = 'a'.repeat(40);
    const B = 'b'.repeat(40);
    const big = createStreamStore({ cacheDir, maxCacheBytes: 100000 });
    seedDir(big, A, 4000);
    seedDir(big, B, 1000);
    big.put({ btih: A, name: 'A', taskId: '1', addedAt: 100, lastPlayedAt: 100 });
    big.put({ btih: B, name: 'B', taskId: '2', addedAt: 9000, lastPlayedAt: 9000 });
    assert.strictEqual(big.stats().totalBytes, 5000, '前置：两目录合计 5000');

    assert.strictEqual(big.remove(A, { deleteFiles: false }), true);
    assert.ok(fs.existsSync(big.storePath(A)), 'forget 保留数据目录');
    assert.strictEqual(big.stats().totalBytes, 5000, '残留仍须计入缓存总量');
    assert.strictEqual(big.stats().residualCount, 1);

    // 换小上限触发淘汰：残留 A（4KB，releasedAt 更早语义）应先于最新播的 B 被回收
    const lru = createStreamStore({ cacheDir, maxCacheBytes: 1500 });
    assert.deepStrictEqual(lru.evict(), [A], '残留应优先回收');
    assert.strictEqual(fs.existsSync(lru.storePath(A)), false, '最旧残留目录应被清理');
    assert.strictEqual(fs.existsSync(lru.storePath(B)), true, '在册新条目应保留');
    assert.strictEqual(lru.stats().totalBytes, 1000, '总量回落到上限内且计数含残留口径');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('C1-store：残留账随索引持久化——重启后仍计数并可回收', () => {
  const tmp = mkTmp('residual-persist');
  try {
    const cacheDir = path.join(tmp, 'cache');
    const A = 'c'.repeat(40);
    const store = createStreamStore({ cacheDir, maxCacheBytes: 100000 });
    seedDir(store, A, 2048);
    store.put({ btih: A, name: 'A', taskId: '1', addedAt: 1 });
    assert.strictEqual(store.remove(A, { deleteFiles: false }), true);

    const fresh = createStreamStore({ cacheDir, maxCacheBytes: 100000 });
    assert.strictEqual(fresh.stats().residualCount, 1, '重启后残留账应从索引读回');
    assert.strictEqual(fresh.stats().totalBytes, 2048, '重启后残留仍计入总量');

    assert.strictEqual(fresh.setMaxCacheBytes(100), 100, '上限降档应即时生效');
    assert.strictEqual(fs.existsSync(fresh.storePath(A)), false, '下调上限应能回收残留');
    assert.strictEqual(fresh.stats().residualCount, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('C1-store：同 btih 重新入索引即清除残留，不重复计数；目录消失则销账', () => {
  const tmp = mkTmp('residual-put');
  try {
    const cacheDir = path.join(tmp, 'cache');
    const A = 'd'.repeat(40);
    const store = createStreamStore({ cacheDir, maxCacheBytes: 100000 });
    seedDir(store, A, 1000);
    store.put({ btih: A, name: 'A', taskId: '1', addedAt: 1 });
    store.remove(A, { deleteFiles: false });
    assert.strictEqual(store.stats().residualCount, 1);

    store.put({ btih: A, name: 'A', taskId: '2', addedAt: 2, selected: [0] });
    assert.strictEqual(store.stats().residualCount, 0, '重新入索引后残留账作废');
    assert.strictEqual(store.stats().totalBytes, 1000, '同一目录不得重复计数');

    // 索引持久化口径一致：新实例同样只记一次
    const fresh = createStreamStore({ cacheDir, maxCacheBytes: 100000 });
    assert.strictEqual(fresh.stats().residualCount, 0);
    assert.strictEqual(fresh.stats().totalBytes, 1000);

    // 残留目录被外部清理后再次 forget/stats 应销账，不长期虚占
    fresh.remove(A, { deleteFiles: false });
    assert.strictEqual(fresh.stats().residualCount, 1);
    fs.rmSync(fresh.storePath(A), { recursive: true, force: true });
    assert.strictEqual(fresh.stats().residualCount, 0, '磁盘已消失的残留应销账');
    assert.strictEqual(fresh.stats().totalBytes, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
