'use strict';

/**
 * Stellaflare 影视态 — 主进程协议适配层 (protocol-adapters.js)
 * ----------------------------------------------------------------------------
 * 把各媒体服务器 / 网盘 / WebDAV 的协议归一化成统一的"播放清单"结构，供
 * huilian-page.js 渲染和 mpv-controller 播放。
 *
 * 统一输出结构（对齐 huilian-providers.js 的 manifest 契约）：
 *   {
 *     id: string,
 *     title: string,
 *     durationSec: number,
 *     mimeType: string,
 *     kind: 'vod' | 'live' | 'collection',
 *     source: 'emby' | 'alist' | 'aliyun' | 'webdav',
 *     url: string,                // 最终播放 URL（直链或 m3u8）
 *     extra: any,                 // 适配器私有扩展
 *   }
 *
 * 设计原则：
 *   - 主进程侧跑（Node http/https 模块），渲染进程不直接跨域请求
 *   - 鉴权凭据由渲染进程通过 IPC 传入，不落盘
 *   - 每个适配器独立文件，可插拔
 *
 * Batch 6（安全修复）：
 *   - httpRequest 3xx 跳转有次数上限（network.maxRedirects，默认 5）；
 *     跨 host 跳转剥离 Authorization / X-Emby-* / token 等敏感头，同源跳转保留。
 *   - Emby itemId/base 改用 URL 解析，GUID 形 id 不再被 `\w` 正则裁断。
 *
 * Batch E2（余烬清理）：
 *   - 重定向 Location 仅允许 http:/https: scheme，file:/ftp:/gopher: 等一律拒绝；
 *   - 敏感头清单扩充 sign/signature/x-signature/x-amz- 前缀/x-alist-token/x-alipan-token；
 *   - 响应体累积加上限 network.maxResponseBytes（默认 2 MiB），超限 req.destroy + reject；
 *   - 明确不做内网/回环目标拦截（NAS、本地 Jellyfin/Emby 场景依赖私网地址）。
 *
 * 现状说明（Batch 6 处置结论）：截至本批，四个适配器在渲染层仍无调用方；
 * 保留为可复用能力层，但已在 ipc-video.js 按 video-config.protocols.*.enabled
 * 接入禁用门禁（未配置时默认放行）。若后续确认永久不用，可按仓库归档惯例下线。
 */

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

let _config = null;
function setConfig(cfg) { _config = cfg; }

// -----------------------------------------------------------------------
//  通用 HTTP 请求
// -----------------------------------------------------------------------
// 跳转敏感头：跨 host（origin 变化）跳转时必须剥离，避免凭据被转发到第三方主机。
const SENSITIVE_HEADERS = new Set([
  'authorization', 'proxy-authorization', 'cookie',
  'x-emby-authorization', 'x-emby-token', 'token', 'api_key', 'apikey', 'x-api-key',
  'api-key', 'x-auth-token', 'x-access-token',
  // E2：签名 / 网盘会话凭据族（alist/alipan token、AWS 签名头）
  'sign', 'signature', 'x-signature',
  'x-alist-token', 'x-alipan-token',
]);

/** x-amz-* 为前缀匹配（AWS 签名与会话凭据，如 x-amz-security-token/x-amz-date/x-amz-content-sha256），其余按精确名。 */
function isSensitiveHeader(name) {
  const k = String(name == null ? '' : name).toLowerCase();
  return SENSITIVE_HEADERS.has(k) || k.indexOf('x-amz-') === 0;
}

/** 默认跳转上限：既防无限递归，也限制慢速放大攻击面。 */
const DEFAULT_MAX_REDIRECTS = 5;

/** 规范化跳转上限：仅接受正有限数字，非法值回退默认（避免字符串静默旁路）。 */
function resolveMaxRedirects(cfgValue) {
  const n = Number(cfgValue);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_MAX_REDIRECTS;
}

/** 默认响应体上限 2 MiB：防超大响应把主进程内存打爆（慢速/放大攻击面）。 */
const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

/** 规范化响应体上限：仅接受正有限数字，非法值回退默认（与 maxRedirects 同风格）。 */
function resolveMaxResponseBytes(cfgValue) {
  const n = Number(cfgValue);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_MAX_RESPONSE_BYTES;
}

function isSameOrigin(a, b) {
  try { return new URL(a).origin === new URL(b).origin; } catch (_) { return false; }
}

