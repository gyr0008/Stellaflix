'use strict';

/**
 * Stellaflare 影视态 — Torznab 发现层服务 (torznab/service.js)
 * ----------------------------------------------------------------------------
 * 六期 Batch B4（发现层）新增。
 *
 * 把配置读写、限流/短 TTL 缓存、多索引器编排收敛到一处，ipc-video 只做
 * 「发送方校验 + 固定码归一 + 调用本服务」，与 probe-service / stream-kernel 同构。
 *
 * 防护口径：
 *   - 请求限流：两次搜索至少间隔 MIN_INTERVAL_MS（默认 1.5s），连点直接 RATE_LIMITED；
 *   - 结果缓存：同一 query 在 CACHE_TTL_MS（默认 20s）内直接回缓存，不打上游；
 *   - 未启用任何索引器 → TORZNAB_NO_INDEXERS（不发起任何外部请求）；
 *   - 单个索引器失败不拖垮整体（client.searchAll 返回 errors[]）。
 *
 * 依赖：node:path + ./config-store + ./client，可被 node:test + vm 沙盒加载。
 */

const path = require('path');
const configStore = require('./config-store');
const torznabClient = require('./client');

const CACHE_TTL_MS = 20 * 1000;
const MIN_INTERVAL_MS = 1500;
// 缓存条目上限：防止长期运行下 Map 无界增长（超出按插入序淘汰最旧）。
const MAX_CACHE_ENTRIES = 32;
const ERR = Object.freeze({
  INVALID_QUERY: 'TORZNAB_INVALID_QUERY',
  NO_INDEXERS: 'TORZNAB_NO_INDEXERS',
  RATE_LIMITED: 'TORZNAB_RATE_LIMITED',
  CONFIG_IO: 'TORZNAB_CONFIG_IO',
  INTERNAL: 'TORZNAB_INTERNAL',
});

function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }

/**
 * @param {object} opts
 * @param {string} [opts.userDataPath] appData 目录（缺省时用 electron app.getPath）
 * @param {string} [opts.configPath] 显式配置文件路径（测试用）
 * @param {number} [opts.cacheTtlMs]
 * @param {number} [opts.minIntervalMs]
 * @param {Function} [opts.now]
 * @param {Function} [opts.logger]
 * @param {object} [opts.clientOpts] 透传 searchAll（concurrency/timeoutMs/transport…）
 */
