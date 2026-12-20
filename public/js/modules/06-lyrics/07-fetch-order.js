// ============================================================================
// 06-lyrics/07-fetch-order.js
// 批 B2：可配置歌词获取顺序 + 「歌词界面」设置收敛。
//
// 设计要点（与 2026-12-20 歌词能力补齐计划 Batch B2 对齐）：
//   1. 顺序是**数据驱动**的：LYRIC_FETCH_ORDER_DEFAULT 是唯一默认值，用户拖拽结果
//      持久化到 stellaflix-lyric-fetch-order-v1；取词链按数组顺序短路（前级可用即不再请求后级）。
//   2. 每级只复用既有取词函数（fetchLxLyricPayload / fetchLxLyricViaSearch / 本地曲字段），
//      本文件不重写任何平台请求逻辑。
//   3. 每曲覆盖（preferredLyricSourceForSong 语义）先于全局顺序生效——由 applyFetchedLyricResponse
//      里的 applyPreferredLyricsForCurrent 保证，本模块不重复登记。
//   4. lyricInterfaceMode ∈ {both, stage, desktop} 只是「用户显式选择的意图」，
//      唯一真相源是既有 fx.particleLyrics / fx.desktopLyrics：
//      - 只有用户在新 UI 单选里显式选择时才写开关 + 持久化，并带 explicit:true；
//      - 启动收敛只应用已在的显式意图一次，绝不把从开关反推的模式落盘；
//      - 其余路径（歌词键、桌面浮窗 IPC、预设）直接改开关，单选只做单向显示刷新。
//      两个开关都关没有对应模式（currentLyricInterfaceMode 返回 null），UI 不点亮任何项。
//   5. 纯函数 resolveLyricFetchPlan(order, ctx) 供单测；读取/迁移函数对坏值一律回退默认、不抛错。
//
// 已知边界（B2 范围外，见计划文档「已知设计取舍」）：
//   本地曲（embedded/sidecar）在播放链里由 05-playback/13-playback-start-audio.js 的
//   applyLocalTrackLyricOnDemand 先于联网取词落地，因此「内嵌/旁挂优先」在现状下天然成立；
//   本模块的本地级仍在 fetchLyric 内真实接线（在线曲携带本地词、或手工调用时可控），
//   并把顺序选择变成显式、可测的数据。
// ============================================================================

var LYRIC_FETCH_ORDER_SCHEMA = 'lyric-fetch-order-v1';
var LYRIC_FETCH_ORDER_STORE_KEY = 'stellaflix-lyric-fetch-order-v1';

// 默认顺序：内嵌 → 旁挂逐字 → 旁挂 LRC → 在线逐字 → 在线 LRC → 聚合搜索补齐。
// 顺序即优先级，可被用户拖拽重排。
var LYRIC_FETCH_ORDER_DEFAULT = [
  'inline',
  'sidecar-word',
  'sidecar-lrc',
  'online-word',
  'online-lrc',
  'search'
];

// 层级元数据：label 为用户可见文案（中文），group/kind 供 UI 分组与计划判定使用。
var LYRIC_FETCH_TIERS = {
  'inline': { label: '内嵌歌词', group: 'local', kind: 'embedded' },
  'sidecar-word': { label: '旁挂逐字（qrc/krc/yrc/eslrc/wordtime.lrc）', group: 'local', kind: 'sidecar-word' },
  'sidecar-lrc': { label: '旁挂 LRC', group: 'local', kind: 'sidecar-lrc' },
  'online-word': { label: '在线逐字（yrc/lxlyric）', group: 'online', kind: 'online-word' },
  'online-lrc': { label: '在线 LRC', group: 'online', kind: 'online-lrc' },
  'search': { label: '聚合搜索补齐', group: 'online', kind: 'search' }
};

var LYRIC_INTERFACE_MODES = {
  'both': { label: '舞台 + 桌面', particle: true, desktop: true },
  'stage': { label: '仅舞台', particle: true, desktop: false },
  'desktop': { label: '仅桌面', particle: false, desktop: true }
};
var LYRIC_INTERFACE_MODE_DEFAULT = 'both';

function cloneLyricFetchOrder(order) {
  return (Array.isArray(order) ? order.slice() : LYRIC_FETCH_ORDER_DEFAULT.slice()).filter(function (id) {
    return Object.prototype.hasOwnProperty.call(LYRIC_FETCH_TIERS, id);
  });
}

