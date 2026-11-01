'use strict';

// 批E-4c：发行二级页回归（点发行卡 → 看曲目 → 播放）。
// 这批要钉住：
//   ① 发行卡带 data-mlib-release-id（没有它就点不开）；
//   ② 打开后拉清单并铺出曲目行；
//   ③ 返回后发行视图收起、艺人层恢复；
//   ④ 播放：先解析在线音源，再入队 + 起播（只用既有两枚全局面）；
//   ⑤ 没有音源时按钮置灰标「暂无音源」，绝不合成假地址、也不弹自造提示；
//   ⑥ 连点两张发行时，晚到的旧响应不得覆盖新的。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { bootDetail } = require('./helpers/mlib-detail-boot');

const ENTITY = { id: 'AR1', title: '陶喆', sub: '', cover: '', count: 2, playable: true, meta: {} };
const TRACKS = [
  { id: 't1', name: '普通朋友', artist: '陶喆', album: 'I\'m OK', cover: '', duration: 250, matched: true },
];

const ENRICH = {
  ok: true,
  resolvedFrom: 'name',
  artistId: '5196',
  name: '陶喆',
  avatar: '',
  brief: '',
  facts: { musicSize: 407, albumSize: 31 },
  releases: [
    { id: 'r1', name: '黑色柳丁', type: '专辑', publishTime: 1100000000000, size: 12, picUrl: 'https://p/2.jpg', inLibrary: false },
  ],
  localMatched: [],
  localUnmatched: [],
  candidates: [],
  pinned: false,
  uncertain: false,
  cached: false,
};

const RELEASE = {
  ok: true,
  album: { id: 'r1', name: '黑色柳丁', picUrl: 'https://p/2.jpg', publishTime: 1100000000000, size: 12, type: '专辑', artist: '陶喆' },
  songs: [
    { id: 's1', index: 1, name: '黑色柳丁', artist: '陶喆', duration: 240 },
    { id: 's2', index: 2, name: '今天晚间新闻', artist: '陶喆', duration: 300 },
  ],
};

/**
 * 起夹具：接管 apiJson（enrich / release / lx 搜索三路），并装播放两枚全局面。
 * @param {object} opts {release, lxSongs, delayRelease}。
 * @returns {object} {f, calls, queue, played}。
 */
function boot(opts) {
  const o = opts || {};
  const f = bootDetail({ detail: { entity: ENTITY, tracks: TRACKS, status: 'ok' } });
  const calls = [];
  const queue = [];
  const played = [];
  f.win.apiJson = (url) => {
    const u = String(url || '');
    calls.push(u);
    if (u.indexOf('/api/artist/release') >= 0) {
      const body = o.release === undefined ? RELEASE : o.release;
      return Promise.resolve(body);
    }
    if (u.indexOf('/api/lx-source/search') >= 0) {
      const songs = o.lxSongs === undefined
        ? [{ name: '黑色柳丁', artist: '陶喆', url: 'https://cdn/1.mp3', provider: 'kw' }]
        : o.lxSongs;
      return Promise.resolve({ ok: true, songs: songs });
    }
    return Promise.resolve(ENRICH);
  };
  f.win.queueSong = (song) => { queue.push(song); return queue.length - 1; };
  f.win.playQueueAt = (idx) => { played.push(idx); return Promise.resolve(true); };
  return { f, calls, queue, played };
}

const doc = (f) => f.win.document;

test('① 发行卡带 release id（没有它点不开）', async () => {
  const { f } = boot();
  await f.win.stellaMlibPage.openDetail('artists', 'AR1');
  await Promise.resolve();
  await Promise.resolve();
  // 这张是「未收藏」的发行：收起态不显示，主人要先点「查看全部」才看得见（与真实流程一致）。
  assert.equal(doc(f).getElementById('mlib-detail-sections').querySelector('.stella-mlib-release-card'), null,
    '收起态不该列未在库的发行');
  f.win.stellaMlibPage.toggleArtistReleases();
  const card = doc(f).getElementById('mlib-detail-sections').querySelector('.stella-mlib-release-card');
  assert.ok(card, '展开后应有发行卡');
  assert.equal(card.getAttribute('data-mlib-release-id'), 'r1');
});

