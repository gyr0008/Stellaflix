'use strict';

/**
 * Stellaflare 影视态 — Torznab 结果聚合与排序 (torznab/rank.js)
 * ----------------------------------------------------------------------------
 * 六期 Batch B4（发现层）新增；八期 C1 扩展质量分级/推荐理由。
 *
 * 口径（计划 §4 B4 特殊要求 + C1，钉死）：
 *   1) 去重键 = 归一 hex info-hash（base32/hex 同种，见 normalize.js）；
 *      同一 info-hash 只保留一条（索引器顺序优先），做种数取各来源最大值。
 *   2) 无 info-hash 的结果**保留**但降权：同档位内排在有种结果之后。
 *   3) 排序键序：清晰度词表 rank（qualityCore.resolutionClassFromText，主进程直接
 *      复用渲染层同源纯函数，不另立词表）↓ 有 hash ↓ watchScore ↓ 做种数 ↓ 体积 ↓
 *      标题字典序。rank 与「有 hash」是硬口径，先于 C1 的 watchScore 软权重，
 *      因此无 hash 的高做种条目仍排到有 hash 的低做种条目之后（B4 契约回归）。
 *   4) C1 叠加 watch score（TorrentPlayer rank.rs 思路，作为同 rank/同 hash 内的
 *      次级权重）：由做种对数 8*ln(1+s)、swarm 健康 4*s/(s+l)、4K 奖励、CAM/TS/SCR/
 *      假4K/不可播放/非视频惩罚构成。加入 watchScore 后，同 rank 内的相对次序由
 *      「做种数 ↓ 体积 ↓ 标题」变为「watchScore ↓ 做种数 ↓ 体积 ↓ 标题」，
 *      既有夹具仅在「全部同 hash 状态」时与原顺序一致（tests/torznab-discovery.test.js）；
 *      这是 C1 刻意引入的通用行为变化，不再是「逐位保持」。
 *   5) 每条输出结构化 reason 键（英文固定枚举数组）+ qualityInfo + watchScore；
 *      排序后**首个**满足「可做种、非 CAM、非假 4K、可播放、有 magnet/infoHash」
 *      的条目打 recommended:true（允许首行不可推荐、次行起推荐）。
 *      人类可读文案由渲染层映射（主进程不拼中文长句，也不外泄远端原文）。
 *
 * 纯函数、零网络，可被 node:test + vm 沙盒直接加载。
 */

const qualityCore = require('../../public/video/quality/quality-core');
const quality = require('./quality');
const { dedupeKey } = require('./normalize');

/* watch score 权重（数值口径钉死，改动需同步测试）。 */
const SEEDER_LOG_WEIGHT = 8;      // 8 * ln(1 + seeders)
const SWARM_WEIGHT = 4;           // 4 * s / (s + l)
const UHD_BONUS = 6;              // 真 4K 奖励（suspect_size 不享）
const NO_SEEDERS_PENALTY = -10;
const FEW_SEEDERS_PENALTY = -3;   // 1–2 做种
const UNKNOWN_SEEDERS_PENALTY = -5;
const CAM_PENALTY = -60;          // CAM/TS/SCR 重罚
const SUSPECT_SIZE_PENALTY = -20; // 疑似假 4K
const UNPLAYABLE_PENALTY = -25;   // Playability.Unlikely
const NEEDS_FULL_PLAYER_PENALTY = -12;
const NOT_VIDEO_PENALTY = -25;

/** 从标题推断分辨率档位；无命中返回 null。 */
function resolutionClassOf(title) {
  try { return qualityCore.resolutionClassFromText(title); } catch (_) { return null; }
}

/** 档位权重（未知 = -1，低于一切已知档）。 */
function rankOf(cls) {
  try { return qualityCore.resolutionRank(cls); } catch (_) { return -1; }
}

function maxNullable(a, b) {
  if (a === null || a === undefined) return b;
  if (b === null || b === undefined) return a;
  return Math.max(a, b);
}

