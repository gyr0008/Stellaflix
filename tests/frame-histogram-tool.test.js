'use strict';

// B5 §9 待办 3：帧时长 p95/p99 直方图工具守卫。
// 覆盖三层：
//   ① 纯函数层（scripts/perf/lib/frame-histogram.js）的分桶/分位数/合并/边界；
//   ② 注入层（scripts/perf/lib/renderer-probe.js 的 INSTALL_JS）在模拟 window 中真实执行，
//      验证帧间隔记录、环形缓冲上限、超长间隔丢弃与 reset；
//   ③ 报告层（scripts/perf/frame-histogram-report.js）对合成 run 数据的聚合与 Markdown 输出。
// 红线：所有缓冲有界；空输入安全；不做 I/O（报告层用合成数据，不落盘）。

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const PROBE_PATH = path.join(__dirname, '..', 'scripts', 'perf', 'lib', 'renderer-probe.js');
const HIST_PATH = path.join(__dirname, '..', 'scripts', 'perf', 'lib', 'frame-histogram.js');
const CLI_PATH = path.join(__dirname, '..', 'scripts', 'perf', 'frame-histogram-report.js');

const probeSource = fs.readFileSync(PROBE_PATH, 'utf8');
const probe = require(PROBE_PATH);
const hist = require(HIST_PATH);
const cli = require(CLI_PATH);

function createFakeWindow() {
  const pending = [];
  let now = 1000;
  const win = {
    performance: { now: () => now },
    PerformanceObserver: class {
      constructor(cb) { this.cb = cb; }
      observe() { }
    },
    addEventListener() { },
    setTimeout: () => 0,
    clearTimeout: () => { },
    setInterval: () => 0,
    clearInterval: () => { },
    requestAnimationFrame: (fn) => { pending.push(fn); return pending.length; },
    cancelAnimationFrame: () => { },
    Date,
  };
  win.window = win;
  // 模拟应用排帧：先按真实入口 requestAnimationFrame 排队，再推进时间并回调。
  win.__frame = (stepMs) => {
    now += stepMs;
    win.requestAnimationFrame(function () { });
    const callbacks = pending.splice(0);
    for (const cb of callbacks) cb(now);
  };
  // 手动控制：同一时间戳排多个 rAF 回调（模拟多个 rAF 循环同帧回调）。
  win.__schedule = (count) => {
    for (let i = 0; i < count; i += 1) win.requestAnimationFrame(function () { });
  };
  win.__flushAt = (ts) => {
    const callbacks = pending.splice(0);
    for (const cb of callbacks) cb(ts);
  };
  win.__summary = () => vm.runInContext('window.__stellaflixFrameHistogram.summary()', win.__ctx);
  win.__ring = () => vm.runInContext('window.__stellaflixFrameHistogram.ring()', win.__ctx);
  win.__reset = () => vm.runInContext('window.__stellaflixFrameHistogram.reset()', win.__ctx);
  return win;
}

function installProbe() {
  const win = createFakeWindow();
  const ctx = vm.createContext(win);
  win.__ctx = ctx;
  const result = vm.runInContext(probe.INSTALL_JS, ctx);
  assert.strictEqual(result, 'installed', 'INSTALL_JS 应当在干净 window 上返回 installed');
  return win;
}

function syntheticRun(scenario, rep, intervals) {
  const state = hist.emptyFrameState();
  for (const value of intervals) hist.recordInterval(state, value);
  return {
    scenario,
    rep,
    samples: [{
      t: 1,
      phase: 'play',
      renderer: {
        frame: {
          count: state.count,
          sumMs: state.sumMs,
          maxMs: state.maxMs,
          overLongMs: state.overLongMs,
          droppedOverMaxMs: state.droppedOverMaxMs,
          buckets: state.buckets,
        },
      },
    }],
    fullSnapshots: [{ t: 2, phase: 'play', index: 10, frameRing: intervals.slice(-probe.MAX_FRAME_RING) }],
  };
}

