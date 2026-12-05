'use strict';
/**
 * 「长城」Batch 6：协议适配器安全修复契约测。
 * ----------------------------------------------------------------------------
 * 覆盖计划 Batch 6 完成标准：
 *   1. 3xx 跳转不再无限递归（有上限），且跨 host 跳转剥离敏感头（凭据不外泄）；
 *      同源相对/绝对跳转保留原有鉴权头；
 *   2. Emby itemId/base 解析对 GUID 形 id 正确，url 仅为 origin 时明确报错而非把端口当 itemId；
 *   3. 「无消费者」处置结论：模块保留，但 video-config.protocols.*.enabled 在 IPC 层真正生效
 *      （禁用即 {ok:false,error:'PROTOCOL_DISABLED'}，不触达适配器）；
 *   4. 与 Batch 5 的发送方校验兼容：handle() 前置校验不被绕过。
 *
 * 手法：vm 载入 desktop/protocol-adapters.js 源码 + 假 http/https；ipc-video 用假 electron/控制器。
 * 运行：node --test tests/changcheng-batch6-protocol-adapters.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const ROOT = path.join(__dirname, '..');

// ---------------------------------------------------------------------------
// protocol-adapters 加载 harness（假 http/https，按 URL 决定响应）
// ---------------------------------------------------------------------------

/**
 * responders: Array<{ match: (options) => boolean, status, headers, body }>
 * 依次消费；用完后默认 404。记录全部请求 options 到 requests。
 */
function loadAdapters(responders, cfg) {
  const src = fs.readFileSync(path.join(ROOT, 'desktop', 'protocol-adapters.js'), 'utf8');
  const requests = [];
  let idx = 0;

  function makeRes(status, headers, body) {
    const res = new EventEmitter();
    res.statusCode = status;
    res.headers = headers || {};
    res.setEncoding = () => {};
    setImmediate(() => {
      if (body) res.emit('data', body);
      res.emit('end');
    });
    return res;
  }

  function makeMod() {
    return {
      request(options, cb) {
        requests.push(options);
        const r = responders[idx++] || { status: 404, headers: {}, body: '' };
        const req = new EventEmitter();
        req.setTimeout = () => {};
        // 记录实际写入的正文，便于断言跨 host 跳转未携带 body
        req.write = (chunk) => { options.__sentBody = (options.__sentBody || '') + String(chunk); return true; };
        req.destroy = () => {};
        req.end = () => {};
        setImmediate(() => cb(makeRes(r.status, r.headers, r.body)));
        return req;
      },
    };
  }

  const fakeHttp = makeMod();
  const fakeHttps = makeMod();
  const stubs = {
    http: fakeHttp,
    https: fakeHttps,
    fs: require('node:fs'),
    path: require('node:path'),
  };
  const sandbox = {
    require: (id) => stubs[id] || {},
    module: { exports: {} },
    __dirname: path.join(ROOT, 'desktop'),
    console,
    // vm 上下文不自带宿主全局，协议适配层用 URL 解析地址
    URL,
    URLSearchParams,
  };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: 'protocol-adapters.js' });
  const adapters = sandbox.module.exports;
  if (cfg) adapters.setConfig(cfg);
  return { adapters, requests };
}

const JSON_HEADERS = { 'Content-Type': 'application/json' };

// ---------------------------------------------------------------------------
// 1. 3xx 跳转：敏感头与次数上限
// ---------------------------------------------------------------------------

test('Batch6：跨 host 302 跳转剥离 Authorization 等敏感头，其余头保留', async () => {
  const { adapters, requests } = loadAdapters([
    { status: 302, headers: { location: 'http://evil.example/steal' }, body: '' },
    { status: 200, headers: JSON_HEADERS, body: JSON.stringify({ code: 200, data: { name: 'a.mp4', raw_url: 'http://cdn/a.mp4' } }) },
  ]);
  const r = await adapters.alist.resolve('http://alist.local/d/a.mp4', 'secret-token');
  assert.ok(r && r.url, '应正常解析');
  assert.strictEqual(requests.length, 2, '应发生一次跳转');
  assert.strictEqual(requests[0].headers.Authorization, 'secret-token', '首跳携带鉴权');
  assert.strictEqual(requests[1].headers.Authorization, undefined, '跨 host 跳转不得转发 Authorization');
  assert.ok(requests[1].headers['User-Agent'], '非敏感头（User-Agent）应保留');
  assert.ok(requests[1].headers['Content-Type'], '非敏感头（Content-Type）应保留');
  // P1：POST 鉴权正文不得随跨 host 302 外泄——降级为 GET 且不携带 body
  assert.strictEqual(requests[1].method, 'GET', '302 跨 host 应降级为 GET');
  assert.strictEqual(requests[1].__sentBody, undefined, '302 跨 host 不得携带 body（凭据不得外泄）');
});

