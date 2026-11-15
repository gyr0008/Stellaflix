'use strict';
/**
 * B2 · 2B 有界缓存、字节预算与分批释放（只读诊断之外的唯一写点）
 *
 * 背景：B0/B1 已把 playlistCoverCache / coverDepthCache / beatMapCache / djBeatMapCache
 * 收敛成"条数有界"平台，但条数不等于字节——一张 4K 海报解码后是 32MiB，
 * 80 张缩略图也可能不到 2MiB。本模块把治理口径升级为"条数 + 像素字节"双上限，
 * 并把大对象的真实释放（GPU dispose / Canvas 后备存储释放）分批摊到多帧执行。
 *
 * 字节口径（与 B2 报告一致，禁止把 Image 对象数当显存数）：
 *   image   : w*h*4          —— Image/HTMLImageElement 解码后的 RGBA 后备字节，不含 mipmap。
 *                              若该图随后被上传为 Three 纹理且 generateMipmaps=true，
 *                              GPU 侧占用为 w*h*4*4/3（见 09a-resource-ledger 的 textureBytes）。
 *   canvas  : w*h*4          —— Canvas 像素后备字节，不含 mipmap。
 *   dataUrl : ceil((len-prefix)*3/4) —— base64 dataURL 的净载荷字节。
 *   texture : w*h*4*(mipmaps ? 4/3 : 1)
 *   geometry: sum(attribute.array.byteLength) + index.array.byteLength
 *
 * 保护集：淘汰前必须拿到"保护键"集合（当前曲目 / 可见行 / 过渡层）。
 * 拿不到保护集合时本模块拒绝淘汰（宁可暂时超限，也不制造黑闪 / 歌词断层 / 双份驻留）。
 *
 * 分批释放：enqueueBatchedReleases() 把真实释放动作排入队列，
 * 每 tick 最多 RELEASE_MAX_PER_TICK 个对象且不超过 RELEASE_BUDGET_MS 毫秒，
 * 避免切歌 / 关闭页面当帧集中释放造成卡顿。
 */