function testPureBucketAndPercentiles() {
  const state = hist.emptyFrameState();
  for (let i = 0; i < 100; i += 1) hist.recordInterval(state, 16.7);
  assert.strictEqual(state.count, 100);
  assert.strictEqual(state.buckets.reduce((a, b) => a + b, 0), 100);
  const dist = hist.summarizeHistogram({
    count: state.count,
    sumMs: state.sumMs,
    maxMs: state.maxMs,
    overLongMs: state.overLongMs,
    droppedOverMaxMs: state.droppedOverMaxMs,
    buckets: state.buckets,
  });
  assert.strictEqual(dist.count, 100);
  assert.strictEqual(dist.longFrames, 0);
  assert(dist.p95 >= 16.7 && dist.p95 <= 20, 'p95 应落在 16.7–20 桶内，实际 ' + dist.p95);
  assert.strictEqual(dist.meanMs, 16.7);

  const mixed = hist.emptyFrameState();
  for (let i = 0; i < 90; i += 1) hist.recordInterval(mixed, 16.7);
  for (let i = 0; i < 10; i += 1) hist.recordInterval(mixed, 50);
  const mixedDist = hist.summarizeHistogram({
    count: mixed.count, sumMs: mixed.sumMs, maxMs: mixed.maxMs,
    overLongMs: mixed.overLongMs, droppedOverMaxMs: 0, buckets: mixed.buckets,
  });
  assert.strictEqual(mixedDist.longFrames, 10);
  assert.strictEqual(mixedDist.longFrameRatio, 0.1);
  assert(mixedDist.p95 >= 50, '10% 的 50ms 帧应把 p95 抬到 50ms 桶，实际 ' + mixedDist.p95);
}

function testCustomLongMsIsNotOverriddenByProbeCount() {
  const state = hist.emptyFrameState();
  hist.recordInterval(state, 40); // 落在 [33.3, 50) 桶；探针固定 34ms 会记为长帧
  const summary = {
    count: state.count, sumMs: state.sumMs, maxMs: state.maxMs,
    overLongMs: state.overLongMs, droppedOverMaxMs: state.droppedOverMaxMs, buckets: state.buckets,
  };
  assert.strictEqual(summary.overLongMs, 1, '前提：40ms 帧被探针记为长帧');
  const at50 = hist.summarizeHistogram(summary, { longMs: 50 });
  assert.strictEqual(at50.longFrames, 0, '--long-ms 50 时 40ms 帧不应计为长帧');
  assert.strictEqual(at50.probeOverLongMs, 1, '应保留探针精确值供对照');
  const at20 = hist.summarizeHistogram(summary, { longMs: 20 });
  assert.strictEqual(at20.longFrames, 1, '--long-ms 20 时 40ms 帧应计为长帧');
  const at34 = hist.summarizeHistogram(summary, { longMs: 34 });
  assert.strictEqual(at34.longFrames, 1, '默认 34ms 沿用探针精确计数');
}

function testPureBoundedAndResetSemantics() {
  const state = hist.emptyFrameState();
  hist.recordInterval(state, 6000, { intervalMaxMs: 5000 });
  assert.strictEqual(state.count, 0, '超过上限的间隔只计数不进入分布');
  assert.strictEqual(state.droppedOverMaxMs, 1);
  hist.recordInterval(state, Number.NaN);
  hist.recordInterval(state, -1);
  assert.strictEqual(state.count, 0, '非法间隔不得进入分布');

  const empty = hist.summarizeHistogram(null);
  assert.strictEqual(empty.count, 0);
  assert.strictEqual(empty.p95, 0);
  assert.deepStrictEqual(empty.buckets.map((b) => b.count), new Array(empty.edges.length + 1).fill(0));
}

function testExactPercentilesAndMerge() {
  const intervals = [];
  for (let i = 1; i <= 100; i += 1) intervals.push(i);
  const exact = hist.exactPercentiles(intervals, [0.5, 0.95, 0.99]);
  assert.strictEqual(exact.count, 100);
  assert.strictEqual(exact.p50, 50.5);
  assert.strictEqual(exact.p95, 95.05);
  assert.strictEqual(exact.p99, 99.01);

  const merged = hist.mergeSummaries([
    { count: 2, sumMs: 33.4, maxMs: 16.7, overLongMs: 0, droppedOverMaxMs: 0, buckets: [0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0] },
    { count: 1, sumMs: 50, maxMs: 50, overLongMs: 1, droppedOverMaxMs: 0, buckets: [0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0] },
  ]);
  assert.strictEqual(merged.count, 3);
  assert.strictEqual(merged.maxMs, 50);
  assert.strictEqual(merged.overLongMs, 1);
  assert.strictEqual(merged.buckets.reduce((a, b) => a + b, 0), 3);
}

function testInjectedProbeRecordsAndStaysBounded() {
  const win = installProbe();
  for (let i = 0; i < 5; i += 1) win.__frame(16.7);
  win.__frame(50);
  win.__frame(6000);
  const summary = win.__summary();
  assert.strictEqual(summary.count, 5, '6 次排帧只有 5 个间隔（首帧无间隔）');
  assert.strictEqual(summary.overLongMs, 1, '50ms 应计为长帧');
  assert.strictEqual(summary.droppedOverMaxMs, 1, '6000ms 应被丢弃并单独计数');
  assert.deepStrictEqual(Array.from(win.__ring()), [16.7, 16.7, 16.7, 16.7, 50]);

  for (let i = 0; i < probe.MAX_FRAME_RING + 500; i += 1) win.__frame(16.7);
  assert.strictEqual(win.__ring().length, probe.MAX_FRAME_RING, '环形缓冲必须保持有界');
  assert.strictEqual(win.__summary().count, 5 + probe.MAX_FRAME_RING + 500, '环形缓冲溢出不得丢失累计计数');
  win.__reset();
  assert.strictEqual(win.__summary().count, 0);
  assert.strictEqual(win.__ring().length, 0);
}

