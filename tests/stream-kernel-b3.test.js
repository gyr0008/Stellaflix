'use strict';

/**
 * B3：流式内核灰度与设置 / 失败回落 / 诊断 / 不做种 契约测。
 * ----------------------------------------------------------------------------
 * 覆盖（计划 Batch B3）：
 *   - route 纯函数：mode=off/gray/on × v2 × 多文件（gray）的判定与原因码；
 *   - settings-store：白名单归一、原子读写、损坏文件回空；
 *   - video-config：init 真实产出 streamKernel 段（修复 getStreamRuntime 死路径），
 *     且合并 <appData>/stream-kernel-settings.json 覆盖层；
 *   - ipc-video：config-get/config-set/route/status 通道、mode 门禁、gray 多文件
 *     复判、sizeBytes 排除 excluded、list 实时进度/完成态对账、删除幂等；
 *   - 渲染层：汇联页路由分叉与自动回落、设置弹窗读写、播控条「转完整下载」与
 *     播毕边看边删（C3：remove(btih,true)）。
 *
 * 手法：主进程侧 vm 载入 ipc-video 源码 + stub；渲染层复用 huilian-harness。
 * 运行：node --test tests/stream-kernel-b3.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const IPC_SRC = fs.readFileSync(path.join(ROOT, 'desktop', 'ipc-video.js'), 'utf8');
const SETTINGS_SRC = fs.readFileSync(path.join(ROOT, 'public', 'video', 'stream-kernel-settings.js'), 'utf8');
const realBtih = require('../desktop/stream-kernel/btih');
const route = require('../desktop/stream-kernel/route');
const settingsStore = require('../desktop/stream-kernel/settings-store');
const { createStreamStore } = require('../desktop/stream-kernel/stream-store');
const videoConfig = require('../desktop/video-config');

const MAGNET = 'magnet:?xt=urn:btih:43519d14444904f6015e1a0d92018068fb0a49fa&tr=https%3A%2F%2Fa%2Fannounce';
const V2_MAGNET = 'magnet:?xt=urn:btmh:12200000000000000000000000000000000000000000&tr=https%3A%2F%2Fa%2Fannounce';
const BTIH = '43519d14444904f6015e1a0d92018068fb0a49fa';

const norm = (v) => JSON.parse(JSON.stringify(v));

// ===========================================================================
//  一、route 纯函数
// ===========================================================================

test('P1-route：mode 归一——缺省/未传按新默认 on，显式非法值保守回退 off', () => {
  assert.equal(route.normalizeMode(undefined), 'on');
  assert.equal(route.normalizeMode(null), 'on');
  assert.equal(route.normalizeMode(''), 'on');
  assert.equal(route.normalizeMode('bogus'), 'off');
  assert.equal(route.normalizeMode('OFF'), 'off');
  assert.equal(route.normalizeMode('gray'), 'gray');
  assert.equal(route.normalizeMode('on'), 'on');
});

test('P1-route：三态 × v2 × 文件数兜底矩阵（多文件仅 gray 拦；on 单/多文件均 kernel）', () => {
  const cases = [
    // [mode, magnet, fileCount, decision, reason]
    ['off', MAGNET, undefined, 'qbt', 'MODE_OFF'],
    ['off', MAGNET, 1, 'qbt', 'MODE_OFF'],
    ['off', MAGNET, 2, 'qbt', 'MODE_OFF'],
    ['off', V2_MAGNET, 1, 'qbt', 'MODE_OFF'],
    ['gray', MAGNET, 1, 'kernel', 'OK'],
    ['gray', MAGNET, 2, 'qbt', 'GRAY_MULTI_FILE'],
    ['gray', MAGNET, 9, 'qbt', 'GRAY_MULTI_FILE'],
    // fileCount 未知（提交阶段）gray 先放行，由 add 拿到 metadata 后复判
    ['gray', MAGNET, undefined, 'kernel', 'OK'],
    ['gray', V2_MAGNET, 1, 'qbt', 'V2_UNSUPPORTED'],
    ['gray', V2_MAGNET, undefined, 'qbt', 'V2_UNSUPPORTED'],
    ['on', MAGNET, 1, 'kernel', 'OK'],
    ['on', MAGNET, 2, 'kernel', 'OK'],
    ['on', MAGNET, 9, 'kernel', 'OK'],
    ['on', MAGNET, undefined, 'kernel', 'OK'],
    ['on', V2_MAGNET, 1, 'qbt', 'V2_UNSUPPORTED'],
    ['on', V2_MAGNET, undefined, 'qbt', 'V2_UNSUPPORTED'],
    [undefined, MAGNET, 2, 'kernel', 'OK'],   // 缺省=新默认 on
    ['bogus', MAGNET, 1, 'qbt', 'MODE_OFF'],  // 显式非法保守回退 off
  ];
  for (const c of cases) {
    const input = { magnet: c[1], mode: c[0] };
    if (c[2] !== undefined) input.fileCount = c[2];
    assert.deepEqual(
      norm(route.resolveStreamRoute(input)),
      {
        mode: route.normalizeMode(c[0]),
        defaultKernel: 'torrserver',
        kernel: c[3] === 'kernel' ? 'torrserver' : null,
        decision: c[3],
        reason: c[4],
      },
      '用例 ' + JSON.stringify([c[0], c[2]])
    );
  }
});

test('B3-route：可回落错误码集合与 isFallbackError', () => {
  for (const c of ['STREAM_METADATA_TIMEOUT', 'STREAM_STALLED', 'STREAM_NOT_AVAILABLE',
    'STREAM_UNSUPPORTED_V2', 'STREAM_NOT_FRIENDLY', 'STREAM_DISABLED']) {
    assert.equal(route.isFallbackError(c), true, c);
  }
  assert.equal(route.isFallbackError('STREAM_TASK_NOT_FOUND'), false);
  assert.equal(route.isFallbackError(undefined), false);
});

// ===========================================================================
//  二、settings-store
// ===========================================================================

test('B3-settings：normalize 只收白名单键与合法值（mode 枚举/正数上限）', () => {
  const out = settingsStore.normalizeOverrides({
    mode: 'on', executable: ' C:\\x\\TorrServer.exe ', dataDir: 'D:\\data',
    metadataTimeoutMs: 'abc', stallTimeoutMs: -5, maxCacheBytes: 1024,
    evil: 'nope',
  });
  assert.equal(out.mode, 'on');
  assert.equal(out.executable, ' C:\\x\\TorrServer.exe ');
  assert.equal(out.dataDir, 'D:\\data');
  assert.equal(out.maxCacheBytes, 1024);
  assert.equal('metadataTimeoutMs' in out, false, '非正数丢弃');
  assert.equal('stallTimeoutMs' in out, false, '负数丢弃');
  assert.equal('evil' in out, false, '未知键丢弃');
  assert.equal(settingsStore.normalizeOverrides({ mode: 'yolo' }).mode, undefined);
});

test('B3-settings：写读往返 + 原子性（无 .tmp 残留）+ 损坏文件回空', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfv-sk-'));
  try {
    const file = path.join(dir, settingsStore.SETTINGS_FILE_NAME);
    const written = settingsStore.writeOverrides(file, { mode: 'gray', maxCacheBytes: 2048 });
    assert.equal(written.mode, 'gray');
    assert.deepEqual(settingsStore.readOverrides(file), { mode: 'gray', maxCacheBytes: 2048 });
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.indexOf('.tmp-') >= 0), [], '不得留临时文件');
    fs.writeFileSync(file, '{ not json');
    assert.deepEqual(settingsStore.readOverrides(file), {}, '损坏文件按无覆盖处理');
    assert.deepEqual(settingsStore.readOverrides(null), {});
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('B3-settings：数值键前置类型校验（true/false/字符串不得隐式强转）', () => {
  const out = settingsStore.normalizeOverrides({ maxCacheBytes: true, metadataTimeoutMs: false, stallTimeoutMs: '60000' });
  assert.equal('maxCacheBytes' in out, false);
  assert.equal('metadataTimeoutMs' in out, false);
  assert.equal('stallTimeoutMs' in out, false);
});

test('B2-review：writeOverrides 读-合并-写，部分 patch 不清空既有键', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfv-sk-merge-'));
  try {
    const file = path.join(dir, settingsStore.SETTINGS_FILE_NAME);
    settingsStore.writeOverrides(file, {
      mode: 'gray', metadataTimeoutMs: 1234, stallTimeoutMs: 5678, dataDir: 'D:\\data',
    });
    // 面板只提交自己管理的字段（如 disableUpload），其余既有键必须保留
    settingsStore.writeOverrides(file, { disableUpload: false });
    const ov = settingsStore.readOverrides(file);
    assert.equal(ov.disableUpload, false, '新键写入');
    assert.equal(ov.mode, 'gray', '未携带键保持');
    assert.equal(ov.metadataTimeoutMs, 1234, 'metadataTimeoutMs 不被清空');
    assert.equal(ov.stallTimeoutMs, 5678, 'stallTimeoutMs 不被清空');
    assert.equal(ov.dataDir, 'D:\\data', 'dataDir 不被清空');
    // 非法 patch 只丢弃自身，不误删既有键
    settingsStore.writeOverrides(file, { mode: 'bogus' });
    assert.equal(settingsStore.readOverrides(file).mode, 'gray', '非法值不改也不清既有键');
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.indexOf('.tmp-') >= 0), [], '不得留临时文件');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('B3-store：建库后下调 setMaxCacheBytes 立即淘汰到新上限（P2-1 回归）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfv-ev-'));
  try {
    const cacheDir = path.join(dir, 'cache');
    const mkTask = (b, size) => {
      const d = path.join(cacheDir, 'stream', b);
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, 'f.bin'), Buffer.alloc(size));
    };
    mkTask('a'.repeat(40), 1000);
    mkTask('b'.repeat(40), 1000);
    const st = createStreamStore({
      cacheDir,
      indexPath: path.join(dir, 'idx.json'),
      maxCacheBytes: 10 * 1024,
    });
    st.put({ btih: 'a'.repeat(40), magnet: '', name: 'a', taskId: 't1' });
    st.put({ btih: 'b'.repeat(40), magnet: '', name: 'b', taskId: 't2' });
    assert.equal(st.stats().count, 2, '高上限下两任务都在库');
    assert.equal(st.stats().maxCacheBytes, 10 * 1024);

    // 运行期降档：必须立即触发淘汰，而不是等重启
    assert.equal(st.setMaxCacheBytes(1500), 1500);
    assert.ok(st.stats().totalBytes <= 1500, '降档后磁盘总量须 ≤ 新上限');
    assert.equal(st.stats().count, 1, '应淘汰一个任务');
    assert.equal(st.stats().maxCacheBytes, 1500, 'stats 与判定同源');

    // 非法值（布尔/负数/字符串）不改上限
    assert.equal(st.setMaxCacheBytes(true), 1500);
    assert.equal(st.setMaxCacheBytes(-1), 1500);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ===========================================================================
//  三、video-config：streamKernel 段真实产出 + 覆盖层合并
// ===========================================================================

test('B3-config：init 产出 streamKernel 默认段（P1 起缺省 mode=on），并合并 userData 覆盖层', () => {
  const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'sfv-vc-'));
  try {
    const appPaths = { appData, exeDir: path.join(appData, 'exe') };
    videoConfig.init(appPaths);
    const sk = videoConfig.get().streamKernel;
    assert.ok(sk, 'streamKernel 段必须存在（修复 getStreamRuntime 死路径）');
  assert.equal(sk.mode, 'on', '缺省 on（P1/D1）');
  assert.equal(sk.defaultKernel, 'torrserver', '六期 B2：缺省内核切到 torrserver');
    assert.equal(sk.metadataTimeoutMs, 60000);
    assert.equal(sk.stallTimeoutMs, 90000);
    assert.equal(sk.maxCacheBytes, 10737418240);
    assert.ok(/StellaMedia[\\/]stream-kernel$/.test(sk.dataDir), 'dataDir 收敛到 appData：' + sk.dataDir);

    // 落一份用户覆盖层后重新加载模块再 init：覆盖显式键，其余保持默认
    settingsStore.writeOverrides(path.join(appData, settingsStore.SETTINGS_FILE_NAME),
      { mode: 'on', maxCacheBytes: 4096 });
    delete require.cache[require.resolve('../desktop/video-config')];
    const fresh = require('../desktop/video-config');
    fresh.init(appPaths);
    const sk2 = fresh.get().streamKernel;
    assert.equal(sk2.mode, 'on');
    assert.equal(sk2.maxCacheBytes, 4096);
    assert.equal(sk2.stallTimeoutMs, 90000, '未覆盖键保持默认');

    // 运行期覆盖（设置页保存路径）
    fresh.applyStreamKernelOverrides({ mode: 'gray' });
    assert.equal(fresh.get().streamKernel.mode, 'gray');
    // 非法 mode 被白名单归一丢弃（保持原值，不写脏值）
    fresh.applyStreamKernelOverrides({ mode: 'hacked' });
    assert.equal(fresh.get().streamKernel.mode, 'gray', '非法 mode 不改值');
  } finally {
    fs.rmSync(appData, { recursive: true, force: true });
  }
});

// ===========================================================================
//  四、ipc-video：通道 / 路由 / 设置 / 诊断 / 删除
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
  // B2 review P2-1：记录内核构造器选择，供 getStreamRuntime 选型矩阵断言。
  const kernelCalls = [];
  const fakeStoreForRuntime = {
    load: () => {}, storePath: (b) => '/fake/StellaMedia/cache/stream/' + b,
    get: () => null, put: (e) => e, list: () => [], touch: () => true,
    setLocked: () => true, remove: () => true,
    setMaxCacheBytes: () => {}, stats: () => ({ count: 0, totalBytes: 0, maxCacheBytes: 0 }),
  };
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
    './stream-kernel/route': route,
    './stream-kernel/settings-store': settingsStore,
    './stream-kernel/stream-store': { createStreamStore: () => fakeStoreForRuntime },
    './stream-kernel': {
      createTorrserverKernel: (c) => { kernelCalls.push(['torrserver', c]); return { __fakeKernel: 'torrserver', state: { running: false, available: true }, client: null }; },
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
  return { mod: sandbox.module.exports, handlers, env, cfgBox, kernelCalls };
}

function fakeRuntime(overrides) {
  const entries = new Map();
  const calls = { addMagnet: [], remove: [], stats: [] };
  const files = (overrides && overrides.files) || [
    { name: 'a.mkv', size: 1048576, included: true },
    { name: 'extra.nfo', size: 4096, included: false },
  ];
  const client = {
    addMagnet: (magnet, opts) => { calls.addMagnet.push([magnet, opts]); return Promise.resolve({ ok: true, data: 'task-1' }); },
    info: () => Promise.resolve({ ok: true, data: { name: '演示电影', files } }),
    stats: (id) => { calls.stats.push(id); return Promise.resolve({ ok: true, data: {
      progressBytes: 262144, totalBytes: 1048576, finished: false,
      dlRateMbps: 2, ulRateMbps: 0.5, peers: { live: 7 },
    } }); },
    list: () => Promise.resolve({ ok: true, data: removed.has('task-1') ? [] : [liveTask] }),
    remove: (id, opts) => {
      calls.remove.push([id, opts]);
      removed.add(String(id)); // 内核语义：remove 后 list 不再返回该任务
      return Promise.resolve({ ok: true, data: {} });
    },
    redactedStreamUrl: (id, idx) => 'http://127.0.0.1:9/torrents/' + id + '/stream/' + idx,
    authHeader: () => 'Basic dGVzdDp0ZXN0',
  };
  const removed = new Set();
  const liveTask = { id: 'task-1', infoHash: BTIH, name: '演示电影' };
  const mctx = { maxCacheBytes: 10737418240 };
  const store = {
    storePath: (b) => '/fake/StellaMedia/cache/stream/' + b,
    get: (b) => entries.get(b) || null,
    put: (e) => { entries.set(e.btih, Object.assign({}, e)); return entries.get(e.btih); },
    list: () => Array.from(entries.values()),
    touch: () => true,
    setLocked: () => true,
    remove: (b) => { entries.delete(b); return true; },
    // B3：与真实 store 同形（setMaxCacheBytes + stats 同源），供设置即时生效断言
    setMaxCacheBytes(n) { mctx.maxCacheBytes = n; return mctx.maxCacheBytes; },
    stats: () => ({ count: entries.size, totalBytes: 0, maxCacheBytes: mctx.maxCacheBytes }),
  };
  const kernel = { start: () => Promise.resolve(true), state: { running: true, available: true }, client };
  return Object.assign({
    store, kernel, client, calls, entries,
    mode: 'on', maxCacheBytes: 10737418240,
    defaultKernel: 'torrserver',
    cfg: {
      mediaLibrary: { rootDir: '/fake/StellaMedia', cacheDir: '/fake/StellaMedia/cache' },
      streamKernel: { mode: 'on', maxCacheBytes: 10737418240, defaultKernel: 'torrserver', dataDir: '/fake/sk' },
    },
    metadataTimeoutMs: 60000, stallTimeoutMs: 90000, metadataPollMs: 1, stallPollMs: 1,
  }, overrides || {});
}

function setup(overrides, cfgOverrides) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfv-b3-'));
  const cfg = Object.assign({
    mediaLibrary: { rootDir: '/fake/StellaMedia', cacheDir: '/fake/StellaMedia/cache', maxCacheSize: 10737418240 },
    streamKernel: { mode: 'on', dataDir: '/fake/sk', maxCacheBytes: 10737418240 },
  }, cfgOverrides || {});
  const { mod, handlers, env, cfgBox, kernelCalls } = loadIpc(cfg, dir);
  const rt = fakeRuntime(overrides);
  mod._setStreamRuntimeForTest(rt);
  return { mod, handlers, env, rt, cfgBox, kernelCalls, dir };
}

const CH = {
  add: 'stellaflix-video:stream-add', list: 'stellaflix-video:stream-list',
  del: 'stellaflix-video:stream-delete', url: 'stellaflix-video:stream-url',
  route: 'stellaflix-video:stream-route', cg: 'stellaflix-video:stream-config-get',
  cs: 'stellaflix-video:stream-config-set', st: 'stellaflix-video:stream-status',
};

test('B3-ipc：新增四通道均已注册且走发送方校验', async () => {
  const s = setup();
  for (const ch of [CH.route, CH.cg, CH.cs, CH.st]) {
    assert.equal(typeof s.handlers[ch], 'function', '缺少通道 ' + ch);
    const r = await s.handlers[ch](s.env.forged(), {});
    assert.deepEqual(norm(r), { ok: false, error: 'UNTRUSTED_SENDER' });
  }
});

test('B3-ipc：mode=off 时 add 拒绝（STREAM_DISABLED）且不触达内核', async () => {
  const s = setup(null, { streamKernel: { mode: 'off' } });
  s.rt.mode = 'off';
  const r = await s.handlers[CH.add](s.env.trusted(), { magnet: MAGNET });
  assert.deepEqual(norm(r), { ok: false, error: 'STREAM_DISABLED' });
  assert.equal(s.rt.calls.addMagnet.length, 0);
});

test('B3-ipc：gray 多文件任务 add 复判为 STREAM_NOT_FRIENDLY 并 forget 清理', async () => {
  const s = setup(null, { streamKernel: { mode: 'gray' } });
  s.rt.mode = 'gray';
  const r = await s.handlers[CH.add](s.env.trusted(), { magnet: MAGNET });
  assert.deepEqual(norm(r), { ok: false, error: 'STREAM_NOT_FRIENDLY' });
  assert.deepEqual(norm(s.rt.calls.remove), [['task-1', { deleteFiles: false }]]);
  assert.equal(s.rt.store.get(BTIH), null, '不得留下索引条目');
});

test('B3-ipc：sizeBytes 只计 included 文件（excluded 不进缓存体积）', async () => {
  const s = setup();
  const r = await s.handlers[CH.add](s.env.trusted(), { magnet: MAGNET });
  assert.equal(r.ok, true);
  assert.equal(s.rt.store.get(BTIH).sizeBytes, 1048576, '应剔除 extra.nfo 的 4096');
});

test('B3-ipc：list 用实时 stats 修正进度/连接数/速率，finished 落 complete', async () => {
  const s = setup();
  await s.handlers[CH.add](s.env.trusted(), { magnet: MAGNET });
  const r = await s.handlers[CH.list](s.env.trusted());
  const row = r.data.find((x) => x.btih === BTIH);
  assert.ok(row);
  assert.ok(Math.abs(row.progress - 0.25) < 1e-9, 'progress=progressBytes/totalBytes，实际 ' + row.progress);
  assert.equal(row.peers, 7);
  assert.equal(row.dlRate, 2);
  assert.equal(row.ulRate, 0.5);
  assert.ok(typeof row.eta === 'number' && row.eta >= 0, '应给出非负 ETA（秒）');
  assert.deepEqual(s.rt.calls.stats, ['task-1']);

  // finished → 索引写 complete（原实现无写入方）
  s.rt.client.stats = () => Promise.resolve({ ok: true, data: {
    progressBytes: 1048576, totalBytes: 1048576, finished: true, dlRateMbps: 0, peers: { live: 0 },
  } });
  const r2 = await s.handlers[CH.list](s.env.trusted());
  assert.equal(r2.data.find((x) => x.btih === BTIH).progress, 1);
  assert.equal(s.rt.store.get(BTIH).complete, true);
});

test('B3-ipc：config-get 回显生效值；config-set 落盘并即时改 mode/缓存上限', async () => {
  const s = setup();
  const g = await s.handlers[CH.cg](s.env.trusted());
  assert.equal(g.ok, true);
  assert.equal(g.data.mode, 'on');
  assert.equal(g.data.maxCacheBytes, 10737418240);

  const w = await s.handlers[CH.cs](s.env.trusted(), { mode: 'gray', maxCacheBytes: 2048 });
  assert.equal(w.ok, true, JSON.stringify(w));
  assert.equal(w.data.mode, 'gray');
  assert.equal(s.cfgBox.current.streamKernel.mode, 'gray');
  assert.equal(s.rt.mode, 'gray', '运行期路由即时生效');
  // 落盘文件可复核
  const onDisk = settingsStore.readOverrides(path.join(s.dir, settingsStore.SETTINGS_FILE_NAME));
  assert.equal(onDisk.mode, 'gray');
  assert.equal(onDisk.maxCacheBytes, 2048);
  // B3 review P2-2：保存后回显必须是新上限（rt.maxCacheBytes 同步回写），
  // 否则设置页重新拉取会用过期值覆盖输入框与 localStorage 镜像。
  assert.equal(s.rt.maxCacheBytes, 2048, 'rt.maxCacheBytes 须即时回写');
  assert.equal(s.rt.store.stats().maxCacheBytes, 2048, 'store 上限须即时生效');
  const g2 = await s.handlers[CH.cg](s.env.trusted());
  assert.equal(g2.data.maxCacheBytes, 2048, 'config-get 回显新上限');

  // 非法字段被归一丢弃，不影响既有值
  const bad = await s.handlers[CH.cs](s.env.trusted(), { mode: 'yolo', evil: 1 });
  assert.equal(bad.ok, true);
  assert.equal(s.cfgBox.current.streamKernel.mode, 'gray', '非法 mode 不改值');
  fs.rmSync(s.dir, { recursive: true, force: true });
});

test('B3-ipc：route 通道随设置变化（off→qbt / on→kernel）', async () => {
  const s = setup(null, { streamKernel: { mode: 'off' } });
  s.rt.mode = 'off';
  const a = await s.handlers[CH.route](s.env.trusted(), { magnet: MAGNET });
  assert.deepEqual(norm(a.data), {
    mode: 'off', defaultKernel: 'torrserver', kernel: null, decision: 'qbt', reason: 'MODE_OFF',
  });
  await s.handlers[CH.cs](s.env.trusted(), { mode: 'on' });
  const b = await s.handlers[CH.route](s.env.trusted(), { magnet: MAGNET });
  assert.deepEqual(norm(b.data), {
    mode: 'on', defaultKernel: 'torrserver', kernel: 'torrserver', decision: 'kernel', reason: 'OK',
  });
  fs.rmSync(s.dir, { recursive: true, force: true });
});

// B2 review P2-1：内核选择 / mode=off 旁路 / qbt 直连矩阵
test('B6-review：运行时只装配 TorrServer 句柄（含 qbt 诊断态）', async () => {
  const cases = [
    ['torrserver', 'torrserver'],
    // qbt 无流式内核，仍构建 TorrServer 句柄仅供 list/status 诊断；任务路由由 KERNEL_QBT 旁路拦下
    ['qbt', 'torrserver'],
  ];
  for (const [configured, built] of cases) {
    const s = setup(null, {
      streamKernel: { mode: 'on', dataDir: '/fake/sk', maxCacheBytes: 10737418240, defaultKernel: configured },
    });
    s.mod._clearStreamRuntimeForTest();
    s.kernelCalls.length = 0;
    await s.handlers[CH.route](s.env.trusted(), { magnet: MAGNET });
    assert.equal(s.kernelCalls.length, 1, configured + ' 应装配一次内核');
    assert.equal(s.kernelCalls[0][0], built, configured + ' → 构造器 ' + built);
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

test('B2-review：defaultKernel=qbt 直连旁路——route=KERNEL_QBT，add 拒绝且不触达内核', async () => {
  const s = setup(null, { streamKernel: { defaultKernel: 'qbt' } });
  s.rt.defaultKernel = 'qbt';
  const r = await s.handlers[CH.route](s.env.trusted(), { magnet: MAGNET });
  assert.deepEqual(norm(r.data), {
    mode: 'on', defaultKernel: 'qbt', kernel: 'qbt', decision: 'qbt', reason: 'KERNEL_QBT',
  });
  const a = await s.handlers[CH.add](s.env.trusted(), { magnet: MAGNET });
  assert.deepEqual(norm(a), { ok: false, error: 'STREAM_DISABLED' });
  assert.equal(s.rt.calls.addMagnet.length, 0, 'qbt 旁路不得触达流式内核');
  fs.rmSync(s.dir, { recursive: true, force: true });
});

test('B2-review：mode=off 旁路——route=MODE_OFF，add 拒绝且不触达内核', async () => {
  const s = setup(null, { streamKernel: { mode: 'off' } });
  s.rt.mode = 'off';
  const r = await s.handlers[CH.route](s.env.trusted(), { magnet: MAGNET });
  assert.deepEqual(norm(r.data), {
    mode: 'off', defaultKernel: 'torrserver', kernel: null, decision: 'qbt', reason: 'MODE_OFF',
  });
  const a = await s.handlers[CH.add](s.env.trusted(), { magnet: MAGNET });
  assert.deepEqual(norm(a), { ok: false, error: 'STREAM_DISABLED' });
  assert.equal(s.rt.calls.addMagnet.length, 0);
  fs.rmSync(s.dir, { recursive: true, force: true });
});

test('B6-review：config-set 同步 rt.defaultKernel 并热切换内核句柄', async () => {
  const s = setup();
  assert.equal(s.rt.defaultKernel, 'torrserver');
  s.kernelCalls.length = 0;
  const w = await s.handlers[CH.cs](s.env.trusted(), { defaultKernel: 'qbt' });
  assert.equal(w.ok, true, JSON.stringify(w));
  assert.equal(s.rt.defaultKernel, 'qbt', '默认内核即时同步');
  assert.equal(s.kernelCalls.length, 1, '内核句柄应重建');
  assert.equal(s.kernelCalls[0][0], 'torrserver', '旧内核退役后句柄统一为 TorrServer');
  const g = await s.handlers[CH.cg](s.env.trusted());
  assert.equal(g.data.defaultKernel, 'qbt', 'config-get 回显新内核');
  fs.rmSync(s.dir, { recursive: true, force: true });
});

test('B3-ipc：status 返回运行态与缓存统计', async () => {
  const s = setup();
  const r = await s.handlers[CH.st](s.env.trusted());
  assert.equal(r.ok, true);
  assert.equal(r.data.running, true);
  assert.equal(r.data.available, true);
  assert.equal(r.data.mode, 'on');
  assert.equal(r.data.store.count, 0);
});

test('B3-ipc：流式删除幂等——重复删除均成功且第二次不再触达内核', async () => {
  const s = setup();
  await s.handlers[CH.add](s.env.trusted(), { magnet: MAGNET });
  const d1 = await s.handlers[CH.del](s.env.trusted(), { btih: BTIH, deleteFiles: true });
  assert.equal(d1.ok, true);
  assert.equal(d1.data.kernelRemoved, true);
  assert.deepEqual(norm(s.rt.calls.remove), [['task-1', { deleteFiles: true }]]);
  const d2 = await s.handlers[CH.del](s.env.trusted(), { btih: BTIH, deleteFiles: true });
  assert.equal(d2.ok, true, '重复删除幂等成功');
  assert.equal(s.rt.calls.remove.length, 1, '条目已清，第二次不再调内核');
});

test('B3-ipc：错误归一透传本模块固定码（不被收敛成 INTERNAL）', () => {
  const { normalizeStreamError, STREAM_ERR } = loadIpc({
    mediaLibrary: {}, streamKernel: {},
  }, fs.mkdtempSync(path.join(os.tmpdir(), 'sfv-b3-x-'))).mod;
  assert.equal(normalizeStreamError('STREAM_DISABLED'), STREAM_ERR.DISABLED);
  assert.equal(normalizeStreamError('STREAM_NOT_FRIENDLY'), STREAM_ERR.NOT_FRIENDLY);
  assert.equal(normalizeStreamError(new Error('fail D:/x/y')), STREAM_ERR.INTERNAL);
});

// ===========================================================================
//  五、渲染层：设置弹窗（入口已迁首页工具排）、播控条诊断与不做种
// ===========================================================================

const { loadPlayer, makeStage, fire } = require('./helpers/huilian-harness');

const flush = () => new Promise((r) => setImmediate(r));
const RECT = { x: 0, y: 0, width: 640, height: 360 };

function memStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    _map: m,
  };
}

/**
 * C4：只装载设置弹层 + 全局播控三件套，不再挂载任何页面。
 * 设置入口已由首页工具排齿轮承担，这里直接调用 SFV.streamKernelSettings.open()。
 */
