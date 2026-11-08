/* 23-backup-restore.js — 备份 / 恢复（缺口 6）
 * 参考库 Mineradio-2.5.1 的备份/恢复是本地-only 数据模型的完整快照。
 * Stellaflix 是双池模型（本地 + 在线 source），因此本实现做两处适配：
 *   ① 不移植 IndexedDB 用户状态层——Stellaflix 没有该存储，备份直接读 localStorage + 内存曲池；
 *   ② ref 定位不照抄参考库的纯本地路径模型——本地歌用 song_key（绝对路径:size:mtime），
 *      在线歌用 source:songId 身份，两者都进同一张定位索引。
 * 备份包版本 1，格式与参考库的 mineradio.backup v2 概念对齐但字段按双池重新设计。
 * ──────────────────────────────────────────────────────────────────────── */

var STELLAFLIX_BACKUP_VERSION = 1;
var STELLAFLIX_BACKUP_FILE_NAME = 'stellaflix.backup';
var STELLAFLIX_BACKUP_HISTORY_LIMIT = 180;

/**
 * 读取本机统一曲池：本地曲库 + 导入歌单里的在线歌。
 * 主来源是 mlib seam 的 seamAllTracks()（本地 + 在线统一归组，与 getSpecialLikedSongs 的聚合口径一致）；
 * localLibrarySongs 是历史遗留的宿主注入变量，某些场景下可能不存在，仅作回退。
 * @returns {Array<object>} 曲池数组。
 */
function stellaflixBackupSongPool() {
  var pool = [];
  try {
    if (typeof seamAllTracks === 'function') pool = seamAllTracks() || [];
  } catch (e) { pool = []; }
  if (!pool.length && typeof localLibrarySongs !== 'undefined' && localLibrarySongs) {
    pool = localLibrarySongs;
  }
  return pool;
}

/* 会写进备份包的 localStorage 键：与本机路径无关的偏好 / 身份数据。
 * 曲库路径单独进 paths；曲库快照与索引不打包（可重新扫描）。 */
var STELLAFLIX_BACKUP_PLAYER_KEYS = [
  'stellaflix-volume-v1',
  'stellaflix-playback-rate-v1',
  'stellaflix-lyric-llm-translate-v1',
  'stellaflix-volume-wheel-step-v1',
  'stellaflix-playback-quality-v1',
  'stellaflix-diy-mode-v1',
  'stellaflix-playlist-panel-pin-v1',
  'stellaflix-user-capsule-auto-hide-v1',
  'stellaflix-home-btn-auto-hide-v1',
  'stellaflix-fx-fab-auto-hide-v1',
  'stellaflix-controls-auto-hide-v1',
  'stellaflix-free-camera-v1',
  'stellaflix-auto-playback-v1',
  'stellaflix-replay-gain-v1',
  'stellaflix-gapless-v1',
  'stellaflix-hotkey-settings-v1',
  'stellaflix-ui-language-v1',
  'stellaflix-update-route-v1',
  'stellaflix-visual-guide-seen-v1',
  'stellaflix-upload-tip-v1',
  'stellaflix-local-playback-source-v1'
];

var STELLAFLIX_BACKUP_DATABASE_KEYS = [
  'stellaflix-listen-stats-v1',
  'stellaflix-special-liked-playlist-v1',
  'stellaflix-local-playlists'
];

/**
 * 判断备份里的路径该用哪种分隔符拼接。Windows 盘符路径必须还原成反斜杠。
 * @param {string} root 音乐文件夹绝对路径。
 * @returns {string} 分隔符。
 */
function stellaflixBackupPathSeparator(root) {
  var text = String(root || '');
  if (text.indexOf('\\') >= 0) return '\\';
  if (/^[a-zA-Z]:$/.test(text) || /^[a-zA-Z]:[\\/]/.test(text)) return '\\';
  return '/';
}

/**
 * 用音乐文件夹与相对路径还原绝对路径。
 * @param {string} root 音乐文件夹绝对路径。
 * @param {string} rel 备份里的相对路径（始终用 `/`）。
 * @returns {string} 绝对路径。
 */
