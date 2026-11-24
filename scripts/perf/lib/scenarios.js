'use strict';

// Batch 0 场景定义（B0-1）：S0-S7 的固定输入、固定参数、固定驱动轨迹。
// 铁律：只驱动既有 UI 路径，不修改产品行为；所有采样有界；每个场景记录未覆盖项。
//
// 固定输入（全部场景共用）：
//   窗口 1600x900 @ DPR 1，刷新率取系统实测（记录，不修改）
//   曲库 = 用户曲库副本（QA userData），11 首，FLAC 10 + MP3 1
//   预设 = 5（wallpaperFlow），粒子歌词开
//   视频 = Counter-strike 2 2026.08.23 - 00.33.13.01.mp4（2560x1440, avc1+mp4a, 27.8s, 93.1MB）

const { sleep, truncate } = require('./util');

const FIXED = {
  window: { width: 1600, height: 900 },
  music: {
    root: 'C:/Users/Administrator/Music',
    flacName: '东风破',
    mp3Name: 'Lighting (Deep inst)',
    expectedQueueLength: 11,
  },
  visual: { preset: 5, particleLyrics: true, foregroundFpsMode: '60' },
  video: {
    path: 'C:/Users/Administrator/Videos/NVIDIA/Counter-strike 2/Counter-strike 2 2026.08.23 - 00.33.13.01.mp4',
    name: 'Counter-strike 2 2026.08.23 - 00.33.13.01.mp4',
    width: 2560,
    height: 1440,
    codec: 'avc1 + mp4a',
    durationSec: 27.8,
    sizeBytes: 97637742,
  },
  s4: { rounds: 30, longRounds: 50, roundStepMs: 3600 },
  s6: { longMs: 2 * 60 * 60 * 1000, shortMs: 20 * 60 * 1000, tickMs: 6000 },
  s7: { faults: ['renderer-gone', 'gpu-process-killed', 'debugger-pause', 'main-thread-block'] },
};

// ---------------------------------------------------------------- renderer 片段

const TXT = 'function txt(v, n) { return String(v == null ? \'\' : v).slice(0, n || 160); }';

const SETUP_JS = `(async function () {
  ${TXT}
  var out = {};
  try { if (typeof dismissSplash === 'function') dismissSplash({ instant: true }); } catch (e) {}
  try { var sp = document.getElementById('splash'); if (sp) { sp.classList.add('hide'); sp.style.display = 'none'; } document.body.classList.remove('splash-active', 'splash-revealing'); } catch (e) {}
  try { if (window.stellaMlibPage && window.stellaMlibPage.close) window.stellaMlibPage.close(); } catch (e) {}
  try { if (window.StellaflixVideo && window.StellaflixVideo.player && window.StellaflixVideo.player.close) window.StellaflixVideo.player.close(); } catch (e) {}
  try { if (window.stellaflixFoliaHost && window.stellaflixFoliaHost.setInterface) window.stellaflixFoliaHost.setInterface('stellaflix'); } catch (e) {}
  try { if (window.StellaflixVideo && window.StellaflixVideo.state && window.StellaflixVideo.state.setSpace) window.StellaflixVideo.state.setSpace('music'); } catch (e) {}
  try { if (window.audio && window.audio.pause) window.audio.pause(); window.playing = false; } catch (e) {}
  try { if (window.stellaMlibSeam && window.stellaMlibSeam.hydrateAll) out.hydrate = await window.stellaMlibSeam.hydrateAll(); } catch (e) { out.hydrateErr = txt(e && e.message || e, 160); }
  try { if (typeof window.restorePersistedLocalLibrary === 'function') out.restore = await window.restorePersistedLocalLibrary(); } catch (e) { out.restoreErr = txt(e && e.message || e, 160); }
  // B0-1 固定前台帧率上限：把 vsync/VRR 排除在基线变量之外
  try {
    if (typeof setForegroundFpsMode === 'function') setForegroundFpsMode('${FIXED.visual.foregroundFpsMode}', true);
    out.fpsMode = window.fx ? window.fx.foregroundFpsMode : null;
    out.performanceQuality = window.fx ? window.fx.performanceQuality : null;
  } catch (e) { out.fpsModeErr = txt(e && e.message || e, 160); }
  return JSON.stringify(out);
})()`;

const QUIET_JS = `(async function () {
  ${TXT}
  var out = {};
  try { if (window.stellaMlibPage && window.stellaMlibPage.close) window.stellaMlibPage.close(); } catch (e) {}
  try { if (window.StellaflixVideo && window.StellaflixVideo.player && window.StellaflixVideo.player.close) window.StellaflixVideo.player.close(); } catch (e) {}
  try { if (window.stellaflixFoliaHost && window.stellaflixFoliaHost.setInterface) window.stellaflixFoliaHost.setInterface('stellaflix'); } catch (e) {}
  try { if (window.StellaflixVideo && window.StellaflixVideo.state && window.StellaflixVideo.state.setSpace) window.StellaflixVideo.state.setSpace('music'); } catch (e) {}
  try { if (window.audio && window.audio.pause) window.audio.pause(); window.playing = false; } catch (e) {}
  await new Promise(function (r) { setTimeout(r, 1500); });
  out.playing = !!window.playing;
  out.space = window.StellaflixVideo && window.StellaflixVideo.state ? window.StellaflixVideo.state.getSpace() : null;
  return JSON.stringify(out);
})()`;

