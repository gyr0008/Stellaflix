'use strict';

/**
 * Stellaflare 影视态 — mpv 实例管理器 (mpv-controller.js)
 * ----------------------------------------------------------------------------
 * 主进程侧 mpv 播放器生命周期：创建 / 销毁 / 命令 / 属性 / 事件订阅。
 *
 * 架构：
 *   - 每个"播放器实例" = 一个 mpv.com 子进程 + 一个 IPC socket 连接
 *   - 句柄表 _handles 维护 id → { proc, socket, eventHandlers, meta }
 *   - 命令协议：JSON { command: [...], request_id } → { data, error }
 *   - 事件协议：{ event, ... } 异步推送到订阅者
 *
 * 边播边删（对齐 PDF 第 4.2 节滑动窗口 + 看完即删）：
 *   - demuxer-max-bytes=128MiB 控制磁盘缓存上限
 *   - demuxer-readahead-secs=20 控制预读深度
 *   - 播放结束 / 用户点"清空" → 调 stop + 主动 unlink 缓存文件
 *
 * 窗口嵌入：
 *   - 通过 --wid=<hwnd> 把 mpv 视频输出嵌入 Electron BrowserWindow
 *   - hwnd 由渲染进程通过 BrowserWindow.getNativeWindowHandle() 拿到
 *
 * 加载顺序：video-config → ffprobe → mpv-controller → download-manager
 */

const { spawn } = require('child_process');
const net = require('net');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const jobObject = require('./win32-job-object'); // Job Object 兜底回收（宿主死亡时连带清理 mpv 树）

// Batch 5：createPlayer/createOverlay 的 extraArgs 键白名单。
// extraArgs 只能由已校验发送方的渲染层 IPC 传入，且仅限现有合法调用方
// （public/video/source-adapter-mpv.js 的 EXTRA_ARGS）使用的五个缓存/配置项；
// 能力型选项（--script / --input-ipc-server / --wid / --force-media-title 等）一律过滤。
const MPV_EXTRA_ARG_KEYS = new Set([
  'no-config',
  'demuxer-max-bytes',
  'demuxer-readahead-secs',
  'cache-pause',
  'cache-pause-initial',
  // B2 流式 profile 复用同一白名单体系（内部生成参数，渲染层也可显式传这些键）
  'cache',
  'cache-secs',
  'network-timeout',
  // B2 凭据收紧：Authorization 头只由主进程桥接层按此键注入，渲染层不接触凭据
  'http-header-fields',
]);

// -----------------------------------------------------------------------
//  B2：流式源 profile（TorrServer 本地 HTTP Range URL）
// -----------------------------------------------------------------------
// 超时依据（与上游设计 §3.7 一致；供桥接层等待 metadata / 首个可读前缀）：
//   metadataTimeoutMs=60s：DHT/tracker 冷启动 + metadata 拉取预算。POC 本地 swarm
//     add→metadata 实测 154ms，公网慢网给 60s 已宽松；超时判定不适合流式。
//   stallTimeoutMs=90s：起播停滞预算，≥1.5×metadata，覆盖慢链路首个 piece 到达；
//     超时被看门狗标记 'stalled'（事件广播），UI 可提示改用完整下载。
const MPV_STREAM_PROFILE = Object.freeze({
  metadataTimeoutMs: 60000,
  stallTimeoutMs: 90000,
});

// 流式参数（固定表，不接受渲染层任意输入）：网络源打开 cache，预读放大到 30s
// 以吸收抖动；磁盘缓存上限 256MiB；lavf 单次网络超时 30s，避免死连接悬挂。
// 本地文件/qBt 回落路径不注入本组参数，既有边播边删行为完全不变。
const MPV_STREAMING_ARGS = Object.freeze([
  '--cache=yes',
  '--cache-secs=60',
  '--demuxer-readahead-secs=30',
  '--demuxer-max-bytes=256MiB',
  '--network-timeout=30',
]);

function buildStreamingArgs() { return MPV_STREAMING_ARGS.slice(); }

/**
 * 停滞判定纯函数：duration/time-pos 任一为正，或已有下载字节即视为在动；
 * 全部为零/缺失才算停滞。抽成纯函数便于确定性单测。
 */
function evaluateStreamStall(snapshot) {
  const s = snapshot || {};
  const bytes = Number(s.progressBytes);
  const dur = Number(s.duration);
  const pos = Number(s.timePos);
  if (Number.isFinite(bytes) && bytes > 0) return false;
  if (Number.isFinite(dur) && dur > 0) return false;
  if (Number.isFinite(pos) && pos > 0) return false;
  return true;
}

