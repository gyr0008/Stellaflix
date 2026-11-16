// Stellaflix Tauri PoC —— Windows 原生可行性探针（Batch 6B，独立实验，不接生产）。
//
// 探针清单（与计划 Batch 6B 逐项对应）：
//   P1 mpv --wid 嵌入 + IPC（硬解/音频/字幕/seek）           → mpvprobe.rs
//   P2 无边框/透明窗口、托盘、全局热键、多窗口               → main.rs + winprobe.rs
//   P3 桌面歌词窗口与迷你播放器生命周期                      → main.rs + winprobe.rs
//   P4 WorkerW / DWM / HWND 重挂载                           → winprobe.rs
//   P5 本地 HTTP 服务、SQLite、文件授权与 Range              → http.rs + sqlprobe.rs
//   P6 更新链路与镜像回退（tauri-plugin-updater）            → updaterprobe.rs
//   P7 外部进程启动、监控与退出回收（Job Object）            → procprobe.rs
//
// 退出回收双保险：RunEvent::Exit 里优雅回收 + Job Object 的 KILL_ON_JOB_CLOSE 兜底。

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod http;
mod mpvprobe;
mod procprobe;
mod sqlprobe;
mod updaterprobe;
mod winprobe;

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

use tauri::{Manager, WebviewUrl, WebviewWindowBuilder, WindowBuilder};

const POC_LOCAL_FILE_TOKEN: &str = "poc-local-file-token";
const DEFAULT_HTTP_PORT: u16 = 3131;
const BRIDGE_SCRIPT: &str = include_str!("../../../shared/b6b-bridge.js");

// 全局热键 / 托盘命中计数：插件回调里拿不到 tauri::State，用静态原子计数最稳。
static HOTKEY_HITS: AtomicUsize = AtomicUsize::new(0);
static TRAY_MENU_HITS: AtomicUsize = AtomicUsize::new(0);
static TRAY_CLICK_HITS: AtomicUsize = AtomicUsize::new(0);
static EVENTS: Mutex<Vec<String>> = Mutex::new(Vec::new());

fn push_event(msg: String) {
    if let Ok(mut events) = EVENTS.lock() {
        // 有界：只留最近 200 条，探针日志不允许无限增长。
        if events.len() >= 200 {
            let drain = events.len() - 200 + 1;
            events.drain(0..drain);
        }
        events.push(msg);
    }
}

fn create_host_window(app: &tauri::AppHandle, label: &str, w: f64, h: f64) -> Result<tauri::Window, String> {
    // 无 WebView 的原生窗口：mpv 宿主 / 壁纸层宿主 / DWM 探针用。
    WindowBuilder::new(app, label)
        .title(label)
        .inner_size(w, h)
        .visible(false)
        .build()
        .map_err(|e| format!("WINDOW_BUILD_FAILED({label}): {e}"))
}

fn hwnd_of_plain(win: &tauri::Window) -> Result<isize, String> {
    let h = win.hwnd().map_err(|e| format!("HWND_FAILED: {e}"))?;
    Ok(h.0 as isize)
}

fn hwnd_of_webview(win: &tauri::WebviewWindow) -> Result<isize, String> {
    let h = win.hwnd().map_err(|e| format!("HWND_FAILED: {e}"))?;
    Ok(h.0 as isize)
}

// ── 探针状态 ──────────────────────────────────────────────────────────────

#[tauri::command]
fn poc_probe_state(app: tauri::AppHandle) -> serde_json::Value {
    let events = EVENTS.lock().map(|e| e.clone()).unwrap_or_default();
    // 热键注册状态：把插件视角的注册结果暴露出来，避免“注册失败但没人知道”。
    use tauri_plugin_global_shortcut::GlobalShortcutExt;
    let hotkey_registered = app
        .global_shortcut()
        .is_registered("CommandOrControl+Alt+Shift+F9");
    serde_json::json!({
        "hotkeyHits": HOTKEY_HITS.load(Ordering::SeqCst),
        "hotkeyRegistered": hotkey_registered,
        "trayMenuHits": TRAY_MENU_HITS.load(Ordering::SeqCst),
        "trayClickHits": TRAY_CLICK_HITS.load(Ordering::SeqCst),
        "pid": winprobe::current_pid(),
        "visibleWindows": winprobe::visible_windows_of_process()
            .into_iter()
            .map(|(hwnd, class)| serde_json::json!({ "hwnd": hwnd, "class": class }))
            .collect::<Vec<_>>(),
        "events": events,
    })
}

