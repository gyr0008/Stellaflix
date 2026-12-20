/*
 * Stellaflix 影视模块 — 多源选择弹窗（对齐 Kazumi SourceSheet · 阶段1 形态对齐）
 *
 * 触发：浏览厅点海报后并行搜 CMS10 + Kazumi，候选源 > 1 时弹出。
 * 视觉：Kazumi 风格纯色弹窗（#18181b 暗底，无玻璃/模糊）+ 每源 Tab（水平滚动）
 *       + 五色状态圆点（绿=成功/橙=无结果/蓝=验证/红=错误/灰=等待）+ 源内条目卡片。
 *
 * 与 Kazumi 的结构对齐（阶段1）：
 *   - 每源一个 Tab（隔离键 = 阶段0 引入的 sourceKey = cms:<source.id> / kazumi:<ruleName>）；
 *   - Tab 头部圆点表达该源搜索/解析状态（阶段1 暂默认 ok，阶段2 流式填充接入 setStatus）；
 *   - Tab 内是该源对片名的命中条目卡片（源内隔离，不跨源合并）。
 * 点击条目 → onPick(candidate) → 由 detail-source.playCandidate 解析线路并跳视频页（选集留阶段3）。
 *
 * 铁律：零业务逻辑进 index.html；本模块仅提供 SFV.sourcePicker.open()/close()/setStatus()。
 * 单文件 ≤ 500 行。
 *
 * A4（视频功能深度改革）：接入 public/video/quality/panel-filters.js——
 *   ① 行内「画质徽章」升级为 主标签 + 副标（实测/清单 · 码率 · HDR/DV · 封装），
 *      文本推断档与 probe/manifest 实测档以 data-mode + 视觉样式区分；
 *   ② 筛选条（最低清晰度 + 来源站类别 CMS/Kazumi/drpy），状态存于
 *      SearchFilterState（缺 Core 时退化为同字段纯对象），跨次打开保留；
 *   ③ 排序仅在存在 probe/manifest 证据时作辅助权重（稳定兜底，无证据=原序）。
 *   只展示语义：不改自动选源；无事实不渲染、绝不出现「未知」。
 */
