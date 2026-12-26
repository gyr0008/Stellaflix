'use strict';

/**
 * H3-E：存储上限与清理——契约测（计划 §3-H3-E / §4-E）。
 * ----------------------------------------------------------------------------
 * 覆盖：
 *   A. settings-store：新增四个设置键的白名单归一与默认值；
 *   B. stream-store：条目上限淘汰顺序、locked/在播双闸、put() 自身保护、
 *      残留优先、孤儿清理、深度清理、磁盘剩余空间探测（含注入）；
 *   C. ipc-video：落盘通道下发（UseDisk+TorrentsSavePath 双写）、设置即时生效、
 *      status 磁盘水位兜底（低可用注入）、手动「立即清理」通道、add 维护链触发。
 *
 * 运行：node --test tests/h3e-storage-limits.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const settingsStore = require('../desktop/stream-kernel/settings-store');
const { createStreamStore, DEFAULT_MAX_ENTRIES } = require('../desktop/stream-kernel/stream-store');
const realBtih = require('../desktop/stream-kernel/btih');
const IPC_SRC = fs.readFileSync(path.join(ROOT, 'desktop', 'ipc-video.js'), 'utf8');
const PRELOAD_SRC = fs.readFileSync(path.join(ROOT, 'desktop', 'preload-video.js'), 'utf8');

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const D = 'd'.repeat(40);
const MAGNET = 'magnet:?xt=urn:btih:' + A + '&tr=https%3A%2F%2Fa%2Fannounce';

function mkTmp(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sf-h3e-' + name + '-'));
}

function seedDir(store, btih, bytes) {
  const dir = store.storePath(btih);
  fs.mkdirSync(dir, { recursive: true });
  if (bytes > 0) fs.writeFileSync(path.join(dir, 'blob.bin'), Buffer.alloc(bytes));
  return dir;
}

// ===========================================================================
//  A. settings-store 白名单
// ===========================================================================

test('H3-E settings：默认值——开 / 8GiB / 20 条 / 512MiB，且常量与导出一致', () => {
  const d = settingsStore.DEFAULT_STREAM_KERNEL;
  assert.strictEqual(d.diskCacheEnabled, true, 'A 彻底版：落盘默认开启');
  assert.strictEqual(d.diskCacheQuotaBytes, 8 * 1024 * 1024 * 1024);
  assert.strictEqual(d.maxEntries, 20);
  assert.strictEqual(d.diskFreeMinBytes, 512 * 1024 * 1024);
  assert.strictEqual(settingsStore.DISK_CACHE_DEFAULTS.enabled, true);
  assert.strictEqual(settingsStore.DISK_CACHE_DEFAULTS.quotaBytes, d.diskCacheQuotaBytes);
  assert.strictEqual(settingsStore.DISK_CACHE_DEFAULTS.maxEntries, d.maxEntries);
  assert.strictEqual(DEFAULT_MAX_ENTRIES, 20);
});

test('H3-E settings：白名单归一——只认真布尔/正整数/有限数值，非法值一律丢弃', () => {
  const good = settingsStore.normalizeOverrides({
    diskCacheEnabled: true,
    diskCacheQuotaBytes: 123456789,
    maxEntries: 7,
    diskFreeMinBytes: 0,
  });
  assert.deepStrictEqual(good, {
    diskCacheEnabled: true,
    diskCacheQuotaBytes: 123456789,
    maxEntries: 7,
    diskFreeMinBytes: 0,
  });

  const bad = settingsStore.normalizeOverrides({
    diskCacheEnabled: 'true',     // 字符串不得隐式强转
    diskCacheQuotaBytes: -1,      // 必须为正
    diskCacheQuotaBytesX: 5,
    maxEntries: 0,                // 必须 ≥1
    maxEntries2: 2.5,
    diskFreeMinBytes: '512',      // 字符串不得隐式强转
  });
  assert.deepStrictEqual(bad, {});
});

test('H3-E settings：writeOverrides 读-合并-写往返保留新键', () => {
  const tmp = mkTmp('settings');
  try {
    const file = path.join(tmp, 'stream-kernel-settings.json');
    settingsStore.writeOverrides(file, { mode: 'gray', diskCacheEnabled: true, maxEntries: 3 });
    settingsStore.writeOverrides(file, { diskCacheQuotaBytes: 2048, maxEntries: 9 });
    const got = settingsStore.readOverrides(file);
    assert.strictEqual(got.mode, 'gray');
    assert.strictEqual(got.diskCacheEnabled, true);
    assert.strictEqual(got.maxEntries, 9);
    assert.strictEqual(got.diskCacheQuotaBytes, 2048);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ===========================================================================
//  B. stream-store 行为
// ===========================================================================

test('H3-E store：条目上限——超限时按最久未播淘汰，压回上限内', () => {
  const tmp = mkTmp('entries');
  try {
    const store = createStreamStore({ cacheDir: path.join(tmp, 'cache'), maxCacheBytes: 100000, maxEntries: 3 });
    [A, B, C, D].forEach((b, i) => {
      seedDir(store, b, 100);
      store.put({ btih: b, name: b, taskId: String(i), addedAt: 100 + i, lastPlayedAt: 0 });
    });
    assert.deepStrictEqual(store.list().map((e) => e.btih), [D, C, B], '最旧的 A 应被淘汰');
    assert.strictEqual(fs.existsSync(store.storePath(A)), false);
    assert.strictEqual(store.stats().maxEntries, 3);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('H3-E store：locked 与在播双闸——全被保护时上限不可硬保证，如实保留', () => {
  const tmp = mkTmp('protect');
  try {
    let inPlay = new Set([C]);
    const store = createStreamStore({
      cacheDir: path.join(tmp, 'cache'),
      maxCacheBytes: 100000,
      maxEntries: 100,
      inPlayChecker: (b) => inPlay.has(b),
    });
    [A, B, C].forEach((b, i) => {
      seedDir(store, b, 100);
      store.put({ btih: b, name: b, taskId: String(i), addedAt: 100 + i, lastPlayedAt: 0 });
    });
    assert.strictEqual(store.list().length, 3, '前置：三条均在');
    // 收紧到 2 条：A、B 可回收；C 在播 → 只淘汰最旧的 A（压回上限内即停）
    store.setLimits({ maxEntries: 2 });
    assert.deepStrictEqual(store.list().map((e) => e.btih), [C, B], '在播 C 必须保留，B 仍在上限内');
    assert.strictEqual(fs.existsSync(store.storePath(A)), false);

    // 场景二：剩余全部受保护（B 上锁、A/C 在播）→ 上限不可硬保证，一条都不能删
    store.setLimits({ maxEntries: 100 }); // 先放宽，避免补档被即时淘汰
    seedDir(store, A, 100);
    store.put({ btih: A, name: 'A', taskId: '0', addedAt: 1, lastPlayedAt: 0 });
    store.setLocked(B, true);
    inPlay = new Set([A, C]);
    assert.strictEqual(store.list().length, 3, '前置：A/B/C 均在');
    assert.deepStrictEqual(store.setLimits({ maxEntries: 1 }), { maxCacheBytes: 100000, maxEntries: 1 });
    assert.strictEqual(store.list().length, 3, 'locked/在播全保护时不得删除任何条目');
    assert.ok(store.get(B) && store.get(C) && store.get(A));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('H3-E store：put() 即时淘汰保护本次写入——配额已超时新条目不被自己删掉', () => {
  const tmp = mkTmp('put-protect');
  try {
    const store = createStreamStore({ cacheDir: path.join(tmp, 'cache'), maxCacheBytes: 10, maxEntries: 100 });
    seedDir(store, A, 100); // 仅一条，体积已超上限
    const merged = store.put({ btih: A, name: 'A', taskId: '1', addedAt: 1, lastPlayedAt: 0 });
    assert.ok(merged, 'put 应返回条目');
    assert.ok(store.get(A), '刚写入的条目不得被自己触发的 evict 删除');
    assert.ok(fs.existsSync(store.storePath(A)), '数据目录必须保留到后续维护链处理');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('H3-E store：字节配额 LRU 仍生效——在播条目超限时保留（软上限如实告知）', () => {
  const tmp = mkTmp('lru-inplay');
  try {
    const store = createStreamStore({
      cacheDir: path.join(tmp, 'cache'),
      maxCacheBytes: 100000,
      maxEntries: 100,
      inPlayChecker: (b) => b === C,
    });
    [A, B, C].forEach((b, i) => {
      seedDir(store, b, 1000);
      store.put({ btih: b, name: b, taskId: String(i), addedAt: 100 + i, lastPlayedAt: 100 + i });
    });
    assert.strictEqual(store.stats().totalBytes, 3000, '前置：三目录合计 3000');
    store.setLimits({ maxCacheBytes: 1500 });
    assert.deepStrictEqual(store.list().map((e) => e.btih), [C], '未受保护的 A、B 先淘汰，在播 C 保留');
    assert.strictEqual(store.stats().totalBytes, 1000);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('H3-E store：setLimits 同时生效并立即淘汰（字节 + 条目）', () => {
  const tmp = mkTmp('set-limits');
  try {
    const store = createStreamStore({ cacheDir: path.join(tmp, 'cache'), maxCacheBytes: 100000, maxEntries: 100 });
    [A, B, C].forEach((b, i) => {
      seedDir(store, b, 1000);
      store.put({ btih: b, name: b, taskId: String(i), addedAt: 100 + i, lastPlayedAt: 0 });
    });
    const r = store.setLimits({ maxCacheBytes: 1500, maxEntries: 2 });
    assert.deepStrictEqual(r, { maxCacheBytes: 1500, maxEntries: 2 });
    // 先按字节淘汰 A（1000+1000 > 1500 → 删 A），再按条目淘汰 B（剩 C）
    assert.deepStrictEqual(store.list().map((e) => e.btih), [C]);
    assert.strictEqual(store.setMaxEntries(true), 2, '非法条目数保持原值');
    assert.strictEqual(store.setMaxCacheBytes('x'), 1500, '非法字节数保持原值');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('H3-E store：cleanupOrphans——删无索引孤儿，保留在索引/残留/在播与非 hex 目录', () => {
  const tmp = mkTmp('orphan');
  try {
    let inPlay = new Set([C]);
    const store = createStreamStore({
      cacheDir: path.join(tmp, 'cache'),
      inPlayChecker: (b) => inPlay.has(b),
    });
    // 先建索引（此时盘上只有 A），再铺其余目录——模拟「索引存在 + 磁盘孤儿」的真实场景
    seedDir(store, A, 64);
    store.put({ btih: A, name: 'A', taskId: '1', addedAt: 1 });   // 有索引
    seedDir(store, B, 64);                                          // 无索引孤儿
    seedDir(store, C, 64);                                          // 在播占用
    seedDir(store, D, 64);
    store.put({ btih: D, name: 'D', taskId: '4', addedAt: 4 });   // 先入索引，再 forget 转残留
    store.remove(D, { deleteFiles: false });                       // 残留账（目录仍在）
    fs.mkdirSync(path.join(store.streamRoot(), 'not-a-btih'), { recursive: true });

    const r = store.cleanupOrphans({});
    assert.deepStrictEqual(r.removed, [B], '只有无索引、非残留、非在播的 B 是孤儿');
    assert.strictEqual(fs.existsSync(store.storePath(B)), false);
    assert.ok(fs.existsSync(store.storePath(A)), '索引条目不得清');
    assert.ok(fs.existsSync(store.storePath(D)), '残留账不得清');
    assert.ok(fs.existsSync(store.storePath(C)), '在播不得清');
    assert.ok(fs.existsSync(path.join(store.streamRoot(), 'not-a-btih')), '非 hex 目录不动');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('H3-E store：deepCleanup——清全部可回收（含残留），locked/在播保留', () => {
  const tmp = mkTmp('deep');
  try {
    let inPlay = new Set([C]);
    const store = createStreamStore({
      cacheDir: path.join(tmp, 'cache'),
      inPlayChecker: (b) => inPlay.has(b),
    });
    seedDir(store, A, 64); seedDir(store, B, 64); seedDir(store, C, 64); seedDir(store, D, 64);
    store.put({ btih: A, name: 'A', taskId: '1', addedAt: 1, lastPlayedAt: 0 });
    store.put({ btih: B, name: 'B', taskId: '2', addedAt: 2, lastPlayedAt: 0 });
    store.put({ btih: C, name: 'C', taskId: '3', addedAt: 3, lastPlayedAt: 0 });
    store.setLocked(B, true);
    store.remove(D, { deleteFiles: false });

    const removed = store.deepCleanup({});
    assert.ok(removed.indexOf(A) >= 0, '普通可回收条目应清');
    assert.ok(removed.indexOf(D) >= 0, '残留账在深度清理中回收');
    assert.strictEqual(removed.indexOf(B), -1, 'locked 不得清');
    assert.strictEqual(removed.indexOf(C), -1, '在播不得清');
    assert.ok(store.get(B) && store.get(C));
    assert.strictEqual(store.list().length, 2);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('H3-E store：statFreeBytes——真实目录可用；注入 statfs 精确取值；不支持时返回 null', () => {
  const tmp = mkTmp('free');
  try {
    const store = createStreamStore({ cacheDir: path.join(tmp, 'cache') });
    const free = store.statFreeBytes(tmp);
    assert.strictEqual(typeof free, 'number');
    assert.ok(free > 0, '真实 statfs 应给出正数');

    const injected = createStreamStore({
      cacheDir: path.join(tmp, 'cache2'),
      fsImpl: { statfsSync: () => ({ bsize: 1024, bavail: 5, blocks: 100 }) },
    });
    assert.strictEqual(injected.statFreeBytes(path.join(tmp, 'cache2')), 5120);

    const unsupported = createStreamStore({
      cacheDir: path.join(tmp, 'cache3'),
      fsImpl: { statfsSync: undefined, statvfsSync: undefined },
    });
    assert.strictEqual(unsupported.statFreeBytes(path.join(tmp, 'cache3')), null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ===========================================================================
//  C. ipc-video 接线（vm 载入 + 假运行时）
// ===========================================================================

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

/** 组装假 store（与真实模块同形，带 H3-E 方法）。 */
function fakeStore(opts) {
  const o = opts || {};
  const calls = { evict: 0, setLimits: [], cleanupOrphans: 0, deepCleanup: 0, statFreeBytes: [] };
  const limits = { maxCacheBytes: 10737418240, maxEntries: 20 };
  const store = {
    storePath: (b) => '/fake/StellaMedia/cache/stream/' + b,
    streamRoot: () => '/fake/StellaMedia/cache/stream',
    load: () => {},
    get: () => null,
    put: (e) => e,
    list: () => [],
    touch: () => true,
    setLocked: () => true,
    remove: () => true,
    evict: () => { calls.evict += 1; return []; },
    setLimits: (l) => {
      calls.setLimits.push(l);
      if (typeof (l && l.maxCacheBytes) === 'number') limits.maxCacheBytes = l.maxCacheBytes;
      if (Number.isInteger(l && l.maxEntries)) limits.maxEntries = l.maxEntries;
      return { maxCacheBytes: limits.maxCacheBytes, maxEntries: limits.maxEntries };
    },
    cleanupOrphans: () => { calls.cleanupOrphans += 1; return { scanned: 1, removed: o.orphanRemoved || [], failed: [] }; },
    deepCleanup: () => { calls.deepCleanup += 1; return o.deepRemoved || []; },
    statFreeBytes: (dir) => { calls.statFreeBytes.push(dir); return o.freeBytes === undefined ? 1024 * 1024 * 1024 : o.freeBytes; },
    stats: () => ({
      count: 0, residualCount: 0, totalBytes: 0,
      maxCacheBytes: limits.maxCacheBytes, maxEntries: limits.maxEntries,
    }),
  };
  return { store, calls, limits };
}