/**
 * 归一化顺序：只保留已知层级 id、去重、保持出现顺序；空/坏值回退默认顺序。
 * 未知 id 直接丢弃（前端拖拽只会产出已知 id，脏数据不影响既有层级）。
 * @param {*} value 任意输入（数组/对象/字符串/undefined）。
 * @returns {string[]} 归一化后的层级 id 数组（非空）。
 */
function normalizeLyricFetchOrder(value) {
  var list = [];
  if (Array.isArray(value)) list = value;
  else if (value && typeof value === 'object' && Array.isArray(value.order)) list = value.order;
  else if (typeof value === 'string') {
    try {
      var parsed = JSON.parse(value);
      if (Array.isArray(parsed)) list = parsed;
      else if (parsed && typeof parsed === 'object' && Array.isArray(parsed.order)) list = parsed.order;
    } catch (_e) { list = []; }
  }
  var seen = Object.create(null);
  var out = [];
  for (var i = 0; i < list.length; i++) {
    var id = String(list[i] == null ? '' : list[i]);
    if (!Object.prototype.hasOwnProperty.call(LYRIC_FETCH_TIERS, id)) continue;
    if (seen[id]) continue;
    seen[id] = true;
    out.push(id);
  }
  // 丢失全部层级（脏值）时回退默认，保证取词链永不为空。
  return out.length ? out : cloneLyricFetchOrder(LYRIC_FETCH_ORDER_DEFAULT);
}

/**
 * 归一化「歌词界面」模式：合法值原样返回，其余回退默认 both。
 * @param {*} value 任意输入。
 * @returns {'both'|'stage'|'desktop'}
 */
function normalizeLyricInterfaceMode(value) {
  var mode = String(value == null ? '' : value);
  return Object.prototype.hasOwnProperty.call(LYRIC_INTERFACE_MODES, mode) ? mode : LYRIC_INTERFACE_MODE_DEFAULT;
}

/**
 * 由两个既有开关反推界面模式（双向同步的「读」方向）。
 * 两个都关没有对应模式（不新增第四种语义），返回 null 表示「保持上一次模式不变」。
 * @param {boolean} particle fx.particleLyrics。
 * @param {boolean} desktop fx.desktopLyrics。
 * @returns {'both'|'stage'|'desktop'|null}
 */
function lyricInterfaceModeFromFlags(particle, desktop) {
  if (particle && desktop) return 'both';
  if (particle && !desktop) return 'stage';
  if (!particle && desktop) return 'desktop';
  return null;
}

function lyricFetchStorage(storage) {
  if (storage && typeof storage.getItem === 'function') return storage;
  if (typeof localStorage !== 'undefined' && localStorage && typeof localStorage.getItem === 'function') return localStorage;
  return null;
}