test('Batch6：X-Emby-Token / x-emby-authorization 等敏感头同样跨 host 剥离', async () => {
  const { adapters, requests } = loadAdapters([
    { status: 301, headers: { location: 'https://other.example/x' }, body: '' },
    { status: 200, headers: JSON_HEADERS, body: JSON.stringify({ code: 200, data: { name: 'a.mp4', raw_url: 'http://cdn/a.mp4' } }) },
  ]);
  await adapters.alist.resolve('http://alist.local/d/a.mp4', 'tok');
  const sent = requests[1].headers;
  for (const h of ['authorization', 'proxy-authorization', 'cookie', 'x-emby-token', 'x-emby-authorization', 'token']) {
    assert.strictEqual(sent[h], undefined, '敏感头应被剥离：' + h);
  }
});

test('Batch6：同源 302（相对 Location）保留鉴权头且路径解析正确', async () => {
  const { adapters, requests } = loadAdapters([
    { status: 302, headers: { location: '/api/fs/get2' }, body: '' },
    { status: 200, headers: JSON_HEADERS, body: JSON.stringify({ code: 200, data: { name: 'a.mp4', raw_url: 'http://cdn/a.mp4' } }) },
  ]);
  await adapters.alist.resolve('http://alist.local/d/a.mp4', 'tok');
  assert.strictEqual(requests.length, 2);
  assert.strictEqual(requests[1].path, '/api/fs/get2', '相对 Location 应基于当前 origin 解析');
  assert.strictEqual(requests[1].headers.Authorization, 'tok', '同源跳转应保留鉴权');
  // 同源跳转行为保持不变：method 与 body 均保留
  assert.strictEqual(requests[1].method, 'POST');
  assert.ok(requests[1].__sentBody && requests[1].__sentBody.indexOf('password') >= 0, '同源跳转应保留请求正文');
});

test('Batch6：跳转次数超上限即拒绝，不再无限递归', async () => {
  const chain = [];
  for (let i = 0; i < 8; i++) chain.push({ status: 302, headers: { location: 'http://alist.local/next' + i }, body: '' });
  const { adapters, requests } = loadAdapters(chain, { network: { maxRedirects: 2 } });
  await assert.rejects(
    () => adapters.alist.resolve('http://alist.local/d/a.mp4', 'tok'),
    /redirects exceeded/i,
  );
  assert.strictEqual(requests.length, 3, '初始 + 允许的 2 次跳转后必须停止');
});

test('Batch6：默认上限为 5（未配置 maxRedirects 时）', async () => {
  const chain = [];
  for (let i = 0; i < 10; i++) chain.push({ status: 302, headers: { location: 'http://alist.local/n' + i }, body: '' });
  const { adapters, requests } = loadAdapters(chain);
  await assert.rejects(() => adapters.alist.resolve('http://alist.local/d/a.mp4', 'tok'), /redirects exceeded/i);
  assert.strictEqual(requests.length, 6, '默认允许 5 次跳转');
});

test('Batch6：跨 host 307 保留 method 但同样丢弃 body（防正文凭据外泄）', async () => {
  const { adapters, requests } = loadAdapters([
    { status: 307, headers: { location: 'http://evil.example/x' }, body: '' },
    { status: 200, headers: JSON_HEADERS, body: JSON.stringify({ code: 200, data: { name: 'a.mp4', raw_url: 'http://cdn/a.mp4' } }) },
  ]);
  await adapters.alist.resolve('http://alist.local/d/a.mp4', 'tok');
  assert.strictEqual(requests[1].method, 'POST', '307 语义应保留 method');
  assert.strictEqual(requests[1].__sentBody, undefined, '跨 host 跳转不得携带 body');
});

test('Batch6：maxRedirects 非法值回退默认，不静默旁路上限', async () => {
  const chain = [];
  for (let i = 0; i < 10; i++) chain.push({ status: 302, headers: { location: 'http://alist.local/n' + i }, body: '' });
  const { adapters, requests } = loadAdapters(chain, { network: { maxRedirects: 'abc' } });
  await assert.rejects(() => adapters.alist.resolve('http://alist.local/d/a.mp4', 'tok'), /redirects exceeded/i);
  assert.strictEqual(requests.length, 6, '字符串值应回退默认 5');

  const chain2 = [];
  for (let i = 0; i < 10; i++) chain2.push({ status: 302, headers: { location: 'http://alist.local/m' + i }, body: '' });
  const r2 = loadAdapters(chain2, { network: { maxRedirects: 0 } });
  await assert.rejects(() => r2.adapters.alist.resolve('http://alist.local/d/a.mp4', 'tok'), /redirects exceeded/i);
  assert.strictEqual(r2.requests.length, 6, '非正数应回退默认 5');
});

