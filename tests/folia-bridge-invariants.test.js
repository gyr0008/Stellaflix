'use strict';
/*
 * tests/folia-bridge-invariants.test.js — Folia 桥接命令面的不变量守卫（Task 5d）。
 *
 * 与既有两套测试的分工（同一件事不写三遍）：
 *   · tests/folia-bridge-call-surface.test.js —— 「46 个消费名解析得到」（存在性）。
 *   · tests/folia-bridge-e2e.test.js —— 通道/挂载/报文形状 6 条；其中 switchInterface 契约那条
 *     已覆盖 brief 用例 7（Task 6 区间），本文件不重复。
 *   · 本文件 —— 命令面的行为不变量：setQueue 保当前曲、addToQueue 原子去重、来源双闸、
 *     并发上限 64、投影不外泄、30 个 case 清点，外加 Task 5d 两处补洞（歌单保序、shuffle 闸）。
 *
 * 断言口径：以参照库移植体（public/js/modules/12-folia/01-folia-host.js，1:1 自
 * Mineradio-2.5.1/public/folia-host.js）的实际行为为准。brief 骨架与参照冲突处参照赢，
 * 冲突逐条记进 task-5d-report.md 的 plan defect 清单，代码里也留了注释指回出处。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const H = require('./helpers/folia-bridge-harness.js');
const { bootHost, call } = H;

const ROOT = path.join(__dirname, '..');
const HOST_FILE = path.join(ROOT, 'public', 'js', 'modules', '12-folia', '01-folia-host.js');
const PLAYBACK_FILE = path.join(ROOT, 'public', 'js', 'modules', '05-playback', '13-playback-start-audio.js');

// 参照产品不随本仓分发：路径口径与 fidelity 测试一致（环境变量优先），不在就 skip 清点那条。
const REF_ENV_VAR = 'FOLIA_REF_HOST_JS';
const REF_DEFAULT = 'C:/Users/Administrator/Desktop/Mineradio-2.5.1/public/folia-host.js';
const REF_PATH = process.env[REF_ENV_VAR] || REF_DEFAULT;

// 正在放歌的宿主：audio.src 有值 + 未暂停 + 进度按秒（参照 :706 的 mediaLoaded 闸要这三样）。
// 队列只放前 3 首、当前曲 = playQueue[currentIdx] = 第 2 首，且 currentLocalSong 与之一致
//（工装里三者不同就会自相矛盾：参照的「当前曲」先取队列下标再取 currentLocalSong，:47）。
function playingHost(opts) {
  const all = H.makeSongs(5);
  return bootHost(Object.assign({
    songList: all,
    playQueue: [all[0], all[1]],
    currentIdx: 1,
    currentLocalSong: all[1],
    audio: { currentTime: 31.25, duration: 200, paused: false, ended: false, src: 'blob:seed', volume: 0.7, muted: false, playbackRate: 1, play: () => Promise.resolve(), pause: () => {} },
  }, opts || {}));
}

async function expectError(host, method, params, opts) {
  try {
    await call(host, method, params, opts);
  } catch (error) {
    return error;
  }
  throw new Error(method + ' 本应失败，却拿到了 ok:true 响应');
}

// vm context 里造的数组带的是参照运行时的 Array.prototype：deepStrictEqual 会因跨realm 原型不同而判不等，
// 所以凡是要拿去比对的数组/字段，一律先 Array.from / Object.assign 收到本侧运行里再比。
const queueIds = (host) => Array.from(host.playQueue || [], (song) => String(song.localKey || song.id || ''));
const itemIds = (page) => Array.from((page && page.items) || [], (item) => String(item.id));

/* ------------------------------------------------------ 不变量 1：setQueue */

test('setQueue 把当前曲留在首位，且不重启音频（position 按秒原样回报）', async () => {
  // 参照 :704-715：mediaLoaded = audio && audio.src && 当前曲。brief L28-35 的骨架没给 audio.src，
  // 那条断言在参照实现下必假 —— 已按参照补上「正在放歌」的前提（plan defect 已登记）。
  const host = playingHost();
  const before = queueIds(host);
  assert.equal(before[1], 'song-1', '夹具：当前曲是 song-1');

  const state = await call(host, 'setQueue', { trackIds: ['song-0', 'song-2', 'song-3'] });

  assert.deepEqual(queueIds(host), ['song-1', 'song-0', 'song-2', 'song-3'], '当前曲必须补回首位');
  assert.equal(host.currentIdx, 0, '首位就是当前曲的下标');
  assert.equal(host.playQueue[0], host.currentLocalSong, '首位是当前曲的活对象，不是它的副本');
  assert.equal(state.position, 31.25, 'position 单位是秒：原样回报，既没清零也没乘 1000');
  assert.equal(host.audio.currentTime, 31.25, 'setQueue 不得重启/回卷音频');
  assert.equal(host.audio.src, 'blob:seed', 'setQueue 不得换 src（换 src 就是重载）');
  assert.equal(host.__called('playQueueAt'), 0, 'setQueue 不该走播放入口');
  assert.equal(host.__called('togglePlay'), 0, 'setQueue 不该碰播放/暂停');
});

