'use strict';
/**
 * 「长城·余烬」Batch E2：协议适配器收口 + Job Object 守卫 契约测。
 * ----------------------------------------------------------------------------
 * 覆盖 Batch E2 完成标准：
 *   1. 重定向 Location 仅允许 http:/https: scheme，file:/ftp:/gopher:/data: 等一律拒绝，
 *      且错误信息不含原始 URL；
 *   2. 敏感头清单扩充 sign/signature/x-signature/x-amz- 前缀/x-alist-token/x-alipan-token，
 *      跨 host 跳转全部剥离，同 host 跳转保留（同源不构成外泄）；
 *   3. 响应体累积加上限 network.maxResponseBytes（默认 2 MiB），超限 req.destroy + reject，
 *      非法配置值回退默认；
 *   4. desktop/download-manager.js:119 的 jobObject.assign 守卫：require 桩返回 {} 时
 *      start() 不得因 TypeError 失败（vm 沙盒注入 ./win32-job-object 桩）。
 *
 * 手法：vm 载入 desktop/protocol-adapters.js（追加仅测试用导出尾注）+ 假 http/https；
 *       vm 载入 desktop/download-manager.js + 全桩依赖。
 * 运行：node --test tests/changcheng-yujin-protocol-hardening.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const ROOT = path.join(__dirname, '..');

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// ---------------------------------------------------------------------------
// protocol-adapters 加载 harness（假 http/https）
// ---------------------------------------------------------------------------

/**
 * responders: Array<{ status, headers, body | chunks, destroySpy? }>
 * body 为字符串时一次 data 事件发完；chunks 为数组时逐块发送（用于累积上限断言）。
 * 记录全部请求 options 到 requests；每次 req.destroy 记入 destroyedReqs。
 */
