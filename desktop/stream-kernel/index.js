'use strict';

/**
 * Stellaflare 影视态 — TorrServer sidecar 进程托管 (stream-kernel/index.js)
 * ----------------------------------------------------------------------------
 * 职责：解析/定位 TorrServer 可执行文件，spawn 并托管（Windows Job Object），
 * 探活就绪，提供本地 HTTP 客户端句柄与幂等 stop，附带轻量看门狗。
 *
 * 启动参数全部走数组、不经 shell（见 buildTorrserverLaunchArgs）。安全默认：
 *   - HTTP API 仅回环 127.0.0.1:随机高位端口（监听 0 由系统分配后关闭）；
 *   - 随机强 Basic Auth，经官方 --httpauth + <dataDir>/accs.db 注入账户；
 *   - listenIp 可由 cfg.listenIp 配置（默认仅回环，收紧攻击面；
 *     注意：改成 0.0.0.0 / :: 会把 HTTP API 与 accs.db 暴露到局域网）。
 *
 * 合规边界（与用户约定一致）：内核只处理用户自行添加的磁力任务；BT 仅为本机
 * 播放消费；不提供任何导航/搜索/站点入口；Basic Auth 凭据与 URL 绝不落日志。
 *
 * 「不做种」口径：上传默认关闭（DisableUpload=true），任务播后 / 删除时经
 * `client.remove(hash, { deleteFiles })` 清理，非常驻做种；删除通道
 * （ipc-video stream-delete）与 huilian-player-bar 播毕均复用该通道。
 *
 * Windows Job Object 托管语义与 download-manager.js :118-134 一致：
 *   typeof (jobObject && jobObject.assign) === 'function' 守卫 + 局部 pid 引用 +
 *   try/catch + Promise.resolve 包裹；非 Windows / 无 assign 时降级为普通 kill。
 *
 * 分发校验：解析命中后按 desktop/stream-kernel/torrserver-dist.json 做 SHA256
 * 轻校验，失败报 TORRSERVER_CHECKSUM_MISMATCH（固定码，不静默）；可用
 * torrserver.skipIntegrityCheck=true 显式跳过（仅开发者自用构建场景）。
 */

const { spawn, spawnSync } = require('child_process');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const requiredJobObject = require('../win32-job-object');

// TorrServer 客户端与分发校验器。
// 走「拿到函数才启用」的守卫：vm 沙盒可能注入空模块，此时 TorrServer 托管入口
// 保持可用但校验降级，不因依赖缺失拖垮模块加载。
let createTorrserverClient = null;
try {
  const m = require('./torrserver-client');
  if (m && typeof m.createTorrserverClient === 'function') createTorrserverClient = m.createTorrserverClient;
} catch (_) { /* 嵌入/裁剪环境：TorrServer 客户端不可用，托管入口会明确报错 */ }
let verifyTorrserverCandidate = null;
let torrserverDistLoadError = '';
try {
  const dist = require('./torrserver-dist');
  if (dist && typeof dist.verifyTorrserverCandidate === 'function') verifyTorrserverCandidate = dist.verifyTorrserverCandidate;
  else torrserverDistLoadError = 'torrserver-dist 未导出 verifyTorrserverCandidate';
} catch (e) {
  torrserverDistLoadError = String((e && e.message) || e);
}

// ---------------------------------------------------------------------------
//  可执行文件解析
// ---------------------------------------------------------------------------

function safeExists(p) {
  try { return !!p && fs.existsSync(p); } catch (_) { return false; }
}

// ---------------------------------------------------------------------------
//  随机端口 / 随机口令
// ---------------------------------------------------------------------------

/**
 * 取空闲端口：listen(0) 让系统分配后立即关闭。
 * 说明：未采用「20000–60000 随机盲选」，因为盲选无法避免选中已占用端口；
 * OS 分配的临时端口同样是高位随机端口，残留的极小 TOCTOU 窗口由内核绑定失败
 * → 就绪超时兜底。需要固定端口时可传 cfg.port。
 *
 * 错误码可注入：默认 TORRSERVER_PORT_FAILED；调用方也可显式传其它前缀。
 */
