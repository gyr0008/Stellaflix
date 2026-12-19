'use strict';

/**
 * Stellaflare 影视态 — 流式内核路由纯函数 (stream-kernel/route.js)
 * ----------------------------------------------------------------------------
 * 「视频功能深度改革」方向 B · Batch B3 新增；六期 B2（TorrServer 引擎切换）扩展。
 *
 * 职责：给定 magnet 与配置，判定该任务走哪个流式内核（或 qBt）：
 *   - defaultKernel='qbt' → 一律 qBt（用户显式选择不走流式内核）；
 *   - mode=off           → 一律 qBt（用户显式关闭时的行为）；
 *   - v2/hybrid          → 默认内核 torrserver 的实测结论（B2，见 V2_SUPPORT）：
 *                          hybrid（btih+btmh）通过 add→metadata→Range 三关，放行；
 *                          纯 v2（仅 urn:btmh）add 即 400「bad xt parameter prefix」，
 *                          回落 qBt；rqbit 对 v2/hybrid 均不支持，回落 qBt；
 *   - mode=gray          → 仅「流式友好」任务走内核：非多文件；多文件交给 qBt
 *                          （其 filePrio 批量能力更完整）。fileCount 未知时（提交阶段）
 *                          先放行，拿到 metadata 后由 ipc-video 的 add 复判
 *                          （见 GRAY_MULTI_FILE 分支）；
 *   - mode=on            → 默认走内核，失败由上层回落 qBt（调用方职责，本函数不判）。
 *
 * P1（D1）：缺省/未传 mode 按 on 处理（BT 优先）；显式非法值保守回退 off。
 * 六期 B2：缺省/非法 defaultKernel 一律归一到 'torrserver'（本期新默认内核），
 * 避免脏配置静默沿用旧 rqbit 或误开未知内核。
 *
 * 输出中的 kernel 字段为本次判定的目标内核（decision='kernel' 时恒为 defaultKernel；
 * decision='qbt' 且 defaultKernel='qbt' 时为 'qbt'，其余为 null）。失败回落顺序
 * torrserver→(qbt) 由调用方实现，本纯函数不判网络可用性。
 *
 * 纯函数、零依赖（仅复用 btih），可被 node:test + vm 沙盒直接加载。
 */

const { magnetKind } = require('./btih');

const DECISION = Object.freeze({ KERNEL: 'kernel', QBT: 'qbt' });
const REASON = Object.freeze({
  OK: 'OK',
  MODE_OFF: 'MODE_OFF',
  V2_UNSUPPORTED: 'V2_UNSUPPORTED',
  GRAY_MULTI_FILE: 'GRAY_MULTI_FILE',
  KERNEL_QBT: 'KERNEL_QBT',
});
const KERNELS = Object.freeze(['torrserver', 'rqbit', 'qbt']);
const DEFAULT_KERNEL = 'torrserver';

/**
 * B2 实测结论（证据 _scratch/b2-v2/v2-record.json，官方 MatriX.152）：
 *   - hybrid（btih+btmh，anacrolix testdata）：add 200 / metadata 17 文件 /
 *     Range 显式 206 + suffix 206 → 放行 torrserver；
 *   - 纯 v2（仅 btmh）：add 400「error parsing infohash ... bad xt parameter prefix」
 *     → 不支持，保持 qBt 兜底。
 * 因此仅 torrserver 放行 hybrid；纯 v2 与 rqbit 一律 V2_UNSUPPORTED。
 */
const V2_SUPPORT = Object.freeze({ torrserver: 'hybrid', rqbit: 'none' });

/**
 * 归一 mode：on/gray 原样；缺省（undefined/null/''）按 P1/D1 新默认 on；
 * 其余显式非法值保守回退 off（脏配置不静默启用内核）。
 */
function normalizeMode(mode) {
  if (mode === 'gray' || mode === 'on') return mode;
  if (mode === undefined || mode === null || mode === '') return 'on';
  return 'off';
}

/** 归一内核标识：白名单外（含缺省/非法）一律回退本期默认 torrserver。 */
function normalizeKernel(kernel) {
  return KERNELS.indexOf(kernel) >= 0 ? kernel : DEFAULT_KERNEL;
}