const RESOLVE_TRACKS_JS = `(function () {
  ${TXT}
  var q = Array.isArray(window.playQueue) ? window.playQueue : [];
  var names = [];
  for (var i = 0; i < q.length; i++) {
    var s = q[i] || {};
    names.push(txt(s.name || s.title || ('#' + i), 60));
  }
  var flacIdx = -1, mp3Idx = -1;
  var flacNeedle = '${FIXED.music.flacName}'.toLowerCase();
  var mp3Needle = '${FIXED.music.mp3Name}'.toLowerCase();
  for (var j = 0; j < q.length; j++) {
    var s = q[j] || {};
    var raw = String(s.localFilePathAbsolute || s.localPath || s.name || '').toLowerCase();
    var fmt = String(s.localFormat || '').toLowerCase();
    if (flacIdx < 0 && (fmt === 'flac' || raw.indexOf('.flac') >= 0) && raw.indexOf(flacNeedle) >= 0) flacIdx = j;
    if (mp3Idx < 0 && (fmt === 'mp3' || raw.indexOf('.mp3') >= 0) && raw.indexOf(mp3Needle) >= 0) mp3Idx = j;
  }
  return JSON.stringify({ queueLength: q.length, flacIdx: flacIdx, mp3Idx: mp3Idx, formats: q.map(function (s) { return String((s && s.localFormat) || ''); }), names: names });
})()`;

function presetJs(preset, lyrics) {
  return `(async function () {
  ${TXT}
  var out = {};
  try { if (typeof setPreset === 'function') setPreset(${Number(preset)}, { silent: true, noSave: true }); out.preset = window.fx ? window.fx.preset : null; } catch (e) { out.presetErr = txt(e && e.message || e, 160); }
  try {
    var want = ${lyrics ? 'true' : 'false'};
    if (typeof toggleLyricsPanel === 'function' && !!window.fx.particleLyrics !== want) toggleLyricsPanel(want);
    out.lyrics = window.fx ? !!window.fx.particleLyrics : null;
  } catch (e) { out.lyricsErr = txt(e && e.message || e, 160); }
  return JSON.stringify(out);
})()`;
}

function playJs(index, settleMs) {
  return `(async function () {
  ${TXT}
  var out = {};
  try {
    out.queueLength = Array.isArray(window.playQueue) ? window.playQueue.length : null;
    out.beforeIdx = Number(window.currentIdx);
    var r = window.playQueueAt(${Number(index)}, { manual: true });
    if (r && r.catch) r.catch(function () {});
    await new Promise(function (res) { setTimeout(res, ${Number(settleMs) || 5000}); });
    out.playing = !!window.playing;
    out.idx = Number(window.currentIdx);
    out.audio = window.audio ? {
      paused: !!window.audio.paused,
      time: Number(window.audio.currentTime),
      duration: Number(window.audio.duration),
      readyState: Number(window.audio.readyState),
      src: txt(window.audio.src, 140),
    } : null;
    out.song = window.currentLocalSong ? { name: txt(window.currentLocalSong.name, 60), format: txt(window.currentLocalSong.format || window.currentLocalSong.localFormat || '', 20) } : null;
  } catch (e) { out.error = txt(e && e.message || e, 200); }
  return JSON.stringify(out);
})()`;
}

const PLAY_STATE_JS = `(function () {
  ${TXT}
  var out = {};
  try {
    out.playing = !!window.playing;
    out.idx = Number(window.currentIdx);
    out.audio = window.audio ? {
      paused: !!window.audio.paused, time: Number(window.audio.currentTime),
      duration: Number(window.audio.duration), readyState: Number(window.audio.readyState),
      networkState: Number(window.audio.networkState), src: txt(window.audio.src, 140),
    } : null;
    var rp = window.__stellaflixRenderPerf;
    out.renderPerf = rp ? { fps: rp.fps, frames: rp.frames, skipped: rp.skipped, longFrames: rp.longFrames, displayHz: rp.displayHz } : null;
    var p = window.__stellaflixPerf && window.__stellaflixPerf.summary ? window.__stellaflixPerf.summary() : null;
    out.frameTotal = p && p.metrics && p.metrics['frame.total'] ? p.metrics['frame.total'] : null;
    out.audioAnalysis = p && p.metrics && p.metrics['audio.analysis'] ? p.metrics['audio.analysis'] : null;
  } catch (e) { out.error = txt(e && e.message || e, 200); }
  return JSON.stringify(out);
})()`;

const OPEN_AXIS_JS = `(async function () {
  ${TXT}
  var out = {};
  try {
    var r = window.stellaMlibPage.openAxis('albums');
    if (r && r.catch) r.catch(function () {});
    await new Promise(function (res) { setTimeout(res, 4000); });
    var sc = document.getElementById('music-library-scroll');
    out.ok = true;
    out.hasScroll = !!sc;
    out.scrollHeight = sc ? sc.scrollHeight : 0;
    out.clientHeight = sc ? sc.clientHeight : 0;
    out.domNodes = document.getElementsByTagName('*').length;
    out.images = document.querySelectorAll('img').length;
    out.visibleImages = (function () { var n = 0; var imgs = document.querySelectorAll('img'); for (var i = 0; i < imgs.length; i++) { var r = imgs[i].getBoundingClientRect(); if (r.width > 0 && r.height > 0) n++; } return n; })();
    out.bodyClass = txt(document.body.className, 200);
  } catch (e) { out.error = txt(e && e.message || e, 200); }
  return JSON.stringify(out);
})()`;

const SCROLL_JS = `(async function () {
  ${TXT}
  var out = {};
  try {
    var sc = document.getElementById('music-library-scroll');
    if (!sc) { out.error = 'NO_SCROLL_CONTAINER'; return JSON.stringify(out); }
    var max = Math.max(0, sc.scrollHeight - sc.clientHeight);
    out.max = max;
    var start = Date.now();
    var dirs = [1, 1, 1, -1, -1, 1, -1, 1];
    var i = 0;
    await new Promise(function (resolve) {
      function tick() {
        if (Date.now() - start >= 90000) { resolve(); return; }
        var delta = dirs[i % dirs.length] * 140;
        sc.scrollTop = Math.max(0, Math.min(max, sc.scrollTop + delta));
        i++;
        setTimeout(tick, 60);
      }
      tick();
    });
    out.finalScrollTop = sc.scrollTop;
    out.domNodes = document.getElementsByTagName('*').length;
    out.images = document.querySelectorAll('img').length;
    out.visibleImages = (function () { var n = 0; var imgs = document.querySelectorAll('img'); for (var i = 0; i < imgs.length; i++) { var r = imgs[i].getBoundingClientRect(); if (r.width > 0 && r.height > 0) n++; } return n; })();
  } catch (e) { out.error = txt(e && e.message || e, 200); }
  return JSON.stringify(out);
})()`;

