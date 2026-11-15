/* Kazumi HTTP Client - aligns with Kazumi request execution layer */
(function (global, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(global);
  } else {
    global.KazumiHttpClient = factory(global);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (global) {

  'use strict';

  /** 代理基础地址 — 与 Stellaflix server.js 的 /api/proxy 对应 */
  var PROXY_BASE = '/api/proxy?url=';

  /**
   * 缺省请求超时（毫秒）。
   *
   * Batch 3 · 网络治理：渲染层直连 /api/proxy 的请求过去完全无超时，
   * 目标站挂起时调用方既不能取消、也只能干等代理自身的 12s 上限，
   * 切歌/换集时旧请求会一路悬挂。这里统一兜底一个与代理一致的上限；
   * 调用方仍可用 options.timeoutMs 覆盖，显式传 0 保留「不超时」语义。
   */
  var DEFAULT_TIMEOUT_MS = 12000;

  /**
   * 将目标 URL 编码为代理 URL
   * @param {string} targetUrl - 目标 URL
   * @returns {string} 代理 URL
   */
  function toProxyUrl(targetUrl) {
    return PROXY_BASE + encodeURIComponent(targetUrl);
  }

  /**
   * 构造浏览器特征请求头 — 对齐 KVideo fetch-with-retry.ts
   *
   * @param {Object} rule - 规则对象（用于提取 referer/userAgent）
   * @param {string} targetUrl - 目标 URL（用于提取 Origin）
   * @returns {Object} 请求头字典
   */
  function buildHeaders(rule, targetUrl) {
    var origin;
    try { origin = new URL(targetUrl).origin; } catch (e) {}

    var headers = {
      // ---- KVideo 成熟方案的核心头 ----
      'Origin': origin || '',
      'Referer': (rule && rule.referer) || (origin ? origin + '/' : ''),
      'Sec-Fetch-Dest': 'empty',
      'Sec-Fetch-Mode': 'cors',
      'Sec-Fetch-Site': 'cross-site',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      'Accept': '*/*',
      'Accept-Encoding': 'gzip, deflate, br'
    };

    // 规则自定义 UA 覆盖默认值
    if (rule && rule.userAgent) {
      headers['User-Agent'] = rule.userAgent;
    } else {
      headers['User-Agent'] = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
    }

    return headers;
  }

  /**
   * 用 AbortController 在指定毫秒后中断请求；若调用方已传 signal 则把外部 abort 转发进内部控制器。
   *
   * timeoutMs 为 null/undefined 时回落到 DEFAULT_TIMEOUT_MS；显式 <= 0 才表示不超时。
   * 外部 signal 的监听器在这里被持有，dispose() 时一并移除，避免调用方复用 signal 时泄漏监听。
   *
   * @param {AbortSignal|null} signal 调用方取消信号
   * @param {number|null} [timeoutMs] 超时毫秒数；缺省走 DEFAULT_TIMEOUT_MS，<=0 表示不超时
   * @returns {{signal: AbortSignal|null, dispose: function()}}
   */
  function withTimeout(signal, timeoutMs) {
    var effective = (timeoutMs == null) ? DEFAULT_TIMEOUT_MS : timeoutMs;
    if (!effective || effective <= 0) return { signal: signal || null, dispose: function () {} };
    var controller = new AbortController();
    var onAbort = function () { controller.abort(); };
    if (signal) signal.addEventListener('abort', onAbort);
    var timer = setTimeout(function () { controller.abort(); }, effective);
    return {
      signal: controller.signal,
      dispose: function () {
        clearTimeout(timer);
        if (signal) {
          try { signal.removeEventListener('abort', onAbort); } catch (e) { }
        }
      }
    };
  }

  /**
   * 执行 GET 请求（经代理中转）
   *
   * @param {string} url - 目标 URL（可以是绝对 URL 或已编码的代理 URL）
   * @param {Object} [options] - 可选配置
   * @param {Object} [options.rule] - 规则对象（用于构造头）
   * @param {boolean} [options.useProxy=true] - 是否走代理
   * @param {AbortSignal} [options.signal] - 取消信号
   * @param {number} [options.timeoutMs] - 超时毫秒数（缺省 12s，显式 0 表示无超时）
   * @returns {Promise<string>} 响应文本
   */
  async function get(url, options) {
    options = options || {};
    var useProxy = options.useProxy !== false;
    var targetUrl = useProxy ? toProxyUrl(url) : url;
    var headers = buildHeaders(options.rule, url);

    var to = withTimeout(options.signal, options.timeoutMs);
    try {
      var resp = await fetch(targetUrl, {
        method: 'GET',
        headers: headers,
        signal: to.signal
      });

      if (!resp.ok) {
        throw new Error('HTTP ' + resp.status + ' (' + resp.statusText + ') for ' + url.slice(0, 100));
      }

      return resp.text();
    } finally {
      to.dispose();
    }
  }

  /**
   * 执行 POST 请求（经代理中转）
   *
   * @param {string} url - 目标 URL
   * @param {Object|FormData|string} body - 请求体
   * @param {Object} [options] - 可选配置
   * @param {number} [options.timeoutMs] - 超时毫秒数（缺省 12s，显式 0 表示无超时）
   * @returns {Promise<string>} 响应文本
   */
  async function post(url, body, options) {
    options = options || {};
    var useProxy = options.useProxy !== false;
    var targetUrl = useProxy ? toProxyUrl(url) : url;
    var headers = buildHeaders(options.rule, url);

    if (body && typeof body === 'object' && !(body instanceof FormData)) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(body);
    }

    var to = withTimeout(options.signal, options.timeoutMs);
    try {
      var resp = await fetch(targetUrl, {
        method: 'POST',
        headers: headers,
        body: body,
        signal: to.signal
      });

      if (!resp.ok) {
        throw new Error('HTTP ' + resp.status + ' for POST ' + url.slice(0, 100));
      }

      return resp.text();
    } finally {
      to.dispose();
    }
  }

  return {
    PROXY_BASE: PROXY_BASE,
    DEFAULT_TIMEOUT_MS: DEFAULT_TIMEOUT_MS,
    toProxyUrl: toProxyUrl,
    buildHeaders: buildHeaders,
    withTimeout: withTimeout,
    get: get,
    post: post
  };

});
