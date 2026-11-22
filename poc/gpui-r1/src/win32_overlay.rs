//! R1 探针：Win32 子窗口叠加（WebView 混合的「结构性下界」代理）。
//!
//! 背景：gpui-fast 0.1.17 的 `elements/` 里没有 WebView 元素，真实 WebView2
//! 需要在 UI 线程初始化 COM，并派生独立的 msedgewebview2 进程树（B6A 实测
//! 7 个 msedgewebview2 + conhost，见 outputs/perf/b6a/）。本探针不引入
//! WebView2 运行时，而是把一个 `WS_CHILD | WS_VISIBLE` 的 Win32 子窗口
//! 挂到 GPUI 主窗口的客户区上，实测「额外 HWND + 额外 UI 线程 + 独立
//! 合成面」的进程级增量（句柄 / 线程 / 工作集 / CPU）。
//!
//! 结论口径：这是 airspace 混合的结构性**下界**，不含 WebView2 的渲染、
//! JS 与网络成本；真实 WebView2 的进程树成本以 B6A 实测为准。
//!
//! 子窗口由独立的 std 线程创建并跑自己的消息循环（与 WebView2 的
//! 「独立 UI 线程 + 独立 HWND」结构一致），父窗口 HWND 通过按 PID 枚举
//! 本进程的顶层窗口得到。

use std::sync::atomic::{
    AtomicBool, AtomicI32, AtomicI64, AtomicU32, AtomicU64, AtomicUsize, Ordering,
};
use std::time::Duration;

use windows::core::{BOOL, HSTRING, PCWSTR};
use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{
    CreateSolidBrush, DrawTextW, GetDC, GetPixel, ReleaseDC, SetBkMode, BACKGROUND_MODE,
    DRAW_TEXT_FORMAT, DT_CENTER, DT_SINGLELINE, DT_VCENTER,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DispatchMessageW, EnumWindows, GetClientRect,
    GetClassNameW, GetSystemMetrics, GetWindowLongPtrW, GetWindowRect, GetWindowThreadProcessId,
    IsWindowVisible, PostQuitMessage, RegisterClassW, SetWindowPos, ShowWindow, TranslateMessage,
    GetMessageW,
    SM_CXSCREEN, SM_CYSCREEN, SW_NORMAL, SWP_NOACTIVATE, SWP_NOZORDER, SWP_SHOWWINDOW, MSG,
    WM_DESTROY, WM_PAINT, WNDCLASSW, WINDOW_LONG_PTR_INDEX, WINDOW_STYLE, WS_CHILD, WS_VISIBLE,
};

/// 叠加面填充色（紫色，与样例页的冷色封面区分开，便于截图自检）。
const FILL: u32 = 0x006A4FD0;
const LABEL: &str = "R1 WIN32 CHILD HWND\n(webview airspace probe)";
const CLASS_PREFIX: &str = "stellaflix-r1-overlay-";
/// `GetWindowLongPtrW` 的 `GWL_EXSTYLE` 索引。
const GWL_EXSTYLE: i32 = -14;

/// 子窗口的几何 / 可见性证据。窗口过程（`wnd_proc`）在 `WM_PAINT` 里需要
/// 它们才能落盘，而窗口过程拿不到 `run()` 的局部变量，所以用 atomics 共享。
/// 顺序：写证据 → 起消息循环 → 首次 WM_PAINT 落盘，保证 JSON 里同时有
/// 「几何证据」和「确实画过」。
static GEO_PARENT_HWND: AtomicI64 = AtomicI64::new(0);
static GEO_CHILD_HWND: AtomicI64 = AtomicI64::new(0);
static GEO_PARENT_SIZE: [AtomicI32; 2] = [const { AtomicI32::new(0) }; 2];
static GEO_RECT: [AtomicI32; 4] = [const { AtomicI32::new(0) }; 4];
static GEO_VISIBLE: AtomicBool = AtomicBool::new(false);
static GEO_EXSTYLE_PARENT: AtomicU32 = AtomicU32::new(0);
static GEO_EXSTYLE_CHILD: AtomicU32 = AtomicU32::new(0);
static GEO_CENTER_PIXEL: AtomicU32 = AtomicU32::new(0xFF_FFFF);
static GEO_FILL_HITS: AtomicU64 = AtomicU64::new(0);
static GEO_SCANNED: AtomicU64 = AtomicU64::new(0);
/// 父 / 子窗口的 Win32 类名：用来证明「探针挂的就是 GPUI 主窗口」，
/// 而不是同进程里某个无关窗口。
static GEO_CLASSES: std::sync::Mutex<(String, String)> = std::sync::Mutex::new((String::new(), String::new()));