// ── P2：无边框/透明窗口、多窗口 ──────────────────────────────────────────

#[tauri::command]
async fn poc_p2_frameless_window(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    // async 命令：Windows 上同步 IPC 处理器里创建窗口会阻塞主事件循环造成死锁。
    let label = "frameless-probe";
    if let Some(old) = app.get_webview_window(label) {
        let _ = old.close();
        std::thread::sleep(std::time::Duration::from_millis(400));
    }
    let win = WebviewWindowBuilder::new(&app, label, WebviewUrl::App("frameless.html".into()))
        .title("frameless-probe")
        .inner_size(420.0, 300.0)
        .decorations(false)
        // Windows 上 shadow(true)（默认）的 undecorated-shadow 模式保留 WS_CAPTION 样式位、
        // 只靠 DWM 去掉视觉装饰；shadow(false) 才是真正的 WS_POPUP 无边框。
        .shadow(false)
        .transparent(true)
        .build()
        .map_err(|e| format!("FRAMELESS_BUILD_FAILED: {e}"))?;
    // tao 的装饰样式变更可能异步传播：显式再设一次，等 400ms 后读两次样式对比。
    win.set_decorations(false).map_err(|e| format!("SET_DECORATIONS_FAILED: {e}"))?;
    std::thread::sleep(std::time::Duration::from_millis(150));
    let hwnd = hwnd_of_webview(&win)?;
    // tao 在 Windows 上始终保留 WS_CAPTION 样式位（靠 WM_NCCALCSIZE 去非客户区），
    // 所以“无边框”的权威判据是 tao 的 is_decorated()（MARKER_DECORATIONS）。
    let decorated = win.is_decorated().unwrap_or(true);
    let inner = win.inner_size().map(|s| (s.width, s.height)).unwrap_or((0, 0));
    let outer = win.outer_size().map(|s| (s.width, s.height)).unwrap_or((0, 0));
    let styles_early = winprobe::window_styles(hwnd);
    std::thread::sleep(std::time::Duration::from_millis(300));
    let mut styles = winprobe::window_styles(hwnd);
    styles["label"] = serde_json::json!(label);
    styles["hwnd"] = serde_json::json!(hwnd);
    styles["isDecorated"] = serde_json::json!(decorated);
    styles["innerSize"] = serde_json::json!([inner.0, inner.1]);
    styles["outerSize"] = serde_json::json!([outer.0, outer.1]);
    styles["styleEarly"] = serde_json::json!(styles_early["style"]);
    Ok(styles)
}

#[tauri::command]
async fn poc_p2_frameless_close(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    let Some(win) = app.get_webview_window("frameless-probe") else {
        return Ok(serde_json::json!({ "closed": true, "alreadyGone": true }));
    };
    let hwnd = hwnd_of_webview(&win)?;
    // 错误打进 JSON 返回（而不是 Err）：探针要的是可观测的失败原因。
    let close_err = win.close().err().map(|e| e.to_string());
    std::thread::sleep(std::time::Duration::from_millis(600));
    Ok(serde_json::json!({ "closed": !winprobe::hwnd_valid(hwnd), "hwnd": hwnd, "closeErr": close_err }))
}

