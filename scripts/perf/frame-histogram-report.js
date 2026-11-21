'use strict';

// 帧时长 p95/p99 直方图报告工具 —— B5 §9 待办 3。
// 只读 runs/*.json（BoundedSampler 产物），不重跑应用、不改产品行为。
//
// 用法:
//   node scripts/perf/frame-histogram-report.js --dir outputs/perf/b5/runs/S1 [--out outputs/perf/b5/frame-histogram]
//   node scripts/perf/frame-histogram-report.js --runs a.json b.json [--out dir]
//
// 口径:
//   · 只统计 rAF 帧间隔（帧节奏），setTimeout 驱动的背景帧不在内；
//   · 「整轮累计」来自 sample.renderer.frame 的分桶（分桶近似 p95/p99）；
//   · 「末段精确」来自 fullSnapshot.frameRing（最近 MAX_FRAME_RING 条原始间隔）；
//   · 旧轮次没有 frame 字段时标记 unsupported，不参与聚合。

const fs = require('fs');
const path = require('path');
const {
  ROOT, ensureDir, writeJson, readJson, percentile, round,
} = require('./lib/util');
const {
  DEFAULT_BUCKET_EDGES, DEFAULT_LONG_MS, mergeSummaries, summarizeHistogram, buildRunDistribution,
} = require('./lib/frame-histogram');

function parseArgs(argv) {
  const args = { dir: null, runs: [], out: null, longMs: DEFAULT_LONG_MS, note: null };
  const list = argv.slice(2);
  for (let i = 0; i < list.length; i += 1) {
    const token = String(list[i] || '');
    if (token === '--dir') { args.dir = list[i + 1]; i += 1; }
    else if (token === '--out') { args.out = list[i + 1]; i += 1; }
    else if (token === '--long-ms') { args.longMs = Number(list[i + 1]) || DEFAULT_LONG_MS; i += 1; }
    else if (token === '--note') { args.note = String(list[i + 1] || ''); i += 1; }
    else if (token === '--runs') {
      i += 1;
      while (i < list.length && !String(list[i]).startsWith('--')) {
        args.runs.push(list[i]);
        i += 1;
      }
      i -= 1;
    }
  }
  return args;
}

function collectRunFiles(dir) {
  const out = [];
  if (!dir || !fs.existsSync(dir)) return out;
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(current, { withFileTypes: true }); } catch (_e) { continue; }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (/^rep\d+\.json$/i.test(entry.name)) {
        out.push({ file: full, scenario: path.basename(path.dirname(full)), rep: Number(entry.name.replace(/\D/g, '')) });
      }
    }
  }
  out.sort((a, b) => a.scenario.localeCompare(b.scenario) || a.rep - b.rep);
  return out;
}

function medianOf(values) {
  const list = (Array.isArray(values) ? values : []).map(Number).filter((v) => Number.isFinite(v));
  // 保留 6 位：占比类数值（0.00039）不能被 round(…,2) 抹成 0。
  return list.length ? round(percentile(list, 0.5), 6) : 0;
}