// ---- 日志 URL 摘要（E1：与 source-adapter-core.safeUrlSummaryFallback 同算法）----
// 非 URL 文本收口：去 userinfo、拒控制字符/尖括号、限长（与核心 sanitizeLogTextHead 同规则）。
function sanitizeLogTextHead(head) {
  let s = String(head == null ? '' : head);
  let prefix = '';
  if (s.slice(0, 2) === '//') { prefix = '//'; s = s.slice(2); }
  const slash = s.indexOf('/');
  const at = s.lastIndexOf('@');
  if (at >= 0 && (slash < 0 || at < slash)) s = s.slice(at + 1);
  s = prefix + s;
  if (!s || /[\x00-\x1f<>]/.test(s)) return '(invalid-url)';
  return s.length > 120 ? s.slice(0, 117) + '...' : s;
}
function summarizeUrl(u) {
  const s = String(u == null ? '' : u).trim();
  if (!s) return '(empty)';
  const m = /^([a-zA-Z][a-zA-Z0-9+.\-]*):\/\/([^\/?#\s]*)/.exec(s);
  if (m) {
    let authority = m[2];
    const at = authority.lastIndexOf('@');
    if (at >= 0) authority = authority.slice(at + 1);
    if (authority && !/[\x00-\x1f<>]/.test(authority)) return m[1] + '://' + authority;
    return '(invalid-url)';
  }
  const cut = s.search(/[?#]/);
  const head = cut >= 0 ? s.slice(0, cut) : s;
  return sanitizeLogTextHead(head);
}

// extraArgs 是 `--key=value` 配置项（非 URL）：保留 key；整串或 value 呈 URL 形态时走摘要，其余截断。
function summarizeExtraArg(item) {
  const s = String(item == null ? '' : item);
  // 裸 URL（query 里的 '=' 不是键值分隔符）：整串摘要，避免 token 原样回显
  if (/^[a-zA-Z][a-zA-Z0-9+.\-]*:\/\//i.test(s)) return summarizeUrl(s);
  const eq = s.indexOf('=');
  if (eq < 0) return s.length > 60 ? s.slice(0, 57) + '...' : s;
  const key = s.slice(0, eq);
  const val = s.slice(eq + 1);
  let out;
  if (/^[a-zA-Z][a-zA-Z0-9+.\-]*:\/\//i.test(val)) out = key + '=' + summarizeUrl(val);
  else out = key + '=' + (val.length > 60 ? val.slice(0, 57) + '...' : val);
  // 拼接结果若仍呈 URL 形态（key 段自带 scheme 等畸形），兜底再摘要一次
  return /^[a-zA-Z][a-zA-Z0-9+.\-]*:\/\//i.test(out) ? summarizeUrl(out) : out;
}

// lazy require electron（避免顶层 require 在 electron 尚未 boot 时失败）
let _electron = null;
function getElectron() {
  if (!_electron) {
    try { _electron = require('electron'); } catch (e) { throw new Error('electron 未就绪：' + e.message); }
  }
  return _electron;
}

let _config = null;
let _mainWindow = null;
let _log = () => {};

function setConfig(cfg) {
  _config = cfg;
  if (cfg && cfg.mpv && cfg.mpv.enableLogging) {
    _log = (...a) => console.log('[mpv]', ...a);
  }
}

function setMainWindow(w) { _mainWindow = w; }

// -----------------------------------------------------------------------
//  句柄表
// -----------------------------------------------------------------------
const _handles = new Map();
let _nextId = 1;
// Optional renderer push hook assigned by ipc-video.initIpc().
let _eventBroadcast = null;

function setEventBroadcast(fn) {
  _eventBroadcast = typeof fn === 'function' ? fn : null;
}

function _killProcessTree(proc) {
  if (!proc || proc.killed || proc.exitCode !== null) return;
  const pid = proc.pid;
  try {
    if (process.platform === 'win32' && pid) {
      const { spawnSync } = require('child_process');
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 2000 });
      return;
    }
  } catch (_) {}
  try { proc.kill('SIGKILL'); } catch (_) {}
}

function _waitForExit(proc, timeoutMs) {
  if (!proc) return Promise.resolve(true);
  if (proc.exitCode !== null || proc.killed) return Promise.resolve(true);
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(false);
    }, timeoutMs);
    proc.once('exit', done);
    proc.once('error', done);
  });
}

function _genId() {
  return 'mpv-' + (_nextId++) + '-' + crypto.randomBytes(3).toString('hex');
}

