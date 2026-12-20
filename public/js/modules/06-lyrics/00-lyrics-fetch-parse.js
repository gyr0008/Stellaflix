function hasUsableLyricLines(lines) {
  return (Array.isArray(lines) ? lines : []).some(function (line) {
    return line && !line.fallback && !isNoLyricText(line.text);
  });
}
var lyricQueuePrefetchTimer = 0;
var lyricQueuePrefetchToken = 0;
var lyricQueuePrefetchBusy = false;
var lyricQueuePrefetchKeys = {};
function lyricTranslationTextFromAliases(source) {
  source = source || {};
  return source.tlyric || source.trans || source.translatedLyric || source.translation || source.translated_lyric || '';
}
// 批 T15.5b：歌词统一走 lx 音源——POST /api/lx-source/lyric {source, musicInfo}
// → server.js:8118 → lxSourceHost.getLyric（上游 index.html:32107 同款消费形态）。
// 官方五路歌词路由（网易云裸 id 路由 + qq/kugou/qishui/spotify 四路分派）的消费方在此
// 整体退役，路由本体删除归 T16。
// 无 lx 源映射（汽水/Spotify/本地/lx 自定义源）不发网络，直接落「暂无歌词」标题兜底；
// 上游 platform-lyric 裸 HTTP 兜底链（index.html:32058-32135）按 YAGNI 未移植——无源即无线上歌词。
var LX_LYRIC_SOURCES = { tx: 1, wy: 1, kw: 1, kg: 1, mg: 1 };
var LX_LYRIC_PROVIDER_ALIAS = { qq: 'tx', netease: 'wy', kuwo: 'kw', kugou: 'kg', migu: 'mg' };

function lxLyricSourceForSong(songOrId) {
  var song = (songOrId && typeof songOrId === 'object') ? songOrId : null;
  // 裸 id 调用沿用旧网易云数字 id 语义。
  if (!song) return 'wy';
  if (song.type === 'local' ||
    song.source === 'local' || song.localUrl || song.localKey) return '';
  var provider = typeof songProviderKey === 'function' ? songProviderKey(song) : String(song.source || song.provider || 'netease');
  var raw = String(song.source || song.provider || provider || '').toLowerCase();
  if (LX_LYRIC_SOURCES[raw]) return raw;
  var alias = LX_LYRIC_PROVIDER_ALIAS[raw] || LX_LYRIC_PROVIDER_ALIAS[provider];
  return alias && LX_LYRIC_SOURCES[alias] ? alias : '';
}

// musicInfo 即 lx 沙箱脚本 getLyric 的入参：逐源只带该源解析器真正需要的标识字段
// （tx→mid、kw→songmid、kg→hash、wy/mg→数字 id），其余字段仅作匹配辅助。
function lxLyricMusicInfo(songOrId) {
  var song = (songOrId && typeof songOrId === 'object') ? songOrId : { id: songOrId };
  var sourceName = lxLyricSourceForSong(songOrId);
  var rawId = song.id != null && song.id !== '' ? String(song.id) : '';
  var info = {
    type: 'music',
    source: sourceName,
    name: song.name || song.title || '',
    singer: song.singer || song.artist || song.author || ''
  };
  if (sourceName === 'tx') {
    info.mid = song.mid || song.songmid || rawId;
    if (/^\d+$/.test(rawId)) info.id = rawId;
  } else if (sourceName === 'kw') {
    info.songmid = song.songmid || song.mid || rawId;
    if (rawId) info.id = rawId;
  } else if (sourceName === 'kg') {
    info.hash = song.hash || song.fileHash || song.audioHash || rawId;
    info.albumId = song.albumId || song.album_audio_id || '';
  } else {
    info.id = rawId || song.copyrightId || song.sid || '';
    if (sourceName === 'mg') info.copyrightId = song.copyrightId || rawId || '';
  }
  info.albumName = song.albumName || song.album || '';
  info.interval = song.interval || song.duration || '';
  info.img = song.picUrl || song.img || song.cover || song.coverUrl || '';
  return info;
}

function fetchLxLyricPayload(songOrId, options) {
  options = options || {};
  var sourceName = lxLyricSourceForSong(songOrId);
  if (!sourceName) return Promise.resolve(null);
  return apiJson('/api/lx-source/lyric', Object.assign({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ source: sourceName, musicInfo: lxLyricMusicInfo(songOrId) }),
    timeoutMs: 22000
  }, options));
}

// 批-青听：封面跨源兜底，与歌词同款消费形态。
// 青听网关只取链，封面无 lyric/pic action → 经 /api/lx-source/pic 向其它已启用源借图。
// 请求体契约与歌词完全一致：{ source, musicInfo }（由 lxLyricSourceForSong/lxLyricMusicInfo 构造）；
// 无 lx 源映射（汽水/Spotify/本地/lx 自定义源）lxLyricSourceForSong 返回 '' → 不发网络，直接 null。
// 返回借到的封面 URL 字符串；失败/无图返回 null（调用方据此不回填）。
function fetchLxCoverUrl(songOrId, options) {
  options = options || {};
  var sourceName = lxLyricSourceForSong(songOrId);
  if (!sourceName) return Promise.resolve(null);
  return apiJson('/api/lx-source/pic', Object.assign({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ source: sourceName, musicInfo: lxLyricMusicInfo(songOrId) }),
    timeoutMs: 15000
  }, options)).then(function (r) {
    return (r && r.ok && r.url) ? r.url : null;
  }).catch(function () { return null; });
}