/** 这些 3xx 在跨 host 跳转时按通用客户端语义降级为 GET 且不携带正文。 */
const REDIRECT_BODYLESS = new Set([301, 302, 303]);

function httpRequest(url, opts) {
  opts = opts || {};
  // _redirects 为内部递归入参，不对外暴露
  const redirects = opts._redirects || 0;
  const maxRedirects = resolveMaxRedirects(_config?.network?.maxRedirects);
  const mod = url.startsWith('https') ? https : http;
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const headers = Object.assign({ 'User-Agent': _config?.network?.userAgent || 'Stellaflix/0.1.0 Video' }, opts.headers || {});
    const reqOpts = { hostname: u.hostname, port: u.port || (u.protocol === 'https:' ? 443 : 80), path: u.pathname + u.search, method: opts.method || 'GET', headers };
    const req = mod.request(reqOpts, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        if (redirects >= maxRedirects) {
          if (typeof res.destroy === 'function') res.destroy();
          return reject(new Error('http redirects exceeded'));
        }
        let next;
        try { next = new URL(res.headers.location, url).href; }
        catch (_) {
          if (typeof res.destroy === 'function') res.destroy();
          return reject(new Error('invalid redirect location'));
        }
        // E2：仅允许 http/https 跳转——file:/ftp:/gopher: 等一律拒绝，错误信息不得含原始 URL
        const nextProto = new URL(next).protocol;
        if (nextProto !== 'http:' && nextProto !== 'https:') {
          if (typeof res.destroy === 'function') res.destroy();
          return reject(new Error('unsupported redirect scheme'));
        }
        const nextOpts = Object.assign({}, opts, { _redirects: redirects + 1 });
        // 仅在跨 host 跳转时剥敏感头；同源跳转保留鉴权（如 Emby 站内重定向）
        if (!isSameOrigin(url, next)) {
          const kept = {};
          for (const k of Object.keys(nextOpts.headers || {})) {
            if (!isSensitiveHeader(k)) kept[k] = nextOpts.headers[k];
          }
          nextOpts.headers = kept;
          // 正文不得随跨 host 跳转外泄：301/302/303 降级为 GET 并丢弃 body；
          // 其余 3xx（含要求保持 method 的 307/308）同样丢弃 body，仅保留 method。
          delete nextOpts.body;
          if (REDIRECT_BODYLESS.has(res.statusCode)) nextOpts.method = 'GET';
        }
        // 中间跳转响应无需保留，及时排空以释放连接
        if (typeof res.resume === 'function') res.resume();
        return httpRequest(next, nextOpts).then(resolve, reject);
      }
      let data = '';
      // E2：响应体累积加上限（默认 2 MiB，可配 network.maxResponseBytes）；超限即断连拒绝。
      // 计数按解码后字符长度近似（utf8 多字节会低估），上限是内存护栏而非精确字节审计。
      const maxResponseBytes = resolveMaxResponseBytes(_config?.network?.maxResponseBytes);
      let receivedBytes = 0;
      let aborted = false;
      res.setEncoding('utf8');
      res.on('data', d => {
        receivedBytes += d.length;
        if (receivedBytes > maxResponseBytes) {
          aborted = true;
          if (typeof req.destroy === 'function') req.destroy();
          return reject(new Error('http response too large'));
        }
        data += d;
      });
      res.on('end', () => {
        if (aborted) return;
        resolve({ status: res.statusCode, body: data, headers: res.headers });
      });
    });
    req.on('error', reject);
    req.setTimeout(_config?.network?.timeout || 30000, () => req.destroy(new Error('http timeout')));
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

function jsonRequest(url, opts) {
  return httpRequest(url, opts).then(r => {
    try { return JSON.parse(r.body); } catch (e) { return r.body; }
  });
}

