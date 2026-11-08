'use strict';

// 清空播放记录（缺口 4）回归：两档语义 + SQLite 镜像同步。
// 钉住四件事：
//   ① store 的 clearPlayStats 两档 SQL 语义与参照库一致（all 归零统计列，recent 只清 last_played_at）；
//   ② 渲染层 clearListenHistory 两档行为一致（all 删 songs/artists，recent 只归零 lastPlayedAt）；
//   ③ 渲染层清空后必须调 clearLocalLibraryDbPlayStats 同步 SQLite 镜像；
//   ④ main.js / preload.js 的 IPC 通道齐全且走信任闸。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const STORE_REL = ['desktop', 'local-library-store.js'];
const STATS_REL = ['public', 'js', 'modules', '05-playback', '02-listen-stats.js'];
const MAIN_REL = ['desktop', 'main.js'];
const PRELOAD_REL = ['desktop', 'preload.js'];

const STORE_SOURCE = fs.readFileSync(path.join(__dirname, '..', ...STORE_REL), 'utf8');
const STATS_SOURCE = fs.readFileSync(path.join(__dirname, '..', ...STATS_REL), 'utf8');
const MAIN_SOURCE = fs.readFileSync(path.join(__dirname, '..', ...MAIN_REL), 'utf8');
const PRELOAD_SOURCE = fs.readFileSync(path.join(__dirname, '..', ...PRELOAD_REL), 'utf8');

/**
 * store 的 clearPlayStats 两档 SQL 语义。
 * @returns {void}
 */
function testStoreClearPlayStatsScope() {
  assert.match(STORE_SOURCE, /function clearPlayStats\(payload\)/);
  assert.match(STORE_SOURCE, /toText\(input\.scope\) === 'all' \? 'all' : 'recent'/);
  // all 档：归零 play_count/listen_ms/completed/last_played_at
  assert.match(STORE_SOURCE, /UPDATE song_stats SET play_count=0, listen_ms=0, completed=0, last_played_at=0, updated_at=\?[\s\S]{0,120}WHERE play_count<>0 OR listen_ms<>0 OR completed<>0 OR last_played_at<>0/);
  // recent 档：只清 last_played_at
  assert.match(STORE_SOURCE, /UPDATE song_stats SET last_played_at=0, updated_at=\? WHERE last_played_at<>0/);
  // favorite 列不得被清掉
  assert.doesNotMatch(STORE_SOURCE, /UPDATE song_stats SET[^;]*favorite\s*=\s*0[^;]*WHERE last_played_at/);
}

/**
 * 渲染层两档行为 + SQLite 同步。
 * @returns {void}
 */
function testRendererClearHistoryScope() {
  assert.match(STATS_SOURCE, /function clearListenHistory\(scope\)/);
  assert.match(STATS_SOURCE, /var all = scope === 'all'/);
  // all 档删 songs/artists
  assert.match(STATS_SOURCE, /if \(all\) \{ delete stats\.songs\[key\]; continue; \}/);
  assert.match(STATS_SOURCE, /if \(all\) \{ delete stats\.artists\[key\]; continue; \}/);
  // recent 档只归零 lastPlayedAt
  assert.match(STATS_SOURCE, /if \(stats\.songs\[key\]\) stats\.songs\[key\]\.lastPlayedAt = 0;/);
  assert.match(STATS_SOURCE, /if \(stats\.artists\[key\]\) stats\.artists\[key\]\.lastPlayedAt = 0;/);
  // history 恒清空
  assert.match(STATS_SOURCE, /stats\.history = \[\];/);
  // 必须同步 SQLite 镜像
  assert.match(STATS_SOURCE, /syncLocalLibraryDbListenHistoryClear\(all \? 'all' : 'recent'\)/);
  assert.match(STATS_SOURCE, /callLocalLibraryDb\('clearLocalLibraryDbPlayStats', \{ scope: scope === 'all' \? 'all' : 'recent' \}\)/);
}

/**
 * 模态两档按钮 + IPC 通道。
 * @returns {void}
 */
function testModalAndIpcChannels() {
  const HTML_SOURCE = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  assert.match(HTML_SOURCE, /id="listen-history-clear-modal"/);
  assert.match(HTML_SOURCE, /confirmListenHistoryClear\('recent'\)/);
  assert.match(HTML_SOURCE, /confirmListenHistoryClear\('all'\)/);
  assert.match(HTML_SOURCE, /openListenHistoryClearModal\(\)/);
  assert.match(MAIN_SOURCE, /ipcMain\.handle\('stellaflix-local-library-db-read-stats',[\s\S]{0,200}isTrustedMainWindowIpc[\s\S]{0,200}store\.readStats\(payload \|\| \{\}\)/);
  assert.match(MAIN_SOURCE, /ipcMain\.handle\('stellaflix-local-library-db-clear-play',[\s\S]{0,200}isTrustedMainWindowIpc[\s\S]{0,200}store\.clearPlayStats\(payload \|\| \{\}\)/);
  assert.match(PRELOAD_SOURCE, /readLocalLibraryDbStats:[\s\S]{0,80}stellaflix-local-library-db-read-stats/);
  assert.match(PRELOAD_SOURCE, /clearLocalLibraryDbPlayStats:[\s\S]{0,80}stellaflix-local-library-db-clear-play/);
}

test('listen-history clear: store scope', testStoreClearPlayStatsScope);
test('listen-history clear: renderer scope', testRendererClearHistoryScope);
test('listen-history clear: modal + IPC', testModalAndIpcChannels);
