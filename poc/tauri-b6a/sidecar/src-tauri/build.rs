// 构建期烤入：仓库根（定位 server.js / poc-server.js）与 QA userData 目录。
// PoC 只读引用仓库现有 server.js / public/，不复制、不修改任何生产文件。
//
// 注意：std::fs::canonicalize 在 Windows 上返回 `\\?\C:\...` verbatim 路径，
// 该前缀对 Win32 API 有效，但传给 Node（fs.realpathSync / Module._findPath）会被
// 解析成盘符片段导致 EISDIR。这里统一剥掉前缀并改用正斜杠。
fn main() {
    tauri_build::build();

    let manifest = std::env::var("CARGO_MANIFEST_DIR").unwrap_or_else(|_| ".".to_string());
    let crate_dir = std::path::Path::new(&manifest);

    let repo_root = crate_dir.join("../../../../");
    let repo_resolved = std::fs::canonicalize(&repo_root).unwrap_or(repo_root);
    println!("cargo:rustc-env=POC_REPO_ROOT={}", plain_path(&repo_resolved));

    let qa_user_data = crate_dir.join("../../qa-userdata");
    let qa_resolved = std::fs::canonicalize(&qa_user_data).unwrap_or_else(|_| {
        std::fs::create_dir_all(&qa_user_data).ok();
        qa_user_data.clone()
    });
    println!("cargo:rustc-env=POC_QA_USER_DATA={}", plain_path(&qa_resolved));
}

/// 把 verbatim 路径（`\\?\C:\x` / `\\?\UNC\host\share`）还原成普通路径，统一为正斜杠。
fn plain_path(path: &std::path::Path) -> String {
    let raw = path.to_string_lossy().replace('\\', "/");
    if let Some(rest) = raw.strip_prefix("//?/UNC/") {
        return format!("//{rest}");
    }
    if let Some(rest) = raw.strip_prefix("//?/") {
        return rest.to_string();
    }
    raw
}
