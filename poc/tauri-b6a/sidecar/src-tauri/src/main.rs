// Stellaflix Tauri PoC —— sidecar 变体（Batch 6A，独立实验，不接生产）。
// 与 rust-host 的唯一区别：HTTP 服务（静态资源 + /api/*）由 Node sidecar 提供，
// 即复用仓库现有 server.js；窗口、对话框、配置、文件范围读取仍由 Rust 壳提供。
//
// 本文件不修改仓库任何生产代码，只在 poc/ 下新增。

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde::Serialize;
use tauri::{Manager, RunEvent, WebviewWindowBuilder, WebviewUrl};

const POC_LOCAL_FILE_TOKEN: &str = "poc-local-file-token";
const BRIDGE_MAX_BYTES: u64 = 8 * 1024 * 1024;
const BASE64_CHUNK: usize = 32 * 1024;
const BRIDGE_SCRIPT: &str = include_str!("../../../shared/poc-bridge.js");

struct AppState {
    port: u16,
    config_path: PathBuf,
    music_roots: Vec<String>,
}

struct SidecarChild(Mutex<Option<Child>>);

#[derive(Serialize)]
struct RangeRead {
    ok: bool,
    base64_chunks: Vec<String>,
    byte_length: u64,
}

#[derive(Serialize)]
struct WindowStatePayload {
    minimized: bool,
    maximized: bool,
    fullscreen: bool,
}

struct SidecarConfig {
    server_script: PathBuf,
    target_server: PathBuf,
    qa_user_data: PathBuf,
    drpy_disabled_dir: PathBuf,
    node_bin: String,
    music_roots: Vec<String>,
    port: u16,
}

fn main() {
    let port = std::env::var("POC_PORT")
        .ok()
        .and_then(|v| v.parse::<u16>().ok())
        .unwrap_or(3000);
    let repo_root = PathBuf::from(env!("POC_REPO_ROOT"));
    let music_roots = std::env::var("POC_MUSIC_ROOTS")
        .unwrap_or_else(|_| "C:/Users/Administrator/Music".to_string())
        .split(';')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>();
    let sidecar_script = std::env::var("POC_SIDECAR_SCRIPT")
        .map(PathBuf::from)
        .unwrap_or_else(|_| {
            PathBuf::from(env!("POC_REPO_ROOT"))
                .join("poc/tauri-b6a/sidecar/poc-server.js")
        });
    let target_server = std::env::var("POC_TARGET_SERVER")
        .map(PathBuf::from)
        .unwrap_or_else(|_| repo_root.join("server.js"));
    let qa_user_data = std::env::var("POC_QA_USER_DATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from(env!("POC_QA_USER_DATA")));
    let node_bin = std::env::var("POC_NODE_BIN").unwrap_or_else(|_| "node".to_string());

    tauri::Builder::default()
        .manage(SidecarChild(Mutex::new(None)))
        .setup(move |app| {
            let data_dir = app.path().app_data_dir()?.join("stellaflix-poc");
            std::fs::create_dir_all(&data_dir)?;
            std::fs::create_dir_all(&qa_user_data)?;
            // drpy-lite 是可选组件：PoC 只验本地媒体链路，把 lite 目录指向空目录，
            // 让 desktop/drpy-sidecar.js 走「未安装」分支（state=error、不 spawn、不重启），
            // 避免它往 WebView 侧挂无关子进程与端口。
            let drpy_disabled_dir = qa_user_data.join("drpy-lite-disabled");
            std::fs::create_dir_all(&drpy_disabled_dir)?;
            app.manage(AppState {
                port,
                config_path: data_dir.join("poc-config.json"),
                music_roots: music_roots.clone(),
            });

            let config = SidecarConfig {
                server_script: sidecar_script,
                target_server,
                qa_user_data,
                drpy_disabled_dir,
                node_bin,
                music_roots,
                port,
            };
            let child = spawn_node_sidecar(&config)?;
            if let Ok(mut guard) = app.state::<SidecarChild>().0.lock() {
                *guard = Some(child);
            }

            // 窗口 URL 是远程 http(s)，WebView 只导航一次：必须等 sidecar 端口真正可接受
            // 连接后再建窗口，否则首次导航失败会停在错误页 / about:blank。
            wait_for_port(port, PORT_READY_TIMEOUT_MS)?;

            let url = format!("http://127.0.0.1:{port}/");
            let window = WebviewWindowBuilder::new(
                app,
                "main",
                WebviewUrl::External(url.parse().expect("poc url")),
            )
            .title("Stellaflix PoC (sidecar)")
            .inner_size(1600.0, 900.0)
            .resizable(true)
            .focused(true)
            .initialization_script(BRIDGE_SCRIPT)
            .build()?;
            let _ = window;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            poc_app_version,
            poc_app_restart,
            poc_pick_folder,
            poc_pick_audio_files,
            poc_config_read,
            poc_config_write,
            poc_window_control,
            poc_window_get_state,
            poc_local_file_url,
            poc_read_file_range,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            if matches!(event, RunEvent::Exit) {
                if let Ok(mut guard) = app.state::<SidecarChild>().0.lock() {
                    if let Some(mut child) = guard.take() {
                        kill_child_tree(&mut child);
                        let _ = child.wait();
                    }
                }
            }
        });
}

const PORT_READY_TIMEOUT_MS: u64 = 15_000;

// 轮询 127.0.0.1:port 直到能建立 TCP 连接。sidecar 首次冷启动约 0.5-2s，
// 期间窗口若已加载远程 URL 就会导航失败。
fn wait_for_port(port: u16, timeout_ms: u64) -> Result<(), String> {
    let deadline = std::time::Instant::now() + std::time::Duration::from_millis(timeout_ms);
    let addr = format!("127.0.0.1:{port}");
    while std::time::Instant::now() < deadline {
        if std::net::TcpStream::connect_timeout(
            &addr.parse().map_err(|e| format!("bad addr {addr}: {e}"))?,
            std::time::Duration::from_millis(400),
        )
        .is_ok()
        {
            return Ok(());
        }
        std::thread::sleep(std::time::Duration::from_millis(150));
    }
    Err(format!(
        "sidecar 端口 {port} 在 {timeout_ms}ms 内未就绪；node stderr 已继承到启动控制台"
    ))
}

// Windows 上 Child::kill 只杀 node 本身，孙进程（若 sidecar 将来再拉子进程）会变孤儿。
// PoC 用 taskkill /T 收整棵进程树；失败时退回 Child::kill。
fn kill_child_tree(child: &mut Child) {
    let pid = child.id();
    let _ = Command::new("taskkill")
        .args(["/F", "/T", "/PID", &pid.to_string()])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    let _ = child.kill();
}

fn spawn_node_sidecar(config: &SidecarConfig) -> Result<Child, String> {
    let mut cmd = Command::new(&config.node_bin);
    cmd.arg(&config.server_script)
        .env("PORT", config.port.to_string())
        .env("STELLAFLIX_LOCAL_FILE_TOKEN", POC_LOCAL_FILE_TOKEN)
        .env("STELLAFLIX_USER_DATA", &config.qa_user_data)
        .env("POC_TARGET_SERVER", &config.target_server)
        .env("POC_MUSIC_ROOTS", config.music_roots.join(";"))
        .env("DRPY_LITE_DIR", &config.drpy_disabled_dir)
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit());
    cmd.spawn()
        .map_err(|e| format!("spawn node sidecar failed: {e}"))
}