function loadIpc(cfg, storeBox) {
  const env = trustEnv();
  const handlers = {};
  const kernelBox = { calls: [], state: { running: false, available: true }, client: null };
  const mpvStub = {
    setConfig: () => {}, setEventBroadcast: () => {},
    createPlayer: () => Promise.resolve({}), destroyPlayer: () => Promise.resolve(true),
    command: () => Promise.resolve({}), getProperty: () => Promise.resolve(0),
    setProperty: () => Promise.resolve({}), seek: () => Promise.resolve({}),
    stopAndClean: () => Promise.resolve({}), resolveMpvAssets: () => ({}), listPlayers: () => [],
    createOverlay: () => Promise.resolve({ ok: true, data: {} }),
    destroyOverlay: () => Promise.resolve(true), setOverlayRect: () => true,
  };
  const dlStub = {
    setConfig: () => {}, start: () => Promise.resolve(), addTorrent: () => Promise.resolve({}),
    listTorrents: () => Promise.resolve([]), getTorrentFiles: () => Promise.resolve([]),
    deleteTorrent: () => Promise.resolve(true), getProgress: () => Promise.resolve({}),
  };
  const cfgBox = { current: cfg };
  const stubs = {
    electron: { ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } } },
    path: require('path'),
    './mpv-controller': mpvStub,
    './download-manager': dlStub,
    './ffprobe': { setConfig: () => {}, probe: () => Promise.resolve({}) },
    './video-config': {
      get: () => cfgBox.current,
      applyStreamKernelOverrides: (p) => {
        const n = settingsStore.normalizeOverrides(p || {});
        Object.assign(cfgBox.current.streamKernel || {}, n);
        if (cfgBox.current.streamKernel.mode !== 'gray' && cfgBox.current.streamKernel.mode !== 'on') {
          cfgBox.current.streamKernel.mode = 'off';
        }
      },
    },
    './protocol-adapters': { emby: {}, alist: {}, aliyun: {}, webdav: {} },
    './stream-kernel/btih': realBtih,
    './stream-kernel/route': require('../desktop/stream-kernel/route'),
    './stream-kernel/preload-plan': require('../desktop/stream-kernel/preload-plan'),
    './stream-kernel/settings-store': settingsStore,
    './stream-kernel/stream-store': {
      createStreamStore: (opts) => { storeBox.opts = opts; return storeBox.store; },
    },
    './stream-kernel': {
      createTorrserverKernel: (args) => {
        kernelBox.calls.push(args);
        kernelBox.args = args;
        return {
          __fakeKernel: true,
          state: kernelBox.state,
          client: kernelBox.client,
          start: () => { kernelBox.state.running = true; return Promise.resolve(true); },
          stop: () => { kernelBox.state.running = false; return Promise.resolve(true); },
        };
      },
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
  sandbox.module.exports.initIpc({ isTrustedSender: env.checker, userDataPath: mkTmp('ipc-userdata') });
  return { mod: sandbox.module.exports, handlers, env, cfgBox, kernelBox };
}

