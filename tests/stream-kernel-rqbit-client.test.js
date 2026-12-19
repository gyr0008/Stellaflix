'use strict';

/**
 * B1：stream-kernel/rqbit-client.js 契约测。
 * ----------------------------------------------------------------------------
 * 覆盖：
 *   - 所有请求携带 Basic Auth 头；
 *   - {ok:true,data} / {ok:false,error} 归一（非 2xx / 超时 / 连接拒绝 / 非法 JSON）；
 *   - addMagnet 的 query 序列化与返回 id、updateOnlyFiles 的请求体；
 *   - streamUrl 含凭据、redactedStreamUrl 不含凭据；
 *   - list/info/stats 归一化字段；pause/resume/remove 端点映射；
 *   - 错误串中绝不出现 baseUrl / Authorization / 口令。
 *
 * 手法：vm 沙盒载入模块 + 注入 transport，确定性模拟各种响应。
 * 运行：node --test tests/stream-kernel-rqbit-client.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const CLIENT_PATH = path.join(ROOT, 'desktop', 'stream-kernel', 'rqbit-client.js');

function loadClientModule() {
  const src = fs.readFileSync(CLIENT_PATH, 'utf8');
  const sandbox = {
    require: (id) => {
      if (id === 'http') return { request() { throw new Error('vm 内禁用真实 http'); } };
      return {};
    },
    module: { exports: {} },
    __dirname: path.dirname(CLIENT_PATH),
    console,
    Buffer,
    URL,
    URLSearchParams,
    Promise,
    Date,
    Math,
    JSON,
    Object,
    Array,
    String,
    Number,
    RegExp,
    Error,
    setTimeout,
    clearTimeout,
  };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: 'rqbit-client.js' });
  return sandbox.module.exports;
}

const mod = loadClientModule();

/** 构造注入 transport 的客户端；recorder 记录所有底层请求。 */
function makeRecorder(handler) {
  const calls = [];
  const transport = async (opts) => {
    calls.push(opts);
    return handler(opts, calls.length - 1);
  };
  return { calls, transport };
}

function jsonRes(status, obj) {
  return { status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(obj) };
}

const BASE = 'http://127.0.0.1:45678';
const USER = 'alice';
const PASS = 'p@ss:w/rd';

// vm 沙盒产出的对象与宿主不是同一原型链，deepStrictEqual 会因 prototype 不同而失败；
// 统一 JSON 往返后再做严格比较（只比较我们关心的可序列化契约）。
function plain(v) { return JSON.parse(JSON.stringify(v)); }

test('B1-client：模块在 vm 沙盒可加载且导出工厂与纯函数', () => {
  assert.strictEqual(typeof mod.createRqbitClient, 'function');
  assert.strictEqual(typeof mod.buildPath, 'function');
  assert.strictEqual(mod.buildPath('/torrents', { a: 'b c' }), '/torrents?a=b+c');
  // 不导出凭据暴露面（authorization 曾挂在 __internals，已移除）
  const c = mod.createRqbitClient({ baseUrl: BASE, authUser: USER, authPassword: PASS });
  assert.strictEqual(Object.prototype.hasOwnProperty.call(c.__internals, 'authorization'), false);
});

test('B1-client：所有请求都带 Basic Auth 头', async () => {
  const rec = makeRecorder(() => jsonRes(200, { server: 'rqbit' }));
  const c = mod.createRqbitClient({
    baseUrl: BASE, authUser: USER, authPassword: PASS, transport: rec.transport,
  });
  await c.health();
  const expected = 'Basic ' + Buffer.from(USER + ':' + PASS).toString('base64');
  assert.strictEqual(rec.calls[0].headers.Authorization, expected);
  assert.ok(!('authorization' in rec.calls[0].headers), '头名应统一为 Authorization');
});

test('B1-client：成功归一为 {ok:true,data}', async () => {
  const rec = makeRecorder(() => jsonRes(200, { server: 'rqbit', version: '9.1.0' }));
  const c = mod.createRqbitClient({ baseUrl: BASE, authUser: USER, authPassword: PASS, transport: rec.transport });
  const r = await c.health();
  assert.deepStrictEqual(plain(r), { ok: true, data: { server: 'rqbit', version: '9.1.0' } });
});

