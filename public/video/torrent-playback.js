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
 * 一律走 textContent，禁止 innerHTML。错误码只展示固定英文串归一后的中文文案。
 *
 * 依赖：window.stellaflixVideo.{stream,download}（desktop/preload-video.js 白名单）、
 *       SFV.huilianQueue（回落错误判定）、SFV.huilianPlayerBar（播控条）。
 * 单文件 ≤ 500 行；vm 沙盒可加载（无 document 时仅跑状态机，UI 方法安全空转）。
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
  var exitNotified = false;
  var currentOpts = null; // 当前轮 onExit 等回调（close 时通知一次）
  // C3 边看边删：本轮已加入内核的种子标识。addMagnet 成功即记录（即便后续取流失败，
  // 关闭/起新代次也会清掉），起播/关闭/换源只对这一个 btih 做 remove(deleteFiles=true)，
  // 绝不批量删；qBt 完整下载任务不在此列。
  var activeBtih = '';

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
   * 固定错误码 → 中文文案。桥层错误已是固定英文串（不含 URL/凭据），此处只做展示归一。
   * 未收录的码原样带出，便于用户报障，绝不拼接原始 message（可能含内部信息）。
   */
  function describeError(code) {
    var map = {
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
    return map[k] || ('种子任务失败（' + (k || 'UNKNOWN') + '）');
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

  function startPolling(btih, seq) {
    stopPolling();
    var tick = function () {
      if (seq !== startSeq) return;             // 已被新起播/关闭取代
      var b = bridge();
      if (!b || !b.stream || typeof b.stream.list !== 'function') return;
      Promise.resolve(b.stream.list()).then(function (res) {
        if (seq !== startSeq) return;
        if (!res || !res.ok || !Array.isArray(res.data)) return;
        for (var i = 0; i < res.data.length; i++) {
          var r = res.data[i];
          if (r && r.btih === btih) { setStatus(statusText(r)); return; }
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
    barApi = SFV.huilianPlayerBar.create({
      bridge: bridge(),
      container: layer.stage,
      file: file,
      hash: startSpec.btih,
      onClose: function () { api.close(); },
      // 自然播完（eof）后状态行不再需要刷新：停轮询，避免无谓 IPC 往返。
      onEnded: function () { if (seq === startSeq) stopPolling(); },
      onError: function (msg) {
        if (seq !== startSeq) return;
        // 非致命：播放中控件失败只更新状态行，不打断画面（与汇联页错误条同口径）
        setStatus('提示：' + String(msg || '播放控制失败'));
      },
      onFallbackQbt: function () { fallbackToQbt(c, o, seq); },
      isStale: function () { return seq !== startSeq; }
    });
    setStatus('正在起播…');
    startPolling(startSpec.btih, seq);
  }

  /** 手动/面板「转完整下载」：交 qBt 后关闭本层（任务保留语义与汇联页一致）。 */
  function fallbackToQbt(c, o, seq) {
    var b = bridge();
    if (!b || !b.download || typeof b.download.addTorrent !== 'function') {
      toast('下载桥不可用，无法转完整下载');
      return;
    }
    var magnet = c && c.magnet;
    if (!magnet) { toast('缺少可回传的磁力地址'); return; }
    Promise.resolve(b.download.addTorrent({ url: magnet })).then(function (res) {
      if (seq !== startSeq) return;
      if (!res || !res.ok) { toast('转完整下载失败：' + describeError((res && res.error) || 'BT_ADD_FAILED')); return; }
      toast('已改用完整下载（qBt）');
      api.close();
    }).catch(function () { if (seq === startSeq) toast('转完整下载失败'); });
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

  /** 单个候选的执行链：route → addMagnet → getUrl(fromlast) → 起播。 */
  function runCandidate(c, o, seq) {
    if (!c || !c.magnet) { fail('BT_ADD_FAILED', '该候选缺少可播种链接', c, o, seq); return; }
    var id = candidateId(c);
    if (id) tried[id] = true;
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
        // mode=off / 内核=qbt 是全局策略：换源也一样被拒，不展示「换源重试」。
        var globalReason = (reason === 'MODE_OFF' || reason === 'KERNEL_QBT');
        fail(code, describeRouteReason(reason), c, o, seq, !globalReason);
        return;
      }
      setStatus('正在加入 TorrServer…');
      Promise.resolve(b.stream.addMagnet(String(c.magnet), {})).then(function (ar) {
        if (seq !== startSeq) return;
        if (!ar || !ar.ok) {
          fail((ar && ar.error) || 'BT_ADD_FAILED', describeError((ar && ar.error) || 'BT_ADD_FAILED'), c, o, seq);
          return;
        }
        var d = ar.data || {};
        var btih = d.btih || c.infoHash;
        if (!btih) { fail('BT_ADD_NO_HASH', describeError('BT_ADD_NO_HASH'), c, o, seq); return; }
        // C3：拿到种子标识即记账，后续关闭/换源可精确清理（即便取流失败也不残留）。
        activeBtih = String(btih);
        var idx = Number.isInteger(d.fileIndex) && d.fileIndex >= 0 ? d.fileIndex : 0;
        // 续播口径：命中既有任务（cached）时带 fromlast，由引擎从上次读取位置继续。
        var fromlast = d.cached === true;
        setStatus('正在获取流地址…');
        Promise.resolve(b.stream.getUrl(btih, idx, { fromlast: fromlast })).then(function (ur) {
          if (seq !== startSeq) return;
          if (!ur || !ur.ok) {
            fail((ur && ur.error) || 'BT_URL_FAILED', describeError((ur && ur.error) || 'BT_URL_FAILED'), c, o, seq);
            return;
          }
          var url = ur.data && ur.data.url;
          if (!url) { fail('BT_URL_FAILED', describeError('BT_URL_FAILED'), c, o, seq); return; }
          mountPlayer({
            btih: btih, index: idx, taskId: ur.data.taskId || d.taskId,
            url: url, row: d, fromlast: fromlast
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

  /* ==================================================================
   * 对外 API
   * ================================================================== */

  /**
   * C3 边看边删：删除本轮 btih 对应的任务与本地文件（deleteFiles=true）。
   * 只打 TorrServer stream.delete（client.remove + 清索引/在用锁），对缺失任务幂等；
   * qBt 下载通道（download.*）不受影响。失败静默（复用固定码由调用方提示，退出路径不弹窗）。
   */
  function removeActiveTask(btih) {
    var b = bridge();
    if (!btih || !b || !b.stream || typeof b.stream.remove !== 'function') return;
    Promise.resolve(b.stream.remove(btih, true)).catch(function () {});
  }

  /** 清场（不动作废代次）：拆播放层/停轮询/销 bar，保留 startSeq 语义给调用方决定。 */
  function reset() {
    stopPolling();
    if (barApi && typeof barApi.destroy === 'function') {
      try { barApi.destroy(); } catch (e) {}
    }
    barApi = null;
    removeLayer();
    tried = {};
    activeBtih = '';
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
      var prevBtih = activeBtih;         // C3：记录上一轮 btih，起新代次前清理
      reset();                           // 幂等清理旧层（并清 activeBtih）
      if (prevBtih) removeActiveTask(prevBtih); // 换源即删：绝不让旧任务残留
      var seq = ++startSeq;              // 新代次：旧在途回调整段丢弃
      tried = {};
      exitNotified = false;
      currentOpts = o;
      buildLayer(o);                     // 无 DOM 时返回 null，状态机继续跑（UI 空转）
      runCandidate(o.candidate, o, seq);
      return true;
    },
    close: function () {
      var btih = activeBtih;             // C3：关闭即删——先记账再清场
      startSeq += 1;                     // 作废旧在途回调
      reset();
      notifyExit(currentOpts);
      if (btih) removeActiveTask(btih);  // 边看边删：删任务+文件（幂等，重复调安全）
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
      _getLayer: function () { return layer; },
      _getTried: function () { return tried; },
      _getBar: function () { return barApi; },
      _getActiveBtih: function () { return activeBtih; }
    }
  };

  // close 内引用 api（点击关闭按钮时 api 已定义；此处仅挂接）
  SFV.torrentPlayback = api;

  // ---- C3：按需注入全局播放层 ---------------------------------------------
  // global-player.js 是本模块的薄入口（委托回 torrentPlayback），必须在本模块
  // 装配完成后才存在，否则它启动时取不到 SFV.torrentPlayback。这里注入一次即可：
  // ① 不改并发 WIP 中的 index.html SFV_SCRIPTS；② 调用方（编排器/detail-source/
  //    online-nav）都在用户交互时才读 SFV.globalPlayer，彼时脚本早已加载。
  // 脚本缺失/未就绪时各调用方按「未加载」降级，不影响既有链路。
  (function ensureGlobalPlayerScript() {
    var d = doc();
    if (!d || !d.createElement || SFV.globalPlayer) return;
    if (d.getElementById && d.getElementById('sfv-global-player-script')) return;
    var s = d.createElement('script');
    s.id = 'sfv-global-player-script';
    s.src = 'video/global-player.js';
    s.async = true;
    var host = (d.head || d.documentElement || d.body);
    if (host && host.appendChild) host.appendChild(s);
  })();
})(typeof window !== 'undefined' ? window : this);
