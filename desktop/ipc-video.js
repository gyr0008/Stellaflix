'use strict';

/**
 * Stellaflare 影视态 — 主进程 IPC 集中处理器 (ipc-video.js)
 * ----------------------------------------------------------------------------
 * 注册所有 stellaflix-video:* 的 IPC 通道，把 invoke 派发到 mpv-controller /
 * download-manager / ffprobe / protocol-adapters。
 *
 * 与现有 main.js 的关系：
 *   - main.js 保留音乐态的所有 handler 不动
 *   - ipc-video.js 在 main.js 启动时由 initIpc() 注册到同一 ipcMain 实例
 *   - 二者职责清晰：音乐态 handler 在 main.js，影视态 handler 在本文件
 *
 * 加载顺序：main.js → require('./ipc-video') → initIpc()
 *
 * Batch 5（IPC 安全加固）：
 *   - 所有 handler 经 handle() 统一做发送方校验（main.js 注入 isTrustedMainWindowIpc）；
 *   - mpv-command / mpv-get-property / mpv-set-property 走命令/属性白名单，
 *     白名单逐个对齐 preload 桥（window.stellaflixVideo.player）在渲染层的真实使用点。
 *
 * Batch 6（协议适配器安全）：
 *   - protocol-resolve-* 先过 video-config.protocols.*.enabled 门禁，禁用即 {ok:false}，
 *     不触达适配器；未配置 protocols 时按默认放行（兼容旧配置与既有测试）。
 */

const path = require('path');
const { ipcMain } = require('electron');
const mpvCtrl = require('./mpv-controller');
const download = require('./download-manager');
const ffprobe = require('./ffprobe');
const videoConfig = require('./video-config');
const protocolAdapters = require('./protocol-adapters');
const streamBtih = require('./stream-kernel/btih');
const streamRoute = require('./stream-kernel/route');

let _log = () => {};

// -----------------------------------------------------------------------
//  Batch 5：发送方校验 + 命令/属性白名单
// -----------------------------------------------------------------------
// 校验器由 main.js 注入（复用其 isTrustedMainWindowIpc：仅主窗口本地文档、非子框架）。
// 未注入时保持既有派发行为（与 bangumi-mirror 的 opt-in 模式一致；既有单测/工具以无 sender
// 事件直接调用 handler，注入后由 main.js 在生产路径统一接管）。
let _isTrustedSender = null;

// mpv JSON IPC 命令白名单：对齐 preload 暴露面在渲染层的全部真实使用点。
// 目前仅在线 mpv 内核起播使用 player.command(id, ['loadfile', url])；
// 'stop' 为内部 stopAndClean 专用（不经 IPC command 通道），故不在列。
const MPV_COMMAND_ALLOWLIST = new Set(['loadfile']);

// 属性白名单：对齐渲染层 getProperty/setProperty 实际读写的属性——
// time-pos / duration（进度轮询）、pause / volume（汇联播控条）、http-header-fields（内核直连头）。
const MPV_PROPERTY_ALLOWLIST = new Set(['time-pos', 'duration', 'pause', 'volume', 'http-header-fields']);

/** 统一注册：先做发送方校验（注入时），再派发。返回形状一律 {ok:true,data} / {ok:false,error}。 */
function handle(channel, fn) {
  ipcMain.handle(channel, (event, ...args) => {
    if (typeof _isTrustedSender === 'function' && !_isTrustedSender(event)) {
      return { ok: false, error: 'UNTRUSTED_SENDER' };
    }
    return fn(...args);
  });
}

/** 校验 mpv 命令数组；返回 null（放行）或 {ok:false,error}（拒绝）。 */
function checkCommand(cmd) {
  if (!Array.isArray(cmd) || cmd.length === 0) return { ok: false, error: 'INVALID_COMMAND' };
  const name = cmd[0];
  if (typeof name !== 'string' || !MPV_COMMAND_ALLOWLIST.has(name)) {
    return { ok: false, error: 'COMMAND_NOT_ALLOWED' };
  }
  // loadfile 仅接受 [loadfile, url] 形态（渲染层唯一用法），多余参数一律拒绝
  if (name === 'loadfile' && (cmd.length !== 2 || typeof cmd[1] !== 'string')) {
    return { ok: false, error: 'INVALID_COMMAND_ARGS' };
  }
  for (let i = 1; i < cmd.length; i++) {
    const v = cmd[i];
    if (v !== null && typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') {
      return { ok: false, error: 'INVALID_COMMAND_ARGS' };
    }
  }
  return null;
}

/** 校验属性名/值；返回 null（放行）或 {ok:false,error}（拒绝）。 */
function checkProperty(name, value) {
  if (typeof name !== 'string' || !MPV_PROPERTY_ALLOWLIST.has(name)) {
    return { ok: false, error: 'PROPERTY_NOT_ALLOWED' };
  }
  if (value !== undefined && value !== null
      && typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
    return { ok: false, error: 'INVALID_PROPERTY_VALUE' };
  }
  return null;
}

// -----------------------------------------------------------------------
//  Batch B2：stream-kernel（rqbit 边下边播）最小可播闭环桥接
// -----------------------------------------------------------------------
// 通道：add（添加 magnet）/ list（任务列表）/ delete（删除任务）/ url（取本地 Range 流 URL）。
// 全部经 handle() 注册，自动带 main.js 注入的发送方校验；返回形状一律
// {ok:true,data} / {ok:false,error}，error 为固定英文串——内部绝对路径 /
// rqbit 凭据 / 完整 magnet token 一律不外泄（见 normalizeStreamError）。
//
// 职责边界：本层做「灰度路由 + 超时 + 归一错误 + 设置读写/状态」，BT 细节在
// desktop/stream-kernel/*。B3 起 mode=off/gray/on 三态在此生效（route 纯函数），
// 失败回落 qBt 由渲染层按 FALLBACK_ERRORS 重试；qBt 既有链路完全不动。
// 仍不做（留给后续 Batch）：打包签名（B4）、真机整链路验收（B5）。
const STREAM_CHANNELS = Object.freeze({
  add: 'stellaflix-video:stream-add',
  list: 'stellaflix-video:stream-list',
  delete: 'stellaflix-video:stream-delete',
  url: 'stellaflix-video:stream-url',
  // B3：灰度路由判定 / 设置读写 / 内核状态（诊断面板数据源）
  route: 'stellaflix-video:stream-route',
  configGet: 'stellaflix-video:stream-config-get',
  configSet: 'stellaflix-video:stream-config-set',
  status: 'stellaflix-video:stream-status',
});

// -----------------------------------------------------------------------
//  六期 B4：Torznab 发现层（索引器配置读写 + 搜索聚合）
// -----------------------------------------------------------------------
// 通道：config-get / config-set / search。全部经 handle() 注册，带发送方校验；
// 返回形状一律 {ok:true,data} / {ok:false,error}，error 为固定英文串——
// 索引器 URL / apikey / 上游响应细节一律不外泄（见 service/client 的错误归一）。
// 合规边界：只解析种子元数据（标题/体积/做种数/magnet），不做内容站导航/分类浏览入口；
// 未启用任何索引器时不会发起外部请求。
const TORZNAB_CHANNELS = Object.freeze({
  configGet: 'stellaflix-video:torznab-config-get',
  configSet: 'stellaflix-video:torznab-config-set',
  search: 'stellaflix-video:torznab-search',
});

const TORZNAB_ERR = Object.freeze({
  INVALID_CONFIG: 'TORZNAB_INVALID_CONFIG',
  CONFIG_IO: 'TORZNAB_CONFIG_IO',
  NOT_FOUND: 'TORZNAB_NOT_FOUND',
  // service/client 层固定码一并纳入白名单，避免被归一成 INTERNAL（B4 评审返修）。
  INVALID_QUERY: 'TORZNAB_INVALID_QUERY',
  NO_INDEXERS: 'TORZNAB_NO_INDEXERS',
  RATE_LIMITED: 'TORZNAB_RATE_LIMITED',
  RESPONSE_TOO_LARGE: 'TORZNAB_RESPONSE_TOO_LARGE',
  SEARCH_FAILED: 'TORZNAB_SEARCH_FAILED',
  INTERNAL: 'TORZNAB_INTERNAL',
});

const TORZNAB_KNOWN = new Set(Object.keys(TORZNAB_ERR).map((k) => TORZNAB_ERR[k]));

/** 服务层错误码归一：只回固定码，service 的原始 message/URL 绝不回传渲染层。 */
function normalizeTorznabError(err) {
  const raw = err && typeof err.code === 'string' ? err.code : '';
  if (raw === 'TORZNAB_CONFIG_IO' || raw === TORZNAB_ERR.CONFIG_IO) return TORZNAB_ERR.CONFIG_IO;
  if (raw === 'TORZNAB_INVALID_CONFIG') return TORZNAB_ERR.INVALID_CONFIG;
  if (raw === 'TORZNAB_NOT_FOUND') return TORZNAB_ERR.NOT_FOUND;
  if (TORZNAB_KNOWN.has(raw)) return raw;
  return TORZNAB_ERR.INTERNAL;
}