function uiSetup(opts) {
  const o = opts || {};
  const calls = {
    streamRemove: [], fallback: [], qbtAdd: [],
    getConfig: [], setConfig: [], status: [],
  };
  const t = loadPlayer({
    bridge: {
      download: {
        list: () => Promise.resolve({ ok: true, data: [] }),
        files: () => Promise.resolve({ ok: true, data: [] }),
        addTorrent: (p) => { calls.qbtAdd.push(p); return Promise.resolve({ ok: true, data: {} }); },
      },
      player: {
        createOverlay: () => Promise.resolve({ ok: true, data: { playerId: 'mpv-b3' } }),
        destroyOverlay: () => Promise.resolve({ ok: true, data: true }),
        setBounds: () => Promise.resolve({ ok: true, data: true }),
        getProperty: () => Promise.resolve({ ok: true, data: null }),
        setProperty: () => Promise.resolve({ ok: true, data: null }),
        seek: () => Promise.resolve({ ok: true, data: null }),
        stopAndClean: () => Promise.resolve({ ok: true, data: true }),
        // 不覆盖 onEvent：保留 harness 的事件订阅登记表（events）供断言
      },
    },
  });
  t.sandbox.localStorage = memStorage();
  t.sandbox.Date = { now: () => 10000 };
  const timers = [];
  t.sandbox.setInterval = (fn, delay) => { timers.push({ fn, delay, id: timers.length + 1 }); return timers.length; };
  t.sandbox.clearInterval = () => {};
  t.stage = makeStage(t.body, RECT);

  t.bridge.stream = {
    route: () => Promise.resolve(o.routeRes !== undefined ? o.routeRes : { ok: true, data: { mode: 'on', decision: 'kernel', reason: 'OK' } }),
    addMagnet: () => Promise.resolve(o.streamRes !== undefined ? o.streamRes : { ok: true, data: {} }),
    list: () => Promise.resolve({ ok: true, data: [] }),
    getUrl: () => Promise.resolve({ ok: true, data: { taskId: 'task-1', url: 'http://127.0.0.1:9/torrents/task-1/stream/0' } }),
    remove: (b, d) => { calls.streamRemove.push([b, d]); return Promise.resolve({ ok: true, data: {} }); },
    getConfig: () => { calls.getConfig.push(1); return Promise.resolve({
      ok: true, data: { mode: 'off', executable: 'C:\\tools\\TorrServer.exe', dataDir: 'D:\\StellaMedia\\stream-kernel', maxCacheBytes: 10737418240 },
    }); },
    setConfig: (p) => { calls.setConfig.push(p); return Promise.resolve({ ok: true, data: { overrides: p, mode: p.mode } }); },
    status: () => { calls.status.push(1); return Promise.resolve({
      ok: true, data: { available: true, running: true, store: { count: 1, totalBytes: 5368709120, maxCacheBytes: 10737418240 } },
    }); },
  };
  // 设置弹窗源码按 index.html 顺序在影视脚本之后加载
  vm.runInContext(SETTINGS_SRC, t.sandbox, { filename: 'stream-kernel-settings.js' });
  return Object.assign(t, { calls, timers });
}

