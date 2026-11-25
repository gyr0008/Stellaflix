/*
 * 世界页 hearthere parity 步骤① — ESM 桥接（唯一模块脚本）
 *
 * 加载自包含 bundle（@maptiler/sdk 3.9.0 + maplibre-gl 5.6.2，与 hearthere.live
 * 线上一致，构建留痕见 public/vendor/maptiler/LICENSES.md），挂到
 * window.StellaflixVideo.maptilerGlobe；两份 CSS 以 import.meta.url 解析、
 * 幂等注入，文档路径解耦。步骤②的地球底座在 await ready 后取 Map/config。
 *
 * B5 §9 待办②：ready 改为惰性触发。旧版在桥接脚本顶层就 import() 约 1MB 的
 * SDK bundle，V8 取回/解析/编译/求值全部落在启动窗口内（真机实测该段产生
 * 3 个 60–180ms 长任务，CDP self-time 68–360ms），而地球只有「世界页」才用。
 * 改为首次读取 ready 时才发起 import：启动路径不再为未使用的功能付编译成本，
 * 世界页 mount() 本来就会 await globe.ready，语义不变（首开世界页多等一次
 * SDK 载入，可用 preload() 提前唤醒）。
 */
(function (global) {
  'use strict';
  var SFV = global.StellaflixVideo = global.StellaflixVideo || {};

  function injectCss(rel) {
    var href = new URL(rel, import.meta.url).href;
    if (global.document.querySelector('link[data-globe-sdk-css="' + href + '"]')) return;
    var l = global.document.createElement('link');
    l.rel = 'stylesheet';
    l.href = href;
    l.setAttribute('data-globe-sdk-css', href);
    global.document.head.appendChild(l);
  }

  var api = {
    Map: null,
    config: null,
    sdk: null
  };

  var readyPromise = null;
  function loadSdk() {
    if (!readyPromise) {
      readyPromise = import('../vendor/maptiler/maptiler-sdk-3.9.0.bundle.mjs').then(function (sdk) {
        injectCss('../vendor/maptiler/maplibre-gl-5.6.2.css');
        injectCss('../vendor/maptiler/maptiler-sdk-3.9.0.css');
        api.sdk = sdk;
        api.Map = sdk.Map;
        api.config = sdk.config;
        return sdk;
      }).catch(function (err) {
        // 失败不缓存：允许下次访问重试（与旧版一样向调用方抛错，但恢复路径不被锁死）。
        readyPromise = null;
        throw err;
      });
    }
    return readyPromise;
  }

  // 惰性门闩：属性访问即首次载入；重复访问返回同一 Promise（并发安全）。
  Object.defineProperty(api, 'ready', {
    configurable: true,
    enumerable: true,
    get: loadSdk
  });

  // 可选预热：调用方在确定临近使用（如进入影视态前）时提前唤醒，避免首开等待。
  api.preload = loadSdk;

  SFV.maptilerGlobe = api;
})(typeof window !== 'undefined' ? window : globalThis);
