/*!
 * 06-lyrics/14-metadata-probe.js — 曲目元数据探针（封面/歌词有无判定，纯函数零副作用）。
 *
 * 主人 11-08 裁定的「拉源补齐」第一阶段：先探测一首歌缺什么，再决定是否联网补。
 * 探针必须**纯**：不得触发 maybeFetchLxCover 之类的网络副作用（songCoverSrc 会在
 * 缺封面时发起借图，所以这里不复用它，而是平铺同判据的字段检查）。
 *
 * 判据口径（与既有显示/装配链一致）：
 *   封面：自定义封面 > song.cover（在线直链） > song.localCoverDataUrl（本地内嵌）
 *         —— 与 01-cover-custom-map.js songCoverSrc 的优先级一致，只是不发网络。
 *   歌词：song.lyric || song.localLyricText（与 applyLocalTrackLyricOnDemand 的
 *         双字段口径一致，13-playback-start-audio.js 修复后的状态）。
 */

function metaProbeIsLocalSong(song) {
  return !!song && (song.type === 'local' || song.source === 'local' || !!song.localUrl || !!song.localKey);
}

/**
 * 探测一首歌的封面/歌词齐备情况。
 * @param {object} song 任意形态的歌曲对象（引擎态/播放态/导入原始对象）。
 * @returns {{isLocal:boolean, hasCover:boolean, coverSource:string,
 *            hasLyric:boolean, lyricSource:string, canBackfill:boolean,
 *            name:string, artist:string}}
 *   coverSource / lyricSource ∈ 'custom'|'online'|'embedded'|'sidecar'|'none'。
 *   canBackfill=false 表示连歌名都没有，聚合搜索无从搜起（宁可留白也不错配）。
 */
function probeTrackMetadata(song) {
  song = song || {};
  var custom = '';
  try {
    if (typeof getCustomCoverForSong === 'function') custom = getCustomCoverForSong(song) || '';
  } catch (_e) { custom = ''; }
  var hasCustomCover = !!custom;
  var hasOnlineCover = !!(song.cover && String(song.cover).trim());
  var hasEmbeddedCover = !!(song.localCoverDataUrl && String(song.localCoverDataUrl).trim());
  var lyricText = String(song.lyric || song.localLyricText || '').trim();
  var local = metaProbeIsLocalSong(song);
  var name = String(song.name || song.title || '').trim();
  var artist = String(song.artist || song.singer || '').trim();
  return {
    isLocal: local,
    hasCover: hasCustomCover || hasOnlineCover || hasEmbeddedCover,
    coverSource: hasCustomCover ? 'custom' : (hasOnlineCover ? 'online' : (hasEmbeddedCover ? 'embedded' : 'none')),
    hasLyric: !!lyricText,
    lyricSource: lyricText
      ? String(song.lyricSource || song.localLyricSource || (local ? 'embedded' : 'online'))
      : 'none',
    canBackfill: !!name,
    name: name,
    artist: artist
  };
}

// 内联 onclick / 跨 bundle 只认全局：块内 function 靠 Annex B 泄漏不可靠，必须显式挂。
if (typeof window !== 'undefined') {
  window.probeTrackMetadata = probeTrackMetadata;
  window.metaProbeIsLocalSong = metaProbeIsLocalSong;
}
