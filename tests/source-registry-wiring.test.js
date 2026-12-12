'use strict';
/**
 * tests/source-registry-wiring.test.js — 源注册表接线（方向 A · Batch A7）
 * ----------------------------------------------------------------------------
 * 覆盖计划 Batch A7：
 *   1. 顺序注入：collectSourceUnits() 的单元顺序按 SFV.sourceRegistry.list() 的
 *      priority 降序排列（注册表在场时）；
 *   2. 优先级权重：sortPlaysByQuality/orderPlaysByQuality 纳入来源优先级作为
 *      次级排序键，但仅在「显式优先级覆盖」（priority !== 默认 50）时生效；
 *   3. 禁用过滤：collectSourceUnits() 跳过 registry.enabled===false 的源；
 *   4. 三项退化等价：
 *      (a) registry 缺席/未加载 → 单元顺序与旧实现逐字节一致（且不过滤）；
 *      (b) 无 opts / 无新字段 → 线路排序输出与旧实现完全一致；
 *      (c) registry 在场但无任何显式优先级 → 单元顺序与排序输出均不改变。
 *
 * 手法：node:test + node:vm；真实载入 sources-core + source-registry + search-filter-core
 *      + detail-source，localStorage 内存 stub；不触网、不起真子进程。
 * 运行：node --test tests/source-registry-wiring.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, 'public', 'video', p), 'utf8');

/** 内存 localStorage：同一实例可在多个沙盒间共享以模拟持久化。 */
function makeLocalStorage(initial) {
  const map = new Map(Object.entries(initial || {}));
  return {
    getItem: (k) => (map.has(String(k)) ? map.get(String(k)) : null),
    setItem: (k, v) => { map.set(String(k), String(v)); },
    removeItem: (k) => { map.delete(String(k)); },
    clear: () => { map.clear(); },
    _dump: () => Object.fromEntries(map),
  };
}

function deferred() {
  let res;
  const p = new Promise((r) => { res = r; });
  return { p, res };
}

// vm 产物跨 realm，深比较前先 JSON 化（避免原型差异误报）
const plain = (x) => JSON.parse(JSON.stringify(x));

/**
 * 装载 sources-core →（可选）source-registry → quality/search 核 → detail-source。
 * @param {Object} opts
 *   withRegistry        false 时不加载注册表（模拟「registry 缺席/未加载」）
 *   kazumiRules         Kazumi 规则（listRules 数据）
 *   breakStoreWriteBack true 时让源存储写回失败（验证投影层禁用兜底）
 */
