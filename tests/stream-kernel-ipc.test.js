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
  return { mod: sandbox.module.exports, handlers, env, overlayCalls };
}

/** 组装假运行时；可传入 client/kernel 行为覆盖。 */
function fakeRuntime(overrides) {
  const entries = new Map();
  const calls = { addMagnet: [], remove: [], info: [], stats: [], streamUrl: [], updateOnlyFiles: [], touch: [] };
  // B3 评审返修：forget 后按 infoHash 对账，夹具需真实反映「remove 成功 → list 不再命中」，
  // 否则对账会把夹具误判为「未销账」。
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
    updateOnlyFiles: (id, sel) => { calls.updateOnlyFiles.push([id, sel]); return Promise.resolve({ ok: true, data: {} }); },
    remove: (id, opts) => {
      calls.remove.push([id, opts]);
      removedIds.add(String(id));
      return Promise.resolve({ ok: true, data: {} });
    },
    streamUrl: (id, idx) => { calls.streamUrl.push([id, idx]); return 'http://user:pw@127.0.0.1:9/torrents/' + id + '/stream/' + idx; },
    // 真实内核客户端：渲染层只拿脱敏 URL，凭据头仅主进程持有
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
    // B3：夹具显式 on，与 setup 的 cfg.streamKernel.mode 对齐（默认 off 会把任务路由去 qBt）
    mode: 'on', maxCacheBytes: 10737418240,
    metadataTimeoutMs: 60000, stallTimeoutMs: 90000, metadataPollMs: 1, stallPollMs: 1,
  }, overrides || {});
  if (overrides && overrides.client) Object.assign(client, overrides.client);
  return rt;
}

function setup(overrides) {
  const cfg = {
    mediaLibrary: { rootDir: '/fake/StellaMedia', cacheDir: '/fake/StellaMedia/cache', maxCacheSize: 10737418240 },
    // B3 起 mode 生效：测试夹具显式开灰度上限（on），避免默认 off 把 add/url 全路由去 qBt
    streamKernel: { mode: 'on' },
  };
  const { mod, handlers, env, overlayCalls } = loadIpc(cfg);
  const rt = fakeRuntime(overrides);
  mod._setStreamRuntimeForTest(rt);
  return { mod, handlers, rt, env, overlayCalls };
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

test('B6-ipc：add 成功——TorrServer addMagnet 仅收磁力，索引落 btih/taskId/fileIndex', async () => {
  const s = setup();
  const r = await s.handlers[CH.add](s.env.trusted(), { magnet: MAGNET, name: '忽略我' });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.data.btih, BTIH);
  assert.strictEqual(r.data.taskId, 'task-1');
  assert.strictEqual(r.data.fileIndex, 0);
  assert.strictEqual(r.data.cached, false);
  // TorrServer 由引擎自管缓存/落盘，桥接层只提交磁力（不传 outputFolder）
  assert.strictEqual(s.rt.calls.addMagnet.length, 1);
  assert.strictEqual(s.rt.calls.addMagnet[0][0], MAGNET);
  assert.strictEqual(s.rt.calls.addMagnet[0][1], undefined);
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

test('R2-1：缓存条目在内核里已不存在时销账重加（重启后残留 taskId 不得卡死）', async () => {
  // 真机场景：应用重启后内核进程已退出，索引里的 taskId 在内核 list 中查不到
  const s = setup({ client: { list: () => Promise.resolve({ ok: true, data: [] }) } });
  s.rt.store.put({
    btih: BTIH, magnet: MAGNET, name: '旧任务', taskId: 'gone-9',
    selected: [0], sizeBytes: 1048576, addedAt: 1, lastPlayedAt: 0, complete: false,
  });
  const r = await s.handlers[CH.add](s.env.trusted(), { magnet: MAGNET });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.data.cached, false, '陈旧条目不得按命中处理');
  assert.strictEqual(s.rt.calls.addMagnet.length, 1, '应重新向内核提交磁力');
  const entry = s.rt.store.get(BTIH);
  assert.strictEqual(entry.taskId, 'task-1', '索引应更新为新 taskId');
});

test('R2-1：缓存命中但内核拉不起来 → STREAM_NOT_AVAILABLE（不得返回陈旧 taskId 伪装成功）', async () => {
  const s = setup({
    kernel: { start: () => Promise.resolve(false), state: { running: false, available: false }, client: null },
  });
  s.rt.store.put({
    btih: BTIH, magnet: MAGNET, name: '旧任务', taskId: 'gone-9',
    selected: [0], sizeBytes: 1048576, addedAt: 1, lastPlayedAt: 0, complete: false,
  });
  const r = await s.handlers[CH.add](s.env.trusted(), { magnet: MAGNET });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(r)), { ok: false, error: 'STREAM_NOT_AVAILABLE' });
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
    // C1 返修：预算带 30s 下限，5ms 配置不再生效；用注入时钟推进到下限之后确定性超时
    metadataTimeoutMs: 5,
  });
  let t = 1000000000000;
  s.mod._setTimeSourceForTest(() => t);
  try {
    let settled = false;
    const p = s.handlers[CH.add](s.env.trusted(), { magnet: MAGNET });
    p.then(() => { settled = true; });
    await new Promise((r) => setTimeout(r, 20)); // 真实等待几轮 poll：时钟未推进前不得超时
    assert.strictEqual(settled, false, '预算下限 30s 生效：metadataTimeoutMs=5 也不得提前误报超时');
    t += 40000; // 越过 30s 下限
    const r = await p;
    assert.deepStrictEqual(JSON.parse(JSON.stringify(r)), { ok: false, error: 'STREAM_METADATA_TIMEOUT' });
  } finally {
    s.mod._setTimeSourceForTest();
  }
  assert.deepStrictEqual(norm(s.rt.calls.remove), [['task-1', { deleteFiles: false }]], '认领失败应 forget（保留文件）');
});