/** 读取已存载荷对象（仅主键；无投机旧键）。 */
function readStoredLyricFetchPayload(storage) {
  var store = lyricFetchStorage(storage);
  if (!store) return null;
  try {
    var text = store.getItem(LYRIC_FETCH_ORDER_STORE_KEY);
    if (text == null) return null;
    var parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch (_e) {
    return null;
  }
}

/**
 * 迁移/读取：把存储文本解析成 {order, interfaceMode, explicit, migrated}。
 * 缺键 → 默认顺序；JSON 损坏 / 结构异常 → 默认顺序且不抛错。
 * explicit 表示「用户曾在新 UI 单选里显式选择过界面模式」，只有它才允许启动收敛覆盖开关。
 * 幂等：同一存储反复调用结果一致，且不会写入（写由 saveLyricFetchPreferences 负责）。
 * @param {{getItem:function}|undefined} storage localStorage 或测试替身。
 * @returns {{order:string[], interfaceMode:string, explicit:boolean, migrated:boolean}}
 */
function migrateLyricFetchOrder(storage) {
  var store = lyricFetchStorage(storage);
  var text = null;
  if (store) {
    try { text = store.getItem(LYRIC_FETCH_ORDER_STORE_KEY); } catch (_e) { text = null; }
  }
  if (text == null) {
    return {
      order: cloneLyricFetchOrder(LYRIC_FETCH_ORDER_DEFAULT),
      interfaceMode: LYRIC_INTERFACE_MODE_DEFAULT,
      explicit: false,
      migrated: false
    };
  }
  var raw = null;
  try { raw = JSON.parse(text); } catch (_e) { raw = null; }
  if (Array.isArray(raw)) {
    // 兼容「直接存数组」的旧写法：只有顺序、没有界面模式意图。
    return {
      order: normalizeLyricFetchOrder(raw),
      interfaceMode: LYRIC_INTERFACE_MODE_DEFAULT,
      explicit: false,
      migrated: true
    };
  }
  if (!raw || typeof raw !== 'object') {
    return {
      order: normalizeLyricFetchOrder(null),
      interfaceMode: LYRIC_INTERFACE_MODE_DEFAULT,
      explicit: false,
      migrated: true
    };
  }
  var order = normalizeLyricFetchOrder(raw.order != null ? raw.order : raw.fetchOrder);
  var mode = normalizeLyricInterfaceMode(raw.interfaceMode != null ? raw.interfaceMode : raw.lyricInterfaceMode);
  return { order: order, interfaceMode: mode, explicit: raw.explicit === true, migrated: true };
}

/** 便捷读取：当前生效顺序（数组副本）。 */
function readLyricFetchOrder(storage) {
  return migrateLyricFetchOrder(storage).order;
}

/** 便捷读取：当前持久化的「歌词界面」意图（非运行时真相）。 */
function readLyricInterfaceMode(storage) {
  return migrateLyricFetchOrder(storage).interfaceMode;
}

/**
 * 底层写入：顺序 + 界面模式（幂等）。失败静默（隐私模式/存储禁用）。
 * @param {string[]} order 归一化后的顺序。
 * @param {string} mode 界面模式。
 * @param {{setItem:function}|undefined} storage localStorage 或测试替身。
 * @param {{explicit:boolean}} [opts] explicit=true 表示用户显式选择了该模式。
 */
function saveLyricFetchPreferences(order, mode, storage, opts) {
  var store = lyricFetchStorage(storage);
  if (!store) return false;
  var payload = {
    schema: LYRIC_FETCH_ORDER_SCHEMA,
    order: normalizeLyricFetchOrder(order),
    interfaceMode: normalizeLyricInterfaceMode(mode)
  };
  if (opts && opts.explicit) payload.explicit = true;
  try {
    store.setItem(LYRIC_FETCH_ORDER_STORE_KEY, JSON.stringify(payload));
    return true;
  } catch (_e) {
    return false;
  }
}

/** 只更新顺序：保留既有界面模式与显式标记，避免拖拽排序覆盖用户显式选择。 */
function saveLyricFetchOrder(order, storage) {
  var existing = readStoredLyricFetchPayload(storage) || {};
  return saveLyricFetchPreferences(
    order,
    existing.interfaceMode != null ? existing.interfaceMode : LYRIC_INTERFACE_MODE_DEFAULT,
    storage,
    { explicit: existing.explicit === true }
  );
}

/** 用户显式选择界面模式：保留既有顺序，写模式并打 explicit 标记。 */
function saveLyricInterfaceModePreference(mode, storage) {
  var existing = readStoredLyricFetchPayload(storage) || {};
  var order = existing.order != null ? existing.order : LYRIC_FETCH_ORDER_DEFAULT;
  return saveLyricFetchPreferences(order, mode, storage, { explicit: true });
}

function lyricTierMeta(id) {
  return LYRIC_FETCH_TIERS[id] || { label: id, group: 'online', kind: id };
}

/** 本地歌词文本（内嵌口径；旁挂另行按 lyricSource==='sidecar' 提取）。 */
function lyricLocalTextForSong(song) {
  if (!song || typeof song !== 'object') return '';
  var source = String(song.lyricSource || '');
  if (source === 'custom' || source === 'sidecar') return '';
  return String(song.lyric || song.localLyricText || '');
}

/** 旁挂歌词文本。 */
function lyricSidecarTextForSong(song) {
  if (!song || typeof song !== 'object') return '';
  if (String(song.lyricSource || '') !== 'sidecar') return '';
  return String(song.lyric || song.localLyricText || '');
}

// 逐字时间轴特征：增强 LRC / wordtime 的行内 <mm:ss.xx> 标签。
// （B1 会把旁挂统一序列化成行级 LRC，所以这条特征通常只在保真链保留逐字时命中。）
var LYRIC_WORD_TIMING_INLINE_RE = /<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})>/;

function lyricTextHasWordTiming(text) {
  return LYRIC_WORD_TIMING_INLINE_RE.test(String(text || ''));
}

function lyricOnlineSourceForSong(song) {
  if (typeof lxLyricSourceForSong === 'function') {
    try { return lxLyricSourceForSong(song); } catch (_e) { return ''; }
  }
  return '';
}

