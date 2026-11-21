'use strict';

// B5 §9 待办 1：S6 长时内存三层归因工具守卫。
// 覆盖三层拆分、总量核对、形状判断（平稳/锯齿/单调增长）、峰值占比与报告聚合。
// 数据用合成 sample（字段与 BoundedSampler 的 appMetrics / renderer.heap 一致），不落盘。

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const LIB_PATH = path.join(__dirname, '..', 'scripts', 'perf', 'lib', 's6-memory-attribution.js');
const CLI_PATH = path.join(__dirname, '..', 'scripts', 'perf', 's6-memory-attribution-report.js');
assert(fs.existsSync(LIB_PATH), 'S6 内存归因纯函数库必须存在');
assert(fs.existsSync(CLI_PATH), 'S6 内存归因报告 CLI 必须存在');

const lib = require(LIB_PATH);
const cli = require(CLI_PATH);

function makeSample(t, heapKB, overrides) {
  const opts = overrides || {};
  return {
    t,
    phase: opts.phase || 'warmup',
    appMetrics: [
      { type: 'Browser', pid: 1, privateBytesKB: opts.browserKB != null ? opts.browserKB : 180000, workingSetKB: 240000 },
      { type: 'GPU', pid: 2, privateBytesKB: opts.gpuKB != null ? opts.gpuKB : 90000, workingSetKB: 120000 },
      { type: 'Tab', pid: 3, privateBytesKB: opts.tabKB != null ? opts.tabKB : 420000, workingSetKB: 520000 },
      { type: 'Utility', pid: 4, privateBytesKB: 40000, workingSetKB: 60000 },
      { type: 'Utility', pid: 5, privateBytesKB: 30000, workingSetKB: 50000 },
    ],
    renderer: {
      rendererNow: t - 1000,
      heap: {
        usedJSHeapSize: (heapKB != null ? heapKB : 150000) * 1024,
      },
    },
  };
}

function makeRun(scenario, rep, samples) {
  return {
    scenario,
    rep,
    timings: { launchedAt: 0, windowFoundMs: 520 },
    samples,
    fullSnapshots: [],
  };
}

function testExtractThreeLayers() {
  const layers = lib.extractMemoryLayers(makeSample(5000, 150000, { tabKB: 420000, gpuKB: 90000, browserKB: 180000 }));
  assert.strictEqual(layers.jsHeapKB, 150000);
  assert.strictEqual(layers.browserPartitionKB, 270000, 'Tab private − JS heap = 420000 − 150000');
  assert.strictEqual(layers.gpuNativeKB, 90000);
  assert.strictEqual(layers.tabPrivateKB, 420000);
  assert.strictEqual(layers.browserProcessKB, 180000);
  assert.strictEqual(layers.utilityProcessKB, 70000);
  assert.strictEqual(layers.totalPrivateKB, 760000, 'Browser+GPU+Tab+Utility 合计');
  assert.strictEqual(layers.tabCount, 1);
  assert.strictEqual(layers.utilityCount, 2);

  const negative = lib.extractMemoryLayers(makeSample(5000, 500000, { tabKB: 420000 }));
  assert.strictEqual(negative.browserPartitionKB, 0, 'JS heap 大于 Tab private 时分区钳到 0，不出负值');
}

function testCollectSortsAndDurations() {
  const run = makeRun('S6', 1, [makeSample(9000, 150000), makeSample(3000, 150000), makeSample(6000, 150000)]);
  const collect = lib.collectRunMemory(run, {});
  assert.deepStrictEqual(collect.records.map((r) => r.t), [3000, 6000, 9000]);
  assert.strictEqual(collect.durationMin, 0.1, '6000ms 间隔换算为 0.1min');
  const long = lib.collectRunMemory(makeRun('S6', 1, [makeSample(0, 150000), makeSample(60000, 150000), makeSample(120000, 150000)]), {});
  assert.strictEqual(long.durationMin, 2);
}