// ---------------------------------------------------------------------------
// 2. Emby itemId / base 解析
// ---------------------------------------------------------------------------

const EMBY_AUTH = JSON.stringify({ AccessToken: 'tok-1', User: { Id: 'user-1' } });
const EMBY_ITEM = JSON.stringify({ Name: '演示片', MediaSources: [{ Id: 'ms-1', Container: 'mp4', RunTimeTicks: 100000000 }] });

test('Batch6：GUID 形 itemId 不被 \\w 正则裁断，鉴权与 Items 地址均正确', async () => {
  const { adapters, requests } = loadAdapters([
    { status: 200, headers: JSON_HEADERS, body: EMBY_AUTH },
    { status: 200, headers: JSON_HEADERS, body: EMBY_ITEM },
  ]);
  const guid = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';
  // url 约定：{origin}[/{子路径}]/{itemId}
  const r = await adapters.emby.resolve('http://emby.local:8096/' + guid, { username: 'u', password: 'p' });
  assert.strictEqual(requests[0].path, '/Users/AuthenticateByName');
  assert.strictEqual(requests[0].port, '8096');
  assert.strictEqual(requests[1].path, '/Items/' + guid, 'itemId 必须完整（含连字符）');
  assert.ok(r.url.indexOf('/Videos/' + guid + '/stream.mp4') >= 0, '播放地址应使用完整 itemId：' + r.url);
  assert.ok(r.url.indexOf('api_key=tok-1') >= 0, '播放地址应携带 token');
  assert.strictEqual(r.durationSec, 10);
});

test('Batch6：带子路径前缀时 base 保留前缀、itemId 仍完整', async () => {
  const { adapters, requests } = loadAdapters([
    { status: 200, headers: JSON_HEADERS, body: EMBY_AUTH },
    { status: 200, headers: JSON_HEADERS, body: EMBY_ITEM },
  ]);
  const guid = 'abc-def-123';
  await adapters.emby.resolve('http://emby.local:8096/emby/' + guid, { username: 'u', password: 'p' });
  assert.strictEqual(requests[0].path, '/emby/Users/AuthenticateByName', '前缀应保留在 base');
  assert.strictEqual(requests[1].path, '/emby/Items/' + guid);
});

test('Batch6：url 仅为 origin 时报「缺少 itemId」，不得把端口号当 itemId', async () => {
  const { adapters, requests } = loadAdapters([]);
  await assert.rejects(
    () => adapters.emby.resolve('http://emby.local:8096', { username: 'u', password: 'p' }),
    /itemId/i,
  );
  assert.strictEqual(requests.length, 0, '缺 itemId 应在发请求前失败');
});

test('Batch6：url 以斜杠结尾时不影响解析', async () => {
  const { adapters, requests } = loadAdapters([
    { status: 200, headers: JSON_HEADERS, body: EMBY_AUTH },
    { status: 200, headers: JSON_HEADERS, body: EMBY_ITEM },
  ]);
  await adapters.emby.resolve('http://emby.local:8096/abcd/', { username: 'u', password: 'p' });
  assert.strictEqual(requests[1].path, '/Items/abcd');
});

// ---------------------------------------------------------------------------
// 3. enabled 门禁（video-config.protocols.*）+ Batch 5 发送方校验兼容
// ---------------------------------------------------------------------------

function loadIpcVideo(opts) {
  const o = opts || {};
  const src = fs.readFileSync(path.join(ROOT, 'desktop', 'ipc-video.js'), 'utf8');
  const handlers = {};
  const adapterCalls = [];
  const adapterStub = {};
  for (const name of ['emby', 'alist', 'aliyun', 'webdav']) {
    adapterStub[name] = { resolve: (...a) => { adapterCalls.push([name, ...a]); return Promise.resolve({ url: 'ok' }); } };
  }
  const stubs = {
    electron: { ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } } },
    './mpv-controller': { setConfig: () => {}, setEventBroadcast: () => {}, createPlayer: () => Promise.resolve({}), destroyPlayer: () => Promise.resolve(true), command: () => Promise.resolve({}), getProperty: () => Promise.resolve(0), setProperty: () => Promise.resolve({}), seek: () => Promise.resolve({}), stopAndClean: () => Promise.resolve({}), resolveMpvAssets: () => ({}), listPlayers: () => [], createOverlay: () => Promise.resolve({}), destroyOverlay: () => Promise.resolve(true), setOverlayRect: () => true },
    './download-manager': { setConfig: () => {}, start: () => Promise.resolve(), addTorrent: () => Promise.resolve({}), listTorrents: () => Promise.resolve([]), getTorrentFiles: () => Promise.resolve([]), deleteTorrent: () => Promise.resolve(true), getProgress: () => Promise.resolve({}) },
    './ffprobe': { setConfig: () => {}, probe: () => Promise.resolve({}) },
    './video-config': { get: () => o.config || { mpv: {} } },
    './protocol-adapters': adapterStub,
  };
  const sandbox = { require: (id) => stubs[id] || {}, console, module: { exports: {} }, __dirname: path.join(ROOT, 'desktop') };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: 'ipc-video.js' });
  sandbox.module.exports.initIpc(o.initOptions || {});
  return { handlers, adapterCalls };
}

