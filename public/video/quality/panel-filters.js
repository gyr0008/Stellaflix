/*
 * Stellaflix 影视模块 — 片源面板质量过滤/排序谓词（「视频功能深度改革」方向 A · Batch A4）
 * ----------------------------------------------------------------------------
 * 合规定位（不可协商）：只服务于「用户已自行导入 / 已获授权」的片源，做展示与筛选参考；
 *   不参与自动选源，不罗列、不推荐、不索引任何站点或聚合源（对齐 README / PRIVACY / NOTICE）。
 *
 * 职责单一（纯函数，零 DOM、零网络、零副作用，node:test + vm 可直接载入）：
 *   1. badgeModel：把候选 enrich 产出的大写字段（resolutionClass / sourceQuality /
 *      bitrateKbps / hdr / dolbyVision / containerFormat）收敛成「主标签 + 副标 + 证据模式」，
 *      供 source-picker 渲染。铁律不变：无事实不渲染、绝不出现「未知」。
 *      文本档位（qualityCore.resolutionClassFromText 兜底）与实测徽章用 mode 区分视觉。
 *   2. 过滤谓词：minResolutionClass（用 resolutionRank 比较）+ 来源站白/黑名单
 *      （includeSourceIds / excludeSourceIds，作用于候选 sourceKey，如 'cms:1'）。
 *      ★ 未知/无证据条目默认【放行】，避免误伤（UI 有同口径说明）。
 *   3. 排序融合：仅作辅助权重——只有带 probe/manifest 证据的候选才参与重排；
 *      无任何新字段时返回原顺序（既有同分次序夹具语义不被改变）。
 *   4. 来源类别识别：CMS / Kazumi / drpy（drpy 是 CMS 单元里 type==='drpy' 的源，
 *      需经 ctx.refsByKey 拿到源记录才能识别——单看候选体会被误判为 cms）。
 *
 * 上游设计：docs/superpowers/specs/2026-12-06-hd-source-quality-framework-spike.md §3.6/§4.2、
 *   §5 M4；纯函数口径复用 public/video/quality/quality-core.js（A1），本模块不复制词表。
 */