function baseCfg(extraSk) {
  return Object.assign({
    mediaLibrary: { rootDir: '/fake/StellaMedia', cacheDir: '/fake/StellaMedia/cache', maxCacheSize: 10737418240 },
    streamKernel: Object.assign({ mode: 'on', defaultKernel: 'torrserver', dataDir: '/fake/sk', maxCacheBytes: 10737418240 }, extraSk || {}),
  });
}

test('H3-E ipc：开启落盘——内核收到 useDisk=true + TorrentsSavePath=<cache>/stream（双写）', async () => {
  const box = fakeStore();
  const { mod, handlers, env, kernelBox } = loadIpc(baseCfg({ diskCacheEnabled: true }), box);
  await handlers['stellaflix-video:stream-route'](env.trusted(), { magnet: MAGNET });
  assert.strictEqual(kernelBox.args.useDisk, true, '开启后必须双写 UseDisk=true');
  assert.ok(/[\\/]stream$/.test(kernelBox.args.torrentsSavePath),
    'TorrentsSavePath 应指向 <cacheDir>/stream，实际=' + kernelBox.args.torrentsSavePath);
  assert.ok(kernelBox.args.torrentsSavePath.indexOf('cache') >= 0);
  assert.strictEqual(box.opts.maxEntries, 20);
  // 有效字节上限 = min(配额 8GiB, 本仓 10GiB) = 8GiB
  assert.strictEqual(box.opts.maxCacheBytes, 8 * 1024 * 1024 * 1024);
});