(function (global) {
  var MB = 1048576;
  var RELEASE_MAX_PER_TICK = 12;
  var RELEASE_BUDGET_MS = 4;

  var BYTE_FORMULAS = {
    image: 'w*h*4（不含 mipmap；上传为纹理且 generateMipmaps=true 时 GPU 侧为 w*h*4*4/3）',
    canvas: 'w*h*4（不含 mipmap）',
    dataUrl: 'Math.ceil((len - prefix) * 3 / 4)（base64 净载荷）',
    texture: 'w*h*4*(mipmaps ? 4/3 : 1)',
    geometry: 'sum(attribute.array.byteLength) + index.array.byteLength'
  };

  function nowMs() {
    return (global.performance && global.performance.now) ? global.performance.now() : Date.now();
  }

  // ── 字节估算 ────────────────────────────────────────────────────────────
  function estimateImageBytes(img) {
    if (!img) return 0;
    var w = Number(img.naturalWidth || img.width) || 0;
    var h = Number(img.naturalHeight || img.height) || 0;
    if (w <= 0 || h <= 0) return 0;
    return w * h * 4;
  }
  function estimateCanvasBytes(canvas) {
    if (!canvas) return 0;
    var w = Number(canvas.width) || 0;
    var h = Number(canvas.height) || 0;
    if (w <= 0 || h <= 0) return 0;
    return w * h * 4;
  }
  function estimateDataUrlBytes(url) {
    if (typeof url !== 'string' || !url) return 0;
    var comma = url.indexOf(',');
    if (url.indexOf('data:') === 0 && comma >= 0) {
      return Math.ceil((url.length - comma - 1) * 3 / 4);
    }
    // 非 dataURL（blob: / http(s): / stellaflix-local:）—— 只计字符串本身，不假装有像素字节
    return 0;
  }
  function estimateTextureBytes(width, height, mipmaps) {
    var w = Number(width) || 0;
    var h = Number(height) || 0;
    if (w <= 0 || h <= 0) return 0;
    // 字节数取整：mipmap 链（1/4 + 1/16 + …）约等于 4/3，非 2 的幂尺寸时会有小数。
    return Math.round(w * h * 4 * (mipmaps ? 4 / 3 : 1));
  }

  // ── 保护集提供者 ────────────────────────────────────────────────────────
  // 08-desktop-render-power.js 在加载时注册；写入方在淘汰瞬间才读取，
  // 因此保护集始终是当前曲目 / 可见行 / 过渡层的最新快照。
  var protectionProviders = Object.create(null);
  function setProtectionProvider(name, fn) {
    if (!name || typeof fn !== 'function') return;
    protectionProviders[String(name)] = fn;
  }
  function getProtectedKeys(name) {
    var fn = name ? protectionProviders[String(name)] : null;
    if (!fn) return null; // 拿不到保护集合 → 调用方必须放弃淘汰
    try { return fn() || Object.create(null); } catch (e) { return null; }
  }

  // ── 有界淘汰 ────────────────────────────────────────────────────────────
  /**
   * @param {Object} cache      key -> record
   * @param {Object} options
   *   maxEntries   条数上限（0/缺省 = 不限）
   *   maxBytes     字节上限（0/缺省 = 不限）
   *   byteOf       (rec, key) -> Number
   *   orderKeys    可选的 LRU 顺序数组（与 cache 同步维护，最旧在前）
   *   protectKey   保护集名字（已注册 provider）；未注册则拒绝淘汰
   *   isProtected  (key, rec) -> Boolean，额外的保护判定
   *   onEvict      (rec, key) -> void，回收动作（内部会走分批释放）
   * @returns {{evicted:number, freedBytes:number, entries:number, bytes:number, blocked:boolean}}
   */
  function enforceCacheBudget(cache, options) {
    var result = { evicted: 0, freedBytes: 0, entries: 0, bytes: 0, blocked: false };
    if (!cache) return result;
    options = options || {};
    var maxEntries = Number(options.maxEntries) || 0;
    var maxBytes = Number(options.maxBytes) || 0;
    var byteOf = typeof options.byteOf === 'function' ? options.byteOf : null;
    var orderKeys = Array.isArray(options.orderKeys) ? options.orderKeys : null;
    var isProtected = typeof options.isProtected === 'function' ? options.isProtected : null;
    var onEvict = typeof options.onEvict === 'function' ? options.onEvict : null;

    if (!maxEntries && !maxBytes) return result;

    var protectedKeys = null;
    if (options.protectKey) {
      protectedKeys = getProtectedKeys(options.protectKey);
      if (!protectedKeys) {
        // 没有保护集合就没有安全性证明 —— 放弃本次淘汰。
        result.blocked = true;
        return result;
      }
    }

    var keys = Object.keys(cache);
    var entries = keys.length;
    var bytes = 0;
    var bytesByKey = Object.create(null);
    for (var i = 0; i < keys.length; i++) {
      var b = byteOf ? Number(byteOf(cache[keys[i]], keys[i])) || 0 : 0;
      bytesByKey[keys[i]] = b;
      bytes += b;
    }
    result.entries = entries;
    result.bytes = bytes;
    if (entries <= maxEntries && bytes <= maxBytes) return result;

    // 淘汰顺序：优先按 orderKeys（最旧在前），再补齐 orderKeys 缺失的新键。
    var order = [];
    var seen = Object.create(null);
    if (orderKeys) {
      for (var k = 0; k < orderKeys.length; k++) {
        var ok = String(orderKeys[k]);
        if (seen[ok] || !cache[ok]) continue;
        seen[ok] = true;
        order.push(ok);
      }
    }
    for (var j = 0; j < keys.length; j++) {
      if (seen[keys[j]]) continue;
      seen[keys[j]] = true;
      order.push(keys[j]);
    }

    var evictList = [];
    for (var m = 0; m < order.length; m++) {
      if (entries <= maxEntries && bytes <= maxBytes) break;
      var key = order[m];
      var rec = cache[key];
      if (!rec) continue;
      if (protectedKeys && protectedKeys[key]) continue;
      if (isProtected && isProtected(key, rec)) continue;
      delete cache[key];
      if (orderKeys) {
        var idx = orderKeys.indexOf(key);
        if (idx >= 0) orderKeys.splice(idx, 1);
      }
      bytes -= bytesByKey[key] || 0;
      entries -= 1;
      result.evicted += 1;
      result.freedBytes += bytesByKey[key] || 0;
      evictList.push({ rec: rec, key: key });
    }
    // 保护集优先：若全部受保护仍超限，不强行回收（避免黑闪 / 歌词断层）。
    if (evictList.length && onEvict) {
      enqueueBatchedReleases(evictList, function (item) {
        try { onEvict(item.rec, item.key); } catch (e) { /* ignore */ }
      });
    }
    result.entries = entries;
    result.bytes = bytes;
    return result;
  }

  // ── 分批释放 ────────────────────────────────────────────────────────────
  var releaseQueue = [];
  var releaseTimer = 0;
  var releaseStats = { queued: 0, released: 0, ticks: 0, lastTickObjects: 0, lastTickMs: 0, pending: 0 };

  function enqueueBatchedReleases(records, release) {
    if (!records || !records.length || typeof release !== 'function') return 0;
    releaseQueue.push({ records: records.slice(), index: 0, release: release });
    releaseStats.queued += records.length;
    releaseStats.pending = releaseQueue.length;
    if (!releaseTimer) {
      releaseTimer = setTimeout(flushBatchedReleases, 0);
    }
    return records.length;
  }

  function flushBatchedReleases() {
    releaseTimer = 0;
    releaseStats.ticks += 1;
    var startedAt = nowMs();
    var processed = 0;
    while (releaseQueue.length && processed < RELEASE_MAX_PER_TICK) {
      var job = releaseQueue[0];
      if (job.index >= job.records.length) {
        releaseQueue.shift();
        continue;
      }
      var item = job.records[job.index++];
      try { job.release(item); } catch (e) { /* ignore */ }
      processed += 1;
      releaseStats.released += 1;
      if (processed >= RELEASE_MAX_PER_TICK) break;
      if (nowMs() - startedAt >= RELEASE_BUDGET_MS) break;
    }
    releaseStats.lastTickObjects = processed;
    releaseStats.lastTickMs = Math.max(0, nowMs() - startedAt);
    releaseStats.pending = releaseQueue.length;
    if (releaseQueue.length) releaseTimer = setTimeout(flushBatchedReleases, 8);
  }

  function batchedReleaseStats() {
    return {
      queued: releaseStats.queued,
      released: releaseStats.released,
      pending: releaseStats.pending,
      ticks: releaseStats.ticks,
      lastTickObjects: releaseStats.lastTickObjects,
      lastTickMs: releaseStats.lastTickMs
    };
  }

  // ── 统计 ────────────────────────────────────────────────────────────────
  function describeCache(cache, byteOf) {
    var keys = cache ? Object.keys(cache) : [];
    var bytes = 0;
    for (var i = 0; i < keys.length; i++) {
      bytes += byteOf ? Number(byteOf(cache[keys[i]], keys[i])) || 0 : 0;
    }
    return { entries: keys.length, bytes: bytes, mb: Math.round(bytes / MB * 100) / 100 };
  }

  function stats() {
    return {
      byteFormulas: BYTE_FORMULAS,
      protectionProviders: Object.keys(protectionProviders),
      batchedRelease: batchedReleaseStats()
    };
  }

  var api = {
    MB: MB,
    BYTE_FORMULAS: BYTE_FORMULAS,
    RELEASE_MAX_PER_TICK: RELEASE_MAX_PER_TICK,
    RELEASE_BUDGET_MS: RELEASE_BUDGET_MS,
    estimateImageBytes: estimateImageBytes,
    estimateCanvasBytes: estimateCanvasBytes,
    estimateDataUrlBytes: estimateDataUrlBytes,
    estimateTextureBytes: estimateTextureBytes,
    setProtectionProvider: setProtectionProvider,
    getProtectedKeys: getProtectedKeys,
    enforceCacheBudget: enforceCacheBudget,
    enqueueBatchedReleases: enqueueBatchedReleases,
    flushBatchedReleases: flushBatchedReleases,
    batchedReleaseStats: batchedReleaseStats,
    describeCache: describeCache,
    stats: stats
  };

  global.__stellaflixBoundedCache = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
