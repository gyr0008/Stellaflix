'use strict';

// R1（gpui-fast 单页样例）测量脚本。
//
// 只测 Stellaflix 自有场景在 gpui-fast 上的表现，不引用 gpui-fast 官方基准。
// 进程级指标走 scripts/perf/lib/win-proc.js 的 CIM 查询（与 B5/B6A 同口径：
// WorkingSet / PrivatePage / Handle / Thread / User+Kernel CPU 时间）。
// 应用内帧间隔由 poc/gpui-r1 的 Probe 落盘为 JSONL。
//
// 用法：
//   node scripts/perf/r1-measure.js --mode idle --secs 25 --reps 3
//   node scripts/perf/r1-measure.js --mode scroll --secs 90 --reps 3
//   node scripts/perf/r1-measure.js --all
//
// 探针变体（用 --tag 区分，页面与驱动模式保持不变）：
//   R1_WEBVIEW=1 node scripts/perf/r1-measure.js --mode idle --tag webview
//   node scripts/perf/r1-measure.js --mode idle --tag media-png \
//     --assets poc/gpui-r1/assets-png --ext png
//   node scripts/perf/r1-measure.js --mode idle --tag media-none \
//     --assets poc/gpui-r1/assets-none   # 对照：图片全部加载失败

const { execFile, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

// scripts/perf/r1-measure.js → 上两级即仓库根（少一层会把 ROOT 指到 Desktop，
// 导致 R1_ASSETS 相对路径解析失败、探针 JSONL 落错目录）。
const ROOT = path.join(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'outputs', 'perf', 'r1');

// lib/win-proc.js 的临时 .ps1 默认落在 STELLAFLIX_PERF_OUT（缺省是 b0）。
// 该变量在 require 时读取，所以必须在这之前设置，让 R1 的临时文件自包含在
// outputs/perf/r1 里，而不是写进别的批次的目录。
process.env.STELLAFLIX_PERF_OUT =
  process.env.STELLAFLIX_PERF_OUT || path.join('outputs', 'perf', 'r1');

const { queryProcessMetrics, killProcessTree } = require('./lib/win-proc');
const EXE = process.env.R1_EXE || path.join(ROOT, 'poc', 'gpui-r1', 'target', 'release', 'gpui-r1.exe');

const argValues = (name) => {
  const out = [];
  for (let i = 2; i < process.argv.length; i++) {
    if (process.argv[i] === name && process.argv[i + 1]) out.push(process.argv[i + 1]);
  }
  return out;
};
const argValue = (name, fallback) => {
  const v = argValues(name);
  return v.length ? v[v.length - 1] : fallback;
};
const hasFlag = (name) => process.argv.includes(name);

const MODE = argValue('--mode', 'idle');
// 采样窗口：应用靠 R1_SECS 自行退出，所以窗口必须 >= 2s，否则应用会在
// 脚本收工前被杀掉，走不到 finish()，拿不到 final 汇总行。
const SECS = Math.max(2, Number(argValue('--secs', MODE === 'scroll' ? 90 : 25)));
const REPS = Number(argValue('--reps', 3));
const LIST = Number(argValue('--list', 30));
const WIDTH = Number(argValue('--w', 1600));
const HEIGHT = Number(argValue('--h', 900));
const TAG = argValue('--tag', '') || '';
// 封面资产目录：默认 SVG，可用 --assets 切到 PNG 做媒体探针对照。
// --ext 必须和目录里的实际扩展名一致（应用按它拼封面路径）。
const ASSETS = argValue('--assets', path.join('poc', 'gpui-r1', 'assets'));
const ART_EXT = argValue('--ext', 'svg');

// 参数校验：这些都是「脚本自身就能触发崩溃 / 静默出错」的入口，必须在
// 启动应用之前挡住，否则产物 JSON 里只会留下一个 0 MB 的假结论。
function die(msg) {
  console.error(`[R1] 参数错误：${msg}`);
  process.exit(2);
}
if (!Number.isFinite(SECS)) die(`--secs 必须是数字（当前 ${argValue('--secs', '')}）`);
if (!Number.isInteger(REPS) || REPS < 1) die(`--reps 必须是 >=1 的整数（当前 ${REPS}）`);
if (!Number.isInteger(LIST) || LIST < 1) die(`--list 必须是 >=1 的整数（当前 ${LIST}）`);
if (!Number.isFinite(WIDTH) || WIDTH <= 0) die(`--w 必须是正数（当前 ${WIDTH}）`);
if (!Number.isFinite(HEIGHT) || HEIGHT <= 0) die(`--h 必须是正数（当前 ${HEIGHT}）`);
if (TAG && !/^[A-Za-z0-9_-]{1,40}$/.test(TAG)) {
  die(`--tag 只能含字母/数字/-/_（当前 ${TAG}），避免拼出目录穿越的文件名`);
}
// 资产目录与扩展名必须真的能拼出文件，否则应用会静默加载失败，
// 把「无图」当成真实测量（本 Batch 曾因此得出过一次错误结论）。
{
  const absAssets = path.resolve(ROOT, ASSETS);
  if (!fs.existsSync(absAssets) || !fs.statSync(absAssets).isDirectory()) {
    die(`--assets 目录不存在：${absAssets}`);
  }
  const hit = fs
    .readdirSync(absAssets)
    .some((f) => f.toLowerCase().endsWith('.' + ART_EXT.toLowerCase()));
  if (!hit) die(`--assets 目录里没有 *.${ART_EXT} 文件：${absAssets}`);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function percentile(values, p) {
  if (!values.length) return 0;
  const v = values.slice().sort((a, b) => a - b);
  const idx = Math.min(v.length - 1, Math.round((v.length - 1) * p / 100));
  return v[idx];
}
function mean(values) {
  if (!values.length) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}
function round(v, d) {
  const k = Math.pow(10, d === undefined ? 2 : d);
  return Math.round(v * k) / k;
}

function readFinalProbe(jsonlPath) {
  if (!fs.existsSync(jsonlPath)) return null;
  const lines = fs
    .readFileSync(jsonlPath, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  let final = null;
  // 桶级行只用来交叉校验 final 的帧数，不参与报告口径：桶行的
  // frame_gaps / max_gap_ms / p95_gap_ms 是**累计值**（见 stats.rs），
  // 只有 final 行是整段口径。
  let buckets = 0;
  let frames = 0;
  for (const line of lines) {
    let obj;
    try {
      obj = JSON.parse(line);
    } catch (_e) {
      continue;
    }
    if (obj.final) final = obj;
    else if (obj.frames) {
      buckets += 1;
      frames += obj.frames;
    }
  }
  return { final, buckets, frames };
}

// 采样目标进程树：先拿直接子进程，再递归。gpui-fast 在 Windows 上可能派生
// WebView2 子进程，口径与 B6A 的「全进程」一致。
async function collectTree(rootPid) {
  // 用 Queue 而不是数组切片弹栈：`$stack[0..($count-2)]` 在 count=1 时会变成
  // `$stack[0..-1]`（首尾两个下标），栈永远弹不空，整次采样会挂到超时。
  const script = [
    '$ErrorActionPreference = "SilentlyContinue"',
    `$root = [uint32]${rootPid}`,
    '$all = @()',
    '$seen = @{}',
    '$queue = New-Object System.Collections.Generic.Queue[uint32]',
    '$queue.Enqueue($root)',
    'while ($queue.Count -gt 0) {',
    '  $pid0 = $queue.Dequeue()',
    '  if ($seen.ContainsKey([int]$pid0)) { continue }',
    '  $seen[[int]$pid0] = $true',
    '  $all += [int]$pid0',
    '  $kids = Get-CimInstance Win32_Process -Filter "ParentProcessId=$pid0" | ForEach-Object { [int]$_.ProcessId }',
    '  foreach ($k in $kids) { if (-not $seen.ContainsKey($k)) { $queue.Enqueue([uint32]$k) } }',
    '}',
    '$all -join ","',
  ].join('\r\n');
  const tmp = path.join(OUT_DIR, '_ps', `tree-${process.pid}-${Date.now()}.ps1`);
  fs.mkdirSync(path.dirname(tmp), { recursive: true });
  fs.writeFileSync(tmp, script, 'utf8');
  let error = null;
  const out = await new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', tmp],
      { windowsHide: true, timeout: 15000 },
      (err, stdout) => {
        try { fs.unlinkSync(tmp); } catch (_e) { /* 忽略 */ }
        if (err) error = `进程树枚举失败：${String(err.message || err)}`;
        resolve(String(stdout || '').trim());
      }
    );
  });
  const pids = out
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n) && n > 0);
  // rootPid 为空说明应用没起来（spawn 失败 / 秒退），明确报错而不是留个空样本。
  if (pids.length === 0 && !error) error = `进程树枚举为空（rootPid=${rootPid}）`;
  return { pids, error };
}

