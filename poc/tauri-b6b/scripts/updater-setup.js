#!/usr/bin/env node
'use strict';

// Stellaflix Tauri PoC —— Batch 6B P6 更新链路探针驱动。
//
// 职责：
//   1) 生成 minisign 签名密钥（tauri signer generate），把公钥填进 tauri.conf.json；
//   2) 以 TAURI_SIGNING_PRIVATE_KEY 构建两个版本（v0.1.0 / v0.2.0，NSIS + updater 工件）；
//   3) 静默安装 v0.1.0 到 _install-probe/（探针沙盒，不污染真实安装）；
//   4) 启动一个本地 manifest 服务器模拟 GitHub Releases JSON（含 latest.json）；
//   5) 通过 CDP 驱动 poc_p6_update_check 验证：
//      a) 镜像回退：不可达端点在前 + 可达端点在后 → 逐端点尝试并命中第二个；
//      b) 坏签名：篡改 signature → 更新必须失败（安全红线）；
//      c) download_and_install → NSIS 静默升级 → DisplayVersion 变为 0.2.0；
//   6) 卸载清理（uninstaller /S），删除 _install-probe。
//
// 用法：
//   node scripts/updater-setup.js --keygen           # 仅生成密钥并填充公钥
//   node scripts/updater-setup.js --build            # 构建两个版本（需已 keygen）
//   node scripts/updater-setup.js --verify           # 安装 v0.1.0 → 全链路验证 → 清理
//   node scripts/updater-setup.js --all              # keygen + build + verify

const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn, execFileSync } = require('child_process');
const cdp = require('./cdp');

const crypto = require('crypto');

const B6B_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(B6B_ROOT, '..', '..');
const TAURI_DIR = path.join(B6B_ROOT, 'probe', 'src-tauri');
const CONF = path.join(TAURI_DIR, 'tauri.conf.json');
const KEYS_DIR = path.join(B6B_ROOT, 'keys');
const INSTALL_DIR = path.join(B6B_ROOT, '_install-probe');
const OUT_DIR = path.join(REPO_ROOT, 'outputs', 'perf', 'b6b', 'verify');
const BUNDLE_DIR = path.join(TAURI_DIR, 'target', 'release', 'bundle');
const NSIS_DIR = path.join(BUNDLE_DIR, 'nsis');
const UPDATER_DIR = path.join(BUNDLE_DIR, 'updater');
const MANIFEST_PORT = 3177;
const CDP_PORT = 9353;
const APP_PORT = 3181;
// Windows 上 execFileSync('npx') 会 ENOENT（不解析 .cmd shim），直接调本地 CLI 入口。
const TAURI_CLI = path.join(B6B_ROOT, 'node_modules', '@tauri-apps', 'cli', 'tauri.js');
const REG_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\stellaflix-poc-b6b';

function sh(cmd, args, opts) {
  const o = opts || {};
  console.log(`  $ ${cmd} ${args.join(' ')}`);
  return execFileSync(cmd, args, {
    stdio: o.quiet ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    encoding: 'utf8',
    timeout: o.timeout || 600000,
    maxBuffer: 64 * 1024 * 1024,
    env: Object.assign({}, process.env, o.env || {}),
    cwd: o.cwd || TAURI_DIR,
  });
}