// -----------------------------------------------------------------------
//  B2：流式 stall 看门狗（仅 profile==='stream' 时布防）
// -----------------------------------------------------------------------
// 到点后用 get_property duration 判定是否仍无任何进度：是则广播 'stalled'
// （渲染层可提示「改用完整下载」）。不自动杀播放器——慢源可能稍后恢复，
// 是否放弃由 UI/桥接层决定；看门狗只负责把「假起播」显性化。
function _clearStreamStallWatchdog(id) {
  const h = _handles.get(id);
  if (h && h._stallTimer) { clearTimeout(h._stallTimer); h._stallTimer = null; }
}

function _armStreamStallWatchdog(id, timeoutMs) {
  const h = _handles.get(id);
  if (!h) return;
  _clearStreamStallWatchdog(id);
  const wait = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
    ? Number(timeoutMs) : MPV_STREAM_PROFILE.stallTimeoutMs;
  const timer = setTimeout(() => {
    if (!_handles.has(id)) return;
    Promise.resolve(command(id, ['get_property', 'duration']))
      .then((r) => ({ duration: r && r.data }))
      .catch(() => ({ duration: null }))
      .then((snap) => {
        if (!_handles.has(id)) return;
        if (!evaluateStreamStall(snap)) return;
        _log('stream stall timeout', id);
        if (_eventBroadcast) {
          try { _eventBroadcast(id, 'stalled', { id, stallTimeoutMs: wait }); } catch (_) {}
        }
      });
  }, wait);
  if (timer && typeof timer.unref === 'function') timer.unref();
  h._stallTimer = timer;
}

/**
 * I5：把原生窗口句柄解码为 mpv --wid 可确定解析的十进制字符串。
 * win.getNativeWindowHandle() 返回 HWND 的小端字节 Buffer（Win64 为 8 字节零填充）；
 * 旧实现 toString('hex') 有双重错误：无 0x 前缀的裸字节串会被 mpv 的 strtoll 按十进制误读，
 * 且小端字节序与整数表示相反——mpv 因此挂到错误/不存在的窗口，嵌入播放静默失效。
 * opts.hwnd 兼容数字/十进制字符串传入；无法识别时返回 null（不传 --wid，mpv 自开窗口）。
 */
function _hwndToDecimal(hwnd) {
  if (Buffer.isBuffer(hwnd)) {
    if (hwnd.length >= 8) return String(Number(hwnd.readBigUInt64LE(0)));
    if (hwnd.length >= 4) return String(hwnd.readUInt32LE(0));
    let n = 0;                                   // 异常短 Buffer：逐字节小端累加兜底
    for (let i = 0; i < hwnd.length; i++) n += hwnd[i] * Math.pow(256, i);
    return String(n);
  }
  if (typeof hwnd === 'number' && Number.isFinite(hwnd)) return String(Math.trunc(hwnd));
  if (typeof hwnd === 'string' && /^[0-9a-fA-Fx]+$/.test(hwnd)) return String(Number(hwnd));
  return null;
}

// -----------------------------------------------------------------------
//  IPC socket 连接
// -----------------------------------------------------------------------
// R2-1c 真机实测：spawn 后 ~7ms 即发起 connect，而 mpv 创建命名管道需 ~30~46ms
// （--force-window=immediate/--wid 下更慢）。Windows 上对尚不存在的管道
// net.connect 立即抛 ENOENT 且**不自带重试**，原实现因此把「mpv 尚在启动」
// 误判为失败 → 起播整体拒绝（渲染层只看到 connect ENOENT）。
// 修法：ENOENT/ECONNREFUSED 视为「管道未就绪」，在预算内退避重试；
// 进程已退出则立即失败（避免空等满预算），预算耗尽仍失败才报超时。
const CONNECT_BUDGET_MS = 5000;
const CONNECT_RETRY_MS = 25;

