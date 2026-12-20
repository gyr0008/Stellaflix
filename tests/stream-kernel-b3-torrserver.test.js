'use strict';

/**
 * 六期 B3：TorrServer 起播链路桥接契约测。
 * ----------------------------------------------------------------------------
 * 覆盖（计划 Batch B3「起播链路与播放闭环」）：
 *   - torrserver-client：addMagnet/prefetch/remove 与桥接层同构形态；
 *     normalizeStatus 的 id/state/progressBytes/finished/peers 映射；
 *   - ipc-video：provider=torrserver 时加任务/取流 URL/列表健康度/下标换算；
 *     TorrServer 文件下标为 1 起，store.selected 存数组位置，流 URL 用内核下标；
 *   - 错误归一：TORRSERVER_* 固定串透传且不泄漏路径明细；
 *   - route.FALLBACK_ERRORS 纳入 TorrServer 可回落码。
 *
 * 手法：node:test + vm 沙盒载入 ipc-video 源码与注入假内核客户端。
 * 运行：node --test tests/stream-kernel-b3-torrserver.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const IPC_SRC = fs.readFileSync(path.join(ROOT, 'desktop', 'ipc-video.js'), 'utf8');
const TS_SRC = fs.readFileSync(path.join(ROOT, 'desktop', 'stream-kernel', 'torrserver-client.js'), 'utf8');
const route = require('../desktop/stream-kernel/route');

const MAGNET = 'magnet:?xt=urn:btih:43519d14444904f6015e1a0d92018068fb0a49fa&tr=https%3A%2F%2Fa%2Fannounce';
const BTIH = '43519d14444904f6015e1a0d92018068fb0a49fa';

const norm = (v) => JSON.parse(JSON.stringify(v));
const flush = () => new Promise((r) => setImmediate(r));

// ===========================================================================
//  一、torrserver-client：同构方法与归一
// ===========================================================================

function loadClientModule() {
  const sandbox = {
    require: (id) => (id === 'http'
      ? { request() { throw new Error('vm 内禁用真实 http'); } }
      : {}),
    module: { exports: {} },
    __dirname: path.join(ROOT, 'desktop', 'stream-kernel'),
    console, Buffer, URL, URLSearchParams, Promise, Date, Math, JSON, Object,
    Array, String, Number, RegExp, Error, setTimeout, clearTimeout,
  };
  vm.createContext(sandbox);
  vm.runInContext(TS_SRC, sandbox, { filename: 'torrserver-client.js' });
  return sandbox.module.exports;
}

const tsMod = loadClientModule();

function jsonRes(status, obj) {
  return { status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(obj) };
}

test('B3-ts-client：provider 标记与桥接层同构方法齐备', () => {
  const c = tsMod.createTorrserverClient({ baseUrl: 'http://127.0.0.1:45678', authUser: 'u', authPassword: 'p' });
  assert.strictEqual(c.__provider, 'torrserver');
  for (const m of ['add', 'addMagnet', 'info', 'stats', 'list', 'remove', 'prefetch',
    'redactedStreamUrl', 'authHeader']) {
    assert.strictEqual(typeof c[m], 'function', '缺少方法 ' + m);
  }
});

test('B3-ts-client：normalizeStatus 输出桥接层同构字段（id/state/进度/peers/seeders）', () => {
  const st = tsMod.normalizeStatus({
    title: 'T', hash: 'ab'.repeat(20), stat: 3, stat_string: 'Torrent working',
    torrent_size: 1000, loaded_size: 400, download_speed: 2 * 1024 * 1024,
    connected_seeders: 2, active_peers: 5, total_peers: 7,
    file_stats: [{ id: 1, path: 'a.mkv', length: 900 }, { id: 2, path: 'b.nfo', length: 5 }],
  });
  assert.strictEqual(st.id, 'ab'.repeat(20));
  assert.strictEqual(st.infoHash, 'ab'.repeat(20));
  assert.strictEqual(st.state, 'streaming');
  assert.strictEqual(st.progressBytes, 400);
  assert.strictEqual(st.totalBytes, 1000);
  assert.strictEqual(st.finished, false);
  assert.strictEqual(st.seeders, 2);
  assert.deepStrictEqual(norm(st.peers), { live: 5, total: 7, pending: 0, liveSeeders: 2 });
  assert.strictEqual(st.dlRateMbps, 2);

  const done = tsMod.normalizeStatus({ hash: 'cd'.repeat(20), stat: 5, torrent_size: 10, loaded_size: 10 });
  assert.strictEqual(done.state, 'cached');
  assert.strictEqual(done.finished, true);
});

test('B3-ts-client：addMagnet 返回任务主键（hash）', async () => {
  const calls = [];
  const transport = async (opts) => { calls.push(opts); return jsonRes(200, { hash: 'ef'.repeat(20), stat: 0 }); };
  const c = tsMod.createTorrserverClient({
    baseUrl: 'http://127.0.0.1:45678', authUser: 'u', authPassword: 'p', transport,
  });
  const r = await c.addMagnet(MAGNET);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.data, 'ef'.repeat(20));
  assert.strictEqual(calls[0].body, JSON.stringify({ action: 'add', link: MAGNET }));
});

test('B3-ts-client：remove 按 deleteFiles 参数化映射 action（rem/drop）', async () => {
  const calls = [];
  const transport = async (opts) => { calls.push(opts); return jsonRes(200, {}); };
  const c = tsMod.createTorrserverClient({
    baseUrl: 'http://127.0.0.1:45678', authUser: 'u', authPassword: 'p', transport,
  });
  const hash = 'ab'.repeat(20);
  const keep = await c.remove(hash, { deleteFiles: false });
  assert.strictEqual(keep.ok, true);
  assert.strictEqual(calls[0].body, JSON.stringify({ action: 'drop', hash }));
  const del = await c.remove(hash, { deleteFiles: true });
  assert.strictEqual(del.ok, true);
  assert.strictEqual(calls[1].body, JSON.stringify({ action: 'rem', hash }));
  // 缺省等同 forget（保留本地数据）→ drop
  await c.remove(hash);
  assert.strictEqual(calls[2].body, JSON.stringify({ action: 'drop', hash }));
});

test('B3-ts-client：prefetch 走 /stream?...&play + 显式 Range，收到字节即断', async () => {
  const seen = [];
  const fakeRes = {
    on(ev, cb) {
      if (ev === 'data') this._cb = cb;
      if (ev === 'close') this._close = cb;
    },
    destroy() { if (this._close) this._close(); },
  };
  const openStream = async (opts) => {
    seen.push(opts);
    return { status: 206, headers: { 'content-range': 'bytes 0-262143/1000' }, res: fakeRes };
  };
  const c = tsMod.createTorrserverClient({
    baseUrl: 'http://127.0.0.1:45678', authUser: 'u', authPassword: 'p', openStream,
  });
  const p = c.prefetch('ab'.repeat(20), { fileIndex: 2 });
  await flush();
  assert.strictEqual(seen.length, 1);
  assert.ok(seen[0].href.indexOf('/stream?') >= 0, seen[0].href);
  assert.ok(seen[0].href.indexOf('index=2') >= 0, seen[0].href);
  assert.ok(seen[0].href.indexOf('play=1') >= 0, seen[0].href);
  assert.strictEqual(seen[0].headers.Range, 'bytes=0-262143');
  fakeRes._cb(Buffer.alloc(262144));
  const r = await p;
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.data.receivedBytes, 262144);
});

// ===========================================================================
//  二、ipc-video：TorrServer provider 桥接
// ===========================================================================

function trustEnv() {
  const winContents = { isDestroyed: () => false, getURL: () => 'file:///app/index.html' };
  const mainWindow = { isDestroyed: () => false, webContents: winContents };
  const checker = (event) => {
    try {
      if (!event || !event.sender || event.sender !== mainWindow.webContents) return false;
      if (event.senderFrame && event.senderFrame.parent) return false;
      const url = (event.senderFrame && event.senderFrame.url) || event.sender.getURL();
      return url === 'file:///app/index.html';
    } catch (_) { return false; }
  };
  return {
    checker,
    trusted: () => ({ sender: winContents, senderFrame: { url: 'file:///app/index.html' } }),
    forged: () => ({ sender: winContents, senderFrame: { url: 'https://evil.example/' } }),
  };
}

function loadIpc(cfg, userDataPath) {
  const env = trustEnv();
  const handlers = {};
  const mpvStub = {
    setConfig: () => {}, setEventBroadcast: () => {},
    createPlayer: () => Promise.resolve({}), destroyPlayer: () => Promise.resolve(true),
    command: () => Promise.resolve({}), getProperty: () => Promise.resolve(0),
    setProperty: () => Promise.resolve({}), seek: () => Promise.resolve({}),
    stopAndClean: () => Promise.resolve({}), listPlayers: () => [],
    createOverlay: () => Promise.resolve({ ok: true, data: {} }),
    destroyOverlay: () => Promise.resolve(true), setOverlayRect: () => true,
  };
  const dlStub = {
    setConfig: () => {}, start: () => Promise.resolve(), addTorrent: () => Promise.resolve({}),
    listTorrents: () => Promise.resolve([]), getTorrentFiles: () => Promise.resolve([]),
    deleteTorrent: () => Promise.resolve(true), getProgress: () => Promise.resolve({}),
  };
  const cfgBox = { current: cfg };
  const storeBox = { current: null };
  const stubs = {
    electron: { ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } } },
    path: require('path'),
    './mpv-controller': mpvStub,
    './download-manager': dlStub,
    './ffprobe': { setConfig: () => {}, probe: () => Promise.resolve({}) },
    './video-config': {
      get: () => cfgBox.current,
      applyStreamKernelOverrides: (p) => {
        Object.assign(cfgBox.current.streamKernel || {}, p || {});
      },
    },
    './protocol-adapters': { emby: {}, alist: {}, aliyun: {}, webdav: {} },
    './stream-kernel/btih': require('../desktop/stream-kernel/btih'),
    './stream-kernel/route': route,
    './stream-kernel/settings-store': require('../desktop/stream-kernel/settings-store'),
    './stream-kernel/stream-store': { createStreamStore: () => storeBox.current },
    './stream-kernel': {
      createTorrserverKernel: () => { throw new Error('本测不应装配真实内核'); },
    },
  };
  const sandbox = {
    require: (id) => (Object.prototype.hasOwnProperty.call(stubs, id) ? stubs[id] : {}),
    console, module: { exports: {} }, __dirname: path.join(ROOT, 'desktop'),
    setTimeout, clearTimeout, setImmediate,
    Date, Map, Set, Number, String, Boolean, Array, Object, JSON, Promise, Error, RegExp, Math,
  };
  vm.createContext(sandbox);
  vm.runInContext(IPC_SRC, sandbox, { filename: 'ipc-video.js' });
  sandbox.module.exports.initIpc({ isTrustedSender: env.checker, userDataPath });
  return { mod: sandbox.module.exports, handlers, env, cfgBox };
}

/** TorrServer 假内核客户端：add/addMagnet/info/stats/list/remove/prefetch，1 起文件下标。 */
function fakeTorrserverRuntime(overrides) {
  const entries = new Map();
  const calls = { add: [], remove: [], prefetch: [] };
  const removed = new Set();
  const files = [
    { index: 1, name: 'ep01.mkv', size: 1048576 },
    { index: 2, name: 'ep02.mkv', size: 2097152 },
    { index: 3, name: 'readme.nfo', size: 4096 },
  ];
  const client = {
    __provider: 'torrserver',
    add: (link) => { calls.add.push(link); return Promise.resolve({ ok: true, data: { hash: BTIH, stat: 0 } }); },
    addMagnet: (link) => { calls.add.push(link); return Promise.resolve({ ok: true, data: BTIH }); },
    info: () => Promise.resolve({ ok: true, data: { name: '剧集A', hash: BTIH, files: files.map((f) => ({ ...f })) } }),
    stats: () => Promise.resolve({ ok: true, data: {
      state: 'streaming', progressBytes: 1048576, totalBytes: 3145728, finished: false,
      dlRateMbps: 1.5, ulRateMbps: 0.2, peers: { live: 5, liveSeeders: 3 },
      seeders: 3,
    } }),
    list: () => Promise.resolve({ ok: true, data: removed.has(BTIH) ? [] : [{ id: BTIH, infoHash: BTIH, name: '剧集A' }] }),
    remove: (hash) => { calls.remove.push(hash); removed.add(String(hash)); return Promise.resolve({ ok: true, data: {} }); },
    prefetch: (hash, opts) => { calls.prefetch.push([hash, opts]); return Promise.resolve({ ok: true, data: { receivedBytes: 1024 } }); },
    redactedStreamUrl: (hash, idx) => 'http://127.0.0.1:9/stream?link=' + hash + '&index=' + idx + '&play=1',
    authHeader: () => 'Basic dGVzdDp0ZXN0',
  };
  // B3 评审返修：允许用例覆盖 remove/list/info，构造「清理失败 / 对账残留」路径。
  if (overrides && overrides.clientPatch) Object.assign(client, overrides.clientPatch);
  const store = {
    storePath: (b) => '/fake/torrserver/' + b,
    get: (b) => entries.get(b) || null,
    put: (e) => { entries.set(e.btih, Object.assign({}, e)); return entries.get(e.btih); },
    list: () => Array.from(entries.values()),
    touch: () => true,
    setLocked: () => true,
    remove: (b) => { entries.delete(b); return true; },
    setMaxCacheBytes: () => {},
    stats: () => ({ count: entries.size, totalBytes: 0, maxCacheBytes: 0 }),
  };
  const kernel = { start: () => Promise.resolve(true), state: { running: true, available: true }, client };
  const rt = Object.assign({
    store, kernel, client, calls, entries,
    mode: 'on', defaultKernel: 'torrserver', maxCacheBytes: 10737418240,
    cfg: { mediaLibrary: { rootDir: '/fake' }, streamKernel: { mode: 'on', defaultKernel: 'torrserver' } },
    metadataTimeoutMs: 60000, stallTimeoutMs: 90000, metadataPollMs: 1, stallPollMs: 1,
  }, overrides || {});
  return rt;
}

