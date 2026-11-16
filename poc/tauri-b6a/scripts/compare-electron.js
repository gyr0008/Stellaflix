#!/usr/bin/env node
'use strict';

// Batch 6A 对比：PoC（rust-host / sidecar）vs Electron B5 基线。
//
// 关键口径：B6A 要求「全进程总内存」，而 B5 报告只披露了 renderer/gpu。
// 这里回到 B5 原始采样（winProc 含全部 electron.exe 进程），按阶段聚合出
// 「根 + 全部子孙进程」的合计，避免拿 PoC 的全进程去比 Electron 的单个 renderer。
//
// 阶段对齐：
//   S0 → Electron 的 idle + idle-tail（稳态空闲）
//   S1 → Electron 的 play-flac（PoC S1 只播固定 FLAC，不对齐 play-mp3）
//
// CPU 口径：两侧都用 winProc 的 user/kernel 时间增量 / 时间差 / 逻辑核数。
// PoC 侧是 3s 稳态窗口；Electron 侧限定在同一阶段内相邻两次 winProc 采样。

const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const B5 = path.join(ROOT, 'outputs', 'perf', 'b5', 'runs');
const B6 = path.join(ROOT, 'outputs', 'perf', 'b6a', 'runs');
const OUT = path.join(ROOT, 'outputs', 'perf', 'b6a', 'compare');

const PHASES = { S0: ['idle', 'idle-tail'], S1: ['play-flac'] };
const CPU_COUNT = os.cpus().length;

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_e) { return fallback; }
}

function median(values) {
  const arr = values.slice().sort((a, b) => a - b);
  if (!arr.length) return null;
  const mid = Math.floor(arr.length / 2);
  return arr.length % 2 ? arr[mid] : (arr[mid - 1] + arr[mid]) / 2;
}