/** 直接创建一条全局播控条（等价详情页选中一条流式任务后起播）。 */
function createBar(t, extra) {
  return t.bar.create(Object.assign({
    bridge: t.bridge,
    container: t.stage,
    file: { name: 's.mkv', size: 1048576, stream_btih: BTIH, stream_index: 0 },
    hash: BTIH,
    onClose: () => {},
    onError: () => {},
    isStale: () => false,
  }, extra || {}));
}

test('B3-ui：设置入口打开弹窗，保存写白名单字段并镜像 localStorage', async () => {
  const t = uiSetup();
  t.sandbox.StellaflixVideo.streamKernelSettings.open();
  await flush();
  const modal = t.doc.getElementById('sfv-stream-settings-modal');
  assert.ok(modal, '点击后应挂载设置弹窗');
  const inputs = modal.querySelectorAll('.sfv-tmdb-settings-input');
  assert.equal(inputs.length, 8, '内核/模式/可执行文件/端口/两级缓存/上传/监听');
  const dirEl = modal.querySelector('[data-role="stream-datadir"]');
  assert.ok(dirEl, '应有 dataDir 只读展示位');
  await flush();
  assert.equal(inputs[0].value, 'torrserver', '缺省内核为 torrserver');
  assert.equal(inputs[1].value, 'off', 'getConfig 回填 mode');
  assert.equal(inputs[2].value, 'C:\\tools\\TorrServer.exe');
  assert.equal(inputs[3].value, '0', '端口缺省 0（随机）');
  assert.equal(inputs[5].value, '64', 'TorrServer 缓存缺省 64 MiB');
  assert.equal(inputs[6].checked, false, '默认不允许上传');
  assert.equal(inputs[7].value, '127.0.0.1', '默认仅回环监听');
  assert.ok(String(dirEl.textContent).indexOf('D:\\StellaMedia\\stream-kernel') >= 0, 'dataDir 只读展示');

  inputs[0].value = 'qbt';
  inputs[1].value = 'gray';
  inputs[2].value = 'D:\\tools\\TorrServer.exe';
  inputs[3].value = '45678';
  inputs[4].value = '2';
  inputs[5].value = '128';
  inputs[6].checked = true;
  inputs[7].value = '0.0.0.0';
  const primary = modal.querySelectorAll('.sfv-tmdb-settings-btn')[0];
  fire(primary, 'click');
  await flush();
  await flush();
  assert.equal(t.calls.setConfig.length, 1);
  const saved = t.calls.setConfig[0];
  assert.equal(saved.mode, 'gray');
  assert.equal(saved.defaultKernel, 'qbt', '面板应提交内核选择');
  assert.equal(saved.executable, 'D:\\tools\\TorrServer.exe');
  assert.equal(saved.port, 45678);
  assert.equal(saved.maxCacheBytes, 2 * 1024 * 1024 * 1024);
  assert.equal(saved.cacheSizeBytes, 128 * 1024 * 1024);
  assert.equal(saved.disableUpload, false, '勾选上传 → disableUpload=false');
  assert.equal(saved.listenIp, '0.0.0.0');
  assert.equal(t.sandbox.localStorage.getItem('stellaflix-stream-kernel-settings').indexOf('"mode":"gray"') >= 0, true,
    'localStorage 镜像应写入');

  const resetBtn = modal.querySelectorAll('.sfv-tmdb-settings-btn')[1];
  fire(resetBtn, 'click');
  await flush();
  await flush();
  assert.equal(t.calls.setConfig.length, 2);
  assert.equal(t.calls.setConfig[1].mode, 'on', '恢复默认应提交 mode=on');
  assert.equal(t.calls.setConfig[1].defaultKernel, 'torrserver', '恢复默认内核为 torrserver');
  assert.equal(t.calls.setConfig[1].port, 0);
  assert.equal(t.calls.setConfig[1].disableUpload, true);
});

