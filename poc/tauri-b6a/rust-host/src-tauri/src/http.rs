// Stellaflix PoC —— Rust 版本地 HTTP 服务（Batch 6A，rust-host 变体）。
// 只实现「真实页面 public/index.html 运行与本地播放」所需的最小面：
//   GET /                      → public/index.html
//   GET /<static>              → public/ 下静态资源（防目录穿越）
//   GET /api/local-file        → token + 授权根 + Range 的本地音频代理
//   GET /api/app/version       → 版本 JSON
//   GET /api/update/latest     → 更新探测 JSON（PoC 固定无更新）
// 其余路由 404。生产环境的 server.js 仍然包含完整业务路由，本文件不替代它。

use std::io::{Read, Seek};
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use tiny_http::{Header, Method, Request, Response, Server, StatusCode};

use crate::POC_LOCAL_FILE_TOKEN;

const INDEX_FILE: &str = "index.html";
const MAX_RANGE_BYTES: u64 = 512 * 1024 * 1024;

pub fn serve(root: PathBuf, port: u16) -> Result<(), String> {
    let addr = format!("127.0.0.1:{port}");
    let server = Server::http(&addr).map_err(|e| format!("http listen {addr} failed: {e}"))?;
    let server = Arc::new(server);
    let root = Arc::new(root);

    loop {
        match server.try_recv() {
            Ok(Some(request)) => {
                let root = Arc::clone(&root);
                thread::spawn(move || {
                    let _ = handle(request, &root);
                });
            }
            Ok(None) => thread::sleep(Duration::from_millis(2)),
            Err(err) => {
                eprintln!("[poc-http] accept error: {err}");
                thread::sleep(Duration::from_millis(20));
            }
        }
    }
}

fn handle(request: Request, root: &Path) -> Result<(), String> {
    let method = request.method().clone();
    if method != Method::Get && method != Method::Head {
        respond_empty(request, 405, "text/plain", "Method Not Allowed")?;
        return Ok(());
    }

    let raw_url = request.url().to_string();
    let path = raw_url.split('?').next().unwrap_or("/");
    let query = raw_url.splitn(2, '?').nth(1).unwrap_or("");

    match path {
        "/api/local-file" => return handle_local_file(request, query),
        "/api/app/version" => {
            let body = b"{\"name\":\"stellaflix-poc-rust-host\",\"version\":\"0.1.0\",\"channel\":\"poc\"}";
            return respond_bytes(request, 200, "application/json", body, None);
        }
        "/api/update/latest" => {
            let body = b"{\"ok\":true,\"available\":false,\"version\":\"0.1.0\",\"channel\":\"poc\"}";
            return respond_bytes(request, 200, "application/json", body, None);
        }
        _ => {}
    }

    let relative = sanitize_path(path);
    let mut file_path = root.join(&relative);
    if relative.is_empty() || path == "/" {
        file_path = root.join(INDEX_FILE);
    }
    if file_path.is_dir() {
        file_path = file_path.join(INDEX_FILE);
    }
    if !file_path.is_file() {
        respond_empty(request, 404, "text/plain", "Not Found")?;
        return Ok(());
    }
    let bytes = std::fs::read(&file_path).map_err(|e| e.to_string())?;
    let mime = mime_guess::from_path(&file_path).first_or_octet_stream().to_string();
    respond_bytes(request, 200, &mime, &bytes, None)
}