function loadStack(opts) {
  opts = opts || {};
  const storage = opts.storage || makeLocalStorage();
  const kazumiCalls = [];
  const kazumi = {
    calls: kazumiCalls,
    listRules: () => (opts.kazumiRules || []).map((r) => ({
      name: r.name, type: r.type || 'xpath', baseUrl: r.baseUrl || '',
      searchMode: 'xpath', chapterMode: 'xpath', enabled: r.enabled !== false, valid: true,
    })),
    getEnabledSearchRules: () => (opts.kazumiRules || [])
      .filter((r) => r.enabled !== false)
      .map((r) => ({ name: r.name, type: r.type || 'xpath' })),
    setEnabled: (name, on) => { kazumiCalls.push([name, !!on]); },
    searchRule: async () => ({ items: [], errors: [] }),
    getChapters: async () => ({ plays: [] }),
  };

  const sf = {
    kazumi,
    detail: { toast: () => {}, classifyCandidateEmbed: () => false, isKazumiView: () => false },
    model: { getProgress: () => null, canonicalTrackKey: () => null },
    watchHistory: { update: () => {} },
    online: { playEpisode: () => {} },
    player: { getVideoEl: () => null },
  };

  const sandbox = {
    console, Promise, Date, Math, JSON, RegExp, String, Number, Object, Array, Error, Set, Map,
    isFinite, Symbol, Reflect, URL,
    localStorage: storage,
    document: {
      createElement: () => ({ style: {}, appendChild() {}, setAttribute() {}, addEventListener() {} }),
      body: { appendChild() {}, querySelector: () => null, querySelectorAll: () => [] },
      documentElement: { appendChild() {}, querySelector: () => null, querySelectorAll: () => [] },
      addEventListener: () => {}, removeEventListener: () => {},
    },
    requestAnimationFrame: (fn) => { try { fn(); } catch (e) {} },
    setTimeout: (fn) => { const t = setTimeout(fn, 0); if (t.unref) t.unref(); return t; },
    clearTimeout, setInterval: () => 0, clearInterval: () => {},
    encodeURIComponent, decodeURIComponent,
    StellaflixVideo: sf,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);

  vm.runInContext(read('sources-core.js'), sandbox, { filename: 'sources-core.js' });
  if (opts.breakStoreWriteBack) {
    // 写回失败 → 注册表只能保留投影覆盖（对齐 A6 的 P2 场景）
    sandbox.StellaflixVideo.sources.setEnabled = function () { return { ok: false }; };
  }
  if (opts.withRegistry !== false) {
    vm.runInContext(read('quality/source-registry.js'), sandbox, { filename: 'source-registry.js' });
  }
  vm.runInContext(read('quality/quality-core.js'), sandbox, { filename: 'quality-core.js' });
  vm.runInContext(read('search-filter-core.js'), sandbox, { filename: 'search-filter-core.js' });
  sf.detailSource = undefined;
  vm.runInContext(read('detail-source.js'), sandbox, { filename: 'detail-source.js' });
  return { sf, ds: sf.detailSource, sandbox, storage };
}

/** 三个 CMS 源（store 顺序故意与优先级无关）+ 可选 Kazumi 规则。 */
function seedSources(ctx) {
  const sf = ctx.sf;
  sf.sources.addSource({ id: 'a', name: '站A', api: 'https://a.example/api.php/provide/vod', addedAt: 300 });
  sf.sources.addSource({ id: 'b', name: '站B', api: 'https://b.example/api.php/provide/vod', addedAt: 100 });
  sf.sources.addSource({ id: 'c', name: '站C', api: 'https://c.example/api.php/provide/vod', addedAt: 200 });
  return sf;
}

/**
 * 经 searchAndPick 真实路径取「预建分组顺序」——即 collectSourceUnits 的产出顺序。
 * 面板 open() 收到的 groups 顺序就是单元顺序。
 */
function unitOrderViaSearch(ctx) {
  ctx.sf.online.playEpisode = () => {};
  ctx.sf.sources.search = () => Promise.resolve({ items: [], errors: [] });
  ctx.sf.kazumi.searchRule = () => Promise.resolve({ items: [], errors: [] });
  let groups = null;
  ctx.sf.sourcePicker = {
    open: (o) => { groups = o.groups; },
    setStatus: () => {}, setSourceWaiting: () => {}, appendSource: () => {},
  };
  ctx.ds.onPlayClick({ key: 'v1', title: '测试片' }, null);
  assert.ok(groups, '面板应已打开');
  return groups.map((g) => g.sourceKey);
}

const keysOfLegacy = (sf) => sf.sources.getEnabledSources().map((s) => 'cms:' + s.id)
  .concat((sf.kazumi.getEnabledSearchRules() || []).map((r) => 'kazumi:' + r.name));

// ---------------------------------------------------------------------------

test('A7 顺序注入：单元顺序按 registry 投影 priority 降序（同分保持原顺序）', () => {
  const ctx = loadStack({ kazumiRules: [{ name: '规则K' }] });
  seedSources(ctx);
  ctx.sf.sourceRegistry.setPriority('cms:b', 90);
  ctx.sf.sourceRegistry.setPriority('cms:a', 70);

  // b(90) a(70) 之后的 c/kazumi 同为默认 50 → 保持原顺序（cms:c 在 Kazumi 前）
  assert.deepStrictEqual(plain(unitOrderViaSearch(ctx)), ['cms:b', 'cms:a', 'cms:c', 'kazumi:规则K']);
});