test('B2-ipc：url 成功——等首个可读前缀后返回本地 Range URL 并 touch', async () => {
  const s = setup();
  await s.handlers[CH.add](s.env.trusted(), { magnet: MAGNET });
  const r = await s.handlers[CH.url](s.env.trusted(), { btih: BTIH });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.data.url, 'http://127.0.0.1:9/torrents/task-1/stream/1');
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
  assert.strictEqual(normalizeStreamError('TORRSERVER_TIMEOUT'), 'TORRSERVER_TIMEOUT', 'TorrServer 固定串原样透传');
  assert.strictEqual(normalizeStreamError('TORRSERVER_RETIRED_KERNEL_CODE'), STREAM_ERR.INTERNAL, '非白名单固定串收敛为 INTERNAL');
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

test('B2-ipc：add 仅接受 magnet:/http(s) 源——本地路径 / ftp / file:// 一律拒绝', async () => {
  const s = setup();
  for (const bad of ['D:\\movie\\a.mkv', '/mnt/x/a.mkv', 'ftp://h/x', 'file:///C:/x', 'magnet ://bad']) {
    const r = await s.handlers[CH.add](s.env.trusted(), { magnet: bad });
    assert.deepStrictEqual(norm(r), { ok: false, error: 'STREAM_INVALID_MAGNET' }, '应拒绝：' + bad);
  }
  assert.strictEqual(s.rt.calls.addMagnet.length, 0);
});

test('B2-ipc：url 只回无凭据 URL——含 userinfo 的 streamUrl 绝不下发渲染层', async () => {
  const s = setup();
  await s.handlers[CH.add](s.env.trusted(), { magnet: MAGNET });
  const r = await s.handlers[CH.url](s.env.trusted(), { btih: BTIH });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.data.url, 'http://127.0.0.1:9/torrents/task-1/stream/1');
  assert.strictEqual(r.data.url.indexOf('@'), -1, 'URL 不得含 userinfo');
  assert.strictEqual(s.rt.calls.streamUrl.length, 0, '不得调用含凭据的 streamUrl');
  assert.strictEqual(r.data.taskId, 'task-1', 'taskId 可回传（供主进程注入认证头）');
});

test('B2-ipc：overlay-create 按 taskId 在主进程注入 Authorization；未知任务拒绝且不注入', async () => {
  const s = setup();
  await s.handlers[CH.add](s.env.trusted(), { magnet: MAGNET });
  const overlayCh = 'stellaflix-video:mpv-overlay-create';
  const okRes = await s.handlers[overlayCh](s.env.trusted(), {
    url: 'http://127.0.0.1:9/torrents/task-1/stream/1', streamTaskId: 'task-1',
  });
  assert.strictEqual(okRes.ok, true);
  const o = s.overlayCalls[s.overlayCalls.length - 1];
  assert.strictEqual(o.streamTaskId, undefined, '内部字段不得漏进 mpv 控制器');
  assert.strictEqual(o.streamBtih, undefined);
  const hdr = (o.extraArgs || []).find((a) => String(a).startsWith('--http-header-fields=Authorization:'));
  assert.ok(hdr && hdr.indexOf('Basic ') >= 0, '应注入认证头');
  assert.strictEqual(JSON.stringify(okRes).indexOf('Basic '), -1, '响应不得携带凭据');

  const before = s.overlayCalls.length;
  const bad = await s.handlers[overlayCh](s.env.trusted(), { url: 'http://x/y', streamTaskId: 'missing' });
  assert.deepStrictEqual(norm(bad), { ok: false, error: 'STREAM_TASK_NOT_FOUND' });
  assert.strictEqual(s.overlayCalls.length, before, '未知任务不得注入/创建');
});

test('B2-ipc：url 对陈旧 taskId 快速失败——不空耗 90s stall 预算', async () => {
  const s = setup({ client: { list: () => Promise.resolve({ ok: true, data: [] }) } });
  s.rt.store.put({ btih: BTIH, name: '陈旧', taskId: 'gone', selected: [0] });
  const t0 = Date.now();
  const r = await s.handlers[CH.url](s.env.trusted(), { btih: BTIH });
  const dt = Date.now() - t0;
  assert.deepStrictEqual(norm(r), { ok: false, error: 'STREAM_TASK_NOT_FOUND' });
  assert.ok(dt < 2000, '应秒级返回，实际 ' + dt + 'ms');
  assert.strictEqual(s.rt.store.get(BTIH), null, '陈旧条目应清账');
});