function pickFreePort(opts) {
  const o = opts || {};
  const failedCode = typeof o.portFailedCode === 'string' && o.portFailedCode
    ? o.portFailedCode : 'TORRSERVER_PORT_FAILED';
  return new Promise((resolve, reject) => {
    let srv;
    try {
      srv = net.createServer();
    } catch (err) {
      reject(new Error(failedCode));
      return;
    }
    srv.on('error', () => reject(new Error(failedCode)));
    try {
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address();
        const port = addr && addr.port;
        srv.close(() => {
          if (port) resolve(port);
          else reject(new Error(failedCode));
        });
      });
    } catch (err) {
      reject(new Error(failedCode));
    }
  });
}

/**
 * 随机强口令。TorrServer 侧因官方 --httpauth 机制必须把账户写入
 * <dataDir>/accs.db（见 writeAccsDb），属引擎所迫的持久化，与「不落盘」口径的
 * 差异已在计划 §3 登记；凭据绝不写日志。
 */
function randomPassword() {
  return crypto.randomBytes(20).toString('base64url');
}

// ---------------------------------------------------------------------------
//  进程树回收（对齐 download-manager.killProcessTree）
// ---------------------------------------------------------------------------

function killProcessTree(proc) {
  if (!proc || proc.exitCode !== null) return;
  try {
    if (process.platform === 'win32' && proc.pid) {
      spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true, timeout: 2000 });
      return;
    }
  } catch (_) { /* 降级到 proc.kill */ }
  try { proc.kill('SIGKILL'); } catch (_) {}
}

// ---------------------------------------------------------------------------
//  Job Object 托管（语义对齐 download-manager.js :118-134）
// ---------------------------------------------------------------------------

/**
 * 把子进程 pid 挂入 Windows Job Object。
 * 守卫：宿主/测试桩可能不含 assign（undefined/null/{}），裸调会 TypeError 拖垮 start()；
 * 回调只引用局部 pid；同步抛错 / 非 Promise 返回 / 延迟 settle 都不得冒泡。
 */
function assignToJobObject(jobObject, proc, logger) {
  if (!proc || !proc.pid) return;
  const pid = proc.pid;
  if (typeof (jobObject && jobObject.assign) !== 'function') {
    logger('job object unavailable pid=' + pid);
    return;
  }
  try {
    const ret = jobObject.assign(pid);
    Promise.resolve(ret).then((r) => {
      if (!r || !r.ok) logger('job assign failed pid=' + pid);
    }).catch((e) => {
      logger('job assign error pid=' + pid, e && e.message);
    });
  } catch (e) {
    logger('job assign error pid=' + pid, e && e.message);
  }
}

// ---------------------------------------------------------------------------
//  TorrServer sidecar 托管
// ---------------------------------------------------------------------------
//
// 口径留档：
//   - TorrServer 官方 MatriX.152 通过 `--port`/`--ip`/`--path` 控制监听与数据目录，
//     通过 `--httpauth` + `<path>/accs.db`（JSON: {user: password}）开启 BasicAuth；
//     随机口令必须落一份 accs.db（源码 server/web/auth/auth.go），属引擎机制所迫，
//     已在 licenses/torrserver/SOURCE.md 与计划 §3 登记。
//   - accs.db 位于 dataDir、以明文保存 BasicAuth 凭据、stop 不清理（持久）；
//     Windows 无 0600 权限保证（mode 参数被忽略）。处置候选已登记为计划 B8 决定项。
//   - HTTP API 仅绑回环（--ip 127.0.0.1）；`/stream` 存在 no-auth 直通分支，回环是硬需求。
//   - CacheSize / DisableUpload 等运行期设置经 POST /settings 下发（B1 只做默认值
//     预置，设置面板在 B2）。
//   - 启动参数全部数组不经 shell；探活 GET /echo；优雅关闭优先 GET /shutdown。

const TORRSERVER_DEFAULTS = Object.freeze({
  authUser: 'stellaflix-stream',
  timeoutMs: 30000,
  readyTimeoutMs: 15000,
  // /shutdown 独立超时预算：到点无论响应与否都立即走 SIGTERM，避免优雅关闭挂起拖住 stop。
  shutdownTimeoutMs: 3000,
  watchdog: true,
  watchdogIntervalMs: 30000,
  listenIp: '127.0.0.1',
  httpAuth: true,
  disableUpload: true,
  cacheSizeBytes: 64 * 1024 * 1024,
  // H3-E：可选落盘缓存通道（默认关）。开启后必须 UseDisk + TorrentsSavePath 双写，
  // 引擎才接受落盘（单写 UseDisk 会被静默丢弃，见 H2 §2.5 对照实验）。
  useDisk: false,
  torrentsSavePath: '',
});

