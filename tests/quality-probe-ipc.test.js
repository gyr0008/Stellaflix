'use strict';
/**
 * tests/quality-probe-ipc.test.js — 质量探测渲染接入契约测（方向 A · Batch A3）
 * ----------------------------------------------------------------------------
 * 覆盖计划 Batch A3 完成标准：
 *   1. IPC：desktop/ipc-video.js 的 stellaflix-video:quality-probe 通道经 handle()
 *      注册（继承 sender 校验）；成功透传、失败只回固定码，内部路径/URL 不外泄；
 *      initIpc 接线 probeService.setConfig（完整 cfg，含 quality.probe）；
 *   2. preload：白名单新增 window.stellaflixVideo.quality.probe，不暴露 fs/child_process；
 *   3. probe-client：会话队列并发上限、同输入去重、超时、指数退避、缓存读取、页面隐藏暂停；
 *   4. 错误码形状与非法输入守卫。
 *
 * 手法：node:test + node:vm 载入真实源码 + 假 electron / 假 probe-service / 假 transport。
 * 运行：node --test tests/quality-probe-ipc.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const IPC_SRC = path.join(ROOT, 'desktop', 'ipc-video.js');
const PRELOAD_SRC = path.join(ROOT, 'desktop', 'preload-video.js');
const CLIENT_SRC = path.join(ROOT, 'public', 'video', 'quality', 'probe-client.js');

// ---------------------------------------------------------------------------
// ipc-video.js 加载 harness（复用「长城」Batch5 的假控制器手法，追加 probe-service 桩）
// ---------------------------------------------------------------------------

function makeTrustEnv() {
  const winContents = { isDestroyed: () => false, getURL: () => 'file:///app/index.html' };
  const checker = (event) => {
    try {
      if (!event || event.sender !== winContents) return false;
      if (event.senderFrame && event.senderFrame.parent) return false;
      const url = (event.senderFrame && event.senderFrame.url) || event.sender.getURL();
      return url === 'file:///app/index.html';
    } catch (_) { return false; }
  };
  return {
    checker,
    trusted: () => ({ sender: winContents, senderFrame: { url: 'file:///app/index.html' } }),
    forged: () => ({ sender: winContents, senderFrame: { url: 'https://evil.example/x.html', parent: {} } }),
  };
}

function loadIpcVideo(opts) {
  const o = opts || {};
  const src = fs.readFileSync(IPC_SRC, 'utf8');
  const handlers = {};
  const calls = { setConfig: [], setLogger: 0, probe: [] };
  const probeServiceStub = {
    setConfig: (cfg) => { calls.setConfig.push(cfg); },
    setLogger: () => { calls.setLogger += 1; },
    probe: (input) => {
      calls.probe.push(input);
      return o.probeResult
        ? Promise.resolve(o.probeResult(input))
        : Promise.resolve({ ok: true, data: { evidence: { width: 1920, height: 1080 } } });
    },
  };
  const stubs = {
    electron: { ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } } },
    './mpv-controller': {
      setConfig: () => {}, setEventBroadcast: () => {}, resolveMpvAssets: () => ({}),
      createPlayer: () => Promise.resolve({}), destroyPlayer: () => Promise.resolve(),
      command: () => Promise.resolve({}), getProperty: () => Promise.resolve(0),
      setProperty: () => Promise.resolve({}), seek: () => Promise.resolve({}),
      stopAndClean: () => Promise.resolve({}), listPlayers: () => [],
      createOverlay: () => Promise.resolve({}), destroyOverlay: () => Promise.resolve(),
      setOverlayRect: () => true,
    },
    './download-manager': {
      setConfig: () => {}, start: () => Promise.resolve(), addTorrent: () => Promise.resolve({}),
      listTorrents: () => Promise.resolve([]), getTorrentFiles: () => Promise.resolve([]),
      deleteTorrent: () => Promise.resolve(true), getProgress: () => Promise.resolve({}),
    },
    './ffprobe': { setConfig: () => {}, probe: () => Promise.resolve({}) },
    './video-config': { get: () => o.cfg || { mpv: {} } },
    './protocol-adapters': { emby: {}, alist: {}, aliyun: {}, webdav: {} },
    './stream-kernel/btih': {},
    './quality/probe-service': probeServiceStub,
  };
  const sandbox = {
    require: (id) => stubs[id] || {},
    console, module: { exports: {} }, __dirname: path.join(ROOT, 'desktop'),
  };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: 'ipc-video.js' });
  sandbox.module.exports.initIpc(o.initOptions || {});
  return { handlers, calls, exports: sandbox.module.exports };
}

const CH = 'stellaflix-video:quality-probe';

/** vm 上下文的对象与宿主 Array/Object 原型不同，deepStrictEqual 前先回路成宿主纯对象。 */
function plain(v) { return JSON.parse(JSON.stringify(v)); }

