'use strict';

/**
 * Batch 5 对比总表工具：把 B0 基线与 B1-B4 各批、B5 全量回归的真机轮次
 * 按同一口径聚合成对比总表（Markdown + JSON）。
 *
 * 只读既有产物，不改任何产品代码；聚合实现直接复用 scripts/perf/lib/summarize.js
 * （与 report.js 同一套 summarizeRun/aggregateScenario/hotspotTable），避免口径分叉。
 * 输出落在 outputs/perf/b5/compare/。
 *
 * 用法:
 *   node scripts/perf/b5-compare.js
 *   node scripts/perf/b5-compare.js --out outputs/perf/b5/compare
 *   node scripts/perf/b5-compare.js --sets b0,b1post,b2,b3,b4,b5
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const SCENARIOS = ['S0', 'S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7'];
const { summarizeRun, aggregateScenario, hotspotTable } = require('./lib/summarize.js');

const args = process.argv.slice(2);
function argValue(name) {
  const i = args.indexOf('--' + name);
  return i >= 0 ? args[i + 1] : null;
}

const outDir = path.resolve(ROOT, argValue('out') || 'outputs/perf/b5/compare');
const sets = (argValue('sets') || 'b0,b1post,b2,b3,b4,b5').split(',').map((s) => s.trim());

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_e) {
    return null;
  }
}

/** rep 文件名按编号排序（避免 rep10 排在 rep2 前）。 */
function repFiles(dir) {
  return fs.readdirSync(dir)
    .filter((f) => /^rep(\d+)\.json$/.test(f))
    .sort((a, b) => Number(a.match(/(\d+)/)[1]) - Number(b.match(/(\d+)/)[1]));
}

function fmt(v, digits) {
  if (v === null || v === undefined || Number.isNaN(v)) return '—';
  if (typeof v === 'boolean') return v ? '是' : '否';
  if (typeof v === 'number') return Number(v.toFixed(digits === undefined ? 1 : digits)).toString();
  return String(v);
}

