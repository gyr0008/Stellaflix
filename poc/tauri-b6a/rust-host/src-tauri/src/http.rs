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
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use tiny_http::{Header, Method, Request, Response, Server, StatusCode};

use crate::POC_LOCAL_FILE_TOKEN;

const INDEX_FILE: &str = "index.html";
// Range 长度上限：仍保留防滥用，但不再一次性分配这公量内存（见下方流式写出）。
const MAX_RANGE_BYTES: u64 = 512 * 1024 * 1024;
// 并发连接上限：无上限时几十个并发 Range 足以把宿主内存打爆。
const MAX_INFLIGHT: usize = 16;

pub fn serve(root: PathBuf, port: u16) -> Result<(), String> {
    let addr = format!("127.0.0.1:{port}");
    let server = Server::http(&addr).map_err(|e| format!("http listen {addr} failed: {e}"))?;
    let server = Arc::new(server);
    let root = Arc::new(root);
    let in_flight = Arc::new(AtomicUsize::new(0));

    loop {
        match server.try_recv() {
            Ok(Some(request)) => {
                let root = Arc::clone(&root);
                let in_flight = Arc::clone(&in_flight);
                thread::spawn(move || {
                    if in_flight.fetch_add(1, Ordering::SeqCst) >= MAX_INFLIGHT {
                        in_flight.fetch_sub(1, Ordering::SeqCst);
                        let _ = respond_empty(request, 503, "text/plain", "Too Many Requests");
                        return;
                    }
                    let _ = handle(request, &root);
                    in_flight.fetch_sub(1, Ordering::SeqCst);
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
    let mime = mime_guess::from_path(&file_path).first_or_octet_stream().to_string();
    if method == Method::Head {
        return respond_bytes(request, 200, &mime, &[], None);
    }
    respond_file_stream(request, &file_path, &mime)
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
    let mime = mime_guess::from_path(&target).first_or_octet_stream().to_string();
    if total == 0 {
        // 空文件：若继续走 Range 分支会算出 length=1，写出 0 字节却声明 1 字节，
        // 媒体元素会一直等字节而挂住。
        respond_bytes(request, 200, &mime, &[], None)?;
        return Ok(());
    }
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

    // 流式写出：先 seek 再 take(length)，内存峰值与 Range 长度无关，
    // 否则 36 MB 的 FLAC 会同时存在「整文件 Vec + 响应 to_vec 副本」两份。
    let Ok(mut file) = std::fs::File::open(&target) else {
        respond_empty(request, 404, "text/plain", "Not Found")?;
        return Ok(());
    };
    file.seek(std::io::SeekFrom::Start(start)).map_err(|e| e.to_string())?;

    let mut headers = base_headers(&mime, content_range.as_deref());
    headers.push(Header::from_bytes(&b"Content-Length"[..], length.to_string().as_bytes()).unwrap());
    let reader = file.take(length);
    let response = Response::new(StatusCode(status), headers, reader, usize::try_from(length).ok(), None);
    request.respond(response).map_err(|e| e.to_string())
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
        !root_path.as_os_str().is_empty() && normalized_target.starts_with(&root_path)
    })
}

/// 组件级归一化：折叠 `.` / `..` 并统一大小写。
/// 必须用 `Path::starts_with` 做组件级前缀比较：字符串前缀比较会让
/// `C:\…\Music` 误命中 `C:\…\Music2`，`Music/../Music2/x` 也会越权。
fn normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for c in path.components() {
        match c {
            Component::ParentDir => {
                out.pop();
            }
            Component::CurDir => {}
            Component::Normal(seg) => out.push(seg.to_string_lossy().to_lowercase()),
            other => out.push(other.as_os_str().to_string_lossy().to_lowercase()),
        }
    }
    out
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

fn base_headers(mime: &str, content_range: Option<&str>) -> Vec<Header> {
    let mut headers = vec![
        Header::from_bytes(&b"Content-Type"[..], mime.as_bytes()).unwrap(),
        Header::from_bytes(&b"Accept-Ranges"[..], &b"bytes"[..]).unwrap(),
        Header::from_bytes(&b"Cache-Control"[..], &b"no-store"[..]).unwrap(),
        Header::from_bytes(&b"Access-Control-Allow-Origin"[..], &b"*"[..]).unwrap(),
    ];
    if let Some(range) = content_range {
        headers.push(Header::from_bytes(&b"Content-Range"[..], range.as_bytes()).unwrap());
    }
    headers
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
    for header in base_headers(mime, content_range) {
        response.add_header(header);
    }
    request.respond(response).map_err(|e| e.to_string())
}

// 静态资源也走流式，避免大 JS/CSS 出现双份内存。
fn respond_file_stream(request: Request, path: &Path, mime: &str) -> Result<(), String> {
    let len = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    let Ok(file) = std::fs::File::open(path) else {
        respond_empty(request, 404, "text/plain", "Not Found")?;
        return Ok(());
    };
    let mut headers = base_headers(mime, None);
    headers.push(Header::from_bytes(&b"Content-Length"[..], len.to_string().as_bytes()).unwrap());
    let response = Response::new(StatusCode(200), headers, file, usize::try_from(len).ok(), None);
    request.respond(response).map_err(|e| e.to_string())
}
