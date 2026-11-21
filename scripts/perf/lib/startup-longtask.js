'use strict';

// 启动路径长任务专项纯函数层 —— B5 §9 待办 2。
// 数据来自 BoundedSampler 产物里的 renderer.perfLongTasks（产品探针 09-performance-probe.js
// 的 longTask 归因：mark / lastMark / gapFromLastMarkMs / startTime / duration）。
// 本文件只做纯计算与归类，不做 I/O。
//
// 归类口径（阶段）：
//   pre-mark    mark 与 lastMark 都为 null → 首帧前 / 库水合早期（splash 尚未渲染）
//   in-frame    mark 非空            → 长任务整体落在主循环某段 mark 内
//   frame-gap   lastMark 非空        → 帧间隙任务，按 lastMark 再分 splash / main-loop / hydration / other

const { percentile, round } = require('./util');

const STAGE_LABELS = {
  'pre-mark': '首帧前 / 库水合早期',
  'in-frame': '主循环内（mark 进行中）',
  'frame-gap:splash': 'splash 渲染间隙',
  'frame-gap:main-loop': '主循环帧间隙',
  'frame-gap:hydration': '库水合 / 规则加载间隙',
  'frame-gap:other': '其他帧间隙',
};

function classifyLongTask(task) {
  const mark = task && task.mark ? String(task.mark) : null;
  const lastMark = task && task.lastMark ? String(task.lastMark) : null;
  if (mark) {
    return { stage: 'in-frame', stageLabel: STAGE_LABELS['in-frame'], mark, lastMark };
  }
  if (!lastMark) {
    return { stage: 'pre-mark', stageLabel: STAGE_LABELS['pre-mark'], mark: null, lastMark: null };
  }
  let kind = 'other';
  if (lastMark.indexOf('splash') >= 0) kind = 'splash';
  else if (lastMark.indexOf('frame.total') >= 0) kind = 'main-loop';
  else if (lastMark.indexOf('rulesLoad') >= 0 || lastMark.indexOf('kazumi') >= 0 || lastMark.indexOf('hydrat') >= 0) kind = 'hydration';
  const stage = 'frame-gap:' + kind;
  return { stage, stageLabel: STAGE_LABELS[stage] || STAGE_LABELS['frame-gap:other'], mark: null, lastMark };
}

// 从一轮 run JSON 中收集长任务：跨 sample 去重（产品探针的 longTasks 是滚动切片），
// 并给出渲染时间 → 墙钟时间的映射（epoch = wall t − rendererNow，取中位数）。
function collectRunLongTasks(run, options) {
  const opts = options || {};
  const windowMs = Number(opts.windowMs) || 5000;
  const samples = run && Array.isArray(run.samples) ? run.samples : [];
  const deltas = [];
  for (const sample of samples) {
    const rendererNow = sample && sample.renderer ? Number(sample.renderer.rendererNow) : NaN;
    if (sample && Number.isFinite(Number(sample.t)) && Number.isFinite(rendererNow)) {
      deltas.push(Number(sample.t) - rendererNow);
    }
  }
  const epochMs = deltas.length ? round(percentile(deltas, 0.5), 1) : null;
  const seen = new Set();
  const tasks = [];
  for (const sample of samples) {
    const list = sample && sample.renderer && Array.isArray(sample.renderer.perfLongTasks)
      ? sample.renderer.perfLongTasks : [];
    for (const raw of list) {
      const startTime = Number(raw && raw.startTime);
      const duration = Number(raw && raw.duration);
      if (!Number.isFinite(startTime) || !Number.isFinite(duration) || duration <= 0) continue;
      // 去重键用任务自身属性；不要并入 sample.phase（同一任务会跨 sample 重复出现，
      // 而 phase 逐 sample 变化，并入会导致漏去重）。
      const key = startTime + '|' + duration + '|' + (raw && raw.mark ? String(raw.mark) : '') + '|'
        + (raw && raw.lastMark ? String(raw.lastMark) : '') + '|'
        + (raw && Number.isFinite(Number(raw.gapFromLastMarkMs)) ? String(raw.gapFromLastMarkMs) : '');
      if (seen.has(key)) continue;
      seen.add(key);
      const classified = classifyLongTask(raw);
      const gap = raw && Number.isFinite(Number(raw.gapFromLastMarkMs)) ? Number(raw.gapFromLastMarkMs) : null;
      tasks.push({
        startTime,
        duration,
        mark: classified.mark,
        lastMark: classified.lastMark,
        gapFromLastMarkMs: gap,
        phase: (sample && sample.phase) || null,
        wallMs: epochMs != null ? Math.round(epochMs + startTime) : null,
        stage: classified.stage,
        stageLabel: classified.stageLabel,
        startup: startTime < windowMs,
      });
    }
  }
  tasks.sort((a, b) => a.startTime - b.startTime || b.duration - a.duration);
  return {
    scenario: (run && run.scenario) || null,
    rep: (run && run.rep) || null,
    windowMs,
    epochMs,
    windowFoundMs: run && run.timings ? Number(run.timings.windowFoundMs) || null : null,
    tasks,
  };
}

