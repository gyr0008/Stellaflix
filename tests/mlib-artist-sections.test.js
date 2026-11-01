'use strict';

// 批E-3b：艺人详情的发行分区（专辑 / Single / EP）与展开区回归。
// 口径（spec §5.2/§5.3）：
//   · 收起态只列「已收藏」，展开态追加「未在库」，已收藏的排在前；
//   · 空分区不渲染；
//   · **本地有、线上对不上的专辑永远照常显示**（归「专辑」并标「仅本地」）——匹配失败只影响角标；
//   · 换一位艺人回到收起态。
// 网络侧仍用注入的 apiJson 桩；「在库」标记由服务端算好，页面只消费。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { bootDetail } = require('./helpers/mlib-detail-boot');

const ENTITY = { id: 'AR1', title: '陶喆', sub: '', cover: '', count: 3, playable: true, meta: {} };
const TRACKS = [
  { id: 't1', name: '普通朋友', artist: '陶喆', album: 'I\'m OK', cover: 'file:///c1.jpg', duration: 250, matched: true },
  { id: 't2', name: '东风破', artist: '陶喆', album: '叶惠美', cover: 'file:///c2.jpg', duration: 260, matched: true },
  { id: 't3', name: '某单曲', artist: '陶喆', album: '叶惠美', cover: '', duration: 200, matched: true },
];

function makeEnrich(over) {
  return Object.assign({
    ok: true,
    artistId: '5196',
    name: '陶喆',
    avatar: '',
    brief: '',
    facts: { musicSize: 407, albumSize: 31 },
    releases: [
      { id: 'r1', name: 'I\'m OK', type: '专辑', publishTime: 1200000000000, size: 10, picUrl: 'https://p/1.jpg', inLibrary: true },
      { id: 'r2', name: '黑色柳丁', type: '专辑', publishTime: 1100000000000, size: 12, picUrl: 'https://p/2.jpg', inLibrary: false },
      { id: 'r3', name: '小子', type: 'Single', publishTime: 1300000000000, size: 1, picUrl: 'https://p/3.jpg', inLibrary: false },
      { id: 'r4', name: '某EP', type: 'EP', publishTime: 1000000000000, size: 5, picUrl: 'https://p/4.jpg', inLibrary: false },
    ],
    localMatched: ['I\'m OK'],
    localUnmatched: ['叶惠美'],
  }, over || {});
}

/**
 * 起夹具并打开艺人详情。
 * @param {object} enrich 抓取层返回。
 * @param {Function} run 测试体。
 * @returns {Promise<void>} 测试体结果。
 */
async function open(enrich, run) {
  const f = bootDetail({ detail: { entity: ENTITY, tracks: TRACKS, status: 'ok' } });
  f.win.apiJson = () => Promise.resolve(enrich);
  await f.win.stellaMlibPage.openDetail('artists', 'AR1');
  await Promise.resolve();
  await Promise.resolve();
  const sections = f.win.document.getElementById('mlib-detail-sections');
  return run({ f, sections, doc: f.win.document });
}

const titles = (sections) => sections.querySelectorAll('.stella-mlib-section-title').map((n) => n.textContent);
const cards = (sections) => sections.querySelectorAll('.stella-mlib-release-card');
const cardNames = (sections) => sections.querySelectorAll('.stella-mlib-release-card').map((c) => c.querySelector('.stella-mlib-album-name').textContent);

test('① 收起态只列已收藏：线上 4 张里只有 1 张在库', async () => {
  await open(makeEnrich(), ({ sections }) => {
    const names = cardNames(sections);
    assert.deepEqual(names.includes('I\'m OK'), true, '在库的那张必须出现');
    assert.deepEqual(names.includes('黑色柳丁'), false, '收起态不列未在库的');
    assert.deepEqual(names.includes('小子'), false);
    assert.deepEqual(names.includes('某EP'), false);
  });
});

