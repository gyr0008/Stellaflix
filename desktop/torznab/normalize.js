'use strict';

/**
 * Stellaflare 影视态 — Torznab 条目归一 (torznab/normalize.js)
 * ----------------------------------------------------------------------------
 * 六期 Batch B4（发现层）新增。
 *
 * 把 XML/JSON 解析出的原始条目统一成渲染层/后续批次可消费的形状：
 *   { title, sizeBytes, seeders, leechers, infoHash, magnet, link, categories }
 *
 * categories 为 C1 新增字段（Torznab `<category>` / `attr name="category"`），
 * 只加字段，不改变既有字段、去重键与导出面；质量分级（rank/quality）读取它做
 * ContentKind 判定。
 *
 * 去重键 = 归一后的 info-hash（40 位小写 hex）。base32（32 字符）与 hex 视为同一种子，
 * 口径直接复用 desktop/stream-kernel/btih.js 的纯函数（不另立一套换算，避免渲染层/
 * 主进程两处不一致）。info-hash 缺失的结果**保留**但由 rank 层降权（见 rank.js）。
 *
 * 依赖：仅 desktop/stream-kernel/btih.js（纯函数），可被 node:test + vm 沙盒加载。
 */

const btih = require('../stream-kernel/btih');

function toInt(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.round(n));
}

/** 从任意文本里取 magnet/裸 hash，归一为 hex；无则 null。 */
function pickInfoHash(text) {
  return btih.normalizeBtih(text);
}

/**
 * 类别归一（C1 新增）：`raw.categories`（XML `<category>` / JSON 数组）优先，
 * `attrs.category`（torznab/newznab attr）补充；去重、保持顺序，缺省为空数组。
 */
function normalizeCategories(raw, attrs) {
  const out = [];
  const pushVal = (v) => {
    if (v == null) return;
    const parts = Array.isArray(v) ? v : String(v).split(/[\s,]+/);
    for (let i = 0; i < parts.length; i++) {
      const s = String(parts[i]).trim();
      if (s && out.indexOf(s) < 0) out.push(s);
    }
  };
  if (raw && typeof raw === 'object') pushVal(raw.categories);
  if (attrs && typeof attrs === 'object') pushVal(attrs.category);
  return out;
}

/**
 * 单条归一。标题为空的一律丢弃（无法辨识的条目对候选列表无意义）。
 * @returns {object|null}
 */
function normalizeEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  if (!title) return null;

  const attrs = (raw.attrs && typeof raw.attrs === 'object') ? raw.attrs : {};
  const attrStr = (name) => {
    const v = attrs[name];
    return v === undefined || v === null ? '' : String(v).trim();
  };

  const sizeRaw = raw.size !== undefined && raw.size !== null && raw.size !== ''
    ? raw.size
    : attrStr('size');
  const sizeBytes = toInt(sizeRaw);

  const seeders = attrStr('seeders') !== '' ? toInt(attrStr('seeders')) : null;
  const leechers = attrStr('leechers') !== '' ? toInt(attrStr('leechers')) : null;

  // info-hash 来源优先级：显式 infohash > magnet/enclosure > 链接里的 btih >
  // magneturl/downloadurl 回退（实测部分索引器只给该 attr）。
  let infoHash = pickInfoHash(attrStr('infohash'));
  if (!infoHash) infoHash = pickInfoHash(raw.enclosureUrl);
  if (!infoHash) infoHash = pickInfoHash(raw.link);
  if (!infoHash) infoHash = pickInfoHash(raw.guid);
  if (!infoHash) infoHash = pickInfoHash(attrStr('magneturl'));
  if (!infoHash) infoHash = pickInfoHash(attrStr('downloadurl'));

  const enclosure = typeof raw.enclosureUrl === 'string' ? raw.enclosureUrl.trim() : '';
  const linkRaw = typeof raw.link === 'string' ? raw.link.trim() : '';
  // magneturl/downloadurl 回退串（可能直接是 magnet:，也可能是裸 hash）。
  const magFallback = attrStr('magneturl') || attrStr('downloadurl');

  let magnet = '';
  if (enclosure.toLowerCase().indexOf('magnet:') === 0) magnet = enclosure;
  else if (linkRaw.toLowerCase().indexOf('magnet:') === 0) magnet = linkRaw;
  else if (magFallback.toLowerCase().indexOf('magnet:') === 0) magnet = magFallback;
  else if (infoHash) magnet = 'magnet:?xt=urn:btih:' + infoHash;

  const link = /^https?:\/\//i.test(linkRaw) ? linkRaw : '';

  return {
    title,
    sizeBytes: sizeBytes === null ? 0 : sizeBytes,
    seeders,
    leechers,
    infoHash: infoHash || '',
    magnet,
    link,
    categories: normalizeCategories(raw, attrs),
  };
}

/** 批量归一，保持顺序。 */
function normalizeEntries(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const item = normalizeEntry(list[i]);
    if (item) out.push(item);
  }
  return out;
}

/** 去重键：归一 hex info-hash；无则 null（调用方需保留但降权）。 */
function dedupeKey(item) {
  if (!item || typeof item !== 'object') return null;
  return item.infoHash || null;
}

module.exports = {
  normalizeEntry,
  normalizeEntries,
  dedupeKey,
  toInt,
};