async function sampleOnce(pids) {
  const res = await queryProcessMetrics(pids, { timeoutMs: 15000 });
  const procs = res.processes || [];
  const missing = procs.filter((p) => p.missing).length;
  const ok = procs.filter((p) => !p.missing);
  return {
    ts: Date.now(),
    count: ok.length,
    missing,
    error: res.error || null,
    ws: ok.reduce((a, p) => a + (p.workingSetBytes || 0), 0),
    private: ok.reduce((a, p) => a + (p.privateBytes || 0), 0),
    handles: ok.reduce((a, p) => a + (p.handleCount || 0), 0),
    threads: ok.reduce((a, p) => a + (p.threadCount || 0), 0),
    userMs: ok.reduce((a, p) => a + (p.userModeMs || 0), 0),
    kernelMs: ok.reduce((a, p) => a + (p.kernelModeMs || 0), 0),
    names: ok.map((p) => `${p.name}:${p.pid}`).sort(),
  };
}

function machineLoadSnapshot() {
  // 只做一次性负载声明，不参与指标计算。
  const script = [
    '$ErrorActionPreference = "SilentlyContinue"',
    'Get-Process | Sort-Object -Property WorkingSet64 -Descending | Select-Object -First 12 | ForEach-Object {',
    '  "{0}|{1}" -f $_.ProcessName, [math]::Round($_.WorkingSet64/1MB)',
    '  }',
  ].join('\r\n');
  const tmp = path.join(OUT_DIR, '_ps', `load-${process.pid}-${Date.now()}.ps1`);
  fs.mkdirSync(path.dirname(tmp), { recursive: true });
  fs.writeFileSync(tmp, script, 'utf8');
  try {
    const { execFileSync } = require('child_process');
    const out = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', tmp],
      { windowsHide: true, timeout: 15000, encoding: 'utf8' }
    );
    return String(out || '')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
  } catch (_e) {
    return [];
  } finally {
    try { fs.unlinkSync(tmp); } catch (_e2) { /* 忽略 */ }
  }
}