test('H3-E ipc：默认（旧设置无该键）＝落盘开启——内核收到 useDisk=true + <cache>/stream', async () => {
  const box = fakeStore();
  const { handlers, env, kernelBox } = loadIpc(baseCfg(), box);
  await handlers['stellaflix-video:stream-route'](env.trusted(), { magnet: MAGNET });
  assert.strictEqual(kernelBox.args.useDisk, true, '缺省键按 A 彻底版默认开');
  assert.ok(/[\\/]stream$/.test(kernelBox.args.torrentsSavePath));
});

test('H3-E ipc：显式关闭——内核收到 useDisk=false / 空保存路径', async () => {
  const box = fakeStore();
  const { handlers, env, kernelBox } = loadIpc(baseCfg({ diskCacheEnabled: false }), box);
  await handlers['stellaflix-video:stream-route'](env.trusted(), { magnet: MAGNET });
  assert.strictEqual(kernelBox.args.useDisk, false);
  assert.strictEqual(kernelBox.args.torrentsSavePath, '');
});

test('H3-E ipc：config-set 落盘设置即时生效——store.setLimits + 运行中引擎双写下发', async () => {
  const box = fakeStore();
  const { mod, handlers, env, kernelBox } = loadIpc(baseCfg({ diskCacheEnabled: true }), box);
  const settingsSets = [];
  kernelBox.state.running = true;
  kernelBox.client = {
    settingsGet: () => Promise.resolve({ ok: true, data: { CacheSize: 1 } }),
    settingsSet: (sets) => { settingsSets.push(sets); return Promise.resolve({ ok: true, data: {} }); },
  };
  const r = await handlers['stellaflix-video:stream-config-set'](env.trusted(), {
    diskCacheEnabled: true,
    diskCacheQuotaBytes: 2 * 1024 * 1024 * 1024,
    maxEntries: 5,
    diskFreeMinBytes: 256 * 1024 * 1024,
  });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.ok(box.calls.setLimits.length >= 1, 'store.setLimits 应被调用');
  const last = box.calls.setLimits[box.calls.setLimits.length - 1];
  assert.strictEqual(last.maxCacheBytes, 2 * 1024 * 1024 * 1024);
  assert.strictEqual(last.maxEntries, 5);
  assert.strictEqual(settingsSets.length, 1, '运行中引擎应被下发一次');
  assert.strictEqual(settingsSets[0].UseDisk, true);
  assert.ok(/[\\/]stream$/.test(settingsSets[0].TorrentsSavePath));
  // 回显
  const g = await handlers['stellaflix-video:stream-config-get'](env.trusted(), {});
  assert.strictEqual(g.data.diskCacheEnabled, true);
  assert.strictEqual(g.data.diskCacheQuotaBytes, 2 * 1024 * 1024 * 1024);
  assert.strictEqual(g.data.maxEntries, 5);
  assert.strictEqual(g.data.diskFreeMinBytes, 256 * 1024 * 1024);
});