/** TorrServer 专属配置归一（嵌套 cfg.torrserver 优先，另收少量顶层便捷键）。 */
function normalizeTorrserverCfg(cfg) {
  const raw = cfg && typeof cfg === 'object' ? cfg : {};
  const nested = raw.torrserver && typeof raw.torrserver === 'object' ? raw.torrserver : {};
  const pick = (k) => (nested[k] !== undefined ? nested[k] : raw[k]);
  return {
    executable: nested.executable || raw.torrserverExecutable || '',
    skipIntegrityCheck: pick('torrserverSkipIntegrityCheck') === true || pick('skipIntegrityCheck') === true,
    dataDir: pick('torrserverDataDir') || pick('dataDir') || path.join(os.tmpdir(), 'Stellaflix', 'torrserver'),
    port: Number.isFinite(Number(pick('port'))) ? Number(pick('port')) : 0,
    authUser: pick('authUser') || TORRSERVER_DEFAULTS.authUser,
    authPassword: typeof pick('authPassword') === 'string' ? pick('authPassword') : '',
    listenIp: pick('listenIp') || TORRSERVER_DEFAULTS.listenIp,
    httpAuth: pick('httpAuth') !== false,
    disableUpload: pick('disableUpload') !== false,
    cacheSizeBytes: Number.isFinite(Number(pick('cacheSizeBytes'))) && Number(pick('cacheSizeBytes')) > 0
      ? Number(pick('cacheSizeBytes')) : TORRSERVER_DEFAULTS.cacheSizeBytes,
    // H3-E：落盘开关接受 useDisk / diskCacheEnabled 两种键名（后者与设置白名单同名），
    // 未显式配置时保持默认关。保存路径只收字符串，空串表示不落盘。
    useDisk: pick('useDisk') === true || (pick('useDisk') === undefined && pick('diskCacheEnabled') === true),
    torrentsSavePath: typeof pick('torrentsSavePath') === 'string' ? pick('torrentsSavePath').trim() : '',
    timeoutMs: Number.isFinite(Number(pick('timeoutMs'))) && Number(pick('timeoutMs')) > 0
      ? Number(pick('timeoutMs')) : TORRSERVER_DEFAULTS.timeoutMs,
    readyTimeoutMs: Number.isFinite(Number(pick('readyTimeoutMs'))) && Number(pick('readyTimeoutMs')) > 0
      ? Number(pick('readyTimeoutMs')) : TORRSERVER_DEFAULTS.readyTimeoutMs,
    shutdownTimeoutMs: Number.isFinite(Number(pick('shutdownTimeoutMs'))) && Number(pick('shutdownTimeoutMs')) > 0
      ? Number(pick('shutdownTimeoutMs')) : TORRSERVER_DEFAULTS.shutdownTimeoutMs,
    watchdog: pick('watchdog') !== false,
    watchdogIntervalMs: Number.isFinite(Number(pick('watchdogIntervalMs'))) && Number(pick('watchdogIntervalMs')) > 0
      ? Number(pick('watchdogIntervalMs')) : TORRSERVER_DEFAULTS.watchdogIntervalMs,
    jobObject: pick('jobObject'),
    transport: typeof pick('transport') === 'function' ? pick('transport') : undefined,
    logger: typeof pick('logger') === 'function'
      ? pick('logger')
      : (pick('enableLogging') ? (...a) => console.log('[torrserver]', ...a) : () => {}),
  };
}

/** 按 _up_/resources 惯例收集 TorrServer 候选路径（去重，保持优先级）。 */
function collectTorrserverCandidates(cfg) {
  const ts = normalizeTorrserverCfg(cfg);
  const root = path.resolve(__dirname, '..', '..');
  const list = [];
  const push = (p) => { if (p && list.indexOf(p) === -1) list.push(p); };
  if (ts.executable) push(path.resolve(String(ts.executable)));
  const names = ['TorrServer-windows-amd64.exe', 'TorrServer-windows-amd64'];
  for (const n of names) {
    push(path.join(root, '_up_', 'resources', 'torrserver', n));
    push(path.join(root, '_up_', 'torrserver', n));
    push(path.join(root, 'resources', 'torrserver', n));
  }
  if (process.resourcesPath) {
    for (const n of names) push(path.join(process.resourcesPath, 'resources', 'torrserver', n));
    push(path.join(process.resourcesPath, 'TorrServer-windows-amd64.exe'));
  }
  return list;
}