const VIDEO_STATE_JS = `(function () {
  ${TXT}
  var out = {};
  try {
    var SFV = window.StellaflixVideo;
    out.hasSfv = !!SFV;
    out.space = SFV && SFV.state ? SFV.state.getSpace() : null;
    out.playerOpen = SFV && SFV.player && SFV.player.isOpen ? SFV.player.isOpen() : null;
    out.meta = SFV && SFV.player && SFV.player.getCurrentMeta ? SFV.player.getCurrentMeta() : null;
    var v = SFV && SFV.player && SFV.player.getVideoEl ? SFV.player.getVideoEl() : null;
    if (v) {
      var q = null;
      try { q = v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality() : null; } catch (e) {}
      out.video = {
        readyState: Number(v.readyState), paused: !!v.paused, ended: !!v.ended,
        time: Number(v.currentTime), duration: Number(v.duration),
        width: Number(v.videoWidth), height: Number(v.videoHeight),
        playbackRate: Number(v.playbackRate), volume: Number(v.volume),
        quality: q ? { total: Number(q.totalVideoFrames) || 0, dropped: Number(q.droppedVideoFrames) || 0, corrupted: Number(q.corruptedVideoFrames) || 0 } : null,
        error: v.error ? { code: Number(v.error.code), message: txt(v.error.message, 120) } : null,
      };
    } else { out.video = null; }
  } catch (e) { out.error = txt(e && e.message || e, 200); }
  return JSON.stringify(out);
})()`;

const VIDEO_KEEP_PLAYING_JS = `(async function () {
  ${TXT}
  var out = {};
  try {
    var SFV = window.StellaflixVideo;
    var v = SFV && SFV.player && SFV.player.getVideoEl ? SFV.player.getVideoEl() : null;
    if (v) {
      if (v.ended || v.readyState < 3) {
        try { v.currentTime = 0; } catch (e) {}
        try { var p = v.play(); if (p && p.catch) p.catch(function () {}); } catch (e2) {}
        out.restarted = true;
      } else { out.restarted = false; }
      await new Promise(function (r) { setTimeout(r, 1000); });
    }
    out.ok = true;
  } catch (e) { out.error = txt(e && e.message || e, 200); }
  return JSON.stringify(out);
})()`;

const ROUND_JS = `(async function () {
  ${TXT}
  var out = {};
  try {
    var F = window.stellaflixFoliaHost, V = window.StellaflixVideo;
    out.hasFolia = !!F;
    out.hasVideo = !!V;
    if (V && V.state && V.state.setSpace) V.state.setSpace('video');
    await new Promise(function (r) { setTimeout(r, 700); });
    out.afterVideo = V && V.state ? V.state.getSpace() : null;
    if (F && F.setInterface) F.setInterface('folia');
    await new Promise(function (r) { setTimeout(r, 900); });
    out.foliaState = F && F.getState ? F.getState() : null;
    if (F && F.setInterface) F.setInterface('stellaflix');
    await new Promise(function (r) { setTimeout(r, 700); });
    if (V && V.state && V.state.setSpace) V.state.setSpace('music');
    await new Promise(function (r) { setTimeout(r, 700); });
    out.finalSpace = V && V.state ? V.state.getSpace() : null;
    var mem = performance.memory;
    out.heapMB = mem ? Math.round(mem.usedJSHeapSize / 1048576) : null;
    out.domNodes = document.getElementsByTagName('*').length;
    out.canvases = document.querySelectorAll('canvas').length;
    out.iframes = document.querySelectorAll('iframe').length;
    out.bodyClass = txt(document.body.className, 200);
  } catch (e) { out.error = txt(e && e.message || e, 200); }
  return JSON.stringify(out);
})()`;

function s6TickJs(tickIndex) {
  return `(async function () {
  ${TXT}
  var out = { tick: ${Number(tickIndex)} };
  try {
    var q = Array.isArray(window.playQueue) ? window.playQueue : [];
    out.queueLength = q.length;
    if (window.playing !== true || !window.audio || window.audio.paused) {
      var idx = Math.floor(Math.random() * q.length);
      var r = window.playQueueAt(idx, { manual: true });
      if (r && r.catch) r.catch(function () {});
      out.restartedAt = idx;
    }
    await new Promise(function (r) { setTimeout(r, 800); });
    if (${Number(tickIndex)} % 5 === 0 && typeof setPreset === 'function') {
      var p = (${Number(tickIndex)} / 5) % 6;
      setPreset(p, { silent: true, noSave: true });
      out.preset = p;
    }
    if (${Number(tickIndex)} % 10 === 0 && window.StellaflixVideo && window.StellaflixVideo.state) {
      var cur = window.StellaflixVideo.state.getSpace();
      window.StellaflixVideo.state.setSpace(cur === 'video' ? 'music' : 'video');
      out.space = window.StellaflixVideo.state.getSpace();
    }
    out.playing = !!window.playing;
    out.idx = Number(window.currentIdx);
    var mem = performance.memory;
    out.heapMB = mem ? Math.round(mem.usedJSHeapSize / 1048576) : null;
    out.domNodes = document.getElementsByTagName('*').length;
    // B2 · 2B/2C：长时运行的 GPU 资源与缓存字节平台值（Renderer PB 由 samples.appMetrics 提供）
    try {
      var snap = window.__stellaflixPerfSnapshot ? window.__stellaflixPerfSnapshot() : null;
      if (snap && snap.renderer) {
        out.textures = snap.renderer.textures;
        out.geometries = snap.renderer.geometries;
        out.ledgerLive = snap.renderer.ledger ? snap.renderer.ledger.liveCount : null;
        out.ledgerBytes = snap.renderer.ledger ? snap.renderer.ledger.liveBytes : null;
      }
      if (snap && snap.runtime) {
        out.cacheCounts = snap.runtime.cacheCounts;
        out.cacheBytes = snap.runtime.cacheBytes;
      }
    } catch (e) { /* ignore */ }
  } catch (e) { out.error = txt(e && e.message || e, 200); }
  return JSON.stringify(out);
})()`;
}

