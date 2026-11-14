'use strict';

// 执行器：按场景/轮次跑 QA 离屏实例，导出原始数据与摘要。
// 有界：每轮采样数上限、每轮结束后写盘并退出实例；不保留常驻窗口。

const fs = require('fs');
const path = require('path');
const { launch, windowsSnapshot } = require('./launch');
const { BoundedSampler } = require('./sampler');
const { createCtx, createCdp } = require('./driver');
const { captureEnvironment } = require('./env');
const { FIXED, getScenario } = require('./scenarios');
const {
  OUT_ROOT, RUNS_DIR, INDEX_FILE, QA_DIR, ensureDir, writeJson, readJson, sleep, nowMs, truncate,
} = require('./util');

const DEFAULT_PORT_BASE = 34111;

function parseArgs(argv) {
  const args = { scenarios: [], reps: {}, all: false, list: false, port: 0, intervalMs: 1000, maxSamples: 9000, winProcEvery: 10, fullEvery: 30, dryRun: false, env: false };
  const list = argv.slice(2);
  for (let i = 0; i < list.length; i += 1) {
    const token = String(list[i] || '');
    const next = String(list[i + 1] || '');
    if (token === '--list') args.list = true;
    else if (token === '--all') args.all = true;
    else if (token === '--dry-run') args.dryRun = true;
    else if (token === '--env') args.env = true;
    else if (token === '--scenario' || token === '-s') { args.scenarios.push(next.toUpperCase()); i += 1; }
    else if (token === '--rep' || token === '-r') { args.reps.__last = next; i += 1; }
    else if (token.startsWith('--scenario=')) args.scenarios.push(token.split('=')[1].toUpperCase());
    else if (token.startsWith('--rep=')) args.reps.__last = token.split('=')[1];
    else if (token === '--port') { args.port = Number(next) || 0; i += 1; }
    else if (token === '--interval-ms') { args.intervalMs = Number(next) || 1000; i += 1; }
    else if (token === '--max-samples') { args.maxSamples = Number(next) || 7200; i += 1; }
    else if (token === '--win-proc-every') { args.winProcEvery = Number(next) || 10; i += 1; }
    else if (token === '--full-every') { args.fullEvery = Number(next) || 30; i += 1; }
    else if (token === '--s6-ms') { args.s6Ms = Number(next) || 0; i += 1; }
  }
  if (args.reps.__last) {
    const scenarioId = args.scenarios[args.scenarios.length - 1] || 'ALL';
    args.reps[scenarioId] = Number(args.reps.__last) || 0;
    delete args.reps.__last;
  }
  return args;
}

function readIndex() {
  const existing = readJson(INDEX_FILE, null);
  if (existing && Array.isArray(existing.runs)) return existing;
  return { schema: 1, runs: [] };
}

function appendIndex(entry) {
  const index = readIndex();
  index.runs.push(entry);
  writeJson(INDEX_FILE, index);
}

function portFor(scenarioId, repIndex, base) {
  const seed = String(scenarioId).charCodeAt(0) + repIndex * 7;
  return (base || DEFAULT_PORT_BASE) + (seed % 40);
}