test('setQueue 在未载入媒体时不改当前曲对象，只按下标落位（mediaLoaded 闸的另一半）', async () => {
  // 与上一条成对：闸不过就不许「保当前曲」，否则空载的播放器会被凭空塞进一首没在放的歌。
  const host = bootHost({ songs: 5, currentIdx: -1, audio: { currentTime: 0, duration: 200, paused: true, src: '' } });
  const state = await call(host, 'setQueue', { trackIds: ['song-0', 'song-1'], currentIndex: 1 });
  assert.deepEqual(queueIds(host), ['song-0', 'song-1'], '未载入就照单全收，不 unshift 当前曲');
  assert.equal(host.currentIdx, 1, '未载入时按下标落位');
  assert.equal(state.currentIndex, 1);
  assert.equal(state.position, 0);
});

/* ---------------------------------------------------- 不变量 2：addToQueue */

test('addToQueue 原子去重：坏 id 一律不动队列，重复 id 直接回原状态', async () => {
  const host = playingHost({ currentIdx: 0 });
  await call(host, 'addToQueue', { id: 'song-2' });
  const snapshot = queueIds(host);
  assert.deepEqual(snapshot, ['song-0', 'song-1', 'song-2']);

  // 参照 :636-648：先 findSong 校验、再按 trackId 去重命中就直接 return getState()。
  const again = await call(host, 'addToQueue', { id: 'song-2' });
  assert.deepEqual(queueIds(host), snapshot, '重复追加不得改变队列');
  assert.equal(host.playQueue.length, 3);
  assert.equal(again.currentIndex, host.currentIdx, '去重命中回的是当前状态，不是新状态');

  // 原子性：校验先于变更（:637 注释 Validate before touching the live queue）。
  const queueRef = host.playQueue;
  const err = await expectError(host, 'addToQueue', { id: '不存在的曲' });
  assert.equal(err.code, 'TRACK_NOT_FOUND');
  assert.equal(host.playQueue, queueRef, '坏 id 连数组都不能换');
  assert.deepEqual(queueIds(host), snapshot, '坏 id 不留半个条目');
});

test('addToQueue 永不自动播放；空队列追加也不启动', async () => {
  const host = bootHost({ songs: 5, currentIdx: -1, playQueue: [], audio: { currentTime: 0, duration: 200, paused: true, src: '' } });
  const state = await call(host, 'addToQueue', { id: 'song-3' });
  assert.deepEqual(queueIds(host), ['song-3'], '空队列追加成立');
  assert.equal(host.currentIdx, -1, '追加不占播放位');
  assert.equal(state.playing, false);
  assert.equal(host.audio.paused, true, '追加不得让音频动起来');
  assert.equal(host.__called('playQueueAt'), 0);
  assert.equal(host.__called('togglePlay'), 0);
});

/* ------------------------------------------- 不变量 3：未知方法 / 非法报文 / 并发 */

test('未知方法回 METHOD_NOT_FOUND（default 分支，不是静默吞掉）', async () => {
  const host = bootHost({ songs: 3 });
  const err = await expectError(host, 'selfDestruct', {});
  assert.equal(err.code, 'METHOD_NOT_FOUND');
});

test('非法报文六条全部丢弃，一条响应都不回', async () => {
  const host = bootHost({ songs: 3 });
  await call(host, 'getState', {});
  const baseline = host.__messages.length;

  const bad = [
    { id: '', method: 'getState' },                              // :765 空 id
    { id: 'z'.repeat(161), method: 'getState' },                 // :765 id 超 160
    { id: 'ok', method: 42 },                                    // :765 method 非字符串
    { id: 'ok2', method: 'getState', channel: 'other-channel' }, // :763 通道不对
    { id: 'ok3', method: 'getState', version: 2 },               // :763 版本不对
    { id: 'ok4', method: 'getState', type: 'response' },         // :763 不是 request
  ];
  for (const frame of bad) {
    host.__deliver(Object.assign({ channel: 'stellaflix-folia', version: 1, type: 'request', params: {} }, frame));
  }
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(host.__messages.length, baseline, '通道/版本/类型/id/method 五道格式闸：零响应落地');

  // 同夹具换一条合规报文就有响应 —— 证明上面确实是被闸掉的，而不是链路没接。
  const state = await call(host, 'getState', { }, { id: 'fine-1' });
  assert.equal(state.interface, 'folia');
});