fn win32_class_name(hwnd: HWND) -> String {
    let mut buf = [0u16; 256];
    let n = unsafe { GetClassNameW(hwnd, &mut buf) };
    if n == 0 {
        return String::new();
    }
    String::from_utf16_lossy(&buf[..n as usize])
}

/// WM_PAINT 次数：用来区分「没画」和「画了但被遮挡」——两者在屏幕截图上
/// 看起来一样，但含义完全不同（前者是实现 bug，后者是 airspace 冲突）。
static PAINTS: AtomicUsize = AtomicUsize::new(0);
static STATUS_PATH: std::sync::OnceLock<String> = std::sync::OnceLock::new();

struct EnumCtx {
    pid: u32,
    hwnds: Vec<HWND>,
}

unsafe extern "system" fn enum_top_level(hwnd: HWND, lparam: LPARAM) -> BOOL {
    // lparam 携带 EnumCtx 指针：EnumWindows 只给 LPARAM，没有闭包。
    let ctx = unsafe { &mut *(lparam.0 as *mut EnumCtx) };
    let mut pid: u32 = 0;
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    if pid == ctx.pid {
        ctx.hwnds.push(hwnd);
    }
    BOOL::from(true)
}

unsafe extern "system" fn wnd_proc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    unsafe {
        match msg {
            WM_PAINT => {
                let n = PAINTS.fetch_add(1, Ordering::Relaxed) + 1;
                if n == 1 || n % 120 == 0 {
                    if let Some(path) = STATUS_PATH.get() {
                        write_status(path, full_status_json(n));
                    }
                }
                // DefWindowProc 内部 BeginPaint/EndPaint，并用类画刷擦背景；
                // 再在同一区域画上标签，作为可见的合成面。
                let r = DefWindowProcW(hwnd, msg, wparam, lparam);
                let hdc = GetDC(Some(hwnd));
                if !hdc.is_invalid() {
                    let mut rc = RECT::default();
                    let _ = GetClientRect(hwnd, &mut rc);
                    let mut text: Vec<u16> = LABEL.encode_utf16().chain(std::iter::once(0)).collect();
                    let _ = SetBkMode(hdc, BACKGROUND_MODE(1)); // TRANSPARENT
                    let fmt = DRAW_TEXT_FORMAT(DT_CENTER.0 | DT_VCENTER.0 | DT_SINGLELINE.0);
                    let _ = DrawTextW(hdc, &mut text, &mut rc, fmt);
                    ReleaseDC(Some(hwnd), hdc);
                }
                r
            }
            WM_DESTROY => {
                PostQuitMessage(0);
                LRESULT(0)
            }
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }
}

/// 在本进程的顶层窗口里挑一个面积最大、可见的（即 GPUI 主窗口）。
fn pick_main_window(pid: u32) -> Option<(HWND, RECT)> {
    let mut ctx = EnumCtx {
        pid,
        hwnds: Vec::new(),
    };
    let lparam = LPARAM(&mut ctx as *mut EnumCtx as isize);
    unsafe {
        let _ = EnumWindows(Some(enum_top_level), lparam);
    }
    let mut best: Option<(HWND, i64, RECT)> = None;
    for hwnd in ctx.hwnds {
        if !unsafe { IsWindowVisible(hwnd) }.as_bool() {
            continue;
        }
        let mut rc = RECT::default();
        if unsafe { GetClientRect(hwnd, &mut rc) }.is_err() {
            continue;
        }
        let w = (rc.right - rc.left) as i64;
        let h = (rc.bottom - rc.top) as i64;
        if w <= 0 || h <= 0 {
            continue;
        }
        let area = w * h;
        if best.as_ref().map_or(true, |(_, a, _)| area > *a) {
            best = Some((hwnd, area, rc));
        }
    }
    best.map(|(hwnd, _, rc)| (hwnd, rc))
}