/**
 * 纯函数：把用户配置的顺序解析成可执行的取词计划。
 *
 * @param {string[]|*} order 用户顺序（未归一化也可，内部走 normalize）。
 * @param {object} [ctx] 上下文：
 *   - song：当前曲目（用于判定本地/在线、内嵌/旁挂、逐字特征）。
 *   - hasEmbeddedLyric / hasSidecarLyric / sidecarHasWords / hasOnlineSource / onlineSource：
 *     显式覆盖（测试或调用方已掌握事实时用，省去对 song 的推断）。
 * @returns {{
 *   schema:string, order:string[],
 *   tiers:Array<{id:string,label:string,group:string,kind:string}>,
 *   skipped:Array<{id:string,reason:string}>
 * }}
 */
function resolveLyricFetchPlan(order, ctx) {
  ctx = ctx || {};
  var song = ctx.song || null;
  var ids = normalizeLyricFetchOrder(order);

  var localText = lyricLocalTextForSong(song);
  var sidecarText = lyricSidecarTextForSong(song);
  var hasEmbedded = Object.prototype.hasOwnProperty.call(ctx, 'hasEmbeddedLyric')
    ? !!ctx.hasEmbeddedLyric
    : !!localText;
  var hasSidecar = Object.prototype.hasOwnProperty.call(ctx, 'hasSidecarLyric')
    ? !!ctx.hasSidecarLyric
    : !!sidecarText;
  var sidecarHasWords = Object.prototype.hasOwnProperty.call(ctx, 'sidecarHasWords')
    ? !!ctx.sidecarHasWords
    : lyricTextHasWordTiming(sidecarText);
  var onlineSource = Object.prototype.hasOwnProperty.call(ctx, 'onlineSource')
    ? String(ctx.onlineSource || '')
    : lyricOnlineSourceForSong(song);
  var hasOnline = Object.prototype.hasOwnProperty.call(ctx, 'hasOnlineSource')
    ? !!ctx.hasOnlineSource
    : !!onlineSource;

  var tiers = [];
  var skipped = [];
  ids.forEach(function (id) {
    var meta = lyricTierMeta(id);
    var applicable = true;
    var reason = '';
    if (id === 'inline') {
      if (!hasEmbedded) { applicable = false; reason = 'no-embedded'; }
    } else if (id === 'sidecar-word') {
      if (!hasSidecar) { applicable = false; reason = 'no-sidecar'; }
      else if (!sidecarHasWords) { applicable = false; reason = 'sidecar-line-only'; }
    } else if (id === 'sidecar-lrc') {
      if (!hasSidecar) { applicable = false; reason = 'no-sidecar'; }
    } else if (id === 'online-word' || id === 'online-lrc') {
      if (!hasOnline) { applicable = false; reason = 'no-online-source'; }
    } else if (id === 'search') {
      // 聚合搜索恒可用（能否搜到由运行时决定）；无歌名时会自然返回 null。
      applicable = true;
    }
    if (applicable) tiers.push({ id: id, label: meta.label, group: meta.group, kind: meta.kind });
    else skipped.push({ id: id, reason: reason });
  });

  return {
    schema: LYRIC_FETCH_ORDER_SCHEMA,
    order: ids.slice(),
    tiers: tiers,
    skipped: skipped
  };
}

// ============================================================================
//  「歌词界面」模式：fx.particleLyrics / fx.desktopLyrics 是唯一真相源
// ============================================================================

function applyLyricInterfaceModeFlags(mode) {
  var meta = LYRIC_INTERFACE_MODES[normalizeLyricInterfaceMode(mode)];
  if (typeof fx === 'undefined' || !fx) return false;
  fx.particleLyrics = !!meta.particle;
  fx.desktopLyrics = !!meta.desktop;
  return true;
}

/**
 * 当前生效模式：只由两个既有开关反推，不读持久化值。
 * 两个开关都关返回 null（没有第四种语义），UI 据此不点亮任何单选项。
 * @returns {'both'|'stage'|'desktop'|null}
 */
function currentLyricInterfaceMode() {
  if (typeof fx === 'undefined' || !fx) return null;
  return lyricInterfaceModeFromFlags(!!fx.particleLyrics, !!fx.desktopLyrics);
}

/**
 * 设置「歌词界面」模式并即时生效：写既有开关 → 显式落盘 → 刷新浮窗 → 刷新单选 UI。
 * @param {*} mode both|stage|desktop。
 * @param {object} [opts] storage（测试用）。
 * @returns {boolean} 是否成功应用。
 */