test('B1-client：非 2xx 归一为 HTTP_<status>', async () => {
  for (const status of [400, 401, 404, 500, 503]) {
    const rec = makeRecorder(() => ({ status, headers: {}, body: 'nope' }));
    const c = mod.createRqbitClient({ baseUrl: BASE, authUser: USER, authPassword: PASS, transport: rec.transport });
    const r = await c.health();
    assert.deepStrictEqual(plain(r), { ok: false, error: 'HTTP_' + status });
    assert.strictEqual(JSON.stringify(r).includes(PASS), false, '错误不得含凭据');
  }
});

test('B1-client：超时 / 连接拒绝 / 未知传输错误归一且不泄漏上下文', async () => {
  const cases = [
    [Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }), 'RQBIT_TIMEOUT'],
    [{ code: 'ECONNREFUSED', message: 'connect ECONNREFUSED 127.0.0.1:45678' }, 'RQBIT_CONNECT_REFUSED'],
    [new Error('boom ' + USER + ' ' + PASS + ' ' + BASE), 'RQBIT_REQUEST_FAILED'],
  ];
  for (const [err, want] of cases) {
    const rec = makeRecorder(() => Promise.reject(err));
    const c = mod.createRqbitClient({ baseUrl: BASE, authUser: USER, authPassword: PASS, transport: rec.transport });
    const r = await c.health();
    assert.deepStrictEqual(plain(r), { ok: false, error: want });
    const flat = JSON.stringify(r);
    assert.strictEqual(flat.includes(BASE), false, '错误不得含 baseUrl');
    assert.strictEqual(flat.includes(PASS), false, '错误不得含口令');
    assert.strictEqual(flat.includes(USER), false, '错误不得含用户名');
  }
});

test('B1-client：2xx 但响应体不是 JSON → RQBIT_INVALID_JSON', async () => {
  const rec = makeRecorder(() => ({ status: 200, headers: {}, body: '<html>oops</html>' }));
  const c = mod.createRqbitClient({ baseUrl: BASE, authUser: USER, authPassword: PASS, transport: rec.transport });
  const r = await c.health();
  assert.deepStrictEqual(plain(r), { ok: false, error: 'RQBIT_INVALID_JSON' });
});

test('B1-client：addMagnet body 为原始 magnet，query 序列化 output_folder/overwrite', async () => {
  const magnet = 'magnet:?xt=urn:btih:43519d14444904f6015e1a0d92018068fb0a49fa&tr=https%3A%2F%2Fa%2Fannounce';
  const rec = makeRecorder(() => jsonRes(200, { id: 7, details: { id: 7, info_hash: 'ab'.repeat(20) } }));
  const c = mod.createRqbitClient({ baseUrl: BASE, authUser: USER, authPassword: PASS, transport: rec.transport });
  const r = await c.addMagnet(magnet, { outputFolder: 'downloads/sub dir', overwrite: true });
  assert.deepStrictEqual(plain(r), { ok: true, data: 7 });
  const call = rec.calls[0];
  assert.strictEqual(call.method, 'POST');
  assert.strictEqual(call.body, magnet, 'body 必须是原始 magnet 文本');
  assert.strictEqual(call.headers['Content-Type'], 'text/plain');
  assert.ok(call.href.includes('/torrents?'), '应带 query：' + call.href);
  assert.ok(call.href.includes('output_folder=downloads%2Fsub+dir'), call.href);
  assert.ok(call.href.includes('overwrite=true'), call.href);
  assert.strictEqual(call.headers.Authorization.startsWith('Basic '), true);
});

test('B1-client：addMagnet 无选项时不产生多余 query；空 magnet 直接参数错误', async () => {
  const rec = makeRecorder(() => jsonRes(200, { id: 0 }));
  const c = mod.createRqbitClient({ baseUrl: BASE, authUser: USER, authPassword: PASS, transport: rec.transport });
  await c.addMagnet('magnet:?xt=urn:btih:' + 'a'.repeat(40));
  assert.strictEqual(rec.calls[0].href, BASE + '/torrents', rec.calls[0].href);
  const bad = await c.addMagnet('   ');
  assert.deepStrictEqual(plain(bad), { ok: false, error: 'RQBIT_INVALID_MAGNET' });
  assert.strictEqual(rec.calls.length, 1, '非法输入不应发请求');
});

