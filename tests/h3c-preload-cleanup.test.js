'use strict';

/**
 * H3-C：启用预热——preload 透传 + 有界预取通道 + 「未观看任务」回收契约。
 * ----------------------------------------------------------------------------
 * 覆盖（十期计划 §3-H3-C / §4-C）：
 *   A. ipc-video.getUrl 的 preload 意图透传：显式 true 才带键，缺省保持 {fromlast}；
 *   B. 新通道 stellaflix-video:stream-prefetch：注册、伪造 sender 拒绝、
 *      start/maxBytes/timeout 归一与 ≤1MiB 夹紧、内核下标换算、固定错误码；
 *   C. 清理矩阵：闲置超时命中 / 在用锁跳过 / 在播集合跳过 / 已观看跳过 /
 *      未到期跳过 / 内核不可用幂等清索引 / 内核删除失败保留条目；
 *   D. 渲染层分片计划与 desktop/stream-kernel/preload-plan.js 数值逐项一致；
 *   E. preload 白名单静态对齐（preload-video.js / torrent-playback.js）。
 *
 * 手法：vm 载入 ipc-video.js 源码 + stub 依赖 + _setStreamRuntimeForTest 注入假运行时。
 * 运行：node --test tests/h3c-preload-cleanup.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const IPC_SRC = fs.readFileSync(path.join(ROOT, 'desktop', 'ipc-video.js'), 'utf8');
const PRELOAD_SRC = fs.readFileSync(path.join(ROOT, 'desktop', 'preload-video.js'), 'utf8');
const TORRENT_SRC = fs.readFileSync(path.join(ROOT, 'public', 'video', 'torrent-playback.js'), 'utf8');
const realBtih = require('../desktop/stream-kernel/btih');
const preloadPlan = require('../desktop/stream-kernel/preload-plan');

const MAGNET = 'magnet:?xt=urn:btih:43519d14444904f6015e1a0d92018068fb0a49fa&tr=https%3A%2F%2Fa%2Fannounce';
const BTIH = '43519d14444904f6015e1a0d92018068fb0a49fa';
const MIB = 1024 * 1024;
const IDLE_MS = 10 * 60 * 1000;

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
  const overlayCalls = [];
  const mpvStub = {
    setConfig: () => {}, setEventBroadcast: () => {},
    createPlayer: () => Promise.resolve({}), destroyPlayer: () => Promise.resolve(true),
    command: () => Promise.resolve({}), getProperty: () => Promise.resolve(0),
    setProperty: () => Promise.resolve({}), seek: () => Promise.resolve({}),
    stopAndClean: () => Promise.resolve({}), resolveMpvAssets: () => ({}), listPlayers: () => [],
    createOverlay: (o) => { overlayCalls.push(o); return Promise.resolve({ ok: true, data: {} }); },
    destroyOverlay: () => Promise.resolve(true),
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
    './stream-kernel/route': require('../desktop/stream-kernel/route'),
    './stream-kernel/preload-plan': require('../desktop/stream-kernel/preload-plan'),
  };
  const sandbox = {
    require: (id) => (Object.prototype.hasOwnProperty.call(stubs, id) ? stubs[id] : {}),
    console, module: { exports: {} }, __dirname: path.join(ROOT, 'desktop'),
    setTimeout, clearTimeout, setImmediate,
    Date, Map, Set, Number, String, Boolean, Array, Object, JSON, Promise, Error, RegExp, Math,
  };
  vm.createContext(sandbox);
  vm.runInContext(IPC_SRC, sandbox, { filename: 'ipc-video.js' });
  sandbox.module.exports.initIpc({ isTrustedSender: env.checker });
  return { mod: sandbox.module.exports, handlers, env, overlayCalls };
}

/** 组装假运行时；可传入 client/kernel/store 行为覆盖（与 stream-kernel-ipc 夹具同形）。 */
function fakeRuntime(overrides) {
  const entries = new Map();
  const calls = { addMagnet: [], remove: [], info: [], stats: [], streamUrl: [], touch: [] };
  const removedIds = new Set();
  const client = {
    addMagnet: (magnet, opts) => { calls.addMagnet.push([magnet, opts]); return Promise.resolve({ ok: true, data: 'task-1' }); },
    info: () => Promise.resolve({
      ok: true,
      data: { name: '演示电影', files: [{ name: 'a.mkv', size: 1048576, included: true }] },
    }),
    stats: () => Promise.resolve({ ok: true, data: { progressBytes: 1, finished: false } }),
    list: () => Promise.resolve({
      ok: true,
      data: removedIds.has('task-1') ? [] : [{ id: 'task-1', infoHash: BTIH, name: '演示电影' }],
    }),
    remove: (id, opts) => {
      calls.remove.push([id, opts]);
      removedIds.add(String(id));
      return Promise.resolve({ ok: true, data: {} });
    },
    streamUrl: (id, idx) => { calls.streamUrl.push([id, idx]); return 'http://user:pw@127.0.0.1:9/torrents/' + id + '/stream/' + idx; },
    redactedStreamUrl: (id, idx) => 'http://127.0.0.1:9/torrents/' + id + '/stream/' + idx,
    authHeader: () => 'Basic dGVzdDp0ZXN0',
  };
  const store = {
    storePath: (b) => '/fake/StellaMedia/cache/stream/' + b,
    get: (b) => entries.get(b) || null,
    put: (e) => { entries.set(e.btih, Object.assign({}, e)); return entries.get(e.btih); },
    list: () => Array.from(entries.values()),
    touch: (b) => { calls.touch.push(b); return entries.has(b); },
    setLocked: () => true,
    remove: (b) => { entries.delete(b); return true; },
  };
  const kernel = { start: () => Promise.resolve(true), state: { running: true, available: true }, client };
  const rt = Object.assign({
    store, kernel, client, calls, entries,
    mode: 'on', maxCacheBytes: 10737418240,
    metadataTimeoutMs: 60000, stallTimeoutMs: 90000, metadataPollMs: 1, stallPollMs: 1,
  }, overrides || {});
  if (overrides && overrides.client) Object.assign(client, overrides.client);
  if (overrides && overrides.store) Object.assign(store, overrides.store);
  return rt;
}