function _connectSocket(pipePath, opts) {
  const options = opts || {};
  const budgetMs = Number.isFinite(Number(options.timeoutMs)) && Number(options.timeoutMs) > 0
    ? Number(options.timeoutMs) : CONNECT_BUDGET_MS;
  const isAlive = typeof options.isAlive === 'function' ? options.isAlive : null;
  const startAt = Date.now();
  return new Promise((resolve, reject) => {
    let stopped = false;
    let timer = null;
    const finishErr = (err) => {
      if (stopped) return;
      stopped = true;
      if (timer) { clearTimeout(timer); timer = null; }
      reject(err);
    };
    const attempt = () => {
      if (stopped) return;
      const elapsed = Date.now() - startAt;
      if (elapsed >= budgetMs) { finishErr(new Error('socket connect timeout')); return; }
      if (isAlive && !isAlive()) {
        finishErr(Object.assign(new Error('mpv exited before IPC pipe ready'), { code: 'MPV_EXITED' }));
        return;
      }
      let sock;
      try {
        sock = net.connect(pipePath, () => {
          if (stopped) { try { sock.destroy(); } catch (_) {} return; }
          stopped = true;
          if (timer) { clearTimeout(timer); timer = null; }
          resolve(sock);
        });
      } catch (err) { finishErr(err); return; }
      sock.on('error', (err) => {
        try { sock.destroy(); } catch (_) {}
        if (stopped) return;
        // ECONNREFUSED：管道已建但 mpv 尚未 accept；ENOENT：管道还没建出来
        if (err && (err.code === 'ENOENT' || err.code === 'ECONNREFUSED')) {
          const left = budgetMs - (Date.now() - startAt);
          if (left <= 0) { finishErr(err); return; }
          timer = setTimeout(attempt, Math.min(CONNECT_RETRY_MS, left));
          return;
        }
        finishErr(err);
      });
    };
    attempt();
  });
}

// -----------------------------------------------------------------------
//  公开 API
// -----------------------------------------------------------------------

/**
 * 创建 mpv 实例
 * @param {object} opts
 *   - hwnd: 目标窗口句柄（Buffer），用于 --wid 嵌入
 *   - url: 播放地址
 *   - title: 窗口标题
 *   - extraArgs: 额外 mpv 参数
 * @returns {Promise<{id:string, pid:number}>}
 */
function createPlayer(opts) {
  opts = opts || {};
  if (!_config) return Promise.reject(new Error('mpv-controller 未初始化'));
  const mpvExe = _findMpvExe();
  if (!mpvExe) return Promise.reject(new Error('mpv.exe 不存在，请检查 _up_/media/mpv.exe（安装态 resources/media/mpv.exe）'));

  // Default exclusive: stop previous players before starting a new one so
  // track/video switches never leave two mpv processes fighting for GPU/CPU.
  const exclusive = opts.exclusive !== false;
  const prepare = exclusive ? destroyAllPlayers({ skipOverlays: false }) : Promise.resolve();

  return prepare.then(() => {
    const id = _genId();
    const pipePath = _makePipePath(id);
    const args = [
      '--no-terminal',
      '--force-window=immediate',
      '--keep-open=no',
      '--idle=yes',
      '--hr-seek-framedrop=no',
      '--input-ipc-server=' + pipePath,
    ];
    // I5：句柄十进制解码后再传（详见 _hwndToDecimal），不改其余参数拼接顺序
    const wid = _hwndToDecimal(opts.hwnd);
    if (wid) args.push('--wid=' + wid);
    if (opts.title) args.push('--force-media-title=' + opts.title);
    // 边播边删：缓存控制
    args.push('--demuxer-max-bytes=128MiB');
    args.push('--demuxer-readahead-secs=20');
    args.push('--cache-pause=yes');
    args.push('--cache-pause-initial=yes');
    // B2：流式源在既有参数体系内叠加 profile（固定表，见上方 MPV_STREAMING_ARGS）
    if (opts.profile === 'stream') args.push(...buildStreamingArgs());
    if (Array.isArray(opts.extraArgs)) {
      for (const item of opts.extraArgs) {
        if (typeof item !== 'string' || !item) continue;
        const key = item.split('=', 1)[0].replace(/^--?/, '').toLowerCase();
        if (!MPV_EXTRA_ARG_KEYS.has(key)) { _log('extraArg 已拦截:', summarizeExtraArg(item)); continue; }
        args.push(item);
      }
    }
    // Batch 5：`--` 终止符——其后内容一律按位置参数（媒体文件）解析；
    // url 即使以 `-` 开头也不会被 mpv 当作选项解析。
    args.push('--');
    // B2 凭据收紧：流式源在 argv/meta 中一律剥离 userinfo（认证走 --http-header-fields，
    // 由主进程桥接层注入），即便调用方误传带凭据 URL 也不会落进进程命令行。
    const playUrl = opts.profile === 'stream' ? redactUrl(opts.url) : opts.url;
    if (playUrl) args.push(playUrl);

    return new Promise((resolve, reject) => {
      let proc;
      try {
        // Ignore stdio pipes: unread stdout/stderr can block the child on Windows.
        proc = spawn(mpvExe, args, {
          windowsHide: true,
          detached: false,
          stdio: ['ignore', 'ignore', 'ignore'],
        });
      } catch (e) { reject(e); return; }
      const handle = {
        id, proc, socket: null, pipePath,
        eventHandlers: new Map(),
        meta: { url: playUrl, title: opts.title, pid: proc.pid, startedAt: Date.now() },
        _reqId: 1, _pending: new Map(),
      };
      _handles.set(id, handle);
      // B2：流式源布防 stall 看门狗（本地文件/qBt 回落路径不布防）
      if (opts.profile === 'stream') _armStreamStallWatchdog(id, MPV_STREAM_PROFILE.stallTimeoutMs);
      // Job Object 兜底：spawn 成功即纳入 KILL_ON_JOB_CLOSE 托管；失败只告警，不阻断播放。
      // 顶层 require 若抛错会在本守卫之前中断模块加载（属部署缺文件问题，不在守卫职责内）；
      // 本守卫覆盖「模块在、但未导出 assign」——测试沙盒 require 兜底返回 {}、模块被 stub/降级等。
      // 此时跳过并记录，不得裸调 assign：TypeError 会沿 new Promise 执行体上抛，拖垮整个起播。
      if (proc.pid) {
        if (typeof (jobObject && jobObject.assign) !== 'function') {
          _log('job object unavailable pid=' + proc.pid);
        } else {
          jobObject.assign(proc.pid).then((r) => {
            if (!r.ok) _log('job assign failed pid=' + proc.pid, r.error || r.unsupported);
          }).catch((e) => _log('job assign error pid=' + proc.pid, e.message));
        }
      }
      proc.on('exit', (code) => { _onProcessExit(id, code); });
      proc.on('error', (e) => { _log('proc error', id, e.message); });
      _connectSocket(pipePath, {
        isAlive: () => proc.exitCode === null && !proc.killed,
      }).then(sock => {
        if (!_handles.has(id)) {
          try { sock.destroy(); } catch (_) {}
          try { _killProcessTree(proc); } catch (_) {}
          reject(new Error('player exited during socket connect'));
          return;
        }
        handle.socket = sock;
        _bindSocket(id, sock);
        _log('player created', id, 'pid=' + proc.pid);
        resolve({ id, pid: proc.pid });
      }).catch(err => {
        _killProcessTree(proc);
        _handles.delete(id);
        reject(err);
      });
    });
  });
}

