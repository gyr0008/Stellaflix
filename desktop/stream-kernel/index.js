'use strict';

/**
 * Stellaflare 影视态 — rqbit sidecar 进程托管 (stream-kernel/index.js)
 * ----------------------------------------------------------------------------
 * 职责：解析/定位 rqbit.exe，spawn 并托管（Windows Job Object），探活就绪，
 * 提供本地 HTTP 客户端句柄与幂等 stop，附带轻量看门狗。
 *
 * 本批只做「进程 + 客户端」最小闭环，不改动 ipc-video / preload / player /
 * download-manager / video-config 等既有文件。
 *
 * 启动参数全部走数组、不经 shell（见 buildLaunchArgs）。安全默认对齐 POC 实测：
 *   - HTTP API 仅回环 127.0.0.1:随机高位端口（监听 0 由系统分配后关闭）；
 *   - 随机强 Basic Auth（RQBIT_HTTP_BASIC_AUTH_USERPASS=user:random）；
 *   - 禁用 UPnP 端口转发、禁用 LSD 局域网宣告、禁用 mDNS；
 *   - BT 监听地址可由 cfg.listenIp 配置（默认同样仅回环，收紧攻击面；
 *     注意：改成 0.0.0.0 / :: 会把 BT 监听暴露到局域网，非受控网络勿用）；
 *   - 会话持久化目录落在 dataDir 内；DHT 持久化按 POC 结论禁用
 *     （rqbit 无「DHT 目录」选项，启用会让多实例争抢固定 UDP 端口）。
 *
 * 合规边界（与用户约定一致）：内核只处理用户自行添加的磁力任务；BT 仅为本机
 * 播放消费；不提供任何导航/搜索/站点入口；Basic Auth 凭据与 URL 绝不落日志。
 *
 * 「不做种」决策留档：rqbit v9.1.0 没有 seeding/ratio 开关，实测仅有全局
 * `--ratelimit-upload`。本设计采取「任务级不做种」语义——任务播后 / 删除时经
 * `client.remove(id, { deleteFiles })` 清理，非常驻做种。**B3 已落实**：删除通道
 * （ipc-video stream-delete）接入 remove；huilian-player-bar 播毕（handleEnded）
 * 调 stream.remove(btih, false) 停做种并清 store 索引/在用锁；删除按钮对流式任务
 * 走同一通道（deleteFiles=true）。可选 `cfg.rateLimitUploadBps` 设置时映射为
 * `--ratelimit-upload`（默认不传，即不做额外限速，靠 remove 控制做种）。
 *
 * Windows Job Object 托管语义与 download-manager.js :118-134 完全一致：
 *   typeof (jobObject && jobObject.assign) === 'function' 守卫 + 局部 pid 引用 +
 *   try/catch + Promise.resolve 包裹；非 Windows / 无 assign 时降级为普通 kill。
 *
 * 遗留（登记，不在本批修）：dataDir 未配置时默认临时目录，应由 B3 改为 appData；
 * ensureDataDirs 抛出的 Error 文本含绝对路径（当前不写日志），B2 桥接层必须
 * 归一后再展示给 UI；stats/v1 的 live.* 子字段仅按实测样本映射，未逐项真机验证。
 *
 * B4：解析命中后按 desktop/stream-kernel/rqbit-dist.json 做 SHA256 轻校验，
 * 校验失败报 RQBIT_CHECKSUM_MISMATCH（固定码，不静默）；可用
 * streamKernel.skipIntegrityCheck=true 显式跳过（仅开发者自用构建场景）。
 */

const { spawn, spawnSync } = require('child_process');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const createRqbitClient = require('./rqbit-client').createRqbitClient;
const requiredJobObject = require('../win32-job-object');

// B1（六期 TorrServer 引擎切换）：TorrServer 客户端与分发校验器。
// 同样走「拿到函数才启用」的守卫：vm 沙盒可能注入空模块，此时 TorrServer 托管
// 入口保持可用但校验降级，不因新依赖缺失而拖垮既有 rqbit 路径与加载期告警计数。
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

