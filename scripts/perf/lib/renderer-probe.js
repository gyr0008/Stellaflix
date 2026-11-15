'use strict';

// 注入到渲染进程的测量脚本。只在既有 __stellaflixPerf / __stellaflixPerfSnapshot 之上做只读汇总，
// 不新增第二套探针，不改变渲染行为。
// 红线：长任务缓冲有上限（200 条）；控制台错误缓冲有上限（200 条）；不做每帧写盘。

const MAX_LONG_TASKS = 200;
const MAX_ERRORS = 200;

// 安装一次：长任务观察器 + 控制台错误收集 + 帧数基线。
const INSTALL_JS = `(function () {
  try {
    if (window.__stellaflixBatch0ProbeInstalled) return 'already';
    window.__stellaflixBatch0ProbeInstalled = true;
    window.__stellaflixLongTasks = [];
    window.__stellaflixLongTaskTotalMs = 0;
    window.__stellaflixCollectedErrors = [];
    window.__stellaflixBatch0FrameMarkCount = 0;
    if ('PerformanceObserver' in window) {
      try {
        var po = new PerformanceObserver(function (list) {
          var entries = list.getEntries() || [];
          for (var i = 0; i < entries.length; i++) {
            var e = entries[i];
            window.__stellaflixLongTasks.push({
              name: String(e.name || 'longtask'),
              startTime: Math.round(Number(e.startTime) || 0),
              duration: Math.round(Number(e.duration) || 0),
            });
            window.__stellaflixLongTaskTotalMs += Number(e.duration) || 0;
          }
          if (window.__stellaflixLongTasks.length > ${MAX_LONG_TASKS}) {
            window.__stellaflixLongTasks.splice(0, window.__stellaflixLongTasks.length - ${MAX_LONG_TASKS});
          }
        });
        po.observe({ entryTypes: ['longtask'] });
        window.__stellaflixBatch0LongTaskObserver = po;
      } catch (e) { /* 老内核不支持 longtask 时静默降级 */ }
    }
    // B2 · 2C：定时器普查（只读计数，不改行为）。
    // S4 需要验证「定时器回到有界平台」，而 JS/CDP 都没有现成的定时器枚举接口；
    // 这里对 setTimeout/setInterval/rAF 做透传包装，只维护一张有界 live 表。
    try {
      var liveTimers = Object.create(null);
      var timerCensus = { timeout: 0, interval: 0, raf: 0, peak: 0 };
      var origST = window.setTimeout, origCT = window.clearTimeout;
      var origSI = window.setInterval, origCI = window.clearInterval;
      var origRAF = window.requestAnimationFrame, origCAF = window.cancelAnimationFrame;
      function track(id, kind) {
        if (id == null) return id;
        liveTimers[id] = kind;
        timerCensus[kind] += 1;
        var total = timerCensus.timeout + timerCensus.interval + timerCensus.raf;
        if (total > timerCensus.peak) timerCensus.peak = total;
        return id;
      }
      function untrack(id) {
        var kind = liveTimers[id];
        if (!kind) return;
        delete liveTimers[id];
        timerCensus[kind] -= 1;
      }
      window.setTimeout = function (fn, ms) {
        var args = Array.prototype.slice.call(arguments, 2);
        var id = null;
        var wrapped = function () { untrack(id); return fn.apply(this, args); };
        id = origST.call(window, wrapped, ms);
        return track(id, 'timeout');
      };
      window.clearTimeout = function (id) { untrack(id); return origCT.call(window, id); };
      window.setInterval = function (fn, ms) {
        var args = Array.prototype.slice.call(arguments, 2);
        var id = args.length ? origSI.apply(window, [fn, ms].concat(args)) : origSI.call(window, fn, ms);
        return track(id, 'interval');
      };
      window.clearInterval = function (id) { untrack(id); return origCI.call(window, id); };
      if (origRAF) {
        window.requestAnimationFrame = function (fn) {
          var id = null;
          var wrapped = function (ts) { untrack(id); return fn(ts); };
          id = origRAF.call(window, wrapped);
          return track(id, 'raf');
        };
        window.cancelAnimationFrame = function (id) { untrack(id); return origCAF.call(window, id); };
      }
      window.__stellaflixTimerCensus = function () {
        return {
          timeouts: timerCensus.timeout,
          intervals: timerCensus.interval,
          rafs: timerCensus.raf,
          live: timerCensus.timeout + timerCensus.interval + timerCensus.raf,
          peak: timerCensus.peak,
        };
      };
    } catch (e) { /* 包装失败不影响测量 */ }
    window.addEventListener('error', function (ev) {
      try {
        window.__stellaflixCollectedErrors.push({
          at: Date.now(),
          message: String((ev && ev.message) || '').slice(0, 240),
          source: String((ev && ev.filename) || '').slice(0, 160),
          line: Number(ev && ev.lineno) || 0,
        });
        if (window.__stellaflixCollectedErrors.length > ${MAX_ERRORS}) {
          window.__stellaflixCollectedErrors.splice(0, window.__stellaflixCollectedErrors.length - ${MAX_ERRORS});
        }
      } catch (e2) { /* ignore */ }
    });
    return 'installed';
  } catch (e) { return 'ERR:' + String(e && e.message || e).slice(0, 120); }
})()`;