#[tauri::command]
async fn poc_p2_multi_windows(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    for (label, w, h) in [("extra-a", 300.0, 200.0), ("extra-b", 300.0, 200.0)] {
        if app.get_webview_window(label).is_none() {
            WebviewWindowBuilder::new(&app, label, WebviewUrl::App("blank.html".into()))
                .title(label)
                .inner_size(w, h)
                .build()
                .map_err(|e| format!("MULTI_BUILD_FAILED({label}): {e}"))?;
        }
    }
    std::thread::sleep(std::time::Duration::from_millis(120));
    let mut labels: Vec<String> = app.webview_windows().keys().cloned().collect();
    labels.sort();
    Ok(serde_json::json!({ "labels": labels }))
}

#[tauri::command]
async fn poc_p2_close_extra(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    for label in ["extra-a", "extra-b"] {
        if let Some(win) = app.get_webview_window(label) {
            let _ = win.close();
        }
    }
    std::thread::sleep(std::time::Duration::from_millis(200));
    let mut labels: Vec<String> = app.webview_windows().keys().cloned().collect();
    labels.sort();
    Ok(serde_json::json!({ "labels": labels }))
}

// ── P3：桌面歌词窗口与迷你播放器生命周期 ─────────────────────────────────

#[tauri::command]
async fn poc_p3_lyrics_show(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    let label = "desktop-lyrics";
    if let Some(old) = app.get_webview_window(label) {
        let _ = old.close();
        std::thread::sleep(std::time::Duration::from_millis(150));
    }
    let monitor = app.primary_monitor().map_err(|e| e.to_string())?.ok_or("NO_PRIMARY_MONITOR")?;
    let sw = monitor.size().width as f64;
    let sh = monitor.size().height as f64;
    let scale = monitor.scale_factor();
    let lw = 700.0_f64;
    let lh = 110.0_f64;
    let pos = monitor.position();
    let win = WebviewWindowBuilder::new(&app, label, WebviewUrl::App("lyrics.html".into()))
        .title("desktop-lyrics")
        .inner_size(lw, lh)
        // monitor.position()/size() 给的是物理像素，tao 的 position() 要逻辑坐标：
        // 偏移和显示器原点都要除 scale，否则缩放不是 100% 或副屏时窗口会偏。
        .position(pos.x as f64 / scale + (sw - lw) / 2.0 / scale, pos.y as f64 / scale + (sh - lh - 120.0) / scale)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .shadow(false)
        .focused(false)
        // Tauri 的 focused(false) 只控制初始焦点；WS_EX_NOACTIVATE 来自 tao 的 FOCUSABLE，
        // 需要 focusable(false) 才会置位。
        .focusable(false)
        .resizable(false)
        .build()
        .map_err(|e| format!("LYRICS_BUILD_FAILED: {e}"))?;
    // 桌面歌词的硬要求：鼠标穿透。Tauri 用 WS_EX_TRANSPARENT + WS_EX_LAYERED 实现。
    win.set_ignore_cursor_events(true).map_err(|e| format!("IGNORE_CURSOR_FAILED: {e}"))?;
    std::thread::sleep(std::time::Duration::from_millis(150));
    let hwnd = hwnd_of_webview(&win)?;
    let mut styles = winprobe::window_styles(hwnd);
    styles["label"] = serde_json::json!(label);
    styles["hwnd"] = serde_json::json!(hwnd);
    styles["ignoreCursorEvents"] = serde_json::json!(true);
    push_event("lyrics-shown".into());
    Ok(styles)
}

#[tauri::command]
async fn poc_p3_lyrics_close(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    // 生产语义（mini-player-runtime.js / 桌面歌词）：隐藏即销毁，不允许隐藏窗口常驻。
    let Some(win) = app.get_webview_window("desktop-lyrics") else {
        return Ok(serde_json::json!({ "closed": true, "alreadyGone": true }));
    };
    let hwnd = hwnd_of_webview(&win)?;
    win.close().map_err(|e| e.to_string())?;
    std::thread::sleep(std::time::Duration::from_millis(250));
    Ok(serde_json::json!({ "closed": !winprobe::hwnd_valid(hwnd), "hwnd": hwnd }))
}