// 批-青听/源无关补齐：用歌名+歌手在已启用 LX 源聚合搜索，挑最佳匹配，再走既有取词/取图通道。
// 触发前提：歌曲非本地、且有歌名（无歌名无法搜索）。本地歌按现状不联网。
// 匹配严格：歌名归一后必须相等（避免乱配），歌手命中给加分；无歌名匹配则返回 null（宁可留白也不错配）。
function lxMatchNorm(t) {
  return String(t == null ? '' : t).toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[_\-·・、，。.!！?？()（）\[\]【】"'“”]/g, '')
    .replace(/\(.*?\)|（.*?）/g, '');
}
function pickBestSearchMatch(songs, song) {
  if (!Array.isArray(songs) || !songs.length || !song) return null;
  var wantName = lxMatchNorm(song.name || song.title);
  var wantArtist = lxMatchNorm(song.artist || song.singer);
  if (!wantName) return null;
  var best = null, bestScore = -1;
  for (var i = 0; i < songs.length; i++) {
    var c = songs[i];
    if (!c) continue;
    var cn = lxMatchNorm(c.name || c.title || '');
    if (cn !== wantName) continue; // 歌名必须精确匹配
    var ca = lxMatchNorm(c.singer || c.artist || '');
    var score = 0;
    if (wantArtist && ca === wantArtist) score += 2;
    else if (wantArtist && ca && (ca.indexOf(wantArtist) >= 0 || wantArtist.indexOf(ca) >= 0)) score += 1;
    if (score > bestScore) { bestScore = score; best = c; }
  }
  return best;
}

// 精确匹配候选：按源去重（每源取歌手得分最高的条目）后按分数降序，供取词逐个尝试。
// LX 源间歌词覆盖差异大（tx/kw/kg/mg 有条目却空词、wy 有词），只试最佳会漏词；
// 同源重复条目再多也没意义，去重后每源一个代表即可。
var LYRIC_SEARCH_CANDIDATE_MAX = 5;
function rankLyricSearchCandidates(songs, song) {
  if (!Array.isArray(songs) || !songs.length || !song) return [];
  var wantName = lxMatchNorm(song.name || song.title);
  var wantArtist = lxMatchNorm(song.artist || song.singer);
  if (!wantName) return [];
  var bySource = Object.create(null);
  var order = [];
  for (var i = 0; i < songs.length; i++) {
    var c = songs[i];
    if (!c) continue;
    if (lxMatchNorm(c.name || c.title || '') !== wantName) continue;
    var ca = lxMatchNorm(c.singer || c.artist || '');
    var score = 0;
    if (wantArtist && ca === wantArtist) score += 2;
    else if (wantArtist && ca && (ca.indexOf(wantArtist) >= 0 || wantArtist.indexOf(ca) >= 0)) score += 1;
    var srcKey = String(c.source || '').trim() || '_';
    if (!bySource[srcKey]) { bySource[srcKey] = { song: c, score: score }; order.push(srcKey); }
    else if (score > bySource[srcKey].score) bySource[srcKey] = { song: c, score: score };
  }
  return order.map(function (k) { return bySource[k]; })
    .sort(function (a, b) { return b.score - a.score; })
    .map(function (item) { return item.song; });
}
async function fetchLxLyricViaSearch(songOrId) {
  var song = (songOrId && typeof songOrId === 'object') ? songOrId : null;
  if (!song) return null;
  // 主人 11-08 裁定「拉源补齐适配本地」：这里原本把本地歌一刀切排除（return null），
  // 导致本地歌无内嵌词时永远「暂无歌词」。现拆闸：本地歌与在线歌同走歌名+歌手聚合搜索，
  // 严格匹配器 pickBestSearchMatch（歌名归一必须相等）原样生效，宁可留白也不错配。
  // 调用频率安全：本函数只被当前播放曲的 fetchLyric 兜底链与批补引擎（串行+节流）调用。
  var name = String(song.name || song.title || '').trim();
  var artist = String(song.artist || song.singer || '').trim();
  if (!name) return null;
  var query = (name + ' ' + artist).trim();
  var search;
  try {
    search = await apiJson('/api/lx-source/search?q=' + encodeURIComponent(query) + '&limit=12&sources=wy,tx,kw,kg,mg&t=' + Date.now(), { timeoutMs: 12000 });
  } catch (_) { return null; }
  if (!search || !Array.isArray(search.songs) || !search.songs.length) return null;
  var candidates = typeof rankLyricSearchCandidates === 'function'
    ? rankLyricSearchCandidates(search.songs, song)
    : (pickBestSearchMatch(search.songs, song) ? [pickBestSearchMatch(search.songs, song)] : []);
  if (!candidates.length) return null;
  if (typeof fetchLxLyricPayload !== 'function') return null;
  // 最佳候选无词（LX 源歌词覆盖参差）时依次尝试次优，最多 LYRIC_SEARCH_CANDIDATE_MAX 个，避免请求放大。
  var tryCount = Math.min(candidates.length, LYRIC_SEARCH_CANDIDATE_MAX);
  for (var ci = 0; ci < tryCount; ci++) {
    var payload = await fetchLxLyricPayload(candidates[ci]);
    if (payload && payload.lyric && String(payload.lyric).trim()) return payload;
  }
  return null;
}

// 封面搜索补齐：同上，但走取图通道（复用 pickBestSearchMatch / lxMatchNorm）。
async function fetchLxCoverViaSearch(songOrId) {
  var song = (songOrId && typeof songOrId === 'object') ? songOrId : null;
  if (!song) return null;
  // 主人 11-08 裁定「拉源补齐适配本地」：与 fetchLxLyricViaSearch 同步拆本地闸。
  // 防风暴不在这里：maybeFetchLxCover 侧只放行「当前播放的本地曲」（列表渲染不触发），
  // 批补引擎自己串行+节流。此处保持纯通道语义：给谁搜都能搜。
  var name = String(song.name || song.title || '').trim();
  var artist = String(song.artist || song.singer || '').trim();
  if (!name) return null;
  var query = (name + ' ' + artist).trim();
  var search;
  try {
    search = await apiJson('/api/lx-source/search?q=' + encodeURIComponent(query) + '&limit=12&sources=wy,tx,kw,kg,mg&t=' + Date.now(), { timeoutMs: 12000 });
  } catch (_) { return null; }
  if (!search || !Array.isArray(search.songs) || !search.songs.length) return null;
  if (typeof pickBestSearchMatch !== 'function') return null;
  var best = pickBestSearchMatch(search.songs, song);
  if (!best) return null;
  // 优先用搜索结果自带的封面直链（best.pic）：LX 源脚本只实现 lyric、未实现 pic action，
  // /api/lx-source/pic 对 wy/tx/kw/kg/mg 恒返空；而搜索结果的 pic 字段已是命中源的封面 URL，最可靠。
  var pic = (best && typeof best.pic === 'string') ? best.pic.trim() : '';
  if (pic && /^https?:\/\//i.test(pic)) return pic;
  // 兜底：极少数源若 pic 字段缺失，再退回 pic action（对 LX 源通常仍为空，但保留通道）。
  if (typeof fetchLxCoverUrl !== 'function') return null;
  return fetchLxCoverUrl(best);
}

function persistentLyricCacheKey(song) {
  song = song || {};
  var provider = typeof songProviderKey === 'function' ? songProviderKey(song) : (song.source || song.provider || 'netease');
  var id = song.id || song.mid || song.songmid || song.hash || '';
  var artist = song.artist || song.singer || song.artists || '';
  return ['lyrics-v1', provider, id, song.name || song.title || '', artist].join('|');
}

function readPersistentLyricCache(song) {
  if (!window.desktopWindow || typeof window.desktopWindow.readLyricCache !== 'function') return Promise.resolve(null);
  return window.desktopWindow.readLyricCache(persistentLyricCacheKey(song)).then(function (result) {
    return result && result.ok && result.hit && result.payload ? result.payload : null;
  }).catch(function () { return null; });
}

function writePersistentLyricCache(song, payload, tier) {
  if (!window.desktopWindow || typeof window.desktopWindow.writeLyricCache !== 'function' || !payload || typeof payload !== 'object') return;
  // 记录产出层级：读取时只有「缓存层级 == 当前顺序最高可用层级」才命中，
  // 否则视为未命中继续链路（下次成功会覆盖旧缓存，等效清理）。
  var stored = payload;
  if (tier != null && String(tier)) {
    stored = Object.assign({}, payload);
    stored.tier = String(tier);
  }
  window.desktopWindow.writeLyricCache(persistentLyricCacheKey(song), stored).catch(function () {});
}

// 在线载荷对应的缓存层级：取当前顺序里第一个内容匹配的在线级。
function lyricOnlineCacheTier(song, payload) {
  var plan = lyricFetchPlanForSong(song);
  if (!plan) return null;
  var hasWords = !!(String((payload && (payload.yrc || payload.lxlyric)) || '').trim());
  var hasLrc = !!(String((payload && payload.lyric) || '').trim());
  for (var i = 0; i < plan.tiers.length; i++) {
    var tier = plan.tiers[i];
    if (tier.kind === 'online-word' && hasWords) return tier.id;
    if (tier.kind === 'online-lrc' && hasLrc) return tier.id;
  }
  return null;
}

function lyricQueuePrefetchCandidate(song) {
  if (!song || song.type === 'local' || song.source === 'local' || song.localUrl) return false;
  return !!(song.id || song.mid || song.songmid || song.hash || song.name || song.title);
}

function nextQueueLyricPrefetchSong(fromIndex) {
  if (!Array.isArray(playQueue) || playQueue.length < 2) return null;
  var total = playQueue.length;
  var from = isFinite(Number(fromIndex)) ? Math.round(Number(fromIndex)) : currentIdx;
  for (var step = 1; step < total; step++) {
    var index = (from + step + total) % total;
    if (index === currentIdx) continue;
    var song = playQueue[index];
    if (!lyricQueuePrefetchCandidate(song)) continue;
    var key = persistentLyricCacheKey(song);
    if (!key || lyricQueuePrefetchKeys[key]) continue;
    return { song: song, key: key };
  }
  return null;
}

function scheduleQueueLyricPrefetch(fromIndex, delay) {
  if (lyricQueuePrefetchTimer) clearTimeout(lyricQueuePrefetchTimer);
  lyricQueuePrefetchTimer = 0;
  if (lyricQueuePrefetchBusy || !Array.isArray(playQueue) || playQueue.length < 2) return false;
  var token = ++lyricQueuePrefetchToken;
  var wait = Math.max(1200, Number(delay) || 2400);
  lyricQueuePrefetchTimer = setTimeout(function () {
    lyricQueuePrefetchTimer = 0;
    runQueueLyricPrefetch(fromIndex, token);
  }, wait);
  return true;
}

async function runQueueLyricPrefetch(fromIndex, token) {
  if (token !== lyricQueuePrefetchToken || lyricQueuePrefetchBusy) return false;
  if (audio && audio.paused) return false;
  var candidate = nextQueueLyricPrefetchSong(fromIndex);
  if (!candidate) return false;
  lyricQueuePrefetchKeys[candidate.key] = true;
  lyricQueuePrefetchBusy = true;
  try {
    var cached = await readPersistentLyricCache(candidate.song);
    if (token !== lyricQueuePrefetchToken) return false;
    if (cached) return true;
    var response = await fetchLxLyricPayload(candidate.song);
    if (token !== lyricQueuePrefetchToken) return false;
    if (!response) return false;
    var merged = mergeInlineLyricResponseForSong(candidate.song, response || {});
    var state = parseLyricResponseToOriginalState(candidate.song, merged);
    if (!state || !state.usableLyric) return false;
    writePersistentLyricCache(candidate.song, merged, lyricOnlineCacheTier(candidate.song, merged));
    return true;
  } catch (_) {
    return false;
  } finally {
    lyricQueuePrefetchBusy = false;
  }
}

function applyFetchedLyricResponse(song, token, response, options) {
  options = options || {};
  if (token !== trackSwitchToken) return null;
  // 先 Snapshot「应用前」状态：本地曲是否已有词。parseLyricResponseToOriginalState 可能就地写 song.lyric，
  // 之后就没法区分「内嵌词」和「这条联网补来的词」了。
  var songHadLyricBefore = !!(song && (song.lyric || song.localLyricText));
  var mergedResponse = mergeInlineLyricResponseForSong(song, response || {});
  cancelPendingTrackFallbackLyrics();
  var state = parseLyricResponseToOriginalState(song, mergedResponse);
  setOriginalLyricsState(state.lines, state.hasNativeKaraoke, state.timingSource, state.translationLines, state.translationSource);
  applyPreferredLyricsForCurrent(true);
  if (state.usableLyric && options.persist !== false) writePersistentLyricCache(song, mergedResponse, options.tier);
  // 本地曲联网补词落库（主人 11-08 裁定③）：本地歌原本无词、这条是搜索补来的且应用成功
  // → 写回本地曲库 SQLite（owner=window.stellaMetaBackfill），重启后不必再联网。
  // 内嵌词路径（applyLocalTrackLyricOnDemand）带 persist:false 且应用前已有 localLyricText，不会进这里。
  if (state.usableLyric && options.persist !== false && !songHadLyricBefore && song
    && (song.type === 'local' || song.source === 'local' || song.localKey || song.localUrl)) {
    var lyricText = String((mergedResponse && mergedResponse.lyric) || '').trim();
    var backfillApi = (typeof window !== 'undefined') ? window.stellaMetaBackfill : null;
    if (lyricText && backfillApi && typeof backfillApi.persistLocalLyric === 'function') {
      backfillApi.persistLocalLyric(song, lyricText);
    }
  }
  return state;
}

function refreshPersistentLyricCache(song) {
  fetchLxLyricPayload(song).then(function (response) {
    if (!response) return;
    var mergedResponse = mergeInlineLyricResponseForSong(song, response || {});
    var state = parseLyricResponseToOriginalState(song, mergedResponse);
    if (state && state.usableLyric) writePersistentLyricCache(song, mergedResponse, lyricOnlineCacheTier(song, mergedResponse));
  }).catch(function () {});
}
function mergeInlineLyricResponseForSong(song, response) {
  response = Object.assign({}, response || {});
  if (!response.tlyric) response.tlyric = lyricTranslationTextFromAliases(response);
  if (!song || typeof song !== 'object') return response;
  if (!response.lyric && song.lyric) response.lyric = song.lyric;
  if (!response.tlyric) response.tlyric = lyricTranslationTextFromAliases(song);
  if (!response.yrc && (song.yrc || song.qrc)) response.yrc = song.yrc || song.qrc;
  if (!response.ytlrc && song.ytlrc) response.ytlrc = song.ytlrc;
  return response;
}
function lyricFallbackTextForSong(song) {
  song = song || {};
  var title = String(song.name || song.title || '').trim();
  var artist = String(song.artist || '').trim();
  if (!title && document) title = String(document.getElementById('thumb-title') && document.getElementById('thumb-title').textContent || '').trim();
  if (!artist && document) artist = String(document.getElementById('thumb-artist') && document.getElementById('thumb-artist').textContent || '').trim();
  if (!title) return '';
  return artist ? title + ' - ' + artist : title;
}
function withLyricFallbackForSong(song, lines) {
  lines = Array.isArray(lines) ? lines.filter(function (line) { return line && String(line.text || '').trim(); }) : [];
  if (lines.length && !lines.every(function (line) { return isNoLyricText(line.text); })) return lines;
  var text = lyricFallbackTextForSong(song);
  return text ? [{ t: 0, text: text, duration: 9999, charCount: Math.max(1, text.length), fallback: true }] : [];
}
function parseLyricResponseToOriginalState(song, response) {
  response = response || {};
  var nativeLines = parseYrcText(response.yrc || '');
  var wordSource = 'yrc';
  if (!nativeLines.some(function (line) { return line.words && line.words.length; })) {
    // lx 逐字歌词（lx-source/lyric 的 lxlyric 字段）在无 yrc 原生逐字时顶上，
    // 形态同上游 index.html:32115 parseLxWordLyricText → timingSource='lx-word'。
    var lxWordLines = parseLxWordLyricText(response.lxlyric || '');
    if (lxWordLines.some(function (line) { return line.words && line.words.length; })) {
      nativeLines = lxWordLines;
      wordSource = 'lx';
    }
  }
  var lrcLines = parseLyricText(response.lyric || '');
  var translationPayload = buildLyricTranslationPayload(response);
  var translationLines = translationPayload.lines;
  var hasNativeKaraoke = nativeLines.some(function (line) { return line.words && line.words.length; });
  var timingSource = hasNativeKaraoke ? (wordSource === 'lx' ? 'lx-word' : 'yrc-word') :
    (nativeLines.length ? (wordSource === 'lx' ? 'lx-line' : 'yrc-line') : (lrcLines.length ? 'lrc-line' : 'fallback'));
  var primaryLines = nativeLines.length ? nativeLines : lrcLines;
  var lines = withLyricFallbackForSong(song, attachLyricTranslations(primaryLines, translationLines));
  if (lines.length && lines[0].fallback) timingSource = 'fallback';
  return {
    lines: cloneLyricLines(lines),
    hasNativeKaraoke: hasNativeKaraoke,
    timingSource: timingSource,
    translationLines: cloneLyricLines(translationLines),
    translationSource: translationPayload.source,
    usableLyric: hasUsableLyricLines(lines),
    cachedAt: Date.now()
  };
}
function shouldRetryStartupLyricFetch(song, token, attempt) {
  if (!song || token !== trackSwitchToken || (attempt || 0) >= 3) return false;
  if (song.type === 'local' || song.source === 'local' || song.localKey) return false;
  return !!(startupAutoplayPreference || restoredLastPlaybackSnapshot || pendingPlaybackResumeAt > 0);
}
function scheduleStartupLyricFetchRetry(song, token, attempt) {
  var delays = [700, 1600, 3200];
  var delay = delays[Math.max(0, Math.min(delays.length - 1, attempt || 0))];
  setTimeout(function () {
    if (token === trackSwitchToken) fetchLyric(song, token, (attempt || 0) + 1);
  }, delay);
}
var pendingTrackFallbackLyricTimer = 0;
function cancelPendingTrackFallbackLyrics() {
  if (pendingTrackFallbackLyricTimer) {
    clearTimeout(pendingTrackFallbackLyricTimer);
    pendingTrackFallbackLyricTimer = 0;
  }
}
function resetLyricsForTrackSwitch() {
  cancelPendingTrackFallbackLyrics();
  setOriginalLyricsState([], false, 'pending', [], 'none');
  lyricsHasNativeKaraoke = false;
  lyricsTimingSource = 'pending';
  lyricsTranslationLines = [];
  lyricsTranslationSource = 'none';
  lyricsLines = [];
  if (typeof invalidateStageLyricPayloadForNewLyrics === 'function') invalidateStageLyricPayloadForNewLyrics('track-switch-pending');
  else if (typeof clearStageLyrics === 'function') clearStageLyrics();
  updateCustomLyricControls();
}
function scheduleTrackSwitchFallbackLyrics(song, token, delay) {
  cancelPendingTrackFallbackLyrics();
  var multiLineDelay = (typeof stageLyricMultiLineWarmupLoad === 'function' && stageLyricMultiLineWarmupLoad()) ? 1850 : 180;
  pendingTrackFallbackLyricTimer = setTimeout(function () {
    pendingTrackFallbackLyricTimer = 0;
    if (token != null && token !== trackSwitchToken) return;
    if (hasUsableLyricLines(originalLyricsState && originalLyricsState.lines)) return;
    setOriginalLyricsState(withLyricFallbackForSong(song || currentLyricSong(), []), false, 'fallback', [], 'none');
    applyPreferredLyricsForCurrent(true);
  }, Math.max(multiLineDelay, Number(delay) || 720));
}
// ==== B2：可配置获取顺序（数据驱动短路）====
// 顺序来自 07-fetch-order.js（stellaflix-lyric-fetch-order-v1）；未挂该模块时
// 回退到既有隐式链（fetchLyricLegacyChain），保证旧加载面/单测行为不变。
// 每级只复用既有取词函数，本段不重写任何平台请求逻辑。
var LYRIC_LOCAL_TIER_KINDS = { embedded: 1, 'sidecar-word': 1, 'sidecar-lrc': 1 };
var LYRIC_ONLINE_TIER_KINDS = { 'online-word': 1, 'online-lrc': 1 };

function lyricStoredTextHasWordTiming(text) {
  if (typeof lyricTextHasWordTiming === 'function') {
    try { return !!lyricTextHasWordTiming(text); } catch (_e) { /* fallthrough */ }
  }
  return /<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})>/.test(String(text || ''));
}

