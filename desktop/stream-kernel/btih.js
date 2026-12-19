'use strict';

/**
 * Stellaflare 影视态 — 磁力 info-hash 归一工具 (stream-kernel/btih.js)
 * ----------------------------------------------------------------------------
 * 目的：给 stream-kernel（rqbit）与既有 qBt / huilian-queue 链路一个共享的
 * btih 归一函数，用于跨内核去重与索引键（同一 btih 不重复占盘）。
 *
 * 输入形态（全部支持）：
 *   - 'magnet:?xt=urn:btih:<hash>&tr=...'
 *   - 'urn:btih:<hash>'
 *   - 裸 hash：40 位 hex 或 32 位 base32（大小写均可）
 *
 * 输出：40 位小写 hex；无法识别（含 v2 的 urn:btmh、空值、非法字符）返回 null。
 * 说明：v2/hybrid 种子由调用方按 urn:btmh 另行判别并路由到 qBt，本函数不吞掉它。
 *
 * 纯函数、零依赖，可被 node:test + vm 沙盒直接加载。
 */

const BTIH_MAGNET_RE = /xt=urn:btih:([a-z0-9]+)/i;
const BTMH_MAGNET_RE = /xt=urn:btmh:([a-z0-9]+)/i;
const HEX40_RE = /^[0-9a-f]{40}$/;
const BASE32_32_RE = /^[a-z2-7]{32}$/;
const BASE32_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

/** 原始提取：从 magnet/urn 串中取出 hash 片段；无匹配时把整串当裸 hash。 */
function extractRawHash(input) {
  if (!input || typeof input !== 'string') return '';
  const s = input.trim();
  const m = BTIH_MAGNET_RE.exec(s);
  if (m) return m[1];
  // 兼容 'urn:btih:<hash>' 与 '<hash>' 两种裸形态
  const urn = /^urn:btih:([a-z0-9]+)$/i.exec(s);
  if (urn) return urn[1];
  // 去掉可能的分隔符后整体判断（允许 & 之外的常见尾随符号）
  const bare = s.split('&')[0].trim();
  return /^([a-z0-9]+)$/i.test(bare) ? bare : '';
}

/** base32（32 字符）→ 40 位小写 hex；非法输入返回 null。 */
function base32ToHex(hash32) {
  const h = String(hash32).toLowerCase();
  if (!BASE32_32_RE.test(h)) return null;
  let bits = '';
  for (let i = 0; i < h.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(h[i]);
    if (idx < 0) return null;
    bits += ('00000' + idx.toString(2)).slice(-5);
  }
  // 160 bit 恰好 40 个 hex 字符，逐 8 bit 转换
  let hex = '';
  for (let j = 0; j < 160; j += 8) {
    hex += ('0' + parseInt(bits.substr(j, 8), 2).toString(16)).slice(-2);
  }
  return hex;
}

/**
 * 归一 btih：任意受支持形态 → 40 位小写 hex；无效返回 null。
 * @param {string} input magnet / urn:btih / 裸 hash
 * @returns {string|null}
 */
function normalizeBtih(input) {
  const raw = extractRawHash(input);
  if (!raw) return null;
  const lower = raw.toLowerCase();
  if (HEX40_RE.test(lower)) return lower;
  const fromBase32 = base32ToHex(lower);
  if (fromBase32) return fromBase32;
  return null;
}

/** 是否为 v2/hybrid magnet（urn:btmh）——供上层路由判别。 */
function isV2Magnet(input) {
  return !!(input && typeof input === 'string' && BTMH_MAGNET_RE.test(input));
}

/**
 * 磁力种子类型（B2 路由用）：
 *   - 'v1'     仅含 urn:btih；
 *   - 'hybrid' 同时含 urn:btih 与 urn:btmh（双 hash）；
 *   - 'v2'     仅含 urn:btmh；
 *   - 'unknown' 空值/非法输入。
 * 说明：BTIH_MAGNET_RE/BTMH_MAGNET_RE 匹配标准 magnet 的 xt=urn:... 形态。
 */
function magnetKind(input) {
  if (!input || typeof input !== 'string') return 'unknown';
  if (!BTMH_MAGNET_RE.test(input)) return 'v1';
  return BTIH_MAGNET_RE.test(input) ? 'hybrid' : 'v2';
}

/** 纯 v2 磁力（仅 urn:btmh，无 btih）——TorrServer MatriX.152 实测 add 即 400。 */
function isV2OnlyMagnet(input) {
  return magnetKind(input) === 'v2';
}

/** hybrid 磁力（btih + btmh）——TorrServer MatriX.152 实测可正常 add/metadata/Range。 */
function isHybridMagnet(input) {
  return magnetKind(input) === 'hybrid';
}

module.exports = {
  normalizeBtih,
  base32ToHex,
  extractRawHash,
  isV2Magnet,
  magnetKind,
  isV2OnlyMagnet,
  isHybridMagnet,
};