function setup(overrides) {
  const cfg = {
    mediaLibrary: { rootDir: '/fake/StellaMedia', cacheDir: '/fake/StellaMedia/cache', maxCacheSize: 10737418240 },
    streamKernel: { mode: 'on' },
  };
  const { mod, handlers, env } = loadIpc(cfg);
  const rt = fakeRuntime(overrides);
  mod._setStreamRuntimeForTest(rt);
  return { mod, handlers, rt, env };
}

const CH = {
  add: 'stellaflix-video:stream-add',
  url: 'stellaflix-video:stream-url',
  prefetch: 'stellaflix-video:stream-prefetch',
};

const norm = (v) => JSON.parse(JSON.stringify(v));

// ---------------------------------------------------------------- A preload 透传

test('H3-C url：显式 preload=true 才带键；缺省/假值保持 {fromlast} 既有形状', async () => {
  const seen = [];
  const s = setup({
    client: {
      redactedStreamUrl: (id, idx, opts) => { seen.push([id, idx, opts]); return 'http://127.0.0.1:9/t/' + id + '/' + idx; },
    },
  });
  await s.handlers[CH.add](s.env.trusted(), { magnet: MAGNET });

  const r1 = await s.handlers[CH.url](s.env.trusted(), { btih: BTIH, preload: true });
  assert.strictEqual(r1.ok, true, JSON.stringify(r1));
  assert.deepStrictEqual(norm(seen[0]), ['task-1', 1, { fromlast: false, preload: true }], '显式 preload 应透传');

  await s.handlers[CH.url](s.env.trusted(), { btih: BTIH });
  assert.deepStrictEqual(norm(seen[1]), ['task-1', 1, { fromlast: false }], '缺省不得出现 preload 键');

  await s.handlers[CH.url](s.env.trusted(), { btih: BTIH, preload: 'yes' });
  assert.deepStrictEqual(norm(seen[2]), ['task-1', 1, { fromlast: false }], '非 true 一律视为不带');
});

// ---------------------------------------------------------------- B prefetch 通道

test('H3-C prefetch：通道注册 + 伪造 sender 拒绝且不触达内核', async () => {
  const prefs = [];
  const s = setup({
    client: {
      prefetch: (id, o) => { prefs.push([id, o]); return Promise.resolve({ ok: true, data: { receivedBytes: 1 } }); },
    },
  });
  assert.strictEqual(typeof s.handlers[CH.prefetch], 'function', '应注册 prefetch 通道');
  let touched = false;
  const guardList = s.rt.client.list;
  s.rt.client.list = () => { touched = true; return Promise.resolve({ ok: true, data: [] }); };
  const r = await s.handlers[CH.prefetch](s.env.forged(), { btih: BTIH, fileIndex: 0 });
  assert.deepStrictEqual(norm(r), { ok: false, error: 'UNTRUSTED_SENDER' });
  assert.strictEqual(touched, false, '被拒请求不得触达内核');
  s.rt.client.list = guardList;
  assert.strictEqual(prefs.length, 0);
});

