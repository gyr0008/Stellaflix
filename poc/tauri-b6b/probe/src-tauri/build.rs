// Batch 6B 探针构建脚本。探针页面用 tauri:// 协议内嵌（frontendDist），无需烘焙 public/ 路径。
fn main() {
    tauri_build::build();
}