// 轻量秒级采样：只取有界字段，避免把完整 metrics 映射每秒写进原始数据。
const SAMPLE_JS = `(function () {
  function num(v, d) { var n = Number(v); if (!isFinite(n)) return 0; var s = Math.pow(10, d == null ? 3 : d); return Math.round(n * s) / s; }
  function safe(fn, fb) { try { var v = fn(); return v === undefined ? fb : v; } catch (e) { return 'ERR:' + String(e && e.message || e).slice(0, 100); } }
  var out = { at: Date.now(), rendererNow: num(performance.now(), 3) };
  var rp = window.__stellaflixRenderPerf;
  out.renderPerf = rp ? {
    mode: rp.mode, fps: rp.fps, frames: rp.frames, skipped: rp.skipped, longFrames: rp.longFrames,
    targetFps: rp.targetFps, displayHz: rp.displayHz, adaptiveDivisor: rp.adaptiveDivisor,
    adaptiveKind: rp.adaptiveKind, adaptivePressure: rp.adaptivePressure,
    adaptiveFrameCostMs: num(rp.adaptiveFrameCostMs), foregroundFpsMode: rp.foregroundFpsMode,
    interactionBoost: !!rp.interactionBoost
  } : null;
  var mem = performance.memory || null;
  out.heap = mem ? { usedJSHeapSize: num(mem.usedJSHeapSize), totalJSHeapSize: num(mem.totalJSHeapSize), jsHeapSizeLimit: num(mem.jsHeapSizeLimit) } : null;
  out.dom = {
    nodes: document.getElementsByTagName('*').length,
    images: document.querySelectorAll('img').length,
    canvases: document.querySelectorAll('canvas').length,
    visibleImages: (function () { var n = 0; var imgs = document.querySelectorAll('img'); for (var i = 0; i < imgs.length; i++) { var r = imgs[i].getBoundingClientRect(); if (r.width > 0 && r.height > 0) n++; } return n; })(),
  };
  var lt = window.__stellaflixLongTasks || [];
  out.timers = safe(function () { return window.__stellaflixTimerCensus ? window.__stellaflixTimerCensus() : null; }, null);
  out.longTasks = lt.slice(-40);
  out.longTaskSummary = { count: lt.length, totalMs: num(window.__stellaflixLongTaskTotalMs || 0, 1) };
  out.errors = (window.__stellaflixCollectedErrors || []).slice(-20);
  out.desktopRuntimeState = safe(function () {
    var s = window.desktopRuntimeState;
    return s ? { desktop: !!s.desktop, minimized: !!s.minimized, visible: s.visible !== false, focused: !!s.focused, fullscreen: !!s.fullscreen, sleep: !!s.sleep, powerSave: !!s.powerSave, lowPower: !!s.lowPower } : null;
  }, null);
  out.playback = {
    playing: !!window.playing,
    currentIdx: Number(window.currentIdx) || 0,
    queueLength: Array.isArray(window.playQueue) ? window.playQueue.length : null,
    localSong: !!window.currentLocalSong,
    audioPaused: window.audio ? !!window.audio.paused : null,
    audioTime: window.audio ? num(window.audio.currentTime, 2) : null,
  };
  out.space = { mode: safe(function () { return window.StellaflixVideo && window.StellaflixVideo.state ? window.StellaflixVideo.state.getSpace() : null; }, null) };
  out.bodyClass = String(document.body ? document.body.className : '');
  out.fx = safe(function () {
    var fx = window.fx;
    if (!fx) return null;
    return {
      preset: fx.preset, shelf: fx.shelf, particleLyrics: fx.particleLyrics,
      desktopLyrics: !!fx.desktopLyrics, wallpaperMode: !!fx.wallpaperMode,
      coverWallpaper: !!fx.coverWallpaper, bloom: !!fx.bloom,
      intensity: num(fx.intensity, 3), foregroundFpsMode: fx.foregroundFpsMode,
      performanceQuality: fx.performanceQuality,
    };
  }, null);
  var p = safe(function () { return window.__stellaflixPerf && window.__stellaflixPerf.summary ? window.__stellaflixPerf.summary() : null; }, null);
  out.perf = p ? {
    version: p.version, enabled: p.enabled, uptimeMs: p.uptimeMs, sinceResetMs: p.sinceResetMs,
    render: p.render, counters: p.counters, topByTotal: p.topByTotal,
  } : null;
  // Batch 1 归因：长任务开始时所属/最近完成的 perf mark（有界，来自 __stellaflixPerf.longTasks）。
  out.perfLongTasks = p && Array.isArray(p.longTasks) ? p.longTasks.slice(-40) : [];
  return JSON.stringify(out);
})()`;