function median(sorted) {
  if (!sorted.length) return NaN;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** 单个批次一个场景：逐轮 summarizeRun + 跨轮中位数 + 场景聚合。 */
function collectSet(setName) {
  const runsDir = path.join(ROOT, 'outputs/perf', setName, 'runs');
  const out = {};
  if (!fs.existsSync(runsDir)) return out;
  for (const scenarioId of SCENARIOS) {
    const sDir = path.join(runsDir, scenarioId);
    if (!fs.existsSync(sDir)) continue;
    const files = repFiles(sDir);
    if (!files.length) continue;
    const stats = [];
    files.forEach((file, i) => {
      const data = readJson(path.join(sDir, file));
      if (data) stats.push(summarizeRun({ scenario: scenarioId, rep: i + 1, file: path.join(sDir, file), data }));
    });
    if (!stats.length) continue;
    const overall = stats.map((s) => s.overall);
    const pick = (fn) => {
      const vals = overall.map(fn).filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
      return vals.length ? median(vals) : NaN;
    };
    const pickLt = (fn) => {
      const vals = stats.map(fn).filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
      return vals.length ? median(vals) : NaN;
    };
    const frameTotal = (fn) => {
      const vals = stats.map(fn).filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
      return vals.length ? median(vals) : NaN;
    };
    const medians = {
      samples: pick((o) => o.samples),
      frameTotalAvgMs: frameTotal((s) => {
        const iv = (s.metricIntervals || []).find((x) => x.name === 'frame.total');
        return iv && iv.countDelta ? iv.totalMsDelta / iv.countDelta : NaN;
      }),
      frameTotalMaxMs: frameTotal((s) => {
        const iv = (s.metricIntervals || []).find((x) => x.name === 'frame.total');
        return iv ? iv.maxMs : NaN;
      }),
      frameTotalCount: frameTotal((s) => {
        const iv = (s.metricIntervals || []).find((x) => x.name === 'frame.total');
        return iv ? iv.countDelta : NaN;
      }),
      rendererCpuP95: pick((o) => o.rendererCpuP95),
      rendererCpuMean: pick((o) => o.rendererCpuMean),
      rendererPbMaxMB: pick((o) => o.rendererPbMaxKB / 1024),
      gpuCpuP95: pick((o) => o.gpuCpuP95),
      gpuCpuMean: pick((o) => o.gpuCpuMean),
      heapMaxMB: pick((o) => o.heapMaxMB),
      heapMeanMB: pick((o) => o.heapMeanMB),
      domMax: pick((o) => o.domMax),
      fpsMean: pick((o) => o.fpsMean),
      fpsMin: pick((o) => o.fpsMin),
      skippedDelta: pick((o) => (o.skippedDelta == null ? NaN : o.skippedDelta)),
      longFramesDelta: pick((o) => (o.longFramesDelta == null ? NaN : o.longFramesDelta)),
      longTaskCount: pickLt((s) => s.longTasks.count),
      longTaskMaxMs: pickLt((s) => s.longTasks.maxMs),
      longTaskTotalMs: pickLt((s) => s.longTasks.totalMs),
      errorCount: pick((o) => o.errorCount),
    };
    out[scenarioId] = {
      reps: stats.length,
      files,
      runMs: stats.map((s) => s.runMs),
      med: medians,
      all: stats.map((s) => ({ runMs: s.runMs, overall: s.overall, longTasks: s.longTasks, facts: s.facts })),
      aggregate: aggregateScenario(stats),
    };
  }
  return out;
}

/**
 * S6 长时专项指标：口径与 B4 报告一致（appMetrics 的 Tab/GPU/Browser/Utility
 * privateBytesKB + fullSnapshots 的 heap.usedJSHeapSize），另附队列/崩溃/长任务。
 */
function s6Metrics(run) {
  const metrics = run.samples.map((s) => s.appMetrics || []).filter((a) => a.length);
  const pick = (type) => {
    const vals = metrics.map((arr) => {
      const m = arr.find((x) => x.type === type);
      return m ? m.privateBytesKB / 1024 : NaN;
    }).filter((v) => Number.isFinite(v));
    if (!vals.length) return null;
    return { start: vals[0], end: vals[vals.length - 1], max: Math.max(...vals), min: Math.min(...vals) };
  };
  const util = (() => {
    const vals = metrics.map((arr) => arr.filter((x) => x.type === 'Utility').reduce((a, x) => a + x.privateBytesKB / 1024, 0)).filter((v) => Number.isFinite(v));
    if (!vals.length) return null;
    return { start: vals[0], end: vals[vals.length - 1], max: Math.max(...vals), min: Math.min(...vals) };
  })();
  const heaps = (run.fullSnapshots || []).map((f) => f.heap && f.heap.usedJSHeapSize ? f.heap.usedJSHeapSize / 1048576 : NaN).filter((v) => Number.isFinite(v));
  const queue = [...new Set(run.samples.map((s) => s.renderer && s.renderer.playback && s.renderer.playback.queueLength).filter((v) => v != null))];
  let longMax = 0;
  for (const s of run.samples) for (const it of ((s.renderer && s.renderer.longTasks) || [])) longMax = Math.max(longMax, Number(it.duration) || 0);
  const snaps = run.fullSnapshots || [];
  const last = snaps[snaps.length - 1] || {};
  const ticks = (run.result && run.result.ticks) || [];
  return {
    runMs: run.runMs,
    samples: run.samples.length,
    tab: pick('Tab'),
    gpu: pick('GPU'),
    browser: pick('Browser'),
    utility: util,
    heap: heaps.length ? { start: heaps[0], end: heaps[heaps.length - 1], max: Math.max(...heaps) } : null,
    queue,
    tickCount: ticks.length,
    tickErrors: ticks.filter((t) => t && t.error).length,
    crashed: /crash|gone/i.test(JSON.stringify(last.errors || [])) || !!run.result.crashed,
    longMax,
    deepSleep: last.deepSleep,
  };
}

function s6Rows(setName) {
  const dir = path.join(ROOT, 'outputs/perf', setName, 'runs', 'S6');
  if (!fs.existsSync(dir)) return [];
  return repFiles(dir)
    .map((f) => ({ file: f, m: s6Metrics(readJson(path.join(dir, f)) || { samples: [] }) }))
    .filter((r) => r.m && r.m.samples > 0);
}

/** 全批热点表（B5 剩余热点用）。 */
function hotspots(setName) {
  const runsDir = path.join(ROOT, 'outputs/perf', setName, 'runs');
  if (!fs.existsSync(runsDir)) return [];
  const stats = [];
  for (const scenarioId of SCENARIOS) {
    const sDir = path.join(runsDir, scenarioId);
    if (!fs.existsSync(sDir)) continue;
    for (const [i, file] of repFiles(sDir).entries()) {
      const data = readJson(path.join(sDir, file));
      if (data) stats.push(summarizeRun({ scenario: scenarioId, rep: i + 1, file: path.join(sDir, file), data }));
    }
  }
  return hotspotTable(stats).rows;
}

function main() {
  fs.mkdirSync(outDir, { recursive: true });
  const data = {};
  for (const set of sets) data[set] = collectSet(set);

  const lines = [];
  lines.push('# B5 对比总表（B0 基线 vs B1-B4 vs B5 全量回归）');
  lines.push('');
  lines.push('口径注记：');
  lines.push('- B0 基线含 B0 当场的偶发污染（B1 已登记：1 次 49.2s 扫描与窗口叠放），B0 数字仅作参考下界。');
  lines.push('- B1 列为 b1post（离屏隔离口径）；B2/B3 各批的 rep 数与隔离状态见“rep 数”行。');
  lines.push('- B5 为本批全量回归：每场景 3 rep、QA 离屏实例口径；S6 为 20min 短轮 ×3（2h 长轮引用 B4 产物）。');
  lines.push('- 聚合实现与 report.js 同源（lib/summarize.js）；“—”=该批未跑该场景/无有效数据。');
  lines.push('');
  const metricRows = [
    ['帧总耗时均值 frame.total (ms)', 'frameTotalAvgMs'],
    ['帧总耗时最大 frame.total (ms)', 'frameTotalMaxMs'],
    ['帧数 frame.total', 'frameTotalCount'],
    ['渲染进程 CPU p95 (%)', 'rendererCpuP95'],
    ['渲染进程 CPU 均值 (%)', 'rendererCpuMean'],
    ['渲染进程私有内存峰值 (MB)', 'rendererPbMaxMB'],
    ['GPU 进程 CPU p95 (%)', 'gpuCpuP95'],
    ['GPU 进程 CPU 均值 (%)', 'gpuCpuMean'],
    ['渲染堆峰值 (MB)', 'heapMaxMB'],
    ['DOM 节点峰值', 'domMax'],
    ['FPS 均值', 'fpsMean'],
    ['掉帧增量 (frame.skipped)', 'skippedDelta'],
    ['长帧增量 (longFrames)', 'longFramesDelta'],
    ['长任务数（渲染器上报）', 'longTaskCount'],
    ['长任务最大 (ms)', 'longTaskMaxMs'],
    ['长任务总时长 (ms)', 'longTaskTotalMs'],
    ['渲染错误数', 'errorCount'],
  ];
  for (const scenarioId of SCENARIOS) {
    lines.push('## ' + scenarioId);
    lines.push('');
    lines.push('| 指标（跨 rep 中位数） | ' + sets.join(' | ') + ' |');
    lines.push('|---|' + sets.map(() => '---:|').join(''));
    for (const [label, key] of metricRows) {
      const cells = sets.map((set) => {
        const entry = data[set][scenarioId];
        return entry ? fmt(entry.med[key]) : '—';
      });
      lines.push('| ' + label + ' | ' + cells.join(' | ') + ' |');
    }
    const repCells = sets.map((set) => (data[set][scenarioId] ? data[set][scenarioId].reps + ' rep' : '—'));
    lines.push('| rep 数 | ' + repCells.join(' | ') + ' |');
    lines.push('');
    // 场景事实（功能/视觉检查）：取各批 aggregate.facts 的并集键
    const factKeys = [];
    for (const set of sets) {
      const agg = data[set][scenarioId] && data[set][scenarioId].aggregate;
      if (!agg) continue;
      for (const k of Object.keys(agg.facts || {})) if (factKeys.indexOf(k) < 0) factKeys.push(k);
    }
    if (factKeys.length) {
      lines.push('| 事实 | ' + sets.join(' | ') + ' |');
      lines.push('|---|' + sets.map(() => '---:|').join(''));
      for (const k of factKeys) {
        const cells = sets.map((set) => {
          const agg = data[set][scenarioId] && data[set][scenarioId].aggregate;
          if (!agg || !(k in (agg.facts || {}))) return '—';
          const v = agg.facts[k];
          const show = (x) => (x && typeof x === 'object' && Number.isFinite(x.median) ? fmt(x.median) : fmt(x));
          if (Array.isArray(v)) {
            if (v.length && typeof v[0] === 'object') return v.map(show).join(' / ');
            return v.join(' / ');
          }
          return show(v);
        });
        lines.push('| ' + k + ' | ' + cells.join(' | ') + ' |');
      }
      lines.push('');
    }
  }

  // S6 长时专项（各批口径不同，逐条标注）
  lines.push('## S6 长时专项（口径注记：b0/b2/b5 为 20min 短轮，b4 为 2h 长轮；跨窗口只比趋势不比绝对值）');
  lines.push('');
  lines.push('| 批次 | 轮次 | 时长 min | Tab 私有 起→末 (MB) | Tab 净增 | Tab 峰值 | GPU 私有 起→末 | Browser 起→末 | Utility 起→末 | JS 堆 起→末 | 队列集合 | tick 错误 | 崩溃 | deepSleep |');
  lines.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const set of sets) {
    for (const { file, m } of s6Rows(set)) {
      const seg = (o) => (o ? fmt(o.start, 1) + ' → ' + fmt(o.end, 1) : '—');
      lines.push('| ' + set + ' | ' + file + ' | ' + fmt(m.runMs / 60000, 1)
        + ' | ' + seg(m.tab) + ' | ' + (m.tab ? fmt(m.tab.end - m.tab.start, 1) : '—')
        + ' | ' + (m.tab ? fmt(m.tab.max, 1) : '—')
        + ' | ' + seg(m.gpu) + ' | ' + seg(m.browser) + ' | ' + seg(m.utility)
        + ' | ' + seg(m.heap) + ' | ' + (m.queue.length ? m.queue.join('/') : '—')
        + ' | ' + m.tickErrors + '/' + m.tickCount + ' | ' + (m.crashed ? '是' : '否')
        + ' | ' + (m.deepSleep === undefined ? '—' : m.deepSleep ? '是' : '否') + ' |');
    }
  }
  lines.push('');

  const md = lines.join('\n');
  fs.writeFileSync(path.join(outDir, 'comparison.md'), md, 'utf8');
  fs.writeFileSync(path.join(outDir, 'comparison.json'), JSON.stringify(data, null, 2), 'utf8');

  // B5 剩余热点表
  const b5Hot = hotspots('b5');
  const hotLines = ['# B5 剩余热点（全批 3 rep 合计，score=totalMs×频率×影响权重）', '',
    '| 埋点 | 源码坐标 | 次数 | 总时长 ms | 均值 ms | 最大 ms | 频率 Hz | 影响 | score | 主要阶段 |',
    '|---|---|---|---|---|---|---|---|---|---|'];
  for (const row of b5Hot) {
    hotLines.push('| ' + row.name + ' | ' + row.source + ' | ' + row.count + ' | ' + row.totalMs + ' | '
      + row.avgMs + ' | ' + row.maxMs + ' | ' + row.frequencyHz + ' | ' + row.impact + ' | ' + row.score
      + ' | ' + (row.byPhase[0] ? row.byPhase[0].phase : '—') + ' |');
  }
  fs.writeFileSync(path.join(outDir, 'b5-hotspots.md'), hotLines.join('\n'), 'utf8');
  fs.writeFileSync(path.join(outDir, 'b5-hotspots.json'), JSON.stringify(b5Hot, null, 2), 'utf8');

  process.stdout.write(md);
  process.stdout.write('\n[compare] 输出: ' + path.join(outDir, 'comparison.md') + '\n');
}

main();