test('A7 禁用过滤：registry.enabled===false（store 仍启用）时该源不参与搜索', () => {
  const ctx = loadStack({ kazumiRules: [{ name: '规则K' }], breakStoreWriteBack: true });
  seedSources(ctx);
  assert.strictEqual(ctx.sf.sourceRegistry.setEnabled('cms:a', false), true);
  assert.strictEqual(ctx.sf.sources.getSources().filter((s) => s.id === 'a')[0].enabled, true, 'store 未被改写');
  assert.strictEqual(ctx.sf.sourceRegistry.get('cms:a').enabled, false, '投影覆盖生效');

  const order = plain(unitOrderViaSearch(ctx));
  assert.ok(!order.includes('cms:a'), '被投影禁用的源不得出现在单元集：' + order.join(','));
  assert.deepStrictEqual(order.slice().sort(), ['cms:b', 'cms:c', 'kazumi:规则K'].sort());
});

test('A7 退化等价（顺序）：registry 缺席/未加载时与旧实现逐字节一致且不过滤', () => {
  const ctx = loadStack({ withRegistry: false, kazumiRules: [{ name: '规则K' }] });
  seedSources(ctx);
  const legacy = plain(keysOfLegacy(ctx.sf));
  assert.deepStrictEqual(legacy, ['cms:a', 'cms:b', 'cms:c', 'kazumi:规则K']);
  assert.deepStrictEqual(plain(unitOrderViaSearch(ctx)), legacy,
    'registry 缺席必须与旧顺序逐字节一致（CMS store 顺序 + Kazumi 规则顺序）');
});

test('A7 退化等价（顺序·注册表在场但无显式优先级）：单元顺序不变', () => {
  const noReg = loadStack({ withRegistry: false, kazumiRules: [{ name: '规则K' }] });
  seedSources(noReg);
  const withReg = loadStack({ kazumiRules: [{ name: '规则K' }] });
  seedSources(withReg);
  assert.deepStrictEqual(plain(unitOrderViaSearch(withReg)), plain(unitOrderViaSearch(noReg)),
    '全部源都是默认优先级时不得改变单元顺序');
});

test('A7 优先级权重：同画质分时来源优先级高者在前（仅显式覆盖生效）', () => {
  const ctx = loadStack({ kazumiRules: [{ name: '规则K' }] });
  seedSources(ctx);
  ctx.sf.sourceRegistry.setPriority('cms:b', 90);
  const { ds } = ctx;

  const plays = [
    { from: '1080P', sourceKey: 'cms:a' }, // 默认 50
    { from: '1080P', sourceKey: 'cms:b' }, // 显式 90
  ];
  assert.deepStrictEqual(plain(ds.sortPlaysByQuality(plays).map((x) => x.play.sourceKey)), ['cms:b', 'cms:a'],
    '同分（1080P=85）时显式高优先级应排前');

  // 画质维度优先于优先级：4K 低优先级仍排在 1080P 高优先级之前（对齐 spec §3.6 维度序）
  const mixed = ds.sortPlaysByQuality([
    { from: '1080P', sourceKey: 'cms:b' },
    { from: '4K', sourceKey: 'cms:a' },
  ]);
  assert.deepStrictEqual(plain(mixed.map((x) => x.play.from)), ['4K', '1080P'], '画质分是主维度，不得被优先级逆转');

  // 无显式覆盖（默认 50）→ 视为无覆盖，保持原顺序
  const neutral = ds.sortPlaysByQuality([
    { from: '1080P', sourceKey: 'cms:a' },
    { from: '1080P', sourceKey: 'cms:c' },
  ]);
  assert.deepStrictEqual(plain(neutral.map((x) => x.play.sourceKey)), ['cms:a', 'cms:c']);

  // opts.priority 显式给出时同样生效（调用方已知来源优先级，免注册表查表）
  const viaOpts = ds.sortPlaysByQuality([
    { from: '1080P' }, { from: '1080P' },
  ], { priority: 10 });
  assert.deepStrictEqual(plain(viaOpts.map((x) => x.fromIndex)), [0, 1], '单表常量优先级不改变内部次序');
});