test('H3-E ipc：status 磁盘水位兜底——低可用注入触发深清 + 孤儿清理，节流生效', async () => {
  const box = fakeStore({ freeBytes: 1024, deepRemoved: [A], orphanRemoved: [B] });
  const { mod, handlers, env } = loadIpc(baseCfg({ diskFreeMinBytes: 512 * 1024 * 1024 }), box);
  const r1 = await handlers['stellaflix-video:stream-status'](env.trusted(), {});
  assert.strictEqual(r1.ok, true);
  assert.strictEqual(r1.data.diskPressure.pressure, true, '低于阈值应触发兜底');
  assert.strictEqual(box.calls.deepCleanup, 1);
  assert.strictEqual(box.calls.cleanupOrphans, 1);
  assert.strictEqual(r1.data.diskCache.freeBytes, 1024);

  const r2 = await handlers['stellaflix-video:stream-status'](env.trusted(), {});
  assert.strictEqual(box.calls.deepCleanup, 1, '5min 节流内不得重复深清');
  assert.strictEqual(r2.data.diskPressure, null, '节流跳过返回 null');
});

test('H3-E ipc：手动「立即清理」通道——深清 + 孤儿，回执含统计', async () => {
  const box = fakeStore({ deepRemoved: [A], orphanRemoved: [B] });
  const { handlers, env } = loadIpc(baseCfg(), box);
  const r = await handlers['stellaflix-video:stream-cleanup'](env.trusted(), {});
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.deepStrictEqual(r.data.removed, [A]);
  assert.deepStrictEqual(r.data.orphans.removed, [B]);
  assert.ok(r.data.stats && typeof r.data.stats.count === 'number');
  assert.strictEqual(box.calls.deepCleanup >= 1, true);
});