function loadAdapters(responders, cfg) {
  const src = fs.readFileSync(path.join(ROOT, 'desktop', 'protocol-adapters.js'), 'utf8');
  // 仅测试用：把内部函数挂到 module.exports，不改动生产文件本身
  const epilogue = '\n;module.exports.__internals = { httpRequest, isSensitiveHeader, resolveMaxResponseBytes, DEFAULT_MAX_RESPONSE_BYTES, DEFAULT_MAX_REDIRECTS };';
  const requests = [];
  const destroyedReqs = [];
  let idx = 0;

  function makeRes(r) {
    const res = new EventEmitter();
    res.statusCode = r.status;
    res.headers = r.headers || {};
    res.setEncoding = () => {};
    res.resume = () => {};
    res.destroyed = false;
    res.destroy = () => { res.destroyed = true; };
    setImmediate(() => {
      const chunks = Array.isArray(r.chunks) ? r.chunks : (r.body ? [r.body] : []);
      for (const c of chunks) res.emit('data', c);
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
        req.write = (chunk) => { options.__sentBody = (options.__sentBody || '') + String(chunk); return true; };
        req.destroy = () => { req.destroyed = true; destroyedReqs.push(req); };
        req.end = () => {};
        setImmediate(() => cb(makeRes(r)));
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
    URL,
    URLSearchParams,
  };
  vm.createContext(sandbox);
  vm.runInContext(src + epilogue, sandbox, { filename: 'protocol-adapters.js' });
  const adapters = sandbox.module.exports;
  if (cfg) adapters.setConfig(cfg);
  return { adapters, requests, destroyedReqs };
}

const JSON_HEADERS = { 'Content-Type': 'application/json' };

// ---------------------------------------------------------------------------
// 1. 重定向 scheme 门禁
// ---------------------------------------------------------------------------

test('E2：非 http(s) 重定向一律拒绝，且不跟进、错误信息不含原始 URL', async () => {
  const badLocations = [
    'file:///C:/secret/media.mp4',
    'ftp://evil.example/media.mp4',
    'gopher://evil.example/1/media.mp4',
    'data:text/plain;base64,c2VjcmV0',
  ];
  for (const loc of badLocations) {
    const { adapters, requests } = loadAdapters([
      { status: 302, headers: { location: loc }, body: '' },
      { status: 200, headers: JSON_HEADERS, body: '{}' },
    ]);
    await assert.rejects(
      () => adapters.alist.resolve('http://alist.local/d/a.mp4', 'tok'),
      (err) => {
        assert.match(err.message, /unsupported redirect scheme/i);
        assert.ok(err.message.indexOf(loc) < 0, '错误信息不得包含原始 URL：' + err.message);
        return true;
      },
    );
    assert.strictEqual(requests.length, 1, '被拒后不得继续跟进：' + loc);
  }
});

test('E2：相对/绝对 http(s) 重定向仍正常放行（scheme 门禁不误伤）', async () => {
  const { adapters, requests } = loadAdapters([
    { status: 302, headers: { location: 'https://cdn.example/a.mp4' }, body: '' },
    { status: 200, headers: JSON_HEADERS, body: JSON.stringify({ code: 200, data: { name: 'a.mp4', raw_url: 'http://cdn/a.mp4' } }) },
  ]);
  const r = await adapters.alist.resolve('http://alist.local/d/a.mp4', 'tok');
  assert.ok(r && r.url, '应正常解析');
  assert.strictEqual(requests.length, 2);
});

// ---------------------------------------------------------------------------
// 2. 敏感头扩充与跨 host 剥离
// ---------------------------------------------------------------------------

test('E2：跨 host 跳转剥离扩充后的敏感头（sign/x-amz-*/alist/alipan 等），保留普通头', async () => {
  const { adapters, requests } = loadAdapters([
    { status: 302, headers: { location: 'http://evil.example/steal' }, body: '' },
    { status: 200, headers: {}, body: '{"ok":true}' },
  ]);
  const sent0 = {
    'Authorization': 'Bearer a',
    'sign': 's1', 'signature': 's2', 'x-signature': 's3',
    'x-amz-security-token': 'aws-session', 'x-amz-date': '2026-12-06T00:00:00Z',
    'x-amz-content-sha256': 'abc', 'x-alist-token': 'alist-tok', 'x-alipan-token': 'alipan-tok',
    'x-emby-token': 'emby-tok',
    'X-Custom-Keep': 'yes',
  };
  await adapters.__internals.httpRequest('http://alist.local/api', { method: 'POST', headers: sent0, body: 'x=1' });
  assert.strictEqual(requests.length, 2, '应发生一次跳转');
  const sent1 = requests[1].headers;
  for (const h of Object.keys(sent0)) {
    if (h === 'X-Custom-Keep') continue;
    assert.strictEqual(sent1[h], undefined, '跨 host 不得转发敏感头：' + h);
  }
  assert.strictEqual(sent1['X-Custom-Keep'], 'yes', '非敏感头应保留');
  assert.ok(sent1['User-Agent'], 'User-Agent 应保留');
});

test('E2：同 host 跳转保留敏感头（同源重定向不构成外泄，行为不回退）', async () => {
  const { adapters, requests } = loadAdapters([
    { status: 302, headers: { location: '/api/fs/get2' }, body: '' },
    { status: 200, headers: JSON_HEADERS, body: JSON.stringify({ code: 200, data: { name: 'a.mp4', raw_url: 'http://cdn/a.mp4' } }) },
  ]);
  await adapters.alist.resolve('http://alist.local/d/a.mp4', 'tok');
  assert.strictEqual(requests[1].headers.Authorization, 'tok', '同源跳转应保留鉴权');
  assert.strictEqual(requests[1].method, 'POST', '同源跳转保持方法');
});

test('E2：多跳（a→b→c）跨 host 敏感头全程剥离且普通头保留', async () => {
  const { adapters, requests } = loadAdapters([
    { status: 302, headers: { location: 'http://b.example/x' }, body: '' },
    { status: 302, headers: { location: 'http://c.example/y' }, body: '' },
    { status: 200, headers: {}, body: '{"ok":true}' },
  ]);
  const sent = { 'Authorization': 'Bearer a', 'sign': 's1', 'x-amz-date': 'd', 'X-Custom-Keep': 'yes' };
  await adapters.__internals.httpRequest('http://a.example/api', { method: 'GET', headers: sent });
  assert.strictEqual(requests.length, 3, '应发生两次跳转');
  for (let i = 1; i < requests.length; i++) {
    assert.strictEqual(requests[i].headers.Authorization, undefined, `第 ${i} 跳不得带 Authorization`);
    assert.strictEqual(requests[i].headers.sign, undefined, `第 ${i} 跳不得带 sign`);
    assert.strictEqual(requests[i].headers['x-amz-date'], undefined, `第 ${i} 跳不得带 x-amz-date`);
    assert.strictEqual(requests[i].headers['X-Custom-Keep'], 'yes', `第 ${i} 跳应保留普通头`);
  }
});

test('E2：isSensitiveHeader 前缀规则（x-amz-* 命中，普通 x- 头不误杀）', () => {
  const { adapters } = loadAdapters([]);
  const s = adapters.__internals.isSensitiveHeader;
  for (const h of ['x-amz-security-token', 'X-AMZ-Date', 'x-amz-content-sha256']) {
    assert.strictEqual(s(h), true, '应判为敏感：' + h);
  }
  for (const h of ['x-amz', 'x-custom', 'content-type', '', null, undefined]) {
    assert.strictEqual(s(h), false, '不应误判为敏感：' + String(h));
  }
});

// ---------------------------------------------------------------------------
// 3. 响应体累积上限
// ---------------------------------------------------------------------------

test('E2：响应超过 maxResponseBytes 即 destroy + reject', async () => {
  const { adapters, requests, destroyedReqs } = loadAdapters(
    [{ status: 200, headers: {}, body: 'x'.repeat(11) }],
    { network: { maxResponseBytes: 10 } },
  );
  await assert.rejects(
    () => adapters.__internals.httpRequest('http://a.local/x'),
    /response too large/i,
  );
  assert.strictEqual(destroyedReqs.length, 1, '超限必须调用 req.destroy');
  assert.strictEqual(requests.length, 1);
});

test('E2：分块累积超限同样拒绝（第二块触发）', async () => {
  const { adapters, destroyedReqs } = loadAdapters(
    [{ status: 200, headers: {}, chunks: ['aaaaa', 'bbbbb'] }],
    { network: { maxResponseBytes: 7 } },
  );
  await assert.rejects(() => adapters.__internals.httpRequest('http://a.local/x'), /response too large/i);
  assert.strictEqual(destroyedReqs.length, 1);
});

test('E2：未超限时正常返回，边界值（等于上限）不误伤', async () => {
  const { adapters } = loadAdapters(
    [{ status: 200, headers: {}, body: '12345' }],
    { network: { maxResponseBytes: 5 } },
  );
  const r = await adapters.__internals.httpRequest('http://a.local/x');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body, '12345');
});

test('E2：maxResponseBytes 非法值回退默认 2 MiB（不静默旁路上限）', async () => {
  const big = 'x'.repeat(2 * 1024 * 1024 + 1);
  for (const bad of ['abc', 0, -1, Number.NaN]) {
    const { adapters } = loadAdapters([{ status: 200, headers: {}, body: big }], { network: { maxResponseBytes: bad } });
    await assert.rejects(() => adapters.__internals.httpRequest('http://a.local/x'), /response too large/i, '非法配置应回退默认：' + String(bad));
  }
  // 数值合法时按配置生效：小上限即可触发
  const small = loadAdapters([{ status: 200, headers: {}, body: 'x'.repeat(11) }], { network: { maxResponseBytes: 10 } });
  await assert.rejects(() => small.adapters.__internals.httpRequest('http://a.local/x'), /response too large/i);
});

test('E2：resolveMaxResponseBytes 规范化与默认常量', () => {
  const { adapters } = loadAdapters([]);
  const i = adapters.__internals;
  assert.strictEqual(i.DEFAULT_MAX_RESPONSE_BYTES, 2 * 1024 * 1024);
  assert.strictEqual(i.resolveMaxResponseBytes(undefined), 2 * 1024 * 1024);
  assert.strictEqual(i.resolveMaxResponseBytes(10), 10);
  assert.strictEqual(i.resolveMaxResponseBytes(10.9), 10);
  assert.strictEqual(i.resolveMaxResponseBytes('abc'), 2 * 1024 * 1024);
  assert.strictEqual(i.resolveMaxResponseBytes(0), 2 * 1024 * 1024);
});

// ---------------------------------------------------------------------------
// 4. download-manager Job Object 守卫（vm 沙盒 require 桩）
// ---------------------------------------------------------------------------

function loadDownloadManager(jobObjectStub, logs) {
  const src = fs.readFileSync(path.join(ROOT, 'desktop', 'download-manager.js'), 'utf8');
  const proc = new EventEmitter();
  proc.pid = 4321;
  proc.killed = false;
  proc.exitCode = null;
  proc.kill = () => {};

  const fakeReq = new EventEmitter();
  fakeReq.setTimeout = () => {};
  fakeReq.write = () => true;
  fakeReq.end = () => {};
  const fakeRes = new EventEmitter();
  fakeRes.statusCode = 200;
  fakeRes.headers = {};
  const fakeHttp = {
    request(opts, cb) {
      setImmediate(() => {
        cb(fakeRes);
        fakeRes.emit('data', '');
        fakeRes.emit('end');
      });
      return fakeReq;
    },
  };

  const stubs = {
    'child_process': { spawn: () => proc },
    'fs': { existsSync: () => true },
    'path': require('node:path'),
    'http': fakeHttp,
    './qbt-credential': {
      ensureReal: async () => {},
      applyStored: () => {},
      sessionHeaders: () => ({}),
      takeSession: () => {},
    },
    './win32-job-object': jobObjectStub,
  };
  const sandbox = {
    // 显式 undefined/null 桩必须原样返回，不能被 || {} 静默吞掉
    require: (id) => (Object.prototype.hasOwnProperty.call(stubs, id) ? stubs[id] : {}),
    module: { exports: {} },
    __dirname: path.join(ROOT, 'desktop'),
    console: { log: (...a) => { if (logs) logs.push(a.map(String).join(' ')); } },
    process,
    Buffer,
    setTimeout,
    clearTimeout,
  };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: 'download-manager.js' });
  const dm = sandbox.module.exports;
  dm.setConfig({
    qbt: { enabled: true, exePath: 'C:/qbt/qbittorrent.exe', port: 8080, username: 'admin', password: 'adminadmin' },
    mpv: { enableLogging: true },
    network: { timeout: 1000 },
  });
  return { dm, proc };
}

