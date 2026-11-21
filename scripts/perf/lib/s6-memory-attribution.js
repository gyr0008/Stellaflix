'use strict';

// S6 长时内存三层归因纯函数层 —— B5 §9 待办 1。
// 把「Tab 私有内存」拆成三层：
//   ① 渲染堆（JS heap）：主渲染进程 performance.memory.usedJSHeapSize（SAMPLE_JS 的 renderer.heap）；
//   ② 浏览器分区：Tab 进程 privateBytes − ①（V8/DOM/合成器等原生占用）；
//   ③ GPU 原生：GPU 进程 privateBytes。
// 另记录 Browser / Utility 进程私有内存用于总量核对。
// 本文件只做纯计算，不做 I/O；不做无限拟合，斜率只用于形状判断。

const { round, percentile, linearSlope } = require('./util');

const LAYERS = ['jsHeap', 'browserPartition', 'gpuNative', 'tabPrivate', 'browserProcess', 'utilityProcess', 'totalPrivate'];

function toKb(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function sumByType(appMetrics, type) {
  let privateKB = 0;
  let workingSetKB = 0;
  let count = 0;
  for (const proc of appMetrics) {
    if (!proc || String(proc.type) !== String(type)) continue;
    count += 1;
    privateKB += toKb(proc.privateBytesKB);
    workingSetKB += toKb(proc.workingSetKB);
  }
  return { privateKB, workingSetKB, count };
}

// 单样本三层归因。sample 为 BoundedSampler 产物。
function extractMemoryLayers(sample) {
  const appMetrics = sample && Array.isArray(sample.appMetrics) ? sample.appMetrics : [];
  const tab = sumByType(appMetrics, 'Tab');
  const gpu = sumByType(appMetrics, 'GPU');
  const browser = sumByType(appMetrics, 'Browser');
  const utility = sumByType(appMetrics, 'Utility');
  // performance.memory.usedJSHeapSize 单位是字节；统一换算成 KB 与 appMetrics 对齐。
  const jsHeapRaw = sample && sample.renderer ? Number(sample.renderer.heap && sample.renderer.heap.usedJSHeapSize) : NaN;
  const jsHeapKB = Number.isFinite(jsHeapRaw) && jsHeapRaw > 0 ? jsHeapRaw / 1024 : 0;
  const browserPartitionKB = Math.max(0, tab.privateKB - jsHeapKB);
  const totalPrivate = tab.privateKB + gpu.privateKB + browser.privateKB + utility.privateKB;
  return {
    t: sample ? Number(sample.t) : 0,
    phase: (sample && sample.phase) || null,
    rendererNow: sample && sample.renderer ? Number(sample.renderer.rendererNow) : null,
    jsHeapKB,
    browserPartitionKB,
    gpuNativeKB: gpu.privateKB,
    gpuWorkingSetKB: gpu.workingSetKB,
    gpuCount: gpu.count,
    tabPrivateKB: tab.privateKB,
    tabWorkingSetKB: tab.workingSetKB,
    tabCount: tab.count,
    browserProcessKB: browser.privateKB,
    utilityProcessKB: utility.privateKB,
    utilityCount: utility.count,
    totalPrivateKB: totalPrivate,
  };
}

function collectRunMemory(run, options) {
  const opts = options || {};
  const samples = run && Array.isArray(run.samples) ? run.samples : [];
  const records = [];
  for (const sample of samples) {
    const record = extractMemoryLayers(sample);
    if (!Number.isFinite(record.t)) continue;
    records.push(record);
  }
  records.sort((a, b) => a.t - b.t);
  const durationMin = records.length > 1 ? round((records[records.length - 1].t - records[0].t) / 60000, 1) : 0;
  return {
    scenario: (run && run.scenario) || null,
    rep: (run && run.rep) || null,
    durationMin,
    samples: records.length,
    records,
  };
}

function layerValues(records, key) {
  return records.map((record) => Number(record[key]) || 0);
}

// 计划 §2.3.6 口径：出现「局部最小后回升 ≥ threshold」记为一次锯齿。
function detectSawtooth(values, options) {
  const opts = options || {};
  const threshold = Number(opts.dropRatio) || 0.03;
  const events = [];
  let i = 1;
  while (i < values.length - 1) {
    if (values[i] > 0 && values[i] <= values[i - 1] && values[i] < values[i + 1]) {
      const minValue = values[i];
      let j = i + 1;
      let peak = minValue;
      while (j < values.length && values[j] >= values[j - 1]) {
        peak = values[j];
        j += 1;
      }
      const riseRatio = (peak - minValue) / minValue;
      if (riseRatio >= threshold) {
        events.push({ index: i, minKB: round(minValue, 1), peakKB: round(peak, 1), riseRatio: round(riseRatio, 4) });
      }
      i = j;
    } else {
      i += 1;
    }
  }
  return { threshold, count: events.length, events: events.slice(0, 50) };
}

function shapeOf(values, options) {
  const opts = options || {};
  if (values.length < 3) return '样本不足';
  const slope = linearSlope(values);
  const span = values[values.length - 1] - values[0];
  const peak = Math.max.apply(null, values);
  const base = Math.min.apply(null, values) || 1;
  const relativeGrowth = span / base;
  const saw = detectSawtooth(values, opts);
  if (saw.count >= 2) return '锯齿（GC 回收）';
  if (relativeGrowth > (Number(opts.growthRatio) || 0.5) && slope > 0) return '单调增长（需关注）';
  if (Math.abs(relativeGrowth) <= 0.15 && Math.abs(slope) < (Number(opts.slopeEpsilon) || 0.01)) return '平稳平台';
  return slope > 0 ? '缓慢增长' : '缓慢下降';
}

function summarizeLayers(collect, options) {
  const opts = options || {};
  const records = collect && Array.isArray(collect.records) ? collect.records : [];
  const durationMin = collect ? Number(collect.durationMin) || 0 : 0;
  const layers = {};
  // linearSlope 是「每样本」斜率；换算 KB/h 必须用真实采样间隔，
  // 否则 --interval-ms 非 1000 的轮次会被整体缩放（默认 1000ms 时结果不变）。
  const dts = [];
  for (let i = 1; i < records.length; i += 1) {
    const dt = Number(records[i].t) - Number(records[i - 1].t);
    if (Number.isFinite(dt) && dt > 0) dts.push(dt);
  }
  const dtMs = dts.length ? percentile(dts, 0.5) : 0;
  const samplesPerHour = dtMs > 0 ? 3600000 / dtMs : 0;
  for (const layer of LAYERS) {
    const values = layerValues(records, layer === 'jsHeap' ? 'jsHeapKB'
      : layer === 'browserPartition' ? 'browserPartitionKB'
        : layer === 'gpuNative' ? 'gpuNativeKB'
          : layer === 'tabPrivate' ? 'tabPrivateKB'
            : layer === 'browserProcess' ? 'browserProcessKB'
              : layer === 'utilityProcess' ? 'utilityProcessKB' : 'totalPrivateKB');
    const first = values.length ? values[0] : 0;
    const last = values.length ? values[values.length - 1] : 0;
    const peak = values.length ? Math.max.apply(null, values) : 0;
    const valley = values.length ? Math.min.apply(null, values) : 0;
    const slope = linearSlope(values);
    layers[layer] = {
      firstKB: round(first, 1),
      lastKB: round(last, 1),
      peakKB: round(peak, 1),
      valleyKB: round(valley, 1),
      medianKB: round(percentile(values, 0.5), 1),
      slopePerSampleKB: round(slope, 5),
      slopePerHourKB: round(slope * samplesPerHour, 1),
      sampleIntervalMs: round(dtMs, 1),
      growthKB: round(last - first, 1),
      shape: shapeOf(values, opts),
      sawtooth: detectSawtooth(values, opts),
    };
  }
  // 峰值时刻的三层占比（以 totalPrivate 峰值样本为准）
  let peakRecord = null;
  for (const record of records) {
    if (!peakRecord || record.totalPrivateKB > peakRecord.totalPrivateKB) peakRecord = record;
  }
  const peakShares = {};
  if (peakRecord) {
    const total = peakRecord.totalPrivateKB || 1;
    peakShares.jsHeapRatio = round(peakRecord.jsHeapKB / total, 4);
    peakShares.browserPartitionRatio = round(peakRecord.browserPartitionKB / total, 4);
    peakShares.gpuNativeRatio = round(peakRecord.gpuNativeKB / total, 4);
    peakShares.browserProcessRatio = round(peakRecord.browserProcessKB / total, 4);
    peakShares.utilityProcessRatio = round(peakRecord.utilityProcessKB / total, 4);
  }
  return {
    durationMin,
    samples: records.length,
    layers,
    peakShares,
    peakRecord,
  };
}

function buildTrend(records, key, options) {
  const opts = options || {};
  const bucketMs = Number(opts.bucketMs) || 600000;
  if (!records.length) return [];
  const start = records[0].t;
  const buckets = [];
  let current = null;
  for (const record of records) {
    const index = Math.floor((record.t - start) / bucketMs);
    if (!current || current.index !== index) {
      current = { index, n: 0, sum: 0, min: Infinity, max: 0, fromMs: record.t - start };
      buckets.push(current);
    }
    const value = Number(record[key]) || 0;
    current.n += 1;
    current.sum += value;
    if (value < current.min) current.min = value;
    if (value > current.max) current.max = value;
  }
  return buckets.map((bucket) => ({
    index: bucket.index,
    n: bucket.n,
    fromMs: bucket.fromMs,
    meanKB: round(bucket.sum / bucket.n, 1),
    minKB: round(bucket.min, 1),
    maxKB: round(bucket.max, 1),
  }));
}

function buildReport(entries, options) {
  const opts = options || {};
  const byScenario = new Map();
  for (const entry of (Array.isArray(entries) ? entries : [])) {
    if (!entry || !entry.run) continue;
    const collect = collectRunMemory(entry.run, opts);
    const summary = summarizeLayers(collect, opts);
    const key = String(entry.scenario || collect.scenario || 'UNKNOWN');
    if (!byScenario.has(key)) byScenario.set(key, { scenario: key, reps: [] });
    byScenario.get(key).reps.push({
      rep: entry.rep != null ? entry.rep : collect.rep,
      file: entry.file || null,
      run: entry.run,
      durationMin: collect.durationMin,
      samples: collect.samples,
      summary,
    });
  }
  const scenarios = [];
  for (const [scenario, group] of Array.from(byScenario.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
    const durations = group.reps.map((rep) => rep.durationMin);
    const totalGrowth = group.reps.map((rep) => rep.summary.layers.totalPrivate.growthKB);
    const jsHeapGrowth = group.reps.map((rep) => rep.summary.layers.jsHeap.growthKB);
    const browserPartitionGrowth = group.reps.map((rep) => rep.summary.layers.browserPartition.growthKB);
    const gpuGrowth = group.reps.map((rep) => rep.summary.layers.gpuNative.growthKB);
    // 有界分时趋势：默认把整轮切成约 12 桶（恰为桶宽整数倍时 13 桶），用来看清「单调增长」还是「大幅锯齿」。
    const trends = [];
    for (const rep of group.reps) {
      const collect = collectRunMemory(rep.run, opts);
      const spanMs = collect.records.length > 1
        ? collect.records[collect.records.length - 1].t - collect.records[0].t : 0;
      const bucketMs = Math.max(60000, Math.round(spanMs / 12));
      trends.push({
        rep: rep.rep,
        bucketMs,
        jsHeap: buildTrend(collect.records, 'jsHeapKB', { bucketMs }),
        browserPartition: buildTrend(collect.records, 'browserPartitionKB', { bucketMs }),
        gpuNative: buildTrend(collect.records, 'gpuNativeKB', { bucketMs }),
        totalPrivate: buildTrend(collect.records, 'totalPrivateKB', { bucketMs }),
      });
    }
    scenarios.push({
      scenario,
      reps: group.reps.length,
      durationMin: durations.length ? Math.min.apply(null, durations) : 0,
      maxDurationMin: durations.length ? Math.max.apply(null, durations) : 0,
      medianTotalGrowthKB: round(percentile(totalGrowth, 0.5), 1),
      medianJsHeapGrowthKB: round(percentile(jsHeapGrowth, 0.5), 1),
      medianBrowserPartitionGrowthKB: round(percentile(browserPartitionGrowth, 0.5), 1),
      medianGpuGrowthKB: round(percentile(gpuGrowth, 0.5), 1),
      trends,
      runs: group.reps.map((rep) => ({
        rep: rep.rep,
        file: rep.file,
        durationMin: rep.durationMin,
        samples: rep.samples,
        layers: rep.summary.layers,
        peakShares: rep.summary.peakShares,
        peakRecord: rep.summary.peakRecord,
      })),
    });
  }
  return {
    schema: 1,
    kind: 's6-memory-attribution',
    generatedAt: Date.now(),
    layers: LAYERS.slice(),
    scenarios,
  };
}

module.exports = {
  LAYERS,
  extractMemoryLayers,
  collectRunMemory,
  summarizeLayers,
  detectSawtooth,
  shapeOf,
  buildTrend,
  buildReport,
};
