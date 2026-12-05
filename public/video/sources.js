/*
 * Stellaflix 影视模块 — 片源管理与 CMS10 协议层（阶段 1 · IO 层）
 *
 * 本文件在 sources-core.js 建立的 SFV.sources facade 之上叠加「网络 IO 层」
 * （testSource / testUrl / search / detail 等）。纯函数、存储、缓存层见 sources-core.js。
 *
 * 【合规红线 · 不可协商】
 *   出厂 sources 列表为空数组，全部由用户在「视觉控制台 → 片源」分页手动导入。
 *   Stellaflix 不存储、不提供任何视频资源，仅充当用户自备资源的播放器。
 *
 * 【CMS10（苹果 CMS V10）接口约定】见 sources-core.js 头部说明。
 *
 * 【分层】
 *   - 纯函数/存储/缓存层：sources-core.js（不碰 DOM、不发请求，可在 vm 沙箱验证）。
 *   - IO 层（本文件）：经 /api/proxy 走服务端，规避渲染进程 CORS 与混合内容限制；
 *     超时用 AbortController 熔断，单站失败降级不阻断整体。
 */
(function (global) {
  'use strict';
  var SFV = (global.StellaflixVideo = global.StellaflixVideo || {});

  // 核心层（存储 + 纯函数 + 缓存）已由 sources-core.js 建立；本文件仅叠加 IO 层。
  var S = SFV.sources;
  if (!S || !S.__core) {
    throw new Error('[sources.js] sources-core.js 必须先于本文件加载（SFV.sources 核心层缺失）');
  }

  var DEFAULT_TIMEOUT = 12000;

  // 日志用 URL 摘要（复用 source-adapter-core 约定；缺席时退回截断，绝不整串打印）
  function logUrl(u) {
    if (SFV.sourceAdapterCore && typeof SFV.sourceAdapterCore.urlSummary === 'function') {
      return SFV.sourceAdapterCore.urlSummary(u);
    }
    return String(u == null ? '' : u).slice(0, 120);
  }

  // ---------------------------------------------------------------- IO

  function proxied(url) {
    // drpy sidecar 等本机回环地址直连：不过 /api/proxy（该路由含 SSRF 私网拦截，
    // 且 sidecar 自带 CORS 头，本机 http 同源环境无混合内容问题）
    if (typeof url === 'string') {
      var m = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\//.exec(url);
      if (m) return url;
    }
    if (SFV.source && typeof SFV.source.toProxyUrl === 'function') return SFV.source.toProxyUrl(url);
    return '/api/proxy?url=' + encodeURIComponent(url);
  }

  function fetchJson(url, timeout) {
    var ms = timeout || DEFAULT_TIMEOUT;
    if (typeof global.fetch !== 'function') {
      return Promise.reject(new Error('fetch-unavailable'));
    }
    var ctrl = null, timer = null;
    var opts = {};
    if (typeof global.AbortController === 'function') {
      ctrl = new global.AbortController();
      opts.signal = ctrl.signal;
    }
    var p = global.fetch(proxied(url), opts).then(function (res) {
      if (!res || !res.ok) throw new Error('http-' + (res ? res.status : 'null'));
      return res.text();
    }).then(function (text) {
      try {
        return JSON.parse(text);
      } catch (e) {
        throw new Error('invalid-json');
      }
    });
    if (ctrl) {
      timer = global.setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, ms);
      p = p.then(function (v) { global.clearTimeout(timer); return v; },
                 function (e) { global.clearTimeout(timer); throw e; });
    }
    return p;
  }

  /**
   * drpy(T4) 源的 api 里带 sidecar 随机端口，下次启动必然失效：
   * 请求前按持久化的模块名现拼当前端点。解析失败（sidecar 未起）退回原 api。
   */
  function resolveSourceApi(src) {
    var D = SFV.drpy;
    if (!D || !src || src.type !== 'drpy' || !src.drpyModule) return Promise.resolve(src);
    return D.resolveApi(src.drpyModule)
      .then(function (api) { return api ? Object.assign({}, src, { api: api }) : src; })
      .catch(function () { return src; });
  }

  /**
   * 依次尝试多个 URL，返回首个成功的 JSON。
   */
  function fetchFirstJson(urls, timeout) {
    return new Promise(function (resolve, reject) {
      var i = 0;
      var lastErr = null;
      function tryNext() {
        if (i >= urls.length) {
          reject(lastErr || new Error('all-urls-failed'));
          return;
        }
        fetchJson(urls[i++], timeout).then(resolve).catch(function (e) {
          lastErr = e;
          tryNext();
        });
      }
      tryNext();
    });
  }

  /**
   * 有限并发跑一批异步任务（worker 自行处理失败，mapPool 不中断整批）。
   */
  function mapPool(items, limit, worker) {
    var i = 0;
    var n = Math.max(1, Math.min(limit || 1, items.length));
    var runners = [];
    for (var k = 0; k < n; k++) {
      (function () {
        var step = function () {
          if (i >= items.length) return Promise.resolve();
          var idx = i++;
          return Promise.resolve(worker(items[idx], idx)).then(step);
        };
        runners.push(step());
      })();
    }
    return Promise.all(runners);
  }

  /**
   * 对单个媒体/episode URL 做轻量 HEAD 探测。
   * 部分 CDN 对 HEAD 返回 405，仍视为「可响应」；超时/网络错误视为失效。
   * @returns {Promise<{ok:boolean, status:number, reason:string|null}>}
   */
  function testUrl(url, timeout) {
    var ms = timeout || 5000;
    if (typeof global.fetch !== 'function') return Promise.resolve({ ok: false, status: 0, reason: 'fetch-unavailable' });
    var ctrl = null, timer = null;
    var opts = { method: 'HEAD' };
    if (typeof global.AbortController === 'function') {
      ctrl = new global.AbortController();
      opts.signal = ctrl.signal;
    }
    var p = global.fetch(proxied(url), opts).then(function (res) {
      // 405 Method Not Allowed 说明服务器在线但不支持 HEAD，仍算可达
      return { ok: res.ok || res.status === 405, status: res.status, reason: null };
    }).catch(function (e) {
      return { ok: false, status: 0, reason: (e && e.message) ? e.message : 'error' };
    });
    if (ctrl) {
      timer = global.setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, ms);
      p = p.then(function (v) { global.clearTimeout(timer); return v; }, function (e) { global.clearTimeout(timer); throw e; });
    }
    return p;
  }

  /**
   * 连通性测试：请求一页列表，能解析出数组即视为可用。
   * @returns {Promise<{ok:boolean, count:number, reason:string|null, ms:number}>}
   */
  function testSource(source, timeout) {
    var t0 = Date.now();
    var n = S.normalizeSource(source);
    if (!n.ok) return Promise.resolve({ ok: false, count: 0, reason: n.reason, ms: 0 });
    return resolveSourceApi(n.source).then(function (src) {
      return fetchJson(S.buildListUrl(src, { ac: 'videolist', pg: 1 }), timeout);
    }).then(function (json) {
      var list = S.extractList(json);
      return { ok: list.length > 0, count: list.length,
               reason: list.length ? null : 'empty-list', ms: Date.now() - t0 };
    }).catch(function (e) {
      return { ok: false, count: 0, reason: (e && e.message) || 'error', ms: Date.now() - t0 };
    });
  }

  /**
   * 聚合搜索：并发请求所有启用源，单站失败/超时降级为空，不阻断整体。
   * @returns {Promise<{items:Array, errors:Array<{sourceId,name,reason}>}>}
   */
  function search(keyword, opts) {
    opts = opts || {};
    var kw = String(keyword == null ? '' : keyword).trim();
    if (!kw) return Promise.resolve({ items: [], errors: [] });
    var list = opts.sources || S.getEnabledSources();
    console.log('[SFV-DEBUG] sources.search: enabled sources=' + list.length);
    if (!list.length) return Promise.resolve({ items: [], errors: [], noSource: true });

    // 纯排除模型：排除维度在 online.js 层客户端过滤，此处不再接收年份服务端过滤。
    // 保留 filters 透传位（未来若片源支持分类/地区服务端排除可在此启用），当前仅作占位。
    var filters = opts.filters || {};
    var errors = [];
    var jobs = list.map(function (src) {
      return resolveSourceApi(src).then(function (r) {
        var url = S.buildListUrl(r, {
          ac: 'videolist', wd: kw, pg: opts.pg || 1,
          h: filters.year != null ? filters.year : null
        });
        console.log('[SFV-DEBUG] sources.search fetching: ' + src.name + ' -> ' + logUrl(url));
        return fetchJson(url, opts.timeout)
          .then(function (json) {
            var extracted = S.extractList(json);
            console.log('[SFV-DEBUG] sources.search response: ' + src.name + ' count=' + extracted.length);
            return extracted.map(function (raw) { return S.normalizeVod(raw, r); })
              .filter(Boolean);
          })
          .catch(function (e) {
            console.log('[SFV-DEBUG] sources.search error: ' + src.name + ' reason=' + ((e && e.message) || 'error'));
            errors.push({ sourceId: src.id, name: src.name, reason: (e && e.message) || 'error' });
            return [];
          });
      });
    });

    return Promise.all(jobs).then(function (chunks) {
      var flat = [];
      for (var i = 0; i < chunks.length; i++) flat = flat.concat(chunks[i]);
      console.log('[SFV-DEBUG] sources.search total normalized=' + flat.length + ', deduped=' + S.dedupe(flat).length + ', errors=' + errors.length);
      return { items: S.dedupe(flat), errors: errors, raw: flat };
    });
  }

  /**
   * 取详情（含播放地址）。搜索结果已带 playUrl 时可跳过。
   * 支持镜像回退与缓存快照：主 API 与镜像均失败时，返回未过期的缓存 plays。
   * @returns {Promise<{ok:boolean, vod:Object|null, plays:Array, reason:string|null, fromCache?:boolean}>}
   */
  function detail(source, vodId, timeout) {
    // 兼容调用方传入 sourceId 字符串的场景（detail.js/hall.js 搜索结果只携带 id，不含 api）
    if (typeof source === 'string') {
      var found = null;
      var all = S.getSources();
      for (var i = 0; i < all.length; i++) {
        if (all[i] && all[i].id === source) { found = all[i]; break; }
      }
      if (!found) return Promise.resolve({ ok: false, vod: null, plays: [], reason: 'source-not-found' });
      source = found;
    }
    var n = S.normalizeSource(source);
    if (!n.ok) return Promise.resolve({ ok: false, vod: null, plays: [], reason: n.reason });
    var cacheKey = n.source.id + ':' + vodId;
    var cache = S.readDetailCache(cacheKey);

    return resolveSourceApi(n.source).then(function (src) {
      var urls = [S.buildDetailUrl(src, vodId)];
      (src.mirrors || []).forEach(function (m) { urls.push(S.buildDetailUrlWithApi(m, vodId)); });

      return fetchFirstJson(urls, timeout).then(function (json) {
        var list = S.extractList(json);
        if (!list.length) return { ok: false, vod: null, plays: [], reason: 'not-found' };
        var vod = S.normalizeVod(list[0], src);
        if (!vod) return { ok: false, vod: null, plays: [], reason: 'invalid-record' };
        var plays = S.parsePlayUrl(vod.playFrom, vod.playUrl, src.type === 'drpy');
        // drpy(T4) 源：集地址是不透明 id，需经 ?play= 二次解析成直链。
        // 单集解析失败保留原始 id（播放器可能仍可处理），不阻断整体。
        if (src.type === 'drpy' && global.StellaflixVideo.drpy) {
          var out = plays.map(function (g) {
            return Object.assign({}, g, { episodes: g.episodes.slice() });
          });
          var jobs = [];
          plays.forEach(function (g, gi) {
            g.episodes.forEach(function (ep, ei) { jobs.push({ gi: gi, ei: ei, g: g, ep: ep }); });
          });
          // 并发上限：一部百集剧 × 多线路若一次性全发，sidecar 的规则 vm 会被打爆
          // （lazy 逐集跑 js，超时+内存+日志堆积），实测拖垮整次详情。4 路排队足够。
          return mapPool(jobs, 4, function (job) {
            return global.StellaflixVideo.drpy.resolvePlay(src.api, job.g.from, job.ep.url, timeout)
              .then(function (r) {
                // parse/jx/header 一并带上：jx=1 说明给的是需嗅探的播放页而非直链，
                // 播不起来时这字段就是原因，不能像以前那样只留 url 假装成功。
                out[job.gi].episodes[job.ei] = Object.assign({}, job.ep, {
                  url: r.url, rawId: job.ep.url, parse: r.parse, jx: r.jx, needsSniff: r.jx === 1,
                });
                if (r.header) out[job.gi].episodes[job.ei].header = r.header;
              })
              .catch(function () { /* 单集失败保留原始 id，不阻断整体 */ });
          }).then(function () {
            S.writeDetailCache(cacheKey, { plays: out, sourceId: src.id, vodId: vodId, ts: Date.now() });
            return { ok: true, vod: vod, plays: out, reason: null };
          });
        }
        S.writeDetailCache(cacheKey, { plays: plays, sourceId: src.id, vodId: vodId, ts: Date.now() });
        return { ok: true, vod: vod, plays: plays, reason: null };
      });
    }).catch(function (e) {
      if (cache && S.cacheValid(cache.ts)) {
        return { ok: true, vod: null, plays: cache.plays || [], reason: null, fromCache: true };
      }
      return { ok: false, vod: null, plays: [], reason: (e && e.message) || 'error' };
    });
  }

  // ---------------------------------------------------------------- 叠加 IO 层到 facade
  Object.assign(SFV.sources, {
    testSource: testSource,
    testUrl: testUrl,
    search: search,
    detail: detail,
  });
})(typeof window !== 'undefined' ? window : this);