const STREAM_ERR = Object.freeze({
  INVALID_MAGNET: 'STREAM_INVALID_MAGNET',
  UNSUPPORTED_V2: 'STREAM_UNSUPPORTED_V2',
  NOT_AVAILABLE: 'STREAM_NOT_AVAILABLE',
  METADATA_TIMEOUT: 'STREAM_METADATA_TIMEOUT',
  STALLED: 'STREAM_STALLED',
  TASK_NOT_FOUND: 'STREAM_TASK_NOT_FOUND',
  STORE_FAILED: 'STREAM_STORE_FAILED',
  KERNEL_ERROR: 'STREAM_KERNEL_ERROR',
  // B3：mode=off 时内核不可用；gray 多文件任务不走内核（调用方应回落 qBt）
  DISABLED: 'STREAM_DISABLED',
  NOT_FRIENDLY: 'STREAM_NOT_FRIENDLY',
  SETTINGS_FAILED: 'STREAM_SETTINGS_FAILED',
  INTERNAL: 'STREAM_INTERNAL',
  // B3 评审返修：内核侧清理（forget）失败——remove 报错或按 infoHash 对账仍命中，
  // 说明同 infoHash 任务可能残留。此时**不可回落**（回落会再拉一份，变双下载），
  // 直接提示用户；刻意不纳入 route.FALLBACK_ERRORS / 渲染层回落表。
  CLEANUP_FAILED: 'STREAM_CLEANUP_FAILED',
});

// 超时依据（对齐上游设计 §3.7，均为流式内核等待上限，非 mpv 起播参数）：
//   metadataTimeoutMs=60s：DHT/tracker peer 发现 + metadata 拉取的冷启动预算。
//     POC 本地 swarm 实测 add→metadata 仅 154ms；公网慢网给到 60s 已属宽松，
//     超时即判定该源不适合流式（由上层回落 qBt），不无限等。
//   stallTimeoutMs=90s：起播停滞预算，取 ≥1.5×metadata 超时，覆盖首个 piece
//     在慢速链路上的到达时间；超过即 STALLED，UI 提示改用完整下载。
const STREAM_METADATA_TIMEOUT_MS = 60000;
const STREAM_STALL_TIMEOUT_MS = 90000;
// C1：add/元数据阶段预算下限 30s（对齐 B5 真机登记建议）。rqbit 的 POST /torrents
// 会同步等待元数据解析，公网实测约 14~15s 已贴近旧客户端默认 15s 超时；把下限抬到
// 30s 并随 addMagnet 显式下发，避免弱网下客户端先超时、IPC 空等或「差一点就成功」误判。
const STREAM_ADD_METADATA_TIMEOUT_MS = 30000;
const STREAM_METADATA_POLL_MS = 500;
const STREAM_STALL_POLL_MS = 1000;

// 流式目标文件扩展名（多文件种子默认选第一个视频文件；单文件种子全选）
const STREAM_VIDEO_EXTS = new Set(['mp4', 'mkv', 'avi', 'mov', 'wmv', 'flv', 'webm', 'ts', 'm2ts', 'mpg', 'mpeg', 'm4v']);

// addMagnet 源 scheme 白名单：magnet / http(s)，拒绝本地路径与其它协议
const STREAM_SOURCE_RE = /^(?:magnet:|https?:\/\/)/i;

// 允许透传的 rqbit-client 固定错误串（不含任何路径/凭据）
const STREAM_KNOWN_KERNEL_ERRORS = new Set([
  'RQBIT_TIMEOUT', 'RQBIT_CONNECT_REFUSED', 'RQBIT_REQUEST_FAILED',
  'RQBIT_BAD_RESPONSE', 'RQBIT_INVALID_JSON', 'RQBIT_ADD_NO_ID',
  'RQBIT_INVALID_ARGUMENT',
]);

// B3：TorrServer 客户端固定错误串白名单。与 route.FALLBACK_ERRORS 的 TorrServer 子集
// 对应，用于「失败后回落 qBt」；其余（INVALID_JSON/ARGUMENT/LINK/RANGE）是输入或
// 协议编程错误，不参与自动回落。
const STREAM_TORRSERVER_KNOWN_ERRORS = new Set([
  'TORRSERVER_TIMEOUT', 'TORRSERVER_CONNECT_REFUSED', 'TORRSERVER_REQUEST_FAILED',
  'TORRSERVER_BAD_RESPONSE', 'TORRSERVER_INVALID_JSON', 'TORRSERVER_ADD_NO_HASH',
  'TORRSERVER_INVALID_ARGUMENT',
]);

// B3：TorrServer 托管层（index.js）启动/就绪/分发校验固定码。这类错误多带
// 「候选路径」等明细文本，归一时只取前缀固定串，明细绝不回传渲染层。
// B3 评审返修：补 TORRSERVER_SIZE_MISMATCH（体积不符，torrserver-dist.js 产出），
// 与 route.FALLBACK_ERRORS 的 TorrServer 子集对齐；UNREADABLE 原已在表内。
const STREAM_TORRSERVER_HOST_ERRORS = new Set([
  'TORRSERVER_NOT_FOUND',
  'TORRSERVER_DIST_MANIFEST_INVALID',
  'TORRSERVER_CHECKSUM_MISMATCH',
  'TORRSERVER_SIZE_MISMATCH',
  'TORRSERVER_UNREADABLE',
  'TORRSERVER_DATA_DIR_FAILED',
  'TORRSERVER_ACCS_DB_FAILED',
  'TORRSERVER_PORT_FAILED',
  'TORRSERVER_CLIENT_UNAVAILABLE',
  'TORRSERVER_SPAWN_FAILED',
  'TORRSERVER_EXITED_BEFORE_READY',
  'TORRSERVER_READY_TIMEOUT',
]);

/** 从内核异常文本中抽取固定错误码前缀（内核抛出的 message 可能附带候选路径等明细）。 */
function extractKernelErrorCode(raw) {
  const m = /^(TORRSERVER_[A-Z0-9_]+|RQBIT_[A-Z0-9_]+)/.exec(String(raw || '').trim());
  return m ? m[1] : '';
}

/**
 * 归一错误：只输出固定码。rqbit/torrserver 固定串原样透传；magnet 非法单独映射；
 * 其余（含 Error 文本，可能带绝对路径/端口）一律收敛为 STREAM_INTERNAL，
 * 绝不把内部异常 message 回给渲染层。
 */
function normalizeStreamError(err) {
  const raw = typeof err === 'string' ? err : String((err && err.message) || err || '');
  // 本模块自定义固定码原样透传（否则会被当成内部异常收敛成 INTERNAL）
  for (const k of Object.keys(STREAM_ERR)) {
    if (STREAM_ERR[k] === raw) return raw;
  }
  if (raw === 'RQBIT_INVALID_MAGNET') return STREAM_ERR.INVALID_MAGNET;
  if (STREAM_KNOWN_KERNEL_ERRORS.has(raw)) return raw;
  // B3：TorrServer 固定串透传；带明细的启动异常按前缀抽取（明细可能含绝对路径，不外泄）
  if (STREAM_TORRSERVER_KNOWN_ERRORS.has(raw)) return raw;
  const code = extractKernelErrorCode(raw);
  if (code && (STREAM_KNOWN_KERNEL_ERRORS.has(code)
    || STREAM_TORRSERVER_KNOWN_ERRORS.has(code)
    || STREAM_TORRSERVER_HOST_ERRORS.has(code))) return code;
  if (err && err.code === 'STREAM_STORE_IO') return STREAM_ERR.STORE_FAILED;
  if (/^HTTP_\d+$/.test(raw)) return STREAM_ERR.KERNEL_ERROR;
  return STREAM_ERR.INTERNAL;
}

function streamNum(v, d) {
  return Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d;
}

// 时钟源可注入：仅测试用（默认 Date.now），让超时用例可在虚拟时间下确定性推进，
// 不必真实等待 30s+ 的预算。生产路径恒为系统时钟。
let _clockFn = () => Date.now();
function now() { return _clockFn(); }

/**
 * C1 返修：add/元数据阶段统一预算解析——addMagnet 请求超时与元数据等待共用同一口径，
 * 且都不低于 STREAM_ADD_METADATA_TIMEOUT_MS（30s）下限。避免一侧可被配小导致
 * 「客户端先超时」或「IPC 空等却误报 METADATA_TIMEOUT」的不对称。
 */
function resolveMetadataBudgetMs(rt) {
  return Math.max(
    streamNum(rt && rt.addMetadataTimeoutMs,
      streamNum(rt && rt.metadataTimeoutMs, STREAM_ADD_METADATA_TIMEOUT_MS)),
    STREAM_ADD_METADATA_TIMEOUT_MS,
  );
}

function streamSleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

/**
 * B3 评审返修：认领失败后的「forget」收口——remove 后按任务主键/infoHash 对账，
 * 确认内核侧任务确已消失，避免「remove 静默失败（异常或 !ok）」导致同 infoHash
 * 残留：随后渲染层回落 qBt 或用户重试会再拉一份 → 双行/双下载。
 *
 * 语义：
 *   - remove 抛异常 / 返回 !ok → {ok:false,error:CLEANUP_FAILED}；
 *   - remove ok 但 list() 仍命中同 id/infoHash → {ok:false,error:CLEANUP_FAILED}；
 *   - list() 本身查询失败属「不可判」——remove 已 ok，不额外误判为清理失败。
 * deleteFiles 恒传 false（forget 意图＝保留本地数据），与 rqbit forget 对齐。
 */