function buildReport(distributions, options) {
  const opts = options || {};
  const longMs = Number(opts.longMs) || DEFAULT_LONG_MS;
  const byScenario = new Map();
  for (const item of (Array.isArray(distributions) ? distributions : [])) {
    if (!item || !item.supported) continue;
    const key = String(item.scenario || 'UNKNOWN');
    if (!byScenario.has(key)) byScenario.set(key, []);
    byScenario.get(key).push(item);
  }
  const scenarios = [];
  for (const [scenario, items] of Array.from(byScenario.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
    const cumulativeItems = items.filter((item) => item.cumulative);
    const exactItems = items.filter((item) => item.exactRing);
    // 跨 rep 合并分桶：分布是压缩后的结果，用其 buckets 反推原始计数再合并。
    const mergedRaw = mergeSummaries(
      cumulativeItems.map((item) => ({
        count: item.cumulative.count,
        sumMs: item.cumulative.sumMs,
        maxMs: item.cumulative.maxMs,
        overLongMs: item.cumulative.longFrames,
        droppedOverMaxMs: item.cumulative.droppedOverMaxMs,
        buckets: item.cumulative.buckets.map((b) => b.count),
      })),
      { edges: DEFAULT_BUCKET_EDGES }
    );
    const mergedDist = summarizeHistogram(mergedRaw, { edges: DEFAULT_BUCKET_EDGES, longMs });
    const p95List = cumulativeItems.map((item) => item.cumulative.p95);
    const p99List = cumulativeItems.map((item) => item.cumulative.p99);
    const exactP95List = exactItems.map((item) => item.exactRing.p95);
    const exactP99List = exactItems.map((item) => item.exactRing.p99);
    scenarios.push({
      scenario,
      reps: items.length,
      frames: mergedRaw.count,
      longMs,
      median: {
        meanMs: medianOf(cumulativeItems.map((item) => item.cumulative.meanMs)),
        p50: medianOf(cumulativeItems.map((item) => item.cumulative.p50)),
        p95: medianOf(p95List),
        p99: medianOf(p99List),
        maxMs: medianOf(cumulativeItems.map((item) => item.cumulative.maxMs)),
        longFrameRatio: medianOf(cumulativeItems.map((item) => item.cumulative.longFrameRatio)),
      },
      exactRing: {
        ringSize: exactItems.length ? exactItems[exactItems.length - 1].ringSize : 0,
        phase: exactItems.length ? exactItems[exactItems.length - 1].ringPhase : null,
        p95: medianOf(exactP95List),
        p99: medianOf(exactP99List),
      },
      worstRepP99: p99List.length ? round(Math.max.apply(null, p99List), 2) : 0,
      merged: mergedDist,
      runs: items.map((item) => ({
        rep: item.rep,
        phase: item.ringPhase,
        frames: item.cumulative ? item.cumulative.count : 0,
        p95: item.cumulative ? item.cumulative.p95 : 0,
        p99: item.cumulative ? item.cumulative.p99 : 0,
        longFrameRatio: item.cumulative ? item.cumulative.longFrameRatio : 0,
        exactP95: item.exactRing ? item.exactRing.p95 : null,
        exactP99: item.exactRing ? item.exactRing.p99 : null,
      })),
    });
  }
  return {
    schema: 1,
    kind: 'frame-duration-histogram',
    longMs,
    bucketEdges: DEFAULT_BUCKET_EDGES.slice(),
    generatedAt: Date.now(),
    note: opts.note || null,
    sources: Array.isArray(opts.sources) ? opts.sources.slice() : [],
    scenarios,
  };
}

function formatMarkdown(report) {
  const lines = [];
  lines.push('# 帧时长 p95/p99 直方图报告（B5 §9 待办 3）');
  lines.push('');
  lines.push('- 生成时间：' + new Date(report.generatedAt).toISOString());
  lines.push('- 长帧阈值：> ' + report.longMs + ' ms（与产品 renderPerfState.longFrames 的 dt > 0.034 同口径）');
  lines.push('- 分桶边界（ms）：' + report.bucketEdges.join(' / '));
  lines.push('- 口径：只统计 rAF 帧间隔；「整轮累计」为分桶近似，`末段精确` 来自最近 '
    + 'MAX_FRAME_RING 条原始间隔；旧轮次无 frame 字段时不参与。');
  if (report.sources && report.sources.length) {
    lines.push('- 数据源：');
    for (const source of report.sources) lines.push('  - ' + source);
  }
  if (report.note) lines.push('- 备注：' + report.note);
  lines.push('');
  lines.push('## 场景汇总（跨 rep 中位数）');
  lines.push('');
  lines.push('| 场景 | rep | 帧数 | 均值 ms | p50 ms | p95 ms | p99 ms | 最大 ms | 长帧占比 | 末段精确 p95 | 末段精确 p99 |');
  lines.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const s of report.scenarios) {
    lines.push('| ' + s.scenario
      + ' | ' + s.reps
      + ' | ' + s.frames
      + ' | ' + s.median.meanMs
      + ' | ' + s.median.p50
      + ' | ' + s.median.p95
      + ' | ' + s.median.p99
      + ' | ' + s.median.maxMs
      + ' | ' + (s.median.longFrameRatio * 100).toFixed(3) + '%'
      + ' | ' + s.exactRing.p95
      + ' | ' + s.exactRing.p99
      + ' |');
  }
  lines.push('');
  lines.push('## 逐轮明细');
  lines.push('');
  for (const s of report.scenarios) {
    lines.push('### ' + s.scenario);
    lines.push('');
    lines.push('| rep | 帧数 | p95 ms | p99 ms | 长帧占比 | 末段精确 p95 | 末段精确 p99 | 环形缓冲相位 |');
    lines.push('|---:|---:|---:|---:|---:|---:|---:|---|');
    for (const run of s.runs) {
      lines.push('| ' + run.rep
        + ' | ' + run.frames
        + ' | ' + run.p95
        + ' | ' + run.p99
        + ' | ' + (run.longFrameRatio * 100).toFixed(3) + '%'
        + ' | ' + (run.exactP95 == null ? 'n/a' : run.exactP95)
        + ' | ' + (run.exactP99 == null ? 'n/a' : run.exactP99)
        + ' | ' + (run.phase || 'n/a')
        + ' |');
    }
    lines.push('');
  }
  lines.push('## 合并分桶分布（整轮，跨 rep 合并）');
  lines.push('');
  lines.push('| 区间 ms | 帧数 | 占比 |');
  lines.push('|---|---:|---:|');
  for (const s of report.scenarios) {
    for (const bucket of s.merged.buckets) {
      const label = bucket.toMs == null
        ? ('> ' + bucket.fromMs)
        : (bucket.fromMs + ' – ' + bucket.toMs);
      lines.push('| ' + s.scenario + ' [' + label + '] | ' + bucket.count
        + ' | ' + (bucket.ratio * 100).toFixed(3) + '% |');
    }
  }
  lines.push('');
  return lines.join('\n');
}