const DESKTOP_LYRICS_JS = `(async function () {
  ${TXT}
  var out = {};
  try {
    var want = true;
    if (window.fx) window.fx.desktopLyrics = want;
    if (typeof applyDesktopLyricsState === 'function') applyDesktopLyricsState(true);
    await new Promise(function (r) { setTimeout(r, 2500); });
    out.desktopLyrics = window.fx ? !!window.fx.desktopLyrics : null;
    out.bodyClass = txt(document.body.className, 200);
  } catch (e) { out.error = txt(e && e.message || e, 200); }
  return JSON.stringify(out);
})()`;

const DESKTOP_LYRICS_OFF_JS = `(async function () {
  ${TXT}
  var out = {};
  try {
    if (window.fx) window.fx.desktopLyrics = false;
    if (typeof applyDesktopLyricsState === 'function') applyDesktopLyricsState(true);
    await new Promise(function (r) { setTimeout(r, 1500); });
    out.desktopLyrics = window.fx ? !!window.fx.desktopLyrics : null;
  } catch (e) { out.error = txt(e && e.message || e, 200); }
  return JSON.stringify(out);
})()`;

const COVER_WALLPAPER_JS = `(async function () {
  ${TXT}
  var out = {};
  try {
    if (window.fx) window.fx.coverWallpaper = true;
    if (typeof applyCoverWallpaperState === 'function') {
      var r = applyCoverWallpaperState(true);
      if (r && r.catch) r.catch(function () {});
    }
    await new Promise(function (r) { setTimeout(r, 4000); });
    out.coverWallpaper = window.fx ? !!window.fx.coverWallpaper : null;
    out.bodyClass = txt(document.body.className, 200);
  } catch (e) { out.error = txt(e && e.message || e, 200); }
  return JSON.stringify(out);
})()`;

const COVER_WALLPAPER_OFF_JS = `(async function () {
  ${TXT}
  var out = {};
  try {
    if (window.fx) window.fx.coverWallpaper = false;
    if (typeof applyCoverWallpaperState === 'function') {
      var r = applyCoverWallpaperState(true);
      if (r && r.catch) r.catch(function () {});
    }
    await new Promise(function (r) { setTimeout(r, 2000); });
    out.coverWallpaper = window.fx ? !!window.fx.coverWallpaper : null;
  } catch (e) { out.error = txt(e && e.message || e, 200); }
  return JSON.stringify(out);
})()`;

const MEMBER_SNAPSHOT_JS = `(function () {
  ${TXT}
  var out = {};
  try {
    var mem = performance.memory;
    out.heapMB = mem ? Math.round(mem.usedJSHeapSize / 1048576) : null;
    out.domNodes = document.getElementsByTagName('*').length;
    out.images = document.querySelectorAll('img').length;
    out.visibleImages = (function () { var n = 0; var imgs = document.querySelectorAll('img'); for (var i = 0; i < imgs.length; i++) { var r = imgs[i].getBoundingClientRect(); if (r.width > 0 && r.height > 0) n++; } return n; })();
    out.canvases = document.querySelectorAll('canvas').length;
    out.iframes = document.querySelectorAll('iframe').length;
    var snap = window.__stellaflixPerfSnapshot ? window.__stellaflixPerfSnapshot() : null;
    out.renderer = snap && snap.renderer ? snap.renderer : null;
    out.textures = snap && snap.renderer ? snap.renderer.textures : null;
    out.deepSleep = snap ? !!snap.deepSleep : null;
    out.cacheCounts = snap && snap.runtime ? snap.runtime.cacheCounts : null;
    // B2 · 2B：缓存字节平台值 / 字节预算执行结果 / 分批释放累计
    out.cacheBytes = snap && snap.runtime ? snap.runtime.cacheBytes : null;
    out.cacheBudget = snap && snap.runtime && snap.runtime.lastCacheBudget ? snap.runtime.lastCacheBudget : null;
    out.batchedRelease = (window.__stellaflixBoundedCache && window.__stellaflixBoundedCache.batchedReleaseStats)
      ? window.__stellaflixBoundedCache.batchedReleaseStats() : null;
    out.lyricQuality = window.__stellaflixLyricQualityStats || null;
    out.customCoverStats = (window.StellaflixVideo && window.StellaflixVideo.home && typeof window.StellaflixVideo.home.crossPosterUrlStats === 'function')
      ? window.StellaflixVideo.home.crossPosterUrlStats() : null;
    out.resourceLedger = (function () {
      var l = snap && snap.renderer && snap.renderer.ledger;
      return l ? { liveCount: l.liveCount, liveBytes: l.liveBytes, byKind: l.byKind, disposedTotal: l.disposedTotal, wrapped: l.wrapped } : null;
    })();
  } catch (e) { out.error = txt(e && e.message || e, 200); }
  return JSON.stringify(out);
})()`;

// ---------------------------------------------------------------- 场景实现

