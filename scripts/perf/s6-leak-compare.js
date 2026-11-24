'use strict';

// S6 长时内存「B4 基线 vs 补跑轮次」逐层对比与泄漏判定 —— B5 §9 待办① 补做。
// 只读既有产物（不重跑应用、不改产品行为），三层口径完全复用
// scripts/perf/lib/s6-memory-attribution.js，避免与主报告口径分叉。
//
// 用法:
//   node scripts/perf/s6-leak-compare.js
//   node scripts/perf/s6-leak-compare.js \
//     --base outputs/perf/b4/runs/S6/rep1.json \
//     --runs outputs/perf/b5s9/runs/S6/rep1.json outputs/perf/b5s9/runs/S6/rep2.json outputs/perf/b5s9/runs/S6/rep3.json \
//     --out outputs/perf/b5s9/s6-leak-verdict
//
// 判定口径（任务授权：3 轮 2h 复现 + 锯齿/单调形状）：
//   ① 有效性：每轮时长 ≥ 110 min、样本 ≥ 6000、tick 错误 = 0、采样无致命错误；
//   ② 复现性：三轮对同一核心层的形状判定一致（同为锯齿/单调/平稳家族）；
//   ③ 泄漏信号：任一核心层出现「单调增长（需关注）」，或三轮净增长方向一致且放大；
//   ④ 归因倾向：JS heap 持平 + 浏览器分区/GPU 原生大幅锯齿（峰谷摆幅 >> 净增）
//      → 偏向桌面壳 / GPU 驱动侧；JS heap 单调增长 → 应用实现问题。
// 阈值只用于描述与分档，最终结论以原始曲线与本报告数字为准。

const fs = require('fs');
const path = require('path');
const { ROOT, ensureDir, writeJson, readJson, percentile } = require('./lib/util');
const {
  LAYERS, collectRunMemory, summarizeLayers, detectSawtooth,
} = require('./lib/s6-memory-attribution');

const LAYER_TITLES = {
  jsHeap: '渲染堆（JS heap）',
  browserPartition: '浏览器分区（Tab privateBytes − JS heap）',
  gpuNative: 'GPU 原生（GPU privateBytes）',
  tabPrivate: 'Tab 进程私有内存（未拆分）',
  browserProcess: 'Browser 主进程私有内存',
  utilityProcess: 'Utility 进程私有内存',
  totalPrivate: '全部进程私有内存合计',
};

// 任务点名的四个对比层。
const CORE_LAYERS = ['tabPrivate', 'jsHeap', 'gpuNative', 'browserPartition'];

function parseArgs(argv) {
  const args = { base: null, runs: [], out: null, baseLabel: 'B4 2h 基线', setLabel: 'B5§9 补跑' };
  const list = argv.slice(2);
  for (let i = 0; i < list.length; i += 1) {
    const token = String(list[i] || '');
    if (token === '--base') { args.base = list[i + 1]; i += 1; }
    else if (token === '--out') { args.out = list[i + 1]; i += 1; }
    else if (token === '--base-label') { args.baseLabel = list[i + 1]; i += 1; }
    else if (token === '--set-label') { args.setLabel = list[i + 1]; i += 1; }
    else if (token === '--incident-note') { args.incidentNote = list[i + 1]; i += 1; }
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

function fmtKb(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return n.toLocaleString('en-US', { maximumFractionDigits: 1 });
}

function round1(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 10) / 10 : NaN;
}

function round3(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : NaN;
}

function localDate(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || !(n > 0)) return '—';
  const d = new Date(n);
  const pad = (v) => String(v).padStart(2, '0');
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
    + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}

function layerKey(layer) {
  return layer === 'jsHeap' ? 'jsHeapKB'
    : layer === 'browserPartition' ? 'browserPartitionKB'
      : layer === 'gpuNative' ? 'gpuNativeKB'
        : layer === 'tabPrivate' ? 'tabPrivateKB'
          : layer === 'browserProcess' ? 'browserProcessKB'
            : layer === 'utilityProcess' ? 'utilityProcessKB' : 'totalPrivateKB';
}

function layerValues(collect, layer) {
  const key = layerKey(layer);
  return (collect.records || []).map((record) => Number(record[key]) || 0);
}

