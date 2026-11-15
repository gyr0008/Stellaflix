'use strict';

// 汇总（B0-5/B0-6/B0-7）：把 runs/ 下的原始数据压成可重复性判定、热点 Top 清单与目标建议。
// 只读 runs/*.json，不重新跑应用。
//
// 原始数据 schema（与 BoundedSampler 对齐）：
//   samples[]        { t, phase, index, appMetrics[], renderer, rendererError, winProc }
//   fullSnapshots[]  { t, phase, index, at, renderPerf, renderer, viewport, heap, dom, perf, errors, longTaskSummary }

const fs = require('fs');
const path = require('path');
const {
  OUT_ROOT, RUNS_DIR, readJson, writeJson, mean, median, standardDeviation, percentile,
  linearSlope, round, truncate,
} = require('./util');

// 埋点名 → 源码坐标（B0-6 热点定位）
const HOTSPOT_SOURCE = {
  'frame.total': 'public/js/modules/11-main-loop.js:761（帧总成本 mark）',
  'renderer.render': 'public/js/modules/11-main-loop.js:752（WebGL 提交）',
  'camera.update': 'public/js/modules/11-main-loop.js:674（轨道相机解算）',
  'audio.analysis': 'public/js/modules/11-main-loop.js:588（FFT/节拍分析）',
  'visual.uniforms-preset': 'public/js/modules/11-main-loop.js:649（预设 uniform 写入）',
  'visual.cover-layers': 'public/js/modules/11-main-loop.js:654（封面层更新）',
  'visual.shelf-manager': 'public/js/modules/11-main-loop.js:658（3D 歌单架）',
  'visual.lyrics-particles': 'public/js/modules/11-main-loop.js:662（粒子歌词）',
  'visual.home-audio': 'public/js/modules/11-main-loop.js:666（首页音频可视化）',
  'visual.skull-particles': 'public/js/modules/11-main-loop.js:703（骷髅粒子）',
  'visual.sonic-topography': 'public/js/modules/11-main-loop.js:717（声波地形）',
  'visual.sonic-workshop': 'public/js/modules/11-main-loop.js:727（声波工坊）',
  'visual.stage-lyrics': 'public/js/modules/11-main-loop.js:731（舞台歌词）',
  'desktop.overlay-sync': 'public/js/modules/11-main-loop.js:735（桌面层同步）',
  'frame.skipped': 'public/js/modules/11-main-loop.js:133,149（掉帧计数）',
};
const FRAME_GATE_SOURCE = 'public/js/modules/00-state/08-desktop-render-power.js（collectFrameGateSnapshot / mainFrameGates）';

// 用户影响权重（B0-6 排序第三因子）：1.0=直接可感卡顿，0.6=间接影响，0.3=后台/罕见
const IMPACT = {
  'frame.total': 1.0,
  'renderer.render': 1.0,
  'camera.update': 0.7,
  'audio.analysis': 0.6,
  'visual.uniforms-preset': 0.5,
  'visual.cover-layers': 0.6,
  'visual.shelf-manager': 0.8,
  'visual.lyrics-particles': 0.7,
  'visual.home-audio': 0.6,
  'visual.skull-particles': 0.7,
  'visual.sonic-topography': 0.6,
  'visual.sonic-workshop': 0.6,
  'visual.stage-lyrics': 0.7,
  'desktop.overlay-sync': 0.3,
  'frame.skipped': 0.9,
};

function metricSource(name) {
  if (HOTSPOT_SOURCE[name]) return HOTSPOT_SOURCE[name];
  if (name.indexOf('frameGate.') === 0) return FRAME_GATE_SOURCE;
  return '未映射（需人工确认）';
}

function metricImpact(name) {
  if (IMPACT[name] != null) return IMPACT[name];
  if (name.indexOf('frameGate.') === 0) return 0.25;
  return 0.4;
}

function listRunFiles() {
  const out = [];
  if (!fs.existsSync(RUNS_DIR)) return out;
  for (const scenarioId of fs.readdirSync(RUNS_DIR).sort()) {
    const dir = path.join(RUNS_DIR, scenarioId);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const file of fs.readdirSync(dir).filter((f) => /^rep\d+\.json$/.test(f)).sort()) {
      out.push({ scenario: scenarioId, rep: Number(file.replace(/\D/g, '')), file: path.join(dir, file) });
    }
  }
  return out;
}

