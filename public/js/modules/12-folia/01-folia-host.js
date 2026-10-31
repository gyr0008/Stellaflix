/*!
 * 12-folia/01-folia-host.js — Folia 本地播放器宿主桥接（SPEC §5–§7）。
 * 1:1 移植自参照库 2.5.1 public/folia-host.js L1-882，分四段落地：
 *   Task4 = L1-370（通道/投影/分页/封面 lease/挂载与按钮）
 *   Task5 = L586-768（handle() 30 个 case + onMessage 闸）
 *   Task6 = L371-585 + L769-882（chrome 自动隐藏、tick/audioTick、setInterface、storage 镜像、nav 折叠）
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
      if (!line || line.fallback || !line.text) continue;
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
    // 本仓要求的额外一条（非受控偏离）：常驻隐藏的挂载点不得被辅助技术读到，Task 6 的 setInterface 会随态切换。
    frame.setAttribute('aria-hidden', 'true');
    frame.addEventListener('load', function () {
      event('visibility', { active: active });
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
})();
