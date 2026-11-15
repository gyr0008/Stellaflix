'use strict';

// Batch 4 故障注入入口。
//   electron scripts/perf/b4-fault-injection.js --fault renderer-gone,gpu-process-killed
//   electron scripts/perf/b4-fault-injection.js --all
//   electron scripts/perf/b4-fault-injection.js --limit
// 产物：outputs/perf/b4/faults/*.json（STELLAFLIX_PERF_OUT 可改产物根）

const { runFaults, runLimitFault, FAULTS } = require('./lib/b4-faults');

function parseArgs(argv) {
  const args = { faults: [], all: false, limit: false, port: 0 };
  const list = argv.slice(2);
  for (let i = 0; i < list.length; i += 1) {
    const token = String(list[i] || '');
    const next = String(list[i + 1] || '');
    if (token === '--all') args.all = true;
    else if (token === '--limit') args.limit = true;
    else if (token === '--fault') { args.faults = next.split(',').map((s) => s.trim()).filter(Boolean); i += 1; }
    else if (token.startsWith('--fault=')) args.faults = token.split('=')[1].split(',').map((s) => s.trim()).filter(Boolean);
    else if (token === '--port') { args.port = Number(next) || 0; i += 1; }
  }
  return args;
}

function printUsage() {
  console.log([
    'Batch 4 故障注入（QA 离屏实例，真实 desktop/main.js 路径）',
    '  --fault a,b,c     只跑指定故障（默认全部非终止故障）',
    '  --all             跑全部非终止故障',
    '  --limit           只跑「恢复上限 → 安全退出」专用轮（会退出 QA 实例）',
    '  --port <n>        指定 QA 端口',
    '可用故障: ' + Object.keys(FAULTS).join(', '),
  ].join('\n'));
}

async function main() {
  const args = parseArgs(process.argv);
  printUsage();
  if (args.limit) {
    await runLimitFault({ port: args.port || 34152 });
    return;
  }
  const faults = args.all || !args.faults.length
    ? Object.keys(FAULTS)
    : args.faults;
  await runFaults(faults, { port: args.port || 34151 });
}

main().then(() => {
  console.log('B4_FAULT_EXIT_OK');
  try { process.exit(0); } catch (_e) { /* ignore */ }
}).catch((error) => {
  console.log('B4_FAULT_FATAL ' + String(error && error.stack || error));
  try { process.exit(1); } catch (_e) { /* ignore */ }
});
