// 本地化音乐资料库 · 页面层（spec: 2026-10-18-local-music-library-design.md §1/§2/§4/§5）
// Task 5：三轴共用网格渲染器 + payload Map + 封面/头像三级兜底 + other 分界条 + 状态盒。
// 数据只来自 window.stellaMlibRead（读层给状态与文案，页面只显示、不改写、不重排）。
// DOM 约定：卡对象存 Map<element, card>，DOM 属性只放 data-mlib-id（见 spec §2 payload 条）。
// 本文件的 DOM 用法限定在 tests/helpers/mlib-fake-dom.js 实现的子集内
// （getElementById / querySelector(All) / createElement / classList / textContent /
//   setAttribute / innerHTML 赋值 / appendChild / dataset），假 DOM 测出来的结论才当真。
(function () {
  'use strict';

  var AXES = ['albums', 'artists', 'playlists'];
  var AXIS_CLASS_PREFIX = 'mlib-axis-';
  var AXIS_CLASS = {
    albums: 'mlib-axis-albums', artists: 'mlib-axis-artists', playlists: 'mlib-axis-playlists',
  };
  // 读层只给 action token，按钮文字归页面（spec §5 表里的动作列）
  var ACTION_LABEL = { import: '去导入', retry: '重试' };
  var STATE_TONE = { 'engine-missing': 'warn', error: 'warn' }; // empty/轴为空＝诚实空态，不涂警告色
  var DIVIDER_LABEL = '其他'; // 「其他」组的跨行分界标签（读层不管标签）
  // 图标是模块内静态字面量，永远不含卡数据
  var PLAY_GLYPH = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M9 5.5v13l10.5-6.5z"/></svg>';
  var MUSIC_GLYPH = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"' +
    ' stroke-linecap="round" aria-hidden="true" focusable="false">' +
    '<path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/></svg>';

  // 艺人简介区文案（批E-3）。来源固定写「网易云音乐」—— 抓取层只从这一家取数，不谎报成维基。
  var BIO_SOURCE_LABEL = '来源: 网易云音乐';
  var BIO_LINK_LABEL = '查看条目';
  var BIO_LINK_PREFIX = 'https://music.163.com/#/artist?id=';
  var BIO_TOGGLE_MORE = '展开';
  var BIO_TOGGLE_LESS = '收起';
  var BIO_COLLAPSE_CHARS = 120; // 约 4 行 × 30 字；超过才给「展开」
  var RELEASE_UNPLAYABLE_HINT = '暂无音源';

  // 网格卡数据：Map<DOM 节点, 读层卡对象>（值＝读层那张卡本身的引用，不复制、不回写）
  var gridPayload = new Map();
  // 艺人头像缓存（批E-4b）：艺名 → 头像地址。补墙抓到后写这里，**任何一次网格重绘都会自动带上头像**
  // （读层卡上没有 avatar 字段，只 patch DOM 的话一次重绘就前功尽弃）。
  var artistAvatarCache = Object.create(null);
  // 详情曲目行数据：Map<DOM 节点, 读层轨对象>（与网格同一做法，DOM 只放 data-mlib-track-id）
  var detailPayload = new Map();
  var requestSeq = 0;  // UI 侧请求序号：切轴/关闭/通知重绘期间的晚到旧响应一律丢弃（spec §3 并发口径）
  var playSeq = 0;     // 播放侧代数：**只代表用户动作**（切轴/关闭）——R 裁2：后台通知刷新不得作废用户已发出的播放
  var savedScrollTop = 0; // 进入二级详情前记录的网格滚动位置，返回时恢复（spec §2 滚动条）
  var renderedAxis = '';  // 本层上一次渲染的轴（关闭后 body 类被摘净时仍用它兜底脏补；不再是滚动闸）
  var detailEntity = null; // 当前详情实体 { axis, id, form }：通知到来时才知道该重绘哪一份（R1），form 由批D 分流判定
  var gridDirty = false;   // 详情开着时来过通知＝底下那份网格脏了，等 closeDetail 恢复滚动后再补（R1 ②③）

  window.__mlibGridPayloadForTests = gridPayload;
  window.__mlibDetailPayloadForTests = detailPayload;

  // ---------- 小工具 ----------

  // 与 05-playback/00-api-quality-output.js 的全局 escHtml 同一映射表；
  // 这里自带一份：04-shelf 段与 05-playback 段互不共享文件作用域，跨 bundle 引用全局是运气不是契约。
  var ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function esc(text) {
    return String(text == null ? '' : text).replace(/[&<>"']/g, function (c) { return ESC_MAP[c]; });
  }

  function byId(id) { return document.getElementById(id); }
  function el(tag) { return document.createElement(tag); }

  function drop(node) {
    if (node && node.parentNode) node.parentNode.removeChild(node);
  }

  function readLayer() { return window.stellaMlibRead || null; }

  // 首字母占位规则（spec §2 三级兜底）：拉丁取首个字母、中文取首个汉字、取不到＝空串（改画图标）
  function artistInitial(name) {
    var s = String(name || '').trim();
    if (!s) return '';
    var latin = s.match(/[A-Za-z]/);
    var han = s.match(/[㐀-䶿一-鿿]/);
    if (latin && han) return latin.index <= han.index ? latin[0].toUpperCase() : han[0];
    if (latin) return latin[0].toUpperCase();
    if (han) return han[0];
    var any = s.match(/[^\s\p{P}\p{S}]/u);
    return any ? any[0].toUpperCase() : '';
  }

  // 时长格式化：秒 → m:ss（spec §3 duration 为数值；纯数值格式化，不含任何本地化文案）。
  // 非数值/非正数一律空串——宁可留空，也不显示 "NaN:NaN" 或负数。
  function fmtDur(sec) {
    var n = Number(sec);
    if (!isFinite(n) || n <= 0) return '';
    n = Math.floor(n);
    var m = Math.floor(n / 60);
    var s = n % 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

  // ---------- 渲染：卡片 ----------

  // 专辑/歌单封面：有 URL 才出 img（URL 走属性赋值，不进 HTML 字符串，从构造上就没有注入面）；
  // 无封面＝只有 .stella-mlib-art 的底色占位，绝不画「蓝盘」SVG（首页快卡那套路子不在这里用）。
  // hero=true 只多挂一个 .stella-mlib-hero-art 尺寸类：详情头用大一号图块，取图与兜底链跟网格完全同源。
  function coverArt(card, hero) {
    var art = el('div');
    art.classList.add('stella-mlib-art');
    if (hero) art.classList.add('stella-mlib-hero-art');
    var url = String(card.cover || '').trim();
    if (!url) {
      art.classList.add('is-loaded'); // 占位没有图，微光不该空转
      return art;
    }
    var img = el('img');
    img.src = url;
    img.setAttribute('alt', '');
    img.setAttribute('loading', 'lazy');
    img.setAttribute('decoding', 'async');
    img.setAttribute('referrerpolicy', 'no-referrer');
    img.addEventListener('load', function () { art.classList.add('is-loaded'); });
    // 取不到图不显示破图：摘掉 img，退回底色占位（版面不跳）
    img.addEventListener('error', function () { art.classList.add('is-loaded'); drop(img); });
    art.appendChild(img);
    return art;
  }

  // 艺人头像三级兜底：代表图 → 名称首字母 → 音乐图标。**绝不用 card.cover（专辑封面）冒充**。
  // hero=true 同上：只放大图块，兜底链与网格完全一致。
  // 批E-4b：头像的真相源是**页面级缓存**（artistAvatarCache），不是读层卡上的 meta.avatar。
  // 原因：补墙拿到头像后网格可能整面重绘（通知、切轴回来），读层卡里并没有 avatar 字段，
  // 重绘出来的卡会退回首字母 —— 画面上就变成「明明抓到了却又不显示」。
  // 把头像存在页面里并让 artistArt 每次都查它，任何一次重绘都会自动带上头像。
  function artistArt(card, hero) {
    var art = el('div');
    art.classList.add('stella-mlib-artist-art');
    if (hero) art.classList.add('stella-mlib-hero-art');
    var initial = artistInitial(card.title);
    var ph = el('span');
    ph.classList.add('stella-mlib-artist-initial');
    if (initial) ph.textContent = initial;
    else { ph.classList.add('is-icon'); ph.innerHTML = MUSIC_GLYPH; }
    ph.setAttribute('aria-hidden', 'true');
    art.appendChild(ph); // 占位先落，图加载成功后才盖上去
    var title = String(card.title == null ? '' : card.title).trim();
    var avatar = String((card.meta && card.meta.avatar) || '').trim()
      || String(artistAvatarCache[title] || '').trim();
    if (avatar) {
      var img = el('img');
      img.classList.add('stella-mlib-artist-img');
      img.src = avatar;
      img.setAttribute('alt', '');
      img.setAttribute('loading', 'lazy');
      img.setAttribute('decoding', 'async');
      img.setAttribute('referrerpolicy', 'no-referrer');
      img.addEventListener('load', function () { art.classList.add('has-image'); });
      img.addEventListener('error', function () { art.classList.remove('has-image'); drop(img); });
      art.appendChild(img);
    }
    return art;
  }

  // 悬停播放钮只在方形封面上出现（专辑/歌单轴）；触屏设备由 CSS 的
  // html:not(.stella-mlib-has-hover) 分支隐藏，整张封面即播放入口（Task 8 接线）。
  function playButton(card, unplayableHint) {
    var btn = el('button');
    btn.classList.add('stella-mlib-play-btn');
    btn.setAttribute('type', 'button');
    btn.innerHTML = PLAY_GLYPH;
    if (!card.playable) {
      btn.disabled = true;
      if (unplayableHint) btn.setAttribute('title', unplayableHint);
    }
    return btn;
  }

  // 文案区：与 homeDashboardCardHtml 同一套「esc 文本拼接」模式（仓内既有模式），
  // 拼进 innerHTML 的一切文本都已转义；需要被检查的结构（封面/头像/播放钮）用 createElement。
  function metaRows(card) {
    var html = '<div class="stella-mlib-album-name">' + esc(card.title) + '</div>';
    if (String(card.sub == null ? '' : card.sub)) {
      html += '<div class="stella-mlib-album-sub">' + esc(card.sub) + '</div>';
    }
    return html;
  }

  function buildCard(axis, card, unplayableHint) {
    if (!card) return null;
    var node = el('article');
    node.classList.add('stella-mlib-album-card'); // 三轴共用同一张卡
    // 三轴的卡都是二级详情入口（getAlbumDetail/getArtistDetail/getPlaylistDetail），
    // 统一点亮可开态：CSS 靠 .is-openable 给指针手势（Task 5 刻意留白，本任务补上真相源）。
    node.classList.add('is-openable');
    if (axis === 'artists') node.classList.add('stella-mlib-artist-card');
    node.setAttribute('data-mlib-id', String(card.id == null ? '' : card.id));
    // 键盘可达（参照库 06-music-library.js:659 的卡带 tabindex="0"）：卡根进 Tab 序列，
    // Enter/Space 由 09 那条唯一的 keydown 监听按 click 同一套优先级判定分派。
    // 走 tabIndex 属性赋值（真 DOM 会反射成 tabindex），数据字段依旧一个都不进 DOM 属性。
    node.tabIndex = 0;
    var art = axis === 'artists' ? artistArt(card) : coverArt(card);
    if (axis !== 'artists') art.appendChild(playButton(card, unplayableHint));
    node.appendChild(art);
    var meta = el('div');
    meta.classList.add('stella-mlib-album-meta');
    meta.innerHTML = metaRows(card);
    node.appendChild(meta);
    return node;
  }

  function divider() {
    var d = el('div');
    d.classList.add('stella-mlib-artist-divider');
    d.setAttribute('role', 'separator');
    d.textContent = DIVIDER_LABEL;
    return d;
  }

  // 网格：顺序照读层（读层已排好），页面绝不 sort/重排。
  // 分界条只属于艺人轴：other 组（数字/符号/无拼音汉字）之前插一条跨整行的分界。
  function renderGrid(axis, cards, unplayableHint) {
    var grid = byId('mlib-grid');
    if (!grid) return;
    var list = Array.isArray(cards) ? cards.slice() : []; // 缓存返回的是共享引用：只读本地副本
    var prevBucket = '';
    if (axis === 'artists') {
      artistCardNodes = Object.create(null); // 每次重绘重建映射：旧节点已不在 DOM 里
      artistAxisNames = [];
    }
    list.forEach(function (card) {
      if (!card) return;
      var bucket = String(card.sortBucket || '');
      if (axis === 'artists' && bucket === 'other' && prevBucket !== 'other') grid.appendChild(divider());
      prevBucket = bucket;
      var node = buildCard(axis, card, unplayableHint);
      if (!node) return;
      grid.appendChild(node);
      gridPayload.set(node, card);
      if (axis === 'artists') {
        var name = String(card.title == null ? '' : card.title).trim();
        if (name) {
          artistCardNodes[name] = node; // 补墙回来后按名字就地换头像
          artistAxisNames.push(name);
        }
      }
    });
    // 批E-4：艺人轴渲染完才排一次空闲补墙（关掉开关时这里直接返回）。
    if (axis === 'artists' && artistAxisNames.length) scheduleArtistWarm(artistAxisNames);
  }

  // ---------- 渲染：状态盒 ----------

  function clearStateBox() {
    var box = byId('mlib-state-box');
    if (!box) return;
    box.innerHTML = ''; // 真 DOM 的 #mlib-state-box:empty 才 display:none
    box.removeAttribute('data-tone');
  }

  function stateRow(className, text) {
    var row = el('div');
    row.classList.add(className);
    row.textContent = text;
    return row;
  }

  // copy = getStateCopy 的 { heading, hint, action }（文案一字不改，页面只加动作按钮的字）
  // box 由调用方传入：网格态传 #mlib-state-box，详情态传列表区里的状态盒容器——同一套行/按钮逻辑。
  function fillStateBox(box, axis, copy, status) {
    if (!box) return;
    box.innerHTML = '';
    if (STATE_TONE[status]) box.setAttribute('data-tone', STATE_TONE[status]);
    else box.removeAttribute('data-tone');
    if (copy.heading) box.appendChild(stateRow('stella-mlib-state-heading', copy.heading));
    if (copy.hint) box.appendChild(stateRow('stella-mlib-state-hint', copy.hint));
    var label = copy.action ? ACTION_LABEL[copy.action] : null;
    if (!label) return;
    var btn = el('button');
    btn.classList.add('stella-mlib-state-btn');
    btn.setAttribute('type', 'button');
    btn.setAttribute('data-mlib-action', String(copy.action)); // 动作 token，非卡数据：Task 7 按它接线
    btn.textContent = label;
    box.appendChild(btn);
  }

  function renderStateBox(axis, copy, status) {
    fillStateBox(byId('mlib-state-box'), axis, copy, status);
  }

  // ---------- 壳层状态（真相源＝body 类） ----------

  function markActive(axis) {
    var body = document.body;
    if (!body) return;
    body.classList.add('mlib-active', AXIS_CLASS_PREFIX + axis);
    body.classList.remove('mlib-leaving');
    AXES.forEach(function (a) { if (a !== axis) body.classList.remove(AXIS_CLASS[a]); });
  }

  // body 类的摘除（active / leaving / detail-open / 轴类）整体归 09-mlib-bindings.js 的 420ms 让位复位（F3：单一属主）。
  // 本层不再自建离场 timer 抢着摘类；页面层负责的是在途请求作废、网格/状态盒清空与 #music-library 的 aria-hidden。
  // aria-hidden 是页面自己的可访问性真相源，关闭时就位（不等动画）。
  function setLayerAria(hidden) {
    var layer = byId('music-library');
    if (layer) layer.setAttribute('aria-hidden', hidden ? 'true' : 'false');
  }

  function clearGrid() {
    var grid = byId('mlib-grid');
    if (grid) grid.innerHTML = '';
    gridPayload.clear();
  }

  // R2（终审回批第2轮）：清网格与「作废在途整张播放」是两件事，第1轮把它们并在一处才引出探针②
  //（通知刷新走 clearGrid → 顺带 bump playSeq → 用户点了整张播放却一首都没入队）。
  // 这枚代数只由用户动作推进：切轴/开轴/关闭（R 裁2：后台数据变更不该取消用户已发出的播放意图）。
  function voidInflightPlayback() {
    playSeq += 1; // 切轴/关闭后晚到的详情响应一份都不许入队
  }

  // 桌面/hover 能力探测：结果落一个 html 根类，CSS 据此决定播放钮显隐与整封面点按。
  function syncHoverCapability() {
    var hasHover = false;
    try {
      hasHover = !!(window.matchMedia && window.matchMedia('(hover: hover)').matches);
    } catch (e) {
      hasHover = false; // 探测不了就按触屏处理：播放钮不铺满封面
    }
    var root = document.documentElement;
    if (root && root.classList) root.classList.toggle('stella-mlib-has-hover', hasHover);
  }
  syncHoverCapability();

  // ---------- 数据 → 视图 ----------

  function unplayableHintOf(read) {
    return typeof read.unplayableHint === 'function' ? String(read.unplayableHint() || '') : '';
  }

  // 缝抛错/读层缺失时的兜底态：形状同 error，文案仍走读层表（页面不自带文案）
  function syntheticError(axis, err) {
    return { axis: axis, cards: [], status: 'error', message: (err && err.message) || '' };
  }

  function paint(axis, result) {
    var read = readLayer();
    if (!read) return; // 读层未就绪：网格保持清空，不猜状态、不刷屏
    var copy = typeof read.getStateCopy === 'function'
      ? read.getStateCopy(axis, result)
      : { heading: '', hint: '', action: null };
    if (!copy) { // null＝正常有卡（Task 3 口径），必须先判空再碰 heading/hint/action
      clearStateBox();
      renderGrid(axis, result.cards, unplayableHintOf(read));
      return;
    }
    renderStateBox(axis, copy, result.status);
  }

  // 网格渲染主体：用户开轴（openAxis）与后台通知重绘（onSeamNotify / 返回脏补）共用这一条路，
  // 差别全部落在 opts 上——两条路必须分开，否则第1轮那种「通知顺手把用户的东西废掉」会重演：
  //   opts.pinTop     —— 是否把滚动钉回顶部。R 裁3（回参照库口径）：**每次 open 都钉**，
  //                       含同轴重开、关闭后重开、离场复活（参照库 06-music-library.js:1547-1548 在
  //                       openMusicLibrary 里每次打开都钉 0，没有「仅换轴才钉」这一档）。
  //                       后台重绘（通知刷新、closeDetail 后的脏补）**不钉**：那是把用户正在看的位置弹走的新骚扰。
  //   opts.userAction —— 是否代表用户动作：只有它作废在途整张播放（R 裁2）。
  // 同步清场（网格/payload/状态盒）两条路都做：新数据到位前绝不残留上一份。
  async function renderAxis(axis, opts) {
    var o = opts || {};
    var seq = ++requestSeq;
    renderedAxis = axis;
    syncHoverCapability();
    registerSeamWatch(); // F1：首次开库就把刷新回调登记进读层（订阅本身归 07）
    clearGrid();      // 同步清场：新数据到位前绝不残留上一轴的卡
    if (o.userAction) voidInflightPlayback(); // 只有用户动作作废在途播放（R 裁2）
    clearStateBox();
    markActive(axis); // body 类真相源＋轴类互斥
    setLayerAria(false);
    gridDirty = false; // 本轴正在重绘：脏位到此为止
    if (o.pinTop) {
      var sc = scrollEl();
      if (sc) sc.scrollTop = 0; // 用户开轴＝新版面从头看（参照库每次 open 都钉）
    }
    var read = readLayer();
    if (!read || typeof read.getAxisData !== 'function') return;
    var result;
    try {
      result = await read.getAxisData(axis);
    } catch (e) {
      result = syntheticError(axis, e);
    }
    if (seq !== requestSeq) return; // 晚到的旧响应：不覆盖新视图、不复活 payload
    paint(axis, result || { axis: axis, cards: [], status: 'error' });
  }

  // 用户开轴（三卡点击 / retry / 离场复活都走这里）：钉顶 + 作废在途播放。
  // 为什么不再判「换没换轴」：参照库那档就是每次 open 都钉；而通知刷新根本不走这条（见 onSeamNotify）。
  async function openAxis(axis) {
    return renderAxis(axis, { pinTop: true, userAction: true });
  }

  function close() {
    requestSeq += 1; // 在途渲染一并作废
    clearGrid();
    voidInflightPlayback(); // 关闭＝用户动作：在途整张播放一并作废
    clearStateBox();
    gridDirty = false; // 层都关了，脏位没有下一站可补
    var body = document.body;
    // 只点亮动画态（CSS 靠 body.mlib-leaving 起 .26s 离场过渡）；active/leaving/轴类的摘除一律由绑定层 420ms 负责。
    // 未开时连 leaving 都不点：没有动画可播，且残留复位同样归绑定层。
    if (body && body.classList && body.classList.contains('mlib-active')) {
      body.classList.add('mlib-leaving');
    }
    setLayerAria(true);
  }

  // ---------- F1（终审回批）＋ R1/R2（第2轮回批）：缝通知 → 详情开着重绘详情并把网格标脏，否则重绘现值轴 ----------
  // 读层 engine-missing 那句「导入……后这里会自动出现」的兑现路径：07 的 watchSeam 订缝并先 invalidate，
  // 本层只负责「要不要趁现在重画」。订阅/失效一律不在这里做（分层：页面不碰缝）。
  // 闸＝body 真相源：库开着（mlib-active 且不在 mlib-leaving）才重渲染；关着/让位途中直接返回，零渲染零请求。
  // 第2轮补的两条口径（都是第1轮接线留下的新破口，scoped 复审探针实锤）：
  //   · R 裁1：详情开着时来通知＝重取重绘那一份详情，网格标脏等返回再补——不是让 openAxis 判废在途详情留空白壳。
  //   · R 裁2：通知刷新这一路一律不 bump playSeq（作废在途整张播放只属于用户动作）。
  var seamWatchRegistered = false;

  // 现值轴从 body 现挂的 mlib-axis-* 推出（与绑定层同一口径），绝不缓存变量。
  function currentBodyAxis() {
    var body = document.body;
    if (!body || !body.classList) return '';
    var found = '';
    String(body.className || '').split(/\s+/).some(function (c) {
      if (c && c.indexOf(AXIS_CLASS_PREFIX) === 0) { found = c.slice(AXIS_CLASS_PREFIX.length); return true; }
      return false;
    });
    return found;
  }

  function onSeamNotify() {
    var body = document.body;
    if (!body || !body.classList) return;
    if (!body.classList.contains('mlib-active')) return;   // 库关着：什么都不画
    if (body.classList.contains('mlib-leaving')) return;   // 让位途中：别打断离场动画
    var axis = currentBodyAxis();
    if (!axis) return;
    if (body.classList.contains('mlib-detail-open')) {
      // R 裁1（spec §5 line 74）：rev 变化要**三轴+详情一起作废**。详情开着时的正确行为是
      // 「详情重新取数重绘」——既不是跳过刷新（数据就永久陈旧），也不是像第1轮那样让 openAxis
      // 把在途 openDetail 判废、留下一个还挂着 mlib-detail-open 的永久空白壳（探针①）。
      // 底下那份网格此刻被 CSS 遮着：只标脏，等 closeDetail 恢复完滚动再补一次重绘（R1 ②③）。
      gridDirty = true;
      var d = refreshDetail();
      if (d && typeof d.catch === 'function') d.catch(function () { /* 内部已兜底，只防 unhandled rejection */ });
      return;
    }
    // 网格就在屏幕上：直接重绘这一轴。走 renderAxis 的后台档——不钉顶（R3：通知是后台重绘，
    // 把用户正在看的位置弹走是新的骚扰）、不作废在途播放（R 裁2）。
    gridDirty = false;
    var r = renderAxis(axis, {});
    if (r && typeof r.catch === 'function') r.catch(function () { /* 同上 */ });
  }

  // 只登记一次：多轮开/关库共用同一个回调（订阅与监听数组的生命周期都在读层）。
  function registerSeamWatch() {
    if (seamWatchRegistered) return;
    var read = readLayer();
    if (!read || typeof read.watchSeam !== 'function') return; // 读层没这条契约＝没有自动刷新，不抛
    seamWatchRegistered = true;
    try { read.watchSeam(onSeamNotify); } catch (e) { /* 读层抛错也不拖累本页 */ }
  }

  // ---------- 二级详情（Task 6；批D 起按轴分流：弹窗轴/全屏页轴两条出口）----------
  // 只负责详情视图渲染 + 进入/返回滚动记录恢复 + body 类 mlib-detail-open（真相源，Task 7 依赖）。
  // 返回钮点击、ESC、播放接线全部归 Task 7/8：本层不监听任何事件，只暴露 openDetail/closeDetail（+ 批D 的 detailForm/currentDetail 判据面）。

  function scrollEl() { return byId('music-library-scroll'); }

  function setGridViewAria(hidden) {
    var g = byId('mlib-view-grid');
    if (g) g.setAttribute('aria-hidden', hidden ? 'true' : 'false'); // 详情压住网格时对读屏隐藏，返回恢复
  }

  // 批D（10-26）：详情形态按轴分流（参照库实态＝专辑/歌单弹窗、艺人全屏页）。
  // 判据只有这一处；09 的调用面（openDetail/closeDetail）与 body.mlib-detail-open 真相源都不动。
  // 属主划分：行与状态盒永远由本层的 buildTrackRow/renderTracks/fillStateBox 产出（弹窗也一样），
  // 15 只管窗口本体——一份行模板两处实现是本批最大回归风险，故禁止。
  var MODAL_AXES = { albums: true, playlists: true };
  function detailModalLayer() {
    var m = window.stellaMlibDetailModal;
    return (m && typeof m.renderInfo === 'function' && typeof m.tracksEl === 'function') ? m : null;
  }
  // 弹窗层缺席（15 未加载/未导出完整面）时自动降级 'page'，绝不抛错——本批中间态的兜底闸。
  function detailForm(axis) { return (MODAL_AXES[axis] && detailModalLayer()) ? 'modal' : 'page'; }

  // 行的落地容器：弹窗轴＝#mlib-detail-modal-tracks，全屏轴＝#mlib-detail-tracks
  function tracksHost(form) {
    if (form === 'modal') { var m = detailModalLayer(); return m ? m.tracksEl() : null; }
    return byId('mlib-detail-tracks');
  }

  // 清场按轴取容器：弹窗轴只清弹窗那份行容器（全屏 head/tracks 与它互不残留），全屏轴清全屏两处；
  // payload Map 两类容器共用同一份面（行永远由本层 buildTrackRow 造）。
  function clearDetail(form) {
    var hosts = form === 'modal'
      ? [tracksHost('modal')]
      : [byId('mlib-detail-tracks'), byId('mlib-detail-head'), byId('mlib-detail-sections'), byId('mlib-detail-more')];
    hosts.forEach(function (h) { if (h) h.innerHTML = ''; });
    detailPayload.clear();
  }

  // 头部只用 entity 原文字段（sub→eyebrow、title→标题）+ meta（曲目数 / 发行年）。
  // 曲目数带「首」量词是参照库自己的做法（07-album-detail.js:468/894 把 '<span>N 首</span>' 直接写在页面模块里），
  // 移植后该量词归页面所有（读层不产出详情曲目数的带单位串）；「首」不是读层状态文案表里的串，
  // 反硬编码源码守卫不拦它——是否集中归口交 Task 9 终审决定。除此之外不发明参照库没有的量词（如「分钟」）。
  // 批C-3：图块与文案并排成 hero（参照库 index.css:2969-3010）；轴别决定圆方，艺人永不领封面。
  function renderDetailHead(axis, entity, enrich, tracks) {
    var head = byId('mlib-detail-head');
    if (!head) return;
    head.innerHTML = '';
    var e = entity || {};

    var hero = el('div');
    hero.classList.add('stella-mlib-hero');
    var artSrc = { cover: String(e.cover == null ? '' : e.cover), title: String(e.title == null ? '' : e.title), meta: e.meta || {} };
    // 批E-3：艺人头像只认抓取层给的 avatar，版图仍由 artistArt 的「头像→首字母→音符」三级兜底决定；
    // 绝不把 e.cover（首轨专辑封面）塞进 avatar —— 那是参照库自己立下的铁律。
    if (axis === 'artists' && enrich && enrich.avatar) {
      artSrc.meta = Object.assign({}, artSrc.meta, { avatar: String(enrich.avatar) });
    }
    hero.appendChild(axis === 'artists' ? artistArt(artSrc, true) : coverArt(artSrc, true));

    var box = el('div');
    box.classList.add('stella-mlib-hero-meta');

    var eyebrow = el('div');
    eyebrow.classList.add('stella-mlib-eyebrow');
    eyebrow.textContent = String(e.sub == null ? '' : e.sub);

    var title = el('h2');
    title.classList.add('stella-mlib-detail-title');
    title.textContent = String(e.title == null ? '' : e.title);

    var bits = [];
    var count = Number(e.count);
    if (axis === 'artists') {
      // 艺人轴先给「N 张专辑」：用本地曲目里出现过的专辑名去重计数，是**本地口径**，
      // 不是线上目录量（参照库 06-music-library.js:858 同样只用本地关联数量，不混 catalog 全量）。
      var localAlbums = localAlbumNames(tracks).length;
      if (localAlbums > 0) bits.push(localAlbums + ' 张专辑');
    }
    if (isFinite(count) && count > 0) bits.push(count + ' 首'); // 参照库原文带「首」量词
    var year = Number((e.meta && e.meta.releaseYear) || 0);
    if (year > 0) bits.push(String(year));
    var meta = el('div');
    meta.classList.add('stella-mlib-head-meta');
    meta.textContent = bits.join(' · '); // 分隔符是排版胶水，不含可本地化词

    box.appendChild(eyebrow);
    box.appendChild(title);
    box.appendChild(meta);
    if (axis === 'artists') {
      var bio = artistBioBlock(enrich);
      if (bio) box.appendChild(bio);
      var pin = artistPinBlock(enrich);
      if (pin) box.appendChild(pin);
    }
    hero.appendChild(box);
    head.appendChild(hero);
  }

  // 本地曲目里出现过的专辑名（去重保序）。艺人轴的「N 张专辑」与总览行的「你收藏了 N 张」共用这一份。
  function localAlbumNames(tracks) {
    var seen = Object.create(null);
    var out = [];
    (Array.isArray(tracks) ? tracks : []).forEach(function (t) {
      if (!t) return;
      var name = String(t.album == null ? '' : t.album).trim();
      if (!name || seen[name]) return;
      seen[name] = true;
      out.push(name);
    });
    return out;
  }

  // 艺人简介：正文 + 极小的来源行（可点进网易云艺人页）。
  // 拿不到简介就整块不渲染 —— 不编造，与参照库 renderArtistBio 同一条口径。
  // 折行判断用字符数（BIO_COLLAPSE_CHARS）而不是 scrollHeight：无头/假 DOM 量不到布局，
  // 用长度阈值让行为在任何环境都确定。阈值取 4 行 × 每行约 30 字。
  function artistBioBlock(enrich) {
    var text = String((enrich && enrich.brief) || '').trim();
    if (!text) return null;
    var wrap = el('div');
    wrap.classList.add('stella-mlib-artist-bio');

    var source = el('div');
    source.classList.add('stella-mlib-artist-bio-source');
    var label = el('span');
    label.textContent = BIO_SOURCE_LABEL;
    source.appendChild(label);
    var artistId = String((enrich && enrich.artistId) || '');
    if (artistId) {
      var link = el('a');
      link.classList.add('stella-mlib-artist-bio-link');
      link.textContent = BIO_LINK_LABEL;
      link.setAttribute('href', BIO_LINK_PREFIX + encodeURIComponent(artistId));
      link.setAttribute('target', '_blank');
      link.setAttribute('rel', 'noopener noreferrer');
      source.appendChild(link);
    }
    wrap.appendChild(source);

    var body = el('p');
    body.classList.add('stella-mlib-artist-bio-text');
    body.textContent = text;
    wrap.appendChild(body);

    if (text.length > BIO_COLLAPSE_CHARS) {
      var toggle = el('button');
      toggle.classList.add('stella-mlib-artist-bio-toggle');
      toggle.setAttribute('type', 'button');
      toggle.textContent = BIO_TOGGLE_MORE;
      // 不在这里挂监听：资料库的唯一 click 委托在 09-mlib-bindings.js（F2 单一属主，
      // tests/mlib-page-playback.test.js 有一条源码守卫钉住「页面模块不监听任何事件」）。
      // 09 命中 .stella-mlib-artist-bio-toggle 后转调本层导出的 toggleArtistBio。
      wrap.appendChild(toggle);
    }
    return wrap;
  }

  // 简介展开/收起。由 09 的 click 委托转调（本层不挂监听，见上）。
  // @param {Element} btn 简介区的展开钮。
  function toggleArtistBio(btn) {
    if (!btn) return;
    var wrap = typeof btn.closest === 'function' ? btn.closest('.stella-mlib-artist-bio') : null;
    var text = wrap && wrap.querySelector ? wrap.querySelector('.stella-mlib-artist-bio-text') : null;
    if (!text || !text.classList) return;
    var expanded = text.classList.contains('is-expanded');
    if (expanded) text.classList.remove('is-expanded');
    else text.classList.add('is-expanded');
    btn.textContent = expanded ? BIO_TOGGLE_MORE : BIO_TOGGLE_LESS;
  }

  // 总览行：陈述事实，不算「差额」。
  // 「共 62 张发行 · 你收藏了 1 张」—— 实测线上发行量单艺人 35~100 张（spec §12.5），
  // 说「还差 61 张」在资料库场景是荒谬的，故这里只讲已有的和总量。
  function renderArtistOverview(entity, enrich, tracks, expanded) {
    var box = byId('mlib-detail-more');
    if (!box) return;
    box.innerHTML = '';
    if (!enrich || !enrich.ok) return;
    var releases = Array.isArray(enrich.releases) ? enrich.releases : [];
    if (!releases.length) return;
    var mine = localAlbumNames(tracks).length;
    var row = el('div');
    row.classList.add('stella-mlib-detail-overview');
    var total = el('span');
    total.classList.add('stella-mlib-overview-total');
    total.textContent = '共 ' + releases.length + ' 张发行';
    row.appendChild(total);
    if (mine > 0) {
      var sep = el('span');
      sep.classList.add('stella-mlib-overview-sep');
      sep.textContent = '·';
      sep.setAttribute('aria-hidden', 'true');
      row.appendChild(sep);
      var owned = el('span');
      owned.classList.add('stella-mlib-overview-owned');
      owned.textContent = '你收藏了 ' + mine + ' 张';
      row.appendChild(owned);
    }
    // 展开/收起：只把「未在库」的发行追加进分区，已显示的绝不重复。
    // 交互仍由 09 的唯一 click 委托路由（本层不挂监听），故这里只造钮。
    var optionBtn = el('button');
    optionBtn.classList.add('stella-mlib-overview-toggle');
    optionBtn.setAttribute('type', 'button');
    optionBtn.textContent = expanded ? '收起' : '查看全部';
    row.appendChild(optionBtn);
    box.appendChild(row);
  }

  // ---------- 发行分区（批E-3b）：专辑 / Single / EP，收起态只列已收藏 ----------
  var ARTIST_RELEASES_EXPANDED_DEFAULT = false;
  var artistReleasesExpanded = ARTIST_RELEASES_EXPANDED_DEFAULT;

  /**
   * 发行类型 → 分区。认不出的类型归「专辑」，不发明新分类（参照库只有这三档）。
   * @param {string} type 上游 type（专辑/Single/EP/…）。
   * @returns {string} 分区名。
   */
  function releaseBucketOf(type) {
    var t = String(type == null ? '' : type);
    if (/ep/i.test(t)) return 'EP';
    if (/single|单曲/i.test(t)) return 'Single';
    return '专辑';
  }

  function releaseYear(publishTime) {
    var n = Number(publishTime) || 0;
    if (n <= 0) return '';
    try { return String(new Date(n).getFullYear()); } catch (_e) { return ''; }
  }

  // 本地专辑的封面与曲目数：按专辑名在曲目里找第一张有封面的。
  function localAlbumEntry(tracks, albumName) {
    var want = String(albumName == null ? '' : albumName).trim();
    var entry = { cover: '', count: 0 };
    (Array.isArray(tracks) ? tracks : []).forEach(function (t) {
      if (!t) return;
      if (String(t.album == null ? '' : t.album).trim() !== want) return;
      entry.count += 1;
      if (!entry.cover && t.cover) entry.cover = String(t.cover);
    });
    return entry;
  }

  /**
   * 渲染发行分区。
   * 收起态只列「已收藏」；展开态追加「未在库」，已收藏的仍排在前面。
   * 对不上线上发行的本地专辑**永远照常显示**（归「专辑」并标「仅本地」）——匹配失败只影响角标。
   * @param {object} entity 详情实体。
   * @param {object} enrich 抓取结果。
   * @param {Array<object>} tracks 该艺人的曲目。
   * @param {boolean} expanded 是否展开全部发行。
   * @returns {void}
   */
  function renderArtistSections(entity, enrich, tracks, expanded) {
    var host = byId('mlib-detail-sections');
    if (!host) return;
    host.innerHTML = '';
    if (!enrich || !enrich.ok) return;
    var releases = Array.isArray(enrich.releases) ? enrich.releases : [];
    var unmatched = Array.isArray(enrich.localUnmatched) ? enrich.localUnmatched : [];
    var buckets = { '专辑': [], 'Single': [], 'EP': [] };

    releases.forEach(function (rel) {
      if (!rel) return;
      if (!expanded && !rel.inLibrary) return; // 收起态：只列已收藏
      var subParts = [];
      if (Number(rel.size) > 0) subParts.push(Number(rel.size) + ' 首');
      var yr = releaseYear(rel.publishTime);
      if (yr) subParts.push(yr);
      buckets[releaseBucketOf(rel.type)].push({
        id: String(rel.id || ''),
        name: String(rel.name || ''),
        cover: String(rel.picUrl || ''),
        sub: subParts.join(' · '),
        inLibrary: !!rel.inLibrary,
      });
    });

    // 本地有、线上对不上：照常显示，绝不因为匹配失败就消失。
    unmatched.forEach(function (albumName) {
      var local = localAlbumEntry(tracks, albumName);
      var subParts = [];
      if (local.count > 0) subParts.push(local.count + ' 首');
      subParts.push('仅本地');
      buckets['专辑'].push({
        name: String(albumName || ''),
        cover: local.cover,
        sub: subParts.join(' · '),
        inLibrary: true,
      });
    });

    var ORDER = ['专辑', 'Single', 'EP'];
    ORDER.forEach(function (key) {
      var list = buckets[key];
      if (!list.length) return; // 空分区不渲染，避免「强行归类」的观感
      // 已收藏优先；同组内保持上游原序（发行时间降序），sort 稳定故无需二级键。
      list.sort(function (a, b) { return (b.inLibrary ? 1 : 0) - (a.inLibrary ? 1 : 0); });

      var section = el('section');
      section.classList.add('stella-mlib-artist-section');
      var headRow = el('div');
      headRow.classList.add('stella-mlib-section-head');
      var title = el('h4');
      title.classList.add('stella-mlib-section-title');
      title.textContent = key;
      var count = el('span');
      count.classList.add('stella-mlib-section-count');
      count.textContent = String(list.length);
      headRow.appendChild(title);
      headRow.appendChild(count);
      section.appendChild(headRow);

      var grid = el('div');
      grid.classList.add('stella-mlib-grid-releases');
      grid.setAttribute('role', 'list');
      list.forEach(function (entry) { grid.appendChild(releaseCard(entry)); });
      section.appendChild(grid);
      host.appendChild(section);
    });
  }

  // 发行卡只做展示：没有 data-mlib-id、没有 is-openable —— 09 的委托因此不会把它当成
  // 「进二级详情」的入口（从艺人详情点进某张专辑涉及新的意图分支与轴判定，另批处理）。
  function releaseCard(entry) {
    var node = el('article');
    node.classList.add('stella-mlib-album-card', 'stella-mlib-release-card');
    node.setAttribute('role', 'listitem');
    if (!entry.inLibrary) node.classList.add('is-not-in-library');
    // 批E-4c：发行卡可点开二级页（曲目清单 + 播放）。id 用发行自身的平台 id，与本地专辑 id 不同源。
    var releaseId = String((entry && entry.id) || '');
    if (releaseId) {
      node.setAttribute('data-mlib-release-id', releaseId);
      node.classList.add('is-openable');
      node.setAttribute('tabindex', '0');
    }
    node.appendChild(coverArt({ cover: entry.cover }, false));
    var meta = el('div');
    meta.classList.add('stella-mlib-album-meta');
    var name = el('div');
    name.classList.add('stella-mlib-album-name');
    name.textContent = String(entry.name || '');
    meta.appendChild(name);
    if (entry.sub) {
      var sub = el('div');
      sub.classList.add('stella-mlib-album-sub');
      sub.textContent = String(entry.sub);
      meta.appendChild(sub);
    }
    node.appendChild(meta);
    return node;
  }

  // ---------- 发行二级页（批E-4c）：点发行卡进入，看得见曲目、点得动播放 ----------
  var releaseState = null;   // {id, album, songs}
  var releaseSeq = 0;        // 在途作废：连续点两张发行时，晚到的旧响应不得覆盖新的

  function showReleaseView(on) {
    var view = byId('mlib-release-view');
    if (view) view.hidden = !on;
    ['mlib-detail-head', 'mlib-detail-sections', 'mlib-detail-more', 'mlib-detail-tracks'].forEach(function (id) {
      var node = byId(id);
      if (node) node.hidden = !!on;
    });
  }

  function renderReleaseHead(album, songs) {
    var host = byId('mlib-release-head');
    if (!host) return;
    host.innerHTML = '';
    var info = album || {};
    var hero = el('div');
    hero.classList.add('stella-mlib-hero');
    hero.appendChild(coverArt({ cover: info.picUrl || '' }, true));
    var box = el('div');
    box.classList.add('stella-mlib-hero-meta');
    var eyebrow = el('div');
    eyebrow.classList.add('stella-mlib-eyebrow');
    eyebrow.textContent = String(info.artist || '');
    var title = el('h2');
    title.classList.add('stella-mlib-detail-title');
    title.textContent = String(info.name || '');
    var bits = [];
    if (songs && songs.length) bits.push(songs.length + ' 首');
    var yr = releaseYear(info.publishTime);
    if (yr) bits.push(yr);
    var meta = el('div');
    meta.classList.add('stella-mlib-head-meta');
    meta.textContent = bits.join(' · ');
    box.appendChild(eyebrow);
    box.appendChild(title);
    box.appendChild(meta);
    hero.appendChild(box);
    host.appendChild(hero);
  }

  function renderReleaseTracks(songs) {
    var host = byId('mlib-release-tracks');
    if (!host) return;
    host.innerHTML = '';
    (Array.isArray(songs) ? songs : []).forEach(function (song) {
      var row = el('div');
      row.classList.add('stella-mlib-track');
      row.setAttribute('data-mlib-release-track', String(song.id || ''));
      row.appendChild(trackPart('stella-mlib-track-no', String(song.index)));
      row.appendChild(trackPart('stella-mlib-track-name', song.name));
      row.appendChild(trackPart('stella-mlib-track-artist', song.artist));
      row.appendChild(trackPart('stella-mlib-track-dur', fmtDur(song.duration)));
      var btn = el('button');
      btn.classList.add('stella-mlib-track-more');
      btn.setAttribute('type', 'button');
      btn.setAttribute('aria-label', '播放 ' + song.name);
      btn.innerHTML = PLAY_GLYPH;
      row.appendChild(btn);
      host.appendChild(row);
    });
  }

  /**
   * 打开某个发行的二级页（取线上曲目清单）。
   * @param {string} releaseId 发行 id。
   * @param {object} meta 卡上的信息（名字/封面），先占位，拿到真数据后覆盖。
   * @returns {Promise<void>} 渲染完成。
   */
  async function openRelease(releaseId, meta) {
    var id = String(releaseId == null ? '' : releaseId).trim();
    if (!id) return;
    var seq = ++releaseSeq;
    releaseState = { id: id, album: Object.assign({}, meta || {}), songs: [] };
    viewStack.push({ type: 'release', id: id }); // 批E-4d：进一层压一层，返回只弹这一层
    showReleaseView(true);
    renderReleaseHead(releaseState.album, null);
    var tracksHost = byId('mlib-release-tracks');
    if (tracksHost) tracksHost.innerHTML = '';
    if (typeof apiJson !== 'function') return;
    var data = null;
    try {
      data = await apiJson('/api/artist/release?id=' + encodeURIComponent(id), { timeoutMs: 12000 });
    } catch (_e) {
      data = null;
    }
    if (seq !== releaseSeq) return;      // 又点了别的发行：这次响应作废
    if (!releaseState || releaseState.id !== id) return;
    if (!data || !data.ok) {
      var fail = el('div');
      fail.classList.add('stella-mlib-state-box');
      fail.textContent = '这张发行的曲目暂时取不到（' + String((data && data.error) || '未知原因') + '）';
      if (tracksHost) tracksHost.appendChild(fail);
      return;
    }
    releaseState.album = data.album || releaseState.album;
    releaseState.songs = Array.isArray(data.songs) ? data.songs : [];
    renderReleaseHead(releaseState.album, releaseState.songs);
    renderReleaseTracks(releaseState.songs);
  }

  function closeRelease() {
    releaseSeq += 1; // 在途作废
    releaseState = null;
    showReleaseView(false);
    // 批E-4d：只弹发行这一层，艺人层留在栈里（返回到上一个页面，而不是退出整个详情）。
    for (var i = viewStack.length - 1; i >= 0; i -= 1) {
      if (viewStack[i].type === 'release') { viewStack.splice(i, 1); break; }
    }
  }

  // 线上曲目 → 可播地址：复用既有在线解析链（lx 聚合搜索），不在这里另造一套匹配规则。
  function resolveOnlineSong(song) {
    var query = [song && song.name, song && song.artist].filter(Boolean).join(' ').trim();
    if (!query) return Promise.resolve(null);
    if (typeof apiJson !== 'function') return Promise.resolve(null);
    var url = '/api/lx-source/search?q=' + encodeURIComponent(query) + '&limit=12&sources=tx,wy,kw,kg,mg';
    return apiJson(url, { timeoutMs: 12000 }).then(function (data) {
      var list = (data && (data.songs || data.result)) || [];
      for (var i = 0; i < list.length; i += 1) {
        var candidate = list[i];
        if (!candidate) continue;
        // singer-only 候选要桥成 artist 视图再比，否则永远判不匹配（同 03c 的既有约定）。
        var view = Object.assign({}, candidate, { artist: candidate.artist || candidate.singer || '' });
        if (typeof isSameTitleArtist === 'function') {
          if (!isSameTitleArtist(song, view)) continue;
        } else if (String(view.name || '').trim() !== String(song.name || '').trim()) {
          continue;
        }
        return view;
      }
      return null;
    }, function () { return null; });
  }

  /**
   * 把某个发行曲目标成「暂无音源」（钮置灰 + title 提示），沿用既有不可播口径。
   * @param {string} songId 曲目 id。
   * @returns {void}
   */
  function markReleaseTrackUnplayable(songId) {
    var host = byId('mlib-release-tracks');
    if (!host) return;
    var rows = host.children || [];
    for (var i = 0; i < rows.length; i += 1) {
      var row = rows[i];
      if (!row || typeof row.getAttribute !== 'function') continue;
      if (String(row.getAttribute('data-mlib-release-track')) !== String(songId)) continue;
      var btn = row.querySelector ? row.querySelector('.stella-mlib-track-more') : null;
      if (!btn) return;
      btn.disabled = true;
      btn.setAttribute('title', RELEASE_UNPLAYABLE_HINT);
      return;
    }
  }

  /**
   * 播放发行页里的某首曲目：解析在线音源 → 入队 → 起播。
   * @param {string} songId 曲目 id。
   * @returns {Promise<void>} 播放流程结束。
   */
  async function playReleaseTrack(songId) {
    var st = releaseState;
    if (!st) return;
    var id = String(songId == null ? '' : songId);
    var song = null;
    for (var i = 0; i < (st.songs || []).length; i += 1) {
      if (String(st.songs[i].id) === id) { song = st.songs[i]; break; }
    }
    if (!song) return;
    var match = await resolveOnlineSong(song);
    if (!match || !match.url) {
      // 没有可用音源：按既有「不可播」口径标灰 + title 提示。
      // 不另造提示通道 —— 页面层不得发明用户可见文案（tests/mlib-page-playback.test.js 的口径守卫）。
      markReleaseTrackUnplayable(id);
      return;
    }
    var payload = Object.assign({}, match, {
      name: song.name,
      artist: song.artist,
      album: (st.album && st.album.name) || '',
    });
    var push = typeof window.queueSong === 'function' ? window.queueSong : null;
    if (!push) return;
    var idx = push(payload);
    if (typeof idx !== 'number' || idx < 0) return;
    if (typeof window.playQueueAt !== 'function') return;
    var r = window.playQueueAt(idx, { manual: true });
    if (r && typeof r.catch === 'function') r.catch(function () { /* 起播链自己兜底 */ });
  }

  // 展开/收起全部发行。由 09 的 click 委托转调（本层不挂监听）。
  function toggleArtistReleases() {
    artistReleasesExpanded = !artistReleasesExpanded;
    var e = detailEntity;
    if (!e || e.axis !== 'artists') return;
    var entity = e.entity;
    var tracks = e.tracks;
    var name = String((entity && entity.title) || '').trim();
    var hit = artistEnrichHit(name);
    renderArtistOverview(entity, hit ? hit.data : null, tracks, artistReleasesExpanded);
    renderArtistSections(entity, hit ? hit.data : null, tracks, artistReleasesExpanded);
  }

  // ---------- 「不是这位艺人」纠正入口（批E-3c） ----------
  // 出现条件：身份是「按名字猜出来的」/「量级不足存疑」/「用户已忽略」/「用户钉过」——
  // 前两种要能纠正，后两种要能反悔，否则改了就没有退路。
  var artistPinOpen = false;

  /**
   * 造纠正入口（收起＝一行文字钮；展开＝候选面板）。
   * @param {object} enrich 抓取结果。
   * @returns {Element|null} 入口节点；不需要纠正时返回 null。
   */
  function artistPinBlock(enrich) {
    if (!enrich || !enrich.ok) return null;
    var canFix = enrich.resolvedFrom === 'name' || enrich.uncertain === true
      || enrich.unbound === true || enrich.pinned === true;
    if (!canFix) return null;
    var wrap = el('div');
    wrap.classList.add('stella-mlib-pin');
    var entry = el('button');
    entry.classList.add('stella-mlib-pin-open');
    entry.setAttribute('type', 'button');
    entry.textContent = enrich.unbound ? '已忽略这位 · 恢复自动匹配' : '不是这位艺人？';
    wrap.appendChild(entry);
    if (!artistPinOpen) return wrap;

    var panel = el('div');
    panel.classList.add('stella-mlib-pin-panel');
    var list = Array.isArray(enrich.candidates) ? enrich.candidates : [];
    list.forEach(function (c) {
      var id = String((c && c.id) || '');
      if (!id) return; // 没有 id 的候选无从钉起，不显示（不造假选项）
      var btn = el('button');
      btn.classList.add('stella-mlib-pin-option');
      btn.setAttribute('type', 'button');
      btn.setAttribute('data-mlib-pin-pick', id);
      var name = el('span');
      name.textContent = String((c && c.name) || '');
      btn.appendChild(name);
      var size = Number(c && c.musicSize) || 0;
      if (size > 0) {
        var meta = el('span');
        meta.classList.add('stella-mlib-pin-option-meta');
        meta.textContent = size + ' 首歌';
        btn.appendChild(meta);
      }
      panel.appendChild(btn);
    });

    var none = el('button');
    none.classList.add('stella-mlib-pin-option', 'is-none');
    none.setAttribute('type', 'button');
    none.setAttribute('data-mlib-pin-pick', 'none');
    none.textContent = '都不是，以后别再猜';
    panel.appendChild(none);

    var reset = el('button');
    reset.classList.add('stella-mlib-pin-option', 'is-reset');
    reset.setAttribute('type', 'button');
    reset.setAttribute('data-mlib-pin-pick', 'auto');
    reset.textContent = '恢复自动匹配';
    panel.appendChild(reset);

    wrap.appendChild(panel);
    return wrap;
  }

  // 重绘当前艺人详情的「抓取相关」三块（头/总览/分区），不动曲目列表（那是读层的活）。
  function repaintArtistEnrichBlocks() {
    var e = detailEntity;
    if (!e || e.axis !== 'artists') return;
    var name = String((e.entity && e.entity.title) || '').trim();
    var hit = artistEnrichHit(name);
    var data = hit ? hit.data : null;
    renderDetailHead('artists', e.entity, data, e.tracks);
    renderArtistOverview(e.entity, data, e.tracks, artistReleasesExpanded);
    renderArtistSections(e.entity, data, e.tracks, artistReleasesExpanded);
  }

  function toggleArtistPinChooser() {
    artistPinOpen = !artistPinOpen;
    repaintArtistEnrichBlocks();
  }

  function postArtistPin(body) {
    if (typeof apiJson !== 'function') return Promise.resolve(null);
    try {
      return Promise.resolve(apiJson('/api/artist/pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body || {}),
        timeoutMs: 12000,
      })).then(function (r) { return r || null; }, function () { return null; });
    } catch (_e) {
      return Promise.resolve(null);
    }
  }

  /**
   * 选中某个候选（或「都不是」/「恢复自动」）。
   * @param {string} token 艺人 id，或 'none' / 'auto'。
   * @returns {void}
   */
  function chooseArtistPin(token) {
    var e = detailEntity;
    if (!e || e.axis !== 'artists') return;
    var name = String((e.entity && e.entity.title) || '').trim();
    if (!name) return;
    var pick = String(token == null ? '' : token);
    var body;
    if (pick === 'auto') body = { name: name, reset: true };
    else if (pick === 'none') body = { name: name, artistId: '' };
    else body = { name: name, artistId: pick };
    postArtistPin(body).then(function (res) {
      if (!res || !res.ok) return; // 写失败就保持原状，不假装改成功
      delete artistEnrichCache[name]; // 结论作废：必须重新抓，否则还拿着上一位的头像
      artistPinOpen = false;
      var cur = detailEntity;
      if (!cur || cur.axis !== 'artists') return;
      if (String((cur.entity && cur.entity.title) || '').trim() !== name) return; // 已经切走
      repaintArtistEnrichBlocks(); // 先清掉旧结论的展示
      ensureArtistEnrich(cur.entity, cur.tracks); // 再按新身份重抓
    });
  }

  // ---------- 后台补墙（批E-4） ----------
  // 这是本功能唯一有对外影响的部分：会**在空闲时真的去访问网易云**。因此参数全部写死在这里：
  //   · 只有资料库艺人轴渲染完、页面空闲 2s 才起跑；
  //   · 并发 2（参照库用 8，那是「登录后一次性抓 372 位」的形态，我们不该抢带宽）；
  //   · 单次会话最多补 80 位（真实曲库目前 10 位，80 是给将来留的余量）；
  //   · 连续 3 次失败立刻停整轮（风控前置刹车）；
  //   · 只补 want=meta（头像/简介），发行列表留给打开详情时取；
  //   · 开关默认开，可关；关掉后连空闲回调都不排。
  var ARTIST_WARM_PREF_KEY = 'stellaflix-mlib-artist-warm-v1';
  var ARTIST_WARM_LIMIT = 80;
  var ARTIST_WARM_CONCURRENCY = 2;
  var ARTIST_WARM_IDLE_MS = 2000;
  var ARTIST_WARM_FAIL_STREAK = 3;

  var artistWarmDone = 0;      // 本次会话已补成功数量（不持久化：重开会话重新计数）
  var artistWarmRunning = false;
  var artistWarmTimer = null;
  var artistCardNodes = Object.create(null); // 艺名 → 网格卡节点（补墙回来就地换头像，不重排整墙）
  var artistAxisNames = [];                  // 上一次渲染的艺人轴名单

  // 内存兜底：隐私模式/无 localStorage 的环境（含测试沙箱）里，开关必须仍然有效，
  // 否则「可关」就成了一句空话——回落到进程内标志，这次会话内照样生效。
  var artistWarmEnabledMemory = true;

  function artistWarmEnabled() {
    try {
      var raw = localStorage.getItem(ARTIST_WARM_PREF_KEY);
      if (raw === null) return artistWarmEnabledMemory;
      return raw !== 'off';
    } catch (_e) {
      return artistWarmEnabledMemory;
    }
  }

  function setArtistWarmEnabled(on) {
    artistWarmEnabledMemory = !!on;
    try { localStorage.setItem(ARTIST_WARM_PREF_KEY, on ? 'on' : 'off'); } catch (_e) { /* 隐私模式下只留内存态 */ }
    if (!on && artistWarmTimer && artistWarmTimer !== -1) {
      try { clearTimeout(artistWarmTimer); } catch (_e) { /* 已触发 */ }
    }
    if (!on) artistWarmTimer = null;
  }

  // 补墙回来就地给某张卡换头像：不重排网格，也不动其它卡。
  function patchArtistCardAvatar(name, avatar) {
    var key = String(name == null ? '' : name).trim();
    var node = artistCardNodes[key];
    if (!node || !avatar) return;
    var art = node.querySelector ? node.querySelector('.stella-mlib-artist-art') : null;
    if (!art || (art.querySelector && art.querySelector('.stella-mlib-artist-img'))) return;
    var img = el('img');
    img.classList.add('stella-mlib-artist-img');
    img.src = String(avatar);
    img.setAttribute('alt', '');
    img.setAttribute('loading', 'lazy');
    img.setAttribute('decoding', 'async');
    img.setAttribute('referrerpolicy', 'no-referrer');
    img.addEventListener('load', function () { art.classList.add('has-image'); });
    img.addEventListener('error', function () { art.classList.remove('has-image'); drop(img); });
    art.appendChild(img);
  }

  /**
   * 跑一轮补墙。可被空闲调度触发，也可由全局 API 手动触发（测试与排障用）。
   * @param {Array<string>} names 待补的艺名。
   * @returns {Promise<{done:number, attempted:number}>} 本轮结果。
   */
  async function runArtistWarm(names) {
    if (!artistWarmEnabled() || artistWarmRunning) return { done: 0, attempted: 0 };
    var queue = (Array.isArray(names) ? names : []).filter(function (raw) {
      var key = String(raw == null ? '' : raw).trim();
      if (!key) return false;
      return !artistEnrichHit(key); // 已有结论（成功或失败）的名字不再补
    });
    if (!queue.length) return { done: 0, attempted: 0 };
    artistWarmRunning = true;
    var cursor = 0;
    var done = 0;
    var attempted = 0;
    var failStreak = 0;
    var limit = Math.min(queue.length, Math.max(0, ARTIST_WARM_LIMIT - artistWarmDone));

    async function worker() {
      while (cursor < limit) {
        if (!artistWarmEnabled()) return;                       // 用户中途关掉：立刻停
        if (failStreak >= ARTIST_WARM_FAIL_STREAK) return;       // 连续失败：停整轮
        var idx = cursor; cursor += 1;
        // 双安全检查：等并发抢槽位时 limit 可能已被其它 worker 吃满
        if (artistWarmDone >= ARTIST_WARM_LIMIT) return;
        var name = queue[idx];
        attempted += 1;
        var data = await requestArtistEnrich(name, null, 'meta');
        var ok = !!(data && data.ok && data.avatar);
        if (ok) {
          failStreak = 0;
          artistWarmDone += 1;
          done += 1;
          artistEnrichCache[name] = { status: 'ok', data: data, at: Date.now(), partial: true };
          // 头像先落页面级缓存（真相源）：之后任何一次网格重绘都会自动带上它。
          artistAvatarCache[name] = String(data.avatar || '');
          patchArtistCardAvatar(name, data.avatar);
        } else {
          failStreak += 1;
          // 失败也记结论：否则下一轮调度又挑到同一个名字，变成慢速重试风暴。
          artistEnrichCache[name] = { status: 'error', data: null, at: Date.now() };
        }
      }
    }

    var workers = [];
    for (var w = 0; w < ARTIST_WARM_CONCURRENCY; w += 1) workers.push(worker());
    try {
      await Promise.all(workers);
    } finally {
      artistWarmRunning = false;
    }
    return { done: done, attempted: attempted };
  }

  /**
   * 空闲调度一轮补墙。同一时刻只排一次，避免每次重绘都排。
   * @param {Array<string>} names 待补的艺名。
   * @returns {void}
   */
  function scheduleArtistWarm(names) {
    if (!artistWarmEnabled()) return;
    if (artistWarmRunning || artistWarmTimer) return;
    if (artistWarmDone >= ARTIST_WARM_LIMIT) return;
    var payload = (Array.isArray(names) ? names : []).slice();
    var fire = function () {
      artistWarmTimer = null;
      var r = runArtistWarm(payload);
      if (r && typeof r.catch === 'function') r.catch(function () { /* 内部已兜底 */ });
    };
    try {
      if (typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(fire, { timeout: ARTIST_WARM_IDLE_MS * 2 });
        artistWarmTimer = -1; // 已排给空闲队列
        return;
      }
    } catch (_e) { /* 落回定时器 */ }
    artistWarmTimer = setTimeout(fire, ARTIST_WARM_IDLE_MS);
  }

  // 补墙的面板面：开关 + 状态 + 手动跑一轮（UI 挂点另定，先给可编程面）
  window.stellaMlibWarm = {
    isEnabled: artistWarmEnabled,
    setEnabled: setArtistWarmEnabled,
    status: function () {
      return {
        enabled: artistWarmEnabled(),
        done: artistWarmDone,
        limit: ARTIST_WARM_LIMIT,
        concurrency: ARTIST_WARM_CONCURRENCY,
        running: artistWarmRunning,
      };
    },
    runNow: function () { return runArtistWarm(artistAxisNames); },
  };

  // ---------- 艺人信息抓取（批E-3）：打开详情时补一位；页面内缓存 ----------
  // 真正的 30 天/7 天 TTL 在服务端 artist_meta；这里的 30 分钟只避免同一次会话里反复打网。
  var artistEnrichCache = Object.create(null); // 原始艺名 → {status:'pending'|'ok'|'error', data, at, partial?}
  var ARTIST_ENRICH_PAGE_TTL_MS = 30 * 60 * 1000;

  function artistEnrichHit(name) {
    var hit = artistEnrichCache[name];
    if (!hit) return null;
    if (hit.status !== 'ok' && hit.status !== 'error') return null;
    if (Date.now() - hit.at > ARTIST_ENRICH_PAGE_TTL_MS) return null;
    return hit;
  }

  function requestArtistEnrich(name, tracks, want) {
    if (typeof apiJson !== 'function') return Promise.resolve(null); // 纯浏览器/测试壳：静默降级
    var mode = want === 'meta' ? 'meta' : 'all';
    // 带本地专辑名只对 want=all 有意义（要算「在库」标记）；补墙只要头像，省一半负载。
    var extra = '';
    if (mode === 'all') {
      var albums = localAlbumNames(tracks).slice(0, 60);
      extra = albums.map(function (a) { return '&album=' + encodeURIComponent(a); }).join('');
    }
    var url = '/api/artist/enrich?name=' + encodeURIComponent(name) + '&want=' + mode + extra;
    try {
      return Promise.resolve(apiJson(url, { timeoutMs: 12000 })).then(function (data) { return data || null; }, function () { return null; });
    } catch (_e) {
      return Promise.resolve(null);
    }
  }

  // 拉取失败也要落一条 error 缓存：否则每次重绘都会再打一次网（失败风暴）。
  // partial=true 表示「只补了头像/简介，没有发行列表」——那种命中只能用于显示头像，
  // 真打开详情时仍必须走一遍 want=all 去拿发行（否则分区永远空着）。
  function ensureArtistEnrich(entity, tracks) {
    var name = String((entity && entity.title) || '').trim();
    if (!name) return;
    var prev = artistEnrichCache[name];
    if (prev && prev.status === 'pending') return;
    var hit = artistEnrichHit(name);
    if (hit && !hit.partial) return; // 已拿到完整结论，页面内不再重复
    artistEnrichCache[name] = { status: 'pending', data: null, at: Date.now() };
    requestArtistEnrich(name, tracks).then(function (data) {
      var ok = !!(data && data.ok);
      artistEnrichCache[name] = { status: ok ? 'ok' : 'error', data: ok ? data : null, at: Date.now() };
      if (!ok) return;
      // 头像顺手也进页面级缓存：用户打开某位艺人详情，艺人墙那位也该跟着长出脸来。
      if (data.avatar) {
        artistAvatarCache[name] = String(data.avatar);
        patchArtistCardAvatar(name, data.avatar);
      }
      // 晚到的结果只回填「当前还在看的那一位」，否则会把玩家已经切走的页面覆盖掉。
      var headEl = byId('mlib-detail-head');
      var titleEl = headEl && headEl.querySelector ? headEl.querySelector('.stella-mlib-detail-title') : null;
      if (!titleEl || String(titleEl.textContent || '') !== name) return;
      var e = detailEntity;
      if (!e || e.axis !== 'artists') return;
      renderDetailHead('artists', e.entity || entity, data, e.tracks || tracks);
      renderArtistOverview(e.entity || entity, data, e.tracks || tracks, artistReleasesExpanded);
      renderArtistSections(e.entity || entity, data, e.tracks || tracks, artistReleasesExpanded);
    });
  }

  // 参照库（07-album-detail.js:493-505）的曲目行＝连续 5 列：序号 / 曲名 / 艺人次级 / 时长 / 播放动作。
  // 移植 CSS .stella-mlib-track 只有这 5 列（music-library.css:527-533，窄屏 760px 再摘掉艺人列），
  // 没有封面列，第 5 列 .stella-mlib-track-more 承载播放三角——CSS 不可改，本渲染器严格贴合既有列数。
  function trackPart(className, text) {
    var s = el('div');
    s.classList.add(className);
    s.textContent = text; // 一律 textContent：恶意串按原文显示，绝不当标签解析
    return s;
  }

  // 第 5 列播放动作：参照库用 .am-album-track-more 装播放三角（不是「⋯」菜单），移植类名 .stella-mlib-track-more。
  // aria-label 恒为「播放 + 曲名」（参照库原文）；曲名走属性赋值，不经 HTML 串，从构造上就没有注入面。
  // matched:false 才置灰 + title 取读层文案（item ④）；可播行不放 title——不发明参照库没有的播放文案。
  // 按钮惰性：Task 8 才接线，本层不加任何监听。
  function trackMoreButton(name, unplayableHint, matched) {
    var btn = el('button');
    btn.classList.add('stella-mlib-track-more');
    btn.setAttribute('type', 'button');
    btn.setAttribute('aria-label', '播放 ' + name);
    btn.innerHTML = PLAY_GLYPH; // 播放三角静态图标（同网格），不含轨数据
    if (!matched) {
      btn.disabled = true;
      if (unplayableHint) btn.setAttribute('title', unplayableHint);
    }
    return btn;
  }

  function buildTrackRow(track, index, unplayableHint) {
    if (!track) return null;
    var matched = !!track.matched;
    var name = String(track.name == null ? '' : track.name);
    var row = el('div');
    row.classList.add('stella-mlib-track');
    row.setAttribute('role', 'button');
    row.setAttribute('tabindex', '0'); // 参照库行可聚焦；键盘进播放归 Task 7
    row.setAttribute('data-mlib-track-id', String(track.id == null ? '' : track.id)); // DOM 只放 id，完整轨对象进 payload Map
    if (!matched) row.setAttribute('aria-disabled', 'true'); // 不可播行标 aria-disabled；可播行不带
    row.appendChild(trackPart('stella-mlib-track-no', String(index + 1)));
    row.appendChild(trackPart('stella-mlib-track-name', name));
    row.appendChild(trackPart('stella-mlib-track-artist', String(track.artist == null ? '' : track.artist)));
    row.appendChild(trackPart('stella-mlib-track-dur', fmtDur(track.duration)));
    row.appendChild(trackMoreButton(name, unplayableHint, matched));
    return row;
  }

  // 批D：行永远在这里构建（唯一一份行模板），落点由 host 参数决定（tracksHost(form) 给出）。
  function renderTracks(tracks, unplayableHint, host) {
    var list = host;
    if (!list) return;
    var arr = Array.isArray(tracks) ? tracks.slice() : []; // 读层返回的是共享引用：只读本地副本
    var n = 0;
    arr.forEach(function (track) {
      if (!track) return;
      var row = buildTrackRow(track, n, unplayableHint);
      if (!row) return;
      list.appendChild(row);
      detailPayload.set(row, track);
      n += 1; // 序号按实际渲染出的行计，跳过 null 不空号
    });
  }

  // 「铺内容」（批D 从 renderDetail 拆出）：两轴共用同一套行/状态盒流水线，只有落地容器不同。
  // renderDetailHead 不在这里调用：弹窗轴信息区归 15 的 renderInfo；全屏轴由分派分支先铺头再进本函数，
  // 所以这里只掏空行落地容器（骨架与上一份行一起抹）＋清 payload，绝不碰全屏 head（刚铺好的头不得被回抹）。
  function renderDetailBody(axis, res, form) {
    var read = readLayer();
    if (!read) return; // 读层未就绪：详情容器保持清空，不猜状态
    var host = tracksHost(form);
    if (!host) return; // 弹窗层中途消失（降级闸的另一半）：无处铺行也不抛
    host.innerHTML = '';
    detailPayload.clear();
    // getStateCopy 期望结果列表挂在 .cards：详情轨在 .tracks，须适配后再喂（Task 3 口径）。
    // message 一并带上——error 态要把缝 message 逐字透传，否则退化成通用「读取失败」。
    var copy = typeof read.getStateCopy === 'function'
      ? read.getStateCopy(axis, { status: res.status, cards: res.tracks, message: res.message })
      : null;
    if (copy === null) { // null＝正常有轨（ok 且列表非空），渲染曲目行
      renderTracks(res.tracks, unplayableHintOf(read), host);
      return;
    }
    var box = el('div'); // 详情状态盒走网格同一 fillStateBox 助手；挂 .stella-mlib-state-box（该类已在 CSS 里有主，与 #mlib-state-box 共享三条状态盒规则）
    box.classList.add('stella-mlib-state-box');
    host.appendChild(box);
    fillStateBox(box, axis, copy, res.status);
  }

  async function openDetail(axis, id) {
    var seq = ++requestSeq; // 复用网格同一序号：开详情即令在途网格/旧详情渲染作废
    var form = detailForm(axis); // 批D 分流判据唯一入口（弹窗轴/全屏页轴两条出口）
    var modal = form === 'modal' ? detailModalLayer() : null;
    detailEntity = { axis: axis, id: id, form: form, entity: null, tracks: null }; // R1：记住当前详情实体（含形态），通知来了才知道要重绘哪一份；entity/tracks 供批E-3 抓取回来后重绘
    // 批E-4d：只有全屏页轴进层级栈（专辑/歌单走弹窗，弹窗有自己的返回，不进栈）。
    if (axis === 'artists') viewStack = [{ type: 'artist', id: id }];
    var body = document.body;
    if (body && body.classList) body.classList.add('mlib-detail-open'); // 真相源
    setGridViewAria(form !== 'modal'); // 弹窗轴底下网格仍可见（遮罩半透），aria-hidden 不能压
    if (form === 'modal') {
      modal.show(axis);
      clearDetail('modal'); // 只清弹窗那份 payload（上一张实体的行对象不得留着能被点）
      modal.skeleton();     // 参照库 553-557：等数据时铺 3 条骨架（顺序不能倒，clearDetail 会连骨架一起抹）
    } else {
      // 「记录滚动 + 钉顶」只属于全屏页轴：弹窗轴连 savedScrollTop 都不写（参照库开弹窗不滚动底下的库页）
      var sc = scrollEl();
      savedScrollTop = sc && typeof sc.scrollTop === 'number' ? sc.scrollTop : 0; // 进入前记录网格滚动
      if (sc) {
        sc.scrollTop = 0; // 新详情从头看；也让「返回恢复」成为可被观测的往返（否则 0→0 无从证明）
        if (typeof requestAnimationFrame === 'function') {
          // 真浏览器：显隐切换会触发重排，rAF 后二次钉顶防止旧值被随后恢复覆盖
          requestAnimationFrame(function () { sc.scrollTop = 0; });
        }
      }
      clearDetail('page'); // 同步清场：新详情到位前不残留上一份
    }
    var read = readLayer();
    if (!read || typeof read.getDetail !== 'function') return;
    var res;
    try {
      res = await read.getDetail(axis, id);
    } catch (e) {
      res = { entity: null, tracks: [], status: 'error', message: (e && e.message) || '' }; // 读层约定不抛；真抛按 error 兜底
    }
    if (seq !== requestSeq) return; // 晚到的旧详情/已被返回：不铺行、不复活 payload
    var out = res || { entity: null, tracks: [], status: 'error' }; // 读层给 undefined 也按 error 形状兜底（既有口径）
    if (form === 'modal') { modal.renderInfo(axis, out); renderDetailBody(axis, out, 'modal'); }
    else {
      // 批E-3：把实体与曲目挂在 detailEntity 上——抓取回来后要按「当前这一位」重绘 hero/总览。
      if (detailEntity) { detailEntity.entity = out.entity; detailEntity.tracks = out.tracks; }
      var cachedHit = axis === 'artists'
        ? artistEnrichHit(String((out.entity && out.entity.title) || '').trim())
        : null;
      renderDetailHead(axis, out.entity, cachedHit ? cachedHit.data : null, out.tracks);
      renderDetailBody(axis, out, 'page');
      if (axis === 'artists') {
        artistReleasesExpanded = ARTIST_RELEASES_EXPANDED_DEFAULT; // 换人＝回到收起态
        artistPinOpen = false;                                      // 换人＝候选面板也收起
        renderArtistOverview(out.entity, cachedHit ? cachedHit.data : null, out.tracks, artistReleasesExpanded);
        renderArtistSections(out.entity, cachedHit ? cachedHit.data : null, out.tracks, artistReleasesExpanded);
        ensureArtistEnrich(out.entity, out.tracks); // 未命中缓存才真正发请求；失败也只在页面内记一次
      }
    }
  }

  // R1（终审回批第2轮）：详情开着时来了通知＝这份详情重新取数重绘（不是跳过、也不是留空白壳）。
  // 与 openDetail 的三点差别，逐条都是裁决要求的：
  //   · **不记录滚动**：绝不覆写 savedScrollTop——那是「进详情前的网格位置」，被详情的 0/300 覆写后
  //     返回时就把主人弹到别处（R1 要求的 savedScrollTop 守卫）。
  //   · **不钉顶**：详情正在屏幕上，重绘不该动 scrollTop。
  //   · **不重放 body 类/aria**：真相源已就位（mlib-detail-open 还挂着）。
  // requestSeq 照 bump：让更早的在途渲染（含开详情那一份晚到的响应）一并作废——探针①的空白就是这么来的。
  // 失败/空列表由既有 renderDetailBody 的状态盒分支兑现（R1 ④：不得留空壳）。
  // 批D：重绘走 detailEntity.form 的同一条分派（实体记的是什么形态就重绘什么形态）。
  async function refreshDetail() {
    var e = detailEntity;
    if (!e) return; // 没记住实体（例如详情类是别人手动点的）：不猜该重绘什么
    var seq = ++requestSeq;
    var form = e.form || detailForm(e.axis);
    var read = readLayer();
    if (!read || typeof read.getDetail !== 'function') return;
    var res;
    try {
      res = await read.getDetail(e.axis, e.id);
    } catch (err) {
      res = { entity: null, tracks: [], status: 'error', message: (err && err.message) || '' };
    }
    if (seq !== requestSeq) return; // 又晚了：不铺行、不复活 payload
    var out = res || { entity: null, tracks: [], status: 'error' };
    if (form === 'modal') {
      var m = detailModalLayer();
      if (m) m.renderInfo(e.axis, out); // 弹窗层中途缺席：跳过信息区、行落点由 renderDetailBody 的守卫兜住，不抛
      renderDetailBody(e.axis, out, 'modal');
    } else {
      if (detailEntity) { detailEntity.entity = out.entity; detailEntity.tracks = out.tracks; }
      var cacheHit = e.axis === 'artists'
        ? artistEnrichHit(String((out.entity && out.entity.title) || '').trim())
        : null;
      renderDetailHead(e.axis, out.entity, cacheHit ? cacheHit.data : null, out.tracks);
      renderDetailBody(e.axis, out, 'page');
      if (e.axis === 'artists') {
        renderArtistOverview(out.entity, cacheHit ? cacheHit.data : null, out.tracks, artistReleasesExpanded);
        renderArtistSections(out.entity, cacheHit ? cacheHit.data : null, out.tracks, artistReleasesExpanded);
      }
    }
  }

  // R1 ③：详情开着时网格被标脏，返回（滚动恢复之后）补一次当前轴重绘。
  // 走 renderAxis 的后台档（不钉顶、不作废在途播放）——恢复好的位置绝不能被这一下弹走。
  function repaintDirtyGrid() {
    if (!gridDirty) return;
    gridDirty = false;
    var axis = currentBodyAxis() || renderedAxis;
    if (!axis) return; // 轴真相源没了（层已被绑定层摘净）：没有该补的网格
    var r = renderAxis(axis, {});
    if (r && typeof r.catch === 'function') r.catch(function () { /* 内部已兜底 */ });
  }

    // ---------- 详情层级栈（批E-4d）：返回只弹一层，绝不跨层跳 ----------
  // 主人反馈的层级问题：艺人页 → 发行页 → 点左上「← 返回」，结果直接退回艺人轴。
  // 根因：那个返回钮绑的是「关掉整个详情」，而且发行页打开时它仍然可见（它在 #mlib-detail-head 的**前面**，
  // 不属于被发行页收起的那几块）⇒ 用户在发行页上点的其实是「退出整个详情」。
  // 修法：改成栈。进一层压一层，返回只弹最上面那一层；栈空时才真的退出详情。
  // 栈里只放**全屏页轴**的层级：专辑/歌单走弹窗，弹窗有自己的返回，不进这个栈。
  var viewStack = [];

  /**
   * 弹掉详情视图的最后一层：发行页 → 艺人页 → 退出详情。
   * @returns {boolean} 是否消费了这次返回。
   */
  function popDetailView() {
    var top = viewStack[viewStack.length - 1];
    if (top && top.type === 'release') {
      closeRelease();
      return true;
    }
    if (top && top.type === 'artist') {
      closeDetail();
      return true;
    }
    // 栈空但详情开着（专辑/歌单走弹窗轴，那条路不进本栈）：按老口径关掉整个详情，
    // 返回钮在弹窗轴仍必须有效 —— 栈只管「多层」这件事，不管「单层」的老行为。
    if (detailEntity) {
      closeDetail();
      return true;
    }
    return false;
  }

  function closeDetail() {
    requestSeq += 1; // 在途详情一并作废
    releaseSeq += 1; // 在途发行页一并作废
    releaseState = null;
    showReleaseView(false);
    viewStack = [];  // 详情整体关闭 ⇒ 层级栈清空（下次进来重新压）
    var form = (detailEntity && detailEntity.form) || detailForm((detailEntity && detailEntity.axis) || '');
    detailEntity = null;
    clearDetail(form);
    if (form === 'modal') { var m = detailModalLayer(); if (m) m.hide(); } // 弹窗轴收窗（参照库 783-794）；层已缺席＝静默
    var body = document.body;
    if (body && body.classList) body.classList.remove('mlib-detail-open');
    setGridViewAria(false);
    var sc = scrollEl();
    if (sc && form !== 'modal') sc.scrollTop = savedScrollTop; // 恢复到进入详情前记录的网格位置；弹窗轴从没动过滚动，谈不上恢复
    repaintDirtyGrid(); // 恢复完滚动才补脏网格（顺序就是 R1 ③ 要求的顺序）
  }

  // 批D：09 的整单钮/ESC 只认这两个判据面，不读 DOM 属性（形态真相源在页面层，事件层不设第二判据）。
  function currentDetail() {
    return detailEntity ? { axis: detailEntity.axis, id: detailEntity.id, form: detailEntity.form } : null;
  }

  // ---------- 播放接线（Task 8；C1/I1 修复轮）----------
  // 事件面不在本层：document 上唯一那枚 click 委托归 09-mlib-bindings.js（F2 单一属主）。
  // 绑定层只解析「点了哪张卡/哪条轨的播放/哪个是详情入口」→ 调本层 playEntity/playEntityShuffled/playTrack/openDetail/closeDetail；
  // payload 命中、「这行到底可不可播」的代码闸、以及 track→song 映射都归本层。
  // 队列入口只用既有全局 queueSong（05-playback/10-queue-actions.js:1：cloneSong→入队尾→safeRenderQueuePanel/shelf 重建），
  // 它回的就是这一项的插入索引；起播只用既有全局 playQueueAt（13-playback-start-audio.js:932），
  // 播「本批首个新入队项」——这是 spec line 40「整封面可点即播」的兑现，不是「替换整队列并起播」。
  // 本层不直接摸 05-playback 的队列内部态（队列表本体 / 当前索引两枚私有变量），也不照抄那两枚「整队列替换」入口
  //（06-lyrics/03-podcast-playlist-loaders.js:209、03a-home-dashboard.js:1646）——它们各自要 provider id 与
  // API 取页/hydrate 前置数据，页面层没有这些数据，硬接＝发明播放行为。追加即起播只做「append + 播首项」两件事。

  function queueSongFn() {
    // window-qualified + typeof 守卫（同绑定层对「去导入」动作钮的口径）：
    // 05-playback 段没加载/没把这枚普通 function 泄漏到全局时，静默不动作、绝不抛。
    return typeof window.queueSong === 'function' ? window.queueSong : null;
  }

  // track→song：缝轨（spec §3 最小字段）原样浅复制——缝给的字段名与仓内 song 对象惯例本就同名小写
  // （name/artist/album/albumId/artistId/cover/duration/id：见 desktop/local-music-library.js:371-391 的
  //  serializeRecord 与 06-lyrics/05-upload-dragdrop.js:27-43 的 localSongFromAudioFile），
  // provider 侧身份字段（mid/hash/spotifyId/…）也一并直传，queueSong 里的 cloneSong 同样是 Object.assign 语义
  // （06-track-detail-lyrics-actions.js:1712），额外字段存活。然后只补两条仓内既有惯例：
  //   · localFile→localKey：本地标识在仓内的字段名是 localKey（06-lyrics/05-upload-dragdrop.js:38 真生产者），
  //     队列身份 local: 由它决定（09-queue-snapshot-autoplay.js:8）；缝已给 localKey 时不覆盖，
  //     并且**页面绝不合成 localUrl**——播放地址只可能来自缝自己给的值（playLocalQueueSong 只认 song.localUrl，
  //     13-playback-start-audio.js:847），从路径串造 scheme 就是发明播放行为。
  //   · mlibTrackId：纯溯源，不参与任何播放判定；快照白名单 playbackRestoreSongSnapshot
  //     （09-queue-snapshot-autoplay.js:15-23）本来就会把它摘掉，队列/换源链看不见它。
  // source/provider 一律不写 'mlib'：songProviderKey（07-search.js:445-451）与 normalizePlaybackProvider
  // （00-api-quality-output.js:47-54）对认不出的词一律回 netease，而本地分支看的正是 source/type/localUrl
  // （00-api-quality-output.js:85、13-playback-start-audio.js:1121）——覆写只会把可播性弄丢，不会多给你任何解析。
  function songFromTrack(track) {
    var t = track || {};
    var song = Object.assign({}, t);
    song.mlibTrackId = String(t.id == null ? '' : t.id);
    if (song.localKey == null || song.localKey === '') {
      var localFile = typeof t.localFile === 'string' ? t.localFile : '';
      if (localFile) song.localKey = localFile; // 缝给过 localKey/localUrl 的本地记录走直传，这里只兜 localFile 那一档
    }
    return song;
  }

  // 只入可播轨：matched 是渲染播放钮 disabled 的同一个字段（trackMoreButton 用 !!track.matched），
  // 所以「钮是灰的」与「代码进不进得来」恒同一判据——disabled 在真浏览器里根本不派发 click，
  // 触屏分支（钮被 CSS 隐藏）与假 DOM 都会把点击送到这里，代码闸才是那条路的真相源。
  // 返回值＝{ n, firstIdx }：n 实际入队首数，firstIdx 本批**首个新入队项**在队列里的插入索引
  //（queueSong 回的就是插入索引，10-queue-actions.js:24/28），供调用方「追加后立刻播这一首」。
  // 既有队列项在前时 firstIdx 自然落在它们之后——本层只追加、不替换、不空队列（append 非 replace 的落点）。
  function enqueueMatched(tracks) {
    var push = queueSongFn();
    if (!push) return { n: 0, firstIdx: -1 }; // 队列链缺席：静默零入队
    var n = 0;
    var firstIdx = -1;
    (Array.isArray(tracks) ? tracks : []).forEach(function (track) {
      if (!track || !track.matched) return; // 整张播放跳过 unmatched（spec §3/§5）
      try {
        var idx = push(songFromTrack(track)); // 单参＝默认队尾追加；不传 position：抢「下一首」不是整张/单曲入队的语义
        n += 1;
        if (firstIdx < 0 && typeof idx === 'number' && idx >= 0) firstIdx = idx; // 首个新入队项的插入位
      } catch (e) { /* 既有队列链自己抛错：不虚报这一首，也不因此丢掉后面的曲目 */ }
    });
    return { n: n, firstIdx: firstIdx };
  }

  // 追加后立刻起播：用既有全局 playQueueAt（13-playback-start-audio.js:932，async）播**首个新入队项**，
  // 兑现 spec line 40「整封面可点即播」——只入队不出声不满足批准设计（参照库 07-album-detail.js「播完当前索引」的既有口径）。
  // · 不替换、不清空、不碰队列内部态：只把 queueSong 回的那个插入索引交给既有起播链（起播/本地优先/换源都在 05-playback 里）。
  // · { manual:true }＝手动起播，沿用既有口径（14-player-controls.js:545），不是自动连播。
  // · 缺席守卫：05-playback 段没加载时静默不起播，绝不抛（与入队同样的 typeof 口径）。
  // · 返回 Promise 时补 .catch，避免未处理 rejection；本层不 await 起播结果（起播成败归既有链）。
  function startPlaybackAt(idx) {
    if (typeof idx !== 'number' || idx < 0) return;
    if (typeof window.playQueueAt !== 'function') return; // 起播链缺席：已入队即可，静默不播
    var r;
    try {
      r = window.playQueueAt(idx, { manual: true });
    } catch (e) { return; } // 既有起播入口自己兜底；本层只保证委托不抛
    if (r && typeof r.catch === 'function') r.catch(function () { /* 只防 unhandled rejection，起播失败由既有链提示 */ });
  }

  // payload 命中：两张 Map 都是 Map<DOM 节点, 读层对象>，只有点击时才线性扫一遍（当前轴卡数/详情轨数有界）。
  // 查不到＝那份 payload 已经随切轴/关闭被清掉：这条播放路径不可达（不请求、不入队、不复活旧数据）。
  function gridCardById(id) {
    var key = String(id == null ? '' : id);
    var found = null;
    gridPayload.forEach(function (card) {
      if (found || !card) return;
      if (String(card.id == null ? '' : card.id) === key) found = card;
    });
    return found;
  }

  function detailTrackById(trackId) {
    var key = String(trackId == null ? '' : trackId);
    var found = null;
    detailPayload.forEach(function (track) {
      if (found || !track) return;
      if (String(track.id == null ? '' : track.id) === key) found = track;
    });
    return found;
  }

  // 整张播放：卡 payload 在场且 card.playable（playButton 的 disabled 同源）才向读层要曲目；
  // 顺序照读层返回的 tracks 原样（本层绝不 sort/重排，spec §4），unmatched 在入队时被过滤。
  // 入队后立刻播首个新入队项（spec line 40「整封面可点即播」）。playSeq 代数以「入队」为界：
  // 晚到的详情响应在 playSeq 检查处就 return，因此**既不入队也不起播**——起播天然被同一作废口径盖住。
  // 弹窗轴的整单播放把「进行中」显式打在窗口上（参照库 742-743 同一收口）。
  // 全屏详情没有这两枚节点，modal 层缺席时 setBusy 分支整个跳过——所以判据用 detailForm，不看 DOM 存在性。
  // R8（批D Task 5 修复轮·发现③）：playEntity 与 playEntityShuffled 此前把同一段逻辑逐字写了两遍，
  // 七步守卫（busy 闸／card.playable 闸／读层缺席／playSeq 作废／catch→0／零入队状态行／finally 放钮）
  // 各写了两遍 ⇒ 收拢为唯一核心 playTracks；shuffle 只是入参：多「本地副本上 Fisher-Yates」一步，
  // 其余一字不差。公开面仍是 playEntity／playEntityShuffled 两枚薄封装（09 与全部测试的调用点不变）。
  // tests/mlib-detail-modal-bindings.test.js 的两条随机用例 + mlib-page-playback 的整张用例就是这次折叠的
  // 行为守卫（折叠前后同一份输出，含「读层 res.tracks 不被覆写」那条）。
  async function playTracks(axis, id, shuffle) {
    var modal = detailForm(axis) === 'modal' ? detailModalLayer() : null;
    // 窗口代数（批D 终审 Important②）：一份窗先后承载不同实体，closeDetail 只 bump requestSeq。
    // A 的在途响应回来时用户可能已把窗口重开成 B——入队/起播照旧（参照库语义：旧实体的乐该放完），
    // 但 setBusy/setStatus 是「写窗口」，代数变了就必须丢，否则 B 播放中两颗整单钮被 A 放掉、
    // A 的零入队文案写进 B 的状态行。
    var genNow = modal && typeof modal.currentGen === 'function' ? modal.currentGen() : null;
    function windowLive() {
      return !modal || genNow == null || (typeof modal.currentGen === 'function' && modal.currentGen() === genNow);
    }
    if (modal) modal.setBusy(true);                 // 进 await 前收钮：读层是异步的，连点会入队两份
    try {
      var read = readLayer();
      var card = gridCardById(id);
      // 卡快照说不可播＝零入队；但窗口钮的可点是按**详情**算的，网格脏（通知刷新被延后，
      // 08:672-679）时两边会不一致 ⇒ 不许静默，走同一条状态行收口给话说（终审 Important③）。
      if (!card || !card.playable) {
        // modal 为空＝页轴全屏详情（没有状态行这张窗）：维持既有静默口径，只回 0。
        if (modal && windowLive() && read && typeof read.unplayableHint === 'function') {
          modal.setStatus(unplayableHintOf(read), 'warn');
        }
        return 0;
      }
      if (!read || typeof read.getDetail !== 'function') return 0;
      var seqNow = playSeq;
      var res;
      try {
        res = await read.getDetail(axis, id);
      } catch (e) {
        return 0; // 读层约定不抛；真抛＝零入队
      }
      if (seqNow !== playSeq) return 0; // 在途期间用户切轴/关闭：晚到的响应一份都不入队、一步都不起播（通知刷新不在此列，R 裁2）
      var tracks = res && res.tracks;
      if (shuffle) {
        // spec §4「本层绝不 sort」约束的是**渲染**顺序；随机钮本来就是来改顺序的，不冲突。
        var arr = Array.isArray(tracks) ? tracks.filter(Boolean) : [];   // 本地副本：不覆写读层那份共享数组
        for (var i = arr.length - 1; i > 0; i -= 1) {                                      // 参照库 1078-1084 逐字
          var j = Math.floor(Math.random() * (i + 1));
          var tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
        }
        tracks = arr;
      }
      var enq = enqueueMatched(tracks);                                                    // unmatched 仍在这一步被过滤
      if (enq.n > 0) startPlaybackAt(enq.firstIdx); // 追加到位后再播这一首（不 await、不看返回值）
      else if (modal && windowLive()) modal.setStatus(unplayableHintOf(read), 'warn'); // 零入队必须给话说，文案取读层既有 hint
      return enq.n;
    } finally {
      if (modal && windowLive()) modal.setBusy(false); // 成功/失败/作废三条路都要放钮；但只放「还是我的那扇窗」
    }
  }

  // 两枚薄封装＝既有公开面（09 的整单/随机分支与测试都调它们，调用点一字不动）。
  // 打乱用参照库 1078-1084 的 Fisher-Yates 逐字（在核心里，仅 shuffle＝true 时跑）；
  // 入队/起播仍走 enqueueMatched + startPlaybackAt 同一条链。
  function playEntity(axis, id) { return playTracks(axis, id, false); }
  function playEntityShuffled(axis, id) { return playTracks(axis, id, true); }

  // 单曲入队：用已渲染的那份 payload（不再打读层——行本来就在那儿），入队后立刻播该项，
  // 与整张/卡点击同一「追加即起播」口径（spec line 40 两模一致）。
  function playTrack(trackId) {
    var track = detailTrackById(trackId);
    if (!track || !track.matched) return 0;
    var enq = enqueueMatched([track]);
    if (enq.n > 0) startPlaybackAt(enq.firstIdx);
    return enq.n;
  }

  window.stellaMlibPage = Object.assign(window.stellaMlibPage || {}, {
    openAxis: openAxis, close: close, openDetail: openDetail, closeDetail: closeDetail,
    playEntity: playEntity, playTrack: playTrack, playEntityShuffled: playEntityShuffled,
    // 批D 新增判据面：形态与当前详情实体（09 只读这两个，不读 DOM 属性）
    detailForm: detailForm, currentDetail: currentDetail,
    // 批E-3：简介展开/收起（由 09 的 click 委托转调，本层不挂监听）
    toggleArtistBio: toggleArtistBio,
    // 批E-3b：发行分区展开/收起（同上，仍由 09 委托转调）
    toggleArtistReleases: toggleArtistReleases,
    // 批E-3c：纠正入口的候选面板与选中动作（同上）
    toggleArtistPinChooser: toggleArtistPinChooser,
    chooseArtistPin: chooseArtistPin,
    // 批E-4c：发行二级页的开合与播放（同上，仍由 09 委托转调）
    openRelease: openRelease,
    closeRelease: closeRelease,
    playReleaseTrack: playReleaseTrack,
    // 批E-4d：层级返回（09 的返回钮只管调这个，弹哪一层由页面层说了算）
    popDetailView: popDetailView,
  });
})();
