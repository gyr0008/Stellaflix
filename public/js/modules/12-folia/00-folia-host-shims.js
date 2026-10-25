/*!
 * 12-folia/00-folia-host-shims.js — Folia 桥接的宿主符号适配层（SPEC §8，28 个符号唯一声明处）。
 * 参照库 2.5.1 public/folia-host.js 经 global[name] 动态调用宿主函数；本仓缺 28 个，
 * 全部在此补齐。别家模块的既有裸读缺陷（localLibrarySongs / setPersistentLocalStorageItem）
 * 不得在这里重复：曲池一律走 getLocalLibraryTracks()。
 * 依赖（模块拼接后同全局作用域）：localPlaylistStore、getLocalLibraryTracks、
 * readSpecialLikedSongRefs、writeSpecialLikedSongRefs、specialLikedSongKey、shuffleQueue、
 * safeRenderQueuePanel、safeShelfRebuild、playQueue、currentIdx、fx。
 * 上述依赖一律「存在才调」：本文件在 vm 工装与裁剪页里也可能先于别家模块求值。
 */
(function () {
  'use strict';

  var UI_LANGUAGE_KEY = 'stellaflix-ui-language-v1';
  var PLAYLIST_PREFIX = 'local-playlist:';
  var BACKUP_FLUSH_MS = 400;

  // 适配层私有状态；渲染环挂起闸的真实实现在 Task 3 的 11-main-loop.js，本文件只留兜底。
  var __foliaShim = {
    uiLanguage: 'zh-CN',
    playlistSelection: 'library',
    sourceName: '本地曲库',
    shuffled: { current: [], rest: [] }
  };

  var __foliaBackupTimer = 0;

  /* ---------------------------------------------------------------- 基础设施 */

  function store() {
    try {
      var s = typeof window !== 'undefined' ? window.localPlaylistStore : null;
      return s && typeof s === 'object' ? s : null;
    } catch (e) {
      return null;
    }
  }

  function ls() {
    try {
      if (typeof localStorage !== 'undefined' && localStorage) return localStorage;
    } catch (e) {}
    try {
      if (window.localStorage) return window.localStorage;
    } catch (e2) {}
    return null;
  }

  function readItem(key) {
    var s = ls();
    if (!s) return null;
    try {
      var v = s.getItem(String(key));
      return v == null ? null : String(v);
    } catch (e) {
      return null;
    }
  }

  function writeItem(key, value) {
    var s = ls();
    if (!s) return false;
    try {
      s.setItem(String(key), String(value == null ? '' : value));
      return true;
    } catch (e) {
      return false;
    }
  }

  // 参照库的歌单键带 `local-playlist:` 前缀，本仓 store 用裸 id（`local-pl-…`），两者都要认。
  function stripPlaylistPrefix(id) {
    var value = String(id == null ? '' : id);
    return value.indexOf(PLAYLIST_PREFIX) === 0 ? value.slice(PLAYLIST_PREFIX.length) : value;
  }

  function songKey(song) {
    if (!song) return '';
    var out = '';
    if (typeof specialLikedSongKey === 'function') {
      try {
        out = String(specialLikedSongKey(song) || '');
      } catch (e) {
        out = '';
      }
    }
    if (!out && song.specialLikedSongKey != null) out = String(song.specialLikedSongKey);
    if (!out && song.localKey != null) out = String(song.localKey);
    if (!out && song.id != null) out = String(song.id);
    if (!out) {
      var s = store();
      if (s && typeof s.songRef === 'function') {
        try {
          out = String(s.songRef(song) || '');
        } catch (e2) {
          out = '';
        }
      }
    }
    return out;
  }

  function refKey(ref) {
    if (ref == null) return '';
    if (typeof ref === 'string') return ref;
    return String(ref.key || '');
  }

  function songsFromResolve(resolved) {
    if (Array.isArray(resolved)) return resolved;
    if (resolved && Array.isArray(resolved.songs)) return resolved.songs;
    return [];
  }

  /* ------------------------------------------------------------ 曲池（唯一入口） */

  // SPEC §8 隐患段：本仓不得裸读 localLibrarySongs，曲池只走这里。
  // 13-local-library-engine.js:131 恒返数组，非数组一律当空池，保证 `-> song[]` 契约不破。
  function getFoliaLocalLibrarySongs() {
    if (typeof getLocalLibraryTracks === 'function') {
      var tracks = getLocalLibraryTracks();
      return Array.isArray(tracks) ? tracks : [];
    }
    return [];
  }

  /* -------------------------------------------------------------- 歌单七个 shim */

  function normalizeLocalPlaylistKind(kind) {
    var value = String(kind == null ? '' : kind).trim();
    if (!value) return 'library';
    if (value === 'library' || value === 'special-liked') return value;
    if (value.indexOf(PLAYLIST_PREFIX) === 0) return PLAYLIST_PREFIX + value.slice(PLAYLIST_PREFIX.length);
    return String(kind || 'library');
  }

  function readLocalPlaylists() {
    var s = store();
    if (!s || typeof s.list !== 'function') return [];
    return songsFromList(s.list());
  }

  function songsFromList(list) {
    return Array.isArray(list) ? list : [];
  }

  function writeLocalPlaylists(source) {
    var s = store();
    if (!s) return;
    // 本仓 store 没有「整体替换」入口，桥接层是直接改 localPlaylistById 返回的活对象，
    // 故落盘只能靠 save() 把内存态序列化回存储键（参照库 folia-host.js:735-736 同形）。
    if (Array.isArray(source) && typeof s.replaceAll === 'function') {
      try {
        s.replaceAll(source);
      } catch (e) {}
    }
    if (typeof s.save === 'function') {
      try {
        s.save();
      } catch (e2) {}
    }
  }

  function localPlaylistById(id) {
    var s = store();
    if (!s) return null;
    var get = typeof s.get === 'function' ? s.get : (typeof s.findById === 'function' ? s.findById : null);
    if (!get) return null;
    var found = null;
    try {
      found = get(id) || null;
    } catch (e) {
      found = null;
    }
    if (!found && String(id) !== stripPlaylistPrefix(id)) {
      try {
        found = get(stripPlaylistPrefix(id)) || null;
      } catch (e2) {
        found = null;
      }
    }
    return found;
  }

  function localPlaylistSongs(kind) {
    var normalized = normalizeLocalPlaylistKind(kind);
    if (normalized === 'library') return getFoliaLocalLibrarySongs();
    if (normalized === 'special-liked') {
      var refs = typeof readSpecialLikedSongRefs === 'function' ? readSpecialLikedSongRefs() : [];
      var wanted = Object.create(null);
      songsFromList(refs).forEach(function (ref) {
        var key = refKey(ref);
        if (key) wanted[key] = true;
      });
      return getFoliaLocalLibrarySongs().filter(function (song) {
        return !!song && wanted[songKey(song)] === true;
      });
    }
    var playlist = localPlaylistById(normalized);
    if (!playlist) return [];
    var s = store();
    if (s && typeof s.resolveSongs === 'function') {
      try {
        return songsFromResolve(s.resolveSongs(playlist));
      } catch (e) {
        return songsFromResolve(playlist);
      }
    }
    return songsFromResolve(playlist);
  }

  function storeResultOk(res) {
    if (res === true) return true;
    return !!(res && typeof res === 'object' && res.ok !== false && !res.error);
  }

  function storeNotFound(res) {
    return !!(res && typeof res === 'object' && res.error === 'PLAYLIST_NOT_FOUND');
  }

  function renameLocalPlaylist(id, name) {
    var s = store();
    if (!s || typeof s.rename !== 'function') return false;
    var res;
    try {
      res = s.rename(id, name);
    } catch (e) {
      return false;
    }
    if (!storeResultOk(res) && storeNotFound(res) && String(id) !== stripPlaylistPrefix(id)) {
      try {
        res = s.rename(stripPlaylistPrefix(id), name);
      } catch (e2) {
        return false;
      }
    }
    return storeResultOk(res);
  }

  function deleteLocalPlaylist(id) {
    var s = store();
    if (!s || typeof s.remove !== 'function') return false;
    var res;
    try {
      res = s.remove(id);
    } catch (e) {
      return false;
    }
    if (!storeResultOk(res) && storeNotFound(res) && String(id) !== stripPlaylistPrefix(id)) {
      try {
        res = s.remove(stripPlaylistPrefix(id));
      } catch (e2) {
        return false;
      }
    }
    return storeResultOk(res);
  }

  function getLocalPlaylistSongLookup() {
    var songs = localPlaylistSongs(getLocalLibraryPlaybackSelection());
    var entries = [];
    for (var i = 0; i < songs.length; i++) {
      var song = songs[i];
      if (!song) continue;
      entries.push([songKey(song), song]);
    }
    return new Map(entries);
  }

  /* -------------------------------------------------------- 选择态与面板刷新面 */

  function getLocalLibraryPlaybackSelection() {
    return normalizeLocalPlaylistKind(__foliaShim.playlistSelection || 'library');
  }

  function getLocalPlaybackPlaylistSourceName() {
    // 本仓无双曲池源选择 UI，SPEC §8 定的常量口径。
    return String(__foliaShim.sourceName || '本地曲库');
  }

  function setLocalPlaybackPlaylistSelection(kind) {
    __foliaShim.playlistSelection = normalizeLocalPlaylistKind(kind);
    return __foliaShim.playlistSelection;
  }

  function selectLocalPlaybackPlaylistSource(kind) {
    var normalized = normalizeLocalPlaylistKind(kind);
    if (normalized !== 'library' && normalized !== 'special-liked' && !localPlaylistById(normalized)) return false;
    __foliaShim.playlistSelection = normalized;
    refreshLocalPlaylistSurfaces('folia-source');
    return true;
  }

  function refreshLocalPlaylistSurfaces(reason) {
    var tag = String(reason || 'folia-shim');
    if (typeof safeShelfRebuild === 'function') {
      try {
        safeShelfRebuild(tag, true);
      } catch (e) {}
    }
    if (typeof safeRenderQueuePanel === 'function') {
      try {
        safeRenderQueuePanel(tag, { scrollCurrent: false });
      } catch (e2) {}
    }
  }

  /* -------------------------------------------------------------- 渲染环兜底闸 */

  function renderLoopState() {
    var state = window.__renderLoopState;
    if (!state || typeof state !== 'object') {
      state = { suspended: false, scheduled: 0 };
      window.__renderLoopState = state;
    }
    return state;
  }

  // 走 window 取，Task 4 的桥接核心会覆盖 window.isFoliaInterfaceActive。
  function foliaActive() {
    if (window.__foliaActive === true) return true;
    var probe = window.isFoliaInterfaceActive;
    return !!(typeof probe === 'function' && probe());
  }

  // reason 只喂诊断日志：参照库即单布尔，不做 reason 计数（SPEC §8）。
  function suspendMainRenderLoop(reason) {
    __foliaShim.lastReason = String(reason || '');
    if (typeof window.__foliaSuspendMainRenderLoop === 'function') {
      try {
        return !!window.__foliaSuspendMainRenderLoop(reason);
      } catch (e) {}
    }
    renderLoopState().suspended = true;
    return true;
  }

  function resumeMainRenderLoop(reason) {
    __foliaShim.lastReason = String(reason || '');
    if (typeof window.__foliaResumeMainRenderLoop === 'function') {
      try {
        return !!window.__foliaResumeMainRenderLoop(reason);
      } catch (e) {}
    }
    if (foliaActive()) return false;
    renderLoopState().suspended = false;
    return true;
  }

  /* --------------------------------------------------------------- 语言与文案 */

  function setUiLanguage(value) {
    var normalized = String(value || '') === 'en' ? 'en' : 'zh-CN';
    __foliaShim.uiLanguage = normalized;
    writeItem(UI_LANGUAGE_KEY, normalized);
    try {
      if (window.document && window.document.documentElement) window.document.documentElement.lang = normalized;
    } catch (e) {}
    return normalized;
  }

  function getFoliaUiLanguage() {
    var stored = readItem(UI_LANGUAGE_KEY);
    var normalized = stored === 'en' ? 'en' : 'zh-CN';
    __foliaShim.uiLanguage = normalized;
    return normalized;
  }

  // 本仓无 i18n 表：恒等返回中文串（SPEC §8）。
  function uiText(text) {
    return String(text == null ? '' : text);
  }

  /* ---------------------------------------------------------------- 队列与克隆 */

  function cloneSongList(songs) {
    if (!Array.isArray(songs)) return [];
    return songs.map(function (song) {
      if (typeof cloneSong === 'function') {
        try {
          return cloneSong(song);
        } catch (e) {
          return Object.assign({}, song);
        }
      }
      return song && typeof song === 'object' ? Object.assign({}, song) : song;
    });
  }

  function markQueueContentChanged() {
    __foliaShim.queueRevision = (__foliaShim.queueRevision || 1) + 1;
    if (typeof window.__stellaflixFoliaQueueDirty === 'function') {
      try {
        window.__stellaflixFoliaQueueDirty();
      } catch (e) {}
    }
  }

  // 宿主节流入口：优先 Task 4/6 的 __stellaflixScheduleProgressUi，回落 06-lyrics/04-progress-seek.js
  // 的 updatePlaybackProgressUi（现场取证：本仓暂无前者的声明）。
  function schedulePlaybackProgressUi(reason, force) {
    __foliaShim.lastProgressReason = String(reason || '');
    if (typeof window.__stellaflixScheduleProgressUi === 'function') {
      try {
        window.__stellaflixScheduleProgressUi(reason, force);
        return;
      } catch (e) {}
    }
    if (typeof updatePlaybackProgressUi === 'function') {
      try {
        updatePlaybackProgressUi();
      } catch (e2) {}
    }
  }

  function getShuffledPlayQueueArrays() {
    // 本仓 shuffleQueue() 是动作函数不是 getter；按 SPEC §8「适配层只读不重排」。
    var cached = window.__stellaflixShuffledQueueCache;
    if (cached && typeof cached === 'object') {
      return {
        current: songsFromList(cached.current),
        rest: songsFromList(cached.rest)
      };
    }
    var queue = typeof playQueue !== 'undefined' && Array.isArray(playQueue) ? playQueue : [];
    var index = typeof currentIdx !== 'undefined' ? Number(currentIdx) : -1;
    if (isFinite(index) && index >= 0 && index < queue.length) {
      return { current: [queue[index]], rest: queue.slice(0, index).concat(queue.slice(index + 1)) };
    }
    return { current: [], rest: queue.slice() };
  }

  /* ------------------------------------------------------ 持久化镜像（禁 no-op） */

  // 落盘通道现状（现场取证）：本仓没有「任意键 → 桌面用户档」的通用桥；
  // `desktopShellSettings` 只剩注释（R5 已把它迁挂 fx，见 10-shell/06-mini-player.js:3），
  // 唯一的磁盘桥 `desktopWindow.saveCurrentFxAutosave` 走的是 fx 白名单 schema
  // （02-visual/04-visual-settings-persistence.js:468-496），塞不进 folia 的任意偏好键。
  // 故这里做三件真实的事：写 localStorage、留 __backups 镜像、把镜像交给宿主提供的钩子。
  // 要把 Folia 两个偏好键真正写进磁盘用户档，需在 Task 4/6 扩 fx payload schema，属另行裁定。
  function flushFoliaBackups() {
    var mirror = window.__backups;
    if (!mirror || typeof mirror !== 'object') return;
    try {
      if (typeof window.__foliaMirrorUiState === 'function') window.__foliaMirrorUiState(mirror);
    } catch (e) {}
    try {
      var shell = window.desktopShellSettings;
      if (shell && typeof shell.setItem === 'function') {
        for (var key in mirror) {
          if (Object.prototype.hasOwnProperty.call(mirror, key)) shell.setItem(key, mirror[key]);
        }
      } else if (shell && typeof shell.save === 'function') {
        shell.save();
      }
    } catch (e2) {}
    try {
      if (typeof fx === 'object' && fx && typeof fx.scheduleAutosave === 'function') fx.scheduleAutosave();
      else if (typeof fx === 'object' && fx && typeof fx.persist === 'function') fx.persist();
    } catch (e3) {}
  }

  // SPEC §8：本仓吃过「端口跳变 → localStorage origin 变化 → 数据消失」的亏，此函数禁 no-op。
  function backupPersistentUiState(patch, opts) {
    if (!patch || typeof patch !== 'object') return;
    var mirror = window.__backups;
    if (!mirror || typeof mirror !== 'object') {
      mirror = {};
      window.__backups = mirror;
    }
    for (var key in patch) {
      if (!Object.prototype.hasOwnProperty.call(patch, key)) continue;
      var text = patch[key] == null ? '' : String(patch[key]);
      mirror[key] = text;
      writeItem(key, text);
    }
    if (opts && opts.immediate) {
      flushFoliaBackups();
      return;
    }
    if (__foliaBackupTimer && typeof clearTimeout === 'function') {
      try {
        clearTimeout(__foliaBackupTimer);
      } catch (e) {}
    }
    if (typeof setTimeout === 'function') {
      __foliaBackupTimer = setTimeout(flushFoliaBackups, BACKUP_FLUSH_MS);
    } else {
      flushFoliaBackups();
    }
  }

  // 本仓该符号的唯一声明（SPEC §8 隐患段：21-local-special-liked.js 的调用点因此不再 ReferenceError）。
  function setPersistentLocalStorageItem(key, value) {
    var name = String(key == null ? '' : key);
    if (!name) return;
    var text = value == null ? '' : String(value);
    writeItem(name, text);
    var patch = {};
    patch[name] = text;
    backupPersistentUiState(patch);
  }

  /* ------------------------------------------------------------------ 空实现群 */

  function releaseIdleGuideCanvasResources() {
    // 空实现：本仓视觉引导 10-17 已整套删除，无画布可释放。
  }

  function isFoliaInterfaceActive() {
    // 兜底 false；Task 4 的桥接核心会用真实 getter 覆盖 window.isFoliaInterfaceActive。
    return false;
  }

  function getFoliaWallpaperBoardEffect() {
    return !!(typeof fx === 'object' && fx && (fx.wallpaperMode || fx.desktopLyrics));
  }

  /* ------------------------------------------------ 28 个符号显式挂到 window（惯例） */

  window.suspendMainRenderLoop = suspendMainRenderLoop;
  window.resumeMainRenderLoop = resumeMainRenderLoop;
  window.setUiLanguage = setUiLanguage;
  window.getFoliaUiLanguage = getFoliaUiLanguage;
  window.uiText = uiText;
  window.cloneSongList = cloneSongList;
  window.markQueueContentChanged = markQueueContentChanged;
  window.schedulePlaybackProgressUi = schedulePlaybackProgressUi;
  window.selectLocalPlaybackPlaylistSource = selectLocalPlaybackPlaylistSource;
  window.setLocalPlaybackPlaylistSelection = setLocalPlaybackPlaylistSelection;
  window.refreshLocalPlaylistSurfaces = refreshLocalPlaylistSurfaces;
  window.backupPersistentUiState = backupPersistentUiState;
  window.setPersistentLocalStorageItem = setPersistentLocalStorageItem;
  window.readLocalPlaylists = readLocalPlaylists;
  window.writeLocalPlaylists = writeLocalPlaylists;
  window.localPlaylistById = localPlaylistById;
  window.localPlaylistSongs = localPlaylistSongs;
  window.renameLocalPlaylist = renameLocalPlaylist;
  window.deleteLocalPlaylist = deleteLocalPlaylist;
  window.getLocalPlaylistSongLookup = getLocalPlaylistSongLookup;
  window.normalizeLocalPlaylistKind = normalizeLocalPlaylistKind;
  window.releaseIdleGuideCanvasResources = releaseIdleGuideCanvasResources;
  window.isFoliaInterfaceActive = isFoliaInterfaceActive;
  window.getFoliaWallpaperBoardEffect = getFoliaWallpaperBoardEffect;
  window.getShuffledPlayQueueArrays = getShuffledPlayQueueArrays;
  window.getFoliaLocalLibrarySongs = getFoliaLocalLibrarySongs;
  window.getLocalPlaybackPlaylistSourceName = getLocalPlaybackPlaylistSourceName;
  window.getLocalLibraryPlaybackSelection = getLocalLibraryPlaybackSelection;
})();