// 本地级（内嵌/旁挂）响应：从既有歌曲字段取词，不发起网络。
function lyricLocalTierResponse(tierId, song) {
  if (!song || typeof song !== 'object') return null;
  var source = String(song.lyricSource || '');
  if (tierId === 'inline') {
    if (source === 'custom' || source === 'sidecar') return null;
  } else if (source !== 'sidecar') {
    return null;
  }
  var text = String(song.lyric || song.localLyricText || '').trim();
  if (!text) return null;
  if (tierId === 'sidecar-word' && !lyricStoredTextHasWordTiming(text)) return null;
  return { lyric: text };
}

// 在线级响应：从一个已取回的 lx 载荷里挑对应形态，避免重复请求。
function lyricOnlineTierResponse(tierId, payload) {
  if (!payload || typeof payload !== 'object') return null;
  if (tierId === 'online-word') {
    if (!String(payload.yrc || '').trim() && !String(payload.lxlyric || '').trim()) return null;
    var wordResponse = { yrc: payload.yrc || '', lxlyric: payload.lxlyric || '' };
    if (payload.tlyric) wordResponse.tlyric = payload.tlyric;
    if (payload.ytlrc) wordResponse.ytlrc = payload.ytlrc;
    return wordResponse;
  }
  if (!String(payload.lyric || '').trim()) return null;
  var lrcResponse = { lyric: payload.lyric };
  if (payload.tlyric) lrcResponse.tlyric = payload.tlyric;
  return lrcResponse;
}