function setup(overrides) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfv-b3ts-'));
  const cfg = {
    mediaLibrary: { rootDir: '/fake/StellaMedia', cacheDir: '/fake/StellaMedia/cache', maxCacheSize: 10737418240 },
    streamKernel: { mode: 'on', dataDir: '/fake/sk', maxCacheBytes: 10737418240, defaultKernel: 'torrserver' },
  };
  const { mod, handlers, env } = loadIpc(cfg, dir);
  const rt = fakeTorrserverRuntime(overrides);
  mod._setStreamRuntimeForTest(rt);
  return { mod, handlers, env, rt, dir };
}

const CH = {
  add: 'stellaflix-video:stream-add', list: 'stellaflix-video:stream-list',
  del: 'stellaflix-video:stream-delete', url: 'stellaflix-video:stream-url',
};

test('B3-ipc-ts：add 经 TorrServer addMagnet，索引保存 1 起文件快照与数组位置', async () => {
  const s = setup();
  const r = await s.handlers[CH.add](s.env.trusted(), { magnet: MAGNET });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.data.taskId, BTIH);
  assert.strictEqual(r.data.fileIndex, 0, '默认选第一个视频文件（数组位置）');
  assert.strictEqual(s.rt.calls.add.length, 1, '走 TorrServer 加任务通道');
  const entry = s.rt.store.get(BTIH);
  assert.deepStrictEqual(norm(entry.files.map((f) => f.index)), [1, 2, 3]);
  assert.deepStrictEqual(norm(entry.selected), [0]);
  // 预热下标为内核语义（1 起）
  assert.deepStrictEqual(norm(s.rt.calls.prefetch), [[BTIH, { fileIndex: 1 }]]);
});