test('H3-C prefetch：成功路径——内核下标换算 / 分片夹紧 ≤1MiB / 回执字段透传', async () => {
  const prefs = [];
  const s = setup({
    client: {
      prefetch: (id, o) => {
        prefs.push([id, o]);
        return Promise.resolve({ ok: true, data: { status: '206', contentRange: 'bytes 0-1048575/1048576', receivedBytes: 1048576 } });
      },
    },
  });
  await s.handlers[CH.add](s.env.trusted(), { magnet: MAGNET });
  // add 的 R2-2 后台预热也会调 prefetch（无 start/maxBytes）；先等它落地再清空记录，
  // 避免与本用例的显式分片调用混淆。
  await new Promise((res) => setTimeout(res, 30));
  prefs.length = 0;

  const r = await s.handlers[CH.prefetch](
    s.env.trusted(), { btih: BTIH, fileIndex: 0, start: 0, maxBytes: 5 * MIB });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.data.btih, BTIH);
  assert.strictEqual(r.data.taskId, 'task-1');
  assert.strictEqual(r.data.fileIndex, 0);
  assert.strictEqual(r.data.kernelIndex, 1, 'TorrServer 下标 1 起');
  assert.strictEqual(r.data.maxBytes, 1 * MIB, '单次上限夹到 1MiB');
  assert.strictEqual(r.data.receivedBytes, 1048576);
  assert.strictEqual(r.data.contentRange, 'bytes 0-1048575/1048576');
  assert.deepStrictEqual(norm(prefs[0]), ['task-1', { fileIndex: 1, start: 0, maxBytes: 1048576 }]);

  // 负数 start 归一到 0；缺省 maxBytes 取 1MiB
  await s.handlers[CH.prefetch](s.env.trusted(), { btih: BTIH, start: -99 });
  assert.deepStrictEqual(norm(prefs[1]), ['task-1', { fileIndex: 1, start: 0, maxBytes: 1048576 }]);

  // 未知任务（索引无、内核 list 不命中）→ 固定码，不抛栈
  const s2 = setup({ client: { list: () => Promise.resolve({ ok: true, data: [] }) } });
  const miss = await s2.handlers[CH.prefetch](s2.env.trusted(), { btih: BTIH, fileIndex: 0 });
  assert.deepStrictEqual(norm(miss), { ok: false, error: 'STREAM_TASK_NOT_FOUND' });
});

// ---------------------------------------------------------------- C 清理矩阵

/** 造五条样本：到期未观看 / 上锁 / 在播 / 已观看 / 刚加入。 */
function seedSweepRt(now) {
  const rt = fakeRuntime();
  const b = (ch) => ch.repeat(40);
  rt.store.put({ btih: b('1'), taskId: 't-idle', addedAt: now - IDLE_MS - 1000, lastPlayedAt: 0, locked: false });
  rt.store.put({ btih: b('2'), taskId: 't-lock', addedAt: now - IDLE_MS - 1000, lastPlayedAt: 0, locked: true });
  rt.store.put({ btih: b('3'), taskId: 't-play', addedAt: now - IDLE_MS - 1000, lastPlayedAt: 0, locked: false });
  rt.store.put({ btih: b('4'), taskId: 't-watched', addedAt: now - IDLE_MS - 1000, lastPlayedAt: now - 1000, locked: false });
  rt.store.put({ btih: b('5'), taskId: 't-fresh', addedAt: now - 1000, lastPlayedAt: 0, locked: false });
  return rt;
}

test('H3-C 清理：仅「从未观看且闲置 ≥10min」被回收；上锁/在播/已观看/未到期全部保留', async () => {
  const now = Date.now();
  const rt = seedSweepRt(now);
  const { mod } = loadIpc({ mediaLibrary: {}, streamKernel: { mode: 'on' } });
  const r = await mod.sweepUnwatchedTasks(rt, { maxIdleMs: IDLE_MS, inPlayBtihs: ['3'.repeat(40)] });
  assert.deepStrictEqual(norm(r), { scanned: 5, candidates: 1, removed: 1, failed: 0 });
  assert.deepStrictEqual(norm(rt.calls.remove), [['t-idle', { deleteFiles: true }]]);
  const left = rt.store.list().map((e) => e.taskId).sort();
  assert.deepStrictEqual(left, ['t-fresh', 't-lock', 't-play', 't-watched'], '其余四类必须留存');
});