const SCENARIOS = {
  S0: {
    id: 'S0',
    title: '冷启动 + 前台空闲',
    purpose: '固定窗口/DPR 下，无播放的前台空闲基线；采集各进程 CPU/RSS、长任务与冷启动时间线。',
    reps: 3,
    estimatedMinutes: 4,
    fixed: { window: FIXED.window },
    async run(ctx) {
      const out = { tracks: null, startup: null };
      const startup = await ctx.js(`(function () {
        ${TXT}
        var nav = performance.getEntriesByType && performance.getEntriesByType('navigation')[0] || null;
        var paint = performance.getEntriesByType && performance.getEntriesByType('paint') || [];
        var out = {
          navigation: nav ? {
            domContentLoaded: num(nav.domContentLoadedEventEnd),
            loadEventEnd: num(nav.loadEventEnd),
            responseEnd: num(nav.responseEnd),
            domInteractive: num(nav.domInteractive),
          } : null,
          paint: paint.map(function (p) { return { name: p.name, startTime: num(p.startTime) }; }),
          navigationStart: num(performance.timeOrigin),
        };
        function num(v) { var n = Number(v); return isFinite(n) ? Math.round(n * 100) / 100 : null; }
        return JSON.stringify(out);
      })()`);
      out.startup = startup;
      await ctx.step('warmup', 40000, SETUP_JS, { timeoutMs: 120000 });
      out.tracks = await ctx.js(RESOLVE_TRACKS_JS);
      await ctx.step('idle', 120000, QUIET_JS, { timeoutMs: 60000 });
      await ctx.step('idle-tail', 15000, null);
      out.final = await ctx.js(MEMBER_SNAPSHOT_JS);
      return out;
    },
  },

  S1: {
    id: 'S1',
    title: '本地音乐播放',
    purpose: '固定 FLAC/MP3、固定预设与歌词，采集帧时间、音频分析、纹理数、GPU/CPU 分工。',
    reps: 3,
    estimatedMinutes: 5,
    fixed: { media: [FIXED.music.flacName + ' (FLAC)', FIXED.music.mp3Name + ' (MP3)'], preset: FIXED.visual.preset, lyrics: FIXED.visual.particleLyrics },
    async run(ctx) {
      const out = {};
      await ctx.step('warmup', 35000, SETUP_JS, { timeoutMs: 120000 });
      out.tracks = await ctx.js(RESOLVE_TRACKS_JS);
      out.preset = await ctx.js(presetJs(FIXED.visual.preset, FIXED.visual.particleLyrics));
      const tracks = out.tracks || {};
      const flacIdx = Number.isFinite(Number(tracks.flacIdx)) ? Number(tracks.flacIdx) : 0;
      const mp3Idx = Number.isFinite(Number(tracks.mp3Idx)) ? Number(tracks.mp3Idx) : 9;
      out.flac = await ctx.step('play-flac', 85000, playJs(flacIdx, 6000), { timeoutMs: 60000 });
      out.flacState = await ctx.js(PLAY_STATE_JS);
      out.mp3 = await ctx.step('play-mp3', 85000, playJs(mp3Idx, 6000), { timeoutMs: 60000 });
      out.mp3State = await ctx.js(PLAY_STATE_JS);
      await ctx.step('cool-down', 20000, QUIET_JS, { timeoutMs: 60000 });
      out.final = await ctx.js(MEMBER_SNAPSHOT_JS);
      return out;
    },
  },

  S2: {
    id: 'S2',
    title: '3D 歌单架 / 大列表',
    purpose: '固定数据集与固定滚动轨迹，采集 DOM/GPU 对象上限、长帧与图片解码压力。',
    reps: 3,
    estimatedMinutes: 5,
    fixed: { dataset: FIXED.music.root, queueLength: FIXED.music.expectedQueueLength, scroll: '#music-library-scroll 90s 固定方向序列' },
    async run(ctx) {
      const out = {};
      await ctx.step('warmup', 35000, SETUP_JS, { timeoutMs: 120000 });
      out.tracks = await ctx.js(RESOLVE_TRACKS_JS);
      if (!out.tracks || Number(out.tracks.queueLength) !== FIXED.music.expectedQueueLength) ctx.uncovered('S2 数据集条目数与固定期望不一致（实际=' + (out.tracks && out.tracks.queueLength) + '）。');
      // 3D 架：固定鼠标轨迹（CDP 合成事件，不依赖焦点）
      await ctx.step('shelf-mouse', 0, null);
      const box = ctx.win.getBounds();
      const cx = box.x + Math.round(box.width / 2);
      const cy = box.y + Math.round(box.height / 2);
      for (let i = 0; i < 120; i += 1) {
        const t = i / 119;
        const x = cx + Math.round(Math.sin(t * Math.PI * 4) * box.width * 0.28);
        const y = cy + Math.round(Math.cos(t * Math.PI * 3) * box.height * 0.22);
        await ctx.cdp.mouseMove(x, y, 'mouseMoved');
        await sleep(500);
      }
      out.afterShelf = await ctx.js(MEMBER_SNAPSHOT_JS);
      out.axis = await ctx.step('mlib-open', 12000, OPEN_AXIS_JS, { timeoutMs: 60000 });
      out.scroll = await ctx.step('mlib-scroll', 0, SCROLL_JS, { timeoutMs: 120000 });
      await ctx.step('mlib-close', 12000, `(async function () { ${TXT} try { window.stellaMlibPage.close(); } catch (e) {} await new Promise(function (r) { setTimeout(r, 3000); }); return JSON.stringify({ domNodes: document.getElementsByTagName('*').length }); })()`, { timeoutMs: 30000 });
      out.final = await ctx.js(MEMBER_SNAPSHOT_JS);
      return out;
    },
  },

  S3: {
    id: 'S3',
    title: '本地影视播放',
    purpose: '固定视频/码率/分辨率/解码器，采集 Renderer/GPU 分工、丢帧与句柄。',
    reps: 3,
    estimatedMinutes: 5,
    fixed: { video: FIXED.video },
    async run(ctx) {
      const out = { video: FIXED.video };
      await ctx.step('warmup', 35000, SETUP_JS, { timeoutMs: 120000 });
      await ctx.step('video-space', 8000, `(async function () { ${TXT} try { window.StellaflixVideo.state.setSpace('video'); } catch (e) {} await new Promise(function (r) { setTimeout(r, 2000); }); return JSON.stringify({ space: window.StellaflixVideo.state.getSpace() }); })()`, { timeoutMs: 30000 });
      // 真实用户路径：隐藏 file input + DOM.setFileInputFiles（不读文件进宿主，不注入 blob 到测量进程）
      out.open = await ctx.cdp.setFileInputFilesabsolutePath(FIXED.video.path);
      await sleep(6000);
      out.stateAfterOpen = await ctx.js(VIDEO_STATE_JS);
      // 播放 150s，期间保持循环（该片 27.8s）
      const playStart = Date.now();
      let lastQuality = null;
      while (Date.now() - playStart < 150000) {
        const keep = await ctx.js(VIDEO_KEEP_PLAYING_JS, 15000);
        const st = await ctx.js(VIDEO_STATE_JS, 15000);
        if (st && st.video && st.video.quality) lastQuality = st.video.quality;
        ctx.sampler.setPhase('play');
        if (keep && keep.__error) break;
        await sleep(4000);
      }
      out.lastQuality = lastQuality;
      out.stateDuring = await ctx.js(VIDEO_STATE_JS);
      await ctx.step('close-video', 20000, `(async function () { ${TXT} try { window.StellaflixVideo.player.close(); } catch (e) {} try { window.StellaflixVideo.state.setSpace('music'); } catch (e) {} await new Promise(function (r) { setTimeout(r, 3000); }); return JSON.stringify({ open: window.StellaflixVideo.player.isOpen() }); })()`, { timeoutMs: 30000 });
      out.final = await ctx.js(MEMBER_SNAPSHOT_JS);
      return out;
    },
  },

  S4: {
    id: 'S4',
    title: '双态 / Folia 往返',
    purpose: '音乐→影视→Folia→音乐固定 30 次（长轮 50 次），采集内存回落、监听器/定时器泄漏与视觉恢复。',
    reps: 3,
    longRep: true,
    estimatedMinutes: 6,
    fixed: { rounds: FIXED.s4.rounds, longRounds: FIXED.s4.longRounds },
    async run(ctx, repIndex) {
      const out = { rounds: [], listeners: {} };
      await ctx.step('warmup', 35000, SETUP_JS, { timeoutMs: 120000 });
      const tracks = await ctx.js(RESOLVE_TRACKS_JS);
      const flacIdx = Number.isFinite(Number(tracks && tracks.flacIdx)) ? Number(tracks.flacIdx) : 0;
      await ctx.step('start-music', 12000, playJs(flacIdx, 6000), { timeoutMs: 60000 });
      out.before = await ctx.js(MEMBER_SNAPSHOT_JS);
      out.listeners.before = await ctx.cdp.countEventListeners(['window', 'document']);
      const rounds = repIndex === 2 ? FIXED.s4.longRounds : FIXED.s4.rounds;
      out.roundsPlanned = rounds;
      for (let i = 0; i < rounds; i += 1) {
        const r = await ctx.js(ROUND_JS, 30000);
        if (i % 5 === 0 || i === rounds - 1) {
          out.rounds.push({
            i,
            heapMB: r && r.heapMB,
            domNodes: r && r.domNodes,
            iframes: r && r.iframes,
            canvases: r && r.canvases,
            textures: r && r.textures,
            cacheCounts: r && r.cacheCounts,
            cacheBytes: r && r.cacheBytes,
            resourceLedger: r && r.resourceLedger,
            batchedRelease: r && r.batchedRelease,
            error: r && r.error || null,
          });
        }
        ctx.sampler.setPhase('round-' + (i + 1));
        if (r && r.__error) break;
        await sleep(FIXED.s4.roundStepMs - 2600);
      }
      out.after = await ctx.js(MEMBER_SNAPSHOT_JS);
      out.listeners.after = await ctx.cdp.countEventListeners(['window', 'document']);
      await ctx.step('settle', 20000, QUIET_JS, { timeoutMs: 60000 });
      out.settled = await ctx.js(MEMBER_SNAPSHOT_JS);
      return out;
    },
  },

  S5: {
    id: 'S5',
    title: '后台 / 最小化',
    purpose: '分别覆盖桌面歌词开/关、壁纸开/关，采集深睡、允许任务与桌面层可用性。',
    reps: 3,
    estimatedMinutes: 7,
    fixed: { variants: ['plain', 'desktop-lyrics', 'cover-wallpaper'] },
    async run(ctx) {
      const out = { variants: {} };
      await ctx.step('warmup', 35000, SETUP_JS, { timeoutMs: 120000 });
      const tracks = await ctx.js(RESOLVE_TRACKS_JS);
      const flacIdx = Number.isFinite(Number(tracks && tracks.flacIdx)) ? Number(tracks.flacIdx) : 0;
      await ctx.step('start-music', 12000, playJs(flacIdx, 6000), { timeoutMs: 60000 });
      await ctx.step('fg-baseline', 60000, null);
      out.variants.plain = await this._minimizePhase(ctx, 'minimized-plain', 90000);
      out.variants.desktopLyrics = await this._minimizePhase(ctx, 'minimized-desktop-lyrics', 90000, 'lyrics');
      out.variants.coverWallpaper = await this._minimizePhase(ctx, 'minimized-wallpaper', 90000, 'wallpaper');
      await ctx.step('restore', 25000, `(async function () { ${TXT} try { window.StellaflixVideo && window.StellaflixVideo.player && window.StellaflixVideo.player.close(); } catch (e) {} await new Promise(function (r) { setTimeout(r, 2000); }); return JSON.stringify({ domNodes: document.getElementsByTagName('*').length }); })()`, { timeoutMs: 30000 });
      out.final = await ctx.js(MEMBER_SNAPSHOT_JS);
      return out;
    },
    async _minimizePhase(ctx, phaseName, durationMs, variant) {
      const result = { variant: variant || 'plain' };
      if (variant === 'lyrics') result.enable = await ctx.js(DESKTOP_LYRICS_JS, 30000);
      if (variant === 'wallpaper') result.enable = await ctx.js(COVER_WALLPAPER_JS, 40000);
      await sleep(3000);
      try { ctx.win.minimize(); } catch (e) { result.minimizeError = truncate(e && e.message || e, 160); }
      ctx.sampler.setPhase(phaseName);
      ctx.record('minimize-at', Date.now());
      const snapshotAt = Math.max(2000, Math.round(durationMs / 2));
      await sleep(snapshotAt);
      result.snapshot = await ctx.full();
      result.state = await ctx.js(`(function () { ${TXT} var s = window.desktopRuntimeState || {}; return JSON.stringify({ minimized: !!s.minimized, visible: s.visible !== false, desktop: !!s.desktop, sleep: !!s.sleep, bodyClass: txt(document.body.className, 160) }); })()`, 30000);
      await sleep(Math.max(0, durationMs - snapshotAt));
      try { ctx.win.restore(); } catch (e) { result.restoreError = truncate(e && e.message || e, 160); }
      if (variant === 'lyrics') result.disable = await ctx.js(DESKTOP_LYRICS_OFF_JS, 30000);
      if (variant === 'wallpaper') result.disable = await ctx.js(COVER_WALLPAPER_OFF_JS, 40000);
      return result;
    },
  },

  S6: {
    id: 'S6',
    title: '长时运行',
    purpose: '连续播放 + 周期切换（曲目/预设/空间），采集内存斜率、崩溃、恢复与日志体积。',
    reps: 1,
    extraShortReps: 2,
    estimatedMinutes: 200,
    fixed: { longMs: FIXED.s6.longMs, tickMs: FIXED.s6.tickMs },
    async run(ctx, repIndex) {
      // B5 §9 待办①：显式 --s6-ms 覆盖为长轮（>= longMs）时同样按 long-run 记相位，
      // 否则补跑的第 2/3 轮 2h 会被标成 short-run（默认仅 rep1 是长轮）。
      const forcedMs = Number(ctx.meta && ctx.meta.s6Ms) > 0 ? Number(ctx.meta.s6Ms) : 0;
      const isLong = repIndex === 0 || forcedMs >= FIXED.s6.longMs;
      const durationMs = forcedMs > 0
        ? forcedMs
        : (isLong ? FIXED.s6.longMs : FIXED.s6.shortMs);
      const out = { long: isLong, durationMs, ticks: [] };
      await ctx.step('warmup', 40000, SETUP_JS, { timeoutMs: 120000 });
      const tracks = await ctx.js(RESOLVE_TRACKS_JS);
      out.queueLength = tracks && tracks.queueLength;
      const startedAt = Date.now();
      let tick = 0;
      ctx.sampler.setPhase(isLong ? 'long-run' : 'short-run');
      while (Date.now() - startedAt < durationMs) {
        const r = await ctx.js(s6TickJs(tick), 30000);
        out.ticks.push({
          i: tick, at: Date.now(), heapMB: r && r.heapMB, domNodes: r && r.domNodes,
          playing: r && r.playing, idx: r && r.idx, preset: r && r.preset, space: r && r.space, error: r && r.error || null,
          // B2 · 2C：长时增长必须能对应到具体对象/进程，逐 tick 留下 GPU 资源与缓存字节平台值
          textures: r && r.textures, geometries: r && r.geometries,
          ledgerLive: r && r.ledgerLive, ledgerBytes: r && r.ledgerBytes,
          cacheCounts: r && r.cacheCounts, cacheBytes: r && r.cacheBytes,
        });
        ctx.sampler.setPhase((isLong ? 'long-run' : 'short-run') + ':' + tick);
        if (r && r.__error) break;
        tick += 1;
        const remain = durationMs - (Date.now() - startedAt);
        if (remain <= 0) break;
        await sleep(Math.min(FIXED.s6.tickMs, remain));
      }
      out.elapsedMs = Date.now() - startedAt;
      out.final = await ctx.js(MEMBER_SNAPSHOT_JS);
      return out;
    },
  },

  S7: {
    id: 'S7',
    title: '异常恢复',
    purpose: 'renderer gone、GPU 进程被杀、渲染进程无响应三类故障注入，采集限额恢复、状态守恒与僵尸进程。',
    reps: 3,
    estimatedMinutes: 6,
    fixed: { faults: FIXED.s7.faults, uncovered: ['系统睡眠/休眠恢复（需 OS 级注入，本批不覆盖）'] },
    async run(ctx) {
      const out = { faults: [] };
      ctx.uncovered('S7 系统睡眠/休眠恢复：需要 OS 级睡眠注入，本批不覆盖。');
      out.uncovered = ['系统睡眠/休眠恢复：需要 OS 级睡眠注入，本批不覆盖，记入未覆盖项。'];
      await ctx.step('warmup', 35000, SETUP_JS, { timeoutMs: 120000 });
      const tracks = await ctx.js(RESOLVE_TRACKS_JS);
      const flacIdx = Number.isFinite(Number(tracks && tracks.flacIdx)) ? Number(tracks.flacIdx) : 0;
      await ctx.step('start-music', 12000, playJs(flacIdx, 6000), { timeoutMs: 60000 });
      out.before = await ctx.js(MEMBER_SNAPSHOT_JS);
      const events = { renderProcessGone: [], childProcessGone: [], gpuCrashed: [], unresponsive: [], responsive: [] };
      ctx.win.webContents.on('render-process-gone', (_e, details) => {
        events.renderProcessGone.push({ at: Date.now(), reason: String(details && details.reason || ''), exitCode: Number(details && details.exitCode) || 0 });
      });
      ctx.app.on('child-process-gone', (_e, details) => {
        events.childProcessGone.push({ at: Date.now(), name: String(details && details.name || ''), type: String(details && details.type || ''), reason: String(details && details.reason || ''), exitCode: Number(details && details.exitCode) || 0, pid: Number(details && details.pid) || 0 });
      });
      ctx.app.on('gpu-process-crashed', (_e, killed) => {
        events.gpuCrashed.push({ at: Date.now(), killed: !!killed });
      });
      ctx.win.on('unresponsive', () => events.unresponsive.push({ at: Date.now() }));
      ctx.win.on('responsive', () => events.responsive.push({ at: Date.now() }));
      out.events = events;

      // 故障 1：renderer gone
      const f1 = { name: 'renderer-gone', injectedAt: Date.now() };
      try {
        const before = await ctx.js(`(function () { ${TXT} return JSON.stringify({ probe: !!window.__stellaflixBatch0ProbeInstalled, url: location.href.slice(0, 160) }); })()`, 20000);
        f1.before = before;
        ctx.win.webContents.forcefullyCrashRenderer();
        f1.injected = true;
      } catch (e) { f1.injectError = truncate(e && e.message || e, 200); }
      f1.recovered = await waitForRenderer(ctx, 120000, f1.before && f1.before.url);
      f1.recoveredMs = f1.recovered && f1.recovered.at ? f1.recovered.at - f1.injectedAt : null;
      await sleep(8000);
      f1.after = await ctx.js(MEMBER_SNAPSHOT_JS, 30000);
      out.faults.push(f1);

      // 故障 2：GPU 进程被杀
      const f2 = { name: 'gpu-process-killed', injectedAt: Date.now() };
      try {
        const metrics = ctx.app.getAppMetrics();
        const gpu = (metrics || []).filter((m) => String(m.type || '') === 'GPU');
        f2.gpuPids = gpu.map((m) => Number(m.pid));
        let killed = 0;
        for (const pid of f2.gpuPids) {
          try { process.kill(pid, 'SIGKILL'); killed += 1; } catch (e) { /* 记录但继续 */ }
        }
        f2.killed = killed;
      } catch (e) { f2.injectError = truncate(e && e.message || e, 200); }
      await sleep(15000);
      f2.metricsAfter = (ctx.app.getAppMetrics() || []).map((m) => ({ type: m.type, pid: Number(m.pid), workingSetKB: m.memory && m.memory.workingSetSize }));
      f2.rendererAlive = await ctx.js(`(function () { ${TXT} return JSON.stringify({ probe: !!window.__stellaflixBatch0ProbeInstalled, space: window.StellaflixVideo && window.StellaflixVideo.state ? window.StellaflixVideo.state.getSpace() : null, playing: !!window.playing }); })()`, 20000);
      out.faults.push(f2);

      // 故障 3：渲染进程无响应（CDP Debugger.pause）
      const f3 = { name: 'unresponsive', injectedAt: Date.now() };
      try {
        const dbg = await ctx.cdp.attach();
        await ctx.cdp.send(dbg, 'Debugger.enable');
        await ctx.cdp.send(dbg, 'Debugger.pause');
        f3.paused = true;
        ctx.sampler.setPhase('unresponsive-hold');
        await sleep(40000);
        await ctx.cdp.send(dbg, 'Debugger.resume');
        f3.resumed = true;
        await sleep(8000);
      } catch (e) { f3.injectError = truncate(e && e.message || e, 200); }
      f3.unresponsiveEvents = events.unresponsive.length;
      f3.responsiveEvents = events.responsive.length;
      f3.after = await ctx.js(MEMBER_SNAPSHOT_JS, 30000);
      out.faults.push(f3);

      // 故障 4：渲染进程主线程硬阻塞（有界 40s，自恢复）——比 Debugger.pause 更接近"无响应"
      const f4 = { name: 'main-thread-block', injectedAt: Date.now() };
      try {
        const dbg = await ctx.cdp.attach();
        await ctx.cdp.send(dbg, 'Runtime.enable');
        f4.started = true;
        f4.pending = ctx.cdp.send(dbg, 'Runtime.evaluate', {
          expression: '(() => { var end = Date.now() + 40000; while (Date.now() < end) {} return "blocked"; })()',
          returnByValue: true,
        });
        const deadline = Date.now() + 55000;
        while (Date.now() < deadline) {
          if (ctx.win.isDestroyed()) { f4.windowDestroyed = true; break; }
          await sleep(2000);
        }
        await Promise.race([f4.pending, sleep(15000)]);
        f4.returned = true;
      } catch (e) { f4.injectError = truncate(e && e.message || e, 200); }
      f4.unresponsiveEvents = events.unresponsive.length - f3.unresponsiveEvents;
      f4.responsiveEvents = events.responsive.length - f3.responsiveEvents;
      await sleep(5000);
      f4.after = await ctx.js(MEMBER_SNAPSHOT_JS, 30000);
      out.faults.push(f4);

      out.finalMetrics = (ctx.app.getAppMetrics() || []).map((m) => ({ type: m.type, pid: Number(m.pid), cpuPercent: m.cpu && m.cpu.percentCPUUsage, workingSetKB: m.memory && m.memory.workingSetSize, privateBytesKB: m.memory && m.memory.privateBytes }));
      out.events = events;
      return out;
    },
  },
};