/** 同一 info-hash 的重复条目合并（保留信息更完整的一份）。 */
function mergeDuplicate(keep, next) {
  keep.seeders = maxNullable(keep.seeders, next.seeders);
  keep.leechers = maxNullable(keep.leechers, next.leechers);
  keep.sizeBytes = Math.max(keep.sizeBytes || 0, next.sizeBytes || 0);
  if (!keep.magnet && next.magnet) keep.magnet = next.magnet;
  if (!keep.link && next.link) keep.link = next.link;
  return keep;
}

/* ------------------------------------------------------------------
 * C1：质量画像 / watch score / 理由键
 * ------------------------------------------------------------------ */

function numOrNullOrZero(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  return Math.max(0, Math.round(v));
}

/** 单条质量画像（委托 quality.js，带轻量入参归一）。 */
function qualityInfoOf(item) {
  if (!item || typeof item !== 'object') return quality.analyze({ title: '' });
  const size = numOrNullOrZero(item.sizeBytes);
  return quality.analyze({
    title: item.title,
    sizeBytes: size === null ? undefined : size,
    categories: item.categories || item.category || item.cat || undefined,
  });
}

/**
 * watch score（次级排序权重，含义见文件头）。仅用可解释的确定性项，绝不含远端原文。
 */
function watchScore(item) {
  const a = qualityInfoOf(item);
  let s = 0;

  const seeders = numOrNullOrZero(item && item.seeders);
  const leechers = numOrNullOrZero(item && item.leechers);
  if (seeders === null) {
    s += UNKNOWN_SEEDERS_PENALTY;
  } else {
    s += SEEDER_LOG_WEIGHT * Math.log(1 + seeders);
    if (seeders === 0) s += NO_SEEDERS_PENALTY;
    else if (seeders <= 2) s += FEW_SEEDERS_PENALTY;
  }
  if (seeders !== null && leechers !== null && (seeders + leechers) > 0) {
    s += SWARM_WEIGHT * (seeders / (seeders + leechers));
  }

  // 真 4K 奖励；suspect_size 既扣分也不享该奖励（「不享 4K 分」）。
  if (a.resolution === '2160p' && !a.suspectSize) s += UHD_BONUS;
  if (a.suspectSize) s += SUSPECT_SIZE_PENALTY;

  if (a.source === 'CAM') s += CAM_PENALTY;
  if (a.playability === 'Unlikely') s += UNPLAYABLE_PENALTY;
  else if (a.playability === 'NeedsFullPlayer') s += NEEDS_FULL_PLAYER_PENALTY;
  if (a.contentKind === 'NotVideo') s += NOT_VIDEO_PENALTY;

  return s;
}

/** 固定枚举理由键（英文；渲染层映射中文文案）。顺序固定，可去重。 */
function reasonKeysOf(item) {
  const a = qualityInfoOf(item);
  const out = [];
  const push = (k) => { if (out.indexOf(k) < 0) out.push(k); };

  if (a.resolution === '2160p' && !a.suspectSize) push('uhd');
  if (a.dolbyVision) push('dolby_vision');
  else if (a.hdr) push('hdr');
  if (a.source === 'CAM') push('cam');

  const seeders = numOrNullOrZero(item && item.seeders);
  if (seeders === null) push('seeders_unknown');
  else if (seeders === 0) push('no_seeders');
  else if (seeders <= 2) push('few_seeders');

  if (a.suspectSize) push('suspect_size');
  if (a.playability === 'Unlikely') push('unplayable');
  else if (a.playability === 'NeedsFullPlayer') push('needs_full_player');
  if (a.contentKind === 'NotVideo') push('not_video');
  else if (a.contentKind === 'Audio') push('audio_content');

  return out;
}

/** best pick 谓词：有可播链接 + 可做种 + 非 CAM + 非假 4K + 可播放。 */
function isRecommendable(item) {
  const a = qualityInfoOf(item);
  const seeders = numOrNullOrZero(item && item.seeders);
  if (!(item && (item.magnet || item.infoHash))) return false;
  if (seeders === null || seeders <= 0) return false;
  if (a.source === 'CAM') return false;
  if (a.suspectSize) return false;
  return a.playability === 'Plays' || a.playability === 'Likely';
}