test('A3 IPC：initIpc 接线 probeService.setConfig（完整 cfg，可取到 quality.probe）', () => {
  const cfg = {
    mpv: {},
    quality: { probe: { enabled: true, timeoutMs: 8000 } },
    mediaLibrary: { rootDir: 'X:/StellaMedia' },
  };
  const { calls } = loadIpcVideo({ cfg });
  assert.strictEqual(calls.setConfig.length, 1, '应恰好接线一次');
  const passed = calls.setConfig[0];
  assert.ok(passed && passed.quality && passed.quality.probe, '传入配置须含 quality.probe');
  assert.strictEqual(passed.mediaLibrary.rootDir, 'X:/StellaMedia', '缓存目录依赖 mediaLibrary，必须传完整 cfg');
});

test('A3 IPC：sender 校验拒绝时不触达探测服务', async () => {
  const env = makeTrustEnv();
  const { handlers, calls } = loadIpcVideo({ initOptions: { isTrustedSender: env.checker } });
  const r = await handlers[CH](env.forged(), { input: 'https://cdn/a.mp4' });
  assert.deepStrictEqual(plain(r), { ok: false, error: 'UNTRUSTED_SENDER' });
  assert.strictEqual(calls.probe.length, 0, '被拒请求不得触达 probe-service');
});

test('A3 IPC：可信 sender 成功透传 data', async () => {
  const env = makeTrustEnv();
  const { handlers } = loadIpcVideo({
    initOptions: { isTrustedSender: env.checker },
    probeResult: () => ({ ok: true, data: { evidence: { width: 2560, height: 1440 }, source: 'cache', probedAt: 123 } }),
  });
  const r = await handlers[CH](env.trusted(), { input: 'https://cdn/a.mp4' });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.data.evidence, { width: 2560, height: 1440 });
  assert.strictEqual(r.data.source, 'cache');
});

test('A3 IPC：失败只回固定码，内部路径与 URL 不外泄', async () => {
  const env = makeTrustEnv();
  const leak = 'C:\\secret\\ffprobe.exe https://user:pw@cdn.internal/x.mp4?token=SUPERSECRET';
  const { handlers } = loadIpcVideo({
    initOptions: { isTrustedSender: env.checker },
    probeResult: () => ({ ok: false, error: { code: 'FFPROBE_NOT_FOUND', message: leak } }),
  });
  const r = await handlers[CH](env.trusted(), { input: 'https://cdn/a.mp4' });
  assert.deepStrictEqual(plain(r), { ok: false, error: 'FFPROBE_NOT_FOUND' });
  const text = JSON.stringify(r);
  assert.ok(!text.includes('secret'), '不得回传内部路径');
  assert.ok(!text.includes('SUPERSECRET'), '不得回传 URL 凭据');
  assert.ok(!text.includes('message'), '固定码形状不得携带 message 字段');
});

test('A3 IPC：未知错误码收敛为 QUALITY_PROBE_ERROR，异常收敛为 INTERNAL，非字符串输入直接 INVALID_INPUT', async () => {
  const env = makeTrustEnv();
  const mk = (probeResult) => loadIpcVideo({
    initOptions: { isTrustedSender: env.checker },
    probeResult,
  }).handlers[CH];

  const unknown = await mk(() => ({ ok: false, error: { code: 'WEIRD_CODE', message: 'x' } }))(env.trusted(), { input: 'https://cdn/a.mp4' });
  assert.deepStrictEqual(plain(unknown), { ok: false, error: 'QUALITY_PROBE_ERROR' });

  const thrown = await mk(() => { throw new Error('boom C:\\internal'); })(env.trusted(), { input: 'https://cdn/a.mp4' });
  assert.deepStrictEqual(plain(thrown), { ok: false, error: 'QUALITY_PROBE_INTERNAL' });
  assert.ok(!JSON.stringify(thrown).includes('internal'));

  for (const bad of [undefined, null, 123, {}, ['x']]) {
    const r = await mk()(env.trusted(), { input: bad });
    assert.deepStrictEqual(plain(r), { ok: false, error: 'PROBE_INVALID_INPUT' }, JSON.stringify(bad));
  }
});

