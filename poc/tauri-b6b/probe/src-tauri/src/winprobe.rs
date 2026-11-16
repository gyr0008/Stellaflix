// Batch 6B —— Windows 原生能力探针：窗口样式、WorkerW 重挂载、DWM 属性。
// 只做结构级验证（样式位、父子关系、属性回读），不截图、不依赖 Wallpaper Engine 的内部协议。
//
// 参考：仓库 desktop/wallpaper-mode-runtime.js 已有两套布局的实测结论（经典 WorkerW 兄弟路径
// 与 Win11 26xxx「Progman 的子 WorkerW」路径），本文件在 Rust 侧复刻同一判定顺序。



use windows_sys::Win32::Foundation::{BOOL, HWND, LPARAM};
use windows_sys::Win32::Graphics::Dwm::{
    DwmGetWindowAttribute, DwmSetWindowAttribute, DWMWA_CLOAK, DWMWA_CLOAKED,
    DWMWA_USE_IMMERSIVE_DARK_MODE,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    EnumWindows, FindWindowExW, FindWindowW, GetAncestor, GetClassNameW, GetWindowLongPtrW,
    GetWindowThreadProcessId, IsWindowVisible, SendMessageTimeoutW, SetParent, SetWindowPos,
    GA_PARENT, GWL_EXSTYLE, GWL_STYLE, HWND_BOTTOM, SMTO_NORMAL, SWP_NOACTIVATE, SWP_SHOWWINDOW,
    WS_CAPTION, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOPMOST, WS_EX_TRANSPARENT,
};

// ── 基础工具 ──────────────────────────────────────────────────────────────

pub fn current_pid() -> u32 {
    unsafe { windows_sys::Win32::System::Threading::GetCurrentProcessId() }
}

fn to_wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

pub fn hwnd_valid(hwnd: isize) -> bool {
    if hwnd == 0 {
        return false;
    }
    unsafe { windows_sys::Win32::UI::WindowsAndMessaging::IsWindow(hwnd as HWND) != 0 }
}

/// 顶层窗口的类名（失败返回空串）。
pub fn class_name_of(hwnd: isize) -> String {
    let mut buf = [0u16; 256];
    let len = unsafe { GetClassNameW(hwnd as HWND, buf.as_mut_ptr(), 256) };
    if len <= 0 {
        return String::new();
    }
    String::from_utf16_lossy(&buf[..len as usize])
}

/// (style, ex_style) 十六进制字符串 + 关键位解读。
pub fn window_styles(hwnd: isize) -> serde_json::Value {
    if !hwnd_valid(hwnd) {
        return serde_json::json!({ "valid": false });
    }
    let style = unsafe { GetWindowLongPtrW(hwnd as HWND, GWL_STYLE) } as u32;
    let ex = unsafe { GetWindowLongPtrW(hwnd as HWND, GWL_EXSTYLE) } as u32;
    serde_json::json!({
        "valid": true,
        "style": format!("{style:08X}"),
        "exStyle": format!("{ex:08X}"),
        "hasCaption": style & WS_CAPTION != 0,
        "exLayered": ex & WS_EX_LAYERED != 0,
        "exTransparent": ex & WS_EX_TRANSPARENT != 0,
        "exTopmost": ex & WS_EX_TOPMOST != 0,
        "exNoactivate": ex & WS_EX_NOACTIVATE != 0,
    })
}

/// 枚举当前进程的可见顶层窗口：返回 (hwnd, class) 列表。
pub fn visible_windows_of_process() -> Vec<(isize, String)> {
    struct Ctx {
        pid: u32,
        out: Vec<(isize, String)>,
    }
    let mut ctx = Ctx { pid: current_pid(), out: Vec::new() };
    unsafe extern "system" fn cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let ctx = unsafe { &mut *(lparam as *mut Ctx) };
        let mut pid: u32 = 0;
        unsafe { GetWindowThreadProcessId(hwnd, &mut pid) };
        if pid == ctx.pid && unsafe { IsWindowVisible(hwnd) } != 0 {
            let mut buf = [0u16; 256];
            let len = unsafe { GetClassNameW(hwnd, buf.as_mut_ptr(), 256) };
            let class = if len > 0 { String::from_utf16_lossy(&buf[..len as usize]) } else { String::new() };
            ctx.out.push((hwnd as isize, class));
        }
        1
    }
    unsafe {
        EnumWindows(Some(cb), &mut ctx as *mut Ctx as LPARAM);
    }
    ctx.out
}