// B4：分发清单校验器。require 放 try 中且只在拿到函数时启用——vm 沙盒测试可能
// 注入空模块，此时保持既有「仅存在性解析」语义（兼容嵌入测试/极端裁剪环境），
// 不因新依赖缺失而抛错；但加载失败必须留下告警，绝不静默降级。
let verifyRqbitCandidate = null;
let distManifestLoadError = '';
try {
  const dist = require('./dist-manifest');
  if (dist && typeof dist.verifyRqbitCandidate === 'function') verifyRqbitCandidate = dist.verifyRqbitCandidate;
  else distManifestLoadError = 'dist-manifest 未导出 verifyRqbitCandidate';
} catch (e) {
  distManifestLoadError = String((e && e.message) || e);
}
if (!verifyRqbitCandidate && process && process.type === 'browser') {
  // 仅 Electron 主进程在模块加载即告警；纯 Node / vm 沙盒不制造测试噪声。
  // 运行期创建实例时还会经注入 logger 再告警一次（覆盖无 Node 环境的嵌入方）。
  try {
    process.emitWarning(
      '[stream-kernel] rqbit 分发校验模块不可用，已降级为仅存在性解析（完整性校验关闭）：'
        + distManifestLoadError,
    );
  } catch (_) { /* 无 process 的极简环境忽略 */ }
}

const KERNEL_DEFAULTS = Object.freeze({
  authUser: 'stellaflix-stream',
  // C1：客户端默认超时抬到 30s，与 rqbit-client DEFAULT_TIMEOUT_MS 及 add/元数据预算
  // 下限对齐（B5 真机登记建议）；弱网元数据解析实测 14~15s 不再贴近默认值。
  timeoutMs: 30000,
  readyTimeoutMs: 15000,
  watchdog: true,
  watchdogIntervalMs: 30000,
  listenIp: '127.0.0.1',
});

// ---------------------------------------------------------------------------
//  配置归一
// ---------------------------------------------------------------------------

/** 允许直接传 streamKernel 段，也允许把字段平铺在顶层（后者优先）。 */
function normalizeKernelCfg(cfg) {
  const raw = cfg && typeof cfg === 'object' ? cfg : {};
  const nested = raw.streamKernel && typeof raw.streamKernel === 'object' ? raw.streamKernel : {};
  const sk = Object.assign({}, nested, raw);
  return {
    executable: sk.executable || sk.exePath || '',
    // B4：显式跳过 SHA256 轻校验（自用构建场景）；默认校验，失败不静默
    skipIntegrityCheck: sk.skipIntegrityCheck === true,
    // 遗留：默认临时目录仅为无配置时的兜底，正式由 B3 改为 appData 下的固定目录
    dataDir: sk.dataDir || path.join(os.tmpdir(), 'Stellaflix', 'stream-kernel'),
    port: Number.isFinite(Number(sk.port)) ? Number(sk.port) : 0,
    authUser: sk.authUser || KERNEL_DEFAULTS.authUser,
    authPassword: typeof sk.authPassword === 'string' ? sk.authPassword : '',
    // 「不做种」契约的可选补充：>0 时映射 --ratelimit-upload（B2/B3 决定是否启用）
    rateLimitUploadBps: Number.isFinite(Number(sk.rateLimitUploadBps)) && Number(sk.rateLimitUploadBps) > 0
      ? Number(sk.rateLimitUploadBps) : 0,
    timeoutMs: Number.isFinite(Number(sk.timeoutMs)) && Number(sk.timeoutMs) > 0
      ? Number(sk.timeoutMs) : KERNEL_DEFAULTS.timeoutMs,
    readyTimeoutMs: Number.isFinite(Number(sk.readyTimeoutMs)) && Number(sk.readyTimeoutMs) > 0
      ? Number(sk.readyTimeoutMs) : KERNEL_DEFAULTS.readyTimeoutMs,
    listenIp: sk.listenIp || KERNEL_DEFAULTS.listenIp,
    watchdog: sk.watchdog !== false,
    watchdogIntervalMs: Number.isFinite(Number(sk.watchdogIntervalMs)) && Number(sk.watchdogIntervalMs) > 0
      ? Number(sk.watchdogIntervalMs) : KERNEL_DEFAULTS.watchdogIntervalMs,
    jobObject: sk.jobObject,
    transport: typeof sk.transport === 'function' ? sk.transport : undefined,
    logger: typeof sk.logger === 'function'
      ? sk.logger
      : (sk.enableLogging ? (...a) => console.log('[stream-kernel]', ...a) : () => {}),
  };
}

// ---------------------------------------------------------------------------
//  可执行文件解析
// ---------------------------------------------------------------------------

function safeExists(p) {
  try { return !!p && fs.existsSync(p); } catch (_) { return false; }
}

