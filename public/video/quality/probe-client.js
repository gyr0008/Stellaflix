/*
 * Stellaflix 影视模块 — 渲染层质量探测客户端（「视频功能深度改革」方向 A · Batch A3）
 * ----------------------------------------------------------------------------
 * 合规定位（不可协商）：只服务于「用户已自行导入 / 已获授权」的直链，做展示与排序参考；
 *   不参与自动选源，不罗列、不推荐、不索引任何站点（对齐 README / PRIVACY / NOTICE）。
 *
 * 职责：在主进程 desktop/quality/probe-service.js（缓存/TTL/全局限流/日志净化）之上，
 *   补一层「会话级队列 + 并发上限 + 超时 + 指数退避 + 本地缓存读取 + 页面隐藏暂停」。
 *   主进程仍持有唯一探测闸门（ffprobe MAX_CONCURRENT_PROBES=3 + 同 input inflight 去重），
 *   本模块不重复实现全局并发，只做渲染侧的礼貌调度。
 *
 * 零构建依赖：原生 JS、IIFE 挂 SFV.*，加载顺序在 public/index.html 的 SFV_SCRIPTS 中声明。
 * 接口形态（对齐上游设计 §3.2）：
 *   - 经 window.stellaflixVideo.quality.probe 走 IPC（preload 白名单，主进程固定错误码）；
 *   - probe(input) → Promise<{ ok:true, data:{evidence,source,probedAt} }
 *                          | { ok:false, error:{code,message} }>；
 *   - 失败降级永不阻塞调用方（探针失败只是没有实测标，面板继续走文本标签）。
 *
 * 已知边界（本批登记，不在渲染层解决）：
 *   ① 输入为 http(s) 直链才允许探测；空串 / '-' 开头（防选项注入）直接 INVALID_INPUT；
 *   ② 会话内存缓存只在本页生效，跨会话磁盘缓存由主进程负责（命中时 IPC 直接返回 source='cache'）；
 *   ③ 页面隐藏只暂停「派发」，已在途请求不主动 abort（主进程超时兜底），避免半途占用槽位。
 */
