//! R1 PoC: gpui-fast 单页样例（Stellaflix 本地音乐库 / 歌单详情）。
//!
//! 依赖别名（crate 内的 README 只写了 core 一行，platform 要自己补）：
//!   gpui          = { package = "gpui-fast",          version = "0.1.17" }
//!   gpui_platform = { package = "gpui-fast-platform", version = "0.1.17" }
//! 平台入口不是上游 GPUI 的 `gpui::Application::new()`（0.1.17 已无此 API），
//! 而是 `gpui_platform::application()` + `Application::run`。
//!
//! 运行（测量脚本会设好 CWD 为仓库根，让 assets 相对路径可解析）：
//!   R1_MODE=idle|scroll|click|play R1_SECS=25 R1_OUT=outputs/perf/r1/app-scroll.jsonl \
//!   R1_LIST=30 R1_ASSETS=poc/gpui-r1/assets R1_W=1600 R1_H=900 \
//!   R1_WEBVIEW=1 \
//!   cargo run --release -p gpui-r1

mod library;
mod model;
mod stats;
#[cfg(target_os = "windows")]
mod win32_overlay;

use gpui::{
    px, size, App, AppContext, WindowBounds, WindowOptions,
};
use library::LibraryView;

#[derive(Clone, Debug)]
pub struct RunOptions {
    /// idle = 不主动驱动帧；scroll / click / play = 主动驱动。
    pub mode: String,
    /// 运行秒数，0 表示不自动退出。
    pub secs: u64,
    /// 探针 JSONL 落盘路径。
    pub out: String,
    /// 每个歌单的曲目数。
    pub list_len: usize,
    /// 封面资源目录（相对 CWD）。
    pub assets_dir: String,
    /// 封面扩展名（svg / png）。必须和 assets_dir 里的实际文件一致，
    /// 否则图片全部加载失败，内存口径会退化成「无图」基线。
    pub art_ext: String,
    pub window_w: f32,
    pub window_h: f32,
    /// 1 = 叠加 Win32 子窗口（WebView airspace 探针）。
    pub webview: bool,
}

impl RunOptions {
    pub fn from_env() -> Self {
        let mode = std::env::var("R1_MODE").unwrap_or_else(|_| "idle".to_string());
        let secs = std::env::var("R1_SECS")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(25);
        let out = std::env::var("R1_OUT")
            .unwrap_or_else(|_| "outputs/perf/r1/app.jsonl".to_string());
        let list_len = std::env::var("R1_LIST")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(30);
        let assets_dir = std::env::var("R1_ASSETS")
            .unwrap_or_else(|_| "poc/gpui-r1/assets".to_string());
        let art_ext = std::env::var("R1_ART_EXT")
            .unwrap_or_else(|_| "svg".to_string());
        let window_w = std::env::var("R1_W")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(1600.0);
        let window_h = std::env::var("R1_H")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(900.0);
        let webview = std::env::var("R1_WEBVIEW")
            .ok()
            .map(|s| s == "1" || s.eq_ignore_ascii_case("true"))
            .unwrap_or(false);
        Self {
            mode,
            secs,
            out,
            list_len,
            assets_dir,
            art_ext,
            window_w,
            window_h,
            webview,
        }
    }
}

fn main() {
    let opts = RunOptions::from_env();

    gpui_platform::application().run(move |cx: &mut App| {
        let window_size = size(px(opts.window_w), px(opts.window_h));
        let bounds = WindowBounds::centered(None, window_size, cx);
        let window_options = WindowOptions {
            window_bounds: Some(bounds),
            ..Default::default()
        };

        let webview = opts.webview;
        let overlay_status = format!("{}.overlay.json", opts.out);
        cx.open_window(window_options, |window, cx| {
            cx.new(move |cx| LibraryView::new(window, cx, opts.clone()))
        })
        .unwrap();

        // WebView airspace 探针：把一个 Win32 子窗口挂到 GPUI 主窗口客户区上，
        // 由独立线程跑消息循环。自检信息落在探针 JSONL 同目录的 .overlay.json。
        #[cfg(target_os = "windows")]
        if webview {
            win32_overlay::spawn(overlay_status);
        }
    });
}
