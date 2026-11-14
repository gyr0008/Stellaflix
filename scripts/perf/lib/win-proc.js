'use strict';

// Windows 进程级指标（Private Bytes / 句柄 / 线程 / CPU 时间）。
// 仅用于 Batch 0 基线记账；通过一次性 PowerShell CIM 查询，避免常驻轮询进程。
// 红线：不得生成无界日志；查询失败返回 null，不抛断整个采样。

const { execFile, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { OUT_ROOT, ensureDir, safeJsonParse, truncate } = require('./util');

const PS_DIR = path.join(OUT_ROOT, '_ps');
const EXTERNAL_NAMES = ['mpv', 'mpv-net', 'qbittorrent', 'ffmpeg', 'ffprobe'];

function buildScript(pids, names) {
  const pidList = (Array.isArray(pids) ? pids : [])
    .map((v) => Math.round(Number(v)))
    .filter((v) => Number.isFinite(v) && v > 0)
    .filter((v, i, arr) => arr.indexOf(v) === i)
    .join(',');
  const nameList = (Array.isArray(names) ? names : EXTERNAL_NAMES)
    .map((n) => "'" + String(n).replace(/'/g, "''") + "'")
    .join(',');
  return [
    '$ErrorActionPreference = "SilentlyContinue"',
    '$pids = @(' + (pidList || '0') + ')',
    '$names = @(' + (nameList || "''") + ')',
    '$out = @()',
    'foreach ($procId in $pids) {',
    '  $p = Get-CimInstance Win32_Process -Filter "ProcessId=$procId"',
    '  if ($p) {',
    '    $out += [ordered]@{',
    '      pid = [int]$p.ProcessId',
    '      name = [string]$p.Name',
    '      workingSetBytes = [uint64]$p.WorkingSetSize',
    '      privateBytes = [uint64]$p.PrivatePageCount',
    '      handleCount = [int]$p.HandleCount',
    '      threadCount = [int]$p.ThreadCount',
    '      userModeMs = [uint64]($p.UserModeTime / 10000)',
    '      kernelModeMs = [uint64]($p.KernelModeTime / 10000)',
    '      pageFaults = [uint64]$p.PageFaults',
    '      executablePath = [string]$p.ExecutablePath',
    '    }',
    '  } else {',
    '    $out += [ordered]@{ pid = [int]$procId; missing = $true }',
    '  }',
    '}',
    '$ext = @()',
    'foreach ($n in $names) {',
    '  try {',
    '    Get-Process -Name $n -ErrorAction SilentlyContinue | ForEach-Object {',
    '      $ext += [ordered]@{',
    '        name = [string]$_.ProcessName',
    '        pid = [int]$_.Id',
    '        workingSetBytes = [uint64]$_.WorkingSet64',
    '        privateBytes = [uint64]$_.PrivateMemorySize64',
    '        handleCount = [int]$_.HandleCount',
    '        threadCount = [int]$_.Threads.Count',
    '      }',
    '    }',
    '  } catch { }',
    '}',
    '@{ processes = $out; external = $ext } | ConvertTo-Json -Compress -Depth 5',
  ].join('\r\n');
}

function runScript(scriptPath, timeoutMs) {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath], {
      windowsHide: true,
      timeout: timeoutMs || 15000,
      maxBuffer: 4 * 1024 * 1024,
    }, (error, stdout, stderr) => {
      const text = String(stdout || '').replace(/^\uFEFF/, '').trim();
      if (text) {
        const parsed = safeJsonParse(text, null);
        if (parsed) {
          resolve(parsed);
          return;
        }
      }
      resolve({
        processes: [],
        external: [],
        error: truncate(String(stderr || error && error.message || 'POWERSHELL_FAILED'), 240),
      });
    });
  });
}

async function queryProcessMetrics(pids, options) {
  const opts = options || {};
  if (process.platform !== 'win32') {
    return { processes: [], external: [], unsupported: true };
  }
  ensureDir(PS_DIR);
  const scriptPath = path.join(PS_DIR, 'proc-' + process.pid + '-' + Date.now() + '.ps1');
  try {
    fs.writeFileSync(scriptPath, buildScript(pids, opts.names || EXTERNAL_NAMES), 'utf8');
    const result = await runScript(scriptPath, opts.timeoutMs || 15000);
    return {
      processes: Array.isArray(result.processes) ? result.processes : [],
      external: Array.isArray(result.external) ? result.external : [],
      error: result.error || '',
    };
  } finally {
    try { fs.unlinkSync(scriptPath); } catch (_e) { /* 临时脚本清理失败不致命 */ }
  }
}

