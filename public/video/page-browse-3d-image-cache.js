/*
 * Stellaflix 影视模块 — page-browse-3d 的海报图 LRU 子系统（#6-b 抽取）
 *
 * 自拥 imageCache / imageOrder / TEXTURE_MAX / now；零跨模块共享状态（0 桥）。
 * 经 SFV.browse3dImageCache 暴露，page-browse-3d.js 原位置改委托别名，调用点零改动。
 */
(function (global) {
  'use strict';
  if (!global.StellaflixVideo) global.StellaflixVideo = {};
  var SFV = global.StellaflixVideo;
  if (SFV.browse3dImageCache) return; // 幂等守卫

  var TEXTURE_MAX = 80;      // 海报图 LRU 条数上限（每张图独立 Image 对象）
  // B2 · 2B：加像素字节上限。公式 w*h*4（解码后 RGBA，不含 mipmap；
  // 这些 Image 只是被绘制进单张 wall CanvasTexture，GPU 侧不单独占纹理）。
  var TEXTURE_MAX_BYTES = 48 * 1024 * 1024;

  var imageCache = {};   // url -> { img, at, disposed, bytes }
  var imageOrder = [];

  function now() {
    return (global.performance && global.performance.now) ? global.performance.now() : Date.now();
  }
  function bytesOf(img) {
    if (!img) return 0;
    var w = Number(img.naturalWidth || img.width) || 0;
    var h = Number(img.naturalHeight || img.height) || 0;
    return (w > 0 && h > 0) ? w * h * 4 : 0;
  }
  function totalBytes() {
    var sum = 0;
    for (var i = 0; i < imageOrder.length; i++) {
      var rec = imageCache[imageOrder[i]];
      if (rec) sum += rec.bytes || 0;
    }
    return sum;
  }

  function evictImages() {
    // 先按条数，再按字节（LRU 顺序 = imageOrder，最旧在前）。
    while (imageOrder.length > TEXTURE_MAX) { dropOldest(); }
    var guard = 0;
    while (totalBytes() > TEXTURE_MAX_BYTES && imageOrder.length > 1 && guard++ < TEXTURE_MAX + 4) { dropOldest(); }
  }
  function dropOldest() {
    var url = imageOrder.shift();
    var rec = imageCache[url];
    if (rec) rec.disposed = true;
    delete imageCache[url];
  }
  function getPosterImage(url, onReady) {
    if (!url) { if (onReady) onReady(null); return null; }
    var rec = imageCache[url];
    if (rec && !rec.disposed && rec.img && rec.img.complete && rec.img.naturalWidth) {
      var idx = imageOrder.indexOf(url);
      if (idx !== -1) imageOrder.splice(idx, 1);
      imageOrder.push(url);
      rec.at = now();
      if (onReady) onReady(rec.img);
      return rec.img;
    }
    var img = new Image();
    if ('crossOrigin' in img) { try { img.crossOrigin = 'anonymous'; } catch (e) {} }
    img.onload = function () {
      var r2 = imageCache[url] || (imageCache[url] = { img: null, at: now(), disposed: false, bytes: 0 });
      r2.img = img; r2.at = now(); r2.disposed = false; r2.bytes = bytesOf(img);
      if (imageOrder.indexOf(url) === -1) imageOrder.push(url);
      evictImages();
      if (onReady) onReady(img);
    };
    img.onerror = function () { if (onReady) onReady(null); };
    img.src = url;
    return null;
  }
  function clearImageCache() {
    imageOrder.forEach(function (url) { var r = imageCache[url]; if (r) r.disposed = true; });
    imageCache = {}; imageOrder = [];
  }
  function imageCacheStats() {
    return { entries: imageOrder.length, bytes: totalBytes(), maxEntries: TEXTURE_MAX, maxBytes: TEXTURE_MAX_BYTES };
  }

  SFV.browse3dImageCache = {
    getPosterImage: getPosterImage,
    evictImages: evictImages,
    clearImageCache: clearImageCache,
    imageCacheStats: imageCacheStats
  };
})(typeof window !== 'undefined' ? window : this);
