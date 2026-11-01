'use strict';

// 批E-3a：艺人详情页接入抓取层后的渲染回归（hero 头像 / 简介 / 事实行 / 总览行）。
// 夹具：tests/helpers/mlib-detail-boot.js 的共用 bootDetail（真读层 + 真页面 + 假 DOM），
// 网络侧用注入到沙箱的 apiJson 桩，不打真网、不起 server。
// 钉住：
//   ① 抓取缺席（apiJson 不存在）时页面照常渲染首字母、不出简介与总览行——静默降级；
//   ② 抓到后 hero 用 enrich.avatar、简介带来源行与正文、总览行是「共 N 张发行 · 你收藏了 M 张」；
//   ③ 长简介才给「展开」，点击切换 is-expanded 与按钮文案；
//   ④ 短简介不给展开钮；
//   ⑤ 抓取失败不出简介/总览行，且同一位艺人**不重复请求**（页面内 error 缓存）；
//   ⑥ 晚到结果只回填「当前还在看的那一位」，玩家已切走时不得覆盖。

const test = require('node:test');
const assert = require('node:assert/strict');
const { bootDetail } = require('./helpers/mlib-detail-boot');

const ARTIST_ENTITY = { id: 'AR1', title: '陶喆', sub: '', cover: '', count: 2, playable: true, meta: {} };
const TRACKS = [
  { id: 't1', name: '普通朋友', artist: '陶喆', album: 'I\'m OK', cover: '', duration: 250, matched: true },
  { id: 't2', name: '东风破', artist: '陶喆', album: '叶惠美', cover: '', duration: 260, matched: true },
];

const ENRICH_OK = {
  ok: true,
  resolvedFrom: 'name',
  artistId: '5196',
  name: '陶喆',
  avatar: 'https://p4.music.126.net/a.jpg?param=200y200',
  brief: '华语流行歌手。',
  facts: { musicSize: 407, albumSize: 31 },
  releases: [
    { id: '1', name: 'I\'m OK', type: '专辑', publishTime: 1000, size: 10, picUrl: '' },
    { id: '2', name: '叶惠美', type: '专辑', publishTime: 2000, size: 10, picUrl: '' },
  ],
  uncertain: false,
  cached: false,
};

/**
 * 起一套详情页夹具。
 * @param {object} opts { enrich } 抓取层返回。
 * @returns {object} { f, calls, stub }。
 */
function boot(opts) {
  const f = bootDetail({
    detail: { entity: ARTIST_ENTITY, tracks: TRACKS, status: 'ok' },
  });
  const calls = [];
  const payload = opts && opts.enrich !== undefined ? opts.enrich : ENRICH_OK;
  f.win.apiJson = function (url) {
    calls.push(String(url));
    if (typeof payload === 'function') return payload(url);
    return Promise.resolve(payload);
  };
  return { f, calls };
}

const headOf = (f) => f.win.document.getElementById('mlib-detail-head');
const moreOf = (f) => f.win.document.getElementById('mlib-detail-more');

test('① 抓取缺席：静默降级成首字母，不出简介与总览行', async () => {
  const f = bootDetail({ detail: { entity: ARTIST_ENTITY, tracks: TRACKS, status: 'ok' } });
  // 不注入 apiJson：沙箱里没有这个函数
  await f.win.stellaMlibPage.openDetail('artists', 'AR1');
  const head = headOf(f);
  assert.equal(head.querySelector('.stella-mlib-artist-img'), null, '拿不到图就不许挂 img');
  assert.equal(head.querySelector('.stella-mlib-artist-initial').textContent, '陶', '应回落到首字母占位（中文名取首字）');
  assert.equal(head.querySelector('.stella-mlib-artist-bio'), null, '没有简介就不渲染该区块');
  assert.equal(moreOf(f).querySelector('.stella-mlib-detail-overview'), null, '没有发行数据就不出总览行');
});

test('② 抓到后：头像用 enrich.avatar、简介带来源行、总览行陈述事实', async () => {
  const { f, calls } = boot({});
  await f.win.stellaMlibPage.openDetail('artists', 'AR1');
  await Promise.resolve(); // 让抓取 promise 的 then 跑完
  await Promise.resolve();

  const head = headOf(f);
  const img = head.querySelector('.stella-mlib-artist-img');
  assert.ok(img, '有了头像就应该挂 img');
  assert.equal(img.src, ENRICH_OK.avatar, '头像必须用抓取层给的地址');

  const source = head.querySelector('.stella-mlib-artist-bio-source');
  assert.ok(source, '简介区应有来源行');
  assert.equal(source.querySelector('span').textContent, '来源: 网易云音乐');
  const link = source.querySelector('.stella-mlib-artist-bio-link');
  assert.equal(link.getAttribute('href'), 'https://music.163.com/#/artist?id=5196', '「查看条目」指向该艺人页');
  assert.equal(head.querySelector('.stella-mlib-artist-bio-text').textContent, ENRICH_OK.brief);

  const overview = moreOf(f).querySelector('.stella-mlib-detail-overview');
  assert.ok(overview, '应渲染总览行');
  assert.equal(overview.querySelector('.stella-mlib-overview-total').textContent, '共 2 张发行');
  assert.equal(overview.querySelector('.stella-mlib-overview-owned').textContent, '你收藏了 2 张', '本地专辑数按曲目里的专辑名去重');

  assert.equal(calls.length, 1, '一次详情只该发一次抓取请求');
  assert.match(calls[0], /\/api\/artist\/enrich\?name=/);
  assert.match(calls[0], /want=all/);
});

