'use strict';

/**
 * Stellaflare 影视态 — Torznab / Jackett 搜索客户端 (torznab/client.js)
 * ----------------------------------------------------------------------------
 * 六期 Batch B4（发现层）新增。
 *
 * 职责：按索引器配置发起 `?t=search&q=` 查询，解析 Atom XML（或 JSON），
 * 归一为 {title,sizeBytes,seeders,leechers,infoHash,magnet,link} 并聚合排序。
 *
 * 并发与失败口径（保守）：
 *   - 单请求超时默认 15s；每索引器最多 2 次尝试（仅网络错误/超时/5xx 重试）；
 *   - 多索引器并发默认 3（CONCURRENCY_CAP），避免同时打爆上游；
 *   - 单个索引器失败不拖垮整体：错误以固定码写入 errors[]，其余结果照常返回；
 *   - 错误码固定且**不含 URL / apikey / 原始 message**（message 只进主进程日志）。
 *
 * 可测性：createTorznabClient 支持注入 transport({href,method,headers,body,timeoutMs})
 * => Promise<{status,headers,body}>，便于 node:test + vm 沙盒确定性覆盖。
 */

const http = require('http');
const https = require('https');
const xml = require('./xml');
const normalize = require('./normalize');
const rank = require('./rank');

const DEFAULT_TIMEOUT_MS = 15000;
const DEFAULT_MAX_ATTEMPTS = 2;
const CONCURRENCY_CAP = 3;
const RETRY_BASE_DELAY_MS = 200;
// 响应体上限：对齐 desktop/protocol-adapters.js 的 network.maxResponseBytes 默认口径（2 MiB），
// 防慢速/放大响应打爆主进程内存；传输层与解析层（xml.MAX_FEED_BYTES）共用同一数值。
const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

const ERR = Object.freeze({
  INVALID_CONFIG: 'TORZNAB_INVALID_CONFIG',
  TIMEOUT: 'TORZNAB_TIMEOUT',
  CONNECT: 'TORZNAB_CONNECT_ERROR',
  HTTP: 'TORZNAB_HTTP_ERROR',
  FORBIDDEN: 'TORZNAB_FORBIDDEN',
  RATE_LIMITED: 'TORZNAB_RATE_LIMITED',
  RESPONSE_TOO_LARGE: 'TORZNAB_RESPONSE_TOO_LARGE',
  PARSE: 'TORZNAB_PARSE_ERROR',
  INTERNAL: 'TORZNAB_INTERNAL',
});

function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }

/** 把传输层异常归一成固定码（绝不回显 URL / 凭据 / 原始 message）。 */
function classifyError(err) {
  const e = err || {};
  const msg = String(e.message || '');
  if (e.code === ERR.RESPONSE_TOO_LARGE) return ERR.RESPONSE_TOO_LARGE;
  if (e.code === 'ETIMEDOUT' || e.code === 'ESOCKETTIMEDOUT' || /timeout/i.test(msg)) return ERR.TIMEOUT;
  if (e.code === 'ECONNREFUSED' || e.code === 'ENOTFOUND' || e.code === 'EAI_AGAIN'
    || e.code === 'ECONNRESET' || e.code === 'EHOSTUNREACH') return ERR.CONNECT;
  return ERR.HTTP;
}