async function runRep(mode, rep) {
  const label = TAG || mode;
  // 文件名带上 mode：`--all --tag foo` 或两次不同 mode 共用一个 tag 时，
  // 只写 mode 会让先跑的结果被后跑的 unlink/覆盖。
  const jsonl = path.join(OUT_DIR, `app-${mode}-${label}-r${rep}.jsonl`);
  try { fs.unlinkSync(jsonl); } catch (_e) { /* 不存在则忽略 */ }

  const env = Object.assign({}, process.env, {
    R1_MODE: mode,
    // 让应用自己在采样窗口内退出：只有走到 finish() 才会写 final 汇总行，
    // 否则脚本只能读到周期 flush，拿不到整段的 frames / fps / 帧间隔分位。
    R1_SECS: String(SECS),
    R1_OUT: jsonl,
    R1_LIST: String(LIST),
    R1_ASSETS: ASSETS,
    R1_ART_EXT: ART_EXT,
    R1_W: String(WIDTH),
    R1_H: String(HEIGHT),
    // 显式接管探针开关，避免父环境里的 R1_WEBVIEW 残留污染后续所有变体。
    R1_WEBVIEW: process.env.R1_WEBVIEW === '1' ? '1' : '0',
  });

  const errors = [];

  // 注意：不能用 windowsHide。libuv 会借此把子进程窗口初始化为隐藏，
  // gpui-fast 在窗口不可见时不会产生帧（实测 scroll 模式 frames=0），
  // 于是「渲染/交互」列会全部退化成 0。测量必须让窗口真实可见。
  const child = spawn(EXE, [], { cwd: ROOT, env, windowsHide: false, stdio: 'ignore' });
  child.on('error', (err) => {
    errors.push(`spawn 失败：${String(err.message || err)}`);
  });
  const rootPid = child.pid;
  await sleep(2500); // 等窗口创建 + 首帧

  const samples = [];
  const t0 = Date.now();
  const wallMs = SECS * 1000;
  let treeError = null;
  while (Date.now() - t0 < wallMs) {
    // 应用会自行退出（R1_SECS=SECS）。退出后 CIM 查不到进程，继续采样只会
    // 记到 pid 0 的空壳样本（ws≈0），把稳态中位数拉低，所以这里直接收工。
    if (child.exitCode !== null) break;
    // 每轮重新解析进程树，防止子进程后启动导致漏计
    const tree = await collectTree(rootPid);
    if (tree.error && !treeError) treeError = tree.error;
    const s = await sampleOnce(tree.pids);
    s.elapsedMs = Date.now() - t0;
    samples.push(s);
    if (child.exitCode !== null) break;
    await sleep(1000);
  }

  await sleep(600); // 等 finish() 落盘
  try { child.kill(); } catch (_e) { /* 忽略 */ }
  await sleep(300);
  try { await killProcessTree(rootPid); } catch (_e) { /* 忽略 */ }

  const probe = readFinalProbe(jsonl);
  if (treeError) errors.push(treeError);
  if (child.exitCode === null) errors.push('应用在采样窗口内没有退出（可能被 killProcessTree 收尾）');

  // 应用自行退出后的采样点查不到进程（CIM 对空 pid 列表会返回 pid 0 的
  // "System Idle Process"），这些点必须剔除，否则稳态中位数会被 0 拉低。
  const usable = samples.filter((s) => s.ws > 0);
  // 稳态段：去掉前 3 个采样点（含首帧/图片解码）
  const steady = usable.slice(3);
  if (steady.length === 0) errors.push('稳态样本为 0（应用可能启动即崩或秒退）');
  else if (steady.length < 3) errors.push(`稳态样本过少（${steady.length} 个），中位数不可信`);
  if (!probe || !probe.final) errors.push(`探针缺少 final 行：${jsonl}`);
  const cpu = [];
  for (let i = 1; i < steady.length; i++) {
    const a = steady[i - 1];
    const b = steady[i];
    const dt = b.ts - a.ts;
    if (dt <= 0) continue;
    const dUser = b.userMs - a.userMs;
    const dKernel = b.kernelMs - a.kernelMs;
    // UserModeTime/KernelModeTime 是 100ns 单位，win-proc 已转成 ms
    cpu.push(((dUser + dKernel) / dt) * 100);
  }
  const cores = os.cpus().length;

  return {
    mode,
    tag: label,
    rep,
    rootPid,
    pidCount: usable.length ? usable[usable.length - 1].count : 0,
    names: usable.length ? usable[usable.length - 1].names : [],
    ws: steady.map((s) => s.ws),
    private: steady.map((s) => s.private),
    handles: steady.map((s) => s.handles),
    threads: steady.map((s) => s.threads),
    cpu: cpu,
    probe,
    jsonl,
    errors,
    ok: errors.length === 0,
  };
}

