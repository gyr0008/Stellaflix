// Batch 6B —— P1 探针：mpv `--wid` 嵌入 + IPC 驱动（硬解/音频/字幕/seek）。
//
// 嵌入方式与生产（desktop/mpv-controller.js）等价：给 mpv 一个本应用拥有的 HWND。
// 生产用的是 Electron BrowserWindow 的 HWND；这里用 Tauri 无 WebView 的原生 Window。
// 属性读取全部走 mpv 官方 JSON IPC（命名管道），不做猜测性推断。
//
// IPC 实现要点（真机踩坑记录，见 BATCH6B-REPORT.md「发现的新问题」）：
// 1. **同一个同步句柄上不能并发读/写**：早期实现用「读线程 + 写句柄」两条路，
//    Windows 会把它们序列化到同一个 pipe 实例上 —— 读线程挂起的阻塞 ReadFile
//    会让后续 WriteFile 无限阻塞，表现为 mpv IPC 在第一条命令后彻底停摆
//    （mpv 自身仍在正常播放，外部客户端也正常）。改为**单 IPC 线程串行「写→读」**。
// 2. 写管道**不能调用 `flush()`**：Windows 上对命名管道句柄 `FlushFileBuffers`
//    会一直等到 mpv 把缓冲读走，mpv 忙时会把调用线程无限阻塞。
// 3. IPC 线程只负责管道 I/O，主线程（Tauri 事件循环）通过 channel + 超时等待，
//    管道异常时应用其余 IPC 命令（poc_probe_state 等）不受影响。

use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use windows_sys::Win32::System::Threading::GetCurrentProcessId;

struct Request {
    line: String,
    rid: u64,
    reply: mpsc::Sender<serde_json::Value>,
    /// 主线程已超时放弃：IPC 线程写之前检查，避免「超时命令延迟生效」与后续命令状态错位。
    cancelled: Arc<AtomicBool>,
}

pub struct MpvState {
    child: Child,
    pub hwnd: isize,
    pub pid: u32,
    tx: mpsc::Sender<Request>,
    next_request_id: AtomicU64,
    ipc_stop: Arc<AtomicBool>,
}

static MPV: Mutex<Option<MpvState>> = Mutex::new(None);
// 管道名唯一化：同名残留实例会让我们连到旧 mpv（命令打到旧窗口），
// 或让新实例因重名建不起 IPC。
static PIPE_SEQ: AtomicU64 = AtomicU64::new(0);

fn log_pipe(tag: &'static str, pipe: impl std::io::Read + Send + 'static) {
    let mut reader = BufReader::new(pipe);
    let mut line = String::new();
    while let Ok(n) = reader.read_line(&mut line) {
        if n == 0 {
            break;
        }
        eprintln!("[mpv:{tag}] {}", line.trim());
        line.clear();
    }
}

fn take_mpv() -> Result<MpvState, String> {
    MPV.lock()
        .map_err(|e| e.to_string())?
        .take()
        .ok_or_else(|| "MPV_NOT_RUNNING".to_string())
}

