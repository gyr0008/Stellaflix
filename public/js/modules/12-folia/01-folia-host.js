/*!
 * 12-folia/01-folia-host.js — Folia 本地播放器宿主桥接（SPEC §5–§7）。
 * 1:1 移植自参照库 2.5.1 public/folia-host.js L1-882，分四段落地：
 *   Task4 = L1-370（通道/投影/分页/封面 lease/挂载与按钮）
 *   Task5 = L586-769（handle() 30 个 case + onMessage 闸，含其闭合括号 L769）+ L803 + L807（isFoliaInterfaceActive 覆盖与 message 监听器注册；段表中这两行按物理连续归入尾段）
 *   Task6 = L371-585 + L770-881（chrome 自动隐藏、injectBarStyle、attachFrameActivity、tick/audioTick、setInterface、stopTimers、observeMutation、冻结产品导出 L804-806、storage 镜像、play/pause 监听、nav 折叠、语言刷新、全屏联动、MODE_KEY 恢复、beforeunload；参照库 L882 `})(window);` 即本文件尾部追加的 `})();`）
 * 三处受控偏离：global.→window.、品牌字面量改名、librarySongs 走 getFoliaLocalLibrarySongs()（本仓无该全局声明）。
 */
/* The isolated Folia local-player component shares Stellaflix's library and audio output. */
(function () {
  'use strict';
  var CHANNEL = 'stellaflix-folia', VERSION = 1;
  var MODE_KEY = 'stellaflix-player-interface-v1';
  var active = false, frame = null, ready = false, loadFailed = false;
  var tickTimer = 0, audioTimer = 0, loadTimer = 0;
  var libraryRevision = 1, queueRevision = 1, lyricsRevision = 1, favoritesRevision = 1;
  var sentLibraryRevision = 0, sentQueueRevision = 0, lastLibraryAt = 0, lastLyricsAt = 0;
  var lastLyricsSignature = '', lastLibrarySource = null, lastLibraryLength = -1;
  var lastQueueSource = null, lastQueueLength = -1;
  var pausedVideos = new Set(), oldInert = new Map(), inFlight = new Set();
  var audioFrequency = null;
  var coverTransfers = new Map(), coverTransferBytes = 0;
  var playlistMembership = new Map();
  var trackPageIndexes = new WeakMap();
  var currentTrackCache = null;
  var pendingTrackChanges = new Map(), trackChangeTimer = 0;
  // Native metadata and cover hydration mutate these projection inputs in place.
  var CURRENT_TRACK_FIELDS = [
    'type', 'localKey', 'id', 'localFilePathAbsolute', 'localPath', 'localFile',
    'name', 'title', 'artist', 'albumArtist', 'album', 'duration', 'durationMs', 'dt',
    'cover', 'customCoverKey', 'customCover', 'localCoverThumbDataUrl', 'localCoverDataUrl',
    'localCoverObjectUrl', 'localCoverFile', '_stellaflixCoverCacheVersion', 'format', 'localFormat'
  ];
  var TRACK_QUERY_CACHE_LIMIT = 8;
  var TRACK_CHANGE_DELAY_MS = 180, TRACK_CHANGE_DRAIN_DELAY_MS = 32, TRACK_CHANGE_BATCH_LIMIT = 180;

  function number(value, fallback) { var result = Number(value); return Number.isFinite(result) ? result : fallback; }
  function uiText(value) { return typeof window.uiText === 'function' ? window.uiText(value) : value; }
  function clamp(value, low, high) { return Math.max(low, Math.min(high, value)); }
  function fail(code, message) { var error = new Error(message); error.code = code; throw error; }
  function call(name) {
    var fn = window[name];
    if (typeof fn !== 'function') fail('HOST_NOT_READY', '播放器尚未准备好');
    return fn.apply(window, Array.prototype.slice.call(arguments, 1));
  }
  function trackId(song) { return song ? String(call('specialLikedSongKey', song)) : ''; }
  function currentSong() { return (window.playQueue || [])[window.currentIdx] || window.currentLocalSong || null; }
  function librarySongs() {
    // 受控偏离 3（SPEC §8 隐患段）：参照库此处裸读一个本仓未声明的曲库全局，一律走适配层快照。
    var library = typeof window.getFoliaLocalLibrarySongs === 'function' ? window.getFoliaLocalLibrarySongs() : [];
    return Array.isArray(library) && library.length
      ? library : (Array.isArray(window.playQueue) ? window.playQueue : []);
  }
  function coverTransferUrl(source, key) {
    if (source.indexOf('data:image/') !== 0 || typeof window.Blob !== 'function' || !window.URL.createObjectURL) return source;
    var cached = coverTransfers.get(key);
    if (cached && cached.source === source) { cached.usedAt = Date.now(); return cached.url; }
    if (cached) {
      window.URL.revokeObjectURL(cached.url); coverTransferBytes -= cached.bytes; coverTransfers.delete(key);
    }
    var comma = source.indexOf(',');
    if (comma < 0 || source.slice(0, comma).indexOf(';base64') < 0) return source;
    try {
      var raw = window.atob(source.slice(comma + 1));
      var bytes = new Uint8Array(raw.length);
      for (var i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
      var url = window.URL.createObjectURL(new window.Blob([bytes], { type: source.slice(5, source.indexOf(';')) }));
      coverTransfers.set(key, { source: source, url: url, bytes: bytes.byteLength, usedAt: Date.now() });
      coverTransferBytes += bytes.byteLength;
      var keep = 'current:' + trackId(currentSong());
      coverTransfers.forEach(function (entry, entryKey) {
        if ((coverTransfers.size > 96 || coverTransferBytes > 16 * 1024 * 1024) && entryKey !== key && entryKey !== keep) {
          window.URL.revokeObjectURL(entry.url); coverTransferBytes -= entry.bytes; coverTransfers.delete(entryKey);
        }
      });
      return url;
    } catch (_error) { return source; }
  }
  function projectTrack(song, current) {
    if (!song) return null;
    var path = String(song.localFilePathAbsolute || song.localPath || '');
    var cover = String(call('songCoverSrc', song, current ? 400 : 96) || '');
    // A current cover travels with 5 state messages per second. Catalog covers are sent
    // only with their requested page; keep their original thumbnail URL leases intact.
    if (current) cover = coverTransferUrl(cover, 'current:' + trackId(song));
    return {
      id: trackId(song), title: String(song.name || song.title || ''),
      artist: String(song.artist || song.albumArtist || ''), album: String(song.album || ''),
      duration: Math.max(0, number(call('playbackDurationFromSong', song), 0)), cover: cover,
      liked: !!call('isSpecialLikedSong', song), filePath: path,
      format: String(song.format || song.localFormat || (path.match(/\.([^./\\]+)$/) || [])[1] || '').toLowerCase()
    };
  }
  function projectCurrentTrack(song) {
    if (!song) { currentTrackCache = null; return null; }
    var cached = currentTrackCache, covers = window.customCoverMap;
    var unchanged = !!(cached && cached.song === song && cached.favoritesRevision === favoritesRevision
      && cached.mappedCover === (covers && cached.coverKey ? covers[cached.coverKey] : undefined));
    if (unchanged) {
      for (var i = 0; i < CURRENT_TRACK_FIELDS.length; i++) {
        if (cached.fields[i] !== song[CURRENT_TRACK_FIELDS[i]]) { unchanged = false; break; }
      }
    }
    if (!unchanged) {
      var projected = projectTrack(song, true), fields = new Array(CURRENT_TRACK_FIELDS.length);
      for (var field = 0; field < fields.length; field++) fields[field] = song[CURRENT_TRACK_FIELDS[field]];
      var coverKey = typeof window.songCustomCoverKey === 'function' ? window.songCustomCoverKey(song) : '';
      covers = window.customCoverMap;
      currentTrackCache = { song: song, favoritesRevision: favoritesRevision,
        coverKey: coverKey, mappedCover: covers && coverKey ? covers[coverKey] : undefined,
        fields: fields, projected: projected };
    }
    return Object.assign({}, currentTrackCache.projected);
  }
  function syncRevisions() {
    var source = (typeof window.getFoliaLocalLibrarySongs === 'function' ? window.getFoliaLocalLibrarySongs() : []) || [];
    if (lastLibrarySource !== source || lastLibraryLength !== source.length) {
      lastLibrarySource = source; lastLibraryLength = source.length; libraryRevision++;
      playlistMembership.clear();
    }
    var queue = window.playQueue || [];
    if (lastQueueSource !== queue || lastQueueLength !== queue.length) {
      lastQueueSource = queue; lastQueueLength = queue.length; queueRevision++;
    }
  }
  function getState() {
    syncRevisions();
    var media = window.audio;
    var volume = clamp(number(window.targetVolume, media ? media.volume : 1), 0, 1);
    var playbackPlaylistId = typeof window.normalizeLocalPlaylistKind === 'function'
      ? window.normalizeLocalPlaylistKind(window.localLibraryPlaybackSelection) : 'library';
    if (playbackPlaylistId.indexOf('local-playlist:') === 0 && !call('localPlaylistById', playbackPlaylistId)) playbackPlaylistId = 'library';
    var playbackPlaylistName = typeof window.localPlaybackPlaylistSourceName === 'function'
      ? window.localPlaybackPlaylistSourceName(playbackPlaylistId) : (playbackPlaylistId === 'special-liked' ? '特别喜欢' : '全部音乐');
    return {
      currentTrack: projectCurrentTrack(currentSong()), currentIndex: number(window.currentIdx, -1),
      position: number(call('getPlaybackCurrentSeconds'), 0), duration: number(call('getPlaybackDurationSeconds'), 0),
      playing: !!(media && media.src && !media.paused && !media.ended), playbackRate: media ? number(media.playbackRate, 1) : 1, volume: volume,
      muted: volume <= 0.0001 || !!(media && media.muted), playMode: window.playMode || 'loop',
      playbackPlaylistId: playbackPlaylistId, playbackPlaylistName: playbackPlaylistName,
      queueRevision: queueRevision, libraryRevision: libraryRevision, lyricsRevision: lyricsRevision,
      uiLanguage: window.uiLanguage === 'en' ? 'en' : 'zh-CN',
      interface: active ? 'folia' : 'stellaflix'
    };
  }
  function findSong(id) {
    if (typeof id !== 'string' || !id || id.length > 8192) fail('INVALID_TRACK', '歌曲标识无效');
    var lookup = call('getLocalPlaylistSongLookup');
    var song = lookup && lookup.byKey && lookup.byKey[id];
    if (!song) {
      var queue = window.playQueue || [];
      for (var i = 0; i < queue.length; i++) if (trackId(queue[i]) === id) { song = queue[i]; break; }
    }
    if (!song || song.type !== 'local') fail('TRACK_NOT_FOUND', '这首歌曲已不在本地曲库');
    return song;
  }
  function playlistSongs(id) {
    id = String(id || 'library');
    if (id === 'library') return librarySongs();
    if (id !== 'special-liked' && !call('localPlaylistById', id)) fail('PLAYLIST_NOT_FOUND', '歌单不存在');
    syncRevisions();
    var cached = playlistMembership.get(id);
    var revision = id === 'special-liked' ? favoritesRevision : libraryRevision;
    if (cached && cached.revision === revision && cached.queueRevision === queueRevision) return cached.songs;
    var songs = call('localPlaylistSongs', id);
    playlistMembership.set(id, { songs: songs, revision: revision, queueRevision: queueRevision });
    return songs;
  }
  function createTrackPageIndex(songs) {
    return {
      length: songs.length,
      queries: new Map(), queryOrder: [], libraryRevision: libraryRevision, queueRevision: queueRevision
    };
  }
  function rememberTrackQuery(index, query, result) {
    var existing = index.queryOrder.indexOf(query);
    if (existing >= 0) index.queryOrder.splice(existing, 1);
    index.queries.set(query, result);
    index.queryOrder.push(query);
    while (index.queryOrder.length > TRACK_QUERY_CACHE_LIMIT) index.queries.delete(index.queryOrder.shift());
    return result;
  }
  function trackQueryIndex(index, songs, query) {
    var cached = index.queries.get(query);
    if (cached) return rememberTrackQuery(index, query, cached);
    if (!query) {
      var allPositions = null, localCount = 0;
      for (var i = 0; i < index.length; i++) {
        if (songs[i] && songs[i].type === 'local') {
          if (allPositions) allPositions.push(i);
          localCount++;
        } else if (!allPositions) {
          allPositions = [];
          for (var previous = 0; previous < i; previous++) allPositions.push(previous);
        }
      }
      return rememberTrackQuery(index, query, { positions: allPositions, total: localCount });
    }
    var positions = [], total = 0;
    // New searches read live metadata; tags can change in place without replacing the library array.
    for (var candidate = 0; candidate < index.length; candidate++) {
      var song = songs[candidate];
      if (song && song.type === 'local'
        && (String(song.name || song.title || '') + '\n' + String(song.artist || '') + '\n' + String(song.album || '')).toLocaleLowerCase().indexOf(query) >= 0) {
        positions.push(candidate); total++;
      }
    }
    return rememberTrackQuery(index, query, {
      positions: total === index.length ? null : positions, total: total
    });
  }
  function pageTracks(songs, params) {
    syncRevisions();
    var offset = Math.max(0, Math.floor(number(params.offset, 0)));
    var limit = clamp(Math.floor(number(params.limit, 100)), 1, 1000);
    var query = String(params.query || '').trim().toLocaleLowerCase().slice(0, 240);
    var index = trackPageIndexes.get(songs);
    if (!index || index.length !== songs.length
      || index.libraryRevision !== libraryRevision || index.queueRevision !== queueRevision) {
      index = createTrackPageIndex(songs);
      trackPageIndexes.set(songs, index);
    }
    var queryIndex = trackQueryIndex(index, songs, query);
    var items = [], end = Math.min(queryIndex.total, offset + limit);
    for (var item = offset; item < end; item++) {
      var songIndex = queryIndex.positions ? queryIndex.positions[item] : item;
      items.push(projectTrack(songs[songIndex], false));
    }
    return { items: items, total: queryIndex.total, offset: offset, limit: limit };
  }
  function queueTrackChange(song, searchableChanged) {
    if (!song || song.type !== 'local' || !frame || !ready) return;
    syncRevisions();
    var id = trackId(song);
    var lookup = call('getLocalPlaylistSongLookup');
    var canonical = lookup && lookup.byKey && lookup.byKey[id];
    var queueClone = canonical !== song && (window.playQueue || []).indexOf(song) >= 0;
    if (!canonical || (canonical !== song && !queueClone)) return;
    if (searchableChanged) trackPageIndexes = new WeakMap();
    var pending = pendingTrackChanges.get(id);
    pendingTrackChanges.set(id, {
      song: song, queueClone: queueClone, librarySource: (typeof window.getFoliaLocalLibrarySongs === 'function' ? window.getFoliaLocalLibrarySongs() : []),
      libraryRevision: libraryRevision, searchableChanged: !!searchableChanged || !!(pending && pending.searchableChanged)
    });
    if (!trackChangeTimer) trackChangeTimer = window.setTimeout(flushTrackChanges, TRACK_CHANGE_DELAY_MS);
  }
  function flushTrackChanges() {
    trackChangeTimer = 0;
    if (!frame || !ready) { pendingTrackChanges.clear(); return; }
    try {
      syncRevisions();
      var lookup = call('getLocalPlaylistSongLookup'), updates = [];
      var entries = pendingTrackChanges.entries();
      for (var i = 0; i < TRACK_CHANGE_BATCH_LIMIT; i++) {
        var entry = entries.next();
        if (entry.done) break;
        var id = entry.value[0], pending = entry.value[1];
        pendingTrackChanges.delete(id);
        var song = lookup && lookup.byKey && lookup.byKey[id];
        if (!song || pending.librarySource !== (typeof window.getFoliaLocalLibrarySongs === 'function' ? window.getFoliaLocalLibrarySongs() : [])
          || pending.libraryRevision !== libraryRevision
          || (song !== pending.song && !pending.queueClone)) continue;
        updates.push({ track: projectTrack(song, false), searchableChanged: pending.searchableChanged });
      }
      if (updates.length) event('tracksChanged', { updates: updates });
      if (pendingTrackChanges.size) trackChangeTimer = window.setTimeout(flushTrackChanges, TRACK_CHANGE_DRAIN_DELAY_MS);
    } catch (error) {
      pendingTrackChanges.clear();
      console.warn('[FoliaHostTracks]', error);
    }
  }
  function projectPlaylist(playlist) {
    return { id: playlist.id, name: playlist.name, count: (playlist.songRefs || []).length, cover: '', readOnly: false };
  }
  function listPlaylists() {
    return [
      { id: 'library', name: '全部音乐', count: librarySongs().length, cover: '', readOnly: true },
      { id: 'special-liked', name: '特别喜欢', count: call('readSpecialLikedSongRefs').length, cover: '', readOnly: true }
    ].concat(call('readLocalPlaylists').map(projectPlaylist));
  }
  function getLyrics() {
    var source = window.lyricsLines || [], lines = [];
    for (var i = 0; i < source.length; i++) {
      var line = source[i];
      // B15：fallback 行透传（与经典模式一致，显示「歌名 - 歌手」占位词），只跳过无文本行；
      // 否则慢取词/仅 fallback 的曲目在嵌入面会一片空白。
      if (!line || !line.text) continue;
      var start = Math.max(0, number(line.t, 0)), next = source[i + 1];
      var end = next && number(next.t, 0) > start ? number(next.t, 0) : start + Math.max(0.1, number(line.duration, 4.8));
      var words = (Array.isArray(line.words) ? line.words : []).map(function (word) {
        return { time: Math.max(0, number(word.t, start)), duration: Math.max(0, number(word.d, 0.24)),
          text: String(word.text || word.word || String(line.text).slice(number(word.c0, 0), number(word.c1, 0))) };
      });
      lines.push({ time: start, endTime: end, text: String(line.text), translation: String(line.translation || ''), words: words });
    }
    return { trackId: trackId(currentSong()), lines: lines };
  }
  function lyricsSignature() {
    var lines = window.lyricsLines || [], hash = 2166136261;
    function mix(value) {
      var text = String(value == null ? '' : value);
      for (var j = 0; j < text.length; j++) hash = Math.imul(hash ^ text.charCodeAt(j), 16777619);
    }
    mix(trackId(currentSong()));
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i]; if (!line) continue;
      mix(line.t); mix(line.duration); mix(line.text); mix(line.translation); mix(line.fallback); mix((line.words || []).length);
    }
    return lines.length + ':' + (hash >>> 0);
  }
  function post(payload) {
    if (frame && frame.contentWindow) frame.contentWindow.postMessage(Object.assign({ channel: CHANNEL, version: VERSION }, payload), window.location.origin);
  }
  function event(name, data) { post({ type: 'event', event: name, data: data }); }
  function updateStatus(message, failed) {
    var status = document.getElementById('folia-load-status');
    if (status) { status.textContent = uiText(message); status.classList.toggle('failed', !!failed); }
    var mount = document.getElementById('folia-interface');
    if (mount) mount.classList.toggle('folia-ready', ready);
  }
  function ensureFrame() {
    if (frame && loadFailed) { frame.remove(); frame = null; ready = false; loadFailed = false; updateStatus('正在重新加载 Folia…', false); }
    if (frame) return;
    var mount = document.getElementById('folia-interface');
    if (!mount) fail('HOST_NOT_READY', 'Folia 容器未加载');
    frame = document.createElement('iframe');
    frame.id = 'folia-frame'; frame.title = uiText('Folia 本地播放器'); frame.src = '/vendor/folia/index.html?host=stellaflix&surface=local-player-v3';
    frame.setAttribute('allow', 'fullscreen');
    frame.addEventListener('load', function () {
      event('visibility', { active: active });
      // B14：frame 加载即补推一次当前歌词，关闭「宿主 lyrics 事件早于嵌入面订阅」的首帧竞态。
      event('lyrics', getLyrics());
      if (!ready) updateStatus('正在连接播放器…', false);
      if (active) attachFrameActivity();
    });
    mount.appendChild(frame);
    loadTimer = window.setTimeout(function () {
      if (!ready) { loadFailed = true; updateStatus('Folia 界面未能加载。可以切回 Stellaflix 后重试。', true); }
    }, 20000);
  }
  function pauseBackgroundVideo(video) {
    if (!active || !video || video.tagName !== 'VIDEO') return;
    if (!video.paused) { pausedVideos.add(video); video.pause(); }
  }
  function setOriginalVisualsVisible(visible) {
    var shell = document.getElementById('desktop-window-shell');
    if (shell) Array.prototype.forEach.call(shell.children, function (node) {
      if (['desktop-titlebar', 'fullscreen-diy-zone', 'folia-interface'].indexOf(node.id) >= 0) return;
      if (node.tagName === 'INPUT' && node.type === 'file') return;
      if (!visible) { if (!oldInert.has(node)) oldInert.set(node, node.inert); node.inert = true; }
      else if (oldInert.has(node)) node.inert = oldInert.get(node);
    });
    if (visible) oldInert.clear();
    if (!visible) {
      call('suspendMainRenderLoop', 'folia-interface');
      if (window.StellaflixSonicWorkshop) window.StellaflixSonicWorkshop.clear();
      if (typeof window.releaseIdleGuideCanvasResources === 'function') window.releaseIdleGuideCanvasResources();
      document.querySelectorAll('#desktop-window-shell video').forEach(pauseBackgroundVideo);
    } else {
      pausedVideos.forEach(function (video) {
        if (video.isConnected && video.src) { var pending = video.play(); if (pending && pending.catch) pending.catch(function () {}); }
      });
      pausedVideos.clear();
      call('resumeMainRenderLoop', 'folia-interface-return');
      if (typeof window.scheduleMainRendererViewportRefresh === 'function') window.scheduleMainRendererViewportRefresh('folia-interface-return');
    }
    if (window.wallpaperBoardEffect && typeof window.wallpaperBoardEffect.setPaused === 'function') window.wallpaperBoardEffect.setPaused(!visible);
  }
  function updateButtons() {
    document.querySelectorAll('[data-folia-switch]').forEach(function (button) {
      button.textContent = active ? 'Stellaflix' : 'Folia';
      button.title = button.textContent;
      button.setAttribute('aria-label', button.title); button.setAttribute('aria-pressed', String(active));
      button.classList.toggle('on', true);
    });
    document.querySelectorAll('[data-folia-import]').forEach(function (button) {
      button.textContent = uiText('导入文件'); button.title = uiText('导入音乐文件');
    });
  }
  // ---- Immersive chrome: top host titlebar + bottom Folia player bar auto-hide on idle ----
  // Both float over the visualization and slide away after a short idle; the pointer reaching the
  // top edge or the bottom band (or touching a control) brings the relevant one back. Dragging or
  // hovering a control holds it open. Torn down when Folia is left. Same-origin iframe is driven
  // via a body class + an injected stylesheet, so React re-renders never fight it.
  var CHROME_HIDE_DELAY = 2500, BAR_HIDE_DELAY = 2500, TOP_BAND = 96, BOTTOM_BAND = 170;
  var chromeHideTimer = 0, barHideTimer = 0, topHideTimer = 0;
  var chromeHoverLock = false, barLock = false, barDragging = false, barFocused = false, barZone = false, topLock = false, topZone = false, chromeZone = false;
  var chromeListening = false, frameActivityDoc = null;
  function setChromeHidden(h) { document.body.classList.toggle('folia-chrome-hidden', !!h); }
  function setBarHidden(h) { if (frameActivityDoc && frameActivityDoc.body) frameActivityDoc.body.classList.toggle('stellaflix-bar-hidden', !!h); }
  function scheduleChromeHide() {
    if (chromeHideTimer) { window.clearTimeout(chromeHideTimer); chromeHideTimer = 0; }
    if (!isImmersive() || chromeHoverLock) return;
    chromeHideTimer = window.setTimeout(function () { chromeHideTimer = 0; if (isImmersive() && !chromeHoverLock) setChromeHidden(true); }, CHROME_HIDE_DELAY);
  }
  function revealChrome(persist) {
    setChromeHidden(false);
    if (persist) { if (chromeHideTimer) { window.clearTimeout(chromeHideTimer); chromeHideTimer = 0; } }
    else scheduleChromeHide();
  }
  function scheduleBarHide() {
    if (barHideTimer) { window.clearTimeout(barHideTimer); barHideTimer = 0; }
    if (!active || barLock || barDragging || barFocused) return;
    barHideTimer = window.setTimeout(function () { barHideTimer = 0; if (active && !barLock && !barDragging && !barFocused) setBarHidden(true); }, BAR_HIDE_DELAY);
  }
  function revealBar(persist) {
    setBarHidden(false);
    if (persist) { if (barHideTimer) { window.clearTimeout(barHideTimer); barHideTimer = 0; } }
    else scheduleBarHide();
  }
  // Fullscreen Folia renders its top nav (.local-header) inside the iframe; auto-hide it too.
  function setTopHidden(h) { if (frameActivityDoc && frameActivityDoc.body) frameActivityDoc.body.classList.toggle('stellaflix-topnav-hidden', !!h); }
  function scheduleTopHide() {
    if (topHideTimer) { window.clearTimeout(topHideTimer); topHideTimer = 0; }
    if (!active || topLock) return;
    topHideTimer = window.setTimeout(function () { topHideTimer = 0; if (active && !topLock) setTopHidden(true); }, CHROME_HIDE_DELAY);
  }
  function revealTop(persist) {
    setTopHidden(false);
    if (persist) { if (topHideTimer) { window.clearTimeout(topHideTimer); topHideTimer = 0; } }
    else scheduleTopHide();
  }
  function onHostPointerMove(e) {
    if (!isImmersive()) return;
    var y = (e && typeof e.clientY === 'number') ? e.clientY : 0;
    if (y <= TOP_BAND) { chromeZone = true; revealChrome(false); }
    else if (chromeZone) { chromeZone = false; scheduleChromeHide(); }
  }
  function onChromeHoverEnter() { chromeHoverLock = true; revealChrome(true); }
  function onChromeHoverLeave() { chromeHoverLock = false; scheduleChromeHide(); }
  function onFramePointerMove(e) {
    if (!active) return;
    var doc = frameActivityDoc && frameActivityDoc.documentElement;
    var h = doc ? doc.clientHeight : 0, y = e.clientY;
    var closest = (e.target && e.target.closest) ? e.target.closest.bind(e.target) : function () { return null; };
    // top: host titlebar (windowed) + Folia header (fullscreen)
    var overTop = !!closest('.local-header');
    topLock = overTop;
    if (overTop || y <= TOP_BAND) { topZone = true; revealChrome(false); revealTop(false); }
    else if (topZone) { topZone = false; scheduleChromeHide(); scheduleTopHide(); }
    // bottom: Folia player bar
    var overBar = !!closest('.local-controls');
    barLock = overBar;
    if (overBar || (h && y >= h - BOTTOM_BAND)) { barZone = true; revealBar(false); }
    else if (barZone) { barZone = false; scheduleBarHide(); }
  }
  function onFramePointerDown(e) {
    if (e.pointerType === 'touch') { revealChrome(false); revealTop(false); revealBar(false); }
    if (e.target && e.target.closest && e.target.closest('.local-controls')) { barDragging = e.target.tagName !== 'SELECT'; revealBar(true); }
  }
  function onFramePointerUp() { if (barDragging) { barDragging = false; scheduleBarHide(); } }
  function onFrameFocusIn(e) {
    if (e.target && e.target.closest && e.target.closest('.local-controls')) { barFocused = true; revealBar(true); }
  }
  function onFrameFocusOut(e) {
    if (!barFocused) return;
    barFocused = !!(e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('.local-controls'));
    if (!barFocused) scheduleBarHide();
  }
  function injectBarStyle(doc) {
    if (!doc || !doc.head || doc.getElementById('stellaflix-immersive-bar-style')) return;
    var style = doc.createElement('style');
    style.id = 'stellaflix-immersive-bar-style';
    style.textContent = '.local-controls{transition:background .3s ease,border-color .3s ease,box-shadow .3s ease,backdrop-filter .3s ease,-webkit-backdrop-filter .3s ease,padding .3s ease!important}'
      + '.local-transport{overflow:hidden;max-height:80px;transition:opacity .3s cubic-bezier(.22,1,.36,1),max-height .34s cubic-bezier(.22,1,.36,1),margin-top .3s cubic-bezier(.22,1,.36,1)!important}'
      + 'body.stellaflix-bar-hidden .local-controls{background:transparent!important;border-color:transparent!important;box-shadow:none!important;-webkit-backdrop-filter:none!important;backdrop-filter:none!important;padding-top:4px!important;padding-bottom:4px!important}'
      + 'body.stellaflix-bar-hidden .local-transport{opacity:0!important;max-height:0!important;margin-top:0!important;pointer-events:none!important}'
      + '.local-header{transition:opacity .3s cubic-bezier(.22,1,.36,1),transform .3s cubic-bezier(.22,1,.36,1)!important}'
      + 'body.stellaflix-topnav-hidden .local-header{opacity:0!important;transform:translateY(-16px)!important;pointer-events:none!important}'
      + 'button[aria-label="沉浸播放"]{display:none!important}'
      + '@media(prefers-reduced-motion:reduce){.local-controls,.local-transport{transition-duration:.15s!important}}';
    doc.head.appendChild(style);
  }
  function attachFrameActivity() {
    if (!frame) return;
    var doc;
    try { doc = frame.contentDocument || (frame.contentWindow && frame.contentWindow.document); } catch (_e) { return; }
    if (!doc || doc === frameActivityDoc) return;
    detachFrameActivity();
    frameActivityDoc = doc;
    injectBarStyle(doc);
    doc.addEventListener('pointermove', onFramePointerMove, true);
    doc.addEventListener('pointerdown', onFramePointerDown, true);
    doc.addEventListener('pointerup', onFramePointerUp, true);
    doc.addEventListener('focusin', onFrameFocusIn, true);
    doc.addEventListener('focusout', onFrameFocusOut, true);
    if (active) { scheduleBarHide(); scheduleTopHide(); }
  }
  function detachFrameActivity() {
    if (barHideTimer) { window.clearTimeout(barHideTimer); barHideTimer = 0; }
    if (topHideTimer) { window.clearTimeout(topHideTimer); topHideTimer = 0; }
    barLock = barDragging = barFocused = barZone = topLock = topZone = false;
    if (!frameActivityDoc) return;
    try {
      setBarHidden(false); setTopHidden(false);
      frameActivityDoc.removeEventListener('pointermove', onFramePointerMove, true);
      frameActivityDoc.removeEventListener('pointerdown', onFramePointerDown, true);
      frameActivityDoc.removeEventListener('pointerup', onFramePointerUp, true);
      frameActivityDoc.removeEventListener('focusin', onFrameFocusIn, true);
      frameActivityDoc.removeEventListener('focusout', onFrameFocusOut, true);
    } catch (_e) {}
    frameActivityDoc = null;
  }
  function chromeHoverTargets() {
    return Array.prototype.slice.call(document.querySelectorAll(
      '.desktop-drag-region,.desktop-window-controls,#top-right,#folia-floating-switch,#folia-floating-import,#fullscreen-diy-zone'));
  }
  function startChromeAutoHide() {
    var fresh = !chromeListening;
    if (fresh) {
      chromeListening = true;
      if (document.addEventListener) { document.addEventListener('mousemove', onHostPointerMove, true); document.addEventListener('pointerdown', onHostPointerMove, true); }
      chromeHoverTargets().forEach(function (el) {
        el.addEventListener('mouseenter', onChromeHoverEnter);
        el.addEventListener('mouseleave', onChromeHoverLeave);
        el.addEventListener('focusin', onChromeHoverEnter);
        el.addEventListener('focusout', onChromeHoverLeave);
      });
    }
    attachFrameActivity();
    if (fresh) { chromeHoverLock = false; revealChrome(false); }
    if (active) scheduleBarHide();
  }
  function stopChromeAutoHide() {
    if (chromeHideTimer) { window.clearTimeout(chromeHideTimer); chromeHideTimer = 0; }
    chromeHoverLock = false; chromeZone = false; setChromeHidden(false);
    detachFrameActivity();
    if (!chromeListening) return;
    chromeListening = false;
    if (document.removeEventListener) { document.removeEventListener('mousemove', onHostPointerMove, true); document.removeEventListener('pointerdown', onHostPointerMove, true); }
    chromeHoverTargets().forEach(function (el) {
      el.removeEventListener('mouseenter', onChromeHoverEnter);
      el.removeEventListener('mouseleave', onChromeHoverLeave);
      el.removeEventListener('focusin', onChromeHoverEnter);
      el.removeEventListener('focusout', onChromeHoverLeave);
    });
  }
  function isDesktopFullscreen() { var b = document.body; return !!(b && b.classList && b.classList.contains && b.classList.contains('desktop-fullscreen')) || !!document.fullscreenElement; }
  function isImmersive() { return active || isDesktopFullscreen(); }
  function syncImmersiveController() { if (isImmersive()) startChromeAutoHide(); else stopChromeAutoHide(); }
  function setInterface(mode) {
    var next = mode === 'folia';
    if (next) ensureFrame();
    if (active === next) return getState();
    active = next;
    document.body.classList.toggle('folia-interface-active', active);
    document.body.classList.remove('cursor-hidden');
    var mount = document.getElementById('folia-interface');
    if (mount) { mount.hidden = !active; mount.setAttribute('aria-hidden', String(!active)); }
    setOriginalVisualsVisible(!active); updateButtons();
    if (active) startChromeAutoHide(); else syncImmersiveController();
    try {
      if (typeof window.setPersistentLocalStorageItem === 'function') window.setPersistentLocalStorageItem(MODE_KEY, active ? 'folia' : 'stellaflix');
      else window.localStorage.setItem(MODE_KEY, active ? 'folia' : 'stellaflix');
    } catch (_error) {}
    event('visibility', { active: active }); stopTimers();
    if (!active) trackPageIndexes = new WeakMap();
    if (active) { tick(); audioTick(); if (frame) frame.focus(); }
    return getState();
  }
  function stopTimers() {
    if (tickTimer) window.clearTimeout(tickTimer);
    if (audioTimer) window.clearTimeout(audioTimer);
    tickTimer = 0; audioTimer = 0;
  }
  function tick() {
    tickTimer = 0; if (!active) return;
    try {
      syncRevisions(); var now = Date.now();
      if (ready) {
        if (queueRevision !== sentQueueRevision) { sentQueueRevision = queueRevision; event('queueChanged', { revision: queueRevision }); }
        if (libraryRevision !== sentLibraryRevision && now - lastLibraryAt >= 900) {
          sentLibraryRevision = libraryRevision; lastLibraryAt = now; event('libraryChanged', { revision: libraryRevision });
        }
        if (now - lastLyricsAt >= 700) {
          lastLyricsAt = now; var signature = lyricsSignature();
          if (signature !== lastLyricsSignature) { lastLyricsSignature = signature; lyricsRevision++; event('lyrics', getLyrics()); }
        }
        event('state', getState());
      }
      if (window.wallpaperBoardEffect && window.wallpaperBoardEffect.setPaused) window.wallpaperBoardEffect.setPaused(true);
    } catch (error) { console.warn('[FoliaHost]', error); }
    tickTimer = window.setTimeout(tick, document.hidden ? 1000 : 200);
  }
  function audioTick() {
    audioTimer = 0; if (!active) return;
    var media = window.audio, playing = !!(media && !media.paused && !media.ended), analyser = window.analyser;
    if (ready && analyser && !document.hidden) {
      try {
        if (!audioFrequency || audioFrequency.length !== analyser.frequencyBinCount) {
          audioFrequency = new Uint8Array(analyser.frequencyBinCount);
        }
        analyser.getByteFrequencyData(audioFrequency);
        event('audio', { frequency: audioFrequency,
          sampleRate: window.audioCtx ? window.audioCtx.sampleRate : 44100, fftSize: analyser.fftSize });
      } catch (_error) {}
    }
    audioTimer = window.setTimeout(audioTick, playing && !document.hidden ? 33 : 250);
  }
  function editablePlaylist(id) {
    if (typeof id !== 'string' || id.indexOf('local-playlist:') !== 0 || !call('localPlaylistById', id)) fail('PLAYLIST_READ_ONLY', '只能编辑自建歌单');
    return id;
  }
  function readTrackIds(params) {
    if (!Array.isArray(params.trackIds) || params.trackIds.length > 100000) fail('INVALID_TRACKS', '歌曲列表无效');
    return params.trackIds.map(findSong);
  }
  function queueEdited(saveSession) {
    call('markQueueContentChanged');
    if (saveSession !== false) call('savePlaybackSession', true);
    call('safeRenderQueuePanel', 'folia-queue'); call('safeShelfRebuild', 'folia-queue');
  }
  async function handle(method, params) {
    var song, index, source;
    switch (method) {
      case 'getState': return getState();
      case 'setUiLanguage':
        if (params.language !== 'en' && params.language !== 'zh-CN') fail('INVALID_LANGUAGE', '不支持的界面语言');
        call('setUiLanguage', params.language);
        return getState();
      case 'listTracks': return pageTracks(playlistSongs(params.playlistId), params);
      case 'listPlaylists': return listPlaylists();
      case 'switchPlaylist': {
        var playlistId = params.playlistId;
        if (typeof playlistId !== 'string' || !playlistId || playlistId.length > 8192) fail('INVALID_PLAYLIST', '歌单标识无效');
        if (playlistId !== 'library' && playlistId !== 'special-liked'
          && (playlistId.indexOf('local-playlist:') !== 0 || !call('localPlaylistById', playlistId))) fail('PLAYLIST_NOT_FOUND', '歌单不存在');
        // Use live membership: an empty or removed source must not replace the playing queue.
        source = call('localPlaylistSongs', playlistId);
        if (!Array.isArray(source) || !source.length) fail('PLAYLIST_EMPTY', '歌单暂无可播放歌曲');
        if (call('selectLocalPlaybackPlaylistSource', playlistId) === false) fail('PLAYLIST_SWITCH_FAILED', '歌单暂时无法播放');
        return getState();
      }
      case 'getQueue': {
        syncRevisions();
        var page = pageTracks(window.playQueue || [], params);
        page.currentIndex = number(window.currentIdx, -1); page.revision = queueRevision; return page;
      }
      case 'getLyrics': return getLyrics();
      case 'addToQueue': {
        // Validate before touching the live queue; adding never loads, seeks or replaces audio.
        song = findSong(params.id);
        var appendQueue = window.playQueue || [];
        index = appendQueue.findIndex(function (entry) { return trackId(entry) === params.id; });
        if (index >= 0) return getState();
        var appendedSong = call('cloneSong', song);
        if (!appendedSong) fail('HOST_NOT_READY', '播放器队列尚未准备好');
        appendQueue.push(appendedSong);
        window.playQueue = appendQueue;
        if (window.playMode === 'shuffle' && window.shuffledPlayQueueArrays) window.shuffledPlayQueueArrays.add(appendQueue);
        call('clearLocalLibraryPassiveQueue'); queueEdited();
        return getState();
      }
      case 'play':
        song = findSong(params.id);
        if (params.playlistId) {
          source = playlistSongs(params.playlistId);
          index = source.findIndex(function (entry) { return trackId(entry) === params.id; });
          if (index < 0) fail('TRACK_NOT_IN_PLAYLIST', '歌单中没有这首歌曲');
          // A previous failed load may have left selection ahead of the loaded audio.
          if (window.audio && window.audio.src && window.currentLocalSong
            && trackId(window.currentLocalSong) === trackId(currentSong())) {
            call('savePlaybackSession', true);
          }
          call('clearLocalLibraryPassiveQueue'); call('setLocalPlaybackPlaylistSelection', params.playlistId);
          window.playQueue = call('cloneSongList', source); window.currentIdx = index; queueEdited(false);
        } else {
          index = (window.playQueue || []).findIndex(function (entry) { return trackId(entry) === params.id; });
          if (index < 0) { window.playQueue.push(call('cloneSong', song)); index = window.playQueue.length - 1; queueEdited(); }
        }
        await call('playQueueAt', index, { manual: true });
        // Loading may fail or be superseded. Never pair the selected song with another deck's time.
        if (params.playlistId && window.audio && window.audio.src && window.currentLocalSong
          && trackId(window.currentLocalSong) === params.id && trackId(currentSong()) === params.id) {
          call('savePlaybackSession', true);
        }
        return getState();
      case 'playQueue':
        index = number(params.index, -1);
        if (!Number.isInteger(index) || index < 0 || index >= (window.playQueue || []).length) fail('INVALID_INDEX', '队列位置无效');
        await call('playQueueAt', index, { manual: true }); return getState();
      case 'togglePlay': await call('togglePlay'); return getState();
      case 'pause': if (window.audio && !window.audio.paused) await call('togglePlay'); return getState();
      case 'resume':
        if (!window.audio || window.audio.paused || !window.audio.src || window.audio.ended) {
          if (window.currentIdx < 0 && (window.playQueue || []).length) await call('playQueueAt', 0, { manual: true });
          else await call('togglePlay');
        }
        return getState();
      case 'next': call('nextTrack'); return getState();
      case 'previous': call('prevTrack'); return getState();
      case 'seek': {
        var duration = number(call('getPlaybackDurationSeconds'), 0), seconds = number(params.seconds, NaN);
        if (!Number.isFinite(seconds) || !window.audio || !duration) fail('INVALID_SEEK', '当前歌曲还不能跳转');
        window.audio.currentTime = clamp(seconds, 0, duration);
        call('syncBeatMapPlaybackCursor', window.audio.currentTime); call('schedulePlaybackProgressUi', 'folia-seek', true);
        call('savePlaybackSession', true); return getState();
      }
      case 'setVolume':
        if (!Number.isFinite(Number(params.volume))) fail('INVALID_VOLUME', '音量无效');
        call('setVolume', clamp(Number(params.volume), 0, 1), true); return getState();
      case 'setMuted':
        if (typeof params.muted !== 'boolean') fail('INVALID_MUTED', '静音状态无效');
        call('setVolume', params.muted ? 0 : clamp(number(window.lastNonZeroVolume, 0.7), 0.01, 1), true); return getState();
      case 'setPlayMode':
        if (['loop', 'shuffle', 'single'].indexOf(params.mode) < 0) fail('INVALID_PLAY_MODE', '播放模式无效');
        call('setPlayMode', params.mode, { toast: false }); return getState();
      case 'setQueue': {
        source = readTrackIds(params);
        var current = currentSong(), currentId = trackId(current), mediaLoaded = !!(window.audio && window.audio.src && current);
        var next = source.map(function (entry) { return mediaLoaded && trackId(entry) === currentId ? current : call('cloneSong', entry); });
        index = mediaLoaded ? next.findIndex(function (entry) { return entry === current; }) : -1;
        if (mediaLoaded && index < 0) { next.unshift(current); index = 0; }
        window.playQueue = next;
        window.currentIdx = mediaLoaded ? index : (next.length ? clamp(Math.floor(number(params.currentIndex, 0)), 0, next.length - 1) : -1);
        // The caller supplied an explicit order, including edits to a shuffled queue.
        // Keep that order on the next playQueueAt instead of treating it as a new list.
        if (window.playMode === 'shuffle' && window.shuffledPlayQueueArrays) window.shuffledPlayQueueArrays.add(next);
        call('clearLocalLibraryPassiveQueue'); queueEdited(); return getState();
      }
      case 'toggleLike':
        song = findSong(params.id); await call('toggleLikeSong', song);
        return { id: params.id, liked: !!call('isSpecialLikedSong', song) };
      case 'createPlaylist': {
        var created = call('createLocalPlaylist', String(params.name || '').trim());
        if (!created) fail('INVALID_NAME', '请输入歌单名称'); return projectPlaylist(created);
      }
      case 'renamePlaylist':
        editablePlaylist(params.id);
        if (!call('renameLocalPlaylist', params.id, String(params.name || '').trim())) fail('INVALID_NAME', '请输入歌单名称');
        return { ok: true };
      case 'deletePlaylist': editablePlaylist(params.id); call('deleteLocalPlaylist', params.id); return { ok: true };
      case 'addToPlaylist':
      case 'removeFromPlaylist': {
        editablePlaylist(params.playlistId); source = readTrackIds(params); var count = 0;
        source.forEach(function (entry) { if (call(method === 'addToPlaylist' ? 'addSongToLocalPlaylist' : 'removeSongFromLocalPlaylist', params.playlistId, entry)) count++; });
        return { ok: true, count: count };
      }
      case 'setPlaylistTracks': {
        if (params.playlistId !== 'special-liked') editablePlaylist(params.playlistId);
        source = readTrackIds(params); var seen = new Set();
        var refs = source.filter(function (entry) { var id = trackId(entry); if (seen.has(id)) return false; seen.add(id); return true; }).map(function (entry) { return call('specialLikedSongRef', entry); });
        if (params.playlistId === 'special-liked') {
          var previous = call('getSpecialLikedSongs');
          call('writeSpecialLikedSongRefs', refs);
          previous.concat(source).forEach(function (entry) { call('syncLocalLibraryDbFavorite', entry, seen.has(trackId(entry))); });
          call('updateLikeButtons');
        } else {
          var list = call('localPlaylistById', params.playlistId); list.songRefs = refs; list.updatedAt = Date.now();
          call('writeLocalPlaylists', call('readLocalPlaylists'));
        }
        call('refreshLocalPlaylistSurfaces', 'folia-playlist-order'); return { ok: true, count: refs.length };
      }
      case 'importFolder': await call('openLocalFolderImport'); libraryRevision++; return { ok: true };
      case 'importFiles': {
        var input = document.getElementById('file-input');
        if (!input) fail('HOST_NOT_READY', '文件选择器未准备好'); input.click(); return { ok: true };
      }
      case 'switchInterface':
        if (params.mode !== 'folia' && params.mode !== 'stellaflix') fail('INVALID_INTERFACE', '界面名称无效');
        return setInterface(params.mode);
      default: fail('METHOD_NOT_FOUND', '不支持的播放器操作');
    }
  }
  async function onMessage(message) {
    if (!frame || message.source !== frame.contentWindow || message.origin !== window.location.origin) return;
    var data = message.data;
    if (!data || data.channel !== CHANNEL || data.version !== VERSION || data.type !== 'request') return;
    if (typeof data.id !== 'string' || !data.id || data.id.length > 160 || typeof data.method !== 'string') return;
    if (inFlight.has(data.id) || inFlight.size >= 64) return;
    if (!ready) {
      ready = true; loadFailed = false; if (loadTimer) window.clearTimeout(loadTimer); loadTimer = 0;
      updateStatus('', false); event('visibility', { active: active });
    }
    inFlight.add(data.id);
    try {
      var params = data.params && typeof data.params === 'object' && !Array.isArray(data.params) ? data.params : {};
      var result = await handle(data.method, params);
      post({ type: 'response', id: data.id, ok: true, result: result });
    } catch (error) {
      post({ type: 'response', id: data.id, ok: false, error: { code: error.code || 'HOST_ERROR', message: uiText(error.message || '播放器操作失败') } });
    } finally { inFlight.delete(data.id); }
  }
  function observeMutation(name, kind) {
    var original = window[name]; if (typeof original !== 'function') return;
    window[name] = function () {
      if (kind === 'asset-cache') {
        var song = arguments[0];
        if (!song || song.type !== 'local' || !frame || !ready) return original.apply(this, arguments);
        var nameBefore = song.name, artistBefore = song.artist, albumBefore = song.album;
        var albumArtistBefore = song.albumArtist, durationBefore = song.duration, formatBefore = song.localFormat;
        var thumbBefore = song.localCoverThumbDataUrl, coverBefore = song.localCoverDataUrl;
        var coverFileBefore = song.localCoverFile, coverUrlBefore = song.localCoverObjectUrl;
        var changed = original.apply(this, arguments);
        if (changed) {
          var searchableChanged = nameBefore !== song.name || artistBefore !== song.artist || albumBefore !== song.album;
          if (searchableChanged || albumArtistBefore !== song.albumArtist || durationBefore !== song.duration
            || formatBefore !== song.localFormat || thumbBefore !== song.localCoverThumbDataUrl
            || coverBefore !== song.localCoverDataUrl || coverFileBefore !== song.localCoverFile
            || coverUrlBefore !== song.localCoverObjectUrl) queueTrackChange(song, searchableChanged);
        }
        return changed;
      }
      var result = original.apply(this, arguments);
      if (kind === 'queue') queueRevision++;
      else if (kind === 'lyrics') { lastLyricsAt = 0; lastLyricsSignature = ''; }
      else if (kind === 'track-metadata') queueTrackChange(arguments[0], arguments[2] !== false);
      else if (kind === 'track-cover') {
        if (arguments[1] === 'local-cover-prefetch') queueTrackChange(arguments[0], false);
      }
      else if (kind === 'custom-cover') queueTrackChange(currentSong(), false);
      else if (kind === 'favorites') { favoritesRevision++; libraryRevision++; playlistMembership.clear(); }
      else { libraryRevision++; playlistMembership.clear(); }
      return result;
    };
  }
  window.isFoliaInterfaceActive = function () { return active; };
  window.StellaflixFoliaHost = Object.freeze({
    setInterface: setInterface, getState: getState, noteTrackChanged: queueTrackChange, version: VERSION
  });
  window.addEventListener('message', onMessage);
  // Same-origin child preferences use the host's desktop backup, including across port changes.
  window.addEventListener('storage', function (change) {
    if (!['stellaflix-folia-local-visuals-v1', 'stellaflix-folia-local-lattice-v1', 'stellaflix-folia-local-wall-view-v1'].includes(change.key)
      || change.storageArea !== window.localStorage) return;
    var patch = {}; patch[change.key] = change.newValue;
    call('backupPersistentUiState', patch);
  });
  document.addEventListener('play', function (event) { pauseBackgroundVideo(event.target); }, true);
  document.querySelectorAll('[data-folia-switch]').forEach(function (button) {
    button.addEventListener('click', function () { setInterface(active ? 'stellaflix' : 'folia'); });
  });
  document.querySelectorAll('[data-folia-import]').forEach(function (button) {
    button.addEventListener('click', function () {
      handle('importFiles', {}).catch(function (error) { if (typeof window.showToast === 'function') window.showToast(error.message); });
    });
  });
  // Collapse/expand the centred Folia nav from a toggle placed left of the Stellaflix switch.
  var NAV_COLLAPSE_KEY = 'stellaflix-folia-nav-collapsed';
  function setFoliaNavCollapsed(collapsed, persist) {
    document.body.classList.toggle('folia-nav-collapsed', !!collapsed);
    var btn = document.getElementById('folia-expand-proxy');
    if (btn) { btn.title = uiText(collapsed ? '展开导航' : '收起导航'); btn.setAttribute('aria-label', btn.title); btn.setAttribute('aria-pressed', String(!!collapsed)); }
    if (persist) { try { window.localStorage.setItem(NAV_COLLAPSE_KEY, collapsed ? '1' : '0'); } catch (_e) {} }
  }
  window.refreshFoliaUiLanguage = function () {
    updateButtons();
    setFoliaNavCollapsed(document.body.classList.contains('folia-nav-collapsed'), false);
    if (frame) frame.title = uiText('Folia 本地播放器');
    var status = document.getElementById('folia-load-status');
    if (status) status.textContent = uiText(status.textContent);
    if (ready) event('state', getState());
  };
  var foliaNavToggle = document.getElementById('folia-expand-proxy');
  if (foliaNavToggle) {
    foliaNavToggle.addEventListener('click', function () {
      setFoliaNavCollapsed(!document.body.classList.contains('folia-nav-collapsed'), true);
    });
    try { if (window.localStorage.getItem(NAV_COLLAPSE_KEY) === '1') setFoliaNavCollapsed(true, false); } catch (_e) {}
  }
  // Keep the idle auto-hide running in fullscreen for the Stellaflix view too (not only Folia).
  (function () {
    var wasFullscreen = isDesktopFullscreen();
    try {
      new MutationObserver(function () {
        var now = isDesktopFullscreen();
        if (now !== wasFullscreen) { wasFullscreen = now; syncImmersiveController(); }
      }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
    } catch (_e) {}
    if (document.addEventListener) document.addEventListener('fullscreenchange', syncImmersiveController);
    syncImmersiveController();
  })();
  ['writeLocalPlaylists', 'invalidateLocalPlaylistSongLookup'].forEach(function (name) { observeMutation(name, 'library'); });
  observeMutation('refreshLocalMetadataUi', 'track-metadata');
  observeMutation('scheduleLocalAssetUiRefresh', 'track-cover');
  observeMutation('applyLocalAssetCacheToSong', 'asset-cache');
  observeMutation('setCustomCoverForCurrent', 'custom-cover');
  observeMutation('clearCustomCoverForCurrent', 'custom-cover');
  observeMutation('writeSpecialLikedSongRefs', 'favorites');
  observeMutation('markQueueContentChanged', 'queue'); observeMutation('applyLyricsState', 'lyrics'); window.refreshFoliaUiLanguage();
  if (window.StellaflixSonicWorkshop) {
    var workshopPresetChanged = window.StellaflixSonicWorkshop.onPresetChange;
    window.StellaflixSonicWorkshop.onPresetChange = function () {
      if (active) { window.StellaflixSonicWorkshop.clear(); return; }
      return workshopPresetChanged.apply(this, arguments);
    };
  }
  try { if (window.localStorage.getItem(MODE_KEY) === 'folia') setInterface('folia'); } catch (error) { console.warn('[FoliaHostRestore]', error); }
  finally { if (document.documentElement) document.documentElement.classList.remove('folia-mode-preload'); }
  window.addEventListener('beforeunload', function () {
    stopTimers(); stopChromeAutoHide(); if (loadTimer) window.clearTimeout(loadTimer);
    if (trackChangeTimer) window.clearTimeout(trackChangeTimer);
    pendingTrackChanges.clear();
    coverTransfers.forEach(function (entry) { window.URL.revokeObjectURL(entry.url); }); coverTransfers.clear();
  });
})();