function testInjectedProbeKeepsTimerCensusWorking() {
  const win = installProbe();
  win.__schedule(1); // 排队但先不回调：普查应统计到未执行的 rAF
  const census = vm.runInContext('window.__stellaflixTimerCensus()', win.__ctx);
  assert(census && typeof census === 'object', '帧直方图不得破坏既有定时器普查');
  assert.strictEqual(census.rafs, 1, '包装后的 requestAnimationFrame 应仍被普查统计，实际 ' + JSON.stringify(census));
  assert(census.peak >= 1, '普查峰值应记录到并发 rAF 计数');
  win.__flushAt(1000);
  assert.strictEqual(vm.runInContext('window.__stellaflixTimerCensus()', win.__ctx).rafs, 0,
    '回调执行后必须 untrack，否则普查计数泄漏');
}

// 回归守卫：FULL_JS 必须真的能返回帧字段。此前版本在 FULL_JS 里调用了只存在于
// SAMPLE_JS 的 safe()，导致整段快照抛错、fullSnapshots 全空。
function testFullSnapshotCarriesFrameData() {
  const win = installProbe();
  for (let i = 0; i < 3; i += 1) win.__frame(16.7);
  win.__frame(50);
  win.performance.memory = { usedJSHeapSize: 1024 * 1024, totalJSHeapSize: 10 * 1024 * 1024 };
  win.document = {
    getElementsByTagName: () => ({ length: 12 }),
    querySelectorAll: () => ({ length: 3 }),
  };
  win.__stellaflixLongTasks = [];
  win.__stellaflixLongTaskTotalMs = 0;
  win.__stellaflixCollectedErrors = [];
  win.__stellaflixPerfSnapshot = () => ({
    probe: {
      version: 1, enabled: true, uptimeMs: 5000, sinceResetMs: 5000,
      render: {}, counters: {}, topByTotal: [], metrics: {},
    },
    render: {}, runtime: {}, gpu: {}, hardware: {}, budget: {}, renderer: {},
    viewport: {}, frameGates: {}, deepSleep: false,
  });
  const text = vm.runInContext(probe.FULL_JS, win.__ctx);
  const parsed = JSON.parse(text);
  assert(parsed.frame && parsed.frame.count === 3, 'FULL_JS 必须带回帧累计摘要（4 次排帧产生 3 个间隔）');
  assert.strictEqual(parsed.frame.overLongMs, 1);
  assert(Array.isArray(parsed.frameRing) && parsed.frameRing.length === 3, 'FULL_JS 必须带回有界环形缓冲');
  assert.deepStrictEqual(Array.from(parsed.frameRing), [16.7, 16.7, 50]);
  assert(parsed.dom && parsed.dom.nodes === 12, 'FULL_JS 不得因帧字段而整体抛错');
}

// 回归守卫：同一 vsync 时间戳的多个 rAF 回调（主循环 + 闲置引导/可视化等）
// 不得产生 0ms 假帧间隔，否则直方图被污染（真机 S0/S6 数据已证实该场景）。
function testSameVsyncCallbacksAreDeduplicated() {
  const win = installProbe();
  win.__schedule(2);
  win.__flushAt(1000);
  win.__schedule(2);
  win.__flushAt(1016.7);
  win.__schedule(1);
  win.__flushAt(1033.4);
  const summary = win.__summary();
  assert.strictEqual(summary.count, 2, '同帧重复回调不得计入帧间隔');
  assert.deepStrictEqual(Array.from(win.__ring()), [16.7, 16.7]);
  assert.strictEqual(summary.overLongMs, 0);
}

