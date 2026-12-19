'use strict';

/**
 * 六期 B5：详情页「播放」→ Torznab 候选列表 → 选中入队起播（detail-source 接线）契约。
 * ----------------------------------------------------------------------------
 * 覆盖（计划 Batch B5 完成标准 / B4 移交契约）：
 *   A. 种子检索作为第一源出现在候选面板最前，行展示「体积 · 做种数」，
 *      徽章为「BT」（不复用「直链」误称）；远端标题只走 textContent，不落 innerHTML；
 *   B. 点击候选 → SFV.torrentPlayback.start 收到候选与本轮候选池（换源重试来源）；
 *   C. Torznab 固定错误码（如 NO_INDEXERS）→ 面板中文提示；纯 BT 场景不触发
 *      「自带源兜底」的误导性 toast；
 *   D. 错误态「重试」经 retrySource 重新调用 Torznab 搜索；
 *   E. 有 CMS 源时既有「自带源兜底」行为不回退。
 *
 * 运行：node --test tests/b5-torznab-candidates.test.js
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, 'public', 'video', p), 'utf8');
const { makeEl, fire } = require('./helpers/huilian-harness');

const flush = async (n) => { for (let i = 0; i < (n || 40); i++) await Promise.resolve(); };

function load(opts) {
  opts = opts || {};
  const toasts = [];
  const starts = [];
  const tzCalls = [];
  const playEpisodeCalls = [];
  const body = makeEl('body');
  const doc = {
    createElement: (tag) => makeEl(tag),
    body,
    documentElement: body,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const sf = {
    detail: {
      toast: (m) => toasts.push(String(m)),
      classifyCandidateEmbed: () => false,
      isKazumiView: (v) => !!(v && v.isKazumi),
    },
    model: { getProgress: () => null, canonicalTrackKey: () => null },
    watchHistory: { update: () => {} },
    kazumi: { getEnabledSearchRules: () => [], searchRule: async () => ({ items: [], errors: [] }) },
    online: { playEpisode: (v2, ep, play, o) => playEpisodeCalls.push({ v2, ep, play, o }) },
    player: { getVideoEl: () => null },
    sources: opts.sources || {
      getEnabledSources: () => [],
      search: async () => ({ items: [], errors: [] }),
      detail: async () => ({ ok: false, plays: [] }),
    },
    torrentPlayback: { start: (o) => starts.push(o) },
  };
  const sandbox = {
    console, Promise, Date, Math, JSON, RegExp, String, Number, Object, Array, Error,
    Set, Map, isFinite, document: doc,
    requestAnimationFrame: (fn) => { try { fn(); } catch (e) {} },
    setTimeout: (fn) => { try { fn(); } catch (e) {} return 0; },
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    encodeURIComponent, decodeURIComponent,
    StellaflixVideo: sf,
    stellaflixVideo: {
      torznab: {
        search: (q) => { tzCalls.push(q); return opts.search ? opts.search(q) : Promise.resolve({ ok: false, error: 'TORZNAB_NO_INDEXERS' }); },
      },
    },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(read('quality/quality-core.js'), sandbox, { filename: 'quality-core.js' });
  vm.runInContext(read('search-filter-core.js'), sandbox, { filename: 'search-filter-core.js' });
  vm.runInContext(read('source-picker.js'), sandbox, { filename: 'source-picker.js' });
  sf.detailSource = undefined; // 幂等守卫清除（同进程多沙盒）
  vm.runInContext(read('detail-source.js'), sandbox, { filename: 'detail-source.js' });
  return { ds: sf.detailSource, sf, doc, body, toasts, starts, tzCalls, playEpisodeCalls };
}

const RESULTS = [
  { title: '测试片 The Test 2020 1080P BluRay x264', sizeBytes: 2 * 1073741824, seeders: 42, leechers: 3, infoHash: 'a'.repeat(40), magnet: 'magnet:?xt=urn:btih:' + 'a'.repeat(40) },
  { title: '测试片 The Test 2020 720P WEB-DL', sizeBytes: 1073741824, seeders: 7, leechers: 1, infoHash: 'b'.repeat(40), magnet: 'magnet:?xt=urn:btih:' + 'b'.repeat(40) },
];

const okSearch = () => Promise.resolve({ ok: true, data: { query: '测试片', results: RESULTS, errors: [], stats: {}, cached: false } });

const view = () => ({ key: 'v1', title: '测试片', pic: '', year: '2020' });

const pickerRoot = (ctx) => ctx.body.querySelector('.sfv-picker');
const sectionOf = (ctx, key) => pickerRoot(ctx).querySelector('.sfv-picker-source[data-key="' + key + '"]');
const rowsOf = (ctx, key) => sectionOf(ctx, key).querySelectorAll('.sfv-picker-row');

// ---------------------------------------------------------------- A 候选面板

test('A 种子检索为第一源；行展示体积/做种数；徽章 BT；远端标题仅 textContent', async () => {
  const ctx = load({ search: okSearch });
  ctx.ds.onPlayClick(view(), makeEl('div'));
  await flush();

  const root = pickerRoot(ctx);
  const pills = root.querySelectorAll('.sfv-picker-pill');
  assert.strictEqual(pills[0].getAttribute('data-key'), 'torznab', '种子检索应为第一个源 Tab');

  const rows = rowsOf(ctx, 'torznab');
  assert.strictEqual(rows.length, 2, '两条 Torznab 结果应渲染两行');
  const sub0 = rows[0].querySelector('.sfv-picker-row-sub').textContent;
  assert.match(sub0, /2\.0 GiB/, '应展示体积');
  assert.match(sub0, /做种 42/, '应展示做种数');
  const label0 = rows[0].querySelector('.sfv-picker-row-label');
  assert.strictEqual(label0.textContent, RESULTS[0].title, '远端标题原样进文本节点');
  assert.strictEqual(rows[0]._innerHTML, '', '不得使用 innerHTML 渲染远端文本');
  assert.strictEqual(rows[0].querySelector('.sfv-picker-row-badge').textContent, 'BT', 'BT 候选徽章应为 BT');
});

// ---------------------------------------------------------------- B 选中 → 控制器

test('B 点击候选 → torrentPlayback.start 收到候选与本轮候选池', async () => {
  const ctx = load({ search: okSearch });
  ctx.ds.onPlayClick(view(), makeEl('div'));
  await flush();
  const rows = rowsOf(ctx, 'torznab');
  fire(rows[0], 'click');
  await flush();
  assert.strictEqual(ctx.starts.length, 1, '应调用闭环控制器');
  const arg = ctx.starts[0];
  assert.strictEqual(arg.candidate.magnet, RESULTS[0].magnet);
  assert.strictEqual(arg.candidate.infoHash, RESULTS[0].infoHash);
  assert.strictEqual(arg.candidate.title, RESULTS[0].title);
  assert.ok(Array.isArray(arg.candidates) && arg.candidates.length === 2, '换源重试池应为两条 BT 候选');
  assert.strictEqual(arg.candidates[0].kind, 'torznab');
});

// ---------------------------------------------------------------- C 错误码中文 + 不误回退

test('C NO_INDEXERS → 面板中文提示；纯 BT 场景不触发自带源兜底 toast', async () => {
  const ctx = load({ search: () => Promise.resolve({ ok: false, error: 'TORZNAB_NO_INDEXERS' }) });
  ctx.ds.onPlayClick(view(), makeEl('div'));
  await flush();
  const sec = sectionOf(ctx, 'torznab');
  const msg = sec.querySelector('.sfv-picker-error-msg');
  assert.ok(msg, '应有错误部件');
  assert.match(msg.textContent, /索引器/, '固定码应转中文提示');
  assert.deepStrictEqual(ctx.toasts, [], '纯 BT 场景不得弹「未找到可用播放源」');
  const pill = pickerRoot(ctx).querySelector('.sfv-picker-pill[data-key="torznab"]');
  assert.ok(pill, '应有 torznab Tab');
  const dot = pill.querySelector('.sfv-picker-dot');
  assert.match(dot.className, /sfv-picker-dot--error/, '状态点应为错误红');
});

// ---------------------------------------------------------------- D 重试

test('D 错误态「重试」→ retrySource 重新发起 Torznab 搜索', async () => {
  let n = 0;
  const ctx = load({
    search: () => {
      n += 1;
      return n === 1
        ? Promise.resolve({ ok: false, error: 'TORZNAB_SEARCH_FAILED' })
        : okSearch();
    },
  });
  ctx.ds.onPlayClick(view(), makeEl('div'));
  await flush();
  assert.strictEqual(n, 1);
  await ctx.ds.retrySource('torznab');
  await flush();
  assert.strictEqual(n, 2, '重试应重新搜索');
  assert.strictEqual(rowsOf(ctx, 'torznab').length, 2, '重试命中后应增量填充');
});

// ---------------------------------------------------------------- E 既有兜底不回退

test('E 存在 CMS 源且全部落空时，自带源兜底仍触发（hasLegacyUnit 行为）', async () => {
  const detail = async () => ({
    ok: true,
    plays: [{ from: '默认', episodes: [{ name: '第1集', url: 'https://s.invalid/1', index: 0 }] }],
  });
  const ctx = load({
    search: () => Promise.resolve({ ok: false, error: 'TORZNAB_NO_INDEXERS' }),
    sources: {
      getEnabledSources: () => [{ id: 's1', name: '站A' }],
      search: async () => ({ items: [], errors: [] }),
      detail,
    },
  });
  ctx.ds.onPlayClick(Object.assign(view(), { source: { id: 's1' }, vodId: '1' }), makeEl('div'));
  await flush();
  assert.strictEqual(ctx.playEpisodeCalls.length, 1, 'CMS 自带源兜底应起播');
});