function shNoFail(cmd, args, opts) {
  try { return sh(cmd, args, opts); } catch (err) { return String(err.stdout || '') + String(err.stderr || ''); }
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function cargoPath() {
  const cargo = path.join(process.env.USERPROFILE || '', '.cargo', 'bin');
  return Object.assign({}, process.env, { PATH: `${cargo};${process.env.PATH || ''}` });
}

// ── 步骤 1：密钥与公钥填充 ────────────────────────────────────────────────

function keygen() {
  fs.mkdirSync(KEYS_DIR, { recursive: true });
  const password = 'b6b-poc-password';
  if (fs.existsSync(path.join(KEYS_DIR, 'b6b.key')) && fs.existsSync(path.join(KEYS_DIR, 'b6b.key.pub'))) {
    console.log('密钥已存在，跳过 keygen');
  } else {
    sh(process.execPath, [TAURI_CLI, 'signer', 'generate', '-w', path.join(KEYS_DIR, 'b6b.key'), '--password', password, '--force'],
      { cwd: B6B_ROOT, env: cargoPath() });
  }
  const pubkey = fs.readFileSync(path.join(KEYS_DIR, 'b6b.key.pub'), 'utf8').trim();
  const conf = JSON.parse(fs.readFileSync(CONF, 'utf8'));
  conf.plugins = conf.plugins || {};
  conf.plugins.updater = conf.plugins.updater || {};
  conf.plugins.updater.pubkey = pubkey;
  // 发布构建默认拒绝 http 端点（tauri-plugin-updater 的 InsecureTransportProtocol 校验）。
  // P6 需要对着本地 manifest 服务器跑完整链路，这里显式打开官方开关；生产配置必须保持 false。
  conf.plugins.updater.dangerousInsecureTransportProtocol = true;
  fs.writeFileSync(CONF, JSON.stringify(conf, null, 2) + '\n');
  console.log('公钥已写入 tauri.conf.json');
  return { pubkey, password };
}

// ── 步骤 2：双版本签名构建 ────────────────────────────────────────────────

function setVersion(v) {
  const conf = JSON.parse(fs.readFileSync(CONF, 'utf8'));
  conf.version = v; // 只改版本号：多写任何未定义字段都会被 tauri 配置校验拒绝
  fs.writeFileSync(CONF, JSON.stringify(conf, null, 2) + '\n');
}

function sha256File(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

// 防止把 PoC 配置/密钥带进生产构建：构建前校验应用标识。
function assertPocConf() {
  const conf = JSON.parse(fs.readFileSync(CONF, 'utf8'));
  if (conf.productName !== 'stellaflix-poc-b6b') {
    throw new Error(`拒绝构建：tauri.conf.json 的 productName 是 "${conf.productName}"，不是 stellaflix-poc-b6b`);
  }
  if (!conf.plugins || !conf.plugins.updater || conf.plugins.updater.dangerousInsecureTransportProtocol !== true) {
    console.warn('警告：dangerousInsecureTransportProtocol 未开启，P6 的本地 http manifest 会被 tauri-plugin-updater 拒绝');
  }
}

function buildVersion(v, password) {
  assertPocConf();
  setVersion(v);
  const env = Object.assign({}, cargoPath(), {
    TAURI_SIGNING_PRIVATE_KEY: path.join(KEYS_DIR, 'b6b.key'),
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: password,
  });
  sh(process.execPath, [TAURI_CLI, 'build', '--config', CONF, '--bundles', 'nsis'],
    { cwd: B6B_ROOT, env, timeout: 1200000 });
}

function collectArtifacts(v) {
  const out = { nsis: [], updater: [] };
  const walk = (dir, emit) => {
    if (!fs.existsSync(dir)) return;
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name);
      const st = fs.statSync(p);
      if (st.isDirectory()) walk(p, emit);
      else emit({ file: p, size: st.size });
    }
  };
  // Tauri v2 把 updater 签名（.sig）和 NSIS 安装器放在同一个 bundle/nsis 目录下，
  // 没有独立的 bundle/updater 目录 —— 这里按扩展名分流。
  walk(NSIS_DIR, (a) => (a.file.endsWith('.sig') ? out.updater.push(a) : out.nsis.push(a)));
  walk(UPDATER_DIR, (a) => out.updater.push(a));
  // 按版本号过滤：bundle 目录跨版本复用，只挑当前版本的工件
  out.nsis = out.nsis.filter((a) => a.file.includes(`_${v}_`) || a.file.includes(`-${v}-`));
  out.updater = out.updater.filter((a) => a.file.includes(`_${v}_`) || a.file.includes(`-${v}-`));
  return out;
}

// ── 步骤 3：NSIS 静默安装 v0.1.0 ─────────────────────────────────────────

