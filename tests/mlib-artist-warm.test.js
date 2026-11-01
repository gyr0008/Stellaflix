'use strict';

// 批E-4：后台补墙（艺人墙头像预热）的边界回归。
// 这批是**唯一会真的访问第三方**的地方，所以每一条限制都必须被钉住，不能只写在注释里：
//   ① 开关关掉 → 一次请求都不发；
//   ② 已有结论（成功或失败）的名字不再补，避免慢速重试风暴；
//   ③ 单次会话最多补 80 位；
//   ④ 并发不超过 2；
//   ⑤ 连续 3 次失败立刻停整轮（风控刹车）；
//   ⑥ 补到的头像就地换到网格卡上，不重排整墙；
//   ⑦ 补墙拿的是「部分结论」（只有头像/简介），打开详情仍必须去取发行列表。

const test = require('node:test');
const assert = require('node:assert/strict');
const { bootDetail } = require('./helpers/mlib-detail-boot');

/**
 * 造 N 张艺人卡。
 * @param {number} n 数量。
 * @returns {Array<object>} 读层卡数组。
 */
function artistCards(n) {
  const list = [];
  for (let i = 0; i < n; i += 1) {
    list.push({
      id: 'local-artist:a' + i,
      title: '艺人' + i,
      sub: '1 首',
      cover: '',
      count: 1,
      playable: true,
      meta: { avatar: '', sortKeyPinyin: '' },
      // 用 cjk 桶：other 桶会在首位插一条跨行分界条，children[0] 就不是卡片了（踩过一次）。
      sortBucket: 'cjk',
    });
  }
  return list;
}

/**
 * 起一个艺人轴夹具，并接管 apiJson。
 * @param {object} opts {n, handler} handler(name) → 返回 enrich 体或 Promise。
 * @returns {Promise<object>} {f, calls, peak}。
 */
async function bootWall(opts) {
  const n = (opts && opts.n) || 3;
  const f = bootDetail({
    axisData: { axis: 'artists', cards: artistCards(n), status: 'ok' },
    detail: { entity: { id: 'AR1', title: '艺人0', sub: '', cover: '', count: 1, playable: true, meta: {} }, tracks: [], status: 'ok' },
  });
  const calls = [];
  let inFlight = 0;
  let peak = 0;
  f.win.apiJson = (url) => {
    const u = String(url || '');
    const name = decodeURIComponent((/name=([^&]*)/.exec(u) || [])[1] || '');
    calls.push({ url: u, name });
    inFlight += 1;
    if (inFlight > peak) peak = inFlight;
    const answer = opts && opts.handler ? opts.handler(name, u) : { ok: true, avatar: 'https://a/' + name + '.jpg' };
    return Promise.resolve(answer).then((v) => { inFlight -= 1; return v; }, (e) => { inFlight -= 1; throw e; });
  };
  // 关键：先把开关关掉再渲染，避免 openAxis 排的那一轮自动补墙插进来。
  // 否则「在飞的自动一轮」会让 runNow 因 artistWarmRunning 提前返回，断言全是竞态。
  f.win.stellaMlibWarm.setEnabled(false);
  await f.win.stellaMlibPage.openAxis('artists');
  await Promise.resolve();
  f.win.stellaMlibWarm.setEnabled(true); // 各用例自己显式调 runNow
  return { f, calls, peak: () => peak };
}

test('① 开关关掉：runNow 一次请求都不发', async () => {
  const { f, calls } = await bootWall({ n: 3 });
  f.win.stellaMlibWarm.setEnabled(false);
  const before = calls.length;
  const res = await f.win.stellaMlibWarm.runNow();
  assert.equal(res.done, 0);
  assert.equal(calls.length, before, '关掉后不许再发任何请求');
  assert.equal(f.win.stellaMlibWarm.isEnabled(), false);
});

test('② 已有结论的名字不再补（含失败结论）', async () => {
  const { f, calls } = await bootWall({ n: 2, handler: () => ({ ok: false, error: 'NOT_FOUND' }) });
  // 先手动跑一轮：两个名字都被标记为失败结论
  await f.win.stellaMlibWarm.runNow();
  const afterFirst = calls.length;
  assert.ok(afterFirst >= 1);
  const second = await f.win.stellaMlibWarm.runNow();
  assert.equal(second.done, 0);
  assert.equal(calls.length, afterFirst, '失败过的名字不该在下一轮再被挑到');
});

test('③ 单次会话最多补 80 位', async () => {
  const { f, calls } = await bootWall({ n: 90 });
  // 压住空闲调度先跑的两轮，再用 runNow 拉满上限
  await f.win.stellaMlibWarm.runNow();
  const total = calls.filter((c) => c.url.indexOf('/api/artist/enrich') >= 0).length;
  assert.ok(total <= 80, '一次会话的请求数不得超过 80，实测 ' + total);
  const status = f.win.stellaMlibWarm.status();
  assert.equal(status.limit, 80, '上限必须可被外部读到（不藏在注释里）');
  assert.ok(status.done <= 80);
});

