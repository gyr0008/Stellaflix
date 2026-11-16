// 构建期把仓库 public/ 的绝对路径烤进二进制，运行期可用 POC_PUBLIC_ROOT 覆盖。
// 桥接脚本用 include_str! 直接引入，不复制、不修改 public/ 与 shared/ 任何文件。
//
// canonicalize 在 Windows 上返回 `\\?\C:\...` verbatim 路径，这里剥掉前缀，
// 避免把带前缀的路径交给不识别 verbatim 语法的调用方。
fn main() {
    tauri_build::build();

    let manifest = std::env::var("CARGO_MANIFEST_DIR").unwrap_or_else(|_| ".".to_string());
    let public = std::path::Path::new(&manifest).join("../../../../public");
    let resolved = std::fs::canonicalize(&public).unwrap_or(public);
    println!("cargo:rustc-env=POC_PUBLIC_ROOT={}", plain_path(&resolved));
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
