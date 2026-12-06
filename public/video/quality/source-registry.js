/*
 * Stellaflix 影视模块 — 源注册表（「视频功能深度改革」方向 A · Batch A6）
 * ----------------------------------------------------------------------------
 * 合规定位（不可协商）：本模块只是「投影视图」，只索引用户已自行导入 / 已获授权的
 *   片源；不预置、不罗列、不推荐任何站点（对齐 README / PRIVACY / NOTICE）。
 *
 * 为什么是投影而不是迁移（上游设计 §3.3）：
 *   sources-core.normalizeSource 是白名单式重建对象，只保留 id/name/api/enabled/
 *   addedAt/mirrors（drpy 再补 type/drpyModule）。任何新字段（priority/weight）
 *   塞回既有源对象都会在下次 updateSource 时被抹掉。因此本模块另存一份轻量索引，
 *   不改动各原 store 的存储结构，写回仍走各自原 store：
 *     - CMS / drpy：SFV.sources.setEnabled(id, on)（sources-core.js）
 *     - Kazumi：    SFV.kazumi.setEnabled(ruleName, on)（kazumi-bridge.js）
 *   注册表自身仅持久化 priority 与跨源启用覆盖（原 store 不可用时的兜底）。
 *
 * 零构建依赖：原生 JS、IIFE 挂 SFV.sourceRegistry；纯 localStorage + 各 store 快照，
 *   无 DOM、无网络、无 Electron，可被 node:test + vm 直接载入。
 *
 * 聚合来源（惰性读取，每次 list() 现场投影，天然跟随各 store 增删）：
 *   - CMS10 / drpy：SFV.sources.getSources()
 *   - Kazumi 规则： SFV.kazumi.listRules()
 *   - 授权协议源：  已 defer（本期不接入），id 前缀 proto: 预留
 */