/** 组装查询 URL：在既有 query 上叠加 Torznab 标准参数（t=search、q、cat、apikey）。 */
function buildSearchUrl(indexer, query) {
  const rawUrl = typeof indexer.url === 'string' ? indexer.url.trim() : '';
  if (!rawUrl) throw new Error(ERR.INVALID_CONFIG);
  let u;
  try { u = new URL(rawUrl); } catch (_) { throw new Error(ERR.INVALID_CONFIG); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error(ERR.INVALID_CONFIG);
  u.searchParams.set('t', 'search');
  u.searchParams.set('q', String(query));
  const cats = typeof indexer.categories === 'string' ? indexer.categories.trim() : '';
  if (cats) u.searchParams.set('cat', cats);
  if (typeof indexer.apiKey === 'string' && indexer.apiKey) u.searchParams.set('apikey', indexer.apiKey);
  return u.toString();
}

/** 默认传输层（node:http/https），带超时与响应体上限。 */
function httpTransport(opts) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    const done = (fn, v) => { if (!settled) { settled = true; if (timer) clearTimeout(timer); fn(v); } };
    const maxBytes = Number.isFinite(Number(opts.maxResponseBytes)) && Number(opts.maxResponseBytes) > 0
      ? Math.floor(Number(opts.maxResponseBytes)) : DEFAULT_MAX_RESPONSE_BYTES;
    let req;
    try {
      const mod = /^https:/i.test(opts.href) ? https : http;
      req = mod.request(opts.href, { method: opts.method || 'GET', headers: opts.headers || {} }, (res) => {
        let data = '';
        let receivedBytes = 0;
        let aborted = false;
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          if (aborted) return;
          // 按 UTF-8 字节累计（分块可能截断多字节字符，略高估属保守方向）。
          receivedBytes += Buffer.byteLength(chunk, 'utf8');
          if (receivedBytes > maxBytes) {
            aborted = true;
            try { req.destroy(); } catch (_) {}
            done(reject, Object.assign(new Error('response too large'), { code: ERR.RESPONSE_TOO_LARGE }));
            return;
          }
          data += chunk;
        });
        res.on('end', () => {
          if (aborted) return;
          done(resolve, { status: res.statusCode, headers: res.headers, body: data });
        });
      });
    } catch (err) {
      done(reject, err);
      return;
    }
    timer = setTimeout(() => {
      try { req.destroy(new Error('timeout')); } catch (_) {}
      done(reject, Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }));
    }, opts.timeoutMs || DEFAULT_TIMEOUT_MS);
    req.on('error', (err) => done(reject, err));
    if (opts.body !== undefined && opts.body !== null) req.write(opts.body);
    req.end();
  });
}

/**
 * @param {object} cfg
 * @param {object} cfg.indexer 归一后的索引器条目（id/name/url/apiKey/categories）
 * @param {number} [cfg.timeoutMs]
 * @param {number} [cfg.maxAttempts]
 * @param {Function} [cfg.transport] 测试注入
 * @param {Function} [cfg.sleep] 测试注入的退避
 * @param {Function} [cfg.logger] 仅主进程内使用，参数已脱敏
 */
function createTorznabClient(cfg) {
  const c = isObj(cfg) ? cfg : {};
  const indexer = isObj(c.indexer) ? c.indexer : {};
  const timeoutMs = Number.isFinite(Number(c.timeoutMs)) && Number(c.timeoutMs) > 0
    ? Number(c.timeoutMs) : DEFAULT_TIMEOUT_MS;
  const maxAttempts = Number.isInteger(Number(c.maxAttempts)) && Number(c.maxAttempts) >= 1
    ? Math.min(Number(c.maxAttempts), 4) : DEFAULT_MAX_ATTEMPTS;
  const maxResponseBytes = Number.isFinite(Number(c.maxResponseBytes)) && Number(c.maxResponseBytes) > 0
    ? Math.floor(Number(c.maxResponseBytes)) : DEFAULT_MAX_RESPONSE_BYTES;
  const transport = typeof c.transport === 'function' ? c.transport : httpTransport;
  const sleep = typeof c.sleep === 'function' ? c.sleep : (ms) => new Promise((r) => setTimeout(r, ms));
  const log = typeof c.logger === 'function' ? c.logger : () => {};

  async function once(query) {
    const href = buildSearchUrl(indexer, query); // 可能抛 INVALID_CONFIG
    return await transport({ method: 'GET', href, headers: {}, body: null, timeoutMs, maxResponseBytes });
  }

  async function search(query) {
    const q = typeof query === 'string' ? query.trim() : '';
    if (!q) return { ok: false, error: ERR.INVALID_CONFIG };
    let lastErr = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const res = await once(q);
        const status = res && Number(res.status);
        if (status === 401 || status === 403) return { ok: false, error: ERR.FORBIDDEN };
        if (status === 429) return { ok: false, error: ERR.RATE_LIMITED };
        if (!Number.isFinite(status) || status < 200 || status >= 300) {
          // 5xx 视为瞬时，允许重试；其它状态码直接失败。
          if (status >= 500 && attempt < maxAttempts) { lastErr = ERR.HTTP; await sleep(RETRY_BASE_DELAY_MS * attempt); continue; }
          return { ok: false, error: ERR.HTTP };
        }
        const parsed = xml.parseFeed(typeof res.body === 'string' ? res.body : '');
        if (!parsed.ok) return { ok: false, error: ERR.PARSE };
        const items = normalize.normalizeEntries(parsed.items || []);
        return {
          ok: true,
          data: { items, truncated: !!parsed.truncated, rawCount: (parsed.items || []).length },
        };
      } catch (err) {
        lastErr = classifyError(err);
        const code = err && err.code === ERR.INVALID_CONFIG ? ERR.INVALID_CONFIG : lastErr;
        if (code === ERR.INVALID_CONFIG) return { ok: false, error: ERR.INVALID_CONFIG };
        log('torznab search failed indexer=' + String(indexer.id || '') + ' code=' + code);
        if (attempt < maxAttempts) { await sleep(RETRY_BASE_DELAY_MS * attempt); continue; }
        return { ok: false, error: code };
      }
    }
    return { ok: false, error: lastErr || ERR.INTERNAL };
  }

  return { search, buildSearchUrl, ERR };
}

