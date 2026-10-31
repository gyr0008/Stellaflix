'use strict';
// 12-folia 桥接端到端（Task 4 建组，Task 5 追加命令面用例，Task 6 追加挂载/chrome 用例）。
// 工装在 tests/helpers/folia-bridge-harness.js（裁定：不得在本文件内内联，Task 5 要复用同一套）。
// 桩语义局限（真实 postMessage 的 origin 校验/结构化克隆/异步派发未复刻）见该文件头注释，
// 只有 Task 9 的真机浏览器验收能覆盖这一层。
//
// Task 5c 交付态登记（计划缺陷取证，断言体一字未动）：L586-769 分发器与 L807 监听器已落地，
// 用例 1 已摘 skip 并通过（观测：监听器 1 个，报文到达 onMessage 后被丢弃）。
// 但用例 2-4 与冒烟条在本交付态**不可能**跑绿 —— 参照库的通道回合被一道挂载闸挡死：
//   · 参照 public/folia-host.js:752 —— onMessage 第一道闸 `if (!frame || …) return;` 要求 iframe 已挂载；
//   · 闭包变量 frame 全文唯一写入点是参照 :317（ensureFrame 内 `frame = document.createElement('iframe')`）；
//   · ensureFrame（参照 :309 定义）唯一调用点是参照 :529 `if (next) ensureFrame();` —— 在 setInterface
//     （参照 :527-546，属 Task 6 区间 L371-585）之内；用例 2 的 `hidden === false` 唯一写入点同样是
//     setInterface 的参照 :535 `mount.hidden = !active`；
//   · 回包出口 post()（参照 :299-300）同样要求 frame 非空。
// 控制器裁定（2026-10-26 fix1「Task 5 只需删掉那个选项」）在此处失效：不伪造挂载就没有任何回合，
// 工装「偷偷代劳」是 Task 4 已裁掉的路线（见 harness bootHost 注释「让『闸还没移植』如实表现为『无响应』」）。
// 摘除 SKIP_T6_MOUNT 归 Task 6（setInterface 落地即通）；工装侧钩子已备好（bootHost 现走
// setInterface('folia') —— 原 'stellaflix' 实参按参照 :528-529 永不挂载，是工装自身的缺陷，已修）。
// 另：Task 5d 全部 call() 驱动的不变量用例同样受这道闸约束，派发时须带上本段取证。
//
// Task 6a 交付态登记（2026-10-31 摘 skip，四条断言体逐字未动）：L371-585（setInterface/ensureFrame 调用链）
// 与 L770-881（含 StellaflixFoliaHost 冻结导出 L804-806）已全部按参照行序落地，bootHost 走产品入口
// setInterface('folia') 真挂载，用例 2-4+冒烟条 5/5 转绿（观测：无需给工装加任何播放符号桩，
// getQueue 路径未触碰 cloneSong/playQueueAt —— baseDeps 现有面已够）。
// 通道/版本闸的可鉴别性由用例 1 自己持有（Task 5e m1 起先真挂载再投递 + 正确通道正对照），
// 不再用 scratch 探针代替断言。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const H = require('./helpers/folia-bridge-harness.js');
const { bootHost, call } = H;

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

// 挂载闸（参照 :752 → ensureFrame :317 ← setInterface :527-546）：Task 6a 已落地 L371-585（setInterface）
// 与 L804-806（StellaflixFoliaHost 冻结导出），工装 bootHost 走产品入口 setInterface('folia') 真挂载。
// 原 SKIP_T6_MOUNT（Task 5c 交付态的诚实 skip 登记）已随闸通摘除；四条用例的断言体一字未改。