async function forgetStreamTask(client, taskId) {
  const id = String(taskId === undefined || taskId === null ? '' : taskId);
  if (!client || typeof client.remove !== 'function' || !id) {
    return { ok: false, error: STREAM_ERR.CLEANUP_FAILED };
  }
  let removed = false;
  try {
    const rr = await client.remove(id, { deleteFiles: false });
    removed = !!(rr && rr.ok);
  } catch (_) {
    removed = false;
  }
  if (!removed) return { ok: false, error: STREAM_ERR.CLEANUP_FAILED };
  // 对账：TorrServer 归一后 id=hash、infoHash=hash；rqbit 主键为 id。
  try {
    const lr = await client.list();
    const rows = (lr && lr.ok && Array.isArray(lr.data)) ? lr.data : null;
    if (rows) {
      const key = id.toLowerCase();
      const still = rows.some((t) => {
        if (!t) return false;
        const rid = String(t.id !== undefined && t.id !== null ? t.id : (t.hash || '')).toLowerCase();
        const rih = String(t.infoHash || '').toLowerCase();
        return rid === key || (!!rih && rih === key);
      });
      if (still) return { ok: false, error: STREAM_ERR.CLEANUP_FAILED };
    }
  } catch (_) { /* 对账查询失败：remove 已 ok，按成功处理 */ }
  return { ok: true };
}

/** 选目标文件下标（数组位置）：显式请求优先；否则第一个 included 的视频文件；再否则第一个 included；最后 0。 */
function pickStreamFileIndex(files, requested) {
  const list = Array.isArray(files) ? files : [];
  if (Number.isInteger(requested) && requested >= 0 && requested < list.length) return requested;
  const includedIdx = [];
  for (let i = 0; i < list.length; i++) if (list[i] && list[i].included !== false) includedIdx.push(i);
  const pool = includedIdx.length ? includedIdx : list.map((_, i) => i);
  if (!pool.length) return 0;
  for (const i of pool) {
    const name = String((list[i] && (list[i].name || list[i].path)) || '').toLowerCase();
    const ext = name.slice(name.lastIndexOf('.') + 1);
    if (STREAM_VIDEO_EXTS.has(ext)) return i;
  }
  return pool[0];
}

/**
 * B3：识别内核 provider。显式 `__provider` 标记优先；否则按能力形态判定
 * （rqbit 暴露 addMagnet/updateOnlyFiles，TorrServer 只有 add）。
 */
function kernelProvider(client) {
  if (!client) return 'rqbit';
  if (client.__provider === 'torrserver' || client.__provider === 'rqbit') return client.__provider;
  return typeof client.addMagnet === 'function' ? 'rqbit' : 'torrserver';
}

/**
 * B3：把「数组位置」换算为该内核的文件下标。
 * - rqbit：流 URL 直接用数组位置（0 起），二者一致；
 * - TorrServer：/stream?index= 为 **1 起**（B1 spike 实测 file_stats[].id=1 起），
 *   故按 entry.files 快照里的真实 id 映射，缺失时兜底 pos+1。
 */
function kernelFileIndexOf(client, entry, pos) {
  const provider = kernelProvider(client);
  const idx = Number.isInteger(pos) && pos >= 0 ? pos : 0;
  if (provider !== 'torrserver') return idx;
  const files = entry && Array.isArray(entry.files) ? entry.files : [];
  const hit = files[idx];
  return hit && Number.isInteger(hit.index) && hit.index > 0 ? hit.index : idx + 1;
}

/** 归一内核 metadata 文件行 → 索引快照（index/name/size），供列表与下标换算。 */
function kernelFileSnapshot(metaFiles, provider) {
  const list = Array.isArray(metaFiles) ? metaFiles : [];
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const f = list[i] || {};
    let index = Number.isInteger(f.index) ? f.index : (provider === 'torrserver' ? i + 1 : i);
    // TorrServer 的 id 为 1 起；rqbit 归一后 index 为 0 起，原样保留
    if (provider === 'torrserver' && (!Number.isInteger(f.index) || f.index <= 0)) index = i + 1;
    out.push({
      index,
      name: String(f.name || f.path || ''),
      size: typeof f.size === 'number' && Number.isFinite(f.size) ? f.size : 0,
    });
    if (out.length >= 1000) break;
  }
  return out;
}

/** 解析最终文件位置：显式请求（数组位置）> 索引记录 > info 里第一个视频文件 > 0。 */
async function resolveStreamFileIndex(client, entry, requested) {
  if (Number.isInteger(requested) && requested >= 0) return requested;
  if (entry && Array.isArray(entry.selected) && entry.selected.length) return entry.selected[0];
  const r = await client.info(entry.taskId);
  if (r && r.ok) return pickStreamFileIndex(r.data && r.data.files, -1);
  return 0;
}

/**
 * 任务存在性快速对账：list 有该 id 即真；list 不可用时退回 info。
 * 用于 url/delete 在等待/破坏性操作前先识别陈旧 taskId（避免走完 90s stall）。
 */
async function streamTaskExists(client, taskId) {
  if (!client) return false;
  const lr = await client.list();
  if (lr && lr.ok && Array.isArray(lr.data)) {
    return lr.data.some((t) => String((t && t.id) === undefined ? '' : t.id) === String(taskId));
  }
  const ir = await client.info(taskId);
  return !!(ir && ir.ok);
}

/**
 * B3 修正：索引 sizeBytes 只累计**纳入下载**的文件（included !== false）。
 * 旧实现把被 update_only_files 排除的剧集/样片也算进缓存体积，导致 LRU 计数偏大。
 */
function streamTotalBytes(files) {
  let total = 0;
  for (const f of (Array.isArray(files) ? files : [])) {
    if (f && f.included !== false && typeof f.size === 'number' && Number.isFinite(f.size)) total += f.size;
  }
  return total;
}

/**
 * R2-2 未决风险①处置：冷启动预热（prefetch）。
 * 元数据落地 / 缓存命中后，后台发一个小 Range 请求催 rqbit 取首片，降低「点播放或 seek 时
 * 首个区间因哈希校验阻塞数十秒」的概率。刻意不 await、失败只记日志：预热是优化而非正确性
 * 前提，绝不拖累加任务返回。注意它只暖起始区间，跨区 seek 仍取决于该处分片是否已到。
 */
function prewarmStream(client, taskId, fileIndex, tag) {
  if (!client || typeof client.prefetch !== 'function' || taskId === undefined || taskId === null || taskId === '') return;
  const idx = Number.isInteger(fileIndex) && fileIndex >= 0 ? fileIndex : 0;
  try {
    Promise.resolve(client.prefetch(String(taskId), { fileIndex: idx }))
      .then(function (r) {
        _log('stream prewarm ' + tag + ' ok=' + !!(r && r.ok)
          + (r && r.ok ? ' bytes=' + (r.data && r.data.receivedBytes) : ' err=' + ((r && r.error) || 'none')));
      })
      .catch(function (e) { _log('stream prewarm ' + tag + ' failed ' + normalizeStreamError(e)); });
  } catch (_) {}
}

/** 等待 metadata：轮询 info 直到有文件列表；内核不可用 → NOT_AVAILABLE；超时 → METADATA_TIMEOUT。 */
async function waitForStreamMetadata(client, taskId, rt) {
  // C1 返修：与 addMagnet 同一预算口径，且带 30s 下限（避免配置过小造成空等误报）
  const timeoutMs = resolveMetadataBudgetMs(rt);
  const pollMs = streamNum(rt.metadataPollMs, STREAM_METADATA_POLL_MS);
  const deadline = now() + timeoutMs;
  for (;;) {
    const r = await client.info(taskId);
    if (r && r.ok) {
      const files = r.data && Array.isArray(r.data.files) ? r.data.files : [];
      if (files.length) {
        return { ok: true, name: (r.data && r.data.name) || '', files };
      }
    } else if (r && (r.error === 'RQBIT_CONNECT_REFUSED' || r.error === 'TORRSERVER_CONNECT_REFUSED')) {
      return { ok: false, error: STREAM_ERR.NOT_AVAILABLE };
    }
    if (rt.kernel && rt.kernel.state && rt.kernel.state.available === false) {
      return { ok: false, error: STREAM_ERR.NOT_AVAILABLE };
    }
    if (now() >= deadline) return { ok: false, error: STREAM_ERR.METADATA_TIMEOUT };
    await streamSleep(pollMs);
  }
}

