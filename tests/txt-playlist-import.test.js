'use strict';

/**
 * TXT 歌单导入接线与契约测试
 * 运行：node --test tests/txt-playlist-import.test.js
 *
 * 覆盖：
 * 1) 改动前对照：未加载模块时 window.openTxtPlaylistImport 不存在
 * 2) 解析契约：路径行/裸行/注释/空行/feat 剥离/去重/上限
 * 3) 导入契约：文件 → sfPlatformPlaylistImport.upsertImportedPlaylist 落库，
 *    曲目形状 lx-online + needsCrossPlatformMatch:true + source:''
 * 4) 重复导入：同文件按 id 替换曲目（不产生第二张歌单）
 * 5) 接线：导入弹窗入口 'txt-list' + handler + index.html 挂载
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { Blob } = require('node:buffer');

const appRoot = path.join(__dirname, '..');
const storeSource = fs.readFileSync(path.join(appRoot, 'public', 'js', 'modules', '05-playback', '03b-local-playlist-store.js'), 'utf8');
const ppiSource = fs.readFileSync(path.join(appRoot, 'public', 'js', 'platform-playlist-import.js'), 'utf8');
const txtSource = fs.readFileSync(path.join(appRoot, 'public', 'js', 'txt-playlist-import.js'), 'utf8');
const indexSource = fs.readFileSync(path.join(appRoot, 'public', 'index.html'), 'utf8');

const SAMPLE_TXT = [
  '/storage/emulated/0/Download/青听音乐/伯虎说 (feat.唐伯虎Annie) - 伯爵Johnny、唐伯虎Annie.flac',
  '/storage/emulated/0/Download/青听音乐/须尽欢 - 郑浩.flac',
  '',
  '# 这是注释行',
  '须尽欢 - 郑浩.flac',                       // 与第 2 行同歌：去重（无路径，按裸行处理）
  '/storage/emulated/0/Download/青听音乐/西厢 - 后弦.flac',
  '孤勇者 - 陈奕迅',                          // 裸行：歌名 - 歌手
  '晴天',                                     // 裸行：仅歌名
].join('\n');

function makeSandbox() {
  const calls = { toasts: [] };
  const storage = new Map();
  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    JSON, Math, Date, String, Number, Array, Object, Boolean, Promise, RegExp, Error,
    setTimeout, clearTimeout, encodeURIComponent, decodeURIComponent,
    localStorage: {
      getItem: k => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: k => storage.delete(k),
    },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: false, error: 'NOT_USED' }) }),
    document: {
      getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
      createElement: () => ({ style: {}, appendChild() {}, setAttribute() {}, addEventListener() {} }),
      body: { appendChild() {}, classList: { add() {}, remove() {}, contains: () => false } },
      head: { appendChild() {} },
      addEventListener() {},
    },
    showToast: m => calls.toasts.push(String(m)),
    renderUserPlaylistsList: () => {},
    calls,
  };
  sandbox.window = sandbox;
  sandbox.cloneSong = undefined; // store 有 cloneSong 回退分支
  vm.createContext(sandbox);
  return sandbox;
}

function loadModules(sandbox) {
  vm.runInContext(storeSource, sandbox, { filename: '03b-local-playlist-store.js' });
  vm.runInContext(ppiSource, sandbox, { filename: 'platform-playlist-import.js' });
  vm.runInContext(txtSource, sandbox, { filename: 'txt-playlist-import.js' });
}

function makeFile(text, name) {
  return Object.assign(new Blob([text], { type: 'text/plain' }), { name });
}

test('改动前对照：未加载模块时 TXT 导入钩子不存在', () => {
  const sandbox = makeSandbox();
  vm.runInContext(storeSource, sandbox, { filename: '03b-local-playlist-store.js' });
  vm.runInContext(ppiSource, sandbox, { filename: 'platform-playlist-import.js' });
  assert.strictEqual(sandbox.window.openTxtPlaylistImport, undefined);
  assert.strictEqual(sandbox.window.sfTxtPlaylistImport, undefined);
});

test('解析契约：路径行取文件名、feat 剥离、注释/空行跳过、去重、裸行兼容', () => {
  const sandbox = makeSandbox();
  loadModules(sandbox);
  const parsed = sandbox.window.sfTxtPlaylistImport.parseTxtPlaylist(SAMPLE_TXT);
  assert.strictEqual(parsed.songs.length, 5, '8 行有效输入去重后应得 5 首');
  assert.strictEqual(parsed.duplicates, 1, '须尽欢 重复一次');
  assert.strictEqual(parsed.skipped, 1, '注释行计为跳过');
  // 路径行 + feat 剥离：歌名不带 (feat…) 段（JSON 往返抹平 vm 沙盒跨 realm 原型差）
  assert.deepStrictEqual(JSON.parse(JSON.stringify(parsed.songs[0])), { name: '伯虎说', singer: '伯爵Johnny、唐伯虎Annie' });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(parsed.songs[1])), { name: '须尽欢', singer: '郑浩' });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(parsed.songs[2])), { name: '西厢', singer: '后弦' });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(parsed.songs[3])), { name: '孤勇者', singer: '陈奕迅' });
  // 仅歌名裸行：singer 为空但保留歌曲
  assert.deepStrictEqual(JSON.parse(JSON.stringify(parsed.songs[4])), { name: '晴天', singer: '' });
});

test('解析契约：feat 是唯一歌手来源时收编为歌手', () => {
  const sandbox = makeSandbox();
  loadModules(sandbox);
  const parsed = sandbox.window.sfTxtPlaylistImport.parseTxtPlaylist('起风了 (feat.买辣椒也用券).flac');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(parsed.songs)), [{ name: '起风了', singer: '买辣椒也用券' }]);
});

test('解析契约：上限 1000 首截断', () => {
  const sandbox = makeSandbox();
  loadModules(sandbox);
  const lines = [];
  for (let i = 0; i < 1200; i++) lines.push('测试歌' + i + ' - 歌手' + i);
  const parsed = sandbox.window.sfTxtPlaylistImport.parseTxtPlaylist(lines.join('\n'));
  assert.strictEqual(parsed.songs.length, 1000);
  assert.strictEqual(parsed.truncated, true);
  assert.strictEqual(parsed.songs[999].name, '测试歌999');
});

test('导入契约：文件 → 落库，曲目形状 lx-online + needsCrossPlatformMatch', async () => {
  const sandbox = makeSandbox();
  loadModules(sandbox);
  const result = await sandbox.window.openTxtPlaylistImport({ files: [makeFile(SAMPLE_TXT, '古风.txt')] });
  assert.strictEqual(result.ok, true);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(result.names)), ['古风']);
  assert.strictEqual(result.songCount, 5);
  // 落库形状
  const lists = sandbox.window.localPlaylistStore.list();
  const stored = lists.find(pl => pl.platformImportKey === 'txt_古风');
  assert.ok(stored, '本地歌单应带 txt_ 前缀 platformImportKey 落库');
  assert.strictEqual(stored.name, '古风');
  assert.strictEqual(stored.songs.length, 5);
  assert.strictEqual(stored.creator, '平台导入');
  const song = stored.songs[0];
  assert.strictEqual(song.type, 'lx-online');
  assert.strictEqual(song.needsCrossPlatformMatch, true);
  assert.strictEqual(song.source, '');
  assert.strictEqual(song.name, '伯虎说');
  assert.strictEqual(song.singer, '伯爵Johnny、唐伯虎Annie');
  assert.ok(song.songmid, '合成 songmid 不得为空');
  assert.strictEqual(song.lxPlaylistName, '古风');
  // songmid 稳定性：同名歌重复导入后仍可被键替换
  assert.strictEqual(new Set(stored.songs.map(s => s.songmid)).size, 5, 'songmid 应全列唯一');
});

test('重复导入：同文件名按 id 替换曲目，不产生第二张歌单', async () => {
  const sandbox = makeSandbox();
  loadModules(sandbox);
  await sandbox.window.openTxtPlaylistImport({ files: [makeFile(SAMPLE_TXT, '古风.txt')] });
  const shorter = '须尽欢 - 郑浩.flac\n西厢 - 后弦.flac';
  await sandbox.window.openTxtPlaylistImport({ files: [makeFile(shorter, '古风.txt')] });
  const lists = sandbox.window.localPlaylistStore.list();
  const matches = lists.filter(pl => pl.platformImportKey === 'txt_古风');
  assert.strictEqual(matches.length, 1, '同 key 只保留一张歌单');
  assert.strictEqual(matches[0].songs.length, 2, '曲目应被替换为 2 首');
  assert.strictEqual(matches[0].songs[0].name, '须尽欢');
});

test('导入失败契约：无有效歌曲时报错且不落库', async () => {
  const sandbox = makeSandbox();
  loadModules(sandbox);
  const result = await sandbox.window.openTxtPlaylistImport({ files: [makeFile('# 只有注释\n\n', '空清单.txt')] });
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.failed, 1);
  assert.strictEqual(sandbox.window.localPlaylistStore.list().filter(pl => pl.name === '空清单').length, 0);
});

test('接线：弹窗入口 txt-list + handler 委托 + index.html 挂载', () => {
  const sandbox = makeSandbox();
  loadModules(sandbox);
  assert.strictEqual(typeof sandbox.window.openTxtPlaylistImport, 'function');
  // 弹窗入口按钮
  assert.ok(ppiSource.includes("action: 'txt-list'"), '导入弹窗应含 TXT 歌单入口');
  assert.ok(ppiSource.includes("action === 'txt-list' && typeof global.openTxtPlaylistImport === 'function'"), '入口应委托 openTxtPlaylistImport');
  // index.html 挂载顺序：txt 模块在 platform-playlist-import 之后
  const ppiAt = indexSource.indexOf('js/platform-playlist-import.js');
  const txtAt = indexSource.indexOf('js/txt-playlist-import.js');
  assert.ok(ppiAt > -1, 'index.html 应挂载 platform-playlist-import.js');
  assert.ok(txtAt > ppiAt, 'txt-playlist-import.js 应在 platform-playlist-import.js 之后挂载');
});