/** 按仓库 _up_/resources 惯例收集候选路径（去重，保持优先级）。 */
function collectRqbitCandidates(cfg) {
  const sk = normalizeKernelCfg(cfg);
  // 本模块位于 desktop/stream-kernel/，仓库根要向上两级（对齐 video-config 的 __dirname/.. 语义）
  const root = path.resolve(__dirname, '..', '..');
  const list = [];
  const push = (p) => { if (p && list.indexOf(p) === -1) list.push(p); };
  if (sk.executable) push(path.resolve(String(sk.executable)));
  // 开发/便携惯例：_up_/resources/qbittorrent/qbittorrent.exe 的同级位置
  push(path.join(root, '_up_', 'resources', 'rqbit', 'rqbit.exe'));
  push(path.join(root, '_up_', 'resources', 'rqbit', 'rqbit'));
  push(path.join(root, '_up_', 'rqbit', 'rqbit.exe'));
  push(path.join(root, 'resources', 'rqbit', 'rqbit.exe'));
  // Electron 打包后的 extraResources：<resourcesPath>/resources/rqbit/rqbit.exe
  if (process.resourcesPath) {
    push(path.join(process.resourcesPath, 'resources', 'rqbit', 'rqbit.exe'));
    push(path.join(process.resourcesPath, 'rqbit.exe'));
  }
  return list;
}

/**
 * 解析 rqbit 可执行文件；找不到返回 null（诊断信息见 diagnoseRqbitExecutable）。
 * @param {object} cfg
 * @returns {string|null}
 */
function resolveRqbitExecutable(cfg) {
  const diag = diagnoseRqbitExecutable(cfg);
  return diag.found;
}

/** B4：读取随包分发清单；缺失/损坏返回 null（调用方保持既有存在性解析语义）。 */
function loadRqbitDistManifest() {
  try {
    const dist = require('./dist-manifest');
    if (dist && typeof dist.readManifest === 'function') return dist.readManifest();
  } catch (_) { /* vm 沙盒注入空模块等场景 */ }
  return null;
}

/**
 * 可诊断版本：返回命中路径、候选列表与错误说明（不含凭据）。
 * B4 起，命中候选还要通过 rqbit-dist.json 的 SHA256 轻校验；校验失败不算命中，
 * 错误码固定为 RQBIT_CHECKSUM_MISMATCH（不静默改用下一个候选）。
 */
function diagnoseRqbitExecutable(cfg) {
  const sk = normalizeKernelCfg(cfg);
  const candidates = collectRqbitCandidates(cfg);
  // 默认强制校验；清单缺失/损坏属于「无法验证」，失败关闭而不是静默跳过
  const wantIntegrity = !sk.skipIntegrityCheck && !!verifyRqbitCandidate;
  const manifest = wantIntegrity ? loadRqbitDistManifest() : null;
  if (wantIntegrity && !manifest) {
    return {
      found: null,
      candidates,
      error: 'RQBIT_DIST_MANIFEST_INVALID',
      hint: '未找到或无法解析 desktop/stream-kernel/rqbit-dist.json：为避免静默跳过校验，'
        + '内核拒绝启动；请重新安装官方分发包（streamKernel.skipIntegrityCheck=true '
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
      r = verifyRqbitCandidate(c, manifest, {
        readFileSync: fs.readFileSync,
        createHash: crypto.createHash,
      });
    } catch (_) {
      r = { ok: false, code: 'RQBIT_CHECKSUM_MISMATCH', message: 'integrity-check-error' };
    }
    if (r && r.ok) {
      if (!found) found = c;
    } else {
      rejected.push({
        path: c,
        code: (r && r.code) || 'RQBIT_CHECKSUM_MISMATCH',
        expected: manifest.sha256,
        actual: r && r.actual,
      });
    }
  }
  // 混合原因时优先报校验不一致；单一「不可读」原样上抛，便于诊断
  const error = found
    ? null
    : (rejected.length
      ? (rejected.some((r) => r.code === 'RQBIT_CHECKSUM_MISMATCH') ? 'RQBIT_CHECKSUM_MISMATCH' : rejected[0].code)
      : 'RQBIT_NOT_FOUND');
  const hint = found
    ? ''
    : (rejected.length
      ? 'rqbit.exe 候选未通过完整性检查：' + rejected.map((x) => x.code + '@' + x.path).join(' | ')
        + '。SHA256 预期值见 desktop/stream-kernel/rqbit-dist.json；'
        + '请改用官方 v' + (manifest.version || '') + ' 二进制。'
        + 'streamKernel.skipIntegrityCheck=true 仅供开发者自用构建跳过校验，'
        + '普通用户不可达该开关，请重新安装官方分发包。'
      : '请把 rqbit.exe 放到 _up_/resources/rqbit/（或配置 streamKernel.executable 指定绝对路径），'
        + '随包分发需并入 extraResources；内核不会静默回落到 qBt。');
  return {
    found,
    candidates,
    error,
    hint,
    rejected: rejected.length ? rejected : undefined,
    integrityChecked: !!manifest,
  };
}