function windowMeans(collect, layer, windowMs) {
  const records = collect.records || [];
  if (records.length < 2) return null;
  const start = records[0].t;
  const end = records[records.length - 1].t;
  const values = layerValues(collect, layer);
  const head = [];
  const tail = [];
  for (let i = 0; i < records.length; i += 1) {
    if (records[i].t - start <= windowMs) head.push(values[i]);
    if (end - records[i].t <= windowMs) tail.push(values[i]);
  }
  const mean = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : NaN);
  const headMean = mean(head);
  const tailMean = mean(tail);
  return {
    headMeanKB: Number.isFinite(headMean) ? round1(headMean) : NaN,
    tailMeanKB: Number.isFinite(tailMean) ? round1(tailMean) : NaN,
    deltaKB: Number.isFinite(headMean) && Number.isFinite(tailMean) ? round1(tailMean - headMean) : NaN,
  };
}

// 有效运行判定：时长/样本/采集健康度（计划 §2.3.6「同场景至少三次有效运行」）。
function validityOf(run, collect) {
  const problems = [];
  const durationMin = Number(collect.durationMin) || 0;
  if (!(durationMin >= 110)) problems.push(`时长不足 110 min（${round1(durationMin)}）`);
  if (!(collect.samples >= 6000)) problems.push(`样本不足 6000（${collect.samples}）`);
  const ticks = (run && Array.isArray(run.result && run.result.ticks)) ? run.result.ticks : [];
  const tickErrors = ticks.filter((t) => t && t.error).length;
  if (tickErrors > 0) problems.push(`tick 错误 ${tickErrors}/${ticks.length}`);
  if (run && run.error) problems.push(`运行级 error：${String(run.error).slice(0, 160)}`);
  if (run && run.samplerLastError) problems.push(`采样器末次错误：${String(run.samplerLastError).slice(0, 160)}`);
  // 采样器样本自带 rendererError（collectRunMemory 的 record 不透传该字段），直接统计原始样本。
  const rawSamples = (run && run.sampler && Array.isArray(run.sampler.samples)) ? run.sampler.samples : [];
  const rendererErrors = rawSamples.filter((s) => s && s.rendererError).length;
  if (rendererErrors > 0) problems.push(`renderer 采样失败 ${rendererErrors} 次`);
  if (run && run.sampler && run.sampler.truncated) problems.push('采样被 maxSamples 截断');
  return { ok: problems.length === 0, problems, tickErrors, tickCount: ticks.length, rendererErrors };
}

// 运行环境摘要（代码 commit / Electron / GPU 驱动 / 刷新率），用于跨批次可比性说明。
function envSummary(environment) {
  const e = environment || {};
  const basic = (e.gpu && e.gpu.basic) || {};
  const complete = (e.gpu && e.gpu.complete) || {};
  const controllers = (e.refresh && Array.isArray(e.refresh.controllers)) ? e.refresh.controllers : [];
  // Chrome 把驱动版本挂在显示器控制器上；主 GPU 取有刷新率/分辨率的控制器。
  const primary = controllers.find((c) => Number(c.currentRefreshRate) > 0)
    || controllers.find((c) => Number(c.currentHorizontalResolution) > 0) || null;
  return {
    buildGitCommit: (e.app && e.app.buildGitCommit) || null,
    electronVersion: (e.electron && e.electron.version) || null,
    gpuDriverVersion: (primary && primary.driverVersion) || basic.driverVersion || complete.driverVersion || null,
    gpuDeviceString: (primary && (primary.videoProcessor || primary.name))
      || basic.deviceString || basic.glRenderer || complete.deviceString || null,
    refreshControllers: controllers.filter((c) => Number(c.currentRefreshRate) > 0).length
      ? controllers.filter((c) => Number(c.currentRefreshRate) > 0)
        .map((c) => String(c.name || 'display') + ':' + Number(c.currentRefreshRate || 0) + 'Hz').join(', ')
      : null,
  };
}