test('B1-client：updateOnlyFiles 请求体与路径精确', async () => {
  const rec = makeRecorder(() => jsonRes(200, {}));
  const c = mod.createRqbitClient({ baseUrl: BASE, authUser: USER, authPassword: PASS, transport: rec.transport });
  const r = await c.updateOnlyFiles(3, [0, 2]);
  assert.deepStrictEqual(plain(r), { ok: true, data: { id: 3, onlyFiles: [0, 2] } });
  assert.strictEqual(rec.calls[0].method, 'POST');
  assert.strictEqual(rec.calls[0].href, BASE + '/torrents/3/update_only_files');
  assert.strictEqual(rec.calls[0].body, '{"only_files":[0,2]}');
  assert.strictEqual(rec.calls[0].headers['Content-Type'], 'application/json');
  const bad = await c.updateOnlyFiles(3, []);
  assert.deepStrictEqual(plain(bad), { ok: false, error: 'RQBIT_INVALID_ARGUMENT' });
  assert.strictEqual(rec.calls.length, 1, '非法下标不应发请求');
});

test('B1-client：streamUrl 含凭据，redactedStreamUrl 不含任何凭据', () => {
  const rec = makeRecorder(() => jsonRes(200, {}));
  const c = mod.createRqbitClient({ baseUrl: BASE, authUser: USER, authPassword: PASS, transport: rec.transport });
  const full = c.streamUrl(5, 2);
  assert.strictEqual(full, 'http://alice:p%40ss%3Aw%2Frd@127.0.0.1:45678/torrents/5/stream/2', full);
  const red = c.redactedStreamUrl(5, 2);
  assert.strictEqual(red, 'http://127.0.0.1:45678/torrents/5/stream/2');
  assert.strictEqual(red.includes(USER), false);
  assert.strictEqual(red.includes(PASS), false);
  assert.strictEqual(red.includes('@'), false);
  assert.strictEqual(c.redactedBaseUrl(), 'http://127.0.0.1:45678');
});

test('B1-client：list 归一为 camelCase 摘要', async () => {
  const rec = makeRecorder(() => jsonRes(200, {
    torrents: [{ id: 0, info_hash: 'ab'.repeat(20), name: 'n', output_folder: 'o', total_pieces: 9 }],
  }));
  const c = mod.createRqbitClient({ baseUrl: BASE, authUser: USER, authPassword: PASS, transport: rec.transport });
  const r = await c.list();
  assert.deepStrictEqual(plain(r), {
    ok: true,
    data: [{ id: 0, infoHash: 'ab'.repeat(20), name: 'n', outputFolder: 'o', totalPieces: 9 }],
  });
});

test('B1-client：info 归一文件列表（index/size/included）', async () => {
  const rec = makeRecorder(() => jsonRes(200, {
    id: 1, info_hash: 'cd'.repeat(20), name: 'multi', output_folder: 'o', total_pieces: 4,
    files: [
      { name: 'a.mkv', components: ['a.mkv'], length: 100, included: true },
      { name: 'b.nfo', components: ['b.nfo'], length: 5, included: false },
    ],
  }));
  const c = mod.createRqbitClient({ baseUrl: BASE, authUser: USER, authPassword: PASS, transport: rec.transport });
  const r = await c.info(1);
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(plain(r.data.files), [
    { index: 0, name: 'a.mkv', size: 100, included: true, components: ['a.mkv'] },
    { index: 1, name: 'b.nfo', size: 5, included: false, components: ['b.nfo'] },
  ]);
});

test('B1-client：stats 归一出进度/速率/peers', async () => {
  const rec = makeRecorder(() => jsonRes(200, {
    state: 'live', progress_bytes: 500, total_bytes: 1000, uploaded_bytes: 10, finished: false,
    file_progress: [0.5], error: null,
    live: {
      snapshot: { peer_stats: { live: 3, queued: 1, connecting: 2, seen: 9, live_tcp: 2, live_utp: 1, live_seeders: 1 } },
      download_speed: { mbps: 1.5 }, upload_speed: { mbps: 0.25 },
    },
  }));
  const c = mod.createRqbitClient({ baseUrl: BASE, authUser: USER, authPassword: PASS, transport: rec.transport });
  const r = await c.stats(2);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.data.state, 'live');
  assert.strictEqual(r.data.progressBytes, 500);
  assert.strictEqual(r.data.totalBytes, 1000);
  assert.strictEqual(r.data.dlRateMbps, 1.5);
  assert.strictEqual(r.data.peers.live, 3);
  assert.strictEqual(r.data.peers.liveUtp, 1);
});