function stellaflixBackupJoinPath(root, rel) {
  var base = String(root || '').replace(/[\\/]+$/, '');
  var tail = String(rel || '').replace(/^[\\/]+/, '');
  if (!base) return tail;
  if (!tail) return base;
  var sep = stellaflixBackupPathSeparator(base);
  return base + sep + tail.replace(/\//g, sep);
}

/**
 * 从绝对路径里切出相对音乐文件夹的路径。
 * @param {string} root 音乐文件夹绝对路径。
 * @param {string} absPath 文件绝对路径。
 * @returns {string} 以 `/` 分隔的相对路径。
 */
function stellaflixBackupRelPath(root, absPath) {
  var base = normalizeLocalLibraryPathKey(root).replace(/\/+$/, '');
  var full = normalizeLocalLibraryPathKey(absPath);
  if (!base || !full) return '';
  if (full.indexOf(base + '/') !== 0) return '';
  var raw = String(absPath || '').replace(/\\/g, '/');
  return raw.slice(raw.length - (full.length - base.length - 1));
}

/**
 * 读取一个 localStorage 键并尝试 JSON 解析；失败时返回原始字符串。
 * @param {string} key 键名。
 * @returns {object|string|null} 解析后的值或原始字符串。
 */
function stellaflixBackupReadJson(key) {
  try {
    var raw = localStorage.getItem(key);
    if (raw == null) return null;
    try { return JSON.parse(raw); } catch (e) { return raw; }
  } catch (e) { return null; }
}

/**
 * 读取一个 localStorage 键并写回备份包；写回时保持原始类型。
 * @param {string} key 键名。
 * @returns {object|string|null} 值。
 */
function stellaflixBackupReadRaw(key) {
  try {
    var raw = localStorage.getItem(key);
    return raw == null ? null : raw;
  } catch (e) { return null; }
}

/* ── 备份包负载收集 ──────────────────────────────────────────────────────── */

/**
 * 收集曲库定位索引：本地歌按 song_key + 路径键，在线歌按 source:songId。
 * @returns {{byPath: object, byKey: object, bySource: object}} 定位索引。
 */
function stellaflixBackupBuildLocateIndex() {
  var byPath = Object.create(null);
  var byKey = Object.create(null);
  var bySource = Object.create(null);
  var songs = stellaflixBackupSongPool();
  for (var i = 0; i < songs.length; i++) {
    var song = songs[i];
    if (!song) continue;
    if (song.type === 'local' || song.localKey) {
      var pathKey = typeof localLibraryPathKeyFromSong === 'function' ? localLibraryPathKeyFromSong(song) : '';
      var songKey = typeof localLibraryDbSongKeyFromSong === 'function' ? localLibraryDbSongKeyFromSong(song) : song.localKey;
      var entry = {
        size: Number(song.localFileSize) || 0,
        mtime: Number(song.localFileLastModified) || 0
      };
      if (pathKey && !byPath[pathKey]) byPath[pathKey] = entry;
      if (songKey && !byKey[songKey]) byKey[songKey] = entry;
    } else if (song.source && song.id) {
      var sourceKey = String(song.source) + ':' + String(song.id);
      if (!bySource[sourceKey]) {
        bySource[sourceKey] = { source: String(song.source), id: String(song.id) };
      }
    }
  }
  return { byPath: byPath, byKey: byKey, bySource: bySource };
}

/**
 * 把备份里的可移植 ref 还原成本机 ref。
 * @param {object} ref 备份 ref（{path, rel} 或 {source, id}）。
 * @param {Array<string>} folders 本机音乐文件夹列表。
 * @param {object} index 定位索引。
 * @returns {object|null} 还原后的 ref。
 */
function stellaflixBackupRestoreRef(ref, folders, index) {
  if (!ref || typeof ref !== 'object') return null;
  if (ref.source && ref.id) {
    var sourceKey = String(ref.source) + ':' + String(ref.id);
    return index && index.bySource && index.bySource[sourceKey] ? { source: ref.source, id: ref.id } : null;
  }
  var rel = String(ref.rel || '');
  if (!rel) return null;
  for (var i = 0; i < folders.length; i++) {
    var abs = stellaflixBackupJoinPath(folders[i], rel);
    var pathKey = normalizeLocalLibraryPathKey(abs);
    if (index && index.byPath && index.byPath[pathKey]) return { path: abs };
    if (index && index.byKey && index.byKey[pathKey + ':' + (index.byPath[pathKey] ? index.byPath[pathKey].size : 0) + ':' + (index.byPath[pathKey] ? index.byPath[pathKey].mtime : 0)]) return { path: abs };
  }
  return null;
}

/* ── 逐条 ref 定位（特别喜欢 + 本地歌单）──────────────────────────────────
 * 备份包里的引用是「可移植身份」，换机后必须逐条在本机曲池里找命中：
 *   特别喜欢：ref.key 是 specialLikedSongKey(song)（local-key:/local-path:/online:）
 *   本地歌单：song 的 ref 是 songRef(song)（lk:/id:/name|artist）
 * 命中就保留，缺失就跳过——绝不把备份里的旧路径/旧 id 硬塞回本机存储，
 * 否则清过一次曲库再导入会出现「列表里有、曲池里没有」的鬼影条目。
 * ──────────────────────────────────────────────────────────────────────── */

/**
 * 构建本机曲池的「特别喜欢键 → 曲目」索引。
 * @returns {object} 键到曲目的映射。
 */
function stellaflixBackupBuildSpecialLikedIndex() {
  var index = Object.create(null);
  var songs = stellaflixBackupSongPool();
  for (var i = 0; i < songs.length; i++) {
    var song = songs[i];
    if (!song) continue;
    var key = typeof specialLikedSongKey === 'function' ? specialLikedSongKey(song) : '';
    if (key && !index[key]) index[key] = song;
  }
  return index;
}

/**
 * 逐条定位特别喜欢引用：命中的原样保留，缺失的跳过。
 * @param {Array<object>} refs 备份里的 ref 数组。
 * @param {object} index 本机曲池索引。
 * @returns {{restored: Array<object>, missing: number}} 定位结果。
 */
function stellaflixBackupRestoreSpecialLikedRefs(refs, index) {
  var restored = [];
  var missing = 0;
  var list = Array.isArray(refs) ? refs : [];
  for (var i = 0; i < list.length; i++) {
    var ref = list[i];
    if (!ref || typeof ref !== 'object') continue;
    var key = String(ref.key || '').trim();
    if (!key) { missing++; continue; }
    if (index[key]) {
      restored.push({
        key: key,
        path: String(ref.path || '').replace(/\\/g, '/').toLowerCase(),
        name: String(ref.name || ''),
        artist: String(ref.artist || '')
      });
    } else {
      missing++;
    }
  }
  return { restored: restored, missing: missing };
}

/**
 * 构建本机曲池的「歌单 ref → 曲目」索引。
 * @returns {object} ref 到曲目的映射。
 */
function stellaflixBackupBuildPlaylistIndex() {
  var index = Object.create(null);
  var songs = stellaflixBackupSongPool();
  for (var i = 0; i < songs.length; i++) {
    var song = songs[i];
    if (!song) continue;
    var ref = '';
    if (song.localKey) ref = 'lk:' + String(song.localKey);
    else if (song.id) ref = 'id:' + String(song.id);
    else {
      var name = String(song.name || song.title || '');
      var artist = String(song.singer || song.artist || '');
      ref = (name || artist) ? ((name + '|' + artist).toLowerCase()) : '';
    }
    if (ref && !index[ref]) index[ref] = song;
  }
  return index;
}

/**
 * 逐条定位歌单曲目：命中的原样保留（写回时用本机曲对象），缺失的跳过。
 * @param {Array<object>} playlist 备份里的歌单。
 * @param {object} index 本机曲池索引。
 * @returns {{restored: object, missing: number}} 定位结果。
 */
function stellaflixBackupRestorePlaylistSongs(playlist, index) {
  var restored = Array.isArray(playlist && playlist.songs) ? playlist.songs.slice() : [];
  var missing = 0;
  var kept = [];
  for (var i = 0; i < restored.length; i++) {
    var song = restored[i];
    if (!song || typeof song !== 'object') { missing++; continue; }
    var ref = '';
    if (song.localKey) ref = 'lk:' + String(song.localKey);
    else if (song.id) ref = 'id:' + String(song.id);
    else {
      var name = String(song.name || song.title || '');
      var artist = String(song.singer || song.artist || '');
      ref = (name || artist) ? ((name + '|' + artist).toLowerCase()) : '';
    }
    if (ref && index[ref]) {
      // 命中：用本机曲对象替换备份里的旧对象，保证字段与当前数据模型一致
      kept.push(index[ref]);
    } else {
      missing++;
    }
  }
  return { restored: { songs: kept }, missing: missing };
}

/**
 * 收集备份负载。
 * @returns {Promise<object>} 备份包对象。
 */
async function collectStellaflixBackupPayload() {
  var player = {};
  for (var i = 0; i < STELLAFLIX_BACKUP_PLAYER_KEYS.length; i++) {
    var key = STELLAFLIX_BACKUP_PLAYER_KEYS[i];
    var raw = stellaflixBackupReadRaw(key);
    if (raw != null) player[key] = raw;
  }
  var database = {};
  for (var j = 0; j < STELLAFLIX_BACKUP_DATABASE_KEYS.length; j++) {
    var dbKey = STELLAFLIX_BACKUP_DATABASE_KEYS[j];
    var value = stellaflixBackupReadJson(dbKey);
    if (value != null) database[dbKey] = value;
  }
  var stats = { songs: [] };
  try {
    var res = await Promise.resolve(callLocalLibraryDb('readLocalLibraryDbStats', { keys: [] }));
    if (res && res.ok && Array.isArray(res.stats && res.stats.songs)) stats.songs = res.stats.songs;
  } catch (e) { /* 统计镜像缺失不阻断备份 */ }
  var paths = [];
  try {
    var roots = await Promise.resolve(callLocalLibraryDb('listLocalLibraryDbRoots', {}));
    if (roots && roots.ok && Array.isArray(roots.roots)) {
      paths = roots.roots.map(function (r) { return r && r.path; }).filter(Boolean);
    }
  } catch (e) { /* 路径缺失不阻断备份 */ }
  return {
    app: 'stellaflix',
    kind: 'backup',
    version: STELLAFLIX_BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    player: player,
    database: database,
    stats: stats,
    paths: paths
  };
}

/* ── 导出 / 导入 ────────────────────────────────────────────────────────── */

/**
 * 导出备份到文件。
 * @returns {Promise<void>}
 */
async function exportStellaflixBackup() {
  var payload = await collectStellaflixBackupPayload();
  var text = JSON.stringify(payload);
  try {
    var res = await Promise.resolve(window.stellaflix.exportBackupFile({ defaultName: STELLAFLIX_BACKUP_FILE_NAME, text: text }));
    if (res && res.cancelled) return;
    if (res && res.error) { showToast('导出失败：' + res.error); return; }
    showToast('备份已导出');
  } catch (e) {
    // 文件对话框不可用时退回浏览器下载
    var blob = new Blob([text], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = STELLAFLIX_BACKUP_FILE_NAME;
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); }, 0);
    showToast('备份已导出');
  }
}