// -----------------------------------------------------------------------
//  Emby / Jellyfin
// -----------------------------------------------------------------------
const emby = {
  async resolve(url, creds) {
    // url 约定：{origin}[/{子路径}]/{itemId}，例如 http://server:8096/{itemId}
    // 或反向代理子路径 http://host/emby/{itemId}；base 为 origin + 子路径
    // 用 URL 解析，避免旧 `split('/').pop()` + `\w+` 正则把 GUID 的连字符裁断、
    // 也不再把端口号误当 itemId。
    const u = new URL(url);
    const segments = u.pathname.split('/').filter(Boolean);
    if (segments.length === 0) throw new Error('Emby URL 缺少 itemId');
    const itemId = segments[segments.length - 1];
    const basePath = segments.slice(0, -1).join('/');
    const base = u.origin + (basePath ? '/' + basePath : '');
    const authBody = JSON.stringify({ Username: creds.username, Pw: creds.password });
    const authRes = await httpRequest(base + '/Users/AuthenticateByName', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Emby-Authorization': 'MediaBrowser Client="Stellaflix"' },
      body: authBody,
    });
    const auth = JSON.parse(authRes.body);
    if (!auth.AccessToken) throw new Error('Emby 鉴权失败');
    const token = auth.AccessToken;
    const userId = auth.User.Id;
    const headers = { 'X-Emby-Token': token };
    const itemRes = await httpRequest(base + '/Items/' + itemId, { headers });
    const item = JSON.parse(itemRes.body);
    const ms = (item.MediaSources || [])[0];
    if (!ms) throw new Error('无媒体源');
    const streamExt = ms.Container || 'mp4';
    const streamUrl = base + '/Videos/' + itemId + '/stream.' + streamExt +
                     '?static=true&api_key=' + encodeURIComponent(token) + '&MediaSourceId=' + ms.Id;
    return {
      id: 'emby-' + itemId,
      title: item.Name || 'emby',
      durationSec: ms.RunTimeTicks ? ms.RunTimeTicks / 1e7 : 0,
      mimeType: 'video/' + streamExt,
      kind: 'vod',
      source: 'emby',
      url: streamUrl,
      extra: { item, ms, token, base },
    };
  },
};

// -----------------------------------------------------------------------
//  Alist
// -----------------------------------------------------------------------
const alist = {
  async resolve(url, token) {
    // url 形如 http://alist.example.com/d/路径/file.mp4
    const u = new URL(url);
    const base = u.origin;
    const filePath = decodeURIComponent(u.pathname.replace(/^\/d/, ''));
    const body = JSON.stringify({ path: filePath, password: '' });
    const res = await jsonRequest(base + '/api/fs/get', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': token || '' },
      body,
    });
    if (res.code !== 200) throw new Error('Alist 解析失败: ' + res.message);
    const data = res.data || {};
    return {
      id: 'alist-' + filePath,
      title: data.name || filePath,
      durationSec: 0,
      mimeType: 'video/' + ((data.name || '').split('.').pop() || 'mp4'),
      kind: 'vod',
      source: 'alist',
      url: (data.raw_url || (base + '/d' + filePath)),
      extra: { data, base, token },
    };
  },
};

// -----------------------------------------------------------------------
//  阿里云盘
// -----------------------------------------------------------------------
const aliyun = {
  async resolve(fileId, driveId, refreshToken) {
    if (!refreshToken) throw new Error('需要 refresh_token');
    const tkRes = await jsonRequest('https://auth.aliyundrive.com/v2/account/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: refreshToken }),
    });
    const accessToken = tkRes.access_token;
    const dlRes = await jsonRequest('https://api.aliyundrive.com/v2/file/get_download_url', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + accessToken },
      body: JSON.stringify({ file_id: fileId, drive_id: driveId || 'default' }),
    });
    if (!dlRes.url) throw new Error('获取下载 URL 失败');
    return {
      id: 'aliyun-' + fileId,
      title: 'aliyun-' + fileId,
      durationSec: 0,
      mimeType: 'video/mp4',
      kind: 'vod',
      source: 'aliyun',
      url: dlRes.url,
      contentLength: dlRes.size,
      extra: { dl: dlRes, tk: tkRes },
    };
  },
};

// -----------------------------------------------------------------------
//  WebDAV
// -----------------------------------------------------------------------
const webdav = {
  async resolve(url, creds) {
    // WebDAV 直接返回 URL，由 mpv 原生支持 http Range
    const ext = (url.split('/').pop() || '').split('.').pop() || 'mp4';
    return {
      id: 'webdav-' + url,
      title: decodeURIComponent(url.split('/').pop() || 'webdav'),
      durationSec: 0,
      mimeType: 'video/' + ext,
      kind: 'vod',
      source: 'webdav',
      url,
      extra: { creds },
    };
  },
};

module.exports = { setConfig, emby, alist, aliyun, webdav };