function testShapeDetection() {
  assert.strictEqual(lib.shapeOf([100, 90, 100, 90, 100], {}), '锯齿（GC 回收）');
  assert.strictEqual(lib.shapeOf([100, 120, 140, 160, 180, 200], {}), '单调增长（需关注）');
  assert.strictEqual(lib.shapeOf([100, 100.05, 99.95, 100, 100.02], {}), '平稳平台');
  assert.strictEqual(lib.shapeOf([1, 2], {}), '样本不足');
  const saw = lib.detectSawtooth([100, 90, 100, 90, 100], { dropRatio: 0.03 });
  assert.strictEqual(saw.count, 2);
  assert.strictEqual(saw.events[0].riseRatio, 0.1111);
}

function testSlopePerHourUsesRealSampleInterval() {
  // 每秒 1 样本：每样本 +10 KB → 36000 KB/h。
  const perSecond = { records: [0, 1, 2, 3].map((i) => ({ t: i * 1000, jsHeapKB: 100 + i * 10 })), durationMin: 0.05 };
  const a = lib.summarizeLayers(perSecond, {});
  assert.strictEqual(a.layers.jsHeap.slopePerSampleKB, 10);
  assert.strictEqual(a.layers.jsHeap.slopePerHourKB, 36000);
  assert.strictEqual(a.layers.jsHeap.sampleIntervalMs, 1000);

  // 每 5 秒 1 样本：同样每样本 +10 KB，但每小时只有 720 样本 → 7200 KB/h。
  const perFiveSeconds = { records: [0, 1, 2, 3].map((i) => ({ t: i * 5000, jsHeapKB: 100 + i * 10 })), durationMin: 0.3 };
  const b = lib.summarizeLayers(perFiveSeconds, {});
  assert.strictEqual(b.layers.jsHeap.slopePerHourKB, 7200, '斜率不得隐含假设 1s 采样间隔');
  assert.strictEqual(b.layers.jsHeap.sampleIntervalMs, 5000);
}

function testSummarizeLayersAndPeakShares() {
  const samples = [];
  for (let i = 0; i < 20; i += 1) {
    samples.push(makeSample(i * 1000, 150000 + i * 1000, { tabKB: 420000 + i * 2000, gpuKB: 90000 + i * 500 }));
  }
  const collect = lib.collectRunMemory(makeRun('S6', 1, samples), {});
  const summary = lib.summarizeLayers(collect, {});
  assert.strictEqual(summary.samples, 20);
  assert.strictEqual(summary.layers.jsHeap.firstKB, 150000);
  assert.strictEqual(summary.layers.jsHeap.lastKB, 169000);
  assert.strictEqual(summary.layers.jsHeap.growthKB, 19000);
  assert(summary.layers.gpuNative.growthKB > 0);
  const shares = summary.peakShares;
  const total = shares.jsHeapRatio + shares.browserPartitionRatio + shares.gpuNativeRatio
    + shares.browserProcessRatio + shares.utilityProcessRatio;
  assert(total > 0.999 && total < 1.001, '峰值三层占比应约等于 100%，实际 ' + total);
  assert(summary.peakRecord, '应记录峰值样本');
}

function testBuildReportAggregation() {
  const entries = [
    { scenario: 'S6', rep: 1, run: makeRun('S6', 1, [makeSample(0, 150000), makeSample(60000, 160000)]) },
    { scenario: 'S6', rep: 2, run: makeRun('S6', 2, [makeSample(0, 140000), makeSample(60000, 150000)]) },
  ];
  const report = lib.buildReport(entries, {});
  assert.strictEqual(report.scenarios.length, 1);
  const scenario = report.scenarios[0];
  assert.strictEqual(scenario.reps, 2);
  assert.strictEqual(scenario.medianJsHeapGrowthKB, 10000);
  assert.strictEqual(scenario.runs.length, 2);
  const markdown = cli.formatMarkdown(report);
  assert(markdown.includes('S6 长时内存三层归因报告'), 'Markdown 标题缺失');
  assert(markdown.includes('渲染堆（JS heap）'), 'Markdown 缺三层表');
  assert(markdown.includes('峰值时刻'), 'Markdown 缺峰值占比');
}