// Task 5e 整改（m1）：原用例手搭 `__frameWindow = {id:1}`、不 bootHost，在第一道挂载闸
// （参照 :752 `!frame`）就 return —— 通道/版本三元闸根本没被执行。现改为先真挂载再投递，
// 并补一条「正确通道能回包」的正对照，让「筛掉」而不是「无人应答」成为可鉴别的结论。
test('通道名与版本闸：已挂载后旧通道/错版本一律丢弃，正确通道能回包（正对照）', async () => {
  const host = bootHost();
  await Promise.resolve();
  host.__deliver({ channel: 'mineradio-folia', version: 1, type: 'request', id: 'x', method: 'getState', params: {} });
  host.__deliver({ channel: 'stellaflix-folia', version: 2, type: 'request', id: 'y', method: 'getState', params: {} });
  await new Promise(r => process.nextTick(r));
  assert.equal(host.__messages.filter((m) => m && m.type === 'response').length, 0, '旧通道/错版本必须被三元闸丢弃');
  await call(host, 'getState');
  assert.equal(host.__messages.filter((m) => m && m.type === 'response').length, 1,
    '正对照：正确通道必须有且只有一条**响应**（另有 ready 过渡的 visibility 事件帧）');
});

// Task 5e 整改（m2）：来源双闸（参照 :764 message.source === frame.contentWindow && origin === location.origin）
// 在工装里按构造恒真，此前零负例。__deliver(packet, overrides) 覆写 source/origin 后必须 0 回包、不标 ready。
test('来源双闸负例：source 非 frame.contentWindow / origin 非 loc.origin 一律丢弃且不标 ready', async () => {
  const host = bootHost();
  await Promise.resolve();
  const packet = { channel: 'stellaflix-folia', version: 1, type: 'request', id: 'bad-source', method: 'getState', params: {} };
  host.__deliver(packet, { source: {} });
  host.__deliver(Object.assign({}, packet, { id: 'bad-origin' }), { origin: 'http://evil.example' });
  await new Promise(r => process.nextTick(r));
  assert.equal(host.__messages.filter((m) => m && m.type === 'response').length, 0, '来源/来源域不符必须 0 回包');
  // 未标 ready 的可观测代理：被丢弃的报文不得触发 visibility 帧 / 任何回包，只有随后的合法请求才产生第一条。
  const res = await call(host, 'getState');
  assert.equal(res.interface, 'folia');
  assert.equal(host.__messages.filter((m) => m && m.type === 'response').length, 1,
    '只有合法来源的那条请求产生响应（被丢弃的两条既不回包也不触发 ready）');
});

test('握手：首次合法请求把挂载点标 ready 并回 getState', async () => {
  const host = bootHost();
  await Promise.resolve();
  host.__deliver({ channel: 'stellaflix-folia', version: 1, type: 'request', id: 'r1', method: 'getState', params: {} });
  await new Promise(r => process.nextTick(r));
  const reply = host.__messages.find(m => m.id === 'r1');
  assert.ok(reply, 'getState 必须有响应');
  assert.equal(reply.channel, 'stellaflix-folia');
  assert.equal(reply.ok, true);
  assert.equal(typeof reply.result.position, 'number');
  assert.ok(!('duration' in reply.result) || typeof reply.result.duration === 'number');
  assert.equal(host.__elements['folia-interface'].hidden, false, '首次请求前 iframe 必须先挂载');
});

test('时间单位一律秒：position/duration 不得是毫秒量级', async () => {
  const host = bootHost({ audio: { currentTime: 42.5, duration: 180.25 } });
  const res = await call(host, 'getState');
  assert.ok(res.position < 1000 && res.duration < 1000, '秒口径：' + JSON.stringify([res.position, res.duration]));
});

test('listTracks 分页：limit 默认 100、钳 1-1000，返回投影而非 live 对象', async () => {
  const host = bootHost({ songs: 1500 });
  const page = await call(host, 'listTracks', {});
  assert.equal(page.items.length, 100);
  assert.equal(page.total, 1500);
  const clamped = await call(host, 'listTracks', { limit: 99999 });
  assert.equal(clamped.items.length, 1000);
  const low = await call(host, 'listTracks', { limit: 0 });
  assert.equal(low.items.length, 1);
  assert.ok(!('localFile' in page.items[0]), '投影不得外泄 live song 字段');
  assert.deepEqual(Object.keys(page.items[0]).sort(), ['album', 'artist', 'cover', 'duration', 'filePath', 'format', 'id', 'liked', 'title'].sort());
});