/** 销毁实例：保留句柄等 exit，失败时 Windows taskkill /T 兜底 */
function destroyPlayer(id) {
  const h = _handles.get(id);
  if (!h) return Promise.resolve(false);
  _clearStreamStallWatchdog(id);
  return (async () => {
    const proc = h.proc;
    try { if (h.socket) h.socket.destroy(); } catch (_) {}
    h.socket = null;
    for (const p of h._pending.values()) {
      try { p.reject(new Error('player destroyed')); } catch (_) {}
    }
    h._pending.clear();
    if (!proc || proc.exitCode !== null) {
      try { fs.unlinkSync(h.pipePath); } catch (_) {}
      // E3：进程已退出/缺失分支同样回收 overlay 子窗，避免 alwaysOnTop 未 parent 子窗残留
      _teardownOverlay(h);
      _handles.delete(id);
      return true;
    }
    try { proc.kill('SIGTERM'); } catch (_) {}
    const exited = await _waitForExit(proc, 400);
    if (!exited) {
      _killProcessTree(proc);
      await _waitForExit(proc, 800);
    }
    try { fs.unlinkSync(h.pipePath); } catch (_) {}
    // E3：正常/兜底强杀路径统一回收 overlay 子窗（与 _cleanupHandle 对齐）
    _teardownOverlay(h);
    _handles.delete(id);
    return true;
  })();
}

async function destroyAllPlayers(options) {
  const skipOverlays = !!(options && options.skipOverlays);
  const ids = Array.from(_handles.keys());
  await Promise.all(ids.map((id) => {
    const h = _handles.get(id);
    if (skipOverlays && h && h.overlayWin) return Promise.resolve(false);
    return destroyPlayer(id);
  }));
  return true;
}

/** 发送命令（对齐 mpv JSON IPC） */
function command(id, cmdArr) {
  const h = _handles.get(id);
  if (!h || !h.socket) return Promise.reject(new Error('player not found: ' + id));
  return new Promise((resolve, reject) => {
    const rid = h._reqId++;
    const payload = JSON.stringify({ command: cmdArr, request_id: rid }) + '\n';
    h._pending.set(rid, { resolve, reject });
    h.socket.write(payload);
    setTimeout(() => {
      if (h._pending.has(rid)) {
        h._pending.delete(rid);
        reject(new Error('command timeout'));
      }
    }, 10000);
  });
}