/** 等待可播前缀：轮询 stats 直到有进度/完成；超时 → STALLED（起播停滞）。 */
async function waitForStreamPlayablePrefix(client, taskId, rt) {
  const timeoutMs = streamNum(rt.stallTimeoutMs, STREAM_STALL_TIMEOUT_MS);
  const pollMs = streamNum(rt.stallPollMs, STREAM_STALL_POLL_MS);
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const r = await client.stats(taskId);
    if (r && r.ok && r.data) {
      if (Number(r.data.progressBytes) > 0 || r.data.finished === true) return { ok: true };
    } else if (r && (r.error === 'RQBIT_CONNECT_REFUSED' || r.error === 'TORRSERVER_CONNECT_REFUSED')) {
      return { ok: false, error: STREAM_ERR.NOT_AVAILABLE };
    }
    if (rt.kernel && rt.kernel.state && rt.kernel.state.available === false) {
      return { ok: false, error: STREAM_ERR.NOT_AVAILABLE };
    }
    if (Date.now() >= deadline) return { ok: false, error: STREAM_ERR.STALLED };
    await streamSleep(pollMs);
  }
}

// 运行时惰性装配：kernel（B1 托管）+ store（B2 索引/LRU）+ 超时配置。
// 索引/缓存固定在 appData（video-config.mediaLibrary，默认 StellaMedia），不用 tmpdir。
let _streamRt = null;
// B3：用户设置落盘目录（initIpc 注入，优先于 electron app.getPath('userData')）
let _streamUserDataPath = '';

// 按默认内核选择内核构造器（六期 B2：torrserver→TorrServer sidecar；
// rqbit→原 rqbit 内核；qbt→仍构建 rqbit 句柄仅供 list/status 诊断，
// 任务级路由由 route 的 KERNEL_QBT 旁路拦下，不承接起播）。
function createRuntimeKernel(kernelMod, c) {
  const ml = (c && c.mediaLibrary) || {};
  const sk = (c && c.streamKernel) || {};
  const rootDir = ml.rootDir || path.join(process.cwd(), 'StellaMedia');
  const args = Object.assign({}, sk, {
    // 内核会话/落盘同样收敛到 appData（B1 的 tmpdir 仅为无配置兜底）
    dataDir: sk.dataDir || path.join(rootDir, 'stream-kernel'),
  });
  if (streamRoute.normalizeKernel(sk.defaultKernel) === 'torrserver'
      && typeof kernelMod.createTorrserverKernel === 'function') {
    return kernelMod.createTorrserverKernel(args);
  }
  return kernelMod.createStreamKernel(args);
}

function getStreamRuntime(cfg) {
  if (_streamRt) return _streamRt;
  const c = cfg || {};
  const ml = c.mediaLibrary || {};
  const sk = c.streamKernel || {};
  const rootDir = ml.rootDir || path.join(process.cwd(), 'StellaMedia');
  const cacheDir = ml.cacheDir || path.join(rootDir, 'cache');
  // B3：缓存上限取 streamKernel.maxCacheBytes（设置页可改），回退 mediaLibrary.maxCacheSize
  const maxCacheBytes = streamNum(sk.maxCacheBytes, streamNum(ml.maxCacheSize, 10737418240));
  // 延迟 require：本模块也会被裁剪过依赖的 vm 测试加载，未触达 stream 通道时不装配
  const { createStreamStore } = require('./stream-kernel/stream-store');
  const kernelMod = require('./stream-kernel');
  const store = createStreamStore({
    indexPath: path.join(rootDir, 'stream-index.json'),
    cacheDir,
    maxCacheBytes,
    logger: (...a) => _log('stream-store', ...a),
  });
  store.load();
  const kernel = createRuntimeKernel(kernelMod, c);
  const metadataTimeoutMs = streamNum(sk.metadataTimeoutMs, STREAM_METADATA_TIMEOUT_MS);
  _streamRt = {
    cfg: c,
    store,
    kernel,
    mode: streamRoute.normalizeMode(sk.mode),
    // B2：路由目标内核（torrserver/rqbit/qbt），缺省/非法由 route 归一到 torrserver
    defaultKernel: streamRoute.normalizeKernel(sk.defaultKernel),
    maxCacheBytes,
    metadataTimeoutMs,
    // C1：addMagnet 自身请求超时不低于「元数据等待预算」，且不低于 30s 下限，
    // 避免客户端默认超时先于桥接层预算触发（见 STREAM_ADD_METADATA_TIMEOUT_MS）。
    addMetadataTimeoutMs: Math.max(metadataTimeoutMs, STREAM_ADD_METADATA_TIMEOUT_MS),
    stallTimeoutMs: streamNum(sk.stallTimeoutMs, STREAM_STALL_TIMEOUT_MS),
    metadataPollMs: streamNum(sk.metadataPollMs, STREAM_METADATA_POLL_MS),
    stallPollMs: streamNum(sk.stallPollMs, STREAM_STALL_POLL_MS),
  };
  return _streamRt;
}

/**
 * B3：用户设置的持久化路径与写入。
 * - userDataPath 由 initIpc({userDataPath}) 注入（main.js 传 app.getPath('userData')）；
 *   未注入时回退 electron app.getPath('userData')；仍拿不到则只改内存不落盘。
 * - settings-store 缺失（裁剪依赖的 vm 测试）时降级为内存态，绝不抛错拖垮 IPC。
 */
function streamSettingsPath() {
  let dir = _streamUserDataPath;
  if (!dir) {
    try {
      const { app } = require('electron');
      dir = app && typeof app.getPath === 'function' ? app.getPath('userData') : '';
    } catch (_) { dir = ''; }
  }
  try {
    const store = require('./stream-kernel/settings-store');
    return store.resolveSettingsPath(dir);
  } catch (_) { return null; }
}

function applyStreamUserSettings(patch) {
  let store = null;
  try { store = require('./stream-kernel/settings-store'); } catch (_) { store = null; }
  if (!store || typeof store.writeOverrides !== 'function') {
    // 裁剪依赖的测试环境：仅改内存态，返回归一结果（无持久化能力）
    const normalized = {};
    if (typeof (patch || {}).mode === 'string') normalized.mode = (patch || {}).mode;
    videoConfig.applyStreamKernelOverrides(normalized);
    return normalized;
  }
  const file = streamSettingsPath();
  const normalized = store.writeOverrides(file, patch); // file 为 null 时抛 SETTINGS_IO
  videoConfig.applyStreamKernelOverrides(normalized);
  // 运行期即时生效：mode 影响路由；maxCacheBytes 立即并入 LRU 判定
  let mode = normalized.mode;
  try {
    const c = videoConfig.get();
    if (c && c.streamKernel && c.streamKernel.mode) mode = c.streamKernel.mode;
  } catch (_) { /* 未初始化时用归一值 */ }
  const rt = _streamRt;
  if (rt) {
    rt.mode = streamRoute.normalizeMode(mode);
    if (!rt.cfg) rt.cfg = {};
    if (!rt.cfg.streamKernel) rt.cfg.streamKernel = {};
    Object.assign(rt.cfg.streamKernel, normalized);
    // B2 review P2-1：内核选择即时生效——先同步 defaultKernel，再在变化时换内核句柄，
    // 避免「面板显示 TorrServer、实际仍建 rqbit」的半切换态。旧句柄仍在运行则先异步停
    // （stop 幂等），装配失败保留旧句柄（route 仍按新内核决策）。
    if (normalized.defaultKernel !== undefined) {
      const nextKernel = streamRoute.normalizeKernel(normalized.defaultKernel);
      if (nextKernel !== rt.defaultKernel) {
        const old = rt.kernel;
        if (old && old.state && old.state.running && typeof old.stop === 'function') {
          try { Promise.resolve(old.stop()).catch(() => {}); } catch (_) {}
        }
        try {
          const km = require('./stream-kernel');
          if (km && typeof km.createStreamKernel === 'function') {
            rt.kernel = createRuntimeKernel(km, rt.cfg);
          }
        } catch (_) { /* 装配失败保留旧句柄 */ }
      }
      rt.defaultKernel = nextKernel;
    }
    // B3 review P2-2：回写 rt.maxCacheBytes，保证 config-get 回显与设置页一致，
    // 否则保存后重新拉取会用旧上限覆盖输入框与 localStorage 镜像。
    if (normalized.maxCacheBytes !== undefined) {
      rt.maxCacheBytes = normalized.maxCacheBytes;
      if (rt.store && typeof rt.store.setMaxCacheBytes === 'function') {
        rt.store.setMaxCacheBytes(normalized.maxCacheBytes);
      }
    }
  }
  return normalized;
}

function readStreamUserSettings() {
  try {
    const store = require('./stream-kernel/settings-store');
    return store.readOverrides(streamSettingsPath());
  } catch (_) { return {}; }
}

// -----------------------------------------------------------------------
//  六期 B4：Torznab 服务装配（延迟 require，缺依赖时降级为不可用）
// -----------------------------------------------------------------------
let _torznabService = null;
let _torznabConfigPathOverride = null;

function getTorznabService() {
  if (_torznabService) return _torznabService;
  let svcMod = null;
  try { svcMod = require('./torznab/service'); } catch (_) { svcMod = null; }
  if (!svcMod || typeof svcMod.createTorznabService !== 'function') return null;
  try {
    // B4 评审返修：把 initIpc 注入的 userDataPath 透传给 service，配置落盘目录口径
    // 与流式设置一致；显式 configPath 覆盖（测试缝）优先。
    _torznabService = svcMod.createTorznabService({
      configPath: _torznabConfigPathOverride || undefined,
      userDataPath: _streamUserDataPath || undefined,
      logger: (...a) => _log('torznab', ...a),
    });
  } catch (_) { _torznabService = null; }
  return _torznabService;
}