/* ------------------------------------------------- 不变量 5：投影不外泄活对象 */

test('listTracks / getQueue 的投影只带 9 个契约字段，改投影不回写宿主曲库', async () => {
  const host = playingHost();
  const CONTRACT_FIELDS = ['album', 'artist', 'cover', 'duration', 'filePath', 'format', 'id', 'liked', 'title'];
  const live = host.__songs;

  for (const method of ['listTracks', 'getQueue']) {
    const page = await call(host, method, { limit: 50 });
    assert.ok(page.items.length >= 2, method + ' 夹具：至少两首才有意义');
    for (const item of page.items) {
      assert.deepEqual(Object.keys(item).sort(), CONTRACT_FIELDS,
        method + ' 投影字段集必须恰好是参照 :85-91 那 9 个（多一个就是漏本地路径/URL/内部键）');
      // 宿主内部字段一个都不许出现在投影里。
      for (const leak of ['localKey', 'localUrl', 'localFilePathAbsolute', 'localCoverDataUrl', 'type', 'songRefs']) {
        assert.equal(item[leak], undefined, method + ' 泄漏了内部字段 ' + leak);
      }
    }
    const source = method === 'getQueue' ? host.playQueue : host.getLocalLibraryTracks();
    const nameBefore = source[0].name;

    // 改投影：改标题/改路径/塞新键，宿主那侧的活对象必须毫发无损。
    page.items[0].title = '被桥端改脏了';
    page.items[0].filePath = 'C:/evil';
    page.items[0].localUrl = 'blob:偷来的';
    assert.equal(live.find((s) => s.localKey === page.items[0].id).name, nameBefore, '曲库活对象不受投影改动影响');
    assert.equal(source[0].name, nameBefore, method + ' 的源数组对象没被投影写脏');
    assert.notEqual(source[0].localUrl, 'blob:偷来的');

    const after = await call(host, method, { limit: 50 });
    assert.notEqual(after.items[0].title, '被桥端改脏了', '重新投影仍取宿主真值');
  }
});

/* ------------------------------------------------ 不变量 6：handle() 30 个 case 清点 */

const CASE_PATTERN = /case '([A-Za-z0-9_]+)':/g;
function caseNames(abs) {
  // 只取 handle() 区间的 case：01-folia-host.js:609-760（参照 L586-769），
  // 用「函数体内」的锚点切出来，避免把 uiText 表之类的别处 case 混进账。
  const text = fs.readFileSync(abs, 'utf8');
  const start = text.indexOf('async function handle(');
  assert.notEqual(start, -1, abs + ' 里找不到 handle()');
  const end = text.indexOf('function onMessage(', start);
  assert.notEqual(end, -1, abs + ' 里找不到 handle() 的收尾（onMessage 之前）');
  const body = text.slice(start, end);
  return Array.from(body.matchAll(CASE_PATTERN), (m) => m[1]).sort();
}

test('命令面清点：本仓 handle() 的 case 集合与参照库同名集合逐字相等（30 个）', (t) => {
  if (!fs.existsSync(REF_PATH)) {
    t.skip(`参照库文件不在本机（试过：${REF_PATH}）。请设 ${REF_ENV_VAR}=<Mineradio-2.5.1>/public/folia-host.js 再跑这条。`);
    return;
  }
  const mine = caseNames(HOST_FILE);
  const ref = caseNames(REF_PATH);
  assert.equal(mine.length, 30, '参照库 handle() 是 30 个 case（brief L127 名单）');
  assert.deepEqual(mine, ref, '少了就是漏移植，多了就是自创命令');
});

