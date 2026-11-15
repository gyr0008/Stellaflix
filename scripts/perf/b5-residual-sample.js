'use strict';

/**
 * B5 残留进程采样：在故障注入 --limit 的 QA 实例退出**之后**由外壳立刻调用
 * （QA 实例与工装同进程，应用安全退出会带走驱动进程，进程内 exit 钩子拿不到
 * 主机级证据，见 B5 报告 §残留进程）。只读 tasklist，不改任何状态。
 *
 * 用法:
 *   node scripts/perf/b5-residual-sample.js --qa-dir outputs/perf/b5/_qa-userdata [--out file.json]
 */

const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const args = process.argv.slice(2);
function argValue(name, fallback) {
  const i = args.indexOf('--' + name);
  return i >= 0 ? args[i + 1] : fallback;
}

const ROOT = path.join(__dirname, '..', '..');
const qaDir = path.resolve(ROOT, argValue('qa-dir', 'outputs/perf/b5/_qa-userdata'));
const outFile = argValue('out', path.join(ROOT, 'outputs/perf/b5/faults/residual-after-limit.json'));

let raw = '';
try {
  raw = String(cp.execSync('tasklist /NH /FO CSV /FI "IMAGENAME eq electron.exe"', {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000,
  }));
} catch (e) {
  raw = '';
}

const matches = [];
for (const line of raw.split(/\r?\n/)) {
  const m = String(line).match(/"electron\.exe","(\d+)"/i);
  if (!m) continue;
  const pid = Number(m[1]);
  let cmd = '';
  try {
    cmd = String(cp.execSync(`wmic process where ProcessId=${pid} get CommandLine /value`, {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000,
    }));
  } catch (_e) { /* 进程可能刚退出 */ }
  if (cmd.includes(qaDir)) matches.push({ pid, cmd: cmd.replace(/\s+/g, ' ').trim().slice(0, 400) });
}

const report = {
  schema: 1,
  batch: 'B5',
  kind: 'residual-electron-after-limit',
  sampledAt: Date.now(),
  qaDir,
  selfPid: process.pid,
  matchCount: matches.length,
  matches,
};
try { fs.mkdirSync(path.dirname(outFile), { recursive: true }); } catch (_e) { /* ignore */ }
fs.writeFileSync(outFile, JSON.stringify(report, null, 2), 'utf8');
console.log('RESIDUAL_SAMPLE count=' + matches.length + ' -> ' + outFile);
for (const m of matches) console.log('  pid ' + m.pid + ' :: ' + m.cmd);
