'use strict';

/**
 * Stellaflare 影视态 — rqbit sidecar HTTP API 客户端 (stream-kernel/rqbit-client.js)
 * ----------------------------------------------------------------------------
 * 只负责「与本地 rqbit HTTP API 通信」，不做进程管理（见同目录 index.js）。
 *
 * 契约：
 *   - 合规边界：仅处理用户自行添加的磁力任务，BT 只为本机播放消费；不提供任何
 *     导航 / 搜索 / 站点入口；Basic Auth 凭据与完整 URL 绝不写日志。
 *   - 所有方法返回 { ok:true, data } / { ok:false, error }，error 一律是固定英文串；
 *   - 每个请求带 Authorization: Basic ...（凭据来自构造参数）；
 *   - 传输层异常不回显原始 message（可能含 host/端口等上下文），只做归一分类；
 *     遗留：index.js 抛出的 Error 文本可能含绝对路径，B2 桥接层须归一后再展示 UI。
 *
 * 实测端点（rqbit v9.1.0，见 _scratch/poc-b 与 B1 复核）：
 *   GET  /                                   → 可用 API 清单（探活用）
 *   GET  /torrents                           → 任务列表
 *   POST /torrents                           → 添加（body 为 magnet/http(s) 文本；
 *                                               query 支持 output_folder / overwrite / initial_peers）
 *   GET  /torrents/{id}                      → 详情（含 files）
 *   GET  /torrents/{id}/stats/v1             → 实时统计（进度/速率/peers）
 *   GET  /torrents/{id}/stream/{idx}         → Range 流
 *   POST /torrents/{id}/update_only_files    → {"only_files":[0,1]}
 *   POST /torrents/{id}/pause                → 暂停
 *   POST /torrents/{id}/start                → 续传（rqbit 的 resume 端点名是 start）
 *   POST /torrents/{id}/delete               → 删除任务并删文件
 *   POST /torrents/{id}/forget               → 删除任务但保留文件
 *
 * 与旧 POC 记录的差异：POC 只记了 torrents / stream / update_only_files 三个端点，
 * 本次用二进制自带 API 清单补齐了 pause/start/delete/forget/stats，命名以上表为准。
 *
 * 可测性：constructor 支持注入 transport({method,href,headers,body}) => Promise<{status,headers,body}>，
 * 便于 node:test + vm 沙盒确定性覆盖超时/非 2xx/头信息；不注入时走真实 node:http。
 */

const http = require('http');

// C1：默认单请求超时抬到 30s，对齐 add/元数据阶段预算下限（B5 真机登记建议）。
// 旧默认 15s 已贴近公网 magnet 元数据解析实测 14~15s，弱网下会先于桥接层预算超时。
const DEFAULT_TIMEOUT_MS = 30000;
const DEFAULT_BASE_URL = 'http://127.0.0.1:3030';

// R2-2 冷启动预热（prefetch）口径：只拉首个小区间用于「暖内核 + 催首片」，
// 不是下载；默认 256KiB 上限、20s 超时，均为可覆盖的保守值。
const DEFAULT_PREFETCH_BYTES = 262144;
const MAX_PREFETCH_BYTES = 1048576;
const DEFAULT_PREFETCH_TIMEOUT_MS = 20000;

/** 固定错误串（不含任何 URL / 凭据信息）。 */
const ERR = {
  TIMEOUT: 'RQBIT_TIMEOUT',
  REFUSED: 'RQBIT_CONNECT_REFUSED',
  REQUEST: 'RQBIT_REQUEST_FAILED',
  BAD_RESPONSE: 'RQBIT_BAD_RESPONSE',
  BAD_JSON: 'RQBIT_INVALID_JSON',
  NO_ID: 'RQBIT_ADD_NO_ID',
  ARG: 'RQBIT_INVALID_ARGUMENT',
  RANGE: 'RQBIT_INVALID_RANGE',
  MAGNET: 'RQBIT_INVALID_MAGNET',
};

/** 把传输层异常归一成固定错误串，绝不回显原始 message（可能含 host/端口等敏感上下文）。 */
function classifyError(err) {
  const e = err || {};
  const msg = String(e.message || '');
  if (e.code === 'ECONNREFUSED' || e.code === 'ENOTFOUND' || e.code === 'EAI_AGAIN') return ERR.REFUSED;
  if (e.code === 'ETIMEDOUT' || e.code === 'ESOCKETTIMEDOUT' || /timeout/i.test(msg)) return ERR.TIMEOUT;
  return ERR.REQUEST;
}

