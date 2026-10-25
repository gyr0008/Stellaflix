'use strict';
// 12-folia 适配层守卫（SPEC §8 + Task2 修复轮裁定）。
// 28 个缺失宿主符号必须在此一处声明；修复轮 1/5 追加「参照库原名原形状」直读导出（C3），
// 且每个修复点都有语义断言（byKey 形状 / resolveSongs 第二形参 / 曲池身份快照 / 歌单 diff 写回）。
// 关键红线：不得裸读 localLibrarySongs（本仓无声明，浏览器路径会 ReferenceError）。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = path.join(__dirname, '..', 'public', 'js', 'modules', '12-folia', '00-folia-host-shims.js');

// 修 brief 工装笔误：SRC 是路径，vm 里必须跑「读出来的文件内容」（否则 boot 用例全在断言路径字符串）。
function stripHeader(src) {
  return src.slice(src.indexOf('\n', src.indexOf('*/')) + 1);
}

// I7：setTimeout 不能桩成 () => 0（那样去抖 flush 分支在测试里从不执行）。
// 可控 fake timer：记录回调，测试里手动推进。
function makeTimers() {
  const pending = new Map();
  let nextId = 1;
  return {
    setTimeout: (cb) => { const id = nextId++; pending.set(id, cb); return id; },
    clearTimeout: (id) => { pending.delete(id); },
    advance: () => { const cbs = Array.from(pending.values()); pending.clear(); cbs.forEach((cb) => cb()); return cbs.length; },
    size: () => pending.size,
  };
}

function boot(deps) {
  const timers = makeTimers();
  const store = Object.assign({ setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, console: { log: () => {}, warn: () => {} } }, deps);
  store.window = store;
  store.global = store;
  store.document = deps.document || { documentElement: {}, body: { classList: { toggle: () => {}, add: () => {}, remove: () => {} } } };
  store.localStorage = deps.localStorage || (() => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; })();
  const context = vm.createContext(store);
  vm.runInContext(stripHeader(fs.readFileSync(SRC, 'utf8')), context);
  store.__advanceTimers = timers.advance;
  store.__pendingTimers = timers.size;
  return store;
}

// 曲库桩：getLocalLibraryTracks 每次新建数组（与真实 13-local-library-engine.js:131-138 同形）。
const libTracks = () => ([{ localKey: 'k1', specialLikedSongKey: 'k1', title: 'A' }, { localKey: 'k2', specialLikedSongKey: 'k2', title: 'B' }]);

const baseDeps = () => ({
  localPlaylistStore: {
    list: () => [{ id: 'local-playlist:1', name: '我的', songs: [{ localKey: 'k1' }] }],
    // 真实 store 的 get=findById 按裸 id 精确匹配、未命中返回 null（03b-local-playlist-store.js:90-97）。
    get: (id) => {
      const key = String(id);
      if (key !== 'local-playlist:1' && key !== '1') return null;
      return { id: 'local-playlist:1', name: '我的', songs: [{ localKey: 'k1' }] };
    },
    create: (name) => ({ id: 'local-playlist:new', name, songs: [] }),
    rename: (id, name) => { globalThis.__renamed = [id, name]; return true; },
    remove: (id) => { globalThis.__removed = id; return true; },
    // C2 工装裁定：mock 签名与真实 store 同形 (idOrPlaylist, library)，
    // 且复刻真实行为「带 localKey 的条目在不传 library 时走不到 fresh → missingCount++ 被丢弃」。
    // 否则 C2 修复在测试里永远绿（验的是 mock 而不是语义）。
    resolveSongs: (idOrPlaylist, library) => {
      const pl = (idOrPlaylist && typeof idOrPlaylist === 'object') ? idOrPlaylist : null;
      const stored = pl && Array.isArray(pl.songs) ? pl.songs : [];
      const byKey = Object.create(null);
      (Array.isArray(library) ? library : []).forEach((track) => { if (track && track.localKey) byKey[track.localKey] = track; });
      const songs = [];
      let missingCount = 0;
      stored.forEach((song) => {
        if (!song) return;
        if (song.localKey) {
          const fresh = byKey[song.localKey];
          if (fresh) songs.push(fresh); else missingCount++;
          return;
        }
        songs.push(song);
      });
      return { songs, missingCount };
    },
    songRef: (song) => (song && song.localKey ? 'lk:' + song.localKey : ''),
    save: () => { globalThis.__saved = (globalThis.__saved || 0) + 1; },
  },
  getLocalLibraryTracks: libTracks,
  readSpecialLikedSongRefs: () => ['k1'],
  playQueue: [{ localKey: 'k1', specialLikedSongKey: 'k1', title: 'A' }],
  currentIdx: 0,
});