function seriesStats(series) {
  const cpu = series.map((p) => p.cpuPercent);
  const ws = series.map((p) => p.workingSetKB);
  const pb = series.map((p) => p.privateBytesKB);
  return {
    count: series.length,
    cpuMean: round(mean(cpu), 3),
    cpuP95: round(percentile(cpu, 0.95), 3),
    wsMeanKB: round(mean(ws)),
    wsMaxKB: round(Math.max(0, ...ws)),
    pbMeanKB: round(mean(pb)),
    pbMaxKB: round(Math.max(0, ...pb)),
    wsSlopePerHour: round(linearSlope(ws) * 3600, 1),
    pbSlopePerHour: round(linearSlope(pb) * 3600, 1),
  };
}

function phasesFromSamples(samples) {
  const phases = [];
  let current = null;
  for (const sample of samples) {
    const name = String(sample.phase || 'unknown');
    if (!current || current.name !== name) {
      current = { name, samples: [], firstT: sample.t, lastT: sample.t };
      phases.push(current);
    }
    current.samples.push(sample);
    current.lastT = sample.t;
  }
  return phases;
}

function collectLongTasks(samples) {
  // longTasks 是"最近 40 条"滑动窗口 + 累计计数；必须按 startTime 去重增量取，不能直接累加 count。
  const events = [];
  let cursor = -1;
  for (const sample of samples) {
    const list = (sample.renderer && sample.renderer.longTasks) || [];
    for (const item of list) {
      const start = Number(item && item.startTime) || 0;
      if (start > cursor) {
        cursor = start;
        events.push({ startTime: start, duration: Number(item && item.duration) || 0, phase: sample.phase, t: sample.t });
      }
    }
  }
  return events;
}

function collectErrors(samples) {
  const seen = new Set();
  const events = [];
  for (const sample of samples) {
    const list = (sample.renderer && sample.renderer.errors) || [];
    for (const item of list) {
      const at = Number(item && item.at) || 0;
      const message = String((item && item.message) || '').slice(0, 200);
      const key = at + '|' + message;
      if (seen.has(key)) continue;
      seen.add(key);
      events.push({ at, message, phase: sample.phase, source: String((item && item.source) || '').slice(0, 160), line: Number(item && item.line) || 0 });
    }
  }
  return events;
}

function summarizePhase(phase, rendererPid, longTaskEvents, errorEvents, intervalMs) {
  const renderer = { cpu: [], ws: [], pb: [] };
  const gpu = { cpu: [], ws: [], pb: [] };
  const heap = [];
  const dom = [];
  const fps = [];
  const skippedSeries = [];
  const longFramesSeries = [];
  for (const sample of phase.samples) {
    for (const proc of (sample.appMetrics || [])) {
      const type = String(proc.type || '');
      const isRenderer = (rendererPid && Number(proc.pid) === Number(rendererPid)) || (!rendererPid && type === 'Tab');
      if (isRenderer) {
        renderer.cpu.push(Number(proc.cpuPercent) || 0);
        renderer.ws.push(Number(proc.workingSetKB) || 0);
        renderer.pb.push(Number(proc.privateBytesKB) || 0);
      } else if (type === 'GPU') {
        gpu.cpu.push(Number(proc.cpuPercent) || 0);
        gpu.ws.push(Number(proc.workingSetKB) || 0);
        gpu.pb.push(Number(proc.privateBytesKB) || 0);
      }
    }
    const r = sample.renderer || {};
    const heapBytes = r.heap && Number(r.heap.usedJSHeapSize);
    if (Number.isFinite(heapBytes)) heap.push(heapBytes / 1048576);
    if (Number.isFinite(Number(r.dom && r.dom.nodes))) dom.push(Number(r.dom.nodes));
    if (Number.isFinite(Number(r.renderPerf && r.renderPerf.fps))) fps.push(Number(r.renderPerf.fps));
    if (r.renderPerf) {
      skippedSeries.push({ t: sample.t, v: Number(r.renderPerf.skipped) || 0 });
      longFramesSeries.push({ t: sample.t, v: Number(r.renderPerf.longFrames) || 0 });
    }
  }
  const delta = (series) => {
    if (!series.length) return null;
    const first = series[0].v;
    const last = series[series.length - 1].v;
    return last >= first ? last - first : last;
  };
  const perHour = (values) => {
    if (!values || values.length < 2 || !(Number(intervalMs) > 0)) return null;
    return linearSlope(values) * (3600000 / Number(intervalMs));
  };
  const phaseLongTasks = longTaskEvents.filter((e) => e.phase === phase.name);
  return {
    name: phase.name,
    samples: phase.samples.length,
    durationMs: Math.max(0, phase.lastT - phase.firstT),
    rendererCpuMean: round(mean(renderer.cpu), 3),
    rendererCpuP95: round(percentile(renderer.cpu, 0.95), 3),
    rendererWsMeanKB: round(mean(renderer.ws)),
    rendererWsMaxKB: round(Math.max(0, ...renderer.ws)),
    rendererPbMeanKB: round(mean(renderer.pb)),
    rendererPbMaxKB: round(Math.max(0, ...renderer.pb)),
    gpuCpuMean: round(mean(gpu.cpu), 3),
    gpuCpuP95: round(percentile(gpu.cpu, 0.95), 3),
    gpuWsMaxKB: round(Math.max(0, ...gpu.ws)),
    heapMeanMB: round(mean(heap), 1),
    heapMaxMB: round(Math.max(0, ...heap), 1),
    domMax: Math.max(0, ...dom),
    fpsMean: round(mean(fps), 1),
    fpsMin: round(Math.min(...fps, 0), 1),
    skippedDelta: delta(skippedSeries),
    longFramesDelta: delta(longFramesSeries),
    longTaskCount: phaseLongTasks.length,
    longTaskTotalMs: round(phaseLongTasks.reduce((a, b) => a + b.duration, 0), 1),
    longTaskMaxMs: round(Math.max(0, ...phaseLongTasks.map((e) => e.duration)), 1),
    errorCount: errorEvents.filter((e) => e.phase === phase.name).length,
    rendererPbSlopeKBPerHour: round(perHour(renderer.pb), 1),
    heapSlopeMBPerHour: round(perHour(heap), 2),
  };
}

