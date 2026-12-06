'use strict';

/**
 * Stellaflare 影视态 — 质量探测编排服务 (quality/probe-service.js)
 * ----------------------------------------------------------------------------
 * 「视频功能深度改革」方向 A · Batch A2。
 *
 * 职责单一：在既有 desktop/ffprobe.js（全局限流 MAX_CONCURRENT_PROBES=3 + 同 input
 * inflight 去重）之上补齐「带缓存 + TTL + 负缓存 + 日志净化」的探测编排，供后续
 * Batch A3 的 IPC/preload 桥接调用。本模块不新建并发闸门、不重复实现限流。
 *
 * 缓存：
 *   - key = sha256(输入) 前 16 位，完整 URL 不落盘、不入日志；
 *   - 位置 = ${mediaLibrary.rootDir}/quality-probe-cache.json（默认即
 *     ${appData}/StellaMedia/quality-probe-cache.json）；
 *   - 成功 TTL 7 天，失败负缓存 30 分钟；写盘走同目录临时文件 + rename（原子）；
 *     条数上限 500，超出按 probedAt 最旧淘汰。
 *
 * 探测方式：统一 ffprobe.probeFast(fast=true)，注入 -probesize 3M -analyzeduration 2M，
 * 避免整文件读取；输入先 trim 并拒绝 '-' 开头（防选项注入）。
 *
 * 日志净化：
 *   - URL 一律经 urlSummary / safeUrlSummaryFallback（与 source-adapter-core、
 *     mpv-controller 等内联副本同算法），畸形串只留 scheme://host；
 *   - 错误详情先替换其中的 URL 再截断，杜绝 query / 凭据回显。
 *
 * 依赖：ffprobe.js（限流与去重）、video-config.js（quality.probe 配置与路径解析）。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const videoConfig = require('../video-config');
const ffprobe = require('../ffprobe');

const CACHE_FILENAME = 'quality-probe-cache.json';
const SUCCESS_TTL_MS = 7 * 24 * 60 * 60 * 1000;   // 成功结果 7 天
const NEGATIVE_TTL_MS = 30 * 60 * 1000;           // 失败负缓存 30 分钟
const KEY_LENGTH = 16;
const DETAIL_MAX = 300;
const MAX_CACHE_ENTRIES = 500;                    // 条数上限，超出按最旧淘汰

let _config = null;
let _cache = null;          // { version: 1, entries: { [key]: entry } }
let _cacheDirty = false;
let _logger = null;

// -----------------------------------------------------------------------
//  日志净化（与 source-adapter-core.safeUrlSummaryFallback 同算法；
//  mpv-controller.js 等处为同一份内联复刻）
// -----------------------------------------------------------------------

/** 非 URL 文本收口：去 userinfo、拒控制字符/尖括号、限长 */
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