#[tauri::command]
fn poc_app_version() -> String {
    "0.1.0-poc".to_string()
}

#[tauri::command]
fn poc_app_restart(app: tauri::AppHandle) -> Result<(), String> {
    tauri::process::restart(&app.env());
}

#[tauri::command]
fn poc_pick_folder() -> Option<String> {
    rfd::FileDialog::new()
        .pick_folder()
        .map(|p| p.to_string_lossy().to_string())
}

#[tauri::command]
fn poc_pick_audio_files(mode: Option<String>) -> Option<Vec<String>> {
    let mut dialog = rfd::FileDialog::new();
    match mode.as_deref() {
        Some("video") => {
            dialog = dialog.add_filter("视频", &["mp4", "mkv", "mov", "webm", "avi", "flv"]);
        }
        Some("image") => {
            dialog = dialog.add_filter("图片", &["png", "jpg", "jpeg", "webp", "gif"]);
        }
        _ => {
            dialog = dialog.add_filter("音频", &["flac", "mp3", "wav", "m4a", "ogg", "aac", "opus"]);
        }
    }
    dialog
        .pick_files()
        .map(|files| files.iter().map(|p| p.to_string_lossy().to_string()).collect())
}

#[tauri::command]
fn poc_config_read(state: tauri::State<AppState>, key: String) -> Option<String> {
    let raw = std::fs::read_to_string(&state.config_path).ok()?;
    let value: serde_json::Value = serde_json::from_str(&raw).ok()?;
    value.get(&key).map(|v| match v {
        serde_json::Value::String(s) => s.clone(),
        other => other.to_string(),
    })
}