(function (global) {
  'use strict';

  var SFV = (global.StellaflixVideo = global.StellaflixVideo || {});
  if (SFV.probeClient) return; // 幂等

  /* ------------------------------------------------------------------
   * 常量
   * ------------------------------------------------------------------ */

  var CODES = Object.freeze({
    INVALID_INPUT: 'PROBE_INVALID_INPUT',
    DISABLED: 'PROBE_DISABLED',
    NOT_FOUND: 'FFPROBE_NOT_FOUND',
    TIMEOUT: 'FFPROBE_TIMEOUT',
    JSON: 'FFPROBE_JSON',
    EXIT: 'FFPROBE_EXIT',
    ERROR: 'FFPROBE_ERROR',
    IPC: 'QUALITY_PROBE_INTERNAL',
    UNKNOWN: 'QUALITY_PROBE_ERROR'
  });

  // 可重试码：超时 / 通用内核错误视为瞬时；缺文件、禁用、非法输入、解析失败不重试。
  var RETRYABLE = new Set([CODES.TIMEOUT, CODES.ERROR]);

  var KNOWN_CODES = new Set([
    CODES.INVALID_INPUT, CODES.DISABLED, CODES.NOT_FOUND, CODES.TIMEOUT,
    CODES.JSON, CODES.EXIT, CODES.ERROR, CODES.IPC, CODES.UNKNOWN
  ]);

  var DEFAULTS = Object.freeze({
    CONCURRENCY: 2,               // 会话并发上限（规格 §3.5：渲染层再叠一层 ≤2）
    TIMEOUT_MS: 8000,             // 单次传输超时（与 probeFast 默认一致）
    RETRIES: 2,                   // 额外重试次数（共 3 次尝试）
    BACKOFF_MS: [1000, 2000, 4000],
    CACHE_TTL_MS: 7 * 24 * 60 * 60 * 1000,
    NEGATIVE_TTL_MS: 30 * 60 * 1000,
    MEMORY_CACHE_LIMIT: 200
  });

  /* ------------------------------------------------------------------
   * 工具
   * ------------------------------------------------------------------ */

  function asPositiveInt(v, d) {
    var n = Number(v);
    if (!isFinite(n) || Math.floor(n) !== n || n <= 0) return d;
    return n;
  }

  function normalizeInput(input) {
    return String(input == null ? '' : input).trim();
  }

  function knownOrUnknown(code) {
    return KNOWN_CODES.has(code) ? code : CODES.UNKNOWN;
  }

  /** 把 transport 的各种返回形态收敛为 {ok:true,data} / {ok:false,error:{code,message}} */
  function normalizeResult(res) {
    if (res && typeof res === 'object') {
      if (res.ok === true) {
        return { ok: true, data: res.data };
      }
      var e = res.error;
      if (typeof e === 'string') {
        return { ok: false, error: { code: knownOrUnknown(e), message: e } };
      }
      if (e && typeof e === 'object' && typeof e.code === 'string') {
        return { ok: false, error: { code: knownOrUnknown(e.code), message: String(e.message || e.code) } };
      }
      if (typeof res.code === 'string') {
        return { ok: false, error: { code: knownOrUnknown(res.code), message: String(res.message || res.code) } };
      }
    }
    return { ok: false, error: { code: CODES.IPC, message: 'quality probe transport failed' } };
  }

  /* ------------------------------------------------------------------
   * 客户端
   * ------------------------------------------------------------------ */

  /**
   * @param {Object} options
   *   transport   注入式传输函数 (input)=>Promise；缺省走 window.stellaflixVideo.quality.probe
   *   concurrency 会话并发上限（默认 2）
   *   timeoutMs   单次传输超时（默认 8000）
   *   retries     额外重试次数（默认 2）
   *   backoffMs   退避序列（默认 [1000,2000,4000]）
   *   persistent  可选持久化适配器 {get(key), set(key,value)}（会话内已过期的补充读取）
   *   cacheTtlMs / negativeTtlMs / memoryCacheLimit 缓存参数
   */
  function createProbeClient(options) {
    var opts = options || {};
    var transport = typeof opts.transport === 'function' ? opts.transport : defaultTransport;
    var concurrency = asPositiveInt(opts.concurrency, DEFAULTS.CONCURRENCY);
    var timeoutMs = asPositiveInt(opts.timeoutMs, DEFAULTS.TIMEOUT_MS);
    var retries = (typeof opts.retries === 'number' && opts.retries >= 0) ? Math.floor(opts.retries) : DEFAULTS.RETRIES;
    var backoffMs = (Array.isArray(opts.backoffMs) && opts.backoffMs.length
      ? opts.backoffMs.map(Number).filter(function (n) { return isFinite(n) && n >= 0; })
      : DEFAULTS.BACKOFF_MS.slice());
    var persistent = (opts.persistent
      && typeof opts.persistent.get === 'function'
      && typeof opts.persistent.set === 'function') ? opts.persistent : null;
    var cacheTtlMs = asPositiveInt(opts.cacheTtlMs, DEFAULTS.CACHE_TTL_MS);
    var negativeTtlMs = asPositiveInt(opts.negativeTtlMs, DEFAULTS.NEGATIVE_TTL_MS);
    var memLimit = asPositiveInt(opts.memoryCacheLimit, DEFAULTS.MEMORY_CACHE_LIMIT);

    var state = {
      queue: [],
      active: 0,
      inflight: new Map(),   // key -> Promise（同 input 去重）
      mem: new Map(),        // key -> {value, at}（插入序即最旧在前）
      userPaused: false,
      hidden: false,
      closed: false
    };

    var doc = global.document || null;
    var onVisibility = function () {
      if (!doc) return;
      try { state.hidden = doc.visibilityState === 'hidden'; } catch (e) { /* 无 visibilityState 视同可见 */ }
    };
    if (doc && typeof doc.addEventListener === 'function') {
      try { doc.addEventListener('visibilitychange', onVisibility); } catch (e) { /* 忽略 */ }
    }

    function paused() { return state.closed || state.userPaused || state.hidden; }

    /** 默认传输：经 preload 白名单走 IPC；桥缺失时返回固定 INTERNAL，不抛错、不泄露 */
    function defaultTransport(input) {
      var bridge = global.stellaflixVideo;
      if (!bridge || !bridge.quality || typeof bridge.quality.probe !== 'function') {
        return Promise.resolve({ ok: false, error: { code: CODES.IPC, message: 'quality bridge unavailable' } });
      }
      var p;
      try { p = bridge.quality.probe(input); } catch (e) { return Promise.resolve({ ok: false, error: normalizeResult(e) }); }
      return Promise.resolve(p).catch(function (e) { return normalizeResult(e); });
    }

    function cloneResult(r) {
      if (!r || r.ok !== true) {
        return { ok: false, error: { code: r.error.code, message: r.error.message } };
      }
      return { ok: true, data: r.data };
    }

    function cacheFresh(entry, now) {
      if (!entry || typeof entry.at !== 'number') return false;
      var ttl = entry.value && entry.value.ok ? cacheTtlMs : negativeTtlMs;
      return now - entry.at <= ttl;
    }

    function cacheGet(key) {
      var now = Date.now();
      var m = state.mem.get(key);
      if (m && cacheFresh(m, now)) return m.value;
      if (m) state.mem.delete(key);
      if (persistent) {
        try {
          var v = persistent.get(key);
          if (v && v.__sfvProbeCache === 1 && cacheFresh({ value: v.value, at: v.at }, now)) {
            state.mem.set(key, { value: v.value, at: v.at });
            return v.value;
          }
        } catch (e) { /* 持久化不可用即退化为纯内存 */ }
      }
      return null;
    }

    function cacheSet(key, value) {
      var now = Date.now();
      state.mem.set(key, { value: value, at: now });
      // Map 插入序淘汰最旧
      while (state.mem.size > memLimit) {
        var oldest = state.mem.keys().next();
        if (oldest.done) break;
        state.mem.delete(oldest.value);
      }
      if (persistent) {
        try { persistent.set(key, { __sfvProbeCache: 1, value: value, at: now }); } catch (e) { /* 同上 */ }
      }
    }

    function wait(ms) {
      return new Promise(function (resolve) { setTimeout(resolve, ms); });
    }

    /** 单次传输 + 超时护栏；超时以哨兵对象拒绝，统一映射为 FFPROBE_TIMEOUT */
    function withTimeout(promise, ms) {
      return new Promise(function (resolve, reject) {
        var done = false;
        var timer = setTimeout(function () {
          if (done) return;
          done = true;
          reject({ __sfvProbeTimeout: true });
        }, ms);
        Promise.resolve(promise).then(function (v) {
          if (done) return;
          done = true; clearTimeout(timer); resolve(v);
        }, function (e) {
          if (done) return;
          done = true; clearTimeout(timer); reject(e);
        });
      });
    }

    function backoffFor(attempt) {
      if (!backoffMs.length) return 0;
      return backoffMs[Math.min(attempt, backoffMs.length - 1)];
    }

    function runTask(task) {
      var attempt = 0;
      function doAttempt() {
        return withTimeout(transport(task.input), timeoutMs).then(function (res) {
          var norm = normalizeResult(res);
          if (norm.ok) { cacheSet(task.key, norm); return norm; }
          if (attempt < retries && RETRYABLE.has(norm.error.code)) {
            attempt += 1;
            return wait(backoffFor(attempt - 1)).then(doAttempt);
          }
          cacheSet(task.key, norm);
          return norm;
        }, function (e) {
          var err = (e && e.__sfvProbeTimeout)
            ? { code: CODES.TIMEOUT, message: 'quality probe timeout' }
            : normalizeResult(e).error;
          if (attempt < retries && RETRYABLE.has(err.code)) {
            attempt += 1;
            return wait(backoffFor(attempt - 1)).then(doAttempt);
          }
          var norm = { ok: false, error: err };
          cacheSet(task.key, norm);
          return norm;
        });
      }
      return doAttempt();
    }

    function drain() {
      if (paused()) return;
      while (state.active < concurrency && state.queue.length) {
        var task = state.queue.shift();
        state.active += 1;
        runTask(task).then(function (result) {
          try { task.resolve(result); } catch (e) { /* 调用方已放弃时忽略 */ }
          state.active -= 1;
          drain();
        }, function (result) {
          try { task.resolve(result); } catch (e) { /* 同上 */ }
          state.active -= 1;
          drain();
        });
      }
    }

    /**
     * 探测一个 http(s) 直链。并发/退避/缓存/超时全部在此收口。
     * @returns {Promise<{ok:true,data:{evidence,source,probedAt}}|{ok:false,error:{code,message}}>}
     */
    function probe(input) {
      var normalized = normalizeInput(input);
      if (!normalized || normalized.charAt(0) === '-') {
        return Promise.resolve({ ok: false, error: { code: CODES.INVALID_INPUT, message: 'invalid probe input' } });
      }
      var hit = cacheGet(normalized);
      if (hit) return Promise.resolve(cloneResult(hit));

      if (state.inflight.has(normalized)) return state.inflight.get(normalized);

      var p = new Promise(function (resolve) {
        state.queue.push({ input: normalized, key: normalized, resolve: resolve });
        drain();
      });
      state.inflight.set(normalized, p);
      var cleanup = function () {
        if (state.inflight.get(normalized) === p) state.inflight.delete(normalized);
      };
      p.then(cleanup, cleanup);
      return p;
    }

    function setPaused(on) { state.userPaused = !!on; if (!state.userPaused) drain(); }
    function isPaused() { return paused(); }

    function clearCache() {
      state.mem.clear();
      // persistent 不提供逐条清理接口时由调用方自行处理（本批不做全量清盘）
    }

    function stats() {
      return {
        queued: state.queue.length,
        active: state.active,
        inflight: state.inflight.size,
        cached: state.mem.size,
        paused: paused()
      };
    }

    function dispose() {
      state.closed = true;
      // 清空积压任务：显式以 INTERNAL 收尾，避免调用方无限等待
      var pendingTasks = state.queue.splice(0, state.queue.length);
      pendingTasks.forEach(function (t) {
        try {
          t.resolve({ ok: false, error: { code: CODES.IPC, message: 'quality probe client disposed' } });
        } catch (e) { /* 调用方已放弃时忽略 */ }
      });
      if (doc && typeof doc.removeEventListener === 'function') {
        try { doc.removeEventListener('visibilitychange', onVisibility); } catch (e) { /* 忽略 */ }
      }
    }

    return {
      probe: probe,
      setPaused: setPaused,
      isPaused: isPaused,
      clearCache: clearCache,
      stats: stats,
      dispose: dispose,
      codes: CODES
    };
  }

  /* ------------------------------------------------------------------
   * 默认单例（绑定 preload 桥；缺桥时返回 INTERNAL，绝不抛错）
   * ------------------------------------------------------------------ */

  var _defaultClient = null;
  function getDefaultClient() {
    if (!_defaultClient) _defaultClient = createProbeClient({});
    return _defaultClient;
  }

  function defaultBridgeAvailable() {
    var bridge = global.stellaflixVideo;
    return !!(bridge && bridge.quality && typeof bridge.quality.probe === 'function');
  }

  var api = Object.freeze({
    CODES: CODES,
    RETRYABLE: Object.freeze(Array.from(RETRYABLE)),
    DEFAULTS: DEFAULTS,
    createProbeClient: createProbeClient,
    getDefaultClient: getDefaultClient,
    defaultBridgeAvailable: defaultBridgeAvailable
  });

  SFV.probeClient = api;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = SFV.probeClient;
  }

})(typeof window !== 'undefined' ? window : this);
