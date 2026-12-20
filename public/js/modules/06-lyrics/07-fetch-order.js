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
//      里的 applyPreferredLyricsForCurrent 保证，本模块只在计划结构里显式登记 override。
//   4. lyricInterfaceMode ∈ {both, stage, desktop} 与既有 fx.particleLyrics / fx.desktopLyrics
//      双向同步，不新增第三套开关语义：模式是「两个既有开关的组合意图」，不是独立运行时开关。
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

// 旧键迁移：早期若写过无 -v1 后缀的同义键，读到时按同一 schema 解释（幂等，重复读结果一致）。
var LEGACY_LYRIC_FETCH_ORDER_STORE_KEYS = ['stellaflix-lyric-fetch-order'];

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

/**
 * 读取原始偏好文本（新键优先，兼容旧键）。
 * @returns {string|null}
 */
function readLyricFetchPreferenceText(storage) {
  var store = lyricFetchStorage(storage);
  if (!store) return null;
  try {
    var text = store.getItem(LYRIC_FETCH_ORDER_STORE_KEY);
    if (text == null) {
      for (var i = 0; i < LEGACY_LYRIC_FETCH_ORDER_STORE_KEYS.length; i++) {
        var legacy = store.getItem(LEGACY_LYRIC_FETCH_ORDER_STORE_KEYS[i]);
        if (legacy != null) { text = legacy; break; }
      }
    }
    return text == null ? null : String(text);
  } catch (_e) {
    return null;
  }
}

/**
 * 迁移/读取：把存储文本解析成 {order, interfaceMode}。
 * 缺键 → 默认顺序；JSON 损坏 / 结构异常 → 默认顺序且不抛错。
 * 幂等：同一存储反复调用结果一致，且不会写入（写由 saveLyricFetchPreferences 负责）。
 * @param {{getItem:function}|undefined} storage localStorage 或测试替身。
 * @returns {{order:string[], interfaceMode:string, migrated:boolean}}
 */
function migrateLyricFetchOrder(storage) {
  var text = readLyricFetchPreferenceText(storage);
  if (!text) {
    return {
      order: cloneLyricFetchOrder(LYRIC_FETCH_ORDER_DEFAULT),
      interfaceMode: LYRIC_INTERFACE_MODE_DEFAULT,
      migrated: false
    };
  }
  var raw = null;
  try { raw = JSON.parse(text); } catch (_e) { raw = null; }
  if (!raw || typeof raw !== 'object') {
    // 兼容「直接存数组」的旧写法。
    return {
      order: normalizeLyricFetchOrder(raw),
      interfaceMode: LYRIC_INTERFACE_MODE_DEFAULT,
      migrated: true
    };
  }
  var order = normalizeLyricFetchOrder(raw.order != null ? raw.order : raw.fetchOrder);
  var mode = normalizeLyricInterfaceMode(raw.interfaceMode != null ? raw.interfaceMode : raw.lyricInterfaceMode);
  return { order: order, interfaceMode: mode, migrated: true };
}

/** 便捷读取：当前生效顺序（数组副本）。 */
function readLyricFetchOrder(storage) {
  return migrateLyricFetchOrder(storage).order;
}

/** 便捷读取：当前生效「歌词界面」模式。 */
function readLyricInterfaceMode(storage) {
  return migrateLyricFetchOrder(storage).interfaceMode;
}

/**
 * 持久化顺序与界面模式（幂等写）。失败静默（隐私模式/存储禁用）。
 * @param {string[]} order 归一化后的顺序。
 * @param {string} mode 界面模式。
 * @param {{setItem:function}|undefined} storage localStorage 或测试替身。
 */
function saveLyricFetchPreferences(order, mode, storage) {
  var store = lyricFetchStorage(storage);
  if (!store) return false;
  var payload = {
    schema: LYRIC_FETCH_ORDER_SCHEMA,
    order: normalizeLyricFetchOrder(order),
    interfaceMode: normalizeLyricInterfaceMode(mode)
  };
  try {
    store.setItem(LYRIC_FETCH_ORDER_STORE_KEY, JSON.stringify(payload));
    return true;
  } catch (_e) {
    return false;
  }
}

function lyricTierMeta(id) {
  return LYRIC_FETCH_TIERS[id] || { label: id, group: 'online', kind: id };
}

