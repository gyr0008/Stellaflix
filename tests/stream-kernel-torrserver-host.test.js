'use strict';

/**
 * 六期 B1：stream-kernel/index.js（TorrServer 托管入口）契约测。
 * ----------------------------------------------------------------------------
 * 覆盖：
 *   - buildTorrserverLaunchArgs 数组形态 / 回环 / --httpauth 开关；
 *   - 候选解析与固定错误码（NOT_FOUND / CHECKSUM_MISMATCH / DIST_MANIFEST_INVALID /
 *     skipIntegrityCheck / 候选回退）；
 *   - start 成功：spawn 数组参数、env 清 TS_*、accs.db 落盘、Job Object、state、
 *     默认设置下发；就绪失败与进程提前退出；stop 幂等与强杀。
 *
 * 说明：spawn/探活/端口/看门狗/Job Object 的真机语义「待真机验证」，本文件用
 * vm 沙盒 + 假 proc 覆盖逻辑，不替代真机验收。
 * 运行：node --test tests/stream-kernel-torrserver-host.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');

const ROOT = path.join(__dirname, '..');
const KERNEL_PATH = path.join(ROOT, 'desktop', 'stream-kernel', 'index.js');
const SRC = fs.readFileSync(KERNEL_PATH, 'utf8');
const tsDistMod = require(path.join(ROOT, 'desktop', 'stream-kernel', 'torrserver-dist.js'));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function loadKernel(opts) {
  const o = opts || {};
  const files = o.files || {};
  const written = {};
  const logs = [];
  const procs = [];
  const spawnCalls = [];
  const syncCalls = [];
  const jobAssigns = [];
  let portSeq = o.portStart || 23000;
  const exists = typeof o.existsSync === 'function' ? o.existsSync : (p) => Object.prototype.hasOwnProperty.call(files, p);

  function makeProc() {
    const p = new EventEmitter();
    p.pid = 4321 + procs.length;
    p.killed = false;
    p.exitCode = null;
    p.signals = [];
    p.kill = (sig) => {
      p.signals.push(sig);
      p.killed = true;
      if (o.exitOnSigterm !== false && sig === 'SIGTERM') {
        p.exitCode = 0;
        setImmediate(() => p.emit('exit', 0));
      }
    };
    return p;
  }

  const fakeClient = o.fakeClient || {
    health: async () => ({ ok: true, data: { version: 'MatriX.152' } }),
    settingsGet: async () => ({ ok: true, data: { CacheSize: 64 * 1024 * 1024, DisableUpload: false } }),
    settingsSet: async () => ({ ok: true, data: {} }),
    shutdown: async () => ({ ok: true, data: {} }),
  };

  const cpStub = {
    spawn: (exe, args, options) => {
      const p = makeProc();
      p._exe = exe; p._args = args; p._options = options;
      spawnCalls.push({ exe, args, options });
      procs.push(p);
      if (typeof o.spawnHook === 'function') o.spawnHook(p);
      return p;
    },
    spawnSync: (...a) => { syncCalls.push(a); return { status: 0 }; },
  };
  const netStub = {
    createServer: () => {
      if (o.portFailMode === 'throw') throw new Error('createServer boom');
      const srv = new EventEmitter();
      if (o.portFailMode === 'emit-error') {
        srv.listen = (port, host, cb) => setImmediate(() => srv.emit('error', new Error('bind boom')));
        srv.address = () => ({ port: 0 });
        srv.close = (cb) => setImmediate(cb);
        return srv;
      }
      if (o.portFailMode === 'no-port') {
        srv.listen = (port, host, cb) => setTimeout(cb, o.portDelayMs || 0);
        srv.address = () => ({});
        srv.close = (cb) => setImmediate(cb);
        return srv;
      }
      srv.listen = (port, host, cb) => { srv._port = ++portSeq; setTimeout(cb, o.portDelayMs || 0); };
      srv.address = () => ({ port: srv._port });
      srv.close = (cb) => setImmediate(cb);
      return srv;
    },
  };
  const fsStub = {
    existsSync: exists,
    readFileSync: (p) => {
      if (Object.prototype.hasOwnProperty.call(files, p)) return files[p];
      const e = new Error('ENOENT: ' + p);
      e.code = 'ENOENT';
      throw e;
    },
    writeFileSync: (p, buf) => { written[p] = buf; },
    mkdirSync: () => {},
    statSync: () => ({}),
  };
  const clientStub = { createTorrserverClient: () => fakeClient };
  const distStub = o.noDistModule
    ? {}
    : {
      readManifest: typeof o.readManifest === 'function' ? o.readManifest : () => null,
      verifyTorrserverCandidate: tsDistMod.verifyTorrserverCandidate,
    };
  const jobStub = ('jobObject' in o) ? o.jobObject : { assign: (pid) => { jobAssigns.push(pid); return Promise.resolve({ ok: true }); } };

  const sandbox = {
    require: (id) => {
      const map = {
        'child_process': cpStub,
        'net': netStub,
        'fs': fsStub,
        'os': require('node:os'),
        'path': require('node:path'),
        'crypto': require('node:crypto'),
        './rqbit-client': { createRqbitClient: () => ({ health: async () => ({ ok: true }) }) },
        './torrserver-client': clientStub,
        './torrserver-dist': distStub,
        './dist-manifest': {},
        '../win32-job-object': jobStub,
      };
      return Object.prototype.hasOwnProperty.call(map, id) ? map[id] : {};
    },
    module: { exports: {} },
    __dirname: path.dirname(KERNEL_PATH),
    console,
    Buffer,
    process,
    URL,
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
    setInterval: (fn, ms) => { const t = setInterval(fn, ms); if (t && t.unref) t.unref(); return t; },
    clearInterval,
    setImmediate,
  };
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox, { filename: 'index.js' });
  const mod = sandbox.module.exports;
  const logger = (...a) => logs.push(a.map(String).join(' '));
  return { mod, logs, logger, spawnCalls, procs, syncCalls, jobAssigns, written, fakeClient };
}

function tmpCandidate(name, buf) {
  return { path: path.join(os.tmpdir(), 'sfv-b1-ts-' + name + '.exe'), buf };
}

// ---------------------------------------------------------------------------
//  1. 启动参数
// ---------------------------------------------------------------------------

test('B1-ts-host：buildTorrserverLaunchArgs 为纯数组、回环、含 --httpauth', () => {
  const h = loadKernel({});
  const args = h.mod.buildTorrserverLaunchArgs({
    apiPort: 23001, listenIp: '127.0.0.1', dataDir: 'D:/ts', httpAuth: true,
  });
  assert.ok(Array.isArray(args));
  assert.strictEqual(args[args.indexOf('--port') + 1], '23001');
  assert.strictEqual(args[args.indexOf('--ip') + 1], '127.0.0.1');
  assert.strictEqual(args[args.indexOf('--path') + 1], 'D:/ts');
  assert.ok(args.includes('--httpauth'));
  const noAuth = h.mod.buildTorrserverLaunchArgs({ apiPort: 1, dataDir: 'D:/ts', httpAuth: false });
  assert.strictEqual(noAuth.includes('--httpauth'), false);
  for (const a of args) {
    assert.strictEqual(/;\s|&&\s|\|\s/.test(a), false, '参数不得含 shell 元字符：' + a);
  }
});

test('B1-ts-host：normalizeTorrserverCfg 只收 torrserver 专属键（不误用 rqbit executable）', () => {
  const h = loadKernel({});
  const c = h.mod.normalizeTorrserverCfg({ executable: 'C:/rqbit/rqbit.exe', torrserver: { executable: 'C:/ts/TorrServer.exe' } });
  assert.strictEqual(c.executable, 'C:/ts/TorrServer.exe');
  const d = h.mod.normalizeTorrserverCfg({});
  assert.strictEqual(d.listenIp, '127.0.0.1');
  assert.strictEqual(d.httpAuth, true);
  assert.strictEqual(d.disableUpload, true);
});

// ---------------------------------------------------------------------------
//  2. 候选解析与固定错误码
// ---------------------------------------------------------------------------

test('B1-ts-host：缺二进制为 TORRSERVER_NOT_FOUND（固定码）', () => {
  const h = loadKernel({ existsSync: () => false, readManifest: () => ({ version: 'MatriX.152', sha256: 'a'.repeat(64), sizeBytes: 1 }) });
  const d = h.mod.diagnoseTorrserverExecutable({ torrserver: { executable: 'Z:/missing/TorrServer.exe' } });
  assert.strictEqual(d.found, null);
  assert.strictEqual(d.error, 'TORRSERVER_NOT_FOUND');
  assert.ok(d.hint.includes('_up_/resources/torrserver'), d.hint);
});

test('B1-ts-host：清单缺失按 TORRSERVER_DIST_MANIFEST_INVALID 失败关闭', () => {
  const { path: cand, buf } = tmpCandidate('manifest', Buffer.from('x'));
  const h = loadKernel({ files: { [cand]: buf }, readManifest: () => null });
  const d = h.mod.diagnoseTorrserverExecutable({ torrserver: { executable: cand } });
  assert.strictEqual(d.found, null);
  assert.strictEqual(d.error, 'TORRSERVER_DIST_MANIFEST_INVALID');
  assert.strictEqual(d.integrityChecked, false);
});

test('B1-ts-host：SHA256 命中 / 不匹配 / 候选回退 / 跳过校验', () => {
  const goodBuf = Buffer.from('official-torrserver-fixture');
  const good = tmpCandidate('good', goodBuf);
  // 等长篡改：命中哈希不匹配路径（体积不同会优先报 SIZE_MISMATCH）
  const badBuf = Buffer.from(goodBuf);
  badBuf[0] ^= 0xff;
  const bad = tmpCandidate('bad', badBuf);
  const sha = crypto.createHash('sha256').update(good.buf).digest('hex');
  const manifest = { version: 'MatriX.152', sha256: sha, sizeBytes: good.buf.length };

  const h1 = loadKernel({ files: { [good.path]: good.buf }, readManifest: () => manifest });
  assert.strictEqual(h1.mod.resolveTorrserverExecutable({ torrserver: { executable: good.path } }), path.resolve(good.path));
  const d1 = h1.mod.diagnoseTorrserverExecutable({ torrserver: { executable: good.path } });
  assert.strictEqual(d1.error, null);
  assert.strictEqual(d1.integrityChecked, true);

  const h2 = loadKernel({ files: { [bad.path]: bad.buf }, readManifest: () => manifest });
  const d2 = h2.mod.diagnoseTorrserverExecutable({ torrserver: { executable: bad.path } });
  assert.strictEqual(d2.found, null);
  assert.strictEqual(d2.error, 'TORRSERVER_CHECKSUM_MISMATCH');
  assert.strictEqual(d2.rejected[0].expected, sha);

  // 首个候选失败 → 回退第二个通过校验的候选（模拟 _up_ 两个惯例位置）
  const first = path.join(ROOT, '_up_', 'resources', 'torrserver', 'TorrServer-windows-amd64.exe');
  const second = path.join(ROOT, '_up_', 'resources', 'torrserver', 'TorrServer-windows-amd64');
  const h3 = loadKernel({
    existsSync: (p) => p === first || p === second,
    files: { [first]: bad.buf, [second]: good.buf },
    readManifest: () => manifest,
  });
  assert.strictEqual(h3.mod.resolveTorrserverExecutable({}), path.resolve(second));

  const h4 = loadKernel({ files: { [bad.path]: bad.buf }, readManifest: () => manifest });
  const d4 = h4.mod.diagnoseTorrserverExecutable({ torrserver: { executable: bad.path, skipIntegrityCheck: true } });
  assert.strictEqual(d4.error, null);
  assert.strictEqual(d4.integrityChecked, false);
});

// ---------------------------------------------------------------------------
//  3. start 成功
// ---------------------------------------------------------------------------

function makeTsKernel(h, extra) {
  return h.mod.createTorrserverKernel(Object.assign({
    torrserver: {
      executable: 'C:/fake/TorrServer-windows-amd64.exe',
      dataDir: path.join(ROOT, '_scratch', 'b1-probe', 'torrserver-data'),
    },
    readyTimeoutMs: 3000,
    watchdog: false,
    logger: h.logger,
  }, extra || {}));
}

test('B1-ts-host：start 成功——数组 spawn、env 清 TS_*、accs.db、Job Object、默认设置', async () => {
  const { path: cand, buf } = tmpCandidate('start', Buffer.from('official-torrserver-start'));
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  const h = loadKernel({
    files: { [cand]: buf },
    readManifest: () => ({ version: 'MatriX.152', sha256: sha, sizeBytes: buf.length }),
  });
  const kernel = h.mod.createTorrserverKernel({
    torrserver: { executable: cand, dataDir: path.join(ROOT, '_scratch', 'b1-probe', 'ts-data') },
    readyTimeoutMs: 3000,
    watchdog: false,
    logger: h.logger,
  });
  try {
    const r = await kernel.start();
    assert.strictEqual(r, true);
    assert.strictEqual(h.spawnCalls.length, 1);
    const call = h.spawnCalls[0];
    assert.strictEqual(call.exe, path.resolve(cand));
    assert.strictEqual(JSON.stringify(call.args), JSON.stringify(['--port', String(kernel.state.port), '--ip', '127.0.0.1', '--path', path.join(ROOT, '_scratch', 'b1-probe', 'ts-data'), '--httpauth']));
    assert.strictEqual(call.options.windowsHide, true);
    assert.strictEqual(call.options.detached, false);
    assert.strictEqual(call.options.stdio.join(','), 'ignore,ignore,ignore');
    for (const k of Object.keys(call.options.env)) {
      assert.strictEqual(/^TS_/.test(k), false, '应清理 TS_* 环境变量：' + k);
    }
    // accs.db 落盘且含随机口令
    const accsKey = Object.keys(h.written).find((k) => k.endsWith('accs.db'));
    assert.ok(accsKey, '应写 accs.db');
    const accs = JSON.parse(String(h.written[accsKey]));
    const user = Object.keys(accs)[0];
    const password = accs[user];
    assert.strictEqual(user, 'stellaflix-stream');
    assert.ok(password && password.length >= 16, '随机口令应足够强');
    assert.strictEqual(JSON.stringify(call.args).includes(password), false, 'argv 不得含口令');
    // Job Object / state / client
    assert.deepStrictEqual(h.jobAssigns, [4321]);
    assert.strictEqual(kernel.state.running, true);
    assert.strictEqual(kernel.state.ready, true);
    assert.strictEqual(typeof kernel.client.health, 'function');
    assert.strictEqual(JSON.stringify(kernel.state).includes(password), false, 'state 不得含口令');
    // P3 负向断言：随机口令不得出现在任何日志行（accs.db 落盘属引擎机制，不在本断言范围）
    const logText = h.logs.join('\n');
    assert.strictEqual(logText.includes(password), false, 'logger 不得含随机口令');
    assert.strictEqual(logText.includes(user + ':' + password), false, 'logger 不得含 user:password 组合');
  } finally {
    await kernel.stop();
  }
});

test('B1-ts-host：就绪超时 → TORRSERVER_READY_TIMEOUT，stop 幂等', async () => {
  const { path: cand, buf } = tmpCandidate('timeout', Buffer.from('x'));
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  const h = loadKernel({
    files: { [cand]: buf },
    readManifest: () => ({ version: 'MatriX.152', sha256: sha, sizeBytes: buf.length }),
    fakeClient: { health: async () => ({ ok: false, error: 'down' }) },
  });
  const kernel = h.mod.createTorrserverKernel({
    torrserver: { executable: cand, dataDir: path.join(ROOT, '_scratch', 'b1-probe', 'ts-data-2') },
    readyTimeoutMs: 400,
    watchdog: false,
    logger: h.logger,
  });
  await assert.rejects(kernel.start(), /TORRSERVER_READY_TIMEOUT/);
  assert.strictEqual(kernel.state.available, false);
  assert.strictEqual(await kernel.stop(), true);
  assert.strictEqual(await kernel.stop(), true);
});

test('B1-ts-host：进程未就绪即退出 → TORRSERVER_EXITED_BEFORE_READY', async () => {
  const { path: cand, buf } = tmpCandidate('exit', Buffer.from('x'));
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  const h = loadKernel({
    files: { [cand]: buf },
    readManifest: () => ({ version: 'MatriX.152', sha256: sha, sizeBytes: buf.length }),
    exitOnSigterm: false,
    spawnHook: (p) => setImmediate(() => { p.exitCode = 1; p.emit('exit', 1); }),
  });
  const kernel = h.mod.createTorrserverKernel({
    torrserver: { executable: cand, dataDir: path.join(ROOT, '_scratch', 'b1-probe', 'ts-data-3') },
    readyTimeoutMs: 2000,
    watchdog: false,
    logger: h.logger,
  });
  await assert.rejects(kernel.start(), /TORRSERVER_EXITED_BEFORE_READY/);
  assert.strictEqual(await kernel.stop(), true);
});

test('B1-ts-host：stop 优雅 SIGTERM，重复调用幂等；不退时 taskkill 强杀', async () => {
  const { path: cand, buf } = tmpCandidate('stop', Buffer.from('x'));
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  const h = loadKernel({
    files: { [cand]: buf },
    readManifest: () => ({ version: 'MatriX.152', sha256: sha, sizeBytes: buf.length }),
  });
  const kernel = h.mod.createTorrserverKernel({
    torrserver: { executable: cand, dataDir: path.join(ROOT, '_scratch', 'b1-probe', 'ts-data-4') },
    readyTimeoutMs: 3000,
    watchdog: false,
    logger: h.logger,
  });
  await kernel.start();
  const [a, b] = await Promise.all([kernel.stop(), kernel.stop()]);
  assert.strictEqual(a, true);
  assert.strictEqual(b, true);
  assert.strictEqual(await kernel.stop(), true);

  const h2 = loadKernel({
    files: { [cand]: buf },
    readManifest: () => ({ version: 'MatriX.152', sha256: sha, sizeBytes: buf.length }),
    exitOnSigterm: false,
  });
  const kernel2 = h2.mod.createTorrserverKernel({
    torrserver: { executable: cand, dataDir: path.join(ROOT, '_scratch', 'b1-probe', 'ts-data-5') },
    readyTimeoutMs: 3000,
    watchdog: false,
    logger: h2.logger,
  });
  await kernel2.start();
  await kernel2.stop();
  assert.ok(h2.syncCalls.length >= 1, 'SIGTERM 不退应 taskkill');
  assert.strictEqual(h2.syncCalls[0][0], 'taskkill');
  assert.strictEqual(h2.syncCalls[0][1].join(','), '/PID,4321,/T,/F');
}, 10000);

// ---------------------------------------------------------------------------
//  4. 评审返修：错误码 / dataDir / 看门狗 / shutdown 超时 / mismatch 告警
// ---------------------------------------------------------------------------

test('B1-ts-host：端口探测失败码按引擎区分（rqbit/TorrServer）', async () => {
  for (const mode of ['throw', 'emit-error']) {
    const h = loadKernel({ portFailMode: mode });
    const k = h.mod.createStreamKernel({ logger: h.logger });
    await assert.rejects(k.__internals.pickFreePort(), /^Error: RQBIT_PORT_FAILED$/);
    await assert.rejects(
      k.__internals.pickFreePort({ portFailedCode: 'TORRSERVER_PORT_FAILED' }),
      /^Error: TORRSERVER_PORT_FAILED$/,
    );
  }
});

test('B1-ts-host：start 端口失败分别抛 RQBIT_PORT_FAILED / TORRSERVER_PORT_FAILED', async () => {
  const { path: cand, buf } = tmpCandidate('portfail', Buffer.from('x'));
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  const hr = loadKernel({ portFailMode: 'throw', files: { [cand]: buf } });
  const rk = hr.mod.createStreamKernel({
    executable: cand,
    dataDir: path.join(ROOT, '_scratch', 'b1-probe', 'pf-rqbit'),
    logger: hr.logger,
  });
  await assert.rejects(rk.start(), /^Error: RQBIT_PORT_FAILED$/);

  const ht = loadKernel({
    portFailMode: 'throw',
    files: { [cand]: buf },
    readManifest: () => ({ version: 'MatriX.152', sha256: sha, sizeBytes: buf.length }),
  });
  const tk = ht.mod.createTorrserverKernel({
    torrserver: { executable: cand, dataDir: path.join(ROOT, '_scratch', 'b1-probe', 'pf-ts') },
    readyTimeoutMs: 3000,
    watchdog: false,
    logger: ht.logger,
  });
  await assert.rejects(tk.start(), /^Error: TORRSERVER_PORT_FAILED$/);
});

test('B1-ts-host：dataDir 传相对路径时内核解析为绝对路径（防 bb8f330 回退）', async () => {
  const { path: cand, buf } = tmpCandidate('reldata', Buffer.from('official-torrserver-rel'));
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  const h = loadKernel({
    files: { [cand]: buf },
    readManifest: () => ({ version: 'MatriX.152', sha256: sha, sizeBytes: buf.length }),
  });
  const relDir = 'sfv-b1-rel-ts-data';
  const kernel = h.mod.createTorrserverKernel({
    torrserver: { executable: cand, dataDir: relDir },
    readyTimeoutMs: 3000,
    watchdog: false,
    logger: h.logger,
  });
  try {
    await kernel.start();
    const expected = path.resolve(relDir);
    const args = h.spawnCalls[0].args;
    assert.strictEqual(args[args.indexOf('--path') + 1], expected, '--path 必须为绝对路径');
    assert.strictEqual(h.spawnCalls[0].options.cwd, expected, 'cwd 必须为绝对路径');
    const accsKey = Object.keys(h.written).find((k) => k.endsWith('accs.db'));
    assert.strictEqual(accsKey, path.join(expected, 'accs.db'));
  } finally {
    await kernel.stop();
  }
});

test('B1-ts-host：看门狗连续失败→重启一次→再失败→markUnavailable，不重复重启', async () => {
  const { path: cand, buf } = tmpCandidate('watchdog', Buffer.from('official-torrserver-wd'));
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  let calls = 0;
  let spawnCount = 0;
  let postRestartReady = false;
  const h = loadKernel({
    files: { [cand]: buf },
    readManifest: () => ({ version: 'MatriX.152', sha256: sha, sizeBytes: buf.length }),
    spawnHook: () => { spawnCount += 1; },
    fakeClient: {
      health: async () => {
        calls += 1;
        if (calls === 1) return { ok: true, data: { version: 'MatriX.152' } };
        // 重启后的就绪探测放行一次，之后再次持续失败
        if (spawnCount >= 2 && !postRestartReady) {
          postRestartReady = true;
          return { ok: true, data: {} };
        }
        return { ok: false, error: 'down' };
      },
      settingsGet: async () => ({ ok: true, data: {} }),
      settingsSet: async () => ({ ok: true, data: {} }),
      shutdown: async () => ({ ok: true, data: {} }),
    },
  });
  const kernel = h.mod.createTorrserverKernel({
    torrserver: { executable: cand, dataDir: path.join(ROOT, '_scratch', 'b1-probe', 'wd-ts') },
    readyTimeoutMs: 3000,
    watchdog: true,
    watchdogIntervalMs: 20,
    logger: h.logger,
  });
  try {
    await kernel.start();
    assert.strictEqual(kernel.state.available, true);
    const deadline = Date.now() + 6000;
    while (Date.now() < deadline && kernel.state.available) await sleep(20);
    assert.strictEqual(kernel.state.available, false, '再次失败应标记不可用');
    assert.strictEqual(kernel.state.lastError, 'HEALTH_FAILED');
    assert.strictEqual(h.spawnCalls.length, 2, '只应重启一次（初始 + 1 次重启），不得重复重启');
  } finally {
    await kernel.stop();
  }
}, 12000);

test('B1-ts-host：/shutdown 挂起时按独立预算超时并快速 SIGTERM', async () => {
  const { path: cand, buf } = tmpCandidate('slowshutdown', Buffer.from('x'));
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  const h = loadKernel({
    files: { [cand]: buf },
    readManifest: () => ({ version: 'MatriX.152', sha256: sha, sizeBytes: buf.length }),
    fakeClient: {
      health: async () => ({ ok: true, data: { version: 'MatriX.152' } }),
      settingsGet: async () => ({ ok: true, data: {} }),
      settingsSet: async () => ({ ok: true, data: {} }),
      shutdown: () => new Promise(() => {}), // 永不响应
    },
  });
  const kernel = h.mod.createTorrserverKernel({
    torrserver: { executable: cand, dataDir: path.join(ROOT, '_scratch', 'b1-probe', 'ss-ts') },
    readyTimeoutMs: 3000,
    watchdog: false,
    shutdownTimeoutMs: 150,
    logger: h.logger,
  });
  await kernel.start();
  const t0 = Date.now();
  await kernel.stop();
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 1500, 'stop 不应被挂起的 /shutdown 拖住，实际 ' + elapsed + 'ms');
  assert.ok(h.procs[0].signals.includes('SIGTERM'), '超时后应立即 SIGTERM');
});

test('B1-ts-host：officialMismatchAccepted 清单运行期只告警一次', () => {
  const { path: cand, buf } = tmpCandidate('mismatch', Buffer.from('x'));
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  const manifest = {
    version: 'MatriX.152', sha256: sha, sizeBytes: buf.length, officialMismatchAccepted: true,
  };
  const h = loadKernel({ files: { [cand]: buf }, readManifest: () => manifest });
  const cfg = { torrserver: { executable: cand }, logger: h.logger };
  const d1 = h.mod.diagnoseTorrserverExecutable(cfg);
  const d2 = h.mod.diagnoseTorrserverExecutable(cfg);
  assert.strictEqual(d1.error, null);
  assert.strictEqual(d2.error, null);
  const warns = h.logs.filter((l) => l.indexOf('officialMismatchAccepted') >= 0);
  assert.strictEqual(warns.length, 1, '逃逸口告警应一次性：' + h.logs.join(' | '));
});

test('B1-ts-host：Job Object 桩缺 assign 时 start 不被 TypeError 拖垮', async () => {
  const { path: cand, buf } = tmpCandidate('job', Buffer.from('x'));
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  for (const stub of [{}, undefined, null]) {
    const h = loadKernel({
      files: { [cand]: buf },
      readManifest: () => ({ version: 'MatriX.152', sha256: sha, sizeBytes: buf.length }),
      jobObject: stub,
    });
    const kernel = h.mod.createTorrserverKernel({
      torrserver: { executable: cand, dataDir: path.join(ROOT, '_scratch', 'b1-probe', 'ts-data-job') },
      readyTimeoutMs: 3000,
      watchdog: false,
      jobObject: stub,
      logger: h.logger,
    });
    try {
      await kernel.start();
      assert.ok(h.logs.some((l) => l.indexOf('job object unavailable') >= 0), h.logs.join(' | '));
    } finally {
      await kernel.stop();
    }
  }
});