test('B6-review：监听地址文案说明 TorrServer HTTP API 语义，非回环给出明确安全提示', async () => {
  const t = uiSetup();
  t.sandbox.StellaflixVideo.streamKernelSettings.open();
  await flush();
  const modal = t.doc.getElementById('sfv-stream-settings-modal');
  assert.ok(modal, '设置弹窗应挂载');
  const notes = modal.querySelectorAll('.sfv-tmdb-settings-note').map((n) => n.textContent).join('\n');
  assert.ok(notes.indexOf('TorrServer') >= 0 && notes.indexOf('HTTP API') >= 0,
    '应说明 TorrServer 侧为 HTTP API 绑定');
  assert.equal(/rqbit/i.test(notes), false, '旧内核不应再出现在面板文案');
  const warn = modal.querySelector('[data-role="stream-listen-warn"]');
  assert.ok(warn, '应有非回环警告位');
  assert.equal(warn.style.display, 'none', '回环地址不警示');
  const listen = modal.querySelector('[data-role="stream-listen"]');
  listen.value = '0.0.0.0';
  fire(listen, 'input');
  assert.notEqual(warn.style.display, 'none', '非回环应显示安全提示');
  assert.ok(warn.textContent.indexOf('0.0.0.0') >= 0, '提示应包含所填地址');
  assert.ok(warn.textContent.indexOf('accs.db') >= 0, '提示应点明 TorrServer accs.db 暴露面');
  listen.value = '127.0.0.1';
  fire(listen, 'input');
  assert.equal(warn.style.display, 'none', '恢复回环后警示收起');
});

