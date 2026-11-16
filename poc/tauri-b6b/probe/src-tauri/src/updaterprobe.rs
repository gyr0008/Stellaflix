// Batch 6B —— P6 探针：更新链路（tauri-plugin-updater）与镜像回退。
//
// 端点在运行期注入（UpdaterBuilder::endpoints），支持顺序回退：
//   尝试端点列表，第一个成功者胜出，全部失败时返回逐端点错误（镜像策略的应用层语义）。
// GitHub Releases 的 JSON 形态由本地 manifest 服务器模拟（verify.js），形态与
// https://github.com/<owner>/<repo>/releases/latest/download/latest.json 一致。

use serde::Serialize;
use tauri::Url;
use tauri_plugin_updater::UpdaterExt;

#[derive(Serialize)]
struct Attempt {
    endpoint: String,
    ok: bool,
    version: Option<String>,
    error: Option<String>,
}

/// 顺序尝试多个端点；返回首个可用更新或逐端点错误记录。
pub async fn check_with_fallback(
    app: tauri::AppHandle,
    endpoints: Vec<String>,
) -> Result<serde_json::Value, String> {
    if endpoints.is_empty() {
        return Err("NO_ENDPOINTS".to_string());
    }
    let mut attempts: Vec<Attempt> = Vec::new();
    for endpoint in &endpoints {
        match try_endpoint(&app, endpoint).await {
            Ok(info) => attempts.push(Attempt {
                endpoint: endpoint.clone(),
                ok: true,
                version: info.get("version").and_then(|v| v.as_str()).map(String::from),
                error: None,
            }),
            Err(err) => attempts.push(Attempt {
                endpoint: endpoint.clone(),
                ok: false,
                version: None,
                error: Some(err.clone()),
            }),
        }
        if let Some(last) = attempts.last() {
            if last.ok {
                let version = last.version.clone().unwrap_or_default();
                return Ok(serde_json::json!({
                    "ok": true,
                    "endpoint": endpoint,
                    "version": version,
                    "attempts": attempts,
                }));
            }
        }
    }
    Ok(serde_json::json!({ "ok": false, "attempts": attempts }))
}

async fn try_endpoint(app: &tauri::AppHandle, endpoint: &str) -> Result<serde_json::Value, String> {
    let url = Url::parse(endpoint).map_err(|e| format!("ENDPOINT_PARSE_FAILED: {e}"))?;
    let update = app
        .updater_builder()
        .endpoints(vec![url])
        .map_err(|e| format!("ENDPOINTS_SET_FAILED: {e}"))?
        .build()
        .map_err(|e| format!("UPDATER_BUILD_FAILED: {e}"))?
        .check()
        .await
        .map_err(|e| format!("UPDATER_CHECK_FAILED: {e}"))?;
    match update {
        Some(u) => Ok(serde_json::json!({
            "version": u.version,
            "currentVersion": u.current_version,
            "body": u.body,
        })),
        None => Ok(serde_json::json!({ "version": null, "currentVersion": null, "notes": null })),
    }
}

/// 用最近一次成功的端点构建更新并下载安装（Windows NSIS 静默更新）。
/// 安装完成后应用必须重启/退出，本函数不返回有效值。
pub async fn download_and_install(app: tauri::AppHandle, endpoint: &str) -> Result<serde_json::Value, String> {
    let url = Url::parse(endpoint).map_err(|e| format!("ENDPOINT_PARSE_FAILED: {e}"))?;
    let update = app
        .updater_builder()
        .endpoints(vec![url])
        .map_err(|e| format!("ENDPOINTS_SET_FAILED: {e}"))?
        .build()
        .map_err(|e| format!("UPDATER_BUILD_FAILED: {e}"))?
        .check()
        .await
        .map_err(|e| format!("UPDATER_CHECK_FAILED: {e}"))?
        .ok_or_else(|| "NO_UPDATE_AVAILABLE".to_string())?;
    let version = update.version.clone();
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|e| format!("UPDATER_INSTALL_FAILED: {e}"))?;
    Ok(serde_json::json!({ "installedVersion": version }))
}