function summarizeTasks(collect, options) {
  const opts = options || {};
  const windowMs = Number(opts.windowMs) || (collect && collect.windowMs) || 5000;
  const startup = (collect && Array.isArray(collect.tasks) ? collect.tasks : []).filter((t) => t.startTime < windowMs);
  const byStage = {};
  for (const task of startup) {
    const bucket = byStage[task.stage] || (byStage[task.stage] = {
      stage: task.stage,
      stageLabel: task.stageLabel,
      count: 0,
      maxDuration: 0,
      totalDuration: 0,
      maxTask: null,
    });
    bucket.count += 1;
    bucket.totalDuration += task.duration;
    if (task.duration > bucket.maxDuration) {
      bucket.maxDuration = task.duration;
      bucket.maxTask = task;
    }
  }
  const durations = startup.map((t) => t.duration);
  const maxTask = startup.reduce((acc, t) => (!acc || t.duration > acc.duration ? t : acc), null);
  return {
    windowMs,
    total: startup.length,
    maxDuration: maxTask ? maxTask.duration : 0,
    p95Duration: durations.length ? round(percentile(durations, 0.95), 1) : 0,
    byStage,
    stages: Object.keys(byStage).map((key) => key),
    maxTask,
    tasks: startup,
  };
}

function medianOf(values) {
  const list = (Array.isArray(values) ? values : []).map(Number).filter((v) => Number.isFinite(v));
  return list.length ? round(percentile(list, 0.5), 1) : 0;
}

function buildReport(entries, options) {
  const opts = options || {};
  const windowMs = Number(opts.windowMs) || 5000;
  const byScenario = new Map();
  for (const entry of (Array.isArray(entries) ? entries : [])) {
    if (!entry || !entry.run) continue;
    const collect = collectRunLongTasks(entry.run, { windowMs });
    const summary = summarizeTasks(collect, { windowMs });
    const key = String(entry.scenario || collect.scenario || 'UNKNOWN');
    if (!byScenario.has(key)) byScenario.set(key, { scenario: key, reps: [] });
    byScenario.get(key).reps.push({
      rep: entry.rep != null ? entry.rep : collect.rep,
      file: entry.file || null,
      windowFoundMs: collect.windowFoundMs,
      summary,
      tasks: summary.tasks,
    });
  }
  const scenarios = [];
  for (const [scenario, group] of Array.from(byScenario.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
    const stageNames = new Set();
    for (const rep of group.reps) for (const key of rep.summary.stages) stageNames.add(key);
    const stages = Array.from(stageNames).sort().map((stage) => {
      const reps = group.reps.map((rep) => rep.summary.byStage[stage]).filter(Boolean);
      const maxDurations = reps.map((bucket) => bucket.maxDuration);
      const representative = reps.reduce((acc, bucket) => (!acc || bucket.maxDuration > acc.maxDuration ? bucket : acc), null);
      return {
        stage,
        stageLabel: representative ? representative.stageLabel : STAGE_LABELS[stage] || stage,
        repCount: reps.length,
        totalCount: reps.reduce((a, b) => a + b.count, 0),
        maxDuration: maxDurations.length ? Math.max.apply(null, maxDurations) : 0,
        medianMaxDuration: medianOf(maxDurations),
        maxTask: representative ? representative.maxTask : null,
      };
    });
    const maxDurations = group.reps.map((rep) => rep.summary.maxDuration);
    scenarios.push({
      scenario,
      reps: group.reps.length,
      windowMs,
      totalTasks: group.reps.reduce((a, rep) => a + rep.summary.total, 0),
      maxDuration: maxDurations.length ? Math.max.apply(null, maxDurations) : 0,
      medianMaxDuration: medianOf(maxDurations),
      medianP95Duration: medianOf(group.reps.map((rep) => rep.summary.p95Duration)),
      stages,
      runs: group.reps.map((rep) => ({
        rep: rep.rep,
        file: rep.file,
        windowFoundMs: rep.windowFoundMs,
        total: rep.summary.total,
        maxDuration: rep.summary.maxDuration,
        p95Duration: rep.summary.p95Duration,
        tasks: rep.tasks,
      })),
    });
  }
  return {
    schema: 1,
    kind: 'startup-longtask-attribution',
    windowMs,
    generatedAt: Date.now(),
    scenarios,
  };
}

module.exports = {
  STAGE_LABELS,
  classifyLongTask,
  collectRunLongTasks,
  summarizeTasks,
  buildReport,
  medianOf,
};
