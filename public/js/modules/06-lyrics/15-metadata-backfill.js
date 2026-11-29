/*!
 * 06-lyrics/15-metadata-backfill.js — 封面/歌词拉源补齐引擎（主人 11-08 裁定）。
 *
 * 三裁定：① 懒补 + 全库批补；② 批补入口在系统 tab 视觉控制台；③ 本地曲补齐落 SQLite。
 *
 * 补齐口径：
 *   - 探针驱动：只补缺失项（probeTrackMetadata），已有内嵌/在线/自定义的一律不动。
 *   - 通道复用：封面走 fetchLxCoverViaSearch（best.pic 直链）、歌词走 fetchLxLyricViaSearch，
 *     严格匹配器 pickBestSearchMatch 原样生效——宁可留白也不错配。
 *   - 本地曲持久化：封面（https 直链 + localCoverSource:'online'）写 writeLocalLibraryDbAssets；
 *     歌词写 writeLocalLibraryDbLyrics。水合回灌见 13-local-library-engine.js 的 online 分支。
 *   - 负缓存：单曲补齐失败进冷却（FAILED_COOLDOWN_MS），批内不重复打同一首。
 *
 * 懒补接线（本文件之外）：
 *   - 封面：maybeFetchLxCover 对「当前播放的本地曲」放行（01-cover-custom-map.js），
 *     命中后回调 persistLocalCover 落库。
 *   - 歌词：fetchLyric 既有「无映射→聚合搜索」分支自动接管本地曲（:129 闸门拆除），
 *     applyFetchedLyricResponse 命中后回调 persistLocalLyric 落库。
 */

var METABACKFILL_FAILED_COOLDOWN_MS = 10 * 60 * 1000; // 单曲失败冷却 10 分钟
var METABACKFILL_BATCH_DELAY_MS = 350;                // 批内节流：两首之间停 350ms
var METABACKFILL_BATCH_MAX = 200;                     // 单轮批补上限（对齐 artist-warm 的会话上限思路）

var _metaBackfillFailedAt = Object.create(null);
var _metaBackfillBatch = {
  running: false, stopRequested: false,
  total: 0, done: 0, cover: 0, lyric: 0, failed: 0,
  current: '', stopped: false
};

function metaBackfillKey(song) {
  try {
    if (typeof songCustomCoverKey === 'function') return songCustomCoverKey(song) || '';
  } catch (_e) { /* 工装缺依赖时退回手拼 */ }
  song = song || {};
  if (song.localKey) return 'local:' + song.localKey;
  if (song.songmid || song.id) return (song.source || 'x') + ':' + (song.songmid || song.id);
  return 'meta:' + String(song.name || song.title || '') + '|' + String(song.artist || song.singer || '');
}

function metaBackfillCurrentSong() {
  try {
    if (typeof currentLocalSong !== 'undefined' && window.currentLocalSong) return window.currentLocalSong;
    var queue = window.playQueue, idx = window.currentIdx;
    if (Array.isArray(queue) && typeof idx === 'number' && idx >= 0 && idx < queue.length) return queue[idx];
  } catch (_e) { /* 非播放态 */ }
  return null;
}

/** 全库曲池：双池 catalog（本地 + 导入在线原始对象），缺 getter 时退纯本地，再退空。 */
function collectMetaBackfillPool() {
  var out = [], seen = Object.create(null);
  function push(list) {
    if (!Array.isArray(list)) return;
    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      if (!s || typeof s !== 'object') continue;
      var key = metaBackfillKey(s);
      if (!key || seen[key]) continue;
      seen[key] = true;
      out.push(s);
    }
  }
  try { if (typeof getFoliaCatalogSongs === 'function') push(getFoliaCatalogSongs()); } catch (_e) { /* 适配层缺席 */ }
  try { if (typeof getLocalLibraryTracks === 'function') push(getLocalLibraryTracks()); } catch (_e) { /* 引擎缺席 */ }
  return out;
}

