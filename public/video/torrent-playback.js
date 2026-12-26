/*
 * Stellaflix 影视模块 — BT 候选「入队 → 起播」闭环控制器 (torrent-playback.js)
 * ----------------------------------------------------------------------------
 * 六期 Batch B5（选源 → 入队 → 起播全闭环）新增。
 *
 * 职责：详情页候选面板选中一条 Torznab 候选后，本模块接管后续链路：
 *   ① route 判定（内核/qBt）→ ② stream.addMagnet 入 TorrServer →
 *   ③ stream.getUrl(btih,index,{fromlast}) 取无凭据流地址（含续播口径）→
 *   ④ 复用既有 huilian-player-bar 挂 mpv overlay 起播 →
 *   ⑤ 轮询 stream.list 展示任务状态/进度；失败给「换源重试 / 转完整下载 / 关闭」。
 *
 * 复用而非重写：媒体控制/seek/停种/删除全部委托 public/video/huilian-player-bar.js
 * （汇联页同款实现），本模块只做「候选 → 任务 → 起播」编排与一层轻量播放界面。
 *
 * 安全：渲染层全程只拿无凭据 URL；Authorization 由主进程在 mpv-overlay-create
 * 内按 taskId 注入（见 desktop/ipc-video.js）。候选标题为远端不可信文本，
 * 一律走 textContent，禁止 innerHTML。错误串一律经 describeError 归一为固定中文
 * 文案——download.* 等桥接边界可能回传带 IP/端口/响应体的原始 message，
 * 未收录串只做泛化展示，绝不把原文拼进 toast/面板（详见该函数注释）。
 *
 * 依赖：window.stellaflixVideo.{stream,download}（desktop/preload-video.js 白名单）、
 *       SFV.huilianPlayerBar（播控条）。
 *
 * C5.5（八期 §0.9 主人拍板）：命中「应走 qBt」封闭清单（route reason 四值 +
 * FALLBACK_ERRORS，含内核运行期停滞/超时族）时**自动** download.addTorrent，
 * 不再仅弹手动面板；非清单错误仍走原失败面板。判据三处同源：本文件
 * QBT_ROUTE_REASONS / FALLBACK_ERROR_CODES、desktop/stream-kernel/route.js、
 * huilian-player-bar.js 内联表（一致性用例钉桩，见 tests/b5-torrent-playback.test.js）。
 * 职责保持单一（候选 → 任务 → 起播编排）；vm 沙盒可加载（无 document 时仅跑
 * 状态机，UI 方法安全空转）。
 *
 * H3-D（十期计划 §3-H3-D / §4-D）：卡住/停滞/命中失败码时**按候选池自动换源重试**。
 * 触发口径复用 C5.5 的 FALLBACK_ERROR_CODES，但只取「按种子而异、换一条可能就好了」
 * 的子集（见 AUTO_SWITCH_ERROR_CODES）——全局性/内核性码仍走自动转 qBt，换源徒耗时间。
 * 另有渲染层停滞观测，判据为**双条件**：下载无进展（progress/dlRate）**且**播放位置
 * （time-pos）未推进，两者各自连续 stallWindowMs（默认 30s）静默才触发。单看下载会
 * 误伤正常播放——H2 保留采样实证：phaseFf 约 62s dlRate=0（缓存淘汰，loadedSize
 * 74.25MB→67.04MB）而播放推进到片尾、phase1 约 31s progress 恒定亦播放正常；阈值
 * 依据（H2 全程 0 次 >3s 停顿、冷启 ≤20s）与标定缺口见 findings §2.2/§6。
 * seek/倍速经位置跳跃识别后设 8s 抑制窗（H2 seek 恢复实测 1.2–2.83s）。
 * 评审 P1 收口：开关默认**关**（localStorage 缺省 false）——「弱限速 + 假死 swarm」
 * 正面标定完成前不默认开启（重新开启计划见 findings §6）。重试上限/退避走 localStorage
 * 常量，默认保守（最多自动换 2 条）；用户任何手动动作（换源重试/转完整下载/关闭/
 * 新起播）立即作废在途自动链（autoGen 代次 + startSeq）。刻意**不做自动连播**：
 * eof 行为不变。
 */