const PROTOCOL_CHANNELS = {
  emby: 'stellaflix-video:protocol-resolve-emby',
  alist: 'stellaflix-video:protocol-resolve-alist',
  aliyun: 'stellaflix-video:protocol-resolve-aliyun',
  webdav: 'stellaflix-video:protocol-resolve-webdav',
};

test('Batch6：protocols.*.enabled=false 时对应 IPC 返回 PROTOCOL_DISABLED 且不触达适配器', async () => {
  const { handlers, adapterCalls } = loadIpcVideo({ config: { mpv: {}, protocols: { emby: false } } });
  const r = await handlers[PROTOCOL_CHANNELS.emby]({}, { url: 'http://x/1', creds: {} });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(r)), { ok: false, error: 'PROTOCOL_DISABLED' });
  assert.strictEqual(adapterCalls.length, 0, '禁用时不得调用适配器');
});

test('Batch6：未配置 protocols（旧配置/测试桩）时保持放行，兼容既有行为', async () => {
  const { handlers, adapterCalls } = loadIpcVideo({ config: { mpv: {} } });
  const r = await handlers[PROTOCOL_CHANNELS.alist]({}, { url: 'http://x/d/a.mp4', token: 't' });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(adapterCalls.length, 1);
  assert.strictEqual(adapterCalls[0][0], 'alist');
});

test('Batch6：enabled=true 显式放行', async () => {
  const { handlers, adapterCalls } = loadIpcVideo({ config: { mpv: {}, protocols: { webdav: true } } });
  const r = await handlers[PROTOCOL_CHANNELS.webdav]({}, { url: 'http://x/a.mkv', creds: {} });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(adapterCalls.length, 1);
});

test('Batch6：门禁在 handle() 发送方校验之后生效（不绕过 Batch 5 校验）', async () => {
  const env = makeTrustEnv();
  const { handlers, adapterCalls } = loadIpcVideo({
    config: { mpv: {}, protocols: { emby: false } },
    initOptions: { isTrustedSender: env.checker },
  });
  const denied = await handlers[PROTOCOL_CHANNELS.emby](env.forgedSubframe(), { url: 'http://x/1', creds: {} });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(denied)), { ok: false, error: 'UNTRUSTED_SENDER' });
  assert.strictEqual(adapterCalls.length, 0);
});

/** 复刻 main.js isTrustedMainWindowIpc 语义的可信判定器。 */
function makeTrustEnv() {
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
  return { checker, forgedSubframe: () => ({ sender: winContents, senderFrame: { url: 'https://evil.example/x.html', parent: {} } }) };
}

// ---------------------------------------------------------------------------
// 4. 静态契约：四个处理器都已接门禁；配置项仍存在且被读取
// ---------------------------------------------------------------------------

test('Batch6 静态契约：ipc-video 四个协议处理器均检查 enabled 门禁', () => {
  const src = fs.readFileSync(path.join(ROOT, 'desktop', 'ipc-video.js'), 'utf8');
  for (const name of ['emby', 'alist', 'aliyun', 'webdav']) {
    assert.ok(src.indexOf("protocolEnabled('" + name + "')") >= 0, '处理器未接门禁：' + name);
  }
});

test('Batch6 静态契约：video-config 仍输出 protocols（门禁数据源）', () => {
  const src = fs.readFileSync(path.join(ROOT, 'desktop', 'video-config.js'), 'utf8');
  assert.ok(/protocols:\s*\{/.test(src), 'video-config 应保留 protocols 输出');
  // 门禁数据源必须与 ipc-video 的 protocolEnabled(...) 检查项一致（含 aliyun，
  // 否则 aliyun 禁用开关永远无效——Batch 6 reviewer P2）
  for (const name of ['emby', 'jellyfin', 'alist', 'aliyun', 'webdav']) {
    assert.ok(src.indexOf(name + ':') >= 0, '缺少协议配置项：' + name);
  }
});
