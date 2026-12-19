'use strict';

/**
 * Stellaflare 影视态 — TorrServer sidecar HTTP API 客户端 (stream-kernel/torrserver-client.js)
 * ----------------------------------------------------------------------------
 * 「六期 · BT 引擎切换」B1 新增。只负责「与本地 TorrServer HTTP API 通信」，
 * 进程托管见同目录 index.js 的 createTorrserverKernel。
 *
 * 契约（与 rqbit-client 保持同构，便于 B2/B3 桥接层复用）：
 *   - 合规边界：仅处理用户自行添加的磁力任务；BT 只为本机播放消费；不提供任何
 *     导航 / 搜索 / 站点入口；Basic Auth 凭据与完整 URL 绝不写日志。
 *   - 所有方法返回 { ok:true, data } / { ok:false, error }，error 一律是固定英文串；
 *   - 每个请求带 Authorization: Basic ...（凭据来自构造参数）；
 *   - 传输层异常不回显原始 message（可能含 host/端口等上下文），只做归一分类。
 *
 * 接口映射（设计 docs/superpowers/specs/2026-12-19-torrserver-migration-design.md §3；
 * 端点形态来自官方 MatriX.152 源码 server/web/api/*，属「源码核实」，运行期行为
 * 凡未真机验证均标「待实测」）：
 *   GET  /echo                     → 版本字符串（探活；非 JSON）         [源码核实]
 *   POST /settings {action:get}    → BTSets 设置对象                    [源码核实]
 *   POST /settings {action:set,sets} → 写入设置                          [源码核实]
 *   POST /torrents {action:add,link,title?,save_to_db?} → TorrentStatus  [源码核实]
 *   POST /torrents {action:get,hash}  → TorrentStatus / 404             [源码核实]
 *   POST /torrents {action:list}      → TorrentStatus[]                 [源码核实]
 *   POST /torrents {action:set,hash,...} → 200                          [源码核实]
 *   POST /torrents {action:rem,hash} → 移任务+DB（UseDisk 时删缓存）    [源码核实]
 *   POST /torrents {action:drop,hash} → 仅移内存任务（留 DB/盘）        [源码核实]
 *   POST /torrents {action:wipe} → 逐个 RemTorrent（清空全部）          [源码核实]
 *   GET  /stream?link=&index=&play[&preload][&fromlast] → octet-stream  [源码核实]
 *   GET  /stream?link=&stat       → TorrentStatus JSON                  [源码核实]
 *   GET  /shutdown                → 优雅关闭（需认证）                   [源码核实]
 *
 * 已知语义落差（登记，不在本批修）：
 *   - 选择性下载（selective download）在 MatriX.152 的 torrReqJS 中无对应字段，
 *     set 仅支持 title/poster/category/data；多文件剧集索引选择待实测/后续批。
 *   - `/stream` 路由不在 authorized 组内；当 HttpAuth 开启且未带合法凭据时，
 *     对「已在库任务」存在 no-auth 直通分支（server/web/api/stream.go）。因此
 *     回环绑定是硬需求，客户端凭据仍按 Basic 头注入。
 *   - index 语义：实测单文件任务 file_stats[].id=1（**1 起**）；stream.go 对单文件
 *     默认 index=1，与本客户端 index 传参一致。
 *   - suffix range：实测可用（`bytes=-N` → 206 + 末段 Content-Range），故
 *     streamRangeHeader 允许 suffix；显式区间同样可用。
 *
 * 六期 B3（起播闭环）：为打通 ipc-video 桥接层，本客户端补齐与 rqbit-client 同构的
 *   provider 契约——`__provider='torrserver'`、`addMagnet(link,opts)`（返回 taskId）、
 *   `prefetch(hash,{fileIndex,start,maxBytes,timeoutMs})`（首片显式 Range 暖内核）、
 *   `remove(hash,opts)`（deleteFiles 二分按引擎 action 映射，依据见下）、
 *   归一字段 id/infoHash/state/progressBytes/totalBytes/finished/peers。
 *   选择性下载仍无 API（MatriX.152 set 仅 title/poster/category/data），多文件任务
 *   只能整种下载、按 index 取流；剧集选集经「文件索引选择」落地（B3）。
 *
 * B3 评审返修（remove 语义参数化）：官方源码 server/torr/apihelper.go +
 * server/web/api/torrents.go + server/torr/storage/torrstor/cache.go 核实：
 *   - action:'rem' → RemTorrent：删内存任务 + DB 记录；当 UseDisk=true 时连带
 *     删除 <TorrentsSavePath>/<hash> 缓存目录（不看 RemoveCacheOnDrop）；
 *   - action:'drop' → DropTorrent：仅从内存关闭任务，保留 DB 记录与磁盘缓存；
 *     磁盘分片是否删取决于 RemoveCacheOnDrop（true 时 Cache.Close 才删）。
 * 因此映射：deleteFiles=true → 'rem'；deleteFiles=false/缺省 → 'drop'（rqbit
 * forget 的「保文件」意图）。注意两条残留不确定（UseDisk=true 时 false 分支仍
 * 可能因 RemoveCacheOnDrop 删盘；false 分支会留 DB 行，list 仍可见）——已登记
 * 计划 §3/§4.1，待 B8 真机复核。`wipe` 是逐 hash RemTorrent，不用于单任务 remove。
 *
 * 可测性：constructor 支持注入 transport({method,href,path,headers,body,timeoutMs})
 * => Promise<{status,headers,body}> 与 openStream({href,method,headers,timeoutMs})
 * => Promise<{status,headers,res}>，便于 node:test + vm 沙盒确定性覆盖。
 */