/** 获取属性 */
function getProperty(id, name) {
  return command(id, ['get_property', name]).then(r => r.data);
}

/** 设置属性 */
function setProperty(id, name, value) {
  return command(id, ['set_property', name, value]);
}

/** 订阅事件（渲染进程通过 IPC 注册回调） */
function onEvent(id, event, cb) {
  const h = _handles.get(id);
  if (!h) return;
  if (!h.eventHandlers.has(event)) h.eventHandlers.set(event, new Set());
  h.eventHandlers.get(event).add(cb);
}
function offEvent(id, event, cb) {
  const h = _handles.get(id);
  if (!h) return;
  const set = h.eventHandlers.get(event);
  if (set) set.delete(cb);
}

/** 一次性 seek（对齐 PDF 4.2 seek 处理） */
function seek(id, sec) {
  return command(id, ['seek', sec, 'absolute']);
}

/**
 * 停止播放（对齐 PDF 看完即删）。
 * Batch 7：原实现读取 h.meta 的缓存文件字段并 unlink，但全仓从未给该字段赋值（死分支）；
 * 缓存/下载文件的删除由 download-manager 与调用方（汇联控件条）负责，此处不再重复删除。
 */
function stopAndClean(id) {
  return command(id, ['stop']);
}


/** 脱敏 URL：清掉 userinfo 凭据（防御性；正常链路 url 已是无凭据形态）。 */
function redactUrl(u) {
  if (typeof u !== 'string' || !u) return u;
  try {
    const p = new URL(u);
    if (!p.username && !p.password) return u;
    p.username = '';
    p.password = '';
    return p.toString();
  } catch (_) { return u; }
}

/** 列出所有实例（URL 已脱敏，不含 userinfo 凭据）。 */
function listPlayers() {
  return Array.from(_handles.values()).map(h => ({
    id: h.id, pid: h.meta.pid, url: redactUrl(h.meta.url), title: h.meta.title, startedAt: h.meta.startedAt,
  }));
}

// -----------------------------------------------------------------------
//  内部
// -----------------------------------------------------------------------
/** B6：安装态 media 目录 `<resourcesPath>/resources/media`（与 video-config 同口径）。 */
function _packagedMediaDir() {
  try {
    const rp = typeof process !== 'undefined' ? process.resourcesPath : '';
    return rp ? path.resolve(String(rp), 'resources', 'media') : null;
  } catch (_) {
    return null;
  }
}

function _findMpvExe() {
  const root = path.resolve(__dirname, '..');
  const cfgDllDir = _config && _config.mpv && _config.mpv.dllPath
    ? path.dirname(path.resolve(root, String(_config.mpv.dllPath)))
    : '';
  const candidates = [];
  if (cfgDllDir) candidates.push(path.join(cfgDllDir, 'mpv.exe'));
  // B6：默认投放目录 _up_/media；安装态追加 resources/media（打包后无 _up_）
  candidates.push(path.resolve(root, '_up_', 'media', 'mpv.exe'));
  candidates.push(path.resolve(root, '_up_', 'mpv', 'mpv.exe'));
  const pkg = _packagedMediaDir();
  if (pkg) candidates.push(path.join(pkg, 'mpv.exe'));
  for (const c of candidates) { if (c && fs.existsSync(c)) return c; }
  return null;
}

function _makePipePath(id) {
  if (process.platform === 'win32') {
    return '\\\\.\\pipe\\' + id.replace(/[^a-zA-Z0-9_-]/g, '_');
  }
  return path.join(os.tmpdir(), id + '.sock');
}

function _bindSocket(id, sock) {
  const h = _handles.get(id);
  if (!h) return;
  let buf = '';
  sock.setEncoding('utf8');
  sock.on('data', chunk => {
    buf += chunk;
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (line) _handleLine(id, line);
    }
  });
  sock.on('error', e => _log('socket error', id, e.message));
  sock.on('close', () => _log('socket close', id));
}

function _handleLine(id, line) {
  const h = _handles.get(id);
  if (!h) return;
  let msg;
  try { msg = JSON.parse(line); } catch (e) { return; }
  if (msg.request_id != null) {
    const p = h._pending.get(msg.request_id);
    if (p) {
      h._pending.delete(msg.request_id);
      if (msg.error && msg.error !== 'success') p.reject(new Error(msg.error));
      else p.resolve(msg);
    }
    return;
  }
  if (msg.event) {
    const set = h.eventHandlers.get(msg.event);
    if (set) set.forEach(cb => { try { cb(msg); } catch (e) {} });
    const all = h.eventHandlers.get('*');
    if (all) all.forEach(cb => { try { cb(msg); } catch (e) {} });
    if (_eventBroadcast) {
      try { _eventBroadcast(id, msg.event, msg); } catch (e) {}
    }
  }
}

