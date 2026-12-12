'use strict';

/**
 * B4：rqbit sidecar 分发与校验契约测。
 * ----------------------------------------------------------------------------
 * 覆盖：
 *   - dist-manifest：清单读取、SHA256 命中 / 不匹配 / 不可读 / io 注入；
 *   - stream-kernel 集成：命中校验、校验失败固定码、候选回退、显式跳过、
 *     模块缺失时保持既有存在性解析语义；
 *   - 打包配置：extraResources 目标命中解析候选、Apache-2.0 文本随包、
 *     构建脚本导出与缺二进制的固定错误。
 *
 * 手法：纯函数直接测 + vm 沙盒加载 index.js（映射真实 dist-manifest，注入 fs 桩）。
 * 运行：node --test tests/stream-kernel-dist.test.js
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
const distMod = require(path.join(ROOT, 'desktop', 'stream-kernel', 'dist-manifest.js'));
const buildScript = require(path.join(ROOT, 'scripts', 'build-rqbit-dist.js'));

// ---------------------------------------------------------------------------
//  1. dist-manifest 纯函数
// ---------------------------------------------------------------------------

test('B4-dist：readManifest 读取随包清单且字段齐全', () => {
  const m = distMod.readManifest();
  assert.ok(m, '应读到 desktop/stream-kernel/rqbit-dist.json');
  assert.strictEqual(m.name, 'rqbit');
  assert.strictEqual(m.license, 'Apache-2.0');
  assert.match(m.sha256, /^[a-f0-9]{64}$/);
  assert.ok(m.sizeBytes > 0);
});

test('B4-dist：verifyRqbitCandidate 命中 / 不匹配 / 不可读 / io 注入', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfv-b4-'));
  try {
    const good = path.join(dir, 'good.bin');
    const bad = path.join(dir, 'bad.bin');
    const buf = Buffer.from('rqbit-b4-checksum-fixture');
    fs.writeFileSync(good, buf);
    fs.writeFileSync(bad, buf.subarray(0, buf.length - 1));
    const expected = crypto.createHash('sha256').update(buf).digest('hex');
    const manifest = { version: '9.1.0', sha256: expected, sizeBytes: buf.length };

    const ok = distMod.verifyRqbitCandidate(good, manifest);
    assert.strictEqual(ok.ok, true);
    assert.strictEqual(ok.sha256, expected);

    const mismatch = distMod.verifyRqbitCandidate(bad, manifest);
    assert.strictEqual(mismatch.ok, false);
    assert.strictEqual(mismatch.code, 'RQBIT_CHECKSUM_MISMATCH');
    assert.strictEqual(mismatch.expected, expected);
    assert.notStrictEqual(mismatch.actual, expected);

    const missing = distMod.verifyRqbitCandidate(path.join(dir, 'nope.bin'), manifest);
    assert.strictEqual(missing.ok, false);
    assert.strictEqual(missing.code, 'RQBIT_UNREADABLE');

    // io 可注入：证明 vm 沙盒无需真实 fs 即可驱动校验
    const injected = distMod.verifyRqbitCandidate('virtual:///rqbit.exe', manifest, {
      readFileSync: () => buf,
      createHash: (alg) => crypto.createHash(alg),
    });
    assert.strictEqual(injected.ok, true, '注入 io 应完成哈希');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
//  2. 内核集成（vm 沙盒）
// ---------------------------------------------------------------------------

function loadKernel(opts) {
  const o = opts || {};
  const files = o.files || {};
  const has = (p) => Object.prototype.hasOwnProperty.call(files, p);
  const logs = [];
  const procs = [];
  let portSeq = o.portStart || 22000;

  const fsStub = {
    existsSync: (p) => (typeof o.existsSync === 'function' ? o.existsSync(p) : has(p)),
    readFileSync: (p) => {
      if (!has(p)) {
        const e = new Error('ENOENT: ' + p);
        e.code = 'ENOENT';
        throw e;
      }
      return files[p];
    },
    mkdirSync: () => {},
    statSync: () => ({}),
  };
  const cpStub = {
    spawn: (exe, args) => {
      const p = new EventEmitter();
      p.pid = 4321 + procs.length;
      p.exitCode = null;
      p.kill = () => { p.exitCode = 0; setImmediate(() => p.emit('exit', 0)); };
      p._exe = exe;
      p._args = args;
      procs.push(p);
      return p;
    },
    spawnSync: () => ({ status: 0 }),
  };
  const netStub = {
    createServer: () => {
      const srv = new EventEmitter();
      srv.listen = (port, host, cb) => { srv._port = ++portSeq; setImmediate(cb); };
      srv.address = () => ({ port: srv._port });
      srv.close = (cb) => setImmediate(cb);
      return srv;
    },
  };
  const clientStub = { createRqbitClient: () => ({ health: async () => ({ ok: true, data: {} }) }) };
  const jobStub = { assign: () => Promise.resolve({ ok: true }) };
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
        './dist-manifest': o.noDistModule ? {} : distMod,
      };
      return Object.prototype.hasOwnProperty.call(map, id) ? map[id] : {};
    },
    module: { exports: {} },
    __dirname: path.dirname(KERNEL_PATH),
    console,
    Buffer,
    process: o.process || process,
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
  return { mod: sandbox.module.exports, logs, procs };
}

function tmpCandidate(name, buf) {
  const p = path.join(os.tmpdir(), 'sfv-b4-' + name + '.exe');
  return { path: p, buf };
}

test('B4-dist：命中候选通过 SHA256 校验并标记 integrityChecked', () => {
  const orig = distMod.readManifest;
  const { path: cand, buf } = tmpCandidate('match', Buffer.from('official-rqbit-fixture'));
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  distMod.readManifest = () => ({ version: '9.1.0', sha256: sha, sizeBytes: buf.length });
  try {
    const h = loadKernel({ files: { [cand]: buf } });
    const got = h.mod.resolveRqbitExecutable({ executable: cand });
    assert.strictEqual(got, path.resolve(cand));
    const d = h.mod.diagnoseRqbitExecutable({ executable: cand });
    assert.strictEqual(d.error, null);
    assert.strictEqual(d.integrityChecked, true);
    assert.strictEqual(d.rejected, undefined);
  } finally {
    distMod.readManifest = orig;
  }
});

test('B4-dist：校验不一致 → RQBIT_CHECKSUM_MISMATCH（固定码，不静默）', () => {
  const orig = distMod.readManifest;
  const { path: cand, buf } = tmpCandidate('mismatch', Buffer.from('tampered-or-wrong-version'));
  distMod.readManifest = () => ({ version: '9.1.0', sha256: 'a'.repeat(64), sizeBytes: buf.length });
  try {
    const h = loadKernel({ files: { [cand]: buf } });
    assert.strictEqual(h.mod.resolveRqbitExecutable({ executable: cand }), null);
    const d = h.mod.diagnoseRqbitExecutable({ executable: cand });
    assert.strictEqual(d.error, 'RQBIT_CHECKSUM_MISMATCH');
    assert.ok(d.hint.includes('SHA256'), d.hint);
    assert.ok(Array.isArray(d.rejected) && d.rejected.length === 1);
    assert.strictEqual(d.rejected[0].code, 'RQBIT_CHECKSUM_MISMATCH');
    assert.strictEqual(d.rejected[0].expected, 'a'.repeat(64));
  } finally {
    distMod.readManifest = orig;
  }
});

test('B4-dist：首个候选校验失败时回退到后续通过校验的候选', () => {
  const orig = distMod.readManifest;
  const badBuf = Buffer.from('bad-first-candidate');
  const goodBuf = Buffer.from('good-second-candidate');
  const sha = crypto.createHash('sha256').update(goodBuf).digest('hex');
  const first = path.join(ROOT, '_up_', 'resources', 'rqbit', 'rqbit.exe');
  const second = path.join(ROOT, '_up_', 'resources', 'rqbit', 'rqbit');
  distMod.readManifest = () => ({ version: '9.1.0', sha256: sha, sizeBytes: goodBuf.length });
  try {
    const h = loadKernel({
      existsSync: (p) => p === first || p === second,
      files: { [first]: badBuf, [second]: goodBuf },
    });
    assert.strictEqual(h.mod.resolveRqbitExecutable({}), path.resolve(second));
    const d = h.mod.diagnoseRqbitExecutable({});
    assert.strictEqual(d.error, null);
    assert.ok(d.rejected && d.rejected.length === 1 && d.rejected[0].path === first, '应记录首个候选校验失败');
  } finally {
    distMod.readManifest = orig;
  }
});

test('B4-dist：清单缺失/损坏按 RQBIT_DIST_MANIFEST_INVALID 失败关闭（不静默跳过）', () => {
  const orig = distMod.readManifest;
  const { path: cand, buf } = tmpCandidate('manifest-missing', Buffer.from('candidate-exists'));
  distMod.readManifest = () => null;
  try {
    const h = loadKernel({ files: { [cand]: buf } });
    assert.strictEqual(h.mod.resolveRqbitExecutable({ executable: cand }), null);
    const d = h.mod.diagnoseRqbitExecutable({ executable: cand });
    assert.strictEqual(d.error, 'RQBIT_DIST_MANIFEST_INVALID');
    assert.strictEqual(d.integrityChecked, false);
    assert.ok(d.hint.includes('rqbit-dist.json'), d.hint);
  } finally {
    distMod.readManifest = orig;
  }
});

test('B4-dist：候选不可读时代码透传 RQBIT_UNREADABLE', () => {
  const orig = distMod.readManifest;
  const { path: cand } = tmpCandidate('unreadable', Buffer.alloc(0));
  distMod.readManifest = () => ({ version: '9.1.0', sha256: 'e'.repeat(64), sizeBytes: 1 });
  try {
    // existsSync 命中但 readFileSync 抛错（权限/占用场景）
    const h = loadKernel({ existsSync: (p) => p === cand, files: {} });
    const d = h.mod.diagnoseRqbitExecutable({ executable: cand });
    assert.strictEqual(d.found, null);
    assert.strictEqual(d.error, 'RQBIT_UNREADABLE');
    assert.strictEqual(d.rejected[0].code, 'RQBIT_UNREADABLE');
  } finally {
    distMod.readManifest = orig;
  }
});

test('B4-dist：skipIntegrityCheck=true 显式跳过校验', () => {
  const orig = distMod.readManifest;
  const { path: cand, buf } = tmpCandidate('skip', Buffer.from('self-built-binary'));
  distMod.readManifest = () => ({ version: '9.1.0', sha256: 'b'.repeat(64), sizeBytes: buf.length });
  try {
    const h = loadKernel({ files: { [cand]: buf } });
    assert.strictEqual(
      h.mod.resolveRqbitExecutable({ executable: cand, skipIntegrityCheck: true }),
      path.resolve(cand),
    );
    const d = h.mod.diagnoseRqbitExecutable({ streamKernel: { skipIntegrityCheck: true }, executable: cand });
    assert.strictEqual(d.error, null);
    assert.strictEqual(d.integrityChecked, false);
  } finally {
    distMod.readManifest = orig;
  }
});

test('B4-dist：dist-manifest 模块缺失时保持既有存在性解析语义', () => {
  const { path: cand, buf } = tmpCandidate('nodist', Buffer.from('legacy-semantics'));
  const h = loadKernel({ noDistModule: true, files: { [cand]: buf } });
  assert.strictEqual(h.mod.resolveRqbitExecutable({ executable: cand }), path.resolve(cand));
  const d = h.mod.diagnoseRqbitExecutable({ executable: cand });
  assert.strictEqual(d.integrityChecked, false);
  assert.strictEqual(d.error, null);
});

test('B4-dist：校验模块缺失时经注入 logger 告警一次（跳过但不静默）', () => {
  const { path: cand, buf } = tmpCandidate('warn', Buffer.from('self-built'));
  const logs = [];
  const h = loadKernel({ noDistModule: true, files: { [cand]: buf } });
  h.mod.createStreamKernel({
    executable: cand,
    dataDir: path.join(ROOT, '_scratch', 'b4-probe', 'kernel-data'),
    watchdog: false,
    logger: (...a) => logs.push(a.join(' ')),
  });
  assert.strictEqual(logs.length, 1, '应有一次告警');
  assert.match(logs[0], /rqbit 分发校验模块不可用/);
});

test('B4-dist：缺二进制仍为 RQBIT_NOT_FOUND（校验开启不改变缺文件语义）', () => {
  const orig = distMod.readManifest;
  distMod.readManifest = () => ({ version: '9.1.0', sha256: 'c'.repeat(64), sizeBytes: 1 });
  try {
    const h = loadKernel({ existsSync: () => false });
    const d = h.mod.diagnoseRqbitExecutable({ executable: 'Z:/missing/rqbit.exe' });
    assert.strictEqual(d.found, null);
    assert.strictEqual(d.error, 'RQBIT_NOT_FOUND');
    assert.ok(d.hint.includes('_up_/resources/rqbit'), d.hint);
  } finally {
    distMod.readManifest = orig;
  }
});

test('B4-dist：start() 对校验失败抛固定码且不拉起子进程', async () => {
  const orig = distMod.readManifest;
  const { path: cand, buf } = tmpCandidate('start-reject', Buffer.from('wrong'));
  distMod.readManifest = () => ({ version: '9.1.0', sha256: 'd'.repeat(64), sizeBytes: buf.length });
  try {
    const h = loadKernel({
      files: { [cand]: buf },
      existsSync: (p) => p === cand,
    });
    const kernel = h.mod.createStreamKernel({
      executable: cand,
      dataDir: path.join(ROOT, '_scratch', 'b4-probe', 'kernel-data'),
      readyTimeoutMs: 300,
      watchdog: false,
      logger: () => {},
    });
    await assert.rejects(kernel.start(), /RQBIT_CHECKSUM_MISMATCH/);
    assert.strictEqual(h.procs.length, 0, '校验失败不得 spawn 子进程');
  } finally {
    distMod.readManifest = orig;
  }
});

// ---------------------------------------------------------------------------
//  3. 打包配置与构建脚本
// ---------------------------------------------------------------------------

test('B4-dist：extraResources 目标命中内核解析候选，许可证文本随包', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const entries = pkg.build.extraResources || [];
  const binEntry = entries.find((e) => e.from === '_up_/resources/rqbit');
  assert.ok(binEntry, '应配置 _up_/resources/rqbit 的 extraResources');
  assert.strictEqual(binEntry.to, 'resources/rqbit');
  assert.deepStrictEqual(binEntry.filter, ['**/*']);

  const licEntry = entries.find((e) => e.from === 'licenses/rqbit');
  assert.ok(licEntry, '许可证目录应随包');

  const beta = JSON.parse(fs.readFileSync(path.join(ROOT, 'electron-builder.internal-beta.json'), 'utf8'));
  const betaBin = (beta.extraResources || []).find((e) => e.from === '_up_/resources/rqbit');
  assert.ok(betaBin, '内部灰度配置也需同款 extraResources');
  assert.strictEqual(betaBin.to, 'resources/rqbit');
  const licenseText = fs.readFileSync(path.join(ROOT, 'licenses', 'rqbit', 'LICENSE.Apache-2.0.txt'), 'utf8');
  assert.match(licenseText, /Apache License/);
  assert.match(licenseText, /Version 2\.0, January 2004/);
  assert.match(licenseText, /http:\/\/www\.apache\.org\/licenses\//);

  // 解析候选在 Electron 打包后应包含 <resourcesPath>/resources/rqbit/rqbit.exe
  const fakeProcess = Object.create(process);
  fakeProcess.resourcesPath = 'X:/Stellaflix/resources';
  const h = loadKernel({ noDistModule: true, existsSync: () => false, process: fakeProcess });
  const cands = h.mod.collectRqbitCandidates({});
  assert.ok(
    cands.some((p) => p === path.join('X:', 'Stellaflix', 'resources', 'resources', 'rqbit', 'rqbit.exe')),
    '打包候选缺失：' + cands.join(' | '),
  );
});

