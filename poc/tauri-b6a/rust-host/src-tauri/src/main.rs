// Stellaflix Tauri PoC —— rust-host 变体（Batch 6A，独立实验，不接生产）。
// 职责：
//   1) 启动 Rust 版本地 HTTP 服务（http.rs），承载真实页面 public/index.html；
//   2) 打开 1600x900 主窗口并注入 shared/poc-bridge.js；
//   3) 提供最小自定义桥命令（文件选择 / 配置读写 / 窗口控制 / 本地文件 URL / 版本）。
//
// 本文件不修改仓库任何生产代码，只在 poc/ 下新增。

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod http;

use std::path::{Path, PathBuf};

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde::Serialize;
use tauri::{Manager, WebviewWindowBuilder, WebviewUrl};

const POC_LOCAL_FILE_TOKEN: &str = "poc-local-file-token";
const BRIDGE_MAX_BYTES: u64 = 8 * 1024 * 1024;
const BASE64_CHUNK: usize = 32 * 1024;
const BRIDGE_SCRIPT: &str = include_str!("../../../shared/poc-bridge.js");

struct AppState {
    public_root: PathBuf,
    port: u16,
    config_path: PathBuf,
    music_roots: Vec<String>,
}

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

fn main() {
    let port = std::env::var("POC_PORT")
        .ok()
        .and_then(|v| v.parse::<u16>().ok())
        .unwrap_or(3000);
    let public_root = std::env::var("POC_PUBLIC_ROOT")
        .unwrap_or_else(|_| env!("POC_PUBLIC_ROOT").to_string());
    let music_roots = std::env::var("POC_MUSIC_ROOTS")
        .unwrap_or_else(|_| "C:/Users/Administrator/Music".to_string())
        .split(';')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>();

    tauri::Builder::default()
        .setup(move |app| {
            let data_dir = app.path().app_data_dir()?.join("stellaflix-poc");
            std::fs::create_dir_all(&data_dir)?;
            app.manage(AppState {
                public_root: PathBuf::from(public_root),
                port,
                config_path: data_dir.join("poc-config.json"),
                music_roots,
            });

            let public_root = app.state::<AppState>().public_root.clone();
            let serve_port = app.state::<AppState>().port;
            std::thread::spawn(move || {
                if let Err(err) = http::serve(public_root, serve_port) {
                    eprintln!("[poc-http] {err}");
                }
            });

            let url = format!("http://127.0.0.1:{serve_port}/");
            let window = WebviewWindowBuilder::new(
                app,
                "main",
                WebviewUrl::External(url.parse().expect("poc url")),
            )
            .title("Stellaflix PoC (rust-host)")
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
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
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