/// 启动 mpv 并建立 IPC。`hwnd` 是宿主窗口（无 WebView 的原生窗口）。
pub fn start(mpv_exe: &str, media: &str, subs: Option<&str>, hwnd: isize) -> Result<serde_json::Value, String> {
    let mut guard = MPV.lock().map_err(|e| e.to_string())?;
    if guard.is_some() {
        return Err("MPV_ALREADY_RUNNING".to_string());
    }
    let seq = PIPE_SEQ.fetch_add(1, Ordering::SeqCst);
    let pipe_name = format!("b6b-mpv-{}-{seq}", unsafe { GetCurrentProcessId() });
    let pipe_path = format!(r"\\.\pipe\{pipe_name}");

    let mut args: Vec<String> = vec![
        "--no-config".into(),
        format!("--wid={hwnd}"),
        format!("--input-ipc-server={pipe_path}"),
        "--hwdec=auto".into(),
        "--loop=inf".into(),
        "--volume=15".into(),
        "--idle=no".into(),
        media.to_string(),
    ];
    if let Some(s) = subs {
        args.push(format!("--sub-files={s}"));
        args.push("--sid=auto".into());
    }
    let mut child = Command::new(mpv_exe)
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("MPV_SPAWN_FAILED: {e}"))?;
    let pid = child.id();
    // 把 mpv 自己的日志接到应用 stderr，便于真机定位（探针需要观测 VO/hwdec 行为）。
    if let Some(pipe) = child.stdout.take() {
        std::thread::spawn(move || log_pipe("out", pipe));
    }
    if let Some(pipe) = child.stderr.take() {
        std::thread::spawn(move || log_pipe("err", pipe));
    }
    eprintln!("[b6b-mpv] spawned pid={pid} hwnd={hwnd}");

    // mpv 启动后需要一点时间才会创建管道，轮询重试（最多 5s）。
    let mut last_err = None;
    let mut handle = None;
    for _ in 0..50 {
        match std::fs::OpenOptions::new().read(true).write(true).open(&pipe_path) {
            Ok(h) => {
                handle = Some(h);
                break;
            }
            Err(e) => {
                last_err = Some(e);
                std::thread::sleep(Duration::from_millis(100));
            }
        }
    }
    // 连接失败必须回收已 spawn 的子进程：Rust 的 Child drop 不会终止进程，
    // 漏一个 mpv 就会在后台一直占着 --wid 宿主窗口。
    let file = match handle {
        Some(h) => h,
        None => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!(
                "MPV_PIPE_CONNECT_FAILED: {}",
                last_err.map(|e| e.to_string()).unwrap_or_else(|| "timeout".into())
            ));
        }
    };
    eprintln!("[b6b-mpv] pipe connected: {pipe_path}");

    // 单 IPC 线程：串行「写命令 → 读到匹配 request_id 的应答」。
    let (tx, rx) = mpsc::channel::<Request>();
    let ipc_stop = Arc::new(AtomicBool::new(false));
    {
        let stop = Arc::clone(&ipc_stop);
        std::thread::spawn(move || {
            // 写用独立克隆句柄，读用 BufReader；同一线程内串行，无并发读写。
            let mut writer = match file.try_clone() {
                Ok(w) => w,
                Err(e) => {
                    eprintln!("[b6b-mpv] pipe clone failed: {e}");
                    return;
                }
            };
            let mut reader = BufReader::new(file);
            let mut discard: VecDeque<serde_json::Value> = VecDeque::new();
            while let Ok(req) = rx.recv() {
                if stop.load(Ordering::Relaxed) {
                    break;
                }
                if req.cancelled.load(Ordering::SeqCst) {
                    eprintln!("[b6b-mpv] skip cancelled rid={}", req.rid);
                    continue;
                }
                let started = std::time::Instant::now();
                if let Err(e) = writer.write_all(req.line.as_bytes()) {
                    let _ = req.reply.send(serde_json::json!({ "error": format!("write_failed: {e}") }));
                    continue;
                }
                let mut matched: Option<serde_json::Value> = None;
                // 依次读取直到出现本请求的应答；期间的事件/其它条目丢弃。
                while matched.is_none() {
                    let mut line = String::new();
                    match reader.read_line(&mut line) {
                        Ok(0) => break,
                        Ok(_) => {
                            if let Ok(v) = serde_json::from_str::<serde_json::Value>(line.trim()) {
                                if v.get("request_id").and_then(|x| x.as_u64()) == Some(req.rid) {
                                    matched = Some(v);
                                } else {
                                    discard.push_back(v);
                                }
                            }
                        }
                        Err(_) => break,
                    }
                }
                let elapsed = started.elapsed();
                eprintln!(
                    "[b6b-mpv] ipc roundtrip rid={} {:?}",
                    req.rid, elapsed
                );
                let _ = discard.drain(..);
                let payload = matched.unwrap_or_else(|| serde_json::json!({ "error": "EOF_OR_NO_REPLY" }));
                let _ = req.reply.send(payload);
            }
            eprintln!("[b6b-mpv] ipc thread exit");
        });
    }

    *guard = Some(MpvState {
        child,
        hwnd,
        pid,
        tx,
        next_request_id: AtomicU64::new(1),
        ipc_stop,
    });
    Ok(serde_json::json!({
        "started": true,
        "pid": pid,
        "pipe": pipe_path,
        "hwnd": hwnd,
        "args": args,
    }))
}

