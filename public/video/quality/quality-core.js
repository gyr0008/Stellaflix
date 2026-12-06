/*
 * Stellaflix 影视模块 — 片源质量核心纯函数（「视频功能深度改革」方向 A · Batch A1）
 * ----------------------------------------------------------------------------
 * 合规定位（不可协商）：
 *   本模块只服务于「用户已自行导入 / 已获授权」的片源，做展示与排序参考；
 *   不参与自动选源，不罗列、不推荐、不索引任何站点或聚合源，
 *   不抓取、不爬取第三方内容（对齐 README / PRIVACY / NOTICE 红线）。
 *
 * 纯函数约束：零 DOM、零 Electron、零网络、零副作用；浏览器与 node:test + vm
 *   沙盒均可直接载入（与 public/video/search-filter-core.js 同款 IIFE / SFV 约定）。
 *
 * 分辨率归一口径（M0 POC 实测修订，钉死，边界见单测）：
 *   - w >= 3840 或 h >= 2160        → '4K'（覆盖 3840x2160、4096x2160）
 *   - 1990 <= w < 2560 且 h <= 1100 → '2K'（DCI 2K：2048x1080、1998x1080）
 *   - h >= 1440 且 w >= 2200         → '1440P'（消费级 QHD：2560x1440）
 *   - h >= 1080                      → '1080P'
 *   - h >= 720                       → '720P'
 *   - 其它                           → 'SD'
 *   注意：「2K」档特指 DCI 2K（≈2048x1080）；2560x1440 归 '1440P'。
 *
 * 文本推断口径（resolutionClassFromText）：
 *   - 先认显式几何 WxH（含 × / x / *），多组取最高档——最可靠，且能把
 *     「2048×1080」正确判为 2K（而非被关键词 1080 拉低）。
 *   - 再按关键词高→低兜底：4K{4k,uhd,2160p,3840} > 1440P{1440p,2560} >
 *     2K{2k,qhd} > 1080P{1080p,fhd,高清} > 720P{720p,hd}。
 *     因此文本含「2560」或「1440p」优先 1440P，单独「2K / QHD」才是 2K。
 *   - 数字允许省略尾随 p；全角数字/字母先归一；ASCII 词要求词边界
 *     （避免 hidden / hdri / uhd 里的 hd 误命中）。
 *   - QHD/WQHD 在行业里常指 2560×1440（消费级），本口径按 DCI 2K 归 '2K'；
 *     但显式几何优先，故「2560×1440」仍判 1440P，「2560」裸词也归 1440P。
 *
 * 已知局限（本批登记，暂不改）：① 几何仅认 3–5 位数字，过小/异常写法会漏判；
 *   ② asPositiveInt 接受纯数字字符串（宽松）；③ hdr/dv 采用真值化而非严格布尔；
 *   ④ 中性分 50 落在 1080P(55) 与 2K(70) 之间；⑤ DoVi 等连写仅覆盖常见形态；
 *   ⑥ 集数守卫只针对「集/话/期/部/章」与前置「第」，「第N 集」（带空格）靠前置第拦截。
 *   另：search-filter-core.js 旧词表存在同类「第N集」误判，需后续同步收口（本批不动旧尺子）。
 *
 * HDR / DV 口径（hdrHintsFromText）：
 *   - dv：dv / dolby vision / 杜比视界；hdr：hdr(10+/10plus) / hlg 或 dv。
 *   - 「杜比」单独出现（杜比全景声 / 杜比音效等）不判 DV，也不判 HDR。
 *
 * 分数融合口径（qualityScoreOf，确定性、可解释）：
 *   - 证据优先级 probe > manifest > text，取首个有效档位为基础分；
 *     基础分 { SD:15, 720P:30, 1080P:55, 2K:70, 1440P:80, 4K:92 }；
 *   - 同档内 hdr +3、dv +5（两者独立相加），结果钳制 0..100；
 *   - 三类档位全部无效且无 hdr/dv 时给中性分 50。
 */