#[tauri::command]
async fn poc_p3_mini_show(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    let label = "mini-player";
    if let Some(old) = app.get_webview_window(label) {
        let _ = old.close();
        std::thread::sleep(std::time::Duration::from_millis(150));
    }
    let win = WebviewWindowBuilder::new(&app, label, WebviewUrl::App("mini.html".into()))
        .title("mini-player")
        .inner_size(320.0, 180.0)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .shadow(false)
        .resizable(false)
        .build()
        .map_err(|e| format!("MINI_BUILD_FAILED: {e}"))?;
    std::thread::sleep(std::time::Duration::from_millis(120));
    let hwnd = hwnd_of_webview(&win)?;
    Ok(serde_json::json!({ "label": label, "hwnd": hwnd, "styles": winprobe::window_styles(hwnd) }))
}

#[tauri::command]
async fn poc_p3_mini_close(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    let Some(win) = app.get_webview_window("mini-player") else {
        return Ok(serde_json::json!({ "closed": true, "alreadyGone": true }));
    };
    let hwnd = hwnd_of_webview(&win)?;
    win.close().map_err(|e| e.to_string())?;
    std::thread::sleep(std::time::Duration::from_millis(250));
    Ok(serde_json::json!({ "closed": !winprobe::hwnd_valid(hwnd), "hwnd": hwnd }))
}

// ── P4：WorkerW 重挂载与 DWM ─────────────────────────────────────────────

#[tauri::command]
async fn poc_p4_workerw_mount(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    if app.get_window("wallpaper-host").is_none() {
        create_host_window(&app, "wallpaper-host", 400.0, 300.0)?;
    }
    let win = app.get_window("wallpaper-host").ok_or("HOST_WINDOW_MISSING")?;
    let hwnd = hwnd_of_plain(&win)?;
    let monitor = app.primary_monitor().map_err(|e| e.to_string())?.ok_or("NO_PRIMARY_MONITOR")?;
    let result = winprobe::mount_to_wallpaper(hwnd, monitor.size().width as i32, monitor.size().height as i32);
    Ok(serde_json::json!({ "hwnd": hwnd, "result": result }))
}

#[tauri::command]
async fn poc_p4_workerw_restore(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    let Some(win) = app.get_window("wallpaper-host") else {
        return Ok(serde_json::json!({ "unmounted": true, "alreadyGone": true }));
    };
    let hwnd = hwnd_of_plain(&win)?;
    let workerw = winprobe::locate_wallpaper_layer()["workerw"].as_i64().unwrap_or(0) as isize;
    let result = winprobe::unmount_from_wallpaper(hwnd, workerw);
    let _ = win.close();
    std::thread::sleep(std::time::Duration::from_millis(200));
    Ok(serde_json::json!({ "hwnd": hwnd, "result": result, "windowGone": !winprobe::hwnd_valid(hwnd) }))
}

#[tauri::command]
async fn poc_p4_dwm_probe(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    if app.get_window("dwm-probe").is_none() {
        create_host_window(&app, "dwm-probe", 200.0, 150.0)?;
    }
    let win = app.get_window("dwm-probe").ok_or("DWM_WINDOW_MISSING")?;
    let hwnd = hwnd_of_plain(&win)?;
    let dark = winprobe::dwm_dark_mode_roundtrip(hwnd);
    let cloak = winprobe::dwm_cloak_roundtrip(hwnd);
    let _ = win.close();
    std::thread::sleep(std::time::Duration::from_millis(150));
    Ok(serde_json::json!({ "hwnd": hwnd, "darkMode": dark, "cloak": cloak }))
}

// ── P1：mpv 嵌入 ─────────────────────────────────────────────────────────