/**
 * 校验备份包格式。
 * @param {object} raw 解析后的备份包。
 * @returns {boolean} 是否合法。
 */
function stellaflixBackupValidate(raw) {
  if (!raw || typeof raw !== 'object') return false;
  if (raw.app !== 'stellaflix' || raw.kind !== 'backup') return false;
  if (Number(raw.version) !== STELLAFLIX_BACKUP_VERSION) return false;
  return true;
}

/**
 * 从文件导入备份。
 * @returns {Promise<void>}
 */
async function importStellaflixBackup() {
  var raw = null;
  try {
    var res = await Promise.resolve(window.stellaflix.importBackupFile({}));
    if (res && res.cancelled) return;
    if (res && res.error) { showToast('导入失败：' + res.error); return; }
    raw = typeof res.text === 'string' ? JSON.parse(res.text) : null;
  } catch (e) {
    showToast('导入失败：备份文件无法解析');
    return;
  }
  if (!stellaflixBackupValidate(raw)) { showToast('导入失败：备份格式不兼容'); return; }
  await applyStellaflixBackupPayload(raw);
  showToast('备份已恢复');
}

/**
 * 把备份包写回本机。
 * @param {object} payload 备份包。
 * @returns {Promise<void>}
 */
async function applyStellaflixBackupPayload(payload) {
  var player = payload.player && typeof payload.player === 'object' ? payload.player : {};
  var database = payload.database && typeof payload.database === 'object' ? payload.database : {};
  var i;
  for (i = 0; i < STELLAFLIX_BACKUP_PLAYER_KEYS.length; i++) {
    var key = STELLAFLIX_BACKUP_PLAYER_KEYS[i];
    if (Object.prototype.hasOwnProperty.call(player, key)) {
      try { localStorage.setItem(key, String(player[key])); } catch (e) {}
    }
  }
  // 特别喜欢：逐条定位，命中的保留，缺失的跳过（绝不硬塞旧路径/旧 id）。
  var specialLikedRaw = database['stellaflix-special-liked-playlist-v1'];
  if (specialLikedRaw != null) {
    var likedIndex = stellaflixBackupBuildSpecialLikedIndex();
    var likedResult = stellaflixBackupRestoreSpecialLikedRefs(specialLikedRaw, likedIndex);
    try { localStorage.setItem('stellaflix-special-liked-playlist-v1', JSON.stringify(likedResult.restored)); } catch (e) {}
  }
  // 本地歌单：逐条定位，命中的用本机曲对象替换，缺失的跳过。
  var playlistsRaw = database['stellaflix-local-playlists'];
  if (playlistsRaw != null) {
    var playlistIndex = stellaflixBackupBuildPlaylistIndex();
    var playlists = Array.isArray(playlistsRaw) ? playlistsRaw : [];
    var restoredPlaylists = [];
    for (var pi = 0; pi < playlists.length; pi++) {
      var pl = playlists[pi];
      if (!pl || typeof pl !== 'object') continue;
      var plResult = stellaflixBackupRestorePlaylistSongs(pl, playlistIndex);
      restoredPlaylists.push({
        id: String(pl.id || ''),
        name: String(pl.name || '本地歌单'),
        songs: plResult.restored.songs,
        trackCount: plResult.restored.songs.length,
        localUserPlaylist: true,
        cover: String(pl.cover || ''),
        updatedAt: Number(pl.updatedAt) || Date.now()
      });
    }
    try { localStorage.setItem('stellaflix-local-playlists', JSON.stringify(restoredPlaylists)); } catch (e) {}
  }
  // 其余 database 键（含 listen-stats）原样写回。
  for (i = 0; i < STELLAFLIX_BACKUP_DATABASE_KEYS.length; i++) {
    var dbKey = STELLAFLIX_BACKUP_DATABASE_KEYS[i];
    if (dbKey === 'stellaflix-special-liked-playlist-v1' || dbKey === 'stellaflix-local-playlists') continue;
    if (Object.prototype.hasOwnProperty.call(database, dbKey)) {
      try { localStorage.setItem(dbKey, JSON.stringify(database[dbKey])); } catch (e) {}
    }
  }
  if (Array.isArray(payload.stats && payload.stats.songs) && payload.stats.songs.length) {
    try {
      await Promise.resolve(callLocalLibraryDb('restoreLocalLibraryDbStats', { stats: payload.stats.songs }));
    } catch (e) { /* 统计镜像恢复失败不阻断其余恢复 */ }
  }
  // 曲库路径：只恢复本机已存在的根，不新增未扫描的文件夹。
  if (Array.isArray(payload.paths) && payload.paths.length) {
    try {
      var existing = await Promise.resolve(callLocalLibraryDb('listLocalLibraryDbRoots', {}));
      var have = {};
      if (existing && existing.ok && Array.isArray(existing.roots)) {
        for (i = 0; i < existing.roots.length; i++) have[normalizeLocalLibraryPathKey(existing.roots[i].path)] = true;
      }
      for (i = 0; i < payload.paths.length; i++) {
        var p = payload.paths[i];
        if (p && !have[normalizeLocalLibraryPathKey(p)]) {
          await Promise.resolve(callLocalLibraryDb('addLocalLibraryDbRoot', { path: p }));
        }
      }
    } catch (e) { /* 路径恢复失败不阻断其余恢复 */ }
  }
  // 重载本地数据
  if (typeof loadListenStatsState === 'function') loadListenStatsState(true);
  if (typeof readSpecialLikedSongRefs === 'function') readSpecialLikedSongRefs(true);
  if (typeof window !== 'undefined' && window.localPlaylistStore && typeof window.localPlaylistStore.load === 'function') {
    window.localPlaylistStore.load(true);
  }
  if (typeof renderHomeDiscover === 'function') renderHomeDiscover();
}