function lyricFetchPlanForSong(song) {
  if (typeof resolveLyricFetchPlan !== 'function') return null;
  try {
    var order = typeof readLyricFetchOrder === 'function' ? readLyricFetchOrder() : null;
    return resolveLyricFetchPlan(order, { song: song });
  } catch (_e) {
    return null;
  }
}

// 某一层级能否由这份缓存内容胜任（用于把「最高可用层级」按内容过滤）。
function lyricCacheTierSatisfies(tierId, payload) {
  var p = payload || {};
  if (tierId === 'online-word') return !!(String(p.yrc || p.lxlyric || '').trim());
  if (tierId === 'online-lrc') return !!(String(p.lyric || '').trim());
  if (tierId === 'search') return !!(String(p.lyric || p.yrc || p.lxlyric || '').trim());
  // 本地级不走联网缓存（persist:false），带 tier 的本地缓存属脏值，保守放行给内嵌/旁挂判定。
  return tierId === 'inline' || tierId === 'sidecar-word' || tierId === 'sidecar-lrc';
}

// 缓存命中判定：写入时记录了产出层级 tier；只有该层级是「当前顺序中能被此内容胜任的最高层级」时才命中。
// - 未挂 07-fetch-order.js（plan 为 null）→ 沿用既有无条件命中，保证旧加载面/单测行为不变；
// - 默认顺序下「缓存层级仍在顺序内且其上无更高可用级」等价于同一判定，无需额外分支；
// - 顺序为默认且缓存层级仍可被更高内容级胜过时（如缓存只有 LRC、默认顺序逐字优先但缓存无逐字），
//   过滤后缓存层级即最高可用级，仍命中，避免无网络时丢失既有缓存收益。
function lyricCacheMatchesPlan(cachedResponse, plan) {
  if (!plan) return true;
  if (!plan.tiers || !plan.tiers.length) return false;
  var cachedTier = cachedResponse && cachedResponse.tier != null ? String(cachedResponse.tier) : '';
  if (!cachedTier) return false;
  var tierIds = plan.tiers.map(function (tier) { return tier.id; });
  if (tierIds.indexOf(cachedTier) < 0) return false;
  var usable = tierIds.filter(function (id) { return lyricCacheTierSatisfies(id, cachedResponse); });
  return usable.length > 0 && usable[0] === cachedTier;
}

