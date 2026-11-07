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
// Task 5e（m3）：key 桩按本仓真实符号 —— specialLikedSongKey 产 `local-key:<localKey>`
//（05-playback/21-local-special-liked.js:32-38），store 侧 songRef 产 `lk:<localKey>`（03b:43-47）。
const libTracks = () => ([{ localKey: 'k1', specialLikedSongKey: 'local-key:k1', title: 'A' }, { localKey: 'k2', specialLikedSongKey: 'local-key:k2', title: 'B' }]);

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
  // 真实实现（21-local-special-liked.js:32-50）：key 带 `local-key:` 前缀、引用是对象。
  specialLikedSongKey: (song) => (song && song.localKey ? 'local-key:' + song.localKey : ''),
  readSpecialLikedSongRefs: () => [{ key: 'local-key:k1', path: '', name: 'A', artist: '' }],
  playQueue: [{ localKey: 'k1', specialLikedSongKey: 'local-key:k1', title: 'A' }],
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
  // Task 5e B1 之后 readLocalPlaylists 在 vm 域内新建桥接形状数组；用宿主域 `[...]` 取快照再比，
  // 否则跨 realm 的 Array.prototype 会让严格 deepEqual 误报（宿主侧只靠 Array.isArray/length 消费，无真实缺陷）。
  assert.deepEqual([...ctx.readLocalPlaylists()].map(p => p.name), ['我的']);
  assert.equal(ctx.localPlaylistById('local-playlist:1').name, '我的');
  ctx.renameLocalPlaylist('local-playlist:1', '新名');
  assert.deepEqual(globalThis.__renamed, ['local-playlist:1', '新名']);
  ctx.deleteLocalPlaylist('local-playlist:1');
  assert.equal(globalThis.__removed, 'local-playlist:1');
  // MI-4（Task 5f）：落盘只在「真的写过」时补一次。这一档 store 连 addSong/removeSong 都没有，
  // 未知歌单 id 又取不到活对象 —— 一个字节都没动，就不该反过来空盖一遍全盘。
  // 真实写回后的落盘由下面 I5 两档（replaceSongs / diff）各自断言。
  const savedBefore = globalThis.__saved || 0;
  ctx.writeLocalPlaylists([{ id: 'local-playlist:9', name: 'x', songs: [] }]);
  assert.equal(globalThis.__saved || 0, savedBefore, '无写入口 + 未知歌单 → 一笔未写，不得空落盘');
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
  // Task 5e（m5）：播放用户歌单时源名必须是该歌单 name（参照 app.js:22268-22276），不再恒回「本地曲库」。
  assert.equal(ctx.localPlaybackPlaylistSourceName('local-playlist:1'), '我的');
  assert.equal(ctx.localPlaybackPlaylistSourceName('my-unknown'), '本地曲库');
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

test('MA-2 wallpaperBoardEffect 是真适配器：setPaused 委派背景板暂停通道（不再挂 null）', () => {
  const seen = [];
  const deps = baseDeps();
  deps.setCoverWallpaperBoardPaused = (p) => { seen.push(p); };
  const ctx = boot(deps);
  const eff = ctx.wallpaperBoardEffect;
  assert.ok(eff && typeof eff.setPaused === 'function',
    '01-folia-host.js:363 要 .setPaused(bool)；挂 null 会让进出两向的暂停/恢复全部落空（评审 MA-2）');
  eff.setPaused(true);   // 进 Folia：setOriginalVisualsVisible(false)
  eff.setPaused(false);  // 出 Folia：setOriginalVisualsVisible(true)
  assert.deepEqual(seen, [true, false], '进出两向都必须真的转成背景板暂停/恢复，且实参原样传下去');
});

test('MA-2 背景板模块缺席时 setPaused 静默降级（裁剪页/vm 无该全局）', () => {
  const ctx = boot(baseDeps());
  assert.ok(ctx.wallpaperBoardEffect && typeof ctx.wallpaperBoardEffect.setPaused === 'function');
  assert.doesNotThrow(() => { ctx.wallpaperBoardEffect.setPaused(true); ctx.wallpaperBoardEffect.setPaused(false); });
});

