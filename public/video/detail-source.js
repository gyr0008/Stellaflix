/*
 * Stellaflix 影视模块 — 详情页 跨源播放搜索/选源子系统 (拆债 #3)
 *
 * 从 detail.js 抽出的「播放按钮 → 跨源搜同片 → 候选选源/解析 → 单集直播/多集选集」
 * 逻辑块（VIDEO_MODULE_PLAN §六.6 单文件 <=500 行约束）。
 * 仅依赖 SFV.detail（el/esc/toast 经 facade 复用）、detail-core 纯数据层(D)，
 * 以及运行期 SFV.kazumi / SFV.sources / SFV.online / SFV.sourcePicker / SFV.model。
 *
 * 契约：本文件须在 detail.js 之后加载（SFV.detail.el/toast 已就绪）；
 * detail.js 的播放按钮点击委托 SFV.detailSource.searchAndPick。幂等守卫保证重复加载跳过。
 */
(function (global) {
  'use strict';
  if (!global.StellaflixVideo) global.StellaflixVideo = {};
  var SFV = global.StellaflixVideo;
  if (SFV.detailSource) return; // 幂等守卫

  var D = SFV.detail; // detail-core 纯数据层（isKazumiView/buildCandidates…）
  var doc = (typeof document !== 'undefined') ? document : null;
  // 复用 detail.js 的 DOM 助手（须在 detail.js 之后加载）
  var el = (SFV.detail && SFV.detail.el) || function (tag, cls, text) {
    var n = doc.createElement(tag || 'div');
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  var toast = (SFV.detail && SFV.detail.toast) || function () {};

  // F2：重入守卫令牌。每次 searchAndPick 自增；仍在进行中的上一轮源搜索回调
  // 若 token 不匹配则整段丢弃，避免把上一部影片的候选/状态点/回退写入「重开后的面板」
  // （对齐 Kazumi AsyncSessionOwner/AsyncSession 的 isStale/isActive 失效机制）。
  var searchToken = 0;
  // P1-1：单源重试代次。retrySource/别名重查只失效「该源」的在途回调，
  // 不再全局 searchToken++ 误伤同轮其他源的在途结果（对齐修复 2026-10-03 审查）。
  var genByKey = {};
  // 模块级运行态：searchAndPick 当轮搜索的源单元/视图/候选池，供 B2 的
  // retrySource / searchSourceWithKeyword 复用（按 sourceKey 重查单源）。
  var runState = null;
  // B1：按 sourceKey 缓存最近一次 captcha 上下文（searchURL/antiConfig/keyword/ruleName），
  // 供「进行验证」webview 弹窗取用与「已验证，重试」前读回分区 cookie 注入重查。
  var captchaCtxByKey = {};
  // 播放会话：跨源热切换用。详情页/浏览厅起播时写入全部候选 + 当前源，
  // 播放器「选集」面板据此展示全部片源并标出正在播放的那一个。
  // currentKey 仅在「真正起播成功」后写入；切换失败必须回滚，避免高亮跑到失败源。
  var playbackSession = null; // { view, candidates, currentKey, switching }
  var switchSeq = 0; // 切换令牌：失败/过期回调不得改写 currentKey
  // 首次选源令牌：连点候选时，先发的慢解析回调不得覆盖后一次选择（Batch 3 竞态守卫）。
  // 每次 playCandidate 自增，回调按代次丢弃；语义对齐 switchSeq/searchToken。
  var pickSeq = 0;
  // 播放意图代次：任何新的选源/切换/回退/续播意图都自增，仍在途的旧意图回调
  // 按代次整段丢弃（Batch 8 统一收口 Batch 3 遗留的「旧选择迟到起播」竞态）。
  var playIntentSeq = 0;

  function beginPlaybackSession(view, candidates, currentKey) {
    playbackSession = {
      view: view || null,
      candidates: (candidates && candidates.length) ? candidates.slice() : [],
      currentKey: currentKey || null,
      switching: false
    };
    return playbackSession;
  }
  function getPlaybackSession() { return playbackSession; }

  /**
   * 当前搜索轮的扁平候选池（仅供测试/诊断读取；面板行与池共用同一引用，
   * 数据链契约 quality 等字段以此为准）。
   */
  function getRunStateCandidates() {
    return (runState && runState.candidates) || [];
  }
  function markPlaybackSource(currentKey) {
    if (playbackSession) playbackSession.currentKey = currentKey || null;
  }
  function clearPlaybackSession() { playbackSession = null; }

  /**
   * 武装一次「待确认的热切换」：currentKey 不提前写入，起播成功由 confirmPlaybackSwitch
   * 提交；失败/过期由 _switchFail 回滚到 prevKey。isStale() 为真时不得回滚新状态。
   * failMsg 为该路径的默认提示（调用方可传更具体的 msg 覆盖）。
   */
  function armPlaybackSwitch(key, prevKey, isStale, failMsg) {
    if (!playbackSession) return;
    playbackSession._switchConfirmKey = key || null;
    playbackSession._switchFail = function (msg, quiet) {
      if (isStale && isStale()) return;
      if (playbackSession) {
        playbackSession.currentKey = (prevKey != null) ? prevKey : null;
        playbackSession.switching = false;
        playbackSession.switchStartedAt = 0;
      }
      if (!quiet) toast(msg || failMsg || '该源无法播放，已保持原片源');
    };
  }

  /**
   * 候选唯一键：必须用 id（cms:site:vod / kz:rule:src），不能用 sourceKey。
   * 同一源下多条搜索命中共享 sourceKey，用它做 currentKey 会整片一起高亮，
   * 并让 isCur 误判为 true 导致点击被吞（表现为“切不动且无提示”）。
   */
  function candKeyOf(c) {
    if (!c) return '';
    return c.id || c.sourceKey || '';
  }

  /**
   * 播放器面板展示用候选：只保留与当前影片标题真正相关的源。
   * 优先精确匹配（清洗后全等）；有精确命中时绝不混入「你的名字是玫瑰」等子串噪声。
   */
  function candidatesForPanel(view) {
    var all = (playbackSession && playbackSession.candidates) || [];
    if (!all.length) return [];
    var title = ((view && view.title) || (playbackSession.view && playbackSession.view.title) || '').trim();
    if (!title) return all.slice();
    if (SFV.SearchFilterCore && typeof SFV.SearchFilterCore.filterCandidatesForQuery === 'function') {
      var filtered = SFV.SearchFilterCore.filterCandidatesForQuery(all, title, { topN: 6 });
      if (filtered && filtered.length) return filtered;
    }
    // 兜底：手动做精确/前缀收敛，避免子串噪声
    var norm = function (s) { return String(s || '').trim().toLowerCase().replace(/[。．.\s]+$/g, ''); };
    var q = norm(title);
    var exact = all.filter(function (c) { return norm(c.title) === q; });
    if (exact.length) return exact;
    var prefix = all.filter(function (c) {
      var t = norm(c.title);
      return t && (t.indexOf(q) === 0 || q.indexOf(t) === 0);
    });
    return prefix.length ? prefix : all.slice(0, 6);
  }

  /**
   * 跨源热切换（播放器「选集」面板调用）。
   * 只有真正起播成功（编排器 doPlay / 解析完成）才 markPlaybackSource；
   * 失败必须回滚到切换前的 currentKey，绝不能把高亮留在失败源上。
   */
  function switchPlaybackSource(c) {
    if (!c || !playbackSession) { toast('当前无法切换片源'); return; }
    // 六期 B5：BT 候选切源直接复用闭环控制器（入队/起播/失败换源语义一致）。
    if (c.kind === 'torznab') {
      var tzCtrl = SFV.torrentPlayback;
      if (!tzCtrl || typeof tzCtrl.start !== 'function') { toast('BT 播放模块未加载'); return; }
      var tzPool = (playbackSession.candidates || []).filter(function (x) { return x && x.kind === 'torznab'; });
      tzCtrl.start({ candidate: c, candidates: tzPool.length ? tzPool : [c], view: playbackSession.view });
      return;
    }
    var key = candKeyOf(c);
    if (key && playbackSession.currentKey === key) return;
    var prevKey = playbackSession.currentKey;
    var mySeq = ++switchSeq;
    var myIntent = ++playIntentSeq; // Batch 8：新意图使旧切换/选源的在途回调整段失效
    playbackSession.switching = true;
    playbackSession.switchStartedAt = Date.now(); // C1：切换开始时刻，供 isSwitchActive 过期判定
    toast('正在切换片源…');

    function stale() { return mySeq !== switchSeq || myIntent !== playIntentSeq; }
    function fail(msg) {
      if (stale()) return;
      if (playbackSession) {
        playbackSession.switching = false;
        playbackSession.switchStartedAt = 0;
        playbackSession.currentKey = prevKey; // 回滚到真实在播源
      }
      toast(msg || '切换片源失败，已保持原片源');
    }
    function armOk() {
      // 起播链路成功后由编排器回调 confirm；此处不提前改 currentKey。
      // 返回是否已武装：调用方未武装不得进入 doPlayEpisode，否则新播放意图放行后旧切换仍会起播。
      if (stale()) return false;
      armPlaybackSwitch(key, prevKey, stale, '切换片源失败，已保持原片源');
      return true;
    }

    if (c.kind === 'kazumi') {
      var ref = c._ref || {};
      if (!SFV.kazumi || !SFV.kazumi.getChapters) { fail('Kazumi 不可用'); return; }
      SFV.kazumi.getChapters(ref.ruleName, ref.src).then(function (res) {
        if (stale()) return;
        var plays = orderPlaysByQuality((res && res.plays) || [], { sourceKey: 'kazumi:' + (ref.ruleName || '') });
        var chosen = plays[0];
        var episodes = (chosen && chosen.episodes) || [];
        if (!episodes.length) { fail('该源无可播放剧集'); return; }
        var v2 = {
          key: 'kazumi:' + (ref.ruleName || '') + ':' + (ref.src || ''),
          title: (playbackSession.view && playbackSession.view.title) || ref.title || c.label,
          pic: (playbackSession.view && playbackSession.view.pic) || ref.pic || '',
          year: (playbackSession.view && playbackSession.view.year) || '',
          tmdbKey: (SFV.model && SFV.model.canonicalTrackKey) ? SFV.model.canonicalTrackKey(playbackSession.view) : null,
          source: { id: 'kazumi:' + (ref.ruleName || ''), name: ref.ruleName || 'Kazumi' },
          vodId: ref.src, isKazumi: true, ruleName: ref.ruleName
        };
        var ep0 = pickEpisode(episodes);
        if (!ep0 || !ep0.url) { fail('该源无可播放地址'); return; }
        if (!armOk()) return;
        if (episodes.length === 1 && plays.length === 1) doPlayEpisode(v2, ep0, plays[0]);
        else if (SFV.online && SFV.online.playEpisode) SFV.online.playEpisode(v2, ep0, plays[0], { plays: plays, fromIndex: 0 });
        else fail('播放模块未就绪');
      }).catch(function (e) {
        fail('切换失败：' + (e && e.message ? e.message : '源站网络不通或规则不匹配'));
      });
      return;
    }

    // CMS10
    var v = c._ref || {};
    if (!v.sourceId || v.vodId == null) { fail('该源缺少影片信息'); return; }
    if (!SFV.sources || !SFV.sources.detail) { fail('CMS 不可用'); return; }
    SFV.sources.detail(v.sourceId, v.vodId).then(function (res) {
      if (stale()) return; // 含 playIntentSeq：新播放意图（续播等）放行后旧切换整段丢弃
      if (!res || !res.ok || !res.plays || !res.plays.length) { fail('该源无播放地址'); return; }
      res.plays = orderPlaysByQuality(res.plays, { sourceKey: 'cms:' + (v.sourceId || '') });
      var v2 = {
        key: (v.sourceId || '?') + ':' + (v.vodId || ''),
        title: (playbackSession.view && playbackSession.view.title) || v.title || c.label,
        pic: (playbackSession.view && playbackSession.view.pic) || v.pic || '',
        year: (playbackSession.view && playbackSession.view.year) || v.year || '',
        tmdbKey: (SFV.model && SFV.model.canonicalTrackKey) ? SFV.model.canonicalTrackKey(playbackSession.view) : null,
        source: { id: v.sourceId, name: v.sourceName || v.sourceId }, vodId: v.vodId
      };
      var play0 = res.plays[0];
      var mainEp = pickEpisode(play0.episodes);
      if (!mainEp || !mainEp.url) { fail('该源无可播放地址'); return; }
      if (!armOk()) return;
      if (play0.episodes.length === 1 && res.plays.length === 1) doPlayEpisode(v2, mainEp, play0);
      else if (SFV.online && SFV.online.playEpisode) SFV.online.playEpisode(v2, mainEp, play0, { plays: res.plays, fromIndex: 0 });
      else fail('播放模块未就绪');
    }).catch(function (e) {
      fail('切换失败：' + (e && e.message ? e.message : '获取播放地址失败'));
    });
  }

  /** 编排器 doPlay 成功后调用：确认切换，写入 currentKey。 */
  function confirmPlaybackSwitch() {
    if (!playbackSession) return;
    if (playbackSession._switchConfirmKey) {
      playbackSession.currentKey = playbackSession._switchConfirmKey;
      playbackSession.switching = false;
      playbackSession.switchStartedAt = 0;
      playbackSession._switchConfirmKey = null;
      playbackSession._switchConfirmSeq = null;
      playbackSession._switchFail = null;
    }
  }
  /**
   * C1：切换锁是否仍然有效（会话式判定，替代裸布尔读取）。
   * 任何路径漏掉 confirm/fail 时，锁超过 30s 自动失效解锁，
   * 杜绝「正在切换片源，请稍候」永久吞掉选集/片源点击（对齐 Kazumi 会话令牌语义）。
   */
  function isSwitchActive() {
    if (!playbackSession || !playbackSession.switching) return false;
    var started = playbackSession.switchStartedAt || 0;
    if (Date.now() - started > 30000) {
      playbackSession.switching = false;
      playbackSession.switchStartedAt = 0;
      return false;
    }
    return true;
  }
  /**
   * 编排器/解析失败时调用：回滚高亮。
   * quiet=true 表示调用方（编排器）已直接给出用户提示，本层只做静默回滚，避免双 toast。
   */
  function failPlaybackSwitch(msg, quiet) {
    if (!playbackSession || typeof playbackSession._switchFail !== 'function') return;
    var fn = playbackSession._switchFail;
    playbackSession._switchFail = null;
    playbackSession._switchConfirmKey = null;
    try { fn(msg, quiet); } catch (e) {}
  }

  /**
   * 加载可播放的剧集列表（plays）。
   *   - Kazumi：经桥接层 getChapters 解析规则源
   *   - CMS10：经 sources.detail 取 vod_play_url 后 parsePlayUrl
   * 返回 Promise<{plays:Array}>，plays 形如 [{from, episodes:[{name,url,index}]}]。
   */
  function loadPlays(view) {
    return new Promise(function (resolve, reject) {
      if (!view) { reject(new Error('缺少影片信息')); return; }
      if (D.isKazumiView(view)) {
        if (!SFV.kazumi || typeof SFV.kazumi.getChapters !== 'function') {
          reject(new Error('Kazumi 模块未加载')); return;
        }
        SFV.kazumi.getChapters(view.ruleName, view.src).then(function (res) {
          resolve({ plays: (res && res.plays) || [] });
        }).catch(reject);
      } else if (view.source && view.vodId != null) {
        if (!SFV.sources || typeof SFV.sources.detail !== 'function') {
          reject(new Error('片源模块未加载')); return;
        }
        SFV.sources.detail(view.source, view.vodId).then(function (res) {
          resolve({ plays: (res && res.plays) || [] });
        }).catch(reject);
      } else {
        reject(new Error('该影片暂无关联片源'));
      }
    });
  }

  /**
   * 在 sections 区域渲染选集网格（多集时）。
   * 2026-08-18 已禁用：用户要求详情页不再显示选集区域，多集源直接播放第一集。
   */
  function renderEpisodeSection(sections, view, play) {
    return;
    // 保留原实现供未来恢复：
    // if (!sections || !play || !play.episodes || !play.episodes.length) return;
    // var existing = sections.querySelector('.sfv-plex-episode-section');
    // if (existing) existing.parentNode.removeChild(existing);
    // var sec = el('div', 'sfv-plex-episode-section');
    // sec.appendChild(el('div', 'sfv-plex-section', '选集 · ' + (play.from || '默认线路')));
    // var grid = el('div', 'sfv-plex-episodes');
    // play.episodes.forEach(function (ep) {
    //   var btn = el('button', 'sfv-plex-episode');
    //   btn.type = 'button';
    //   btn.textContent = ep.name || ('第' + (ep.index + 1) + '集');
    //   btn.addEventListener('click', function () { doPlayEpisode(view, ep, play); });
    //   grid.appendChild(btn);
    // });
    // sec.appendChild(grid);
    // sections.insertBefore(sec, sections.firstChild);
    // if (sections.scrollIntoView) {
    //   setTimeout(function () { sections.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 30);
    // }
  }

  /**
   * 默认起播集：优先用 sources.pickMainEpisode 挑「正片」，跳过「预告片/片花/花絮」等
   * 短片（CMS10 不提供单集时长，只能按集名关键词判别）。
   * 修复场景：某源对电影返回「预告片#HD中字」，无脑播 episodes[0] 会起播 2:48 的预告片，
   * 表现为「电影总时长只有几分钟」。普通剧集（第1集/第2集…）不含关键词，行为不变。
   * 片源模块尚未就绪时回退第一集，保持旧行为。
   */
  function pickEpisode(episodes) {
    if (!episodes || !episodes.length) return null;
    if (SFV.sources && typeof SFV.sources.pickMainEpisode === 'function') {
      var picked = SFV.sources.pickMainEpisode(episodes);
      if (picked) return picked;
    }
    return episodes[0];
  }

  /**
   * 调用统一的单集播放入口。
   */
  function doPlayEpisode(view, ep, play) {
    if (!SFV.online || typeof SFV.online.playEpisode !== 'function') {
      toast('播放模块未就绪'); return;
    }
    SFV.online.playEpisode(view, ep, play);
  }

  /**
   * 播放按钮点击：跨源搜同片 -> 多源弹窗 / 直播 / 回退自带源。
   */
  function onPlayClick(view, sections) {
    searchAndPick(view, sections);
  }

  /**
   * 跨源搜同片（阶段2 流式填充）：
   * 先开空弹窗（所有源 Tab 显示「等待」灰点）→ 逐源并发搜 → 每源完成即刷新
   * 状态点（成功/无结果/错误）与增量填充该源命中卡片。对齐 Kazumi SourceSheet
   * 「先弹窗后流式填充」时序，避免「全部搜完才弹」的长时间等待。
   *
   * 候选拼装 / 解析流程对齐 hall.js openPoster / playCandidate（已验证路径）。
   */
  function searchAndPick(view, sections) {
    if (!SFV.online || typeof SFV.online.playEpisode !== 'function') {
      toast('播放模块未就绪'); return;
    }
    if (!view) { toast('缺少影片信息'); return; }
    var title = (view.title || '').trim();
    if (!title) { toast('该影片缺少标题，无法搜索播放源'); return; }

    // F2：开启新一轮搜索，使任何仍在途的上一轮回调失效（陈旧回调会整段丢弃）。
    searchToken++;
    playIntentSeq++; // Batch 8：新一轮搜索也是新意图，旧选源/回退/续播在途回调失效
    genByKey = {}; // 新一轮：各源重试代次清零
    var myToken = searchToken;

    // 1) 枚举源单元（CMS 启用源 + Kazumi 启用规则），每个单元对应一个 Tab/隔离键。
    var units = collectSourceUnits();
    if (!units.length) {
      toast('未配置任何播放源，先去「视觉控制台 → 片源/规则」导入'); return;
    }

    // 2) 先开空弹窗：所有源 Tab 等态灰点 + 源内「搜索中」占位（对齐 Kazumi 先弹后填）。
    var candidates = [];   // 扁平候选池（含 sourceKey）
    var idxByKey = {};      // sourceKey -> 该源已写入扁平池的候选 [{i,c}]（增量用）
    units.forEach(function (u) { idxByKey[u.key] = []; });

    var preGroups = units.map(function (u) {
      // 透传 ref（含 ruleName/id）供验证码弹窗按 sourceKey 取规则名（B1）。
      return { sourceKey: u.key, sourceName: u.sourceName, ref: u.ref };
    });

    // 模块级运行态：供 retrySource / searchSourceWithKeyword 按 sourceKey 重查单源（B2）。
    captchaCtxByKey = {}; // 清旧态，避免上一轮 captcha 上下文污染本轮
    runState = {
      units: units, view: view, sections: sections, title: title,
      candidates: candidates, idxByKey: idxByKey,
      settledKeys: {}, fallbackDone: false, everHasResult: false,
      // 六期 B5：仅 Torznab 可用时（无任何 CMS/Kazumi 源）不做「自带源兜底」，
      // 避免对纯 BT 场景误弹「未找到可用播放源」（种子检索自己的错误部件已给中文提示）。
      hasLegacyUnit: units.some(function (x) { return x.kind === 'cms' || x.kind === 'kazumi'; })
    };

    // A3：开启新一轮质量探测预算——按「整轮搜索」全局发放 K 个名额，跨源共享不叠加；
    // 上一轮在途证据若未回落，会在各自候选版本校验时被 stale 守卫丢弃。
    if (SFV.candidateEnrich && typeof SFV.candidateEnrich.getDefaultSession === 'function') {
      // A4：把面板重渲染挂到默认增强会话（证据回填后徽章 text→probe、筛选条/排序联动）。
      // stale 守卫已在会话内完成，此处不重复实现版本判断；面板关闭时 refresh 内部空转。
      if (typeof SFV.candidateEnrich.setDefaultItemListener === 'function') {
        try { SFV.candidateEnrich.setDefaultItemListener(notifyEnrichItem); } catch (e) { /* 同上 */ }
      }
      try { SFV.candidateEnrich.getDefaultSession().beginRound(); } catch (e) { /* 增强失败不影响搜索 */ }
    }

    if (SFV.sourcePicker && SFV.sourcePicker.open) {
      SFV.sourcePicker.open({
        title: title, poster: view.pic,
        candidates: candidates,
        groups: preGroups,   // 阶段2 流式：显式预建源 Tab（每个单元一 Tab）
        onPick: function (c) {
          // Batch 8：首次选源不再提前写 currentKey；由 playCandidate 武装，
          // 起播成功后经 confirmPlaybackSwitch 才落高亮，失败回滚。
          beginPlaybackSession(view, candidates, null);
          playCandidate(c, view, sections);
        }
      });
    }

    // 3) 逐源并发搜，完成即增量填充。
    units.forEach(function (u) {
      queryOneUnit(u, title, myToken, false);
    });
  }

  /**
   * 单源命中 → 归一 /（按需）相关性过滤 / 增量入池（CMS/Kazumi 既有链与 B5 Torznab 共用）。
   * opts.filter=false：跳过硬核相关性过滤——Torznab 标题常为英文/原版名，
   *   按中文片名过滤会误杀全部结果（B4 聚合已按清晰度/做种/体积排序，无需再过滤）。
   * opts.enrich=false：跳过 probe 入队——BT 候选无 http 直链可探测。
   */
  function appendUnitCandidates(u, items, rs, kw, opts) {
    var o = opts || {};
    // 归一化为带 sourceKey 的扁平候选（对齐 buildCandidates 单源形态）
    var srcCands = normalizeUnitItems(u, items, rs.view);
    // B（2026-10-04 站点搜索退化事故）：流式路径与 hall.js 同尺子过相关性过滤。
    // 站点搜索口失效返回整站目录时，score 0 的无关标题被剔除、该源落橙点，而非刷屏垃圾。
    // 尺子取本轮实际检索词 kw：别名重查命中的译名得以保留，退化目录仍被剔除。
    if (o.filter !== false && SFV.SearchFilterCore &&
        typeof SFV.SearchFilterCore.filterCandidatesForQuery === 'function' && kw) {
      srcCands = SFV.SearchFilterCore.filterCandidatesForQuery(srcCands, kw, { topN: 8 });
    }
    // P1-2：重查（别名/手动检索）命中可能与已入池条目重叠，按候选 id 去重，
    // 防止同 (sourceId, vodId) 重复渲染 + 重复进播放会话池。
    var seenIds = {};
    rs.idxByKey[u.key].forEach(function (e) { seenIds[e.c.id] = true; });
    srcCands.forEach(function (c) {
      if (seenIds[c.id]) return;
      seenIds[c.id] = true;
      var i = rs.candidates.length;
      rs.candidates.push(c);
      rs.idxByKey[u.key].push({ i: i, c: c });
    });
    if (rs.idxByKey[u.key].length) rs.everHasResult = true;
    // 增量填充该源卡片 + 状态点
    if (SFV.sourcePicker && SFV.sourcePicker.appendSource) {
      SFV.sourcePicker.appendSource(u.key, rs.idxByKey[u.key]);
    }
    // A3：质量证据增强（并行增强点——不改归一链主体、不参与自动选源）。
    // 探测预算由 searchAndPick 入口的 beginRound() 按「整轮搜索」发放，跨源共享；
    // 有直链则异步 enrich 并回填展示字段，晚到结果由会话 stale 守卫丢弃。
    if (o.enrich !== false && SFV.candidateEnrich &&
        typeof SFV.candidateEnrich.getDefaultSession === 'function') {
      try {
        SFV.candidateEnrich.getDefaultSession()
          .enqueue(rs.idxByKey[u.key].map(function (e) { return e.c; }));
      } catch (e) { /* 增强失败绝不影响面板渲染与起播 */ }
    }
    if (SFV.sourcePicker && SFV.sourcePicker.setSourceWaiting) {
      SFV.sourcePicker.setSourceWaiting(u.key, false);
    }
  }

  /**
   * 单源搜索 + 增量填充（searchAndPick 与 B2 重查共用，单一真相源）。
   * @param {Object} u       源单元 { kind, key, sourceName, ref }
   * @param {string} kw      搜索关键词（初始=影片标题；重查=别名/自定义词）
   * @param {number} token   本轮搜索令牌（F2 陈旧丢弃）
   * @param {boolean} isRetry 是否重查（重查仍会让该源落账，但不重复触发整轮回退）
   */
  function queryOneUnit(u, kw, token, isRetry) {
    if (!runState) return;
    var rs = runState;
    // P1-1：发起时捕获该源代次；重试只 bump 本源 gen，旧回调按 gen 失效，兄弟源不受影响。
    var gen = genByKey[u.key] || 0;
    function stale() { return token !== searchToken || gen !== (genByKey[u.key] || 0); }
    var p;
    if (u.kind === 'torznab') {
      // 六期 B5：Torznab 发现层（主进程统一搜索聚合）；失败带固定错误码，由面板给中文提示。
      var tz = torznabBridge();
      p = tz ? tz.search(kw).then(function (res) {
        return {
          torznab: true,
          ok: !!(res && res.ok),
          results: (res && res.data && res.data.results) || [],
          error: (res && res.error) || ''
        };
      }) : Promise.resolve({ torznab: true, ok: false, results: [], error: 'TORZNAB_UNAVAILABLE' });
    } else if (u.kind === 'cms') {
      p = (SFV.sources && SFV.sources.search)
        ? SFV.sources.search(kw, { sources: [u.ref], timeout: 12000 })
            .then(function (res) { return { items: (res && res.items) || [], errors: (res && res.errors) || [] }; })
        : Promise.resolve({ items: [], errors: [] });
    } else {
      p = (SFV.kazumi && SFV.kazumi.searchRule)
        ? SFV.kazumi.searchRule(u.ref.name, kw).then(function (res) {
            // B1：保留 captcha/antiConfig/searchURL 顶层字段——searchRule 在 captcha 态下
            // 把它们放在顶层（非 errors[] 内），原 .then 曾把它们整体丢弃导致 captchaCtx 无法填充。
            return {
              items: (res && res.items) || [],
              errors: (res && res.errors) || [],
              captcha: res ? res.captcha : undefined,
              antiConfig: res ? res.antiConfig : undefined,
              searchURL: res ? res.searchURL : undefined
            };
          })
        : Promise.resolve({ items: [], errors: [] });
    }
    p.then(function (res) {
      if (stale()) return; // F2/P1-1：换轮或该源已被重试过 → 陈旧回调整段丢弃，不写入当前面板
      if (res && res.torznab) {
        if (!res.ok) {
          if (SFV.sourcePicker && SFV.sourcePicker.setStatus) {
            SFV.sourcePicker.setStatus(u.key, 'error', torznabErrorNote(res.error));
          }
          if (SFV.sourcePicker && SFV.sourcePicker.setSourceWaiting) {
            SFV.sourcePicker.setSourceWaiting(u.key, false);
          }
          return;
        }
        appendUnitCandidates(u, res.results || [], rs, kw, { filter: false, enrich: false });
        return;
      }
      // B1：桥接层已把 CaptchaRequiredException 透传为 res.errors[].captcha，
      // 命中即点亮 captcha 蓝点（对齐 Kazumi captcha 态），不走 ok/none。
      var capErr = (res && res.errors || []).filter(function (e) { return e && e.captcha; })[0];
      if (capErr) {
        if (SFV.sourcePicker && SFV.sourcePicker.setStatus) {
          SFV.sourcePicker.setStatus(u.key, 'captcha');
        }
        if (SFV.sourcePicker && SFV.sourcePicker.setSourceWaiting) {
          SFV.sourcePicker.setSourceWaiting(u.key, false);
        }
        // 缓存 captcha 上下文（searchURL/antiConfig/keyword/ruleName），供 webview 弹窗与重查 cookie 注入。
        captchaCtxByKey[u.key] = {
          sourceKey: u.key,
          keyword: kw,
          searchURL: res.searchURL || null,
          antiConfig: res.antiConfig || null,
          ruleName: u.ref.name,
          sourceName: u.sourceName
        };
        return;
      }
      // 桥接层透传的普通错误（searchRule 已改为 resolve 而非 reject，异常名得以保留）→ error 态。
      if (res && res.errors && res.errors.length) {
        if (SFV.sourcePicker && SFV.sourcePicker.setStatus) {
          SFV.sourcePicker.setStatus(u.key, 'error');
        }
        if (SFV.sourcePicker && SFV.sourcePicker.setSourceWaiting) {
          SFV.sourcePicker.setSourceWaiting(u.key, false);
        }
        return;
      }
      appendUnitCandidates(u, (res && res.items) || [], rs, kw, {});
    }).catch(function (e) {
      if (stale()) return; // F2/P1-1：陈旧回调整段丢弃
      // 单源失败 → 状态点红（error），不阻断其他源
      if (SFV.sourcePicker && SFV.sourcePicker.setStatus) {
        SFV.sourcePicker.setStatus(u.key, 'error');
      }
      if (SFV.sourcePicker && SFV.sourcePicker.setSourceWaiting) {
        SFV.sourcePicker.setSourceWaiting(u.key, false);
      }
      console.warn('[detail-source] 源搜索失败 ' + u.key + ':', e && e.message);
    }).then(function () {
      if (stale()) return; // F2/P1-1：陈旧回调整段丢弃，不触发回退
      // Batch 8：按「源」记账而非按调用次数——重试会使旧回调 stale 丢弃，
      // 若按次数计数，pendingTotal 永远凑不齐，自带源兜底永不触发。
      rs.settledKeys[u.key] = true;
      if (rs.fallbackDone || rs.everHasResult) return;
      var allSettled = rs.units.every(function (x) { return rs.settledKeys[x.key]; });
      if (!allSettled) return;
      rs.fallbackDone = true; // 每轮最多自动回退一次，重试不再重复触发
      if (rs.hasLegacyUnit !== false) fallbackOwnSource(rs.view, rs.sections);
    });
  }

  /**
   * B2 + B1：按 sourceKey 重查单源（错误态「重试」/验证码态「重试」共用）。
   * 新令牌使任何在途旧回调失效；成功则刷新该源卡片与状态点，失败则点 error/captcha。
   * 若该源此刻处于 captcha 态，重查前经 IPC 从 webview 专用分区读回验证码 cookie 注入
   * kazumi-bridge-captcha 的 store，使重查请求带上已验证 cookie（对齐 Kazumi 验证码闭环）。
   */
  async function retrySource(sourceKey) {
    if (!runState) return;
    var u = runState.units.filter(function (x) { return x.key === sourceKey; })[0];
    if (!u) return;
    // B1：仅当存在 captcha 上下文时才注入 cookie（避免错误态重查误带 cookie）。
    var ctx = captchaCtxByKey[sourceKey];
    if (ctx && ctx.searchURL && SFV.kazumiBridgeCaptcha &&
        typeof SFV.kazumiBridgeCaptcha.getCaptchaCookiesViaIPC === 'function') {
      try {
        var cookie = await SFV.kazumiBridgeCaptcha.getCaptchaCookiesViaIPC(ctx.searchURL);
        if (cookie) SFV.kazumiBridgeCaptcha.setCaptchaCookies(ctx.ruleName || u.ref.name, cookie);
      } catch (e) {
        console.warn('[detail-source] 读 captcha cookie 失败，按无 cookie 重查:', e && e.message);
      }
    }
    // P1-1：只失效「本源」的在途回调（bump 本源代次），不再 searchToken++ 误伤兄弟源。
    genByKey[sourceKey] = (genByKey[sourceKey] || 0) + 1;
    queryOneUnit(u, runState.title, searchToken, true);
  }

  /**
   * B1：供验证码弹窗(source-picker-captcha.showCaptchaDialog)/测试读取某源的 captcha 上下文
   * （searchURL/antiConfig/keyword/ruleName/sourceName）。retrySource 也据此判断是否注入 cookie。
   */
  function getCaptchaCtx(sourceKey) {
    return captchaCtxByKey[sourceKey] || null;
  }

  /**
   * B2：按 sourceKey 用自定义关键词重查单源（「别名检索」/「手动检索」共用）。
   * 空关键词直接忽略，避免无效重查。
   */
  function searchSourceWithKeyword(sourceKey, keyword) {
    if (!runState) return;
    var u = runState.units.filter(function (x) { return x.key === sourceKey; })[0];
    if (!u) return;
    var kw = String(keyword == null ? '' : keyword).trim();
    if (!kw) return;
    // P1-1：同 retrySource，只失效本源在途回调。
    genByKey[sourceKey] = (genByKey[sourceKey] || 0) + 1;
    queryOneUnit(u, kw, searchToken, true);
  }

  /**
   * 六期 B5：Torznab 发现层桥（主进程统一搜索聚合，desktop/torznab/service.js）。
   * 缺席（非桌面/旧桥）返回 null，单元集退化为原有 CMS/Kazumi，行为逐字节不变。
   */
  function torznabBridge() {
    var b = global.stellaflixVideo;
    return (b && b.torznab && typeof b.torznab.search === 'function') ? b.torznab : null;
  }

  /**
   * 六期 B7：旧片源（CMS10 / Kazumi 规则）弃用开关。由 fx-sources.js 的面板持久化，
   * 默认关闭——关闭时 collectSourceUnits 不收集这两类单元，搜索链只走 BT 种子（Torznab），
   * hasLegacyUnit 语义随之自然保持「纯 BT 场景不误触自带源兜底」。
   * fx-sources 缺席（非桌面 / vm 单测沙盒）时维持既有行为，避免旧环境静默丢源。
   */
  var LEGACY_SOURCES_STORE_KEY = 'stellaflix-sfv-legacy-sources-v1';
  function legacySourcesEnabled() {
    if (!SFV.fxSources || typeof SFV.fxSources.isLegacySourcesEnabled !== 'function') return true;
    try { return !!SFV.fxSources.isLegacySourcesEnabled(); } catch (e) { return true; }
  }

  /**
   * 枚举参与搜索的源单元（BT 种子检索 + CMS 启用源 + Kazumi 启用规则）。
   * 每个单元带稳定隔离键 sourceKey（torznab / cms:<id> / kazumi:<ruleName>）。
   *
   * 六期 B5：BT 种子为第一源——发现层桥可用时「种子检索」恒参与（不依赖 CMS/Kazumi
   * 是否配置），使用户在未导入任何片源时也能经索引器看片。
   *
   * 六期 B7：CMS/Kazumi 单元受 fx-sources 的弃用开关控制，默认关闭（旧片源降级）；
   * 关闭时只保留 Torznab 单元，hasLegacyUnit 自然为 false，纯 BT 场景不误触兜底。
   *
   * A7：产出后叠加注册表投影——按 registry.list() 的 priority 降序排列，
   * 并跳过 registry.enabled===false 的源。注册表缺席/未加载时原样返回（见 projectUnitsByRegistry）。
   */
  function collectSourceUnits() {
    var units = [];
    if (torznabBridge()) {
      units.push({
        kind: 'torznab', key: 'torznab', sourceName: '种子检索',
        ref: { kind: 'torznab', name: '种子检索' }
      });
    }
    var cmsList = (SFV.sources && SFV.sources.getEnabledSources) ? SFV.sources.getEnabledSources() : [];
    if (legacySourcesEnabled()) {
      cmsList.forEach(function (s) {
        units.push({ kind: 'cms', key: 'cms:' + s.id, sourceName: s.name, ref: s });
      });
      var kzRules = (SFV.kazumi && SFV.kazumi.getEnabledSearchRules) ? SFV.kazumi.getEnabledSearchRules() : [];
      kzRules.forEach(function (r) {
        units.push({ kind: 'kazumi', key: 'kazumi:' + r.name, sourceName: r.name, ref: r });
      });
    }
    return projectUnitsByRegistry(units);
  }

  /**
   * A7：某单元在注册表里的候选 id 列表。
   * CMS/drpy 单元沿用 'cms:<id>' 作为隔离键，而注册表对 drpy 源按 'drpy:<module>' 建索引，
   * 因此 drpy 单元需同时尝试两种键（顺序命中即用）。
   * D1：回退键口径与 source-registry.js:147 完全一致（`drpyModule || id`），
   * 不再对 id 做 slice(4)——无 module 时消除静默失配。
   */
  function registryIdsOfUnit(u) {
    var ids = [u.key];
    var ref = u.ref || {};
    if (u.kind === 'cms' && ref.type === 'drpy') {
      var alt = 'drpy:' + (ref.drpyModule || ref.id);
      if (ids.indexOf(alt) < 0) ids.push(alt);
    }
    return ids;
  }

  /**
   * A7：读取某源单元的注册表投影条目（只读）。
   * registry 未加载 / id 未登记 / 读取抛错一律返回 null（视为「无覆盖」，排序与过滤都退化）。
   */
  function registryEntryOf(key, ref) {
    var R = SFV.sourceRegistry;
    if (!R || typeof R.get !== 'function') return null;
    var ids = [key];
    if (ref && ref.type === 'drpy') {
      // D1：回退键与 source-registry.js:147 对齐（drpyModule || id），无 module 时也命中。
      var alt = 'drpy:' + (ref.drpyModule || ref.id);
      if (ids.indexOf(alt) < 0) ids.push(alt);
    }
    for (var i = 0; i < ids.length; i++) {
      try {
        var e = R.get(ids[i]);
        if (e) return e;
      } catch (err) { /* 注册表读取异常按缺席处理，绝不打断搜索 */ }
    }
    return null;
  }

  /**
   * A7：注册表投影接线（priority 降序 + enabled 过滤）。
   *
   * 退化红线：registry 未加载、list() 抛错或返回空数组时，**原样返回入参数组**
   * （同一引用、同一顺序），保证旧行为逐字节等价；此时也不过滤任何源。
   * 注册表非空时：按 list() 投影出的 priority 做**稳定**降序（同分保持单元原顺序，
   * 未登记单元按默认值参与），并跳过投影 enabled===false 的单元。
   */
  function projectUnitsByRegistry(units) {
    var R = SFV.sourceRegistry;
    if (!R || typeof R.list !== 'function') return units;
    var entries;
    try { entries = R.list(); } catch (e) { return units; }
    if (!Array.isArray(entries) || !entries.length) return units;
    var def = (R.DEFAULT_PRIORITY != null) ? R.DEFAULT_PRIORITY : 50;
    var unitByEntryId = {};
    units.forEach(function (u) {
      registryIdsOfUnit(u).forEach(function (id) { unitByEntryId[id] = u; });
    });
    var prioByKey = {};
    var disabledKeys = {};
    entries.forEach(function (e) {
      if (!e || !e.id) return;
      var u = unitByEntryId[e.id];
      if (!u) return;
      if (e.enabled === false) disabledKeys[u.key] = true; // A7：投影禁用 → 不参与搜索
      if (typeof e.priority === 'number') prioByKey[u.key] = e.priority;
    });
    var kept = [];
    units.forEach(function (u) {
      if (disabledKeys[u.key]) return;
      kept.push(u);
    });
    // 稳定排序：priority 降序；同分（含未登记，按默认值）保持原顺序
    return kept.map(function (u, i) {
      return { u: u, i: i, p: (prioByKey[u.key] != null) ? prioByKey[u.key] : def };
    }).sort(function (x, y) {
      return (y.p - x.p) || (x.i - y.i);
    }).map(function (x) { return x.u; });
  }

  /**
   * 画质事实标签（宁缺毋滥）：只喂候选自身字段（CMS title/remarks/playFrom 线路名、
   * Kazumi 搜索标题），无事实返回 null → 面板不渲染徽章。
   * A5：尺子仍在 SearchFilterCore，但其分辨率档/HDR/DV 证据已统一委托 SFV.qualityCore；
   * 集数语境（第N集）由 Core 同批守卫，本委托链与 Core/qualityCore 逐输入一致。
   */
  function qualityTagOf(text) {
    var C = SFV.SearchFilterCore;
    return (C && typeof C.qualityTagFromText === 'function') ? C.qualityTagFromText(text) : null;
  }

  /** 体积展示（MiB/GiB 制，与队列/设置口径一致；缺失返回 --）。 */
  function formatSizeText(n) {
    var v = Number(n);
    if (!isFinite(v) || v <= 0) return '--';
    if (v >= 1073741824) return (v / 1073741824).toFixed(1) + ' GiB';
    if (v >= 1048576) return (v / 1048576).toFixed(1) + ' MiB';
    if (v >= 1024) return Math.round(v / 1024) + ' KiB';
    return Math.round(v) + ' B';
  }

  /**
   * 六期 B5：Torznab 候选唯一键。优先归一 info-hash；无 hash 条目保留但用
   * 「标题+体积」稳定散列（同轮重查/增量去重不串号），下标仅作最终兜底防碰撞。
   */
  function btCandidateId(item, idx) {
    if (item.infoHash) return 'bt:' + String(item.infoHash).toLowerCase();
    var s = String(item.title || '') + '|' + (item.sizeBytes || 0);
    var h = 0;
    for (var k = 0; k < s.length; k++) { h = (h * 31 + s.charCodeAt(k)) | 0; }
    return 'bt:x:' + (h >>> 0).toString(36) + ':' + idx;
  }

  /**
   * Torznab 归一条目 → 面板候选。远端标题为不可信文本：全程 textContent 渲染（本仓红线）。
   * 只解析元数据（标题/体积/做种数/magnet），不做任何内容站导航。
   */
  function normalizeTorznabItem(u, it, idx) {
    if (!it || !it.title) return null;
    var subParts = [formatSizeText(it.sizeBytes)];
    if (typeof it.seeders === 'number' && isFinite(it.seeders)) subParts.push('做种 ' + it.seeders);
    if (typeof it.leechers === 'number' && isFinite(it.leechers)) subParts.push('下载 ' + it.leechers);
    return {
      id: btCandidateId(it, idx),
      label: String(it.title),
      sub: subParts.join(' · '),
      title: String(it.title),
      quality: qualityTagOf(it.title),
      kind: 'torznab', group: '种子检索', siteKind: 'torznab',
      isEmbed: false,
      sizeBytes: it.sizeBytes || 0,
      seeders: (typeof it.seeders === 'number') ? it.seeders : null,
      leechers: (typeof it.leechers === 'number') ? it.leechers : null,
      magnet: it.magnet || '',
      infoHash: it.infoHash || '',
      _ref: it,
      sourceKey: u.key
    };
  }

  /**
   * Torznab 固定错误码 → 面板提示（中文；码为固定英文串，不含 URL/密钥）。
   */
  function torznabErrorNote(code) {
    var map = {
      TORZNAB_UNAVAILABLE: '种子检索桥不可用（需桌面版并重启）',
      TORZNAB_NO_INDEXERS: '未启用索引器：请在「流式设置 → 种子索引器」配置后再试',
      TORZNAB_INVALID_QUERY: '搜索关键词无效',
      TORZNAB_RATE_LIMITED: '搜索过于频繁，请稍后再试',
      TORZNAB_RESPONSE_TOO_LARGE: '索引器响应过大，已中止',
      TORZNAB_SEARCH_FAILED: '种子检索失败，请检查索引器网络/密钥'
    };
    return map[String(code || '')] || ('种子检索失败（' + String(code || 'UNKNOWN') + '）');
  }

  /**
   * 把单源搜索到的 items 归一化为带 sourceKey 的扁平候选（形态对齐 buildCandidates 单源结果）。
   * 复用 SFV.detail.classifyCandidateEmbed 判定 isEmbed。
   */
  function normalizeUnitItems(u, items, view) {
    var out = [];
    (items || []).forEach(function (it) {
      if (u.kind === 'torznab') {
        var cn = normalizeTorznabItem(u, it, out.length);
        if (cn) out.push(cn);
      } else if (u.kind === 'cms') {
        var v = (it && it.variants && it.variants.length) ? it.variants[0] : it;
        if (!v) return;
        var c = {
          id: 'cms:' + (v.sourceId || '') + ':' + (v.vodId || ''),
          label: (v.sourceName || v.sourceId || 'CMS') + (v.remarks ? ' · ' + v.remarks : ''),
          sub: (it.title || '') + (it.year ? ' (' + it.year + ')' : ''),
          title: it.title || '',
          quality: qualityTagOf([it.title, v.remarks, v.playFrom].filter(Boolean).join(' ')),
          kind: 'cms', group: (v.sourceName || v.sourceId || 'CMS'),
          isEmbed: D.classifyCandidateEmbed({ kind: 'cms', _ref: v }), _ref: v,
          sourceKey: u.key
        };
        out.push(c);
      } else {
        var c2 = {
          id: 'kz:' + (it.ruleName || '') + ':' + (it.src || ''),
          label: (it.ruleName || 'Kazumi'),
          sub: it.title || (view && view.title) || '',
          title: it.title || (view && view.title) || '',
          // Kazumi 搜索结果只带标题（xpath 抽取），标题即唯一事实面
          quality: qualityTagOf(it.title),
          kind: 'kazumi', ruleName: it.ruleName || '', group: (it.ruleName || 'Kazumi'),
          isEmbed: D.classifyCandidateEmbed({ kind: 'kazumi', ruleName: it.ruleName, _ref: it }), _ref: it,
          sourceKey: u.key
        };
        out.push(c2);
      }
    });
    return out;
  }

  /**
   * 候选 → 解析剧集 → 单集直播 / 多集渲染选集区（对齐 hall.js playCandidate）。
   * 注意：此路径用于「首次选源」；播放器内热切换请走 switchPlaybackSource
   * （带失败回滚，不会把高亮提前写到未起播的源上）。
   */
  function playCandidate(c, view, sections) {
    if (!c) return;
    // Batch 3：本会话令牌。连点 A/B 时只有最后一次选择的回调可继续起播，
    // 先发的慢请求（CMS/Kazumi）回来时若已过期则整段丢弃。
    var myPick = ++pickSeq;
    var myIntent = ++playIntentSeq; // Batch 8：新意图使旧选择/回退/续播在途回调失效
    function stale() { return myPick !== pickSeq || myIntent !== playIntentSeq; }
    // 六期 B5：BT 候选不走 CMS/Kazumi 解析链，直接交闭环控制器
    //（入队 TorrServer → 取流 URL → mpv 起播；失败可在其面板内换源重试）。
    // 不写 playbackSession：BT 任务由独立播放层承载，与详情页「选集→片源」热切换语义隔离。
    if (c.kind === 'torznab') {
      var ctrl = SFV.torrentPlayback;
      if (!ctrl || typeof ctrl.start !== 'function') { toast('BT 播放模块未加载'); return; }
      var pool = (runState && Array.isArray(runState.candidates))
        ? runState.candidates.filter(function (x) { return x && x.kind === 'torznab'; })
        : [c];
      ctrl.start({ candidate: c, candidates: pool.length ? pool : [c], view: view });
      return;
    }
    // Batch 8：首次选源不再提前写 currentKey（原实现解析前即写高亮，失败无法回滚）。
    // 会话建立时 currentKey 置空；解析成功起播前才武装，由 confirmPlaybackSwitch 提交。
    var key = candKeyOf(c);
    var prevKey = null;
    if (!playbackSession || playbackSession.view !== view) {
      beginPlaybackSession(view, [c], null);
    } else {
      prevKey = playbackSession.currentKey;
    }
    function arm() { armPlaybackSwitch(key, prevKey, stale, '该源无法播放，已保持原片源'); }
    if (c.kind === 'kazumi') {
      var ref = c._ref;
      toast('正在解析 Kazumi 源…');
      if (!SFV.kazumi || !SFV.kazumi.getChapters) { toast('Kazumi 不可用'); return; }
      SFV.kazumi.getChapters(ref.ruleName, ref.src).then(function (res) {
        if (stale()) return; // 已被更新的选择取代，丢弃
        var plays = orderPlaysByQuality((res && res.plays) || [], { sourceKey: 'kazumi:' + (ref.ruleName || '') });
        var chosen = plays[0];
        var episodes = (chosen && chosen.episodes) || [];
        if (!episodes.length) { toast('该源无可播放剧集'); return; }
        var v2 = {
          key: 'kazumi:' + (ref.ruleName || '') + ':' + (ref.src || ''),
          title: (view && view.title) || ref.title || c.label,
          pic: (view && view.pic) || ref.pic || '',
          year: (view && view.year) || '',
          tmdbKey: (SFV.model && SFV.model.canonicalTrackKey) ? SFV.model.canonicalTrackKey(view) : null,
          source: { id: 'kazumi:' + (ref.ruleName || ''), name: ref.ruleName || 'Kazumi' },
          vodId: ref.src, isKazumi: true, ruleName: ref.ruleName
        };
        // 阶段3：多线路全部传入编排器（播放器侧线路切换），不再只在详情页禁用选集
        var ep0 = pickEpisode(episodes);
        if (!ep0 || !ep0.url) { toast('该源无可播放地址'); return; }
        if (!SFV.online || typeof SFV.online.playEpisode !== 'function') { failPlaybackSwitch('播放模块未就绪'); return; }
        arm();
        if (episodes.length === 1 && plays.length === 1) doPlayEpisode(v2, ep0, plays[0]);
        else SFV.online.playEpisode(v2, ep0, plays[0], { plays: plays, fromIndex: 0 });
      }).catch(function (e) { if (stale()) return; toast('Kazumi 解析失败：' + (e && e.message ? e.message : '')); });
    } else {
      var v = c._ref;
      toast('正在获取播放地址…');
      if (!SFV.sources || !SFV.sources.detail) { toast('CMS 不可用'); return; }
      SFV.sources.detail(v.sourceId, v.vodId).then(function (res) {
        if (stale()) return; // 已被更新的选择取代，丢弃
        if (!res || !res.ok || !res.plays || !res.plays.length) { toast('该源无播放地址'); return; }
        res.plays = orderPlaysByQuality(res.plays, { sourceKey: 'cms:' + (v.sourceId || '') });
        var v2 = {
          key: (v.sourceId || '?') + ':' + (v.vodId || ''),
          title: (view && view.title) || v.title || c.label,
          pic: (view && view.pic) || v.pic || '',
          year: (view && view.year) || v.year || '',
          tmdbKey: (SFV.model && SFV.model.canonicalTrackKey) ? SFV.model.canonicalTrackKey(view) : null,
          source: { id: v.sourceId, name: v.sourceName }, vodId: v.vodId
        };
        var play0 = res.plays[0];
        // 阶段3：多线路全部传入编排器（播放器侧线路切换）
        // 起播集改由 pickEpisode 挑选：跳过预告片/片花，优先「正片/高清/中字」
        var mainEp = pickEpisode(play0.episodes);
        if (!mainEp || !mainEp.url) { toast('该源无可播放地址'); return; }
        if (!SFV.online || typeof SFV.online.playEpisode !== 'function') { failPlaybackSwitch('播放模块未就绪'); return; }
        arm();
        if (play0.episodes.length === 1 && res.plays.length === 1) doPlayEpisode(v2, mainEp, play0);
        else SFV.online.playEpisode(v2, mainEp, play0, { plays: res.plays, fromIndex: 0 });
      }).catch(function (e) { if (stale()) return; toast('获取播放地址失败：' + (e && e.message ? e.message : '')); });
    }
  }

  /**
   * 0 候选回退：尝试详情自带源（CMS vodId / Kazumi rule），否则提示未找到。
   */
  function fallbackOwnSource(view, sections) {
    var title = (view && view.title) || '';
    // Batch 8：回退也是播放意图；期间用户若已选源/续播，旧回退回调不得覆盖新会话。
    var myIntent = ++playIntentSeq;
    if (D.isKazumiView(view) || (view && view.source && view.vodId != null)) {
      loadPlays(view).then(function (res) {
        if (myIntent !== playIntentSeq) return; // 已被更新的播放意图取代
        var ownSrcKey = (view.source && view.source.id)
          ? ((String(view.source.id).indexOf('kazumi:') === 0 ? '' : 'cms:') + view.source.id)
          : (view.key || '');
        var plays = orderPlaysByQuality((res && res.plays) || [], { sourceKey: ownSrcKey });
        view._plays = plays;
        if (!plays.length || !plays[0] || !plays[0].episodes || !plays[0].episodes.length) {
          toast('未找到「' + title + '」的可用播放源'); return;
        }
        // 自带回退也写入播放会话，播放器面板可标出当前片源
        var ownKey = view.source && view.source.id
          ? ((String(view.source.id).indexOf('kazumi:') === 0 ? '' : 'cms:') + view.source.id)
          : (view.key || '');
        beginPlaybackSession(view, [{
          id: ownKey || (view.key || 'own'),
          sourceKey: ownKey || (view.key || 'own'),
          label: (view.source && view.source.name) || title || '当前源',
          sub: title,
          kind: D.isKazumiView(view) ? 'kazumi' : 'cms',
          _ref: view
        }], ownKey || (view.key || 'own'));
        var play = plays[0];
        // 阶段3：多线路全部传入编排器（播放器侧线路切换）
        // 起播集改由 pickEpisode 挑选：跳过预告片/片花，优先「正片/高清/中字」
        var mainEp2 = pickEpisode(play.episodes);
        if (play.episodes.length === 1 && plays.length === 1) doPlayEpisode(view, mainEp2, play);
        else SFV.online.playEpisode(view, mainEp2, play, { plays: plays, fromIndex: 0 });
      }).catch(function () {
        if (myIntent !== playIntentSeq) return;
        toast('未找到「' + title + '」的可用播放源');
      });
    } else {
      toast('未找到「' + title + '」的可用播放源');
    }
  }

  // ---------------------------------------------------------------- 质量增强接入（A3/A4）
  /**
   * A4：探测证据回填后的展示层钩子——让行内徽章从文本档升级为实测档、并联动筛选条/排序。
   * stale 版本守卫已在 candidate-enrich 会话内完成（非 stale 才回调），此处不重复实现；
   * 面板未打开时 sourcePicker.refresh() 内部空转，逐条回调失败也不得影响探测与起播。
   * 注册点见 searchAndPick 入口的 setDefaultItemListener（默认会话零参创建，形态保持不变）。
   */
  function notifyEnrichItem() {
    if (SFV.sourcePicker && typeof SFV.sourcePicker.refresh === 'function') {
      try { SFV.sourcePicker.refresh(); } catch (e) { /* 重渲染失败不影响主链路 */ }
    }
  }

  // ---------------------------------------------------------------- 画质评级
  // 按片源"线路名(from)"/"集名"中的常见画质关键词从高到低打分，用于片源热切换排序。
  // 返回整数分 (0~100)，分值越高画质越优；无关键词时返回中性分 50。
  // 2026-10-06：词表收编进 SearchFilterCore.qualityScoreFromText（与面板画质标签
  // qualityTagFromText 同文件共口径）；本函数纯委托，首条命中/中性 50 行为不变。
  // 2026-12-06（A5）：Core 侧已并入 1440P / 2K 档并同修「第N集」集数守卫，
  // 本委托链与 qualityCore 的文本档位推断保持同一入口、同一结果。
  function scoreFromLabel(label) {
    if (SFV.SearchFilterCore && typeof SFV.SearchFilterCore.qualityScoreFromText === 'function') {
      return SFV.SearchFilterCore.qualityScoreFromText(label);
    }
    return label ? 50 : 50; // Core 缺席时保持中性分语义（排序不受影响）
  }
  /**
   * D1：按次排序的注册表快照（id→entry 映射），供一次排序内所有 play 复用。
   * 原实现每条 play 经 registryEntryOf → R.get → findRawEntry → collectRaw 全量采集；
   * 多线路（10+ 条）×多源时放大明显。快照缺位（registry 未加载 / list() 抛错 / 空表）
   * 返回 null，调用方回落逐条 get，结果与现状一致。
   */
  function registrySnapshotMap() {
    var R = SFV.sourceRegistry;
    if (!R || typeof R.list !== 'function') return null;
    var entries;
    try { entries = R.list(); } catch (e) { return null; }
    if (!Array.isArray(entries) || !entries.length) return null;
    var map = Object.create(null);
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      if (e && e.id) map[e.id] = e;
    }
    return map;
  }

  /** D1：从快照 Map 按 [key, drpy 别名] 顺序取条目（键序与 registryEntryOf 完全一致）。 */
  function lookupEntryFromMap(map, key, ref) {
    if (!map || !key) return null;
    var ids = [key];
    if (ref && ref.type === 'drpy') {
      var alt = 'drpy:' + (ref.drpyModule || ref.id);
      if (ids.indexOf(alt) < 0) ids.push(alt);
    }
    for (var i = 0; i < ids.length; i++) {
      if (map[ids[i]]) return map[ids[i]];
    }
    return null;
  }

  /**
   * A7：解析某条 play 的「显式来源优先级」。
   * 返回 null 表示无显式覆盖（注册表缺席 / id 未登记 / priority 等于默认值 50），
   * 此时排序必须与现状逐字节一致。
   * 取值优先级：play.sourcePriority（跨源合并调用时逐条携带）> opts.priority（调用方显式给出）
   *            > 注册表按 play.sourceKey / opts.sourceKey 查表。
   * D1：可选第三参 regMap（registrySnapshotMap 产物）复用快照；缺省仍逐条查表。
   */
  function explicitSourcePriority(p, opts, regMap) {
    var def = (SFV.sourceRegistry && SFV.sourceRegistry.DEFAULT_PRIORITY != null)
      ? SFV.sourceRegistry.DEFAULT_PRIORITY : 50;
    var v = (p && typeof p === 'object' && typeof p.sourcePriority === 'number') ? p.sourcePriority
      : (opts && typeof opts.priority === 'number' ? opts.priority : null);
    if (v != null) return v === def ? null : v;
    var key = (p && p.sourceKey) || (opts && opts.sourceKey) || null;
    if (!key) return null;
    var e = regMap ? lookupEntryFromMap(regMap, key, (p && p.sourceRef) || null)
      : registryEntryOf(key, (p && p.sourceRef) || null);
    if (!e || typeof e.priority !== 'number') return null;
    return e.priority === def ? null : e.priority;
  }

  // 对 plays 列表（多线路）按画质评分降序排列，返回排序后的副本。
  // A7：可选第二维「来源优先级」（仅显式覆盖时生效）——见 explicitSourcePriority。
  // 无显式覆盖时比较器与既有实现完全一致（score desc + 稳定次序），输出逐字节相同。
  // D1：整次排序只取一次注册表 list() 快照（registrySnapshotMap）复用；
  //     drpy 线路别名需 play.sourceRef 才能命中，而 plays 通常不携带该字段，
  //     此时只能按 play.sourceKey / opts.sourceKey 直查——与现状一致，不臆造别名。
  function sortPlaysByQuality(plays, opts) {
    if (!plays || plays.length <= 1) return plays || [];
    var regMap = registrySnapshotMap();
    var indexed = plays.map(function (p, i) {
      return { play: p, fromIndex: i, score: scoreFromLabel(p.from), priority: explicitSourcePriority(p, opts, regMap) };
    });
    var usePriority = indexed.some(function (x) { return x.priority != null; });
    var def = (SFV.sourceRegistry && SFV.sourceRegistry.DEFAULT_PRIORITY != null)
      ? SFV.sourceRegistry.DEFAULT_PRIORITY : 50;
    indexed.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score; // 维度一：画质分降序（既有）
      if (usePriority) {                                  // 维度二：来源优先级降序（A7，仅显式覆盖）
        var pa = a.priority == null ? def : a.priority;
        var pb = b.priority == null ? def : b.priority;
        if (pb !== pa) return pb - pa;
      }
      return 0; // 同分保持原顺序（依赖稳定排序）
    });
    return indexed.map(function (x) { return { play: x.play, fromIndex: x.fromIndex, score: x.score }; });
  }

  // 按画质重排 plays（返回新数组，同分保持原顺序）。
  // 2026-11-15：555dy 系详情页常有 10+ 条线路（HD中字/正片/蓝光…），此前默认固定取
  // plays[0]（站方顺序），用户先看到的往往不是最高画质。此处仅在取得 plays 后重排，
  // 让 plays[0] 即最优线路，下游起播/面板/热切换顺序完全一致（不改数据源）。
  // A7：透传 opts（{ sourceKey } / { priority }）给 sortPlaysByQuality。
  function orderPlaysByQuality(plays, opts) {
    if (!plays || plays.length <= 1) return plays || [];
    return sortPlaysByQuality(plays, opts).map(function (x) { return x.play; });
  }

  // ---------------------------------------------------------------- 续播候选池
  // 续播（历史/接着看）起播时也必须写入完整候选池，否则播放器「选集→片源」
  // 面板只有当前一个源、无法热切换（2026-09-30 修复）。

  /**
   * 续播池标题召回口径：与 fallbackSearch 原始规则同构（全等/前缀互含），
   * 但两侧先过 cleanTitleForAgg 清洗——「你的名字 (2016)」与「你的名字。」归一同键；
   * 子串噪声的最终排除由面板 candidatesForPanel 的严格匹配分支负责（与详情页路径同分层）。
   */
  function resumeTitleMatched(itemTitle, query) {
    var q = String(query || '').trim();
    if (!q) return true;
    if (SFV.SearchFilterCore && typeof SFV.SearchFilterCore.cleanTitleForAgg === 'function') {
      var cq = SFV.SearchFilterCore.cleanTitleForAgg(q);
      var ct = SFV.SearchFilterCore.cleanTitleForAgg(itemTitle);
      if (!cq || !ct) return false;
      return ct === cq || ct.indexOf(cq) === 0 || cq.indexOf(ct) === 0;
    }
    var norm = function (s) { return String(s || '').trim().toLowerCase().replace(/[。．.\s]+$/g, ''); };
    var nq = norm(q), nt = norm(itemTitle);
    return !!nt && (nt === nq || nt.indexOf(nq) === 0 || nq.indexOf(nt) === 0);
  }

  /**
   * 单源单元搜索结果 → 标准候选（cms 键=cms:<sourceId>:<vodId>，kazumi 键=kz:<rule>:<src>，
   * 形态对齐 normalizeUnitItems，供面板直接热切换）。
   */
  function resumeCandidatesFromItems(u, items, title) {
    var kind = (u && u.kind) || 'cms';
    var out = [];
    var seen = {};
    (items || []).forEach(function (it) {
      if (!it || !it.title) return;
      if (!resumeTitleMatched(it.title, title)) return;
      var c;
      if (kind === 'kazumi') {
        var ruleName = it.ruleName || (u.ref && u.ref.name) || '';
        if (!it.src) return;
        c = {
          id: 'kz:' + ruleName + ':' + it.src,
          label: ruleName || 'Kazumi',
          sub: (it.title || '') + (it.year ? ' (' + it.year + ')' : ''),
          title: it.title || '',
          quality: qualityTagOf(it.title),
          kind: 'kazumi', ruleName: ruleName, group: ruleName || 'Kazumi',
          isEmbed: D.classifyCandidateEmbed({ kind: 'kazumi', ruleName: ruleName, _ref: it }),
          _ref: it,
          sourceKey: 'kazumi:' + ruleName
        };
      } else {
        var v = (it.variants && it.variants.length) ? it.variants[0] : it;
        if (!v || !v.sourceId || v.vodId == null || v.vodId === '') return;
        c = {
          id: 'cms:' + v.sourceId + ':' + v.vodId,
          label: (v.sourceName || v.sourceId || 'CMS'),
          sub: (it.title || '') + (it.year ? ' (' + it.year + ')' : ''),
          title: it.title || '',
          quality: qualityTagOf([it.title, v.remarks, v.playFrom].filter(Boolean).join(' ')),
          kind: 'cms', group: (v.sourceName || v.sourceId || 'CMS'),
          isEmbed: D.classifyCandidateEmbed({ kind: 'cms', _ref: v }),
          _ref: { sourceId: v.sourceId, vodId: v.vodId, sourceName: v.sourceName || '' },
          sourceKey: 'cms:' + v.sourceId
        };
      }
      if (seen[c.id]) return;
      seen[c.id] = 1;
      out.push(c);
    });
    return out;
  }

  /** 当前在播源 → 与池内同构的候选（id 含 vodId，保证与搜索候选去重/高亮口径一致）。 */
  function buildResumeCandidate(v2, title) {
    var sid = (v2.source && v2.source.id) || '';
    var id = sid ? ('cms:' + sid + ':' + (v2.vodId != null ? v2.vodId : '')) : (v2.key || 'resume');
    return {
      id: id,
      sourceKey: sid ? ('cms:' + sid) : id,
      label: (v2.source && v2.source.name) || title || '当前源',
      sub: title || (v2.title || ''),
      title: title || v2.title || '',
      kind: 'cms',
      group: (v2.source && v2.source.name) || 'CMS',
      isEmbed: D.classifyCandidateEmbed({ kind: 'cms', _ref: v2 }),
      _ref: { sourceId: sid, vodId: v2.vodId, sourceName: v2.source && v2.source.name }
    };
  }

  function mergeResumeCandidates(primary, extra) {
    var out = [];
    var seen = {};
    [].concat(primary || [], extra || []).forEach(function (c) {
      var key = candKeyOf(c);
      if (!key || seen[key]) return;
      seen[key] = 1;
      out.push(c);
    });
    return out;
  }

  /**
   * 全单元补池搜索（与详情页弹窗同一 collectSourceUnits 单元集）：
   * CMS 逐源 + Kazumi 逐规则并发，单源失败/超时不影响其余源入池。
   * opts.skipCms：兜底路径已有 CMS 聚合搜索结果时，只补搜 Kazumi，杜绝重复打 CMS。
   */
  function resumeSearchPool(title, opts) {
    opts = opts || {};
    var units = collectSourceUnits();
    if (opts.skipCms) units = units.filter(function (u) { return u.kind !== 'cms'; });
    // 六期 B5：续播池只服务 CMS/Kazumi 既有链；BT 候选的续播走详情页候选面板（本批不并轨）。
    units = units.filter(function (u) { return u.kind !== 'torznab'; });
    if (!units.length) return Promise.resolve([]);
    var jobs = units.map(function (u) {
      var p;
      if (u.kind === 'cms') {
        p = (SFV.sources && typeof SFV.sources.search === 'function')
          ? SFV.sources.search(title, { sources: [u.ref], pg: 1, timeout: 12000 })
          : Promise.resolve(null);
      } else {
        p = (SFV.kazumi && typeof SFV.kazumi.searchRule === 'function')
          ? SFV.kazumi.searchRule(u.ref.name, title)
          : Promise.resolve(null);
      }
      return Promise.resolve(p)
        .then(function (res) { return resumeCandidatesFromItems(u, res && res.items, title); })
        .catch(function () { return []; });
    });
    return Promise.all(jobs).then(function (lists) {
      return mergeResumeCandidates([], [].concat.apply([], lists));
    });
  }

  /**
   * 起播后后台补池：结果到达即增量并入会话候选池。
   * 不挡起播；会话已换代（切片/切换起播）则整段丢弃；失败静默保持现状。
   */
  function augmentResumeSession(v2, title, opts) {
    var sess = playbackSession;
    if (!sess || sess.view !== v2) return;
    resumeSearchPool(title, opts).then(function (pool) {
      if (!playbackSession || playbackSession !== sess) return;
      if (pool.length) sess.candidates = mergeResumeCandidates(sess.candidates, pool);
    });
  }

  // ---------------------------------------------------------------- 智能恢复播放
  // 供「历史记录 / 接着看」点击调用：跳过详情页，直接起播。
  // 策略：
  //   1) 若历史记录中保存了 lastSourceId + lastVodId，先用该片源试加载播放列表；
  //   2) 若自带源不可用（失效/无播放列表），跨源搜索同名影片，按画质（BD/4K/1080P/720P...）
  //      从优到劣排序后逐个尝试，首个有播放列表即起播并回写"最近片源"供下次直用；
  //   3) 若全部失败，提示未找到。
  // 进度恢复：优先使用 SFV.model.getProgress(key) 中的 position；无则回退 0。
  function smartResumePlay(rec) {
    if (!rec) return;
    var title = (rec.title || '').trim();
    if (!title) { toast('该记录缺少标题，无法续播'); return; }
    // Batch 8：续播也是播放意图；连点两条历史时，先发的慢阶段不得覆盖后一次起播。
    var myIntent = ++playIntentSeq;
    // lastVodId 有效判定：排除 null/undefined/空字符串；vodId=0 视为有效（CMS id 从 1 开始，但防御性兼容）
    function hasVodId(v) { return v != null && v !== ''; }
    // 统一起播函数：拿到 plays 后再决定起播集
    var startPlay = function (v2, plays, fromIndex, poolCandidates) {
      if (myIntent !== playIntentSeq) return; // 已被更新的播放意图取代
      if (!plays || !plays.length || !plays[fromIndex] || !plays[fromIndex].episodes || !plays[fromIndex].episodes.length) {
        toast('未找到「' + title + '」的可用播放源');
        return;
      }
      var target = plays[fromIndex];
      var ep = pickEpisode(target.episodes);
      // 获取历史进度
      var pos = 0;
      if (SFV.model && typeof SFV.model.getProgress === 'function' && rec.key) {
        var p = SFV.model.getProgress(rec.key);
        if (p && typeof p.position === 'number') pos = p.position;
      }
      // 标记 lastPlaySource，使下次点击可直用此源
      if (SFV.watchHistory && typeof SFV.watchHistory.update === 'function') {
        SFV.watchHistory.update(rec.key, {
          lastSourceId: v2.source.id,
          lastVodId: v2.vodId,
          lastSourceName: v2.source.name || '',
          lastPlayFromIndex: fromIndex,
          lastPlayEpisodeIndex: ep.index,
        });
      }
      // 续播也写入播放会话：候选池=在播源+本轮搜索到的全部同名候选，
      // 播放器「选集」面板据此列出全部片源并标出正在播放的那一个
      var currentCand = buildResumeCandidate(v2, title);
      beginPlaybackSession(v2, mergeResumeCandidates([currentCand], poolCandidates), currentCand.id);
      // 后台补齐全单元候选（CMS+Kazumi）；兜底路径已含 CMS 聚合结果，只补搜 Kazumi
      augmentResumeSession(v2, title, poolCandidates ? { skipCms: true } : {});
      if (plays.length === 1 && target.episodes.length === 1) {
        doPlayEpisode(v2, ep, target);
      } else {
        SFV.online.playEpisode(v2, ep, target, { plays: plays, fromIndex: fromIndex });
      }
      // 续播进度恢复：监听 videoEl 元数据加载完成后跳转（open → src → loadedmetadata → currentTime）
      if (pos > 0 && SFV.player && typeof SFV.player.getVideoEl === 'function') {
        var vEl = SFV.player.getVideoEl();
        if (vEl) {
          var done = false;
          var doSeek = function () {
            if (done) return;
            try {
              if (vEl.duration && vEl.duration > 0) {
                vEl.currentTime = Math.min(pos, vEl.duration - 1);
                done = true;
              }
            } catch (e) {}
          };
          vEl.addEventListener('loadedmetadata', doSeek, { once: true });
          vEl.addEventListener('loadeddata', doSeek, { once: true });
          // 兜底：200ms 轮询一次，最长等 8s
          var pollCnt = 0;
          var poll = setInterval(function () {
            pollCnt++;
            if (done || pollCnt > 40) { clearInterval(poll); return; }
            doSeek();
          }, 200);
        }
      }
    };

    // 1) 优先用 history 自带源试播
    var useLast = rec.lastSourceId && hasVodId(rec.lastVodId);
    var tryLastSource = function (cb) {
      if (!useLast) { cb(false); return; }
      var src = (SFV.sources && typeof SFV.sources.getSources === 'function')
        ? SFV.sources.getSources().filter(function (s) { return s.id === rec.lastSourceId; })[0]
        : null;
      if (!src) { cb(false); return; }
      SFV.sources.detail(src, rec.lastVodId).then(function (res) {
        if (myIntent !== playIntentSeq) return; // 已被更新的续播意图取代
        if (!res || !res.ok || !res.plays || !res.plays.length) { cb(false); return; }
        var sorted = sortPlaysByQuality(res.plays, { sourceKey: 'cms:' + (src.id || '') });
        var target = sorted[0];
        var fromIndex = target.fromIndex;
        var v2 = {
          key: (src.id || '?') + ':' + rec.lastVodId,
          title: title,
          pic: rec.img || rec.pic || '',
          year: rec.year || '',
          source: { id: src.id, name: src.name || '' },
          vodId: rec.lastVodId,
          _origin: rec._origin
        };
        startPlay(v2, res.plays, fromIndex);
        cb(true);
      }).catch(function () { if (myIntent === playIntentSeq) cb(false); });
    };

    // 2) 跨源搜索同片作为兜底
    var fallbackSearch = function () {
      if (myIntent !== playIntentSeq) return; // 已被更新的播放意图取代
      var enabled = (SFV.sources && typeof SFV.sources.getEnabledSources === 'function')
        ? SFV.sources.getEnabledSources() : [];
      if (!enabled.length) { toast('未配置任何播放源，无法续播'); return; }
      toast('正在查找「' + title + '」的可用片源…');
      SFV.sources.search(title, { sources: enabled, pg: 1, timeout: 12000 }).then(function (sres) {
        if (myIntent !== playIntentSeq) return;
        if (!sres || !sres.items || !sres.items.length) {
          toast('未找到「' + title + '」的可用播放源');
          return;
        }
        // 按标题匹配召回候选（精确或前缀匹配优先，否则保留首个）
        var candidates = [];
        var inTitle = title.trim().toLowerCase();
        for (var i = 0; i < sres.items.length; i++) {
          var it = sres.items[i];
          if (!it || !it.title) continue;
          var t = it.title.trim().toLowerCase();
          if (t === inTitle || t.indexOf(inTitle) === 0 || inTitle.indexOf(t) === 0) {
            candidates.push(it);
          }
        }
        if (!candidates.length) candidates = sres.items.slice(0, 1);
        // 全部同名候选转标准候选池：首个可播候选起播时也把其余候选写入会话，
        // 供播放器「选集→片源」热切换（修复池内只有当前 1 源）
        var poolCandidates = resumeCandidatesFromItems({ kind: 'cms' }, candidates, title);
        // 串行尝试每个候选，首个有播放列表即起播（避免并发风暴）
        var q = candidates.slice();
        function next() {
          if (myIntent !== playIntentSeq) return; // 已被更新的播放意图取代
          if (!q.length) {
            toast('未找到「' + title + '」的可用播放源');
            return;
          }
          var cand = q.shift();
          var variant = (cand.variants && cand.variants.length) ? cand.variants[0] : cand;
          if (!variant.sourceId || variant.vodId == null) { next(); return; }
          SFV.sources.detail(variant.sourceId, variant.vodId).then(function (dres) {
            if (myIntent !== playIntentSeq) return;
            if (!dres || !dres.ok || !dres.plays || !dres.plays.length) { next(); return; }
            var sorted = sortPlaysByQuality(dres.plays, { sourceKey: 'cms:' + (variant.sourceId || '') });
            var target = sorted[0];
            var fromIndex = target.fromIndex;
            var v2 = {
              key: (variant.sourceId || '?') + ':' + (variant.vodId || ''),
              title: cand.title || title,
              pic: rec.img || rec.pic || '',
              year: rec.year || '',
              source: { id: variant.sourceId, name: variant.sourceName || variant.sourceId || '' },
              vodId: variant.vodId,
              _origin: rec._origin
            };
            startPlay(v2, dres.plays, fromIndex, poolCandidates);
          }).catch(function () { next(); });
        }
        next();
      }).catch(function () {
        toast('搜索「' + title + '」失败');
      });
    };

    // 执行：先试自带源，失败再跨源搜索
    tryLastSource(function (ok) {
      if (!ok) fallbackSearch();
    });
  }

  SFV.detailSource = {
    searchAndPick: searchAndPick,
    retrySource: retrySource,
    searchSourceWithKeyword: searchSourceWithKeyword,
    getCaptchaCtx: getCaptchaCtx,
    loadPlays: loadPlays,
    renderEpisodeSection: renderEpisodeSection,
    doPlayEpisode: doPlayEpisode,
    playCandidate: playCandidate,
    fallbackOwnSource: fallbackOwnSource,
    onPlayClick: onPlayClick,
    smartResumePlay: smartResumePlay,
    sortPlaysByQuality: sortPlaysByQuality,
    beginPlaybackSession: beginPlaybackSession,
    getPlaybackSession: getPlaybackSession,
    getRunStateCandidates: getRunStateCandidates,
    markPlaybackSource: markPlaybackSource,
    clearPlaybackSession: clearPlaybackSession,
    candidatesForPanel: candidatesForPanel,
    switchPlaybackSource: switchPlaybackSource,
    isSwitchActive: isSwitchActive,
    confirmPlaybackSwitch: confirmPlaybackSwitch,
    failPlaybackSwitch: failPlaybackSwitch,
    candKeyOf: candKeyOf,
    // B7：vm 单测入口（只读探针，不影响运行路径）。
    _test: {
      collectSourceUnits: collectSourceUnits,
      legacySourcesEnabled: legacySourcesEnabled,
      LEGACY_SOURCES_STORE_KEY: LEGACY_SOURCES_STORE_KEY
    }
  };
})(typeof window !== 'undefined' ? window : this);
