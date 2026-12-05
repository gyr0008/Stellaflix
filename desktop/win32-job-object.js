'use strict';

/**
 * Windows Job Object 子进程兜底回收 (win32-job-object.js)
 * ----------------------------------------------------------------------------
 * 目标：宿主（Electron 主进程）被强杀 / 崩溃时，mpv、qBittorrent 等外部长驻
 * 子进程必须一并回收，不残留占用 GPU、命名管道或单实例锁的孤儿树。
 *
 * 为什么不是"一次性 PowerShell 调用"：
 *   KILL_ON_JOB_CLOSE 的语义是「Job 对象的最后一个句柄关闭时，终止 Job 内进程」。
 *   若 Create/Assign 后立刻结束 PowerShell，句柄随之关闭，Job 会当场把刚纳入的
 *   子进程杀掉——这正是 B6B 报告 §5.2 已验证的行为。因此句柄必须由长驻进程持有。
 *
 * 实现（对齐项目既有 Win32 互操作惯例，零新增依赖）：
 *   - 首次 assign 时按需拉起一个常驻 `powershell.exe`（Windows 自带），
 *     由它通过 Add-Type + P/Invoke 创建并持有 Job 句柄；
 *   - host 监控 Electron 主进程存活；父进程消失 → host 主动关闭全部 Job
 *     句柄 → OS 终结被托管进程，语义与「句柄随宿主死亡关闭」等价且可控；
 *   - host 在「无存活被托管进程且空闲超时」时自行退出，不长期占内存；
 *   - 每次调用逐步校验 Win32 返回值，任一失败显式报错，禁止静默降级
 *     （B6B §5.6 第 8 条：静默失败会让 Job 退化为普通 Job 却仍报成功）。
 *
 * 与现有 taskkill 树杀的关系：互补，不替代。
 *   mpv-controller / download-manager 的主动 taskkill /T 仍是优雅路径（能给
 *   qBittorrent 保存状态的机会）；本模块只覆盖宿主非正常死亡的兜底场景。
 *
 * 开关：STELLAFLIX_DISABLE_JOB_OBJECT=1 可整体禁用（返回 unsupported）。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const isWin = process.platform === 'win32';
const AVAILABLE = isWin && String(process.env.STELLAFLIX_DISABLE_JOB_OBJECT || '') !== '1';

const HOST_STDIN_TIMEOUT_MS = 20000;   // 单次 RPC 应答上限
const HOST_SPAWN_TIMEOUT_MS = 30000;    // host 冷启动（Add-Type 编译）上限
const HOST_IDLE_EXIT_MS = 5 * 60 * 1000; // 无存活被托管进程时空闲退出
const PARENT_POLL_INTERVAL_MS = 10000;

// ---------------------------------------------------------------------------
//  内嵌常驻 host 脚本
// ---------------------------------------------------------------------------

const HOST_NATIVE_BLOCK = [
  'using System;',
  'using System.Collections.Generic;',
  'using System.Runtime.InteropServices;',
  '[StructLayout(LayoutKind.Sequential)]',
  'public struct JOBOBJECT_BASIC_LIMIT_INFORMATION {',
  '  public long PerProcessUserTimeLimit;',
  '  public long PerJobUserTimeLimit;',
  '  public uint LimitFlags;',
  '  public UIntPtr MinimumWorkingSetSize;',
  '  public UIntPtr MaximumWorkingSetSize;',
  '  public uint ActiveProcessLimit;',
  '  public UIntPtr Affinity;',
  '  public uint PriorityClass;',
  '  public uint SchedulingClass;',
  '}',
  '[StructLayout(LayoutKind.Sequential)]',
  'public struct IO_COUNTERS {',
  '  public ulong ReadOperationCount; public ulong ReadTransferCount;',
  '  public ulong WriteOperationCount; public ulong WriteTransferCount;',
  '  public ulong OtherOperationCount; public ulong OtherTransferCount;',
  '}',
  '[StructLayout(LayoutKind.Sequential)]',
  'public struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {',
  '  public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;',
  '  public IO_COUNTERS IoInfo;',
  '  public UIntPtr ProcessMemoryLimit;',
  '  public UIntPtr JobMemoryLimit;',
  '  public UIntPtr PeakProcessMemoryUsed;',
  '  public UIntPtr PeakJobMemoryUsed;',
  '}',
  'public static class StellaflixJobNative {',
  '  const int JobObjectExtendedLimitInformation = 9;',
  '  const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;',
  '  [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr CreateJobObjectW(IntPtr lpJobAttributes, string lpName);',
  '  [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr hJob, int JobObjectInformationClass, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION lpJobObjectInformation, uint cbJobObjectInformationLength);',
  '  [DllImport("kernel32.dll", SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);',
  '  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr hObject);',
  '  [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, int dwProcessId);',
  '  public static IntPtr CreateKillOnCloseJob() {',
  '    IntPtr job = CreateJobObjectW(IntPtr.Zero, null);',
  '    if (job == IntPtr.Zero) return IntPtr.Zero;',
  '    JOBOBJECT_EXTENDED_LIMIT_INFORMATION info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();',
  '    info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;',
  '    uint size = (uint)Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));',
  '    if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, ref info, size)) { CloseHandle(job); return IntPtr.Zero; }',
  '    return job;',
  '  }',
  '  public static string Attach(int pid, IntPtr job) {',
  '    IntPtr proc = OpenProcess(0x1F0FFF, false, pid); // PROCESS_ALL_ACCESS：实测部分环境用 0x1001 会 Assign 返回 err=5',
  '    if (proc == IntPtr.Zero) return "OpenProcess failed: " + Marshal.GetLastWin32Error();',
  '    try {',
  '      if (!AssignProcessToJobObject(job, proc)) return "AssignProcessToJobObject failed: " + Marshal.GetLastWin32Error();',
  '      return "";',
  '    } finally { CloseHandle(proc); }',
  '  }',
  '}',
].join('\r\n');

const HOST_SCRIPT_LINES = [
  'param([int]$ParentPid)',
  '$ErrorActionPreference = "Stop"',
  'Add-Type @\'',
  HOST_NATIVE_BLOCK,
  '\'@',
  '$script:Jobs = @{}',
  '$script:LastActive = [Environment]::TickCount',
  '$script:LastParentCheck = 0',
  'function Send($obj) { [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress)); [Console]::Out.Flush() }',
  'function CloseAllJobs {',
  '  foreach ($h in $script:Jobs.Values) { try { [StellaflixJobNative]::CloseHandle($h) | Out-Null } catch {} }',
  '  $script:Jobs.Clear()',
  '}',
  'try {',
  '  while ($true) {',
  '    $now = [Environment]::TickCount',
  '    if ($script:LastParentCheck -eq 0 -or ($now - $script:LastParentCheck) -ge ' + PARENT_POLL_INTERVAL_MS + ') {',
  '      $script:LastParentCheck = $now',
  '      $alive = @(Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)',
  '      if ($alive.Count -eq 0) {',
  '        CloseAllJobs',
  '        Send @{ id = "parent-gone"; ok = $true }',
  '        exit 0',
  '      }',
  '      $livePids = @($script:Jobs.Keys | Where-Object { @(Get-Process -Id $_ -ErrorAction SilentlyContinue).Count -gt 0 })',
  '      if ($livePids.Count -eq 0 -and ($now - $script:LastActive) -ge ' + HOST_IDLE_EXIT_MS + ') {',
  '        CloseAllJobs',
  '        Send @{ id = "idle-exit"; ok = $true }',
  '        exit 0',
  '      }',
  '    }',
  '    $line = [Console]::In.ReadLine()',
  '    if ($null -eq $line) { break }',
  '    if ($line.Trim().Length -eq 0) { continue }',
  '    try {',
  '      $req = $line | ConvertFrom-Json',
  '      $id = [string]$req.id',
  '      switch ([string]$req.method) {',
  '        "ping" { Send @{ id = $id; ok = $true; jobs = @($script:Jobs.Keys) } }',
  '        "assign" {',
  '          # 注意：不得使用 $pid 变量名——$PID 是 PowerShell 只读自动变量（变量名不区分大小写），赋值会抛异常',
  '          $targetPid = [int]$req.pid',
  '          if ($script:Jobs.ContainsKey($targetPid)) { Send @{ id = $id; ok = $true; duplicate = $true } ; break }',
  '          if (@(Get-Process -Id $targetPid -ErrorAction SilentlyContinue).Count -eq 0) { Send @{ id = $id; ok = $false; error = "process not found: $targetPid" } ; break }',
  '          $job = [StellaflixJobNative]::CreateKillOnCloseJob()',
  '          if ($job -eq [IntPtr]::Zero) { Send @{ id = $id; ok = $false; error = "CreateJobObject/SetInformation failed" } ; break }',
  '          $err = [StellaflixJobNative]::Attach($targetPid, $job)',
  '          if ($err -ne "") { try { [StellaflixJobNative]::CloseHandle($job) | Out-Null } catch {}; Send @{ id = $id; ok = $false; error = $err } ; break }',
  '          $script:Jobs[$targetPid] = $job',
  '          $script:LastActive = [Environment]::TickCount',
  '          Send @{ id = $id; ok = $true; pid = $targetPid }',
  '        }',
  '        "close" { CloseAllJobs; Send @{ id = $id; ok = $true } ; exit 0 }',
  '        default { Send @{ id = $id; ok = $false; error = "unknown method" } }',
  '      }',
  '    } catch {',
  '      $rid = if ($req -and $req.id) { $req.id } else { "parse-error" }',
  '      $ex = $_',
  '      $hr = if ($ex.Exception -and $ex.Exception.HResult) { "0x" + [Convert]::ToString($ex.Exception.HResult, 16) } else { "" }',
  '      Send @{ id = $rid; ok = $false; error = $ex.Exception.Message; type = $ex.Exception.GetType().FullName; hresult = $hr }',
  '    }',
  '  }',
  '} finally {',
  '  CloseAllJobs',
  '}',
];

// ---------------------------------------------------------------------------
//  Node 侧封装
// ---------------------------------------------------------------------------

let _nativeTempPath = '';
let _host = null;
let _hostStartPromise = null;
let _seq = 0;
const _pending = new Map();

function defaultNativeTempPath() {
  const configured = String(process.env.STELLAFLIX_NATIVE_TEMP_DIR || '').trim();
  if (configured) return path.resolve(configured);
  const localRoot = String(process.env.LOCALAPPDATA || process.env.APPDATA || os.tmpdir()).trim();
  return path.join(localRoot, 'Stellaflix', 'native-helper-temp');
}

function ensureNativeTempPath() {
  if (!_nativeTempPath) _nativeTempPath = defaultNativeTempPath();
  try { fs.mkdirSync(_nativeTempPath, { recursive: true }); } catch (_) {}
  return _nativeTempPath;
}

function setNativeTempPath(value) {
  const candidate = String(value || '').trim();
  _nativeTempPath = candidate ? path.resolve(candidate) : defaultNativeTempPath();
  try { fs.mkdirSync(_nativeTempPath, { recursive: true }); } catch (_) {}
  return _nativeTempPath;
}

function writeHostScript(parentPid) {
  const scriptPath = path.join(ensureNativeTempPath(), 'stellaflix-job-host-' + process.pid + '-' + Date.now() + '.ps1');
  fs.writeFileSync(scriptPath, HOST_SCRIPT_LINES.join('\r\n'), 'utf8');
  return scriptPath;
}

function handleHostExit(code) {
  for (const p of _pending.values()) {
    clearTimeout(p.timer);
    p.reject(new Error('job host exited (code ' + code + ')'));
  }
  _pending.clear();
  _host = null;
  _hostStartPromise = null;
}

function startHost() {
  if (_hostStartPromise) return _hostStartPromise;
  _hostStartPromise = new Promise((resolve, reject) => {
    const scriptPath = writeHostScript(process.pid);
    let settled = false;
    let stderrTail = '';
    let stdoutBuffer = '';
    let spawnTimer = null;

    const child = spawn('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath,
      '-ParentPid', String(process.pid),
    ], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        TEMP: ensureNativeTempPath(),
        TMP: ensureNativeTempPath(),
        STELLAFLIX_NATIVE_TEMP_DIR: ensureNativeTempPath(),
      },
    });
    _host = child;

    spawnTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill(); } catch (_) {}
      try { fs.unlinkSync(scriptPath); } catch (_) {}
      _host = null;
      _hostStartPromise = null;
      reject(new Error('job host spawn timeout'));
    }, HOST_SPAWN_TIMEOUT_MS);

    child.stdout.on('data', (chunk) => {
      stdoutBuffer += chunk.toString('utf8').replace(/^\uFEFF/, '');
      let idx;
      while ((idx = stdoutBuffer.indexOf('\n')) >= 0) {
        const line = stdoutBuffer.slice(0, idx).trim();
        stdoutBuffer = stdoutBuffer.slice(idx + 1);
        if (!line) continue;
        let msg = null;
        try { msg = JSON.parse(line); } catch (_) { continue; }
        if (msg && typeof msg.id === 'string' && _pending.has(msg.id)) {
          const p = _pending.get(msg.id);
          _pending.delete(msg.id);
          clearTimeout(p.timer);
          if (msg.ok) p.resolve(msg);
          else p.reject(new Error(msg.error || 'job host rpc failed'));
        }
      }
    });
    child.stderr.on('data', (chunk) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-400);
    });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(spawnTimer);
      try { fs.unlinkSync(scriptPath); } catch (_) {}
      _host = null;
      _hostStartPromise = null;
      reject(err);
    });
    child.on('exit', (code) => {
      clearTimeout(spawnTimer);
      try { fs.unlinkSync(scriptPath); } catch (_) {}
      if (!settled) {
        settled = true;
        _host = null;
        _hostStartPromise = null;
        reject(new Error('job host exited during startup (code ' + code + '): ' + stderrTail));
        return;
      }
      handleHostExit(code);
    });

    // host 就绪信号：以一次 ping 探活；失败按启动失败处理
    rpc('ping', {}, HOST_SPAWN_TIMEOUT_MS).then(() => {
      if (settled) return;
      settled = true;
      clearTimeout(spawnTimer);
      resolve(child);
    }).catch((err) => {
      if (settled) return;
      settled = true;
      clearTimeout(spawnTimer);
      try { child.kill(); } catch (_) {}
      _host = null;
      _hostStartPromise = null;
      reject(err);
    });
  });
  return _hostStartPromise;
}

function rpc(method, payload, timeoutMs) {
  if (!_host && !_hostStartPromise) {
    // 懒启动：rpc 本身不负责启动，assign 会先 startHost
    return Promise.reject(new Error('job host not started'));
  }
  const id = 'r' + (++_seq);
  const wait = timeoutMs || HOST_STDIN_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      _pending.delete(id);
      reject(new Error('job host rpc timeout: ' + method));
    }, wait);
    _pending.set(id, { resolve, reject, timer });
    try {
      _host.stdin.write(JSON.stringify(Object.assign({ id, method }, payload)) + '\n');
    } catch (e) {
      _pending.delete(id);
      clearTimeout(timer);
      reject(e);
    }
  });
}

function isSupported() {
  return AVAILABLE;
}

/**
 * 把一个外部子进程纳入 KILL_ON_JOB_CLOSE 托管。
 * 幂等：同一 pid 重复调用返回 duplicate:true。
 * 失败只向上返回错误对象，是否降级由调用方决定（调用方应记日志，不阻断主流程）。
 */
