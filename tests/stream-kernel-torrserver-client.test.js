'use strict';

/**
 * 六期 B1：stream-kernel/torrserver-client.js 契约测。
 * ----------------------------------------------------------------------------
 * 覆盖：
 *   - 所有请求携带 Basic Auth 头；{ok:true,data}/{ok:false,error} 归一；
 *   - health 走 GET /echo（非 JSON）；settings/list/info/stats/add/set/rem/drop/wipe
 *     的 action 与请求体映射；
 *   - streamUrl 含凭据、redactedStreamUrl 不含凭据；
 *   - normalizeStatus 字段映射（含 file_stats → files/index）；
 *   - 错误串中绝不出现 baseUrl / Authorization / 口令。
 *
 * 手法：vm 沙盒载入模块 + 注入 transport。
 * 运行：node --test tests/stream-kernel-torrserver-client.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const CLIENT_PATH = path.join(ROOT, 'desktop', 'stream-kernel', 'torrserver-client.js');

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
  vm.runInContext(src, sandbox, { filename: 'torrserver-client.js' });
  return sandbox.module.exports;
}

const mod = loadClientModule();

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
const MAGNET = 'magnet:?xt=urn:btih:43519d14444904f6015e1a0d92018068fb0a49fa&tr=https%3A%2F%2Fa%2Fannounce';

function plain(v) { return JSON.parse(JSON.stringify(v)); }

test('B1-ts-client：模块在 vm 沙盒可加载且导出工厂与纯函数', () => {
  assert.strictEqual(typeof mod.createTorrserverClient, 'function');
  assert.strictEqual(typeof mod.buildPath, 'function');
  assert.strictEqual(mod.buildPath('/torrents', { a: 'b c' }), '/torrents?a=b+c');
  const c = mod.createTorrserverClient({ baseUrl: BASE, authUser: USER, authPassword: PASS });
  assert.strictEqual(Object.prototype.hasOwnProperty.call(c.__internals, 'authorization'), false);
});

test('B1-ts-client：所有请求都带 Basic Auth 头', async () => {
  const rec = makeRecorder(() => jsonRes(200, {}));
  const c = mod.createTorrserverClient({
    baseUrl: BASE, authUser: USER, authPassword: PASS, transport: rec.transport,
  });
  await c.settingsGet();
  const expected = 'Basic ' + Buffer.from(USER + ':' + PASS).toString('base64');
  assert.strictEqual(rec.calls[0].headers.Authorization, expected);
});

test('B1-ts-client：health 走 GET /echo（非 JSON 也判就绪）', async () => {
  const rec = makeRecorder(() => ({ status: 200, headers: {}, body: 'MatriX.152\n' }));
  const c = mod.createTorrserverClient({
    baseUrl: BASE, authUser: USER, authPassword: PASS, transport: rec.transport,
  });
  const r = await c.health();
  assert.deepStrictEqual(plain(r), { ok: true, data: { version: 'MatriX.152' } });
  assert.strictEqual(rec.calls[0].method, 'GET');
  assert.strictEqual(rec.calls[0].path, '/echo');
});

test('B1-ts-client：health 非 2xx 归一 HTTP_<status>', async () => {
  const rec = makeRecorder(() => ({ status: 503, headers: {}, body: 'down' }));
  const c = mod.createTorrserverClient({
    baseUrl: BASE, authUser: USER, authPassword: PASS, transport: rec.transport,
  });
  assert.deepStrictEqual(plain(await c.health()), { ok: false, error: 'HTTP_503' });
});

test('B1-ts-client：非 2xx / 非法 JSON / 传输异常归一且不泄漏上下文', async () => {
  const cases = [
    [() => ({ status: 401, headers: {}, body: 'nope' }), { ok: false, error: 'HTTP_401' }],
    [() => ({ status: 200, headers: {}, body: '<html>' }), { ok: false, error: 'TORRSERVER_INVALID_JSON' }],
    [() => Promise.reject(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })), { ok: false, error: 'TORRSERVER_TIMEOUT' }],
    [() => Promise.reject({ code: 'ECONNREFUSED', message: 'connect ECONNREFUSED 127.0.0.1:45678' }), { ok: false, error: 'TORRSERVER_CONNECT_REFUSED' }],
    [() => Promise.reject(new Error('boom ' + USER + ' ' + PASS + ' ' + BASE)), { ok: false, error: 'TORRSERVER_REQUEST_FAILED' }],
  ];
  for (const [handler, want] of cases) {
    const rec = makeRecorder(handler);
    const c = mod.createTorrserverClient({
      baseUrl: BASE, authUser: USER, authPassword: PASS, transport: rec.transport,
    });
    const r = await c.list();
    assert.deepStrictEqual(plain(r), want);
    const flat = JSON.stringify(r);
    assert.strictEqual(flat.includes(BASE), false, '错误不得含 baseUrl');
    assert.strictEqual(flat.includes(PASS), false, '错误不得含口令');
    assert.strictEqual(flat.includes(USER), false, '错误不得含用户名');
  }
});

test('B1-ts-client：list/info/stats 的请求形态与归一', async () => {
  const status = {
    title: 'T', hash: 'ab'.repeat(20), stat: 3, stat_string: 'Torrent working',
    torrent_size: 1000, loaded_size: 400, preloaded_bytes: 10, preload_size: 50,
    download_speed: 2 * 1024 * 1024, upload_speed: 0, connected_seeders: 2, total_peers: 5,
    file_stats: [{ id: 1, path: 'a.mkv', length: 900 }, { id: 2, path: 'b.nfo', length: 5 }],
  };
  const rec = makeRecorder((opts) => {
    if (opts.path.startsWith('/stream')) return jsonRes(200, status);
    if (opts.body && opts.body.includes('"action":"get"')) return jsonRes(200, status);
    return jsonRes(200, [status]);
  });
  const c = mod.createTorrserverClient({
    baseUrl: BASE, authUser: USER, authPassword: PASS, transport: rec.transport,
  });
  const lr = await c.list();
  assert.deepStrictEqual(plain(lr.data[0].files), [
    { id: 1, index: 1, name: 'a.mkv', path: 'a.mkv', size: 900 },
    { id: 2, index: 2, name: 'b.nfo', path: 'b.nfo', size: 5 },
  ]);
  assert.strictEqual(lr.data[0].fileCount, 2);
  assert.strictEqual(lr.data[0].seeders, 2);
  const ir = await c.info('ab'.repeat(20));
  assert.strictEqual(ir.ok, true);
  assert.strictEqual(rec.calls[1].body, JSON.stringify({ action: 'get', hash: 'ab'.repeat(20) }));
  const sr = await c.stats('ab'.repeat(20));
  assert.strictEqual(sr.ok, true);
  assert.strictEqual(rec.calls[2].method, 'GET');
  assert.ok(rec.calls[2].path.startsWith('/stream?'), rec.calls[2].path);
  assert.ok(rec.calls[2].path.includes('stat=1'), rec.calls[2].path);
  // 速率换算口径（bytes/s → MiB/s，待实测复核）
  assert.strictEqual(lr.data[0].dlRateMbps, 2);
});

test('B1-ts-client：add 请求体与空 link 参数错误', async () => {
  const rec = makeRecorder(() => jsonRes(200, { hash: 'cd'.repeat(20), title: 'x', stat: 1 }));
  const c = mod.createTorrserverClient({
    baseUrl: BASE, authUser: USER, authPassword: PASS, transport: rec.transport,
  });
  const r = await c.add(MAGNET, { title: 'nm', saveToDb: true });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.data.hash, 'cd'.repeat(20));
  assert.strictEqual(rec.calls[0].body, JSON.stringify({
    action: 'add', link: MAGNET, title: 'nm', save_to_db: true,
  }));
  const bad = await c.add('   ');
  assert.deepStrictEqual(plain(bad), { ok: false, error: 'TORRSERVER_INVALID_LINK' });
  assert.strictEqual(rec.calls.length, 1, '非法输入不应发请求');
});

test('B1-ts-client：set/rem/drop/wipe/settings 端点映射', async () => {
  const rec = makeRecorder(() => jsonRes(200, { DisableUpload: false }));
  const c = mod.createTorrserverClient({
    baseUrl: BASE, authUser: USER, authPassword: PASS, transport: rec.transport,
  });
  await c.set('h1', { title: 'n', poster: 'p', category: 'movie', data: 'd' });
  // B3 评审返修：remove 按 deleteFiles 映射 action——true→rem，false/缺省→drop
  await c.remove('h1', { deleteFiles: true });
  await c.remove('h1', { deleteFiles: false });
  await c.drop('h1');
  await c.wipe();
  await c.settingsGet();
  await c.settingsSet({ CacheSize: 1 });
  const bodies = rec.calls.map((x) => x.body);
  assert.strictEqual(bodies[0], JSON.stringify({ action: 'set', hash: 'h1', title: 'n', poster: 'p', category: 'movie', data: 'd' }));
  assert.strictEqual(bodies[1], JSON.stringify({ action: 'rem', hash: 'h1' }));
  assert.strictEqual(bodies[2], JSON.stringify({ action: 'drop', hash: 'h1' }));
  assert.strictEqual(bodies[3], JSON.stringify({ action: 'drop', hash: 'h1' }));
  assert.strictEqual(bodies[4], JSON.stringify({ action: 'wipe' }));
  assert.strictEqual(bodies[5], JSON.stringify({ action: 'get' }));
  // 实测 MatriX.152 设置为整体替换，客户端默认先 GET 合并再写回
  assert.strictEqual(bodies[6], JSON.stringify({ action: 'get' }));
  assert.strictEqual(bodies[7], JSON.stringify({ action: 'set', sets: { DisableUpload: false, CacheSize: 1 } }));
  assert.strictEqual(rec.calls[7].method, 'POST');
  const bad = await c.settingsSet(null);
  assert.deepStrictEqual(plain(bad), { ok: false, error: 'TORRSERVER_INVALID_ARGUMENT' });
  // replace:true 直接整体写，不做读-合并
  const rec2 = makeRecorder(() => jsonRes(200, {}));
  const c2 = mod.createTorrserverClient({ baseUrl: BASE, authUser: USER, authPassword: PASS, transport: rec2.transport });
  await c2.settingsSet({ CacheSize: 2 }, { replace: true });
  assert.strictEqual(rec2.calls.length, 1);
  assert.strictEqual(rec2.calls[0].body, JSON.stringify({ action: 'set', sets: { CacheSize: 2 } }));
});

test('B1-ts-client：streamUrl 含凭据，redactedStreamUrl 不含任何凭据', () => {
  const c = mod.createTorrserverClient({ baseUrl: BASE, authUser: USER, authPassword: PASS });
  const full = c.streamUrl(MAGNET, 2);
  assert.ok(full.includes('alice:p%40ss%3Aw%2Frd@127.0.0.1:45678'), full);
  assert.ok(full.includes('/stream?'), full);
  assert.ok(full.includes('index=2'), full);
  assert.ok(full.includes('play=1'), full);
  assert.ok(full.includes('link=magnet%3A'), full);
  const red = c.redactedStreamUrl(MAGNET, 2);
  assert.strictEqual(red.includes(USER), false);
  assert.strictEqual(red.includes(PASS), false);
  assert.strictEqual(red.includes('@'), false);
  assert.strictEqual(c.redactedBaseUrl(), BASE);
  assert.strictEqual(c.authHeader().startsWith('Basic '), true);
});

test('B1-ts-client：streamRangeHeader 支持显式与 suffix（spike 实测）', () => {
  assert.strictEqual(mod.streamRangeHeader(0, 99), 'bytes=0-99');
  assert.strictEqual(mod.streamRangeHeader(1024), 'bytes=-1024', 'suffix range 实测可用');
  assert.throws(() => mod.streamRangeHeader(-1, 99), /TORRSERVER_INVALID_RANGE/);
  assert.throws(() => mod.streamRangeHeader(10, 9), /TORRSERVER_INVALID_RANGE/);
  assert.throws(() => mod.streamRangeHeader(0), /TORRSERVER_INVALID_RANGE/);
});