/** 并发上限的 map（保持结果顺序）。 */
async function mapLimit(items, limit, fn) {
  const list = Array.isArray(items) ? items : [];
  const cap = Math.max(1, Math.min(Number.isInteger(limit) ? limit : CONCURRENCY_CAP, CONCURRENCY_CAP));
  const out = new Array(list.length);
  let cursor = 0;
  async function worker() {
    while (cursor < list.length) {
      const i = cursor++;
      out[i] = await fn(list[i], i);
    }
  }
  const workers = [];
  for (let w = 0; w < Math.min(cap, list.length); w++) workers.push(worker());
  await Promise.all(workers);
  return out;
}

/**
 * 多索引器并发搜索 + 聚合去重排序。
 * @param {Array<object>} indexers 已启用且 url 非空的条目
 * @param {string} query
 * @param {object} [opts] {concurrency, timeoutMs, maxAttempts, transport, sleep, logger}
 * @returns {Promise<{results:Array,errors:Array,stats:object}>}
 */
async function searchAll(indexers, query, opts) {
  const o = isObj(opts) ? opts : {};
  const list = Array.isArray(indexers) ? indexers.filter((x) => isObj(x) && x.enabled !== false && x.url) : [];
  const per = await mapLimit(list, o.concurrency || CONCURRENCY_CAP, async (idx) => {
    const client = createTorznabClient({
      indexer: idx,
      timeoutMs: o.timeoutMs,
      maxAttempts: o.maxAttempts,
      transport: o.transport,
      sleep: o.sleep,
      logger: o.logger,
    });
    const r = await client.search(query);
    return { id: idx.id, name: idx.name, ok: r.ok, data: r.data, error: r.error };
  });

  const allItems = [];
  const errors = [];
  for (let i = 0; i < per.length; i++) {
    const r = per[i];
    if (r && r.ok && r.data && Array.isArray(r.data.items)) allItems.push(...r.data.items);
    else if (r) errors.push({ id: r.id, error: (r.error || ERR.INTERNAL) });
  }
  const agg = rank.aggregate(allItems);
  return {
    results: agg.results.map((item) => {
      const copy = Object.assign({}, item);
      delete copy._dedupeKey;
      return copy;
    }),
    errors,
    stats: {
      indexers: list.length,
      succeeded: per.filter((r) => r && r.ok).length,
      failed: errors.length,
      input: agg.stats.input,
      unique: agg.stats.unique,
      noHash: agg.stats.noHash,
    },
  };
}

module.exports = {
  ERR,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_MAX_ATTEMPTS,
  DEFAULT_MAX_RESPONSE_BYTES,
  CONCURRENCY_CAP,
  buildSearchUrl,
  classifyError,
  createTorznabClient,
  mapLimit,
  searchAll,
};