test('A3 IPC：导出通道常量与错误码表，供 preload/渲染层对齐', () => {
  const mod = require('../desktop/ipc-video');
  assert.strictEqual(mod.QUALITY_PROBE_CHANNEL, CH);
  assert.strictEqual(mod.QUALITY_PROBE_ERR.NOT_FOUND, 'FFPROBE_NOT_FOUND');
  assert.strictEqual(mod.normalizeQualityProbeResult({ ok: true, data: { a: 1 } }).data.a, 1);
  assert.strictEqual(mod.normalizeQualityProbeResult({ ok: false, error: { code: 'NOPE' } }).error, 'QUALITY_PROBE_ERROR');
});

// ---------------------------------------------------------------------------
// preload-video.js：白名单暴露面
// ---------------------------------------------------------------------------

function loadPreload() {
  const exposed = {};
  const invoked = [];
  const ipcRenderer = {
    invoke: (ch, payload) => { invoked.push([ch, payload]); return Promise.resolve({ ok: true, data: {} }); },
    on: () => {},
    removeListener: () => {},
  };
  const src = fs.readFileSync(PRELOAD_SRC, 'utf8');
  const sandbox = {
    require: (id) => (id === 'electron'
      ? { contextBridge: { exposeInMainWorld: (k, v) => { exposed[k] = v; } }, ipcRenderer }
      : {}),
    module: { exports: {} },
    __dirname: path.join(ROOT, 'desktop'),
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: 'preload-video.js' });
  return { exposed, invoked };
}

test('A3 preload：白名单新增 quality.probe 且走 quality-probe 通道', async () => {
  const { exposed, invoked } = loadPreload();
  const bridge = exposed.stellaflixVideo;
  assert.ok(bridge, '应暴露 stellaflixVideo');
  assert.strictEqual(typeof bridge.quality.probe, 'function');
  await bridge.quality.probe('https://cdn/a.mp4');
  assert.strictEqual(JSON.stringify(invoked[invoked.length - 1]), JSON.stringify([CH, { input: 'https://cdn/a.mp4' }]));
});

test('A3 preload：既有 ffmpeg.probe 语义不变，且不暴露 fs/child_process 等能力', async () => {
  const { exposed, invoked } = loadPreload();
  const bridge = exposed.stellaflixVideo;
  assert.strictEqual(
    JSON.stringify(Object.keys(bridge).sort()),
    // 六期 B4：新增 torznab 发现层命名空间（仅配置读写/搜索三个函数）
    JSON.stringify(['download', 'ffmpeg', 'player', 'protocol', 'quality', 'stream', 'torznab']),
  );
  await bridge.ffmpeg.probe('https://cdn/raw.mp4');
  assert.strictEqual(
    JSON.stringify(invoked[invoked.length - 1]),
    JSON.stringify(['stellaflix-video:ffprobe-probe', { input: 'https://cdn/raw.mp4' }]),
  );
  for (const ns of Object.keys(bridge)) {
    for (const key of Object.keys(bridge[ns])) {
      assert.strictEqual(typeof bridge[ns][key], 'function', '白名单只暴露函数：' + ns + '.' + key);
      assert.ok(!/require|spawn|exec|readFile|writeFile/.test(key), '不得出现危险能力名：' + key);
    }
  }
});

// ---------------------------------------------------------------------------
// probe-client.js：队列 / 并发 / 超时 / 退避 / 缓存 / 暂停
// ---------------------------------------------------------------------------

function loadClientApi() {
  const src = fs.readFileSync(CLIENT_SRC, 'utf8');
  const sandbox = {
    console, setTimeout, clearTimeout, Promise, Map, Set, Number, String, Object, Array,
    JSON, Date, RegExp, Error, Math, isFinite, Symbol,
  };
  sandbox.window = sandbox;
  sandbox.document = undefined;
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: 'probe-client.js' });
  return sandbox.StellaflixVideo.probeClient;
}