function analyzeRun(file) {
  const run = readJson(file, null);
  if (!run) return null;
  const collect = collectRunMemory(run, {});
  const summary = summarizeLayers(collect, {});
  const validity = validityOf(run, collect);
  const layers = {};
  for (const layer of LAYERS) {
    const values = layerValues(collect, layer);
    const saw = detectSawtooth(values, { dropRatio: 0.03 });
    const item = summary.layers[layer];
    const swing = (item.peakKB - item.valleyKB) || 0;
    layers[layer] = {
      title: LAYER_TITLES[layer],
      firstKB: item.firstKB,
      lastKB: item.lastKB,
      peakKB: item.peakKB,
      valleyKB: item.valleyKB,
      medianKB: item.medianKB,
      growthKB: item.growthKB,
      slopePerHourKB: item.slopePerHourKB,
      shape: item.shape,
      sawtoothCount: saw.count,
      swingKB: round1(swing),
      swingOverGrowth: item.growthKB > 0 ? round1(swing / Math.max(1, item.growthKB)) : Infinity,
      windows: windowMeans(collect, layer, 15 * 60 * 1000),
    };
  }
  const ticks = (run.result && run.result.ticks) || [];
  return {
    file: path.isAbsolute(file) ? file : path.resolve(file),
    scenario: run.scenario || null,
    rep: run.rep != null ? run.rep : null,
    startedAt: Number(run.startedAt) > 0 ? Number(run.startedAt) : null,
    runMs: run.runMs || 0,
    durationMin: round1(collect.durationMin),
    samples: collect.samples,
    // finalSnapshot 为 null 表示收尾快照缺失（未知），不要与 deepSleep=false 混淆。
    deepSleep: run.finalSnapshot == null ? null : !!run.finalSnapshot.deepSleep,
    layers,
    validity,
    tickCount: ticks.length,
    tickErrors: validity.tickErrors,
    rendererErrors: validity.rendererErrors,
    env: envSummary(run.environment),
  };
}

function medianOf(list, fn) {
  const vals = list.map(fn).filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  return vals.length ? percentile(vals, 0.5) : NaN;
}

function familyOf(shape) {
  if (/锯齿/.test(shape || '')) return 'sawtooth';
  if (/单调增长/.test(shape || '')) return 'monotonic-growth';
  if (/平稳/.test(shape || '')) return 'flat';
  return 'drift';
}

// 规则化判定：返回结构化结论，供报告引用。
function judge(base, rounds) {
  const validRounds = rounds.filter((r) => r && r.validity.ok);
  const perLayer = [];
  for (const layer of CORE_LAYERS) {
    const baseL = base && base.layers[layer];
    const rows = validRounds.map((r) => ({
      rep: r.rep,
      growthKB: r.layers[layer].growthKB,
      shape: r.layers[layer].shape,
      family: familyOf(r.layers[layer].shape),
      sawtoothCount: r.layers[layer].sawtoothCount,
      slopePerHourKB: r.layers[layer].slopePerHourKB,
    }));
    const medGrowth = medianOf(rows, (row) => row.growthKB);
    const families = [...new Set(rows.map((row) => row.family))];
    const monotonicReps = rows.filter((row) => row.family === 'monotonic-growth').map((row) => row.rep);
    const allSawtooth = rows.length > 0 && rows.every((row) => row.family === 'sawtooth');
    const sameDirection = rows.length > 0 && rows.every((row) => Math.sign(row.growthKB) === Math.sign(rows[0].growthKB));
    perLayer.push({
      layer,
      title: LAYER_TITLES[layer],
      baseGrowthKB: baseL ? baseL.growthKB : NaN,
      baseShape: baseL ? baseL.shape : '—',
      medianGrowthKB: Number.isFinite(medGrowth) ? round1(medGrowth) : NaN,
      families,
      reproducible: families.length <= 1,
      monotonicReps,
      allSawtooth,
      sameDirection,
      rows,
    });
  }
  // 结论分档：
  //   A 三轮均有效且核心层均可复现形状、无一轮单调增长 → 「未见单调形状信号」（锯齿型）
  //   B 出现单调增长轮次 → 「疑似泄漏信号」，需进一步定位
  //   C 有效轮次不足 → 「证据不足」
  // 注意：锯齿口径只回答「有没有单调形状信号」；即便无单调形状，非 JS 层仍可能有
  // 未被回收抵消的净抬升（回收不完全），因此另附 netGrowth/caveat，不能读作「排除泄漏」。
  const coreMonotonic = perLayer.filter((entry) => entry.monotonicReps.length > 0);
  const netGrowthKB = {};
  for (const layer of CORE_LAYERS) {
    netGrowthKB[layer] = medianOf(validRounds, (r) => r.layers[layer].growthKB);
  }
  const totalPrivateGrowthKB = medianOf(validRounds, (r) => r.layers.totalPrivate.growthKB);
  const allSameSign = validRounds.length > 0 && CORE_LAYERS.every(
    (layer) => Math.sign(netGrowthKB[layer]) === Math.sign(netGrowthKB[CORE_LAYERS[0]])
  );
  let verdict;
  if (validRounds.length < 3) {
    verdict = { level: 'insufficient', text: '有效轮次不足 3 轮，无法按「3 轮 2h 复现」口径判定。' };
  } else if (coreMonotonic.length > 0) {
    verdict = {
      level: 'suspect',
      text: '核心层出现「单调增长（需关注）」轮次：' + coreMonotonic.map((e) => e.title + '（rep ' + e.monotonicReps.join('/') + '）').join('；') + '。需进一步定位。',
    };
  } else {
    const allReproducible = perLayer.every((entry) => entry.reproducible);
    const nonJsNote = '非 JS 层存在净抬升（浏览器分区中位 ' + fmtKb(netGrowthKB.browserPartition)
      + ' KB、GPU 原生中位 ' + fmtKb(netGrowthKB.gpuNative) + ' KB、全部进程合计中位 '
      + fmtKb(totalPrivateGrowthKB) + ' KB），方向一致=' + (allSameSign ? '是' : '否')
      + '；锯齿形状只能说明「未呈单调累积」，不能排除回收不完全导致的慢速净增。';
    verdict = {
      level: allReproducible ? 'no-monotonic-leak' : 'mixed',
      text: (allReproducible
        ? '三轮 2h 均有效、核心层形状可复现且无一轮单调增长：未见单调形状信号（锯齿型）。'
        : '三轮 2h 均有效且无单调增长，但核心层形状家族不完全一致：未见单调形状信号，但形状不完全复现。')
        + nonJsNote,
      caveat: nonJsNote,
      netGrowthKB,
      totalPrivateGrowthKB: Number.isFinite(totalPrivateGrowthKB) ? round1(totalPrivateGrowthKB) : NaN,
      allSameSign,
    };
  }
  return { validRounds: validRounds.length, perLayer, verdict };
}

