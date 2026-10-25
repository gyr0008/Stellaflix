'use strict';
// 12-folia 适配层守卫（SPEC §8）。28 个缺失宿主符号必须在此一处声明，且语义有断言。
// 关键红线：不得裸读 localLibrarySongs（本仓无声明，浏览器路径会 ReferenceError）。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = path.join(__dirname, '..', 'public', 'js', 'modules', '12-folia', '00-folia-host-shims.js');

// 修 brief 工装笔误：SRC 是路径，vm 里必须跑「读出来的文件内容」（否则 6 个 boot 用例全在断言路径字符串，
// SyntaxError 直接指向路径本身）。切片语义保持与 brief 一致：以首个 */ 之后的内容起算。
function stripHeader(src) {
  return src.slice(src.indexOf('\n', src.indexOf('*/')) + 1);
}

function boot(deps) {
  const store = Object.assign({ setTimeout: () => 0, clearTimeout: () => {}, console: { log: () => {}, warn: () => {} } }, deps);
  store.window = store;
  store.global = store;
  store.document = deps.document || { documentElement: {}, body: { classList: { toggle: () => {}, add: () => {}, remove: () => {} } } };
  store.localStorage = deps.localStorage || (() => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; })();
  const context = vm.createContext(store);
  vm.runInContext(stripHeader(fs.readFileSync(SRC, 'utf8')), context);
  // Node 的 vm 不把 realm 内建 reflect 到 sandbox 对象上：ctx.Map 取不到就会让
  // 「lookup instanceof ctx.Map」拿到 undefined 右边（实测 Node 自身的 Map 跨 realm 也判不中）。
  // 故显式导出被测 realm 的 Map；生产码不为测试去污染 window。
  store.Map = vm.runInContext('Map', context);
  return store;
}

const baseDeps = () => ({
  localPlaylistStore: {
    list: () => [{ id: 'local-playlist:1', name: '我的', songs: ['k1'] }],
    get: id => ({ id, name: '我的', songs: ['k1'] }),
    create: name => ({ id: 'local-playlist:new', name, songs: [] }),
    rename: (id, name) => { globalThis.__renamed = [id, name]; return true; },
    remove: id => { globalThis.__removed = id; return true; },
    resolveSongs: pl => [{ specialLikedSongKey: 'k1', title: 'A' }],
    songRef: song => 'k1',
    save: () => { globalThis.__saved = (globalThis.__saved || 0) + 1; },
  },
  getLocalLibraryTracks: () => [{ specialLikedSongKey: 'k1', title: 'A' }, { specialLikedSongKey: 'k2', title: 'B' }],
  readSpecialLikedSongRefs: () => ['k1'],
  playQueue: [{ specialLikedSongKey: 'k1', title: 'A' }],
  currentIdx: 0,
});

test('28 个符号全部挂上 window 且类型正确', () => {
  const ctx = boot(baseDeps());
  const fns = ['suspendMainRenderLoop', 'resumeMainRenderLoop', 'setUiLanguage', 'uiText', 'cloneSongList',
    'markQueueContentChanged', 'schedulePlaybackProgressUi', 'selectLocalPlaybackPlaylistSource',
    'setLocalPlaybackPlaylistSelection', 'refreshLocalPlaylistSurfaces', 'backupPersistentUiState',
    'setPersistentLocalStorageItem', 'readLocalPlaylists', 'writeLocalPlaylists', 'localPlaylistById',
    'localPlaylistSongs', 'renameLocalPlaylist', 'deleteLocalPlaylist', 'getLocalPlaylistSongLookup',
    'normalizeLocalPlaylistKind', 'releaseIdleGuideCanvasResources', 'isFoliaInterfaceActive',
    'getFoliaWallpaperBoardEffect', 'getShuffledPlayQueueArrays', 'getFoliaLocalLibrarySongs',
    'getFoliaUiLanguage', 'getLocalPlaybackPlaylistSourceName', 'getLocalLibraryPlaybackSelection'];
  for (const name of fns) assert.strictEqual(typeof ctx[name], 'function', name + ' 必须是函数');
  assert.equal(fns.length, 28);
});