test('B4-dist：构建脚本导出清单元数据，缺二进制报 RQBIT_BINARY_MISSING', () => {
  assert.strictEqual(buildScript.META.version, '9.1.0');
  assert.strictEqual(buildScript.META.license, 'Apache-2.0');
  assert.ok(buildScript.MANIFEST_PATH.endsWith(['desktop', 'stream-kernel', 'rqbit-dist.json'].join(path.sep)));
  assert.strictEqual(
    JSON.parse(fs.readFileSync(buildScript.MANIFEST_PATH, 'utf8')).sha256,
    buildScript.OFFICIAL.sha256,
    '入库清单应锚定官方基准',
  );
  assert.throws(
    () => buildScript.buildManifest(path.join(os.tmpdir(), 'sfv-b4-definitely-missing.exe')),
    /RQBIT_BINARY_MISSING/,
  );
});

test('B4-dist：构建脚本独立基准——非官方二进制默认拒绝写入清单', () => {
  assert.match(buildScript.OFFICIAL.sha256, /^[a-f0-9]{64}$/);
  assert.ok(buildScript.OFFICIAL.sizeBytes > 0);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfv-b4-baseline-'));
  try {
    const fake = path.join(dir, 'rqbit.exe');
    fs.writeFileSync(fake, Buffer.from('not-the-official-build'));
    const before = fs.readFileSync(buildScript.MANIFEST_PATH, 'utf8');

    assert.throws(() => buildScript.buildManifest(fake), /RQBIT_BINARY_MISMATCH/);
    assert.strictEqual(
      fs.readFileSync(buildScript.MANIFEST_PATH, 'utf8'),
      before,
      '失败不得改写已入库清单（防循环锚点）',
    );

    // 显式 --accept-mismatch 放行：写临时清单并留审计标记，不触碰入库文件
    const out = path.join(dir, 'manifest.json');
    const { manifest } = buildScript.buildManifest(fake, { acceptMismatch: true, manifestPath: out });
    assert.strictEqual(manifest.officialMismatchAccepted, true);
    assert.strictEqual(
      manifest.sha256,
      crypto.createHash('sha256').update(fs.readFileSync(fake)).digest('hex'),
    );
    assert.ok(fs.existsSync(out));
    assert.strictEqual(fs.readFileSync(buildScript.MANIFEST_PATH, 'utf8'), before, '接受路径也不得改写入库清单');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('D1-rqbit：verifiedAt 构建期生成（当天日期），不写死', () => {
  const stamp = buildScript.todayStamp();
  assert.match(stamp, /^\d{4}-\d{2}-\d{2}$/);
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  assert.strictEqual(stamp, now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate()));
  assert.strictEqual(buildScript.todayStamp(new Date(2026, 11, 7)), '2026-12-07', '注入时钟应可复现');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfv-d1-rqbit-'));
  try {
    const fake = path.join(dir, 'rqbit.exe');
    fs.writeFileSync(fake, Buffer.from('self-built-d1'));
    const out = path.join(dir, 'manifest.json');
    const { manifest } = buildScript.buildManifest(fake, { acceptMismatch: true, manifestPath: out });
    assert.strictEqual(manifest.verifiedAt, stamp, '清单 verifiedAt 应为构建当天');
    assert.ok(!('verifiedAt' in buildScript.META), 'META 不应再固化日期');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('D1-rqbit：校验失败 hint 改为「开发者自用构建」口径（普通用户不可达开关）', () => {
  const orig = distMod.readManifest;
  const { path: cand, buf } = tmpCandidate('hint-d1', Buffer.from('wrong-binary-d1'));
  try {
    distMod.readManifest = () => ({ version: '9.1.0', sha256: 'a'.repeat(64), sizeBytes: buf.length });
    const h = loadKernel({ files: { [cand]: buf } });
    const d = h.mod.diagnoseRqbitExecutable({ executable: cand });
    assert.strictEqual(d.error, 'RQBIT_CHECKSUM_MISMATCH');
    assert.ok(d.hint.includes('开发者自用构建'), d.hint);
    assert.ok(d.hint.includes('普通用户'), d.hint);

    distMod.readManifest = () => null;
    const h2 = loadKernel({ files: { [cand]: buf } });
    const d2 = h2.mod.diagnoseRqbitExecutable({ executable: cand });
    assert.strictEqual(d2.error, 'RQBIT_DIST_MANIFEST_INVALID');
    assert.ok(d2.hint.includes('开发者自用构建'), d2.hint);
    assert.ok(d2.hint.includes('普通用户'), d2.hint);
  } finally {
    distMod.readManifest = orig;
  }
});