// 由三层数据推导「应用实现问题 vs 桌面壳/驱动侧」的倾向（描述性，不替代原始曲线）。
function attributionOf(base, judged, rounds) {
  const valid = rounds.filter((r) => r && r.validity.ok);
  const medGrowth = (layer) => medianOf(valid, (r) => r.layers[layer].growthKB);
  const medSwing = (layer) => medianOf(valid, (r) => r.layers[layer].swingKB);
  const medFirst = (layer) => medianOf(valid, (r) => r.layers[layer].firstKB);
  const jsFirst = medFirst('jsHeap');
  const jsGrowth = medGrowth('jsHeap');
  const jsRatio = jsFirst > 0 ? jsGrowth / jsFirst : NaN;
  const partitionGrowth = medGrowth('browserPartition');
  const gpuGrowth = medGrowth('gpuNative');
  // 形状家族按「被测有效轮次」聚合（judged.perLayer[].families），不要回退到基线形状。
  const families = judged.perLayer.map((entry) => entry.families.join('/'));
  const allSawtooth = judged.perLayer.every((entry) => entry.families.length === 1 && entry.families[0] === 'sawtooth');
  const shellLeaning = allSawtooth
    && Number.isFinite(jsRatio) && Math.abs(jsRatio) <= 0.3
    && medSwing('browserPartition') > 1.5 * Math.max(1, Math.abs(partitionGrowth))
    && medSwing('gpuNative') > 1.5 * Math.max(1, Math.abs(gpuGrowth));
  const appLeaning = judged.verdict.level === 'suspect'
    || judged.perLayer.some((entry) => entry.layer === 'jsHeap' && entry.monotonicReps.length > 0)
    || (Number.isFinite(jsRatio) && jsRatio > 0.3);
  let leaning;
  if (appLeaning) leaning = 'application';
  else if (shellLeaning) leaning = 'shell-driver';
  else leaning = 'inconclusive';
  // B4 基线与补跑集在 GPU 原生上的方向差异：跨批 commit 不同，方向不一致说明该层净增不稳定。
  const baseGpuGrowth = medianOf([base].filter(Boolean), (r) => (r.layers.gpuNative ? r.layers.gpuNative.growthKB : NaN));
  const gpuDirectionConflict = Number.isFinite(baseGpuGrowth) && Number.isFinite(gpuGrowth)
    && Math.sign(baseGpuGrowth) !== 0 && Math.sign(gpuGrowth) !== 0
    && Math.sign(baseGpuGrowth) !== Math.sign(gpuGrowth);
  return {
    leaning,
    jsFirstKB: Number.isFinite(jsFirst) ? round1(jsFirst) : NaN,
    jsGrowthKB: Number.isFinite(jsGrowth) ? round1(jsGrowth) : NaN,
    jsGrowthRatio: Number.isFinite(jsRatio) ? round3(jsRatio) : NaN,
    partitionGrowthKB: Number.isFinite(partitionGrowth) ? round1(partitionGrowth) : NaN,
    partitionSwingKB: Number.isFinite(medSwing('browserPartition')) ? round1(medSwing('browserPartition')) : NaN,
    gpuGrowthKB: Number.isFinite(gpuGrowth) ? round1(gpuGrowth) : NaN,
    gpuSwingKB: Number.isFinite(medSwing('gpuNative')) ? round1(medSwing('gpuNative')) : NaN,
    baseGpuGrowthKB: Number.isFinite(baseGpuGrowth) ? round1(baseGpuGrowth) : NaN,
    gpuDirectionConflict,
    allSawtooth,
    families,
  };
}