async function waitForRenderer(ctx, timeoutMs, referenceUrl) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    try {
      if (ctx.win.isDestroyed()) return { ok: false, reason: 'WINDOW_DESTROYED' };
      const state = await ctx.js(`(function () { ${TXT} return JSON.stringify({ probe: !!window.__stellaflixBatch0ProbeInstalled, ready: document.readyState, url: location.href.slice(0, 160) }); })()`, 8000);
      last = state;
      const reloaded = !!referenceUrl && !!state && typeof state.url === 'string' && state.url !== referenceUrl;
      if (state && state.ready === 'complete' && (state.probe || reloaded)) {
        // 重载后探针标志会丢：恢复完成后补装，保证后续采样与读数继续
        await ctx.install();
        await sleep(1500);
        const after = await ctx.js(`(function () { ${TXT} return JSON.stringify({ probe: !!window.__stellaflixBatch0ProbeInstalled, ready: document.readyState }); })()`, 8000);
        return { ok: true, at: Date.now(), reloaded, state, afterInstall: after };
      }
    } catch (e) { last = { error: truncate(e && e.message || e, 160) }; }
    await sleep(2000);
  }
  return { ok: false, reason: 'TIMEOUT', last };
}

function listScenarios() {
  return Object.keys(SCENARIOS).map((id) => ({
    id,
    title: SCENARIOS[id].title,
    purpose: SCENARIOS[id].purpose,
    reps: SCENARIOS[id].reps,
    estimatedMinutes: SCENARIOS[id].estimatedMinutes,
  }));
}

function getScenario(id) {
  return SCENARIOS[String(id || '').toUpperCase()] || null;
}

module.exports = { FIXED, SCENARIOS, listScenarios, getScenario, SETUP_JS, QUIET_JS, RESOLVE_TRACKS_JS, MEMBER_SNAPSHOT_JS, VIDEO_STATE_JS };