test('B6-ui：陈旧 localStorage 内核值归一，内核下拉不空白', async () => {
  const KEY = 'stellaflix-stream-kernel-settings';
  const openKernelModal = async (seed) => {
    const t = uiSetup();
    if (seed !== undefined) t.sandbox.localStorage.setItem(KEY, JSON.stringify(seed));
    t.sandbox.StellaflixVideo.streamKernelSettings.open();
    await flush();
    const modal = t.doc.getElementById('sfv-stream-settings-modal');
    assert.ok(modal, '设置弹窗应挂载');
    return modal.querySelector('[data-role="stream-kernel"]');
  };
  const stale = await openKernelModal({ mode: 'on', defaultKernel: 'rqbit' });
  assert.strictEqual(stale.value, 'torrserver', '已退役内核应归一到缺省 torrserver');
  const unknown = await openKernelModal({ defaultKernel: 'weird' });
  assert.strictEqual(unknown.value, 'torrserver');
  const keep = await openKernelModal({ mode: 'gray', defaultKernel: 'qbt' });
  assert.strictEqual(keep.value, 'qbt', '合法内核值不应被误改');
});

test('B3-ui：stalled 事件弹面板，「转完整下载」回调全局层回落动作', async () => {
  const t = uiSetup();
  createBar(t, { onFallbackQbt: () => { t.calls.fallback.push(1); } });
  await flush();
  await flush();
  const stalled = t.events.find((e) => e.event === 'stalled' && !e.removed);
  assert.ok(stalled, '应订阅 stalled 事件');
  stalled.cb({});
  await flush();
  const fb = t.doc.querySelector('#huilian-fallback-qbt');
  assert.ok(fb, '停滞面板应提供「转完整下载」按钮');
  fire(fb, 'click');
  assert.equal(t.calls.fallback.length, 1, '点击应触发全局层回落');
});