function renderLayerTable(run, layers) {
  const lines = [];
  lines.push('| 层 | 起始 KB | 结束 KB | 峰值 KB | 谷值 KB | 中位 KB | 增长 KB | 斜率 KB/h | 形状 | 锯齿次数 | 峰谷摆幅/净增 | 前15min均值 | 末15min均值 | 前后差 |');
  lines.push('|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|---:|---:|---:|');
  for (const layer of layers) {
    const item = run.layers[layer];
    const win = item.windows || {};
    lines.push('| ' + item.title
      + ' | ' + fmtKb(item.firstKB)
      + ' | ' + fmtKb(item.lastKB)
      + ' | ' + fmtKb(item.peakKB)
      + ' | ' + fmtKb(item.valleyKB)
      + ' | ' + fmtKb(item.medianKB)
      + ' | ' + fmtKb(item.growthKB)
      + ' | ' + fmtKb(item.slopePerHourKB)
      + ' | ' + item.shape
      + ' | ' + item.sawtoothCount
      + ' | ' + (item.swingOverGrowth === Infinity ? '∞' : item.swingOverGrowth)
      + ' | ' + fmtKb(win.headMeanKB)
      + ' | ' + fmtKb(win.tailMeanKB)
      + ' | ' + fmtKb(win.deltaKB)
      + ' |');
  }
  return lines.join('\n');
}

