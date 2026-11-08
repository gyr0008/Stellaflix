'use strict';

// 备份 / 恢复（缺口 6）回归：包格式、负载收集、ref 定位、恢复链路、IPC 通道。
// 钉住六件事：
//   ① 备份包版本号与格式校验；
//   ② 负载收集覆盖 player/database/stats/paths 四段；
//   ③ 双池 ref 定位索引（本地路径 + 在线 source）；
//   ④ 恢复流程写回 localStorage + SQLite；
//   ⑤ main.js / preload.js 的 IPC 通道齐全；
//   ⑥ 渲染层导出/导入入口与文件对话框通道。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const BACKUP_REL = ['public', 'js', 'modules', '05-playback', '23-backup-restore.js'];
const MAIN_REL = ['desktop', 'main.js'];
const PRELOAD_REL = ['desktop', 'preload.js'];

const BACKUP_SOURCE = fs.readFileSync(path.join(__dirname, '..', ...BACKUP_REL), 'utf8');
const MAIN_SOURCE = fs.readFileSync(path.join(__dirname, '..', ...MAIN_REL), 'utf8');
const PRELOAD_SOURCE = fs.readFileSync(path.join(__dirname, '..', ...PRELOAD_REL), 'utf8');

/**
 * 备份包格式与校验。
 * @returns {void}
 */
function testBackupFormat() {
  assert.match(BACKUP_SOURCE, /STELLAFLIX_BACKUP_VERSION = 1/);
  assert.match(BACKUP_SOURCE, /STELLAFLIX_BACKUP_FILE_NAME = 'stellaflix\.backup'/);
  assert.match(BACKUP_SOURCE, /function stellaflixBackupValidate\(raw\)/);
  assert.match(BACKUP_SOURCE, /raw\.app !== 'stellaflix'/);
  assert.match(BACKUP_SOURCE, /raw\.kind !== 'backup'/);
  assert.match(BACKUP_SOURCE, /Number\(raw\.version\) !== STELLAFLIX_BACKUP_VERSION/);
}

/**
 * 负载收集覆盖四段。
 * @returns {void}
 */
function testBackupPayloadCollection() {
  assert.match(BACKUP_SOURCE, /function collectStellaflixBackupPayload\(\)/);
  assert.match(BACKUP_SOURCE, /player: player/);
  assert.match(BACKUP_SOURCE, /database: database/);
  assert.match(BACKUP_SOURCE, /stats: stats/);
  assert.match(BACKUP_SOURCE, /paths: paths/);
  assert.match(BACKUP_SOURCE, /callLocalLibraryDb\('readLocalLibraryDbStats', \{ keys: \[\] \}\)/);
  assert.match(BACKUP_SOURCE, /callLocalLibraryDb\('listLocalLibraryDbRoots', \{\}\)/);
}

/**
 * 双池 ref 定位索引。
 * @returns {void}
 */
function testDualPoolLocateIndex() {
  assert.match(BACKUP_SOURCE, /function stellaflixBackupBuildLocateIndex\(\)/);
  assert.match(BACKUP_SOURCE, /var byPath = Object\.create\(null\)/);
  assert.match(BACKUP_SOURCE, /var byKey = Object\.create\(null\)/);
  assert.match(BACKUP_SOURCE, /var bySource = Object\.create\(null\)/);
  // 本地歌进 byPath/byKey
  assert.match(BACKUP_SOURCE, /song\.type === 'local' \|\| song\.localKey/);
  // 在线歌进 bySource
  assert.match(BACKUP_SOURCE, /song\.source && song\.id/);
  assert.match(BACKUP_SOURCE, /String\(song\.source\) \+ ':' \+ String\(song\.id\)/);
}

/**
 * 恢复流程写回 localStorage + SQLite。
 * @returns {void}
 */
function testRestoreAppliesToStorage() {
  assert.match(BACKUP_SOURCE, /function applyStellaflixBackupPayload\(payload\)/);
  // localStorage 写回
  assert.match(BACKUP_SOURCE, /localStorage\.setItem\(key, String\(player\[key\]\)\)/);
  assert.match(BACKUP_SOURCE, /localStorage\.setItem\(dbKey, JSON.stringify\(database\[dbKey\]\)\)/);
  // SQLite 统计镜像恢复
  assert.match(BACKUP_SOURCE, /callLocalLibraryDb\('restoreLocalLibraryDbStats', \{ stats: payload\.stats\.songs \}\)/);
  // 曲库路径恢复（只恢复本机已存在的根）
  assert.match(BACKUP_SOURCE, /callLocalLibraryDb\('addLocalLibraryDbRoot', \{ path: p \}\)/);
  // 重载本地数据
  assert.match(BACKUP_SOURCE, /loadListenStatsState\(true\)/);
  assert.match(BACKUP_SOURCE, /readSpecialLikedSongRefs\(true\)/);
}

/**
 * IPC 通道与 preload 导出。
 * @returns {void}
 */
function testIpcChannels() {
  assert.match(MAIN_SOURCE, /ipcMain\.handle\('stellaflix-local-library-db-restore-stats',[\s\S]{0,200}isTrustedMainWindowIpc[\s\S]{0,200}store\.restoreStats\(payload \|\| \{\}\)/);
  assert.match(MAIN_SOURCE, /ipcMain\.handle\('stellaflix-export-backup-file',[\s\S]{0,200}isTrustedMainWindowIpc[\s\S]{0,200}dialog\.showSaveDialog/);
  assert.match(MAIN_SOURCE, /ipcMain\.handle\('stellaflix-import-backup-file',[\s\S]{0,200}isTrustedMainWindowIpc[\s\S]{0,200}dialog\.showOpenDialog/);
  assert.match(PRELOAD_SOURCE, /restoreLocalLibraryDbStats:[\s\S]{0,80}stellaflix-local-library-db-restore-stats/);
  assert.match(PRELOAD_SOURCE, /exportBackupFile:[\s\S]{0,80}stellaflix-export-backup-file/);
  assert.match(PRELOAD_SOURCE, /importBackupFile:[\s\S]{0,80}stellaflix-import-backup-file/);
}

/**
 * 渲染层入口。
 * @returns {void}
 */
function testRendererEntry() {
  const HTML_SOURCE = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  assert.match(HTML_SOURCE, /id="local-backup-export-btn"/);
  assert.match(HTML_SOURCE, /onclick="exportStellaflixBackup\(\)"/);
  assert.match(HTML_SOURCE, /id="local-backup-import-btn"/);
  assert.match(HTML_SOURCE, /onclick="importStellaflixBackup\(\)"/);
  // 模块已注册到加载器
  const LOADER_SOURCE = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'index-loader.js'), 'utf8');
  assert.match(LOADER_SOURCE, /js\/modules\/05-playback\/23-backup-restore\.js/);
}

test('backup-restore: format', testBackupFormat);
test('backup-restore: payload collection', testBackupPayloadCollection);
test('backup-restore: dual-pool locate index', testDualPoolLocateIndex);
test('backup-restore: restore applies to storage', testRestoreAppliesToStorage);
test('backup-restore: IPC channels', testIpcChannels);
test('backup-restore: renderer entry', testRendererEntry);