/** 本地曲判定（与 13-playback-start-audio.js 的口径一致）。 */
function lyricIsLocalSong(song) {
  if (!song || typeof song !== 'object') return false;
  return !!(song.type === 'local' || song.source === 'local' || song.localUrl || song.localKey);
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
 *   - song：当前曲目（用于判定本地/在线、内嵌/旁挂、逐字特征、每曲覆盖）。
 *   - hasEmbeddedLyric / hasSidecarLyric / sidecarHasWords / hasOnlineSource / onlineSource /
 *     preferredLyricSource：显式覆盖（测试或调用方已掌握事实时用，省去对 song 的推断）。
 * @returns {{
 *   schema:string, order:string[],
 *   tiers:Array<{id:string,label:string,group:string,kind:string}>,
 *   skipped:Array<{id:string,reason:string}>,
 *   override:'custom'|'original'|'',
 *   overrideFirst:boolean, hasUsableTier:boolean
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

  var override = '';
  if (ctx.preferredLyricSource != null && ctx.preferredLyricSource !== '') override = String(ctx.preferredLyricSource);
  else if (song && typeof preferredLyricSourceForSong === 'function') {
    try { override = String(preferredLyricSourceForSong(song) || ''); } catch (_e) { override = ''; }
  }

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
    skipped: skipped,
    override: override,
    overrideFirst: override === 'custom',
    hasUsableTier: tiers.length > 0
  };
}

// ============================================================================
//  「歌词界面」模式：与既有 fx.particleLyrics / fx.desktopLyrics 双向同步
// ============================================================================

function applyLyricInterfaceModeFlags(mode) {
  var meta = LYRIC_INTERFACE_MODES[normalizeLyricInterfaceMode(mode)];
  if (typeof fx === 'undefined' || !fx) return false;
  fx.particleLyrics = !!meta.particle;
  fx.desktopLyrics = !!meta.desktop;
  return true;
}

/**
 * 当前生效模式：优先读持久化值；无持久化值时由两个既有开关反推；再退回默认 both。
 * @returns {'both'|'stage'|'desktop'}
 */
function currentLyricInterfaceMode() {
  // 只有用户显式保存过才以保存值为准；否则按既有开关反推（缺省等价现状，不改变既有行为）。
  var info = migrateLyricFetchOrder();
  if (info.migrated) return info.interfaceMode;
  var derived = (typeof fx !== 'undefined' && fx) ? lyricInterfaceModeFromFlags(fx.particleLyrics, fx.desktopLyrics) : null;
  return derived || LYRIC_INTERFACE_MODE_DEFAULT;
}

/**
 * 设置「歌词界面」模式并即时生效：写既有开关 → 落盘 → 刷新浮窗 → 刷新单选 UI。
 * @param {*} mode both|stage|desktop。
 * @param {object} [opts] storage / storageAdapter（测试用）。
 * @returns {boolean} 是否成功应用。
 */
function setLyricInterfaceMode(mode, opts) {
  opts = opts || {};
  var normalized = normalizeLyricInterfaceMode(mode);
  if (!applyLyricInterfaceModeFlags(normalized)) return false;
  saveLyricFetchPreferences(readLyricFetchOrder(opts.storage), normalized, opts.storage);
  try { if (typeof saveLyricLayout === 'function') saveLyricLayout({ user: true, reason: 'lyricInterfaceMode' }); } catch (_e) {}
  try { if (typeof applyDesktopLyricsState === 'function') applyDesktopLyricsState(true); } catch (_e) {}
  try { if (typeof updateFxInputs === 'function') updateFxInputs(); } catch (_e) {}
  refreshLyricInterfaceModeControls();
  return true;
}

/**
 * 由既有开关变化反推模式并回写（双向同步的「写」方向）。
 * 两个开关都关时不改变持久化模式（无对应语义），仅刷新 UI。
 * @returns {'both'|'stage'|'desktop'|null}
 */
function syncLyricInterfaceModeFromFlags(opts) {
  opts = opts || {};
  if (typeof fx === 'undefined' || !fx) return null;
  var derived = lyricInterfaceModeFromFlags(fx.particleLyrics, fx.desktopLyrics);
  if (derived) saveLyricFetchPreferences(readLyricFetchOrder(opts.storage), derived, opts.storage);
  refreshLyricInterfaceModeControls();
  return derived;
}

/** 启动期收敛：仅在已有持久化模式时落到既有开关；随后按开关反推一次，保证两端一致。 */
function reconcileLyricInterfaceMode() {
  if (typeof fx === 'undefined' || !fx) return;
  var info = migrateLyricFetchOrder();
  if (info.migrated && LYRIC_INTERFACE_MODES[info.interfaceMode]) applyLyricInterfaceModeFlags(info.interfaceMode);
  syncLyricInterfaceModeFromFlags();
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
  saveLyricFetchPreferences(order, currentLyricInterfaceMode());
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
  var mode = currentLyricInterfaceMode();
  var buttons = seg.querySelectorAll('[data-interface-mode]');
  Array.prototype.forEach.call(buttons, function (btn) {
    var active = btn.getAttribute('data-interface-mode') === mode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
}

// 点击单选（index.html inline onclick 入口）直接落到上方 setLyricInterfaceMode。

// ============================================================================
//  启动接线：延迟到整条模块链接评完成后再包一层 toggleFx，
//  这样既有的「桌面歌词」「粒子歌词」开关变化也能实时回写界面模式（双向同步）。
//  包装是幂等的；任何一步失败都静默退回原函数，不影响既有行为。
// ============================================================================
(function installLyricInterfaceModeBridge() {
  var installed = false;
  function wrap() {
    if (installed) return;
    // 先把持久化的界面模式落到既有开关（启动收敛），再包 toggleFx 实现实时双向同步。
    try { reconcileLyricInterfaceMode(); } catch (_e) {}
    try { refreshLyricFetchOrderControls(); } catch (_e) {}
    if (typeof toggleFx !== 'function') return;
    try {
      var original = toggleFx;
      var wrapped = function (key) {
        var result = original.apply(this, arguments);
        if (key === 'particleLyrics' || key === 'desktopLyrics') {
          try { syncLyricInterfaceModeFromFlags(); } catch (_e) {}
        }
        return result;
      };
      // function 声明在全局是可写绑定；window 赋值同样生效（inline onclick 走全局查找）。
      try { window.toggleFx = wrapped; } catch (_e) {}
      try { toggleFx = wrapped; } catch (_e) {}
      installed = true;
    } catch (_e) { /* best-effort */ }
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