function loadTorrserverDistManifest() {
  try {
    const dist = require('./torrserver-dist');
    if (dist && typeof dist.readManifest === 'function') return dist.readManifest();
  } catch (_) { /* vm 沙盒注入空模块等场景 */ }
  return null;
}

// officialMismatchAccepted 逃逸口：构建脚本 --accept-mismatch 时清单会带该标记。
// 运行期诊断命中这类清单只告警一次（不刷屏），提醒当前跑的是非官方基准二进制。
let torrserverMismatchWarned = false;
function warnOfficialMismatchOnce(manifest, logger) {
  if (torrserverMismatchWarned || !manifest || manifest.officialMismatchAccepted !== true) return;
  torrserverMismatchWarned = true;
  try {
    logger('[torrserver] 警告：分发清单含 officialMismatchAccepted——当前二进制与官方基准不一致，'
      + '仅供可信自用构建；请确认来源并尽快恢复官方分发包。');
  } catch (_) { /* logger 注入方自行保证不抛 */ }
}

/** 可诊断版本：命中路径、候选列表与固定错误码（不含凭据）。 */
function diagnoseTorrserverExecutable(cfg) {
  const ts = normalizeTorrserverCfg(cfg);
  const candidates = collectTorrserverCandidates(cfg);
  const wantIntegrity = !ts.skipIntegrityCheck && !!verifyTorrserverCandidate;
  const manifest = wantIntegrity ? loadTorrserverDistManifest() : null;
  if (manifest) warnOfficialMismatchOnce(manifest, ts.logger);
  if (wantIntegrity && !manifest) {
    return {
      found: null,
      candidates,
      error: 'TORRSERVER_DIST_MANIFEST_INVALID',
      hint: '未找到或无法解析 desktop/stream-kernel/torrserver-dist.json：为避免静默跳过校验，'
        + '内核拒绝启动；请重新安装官方分发包（torrserver.skipIntegrityCheck=true '
        + '仅供开发者自用构建跳过校验，普通用户不可达该开关）。',
      rejected: undefined,
      integrityChecked: false,
    };
  }
  let found = null;
  const rejected = [];
  for (const c of candidates) {
    if (!safeExists(c)) continue;
    if (!manifest) {
      if (!found) found = c;
      continue;
    }
    let r;
    try {
      r = verifyTorrserverCandidate(c, manifest, {
        readFileSync: fs.readFileSync,
        createHash: crypto.createHash,
      });
    } catch (_) {
      r = { ok: false, code: 'TORRSERVER_CHECKSUM_MISMATCH', message: 'integrity-check-error' };
    }
    if (r && r.ok) {
      if (!found) found = c;
    } else {
      rejected.push({
        path: c,
        code: (r && r.code) || 'TORRSERVER_CHECKSUM_MISMATCH',
        expected: manifest.sha256,
        actual: r && r.actual,
      });
    }
  }
  const error = found
    ? null
    : (rejected.length
      ? (rejected.some((r) => r.code === 'TORRSERVER_CHECKSUM_MISMATCH') ? 'TORRSERVER_CHECKSUM_MISMATCH' : rejected[0].code)
      : 'TORRSERVER_NOT_FOUND');
  const hint = found
    ? ''
    : (rejected.length
      ? 'TorrServer 候选未通过完整性检查：' + rejected.map((x) => x.code + '@' + x.path).join(' | ')
        + '。SHA256 预期值见 desktop/stream-kernel/torrserver-dist.json；'
        + '请改用官方 v' + (manifest.version || '') + ' 二进制。'
      : '请把 TorrServer-windows-amd64.exe 放到 _up_/resources/torrserver/'
        + '（或配置 torrserver.executable 指定绝对路径），随包分发需并入 extraResources。');
  return {
    found,
    candidates,
    error,
    hint,
    rejected: rejected.length ? rejected : undefined,
    integrityChecked: !!manifest,
  };
}

function resolveTorrserverExecutable(cfg) {
  const diag = diagnoseTorrserverExecutable(cfg);
  return diag.found;
}

/**
 * 构造 TorrServer 启动参数数组——绝不拼接 shell 字符串。
 * 形如：--port <apiPort> --ip <listenIp> --path <dataDir> [--httpauth]
 * 说明：CacheSize / DisableUpload 等运行期设置在就绪后经 POST /settings 下发。
 */