/** 给聚合结果挂载 C1 字段（不改输入对象）。 */
function decorate(item) {
  const copy = Object.assign({}, item);
  copy.qualityInfo = qualityInfoOf(item);
  copy.watchScore = watchScore(item);
  copy.reasonKeys = reasonKeysOf(item);
  return copy;
}

/**
 * 聚合 + 去重 + 排序 + 质量分级。
 * @param {Array<object>} items 已归一条目
 * @returns {{results:Array<object>, stats:{input:number, unique:number, noHash:number, truncatedByDedupe:number}}}
 */
function aggregate(items) {
  const list = Array.isArray(items) ? items : [];
  const byKey = new Map();
  const noHash = [];
  let input = 0;

  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (!item || typeof item !== 'object' || !item.title) continue;
    input++;
    const key = dedupeKey(item);
    if (!key) { noHash.push(item); continue; }
    const prev = byKey.get(key);
    if (prev) mergeDuplicate(prev, item);
    else {
      const copy = Object.assign({}, item);
      copy._dedupeKey = key;
      byKey.set(key, copy);
    }
  }

  const all = Array.from(byKey.values()).concat(noHash).map(decorate);
  all.sort(compareResults);
  // 推荐标记：排序后首个满足谓词者（不要求一定是首位；首位不可推荐时顺延）。
  for (let i = 0; i < all.length; i++) {
    if (isRecommendable(all[i])) { all[i].recommended = true; break; }
  }
  return {
    results: all,
    stats: {
      input,
      unique: byKey.size,
      noHash: noHash.length,
      truncatedByDedupe: Math.max(0, input - byKey.size - noHash.length),
    },
  };
}

/** 复用 decorate 已挂载的 qualityInfo.resolutionClass（未装饰条目回退实时推断）。 */
function rankOfItem(x) {
  const qi = x && x.qualityInfo;
  if (qi && typeof qi === 'object') return rankOf(qi.resolutionClass);
  return rankOf(resolutionClassOf(x && x.title));
}

/** 复用 decorate 已挂载的 watchScore（未装饰条目回退实时计算），避免比较器重复 analyze。 */
function scoreOfItem(x) {
  if (x && typeof x.watchScore === 'number' && Number.isFinite(x.watchScore)) return x.watchScore;
  return watchScore(x);
}

/**
 * 稳定比较器：rank ↓、有 hash ↓、watchScore ↓、做种数 ↓、体积 ↓、标题 ↑。
 * 未知档（rank=-1）排在已知档之后；同 rank 时有种优先，再比 watchScore。
 */
function compareResults(a, b) {
  const ra = rankOfItem(a);
  const rb = rankOfItem(b);
  if (ra !== rb) return rb - ra;

  const ha = a && a.infoHash ? 1 : 0;
  const hb = b && b.infoHash ? 1 : 0;
  if (ha !== hb) return hb - ha;

  const wa = scoreOfItem(a);
  const wb = scoreOfItem(b);
  if (wa !== wb) return wb - wa;

  const sa = a && (a.seeders === null || a.seeders === undefined) ? 0 : a.seeders;
  const sb = b && (b.seeders === null || b.seeders === undefined) ? 0 : b.seeders;
  if (sa !== sb) return sb - sa;

  const za = (a && a.sizeBytes) || 0;
  const zb = (b && b.sizeBytes) || 0;
  if (za !== zb) return zb - za;

  const ta = String((a && a.title) || '');
  const tb = String((b && b.title) || '');
  return ta < tb ? -1 : (ta > tb ? 1 : 0);
}

module.exports = {
  // 既有导出（B4 契约不变）
  resolutionClassOf,
  rankOf,
  aggregate,
  compareResults,
  // C1 新增
  MIN_UHD_BYTES: quality.MIN_UHD_BYTES,
  watchScore,
  reasonKeysOf,
  qualityInfoOf,
  isRecommendable,
};