test('② 对不上线上发行的本地专辑照常显示，并标「仅本地」', async () => {
  await open(makeEnrich(), ({ sections }) => {
    const names = cardNames(sections);
    assert.equal(names.includes('叶惠美'), true, '本地真实存在的专辑绝不能因为匹配失败而消失');
    const local = cards(sections).find((c) => c.querySelector('.stella-mlib-album-name').textContent === '叶惠美');
    assert.match(local.querySelector('.stella-mlib-album-sub').textContent, /仅本地/);
    assert.match(local.querySelector('.stella-mlib-album-sub').textContent, /2 首/, '曲目数按本地该专辑的曲目算');
  });
});

test('③ 展开后列出全部发行，且在库的排在前面', async () => {
  await open(makeEnrich(), ({ f, sections }) => {
    f.win.stellaMlibPage.toggleArtistReleases();
    const names = cardNames(sections);
    assert.equal(names.length, 5, '4 张线上发行 + 1 张仅本地');
    assert.equal(names[0], 'I\'m OK', '在库的必须排第一');
    assert.equal(names.includes('黑色柳丁'), true, '展开后未在库的也要出来');
    assert.equal(names.includes('某EP'), true);
  });
});

test('④ 分区按类型分组：专辑 / Single / EP 各自成区', async () => {
  await open(makeEnrich(), ({ f, sections }) => {
    f.win.stellaMlibPage.toggleArtistReleases();
    assert.deepEqual(titles(sections), ['专辑', 'Single', 'EP'], '三档分区按固定顺序出现');
  });
});

test('⑤ 空分区不渲染（没有 EP 就不出 EP 标题）', async () => {
  const enrich = makeEnrich({
    releases: [
      { id: 'r1', name: 'I\'m OK', type: '专辑', publishTime: 1, size: 10, picUrl: '', inLibrary: true },
      { id: 'r3', name: '小子', type: 'Single', publishTime: 2, size: 1, picUrl: '', inLibrary: true },
    ],
    localUnmatched: [],
  });
  await open(enrich, ({ sections }) => {
    assert.deepEqual(titles(sections), ['专辑', 'Single'], '空分区不得强行渲染');
  });
});

test('⑥ 换一位艺人回到收起态', async () => {
  const f = bootDetail({
    detail: (axis, id) => ({ entity: Object.assign({}, ENTITY, { id: id, title: id === 'AR1' ? '陶喆' : '卢广仲' }), tracks: TRACKS, status: 'ok' }),
  });
  f.win.apiJson = () => Promise.resolve(makeEnrich());
  await f.win.stellaMlibPage.openDetail('artists', 'AR1');
  await Promise.resolve();
  await Promise.resolve();
  f.win.stellaMlibPage.toggleArtistReleases(); // 展开
  const sections = f.win.document.getElementById('mlib-detail-sections');
  assert.equal(cardNames(sections).length, 5, '前置条件：已展开');

  await f.win.stellaMlibPage.openDetail('artists', 'AR2');
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(cardNames(sections).length, 2, '换人后应回到收起态（在库 1 张 + 仅本地 1 张）');
});

test('⑦ 接线守卫：展开钮由 09 的唯一委托路由到页面层', () => {
  const shelf = path.join(__dirname, '..', 'public', 'js', 'modules', '04-shelf');
  const page = fs.readFileSync(path.join(shelf, '08-mlib-page.js'), 'utf8');
  const bind = fs.readFileSync(path.join(shelf, '09-mlib-bindings.js'), 'utf8');
  assert.match(bind, /ARTIST_RELEASES_TOGGLE_SELECTOR = '\.stella-mlib-overview-toggle'/);
  assert.match(bind, /callPageAction\('toggleArtistReleases'/);
  assert.match(page, /toggleArtistReleases: toggleArtistReleases/, '页面层必须导出该动作');
  assert.equal(/overview-toggle'\)\.addEventListener/.test(page), false, '页面层不得自行挂监听');
});