// ---------------------------------------------------------------------------
//  启动参数构造（纯函数，便于单测）
// ---------------------------------------------------------------------------

/**
 * 构造 rqbit 启动参数数组——绝不拼接 shell 字符串。
 * 注意：全局选项必须在 `server start` 子命令之前，`--persistence-location`
 * 与 OUTPUT_FOLDER 属于 `server start`。
 *
 * 入站连接说明（R2-2 真机登记）：
 *   o.listenIp 默认 127.0.0.1 —— BT 监听只绑回环，内核「只出不进」：可以主动连 tracker/DHT/其他
 *   peer 取流，但公网 peer 无法反向连入本机，未做端口映射时 swarm 入站受限、吞吐偏低（实测 live_tcp
 *   与下行明显低于可入站环境）。这是有意默认，避免把 P2P 监听口暴露到局域网。
 *   需要改善入站的进阶做法（自行评估风险后操作）：
 *     1) 首选：在路由器上对 BT 监听端口做端口映射（UPnP 已在参数里禁用）——这一步才是
 *        让公网 peer 能反向连入的关键；
 *     2) 或在应用配置里把 streamKernel.listenIp 改为 0.0.0.0 / 本机局域网 IP，并自行放行
 *        防火墙。注意：只改绑定而不做端口映射/NAT，公网 peer 依旧连不进来，且监听面变大
 *        会把 BT 口暴露到所在网络，仅建议在受信网络使用。
 *   两种做法都不改变「不做种」口径（播毕/删除即 forget，非常驻做种）。
 */
