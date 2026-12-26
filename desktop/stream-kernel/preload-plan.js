'use strict';

/**
 * H3-C 预热与「未观看任务」回收——纯函数模块（无 IO、无 Electron、可被 vm 单测直接载入）。
 * ----------------------------------------------------------------------------
 * 背景：十期计划 §3-H3-C / §4-C。内核侧 `streamUrl(...,{preload})` 与
 * `prefetch(hash,{start,maxBytes})` 通道已具备（B3 选型为显式小 Range，单次上限
 * 1MiB），缺的是把「选中候选预取头尾」的意图从渲染层经 IPC 传到主进程。
 *
 * 本模块只回答两个纯问题：
 *   ① planPreloadBytes：给定选中文件体积，头尾各预取多少字节（fusion 计划 C2 口径：
 *      head=clamp(len/30, 24–96MiB)，tail=2MiB；渲染层用同一算法镜像实现，
 *      一致性由 tests/h3c-preload-cleanup.test.js 钉桩）；
 *   ② selectUnwatchedEntries：哪些索引条目属于「未观看任务」，可安全回收。
 *
 * 设计红线（H3-C 明确要求）：
 *   - **绝不删在播任务**：真实「在播」判定 = 调用方给出的 inPlayBtihs 命中，或
 *     `lastPlayedAt > 0`（已经起播过）。**`locked` 不再是绝对闸**——add 会对每个
 *     新任务无条件上锁（此时 `lastPlayedAt` 恒为 0），若把 locked 当「绝不回收」，
 *     则「正常加入且从未起播」的残留将永远不会被超时链回收（评审 P1-2 实测：
 *     全仓无 `setLocked(false)`，双闸名不副实）。下载中的任务仍受 LRU 保护
 *     （stream-store.evict 跳过 locked），本模块只负责「从未起播的超时残留」。
 *   - 「未观看」取严格口径：从未起播（`lastPlayedAt` 为空）且未被取流过地址；
 *     看过的任务交给既有 eof / 关闭 / 换源 / 退出四条既有链回收（见 findings §3）；
 *   - 超时阈值默认 10min（从未有播放动作、闲置超过阈值才回收），可用 opts 覆盖
 *     （测试与后续真机调参用）。
 *
 * 说明：内核 `streamUrl(...,{preload:true})` 是引擎级「整文件 preload」，下行不可限；
 * 本批不默认启用该标志，产品路径走本模块的**有界分片 prefetch**（单次 ≤1MiB）。
 */

const MIB = 1024 * 1024;

/**  fusion 计划 C2 口径：head=len/30 夹在 [24MiB, 96MiB]，tail=2MiB。 */
const DEFAULT_LIMITS = Object.freeze({
  minHeadBytes: 24 * MIB,
  maxHeadBytes: 96 * MIB,
  tailBytes: 2 * MIB,
});

/** 渲染层开关（localStorage）：默认关；仅 '1'/'true' 视为开。 */
const TOGGLE_KEY = 'stellaflix-sfv-preload-best-v1';
/** 渲染层限额覆盖（localStorage JSON，数值字段可选）：QA/调参用，缺省回退 DEFAULT_LIMITS。 */
const LIMITS_KEY = 'stellaflix-sfv-preload-limits-v1';

/** 单次 prefetch 分片上限：与 torrserver-client.MAX_PREFETCH_BYTES 对齐（1MiB）。 */
const PREFETCH_CHUNK_BYTES = 1 * MIB;

/**
 * 单次点击「有界预取」总量硬上限（E）：32MiB。
 * 依据：clamp 上限 96MiB + tail 2MiB 的理论最大约 98MiB，而默认计划只有
 * 头 24MiB + 尾 2MiB = 26MiB；32MiB 给自定义限额留约 23% 余量，同时把单次
 * 点击的下行预算钉死在「一部短片首尾」量级。超限时先削尾段、再削头段——
 * 头段是起播/seek 的关键路径，优先保它。默认计划数值不受影响。
 */
const MAX_PREFETCH_TOTAL_BYTES = 32 * MIB;

/** 「未观看任务」闲置回收阈值：10min。 */
const DEFAULT_UNWATCHED_IDLE_MS = 10 * 60 * 1000;