test('B1-client：pause/resume/remove 端点映射正确', async () => {
  const rec = makeRecorder(() => jsonRes(200, {}));
  const c = mod.createRqbitClient({ baseUrl: BASE, authUser: USER, authPassword: PASS, transport: rec.transport });
  await c.pause(4);
  await c.resume(4);
  await c.remove(4, { deleteFiles: true });
  await c.remove(4)
  await c.remove(4, { deleteFiles: false });
  const paths = rec.calls.map((x) => x.href.slice(BASE.length));
  assert.deepStrictEqual(paths, [
    '/torrents/4/pause',
    '/torrents/4/start',
    '/torrents/4/delete',
    '/torrents/4/forget',
    '/torrents/4/forget',
  ], paths.join(' | '));
});

test('B1-client：凭据在全部方法返回值与错误中零出现', async () => {
  const rec = makeRecorder(() => jsonRes(500, { human_readable: 'boom' }));
  const c = mod.createRqbitClient({ baseUrl: BASE, authUser: USER, authPassword: PASS, transport: rec.transport });
  const results = [];
  results.push(await c.health());
  results.push(await c.list());
  results.push(await c.info(1));
  results.push(await c.stats(1));
  results.push(await c.addMagnet('magnet:?xt=urn:btih:' + 'a'.repeat(40)));
  results.push(await c.updateOnlyFiles(1, [0]));
  results.push(await c.pause(1));
  results.push(await c.resume(1));
  results.push(await c.remove(1));
  const flat = JSON.stringify(results);
  assert.strictEqual(flat.includes(PASS), false, '返回值不得含口令');
  assert.strictEqual(flat.includes(BASE), false, '返回值不得含 baseUrl');
  assert.strictEqual(flat.toLowerCase().includes('basic '), false, '返回值不得含鉴权头');
});

// ---- R2-2：冷启动预热（prefetch）契约 -------------------------------------

/** 伪造一条可手动推进的响应流（仅 prefetch 使用，不走 transport）。 */
function fakeRes() {
  const handlers = {};
  const res = {
    on(ev, fn) { (handlers[ev] = handlers[ev] || []).push(fn); return res; },
    destroy() { res._destroyed = true; (handlers.close || []).forEach((f) => f()); },
    resume() { res._resumed = true; },
    _emit(ev, arg) { (handlers[ev] || []).forEach((f) => f(arg)); },
    _destroyed: false,
    _resumed: false,
  };
  return res;
}

function clientWithStream(status, res, seen) {
  return mod.createRqbitClient({
    baseUrl: BASE, authUser: USER, authPassword: PASS,
    openStream: (opts) => { if (seen) seen.push(opts); return Promise.resolve({ status, headers: { 'content-range': 'bytes 0-4095/4096' }, res }); },
  });
}

test('R2-2-client：prefetch 带认证发小 Range，收到首片即断开', async () => {
  const seen = [];
  const res = fakeRes();
  const c = clientWithStream(206, res, seen);
  const p = c.prefetch(3, {});
  await new Promise((r) => setTimeout(r, 0)); // 等监听器挂上
  res._emit('data', Buffer.alloc(4096));
  res._emit('end'); // 服务端提前收尾：已取到字节即算暖成功
  const out = await p;
  assert.deepStrictEqual(plain(out), {
    ok: true,
    data: { status: 206, contentRange: 'bytes 0-4095/4096', receivedBytes: 4096 },
  });
  assert.strictEqual(seen.length, 1);
  assert.strictEqual(seen[0].method, 'GET');
  assert.ok(seen[0].href.endsWith('/torrents/3/stream/0'), seen[0].href);
  assert.strictEqual(seen[0].headers.Range, 'bytes=0-' + (mod.DEFAULT_PREFETCH_BYTES - 1));
  assert.strictEqual(seen[0].headers.Authorization.startsWith('Basic '), true);
  assert.strictEqual(res._destroyed, true, '暖够首片应主动断开，不缓冲整部影片');
});