// 找出命令行命中 fragment 的进程（用于清理上一次失败遗留的 QA 实例，避免单实例锁冲突）。
function runInline(command, timeoutMs) {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
      windowsHide: true,
      timeout: Number(timeoutMs) || 20000,
    }, (error, stdout, stderr) => {
      resolve({ error, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

async function findPidsByCommandLine(fragment) {
  if (process.platform !== 'win32') return [];
  const pattern = String(fragment || '').replace(/'/g, "''");
  const res = await runInline(
    `Get-CimInstance Win32_Process -Filter "Name='electron.exe'" | Where-Object { $_.CommandLine -like '*${pattern}*' } | Select-Object -ExpandProperty ProcessId`
  );
  return res.stdout.split(/\r?\n/).map((line) => Number(String(line).trim())).filter((n) => Number.isFinite(n) && n > 0);
}

// 同步版进程查询：启动前清理必须同步执行，否则等待子进程期间 Electron 可能已经 ready，
// 之后再 require desktop/main.js 会撞 registerSchemesAsPrivileged 前置校验。
function runInlineSync(command, timeoutMs) {
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
      windowsHide: true,
      timeout: Number(timeoutMs) || 20000,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 32 * 1024 * 1024,
    });
    return { stdout: String(out || ''), error: null };
  } catch (error) {
    return { stdout: '', error: String(error && error.message || error) };
  }
}

function parseProcRows(stdout) {
  let rows = [];
  try { rows = JSON.parse(String(stdout || '')); } catch (_e) { rows = []; }
  if (!Array.isArray(rows)) rows = rows && rows.ProcessId ? [rows] : [];
  return rows;
}

async function killProcessTree(rootPid) {
  if (process.platform !== 'win32') return { ok: false, error: 'UNSUPPORTED' };
  const pid = Math.round(Number(rootPid));
  if (!Number.isFinite(pid) || pid <= 0) return { ok: false, error: 'BAD_PID' };
  const all = runInlineSync('Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId | ConvertTo-Json -Compress');
  const rows = parseProcRows(all.stdout);
  const children = new Map();
  for (const row of rows) {
    const parent = Number(row && row.ParentProcessId) || 0;
    const id = Number(row && row.ProcessId) || 0;
    if (!parent || !id) continue;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(id);
  }
  const targets = [pid];
  const queue = [pid];
  while (queue.length) {
    const cur = queue.shift();
    for (const child of children.get(cur) || []) {
      if (targets.indexOf(child) < 0) { targets.push(child); queue.push(child); }
    }
  }
  let killed = 0;
  for (const id of targets) {
    const res = runInlineSync(`taskkill /F /T /PID ${id}`);
    if (!res.error || /SUCCESS|成功/.test(res.stdout)) killed += 1;
  }
  return { ok: true, killed, targets };
}

async function killStrayQaProcesses(qaDir) {
  if (process.platform !== 'win32') return { found: [], results: [] };
  const all = runInlineSync('Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress');
  const rows = parseProcRows(all.stdout);
  const byPid = new Map();
  for (const row of rows) {
    const id = Number(row && row.ProcessId) || 0;
    if (id) byPid.set(id, { pid: id, parent: Number(row && row.ParentProcessId) || 0, name: String(row && row.Name || ''), cmd: String(row && row.CommandLine || '') });
  }
  const hit = [];
  for (const row of byPid.values()) {
    if (row.cmd.indexOf(String(qaDir)) >= 0) hit.push(row.pid);
  }
  const roots = new Set();
  for (const pid of hit) {
    let cur = byPid.get(pid);
    let guard = 0;
    while (cur && cur.parent && cur.parent !== cur.pid && guard < 32) {
      const parent = byPid.get(cur.parent);
      if (!parent) break;
      cur = parent;
      guard += 1;
    }
    if (cur) roots.add(cur.pid);
  }
  const selfChain = new Set();
  let self = byPid.get(process.pid);
  let guard2 = 0;
  while (self && guard2 < 32) { selfChain.add(self.pid); self = byPid.get(self.parent); guard2 += 1; }
  const results = [];
  for (const root of roots) {
    if (selfChain.has(root)) continue;
    results.push({ root, result: await killProcessTree(root) });
  }
  return { found: hit, roots: Array.from(roots), results };
}

module.exports = { queryProcessMetrics, findPidsByCommandLine, killProcessTree, killStrayQaProcesses, EXTERNAL_NAMES };