test('符号清单挂上 window 且类型正确（get* 形态 28 个）', () => {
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
});

test('不得出现裸 localLibrarySongs 读取', () => {
  const src = fs.readFileSync(SRC, 'utf8');
  assert.doesNotMatch(src, /(^|[^.\w])localLibrarySongs\s*(&&|\|\||\.length|\s*\))/m,
    '适配层禁止裸读 localLibrarySongs（全仓无声明）');
});

test('C1 getLocalPlaylistSongLookup 返回 byKey 形状（参照库 folia-host.js:139/226/249 按 lookup.byKey[id] 取用）', () => {
  const ctx = boot(baseDeps());
  const lookup = ctx.getLocalPlaylistSongLookup();
  assert.ok(lookup && lookup.byKey && typeof lookup.byKey === 'object', '必须是 { byKey: {...} }，Map 会让点歌命令面全灭 TRACK_NOT_FOUND');
  assert.equal(lookup.byKey['k1'].title, 'A');
  assert.equal(lookup.byKey['k2'].title, 'B');
  assert.equal(lookup.byKey['missing-id'], undefined);
  ctx.setLocalPlaybackPlaylistSelection('local-playlist:1');
  const scoped = ctx.getLocalPlaylistSongLookup();
  assert.equal(scoped.byKey['k1'].title, 'A', '默认 selection 是 library，切到用户歌单后 lookup 要跟着变');
  assert.equal(scoped.byKey['k2'], undefined);
});

test('C2 localPlaylistSongs 必须把本地曲池作为第二形参喂给 resolveSongs', () => {
  let seenLibrary = null;
  const deps = baseDeps();
  deps.localPlaylistStore.resolveSongs = (idOrPlaylist, library) => { seenLibrary = library; return { songs: [], missingCount: 0 }; };
  const ctx = boot(deps);
  ctx.localPlaylistSongs('local-playlist:1');
  assert.ok(Array.isArray(seenLibrary), 'resolveSongs(idOrPlaylist, library)：不传 library 时带 localKey 的条目会被 missingCount 丢弃');
  assert.equal(seenLibrary.length, 2, '第二形参应为本地曲池数组');
});

test('C2 用户歌单往返：不传 library 就丢条目的真实行为可被断言（经同形 mock）', () => {
  const ctx = boot(baseDeps());
  assert.deepEqual(ctx.localPlaylistSongs('local-playlist:1').map(s => s.title), ['A'],
    '真实 store（03b:247-262）会丢弃取不到 fresh 的 localKey 条目——修复后必须拿得到');
});

test('歌单 shim 走 localPlaylistStore 往返（rename/remove/lookup/save）', () => {
  const ctx = boot(baseDeps());
  assert.deepEqual(ctx.readLocalPlaylists().map(p => p.name), ['我的']);
  assert.equal(ctx.localPlaylistById('local-playlist:1').name, '我的');
  ctx.renameLocalPlaylist('local-playlist:1', '新名');
  assert.deepEqual(globalThis.__renamed, ['local-playlist:1', '新名']);
  ctx.deleteLocalPlaylist('local-playlist:1');
  assert.equal(globalThis.__removed, 'local-playlist:1');
  ctx.writeLocalPlaylists([{ id: 'local-playlist:9', name: 'x', songs: [] }]);
  assert.ok(globalThis.__saved >= 1, 'writeLocalPlaylists 必须落盘');
});