/** 测试缝：注入假服务 / 落盘路径；避免装配真实网络与 electron。 */
function _setTorznabServiceForTest(svc) { _torznabService = svc || null; }
function _clearTorznabServiceForTest() { _torznabService = null; }
function _setTorznabConfigPathForTest(p) { _torznabConfigPathOverride = p || null; }

/** 测试缝：注入假运行时（结构 {store,kernel,metadataTimeoutMs,...}），避免装配真实内核。 */
function _setStreamRuntimeForTest(rt) { _streamRt = rt; }
function _clearStreamRuntimeForTest() { _streamRt = null; }

// -----------------------------------------------------------------------
//  Batch A3：质量探测桥接（仅展示用，不参与自动选源）
// -----------------------------------------------------------------------
// 通道：quality-probe（渲染层 SFV.probeClient 经 preload window.stellaflixVideo.quality.probe）。
// 职责边界与 stream-kernel 同构：本层只做「输入守卫 + 固定错误码归一」，探测编排/
// 缓存/TTL/限流/日志净化全部在 desktop/quality/probe-service.js。
//
// 错误口径：一律收敛为固定英文串（与 handle() 既有 {ok:false,error} 形状一致）；
// probe-service 返回的 message（可能含候选路径）只留主进程日志，绝不回传渲染层。
const QUALITY_PROBE_CHANNEL = 'stellaflix-video:quality-probe';
const QUALITY_PROBE_ERR = Object.freeze({
  INVALID_INPUT: 'PROBE_INVALID_INPUT',
  DISABLED: 'PROBE_DISABLED',
  NOT_FOUND: 'FFPROBE_NOT_FOUND',
  TIMEOUT: 'FFPROBE_TIMEOUT',
  JSON: 'FFPROBE_JSON',
  EXIT: 'FFPROBE_EXIT',
  ERROR: 'FFPROBE_ERROR',
  INTERNAL: 'QUALITY_PROBE_INTERNAL',
  UNKNOWN: 'QUALITY_PROBE_ERROR',
});
const QUALITY_PROBE_KNOWN = new Set(Object.keys(QUALITY_PROBE_ERR).map((k) => QUALITY_PROBE_ERR[k]));

/** 归一探测结果：成功透传 data；失败只回固定码（message 不外泄）。 */
function normalizeQualityProbeResult(r) {
  if (!r || typeof r !== 'object') return { ok: false, error: QUALITY_PROBE_ERR.INTERNAL };
  if (r.ok === true) return { ok: true, data: r.data };
  const code = (r.error && typeof r.error === 'object' && typeof r.error.code === 'string')
    ? r.error.code
    : (typeof r.error === 'string' ? r.error : '');
  return { ok: false, error: QUALITY_PROBE_KNOWN.has(code) ? code : QUALITY_PROBE_ERR.UNKNOWN };
}

function loadProbeService() {
  try { return require('./quality/probe-service'); } catch (e) { return null; }
}