function buildLaunchArgs(opts) {
  const o = opts || {};
  // 「不做种」补充项：仅显式配置时才下发全局限速；默认不传
  const rateLimit = Number(o.rateLimitUploadBps) > 0
    ? ['--ratelimit-upload', String(o.rateLimitUploadBps)]
    : [];
  const args = [
    '--http-api-listen-addr', '127.0.0.1:' + o.apiPort,
    '--listen-port', String(o.btPort),
    // R2-1 真机实测：不下发 --announce-port 时 rqbit 会另选随机口宣告（实测 announce=4240
    // 而 listen=63215），其他 peer 按宣告端口连入会失败 → 公网 swarm 入站风险。
    // 显式对齐为 BT 监听端口， tracker/DHT 宣告才与实际可连端口一致。
    '--announce-port', String(o.btPort),
    '--listen-ip', o.listenIp || KERNEL_DEFAULTS.listenIp,
    '--ipv4-only',
    '--disable-upnp-port-forward',
    '--disable-dht-persistence',
    '--disable-lsd',
    '--experimental-enable-utp-listen',
    ...rateLimit,
    'server', 'start',
    '--persistence-location', o.sessionDir,
    o.downloadsDir,
  ];
  return args.filter((x) => x !== undefined && x !== null && x !== '');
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
 * 错误码按调用方引擎区分：rqbit 保持 RQBIT_PORT_FAILED；TorrServer 传
 * { portFailedCode: 'TORRSERVER_PORT_FAILED' }（评审 P2：共用函数不得误报对方前缀）。
 */
function pickFreePort(opts) {
  const o = opts || {};
  const failedCode = typeof o.portFailedCode === 'string' && o.portFailedCode
    ? o.portFailedCode : 'RQBIT_PORT_FAILED';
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
 * 随机强口令。rqbit 侧仅存内存 / 子进程 env；TorrServer 侧因官方 --httpauth
 * 机制必须把账户写入 <dataDir>/accs.db（见 writeAccsDb），属引擎所迫的持久化，
 * 与「不落盘」口径的差异已在计划 §3 登记；任何一侧都不写日志。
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
//  createStreamKernel
// ---------------------------------------------------------------------------

/**
 * @param {object} cfg
 * @returns {{start:Function, stop:Function, client:object|null, state:object, __internals:object}}
 */
function createStreamKernel(cfg) {
  const sk = normalizeKernelCfg(cfg);
  if (!verifyRqbitCandidate) {
    // B4：模块缺失时保持「仅存在性解析」以兼容嵌入/裁剪环境，但必须留下告警（不静默）
    try {
      sk.logger('[stream-kernel] 警告：rqbit 分发校验模块不可用，完整性校验已降级为仅存在性解析。' + distManifestLoadError);
    } catch (_) { /* logger 注入方自行保证不抛 */ }
  }
  // 仅当调用方显式提供 jobObject（含 null/undefined）时才覆盖默认模块，
  // 与 download-manager 的「require 桩可能是 undefined/null」语义一致，便于单测注入。
  const cfgObj = cfg && typeof cfg === 'object' ? cfg : {};
  const nestedObj = cfgObj.streamKernel && typeof cfgObj.streamKernel === 'object' ? cfgObj.streamKernel : {};
  const hasJobObjectOverride = ('jobObject' in cfgObj) || ('jobObject' in nestedObj);
  const jobObject = hasJobObjectOverride ? sk.jobObject : requiredJobObject;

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

  function ensureDataDirs() {
    const dirs = [sk.dataDir, path.join(sk.dataDir, 'downloads'), path.join(sk.dataDir, 'session')];
    for (const d of dirs) {
      try { fs.mkdirSync(d, { recursive: true }); }
      catch (_) { throw new Error('RQBIT_DATA_DIR_FAILED: ' + d); }
    }
  }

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
    // 就绪失败/超时属于异常路径：整棵进程树兜底回收（Windows 走 taskkill /T /F）
    killProcessTree(proc);
  }

  /** 就绪轮询：health 成功或超时；期间进程退出视为失败。 */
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
      proc.on('exit', () => fail('RQBIT_EXITED_BEFORE_READY'));
      proc.on('error', () => fail('RQBIT_SPAWN_FAILED'));

      const tick = async () => {
        if (settled) return;
        let r;
        try { r = await _client.health(); } catch (_) { r = null; }
        if (r && r.ok) {
          settled = true;
          state.running = true;
          state.ready = true;
          state.pid = proc.pid || null;
          resolve(true);
          return;
        }
        if (Date.now() > deadlineMs) { fail('RQBIT_READY_TIMEOUT'); return; }
        setTimeout(tick, 250);
      };
      setTimeout(tick, 200);
    });
  }

  async function doStart() {
    const diag = diagnoseRqbitExecutable(sk);
    if (!diag.found) {
      // 固定错误码 + 候选/校验失败明细；不含凭据与随机口令
      const detail = diag.rejected && diag.rejected.length
        ? '（校验失败：' + diag.rejected.map((r) => r.code + '@' + r.path).join(' | ') + '）'
        : '（候选：' + diag.candidates.join(' | ') + '）';
      const e = new Error(diag.error + detail);
      e.detail = diag;
      throw e;
    }
    ensureDataDirs();

    const apiPort = sk.port > 0 ? sk.port : await pickFreePort();
    const btPort = await pickFreePort();
    const password = sk.authPassword || randomPassword();
    const origin = 'http://127.0.0.1:' + apiPort;
    const sessionDir = path.join(sk.dataDir, 'session');
    const downloadsDir = path.join(sk.dataDir, 'downloads');

    _client = createRqbitClient({
      baseUrl: origin,
      authUser: sk.authUser,
      authPassword: password,
      timeoutMs: sk.timeoutMs,
      transport: sk.transport,
    });

    state.baseUrl = origin;
    state.port = apiPort;
    state.available = true;
    state.lastError = null;
    state.startedAt = Date.now();

    const args = buildLaunchArgs({
      apiPort, btPort, listenIp: sk.listenIp,
      sessionDir, downloadsDir, rateLimitUploadBps: sk.rateLimitUploadBps,
    });

    // 环境：复制后清掉所有 RQBIT_*，只注入本次随机口令（防外部变量干扰监听/认证）
    const env = Object.assign({}, process.env);
    for (const k of Object.keys(env)) {
      if (/^RQBIT_/.test(k)) delete env[k];
    }
    env.RQBIT_HTTP_BASIC_AUTH_USERPASS = sk.authUser + ':' + password;

    let proc;
    try {
      proc = spawn(diag.found, args, {
        windowsHide: true,
        cwd: sk.dataDir,
        detached: false,
        stdio: ['ignore', 'ignore', 'ignore'],
        env,
      });
    } catch (_) {
      state.available = false;
      state.lastError = 'RQBIT_SPAWN_FAILED';
      throw new Error('RQBIT_SPAWN_FAILED');
    }

    _proc = proc;
    state.pid = proc.pid || null;
    assignToJobObject(jobObject, proc, sk.logger);

    try {
      await waitForReady(proc, Date.now() + sk.readyTimeoutMs);
    } catch (err) {
      state.available = false;
      throw err;
    }
    startWatchdog();
    sk.logger('started pid=' + state.pid + ' addr=' + origin);
    return true;
  }

  async function start() {
    // 反向并发：stop 进行中时先等它彻底结束（含进程回收），再起新实例，
    // 避免「旧进程还在退出、新进程已被拉起」的双实例/状态错乱。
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
    sk.logger('stopped');
    return true;
  }

  function stop() {
    if (_stopping) return _stopping;
    // 正向竞态修复：start() 可能正让出在 pickFreePort / 就绪轮询。必须先等它落地
    // （成功则拿到 _proc，失败则其自身已回收），再执行 doStop；
    // 否则会返回「已停止 true」而 doStart 随后又把子进程拉起的悬空运行。
    _stopping = (async () => {
      if (_starting) {
        try { await _starting; } catch (_) { /* doStart 失败路径已清理，继续收尾 */ }
      }
      return await doStop();
    })().finally(() => { _stopping = null; });
    return _stopping;
  }

  // ---------------------------------------------------------------------
  //  看门狗（轻量）：健康检查连续失败 2 次 → 尝试自动重启一次；
  //  仍失败或进程已退出则标记 available=false（本次会话不再自动拉起，
  //  由上层决定回落 qBt / 提示用户）。_intervalMs 可被配置，定时器 unref
  //  以免阻止进程退出。
  // ---------------------------------------------------------------------
  function startWatchdog() {
    if (!sk.watchdog) return;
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
        sk.logger('watchdog: health failed, attempting restart');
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
    }, sk.watchdogIntervalMs);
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
    sk.logger('watchdog: unavailable reason=' + reason);
  }

  const handle = {
    start,
    stop,
    state,
    __internals: {
      buildLaunchArgs,
      pickFreePort,
      diagnoseRqbitExecutable,
      normalizeKernelCfg,
      getProc: () => _proc,
      getClient: () => _client,
    },
  };
  // client 延迟绑定：端口在 start 时才确定，用 getter 保证拿到的是当前实例
  Object.defineProperty(handle, 'client', {
    enumerable: true,
    get: () => _client,
  });
  return handle;
}