test('B3-ipc-ts：url 用内核下标——无请求取默认位置 0 → index=1；请求位置 1 → index=2', async () => {
  const s = setup();
  await s.handlers[CH.add](s.env.trusted(), { magnet: MAGNET });
  const a = await s.handlers[CH.url](s.env.trusted(), { btih: BTIH });
  assert.strictEqual(a.ok, true, JSON.stringify(a));
  assert.strictEqual(a.data.url, 'http://127.0.0.1:9/stream?link=' + BTIH + '&index=1&play=1');
  assert.strictEqual(a.data.fileIndex, 0, '回传数组位置，保持渲染层语义一致');
  const b = await s.handlers[CH.url](s.env.trusted(), { btih: BTIH, fileIndex: 1 });
  assert.strictEqual(b.data.url, 'http://127.0.0.1:9/stream?link=' + BTIH + '&index=2&play=1');
});

test('B3-ipc-ts：list 行转发 seeders/dlRate/files（TorrServer 归一）', async () => {
  const s = setup();
  await s.handlers[CH.add](s.env.trusted(), { magnet: MAGNET });
  const r = await s.handlers[CH.list](s.env.trusted());
  const row = r.data.find((x) => x.btih === BTIH);
  assert.ok(row, '应有流式任务行');
  assert.strictEqual(row.seeders, 3, 'connected_seeders → seeders');
  assert.strictEqual(row.peers, 5);
  assert.strictEqual(row.dlRate, 1.5);
  assert.strictEqual(row.ulRate, 0.2);
  assert.deepStrictEqual(norm(row.files.map((f) => f.index)), [1, 2, 3]);
  assert.ok(Math.abs(row.progress - 1048576 / 3145728) < 1e-9, 'progressBytes/totalBytes');
});

