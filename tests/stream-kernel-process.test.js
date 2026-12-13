'use strict';

/**
 * B1：stream-kernel/index.js（进程托管）契约测。
 * ----------------------------------------------------------------------------
 * 覆盖：
 *   - resolveRqbitExecutable / diagnoseRqbitExecutable 的命中与可诊断缺失；
 *   - buildLaunchArgs 数组形态、无 shell 拼接、安全默认项齐全；
 *   - start 成功（参数数组/env/Job Object/state/client）；
 *   - start 失败（就绪超时 / 进程提前退出）后 stop 幂等安全；
 *   - stop 优雅 terminate → 超时强杀，且并发/重复调用幂等；
 *   - Job Object 守卫语义对齐 download-manager（缺 assign / 同步抛错 / 非 Promise）。
 *
 * 手法：vm 沙盒 + 假 child_process/net/fs/rqbit-client/win32-job-object。
 * 运行：node --test tests/stream-kernel-process.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const ROOT = path.join(__dirname, '..');
const KERNEL_PATH = path.join(ROOT, 'desktop', 'stream-kernel', 'index.js');
const SRC = fs.readFileSync(KERNEL_PATH, 'utf8');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function loadKernel(opts) {
  const o = opts || {};
  const logs = [];
  const spawnCalls = [];
  const procs = [];
  const syncCalls = [];
  const jobAssigns = [];
  let portSeq = o.portStart || 21000;
  const exists = typeof o.existsSync === 'function' ? o.existsSync : () => true;

  function makeProc() {
    const p = new EventEmitter();
    p.pid = 4321 + procs.length;
    p.killed = false;
    p.exitCode = null;
    p.signals = [];
    p.kill = (sig) => {
      p.signals.push(sig);
      p.killed = true;
      // 默认 SIGTERM 优雅退出；exitOnSigterm=false 时用于验证强杀路径
      if (o.exitOnSigterm !== false && sig === 'SIGTERM') {
        p.exitCode = 0;
        setImmediate(() => p.emit('exit', 0));
      }
    };
    return p;
  }

  const fakeClient = o.fakeClient || {
    health: async () => ({ ok: true, data: { server: 'rqbit', version: '9.1.0' } }),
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
      const srv = new EventEmitter();
      srv.listen = (port, host, cb) => { srv._port = ++portSeq; setTimeout(cb, o.portDelayMs || 0); };
      srv.address = () => ({ port: srv._port });
      srv.close = (cb) => setImmediate(cb);
      return srv;
    },
  };
  const fsStub = { existsSync: exists, mkdirSync: () => {}, statSync: () => ({}) };
  const clientStub = { createRqbitClient: () => fakeClient };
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
        './rqbit-client': clientStub,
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
  return { mod, logs, logger, spawnCalls, procs, syncCalls, jobAssigns, fakeClient };
}

function makeKernel(h, extra) {
  const dataDir = path.join(ROOT, '_scratch', 'b1-probe', 'kernel-test-data');
  const cfg = Object.assign({
    executable: 'C:/fake/rqbit.exe',
    dataDir,
    readyTimeoutMs: 3000,
    watchdog: false,
    transport: undefined,
    logger: h.logger,
  }, extra || {});
  return h.mod.createStreamKernel(cfg);
}

// ---------------------------------------------------------------------------
//  1. 可执行文件解析
// ---------------------------------------------------------------------------

test('B1-proc：resolveRqbitExecutable 命中显式/惯例路径', () => {
  const h = loadKernel({ existsSync: (p) => p === path.resolve('C:/fake/rqbit.exe') });
  assert.strictEqual(h.mod.resolveRqbitExecutable({ executable: 'C:/fake/rqbit.exe' }), path.resolve('C:/fake/rqbit.exe'));
  // 嵌套 streamKernel 段同样生效
  const h2 = loadKernel({ existsSync: (p) => p === path.join(ROOT, '_up_', 'resources', 'rqbit', 'rqbit.exe') });
  const got = h2.mod.resolveRqbitExecutable({ streamKernel: {} });
  assert.ok(got && got.endsWith(['_up_', 'resources', 'rqbit', 'rqbit.exe'].join(path.sep)), got);
});

test('B1-proc：缺失时返回 null 并给出可诊断候选与提示', () => {
  const h = loadKernel({ existsSync: () => false });
  assert.strictEqual(h.mod.resolveRqbitExecutable({}), null);
  const d = h.mod.diagnoseRqbitExecutable({ executable: 'D:/missing/rqbit.exe' });
  assert.strictEqual(d.error, 'RQBIT_NOT_FOUND');
  assert.ok(d.candidates.length >= 1, '应列出候选路径');
  assert.ok(d.hint.includes('_up_/resources/rqbit'), d.hint);
  assert.ok(d.candidates.some((p) => p.includes(path.resolve('D:/missing/rqbit.exe'))), '显式路径应在候选内');
});

// ---------------------------------------------------------------------------
//  2. buildLaunchArgs
// ---------------------------------------------------------------------------

test('B1-proc：buildLaunchArgs 为纯数组、无 shell 拼接、安全默认齐全', () => {
  const h = loadKernel({});
  const args = h.mod.buildLaunchArgs({
    apiPort: 21000, btPort: 21001, listenIp: '127.0.0.1',
    sessionDir: 'D:/data/session', downloadsDir: 'D:/data/downloads',
  });
  assert.ok(Array.isArray(args));
  assert.strictEqual(args[args.indexOf('--http-api-listen-addr') + 1], '127.0.0.1:21000');
  assert.strictEqual(args[args.indexOf('--listen-port') + 1], '21001');
  // R2-1：宣告端口必须与 BT 监听端口一致，否则外部 peer 按错误端口连入（公网 swarm 风险）
  assert.strictEqual(args[args.indexOf('--announce-port') + 1], '21001',
    '--announce-port 应与 --listen-port 同值');
  assert.ok(args.indexOf('--announce-port') < args.indexOf('server'),
    '--announce-port 必须位于 server 子命令之前');
  for (const flag of ['--ipv4-only', '--disable-upnp-port-forward', '--disable-dht-persistence',
    '--disable-lsd', '--experimental-enable-utp-listen', '--persistence-location']) {
    assert.ok(args.includes(flag), '缺少启动参数：' + flag);
  }
  assert.strictEqual(args[args.indexOf('server') + 1], 'start');
  assert.strictEqual(args[args.length - 1], 'D:/data/downloads', 'OUTPUT_FOLDER 应为最后一个参数');
  assert.strictEqual(args[args.indexOf('--persistence-location') + 1], 'D:/data/session');
  for (const a of args) {
    assert.strictEqual(/;\s|&&\s|\|\s/.test(a), false, '参数不得含 shell 元字符：' + a);
    assert.notStrictEqual(a, 'server start', '不得把子命令拼成一个字符串');
  }
});

test('B1-proc：rateLimitUploadBps>0 才映射 --ratelimit-upload（不做种契约补充）', () => {
  const h = loadKernel({});
  const base = h.mod.buildLaunchArgs({
    apiPort: 21000, btPort: 21001, sessionDir: 'D:/data/session', downloadsDir: 'D:/data/downloads',
  });
  assert.strictEqual(base.includes('--ratelimit-upload'), false, '默认不应下发限速');
  const limited = h.mod.buildLaunchArgs({
    apiPort: 21000, btPort: 21001, sessionDir: 'D:/data/session', downloadsDir: 'D:/data/downloads',
    rateLimitUploadBps: 1048576,
  });
  assert.strictEqual(limited[limited.indexOf('--ratelimit-upload') + 1], '1048576');
  assert.ok(limited.indexOf('--ratelimit-upload') < limited.indexOf('server'),
    '--ratelimit-upload 必须位于 server 子命令之前');
});

// ---------------------------------------------------------------------------
//  3. start 成功
// ---------------------------------------------------------------------------

test('B1-proc：start 成功——数组 spawn、安全 env、Job Object、state 无凭据', async () => {
  const h = loadKernel({
    existsSync: () => true,
    fakeClient: { health: async () => ({ ok: true, data: { server: 'rqbit' } }) },
    jobObject: { assign: (pid) => { h.jobAssigns.push(pid); return Promise.resolve({ ok: true }); } },
  });
  const kernel = makeKernel(h);
  try {
    const r = await kernel.start();
    assert.strictEqual(r, true);
    assert.strictEqual(h.spawnCalls.length, 1);
    const call = h.spawnCalls[0];
    assert.strictEqual(call.exe, path.resolve('C:/fake/rqbit.exe'));
    assert.strictEqual(call.options.windowsHide, true);
    assert.strictEqual(call.options.detached, false);
    assert.strictEqual(call.options.stdio.join(','), 'ignore,ignore,ignore');
    const args = call.args;
    assert.ok(args[args.indexOf('--http-api-listen-addr') + 1].startsWith('127.0.0.1:'));
    const apiPort = Number(args[args.indexOf('--http-api-listen-addr') + 1].split(':')[1]);
    const btPort = Number(args[args.indexOf('--listen-port') + 1]);
    assert.ok(apiPort > 0 && btPort > 0 && apiPort !== btPort, 'API/BT 端口应为不同的有效随机端口');
    // 口令只在子进程 env，绝不进 argv
    const upass = call.options.env.RQBIT_HTTP_BASIC_AUTH_USERPASS;
    assert.ok(upass && upass.indexOf(':') > 0, '应注入 Basic Auth 环境变量');
    const password = upass.split(':').slice(1).join(':');
    assert.strictEqual(password.length >= 16, true, '随机口令应足够强');
    assert.strictEqual(JSON.stringify(args).includes(password), false, 'argv 不得含口令');
    assert.strictEqual(call.options.env.RQBIT_HTTP_API_LISTEN_ADDR, undefined, '应清理冲突 env');
    // state / Job Object / client
    assert.strictEqual(kernel.state.running, true);
    assert.strictEqual(kernel.state.ready, true);
    assert.strictEqual(kernel.state.pid, 4321);
    assert.strictEqual(kernel.state.port, apiPort);
    assert.deepStrictEqual(h.jobAssigns, [4321], '应以局部 pid 调用 jobObject.assign');
    assert.strictEqual(typeof kernel.client.health, 'function', 'client 句柄应可用');
    assert.strictEqual(JSON.stringify(kernel.state).includes(password), false, 'state 不得含口令');
    // 并发 start 不重复拉起
    const r2 = await kernel.start();
    assert.strictEqual(r2, true);
    assert.strictEqual(h.spawnCalls.length, 1);
  } finally {
    await kernel.stop();
  }
});

test('B1-proc：显式配置固定端口时按配置监听（回环）', async () => {
  const h = loadKernel({ existsSync: () => true });
  const kernel = makeKernel(h, { port: 23456 });
  try {
    await kernel.start();
    assert.strictEqual(kernel.state.port, 23456);
    const args = h.spawnCalls[0].args;
    assert.strictEqual(args[args.indexOf('--http-api-listen-addr') + 1], '127.0.0.1:23456');
  } finally {
    await kernel.stop();
  }
});

// ---------------------------------------------------------------------------
//  4. start 失败路径
// ---------------------------------------------------------------------------

test('B1-proc：健康检查持续失败 → RQBIT_READY_TIMEOUT，随后 stop 幂等', async () => {
  const h = loadKernel({
    existsSync: () => true,
    fakeClient: { health: async () => ({ ok: false, error: 'down' }) },
  });
  const kernel = makeKernel(h, { readyTimeoutMs: 400 });
  await assert.rejects(kernel.start(), /RQBIT_READY_TIMEOUT/);
  assert.strictEqual(kernel.state.available, false);
  assert.strictEqual(kernel.state.lastError, 'RQBIT_READY_TIMEOUT');
  assert.strictEqual(await kernel.stop(), true, '失败后可 stop');
  assert.strictEqual(await kernel.stop(), true, 'stop 再次调用安全');
});

test('B1-proc：进程未就绪即退出 → RQBIT_EXITED_BEFORE_READY，stop 安全', async () => {
  const h = loadKernel({
    existsSync: () => true,
    exitOnSigterm: false,
    spawnHook: (p) => setImmediate(() => { p.exitCode = 1; p.emit('exit', 1); }),
  });
  const kernel = makeKernel(h, { readyTimeoutMs: 3000 });
  await assert.rejects(kernel.start(), /RQBIT_EXITED_BEFORE_READY/);
  assert.strictEqual(await kernel.stop(), true);
  assert.strictEqual(await kernel.stop(), true);
});

// ---------------------------------------------------------------------------
//  5. stop 幂等与强杀
// ---------------------------------------------------------------------------

test('B1-proc：stop 优雅 SIGTERM，重复/并发调用幂等', async () => {
  const h = loadKernel({ existsSync: () => true });
  const kernel = makeKernel(h);
  await kernel.start();
  const before = h.syncCalls.length;
  const [a, b] = await Promise.all([kernel.stop(), kernel.stop()]);
  assert.strictEqual(a, true);
  assert.strictEqual(b, true);
  assert.strictEqual(h.procs[0].signals[0], 'SIGTERM', '应先发 SIGTERM');
  assert.strictEqual(h.syncCalls.length, before, '优雅退出不应触发 taskkill');
  assert.strictEqual(kernel.state.running, false);
  assert.strictEqual(kernel.client, null, '停止后释放客户端句柄');
  assert.strictEqual(await kernel.stop(), true);
});

test('B1-proc：SIGTERM 不退时走强杀（taskkill /T /F）', async () => {
  const h = loadKernel({ existsSync: () => true, exitOnSigterm: false });
  const kernel = makeKernel(h);
  await kernel.start();
  await kernel.stop();
  assert.ok(h.syncCalls.length >= 1, '应记录 taskkill 调用');
  const [cmd, args] = h.syncCalls[0];
  assert.strictEqual(cmd, 'taskkill');
  assert.strictEqual(args.join(','), '/PID,4321,/T,/F');
  assert.strictEqual(await kernel.stop(), true, '强杀后再次 stop 安全');
}, 10000);

// ---------------------------------------------------------------------------
//  6. start/stop 并发竞态
// ---------------------------------------------------------------------------

test('B1-proc：start 进行中调用 stop——stop 返回后不得有存活子进程', async () => {
  const h = loadKernel({ existsSync: () => true, portDelayMs: 60 });
  const kernel = makeKernel(h);
  const starting = kernel.start();
  await sleep(5); // 让 start 卡在 pickFreePort
  assert.strictEqual(h.procs.length, 0, '此刻不应已 spawn');
  const stopped = await kernel.stop();
  assert.strictEqual(stopped, true, 'stop 应等 start 落地后完成回收');
  await starting.catch(() => {});
  assert.strictEqual(kernel.state.running, false, 'stop 返回后不得仍处于运行态');
  assert.strictEqual(kernel.state.ready, false);
  assert.ok(h.procs.length >= 1, 'start 应已把进程拉起（随后被 stop 收掉）');
  const live = h.procs.filter((p) => p.exitCode === null && !p.killed);
  assert.strictEqual(live.length, 0, 'stop 返回后不得有存活子进程');
});

test('B1-proc：stop 进行中调用 start——等待停止完成后安全起新实例', async () => {
  const h = loadKernel({ existsSync: () => true });
  const kernel = makeKernel(h);
  await kernel.start();
  const stopping = kernel.stop();
  const restarting = kernel.start();
  assert.strictEqual(await stopping, true);
  assert.strictEqual(await restarting, true);
  assert.strictEqual(h.spawnCalls.length, 2, '应为全新实例再 spawn 一次');
  assert.strictEqual(kernel.state.running, true);
  assert.strictEqual(kernel.state.pid, 4322);
  await kernel.stop();
});

// ---------------------------------------------------------------------------
//  7. Job Object 守卫（对齐 download-manager 测试语义）
// ---------------------------------------------------------------------------

test('B1-proc：jobObject 桩为 {}/undefined/null 时 start 不被 TypeError 拖垮', async () => {
  for (const stub of [{}, undefined, null]) {
    const h = loadKernel({ existsSync: () => true, jobObject: stub });
    const kernel = makeKernel(h);
    try {
      await kernel.start();
      assert.ok(h.logs.some((l) => l.indexOf('job object unavailable') >= 0),
        '应记录不可用告警：' + h.logs.join(' | '));
    } finally {
      await kernel.stop();
    }
  }
});

test('B1-proc：assign 同步抛错只告警，不阻断 start()', async () => {
  const h = loadKernel({
    existsSync: () => true,
    jobObject: { assign: () => { throw new Error('boom'); } },
  });
  const kernel = makeKernel(h);
  try {
    await kernel.start();
    assert.ok(h.logs.some((l) => l.indexOf('job assign error pid=4321') >= 0), h.logs.join(' | '));
  } finally {
    await kernel.stop();
  }
});

test('B1-proc：assign 返回普通对象（非 Promise）不产生 .then 错误', async () => {
  const calls = [];
  const h = loadKernel({
    existsSync: () => true,
    jobObject: { assign: (pid) => { calls.push(pid); return { ok: false, error: 'no-host' }; } },
  });
  const kernel = makeKernel(h);
  try {
    await kernel.start();
    assert.deepStrictEqual(calls, [4321]);
    assert.ok(h.logs.some((l) => l.indexOf('job assign failed pid=4321') >= 0), h.logs.join(' | '));
  } finally {
    await kernel.stop();
  }
});

test('B1-proc：assign promise 延迟 reject 不产生 unhandledRejection', async () => {
  const h = loadKernel({ existsSync: () => true });
  let rejectAssign;
  const stub = {
    assign: (pid) => new Promise((resolve, reject) => { rejectAssign = reject; }),
  };
  h.mod.createStreamKernel; // noop
  const kernel = h.mod.createStreamKernel({
    executable: 'C:/fake/rqbit.exe',
    dataDir: path.join(ROOT, '_scratch', 'b1-probe', 'kernel-test-data'),
    readyTimeoutMs: 3000,
    watchdog: false,
    jobObject: stub,
    logger: h.logger,
  });
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    await kernel.start();
    rejectAssign(new Error('late-boom'));
    await sleep(50);
    assert.strictEqual(unhandled.length, 0, '不得出现 unhandledRejection：' + unhandled.map(String).join(','));
    assert.ok(h.logs.some((l) => l.indexOf('job assign error pid=4321') >= 0), h.logs.join(' | '));
  } finally {
    process.off('unhandledRejection', onUnhandled);
    await kernel.stop();
  }
});

// ---------------------------------------------------------------------------
//  8. 看门狗（轻量）
// ---------------------------------------------------------------------------

test('B1-proc：看门狗连续健康失败后标记不可用', async () => {
  let calls = 0;
  const h = loadKernel({
    existsSync: () => true,
    fakeClient: {
      health: async () => {
        calls += 1;
        // 首次（就绪探测）成功，之后失败
        return calls <= 1 ? { ok: true, data: {} } : { ok: false, error: 'down' };
      },
    },
  });
  const kernel = makeKernel(h, { watchdog: true, watchdogIntervalMs: 20, readyTimeoutMs: 500 });
  try {
    await kernel.start();
    assert.strictEqual(kernel.state.available, true);
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline && kernel.state.available) await sleep(20);
    assert.strictEqual(kernel.state.available, false, '连续失败应标记不可用');
    assert.ok(['HEALTH_FAILED', 'RESTART_FAILED'].includes(kernel.state.lastError), kernel.state.lastError);
  } finally {
    await kernel.stop();
  }
}, 10000);