function _onProcessExit(id, code) {
  const h = _handles.get(id);
  if (!h) return;
  const payload = { event: 'shutdown', id, code };
  const all = h.eventHandlers.get('*');
  if (all) all.forEach(cb => { try { cb(payload); } catch (e) {} });
  if (_eventBroadcast) {
    try { _eventBroadcast(id, 'shutdown', payload); } catch (e) {}
  }
  _cleanupHandle(id);
}

/**
 * E3：幂等销毁 overlay 子窗并清空引用。
 * 所有回收路径（destroyPlayer / destroyAllPlayers / _cleanupHandle / destroyOverlay / shutdown）统一复用，
 * 避免某条路径漏销毁导致 alwaysOnTop 未 parent 子窗残留屏幕；句柄删除后渲染层也将永远无法经
 * destroyOverlay 触达该窗（泄漏 + 无法清理）。重复调用安全：overlayWin 已置 null 时直接 no-op。
 */
function _teardownOverlay(h) {
  if (h && h.overlayWin) {
    try { h.overlayWin.destroy(); } catch (_) {}
    h.overlayWin = null;
  }
}

function _cleanupHandle(id) {
  const h = _handles.get(id);
  if (!h) return;
  _clearStreamStallWatchdog(id);
  if (h.socket) { try { h.socket.destroy(); } catch (e) {} }
  // I2/E3：进程退出回收 overlay 子窗并清空引用（详见 _teardownOverlay）
  _teardownOverlay(h);
  try { fs.unlinkSync(h.pipePath); } catch (e) {}
  _handles.delete(id);
}

/**
 * 创建播放器叠加窗口（无边框、透明背景、置顶），把 mpv 视频输出嵌入其中。
 * 返回 { overlayId, playerId, hwnd }。
 */
function createOverlay(opts) {
  opts = opts || {};
  const { BrowserWindow } = getElectron();
  const overlayId = 'ovl-' + crypto.randomBytes(4).toString('hex');
  const win = new BrowserWindow({
    width: opts.width || 800,
    height: opts.height || 450,
    x: opts.x || 0,
    y: opts.y || 0,
    frame: false,
    transparent: true,
    hasShadow: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    resizable: false,
    focusable: false,
    parent: opts.parentHwnd ? undefined : undefined,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: false },
  });
  win.setIgnoreMouseEvents(true);
  win.loadURL('data:text/html,<html><body style="margin:0;background:transparent"></body></html>');
  const hwnd = win.getNativeWindowHandle();
  return createPlayer(Object.assign({}, opts, { hwnd })).then(r => {
    const handle = _handles.get(r.id);
    if (!handle) {
      try { win.destroy(); } catch (_) {}
      return { ok: false, error: 'player exited immediately after create' };
    }
    handle.overlayId = overlayId;
    handle.overlayWin = win;
    win.show();
    return { ok: true, data: { overlayId, playerId: r.id, pid: r.pid, hwnd: hwnd.toString('hex') } };
  }).catch(err => {
    try { win.destroy(); } catch (e) {}
    return { ok: false, error: err.message };
  });
}

function destroyOverlay(playerId) {
  const h = _handles.get(playerId);
  if (!h) return Promise.resolve(false);
  // E3：统一走幂等 helper，销毁后一并清空引用（原实现只 destroy 不置 null）
  _teardownOverlay(h);
  return destroyPlayer(playerId);
}

async function shutdown() {
  const ids = Array.from(_handles.keys());
  await Promise.all(ids.map(async (id) => {
    const h = _handles.get(id);
    if (!h) return;
    _clearStreamStallWatchdog(id);
    try { if (h.socket) h.socket.destroy(); } catch (_) {}
    for (const p of h._pending.values()) {
      try { p.reject(new Error('app shutting down')); } catch (_) {}
    }
    h._pending.clear();
    if (h.proc && h.proc.exitCode === null) {
      _killProcessTree(h.proc);
      await _waitForExit(h.proc, 400);
    }
    // Batch 7/E3：退出路径回收 overlay 子窗（统一复用幂等 helper，行为不变）
    _teardownOverlay(h);
    try { fs.unlinkSync(h.pipePath); } catch (_) {}
    _handles.delete(id);
  }));
  _handles.clear();
}