test('B3-ipc-ts：内核启动失败 → 固定码透传（可回落）且不带路径明细', async () => {
  const s = setup();
  s.rt.kernel.start = () => Promise.reject(new Error('TORRSERVER_NOT_FOUND（候选：C:\\secret\\TorrServer.exe）'));
  const r = await s.handlers[CH.add](s.env.trusted(), { magnet: MAGNET });
  assert.deepStrictEqual(norm(r), { ok: false, error: 'TORRSERVER_NOT_FOUND' });
  assert.strictEqual(JSON.stringify(r).indexOf('C:\\\\'), -1, '不得泄漏绝对路径');
  assert.strictEqual(route.isFallbackError(r.error), true, '该码应可回落 qBt');
});

test('B3-ipc-ts：客户端瞬时错误归一为 TorrServer 固定串', () => {
  const { mod } = loadIpc({ mediaLibrary: {}, streamKernel: {} }, fs.mkdtempSync(path.join(os.tmpdir(), 'sfv-b3ts-x-')));
  assert.strictEqual(mod.normalizeStreamError('TORRSERVER_TIMEOUT'), 'TORRSERVER_TIMEOUT');
  assert.strictEqual(mod.normalizeStreamError('TORRSERVER_CONNECT_REFUSED'), 'TORRSERVER_CONNECT_REFUSED');
  assert.strictEqual(route.isFallbackError('TORRSERVER_TIMEOUT'), true);
});