test('A7 退化等价（排序·无字段/无 opts）：输出与旧实现完全一致', () => {
  const ctx = loadStack({ withRegistry: false });
  const { ds, sf } = ctx;
  const plays = [{ from: '1080P' }, { from: '4K' }, { from: '蓝光' }, { from: '第1080集' }];
  const scoreOf = (from) => sf.SearchFilterCore.qualityScoreFromText(from);
  // 旧实现：仅按 score 降序，同分稳定（此处无同分）
  const legacy = plays.map((p, i) => ({ play: p, fromIndex: i, score: scoreOf(p.from) }))
    .sort((x, y) => y.score - x.score);
  assert.deepStrictEqual(plain(ds.sortPlaysByQuality(plays)), plain(legacy),
    '无新字段时必须与既有排序逐字段一致');
});

test('A7 退化等价（排序·registry 在场但无显式覆盖）：与无注册表输出一致', () => {
  const noReg = loadStack({ withRegistry: false });
  const withReg = loadStack({});
  const mk = () => [
    { from: '1080P', sourceKey: 'cms:a' },
    { from: '1080P', sourceKey: 'cms:b' },
    { from: '4K', sourceKey: 'cms:c' },
  ];
  assert.deepStrictEqual(plain(withReg.ds.sortPlaysByQuality(mk())), plain(noReg.ds.sortPlaysByQuality(mk())),
    '无显式优先级覆盖时，注册表在场也不得改变排序');
});

test('A7 drpy 索引匹配：drpy 单元按 drpy:<module> 投影参与排序与禁用', () => {
  const ctx = loadStack({ kazumiRules: [] });
  seedSources(ctx);
  ctx.sf.sources.addSource({
    id: 'd1', name: 'T4 模块', api: 'http://127.0.0.1:50000/api',
    type: 'drpy', drpyModule: 'mod_a', addedAt: 999,
  });
  ctx.sf.sourceRegistry.setPriority('drpy:mod_a', 95);
  assert.strictEqual(plain(unitOrderViaSearch(ctx))[0], 'cms:d1',
    'drpy 单元应经 drpy:<module> 键命中高优先级投影');

  const ctx2 = loadStack({ kazumiRules: [], breakStoreWriteBack: true });
  seedSources(ctx2);
  ctx2.sf.sources.addSource({
    id: 'd1', name: 'T4 模块', api: 'http://127.0.0.1:50000/api',
    type: 'drpy', drpyModule: 'mod_a', addedAt: 999,
  });
  assert.strictEqual(ctx2.sf.sourceRegistry.setEnabled('drpy:mod_a', false), true);
  const order2 = plain(unitOrderViaSearch(ctx2));
  assert.ok(!order2.includes('cms:d1'), 'drpy 投影禁用须跳过该单元：' + order2.join(','));
});

test('D1 drpy 键口径：无 drpyModule 时按 drpy:<id> 命中（与 source-registry 一致）', () => {
  const ctx = loadStack({ kazumiRules: [] });
  seedSources(ctx);
  ctx.sf.sources.addSource({
    id: 'mod-b', name: 'T4 无模块名', api: 'http://127.0.0.1:50001/api',
    type: 'drpy', addedAt: 888,
  });
  // 注册表对无 module 的 drpy 源建索引为 drpy:<id>
  assert.strictEqual(ctx.sf.sourceRegistry.get('drpy:mod-b').kind, 'drpy');
  ctx.sf.sourceRegistry.setPriority('drpy:mod-b', 96);
  assert.strictEqual(plain(unitOrderViaSearch(ctx))[0], 'cms:mod-b',
    '单元顺序应经 drpy:<id> 别名命中高优先级投影');

  // 排序侧同口径：play.sourceRef 带无 module 的 drpy ref 也应命中
  const got = ctx.ds.sortPlaysByQuality([
    { from: '1080P', sourceKey: 'cms:mod-b', sourceRef: { type: 'drpy', id: 'mod-b' } },
    { from: '1080P', sourceKey: 'cms:a' },
  ]);
  assert.deepStrictEqual(plain(got.map((x) => x.play.sourceKey)), ['cms:mod-b', 'cms:a'],
    '无 module 的 drpy 线路应按 drpy:<id> 取到优先级');
});