(function (global) {
  'use strict';

  var SFV = (global.StellaflixVideo = global.StellaflixVideo || {});
  if (SFV.sourceRegistry) return; // 幂等

  var NS = 'source-registry';
  var STORAGE_KEY = 'stellaflix-video-source-registry-v1'; // 上游设计 §3.3 指定 key
  var DEFAULT_PRIORITY = 50;
  var PRIORITY_MIN = 0;
  var PRIORITY_MAX = 100;

  var KINDS = Object.freeze(['cms', 'kazumi', 'drpy', 'emby', 'jellyfin', 'alist', 'aliyun', 'webdav']);
  var KIND_LABELS = Object.freeze({
    cms: 'CMS10',
    kazumi: 'Kazumi 规则',
    drpy: 'T4 规则模块',
    emby: 'Emby',
    jellyfin: 'Jellyfin',
    alist: 'AList',
    aliyun: '阿里云盘',
    webdav: 'WebDAV'
  });

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  function readJSON(key, fallback) {
    try {
      var raw = global.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function writeJSON(key, val) {
    try {
      global.localStorage.setItem(key, JSON.stringify(val));
      return true;
    } catch (e) {
      return false;
    }
  }

  /* ------------------------------------------------------------------
   * 优先级归一：仅接受有限非负数（数字或纯数字字符串），整数化并收敛到 0..100。
   * 拒绝 null / true / '' / 负数 / NaN / 非数字字符串（避免 "空值变 0" 的静默污染）。
   * ------------------------------------------------------------------ */
  function normalizePriority(p) {
    if (p === null || p === undefined || typeof p === 'boolean') return null;
    var n = (typeof p === 'number') ? p
      : ((typeof p === 'string' && /^\s*\d+(?:\.\d+)?\s*$/.test(p)) ? Number(p) : NaN);
    if (!isFinite(n) || n < 0) return null;
    n = Math.round(n);
    if (n > PRIORITY_MAX) n = PRIORITY_MAX;
    return n;
  }

  /* ------------------------------------------------------------------
   * 持久化状态（仅 priority + 启用覆盖；绝不落源对象本体）
   * ------------------------------------------------------------------ */

  function defaultState() {
    return { v: 1, priorities: {}, overrides: {} };
  }

  function loadState() {
    var fallback = defaultState();
    var obj = readJSON(STORAGE_KEY, null);
    if (!obj || typeof obj !== 'object') return fallback;
    var out = defaultState();
    if (obj.priorities && typeof obj.priorities === 'object') {
      for (var k in obj.priorities) {
        if (!hasOwn(obj.priorities, k)) continue;
        var n = normalizePriority(obj.priorities[k]);
        if (n != null) out.priorities[k] = n;
      }
    }
    if (obj.overrides && typeof obj.overrides === 'object') {
      for (var k2 in obj.overrides) {
        if (!hasOwn(obj.overrides, k2)) continue;
        if (typeof obj.overrides[k2] === 'boolean') out.overrides[k2] = obj.overrides[k2];
      }
    }
    return out;
  }

  var _state = loadState();
  var _subs = new Set();

  function persist() {
    writeJSON(STORAGE_KEY, {
      v: 1,
      priorities: _state.priorities,
      overrides: _state.overrides
    });
  }

  function emit() {
    var snapshot = list();
    _subs.forEach(function (cb) {
      try { cb(snapshot); } catch (e) { /* 单个订阅者异常不得影响其它订阅者 */ }
    });
  }

  /* ------------------------------------------------------------------
   * 原始单元采集（投影来源，每次现场读取）
   * ------------------------------------------------------------------ */

  function collectRaw() {
    var raw = [];

    // CMS10 / T4(drpy)：同属 SFV.sources 的存储，按 type 区分 kind
    try {
      var sources = (SFV.sources && typeof SFV.sources.getSources === 'function')
        ? (SFV.sources.getSources() || []) : [];
      for (var i = 0; i < sources.length; i++) {
        var s = sources[i];
        if (!s || !s.id) continue;
        var isDrpy = s.type === 'drpy';
        raw.push({
          id: isDrpy ? ('drpy:' + (s.drpyModule || s.id)) : ('cms:' + s.id),
          kind: isDrpy ? 'drpy' : 'cms',
          name: s.name || s.api || s.id,
          enabled: !!s.enabled,
          createdAt: Number(s.addedAt) || 0,
          refId: String(s.id)
        });
      }
    } catch (e) { /* 源存储不可用：跳过该来源，不影响其它来源 */ }

    // Kazumi 规则：listRules 内部会 getManager()，引擎未加载时抛错 → 安全降级
    try {
      if (SFV.kazumi && typeof SFV.kazumi.listRules === 'function') {
        var rules = SFV.kazumi.listRules() || [];
        for (var j = 0; j < rules.length; j++) {
          var r = rules[j];
          if (!r || !r.name) continue;
          raw.push({
            id: 'kazumi:' + r.name,
            kind: 'kazumi',
            name: r.name,
            enabled: r.enabled !== false,
            createdAt: 0,
            refId: String(r.name)
          });
        }
      }
    } catch (e) { /* Kazumi 引擎未加载 / localStorage 异常：跳过 */ }

    return raw;
  }

  function findRawEntry(id) {
    var all = collectRaw();
    for (var i = 0; i < all.length; i++) {
      if (all[i].id === id) return all[i];
    }
    return null;
  }

  function project(raw) {
    var enabled = hasOwn(_state.overrides, raw.id) ? _state.overrides[raw.id] : raw.enabled;
    var priority = hasOwn(_state.priorities, raw.id) ? _state.priorities[raw.id] : DEFAULT_PRIORITY;
    return {
      id: raw.id,
      kind: raw.kind,
      name: raw.name,
      enabled: !!enabled,
      priority: priority,
      refId: raw.refId,
      createdAt: raw.createdAt || 0
    };
  }

  /* ------------------------------------------------------------------
   * 公开 API
   * ------------------------------------------------------------------ */

  /** 聚合视图：按 priority 降序、createdAt 升序、id 升序稳定排序。返回副本。 */
  function list() {
    return collectRaw().map(project).sort(function (a, b) {
      if (b.priority !== a.priority) return b.priority - a.priority;
      if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
      return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0);
    });
  }

  function get(id) {
    var e = findRawEntry(id);
    return e ? project(e) : null;
  }

  /**
   * 启用 / 禁用：先写回各自原 store（CMS/drpy → sources.setEnabled；Kazumi → kazumi.setEnabled）。
   * 写回**成功**即删除该 id 的投影覆盖（让注册表始终跟随原 store，避免两个面板显示相反状态）；
   * 仅当写回失败 / store 不可用时保留覆盖作为兜底。id 不存在返回 false。
   */
  function setEnabled(id, on) {
    var e = findRawEntry(id);
    if (!e) return false;
    var next = !!on;
    var wrote = false;
    try {
      if ((e.kind === 'cms' || e.kind === 'drpy') && SFV.sources && typeof SFV.sources.setEnabled === 'function') {
        var res = SFV.sources.setEnabled(e.refId, next);
        wrote = !!(res && res.ok);
      } else if (e.kind === 'kazumi' && SFV.kazumi && typeof SFV.kazumi.setEnabled === 'function') {
        SFV.kazumi.setEnabled(e.refId, next);
        wrote = true;
      }
    } catch (err) { wrote = false; /* store 抛错：走投影兜底 */ }
    if (wrote) delete _state.overrides[id];
    else _state.overrides[id] = next;
    persist();
    emit();
    return true;
  }

  /** 设置优先级（0..100 整数；越界收敛，非法拒绝）。返回是否写入成功。 */
  function setPriority(id, p) {
    var e = findRawEntry(id);
    if (!e) return false;
    var n = normalizePriority(p);
    if (n == null) return false;
    _state.priorities[id] = n;
    persist();
    emit();
    return true;
  }

  /** 恢复默认优先级（从投影中移除该条）。 */
  function resetPriority(id) {
    if (!findRawEntry(id)) return false;
    delete _state.priorities[id];
    persist();
    emit();
    return true;
  }

  /** 订阅变更；返回取消订阅函数。回调收到当前 list() 快照。 */
  function subscribe(cb) {
    if (typeof cb !== 'function') return function () {};
    _subs.add(cb);
    return function () { _subs.delete(cb); };
  }

  /** 外部 store 发生变化（导入 / 删除源、切换规则）后手动刷新投影并通知订阅者。 */
  function refresh() {
    emit();
  }

  /** 只读快照：便于测试与诊断（不经订阅）。 */
  function debugState() {
    return {
      key: STORAGE_KEY,
      priorities: Object.assign({}, _state.priorities),
      overrides: Object.assign({}, _state.overrides),
      entries: list().length
    };
  }

  var api = Object.freeze({
    NS: NS,
    STORAGE_KEY: STORAGE_KEY,
    DEFAULT_PRIORITY: DEFAULT_PRIORITY,
    PRIORITY_MIN: PRIORITY_MIN,
    PRIORITY_MAX: PRIORITY_MAX,
    KINDS: KINDS,
    KIND_LABELS: KIND_LABELS,
    list: list,
    get: get,
    setEnabled: setEnabled,
    setPriority: setPriority,
    resetPriority: resetPriority,
    subscribe: subscribe,
    refresh: refresh,
    debugState: debugState,
    normalizePriority: normalizePriority
  });

  SFV.sourceRegistry = api;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = SFV.sourceRegistry;
  }
})(typeof window !== 'undefined' ? window : this);