/** 解析失败兜底：只输出 scheme://host[:port]，绝不带 path/query/hash */
function safeUrlSummaryFallback(url) {
  const s = String(url == null ? '' : url).trim();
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

/** URL 摘要：protocol//host[:port] + 截断 path + '?...'（隐藏 query/凭据） */
function urlSummary(url) {
  if (!url || typeof url !== 'string') return '(empty)';
  try {
    const u = new URL(url);
    if (!u.hostname) return safeUrlSummaryFallback(url);
    let summary = u.protocol + '//' + u.hostname;
    if (u.port) summary += ':' + u.port;
    let p = u.pathname || '';
    if (p.length > 60) p = p.substring(0, 57) + '...';
    summary += p;
    if (u.search) summary += '?...';
    return summary;
  } catch (e) {
    return safeUrlSummaryFallback(url);
  }
}

/** 错误详情净化：先把 URL 整串换成摘要，再限长（防 stderr 回显完整链接） */
function sanitizeDetail(text) {
  let s = String(text == null ? '' : text);
  s = s.replace(/[a-zA-Z][a-zA-Z0-9+.\-]*:\/\/[^\s'"<>]+/g, (m) => urlSummary(m));
  return s.length > DETAIL_MAX ? s.slice(0, DETAIL_MAX - 3) + '...' : s;
}

function log(level, msg) {
  if (typeof _logger === 'function') {
    try { _logger(level, msg); } catch (_) { /* 日志失败不影响主流程 */ }
  }
}

/** 供上层注入日志器（默认静默，避免污染主进程输出） */
function setLogger(fn) {
  _logger = typeof fn === 'function' ? fn : null;
}

// -----------------------------------------------------------------------
//  缓存
// -----------------------------------------------------------------------

/** 默认存储位置：mediaLibrary.rootDir（默认 __appData__/StellaMedia） */
function cacheFilePath() {
  const cfg = _config || {};
  const ml = cfg.mediaLibrary || {};
  let base = ml.rootDir;
  if (!base && cfg.appData) base = path.join(cfg.appData, 'StellaMedia');
  if (!base) base = process.env.APPDATA || process.env.HOME || process.cwd();
  return path.join(base, CACHE_FILENAME);
}

function isValidCacheShape(obj) {
  return !!(obj && typeof obj === 'object' && obj.entries
    && typeof obj.entries === 'object' && !Array.isArray(obj.entries));
}

/** 读盘；缺失/损坏返回 null（由 loadCache 重建） */
function readCacheFile(file) {
  try {
    const obj = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (isValidCacheShape(obj)) return { version: 1, entries: obj.entries };
  } catch (e) {
    // 缺失或损坏：重建空缓存
  }
  return null;
}

function loadCache() {
  if (_cache) return _cache;
  const file = cacheFilePath();
  const parsed = readCacheFile(file);
  if (parsed) {
    _cache = parsed;
  } else {
    // 损坏即重建：内存清空并立即原子落盘覆盖坏文件
    _cache = { version: 1, entries: {} };
    _cacheDirty = true;
    log('warn', 'cache rebuild: ' + safeUrlSummaryFallback(file));
    persistCache();
  }
  return _cache;
}

/** 清理过期条目（成功 7 天 / 失败 30 分钟），防止缓存无界增长 */
function pruneExpired(entries, now) {
  for (const k of Object.keys(entries)) {
    const e = entries[k];
    const ttl = e && e.ok ? SUCCESS_TTL_MS : NEGATIVE_TTL_MS;
    if (!e || typeof e.probedAt !== 'number' || now - e.probedAt > ttl) delete entries[k];
  }
}

/** 条数上限：按 probedAt 最旧优先淘汰，保留最近 MAX_CACHE_ENTRIES 条 */
function enforceCacheLimit(entries) {
  const keys = Object.keys(entries);
  if (keys.length <= MAX_CACHE_ENTRIES) return;
  const drop = keys
    .map((k) => ({ k, at: entries[k] && typeof entries[k].probedAt === 'number' ? entries[k].probedAt : 0 }))
    .sort((a, b) => a.at - b.at)
    .slice(0, keys.length - MAX_CACHE_ENTRIES);
  for (const d of drop) delete entries[d.k];
}

/** 原子写：同目录临时文件 + rename，失败清理残片（与 qbt-credential.saveCred 同手法） */
function persistCache() {
  const file = cacheFilePath();
  const tmp = file + '.tmp.' + process.pid + '.' + crypto.randomBytes(6).toString('hex');
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    pruneExpired(_cache.entries, Date.now());
    enforceCacheLimit(_cache.entries);
    fs.writeFileSync(tmp, JSON.stringify(_cache));
    fs.renameSync(tmp, file);
    _cacheDirty = false;
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) { /* 清理半写临时文件 */ }
    _cacheDirty = true;
    log('warn', 'cache write failed: ' + sanitizeDetail(e && e.message));
  }
}

/** 缓存 key：sha256(trim(输入)) 前 16 位十六进制 */
function cacheKey(input) {
  const s = String(input == null ? '' : input).trim();
  return crypto.createHash('sha256').update(s, 'utf8').digest('hex').slice(0, KEY_LENGTH);
}

function entryFresh(entry, now) {
  if (!entry || typeof entry.probedAt !== 'number') return false;
  const ttl = entry.ok ? SUCCESS_TTL_MS : NEGATIVE_TTL_MS;
  return now - entry.probedAt <= ttl;
}

/** 测试/维护用：清空内存缓存并删除落盘文件 */
function clearCache() {
  _cache = { version: 1, entries: {} };
  _cacheDirty = false;
  try { fs.unlinkSync(cacheFilePath()); } catch (_) { /* 文件不存在即可 */ }
  return true;
}

// -----------------------------------------------------------------------
//  ffprobe 可执行文件解析（结论来自 video-config，不做静默降级）
// -----------------------------------------------------------------------

function resolveFfprobe() {
  const cfg = _config || {};
  const q = (cfg.quality && cfg.quality.probe) || {};
  if (q.enabled === false) {
    return { ok: false, error: { code: 'PROBE_DISABLED', message: 'quality probe disabled' } };
  }
  const r = videoConfig.resolveFfprobePath(cfg);
  if (r && r.ok) return r;
  const err = (r && r.error) || { code: 'FFPROBE_NOT_FOUND', message: 'ffprobe 未配置' };
  // 详情（含候选路径）入日志；返回给调用方的错误只带固定码与安全文案
  log('error', 'resolve ffprobe failed code=' + err.code + ' detail=' + sanitizeDetail(err.message));
  return { ok: false, error: { code: err.code, message: sanitizeDetail(err.message) } };
}

// -----------------------------------------------------------------------
//  证据归一
// -----------------------------------------------------------------------

/** MediaInfo → ProbeEvidence（字段契约对齐 spec §4.1，省略未拿到的可选字段） */
function toEvidence(media) {
  const fmt = (media && media.format) || {};
  const v = fmt.video || null;
  const ev = {
    bitRate: Number(fmt.bitRate) || 0,
    formatName: fmt.formatName || '',
    durationSec: Number(fmt.durationSec) || 0,
    dolbyVisionProfile: null,
  };
  if (v) {
    if (v.width) ev.width = v.width;
    if (v.height) ev.height = v.height;
    if (v.codec) ev.codec = v.codec;
    if (v.colorSpace) ev.colorSpace = v.colorSpace;
    if (v.colorTransfer) ev.colorTransfer = v.colorTransfer;
    if (v.colorPrimaries) ev.colorPrimaries = v.colorPrimaries;
    if (v.dvProfile != null) ev.dolbyVisionProfile = v.dvProfile;
  }
  return ev;
}

function classifyError(err) {
  const msg = String((err && err.message) || '');
  if (err && err.code === 'ENOENT') return 'FFPROBE_NOT_FOUND';
  if (/timeout/i.test(msg)) return 'FFPROBE_TIMEOUT';
  if (/JSON parse/i.test(msg)) return 'FFPROBE_JSON';
  if (/exit\s/i.test(msg)) return 'FFPROBE_EXIT';
  return 'FFPROBE_ERROR';
}

function evidenceSummary(ev) {
  return (ev.width || '?') + 'x' + (ev.height || '?') + ' ' + (ev.bitRate || 0) + 'bps';
}

// -----------------------------------------------------------------------
//  对外主入口
// -----------------------------------------------------------------------

function setConfig(cfg) {
  _config = cfg || null;
  _cache = null;            // 配置（尤其缓存目录）变化时重置内存缓存
  _cacheDirty = false;
}

/**
 * 探测单个输入（URL / 文件路径）。
 * 成功：{ ok:true, data:{ evidence, source:'cache'|'probe', probedAt } }
 * 失败：{ ok:false, error:{ code, message }, source?: 'cache' }
 */
async function probe(input) {
  const cfg = _config || {};
  const q = (cfg.quality && cfg.quality.probe) || {};
  if (q.enabled === false) {
    return { ok: false, error: { code: 'PROBE_DISABLED', message: 'quality probe disabled' } };
  }

  // 输入归一：trim 后同时用于 key / 缓存读写 / 实际探测，避免空白污染与缓存错位；
  // 拒绝以 '-' 开头的输入，防止被 ffprobe 当作选项参数注入。
  const normalized = String(input == null ? '' : input).trim();
  if (!normalized || normalized.charAt(0) === '-') {
    return { ok: false, error: { code: 'PROBE_INVALID_INPUT', message: 'invalid probe input' } };
  }

  const resolved = resolveFfprobe();
  if (!resolved.ok) return { ok: false, error: resolved.error };

  const key = cacheKey(normalized);
  const cacheEnabled = q.cacheEnabled !== false;
  const now = Date.now();

  if (cacheEnabled) {
    const hit = loadCache().entries[key];
    if (hit && entryFresh(hit, now)) {
      if (hit.ok) {
        log('info', 'cache hit key=' + key + ' url=' + urlSummary(normalized));
        return { ok: true, data: { evidence: hit.evidence, source: 'cache', probedAt: hit.probedAt } };
      }
      log('info', 'negative cache hit key=' + key + ' code=' + hit.code + ' url=' + urlSummary(normalized));
      return { ok: false, error: { code: hit.code, message: hit.message }, source: 'cache' };
    }
  }

  const timeoutMs = q.timeoutMs || 8000;
  try {
    // 低成本直探：走 probeFast（-probesize 3M -analyzeduration 2M），并复用 ffprobe
    // 的全局限流与同 input inflight 去重，不另起并发闸门
    const media = await ffprobe.probeFast(normalized, { fast: true, timeoutMs, ffprobePath: resolved.path });
    const evidence = toEvidence(media);
    const probedAt = Date.now();
    if (cacheEnabled) {
      loadCache().entries[key] = { ok: true, evidence, probedAt };
      persistCache();
    }
    log('info', 'probe ok key=' + key + ' url=' + urlSummary(input) + ' ' + evidenceSummary(evidence));
    return { ok: true, data: { evidence, source: 'probe', probedAt } };
  } catch (err) {
    const code = classifyError(err);
    const message = sanitizeDetail(err && err.message) || code;
    if (cacheEnabled) {
      loadCache().entries[key] = { ok: false, code, message, probedAt: Date.now() };
      persistCache();
    }
    log('warn', 'probe fail key=' + key + ' code=' + code + ' url=' + urlSummary(input) + ' detail=' + message);
    return { ok: false, error: { code, message } };
  }
}

module.exports = {
  setConfig,
  setLogger,
  probe,
  resolveFfprobe,
  clearCache,
  cacheKey,
  urlSummary,
  sanitizeDetail,
  CACHE_FILENAME,
  SUCCESS_TTL_MS,
  NEGATIVE_TTL_MS,
};