// D4 冒烟（Task 5c 只加这一条，真不变量套件归 Task 5d）：getQueue 与 listTracks 两条 case（参照 :622 / :605）
// 共用 pageTracks（参照 :202）投影，投影键集必须逐一致。与用例 2-4 同一道挂载闸，先 skip。
test('冒烟：getQueue 投影键集与 listTracks 一致', async () => {
  const host = bootHost({ songs: 5 });
  const queue = await call(host, 'getQueue', {});
  const tracks = await call(host, 'listTracks', {});
  assert.ok(queue.items.length > 0 && tracks.items.length > 0, '前置：两侧都得有投影项');
  assert.deepEqual(Object.keys(queue.items[0]).sort(), Object.keys(tracks.items[0]).sort(),
    'getQueue 与 listTracks 的投影键集必须一致（同一 pageTracks/projectTrack）');
});

// D4（Task 5c 移交，参照库 L745-747 + setInterface L527-546）：switchInterface 的两态契约。
// 改名后只有 'folia'/'stellaflix' 两个合法值（参照原形 'mineradio' 必须被拒），
// 且切到 'folia' 必须走真挂载：document.body 挂上 folia-interface-active、挂载点摘掉 hidden。
test('switchInterface 契约：只认 folia/stellaflix，其余一律 INVALID_INTERFACE，切 folia 必须真挂载', async () => {
  const host = bootHost();
  await Promise.resolve();
  assert.ok(!host.__mountError, '前置：bootHost 挂载不得报错：' + (host.__mountError && host.__mountError.message));
  const off = await call(host, 'switchInterface', { mode: 'stellaflix' });
  assert.equal(off.interface, 'stellaflix', 'getState.interface 必须跟随切换（参照 :145 三目）');
  assert.equal(host.__elements['folia-interface'].hidden, true, '切走必须把挂载点藏回');
  const on = await call(host, 'switchInterface', { mode: 'folia' });
  assert.equal(on.interface, 'folia');
  assert.equal(host.__elements['folia-interface'].hidden, false, '挂载点必须停止 hidden（参照 :535 mount.hidden=!active）');
  assert.ok(host.document.body.classList.contains('folia-interface-active'),
    'document.body 必须挂上 folia-interface-active（参照 :532 classList.toggle）');
  for (const bad of ['mineradio', 'Folia', '', 'folia ', 'stellaflix ', null, undefined, 1]) {
    const err = await call(host, 'switchInterface', { mode: bad }).then(() => null, (e) => e);
    assert.ok(err, '非法 mode ' + JSON.stringify(bad) + ' 必须被拒');
    assert.equal(err.code, 'INVALID_INTERFACE', '非法 mode ' + JSON.stringify(bad) + ' 的错码必须是 INVALID_INTERFACE（参照 :746）');
  }
});

/* ------------------------- Task 5e 评审整改：B1 / M1 / M3（真 store 端到端） */

const trackIdOf = (host, song) => String(host.specialLikedSongKey(song));

function seedPlaylist(host, name, songs) {
  const store = host.localPlaylistStore;
  const created = store.create(name);
  const id = created.playlist.id;
  store.replaceSongs(id, songs);
  store.save();
  return id;
}