test('命令面清点（不依赖参照库的下限）：30 个 case 名单在本仓全部到位', () => {
  // 参照产品不随本仓分发，上一条在干净检出上会 skip —— 这条永远真跑，名单就是 brief L127 那张表。
  const INVENTORY = [
    'addToPlaylist', 'addToQueue', 'createPlaylist', 'deletePlaylist', 'getLyrics', 'getQueue', 'getState',
    'importFiles', 'importFolder', 'listPlaylists', 'listTracks', 'next', 'pause', 'play', 'playQueue',
    'previous', 'removeFromPlaylist', 'renamePlaylist', 'resume', 'seek', 'setMuted', 'setPlayMode',
    'setPlaylistTracks',
    'setQueue', 'setUiLanguage', 'setVolume', 'switchInterface', 'switchPlaylist', 'toggleLike',
    'togglePlay',
  ];
  assert.equal(INVENTORY.length, 30);
  assert.deepEqual(caseNames(HOST_FILE), INVENTORY);
});

/* --------------------------------------------------- 命令面其余不变量（brief 用例） */

test('playMode 三值闸：非法值报 INVALID_PLAY_MODE，合法值落到全局 playMode', async () => {
  const host = bootHost({ songs: 3 });
  const err = await expectError(host, 'setPlayMode', { mode: 'random' });
  assert.equal(err.code, 'INVALID_PLAY_MODE');
  assert.equal(host.playMode, 'loop', '被拒的模式不许已经把全局改掉');

  for (const mode of ['shuffle', 'single', 'loop']) {
    const state = await call(host, 'setPlayMode', { mode });
    assert.equal(state.playMode, mode);
    assert.equal(host.playMode, mode, 'window.playMode 是桥接与宿主共用的同一份（00-state/01-perf-render-state.js:24）');
  }
});

test('seek 钳到 [0, duration]，单位是秒；无时长时 INVALID_SEEK', async () => {
  const host = playingHost({ audio: { currentTime: 0, duration: 100, paused: true, src: 'blob:seed' } });
  assert.equal((await call(host, 'seek', { seconds: 999 })).position, 100, '越界上沿钳到时长');
  assert.equal((await call(host, 'seek', { seconds: -5 })).position, 0, '越界下沿钳到 0');
  assert.equal(host.audio.currentTime, 0);
  assert.equal((await call(host, 'seek', { seconds: 42.5 })).position, 42.5, '秒就是秒，不乘 1000');

  const fresh = bootHost({ songs: 3, audio: { currentTime: 0, duration: 0, src: '' } });
  const err = await expectError(fresh, 'seek', { seconds: 10 });
  assert.equal(err.code, 'INVALID_SEEK', '没有时长就没有可钳的区间（参照 :691 的 !duration 闸）');
  assert.equal((await expectError(host, 'seek', { seconds: 'x' })).code, 'INVALID_SEEK', '非数值同样是拒绝而不是钳到 0');
});

test('setMuted 静音即音量归零，解除时回 lastNonZeroVolume（brief L62-68 与参照相反，参照赢）', async () => {
  const host = playingHost({ targetVolume: 0.7, lastNonZeroVolume: 0.7 });
  const muted = await call(host, 'setMuted', { muted: true });
  // 参照 :698-700 走的是 setVolume(0)，getState().volume 取 targetVolume（:128）——
  // 所以静音期间回报 0，muted 标记才是 true；brief 断言的「静音中仍回 0.7」在参照实现下不成立。
  assert.equal(muted.volume, 0);
  assert.equal(muted.muted, true);
  assert.equal(host.targetVolume, 0);
  assert.equal(host.lastNonZeroVolume, 0.7, '归零不该把可闻音量也抹掉（08-audio-graph-controls.js:609）');

  const unmuted = await call(host, 'setMuted', { muted: false });
  assert.equal(unmuted.volume, 0.7);
  assert.equal(unmuted.muted, false);
  assert.equal((await expectError(host, 'setMuted', { muted: 'yes' })).code, 'INVALID_MUTED');
});

test('importFiles 点 #file-input，importFolder 转 openLocalFolderImport', async () => {
  const host = bootHost({ songs: 3 });
  assert.equal(host.__fileClicks, 0);
  assert.deepEqual(Object.assign({}, await call(host, 'importFiles', {})), { ok: true });
  assert.equal(host.__fileClicks, 1, '桥端唯一的可观测面就是那一下点击');

  assert.deepEqual(Object.assign({}, await call(host, 'importFolder', {})), { ok: true });
  assert.equal(host.__called('openLocalFolderImport'), 1, '转的是真入口，不是自己造文件夹扫描');
  assert.equal(host.__called('togglePlay'), 0, '导入不该顺手放歌');
});