test('② 打开发行页：拉清单并铺出曲目行', async () => {
  const { f, calls } = boot();
  await f.win.stellaMlibPage.openDetail('artists', 'AR1');
  await Promise.resolve();
  await Promise.resolve();
  await f.win.stellaMlibPage.openRelease('r1', { name: '黑色柳丁' });
  await Promise.resolve();
  await Promise.resolve();

  assert.ok(calls.some((u) => u.indexOf('/api/artist/release?id=r1') >= 0), '必须按发行 id 取清单');
  const rows = doc(f).getElementById('mlib-release-tracks').querySelectorAll('.stella-mlib-track');
  assert.equal(rows.length, 2, '两首曲目各一行');
  assert.equal(rows[0].getAttribute('data-mlib-release-track'), 's1');
  const head = doc(f).getElementById('mlib-release-head');
  assert.match(head.textContent, /黑色柳丁/);
  assert.equal(doc(f).getElementById('mlib-release-view').hidden, false, '发行视图应可见');
  assert.equal(doc(f).getElementById('mlib-detail-tracks').hidden, true, '艺人层应暂时收起');
});

test('③ 返回：弹一层回艺人页（不是退回艺人轴）', async () => {
  const { f } = boot();
  await f.win.stellaMlibPage.openDetail('artists', 'AR1');
  await Promise.resolve();
  await Promise.resolve();
  await f.win.stellaMlibPage.openRelease('r1', { name: '黑色柳丁' });
  await Promise.resolve();
  await Promise.resolve();
  f.win.stellaMlibPage.popDetailView();
  assert.equal(doc(f).getElementById('mlib-release-view').hidden, true, '发行视图应收起');
  assert.equal(doc(f).getElementById('mlib-detail-tracks').hidden, false, '艺人层要回来');
  assert.equal(doc(f).body.classList.contains('mlib-detail-open'), true, '详情整体不该被关掉');
});

test('④ 播放：解析在线音源后入队并起播', async () => {
  const { f, calls, queue, played } = boot();
  await f.win.stellaMlibPage.openDetail('artists', 'AR1');
  await Promise.resolve();
  await Promise.resolve();
  await f.win.stellaMlibPage.openRelease('r1', { name: '黑色柳丁' });
  await Promise.resolve();
  await Promise.resolve();
  await f.win.stellaMlibPage.playReleaseTrack('s1');
  await Promise.resolve();
  await Promise.resolve();

  assert.ok(calls.some((u) => u.indexOf('/api/lx-source/search') >= 0), '必须走既有在线解析链');
  assert.equal(queue.length, 1, '解析到音源后要入队一次');
  assert.equal(queue[0].url, 'https://cdn/1.mp3');
  assert.equal(played.length, 1, '入队后要起播');
  assert.equal(played[0], 0);
});

test('⑤ 没有音源：按钮置灰标「暂无音源」，不入队不起播', async () => {
  const { f, queue, played } = boot({ lxSongs: [] });
  await f.win.stellaMlibPage.openDetail('artists', 'AR1');
  await Promise.resolve();
  await Promise.resolve();
  await f.win.stellaMlibPage.openRelease('r1', { name: '黑色柳丁' });
  await Promise.resolve();
  await Promise.resolve();
  await f.win.stellaMlibPage.playReleaseTrack('s1');
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(queue.length, 0, '没有音源不许入队');
  assert.equal(played.length, 0, '没有音源不许起播');
  const rows = doc(f).getElementById('mlib-release-tracks').querySelectorAll('.stella-mlib-track');
  const btn = rows[0].querySelector('.stella-mlib-track-more');
  assert.equal(btn.disabled, true, '按钮应置灰');
  assert.equal(btn.getAttribute('title'), '暂无音源');
});

