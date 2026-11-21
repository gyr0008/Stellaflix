'use strict';

// 启动路径长任务专项报告工具 —— B5 §9 待办 2。
// 只读 runs/*.json，不重跑应用、不改产品行为。
//
// 用法:
//   node scripts/perf/startup-longtask-report.js --dir outputs/perf/b5/runs/S1 [--out outputs/perf/b5s9/startup-longtask]
//   node scripts/perf/startup-longtask-report.js --runs a.json b.json [--window-ms 5000]
//
// 口径:
//   · 长任务来自产品探针 __stellaflixPerf.longTasks（startTime/duration/mark/lastMark/gapFromLastMarkMs）；
//   · 「启动窗口」默认 startTime < 5000ms（渲染时间），可用 --window-ms 覆盖；
//   · 阶段归类：pre-mark=首帧前/库水合早期；in-frame=主循环 mark 内；frame-gap=帧间隙（按 lastMark 细分）。

const fs = require('fs');
const path = require('path');
const { ROOT, ensureDir, writeJson, readJson } = require('./lib/util');
const {
  STAGE_LABELS, collectRunLongTasks, summarizeTasks, buildReport,
} = require('./lib/startup-longtask');

function parseArgs(argv) {
  const args = { dir: null, runs: [], out: null, windowMs: 5000 };
  const list = argv.slice(2);
  for (let i = 0; i < list.length; i += 1) {
    const token = String(list[i] || '');
    if (token === '--dir') { args.dir = list[i + 1]; i += 1; }
    else if (token === '--out') { args.out = list[i + 1]; i += 1; }
    else if (token === '--window-ms') { args.windowMs = Number(list[i + 1]) || 5000; i += 1; }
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

function formatMarkdown(report) {
  const lines = [];
  lines.push('# 启动路径长任务专项报告（B5 §9 待办 2）');
  lines.push('');
  lines.push('- 生成时间：' + new Date(report.generatedAt).toISOString());
  lines.push('- 启动窗口：长任务 startTime < ' + report.windowMs + ' ms（渲染时间）');
  lines.push('- 归类口径：pre-mark = mark/lastMark 均为空（首帧前 / 库水合早期）；'
    + 'in-frame = mark 非空（主循环内）；frame-gap = lastMark 非空（帧间隙，按 lastMark 细分）');
  lines.push('- 数据来源：产品探针 `window.__stellaflixPerf.longTasks`（有界环形，跨 sample 已去重）');
  lines.push('');
  lines.push('## 结论摘要');
  lines.push('');
  for (const scenario of report.scenarios) {
    const preMark = scenario.stages.find((s) => s.stage === 'pre-mark') || null;
    const splash = scenario.stages.find((s) => s.stage === 'frame-gap:splash') || null;
    const mainLoop = scenario.stages.find((s) => s.stage === 'frame-gap:main-loop') || null;
    lines.push('### ' + scenario.scenario);
    lines.push('');
    lines.push('- 窗口内长任务：' + scenario.totalTasks + ' 个（' + scenario.reps + ' rep）；'
      + '单轮最大 ' + scenario.maxDuration + ' ms，中位最大 ' + scenario.medianMaxDuration + ' ms，'
      + '时长 p95（中位）' + scenario.medianP95Duration + ' ms。');
    if (preMark) {
      lines.push('- **首帧前 / 库水合早期（pre-mark）**：' + preMark.totalCount + ' 个，'
        + '最大 ' + preMark.maxDuration + ' ms（中位最大 ' + preMark.medianMaxDuration + ' ms）'
        + '——位于 splash 首次渲染之前，属应用侧启动路径，是应用侧可消除的主要候选。');
    }
    if (splash) {
      lines.push('- splash 渲染间隙：' + splash.totalCount + ' 个，最大 ' + splash.maxDuration + ' ms。');
    }
    if (mainLoop) {
      lines.push('- 主循环帧间隙：' + mainLoop.totalCount + ' 个，最大 ' + mainLoop.maxDuration + ' ms。');
    }
    lines.push('');
  }
  lines.push('## 场景汇总（跨 rep）');
  lines.push('');
  lines.push('| 场景 | rep | 窗口内任务数 | 单轮最大 ms | 中位最大 ms | pre-mark 最大 ms | splash 间隙最大 ms | 主循环间隙最大 ms |');
  lines.push('|---|---:|---:|---:|---:|---:|---:|---:|');
  for (const scenario of report.scenarios) {
    const preMark = scenario.stages.find((s) => s.stage === 'pre-mark');
    const splash = scenario.stages.find((s) => s.stage === 'frame-gap:splash');
    const mainLoop = scenario.stages.find((s) => s.stage === 'frame-gap:main-loop');
    lines.push('| ' + scenario.scenario
      + ' | ' + scenario.reps
      + ' | ' + scenario.totalTasks
      + ' | ' + scenario.maxDuration
      + ' | ' + scenario.medianMaxDuration
      + ' | ' + (preMark ? preMark.maxDuration : 'n/a')
      + ' | ' + (splash ? splash.maxDuration : 'n/a')
      + ' | ' + (mainLoop ? mainLoop.maxDuration : 'n/a')
      + ' |');
  }
  lines.push('');
  lines.push('## 逐轮明细（启动窗口内）');
  lines.push('');
  for (const scenario of report.scenarios) {
    lines.push('### ' + scenario.scenario);
    lines.push('');
    for (const run of scenario.runs) {
      lines.push('#### rep ' + run.rep + (run.file ? ' (' + run.file + ')' : ''));
      lines.push('');
      lines.push('窗口找到耗时 ' + (run.windowFoundMs == null ? 'n/a' : run.windowFoundMs) + ' ms；'
        + '窗口内 ' + run.total + ' 个长任务，最大 ' + run.maxDuration + ' ms。');
      lines.push('');
      lines.push('| startTime ms | 时长 ms | 阶段 | mark | lastMark | gap ms | 采样相位 |');
      lines.push('|---:|---:|---|---|---|---:|---|');
      for (const task of run.tasks) {
        lines.push('| ' + task.startTime
          + ' | ' + task.duration
          + ' | ' + task.stageLabel
          + ' | ' + (task.mark || '—')
          + ' | ' + (task.lastMark || '—')
          + ' | ' + (task.gapFromLastMarkMs == null ? '—' : task.gapFromLastMarkMs)
          + ' | ' + (task.phase || '—')
          + ' |');
      }
      lines.push('');
    }
  }
  lines.push('## 阶段归类参考');
  lines.push('');
  lines.push('| stage | 含义 |');
  lines.push('|---|---|');
  for (const key of Object.keys(STAGE_LABELS)) {
    lines.push('| ' + key + ' | ' + STAGE_LABELS[key] + ' |');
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
  const entries = [];
  for (const entry of files) {
    const run = readJson(entry.file, null);
    if (!run) {
      console.error('UNREADABLE ' + entry.file);
      continue;
    }
    entries.push({ file: entry.file, scenario: entry.scenario, rep: entry.rep, run });
  }
  if (!entries.length) {
    console.error('NO_READABLE_RUNS');
    process.exitCode = 2;
    return;
  }
  const report = buildReport(entries, { windowMs: args.windowMs });
  const outDir = path.resolve(args.out || path.join(ROOT, 'outputs', 'perf', 'b5s9', 'startup-longtask'));
  ensureDir(outDir);
  writeJson(path.join(outDir, 'report.json'), report);
  fs.writeFileSync(path.join(outDir, 'report.md'), formatMarkdown(report), 'utf8');
  console.log('STARTUP_LONGTASK files=' + files.length + ' scenarios=' + report.scenarios.length + ' -> ' + outDir);
  for (const scenario of report.scenarios) {
    console.log('  ' + scenario.scenario + ' reps=' + scenario.reps
      + ' tasks=' + scenario.totalTasks + ' max=' + scenario.maxDuration
      + ' medianMax=' + scenario.medianMaxDuration + ' p95=' + scenario.medianP95Duration);
    for (const stage of scenario.stages) {
      console.log('    ' + stage.stage + ' count=' + stage.totalCount + ' max=' + stage.maxDuration + ' medianMax=' + stage.medianMaxDuration);
    }
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error && error.stack || error);
    process.exitCode = 1;
  });
}

module.exports = { parseArgs, collectRunFiles, formatMarkdown, main };