function installSilent(nsisExe) {
  fs.mkdirSync(INSTALL_DIR, { recursive: true });
  // NSIS 安装器静默模式 /S；安装目录用 /D（必须是不带引号的最后一个参数）。
  sh(nsisExe, ['/S', `/D=${INSTALL_DIR}`], { quiet: true, timeout: 180000 });
  const exe = path.join(INSTALL_DIR, 'stellaflix-poc-b6b.exe');
  if (!fs.existsSync(exe)) throw new Error('静默安装后未找到主程序: ' + exe);
  return exe;
}

function registryVersion() {
  const out = shNoFail('reg.exe', ['query', REG_KEY, '/v', 'DisplayVersion'], { quiet: true });
  const m = out.match(/DisplayVersion\s+REG_SZ\s+(\S+)/);
  return m ? m[1] : null;
}

// ── 步骤 4：本地 manifest 服务器（模拟 GitHub Releases） ─────────────────

function startManifestServer(signatures) {
  // latest.json 使用 tauri-plugin-updater 的静态 JSON 格式。
  let current = signatures;
  const latestBody = () => JSON.stringify({
    version: current.version,
    notes: 'B6B updater probe release',
    pub_date: new Date().toISOString(),
    platforms: {
      'windows-x86_64': {
        signature: current.signature,
        url: `http://127.0.0.1:${MANIFEST_PORT}/download/stellaflix-poc-b6b_${current.version}_x64-setup.exe`,
      },
    },
  });
  let installerBytes = null;
  let installerName = null;
  const loadInstaller = () => {
    if (current.installerFile === installerName) return;
    installerBytes = fs.readFileSync(current.installerFile);
    installerName = current.installerFile;
  };
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/releases/latest.json')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(latestBody());
    } else if (req.url.startsWith('/download/')) {
      loadInstaller();
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': installerBytes.length,
      });
      res.end(installerBytes);
    } else {
      res.writeHead(404);
      res.end('not found');
    }
  });
  // 返回具名对象而不是带属性的 Promise：await 会拆掉 Promise 上的自定义属性。
  return new Promise((resolve) => {
    server.listen(MANIFEST_PORT, '127.0.0.1', () => resolve({
      server,
      swap: (next) => { current = next; },
    }));
  });
}

// ── 步骤 5：CDP 驱动更新链路验证 ─────────────────────────────────────────

async function connectMainPage(timeoutMs) {
  const deadline = Date.now() + (timeoutMs || 60000);
  while (Date.now() < deadline) {
    let targets = [];
    try { targets = await cdp.listTargets(CDP_PORT); } catch (_e) { /* not ready */ }
    const page = targets.find((t) => t.type === 'page' && (t.title || '').includes('Stellaflix PoC B6B'));
    if (page) return cdp.connect(page.webSocketDebuggerUrl);
    await sleep(300);
  }
  throw new Error('CDP_PAGE_NOT_FOUND');
}

// CDP evaluate 无内建超时：安装过程中页面销毁会让 promise 永久挂起，统一加保护。
const INVOKE_TIMEOUT_MS = 90000;

async function invoke(conn, cmd, args, timeoutMs) {
  // 把 rejection 包装成值返回：CDP 的 "Uncaught (in promise)" 会吞掉真实错误文本。
  const expression = `window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args || {})})`
    + `.then((v) => ({ ok: true, v })).catch((e) => ({ ok: false, e: String(e) }))`;
  const limit = timeoutMs || INVOKE_TIMEOUT_MS;
  return Promise.race([
    cdp.evaluate(conn, expression, { awaitPromise: true }),
    sleep(limit).then(() => ({ ok: false, e: `INVOKE_TIMEOUT(${limit}ms)` })),
  ]);
}

async function invokeOrThrow(conn, cmd, args, timeoutMs) {
  const raw = await invoke(conn, cmd, args, timeoutMs);
  if (raw && raw.ok === false) throw new Error(String(raw.e));
  return raw ? raw.v : raw;
}