test('MA-2 暂停通道抛错不得打断界面切换（host :363 无 try/catch，适配器是唯一护栏）', () => {
  const deps = baseDeps();
  deps.setCoverWallpaperBoardPaused = () => { throw new Error('board gone'); };
  const ctx = boot(deps);
  assert.doesNotThrow(() => { ctx.wallpaperBoardEffect.setPaused(true); },
    '暂停只是省渲染的优化；抛出去会让 setInterface 整个失败');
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

test('I5 writeLocalPlaylists 保序写回：store 带 replaceSongs 时按 refs 的**顺序**整体替换（Task 5d，不再 .sort() 掩盖）', () => {
  const calls = { added: [], removed: [], replaced: [], saved: 0 };
  const playlists = [{ id: 'pl-9', name: 't', songs: [{ localKey: 'k1' }, { localKey: 'k2' }] }];
  const findById = (id) => playlists.find(pl => pl.id === String(id)) || null;
  const deps = baseDeps();
  // Task 5f（BL-1）后写回只认「曲池里的活对象」或「该歌单已存成员」，解析不到就整笔拒写。
  // 目标 refs 里的 k5 是新加歌，必须真的在本地曲池里（参照真机：加歌入口给的就是池内曲目）。
  deps.getLocalLibraryTracks = () => libTracks().concat([{ localKey: 'k5', specialLikedSongKey: 'local-key:k5', title: 'E' }]);
  deps.localPlaylistStore = {
    list: () => playlists.slice(),
    get: findById,
    songRef: (song) => (song && song.localKey ? 'lk:' + song.localKey : ''),
    // 03b-local-playlist-store.js 的 replaceSongs 形状（Task 5d 新增入口）：按传入数组的**逐位顺序**落盘 + 去重。
    replaceSongs: (id, list) => {
      const pl = findById(id);
      if (!pl) return { ok: false, error: 'PLAYLIST_NOT_FOUND' };
      const seen = [];
      pl.songs = [];
      (Array.isArray(list) ? list : []).forEach((song) => {
        const key = song && song.localKey;
        if (!key || seen.indexOf(key) >= 0) return;
        seen.push(key);
        pl.songs.push(Object.assign({}, song));
      });
      pl.trackCount = pl.songs.length;
      calls.replaced.push([id, pl.songs.map(s => s.localKey)]);
      return { ok: true, replaced: true, count: pl.songs.length };
    },
    addSong: (id, song) => { calls.added.push([id, song.localKey]); },
    removeSong: (id, ref) => { calls.removed.push([id, String(ref)]); },
    save: () => { calls.saved += 1; return true; },
  };
  const ctx = boot(deps);
  const live = ctx.localPlaylistById('pl-9');
  assert.ok(live, '前置：活对象可达');
  live.songRefs = ['k2', 'k5']; // 参照库模式：桥接核心在活对象上改 songRefs，再 writeLocalPlaylists(readLocalPlaylists())
  ctx.writeLocalPlaylists(ctx.readLocalPlaylists());

  assert.deepEqual(findById('pl-9').songs.map(s => s.localKey), ['k2', 'k5'],
    'refs 的顺序就是落盘顺序（Task 2 用 .sort() 才让这条绿，掩盖的正是顺序不保）');
  assert.deepEqual(calls.replaced, [['pl-9', ['k2', 'k5']]], '只走整体替换这一次，参数就是目标顺序');
  assert.deepEqual(calls.added, [], '有保序入口时不再逐首 addSong');
  assert.deepEqual(calls.removed, [], '有保序入口时不再逐首 removeSong');
  assert.ok(calls.saved >= 1, '替换完成后仍然 save 落盘（持久化语义不变）');

  ctx.writeLocalPlaylists(ctx.readLocalPlaylists());
  assert.equal(calls.replaced.length, 1, '成员与顺序都已一致 → 幂等跳过，不空替换不空写盘');
});

test('I5 writeLocalPlaylists 降级档：store 不带 replaceSongs 时退回 diff 写回（成员往返，顺序如实为反）', () => {
  const calls = { added: [], removed: [], saved: 0 };
  const playlists = [{ id: 'pl-9', name: 't', songs: [{ localKey: 'k1' }, { localKey: 'k2' }] }];
  const findById = (id) => playlists.find(pl => pl.id === String(id)) || null;
  const deps = baseDeps();
  // 同上（Task 5f BL-1）：新增成员必须来自本地曲池，否则解析不到 → 整笔拒写。
  deps.getLocalLibraryTracks = () => libTracks().concat([{ localKey: 'k5', specialLikedSongKey: 'local-key:k5', title: 'E' }]);
  deps.localPlaylistStore = {
    list: () => playlists.slice(),
    get: findById,
    songRef: (song) => (song && song.localKey ? 'lk:' + song.localKey : ''),
    addSong: (id, song) => { const pl = findById(id); if (!pl) return { ok: false, error: 'PLAYLIST_NOT_FOUND' }; calls.added.push([id, song.localKey]); pl.songs.unshift(Object.assign({}, song)); return { ok: true, added: 1 }; },
    removeSong: (id, ref) => { const pl = findById(id); if (!pl) return { ok: false, error: 'PLAYLIST_NOT_FOUND' }; const before = pl.songs.length; pl.songs = pl.songs.filter(s => s.localKey !== String(ref)); calls.removed.push([id, String(ref)]); return pl.songs.length !== before ? { ok: true } : { ok: false, error: 'SONG_NOT_IN_PLAYLIST' }; },
    save: () => { calls.saved += 1; return true; },
  };
  assert.equal(typeof deps.localPlaylistStore.replaceSongs, 'undefined', '夹具前提：这一档就是「裁剪页/别家实现」的 store 形状');
  const ctx = boot(deps);
  const live = ctx.localPlaylistById('pl-9');
  assert.ok(live, '前置：活对象可达');
  live.songRefs = ['k2', 'k5']; // 参照库模式：桥接核心在活对象上改 songRefs，再 writeLocalPlaylists(readLocalPlaylists())
  ctx.writeLocalPlaylists(ctx.readLocalPlaylists());
  assert.deepEqual(calls.removed, [['pl-9', 'k1']], '当前 refs 里多余的 key 必须走 removeSong');
  assert.deepEqual(calls.added, [['pl-9', 'k5']], 'source refs 里新增的 key 必须走 addSong');
  // 顺序如实断言（原先是 .slice().sort() 掩盖）：addSong 的 unshift 语义（03b:212）把新增顶到最前，
  // 所以这一档只能保证成员往返、不能保证顺序 —— 精确顺序往返由上一轮的 replaceSongs 负责，
  // 桥端可观测的同一条不变量见 tests/folia-bridge-invariants.test.js「五曲目经桥接重排」。
  assert.deepEqual(findById('pl-9').songs.map(s => s.localKey), ['k5', 'k2']);
  assert.ok(calls.saved >= 1, 'diff 完成后必须 save 落盘');
});

test('I5 writeLocalPlaylists 拒写档：目标成员两处都解析不到（不在曲池、也不在该单已存成员）→ 整笔不写、带 code 上抛（BL-1/MA-3，Task 5f）', () => {
  const calls = { added: [], removed: [], replaced: [], saved: 0 };
  const playlists = [{ id: 'pl-9', name: 't', songs: [{ localKey: 'k1' }, { localKey: 'k2' }] }];
  const findById = (id) => playlists.find(pl => pl.id === String(id)) || null;
  const deps = baseDeps();
  deps.localPlaylistStore = {
    list: () => playlists.slice(),
    get: findById,
    songRef: (song) => (song && song.localKey ? 'lk:' + song.localKey : ''),
    replaceSongs: (id, list) => { calls.replaced.push([id, (list || []).map(s => s && s.localKey)]); return { ok: true, replaced: true }; },
    addSong: (id, song) => { calls.added.push([id, song.localKey]); return { ok: true, added: 1 }; },
    removeSong: (id, ref) => { calls.removed.push([id, String(ref)]); return { ok: true }; },
    save: () => { calls.saved += 1; return true; },
  };
  const ctx = boot(deps);
  const live = ctx.localPlaylistById('pl-9');
  assert.ok(live, '前置：活对象可达');
  // 'ghost' 既不在本地曲池（只有 k1/k2），也不是 pl-9 的已存成员 —— 正是 BL-1 里被造壳覆写的那一类。
  live.songRefs = ['k2', 'ghost'];
  assert.throws(() => ctx.writeLocalPlaylists(ctx.readLocalPlaylists()),
    (err) => err && err.code === 'TRACK_UNRESOLVED',
    '解析不到身份必须整笔拒写，且 code 要交给桥端（host :777 靠 error.code 映射响应错误码）');
  assert.deepEqual(calls.replaced, [], '校验发生在落盘之前：不得先改一半再报错');
  assert.deepEqual(calls.added, [], '拒写档不得逐首 addSong');
  assert.deepEqual(calls.removed, [], '拒写档不得逐首 removeSong');
  assert.equal(calls.saved, 0, '一笔未写 → 不空落盘（MI-4）');
  assert.deepEqual(findById('pl-9').songs.map(s => s.localKey), ['k1', 'k2'], 'store 现场必须原样未动（可回退）');
});

test('I5 writeLocalPlaylists 池外成员沿用 store 活对象：名字/封面/时长一个都不能丢（BL-1 正解，Task 5f）', () => {
  const calls = { replaced: [], saved: 0 };
  // ghost 是「已在本单、但此刻不在本地曲池」的成员（未扫到/已移走/导入的在线歌）——
  // 完整对象只有 store 手里有，占位壳会把 name/cover/duration 全抹掉且 persist 后不可回退。
  const ghost = { localKey: 'k3', name: '幽灵曲', artist: '某人', duration: 213, cover: 'ghost.jpg' };
  const playlists = [{ id: 'pl-9', name: 't', songs: [{ localKey: 'k1' }, ghost, { localKey: 'k2' }] }];
  const findById = (id) => playlists.find(pl => pl.id === String(id)) || null;
  const deps = baseDeps();
  deps.localPlaylistStore = {
    list: () => playlists.slice(),
    get: findById,
    songRef: (song) => (song && song.localKey ? 'lk:' + song.localKey : ''),
    replaceSongs: (id, list) => {
      const seen = [];
      const pl = findById(id);
      pl.songs = [];
      (list || []).forEach((song) => {
        if (!song || !song.localKey || seen.indexOf(song.localKey) >= 0) return;
        seen.push(song.localKey);
        pl.songs.push(song);
        calls.replaced.push(song);
      });
      return { ok: true, replaced: true, count: pl.songs.length };
    },
    save: () => { calls.saved += 1; return true; },
  };
  // 曲池里确实没有 k3 —— 「沿用而非造壳」这条断言的前提靠这一行撑着。
  deps.getLocalLibraryTracks = () => libTracks();
  const ctx = boot(deps);
  const live = ctx.localPlaylistById('pl-9');
  live.songRefs = ['k2', 'k3']; // 重排：把幽灵曲挪到第二位
  ctx.writeLocalPlaylists(ctx.readLocalPlaylists());

  assert.deepEqual(calls.replaced.map(s => s.localKey), ['k2', 'k3'], '保序替换仍按目标顺序落盘');
  const ghostArg = calls.replaced.find(s => s.localKey === 'k3');
  assert.equal(ghostArg, ghost, '池外成员必须是 store 自己那个活对象（同一身份），不是新造壳');
  assert.equal(ghostArg.name, '幽灵曲', '名字不得丢');
  assert.equal(ghostArg.cover, 'ghost.jpg', '封面不得丢');
  assert.equal(ghostArg.duration, 213, '时长不得丢');
  assert.deepEqual(findById('pl-9').songs.map(s => s.localKey), ['k2', 'k3'], '落盘后的现场就是目标顺序');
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

// ───────────────────────── 修复轮 1/5 · 评审 Imp-1：适配层「转发主路径」 ─────────────────────────
// 现场事实（务必照实，别写成参照库契约）：参照库消费点 Mineradio-2.5.1 public/folia-host.js:341 / :350
// 是语句级调用 —— call('suspendMainRenderLoop', 'folia-interface') /
// call('resumeMainRenderLoop', 'folia-interface-return')，**不读返回值**。
// 所以下面断言的「返回值透传真闸」是**我方自定契约**（让 SPEC §8 的双拒启在宿主侧可观测），
// 不是参照库要求。
// 另：兜底分支（渲染环模块缺席时仍记 __renderLoopState 布尔）按裁定**保留**，
// 上面 :254 那条用例守的就是它，本用例组不覆盖、不改写它。

test('适配层转发真闸：桩必须被调用并收到 reason，结果取真闸（返回值透传=我方自定契约，参照库 folia-host.js:341/:350 不读返回值）', () => {
  const calls = [];
  const deps = baseDeps();
  deps.__foliaSuspendMainRenderLoop = (reason) => { calls.push(['suspend', reason]); return true; };
  deps.__foliaResumeMainRenderLoop = (reason) => { calls.push(['resume', reason]); return true; };
  const ctx = boot(deps);
  ctx.__renderLoopState = { suspended: false, scheduled: 0 };
  ctx.__foliaActive = false;

  assert.equal(ctx.suspendMainRenderLoop('folia-enter'), true);
  assert.deepEqual(calls, [['suspend', 'folia-enter']], '①转发必须真发生，且 reason 原样透传给真闸');
  assert.equal(ctx.__renderLoopState.suspended, false, '转发成功时不得再写兜底布尔（双写状态会让两边分叉）');

  calls.length = 0;
  assert.equal(ctx.resumeMainRenderLoop('folia-exit'), true);
  assert.deepEqual(calls, [['resume', 'folia-exit']], 'resume 同样必须转发（此前全仓零断言）');
});

test('适配层透传真闸的 false：真闸拒/失败时 shim 必须给 false，且不得偷偷改写兜底状态（我方自定契约，非参照库要求）', () => {
  const seen = [];
  const deps = baseDeps();
  deps.__foliaSuspendMainRenderLoop = (reason) => { seen.push('suspend:' + reason); return false; };
  deps.__foliaResumeMainRenderLoop = (reason) => { seen.push('resume:' + reason); return false; };
  const ctx = boot(deps);
  ctx.__renderLoopState = { suspended: false, scheduled: 0 };
  ctx.__foliaActive = false;

  assert.equal(ctx.suspendMainRenderLoop('folia-enter'), false, '②兜底分支不得把真闸的 false 谎报成 true');
  assert.equal(ctx.__renderLoopState.suspended, false, '真闸报失败时兜底挂起位不得被置上');

  // 模拟真闸里确实处于挂起态：真按 SPEC §8 拒恢复时，兜底状态必须原样留着。
  ctx.__renderLoopState.suspended = true;
  assert.equal(ctx.resumeMainRenderLoop('folia-exit'), false, '真闸拒恢复必须原值透传 false');
  assert.equal(ctx.__renderLoopState.suspended, true, '真闸拒恢复时兜底状态不得被偷偷清掉');
  assert.deepEqual(seen, ['suspend:folia-enter', 'resume:folia-exit'], '两条转发路径都要带上 reason');
});

// ───────────────────────── Task 3 结转裁定：真闸抛错不得谎报恢复 ─────────────────────────
// 旧实现 resume 的 catch 是 `catch (e) {}`，吞掉真闸异常后落到兜底分支 return true ——
// 挂载层据此认为渲染环已恢复，而环其实是死的（11-main-loop.js 的挂起位没人清）。
// suspend 侧按裁定保持 true：真闸第一条语句就是 mainRenderLoopSuspended = true，抛错也已置位，回 true 诚实。

test('适配层 resume：真闸抛错必须如实回 false，且不得偷偷清挂起位（Task3 结转，旧实现谎报「已恢复」）', () => {
  const deps = baseDeps();
  deps.__foliaSuspendMainRenderLoop = () => { throw new Error('boom-suspend'); };
  deps.__foliaResumeMainRenderLoop = () => { throw new Error('boom-resume'); };
  const ctx = boot(deps);
  ctx.__renderLoopState = { suspended: true, scheduled: 0 };
  ctx.__foliaActive = false;

  assert.equal(ctx.resumeMainRenderLoop('folia-exit'), false, '真闸抛错 → 环状态未知 → 绝不回 true');
  assert.equal(ctx.__renderLoopState.suspended, true, '真闸抛错后兜底状态不得被偷偷清掉（清了就是谎报已恢复）');
  assert.equal(ctx.suspendMainRenderLoop('folia-enter'), true, 'suspend 侧按裁定保持 true：真闸首句即置挂起位');
});

// ───────────────────────── 修复轮 1/5 · 评审 Imp-2：真闸的无行为验证补位 ─────────────────────────
// 上面那两条 brief Step 1 的读源码正则对「顶闸是否覆盖全部排帧路径」「animate 顶闸是否清
// mainLoopAnimationRequested」保护力为零（后者恰是典型死锁点），故按本文件既有 boot() 的
// node:vm 工装风格起真实 11-main-loop.js 做端到端泵帧。
// 实测最小桩面（逃生口未启用 —— vm 起步可行，逐行卡点见报告）：
//   performance / requestAnimationFrame / cancelAnimationFrame / setTimeout+clearTimeout /
//   document(addEventListener + body.classList.contains) / window(addEventListener) / console /
//   createFrameGate（00-state/10-frame-scheduler.js:1 的符号，本文件 :165-173 求值时调用）/
//   fx（:186 裸读，真实项目由 00-state 提供）/ isDeepBackgroundMode / isFoliaInterfaceActive /
//   uniforms（:345 守卫，必须备好才有机能跑到 :116）/ playing（:74 裸读）/
//   RENDER_VISIBLE_VSYNC + RENDER_IDLE_FPS（01-scene/00-renderer-quality.js:9-10 真值）/
//   maybeTrimRuntimeCaches（00-state/08-desktop-render-power.js:396）。
// 未桩 DOM/canvas/WebGL 全套：animate 从 :338 顶闸往下跑到 :366 就会撞上未声明的
// 3D 全局（particles/scene 等）并抛错，那是预期行为 —— 工装只关心「跑进 body 之前
// 有没有被顶闸拦住」，而 body 的两个可观测副作用（:116 覆写 renderPerfState.mode、
// :156 frames+1）都在抛错点之前，所以 __pump 吞掉 body 尾部异常并计数。
// uniforms 特意「备好」：否则 animate 会在 :345 的 uniforms 守卫处提前短路，
// 那条路径也会清 mainLoopAnimationRequested，顶闸的贡献就被遮蔽、用例失去鉴别力
// （实测：删掉顶闸后用例仍全绿 —— 见报告「变异验证」段）。

const MAIN_LOOP_SRC = path.join(__dirname, '..', 'public', 'js', 'modules', '11-main-loop.js');

function bootMainLoop(deps) {
  const timers = makeTimers();
  let nowMs = 1000;
  const raf = [];
  const bodyErrors = [];
  const store = {
    console: { log: () => {}, warn: () => {} },
    performance: { now: () => ++nowMs },
    requestAnimationFrame: (cb) => { raf.push(cb); return raf.length; },
    cancelAnimationFrame: () => {},
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    document: {
      addEventListener: () => {},
      documentElement: {},
      getElementById: () => null,
      querySelectorAll: () => [],
      // :67 isMainSceneCoveredBySplash() 读 classList.contains
      body: { classList: { contains: () => false, add: () => {}, remove: () => {}, toggle: () => {} } },
    },
    addEventListener: () => {},
    createFrameGate: (name, fps) => ({ name: String(name || ''), defaultFps: Number(fps) || 0, targetFps: Number(fps) || 0 }),
    fx: {},
    isDeepBackgroundMode: () => false,
    isFoliaInterfaceActive: () => false,
    // 让 animate 走真实 per-frame 头部（:345 守卫放行）
    uniforms: { uTime: { value: 0 } },
    playing: false,
    // 01-scene/00-renderer-quality.js:9-10 真值；此处按字面量供，避免起整个 WebGL 质量模块
    RENDER_VISIBLE_VSYNC: true,
    RENDER_IDLE_FPS: 72,
    // 00-state/08-desktop-render-power.js:396；本用例不关心缓存修剪
    maybeTrimRuntimeCaches: () => {},
  };
  Object.assign(store, deps || {});
  store.window = store;
  const context = vm.createContext(store);
  vm.runInContext(fs.readFileSync(MAIN_LOOP_SRC, 'utf8'), context, { filename: MAIN_LOOP_SRC });
  store.__raf = raf;
  store.__bodyErrors = bodyErrors;
  // 手动泵帧：执行已入队的 rAF 回调，直到队列空或达到上限。
  // body 尾部因缺 3D 桩而抛错属预期，记录下来继续抽干队列。
  store.__pump = (max) => {
    let n = 0;
    while (raf.length && n < (max || 32)) {
      const cb = raf.shift();
      try { cb(++nowMs); } catch (e) { bodyErrors.push(e); }
      n++;
    }
    return n;
  };
  store.__advanceTimers = timers.advance;
  return store;
}

test('真闸工装自证：未挂起时泵帧确实会跑进 animate body（覆写 mode 并递增 frames）', () => {
  const loop = bootMainLoop();
  assert.equal(loop.renderPerfState.frames, 0, '前置：boot 只排帧、不执行帧');
  loop.__pump(1);
  assert.equal(loop.renderPerfState.frames, 1, '本用例是下面所有「挂起期不得跑到 body」断言的鉴别力来源');
  assert.equal(loop.renderPerfState.mode, 'vsync', ':116 每执行帧都会重写 mode —— 顶闸失效时它必被覆回');
  assert.ok(loop.__bodyErrors.length >= 1, 'body 尾部撞缺桩 3D 全局属预期（证明确实跑进了 body 而非短路）');
});

test('真闸行为验证：挂起后泵帧不再排新帧，mode 保持 suspended 且 body 一次都没跑', () => {
  const loop = bootMainLoop();
  assert.equal(loop.renderPerfState.mode, 'vsync', '前置：初值来自 11-main-loop.js:4');
  assert.equal(loop.__raf.length, 1, '前置：文件尾 :753 requestMainLoopAnimationFrame() 已排一帧');

  assert.equal(loop.__foliaSuspendMainRenderLoop('folia-enter'), true);
  assert.equal(loop.renderPerfState.mode, 'suspended');

  const pumped = loop.__pump(8);
  assert.ok(pumped >= 1, '挂起前已入队的帧必须确实被执行过，否则本用例是空转');
  assert.equal(loop.__raf.length, 0, 'animate 顶闸（:338）之后不得再排新帧');
  assert.equal(loop.renderPerfState.frames, 0, '挂起期间一帧渲染都不许跑（:156 frames 必须原地不动）');
  assert.equal(loop.renderPerfState.mode, 'suspended', '泵帧不得让 :116 把 mode 覆回 vsync/adaptive-*');

  // 全部排帧入口逐个敲一遍：三条都必须在挂起期拒排。
  loop.scheduleNextMainLoopFrame();
  loop.wakeMainLoopFromBackground();
  loop.requestMainLoopAnimationFrame();
  assert.equal(loop.__raf.length, 0, 'scheduleNext/wake/直排 三条入口在挂起期必须全部拒排');
});

test('真闸行为验证：挂起期深后台迟到的 setTimeout 回调也排不出帧（:233 只拦 delay===0，第二重靠排帧入口闸）', () => {
  const loop = bootMainLoop({ isDeepBackgroundMode: () => true });
  loop.__foliaSuspendMainRenderLoop('folia-enter');
  loop.__pump(4);
  assert.equal(loop.__raf.length, 0, '前置：挂起期泵帧后队列应为空');

  // 现场事实如实登记（本轮按裁定不改生产逻辑）：挂起 + 深后台时 :234 仍会武装一个背景定时器，
  // 因为 :233 的闸只写 `mainRenderLoopSuspended && delay === 0`。它落地时走带闸的
  // requestMainLoopAnimationFrame，所以排不出帧 —— 生产里 animate 是唯一调用方且已被顶闸拦住，
  // 该状态实际不可达；此处直接调 scheduleNextMainLoopFrame 是为了把「第二重保险」钉成断言。
  loop.scheduleNextMainLoopFrame();
  assert.equal(loop.__raf.length, 0, '定时器武装期间仍不得出现 rAF 排帧');
  loop.__advanceTimers();
  assert.equal(loop.__raf.length, 0, '迟到的背景定时器回调必须被排帧入口闸拦住');
  assert.equal(loop.renderPerfState.mode, 'suspended', '定时器迟到回调也不得覆写挂起态');
});

test('真闸行为验证：挂起期泵帧后恢复必须重新排帧（animate 顶闸须清 mainLoopAnimationRequested，否则永久死锁）', () => {
  const loop = bootMainLoop();
  assert.equal(loop.mainLoopAnimationRequested, true, '前置：boot 排的那帧仍占着请求位');
  loop.__foliaSuspendMainRenderLoop('folia-enter');
  loop.__pump(8);
  assert.equal(loop.mainLoopAnimationRequested, false,
    '顶闸必须清请求位：留着 true 的话 resume 里的 requestMainLoopAnimationFrame 会被 :225 去重闸吞掉 → 环永久死锁');

  assert.equal(loop.__foliaResumeMainRenderLoop('folia-exit'), true);
  assert.equal(loop.__raf.length, 1, '恢复后必须确实重新排帧');
  assert.equal(loop.mainLoopAnimationRequested, true);

  loop.__pump(1);
  assert.equal(loop.__raf.length, 1, '恢复后渲染环要能自我续帧，不是一次性帧');
  assert.equal(loop.renderPerfState.frames, 1, '恢复后 body 必须真的又跑了一帧（配合上面「挂起期 frames 不动」构成双向对照）');

  // 二次挂起/恢复往返：验证不存在「只有首轮能活」的状态残留。
  loop.__foliaSuspendMainRenderLoop('again');
  loop.__pump(8);
  assert.equal(loop.__raf.length, 0, '第二轮挂起同样不得排帧');
  assert.equal(loop.renderPerfState.frames, 1, '第二轮挂起期 body 依旧一次都不许跑');
  assert.equal(loop.__foliaResumeMainRenderLoop('again2'), true);
  assert.equal(loop.__raf.length, 1, '第二轮恢复同样必须重新排帧');
});

test('SPEC §8 双拒启真闸级形状：isFoliaInterfaceActive/isDeepBackgroundMode 为真时 resume 返回 false 且不清挂起位', () => {
  const foliaOn = bootMainLoop({ isFoliaInterfaceActive: () => true });
  assert.equal(foliaOn.__foliaSuspendMainRenderLoop('folia-enter'), true);
  foliaOn.__pump(4);
  assert.equal(foliaOn.__raf.length, 0, '前置：挂起期已无排帧');
  assert.equal(foliaOn.__foliaResumeMainRenderLoop('folia-exit'), false, 'Folia 激活期间不得恢复宿主渲染环');
  assert.equal(foliaOn.mainRenderLoopSuspended, true, '拒恢复不得清挂起位');
  assert.equal(foliaOn.__raf.length, 0, '拒恢复不得偷偷排帧');

  // 饿死边界现状登记（评审留给 Task 7，本轮不改生产逻辑）：resume 被拒后，
  // focus/visibilitychange 走的 wakeMainLoopFromBackground 只会撞排帧入口闸，
  // 既不清挂起位也不排帧 —— 重投必须由 Task 7 接线在「真 resume 成功」之后保证。
  foliaOn.wakeMainLoopFromBackground();
  assert.equal(foliaOn.mainRenderLoopSuspended, true, '本仓现状：唤醒路径不清挂起位（Task 7 需保证重投）');
  assert.equal(foliaOn.__raf.length, 0, '本仓现状：唤醒路径也排不出帧');

  const deepBg = bootMainLoop({ isDeepBackgroundMode: () => true });
  deepBg.__foliaSuspendMainRenderLoop('folia-enter');
  deepBg.__pump(4);
  assert.equal(deepBg.__foliaResumeMainRenderLoop('folia-exit'), false, '深后台同样拒恢复');
  assert.equal(deepBg.mainRenderLoopSuspended, true, '深后台拒恢复同样不得清挂起位');
});

// ───────────────────────── Task 5a：消费面补洞 setPlayMode / createLocalPlaylist ─────────────────────────
// 消费点实数（参照 public/folia-host.js 实测）：
//   :692-693 `case 'setPlayMode'` → call('setPlayMode', params.mode, { toast: false })——两形参，第二形参必须认账（不许弹 toast）。
//   :711-712 `call('createLocalPlaylist', String(params.name||'').trim())` → falsy 即 fail('INVALID_NAME')，
//            所以空白名必须**回 falsy 而不是抛错**；truthy 分支把返回值直接喂 projectPlaylist(created)。
// 本仓现状取证：
//   · playMode 全局：00-state/01-perf-render-state.js:24（模块顶层 var，拼接后=window 属性；agent-adapter.js:144 的降级分支
//     也是按 window.playMode 读写，证明 window 形态就是本仓口径）。
//   · 刷面：05-playback/14-player-controls.js:703 updatePlayModeButton(animate)（chip :705、btn dataset/title/aria/active :709-713、icon :715）。
//   · 进 shuffle 动作：cyclePlayMode :741-742 reorderQueueForShufflePlaybackOrder(currentIdx, { reason:'play-mode-shuffle' })
//     （:604 起，内部 :625 经 saveLastPlaybackSnapshot 落队列快照）。
//   · 持久化：本仓**没有** playMode 自动存档（09-queue-snapshot-autoplay.js:39 快照 payload 不含 playMode，全仓 grep 无 play-mode 存档键）；
//     唯一的模式落盘桥是 agent-adapter.js:422 window.savePlaybackSession（把 window.playMode 写进 'stellaflix-playback-session'）。
//     参照库 app.js:29258 的 setPlayMode 恰恰就调 savePlaybackSession(true)——同名桥本仓已存在，直接承接。

test('Task 5a：setPlayMode / createLocalPlaylist 两个消费面符号挂上 window 且是函数', () => {
  const ctx = boot(baseDeps());
  assert.equal(typeof ctx.setPlayMode, 'function', 'folia-host.js:693 经 window[name] 动态调用，必须是全局');
  assert.equal(typeof ctx.createLocalPlaylist, 'function', 'folia-host.js:711 同上');
});

test('Task 5a setPlayMode：置 playMode 全局 + 刷按钮 + 走 savePlaybackSession 落盘 + toast 默认弹（镜像 14-player-controls cyclePlayMode）', () => {
  const events = { refresh: [], reorder: [], saved: [], toast: [], panel: [] };
  const deps = baseDeps();
  deps.playMode = 'loop';
  deps.playModeLabel = (m) => ({ loop: '顺序循环', shuffle: '随机播放', single: '单曲循环' })[m] || '顺序循环';
  deps.updatePlayModeButton = (animate) => { events.refresh.push(animate); };
  deps.reorderQueueForShufflePlaybackOrder = (startIdx, opts) => { events.reorder.push([startIdx, opts && opts.reason]); return 0; };
  // this 指向 window 桩（shim 以 window.savePlaybackSession 调用），mode 取沙箱实时值：证「先置位、后落盘」。
  deps.savePlaybackSession = function (force) { events.saved.push({ force: force, mode: String(this.playMode) }); return true; };
  deps.showToast = (msg) => { events.toast.push(msg); };
  deps.safeRenderQueuePanel = (reason) => { events.panel.push(reason); };
  deps.safeShelfRebuild = () => {};
  const ctx = boot(deps);

  assert.equal(ctx.setPlayMode('shuffle'), true);
  assert.equal(ctx.playMode, 'shuffle', 'playMode 全局必须置上——点歌/自动播逻辑（13-playback-start-audio.js:432 等）读的就是它');
  assert.deepEqual(events.reorder, [[0, 'play-mode-shuffle']], '进 shuffle 必须做本仓既有的重排（14-player-controls.js:741-742 同款 reason）');
  assert.deepEqual(events.refresh, [true], '必须经 updatePlayModeButton 刷面，animate=changed（参照 app.js:29256 同参）');
  assert.deepEqual(events.saved, [{ force: true, mode: 'shuffle' }], '必须经 window.savePlaybackSession(true) 落盘（本仓唯一模式持久化桥，agent-adapter.js:422）');
  assert.ok(events.panel.indexOf('play-mode') >= 0, '队列面板要按参照库刷（app.js:29258 safeRenderQueuePanel）');
  assert.deepEqual(events.toast, ['播放模式: 随机播放'], 'opts 缺省时照常弹 toast，文案与 cyclePlayMode:745 同式');

  // 第二形参 {toast:false}：参照桥 :693 恒传，必须**不弹**，其余动作照做。
  ctx.setPlayMode('single', { toast: false });
  assert.equal(ctx.playMode, 'single');
  assert.equal(events.toast.length, 1, '{toast:false} 必须被 honored——桥接层自己管提示，宿主不许补刀');
  assert.equal(events.refresh[events.refresh.length - 1], true, '模式变了就要 animate');

  // 同值重复设置：不重排（进 shuffle 才排）、animate=false，参照 app.js:29254 changed 语义。
  const reorderBefore = events.reorder.length;
  ctx.setPlayMode('single', { toast: false });
  assert.equal(ctx.playMode, 'single');
  assert.equal(events.reorder.length, reorderBefore, '已是 single 再设 single 不得重排');
  assert.equal(events.refresh[events.refresh.length - 1], false, '未变化时 animate=false（参照库传 changed）');
});

test('Task 5a setPlayMode：非法模式回 falsy 且状态/刷面/落盘全不动', () => {
  const events = { refresh: [], saved: [], toast: [] };
  const deps = baseDeps();
  deps.playMode = 'loop';
  deps.updatePlayModeButton = (animate) => { events.refresh.push(animate); };
  deps.savePlaybackSession = function () { events.saved.push(1); return true; };
  deps.showToast = (msg) => { events.toast.push(msg); };
  const ctx = boot(deps);
  for (const bad of ['sequence', '', null, undefined, 'heart']) {
    assert.ok(!ctx.setPlayMode(bad, { toast: false }), '非法模式「' + String(bad) + '」必须 falsy 返回（桥 :692 已预校验，shim 再兜一层也不许动状态）');
  }
  assert.equal(ctx.playMode, 'loop', '非法模式不得碰 playMode');
  assert.deepEqual(events.refresh, [], '非法模式不得刷面');
  assert.deepEqual(events.saved, [], '非法模式不得落盘');
  assert.deepEqual(events.toast, [], '非法模式不得弹 toast');
});

test('Task 5a createLocalPlaylist：有效名经 localPlaylistStore 往返并回活对象；空白名回 falsy 不抛错（folia-host.js:711-712）', () => {
  const events = { saved: 0, rebuild: 0, panel: [] };
  const playlists = [];
  const deps = baseDeps();
  deps.localPlaylistStore = {
    list: () => playlists.slice(),
    get: (id) => {
      const key = String(id);
      return playlists.find((pl) => pl.id === key || ('local-playlist:' + pl.id) === key) || null;
    },
    // 真实 store 同形（03b-local-playlist-store.js:156-170）：空白名 {ok:false}，同名幂等 {created:false, playlist:existing}。
    create: (name) => {
      const clean = String(name || '').trim();
      if (!clean) return { ok: false, error: 'PLAYLIST_NAME_REQUIRED' };
      const existing = playlists.find((pl) => pl.name === clean);
      if (existing) return { ok: true, created: false, playlist: existing };
      const pl = { id: 'local-pl-' + (playlists.length + 1), name: clean, songs: [] };
      playlists.unshift(pl);
      // 真实 store 的 create 内部自带 persist()（03b-local-playlist-store.js:163-167，失败还会回滚）：
      // 建单落盘是 store 自己的责任，Task 5f 的 MI-4 之后桥接侧不再为「没改动」的提交补全盘 save。
      events.saved += 1;
      return { ok: true, created: true, playlist: pl };
    },
    save: () => { events.saved += 1; return true; },
  };
  deps.safeShelfRebuild = () => { events.rebuild += 1; };
  deps.safeRenderQueuePanel = (reason) => { events.panel.push(reason); };
  const ctx = boot(deps);

  const created = ctx.createLocalPlaylist('下班通勤');
  assert.ok(created && typeof created === 'object', '有效名必须回创建（或既有）歌单对象——桥端 projectPlaylist(created) 直接消费');
  assert.equal(created.name, '下班通勤');
  assert.equal(ctx.localPlaylistById(created.id).name, '下班通勤', 'store 往返：按 id 取得同一活对象');
  assert.ok(events.saved >= 1, '建单后必须落盘（真实 03b 的 create 自带 persist，这里同形记录）');
  assert.ok(events.rebuild >= 1, '建单后必须刷货架/面板（参照 app.js:22178 尾部 refreshLocalPlaylistSurfaces 同名动作）');
  assert.ok(events.panel.indexOf('local-playlist-create') >= 0, "reason 沿用参照库 local-playlist-create");

  // MI-4（Task 5f）：建单后的那次提交成员没变（新歌单是空的）→ 幂等跳过，不得再空盖一次全盘。
  // 本档 store 没有 addSong/removeSong/replaceSongs，桥接在这里本来也写不动任何成员。
  // 「有真实写入时必须补 save」由上面 I5 两档（replaceSongs / diff）各自的 saved >= 1 负责。
  const savedAfterCreate = events.saved;
  ctx.writeLocalPlaylists(ctx.readLocalPlaylists());
  assert.equal(events.saved, savedAfterCreate, '成员与顺序都没变 → 不空落盘');

  // 幂等：同名再建回既有对象（truthy），不重复插入——桥端不会因此报 INVALID_NAME。
  const again = ctx.createLocalPlaylist('下班通勤');
  assert.ok(again && again.id === created.id);
  assert.equal(playlists.length, 1);

  // 空白名族：必须 falsy 且**不抛错**（桥 :712 靠 falsy 报 INVALID_NAME，抛出会把整条命令打成未知错误）。
  for (const blank of ['', '   ', null, undefined]) {
    let out;
    assert.doesNotThrow(() => { out = ctx.createLocalPlaylist(blank); }, '空白名「' + String(blank) + '」不得抛错');
    assert.ok(!out, '空白名必须 falsy');
  }
  assert.equal(playlists.length, 1, '空白名不得产生幽灵歌单');
});

test('Task 5a createLocalPlaylist：store 缺席时回 falsy 不抛错（vm/裁剪页路径，依赖一律「存在才调」）', () => {
  const deps = baseDeps();
  deps.localPlaylistStore = null;
  const ctx = boot(deps);
  assert.doesNotThrow(() => assert.ok(!ctx.createLocalPlaylist('任何名字')));
});

test('Task 5b：addSongToLocalPlaylist / removeSongFromLocalPlaylist 两个三元消费名挂上 window 且是函数', () => {
  const ctx = boot(baseDeps());
  assert.equal(typeof ctx.addSongToLocalPlaylist, 'function', 'folia-host.js:722 三元 true 支经 window[name] 动态调用，必须是全局');
  assert.equal(typeof ctx.removeSongFromLocalPlaylist, 'function', 'folia-host.js:722 三元 false 支同上');
});

// Task 5b 语义守卫：委托 Task 2 既有符号（localPlaylistById / readLocalPlaylists / writeLocalPlaylists /
// entryRefKeys(=localPlaylistSongRefIndex 等价) / specialLikedSongKey），参照 app.js:22208/:22218 的 (id, song)
// 形参序与 boolean 返回契约。store mock 复刻真实 store 的「活对象引用」语义（03b findById/list 给同一对象）。
test('Task 5b add/removeSongToLocalPlaylist：加→删经 store 往返；重复加 falsy 不双插；非本地拒 add；缺单拒；updatedAt 盖戳；落盘被调', () => {
  const calls = { added: [], removed: [], saved: 0 };
  const playlists = [{ id: 'pl-9', name: 't', songs: [], updatedAt: 0 }];
  const findById = (id) => playlists.find((pl) => pl.id === String(id) || ('local-playlist:' + pl.id) === String(id)) || null;
  const deps = baseDeps();
  deps.localPlaylistStore = {
    list: () => playlists,
    get: findById,
    songRef: (song) => (song && song.localKey ? 'lk:' + song.localKey : ''),
    addSong: (id, song) => {
      const pl = findById(id);
      if (!pl) return { ok: false, error: 'PLAYLIST_NOT_FOUND' };
      if (pl.songs.some((s) => s.localKey === song.localKey)) return { ok: true, added: 0, duplicate: true };
      calls.added.push([id, song.localKey]);
      pl.songs.push(Object.assign({}, song));
      return { ok: true, added: 1 };
    },
    removeSong: (id, ref) => {
      const pl = findById(id);
      if (!pl) return { ok: false, error: 'PLAYLIST_NOT_FOUND' };
      const before = pl.songs.length;
      pl.songs = pl.songs.filter((s) => s.localKey !== String(ref));
      calls.removed.push([id, String(ref)]);
      return pl.songs.length !== before ? { ok: true } : { ok: false, error: 'SONG_NOT_IN_PLAYLIST' };
    },
    save: () => { calls.saved += 1; return true; },
  };
  deps.safeShelfRebuild = () => {};
  deps.safeRenderQueuePanel = () => {};
  const ctx = boot(deps);

  // baseDeps 曲池桩含 {localKey:'k2'}，findLibrarySongByRefKey 据此取到真身。
  const songA = { localKey: 'k2', specialLikedSongKey: 'local-key:k2', title: 'B', type: 'local' };
  const t0 = Date.now() - 1;

  assert.equal(ctx.addSongToLocalPlaylist('pl-9', songA), true, 'add 成功必须回 true（参照 :22215）');
  assert.equal(findById('pl-9').songs.length, 1, '加后 store 应有 1 首');
  assert.equal(findById('pl-9').songs[0].localKey, 'k2', '加的是那首歌本体');
  assert.ok(findById('pl-9').updatedAt >= t0, 'updatedAt 必须盖 Date.now()（参照 :22213）');
  assert.ok(calls.saved >= 1, '必须经 writeLocalPlaylists(readLocalPlaylists()) → store.save 落盘（参照 :22214）');
  assert.ok(calls.added.some((c) => c[0] === 'pl-9' && c[1] === 'k2'), 'diff 应走 store.addSong 落该曲');

  // 重复加：falsy 且不双插（参照 :22210 localPlaylistSongRefIndex>=0 幂等拒）。
  assert.ok(!ctx.addSongToLocalPlaylist('pl-9', songA), '重复 add 必须 falsy');
  assert.equal(findById('pl-9').songs.length, 1, '重复 add 不得双插');

  // 非本地拒：本仓本地轨确带 type:'local'（11-local-track-map.js:288），type!=='local' 必须拒 add（参照 :22209）。
  const online = { localKey: 'zz9', specialLikedSongKey: 'online:zz9', title: 'X', type: 'online' };
  assert.equal(ctx.addSongToLocalPlaylist('pl-9', online), false, "type!=='local' 必须拒 add");
  assert.ok(!calls.added.some((c) => c[1] === 'zz9'), '非本地不得进 store');

  // 缺单拒。
  assert.equal(ctx.addSongToLocalPlaylist('nope', songA), false, '不存在的歌单 add 必须 false（参照 :22209 !playlist）');

  // 删往返：参照 remove 只判 !playlist||!song，不判 type（与 add 不对称，必须原样保留）。
  assert.equal(ctx.removeSongFromLocalPlaylist('pl-9', songA), true, 'remove 成功必须回 true（参照 :22226）');
  assert.equal(findById('pl-9').songs.length, 0, '删后 store 应空');
  assert.ok(findById('pl-9').updatedAt >= t0, 'remove 也要盖 updatedAt（参照 :22224）');
  assert.ok(calls.removed.some((c) => c[1] === 'k2'), 'diff 应走 store.removeSong 删该曲');

  // 再删不在单里的歌 → false（参照 :22221 index<0）。
  assert.equal(ctx.removeSongFromLocalPlaylist('pl-9', songA), false, '删不在歌单里的歌必须 false');
  // 缺单拒。
  assert.equal(ctx.removeSongFromLocalPlaylist('nope', songA), false, '不存在的歌单 remove 必须 false');
  // remove 不因 type 门槛提前拒（在线歌若在单里应能删）：单里放一首非本地标记歌，remove 仍成功。
  const pl = findById('pl-9');
  pl.songs = [{ localKey: 'k1', title: 'A' }]; // 无 type 字段的历史条目
  delete pl.songRefs;
  assert.equal(ctx.removeSongFromLocalPlaylist('pl-9', { localKey: 'k1' }), true,
    'remove 只判 !playlist||!song，不得对 type 设门槛（保留参照 add/remove 不对称语义）');
});

test('Task 5b add/removeSongToLocalPlaylist：store 缺席时回 falsy 不抛错（依赖一律「存在才调」）', () => {
  const deps = baseDeps();
  deps.localPlaylistStore = null;
  const ctx = boot(deps);
  assert.doesNotThrow(() => assert.ok(!ctx.addSongToLocalPlaylist('pl-9', { localKey: 'k1', type: 'local' })));
  assert.doesNotThrow(() => assert.ok(!ctx.removeSongFromLocalPlaylist('pl-9', { localKey: 'k1' })));
});

/* ---------------------------------------- Task 5e 评审整改（B1 / M1 / M3 / m4 / m5） */

// B1：宿主 projectPlaylist 只数 songRefs（01-folia-host.js:272-274），editablePlaylist/switchPlaylist
// 又要求 id 带 `local-playlist:` 前缀（:596/:619）。裸 store 条目（id local-pl-…、字段 songs/trackCount）
// 交出去 → count 恒 0、六条命令被前缀闸挡死。参照 app.js:22045-22085 交的是桥接形状。
test('Task 5e B1：readLocalPlaylists 交桥接形状（前缀 id + songRefs 由 specialLikedSongRef 生产）', () => {
  const ctx = boot(baseDeps());
  const list = ctx.readLocalPlaylists();
  assert.equal(list.length, 1);
  assert.equal(list[0].id, 'local-playlist:1', 'id 必须补 local-playlist: 前缀（参照 app.js:22081）');
  assert.equal(list[0].name, '我的');
  assert.ok(Array.isArray(list[0].songRefs), 'songRefs 是宿主 count 的唯一来源（projectPlaylist）');
  assert.equal(list[0].songRefs.length, 1, 'count 必须等于真实成员数');
  assert.deepEqual(Object.keys(list[0].songRefs[0]).sort(), ['artist', 'key', 'name', 'path'],
    'songRef 是 {key,path,name,artist} 对象（21-local-special-liked.js:43-50）');
  assert.equal(list[0].songRefs[0].key, 'local-key:k1', '必须与 specialLikedSongKey 同一规范空间（M3）');
  assert.equal(ctx.localPlaylistById('local-playlist:1').name, '我的', 'localPlaylistById 同时认前缀形');
  assert.equal(ctx.localPlaylistById('1').name, '我的', '也认裸形（store id）');
});

// m4：参照 app.js:22163-22170 只在 song && song.type === 'local' 时并入。
test('Task 5e m4：createLocalPlaylist(name, song) 只并入 type==="local" 的歌', () => {
  const deps = baseDeps();
  const added = [];
  deps.localPlaylistStore.create = (name) => ({ ok: true, playlist: { id: 'local-pl-new', name, songs: [] } });
  deps.localPlaylistStore.addSong = (id, song) => { added.push(song && song.localKey); return { ok: true, added: 1 }; };
  const ctx = boot(deps);
  ctx.createLocalPlaylist('新单', { localKey: 'k9', type: 'online' });
  assert.deepEqual(added, [], '在线歌不得并入（参照门槛 song.type === "local"）');
  ctx.createLocalPlaylist('新单', { localKey: 'k9', type: 'local' });
  assert.deepEqual(added, ['k9'], '本地歌仍并入');
});

// M3：三个 key 空间（裸 localKey / store `lk:` / 桥 `local-key:`）必须归一。
test('Task 5e M3：entryRefKeys 统一到 specialLikedSongKey 规范空间，三种入参同 key', () => {
  // 经 writeLocalPlaylists 观测：对象（活歌）、store 形 `lk:`、桥形 `local-key:` 必须被判为同一成员。
  const playlists = [{ id: 'pl-1', name: 't', songs: [{ localKey: 'k1' }] }];
  const calls = [];
  const deps = baseDeps();
  deps.localPlaylistStore = {
    list: () => playlists,
    get: (id) => playlists.find((pl) => pl.id === String(id)) || null,
    songRef: (song) => (song && song.localKey ? 'lk:' + song.localKey : ''),
    replaceSongs: (id, list) => { calls.push(list.map((s) => s && s.localKey)); return { ok: true }; },
    save: () => true,
  };
  const ctx2 = boot(deps);
  ctx2.writeLocalPlaylists([{ id: 'local-playlist:pl-1', songRefs: [{ key: 'local-key:k1' }] }]);
  assert.deepEqual(calls, [], '同一成员的不同 key 形态不得被当成「全删全加」（当前裸 key vs 前缀 key 会反转重写）');
});