(function (global) {
  'use strict';
  var SFV = (global.StellaflixVideo = global.StellaflixVideo || {});
  if (SFV.torrentPlayback) return; // 幂等守卫

  var POLL_INTERVAL_MS = 2000;
  var LAYER_CLASS = 'sfv-torrent-layer';

  var startSeq = 0;      // 起播代次：换候选/关闭后旧在途回调整段丢弃
  var layer = null;      // { root, stage, status, panelHost }
  var barApi = null;     // huilianPlayerBar 实例
  var pollTimer = null;
  var tried = {};        // 本轮已尝试候选 id（换源重试跳过）
  // C5.5：本轮已自动转 qBt 的候选 id（同一候选不重复自动转，避免连点/在途回调循环）。
  var autoQbtTried = Object.create(null);
  var exitNotified = false;
  var currentOpts = null; // 当前轮 onExit 等回调（close 时通知一次）
  // C3 边看边删：所有「已入队且可能残留」的种子标识集合（btih → 入队代次 seq）。
  // addMagnet 成功即记账（即便后续取流失败）；start/close 回收全部旧轮条目，
  // 换源重试回收本轮已被取代的条目，迟到的 add 响应单独补删；逐个
  // remove(deleteFiles=true)，绝不批量误删；qBt 完整下载任务不在此列。
  var addedBtihs = Object.create(null);
  // G1 评审 P3：删除在途标记（btih+代次）。重复 close/回收不得并发重发同一删除，
  // 但失败回执到达后必须解除，否则会堵住后续重试。
  var removingBtihs = Object.create(null);
  var activeBtih = '';   // 最近一次入队的 btih（currentBtih()/同身份判断用）
  var activeFinger = ''; // 最近一次入队候选的身份指纹
  var cleanupFailNotified = false; // 每轮最多一次删除失败轻提示
  // C4：窗口隐藏红线（原汇联页 I4 语义迁入全局层）——隐藏时只拆画面（销毁 overlay），
  // 保留任务与记账；恢复显示不自动重挂，由用户重新选源/起播。
  var hiddenDetached = false;
  var visibilityBound = false;
  // H3-D：自动换源运行时状态。autoAttempt=本轮已执行的自动换源次数；
  // autoGen=在途自动链代次令牌（手动动作/新起播即自增，令旧定时器回调整段丢弃）；
  // autoTimer=退避等待中的换源调度；liveCandidate=当前正在跑/在播的候选。
  var autoAttempt = 0;
  var autoGen = 0;
  var autoTimer = null;
  var liveCandidate = null;

  function doc() { return global.document || null; }
  function bridge() { return global.stellaflixVideo || null; }
  function toast(msg) {
    if (SFV.detail && typeof SFV.detail.toast === 'function') {
      try { SFV.detail.toast(msg); } catch (e) {}
    }
  }

  function el(tag, cls, text) {
    var d = doc();
    if (!d || !d.createElement) return null;
    var n = d.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  /* ==================================================================
   * 纯函数（可 vm 直接断言，无 DOM/网络）
   * ================================================================== */

  /** 候选唯一键：优先 info-hash，缺失时退标题+体积（Torznab 无 hash 条目保留但降权）。 */
  function candidateId(c) {
    if (!c) return '';
    if (c.infoHash) return String(c.infoHash).toLowerCase();
    return 't:' + String(c.title || '') + ':' + (c.sizeBytes || 0);
  }

  /**
   * 候选身份指纹：优先 infoHash，其次 magnet（同一磁链的不同写法归一为小写）。
   * 用于 start() 的「同身份不删后重下」判断。
   */
  function candidateFinger(c) {
    if (!c) return '';
    if (c.infoHash) return 'h:' + String(c.infoHash).toLowerCase();
    if (c.magnet) return 'm:' + String(c.magnet).toLowerCase();
    return 't:' + String(c.title || '') + ':' + (c.sizeBytes || 0);
  }

  /* ==================================================================
   * H3-C：有界预取计划（纯函数镜像，与 desktop/stream-kernel/preload-plan.js 数值一致）
   * ================================================================== */

  // 与主进程 preload-plan.js 同键：开关默认关；限额可在设置里覆盖（生产默认按融合计划）。
  var PRELOAD_TOGGLE_KEY = 'stellaflix-sfv-preload-best-v1';
  var PRELOAD_LIMITS_KEY = 'stellaflix-sfv-preload-limits-v1';
  var PRELOAD_MIB = 1024 * 1024;
  var PREFETCH_CHUNK_BYTES = 1 * PRELOAD_MIB; // 内核 MAX_PREFETCH_BYTES 同值
  // E：单次点击总量硬上限（与 preload-plan.MAX_PREFETCH_TOTAL_BYTES 同值）。
  var PRELOAD_MAX_TOTAL_BYTES = 32 * PRELOAD_MIB;
  var PRELOAD_DEFAULT_LIMITS = Object.freeze({
    minHeadBytes: 24 * PRELOAD_MIB,
    maxHeadBytes: 96 * PRELOAD_MIB,
    tailBytes: 2 * PRELOAD_MIB,
  });

  /** 正数字节字段读取（与 preload-plan.toBytes 同口径：非正数一律回退默认）。 */
  function preloadToBytes(v, fallback) {
    var n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
  }

  /**
   * 限额归一（与 preload-plan.clampLimits 逐项一致）：非有限/非正数回默认；
   * maxHead < minHead 时交换。
   */
  function clampPreloadLimits(raw) {
    var src = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
    var minHead = preloadToBytes(src.minHeadBytes, PRELOAD_DEFAULT_LIMITS.minHeadBytes);
    var maxHead = preloadToBytes(src.maxHeadBytes, PRELOAD_DEFAULT_LIMITS.maxHeadBytes);
    var tail = preloadToBytes(src.tailBytes, PRELOAD_DEFAULT_LIMITS.tailBytes);
    if (maxHead < minHead) { var t = minHead; minHead = maxHead; maxHead = t; }
    return { minHeadBytes: minHead, maxHeadBytes: maxHead, tailBytes: tail };
  }

  /**
   * 预取计划：头段 + 尾段（与 preload-plan.planPreloadBytes 同口径同形状）。
   * head = clamp(size/30, minHead, maxHead)；tail = min(tailBytes, size-head)。
   * size 非法/≤0 时全 0（不预取）。
   */
  function planPreloadBytes(fileSize, limits) {
    var l = clampPreloadLimits(limits);
    var size = Number(fileSize);
    if (!Number.isFinite(size) || size <= 0) {
      return { headStart: 0, headBytes: 0, tailStart: 0, tailBytes: 0, totalBytes: 0 };
    }
    size = Math.floor(size);
    var head = Math.min(size, Math.max(l.minHeadBytes, Math.min(l.maxHeadBytes, Math.floor(size / 30))));
    var tail = Math.min(l.tailBytes, Math.max(0, size - head));
    // E：单次点击总量硬上限——先削尾段，再削头段（与 preload-plan 同口径）。
    if (head + tail > PRELOAD_MAX_TOTAL_BYTES) {
      var over = head + tail - PRELOAD_MAX_TOTAL_BYTES;
      var cutTail = Math.min(tail, over);
      tail -= cutTail;
      over -= cutTail;
      head = Math.max(0, head - over);
    }
    var tailStart = tail > 0 ? size - tail : 0;
    return {
      headStart: 0,
      headBytes: head,
      tailStart: tailStart,
      tailBytes: tail,
      totalBytes: head + tail,
    };
  }

  /** 开关读 localStorage（'1'/'true' 视为开，缺省/异常一律关）。 */
  function readPreloadToggle(storage) {
    var s = storage || null;
    try {
      if (!s && global && global.localStorage) s = global.localStorage;
    } catch (_) { s = null; }
    if (!s || typeof s.getItem !== 'function') return false;
    try {
      var v = String(s.getItem(PRELOAD_TOGGLE_KEY) || '').trim().toLowerCase();
      return v === '1' || v === 'true';
    } catch (_) { return false; }
  }

  /** 限额读 localStorage（与 preload-plan.readLimits 同口径：JSON 非法/缺省回默认，不抛错）。 */
  function readPreloadLimits(storage) {
    var s = storage || null;
    try {
      if (!s && global && global.localStorage) s = global.localStorage;
    } catch (_) { s = null; }
    if (!s || typeof s.getItem !== 'function') return PRELOAD_DEFAULT_LIMITS;
    try {
      var raw = s.getItem(PRELOAD_LIMITS_KEY);
      if (raw == null || String(raw).trim() === '') return PRELOAD_DEFAULT_LIMITS;
      var parsed = JSON.parse(String(raw));
      return clampPreloadLimits(parsed && typeof parsed === 'object' ? parsed : {});
    } catch (_) { return PRELOAD_DEFAULT_LIMITS; }
  }

  /** 把首尾预算切成 ≤1MiB 的有序请求片（start/maxBytes）。 */
  function buildPrefetchChunks(fileSize, limits) {
    var p = planPreloadBytes(fileSize, limits);
    var chunks = [];
    var off = 0;
    while (off < p.headBytes) {
      var n = Math.min(PREFETCH_CHUNK_BYTES, p.headBytes - off);
      chunks.push({ start: off, maxBytes: n });
      off += n;
    }
    if (p.tailBytes > 0) {
      var tailStart = Math.max(p.headBytes, Math.floor(fileSize) - p.tailBytes);
      if (tailStart < 0) tailStart = 0;
      var seen = (chunks.length && chunks[chunks.length - 1].start + chunks[chunks.length - 1].maxBytes) || 0;
      if (seen > tailStart) tailStart = seen;
      while (tailStart < fileSize) {
        var tn = Math.min(PREFETCH_CHUNK_BYTES, Math.floor(fileSize) - tailStart);
        if (tn <= 0) break;
        chunks.push({ start: tailStart, maxBytes: tn });
        tailStart += tn;
      }
    }
    return chunks;
  }

  /* ==================================================================
   * C5.5：自动转完整下载（qBt）的封闭判据
   * ================================================================== */

  /**
   * 应自动转 qBt 的路由 reason：route.js REASON 中 decision==='qbt' 的四值
   * （OK 之外的全部）。route=qbt 属全局策略判定，换任何种子结论相同。
   */
  var QBT_ROUTE_REASONS = Object.freeze([
    'MODE_OFF', 'KERNEL_QBT', 'V2_UNSUPPORTED', 'GRAY_MULTI_FILE'
  ]);

  /**
   * 可回落错误码：与 desktop/stream-kernel/route.js 的 FALLBACK_ERRORS、
   * huilian-player-bar.js 内联 STREAM_FALLBACK_ERRORS **逐项一致**（三处同源）。
   * 含内核运行期停滞/超时族（STREAM_STALLED / STREAM_METADATA_TIMEOUT /
   * TORRSERVER_*）。改动任一处必须同步另两处，一致性用例钉桩：
   * tests/b5-torrent-playback.test.js「三处回落清单逐项相等」。
   * 刻意不含输入/协议编程错误（INVALID_* / INVALID_LINK / INVALID_RANGE）
   * 与 STREAM_CLEANUP_FAILED——那类回落 qBt 只会掩盖缺陷或造成双下载。
   */
  var FALLBACK_ERROR_CODES = Object.freeze([
    'STREAM_METADATA_TIMEOUT',
    'STREAM_STALLED',
    'STREAM_NOT_AVAILABLE',
    'STREAM_UNSUPPORTED_V2',
    'STREAM_NOT_FRIENDLY',
    'STREAM_DISABLED',
    // 六期 B3：TorrServer 侧可回落码（与 ipc-video 归一后的固定串一一对应）
    'TORRSERVER_TIMEOUT',
    'TORRSERVER_CONNECT_REFUSED',
    'TORRSERVER_REQUEST_FAILED',
    'TORRSERVER_BAD_RESPONSE',
    'TORRSERVER_ADD_NO_HASH',
    'TORRSERVER_NOT_FOUND',
    'TORRSERVER_READY_TIMEOUT',
    'TORRSERVER_SPAWN_FAILED',
    'TORRSERVER_EXITED_BEFORE_READY',
    'TORRSERVER_PORT_FAILED',
    'TORRSERVER_CLIENT_UNAVAILABLE',
    'TORRSERVER_DATA_DIR_FAILED',
    'TORRSERVER_ACCS_DB_FAILED',
    'TORRSERVER_DIST_MANIFEST_INVALID',
    'TORRSERVER_CHECKSUM_MISMATCH',
    'TORRSERVER_SIZE_MISMATCH',
    'TORRSERVER_UNREADABLE'
  ]);

  /** route reason 是否属「应自动转 qBt」四值。 */
  function isQbtRouteReason(reason) {
    return QBT_ROUTE_REASONS.indexOf(String(reason || '')) >= 0;
  }

  /** 错误码是否命中 FALLBACK_ERRORS（内核不可用/停滞/超时可回落族）。 */
  function isFallbackErrorCode(code) {
    return FALLBACK_ERROR_CODES.indexOf(String(code || '')) >= 0;
  }

  /**
   * 封闭清单总判据：reason 或 code 任一命中即「应自动转 qBt」。
   * 两个命名空间无交集（reason 为 MODE_OFF/KERNEL_QBT 等，code 为 STREAM_ 与 TORRSERVER_ 前缀），
   * 故可合并为一个入口供 route / addMagnet / getUrl 三处复用。
   */
  function shouldAutoFallbackToQbt(reasonOrCode) {
    var s = String(reasonOrCode || '');
    return isQbtRouteReason(s) || isFallbackErrorCode(s);
  }

  /** 任务状态中文（只映射内核确实给出的 state，未知原样小写呈现，不臆造）。 */
  function stateText(s) {
    var map = {
      streaming: '缓冲中', downloading: '下载中', paused: '已暂停',
      checking: '校验中', cached: '已缓存', finished: '已完成',
      stalled: '停滞', meta: '等待元数据', error: '出错',
      // 内核 list 的 state（live/paused/finished/error）：live=活跃下载。
      live: '下载中'
    };
    var k = String(s || '').toLowerCase();
    return map[k] || (k || '未知');
  }

  /** 任务行 → 状态行文案（名称 · 状态 · 百分比 · 做种数/下载速率）。 */
  function statusText(row) {
    var r = row || {};
    var parts = [];
    if (r.name) parts.push(String(r.name));
    parts.push(stateText(r.state));
    if (typeof r.progress === 'number' && r.progress > 0) {
      parts.push(Math.round(r.progress * 100) + '%');
    }
    if (typeof r.seeders === 'number' && isFinite(r.seeders)) parts.push('种子 ' + r.seeders);
    if (typeof r.dlRateMbps === 'number' && isFinite(r.dlRateMbps) && r.dlRateMbps > 0) {
      parts.push('下载 ' + (Math.round(r.dlRateMbps * 100) / 100) + ' MiB/s');
    }
    return parts.join(' · ');
  }

  /**
   * 固定错误码 → 中文文案。**未收录的串一律泛化展示，不拼接原文**：download.* 等
   * 桥接边界未必回固定英文串（qbt-add 失败可能带 IP/端口/res.body），原样带出会把
   * 内部/远端信息拼进 toast/面板。报障请查主进程日志（只记固定码 + btih）。
   * 新增已知固定码时在此补中文映射即可；未知串只呈现统一兜底文案。
   */
  function describeError(code) {
    var map = {
      QBT_DISABLED: 'qBt 默认禁用，需自备 qBittorrent，并在包配置 stellaflixVideo.qbt.enabled=true 后重启',
      QBT_UNREACHABLE: '完整下载服务不可达，请检查 qBt 是否在运行',
      QBT_NOT_FOUND: '未找到 qBittorrent 程序',
      QBT_ADD_FAILED: '加入完整下载任务失败',
      STREAM_UNAVAILABLE: '流式播放不可用（桌面版未就绪）',
      STREAM_DISABLED: '流式内核已在设置中关闭',
      STREAM_NOT_FRIENDLY: '该种子为多文件且当前处于灰度模式，已交完整下载',
      STREAM_UNSUPPORTED_V2: '该种子为纯 v2 协议，暂不支持边下边播',
      STREAM_METADATA_TIMEOUT: '种子元数据获取超时',
      STREAM_STALLED: '种子数据长时间无进展，已停滞',
      STREAM_TASK_NOT_FOUND: '未找到该种子任务',
      STREAM_CLEANUP_FAILED: '任务清理失败，请稍后重试',
      BT_ROUTE_DISABLED: '当前设置不走边下边播内核',
      BT_ROUTE_FAILED: '无法判定该种子的播放通道',
      BT_ADD_FAILED: '加入种子任务失败',
      BT_ADD_NO_HASH: '任务已创建但未返回种子标识',
      BT_URL_FAILED: '获取流式地址失败',
      TORZNAB_NO_INDEXERS: '尚未启用任何索引器，请在「流式设置 → 种子索引器」中配置',
      TORZNAB_INVALID_QUERY: '搜索关键词无效',
      TORZNAB_RATE_LIMITED: '搜索过于频繁，请稍后再试',
      TORZNAB_RESPONSE_TOO_LARGE: '索引器响应过大，已中止',
      TORZNAB_SEARCH_FAILED: '种子检索失败',
      TORRSERVER_TIMEOUT: '流式内核响应超时',
      TORRSERVER_CONNECT_REFUSED: '流式内核未启动或连接被拒',
      TORRSERVER_NOT_FOUND: '未找到流式内核程序',
      TORRSERVER_READY_TIMEOUT: '流式内核启动超时',
      TORRSERVER_SPAWN_FAILED: '流式内核启动失败',
      TORRSERVER_EXITED_BEFORE_READY: '流式内核提前退出',
      TORRSERVER_PORT_FAILED: '流式内核端口占用',
      TORRSERVER_CLIENT_UNAVAILABLE: '流式客户端不可用',
      TORRSERVER_DIST_MANIFEST_INVALID: '流式内核分发清单无效',
      TORRSERVER_CHECKSUM_MISMATCH: '流式内核校验和不符',
      TORRSERVER_SIZE_MISMATCH: '流式内核体积不符',
      TORRSERVER_UNREADABLE: '流式内核分发包不可读'
    };
    var k = String(code || '');
    // 未收录串（含桥层原始 message）：只做泛化展示，绝不回显原文。
    return map[k] || '操作失败，请稍后重试';
  }

  /** 路由 reason → 中文（route.js REASON 固定串）。 */
  function describeRouteReason(reason) {
    var map = {
      MODE_OFF: '当前设置已关闭边下边播，可改用完整下载',
      V2_UNSUPPORTED: '该种子协议不支持边下边播，可改用完整下载',
      GRAY_MULTI_FILE: '多文件种子在灰度模式下交完整下载',
      KERNEL_QBT: '当前设置使用 qBt 完整下载'
    };
    return map[String(reason || '')] || '当前通道不支持该种子';
  }

  /**
   * 换源重试选取：按候选池顺序找「未尝试过、有 magnet、与当前不同」的下一条。
   * @returns {object|null}
   */
  function pickNextCandidate(candidates, triedMap, current) {
    var list = Array.isArray(candidates) ? candidates : [];
    var curId = candidateId(current);
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      if (!c || !c.magnet) continue;
      var id = candidateId(c);
      if (id === curId) continue;
      if (triedMap && triedMap[id]) continue;
      return c;
    }
    return null;
  }

  /* ==================================================================
   * H3-D：自动换源自愈（触发码子集 / 停滞观测 / 次数与退避 / 代次守卫）
   * ================================================================== */

  /**
   * 参与自动换源的固定错误码——FALLBACK_ERROR_CODES 的**子集**（判定口径同源）。
   * 只收「按种子而异」的健康类码：元数据拉不到（死种/无 swarm）、起播后长时间无进展。
   * 刻意排除全局性/内核性码：route reason 四值（MODE_OFF/KERNEL_QBT/V2_UNSUPPORTED/
   * GRAY_MULTI_FILE）与 STREAM_NOT_AVAILABLE / STREAM_DISABLED /
   * STREAM_UNSUPPORTED_V2 / STREAM_NOT_FRIENDLY / TORRSERVER_* ——换任何种子结论
   * 相同（多文件灰度模式对整个候选池一致），自动换源只会徒耗用户时间，仍按原路径
   * 自动转完整下载（见 findings §2 判定矩阵）。
   */
  var AUTO_SWITCH_ERROR_CODES = Object.freeze([
    'STREAM_METADATA_TIMEOUT',
    'STREAM_STALLED'
  ]);

  // 开关/限额键（渲染层 localStorage；设置面板未接线，属本批遗留）。
  var AUTO_SWITCH_TOGGLE_KEY = 'stellaflix-sfv-auto-switch-v1';
  var AUTO_SWITCH_LIMITS_KEY = 'stellaflix-sfv-auto-switch-limits-v1';
  var AUTO_SWITCH_DEFAULT_LIMITS = Object.freeze({
    maxAttempts: 2,       // 保守默认：首轮失败后最多再自动换 2 条（共 ≤3 条源）
    backoffBaseMs: 2000,  // 首次自动换源前的退避
    backoffMaxMs: 10000,  // 退避上限（之后每轮 ×2 夹到该值）
    stallWindowMs: 30000  // 停滞观测窗：曾活动后连续 30s 无进展即判停滞
  });

  function isAutoSwitchErrorCode(code) {
    return AUTO_SWITCH_ERROR_CODES.indexOf(String(code || '')) >= 0;
  }

  /** 整数归一（夹取 [min,max]）；非法回默认。 */
  function autoSwitchInt(v, fallback, min, max) {
    var n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    n = Math.floor(n);
    if (n < min) n = min;
    if (n > max) n = max;
    return n;
  }

  /**
   * 限额归一：maxAttempts ∈ [0,5]（0 视同关闭）、backoffBase ∈ [0,60s]、
   * backoffMax ≥ base 且 ∈ [0,300s]、stallWindow ∈ [10s,600s]。
   */
  function clampAutoSwitchLimits(raw) {
    var src = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
    var d = AUTO_SWITCH_DEFAULT_LIMITS;
    var base = autoSwitchInt(src.backoffBaseMs, d.backoffBaseMs, 0, 60000);
    var cap = autoSwitchInt(src.backoffMaxMs, d.backoffMaxMs, 0, 300000);
    return {
      maxAttempts: autoSwitchInt(src.maxAttempts, d.maxAttempts, 0, 5),
      backoffBaseMs: base,
      backoffMaxMs: Math.max(base, cap),
      stallWindowMs: autoSwitchInt(src.stallWindowMs, d.stallWindowMs, 10000, 600000)
    };
  }

  /**
   * 开关读 localStorage：缺省**关**（评审 P1）。双条件判据虽已修掉「下载单侧误触发」，
   * 但「弱限速 + 假死 swarm」的正面标定尚未做，默认开启的误伤代价（中途切源并经 C3
   * 删除当前任务、丢播放位置）大于收益；仅 '1'/'true' 视为开，其余一律关。
   * 重新开启前的标定计划见 findings §6。
   */
  function readAutoSwitchToggle(storage) {
    var s = storage || null;
    try { if (!s && global && global.localStorage) s = global.localStorage; } catch (_) { s = null; }
    if (!s || typeof s.getItem !== 'function') return false;
    try {
      var v = String(s.getItem(AUTO_SWITCH_TOGGLE_KEY) || '').trim().toLowerCase();
      return v === '1' || v === 'true';
    } catch (_) { return false; }
  }

  /** 限额读 localStorage：JSON 非法/缺省回默认，不抛错。 */
  function readAutoSwitchLimits(storage) {
    var s = storage || null;
    try { if (!s && global && global.localStorage) s = global.localStorage; } catch (_) { s = null; }
    if (!s || typeof s.getItem !== 'function') return AUTO_SWITCH_DEFAULT_LIMITS;
    try {
      var raw = s.getItem(AUTO_SWITCH_LIMITS_KEY);
      if (raw == null || String(raw).trim() === '') return AUTO_SWITCH_DEFAULT_LIMITS;
      var parsed = JSON.parse(String(raw));
      return clampAutoSwitchLimits(parsed && typeof parsed === 'object' ? parsed : {});
    } catch (_) { return AUTO_SWITCH_DEFAULT_LIMITS; }
  }

  /** 第 n 次（0 起）自动换源前退避：base×2^n，夹到 cap；base=0 时无退避。 */
  function autoSwitchBackoffMs(index, limits) {
    var l = clampAutoSwitchLimits(limits);
    var n = Math.max(0, Math.floor(Number(index) || 0));
    var d = l.backoffBaseMs * Math.pow(2, n);
    if (!(d > 0)) return 0;
    return Math.min(d, l.backoffMaxMs);
  }

  // ---- 停滞判定（纯函数，vm 可逐边界断言）----
  // 口径（评审 P1 收口）：**双条件**——下载无进展（progress/dlRate）**且**播放未推进
  // （time-pos），两者各自连续 windowMs 静默才触发；任一侧在窗内有进展即不换源。
  // 只凭下载信号会误伤正常播放：H2 保留采样 phaseFf 约 62s dlRate=0（缓存淘汰，
  // loadedSize 74.25MB→67.04MB）却播到片尾、phase1 约 31s progress 恒定亦播放正常，
  // 均为「下载停滞但播放前进」，必须叠加播放侧证据。
  // 播放位置来源：startPolling 每轮从播控条 `#huilian-seek`（bar 持续刷新 time-pos/
  // duration）采集；无有效样本时 playArmed=false，此时永不触发——宁可不换，也不凭
  // 下载单侧信号误伤。计时只在「已见过活动」后武装：元数据/首片到达前的静默属正常
  // 冷启预算（H1 冷启 ≤20s、H3-C 最慢样本 31.7s 但期间下载在推进）。

  var STALL_TERMINAL_STATES = ['finished', 'cached', 'completed'];
  // 相邻采样位置跳跃超过该秒数视为 seek/拖拽（或高速倍速切换）。2s 轮询下正常 1x
  // 播放步长约 2s，5s 阈足以区分真实跳转而不把倍速误当进展。
  var STALL_SEEK_JUMP_SEC = 5;
  // 跳转后抑制窗：H2 seek 恢复实测 1.2–2.83s（±60s/回片头 ~1.21–1.22s、跨远端大跳
  // tail_minus30 2.83s），取 8s（H2 的 8s 量级）留足余量，且远小于 30s 停滞窗。
  var STALL_SEEK_SUPPRESS_MS = 8000;
  var STALL_POS_EPS = 0.05;

  function stallRowState(row) { return String((row && row.state) || '').toLowerCase(); }

  function stallRowProgress(row) {
    var n = Number(row && row.progress);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  /** 兼容主进程 list 行字段（dlRate）与既有测试夹具（dlRateMbps）。 */
  function stallRowDlRate(row) {
    var r = row || {};
    var n = Number(r.dlRate != null ? r.dlRate : r.dlRateMbps);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  /** 播放位置样本归一：{pos,dur} 或 null（无效/缺失一律 null，不臆造）。 */
  function stallPlaySample(play) {
    if (!play || typeof play !== 'object') return null;
    var p = Number(play.pos);
    if (!Number.isFinite(p) || p < 0) return null;
    var d = Number(play.dur);
    return { pos: p, dur: Number.isFinite(d) && d > 0 ? d : 0 };
  }

  /**
   * 单步停滞判定（双条件）：传入上一快照、当前任务行与播放位置样本。
   * snap: {armed,lastProgress,lastActivityAt,playArmed,lastPlayPos,lastPlayActivityAt,
   *        suppressUntil,done,fired}
   * play: {pos,dur} | null
   */
  function evaluateStallTick(snap, row, nowMs, windowMs, play) {
    var s = {
      armed: !!(snap && snap.armed),
      lastProgress: Number(snap && snap.lastProgress) || 0,
      lastActivityAt: Number(snap && snap.lastActivityAt) || 0,
      playArmed: !!(snap && snap.playArmed),
      lastPlayPos: Number(snap && snap.lastPlayPos) || 0,
      lastPlayActivityAt: Number(snap && snap.lastPlayActivityAt) || 0,
      suppressUntil: Number(snap && snap.suppressUntil) || 0,
      done: !!(snap && snap.done),
      fired: !!(snap && snap.fired)
    };
    var win = Number(windowMs);
    if (!Number.isFinite(win) || win < 0) win = AUTO_SWITCH_DEFAULT_LIMITS.stallWindowMs;
    if (s.done || s.fired) return { snap: s, triggered: false };
    if (STALL_TERMINAL_STATES.indexOf(stallRowState(row)) >= 0) {
      s.done = true;
      return { snap: s, triggered: false };
    }
    var prog = stallRowProgress(row);
    var dl = stallRowDlRate(row);
    if (!s.armed) {
      if (prog > 0 || dl > 0) { s.armed = true; s.lastActivityAt = nowMs; s.lastProgress = prog; }
    } else if (prog > s.lastProgress + 1e-9) {
      s.lastProgress = prog; s.lastActivityAt = nowMs;
    } else if (dl > 0) {
      s.lastActivityAt = nowMs;
    }
    var ps = stallPlaySample(play);
    if (ps) {
      if (!s.playArmed) {
        s.playArmed = true; s.lastPlayPos = ps.pos; s.lastPlayActivityAt = nowMs;
      } else {
        var delta = ps.pos - s.lastPlayPos;
        if (delta < -STALL_SEEK_JUMP_SEC || delta > STALL_SEEK_JUMP_SEC) {
          // seek/拖拽/高速倍速：只换播放基线并设抑制窗——跳转本身不算「播放推进」，
          // 静默计时延续，抑制窗内即使双窗已满也不触发（避免 seek 落点尚未出画即换源）。
          s.suppressUntil = nowMs + STALL_SEEK_SUPPRESS_MS;
          s.lastPlayPos = ps.pos;
        } else if (delta > STALL_POS_EPS) {
          s.lastPlayPos = ps.pos; s.lastPlayActivityAt = nowMs;
        }
      }
    }
    // 双条件：下载与播放**都**静默满窗，且不在 seek 抑制窗内，才触发。
    if (s.armed && s.playArmed &&
        nowMs - s.lastActivityAt >= win &&
        nowMs - s.lastPlayActivityAt >= win &&
        nowMs >= s.suppressUntil) {
      s.fired = true;
      return { snap: s, triggered: true };
    }
    return { snap: s, triggered: false };
  }

  // ---- 运行时：规划 / 调度 / 统一回落入口 ----

  function cancelAutoSwitchTimer() {
    if (autoTimer !== null) {
      try { global.clearTimeout(autoTimer); } catch (e) {}
      autoTimer = null;
    }
  }

  /** 手动操作/新起播即作废旧自动链（用户动作优先于自动重试）。 */
  function abortAutoSwitch() {
    autoGen += 1;
    cancelAutoSwitchTimer();
  }

  /** 规划一次自动换源：返回 {ok,next,delay,attempt,limit} 或不可换原因。 */
  function planAutoSwitch(c, o, seq) {
    if (seq !== startSeq) return { ok: false, reason: 'stale' };
    var lim = clampAutoSwitchLimits(readAutoSwitchLimits());
    if (!readAutoSwitchToggle() || lim.maxAttempts <= 0) {
      return { ok: false, reason: 'disabled', attempt: autoAttempt, limit: lim.maxAttempts };
    }
    if (autoAttempt >= lim.maxAttempts) {
      return { ok: false, reason: 'exhausted', attempt: autoAttempt, limit: lim.maxAttempts };
    }
    var next = pickNextCandidate((o && o.candidates) || [], tried, c);
    if (!next) return { ok: false, reason: 'no-next', attempt: autoAttempt, limit: lim.maxAttempts };
    return {
      ok: true, next: next,
      delay: autoSwitchBackoffMs(autoAttempt, lim),
      attempt: autoAttempt + 1,
      limit: lim.maxAttempts
    };
  }

  /** 最终失败文案：明确「已自动换源 n 次」+ 中文映射原因（不外带原文）。 */
  function autoSwitchFailText(attempt, limit, code, text) {
    return '自动换源 ' + attempt + ' 次后仍失败：' + (text || describeError(code));
  }

  /** 执行一次自动换源：置状态行 → 退避 → runCandidate（复用换源删除链与代次守卫）。 */
  function startAutoSwitch(plan, code, text, c, o, seq) {
    if (seq !== startSeq) return;
    cancelAutoSwitchTimer();
    var gen = ++autoGen;               // 新决策取代旧在途调度
    autoAttempt = plan.attempt;
    setStatus('正在自动换源 (' + plan.attempt + '/' + plan.limit + ')…');
    var delay = Math.max(0, Number(plan.delay) || 0);
    if (typeof global.setTimeout !== 'function') { runCandidate(plan.next, o, seq); return; }
    autoTimer = global.setTimeout(function () {
      autoTimer = null;
      if (gen !== autoGen || seq !== startSeq) return; // 手动中断/换轮次即丢弃
      runCandidate(plan.next, o, seq);
    }, delay);
  }

  /**
   * FALLBACK 码统一分流：换源码且可换 → 自动换源；换源码但次数耗尽 → 明确失败面板；
   * 其余（含全部非换源码）→ 沿用既有自动转 qBt，保持 C5.5 行为不变。
   */
  function handleFallbackCode(code, text, c, o, seq) {
    if (seq !== startSeq) return;
    if (!isAutoSwitchErrorCode(code)) { autoFallbackToQbt(c, o, seq, code); return; }
    var plan = planAutoSwitch(c, o, seq);
    if (plan.ok) { startAutoSwitch(plan, code, text, c, o, seq); return; }
    if (plan.reason === 'exhausted') {
      fail(code, autoSwitchFailText(plan.attempt, plan.limit, code, text), c, o, seq, true);
      return;
    }
    // 关闭 / 无剩余候选：自动换源无可执行对象，保持既有回落（自动转完整下载）。
    autoFallbackToQbt(c, o, seq, code);
  }

  /* ==================================================================
   * 播放层 UI（无 document 时全部安全空转——vm 状态机用例不依赖 DOM）
   * ================================================================== */

  function removeLayer() {
    if (layer && layer.root && layer.root.parentNode) {
      try { layer.root.parentNode.removeChild(layer.root); } catch (e) {}
    }
    layer = null;
  }

  function buildLayer(opts) {
    var host = (opts && opts.host) || (doc() && doc().body) || null;
    if (!host || !host.appendChild) return null;
    removeLayer();
    var root = el('div', LAYER_CLASS);
    if (!root) return null;

    var head = el('div', 'sfv-torrent-head');
    var title = el('div', 'sfv-torrent-title', ((opts && opts.view && opts.view.title) || 'BT 播放'));
    var x = el('button', 'sfv-torrent-close', '×');
    if (x) {
      x.type = 'button';
      x.setAttribute('aria-label', '关闭');
      // C3 边看边删：关闭即删任务+文件（不再保留任务）
      x.setAttribute('title', '关闭并删除任务');
      x.addEventListener('click', function () { api.close(); });
    }
    if (head) { if (title) head.appendChild(title); if (x) head.appendChild(x); }

    var stage = el('div', 'huilian-stage sfv-torrent-stage');
    if (stage) stage.setAttribute('data-playing', '0');

    var status = el('div', 'sfv-torrent-status', '正在准备…');
    var panelHost = el('div', 'sfv-torrent-panel-host');

    if (head) root.appendChild(head);
    if (stage) root.appendChild(stage);
    if (status) root.appendChild(status);
    if (panelHost) root.appendChild(panelHost);
    host.appendChild(root);
    layer = { root: root, stage: stage, status: status, panelHost: panelHost };
    return layer;
  }

  function setStatus(text) {
    if (layer && layer.status) layer.status.textContent = String(text || '');
  }

  function clearPanel() {
    if (!layer || !layer.panelHost) return;
    var ph = layer.panelHost;
    while (ph.children && ph.children.length) ph.removeChild(ph.children[0]);
  }

  /**
   * 失败/降级面板：标题 + 动作按钮（换源重试 / 转完整下载 / 关闭）。
   * 动作回调由调用方给出；缺省只保留「关闭」。
   */
  function showPanel(titleText, buttons) {
    if (!layer || !layer.panelHost) return;
    clearPanel();
    var box = el('div', 'sfv-torrent-panel');
    if (!box) return;
    var tip = el('div', 'sfv-torrent-panel-tip', titleText);
    if (tip) box.appendChild(tip);
    var bar = el('div', 'sfv-torrent-panel-actions');
    (buttons || []).forEach(function (b) {
      if (!b || !b.label) return;
      var btn = el('button', 'sfv-torrent-btn' + (b.primary ? ' sfv-torrent-btn--primary' : ''), b.label);
      if (!btn) return;
      btn.type = 'button';
      btn.addEventListener('click', function () { try { b.on(); } catch (e) {} });
      if (bar) bar.appendChild(btn);
    });
    if (bar) box.appendChild(bar);
    layer.panelHost.appendChild(box);
  }

  /* ==================================================================
   * 闭环状态机
   * ================================================================== */

  function stopPolling() {
    if (pollTimer !== null) {
      try { global.clearInterval(pollTimer); } catch (e) {}
      pollTimer = null;
    }
  }

  /**
   * 采集播放位置样本：读播控条 `#huilian-seek`（bar 持续刷新 time-pos/duration）。
   * bar 挂在 layer.root 下（container.parentNode），故从 root 查；无层时回退文档。
   */
  function readPlaybackSample() {
    var host = (layer && (layer.root || layer.stage)) || doc();
    if (!host || typeof host.querySelector !== 'function') return null;
    var seek = host.querySelector('#huilian-seek');
    if (!seek) return null;
    var pos = Number(seek.value);
    var dur = Number(seek.max);
    if (!Number.isFinite(pos) || pos < 0) return null;
    return { pos: pos, dur: Number.isFinite(dur) && dur > 0 ? dur : 0 };
  }

  function startPolling(btih, seq) {
    stopPolling();
    // H3-D：停滞观测只在自动换源可用（开关开且仍有次数）时武装；轮询本身照常。
    var autoOn = false;
    var autoWindowMs = AUTO_SWITCH_DEFAULT_LIMITS.stallWindowMs;
    try {
      var alim = readAutoSwitchLimits();
      autoWindowMs = alim.stallWindowMs;
      autoOn = readAutoSwitchToggle() && alim.maxAttempts > 0;
    } catch (_) { autoOn = false; }
    var stallSnap = null;
    var stallFired = false;
    // B（P2）：本快照归属的自动链代次。startAutoSwitch/abortAutoSwitch 会自增 autoGen，
    // 此后旧 tick（含其异步回执）整体失效——既不把状态行改回旧候选文案（长退避窗内
    // 文案回跳），也不再用旧候选的行做停滞判定（避免重复触发）。
    var tickAutoGen = autoGen;

    /** H3-D：任务行 + 播放位置推进停滞判定；命中则按当前在跑候选发起自动换源。 */
    function observeStall(row, play) {
      if (!autoOn || stallFired) return;
      if (!stallSnap) {
        stallSnap = {
          armed: false, lastProgress: 0, lastActivityAt: 0,
          playArmed: false, lastPlayPos: 0, lastPlayActivityAt: 0,
          suppressUntil: 0, done: false, fired: false
        };
      }
      var out = evaluateStallTick(stallSnap, row, Date.now(), autoWindowMs, play);
      stallSnap = out.snap;
      if (!out.triggered) return;
      stallFired = true;
      handleFallbackCode(
        'STREAM_STALLED',
        describeError('STREAM_STALLED'),
        liveCandidate,
        currentOpts || {},
        seq
      );
    }

    var tick = function () {
      if (seq !== startSeq) return;             // 已被新起播/关闭取代
      if (autoGen !== tickAutoGen) return;      // 已被自动换源决策取代（B）
      var b = bridge();
      if (!b || !b.stream || typeof b.stream.list !== 'function') return;
      Promise.resolve(b.stream.list()).then(function (res) {
        if (seq !== startSeq) return;
        if (autoGen !== tickAutoGen) return;    // 异步回执落入新代次即丢弃（B）
        if (!res || !res.ok || !Array.isArray(res.data)) return;
        for (var i = 0; i < res.data.length; i++) {
          var r = res.data[i];
          if (r && r.btih === btih) {
            setStatus(statusText(r));
            observeStall(r, readPlaybackSample());
            return;
          }
        }
      }).catch(function () { /* 轮询失败静默，下一轮自愈 */ });
    };
    if (typeof global.setInterval !== 'function') return; // 无定时器环境：跳过周期刷新
    pollTimer = global.setInterval(tick, POLL_INTERVAL_MS);
    tick();
  }

  function notifyExit(opts) {
    if (exitNotified) return;
    exitNotified = true;
    if (opts && typeof opts.onExit === 'function') {
      try { opts.onExit(); } catch (e) {}
    }
  }

  /**
   * C4：窗口隐藏红线（原汇联页 onDocVisibility 语义迁入全局层）。
   * 注册一次 visibilitychange；document 缺失/无 addEventListener 时静默跳过。
   */
  function ensureVisibilityGuard() {
    if (visibilityBound) return;
    var d = doc();
    if (!d || typeof d.addEventListener !== 'function') return;
    d.addEventListener('visibilitychange', onVisibilityChange);
    visibilityBound = true;
  }

  function onVisibilityChange() {
    var d = doc();
    if (!d) return;
    if (d.hidden) { detachForHidden(); return; }
    // 恢复显示不自动重挂（旧汇联页口径）：画面已拆，任务仍在，等用户重新起播。
  }

  /**
   * 隐藏时只拆画面：销 bar（内含 destroyOverlay/定时器/事件退订），
   * 保留 layer 与 addedBtihs 记账，绝不走 close()/reclaim（任务红线）。
   */
  function detachForHidden() {
    if (hiddenDetached) return;
    hiddenDetached = true;
    stopPolling();
    if (barApi && typeof barApi.destroy === 'function') {
      try { barApi.destroy(); } catch (e) {}
    }
    barApi = null;
  }

  /** 起播成功：把任务交给既有播控条（生命周期/停种/删除语义全部复用）。 */
  function mountPlayer(startSpec, c, o, seq) {
    if (!SFV.huilianPlayerBar || typeof SFV.huilianPlayerBar.create !== 'function') {
      fail('STREAM_UNAVAILABLE', '播控模块未加载', c, o, seq);
      return;
    }
    if (!layer || !layer.stage) { // 无 DOM 环境（vm 状态机）：只推进状态，不挂 bar
      setStatus('已起播：' + ((startSpec.row && startSpec.row.name) || ''));
      return;
    }
    var file = {
      name: (c && c.title) || (startSpec.row && startSpec.row.name) || '',
      size: (c && c.sizeBytes) || 0,
      stream_btih: startSpec.btih,
      stream_index: startSpec.index,
      stream_task_id: startSpec.taskId,
      stream_url: startSpec.url
    };
    // G3 裁决A：把任务文件快照交给播控条，供「选集」列出（≥2 视频文件才显示）。
    var episodeFiles = Array.isArray(startSpec.files) ? startSpec.files : [];
    // 换源重试复用同一播放层：先销旧 bar（销毁其 overlay），避免双条/双画面。
    if (barApi && typeof barApi.destroy === 'function') {
      try { barApi.destroy(); } catch (e) {}
      barApi = null;
    }
    barApi = SFV.huilianPlayerBar.create({
      bridge: bridge(),
      container: layer.stage,
      file: file,
      files: episodeFiles,
      hash: startSpec.btih,
      onClose: function () { api.close(); },
      // 自然播完（eof）后状态行不再需要刷新：停轮询，避免无谓 IPC 往返。
      onEnded: function (info) {
        if (seq !== startSeq) return;
        stopPolling();
        // C3：eof 由 bar 自动删任务+文件，控制器同步销账（error/quit 等关闭路径
        // 经 deleteTaskAndFiles/onClose → close() 统一回收，见 close）。
        if (String((info && info.reason) || '') === 'eof') forgetBtih(startSpec.btih);
      },
      onError: function (msg) {
        if (seq !== startSeq) return;
        // 非致命：播放中控件失败只更新状态行，不打断画面（与汇联页错误条同口径）
        setStatus('提示：' + String(msg || '播放控制失败'));
      },
      // C3：边看边删下删除失败必须可见——bar 只回调一次，由本层统一轻提示。
      onCleanupFailed: function () { notifyCleanupFailure(); },
      // 「换源重试」：仅当本轮还有未尝试候选时展示（bar 侧按此决定按钮有无）。
      hasRetry: function () {
        var o = currentOpts || {};
        return !!pickNextCandidate((o.candidates) || [], tried, o.candidate);
      },
      onRetry: function () { retryFromBar(seq); },
      // C5.5：bar 判定可回落（停滞/起播失败）时的「转完整下载」也走**同一自动路径**
      // （autoFallbackToQbt：去重 + 失败回落手动面板），不再是一份仅手动的实现。
      onFallbackQbt: function () { autoFallbackToQbt(c, o, seq); },
      isStale: function () { return seq !== startSeq; }
    });
    setStatus('正在起播…');
    startPolling(startSpec.btih, seq);
  }

  /**
   * C5.5：交 qBt 的完整下载转换核心（自动分支与手动按钮共用，避免两份漂移）。
   * 只做「发起 addTorrent + 归一结果」，**不**弹 toast/面板、不关层——后续动作由调用方
   * 按场景注入（handlers.success/fail/unavailable/missingMagnet）。失败原因一律经
   * describeError 泛化，绝不外带原始 message（可能含 IP/端口/res.body）。
   * 注意：本函数只起 qBt 任务，**不**把该任务记入 addedBtihs，故边看边删/退出清理
   * 都不会误删 qBt 完整下载（qBt 任务本就不受边看边删约束）。
   */
  function convertToQbt(c, o, seq, handlers) {
    var h = handlers || {};
    var b = bridge();
    var magnet = c && c.magnet;
    if (!b || !b.download || typeof b.download.addTorrent !== 'function') {
      if (h.unavailable) h.unavailable();
      return Promise.resolve(false);
    }
    if (!magnet) {
      if (h.missingMagnet) h.missingMagnet();
      return Promise.resolve(false);
    }
    return Promise.resolve(b.download.addTorrent({ url: magnet })).then(function (res) {
      if (seq !== startSeq) return true; // 已作废旧代次：不提示、不再关层
      if (!res || !res.ok) {
        if (h.fail) h.fail((res && res.error) || 'BT_ADD_FAILED');
        return false;
      }
      if (h.success) h.success();
      return true;
    }).catch(function () {
      if (seq === startSeq && h.fail) h.fail('BT_ADD_FAILED');
      return false;
    });
  }

  /** 手动/面板「转完整下载」：共享核心 + 手动文案（失败仅提示，不重复弹面板）。 */
  function fallbackToQbt(c, o, seq) {
    if (seq !== startSeq) return;
    abortAutoSwitch(); // 用户动作优先：作废旧自动链，避免自动换源与手动决策交叉
    convertToQbt(c, o, seq, {
      success: function () { toast('已改用完整下载（qBt）'); api.close(); },
      fail: function (code) { toast('转完整下载失败：' + describeError(code)); },
      unavailable: function () { toast('下载桥不可用，无法转完整下载'); },
      missingMagnet: function () { toast('缺少可回传的磁力地址'); }
    });
  }

  /**
   * C5.5 自动转 qBt：命中封闭清单时调用，**不弹手动面板**。
   * - 同一候选每轮只自动一次（autoQbtTried），避免连点/迟到回调造成重复起任务；
   *   但**失败即清除标记**，保证同一轮内再次点击（如 bar 停滞钮）可重试并获反馈，
   *   不再静默失效；
   * - 失败统一回落原手动失败面板（换源重试 / 手动转完整下载 / 关闭，与未命中清单同口径），
   *   避免 bar 降级面板与层内失败面板各说各话。
   * @param {string} [hit] 命中的 reason/code（用于判断是否全局策略拒绝换源）
   */
  function autoFallbackToQbt(c, o, seq, hit) {
    if (seq !== startSeq) return;
    abortAutoSwitch(); // 进入手动/自动转下载分支即终止在途自动换源（自动分支调用时无在途链）
    var id = candidateId(c);
    if (id && autoQbtTried[id]) return; // 同一候选不重复自动转
    if (id) autoQbtTried[id] = true;
    var canRetry = !(hit === 'MODE_OFF' || hit === 'KERNEL_QBT');
    function settleFailure(text) {
      if (id) delete autoQbtTried[id]; // 失败即放开去重：同轮可再次点击重试
      fail('BT_ADD_FAILED', text, c, o, seq, canRetry);
    }
    setStatus('正在转完整下载…');
    convertToQbt(c, o, seq, {
      success: function () {
        toast('已改用完整下载（qBt）');
        api.close(); // 复用 close 语义：拆层/销 bar/回收已入队流式任务（未建成则幂等空转）
      },
      fail: function (code) { settleFailure('自动转完整下载失败：' + describeError(code)); },
      unavailable: function () { settleFailure('自动转完整下载失败（下载桥不可用），请手动重试'); },
      missingMagnet: function () { settleFailure('自动转完整下载失败（缺少磁力地址），请手动重试'); }
    });
  }

  /**
   * 统一失败出口：标记已尝试 → 面板给「换源重试 / 转完整下载 / 关闭」。
   * @param {string} code 固定错误码
   * @param {string} text 中文文案
   * @param {boolean} [allowRetry=true] false 用于「全局策略拒绝」（mode=off / 内核=qbt）：
   *   换任何种子都同样被拒，给重试按钮只会重复失败。
   */
  function fail(code, text, c, o, seq, allowRetry) {
    if (seq !== startSeq) return;
    var canRetry = allowRetry !== false;
    var id = candidateId(c);
    if (id) tried[id] = true;
    var next = canRetry ? pickNextCandidate((o && o.candidates) || [], tried, c) : null;
    var buttons = [];
    if (next) {
      buttons.push({
        label: '换源重试', primary: true,
        on: function () { runCandidate(next, o, seq); }
      });
    }
    var b = bridge();
    if (b && b.download && typeof b.download.addTorrent === 'function' && c && c.magnet) {
      buttons.push({ label: '转完整下载', on: function () { fallbackToQbt(c, o, seq); } });
    }
    buttons.push({ label: '关闭', on: function () { api.close(); } });
    setStatus('起播失败');
    showPanel(text || describeError(code), buttons);
    if (!next) toast(text || describeError(code));
  }

  /** 面板「换源重试」：取本轮下一条未尝试候选，仍用当前代次（旧在途回调继续有效）。 */
  function retryFromBar(seq) {
    if (seq !== startSeq) return;
    abortAutoSwitch(); // 手动换源与自动链互斥：用户已决策，作废退避中的自动调度
    var o = currentOpts || {};
    var next = pickNextCandidate((o.candidates) || [], tried, o.candidate);
    if (!next) { toast('没有可重试的其它片源'); api.close(); return; }
    runCandidate(next, o, seq);
  }

  /** 单个候选的执行链：route → addMagnet → getUrl(fromlast) → 起播。 */
  function runCandidate(c, o, seq) {
    if (!c || !c.magnet) { fail('BT_ADD_FAILED', '该候选缺少可播种链接', c, o, seq); return; }
    var id = candidateId(c);
    liveCandidate = c; // H3-D：停滞触发时按此「当前在跑候选」规划换源
    // 本轮已有失败候选 → 这是换源重试：旧任务已被取代，先删（换源即删）。
    var isRetry = Object.keys(tried).length > 0;
    if (id) tried[id] = true;
    if (isRetry) reclaimBtihs(function (k, s) { return s === seq; });
    // 换源重试/重新起播时先收旧失败面板，避免「上一种子的失败原因」残留在新播放画面上。
    clearPanel();
    var b = bridge();
    if (!b || !b.stream) { fail('STREAM_UNAVAILABLE', describeError('STREAM_UNAVAILABLE'), c, o, seq); return; }

    setStatus('正在判定播放通道…');
    Promise.resolve(b.stream.route(c.magnet)).then(function (rr) {
      if (seq !== startSeq) return;
      var decision = rr && rr.ok && rr.data && rr.data.decision;
      if (decision !== 'kernel') {
        var reason = rr && rr.ok && rr.data && rr.data.reason;
        var code = decision === 'qbt' ? 'BT_ROUTE_DISABLED' : 'BT_ROUTE_FAILED';
        // C5.5：命中「应走 qBt」封闭清单（reason 四值）→ 自动转完整下载，不弹手动面板。
        if (shouldAutoFallbackToQbt(reason)) { autoFallbackToQbt(c, o, seq, reason); return; }
        // mode=off / 内核=qbt 是全局策略：换源也一样被拒，不展示「换源重试」。
        var globalReason = (reason === 'MODE_OFF' || reason === 'KERNEL_QBT');
        fail(code, describeRouteReason(reason), c, o, seq, !globalReason);
        return;
      }
      setStatus('正在加入 TorrServer…');
      Promise.resolve(b.stream.addMagnet(String(c.magnet), {})).then(function (ar) {
        if (seq !== startSeq) {
          // 迟到响应：任务属于已作废代次（连点/关闭后），内核侧可能已入队，补删防残留。
          var lateBtih = ar && ar.ok && ar.data && ar.data.btih ? String(ar.data.btih) : '';
          if (lateBtih) removeActiveTask(lateBtih);
          return;
        }
        if (!ar || !ar.ok) {
          // C5.5/H3-D：addMagnet 返回码命中 FALLBACK_ERRORS → 先试自动换源（子集码），
          // 不可换源时仍按原路径自动转 qBt。
          var addCode = (ar && ar.error) || 'BT_ADD_FAILED';
          if (shouldAutoFallbackToQbt(addCode)) { handleFallbackCode(addCode, describeError(addCode), c, o, seq); return; }
          fail(addCode, describeError(addCode), c, o, seq);
          return;
        }
        var d = ar.data || {};
        var btih = d.btih || c.infoHash;
        if (!btih) { fail('BT_ADD_NO_HASH', describeError('BT_ADD_NO_HASH'), c, o, seq); return; }
        // C3：拿到种子标识即记账（含代次），后续关闭/换源/迟到响应可精确清理。
        rememberBtih(btih, seq, candidateFinger(c));
        var idx = Number.isInteger(d.fileIndex) && d.fileIndex >= 0 ? d.fileIndex : 0;
        // H3-C：起播前有界预热（开关默认关）。只预取首尾分片、单片 ≤1MiB；
        // 刻意不 await、不与取流地址串行——空闲带宽利用，失败/取消不影响起播。
        var pSize = 0;
        if (Array.isArray(d.files) && d.files[idx]) pSize = Number(d.files[idx].size) || 0;
        if (!pSize) pSize = Number(c && c.sizeBytes) || 0;
        if (readPreloadToggle() && b.stream.prefetch && pSize > 0) {
          kickBoundedPrefetch(btih, idx, pSize, seq);
        }
        // 续播口径：命中既有任务（cached）时带 fromlast，由引擎从上次读取位置继续。
        var fromlast = d.cached === true;
        setStatus('正在获取流地址…');
        Promise.resolve(b.stream.getUrl(btih, idx, { fromlast: fromlast })).then(function (ur) {
          if (seq !== startSeq) return;
          if (!ur || !ur.ok) {
            // C5.5/H3-D：getUrl 返回码命中 FALLBACK_ERRORS → 先试自动换源（子集码），
            // 不可换源时仍按原路径自动转 qBt。
            var urlCode = (ur && ur.error) || 'BT_URL_FAILED';
            if (shouldAutoFallbackToQbt(urlCode)) { handleFallbackCode(urlCode, describeError(urlCode), c, o, seq); return; }
            fail(urlCode, describeError(urlCode), c, o, seq);
            return;
          }
          var url = ur.data && ur.data.url;
          if (!url) { fail('BT_URL_FAILED', describeError('BT_URL_FAILED'), c, o, seq); return; }
          mountPlayer({
            btih: btih, index: idx, taskId: ur.data.taskId || d.taskId,
            url: url, row: d, files: Array.isArray(d.files) ? d.files : [], fromlast: fromlast
          }, c, o, seq);
        }).catch(function () {
          if (seq === startSeq) fail('BT_URL_FAILED', describeError('BT_URL_FAILED'), c, o, seq);
        });
      }).catch(function () {
        if (seq === startSeq) fail('BT_ADD_FAILED', describeError('BT_ADD_FAILED'), c, o, seq);
      });
    }).catch(function () {
      if (seq === startSeq) fail('BT_ROUTE_FAILED', describeError('BT_ROUTE_FAILED'), c, o, seq);
    });
  }

  /**
   * H3-C 有界预热执行体：按分片计划顺序发起 ≤1MiB 预取。
   * fire-and-forget；seq 代次守卫（换源/关闭立即停）；任一分片失败即放弃剩余，
   * 不重试、不并发——带宽始终优先让给正常播放。
   */
  function kickBoundedPrefetch(btih, idx, fileSize, seq) {
    var b = bridge();
    if (!b || !b.stream || typeof b.stream.prefetch !== 'function') return;
    var chunks;
    // A：限额来自 localStorage（stellaflix-sfv-preload-limits-v1），缺省/非法回默认。
    // 评审 P1-1：此前此处未传 limits，导致 QA 写入的压缩限额完全不生效、生产默认
    // 24MiB 头段被整段请求；接线后由 readPreloadLimits 决定实际分片预算。
    try { chunks = buildPrefetchChunks(fileSize, readPreloadLimits()); } catch (_) { return; }
    if (!chunks.length) return;
    var i = 0;
    function next() {
      if (seq !== startSeq) return;
      if (i >= chunks.length) return;
      var ch = chunks[i++];
      Promise.resolve(b.stream.prefetch(btih, idx, { start: ch.start, maxBytes: ch.maxBytes })).then(function (r) {
        if (!r || !r.ok) return;
        next();
      }).catch(function () { /* 单片异常即停止后续，避免无谓下行 */ });
    }
    next();
  }

  /* ==================================================================
   * 对外 API
   * ================================================================== */

  /* ==================================================================
   * 记账与回收（C3：集合口径，杜绝单值 activeBtih 的同轮泄漏）
   * ================================================================== */

  function rememberBtih(btih, seq, finger) {
    var k = String(btih || '');
    if (!k) return;
    addedBtihs[k] = seq;
    activeBtih = k;
    activeFinger = finger || '';
  }

  function forgetBtih(btih) {
    var k = String(btih || '');
    if (!k) return;
    delete addedBtihs[k];
    if (activeBtih === k) { activeBtih = ''; activeFinger = ''; }
  }

  /** 回收满足 predicate(btih, 入队代次) 的已入队条目，逐个删任务+文件（幂等）。 */
  function reclaimBtihs(predicate) {
    var keys = Object.keys(addedBtihs);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (!Object.prototype.hasOwnProperty.call(addedBtihs, k)) continue;
      if (!predicate(k, addedBtihs[k])) continue;
      // G1 评审 P3：删除是异步的，先销账会让「删除失败」永久丢账——UI 已收起、
      // 任务残留且只提示一次。改为收到成功回执才销账；失败保留记账，
      // 下次 close/start 会再次尝试回收（重试入口），不再静默漏任务。
      var rmKey = k + '\n' + addedBtihs[k];
      if (Object.prototype.hasOwnProperty.call(removingBtihs, rmKey)) continue; // 在途不重发
      removingBtihs[rmKey] = true;
      removeActiveTask(k).then(function (ok) {
        delete removingBtihs[rmKey];
        if (!ok) return;
        if (Object.prototype.hasOwnProperty.call(addedBtihs, k)) delete addedBtihs[k];
        if (activeBtih === k) { activeBtih = ''; activeFinger = ''; }
      });
    }
  }

  /** 删除失败诊断：只记固定错误码 + btih，绝不带 URL/凭据。 */
  function logCleanupFailure(btih, stage) {
    try {
      if (global.console && typeof global.console.warn === 'function') {
        global.console.warn('[torrent-playback] STREAM_CLEANUP_FAILED stage=' + (stage || 'remove') + ' btih=' + btih);
      }
    } catch (e) {}
  }

  /** 每轮一次轻提示（状态行优先，无层时 toast），不打断画面。 */
  function notifyCleanupFailure() {
    if (cleanupFailNotified) return;
    cleanupFailNotified = true;
    setStatus('提示：任务删除失败，请稍后重试');
    toast('任务删除失败，请稍后重试');
  }

  /**
   * C3 边看边删：删除指定 btih 对应的任务与本地文件（deleteFiles=true）。
   * 只打 TorrServer stream.delete（client.remove + 清索引/在用锁），对缺失任务幂等；
   * qBt 下载通道（download.*）不受影响。失败留固定码日志并给用户一次轻提示。
   */
  function removeActiveTask(btih) {
    var b = bridge();
    var k = String(btih || '');
    if (!k || !b || !b.stream || typeof b.stream.remove !== 'function') return Promise.resolve(false);
    // G1 评审 P3：返回删除回执（true=已删/任务不存在亦视为成功由调用方区分），
    // 供 reclaimBtihs 决定「成功才销账，失败保留记账」；绝不静默吞掉失败。
    return Promise.resolve(b.stream.remove(k, true)).then(function (res) {
      if (res && res.ok) return true;
      logCleanupFailure(k);
      notifyCleanupFailure();
      return false;
    }).catch(function () {
      logCleanupFailure(k);
      notifyCleanupFailure();
      return false;
    });
  }

  /** 清场（不动作废代次）：拆播放层/停轮询/销 bar；记账由 reclaimBtihs 统一处理。 */
  function reset() {
    stopPolling();
    if (barApi && typeof barApi.destroy === 'function') {
      try { barApi.destroy(); } catch (e) {}
    }
    barApi = null;
    removeLayer();
    tried = {};
    autoQbtTried = Object.create(null); // C5.5：新一轮起播重新允许自动转（每轮独立）
    // H3-D：新一轮起播重置自动换源计数并作废在途调度。
    autoAttempt = 0;
    cancelAutoSwitchTimer();
    autoGen += 1;
    liveCandidate = null;
    activeBtih = '';
    activeFinger = '';
    hiddenDetached = false; // 新一轮起播重新具备隐藏拆画面能力
  }

  var api = {
    /**
     * 起播一条 Torznab 候选。
     * @param {Object} opts
     *   candidate  {Object}  当前候选（magnet/infoHash/title/sizeBytes…）
     *   candidates {Array}   本轮候选池（换源重试按序选取；缺省=[candidate]）
     *   view       {Object}  详情页视图（仅取标题，可选）
     *   host       {Element} 播放层挂载点（缺省 document.body）
     *   onExit     {Function} 播放层关闭回调（一次）
     */
    start: function (opts) {
      var o = opts || {};
      if (!o.candidate) { toast('缺少种子候选'); return false; }
      ensureVisibilityGuard(); // 文档就绪时补注册（初始化过早的兜底）
      // C3 同身份守卫：当前仍在播放的同一 infoHash/magnet 不删不重下（重复选回当前源）。
      if (activeBtih && activeFinger === candidateFinger(o.candidate) && layer) {
        return true;
      }
      startSeq += 1;                     // 新代次：旧在途回调整段丢弃
      cleanupFailNotified = false;
      reset();                           // 幂等拆旧层/销 bar（记账下一步统一回收）
      reclaimBtihs(function () { return true; }); // 换源/重开即删：回收全部旧任务
      tried = {};
      exitNotified = false;
      currentOpts = o;
      buildLayer(o);                     // 无 DOM 时返回 null，状态机继续跑（UI 空转）
      runCandidate(o.candidate, o, startSeq);
      return true;
    },
    close: function () {
      startSeq += 1;                     // 作废旧在途回调
      reset();                           // 先销毁 overlay/画面，再删文件（Windows 占用）
      notifyExit(currentOpts);
      reclaimBtihs(function () { return true; }); // 关闭即删：回收本轮全部已入队任务
      // G1：close 是「已受理」语义，必须回 true；否则 globalPlayer.close() 把
      // undefined 当 falsy，调用方/实测脚本会误判 NOOP（G0 run7 复现口径）。
      return true;
    },
    currentBtih: function () { return activeBtih; },
    isOpen: function () { return !!layer; },
    _test: {
      candidateId: candidateId,
      stateText: stateText,
      statusText: statusText,
      describeError: describeError,
      describeRouteReason: describeRouteReason,
      pickNextCandidate: pickNextCandidate,
      candidateFinger: candidateFinger,
      // H3-C：有界预取计划（渲染层镜像，数值须与 desktop/stream-kernel/preload-plan.js 一致）
      PRELOAD_TOGGLE_KEY: PRELOAD_TOGGLE_KEY,
      PRELOAD_LIMITS_KEY: PRELOAD_LIMITS_KEY,
      PREFETCH_CHUNK_BYTES: PREFETCH_CHUNK_BYTES,
      PRELOAD_MAX_TOTAL_BYTES: PRELOAD_MAX_TOTAL_BYTES,
      PRELOAD_DEFAULT_LIMITS: PRELOAD_DEFAULT_LIMITS,
      clampPreloadLimits: clampPreloadLimits,
      planPreloadBytes: planPreloadBytes,
      readPreloadToggle: readPreloadToggle,
      readPreloadLimits: readPreloadLimits,
      buildPrefetchChunks: buildPrefetchChunks,
      // C5.5：封闭清单与判定（供一致性用例与状态机断言）
      QBT_ROUTE_REASONS: QBT_ROUTE_REASONS,
      FALLBACK_ERROR_CODES: FALLBACK_ERROR_CODES,
      isQbtRouteReason: isQbtRouteReason,
      isFallbackErrorCode: isFallbackErrorCode,
      shouldAutoFallbackToQbt: shouldAutoFallbackToQbt,
      // H3-D：自动换源自愈（触发子集 / 限额归一 / 退避 / 停滞纯函数 / 运行时快照）
      AUTO_SWITCH_TOGGLE_KEY: AUTO_SWITCH_TOGGLE_KEY,
      AUTO_SWITCH_LIMITS_KEY: AUTO_SWITCH_LIMITS_KEY,
      AUTO_SWITCH_DEFAULT_LIMITS: AUTO_SWITCH_DEFAULT_LIMITS,
      AUTO_SWITCH_ERROR_CODES: AUTO_SWITCH_ERROR_CODES,
      isAutoSwitchErrorCode: isAutoSwitchErrorCode,
      clampAutoSwitchLimits: clampAutoSwitchLimits,
      readAutoSwitchToggle: readAutoSwitchToggle,
      readAutoSwitchLimits: readAutoSwitchLimits,
      autoSwitchBackoffMs: autoSwitchBackoffMs,
      evaluateStallTick: evaluateStallTick,
      STALL_SEEK_JUMP_SEC: STALL_SEEK_JUMP_SEC,
      STALL_SEEK_SUPPRESS_MS: STALL_SEEK_SUPPRESS_MS,
      _getAutoAttempt: function () { return autoAttempt; },
      _getAutoGen: function () { return autoGen; },
      _getLiveCandidate: function () { return liveCandidate ? liveCandidate.infoHash : null; },
      _getLayer: function () { return layer; },
      _getTried: function () { return tried; },
      _getAutoQbtTried: function () { return Object.keys(autoQbtTried); },
      _getBar: function () { return barApi; },
      _getActiveBtih: function () { return activeBtih; },
      _getAddedBtihs: function () { return Object.keys(addedBtihs); },
      _isHiddenDetached: function () { return hiddenDetached; },
      _detachForHidden: detachForHidden
    }
  };

  // close 内引用 api（点击关闭按钮时 api 已定义；此处仅挂接）
  SFV.torrentPlayback = api;
  ensureVisibilityGuard(); // 常态在文档就绪时即注册隐藏红线
})(typeof window !== 'undefined' ? window : this);