function buildTorrserverLaunchArgs(opts) {
  const o = opts || {};
  const args = [
    '--port', String(o.apiPort),
    '--ip', o.listenIp || TORRSERVER_DEFAULTS.listenIp,
    '--path', o.dataDir,
  ];
  if (o.httpAuth !== false) args.push('--httpauth');
  return args.filter((x) => x !== undefined && x !== null && x !== '');
}

/**
 * 写 accs.db（TorrServer --httpauth 的账户来源）。凭据仅落本机 dataDir，不进日志。
 * 注意：该文件随 stop 不清理（持久），且 Windows 下 mode 0o600 不被保证；
 * 处置候选（dataDir 收敛 appData / 退出清理 / ACL / 首启告知）为计划 B8 决定项。
 */
function writeAccsDb(dataDir, user, password) {
  try { fs.mkdirSync(dataDir, { recursive: true }); }
  catch (_) { throw new Error('TORRSERVER_DATA_DIR_FAILED: ' + dataDir); }
  const file = path.join(dataDir, 'accs.db');
  try {
    fs.writeFileSync(file, JSON.stringify({ [user]: password }), { mode: 0o600 });
  } catch (_) {
    throw new Error('TORRSERVER_ACCS_DB_FAILED: ' + file);
  }
  return file;
}

/**
 * 预置安全默认设置（上传默认关闭、仅回环相关 DLNA/Bonjour/UPnP 关闭）。
 * TorrServer 的 sets 为完整 BTSets 语义，这里「读-合并-写」以降低覆盖用户设置的风险；
 * 合并/写入是否 partial 生效待真机实测。失败只告警不阻断启动（B2 设置面板会复写）。
 */
async function applyTorrserverDefaults(client, ts) {
  const got = await client.settingsGet();
  if (!got || !got.ok) return { ok: false, error: (got && got.error) || 'SETTINGS_READ_FAILED' };
  const sets = Object.assign({}, got.data || {});
  sets.DisableUpload = ts.disableUpload;
  sets.EnableDLNA = false;
  sets.EnableBonjour = false;
  sets.DisableUPNP = true;
  sets.CacheSize = ts.cacheSizeBytes;
  // H3-E：落盘通道由产品显式接管——开启时 UseDisk 与 TorrentsSavePath 必须双写；
  // 关闭时清空保存路径，避免引擎沿用旧绝对路径形成隐式落盘面。
  // 守卫：开了开关却没拿到保存路径时拒绝下发（单写会被引擎静默丢弃，形同虚设）。
  if (ts.useDisk && ts.torrentsSavePath) {
    sets.UseDisk = true;
    sets.TorrentsSavePath = ts.torrentsSavePath;
  } else {
    sets.UseDisk = false;
    sets.TorrentsSavePath = '';
  }
  const r = await client.settingsSet(sets);
  return r && r.ok ? { ok: true } : { ok: false, error: (r && r.error) || 'SETTINGS_WRITE_FAILED' };
}

/**
 * TorrServer sidecar 句柄。
 * @returns {{start:Function, stop:Function, client:object|null, state:object, __internals:object}}
 */