test('special-liked 与 library 两个内置集合在 localPlaylistSongs 里有定义', () => {
  const ctx = boot(baseDeps());
  assert.deepEqual(ctx.localPlaylistSongs('library').map(s => s.title), ['A', 'B']);
  assert.deepEqual(ctx.localPlaylistSongs('special-liked').map(s => s.title), ['A'], '收藏 refs 过滤曲库');
});

test('C3 参照库原名原形状导出：uiLanguage/localLibraryPlaybackSelection 按值可读', () => {
  const ctx = boot(baseDeps());
  assert.equal(ctx.uiLanguage, 'zh-CN', 'folia-host.js:132 按值读 global.uiLanguage');
  ctx.setUiLanguage('en');
  assert.equal(ctx.uiLanguage, 'en', 'setUiLanguage 之后 getter 必须立刻可见');
  ctx.setUiLanguage('zh-CN');
  assert.equal(ctx.uiLanguage, 'zh-CN');
  assert.equal(ctx.localLibraryPlaybackSelection, 'library', 'folia-host.js:121 按值读并喂给 normalizeLocalPlaylistKind');
  ctx.setLocalPlaybackPlaylistSelection('local-playlist:1');
  assert.equal(ctx.localLibraryPlaybackSelection, 'local-playlist:1', 'setter 写入后外部按值必须读得到');
});

test('C3 参照库原名原形状导出：localPlaybackPlaylistSourceName(id) 函数（:123 typeof 后带一个 id 形参调用）', () => {
  const ctx = boot(baseDeps());
  assert.equal(typeof ctx.localPlaybackPlaylistSourceName, 'function');
  // SPEC §8 常量口径：本仓无双曲池源选择 UI，special-liked → 收藏、其余 → 本地曲库；不是漏实现。
  assert.equal(ctx.localPlaybackPlaylistSourceName('special-liked'), '收藏');
  assert.equal(ctx.localPlaybackPlaylistSourceName('library'), '本地曲库');
  assert.equal(ctx.localPlaybackPlaylistSourceName('local-playlist:1'), '本地曲库');
});

test('C3 参照库原名原形状导出：shuffledPlayQueueArrays 是真 WeakSet（:636/:704 调 .add；参照库 app.js:29108 同形）', () => {
  const ctx = boot(baseDeps());
  assert.ok(ctx.shuffledPlayQueueArrays && typeof ctx.shuffledPlayQueueArrays.add === 'function', '.add 必须存在，否则参照库 addToQueue/setQueue 直接 TypeError');
  assert.equal(typeof ctx.shuffledPlayQueueArrays.has, 'function');
  const arr = [{ localKey: 'k1' }];
  ctx.shuffledPlayQueueArrays.add(arr);
  assert.equal(ctx.shuffledPlayQueueArrays.has(arr), true);
  assert.equal(ctx.shuffledPlayQueueArrays.has([{ localKey: 'k1' }]), false, 'WeakSet 语义=数组身份，不是内容');
});

test('C3 参照库原名原形状导出：wallpaperBoardEffect 挂 null（参照库 app.js:45490 自身初值即 null；:353/:567 均有真值保护）', () => {
  const ctx = boot(baseDeps());
  assert.equal(ctx.wallpaperBoardEffect, null, '裁定：不凭空造没人消费的假适配器；Folia 态与壁纸层互斥留给 Task 6 用真实开关（fx.wallpaperMode/coverWallpaper）做');
});

test('I4 getFoliaLocalLibrarySongs 在同一曲库 revision 下返回同一数组引用（参照库把数组身份当哨兵：folia-host.js:106/232/250）', () => {
  let revision = 3;
  const deps = baseDeps();
  deps.getLocalLibraryStats = () => ({ ready: true, revision, rootCount: 1, trackCount: 2 });
  const ctx = boot(deps);
  const first = ctx.getFoliaLocalLibrarySongs();
  const second = ctx.getFoliaLocalLibrarySongs();
  assert.equal(first, second, 'revision 不变 → 同一引用；否则 syncRevisions 每次 libraryRevision++，增量事件全被丢弃');
  revision = 4;
  const third = ctx.getFoliaLocalLibrarySongs();
  assert.notEqual(third, first, 'revision 变化 → 新引用');
  assert.deepEqual(third.map(s => s.title), ['A', 'B']);
});

