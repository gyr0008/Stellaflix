'use strict';

// 批E-3c：「不是这位艺人」纠正入口的渲染与写回回归。
// 口径（spec §5.5）：
//   · 入口只在「按名字猜出来的 / 量级存疑 / 已忽略 / 已钉住」时出现——前两种要能纠，后两种要能反悔；
//   · 展开后列候选（带「N 首歌」量级），外加「都不是」「恢复自动」两条退路；
//   · 选中即 POST /api/artist/pin，随后作废页面缓存并重新抓取（否则还顶着上一位的头像）。
// 页面层依旧零监听：开合与选人都由 09 的唯一 click 委托路由。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { bootDetail } = require('./helpers/mlib-detail-boot');

const ENTITY = { id: 'AR1', title: '陶喆', sub: '', cover: '', count: 2, playable: true, meta: {} };
const TRACKS = [
  { id: 't1', name: '普通朋友', artist: '陶喆', album: 'I\'m OK', cover: '', duration: 250, matched: true },
];

const CANDIDATES = [
  { id: '5196', name: '陶喆', musicSize: 407, albumSize: 31 },
  { id: '31213543', name: '陶喆', musicSize: 2, albumSize: 0 },
];

function makeEnrich(over) {
  return Object.assign({
    ok: true,
    resolvedFrom: 'name',
    artistId: '5196',
    name: '陶喆',
    avatar: '',
    brief: '',
    facts: { musicSize: 407, albumSize: 31 },
    releases: [],
    candidates: CANDIDATES,
    pinned: false,
    uncertain: false,
    cached: false,
  }, over || {});
}

/**
 * 起夹具：apiJson 同时服务 enrich(GET) 与 pin(POST)，并记账。
 * @param {object} enrich enrich 返回体。
 * @param {Function} run 测试体。
 * @returns {Promise<void>} 测试体结果。
 */
async function open(enrich, run) {
  const f = bootDetail({ detail: { entity: ENTITY, tracks: TRACKS, status: 'ok' } });
  const calls = [];
  f.win.apiJson = (url, opts) => {
    const u = String(url || '');
    const method = (opts && opts.method) || 'GET';
    let body = null;
    try { body = opts && opts.body ? JSON.parse(opts.body) : null; } catch (_e) { body = null; }
    calls.push({ url: u, method: method, body: body });
    if (u.indexOf('/api/artist/pin') >= 0) return Promise.resolve({ ok: true, key: '陶喆' });
    return Promise.resolve(enrich);
  };
  await f.win.stellaMlibPage.openDetail('artists', 'AR1');
  await Promise.resolve();
  await Promise.resolve();
  const head = f.win.document.getElementById('mlib-detail-head');
  return run({ f, head, calls });
}

const entryOf = (head) => head.querySelector('.stella-mlib-pin-open');
const optionsOf = (head) => head.querySelectorAll('.stella-mlib-pin-option');

test('① 按名字猜出来的身份 → 出现纠正入口', async () => {
  await open(makeEnrich({ resolvedFrom: 'name' }), ({ head }) => {
    const entry = entryOf(head);
    assert.ok(entry, '按名字解析的必须给纠正入口');
    assert.equal(entry.textContent, '不是这位艺人？');
  });
});

test('② 靠缓存身份且没钉过 → 不给入口（没有可纠的东西）', async () => {
  await open(makeEnrich({ resolvedFrom: 'cache', candidates: [], pinned: false }), ({ head }) => {
    assert.equal(entryOf(head), null, '用户没质疑过、也是确定的身份，不该在信息区塞一行无用文字');
  });
});

test('③ 已忽略（解绑态）→ 入口变成「恢复自动匹配」', async () => {
  await open(makeEnrich({ resolvedFrom: 'cache', unbound: true, artistId: '', candidates: [], pinned: true }), ({ head }) => {
    const entry = entryOf(head);
    assert.ok(entry, '解绑态必须留退路，否则用户点错了再也回不来');
    assert.match(entry.textContent, /恢复自动匹配/);
  });
});

test('④ 打开候选面板：每位候选一颗钮，另加「都不是」「恢复自动」', async () => {
  await open(makeEnrich(), ({ f, head }) => {
    f.win.stellaMlibPage.toggleArtistPinChooser();
    const opts = optionsOf(head);
    assert.equal(opts.length, 4, '2 位候选 + 都不是 + 恢复自动');
    const picks = opts.map((n) => n.getAttribute('data-mlib-pin-pick'));
    assert.deepEqual(picks.slice(0, 2), ['5196', '31213543'], '候选按服务端给的顺序列出');
    assert.equal(picks.includes('none'), true);
    assert.equal(picks.includes('auto'), true);
    // 量级必须露出来：重名时靠「407 首歌 vs 2 首歌」认人
    const meta = opts[0].querySelector('.stella-mlib-pin-option-meta');
    assert.equal(meta.textContent, '407 首歌');
  });
});