function metricIntervals(run) {
  const snapshots = run.fullSnapshots || [];
  const intervals = [];
  for (let i = 1; i < snapshots.length; i += 1) {
    const prev = snapshots[i - 1];
    const cur = snapshots[i];
    const prevTop = ((prev.perf && prev.perf.topByTotal) || []);
    const curTop = ((cur.perf && cur.perf.topByTotal) || []);
    const prevMap = new Map(prevTop.map((m) => [m.name, m]));
    const curMap = new Map(curTop.map((m) => [m.name, m]));
    const names = new Set([...prevMap.keys(), ...curMap.keys()]);
    const dtSec = Math.max(0.1, ((cur.t || cur.at || 0) - (prev.t || prev.at || 0)) / 1000);
    for (const name of names) {
      const before = prevMap.get(name) || { count: 0, totalMs: 0 };
      const after = curMap.get(name) || { count: 0, totalMs: 0 };
      const countDelta = Math.max(0, Number(after.count) - Number(before.count));
      const totalDelta = Math.max(0, Number(after.totalMs) - Number(before.totalMs));
      intervals.push({
        name,
        phase: cur.phase || '',
        countDelta,
        totalMsDelta: round(totalDelta, 3),
        perSec: round(countDelta / dtSec, 2),
        avgMs: countDelta > 0 ? round(totalDelta / countDelta, 4) : 0,
        maxMs: Number(after.maxMs) || 0,
      });
    }
  }
  return intervals;
}