/// 向 mpv 发送一条命令并等待应答（按 request_id 匹配，主线程带超时）。
pub fn command(mut cmd: serde_json::Value, timeout_ms: u64) -> Result<serde_json::Value, String> {
    let (tx, rid) = {
        let guard = MPV.lock().map_err(|e| e.to_string())?;
        let state = guard
            .as_ref()
            .ok_or_else(|| "MPV_NOT_RUNNING".to_string())?;
        let rid = state.next_request_id.fetch_add(1, Ordering::SeqCst);
        // 无条件覆盖调用方传入的 request_id：IPC 线程只按自增 rid 匹配，
        // 若写进去的是外部 id，线程会一直读到自己永远等不到的应答而楔死。
        if let Some(obj) = cmd.as_object_mut() {
            obj.insert("request_id".into(), serde_json::json!(rid));
        }
        (state.tx.clone(), rid)
    };
    let (reply_tx, reply_rx) = mpsc::channel::<serde_json::Value>();
    let cancelled = Arc::new(AtomicBool::new(false));
    tx.send(Request {
        line: format!("{cmd}\n"),
        rid,
        reply: reply_tx,
        cancelled: Arc::clone(&cancelled),
    })
    .map_err(|_| "MPV_WRITE_FAILED: ipc thread gone".to_string())?;
    match reply_rx.recv_timeout(Duration::from_millis(timeout_ms)) {
        Ok(v) => Ok(v),
        Err(mpsc::RecvTimeoutError::Timeout) => {
            cancelled.store(true, Ordering::SeqCst);
            Err("MPV_IPC_TIMEOUT".to_string())
        }
        Err(mpsc::RecvTimeoutError::Disconnected) => Err("MPV_IPC_DISCONNECTED".to_string()),
    }
}

/// 停止 mpv：先温和 quit（带 rid 等应答），再给一段退出窗口，最后兜底 kill。
pub fn stop() -> Result<serde_json::Value, String> {
    let mut state = take_mpv()?;
    let rid = state.next_request_id.fetch_add(1, Ordering::SeqCst);
    let (reply_tx, reply_rx) = mpsc::channel();
    let _ = state.tx.send(Request {
        line: format!("{{\"command\":[\"quit\"],\"request_id\":{rid}}}\n"),
        rid,
        reply: reply_tx,
        cancelled: Arc::new(AtomicBool::new(false)),
    });
    // quit 的应答可能不来（mpv 忽略 quit），等 1.5s 就进入兜底。
    let _ = reply_rx.recv_timeout(Duration::from_millis(1500));
    state.ipc_stop.store(true, Ordering::SeqCst);
    let mut exit = state.child.try_wait().ok().flatten();
    for _ in 0..20 {
        if exit.is_some() {
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
        exit = state.child.try_wait().ok().flatten();
    }
    if exit.is_none() {
        let _ = state.child.kill();
        let _ = state.child.wait();
    }
    eprintln!("[b6b-mpv] stopped pid={} exit={:?}", state.pid, exit);
    Ok(serde_json::json!({
        "stopped": true,
        "pid": state.pid,
        "hwnd": state.hwnd,
        "exitCode": exit.map(|s| s.code()).flatten(),
    }))
}

/// 供应用退出路径调用：确保 mpv 不残留。
pub fn shutdown_on_exit() {
    if MPV.lock().map(|g| g.is_some()).unwrap_or(false) {
        let _ = stop();
    }
}
