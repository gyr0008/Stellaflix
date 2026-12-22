/*
 * Stellaflix 影视模块 — 汇联 mpv 播控条（Task7）
 * 用法：SFV.huilianPlayerBar.create({bridge, container, file, hash, onClose, onError, isStale})
 *   container = 页面 .huilian-stage 视频容器：其 getBoundingClientRect（视口 CSS px）即 overlay 跟随矩形，
 *               主进程（Task5/D1）再加主窗口客户区偏移并按 zoom 换算，故此处不加 scrollX/scrollY；
 *   控件条 .huilian-bar 追加到 container.parentNode（原生 overlay 恒置顶，HTML 控件不可叠在其上）。
 * 生命周期红线（T158）：destroy() 必调 player.destroyOverlay；任务删除一律由
 *   「边看边删」语义驱动（关闭/eof/换源 → stream.remove(btih,true) 或
 *   download.delete(hash,true)），本条不再提供「仅关闭保留任务」控件。
 * 桥方法实名（desktop/preload-video.js，brief 简写以实名为准）：
 *   player.createOverlay(opts) / destroyOverlay(playerId) / setBounds(playerId, rect) /
 *   command(id, cmdArr) / getProperty(id, name) / setProperty(id, name, value) / seek(id, sec) /
 *   stopAndClean(id) / onEvent(id, event, cb) → 返回退订函数；download.delete(hash, deleteFiles)。
 *   真实桥无 player.pause/resume/stop，且 mpv JSON IPC 无 'set' 命令：暂停走 setProperty(id,'pause',bool)
 *   （主进程转 ['set_property','pause',v]）。
 */