function setLyricInterfaceMode(mode, opts) {
  opts = opts || {};
  var normalized = normalizeLyricInterfaceMode(mode);
  if (!applyLyricInterfaceModeFlags(normalized)) return false;
  saveLyricInterfaceModePreference(normalized, opts.storage);
  try { if (typeof saveLyricLayout === 'function') saveLyricLayout({ user: true, reason: 'lyricInterfaceMode' }); } catch (_e) {}
  try { if (typeof applyDesktopLyricsState === 'function') applyDesktopLyricsState(true); } catch (_e) {}
  try { if (typeof updateFxInputs === 'function') updateFxInputs(); } catch (_e) {}
  refreshLyricInterfaceModeControls();
  return true;
}

/**
 * 单向显示联动：把两个既有开关做成存取器，任何路径（toggleFx / 歌词键 /
 * 桌面浮窗 IPC / 预设）改写开关时只刷新单选显示，绝不回写存储。
 * 幂等；属性不可配置或定义失败时静默跳过。
 */
function installLyricFlagRefreshObservers() {
  if (typeof fx === 'undefined' || !fx || typeof Object.defineProperty !== 'function') return;
  var keys = ['particleLyrics', 'desktopLyrics'];
  keys.forEach(function (key) {
    try {
      var desc = Object.getOwnPropertyDescriptor(fx, key);
      if (desc && !desc.configurable) return;
      var value = desc ? desc.value : fx[key];
      Object.defineProperty(fx, key, {
        configurable: true,
        enumerable: true,
        get: function () { return value; },
        set: function (next) {
          value = next;
          try { refreshLyricInterfaceModeControls(); } catch (_e) {}
        }
      });
    } catch (_e) { /* best-effort */ }
  });
}

/**
 * 启动期收敛：只在用户曾显式选择过（explicit:true）时把意图落到开关一次。
 * 禁止把从开关反推的模式落盘；无显式保存时不动既有开关。
 */
function reconcileLyricInterfaceMode() {
  if (typeof fx === 'undefined' || !fx) return;
  var info = migrateLyricFetchOrder();
  if (info.migrated && info.explicit && LYRIC_INTERFACE_MODES[info.interfaceMode]) {
    applyLyricInterfaceModeFlags(info.interfaceMode);
  }
}

// ============================================================================
//  UI：歌词外观 fold 内的「歌词获取顺序」可排序列表 + 「歌词界面」单选
// ============================================================================

var lyricFetchOrderUiState = { draggingId: null };

function renderLyricFetchOrderList() {
  var host = typeof document !== 'undefined' ? document.getElementById('lyric-fetch-order') : null;
  if (!host) return;
  var order = readLyricFetchOrder();
  host.innerHTML = '';
  order.forEach(function (id, index) {
    var meta = lyricTierMeta(id);
    var row = document.createElement('div');
    row.className = 'lyric-fetch-order-item';
    row.setAttribute('data-tier', id);
    row.setAttribute('draggable', 'true');

    var handle = document.createElement('span');
    handle.className = 'lyric-fetch-order-handle';
    handle.textContent = '≡';
    handle.setAttribute('aria-hidden', 'true');

    var label = document.createElement('span');
    label.className = 'lyric-fetch-order-label';
    label.textContent = meta.label;

    var actions = document.createElement('span');
    actions.className = 'lyric-fetch-order-actions';
    var up = document.createElement('button');
    up.type = 'button';
    up.className = 'fx-mini-btn ghost';
    up.textContent = '上移';
    up.setAttribute('data-move', '-1');
    up.setAttribute('aria-label', '上移 ' + meta.label);
    var down = document.createElement('button');
    down.type = 'button';
    down.className = 'fx-mini-btn ghost';
    down.textContent = '下移';
    down.setAttribute('data-move', '1');
    down.setAttribute('aria-label', '下移 ' + meta.label);
    actions.appendChild(up);
    actions.appendChild(down);

    row.appendChild(handle);
    row.appendChild(label);
    row.appendChild(actions);

    row.addEventListener('dragstart', function (e) {
      lyricFetchOrderUiState.draggingId = id;
      try { e.dataTransfer.setData('text/plain', id); } catch (_e) {}
      try { e.dataTransfer.effectAllowed = 'move'; } catch (_e) {}
      row.classList.add('dragging');
    });
    row.addEventListener('dragend', function () {
      lyricFetchOrderUiState.draggingId = null;
      row.classList.remove('dragging');
    });
    row.addEventListener('dragover', function (e) {
      if (!lyricFetchOrderUiState.draggingId) return;
      e.preventDefault();
      try { e.dataTransfer.dropEffect = 'move'; } catch (_e) {}
      row.classList.add('drop-target');
    });
    row.addEventListener('dragleave', function () { row.classList.remove('drop-target'); });
    row.addEventListener('drop', function (e) {
      e.preventDefault();
      row.classList.remove('drop-target');
      var fromId = lyricFetchOrderUiState.draggingId || (e.dataTransfer && e.dataTransfer.getData('text/plain'));
      var toId = id;
      if (fromId && fromId !== toId) moveLyricFetchTier(fromId, toId);
      lyricFetchOrderUiState.draggingId = null;
    });
    row.addEventListener('click', function (e) {
      var btn = e.target && e.target.closest ? e.target.closest('[data-move]') : null;
      if (!btn) return;
      var delta = Number(btn.getAttribute('data-move')) || 0;
      moveLyricFetchTier(id, delta);
    });

    host.appendChild(row);
  });
}