// 只允许 public/ 根内的相对路径，拒绝任何形式的上跳。
fn sanitize_path(path: &str) -> PathBuf {
    let decoded = percent_decode(path);
    let mut out = PathBuf::new();
    for part in decoded.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        let component = Path::new(part).components().next();
        match component {
            Some(Component::Normal(seg)) => out.push(seg),
            _ => continue,
        }
    }
    out
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hi = hex_value(bytes[i + 1]);
            let lo = hex_value(bytes[i + 2]);
            if let (Some(hi), Some(lo)) = (hi, lo) {
                out.push(hi * 16 + lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

fn handle_local_file(request: Request, query: &str) -> Result<(), String> {
    let params = parse_query(query);
    let token = params.iter().find(|(k, _)| k == "token").map(|(_, v)| v.clone()).unwrap_or_default();
    if token != POC_LOCAL_FILE_TOKEN {
        respond_empty(request, 403, "text/plain", "Forbidden")?;
        return Ok(());
    }
    let requested = params.iter().find(|(k, _)| k == "path").map(|(_, v)| v.clone()).unwrap_or_default();
    if requested.is_empty() {
        respond_empty(request, 404, "text/plain", "Not Found")?;
        return Ok(());
    }

    // 授权门：只放行 public 根之外的「已授权音乐根」内的文件。
    // PoC 的授权根来自环境变量 POC_MUSIC_ROOTS（分号分隔），未设置时拒绝一切（Fail-Closed）。
    let target = PathBuf::from(&requested);
    if !is_authorized(&target) {
        respond_empty(request, 403, "text/plain", "Forbidden")?;
        return Ok(());
    }
    if !target.is_file() {
        respond_empty(request, 404, "text/plain", "Not Found")?;
        return Ok(());
    }

    let total = target.metadata().map(|m| m.len()).unwrap_or(0);
    let range_header = request
        .headers()
        .iter()
        .find(|h| h.field.equiv("Range"))
        .map(|h| h.value.as_str().to_string());

    let mut status = 200u16;
    let mut start = 0u64;
    let mut end = total.saturating_sub(1);
    let mut content_range: Option<String> = None;

    if let Some(range) = range_header {
        match parse_range(&range, total) {
            Some((s, e)) => {
                status = 206;
                start = s;
                end = e.min(total.saturating_sub(1));
                content_range = Some(format!("bytes {start}-{end}/{total}"));
            }
            None => {
                let body = format!("bytes */{total}");
                respond_empty(request, 416, "text/plain", &body)?;
                return Ok(());
            }
        }
    }

    if end < start {
        respond_empty(request, 416, "text/plain", &format!("bytes */{total}"))?;
        return Ok(());
    }
    let length = end - start + 1;
    if length > MAX_RANGE_BYTES {
        respond_empty(request, 413, "text/plain", "Range Too Large")?;
        return Ok(());
    }

    let mut file = std::fs::File::open(&target).map_err(|e| e.to_string())?;
    file.seek(std::io::SeekFrom::Start(start)).map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; length as usize];
    file.read_exact(&mut buf).map_err(|e| e.to_string())?;

    let mime = mime_guess::from_path(&target).first_or_octet_stream().to_string();
    respond_bytes(request, status, &mime, &buf, content_range.as_deref())
}

fn is_authorized(target: &Path) -> bool {
    let roots: Vec<String> = std::env::var("POC_MUSIC_ROOTS")
        .unwrap_or_default()
        .split(';')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    if roots.is_empty() {
        return false;
    }
    let normalized_target = normalize(target);
    roots.iter().any(|root| {
        let root_path = normalize(Path::new(root));
        normalized_target.starts_with(&root_path)
    })
}

fn normalize(path: &Path) -> String {
    let mut out = PathBuf::new();
    for c in path.components() {
        match c {
            Component::ParentDir => {
                out.pop();
            }
            Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    out.to_string_lossy().replace('\\', "/").to_lowercase()
}

fn parse_range(header: &str, total: u64) -> Option<(u64, u64)> {
    let spec = header.strip_prefix("bytes=")?.trim();
    let mut parts = spec.splitn(2, ',');
    let first = parts.next()?.trim();
    if parts.next().is_some() {
        return None;
    }
    if let Some(rest) = first.strip_prefix('-') {
        let suffix: u64 = rest.trim().parse().ok()?;
        if suffix == 0 || total == 0 {
            return None;
        }
        let start = total.saturating_sub(suffix);
        return Some((start, total - 1));
    }
    let mut it = first.splitn(2, '-');
    let start_s = it.next()?.trim();
    let end_s = it.next().unwrap_or("").trim();
    let start: u64 = start_s.parse().ok()?;
    if start >= total {
        return None;
    }
    let end = if end_s.is_empty() {
        total - 1
    } else {
        end_s.parse::<u64>().ok()?.min(total - 1)
    };
    if end < start {
        return None;
    }
    Some((start, end))
}

fn parse_query(query: &str) -> Vec<(String, String)> {
    query
        .split('&')
        .filter(|pair| !pair.is_empty())
        .map(|pair| {
            let mut it = pair.splitn(2, '=');
            let k = it.next().unwrap_or("");
            let v = it.next().unwrap_or("");
            (percent_decode(k), percent_decode(v))
        })
        .collect()
}

fn respond_empty(request: Request, status: u16, mime: &str, body: &str) -> Result<(), String> {
    respond_bytes(request, status, mime, body.as_bytes(), None)
}

fn respond_bytes(
    request: Request,
    status: u16,
    mime: &str,
    body: &[u8],
    content_range: Option<&str>,
) -> Result<(), String> {
    let mut response = Response::from_data(body.to_vec()).with_status_code(StatusCode(status));
    response.add_header(Header::from_bytes(&b"Content-Type"[..], mime.as_bytes()).unwrap());
    response.add_header(Header::from_bytes(&b"Accept-Ranges"[..], &b"bytes"[..]).unwrap());
    response.add_header(Header::from_bytes(&b"Cache-Control"[..], &b"no-store"[..]).unwrap());
    response.add_header(Header::from_bytes(
        &b"Access-Control-Allow-Origin"[..],
        &b"*"[..],
    ).unwrap());
    if let Some(range) = content_range {
        response.add_header(Header::from_bytes(&b"Content-Range"[..], range.as_bytes()).unwrap());
    }
    request.respond(response).map_err(|e| e.to_string())
}