test('不得出现裸 localLibrarySongs 读取', () => {
  const src = fs.readFileSync(SRC, 'utf8');
  assert.doesNotMatch(src, /(^|[^.\w])localLibrarySongs\s*(&&|\|\||\.length|\s*\))/m,
    '适配层禁止裸读 localLibrarySongs（全仓无声明）');
});

test('歌单七 shim 走 localPlaylistStore 往返', () => {
  const ctx = boot(baseDeps());
  assert.deepEqual(ctx.readLocalPlaylists().map(p => p.name), ['我的']);
  assert.equal(ctx.localPlaylistById('local-playlist:1').name, '我的');
  assert.deepEqual(ctx.localPlaylistSongs('local-playlist:1').map(s => s.title), ['A']);
  ctx.renameLocalPlaylist('local-playlist:1', '新名');
  assert.deepEqual(globalThis.__renamed, ['local-playlist:1', '新名']);
  ctx.deleteLocalPlaylist('local-playlist:1');
  assert.equal(globalThis.__removed, 'local-playlist:1');
  const lookup = ctx.getLocalPlaylistSongLookup();
  assert.ok(lookup instanceof ctx.Map);
  ctx.writeLocalPlaylists([{ id: 'local-playlist:9', name: 'x', songs: [] }]);
  assert.ok(globalThis.__saved >= 1, 'writeLocalPlaylists 必须落盘');
});

test('special-liked 与 library 两个内置集合在 localPlaylistSongs 里有定义', () => {
  const ctx = boot(baseDeps());
  assert.deepEqual(ctx.localPlaylistSongs('library').map(s => s.title), ['A', 'B']);
  assert.deepEqual(ctx.localPlaylistSongs('special-liked').map(s => s.title), ['A'], '收藏 refs 过滤曲库');
});

test('suspend/resume 形状：置位即挂起，Folia 激活拒启', () => {
  const ctx = boot(baseDeps());
  ctx.__renderLoopState = { suspended: false, scheduled: 0 };
  ctx.__foliaActive = false;
  assert.equal(ctx.suspendMainRenderLoop('folia-enter'), true);
  assert.equal(ctx.__renderLoopState.suspended, true);
  ctx.__foliaActive = true;
  assert.equal(ctx.resumeMainRenderLoop('folia-exit'), false, 'Folia 激活期间不得恢复宿主渲染环');
  ctx.__foliaActive = false;
  assert.equal(ctx.resumeMainRenderLoop('folia-exit'), true);
  assert.equal(ctx.__renderLoopState.suspended, false);
});

test('setUiLanguage 落新键并回读；uiText 恒等中文', () => {
  const ctx = boot(baseDeps());
  assert.equal(ctx.setUiLanguage('en'), 'en');
  assert.equal(ctx.localStorage.getItem('stellaflix-ui-language-v1'), 'en');
  assert.equal(ctx.getFoliaUiLanguage(), 'en');
  ctx.setUiLanguage('zh-CN');
  assert.equal(ctx.getFoliaUiLanguage(), 'zh-CN');
  assert.equal(ctx.uiText('导入音乐文件'), '导入音乐文件');
});

test('backupPersistentUiState 真实落盘（端口跳变历史坑，禁 no-op）', () => {
  const ctx = boot(baseDeps());
  ctx.setPersistentLocalStorageItem('stellaflix-folia-local-visuals-v1', '{"view":"records"}');
  assert.equal(ctx.localStorage.getItem('stellaflix-folia-local-visuals-v1'), '{"view":"records"}');
  assert.ok(ctx.__backups && ctx.__backups['stellaflix-folia-local-visuals-v1'] === '{"view":"records"}',
    '必须把补丁镜像进桌面用户档备份通道');
});

test('releaseIdleGuideCanvasResources 是显式空实现且有注释锚点', () => {
  const src = fs.readFileSync(SRC, 'utf8');
  assert.match(src, /function releaseIdleGuideCanvasResources\(\)\s*\{[\s\S]{0,120}\}/);
  assert.match(src, /视觉引导.*10-17.*删除|10-17.*视觉引导/, '空实现必须写明理由（引导整套已删）');
});