// ---------------------------------------------------------------------------
//  B1：TorrServer sidecar 托管（与 rqbit 并存，不接路由）
// ---------------------------------------------------------------------------
//
// 口径留档：
//   - TorrServer 官方 MatriX.152 通过 `--port`/`--ip`/`--path` 控制监听与数据目录，
//     通过 `--httpauth` + `<path>/accs.db`（JSON: {user: password}）开启 BasicAuth；
//     因此随机口令必须落一份 accs.db（源码 server/web/auth/auth.go），这与 rqbit
//     「仅内存/env」不同，属引擎机制所迫，已在 licenses/torrserver/SOURCE.md 与计划 §3 登记。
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
  if (sets.UseDisk === undefined) sets.UseDisk = false;
  const r = await client.settingsSet(sets);
  return r && r.ok ? { ok: true } : { ok: false, error: (r && r.error) || 'SETTINGS_WRITE_FAILED' };
}

/**
 * TorrServer sidecar 句柄。与 createStreamKernel（rqbit）并存，互不影响。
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
  createStreamKernel,
  createTorrserverKernel,
  resolveRqbitExecutable,
  resolveTorrserverExecutable,
  diagnoseRqbitExecutable,
  diagnoseTorrserverExecutable,
  collectRqbitCandidates,
  collectTorrserverCandidates,
  buildLaunchArgs,
  buildTorrserverLaunchArgs,
  normalizeTorrserverCfg,
  pickFreePort,
  randomPassword,
  assignToJobObject,
  killProcessTree,
  KERNEL_DEFAULTS,
  TORRSERVER_DEFAULTS,
};