test('B2-ipc：delete 在内核不可用时清索引幂等成功（recovered，不阻塞 UI）', async () => {
  const s = setup();
  s.rt.kernel.start = () => Promise.reject(new Error('TORRSERVER_NOT_FOUND'));
  s.rt.kernel.state.running = false;
  s.rt.kernel.client = null;
  s.rt.store.put({ btih: BTIH, name: 'x', taskId: 'task-1', selected: [0] });
  const r = await s.handlers[CH.del](s.env.trusted(), { btih: BTIH, deleteFiles: true });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.data.kernelRemoved, false);
  assert.strictEqual(r.data.recovered, true);
  assert.strictEqual(s.rt.store.get(BTIH), null);
});

test('B2-ipc：list 行不携带 magnet/凭据等敏感字段', async () => {
  const s = setup();
  await s.handlers[CH.add](s.env.trusted(), { magnet: MAGNET });
  const r = await s.handlers[CH.list](s.env.trusted());
  const row = r.data.find((x) => x.btih === BTIH);
  assert.ok(row);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(row, 'magnet'), false);
  assert.strictEqual(JSON.stringify(row).indexOf('@'), -1);
});

test('R2-2：add 成功后后台预热首片（prefetch 目标文件下标）', async () => {
  const pre = [];
  const s = setup({
    client: {
      prefetch: (id, opts) => { pre.push([id, opts]); return Promise.resolve({ ok: true, data: { receivedBytes: 262144 } }); },
    },
  });
  const r = await s.handlers[CH.add](s.env.trusted(), { magnet: MAGNET });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  await new Promise((r2) => setTimeout(r2, 30)); // 预热刻意不阻塞返回，稍候再断言
  assert.deepStrictEqual(norm(pre), [['task-1', { fileIndex: 1 }]], '应以 TorrServer 选中文件下标（1 起）预热');
});

test('R2-2：预热永不返回也不阻塞加任务（真 fire-and-forget）', async () => {
  let preCalls = 0;
  const s = setup({
    client: {
      // 模拟最坏情况：内核接受了请求但迟迟不给字节（挂起的 Promise）
      prefetch: () => { preCalls += 1; return new Promise(() => {}); },
    },
  });
  const t0 = Date.now();
  const r = await s.handlers[CH.add](s.env.trusted(), { magnet: MAGNET });
  const dt = Date.now() - t0;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.ok(dt < 500, '加任务不得等待预热，实际 ' + dt + 'ms');
  assert.strictEqual(preCalls, 1);
});

test('R2-2：预热失败不得拖累加任务；缓存命中路径同样预热', async () => {
  const badPre = [];
  const s = setup({
    client: {
      prefetch: (id, opts) => { badPre.push([id, opts]); return Promise.reject(new Error('boom')); },
    },
  });
  const r = await s.handlers[CH.add](s.env.trusted(), { magnet: MAGNET });
  assert.strictEqual(r.ok, true, '预热异常不得影响加任务结果');

  const pre = [];
  const s2 = setup({
    client: {
      prefetch: (id, opts) => { pre.push([id, opts]); return Promise.resolve({ ok: false, error: 'HTTP_404' }); },
    },
  });
  await s2.handlers[CH.add](s2.env.trusted(), { magnet: MAGNET });
  const r2 = await s2.handlers[CH.add](s2.env.trusted(), { magnet: MAGNET });
  assert.strictEqual(r2.data.cached, true, '应命中缓存');
  await new Promise((r3) => setTimeout(r3, 30));
  assert.strictEqual(pre.length, 2, '新加与缓存命中各预热一次');
});

// ---------------------------------------------------------------- 六期 B5：续播 fromlast

test('B5-ipc：url 续播口径——fromlast 透传 TorrServer 流 URL', async () => {
  const seen = [];
  const s = setup({
    client: {
      redactedStreamUrl: (id, idx, opts) => { seen.push([id, idx, opts]); return 'http://127.0.0.1:9/stream/' + id + '/' + idx; },
    },
  });
  await s.handlers[CH.add](s.env.trusted(), { magnet: MAGNET });
  const r = await s.handlers[CH.url](s.env.trusted(), { btih: BTIH, fromlast: true });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.deepStrictEqual(norm(seen), [['task-1', 1, { fromlast: true }]], '显式续播应透传 fromlast（TorrServer 下标 1 起）');

  await s.handlers[CH.url](s.env.trusted(), { btih: BTIH });
  assert.deepStrictEqual(norm(seen[1]), ['task-1', 1, { fromlast: false }], '缺省不得带 fromlast');
});

test('B5-preload：getUrl 白名单签名携带可选 fromlast', () => {
  assert.match(PRELOAD_SRC, /getUrl:\s*\(btih,\s*fileIndex,\s*opts\)/, 'getUrl 应接受第三参 opts');
  assert.match(PRELOAD_SRC, /fromlast:\s*!!\(opts\s*&&\s*opts\.fromlast\)/, '应透传 fromlast 布尔');
});