// -----------------------------------------------------------------------
//  D1：overlay bounds 同步（渲染层 CSS px → 屏幕逻辑 px）
// -----------------------------------------------------------------------

/** rect 四字段校验：非有限数或宽高非正 → throw（compute/setOverlayRect 共用） */
function _assertValidRect(rect) {
  const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
  if (!rect || !isNum(rect.x) || !isNum(rect.y) || !isNum(rect.width) || !isNum(rect.height)) {
    throw new Error('rect 必须为有限数：x/y/width/height');
  }
  if (rect.width <= 0 || rect.height <= 0) throw new Error('rect.width/height 必须大于 0');
}

/**
 * 纯函数：把渲染层视频容器 rect（getBoundingClientRect，CSS px）换算成
 * overlay 窗口的屏幕逻辑坐标。
 * 换算方向：CSS px ÷ zoomFactor = 逻辑 px，再加主窗口客户区屏幕原点。
 * getContentBounds 的 x/y 即客户区（标题栏/边框之外）左上角的屏幕逻辑坐标，
 * 因此无需额外扣减标题栏高度；overlay 为无边框窗，其 setBounds 原点即内容原点。
 * @param {{x:number,y:number,width:number,height:number}} contentBounds 主窗口 getContentBounds()
 * @param {number} zoomFactor webContents.getZoomFactor()；≤0 或非有限时按 1
 * @param {{x:number,y:number,width:number,height:number}} rect 容器 rect（CSS px）
 * @returns {{x:number,y:number,width:number,height:number}} 逻辑 px，四舍五入，宽高最小 1
 */
function computeOverlayScreenBounds(contentBounds, zoomFactor, rect) {
  _assertValidRect(rect);
  const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
  if (!contentBounds || !isNum(contentBounds.x) || !isNum(contentBounds.y)) {
    throw new Error('contentBounds 缺 x/y');
  }
  const z = isNum(zoomFactor) && zoomFactor > 0 ? zoomFactor : 1;
  return {
    x: contentBounds.x + Math.round(rect.x / z),
    y: contentBounds.y + Math.round(rect.y / z),
    width: Math.max(1, Math.round(rect.width / z)),
    height: Math.max(1, Math.round(rect.height / z)),
  };
}

/**
 * 把 overlay 窗口 bounds 同步到视频容器矩形。
 * - 句柄不存在 / 无 overlayWin（含已被 destroyOverlay 销毁）→ false（安全 no-op）
 * - rect 非法 → throw，由 IPC 层统一转 {ok:false,error}
 * - Electron 侧异常（窗口半途销毁等生命周期竞态，T158 教训）→ 捕获后返 false
 * @param {string} playerId
 * @param {{x:number,y:number,width:number,height:number}} rect 容器 rect（CSS px）
 * @param {object} [mainWindow] 可选注入主窗口，缺省用 setMainWindow 注册的主窗口
 * @returns {boolean} 是否实际设置了 bounds
 */
function setOverlayRect(playerId, rect, mainWindow) {
  const h = _handles.get(playerId);
  if (!h || !h.overlayWin) return false;
  const win = mainWindow || _mainWindow;
  if (!win || typeof win.getContentBounds !== 'function') {
    throw new Error('mainWindow 未初始化，无法换算 overlay 坐标');
  }
  // 先校验 rect：参数错误必须抛出，不能被下面的窗口异常兜底吞掉
  _assertValidRect(rect);
  try {
    const zoom = typeof win.webContents.getZoomFactor === 'function' ? win.webContents.getZoomFactor() : 1;
    h.overlayWin.setBounds(computeOverlayScreenBounds(win.getContentBounds(), zoom, rect));
    return true;
  } catch (e) {
    _log('setOverlayRect skipped', playerId, e.message);
    return false;
  }
}

/** 测试缝：暴露句柄表引用，供 node --test 注入/清理假 overlay 句柄；生产代码不调用 */
function _getHandlesForTest() { return _handles; }

module.exports = {
  setConfig, setMainWindow, setEventBroadcast,
  createPlayer, destroyPlayer, destroyAllPlayers, createOverlay, destroyOverlay,
  command, getProperty, setProperty,
  onEvent, offEvent, seek, stopAndClean, listPlayers, shutdown,
  computeOverlayScreenBounds, setOverlayRect, _getHandlesForTest,
  // B2 流式 profile（参数表/超时/纯函数供单测与桥接层对齐）
  MPV_STREAM_PROFILE, MPV_STREAMING_ARGS, buildStreamingArgs, evaluateStreamStall,
  redactUrl,
};