// 完整快照：仅在阶段边界调用。保留 runtime/gpu/renderer/viewport/frameGates/deepSleep，
// 完整 metrics 映射只保留 topByTotal，避免原始数据无界膨胀。
const FULL_JS = `(function () {
  function num(v, d) { var n = Number(v); if (!isFinite(n)) return 0; var s = Math.pow(10, d == null ? 3 : d); return Math.round(n * s) / s; }
  var snap = null;
  try { snap = window.__stellaflixPerfSnapshot ? window.__stellaflixPerfSnapshot() : null; } catch (e) { snap = { error: String(e && e.message || e) }; }
  if (!snap) return JSON.stringify({ error: 'NO_SNAPSHOT' });
  var probe = snap.probe || null;
  var out = {
    at: Date.now(),
    rendererNow: num(performance.now(), 3),
    render: snap.render || null,
    runtime: snap.runtime || null,
    gpu: snap.gpu || null,
    hardware: snap.hardware || null,
    budget: snap.budget || null,
    renderer: snap.renderer || null,
    viewport: snap.viewport || null,
    frameGates: snap.frameGates || null,
    deepSleep: !!snap.deepSleep,
    perf: probe ? {
      version: probe.version, enabled: probe.enabled, uptimeMs: probe.uptimeMs, sinceResetMs: probe.sinceResetMs,
      render: probe.render, counters: probe.counters, topByTotal: probe.topByTotal,
      metricNames: Object.keys(probe.metrics || {}),
    } : null,
    heap: (performance && performance.memory) ? { usedJSHeapSize: num(performance.memory.usedJSHeapSize), totalJSHeapSize: num(performance.memory.totalJSHeapSize) } : null,
    dom: { nodes: document.getElementsByTagName('*').length, images: document.querySelectorAll('img').length, canvases: document.querySelectorAll('canvas').length },
    longTaskSummary: { count: (window.__stellaflixLongTasks || []).length, totalMs: num(window.__stellaflixLongTaskTotalMs || 0, 1) },
    errors: (window.__stellaflixCollectedErrors || []).slice(-50),
  };
  return JSON.stringify(out);
})()`;

const RESET_JS = `(function () {
  try { if (window.__stellaflixPerf && window.__stellaflixPerf.reset) window.__stellaflixPerf.reset(); } catch (e) {}
  try { window.__stellaflixLongTasks = []; window.__stellaflixLongTaskTotalMs = 0; } catch (e) {}
  try { window.__stellaflixCollectedErrors = []; } catch (e) {}
  return 'reset';
})()`;

module.exports = { INSTALL_JS, SAMPLE_JS, FULL_JS, RESET_JS, MAX_LONG_TASKS, MAX_ERRORS };