function initIpc(options) {
  const opts = options || {};
  _isTrustedSender = typeof opts.isTrustedSender === 'function' ? opts.isTrustedSender : null;
  // B3：用户设置落盘目录（main.js 传 app.getPath('userData')）
  if (typeof opts.userDataPath === 'string' && opts.userDataPath) _streamUserDataPath = opts.userDataPath;

  const cfg = videoConfig.get();
  mpvCtrl.setConfig(cfg);
  download.setConfig(cfg);
  ffprobe.setConfig(cfg);
  // 存在性守卫：部分测试/工具以裁剪过的协议适配桩加载本模块，未带 setConfig 时跳过
  if (typeof protocolAdapters.setConfig === 'function') protocolAdapters.setConfig(cfg);
  // Batch A3：质量探测服务接线。probe-service 需要完整 cfg——内部自取 cfg.quality.probe
  // （enabled/timeoutMs/cacheEnabled/ffprobePath）与 cfg.mediaLibrary.rootDir（缓存落盘位置），
  // 故此处传整份配置而非仅 quality.probe 子节。
  const probeService = loadProbeService();
  if (probeService && typeof probeService.setConfig === 'function') {
    probeService.setConfig(cfg);
    if (typeof probeService.setLogger === 'function') {
      probeService.setLogger((level, msg) => _log('quality-probe', level, msg));
    }
  }
  if (cfg.mpv && cfg.mpv.enableLogging) _log = (...a) => console.log('[video-ipc]', ...a);

  // Batch 6：协议适配器门禁——video-config.protocols.*.enabled 真正生效。
  // 未配置 protocols（旧配置或测试桩）时按默认放行，保持既有行为。
  const protocolEnabled = (name) => {
    const p = cfg && cfg.protocols;
    return !p || p[name] !== false;
  };

  // ---- 播放器 ----
  handle('stellaflix-video:mpv-create', async (opts2) => {
    try { const r = await mpvCtrl.createPlayer(opts2); return { ok: true, data: r }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
  handle('stellaflix-video:mpv-destroy', async (id) => {
    try { const r = await mpvCtrl.destroyPlayer(id); return { ok: true, data: r }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
  handle('stellaflix-video:mpv-command', async ({ id, cmd }) => {
    const denied = checkCommand(cmd);
    if (denied) return denied;
    try { const r = await mpvCtrl.command(id, cmd); return { ok: true, data: r }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
  handle('stellaflix-video:mpv-get-property', async ({ id, name }) => {
    const denied = checkProperty(name);
    if (denied) return denied;
    try { const r = await mpvCtrl.getProperty(id, name); return { ok: true, data: r }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
  handle('stellaflix-video:mpv-set-property', async ({ id, name, value }) => {
    const denied = checkProperty(name, value);
    if (denied) return denied;
    try { const r = await mpvCtrl.setProperty(id, name, value); return { ok: true, data: r }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
  handle('stellaflix-video:mpv-seek', async ({ id, sec }) => {
    try { const r = await mpvCtrl.seek(id, sec); return { ok: true, data: r }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
  handle('stellaflix-video:mpv-stop-clean', async (id) => {
    try { const r = await mpvCtrl.stopAndClean(id); return { ok: true, data: r }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
  handle('stellaflix-video:mpv-list', async () => {
    return { ok: true, data: mpvCtrl.listPlayers() };
  });
  handle('stellaflix-video:mpv-overlay-create', async (opts2) => {
    try {
      const o = Object.assign({}, opts2 || {});
      // B2 凭据收紧：渲染层只传 streamTaskId/streamBtih + 无凭据 URL；
      // Authorization 头在此（主进程内）解析并注入 mpv extraArgs，绝不回传渲染层。
      if (o.streamTaskId !== undefined || o.streamBtih !== undefined) {
        const rt = getStreamRuntime(cfg);
        await rt.kernel.start();
        const client = rt.kernel.client;
        if (!client || typeof client.authHeader !== 'function') {
          return { ok: false, error: STREAM_ERR.NOT_AVAILABLE };
        }
        let taskId = o.streamTaskId;
        if (!taskId && o.streamBtih !== undefined) {
          const norm = typeof o.streamBtih === 'string' ? streamBtih.normalizeBtih(o.streamBtih) : '';
          const entry = norm ? rt.store.get(norm) : null;
          taskId = entry && entry.taskId;
        }
        // 校验任务存在，避免给任意 URL 注入认证头
        if (!taskId || !(await streamTaskExists(client, taskId))) {
          return { ok: false, error: STREAM_ERR.TASK_NOT_FOUND };
        }
        const header = client.authHeader(); // 仅驻留内存/argv，禁止日志
        const extra = Array.isArray(o.extraArgs) ? o.extraArgs.slice() : [];
        extra.push('--http-header-fields=Authorization: ' + header);
        o.extraArgs = extra;
      }
      delete o.streamTaskId;
      delete o.streamBtih;
      const r = await mpvCtrl.createOverlay(o); return r;
    } catch (err) { return { ok: false, error: normalizeStreamError(err) }; }
  });
  handle('stellaflix-video:mpv-overlay-destroy', async (playerId) => {
    try { const r = await mpvCtrl.destroyOverlay(playerId); return { ok: true, data: r }; }
    catch (err) { return { ok: false, error: normalizeStreamError(err) }; }
  });
  // D1：overlay 窗口 bounds 跟随渲染层视频容器 rect（CSS px，主进程做 zoom/偏移换算）
  handle('stellaflix-video:mpv-overlay-set-bounds', async ({ id, rect }) => {
    try { return { ok: true, data: mpvCtrl.setOverlayRect(id, rect) }; }
    catch (err) { return { ok: false, error: normalizeStreamError(err) }; }
  });
  // 事件派发：主进程 mpv event → 推送到渲染进程
  mpvCtrl.setEventBroadcast((playerId, event, payload) => {
    let BrowserWindow;
    try { BrowserWindow = require('electron').BrowserWindow; } catch (e) { return; }
    const ch = 'stellaflix-video:mpv-event:' + playerId + ':' + event;
    BrowserWindow.getAllWindows().forEach(w => {
      try { w.webContents.send(ch, payload); } catch (e) {}
    });
  });

  // ---- 协议（Batch 6：先过 enabled 门禁，禁用即拒绝且不触达适配器）----
  handle('stellaflix-video:protocol-resolve-emby', async ({ url, creds }) => {
    if (!protocolEnabled('emby')) return { ok: false, error: 'PROTOCOL_DISABLED' };
    try { const r = await protocolAdapters.emby.resolve(url, creds); return { ok: true, data: r }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
  handle('stellaflix-video:protocol-resolve-alist', async ({ url, token }) => {
    if (!protocolEnabled('alist')) return { ok: false, error: 'PROTOCOL_DISABLED' };
    try { const r = await protocolAdapters.alist.resolve(url, token); return { ok: true, data: r }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
  handle('stellaflix-video:protocol-resolve-aliyun', async ({ fileId, driveId, refreshToken }) => {
    if (!protocolEnabled('aliyun')) return { ok: false, error: 'PROTOCOL_DISABLED' };
    try { const r = await protocolAdapters.aliyun.resolve(fileId, driveId, refreshToken); return { ok: true, data: r }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
  handle('stellaflix-video:protocol-resolve-webdav', async ({ url, creds }) => {
    if (!protocolEnabled('webdav')) return { ok: false, error: 'PROTOCOL_DISABLED' };
    try { const r = await protocolAdapters.webdav.resolve(url, creds); return { ok: true, data: r }; }
    catch (err) { return { ok: false, error: err.message }; }
  });

  // ---- 下载 ----
  handle('stellaflix-video:qbt-add', async (opts2) => {
    try {
      await download.start();
      const r = await download.addTorrent(opts2);
      return { ok: true, data: r };
    } catch (err) { return { ok: false, error: err.message }; }
  });
  handle('stellaflix-video:qbt-list', async (filter) => {
    try { const r = await download.listTorrents(filter); return { ok: true, data: r }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
  handle('stellaflix-video:qbt-files', async (hash) => {
    try { const r = await download.getTorrentFiles(hash); return { ok: true, data: r }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
  handle('stellaflix-video:qbt-delete', async ({ hash, deleteFiles }) => {
    try { const r = await download.deleteTorrent(hash, deleteFiles); return { ok: true, data: r }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
  handle('stellaflix-video:qbt-progress', async (hash) => {
    try { const r = await download.getProgress(hash); return { ok: true, data: r }; }
    catch (err) { return { ok: false, error: err.message }; }
  });

  // ---- stream-kernel（B2 最小可播闭环；qBt 既有链路不受影响）----
  handle(STREAM_CHANNELS.add, async ({ magnet, name, fileIndex } = {}) => {
    try {
      const rt = getStreamRuntime(cfg);
      // B3 灰度路由：mode=off 一律 qBt（行为与旧链路等价）；v2/hybrid 亦直接 qBt。
      // gray 的多文件判定需 metadata，放到下方拿到 files 后复判。
      const preRoute = streamRoute.resolveStreamRoute({
        magnet, mode: rt.mode, defaultKernel: rt.defaultKernel,
      });
      if (preRoute.decision === 'qbt') {
        return {
          ok: false,
          error: preRoute.reason === streamRoute.REASON.V2_UNSUPPORTED
            ? STREAM_ERR.UNSUPPORTED_V2 : STREAM_ERR.DISABLED,
        };
      }
      // 显式 scheme 白名单：只接受 magnet: 与 http(s):// 源（rqbit addMagnet 支持），
      // 拒绝本地路径 / ftp / 其它协议，杜绝把本地文件当磁力提交。
      if (typeof magnet !== 'string' || !STREAM_SOURCE_RE.test(magnet.trim())) {
        return { ok: false, error: STREAM_ERR.INVALID_MAGNET };
      }
      // v2/hybrid 是否可走内核由 route 按 defaultKernel 判定（B2 实测：torrserver 放行
      // hybrid、纯 v2 不支持；rqbit 均不支持）。route 已给出 qbt 时在上方直接返回，
      // 本层不再重复一刀切——否则会绕过 route 的 hybrid 放行结论。
      const btih = streamBtih.normalizeBtih(magnet);
      if (!btih) return { ok: false, error: STREAM_ERR.INVALID_MAGNET };
      const existing = rt.store.get(btih);
      if (existing && existing.taskId) {
        // R2-1 真机：应用重启后 rqbit 进程已退出，索引里残留的 taskId 会让任务行永远
        // 拿不到 stats（进度 0/不可播），且永远不会被重新拉起。命中缓存前先把内核拉起来，
        // 并校验该任务在内核里仍然存在；已失效则销账（保留文件）后落入下方重加流程。
        await rt.kernel.start();
        const liveClient = rt.kernel.client;
        if (!liveClient) return { ok: false, error: STREAM_ERR.NOT_AVAILABLE };
        if (await streamTaskExists(liveClient, String(existing.taskId))) {
          rt.store.touch(btih);
          rt.store.setLocked(btih, true); // 在用锁：起播/下载中不被 LRU 淘汰
          const pos = Number.isInteger(fileIndex) && fileIndex >= 0 ? fileIndex : (existing.selected[0] || 0);
          prewarmStream(liveClient, existing.taskId,
            kernelFileIndexOf(liveClient, existing, pos), 'cache');
          return { ok: true, data: { btih, taskId: existing.taskId, name: existing.name, cached: true, fileIndex: pos } };
        }
        _log('stream cache stale btih=' + btih + ' taskId=' + existing.taskId);
        rt.store.remove(btih, { deleteFiles: false });
      }
      await rt.kernel.start();
      const client = rt.kernel.client;
      if (!client) return { ok: false, error: STREAM_ERR.NOT_AVAILABLE };
      const provider = kernelProvider(client);
      // B3：provider 分派加任务。rqbit 传 output_folder（store 目录）+ 元数据预算；
      // TorrServer 由引擎自管缓存/落盘（设计 §4.2），add 立即返回 hash，不传输出目录。
      // C1：add/元数据阶段预算显式下发（≥30s 下限，配置可上浮；测试注入的 rt 可只给 metadataTimeoutMs）
      const addBudgetMs = resolveMetadataBudgetMs(rt);
      let added;
      if (provider === 'torrserver') {
        added = await client.addMagnet(String(magnet));
      } else {
        added = await client.addMagnet(String(magnet), {
          outputFolder: rt.store.storePath(btih),
          timeoutMs: addBudgetMs,
        });
      }
      if (!added || !added.ok) return { ok: false, error: normalizeStreamError(added && added.error) };
      const taskId = String(added.data);
      const meta = await waitForStreamMetadata(client, taskId, rt);
      if (!meta.ok) {
        // 认领失败即 forget（保留本地数据），避免内核残留孤儿任务。
        // B3 评审返修：remove 失败/对账仍命中 → 不可回落错误码，提示用户，
        // 避免渲染层回落 qBt 后与残留内核任务形成双下载。
        const forgotten = await forgetStreamTask(client, taskId);
        if (!forgotten.ok) return { ok: false, error: STREAM_ERR.CLEANUP_FAILED };
        return { ok: false, error: meta.error };
      }
      // B3 gray 复判：多文件种子不属于「流式友好」范畴，forget 后交回 qBt
      // （其 filePrio 批量能力更完整）；on 模式不受限，由内核选择性下载兜住。
      const postRoute = streamRoute.resolveStreamRoute({
        magnet, fileCount: Array.isArray(meta.files) ? meta.files.length : 0,
        mode: rt.mode, defaultKernel: rt.defaultKernel,
      });
      if (postRoute.decision === 'qbt') {
        // B3 评审返修：gray 多文件 forget 同样收口——清理失败即报不可回落码，
        // 不静默交回 qBt（否则内核残留 + qBt 重下 = 双份）。
        const forgotten = await forgetStreamTask(client, taskId);
        if (!forgotten.ok) return { ok: false, error: STREAM_ERR.CLEANUP_FAILED };
        return { ok: false, error: STREAM_ERR.NOT_FRIENDLY };
      }
      const chosen = pickStreamFileIndex(meta.files, fileIndex);
      const entry = rt.store.put({
        btih,
        magnet: String(magnet),
        name: meta.name || (typeof name === 'string' ? name : ''),
        taskId,
        selected: [chosen],
        // B3：文件索引快照（内核下标 + 名称/体积），供多文件选集与 TorrServer 下标换算
        files: kernelFileSnapshot(meta.files, provider),
        sizeBytes: streamTotalBytes(meta.files),
        addedAt: Date.now(),
        lastPlayedAt: 0,
        complete: false,
      });
      rt.store.setLocked(btih, true); // 新任务下载/待播期间上锁
      // 多文件种子仅下载目标文件（内核支持时；失败不致命，全量下载仍可播）。
      // TorrServer 无选择性下载 API（B1 源码核实），跳过——按 index 取流不受影响。
      if (meta.files.length > 1 && typeof client.updateOnlyFiles === 'function') {
        const sel = await client.updateOnlyFiles(taskId, [chosen]);
        if (!sel || !sel.ok) _log('stream select failed btih=' + btih);
      }
      // R2-2/B3：后台暖首片，不阻塞返回。放在 updateOnlyFiles 之后，避免分片跨文件边界时
      // 白拉其他文件的共享分片、或 file selection 变更打断进行中的预热流。
      // 预热下标为内核语义：rqbit=数组位置，TorrServer=file_stats[].id（1 起）。
      prewarmStream(client, taskId, kernelFileIndexOf(client, entry, chosen), 'add');
      return {
        ok: true,
        data: { btih, taskId, name: entry.name, cached: false, fileIndex: chosen, fileCount: meta.files.length },
      };
    } catch (err) {
      return { ok: false, error: normalizeStreamError(err) };
    }
  });

  handle(STREAM_CHANNELS.list, async () => {
    try {
      const rt = getStreamRuntime(cfg);
      let live = [];
      if (rt.kernel.state.running && rt.kernel.client) {
        const r = await rt.kernel.client.list();
        if (r && r.ok && Array.isArray(r.data)) live = r.data;
      }
      const client = (rt.kernel.state.running && rt.kernel.client) || null;
      // B3：rqbit 行主键为 id，TorrServer 归一后 id=hash；两态兼容
      const byTask = new Map(live.map((t) => [String(t && (t.id !== undefined ? t.id : t.hash)), t]));
      const seen = new Set();
      const rows = [];
      for (const e of rt.store.list()) {
        seen.add(e.taskId);
        const t = e.taskId ? byTask.get(e.taskId) : null;
        // B3 展示修正：拉实时 stats 填 progress/peers/速率/ETA（旧实现这些恒为 0，
        // 仅 complete 二元态），并在 finished 时把 complete 落进索引（原来无写入方）。
        // 已知开销（B3 review 登记）：每轮 list 对每个在库任务串行 await stats，
        // 任务量增大时 IPC 往返线性增加；后续如需可改内核批量快照或降频。
        let st = null;
        if (client && e.taskId && typeof client.stats === 'function') {
          const sr = await client.stats(e.taskId);
          if (sr && sr.ok && sr.data) st = sr.data;
        }
        const total = st && Number(st.totalBytes) > 0 ? Number(st.totalBytes) : 0;
        const done = st ? Number(st.progressBytes) || 0 : 0;
        let progress = e.complete ? 1 : 0;
        if (st) {
          if (st.finished) progress = 1;
          else if (total > 0) progress = Math.max(0, Math.min(1, done / total));
          else if (done > 0) progress = 0.01;
        }
        if (st && st.finished && !e.complete) {
          try {
            rt.store.put(Object.assign({}, e, {
              complete: true,
              sizeBytes: total > 0 ? total : (e.sizeBytes || 0),
            }));
          } catch (_) { /* 对账写失败不阻塞列表 */ }
        }
        const dlMbps = st ? Number(st.dlRateMbps) || 0 : 0;
        // B3/D12：健康度只转发内核确实提供的字段——seeders 取各自归一后的
        // liveSeeders（rqbit=stats/v1 live.snapshot.peer_stats.live_seeders；
        // TorrServer=connected_seeders）。leechers 两侧都没有，渲染层显示 --。
        const seeders = st && st.peers && typeof st.peers.liveSeeders === 'number'
          ? st.peers.liveSeeders
          : null;
        const peersLive = st && st.peers && typeof st.peers.live === 'number'
          ? st.peers.live
          : (st && typeof st.totalPeers === 'number' ? st.totalPeers : 0);
        rows.push({
          btih: e.btih,
          taskId: e.taskId,
          name: e.name || (t && t.name) || '',
          state: (st && st.state) ? st.state : (t ? 'streaming' : 'cached'),
          progress,
          sizeBytes: (e.sizeBytes || 0) || total,
          peers: peersLive,
          seeders,
          dlRate: dlMbps,
          ulRate: st ? Number(st.ulRateMbps) || 0 : 0,
          eta: (st && total > 0 && dlMbps > 0) ? Math.max(0, Math.round((total - done) / (dlMbps * 1e6))) : 0,
          selected: e.selected.slice(),
          lastPlayedAt: e.lastPlayedAt,
          // B3：多文件索引快照（内核下标 + 名称/体积），渲染层据此列出可选集
          files: Array.isArray(e.files) ? e.files : (Array.isArray(t && t.files) ? t.files : []),
        });
      }
      // 内核有而索引没有的任务也列出（索引重建对账前兜底，不静默丢任务）
      for (const t of live) {
        const key = String(t && (t.id !== undefined ? t.id : t.hash));
        if (seen.has(key)) continue;
        rows.push({
          btih: String((t && (t.infoHash || t.hash)) || '').toLowerCase(),
          taskId: key,
          name: (t && t.name) || '',
          state: (t && t.state) ? t.state : 'streaming',
          progress: 0, sizeBytes: 0,
          peers: 0, dlRate: 0, ulRate: 0, eta: 0,
          selected: [], lastPlayedAt: 0,
          files: Array.isArray(t && t.files) ? t.files : [],
        });
      }
      return { ok: true, data: rows };
    } catch (err) {
      return { ok: false, error: normalizeStreamError(err) };
    }
  });

  handle(STREAM_CHANNELS.delete, async ({ btih, deleteFiles } = {}) => {
    try {
      const rt = getStreamRuntime(cfg);
      const normalized = streamBtih.normalizeBtih(btih);
      if (!normalized) return { ok: false, error: STREAM_ERR.INVALID_MAGNET };
      const entry = rt.store.get(normalized);
      let taskId = entry && entry.taskId;
      let client = null;
      // 索引缺失但内核已有：先拉起内核再按 infoHash 对账；启动失败则退化为清索引幂等成功
      try {
        await rt.kernel.start();
        if (rt.kernel.state.running) client = rt.kernel.client;
      } catch (_) { /* 内核不可用：下方清索引容错 */ }
      if (client && !taskId) {
        const lr = await client.list();
        const hit = (lr && lr.ok && Array.isArray(lr.data))
          ? lr.data.find((t) => String(t.infoHash || '').toLowerCase() === normalized)
          : null;
        if (hit) taskId = String(hit.id);
      }
      let kernelRemoved = false;
      let recovered = false;
      if (taskId && client) {
        if (await streamTaskExists(client, taskId)) {
          const rr = await client.remove(taskId, { deleteFiles: !!deleteFiles });
          if (!rr || !rr.ok) return { ok: false, error: normalizeStreamError(rr && rr.error) };
          kernelRemoved = true;
        } else {
          recovered = true; // 索引有、内核无：陈旧 taskId，清索引即可
        }
      } else if (taskId) {
        recovered = true; // 内核不可用：清索引幂等成功（任务未在运行，避免 UI 删不掉）
      }
      rt.store.remove(normalized, { deleteFiles: !!deleteFiles });
      return { ok: true, data: { btih: normalized, deleted: true, kernelRemoved, recovered } };
    } catch (err) {
      return { ok: false, error: normalizeStreamError(err) };
    }
  });

  handle(STREAM_CHANNELS.url, async ({ btih, fileIndex, fromlast } = {}) => {
    try {
      const rt = getStreamRuntime(cfg);
      const normalized = streamBtih.normalizeBtih(btih);
      if (!normalized) return { ok: false, error: STREAM_ERR.TASK_NOT_FOUND };
      let entry = rt.store.get(normalized);
      if (!entry || !entry.taskId) {
        await rt.kernel.start();
        const c0 = rt.kernel.client;
        if (!c0) return { ok: false, error: STREAM_ERR.NOT_AVAILABLE };
        const lr = await c0.list();
        const hit = (lr && lr.ok && Array.isArray(lr.data))
          ? lr.data.find((t) => String(t.infoHash || '').toLowerCase() === normalized)
          : null;
        if (!hit) return { ok: false, error: STREAM_ERR.TASK_NOT_FOUND };
        entry = rt.store.put({
          btih: normalized, name: hit.name || '', taskId: String(hit.id),
          selected: [Number.isInteger(fileIndex) && fileIndex >= 0 ? fileIndex : 0],
          sizeBytes: 0, addedAt: Date.now(), lastPlayedAt: 0, complete: false,
        });
      }
      if (!rt.kernel.state.running) await rt.kernel.start();
      const client = rt.kernel.client;
      if (!client) return { ok: false, error: STREAM_ERR.NOT_AVAILABLE };
      // 陈旧 taskId 快速失败：别让已消失的任务走完 90s stall 等待
      if (!(await streamTaskExists(client, entry.taskId))) {
        rt.store.remove(normalized, { deleteFiles: false });
        return { ok: false, error: STREAM_ERR.TASK_NOT_FOUND };
      }
      const pos = await resolveStreamFileIndex(client, entry, fileIndex);
      // 起播停滞保护：等首个可读前缀到位；超时 → STALLED（不把「URL 存在」误当「可播」）
      const ready = await waitForStreamPlayablePrefix(client, entry.taskId, rt);
      if (!ready.ok) return { ok: false, error: ready.error };
      rt.store.touch(normalized);
      rt.store.setLocked(normalized, true); // 在用锁：播放期间不被 LRU 淘汰
      // B3：流 URL 的 index 为内核语义——rqbit=数组位置，TorrServer=file_stats[].id（1 起）
      const kernelIdx = kernelFileIndexOf(client, entry, pos);
      // 渲染层只拿无凭据 URL；Authorization 由主进程在 overlay-create 时按 taskId 注入
      return {
        ok: true,
        data: {
          btih: normalized,
          taskId: entry.taskId,
          fileIndex: pos,
          // 六期 B5：续播口径——fromlast 透传给内核（TorrServer `/stream?...&fromlast`；
          // rqbit 客户端忽略该可选参数，行为不变）。
          url: typeof client.redactedStreamUrl === 'function'
            ? client.redactedStreamUrl(entry.taskId, kernelIdx, { fromlast: !!fromlast })
            : client.streamUrl(entry.taskId, kernelIdx),
        },
      };
    } catch (err) {
      return { ok: false, error: normalizeStreamError(err) };
    }
  });

  // ---- B3：灰度路由判定 / 设置读写 / 内核状态（诊断面板数据源）----
  // route：渲染层提交前判定走流式还是 qBt（submitParams 的分叉点）。
  handle(STREAM_CHANNELS.route, async ({ magnet } = {}) => {
    try {
      const rt = getStreamRuntime(cfg);
      if (typeof magnet !== 'string' || !streamBtih.normalizeBtih(magnet)) {
        return { ok: false, error: STREAM_ERR.INVALID_MAGNET };
      }
      const r = streamRoute.resolveStreamRoute({
        magnet, mode: rt.mode, defaultKernel: rt.defaultKernel,
      });
      // 追加 defaultKernel/kernel 字段（渲染层只判 decision，兼容性不受影响）
      return {
        ok: true,
        data: {
          mode: r.mode, defaultKernel: r.defaultKernel, kernel: r.kernel,
          decision: r.decision, reason: r.reason,
        },
      };
    } catch (err) {
      return { ok: false, error: normalizeStreamError(err) };
    }
  });

  // config-get：设置页回显当前生效值 + 用户覆盖层（不含任何凭据）。
  handle(STREAM_CHANNELS.configGet, async () => {
    try {
      const rt = getStreamRuntime(cfg);
      let sk = {};
      try { sk = (videoConfig.get() && videoConfig.get().streamKernel) || {}; } catch (_) {}
      return {
        ok: true,
        data: {
          mode: rt.mode,
          // B2：默认内核缺省 torrserver（设置页与路由共用同一归一口径）
          defaultKernel: sk.defaultKernel || 'torrserver',
          executable: sk.executable || '',
          dataDir: sk.dataDir || '',
          maxCacheBytes: rt.maxCacheBytes,
          metadataTimeoutMs: rt.metadataTimeoutMs,
          stallTimeoutMs: rt.stallTimeoutMs,
          // B2：TorrServer 运行期设置回显（端口 0=随机、缓存字节、上传开关、监听地址）
          port: Number.isInteger(sk.port) ? sk.port : 0,
          cacheSizeBytes: Number.isFinite(Number(sk.cacheSizeBytes)) ? Number(sk.cacheSizeBytes) : 64 * 1024 * 1024,
          disableUpload: sk.disableUpload !== false,
          listenIp: sk.listenIp || '127.0.0.1',
          overrides: readStreamUserSettings(),
        },
      };
    } catch (err) {
      return { ok: false, error: normalizeStreamError(err) };
    }
  });

  // config-set：白名单字段落盘 + 内存即时生效；非法字段由 store 归一丢弃。
  handle(STREAM_CHANNELS.configSet, async (patch) => {
    try {
      if (!patch || typeof patch !== 'object') return { ok: false, error: STREAM_ERR.SETTINGS_FAILED };
      let normalized;
      try {
        normalized = applyStreamUserSettings(patch);
      } catch (e) {
        return { ok: false, error: STREAM_ERR.SETTINGS_FAILED };
      }
      let mode = normalized.mode;
      try {
        const c = videoConfig.get();
        if (c && c.streamKernel && c.streamKernel.mode) mode = c.streamKernel.mode;
      } catch (_) {}
      return { ok: true, data: { overrides: normalized, mode: streamRoute.normalizeMode(mode) } };
    } catch (err) {
      return { ok: false, error: normalizeStreamError(err) };
    }
  });

  // status：内核运行态 + 缓存统计（设置页「诊断」区与失败回落提示共用）。
  handle(STREAM_CHANNELS.status, async () => {
    try {
      const rt = getStreamRuntime(cfg);
      const k = (rt.kernel && rt.kernel.state) || {};
      return {
        ok: true,
        data: {
          mode: rt.mode,
          running: !!k.running,
          ready: !!k.ready,
          available: k.available !== false,
          lastError: k.lastError || null,
          store: (rt.store && typeof rt.store.stats === 'function') ? rt.store.stats() : null,
        },
      };
    } catch (err) {
      return { ok: false, error: normalizeStreamError(err) };
    }
  });

  // ---- 六期 B4：Torznab 发现层（配置读写 + 搜索聚合）----
  handle(TORZNAB_CHANNELS.configGet, async () => {
    try {
      const svc = getTorznabService();
      if (!svc) return { ok: false, error: TORZNAB_ERR.INTERNAL };
      return { ok: true, data: svc.getConfig() };
    } catch (err) {
      return { ok: false, error: normalizeTorznabError(err) };
    }
  });

  handle(TORZNAB_CHANNELS.configSet, async (patch) => {
    try {
      const svc = getTorznabService();
      if (!svc) return { ok: false, error: TORZNAB_ERR.INTERNAL };
      if (!patch || typeof patch !== 'object' || !Array.isArray(patch.indexers)) {
        return { ok: false, error: TORZNAB_ERR.INVALID_CONFIG };
      }
      return { ok: true, data: svc.setConfig(patch) };
    } catch (err) {
      return { ok: false, error: normalizeTorznabError(err) };
    }
  });

  handle(TORZNAB_CHANNELS.search, async ({ query } = {}) => {
    try {
      const svc = getTorznabService();
      if (!svc) return { ok: false, error: TORZNAB_ERR.INTERNAL };
      if (typeof query !== 'string') return { ok: false, error: TORZNAB_ERR.SEARCH_FAILED };
      const r = await svc.search({ query });
      if (!r || !r.ok) {
        const code = r && typeof r.error === 'string' ? r.error : '';
        return { ok: false, error: code || TORZNAB_ERR.SEARCH_FAILED };
      }
      return { ok: true, data: r.data };
    } catch (err) {
      return { ok: false, error: normalizeTorznabError(err) };
    }
  });

  // ---- ffmpeg ----
  handle('stellaflix-video:ffprobe-probe', async ({ input }) => {
    try { const r = await ffprobe.probe(input); return { ok: true, data: r }; }
    catch (err) { return { ok: false, error: err.message }; }
  });

  // ---- 质量探测（Batch A3：仅展示用）----
  // 输入只接受字符串；空串 / '-' 开头由 probe-service 再判一次（双保险，防选项注入）。
  handle(QUALITY_PROBE_CHANNEL, async ({ input } = {}) => {
    if (typeof input !== 'string') return { ok: false, error: QUALITY_PROBE_ERR.INVALID_INPUT };
    const svc = loadProbeService();
    if (!svc || typeof svc.probe !== 'function') return { ok: false, error: QUALITY_PROBE_ERR.INTERNAL };
    try {
      return normalizeQualityProbeResult(await svc.probe(input));
    } catch (err) {
      _log('quality-probe handler error: ' + String((err && err.message) || err));
      return { ok: false, error: QUALITY_PROBE_ERR.INTERNAL };
    }
    });

  _log('video IPC handlers registered');
}

module.exports = {
  initIpc,
  MPV_COMMAND_ALLOWLIST,
  MPV_PROPERTY_ALLOWLIST,
  // B2/B3 stream-kernel 桥接（通道/错误码/超时供 preload 与单测对齐）
  STREAM_CHANNELS,
  STREAM_ERR,
  // B4 Torznab 发现层（通道/错误码/归一供 preload 与单测对齐）
  TORZNAB_CHANNELS,
  TORZNAB_ERR,
  normalizeTorznabError,
  STREAM_METADATA_TIMEOUT_MS,
  STREAM_STALL_TIMEOUT_MS,
  STREAM_ADD_METADATA_TIMEOUT_MS,
  normalizeStreamError,
  _setStreamRuntimeForTest,
  _clearStreamRuntimeForTest,
  _setTimeSourceForTest(fn) {
    _clockFn = (typeof fn === 'function') ? fn : () => Date.now();
  },
  // B3 设置持久化测试缝
  _setStreamUserDataPathForTest(p) { _streamUserDataPath = p; },
  _getStreamRtForTest() { return _streamRt; },
  // B4 Torznab 服务装配测试缝（注入假服务 / 落盘路径）
  _setTorznabServiceForTest,
  _clearTorznabServiceForTest,
  _setTorznabConfigPathForTest,
  // A3 质量探测桥接（通道/错误码供 preload 与渲染层客户端对齐）
  QUALITY_PROBE_CHANNEL,
  QUALITY_PROBE_ERR,
  normalizeQualityProbeResult,
};
