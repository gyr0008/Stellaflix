// Batch 6B —— P7 探针：外部进程启动、监控与退出回收。
//
// 生产语义（qBittorrent）：随主应用启动的第三方长驻进程必须在应用退出时被回收。
// 本探针用 Windows Job Object（JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE）实现「宿主一死，
// 子进程必死」的 OS 级保证——比 taskkill 树杀更接近生产要求（不依赖父进程优雅退出）。
//
// qBittorrent 本机未安装：kind=qbittorrent 时按 POC_QBIT_EXE 环境变量探测，
// 未提供/不存在则返回明确失败；substitute 用 ping.exe 长跑模拟长驻进程。

use std::os::windows::io::AsRawHandle;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;

use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, STILL_ACTIVE};

use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, SetInformationJobObject,
    JobObjectExtendedLimitInformation, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Threading::{
    GetCurrentProcess, GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
};

struct ProcState {
    job: isize,
    children: Vec<Child>,
    spawned_kinds: Vec<(String, u32)>,
}

static PROCS: Mutex<Option<ProcState>> = Mutex::new(None);

fn ensure_job() -> Result<isize, String> {
    let mut guard = PROCS.lock().expect("procs mutex");
    if let Some(state) = guard.as_ref() {
        return Ok(state.job);
    }
    // 三步都必须校验：任一失败都会让 Job 退化成「没有 KILL_ON_JOB_CLOSE 的普通 Job」，
    // 那时子进程会被 assign 进去却依然报 assignedToJob:true，退出兜底静默失效。
    unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() {
            return Err(format!("JOB_CREATE_FAILED: win32={}", GetLastError()));
        }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const core::ffi::c_void,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        ) == 0
        {
            let err = GetLastError();
            CloseHandle(job);
            return Err(format!("JOB_SET_INFO_FAILED: win32={err}"));
        }
        // 把探针自身也挂进 Job：无论从哪条路径退出（崩溃/强杀），Job 句柄关闭都会连带回收子进程。
        if AssignProcessToJobObject(job, GetCurrentProcess()) == 0 {
            let err = GetLastError();
            CloseHandle(job);
            return Err(format!("JOB_ASSIGN_SELF_FAILED: win32={err}"));
        }
        let job = job as isize;
        *guard = Some(ProcState { job, children: Vec::new(), spawned_kinds: Vec::new() });
        Ok(job)
    }
}

fn pid_alive(pid: u32) -> bool {
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return false;
        }
        let mut code: u32 = 0;
        let _ = GetExitCodeProcess(handle, &mut code);
        CloseHandle(handle);
        code == STILL_ACTIVE as u32
    }
}

/// kind: "substitute"（ping.exe 长跑）| "qbittorrent"（POC_QBIT_EXE，本机未装则明确失败）。
pub fn spawn(kind: &str) -> Result<serde_json::Value, String> {
    let job = ensure_job()?;
    let mut guard = PROCS.lock().expect("procs mutex");
    let state = guard.as_mut().expect("state ensured");

    let (label, mut child) = match kind {
        "substitute" => {
            let child = Command::new("ping.exe")
                .args(["-n", "600", "-w", "1000", "127.0.0.1"])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| format!("SUBSTITUTE_SPAWN_FAILED: {e}"))?;
            ("ping.exe", child)
        }
        "qbittorrent" => {
            let exe = std::env::var("POC_QBIT_EXE").unwrap_or_default();
            if exe.is_empty() {
                return Err("QBITTORRENT_NOT_CONFIGURED".to_string());
            }
            let path = std::path::PathBuf::from(&exe);
            if !path.is_file() {
                return Err("QBITTORRENT_NOT_FOUND".to_string());
            }
            let child = Command::new(&path)
                .args(["--webui-port=0", "--no-save-options"])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| format!("QBITTORRENT_SPAWN_FAILED: {e}"))?;
            ("qBittorrent", child)
        }
        other => return Err(format!("UNKNOWN_PROC_KIND: {other}")),
    };

    unsafe {
        let ok = AssignProcessToJobObject(job as _, child.as_raw_handle() as _);
        if ok == 0 {
            let _ = child.kill();
            return Err("JOB_ASSIGN_FAILED".to_string());
        }
    }
    let pid = child.id();
    state.children.push(child);
    state.spawned_kinds.push((label.to_string(), pid));
    Ok(serde_json::json!({ "kind": kind, "label": label, "pid": pid, "assignedToJob": true }))
}

pub fn list() -> serde_json::Value {
    let guard = PROCS.lock().expect("procs mutex");
    let Some(state) = guard.as_ref() else {
        return serde_json::json!({ "job": false, "procs": [] });
    };
    let procs: Vec<serde_json::Value> = state
        .spawned_kinds
        .iter()
        .map(|(label, pid)| {
            serde_json::json!({ "label": label, "pid": pid, "alive": pid_alive(*pid) })
        })
        .collect();
    serde_json::json!({ "job": true, "procs": procs })
}

/// 主动回收全部子进程（返回每个 pid 的回收结果）。
pub fn kill_all() -> serde_json::Value {
    let mut guard = PROCS.lock().expect("procs mutex");
    let Some(state) = guard.as_mut() else {
        return serde_json::json!({ "killed": [], "remaining": [] });
    };
    let mut killed = Vec::new();
    for child in state.children.iter_mut() {
        let pid = child.id();
        let _ = child.kill();
        let _ = child.wait();
        killed.push(serde_json::json!({ "pid": pid, "aliveAfter": pid_alive(pid) }));
    }
    state.children.clear();
    let remaining: Vec<(String, u32)> = state.spawned_kinds.drain(..).collect();
    let rem: Vec<serde_json::Value> = remaining
        .iter()
        .map(|(label, pid)| serde_json::json!({ "label": label, "pid": pid, "alive": pid_alive(*pid) }))
        .collect();
    serde_json::json!({ "killed": killed, "remaining": rem })
}

/// 应用退出路径：不依赖本函数也能被 Job 兜底回收；这是优雅路径。
pub fn shutdown_on_exit() {
    kill_all();
}