function testLegacySampleWithoutMetricsIsSafe() {
  const run = makeRun('S6', 1, [{ t: 1, phase: 'warmup', appMetrics: [], renderer: { rendererNow: 1, heap: null } }]);
  const layers = lib.extractMemoryLayers(run.samples[0]);
  assert.strictEqual(layers.totalPrivateKB, 0);
  assert.strictEqual(layers.browserPartitionKB, 0);
  const summary = lib.summarizeLayers(lib.collectRunMemory(run, {}), {});
  assert.strictEqual(summary.layers.totalPrivate.peakKB, 0);
}

function testBuildTrendIsBoundedAndMonotonicInIndex() {
  const records = [];
  for (let i = 0; i < 25; i += 1) {
    records.push({ t: i * 1000, jsHeapKB: 100 + i, totalPrivateKB: 400 + i * 2 });
  }
  const trend = lib.buildTrend(records, 'jsHeapKB', { bucketMs: 5000 });
  assert(trend.length > 1 && trend.length <= 6, '25s 按 5s 分桶应得 5 桶，实际 ' + trend.length);
  assert.deepStrictEqual(trend.map((b) => b.index), [0, 1, 2, 3, 4]);
  assert.strictEqual(trend[0].n, 5);
  assert.strictEqual(trend[0].minKB, 100);
  assert.strictEqual(trend[0].maxKB, 104);
  assert.strictEqual(trend[0].meanKB, 102);
  assert.deepStrictEqual(lib.buildTrend([], 'jsHeapKB', { bucketMs: 5000 }), []);

  const entries = [
    { scenario: 'S6', rep: 1, run: makeRun('S6', 1, [makeSample(0, 150000), makeSample(60000, 160000), makeSample(120000, 170000)]) },
  ];
  const report = lib.buildReport(entries, {});
  const trendBlock = report.scenarios[0].trends[0];
  assert.strictEqual(trendBlock.bucketMs, 60000, 'span 120s 应取 max(60s, 10s) = 60s 桶宽');
  assert(trendBlock.jsHeap.length >= 2, '应产出分时趋势');
  const markdown = cli.formatMarkdown(report);
  assert(markdown.includes('分时趋势'), 'Markdown 缺分时趋势表');
  assert(markdown.includes('桶起始 min'), 'Markdown 分时趋势表头缺失');
}

function testCliArgParsing() {
  const args = cli.parseArgs(['node', 'x', '--dir', 'outputs/perf/b5s9/runs', '--out', 'outputs/perf/b5s9/s6-memory-attribution']);
  assert.strictEqual(args.dir, 'outputs/perf/b5s9/runs');
  assert.strictEqual(args.out, 'outputs/perf/b5s9/s6-memory-attribution');
  const runs = cli.parseArgs(['node', 'x', '--runs', 'a.json', 'b.json']);
  assert.deepStrictEqual(runs.runs, ['a.json', 'b.json']);
}

async function main() {
  testExtractThreeLayers();
  testCollectSortsAndDurations();
  testShapeDetection();
  testSummarizeLayersAndPeakShares();
  testSlopePerHourUsesRealSampleInterval();
  testBuildReportAggregation();
  testLegacySampleWithoutMetricsIsSafe();
  testBuildTrendIsBoundedAndMonotonicInIndex();
  testCliArgParsing();
  console.log('[OK] S6 内存三层归因：拆分/形状/占比/聚合守卫全部通过');
}

main().catch((error) => {
  console.error(error && error.stack || error);
  process.exitCode = 1;
});