const http = require('http');

const DEFAULT_TIMEOUT_MS = 30000;
const DEFAULT_BASE_URL = 'http://127.0.0.1:8090';

// B3：预热（首片 Range）默认口径，与 rqbit-client 对齐——只暖起始区间，不下载整片。
const DEFAULT_PREFETCH_BYTES = 262144;
const MAX_PREFETCH_BYTES = 1048576;
const DEFAULT_PREFETCH_TIMEOUT_MS = 20000;

/** 固定错误串（不含任何 URL / 凭据信息）。 */
const ERR = {
  TIMEOUT: 'TORRSERVER_TIMEOUT',
  REFUSED: 'TORRSERVER_CONNECT_REFUSED',
  REQUEST: 'TORRSERVER_REQUEST_FAILED',
  BAD_RESPONSE: 'TORRSERVER_BAD_RESPONSE',
  BAD_JSON: 'TORRSERVER_INVALID_JSON',
  ARG: 'TORRSERVER_INVALID_ARGUMENT',
  LINK: 'TORRSERVER_INVALID_LINK',
  NO_HASH: 'TORRSERVER_ADD_NO_HASH',
  RANGE: 'TORRSERVER_INVALID_RANGE',
};

/** 把传输层异常归一成固定错误串，绝不回显原始 message。 */
function classifyError(err) {
  const e = err || {};
  const msg = String(e.message || '');
  if (e.code === 'ECONNREFUSED' || e.code === 'ENOTFOUND' || e.code === 'EAI_AGAIN') return ERR.REFUSED;
  if (e.code === 'ETIMEDOUT' || e.code === 'ESOCKETTIMEDOUT' || /timeout/i.test(msg)) return ERR.TIMEOUT;
  return ERR.REQUEST;
}

/**
 * 构造 Range 头。B1 spike 实测（MatriX.152，Ubuntu ISO）：
 *   - 显式区间 `bytes=<start>-<end>` → 206，Content-Range 正常；
 *   - suffix 区间 `bytes=-<N>`    → 206，返回文件末尾 N 字节（Content-Range 指向末段）。
 * 因此 TorrServer 客户端**允许 suffix**（与 rqbit 不同，后者实测不支持）。
 * 只接受数字型非负安全整数：传 (start,end) 为显式区间（end>=start）；
 * 仅传 (n) 且 n>0 为 suffix 区间。
 * @throws {Error} 'TORRSERVER_INVALID_RANGE'
 */