test('H3-C 清理：内核不可用时幂等清索引（引擎无任务可删，索引不得常驻）', async () => {
  const now = Date.now();
  const rt = seedSweepRt(now);
  rt.kernel = { start: () => Promise.resolve(true), state: { running: false, available: false }, client: null };
  const { mod } = loadIpc({ mediaLibrary: {}, streamKernel: { mode: 'on' } });
  const r = await mod.sweepUnwatchedTasks(rt, { maxIdleMs: IDLE_MS, inPlayBtihs: ['3'.repeat(40)] });
  assert.strictEqual(r.candidates, 1);
  assert.strictEqual(r.removed, 1);
  assert.strictEqual(rt.calls.remove.length, 0, '内核不可用不得调用客户端')
  assert.strictEqual(rt.store.list().length, 4);
});

test('H3-C 清理：内核 remove 失败 → 计 failed 且保留条目（下轮可重试）', async () => {
  const now = Date.now();
  const rt = seedSweepRt(now);
  rt.client.remove = () => Promise.resolve({ ok: false, error: 'TORRSERVER_TIMEOUT' });
  const { mod } = loadIpc({ mediaLibrary: {}, streamKernel: { mode: 'on' } });
  const r = await mod.sweepUnwatchedTasks(rt, { maxIdleMs: IDLE_MS, inPlayBtihs: ['3'.repeat(40)] });
  assert.strictEqual(r.candidates, 1);
  assert.strictEqual(r.removed, 0);
  assert.strictEqual(r.failed, 1);
  assert.ok(rt.store.get('1'.repeat(40)), '失败必须保留索引条目');
});

test('H3-C 清理：纯选择器口径与主进程模块一致（selectUnwatchedEntries）', () => {
  const now = 1_000_000;
  const base = { taskId: 't', addedAt: now - IDLE_MS - 1, lastPlayedAt: 0 };
  const rows = [
    Object.assign({}, base, { btih: 'a'.repeat(40) }),
    Object.assign({}, base, { btih: 'b'.repeat(40), locked: true }),
    Object.assign({}, base, { btih: 'c'.repeat(40) }),
    Object.assign({}, base, { btih: 'd'.repeat(40), lastPlayedAt: now }),
  ];
  const got = preloadPlan.selectUnwatchedEntries(rows, now, { maxIdleMs: IDLE_MS, inPlayBtihs: ['c'.repeat(40)] });
  assert.deepStrictEqual(got.map((x) => x.btih), ['a'.repeat(40)]);
  assert.strictEqual(got[0].reason, 'IDLE_TIMEOUT');
  // 缺 taskId / 空 btih 直接跳过
  const bad = preloadPlan.selectUnwatchedEntries([
    { btih: '', taskId: 't', addedAt: now - IDLE_MS - 1 },
    { btih: 'e'.repeat(40), taskId: '', addedAt: now - IDLE_MS - 1 },
  ], now, { maxIdleMs: IDLE_MS });
  assert.deepStrictEqual(bad, []);
});

// ---------------------------------------------------------------- D 计划一致性

