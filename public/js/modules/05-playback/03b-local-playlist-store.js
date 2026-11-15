/*!
 * 03b-local-playlist-store.js — 本地歌单持久化与 CRUD
 * 专用存储键 stellaflix-local-playlists；首次加载时从旧键 stellaflix-user-playlists
 * 迁移带 localUserPlaylist 标记的条目，绝不回写旧键（其中混有在线平台歌单）。
 */
(function () {
  'use strict';

  var STORE_KEY = 'stellaflix-local-playlists';
  var LEGACY_KEY = 'stellaflix-user-playlists';
  var NAME_MAX = 40;
  var MAX_SONGS = 1000;

  var playlists = null;

  // Batch 3 · 大型序列化取证（B3-3）：persist() 是整份歌单数组的 JSON.stringify，
  // 也是本模块最重的同步写。探针缺席时零开销；mark 进 perf.summary().topByTotal。
  function localPlaylistPerfBegin(name) {
    var probe = (typeof window !== 'undefined' && window.__stellaflixPerf) || null;
    if (!probe || typeof probe.begin !== 'function') return null;
    try { return probe.begin(name); } catch (e) { return null; }
  }

  function storage() {
    try {
      if (typeof localStorage !== 'undefined' && localStorage) return localStorage;
    } catch (e) { }
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
    return null;
  }

  function readKey(key) {
    var store = storage();
    if (!store) return null;
    try {
      var raw = store.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  function normalizeName(value) {
    return String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, NAME_MAX);
  }

  function makeId() {
    return 'local-pl-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }

  function songRef(song) {
    if (!song) return '';
    if (song.localKey) return 'lk:' + song.localKey;
    if (song.id) return 'id:' + song.id;
    var name = String(song.name || song.title || '');
    var artist = String(song.singer || song.artist || '');
    return (name || artist) ? ((name + '|' + artist).toLowerCase()) : '';
  }

  function sanitize(raw) {
    var pl = raw && typeof raw === 'object' ? raw : {};
    if (!pl.id) pl.id = makeId();
    pl.name = normalizeName(pl.name) || '本地歌单';
    pl.songs = Array.isArray(pl.songs) ? pl.songs.filter(function (s) { return s && typeof s === 'object'; }) : [];
    pl.trackCount = pl.songs.length;
    pl.localUserPlaylist = true;
    if (typeof pl.cover !== 'string') pl.cover = '';
    if (typeof pl.updatedAt !== 'number') pl.updatedAt = Date.now();
    return pl;
  }

  function persist() {
    var __fin = localPlaylistPerfBegin('playlist.persist');
    try {
    var store = storage();
    if (!store) return false;
    try {
      store.setItem(STORE_KEY, JSON.stringify(playlists || []));
      return true;
    } catch (e) {
      return false;
    }
    } finally {
      if (__fin) { try { __fin(); } catch (e) { } }
    }
  }

  function load(force) {
    if (playlists && !force) return playlists;
    var disk = readKey(STORE_KEY);
    if (Array.isArray(disk)) {
      playlists = disk.filter(function (pl) { return pl && typeof pl === 'object'; }).map(sanitize);
    } else {
      var legacy = readKey(LEGACY_KEY);
      playlists = (Array.isArray(legacy) ? legacy : [])
        .filter(function (pl) { return pl && pl.localUserPlaylist; })
        .map(sanitize);
      persist();
    }
    return playlists;
  }

  function findById(id) {
    load();
    id = String(id == null ? '' : id);
    for (var i = 0; i < playlists.length; i++) {
      if (String(playlists[i].id) === id) return playlists[i];
    }
    return null;
  }

  function findByName(name) {
    var wanted = normalizeName(name).toLowerCase();
    if (!wanted) return null;
    load();
    for (var i = 0; i < playlists.length; i++) {
      if (normalizeName(playlists[i].name).toLowerCase() === wanted) return playlists[i];
    }
    return null;
  }

  function userPlaylistsRef() {
    if (typeof window === 'undefined') return null;
    if (!Array.isArray(window.userPlaylists)) {
      try {
        if (typeof window.userPlaylists === 'undefined' || window.userPlaylists === null) window.userPlaylists = [];
        else return null;
      } catch (e) {
        return null;
      }
    }
    return window.userPlaylists;
  }

  function mirrorIntoUserPlaylists() {
    var target = userPlaylistsRef();
    load();
    if (!target) return;
    playlists.forEach(function (pl) {
      for (var i = 0; i < target.length; i++) {
        if (target[i] && String(target[i].id) === String(pl.id)) {
          if (target[i] !== pl && Number(target[i].updatedAt) > Number(pl.updatedAt)) {
            playlists[playlists.indexOf(pl)] = target[i];
          } else {
            target[i] = pl;
          }
          return;
        }
      }
      target.unshift(pl);
    });
    for (var j = 0; j < target.length; j++) {
      var entry = target[j];
      if (entry && entry.localUserPlaylist && playlists.indexOf(entry) === -1 && !findById(entry.id)) {
        playlists.push(sanitize(entry));
      }
    }
  }

  function unmirrorFromUserPlaylists(id) {
    var target = userPlaylistsRef();
    if (!target) return;
    id = String(id);
    for (var i = target.length - 1; i >= 0; i--) {
      if (target[i] && target[i].localUserPlaylist && String(target[i].id) === id) target.splice(i, 1);
    }
  }

  function create(name) {
    var clean = normalizeName(name);
    if (!clean) return { ok: false, error: 'PLAYLIST_NAME_REQUIRED', message: '请提供歌单名称' };
    var existing = findByName(clean);
    if (existing) return { ok: true, created: false, playlist: existing };
    var pl = sanitize({ id: makeId(), name: clean, songs: [], cover: '', creator: '本地歌单', createdAt: Date.now(), updatedAt: Date.now() });
    load();
    playlists.unshift(pl);
    if (!persist()) {
      playlists = playlists.filter(function (item) { return item !== pl; });
      return { ok: false, error: 'PLAYLIST_SAVE_FAILED', message: '本地歌单保存失败' };
    }
    mirrorIntoUserPlaylists();
    return { ok: true, created: true, playlist: pl };
  }

  function rename(id, name) {
    var pl = findById(id);
    if (!pl) return { ok: false, error: 'PLAYLIST_NOT_FOUND', message: '没有找到该歌单' };
    var clean = normalizeName(name);
    if (!clean) return { ok: false, error: 'PLAYLIST_NAME_REQUIRED', message: '请提供歌单名称' };
    var clash = findByName(clean);
    if (clash && clash !== pl) return { ok: false, error: 'PLAYLIST_NAME_EXISTS', message: '已有同名歌单：' + clean };
    pl.name = clean;
    pl.updatedAt = Date.now();
    if (!persist()) return { ok: false, error: 'PLAYLIST_SAVE_FAILED', message: '本地歌单保存失败' };
    mirrorIntoUserPlaylists();
    return { ok: true, playlist: pl };
  }

  function remove(id) {
    var pl = findById(id);
    if (!pl) return { ok: false, error: 'PLAYLIST_NOT_FOUND', message: '没有找到该歌单' };
    playlists = playlists.filter(function (item) { return item !== pl; });
    if (!persist()) return { ok: false, error: 'PLAYLIST_SAVE_FAILED', message: '本地歌单保存失败' };
    unmirrorFromUserPlaylists(pl.id);
    return { ok: true, playlist: pl };
  }

  function addSong(id, song) {
    var pl = findById(id);
    if (!pl) return { ok: false, error: 'PLAYLIST_NOT_FOUND', message: '没有找到该歌单' };
    if (!song || typeof song !== 'object') return { ok: false, error: 'NO_SONG', message: '没有可以收藏的歌曲' };
    pl.songs = Array.isArray(pl.songs) ? pl.songs : [];
    var ref = songRef(song);
    if (!ref) return { ok: false, error: 'SONG_IDENTITY_MISSING', message: '歌曲缺少标识' };
    for (var i = 0; i < pl.songs.length; i++) {
      if (songRef(pl.songs[i]) === ref) return { ok: true, added: 0, duplicate: true, playlist: pl };
    }
    if (pl.songs.length >= MAX_SONGS) return { ok: false, error: 'PLAYLIST_LIMIT_REACHED', message: '单个歌单最多 ' + MAX_SONGS + ' 首歌曲' };
    var stored;
    try {
      stored = typeof window.cloneSong === 'function' ? window.cloneSong(song) : JSON.parse(JSON.stringify(song));
    } catch (e) {
      stored = Object.assign({}, song);
    }
    pl.songs.unshift(stored);
    pl.trackCount = pl.songs.length;
    if (!pl.cover) pl.cover = stored.cover || stored.picUrl || '';
    pl.updatedAt = Date.now();
    if (!persist()) {
      pl.songs.shift();
      pl.trackCount = pl.songs.length;
      return { ok: false, error: 'PLAYLIST_SAVE_FAILED', message: '本地歌单保存失败' };
    }
    return { ok: true, added: 1, duplicate: false, playlist: pl };
  }

  function removeSong(id, ref) {
    var pl = findById(id);
    if (!pl) return { ok: false, error: 'PLAYLIST_NOT_FOUND', message: '没有找到该歌单' };
    pl.songs = Array.isArray(pl.songs) ? pl.songs : [];
    var wanted = String(ref == null ? '' : ref);
    if (!wanted) return { ok: false, error: 'SONG_REF_MISSING', message: '缺少歌曲标识' };
    var removed = null;
    pl.songs = pl.songs.filter(function (song) {
      if (removed) return true;
      var matches = song && (song.localKey === wanted || songRef(song) === wanted || songRef(song) === 'lk:' + wanted);
      if (matches) {
        removed = song;
        return false;
      }
      return true;
    });
    if (!removed) return { ok: false, error: 'SONG_NOT_IN_PLAYLIST', message: '歌单里没有这首歌' };
    pl.trackCount = pl.songs.length;
    pl.updatedAt = Date.now();
    persist();
    return { ok: true, playlist: pl, removed: removed };
  }

  // 整体保序替换入口（Folia 桥 Task 5d 取证补）：
  //   动机 —— addSong 是 unshift 语义、removeSong 只删不改序，二者组合表达不了「调用方给定的这套顺序」；
  //   参照库 folia-host.js:726+ 的 setPlaylistTracks 要求「拖完的顺序原样落盘、原样读回」，
  //   适配层原先只能 diff 写回（顺序不可控，Task 2 裁定 parked 的同一个缺口）。
  //   语义与 addSong/removeSong 逐条对齐，不动既有链路：同一个 playlists 数组与同一批活对象身份
  //   （06-track-detail-lyrics-actions.js:1684 一类按对象取用的消费方不受影响）、trackCount 重算、
  //   updatedAt 盖章、persist() 落盘且失败回滚；userPlaylists 镜像仍只由 save() 承担（:274），此处不偷做。
  //   去重按 songRef（与 addSong 的重复判定同一把尺），空数组＝清空歌单（合法的「全删」）。
  function replaceSongs(id, songs) {
    var pl = findById(id);
    if (!pl) return { ok: false, error: 'PLAYLIST_NOT_FOUND', message: '没有找到该歌单' };
    if (!Array.isArray(songs)) return { ok: false, error: 'NO_SONGS', message: '没有可以写入的歌曲列表' };
    var next = [];
    var seen = Object.create(null);
    for (var i = 0; i < songs.length; i++) {
      var song = songs[i];
      if (!song || typeof song !== 'object') continue;
      var ref = songRef(song);
      if (!ref || seen[ref]) continue;
      seen[ref] = true;
      var stored;
      try {
        stored = typeof window.cloneSong === 'function' ? window.cloneSong(song) : JSON.parse(JSON.stringify(song));
      } catch (e) {
        stored = Object.assign({}, song);
      }
      next.push(stored);
    }
    if (next.length > MAX_SONGS) return { ok: false, error: 'PLAYLIST_LIMIT_REACHED', message: '单个歌单最多 ' + MAX_SONGS + ' 首歌曲' };
    var previousSongs = Array.isArray(pl.songs) ? pl.songs : [];
    var previousCount = pl.trackCount;
    var previousCover = pl.cover;
    var previousUpdatedAt = pl.updatedAt;
    pl.songs = next;
    pl.trackCount = next.length;
    if (!pl.cover) pl.cover = next.length ? (next[0].cover || next[0].picUrl || '') : '';
    pl.updatedAt = Date.now();
    if (!persist()) {
      pl.songs = previousSongs;
      pl.trackCount = previousCount;
      pl.cover = previousCover;
      pl.updatedAt = previousUpdatedAt;
      return { ok: false, error: 'PLAYLIST_SAVE_FAILED', message: '本地歌单保存失败' };
    }
    return { ok: true, replaced: true, count: next.length, playlist: pl };
  }

  function resolveSongs(idOrPlaylist, library) {
    var pl = (idOrPlaylist && typeof idOrPlaylist === 'object') ? idOrPlaylist : findById(idOrPlaylist);
    var stored = pl && Array.isArray(pl.songs) ? pl.songs : [];
    var byKey = Object.create(null);
    (Array.isArray(library) ? library : []).forEach(function (track) {
      if (track && track.localKey) byKey[track.localKey] = track;
    });
    var songs = [];
    var missingCount = 0;
    stored.forEach(function (song) {
      if (!song) return;
      if (song.localKey) {
        var fresh = byKey[song.localKey];
        if (fresh) songs.push(fresh);
        else missingCount++;
        return;
      }
      songs.push(song);
    });
    return { songs: songs, missingCount: missingCount };
  }

  function list() {
    load();
    return playlists.slice();
  }

  function save() {
    load();
    mirrorIntoUserPlaylists();
    return persist();
  }

  window.localPlaylistStore = {
    STORE_KEY: STORE_KEY,
    LEGACY_KEY: LEGACY_KEY,
    list: list,
    get: findById,
    create: create,
    rename: rename,
    remove: remove,
    addSong: addSong,
    removeSong: removeSong,
    replaceSongs: replaceSongs,
    resolveSongs: resolveSongs,
    songRef: songRef,
    save: save,
    load: load,
  };

  window.localPlaylistSongKey = function (song) {
    if (!song) return '';
    if (song.localKey) return song.localKey;
    if (song.id) return String(song.id);
    return String(song.name || song.title || '') + '|' + String(song.singer || song.artist || '');
  };

  // 覆盖 agent-adapter.js 的降级桩：AI 助手与 UI 共用同一份存储
  window.ensureLocalUserPlaylistsLoaded = function (force) {
    load(!!force);
    mirrorIntoUserPlaylists();
    return { ok: true, loaded: playlists.length };
  };

  window.saveLocalUserPlaylists = function () {
    return save();
  };
})();