test('E2：win32-job-object 桩为 {}（无 assign）时 start() 不被 TypeError 拖垮', async () => {
  const logs = [];
  const { dm } = loadDownloadManager({}, logs);
  const p = dm.start();
  // 守卫缺失时 jobObject.assign 会在 Promise 执行体内同步抛 TypeError → start() 立即 reject
  const early = await Promise.race([
    p.then(() => 'resolved', (e) => 'rejected:' + e.message),
    sleep(200).then(() => 'pending'),
  ]);
  assert.strictEqual(early, 'pending', '缺少 assign 时不得让 start() 立即失败');
  assert.strictEqual(await p, true, '就绪轮询应正常完成');
  assert.ok(logs.some(l => l.indexOf('job object unavailable') >= 0), '应记录不可用告警：' + logs.join(' | '));
});

test('E2：assign 可用时照常纳入托管（守卫不误伤正常路径）', async () => {
  const calls = [];
  const { dm } = loadDownloadManager({
    assign: (pid) => { calls.push(pid); return Promise.resolve({ ok: true }); },
  });
  const r = await dm.start();
  assert.strictEqual(r, true);
  assert.ok(calls.indexOf(4321) >= 0, '应以子进程 pid 调用 assign');
});

/** start() 必须「先 pending（未同步失败），随后就绪轮询成功」——任何同步抛错都会让 early 变 rejected。 */
async function expectStartPendingThenOk(dm) {
  const p = dm.start();
  const early = await Promise.race([
    p.then(() => 'resolved', (e) => 'rejected:' + e.message),
    sleep(200).then(() => 'pending'),
  ]);
  assert.strictEqual(early, 'pending', 'start() 不得立即失败');
  assert.strictEqual(await p, true, '就绪轮询应正常完成');
}