function recordingTransportbehavior(state, fn) {
  return function (input) {
    state.calls.push(input);
    state.active += 1;
    state.maxActive = Math.max(state.maxActive, state.active);
    return Promise.resolve().then(function () {
      state.active -= 1;
      return fn(input, state.calls.length);
    });
  };
}

test('A3 probe-client：会话并发上限（默认 2），全部成功', async () => {
  const api = loadClientApi();
  const state = { calls: [], active: 0, maxActive: 0 };
  const client = api.createProbeClient({
    concurrency: 2,
    transport: recordingTransportbehavior(state, () => ({ ok: true, data: { evidence: { width: 1080 } } })),
  });
  const urls = Array.from({ length: 6 }, (_, i) => 'https://cdn/' + i + '.mp4');
  const rs = await Promise.all(urls.map((u) => client.probe(u)));
  assert.ok(rs.every((r) => r.ok));
  assert.ok(state.maxActive <= 2, '并发不得超过 2，实测 ' + state.maxActive);
  assert.strictEqual(state.calls.length, 6);
});

test('A3 probe-client：同输入并发去重（inflight 共享一次传输）', async () => {
  const api = loadClientApi();
  const state = { calls: [], active: 0, maxActive: 0 };
  const client = api.createProbeClient({
    transport: recordingTransportbehavior(state, () => ({ ok: true, data: { evidence: { width: 720 } } })),
  });
  const [a, b] = await Promise.all([
    client.probe('https://cdn/dup.mp4'),
    client.probe('https://cdn/dup.mp4'),
  ]);
  assert.ok(a.ok && b.ok);
  assert.strictEqual(state.calls.length, 1, '同 input 只触达传输一次');
});

test('A3 probe-client：传输超时映射为 FFPROBE_TIMEOUT（retries=0）', async () => {
  const api = loadClientApi();
  const client = api.createProbeClient({
    timeoutMs: 20, retries: 0, backoffMs: [1],
    transport: () => new Promise(() => {}), // 永不返回
  });
  const r = await client.probe('https://cdn/slow.mp4');
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.error.code, 'FFPROBE_TIMEOUT');
});

test('A3 probe-client：超时按 1s/2s/4s 指数退避重试后成功（注入小退避）', async () => {
  const api = loadClientApi();
  const calls = [];
  const client = api.createProbeClient({
    retries: 2, backoffMs: [1, 1], timeoutMs: 2000,
    transport: (input) => {
      calls.push(input);
      if (calls.length < 3) return Promise.resolve({ ok: false, error: { code: 'FFPROBE_TIMEOUT', message: 't' } });
      return Promise.resolve({ ok: true, data: { evidence: { width: 1920, height: 1080 }, source: 'probe', probedAt: 1 } });
    },
  });
  const r = await client.probe('https://cdn/flaky.mp4');
  assert.strictEqual(r.ok, true);
  assert.strictEqual(calls.length, 3, '应尝试 3 次（1 次 + 2 次退避）');
});

test('A3 probe-client：不可重试错误（缺文件）只调用一次', async () => {
  const api = loadClientApi();
  const calls = [];
  const client = api.createProbeClient({
    retries: 2, backoffMs: [1],
    transport: (input) => { calls.push(input); return Promise.resolve({ ok: false, error: { code: 'FFPROBE_NOT_FOUND', message: 'x' } }); },
  });
  const r = await client.probe('https://cdn/a.mp4');
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.error.code, 'FFPROBE_NOT_FOUND');
  assert.strictEqual(calls.length, 1);
});

test('A3 probe-client：非法输入（空串 / '-' 开头）零传输', async () => {
  const api = loadClientApi();
  const calls = [];
  const client = api.createProbeClient({ transport: (i) => { calls.push(i); return Promise.resolve({ ok: true, data: {} }); } });
  for (const bad of ['', '   ', '-probesize', '--hide-banner']) {
    const r = await client.probe(bad);
    assert.strictEqual(r.ok, false, JSON.stringify(bad));
    assert.strictEqual(r.error.code, 'PROBE_INVALID_INPUT', JSON.stringify(bad));
  }
  assert.strictEqual(calls.length, 0);
});