// 窗口创建必须在主线程（async 命令），而 spawn mpv + 管道轮询最长 5s 是阻塞 I/O，
// 放到 spawn_blocking，避免占住 Tauri 命令线程池（同步命令会在那里跑）。
#[tauri::command]
async fn poc_p1_mpv_start(app: tauri::AppHandle, media: String, subs: Option<String>) -> Result<serde_json::Value, String> {
    let mpv_exe = std::env::var("POC_MPV_EXE").map_err(|_| "POC_MPV_EXE_NOT_SET".to_string())?;
    if !std::path::Path::new(&mpv_exe).is_file() {
        return Err("MPV_EXE_NOT_FOUND".to_string());
    }
    if app.get_window("mpv-host").is_none() {
        create_host_window(&app, "mpv-host", 960.0, 540.0)?;
    }
    let win = app.get_window("mpv-host").ok_or("MPV_HOST_MISSING")?;
    let hwnd = hwnd_of_plain(&win)?;
    // 宿主窗口要先显示出来，mpv --wid 才有合法的渲染目标。
    let _ = win.show();
    let _ = win.set_focus();
    std::thread::sleep(std::time::Duration::from_millis(200));
    // 诊断开关：POC_MPV_WID 可把 mpv 嵌入到外部窗口（对照实验，验证卡顿是否来自 tao 宿主窗口）。
    let hwnd = match std::env::var("POC_MPV_WID") {
        Ok(v) if v != "0" && !v.is_empty() => v.parse::<isize>().unwrap_or(hwnd),
        _ => hwnd,
    };
    let result = tauri::async_runtime::spawn_blocking(move || {
        mpvprobe::start(&mpv_exe, &media, subs.as_deref(), hwnd)
    })
    .await
    .map_err(|e| format!("MPV_START_JOIN_FAILED: {e}"))??;
    push_event(format!("mpv-start pid={}", result["pid"].as_i64().unwrap_or(-1)));
    Ok(result)
}

#[tauri::command]
async fn poc_p1_mpv_command(cmd: serde_json::Value, timeout_ms: Option<u64>) -> Result<serde_json::Value, String> {
    let timeout = timeout_ms.unwrap_or(8000);
    eprintln!("[b6b] poc_p1_mpv_command handler enter timeout={timeout}");
    let r = tauri::async_runtime::spawn_blocking(move || mpvprobe::command(cmd, timeout))
        .await
        .map_err(|e| format!("MPV_CMD_JOIN_FAILED: {e}"))?;
    eprintln!("[b6b] poc_p1_mpv_command handler exit ok={}", r.is_ok());
    r
}

#[tauri::command]
async fn poc_p1_mpv_stop() -> Result<serde_json::Value, String> {
    let result = tauri::async_runtime::spawn_blocking(mpvprobe::stop)
        .await
        .map_err(|e| format!("MPV_STOP_JOIN_FAILED: {e}"))?;
    push_event("mpv-stop".into());
    result
}

// ── P5：SQLite ───────────────────────────────────────────────────────────

#[tauri::command]
fn poc_p5_sqlite_run(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("b6b-sqlite");
    sqlprobe::run_suite(&dir)
}

// ── P6：更新链路 ─────────────────────────────────────────────────────────

#[tauri::command]
async fn poc_p6_update_check(app: tauri::AppHandle, endpoints: Vec<String>) -> Result<serde_json::Value, String> {
    updaterprobe::check_with_fallback(app, endpoints).await
}

#[tauri::command]
async fn poc_p6_update_install(app: tauri::AppHandle, endpoint: String) -> Result<serde_json::Value, String> {
    let result = updaterprobe::download_and_install(app, &endpoint).await?;
    // Windows NSIS 静默更新安装完成后需要重启；探针里直接退出让安装器接管。
    Ok(result)
}

// ── P7：外部进程 ─────────────────────────────────────────────────────────

#[tauri::command]
fn poc_p7_proc_spawn(kind: String) -> Result<serde_json::Value, String> {
    let result = procprobe::spawn(&kind);
    if let Ok(v) = &result {
        push_event(format!("proc-spawn {} pid={}", kind, v["pid"].as_i64().unwrap_or(-1)));
    }
    result
}

#[tauri::command]
fn poc_p7_proc_list() -> serde_json::Value {
    procprobe::list()
}

#[tauri::command]
fn poc_p7_proc_kill_all() -> serde_json::Value {
    let result = procprobe::kill_all();
    push_event("proc-kill-all".into());
    result
}