test('B3-ui：播毕（end-file）落实边看边删——stream.remove(btih,true)，不弹「已播完」面板', async () => {
  const t = uiSetup();
  createBar(t);
  await flush();
  await flush();
  const ended = t.events.find((e) => e.event === 'end-file' && !e.removed);
  assert.ok(ended, '应订阅 end-file 事件');
  ended.cb({ reason: 'eof' });
  await flush();
  assert.deepEqual(norm(t.calls.streamRemove), [[BTIH, true]], 'eof 应删任务+文件（deleteFiles=true）');
  assert.equal(t.doc.querySelector('.huilian-done-panel'), null,
    '流式任务已自动删，不得再弹「删/留」两钮面板');
});

test('B3-ui：异常结束（error/quit）不摘索引——仅弹面板，不调 stream.remove', async () => {
  const t = uiSetup();
  createBar(t);
  await flush();
  await flush();
  const ended = t.events.find((e) => e.event === 'end-file' && !e.removed);
  assert.ok(ended);
  ended.cb({ reason: 'error' });
  await flush();
  assert.equal(t.calls.streamRemove.length, 0, '非正常结束不得移除任务/清锁');
  assert.ok(t.doc.querySelector('#huilian-done-del'), '仍应给出「关闭并删除」面板供重试');
});