// B1：listPlaylists 交裸 store id（local-pl-…）+ count 恒 0 → switch/add/rename/delete 被宿主的
// `local-playlist:` 前缀闸挡死（01-folia-host.js:596/:619）。修在适配层：交桥接形状（参照 app.js:22045-22085）。
test('B1 listPlaylists 交桥接 id 与真实 count，可直接喂 switchPlaylist/addToPlaylist/renamePlaylist', async () => {
  const host = bootHost({ songs: 3, realStore: true });
  const bareId = seedPlaylist(host, '我的', [host.__songs[0], host.__songs[1]]);
  const lists = await call(host, 'listPlaylists');
  const mine = lists.find((p) => p.id === 'local-playlist:' + bareId);
  assert.ok(mine, 'listPlaylists 的 id 必须带 local-playlist: 前缀，实得 ' + JSON.stringify(lists.map((p) => p.id)));
  assert.equal(mine.count, 2, 'count 必须等于真实成员数（宿主 projectPlaylist 数 songRefs）');
  const sw = await call(host, 'switchPlaylist', { playlistId: mine.id });
  assert.equal(sw.playbackPlaylistId, mine.id, 'switchPlaylist 必须接受 listPlaylists 交出的 id 原样回灌');
  assert.equal(sw.playbackPlaylistName, '我的', '播放用户歌单时源名是该歌单 name（m5）');
  const added = await call(host, 'addToPlaylist', { playlistId: mine.id, trackIds: [trackIdOf(host, host.__songs[2])] });
  assert.equal(added.count, 1, 'addToPlaylist 必须接受同一个 id');
  assert.equal((await call(host, 'renamePlaylist', { id: mine.id, name: '改名' })).ok, true, 'renamePlaylist 必须接受同一个 id');
  const after = await call(host, 'listPlaylists');
  assert.equal(after.find((p) => p.id === mine.id).name, '改名');
  assert.equal(after.find((p) => p.id === mine.id).count, 3);
});

// M1：shim 内部写盘走闭包内 writeLocalPlaylists，宿主 :869 包在 window 上的 wrapper 收不到 →
// libraryRevision 不涨、playlistMembership 不清 → 加歌后同一 playlistId 的 listTracks 仍旧内容。
test('M1 加歌经 window.writeLocalPlaylists → library 观察器失效，listTracks 立即可见', async () => {
  const host = bootHost({ songs: 3, realStore: true });
  const id = 'local-playlist:' + seedPlaylist(host, 'M1', [host.__songs[0]]);
  assert.equal((await call(host, 'listTracks', { playlistId: id })).total, 1, '前置：先读一次让 playlistMembership 缓存住');
  await call(host, 'addToPlaylist', { playlistId: id, trackIds: [trackIdOf(host, host.__songs[1])] });
  assert.equal((await call(host, 'listTracks', { playlistId: id })).total, 2,
    '加歌后同一 playlistId 的 listTracks 必须看到新成员（当前缓存不失效 → 仍旧内容）');
});

// M3：ref key 三空间混用 → setPlaylistTracks 反序后 order 反转、remove 静默 false、add 误报。
test('M3 setPlaylistTracks 反序后：顺序保真 / remove 命中 / 重复 add 回 duplicate', async () => {
  const host = bootHost({ songs: 3, realStore: true });
  const id = 'local-playlist:' + seedPlaylist(host, 'M3', [host.__songs[0], host.__songs[1]]);
  const id0 = trackIdOf(host, host.__songs[0]);
  const id1 = trackIdOf(host, host.__songs[1]);
  await call(host, 'setPlaylistTracks', { playlistId: id, trackIds: [id1, id0] });
  assert.deepEqual(Array.from((await call(host, 'listTracks', { playlistId: id })).items, (i) => i.id), [id1, id0],
    '① 成员顺序必须等于传入顺序（当前 desired=local-key:… vs current=裸 → 全删全加 → 反转）');
  const removed = await call(host, 'removeFromPlaylist', { playlistId: id, trackIds: [id0] });
  assert.equal(removed.count, 1, '② removeFromPlaylist 必须真的移除并计数 1（当前静默 false）');
  assert.equal((await call(host, 'listTracks', { playlistId: id })).total, 1);
  const dup = await call(host, 'addToPlaylist', { playlistId: id, trackIds: [id1] });
  assert.equal(dup.count, 0, '③ 已在单内的歌必须回 count 0（duplicate），不得误报');
  assert.equal((await call(host, 'listTracks', { playlistId: id })).total, 1);
});