(function (global) {
  'use strict';
  var SFV = (global.StellaflixVideo = global.StellaflixVideo || {});

  var root = null;        // 弹窗根 DOM
  var backdrop = null;
  var onPick = null;
  var current = null;     // 扁平候选 [{ id, label, sub, kind, isEmbed, _ref, sourceKey }]
  var groups = [];        // 按 sourceKey 分组 [{ sourceKey, sourceName, items:[{c,i}] }]
  var statusMap = {};     // { sourceKey: 'ok'|'none'|'captcha'|'error'|'wait' }
  var activeKey = null;   // 当前激活源 Tab 的 sourceKey
  var groupRefs = {};     // sourceKey -> 源单元 ref（含 ruleName/id，供验证码弹窗取规则名，B1）
  var aliasesByKey = {};  // sourceKey -> [string] 该源累积别名（B2 别名/手动检索）
  var notesByKey = {};    // sourceKey -> 错误态自定义中文提示（六期 B5：Torznab 固定码转中文）
  var currentTitle = '';  // 当前影片标题（B1 验证码搜索页 URL 用）
  var pillEls = {};       // sourceKey -> Tab DOM
  var sectionEls = {};    // sourceKey -> 源内条目容器 DOM
  var onEsc = null;       // Esc 关闭（捕获阶段，优先于详情页/浏览层）
  var filterState = null; // A4：面板筛选状态（SearchFilterState 或同字段纯对象；跨次打开保留）
  var filterBoxEl = null; // A4：筛选条根节点（重渲染即整体替换，避免逐按钮同步出错）

  function d() { return global.document; }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  // 状态点语义色（对齐 Kazumi：绿=成功/橙=无结果/蓝=验证/红=错误/灰=等待）
  var DOT_CLASS = {
    ok: 'sfv-picker-dot--ok', none: 'sfv-picker-dot--none',
    captcha: 'sfv-picker-dot--captcha', error: 'sfv-picker-dot--error',
    wait: 'sfv-picker-dot--wait'
  };
  function statusToDot(s) { return DOT_CLASS[s] || DOT_CLASS.ok; }

  function close() {
    if (backdrop && backdrop.parentNode) backdrop.parentNode.removeChild(backdrop);
    if (root && root.parentNode) root.parentNode.removeChild(root);
    backdrop = null; root = null; onPick = null; current = null;
    groups = []; statusMap = {}; activeKey = null; pillEls = {}; sectionEls = {};
    groupRefs = {}; aliasesByKey = {}; notesByKey = {}; currentTitle = '';
    filterBoxEl = null; // 筛选状态本体保留（跨次打开沿用用户选择）
    if (onEsc && global.document) {
      try { global.document.removeEventListener('keydown', onEsc, true); } catch (e) {}
    }
    onEsc = null;
    if (global.document && global.document.body) {
      global.document.body.classList.remove('sfv-picker-open');
    }
  }

  /*
   * 按 sourceKey 隔离分组（修复审查 P1：隔离键=稳定 sourceKey，不靠展示名）。
   * 同名但不同 id 的源（如两个同名 CMS 源）= 两个 sourceKey = 两个 Tab，不串台。
   */
  function groupBySource(cands) {
    var gs = [], gmap = {};
    (cands || []).forEach(function (c, i) {
      var key = c.sourceKey ||
        ('__fallback:' + (c.kind || 'x') + ':' + (c.label || '') + ':' + i);
      var name = (c.kind === 'kazumi')
        ? (c.ruleName || c.group || 'Kazumi')
        : (c.sourceName || c.group || 'CMS');
      if (!gmap[key]) {
        gmap[key] = { sourceKey: key, sourceName: name, items: [] };
        gs.push(gmap[key]);
      }
      gmap[key].items.push({ c: c, i: i });
    });
    return gs;
  }

  function activate(key) {
    if (!key || key === activeKey) return;
    activeKey = key;
    Object.keys(pillEls).forEach(function (k) {
      pillEls[k].classList.toggle('is-selected', k === key);
    });
    Object.keys(sectionEls).forEach(function (k) {
      sectionEls[k].classList.toggle('is-active', k === key);
    });
  }

  /* ==================================================================
   * A4：面板筛选状态 + 徽章模型（委托 SFV.panelFilters，缺席时优雅降级）
   * ================================================================== */

  function panelFiltersApi() { return SFV.panelFilters || null; }
  function filterCore() { return SFV.SearchFilterCore || null; }

  function createFilterState(seed) {
    var C = filterCore();
    if (C && typeof C.SearchFilterState === 'function') return new C.SearchFilterState(seed || {});
    // 降级：与 SearchFilterState A4 字段同形态的纯对象（模块缺席时面板仍可用）
    seed = seed || {};
    return {
      minResolutionClass: seed.minResolutionClass != null ? seed.minResolutionClass : null,
      includeSourceIds: Array.isArray(seed.includeSourceIds) ? seed.includeSourceIds.slice() : [],
      excludeSourceIds: Array.isArray(seed.excludeSourceIds) ? seed.excludeSourceIds.slice() : []
    };
  }

  function getFilterState() {
    if (!filterState) filterState = createFilterState();
    return filterState;
  }

  /** 用外部状态（如调用方持久化的筛选）播种；仅覆盖显式给出的字段。 */
  function seedFilterState(seed) {
    if (!seed) return getFilterState();
    var st = getFilterState();
    if (seed.minResolutionClass !== undefined) {
      st.minResolutionClass = (seed.minResolutionClass != null && seed.minResolutionClass !== '')
        ? String(seed.minResolutionClass) : null;
    }
    if (Array.isArray(seed.includeSourceIds)) st.includeSourceIds = seed.includeSourceIds.slice();
    if (Array.isArray(seed.excludeSourceIds)) st.excludeSourceIds = seed.excludeSourceIds.slice();
    return st;
  }

  function resetFilter() { filterState = null; return getFilterState(); }

  function badgeModelFor(c) {
    var PF = panelFiltersApi();
    var ref = (c && c.sourceKey && groupRefs[c.sourceKey]) ? groupRefs[c.sourceKey] : null;
    if (PF && typeof PF.badgeModel === 'function') {
      try { return PF.badgeModel(c, ref); } catch (e) { /* 降级旧文本行为 */ }
    }
    if (c && c.quality) {
      return { show: true, main: String(c.quality), sub: '', mode: 'text', siteKind: 'unknown' };
    }
    return { show: false, main: null, sub: '', mode: null, siteKind: 'unknown' };
  }

  /* C1：推荐徽标 + 理由文案。reasonKeys 是主进程（torznab/rank.js）产出的固定英文枚举，
   * 这里做白名单过滤 + 中文映射；绝不把远端原文/任意串直接进 DOM（一律 textContent）。 */
  var REASON_LABELS = {
    uhd: '4K', hdr: 'HDR', dolby_vision: '杜比视界',
    cam: '枪版/抢先版', no_seeders: '无做种', few_seeders: '做种过少', seeders_unknown: '做种未知',
    suspect_size: '疑似假 4K（体积过小）', unplayable: '可能无法播放', needs_full_player: '需完整播放器',
    not_video: '非视频内容', audio_content: '音频内容'
  };

  function recommendModel(c) {
    if (!c || typeof c !== 'object') return { recommended: false, reasonText: '' };
    var keys = Array.isArray(c.reasonKeys) ? c.reasonKeys : [];
    var parts = [];
    for (var i = 0; i < keys.length; i++) {
      var k = String(keys[i]);
      if (Object.prototype.hasOwnProperty.call(REASON_LABELS, k) && parts.indexOf(REASON_LABELS[k]) < 0) {
        parts.push(REASON_LABELS[k]);
      }
    }
    return { recommended: c.recommended === true, reasonText: parts.join(' · ') };
  }

  /** 当前分组经「过滤 + 辅助排序」后的条目（同一候选对象引用，便于回查扁平下标）。 */
  function visibleEntries(g) {
    var PF = panelFiltersApi();
    var st = getFilterState();
    var cands = g.items.map(function (e) { return e.c; });
    var kept = PF ? PF.filterCandidates(cands, st, { refsByKey: groupRefs }) : cands.slice();
    var sorted = PF ? PF.sortCandidates(kept) : kept;
    // 注意：候选是对象，必须用 Map 回查（用普通对象做键会全部塌成 '[object Object]'）
    var byC = new Map();
    g.items.forEach(function (e) { byC.set(e.c, e); });
    var out = [];
    sorted.forEach(function (c) {
      var ent = byC.get(c);
      if (ent) out.push(ent);
    });
    return out;
  }

  /** 按来源类别归集当前候选的 sourceKey（drpy 需经 groupRefs 的源记录识别）。 */
  function collectSourceKinds() {
    var PF = panelFiltersApi();
    if (!PF) return [];
    var byKey = {}, order = [];
    groups.forEach(function (g) {
      var ref = groupRefs[g.sourceKey] || null;
      g.items.forEach(function (e) {
        var kind = PF.sourceSiteKind(e.c, ref);
        if (kind === 'unknown') return;
        var key = (e.c && typeof e.c.sourceKey === 'string') ? e.c.sourceKey : '';
        if (!key) return;
        if (!byKey[kind]) { byKey[kind] = []; order.push(kind); }
        if (byKey[kind].indexOf(key) < 0) byKey[kind].push(key);
      });
    });
    return order.map(function (k) { return { kind: k, keys: byKey[k] }; });
  }

  /** 清空旧行 → 按当前筛选/排序重挂（保留「搜索中…」占位与错误部件，错误部件恒在末尾）。 */
  function renderGroupRows(g) {
    var sec = sectionEls[g.sourceKey];
    if (!sec) return;
    var ph = sec.querySelector('.sfv-picker-source-ph');
    var err = sec.querySelector('.sfv-picker-error');
    var old = sec.querySelectorAll('.sfv-picker-row');
    for (var i = old.length - 1; i >= 0; i--) {
      if (old[i].parentNode) old[i].parentNode.removeChild(old[i]);
    }
    if (ph && ph.parentNode) ph.parentNode.removeChild(ph);
    if (err && err.parentNode) err.parentNode.removeChild(err);
    var entries = visibleEntries(g);
    entries.forEach(function (ent) { sec.appendChild(makeRow(ent.c, ent.i)); });
    if (!entries.length && !g.items.length && ph) sec.appendChild(ph);
    if (err) sec.appendChild(err);
  }

  function applyPanelView() {
    groups.forEach(renderGroupRows);
    updateCount();
    renderFilterBar();
  }

  /**
   * A4：最小刷新通道（供外部在候选证据回填后调用，如 detail-source 的 enrich onItem）。
   * 内部复用 applyPanelView——重算过滤/排序并重画行与筛选条；未打开时安全空转。
   */
  function refresh() {
    if (!root) return false;
    try { applyPanelView(); } catch (e) { return false; }
    return true;
  }

  // 最低清晰度选项（'' = 不限）；档位文案与 quality-core 全序一致（2K < 1440P）
  var MIN_RES_OPTIONS = [['', '不限'], ['720P', '720P'], ['1080P', '1080P'], ['2K', '2K'], ['1440P', '1440P'], ['4K', '4K']];

  function renderFilterBar() {
    var doc = d();
    var PF = panelFiltersApi();
    var st = getFilterState();
    var box = filterBoxEl;
    if (!doc || !box) return;
    // 清空旧内容后整体重画（筛选条无独立状态，避免逐按钮同步出错；假 DOM 亦支持 innerHTML）
    if ('innerHTML' in box) box.innerHTML = '';
    else {
      (box.children || []).slice().forEach(function (k) { if (k.parentNode) k.parentNode.removeChild(k); });
    }

    var row = doc.createElement('div');
    row.className = 'sfv-picker-filter-row';

    var lab1 = doc.createElement('span');
    lab1.className = 'sfv-picker-filter-label';
    lab1.textContent = '最低清晰度';
    row.appendChild(lab1);

    MIN_RES_OPTIONS.forEach(function (opt) {
      var b = doc.createElement('button');
      b.type = 'button';
      b.className = 'sfv-picker-filter-opt' + (String(st.minResolutionClass || '') === opt[0] ? ' is-selected' : '');
      b.setAttribute('data-min-res', opt[0]);
      b.textContent = opt[1];
      b.addEventListener('click', function () {
        st.minResolutionClass = opt[0] || null;
        applyPanelView();
      });
      row.appendChild(b);
    });

    var kinds = collectSourceKinds();
    if (kinds.length) {
      var sep = doc.createElement('span');
      sep.className = 'sfv-picker-filter-sep';
      row.appendChild(sep);
      var lab2 = doc.createElement('span');
      lab2.className = 'sfv-picker-filter-label';
      lab2.textContent = '来源站';
      row.appendChild(lab2);
      kinds.forEach(function (entry) {
        var on = PF.isSourceKindOn(st, entry.kind, entry.keys);
        var b = doc.createElement('button');
        b.type = 'button';
        b.className = 'sfv-picker-filter-opt' + (on ? ' is-selected' : '');
        b.setAttribute('data-src-kind', entry.kind);
        b.textContent = PF.sourceSiteLabel(entry.kind) || entry.kind;
        b.addEventListener('click', function () {
          PF.toggleSourceKind(st, entry.kind, !on, entry.keys);
          applyPanelView();
        });
        row.appendChild(b);
      });
    }
    box.appendChild(row);

    var note = doc.createElement('div');
    note.className = 'sfv-picker-filter-note';
    note.title = '「实测」= ffprobe 直链探测；「清单」= 源声明。2K 指 DCI 2048×1080，2560×1440 记为 1440P。未探测或清晰度未知的条目默认保留。';
    note.textContent = '「实测」来自 ffprobe 直链探测；2K 指 DCI 2048×1080，2560×1440 记为 1440P；未探测/未知清晰度的条目默认保留。';
    box.appendChild(note);
  }

  /*
   * @param {Object} opt
   *   title    {string}  影片名（弹窗标题）
   *   poster   {string}  海报（可选）
   *   candidates {Array} 扁平候选（须含 sourceKey；缺省按 fallback 分组）
   *   statusMap  {Object} { sourceKey: 'ok'|'none'|'captcha'|'error'|'wait' }（阶段2 流式用）
   *   onPick   {Function} 选中候选后回调(candidate)
   */
  function open(opt) {
    opt = opt || {};
    var doc = d();
    if (!doc) return;
    close(); // 先清旧弹窗
    current = opt.candidates || [];
    onPick = opt.onPick || null;
    statusMap = opt.statusMap || {};
    // B1/B2：缓存源 ref（含规则名）与标题，供错误态动作按钮取用。
    groupRefs = {}; aliasesByKey = {}; notesByKey = {};
    (opt.groups || []).forEach(function (g) {
      if (g && g.sourceKey) {
        groupRefs[g.sourceKey] = g.ref || null;
        // 六期 B5：调用方预置错误态提示（如 Torznab 固定码转中文），setStatus 亦可覆盖。
        if (g.note) notesByKey[g.sourceKey] = String(g.note);
      }
    });
    currentTitle = opt.title || '';
    // A4：用调用方状态播种面板筛选（缺省沿用上次选择；resetFilter() 可清空）
    seedFilterState(opt.filterState);
    // 阶段2 流式：调用方可显式预建 groups（按源单元 key/name 先建 Tab）；
    // 否则回退按 candidates 聚合分组（兼容旧调用）。
    if (opt.groups && opt.groups.length) {
      groups = opt.groups.map(function (g) {
        return { sourceKey: g.sourceKey, sourceName: g.sourceName, items: [] };
      });
      // 预建时所有源初始为「等待」灰点
      groups.forEach(function (g) { statusMap[g.sourceKey] = 'wait'; });
    } else {
      groups = groupBySource(current);
    }
    pillEls = {}; sectionEls = {};
    activeKey = groups.length ? groups[0].sourceKey : null;

    backdrop = doc.createElement('div');
    backdrop.className = 'sfv-picker-backdrop';
    backdrop.addEventListener('click', function (e) {
      if (e.target !== backdrop) return;
      e.stopPropagation();
      close();
    });

    root = doc.createElement('div');
    root.className = 'sfv-picker';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-label', '选择播放源');

    // ---- 头部：海报 + 标题 + 关闭 ----
    var head = doc.createElement('div');
    head.className = 'sfv-picker-head';
    if (opt.poster) {
      var img = doc.createElement('img');
      img.className = 'sfv-picker-poster';
      img.src = opt.poster; img.alt = ''; img.loading = 'lazy';
      img.addEventListener('error', function () { img.style.display = 'none'; });
      head.appendChild(img);
    }
    var ht = doc.createElement('div');
    ht.className = 'sfv-picker-headtext';
    var htitle = doc.createElement('div');
    htitle.className = 'sfv-picker-title';
    htitle.textContent = opt.title || '选择播放源';
    var hsub = doc.createElement('div');
    hsub.className = 'sfv-picker-subtitle';
    hsub.textContent = groups.length
      ? (groups.length + ' 个数据源 · ' + current.length + ' 个命中条目')
      : '未找到播放源';
    ht.appendChild(htitle); ht.appendChild(hsub);
    head.appendChild(ht);

    var x = doc.createElement('button');
    x.type = 'button'; x.className = 'sfv-picker-close';
    x.setAttribute('aria-label', '关闭');
    x.textContent = '×';
    x.addEventListener('click', close);
    head.appendChild(x);
    root.appendChild(head);

    // ---- 每源 Tab（对齐 Kazumi：每源一个 Tab + 状态圆点）----
    var tabbar = doc.createElement('div');
    tabbar.className = 'sfv-picker-tabs';
    groups.forEach(function (g, gi) {
      var pill = doc.createElement('button');
      pill.type = 'button';
      pill.className = 'sfv-picker-pill' + (g.sourceKey === activeKey ? ' is-selected' : '');
      pill.setAttribute('data-key', g.sourceKey);
      var dot = doc.createElement('span');
      dot.className = 'sfv-picker-dot ' + statusToDot(statusMap[g.sourceKey] || 'ok');
      var label = doc.createElement('span');
      label.className = 'sfv-picker-pill-label';
      label.textContent = g.sourceName || ('源 ' + (gi + 1));
      pill.appendChild(dot); pill.appendChild(label);
      pill.addEventListener('click', function () { activate(g.sourceKey); });
      tabbar.appendChild(pill);
      pillEls[g.sourceKey] = pill;
    });
    root.appendChild(tabbar);

    // A4：筛选条容器（位于 Tab 栏与列表之间；内容由 renderFilterBar 重画）
    filterBoxEl = doc.createElement('div');
    filterBoxEl.className = 'sfv-picker-filter';
    root.appendChild(filterBoxEl);

    // 片源多时 Tab 栏被截断且滚动条已隐藏——滚轮映射为横向滚动是唯一的滚动发现路径。
    // passive:false 保证 Chromium 下 preventDefault 生效（阻止穿透滚背后页面）。
    tabbar.addEventListener('wheel', function (e) {
      e.preventDefault();
      var dx = Math.abs(e.deltaX || 0) > Math.abs(e.deltaY || 0) ? e.deltaX : e.deltaY;
      tabbar.scrollLeft += dx;
    }, { passive: false });

    // ---- 源内条目容器（每源一个 section，仅激活源显示）----
    var list = doc.createElement('div');
    list.className = 'sfv-picker-list';
    if (!groups.length) {
      var empty = doc.createElement('div');
      empty.className = 'sfv-picker-empty';
      empty.textContent = '没有可用的播放源，试试其它影片或手动导入片源。';
      list.appendChild(empty);
    } else {
      groups.forEach(function (g) {
        var sec = doc.createElement('div');
        sec.className = 'sfv-picker-source' + (g.sourceKey === activeKey ? ' is-active' : '');
        sec.setAttribute('data-key', g.sourceKey);
        // 阶段2 流式：预建 groups 时（无初始候选）显示「搜索中」占位
        if (!g.items.length) {
          var ph = doc.createElement('div');
          ph.className = 'sfv-picker-source-ph';
          ph.textContent = '搜索中…';
          sec.appendChild(ph);
        }
        list.appendChild(sec);
        sectionEls[g.sourceKey] = sec;
      });
    }
    root.appendChild(list);

    // A4：按当前筛选/排序渲染各行 + 挂载筛选条（放在 list 之前）
    applyPanelView();

    (doc.body || doc.documentElement).appendChild(backdrop);
    (doc.body || doc.documentElement).appendChild(root);
    doc.body.classList.add('sfv-picker-open');

    // Esc 关闭：捕获阶段 + stopPropagation，确保详情页/浏览层不再抢这次按键
    onEsc = function (ev) {
      if (ev.key === 'Escape' || ev.keyCode === 27) {
        ev.preventDefault();
        ev.stopPropagation();
        close();
      }
    };
    doc.addEventListener('keydown', onEsc, true);

    // 入场动画（轻量，不用 GSAP）
    requestAnimationFrame(function () {
      if (root) root.classList.add('sfv-picker-in');
    });
  }

  function makeRow(c, i) {
    var doc = d();
    var row = doc.createElement('button');
    row.type = 'button';
    row.className = 'sfv-picker-row';
    row.setAttribute('data-idx', String(i));
    var ic = doc.createElement('span');
    ic.className = 'sfv-picker-row-ic';
    ic.textContent = (c.kind === 'kazumi') ? '🛰' : '📡';
    var badge = doc.createElement('span');
    badge.className = 'sfv-picker-row-badge ' + (c.isEmbed ? 'sfv-picker-badge-embed' : 'sfv-picker-badge-direct');
    // 六期 B5：BT 种子候选展示「BT」语义，不再误称「直链」（无 http 直链可播）。
    var isBtCandidate = (c.kind === 'torznab') || c.siteKind === 'torznab';
    badge.textContent = isBtCandidate ? 'BT' : (c.isEmbed ? '内嵌' : '直链');
    // A4 画质徽章：读取 enrich 产出的事实字段（resolutionClass/sourceQuality/bitrateKbps/
    // hdr/dolbyVision/containerFormat）。铁律不变：无事实不渲染，绝不出现「未知」。
    // mode=text（文本推断）与 probe/manifest（实测/清单）以 data-mode + 样式区分；
    // 副标只在 probe/manifest 下给出。先写主标签文本再挂副标节点（兼容既有选择器读取）。
    var bm = badgeModelFor(c);
    var qchip = null;
    if (bm && bm.show) {
      qchip = doc.createElement('span');
      qchip.className = 'sfv-picker-row-q' + (bm.mode ? ' sfv-picker-row-q--' + bm.mode : '');
      qchip.setAttribute('data-q', bm.main);
      if (bm.mode) qchip.setAttribute('data-mode', bm.mode);
      qchip.textContent = bm.main;
      if (bm.sub) {
        var qsub = doc.createElement('span');
        qsub.className = 'sfv-picker-row-q-sub';
        qsub.textContent = bm.sub;
        qchip.appendChild(qsub);
      }
    }
    // A4 来源站类别（CMS/Kazumi/drpy；无法识别则不渲染，绝不写「未知」）
    var siteEl = null;
    if (bm && bm.siteKind && bm.siteKind !== 'unknown') {
      var PF = panelFiltersApi();
      var siteLabel = (PF && typeof PF.sourceSiteLabel === 'function')
        ? PF.sourceSiteLabel(bm.siteKind) : bm.siteKind;
      if (siteLabel) {
        siteEl = doc.createElement('span');
        siteEl.className = 'sfv-picker-row-site';
        siteEl.setAttribute('data-site-kind', bm.siteKind);
        siteEl.textContent = siteLabel;
      }
    }
    // C1：推荐徽标（仅 best pick）+ 理由串（有固定枚举即展示；无则不渲染）。
    var rec = recommendModel(c);
    var recEl = null;
    var reasonEl = null;
    if (rec.recommended) {
      recEl = doc.createElement('span');
      recEl.className = 'sfv-picker-row-rec';
      recEl.textContent = '推荐';
    }
    if (rec.reasonText) {
      reasonEl = doc.createElement('span');
      reasonEl.className = 'sfv-picker-row-reason';
      reasonEl.textContent = rec.reasonText;
    }
    var txt = doc.createElement('span');
    txt.className = 'sfv-picker-row-txt';
    var rl = doc.createElement('span');
    rl.className = 'sfv-picker-row-label';
    rl.textContent = c.label || ('源 ' + (i + 1));
    var rs = doc.createElement('span');
    rs.className = 'sfv-picker-row-sub';
    rs.textContent = c.sub || '';
    txt.appendChild(rl); txt.appendChild(rs);
    var go = doc.createElement('span');
    go.className = 'sfv-picker-row-go';
    go.textContent = '播放 ▸';
    row.appendChild(ic); row.appendChild(badge);
    if (recEl) row.appendChild(recEl);
    if (qchip) row.appendChild(qchip);
    if (siteEl) row.appendChild(siteEl);
    if (reasonEl) row.appendChild(reasonEl);
    row.appendChild(txt); row.appendChild(go);
    row.addEventListener('click', function () { pick(i); });
    return row;
  }

  function pick(i) {
    var c = current && current[i];
    if (!c) return;
    var cb = onPick;
    close();
    if (cb) try { cb(c); } catch (e) { console.warn('[source-picker] onPick error:', e); }
  }

  /*
   * 阶段2 流式填充接口：更新某源 Tab 的状态点（不重建 DOM，仅换 class）。
   * @param {string} sourceKey
   * @param {string} status  'ok'|'none'|'captcha'|'error'|'wait'
   */
  function setStatus(sourceKey, status, note) {
    if (!sourceKey || !pillEls[sourceKey]) return;
    statusMap[sourceKey] = status;
    // 六期 B5：可选第三条参数携带自定义中文提示（错误态展示用）。
    // 非错误态清空旧提示，避免「上次失败原因」污染本次的「无结果」。
    if (status === 'error' && typeof note === 'string' && note) notesByKey[sourceKey] = note;
    else if (status !== 'error') delete notesByKey[sourceKey];
    var pill = pillEls[sourceKey];
    var dot = pill.querySelector('.sfv-picker-dot');
    if (dot) dot.className = 'sfv-picker-dot ' + statusToDot(status);
    // B2：状态点翻转时同步错误部件（none/error/captcha 显示，ok/wait 清除）。
    syncErrorWidget(sourceKey, status);
  }

  // ---------- B2：错误态部件（对齐 Kazumi GeneralErrorWidget + GeneralErrorButton，三态见 source_sheet.dart:314-356）----------

  function removeErrorWidget(sec) {
    if (!sec) return;
    var old = sec.querySelector('.sfv-picker-error');
    if (old && old.parentNode) old.parentNode.removeChild(old);
  }

  function syncErrorWidget(sourceKey, status) {
    var sec = sectionEls[sourceKey];
    if (!sec) return;
    if (status === 'none' || status === 'error' || status === 'captcha') {
      renderErrorWidget(sec, sourceKey, status);
    } else {
      removeErrorWidget(sec); // ok/wait：清除任何残留错误部件
    }
  }

  function makeBtn(label, cls, onClick) {
    var b = d().createElement('button');
    b.type = 'button';
    b.className = 'sfv-picker-ebtn ' + (cls || '');
    b.textContent = label;
    b.addEventListener('click', onClick);
    return b;
  }

  function renderErrorWidget(sec, sourceKey, status) {
    removeErrorWidget(sec);
    var name = (groups.filter(function (g) { return g.sourceKey === sourceKey; })[0] || {}).sourceName || sourceKey;
    var box = d().createElement('div');
    box.className = 'sfv-picker-error sfv-picker-error--' + status;
    var msg = d().createElement('div');
    msg.className = 'sfv-picker-error-msg';
    var actions = d().createElement('div');
    actions.className = 'sfv-picker-error-actions';

    if (status === 'captcha') {
      msg.textContent = name + ' 需要验证码验证';
      var ruleName = (groupRefs[sourceKey] && groupRefs[sourceKey].name) || name;
      actions.appendChild(makeBtn('进行验证', 'sfv-picker-ebtn--primary', function () {
        if (SFV.sourcePickerCaptcha && SFV.sourcePickerCaptcha.showCaptchaDialog) {
          SFV.sourcePickerCaptcha.showCaptchaDialog(sourceKey, ruleName, name);
        } else { toastMsg('验证组件未就绪'); }
      }));
      actions.appendChild(makeBtn('重试', '', function () {
        if (SFV.detailSource && SFV.detailSource.retrySource) SFV.detailSource.retrySource(sourceKey);
      }));
    } else if (status === 'none') {
      var noneBt = groupRefs[sourceKey] && groupRefs[sourceKey].kind === 'torznab';
      msg.textContent = notesByKey[sourceKey]
        ? (name + ' ' + notesByKey[sourceKey])
        : (name + ' 无结果 使用别名或左右滑动以切换到其他视频来源');
      // 六期 B5：种子检索无「别名」概念，只给手动关键词检索（复用 queryOneUnit 重查链）。
      if (!noneBt) {
        actions.appendChild(makeBtn('别名检索', '', function () { showAliasDialog(sourceKey, name); }));
      }
      actions.appendChild(makeBtn('手动检索', '', function () { showManualDialog(sourceKey, name); }));
    } else { // error
      msg.textContent = notesByKey[sourceKey]
        ? (name + ' ' + notesByKey[sourceKey])
        : (name + ' 检索失败 重试或左右滑动以切换到其他视频来源');
      actions.appendChild(makeBtn('重试', 'sfv-picker-ebtn--primary', function () {
        if (SFV.detailSource && SFV.detailSource.retrySource) SFV.detailSource.retrySource(sourceKey);
      }));
    }
    box.appendChild(msg);
    box.appendChild(actions);
    sec.appendChild(box);
  }

  // 轻量自包含 toast（不依赖外部模块）。
  function toastMsg(text) {
    if (!text) return;
    var doc = d();
    if (!doc || !doc.body) { console.warn('[source-picker] ' + text); return; }
    var t = doc.createElement('div');
    t.className = 'sfv-picker-toast';
    t.textContent = text;
    doc.body.appendChild(t);
    setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, 2400);
  }

  // 通用模态：返回 close 函数（B2 别名/手动检索弹窗复用）。
  function openModal(build) {
    var doc = d();
    if (!doc || !doc.body) return function () {};
    var backdrop = doc.createElement('div');
    backdrop.className = 'sfv-picker-modal-backdrop';
    backdrop.addEventListener('click', function (e) { if (e.target === backdrop) close2(backdrop); });
    var card = doc.createElement('div');
    card.className = 'sfv-picker-modal';
    backdrop.appendChild(card);
    build(card, function () { close2(backdrop); });
    doc.body.appendChild(backdrop);
    requestAnimationFrame(function () { if (backdrop) backdrop.classList.add('is-in'); });
    return function () { close2(backdrop); };
  }
  function close2(backdrop) {
    if (backdrop && backdrop.parentNode) backdrop.parentNode.removeChild(backdrop);
  }

  // B2 别名检索：列出该源累积别名，选中即用该别名重查（对齐 Kazumi showAliasSearchDialog）。
  function showAliasDialog(sourceKey, sourceName) {
    var aliases = aliasesByKey[sourceKey] || [];
    if (!aliases.length) { toastMsg('无可用别名，试试手动检索'); return; }
    openModal(function (card, close) {
      var h = d().createElement('div'); h.className = 'sfv-picker-modal-title';
      h.textContent = '选择别名 · ' + sourceName;
      card.appendChild(h);
      var list = d().createElement('div'); list.className = 'sfv-picker-alias-list';
      aliases.forEach(function (a) {
        var row = d().createElement('button'); row.type = 'button';
        row.className = 'sfv-picker-alias'; row.textContent = a;
        row.addEventListener('click', function () {
          close();
          if (SFV.detailSource && SFV.detailSource.searchSourceWithKeyword) {
            SFV.detailSource.searchSourceWithKeyword(sourceKey, a);
          }
        });
        list.appendChild(row);
      });
      card.appendChild(list);
    });
  }

  // B2 手动检索：输入关键词 → 加入别名 store → 用该词重查（对齐 Kazumi showCustomSearchDialog）。
  function showManualDialog(sourceKey, sourceName) {
    openModal(function (card, close) {
      var h = d().createElement('div'); h.className = 'sfv-picker-modal-title';
      h.textContent = '输入别名 · ' + sourceName;
      card.appendChild(h);
      var input = d().createElement('input');
      input.type = 'text'; input.className = 'sfv-picker-input';
      input.placeholder = '自定义搜索关键词';
      card.appendChild(input);
      var bar = d().createElement('div'); bar.className = 'sfv-picker-error-actions';
      bar.appendChild(makeBtn('取消', '', close));
      bar.appendChild(makeBtn('确认', 'sfv-picker-ebtn--primary', function () {
        var kw = (input.value || '').trim();
        if (!kw) { toastMsg('关键词不能为空'); return; }
        if (!aliasesByKey[sourceKey]) aliasesByKey[sourceKey] = [];
        if (aliasesByKey[sourceKey].indexOf(kw) < 0) aliasesByKey[sourceKey].push(kw);
        close();
        if (SFV.detailSource && SFV.detailSource.searchSourceWithKeyword) {
          SFV.detailSource.searchSourceWithKeyword(sourceKey, kw);
        }
      }));
      card.appendChild(bar);
      setTimeout(function () { if (input.focus) input.focus(); }, 30);
    });
  }

  /*
   * 阶段2 流式填充接口：先开弹窗（groups 已建、section 空），
   * 待某源搜索完成后调用本函数增量填充该源卡片并刷新状态点/计数。
   * @param {string} sourceKey
   * @param {Array}  items  [{ i, c }] 该源命中候选（i=扁平下标，c=候选对象）
   */
  function appendSource(sourceKey, items) {
    if (!sourceKey || !sectionEls[sourceKey]) return;
    // A4：g.items 为该源唯一真相——增量并入后统一走 renderGroupRows
    // （自带过滤/排序；同下标去重防止重查重叠时重复入池渲染）。
    var g = null;
    (groups || []).forEach(function (x) { if (x.sourceKey === sourceKey) g = x; });
    var list = Array.isArray(items) ? items : [];
    if (g) {
      var seen = {};
      g.items.forEach(function (e) { if (e) seen[e.i] = true; });
      list.forEach(function (ent) {
        if (!ent || seen[ent.i]) return;
        seen[ent.i] = true;
        g.items.push(ent);
      });
      renderGroupRows(g);
    }
    // 更新该源状态点：按源内累积条目判定（重查落空/全重叠时本轮无新增，但旧条目仍在，
    // 不得翻成 none 冒出「无结果」部件）。注意用 g.items 而非可见行数——
    // 用户筛选把行隐藏时不得误判为「无结果」（A4）。
    var hasItems = g
      ? g.items.length > 0
      : sectionEls[sourceKey].querySelectorAll('.sfv-picker-row').length > 0;
    setStatus(sourceKey, hasItems ? 'ok' : 'none');
    // 更新标题计数
    updateCount();
    // A4：条目增量后来源类别可能首次可识别（如流式预建 groups 时筛选条还是空的），补画一次。
    renderFilterBar();
  }

  // 源内「等待中」占位（流式期间显示）
  function setSourceWaiting(sourceKey, waiting) {
    if (!sourceKey || !sectionEls[sourceKey]) return;
    var sec = sectionEls[sourceKey];
    var ph = sec.querySelector('.sfv-picker-source-ph');
    if (waiting) {
      if (!ph) {
        ph = d().createElement('div');
        ph.className = 'sfv-picker-source-ph';
        ph.textContent = '搜索中…';
        sec.appendChild(ph);
      }
    } else if (ph) {
      ph.parentNode.removeChild(ph);
    }
  }

  function updateCount() {
    if (!root) return;
    var sub = root.querySelector('.sfv-picker-subtitle');
    if (!sub) return;
    var total = 0, nSrc = 0;
    groups.forEach(function (g) {
      var sec = sectionEls[g.sourceKey];
      if (!sec) return;
      var rows = sec.querySelectorAll('.sfv-picker-row').length;
      total += rows;
      if (rows) nSrc++;
    });
    sub.textContent = groups.length
      ? (groups.length + ' 个数据源 · ' + total + ' 个命中条目')
      : '未找到播放源';
  }

  function isOpen() { return !!root; }

  SFV.sourcePicker = {
    open: open, close: close, isOpen: isOpen, setStatus: setStatus,
    appendSource: appendSource, setSourceWaiting: setSourceWaiting,
    showAliasDialog: showAliasDialog, showManualDialog: showManualDialog,
    // A4：面板筛选状态（跨次打开保留；调用方可经 open({filterState}) 播种）
    getFilterState: getFilterState, resetFilter: resetFilter,
    // A4：证据回填后的最小刷新通道（detail-source enrich onItem 调用）
    refresh: refresh,
    _test: {
      groupBySource: groupBySource, statusToDot: statusToDot,
      getTitle: function () { return currentTitle; },
      getGroupRef: function (k) { return groupRefs[k] || null; },
      renderErrorWidget: renderErrorWidget, removeErrorWidget: removeErrorWidget,
      syncErrorWidget: syncErrorWidget, toastMsg: toastMsg,
      badgeModelFor: badgeModelFor, visibleEntries: visibleEntries,
      // C1：推荐模型白名单/映射的可测出口（仅供测试；不影响面板行为）。
      recommendModel: recommendModel, REASON_LABELS: REASON_LABELS,
      collectSourceKinds: collectSourceKinds, applyPanelView: applyPanelView,
      renderFilterBar: renderFilterBar, getFilterBox: function () { return filterBoxEl; },
      getGroups: function () { return groups; }
    }
  };
})(typeof window !== 'undefined' ? window : this);