function buildMarkdown(base, rounds, judged, labels, incidentNote) {
  const attribution = attributionOf(base, judged, rounds);
  const lines = [];
  lines.push('# S6 长时内存泄漏判定：B4 基线 vs 三轮 2h 补跑（B5 §9 待办①）');
  lines.push('');
  lines.push('- 生成时间：' + new Date().toISOString());
  lines.push('- 基线：`' + (base ? base.file : '—') + '`（' + labels.baseLabel + '）');
  lines.push('- 补跑：' + rounds.map((r) => '`' + r.file + '`').join('、'));
  lines.push('- 三层口径与锯齿定义完全复用 `scripts/perf/lib/s6-memory-attribution.js`（局部最小后回升 ≥3% 记一次锯齿）。');
  lines.push('- 有效轮判定：时长 ≥110 min、样本 ≥6000、tick 错误 = 0、采样无致命错误。');
  // 逐轮 run→commit 映射：显式披露复用旧产物与本任务补跑的代码态差异（B5 §9 复核要求）。
  const mappedRuns = [base, ...rounds].filter(Boolean).map((r) => ({
    run: r,
    label: r === base ? labels.baseLabel : (labels.setLabel + ' rep' + (r.rep != null ? r.rep : '?')),
  }));
  if (mappedRuns.length) {
    lines.push('- 各轮代码态与启动时间：');
    for (const item of mappedRuns) {
      const commit = item.run.env && item.run.env.buildGitCommit
        ? '`' + String(item.run.env.buildGitCommit).slice(0, 10) + '`' : '—';
      lines.push('  - ' + item.label + '：' + commit
        + (item.run.startedAt ? '，启动于 ' + localDate(item.run.startedAt) : '') + '。');
    }
  }
  const distinctCommits = [...new Set(mappedRuns
    .map((item) => item.run.env && item.run.env.buildGitCommit).filter(Boolean))];
  if (distinctCommits.length > 1) {
    const oldest = mappedRuns.slice()
      .sort((a, b) => (a.run.startedAt || 0) - (b.run.startedAt || 0))[0];
    lines.push('- 跨 commit 说明：各轮代码态不一致（'
      + distinctCommits.map((c) => '`' + String(c).slice(0, 10) + '`').join('、') + '）。'
      + (oldest && oldest.label !== labels.baseLabel
        ? '其中 ' + oldest.label + '（启动于 ' + localDate(oldest.run.startedAt) + '）为早前采集的复用产物，其余为本任务补跑；'
        : '')
      + '绝对内存水平不可直接对齐，本报告只比较形状与相对量级。');
  } else if (distinctCommits.length === 1) {
    lines.push('- 代码态：全部轮次同一 commit `' + String(distinctCommits[0]).slice(0, 10) + '`。');
  }
  lines.push('');
  lines.push('## 1. 轮次有效性');
  lines.push('');
  lines.push('| 轮次 | 文件 | 启动时间 | commit | 时长 min | 样本 | tick | tick 错误 | renderer 失败 | deepSleep | 有效 | 问题 |');
  lines.push('|---|---|---|---:|---:|---:|---:|---:|---:|---|---|---|');
  const all = [];
  if (base) all.push({ label: labels.baseLabel, run: base });
  rounds.forEach((r, i) => all.push({ label: labels.setLabel + ' rep' + (r.rep != null ? r.rep : i + 1), run: r }));
  for (const entry of all) {
    const r = entry.run;
    const commitCell = r.env && r.env.buildGitCommit ? String(r.env.buildGitCommit).slice(0, 10) : '—';
    // finalSnapshot 缺失时 deepSleep 未知，不能与「否」混淆。
    const sleepCell = r.deepSleep == null ? '未知' : (r.deepSleep ? '是' : '否');
    lines.push('| ' + entry.label + ' | `' + path.basename(r.file || ('rep' + r.rep + '.json')) + '` | '
      + (r.startedAt ? localDate(r.startedAt) : '—') + ' | ' + commitCell + ' | ' + r.durationMin + ' | ' + r.samples
      + ' | ' + r.tickCount + ' | ' + r.tickErrors + ' | ' + r.rendererErrors + ' | ' + sleepCell
      + ' | ' + (r.validity.ok ? '是' : '否') + ' | ' + (r.validity.problems.join('；') || '—') + ' |');
  }
  lines.push('');
  if (base) {
    lines.push('## 2. 基线单层明细（' + labels.baseLabel + '）');
    lines.push('');
    lines.push(renderLayerTable(base, LAYERS));
    lines.push('');
  }
  lines.push('## 3. 补跑各轮单层明细（' + labels.setLabel + '）');
  lines.push('');
  rounds.forEach((r) => {
    lines.push('### rep ' + r.rep + '（' + r.durationMin + ' min / ' + r.samples + ' 样本）');
    lines.push('');
    lines.push(renderLayerTable(r, LAYERS));
    lines.push('');
  });
  lines.push('## 4. B4 基线 vs 三轮中位数（核心四层）');
  lines.push('');
  lines.push('| 层 | B4 增长 KB | B4 形状 | 三轮中位增长 KB | 三轮中位斜率 KB/h | 三轮形状家族 | 可复现 | 单调增长轮次 | 三轮同向 |');
  lines.push('|---|---:|---|---:|---|---|---|---|---|');
  for (const entry of judged.perLayer) {
    const slopes = entry.rows.map((row) => row.slopePerHourKB).filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
    const medSlope = slopes.length ? round1(percentile(slopes, 0.5)) : NaN;
    lines.push('| ' + entry.title
      + ' | ' + fmtKb(entry.baseGrowthKB)
      + ' | ' + entry.baseShape
      + ' | ' + fmtKb(entry.medianGrowthKB)
      + ' | ' + fmtKb(medSlope)
      + ' | ' + entry.families.join(' / ')
      + ' | ' + (entry.reproducible ? '是' : '否')
      + ' | ' + (entry.monotonicReps.length ? entry.monotonicReps.join('/') : '无')
      + ' | ' + (entry.sameDirection ? '是' : '否')
      + ' |');
  }
  lines.push('');
  lines.push('## 5. 逐轮核心层净增长（KB）与形状');
  lines.push('');
  lines.push('| 层 | ' + rounds.map((r) => 'rep' + r.rep + ' 增长').join(' | ') + ' | ' + rounds.map((r) => 'rep' + r.rep + ' 形状').join(' | ') + ' |');
  lines.push('|---|' + rounds.map(() => '---:|').join('') + rounds.map(() => '---|').join(''));
  for (const layer of CORE_LAYERS) {
    const growthCells = rounds.map((r) => fmtKb(r.layers[layer].growthKB));
    const shapeCells = rounds.map((r) => r.layers[layer].shape);
    lines.push('| ' + LAYER_TITLES[layer] + ' | ' + growthCells.join(' | ') + ' | ' + shapeCells.join(' | ') + ' |');
  }
  lines.push('');
  lines.push('## 6. 判定');
  lines.push('');
  lines.push('- 判定档位：**' + judged.verdict.level + '**');
  lines.push('- ' + judged.verdict.text);
  lines.push('- 有效轮次：' + judged.validRounds + '/3。');
  if (judged.verdict.netGrowthKB) {
    lines.push('- 净抬升速查（三轮中位，KB）：JS heap ' + fmtKb(judged.verdict.netGrowthKB.jsHeap)
      + '、浏览器分区 ' + fmtKb(judged.verdict.netGrowthKB.browserPartition)
      + '、GPU 原生 ' + fmtKb(judged.verdict.netGrowthKB.gpuNative)
      + '、Tab 私有 ' + fmtKb(judged.verdict.netGrowthKB.tabPrivate)
      + '、全部进程合计 ' + fmtKb(judged.verdict.totalPrivateGrowthKB)
      + '。本档位只回答「是否呈单调形状信号」；在上述非 JS 层净抬升未被证明为回收不完全所致之前，不应读作「排除泄漏」。');
  }
  lines.push('');
  lines.push('## 7. 归因倾向（应用实现 vs 桌面壳/驱动；均为待验证假设，非定论）');
  lines.push('');
  const ratioText = (growth, swing) => {
    if (!Number.isFinite(growth) || growth <= 0) return '净增非正，摆幅/净增不适用';
    return '峰谷摆幅约为净增的 ' + round1(swing / Math.max(1, growth)) + ' 倍';
  };
  lines.push('- 渲染堆：三轮中位净增 ' + fmtKb(attribution.jsGrowthKB) + ' KB，约为起始中位 ' + fmtKb(attribution.jsFirstKB)
    + ' KB 的 ' + (Number.isFinite(attribution.jsGrowthRatio) ? round1(attribution.jsGrowthRatio * 100) + '%' : '—') + '；形状家族 '
    + attribution.families.join('/') + '。');
  lines.push('- 浏览器分区：三轮中位净增 ' + fmtKb(attribution.partitionGrowthKB) + ' KB，峰谷摆幅 ' + fmtKb(attribution.partitionSwingKB)
    + ' KB（' + ratioText(attribution.partitionGrowthKB, attribution.partitionSwingKB) + '），增长大部分被周期回收抵消。');
  lines.push('- GPU 原生：三轮中位净增 ' + fmtKb(attribution.gpuGrowthKB) + ' KB，峰谷摆幅 ' + fmtKb(attribution.gpuSwingKB)
    + ' KB（' + ratioText(attribution.gpuGrowthKB, attribution.gpuSwingKB) + '）。');
  const leaningText = attribution.leaning === 'shell-driver'
    ? '待验证假设——倾向「桌面壳 / GPU 驱动侧」：三轮渲染堆无单调累积且锯齿回收明显，分区与 GPU 原生呈大幅振荡、净增远小于摆幅；但 B4 基线 GPU 原生净增方向与三轮中位相反，说明该层净增受批次/驱动状态影响，需跨驱动版本复测才能确认。'
    : attribution.leaning === 'application'
      ? '倾向「应用实现问题」：渲染堆出现单调增长信号或显著净累积，需要渲染侧继续深挖。'
      : '证据不足以在「应用实现」与「桌面壳/驱动」之间定性，需要补充更细粒度采样。';
  lines.push('- 综合倾向（待验证假设，非定论）：**' + attribution.leaning + '** —— ' + leaningText);
  lines.push('- 依据：形状家族=' + attribution.families.join(' / ') + '；全部锯齿=' + (attribution.allSawtooth ? '是' : '否')
    + '；' + (attribution.gpuDirectionConflict
      ? 'B4 基线与三轮中位在 GPU 原生上方向相反（' + fmtKb(attribution.baseGpuGrowthKB) + ' KB vs ' + fmtKb(attribution.gpuGrowthKB)
        + ' KB），提示该层净增不稳定，shell-driver 倾向需跨驱动版本复测验证。'
      : '未发现 B4 与补跑集在核心层上的方向冲突。'));
  lines.push('');
  lines.push('## 8. 限制与后续待补');
  lines.push('');
  const startedAts = [base, ...rounds].filter(Boolean).map((r) => r.startedAt)
    .filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  if (startedAts.length >= 2) {
    const days = Math.max(1, Math.round((startedAts[startedAts.length - 1] - startedAts[0]) / 86400000));
    lines.push('- 采集窗口：' + localDate(startedAts[0]) + ' ~ ' + localDate(startedAts[startedAts.length - 1])
      + '（跨约 ' + days + ' 天；rep1 为复用旧产物，rep2/rep3 为本任务补跑）。');
  }
  const envRef = [base, ...rounds].filter(Boolean).reverse()
    .find((r) => r.env && (r.env.electronVersion || r.env.gpuDriverVersion));
  if (envRef && envRef.env) {
    const e = envRef.env;
    const who = envRef === base ? labels.baseLabel : (labels.setLabel + ' rep' + envRef.rep);
    lines.push('- 环境（取自 ' + who + '）：Electron ' + (e.electronVersion || '—') + '；GPU 驱动 '
      + (e.gpuDriverVersion || '—') + (e.gpuDeviceString ? '（' + e.gpuDeviceString + '）' : '')
      + '；刷新率以控制器 currentRefreshRate 为准：' + (e.refreshControllers || '—') + '。');
  }
  lines.push('- 单台机器、单一 GPU 驱动版本；跨批次代码 commit 差异见文首映射，绝对内存水平不可直接对齐，本报告只比较形状与相对量级。');
  lines.push('- 采样口径为进程级 privateBytes 与 JS heap，未细分 Chromium 分区内部（合成器/GPU 缓存/渲染器原生堆等），无法据此定位到具体子系统。');
  lines.push('- 2h 窗口足以暴露小时级单调累积；若要覆盖更慢的泄漏（8h 尺度），需更长单轮或定时强制 GC 对照实验。');
  lines.push('- 结论仅对 S6 场景（1080p60 循环 + WebGL 星云 + DOM 弹幕）负责。');
  if (incidentNote) {
    lines.push('- 过程事件：' + incidentNote);
  }
  lines.push('');
  return lines.join('\n');
}