function toBytes(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

/** 归一化限额：只接受正数数值字段，非法/缺省回退默认；maxHead < minHead 时交换。 */
function clampLimits(limits) {
  const src = limits && typeof limits === 'object' && !Array.isArray(limits) ? limits : {};
  let minHead = toBytes(src.minHeadBytes, DEFAULT_LIMITS.minHeadBytes);
  let maxHead = toBytes(src.maxHeadBytes, DEFAULT_LIMITS.maxHeadBytes);
  let tail = toBytes(src.tailBytes, DEFAULT_LIMITS.tailBytes);
  if (maxHead < minHead) { const t = minHead; minHead = maxHead; maxHead = t; }
  return Object.freeze({ minHeadBytes: minHead, maxHeadBytes: maxHead, tailBytes: tail });
}

/**
 * 预取计划：头段 + 尾段。返回全 0 表示「无可预取」（体积缺失/非正）。
 * @param {number} fileSize 选中文件字节数
 * @param {{minHeadBytes?:number,maxHeadBytes?:number,tailBytes?:number}} [limits]
 * @returns {{headStart:number, headBytes:number, tailStart:number, tailBytes:number, totalBytes:number}}
 */
function planPreloadBytes(fileSize, limits) {
  const lim = clampLimits(limits);
  const raw = Number(fileSize);
  if (!Number.isFinite(raw) || raw <= 0) {
    return { headStart: 0, headBytes: 0, tailStart: 0, tailBytes: 0, totalBytes: 0 };
  }
  // F：与渲染层镜像同口径——先 floor 到整字节（否则非整数体积会让 desktop 与
  // 渲染层的 head/tail/total 出现小数级不一致，分片边界也可能差 1 字节）。
  const size = Math.floor(raw);
  // head = clamp(len/30, min, max)；文件本身小于 minHead 时最多只取整文件。
  let headBytes = Math.min(size, Math.max(lim.minHeadBytes, Math.min(lim.maxHeadBytes, Math.floor(size / 30))));
  let tailBytes = Math.min(lim.tailBytes, Math.max(0, size - headBytes));
  // E：单次点击总量硬上限——先削尾段，再削头段（头段是起播关键路径）。
  if (headBytes + tailBytes > MAX_PREFETCH_TOTAL_BYTES) {
    let over = headBytes + tailBytes - MAX_PREFETCH_TOTAL_BYTES;
    const cutTail = Math.min(tailBytes, over);
    tailBytes -= cutTail;
    over -= cutTail;
    headBytes = Math.max(0, headBytes - over);
  }
  const tailStart = tailBytes > 0 ? size - tailBytes : 0;
  return {
    headStart: 0,
    headBytes,
    tailStart: tailBytes > 0 ? tailStart : 0,
    tailBytes,
    totalBytes: headBytes + tailBytes,
  };
}

/** 读开关：storage.getItem(TOGGLE_KEY) 命中 '1'/'true' 才开。任何异常一律关。 */
function readToggle(storage) {
  try {
    if (!storage || typeof storage.getItem !== 'function') return false;
    const v = String(storage.getItem(TOGGLE_KEY) || '').trim().toLowerCase();
    return v === '1' || v === 'true';
  } catch (_) { return false; }
}

/** 读限额覆盖：JSON 解析失败/字段非法一律回退默认（不抛错，不半初始化）。 */
function readLimits(storage) {
  try {
    if (!storage || typeof storage.getItem !== 'function') return DEFAULT_LIMITS;
    const raw = storage.getItem(LIMITS_KEY);
    if (raw == null || String(raw).trim() === '') return DEFAULT_LIMITS;
    const parsed = JSON.parse(String(raw));
    return clampLimits(parsed && typeof parsed === 'object' ? parsed : {});
  } catch (_) { return DEFAULT_LIMITS; }
}

/**
 * 选「未观看任务」：严格口径 = 有 taskId、从未起播（lastPlayedAt 空）、不在调用方
 * 给出的在播集合内、且 addedAt 起闲置 ≥ maxIdleMs。
 *
 * 关于 `locked`：不作为绝对闸（评审 P1-2）。add/url 都会上锁，但「从未起播」的
 * 任务 `lastPlayedAt` 恒为 0；把 locked 当绝不过滤会让「正常加入、下载完却从未
 * 起播」的残留永远无法被超时链回收。真正必须保护的在播任务由两道真实闸门覆盖：
 * `inPlayBtihs`（主进程在 url 成功时登记）与 `lastPlayedAt > 0`（已起播过）。
 *
 * @param {Array<object>|object} entries stream-store 条目（或单条）
 * @param {number} now 当前时间戳（注入以便测试）
 * @param {{maxIdleMs?:number, inPlayBtihs?:Array<string>|Set<string>}} [opts]
 * @returns {Array<{btih:string, taskId:string, idleMs:number, reason:string}>}
 */
function selectUnwatchedEntries(entries, now, opts) {
  const o = opts || {};
  const list = Array.isArray(entries) ? entries : (entries ? [entries] : []);
  const inPlay = o.inPlayBtihs instanceof Set
    ? o.inPlayBtihs
    : new Set(Array.isArray(o.inPlayBtihs) ? o.inPlayBtihs.map((b) => String(b || '').toLowerCase()) : []);
  const maxIdle = Number.isFinite(Number(o.maxIdleMs)) && Number(o.maxIdleMs) >= 0
    ? Number(o.maxIdleMs) : DEFAULT_UNWATCHED_IDLE_MS;
  const at = Number(now);
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const e = list[i];
    if (!e || typeof e !== 'object') continue;
    const btih = String(e.btih || '');
    const taskId = e.taskId === undefined || e.taskId === null ? '' : String(e.taskId);
    if (!btih || !taskId) continue;
    // 在播集合：显式在播（主进程 url 成功登记）→ 绝不回收。
    if (inPlay.has(btih.toLowerCase())) continue;
    // 「未观看」严格口径：从未起播（lastPlayedAt 为空）且未被取流过（touch 会写 lastPlayedAt）。
    const lastPlayed = Number(e.lastPlayedAt);
    if (Number.isFinite(lastPlayed) && lastPlayed > 0) continue;
    const addedAt = Number(e.addedAt);
    const idleMs = (Number.isFinite(at) ? at : Date.now()) - (Number.isFinite(addedAt) && addedAt > 0 ? addedAt : 0);
    if (idleMs < maxIdle) continue;
    out.push({ btih, taskId, idleMs, reason: 'IDLE_TIMEOUT' });
  }
  return out;
}

module.exports = {
  MIB,
  DEFAULT_LIMITS,
  TOGGLE_KEY,
  LIMITS_KEY,
  PREFETCH_CHUNK_BYTES,
  MAX_PREFETCH_TOTAL_BYTES,
  DEFAULT_UNWATCHED_IDLE_MS,
  clampLimits,
  planPreloadBytes,
  readToggle,
  readLimits,
  selectUnwatchedEntries,
};