test('H3-E ipc：add 进入即做限额/孤儿维护（内核未运行时清孤儿）', async () => {
  const box = fakeStore({ orphanRemoved: [C] });
  const { mod, handlers, env, kernelBox } = loadIpc(baseCfg(), box);
  // 假内核：未运行；add 流程需要的客户端能力
  const started = [];
  kernelBox.client = {
    addMagnet: () => Promise.resolve({ ok: true, data: 'task-1' }),
    info: () => Promise.resolve({ ok: true, data: { name: '演示', files: [{ name: 'a.mkv', size: 1000, included: true }] } }),
    stats: () => Promise.resolve({ ok: true, data: { progressBytes: 0 } }),
    list: () => Promise.resolve({ ok: true, data: [] }),
    remove: () => Promise.resolve({ ok: true, data: {} }),
    redactedStreamUrl: () => 'http://127.0.0.1:9/t/1/1',
  };
  kernelBox.state.running = true; // add 内会 start 内核；这里用 running 模拟已启动的假内核
  const r = await handlers['stellaflix-video:stream-add'](env.trusted(), { magnet: MAGNET });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.ok(box.calls.evict >= 1, 'add 应触发限额维护');
  assert.strictEqual(box.calls.cleanupOrphans, 0, '内核运行中不得清孤儿（避免与写分片竞争）');
});

// ===========================================================================
//  C2. 评审返修契约：min(落盘配额, 本仓上限) 不变式与回显一致性
// ===========================================================================

const GIB = 1024 * 1024 * 1024;

test('H3-E ipc：评审返修——quota>本仓上限时初始装配上限取 min（不被配额抬高）', async () => {
  const box = fakeStore();
  const { mod, handlers, env } = loadIpc(
    baseCfg({ diskCacheEnabled: true, diskCacheQuotaBytes: 12 * GIB }), box);
  await handlers['stellaflix-video:stream-route'](env.trusted(), { magnet: MAGNET });
  assert.strictEqual(box.opts.maxCacheBytes, 10 * GIB,
    'store 实际上限应为 min(12GiB, 10GiB)=10GiB，实际=' + box.opts.maxCacheBytes);
  const rt = mod._getStreamRtForTest();
  assert.strictEqual(rt.maxCacheBytes, 10 * GIB, 'rt 回显须与 store 一致');
  assert.strictEqual(rt.cacheCapBytes, 10 * GIB, '原始本仓上限旋钮须单独留存');
});

test('H3-E ipc：评审返修——关闭态上限沿用本仓上限，开关切换全程 rt/store/回显一致', async () => {
  const box = fakeStore();
  const { mod, handlers, env } = loadIpc(
    baseCfg({ diskCacheEnabled: true, diskCacheQuotaBytes: 12 * GIB }), box);
  await handlers['stellaflix-video:stream-route'](env.trusted(), { magnet: MAGNET });
  const rt = mod._getStreamRtForTest();
  assert.strictEqual(rt.maxCacheBytes, 10 * GIB, '开启态＝min(12,10)');

  // 切到「落盘关」：不得把上限抬到 12GiB 配额，应回到本仓上限 10GiB
  const off = await handlers['stellaflix-video:stream-config-set'](env.trusted(), {
    diskCacheEnabled: false,
  });
  assert.strictEqual(off.ok, true, JSON.stringify(off));
  assert.strictEqual(box.limits.maxCacheBytes, 10 * GIB, '关闭态上限＝本仓上限');
  assert.strictEqual(rt.maxCacheBytes, 10 * GIB, 'rt 与 store 不分叉');
  let g = await handlers['stellaflix-video:stream-config-get'](env.trusted(), {});
  assert.strictEqual(g.data.maxCacheBytes, 10 * GIB, 'config-get 回显一致');

  // 再开启：恢复 min(12GiB, 10GiB)=10GiB
  const on = await handlers['stellaflix-video:stream-config-set'](env.trusted(), {
    diskCacheEnabled: true,
  });
  assert.strictEqual(on.ok, true, JSON.stringify(on));
  assert.strictEqual(box.limits.maxCacheBytes, 10 * GIB);
  assert.strictEqual(rt.store.stats().maxCacheBytes, 10 * GIB, 'stats 同源');
  g = await handlers['stellaflix-video:stream-config-get'](env.trusted(), {});
  assert.strictEqual(g.data.maxCacheBytes, 10 * GIB);

  // 抬高本仓上限到 20GiB（quota 仍 12GiB）→ 上限 12GiB；再抬配额到 25GiB 仍被 cap 收口为 20GiB
  await handlers['stellaflix-video:stream-config-set'](env.trusted(), { maxCacheBytes: 20 * GIB });
  assert.strictEqual(rt.maxCacheBytes, 12 * GIB, '上限随本仓旋钮抬高到配额值');
  await handlers['stellaflix-video:stream-config-set'](env.trusted(), {
    diskCacheQuotaBytes: 25 * GIB,
  });
  assert.strictEqual(rt.maxCacheBytes, 20 * GIB, '配额超过 cap 时仍被 cap 收口');
  assert.strictEqual(rt.store.stats().maxCacheBytes, 20 * GIB, 'store 与 rt 一致');
  g = await handlers['stellaflix-video:stream-config-get'](env.trusted(), {});
  assert.strictEqual(g.data.maxCacheBytes, 20 * GIB, '最终回显一致');
});