async function runOne(scenario, repIndex, options) {
  const opts = options || {};
  const port = opts.port || portFor(scenario.id, repIndex, opts.portBase);
  const runDir = path.join(RUNS_DIR, scenario.id);
  const runFile = path.join(runDir, `rep${repIndex + 1}.json`);
  if (fs.existsSync(runFile) && !opts.overwrite) {
    console.log(`SKIP ${scenario.id} rep${repIndex + 1} (exists)`);
    return { skipped: true, file: runFile };
  }

  console.log(`START ${scenario.id} rep${repIndex + 1} port=${port} ${new Date().toISOString()}`);
  const startedAt = nowMs();
  // 清理上一次失败遗留的 QA 实例（同一 QA userData 有单实例锁，残留会导致新实例立刻退出）
  try {
    const { killStrayQaProcesses } = require('./win-proc');
    const stray = await killStrayQaProcesses(QA_DIR);
    if (stray.found.length) console.log('STRAY_QA_KILLED ' + JSON.stringify(stray.results));
  } catch (_e) { /* 清理失败不阻塞 */ }
  const ctx = await launch({ port, windowTimeoutMs: 120000 });

  // 固定窗口尺寸（B0-1）
  const windowInfo = { requested: FIXED.window };
  try {
    ctx.win.setSize(FIXED.window.width, FIXED.window.height);
    ctx.win.center();
    await sleep(1200);
    const bounds = ctx.win.getBounds();
    const content = ctx.win.getContentBounds();
    windowInfo.bounds = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
    windowInfo.contentBounds = { x: content.x, y: content.y, width: content.width, height: content.height };
    windowInfo.opacity = ctx.win.getOpacity();
    try { windowInfo.rendererPid = ctx.win.webContents.getOSProcessId(); } catch (_e) { /* ignore */ }
  } catch (error) {
    windowInfo.error = truncate(error && error.message || error, 200);
  }

  const sampler = new BoundedSampler({
    app: ctx.app,
    win: ctx.win,
    intervalMs: opts.intervalMs || 1000,
    maxSamples: opts.maxSamples || 9000,
    winProcEvery: opts.winProcEvery || 10,
    fullEvery: opts.fullEvery || 30,
  });
  const cdp = createCdp(ctx.win);
  const driverCtx = createCtx(ctx.win, ctx.app, sampler, cdp, {
    scenario: scenario.id, rep: repIndex + 1, port,
    s6Ms: opts.s6Ms || 0,
  });

  const installResult = await driverCtx.install();
  sampler.start();

  let result = null;
  let error = null;
  const runStart = nowMs();
  try {
    result = await scenario.run(driverCtx, repIndex);
  } catch (e) {
    error = truncate(e && e.stack || e, 1200);
  }
  const runEnd = nowMs();

  // 收尾：阶段标记 teardown，采一段回落，再停采样
  try { sampler.setPhase('teardown'); } catch (_e) { /* ignore */ }
  await sleep(3000);
  let finalSnapshot = null;
  try { finalSnapshot = await driverCtx.full(); } catch (_e) { /* ignore */ }
  sampler.stop();
  await sleep(300);

  let environment = null;
  try {
    const { app: electronApp, screen: electronScreen } = require('electron');
    environment = await captureEnvironment({ app: electronApp, screen: electronScreen, win: ctx.win });
    writeJson(path.join(OUT_ROOT, 'environment.json'), environment);
  } catch (e) {
    environment = { error: truncate(e && e.message || e, 200) };
  }

  const payload = {
    schema: 1,
    scenario: scenario.id,
    scenarioTitle: scenario.title,
    rep: repIndex + 1,
    startedAt,
    finishedAt: nowMs(),
    runMs: runEnd - runStart,
    port,
    qa: ctx.qa,
    timings: ctx.timings,
    window: windowInfo,
    fixed: { window: FIXED.window, scenario: scenario.fixed },
    environment,
    install: installResult,
    sampler: sampler.summary(),
    events: driverCtx.events,
    result,
    finalSnapshot,
    error,
    samplerLastError: sampler.lastError,
    windows: windowsSnapshot(ctx.BrowserWindow),
    index: null,
  };

  if (opts.dryRun) {
    console.log(`DRY_RUN ${scenario.id} rep${repIndex + 1} samples=${sampler.samples.length}`);
    console.log('DRY_RUN_RESULT ' + truncate(JSON.stringify(result), 4000));
    console.log('DRY_RUN_FINAL ' + truncate(JSON.stringify(finalSnapshot), 1500));
    payload.samples = [];
    payload.fullSnapshots = [];
  } else {
    payload.samples = sampler.samples;
    payload.fullSnapshots = sampler.fullSnapshots;
    writeJson(runFile, payload);
    appendIndex({
      scenario: scenario.id, rep: repIndex + 1, file: path.relative(OUT_ROOT, runFile),
      startedAt, finishedAt: payload.finishedAt, runMs: payload.runMs,
      samples: sampler.samples.length, truncated: sampler.truncated, error: payload.error,
    });
    console.log(`DONE ${scenario.id} rep${repIndex + 1} samples=${sampler.samples.length} full=${sampler.fullSnapshots.length} ${payload.error ? 'ERROR=' + payload.error.slice(0, 160) : ''}`);
  }

  try { await cdp.detach(); } catch (_e) { /* ignore */ }
  try { ctx.app.exit(0); } catch (_e) { /* ignore */ }
  await sleep(1500);
  return { file: runFile, samples: sampler.samples.length, error };
}

async function runEnvironment() {
  // 独立调用（--env）：此时不会加载 desktop/main.js，无需考虑 app ready 时序。
  const env = await captureEnvironment({ app: null, screen: null, win: null });
  writeJson(path.join(OUT_ROOT, 'environment.json'), env);
  console.log('ENV_WRITTEN ' + path.join(OUT_ROOT, 'environment.json'));
  return env;
}

async function runAll(scenarioIds, options) {
  const summary = [];
  for (const id of scenarioIds) {
    const scenario = getScenario(id);
    if (!scenario) { console.log('UNKNOWN_SCENARIO ' + id); continue; }
    let reps = Number(options.reps[id]) || scenario.reps;
    if (scenario.extraShortReps) reps = Math.max(reps, 1 + scenario.extraShortReps);
    for (let rep = 0; rep < reps; rep += 1) {
      const r = await runOne(scenario, rep, options);
      summary.push(r);
    }
  }
  return { env, summary };
}

module.exports = {
  parseArgs, runOne, runAll, runEnvironment, readIndex, RUNS_DIR, INDEX_FILE, DEFAULT_PORT_BASE,
};
