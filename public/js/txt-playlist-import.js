/*!
 * txt-playlist-import.js — TXT 文本歌单导入（Stellaflix）
 * 场景：安卓播放器（青听音乐等）导出的本地路径清单 txt，每行一个文件路径，
 *       文件名自带「歌名 - 歌手」元数据。路径在桌面端无效，只取元数据。
 * 解析：跳过空行/# 注释；路径行取文件名去扩展名；按最后一个「 - 」切歌名/歌手；
 *       剥离歌名里的 (feat. …) 段（歌手为空时收编为歌手）；按 歌名|歌手 去重；
 *       上限 1000 首（与 03b-local-playlist-store.js / platform-playlist-import.js 一致）。
 * 存储：复用 platform-playlist-import.js 暴露的 sfPlatformPlaylistImport.
 *       upsertImportedPlaylist（重复导入同文件 = 按 id 替换曲目）。
 * 播放：曲目统一 type:'lx-online' + needsCrossPlatformMatch:true + source:''，
 *       走 LX 二级跨平台重匹配链（与 sp/qs/am 参考源同语义，按歌名+歌手匹配）。
 */
(function (global) {
  'use strict';

  var MAX_SONGS = 1000;
  // 导入后探真补齐：串行节流间隔（复用 15-metadata-backfill 的 backfillSong）
  var BACKFILL_INTERVAL_MS = 250;
  var txtBackfillChain = Promise.resolve();
  // (feat. xxx) / （feat xxx） / [feat. xxx] —— 全半角括号均收
  var FEAT_RE = /\s*[（(【\[]\s*feat\.?\s*[^)】\]]*[)】\]]\s*/gi;

  function toast(message) {
    if (typeof global.showToast === 'function') global.showToast(message);
    else console.log('[TxtPlaylistImport]', message);
  }

  function extractFeatArtist(name) {
    var found = '';
    var stripped = String(name || '').replace(FEAT_RE, function (match) {
      var inner = match.replace(/[（(【\[\])】\]]/g, '').replace(/^\s*feat\.?\s*/i, '').trim();
      if (inner && !found) found = inner;
      return ' ';
    });
    return { name: stripped.replace(/\s{2,}/g, ' ').trim(), featArtist: found };
  }

  // 一行文本 → {name, singer}；无法出歌名返回 null
  var AUDIO_EXT_RE = /\.(mp3|flac|m4a|wav|ogg|oga|ape|aac|wma|aiff?|opus|dsf|dff|mkv)$/i;

  function parseLine(rawLine) {
    var line = String(rawLine || '').replace(/^\uFEFF/, '').replace(/\r/g, '').trim();
    if (!line || line.charAt(0) === '#') return null;
    // 路径行（含 / 或 \）：取文件名去扩展名
    if (/[/\\]/.test(line)) {
      var base = line.split(/[\\/]/).pop() || '';
      var dot = base.lastIndexOf('.');
      if (dot > 0) base = base.slice(0, dot);
      line = base.trim();
    }
    line = line.replace(/^["'“”]+|["'“”]+$/g, '').trim();
    // 裸文件名行（无路径分隔符）也剥音频扩展名
    line = line.replace(AUDIO_EXT_RE, '').trim();
    if (!line) return null;
    var name = line, singer = '';
    var sep = line.lastIndexOf(' - ');
    if (sep > 0) {
      name = line.slice(0, sep).trim();
      singer = line.slice(sep + 3).trim();
    }
    var feat = extractFeatArtist(name);
    name = feat.name;
    if (!singer && feat.featArtist) singer = feat.featArtist;
    if (!name) return null;
    return { name: name, singer: singer };
  }

  // 文本 → 去重后的 {name, singer}[]（超过上限截断，返回 skipped/duplicates 统计）
  function parseTxtPlaylist(text) {
    var lines = String(text || '').split('\n');
    var songs = [], seen = Object.create(null);
    var skipped = 0, duplicates = 0;
    for (var i = 0; i < lines.length; i++) {
      var parsed = parseLine(lines[i]);
      if (!parsed) { if (String(lines[i]).trim()) skipped += 1; continue; }
      var key = parsed.name.toLowerCase() + '|' + parsed.singer.toLowerCase();
      if (seen[key]) { duplicates += 1; continue; }
      seen[key] = true;
      if (songs.length >= MAX_SONGS) { skipped += 1; continue; }
      songs.push(parsed);
    }
    return { songs: songs, skipped: skipped, duplicates: duplicates, truncated: songs.length >= MAX_SONGS };
  }

  function hashString(input) {
    var h = 5381;
    var text = String(input || '');
    for (var i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) >>> 0;
    return h.toString(36);
  }

  // 解析结果 → upsertImportedPlaylist 形状（id 由文件名派生：同文件重导 = 替换）
  function convertParsedToPlaylist(fileName, parsed) {
    var base = String(fileName || 'TXT 歌单').replace(/\.[^.]+$/, '').trim() || 'TXT 歌单';
    var listId = 'txt_' + (base.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '_').replace(/^_+|_+$/g, '') || hashString(base + Date.now()));
    return {
      id: listId,
      name: base,
      cover: '',
      source: '',
      sourceListId: '',
      totalTracks: parsed.songs.length,
      partial: false,
      importLimitReason: parsed.truncated ? 'TXT_IMPORT_LIMIT' : '',
      songs: parsed.songs.map(function (song, index) {
        var songmid = listId + '_' + index + '_' + hashString(song.name + '|' + song.singer);
        return {
          name: song.name,
          singer: song.singer,
          artist: song.singer,
          songmid: songmid,
          id: songmid,
          source: '',
          interval: 0,
          albumName: '',
          cover: '',
          // 无可解析源：与 sp/qs/am 参考源同语义，播放时按歌名+歌手跨平台重匹配
          needsCrossPlatformMatch: true,
          type: 'lx-online',
        };
      }),
    };
  }

  function readFileAsText(file) {
    if (file && typeof file.text === 'function') return file.text();
    return Promise.reject(new Error('UNSUPPORTED_FILE_OBJECT'));
  }

  /**
   * 导入后异步探真补齐：TXT 的歌 cover/lyric 均为空，且不在 Folia 曲池/本地库
   * （source 为空）→ 视觉控制台批补永远覆盖不到。这里导入成功后串行补齐，
   * 结果按 song id 合并回写（upsert 内部会 store.save() → load() 重建对象，
   * 返回的 playlist 引用随即失效，故不能就地改旧对象），再经
   * localPlaylistStore.replaceSongs + save 持久化（replaceSongs 会在 pl.cover
   * 为空时用第一首封面回填歌单封面）。失败/缺依赖时静默跳过，不影响导入主流程。
   */
  function scheduleTxtPlaylistBackfill(stored) {
    var pl = stored && stored.playlist;
    var backfill = global.stellaMetaBackfill && global.stellaMetaBackfill.backfillSong;
    if (!pl || !pl.id || typeof backfill !== 'function') return false;
    var targets = (Array.isArray(pl.songs) ? pl.songs : []).filter(function (song) {
      return song && song.name && (!song.cover || !song.lyric);
    });
    if (!targets.length) return false;
    var listId = pl.id;
    // 串行链：多次导入不会并发打接口，也不会互相覆盖
    txtBackfillChain = txtBackfillChain.then(function () {
      return runTxtPlaylistBackfill(listId, targets, backfill);
    }).catch(function () { /* 链断裂保护：后续导入仍可继续排队 */ });
    return true;
  }

  function runTxtPlaylistBackfill(listId, targets, backfill) {
    var store = global.localPlaylistStore;
    if (!store || typeof store.get !== 'function') return Promise.resolve();
    var merged = Object.create(null);
    var chain = Promise.resolve();
    targets.forEach(function (song) {
      chain = chain.then(function () {
        return Promise.resolve(backfill(song, { wantCover: true, wantLyric: true, force: false })).then(function () {
          if (song && song.id != null) merged[song.id] = { cover: song.cover || '', lyric: song.lyric || '' };
        });
      }).then(function () {
        return new Promise(function (resolve) { setTimeout(resolve, BACKFILL_INTERVAL_MS); });
      });
    });
    return chain.then(function () {
      var current = store.get(listId);
      if (!current || !Array.isArray(current.songs)) return;
      var changed = false;
      current.songs = current.songs.map(function (song) {
        var patch = song && song.id != null ? merged[song.id] : null;
        if (!patch || (!patch.cover && !patch.lyric)) return song;
        var next = song;
        if (patch.cover && !song.cover) { next = Object.assign({}, next, { cover: patch.cover }); changed = true; }
        if (patch.lyric && !song.lyric) { next = Object.assign({}, next, { lyric: patch.lyric }); changed = true; }
        return next;
      });
      if (!changed) return;
      if (!current.cover) {
        var first = current.songs.find(function (s) { return s && s.cover; });
        current.cover = first ? first.cover : '';
      }
      var result = typeof store.replaceSongs === 'function' ? store.replaceSongs(listId, current.songs) : null;
      // replaceSongs 已 persist；失败/不可用时退回直接 save（current 已就地合并）
      if (typeof store.save === 'function') store.save();
      if (result && result.ok && typeof global.renderUserPlaylistsList === 'function') {
        try { global.renderUserPlaylistsList({ preserveScroll: true }); } catch (e) { /* 面板未初始化时忽略 */ }
      }
    });
  }

  function importTxtPlaylistFiles(files) {
    var list = Array.prototype.slice.call(files || []);
    return new Promise(function (resolve) {
      if (!list.length) { resolve({ imported: 0, failed: 0, names: [], songCount: 0 }); return; }
      var done = 0, failed = 0, names = [], songCount = 0, backfilling = 0;
      function finish() {
        if (done < list.length) return;
        resolve({ imported: names.length, failed: failed, names: names, songCount: songCount, backfilling: backfilling });
      }
      list.forEach(function (file) {
        var upsert = global.sfPlatformPlaylistImport && global.sfPlatformPlaylistImport.upsertImportedPlaylist;
        Promise.resolve().then(function () {
          if (typeof upsert !== 'function') throw new Error('STORE_NOT_READY');
          return readFileAsText(file);
        }).then(function (text) {
          var parsed = parseTxtPlaylist(text);
          if (!parsed.songs.length) throw new Error('文件中没有可导入的歌曲（每行需为文件路径或「歌名 - 歌手」）');
          var converted = convertParsedToPlaylist(file && file.name, parsed);
          var stored = upsert(converted);
          if (!stored || !stored.ok) throw new Error((stored && stored.message) || (stored && stored.error) || '歌单保存失败');
          names.push(converted.name);
          songCount += converted.songs.length;
          if (scheduleTxtPlaylistBackfill(stored)) backfilling += 1;
          if (parsed.duplicates) console.log('[TxtPlaylistImport]', converted.name, '去重', parsed.duplicates, '行');
          if (parsed.skipped) console.log('[TxtPlaylistImport]', converted.name, '跳过无效行', parsed.skipped);
        }).catch(function (error) {
          failed += 1;
          console.warn('[TxtPlaylistImport]', file && file.name, error);
        }).finally(function () {
          done += 1;
          finish();
        });
      });
    });
  }

  function openTxtPlaylistImport(options) {
    options = options || {};
    // 程序化直通（测试/AI 调用）：传入 files 时跳过文件选择器
    if (Array.isArray(options.files) && options.files.length) {
      return importTxtPlaylistFiles(options.files).then(function (summary) {
        if (typeof global.renderUserPlaylistsList === 'function') {
          try { global.renderUserPlaylistsList({ preserveScroll: true }); } catch (e) { /* 面板未初始化时忽略 */ }
        }
        if (summary.imported) {
          toast('已导入 ' + summary.imported + ' 个 TXT 歌单，共 ' + summary.songCount + ' 首' + (summary.failed ? '，失败 ' + summary.failed + ' 个' : '') + (summary.backfilling ? '，正在补齐封面/歌词' : '') + '：' + summary.names.join('、'));
        } else {
          toast('TXT 歌单导入失败' + (summary.failed ? '（' + summary.failed + ' 个文件）' : ''));
        }
        return { ok: !!summary.imported, imported: summary.imported, failed: summary.failed, names: summary.names, songCount: summary.songCount, backfilling: summary.backfilling || 0 };
      });
    }
    var picker = document.createElement('input');
    picker.type = 'file';
    picker.multiple = true;
    picker.accept = '.txt,text/plain';
    picker.style.display = 'none';
    picker.addEventListener('change', function () {
      var files = Array.prototype.slice.call(picker.files || []);
      if (picker.parentNode) picker.parentNode.removeChild(picker);
      if (!files.length) return;
      openTxtPlaylistImport({ files: files });
    });
    document.body.appendChild(picker);
    picker.click();
    return { ok: true };
  }

  global.openTxtPlaylistImport = openTxtPlaylistImport;
  global.sfTxtPlaylistImport = {
    parseTxtPlaylist: parseTxtPlaylist,
    parseLine: parseLine,
    convertParsedToPlaylist: convertParsedToPlaylist,
    importTxtPlaylistFiles: importTxtPlaylistFiles,
  };
})(window);