// B3 评审返修：认领失败后的 forget 必须收口——remove 失败或按 infoHash 对账仍命中，
// 一律报不可回落的 STREAM_CLEANUP_FAILED，避免渲染层回落 qBt 与残留任务形成双下载。
test('B3-ipc-ts：元数据失败 + remove 抛异常 → STREAM_CLEANUP_FAILED（不可回落）', async () => {
  const seen = [];
  const s = setup({
    clientPatch: {
      info: () => Promise.resolve({ ok: false, error: 'TORRSERVER_CONNECT_REFUSED' }),
      remove: (hash, opts) => { seen.push([hash, opts]); return Promise.reject(new Error('boom')); },
    },
  });
  const r = await s.handlers[CH.add](s.env.trusted(), { magnet: MAGNET });
  assert.deepStrictEqual(norm(r), { ok: false, error: 'STREAM_CLEANUP_FAILED' });
  assert.strictEqual(seen.length, 1, '应调用一次 remove');
  assert.deepStrictEqual(norm(seen[0][1]), { deleteFiles: false }, 'forget 意图保留本地数据');
  assert.strictEqual(route.isFallbackError(r.error), false, '清理失败不可回落');
});

test('B3-ipc-ts：元数据失败 + remove 静默未销账 → STREAM_CLEANUP_FAILED（不可回落）', async () => {
  const s = setup({
    clientPatch: {
      info: () => Promise.resolve({ ok: false, error: 'TORRSERVER_CONNECT_REFUSED' }),
      // remove 报成功但内核 list 仍命中同 infoHash：视为未销账
      remove: () => Promise.resolve({ ok: true, data: {} }),
      list: () => Promise.resolve({ ok: true, data: [{ id: BTIH, infoHash: BTIH, name: '剧集A' }] }),
    },
  });
  const r = await s.handlers[CH.add](s.env.trusted(), { magnet: MAGNET });
  assert.deepStrictEqual(norm(r), { ok: false, error: 'STREAM_CLEANUP_FAILED' });
  assert.strictEqual(route.isFallbackError(r.error), false, '清理失败不可回落');
});

test('B3-ipc-ts：元数据失败 + forget 成功 → 返回原可回落错误码', async () => {
  const s = setup({
    clientPatch: {
      info: () => Promise.resolve({ ok: false, error: 'TORRSERVER_CONNECT_REFUSED' }),
    },
  });
  const r = await s.handlers[CH.add](s.env.trusted(), { magnet: MAGNET });
  assert.deepStrictEqual(norm(r), { ok: false, error: 'STREAM_NOT_AVAILABLE' });
  assert.strictEqual(route.isFallbackError(r.error), true, '清理成功仍按原失败回落');
});

