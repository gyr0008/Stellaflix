/*
 * Stellaflix 影视模块 — 播放编排器 (play-orchestrator)
 *
 * 从 online.js 抽出的单集播放唯一真相源（P4 消债）：
 *   play(view, ep, road) 统一处理
 *     - 进度/历史记录（recordMeta/recordHistory，由 online.js 注入）
 *     - CMS 直链播放 / Kazumi 解析后内嵌(embed)或直链分支
 *     - 剧集导航（setPlaylist/setPlayEpisodeAt）、连播（registerNextEpisode）
 *     - 关闭浏览层露出播放器（close，由 online.js 注入）
 *
 * 设计：本模块不持有 online.js 的内部状态（overlay/stack 等），仅通过 init(deps)
 * 注入它需要的闭包（toast/recordMeta/recordHistory/resolvePic/close）；
 * 播放器/源/解析器走全局 SFV.player / SFV.source / SFV.kazumi（调用期惰性读取）。
 * online.js 的 playEpisode / registerNextEpisode 退化为薄委托，保证对外 API 不变。
 *
 * 铁律：零业务逻辑进 index.html；本模块仅提供 SFV.playOrchestrator.{init,play}。
 * 单文件 ≤ 500 行。
 */
(function (global) {
  'use strict';
  var SFV = (global.StellaflixVideo = global.StellaflixVideo || {});

  var deps = {};
  function init(d) { deps = d || {}; }
  var playSeq = 0; // C2：起播序号令牌。快速连点两集时，旧请求的解析回调不得覆盖新起播（对齐 Kazumi _playbackSessions.begin 会话令牌）。
  // 安全取依赖：未注入时降级为空函数，避免播放链路抛错。
  function dep(name) {
    var fn = deps[name];
    return (typeof fn === 'function') ? fn : function () {};
  }

  // N2（2026-10-04）：媒体地址门闸 —— 超时/失败/异常三条降级路径共用同一尺子。
  // 教训：超时分支曾无条件 doPlay(ep.url)，把 netflixgc 的 HTML 播放页直喂 mpv，
  // 产生 DEMUXER_ERROR_COULD_NOT_OPEN 噪音；HTML 页不是流，任何分支都不许起播。
  function looksLikeMediaUrl(u) {
    return /\.(m3u8|m3u|mp4|flv|webm|mkv|aac|m4s|ts)(\?|$)/i.test(u || '');
  }

  // T4/drpy 规则对「非普通 http」的集返回特殊协议（parse:0），与 drpyS
  // libs_drpy/drpyCustom.js:44 SPECIAL_URL 同集合。其中仅 magnet 可走 BT 流式内核
  // （八期 C3 直连全局播放层）；ftp/thunder/ws 无对应通道，维持「不支持」提示，
  // 既不喂 qBt 也不喂播放器。
  var MAGNET_PROTO = /^magnet:/i;
  var SPECIAL_PROTO = /^(ftp|thunder|ws):/i;

  // Batch 8：scheme 门闸上移到 doPlay 入口。纯判定放在 source-adapter-core
  // （isSupportedPlayUrl），此处仅在 core 缺席时用同等正则兜底（单测/旧加载顺序）。
  function isSupportedPlayTarget(u) {
    if (SFV.sourceAdapterCore && typeof SFV.sourceAdapterCore.isSupportedPlayUrl === 'function') {
      return SFV.sourceAdapterCore.isSupportedPlayUrl(u);
    }
    var s = String(u == null ? '' : u).trim();
    return !!s && (s.charAt(0) === '/' || /^https?:\/\//i.test(s));
  }

  // 日志统一走 urlSummary：签名 URL / 带 token 的直链不得整串进控制台
  function logUrl(u) {
    if (SFV.sourceAdapterCore && typeof SFV.sourceAdapterCore.urlSummary === 'function') {
      return SFV.sourceAdapterCore.urlSummary(u);
    }
    return String(u == null ? '' : u).slice(0, 120);
  }

  /**
   * 关闭浏览层，但仅在播放器已可见之后。
   * 防御：任何让播放器「晚现形」的异步起播分支（如分享页探测）都会先暴露影视首页
   * （星空页）空窗。播放器 z-index(2147483000) 高于浏览层(2147482000)，先显示再关层即无空窗。
   * 兜底超时防止 sfv:player-open 永不派发时浏览层挂死。
   */
  function closeBrowseBehindPlayer() {
    var done = false;
    var timer = null;
    function onOpen() { finish(); }
    function finish() {
      if (done) return;
      done = true;
      // Batch 7：早退/事件命中都必须撤销 12s 兜底定时器，避免定时器悬挂持有监听引用
      if (timer) { clearTimeout(timer); timer = null; }
      try { global.removeEventListener('sfv:player-open', onOpen); } catch (e) {}
      dep('close')();
    }
    if (!SFV.player || typeof SFV.player.isOpen !== 'function') { finish(); return; } // 无播放器：立即关，行为同旧版
    if (SFV.player.isOpen()) { finish(); return; }
    try { global.addEventListener('sfv:player-open', onOpen); } catch (e) {}
    timer = setTimeout(finish, 12000);
  }

  /**
   * 下一集连播钩子（仅 play 管道使用）。
   * 注意：线路参数必须叫 road 而非 play——若叫 play 会遮蔽外层 play() 函数名，
   * 导致回调里 play(...) 实际调用的是线路对象，抛 TypeError: play is not a function
   * （2026-09-26 实锤的选集切不动根因）。
   */
  function registerNextEpisode(view, ep, road) {
    if (!SFV.player || typeof SFV.player.setPlayNext !== 'function') return;
    var list = (road && road.episodes) ? road.episodes : null;
    if (!list || !list.length) { SFV.player.setPlayNext(null); return; }
    var i = -1;
    for (var k = 0; k < list.length; k++) {
      if (list[k] === ep || (list[k] && ep && list[k].index === ep.index)) { i = k; break; }
    }
    if (i < 0 || i >= list.length - 1) { SFV.player.setPlayNext(null); return; } // 末集/未找到
    var nextEp = list[i + 1];
    if (!nextEp || !nextEp.url) { SFV.player.setPlayNext(null); return; }        // 下一集无地址
    SFV.player.setPlayNext(function () {
      dep('toast')('自动播放：' + (nextEp.name || ('第' + (nextEp.index + 1) + '集')));
      play(view, nextEp, road); // 此处 play(...) 现在正确解析回编排器 play() 函数
    });
  }

  /**
   * 单集播放入口（唯一真相源）。
   * @param {Object} view 影片视图（含 source.id/vodId/title/pic/year/key 等）
   * @param {Object} ep   单集（含 url/index/name）
   * @param {Object} [road] 当前线路（含 episodes 列表，用于连播/选集导航）。
   *   命名铁律：不得改回 play——参数会遮蔽本函数名，回调里 play(...) 会变成调用线路对象。
   * @param {Object} [opt] 阶段3 扩展：{ plays:[{from,episodes}], fromIndex } 全部线路，供播放器线路切换
   */
  function play(view, ep, road, opt) {
    if (!ep || !ep.url) { dep('toast')('该集无播放地址'); return; }
    var mySeq = ++playSeq; // C2：本次起播令牌，仅最新一次 play 的异步回调可继续
    var plays = (opt && opt.plays) ? opt.plays : (road ? [road] : null);
    var fromIndex = (opt && typeof opt.fromIndex === 'number') ? opt.fromIndex : 0;
    // 记录返回目标：此刻浏览层尚未关闭，view._origin 可判定是否来自历史页
    dep('captureReturn')(view);
    var id = view.source.id + ':' + view.vodId + ':' + ep.index;
    var title = (view.title || '影片') + ' · ' + (ep.name || ('第' + (ep.index + 1) + '集'));
    dep('recordMeta')({ key: view.key, title: view.title, pic: dep('resolvePic')(view), year: view.year, sourceId: view.source.id, vodId: view.vodId });
    dep('recordHistory')({ key: id, title: title, pic: dep('resolvePic')(view), year: view.year, sourceId: view.source.id, vodId: view.vodId });
    // 同步写入新「观看历史」页专属存储（stellaflix-watch-history-v1），使其与播放记录一致。
    // 上方 model 写保留，供旧分类历史占位向后兼容。受保护调用，避免加载序问题。
    if (SFV.watchHistory && SFV.watchHistory.add) {
      SFV.watchHistory.add({
        key: id,
        title: view.title || '影片',
        sub: (ep && ep.name) ? ep.name : '',
        img: dep('resolvePic')(view),
        progress: 0,
        cur: '00:00',
        total: '',
        ts: Date.now(),
        finished: false,
        sourceId: view.source.id,
        vodId: view.vodId,
        pic: dep('resolvePic')(view),
        watchedSec: 0
      });
    }

    // 注：原「跨片源续播」把上一视频 currentTime 写入 meta 的续播位置字段，但全仓无消费方
    // （死字段，2026-12-06 审查）。续播统一由 player.js 按进度键（id）在元数据就绪后
    // 自行恢复，故此处不再制造该字段。

    // 直链播放：经 source-adapter 跨域直链走 /api/proxy；进度键锚定 站点:vod:集数
    var doPlay = function (playUrl) {
      // 特殊协议：仅 magnet 直连全局 BT 播放层起播（八期 C3）。
      // 旧实现经 SFV.huilianPage.handoff 入队去「汇联」页看进度；删页后该依赖已移除，
      // 改为合成最小候选并直连 SFV.globalPlayer.startMagnet（等价用户已选中该链接）。
      if (MAGNET_PROTO.test(playUrl)) {
        var gp = SFV.globalPlayer;
        var started = !!(gp && typeof gp.startMagnet === 'function' &&
          gp.startMagnet(playUrl, { name: title, view: view }));
        if (started) {
          dep('toast')('正在通过 BT 流式播放…');
        } else {
          dep('toast')('该集为磁力地址，需桌面版并配置好 BT 下载后才能播放');
          if (SFV.detailSource && typeof SFV.detailSource.failPlaybackSwitch === 'function') {
            try { SFV.detailSource.failPlaybackSwitch('磁力地址需经 BT 流式播放'); } catch (e) {}
          }
        }
        return;
      }
      // ftp/thunder/ws：无 BT 流式通道，维持不支持提示（绝不喂 qBt/播放器）。
      if (SPECIAL_PROTO.test(playUrl)) {
        dep('toast')('该集为 FTP/迅雷/WS 地址，需配置对应下载通道，当前不支持直接播放');
        if (SFV.detailSource && typeof SFV.detailSource.failPlaybackSwitch === 'function') {
          try { SFV.detailSource.failPlaybackSwitch('FTP/迅雷/WS 地址暂不支持流式播放', true); } catch (e) {}
        }
        return;
      }
      dep('toast')('正在加载影片…');

      // Batch 8：scheme 门闸上移——非 http(s)/特殊 scheme 一律在入口拒绝，
      // 不再经 source.open→false→player.openUrl 兜底把坏地址喂给播放器。
      if (!isSupportedPlayTarget(playUrl)) {
        settleSwitchFailure('该集播放地址协议不受支持');
        return;
      }

      var sourceName = (view.source && view.source.name) ? view.source.name : ((view.source && view.source.id) ? view.source.id : '');
      var coverUrl = dep('resolvePic')(view);
      var meta = { url: playUrl, title: title, id: id };
      // 规则源（drpy/T4）解析出的 Referer、User-Agent 按媒体 origin 登记，
      // 由 /api/proxy 出站时套用；不登记就只剩 server 伪造的通用头，站点 CDN 会 403。
      if (ep && ep.header && SFV.source && typeof SFV.source.setMediaHeaders === 'function') {
        try { SFV.source.setMediaHeaders(playUrl, ep.header); } catch (e) {}
      }

      // Batch 8：热切换改为「起播成功才确认」。确认/失败互斥，异步回调不得双发；
      // 异步 open 失败时回滚高亮（原实现 confirm 早于 open，失败后 failPlaybackSwitch 变 no-op）。
      var switchSettled = false;
      function settleSwitchSuccess() {
        if (switchSettled) return;
        switchSettled = true;
        if (SFV.detailSource && typeof SFV.detailSource.confirmPlaybackSwitch === 'function') {
          try { SFV.detailSource.confirmPlaybackSwitch(); } catch (e) {}
        }
      }
      // Batch 8：起播失败时收起 prepareForPlay 已点亮的空遮罩（最小动作，不动媒体实例/会话），
      // 避免失败后播放器停在无媒体的 loading 层。
      function hidePlayerOverlay() {
        if (SFV.player && typeof SFV.player.hideOverlay === 'function') {
          try { SFV.player.hideOverlay(); } catch (e) {}
        }
      }
      // 统一由编排器提示一次；detail-source 的 fail 只做静默回滚（quiet），杜绝双 toast。
      function settleSwitchFailure(msg) {
        if (switchSettled) return;
        switchSettled = true;
        hidePlayerOverlay();
        dep('toast')(msg || '该源无法起播');
        if (SFV.detailSource && typeof SFV.detailSource.failPlaybackSwitch === 'function') {
          try { SFV.detailSource.failPlaybackSwitch(msg, true); } catch (e) {}
        }
      }
      // 执行一次 source.open：同步 true / 异步 Promise(true) 才算接管；
      // Promise(false)/reject/抛错视为起播失败并回滚。同步 false 沿用旧行为回落 openUrl。
      function attemptSourceOpen() {
        var opened = false;
        if (SFV.source) {
          try { opened = SFV.source.open(meta); } catch (e) { opened = false; }
        }
        if (opened && typeof opened.then === 'function') {
          Promise.resolve(opened).then(function (ok) {
            if (mySeq !== playSeq) return; // 已被更新的起播取代
            if (ok) settleSwitchSuccess();
            else settleSwitchFailure('该源无法起播');
          }, function () {
            if (mySeq !== playSeq) return;
            settleSwitchFailure('该源无法起播');
          });
          return;
        }
        if (opened === true) { settleSwitchSuccess(); return; }
        // 同步未接管：与旧版一致回落 player.openUrl（入口已过 scheme 门闸）
        if (SFV.player && SFV.player.openUrl) {
          try { SFV.player.openUrl(playUrl, meta); } catch (e) {}
          settleSwitchSuccess();
        } else if (!SFV.player) {
          dep('toast')('播放器不可用');
          settleSwitchFailure('播放器不可用');
        } else {
          settleSwitchFailure('该源无法起播');
        }
      }

      attemptSourceOpen();
      console.log('[SFV-FREEZE] M10 doPlay after source.open, url=' + logUrl(playUrl));
      // 封面/站点名晚到：open 已同步 setCurrentMeta，这里合并（emit sfv:player-meta → 底部控制器刷新）
      if (SFV.player && SFV.player.setMeta) SFV.player.setMeta({ key: id, seriesKey: view.key, tmdbKey: view.tmdbKey || (SFV.model && SFV.model.canonicalTrackKey ? SFV.model.canonicalTrackKey(view) : null) || null, seriesTitle: view.title || '', cover: coverUrl, subtitle: sourceName });
      // 剧集导航：供底部控制器 prev/next 键使用（无剧集则清空）
      if (SFV.player && SFV.player.setPlaylist) {
        if (road && road.episodes) {
          SFV.player.setPlaylist(road.episodes, ep.index);
          if (SFV.player.setPlayEpisodeAt) SFV.player.setPlayEpisodeAt(function (i, e) { play(view, e, road, { plays: plays, fromIndex: fromIndex }); });
        } else {
          SFV.player.setPlaylist(null, -1);
          if (SFV.player.setPlayEpisodeAt) SFV.player.setPlayEpisodeAt(null);
        }
      }
      // 阶段3：线路(Road)切换 + 选集(Episode)网格（多线路/多集时显示）
      if (SFV.player && SFV.player.setRoads) {
        if (plays && (plays.length > 1 || ((plays[fromIndex] || {}).episodes || []).length > 1)) {
          SFV.player.setRoads(plays, fromIndex, function (toIdx, epIdx) {
            // 线路切换：切到目标线路的同集（对齐失败已在外层对齐为 index 兜底），重新起播
            var targetPlay = plays[toIdx];
            var targetEp = (targetPlay && targetPlay.episodes && targetPlay.episodes[epIdx]) || null;
            if (!targetEp) { dep('toast')('该线路无对应集'); return; }
            play(view, targetEp, targetPlay, { plays: plays, fromIndex: toIdx });
          });
        } else {
          SFV.player.setRoads(null, -1, null);
        }
      }
      // 阶段3：通知播放器侧线路/选集 UI 渲染
      if (SFV.playerRoadEpisode && typeof SFV.playerRoadEpisode.open === 'function') {
        SFV.playerRoadEpisode.open({
          view: view, plays: plays, fromIndex: fromIndex, currentEpisodeIndex: ep.index,
          onSwitchRoad: function (toIdx, epIdx) {
            // F3：先上报 wait，再切换；依据 switchRoad 返回值落 ok/error 状态机。
            if (SFV.playerRoadEpisode && SFV.playerRoadEpisode.setStatus) SFV.playerRoadEpisode.setStatus('wait');
            var ok = SFV.player && SFV.player.switchRoad ? SFV.player.switchRoad(toIdx, epIdx) : false;
            if (SFV.playerRoadEpisode && SFV.playerRoadEpisode.setStatus) SFV.playerRoadEpisode.setStatus(ok ? 'ok' : 'error');
          },
          // F4：跨线路集名对齐失败（集数不等/顺序不一致/目标线路无同名集）→
          // 提示并保持在当前线路，杜绝 Math.min 静默错集（与 setRoads 回调 L113 语义统一）。
          onAlignFail: function (toIdx, curName) {
            dep('toast')('该线路无对应集');
          },
          onPickEpisode: function (i) {
            // F3：先上报 wait，再选集；依据 playEpisodeAt 返回值落 ok/error 状态机。
            if (SFV.playerRoadEpisode && SFV.playerRoadEpisode.setStatus) SFV.playerRoadEpisode.setStatus('wait');
            var ok = SFV.player && SFV.player.playEpisodeAt ? SFV.player.playEpisodeAt(i) : false;
            if (SFV.playerRoadEpisode && SFV.playerRoadEpisode.setStatus) SFV.playerRoadEpisode.setStatus(ok ? 'ok' : 'error');
          }
        });
      }
      registerNextEpisode(view, ep, road); // 必须在 open 之后：open 会清空 playNext 钩子
      console.log('[SFV-FREEZE] M11 doPlay before close');
      closeBrowseBehindPlayer();           // 播放器已可见后关闭浏览层，杜绝首页星空空窗
      console.log('[SFV-FREEZE] M12 doPlay done');
    };

    // 嵌入第三方解析器页面播放：解析器自渲染播放器、客户端解密真实流地址，
    // 我们无需（也无法）提取直链，直接把整个解析器页嵌入播放器 iframe 即可。
    var openEmbed = function (embedUrl, embedTitle, embedId) {
      var sourceName = (view.source && view.source.name) ? view.source.name : ((view.source && view.source.id) ? view.source.id : '');
      if (SFV.player && typeof SFV.player.openEmbed === 'function') {
        // 嵌入成功起播同样确认热切换
        if (SFV.detailSource && typeof SFV.detailSource.confirmPlaybackSwitch === 'function') {
          try { SFV.detailSource.confirmPlaybackSwitch(); } catch (e) {}
        }
        SFV.player.openEmbed(embedUrl, { id: embedId, title: embedTitle, cover: dep('resolvePic')(view), subtitle: sourceName });
        // embed 也要注入剧集导航：否则多集规则源在 iframe 模式下切集无反应
        if (SFV.player.setPlaylist) {
          if (road && road.episodes && road.episodes.length) {
            SFV.player.setPlaylist(road.episodes, ep.index);
            if (SFV.player.setPlayEpisodeAt) {
              SFV.player.setPlayEpisodeAt(function (i, e) {
                play(view, e, road, { plays: plays, fromIndex: fromIndex });
              });
            }
          } else {
            SFV.player.setPlaylist(null, -1);
            if (SFV.player.setPlayEpisodeAt) SFV.player.setPlayEpisodeAt(null);
          }
        }
        if (SFV.player.setRoads) {
          if (plays && (plays.length > 1 || ((plays[fromIndex] || {}).episodes || []).length > 1)) {
            SFV.player.setRoads(plays, fromIndex, function (toIdx, epIdx) {
              var targetPlay = plays[toIdx];
              var targetEp = (targetPlay && targetPlay.episodes && targetPlay.episodes[epIdx]) || null;
              if (!targetEp) { dep('toast')('该线路无对应集'); return; }
              play(view, targetEp, targetPlay, { plays: plays, fromIndex: toIdx });
            });
          } else {
            SFV.player.setRoads(null, -1, null);
          }
        }
        registerNextEpisode(view, ep, road);
        closeBrowseBehindPlayer(); // 播放器（含 iframe）已可见后关闭浏览层
      } else {
        // N2（2026-10-04）：embedUrl 是解析器 HTML 页，无嵌入能力时不得直喂播放器
        // （同源事故路径：mpv 拿到 HTML 报 DEMUXER_ERROR）。仅当它本身是媒体直链才降级。
        if (looksLikeMediaUrl(embedUrl)) {
          doPlay(embedUrl);
        } else {
          dep('toast')('该源需嵌入式解析器播放，当前播放器不支持嵌入');
          if (SFV.detailSource && typeof SFV.detailSource.failPlaybackSwitch === 'function') {
            try { SFV.detailSource.failPlaybackSwitch('解析器页面无法嵌入播放'); } catch (e) {}
          }
        }
      }
    };

    // 判断是否为 Kazumi 来源（view.source.id 以 'kazumi:' 开头 或 view 含 ruleName 标记）
    var isKazumi = view && (
      (view.source && view.source.id && String(view.source.id).indexOf('kazumi:') === 0) ||
      view.isKazumi || view.ruleName
    );

    if (isKazumi && SFV.kazumi && typeof SFV.kazumi.resolvePlayUrl === 'function') {
      dep('toast')('正在解析播放地址…');
      // 超时兜底：N1 排队后单集解析最长可达「排队等待+自身嗅探」两轮（~30s+），
      // 原 30s 会在新架构下更易误触发，放宽到 45s。
      // N2（2026-10-04 事故）：超时降级与失败降级共用媒体门闸 —— 曾有此分支无条件
      // doPlay(ep.url)，把 netflixgc HTML 播放页直喂 mpv（DEMUXER_ERROR_COULD_NOT_OPEN）。
      var resolveDone = false;
      var resolveTimer = setTimeout(function () {
        if (!resolveDone && mySeq === playSeq) {
          resolveDone = true;
          console.warn('[Kazumi] resolvePlayUrl 超时降级, url=' + logUrl(ep.url));
          if (looksLikeMediaUrl(ep.url)) {
            dep('toast')('播放地址解析超时，尝试原始地址');
            doPlay(ep.url);
          } else {
            dep('toast')('播放地址解析超时（该源为加密解析型播放器，页面无可提取直链）');
            if (SFV.detailSource && typeof SFV.detailSource.failPlaybackSwitch === 'function') {
              try { SFV.detailSource.failPlaybackSwitch('播放地址解析超时'); } catch (e) {}
            }
          }
        }
      }, 45000);
      SFV.kazumi.resolvePlayUrl(ep.url, view.ruleName || '').then(function (resolved) {
        if (resolveDone || mySeq !== playSeq) return; // 已被超时处理，或已被更新一次起播取代（C2）
        resolveDone = true;
        clearTimeout(resolveTimer);
        if (resolved && resolved.url) {
          if (resolved.embed) {
            // 第三方解析器页面：无法提取直链，整体嵌入 iframe 交由它自渲染播放器
            openEmbed(resolved.url, title, id);
          } else {
            doPlay(resolved.url);
          }
        } else {
          // 解析失败：仅在 URL 看起来像媒体地址时才降级直连，否则提示错误
          if (looksLikeMediaUrl(ep.url)) {
            console.warn('[Kazumi] 播放页解析未命中，但原始 URL 似媒体地址，降级直连:', logUrl(ep.url));
            doPlay(ep.url);
          } else {
            console.warn('[Kazumi] 播放页解析未命中，原始 URL 非媒体地址，停止降级:', logUrl(ep.url));
            dep('toast')('无法解析视频地址（源站网络不通或规则不匹配）');
            if (SFV.detailSource && typeof SFV.detailSource.failPlaybackSwitch === 'function') {
              try { SFV.detailSource.failPlaybackSwitch('无法解析视频地址'); } catch (e) {}
            }
          }
        }
      }).catch(function (e) {
        if (resolveDone || mySeq !== playSeq) return; // C2：陈旧回调丢弃
        resolveDone = true;
        clearTimeout(resolveTimer);
        console.warn('[Kazumi] 播放页解析异常:', e.message);
        if (looksLikeMediaUrl(ep.url)) {
          dep('toast')('解析异常，尝试原始地址');
          doPlay(ep.url);
        } else {
          dep('toast')('视频地址解析失败，请尝试切换网络或更换规则源');
          if (SFV.detailSource && typeof SFV.detailSource.failPlaybackSwitch === 'function') {
            try { SFV.detailSource.failPlaybackSwitch('视频地址解析失败'); } catch (e) {}
          }
        }
      });
    } else {
      // CMS10 / 非 Kazumi：直接播放
      doPlay(ep.url);
    }
  }

  SFV.playOrchestrator = { init: init, play: play, registerNextEpisode: registerNextEpisode };
})(typeof window !== 'undefined' ? window : this);