/// ── P4：Progman / WorkerW 壁纸层重挂载 ────────────────────────────────────

fn find_top_level_with_defview_child() -> isize {
    let mut found: isize = 0;
    unsafe extern "system" fn cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let out = unsafe { &mut *(lparam as *mut isize) };
        let child = unsafe { FindWindowExW(hwnd, 0 as HWND, to_wide("SHELLDLL_DefView").as_ptr(), std::ptr::null()) };
        if !child.is_null() {
            *out = child as isize;
            return 0;
        }
        1
    }
    unsafe {
        EnumWindows(Some(cb), &mut found as *mut isize as LPARAM);
    }
    found
}

/// 返回 { progman, layout, workerw, defview_host }。
pub fn locate_wallpaper_layer() -> serde_json::Value {
    let progman = unsafe { FindWindowW(to_wide("Progman").as_ptr(), std::ptr::null()) } as isize;
    let progman = progman;
    // 0x052C：让 Explorer 在（部分系统上）分裂出新的 WorkerW 壁纸层。
    let mut send_result: usize = 0;
    if progman != 0 {
        unsafe {
            SendMessageTimeoutW(
                progman as HWND,
                0x052C,
                0usize,
                0isize,
                SMTO_NORMAL,
                1000,
                &mut send_result,
            );
        }
    }
    // 路径①（经典 Win10 / 早期 Win11）：含 DefView 的顶层窗口之后的兄弟 WorkerW。
    let defview_host = find_top_level_with_defview_child();
    let mut layout = "none";
    let mut workerw: isize = 0;
    if defview_host != 0 {
        let sibling = unsafe { FindWindowExW(0 as HWND, defview_host as HWND, to_wide("WorkerW").as_ptr(), std::ptr::null()) } as isize;
        if sibling != 0 {
            layout = "classic-sibling-workerw";
            workerw = sibling;
        }
    }
    // 路径②（Win11 26xxx 实测布局）：真正的壁纸层是 Progman 的直接子 WorkerW。
    if workerw == 0 && progman != 0 {
        let child = unsafe { FindWindowExW(progman as HWND, 0 as HWND, to_wide("WorkerW").as_ptr(), std::ptr::null()) } as isize;
        if child != 0 {
            layout = "progman-child-workerw";
            workerw = child;
        }
    }
    if workerw == 0 && progman != 0 {
        // 兜底：挂 Progman 本体（与 wallpaper-mode-runtime.js 的 fallback 一致）。
        layout = "progman-fallback";
        workerw = progman;
    }
    serde_json::json!({
        "progman": progman,
        "defviewHost": defview_host,
        "layout": layout,
        "workerw": workerw,
        "workerwClass": if workerw != 0 { class_name_of(workerw) } else { String::new() },
    })
}

/// 把窗口挂到壁纸层并铺满，返回挂载前后父窗信息。成功后窗口保持挂载状态。
pub fn mount_to_wallpaper(host_hwnd: isize, width: i32, height: i32) -> serde_json::Value {
    let layer = locate_wallpaper_layer();
    let workerw = layer["workerw"].as_i64().unwrap_or(0) as isize;
    if workerw == 0 {
        return serde_json::json!({ "mounted": false, "reason": "NO_WALLPAPER_LAYER", "layer": layer });
    }
    let parent_before = unsafe { GetAncestor(host_hwnd as HWND, GA_PARENT) } as isize;
    let ok = unsafe { SetParent(host_hwnd as HWND, workerw as HWND) };
    let parent_after = unsafe { GetAncestor(host_hwnd as HWND, GA_PARENT) } as isize;
    // 铺满并压到底层：壁纸层的语义就是「在图标之下、在桌面之上」。
    unsafe {
        SetWindowPos(
            host_hwnd as HWND,
            HWND_BOTTOM,
            0,
            0,
            width,
            height,
            SWP_NOACTIVATE | SWP_SHOWWINDOW,
        );
    }
    serde_json::json!({
        "mounted": !ok.is_null() && parent_after == workerw,
        "parentBefore": parent_before,
        "parentAfter": parent_after,
        "workerw": workerw,
        "layer": layer,
    })
}

