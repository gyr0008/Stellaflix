'use strict';

/**
 * Stellaflare 影视态 — Torznab 结果聚合与排序 (torznab/rank.js)
 * ----------------------------------------------------------------------------
 * 六期 Batch B4（发现层）新增。
 *
 * 口径（计划 §4 B4 特殊要求，钉死）：
 *   1) 去重键 = 归一 hex info-hash（base32/hex 同种，见 normalize.js）；
 *      同一 info-hash 只保留一条（索引器顺序优先），做种数取各来源最大值。
 *   2) 无 info-hash 的结果**保留**但降权：只在「同档位」内排到有种结果之后。
 *   3) 排序：清晰度词表 rank（qualityCore.resolutionClassFromText，主进程直接
 *      复用渲染层同源纯函数，不另立词表）↓ 做种数 ↓ 体积 ↓ 标题字典序。
 *
 * 纯函数、零网络，可被 node:test + vm 沙盒直接加载。
 */

const qualityCore = require('../../public/video/quality/quality-core');
const { dedupeKey } = require('./normalize');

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

/**
 * 聚合 + 去重 + 排序。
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

  const all = Array.from(byKey.values()).concat(noHash);
  all.sort(compareResults);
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

/**
 * 稳定比较器：rank ↓、有 hash ↓、做种数 ↓、体积 ↓、标题 ↑。
 * 未知档（rank=-1）排在已知档之后；同 rank 时做种多者优先。
 */
function compareResults(a, b) {
  const ra = rankOf(resolutionClassOf(a.title));
  const rb = rankOf(resolutionClassOf(b.title));
  if (ra !== rb) return rb - ra;

  const ha = a.infoHash ? 1 : 0;
  const hb = b.infoHash ? 1 : 0;
  if (ha !== hb) return hb - ha;

  const sa = a.seeders === null || a.seeders === undefined ? 0 : a.seeders;
  const sb = b.seeders === null || b.seeders === undefined ? 0 : b.seeders;
  if (sa !== sb) return sb - sa;

  const za = a.sizeBytes || 0;
  const zb = b.sizeBytes || 0;
  if (za !== zb) return zb - za;

  const ta = String(a.title || '');
  const tb = String(b.title || '');
  return ta < tb ? -1 : (ta > tb ? 1 : 0);
}

module.exports = {
  resolutionClassOf,
  rankOf,
  aggregate,
  compareResults,
};
