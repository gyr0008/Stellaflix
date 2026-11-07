/*!
 * 12-folia/00-folia-host-shims.js — Folia 桥接的宿主符号适配层（SPEC §8，28 个符号唯一声明处）。
 * 参照库 2.5.1 public/folia-host.js 经 global[name] 动态调用宿主函数；本仓缺 28 个，
 * 全部在此补齐。修复轮 1/5（评审裁定 C3）追加 5 个「参照库原名原形状」直读导出：
 * uiLanguage / localLibraryPlaybackSelection（按值，getter）、localPlaybackPlaylistSourceName(id)
 * （函数，收一个 id 形参）、shuffledPlayQueueArrays（真 WeakSet）、wallpaperBoardEffect
 * （MA-2 起为真适配器：setPaused 委派背景板暂停通道，不再是 null）。
 * 别家模块的既有裸读缺陷（localLibrarySongs / setPersistentLocalStorageItem）
 * 不得在这里重复：曲池一律走 getFoliaLocalLibrarySongs()。
 * Task 5a 追加消费面两个（setPlayMode / createLocalPlaylist）：参照桥 call('name' 44 个消费名里
 * 本仓唯二「只有读方、无全局声明处」者（agent-music-tools.js 的同名实现是 IIFE 私有，不是 window 属性，
 * 且该文件属另一功能链不许动）；语义镜像参照 app.js:29250/:22163，刷面/落盘走本仓既有链路。
 * Task 5b 追加消费面两个（addSongToLocalPlaylist / removeSongFromLocalPlaylist）：folia-host.js:722 第一实参是
 * 三元 `method === 'addToPlaylist' ? 'addSongToLocalPlaylist' : 'removeSongFromLocalPlaylist'`，老「字面量跟 call(」
 * 扫法整条漏看，真名实为 46（见 tests/folia-bridge-call-surface.test.js 全实参扫描）。语义镜像参照 app.js:22208/:22218
 * 的 (id, song) 形参序与 boolean 返回：查单→拒非本地/缺输入→改活对象 songRefs→盖 updatedAt→writeLocalPlaylists(readLocalPlaylists()) 落盘。
 * 已知局限：无 —— writeLocalPlaylists 走 store 的整体保序入口 replaceSongs（Task 5d 补，03b-local-playlist-store.js）；
 * 该入口缺席时才退回 diff 写回（addSong 的 unshift 语义不保序，裁剪页/别家桩路径）。
 * 依赖（模块拼接后同全局作用域）：localPlaylistStore、getLocalLibraryTracks、getLocalLibraryStats、
 * readSpecialLikedSongRefs、writeSpecialLikedSongRefs、specialLikedSongKey、shuffleQueue、
 * safeRenderQueuePanel、safeShelfRebuild、playQueue、currentIdx、fx，
 * 以及 Task 5a 起的 playMode（01-perf-render-state.js:24）、updatePlayModeButton、playModeLabel、
 * reorderQueueForShufflePlaybackOrder、showToast（14-player-controls.js / 09-idle-toast-libraries.js）
 * 与 window.savePlaybackSession（agent-adapter.js:422）。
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
  // 13-local-library-engine.js:131-138 恒返数组但每次都 `var all=[]` 新建；参照库
  // folia-host.js:106/232/250 却把数组「身份」当哨兵（pending.librarySource !== global.localLibrarySongs）。
  // 每次新建 → 身份永不相等 → syncRevisions 每轮 libraryRevision++、:251 去重判定恒真、tracksChanged 增量事件全丢。
  // 裁定修法（不是给 window.localLibrarySongs 建模——SPEC §8 明文禁裸读）：按曲库 revision 做快照缓存，
  // 同一 revision 内多次调用返回同一数组引用（revision 定义上只在曲库增删时递增，见 13-local-library-engine.js:145-157）。
  var __foliaLibrarySnapshot = null;
  var __foliaLibrarySnapshotRevision = null;

  function getFoliaLocalLibrarySongs() {
    if (typeof getLocalLibraryTracks !== 'function') return [];
    var tracks = getLocalLibraryTracks();
    if (!Array.isArray(tracks)) tracks = [];
    var revision = null;
    try {
      if (typeof getLocalLibraryStats === 'function') {
        var stats = getLocalLibraryStats();
        if (stats && typeof stats.revision === 'number' && isFinite(stats.revision)) revision = stats.revision;
      }
    } catch (e) {
      revision = null;
    }
    if (revision === null) {
      // revision 取不到（宿主统计缺失/抛错）：退回「每次新建」，宁可信多一次 revision 抖动，
      // 不吃陈旧快照——裁剪页/测试工装路径才走到这里，浏览器真实路径恒有 getLocalLibraryStats。
      return tracks;
    }
    if (!__foliaLibrarySnapshot || __foliaLibrarySnapshotRevision !== revision) {
      __foliaLibrarySnapshot = tracks;
      __foliaLibrarySnapshotRevision = revision;
    }
    return __foliaLibrarySnapshot;
  }

  /* -------------------------------------------------------------- 歌单七个 shim */

  function normalizeLocalPlaylistKind(kind) {
    var value = String(kind == null ? '' : kind).trim();
    if (!value) return 'library';
    if (value === 'library' || value === 'special-liked') return value;
    // 裸 id ↔ `local-playlist:` 前缀形态互认（参照库 folia-host.js:122 靠前缀判定用户歌单，
    // 本仓 store id 是不带前缀的 `local-pl-…`）。旧实现的「剥离后回填」是恒等死代码，已废。
    if (value.indexOf(PLAYLIST_PREFIX) === 0) return value;
    if (localPlaylistById(value)) return PLAYLIST_PREFIX + value;
    return value;
  }

  // B1（Task 5e）：宿主 `projectPlaylist`（01-folia-host.js:272-274）只数 `songRefs`，
  // `editablePlaylist`/`switchPlaylist`（:596/:619）又只认 `local-playlist:` 前缀 id。
  // 参照 app.js:22045-22085 的 readLocalPlaylists 交的是**桥接形状**：
  //   { id:'local-playlist:'+raw, name, createdAt, updatedAt, songRefs:[{key,path,name,artist}] }。
  // 交裸 store 条目 → count 恒 0、切单/加歌/改名/删除全被前缀闸挡死。
  // 注：活对象上已存在的 songRefs（桥接核心 setPlaylistTracks/本层 add/remove 写入）优先保留，
  // 否则宿主 :745 的「改 live.songRefs → writeLocalPlaylists(readLocalPlaylists())」会把那次编辑吃掉。
  function bridgeSongRef(song) {
    if (!song || typeof song !== 'object') return null;
    var ref = null;
    if (typeof specialLikedSongRef === 'function') {
      try {
        ref = specialLikedSongRef(song);
      } catch (e) {
        ref = null;
      }
    }
    var key = canonicalRefKey(ref && ref.key ? ref.key : songKey(song));
    if (!key) return null;
    return {
      key: key,
      path: String((ref && ref.path) || song.localFilePathAbsolute || song.localPath || ''),
      name: String((ref && ref.name) || song.name || song.title || ''),
      artist: String((ref && ref.artist) || song.artist || song.albumArtist || '')
    };
  }

  // 桥接形状（参照 app.js:22045-22058）：id 必带 `local-playlist:` 前缀、成员以 songRefs 呈现。
  // listPlaylists 与 createPlaylist 两条出口共用它——否则产物拿新建单返回的裸 id 回灌 addToPlaylist，
  // 必被 host 的前缀闸（editablePlaylist/switchPlaylist）判 READ_ONLY / NOT_FOUND。
  function bridgePlaylist(entry) {
    var refs;
    if (Array.isArray(entry.songRefs)) {
      refs = entry.songRefs;
    } else {
      refs = [];
      var songs = Array.isArray(entry.songs) ? entry.songs : [];
      for (var j = 0; j < songs.length; j++) {
        var ref = bridgeSongRef(songs[j]);
        if (ref) refs.push(ref);
      }
    }
    return {
      id: PLAYLIST_PREFIX + stripPlaylistPrefix(entry.id),
      name: String(entry.name == null ? '' : entry.name),
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
      songRefs: refs
    };
  }

  function readLocalPlaylists() {
    var s = store();
    if (!s || typeof s.list !== 'function') return [];
    var list = songsFromList(s.list());
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var entry = list[i];
      if (!entry || typeof entry !== 'object') continue;
      out.push(bridgePlaylist(entry));
    }
    return out;
  }

  function songsFromList(list) {
    return Array.isArray(list) ? list : [];
  }

  // I5：参照库 folia-host.js:735-736 的模式是「取出歌单活对象 → 改 songRefs → writeLocalPlaylists(readLocalPlaylists())」，
  // 整体入参不得丢弃。本仓 store 读路径认 pl.songs（03b:249），写路径两档：
  //   · 有整体保序入口 replaceSongs（Task 5d 在 03b 补的）→ 按目标 refs 的**顺序**整体替换；
  //   · 没有（裁剪页/别家实现的桩）→ 退回 diff：缺的 removeSong、多的 addSong（addSong 是 unshift 语义，成员能往返、顺序不能），
  //     最后 save 落盘。
  // M3（Task 5e）：ref key 必须统一到 specialLikedSongKey 规范空间。三套空间实际并存：
  //   · 桥接协议侧 specialLikedSongKey → `local-key:<localKey>`（21-local-special-liked.js:32-38），
  //     folia-host.js:745 写进 list.songRefs 的正是它；
  //   · store 侧 songRef → `lk:<localKey>`（03b-local-playlist-store.js:43-47）；
  //   · 历史/手写路径给裸 localKey。
  // 不归一：desired=`local-key:…` vs current=裸 → 逐位全不等 → 全删全加（顺序反转），之后
  // remove 静默 false、add 误报 1。这里把三者收成同一个 key。
  function canonicalRefKey(value) {
    var key = String(value == null ? '' : value);
    if (!key) return '';
    if (key.indexOf('local-key:') === 0 || key.indexOf('local-path:') === 0
      || key.indexOf('local-meta:') === 0 || key.indexOf('online:') === 0) return key;
    if (key.indexOf('lk:') === 0) key = key.slice(3);
    return 'local-key:' + key;
  }

  // 规范 key → store 认的引用形态（removeSong 的 wanted：song.localKey / songRef / 'lk:'+localKey）。
  function storeRefFromKey(key) {
    var k = String(key == null ? '' : key);
    if (k.indexOf('local-key:') === 0) return k.slice('local-key:'.length);
    if (k.indexOf('lk:') === 0) return k.slice(3);
    return k;
  }

  function entryRefKeys(list) {
    var keys = [];
    if (!Array.isArray(list)) return keys;
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      if (item == null) continue;
      var key = '';
      if (typeof item === 'string') key = canonicalRefKey(item);
      else if (typeof item === 'object') {
        // 引用对象（{key,path,name,artist}）按 key；活 song 对象按 specialLikedSongKey（经 songKey 兜底）。
        var raw = item.localKey || item.specialLikedSongKey || item.key || songKey(item);
        key = canonicalRefKey(raw);
        if (!key) {
          var s = store();
          if (s && typeof s.songRef === 'function') {
            try {
              key = canonicalRefKey(s.songRef(item));
            } catch (e) {
              key = '';
            }
          }
        }
      }
      if (key && keys.indexOf(key) < 0) keys.push(key);
    }
    return keys;
  }

  // 成员与顺序**逐一**相等才算一致（顺序不等必须写回，这正是保序入口的存在理由）。
  function sameRefOrder(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  // M3：规范 key 解析回活 song。三种兜底身份都要认（21-local-special-liked.js:32-38 的三级空间），
  // 解析不到时交一个能落盘的占位对象（localKey 回 store 空间，path/meta 各自归位）。
  function findLibrarySongByRefKey(key) {
    var k = String(key == null ? '' : key);
    if (!k) return null;
    var bare = k.indexOf('local-key:') === 0 ? k.slice('local-key:'.length)
      : (k.indexOf('lk:') === 0 ? k.slice(3) : '');
    var path = k.indexOf('local-path:') === 0 ? k.slice('local-path:'.length) : '';
    var meta = k.indexOf('local-meta:') === 0 ? k.slice('local-meta:'.length) : '';
    var songs = getFoliaLocalLibrarySongs();
    for (var i = 0; i < songs.length; i++) {
      var song = songs[i];
      if (!song) continue;
      if (songKey(song) === k) return song;
      if (bare && String(song.localKey || '') === bare) return song;
      if (path && String(song.localFilePathAbsolute || song.localPath || '') === path) return song;
      if (meta) {
        var pair = String(song.name || song.title || '') + '|' + String(song.artist || song.albumArtist || '');
        if (pair === meta) return song;
      }
    }
    return null;
  }

  // BL-1（Task 5f）：成员解析**只许**用这两个来源，绝不再造占位对象。
  // 本地曲池只有扫到的文件（04-shelf/13-local-library-engine.js:131 逐根拼接），而用户歌单里合法地
  // 存在池外成员：导入歌单带来的在线歌（21-local-special-liked.js:40-41 的 `online:` 身份）、
  // 只按 path/meta 认人的旧条目、以及此刻未扫到或已移走的本地歌。它们的完整对象只在 store 手里，
  // 一旦被 `{localFilePathAbsolute:'d:/…'}`、`{localKey:'online:…'}` 这类壳覆写，
  // 名字/封面/时长全丢（path 还被小写归一改掉身份），persist 成功后不可回退。
  function storedMemberByRefKey(playlist, key) {
    var list = (playlist && Array.isArray(playlist.songs)) ? playlist.songs : [];
    for (var i = 0; i < list.length; i++) {
      if (list[i] && entryRefKeys([list[i]])[0] === key) return list[i];
    }
    return null;
  }

  // 曲池优先（拿到的是刚扫到的新鲜对象），池外再取 store 自己那份（身份与字段都不动）。
  function resolveMemberSong(playlist, key) {
    return findLibrarySongByRefKey(key) || storedMemberByRefKey(playlist, key);
  }

  // 桥接侧的错误会被 host :777 用 error.code 映射成 response 的错误码，所以这里必须带 code。
  function playlistWriteError(code, message) {
    var err = new Error(message);
    err.code = code;
    return err;
  }

  function storeCallFailure(res) {
    if (res === false) return playlistWriteError('PLAYLIST_WRITE_REJECTED', '本地歌单写入被拒');
    if (res && typeof res === 'object' && res.ok === false) {
      return playlistWriteError(String(res.error || 'PLAYLIST_WRITE_REJECTED'), String(res.message || '本地歌单写入被拒'));
    }
    return null;
  }

  function runStoreCall(fn, args) {
    if (typeof fn !== 'function') return null;
    var s = store();
    try {
      return fn.apply(s, args);
    } catch (e) {
      return { ok: false, error: 'PLAYLIST_WRITE_THREW', message: String((e && e.message) || e) };
    }
  }

  // 写回成功后清掉活对象上的临时 songRefs：读路径据此从 songs 重新派生（否则 03b 外部增删后这里会拿旧账）。
  function clearBridgeRefs(playlist) {
    if (!playlist) return;
    try {
      delete playlist.songRefs;
    } catch (e) {}
  }

  // M1（Task 5e）：真实写入体。所有落盘路径最终都汇到这里，**绝不再回调 window.writeLocalPlaylists**
  //（宿主 wrapper :869 以 original.apply 回调本函数，内部再走 window 会自递归）。
  // Task 5f 起改成「先整批校验、再落盘」：任一成员解析不到就整笔不写（宁可不改，也不写坏），
  // store 入口回 {ok:false} 时把错误码如实上抛（桥端会看到失败，不再假报成功）。
  function applyPlaylists(source) {
    var s = store();
    if (!s) return;
    var plans = [];
    if (Array.isArray(source)) {
      for (var i = 0; i < source.length; i++) {
        var entry = source[i];
        if (!entry || typeof entry !== 'object') continue;
        var playlist = localPlaylistById(entry.id);
        if (!playlist) continue;
        var desired = entryRefKeys(Array.isArray(entry.songRefs) ? entry.songRefs : entry.songs);
        var current = entryRefKeys(playlist.songs);
        var k;
        var found;
        // 成员与顺序都已一致时幂等跳过：不空盖 updatedAt、不空落盘。
        if (sameRefOrder(desired, current)) {
          clearBridgeRefs(playlist);
          continue;
        }
        // Task 5d：本仓 store 有「整体保序替换」入口（03b-local-playlist-store.js 的 replaceSongs）时优先走它。
        // 下面的 diff 写回受 addSong 的 unshift 语义所限，成员能往返、**顺序**不能（Task 2 裁定 parked 的缺口，
        // 参照库 folia-host.js:726+ 的 setPlaylistTracks 要的正是精确顺序往返）；store 不带该入口时
        //（裁剪页/别家实现的桩）仍退回 diff，不比原来更坏。
        if (typeof s.replaceSongs === 'function') {
          var ordered = [];
          for (k = 0; k < desired.length; k++) {
            found = resolveMemberSong(playlist, desired[k]);
            if (!found) {
              throw playlistWriteError('TRACK_UNRESOLVED', '歌曲身份无法解析，歌单未修改：' + desired[k]);
            }
            ordered.push(found);
          }
          plans.push({ playlist: playlist, kind: 'replace', ordered: ordered });
          continue;
        }
        var removes = [];
        var adds = [];
        for (k = 0; k < current.length; k++) {
          if (desired.indexOf(current[k]) < 0) removes.push(current[k]);
        }
        for (k = 0; k < desired.length; k++) {
          if (current.indexOf(desired[k]) >= 0) continue;
          found = resolveMemberSong(playlist, desired[k]);
          if (!found) {
            throw playlistWriteError('TRACK_UNRESOLVED', '歌曲身份无法解析，歌单未修改：' + desired[k]);
          }
          adds.push(found);
        }
        plans.push({ playlist: playlist, kind: 'diff', removes: removes, adds: adds });
      }
    }
    var wrote = false;
    var failure = null;
    for (i = 0; i < plans.length; i++) {
      var plan = plans[i];
      if (plan.kind === 'replace') {
        failure = failure || storeCallFailure(runStoreCall(s.replaceSongs, [plan.playlist.id, plan.ordered]));
        wrote = true;
      } else {
        // diff 档只在入口真的存在时才算「写过」：别家 store 缺 addSong/removeSong 时这里一个字节都没动，
        // 不该反过来补一次全盘 save。
        if (typeof s.removeSong === 'function') {
          for (k = 0; k < plan.removes.length; k++) {
            // 已经不在单里视作幂等成功（diff 的本意就是「按目标集合抹平」）。
            var removed = runStoreCall(s.removeSong, [plan.playlist.id, storeRefFromKey(plan.removes[k])]);
            if (removed && typeof removed === 'object' && removed.error === 'SONG_NOT_IN_PLAYLIST') continue;
            failure = failure || storeCallFailure(removed);
          }
          wrote = wrote || plan.removes.length > 0;
        }
        if (typeof s.addSong === 'function') {
          for (k = 0; k < plan.adds.length; k++) {
            failure = failure || storeCallFailure(runStoreCall(s.addSong, [plan.playlist.id, plan.adds[k]]));
          }
          wrote = wrote || plan.adds.length > 0;
        }
      }
      clearBridgeRefs(plan.playlist);
    }
    // MI-4：镜像（userPlaylists）只由 save() 承担，但 store 各入口内部已各自 persist 一次，
    // 所以这里只在真写过时补一次，幂等跳过的路径不再空盖全盘。
    if (wrote && typeof s.save === 'function') {
      try {
        s.save();
      } catch (e4) {}
    }
    if (failure) throw failure;
  }

  // 对外入口（window.writeLocalPlaylists = 本函数）：宿主可替换它，替换后只影响「外部调用方」那条路。
  function writeLocalPlaylists(source) {
    return applyPlaylists(source);
  }

  // M1：适配层内部（create/rename/delete/add/remove）落盘一律经 window 上的入口，
  // 否则宿主 :869 包在 window.writeLocalPlaylists 上的 wrapper 收不到 → libraryRevision 不涨、
  // playlistMembership 不清 → 加歌后 Folia 歌单视图仍旧内容。window 缺席/等于自身时直接写。
  function commitLocalPlaylists(source) {
    var fn = null;
    try {
      fn = window && typeof window.writeLocalPlaylists === 'function' ? window.writeLocalPlaylists : null;
    } catch (e) {
      fn = null;
    }
    if (!fn || fn === writeLocalPlaylists) return applyPlaylists(source);
    try {
      return fn(source);
    } catch (e2) {
      return applyPlaylists(source);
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
        // C2：真实签名是 resolveSongs(idOrPlaylist, library)（03b-local-playlist-store.js:247）。
        // 不传 library 时凡带 localKey 的条目走不到 fresh 命中 → missingCount++ 被丢弃 → 用户歌单恒空。
        return songsFromResolve(s.resolveSongs(playlist, getFoliaLocalLibrarySongs()));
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
    if (!storeResultOk(res)) return false;
    // M1：改名成功后同样走一遍落盘入口（宿主 wrapper 才会 libraryRevision++ / 清成员缓存）。
    commitLocalPlaylists(readLocalPlaylists());
    return true;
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
    if (!storeResultOk(res)) return false;
    // M1：删单后同样走一遍落盘入口（宿主 wrapper 才会 libraryRevision++ / 清成员缓存）。
    commitLocalPlaylists(readLocalPlaylists());
    return true;
  }

  // C1：参照库三处消费都是 `lookup.byKey[id]`（folia-host.js:139/226/249），不是 Map.get。
  // 返回 Map 会让 Folia 墙上点歌整条命令面 findSong 拿不到歌 → TRACK_NOT_FOUND。
  function getLocalPlaylistSongLookup() {
    var songs = localPlaylistSongs(getLocalLibraryPlaybackSelection());
    var byKey = Object.create(null);
    for (var i = 0; i < songs.length; i++) {
      var song = songs[i];
      if (!song) continue;
      var key = songKey(song);
      if (key) byKey[key] = song;
      // M3 兼容档：规范空间是 specialLikedSongKey（`local-key:…`），裸 localKey 作为别名保留 ——
      // 旧调用方/测试仍按裸 key 点歌（findSong 走 lookup.byKey[id]），别把这条既有入口弄丢。
      if (song.localKey && String(song.localKey) !== key) byKey[String(song.localKey)] = song;
    }
    return { byKey: byKey };
  }

  /* -------------------------------------------------------- 选择态与面板刷新面 */

  function getLocalLibraryPlaybackSelection() {
    return normalizeLocalPlaylistKind(__foliaShim.playlistSelection || 'library');
  }

  // C3.3：参照库 folia-host.js:123 是 `typeof === 'function'` 后带一个 id 形参调用，故名不带 get 前缀、签名收 id。
  // m5（Task 5e）：T2 期「本仓无双曲池源选择 UI」的裁定已过期 —— T4/T5 起 Folia 能 switchPlaylist 到用户歌单，
  // 播放时源名必须是该歌单 name（参照 app.js:22268-22276），不再恒回「本地曲库」。
  function localPlaybackPlaylistSourceName(id) {
    var normalized = normalizeLocalPlaylistKind(id);
    if (normalized === 'special-liked') return '收藏';
    if (normalized.indexOf(PLAYLIST_PREFIX) === 0) {
      var playlist = localPlaylistById(normalized);
      if (playlist && playlist.name) return String(playlist.name);
      return __foliaShim.sourceName;
    }
    return __foliaShim.sourceName;
  }

  function getLocalPlaybackPlaylistSourceName() {
    return localPlaybackPlaylistSourceName(getLocalLibraryPlaybackSelection());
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
      } catch (e) {
        // Task3 结转裁定：真闸抛错时渲染环状态未知，回 false（回 true 等于向挂载层谎报「已恢复」，
        // 而环其实已经死了）。suspend 侧不在此列——真闸第一句就置挂起位，抛错回 true 是诚实的。
        return false;
      }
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
    // 本仓 shuffleQueue() 是动作函数不是 getter；按 SPEC §8「适配层只读不重排」：
    // 只读洗牌产物缓存；无缓存时当前队列原样返回，绝不按 currentIdx 自行重排（旧回退分支违令，已修）。
    var cached = window.__stellaflixShuffledQueueCache;
    if (cached && typeof cached === 'object') {
      return {
        current: songsFromList(cached.current),
        rest: songsFromList(cached.rest)
      };
    }
    var queue = typeof playQueue !== 'undefined' && Array.isArray(playQueue) ? playQueue : [];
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

  /* ------------------------------------------------ 播放模式（Task 5a 消费面补洞） */

  // 消费点：参照 folia-host.js:692-693 `call('setPlayMode', params.mode, { toast: false })`——两形参，
  // 第二形参 {toast:false} 必须 honored（桥接层自己出提示，宿主不许补刀）。参照 app.js:29250 的语义在此镜像。
  // 本仓 playMode 是 00-state/01-perf-render-state.js:24 的模块顶层 var（拼接后同为 window 属性，
  // agent-adapter.js:144 的降级分支即按 window.playMode 读写，故这里统一走 window.playMode 保证全局可见）。
  // 刷面走 05-playback/14-player-controls.js:703 updatePlayModeButton(changed)（chip/btn dataset·title·aria·icon 全刷）。
  // 进 shuffle 的重排沿用本仓既有 cyclePlayMode 动作（14-player-controls.js:741-742 的
  // reorderQueueForShufflePlaybackOrder(currentIdx,{reason:'play-mode-shuffle'})，其内部 :625 经 saveLastPlaybackSnapshot 落队列快照）。
  // 持久化：本仓无 playMode 自动存档（09-queue-snapshot-autoplay.js:39 快照 payload 不含 playMode、全仓无 play-mode 存档键），
  // 唯一把 window.playMode 写盘的桥是 agent-adapter.js:422 window.savePlaybackSession（键 'stellaflix-playback-session'）——
  // 参照 app.js:29258 的 setPlayMode 也恰恰调 savePlaybackSession(true)，故先置位、后落盘，两侧对齐。
  function setPlayMode(mode, opts) {
    var options = opts || {};
    var value = String(mode == null ? '' : mode);
    // 参照 app.js:29253 /^(loop|shuffle|single)$/：非法模式（含 agent 侧的 'heart'）一律直接返回，不动状态、不刷面、不落盘、不弹。
    if (value !== 'loop' && value !== 'shuffle' && value !== 'single') return false;
    var changed = String(window.playMode || '') !== value;
    window.playMode = value;
    if (changed && value === 'shuffle') {
      var startIdx = 0;
      try {
        if (typeof currentIdx === 'number' && isFinite(currentIdx)) startIdx = currentIdx;
      } catch (e) {}
      if (typeof reorderQueueForShufflePlaybackOrder === 'function') {
        try {
          reorderQueueForShufflePlaybackOrder(startIdx, { reason: 'play-mode-shuffle' });
        } catch (e2) {}
      }
    }
    if (typeof updatePlayModeButton === 'function') {
      try {
        updatePlayModeButton(changed);
      } catch (e3) {}
    }
    if (typeof window.savePlaybackSession === 'function') {
      try {
        window.savePlaybackSession(true);
      } catch (e4) {}
    }
    if (typeof safeRenderQueuePanel === 'function') {
      try {
        safeRenderQueuePanel('play-mode');
      } catch (e5) {}
    }
    if (options.toast !== false && typeof showToast === 'function') {
      var label = value;
      if (typeof playModeLabel === 'function') {
        try {
          label = playModeLabel(value);
        } catch (e6) {
          label = value;
        }
      }
      try {
        showToast('播放模式: ' + label);
      } catch (e7) {}
    }
    return true;
  }

  /* ------------------------------------------------------ 建单（Task 5a 消费面补洞） */

  // 消费点：参照 folia-host.js:711-712
  //   `var created = call('createLocalPlaylist', String(params.name||'').trim()); if (!created) fail('INVALID_NAME', '请输入歌单名称');
  //     return projectPlaylist(created);`
  // 故：有效名必须回创建（或既有）歌单对象（桥端把返回值直接喂 projectPlaylist）；空白名回 **falsy 而非抛错**（桥端靠 falsy 报 INVALID_NAME，
  // 抛出会把整条命令打成未知错误）。委托 window.localPlaylistStore（Task 2 已包的 03b），落盘 + 刷面。
  // 参照 app.js:22163 签名收 (name, song)：song 存在则建单后并入（桥端只传 name，此处保持兼容且不改语义）。
  function createLocalPlaylist(name, song) {
    var clean = String(name == null ? '' : name).trim();
    if (!clean) return null;
    var s = store();
    if (!s || typeof s.create !== 'function') return null;
    var res;
    try {
      res = s.create(clean);
    } catch (e) {
      return null;
    }
    var playlist = res && res.playlist ? res.playlist : null;
    if (!res || res.ok === false || res.error || !playlist) return null;
    // 参照 app.js:22163-22170：建单带 song 时**只在 song.type === 'local'** 才并入（m4 补齐该门槛）。
    if (song && song.type === 'local' && typeof s.addSong === 'function') {
      try {
        s.addSong(playlist.id, song);
      } catch (e2) {}
    }
    // M1：落盘经 window 入口，让宿主 wrapper 的 libraryRevision++/playlistMembership.clear() 生效
    //（原实现直写 store，连 libraryChanged 事件都没有）。
    commitLocalPlaylists(readLocalPlaylists());
    refreshLocalPlaylistSurfaces('local-playlist-create');
    var live = localPlaylistById(playlist.id) || playlist;
    return bridgePlaylist(live);
  }

  /* ------------------------ 加/删单曲到歌单（Task 5b 消费面补洞：三元漏网的两个） */

  // 消费点：参照 folia-host.js:722 —— addToPlaylist / removeFromPlaylist 两 case 共用的
  // `call(method === 'addToPlaylist' ? 'addSongToLocalPlaylist' : 'removeSongFromLocalPlaylist',
  //  params.playlistId, entry)`：第一实参是三元，故这两个名字此前被「字面量跟 call(」扫法整条漏看。
  // 参照 app.js:22208 / :22218 的形参序与返回契约（两者都收 (id, song)、返回 boolean）：
  //   · add（:22208）：localPlaylistById(id) → 拒 !playlist||!song||song.type!=='local'（:22209）→
  //     拒已在单里（localPlaylistSongRefIndex>=0，:22210）→ 改活对象 songRefs、盖 updatedAt →
  //     writeLocalPlaylists(readLocalPlaylists()) 落盘 → 刷面 → true。
  //   · remove（:22218）：只判 !playlist||!song（**不判 type**，与 add 不对称，原样保留）→ index<0 拒 →
  //     splice、盖 updatedAt、落盘、刷面 → true。
  // 委托 Task 2 既有符号：localPlaylistById / readLocalPlaylists / writeLocalPlaylists / entryRefKeys
  // （本仓 localPlaylistSongRefIndex 等价物：写回 diff 就是按它产出的 key 串对账，见 writeLocalPlaylists:230）/
  // specialLikedSongKey（经 songKey→entryRefKeys 参与归一）。
  // 已知局限（如实标注）：writeLocalPlaylists 现走 store addSong/removeSong 的 diff、store.addSong 是 unshift 语义，
  // 无法保序；参照 setPlaylistTracks 的精确顺序归 Task 5d，此处不改写路径、不使其更坏。
  function localPlaylistSongRefIndex(playlist, song) {
    if (!playlist || !song) return -1;
    // 活对象的权威引用面：优先桥接语义的 songRefs，退回本仓 store 的 songs（03b 只暴露 .songs）。
    var current = entryRefKeys(Array.isArray(playlist.songRefs) ? playlist.songRefs : playlist.songs);
    var target = entryRefKeys([song]);
    if (!target.length) return -1;
    return current.indexOf(target[0]);
  }

  function addSongToLocalPlaylist(id, song) {
    var playlist = localPlaylistById(id);
    if (!playlist || !song || song.type !== 'local') return false;
    if (localPlaylistSongRefIndex(playlist, song) >= 0) return false;
    var target = entryRefKeys([song]);
    if (!target.length) return false;
    // 参照直接 push 到 songRefs；本仓 store 活对象不带 songRefs，先以现存 songs 的 key 播种，
    // 再 push——否则 writeLocalPlaylists 会把「desired=songRefs」当成全量替换而误删既有曲目。
    if (!Array.isArray(playlist.songRefs)) playlist.songRefs = entryRefKeys(playlist.songs);
    if (playlist.songRefs.indexOf(target[0]) < 0) playlist.songRefs.push(target[0]);
    playlist.updatedAt = Date.now();
    commitLocalPlaylists(readLocalPlaylists());
    refreshLocalPlaylistSurfaces('local-playlist-add-song');
    return true;
  }

  function removeSongFromLocalPlaylist(id, song) {
    var playlist = localPlaylistById(id);
    if (!playlist || !song) return false; // 参照 remove 不设 type 门槛（与 add 不对称），此处照搬。
    var index = localPlaylistSongRefIndex(playlist, song);
    if (index < 0) return false;
    var target = entryRefKeys([song]);
    if (!Array.isArray(playlist.songRefs)) playlist.songRefs = entryRefKeys(playlist.songs);
    var at = playlist.songRefs.indexOf(target[0]);
    if (at < 0) at = index;
    if (at >= 0) playlist.songRefs.splice(at, 1);
    playlist.updatedAt = Date.now();
    commitLocalPlaylists(readLocalPlaylists());
    refreshLocalPlaylistSurfaces('local-playlist-remove-song');
    return true;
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
  // Task 5a 消费面补洞（参照桥 call('name' 实数 44 中本仓唯二无处解析者，见
  // tests/folia-bridge-call-surface.test.js 的 name→声明处表）：
  window.setPlayMode = setPlayMode;
  window.createLocalPlaylist = createLocalPlaylist;
  // Task 5b 消费面补洞（folia-host.js:722 三元第一实参的两个动态名，老扫法整条漏看，真名实为 46）：
  window.addSongToLocalPlaylist = addSongToLocalPlaylist;
  window.removeSongFromLocalPlaylist = removeSongFromLocalPlaylist;

  /* ---------------- 参照库原名/原形状导出（Task2 修复轮 C3 裁定；SPEC §7/§8 禁改引用点，第四类偏离不成立） */

  // folia-host.js:132 按值读 global.uiLanguage —— getter 复用 getFoliaUiLanguage（localStorage 为准，setUiLanguage 后立刻可见）。
  Object.defineProperty(window, 'uiLanguage', {
    configurable: true,
    enumerable: true,
    get: function () { return getFoliaUiLanguage(); }
  });

  // folia-host.js:121 按值读并喂给 normalizeLocalPlaylistKind —— setLocalPlaybackPlaylistSelection 写入后外部须读得到。
  Object.defineProperty(window, 'localLibraryPlaybackSelection', {
    configurable: true,
    enumerable: true,
    get: function () { return String(__foliaShim.playlistSelection || 'library'); }
  });

  // folia-host.js:123 typeof==='function' 后带一个 id 形参调用（原名，无 get 前缀）。
  window.localPlaybackPlaylistSourceName = localPlaybackPlaylistSourceName;

  // folia-host.js:636/704 调 .add(...)，参照库 app.js:29108 自身就是 `var shuffledPlayQueueArrays = new WeakSet()`：
  // 数组身份哨兵集合，不是 {current,rest} getter。
  window.shuffledPlayQueueArrays = new WeakSet();

  // 01-folia-host.js:363（setOriginalVisualsVisible 末尾，由 :546 的 setInterface 进出两向各调一次）
  // 与 :577（pagehide）都调 window.wallpaperBoardEffect.setPaused(bool)，两处均有真值/typeof 保护。
  // Task 2 曾裁定挂 null，理由是「本仓 grep setPaused 0 命中」—— 那条 grep 是漏的：
  // public/js/cover-wallpaper-effect.js:270-274 的工厂确实返回 setPaused，:152 的 scheduleNextDraw
  // 也已被 overlayRenderPaused 闸住（暂停对后续 applyState 推送耐久）。
  // MA-2 整改（主人裁定：照参照库做「暂停而非关闭」）：接真通道，委派
  // 02-visual/18-cover-wallpaper.js 的 setCoverWallpaperBoardPaused —— 只停绘制，
  // 不改 fx.coverWallpaper、不刷偏好控件、不落盘。缺席（裁剪页/vm）时静默跳过，
  // 与参照库 app.js:45490 自身初值 null 的安全语义一致。
  window.wallpaperBoardEffect = {
    setPaused: function (paused) {
      try {
        if (typeof setCoverWallpaperBoardPaused === 'function') setCoverWallpaperBoardPaused(!!paused);
      } catch (e) { /* 背景板模块缺席：暂停是省渲染的优化，不得反过来打断界面切换 */ }
    }
  };
})();
