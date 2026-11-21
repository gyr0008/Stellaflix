'use strict';

// 帧时长（rAF 帧间隔）直方图纯函数层 —— B5 §9 待办 3。
// 数据来自 scripts/perf/lib/renderer-probe.js 注入的 window.__stellaflixFrameHistogram：
//   summary() → { count, sumMs, maxMs, overLongMs, droppedOverMaxMs, buckets[] }（整轮累计分桶）
//   ring()    → 最近 MAX_FRAME_RING 条原始帧间隔（末段精确分位数）
// 本文件只做纯计算：不做 I/O、不读取文件、不改变入参语义。
// 红线：所有输出有界；空输入安全返回零值；分位数口径与 lib/util.js 的 percentile 一致
// （rank = p × (n − 1)，桶内线性插值）。

const { percentile, round } = require('./util');

const DEFAULT_BUCKET_EDGES = [8, 12, 16.7, 20, 25, 33.3, 50, 100, 250, 500, 1000];
const DEFAULT_LONG_MS = 34;
const DEFAULT_INTERVAL_MAX_MS = 5000;

function toFiniteNumbers(values) {
  return (Array.isArray(values) ? values : [])
    .map((v) => Number(v))
    .filter((v) => Number.isFinite(v));
}

function normalizeEdges(edges) {
  const list = toFiniteNumbers(edges).filter((v) => v > 0).sort((a, b) => a - b);
  return list.length ? list : DEFAULT_BUCKET_EDGES.slice();
}

function emptyFrameState(edges) {
  const list = normalizeEdges(edges);
  return {
    edges: list,
    count: 0,
    sumMs: 0,
    maxMs: 0,
    overLongMs: 0,
    droppedOverMaxMs: 0,
    buckets: new Array(list.length + 1).fill(0),
  };
}

function bucketIndexForValue(value, edges) {
  let index = 0;
  while (index < edges.length && value >= edges[index]) index += 1;
  return index;
}

// 累计分桶状态上记录一条帧间隔。state 必须由 emptyFrameState 建立。
function recordInterval(state, intervalMs, options) {
  const opts = options || {};
  const longMs = Number(opts.longMs) || DEFAULT_LONG_MS;
  const maxMs = Number(opts.intervalMaxMs) || DEFAULT_INTERVAL_MAX_MS;
  if (!state || !Array.isArray(state.edges) || !Array.isArray(state.buckets)) return state;
  const value = Number(intervalMs);
  if (!isFinite(value) || value < 0) return state;
  if (value > maxMs) {
    state.droppedOverMaxMs += 1;
    return state;
  }
  state.count += 1;
  state.sumMs += value;
  if (value > state.maxMs) state.maxMs = value;
  if (value > longMs) state.overLongMs += 1;
  state.buckets[bucketIndexForValue(value, state.edges)] += 1;
  return state;
}

function percentileFromBuckets(counts, edges, maxMs, p) {
  let total = 0;
  for (let i = 0; i < counts.length; i += 1) total += counts[i];
  if (!total) return 0;
  const rank = Math.max(0, Math.min(1, Number(p) || 0)) * (total - 1);
  let acc = 0;
  for (let i = 0; i < counts.length; i += 1) {
    const c = counts[i];
    if (c <= 0) continue;
    if (acc + c > rank) {
      const lo = i === 0 ? 0 : edges[i - 1];
      const hi = i < edges.length ? edges[i] : Math.max(lo * 2, Number(maxMs) || lo * 2);
      const frac = (rank - acc) / c;
      return lo + (hi - lo) * Math.max(0, Math.min(1, frac));
    }
    acc += c;
  }
  return Number(maxMs) || 0;
}

function bucketCountsFromSummary(summary, edges) {
  const raw = toFiniteNumbers(summary && summary.buckets);
  const out = new Array(edges.length + 1).fill(0);
  for (let i = 0; i < out.length; i += 1) out[i] = raw[i] || 0;
  return out;
}

// 把渲染进程交出的累计分桶摘要压成可读分布。
function summarizeHistogram(summary, options) {
  const opts = options || {};
  const edges = normalizeEdges(opts.edges);
  const longMs = Number(opts.longMs) || DEFAULT_LONG_MS;
  // 探针只按固定阈值统计 overLongMs（见 renderer-probe.js 的 FRAME_LONG_MS）。
  // 只有请求阈值与之一致时才能直接采用；否则必须用分桶重算，否则 --long-ms 会被静默忽略。
  const probeLongMs = Number(opts.probeLongMs) || DEFAULT_LONG_MS;
  const counts = bucketCountsFromSummary(summary, edges);
  const declaredCount = Number(summary && summary.count) || 0;
  const bucketTotal = counts.reduce((a, b) => a + b, 0);
  const count = declaredCount || bucketTotal;
  const sumMs = Number(summary && summary.sumMs) || 0;
  const maxMs = Number(summary && summary.maxMs) || (edges.length ? edges[edges.length - 1] : 0);
  const longIndex = bucketIndexForValue(longMs, edges);
  const probeOverLongMs = Number(summary && summary.overLongMs) || 0;
  const bucketOverLongMs = counts.slice(longIndex).reduce((a, b) => a + b, 0);
  const overLongMs = Math.abs(longMs - probeLongMs) < 0.001 ? probeOverLongMs : bucketOverLongMs;
  const dropped = Number(summary && summary.droppedOverMaxMs) || 0;
  const buckets = counts.map((c, i) => ({
    fromMs: i === 0 ? 0 : edges[i - 1],
    toMs: i < edges.length ? edges[i] : null,
    count: c,
    ratio: count ? round(c / count, 5) : 0,
  }));
  return {
    count,
    sumMs: round(sumMs, 2),
    meanMs: count ? round(sumMs / count, 2) : 0,
    p50: round(percentileFromBuckets(counts, edges, maxMs, 0.5), 2),
    p95: round(percentileFromBuckets(counts, edges, maxMs, 0.95), 2),
    p99: round(percentileFromBuckets(counts, edges, maxMs, 0.99), 2),
    maxMs: round(maxMs, 2),
    longFrames: overLongMs,
    longFrameRatio: count ? round(overLongMs / count, 5) : 0,
    // 自定义阈值时分桶是粗粒度近似，这里保留探针的精确值便于对照。
    probeOverLongMs,
    bucketOverLongMs,
    droppedOverMaxMs: dropped,
    longMs,
    edges: edges.slice(),
    buckets,
  };
}