test('D1 排序快照：整次 sortPlaysByQuality 只取一次 list()，输出同输入同顺序', () => {
  const ctx = loadStack({ kazumiRules: [] });
  seedSources(ctx);
  ctx.sf.sources.addSource({ id: 'd', name: '站D', api: 'https://d.example/api.php/provide/vod', addedAt: 400 });
  ctx.sf.sourceRegistry.setPriority('cms:b', 90);
  ctx.sf.sourceRegistry.setPriority('cms:d', 80);
  const { ds, sf } = ctx;

  // 快照是否复用看「底层源采集」次数：list() 冻结不可覆写，改测 collectRaw 的源头
  // SFV.sources.getSources()——旧实现每条 play 都会触发一次全量采集。
  let collectCalls = 0;
  const origGetSources = sf.sources.getSources;
  sf.sources.getSources = function () { collectCalls += 1; return origGetSources.apply(sf.sources, arguments); };

  try {
    const plays = [
      { from: '1080P', sourceKey: 'cms:a' }, // 85 / 默认
      { from: '4K', sourceKey: 'cms:c' },    // 100
      { from: '1080P', sourceKey: 'cms:b' }, // 85 / 90
      { from: '蓝光', sourceKey: 'cms:d' },  // 95 / 80
      { from: '1080P', sourceKey: 'cms:e' }, // 85 / 未登记，按默认
    ];
    collectCalls = 0;
    const first = ds.sortPlaysByQuality(plays);
    assert.strictEqual(collectCalls, 1, '整次排序应只采集一次（不得每 play 全量 collectRaw）');
    const second = ds.sortPlaysByQuality(plays);
    assert.deepStrictEqual(plain(first), plain(second), '同输入必须同顺序、同字段');

    // 期望：4K(100) > 蓝光(95) > 1080P 组按优先级 b(90) 先，其余稳定保序
    assert.deepStrictEqual(
      plain(first.map((x) => x.play.sourceKey)),
      ['cms:c', 'cms:d', 'cms:b', 'cms:a', 'cms:e'],
      '快照复用后排序结果应与逐条查表一致',
    );
  } finally {
    sf.sources.getSources = origGetSources;
  }
});

test('D1 优先级分支：play.sourcePriority 优先于 opts.priority；等于默认值视为无覆盖', () => {
  const ctx = loadStack({});
  const { ds } = ctx;

  // play 字段优先：b 自带 100、opts.priority=99；若 opts 被套用到 b 则两者同为 99 → a 先
  const got = ds.sortPlaysByQuality([
    { from: '1080P', sourceKey: 'cms:a' },
    { from: '1080P', sourceKey: 'cms:b', sourcePriority: 100 },
  ], { priority: 99 });
  assert.deepStrictEqual(plain(got.map((x) => x.play.sourceKey)), ['cms:b', 'cms:a'],
    'play.sourcePriority 应覆盖 opts.priority');

  // sourcePriority === 默认 50 → 视为无显式覆盖，保持原顺序
  const neutral = ds.sortPlaysByQuality([
    { from: '1080P', sourceKey: 'cms:a', sourcePriority: 50 },
    { from: '1080P', sourceKey: 'cms:b' },
  ]);
  assert.deepStrictEqual(plain(neutral.map((x) => x.play.sourceKey)), ['cms:a', 'cms:b']);

  // 逐条 sourcePriority 不等时按 play 字段排序（opts 不得拉平）
  const mixed = ds.sortPlaysByQuality([
    { from: '1080P', sourceKey: 'cms:a', sourcePriority: 20 },
    { from: '1080P', sourceKey: 'cms:b', sourcePriority: 80 },
  ], { priority: 50 });
  assert.deepStrictEqual(plain(mixed.map((x) => x.play.sourceKey)), ['cms:b', 'cms:a']);
});