test('⑤ 选中某位候选：POST 带上该 id，并立刻重新抓取', async () => {
  await open(makeEnrich(), async ({ f, head, calls }) => {
    f.win.stellaMlibPage.toggleArtistPinChooser();
    f.win.stellaMlibPage.chooseArtistPin('5196');
    await Promise.resolve();
    await Promise.resolve();

    const pin = calls.find((c) => c.url.indexOf('/api/artist/pin') >= 0);
    assert.ok(pin, '必须发出写回请求');
    assert.equal(pin.method, 'POST', '写操作不许用 GET');
    assert.equal(pin.body.artistId, '5196');
    assert.equal(pin.body.name, '陶喆');
    const refetch = calls.filter((c) => c.url.indexOf('/api/artist/enrich') >= 0);
    assert.equal(refetch.length, 2, '改完必须重抓一次（否则还顶着上一位的头像）');
    // 选完即作废旧结论：头部被重绘成「无抓取数据」的形态，候选面板自然消失。
    assert.equal(head.querySelector('.stella-mlib-pin-panel'), null, '选完应收起面板');
    assert.equal(head.querySelector('.stella-mlib-pin-open'), null, '旧结论作废后连入口一起消失，等新数据回来再重建');
  });
});

test('⑥ 选「都不是」：POST 空 id（解绑但保持冻结）', async () => {
  await open(makeEnrich(), async ({ f, calls }) => {
    f.win.stellaMlibPage.chooseArtistPin('none');
    await Promise.resolve();
    await Promise.resolve();
    const pin = calls.find((c) => c.url.indexOf('/api/artist/pin') >= 0);
    assert.equal(pin.body.artistId, '');
    assert.equal(Object.prototype.hasOwnProperty.call(pin.body, 'reset'), false);
  });
});

test('⑦ 选「恢复自动」：POST reset:true，不带 artistId', async () => {
  await open(makeEnrich({ unbound: true, artistId: '', candidates: [], pinned: true }), async ({ f, calls }) => {
    f.win.stellaMlibPage.chooseArtistPin('auto');
    await Promise.resolve();
    await Promise.resolve();
    const pin = calls.find((c) => c.url.indexOf('/api/artist/pin') >= 0);
    assert.equal(pin.body.reset, true);
    assert.equal(Object.prototype.hasOwnProperty.call(pin.body, 'artistId'), false);
  });
});

test('⑧ 写回失败不假装成功：面板状态与展示都不变', async () => {
  const f = bootDetail({ detail: { entity: ENTITY, tracks: TRACKS, status: 'ok' } });
  const calls = [];
  f.win.apiJson = (url, opts) => {
    const u = String(url || '');
    calls.push(u);
    if (u.indexOf('/api/artist/pin') >= 0) return Promise.resolve({ ok: false, error: 'STORE_UNAVAILABLE' });
    return Promise.resolve(makeEnrich());
  };
  await f.win.stellaMlibPage.openDetail('artists', 'AR1');
  await Promise.resolve();
  await Promise.resolve();
  const before = calls.length;
  f.win.stellaMlibPage.chooseArtistPin('5196');
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(calls.length, before + 1, '写失败后不该再去重抓');
});

test('⑨ 接线守卫：开合与选人由 09 委托路由，页面层零监听', () => {
  const shelf = path.join(__dirname, '..', 'public', 'js', 'modules', '04-shelf');
  const page = fs.readFileSync(path.join(shelf, '08-mlib-page.js'), 'utf8');
  const bind = fs.readFileSync(path.join(shelf, '09-mlib-bindings.js'), 'utf8');
  assert.match(bind, /ARTIST_PIN_OPEN_SELECTOR = '\.stella-mlib-pin-open'/);
  assert.match(bind, /ARTIST_PIN_PICK_SELECTOR = '\[data-mlib-pin-pick\]'/);
  assert.match(bind, /callPageAction\('toggleArtistPinChooser'/);
  assert.match(bind, /callPageAction\('chooseArtistPin'/);
  assert.equal(/pin-open'\)\.addEventListener|pin-option'\)\.addEventListener/.test(page), false,
    '页面层不得自行挂监听');
});