function mean(values) {
  if (!values.length) return null;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

// ── Electron 侧：从 B5 原始采样聚合全进程 ──────────────────────────────

function electronStats(scenario) {
  const phases = PHASES[scenario];
  const wsSeries = [];
  const privSeries = [];
  const cpuSeries = [];
  const perRep = [];
  for (let rep = 1; rep <= 3; rep += 1) {
    const file = path.join(B5, scenario, `rep${rep}.json`);
    const data = readJson(file, null);
    if (!data) continue;
    const pts = (data.samples || []).filter(
      (s) => s.winProc && Array.isArray(s.winProc.processes) && phases.indexOf(s.phase) >= 0
    );
    if (!pts.length) continue;
    const ws = pts.map((p) => p.winProc.processes.reduce((a, x) => a + Number(x.workingSetBytes || 0), 0));
    const priv = pts.map((p) => p.winProc.processes.reduce((a, x) => a + Number(x.privateBytes || 0), 0));
    wsSeries.push(...ws);
    privSeries.push(...priv);
    // CPU：阶段内相邻两次采样的 busy 增量 / 实际时间差 / 逻辑核数
    for (let i = 1; i < pts.length; i += 1) {
      const prev = pts[i - 1];
      const cur = pts[i];
      const dMs = Number(cur.t) - Number(prev.t);
      if (!(dMs > 0)) continue;
      const prevBusy = prev.winProc.processes.reduce((a, x) => a + Number(x.userModeMs || 0) + Number(x.kernelModeMs || 0), 0) / 1000;
      const curBusy = cur.winProc.processes.reduce((a, x) => a + Number(x.userModeMs || 0) + Number(x.kernelModeMs || 0), 0) / 1000;
      const dBusy = curBusy - prevBusy;
      if (dBusy < 0) continue;
      cpuSeries.push((dBusy / (dMs / 1000) / CPU_COUNT) * 100);
    }
    perRep.push({ rep, processCount: pts[pts.length - 1].winProc.processes.length, wsMedianMB: Math.round(median(ws) / 1048576) });
  }
  return {
    source: 'outputs/perf/b5/runs/' + scenario,
    phases,
    processCount: perRep.length ? perRep[perRep.length - 1].processCount : null,
    workingSetMB: { median: Math.round(median(wsSeries) / 1048576), min: Math.round(Math.min(...wsSeries) / 1048576), max: Math.round(Math.max(...wsSeries) / 1048576), samples: wsSeries.length },
    privateMB: { median: Math.round(median(privSeries) / 1048576), samples: privSeries.length },
    cpuPercent: { median: Number((median(cpuSeries) || 0).toFixed(3)), samples: cpuSeries.length },
    perRep,
  };
}

// ── PoC 侧：从 measure.js 的 summary.json 聚合 ──────────────────────────

function pocStats(variant, scenario) {
  const file = path.join(B6, scenario, variant, 'summary.json');
  const data = readJson(file, null);
  if (!data) return null;
  const reps = (data.reps || []).filter((r) => r.ok && r.process);
  if (!reps.length) return null;
  const ws = reps.map((r) => r.process.totalWorkingSetBytes);
  const priv = reps.map((r) => r.process.totalPrivateBytes);
  const cpu = reps.map((r) => Number(r.process.cpuPercent));
  const fps = reps.map((r) => (r.page && r.page.renderPerf ? Number(r.page.renderPerf.fps) : null)).filter((v) => v != null);
  const frameAvg = reps.map((r) => (r.page && r.page.perf && r.page.perf['frame.total'] ? Number(r.page.perf['frame.total'].avgMs) : null)).filter((v) => v != null);
  const procNames = Array.from(new Set(reps.flatMap((r) => r.process.processes.map((p) => p.name))));
  return {
    variant,
    scenario,
    reps: reps.length,
    processCount: reps[0].process.treePidCount,
    processNames: procNames,
    workingSetMB: { median: Math.round(median(ws) / 1048576), min: Math.round(Math.min(...ws) / 1048576), max: Math.round(Math.max(...ws) / 1048576) },
    privateMB: { median: Math.round(median(priv) / 1048576) },
    cpuPercent: { median: Number((median(cpu) || 0).toFixed(3)) },
    fps: { median: median(fps) },
    frameTotalAvgMs: { median: Number((median(frameAvg) || 0).toFixed(3)) },
  };
}

function ratio(poc, electron) {
  if (!poc || !electron || !electron.median) return null;
  return Number((poc.median / electron.median).toFixed(3));
}

function main() {
  const out = { cpuCount: CPU_COUNT, generatedAt: new Date().toISOString(), scenarios: {} };
  for (const scenario of ['S0', 'S1']) {
    const electron = electronStats(scenario);
    const pocs = ['rust-host', 'sidecar'].map((v) => pocStats(v, scenario)).filter(Boolean);
    out.scenarios[scenario] = {
      electron,
      poc: pocs,
      deltas: pocs.map((p) => ({
        variant: p.variant,
        workingSetRatioVsElectron: ratio(p.workingSetMB, electron.workingSetMB),
        cpuPercentDeltaVsElectron: Number((p.cpuPercent.median - (electron.cpuPercent.median || 0)).toFixed(3)),
      })),
    };
  }
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'comparison.json'), JSON.stringify(out, null, 2));

  for (const scenario of ['S0', 'S1']) {
    const s = out.scenarios[scenario];
    console.log('== ' + scenario + ' ==');
    console.log('  Electron 全进程 WS 中位 ' + s.electron.workingSetMB.median + ' MB（' + s.electron.processCount + ' 进程，阶段 ' + s.electron.phases.join(',') + '）');
    for (const p of s.poc) {
      console.log('  ' + p.variant.padEnd(10) + ' WS 中位 ' + String(p.workingSetMB.median).padStart(4) + ' MB（' + p.processCount + ' 进程）CPU ' + p.cpuPercent.median + '% fps ' + p.fps.median + ' frame.avg ' + p.frameTotalAvgMs.median + 'ms  比值 ' + (p.workingSetMB.median / s.electron.workingSetMB.median).toFixed(3));
    }
  }
  console.log('[b6a] 写出 ' + path.join(OUT, 'comparison.json'));
}

main();