test('B3-ui：删除按钮对流式任务走 stream.remove(true)，不误调 qBt download.delete', async () => {
  const t = uiSetup();
  const delCalls = [];
  t.bridge.download.delete = (h, d) => { delCalls.push([h, d]); return Promise.resolve({ ok: true, data: true }); };
  createBar(t);
  await flush();
  await flush();
  const delBtn = t.doc.querySelector('#huilian-close-del');
  assert.ok(delBtn, '控件条应有删任务+删文件按钮');
  fire(delBtn, 'click');
  await flush();
  await flush();
  assert.deepEqual(norm(t.calls.streamRemove), [[BTIH, true]]);
  assert.equal(delCalls.length, 0, '流式任务不得走 qBt 删除通道');
});

/**
 * 取 index.html 中指定 id 的 inline onclick 表达式，在给定沙盒内按浏览器口径
 * （函数体）真实执行。用于 handler 级断言，替代「正则匹配源码字符串」式自证。
 */
function runInlineOnclick(id, sandboxProps) {
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  const tagRe = /<button\b[^>]*>/g;
  let tag = null;
  let m0;
  while ((m0 = tagRe.exec(html))) {
    if (m0[0].indexOf('id="' + id + '"') >= 0) { tag = m0[0]; break; }
  }
  assert.ok(tag, 'index.html 应有 #' + id + ' 按钮');
  const m = /onclick="([\s\S]*?)"/.exec(tag);
  assert.ok(m, '#' + id + ' 应有 onclick 表达式');
  const sandbox = Object.assign({}, sandboxProps || {});
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  const handler = vm.runInContext('(function(event){' + m[1] + '\n})', sandbox, { filename: 'inline-onclick:' + id });
  return { handler, sandbox, value: handler({}) };
}