(function (global) {
  'use strict';
  var SFV = (global.StellaflixVideo = global.StellaflixVideo || {});
  var SYNC_INTERVAL_MS = 500;   // 周期兜底同步（brief 允许）
  var MIN_SEND_MS = 100;        // 节流下限：两次 setBounds 至少间隔 100ms
  // 进度兜底轮询保持窗：真机 desktop/mpv-controller 从不 observe_property，time-pos/duration 的
  // property-change 永不送达渲染层（_eventBroadcast 只转发 mpv 免订阅事件），故 getProperty 轮询为常驻
  // 兜底（500ms tick；duration 取到即停）。若日后接入订阅，事件经本保持窗接管优先级、轮询让位，两源不打架。
  var POLL_EVENT_HOLD_MS = 3000;
  // 容器未布局（0x0，例如 CSS 尚未就位）时的兜底创建尺寸 = 桌面端 createOverlay 默认值
  var DEFAULT_RECT = { x: 0, y: 0, width: 800, height: 450 };

  function isNum(v) { return typeof v === 'number' && Number.isFinite(v); }

  // I2：'player not found' 语义 = 进程已退出即「已停止」，删除流程照常（真实停止失败仍须中止不删文件）。
  function isPlayerGoneError(msg) { return String(msg || '').indexOf('player not found') >= 0; }

  /*
   * C3：回落错误判定内联（不再依赖任何页面队列模块）。
   * 本表与 desktop/stream-kernel/route.js 的 FALLBACK_ERRORS 逐项一致；
   * 两处同口径，改动需同步。
   */
  var STREAM_FALLBACK_ERRORS = [
    'STREAM_METADATA_TIMEOUT',
    'STREAM_STALLED',
    'STREAM_NOT_AVAILABLE',
    'STREAM_UNSUPPORTED_V2',
    'STREAM_NOT_FRIENDLY',
    'STREAM_DISABLED',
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
  ];
  function isStreamFallbackError(code) {
    return STREAM_FALLBACK_ERRORS.indexOf(code) >= 0;
  }

  /*
   * G3 裁决A：多文件「选集」入口（最小实现）。
   * 仅当流式任务含 ≥2 个视频文件时渲染；文件名/大小为远端不可信文本，一律 textContent。
   * 点击换文件走既有 stream.getUrl(btih, index, {fromlast:false})，只重建 overlay/控件条——
   * **同 torrent 换文件不触发任何删除**；删除语义仍只由关闭/eof/离开该 torrent 驱动。
   */
  var EPISODE_VIDEO_EXTS = ['mp4', 'mkv', 'avi', 'mov', 'wmv', 'flv', 'webm', 'ts', 'm2ts', 'mpg', 'mpeg', 'm4v'];
  function episodeExt(name) {
    var s = String(name || '').toLowerCase();
    var i = s.lastIndexOf('.');
    return i >= 0 ? s.slice(i + 1) : '';
  }
  function isEpisodeVideo(f) {
    return EPISODE_VIDEO_EXTS.indexOf(episodeExt(f && f.name)) >= 0;
  }
  function formatSize(bytes) {
    var n = Number(bytes);
    if (!isNum(n) || n <= 0) return '0 B';
    if (n < 1024) return String(n) + ' B';
    if (n < 1048576) return (Math.round(n / 1024 * 10) / 10) + ' KB';
    if (n < 1073741824) return (Math.round(n / 1048576 * 10) / 10) + ' MB';
    return (Math.round(n / 1073741824 * 100) / 100) + ' GB';
  }

  function el(tag, id, cls) {
    var n = global.document.createElement(tag);
    if (id) n.setAttribute('id', id);
    if (cls) n.setAttribute('class', cls);
    return n;
  }

  function create(options) {
    var opts = options || {};
    var bridge = opts.bridge;
    var container = opts.container;
    var file = opts.file || {};
    // G3 裁决A：多文件选集数据（store 文件快照 [{index,name,size}]，顺序即 getUrl 的数组位置）
    var files = Array.isArray(opts.files) ? opts.files : [];
    var episodes = [];
    for (var ei = 0; ei < files.length; ei++) {
      var ef = files[ei] || {};
      if (!isEpisodeVideo(ef)) continue;
      episodes.push({ pos: ei, name: String(ef.name || ('文件 ' + (ei + 1))), size: ef.size });
    }
    var showEpisodes = episodes.length >= 2;
    var currentIndex = Number.isInteger(file.stream_index) ? file.stream_index : 0;
    var hash = opts.hash || '';
    var onClose = typeof opts.onClose === 'function' ? opts.onClose : function () {};
    var onError = typeof opts.onError === 'function' ? opts.onError : function () {};
    // B5：自然播完回调（可选）——供播放层停掉任务状态轮询；非致命，异常吞掉。
    var onEnded = typeof opts.onEnded === 'function' ? opts.onEnded : function () {};
    // B3：流式失败/停滞时的「转完整下载」动作（由全局播放层 torrent-playback 注入，
    // 复用当前候选磁力走 qBt；原汇联页载体已随 C4 删除）
    var onFallbackQbt = typeof opts.onFallbackQbt === 'function' ? opts.onFallbackQbt : function () {};
    var isStale = typeof opts.isStale === 'function' ? opts.isStale : function () { return false; };
    // C3：结束面板的「换源重试」回调（可选，缺省回退为关闭）；删除失败轻提示回调（可选）。
    var onRetry = typeof opts.onRetry === 'function' ? opts.onRetry : null;
    var hasRetry = typeof opts.hasRetry === 'function' ? opts.hasRetry : function () { return false; };
    var onCleanupFailed = typeof opts.onCleanupFailed === 'function' ? opts.onCleanupFailed : null;
    var player = bridge && bridge.player;
    // B2：流式任务起播源解析优先级——显式 stream_url（snake/camel）> 按 stream_btih
    // 经 bridge.stream.getUrl 取无凭据本地 Range URL > qBt 的 content_path。
    // 渲染层永不接触内核凭据；主进程按 taskId 注入 Authorization（见 preload/ipc-video）。
    var streamUrl = file.stream_url || file.streamUrl || '';

    var playerId = null;
    var barNode = null, panelNode = null, toggleBtn = null, seekEl = null, volEl = null;
    var subs = [], timer = null, gen = 0, destroyed = false, cleaned = false,
      ended = false, paused = false, lastRect = null, lastSentAt = -1e9,
      lastTimeEventAt = -1e9, lastDurEventAt = -1e9, curTime = 0, curDur = 0,
      lastStartSrc = null; // 最近一次起播源（断线重试复用，不重复解析）

    function report(res, fallback) { onError((res && res.error) || (res && res.message) || fallback); }

    /** 删除失败诊断：固定错误码 + btih，不含 URL/凭据。 */
    function logCleanupFailure(btih, stage) {
      try {
        if (global.console && typeof global.console.warn === 'function') {
          global.console.warn('[huilian-player-bar] STREAM_CLEANUP_FAILED stage=' + (stage || 'remove') + ' btih=' + btih);
        }
      } catch (e) {}
    }

    // 竞态守卫统一入口：已拆除 / 换带（gen）/ 挂载代次失效，任一为真即在途回调作废
    function stale(myGen) { return destroyed || myGen !== gen || isStale(); }

    /**
     * B2 解析起播源：返回 {url, profile, streamTaskId?} 或 {error, text}。
     * - 显式 streamUrl：直接起播；
     * - file.stream_btih：经 bridge.stream.getUrl(btih, index) 取主进程脱敏 URL；
     * - 否则回落 qBt 本地文件 content_path（既有链路不变）。
     */
    function resolveStart() {
      if (streamUrl) return Promise.resolve({ url: streamUrl, profile: 'stream' });
      if (file.stream_btih) {
        var b = bridge;
        if (!b || !b.stream || typeof b.stream.getUrl !== 'function') {
          return Promise.resolve({ error: 'STREAM_NOT_AVAILABLE', text: '流式桥不可用，无法获取流地址' });
        }
        var idx = Number.isInteger(file.stream_index) ? file.stream_index : 0;
        return Promise.resolve(b.stream.getUrl(file.stream_btih, idx)).then(function (res) {
          if (!res || !res.ok) {
            return { error: (res && res.error) || 'STREAM_TASK_NOT_FOUND', text: '获取流式地址失败' };
          }
          return { url: (res.data && res.data.url) || '', profile: 'stream', streamTaskId: res.data && res.data.taskId };
        }).catch(function (err) {
          return { error: String((err && err.message) || err), text: '获取流式地址失败' };
        });
      }
      return Promise.resolve({ url: file.content_path || '', profile: undefined });
    }

    // ---- 容器矩形（视口 CSS px）----
    function rect() {
      if (!container || !container.getBoundingClientRect) return null;
      var r = container.getBoundingClientRect() || {};
      var out = { x: Number(r.x), y: Number(r.y), width: Number(r.width), height: Number(r.height) };
      if (!isNum(out.x) || !isNum(out.y) || !isNum(out.width) || !isNum(out.height)) return null;
      if (out.width <= 0 || out.height <= 0) return null; // 未布局：本轮不发，等周期兜底
      return out;
    }
    function sameRect(a, b) {
      return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
    }

    function sendBounds(r) {
      var myGen = gen;
      return Promise.resolve(player.setBounds(playerId, r)).then(function (res) {
        if (destroyed || myGen !== gen) return;   // 拆除/换带中的竞态：静默
        if (!res || res.ok) return;               // {ok:true,data:false} = 无 overlay，静默忽略
        report(res, '同步播放窗口位置失败');
      }).catch(function (err) { if (!destroyed && myGen === gen) report(err, '同步播放窗口位置失败'); });
    }

    // 节流：矩形未变化不发；变化但未满 100ms 下限也先挂起，由 500ms 周期同步兜底发出
    function sync(force) {
      if (destroyed || !playerId) return;
      var r = rect();
      if (!r) return;
      if (!force && lastRect && sameRect(r, lastRect)) return;
      if (!force && global.Date.now() - lastSentAt < MIN_SEND_MS) return;
      lastRect = r; lastSentAt = global.Date.now();
      sendBounds(r);
    }

    // 进度兜底轮询（Important#2）：真机无 property-change → 靠周期 getProperty 取值；事件若到达并在
    // 保持窗内则让位，两源互不打架（详见上方 POLL_EVENT_HOLD_MS）。
    function pollOne(name, apply) {
      if (typeof player.getProperty !== 'function') return;
      var myGen = gen;
      Promise.resolve(player.getProperty(playerId, name)).then(function (res) {
        // 后台轮询失败（属性暂不可用/已停止）静默：属可容忍抖动，不污染统一错误条
        if (destroyed || myGen !== gen || !res || res.ok !== true) return;
        apply(res.data);
      }).catch(function () {});
    }
    function pollProgress() {
      if (destroyed || !playerId) return;                 // 销毁/换带后定时器已清，绝不补发 IPC
      var now = global.Date.now();
      // 响应落地时复检保持窗：往返期间若有事件到达则丢弃轮询值（事件优先；不复检也只会在下一轮自愈）
      if (now - lastTimeEventAt >= POLL_EVENT_HOLD_MS) {
        pollOne('time-pos', function (v) {
          if (global.Date.now() - lastTimeEventAt < POLL_EVENT_HOLD_MS) return;
          applyTime(v);
        });
      }
      // duration 取到正上限后不再轮询（省 IPC）；拿到即停
      if (!(seekEl && Number(seekEl.max) > 0) && now - lastDurEventAt >= POLL_EVENT_HOLD_MS) {
        pollOne('duration', function (v) {
          if (global.Date.now() - lastDurEventAt < POLL_EVENT_HOLD_MS) return;
          applyDuration(v);
        });
      }
    }

    // ---- 事件订阅 ----
    function subscribe(event, handler) {
      if (typeof player.onEvent !== 'function') return;
      var myGen = gen;
      var off = player.onEvent(playerId, event, function (payload) {
        if (destroyed || myGen !== gen) return;   // 旧订阅即使未被桥清理也不再处理（防重挂双处理）
        handler(payload);
      });
      if (typeof off === 'function') subs.push(off);
    }
    function eventValue(payload) {
      if (!payload) return null;
      if (payload.data && typeof payload.data.value !== 'undefined') return payload.data.value;
      return typeof payload.data !== 'undefined' ? payload.data : null;
    }
    function applyTime(sec) { if (isNum(sec)) { curTime = sec; if (seekEl) seekEl.value = String(sec); maybeEnded(); } }
    function applyDuration(sec) { if (isNum(sec)) { curDur = Math.max(0, sec); if (seekEl) seekEl.max = String(curDur); maybeEnded(); } }
    // I6：确定性播完判定——time-pos/duration 汇入 curTime/curDur，duration>0 且 time-pos≥duration 即播完。
    function maybeEnded() { if (!ended && !cleaned && curDur > 0 && curTime >= curDur) handleEnded(); }
    // time-pos/duration 在 mpv 侧以 property-change 携带 name 广播，兼容两种形态
    function onPropertyChange(payload) {
      var name = payload && payload.name;
      var v = eventValue(payload);
      if (name === 'time-pos') { lastTimeEventAt = global.Date.now(); applyTime(v); }
      else if (name === 'duration') { lastDurEventAt = global.Date.now(); applyDuration(v); }
    }
    function subscribeEvents() {
      subscribe('time-pos', function (p) { lastTimeEventAt = global.Date.now(); applyTime(eventValue(p)); });
      subscribe('duration', function (p) { lastDurEventAt = global.Date.now(); applyDuration(eventValue(p)); });
      subscribe('property-change', onPropertyChange);
      // C3 边看边删：eof（正常播毕）由下方 handleEnded 自动删任务+文件；
      // error/quit 属非正常结束，不自动删，交「换源重试 / 关闭并删除」面板。
      subscribe('end-file', function (p) { handleEnded(p); });
      // B3：内核/播放器侧停滞看门狗（mpv-controller profile==='stream' 时广播）→
      // 复用既有状态通道弹面板，提供「转完整下载」手动回落。
      subscribe('stalled', function () {
        if (ended || cleaned) return;
        showPanel('huilian-degraded-panel', '流式播放停滞（长时间无进展）', [
          { id: 'huilian-fallback-qbt', label: '转完整下载', on: onFallbackQbt },
          { id: 'huilian-retry-stream', label: '重试流式', on: function () { releaseOverlay(); startOverlay(lastStartSrc); } },
          { id: 'huilian-switch', label: '换文件', on: function () { releaseOverlay(); onClose(); } },
        ]);
      });
      subscribe('shutdown', function () {
        if (ended || cleaned) return; // 播完/已清理后的进程退出属预期，不再降级
        showPanel('huilian-degraded-panel', '播放已中断（mpv 进程退出）', [
          { id: 'huilian-retry', label: '重试', on: function () { releaseOverlay(); startOverlay(lastStartSrc); } },
          { id: 'huilian-switch', label: '换文件', on: function () { releaseOverlay(); onClose(); } },
        ]);
      });
    }

    // ---- DOM ----
    function removePanel() {
      if (panelNode && panelNode.parentNode) panelNode.parentNode.removeChild(panelNode);
      panelNode = null;
    }
    function showPanel(cls, tip, items) {
      removePanel();
      var box = el('div', '', cls);
      box.textContent = tip; // 提示文案直存本节点：假 DOM textContent 不聚合子节点
      for (var i = 0; i < items.length; i++) {
        var b = el('button', items[i].id);
        b.textContent = items[i].label;
        b.addEventListener('click', items[i].on);
        box.appendChild(b);
      }
      (barNode || container).appendChild(box);
      panelNode = box;
    }
    /*
     * C3 边看边删：流式任务（file.stream_btih）正常播毕即删任务+文件
     * （stream.remove(btih,true) → 主进程 client.remove + 清索引/在用锁）。
     * 旧口径 remove(btih,false) 只停做种留文件，与「关闭即删/退出即删」矛盾，故收口。
     * qBt 完整下载任务不经此通道（content_path 起播、无 stream_btih），仍走下方播完面板。
     */
    function deleteStreamTask() {
      var btih = file && file.stream_btih;
      if (!btih || !bridge || !bridge.stream || typeof bridge.stream.remove !== 'function') return Promise.resolve();
      // 返回 Promise：调用方（eof 自动删）需在删除落地后接管播放层拆除，
      // 保证「任务删除」与「bar/overlay 收起」时序确定（见 handleEnded）。
      return Promise.resolve(bridge.stream.remove(btih, true)).then(function (res) {
        if (res && res.ok) return;
        logCleanupFailure(btih);
        if (onCleanupFailed) { try { onCleanupFailed(); } catch (e) {} }
      }).catch(function () {
        logCleanupFailure(btih);
        if (onCleanupFailed) { try { onCleanupFailed(); } catch (e) {} }
      });
    }

    /**
     * G3 裁决A：同 torrent 换文件——按新 fileIndex 重新取流并重建画面。
     * 刻意**不调用** stream.remove/deleteStreamTask：切文件不是离开 torrent，
     * 边看边删只应在关闭/eof/换源（另一 btih）时发生。
     */
    function selectEpisode(pos) {
      if (destroyed || ended || cleaned) return;
      // 越界/非法：只接受「已渲染选集」的位置（与 episodes 同源），拒绝任何未列出的 index
      if (!Number.isInteger(pos) || pos < 0) { report(null, '所选文件不存在'); return; }
      var target = null;
      for (var k = 0; k < episodes.length; k++) {
        if (episodes[k].pos === pos) { target = episodes[k]; break; }
      }
      if (!target) { report(null, '所选文件不存在'); return; }
      // 短路：点击当前集不重复取流/重建（避免无谓 IPC 与画面闪断）
      if (pos === currentIndex) return;
      var btih = file && file.stream_btih;
      if (!btih) { report(null, '当前任务无流式标识，无法切换文件'); return; }
      var b = bridge;
      if (!b || !b.stream || typeof b.stream.getUrl !== 'function') {
        report(null, '流式桥不可用，无法切换文件');
        return;
      }
      var myGen = gen;
      Promise.resolve(b.stream.getUrl(btih, pos, { fromlast: false })).then(function (res) {
        if (stale(myGen)) return;
        // 取流失败：旧播放与任务原样保留（现有行为），控件条仍在，可再次选集
        if (!res || !res.ok) { report(null, '获取流式地址失败'); return; }
        var url = res.data && res.data.url;
        if (!url) { report(null, '获取流式地址失败'); return; }
        // 切换成功语义：先同步当前集索引（file.stream_index 供关闭/重试复用）
        currentIndex = pos;
        if (file) file.stream_index = pos;
        // 时序（G3 评审）：先 await 旧 overlay 销毁，再建了新画面；
        // 若重建失败则补回控件条（含选集），保证仍有重试入口，不会卡在无条状态。
        return Promise.resolve(releaseOverlay()).then(function () {
          if (destroyed || isStale()) return;
          startOverlay({ url: url, profile: 'stream', streamTaskId: res.data && res.data.taskId }, function () {
            if (!destroyed && !ended && !cleaned) mountDom();
          });
        });
      }).catch(function (err) {
        if (!destroyed && myGen === gen) report(err, '获取流式地址失败');
      });
    }

    // I6：播完面板统一入口——桌面 end-file 事件与轮询推导皆走此；ended/cleaned 双守卫，每次播放仅弹一次。
    // payload.reason: eof=正常播毕（流式任务自动删）；error/quit=非正常结束（不自动删，交面板）。
    function handleEnded(payload) {
      if (ended || cleaned) return;
      var reason = payload && payload.reason ? String(payload.reason) : '';
      var completed = !reason || reason === 'eof';
      ended = true;
      try { onEnded({ reason: completed ? 'eof' : (reason || '') }); } catch (e) {}
      // C3：流式任务播毕即自动删，不再弹「删/留」两钮面板（否则「已自动删却又问是否删」自相矛盾）。
      // G1：删除落地后一并收起 bar/overlay——否则任务与磁盘已清空，画面与 mpv 进程仍残留
      // （八期 §12「eof 后播放层未自动收起」；G1 实测复现，见 bt-live-g1-findings §2）。
      // 复用既有 onClose（torrentPlayback 传入的是 api.close()）拆掉整个播放层并统一销账，
      // 与「关闭并删除」路径同序：先销毁画面，再关层回收。
      if (completed && file && file.stream_btih) {
        var myGen = gen;
        Promise.resolve(deleteStreamTask()).then(function () {
          // G1 评审 P2：删除在途期间用户可能已起新候选/换页；旧代次回调必须作废，
          // 否则会拆掉新播放层（onClose → torrentPlayback.close()）。
          if (stale(myGen)) return;
          try { api.destroy(); } catch (e) {}
          if (typeof onClose === 'function') { try { onClose(); } catch (e) {} }
        });
        return;
      }
      // C3：非正常结束/非 BT 一律只给「换源重试 / 关闭并删除」，不再提供「保留文件」。
      var items = [];
      if (hasRetry()) {
        items.push({
          id: 'huilian-done-retry', label: '换源重试',
          on: function () { if (onRetry) onRetry(); else onClose(); }
        });
      }
      items.push({ id: 'huilian-done-del', label: '关闭并删除', on: deleteTaskAndFiles });
      showPanel('huilian-done-panel', '播放已结束', items);
    }
    function mountDom() {
      var host = (container && container.parentNode) || container;
      if (!host || !host.appendChild) return;
      var bar = el('div', '', 'huilian-bar');
      toggleBtn = el('button', 'huilian-toggle'); toggleBtn.textContent = '暂停';
      seekEl = el('input', 'huilian-seek'); seekEl.setAttribute('type', 'range');
      seekEl.min = '0'; seekEl.max = '0'; seekEl.value = '0';
      var vol = el('input', 'huilian-vol'); vol.setAttribute('type', 'range');
      vol.min = '0'; vol.max = '100'; vol.value = '100';
      volEl = vol;
      var del = el('button', 'huilian-close-del'); del.textContent = '删任务+删文件';
      toggleBtn.addEventListener('click', onToggle);
      seekEl.addEventListener('change', onSeek);
      vol.addEventListener('change', onVolume);
      del.addEventListener('click', deleteTaskAndFiles);
      bar.appendChild(toggleBtn); bar.appendChild(seekEl); bar.appendChild(vol);
      // G3 裁决A：仅 ≥2 个视频文件时显示「选集」；逐项 textContent，远端文本不进 innerHTML。
      if (showEpisodes) {
        var epBox = el('div', '', 'huilian-episodes');
        epBox.setAttribute('class', 'huilian-episodes'); // el(tag,id,cls) 对空 cls 不写 class，这里显式补
        var epTitle = el('span', '', 'huilian-episodes-title');
        epTitle.setAttribute('class', 'huilian-episodes-title');
        epTitle.textContent = '选集';
        epBox.appendChild(epTitle);
        for (var k = 0; k < episodes.length; k++) {
          (function (ep) {
            var b = el('button', '', 'huilian-episode' + (ep.pos === currentIndex ? ' active' : ''));
            b.setAttribute('type', 'button');
            b.setAttribute('data-index', String(ep.pos));
            b.textContent = ep.name + ' · ' + formatSize(ep.size);
            b.addEventListener('click', function () { selectEpisode(ep.pos); });
            epBox.appendChild(b);
          }(episodes[k]));
        }
        bar.appendChild(epBox);
      }
      bar.appendChild(del);
      host.appendChild(bar);
      barNode = bar;
    }
    function removeDom() {
      removePanel();
      if (barNode && barNode.parentNode) barNode.parentNode.removeChild(barNode);
      barNode = null; panelNode = null; toggleBtn = null; seekEl = null; volEl = null;
    }

    function invoke(promise, fallback) {
      var myGen = gen;
      Promise.resolve(promise).then(function (res) {
        if (destroyed || myGen !== gen) return;          // 拆除/换带中的竞态：静默
        // 真实 ipc-video 对失败控件调用以 {ok:false,error} resolve（非 reject）：错误统一经 report() 上浮
        // （旧页面级 .huilian-error 类已随 C4 删页移除，勿再引用）
        if (res && res.ok === false) report(res, fallback);
      }).catch(function (err) { if (!destroyed) report(err, fallback); });
    }

    // ---- 控件动作 ----
    function setPause(next) {
      if (!playerId) return;
      paused = next;
      if (toggleBtn) toggleBtn.textContent = next ? '继续' : '暂停';
      invoke(player.setProperty(playerId, 'pause', next), '暂停失败'); // 真实桥无 pause/resume
    }
    function onToggle() { setPause(!paused); }
    function onSeek() {
      var sec = Number(seekEl && seekEl.value);
      if (!playerId || !isNum(sec)) return;
      invoke(player.seek(playerId, sec), '跳转失败');
    }
    function onVolume(ev) {
      var src = (ev && ev.target) || volEl;
      var v = Number(src && src.value);
      if (!playerId || !isNum(v)) return;
      invoke(player.setProperty(playerId, 'volume', v), '音量设置失败');
    }
    // 删任务+删文件：安全序 —— 先 stopAndClean，只有停止成功才允许进入破坏性 download.delete。
    // 停止失败（拒绝或 {ok:false}）→ 上浮错误、绝不删磁盘文件、撤销幂等标记以便重试（overlay 现场保留）。
    function deleteTaskAndFiles() {
      if (cleaned) return; // 各一次：重复点击不再发起
      cleaned = true;
      Promise.resolve(playerId ? player.stopAndClean(playerId) : null)
        .then(function (res) {
          // I2：进程已退出（player not found）视为已停止，继续删任务；真实停止失败仍抛错中止不删文件
          if (res && res.ok === false && !isPlayerGoneError(res.error)) throw res;
          var del = Promise.resolve();
          // B3：流式任务的删除通道走 stream.remove（client.remove + 清索引/在用锁）；
          // qBt 任务沿用既有 download.delete，两条链路互不串味。
          var streamBtih = file && file.stream_btih;
          if (streamBtih && bridge.stream && typeof bridge.stream.remove === 'function') {
            del = Promise.resolve(bridge.stream.remove(streamBtih, true))
              .then(function (dres) {
                if (!dres || !dres.ok) { logCleanupFailure(streamBtih); report(dres, '删除流式任务失败'); }
              })
              .catch(function (err) { logCleanupFailure(streamBtih); if (!destroyed) report(err, '删除流式任务失败'); });
          } else if (!hash || !bridge.download || typeof bridge.download.delete !== 'function') {
            report(null, '缺少任务标识，无法删除任务');
          } else {
            del = Promise.resolve(bridge.download.delete(hash, true))
              .then(function (dres) {
                if (!dres || !dres.ok) { logCleanupFailure(hash); report(dres, '删除任务失败'); }
              })
              .catch(function (err) { logCleanupFailure(hash); if (!destroyed) report(err, '删除任务失败'); });
          }
          // 停止成功后无论删除结果都收尾：销毁 overlay 并关闭播控条
          return del.then(function () { api.destroy(); onClose(); });
        })
        .catch(function (err) {
          cleaned = false;                                // 停止失败可重试
          if (!destroyed) report(err, '停止播放失败，已取消删除任务');
        });
    }

    // ---- overlay 生命周期 ----
    function releaseOverlay() {
      gen += 1;                                  // 在途回调作废（含 createOverlay/setBounds/事件）
      for (var i = 0; i < subs.length; i++) { try { subs[i](); } catch (e) {} }
      subs = [];
      if (timer !== null) { global.clearInterval(timer); timer = null; }
      var id = playerId;
      playerId = null;
      lastRect = null;
      if (container && container.setAttribute) container.setAttribute('data-playing', '0');
      removeDom();
      if (!id || typeof player.destroyOverlay !== 'function') return null;
      // 红线核心：无论走到哪条离开路径，overlay 一律销毁；任务删除由「边看边删」调用方语义决定
      return Promise.resolve(player.destroyOverlay(id)).then(function (res) {
        if (!destroyed && res && !res.ok) report(res, '销毁播放窗口失败');
      }).catch(function (err) { if (!destroyed) report(err, '销毁播放窗口失败'); });
    }

    function startOverlay(src, onFailed) {
      var myGen = gen;
      if (src) lastStartSrc = src; // 记录本次起播源，供断线「重试」复用
      var r = rect() || { x: DEFAULT_RECT.x, y: DEFAULT_RECT.y, width: DEFAULT_RECT.width, height: DEFAULT_RECT.height };
      ended = false; paused = false; curTime = 0; curDur = 0;
      return Promise.resolve(player.createOverlay({
        url: src.url, title: file.name || '',
        // 流式源走 mpv streaming profile（缓存/预读/网络超时，见 mpv-controller）；
        // qBt 本地文件不传 profile，保持既有边播边删参数不变（回落路径不受影响）。
        profile: src.profile || undefined,
        // B2：主进程据此解析内核 Basic Auth 头注入 --http-header-fields（凭据不下发渲染层）
        streamTaskId: src.streamTaskId,
        streamBtih: file.stream_btih,
        x: r.x, y: r.y, width: r.width, height: r.height,
      })).then(function (res) {
        if (destroyed || myGen !== gen || isStale()) {
          // 过期挂载代次 / 已拆除：只回收 overlay，绝不把控件条画进新页（Task3 mountGen 约定）
          var late = res && res.ok && res.data && res.data.playerId;
          if (late && typeof player.destroyOverlay === 'function') Promise.resolve(player.destroyOverlay(late)).catch(function () {});
          return;
        }
        if (!res || !res.ok) {
          report(res, '无法启动播放');
          if (typeof onFailed === 'function') onFailed(); // 调用方（选集切换）补回控件条入口
          return;
        }
        playerId = res.data.playerId;
        lastTimeEventAt = -1e9; lastDurEventAt = -1e9; // 新 overlay：清事件窗，立即启用轮询兜底
        mountDom();
        subscribeEvents();
        if (container && container.setAttribute) container.setAttribute('data-playing', '1');
        sync(true); // 创建时视口坐标≠屏幕坐标：立即强制校正一次 overlay bounds
        timer = global.setInterval(function () { sync(false); pollProgress(); }, SYNC_INTERVAL_MS);
      }).catch(function (err) {
        if (!destroyed && myGen === gen) report(err, '无法启动播放');
        if (typeof onFailed === 'function') onFailed();
      });
    }

    // bounds 跟随：resize / 滚动（含容器内部滚动，capture 捕获）都走同一节流同步
    var win = global.window;
    function onWinLayout() { sync(false); }

    var api = {
      sync: sync,
      destroy: function () {
        if (destroyed) return;      // 幂等：重复 unmount 不得重复 destroyOverlay
        destroyed = true;
        if (win && win.removeEventListener) {
          win.removeEventListener('resize', onWinLayout);
          win.removeEventListener('scroll', onWinLayout, true);
        }
        releaseOverlay();
      },
    };

    if (!player || typeof player.createOverlay !== 'function') {
      report(null, '播放桥不可用');
      return api;
    }
    if (win && win.addEventListener) {
      win.addEventListener('resize', onWinLayout);
      win.addEventListener('scroll', onWinLayout, true);
    }
    // B2：起播源可能需异步解析（stream_btih → getUrl）；解析与落地全程置于
    // gen/mountGen/isStale 守卫内——卸载/重挂后在途响应一律丢弃（不画进新页）。
    var bootGen = gen;
    resolveStart().then(function (src) {
      if (stale(bootGen)) return api;              // 在途期间已卸载/换页
      if (src.error) {
        report(null, src.text || src.error);
        // B3：可回落的流式失败（停滞/超时/内核不可用等）额外给出「转完整下载」动作，
        // 与既有错误条并存（不改变旧文案，既有契约测不受影响）。
        // C3：判定内联，不再读页面队列模块。
        if (isStreamFallbackError(src.error)) {
          showPanel('huilian-degraded-panel', '流式起播失败，可改用完整下载（qBt）', [
            { id: 'huilian-fallback-qbt', label: '转完整下载', on: onFallbackQbt },
            { id: 'huilian-switch', label: '关闭', on: function () { onClose(); } },
          ]);
        }
        return api;
      }
      if (!src.url) {
        // streamUrl / stream_btih / content_path 皆不可得才判不可播
        report(null, '既无流式地址（streamUrl）也无本地文件路径（content_path），暂无法播放');
        return api;
      }
      startOverlay(src);
      return api;
    }).catch(function (err) {
      if (stale(bootGen)) return api;
      report(err, '无法启动播放');
      return api;
    });
    return api;
  }

  SFV.huilianPlayerBar = { create: create };
})(typeof window !== 'undefined' ? window : this);