test('H3-C 计划：渲染层镜像与 desktop/stream-kernel/preload-plan.js 逐项一致', () => {
  const sandbox = {
    console, Promise, Date, Math, JSON, RegExp, String, Number, Object, Array, Error, Set, Map, isFinite,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(TORRENT_SRC, sandbox, { filename: 'torrent-playback.js' });
  const t = sandbox.StellaflixVideo.torrentPlayback._test;
  assert.ok(t, '应暴露 _test');

  const sizes = [1048576, 10 * MIB, 24 * MIB, 100 * MIB, 129241752, 0, -5, NaN];
  const limitSets = [
    undefined,
    {},
    { minHeadBytes: 4 * MIB, maxHeadBytes: 8 * MIB, tailBytes: 1 * MIB },
    { minHeadBytes: 0, maxHeadBytes: 'x', tailBytes: -1 },   // 非法回默认
    { minHeadBytes: 9 * MIB, maxHeadBytes: 4 * MIB },         // 大小颠倒 → 交换
  ];
  for (const size of sizes) {
    for (const lim of limitSets) {
      // vm 跨 realm：深比较前先归一原型（与仓库既有 vm 测试同口径）
      assert.deepStrictEqual(
        norm(t.planPreloadBytes(size, lim)),
        norm(preloadPlan.planPreloadBytes(size, lim)),
        'planPreloadBytes 不一致 size=' + size + ' lim=' + JSON.stringify(lim));
      assert.deepStrictEqual(
        norm(t.clampPreloadLimits(lim)),
        norm(preloadPlan.clampLimits(lim)),
        'clampLimits 不一致 lim=' + JSON.stringify(lim));
    }
  }
});

test('H3-C 计划：分片严格有序、单片 ≤1MiB、总字节等于头尾预算', () => {
  const sandbox = {
    console, Promise, Date, Math, JSON, RegExp, String, Number, Object, Array, Error, Set, Map, isFinite,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(TORRENT_SRC, sandbox, { filename: 'torrent-playback.js' });
  const t = sandbox.StellaflixVideo.torrentPlayback._test;
  assert.strictEqual(t.PREFETCH_CHUNK_BYTES, MIB);

  for (const [size, lim] of [
    [129241752, undefined],
    [100 * MIB, { minHeadBytes: 4 * MIB, maxHeadBytes: 8 * MIB, tailBytes: 1 * MIB }],
    [10 * MIB, undefined],
    [512 * 1024, undefined],
  ]) {
    const plan = t.planPreloadBytes(size, lim);
    const chunks = t.buildPrefetchChunks(size, lim);
    assert.ok(chunks.length > 0, '应有分片');
    let sum = 0;
    // 头段：从 0 起连续覆盖到 headBytes
    let cursor = 0;
    for (const c of chunks) {
      assert.ok(c.maxBytes <= MIB && c.maxBytes >= 1, '单片须 ≤1MiB 且为正');
      assert.strictEqual(c.start, cursor, '同段内分片必须首尾相接');
      cursor += c.maxBytes;
      sum += c.maxBytes;
      if (cursor === plan.headBytes && plan.tailBytes > 0) {
        // 进入尾段：允许一次跳到 tailStart
        cursor = plan.tailStart;
      }
    }
    assert.strictEqual(cursor, size, '末片应正好覆盖到文件尾');
    assert.strictEqual(sum, plan.totalBytes, '分片总量应等于 head+tail');
  }

  // 开关读取：'1'/'true' 开，其余关；异常 storage 不抛错
  assert.strictEqual(t.readPreloadToggle({ getItem: () => '1' }), true);
  assert.strictEqual(t.readPreloadToggle({ getItem: () => 'TRUE' }), true);
  assert.strictEqual(t.readPreloadToggle({ getItem: () => '0' }), false);
  assert.strictEqual(t.readPreloadToggle(null), false);
  assert.strictEqual(t.readPreloadToggle({ getItem: () => { throw new Error('x'); } }), false);
});

// ---------------------------------------------------------------- E 静态对齐

test('H3-C 静态：preload 白名单新增 prefetch 通道/方法，主进程通道同名', () => {
  assert.ok(PRELOAD_SRC.indexOf("streamPrefetch: 'stellaflix-video:stream-prefetch'") >= 0,
    'preload 应声明 streamPrefetch 通道');
  assert.ok(/prefetch:\s*\(btih,\s*fileIndex,\s*opts\)/.test(PRELOAD_SRC), 'preload 应暴露 stream.prefetch');
  assert.ok(IPC_SRC.indexOf("prefetch: 'stellaflix-video:stream-prefetch'") >= 0, '主进程应声明同名通道');
  assert.ok(TORRENT_SRC.indexOf('kickBoundedPrefetch') >= 0, '渲染层应实现有界预取执行体');
  assert.ok(/readPreloadToggle\(\)\s*&&/.test(TORRENT_SRC), '默认关闭：仅在开关打开时预取');
  assert.ok(/stellaflix-sfv-preload-best-v1/.test(PRELOAD_SRC) || /PRELOAD_TOGGLE_KEY/.test(TORRENT_SRC),
    '开关键应与主进程 preload-plan 一致');
  assert.strictEqual(preloadPlan.TOGGLE_KEY, 'stellaflix-sfv-preload-best-v1');
  assert.strictEqual(preloadPlan.PREFETCH_CHUNK_BYTES, MIB);
});