function moveLyricFetchTier(id, offsetOrTarget) {
  var order = readLyricFetchOrder();
  var from = order.indexOf(id);
  if (from < 0) return false;
  var to = from;
  if (typeof offsetOrTarget === 'string') to = order.indexOf(offsetOrTarget);
  else to = from + (Number(offsetOrTarget) || 0);
  if (!isFinite(to) || to < 0) to = 0;
  if (to > order.length - 1) to = order.length - 1;
  if (to === from) return false;
  order.splice(from, 1);
  order.splice(to, 0, id);
  saveLyricFetchOrder(order);
  renderLyricFetchOrderList();
  showLyricFetchOrderToast(order);
  return true;
}

function showLyricFetchOrderToast(order) {
  try {
    if (typeof showToast === 'function') showToast('歌词获取顺序已更新');
  } catch (_e) {}
}

/** 用当前顺序重建列表并刷新「歌词界面」单选（供外部在启动/面板打开时调用）。 */
function refreshLyricFetchOrderControls() {
  renderLyricFetchOrderList();
  refreshLyricInterfaceModeControls();
}

function refreshLyricInterfaceModeControls() {
  var seg = typeof document !== 'undefined' ? document.getElementById('lyric-interface-mode-seg') : null;
  if (!seg) return;
  // mode 为 null（两个开关都关）时不点亮任何项，也不引入「全关」第四种语义。
  var mode = currentLyricInterfaceMode();
  var buttons = seg.querySelectorAll('[data-interface-mode]');
  Array.prototype.forEach.call(buttons, function (btn) {
    var active = mode != null && btn.getAttribute('data-interface-mode') === mode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
}

// 点击单选（index.html inline onclick 入口）直接落到上方 setLyricInterfaceMode。

// ============================================================================
//  启动接线：延迟到整条模块链接评完成后再收敛。
//  显式意图只应用一次；随后由 fx 存取器做单向显示刷新（不回写存储）。
// ============================================================================
(function installLyricInterfaceModeBridge() {
  function wrap() {
    try { reconcileLyricInterfaceMode(); } catch (_e) {}
    try { installLyricFlagRefreshObservers(); } catch (_e) {}
    try { refreshLyricFetchOrderControls(); } catch (_e) {}
  }
  if (typeof setTimeout === 'function') setTimeout(wrap, 0);
  else wrap();
})();

// 显式导出到 window，便于 inline onclick 与测试访问。
if (typeof window !== 'undefined') {
  try {
    window.LYRIC_FETCH_ORDER_DEFAULT = LYRIC_FETCH_ORDER_DEFAULT;
    window.resolveLyricFetchPlan = resolveLyricFetchPlan;
    window.normalizeLyricFetchOrder = normalizeLyricFetchOrder;
    window.migrateLyricFetchOrder = migrateLyricFetchOrder;
    window.readLyricFetchOrder = readLyricFetchOrder;
    window.readLyricInterfaceMode = readLyricInterfaceMode;
    window.lyricInterfaceModeFromFlags = lyricInterfaceModeFromFlags;
    window.currentLyricInterfaceMode = currentLyricInterfaceMode;
    window.setLyricInterfaceMode = setLyricInterfaceMode;
    window.refreshLyricFetchOrderControls = refreshLyricFetchOrderControls;
    window.renderLyricFetchOrderList = renderLyricFetchOrderList;
    window.moveLyricFetchTier = moveLyricFetchTier;
  } catch (_e) { /* best-effort */ }
}