function summarize(results) {
  const out = [];
  const modes = Array.from(new Set(results.map((r) => r.tag || r.mode)));
  for (const mode of modes) {
    const rs = results.filter((r) => (r.tag || r.mode) === mode);
    const ws = rs.map((r) => percentile(r.ws, 50) / 1024 / 1024);
    const cpu = rs.map((r) => mean(r.cpu));
    const probeFinals = rs.map((r) => (r.probe && r.probe.final ? r.probe.final : null)).filter(Boolean);
    out.push({
      mode: rs[0] ? rs[0].tag || rs[0].mode : mode,
      drive: rs[0] ? rs[0].mode : '',
      reps: rs.length,
      ok: rs.length > 0 && rs.every((r) => r.ok),
      pidCount: rs[0] ? rs[0].pidCount : 0,
      processNames: rs[0] ? rs[0].names : [],
      wsMedianMB: round(mean(ws), 1),
      // 这里是「各 rep 中位数的最大值」，不是 P95：稳态样本点只有几十个，
      // 分位没有意义，所以名字直接叫 max，避免被当成 P95 引用。
      wsMaxMB: round(Math.max(...ws), 1),
      cpuMeanPct: round(mean(cpu), 1),
      cpuMaxPct: round(Math.max(...cpu), 1),
      framesTotal: probeFinals.reduce((a, f) => a + (f.frames || 0), 0),
      fps: probeFinals.length ? round(mean(probeFinals.map((f) => f.fps || 0)), 1) : 0,
      frameMaxGapMs: probeFinals.length ? round(Math.max(...probeFinals.map((f) => f.max_gap_ms || 0)), 2) : 0,
      frameP95GapMs: probeFinals.length ? round(mean(probeFinals.map((f) => f.p95_gap_ms || 0)), 2) : 0,
      updateP95Us: probeFinals.length ? round(mean(probeFinals.map((f) => f.update_p95_us || 0)), 1) : 0,
      updateMaxUs: probeFinals.length ? round(Math.max(...probeFinals.map((f) => f.update_max_us || 0)), 1) : 0,
      renderP95Us: probeFinals.length ? round(mean(probeFinals.map((f) => f.render_p95_us || 0)), 1) : 0,
      renderMaxUs: probeFinals.length ? round(Math.max(...probeFinals.map((f) => f.render_max_us || 0)), 1) : 0,
    });
  }
  return out;
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.mkdirSync(path.join(OUT_DIR, '_ps'), { recursive: true });

  if (!fs.existsSync(EXE)) {
    console.error(`找不到可执行文件：${EXE}`);
    console.error('先执行：cd poc/gpui-r1 && cargo build --release');
    process.exit(2);
  }

  const modes = process.argv.includes('--all')
    ? ['idle', 'scroll', 'click', 'play']
    : [MODE];

  const load = machineLoadSnapshot();
  const results = [];
  for (const mode of modes) {
    for (let rep = 1; rep <= REPS; rep++) {
      process.stdout.write(`[R1] ${TAG ? TAG + ' ' : ''}mode=${mode} rep=${rep}/${REPS} ... `);
      const r = await runRep(mode, rep);
      results.push(r);
      const p = r.probe && r.probe.final;
      console.log(
        `pids=${r.pidCount} ws=${round(percentile(r.ws, 50) / 1024 / 1024, 1)}MB ` +
          `cpu=${round(mean(r.cpu), 1)}%` + (p ? ` fps=${p.frames ? round(p.frames / Math.max(0.01, p.span_s), 1) : 0}` : ' probe=NONE')
      );
    }
  }

  const summary = summarize(results);
  const payload = {
    generatedAt: new Date().toISOString(),
    exe: EXE,
    mode: modes,
    tag: TAG || '',
    assets: ASSETS,
    artExt: ART_EXT,
    secs: SECS,
    list: LIST,
    // DPR 按本机实测（AppliedDPI 96，即 100% 缩放）固定；脚本不读系统 DPI。
    window: `${WIDTH}x${HEIGHT}@DPR1`,
    machine: {
      platform: os.platform(),
      release: os.release(),
      cpus: os.cpus().map((c) => c.model),
      cores: os.cpus().length,
      totalMemGB: round(os.totalmem() / 1024 / 1024 / 1024, 1),
      loadTop: load,
    },
    summary,
    runs: results.map((r) => ({
      mode: r.mode,
      tag: r.tag,
      rep: r.rep,
      rootPid: r.rootPid,
      pidCount: r.pidCount,
      names: r.names,
      wsMB: r.ws.map((v) => round(v / 1024 / 1024, 1)),
      privateMB: r.private.map((v) => round(v / 1024 / 1024, 1)),
      handles: r.handles,
      threads: r.threads,
      cpuPct: r.cpu.map((v) => round(v, 2)),
      probeFinal: r.probe ? r.probe.final : null,
      ok: r.ok,
      errors: r.errors,
      jsonl: path.relative(ROOT, r.jsonl),
    })),
  };
  // 每次运行（含 --tag / --assets 变体）单独落盘，避免互相覆盖。
  // 文件名同时带 mode 与 tag：只写 tag 时 `--all --tag x` 和「单 mode --tag x」
  // 会互相覆盖。
  const runKey = modes.join('_') + (TAG ? '-' + TAG : '');
  const outPath = path.join(OUT_DIR, `measure-${runKey}.json`);
  fs.writeFileSync(outPath, JSON.stringify(payload, null, 2), 'utf8');
  console.log(`\n写入 ${outPath}`);
  console.log(JSON.stringify(summary, null, 2));

  // 失败不能静默：产物 JSON 里已有 ok/errors，这里再把退出码抬起来，
  // 避免「崩溃被当成 0 MB 的真实测量」流到下游。
  const failed = results.filter((r) => !r.ok);
  if (failed.length) {
    console.error(`\n[R1] ${failed.length}/${results.length} 个 rep 判定为失败：`);
    for (const r of failed) console.error(`  - ${r.tag} rep${r.rep}：${r.errors.join('；')}`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
