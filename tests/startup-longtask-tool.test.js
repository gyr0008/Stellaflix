'use strict';

// B5 §9 待办 2：启动路径长任务专项工具守卫。
// 覆盖纯函数归类、跨 sample 去重、epoch 映射、聚合与 Markdown 输出。
// 数据用合成 run JSON（字段与产品探针 __stellaflixPerf.longTasks 一致），不落盘。

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const LIB_PATH = path.join(__dirname, '..', 'scripts', 'perf', 'lib', 'startup-longtask.js');
const CLI_PATH = path.join(__dirname, '..', 'scripts', 'perf', 'startup-longtask-report.js');
assert(fs.existsSync(LIB_PATH), '启动长任务纯函数库必须存在');
assert(fs.existsSync(CLI_PATH), '启动长任务报告 CLI 必须存在');

const lib = require(LIB_PATH);
const cli = require(CLI_PATH);

function makeRun(scenario, rep, longTasks, options) {
  const opts = options || {};
  const launchedAt = 0;
  const epoch = 500; // wall t - rendererNow
  const samples = [];
  for (let i = 0; i < 5; i += 1) {
    samples.push({
      t: launchedAt + epoch + 1000 * (i + 1),
      phase: i < 3 ? 'warmup' : 'play',
      renderer: {
        rendererNow: 1000 * (i + 1),
        perfLongTasks: longTasks.slice(-40),
      },
    });
  }
  return {
    scenario,
    rep,
    timings: Object.assign({ launchedAt, windowFoundMs: opts.windowFoundMs != null ? opts.windowFoundMs : 520 }, opts.timings || {}),
    samples,
    fullSnapshots: [],
  };
}

const MIXED_TASKS = [
  { startTime: 400, duration: 420, mark: null, lastMark: null, gapFromLastMarkMs: null },
  { startTime: 900, duration: 70, mark: null, lastMark: null, gapFromLastMarkMs: null },
  { startTime: 1200, duration: 160, mark: null, lastMark: 'renderer.render.splash', gapFromLastMarkMs: 24 },
  { startTime: 2100, duration: 90, mark: null, lastMark: 'frame.total', gapFromLastMarkMs: 12 },
  { startTime: 2800, duration: 110, mark: null, lastMark: 'kazumi.rulesLoad', gapFromLastMarkMs: 4 },
  { startTime: 6000, duration: 300, mark: null, lastMark: null, gapFromLastMarkMs: null },
];

function testClassifyLongTask() {
  assert.deepStrictEqual(lib.classifyLongTask({ mark: 'frame.total', lastMark: null }), {
    stage: 'in-frame', stageLabel: lib.STAGE_LABELS['in-frame'], mark: 'frame.total', lastMark: null,
  });
  assert.strictEqual(lib.classifyLongTask({ mark: null, lastMark: null }).stage, 'pre-mark');
  assert.strictEqual(lib.classifyLongTask({ mark: null, lastMark: 'renderer.render.splash' }).stage, 'frame-gap:splash');
  assert.strictEqual(lib.classifyLongTask({ mark: null, lastMark: 'frame.total' }).stage, 'frame-gap:main-loop');
  assert.strictEqual(lib.classifyLongTask({ mark: null, lastMark: 'kazumi.rulesLoad' }).stage, 'frame-gap:hydration');
  assert.strictEqual(lib.classifyLongTask({ mark: null, lastMark: 'something.else' }).stage, 'frame-gap:other');
}

function testCollectDeduplicatesAcrossSamples() {
  const run = makeRun('S1', 1, MIXED_TASKS);
  const collect = lib.collectRunLongTasks(run, { windowMs: 5000 });
  assert.strictEqual(collect.windowMs, 5000);
  assert.strictEqual(collect.windowFoundMs, 520);
  assert.strictEqual(collect.epochMs, 500);
  assert.strictEqual(collect.tasks.length, 6, '5 个 sample 各自带同一份切片，必须去重');
  assert.strictEqual(collect.tasks.filter((t) => t.startTime < 5000).length, 5);
  assert.strictEqual(collect.tasks.filter((t) => t.startup).length, 5, 'startTime >= 5000 的任务不计入启动窗口');
  assert.strictEqual(collect.tasks[0].startTime, 400);
  assert.strictEqual(collect.tasks[0].stage, 'pre-mark');
  assert.strictEqual(collect.tasks[0].wallMs, 900, 'wall = epoch + startTime');
}