/// 启动叠加线程。`status_path` 用于落盘自检信息（是否真的挂上了）。
pub fn spawn(status_path: String) {
    std::thread::Builder::new()
        .name("r1-win32-overlay".to_string())
        .spawn(move || run(status_path))
        .ok();
}

fn run(status_path: String) {
    let pid = std::process::id();
    let _ = STATUS_PATH.set(status_path.clone());

    // 等 GPUI 主窗口创建完成（窗口由主线程创建，叠加线程起步更快）。
    let mut found = None;
    for _ in 0..100 {
        if let Some(hit) = pick_main_window(pid) {
            found = Some(hit);
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }

    let Some((parent, parent_rect)) = found else {
        write_status(&status_path, serde_json_lite(false, pid, None, "parent-window-not-found", 0, 0, 0));
        return;
    };

    let hinstance = unsafe { GetModuleHandleW(PCWSTR::null()) }.unwrap_or_default();
    let class_name = HSTRING::from(format!("{}{}", CLASS_PREFIX, pid));
    let window_name = HSTRING::from("R1 Win32 child overlay");

    let brush = unsafe { CreateSolidBrush(COLORREF(FILL)) };
    let class = WNDCLASSW {
        style: Default::default(),
        lpfnWndProc: Some(wnd_proc),
        cbClsExtra: 0,
        cbWndExtra: 0,
        hInstance: hinstance.into(),
        hIcon: Default::default(),
        hCursor: Default::default(),
        hbrBackground: brush,
        lpszMenuName: PCWSTR::null(),
        lpszClassName: PCWSTR::from_raw(class_name.as_ptr()),
    };
    // lpszClassName 直接指向 HSTRING 的缓冲区，HSTRING 在 RegisterClassW
    // 调用期间存活即可（class_name 在函数作用域内）。
    let atom = unsafe { RegisterClassW(&class as *const WNDCLASSW) };
    if atom == 0 {
        write_status(&status_path, serde_json_lite(false, pid, Some(parent), "register-class-failed", 0, 0, 0));
        return;
    }

    // 覆盖主窗口右侧约 30% 宽、去掉 header/footer 的条带区域。
    let pw = parent_rect.right - parent_rect.left;
    let ph = parent_rect.bottom - parent_rect.top;
    let cw = (pw as f32 * 0.30) as i32;
    let ch = (ph as f32 * 0.62) as i32;
    let cx = parent_rect.left + pw - cw;
    let cy = parent_rect.top + (ph as f32 * 0.20) as i32;

    let hwnd = unsafe {
        CreateWindowExW(
            Default::default(),
            &class_name,
            &window_name,
            WINDOW_STYLE(WS_CHILD.0 | WS_VISIBLE.0),
            cx,
            cy,
            cw,
            ch,
            Some(parent),
            None,
            Some(hinstance.into()),
            None,
        )
    };
    let Ok(hwnd) = hwnd else {
        write_status(&status_path, serde_json_lite(false, pid, Some(parent), "create-window-failed", pw, ph, 0));
        return;
    };
    unsafe {
        let _ = ShowWindow(hwnd, SW_NORMAL);
        let _ = SetWindowPos(
            hwnd,
            None,
            cx,
            cy,
            cw,
            ch,
            SWP_NOZORDER | SWP_SHOWWINDOW | SWP_NOACTIVATE,
        );
    }

    // 落盘可复现的几何 / 可见性证据。判据是「子窗口矩形里有多少像素等于填充
    // 色」：命中 0 说明子窗口根本没有出现在屏幕上（airspace 冲突），而不是
    // 绘制逻辑没跑 —— 后者由 WM_PAINT 计数区分。
    let mut wrect = RECT::default();
    let _ = unsafe { GetWindowRect(hwnd, &mut wrect) };
    let visible = unsafe { IsWindowVisible(hwnd) }.as_bool();
    // 64 位下必须用 GetWindowLongPtrW：GetWindowLongW 在 64 位进程里取不到
    // 扩展样式（实测返回 0），会得到「父窗口没有 NOREDIRECTIONBITMAP」的
    // 错误结论。
    let exstyle_parent =
        unsafe { GetWindowLongPtrW(parent, WINDOW_LONG_PTR_INDEX(GWL_EXSTYLE)) } as u32;
    let exstyle_child =
        unsafe { GetWindowLongPtrW(hwnd, WINDOW_LONG_PTR_INDEX(GWL_EXSTYLE)) } as u32;
    let center = ((wrect.left + wrect.right) / 2, (wrect.top + wrect.bottom) / 2);
    let screen = unsafe { GetDC(None) };
    let mut center_pixel = 0xFF_FFFF;
    if !screen.is_invalid() {
        center_pixel = unsafe { GetPixel(screen, center.0, center.1) }.0;
    }

    GEO_PARENT_HWND.store(parent.0 as i64, Ordering::Relaxed);
    GEO_CHILD_HWND.store(hwnd.0 as i64, Ordering::Relaxed);
    GEO_PARENT_SIZE[0].store(pw, Ordering::Relaxed);
    GEO_PARENT_SIZE[1].store(ph, Ordering::Relaxed);
    GEO_RECT[0].store(wrect.left, Ordering::Relaxed);
    GEO_RECT[1].store(wrect.top, Ordering::Relaxed);
    GEO_RECT[2].store(wrect.right, Ordering::Relaxed);
    GEO_RECT[3].store(wrect.bottom, Ordering::Relaxed);
    GEO_VISIBLE.store(visible, Ordering::Relaxed);
    GEO_EXSTYLE_PARENT.store(exstyle_parent, Ordering::Relaxed);
    GEO_EXSTYLE_CHILD.store(exstyle_child, Ordering::Relaxed);
    GEO_CENTER_PIXEL.store(center_pixel, Ordering::Relaxed);
    if let Ok(mut c) = GEO_CLASSES.lock() {
        *c = (win32_class_name(parent), win32_class_name(hwnd));
    }
    // 先落盘几何证据（fill_hits / scanned 暂为 0）：逐像素扫描可能耗时数秒，
    // 若把它排在写文件之前，短命进程（如 --secs 8 的测量）会在扫描完成前
    // 退出，证据就丢了。
    write_status(&status_path, full_status_json(0));

    // 逐像素统计填充色命中数。这是「是否真的画到屏幕上」的量化判据：
    // 命中 0 说明子窗口根本没出现在屏幕上（airspace 冲突），而不是绘制没跑。
    if !screen.is_invalid() {
        let sx = unsafe { GetSystemMetrics(SM_CXSCREEN) };
        let sy = unsafe { GetSystemMetrics(SM_CYSCREEN) };
        // 只扫子窗口矩形与屏幕的交集；超出屏幕的部分不参与计数。
        let left = wrect.left.max(0);
        let top = wrect.top.max(0);
        let right = wrect.right.min(sx);
        let bottom = wrect.bottom.min(sy);
        // 16px 步长采样：全矩形逐像素（480×558 ≈ 27 万次 GDI 调用）实测慢到
        // 短命进程跑不完（GetPixel 在合成桌面上是毫秒级调用），步长 16 后
        // 约 1000 点、秒级完成，足够区分「整片填充色」与「完全没画」。
        const STEP: i32 = 16;
        let mut fill_hits = 0u64;
        let mut scanned = 0u64;
        let mut y = top;
        while y < bottom {
            let mut x = left;
            while x < right {
                let px = unsafe { GetPixel(screen, x, y) };
                scanned += 1;
                if px.0 == FILL {
                    fill_hits += 1;
                }
                x += STEP;
            }
            y += STEP;
        }
        unsafe { ReleaseDC(None, screen) };
        GEO_FILL_HITS.store(fill_hits, Ordering::Relaxed);
        GEO_SCANNED.store(scanned, Ordering::Relaxed);
        write_status(&status_path, full_status_json(PAINTS.load(Ordering::Relaxed)));
    }

    // 独立消息循环：这条线程就是子窗口的 owner，输入/绘制消息都走这里。
    let mut msg = MSG::default();
    loop {
        let r = unsafe { GetMessageW(&mut msg, None, 0, 0) };
        if r.0 == 0 || r.0 == -1 {
            break;
        }
        unsafe {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }

    // 类与画刷不显式回收：画刷被 WNDCLASSW 持有，删除必须先 UnregisterClass，
    // 而窗口/类会随进程退出由系统回收（本探针随主进程一起退出，不长期驻留）。
}

/// 最终状态：几何 / 可见性证据全部来自 atomics，因此 `wnd_proc` 与 `run()`
/// 都能生成同一份 JSON。`fill_hits / scanned` 是「子窗口是否真的画到了屏幕上」
/// 的量化判据：命中 0 即完全不可见（airspace 冲突），而非绘制逻辑没跑。
fn full_status_json(paints: usize) -> String {
    let parent_hwnd = GEO_PARENT_HWND.load(Ordering::Relaxed) as usize;
    let child_hwnd = GEO_CHILD_HWND.load(Ordering::Relaxed) as usize;
    let pw = GEO_PARENT_SIZE[0].load(Ordering::Relaxed);
    let ph = GEO_PARENT_SIZE[1].load(Ordering::Relaxed);
    let rect = [
        GEO_RECT[0].load(Ordering::Relaxed),
        GEO_RECT[1].load(Ordering::Relaxed),
        GEO_RECT[2].load(Ordering::Relaxed),
        GEO_RECT[3].load(Ordering::Relaxed),
    ];
    let visible = GEO_VISIBLE.load(Ordering::Relaxed);
    let ex_parent = GEO_EXSTYLE_PARENT.load(Ordering::Relaxed);
    let ex_child = GEO_EXSTYLE_CHILD.load(Ordering::Relaxed);
    let center_pixel = GEO_CENTER_PIXEL.load(Ordering::Relaxed);
    let fill_hits = GEO_FILL_HITS.load(Ordering::Relaxed);
    let scanned = GEO_SCANNED.load(Ordering::Relaxed);
    let (parent_class, child_class) = GEO_CLASSES
        .lock()
        .map(|c| (c.0.clone(), c.1.clone()))
        .unwrap_or_default();
    format!(
        "{{\"created\":true,\"pid\":{},\"parent_hwnd\":{},\"child_hwnd\":{},\"state\":\"ok\",\"parent_client\":[{},{}],\"rect\":[{},{},{},{}],\"visible\":{},\"exstyle_parent\":\"0x{:X}\",\"exstyle_child\":\"0x{:X}\",\"center_pixel\":\"0x{:06X}\",\"center_matches_fill\":{},\"fill_hits\":{},\"scanned\":{},\"paints\":{},\"parent_class\":\"{}\",\"child_class\":\"{}\",\"label\":\"{}\"}}",
        std::process::id(),
        parent_hwnd,
        child_hwnd,
        pw,
        ph,
        rect[0],
        rect[1],
        rect[2],
        rect[3],
        visible,
        ex_parent,
        ex_child,
        center_pixel,
        center_pixel == FILL,
        fill_hits,
        scanned,
        paints,
        parent_class,
        child_class,
        LABEL.replace('\n', " ")
    )
}

/// 手写 JSON：避免为一行自检信息引入 serde。
fn serde_json_lite(
    created: bool,
    pid: u32,
    parent: Option<HWND>,
    state: &str,
    parent_w: i32,
    parent_h: i32,
    paints: usize,
) -> String {
    let parent_hwnd = parent.map(|h| h.0 as usize).unwrap_or(0);
    format!(
        "{{\"created\":{},\"pid\":{},\"parent_hwnd\":{},\"state\":\"{}\",\"parent_client\":[{},{}],\"paints\":{},\"label\":\"{}\"}}",
        created, pid, parent_hwnd, state, parent_w, parent_h, paints, LABEL.replace('\n', " ")
    )
}

fn write_status(path: &str, body: String) {
    if let Some(dir) = std::path::Path::new(path).parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let _ = std::fs::write(path, body);
}