function percentileKey(p) {
  return 'p' + String(Math.round(Math.max(0, Math.min(1, Number(p) || 0)) * 100));
}

// 从原始帧间隔数组算精确分位数（用于末段环形缓冲）。
function exactPercentiles(intervals, points, options) {
  const opts = options || {};
  const list = toFiniteNumbers(intervals).filter((v) => v >= 0);
  const ps = (Array.isArray(points) ? points : [0.5, 0.95, 0.99]).map(Number);
  const out = { count: list.length, unit: 'ms' };
  if (!list.length) {
    for (const p of ps) out[percentileKey(p)] = 0;
    return out;
  }
  const sorted = list.slice().sort((a, b) => a - b);
  for (const p of ps) out[percentileKey(p)] = round(percentile(sorted, p), 2);
  return out;
}

// 合并多份累计分桶摘要（跨阶段/跨轮次先汇总再算分位数时使用）。
function mergeSummaries(summaries, options) {
  const opts = options || {};
  const edges = normalizeEdges(opts.edges);
  const out = {
    count: 0,
    sumMs: 0,
    maxMs: 0,
    overLongMs: 0,
    droppedOverMaxMs: 0,
    buckets: new Array(edges.length + 1).fill(0),
  };
  const list = Array.isArray(summaries) ? summaries : [];
  for (const summary of list) {
    if (!summary) continue;
    out.count += Number(summary.count) || 0;
    out.sumMs += Number(summary.sumMs) || 0;
    out.maxMs = Math.max(out.maxMs, Number(summary.maxMs) || 0);
    out.overLongMs += Number(summary.overLongMs) || 0;
    out.droppedOverMaxMs += Number(summary.droppedOverMaxMs) || 0;
    const counts = toFiniteNumbers(summary.buckets);
    for (let i = 0; i < out.buckets.length; i += 1) out.buckets[i] += counts[i] || 0;
  }
  out.sumMs = round(out.sumMs, 3);
  out.maxMs = round(out.maxMs, 2);
  return out;
}

// 从一轮原始 run JSON 中提取帧数据：最后一个有效累计摘要 + 最后一个非空环形缓冲。
function extractRunFrameData(run) {
  const samples = run && Array.isArray(run.samples) ? run.samples : [];
  let cumulative = null;
  for (let i = samples.length - 1; i >= 0; i -= 1) {
    const frame = samples[i] && samples[i].renderer && samples[i].renderer.frame;
    if (frame && Number(frame.count) > 0) {
      cumulative = frame;
      break;
    }
  }
  const fulls = run && Array.isArray(run.fullSnapshots) ? run.fullSnapshots : [];
  let ring = null;
  let ringPhase = null;
  let ringIndex = null;
  for (let i = fulls.length - 1; i >= 0; i -= 1) {
    const snap = fulls[i];
    const candidate = snap && Array.isArray(snap.frameRing) ? snap.frameRing : null;
    if (candidate && candidate.length) {
      ring = candidate;
      ringPhase = snap.phase || null;
      ringIndex = Number.isFinite(Number(snap.index)) ? Number(snap.index) : null;
      break;
    }
  }
  return { cumulative, ring, ringPhase, ringIndex, supported: Boolean(cumulative || ring) };
}

// 单轮分布：整轮累计（分桶近似） + 末段环形缓冲（精确）。
function buildRunDistribution(run, options) {
  const opts = options || {};
  const extracted = extractRunFrameData(run);
  return {
    scenario: (run && run.scenario) || null,
    rep: (run && run.rep) || null,
    supported: extracted.supported,
    cumulative: extracted.cumulative ? summarizeHistogram(extracted.cumulative, opts) : null,
    exactRing: extracted.ring ? exactPercentiles(extracted.ring, [0.5, 0.95, 0.99]) : null,
    ringPhase: extracted.ringPhase,
    ringIndex: extracted.ringIndex,
    ringSize: extracted.ring ? extracted.ring.length : 0,
  };
}

module.exports = {
  DEFAULT_BUCKET_EDGES,
  DEFAULT_LONG_MS,
  DEFAULT_INTERVAL_MAX_MS,
  normalizeEdges,
  toFiniteNumbers,
  emptyFrameState,
  bucketIndexForValue,
  recordInterval,
  percentileFromBuckets,
  summarizeHistogram,
  exactPercentiles,
  mergeSummaries,
  extractRunFrameData,
  buildRunDistribution,
  percentileKey,
};
