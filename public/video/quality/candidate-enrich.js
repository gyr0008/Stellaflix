/*
 * Stellaflix 影视模块 — 候选质量证据合并（「视频功能深度改革」方向 A · Batch A3）
 * ----------------------------------------------------------------------------
 * 合规定位（不可协商）：只服务于「用户已自行导入 / 已获授权」的片源，做展示与排序参考；
 *   不参与自动选源，不罗列、不推荐、不索引任何站点（对齐 README / PRIVACY / NOTICE）。
 *
 * 职责单一：把 ProbeEvidence（主进程 ffprobe 实测）/ manifest（清单声明）证据合并进
 *   既有候选单元，输出供面板使用的质量字段；纯函数不得改写入参候选，会话层必须带
 *   stale 守卫——探测返回晚于候选版本（候选被重查/替换/新一轮搜索）时整条丢弃。
 *
 * 零构建依赖：原生 JS、IIFE 挂 SFV.*；文本推断与分数融合复用 public/video/quality/
 *   quality-core.js（A1），本模块不复制词表口径。加载顺序见 public/index.html。
 *
 * 证据优先级（对齐上游设计 §3.4）：probe > manifest > text，同级取较新者。
 *   文本层继续写旧字段 c.quality；本模块新增字段全部可选，缺失时既有面板行为不变。
 *   仅展示语义：不写回自动选源路径，不产生「未知」徽章材料。
 */