(function (global) {
  'use strict';

  var SFV = (global.StellaflixVideo = global.StellaflixVideo || {});
  if (SFV.qualityCore) return; // 幂等

  /* ------------------------------------------------------------------
   * 常量
   * ------------------------------------------------------------------ */

  // 按 resolutionRank 升序排列，供 UI / 后续批次枚举
  var RESOLUTION_CLASSES = ['SD', '720P', '1080P', '2K', '1440P', '4K'];

  // 全序权重：最低清晰度筛选需要可比大小，故 2K 排在 1440P 之前
  var RESOLUTION_RANKS = {
    'SD': 0, '720P': 1, '1080P': 2, '2K': 3, '1440P': 4, '4K': 5
  };

  // 基础分（单调；与中性分 50 均不重合，避免「无证据」与真实档位混淆）
  var QUALITY_SCORE_BASES = {
    'SD': 15, '720P': 30, '1080P': 55, '2K': 70, '1440P': 80, '4K': 92
  };

  var SCORE_HDR_BONUS = 3;
  var SCORE_DV_BONUS = 5;
  var SCORE_NEUTRAL = 50;

  /* ------------------------------------------------------------------
   * 工具
   * ------------------------------------------------------------------ */

  // 宽松整数解析：接受数字与纯数字字符串；拒绝小数、非有限值、<=0、布尔等非法输入。
  function asPositiveInt(v) {
    if (v == null || typeof v === 'boolean') return null;
    var n = (typeof v === 'string') ? Number(String(v).trim()) : Number(v);
    if (!isFinite(n) || Math.floor(n) !== n) return null;
    if (n <= 0) return null;
    return n;
  }

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  /* ------------------------------------------------------------------
   * 1. 分辨率归一
   * ------------------------------------------------------------------ */

  function resolutionClassOf(width, height) {
    var w = asPositiveInt(width);
    var h = asPositiveInt(height);
    if (w == null || h == null) return null;

    if (w >= 3840 || h >= 2160) return '4K';
    if (w >= 1990 && w < 2560 && h <= 1100) return '2K'; // DCI 2K 专段
    if (h >= 1440 && w >= 2200) return '1440P';
    if (h >= 1080) return '1080P';
    if (h >= 720) return '720P';
    return 'SD';
  }

  /**
   * 档位权重（全序）：SD=0 … 4K=5；未知/null 返回 -1（低于一切已知档）。
   */
  function resolutionRank(cls) {
    if (cls == null || !hasOwn(RESOLUTION_RANKS, cls)) return -1;
    return RESOLUTION_RANKS[cls];
  }

  /* ------------------------------------------------------------------
   * 2. 文本推断
   * ------------------------------------------------------------------ */

  // 全角 ASCII（U+FF01–U+FF5E）→ 半角；全角空格 → 普通空格；统一小写。
  // 入口做类型收敛：非字符串（含无 toString 的 null 原型对象）一律安全降级为 ''，绝不抛错。
  function normalizeQualityText(s) {
    if (typeof s !== 'string') {
      if (s == null) return '';
      try { s = String(s); } catch (e) { return ''; }
    }
    return s
      .replace(/[\uFF01-\uFF5E]/g, function (c) {
        return String.fromCharCode(c.charCodeAt(0) - 0xFEE0);
      })
      .replace(/\u3000/g, ' ')
      .toLowerCase();
  }

  var DIM_PAIR_RE = /(\d{3,5})\s*[x\u00d7*]\s*(\d{3,5})/g;

  // 关键词兜底：按优先级从高到低，越具体（含 2560/1440p）越靠前。
  // tokenRes 捕获「命中词 + 后随字符」，供集数守卫判别；plainRes 为无歧义子串。
  var TEXT_CLASS_RES = [
    { cls: '4K', tokenRes: [/(?:^|[^a-z0-9])(4k|uhd|2160p?|3840)(?=([^a-z0-9])|$)/g] },
    { cls: '1440P', tokenRes: [/(?:^|[^a-z0-9])(1440p?|2560)(?=([^a-z0-9])|$)/g] },
    { cls: '2K', tokenRes: [/(?:^|[^a-z0-9])(2k|qhd)(?=([^a-z0-9])|$)/g] },
    { cls: '1080P', tokenRes: [/(?:^|[^a-z0-9])(1080p?|fhd)(?=([^a-z0-9])|$)/g], plainRes: [/高清/] },
    { cls: '720P', tokenRes: [/(?:^|[^a-z0-9])(720p?|hd)(?=([^a-z0-9])|$)/g] }
  ];

  // 集数/序号量词：其后紧跟这些字时，数字不是分辨率事实（如「第1080集」）。
  var MEASURE_WORDS = '集话期部章';

  function anyMatch(res, s) {
    for (var i = 0; i < res.length; i++) {
      if (res[i].test(s)) return true;
    }
    return false;
  }

  function tokenMatch(res, s) {
    for (var i = 0; i < res.length; i++) {
      var re = res[i];
      re.lastIndex = 0;
      var m;
      while ((m = re.exec(s)) !== null) {
        var token = m[1];
        var tokenStart = m.index + (m[0].length - token.length);
        var prev = tokenStart > 0 ? s.charAt(tokenStart - 1) : '';
        var next = m[2] || '';
        // 「第N」「N集/话/期/部/章」属集数语境，不得据此造出分辨率标签
        if (prev === '第' || (next !== '' && MEASURE_WORDS.indexOf(next) !== -1)) continue;
        return true;
      }
    }
    return false;
  }

  /**
   * 从标题 / 备注文本推断分辨率档位；无命中返回 null（绝不臆测）。
   */
  function resolutionClassFromText(text) {
    if (text == null || text === '') return null;
    var s = normalizeQualityText(text);
    if (!s) return null;

    // 1) 显式几何优先：最可靠，且能正确处理 DCI 2K（2048×1080 → 2K）
    var best = null;
    var bestRank = -1;
    DIM_PAIR_RE.lastIndex = 0;
    var m;
    while ((m = DIM_PAIR_RE.exec(s)) !== null) {
      var cls = resolutionClassOf(Number(m[1]), Number(m[2]));
      var r = resolutionRank(cls);
      if (r > bestRank) { best = cls; bestRank = r; }
    }
    if (best) return best;

    // 2) 关键词兜底（高 → 低）
    for (var i = 0; i < TEXT_CLASS_RES.length; i++) {
      var entry = TEXT_CLASS_RES[i];
      if (entry.tokenRes && tokenMatch(entry.tokenRes, s)) return entry.cls;
      if (entry.plainRes && anyMatch(entry.plainRes, s)) return entry.cls;
    }
    return null;
  }

  /* ------------------------------------------------------------------
   * 3. HDR / DV 判定
   * ------------------------------------------------------------------ */

  // 已在 normalizeQualityText 中小写化，故无需 i 标志
  var DV_RES = [
    /(?:^|[^a-z0-9])dv(?![a-z])/,
    /(?:^|[^a-z0-9])dolby\s*vision(?![a-z])/,
    /杜比视界/
  ];
  var HDR_RES = [
    /(?:^|[^a-z0-9])hdr(?![a-z])/,
    /(?:^|[^a-z0-9])hlg(?![a-z])/
  ];

  /**
   * @returns {{hdr: boolean, dv: boolean}} dv 隐含 hdr；无文本 → 双 false
   */
  function hdrHintsFromText(text) {
    if (text == null || text === '') return { hdr: false, dv: false };
    var s = normalizeQualityText(text);
    var dv = anyMatch(DV_RES, s);
    var hdr = dv || anyMatch(HDR_RES, s);
    return { hdr: !!hdr, dv: !!dv };
  }

  /* ------------------------------------------------------------------
   * 4. 分数融合
   * ------------------------------------------------------------------ */

  /**
   * @param {{textClass?: string|null, manifestClass?: string|null,
   *          probeClass?: string|null, hdr?: boolean, dv?: boolean}} input
   * @returns {number} 0..100
   */
  function qualityScoreOf(input) {
    input = input || {};
    var order = [input.probeClass, input.manifestClass, input.textClass];
    var base = null;
    for (var i = 0; i < order.length; i++) {
      var c = order[i];
      if (c != null && c !== '' && hasOwn(QUALITY_SCORE_BASES, c)) {
        base = QUALITY_SCORE_BASES[c];
        break;
      }
    }
    if (base == null) base = SCORE_NEUTRAL;
    var score = base + (input.hdr ? SCORE_HDR_BONUS : 0) + (input.dv ? SCORE_DV_BONUS : 0);
    if (score > 100) score = 100;
    if (score < 0) score = 0;
    return score;
  }

  /* ------------------------------------------------------------------
   * 导出
   * ------------------------------------------------------------------ */

  // 常量与导出面一并冻结，避免外部写入破坏「同一输入多次调用结果一致」。
  var api = Object.freeze({
    RESOLUTION_CLASSES: Object.freeze(RESOLUTION_CLASSES),
    RESOLUTION_RANKS: Object.freeze(RESOLUTION_RANKS),
    QUALITY_SCORE_BASES: Object.freeze(QUALITY_SCORE_BASES),
    resolutionClassOf: resolutionClassOf,
    resolutionRank: resolutionRank,
    resolutionClassFromText: resolutionClassFromText,
    hdrHintsFromText: hdrHintsFromText,
    qualityScoreOf: qualityScoreOf
  });

  SFV.qualityCore = api;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = SFV.qualityCore;
  }

})(typeof window !== 'undefined' ? window : this);