test('④ 并发不超过 2', async () => {
  const { f, peak } = await bootWall({
    n: 8,
    handler: () => new Promise((resolve) => setTimeout(() => resolve({ ok: true, avatar: 'https://a/x.jpg' }), 5)),
  });
  await f.win.stellaMlibWarm.runNow();
  assert.ok(peak() <= 2, '同时在飞的请求不得超过 2，实测峰值 ' + peak());
});

test('⑤ 连续 3 次失败立刻停整轮', async () => {
  const { f, calls } = await bootWall({ n: 12, handler: () => ({ ok: false, error: 'RISK_CONTROL' }) });
  await f.win.stellaMlibWarm.runNow();
  const total = calls.filter((c) => c.url.indexOf('/api/artist/enrich') >= 0).length;
  assert.ok(total <= 4, '连续失败 3 次就该刹车（含并发在飞的余量），实测 ' + total);
  assert.ok(total < 12, '绝不允许把 12 个名字全撞一遍');
});

test('⑥ 补到的头像就地换到网格卡上，且不重排整墙', async () => {
  const { f, calls } = await bootWall({ n: 1, handler: () => ({ ok: true, avatar: 'https://a/face.jpg' }) });
  const grid = f.win.document.getElementById('mlib-grid');
  const cardBefore = grid.children[0];
  assert.equal(cardBefore.querySelector('.stella-mlib-artist-img'), null, '前置：补墙前没有头像图');
  await f.win.stellaMlibWarm.runNow();
  const cardAfter = grid.children[0];
  assert.equal(cardAfter, cardBefore, '必须就地改同一张卡，不许整墙重排');
  const img = cardAfter.querySelector('.stella-mlib-artist-img');
  assert.ok(img, '补到头像后应挂上图');
  assert.equal(img.src, 'https://a/face.jpg');
  assert.ok(calls.length >= 1);
});

test('⑦ 补墙只拿 meta；打开详情仍要取发行列表', async () => {
  const { f, calls } = await bootWall({ n: 1 });
  await f.win.stellaMlibWarm.runNow();
  const warm = calls.filter((c) => c.url.indexOf('want=meta') >= 0);
  assert.ok(warm.length >= 1, '补墙必须用 want=meta（只补头像，省一半负载）');

  const before = calls.length;
  await f.win.stellaMlibPage.openDetail('artists', 'local-artist:a0');
  await Promise.resolve();
  await Promise.resolve();
  const after = calls.slice(before);
  assert.ok(after.some((c) => c.url.indexOf('want=all') >= 0), '打开详情必须重新取全量（否则分区永远空着）');
});

test('⑨ 网格重绘后头像仍在（真相源是页面缓存，不是 DOM 补丁）', async () => {
  const { f } = await bootWall({ n: 1, handler: () => ({ ok: true, avatar: 'https://a/face.jpg' }) });
  await f.win.stellaMlibWarm.runNow();
  const grid = f.win.document.getElementById('mlib-grid');
  assert.ok(grid.querySelector('.stella-mlib-artist-img'), '前置：补完后墙上有图');

  // 整面重绘（读层重发同一批卡）：节点会被重建，读层卡里并没有 avatar 字段。
  await f.win.stellaMlibPage.openAxis('artists');
  await Promise.resolve();
  assert.ok(grid.querySelector('.stella-mlib-artist-img'),
    '重绘后头像必须还在 —— 只 patch DOM 的话一次重绘就前功尽弃');
});

test('⑧ 空闲调度：艺人轴渲染后自动排一次，关掉开关则不排', async () => {
  const f = bootDetail({ axisData: { axis: 'artists', cards: artistCards(2), status: 'ok' } });
  let calls = 0;
  f.win.apiJson = () => { calls += 1; return Promise.resolve({ ok: true, avatar: 'https://a/x.jpg' }); };
  f.win.stellaMlibWarm.setEnabled(false);
  await f.win.stellaMlibPage.openAxis('artists');
  await Promise.resolve();
  assert.equal(calls, 0, '开关关着时渲染艺人轴不应触发任何预热');

  f.win.stellaMlibWarm.setEnabled(true);
  await f.win.stellaMlibPage.openAxis('artists');
  await Promise.resolve();
  // 走出空闲/定时调度，允许它真的跑
  await new Promise((r) => setTimeout(r, 2100));
  assert.ok(calls >= 1, '开着时渲染艺人轴应在空闲后开跑');
});