// 既有隐式链（保留为回退）：缓存 → 直接 lx 取词/搜索 → 空白再搜索。
async function fetchLyricLegacyChain(song, songOrId, token, attempt) {
  var lxSourceName = lxLyricSourceForSong(song || songOrId);
  if (!lxSourceName) {
    // 无 lx 源映射（汽水/Spotify/自定义源/未识别）→ 用歌名+歌手在已启用 LX 源聚合搜索补齐歌词
    var searched = await fetchLxLyricViaSearch(song || songOrId);
    if (searched) {
      var sState = applyFetchedLyricResponse(song, token, searched);
      if (sState && sState.usableLyric) return;
    }
    if (token !== trackSwitchToken) return;
    cancelPendingTrackFallbackLyrics();
    setOriginalLyricsState(withLyricFallbackForSong(song || currentLyricSong(), []), false, 'fallback', [], 'none');
    applyPreferredLyricsForCurrent(true);
    return;
  }
  var r = await fetchLxLyricPayload(song || songOrId);
  if (!r) {
    // 取词失败（含无映射）→ 搜索补齐
    var s1 = await fetchLxLyricViaSearch(song || songOrId);
    if (s1) {
      var st1 = applyFetchedLyricResponse(song, token, s1);
      if (st1 && st1.usableLyric) return;
    }
    return;
  }
  var state = applyFetchedLyricResponse(song, token, r);
  if (!state) return;
  if (state.usableLyric) return;
  // 取到但空白 → 搜索补齐（填补没有的空白）
  var s2 = await fetchLxLyricViaSearch(song || songOrId);
  if (s2) {
    var st2 = applyFetchedLyricResponse(song, token, s2);
    if (st2 && st2.usableLyric) return;
  }
  if (shouldRetryStartupLyricFetch(song, token, attempt)) scheduleStartupLyricFetchRetry(song, token, attempt);
}