test('toggleLike 双向同步收藏 refs，并同步一次 SQLite favorite', async () => {
  const host = bootHost({ songs: 3 });
  // 参照 :717-719：先 toggleLikeSong，再回报 toggle 之后的状态（brief L112 的 false 是 toggle 前的值）。
  assert.deepEqual(Object.assign({}, await call(host, 'toggleLike', { id: 'song-1' })), { id: 'song-1', liked: true });
  assert.deepEqual(Array.from(host.__likedRefs.keys()), ['song-1'], '收藏表落在本仓 readSpecialLikedSongRefs 那一份');

  assert.deepEqual(Object.assign({}, await call(host, 'toggleLike', { id: 'song-1' })), { id: 'song-1', liked: false });
  assert.equal(host.__likedRefs.size, 0);

  const favs = host.__callsOf('syncLocalLibraryDbFavorite');
  assert.deepEqual(favs, [['song-1', true], ['song-1', false]], '21-local-special-liked.js:168/173 每次都把 favorite 写下去');
  assert.equal((await expectError(host, 'toggleLike', { id: 'song-999' })).code, 'TRACK_NOT_FOUND');
});

/* --------------------------------------------------- Scope B：歌单保序往返 */

const STORE_KEY = 'stellaflix-local-playlists';
const storedOrder = (host, id) => {
  const raw = host.localStorage.getItem(STORE_KEY);
  const lists = raw ? JSON.parse(raw) : [];
  const pl = lists.find((p) => String(p.id) === String(id));
  return (pl && pl.songs || []).map((song) => String(song.localKey));
};

test('歌单 CRUD 走本仓真 store：建单/加曲/改名/去重/删单逐项往返', async () => {
  const host = bootHost({ songs: 5, realStore: true });
  const created = await call(host, 'createPlaylist', { name: '跑步' });
  // Task 5e B1 修复后：createPlaylist 与 listPlaylists 交的是同一个桥接形状（参照 app.js:22045-22058），
  // id 必带 `local-playlist:` 前缀，产物拿到就能直接回灌 editablePlaylist/switchPlaylist 的前缀闸
  //（01-folia-host.js:596/:619）。原先这里手工补前缀，钉的正是那条缺陷（评审 B1）。
  const id = created.id;
  assert.match(id, /^local-playlist:/, '新建单返回的 id 必须直接可用（不得要调用方补前缀）');
  assert.ok((await call(host, 'listPlaylists', {})).some((p) => p.id === id), 'createPlaylist 的 id 与列表同形');

  assert.deepEqual(Object.assign({}, await call(host, 'addToPlaylist', { playlistId: id, trackIds: ['song-0'] })), { ok: true, count: 1 });
  assert.equal((await call(host, 'listTracks', { playlistId: id })).total, 1);
  assert.deepEqual(Object.assign({}, await call(host, 'renamePlaylist', { id, name: '夜跑' })), { ok: true });
  assert.ok((await call(host, 'listPlaylists', {})).some((p) => p.name === '夜跑'), '改名落到列表');

  const deduped = await call(host, 'setPlaylistTracks', { playlistId: id, trackIds: ['song-0', 'song-0', 'song-1'] });
  assert.equal(deduped.count, 2, '参照 :737-738 先按 trackId 去重再落 songRefs');
  assert.equal((await call(host, 'listTracks', { playlistId: id })).total, 2);

  assert.deepEqual(Object.assign({}, await call(host, 'deletePlaylist', { id })), { ok: true });
  assert.ok(!(await call(host, 'listPlaylists', {})).some((p) => p.id === created.id), '删单后列表里不再有它');
  assert.equal((await expectError(host, 'renamePlaylist', { id, name: '幽灵' })).code, 'PLAYLIST_READ_ONLY');
  assert.equal((await expectError(host, 'createPlaylist', { name: '   ' })).code, 'INVALID_NAME');
});