async function main() {
  const args = parseArgs(process.argv);
  const files = args.runs.length
    ? args.runs.map((file) => ({ file: path.resolve(file), scenario: path.basename(path.dirname(path.resolve(file))), rep: Number(path.basename(file).replace(/\D/g, '')) || 0 }))
    : collectRunFiles(args.dir ? path.resolve(args.dir) : null);
  if (!files.length) {
    console.error('NO_RUN_FILES（用 --dir <runs 目录> 或 --runs <file...> 指定）');
    process.exitCode = 2;
    return;
  }
  const distributions = [];
  for (const entry of files) {
    const run = readJson(entry.file, null);
    if (!run) {
      console.error('UNREADABLE ' + entry.file);
      continue;
    }
    distributions.push(Object.assign({ file: entry.file }, buildRunDistribution(run, { longMs: args.longMs })));
  }
  const supported = distributions.filter((item) => item.supported);
  const report = buildReport(distributions, {
    longMs: args.longMs,
    sources: files.map((file) => file.file),
    note: args.note,
  });
  const outDir = path.resolve(args.out || path.join(ROOT, 'outputs', 'perf', 'b5', 'frame-histogram'));
  ensureDir(outDir);
  writeJson(path.join(outDir, 'report.json'), report);
  fs.writeFileSync(path.join(outDir, 'report.md'), formatMarkdown(report), 'utf8');
  console.log('FRAME_HISTOGRAM files=' + files.length + ' supported=' + supported.length
    + ' scenarios=' + report.scenarios.length + ' -> ' + outDir);
  for (const s of report.scenarios) {
    console.log('  ' + s.scenario + ' reps=' + s.reps + ' frames=' + s.frames
      + ' p95=' + s.median.p95 + ' p99=' + s.median.p99
      + ' exactP95=' + s.exactRing.p95 + ' exactP99=' + s.exactRing.p99);
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error && error.stack || error);
    process.exitCode = 1;
  });
}

module.exports = { parseArgs, collectRunFiles, buildReport, formatMarkdown, main, medianOf };