function assign(pid) {
  const target = Number(pid);
  if (!AVAILABLE) {
    return Promise.resolve({ ok: false, unsupported: true, error: 'job object disabled or non-Windows' });
  }
  if (!Number.isFinite(target) || target <= 0) {
    return Promise.resolve({ ok: false, error: 'invalid pid: ' + pid });
  }
  return startHost()
    .then(() => rpc('assign', { pid: Math.round(target) }))
    .then((msg) => ({ ok: true, pid: Math.round(target), duplicate: !!msg.duplicate }))
    .catch((error) => ({ ok: false, pid: Math.round(target), error: String(error && error.message || error) }));
}

/** 主动关闭全部 Job 并结束 host（正常退出路径可选调用）。 */
function closeAll() {
  if (!_host && !_hostStartPromise) return Promise.resolve({ ok: true, alreadyClosed: true });
  return startHost()
    .then(() => rpc('close', {}, HOST_STDIN_TIMEOUT_MS))
    .then(() => ({ ok: true }))
    .catch((error) => ({ ok: false, error: String(error && error.message || error) }));
}

/** 调试/审计：当前 host 是否存活、已托管的 pid 列表。 */
function status() {
  return startHost()
    .then(() => rpc('ping', {}))
    .then((msg) => ({ ok: true, hostAlive: true, managedPids: Array.isArray(msg.jobs) ? msg.jobs.map(Number) : [] }))
    .catch((error) => ({ ok: false, hostAlive: false, error: String(error && error.message || error) }));
}

module.exports = {
  AVAILABLE,
  isSupported,
  setNativeTempPath,
  assign,
  closeAll,
  status,
};
