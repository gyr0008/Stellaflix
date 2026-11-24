'use strict';

// Batch 0 执行入口。
// 注意：每轮都会真正退出 QA 实例（app.exit），而 harness 自身就跑在 Electron 主进程里，
// 所以「一次进程只跑一轮」。多轮由外层循环或 --all（内部逐轮 spawn 子进程）驱动。
//
//   electron scripts/perf/run-b0.js --list
//   electron scripts/perf/run-b0.js --env
//   electron scripts/perf/run-b0.js --scenario S1 --rep 1
//   electron scripts/perf/run-b0.js --all

const { execFileSync } = require('child_process');
const { parseArgs, runOne, runAll, runEnvironment } = require('./lib/runner');
const { listScenarios, getScenario, FIXED } = require('./lib/scenarios');

function printUsage() {
  console.log([
    'Batch 0 性能基线工装（一次进程只跑一轮：每轮结束会退出 QA 实例）',
    '  --list                    列出 S0-S7 场景与固定参数',
    '  --env                     只采集环境信息（不启动应用）',
    '  --scenario <ID> --rep <n> 只跑第 n 轮（1 起）',
    '  --all                     按默认轮次逐轮 spawn 子进程跑全部场景',
    '  --dry-run                 只驱动不写盘（跑第 1 轮）',
    '  --port <n>                指定 QA 端口',
    '  --interval-ms <n>         采样间隔（默认 1000）',
    '  --max-samples <n>         采样上限（默认 9000）',
    '  --win-proc-every <n>      每 N 次采样查一次 Windows 进程指标（默认 10）',
    '  --s6-ms <n>                仅试跑：覆盖 S6 时长；>=2h 时该轮按 long-run 记相位',
  ].join('\n'));
  console.log('固定参数: ' + JSON.stringify(FIXED));
}

function spawnRep(scenarioId, repIndex, args) {
  const argv = [__filename, '--scenario', scenarioId, '--rep', String(repIndex)];
  if (args.port) argv.push('--port', String(args.port));
  if (args.intervalMs) argv.push('--interval-ms', String(args.intervalMs));
  if (args.maxSamples) argv.push('--max-samples', String(args.maxSamples));
  if (args.winProcEvery) argv.push('--win-proc-every', String(args.winProcEvery));
  if (args.fullEvery) argv.push('--full-every', String(args.fullEvery));
  if (args.s6Ms) argv.push('--s6-ms', String(args.s6Ms));
  try {
    const out = execFileSync(process.execPath, argv, {
      stdio: 'inherit',
      env: process.env,
      windowsHide: true,
      timeout: 6 * 60 * 60 * 1000,
      maxBuffer: 32 * 1024 * 1024,
    });
    return { ok: true, out };
  } catch (error) {
    return { ok: false, error: String(error && error.message || error) };
  }
}

function defaultReps(scenario) {
  let reps = scenario.reps;
  if (scenario.extraShortReps) reps = Math.max(reps, 1 + scenario.extraShortReps);
  return reps;
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.list) {
    console.log(JSON.stringify(listScenarios(), null, 2));
    return;
  }
  printUsage();
  if (args.env) {
    await runEnvironment();
    return;
  }
  if (args.dryRun && args.scenarios.length) {
    for (const id of args.scenarios) {
      const scenario = getScenario(id);
      if (!scenario) { console.log('UNKNOWN ' + id); continue; }
      await runOne(scenario, 0, {
        dryRun: true, port: args.port || undefined, intervalMs: args.intervalMs,
        maxSamples: args.maxSamples, winProcEvery: args.winProcEvery, fullEvery: args.fullEvery, s6Ms: args.s6Ms,
      });
    }
    return;
  }
  if (args.all) {
    const ids = listScenarios().map((s) => s.id);
    for (const id of ids) {
      const scenario = getScenario(id);
      const reps = defaultReps(scenario);
      console.log(`=== ${id} reps=${reps} ===`);
      for (let rep = 1; rep <= reps; rep += 1) {
        const result = spawnRep(id, rep, args);
        console.log(`${id} rep${rep} ${result.ok ? 'CHILD_OK' : 'CHILD_FAIL ' + result.error}`);
      }
    }
    return;
  }
  if (args.scenarios.length) {
    for (const id of args.scenarios) {
      const scenario = getScenario(id);
      if (!scenario) { console.log('UNKNOWN ' + id); continue; }
      const repIndex = Math.max(1, Number(args.reps[id]) || 1) - 1;
      await runOne(scenario, repIndex, {
        port: args.port || undefined,
        intervalMs: args.intervalMs,
        maxSamples: args.maxSamples,
        winProcEvery: args.winProcEvery,
        fullEvery: args.fullEvery,
        s6Ms: args.s6Ms,
      });
    }
    return;
  }
  console.log('NO_ACTION');
}

main().then(() => {
  console.log('RUN_B0_EXIT_OK');
  try { process.exit(0); } catch (_e) { /* ignore */ }
}).catch((error) => {
  console.log('RUN_B0_FATAL ' + String(error && error.stack || error));
  try { process.exit(1); } catch (_e) { /* ignore */ }
});