/**
 * 构造**显式起点**的 Range 头（`bytes=<start>-<end>`）。
 * rqbit v9.1.0 实测不支持 suffix range（`bytes=-N`，见 R2-2 登记），因此这里拒绝一切
 * suffix / 负起点形态：调用方必须给出确定区间，避免把「静默失败」写进播放链路。
 * 只接受**数字型**非负安全整数（不做字符串强制转换），且 end>=start、end 不溢出。
 * @param {number} start 起始字节（含）
 * @param {number} end   结束字节（含），必须 >= start
 * @throws {Error} 'RQBIT_INVALID_RANGE'
 */
function streamRangeHeader(start, end) {
  const s = start;
  const e = end;
  if (typeof s !== 'number' || typeof e !== 'number'
      || !Number.isSafeInteger(s) || !Number.isSafeInteger(e)
      || s < 0 || e < s) {
    throw new Error('RQBIT_INVALID_RANGE');
  }
  return 'bytes=' + s + '-' + e;
}

/** pathname + query（键值均 encode；缺省 query 为空）。 */
function buildPath(pathname, query) {
  let p = String(pathname || '');
  if (!p.startsWith('/')) p = '/' + p;
  if (query && typeof query === 'object') {
    const usp = new URLSearchParams();
    for (const k of Object.keys(query)) {
      const v = query[k];
      if (v === undefined || v === null || v === '') continue;
      usp.append(k, String(v));
    }
    const s = usp.toString();
    if (s) p += (p.indexOf('?') >= 0 ? '&' : '?') + s;
  }
  return p;
}

function parseJsonBody(text) {
  if (text === undefined || text === null || text === '') return null;
  try { return JSON.parse(text); } catch (_) { return undefined; }
}

/**
 * @param {object} cfg
 * @param {string} cfg.baseUrl        rqbit HTTP API 基址，如 http://127.0.0.1:34521
 * @param {string} cfg.authUser       Basic Auth 用户名
 * @param {string} cfg.authPassword   Basic Auth 口令
 * @param {number} [cfg.timeoutMs]    单请求超时（默认 30000，可用单次 opts.timeoutMs 覆盖）
 * @param {Function} [cfg.transport]  测试注入的传输层
 */