// ===========================================================================
//  D. 静态对齐（preload 通道/方法 + 面板 UI）
// ===========================================================================

test('H3-E 静态：preload 暴露 cleanup 通道/方法，主进程同名通道', () => {
  assert.ok(PRELOAD_SRC.indexOf("streamCleanup: 'stellaflix-video:stream-cleanup'") >= 0);
  assert.ok(/cleanup:\s*\(\)\s*=>\s*ipcRenderer\.invoke\(CHANNELS\.streamCleanup\)/.test(PRELOAD_SRC));
  assert.ok(IPC_SRC.indexOf("cleanup: 'stellaflix-video:stream-cleanup'") >= 0);
  const PANEL_SRC = fs.readFileSync(path.join(ROOT, 'public', 'video', 'stream-kernel-settings.js'), 'utf8');
  assert.ok(PANEL_SRC.indexOf("data-role', 'stream-diskcache'") >= 0, '面板应有落盘开关');
  assert.ok(PANEL_SRC.indexOf("data-role', 'stream-disk-quota'") >= 0, '面板应有配额输入');
  assert.ok(PANEL_SRC.indexOf("data-role', 'stream-max-entries'") >= 0, '面板应有条目上限输入');
  assert.ok(PANEL_SRC.indexOf("data-role', 'stream-disk-free-min'") >= 0, '面板应有磁盘余量输入');
  assert.ok(PANEL_SRC.indexOf("data-role', 'stream-clean-now'") >= 0, '面板应有立即清理按钮');
});

// ===========================================================================
//  E. 评审返修：面板行为契约（保存往返 / 立即清理 / 类名与下限回归钉桩）
// ===========================================================================

const { loadPlayer, fire } = require('./helpers/huilian-harness');
const PANEL_UI_SRC = fs.readFileSync(path.join(ROOT, 'public', 'video', 'stream-kernel-settings.js'), 'utf8');
const U_MIB = 1024 * 1024;
const flushUi = () => new Promise((r) => setImmediate(r));

function memStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  };
}

function panelEnv(data) {
  const calls = { getConfig: 0, setConfig: [], cleanup: 0, status: 0 };
  const t = loadPlayer({ bridge: {}, modules: 'none' });
  t.sandbox.localStorage = memStorage();
  // 面板 toast 的 2.6s 定时器无需真实等待
  t.sandbox.setTimeout = () => 0;
  t.sandbox.clearTimeout = () => {};
  t.sandbox.stellaflixVideo.stream = {
    getConfig: () => {
      calls.getConfig += 1;
      return Promise.resolve({ ok: true, data: Object.assign({}, data) });
    },
    setConfig: (p) => {
      calls.setConfig.push(p);
      return Promise.resolve({ ok: true, data: { overrides: p, mode: p.mode } });
    },
    cleanup: () => {
      calls.cleanup += 1;
      return Promise.resolve({
        ok: true,
        data: { removed: ['a', 'b'], orphans: { removed: ['c'] }, stats: { count: 0 } },
      });
    },
    status: () => {
      calls.status += 1;
      return Promise.resolve({
        ok: true,
        data: {
          available: true, running: false,
          store: { count: 1, totalBytes: U_MIB, maxCacheBytes: 8 * GIB },
          diskCache: {
            enabled: data.diskCacheEnabled !== false, quotaBytes: 8 * GIB,
            maxEntries: 20, freeMinBytes: 512 * U_MIB, freeBytes: 15 * GIB,
          },
        },
      });
    },
  };
  vm.runInContext(PANEL_UI_SRC, t.sandbox, { filename: 'stream-kernel-settings.js' });
  return { t, calls, update: (patch) => Object.assign(data, patch || {}) };
}

test('H3-E ui：新增存储控件独立类名——旧 .sfv-tmdb-settings-input=8 钉桩不被并回', () => {
  const env = panelEnv({
    diskCacheEnabled: true, diskCacheQuotaBytes: 8 * GIB,
    maxEntries: 20, diskFreeMinBytes: 512 * U_MIB, maxCacheBytes: 10 * GIB,
  });
  env.t.sandbox.StellaflixVideo.streamKernelSettings.open();
  const modal = env.t.doc.getElementById('sfv-stream-settings-modal');
  assert.ok(modal, '面板应挂载');
  assert.strictEqual(modal.querySelectorAll('.sfv-tmdb-settings-input').length, 8,
    '旧契约：内核/模式/可执行文件/端口/两级缓存/上传/监听共 8 项');
  assert.strictEqual(modal.querySelectorAll('.sfv-tmdb-settings-input-h3e').length, 4,
    '新增落盘开关/配额/条目/余量应为独立类名 4 项');
  const quotaInput = modal.querySelector('[data-role="stream-disk-quota"]');
  assert.strictEqual(quotaInput.min || quotaInput.getAttribute('min'), '1',
    '配额 UI 下限须为 ≥1，与白名单 >0 对齐');
});