/**
 * @param {{magnet?:string, fileCount?:number, mode?:string, defaultKernel?:string}} input
 * @returns {{mode:string, defaultKernel:string, kernel:string|null,
 *           decision:'kernel'|'qbt', reason:string}}
 */
function resolveStreamRoute(input) {
  const o = input || {};
  const mode = normalizeMode(o.mode);
  const defaultKernel = normalizeKernel(o.defaultKernel);
  if (mode === 'off') {
    return { mode, defaultKernel, kernel: null, decision: DECISION.QBT, reason: REASON.MODE_OFF };
  }
  if (defaultKernel === 'qbt') {
    return { mode, defaultKernel, kernel: defaultKernel, decision: DECISION.QBT, reason: REASON.KERNEL_QBT };
  }
  // v2/hybrid 判据先于 gray 多文件（保持既有优先级）：不支持的一律 qBt 兜底。
  const kind = magnetKind(o.magnet);
  const support = V2_SUPPORT[defaultKernel] || 'none';
  if (kind === 'v2' || (kind === 'hybrid' && support !== 'hybrid')) {
    return { mode, defaultKernel, kernel: null, decision: DECISION.QBT, reason: REASON.V2_UNSUPPORTED };
  }
  if (mode === 'gray' && Number.isInteger(o.fileCount) && o.fileCount > 1) {
    return { mode, defaultKernel, kernel: null, decision: DECISION.QBT, reason: REASON.GRAY_MULTI_FILE };
  }
  return { mode, defaultKernel, kernel: defaultKernel, decision: DECISION.KERNEL, reason: REASON.OK };
}

/**
 * 可回落错误码集合：出现这些码时调用方应改用 qBt 重试（对齐 §3.7 分级超时）。
 * B3：纳入 TorrServer 的「不可用/启动失败/瞬时」族——内核拉不起来、连不上、
 * 元数据/请求超时、分发包缺失或校验不过时，交回 qBt 兜底（qBt 通道永不删除）。
 * B3 评审返修：补 TORRSERVER_SIZE_MISMATCH / TORRSERVER_UNREADABLE——二者由
 * torrserver-dist.js 产出（体积不符/清单不可读），同属「分发包不可用」，漏配会
 * 被归一为 STREAM_INTERNAL 而失去回落（内核根本起不来时必须转 qBt）。
 * 刻意**不纳入** TORRSERVER_INVALID_JSON / INVALID_ARGUMENT / INVALID_LINK /
 * INVALID_RANGE：那类是输入/协议编程错误，回落 qBt 只会掩盖缺陷。
 */
const FALLBACK_ERRORS = Object.freeze([
  'STREAM_METADATA_TIMEOUT',
  'STREAM_STALLED',
  'STREAM_NOT_AVAILABLE',
  'STREAM_UNSUPPORTED_V2',
  'STREAM_NOT_FRIENDLY',
  'STREAM_DISABLED',
  // 六期 B3：TorrServer 侧可回落码（与 ipc-video 归一后的固定串一一对应）
  'TORRSERVER_TIMEOUT',
  'TORRSERVER_CONNECT_REFUSED',
  'TORRSERVER_REQUEST_FAILED',
  'TORRSERVER_BAD_RESPONSE',
  'TORRSERVER_ADD_NO_HASH',
  'TORRSERVER_NOT_FOUND',
  'TORRSERVER_READY_TIMEOUT',
  'TORRSERVER_SPAWN_FAILED',
  'TORRSERVER_EXITED_BEFORE_READY',
  'TORRSERVER_PORT_FAILED',
  'TORRSERVER_CLIENT_UNAVAILABLE',
  'TORRSERVER_DATA_DIR_FAILED',
  'TORRSERVER_ACCS_DB_FAILED',
  'TORRSERVER_DIST_MANIFEST_INVALID',
  'TORRSERVER_CHECKSUM_MISMATCH',
  'TORRSERVER_SIZE_MISMATCH',
  'TORRSERVER_UNREADABLE',
]);

function isFallbackError(code) {
  return FALLBACK_ERRORS.indexOf(code) >= 0;
}

module.exports = {
  DECISION,
  REASON,
  KERNELS,
  DEFAULT_KERNEL,
  V2_SUPPORT,
  FALLBACK_ERRORS,
  normalizeMode,
  normalizeKernel,
  resolveStreamRoute,
  isFallbackError,
};
