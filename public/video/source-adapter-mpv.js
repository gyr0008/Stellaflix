/*
 * 在线规则源 mpv 实验内核（方案 B / 计划 Task 6）——默认关，A/B 数据收集器。
 *
 * 对齐 Kazumi 2.3.9：裸 URL + 规则声明的 UA/Referer 直喂 mpv，绕开 hls.js 事件管线
 * 与 /api/proxy 数据面（取证：Kazumi video_controller.dart:633-639 把
 * currentPlugin.userAgent / referer 注入 Media(httpHeaders:)，libmpv 请求时带上，
 * 不经任何 HTTP 代理 —— 这是它不触发 CDN 防盗链 403 的根本原因）。
 *
 * 与计划骨架的差异（按真实桥修正，2026-11-08 实读 desktop/mpv-controller.js）：
 *   1) 真实桥无 b.mpv.create({}) 单独建 player：player.createOverlay({url,title,x,y,width,height})
 *      一步完成 createPlayer + 建 overlay 窗，返回 {ok,data:{overlayId,playerId,hwnd}}。
 *   2) opts.url 若传入会在 mpv 启动时立即 loadfile；http-header-fields 必须【先于 loadfile】
 *      设置才生效，故此处 createOverlay 传空 url → setProperty 设头 → command(['loadfile',url])。
 *   3) exclusive 默认 true（mpv-controller.js:166）：新建 mpv 会 destroyAllPlayers 杀掉汇联本地
 *      播放。实验期这是预期内的（A/B 不并发），但 close 必须干净回收，避免残留。
 *
 * 真实桥方法实名（desktop/preload-video.js:51-63）：
 *   player.createOverlay(opts) / destroyOverlay(playerId) / setBounds(playerId, rect) /
 *   command(id, cmdArr) / getProperty(id, name) / setProperty(id, name, value) /
 *   seek(id, sec) / stopAndClean(id) / onEvent(id, event, cb) → 返回退订函数。
 *   失败控件调用以 {ok:false,error} resolve（非 reject），成功为 {ok:true,data}。
 *
 * 开关：localStorage['sfv-online-kernel'] === 'mpv'（DevTools 开启，默认关）。
 */