test('E2：win32-job-object require 返回 undefined / null 时 start() 不 reject 且告警', async () => {
  for (const stub of [undefined, null]) {
    const logs = [];
    const { dm } = loadDownloadManager(stub, logs);
    await expectStartPendingThenOk(dm);
    assert.ok(logs.some(l => l.indexOf('job object unavailable') >= 0), '应记录不可用告警：' + logs.join(' | '));
  }
});

test('E2：assign 同步抛错只告警，不阻断 start()', async () => {
  const logs = [];
  const { dm } = loadDownloadManager({ assign: () => { throw new Error('boom'); } }, logs);
  await expectStartPendingThenOk(dm);
  assert.ok(logs.some(l => l.indexOf('job assign error pid=4321') >= 0), logs.join(' | '));
});

test('E2：assign 返回非 Promise（普通对象）不产生 .then 错误', async () => {
  const calls = [];
  const { dm } = loadDownloadManager({
    assign: (pid) => { calls.push(pid); return { ok: false, error: 'no-job-host' }; },
  }, []);
  await expectStartPendingThenOk(dm);
  assert.ok(calls.indexOf(4321) >= 0);
});

function deferredAssign() {
  const state = {};
  const stub = {
    assign: (pid) => {
      state.pid = pid;
      return new Promise((resolve, reject) => { state.resolve = resolve; state.reject = reject; });
    },
  };
  return { stub, state };
}

test('E2：assign promise 在 _proc 被 exit 置空后才 settle —— 不 TypeError、无 unhandledRejection', async () => {
  for (const mode of ['resolve', 'reject']) {
    const logs = [];
    const { stub, state } = deferredAssign();
    const { dm, proc } = loadDownloadManager(stub, logs);
    const unhandled = [];
    const onUnhandled = (reason) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      const p = dm.start();
      const early = await Promise.race([
        p.then(() => 'resolved', (e) => 'rejected:' + e.message),
        sleep(200).then(() => 'pending'),
      ]);
      assert.strictEqual(early, 'pending');
      proc.emit('exit', 0); // 模拟 qbt 退出：模块内 _proc 置空
      if (mode === 'resolve') state.resolve({ ok: false, error: 'late-assign' });
      else state.reject(new Error('late-boom'));
      assert.strictEqual(await p, true, 'assign 延迟 settle 不得影响就绪轮询');
      await sleep(80); // 给潜在 unhandledRejection 留冒泡窗口
      assert.strictEqual(unhandled.length, 0, '不得出现 unhandledRejection：' + unhandled.map(String).join(','));
      const want = mode === 'resolve' ? 'job assign failed pid=4321' : 'job assign error pid=4321';
      assert.ok(logs.some(l => l.indexOf(want) >= 0), '回调须使用局部 pid：' + logs.join(' | '));
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  }
});