async function fetchLyric(songOrId, token, attempt) {
  attempt = Math.max(0, Number(attempt) || 0);
  var song;
  try {
    song = (songOrId && typeof songOrId === 'object') ? songOrId : null;
    var plan = lyricFetchPlanForSong(song);
    var cachedResponse = song ? await readPersistentLyricCache(song) : null;
    if (cachedResponse && lyricCacheMatchesPlan(cachedResponse, plan)) {
      var cachedState = applyFetchedLyricResponse(song, token, cachedResponse, { persist: false });
      if (cachedState && cachedState.usableLyric) {
        refreshPersistentLyricCache(song);
        return;
      }
    }
    if (!plan) {
      // 未挂 07-fetch-order.js：保持既有隐式链，行为完全不变。
      return await fetchLyricLegacyChain(song, songOrId, token, attempt);
    }
    var onlinePayload = null;
    var onlinePayloadResolved = false;
    var searchResponse = null;
    var searchResolved = false;
    for (var i = 0; i < plan.tiers.length; i++) {
      // 异步失效守卫：切歌后立刻停链，避免旧曲结果污染新曲（沿用 trackSwitchToken 代次）。
      if (token !== trackSwitchToken) return;
      var tier = plan.tiers[i];
      var response = null;
      if (LYRIC_LOCAL_TIER_KINDS[tier.kind]) {
        response = lyricLocalTierResponse(tier.id, song);
      } else if (LYRIC_ONLINE_TIER_KINDS[tier.kind]) {
        if (!onlinePayloadResolved) {
          onlinePayload = await fetchLxLyricPayload(song || songOrId);
          onlinePayloadResolved = true;
          if (token !== trackSwitchToken) return;
        }
        response = lyricOnlineTierResponse(tier.id, onlinePayload);
      } else if (tier.kind === 'search') {
        if (!searchResolved) {
          searchResponse = await fetchLxLyricViaSearch(song || songOrId);
          searchResolved = true;
          if (token !== trackSwitchToken) return;
        }
        response = searchResponse;
      }
      if (!response) continue;
      var applyOptions = { tier: tier.id };
      if (LYRIC_LOCAL_TIER_KINDS[tier.kind]) applyOptions.persist = false;
      var state = applyFetchedLyricResponse(song, token, response, applyOptions);
      if (!state) continue;
      if (state.usableLyric) return;
      // 取到但不可用 → 按配置顺序继续下一级（短路只对「可用」生效）。
    }
    if (token !== trackSwitchToken) return;
    var hasOnlineTier = plan.tiers.some(function (tier) {
      return LYRIC_ONLINE_TIER_KINDS[tier.kind];
    });
    if (hasOnlineTier) {
      if (shouldRetryStartupLyricFetch(song, token, attempt)) scheduleStartupLyricFetchRetry(song, token, attempt);
      return;
    }
    // 无在线级（仅本地/搜索，或全部不可用）：与既有「无 lx 映射」分支一致，立即落兜底标题。
    cancelPendingTrackFallbackLyrics();
    setOriginalLyricsState(withLyricFallbackForSong(song || currentLyricSong(), []), false, 'fallback', [], 'none');
    applyPreferredLyricsForCurrent(true);
  } catch (e) {
    if (token !== trackSwitchToken) return;
    cancelPendingTrackFallbackLyrics();
    var fallbackLines = withLyricFallbackForSong(song || currentLyricSong(), []);
    setOriginalLyricsState(fallbackLines, false, 'fallback', [], 'none');
    applyPreferredLyricsForCurrent(true);
    if (shouldRetryStartupLyricFetch(song, token, attempt)) scheduleStartupLyricFetchRetry(song, token, attempt);
  }
}
// ==== 显式挂到 window：fetchLyric 是 async function，按 ES2017 块级绑定规则不会从 index-loader
// 的 try { ... } catch 块自动泄漏到全局。agent-adapter.js 作为独立 <script> 在该块外执行，
// 无法通过词法作用域访问；不挂则 AI 助手切歌时歌词抓取会静默失效。
if (typeof window !== 'undefined' && !window.fetchLyric) {
  try { window.fetchLyric = fetchLyric; } catch (e) { /* best-effort */ }
}
function currentLyricFallbackText() {
  return lyricFallbackTextForSong(currentLyricSong() || {});
}
function isNoLyricText(text) {
  var compact = String(text || '').replace(/\s+/g, '').replace(/[，,。.!！?？、~～]/g, '');
  return !compact ||
    compact === '纯音乐请欣赏' ||
    compact === '暂无歌词' ||
    compact === '暂无歌词敬请期待' ||
    compact === '此歌曲为没有填词的纯音乐请您欣赏';
}
function withLyricFallback(lines) {
  return withLyricFallbackForSong(currentLyricSong(), lines);
}
function lyricsAreFallbackTitleOnly(lines) {
  lines = Array.isArray(lines) ? lines.filter(function (line) { return line && String(line.text || '').trim(); }) : [];
  return lines.length === 1 && !!lines[0].fallback;
}
function lyricTagTimeToSeconds(min, sec, frac) {
  var t = (parseInt(min, 10) || 0) * 60 + (parseInt(sec, 10) || 0);
  if (frac) t += (parseInt(frac, 10) || 0) / Math.pow(10, Math.min(3, frac.length));
  return t;
}
function finalizeLyricLineDurations(lines) {
  lines.sort(function (a, b) { return a.t - b.t; });
  for (var i = 0; i < lines.length; i++) {
    var next = lines[i + 1];
    var inferred = next && next.t > lines[i].t ? next.t - lines[i].t : 4.8;
    if (!isFinite(lines[i].duration) || lines[i].duration <= 0) lines[i].duration = inferred;
    lines[i].duration = Math.max(0.45, Math.min(12, lines[i].duration));
    lines[i].charCount = Math.max(1, lines[i].charCount || String(lines[i].text || '').length);
  }
  return lines;
}
function parseLyricText(text) {
  var lines = [], reg = /\[(\d{1,2}):(\d{1,2})(?:\.(\d{1,3}))?\]/g;
  text.split(/\r?\n/).forEach(function (line) {
    var tags = [], times = [], m;
    reg.lastIndex = 0;
    while ((m = reg.exec(line))) {
      var t = lyricTagTimeToSeconds(m[1], m[2], m[3]);
      times.push(t);
      tags.push({ t: t, index: m.index, end: reg.lastIndex });
    }
    if (!times.length) return;
    var hasInterleavedText = false;
    for (var i = 0; i < tags.length - 1; i++) {
      if (line.slice(tags[i].end, tags[i + 1].index).trim()) {
        hasInterleavedText = true;
        break;
      }
    }
    if (hasInterleavedText) {
      for (var si = 0; si < tags.length; si++) {
        var segment = line.slice(tags[si].end, si + 1 < tags.length ? tags[si + 1].index : line.length).trim();
        if (segment) lines.push({ t: tags[si].t, text: segment, source: 'lrc' });
      }
      return;
    }
    var txt = line.replace(reg, '').trim();
    if (!txt) return;
    times.forEach(function (t) { lines.push({ t: t, text: txt, source: 'lrc' }); });
  });
  return finalizeLyricLineDurations(lines);
}
function normalizeLyricTranslationText(text) {
  text = normalizeStageLyricText(text);
  if (!text || isNoLyricText(text)) return '';
  return text;
}
function usableLyricTranslationLines(lines) {
  return (Array.isArray(lines) ? lines : []).filter(function (line) {
    return line && normalizeLyricTranslationText(line.text);
  });
}
function isLyricCreditLineText(text) {
  var raw = normalizeStageLyricText(text);
  if (!raw || raw.length > 96) return false;
  if (/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(raw)) return false;
  var cleaned = raw
    .replace(/^[\s"'([{]+|[\s"'\])}]+$/g, '')
    .replace(/[.:：;；]+$/g, '')
    .trim();
  if (!cleaned) return false;
  var hasCreditPunctuation = /[:：]\s*$/.test(raw);
  var split = cleaned.split(/\s*(?:\/|,|&|\+|;|\band\b|\bfeat\.?\b|\bft\.?\b|\bwith\b)\s*/i);
  var tokens = [];
  split.forEach(function (part) {
    String(part || '').split(/\s+/).forEach(function (token) {
      token = token.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9.'-]+$/g, '');
      if (token) tokens.push(token);
    });
  });
  if (!tokens.length || tokens.length > 10) return false;
  var lyricWords = /\b(?:i|me|my|mine|you|your|yours|we|us|our|ours|he|him|his|she|her|they|them|it|love|die|want|need|know|gotta|gonna|wanna|would|could|should|can|cant|can't|dont|don't|ain't|is|are|am|be|been|being|was|were|do|does|did|go|come|make|take|throw|lock|away|world|force|key|place|baby|girl|boy|night|heart|life)\b/i;
  if (!hasCreditPunctuation && tokens.length > 1 && lyricWords.test(cleaned)) return false;
  var nameLike = 0;
  tokens.forEach(function (token) {
    if (/^(?:the|and|feat|ft|with)$/i.test(token)) {
      nameLike++;
    } else if (/^[A-Z0-9][A-Z0-9.'-]*$/.test(token) || /^[A-Z][A-Za-z0-9.'-]*$/.test(token)) {
      nameLike++;
    }
  });
  if (hasCreditPunctuation) return nameLike >= Math.max(1, tokens.length - 1);
  if (tokens.length <= 2 && /^[A-Z0-9 .,'-]+[.:]?$/.test(raw)) return true;
  return tokens.length >= 2 && nameLike >= tokens.length - 1 && /(?:\/|,|&|\+|\band\b|\bfeat\.?\b|\bft\.?\b|\bwith\b)/i.test(cleaned);
}
function markLyricLineSource(lines, source) {
  return usableLyricTranslationLines(lines || []).map(function (line) {
    var copy = Object.assign({}, line);
    if (Array.isArray(line.words)) copy.words = line.words.map(function (w) { return Object.assign({}, w); });
    copy.source = source || copy.source || 'translation';
    return copy;
  });
}
function mergeLyricTranslationLineSources() {
  var out = [];
  function hasSameLine(candidate) {
    var candidateText = normalizeLyricTranslationText(candidate && candidate.text);
    var candidateTime = Number(candidate && candidate.t) || 0;
    for (var i = 0; i < out.length; i++) {
      var item = out[i];
      if (Math.abs((Number(item.t) || 0) - candidateTime) <= 0.12 &&
        normalizeLyricTranslationText(item.text) === candidateText) return true;
    }
    return false;
  }
  for (var s = 0; s < arguments.length; s++) {
    var lines = usableLyricTranslationLines(arguments[s] || []);
    for (var i = 0; i < lines.length; i++) {
      if (!hasSameLine(lines[i])) out.push(lines[i]);
    }
  }
  return finalizeLyricLineDurations(out);
}
function buildLyricTranslationPayload(response) {
  response = response || {};
  var lrcTranslations = markLyricLineSource(parseLyricText(lyricTranslationTextFromAliases(response)), 'tlyric');
  var yrcTranslations = markLyricLineSource(parseYrcText(response.ytlrc || ''), 'ytlrc');
  var lines = mergeLyricTranslationLineSources(lrcTranslations, yrcTranslations);
  var sources = [];
  if (lrcTranslations.length) sources.push('tlyric');
  if (yrcTranslations.length) sources.push('ytlrc');
  return { lines: lines, source: sources.length ? sources.join('+') : 'none' };
}
function attachLyricTranslations(primaryLines, translationLines) {
  var primary = cloneLyricLines(primaryLines || []);
  var translations = usableLyricTranslationLines(translationLines || []);
  if (!primary.length || !translations.length) return primary;
  var assignments = {};
  var usedTranslations = {};
  function translationToleranceForLine(line) {
    var lineDuration = Math.max(0.9, Math.min(5.5, Number(line && line.duration) || 3.2));
    return Math.max(0.55, Math.min(2.4, lineDuration * 0.62 + 0.18));
  }
  function canUseTranslation(line, tr) {
    var translated = normalizeLyricTranslationText(tr && tr.text);
    return !!(line && tr && translated &&
      !isLyricCreditLineText(line.text) &&
      !isLyricCreditLineText(translated) &&
      translated !== normalizeStageLyricText(line.text));
  }
  function assignTranslation(lineIndex, trIndex, delta, phase) {
    var line = primary[lineIndex];
    var tr = translations[trIndex];
    if (!canUseTranslation(line, tr) || usedTranslations[trIndex]) return false;
    assignments[lineIndex] = { line: tr, delta: delta, index: trIndex, phase: phase || 'time' };
    usedTranslations[trIndex] = true;
    return true;
  }
  primary.forEach(function (line, lineIndex) {
    if (!line || line.fallback) return;
    var bestIndex = -1;
    var bestDelta = Infinity;
    for (var trIndex = 0; trIndex < translations.length; trIndex++) {
      if (usedTranslations[trIndex]) continue;
      var tr = translations[trIndex];
      if (!canUseTranslation(line, tr)) continue;
      var delta = Math.abs((Number(tr.t) || 0) - (Number(line.t) || 0));
      if (delta > translationToleranceForLine(line)) continue;
      if (delta < bestDelta) {
        bestIndex = trIndex;
        bestDelta = delta;
      }
    }
    if (bestIndex >= 0) assignTranslation(lineIndex, bestIndex, bestDelta, 'time');
  });
  if (translations.length >= Math.max(2, primary.length * 0.58)) {
    var orderedPrimaryIndexes = [];
    primary.forEach(function (line, lineIndex) {
      if (line && !line.fallback && !isLyricCreditLineText(line.text)) orderedPrimaryIndexes.push(lineIndex);
    });
    var primaryDen = Math.max(1, orderedPrimaryIndexes.length - 1);
    var translationDen = Math.max(1, translations.length - 1);
    orderedPrimaryIndexes.forEach(function (lineIndex, orderPos) {
      var line = primary[lineIndex];
      if (!line || line.fallback || assignments[lineIndex]) return;
      var expected = Math.round((orderPos / primaryDen) * translationDen);
      var bestIndex = -1;
      var bestScore = Infinity;
      var bestDelta = Infinity;
      for (var trIndex = 0; trIndex < translations.length; trIndex++) {
        if (usedTranslations[trIndex]) continue;
        var tr = translations[trIndex];
        if (!canUseTranslation(line, tr)) continue;
        var orderGap = Math.abs(trIndex - expected);
        if (orderGap > 5 && translations.length <= primary.length * 1.25) continue;
        var delta = Math.abs((Number(tr.t) || 0) - (Number(line.t) || 0));
        var fallbackTolerance = Math.max(translationToleranceForLine(line) * 1.35, 2.8);
        if (delta > fallbackTolerance && orderGap > 2) continue;
        var score = orderGap * 0.72 + Math.min(delta, 8) * 0.22;
        if (score < bestScore) {
          bestIndex = trIndex;
          bestScore = score;
          bestDelta = delta;
        }
      }
      if (bestIndex >= 0) assignTranslation(lineIndex, bestIndex, bestDelta, 'order');
    });
  }
  Object.keys(assignments).forEach(function (key) {
    var lineIndex = Number(key);
    var line = primary[lineIndex];
    var best = assignments[key] && assignments[key].line;
    if (line && best) {
      var translated = normalizeLyricTranslationText(best.text);
      if (translated && translated !== normalizeStageLyricText(line.text)) {
        line.translation = translated;
        line.translationTime = best.t;
        line.translationSource = best.source || 'tlyric';
        line.translationMatch = assignments[key].phase || 'time';
      }
    }
  });
  return primary;
}
// 上游 index.html:35946 parseLxWordLyricText 移植：LX 逐字歌词
// `[MM:SS.mm]<词起始ms,词时长ms>文本` 行式协议。与上游的差异：lx 会在词间重复插入
// `[MM:SS.mm]` 行内时间戳，它属于时间标记而非歌词文本，必须剥掉后再拼接，
// 否则 fullText 会被污染（'He[00:02.60]llo' 而非 'Hello'）。
function parseLxWordLyricText(text) {
  var lines = [];
  String(text || '').split(/\r?\n/).forEach(function (row) {
    var head = row.match(/^\[(\d{1,2}):(\d{1,2})(?:\.(\d{1,3}))?\](.*)$/);
    if (!head) return;
    var lineTime = lyricTagTimeToSeconds(head[1], head[2], head[3]);
    var body = head[4] || '';
    var words = [], fullText = '', reg = /<(\d+),(\d+)>([^<]*)/g, match;
    while ((match = reg.exec(body))) {
      var wordText = String(match[3] || '').replace(/\[[^\]]*\]/g, '');
      if (!wordText) continue;
      var c0 = fullText.length;
      fullText += wordText;
      words.push({
        text: wordText,
        t: lineTime + (parseInt(match[1], 10) || 0) / 1000,
        d: Math.max(0.04, (parseInt(match[2], 10) || 0) / 1000),
        c0: c0,
        c1: fullText.length,
        source: 'lx-karaoke'
      });
    }
    if (!words.length) return;
    fullText = fullText.trim();
    if (!fullText) return;
    var lastWord = words[words.length - 1];
    lines.push({
      t: lineTime,
      text: fullText,
      words: words,
      duration: Math.max(0.45, lastWord.t + lastWord.d - lineTime),
      charCount: Math.max(1, fullText.length),
      source: 'lx-karaoke'
    });
  });
  return finalizeLyricLineDurations(lines);
}
function parseYrcText(text) {
  var lines = [];
  String(text || '').split(/\r?\n/).forEach(function (line) {
    var m = line.match(/^\[(\d+),(\d+)\](.*)$/);
    if (!m) return;
    var lineStartMs = parseInt(m[1], 10) || 0;
    var lineDurMs = parseInt(m[2], 10) || 0;
    var body = m[3] || '';
    var words = [], fullText = '';
    var reg = /\((\d+),(\d+),\d+\)([^()]*)/g, wm;
    while ((wm = reg.exec(body))) {
      var txt = (wm[3] || '').replace(/\s+/g, ' ');
      if (!txt) continue;
      var rawStart = parseInt(wm[1], 10) || 0;
      var rawDur = parseInt(wm[2], 10) || 0;
      var absStartMs = rawStart >= lineStartMs - 500 ? rawStart : lineStartMs + rawStart;
      var c0 = fullText.length;
      fullText += txt;
      words.push({ text: txt, t: absStartMs / 1000, d: Math.max(0.06, rawDur / 1000), c0: c0, c1: fullText.length });
    }
    if (!fullText) fullText = body.replace(/\(\d+,\d+,\d+\)/g, '').replace(/\s+/g, ' ');
    var leading = (fullText.match(/^\s+/) || [''])[0].length;
    fullText = fullText.replace(/\s+/g, ' ').trim();
    if (!fullText) return;
    if (words.length) {
      words.forEach(function (w) {
        w.c0 = Math.max(0, Math.min(fullText.length, w.c0 - leading));
        w.c1 = Math.max(w.c0, Math.min(fullText.length, w.c1 - leading));
      });
      words = words.filter(function (w) { return w.c1 > w.c0; });
    }
    lines.push({ t: lineStartMs / 1000, duration: lineDurMs / 1000, text: fullText, words: words, charCount: Math.max(1, fullText.length), source: words.length ? 'yrc-word' : 'yrc-line' });
  });
  return finalizeLyricLineDurations(lines);
}
function renderLyrics(options) {
  options = options || {};
  var renderSignature = typeof stageLyricRenderSignatureForCurrentState === 'function' ? stageLyricRenderSignatureForCurrentState() : '';
  if (options.preserveSame && typeof stageLyricCanPreserveSameRender === 'function' && stageLyricCanPreserveSameRender(renderSignature)) {
    if (typeof markStageLyricsPlaybackResume === 'function') markStageLyricsPlaybackResume(options.reason || 'preserve-same-lyrics');
    return;
  }
  var fallbackTitleOnly = lyricsAreFallbackTitleOnly(lyricsLines);
  var warmupReason = fallbackTitleOnly ? 'renderLyrics-title' : 'renderLyrics';
  var restoreWarmup = typeof stageLyricRestoreWarmupSeconds === 'function' && stageLyricRestoreWarmupSeconds() != null;
  var prewarmReason = restoreWarmup ? 'startup-restore-lyrics' : warmupReason;
  if (typeof invalidateStageLyricPayloadForNewLyrics === 'function') invalidateStageLyricPayloadForNewLyrics('renderLyrics');
  else clearStageLyrics();
  if (typeof stageLyrics !== 'undefined' && stageLyrics && renderSignature) stageLyrics.renderSignature = renderSignature;
  if (typeof requestStageLyricWarmup === 'function') requestStageLyricWarmup(prewarmReason, fallbackTitleOnly ? 120 : 900);
  if (restoreWarmup && typeof scheduleStageLyricRestorePrewarm === 'function') {
    scheduleStageLyricRestorePrewarm(prewarmReason, fallbackTitleOnly ? 40 : 16);
  } else if (typeof scheduleStageLyricPrewarm === 'function') {
    scheduleStageLyricPrewarm(warmupReason, fallbackTitleOnly ? 56 : 32);
  }
  if (!fallbackTitleOnly && typeof scheduleStageLyricSingleLineBootstrapPrewarm === 'function') {
    scheduleStageLyricSingleLineBootstrapPrewarm(prewarmReason, restoreWarmup ? 24 : 44);
  }
  if (!fallbackTitleOnly && typeof scheduleStageLyricFullTrackWarmup === 'function') {
    scheduleStageLyricFullTrackWarmup(restoreWarmup ? 'track-ready-fast' : 'lyrics-ready-preload', restoreWarmup ? 120 : 24);
  }
  // v8: 歌词渲染由 stageLyrics 在每帧 tickLyricsParticles 里推动
}
function toggleLyricsPanel(force) {
  if (force === false) fx.particleLyrics = false;
  else if (force === true) fx.particleLyrics = true;
  else fx.particleLyrics = !fx.particleLyrics;
  if (fx.particleLyrics) {
    createLyricsParticles();
    if (typeof requestStageLyricWarmup === 'function') requestStageLyricWarmup('toggleLyricsPanel', 150);
    if (typeof scheduleStageLyricPrewarm === 'function') scheduleStageLyricPrewarm('toggleLyricsPanel', 48);
    if (typeof scheduleStageLyricFullTrackWarmup === 'function') scheduleStageLyricFullTrackWarmup('track-ready', 220);
    showToast('歌词已开启');
  } else {
    clearStageLyrics();
    showToast('歌词已关闭');
  }
  lyricsVisible = fx.particleLyrics;
}
function updateLyricsHighlight() { /* v8: 由 tickLyricsParticles 接管 */ }

// ============================================================
//  播放列表面板