test('B3-route：FALLBACK_ERRORS 纳入 TorrServer 不可用族，排除输入类错误', () => {
  const fallback = ['TORRSERVER_NOT_FOUND', 'TORRSERVER_READY_TIMEOUT', 'TORRSERVER_CONNECT_REFUSED',
    'TORRSERVER_TIMEOUT', 'TORRSERVER_CHECKSUM_MISMATCH',
    // B3 评审返修：分发包体积不符 / 清单不可读同属「内核起不来」，必须可回落
    'TORRSERVER_SIZE_MISMATCH', 'TORRSERVER_UNREADABLE'];
  for (const c of fallback) assert.strictEqual(route.isFallbackError(c), true, c);
  for (const c of ['TORRSERVER_INVALID_JSON', 'TORRSERVER_INVALID_ARGUMENT', 'TORRSERVER_INVALID_LINK']) {
    assert.strictEqual(route.isFallbackError(c), false, c + ' 不应自动回落');
  }
  // 清理失败刻意不可回落（回落会与残留任务形成双下载）
  assert.strictEqual(route.isFallbackError('STREAM_CLEANUP_FAILED'), false);
});

test('B3-route：渲染层回落表（player-bar 内联 + huilian-queue）与 route.FALLBACK_ERRORS 逐项相等', () => {
  const fs2 = require('node:fs');
  const vm2 = require('node:vm');
  function loadTable(file) {
    const sandbox = { window: {}, URL: require('node:url').URL, console };
    sandbox.global = sandbox;
    vm2.createContext(sandbox);
    vm2.runInContext(fs2.readFileSync(path.join(ROOT, 'public', 'video', file), 'utf8'),
      sandbox, { filename: file });
    return sandbox.window.StellaflixVideo;
  }
  // C4 将删 huilian-queue.js；player-bar 内联表是幸存口径，必须同时校验两处与主进程一致。
  const q = loadTable('huilian-queue.js').huilianQueue;
  loadTable('huilian-player-bar.js'); // 可加载性（C4 后唯一幸存载体）
  const barSrc = fs2.readFileSync(path.join(ROOT, 'public', 'video', 'huilian-player-bar.js'), 'utf8');
  const barTable = (barSrc.match(/var STREAM_FALLBACK_ERRORS = \[([\s\S]*?)\];/) || [])[1] || '';
  const barList = barTable.split(',').map((s) => (s.trim().match(/'([^']+)'/) || [])[1]).filter(Boolean);
  assert.deepStrictEqual(norm(q.STREAM_FALLBACK_ERRORS), norm(route.FALLBACK_ERRORS),
    'huilian-queue 回落表必须与主进程逐项相等');
  assert.deepStrictEqual(norm(barList), norm(route.FALLBACK_ERRORS),
    'player-bar 内联回落表必须与主进程逐项相等（C4 删 queue 后仍有效）');
  assert.strictEqual(q.isStreamFallbackError('TORRSERVER_SIZE_MISMATCH'), true);
  assert.strictEqual(q.isStreamFallbackError('TORRSERVER_UNREADABLE'), true);
  assert.strictEqual(q.isStreamFallbackError('STREAM_CLEANUP_FAILED'), false);
});

// ===========================================================================
//  三、渲染层：多文件选集 + TorrServer 失败回落
// ===========================================================================

const { loadPage, fire } = require('./helpers/huilian-harness');

function uiSetup(opts) {
  const o = opts || {};
  const calls = { streamAdd: [], qbtAdd: [], getUrl: [], createOverlay: [] };
  const timers = [];
  const loaded = loadPage({
    bridge: {
      download: {
        list: () => Promise.resolve({ ok: true, data: [] }),
        files: () => Promise.resolve({ ok: true, data: [] }),
        addTorrent: (p) => { calls.qbtAdd.push(p); return Promise.resolve({ ok: true, data: {} }); },
      },
      player: {
        createOverlay: (opt) => { calls.createOverlay.push(opt); return Promise.resolve({ ok: true, data: { playerId: 'mpv-b3' } }); },
        destroyOverlay: () => Promise.resolve({ ok: true, data: true }),
        setBounds: () => Promise.resolve({ ok: true, data: true }),
        getProperty: () => Promise.resolve({ ok: true, data: null }),
        setProperty: () => Promise.resolve({ ok: true, data: null }),
        seek: () => Promise.resolve({ ok: true, data: null }),
        stopAndClean: () => Promise.resolve({ ok: true, data: true }),
        onEvent: () => () => {},
      },
    },
  });
  loaded.sandbox.Date = { now: () => 10000 };
  loaded.sandbox.setInterval = (fn, delay) => { timers.push({ fn, delay, id: timers.length + 1 }); return timers.length; };
  loaded.sandbox.clearInterval = () => {};
  loaded.page.mount(loaded.host);
  loaded.stage = loaded.doc.querySelector('.huilian-stage');
  loaded.stage._rect = { x: 0, y: 0, width: 640, height: 360 };
  loaded.bridge.stream = {
    route: () => Promise.resolve(o.routeRes || { ok: true, data: { mode: 'on', decision: 'kernel', reason: 'OK' } }),
    addMagnet: (m) => { calls.streamAdd.push(m); return Promise.resolve(o.streamRes || { ok: true, data: {} }); },
    list: () => Promise.resolve({ ok: true, data: o.streamRows || [] }),
    getUrl: (btih, idx) => {
      calls.getUrl.push([btih, idx]);
      return Promise.resolve({ ok: true, data: { btih, taskId: 'task-1', fileIndex: idx, url: 'http://127.0.0.1:9/stream?link=' + btih + '&index=' + (idx + 1) + '&play=1' } });
    },
    remove: () => Promise.resolve({ ok: true, data: {} }),
    getConfig: () => Promise.resolve({ ok: true, data: { mode: 'on' } }),
    setConfig: () => Promise.resolve({ ok: true, data: {} }),
    status: () => Promise.resolve({ ok: true, data: {} }),
  };
  return Object.assign(loaded, { calls, timers });
}

async function tick(t) {
  await flush();
  await Promise.all(t.timers.filter((x) => x.delay === 2000).map((x) => x.fn()));
  await flush();
}

test('B3-ui：多文件流式任务展开真实文件列表，可按集选区起播', async () => {
  const t = uiSetup({
    streamRows: [{
      btih: BTIH, taskId: 'task-1', name: '剧集A', state: 'streaming', progress: 0.1,
      sizeBytes: 3145728, selected: [0], seeders: 3, dlRate: 1.5,
      files: [
        { index: 1, name: 'ep01.mkv', size: 1048576 },
        { index: 2, name: 'readme.nfo', size: 4096 },
      ],
    }],
  });
  await tick(t);
  const row = t.doc.querySelector('.huilian-task[data-hash="' + BTIH + '"]');
  assert.ok(row, '任务行应存在');
  assert.ok(row.textContent.indexOf('种子 3') >= 0, '健康度展示：' + row.textContent);
  fire(row, 'click');
  await flush();
  const f0 = t.doc.querySelector('.huilian-file[data-index="0"]');
  const f1 = t.doc.querySelector('.huilian-file[data-index="1"]');
  assert.ok(f0 && f1, '应列出两个真实文件');
  assert.strictEqual(f0.getAttribute('data-playable'), '1', 'mkv 可选');
  assert.strictEqual(f1.getAttribute('data-playable'), '0', 'nfo 拦下');
  fire(f0, 'click');
  await flush();
  await flush();
  assert.deepStrictEqual(norm(t.calls.getUrl), [[BTIH, 0]], '点击第 1 集 → 数组位置 0');
  assert.strictEqual(t.calls.createOverlay.length, 1, '应起播');
  assert.strictEqual(t.calls.createOverlay[0].profile, 'stream');
});

test('B3-ui：TorrServer 启动失败码自动回落 qBt 完整下载', async () => {
  const t = uiSetup({
    streamRes: { ok: false, error: 'TORRSERVER_NOT_FOUND' },
    routeRes: { ok: true, data: { mode: 'on', defaultKernel: 'torrserver', kernel: 'torrserver', decision: 'kernel', reason: 'OK' } },
  });
  t.doc.querySelector('#huilian-input').value = MAGNET;
  fire(t.doc.querySelector('#huilian-add'), 'click');
  await tick(t);
  assert.strictEqual(t.calls.streamAdd.length, 1, '先尝试内核');
  assert.strictEqual(t.calls.qbtAdd.length, 1, 'TORRSERVER_NOT_FOUND 应自动转 qBt');
  assert.strictEqual(t.calls.qbtAdd[0].url, MAGNET);
});