#[tauri::command]
fn poc_config_write(state: tauri::State<AppState>, key: String, value: String) -> bool {
    let mut root: serde_json::Value = std::fs::read_to_string(&state.config_path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_else(|| serde_json::json!({}));
    if !root.is_object() {
        root = serde_json::json!({});
    }
    root[key] = serde_json::Value::String(value);
    let serialized = serde_json::to_string(&root).unwrap_or_default();
    std::fs::write(&state.config_path, serialized).is_ok()
}

#[tauri::command]
fn poc_window_control(app: tauri::AppHandle, action: String) -> bool {
    let Some(window) = app.get_webview_window("main") else {
        return false;
    };
    match action.as_str() {
        "minimize" => window.minimize().is_ok(),
        "restore" => window.unminimize().is_ok(),
        "toggleMaximize" => {
            if window.is_maximized().unwrap_or(false) {
                window.unmaximize().is_ok()
            } else {
                window.maximize().is_ok()
            }
        }
        "maximize" => window.maximize().is_ok(),
        "unmaximize" => window.unmaximize().is_ok(),
        "toggleFullscreen" => {
            let current = window.is_fullscreen().unwrap_or(false);
            window.set_fullscreen(!current).is_ok()
        }
        "fullscreen" => window.set_fullscreen(true).is_ok(),
        "exitFullscreen" => window.set_fullscreen(false).is_ok(),
        "close" => {
            let _ = window.close();
            true
        }
        _ => false,
    }
}

#[tauri::command]
fn poc_window_get_state(app: tauri::AppHandle) -> WindowStatePayload {
    let Some(window) = app.get_webview_window("main") else {
        return WindowStatePayload { minimized: false, maximized: false, fullscreen: false };
    };
    WindowStatePayload {
        minimized: window.is_minimized().unwrap_or(false),
        maximized: window.is_maximized().unwrap_or(false),
        fullscreen: window.is_fullscreen().unwrap_or(false),
    }
}

#[tauri::command]
fn poc_local_file_url(state: tauri::State<AppState>, path: String) -> String {
    format!(
        "http://127.0.0.1:{}/api/local-file?token={}&path={}",
        state.port,
        POC_LOCAL_FILE_TOKEN,
        percent_encode(&path)
    )
}

#[tauri::command]
fn poc_read_file_range(
    state: tauri::State<AppState>,
    path: String,
    start: u64,
    end: Option<u64>,
) -> RangeRead {
    let target = PathBuf::from(&path);
    if !authorized(&state.music_roots, &target) {
        return RangeRead { ok: false, base64_chunks: vec![], byte_length: 0 };
    }
    // 先取长度再 seek 读切片：整文件读会让大 FLAC 出现「文件大小 ×2」的瞬时峰值
    // （桥接层还要再 base64），与全进程内存口径直接相关。
    let Ok(meta) = std::fs::metadata(&target) else {
        return RangeRead { ok: false, base64_chunks: vec![], byte_length: 0 };
    };
    let total = meta.len();
    if total == 0 || start >= total {
        return RangeRead { ok: true, base64_chunks: vec![], byte_length: 0 };
    }
    let last = total - 1;
    let stop = end.unwrap_or(last).min(last).max(start);
    let want = stop - start + 1;
    if want > BRIDGE_MAX_BYTES {
        return RangeRead { ok: false, base64_chunks: vec![], byte_length: 0 };
    }
    let Ok(mut file) = std::fs::File::open(&target) else {
        return RangeRead { ok: false, base64_chunks: vec![], byte_length: 0 };
    };
    if std::io::Seek::seek(&mut file, std::io::SeekFrom::Start(start)).is_err() {
        return RangeRead { ok: false, base64_chunks: vec![], byte_length: 0 };
    }
    let mut buf = vec![0u8; want as usize];
    if std::io::Read::read_exact(&mut file, &mut buf).is_err() {
        return RangeRead { ok: false, base64_chunks: vec![], byte_length: 0 };
    }
    let chunks: Vec<String> = buf
        .chunks(BASE64_CHUNK)
        .map(|chunk| BASE64.encode(chunk))
        .collect();
    RangeRead { ok: true, base64_chunks: chunks, byte_length: buf.len() as u64 }
}

fn authorized(roots: &[String], target: &Path) -> bool {
    if roots.is_empty() {
        return false;
    }
    let normalized = normalize(target);
    roots
        .iter()
        .any(|root| normalized.starts_with(&normalize(Path::new(root))))
}

/// 组件级归一化：折叠 `.` / `..`，并统一大小写与分隔符。
/// 关键：必须用 `Path::starts_with` 做组件级前缀比较，字符串前缀比较会让
/// `C:\…\Music` 误命中 `C:\…\Music2`。
fn normalize(path: &Path) -> PathBuf {
    use std::path::Component;
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::ParentDir => {
                out.pop();
            }
            Component::CurDir => {}
            Component::Normal(seg) => out.push(seg.to_string_lossy().to_lowercase()),
            // 盘符 / 根也统一小写，避免 `C:` 与 `c:` 被判成不同根
            other => out.push(other.as_os_str().to_string_lossy().to_lowercase()),
        }
    }
    out
}

fn percent_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.as_bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*byte as char)
            }
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}