/// 还原：从壁纸层取回顶层（parent=0）。
pub fn unmount_from_wallpaper(host_hwnd: isize, workerw: isize) -> serde_json::Value {
    let parent_before = unsafe { GetAncestor(host_hwnd as HWND, GA_PARENT) } as isize;
    let ok = unsafe { SetParent(host_hwnd as HWND, 0 as HWND) };
    let parent_after = unsafe { GetAncestor(host_hwnd as HWND, GA_PARENT) } as isize;
    // SetParent(hwnd, NULL) 会把窗口挂回桌面窗口（类名 #32769，非 0），
    // 因此「还原」的判据是父窗不再是被挂载的 WorkerW。
    serde_json::json!({
        "unmounted": !ok.is_null() && parent_after != workerw,
        "restoredToOriginalParent": parent_after == parent_before,
        "parentBefore": parent_before,
        "parentAfter": parent_after,
        "workerw": workerw,
    })
}

/// ── P4：DWM 属性探针（cloak / 暗色模式属性） ─────────────────────────────

pub fn dwm_cloak_roundtrip(hwnd: isize) -> serde_json::Value {
    let read = || -> u32 {
        let mut v: u32 = 0;
        let got = unsafe {
            DwmGetWindowAttribute(
                hwnd as HWND,
                DWMWA_CLOAKED as u32,
                &mut v as *mut u32 as *mut core::ffi::c_void,
                4,
            )
        };
        if got == 0 { v } else { u32::MAX }
    };
    // cloak
    let one: u32 = 1;
    let set_ok = unsafe {
        DwmSetWindowAttribute(hwnd as HWND, DWMWA_CLOAK as u32, &one as *const u32 as *const core::ffi::c_void, 4)
    } == 0;
    std::thread::sleep(std::time::Duration::from_millis(120));
    let cloaked_value = read();
    // uncloak
    let zero: u32 = 0;
    let unset_ok = unsafe {
        DwmSetWindowAttribute(hwnd as HWND, DWMWA_CLOAK as u32, &zero as *const u32 as *const core::ffi::c_void, 4)
    } == 0;
    std::thread::sleep(std::time::Duration::from_millis(120));
    let after = read();
    serde_json::json!({
        "setCloakOk": set_ok,
        "cloakedValue": cloaked_value,
        "cloaked": cloaked_value != u32::MAX && cloaked_value != 0,
        "unsetCloakOk": unset_ok,
        "valueAfterUncloak": after,
        "uncloaked": after == 0,
    })
}

pub fn dwm_dark_mode_roundtrip(hwnd: isize) -> serde_json::Value {
    let one: u32 = 1;
    let set_ok = unsafe {
        DwmSetWindowAttribute(hwnd as HWND, DWMWA_USE_IMMERSIVE_DARK_MODE as u32, &one as *const u32 as *const core::ffi::c_void, 4)
    } == 0;
    let mut v: u32 = u32::MAX;
    let get_ok = unsafe {
        DwmGetWindowAttribute(hwnd as HWND, DWMWA_USE_IMMERSIVE_DARK_MODE as u32, &mut v as *mut u32 as *mut core::ffi::c_void, 4)
    } == 0;
    let zero: u32 = 0;
    let _ = unsafe {
        DwmSetWindowAttribute(hwnd as HWND, DWMWA_USE_IMMERSIVE_DARK_MODE as u32, &zero as *const u32 as *const core::ffi::c_void, 4)
    };
    serde_json::json!({ "setOk": set_ok, "getOk": get_ok, "value": if get_ok { v } else { u32::MAX } })
}