(function (root, factory) {
  'use strict';
  var api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else {
    // 项目全局名是 window.StellaflixVideo（不是 window.SFV）；必须容错创建，
    // 否则在 bundle 里本文件先于 state.js 加载时 root.StellaflixVideo 为 undefined →
    // 抛 TypeError 中断整个 bundle，后续模块（online-shared/online 等）全不加载。
    var ns = (root.StellaflixVideo = root.StellaflixVideo || {});
    ns.sourceAdapterMpv = api;
  }
})(typeof window !== 'undefined' ? window : globalThis, function (global) {
  'use strict';
  var SFV = (global.StellaflixVideo = global.StellaflixVideo || {});
  if (SFV.sourceAdapterMpv) return SFV.sourceAdapterMpv; // 幂等守卫

  // 日志用 URL 摘要（复用 source-adapter-core 约定；缺席时退回截断，绝不整串打印签名 URL）
  function safeUrlSummary(u) {
    if (SFV.sourceAdapterCore && typeof SFV.sourceAdapterCore.urlSummary === 'function') {
      return SFV.sourceAdapterCore.urlSummary(u);
    }
    return String(u == null ? '' : u).slice(0, 120);
  }
  // 只取 http-header-fields 的键名，值可能含鉴权信息，不落日志；
  // 分号出现在值里时产生的无冒号残片直接丢弃，避免漏出值片段。
  function safeHeaderNames(headers) {
    if (!headers) return '';
    return String(headers).split(';').map(function (h) {
      var i = h.indexOf(':');
      return i >= 0 ? h.slice(0, i).trim() : '';
    }).filter(Boolean).join(',');
  }

  var SWITCH_KEY = 'sfv-online-kernel';
  // A/B 采集（2026-11-15）：在线 mpv 内核 vs hls.js 对照数据（见 abReport）
  var AB_KEY = 'sfv-online-kernel-ab';
  var AB_MAX = 200;
  var DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
  // mpv 启动参数：与 desktop/mpv-controller.js 既有参数保持一致的缓存/seek 策略，
  // 另加 --no-config 避免读到用户机器上的全局 mpv.conf 干扰实验可重复性。
  var EXTRA_ARGS = [
    '--no-config',
    '--demuxer-max-bytes=128MiB',
    '--demuxer-readahead-secs=20',
    '--cache-pause=yes',
    '--cache-pause-initial=yes',
  ];

  function enabled() {
    try { return global.localStorage && global.localStorage.getItem(SWITCH_KEY) === 'mpv'; }
    catch (e) { return false; }
  }

  // 剥掉 bridge 可能包过的 /api/proxy?url=（含 sfvReferer/sfvUA 尾巴）→ 还原真实直链。
  // mpv 直连不需要代理层：头由 http-header-fields 自己带，代理反而引入 403 面。
  function stripProxyLayer(u) {
    var s = String(u || '');
    var m = /[?&]url=([^&]+)/.exec(s);
    if (m && /^\/api\/proxy/i.test(s)) {
      try { return decodeURIComponent(m[1]); } catch (e) { return s; }
    }
    return s;
  }

  // ---- A/B 采集：每次在线起播记一条（engine / 成功 / 起播耗时 / 失败原因）----
  // 写 localStorage（上限 AB_MAX 条），SFV.sourceAdapterMpv.abReport() 出聚合。
  // hls 侧在 source-adapter-hls.js 委托同一函数，保证两侧口径一致。
  function abRead() {
    try {
      var raw = global.localStorage && global.localStorage.getItem(AB_KEY);
      var arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch (e) { return []; }
  }
  function abRecord(engine, ok, ms, note) {
    try {
      var arr = abRead();
      arr.push({
        t: Date.now(), engine: engine, ok: !!ok,
        ms: (typeof ms === 'number' ? ms : null),
        note: note ? String(note).slice(0, 120) : ''
      });
      while (arr.length > AB_MAX) arr.shift();
      global.localStorage.setItem(AB_KEY, JSON.stringify(arr));
    } catch (e) {}
  }
  function abMedian(nums) {
    var a = nums.filter(function (n) { return typeof n === 'number' && n >= 0; })
      .sort(function (x, y) { return x - y; });
    if (!a.length) return null;
    var m = Math.floor(a.length / 2);
    return a.length % 2 ? a[m] : Math.round((a[m - 1] + a[m]) / 2);
  }
  function abReport() {
    var arr = abRead();
    var out = { total: arr.length, engines: {} };
    ['hls', 'mpv'].forEach(function (eng) {
      var rows = arr.filter(function (r) { return r.engine === eng; });
      var okRows = rows.filter(function (r) { return r.ok; });
      out.engines[eng] = {
        count: rows.length,
        ok: okRows.length,
        rate: rows.length ? Math.round((okRows.length / rows.length) * 1000) / 10 : null,
        medianMs: abMedian(okRows.map(function (r) { return r.ms; }))
      };
    });
    return out;
  }

  // ---- 资产自检与开关引导（在线 mpv 内核可切换前置）----
  function assetInfoAsync() {
    var p = global.stellaflixVideo && global.stellaflixVideo.player;
    if (!p || typeof p.assetInfo !== 'function') return Promise.resolve(null);
    return Promise.resolve(p.assetInfo()).catch(function () { return null; });
  }
  function missingHint(info) {
    var missing = (info && info.missing) || ['mpv.exe', 'mpv-1.dll'];
    var c = (info && info.candidates) || {};
    var lines = ['[SFV-MPV-ONLINE] 在线 mpv 内核缺少资产: ' + missing.join(', ')];
    if (c.mpvExe) lines.push('  mpv.exe   候选: ' + c.mpvExe.join('  |  '));
    if (c.mpvDll) lines.push('  mpv-1.dll 候选: ' + c.mpvDll.join('  |  '));
    lines.push('  放入后重启应用；DevTools 执行 SFV.sourceAdapterMpv.enable() 开启 / disable() 关闭');
    return lines.join('\n');
  }
  function enable() {
    try { global.localStorage.setItem(SWITCH_KEY, 'mpv'); } catch (e) {}
    console.log('[SFV-MPV-ONLINE] 已开启（下次起播生效）。资产自检:');
    assetInfoAsync().then(function (info) {
      if (!info) { console.warn('  资产自检不可用（非 Electron 运行环境？）'); return; }
      console.log(info.missing.length ? missingHint(info) : '  资产就绪: ' + info.exe);
    });
    return true;
  }
  function disable() {
    try { global.localStorage.removeItem(SWITCH_KEY); } catch (e) {}
    console.log('[SFV-MPV-ONLINE] 已关闭，回到 hls.js 路径');
    return true;
  }

  // 规则声明的 referer/userAgent → mpv http-header-fields 串（"Key: Value;Key: Value"）。
  // 规则没声明 referer 时回退目标 origin（多数 CDN 接受同源 referer）；没声明 UA 时用通用 UA。
  function ruleHeaders(rule, targetUrl) {
    var ref = (rule && rule.referer) || '';
    if (!ref) {
      try { ref = new URL(String(targetUrl)).origin + '/'; } catch (e) { ref = ''; }
    }
    var ua = (rule && (rule.userAgent || rule.ua)) || DEFAULT_UA;
    var origin = '';
    try { origin = new URL(String(targetUrl)).origin; } catch (e) { origin = ''; }
    var parts = [];
    if (ua) parts.push('User-Agent: ' + ua);
    if (ref) parts.push('Referer: ' + ref);
    if (origin) parts.push('Origin: ' + origin);
    return parts;
  }

  var session = null; // { playerId, overlayId, offEvents:[], ro, container }
  // open 代次：createOverlay IPC 在途时用户关闭播放器或又发起新起播，
  // 旧续段必须能识别自己已失效，避免幽灵会话/overlay（Batch 7 reviewer 返修）。
  var openSeq = 0;

  function noop() {}

  // 事件订阅（对齐 huilian-player-bar.js:123-131：onEvent 返回退订函数，存入 subs 统一清理）
  function subscribe(player, playerId, event, handler) {
    if (!player || typeof player.onEvent !== 'function') return noop;
    var off = player.onEvent(playerId, event, handler);
    return typeof off === 'function' ? off : noop;
  }

  /**
   * 起播：createOverlay → setProperty(http-header-fields) → command(loadfile)。
   * @param {function():{x,y,width,height}} getRect 视频容器矩形（视口 CSS px）
   * @param {string} rawUrl 已解析的媒体地址（可能是裸链或 /api/proxy 包装串）
   * @param {Object} meta { rule, title }
   * @returns {Promise<boolean>} true=mpv 已接管；false=回退 hls 路径
   */
  function open(getRect, rawUrl, meta) {
    meta = meta || {};
    var t0 = Date.now();
    var player = global.stellaflixVideo && global.stellaflixVideo.player;
    if (!player || typeof player.createOverlay !== 'function') return Promise.resolve(false);

    var url = stripProxyLayer(rawUrl);
    if (!url || !/^https?:\/\//i.test(url)) return Promise.resolve(false);

    return Promise.resolve(close()).then(function () {
      var r = (typeof getRect === 'function' && getRect()) || { x: 0, y: 0, width: 800, height: 450 };
      var headers = ruleHeaders(meta.rule || {}, url).join(';');
      // 本次 createOverlay 的代次令牌：续段开头复查，被 close/新起播顶掉就整段放弃
      var seq = ++openSeq;

      return Promise.resolve(player.createOverlay({
        url: '',                       // 空 url：避免 mpv 启动即 loadfile（头还没设）
        title: meta.title || '',
        x: r.x, y: r.y, width: r.width, height: r.height,
        extraArgs: EXTRA_ARGS,
      })).then(function (res) {
        if (seq !== openSeq) {
          // createOverlay 在途期间 close()（session 当时为 null 直接返回）或新起播已发生；
          // 刚建的 overlay 立即回收，且不得赋值 session/注册监听，杜绝幽灵 alwaysOnTop 窗。
          if (res && res.ok && res.data && res.data.playerId && typeof player.destroyOverlay === 'function') {
            try { Promise.resolve(player.destroyOverlay(res.data.playerId)).catch(function () {}); } catch (e) {}
          }
          abRecord('mpv', false, Date.now() - t0, 'superseded');
          return false;
        }
        if (!res || !res.ok || !res.data) {
          var why = (res && (res.error || res.message)) || res;
          console.warn('[SFV-MPV-ONLINE] createOverlay 失败:', why);
          abRecord('mpv', false, Date.now() - t0, 'createOverlay: ' + String(why));
          return false;
        }
        var playerId = res.data.playerId;
        var overlayId = res.data.overlayId;
        session = { playerId: playerId, overlayId: overlayId, offEvents: [], ro: null, container: null };

        // 订阅事件（进度/结束/异常），供编排器与 UI 复用
        var s = session;
        s.offEvents.push(subscribe(player, playerId, 'time-pos', function (p) {
          try { global.dispatchEvent && global.dispatchEvent(new CustomEvent('sfv:mpv-time-pos', { detail: { value: p && p.data } })); } catch (e) {}
        }));
        s.offEvents.push(subscribe(player, playerId, 'duration', function (p) {
          try { global.dispatchEvent && global.dispatchEvent(new CustomEvent('sfv:mpv-duration', { detail: { value: p && p.data } })); } catch (e) {}
        }));
        s.offEvents.push(subscribe(player, playerId, 'end-file', function () {
          try { global.dispatchEvent && global.dispatchEvent(new Event('sfv:mpv-ended')); } catch (e) {}
        }));
        s.offEvents.push(subscribe(player, playerId, 'shutdown', function () {
          try { global.dispatchEvent && global.dispatchEvent(new Event('sfv:mpv-shutdown')); } catch (e) {}
        }));

        // 关键顺序：先设 http-header-fields，再 loadfile
        return Promise.resolve(player.setProperty(playerId, 'http-header-fields', headers)).then(function (hr) {
          if (hr && hr.ok === false) console.warn('[SFV-MPV-ONLINE] setProperty http-header-fields 失败:', hr.error || hr);
          // bounds 同步：overlay 跟随容器矩形（resize/scroll 都触发）
          syncBounds(getRect);
          var host = global.document && (global.document.getElementById('video-container') || global.document.body);
          if (host && global.ResizeObserver) {
            try {
              s.ro = new global.ResizeObserver(function () { syncBounds(getRect); });
              s.ro.observe(host);
              s.container = host;
            } catch (e) {}
          }
          // 注册前确认本会话仍是当前会话：createOverlay 期间用户可能已关闭播放器，
          // 此时 close() 已执行且 session=null，再注册就会留下无人移除的残留监听。
          if (global.window && global.window.addEventListener && session === s) {
            // 监听函数必须先落地再注册：否则 addEventListener 用的是匿名函数，
            // close() 里 removeEventListener 只能移除另一个引用，导致每次起播泄漏一个监听。
            s._onResize = function () { syncBounds(getRect); };
            global.window.addEventListener('resize', s._onResize);
          }
          // loadfile
          return Promise.resolve(player.command(playerId, ['loadfile', url])).then(function (lr) {
            if (lr && lr.ok === false) {
              console.warn('[SFV-MPV-ONLINE] loadfile 失败:', lr.error || lr);
              close();
              return false;
            }
            if (SFV.playTiming && SFV.playTiming.mark) { try { SFV.playTiming.mark('mpv-loadfile'); } catch (e) {} }
            abRecord('mpv', true, Date.now() - t0);
            console.log('[SFV-MPV-ONLINE] mpv 已接管直连:', safeUrlSummary(url), 'headers=', safeHeaderNames(headers));
            return true;
          });
        });
      });
    }).catch(function (e) {
      console.warn('[SFV-MPV-ONLINE] 起播异常，回退 hls:', (e && e.message) || e);
      abRecord('mpv', false, Date.now() - t0, 'exception: ' + String((e && e.message) || e));
      close();
      return false;
    });
  }

  function syncBounds(getRect) {
    if (!session || !session.playerId) return;
    var player = global.stellaflixVideo && global.stellaflixVideo.player;
    if (!player || typeof player.setBounds !== 'function') return;
    var r = (typeof getRect === 'function' && getRect()) || null;
    if (!r || !r.width || !r.height) return;
    Promise.resolve(player.setBounds(session.playerId, r)).catch(function () {});
  }

  function close() {
    openSeq += 1; // 任何关闭请求都使在途 createOverlay 续段失效（即使当前 session 为 null）
    if (!session) return Promise.resolve();
    var s = session;
    session = null;
    var player = global.stellaflixVideo && global.stellaflixVideo.player;
    for (var i = 0; i < s.offEvents.length; i++) { try { s.offEvents[i](); } catch (e) {} }
    s.offEvents = [];
    if (s.ro) { try { s.ro.disconnect(); } catch (e) {} s.ro = null; }
    if (s._onResize && global.window && global.window.removeEventListener) {
      try { global.window.removeEventListener('resize', s._onResize); } catch (e) {}
      s._onResize = null;
    }
    if (!player || typeof player.destroyOverlay !== 'function') return Promise.resolve();
    return Promise.resolve(player.destroyOverlay(s.playerId)).catch(function () {});
  }

  var api = {
    enabled: enabled,
    open: open,
    close: close,
    stripProxyLayer: stripProxyLayer,   // 供编排器在直连前预剥
    // 可切换 + A/B 数据（DevTools 直接用）
    enable: enable,
    disable: disable,
    assetInfo: assetInfoAsync,
    missingHint: missingHint,
    abRecord: abRecord,
    abReport: abReport,
    _test: {
      stripProxyLayer: stripProxyLayer, ruleHeaders: ruleHeaders, SWITCH_KEY: SWITCH_KEY,
      abRecord: abRecord, abReport: abReport, AB_KEY: AB_KEY, missingHint: missingHint,
      _getSession: function () { return session; }
    }
  };
  SFV.sourceAdapterMpv = api;
  // 启动引导（一次性）：只在「开关已开但资产缺失」时提醒，避免常态噪音。
  if (enabled()) {
    assetInfoAsync().then(function (info) {
      if (!info) return;
      if (info.missing.length) console.warn(missingHint(info));
      else console.log('[SFV-MPV-ONLINE] 开关已开，资产就绪:', info.exe);
    });
  }
  return api;
});