function createTorrserverKernel(cfg) {
  const ts = normalizeTorrserverCfg(cfg);
  const rawCfg = cfg && typeof cfg === 'object' ? cfg : {};
  if (!createTorrserverClient) {
    ts.logger('[torrserver] 警告：torrserver-client 模块不可用，无法创建客户端。');
  }
  if (!verifyTorrserverCandidate) {
    ts.logger('[torrserver] 警告：torrserver 分发校验模块不可用，完整性校验已降级为仅存在性解析。'
      + torrserverDistLoadError);
  }
  const cfgObj = cfg && typeof cfg === 'object' ? cfg : {};
  const nestedObj = cfgObj.torrserver && typeof cfgObj.torrserver === 'object' ? cfgObj.torrserver : {};
  const hasJobObjectOverride = ('jobObject' in cfgObj) || ('jobObject' in nestedObj);
  const jobObject = hasJobObjectOverride ? ts.jobObject : requiredJobObject;

  const state = {
    running: false,
    ready: false,
    pid: null,
    port: null,
    baseUrl: null,
    available: true,
    lastError: null,
    startedAt: null,
  };

  let _proc = null;
  let _client = null;
  let _starting = null;
  let _stopping = null;
  let _watchdogTimer = null;
  let _watchdogFailures = 0;
  let _restarted = false;

  function resetState() {
    state.running = false;
    state.ready = false;
    state.pid = null;
    state.port = null;
    state.baseUrl = null;
    state.lastError = null;
    state.startedAt = null;
  }

  function clearProcQuietly(proc) {
    if (!proc) return;
    killProcessTree(proc);
  }

  function waitForReady(proc, deadlineMs) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const fail = (msg) => {
        if (settled) return;
        settled = true;
        clearProcQuietly(proc);
        _proc = null;
        resetState();
        state.lastError = msg;
        reject(new Error(msg));
      };
      proc.on('exit', () => fail('TORRSERVER_EXITED_BEFORE_READY'));
      proc.on('error', () => fail('TORRSERVER_SPAWN_FAILED'));
      const tick = async () => {
        if (settled) return;
        let r = null;
        try { r = await _client.health(); } catch (_) { r = null; }
        if (r && r.ok) {
          settled = true;
          state.running = true;
          state.ready = true;
          state.pid = proc.pid || null;
          resolve(true);
          return;
        }
        if (Date.now() > deadlineMs) { fail('TORRSERVER_READY_TIMEOUT'); return; }
        setTimeout(tick, 250);
      };
      setTimeout(tick, 200);
    });
  }

  async function doStart() {
    const diag = diagnoseTorrserverExecutable(rawCfg);
    if (!diag.found) {
      const detail = diag.rejected && diag.rejected.length
        ? '（校验失败：' + diag.rejected.map((r) => r.code + '@' + r.path).join(' | ') + '）'
        : '（候选：' + diag.candidates.join(' | ') + '）';
      const e = new Error(diag.error + detail);
      e.detail = diag;
      throw e;
    }
    // 统一为绝对路径：spawn 会切换 cwd，相对 --path 会叠加解析导致引擎找不到数据目录。
    const dataDir = path.resolve(ts.dataDir);
    try { fs.mkdirSync(dataDir, { recursive: true }); }
    catch (_) { throw new Error('TORRSERVER_DATA_DIR_FAILED: ' + dataDir); }

    // 错误码按引擎区分：TorrServer 端口探测失败报 TORRSERVER_PORT_FAILED。
    const apiPort = ts.port > 0 ? ts.port : await pickFreePort({ portFailedCode: 'TORRSERVER_PORT_FAILED' });
    const password = ts.authPassword || randomPassword();
    const origin = 'http://127.0.0.1:' + apiPort;

    if (!createTorrserverClient) throw new Error('TORRSERVER_CLIENT_UNAVAILABLE');
    _client = createTorrserverClient({
      baseUrl: origin,
      authUser: ts.authUser,
      authPassword: password,
      timeoutMs: ts.timeoutMs,
      transport: ts.transport,
    });

    state.baseUrl = origin;
    state.port = apiPort;
    state.available = true;
    state.lastError = null;
    state.startedAt = Date.now();

    const args = buildTorrserverLaunchArgs({
      apiPort, listenIp: ts.listenIp, dataDir, httpAuth: ts.httpAuth,
    });

    // accs.db 必须在 spawn 前落好，否则 --httpauth 无账户可读（源码行为）。
    if (ts.httpAuth) writeAccsDb(dataDir, ts.authUser, password);

    // 环境：复制后清掉所有 TS_*（TorrServer 官方环境变量），避免外部干扰绑定/认证。
    const env = Object.assign({}, process.env);
    for (const k of Object.keys(env)) {
      if (/^TS_/.test(k)) delete env[k];
    }

    let proc;
    try {
      proc = spawn(diag.found, args, {
        windowsHide: true,
        cwd: dataDir,
        detached: false,
        stdio: ['ignore', 'ignore', 'ignore'],
        env,
      });
    } catch (_) {
      state.available = false;
      state.lastError = 'TORRSERVER_SPAWN_FAILED';
      throw new Error('TORRSERVER_SPAWN_FAILED');
    }

    _proc = proc;
    state.pid = proc.pid || null;
    assignToJobObject(jobObject, proc, ts.logger);

    try {
      await waitForReady(proc, Date.now() + ts.readyTimeoutMs);
    } catch (err) {
      state.available = false;
      throw err;
    }

    // 安全默认设置（上传关闭等）。失败只告警：B2 设置面板会以同样口径复写。
    try {
      const applied = await applyTorrserverDefaults(_client, ts);
      if (!applied.ok) ts.logger('settings defaults not applied: ' + applied.error);
    } catch (e) {
      ts.logger('settings defaults error: ' + (e && e.message));
    }

    startWatchdog();
    ts.logger('started pid=' + state.pid + ' addr=' + origin);
    return true;
  }

  async function start() {
    if (_stopping) { try { await _stopping; } catch (_) { /* stop 失败也要放行 */ } }
    if (_starting) return _starting;
    if (_proc && _proc.exitCode === null) return true;
    _starting = doStart();
    try {
      return await _starting;
    } finally {
      _starting = null;
    }
  }

  async function doStop() {
    stopWatchdog();
    const proc = _proc;
    if (!proc || proc.exitCode !== null) {
      _proc = null;
      _client = null;
      resetState();
      return true;
    }
    // 优雅关闭：优先 GET /shutdown（需认证），但给独立超时预算——客户端默认超时
    // （30s）太长，挂起时会拖住 stop；到点立即走 SIGTERM → taskkill /T /F。
    if (_client && typeof _client.shutdown === 'function') {
      let shutdownTimer = null;
      try {
        await Promise.race([
          _client.shutdown(),
          new Promise((resolve) => { shutdownTimer = setTimeout(resolve, ts.shutdownTimeoutMs); }),
        ]);
      } catch (_) { /* 忽略，走进程信号兜底 */ }
      finally {
        if (shutdownTimer) clearTimeout(shutdownTimer);
      }
    }
    await new Promise((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      try { proc.once('exit', finish); } catch (_) { /* 假 proc 可能不支持 */ }
      try { proc.kill('SIGTERM'); } catch (_) {}
      setTimeout(() => {
        if (proc.exitCode === null) {
          killProcessTree(proc);
          setTimeout(finish, 400);
        } else {
          finish();
        }
      }, 1000);
    });
    _proc = null;
    _client = null;
    resetState();
    ts.logger('stopped');
    return true;
  }

  function stop() {
    if (_stopping) return _stopping;
    _stopping = (async () => {
      if (_starting) {
        try { await _starting; } catch (_) { /* doStart 失败路径已清理，继续收尾 */ }
      }
      return await doStop();
    })().finally(() => { _stopping = null; });
    return _stopping;
  }

  function startWatchdog() {
    if (!ts.watchdog) return;
    stopWatchdog();
    _watchdogFailures = 0;
    _watchdogTimer = setInterval(async () => {
      if (!_proc || _proc.exitCode !== null || !_client) {
        markUnavailable('PROCESS_EXITED');
        return;
      }
      let r = null;
      try { r = await _client.health(); } catch (_) { r = null; }
      if (r && r.ok) { _watchdogFailures = 0; return; }
      _watchdogFailures += 1;
      if (_watchdogFailures < 2) return;
      if (!_restarted) {
        _restarted = true;
        ts.logger('watchdog: health failed, attempting restart');
        try {
          await doStop();
          await doStart();
          _watchdogFailures = 0;
        } catch (_) {
          markUnavailable('RESTART_FAILED');
        }
      } else {
        markUnavailable('HEALTH_FAILED');
      }
    }, ts.watchdogIntervalMs);
    if (_watchdogTimer && typeof _watchdogTimer.unref === 'function') _watchdogTimer.unref();
  }

  function stopWatchdog() {
    if (_watchdogTimer) {
      clearInterval(_watchdogTimer);
      _watchdogTimer = null;
    }
  }

  function markUnavailable(reason) {
    state.available = false;
    state.lastError = reason;
    stopWatchdog();
    ts.logger('watchdog: unavailable reason=' + reason);
  }

  const handle = {
    start,
    stop,
    state,
    __internals: {
      buildTorrserverLaunchArgs,
      normalizeTorrserverCfg,
      diagnoseTorrserverExecutable,
      collectTorrserverCandidates,
      writeAccsDb,
      getProc: () => _proc,
      getClient: () => _client,
    },
  };
  Object.defineProperty(handle, 'client', {
    enumerable: true,
    get: () => _client,
  });
  return handle;
}

module.exports = {
  createTorrserverKernel,
  resolveTorrserverExecutable,
  diagnoseTorrserverExecutable,
  collectTorrserverCandidates,
  buildTorrserverLaunchArgs,
  normalizeTorrserverCfg,
  pickFreePort,
  randomPassword,
  assignToJobObject,
  killProcessTree,
  TORRSERVER_DEFAULTS,
};