(function (global) {
  'use strict';

  var SFV = (global.StellaflixVideo = global.StellaflixVideo || {});
  if (SFV.panelFilters) return; // 幂等

  // A1 纯函数（index.html 中先于本模块加载）；缺席时下方本地兜底表保证仍可载入，
  // 但分辨率推断/比较会退化为「只认显式档位」，绝不臆造。
  var QC = SFV.qualityCore || null;

  /* ------------------------------------------------------------------
   * 常量
   * ------------------------------------------------------------------ */

  // 与 quality-core RESOLUTION_CLASSES 同序（兜底副本，避免模块单独加载时无口径）。
  var RESOLUTION_CLASSES = (QC && Array.isArray(QC.RESOLUTION_CLASSES))
    ? QC.RESOLUTION_CLASSES.slice()
    : ['SD', '720P', '1080P', '2K', '1440P', '4K'];

  var RESOLUTION_RANKS = {};
  if (QC && QC.RESOLUTION_RANKS) {
    for (var k0 in QC.RESOLUTION_RANKS) {
      if (Object.prototype.hasOwnProperty.call(QC.RESOLUTION_RANKS, k0)) {
        RESOLUTION_RANKS[k0] = QC.RESOLUTION_RANKS[k0];
      }
    }
  } else {
    RESOLUTION_RANKS['SD'] = 0; RESOLUTION_RANKS['720P'] = 1; RESOLUTION_RANKS['1080P'] = 2;
    RESOLUTION_RANKS['2K'] = 3; RESOLUTION_RANKS['1440P'] = 4; RESOLUTION_RANKS['4K'] = 5;
  }

  var CONFIDENCE_RANK = Object.freeze({ text: 0, manifest: 1, probe: 2 });

  var SOURCE_KINDS = Object.freeze(['cms', 'kazumi', 'drpy', 'torznab']);
  var SOURCE_KIND_LABELS = Object.freeze({ cms: 'CMS', kazumi: 'Kazumi', drpy: 'drpy', torznab: '种子' });

  /* ------------------------------------------------------------------
   * 工具
   * ------------------------------------------------------------------ */

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  /** 归一为已知分辨率档；非法/未收录一律返回 null（视为未知，调用方默认放行）。 */
  function normalizeClass(v) {
    if (typeof v !== 'string') return null;
    var s = v.trim();
    if (!s) return null;
    for (var i = 0; i < RESOLUTION_CLASSES.length; i++) {
      if (RESOLUTION_CLASSES[i] === s) return s;
    }
    return null;
  }

  function rank(cls) {
    var c = normalizeClass(cls);
    return c == null ? -1 : RESOLUTION_RANKS[c];
  }

  function asArray(v) {
    return Array.isArray(v) ? v : [];
  }

  function isProbeLike(c) {
    var sq = c && c.sourceQuality;
    return !!(sq && typeof sq === 'object' &&
      (sq.confidence === 'probe' || sq.confidence === 'manifest'));
  }

  /* ------------------------------------------------------------------
   * 1. 分辨率档位（含文本兜底）
   * ------------------------------------------------------------------ */

  /**
   * 候选的有效清晰度档：显式档位（probe/manifest 产出）优先；缺失时才用文本兜底。
   * 返回 null 表示「未知」——调用方必须按放行处理（不误伤）。
   */
  function effectiveResolutionClass(c) {
    if (!c || typeof c !== 'object') return null;
    var explicit = normalizeClass(c.resolutionClass);
    if (explicit) return explicit;
    if (QC && typeof QC.resolutionClassFromText === 'function') {
      var parts = [c.quality, c.title, c.label, c.sub].filter(function (x) {
        return typeof x === 'string' && x;
      });
      if (!parts.length) return null;
      try {
        return normalizeClass(QC.resolutionClassFromText(parts.join(' ')));
      } catch (e) {
        return null;
      }
    }
    return null;
  }

  /**
   * 最低清晰度过滤谓词（纯排除语义）：
   *   - minClass 为空/非法 → 恒真（不限）；
   *   - 候选档位未知（含只有文本噪声、探测失败 FFPROBE_NOT_FOUND 后无字段）→ 放行；
   *   - 否则 rank(候选) >= rank(min) 才保留。
   * 注意 2K(DCI, rank 3) < 1440P(消费级 QHD, rank 4)，与 quality-core 全序一致。
   */
  function passesMinResolution(c, minClass) {
    var min = normalizeClass(minClass);
    if (!min) return true;
    var cls = effectiveResolutionClass(c);
    if (!cls) return true; // 未知默认放行（注释 + 面板 UI 说明同口径）
    return rank(cls) >= rank(min);
  }

  /* ------------------------------------------------------------------
   * 2. 来源站类别
   * ------------------------------------------------------------------ */

  /**
   * 识别来源类别：'cms' | 'kazumi' | 'drpy' | 'unknown'。
   * @param {Object} c    候选（kind / sourceKey / _ref / siteKind 覆盖）
   * @param {Object} [ref] 该候选所属源单元 ref（collectSourceUnits 的 u.ref）；
   *                       drpy 源在候选面上与 cms 无法区分，必须靠 ref.type==='drpy' 识别。
   */
  function sourceSiteKind(c, ref) {
    if (!c || typeof c !== 'object') return 'unknown';
    if (c.siteKind === 'cms' || c.siteKind === 'kazumi' ||
        c.siteKind === 'drpy' || c.siteKind === 'torznab') return c.siteKind;
    var key = typeof c.sourceKey === 'string' ? c.sourceKey : '';
    if (c.kind === 'kazumi' || /^kazumi:/.test(key)) return 'kazumi';
    if (c.kind === 'torznab' || /^torznab/.test(key)) return 'torznab';
    var r = ref || c.sourceRef || c._ref;
    if (r && typeof r === 'object') {
      if (r.type === 'drpy' || r.sourceType === 'drpy' || r.drpyModule) return 'drpy';
    }
    if (c.sourceType === 'drpy' || c.drpyModule || /^drpy:/.test(key)) return 'drpy';
    if (c.kind === 'cms' || /^cms:/.test(key)) return 'cms';
    return 'unknown';
  }

  function sourceSiteLabel(kind) {
    return SOURCE_KIND_LABELS[kind] || '';
  }

  /**
   * 来源站白/黑名单谓词（作用于候选 sourceKey）：
   *   includeSourceIds 非空 = 白名单（仅保留其中）；excludeSourceIds 命中即隐藏。
   * 缺 sourceKey 的候选在白名单模式下会被排除（无法确认归属），文档化行为。
   */
  function matchesSourceSites(c, state) {
    var st = state || {};
    var inc = asArray(st.includeSourceIds);
    var exc = asArray(st.excludeSourceIds);
    if (!inc.length && !exc.length) return true;
    var key = (c && typeof c.sourceKey === 'string') ? c.sourceKey : '';
    if (inc.length && inc.indexOf(key) < 0) return false;
    if (exc.length && exc.indexOf(key) >= 0) return false;
    return true;
  }

  /** 按类别归集候选的 sourceKey（去重，保持出现顺序），供筛选条渲染与批量切换。 */
  function collectSourceKeysByKind(cands, ctx) {
    var refs = (ctx && ctx.refsByKey) || {};
    var out = {};
    (cands || []).forEach(function (c) {
      var kind = sourceSiteKind(c, c && c.sourceKey ? refs[c.sourceKey] : null);
      if (kind === 'unknown') return;
      var key = (c && typeof c.sourceKey === 'string') ? c.sourceKey : '';
      if (!key) return;
      if (!out[kind]) out[kind] = [];
      if (out[kind].indexOf(key) < 0) out[kind].push(key);
    });
    return out;
  }

  /**
   * 切换某来源类别的显示开关（on=true 恢复，false 隐藏）。
   * 只操作 excludeSourceIds（隐藏即拉黑、恢复即移出）；includeSourceIds 为程序化白名单预留，
   * 隐藏时同步移出白名单，恢复时不自动加回（避免与用户手动白名单互相覆盖）。
   */
  function toggleSourceKind(state, kind, on, keysOfKind) {
    var st = state || {};
    var exc = asArray(st.excludeSourceIds).slice();
    var inc = asArray(st.includeSourceIds).slice();
    asArray(keysOfKind).forEach(function (k) {
      var i = exc.indexOf(k);
      if (!on) {
        if (i < 0) exc.push(k);
        var j = inc.indexOf(k);
        if (j >= 0) inc.splice(j, 1);
      } else if (i >= 0) {
        exc.splice(i, 1);
      }
    });
    st.excludeSourceIds = exc;
    st.includeSourceIds = inc;
    return st;
  }

  /** 类别是否处于「全部可见」状态（无排除且未被白名单收窄）。 */
  function isSourceKindOn(state, kind, keysOfKind) {
    var st = state || {};
    var exc = asArray(st.excludeSourceIds);
    var inc = asArray(st.includeSourceIds);
    var keys = asArray(keysOfKind);
    if (!keys.length) return false;
    var anyExcluded = keys.some(function (k) { return exc.indexOf(k) >= 0; });
    if (anyExcluded) return false;
    if (inc.length) {
      var anyIncluded = keys.some(function (k) { return inc.indexOf(k) >= 0; });
      if (!anyIncluded) return false;
    }
    return true;
  }

  /* ------------------------------------------------------------------
   * 3. 复合过滤 + 排序
   * ------------------------------------------------------------------ */

  /**
   * 应用面板过滤（清晰度 + 来源站），返回新数组（不改写入参）。
   * state 形态与 SearchFilterState 的 A4 扩展字段一致；缺省/null 字段一律不过滤。
   */
  function filterCandidates(list, state, ctx) {
    var st = state || {};
    var min = st.minResolutionClass;
    var inc = asArray(st.includeSourceIds);
    var exc = asArray(st.excludeSourceIds);
    var needRes = normalizeClass(min) != null;
    if (!needRes && !inc.length && !exc.length) return (list || []).slice();
    return (list || []).filter(function (c) {
      if (needRes && !passesMinResolution(c, min)) return false;
      if (!matchesSourceSites(c, st)) return false;
      return true;
    });
  }

  /** 仅 probe/manifest 证据参与排序得分；纯文本标签与无字段都返回 null（不参与重排）。 */
  function measuredScore(c) {
    var sq = c && c.sourceQuality;
    if (!sq || typeof sq !== 'object') return null;
    if (sq.confidence !== 'probe' && sq.confidence !== 'manifest') return null;
    if (sq.score == null || sq.score === '') return null; // 空分值视为无有效证据
    var s = Number(sq.score);
    return isFinite(s) ? s : null;
  }

  function confidenceRank(c) {
    var sq = c && c.sourceQuality;
    var cf = sq && sq.confidence;
    return hasOwn(CONFIDENCE_RANK, cf || '') ? CONFIDENCE_RANK[cf] : 0;
  }

  /**
   * 辅助排序比较器（仅辅助权重）：
   *   仅当任一方带 probe/manifest 证据时生效——有证据者按 score desc、confidence desc 排前；
   *   双方均无证据返回 0（完全退化既有插入顺序，既有同分夹具语义不变）。
   * 稳定由 sortCandidates 的下标兜底保证。
   */
  function compareCandidates(a, b) {
    var sa = measuredScore(a);
    var sb = measuredScore(b);
    if (sa == null && sb == null) return 0;
    if (sa == null) return 1;
    if (sb == null) return -1;
    if (sa !== sb) return sb - sa;
    var ra = confidenceRank(a);
    var rb = confidenceRank(b);
    if (ra !== rb) return rb - ra;
    return 0;
  }

  /** 稳定排序：同分保持原下标次序；无新字段时输出与输入同序。 */
  function sortCandidates(list) {
    var arr = (list || []).map(function (c, i) { return { c: c, i: i }; });
    arr.sort(function (x, y) {
      var d = compareCandidates(x.c, y.c);
      return d !== 0 ? d : (x.i - y.i);
    });
    return arr.map(function (x) { return x.c; });
  }

  /* ------------------------------------------------------------------
   * 4. 徽章模型（无事实不渲染、绝不出现「未知」）
   * ------------------------------------------------------------------ */

  function formatBitrate(kbps) {
    var n = Number(kbps);
    if (!isFinite(n) || n <= 0) return '';
    if (n >= 1000) return (n / 1000).toFixed(1) + 'Mbps';
    return String(Math.round(n)) + 'kbps';
  }

  /**
   * 候选 → 徽章模型。
   * @returns {{show:boolean, main:string|null, sub:string, mode:'probe'|'manifest'|'text'|null,
   *            siteKind:string}} show=false 时调用方不得渲染任何徽章节点。
   * 口径：
   *   - main 优先级：显式档位 > 文本推断档 > 旧 quality 标签 > HDR/DV 事实；
   *   - mode='probe'/'manifest' 仅当证据确实来自对应层级；其余一律 'text'（视觉弱化）；
   *   - sub 只在 probe/manifest 时给出（「实测/清单 · 码率 · HDR/DV · 封装」），文本档不给副标。
   */
  function badgeModel(c, ref) {
    if (!c || typeof c !== 'object') return { show: false, main: null, sub: '', mode: null, siteKind: 'unknown' };
    var sq = (c.sourceQuality && typeof c.sourceQuality === 'object') ? c.sourceQuality : null;
    var conf = (sq && (sq.confidence === 'probe' || sq.confidence === 'manifest')) ? sq.confidence : null;
    var cls = normalizeClass(c.resolutionClass);
    var textCls = cls ? null : effectiveResolutionClass(c);
    // 旧「事实标签」出口（c.quality：蓝光/HDR/枪版/TC…）是源方显式声明，优先于标题/备注的文本推断；
    // 仅当它为空白时才用文本推断档（避免备注里的「4K 预告」之类噪声盖掉真实标签）。
    var qualityTag = (typeof c.quality === 'string') ? c.quality.trim() : '';

    var main = null;
    var mode = null;
    if (cls) {
      main = cls;
      mode = conf || 'text';
    } else if (qualityTag) {
      main = qualityTag;
      mode = 'text';
    } else if (textCls) {
      main = textCls;
      mode = 'text';
    } else if (c.dolbyVision) {
      main = '杜比视界';
      mode = conf || 'text';
    } else if (c.hdr) {
      main = 'HDR';
      mode = conf || 'text';
    }

    var sub = '';
    if (main && (mode === 'probe' || mode === 'manifest')) {
      var parts = [mode === 'probe' ? '实测' : '清单'];
      var br = formatBitrate(c.bitrateKbps);
      if (br) parts.push(br);
      if (c.dolbyVision) parts.push('杜比视界');
      else if (c.hdr) parts.push('HDR');
      if (typeof c.containerFormat === 'string' && c.containerFormat) parts.push(c.containerFormat);
      sub = parts.join(' · ');
    }

    return {
      show: !!main,
      main: main,
      sub: sub,
      mode: mode,
      siteKind: sourceSiteKind(c, ref)
    };
  }

  /** 是否存在任一「面板筛选」维度（供 UI 决定是否高亮筛选条）。 */
  function hasActiveFilter(state) {
    var st = state || {};
    return normalizeClass(st.minResolutionClass) != null ||
      asArray(st.includeSourceIds).length > 0 ||
      asArray(st.excludeSourceIds).length > 0;
  }

  /* ------------------------------------------------------------------
   * 导出（冻结，避免外部写入破坏「同一输入多次调用结果一致」）
   * ------------------------------------------------------------------ */

  var api = Object.freeze({
    RESOLUTION_CLASSES: Object.freeze(RESOLUTION_CLASSES.slice()),
    RESOLUTION_RANKS: Object.freeze(Object.assign({}, RESOLUTION_RANKS)),
    SOURCE_KINDS: SOURCE_KINDS,
    SOURCE_KIND_LABELS: SOURCE_KIND_LABELS,
    normalizeClass: normalizeClass,
    effectiveResolutionClass: effectiveResolutionClass,
    passesMinResolution: passesMinResolution,
    sourceSiteKind: sourceSiteKind,
    sourceSiteLabel: sourceSiteLabel,
    matchesSourceSites: matchesSourceSites,
    collectSourceKeysByKind: collectSourceKeysByKind,
    toggleSourceKind: toggleSourceKind,
    isSourceKindOn: isSourceKindOn,
    filterCandidates: filterCandidates,
    measuredScore: measuredScore,
    compareCandidates: compareCandidates,
    sortCandidates: sortCandidates,
    badgeModel: badgeModel,
    hasActiveFilter: hasActiveFilter
  });

  SFV.panelFilters = api;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = SFV.panelFilters;
  }

})(typeof window !== 'undefined' ? window : this);