test('I5 writeLocalPlaylists diff 写回：删一首 + 加一首能往返且真调用 store（复刻参照库 :735-736 活对象模式）', () => {
  const calls = { added: [], removed: [], saved: 0 };
  const playlists = [{ id: 'pl-9', name: 't', songs: [{ localKey: 'k1' }, { localKey: 'k2' }] }];
  const findById = (id) => playlists.find(pl => pl.id === String(id)) || null;
  const deps = baseDeps();
  deps.localPlaylistStore = {
    list: () => playlists.slice(),
    get: findById,
    songRef: (song) => (song && song.localKey ? 'lk:' + song.localKey : ''),
    addSong: (id, song) => { const pl = findById(id); if (!pl) return { ok: false, error: 'PLAYLIST_NOT_FOUND' }; calls.added.push([id, song.localKey]); pl.songs.unshift(Object.assign({}, song)); return { ok: true, added: 1 }; },
    removeSong: (id, ref) => { const pl = findById(id); if (!pl) return { ok: false, error: 'PLAYLIST_NOT_FOUND' }; const before = pl.songs.length; pl.songs = pl.songs.filter(s => s.localKey !== String(ref)); calls.removed.push([id, String(ref)]); return pl.songs.length !== before ? { ok: true } : { ok: false, error: 'SONG_NOT_IN_PLAYLIST' }; },
    save: () => { calls.saved += 1; return true; },
  };
  const ctx = boot(deps);
  const live = ctx.localPlaylistById('pl-9');
  assert.ok(live, '前置：活对象可达');
  live.songRefs = ['k2', 'k5']; // 参照库模式：桥接核心在活对象上改 songRefs，再 writeLocalPlaylists(readLocalPlaylists())
  ctx.writeLocalPlaylists(ctx.readLocalPlaylists());
  assert.deepEqual(calls.removed, [['pl-9', 'k1']], '当前 refs 里多余的 key 必须走 removeSong');
  assert.deepEqual(calls.added, [['pl-9', 'k5']], 'source refs 里新增的 key 必须走 addSong');
  assert.deepEqual(findById('pl-9').songs.map(s => s.localKey).slice().sort(), ['k2', 'k5']);
  assert.ok(calls.saved >= 1, 'diff 完成后必须 save 落盘');
});

test('normalizeLocalPlaylistKind 裸 id ↔ 前缀形态互认（原 slice 回填是恒等死代码）', () => {
  const ctx = boot(baseDeps());
  assert.equal(ctx.normalizeLocalPlaylistKind('local-playlist:1'), 'local-playlist:1');
  assert.equal(ctx.normalizeLocalPlaylistKind('1'), 'local-playlist:1', 'store 认识的裸 id → 补前缀规范形态（参照库 folia-host.js:122 靠前缀判定用户歌单）');
  assert.deepEqual(ctx.localPlaylistSongs('1').map(s => s.title), ['A'], '裸 id 经归一后整条取歌链路可用');
  assert.equal(ctx.normalizeLocalPlaylistKind('library'), 'library');
  assert.equal(ctx.normalizeLocalPlaylistKind('special-liked'), 'special-liked');
  assert.equal(ctx.normalizeLocalPlaylistKind(''), 'library');
  assert.equal(ctx.normalizeLocalPlaylistKind('mystery'), 'mystery', 'store 不认识的未知值原样返回，不臆造前缀');
});