function createTorznabService(opts) {
  const o = isObj(opts) ? opts : {};
  const now = typeof o.now === 'function' ? o.now : () => Date.now();
  const log = typeof o.logger === 'function' ? o.logger : () => {};
  const cacheTtlMs = Number.isFinite(Number(o.cacheTtlMs)) && Number(o.cacheTtlMs) > 0
    ? Number(o.cacheTtlMs) : CACHE_TTL_MS;
  const minIntervalMs = Number.isFinite(Number(o.minIntervalMs)) && Number(o.minIntervalMs) >= 0
    ? Number(o.minIntervalMs) : MIN_INTERVAL_MS;

  let configPath = typeof o.configPath === 'string' && o.configPath ? o.configPath : '';
  if (!configPath) {
    if (typeof o.userDataPath === 'string' && o.userDataPath) {
      configPath = configStore.resolveConfigPath(o.userDataPath);
    } else {
      try {
        const { app } = require('electron');
        configPath = configStore.resolveConfigPath(app && typeof app.getPath === 'function' ? app.getPath('userData') : '');
      } catch (_) { configPath = ''; }
    }
  }

  const cache = new Map(); // query -> {ts, data}
  let lastRequestAt = 0;

  /** 写缓存并执行条目上限淘汰（Map 插入序＝最旧在前）。 */
  function cacheSet(key, val) {
    if (!cache.has(key) && cache.size >= MAX_CACHE_ENTRIES) {
      const oldest = cache.keys().next();
      if (!oldest.done) cache.delete(oldest.value);
    }
    cache.set(key, val);
  }

  function readConfig() {
    if (!configPath) return { version: configStore.CONFIG_VERSION, indexers: configStore.PRESET_INDEXERS.map((x) => Object.assign({}, x)) };
    try {
      return configStore.ensureSeeded(configPath);
    } catch (err) {
      log('torznab config read failed: ' + ((err && err.code) || 'IO'));
      return { version: configStore.CONFIG_VERSION, indexers: [] };
    }
  }

  function getConfig() {
    const cfg = readConfig();
    return { version: cfg.version, indexers: cfg.indexers.map((x) => Object.assign({}, x)) };
  }

  /** 面板整体保存：整份替换，但逐条走白名单归一。 */
  function setConfig(patch) {
    const p = isObj(patch) ? patch : {};
    if (!Array.isArray(p.indexers)) {
      const e = new Error(ERR.INVALID_QUERY);
      e.code = 'TORZNAB_INVALID_CONFIG';
      throw e;
    }
    if (!configPath) {
      const e = new Error(ERR.CONFIG_IO);
      e.code = ERR.CONFIG_IO;
      throw e;
    }
    const written = configStore.replaceIndexers(configPath, p.indexers);
    cache.clear(); // 配置变化后旧结果不再可信
    return { version: written.version, indexers: written.indexers.map((x) => Object.assign({}, x)) };
  }

  /** 供设置面板对单条做局部更新（读-合并-写，不清空既有键）。 */
  function updateIndexer(id, patch) {
    if (!configPath) {
      const e = new Error(ERR.CONFIG_IO);
      e.code = ERR.CONFIG_IO;
      throw e;
    }
    const r = configStore.updateIndexer(configPath, id, patch);
    if (!r) {
      const e = new Error('TORZNAB_NOT_FOUND');
      e.code = 'TORZNAB_NOT_FOUND';
      throw e;
    }
    cache.clear();
    return r.indexer;
  }

  function enabledIndexers(cfg) {
    return (cfg.indexers || []).filter((x) => x && x.enabled === true && typeof x.url === 'string' && x.url.trim());
  }

  async function search(input) {
    const q = typeof (input || {}).query === 'string' ? input.query.trim() : '';
    if (!q) return { ok: false, error: ERR.INVALID_QUERY };

    const key = q.toLowerCase();
    const hit = cache.get(key);
    const t = now();
    if (hit && t - hit.ts < cacheTtlMs) {
      return { ok: true, data: Object.assign({}, hit.data, { cached: true }) };
    }

    const cfg = readConfig();
    const idxs = enabledIndexers(cfg);
    if (!idxs.length) return { ok: false, error: ERR.NO_INDEXERS };

    if (t - lastRequestAt < minIntervalMs) {
      return { ok: false, error: ERR.RATE_LIMITED };
    }
    lastRequestAt = t;

    try {
      const r = await torznabClient.searchAll(idxs, q, Object.assign({}, o.clientOpts || {}, { logger: log }));
      const data = {
        query: q,
        results: r.results,
        errors: r.errors,
        stats: r.stats,
        cached: false,
      };
      cacheSet(key, { ts: now(), data });
      return { ok: true, data };
    } catch (err) {
      log('torznab search failed: ' + ((err && err.code) || 'INTERNAL'));
      return { ok: false, error: ERR.INTERNAL };
    }
  }

  function clearCache() { cache.clear(); }

  return {
    ERR,
    CACHE_TTL_MS,
    MIN_INTERVAL_MS,
    getConfig,
    setConfig,
    updateIndexer,
    search,
    clearCache,
    _cacheSize: () => cache.size,
    _configPath: configPath,
  };
}

module.exports = {
  createTorznabService,
  CACHE_TTL_MS,
  MIN_INTERVAL_MS,
  MAX_CACHE_ENTRIES,
  ERR,
};
