'use strict';

// S6 长时内存三层归因报告工具 —— B5 §9 待办 1。
// 只读 runs/*.json，不重跑应用、不改产品行为。
//
// 用法:
//   node scripts/perf/s6-memory-attribution-report.js --dir outputs/perf/b5s9/runs [--out outputs/perf/b5s9/s6-memory-attribution]
//   node scripts/perf/s6-memory-attribution-report.js --runs a.json b.json
//
// 三层口径:
//   ① 渲染堆 JS heap = 主渲染进程 performance.memory.usedJSHeapSize；
//   ② 浏览器分区 = Tab 进程 privateBytes − ①；
//   ③ GPU 原生 = GPU 进程 privateBytes。
// 形状只用于判断（平稳/锯齿/单调增长），斜率不单独证明泄漏。

const fs = require('fs');
const path = require('path');
const { ROOT, ensureDir, writeJson, readJson } = require('./lib/util');
const {
  LAYERS, collectRunMemory, summarizeLayers, buildReport,
} = require('./lib/s6-memory-attribution');

function parseArgs(argv) {
  const args = { dir: null, runs: [], out: null };
  const list = argv.slice(2);
  for (let i = 0; i < list.length; i += 1) {
    const token = String(list[i] || '');
    if (token === '--dir') { args.dir = list[i + 1]; i += 1; }
    else if (token === '--out') { args.out = list[i + 1]; i += 1; }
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

const LAYER_TITLES = {
  jsHeap: '渲染堆（JS heap）',
  browserPartition: '浏览器分区（Tab privateBytes − JS heap）',
  gpuNative: 'GPU 原生（GPU privateBytes）',
  tabPrivate: 'Tab 进程私有内存（未拆分）',
  browserProcess: 'Browser 主进程私有内存',
  utilityProcess: 'Utility 进程私有内存',
  totalPrivate: '全部进程私有内存合计',
};

function localDate(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || !(n > 0)) return '—';
  const d = new Date(n);
  const pad = (v) => String(v).padStart(2, '0');
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
    + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}

// 运行环境摘要：Chrome 把驱动版本挂在显示器控制器上，主 GPU 取有刷新率/分辨率的控制器。
function summarizeEnvironment(run) {
  const e = (run && run.environment) || {};
  const controllers = (e.refresh && Array.isArray(e.refresh.controllers)) ? e.refresh.controllers : [];
  const primary = controllers.find((c) => Number(c.currentRefreshRate) > 0)
    || controllers.find((c) => Number(c.currentHorizontalResolution) > 0) || null;
  return {
    commit: (e.app && e.app.buildGitCommit) || null,
    startedAt: Number(run && run.startedAt) > 0 ? Number(run.startedAt) : null,
    electronVersion: (e.electron && e.electron.version) || null,
    gpuDriverVersion: (primary && primary.driverVersion) || null,
    gpuDeviceString: (primary && (primary.videoProcessor || primary.name)) || null,
    refreshControllers: controllers.filter((c) => Number(c.currentRefreshRate) > 0)
      .map((c) => String(c.name || 'display') + ':' + Number(c.currentRefreshRate || 0) + 'Hz').join(', ') || null,
  };
}

function formatMarkdown(report, envByRep) {
  const lines = [];
  lines.push('# S6 长时内存三层归因报告（B5 §9 待办 1）');
  lines.push('');
  lines.push('- 生成时间：' + new Date(report.generatedAt).toISOString());
  lines.push('- 三层口径：渲染堆 = 主渲染进程 JS heap；浏览器分区 = Tab privateBytes − JS heap；GPU 原生 = GPU 进程 privateBytes。');
  lines.push('- 形状判断（平稳/锯齿/单调增长）只用于描述，斜率不单独证明泄漏。');
  if (Array.isArray(envByRep) && envByRep.length) {
    lines.push('- 代码态与环境（按轮）：');
    for (const item of envByRep) {
      const env = item.env || {};
      const parts = [];
      if (env.commit) parts.push('commit `' + String(env.commit).slice(0, 10) + '`');
      if (env.startedAt) parts.push('启动 ' + localDate(env.startedAt));
      if (env.electronVersion) parts.push('Electron ' + env.electronVersion);
      if (env.gpuDriverVersion) {
        parts.push('驱动 ' + env.gpuDriverVersion + (env.gpuDeviceString ? '（' + env.gpuDeviceString + '）' : ''));
      }
      if (env.refreshControllers) parts.push('刷新率 ' + env.refreshControllers);
      lines.push('  - rep ' + item.rep + '：' + (parts.join('；') || '—'));
    }
    const commits = [...new Set(envByRep.map((item) => item.env && item.env.commit).filter(Boolean))];
    if (commits.length > 1) {
      lines.push('- 跨 commit 提示：各轮代码态不一致（'
        + commits.map((c) => '`' + String(c).slice(0, 10) + '`').join('、')
        + '），绝对内存水平不可直接对齐，比较以形状与相对量级为准。');
    }
  }
  lines.push('- 限制：只做进程级 privateBytes / JS heap 三层拆分，未细分 Chromium 分区内部；结论仅对 S6 场景（1080p60 循环 + WebGL 星云 + DOM 弹幕）负责。');
  lines.push('');
  for (const scenario of report.scenarios) {
    lines.push('## ' + scenario.scenario);
    lines.push('');
    lines.push('- 轮次：' + scenario.reps + '；时长 ' + scenario.durationMin + '–' + scenario.maxDurationMin + ' min。');
    lines.push('- 中位增长：合计 ' + scenario.medianTotalGrowthKB + ' KB；'
      + 'JS heap ' + scenario.medianJsHeapGrowthKB + ' KB；'
      + '浏览器分区 ' + scenario.medianBrowserPartitionGrowthKB + ' KB；'
      + 'GPU ' + scenario.medianGpuGrowthKB + ' KB。');
    lines.push('');
    for (const run of scenario.runs) {
      lines.push('### rep ' + run.rep + '（' + run.durationMin + ' min / ' + run.samples + ' 样本）');
      lines.push('');
      lines.push('| 层 | 起始 KB | 结束 KB | 峰值 KB | 谷值 KB | 中位 KB | 增长 KB | 斜率 KB/h | 形状 |');
      lines.push('|---|---:|---:|---:|---:|---:|---:|---:|---|');
      for (const layer of LAYERS) {
        const item = run.layers[layer];
        lines.push('| ' + (LAYER_TITLES[layer] || layer)
          + ' | ' + item.firstKB
          + ' | ' + item.lastKB
          + ' | ' + item.peakKB
          + ' | ' + item.valleyKB
          + ' | ' + item.medianKB
          + ' | ' + item.growthKB
          + ' | ' + item.slopePerHourKB
          + ' | ' + item.shape
          + ' |');
      }
      lines.push('');
      if (run.peakShares && run.peakRecord) {
        lines.push('峰值时刻（渲染时间 ' + Math.round(run.peakRecord.rendererNow || 0) + ' ms，相位 ' + (run.peakRecord.phase || '—') + '）占比：'
          + 'JS heap ' + (run.peakShares.jsHeapRatio * 100).toFixed(1) + '%，'
          + '浏览器分区 ' + (run.peakShares.browserPartitionRatio * 100).toFixed(1) + '%，'
          + 'GPU ' + (run.peakShares.gpuNativeRatio * 100).toFixed(1) + '%，'
          + 'Browser ' + (run.peakShares.browserProcessRatio * 100).toFixed(1) + '%，'
          + 'Utility ' + (run.peakShares.utilityProcessRatio * 100).toFixed(1) + '%。');
        lines.push('');
      }
    }
  }
  lines.push('## 分时趋势（每桶均值，MB）');
  lines.push('');
  for (const scenario of report.scenarios) {
    for (const trend of scenario.trends || []) {
      lines.push('### ' + scenario.scenario + ' rep ' + trend.rep + '（桶宽 ' + Math.round(trend.bucketMs / 60000) + ' min）');
      lines.push('');
      lines.push('| 桶起始 min | n | JS heap | 浏览器分区 | GPU 原生 | 合计 |');
      lines.push('|---:|---:|---:|---:|---:|---:|');
      const len = Math.max(trend.jsHeap.length, trend.browserPartition.length, trend.gpuNative.length, trend.totalPrivate.length);
      for (let i = 0; i < len; i += 1) {
        const a = trend.jsHeap[i] || {};
        const b = trend.browserPartition[i] || {};
        const c = trend.gpuNative[i] || {};
        const d = trend.totalPrivate[i] || {};
        lines.push('| ' + Math.round((a.fromMs || 0) / 60000)
          + ' | ' + (a.n || 0)
          + ' | ' + ((a.meanKB || 0) / 1024).toFixed(0)
          + ' | ' + ((b.meanKB || 0) / 1024).toFixed(0)
          + ' | ' + ((c.meanKB || 0) / 1024).toFixed(0)
          + ' | ' + ((d.meanKB || 0) / 1024).toFixed(0)
          + ' |');
      }
      lines.push('');
    }
  }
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
  const report = buildReport(entries, {});
  const envByRep = entries.map((entry) => ({ rep: entry.rep, file: entry.file, env: summarizeEnvironment(entry.run) }));
  const outDir = path.resolve(args.out || path.join(ROOT, 'outputs', 'perf', 'b5s9', 's6-memory-attribution'));
  ensureDir(outDir);
  writeJson(path.join(outDir, 'report.json'), report);
  fs.writeFileSync(path.join(outDir, 'report.md'), formatMarkdown(report, envByRep), 'utf8');
  console.log('S6_MEMORY files=' + files.length + ' scenarios=' + report.scenarios.length + ' -> ' + outDir);
  for (const scenario of report.scenarios) {
    console.log('  ' + scenario.scenario + ' reps=' + scenario.reps
      + ' durationMin=' + scenario.durationMin + ' medianTotalGrowthKB=' + scenario.medianTotalGrowthKB
      + ' jsHeap=' + scenario.medianJsHeapGrowthKB
      + ' browserPartition=' + scenario.medianBrowserPartitionGrowthKB
      + ' gpu=' + scenario.medianGpuGrowthKB);
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error && error.stack || error);
    process.exitCode = 1;
  });
}

module.exports = { parseArgs, collectRunFiles, formatMarkdown, main };