test('五曲目经桥接重排：落盘与读回逐位相等（03b 的整体保序入口 replaceSongs）', async () => {
  const host = bootHost({ songs: 5, realStore: true });
  const created = await call(host, 'createPlaylist', { name: '保序' });
  const id = created.id;
  const storeId = id.replace(/^local-playlist:/, '');

  const passes = [
    ['song-0', 'song-1', 'song-2', 'song-3', 'song-4'],
    ['song-4', 'song-3', 'song-2', 'song-1', 'song-0'],
    ['song-2', 'song-0', 'song-4', 'song-1', 'song-3'],
  ];
  for (const order of passes) {
    const result = await call(host, 'setPlaylistTracks', { playlistId: id, trackIds: order });
    assert.equal(result.count, order.length);
    assert.deepEqual(storedOrder(host, storeId), order, '落盘 JSON 逐位相等');
    const page = await call(host, 'listTracks', { playlistId: id, limit: 50 });
    assert.deepEqual(itemIds(page), order, '桥端读回逐位相等');
  }

  // 幂等：成员与顺序都已一致时不该再走一次整体替换（不空拷、不空落盘）。
  // 注：updatedAt 不能当证据 —— 参照 :744 在 setPlaylistTracks 里自己就盖一次时间戳。
  let replaces = 0;
  const store = host.localPlaylistStore;
  const originalReplace = store.replaceSongs;
  store.replaceSongs = function (pid, list) { replaces++; return originalReplace.call(store, pid, list); };

  await call(host, 'setPlaylistTracks', { playlistId: id, trackIds: passes[2] });
  assert.equal(replaces, 0, 'sameRefOrder 命中 → I5 分支直接跳过保序入口');
  assert.deepEqual(storedOrder(host, storeId), passes[2], '跳过后盘上顺序仍是原样');

  await call(host, 'setPlaylistTracks', { playlistId: id, trackIds: passes[0] });
  assert.equal(replaces, 1, '顺序一变就走整体保序入口，且只走一次');
  assert.deepEqual(storedOrder(host, storeId), passes[0]);
  store.replaceSongs = originalReplace;
});

// 评审 BL-1（Task 5f）：整体保序替换把「本地曲池解析不到的成员」换成占位对象落盘 ——
// 名字/封面/时长全丢、path 还被小写归一改了身份，persist 成功后不可回退。
// 本条走的是产品面：切到该歌单（lookup 才含池外成员，localPlaylistSongs→resolveSongs 对非 localKey
// 条目原样保留），再让桥端按新顺序回灌。修好前这条必红，且红在「幽灵曲字段丢失」而不是端口/形状上。
test('歌单里的池外成员按新顺序回灌后字段必须原样保留（不得被壳覆写）', async () => {
  const host = bootHost({ songs: 3, realStore: true });
  const store = host.localPlaylistStore;
  const created = await call(host, 'createPlaylist', { name: '池外' });
  const storeId = created.id.replace(/^local-playlist:/, '');

  // ghost：本地文件、元数据齐全，但此刻不在曲池里（未扫到 / 文件移走）；21:36-37 按 path 认人。
  const ghost = { type: 'local', localFilePathAbsolute: 'D:/Music/Ghost.flac', name: '幽灵曲', artist: '某人', duration: 213, cover: 'ghost.jpg' };
  store.addSong(storeId, ghost);
  store.addSong(storeId, host.__songs[0]);

  await call(host, 'switchPlaylist', { playlistId: created.id });
  const result = await call(host, 'setPlaylistTracks', {
    playlistId: created.id,
    trackIds: ['local-path:d:/music/ghost.flac', 'song-1'],
  });
  assert.equal(result.ok, true, '重排本身该成功');

  const stored = Array.from(store.get(storeId).songs);
  const kept = stored.find((song) => String(song.localFilePathAbsolute) === ghost.localFilePathAbsolute);
  assert.ok(kept, '池外成员必须还是原对象（不得写成 {localFilePathAbsolute} 壳）');
  assert.equal(kept.name, '幽灵曲', '名字不能丢');
  assert.equal(kept.artist, '某人');
  assert.equal(kept.duration, 213, '时长不能丢');
  assert.equal(kept.cover, 'ghost.jpg', '封面不能丢');
  assert.deepEqual(stored.map((song) => String(song.name)), ['幽灵曲', 'Track 1'], '整套成员都是完整对象');
});

// 评审 MA-3（Task 5f）：store 入口的 {ok:false,error} 过去被 try{}catch{} 吞掉，
// 盘上没写成、桥端却收到 ok:true + count（用户以为存了）。本条把「如实回错」钉住。
test('store 写入被拒时桥端如实收到失败码，不再假报 ok:true', async () => {
  const host = bootHost({ songs: 3, realStore: true });
  const store = host.localPlaylistStore;
  const created = await call(host, 'createPlaylist', { name: '拒写' });
  const storeId = created.id.replace(/^local-playlist:/, '');
  store.addSong(storeId, host.__songs[0]);

  const original = store.replaceSongs;
  store.replaceSongs = () => ({ ok: false, error: 'PLAYLIST_LIMIT_REACHED', message: '单个歌单最多 1000 首歌曲' });
  try {
    const error = await expectError(host, 'setPlaylistTracks', {
      playlistId: created.id,
      trackIds: ['song-1', 'song-2'],
    });
    assert.equal(error.code, 'PLAYLIST_LIMIT_REACHED', '拒绝原因要原样上抛给桥端');
  } finally {
    store.replaceSongs = original;
  }
});