function testSourceContractForProbeInjection() {
  assert(probeSource.includes('__stellaflixFrameHistogram'), 'renderer-probe 必须暴露帧直方图入口');
  assert(probeSource.includes('MAX_FRAME_RING'), 'renderer-probe 必须有环形缓冲上限常量');
  assert(probeSource.includes('out.frame ='), 'SAMPLE_JS 必须携带帧摘要');
  assert(probeSource.includes('frameRing:'), 'FULL_JS 必须携带有界环形缓冲');
  assert(probeSource.includes('__stellaflixFrameHistogram.reset'), 'RESET_JS 必须重置帧直方图');
  assert.strictEqual(probe.MAX_FRAME_RING, 2000);
  assert.strictEqual(probe.FRAME_LONG_MS, 34);
  assert.deepStrictEqual(probe.FRAME_BUCKET_EDGES, [8, 12, 16.7, 20, 25, 33.3, 50, 100, 250, 500, 1000]);
  assert(!/\$\{MAX_FRAME_RING\}/.test(probe.INSTALL_JS), '注入脚本不得残留未插值的模板表达式');
}

function testReportAggregation() {
  const runs = [
    syntheticRun('S1', 1, new Array(200).fill(16.7)),
    syntheticRun('S1', 2, new Array(200).fill(16.7)),
    syntheticRun('S1', 3, new Array(200).fill(50)),
  ];
  const distributions = runs.map((run) => hist.buildRunDistribution(run, {}));
  assert.strictEqual(distributions.filter((item) => item.supported).length, 3);
  const report = cli.buildReport(distributions, {});
  assert.strictEqual(report.scenarios.length, 1);
  const scenario = report.scenarios[0];
  assert.strictEqual(scenario.reps, 3);
  assert.strictEqual(scenario.frames, 600);
  assert(scenario.median.p95 >= 16.7 && scenario.median.p95 <= 20,
    '3 轮中 2 轮 16.7ms、1 轮 50ms，累计 p95 中位数应落在 16.7–20 桶，实际 ' + scenario.median.p95);
  assert(scenario.worstRepP99 >= 50 && scenario.worstRepP99 <= 100,
    '最差 rep 的 p99 应落在 50–100 桶，实际 ' + scenario.worstRepP99);
  assert.strictEqual(scenario.exactRing.ringSize, 200);
  assert.strictEqual(scenario.exactRing.p95, 16.7, '末段精确 p95 的中位数应是 16.7ms');
  assert.strictEqual(scenario.exactRing.p99, 16.7, '末段精确 p99 的中位数应是 16.7ms');
  assert(scenario.merged.buckets.reduce((a, b) => a + b.count, 0) === 600, '合并分桶帧数应与总帧数一致');

  const markdown = cli.formatMarkdown(report);
  assert(markdown.includes('帧时长 p95/p99 直方图报告'), 'Markdown 标题缺失');
  assert(markdown.includes('p95 ms'), 'Markdown 缺 p95 列');
  assert(markdown.includes('S1'), 'Markdown 缺场景行');
  const summaryRow = markdown.split('\n').find((line) => line.startsWith('| S1 |'));
  assert(summaryRow, 'Markdown 缺场景汇总数据行');
  const cells = summaryRow.split('|').map((cell) => cell.trim()).filter(Boolean);
  assert.strictEqual(cells.length, 11,
    '场景汇总行应为 11 列，实际 ' + cells.length + '：' + summaryRow);
  assert.strictEqual(cells[2], '600', '汇总行帧数应为 600');
  assert.strictEqual(cells[10], '16.7', '汇总行末段精确 p99 应为 16.7');
}

function testMedianOfKeepsSmallRatios() {
  assert.strictEqual(cli.medianOf([0.0001, 0.00039, 0.0002]), 0.0002, '占比中位数不得被抹成 0');
  assert.strictEqual(cli.medianOf([7.61, 7.67, 7.63]), 7.63);
}

function testReportMarksLegacyRunsUnsupported() {
  const legacy = { scenario: 'S0', rep: 1, samples: [{ renderer: { timers: null } }], fullSnapshots: [] };
  const distribution = hist.buildRunDistribution(legacy, {});
  assert.strictEqual(distribution.supported, false);
  const report = cli.buildReport([distribution], {});
  assert.strictEqual(report.scenarios.length, 0, '无帧数据的旧轮次不得进入聚合');
}

async function main() {
  testPureBucketAndPercentiles();
  testCustomLongMsIsNotOverriddenByProbeCount();
  testPureBoundedAndResetSemantics();
  testExactPercentilesAndMerge();
  testInjectedProbeRecordsAndStaysBounded();
  testInjectedProbeKeepsTimerCensusWorking();
  testFullSnapshotCarriesFrameData();
  testSameVsyncCallbacksAreDeduplicated();
  testSourceContractForProbeInjection();
  testReportAggregation();
  testMedianOfKeepsSmallRatios();
  testReportMarksLegacyRunsUnsupported();
  console.log('[OK] 帧时长直方图：纯函数/注入层/报告层守卫全部通过');
}

main().catch((error) => {
  console.error(error && error.stack || error);
  process.exitCode = 1;
});