test('C4-ui：齿轮 onclick 在 StellaflixVideo 命名空间下调用 streamKernelSettings.open', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  assert.match(html, /id="sfv-stream-settings-btn"/, '顶右工具排应有齿轮按钮');
  let opened = 0;
  const r = runInlineOnclick('sfv-stream-settings-btn', {
    StellaflixVideo: { streamKernelSettings: { open: () => { opened += 1; } } },
  });
  assert.equal(opened, 1, '点击齿轮应调用 StellaflixVideo.streamKernelSettings.open');
  assert.equal(r.value, false, 'inline handler 应 return false');
  // 命名空间未加载（脚本未就绪/裁剪环境）时必须安全短路，不抛错、不误触旧 SFV
  const bare = runInlineOnclick('sfv-stream-settings-btn', {});
  assert.equal(bare.value, false);
  const half = runInlineOnclick('sfv-stream-settings-btn', { StellaflixVideo: {} });
  assert.equal(half.value, false);
});

test('C4-ui：搜索胶囊主路径优先，回退分支同样走 StellaflixVideo 命名空间', () => {
  let toggled = 0;
  const main = runInlineOnclick('sfv-capsule-search-btn', {
    _sfvTryToggleSearch: () => { toggled += 1; },
  });
  assert.equal(toggled, 1, '主路径 _sfvTryToggleSearch 应优先执行');
  assert.equal(main.value, false);

  let pageToggled = 0;
  const fallback = runInlineOnclick('sfv-capsule-search-btn', {
    StellaflixVideo: { online: { toggleSearchPage: () => { pageToggled += 1; } } },
  });
  assert.equal(pageToggled, 1, '主路径缺失时应走 StellaflixVideo.online.toggleSearchPage');
  assert.equal(fallback.value, false);
  // 两条路径都缺时静默降级
  const none = runInlineOnclick('sfv-capsule-search-btn', {});
  assert.equal(none.value, false);
});

test('C4-ui：global-player 静态注册紧邻 torrent-playback 之后', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  const scripts = [...html.matchAll(/"(video\/[^"]+\.js)"/g)].map((m) => m[1]);
  const iTorrent = scripts.indexOf('video/torrent-playback.js');
  const iGlobal = scripts.indexOf('video/global-player.js');
  assert.ok(iTorrent >= 0 && iGlobal === iTorrent + 1, 'global-player 应紧邻 torrent-playback 之后静态注册');
});

