(function installStellaflixPerformanceProbe() {
  var PERF_PROBE_VERSION = 'foreground-cpu-phase-a';
  var MAX_SAMPLES_PER_METRIC = 90;
  var MAX_TOP_METRICS = 24;

  function readNow() {
    return (typeof performance !== 'undefined' && performance && performance.now)
      ? performance.now()
      : Date.now();
  }

  function emptyMap() {
    return Object.create(null);
  }

  function roundNumber(value, digits) {
    var scale = Math.pow(10, digits || 0);
    return Math.round((Number(value) || 0) * scale) / scale;
  }

  function clonePlainMap(map) {
    var out = {};
    Object.keys(map || {}).forEach(function (key) {
      out[key] = map[key];
    });
    return out;
  }

  function cloneRenderState(renderState) {
    if (!renderState) return null;
    return {
      mode: renderState.mode,
      fps: renderState.fps,
      frames: renderState.frames,
      skipped: renderState.skipped,
      longFrames: renderState.longFrames,
      targetFps: renderState.targetFps,
      displayHz: renderState.displayHz,
      adaptiveDivisor: renderState.adaptiveDivisor,
      adaptiveKind: renderState.adaptiveKind,
      adaptivePressure: renderState.adaptivePressure,
      adaptiveFrameCostMs: renderState.adaptiveFrameCostMs,
      foregroundFpsMode: renderState.foregroundFpsMode,
      interactionBoost: renderState.interactionBoost,
      lastRenderAt: roundNumber(renderState.lastRenderAt, 2),
      lastSampleAt: roundNumber(renderState.lastSampleAt, 2)
    };
  }

  var state = {
    version: PERF_PROBE_VERSION,
    enabled: true,
    startedAt: readNow(),
    lastResetAt: readNow(),
    renderState: null,
    metrics: emptyMap(),
    counters: emptyMap()
  };

  // Batch 1 扩展（有理由）：B0 基线只能给出长任务次数/时长，无法归因到具体 mark，
  // 而「长任务 ≤ 5 次/90s」是 B1 硬验收。这里记录有界的 mark 时间线（环形缓冲，
  // 不 shift、无无界数组），长任务回调只读取，不改变渲染行为。
  // 红线：缓冲有上限（mark 240 条 / 长任务 120 条）；reset 时清空。
  var MAX_MARK_TIMELINE = 240;
  var MAX_LONG_TASKS = 120;
  var markTimeline = new Array(MAX_MARK_TIMELINE);
  var markTimelineHead = 0;
  var markTimelineCount = 0;
  var longTaskLog = new Array(MAX_LONG_TASKS);
  var longTaskHead = 0;
  var longTaskCount = 0;

  function recordMarkTimeline(name, start, end) {
    markTimeline[markTimelineHead] = { n: String(name), s: roundNumber(start, 3), e: roundNumber(end, 3) };
    markTimelineHead = (markTimelineHead + 1) % MAX_MARK_TIMELINE;
    if (markTimelineCount < MAX_MARK_TIMELINE) markTimelineCount += 1;
  }

  function recordLongTask(startTime, duration) {
    var inFlight = null, lastDone = null;
    var oldest = markTimelineCount < MAX_MARK_TIMELINE ? 0 : markTimelineHead;
    for (var i = 0; i < markTimelineCount; i++) {
      var m = markTimeline[(oldest + i) % MAX_MARK_TIMELINE];
      if (!m) continue;
      if (m.s <= startTime && startTime <= m.e) { inFlight = m; break; }
      if (m.e <= startTime) lastDone = m;
    }
    longTaskLog[longTaskHead] = {
      startTime: Math.round(startTime),
      duration: Math.round(duration),
      mark: inFlight ? inFlight.n : null,
      lastMark: lastDone ? lastDone.n : null,
      // 长任务开始时刻距上一 mark 结束时刻的毫秒数：≈0 表示紧跟上一帧末尾（帧间隙），
      // 用于区分「整帧长任务」与「主循环之外的帧间隙任务」。
      gapFromLastMarkMs: lastDone ? Math.round(startTime - lastDone.e) : null
    };
    longTaskHead = (longTaskHead + 1) % MAX_LONG_TASKS;
    if (longTaskCount < MAX_LONG_TASKS) longTaskCount += 1;
  }

  function longTaskLogSlice() {
    var out = [];
    var oldest = longTaskCount < MAX_LONG_TASKS ? 0 : longTaskHead;
    for (var i = 0; i < longTaskCount; i++) out.push(longTaskLog[(oldest + i) % MAX_LONG_TASKS]);
    return out;
  }

  // Batch 3 · B3-3：长任务只有 lastMark 时无法区分「mark 之外的主循环」与「帧间隙的渲染任务」，
  // 而这两者的处置完全不同。这里把有界 mark 时间线一并交出去（只读，不新增写入点）。
  function markTimelineSlice() {
    var out = [];
    var oldest = markTimelineCount < MAX_MARK_TIMELINE ? 0 : markTimelineHead;
    for (var i = 0; i < markTimelineCount; i++) {
      var m = markTimeline[(oldest + i) % MAX_MARK_TIMELINE];
      if (m) out.push({ n: m.n, s: m.s, e: m.e });
    }
    return out;
  }

  function installLongTaskAttribution() {
    if (typeof PerformanceObserver === 'undefined') return;
    try {
      var po = new PerformanceObserver(function (list) {
        var entries = list.getEntries() || [];
        for (var i = 0; i < entries.length; i++) {
          var e = entries[i];
          var st = Number(e.startTime) || 0;
          var dur = Number(e.duration) || 0;
          if (dur <= 0) continue;
          recordLongTask(st, dur);
        }
      });
      po.observe({ entryTypes: ['longtask'] });
    } catch (e) { /* 老内核不支持 longtask 时静默降级 */ }
  }

  function metricFor(name) {
    var key = String(name || 'unknown');
    if (!state.metrics[key]) {
      state.metrics[key] = {
        name: key,
        count: 0,
        totalMs: 0,
        avgMs: 0,
        maxMs: 0,
        lastMs: 0,
        samples: []
      };
    }
    return state.metrics[key];
  }

  function mark(name, costMs) {
    if (!state.enabled) return null;
    var cost = Number(costMs);
    if (!isFinite(cost) || cost < 0) return null;
    var metric = metricFor(name);
    metric.count += 1;
    metric.totalMs += cost;
    metric.lastMs = cost;
    if (cost > metric.maxMs) metric.maxMs = cost;
    metric.avgMs = metric.totalMs / Math.max(1, metric.count);
    metric.samples.push(roundNumber(cost, 3));
    if (metric.samples.length > MAX_SAMPLES_PER_METRIC) metric.samples.shift();
    return metric;
  }

  function markSince(name, start) {
    var startMs = Number(start || 0);
    var endMs = readNow();
    recordMarkTimeline(name, startMs, endMs);
    return mark(name, endMs - startMs);
  }

  function begin(name) {
    var start = readNow();
    return function finishMetric() {
      return markSince(name, start);
    };
  }

  function measure(name, fn) {
    var start = readNow();
    try {
      return fn();
    } finally {
      markSince(name, start);
    }
  }

  function count(name, amount) {
    if (!state.enabled) return 0;
    var key = String(name || 'unknown');
    var delta = Number(amount);
    if (!isFinite(delta)) delta = 1;
    state.counters[key] = (state.counters[key] || 0) + delta;
    return state.counters[key];
  }

  function metricSummary(metric) {
    return {
      count: metric.count,
      totalMs: roundNumber(metric.totalMs, 3),
      avgMs: roundNumber(metric.avgMs, 3),
      maxMs: roundNumber(metric.maxMs, 3),
      lastMs: roundNumber(metric.lastMs, 3),
      samples: metric.samples.slice(-18)
    };
  }

  function metricsByTotal(limit) {
    return Object.keys(state.metrics)
      .map(function (key) { return state.metrics[key]; })
      .sort(function (a, b) { return b.totalMs - a.totalMs; })
      .slice(0, limit || MAX_TOP_METRICS)
      .map(function (metric) {
        return {
          name: metric.name,
          count: metric.count,
          totalMs: roundNumber(metric.totalMs, 3),
          avgMs: roundNumber(metric.avgMs, 3),
          maxMs: roundNumber(metric.maxMs, 3),
          lastMs: roundNumber(metric.lastMs, 3)
        };
      });
  }

  function summary() {
    var metrics = {};
    Object.keys(state.metrics).forEach(function (key) {
      metrics[key] = metricSummary(state.metrics[key]);
    });
    return {
      version: state.version,
      enabled: state.enabled,
      uptimeMs: roundNumber(readNow() - state.startedAt, 1),
      sinceResetMs: roundNumber(readNow() - state.lastResetAt, 1),
      render: cloneRenderState(state.renderState),
      counters: clonePlainMap(state.counters),
      topByTotal: metricsByTotal(MAX_TOP_METRICS),
      metrics: metrics,
      longTasks: longTaskLogSlice(),
      markTimeline: markTimelineSlice()
    };
  }

  function snapshot() {
    var snap = summary();
    if (typeof collectRuntimePerfSnapshot === 'function') {
      try {
        snap.runtimeSnapshot = collectRuntimePerfSnapshot(readNow());
      } catch (e) {
        snap.runtimeSnapshotError = String(e && e.message || e);
      }
    }
    return snap;
  }

  function reset() {
    state.metrics = emptyMap();
    state.counters = emptyMap();
    markTimeline = new Array(MAX_MARK_TIMELINE);
    markTimelineHead = 0;
    markTimelineCount = 0;
    longTaskLog = new Array(MAX_LONG_TASKS);
    longTaskHead = 0;
    longTaskCount = 0;
    state.lastResetAt = readNow();
    return summary();
  }

  function attachLegacyRenderKeys(api, renderState) {
    ['mode', 'fps', 'frames', 'skipped', 'longFrames', 'targetFps', 'displayHz', 'adaptiveDivisor', 'adaptiveKind', 'adaptivePressure', 'adaptiveFrameCostMs', 'foregroundFpsMode', 'interactionBoost', 'lastRenderAt', 'lastSampleAt'].forEach(function (key) {
      try {
        Object.defineProperty(api, key, {
          configurable: true,
          enumerable: false,
          get: function () {
            return renderState ? renderState[key] : undefined;
          },
          set: function (value) {
            if (renderState) renderState[key] = value;
          }
        });
      } catch (e) { }
    });
  }

  function registerRenderState(renderState) {
    state.renderState = renderState || null;
    attachLegacyRenderKeys(api, state.renderState);
    return api;
  }

  var api = {
    version: PERF_PROBE_VERSION,
    state: state,
    now: readNow,
    mark: mark,
    markSince: markSince,
    begin: begin,
    measure: measure,
    count: count,
    summary: summary,
    snapshot: snapshot,
    reset: reset,
    registerRenderState: registerRenderState
  };

  installLongTaskAttribution();
  window.__stellaflixPerf = api;
})();