function streamRangeHeader(start, end) {
  const s = start;
  const e = end;
  const hasEnd = typeof e === 'number';
  if (typeof s !== 'number' || !Number.isSafeInteger(s) || s < 0) {
    throw new Error(ERR.RANGE);
  }
  if (hasEnd) {
    if (!Number.isSafeInteger(e) || e < s) throw new Error(ERR.RANGE);
    return 'bytes=' + s + '-' + e;
  }
  if (s <= 0) throw new Error(ERR.RANGE);
  return 'bytes=-' + s;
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
 * @param {string} cfg.baseUrl        TorrServer HTTP API 基址
 * @param {string} cfg.authUser       Basic Auth 用户名
 * @param {string} cfg.authPassword   Basic Auth 口令
 * @param {number} [cfg.timeoutMs]    单请求超时（默认 30000）
 * @param {Function} [cfg.transport]  测试注入的传输层
 */
function createTorrserverClient(cfg) {
  const c = cfg && typeof cfg === 'object' ? cfg : {};
  const baseUrl = String(c.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  let parsedBase;
  try {
    parsedBase = new URL(baseUrl);
  } catch (_) {
    throw new Error('TORRSERVER_INVALID_BASE_URL');
  }
  if (!/^https?:$/.test(parsedBase.protocol)) throw new Error('TORRSERVER_INVALID_BASE_URL');

  const authUser = c.authUser === undefined || c.authUser === null ? '' : String(c.authUser);
  const authPassword = c.authPassword === undefined || c.authPassword === null ? '' : String(c.authPassword);
  const timeoutMs = Number.isFinite(Number(c.timeoutMs)) && Number(c.timeoutMs) > 0
    ? Number(c.timeoutMs) : DEFAULT_TIMEOUT_MS;
  const authorization = 'Basic ' + Buffer.from(authUser + ':' + authPassword).toString('base64');
  const defaultTransport = (opts) => httpTransport(opts,
    Number.isFinite(Number(opts && opts.timeoutMs)) && Number(opts.timeoutMs) > 0
      ? Number(opts.timeoutMs) : timeoutMs);
  const transport = typeof c.transport === 'function' ? c.transport : defaultTransport;
  // B3：原始流打开器（prefetch 专用，不缓冲 body）；测试可注入。
  const openStream = typeof c.openStream === 'function' ? c.openStream : defaultOpenStream;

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

  /** 探活：GET /echo（非 JSON，2xx 即视为就绪）。 */
  async function health() {
    let res;
    try {
      res = await rawRequest('GET', '/echo');
    } catch (err) {
      return { ok: false, error: classifyError(err) };
    }
    if (!res || typeof res.status !== 'number') return { ok: false, error: ERR.BAD_RESPONSE };
    if (res.status < 200 || res.status >= 300) return { ok: false, error: 'HTTP_' + res.status };
    const text = res.body === undefined || res.body === null ? '' : String(res.body).trim();
    return { ok: true, data: { version: text } };
  }

  /** 优雅关闭：GET /shutdown（需认证）。 */
  async function shutdown() {
    return await requestJson('GET', '/shutdown');
  }

  /** 读设置：POST /settings {action:'get'}。 */
  async function settingsGet() {
    return await requestJson('POST', '/settings', {
      body: JSON.stringify({ action: 'get' }), contentType: 'application/json',
    });
  }

  /**
   * 写设置：POST /settings {action:'set', sets:<对象>}。
   * 实测（B1 spike，MatriX.152）：sets 为**整体替换**语义——未携带的字段会被
   * SetBTSets 按默认值回填（例如 ReaderReadAHead 95→5、RetrackersMode 1→0）。
   * 因此本方法默认先 GET 再合并 patch 后整体写回，避免静默重置用户设置；
   * 确需整体替换时传 {replace:true}。
   */
  async function settingsSet(patch, options) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      return { ok: false, error: ERR.ARG };
    }
    const o = options || {};
    let sets = patch;
    if (o.replace !== true) {
      const got = await settingsGet();
      if (!got || !got.ok) return { ok: false, error: (got && got.error) || 'SETTINGS_READ_FAILED' };
      sets = Object.assign({}, got.data || {}, patch);
    }
    return await requestJson('POST', '/settings', {
      body: JSON.stringify({ action: 'set', sets }), contentType: 'application/json',
    });
  }

  /** 任务列表：POST /torrents {action:'list'} → TorrentStatus[]。 */
  async function list() {
    const r = await requestJson('POST', '/torrents', {
      body: JSON.stringify({ action: 'list' }), contentType: 'application/json',
    });
    if (!r.ok) return r;
    const arr = Array.isArray(r.data) ? r.data : [];
    return { ok: true, data: arr.map(normalizeStatus) };
  }

  /** 任务详情：POST /torrents {action:'get',hash} → TorrentStatus。 */
  async function info(hash) {
    if (hash === undefined || hash === null || hash === '') return { ok: false, error: ERR.ARG };
    const r = await requestJson('POST', '/torrents', {
      body: JSON.stringify({ action: 'get', hash: String(hash) }), contentType: 'application/json',
    });
    if (!r.ok) return r;
    return { ok: true, data: normalizeStatus(r.data) };
  }

  /** 实时统计：GET /stream?link=<hash>&stat → TorrentStatus。 */
  async function stats(hash) {
    if (hash === undefined || hash === null || hash === '') return { ok: false, error: ERR.ARG };
    const r = await requestJson('GET', '/stream', { query: { link: String(hash), stat: '1' } });
    if (!r.ok) return r;
    return { ok: true, data: normalizeStatus(r.data) };
  }

  /**
   * B3 冷启动预热（与 rqbit-client.prefetch 同构）：对 `/stream?...&play` 发一个小 Range
   * 请求催引擎取首片，降低点播放/seek 时首个区间因校验阻塞的概率；默认最多收 256KiB、
   * 20s 超时就主动断开。实测选型见计划 §4.1 B3 行（显式 Range vs preload）。
   * index 为**内核文件下标**（TorrServer 为 1 起），桥接层负责把数组位置换算过来。
   * @param {string} hash
   * @param {{fileIndex?:number, start?:number, maxBytes?:number, timeoutMs?:number}} [options]
   */
  async function prefetch(hash, options) {
    if (hash === undefined || hash === null || hash === '') return { ok: false, error: ERR.ARG };
    const o = options || {};
    const idx = Number.isInteger(o.fileIndex) && o.fileIndex > 0 ? o.fileIndex : 1;
    const maxBytes = Math.max(1, Math.min(
      Number.isFinite(Number(o.maxBytes)) && Number(o.maxBytes) > 0 ? Math.floor(Number(o.maxBytes)) : DEFAULT_PREFETCH_BYTES,
      MAX_PREFETCH_BYTES));
    const startNum = Number(o.start);
    const start = Number.isSafeInteger(startNum) && startNum >= 0 ? startNum : 0;
    const timeoutMs = Number.isFinite(Number(o.timeoutMs)) && Number(o.timeoutMs) > 0
      ? Number(o.timeoutMs) : DEFAULT_PREFETCH_TIMEOUT_MS;
    let rangeHeader;
    try {
      if (start > Number.MAX_SAFE_INTEGER - (maxBytes - 1)) return { ok: false, error: ERR.ARG };
      rangeHeader = streamRangeHeader(start, start + maxBytes - 1);
    } catch (_) {
      return { ok: false, error: ERR.RANGE };
    }
    const href = baseUrl + buildPath('/stream', { link: String(hash), index: String(idx), play: '1' });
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
   * 添加任务：POST /torrents {action:'add',link,...} → TorrentStatus。
   * TorrServer 不在此处同步等待元数据（源码为 goroutine），拿到 hash 后由
   * 调用方轮询 info/list 等待 GotInfo（B3 起播闭环职责）。
   * @param {string} link magnet / http(s) / torrs://
   * @param {{title?:string, category?:string, poster?:string, saveToDb?:boolean}} [options]
   */
  async function add(link, options) {
    if (typeof link !== 'string' || !link.trim()) return { ok: false, error: ERR.LINK };
    const o = options || {};
    const payload = { action: 'add', link: link.trim() };
    if (typeof o.title === 'string' && o.title) payload.title = o.title;
    if (typeof o.category === 'string' && o.category) payload.category = o.category;
    if (typeof o.poster === 'string' && o.poster) payload.poster = o.poster;
    if (o.saveToDb === true) payload.save_to_db = true;
    const r = await requestJson('POST', '/torrents', {
      body: JSON.stringify(payload), contentType: 'application/json',
    });
    if (!r.ok) return r;
    const st = normalizeStatus(r.data);
    if (!st || !st.hash) return { ok: false, error: ERR.NO_HASH };
    return { ok: true, data: st };
  }

  /**
   * B3：rqbit 同构入口——返回任务主键（hash），供 ipc-video 桥接层无差别消费。
   * 与 add() 的区别仅在返回形态：add() 给完整 TorrentStatus，本方法只给 taskId。
   * @param {string} link magnet / http(s) / torrs://
   * @param {{title?:string, saveToDb?:boolean}} [options]
   */
  async function addMagnet(link, options) {
    const r = await add(link, options);
    if (!r || !r.ok) return r;
    return { ok: true, data: String(r.data && r.data.hash || '') };
  }

  /**
   * 更新任务元数据：POST /torrents {action:'set',hash,...}。
   * 注意：MatriX.152 的 set 仅接受 title/poster/category/data，无选择性下载字段。
   */
  async function set(hash, patch) {
    if (hash === undefined || hash === null || hash === '') return { ok: false, error: ERR.ARG };
    const p = patch && typeof patch === 'object' ? patch : {};
    const payload = { action: 'set', hash: String(hash) };
    for (const k of ['title', 'poster', 'category', 'data']) {
      if (typeof p[k] === 'string') payload[k] = p[k];
    }
    const r = await requestJson('POST', '/torrents', {
      body: JSON.stringify(payload), contentType: 'application/json',
    });
    if (!r.ok) return r;
    return { ok: true, data: { hash: String(hash) } };
  }

  /**
   * 移除任务（rqbit forget/delete 同构）。B3 评审返修：deleteFiles 不再被忽略。
   * 映射依据见文件头「remove 语义参数化」：
   *   - deleteFiles === true  → action:'rem'（删内存 + DB；UseDisk=true 时删缓存）
   *   - 其余（false/缺省）    → action:'drop'（仅关内存任务，保留 DB/磁盘）
   * 待 B8 真机复核项：UseDisk=true 时 drop 分支仍可能因 RemoveCacheOnDrop 删盘；
   * drop 会留 DB 行（list 可见），本仓不传 save_to_db/save，正常使用不产生该行。
   */
  async function remove(hash, options) {
    if (hash === undefined || hash === null || hash === '') return { ok: false, error: ERR.ARG };
    const del = !!(options && options.deleteFiles === true);
    const action = del ? 'rem' : 'drop';
    const r = await requestJson('POST', '/torrents', {
      body: JSON.stringify({ action, hash: String(hash) }), contentType: 'application/json',
    });
    if (!r.ok) return r;
    return { ok: true, data: { id: String(hash), deleted: true, action } };
  }

  /** 丢弃任务（DropTorrent：仅关内存任务，保留 DB/磁盘；磁盘分片视 RemoveCacheOnDrop）。 */
  async function drop(hash) {
    if (hash === undefined || hash === null || hash === '') return { ok: false, error: ERR.ARG };
    const r = await requestJson('POST', '/torrents', {
      body: JSON.stringify({ action: 'drop', hash: String(hash) }), contentType: 'application/json',
    });
    if (!r.ok) return r;
    return { ok: true, data: { hash: String(hash), dropped: true } };
  }

  /** 清空全部任务（批量运维，非闭环必需）。 */
  async function wipe() {
    const r = await requestJson('POST', '/torrents', {
      body: JSON.stringify({ action: 'wipe' }), contentType: 'application/json',
    });
    if (!r.ok) return r;
    return { ok: true, data: { wiped: true } };
  }

  /**
   * 本地流 URL（含 Basic Auth userinfo）——仅限主进程内部使用。
   * 渲染层只拿 redactedStreamUrl()；认证头由主进程在创建 mpv overlay 时注入。
   * 参数与官方 /stream 对齐：link/index/play/preload/fromlast/stat/m3u。
   * @param {string} link magnet / hash
   * @param {number|string} [idx] 文件下标（语义待实测）
   * @param {{preload?:boolean, fromlast?:boolean, stat?:boolean}} [options]
   */
  function streamUrl(link, idx, options) {
    const o = options || {};
    const u = new URL(baseUrl);
    u.pathname = '/stream';
    const q = { link: String(link) };
    if (idx !== undefined && idx !== null && idx !== '') q.index = String(idx);
    if (o.preload === true) q.preload = '1';
    if (o.fromlast === true) q.fromlast = '1';
    if (o.stat === true) q.stat = '1';
    if (o.play !== false) q.play = '1';
    for (const k of Object.keys(q)) u.searchParams.set(k, q[k]);
    u.username = encodeURIComponent(authUser);
    u.password = encodeURIComponent(authPassword);
    return u.toString();
  }

  /** 脱敏流 URL：仅 scheme://host:port/path?query，无任何凭据。 */
  function redactedStreamUrl(link, idx, options) {
    const full = streamUrl(link, idx, options);
    const u = new URL(full);
    u.username = '';
    u.password = '';
    return u.toString();
  }

  /** 认证头值（"Basic ..."）——仅返回给主进程桥接层，绝不进渲染层通道、不写日志、不落盘。 */
  function authHeader() { return authorization; }

  /** 脱敏基址（scheme://host:port），供日志/状态展示。 */
  function redactedBaseUrl() {
    return new URL(baseUrl).origin;
  }

  return {
    // B3：provider 标记，供 ipc-video 桥接层无差别选择调用形态（rqbit 无此字段）
    __provider: 'torrserver',
    health, shutdown, settingsGet, settingsSet, list, info, stats, add, addMagnet, set,
    remove, drop, wipe, prefetch,
    streamUrl, redactedStreamUrl, authHeader, redactedBaseUrl,
    __internals: { buildPath, classifyError, parseJsonBody, streamRangeHeader, baseUrl },
  };
}

// ---------------------------------------------------------------------------
//  归一化（TorrServer TorrentStatus → 渲染层友好的 camelCase）
//  出处：server/torr/state/state.go（MatriX.152）。速率单位（bytes/s？MiB/s？）
//  未在源码中明确，dlRateMbps/ulRateMbps 为换算值，标注「待实测」。
// ---------------------------------------------------------------------------

function numOrZero(v) { return typeof v === 'number' && Number.isFinite(v) ? v : 0; }

/**
 * B3：TorrServer TorrentStat 枚举（server/torr/state/state.go）→ 渲染层状态串。
 * 0 added / 1 getting info / 2 preload / 3 working → streaming；
 * 4 closed / 5 in db → cached（已完成落库，可续播）。
 */
function mapTorrStat(stat, statString) {
  const n = numOrZero(stat);
  if (n >= 4) return 'cached';
  if (typeof statString === 'string' && statString) return 'streaming';
  return 'streaming';
}

function normalizeStatus(s) {
  if (!s || typeof s !== 'object') return s;
  const files = Array.isArray(s.file_stats)
    ? s.file_stats.map((f) => ({
      id: numOrZero(f.id),
      index: numOrZero(f.id),
      name: typeof f.path === 'string' ? f.path : '',
      path: typeof f.path === 'string' ? f.path : '',
      size: numOrZero(f.length),
    }))
    : [];
  const hash = typeof s.hash === 'string' ? s.hash : '';
  const loadedSize = numOrZero(s.loaded_size);
  const torrentSize = numOrZero(s.torrent_size);
  const finished = numOrZero(s.stat) >= 5
    || (torrentSize > 0 && loadedSize >= torrentSize);
  const seeders = numOrZero(s.connected_seeders);
  const activePeers = numOrZero(s.active_peers);
  return {
    title: typeof s.title === 'string' ? s.title : '',
    category: typeof s.category === 'string' ? s.category : '',
    poster: typeof s.poster === 'string' ? s.poster : '',
    hash,
    // B3：rqbit 同构字段——桥接层据此免分支识别列表行/任务主键
    id: hash,
    infoHash: hash,
    name: typeof s.name === 'string' ? s.name : '',
    stat: numOrZero(s.stat),
    statString: typeof s.stat_string === 'string' ? s.stat_string : '',
    state: mapTorrStat(s.stat, s.stat_string),
    loadedSize,
    torrentSize,
    progressBytes: loadedSize,
    totalBytes: torrentSize,
    finished,
    preloadedBytes: numOrZero(s.preloaded_bytes),
    preloadSize: numOrZero(s.preload_size),
    downloadSpeed: numOrZero(s.download_speed),
    uploadSpeed: numOrZero(s.upload_speed),
    // 换算口径待实测：anacrolix 常见为 bytes/s，这里按 bytes/s → MiB/s
    dlRateMbps: numOrZero(s.download_speed) / (1024 * 1024),
    ulRateMbps: numOrZero(s.upload_speed) / (1024 * 1024),
    totalPeers: numOrZero(s.total_peers),
    pendingPeers: numOrZero(s.pending_peers),
    activePeers,
    // B3：健康度——seeders 取 connected_seeders（引擎唯一真实做种数字段）；
    // peers.live 用活跃 peer 数近似，不臆造 leechers。
    seeders,
    connectedSeeders: seeders,
    peers: {
      live: activePeers,
      total: numOrZero(s.total_peers),
      pending: numOrZero(s.pending_peers),
      liveSeeders: seeders,
    },
    files,
    fileCount: files.length,
  };
}

// ---------------------------------------------------------------------------
//  默认传输层（node:http）
// ---------------------------------------------------------------------------

/**
 * B3：原始流打开器——prefetch 只取首片后在回调里 destroy，不缓冲 body。
 * 与 rqbit-client.defaultOpenStream 同构。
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
  createTorrserverClient, buildPath, streamRangeHeader, classifyError, normalizeStatus, ERR,
  DEFAULT_TIMEOUT_MS, DEFAULT_PREFETCH_BYTES, MAX_PREFETCH_BYTES, DEFAULT_PREFETCH_TIMEOUT_MS,
};