test('getShuffledPlayQueueArrays 只读不重排（SPEC §8）：无洗牌产物时不得按 currentIdx 自排', () => {
  const ctx = boot(baseDeps());
  const out = ctx.getShuffledPlayQueueArrays();
  assert.equal(out.current.length, 0, '没有 __stellaflixShuffledQueueCache 时适配层不得重排队列');
  assert.deepEqual(out.rest.map(s => s.title), ['A'], '当前队列原样只读');
  ctx.__stellaflixShuffledQueueCache = { current: [{ localKey: 'k3', title: 'C' }], rest: [{ localKey: 'k4', title: 'D' }] };
  const cached = ctx.getShuffledPlayQueueArrays();
  assert.deepEqual(cached.current.map(s => s.title), ['C']);
  assert.deepEqual(cached.rest.map(s => s.title), ['D']);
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

test('backupPersistentUiState：localStorage 与 __backups 同步写；宿主镜像钩子走去抖 flush（本仓暂无跨 origin 磁盘桥，命名照实）', () => {
  const mirrored = [];
  const deps = baseDeps();
  deps.__foliaMirrorUiState = (mirror) => mirrored.push(Object.assign({}, mirror));
  const ctx = boot(deps);
  ctx.backupPersistentUiState({ 'stellaflix-folia-local-visuals-v1': '{"view":"records"}' });
  assert.equal(ctx.localStorage.getItem('stellaflix-folia-local-visuals-v1'), '{"view":"records"}', 'localStorage 同步写');
  assert.equal(ctx.__backups['stellaflix-folia-local-visuals-v1'], '{"view":"records"}', '__backups 镜像同步写');
  assert.equal(mirrored.length, 0, '去抖：定时器未推进前不得调宿主钩子');
  assert.equal(ctx.__advanceTimers(), 1, '必须确实挂着一个待触发的去抖定时器');
  assert.equal(mirrored.length, 1, '定时器推进后必须把镜像交给宿主钩子（禁 no-op）');
  assert.equal(mirrored[0]['stellaflix-folia-local-visuals-v1'], '{"view":"records"}');
  ctx.backupPersistentUiState({ 'stellaflix-folia-local-lattice-v1': '{}' }, { immediate: true });
  assert.equal(mirrored.length, 2, 'immediate:true 必须同步 flush');
  assert.equal(ctx.__pendingTimers(), 0, 'immediate 路径不得留下挂起定时器');
});

test('setPersistentLocalStorageItem 写 localStorage 并经 backupPersistentUiState 镜像（本仓唯一声明处）', () => {
  const mirrored = [];
  const deps = baseDeps();
  deps.__foliaMirrorUiState = () => mirrored.push(1);
  const ctx = boot(deps);
  ctx.setPersistentLocalStorageItem('stellaflix-folia-local-visuals-v1', '{"view":"records"}');
  assert.equal(ctx.localStorage.getItem('stellaflix-folia-local-visuals-v1'), '{"view":"records"}');
  assert.equal(ctx.__backups['stellaflix-folia-local-visuals-v1'], '{"view":"records"}');
  assert.equal(mirrored.length, 0);
  ctx.__advanceTimers();
  assert.equal(mirrored.length, 1, '单键路径同样走真实镜像（400ms 去抖）');
});

test('releaseIdleGuideCanvasResources 是显式空实现且有注释锚点', () => {
  const src = fs.readFileSync(SRC, 'utf8');
  assert.match(src, /function releaseIdleGuideCanvasResources\(\)\s*\{[\s\S]{0,120}\}/);
  assert.match(src, /视觉引导.*10-17.*删除|10-17.*视觉引导/, '空实现必须写明理由（引导整套已删）');
});

test('11-main-loop 挂起闸：置位后排帧必须走 setTimeout 而不是 rAF', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'modules', '11-main-loop.js'), 'utf8');
  assert.match(src, /var mainRenderLoopSuspended = false;/, '缺挂起布尔');
  assert.match(src, /function __foliaSuspendMainRenderLoop\(reason\)/, '缺挂起入口');
  assert.match(src, /function __foliaResumeMainRenderLoop\(reason\)/, '缺恢复入口');
  assert.match(src, /mainRenderLoopSuspended\s*&&\s*delay === 0|delay = Math\.max\(delay,\s*0\)[\s\S]{0,240}mainRenderLoopSuspended/,
    '排帧调度必须在挂起时退化为不跑 rAF');
  assert.match(src, /renderPerfState\.mode = 'suspended'/, '挂起态要写进渲染性能状态，供功耗面板读');
});

test('挂起闸不影响非 Folia 路径（深后台判定原语义保持）', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'modules', '11-main-loop.js'), 'utf8');
  assert.match(src, /function mainLoopDeepBackgroundSleeping\(\)/, '原深后台闸不许删');
  assert.match(src, /if \(mainLoopBackgroundTimer\) return;/, '原 setTimeout 去重闸不许删');
});