function testSummarizeByStage() {
  const run = makeRun('S1', 1, MIXED_TASKS);
  const collect = lib.collectRunLongTasks(run, { windowMs: 5000 });
  const summary = lib.summarizeTasks(collect, { windowMs: 5000 });
  assert.strictEqual(summary.total, 5);
  assert.strictEqual(summary.maxDuration, 420);
  assert.strictEqual(summary.byStage['pre-mark'].count, 2);
  assert.strictEqual(summary.byStage['pre-mark'].maxDuration, 420);
  assert.strictEqual(summary.byStage['frame-gap:splash'].maxDuration, 160);
  assert.strictEqual(summary.byStage['frame-gap:main-loop'].maxDuration, 90);
  assert.strictEqual(summary.byStage['frame-gap:hydration'].maxDuration, 110);
  assert.strictEqual(summary.maxTask.startTime, 400);
}

function testBuildReportAggregatesReps() {
  const entries = [
    { scenario: 'S1', rep: 1, run: makeRun('S1', 1, MIXED_TASKS) },
    { scenario: 'S1', rep: 2, run: makeRun('S1', 2, MIXED_TASKS.map((t) => Object.assign({}, t, { duration: t.duration + 10 }))) },
    { scenario: 'S0', rep: 1, run: makeRun('S0', 1, MIXED_TASKS.slice(0, 3)) },
  ];
  const report = lib.buildReport(entries, { windowMs: 5000 });
  assert.strictEqual(report.windowMs, 5000);
  assert.strictEqual(report.scenarios.length, 2);
  const s1 = report.scenarios.find((s) => s.scenario === 'S1');
  assert.strictEqual(s1.reps, 2);
  assert.strictEqual(s1.totalTasks, 10);
  assert.strictEqual(s1.maxDuration, 430);
  assert.strictEqual(s1.medianMaxDuration, 425);
  const preMark = s1.stages.find((s) => s.stage === 'pre-mark');
  assert.strictEqual(preMark.totalCount, 4);
  assert.strictEqual(preMark.maxDuration, 430);
  assert.strictEqual(preMark.medianMaxDuration, 425);
  const markdown = cli.formatMarkdown(report);
  assert(markdown.includes('启动路径长任务专项报告'), 'Markdown 标题缺失');
  assert(markdown.includes('pre-mark'), 'Markdown 缺 pre-mark 结论');
  assert(markdown.includes('| 400 | 420 |'), 'Markdown 缺逐轮明细行');
}

function testLegacyRunWithoutLongTasksIsSafe() {
  const run = {
    scenario: 'S0', rep: 1, timings: { windowFoundMs: 500, launchedAt: 0 },
    samples: [{ t: 1000, phase: 'warmup', renderer: { rendererNow: 500, perfLongTasks: [] } }],
    fullSnapshots: [],
  };
  const collect = lib.collectRunLongTasks(run, { windowMs: 5000 });
  assert.strictEqual(collect.tasks.length, 0);
  const summary = lib.summarizeTasks(collect, { windowMs: 5000 });
  assert.strictEqual(summary.total, 0);
  assert.strictEqual(summary.maxDuration, 0);
  const report = lib.buildReport([{ scenario: 'S0', rep: 1, run }], { windowMs: 5000 });
  assert.strictEqual(report.scenarios.length, 1);
  assert.strictEqual(report.scenarios[0].totalTasks, 0);
}

function testCliArgParsing() {
  const args = cli.parseArgs(['node', 'x', '--dir', 'outputs/perf/b5/runs', '--window-ms', '3000', '--out', 'outputs/perf/b5s9/x']);
  assert.strictEqual(args.dir, 'outputs/perf/b5/runs');
  assert.strictEqual(args.windowMs, 3000);
  assert.strictEqual(args.out, 'outputs/perf/b5s9/x');
  const runs = cli.parseArgs(['node', 'x', '--runs', 'a.json', 'b.json']);
  assert.deepStrictEqual(runs.runs, ['a.json', 'b.json']);
}

async function main() {
  testClassifyLongTask();
  testCollectDeduplicatesAcrossSamples();
  testSummarizeByStage();
  testBuildReportAggregatesReps();
  testLegacyRunWithoutLongTasksIsSafe();
  testCliArgParsing();
  console.log('[OK] 启动路径长任务专项：归类/去重/聚合/报告守卫全部通过');
}

main().catch((error) => {
  console.error(error && error.stack || error);
  process.exitCode = 1;
});