fn main() {
    let port = std::env::var("POC_HTTP_PORT")
        .ok()
        .and_then(|v| v.parse::<u16>().ok())
        .unwrap_or(DEFAULT_HTTP_PORT);

    tauri::Builder::default()
        .plugin(tauri_plugin_global_shortcut::Builder::new().with_handler(|_app, _shortcut, event| {
            if event.state == tauri_plugin_global_shortcut::ShortcutState::Pressed {
                HOTKEY_HITS.fetch_add(1, Ordering::SeqCst);
            }
        }).build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(move |app| {
            // 本地 HTTP 服务（P5：文件授权 + Range + 并发上限）。
            {
                let port = port;
                std::thread::spawn(move || {
                    if let Err(err) = http::serve(port) {
                        eprintln!("[poc-http] {err}");
                    }
                });
            }

            // 主探针窗口（内嵌页面，tauri:// 协议）。
            let main = WebviewWindowBuilder::new(app.app_handle(), "main", WebviewUrl::App("index.html".into()))
                .title("Stellaflix PoC B6B")
                .inner_size(1200.0, 800.0)
                .initialization_script(BRIDGE_SCRIPT)
                .build()?;
            main.set_focus().ok();

            // 托盘（P2）：创建 + 菜单事件计数。真实鼠标点击无法自动化，命中数只反映可自动化部分。
            {
                use tauri::menu::{Menu, MenuItem};
                use tauri::tray::{TrayIconBuilder, TrayIconEvent};
                let show_item = MenuItem::with_id(app, "tray-show", "显示探针窗口", true, None::<&str>)?;
                let quit_item = MenuItem::with_id(app, "tray-quit", "退出探针", true, None::<&str>)?;
                let menu = Menu::with_items(app, &[&show_item, &quit_item])?;
                let tray = TrayIconBuilder::with_id("b6b-tray")
                    .icon(app.default_window_icon().expect("poc icon").clone())
                    .tooltip("Stellaflix PoC B6B")
                    .menu(&menu)
                    .show_menu_on_left_click(false)
                    .on_menu_event(|_app, event| {
                        TRAY_MENU_HITS.fetch_add(1, Ordering::SeqCst);
                        push_event(format!("tray-menu {}", event.id().0));
                    })
                    .on_tray_icon_event(|_tray, event| {
                        if let TrayIconEvent::Click { button: tauri::tray::MouseButton::Left, button_state: tauri::tray::MouseButtonState::Up, .. } = event {
                            TRAY_CLICK_HITS.fetch_add(1, Ordering::SeqCst);
                        }
                    })
                    .build(app)?;
                // 必须常驻：TrayIcon 被 drop 时托盘图标会从系统托盘消失。
                app.manage(tray);
            }

            // 全局热键（P2）：Ctrl+Alt+Shift+F9。
            use tauri_plugin_global_shortcut::GlobalShortcutExt;
            app.global_shortcut().register("CommandOrControl+Alt+Shift+F9")?;
            push_event(format!("ready port={port}"));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            poc_probe_state,
            poc_p2_frameless_window,
            poc_p2_frameless_close,
            poc_p2_multi_windows,
            poc_p2_close_extra,
            poc_p3_lyrics_show,
            poc_p3_lyrics_close,
            poc_p3_mini_show,
            poc_p3_mini_close,
            poc_p4_workerw_mount,
            poc_p4_workerw_restore,
            poc_p4_dwm_probe,
            poc_p1_mpv_start,
            poc_p1_mpv_command,
            poc_p1_mpv_stop,
            poc_p5_sqlite_run,
            poc_p6_update_check,
            poc_p6_update_install,
            poc_p7_proc_spawn,
            poc_p7_proc_list,
            poc_p7_proc_kill_all,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app, event| {
            if let tauri::RunEvent::Exit = event {
                // 优雅路径：mpv 与外部进程都回收。Job Object 兜底覆盖非优雅退出。
                mpvprobe::shutdown_on_exit();
                procprobe::shutdown_on_exit();
            }
        });
}