test('A3 probe-client：会话内存缓存命中不再传输；不引入完整 URL 明文持久化', async () => {
  const api = loadClientApi();
  const calls = [];
  const transport = (i) => { calls.push(i); return Promise.resolve({ ok: true, data: { evidence: { width: 1080 }, source: 'probe', probedAt: 5 } }); };
  const client = api.createProbeClient({ transport });
  const first = await client.probe('https://cdn/cache.mp4');
  assert.strictEqual(first.ok, true);
  const second = await client.probe('https://cdn/cache.mp4');
  assert.strictEqual(second.ok, true);
  assert.strictEqual(calls.length, 1, '第二次应命中会话内存缓存');

  // 新建客户端不得复用上一次的 URL 缓存（本模块已移除 persistent 适配器，磁盘缓存只在主进程）
  const fresh = api.createProbeClient({ transport });
  const third = await fresh.probe('https://cdn/cache.mp4');
  assert.strictEqual(third.ok, true);
  assert.strictEqual(calls.length, 2, '跨实例不应共享渲染层缓存');
});

test('A3 probe-client：手动暂停时队列积压，恢复后派发', async () => {
  const api = loadClientApi();
  const state = { calls: [], active: 0, maxActive: 0 };
  const client = api.createProbeClient({
    transport: recordingTransportbehavior(state, () => ({ ok: true, data: { evidence: {} } })),
  });
  client.setPaused(true);
  const p = client.probe('https://cdn/paused.mp4');
  await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual(client.stats().queued, 1, '暂停期间应积压在队列');
  assert.strictEqual(state.calls.length, 0);
  client.setPaused(false);
  const r = await p;
  assert.strictEqual(r.ok, true);
  assert.strictEqual(state.calls.length, 1);
});

test('A3 probe-client：dispose 清空积压任务并以 INTERNAL 收尾（不挂起）', async () => {
  const api = loadClientApi();
  const client = api.createProbeClient({
    transport: () => new Promise(() => {}), // 永不返回
  });
  client.setPaused(true);
  const p = client.probe('https://cdn/pending.mp4');
  await new Promise((r) => setTimeout(r, 10));
  client.dispose();
  const r = await p;
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.error.code, 'QUALITY_PROBE_INTERNAL');
});

test('A3 probe-client：dispose 后再调用 probe() 立即返回 INTERNAL，不入队不挂起', async () => {
  const api = loadClientApi();
  const calls = [];
  const client = api.createProbeClient({ transport: (i) => { calls.push(i); return Promise.resolve({ ok: true, data: {} }); } });
  client.dispose();
  const r = await client.probe('https://cdn/after-dispose.mp4');
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.error.code, 'QUALITY_PROBE_INTERNAL');
  assert.strictEqual(calls.length, 0);
  assert.strictEqual(client.stats().queued, 0, 'dispose 后不得把任务推进队列');
});

test('A3 probe-client：默认传输经 preload 桥；缺桥时返回 INTERNAL 且不抛错', async () => {
  const api = loadClientApi();
  // 无桥场景
  const noBridge = await api.getDefaultClient().probe('https://cdn/a.mp4');
  assert.strictEqual(noBridge.ok, false);
  assert.strictEqual(noBridge.error.code, 'QUALITY_PROBE_INTERNAL');

  // 有桥场景（在 vm 上下文里注入 preload 白名单）
  const src = fs.readFileSync(CLIENT_SRC, 'utf8');
  const sandbox = {
    console, setTimeout, clearTimeout, Promise, Map, Set, Number, String, Object, Array,
    JSON, Date, RegExp, Error, Math, isFinite, Symbol,
  };
  sandbox.window = sandbox;
  sandbox.document = undefined;
  let invoked = null;
  sandbox.stellaflixVideo = { quality: { probe: (input) => { invoked = input; return Promise.resolve({ ok: true, data: { evidence: { width: 640 } } }); } } };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: 'probe-client.js' });
  const bridged = await sandbox.StellaflixVideo.probeClient.getDefaultClient().probe('https://cdn/bridged.mp4');
  assert.strictEqual(bridged.ok, true);
  assert.strictEqual(invoked, 'https://cdn/bridged.mp4');

  // dispose 后默认单例可惰性重建（详情页销毁不应永久拖垮后续搜索）
  sandbox.StellaflixVideo.probeClient.getDefaultClient().dispose();
  invoked = null;
  const reborn = await sandbox.StellaflixVideo.probeClient.getDefaultClient().probe('https://cdn/reborn.mp4');
  assert.strictEqual(reborn.ok, true);
  assert.strictEqual(invoked, 'https://cdn/reborn.mp4');
});