// Task 2 那枚 `.sort()` 掩盖的正是这里：diff 写回（store 不带 replaceSongs 时）只保成员不保顺序。
// 本条把「缺入口 → 顺序反了」如实钉住，作为保序入口存在理由的常驻证据（不是待修的红）。
function makeLegacyStore() {
  const playlists = [];
  const ref = (song) => String((song && (song.localKey || song.id)) || '');
  const api = {
    list: () => playlists,
    get: (id) => playlists.find((pl) => String(pl.id) === String(id)) || null,
    songRef: ref,
    save: () => true,
    create: (name) => {
      const pl = { id: 'legacy-' + playlists.length, name, songs: [], trackCount: 0, updatedAt: 1 };
      playlists.push(pl);
      return { ok: true, playlist: pl };
    },
    // 03b-local-playlist-store.js:212 的 addSong 是 unshift 语义 —— 顺序丢在这里。
    addSong: (id, song) => {
      const pl = api.get(id);
      if (!pl || pl.songs.some((s) => ref(s) === ref(song))) return { ok: false };
      pl.songs.unshift(Object.assign({}, song));
      pl.trackCount = pl.songs.length;
      return { ok: true, playlist: pl };
    },
    removeSong: (id, key) => {
      const pl = api.get(id);
      if (!pl) return false;
      pl.songs = pl.songs.filter((s) => ref(s) !== String(key));
      pl.trackCount = pl.songs.length;
      return true;
    },
  };
  return api;
}

test('store 不带整体保序入口时退回 diff 写回：成员能往返、顺序不能（.sort() 曾掩盖的真相）', async () => {
  const store = makeLegacyStore();
  const host = bootHost({ songs: 5, localPlaylistStore: store });
  assert.equal(typeof store.replaceSongs, 'undefined', '夹具：这一档就是「别家实现/裁剪页」的 store 形状');

  const created = await call(host, 'createPlaylist', { name: '降级' });
  const id = created.id;
  const storeId = id.replace(/^local-playlist:/, '');
  const order = ['song-4', 'song-3', 'song-0', 'song-1', 'song-2'];
  await call(host, 'setPlaylistTracks', { playlistId: id, trackIds: order });

  const stored = store.get(storeId).songs.map((song) => song.localKey);
  assert.deepEqual(stored.slice().sort(), order.slice().sort(), '成员一个不差（diff 写回的底线）');
  assert.deepEqual(stored, order.slice().reverse(), '顺序却是反的 —— addSong 的 unshift 所致，所以才要有 replaceSongs');
});

/* --------------------------------------------------- Scope C：队列 shuffle 闸 */

test('shuffle 模式下桥接写过的队列表进 WeakSet，未写过的不在（标记半）', async () => {
  const host = playingHost({ playMode: 'shuffle' });
  const native = host.playQueue;
  assert.equal(host.shuffledPlayQueueArrays.has(native), false, '本仓自己的队列不该被桥接标记');

  await call(host, 'setQueue', { trackIds: ['song-2', 'song-3'] });
  assert.equal(host.shuffledPlayQueueArrays.has(host.playQueue), true, '调用方给了显式顺序，就得按它播（参照 :714）');
  assert.notEqual(host.playQueue, native, 'setQueue 换的是新数组');

  await call(host, 'addToQueue', { id: 'song-4' });
  assert.equal(host.shuffledPlayQueueArrays.has(host.playQueue), true, '追加沿用同一份身份，不能被当成新队列重排（参照 :646）');

  // playMode 不是 shuffle 时桥接不标记：闸本身只在 shuffle 分支里起作用。
  const loopHost = playingHost({ playMode: 'loop' });
  await call(loopHost, 'setQueue', { trackIds: ['song-2'] });
  assert.equal(loopHost.shuffledPlayQueueArrays.has(loopHost.playQueue), false, 'loop 下不标记，WeakSet 保持干净');
});

