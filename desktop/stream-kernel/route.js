'use strict';

/**
 * Stellaflare 影视态 — 流式内核灰度路由纯函数 (stream-kernel/route.js)
 * ----------------------------------------------------------------------------
 * 「视频功能深度改革」方向 B · Batch B3 新增（对齐上游设计 §3.2 / §3.7 / §4.3）。
 *
 * 职责：给定 magnet 与配置，判定该任务是否走 rqbit 流式内核：
 *   - mode=off  → 一律 qBt（与今天行为完全等价，既有链路零改动）；
 *   - mode=gray → 仅「流式友好」任务走内核：非 v2/hybrid 且元数据为单文件；
 *                 多文件任务交给 qBt（其 filePrio 批量能力更完整）。
 *                 fileCount 未知时（提交阶段）先放行，拿到 metadata 后由
 *                 ipc-video 的 add 复判（见 GRAY_MULTI_FILE 分支）；
 *   - mode=on   → 默认走内核，失败由上层回落 qBt（调用方职责，本函数不判）。
 *
 * v2/hybrid（urn:btmh）无 BEP-52 支持，任何模式都直接 qBt。
 *
 * 纯函数、零依赖（仅复用 btih.isV2Magnet），可被 node:test + vm 沙盒直接加载。
 */

const { isV2Magnet } = require('./btih');

const DECISION = Object.freeze({ KERNEL: 'kernel', QBT: 'qbt' });
const REASON = Object.freeze({
  OK: 'OK',
  MODE_OFF: 'MODE_OFF',
  V2_UNSUPPORTED: 'V2_UNSUPPORTED',
  GRAY_MULTI_FILE: 'GRAY_MULTI_FILE',
});

/** 归一 mode：仅接受 off/gray/on，其余（含 undefined）一律按默认 off。 */
function normalizeMode(mode) {
  return mode === 'gray' || mode === 'on' ? mode : 'off';
}

/**
 * @param {{magnet?:string, fileCount?:number, mode?:string}} input
 * @returns {{mode:string, decision:'kernel'|'qbt', reason:string}}
 */
function resolveStreamRoute(input) {
  const o = input || {};
  const mode = normalizeMode(o.mode);
  if (mode === 'off') return { mode, decision: DECISION.QBT, reason: REASON.MODE_OFF };
  if (isV2Magnet(o.magnet)) return { mode, decision: DECISION.QBT, reason: REASON.V2_UNSUPPORTED };
  if (mode === 'gray' && Number.isInteger(o.fileCount) && o.fileCount > 1) {
    return { mode, decision: DECISION.QBT, reason: REASON.GRAY_MULTI_FILE };
  }
  return { mode, decision: DECISION.KERNEL, reason: REASON.OK };
}

/** 可回落错误码集合：出现这些码时调用方应改用 qBt 重试（对齐 §3.7 分级超时）。 */
const FALLBACK_ERRORS = Object.freeze([
  'STREAM_METADATA_TIMEOUT',
  'STREAM_STALLED',
  'STREAM_NOT_AVAILABLE',
  'STREAM_UNSUPPORTED_V2',
  'STREAM_NOT_FRIENDLY',
  'STREAM_DISABLED',
]);

function isFallbackError(code) {
  return FALLBACK_ERRORS.indexOf(code) >= 0;
}

module.exports = {
  DECISION,
  REASON,
  FALLBACK_ERRORS,
  normalizeMode,
  resolveStreamRoute,
  isFallbackError,
};