// 「坏签名」的正解：用另一把密钥对同一安装器签名。
// 结构完整、能正常解码，但签名者公钥与 manifest 配置的公钥不符 → 验签必败。
function makeWrongKeySignature(installerFile, password) {
  const wrongKey = path.join(KEYS_DIR, 'b6b-wrong.key');
  if (!fs.existsSync(wrongKey)) {
    sh(process.execPath,
      [TAURI_CLI, 'signer', 'generate', '-w', wrongKey, '--password', password, '--force'],
      { cwd: B6B_ROOT, env: cargoPath() });
  }
  const dir = path.join(OUT_DIR, 'p6-wrong-key');
  fs.mkdirSync(dir, { recursive: true });
  const copy = path.join(dir, path.basename(installerFile));
  fs.copyFileSync(installerFile, copy);
  sh(process.execPath,
    [TAURI_CLI, 'signer', 'sign', '-f', wrongKey, '-p', password, '--app-version', '0.2.0', copy],
    { cwd: B6B_ROOT, env: cargoPath() });
  const sig = `${copy}.sig`;
  if (!fs.existsSync(sig)) throw new Error('wrong-key 签名生成失败: ' + sig);
  return fs.readFileSync(sig, 'utf8').trim();
}

function launchProbe(exe) {
  const child = spawn(exe, [], {
    env: Object.assign({}, process.env, {
      POC_HTTP_PORT: String(APP_PORT),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${CDP_PORT}`,
    }),
    windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
  });
  return child;
}

async function verifyChain(v100, v200, password, results) {
  const ok = (label, pass, detail) => {
    results.push({ label, ok: !!pass, detail: detail === undefined ? null : detail });
    console.log(`  [${pass ? 'PASS' : 'FAIL'}] ${label}`);
    if (!pass) console.log(`        ${JSON.stringify(detail).slice(0, 600)}`);
    if (!pass) process.exitCode = 1;
  };
  const note = (label, detail) => {
    results.push({ label, ok: null, detail });
    console.log(`  [NOTE] ${label} ${JSON.stringify(detail)}`);
  };

  const exePath0 = path.join(INSTALL_DIR, 'stellaflix-poc-b6b.exe');
  const exeGone = async (timeoutMs) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (!fs.existsSync(exePath0)) return true;
      await sleep(1000);
    }
    return !fs.existsSync(exePath0);
  };
  // 中途失败也必须清干净：否则残留的安装目录 + HKCU 卸载表会让下一次 --all
  // 读到旧版本号，把「没升级」误判成 PASS。NSIS 卸载器是异步的，必须等它删完主程序。
  const cleanupInstall = async () => {
    const unins = path.join(INSTALL_DIR, 'uninstall.exe');
    if (fs.existsSync(unins)) shNoFail(unins, ['/S'], { quiet: true, timeout: 120000 });
    await exeGone(90000);
    shNoFail('cmd.exe', ['/c', 'rmdir', '/s', '/q', INSTALL_DIR], { quiet: true });
  };

  const exe = installSilent(v100.nsis[0].file);
  const regV1 = registryVersion();
  ok('NSIS 静默安装 v0.1.0（DisplayVersion 注册表验证）', regV1 === '0.1.0', { regV1, exe });
  const hashBefore = fs.existsSync(exePath0) ? sha256File(exePath0) : null;

  // v0.2.0 工件：好签名 + 篡改后的坏签名
  const sigFile = v200.updater.find((a) => a.file.endsWith('.sig'));
  const installerFile = v200.nsis[0].file;
  if (!sigFile) throw new Error('v0.2.0 缺少 .sig 工件: ' + JSON.stringify(v200));
  const goodSignature = fs.readFileSync(sigFile.file, 'utf8').trim();
  // 坏签名 = 另一把密钥对同一安装器签出的真签名（结构合法、验签必败）。
  // 直接篡改字节只能证明「解码失败会拒绝」，证明不了「验签失败会被拒绝」。
  const badSignature = makeWrongKeySignature(installerFile, password);

  const manifest = await startManifestServer({ version: '0.2.0', signature: goodSignature, installerFile });
  const server = manifest.server;
  const manifestUrl = `http://127.0.0.1:${MANIFEST_PORT}/releases/latest.json`;

  const child = launchProbe(exe);
  let conn = null;
  try {
    conn = await connectMainPage(45000);

    // a) 镜像回退：不可达端点在前 + 可达端点在后
    const fallback = await invokeOrThrow(conn, 'poc_p6_update_check', {
      endpoints: ['http://127.0.0.1:59999/unreachable/releases/latest.json', manifestUrl],
    });
    ok('镜像回退：第一个端点不可达 → 尝试第二个并命中', fallback && fallback.ok === true && fallback.version === '0.2.0', fallback);
    const attempts = (fallback && fallback.attempts) || [];
    ok('逐端点尝试记录完整（2 次，第 1 次失败）', attempts.length === 2 && attempts[0].ok === false && attempts[1].ok === true, attempts);

    // b) 坏签名：check 能拿到元数据（签名在下载/安装期验证），download_and_install 必须失败。
    manifest.swap({ version: '0.2.0', signature: badSignature, installerFile });
    let badErr = null;
    try {
      // 30s：真被拒绝应当立即返回；拖到超时说明没走验签失败路径，不能算通过。
      await invokeOrThrow(conn, 'poc_p6_update_install', { endpoint: manifestUrl }, 30000);
    } catch (err) { badErr = String(err.message || err); }
    // 必须同时满足：走了安装器失败路径，且失败原因指向签名校验（而不是解析/网络）。
    const rejected = badErr !== null && badErr.includes('UPDATER_INSTALL_FAILED');
    const decodeFailure = /could not be decoded|valid base64|invalid base64|Invalid encoding/i.test(badErr || '');
    const signatureCause = !decodeFailure && /signature|verify|minisign|sign/i.test(badErr || '');
    ok('坏签名：download_and_install 拒绝安装（验签失败且探针存活）', rejected && signatureCause, badErr || '未报错');
    const stillAlive = await invokeOrThrow(conn, 'poc_probe_state', {});
    ok('坏签名失败后探针进程仍存活', !!(stillAlive && stillAlive.pid), { pid: stillAlive && stillAlive.pid });
    note('坏签名错误细节', badErr);

    // c) download_and_install（恢复好签名 manifest，NSIS 静默升级到 0.2.0）
    manifest.swap({ version: '0.2.0', signature: goodSignature, installerFile });
    note('开始 download_and_install（静默升级到 0.2.0）', { installer: installerFile });
    // 探针进程会在安装时退出（NSIS 静默更新要求关闭旧实例），promise 不会 resolve —— 这是预期语义。
    try {
      await Promise.race([
        invokeOrThrow(conn, 'poc_p6_update_install', { endpoint: manifestUrl }),
        sleep(60000).then(() => { throw new Error('INSTALL_DID_NOT_REPORT'); }),
      ]);
      // 若 install promise 成功返回（未重启），也算通过 —— 以注册表版本为准。
    } catch (err) {
      if (!String(err.message || err).includes('INSTALL_DID_NOT_REPORT')) {
        ok('download_and_install 抛出非预期错误', false, String(err.message || err));
      }
    }
    note('download_and_install 已发出（应用退出/安装器接管，结果以下面注册表为准）', null);

    // 等待安装完成并验证版本变化
    let regV2 = null;
    const deadline = Date.now() + 120000;
    while (Date.now() < deadline) {
      await sleep(3000);
      regV2 = registryVersion();
      if (regV2 === '0.2.0') break;
    }
    ok('升级后 DisplayVersion = 0.2.0', regV2 === '0.2.0', { regV2 });
    server.close();

    // 光看注册表不够：只写卸载表也能把版本号改掉。二进制 hash 必须真的变了。
    const hashAfter = fs.existsSync(exePath0) ? sha256File(exePath0) : null;
    ok('升级确实替换了二进制（sha256 变化）',
      !!hashBefore && !!hashAfter && hashBefore !== hashAfter,
      { before: hashBefore && hashBefore.slice(0, 16), after: hashAfter && hashAfter.slice(0, 16) });

    // d) 升级后的二进制可再次启动（版本 0.2.0）
    const exe2 = path.join(INSTALL_DIR, 'stellaflix-poc-b6b.exe');
    ok('升级后主程序存在', fs.existsSync(exe2), { exe2 });
    if (fs.existsSync(exe2)) {
      const child2 = launchProbe(exe2);
      let conn2 = null;
      try {
        conn2 = await connectMainPage(45000);
        const ver = await invokeOrThrow(conn2, 'poc_probe_state', {});
        ok('升级后探针可正常启动并响应桥', !!(ver && ver.pid), { pid: ver && ver.pid });
      } finally {
        if (conn2) conn2.close();
        try { child2.kill(); } catch (_e) { /* ignore */ }
      }
    }
  } finally {
    if (conn) conn.close();
    try { child.kill(); } catch (_e) { /* ignore */ }
    try { server.close(); } catch (_e) { /* ignore */ }
    await cleanupInstall();
  }

  // 卸载清理（finally 已清过一次；这里再跑一遍并断言结果）
  await cleanupInstall();
  const gone = !fs.existsSync(exePath0);
  ok('卸载清理完成（主程序与安装目录已移除）', gone, { installDir: INSTALL_DIR, stillThere: fs.existsSync(INSTALL_DIR) });
  shNoFail('cmd.exe', ['/c', 'rmdir', '/s', '/q', INSTALL_DIR], { quiet: true });
}

// ── 主流程 ───────────────────────────────────────────────────────────────

const MODES = ['keygen', 'build', 'collect', 'verify', 'all'];

function parseArgs(argv) {
  const out = { mode: 'all', modes: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const key = String(argv[i]).replace(/^--/, '');
    if (MODES.includes(key)) {
      out.modes.push(key);
      out.mode = key;
    }
  }
  // --all 已包含构建+验证，再叠加具体模式会让 mode 被覆盖成后者（静默丢掉构建步骤）。
  if (out.modes.length > 1) {
    throw new Error(`模式互斥，请勿同时指定: ${out.modes.join(' ')}`);
  }
  return out;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const results = [];
  const password = 'b6b-poc-password';

  if (opts.mode === 'keygen' || opts.mode === 'all') keygen();

  const writeArtifacts = (v100, v200, label) => {
    fs.writeFileSync(path.join(OUT_DIR, 'p6-artifacts.json'), JSON.stringify({ v100, v200 }, null, 2));
    console.log(`工件清单已写入 outputs/perf/b6b/verify/p6-artifacts.json（${label}）`);
  };

  if (opts.mode === 'build' || opts.mode === 'all') {
    buildVersion('0.1.0', password);
    const v100 = collectArtifacts('0.1.0');
    buildVersion('0.2.0', password);
    const v200 = collectArtifacts('0.2.0');
    writeArtifacts(v100, v200, '两个版本构建完成');
    if (opts.mode === 'build') return;
  }

  // 只从磁盘重新收集（改了 collectArtifacts 的口径后无需重新构建就能重跑验证）。
  if (opts.mode === 'collect') {
    writeArtifacts(collectArtifacts('0.1.0'), collectArtifacts('0.2.0'), '重新收集');
    return;
  }

  if (opts.mode === 'verify' || opts.mode === 'all') {
    const artifactsPath = path.join(OUT_DIR, 'p6-artifacts.json');
    if (!fs.existsSync(artifactsPath)) throw new Error('缺少构建工件清单（先跑 --build）');
    const { v100, v200 } = JSON.parse(fs.readFileSync(artifactsPath, 'utf8'));
    if (!v100.nsis.length || !v200.nsis.length) throw new Error('构建工件不完整: ' + JSON.stringify({ v100, v200 }));
    await verifyChain(v100, v200, password, results);
    const pass = results.filter((r) => r.ok !== null);
    fs.writeFileSync(path.join(OUT_DIR, 'verify-P6.json'), JSON.stringify({
      generatedAt: new Date().toISOString(),
      items: results,
      pass: pass.length > 0 && pass.every((r) => r.ok),
      passCount: pass.filter((r) => r.ok).length,
      totalChecks: pass.length,
    }, null, 2));
    console.log(`\nP6 结果写入 outputs/perf/b6b/verify/verify-P6.json（${pass.filter((r) => r.ok).length}/${pass.length} 通过）`);
  }
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