(function (global) {
  'use strict';

  var SFV = (global.StellaflixVideo = global.StellaflixVideo || {});
  if (SFV.candidateEnrich) return; // 幂等

  // A1 纯函数（同上下文先加载）；缺失时退化为「无文本推断 / 无分数」，绝不臆造。
  var QC = SFV.qualityCore || null;

  /* ------------------------------------------------------------------
   * 常量
   * ------------------------------------------------------------------ */

  var CONFIDENCE_RANK = Object.freeze({ text: 0, manifest: 1, probe: 2 });

  var HDR_TRANSFERS = new Set(['smpte2084', 'arib-std-b67']);

  function asPositiveInt(v) {
    var n = Number(v);
    return (isFinite(n) && Math.floor(n) === n && n > 0) ? n : null;
  }

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  /* ------------------------------------------------------------------
   * 证据归一（畸形输入安全降级，绝不抛错）
   * ------------------------------------------------------------------ */

  /** 分辨率档位：优先 quality-core；缺失时返回 null（不私造第二套口径） */
  function classOf(width, height) {
    var w = asPositiveInt(width);
    var h = asPositiveInt(height);
    if (w == null || h == null) return null;
    if (!QC || typeof QC.resolutionClassOf !== 'function') return null;
    return QC.resolutionClassOf(w, h);
  }

  /** ProbeEvidence → 内部归一；width/height 缺失但其它字段有效时仍可用 */
  function normalizeProbe(ev) {
    if (!ev || typeof ev !== 'object') return null;
    var out = {
      cls: classOf(ev.width, ev.height),
      bitRate: Number(ev.bitRate) || 0,
      codec: typeof ev.codec === 'string' ? ev.codec : '',
      formatName: typeof ev.formatName === 'string' ? ev.formatName : '',
      durationSec: Number(ev.durationSec) || 0,
      hdr: false,
      dv: false
    };
    var transfer = String(ev.colorTransfer || '').toLowerCase();
    var dvProfile = ev.dolbyVisionProfile;
    out.hdr = HDR_TRANSFERS.has(transfer) || dvProfile != null;
    out.dv = dvProfile != null;
    return out;
  }

  /**
   * Manifest 声明 → 内部归一。接受两种写法：
   *   - 直接分辨率：{width,height} / {resolutionClass}
   *   - 质量标签式：{resolution:'1080P', hdr, dolbyVision}
   */
  function normalizeManifest(mf) {
    if (!mf || typeof mf !== 'object') return null;
    var cls = mf.resolutionClass || mf.resolution || null;
    if (typeof cls === 'string' && QC && QC.RESOLUTION_CLASSES && QC.RESOLUTION_CLASSES.indexOf(cls) >= 0) {
      // 显式档位有效，直接用
    } else {
      cls = classOf(mf.width, mf.height);
    }
    var bitRate = Number(mf.bitRate) || Number(mf.bitrate) || 0;
    var dv = (mf.dolbyVision === true) || (mf.dv === true) || (mf.dvProfile != null);
    var hdr = (mf.hdr === true) || dv;
    if (!cls && !bitRate && !hdr && !dv && !mf.formatName) return null;
    return {
      cls: cls || null,
      bitRate: bitRate,
      formatName: typeof mf.formatName === 'string' ? mf.formatName : '',
      hdr: !!hdr,
      dv: !!dv
    };
  }

  /** 文本层：从候选既有事实面推断（c.quality 为旧标签出口，优先；其次标题/备注） */
  function textClassOf(candidate) {
    if (!QC || typeof QC.resolutionClassFromText !== 'function') return null;
    var parts = [candidate.quality, candidate.title, candidate.label, candidate.sub];
    var text = parts.filter(function (x) { return typeof x === 'string' && x; }).join(' ');
    if (!text) return null;
    try { return QC.resolutionClassFromText(text); } catch (e) { return null; }
  }

  /* ------------------------------------------------------------------
   * 纯函数：enrichCandidate（不改写入参）
   * ------------------------------------------------------------------ */

  /**
   * 合并证据，返回**新对象**（浅拷贝 + 新增强度字段）。原始候选保持原样。
   * @param {Object} candidate 既有候选单元（含 quality/title/_ref 等）
   * @param {Object} bundle    { probe?: ProbeEvidence, manifest?: Object,
   *                            textClass?: string|null, probedAt?: number }
   * @returns {Object} 新候选；无任何证据时只做浅拷贝，不新增字段
   */
  function enrichCandidate(candidate, bundle) {
    var src = (candidate && typeof candidate === 'object') ? candidate : {};
    var out = {};
    for (var k in src) {
      if (hasOwn(src, k)) out[k] = src[k];
    }
    var b = bundle || {};
    // A6 IMDb 存在性：仅当调用方显式给出 imdbId 时写入（O2：只做存在性，不做评分）。
    // 归一委托 imdb-presence（缺失时退化为「只接受 tt+7~8 位数字」的保守口径）。
    if (b.imdbId !== undefined) {
      var IP = SFV.imdbPresence;
      var rawImdb = (b.imdbId != null && typeof b.imdbId === 'object')
        ? (b.imdbId.imdbId != null ? b.imdbId.imdbId : b.imdbId.imdb_id)
        : b.imdbId;
      var imdbId = (IP && typeof IP.normalizeImdbId === 'function')
        ? IP.normalizeImdbId(rawImdb)
        : (/^tt\d{7,8}$/i.test(String(rawImdb || '').trim()) ? String(rawImdb).trim().toLowerCase() : null);
      out.imdbId = imdbId || null;
    }
    var textClass = (b.textClass !== undefined) ? b.textClass : textClassOf(src);
    var manifest = b.manifest ? normalizeManifest(b.manifest) : null;
    var probe = b.probe ? normalizeProbe(b.probe) : null;

    if (!probe && !manifest) return out; // 无新证据：保持向后兼容，不加字段

    var best = null;
    var confidence = null;
    if (probe && probe.cls) { best = probe.cls; confidence = 'probe'; }
    else if (manifest && manifest.cls) { best = manifest.cls; confidence = 'manifest'; }
    else if (textClass) { best = textClass; confidence = 'text'; }
    else if (probe || manifest) { confidence = probe ? 'probe' : 'manifest'; }

    // HDR/DV 同级优先 probe > manifest；文本层由 quality-core 的 hints 兜底
    var hdr = false, dv = false;
    if (probe) { hdr = probe.hdr; dv = probe.dv; }
    else if (manifest) { hdr = manifest.hdr; dv = manifest.dv; }
    if (!hdr && !dv && QC && typeof QC.hdrHintsFromText === 'function') {
      try {
        var hints = QC.hdrHintsFromText([src.quality, src.title, src.label].filter(Boolean).join(' '));
        hdr = !!hints.hdr; dv = !!hints.dv;
      } catch (e) { /* 文本层不可用即放弃 */ }
    }

    var score = null;
    if (QC && typeof QC.qualityScoreOf === 'function') {
      try {
        score = QC.qualityScoreOf({
          probeClass: probe && probe.cls, manifestClass: manifest && manifest.cls,
          textClass: textClass, hdr: hdr, dv: dv
        });
      } catch (e) { score = null; }
    }

    if (best) out.resolutionClass = best;
    out.sourceQuality = {
      class: best || null,
      score: score,
      hdr: !!hdr,
      dolbyVision: !!dv,
      confidence: confidence,
      probedAt: Number(b.probedAt) || 0
    };

    var bitRate = probe ? probe.bitRate : (manifest ? manifest.bitRate : 0);
    if (bitRate > 0) out.bitrateKbps = Math.round(bitRate / 1000);
    out.hdr = !!hdr;
    out.dolbyVision = !!dv;
    if (probe && probe.formatName) out.containerFormat = probe.formatName;
    else if (manifest && manifest.formatName) out.containerFormat = manifest.formatName;
    return out;
  }

  /* ------------------------------------------------------------------
   * 会话层：队列 + stale 守卫（不改归一链主体，只做并行增强）
   * ------------------------------------------------------------------ */

  function defaultProbeInput(c) {
    var ref = c && c._ref;
    var direct = ref && (ref.url || ref.playUrl);
    if (!direct && c) direct = c.url || c.playUrl;
    if (typeof direct !== 'string') return null;
    direct = direct.trim();
    return /^https?:\/\//i.test(direct) ? direct : null;
  }

    /**
   * @param {Object} options
   *   probeClient   探测客户端（默认 SFV.probeClient.getDefaultClient()）
   *   getProbeInput 候选 → 可探测直链（默认取 _ref/url/playUrl 中的 http(s)）
   *   limit         **每一轮搜索**全局最多派发的候选数（默认 8，规格 §3.5「面板可见前 K 个」）；
   *                 预算跨源共享——detail-source 每源各调一次 enqueue，但整轮搜索合计不超过 K
   *   apply         回填钩子 (enriched, original) => void；缺省不回填
   *   onItem        每次成功 enrich 回调 (enriched, original, version)
   *   onError       探测失败回调 (original, result)
   */
  var TRACK_CAP = 500; // candidate -> version 映射上限：超出清最旧，防长会话引用堆积

  function createSession(options) {
    var opts = options || {};
    var client = opts.probeClient
      || (SFV.probeClient && typeof SFV.probeClient.getDefaultClient === 'function'
        ? SFV.probeClient.getDefaultClient() : null);
    var getInput = typeof opts.getProbeInput === 'function' ? opts.getProbeInput : defaultProbeInput;
    var limit = asPositiveInt(opts.limit) || 8;
    var apply = typeof opts.apply === 'function' ? opts.apply : null;
    var onItem = typeof opts.onItem === 'function' ? opts.onItem : null;
    // 默认会话专用展示层钩子（createSession 公共 options 亦可传；两者互不冲突）
    var itemListener = typeof opts.itemListener === 'function' ? opts.itemListener : null;
    var onError = typeof opts.onError === 'function' ? opts.onError : null;

    var versionCounter = 0;    // 单调递增：每个 enqueue 批次的版本号（stale 守卫依据）
    var versions = new Map();  // candidate -> 最近一次入队版本（含上限淘汰）
    var pending = new Set();

    // 搜索轮次级状态：预算与去重集跨源共享（P2 返修：避免「每源 K 个」放大成 8×源数）
    var roundActive = false;
    var budgetLeft = 0;
    var pendingInputs = new Set();  // 本轮已派发、未回落的输入（去重，避免重复占预算）
    var settledInputs = new Set();  // 本轮已成功取证的输入（跳过已探测候选）
    var closed = false;

    function track(c, v) {
      versions.set(c, v);
      while (versions.size > TRACK_CAP) {
        var oldest = versions.keys().next();
        if (oldest.done) break;
        versions.delete(oldest.value);
      }
    }

    /** 显式开启新一轮搜索：重置全局预算与去重集（detail-source 在 searchAndPick 入口调用） */
    function beginRound() {
      roundActive = true;
      budgetLeft = limit;
      pendingInputs.clear();
      settledInputs.clear();
    }

    function ensureRound() { if (!roundActive) beginRound(); }

    function deliver(enriched, original, atVersion) {
      if (versions.get(original) !== atVersion) return; // stale：候选已被更新，整条丢弃
      if (apply) { try { apply(enriched, original); } catch (e) { /* 回填失败不影响回调 */ } }
      if (onItem) { try { onItem(enriched, original, atVersion); } catch (e) { /* 同上 */ } }
      if (itemListener) { try { itemListener(enriched, original, atVersion); } catch (e) { /* 同上 */ } }
    }

    /**
     * 入队一批候选：在本轮预算内挑选可探测直链发起探测。
     * @returns {Array} 实际派发探测的候选（便于测试断言）
     */
    function enqueue(candidates) {
      if (closed) return [];
      var list = Array.isArray(candidates) ? candidates : [];
      ensureRound();
      versionCounter += 1;
      var batchVersion = versionCounter;
      var picked = [];
      for (var i = 0; i < list.length; i++) {
        var c = list[i];
        if (!c || typeof c !== 'object') continue;
        if (picked.length >= budgetLeft) continue;      // 本轮全局预算已用尽：不改版本、不派发
        var input = null;
        try { input = getInput(c); } catch (e) { input = null; }
        if (!input) continue;
        if (pendingInputs.has(input) || settledInputs.has(input)) continue; // 本轮已派发/已探测：跳过且不刷新版本
        track(c, batchVersion);                        // 仅对真正发起探测的候选推进版本（stale 守卫依据）
        picked.push({ c: c, input: input, version: batchVersion });
      }
      budgetLeft = Math.max(0, budgetLeft - picked.length);

      // 同一输入多个候选共享一次探测（客户端内部亦有 inflight 去重）
      var groups = new Map();
      picked.forEach(function (p) {
        if (!groups.has(p.input)) groups.set(p.input, []);
        groups.get(p.input).push(p);
      });

      groups.forEach(function (items, input) {
        if (!client || typeof client.probe !== 'function') {
          items.forEach(function (p) {
            if (onError) { try { onError(p.c, { ok: false }); } catch (e) { /* 忽略 */ } }
          });
          return;
        }
        pending.add(input);
        pendingInputs.add(input);
        Promise.resolve().then(function () { return client.probe(input, {}); }).then(function (res) {
          pending.delete(input);
          pendingInputs.delete(input);
          items.forEach(function (p) {
            if (versions.get(p.c) !== p.version) return; // stale 守卫
            if (res && res.ok && res.data && res.data.evidence) {
              settledInputs.add(input);
              var enriched = enrichCandidate(p.c, {
                probe: res.data.evidence, probedAt: res.data.probedAt
              });
              deliver(enriched, p.c, p.version);
            } else if (onError) {
              try { onError(p.c, res); } catch (e) { /* 忽略 */ }
            }
          });
        }, function () {
          pending.delete(input);
          pendingInputs.delete(input);
          items.forEach(function (p) {
            if (versions.get(p.c) !== p.version) return;
            if (onError) { try { onError(p.c, null); } catch (e) { /* 忽略 */ } }
          });
        });
      });

      return picked.map(function (p) { return p.c; });
    }

    /** 使全部在途结果失效并结束本轮（换轮/关闭调用）；已完成的回填不受影响 */
    function reset() {
      versionCounter += 1;
      versions.clear();
      roundActive = false;
      budgetLeft = 0;
      pendingInputs.clear();
      settledInputs.clear();
    }

    function close() { closed = true; reset(); }

    function isClosed() { return closed; }

    function stats() {
      return {
        version: versionCounter,
        tracked: versions.size,
        pending: pending.size,
        budgetLeft: budgetLeft,
        roundActive: roundActive,
        closed: closed
      };
    }

    return {
      enqueue: enqueue,
      beginRound: beginRound,
      reset: reset,
      close: close,
      isClosed: isClosed,
      stats: stats
    };
  }

  /* ------------------------------------------------------------------
   * 默认会话单例（渲染层接入点）：详情页销毁时 close，下次惰性重建；
   * 内置展示字段回填（仍受 stale 守卫约束，纯函数 enrichCandidate 不改写入参）。
   * ------------------------------------------------------------------ */

  var _session = null;
  // 展示层钩子（仅默认会话使用）：detail-source 注册「回填后面板重渲染」，
  // 使展示层无需在创建时传入 options（保持 getDefaultSession() 零参调用形态）。
  var _sessionItemListener = null;
  function setDefaultItemListener(fn) {
    _sessionItemListener = (typeof fn === 'function') ? fn : null;
  }

  function getDefaultSession() {
    if (!_session || _session.isClosed()) {
      _session = createSession({
        apply: function (enriched, original) { Object.assign(original, enriched); },
        itemListener: function (enriched, original, version) {
          if (_sessionItemListener) {
            try { _sessionItemListener(enriched, original, version); } catch (e) { /* 展示层失败不影响回填 */ }
          }
        }
      });
    }
    return _session;
  }

  /** 生产路径请用 getDefaultSession()；本函数仅为测试/自定义场景保留（options 非空时独立建会话）。 */
  function getSession(options) {
    if (options) return createSession(options);
    return getDefaultSession();
  }

  var api = Object.freeze({
    CONFIDENCE_RANK: CONFIDENCE_RANK,
    TRACK_CAP: TRACK_CAP,
    enrichCandidate: enrichCandidate,
    createSession: createSession,
    getDefaultSession: getDefaultSession,
    getSession: getSession,
    setDefaultItemListener: setDefaultItemListener,
    defaultProbeInput: defaultProbeInput
  });

  SFV.candidateEnrich = api;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = SFV.candidateEnrich;
  }

})(typeof window !== 'undefined' ? window : this);
