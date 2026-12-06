'use strict';
/**
 * tests/search-filter-quality-unify.test.js — A5 词表并轨回归（search-filter-core × qualityCore）
 * ----------------------------------------------------------------------------
 * 覆盖 Batch A5 完成标准：
 *   1. 文本档位/标签推断统一走 SFV.qualityCore（resolutionClassFromText / hdrHintsFromText），
 *      qualityCore 缺席时本地正则兜底，两种装载方式结果同矩阵。
 *   2. 「第N集」类集数误判两侧同修：tag=null、score=50；常规标题不得被守卫误伤。
 *   3. 2K / 1440P 新档接入 tag 与 score，且保持 4K > 1440P > 2K > 1080P > 720P 单调。
 *   4. 既有 QUALITY_SCORE_TIERS / QUALITY_TAG_TIERS 语义兼容（旧分值逐条不变）。
 *   5. detail-source 委托链（scoreFromLabel / 候选 quality 字段）与 Core 同输入同结果。
 *
 * 手法：node:test + node:vm + 假 DOM（tests/helpers/huilian-harness），不触网、不起真子进程。
 * 运行：node --test tests/search-filter-quality-unify.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, 'public', 'video', p), 'utf8');
const { makeEl } = require('./helpers/huilian-harness');

// 在线装载顺序（对齐 index.html）：quality-core → search-filter-core
function loadUnified() {
  const sandbox = {
    console, Object, Array, Number, String, Boolean, JSON, Date, RegExp, Error, Map, Set,
    Math, isFinite, Promise, Symbol, Reflect,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(read('quality/quality-core.js'), sandbox, { filename: 'quality-core.js' });
  vm.runInContext(read('search-filter-core.js'), sandbox, { filename: 'search-filter-core.js' });
  return { sf: sandbox.StellaflixVideo, QC: sandbox.StellaflixVideo.qualityCore, Core: sandbox.StellaflixVideo.SearchFilterCore };
}

// 独立装载（无 qualityCore）：验证本地兜底路径
function loadCoreOnly() {
  const Core = require(path.join(ROOT, 'public', 'video', 'search-filter-core.js'));
  return { Core };
}

// --------------------------------------------------------------------------- 装载与入口

test('A5 并轨：qualityCore 与 SearchFilterCore 入口齐备', () => {
  const { QC, Core } = loadUnified();
  assert.ok(QC && typeof QC.resolutionClassFromText === 'function', 'qualityCore 应已挂载');
  assert.equal(typeof Core.qualityTagFromText, 'function');
  assert.equal(typeof Core.qualityScoreFromText, 'function');
});

test('A5 并轨：标签推断确实委托 qualityCore（替换即改行为）', () => {
  const { sf, Core } = loadUnified();
  const orig = sf.qualityCore;
  let called = 0;
  sf.qualityCore = {
    resolutionClassFromText: function () { called++; return '4K'; },
    hdrHintsFromText: function () { return { hdr: false, dv: false }; },
  };
  try {
    assert.equal(Core.qualityTagFromText('任意文本'), '4K', '应取 qualityCore 的档位');
    assert.ok(called > 0, 'resolutionClassFromText 必须被调用');
  } finally {
    sf.qualityCore = orig;
  }
  assert.equal(Core.qualityTagFromText('任意文本'), null, '还原后无事实不标');
});

// --------------------------------------------------------------------------- 一致性矩阵

test('A5 矩阵：qualityCore 档位 ↔ 标签/分值同输入同结果', () => {
  const { QC, Core } = loadUnified();
  // [文本, qualityCore 档位, 期望标签, 期望分值]
  const cases = [
    ['4K', '4K', '4K', 100],
    ['UHD', '4K', '4K', 100],
    ['2160p', '4K', '4K', 100],
    ['1440p', '1440P', '1440P', 92],
    ['1440', '1440P', '1440P', 92],
    ['2560', '1440P', '1440P', 92],
    ['2560×1440', '1440P', '1440P', 92],
    ['2K 2560', '1440P', '1440P', 92],
    ['2K', '2K', '2K', 88],
    ['QHD', '2K', '2K', 88],
    ['1080p', '1080P', '1080P', 85],
    ['FHD', '1080P', '1080P', 85],
    ['高清', '1080P', '1080P', 85],
    ['720P', '720P', '720P', 70],
    ['HD中字', '720P', '720P', 70],
  ];
  cases.forEach(([text, cls, tag, score]) => {
    assert.strictEqual(QC.resolutionClassFromText(text), cls, `「${text}」qualityCore 档位`);
    assert.equal(Core.qualityTagFromText(text), tag, `「${text}」标签`);
    assert.equal(Core.qualityScoreFromText(text), score, `「${text}」分值`);
  });
});

test('A5 兼容：「Full HD」按 1080P 出标签（覆盖 qualityCore 裸 hd 命中 720P）', () => {
  const { QC, Core } = loadUnified();
  assert.equal(QC.resolutionClassFromText('Full HD'), '720P', '上游质量核心现状：裸 hd 命中 720P');
  assert.equal(Core.qualityTagFromText('Full HD'), '1080P', '本表按显式写法覆盖为 1080P');
  assert.equal(Core.qualityScoreFromText('Full HD'), 85);
});

test('A5 矩阵：非分辨率事实与源类型词走本表兜底', () => {
  const { Core } = loadUnified();
  const cases = [
    ['蓝光', '蓝光', 95],
    ['BDRemux', '蓝光', 95],
    ['$$$x$$$蓝光-1', '蓝光', 95],
    ['杜比视界', 'HDR', 90],
    ['HDR', 'HDR', 70],            // 旧表白纸黑字：hd 子串先命中 720P 档
    ['肖申克 TC版', '枪版', 30],
    ['某某 枪版', '枪版', 30],
    ['高清 蓝光', '蓝光', 85],     // 多事实取最高档
    ['4K 枪版', '4K', 100],
    ['测试片 1080P 4K HDR', '4K', 100],
    ['bfzym3u8', null, 50],
    ['NBY', null, 50],
    ['wsym3u8', null, 50],
    ['hidden hdri', null, 70],     // 标签要求词边界；分值沿用旧表 hd 子串命中
    ['电影解说', null, 50],
    ['已完结', null, 50],
  ];
  cases.forEach(([text, tag, score]) => {
    assert.equal(Core.qualityTagFromText(text), tag, `「${text}」标签`);
    assert.equal(Core.qualityScoreFromText(text), score, `「${text}」分值`);
  });
});

test('A5 并轨：qualityCore 缺席时本地兜底同矩阵（面板/单测装载路径）', () => {
  const { Core } = loadCoreOnly();
  const cases = [
    ['4K', '4K', 100], ['1440p', '1440P', 92], ['2560×1440', '1440P', 92],
    ['2K', '2K', 88], ['QHD', '2K', 88], ['1080p', '1080P', 85],
    ['FHD', '1080P', 85], ['Full HD', '1080P', 85], ['高清', '1080P', 85],
    ['720P', '720P', 70], ['HD中字', '720P', 70],
    ['蓝光', '蓝光', 95], ['杜比视界', 'HDR', 90], ['肖申克 TC版', '枪版', 30],
    ['bfzym3u8', null, 50], ['hidden hdri', null, 70],
  ];
  cases.forEach(([text, tag, score]) => {
    assert.equal(Core.qualityTagFromText(text), tag, `「${text}」兜底标签`);
    assert.equal(Core.qualityScoreFromText(text), score, `「${text}」兜底分值`);
  });
});

// --------------------------------------------------------------------------- 集数守卫

test('A5 集数守卫：第N集/话/期/部/章两侧同修（tag=null、score=50）', () => {
  const { QC, Core } = loadUnified();
  // qualityCore 自带守卫可覆盖的紧凑写法
  ['第1080集', '1080集', '第2160集', '第1440集', '第1080期', '1080话', '第720集', '第4K集', '第2K集']
    .forEach((t) => {
      assert.strictEqual(QC.resolutionClassFromText(t), null, `「${t}」qualityCore 不得判档`);
    });
  // 含空格写法超出 qualityCore 守卫范围，由本表 maskEpisodeContext 兜住
  const eps = ['第1080集', '1080集', '第2160集', '第1440集', '第1080期', '1080话',
    '第720集', '第4K集', '第2K集', '第 1080 集', '第1080章'];
  eps.forEach((t) => {
    assert.equal(Core.qualityTagFromText(t), null, `「${t}」不得出标签`);
    assert.equal(Core.qualityScoreFromText(t), 50, `「${t}」分值须中性`);
  });
});

test('A5 集数守卫：常规标题不得被误伤', () => {
  const { Core } = loadUnified();
  const ok = [
    ['1080p 高清', '1080P', 85],
    ['4K版', '4K', 100],
    ['1080P全集', '1080P', 85],
    ['HD中字', '720P', 70],
    ['全高清修复', '1080P', 85],
  ];
  ok.forEach(([text, tag, score]) => {
    assert.equal(Core.qualityTagFromText(text), tag, `「${text}」应仍判 ${tag}`);
    assert.equal(Core.qualityScoreFromText(text), score, `「${text}」分值`);
  });
});

test('A5 集数守卫：兜底路径同样生效（无 qualityCore 装载）', () => {
  const { Core } = loadCoreOnly();
  ['第1080集', '1080集', '第4K集', '第 720 集'].forEach((t) => {
    assert.equal(Core.qualityTagFromText(t), null, `「${t}」不得出标签`);
    assert.equal(Core.qualityScoreFromText(t), 50, `「${t}」分值须中性`);
  });
});

// --------------------------------------------------------------------------- 2K / 1440P 新档

test('A5 新档：2K / 1440P 词形与几何均识别', () => {
  const { QC, Core } = loadUnified();
  const tags = [
    ['1440p', '1440P'], ['1440P', '1440P'], ['1440', '1440P'], ['2560', '1440P'],
    ['2560×1440', '1440P'], ['2560x1440', '1440P'],
    ['2K', '2K'], ['2k', '2K'], ['QHD', '2K'], ['qhd', '2K'], ['2048×1080', '2K'],
  ];
  tags.forEach(([text, want]) => {
    assert.equal(Core.qualityTagFromText(text), want, `「${text}」应标 ${want}`);
  });
  assert.equal(Core.qualityScoreFromText('1440p'), 92);
  assert.equal(Core.qualityScoreFromText('2K'), 88);
  assert.equal(QC.resolutionClassFromText('2048×1080'), '2K', 'DCI 2K 几何不得被 1080 拉低');
});

test('A5 新档：单调 4K > 1440P > 2K > 1080P > 720P', () => {
  const { Core } = loadUnified();
  const order = ['4K', '1440p', '2K', '1080p', '720p'];
  for (let i = 1; i < order.length; i++) {
    const hi = Core.qualityScoreFromText(order[i - 1]);
    const lo = Core.qualityScoreFromText(order[i]);
    assert.ok(hi > lo, `${order[i - 1]}(${hi}) 应高于 ${order[i]}(${lo})`);
  }
  // 混合文本按最高档出标签
  assert.equal(Core.qualityTagFromText('2K 1440p'), '1440P');
  assert.equal(Core.qualityTagFromText('1440p 1080p'), '1440P');
  assert.equal(Core.qualityTagFromText('2K 1080p'), '2K');
});

// --------------------------------------------------------------------------- detail-source 委托链

function deferred() {
  let res;
  const p = new Promise((r) => { res = r; });
  return { p, res };
}
const flush = async (n) => { for (let i = 0; i < (n || 40); i++) await Promise.resolve(); };

function loadDetail(searchImpl) {
  const body = makeEl('body');
  const doc = {
    createElement: (tag) => makeEl(tag),
    body, documentElement: body,
    addEventListener: () => {}, removeEventListener: () => {},
  };
  const calls = [];
  const sf = {
    detail: { toast: () => {}, classifyCandidateEmbed: () => false, isKazumiView: () => false },
    model: { getProgress: () => null, canonicalTrackKey: () => null },
    watchHistory: { update: () => {} },
    kazumi: { getEnabledSearchRules: () => [], searchRule: async () => ({ items: [] }) },
    online: { playEpisode: () => {} },
    player: { getVideoEl: () => null },
    sources: searchImpl || {
      getEnabledSources: () => [],
      search: () => Promise.resolve({ items: [], errors: [] }),
    },
  };
  const sandbox = {
    console, Promise, Date, Math, JSON, RegExp, String, Number, Object, Array, Error, Set, Map,
    document: doc,
    requestAnimationFrame: (fn) => { try { fn(); } catch (e) {} },
    setTimeout: (fn) => { const t = setTimeout(fn, 0); if (t.unref) t.unref(); return t; },
    clearTimeout, setInterval: () => 0, clearInterval: () => {},
    encodeURIComponent, decodeURIComponent,
    StellaflixVideo: sf,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(read('quality/quality-core.js'), sandbox, { filename: 'quality-core.js' });
  vm.runInContext(read('search-filter-core.js'), sandbox, { filename: 'search-filter-core.js' });
  sf.detailSource = undefined;
  vm.runInContext(read('detail-source.js'), sandbox, { filename: 'detail-source.js' });
  return { ds: sf.detailSource, sf, doc };
}

test('A5 委托链：detail-source 线路分值与 Core 逐条一致', () => {
  const { ds } = loadDetail();
  const { Core } = loadUnified();
  const labels = ['第1080集', '1080P', '1440p', '2K', '4K', '蓝光', '杜比视界', '肖申克 TC版', '中字'];
  const sorted = ds.sortPlaysByQuality(labels.map((from) => ({ from })));
  assert.deepStrictEqual(sorted.map((x) => x.play.from), ['4K', '蓝光', '1440p', '杜比视界', '2K', '1080P', '中字', '第1080集', '肖申克 TC版']);
  sorted.forEach((x) => {
    assert.equal(x.score, Core.qualityScoreFromText(x.play.from), `「${x.play.from}」分值须与 Core 一致`);
  });
});

test('A5 委托链：sortPlaysByQuality 排序与分值（含集数守卫）', () => {
  const { ds } = loadDetail();
  const sorted = ds.sortPlaysByQuality([
    { from: '第1080集' },
    { from: '1080P' },
    { from: '2K' },
    { from: '4K' },
    { from: '1440p' },
  ]);
  assert.deepStrictEqual(sorted.map((x) => x.play.from), ['4K', '1440p', '2K', '1080P', '第1080集']);
  assert.deepStrictEqual(sorted.map((x) => x.score), [100, 92, 88, 85, 50]);
});

test('A5 委托链：候选 quality 字段三处入口一致（quality/score/tag）', async () => {
  const calls = [];
  const search = () => { const e = deferred(); calls.push(e); return e.p; };
  const { ds } = loadDetail({
    getEnabledSources: () => [{ id: 's1', name: '源A' }],
    search,
  });
  ds.onPlayClick({ key: 'v1', title: '测试片' }, makeEl('div'));
  calls[0].res({
    items: [
      { title: '测试片 第1080集', year: '2020', variants: [{ sourceId: 's1', vodId: 'a', sourceName: '源A', remarks: '', playFrom: '线路甲' }] },
      { title: '测试片 1440p', year: '2020', variants: [{ sourceId: 's1', vodId: 'b', sourceName: '源A', remarks: '', playFrom: '线路乙' }] },
      { title: '测试片 2K', year: '2020', variants: [{ sourceId: 's1', vodId: 'c', sourceName: '源A', remarks: '', playFrom: '线路丙' }] },
    ],
    errors: [],
  });
  await flush();
  const pool = ds.getRunStateCandidates();
  const byTitle = (t) => pool.filter((c) => c.title === t)[0];
  assert.equal(byTitle('测试片 第1080集').quality, null, '集数标题不得出标签');
  assert.equal(byTitle('测试片 1440p').quality, '1440P');
  assert.equal(byTitle('测试片 2K').quality, '2K');
  // 同一批文本在 Core 与 detail-source 两个入口结果一致
  const { Core } = loadUnified();
  [['测试片 第1080集', null], ['测试片 1440p', '1440P'], ['测试片 2K', '2K']].forEach(([t, want]) => {
    assert.equal(Core.qualityTagFromText(t), want, `Core 与候选字段须一致：${t}`);
  });
});