/** 扫描缺失：给面板「探测缺失」按钮用。 */
function scanMetaBackfillGaps() {
  var pool = collectMetaBackfillPool();
  var noCover = 0, noLyric = 0, missing = 0, unsearchable = 0;
  for (var i = 0; i < pool.length; i++) {
    var p = probeTrackMetadata(pool[i]);
    if (!p.canBackfill) { if (!p.hasCover || !p.hasLyric) unsearchable++; continue; }
    var missCover = !p.hasCover, missLyric = !p.hasLyric;
    if (missCover) noCover++;
    if (missLyric) noLyric++;
    if (missCover || missLyric) missing++;
  }
  return { total: pool.length, noCover: noCover, noLyric: noLyric, missing: missing, unsearchable: unsearchable };
}

/**
 * 本地曲补齐封面落库：https 直链进 assets 表，localCoverSource='online' 区别于内嵌。
 * 水合回灌分支（engine online）读回 song.cover，不占 localCoverDataUrl 的内嵌语义。
 */
function persistMetaBackfillLocalCover(song, coverUrl) {
  if (!song || !song.localKey || !coverUrl) return Promise.resolve(false);
  if (typeof callLocalLibraryDb !== 'function') return Promise.resolve(false);
  return callLocalLibraryDb('writeLocalLibraryDbAssets', [{
    id: song.localKey, name: song.name || '', artist: song.artist || '', album: song.album || '',
    localCoverThumbDataUrl: coverUrl, localCoverLoaded: 1, localCoverSource: 'online'
  }]).then(function (r) { return !!(r && r.ok); }).catch(function () { return false; });
}

/** 本地曲补齐歌词落库（localLyricSource='online'），重启水合按既有 lyric 双字段回灌。 */
function persistMetaBackfillLocalLyric(song, lyricText) {
  if (!song || !song.localKey || !lyricText) return Promise.resolve(false);
  if (typeof callLocalLibraryDb !== 'function') return Promise.resolve(false);
  return callLocalLibraryDb('writeLocalLibraryDbLyrics', [{
    id: song.localKey, localLyricText: lyricText, localLyricLoaded: 1, localLyricSource: 'online'
  }]).then(function (r) { return !!(r && r.ok); }).catch(function () { return false; });
}

/**
 * 单曲补齐：探针 → 缺啥补啥。返回 { cover:boolean, lyric:boolean, skipped:boolean, cooldown:boolean }。
 * @param {object} song 目标曲（就地回填 song.cover / song.lyric）。
 * @param {object} opts { wantCover, wantLyric, force }；force=true 忽略失败冷却（批补用）。
 */
async function backfillSongMetadata(song, opts) {
  opts = opts || {};
  var result = { cover: false, lyric: false, skipped: false, cooldown: false };
  var probe = probeTrackMetadata(song);
  if (!probe.canBackfill) { result.skipped = true; return result; }
  var key = metaBackfillKey(song);
  if (!opts.force && _metaBackfillFailedAt[key]
    && Date.now() - _metaBackfillFailedAt[key] < METABACKFILL_FAILED_COOLDOWN_MS) {
    result.cooldown = true;
    return result;
  }
  var changed = false;
  if (opts.wantCover !== false && !probe.hasCover) {
    var url = null;
    try { url = typeof fetchLxCoverViaSearch === 'function' ? await fetchLxCoverViaSearch(song) : null; } catch (_e) { url = null; }
    if (url) {
      song.cover = url;
      result.cover = true; changed = true;
      if (probe.isLocal) persistMetaBackfillLocalCover(song, url);
      // 当前播放曲 → 借既有刷新钩子立即重绘全部封面渲染点
      try {
        if (typeof triggerLxCoverRefresh === 'function' && metaBackfillCurrentSong() === song) triggerLxCoverRefresh(song);
      } catch (_e2) { /* 重绘失败不影响回填 */ }
    }
  }
  if (opts.wantLyric !== false && !probe.hasLyric) {
    var payload = null;
    try { payload = typeof fetchLxLyricViaSearch === 'function' ? await fetchLxLyricViaSearch(song) : null; } catch (_e3) { payload = null; }
    var lyricText = payload && payload.lyric ? String(payload.lyric).trim() : '';
    if (lyricText) {
      song.lyric = lyricText;
      if (probe.isLocal) {
        if (!song.localLyricText) song.localLyricText = lyricText;
        if (!song.lyricSource) song.lyricSource = 'online';
        persistMetaBackfillLocalLyric(song, lyricText);
      }
      result.lyric = true; changed = true;
      // 当前播放曲 → 立即应用上屏（token 校验由 applyFetchedLyricResponse 自守）
      try {
        if (metaBackfillCurrentSong() === song && typeof applyFetchedLyricResponse === 'function'
          && typeof trackSwitchToken !== 'undefined') {
          applyFetchedLyricResponse(song, trackSwitchToken, payload, { persist: false });
        }
      } catch (_e4) { /* 上屏失败不影响回填 */ }
    }
  }
  if (!changed) _metaBackfillFailedAt[key] = Date.now();
  return result;
}