test('H3-E ui：存储控件保存往返——输入→保存→重读回显一致', async () => {
  const env = panelEnv({
    mode: 'on', defaultKernel: 'torrserver', executable: '', dataDir: 'D:/x',
    maxCacheBytes: 10 * GIB, port: 0, cacheSizeBytes: 64 * U_MIB,
    disableUpload: true, listenIp: '127.0.0.1',
    diskCacheEnabled: true, diskCacheQuotaBytes: 6 * GIB,
    maxEntries: 7, diskFreeMinBytes: 300 * U_MIB,
  });
  env.t.sandbox.StellaflixVideo.streamKernelSettings.open();
  await flushUi();
  let modal = env.t.doc.getElementById('sfv-stream-settings-modal');
  assert.strictEqual(modal.querySelector('[data-role="stream-disk-quota"]').value, '6', 'getConfig 回填配额');
  assert.strictEqual(modal.querySelector('[data-role="stream-max-entries"]').value, '7');
  assert.strictEqual(modal.querySelector('[data-role="stream-disk-free-min"]').value, '300');

  modal.querySelector('[data-role="stream-diskcache"]').checked = false;
  modal.querySelector('[data-role="stream-disk-quota"]').value = '9';
  modal.querySelector('[data-role="stream-max-entries"]').value = '8';
  modal.querySelector('[data-role="stream-disk-free-min"]').value = '350';
  fire(modal.querySelectorAll('.sfv-tmdb-settings-btn')[0], 'click');
  await flushUi();
  await flushUi();
  assert.strictEqual(env.calls.setConfig.length, 1, '保存应提交一次');
  const saved = env.calls.setConfig[0];
  assert.strictEqual(saved.diskCacheEnabled, false);
  assert.strictEqual(saved.diskCacheQuotaBytes, 9 * GIB);
  assert.strictEqual(saved.maxEntries, 8);
  assert.strictEqual(saved.diskFreeMinBytes, 350 * U_MIB);

  // 重开面板并以主进程真值回填（模拟「保存→重新拉取」）
  fire(modal.querySelectorAll('.sfv-tmdb-settings-btn')[3], 'click');
  env.update(saved);
  env.t.sandbox.StellaflixVideo.streamKernelSettings.open();
  await flushUi();
  modal = env.t.doc.getElementById('sfv-stream-settings-modal');
  assert.strictEqual(modal.querySelector('[data-role="stream-diskcache"]').checked, false, '回显落盘关');
  assert.strictEqual(modal.querySelector('[data-role="stream-disk-quota"]').value, '9', '回显配额');
  assert.strictEqual(modal.querySelector('[data-role="stream-max-entries"]').value, '8', '回显条目');
  assert.strictEqual(modal.querySelector('[data-role="stream-disk-free-min"]').value, '350', '回显余量');
});

test('H3-E ui：「立即清理」按钮触发 cleanup 并回报统计', async () => {
  const env = panelEnv({
    diskCacheEnabled: true, diskCacheQuotaBytes: 8 * GIB,
    maxEntries: 20, diskFreeMinBytes: 512 * U_MIB, maxCacheBytes: 10 * GIB,
  });
  env.t.sandbox.StellaflixVideo.streamKernelSettings.open();
  await flushUi();
  const modal = env.t.doc.getElementById('sfv-stream-settings-modal');
  fire(modal.querySelectorAll('.sfv-tmdb-settings-btn')[2], 'click');
  await flushUi();
  await flushUi();
  assert.strictEqual(env.calls.cleanup, 1, '按钮应调用一次 stream.cleanup');
  const toasts = env.t.doc.querySelectorAll('.sfv-toast');
  assert.ok(toasts.length >= 1, '应有 toast 回报');
  assert.ok(String(toasts[toasts.length - 1].textContent).indexOf('2') >= 0
    && String(toasts[toasts.length - 1].textContent).indexOf('1') >= 0,
    '回报应含任务/孤儿数量，实际=' + toasts[toasts.length - 1].textContent);
});

test('H3-E ui：配额填 0 被可见拦截（不再静默丢弃）', async () => {
  const env = panelEnv({
    diskCacheEnabled: true, diskCacheQuotaBytes: 8 * GIB,
    maxEntries: 20, diskFreeMinBytes: 512 * U_MIB, maxCacheBytes: 10 * GIB,
  });
  env.t.sandbox.StellaflixVideo.streamKernelSettings.open();
  await flushUi();
  const modal = env.t.doc.getElementById('sfv-stream-settings-modal');
  modal.querySelector('[data-role="stream-disk-quota"]').value = '0';
  fire(modal.querySelectorAll('.sfv-tmdb-settings-btn')[0], 'click');
  await flushUi();
  assert.strictEqual(env.calls.setConfig.length, 0, '非法配额不得提交保存');
  const err = modal.querySelector('.sfv-tmdb-settings-err');
  assert.ok(err && String(err.textContent).indexOf('≥1') >= 0, '应给出可见错误提示');
});