function summarizeRun(entry) {
  const data = entry.data;
  const samples = data.samples || [];
  const rendererPid = data.window && data.window.rendererPid;
  const longTaskEvents = collectLongTasks(samples);
  const errorEvents = collectErrors(samples);
  const intervalMs = (data.sampler && data.sampler.intervalMs) || 1000;
  const phases = phasesFromSamples(samples).map((p) => summarizePhase(p, rendererPid, longTaskEvents, errorEvents, intervalMs));
  const overall = summarizePhase(
    { name: 'overall', samples, firstT: samples[0] ? samples[0].t : 0, lastT: samples.length ? samples[samples.length - 1].t : 0 },
    rendererPid,
    longTaskEvents,
    errorEvents,
    intervalMs
  );

  // 阶段前缀窗口：S6 的 long-run:<tick> 之类按前缀合并，用于长时斜率。
  const windows = {};
  for (const sample of samples) {
    const name = String(sample.phase || 'unknown');
    const key = name.indexOf(':') >= 0 ? name.slice(0, name.indexOf(':')) : name;
    if (!windows[key]) windows[key] = { name: key, samples: [], firstT: sample.t, lastT: sample.t };
    windows[key].samples.push(sample);
    windows[key].lastT = sample.t;
  }
  const windowStats = Object.keys(windows).sort().map((k) => summarizePhase(windows[k], rendererPid, longTaskEvents, errorEvents, intervalMs));

  const series = {};
  const ensure = (key) => { if (!series[key]) series[key] = []; return series[key]; };
  for (const sample of samples) {
    let rendererChosen = null;
    for (const proc of (sample.appMetrics || [])) {
      if (rendererPid && Number(proc.pid) === Number(rendererPid)) { rendererChosen = proc; break; }
    }
    if (rendererChosen) {
      const arr = ensure('Renderer');
      arr.push({ t: sample.t, cpuPercent: Number(rendererChosen.cpuPercent) || 0, workingSetKB: Number(rendererChosen.workingSetKB) || 0, privateBytesKB: Number(rendererChosen.privateBytesKB) || 0 });
    }
    for (const proc of (sample.appMetrics || [])) {
      const type = String(proc.type || '');
      if (type === 'GPU' || type === 'Browser' || type === 'Utility') {
        const arr = ensure(type);
        arr.push({ t: sample.t, cpuPercent: Number(proc.cpuPercent) || 0, workingSetKB: Number(proc.workingSetKB) || 0, privateBytesKB: Number(proc.privateBytesKB) || 0 });
      }
    }
    for (const proc of ((sample.winProc && sample.winProc.external) || [])) {
      const arr = ensure('External');
      arr.push({ t: sample.t, cpuPercent: 0, workingSetKB: Number(proc.workingSetKB) || 0, privateBytesKB: Number(proc.privateMemoryKB) || 0 });
    }
  }

  // 纹理/几何体：来自完整快照（每 30 点一次），按阶段取峰值
  const rendererSeries = (data.fullSnapshots || []).map((snap) => ({
    phase: snap.phase || '',
    textures: snap.renderer && Number(snap.renderer.textures) || 0,
    geometries: snap.renderer && Number(snap.renderer.geometries) || 0,
    calls: snap.renderer && Number(snap.renderer.calls) || 0,
  }));

  return {
    scenario: entry.scenario,
    rep: entry.rep,
    file: entry.file,
    runMs: data.runMs || 0,
    sampleCount: samples.length,
    truncated: !!(data.sampler && data.sampler.truncated),
    window: data.window || null,
    phases,
    windows: windowStats,
    overall,
    processSeries: Object.keys(series).reduce((acc, key) => { acc[key] = seriesStats(series[key]); return acc; }, {}),
    rendererSeries,
    metricIntervals: metricIntervals(data),
    longTasks: { count: longTaskEvents.length, maxMs: round(Math.max(0, ...longTaskEvents.map((e) => e.duration)), 1), totalMs: round(longTaskEvents.reduce((a, b) => a + b.duration, 0), 1) },
    errors: { count: errorEvents.length, samples: errorEvents.slice(0, 40) },
    facts: extractFacts(entry.scenario, data),
    uncovered: (data.events || []).filter((e) => e.kind === 'uncovered').map((e) => e.text),
    notes: (data.events || []).filter((e) => e.kind === 'note').map((e) => e.text),
    error: data.error || null,
  };
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

// 从每轮 result / finalSnapshot 中抽取「功能与视觉检查」事实，供报告使用。
function extractFacts(scenarioId, data) {
  const result = data.result || {};
  const snap = data.finalSnapshot || {};
  const facts = {};
  const set = (key, value) => { if (value != null) facts[key] = value; };
  if (scenarioId === 'S0') {
    set('hydrateTracks', result.tracks && result.tracks.queueLength);
    set('startupDomContentLoadedMs', result.startup && result.startup.navigation && num(result.startup.navigation.domContentLoaded));
    set('startupLoadEventEndMs', result.startup && result.startup.navigation && num(result.startup.navigation.loadEventEnd));
    set('firstPaintMs', result.startup && Array.isArray(result.startup.paint) ? (result.startup.paint[0] && num(result.startup.paint[0].startTime)) : null);
    set('fpsMode', result.final && result.final.fpsMode);
    set('bodyClass', snap.bodyClass || null);
    set('displayHz', snap.viewport && num(snap.viewport.displayHz));
    set('renderPixelRatio', snap.viewport && num(snap.viewport.renderPixelRatio));
    set('canvas', snap.viewport ? `${snap.viewport.canvasWidth}x${snap.viewport.canvasHeight}` : null);
  } else if (scenarioId === 'S1') {
    set('queueLength', result.tracks && result.tracks.queueLength);
    set('flacIdx', result.tracks && num(result.tracks.flacIdx));
    set('mp3Idx', result.tracks && num(result.tracks.mp3Idx));
    set('flacPlaying', result.flac && result.flac.playing);
    set('flacSong', result.flacState && result.flacState.song && result.flacState.song.name);
    set('flacReadyState', result.flacState && result.flacState.audio && num(result.flacState.audio.readyState));
    set('mp3Playing', result.mp3 && result.mp3.playing);
    set('mp3Song', result.mp3State && result.mp3State.song && result.mp3State.song.name);
    set('mp3ReadyState', result.mp3State && result.mp3State.audio && num(result.mp3State.audio.readyState));
    set('texturesMax', data.fullSnapshots ? Math.max(0, ...data.fullSnapshots.map((s) => (s.renderer && Number(s.renderer.textures)) || 0)) : null);
  } else if (scenarioId === 'S2') {
    set('queueLength', result.tracks && result.tracks.queueLength);
    set('axisScrollHeight', result.axis && num(result.axis.scrollHeight));
    set('axisClientHeight', result.axis && num(result.axis.clientHeight));
    set('axisDomNodes', result.axis && num(result.axis.domNodes));
    set('scrollFinalTop', result.scroll && num(result.scroll.finalScrollTop));
    set('scrollMax', result.scroll && num(result.scroll.max));
    set('scrollDomNodes', result.scroll && num(result.scroll.domNodes));
    set('visibleImages', result.scroll && num(result.scroll.visibleImages));
  } else if (scenarioId === 'S3') {
    set('openOk', result.open && result.open.ok);
    set('openDispatched', result.open && result.open.dispatched);
    set('videoWidth', result.stateAfterOpen && result.stateAfterOpen.video && num(result.stateAfterOpen.video.width));
    set('videoHeight', result.stateAfterOpen && result.stateAfterOpen.video && num(result.stateAfterOpen.video.height));
    set('videoDuration', result.stateDuring && result.stateDuring.video && num(result.stateDuring.video.duration));
    set('videoReadyState', result.stateDuring && result.stateDuring.video && num(result.stateDuring.video.readyState));
    set('qualityTotal', result.lastQuality && num(result.lastQuality.total));
    set('qualityDropped', result.lastQuality && num(result.lastQuality.dropped));
    set('dropRatePct', result.lastQuality && result.lastQuality.total ? round((num(result.lastQuality.dropped) / num(result.lastQuality.total)) * 100, 2) : null);
  } else if (scenarioId === 'S4') {
    set('roundsPlanned', num(result.roundsPlanned));
    set('heapBefore', result.before && num(result.before.heapMB));
    set('heapAfter', result.after && num(result.after.heapMB));
    set('heapSettled', result.settled && num(result.settled.heapMB));
    set('texturesBefore', result.before && result.before.renderer && num(result.before.renderer.textures));
    set('texturesAfter', result.after && result.after.renderer && num(result.after.renderer.textures));
    set('texturesSettled', result.settled && result.settled.renderer && num(result.settled.renderer.textures));
    set('geometriesAfter', result.after && result.after.renderer && num(result.after.renderer.geometries));
    set('listenersBefore', result.listeners && result.listeners.before && num(result.listeners.before.total));
    set('listenersAfter', result.listeners && result.listeners.after && num(result.listeners.after.total));
    set('iframesAfter', result.after && num(result.after.iframes));
  } else if (scenarioId === 'S5') {
    const variants = result.variants || {};
    for (const key of Object.keys(variants)) {
      const v = variants[key] || {};
      const s = v.snapshot || {};
      set(`variant_${key}_deepSleep`, s.deepSleep);
      set(`variant_${key}_fps`, s.render && num(s.render.fps));
      set(`variant_${key}_targetFps`, s.viewport && num(s.viewport.targetFps));
      set(`variant_${key}_renderPixelRatio`, s.viewport && num(s.viewport.renderPixelRatio));
      set(`variant_${key}_canvas`, s.viewport ? `${s.viewport.canvasWidth}x${s.viewport.canvasHeight}` : null);
      set(`variant_${key}_enabled`, v.enable && (v.enable.desktopLyrics != null ? v.enable.desktopLyrics : v.enable.coverWallpaper));
      set(`variant_${key}_minimized`, v.state && v.state.minimized);
    }
  } else if (scenarioId === 'S6') {
    set('long', result.long);
    set('durationMs', num(result.durationMs));
    set('ticks', Array.isArray(result.ticks) ? result.ticks.length : null);
    set('heapFirst', Array.isArray(result.ticks) && result.ticks[0] ? num(result.ticks[0].heapMB) : null);
    set('heapLast', Array.isArray(result.ticks) && result.ticks.length ? num(result.ticks[result.ticks.length - 1].heapMB) : null);
    set('playingLast', Array.isArray(result.ticks) && result.ticks.length ? result.ticks[result.ticks.length - 1].playing : null);
    set('finalHeapMB', result.final && num(result.final.heapMB));
    // QA 离屏窗口被外部最小化后会进入 deep sleep，长轮的"活跃渲染期"只能算到该时刻之前。
    const samples = Array.isArray(data.samples) ? data.samples : [];
    const t0 = samples.length ? samples[0].t : 0;
    let deepAt = null;
    const pbSeries = [];
    for (const s of samples) {
      const st = s.renderer && s.renderer.desktopRuntimeState;
      if (st && st.minimized === true && deepAt == null) deepAt = s.t - t0;
      const tab = (s.appMetrics || []).find((m) => m.type === 'Tab');
      if (tab && Number(tab.privateBytesKB) > 0) pbSeries.push({ t: s.t - t0, pb: Number(tab.privateBytesKB) });
    }
    if (deepAt != null) {
      set('deepSleepAtMin', round(deepAt / 60000, 1));
      const lrStart = samples.find((s) => String(s.phase || '').indexOf('long-run') === 0);
      const lrT0 = lrStart ? lrStart.t - t0 : 0;
      const active = pbSeries.filter((r) => r.t >= lrT0 && r.t < deepAt);
      if (active.length > 1) {
        set('activePbStartMB', round(active[0].pb / 1024, 0));
        set('activePbEndMB', round(active[active.length - 1].pb / 1024, 0));
        set('activePbDeltaMB', round((active[active.length - 1].pb - active[0].pb) / 1024, 0));
        set('activePbMaxMB', round(Math.max.apply(null, active.map((r) => r.pb)) / 1024, 0));
        const tail = active.slice(Math.floor(active.length * 0.75));
        set('activePbPlateauMB', round(median(tail.map((r) => r.pb)) / 1024, 0));
      }
    }
    if (pbSeries.length) set('pbMaxMB', round(Math.max.apply(null, pbSeries.map((r) => r.pb)) / 1024, 0));
  } else if (scenarioId === 'S7') {
    const faults = Array.isArray(result.faults) ? result.faults : [];
    faults.forEach((f, i) => {
      set(`fault${i + 1}_name`, f.name);
      set(`fault${i + 1}_recovered`, f.recovered ? (f.recovered.ok === false ? false : true) : null);
      set(`fault${i + 1}_recoveredMs`, num(f.recoveredMs));
      set(`fault${i + 1}_killed`, num(f.killed));
      set(`fault${i + 1}_unresponsiveEvents`, num(f.unresponsiveEvents));
    });
    const ev = result.events || {};
    set('renderProcessGone', Array.isArray(ev.renderProcessGone) ? ev.renderProcessGone.length : null);
    set('childProcessGone', Array.isArray(ev.childProcessGone) ? ev.childProcessGone.length : null);
    set('gpuCrashed', Array.isArray(ev.gpuCrashed) ? ev.gpuCrashed.length : null);
    set('unresponsiveEvents', Array.isArray(ev.unresponsive) ? ev.unresponsive.length : null);
    set('responsiveEvents', Array.isArray(ev.responsive) ? ev.responsive.length : null);
  }
  facts.__uncovered = (data.events || []).filter((e) => e.kind === 'uncovered').map((e) => e.text);
  return facts;
}

function statOf(arr) {
  const list = arr.filter((v) => v != null && Number.isFinite(Number(v))).map(Number);
  if (!list.length) return null;
  return {
    mean: round(mean(list), 2),
    median: round(median(list), 2),
    p5: round(percentile(list, 0.05), 2),
    p95: round(percentile(list, 0.95), 2),
    sd: round(standardDeviation(list), 2),
    min: round(Math.min(...list), 2),
    max: round(Math.max(...list), 2),
  };
}

function cvOf(arr) {
  const list = arr.filter((v) => v != null && Number.isFinite(Number(v))).map(Number);
  if (list.length < 2) return null;
  const m = mean(list);
  return m > 0 ? round((standardDeviation(list) / Math.abs(m)) * 100, 1) : null;
}

function aggregateScenario(runStatsList) {
  const byPhase = new Map();
  for (const run of runStatsList) {
    for (const phase of run.phases) {
      if (!byPhase.has(phase.name)) byPhase.set(phase.name, []);
      byPhase.get(phase.name).push(phase);
    }
  }
  const factMap = new Map();
  for (const run of runStatsList) {
    const facts = run.facts || {};
    for (const key of Object.keys(facts)) {
      if (key === '__uncovered') continue;
      if (!factMap.has(key)) factMap.set(key, []);
      factMap.get(key).push(facts[key]);
    }
  }
  const facts = {};
  for (const [key, values] of factMap.entries()) {
    const numeric = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
    if (numeric.length === values.length && numeric.length > 0) {
      facts[key] = statOf(numeric);
    } else {
      const uniq = [];
      for (const v of values) {
        const text = String(v);
        if (uniq.indexOf(text) < 0) uniq.push(text);
      }
      facts[key] = uniq.slice(0, 8);
    }
  }

  const phases = [];
  for (const [name, list] of byPhase.entries()) {
    phases.push({
      name,
      reps: list.length,
      durationMs: statOf(list.map((p) => p.durationMs)),
      rendererCpuMean: statOf(list.map((p) => p.rendererCpuMean)),
      rendererCpuCvPct: cvOf(list.map((p) => p.rendererCpuMean)),
      rendererPrivateBytesMaxKB: statOf(list.map((p) => p.rendererPbMaxKB)),
      rendererPrivateBytesCvPct: cvOf(list.map((p) => p.rendererPbMaxKB)),
      rendererWorkingSetMaxKB: statOf(list.map((p) => p.rendererWsMaxKB)),
      gpuCpuMean: statOf(list.map((p) => p.gpuCpuMean)),
      heapMaxMB: statOf(list.map((p) => p.heapMaxMB)),
      fpsMean: statOf(list.map((p) => p.fpsMean)),
      longTaskCount: statOf(list.map((p) => p.longTaskCount)),
      longTaskMaxMs: statOf(list.map((p) => p.longTaskMaxMs)),
      skippedDelta: statOf(list.map((p) => p.skippedDelta)),
      longFramesDelta: statOf(list.map((p) => p.longFramesDelta)),
      errorCount: statOf(list.map((p) => p.errorCount)),
      rendererPbSlopeKBPerHour: statOf(list.map((p) => p.rendererPbSlopeKBPerHour)),
      heapSlopeMBPerHour: statOf(list.map((p) => p.heapSlopeMBPerHour)),
    });
  }
  phases.sort((a, b) => a.name.localeCompare(b.name));
  const byWindow = new Map();
  for (const r of runStatsList) {
    for (const w of r.windows || []) {
      if (!byWindow.has(w.name)) byWindow.set(w.name, []);
      byWindow.get(w.name).push(w);
    }
  }
  const windows = [];
  for (const [name, list] of byWindow.entries()) {
    windows.push({
      name,
      reps: list.length,
      samples: statOf(list.map((w) => w.samples)),
      durationMs: statOf(list.map((w) => w.durationMs)),
      rendererPbSlopeKBPerHour: statOf(list.map((w) => w.rendererPbSlopeKBPerHour)),
      heapSlopeMBPerHour: statOf(list.map((w) => w.heapSlopeMBPerHour)),
      rendererPrivateBytesMaxKB: statOf(list.map((w) => w.rendererPbMaxKB)),
      heapMaxMB: statOf(list.map((w) => w.heapMaxMB)),
      fpsMean: statOf(list.map((w) => w.fpsMean)),
      longTaskCount: statOf(list.map((w) => w.longTaskCount)),
      longTaskMaxMs: statOf(list.map((w) => w.longTaskMaxMs)),
      errorCount: statOf(list.map((w) => w.errorCount)),
    });
  }
  windows.sort((a, b) => a.name.localeCompare(b.name));
  const overall = runStatsList.map((r) => r.overall);
  const allRendererSeries = runStatsList.flatMap((r) => r.rendererSeries);
  return {
    reps: runStatsList.length,
    totalSamples: runStatsList.reduce((a, r) => a + r.sampleCount, 0),
    errors: runStatsList.reduce((a, r) => a + r.errors.count, 0),
    phases,
    windows,
    overall: {
      rendererCpuMean: round(mean(overall.map((o) => o.rendererCpuMean).filter((v) => Number.isFinite(v)).concat([0])), 3),
      rendererPrivateBytesMaxKB: round(Math.max(0, ...overall.map((o) => o.rendererPbMaxKB).filter((v) => Number.isFinite(v)).concat([0]))),
      heapMaxMB: round(Math.max(0, ...overall.map((o) => o.heapMaxMB).filter((v) => Number.isFinite(v)).concat([0])), 1),
      longTaskMaxMs: round(Math.max(0, ...overall.map((o) => o.longTaskMaxMs).filter((v) => Number.isFinite(v)).concat([0])), 1),
      longTaskCount: overall.reduce((a, o) => a + o.longTaskCount, 0),
    },
    texturesMax: allRendererSeries.reduce((a, b) => Math.max(a, b.textures), 0),
    geometriesMax: allRendererSeries.reduce((a, b) => Math.max(a, b.geometries), 0),
    facts,
    runs: runStatsList.map((r) => ({
      rep: r.rep, samples: r.sampleCount, runMs: r.runMs, errors: r.errors.count,
      truncated: r.truncated, file: path.relative(OUT_ROOT, r.file),
    })),
  };
}

function hotspotTable(runStatsList) {
  const totals = new Map();
  let totalRunMs = 0;
  for (const run of runStatsList) {
    totalRunMs += run.runMs || 0;
    for (const interval of run.metricIntervals) {
      const row = totals.get(interval.name) || { name: interval.name, count: 0, totalMs: 0, maxMs: 0, phases: new Set(), byPhase: new Map() };
      row.count += interval.countDelta;
      row.totalMs += interval.totalMsDelta;
      row.maxMs = Math.max(row.maxMs, Number(interval.maxMs) || 0);
      if (interval.phase) {
        row.phases.add(interval.phase);
        const per = row.byPhase.get(interval.phase) || { count: 0, totalMs: 0 };
        per.count += interval.countDelta;
        per.totalMs += interval.totalMsDelta;
        row.byPhase.set(interval.phase, per);
      }
      totals.set(interval.name, row);
    }
  }
  const hours = Math.max(1e-6, totalRunMs / 3600000);
  const rows = Array.from(totals.values()).map((row) => {
    const frequencyHz = row.count / Math.max(1e-6, totalRunMs / 1000);
    const impact = metricImpact(row.name);
    return {
      name: row.name,
      source: metricSource(row.name),
      count: Math.round(row.count),
      totalMs: round(row.totalMs, 1),
      avgMs: row.count > 0 ? round(row.totalMs / row.count, 4) : 0,
      maxMs: round(row.maxMs, 2),
      frequencyHz: round(frequencyHz, 2),
      perHour: round(row.count / hours, 0),
      impact,
      score: round(row.totalMs * frequencyHz * impact, 1),
      phases: Array.from(row.phases).sort().slice(0, 8),
      byPhase: Array.from(row.byPhase.entries())
        .map(([phase, per]) => ({ phase, count: Math.round(per.count), totalMs: round(per.totalMs, 1) }))
        .sort((a, b) => b.totalMs - a.totalMs)
        .slice(0, 6),
    };
  });
  rows.sort((a, b) => b.score - a.score);
  return { totalRunMs, hours: round(hours, 2), rows };
}

function buildSummary() {
  const files = listRunFiles();
  const runs = [];
  for (const entry of files) {
    const data = readJson(entry.file, null);
    if (!data) continue;
    runs.push({ scenario: entry.scenario, rep: entry.rep, file: entry.file, data });
  }
  runs.sort((a, b) => a.scenario.localeCompare(b.scenario) || a.rep - b.rep);
  const runStats = runs.map(summarizeRun);
  const byScenario = new Map();
  for (const stat of runStats) {
    if (!byScenario.has(stat.scenario)) byScenario.set(stat.scenario, []);
    byScenario.get(stat.scenario).push(stat);
  }
  const scenarios = [];
  for (const [scenarioId, list] of byScenario.entries()) {
    scenarios.push({ id: scenarioId, ...aggregateScenario(list) });
  }
  scenarios.sort((a, b) => a.id.localeCompare(b.id));
  const hotspots = hotspotTable(runStats);
  const uncovered = [];
  for (const stat of runStats) {
    for (const text of stat.uncovered) {
      const key = stat.scenario + '|' + text;
      if (!uncovered.find((u) => u.key === key)) uncovered.push({ key, scenario: stat.scenario, text });
    }
  }
  return {
    schema: 1,
    generatedAt: new Date().toISOString(),
    runCount: runs.length,
    sampleCount: runStats.reduce((a, r) => a + r.sampleCount, 0),
    errorCount: runStats.reduce((a, r) => a + r.errors.count, 0),
    sampler: runs.length && runs[0].data && runs[0].data.sampler
      ? Object.assign({}, runs[0].data.sampler, {
          maxCollected: Math.max.apply(null, runs.map((r) => (r.data && r.data.sampler && r.data.sampler.collected) || 0)),
          runsTruncated: runs.filter((r) => r.data && r.data.sampler && r.data.sampler.truncated).length,
        })
      : null,
    scenarios,
    hotspots,
    uncovered,
    environment: readJson(path.join(OUT_ROOT, 'environment.json'), null),
  };
}

module.exports = {
  buildSummary,
  metricSource,
  metricImpact,
  HOTSPOT_SOURCE,
  IMPACT,
  // B5 对比总表复用：单轮汇总 / 场景聚合 / 热点表（与 report.js 同一实现，避免口径分叉）
  summarizeRun,
  aggregateScenario,
  hotspotTable,
  collectLongTasks,
};