test('⑥ 连点两张发行：晚到的旧响应不得覆盖新的', async () => {
  let releaseResolve = null;
  const f = bootDetail({ detail: { entity: ENTITY, tracks: TRACKS, status: 'ok' } });
  f.win.apiJson = (url) => {
    const u = String(url || '');
    if (u.indexOf('/api/artist/release') >= 0) {
      return new Promise((resolve) => { releaseResolve = resolve; });
    }
    return Promise.resolve(ENRICH);
  };
  await f.win.stellaMlibPage.openDetail('artists', 'AR1');
  await Promise.resolve();
  await Promise.resolve();

  f.win.stellaMlibPage.openRelease('r1', { name: '第一张' });
  await Promise.resolve();
  f.win.stellaMlibPage.openRelease('r2', { name: '第二张' });
  await Promise.resolve();
  releaseResolve(RELEASE); // 第一张的响应此时才回来
  await Promise.resolve();
  await Promise.resolve();

  const rows = doc(f).getElementById('mlib-release-tracks').querySelectorAll('.stella-mlib-track');
  assert.equal(rows.length, 2, '旧响应不得把新发行覆盖掉');
});

test('⑦ 接线守卫：发行卡/曲目播放由 09 委托路由，且排在普通卡与曲行之前', () => {
  const shelf = path.join(__dirname, '..', 'public', 'js', 'modules', '04-shelf');
  const page = fs.readFileSync(path.join(shelf, '08-mlib-page.js'), 'utf8');
  const bind = fs.readFileSync(path.join(shelf, '09-mlib-bindings.js'), 'utf8');
  assert.match(bind, /RELEASE_CARD_SELECTOR = '\.stella-mlib-release-card'/);
  assert.match(bind, /RELEASE_TRACK_SELECTOR = '\[data-mlib-release-track\]'/);
  assert.match(bind, /callPageAction\('openRelease'/);
  assert.match(bind, /callPageAction\('playReleaseTrack'/);
  // 顺序守卫：发行分支必须排在播放/详情之前（它复用了卡与行的类名）
  const releaseIdx = bind.indexOf('if (runReleaseIntent(t)) return;');
  const playIdx = bind.indexOf('if (runPlayIntent(t)) return;');
  assert.ok(releaseIdx > 0 && playIdx > 0, '两条分支都要在');
  assert.ok(releaseIdx < playIdx, '发行分支必须排在播放分支之前');
  assert.match(page, /openRelease: openRelease/);
  assert.match(page, /closeRelease: closeRelease/);
  assert.match(page, /playReleaseTrack: playReleaseTrack/);
});

test('⑧ 接线守卫：返回钮走栈式入口，不再直接关掉整个详情', () => {
  const shelf = path.join(__dirname, '..', 'public', 'js', 'modules', '04-shelf');
  const page = fs.readFileSync(path.join(shelf, '08-mlib-page.js'), 'utf8');
  const bind = fs.readFileSync(path.join(shelf, '09-mlib-bindings.js'), 'utf8');
  assert.match(bind, /callPageAction\('popDetailView', \[\]\)/, '返回钮必须走栈式入口');
  assert.equal(/runDetailBack[\s\S]{0,400}callPageAction\('closeDetail'/.test(bind), false,
    '返回钮不许再直接关掉整个详情（那正是主人反馈的跨层跳）');
  assert.match(page, /popDetailView: popDetailView/, '页面层必须导出入栈动作');
  assert.match(bind, /p\.popDetailView\(\); return;/, 'ESC 也必须走栈式入口（发行页按 ESC 先回艺人页）');
});

test('⑨ 栈：艺人页→发行页→返回，回艺人页；再返回才退出详情', async () => {
  const { f } = boot();
  await f.win.stellaMlibPage.openDetail('artists', 'AR1');
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(doc(f).body.classList.contains('mlib-detail-open'), true, '前置：艺人页开着');

  await f.win.stellaMlibPage.openRelease('r1', { name: '黑色柳喼' });
  await Promise.resolve();
  await Promise.resolve();

  // 第一次返回：只弹发行层
  f.win.stellaMlibPage.popDetailView();
  assert.equal(doc(f).getElementById('mlib-release-view').hidden, true);
  assert.equal(doc(f).body.classList.contains('mlib-detail-open'), true, '第一次返回不得退出详情');

  // 第二次返回：栈空了 ⇒ 退出详情回艺人轴
  f.win.stellaMlibPage.popDetailView();
  assert.equal(doc(f).body.classList.contains('mlib-detail-open'), false, '栈空才退出详情');
});