test('R2-2-client：prefetch 非 2xx 归一 HTTP_<status>，不误报成功', async () => {
  const res = fakeRes();
  const c = clientWithStream(404, res, null);
  const out = await c.prefetch(3, {});
  assert.deepStrictEqual(plain(out), { ok: false, error: 'HTTP_404' });
  assert.strictEqual(res._resumed, true, '非 2xx 应丢弃响应体');
});

test('R2-2-client：prefetch 打开失败按传输错误归一（不泄漏上下文）', async () => {
  const c = mod.createRqbitClient({
    baseUrl: BASE, authUser: USER, authPassword: PASS,
    openStream: () => Promise.reject(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })),
  });
  const out = await c.prefetch(3, {});
  assert.deepStrictEqual(plain(out), { ok: false, error: 'RQBIT_TIMEOUT' });
  assert.strictEqual(JSON.stringify(out).includes(BASE), false);
});

test('R2-2-client：prefetch 起点/下标/上限口径（maxBytes 封顶 MAX_PREFETCH_BYTES）', async () => {
  const seen = [];
  const res = fakeRes();
  const c = clientWithStream(206, res, seen);
  const p = c.prefetch(7, { fileIndex: 2, start: 1000, maxBytes: 999999999 });
  await new Promise((r) => setTimeout(r, 0));
  res._emit('data', Buffer.alloc(16));
  res._emit('end');
  const out = await p;
  assert.strictEqual(out.ok, true);
  assert.ok(seen[0].href.endsWith('/torrents/7/stream/2'), seen[0].href);
  assert.strictEqual(seen[0].headers.Range, 'bytes=1000-' + (1000 + mod.MAX_PREFETCH_BYTES - 1));

  const bad = await c.prefetch('', {});
  assert.deepStrictEqual(plain(bad), { ok: false, error: 'RQBIT_INVALID_ARGUMENT' });
  assert.strictEqual(seen.length, 1, '空 taskId 不应发请求');
});

test('R2-2-client：取满 maxBytes 即主动断开，不等 end', async () => {
  const res = fakeRes();
  const c = clientWithStream(206, res, null);
  let ended = false;
  res.on('end', () => { ended = true; });
  const p = c.prefetch(1, { maxBytes: 8 }); // 上限内自定义小值，取满即断
  await new Promise((r) => setTimeout(r, 0));
  res._emit('data', Buffer.alloc(8));
  const out = await p;
  assert.deepStrictEqual(plain(out), { ok: true, data: { status: 206, contentRange: 'bytes 0-4095/4096', receivedBytes: 8 } });
  assert.strictEqual(res._destroyed, true);
  assert.strictEqual(ended, false, '无需等服务端收尾');
});

test('R2-2-client：body 阶段无字节到达也必须有界——超时归一 RQBIT_TIMEOUT', async () => {
  const res = fakeRes(); // 只挂监听器，永不 emit：模拟冷启动回 206 却不给分片
  const c = mod.createRqbitClient({
    baseUrl: BASE, authUser: USER, authPassword: PASS,
    openStream: () => Promise.resolve({ status: 206, headers: {}, res }),
  });
  const t0 = Date.now();
  const out = await c.prefetch(1, { timeoutMs: 40 });
  const dt = Date.now() - t0;
  assert.deepStrictEqual(plain(out), { ok: false, error: 'RQBIT_TIMEOUT' });
  assert.ok(dt < 2000, '应在超时预算内返回，实际 ' + dt + 'ms');
  assert.strictEqual(res._destroyed, true, '超时应断开套接字');
});

test('R2-2-client：空响应体不算暖成功；end 且 0 字节归一失败', async () => {
  const resBuf = fakeRes();
  const cBuf = mod.createRqbitClient({
    baseUrl: BASE, authUser: USER, authPassword: PASS,
    openStream: () => Promise.resolve({ status: 206, headers: {}, res: Buffer.alloc(0) }),
  });
  assert.deepStrictEqual(plain(await cBuf.prefetch(1, {})), { ok: false, error: 'RQBIT_REQUEST_FAILED' });

  const c = clientWithStream(206, resBuf, null);
  const p = c.prefetch(1, {});
  await new Promise((r) => setTimeout(r, 0));
  resBuf._emit('end'); // 一个字节都没有
  assert.deepStrictEqual(plain(await p), { ok: false, error: 'RQBIT_REQUEST_FAILED' });
});