test('playQueueAt 的洗牌闸：WeakSet 里的队列表不再重排（闸在本仓侧，Task 5d 补）', () => {
  // 闸在 05-playback（桥接只负责标记），而 13-playback-start-audio.js 体量太大没法灌进这套 vm 工装，
  // 所以这里走结构断言 + 逐字条件链检查（与 Task 3 对参照行的处理同法）。
  const text = fs.readFileSync(PLAYBACK_FILE, 'utf8');
  const start = text.indexOf('async function playQueueAt(');
  assert.notEqual(start, -1, 'playQueueAt 声明还在（call-surface 表 :932 那行）');
  const head = text.slice(start, text.indexOf('var qualitySwitch', start));
  assert.notEqual(head.indexOf('playQueueAt'), -1);
  assert.match(head, /shuffledPlayQueueArrays/, '洗牌条件里必须出现 shuffledPlayQueueArrays');
  assert.match(head, /playMode === 'shuffle'[\s\S]{0,900}shuffledPlayQueueArrays[\s\S]{0,400}has\(playQueue\)[\s\S]{0,400}reorderQueueForShufflePlaybackOrder/,
    '闸与 reorderQueueForShufflePlaybackOrder 同一条 && 链里，且在重排之前生效');
  assert.match(head, /typeof shuffledPlayQueueArrays !== 'undefined'/,
    '必须 typeof 守卫：本仓没加载 12-folia 适配层的页面里这个名字不存在（参照 app.js:25930 同形）');

  // 「闸在非 Folia 流程恒 false」的证据：全仓只有 12-folia 往这个 WeakSet 里 add。
  const markers = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir)) {
      const abs = path.join(dir, name);
      if (fs.statSync(abs).isDirectory()) {
        if (name !== 'bundles' && name !== 'node_modules') walk(abs);
      } else if (name.endsWith('.js') && !name.endsWith('_1.js')) {
        const src = fs.readFileSync(abs, 'utf8');
        if (/shuffledPlayQueueArrays\.add\(/.test(src)) markers.push(path.relative(ROOT, abs).replace(/\\/g, '/'));
      }
    }
  };
  walk(path.join(ROOT, 'public'));
  assert.deepEqual(markers, ['public/js/modules/12-folia/01-folia-host.js'],
    '只有桥接落名 → 非 Folia 流程 has(playQueue) 恒 false，本闸对原行为零影响');
});



test('并发上限 64：第 65 条起丢弃，重复 id 也在丢弃之列', async () => {
  const host = bootHost({ songs: 3 });
  // 参照 :766 `inFlight.has(id) || inFlight.size >= 64`：handle() 是 async，响应落在微任务里，
  // 所以同步灌 70 条时 inFlight 只会涨到 64，后 6 条被闸掉。
  const ids = [];
  for (let i = 0; i < 70; i++) {
    const id = 'flood-' + i;
    ids.push(id);
    host.__deliver({ channel: 'stellaflix-folia', version: 1, type: 'request', id: id, method: 'getState', params: {} });
  }
  const dup = ids[0];
  host.__deliver({ channel: 'stellaflix-folia', version: 1, type: 'request', id: dup, method: 'getState', params: {} });
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));

  const responded = host.__messages.filter((m) => m && m.type === 'response');
  assert.equal(responded.length, 64, '只回前 64 条，超出并发上限的一律丢弃');
  assert.equal(responded.filter((m) => m.id === dup).length, 1, '重复 id 不排第二份');
  assert.equal(new Set(responded.map((m) => m.id)).size, 64, '回出去的 64 条 id 互不相同');
});

/* ------------------------------------------------- 不变量 4：来源双闸（两半分别钉） */

test('来源闸第一半：source 不是 iframe.contentWindow 的报文直接丢', async () => {
  const host = bootHost({ songs: 3 });
  const baseline = host.__messages.length;
  host.__deliver({ channel: 'stellaflix-folia', version: 1, type: 'request', id: 'src-1', method: 'getState', params: {} },
    { source: { postMessage: () => { throw new Error('不该往冒充的 window 发消息'); } } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(host.__messages.length, baseline, 'source 不对：连错误响应都不发');
});

test('来源闸第二半：origin 不等于 location.origin 的报文直接丢（source 对了也不行）', async () => {
  const host = bootHost({ songs: 3 });
  const baseline = host.__messages.length;
  host.__deliver({ channel: 'stellaflix-folia', version: 1, type: 'request', id: 'org-1', method: 'getState', params: {} },
    { origin: 'http://evil.example' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(host.__messages.length, baseline, 'origin 不对：同样零响应');

  // 同一台夹具把 origin 换回来就应当有响应 —— 证明上一条确实是被闸掉的，不是根本没接线。
  const state = await call(host, 'getState', {});
  assert.equal(state.interface, 'folia');
});