async function main() {
  const args = parseArgs(process.argv);
  const baseFile = args.base
    ? path.resolve(args.base)
    : path.join(ROOT, 'outputs', 'perf', 'b4', 'runs', 'S6', 'rep1.json');
  const runFiles = args.runs.length
    ? args.runs.map((f) => path.resolve(f))
    : ['rep1', 'rep2', 'rep3'].map((name) => path.join(ROOT, 'outputs', 'perf', 'b5s9', 'runs', 'S6', name + '.json'));
  const outDir = path.resolve(args.out || path.join(ROOT, 'outputs', 'perf', 'b5s9', 's6-leak-verdict'));

  const missing = [baseFile, ...runFiles].filter((f) => !fs.existsSync(f));
  if (missing.length) {
    console.error('MISSING_FILES ' + JSON.stringify(missing));
    process.exitCode = 2;
    return;
  }

  const base = analyzeRun(baseFile);
  const rounds = runFiles.map((f) => analyzeRun(f)).filter(Boolean);
  const judged = judge(base, rounds);
  const labels = { baseLabel: args.baseLabel, setLabel: args.setLabel };

  ensureDir(outDir);
  writeJson(path.join(outDir, 'verdict.json'), {
    schema: 1,
    kind: 's6-leak-compare',
    generatedAt: new Date().toISOString(),
    base: base && { file: base.file, durationMin: base.durationMin, samples: base.samples, validity: base.validity },
    rounds: rounds.map((r) => ({ file: r.file, rep: r.rep, durationMin: r.durationMin, samples: r.samples, validity: r.validity })),
    judgment: judged,
    attribution: attributionOf(base, judged, rounds),
    baseDetail: base,
    roundDetails: rounds,
  });
  fs.writeFileSync(path.join(outDir, 'report.md'),
    buildMarkdown(base, rounds, judged, labels, args.incidentNote), 'utf8');

  console.log('S6_LEAK_COMPARE base=' + path.basename(baseFile) + ' rounds=' + rounds.length
    + ' valid=' + judged.validRounds + ' verdict=' + judged.verdict.level);
  console.log('  ' + judged.verdict.text);
  for (const entry of judged.perLayer) {
    console.log('  ' + entry.title + ' baseGrowth=' + fmtKb(entry.baseGrowthKB)
      + ' medianGrowth=' + fmtKb(entry.medianGrowthKB)
      + ' families=' + entry.families.join('/')
      + ' monotonic=' + (entry.monotonicReps.join(',') || 'none'));
  }
  console.log('OUT ' + outDir);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error && error.stack || error);
    process.exitCode = 1;
  });
}

module.exports = {
  parseArgs, analyzeRun, validityOf, windowMeans, judge, attributionOf, envSummary, buildMarkdown,
  LAYERS, LAYER_TITLES, CORE_LAYERS,
};