function metaBackfillProgress() {
  return {
    running: _metaBackfillBatch.running, total: _metaBackfillBatch.total, done: _metaBackfillBatch.done,
    cover: _metaBackfillBatch.cover, lyric: _metaBackfillBatch.lyric, failed: _metaBackfillBatch.failed,
    current: _metaBackfillBatch.current, stopped: _metaBackfillBatch.stopped
  };
}

function stopMetaBackfillBatch() { _metaBackfillBatch.stopRequested = true; }

/**
 * 全库批补：串行队列 + 节流 + 可停。进度经 opts.onProgress(progress) 回调。
 * @param {object} opts { wantCover, wantLyric, onlyLocal, onProgress }。
 */
async function runMetaBackfillBatch(opts) {
  opts = opts || {};
  if (_metaBackfillBatch.running) return { ok: false, error: 'BACKFILL_ALREADY_RUNNING' };
  var pool = collectMetaBackfillPool().filter(function (s) {
    var p = probeTrackMetadata(s);
    if (!p.canBackfill) return false;
    return (opts.wantCover !== false && !p.hasCover) || (opts.wantLyric !== false && !p.hasLyric);
  });
  if (opts.onlyLocal) pool = pool.filter(metaProbeIsLocalSong);
  var targets = pool.slice(0, METABACKFILL_BATCH_MAX);
  var batch = _metaBackfillBatch;
  batch.running = true; batch.stopRequested = false; batch.stopped = false;
  batch.total = targets.length; batch.done = 0; batch.cover = 0; batch.lyric = 0; batch.failed = 0; batch.current = '';
  function emit() { if (typeof opts.onProgress === 'function') { try { opts.onProgress(metaBackfillProgress()); } catch (_e) { /* UI 回调失败不阻断 */ } } }
  emit();
  for (var i = 0; i < targets.length; i++) {
    if (batch.stopRequested) { batch.stopped = true; break; }
    var song = targets[i];
    batch.current = String(song.name || song.title || '');
    emit();
    try {
      var r = await backfillSongMetadata(song, { wantCover: opts.wantCover, wantLyric: opts.wantLyric, force: true });
      if (r.cover) batch.cover++;
      if (r.lyric) batch.lyric++;
      if (!r.cover && !r.lyric) batch.failed++;
    } catch (_e2) { batch.failed++; }
    batch.done++;
    batch.current = '';
    emit();
    if (i < targets.length - 1 && !batch.stopRequested) {
      await new Promise(function (resolve) { setTimeout(resolve, METABACKFILL_BATCH_DELAY_MS); });
    }
  }
  batch.running = false; batch.current = '';
  emit();
  return { ok: true, done: batch.done, cover: batch.cover, lyric: batch.lyric, failed: batch.failed, stopped: batch.stopped };
}

if (typeof window !== 'undefined') {
  window.stellaMetaBackfill = {
    probe: probeTrackMetadata,
    scanGaps: scanMetaBackfillGaps,
    backfillSong: backfillSongMetadata,
    runBatch: runMetaBackfillBatch,
    stopBatch: stopMetaBackfillBatch,
    progress: metaBackfillProgress,
    persistLocalCover: persistMetaBackfillLocalCover,
    persistLocalLyric: persistMetaBackfillLocalLyric
  };
}