function createRqbitClient(cfg) {
  const c = cfg && typeof cfg === 'object' ? cfg : {};
  const baseUrl = String(c.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  let parsedBase;
  try {
    parsedBase = new URL(baseUrl);
  } catch (_) {
    throw new Error('RQBIT_INVALID_BASE_URL');
  }
  if (!/^https?:$/.test(parsedBase.protocol)) throw new Error('RQBIT_INVALID_BASE_URL');

  const authUser = c.authUser === undefined || c.authUser === null ? '' : String(c.authUser);
  const authPassword = c.authPassword === undefined || c.authPassword === null ? '' : String(c.authPassword);
  const timeoutMs = Number.isFinite(Number(c.timeoutMs)) && Number(c.timeoutMs) > 0
    ? Number(c.timeoutMs) : DEFAULT_TIMEOUT_MS;
  const authorization = 'Basic ' + Buffer.from(authUser + ':' + authPassword).toString('base64');
  // 默认传输层：允许单次请求用 opts.timeoutMs 覆盖（addMagnet 弱网元数据解析用），
  // 未显式给出时回落客户端级 timeoutMs。注入的 transport 自行处理该字段。
  const defaultTransport = (opts) => httpTransport(opts,
    Number.isFinite(Number(opts && opts.timeoutMs)) && Number(opts.timeoutMs) > 0
      ? Number(opts.timeoutMs) : timeoutMs);
  const transport = typeof c.transport === 'function' ? c.transport : defaultTransport;
  // 原始流打开器：仅 prefetch 使用（Range 拉首片）。与 transport 分开，因为 transport
  // 会把响应体整块读进内存（JSON API 场景），不能用于长流。测试可注入 cfg.openStream。
  const openStream = typeof c.openStream === 'function' ? c.openStream : defaultOpenStream;

  /** 底层请求：返回 {status, headers, body}；异常向上传到 classify。 */
  async function rawRequest(method, pathname, opts) {
    const o = opts || {};
    const pathWithQuery = buildPath(pathname, o.query);
    const headers = { Authorization: authorization };
    if (o.contentType) headers['Content-Type'] = o.contentType;
    return await transport({
      method,
      href: baseUrl + pathWithQuery,
      path: pathWithQuery,
      headers,
      body: o.body === undefined ? null : o.body,
      timeoutMs: o.timeoutMs,
    });
  }

  /** 统一收口：2xx → {ok:true,data}；其余 → {ok:false,error}。 */
  async function requestJson(method, pathname, opts) {
    let res;
    try {
      res = await rawRequest(method, pathname, opts);
    } catch (err) {
      return { ok: false, error: classifyError(err) };
    }
    if (!res || typeof res.status !== 'number') return { ok: false, error: ERR.BAD_RESPONSE };
    if (res.status < 200 || res.status >= 300) return { ok: false, error: 'HTTP_' + res.status };
    const data = parseJsonBody(res.body);
    if (data === undefined) return { ok: false, error: ERR.BAD_JSON };
    return { ok: true, data };
  }

  /** 探活：GET / 返回 API 清单（含 server/version）。 */
  async function health() {
    return await requestJson('GET', '/');
  }

  /** 任务列表（摘要，已 camelCase 化）。 */
  async function list() {
    const r = await requestJson('GET', '/torrents');
    if (!r.ok) return r;
    const arr = Array.isArray(r.data && r.data.torrents) ? r.data.torrents : [];
    return { ok: true, data: arr.map(normalizeSummary) };
  }

  /** 任务详情（含文件列表）。 */
  async function info(id) {
    if (id === undefined || id === null || id === '') return { ok: false, error: ERR.ARG };
    const r = await requestJson('GET', '/torrents/' + encodeURIComponent(id));
    if (!r.ok) return r;
    return { ok: true, data: normalizeDetails(r.data) };
  }

  /** 实时统计：进度、速率、连接数。 */
  async function stats(id) {
    if (id === undefined || id === null || id === '') return { ok: false, error: ERR.ARG };
    const r = await requestJson('GET', '/torrents/' + encodeURIComponent(id) + '/stats/v1');
    if (!r.ok) return r;
    return { ok: true, data: normalizeStats(id, r.data) };
  }

  /**
   * 添加磁力：body 为原始 magnet 文本；返回 torrent id。
   * rqbit 会同步等待元数据解析，弱网下耗时可长达十余秒，故支持单次请求超时覆盖。
   * @param {string} magnet
   * @param {{outputFolder?:string, overwrite?:boolean, initialPeers?:string[], timeoutMs?:number}} [options]
   *   timeoutMs：本次 add 请求专用超时（缺省用客户端默认，应 ≥30s 的元数据预算下限）
   */
  async function addMagnet(magnet, options) {
    if (typeof magnet !== 'string' || !magnet.trim()) return { ok: false, error: ERR.MAGNET };
    const o = options || {};
    const query = {};
    if (o.outputFolder) query.output_folder = String(o.outputFolder);
    if (o.overwrite === true) query.overwrite = 'true';
    if (Array.isArray(o.initialPeers) && o.initialPeers.length) {
      query.initial_peers = o.initialPeers.map(String).join(',');
    }
    const reqOpts = { body: magnet, contentType: 'text/plain', query };
    if (Number.isFinite(Number(o.timeoutMs)) && Number(o.timeoutMs) > 0) {
      reqOpts.timeoutMs = Number(o.timeoutMs);
    }
    const r = await requestJson('POST', '/torrents', reqOpts);
    if (!r.ok) return r;
    const id = r.data && typeof r.data === 'object' && r.data.id !== undefined && r.data.id !== null
      ? r.data.id : null;
    if (id === null) return { ok: false, error: ERR.NO_ID };
    return { ok: true, data: id };
  }

  /** 选择性下载：only_files 为文件下标数组。 */
  async function updateOnlyFiles(id, indexes) {
    if (id === undefined || id === null || id === '') return { ok: false, error: ERR.ARG };
    if (!Array.isArray(indexes) || indexes.length === 0
        || !indexes.every((n) => Number.isInteger(n) && n >= 0)) {
      return { ok: false, error: ERR.ARG };
    }
    const r = await requestJson('POST', '/torrents/' + encodeURIComponent(id) + '/update_only_files', {
      body: JSON.stringify({ only_files: indexes }), contentType: 'application/json',
    });
    if (!r.ok) return r;
    return { ok: true, data: { id, onlyFiles: indexes.slice() } };
  }

  /** 暂停。 */
  async function pause(id) {
    if (id === undefined || id === null || id === '') return { ok: false, error: ERR.ARG };
    const r = await requestJson('POST', '/torrents/' + encodeURIComponent(id) + '/pause');
    if (!r.ok) return r;
    return { ok: true, data: { id, paused: true } };
  }

  /** 续传（rqbit 端点名为 start）。 */
  async function resume(id) {
    if (id === undefined || id === null || id === '') return { ok: false, error: ERR.ARG };
    const r = await requestJson('POST', '/torrents/' + encodeURIComponent(id) + '/start');
    if (!r.ok) return r;
    return { ok: true, data: { id, paused: false } };
  }

  /**
   * 移除任务。
   * @param {string|number} id
   * @param {{deleteFiles?:boolean}} [options] 默认 false（等价 forget，保留文件）
   */
  async function remove(id, options) {
    if (id === undefined || id === null || id === '') return { ok: false, error: ERR.ARG };
    const del = !!(options && options.deleteFiles === true);
    const ep = del ? 'delete' : 'forget';
    const r = await requestJson('POST', '/torrents/' + encodeURIComponent(id) + '/' + ep);
    if (!r.ok) return r;
    return { ok: true, data: { id, deleted: del } };
  }

  /**
   * R2-2 冷启动预热：对 `/torrents/{id}/stream/{idx}` 发一个小 Range 请求，
   * 让 rqbit 提前向 peer 取回首片，避免用户点播放/seek 时首个区间因哈希校验阻塞。
   * 语义是「暖内核」，不是下载：默认最多收 256KiB，且响应头与 body 两阶段都有超时
   * （默认各 20s）；一旦暖到字节即视为成功并主动断开，失败只返回固定错误串。
   * 调用方（主进程）只记日志、不影响加任务结果。
   * 另：rqbit v9.1.0 实测不支持 suffix range（`bytes=-N`），故这里一律构造显式起点区间
   * （经 streamRangeHeader 校验）。
   *
   * @param {string|number} id
   * @param {{fileIndex?:number, start?:number, maxBytes?:number, timeoutMs?:number}} [options]
   */
  async function prefetch(id, options) {
    if (id === undefined || id === null || id === '') return { ok: false, error: ERR.ARG };
    const o = options || {};
    const idx = Number.isInteger(o.fileIndex) && o.fileIndex >= 0 ? o.fileIndex : 0;
    const maxBytes = Math.max(1, Math.min(
      Number.isFinite(Number(o.maxBytes)) && Number(o.maxBytes) > 0 ? Math.floor(Number(o.maxBytes)) : DEFAULT_PREFETCH_BYTES,
      MAX_PREFETCH_BYTES));
    // 起点只接受安全整数：内部调用固定传 0，这里只是把不变量固化，避免拼出荒谬 Range。
    const startNum = Number(o.start);
    const start = Number.isSafeInteger(startNum) && startNum >= 0 ? startNum : 0;
    const timeoutMs = Number.isFinite(Number(o.timeoutMs)) && Number(o.timeoutMs) > 0
      ? Number(o.timeoutMs) : DEFAULT_PREFETCH_TIMEOUT_MS;
    let rangeHeader;
    try {
      // 预留 maxBytes-1 的终点空间，避免 start 接近安全整数上限时算出溢出终点
      if (start > Number.MAX_SAFE_INTEGER - (maxBytes - 1)) return { ok: false, error: ERR.ARG };
      rangeHeader = streamRangeHeader(start, start + maxBytes - 1);
    } catch (_) {
      return { ok: false, error: ERR.RANGE };
    }
    const href = baseUrl + buildPath('/torrents/' + encodeURIComponent(id) + '/stream/' + idx);
    const headers = { Authorization: authorization, Range: rangeHeader };

    let opened;
    try {
      opened = await openStream({ href, method: 'GET', headers, timeoutMs });
    } catch (err) {
      return { ok: false, error: classifyError(err) };
    }
    const status = opened.status;
    const openedHeaders = (opened && opened.headers && typeof opened.headers === 'object') ? opened.headers : {};
    if (status !== 200 && status !== 206) {
      // 排空并断开，避免错误响应被服务端挂着导致套接字游离
      try { opened.res && opened.res.resume && opened.res.resume(); } catch (_) {}
      try { opened.res && opened.res.destroy && opened.res.destroy(); } catch (_) {}
      return { ok: false, error: 'HTTP_' + status };
    }
    const res = opened.res;
    // 注入的 openStream 若直接给 Buffer/字符串体（无事件接口），按长度判定：0 字节不算暖成功。
    if (!res || typeof res.on !== 'function') {
      const len = res && res.length !== undefined ? res.length : (res ? String(res).length : 0);
      return len > 0
        ? { ok: true, data: { status, contentRange: String(openedHeaders['content-range'] || ''), receivedBytes: len } }
        : { ok: false, error: ERR.REQUEST };
    }
    return await new Promise((resolve) => {
      let got = 0;
      let done = false;
      let deadline = null;
      const finish = (ok, errCode) => {
        if (done) return;
        done = true;
        if (deadline) clearTimeout(deadline);
        try { res.destroy && res.destroy(); } catch (_) {}
        resolve(ok
          ? { ok: true, data: { status, contentRange: String(openedHeaders['content-range'] || ''), receivedBytes: got } }
          : { ok: false, error: errCode || ERR.REQUEST });
      };
      // P1：响应头到达后 body 阶段同样要有界——冷启动时 rqbit 可能回 206 却迟迟不给字节，
      // 没有这道截止，Promise 会永久挂起、socket 累积。已暖到字节则视为成功。
      deadline = setTimeout(() => finish(got > 0, ERR.TIMEOUT), timeoutMs);
      res.on('data', (chunk) => {
        got += chunk.length;
        if (got >= maxBytes) finish(true);
      });
      res.on('end', () => finish(got > 0));
      res.on('error', () => finish(false));
      res.on('close', () => finish(got > 0));
    });
  }

  /**
   * 本地流 URL（含 Basic Auth userinfo）——**仅限主进程内部使用**。
   * B2 凭据收紧后不再经 IPC 下发渲染层：渲染层只拿 redactedStreamUrl()，
   * 认证头由主进程在创建 mpv overlay 时按 taskId 注入 --http-header-fields。
   * 调用方不得把它写日志 / 回传 renderer / 放进持久化索引。
   */
  function streamUrl(id, idx) {
    const u = new URL(baseUrl);
    u.pathname = '/torrents/' + encodeURIComponent(id) + '/stream/' + encodeURIComponent(idx);
    u.username = encodeURIComponent(authUser);
    u.password = encodeURIComponent(authPassword);
    return u.toString();
  }

  /**
   * 认证头值（"Basic ..."）——仅返回给主进程桥接层，绝不进渲染层通道、
   * 不写日志、不落盘。
   */
  function authHeader() { return authorization; }

  /** 脱敏流 URL：仅 scheme://host:port/path，无任何凭据；可安全下发渲染层。 */
  function redactedStreamUrl(id, idx) {
    const u = new URL(baseUrl);
    u.pathname = '/torrents/' + encodeURIComponent(id) + '/stream/' + encodeURIComponent(idx);
    return u.toString();
  }

  /** 脱敏基址（scheme://host:port），供日志/状态展示。 */
  function redactedBaseUrl() {
    return new URL(baseUrl).origin;
  }

  return {
    // B3：provider 标记，供 ipc-video 桥接层识别内核形态（与 torrserver-client 同构）
    __provider: 'rqbit',
    health, list, info, stats, addMagnet, updateOnlyFiles,
    pause, resume, remove, prefetch, streamUrl, redactedStreamUrl, authHeader, redactedBaseUrl,
    __internals: { buildPath, classifyError, parseJsonBody, baseUrl },
  };
}

// 归一化（rqbit snake_case → 渲染层友好的 camelCase）
// 遗留：stats/v1 的 live.snapshot / live.download_speed 等子字段仅按 POC 实测样本映射，
// 未逐项真机验证；B2 接入 UI 前建议对多种状态（live/paused/finished/error）抽样核对。

function normalizeSummary(t) {
  if (!t || typeof t !== 'object') return t;
  return {
    id: t.id,
    infoHash: t.info_hash,
    name: t.name,
    outputFolder: t.output_folder,
    totalPieces: t.total_pieces,
  };
}

function normalizeDetails(d) {
  if (!d || typeof d !== 'object') return d;
  const files = Array.isArray(d.files) ? d.files.map((f, i) => ({
    index: i,
    name: f.name,
    size: f.length,
    included: f.included !== false,
    components: Array.isArray(f.components) ? f.components.slice() : [],
  })) : [];
  return {
    id: d.id,
    infoHash: d.info_hash,
    name: d.name,
    outputFolder: d.output_folder,
    totalPieces: d.total_pieces,
    files,
  };
}

function normalizeStats(id, s) {
  const live = s && s.live && typeof s.live === 'object' ? s.live : {};
  const snap = live.snapshot && typeof live.snapshot === 'object' ? live.snapshot : {};
  const peerStats = snap.peer_stats && typeof snap.peer_stats === 'object' ? snap.peer_stats : {};
  const dl = live.download_speed && typeof live.download_speed === 'object' ? live.download_speed : {};
  const ul = live.upload_speed && typeof live.upload_speed === 'object' ? live.upload_speed : {};
  return {
    id,
    state: s && typeof s.state === 'string' ? s.state : null,
    progressBytes: typeof s?.progress_bytes === 'number' ? s.progress_bytes : 0,
    totalBytes: typeof s?.total_bytes === 'number' ? s.total_bytes : 0,
    uploadedBytes: typeof s?.uploaded_bytes === 'number' ? s.uploaded_bytes : 0,
    finished: !!(s && s.finished),
    fileProgress: Array.isArray(s?.file_progress) ? s.file_progress.slice() : [],
    dlRateMbps: typeof dl.mbps === 'number' ? dl.mbps : 0,
    ulRateMbps: typeof ul.mbps === 'number' ? ul.mbps : 0,
    peers: {
      live: numOrZero(peerStats.live),
      queued: numOrZero(peerStats.queued),
      connecting: numOrZero(peerStats.connecting),
      seen: numOrZero(peerStats.seen),
      liveTcp: numOrZero(peerStats.live_tcp),
      liveUtp: numOrZero(peerStats.live_utp),
      liveSeeders: numOrZero(peerStats.live_seeders),
    },
    error: (s && s.error) ? String(s.error) : null,
  };
}

function numOrZero(v) { return typeof v === 'number' && Number.isFinite(v) ? v : 0; }

// ---------------------------------------------------------------------------
//  默认传输层（node:http）
// ---------------------------------------------------------------------------

/**
 * 原始流打开器：立即返回响应元信息与可中断的 res 流（不缓冲 body）。
 * prefetch 只取首片后在 finish 里 destroy，避免把整部影片读进内存。
 */
function defaultOpenStream(opts) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    let req = null;
    const done = (fn, v) => { if (!settled) { settled = true; if (timer) clearTimeout(timer); fn(v); } };
    try {
      req = http.request(opts.href, { method: opts.method, headers: opts.headers }, (res) => {
        done(resolve, { status: res.statusCode, headers: res.headers, res });
      });
    } catch (err) {
      done(reject, err);
      return;
    }
    timer = setTimeout(() => {
      try { req.destroy(new Error('timeout')); } catch (_) {}
      done(reject, Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }));
    }, opts.timeoutMs || DEFAULT_TIMEOUT_MS);
    req.on('error', (err) => done(reject, err));
    if (opts.body !== undefined && opts.body !== null) req.write(opts.body);
    req.end();
  });
}

function httpTransport(opts, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    const done = (fn, v) => { if (!settled) { settled = true; if (timer) clearTimeout(timer); fn(v); } };
    let req;
    try {
      req = http.request(opts.href, { method: opts.method, headers: opts.headers }, (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { data += chunk; });
        res.on('end', () => done(resolve, { status: res.statusCode, headers: res.headers, body: data }));
      });
    } catch (err) {
      done(reject, err);
      return;
    }
    timer = setTimeout(() => {
      try { req.destroy(new Error('timeout')); } catch (_) {}
      done(reject, Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }));
    }, timeoutMs);
    req.on('error', (err) => done(reject, err));
    if (opts.body !== undefined && opts.body !== null) req.write(opts.body);
    req.end();
  });
}

module.exports = {
  createRqbitClient, buildPath, streamRangeHeader, classifyError, ERR, DEFAULT_TIMEOUT_MS,
  DEFAULT_PREFETCH_BYTES, MAX_PREFETCH_BYTES, DEFAULT_PREFETCH_TIMEOUT_MS,
};
