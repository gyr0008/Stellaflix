'use strict';

// 备份 / 恢复逐条 ref 定位（B2-7/B2-8）回归：
//   ① 特别喜欢：命中保留、缺失跳过，绝不硬塞旧路径/旧 id；
//   ② 本地歌单：命中用本机曲对象替换、缺失跳过；
//   ③ 曲池来源是 seamAllTracks()（不是未定义的 localLibrarySongs）；
//   ④ 恢复流程把特别喜欢/歌单从「整体写回」改成「逐条定位写回」。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const BACKUP_REL = ['public', 'js', 'modules', '05-playback', '23-backup-restore.js'];
const BACKUP_SOURCE = fs.readFileSync(path.join(__dirname, '..', ...BACKUP_REL), 'utf8');

/**
 * 曲池来源必须是 seamAllTracks()。
 * @returns {void}
 */
function testSongPoolSource() {
  assert.match(BACKUP_SOURCE, /function stellaflixBackupSongPool\(\)/);
  assert.match(BACKUP_SOURCE, /typeof seamAllTracks === 'function'/);
  assert.match(BACKUP_SOURCE, /pool = seamAllTracks\(\) \|\| \[\]/);
  // 三处索引构建都走统一曲池
  assert.match(BACKUP_SOURCE, /var songs = stellaflixBackupSongPool\(\);/);
}

/**
 * 特别喜欢逐条定位。
 * @returns {void}
 */
function testSpecialLikedPerRefLocate() {
  assert.match(BACKUP_SOURCE, /function stellaflixBackupBuildSpecialLikedIndex\(\)/);
  assert.match(BACKUP_SOURCE, /function stellaflixBackupRestoreSpecialLikedRefs\(refs, index\)/);
  // 命中保留
  assert.match(BACKUP_SOURCE, /if \(index\[key\]\) \{[\s\S]{0,200}restored\.push\(\{[\s\S]{0,200}key: key,/);
  // 缺失跳过
  assert.match(BACKUP_SOURCE, /\} else \{\s*\n\s*missing\+\+;\s*\n\s*\}/);
  // 返回 missing 计数
  assert.match(BACKUP_SOURCE, /return \{ restored: restored, missing: missing \}/);
}

/**
 * 本地歌单逐条定位。
 * @returns {void}
 */
function testPlaylistPerRefLocate() {
  assert.match(BACKUP_SOURCE, /function stellaflixBackupBuildPlaylistIndex\(\)/);
  assert.match(BACKUP_SOURCE, /function stellaflixBackupRestorePlaylistSongs\(playlist, index\)/);
  // 命中用本机曲对象替换
  assert.match(BACKUP_SOURCE, /if \(ref && index\[ref\]\) \{[\s\S]{0,200}kept\.push\(index\[ref\]\)/);
  // 缺失跳过
  assert.match(BACKUP_SOURCE, /\} else \{\s*\n\s*missing\+\+;\s*\n\s*\}/);
}

/**
 * 恢复流程走逐条定位，不是整体写回。
 * @returns {void}
 */
function testRestoreUsesPerRefLocate() {
  // 特别喜欢走逐条定位
  assert.match(BACKUP_SOURCE, /var likedResult = stellaflixBackupRestoreSpecialLikedRefs\(specialLikedRaw, likedIndex\)/);
  assert.match(BACKUP_SOURCE, /localStorage\.setItem\('stellaflix-special-liked-playlist-v1', JSON\.stringify\(likedResult\.restored\)\)/);
  // 本地歌单走逐条定位
  assert.match(BACKUP_SOURCE, /var plResult = stellaflixBackupRestorePlaylistSongs\(pl, playlistIndex\)/);
  assert.match(BACKUP_SOURCE, /songs: plResult\.restored\.songs/);
  // 这两个键从「原样写回」循环里排除
  assert.match(BACKUP_SOURCE, /if \(dbKey === 'stellaflix-special-liked-playlist-v1' \|\| dbKey === 'stellaflix-local-playlists'\) continue;/);
}

test('backup-restore-ref-locate: song pool source', testSongPoolSource);
test('backup-restore-ref-locate: special-liked per-ref', testSpecialLikedPerRefLocate);
test('backup-restore-ref-locate: playlist per-ref', testPlaylistPerRefLocate);
test('backup-restore-ref-locate: restore uses per-ref', testRestoreUsesPerRefLocate);
