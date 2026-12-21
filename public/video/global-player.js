/*
 * Stellaflix 影视模块 — 全局播放层 (global-player.js)
 * ----------------------------------------------------------------------------
 * 八期 C3：把 mpv/BT 播控从「汇联」页上下文解耦为全局浮层。
 *
 * 设计要点：
 *   - 挂载点默认 document.body：绝不能挂 router host——router.go/leave 会清空
 *     host.innerHTML（router.js:50-57），挂上去切页即被静默清空且不触发删除。
 *   - 本层不持有媒体状态，全部委托既有 SFV.torrentPlayback（入队/起播/轮询/
 *     失败换源/播控条生命周期），只补两件事：① 跨页存活的稳定入口；
 *     ② SPECIAL_PROTO 磁力链「合成最小候选并直连起播」。
 *   - 边看边删语义（eof/关闭/换源/退出）落在 torrentPlayback 与 player-bar，
 *     本层 close() 只是转发，保证幂等（重复调安全）；返回语义与委托层对齐：
 *     委托层存在即「已受理」（含空转）回 true，委托层缺席回 false。
 *
 * 加载方式：由 index.html SFV_SCRIPTS 静态注册（排在 torrent-playback.js 之后），
 * 不再运行时注入。脚本未就绪时各调用方（编排器/detail-source/online-nav）按
 * 「未加载」降级，不抛错；待脚本加载完成后同一入口自动恢复可用。
 *
 * 单文件 ≤ 200 行；无网络、无 DOM 依赖（mount/start 安全空转）。
 */
(function (global) {
  'use strict';
  var SFV = (global.StellaflixVideo = global.StellaflixVideo || {});
  if (SFV.globalPlayer) return; // 幂等守卫

  var mountedHost = null; // mount() 记录的挂载点；缺省 null → 委托层回退 document.body

  function doc() { return global.document || null; }

  /** 取既有闭环控制器；未就绪（未加载/裁剪环境）返回 null，调用方据此降级。 */
  function api() {
    return SFV.torrentPlayback || null;
  }

  /**
   * 记录挂载点（幂等）。缺省 document.body。
   * 说明：真正的播放层 DOM 由 torrentPlayback.buildLayer 创建，host 缺省即 body；
   * 此处保存 host 仅供 start()/startMagnet() 透传，避免调用方误传 router host。
   */
  function mount(host) {
    var h = host || (doc() && doc().body) || null;
    if (!h) return null;
    mountedHost = h;
    return h;
  }

  /** 把 host 归一成「显式传入 > mount 记录 > undefined（委托层回退 body）」。 */
  function resolveHost(explicit) {
    if (explicit) return explicit;
    return mountedHost || undefined;
  }

  /**
   * 起播一条 Torznab 候选（等价 SFV.torrentPlayback.start）。
   * @returns {boolean} 委托层是否受理
   */
  function start(opts) {
    var a = api();
    if (!a || typeof a.start !== 'function') return false;
    var o = opts || {};
    // 浅拷贝，绝不改动调用方对象；host 未显式给出时用 mount 记录。
    var passthrough = {};
    for (var k in o) { if (Object.prototype.hasOwnProperty.call(o, k)) passthrough[k] = o[k]; }
    passthrough.host = resolveHost(o.host);
    return a.start(passthrough);
  }

  /**
   * magnet: 直连起播：合成最小候选后走既有闭环。
   * 等价「用户已在多源面板选中该磁力链接」，不再经任何页面 handoff；
   * ftp/thunder/ws 不在此列（编排器按「不支持」处理，绝不喂给 BT 内核）。
   * @param {string} magnet 磁力地址
   * @param {Object} [opts] { name?, title?, view?, infoHash?, sizeBytes?, onExit? }
   * @returns {boolean} 委托层是否受理
   */
  function startMagnet(magnet, opts) {
    var a = api();
    if (!a || typeof a.start !== 'function') return false;
    if (typeof magnet !== 'string' || !magnet) return false;
    var o = opts || {};
    var candidate = {
      magnet: magnet,
      infoHash: o.infoHash || '',
      title: o.name || o.title || '',
      sizeBytes: o.sizeBytes || 0
    };
    return a.start({
      candidate: candidate,
      candidates: Array.isArray(o.candidates) && o.candidates.length ? o.candidates : [candidate],
      view: o.view || null,
      host: resolveHost(o.host),
      onExit: typeof o.onExit === 'function' ? o.onExit : undefined
    });
  }

  /**
   * 关闭全局播放层（含边看边删：委托层对本轮 btih remove(deleteFiles=true)）。
   * 返回语义与 torrentPlayback.close() 对齐：委托层存在即「已受理」回 true——
   * 即便当前无运行时/无任务（空转）也属已受理；仅委托层未加载时回 false。
   * 幂等：重复调安全。
   */
  function close() {
    var a = api();
    if (!a || typeof a.close !== 'function') return false;
    return a.close();
  }

  /** 本轮正在播放的种子 btih（边看边删/诊断用）；无则空串。 */
  function currentBtih() {
    var a = api();
    if (!a || typeof a.currentBtih !== 'function') return '';
    return a.currentBtih();
  }

  SFV.globalPlayer = {
    mount: mount,
    start: start,
    startMagnet: startMagnet,
    close: close,
    currentBtih: currentBtih
  };
})(typeof window !== 'undefined' ? window : this);