test('③ 事实行按本地口径给「N 张专辑 · M 首」', async () => {
  const { f } = boot({});
  await f.win.stellaMlibPage.openDetail('artists', 'AR1');
  const meta = headOf(f).querySelector('.stella-mlib-head-meta');
  assert.equal(meta.textContent, '2 张专辑 · 2 首');
});

test('④ 长简介才给「展开」，点击切换状态与文案', async () => {
  const longBrief = '很长'.repeat(80);
  const { f } = boot({ enrich: Object.assign({}, ENRICH_OK, { brief: longBrief }) });
  await f.win.stellaMlibPage.openDetail('artists', 'AR1');
  await Promise.resolve();
  await Promise.resolve();

  const head = headOf(f);
  const toggle = head.querySelector('.stella-mlib-artist-bio-toggle');
  assert.ok(toggle, '超长简介应给展开钮');
  assert.equal(toggle.textContent, '展开');
  const text = head.querySelector('.stella-mlib-artist-bio-text');
  assert.equal(text.classList.contains('is-expanded'), false, '默认收起');

  // 页面层不挂监听（F2 单一属主）：翻转由 09 委托转调本层导出的 toggleArtistBio。
  f.win.stellaMlibPage.toggleArtistBio(toggle);
  assert.equal(text.classList.contains('is-expanded'), true, '点一次应展开');
  assert.equal(toggle.textContent, '收起');

  f.win.stellaMlibPage.toggleArtistBio(toggle);
  assert.equal(text.classList.contains('is-expanded'), false, '再点一次应收回');
  assert.equal(toggle.textContent, '展开');
});

test('④b 接线守卫：简介展开由 09 的 click 委托路由到页面层，页面层不挂监听', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const shelf = path.join(__dirname, '..', 'public', 'js', 'modules', '04-shelf');
  const page = fs.readFileSync(path.join(shelf, '08-mlib-page.js'), 'utf8');
  const bind = fs.readFileSync(path.join(shelf, '09-mlib-bindings.js'), 'utf8');
  assert.equal(/stella-mlib-artist-bio-toggle'\)\.addEventListener|toggle\.addEventListener/.test(page), false,
    '页面层不得给简介钮挂监听（唯一委托归 09）');
  assert.match(bind, /ARTIST_BIO_TOGGLE_SELECTOR = '\.stella-mlib-artist-bio-toggle'/);
  assert.match(bind, /runArtistBioToggle[\s\S]{0,240}callPageAction\('toggleArtistBio'/);
  assert.match(bind, /if \(runArtistBioToggle\(t\)\) return;/, '委托链里必须真的调用它，否则钩子形同虚设');
});

test('⑤ 短简介不给展开钮', async () => {
  const { f } = boot({});
  await f.win.stellaMlibPage.openDetail('artists', 'AR1');
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(headOf(f).querySelector('.stella-mlib-artist-bio-toggle'), null, '短简介不该出现展开钮');
});

test('⑥ 抓取失败：不出简介与总览行，且同一位艺人不再重复请求', async () => {
  const { f, calls } = boot({ enrich: { ok: false, error: 'NOT_FOUND', artistId: '' } });
  await f.win.stellaMlibPage.openDetail('artists', 'AR1');
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(headOf(f).querySelector('.stella-mlib-artist-bio'), null, '失败不出简介');
  assert.equal(moreOf(f).querySelector('.stella-mlib-detail-overview'), null, '失败不出总览行');
  assert.equal(headOf(f).querySelector('.stella-mlib-artist-img'), null, '失败回落首字母');
  assert.equal(calls.length, 1);

  // 返回再进同一位艺人：页面内 error 缓存应拦住第二次请求（防失败风暴）
  await f.win.stellaMlibPage.closeDetail();
  await f.win.stellaMlibPage.openDetail('artists', 'AR1');
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(calls.length, 1, '失败结论已缓存，不该再打一次网');
});

test('⑦ 晚到结果只回填当前这位，玩家已切走时不得覆盖', async () => {
  const resolvers = [];
  const f = bootDetail({
    detail: (axis, id) => (id === 'AR1'
      ? { entity: ARTIST_ENTITY, tracks: TRACKS, status: 'ok' }
      : { entity: Object.assign({}, ARTIST_ENTITY, { id: 'AR2', title: '卢广仲' }), tracks: TRACKS, status: 'ok' }),
  });
  // 每次请求各自挂一个 resolver，绝不共用——否则「先发后到」这个场景根本造不出来。
  f.win.apiJson = () => new Promise((resolve) => { resolvers.push(resolve); });

  await f.win.stellaMlibPage.openDetail('artists', 'AR1'); // 第一位：请求挂起（resolvers[0]）
  await f.win.stellaMlibPage.openDetail('artists', 'AR2'); // 玩家立刻切到第二位（resolvers[1]）
  assert.equal(resolvers.length, 2, '两位艺人应各发一次请求');
  resolvers[0](ENRICH_OK);                                 // 第一位的结果此时才回来
  await Promise.resolve();
  await Promise.resolve();

  const title = headOf(f).querySelector('.stella-mlib-detail-title');
  assert.equal(title.textContent, '卢广仲', '标题必须还是当前这位');
  assert.equal(headOf(f).querySelector('.stella-mlib-artist-bio'), null, '晚到的简介不得贴到别人头上');
  assert.equal(headOf(f).querySelector('.stella-mlib-artist-img'), null, '晚到的头像不得贴到别人头上');
});
