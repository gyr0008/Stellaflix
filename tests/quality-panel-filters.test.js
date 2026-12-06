'use strict';
/**
 * tests/quality-panel-filters.test.js — 片源面板质量徽章与筛选（方向 A · Batch A4）
 * ----------------------------------------------------------------------------
 * 覆盖计划 Batch A4 完成标准（仅展示语义，不改自动选源）：
 *   1. 徽章字段 → 展示谓词：probe / manifest / text 三种 mode，主标签 + 副标
 *      （实测/清单 · 码率 · HDR/DV · 封装），无事实不渲染、绝不出现「未知」；
 *      文本推断档（qualityCore.resolutionClassFromText 兜底）与实测档视觉可区分。
 *   2. minResolutionClass 边界：rank 比较（含 2K < 1440P 的非直觉全序）、
 *      未知/无证据默认【放行】、显式档位压过文本、非法阈值视为不限。
 *   3. 排序融合仅作辅助权重：无新字段 / 纯文本标签时保持原序（既有夹具语义），
 *      有 probe/manifest 证据才按 score desc、confidence desc 重排且同分稳定。
 *   4. 过滤状态序列化：toJSON/fromJSON/copyWith 往返保留 A4 扩展字段。
 *   5. 来源站类别：CMS / Kazumi / drpy（drpy 须经源记录 ref 识别）+ 白/黑名单谓词。
 *   6. 降级路径：ffprobe 二进制缺失（FFPROBE_NOT_FOUND）时探测失败不回填，
 *      面板只显示文本标签，不报错、不阻塞渲染。
 *
 * 手法：node:test + node:vm + 假 DOM（tests/helpers/huilian-harness），不触网、不起真子进程。
 * 运行：node --test tests/quality-panel-filters.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, 'public', 'video', p), 'utf8');
const { makeEl, fire } = require('./helpers/huilian-harness');

// ---------------------------------------------------------------------------
// 通用装载
// ---------------------------------------------------------------------------

/** 纯模块装载：quality-core（A1）→ panel-filters（A4）。 */
function loadPure() {
  const sandbox = {
    console, Object, Array, Number, String, Boolean, JSON, Date, RegExp, Error, Map, Set,
    Math, isFinite, Promise, Symbol, Reflect,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(read('quality/quality-core.js'), sandbox, { filename: 'quality-core.js' });
  vm.runInContext(read('quality/panel-filters.js'), sandbox, { filename: 'panel-filters.js' });
  return sandbox.StellaflixVideo.panelFilters;
}

function deferred() {
  let res;
  const p = new Promise((r) => { res = r; });
  return { p, res };
}
const flush = async (n) => { for (let i = 0; i < (n || 60); i++) await Promise.resolve(); };
// vm 沙盒返回值为主机 JSON 化后再断言，避免跨 realm 原型差异（deepStrictEqual 会失败）
const plain = (x) => JSON.parse(JSON.stringify(x));
// 需要宏任务推进的链路（探测客户端队列/退避）用此版本
const flushTimers = async (rounds) => {
  for (let i = 0; i < (rounds || 6); i++) {
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
  }
};

const CMS = (extra) => Object.assign({
  id: 'cms:s1:1', label: '源A', sub: '影片 (2020)', title: '影片',
  quality: null, kind: 'cms', group: '源A', isEmbed: false, sourceKey: 'cms:s1',
  _ref: { sourceId: 's1', vodId: '1', sourceName: '源A' },
}, extra || {});

const PROBE = (extra) => CMS(Object.assign({
  resolutionClass: '1440P',
  sourceQuality: { class: '1440P', score: 83, hdr: true, dolbyVision: false, confidence: 'probe', probedAt: 1 },
  bitrateKbps: 7000, hdr: true, dolbyVision: false, containerFormat: 'matroska',
}, extra || {}));

/**
 * 面板装配：可选装载 candidate-enrich/probe-client（降级链路用）。
 * opts.probeBridgeMissing=true 时注入「ffprobe 缺失」的 preload 桥返回 FFPROBE_NOT_FOUND。
 */
function loadPanel(opts) {
  opts = opts || {};
  const body = makeEl('body');
  const doc = {
    createElement: (tag) => makeEl(tag),
    body, documentElement: body,
    addEventListener: () => {}, removeEventListener: () => {},
  };
  const sf = {
    detail: { toast: () => {}, classifyCandidateEmbed: () => false, isKazumiView: () => false },
    model: { getProgress: () => null, canonicalTrackKey: () => null },
    watchHistory: { update: () => {} },
    kazumi: opts.kazumiStub || { getEnabledSearchRules: () => [], searchRule: async () => ({ items: [] }) },
    online: { playEpisode: () => {} },
    player: { getVideoEl: () => null },
    sources: opts.sourcesStub || { getEnabledSources: () => [], search: () => Promise.resolve({ items: [], errors: [] }) },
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
  if (opts.probeBridge) {
    // 探测桥注入：用于验证 enrich→回填→面板刷新链路（成功/FFPROBE_NOT_FOUND 两条路径）
    sandbox.stellaflixVideo = { quality: { probe: opts.probeBridge } };
  } else if (opts.probeBridgeMissing) {
    sandbox.stellaflixVideo = {
      quality: { probe: () => Promise.resolve({ ok: false, error: { code: 'FFPROBE_NOT_FOUND', message: 'ffprobe binary missing' } }) },
    };
  }
  vm.createContext(sandbox);
  vm.runInContext(read('search-filter-core.js'), sandbox, { filename: 'search-filter-core.js' });
  vm.runInContext(read('quality/quality-core.js'), sandbox, { filename: 'quality-core.js' });
  vm.runInContext(read('quality/panel-filters.js'), sandbox, { filename: 'panel-filters.js' });
  if (opts.withEnrich) {
    vm.runInContext(read('quality/probe-client.js'), sandbox, { filename: 'probe-client.js' });
    vm.runInContext(read('quality/candidate-enrich.js'), sandbox, { filename: 'candidate-enrich.js' });
  }
  vm.runInContext(read('source-picker.js'), sandbox, { filename: 'source-picker.js' });
  if (opts.withDetailSource) {
    sf.detailSource = undefined; // 幂等守卫清除（同 search-filter-quality.test.js 手法）
    vm.runInContext(read('detail-source.js'), sandbox, { filename: 'detail-source.js' });
  }
  return { sf, doc, body, sandbox };
}

// ---------------------------------------------------------------------------
// 1) 徽章字段 → 展示谓词
// ---------------------------------------------------------------------------

test('A4 徽章：probe 证据 → 主标签=实测档位，副标含 实测/码率/HDR/封装', () => {
  const PF = loadPure();
  const bm = PF.badgeModel(PROBE());
  assert.strictEqual(bm.show, true);
  assert.strictEqual(bm.main, '1440P');
  assert.strictEqual(bm.mode, 'probe');
  assert.match(bm.sub, /实测/);
  assert.match(bm.sub, /7\.0Mbps/);
  assert.match(bm.sub, /HDR/);
  assert.match(bm.sub, /matroska/);
  assert.strictEqual(bm.siteKind, 'cms');
});

test('A4 徽章：manifest 声明 → mode=manifest，副标以「清单」开头；DV 优先于 HDR 文案', () => {
  const PF = loadPure();
  const bm = PF.badgeModel(PROBE({
    resolutionClass: '2K',
    sourceQuality: { class: '2K', score: 70, hdr: true, dolbyVision: true, confidence: 'manifest' },
    bitrateKbps: 20000, hdr: true, dolbyVision: true, containerFormat: 'mp4',
  }));
  assert.strictEqual(bm.main, '2K', 'DCI 2K 归 2K 档');
  assert.strictEqual(bm.mode, 'manifest');
  assert.match(bm.sub, /^清单 · /);
  assert.match(bm.sub, /杜比视界/);
  assert.doesNotMatch(bm.sub, /HDR/, 'DV 已隐含 HDR，不再重复打印');
  assert.match(bm.sub, /mp4/);
});

test('A4 徽章：文本档兜底且与实测视觉可区分（mode=text、无副标）', () => {
  const PF = loadPure();
  const textOnly = PF.badgeModel(CMS({ quality: '4K' }));
  assert.strictEqual(textOnly.main, '4K');
  assert.strictEqual(textOnly.mode, 'text');
  assert.strictEqual(textOnly.sub, '');
  const textCls = PF.badgeModel(CMS({ quality: '蓝光' }));
  assert.strictEqual(textCls.main, '蓝光', '非分辨率旧标签原样展示');
  assert.strictEqual(textCls.mode, 'text');
  // 「高清」经文本推断落到 1080P，仍属文本层
  const hd = PF.badgeModel(CMS({ quality: '1080P' }));
  assert.strictEqual(hd.main, '1080P');
  assert.strictEqual(hd.mode, 'text');
});

test('A4 徽章：无事实不渲染；未知/非法档位回落文本；绝不出现「未知」', () => {
  const PF = loadPure();
  assert.strictEqual(PF.badgeModel(CMS()).show, false);
  assert.strictEqual(PF.badgeModel(null).show, false);
  const weird = PF.badgeModel(CMS({ resolutionClass: '8K', quality: '720P' }));
  assert.strictEqual(weird.main, '720P', '非法档位不得直接上徽章，回落文本标签');
  assert.strictEqual(weird.mode, 'text');
  const none = PF.badgeModel(CMS({ id: 'x', resolutionClass: '8K', quality: null, title: '', label: '', sub: '' }));
  assert.strictEqual(none.show, false);
});

test('A4 徽章：仅有 HDR/DV 事实（无档位）时也给出事实标签', () => {
  const PF = loadPure();
  assert.strictEqual(PF.badgeModel(CMS({ hdr: true })).main, 'HDR');
  const dv = PF.badgeModel(CMS({ dolbyVision: true, hdr: true }));
  assert.strictEqual(dv.main, '杜比视界');
});

// ---------------------------------------------------------------------------
// 2) minResolutionClass 边界 + 未知放行
// ---------------------------------------------------------------------------

test('A4 过滤：minResolutionClass 按 rank 比较（含 2K < 1440P 非直觉全序）', () => {
  const PF = loadPure();
  const at = (cls) => PF.passesMinResolution(PROBE({ resolutionClass: cls }), '1080P');
  assert.strictEqual(at('4K'), true);
  assert.strictEqual(at('1440P'), true);
  assert.strictEqual(at('2K'), true);
  assert.strictEqual(at('1080P'), true);
  assert.strictEqual(at('720P'), false);
  assert.strictEqual(at('SD'), false);
  // 2K(rank3) < 1440P(rank4)：最低 2K 时 1440P 放行，最低 1440P 时 2K 被排除
  assert.strictEqual(PF.passesMinResolution(PROBE({ resolutionClass: '2K' }), '2K'), true);
  assert.strictEqual(PF.passesMinResolution(PROBE({ resolutionClass: '1440P' }), '2K'), true);
  assert.strictEqual(PF.passesMinResolution(PROBE({ resolutionClass: '2K' }), '1440P'), false);
});

test('A4 过滤：未知/无证据默认放行（避免误伤）；空值或非法阈值视为不限', () => {
  const PF = loadPure();
  const unknown = CMS({ title: '无任何画质线索' });
  assert.strictEqual(PF.passesMinResolution(unknown, '1080P'), true, '未知必须放行');
  assert.strictEqual(PF.passesMinResolution(null, '1080P'), true);
  assert.strictEqual(PF.passesMinResolution(PROBE({ resolutionClass: '720P' }), null), true);
  assert.strictEqual(PF.passesMinResolution(PROBE({ resolutionClass: '720P' }), ''), true);
  assert.strictEqual(PF.passesMinResolution(PROBE({ resolutionClass: '720P' }), '8K'), true, '非法阈值=不限');
  assert.strictEqual(PF.passesMinResolution(PROBE({ resolutionClass: '720P' }), '4K'), false);
});

test('A4 过滤：显式实测档位压过文本（不让标题里的 4K 拉高 1080P 实测）', () => {
  const PF = loadPure();
  const c = PROBE({ resolutionClass: '1080P', sourceQuality: { confidence: 'probe', score: 55 }, title: '某片 4K 预告' });
  assert.strictEqual(PF.effectiveResolutionClass(c), '1080P');
  assert.strictEqual(PF.passesMinResolution(c, '1440P'), false, '实测 1080P 不得被文本 4K 放行');
});

test('A4 过滤：无实测字段时文本档兜底参与比较', () => {
  const PF = loadPure();
  assert.strictEqual(PF.passesMinResolution(CMS({ quality: '1080P' }), '720P'), true);
  assert.strictEqual(PF.passesMinResolution(CMS({ quality: '1080P' }), '1440P'), false);
});

test('A4 过滤：filterCandidates 组合清晰度 + 来源白/黑名单（返回新数组，不改写入参）', () => {
  const PF = loadPure();
  const list = [
    CMS({ id: 'a', sourceKey: 'cms:1', quality: '1080P' }),
    CMS({ id: 'b', sourceKey: 'cms:2', quality: '4K' }),
    CMS({ id: 'c', sourceKey: 'kazumi:K', kind: 'kazumi', title: '无画质' }),
  ];
  const frozen = list.slice();
  const out1 = PF.filterCandidates(list, { minResolutionClass: '2K' });
  assert.deepStrictEqual(out1.map((c) => c.id), ['b', 'c'], '1080P 被排除；4K 与未知放行');
  const out2 = PF.filterCandidates(list, { includeSourceIds: ['cms:2'] });
  assert.deepStrictEqual(out2.map((c) => c.id), ['b']);
  const out3 = PF.filterCandidates(list, { excludeSourceIds: ['cms:1', 'cms:2'] });
  assert.deepStrictEqual(out3.map((c) => c.id), ['c']);
  assert.notStrictEqual(out1, list);
  assert.deepStrictEqual(list, frozen, '入参不得被改写');
});

// ---------------------------------------------------------------------------
// 3) 排序融合：仅辅助权重，不破坏既有同分次序
// ---------------------------------------------------------------------------

test('A4 排序：无新字段 / 纯文本标签 → 与输入同序（既有夹具回归护栏）', () => {
  const PF = loadPure();
  const plain = [CMS({ id: 'a' }), CMS({ id: 'b' }), CMS({ id: 'c' })];
  assert.deepStrictEqual(PF.sortCandidates(plain).map((c) => c.id), ['a', 'b', 'c']);
  const textOnly = [CMS({ id: 'a', quality: '4K' }), CMS({ id: 'b', quality: '1080P' }), CMS({ id: 'c', quality: '4K' })];
  assert.deepStrictEqual(PF.sortCandidates(textOnly).map((c) => c.id), ['a', 'b', 'c'],
    '文本标签不得改变既有次序（首条命中/中性 50 的回归语义不被排序借用）');
});

test('A4 排序：probe/manifest 才参与——score desc、confidence desc、同分稳定下标', () => {
  const PF = loadPure();
  const mk = (id, score, conf) => PROBE({
    resolutionClass: '1080P', id,
    sourceQuality: { class: '1080P', score, hdr: false, dolbyVision: false, confidence: conf },
  });
  const list = [
    mk('low', 55, 'probe'),
    mk('none', null, 'probe'), // score 无效 → 视为无证据
    mk('high-m', 80, 'manifest'),
    mk('high-p', 80, 'probe'),
    mk('mid', 70, 'probe'),
  ];
  const got = PF.sortCandidates(list).map((c) => c.id);
  assert.deepStrictEqual(got, ['high-p', 'high-m', 'mid', 'low', 'none'],
    '有证据者按分降序；同分 probe > manifest；无有效证据排最后');
  assert.deepStrictEqual(PF.compareCandidates(mk('x', 60, 'probe'), mk('y', 60, 'probe')), 0, '同分返回 0');
});

test('A4 排序：部分候选被探测时也只重排有证据子集与无证据的相对位置（稳定）', () => {
  const PF = loadPure();
  const list = [
    CMS({ id: 't1', quality: '4K' }),
    PROBE({ id: 'p1', sourceQuality: { confidence: 'probe', score: 92 }, resolutionClass: '4K' }),
    CMS({ id: 't2', quality: '1080P' }),
    PROBE({ id: 'p2', sourceQuality: { confidence: 'probe', score: 55 }, resolutionClass: '720P' }),
  ];
  assert.deepStrictEqual(PF.sortCandidates(list).map((c) => c.id), ['p1', 'p2', 't1', 't2']);
});

// ---------------------------------------------------------------------------
// 4) 过滤状态序列化（SearchFilterState A4 扩展字段）
// ---------------------------------------------------------------------------

test('A4 状态：minResolutionClass / include·excludeSourceIds 构造、复制与 toJSON 往返', () => {
  const sandbox = { console, Object, Array, Number, String, JSON, RegExp, Error, Date, Map, Set, Math, Promise };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(read('search-filter-core.js'), sandbox, { filename: 'search-filter-core.js' });
  const Core = sandbox.StellaflixVideo.SearchFilterCore;

  const s = new Core.SearchFilterState({
    id: 'k', keyword: 'kw', minResolutionClass: '2K',
    includeSourceIds: ['cms:1'], excludeSourceIds: ['kazumi:K'],
  });
  assert.strictEqual(s.minResolutionClass, '2K');
  assert.deepStrictEqual(s.includeSourceIds, ['cms:1']);
  assert.strictEqual(s.hasAdvancedFilters(), true, '新维度须计入高级筛选判定');

  const snap = s.toJSON();
  assert.strictEqual(snap.minResolutionClass, '2K');
  assert.deepStrictEqual(snap.excludeSourceIds, ['kazumi:K']);
  const json = JSON.parse(JSON.stringify(s));
  assert.strictEqual(json.minResolutionClass, '2K', 'JSON.stringify 走 toJSON');

  const back = Core.SearchFilterState.fromJSON(json);
  assert.strictEqual(back.minResolutionClass, '2K');
  assert.deepStrictEqual(back.includeSourceIds, ['cms:1']);
  assert.deepStrictEqual(back.excludeSourceIds, ['kazumi:K']);

  const copied = s.copyWith({ minResolutionClass: '4K' });
  assert.strictEqual(copied.minResolutionClass, '4K');
  assert.strictEqual(copied.excludeSourceIds.length, 1, 'copyWith 未覆盖的维度保持');

  // 快照数组为副本：外部改写不污染状态本体
  snap.excludeSourceIds.push('hacked');
  assert.deepStrictEqual(s.excludeSourceIds, ['kazumi:K']);
});

test('A4 状态：默认值为 null/空数组，且不影响 hasAdvancedFilters 既有口径', () => {
  const Core = require(path.join(ROOT, 'public', 'video', 'search-filter-core.js'));
  const s = new Core.SearchFilterState({});
  assert.strictEqual(s.minResolutionClass, null);
  assert.deepStrictEqual(s.includeSourceIds, []);
  assert.deepStrictEqual(s.excludeSourceIds, []);
  assert.strictEqual(s.hasAdvancedFilters(), false);
});

// ---------------------------------------------------------------------------
// 5) 来源站类别识别（CMS / Kazumi / drpy）
// ---------------------------------------------------------------------------

test('A4 来源：CMS/Kazumi 可从候选面识别；drpy 必须经源记录 ref 识别', () => {
  const PF = loadPure();
  assert.strictEqual(PF.sourceSiteKind(CMS()), 'cms');
  assert.strictEqual(PF.sourceSiteKind(CMS({ kind: 'kazumi', sourceKey: 'kazumi:规则A' })), 'kazumi');
  // drpy 在候选面上与 cms 同源（kind=cms、sourceKey=cms:*），单看候选会误判
  const drpyCand = CMS({ sourceKey: 'cms:d1' });
  assert.strictEqual(PF.sourceSiteKind(drpyCand), 'cms', '缺 ref 时只能识别为 cms');
  assert.strictEqual(PF.sourceSiteKind(drpyCand, { id: 'd1', type: 'drpy', drpyModule: 'm' }), 'drpy');
  assert.strictEqual(PF.sourceSiteKind(CMS({}), { type: 'drpy' }), 'drpy');
  assert.strictEqual(PF.sourceSiteKind(CMS({ siteKind: 'kazumi' })), 'kazumi', '显式覆盖优先');
  assert.strictEqual(PF.sourceSiteKind({ kind: '', sourceKey: '' }, null), 'unknown');
  assert.strictEqual(PF.sourceSiteLabel('drpy'), 'drpy');
});

test('A4 来源：collectSourceKeysByKind / toggleSourceKind / isSourceKindOn 纯函数契约', () => {
  const PF = loadPure();
  const cands = [
    CMS({ sourceKey: 'cms:1' }),
    CMS({ sourceKey: 'cms:1' }),              // 去重
    CMS({ sourceKey: 'cms:2' }),
    CMS({ sourceKey: 'kazumi:K', kind: 'kazumi' }),
  ];
  const byKind = PF.collectSourceKeysByKind(cands);
  // panel-filters 在 vm 沙盒内运行，返回数组为 vm 原型——先收敛为主机数组再断言
  assert.deepStrictEqual(plain(byKind.cms), ['cms:1', 'cms:2']);
  assert.deepStrictEqual(plain(byKind.kazumi), ['kazumi:K']);

  const st = {};
  PF.toggleSourceKind(st, 'kazumi', false, ['kazumi:K']);
  assert.deepStrictEqual(plain(st.excludeSourceIds), ['kazumi:K']);
  assert.strictEqual(PF.isSourceKindOn(st, 'kazumi', ['kazumi:K']), false);
  PF.toggleSourceKind(st, 'kazumi', true, ['kazumi:K']);
  assert.deepStrictEqual(plain(st.excludeSourceIds), []);
  assert.strictEqual(PF.isSourceKindOn(st, 'kazumi', ['kazumi:K']), true);

  // 白名单与排除叠加：隐藏即移出白名单，恢复不自动加回
  const st2 = { includeSourceIds: ['cms:1'] };
  PF.toggleSourceKind(st2, 'cms', false, ['cms:1']);
  assert.deepStrictEqual(plain(st2.includeSourceIds), []);
  assert.deepStrictEqual(plain(st2.excludeSourceIds), ['cms:1']);
});

// ---------------------------------------------------------------------------
// 6) 面板 DOM：徽章渲染 + 筛选条交互 + 排序接线
// ---------------------------------------------------------------------------

function pickerRoot(body) { return body.querySelector('.sfv-picker'); }

function openDirect(sf, candidates, groups) {
  sf.sourcePicker.open({ title: '测试片', candidates: candidates || [], groups: groups || undefined, onPick: () => {} });
}

function rowsOf(body, key) {
  const sec = pickerRoot(body).querySelector('.sfv-picker-source[data-key="' + key + '"]');
  assert.ok(sec, '源分区应存在：' + key);
  return sec.querySelectorAll('.sfv-picker-row');
}
function sourceSection(body, key) {
  const sec = pickerRoot(body).querySelector('.sfv-picker-source[data-key="' + key + '"]');
  assert.ok(sec, '源分区应存在：' + key);
  return sec;
}
function qOf(row) { return row.querySelector('.sfv-picker-row-q'); }

test('A4 面板：实测徽章渲染主标签+副标，文本档弱化，无事实行无徽章', () => {
  const { sf, body } = loadPanel();
  openDirect(sf, [
    PROBE({ id: 'p1' }),
    CMS({ id: 't1', quality: '4K' }),
    CMS({ id: 't2' }),
  ]);
  const rows = rowsOf(body, 'cms:s1');
  assert.strictEqual(rows.length, 3);

  const q1 = qOf(rows[0]);
  assert.ok(q1, '有事实须渲染');
  assert.strictEqual(q1.getAttribute('data-q'), '1440P');
  assert.strictEqual(q1.getAttribute('data-mode'), 'probe');
  assert.match(q1.className, /sfv-picker-row-q--probe/, '实测档须有专属样式类');
  assert.strictEqual(q1.textContent, '1440P', '先写主标签文本，兼容既有选择器读取');
  const sub = q1.querySelector('.sfv-picker-row-q-sub');
  assert.ok(sub, '实测档须有副标');
  assert.match(sub.textContent, /实测/);
  assert.match(sub.textContent, /7\.0Mbps/);

  const q2 = qOf(rows[1]);
  assert.strictEqual(q2.getAttribute('data-mode'), 'text');
  assert.match(q2.className, /sfv-picker-row-q--text/);
  assert.strictEqual(q2.querySelector('.sfv-picker-row-q-sub'), null, '文本档无副标');

  assert.strictEqual(qOf(rows[2]), null, '无事实不得渲染徽章节点');
});

test('A4 面板：来源站类别标签渲染（CMS/Kazumi），无法识别不渲染', () => {
  const { sf, body } = loadPanel();
  openDirect(sf, [
    CMS({ id: 'c1', sourceKey: 'cms:s1' }),
    CMS({ id: 'k1', sourceKey: 'kazumi:K', kind: 'kazumi', ruleName: 'K' }),
  ]);
  const rows = pickerRoot(body).querySelectorAll('.sfv-picker-row');
  assert.strictEqual(rows.length, 2);
  const sites = Array.from(rows).map((r) => {
    const el = r.querySelector('.sfv-picker-row-site');
    return el ? el.getAttribute('data-site-kind') : null;
  });
  assert.deepStrictEqual(sites, ['cms', 'kazumi']);
});

test('A4 面板：drpy 源经源记录 ref 识别并渲染类别', () => {
  const { sf, body } = loadPanel();
  sf.sourcePicker.open({
    title: '测试片',
    groups: [{ sourceKey: 'cms:d1', sourceName: 'drpy源', ref: { id: 'd1', type: 'drpy', name: 'drpy源' } }],
    onPick: () => {},
  });
  sf.sourcePicker.appendSource('cms:d1', [{ i: 0, c: CMS({ id: 'd1', sourceKey: 'cms:d1' }) }]);
  const rows = rowsOf(body, 'cms:d1');
  assert.strictEqual(rows.length, 1);
  const site = rows[0].querySelector('.sfv-picker-row-site');
  assert.ok(site, 'drpy 应可识别');
  assert.strictEqual(site.getAttribute('data-site-kind'), 'drpy');
  assert.strictEqual(site.textContent, 'drpy');
});

test('A4 面板：最低清晰度按钮过滤（未知放行）+ 副标题计数联动', () => {
  const { sf, body } = loadPanel();
  openDirect(sf, [
    PROBE({ id: 'p1080', resolutionClass: '1080P', sourceQuality: { confidence: 'probe', score: 55 } }),
    PROBE({ id: 'p4k', resolutionClass: '4K', sourceQuality: { confidence: 'probe', score: 92 } }),
    CMS({ id: 'unk' }),
  ]);
  assert.strictEqual(rowsOf(body, 'cms:s1').length, 3);
  const bar = pickerRoot(body).querySelector('.sfv-picker-filter');
  const btn = bar.querySelector('[data-min-res="1440P"]');
  fire(btn, 'click');
  const rows = rowsOf(body, 'cms:s1');
  assert.strictEqual(rows.length, 2, '1080P 被排除；4K 与未知放行');
  assert.strictEqual(rows[0].getAttribute('data-idx'), '1');
  assert.strictEqual(rows[1].getAttribute('data-idx'), '2');
  const sub = pickerRoot(body).querySelector('.sfv-picker-subtitle').textContent;
  assert.match(sub, /2 个命中条目/, '计数须反映筛选后可见行');

  fire(pickerRoot(body).querySelector('[data-min-res=""]'), 'click');
  assert.strictEqual(rowsOf(body, 'cms:s1').length, 3, '恢复不限');
});

test('A4 面板：UI 文案说明 2K 口径与未知放行', () => {
  const { sf, body } = loadPanel();
  openDirect(sf, [CMS({ id: 'c1' })]);
  const note = pickerRoot(body).querySelector('.sfv-picker-filter-note');
  assert.ok(note, '筛选条须带口径说明');
  assert.match(note.textContent, /2K 指 DCI 2048×1080/);
  assert.match(note.textContent, /2560×1440 记为 1440P/);
  assert.match(note.textContent, /未知.*默认保留|默认保留/);
});

test('A4 面板：来源站按钮隐藏/恢复某类别的条目', () => {
  const { sf, body } = loadPanel();
  openDirect(sf, [
    CMS({ id: 'c1', sourceKey: 'cms:s1' }),
    CMS({ id: 'k1', sourceKey: 'kazumi:K', kind: 'kazumi', ruleName: 'K' }),
  ]);
  const bar = pickerRoot(body).querySelector('.sfv-picker-filter');
  const chip = bar.querySelector('[data-src-kind="kazumi"]');
  assert.ok(chip, '存在 Kazumi 候选时须出现来源站开关');
  assert.match(chip.className, /is-selected/);

  fire(chip, 'click');
  assert.strictEqual(rowsOf(body, 'kazumi:K').length, 0, '隐藏后该源无可见行');
  assert.strictEqual(rowsOf(body, 'cms:s1').length, 1, '其它来源不受影响');
  assert.doesNotMatch(pickerRoot(body).querySelector('[data-src-kind="kazumi"]').className, /is-selected/);

  fire(pickerRoot(body).querySelector('[data-src-kind="kazumi"]'), 'click');
  assert.strictEqual(rowsOf(body, 'kazumi:K').length, 1, '恢复后行回归');
});

test('A4 面板：筛选隐藏全部行时不得把该源误判为「无结果」（状态点保持 ok）', () => {
  const { sf, body } = loadPanel();
  sf.sourcePicker.open({
    title: '测试片',
    groups: [{ sourceKey: 'cms:s1', sourceName: '源A' }],
    onPick: () => {},
  });
  sf.sourcePicker.appendSource('cms:s1', [
    { i: 0, c: PROBE({ id: 'p1', resolutionClass: '720P', sourceQuality: { confidence: 'probe', score: 30 } }) },
  ]);
  assert.strictEqual(rowsOf(body, 'cms:s1').length, 1);

  fire(pickerRoot(body).querySelector('[data-min-res="4K"]'), 'click');
  assert.strictEqual(rowsOf(body, 'cms:s1').length, 0, '筛选后可见行为 0');
  const pill = pickerRoot(body).querySelector('.sfv-picker-pill[data-key="cms:s1"]');
  assert.match(pill.querySelector('.sfv-picker-dot').className, /sfv-picker-dot--ok/,
    '有源内条目就不许因筛选而翻橙点');
  assert.strictEqual(sourceSection(body, 'cms:s1').querySelector('.sfv-picker-error'), null,
    '不得冒出「无结果」部件');
});

test('A4 面板：probe 证据参与辅助排序（高分在前），无证据时保持原序', () => {
  const { sf, body } = loadPanel();
  openDirect(sf, [
    PROBE({ id: 'low', resolutionClass: '1080P', sourceQuality: { confidence: 'probe', score: 55 } }),
    PROBE({ id: 'high', resolutionClass: '4K', sourceQuality: { confidence: 'probe', score: 92 } }),
  ]);
  let idx = rowsOf(body, 'cms:s1').map((r) => r.getAttribute('data-idx'));
  assert.deepStrictEqual(idx, ['1', '0'], '4K 高分排前（辅助权重）');

  const { sf: sf2, body: body2 } = loadPanel();
  openDirect(sf2, [CMS({ id: 'a', quality: '4K' }), CMS({ id: 'b', quality: '1080P' }), CMS({ id: 'c' })]);
  idx = rowsOf(body2, 'cms:s1').map((r) => r.getAttribute('data-idx'));
  assert.deepStrictEqual(idx, ['0', '1', '2'], '无实测证据时顺序不变（既有夹具语义）');
});

test('A4 面板：筛选状态跨次打开保留（同一会话内）', () => {
  const { sf, body } = loadPanel();
  openDirect(sf, [PROBE({ id: 'p1' }), CMS({ id: 'u1' })]);
  fire(pickerRoot(body).querySelector('[data-min-res="1440P"]'), 'click');
  assert.strictEqual(sf.sourcePicker.getFilterState().minResolutionClass, '1440P');
  sf.sourcePicker.close();
  openDirect(sf, [PROBE({ id: 'p1' }), CMS({ id: 'u1' })]);
  assert.strictEqual(sf.sourcePicker.getFilterState().minResolutionClass, '1440P', '关闭重开沿用用户选择');
  assert.strictEqual(rowsOf(body, 'cms:s1').length, 2, '1440P 与未知放行');
  sf.sourcePicker.resetFilter();
  assert.strictEqual(sf.sourcePicker.getFilterState().minResolutionClass, null);
});

test('A4 面板：filterState 播种（调用方状态 -> 面板筛选）', () => {
  const { sf, body } = loadPanel();
  sf.sourcePicker.open({
    title: '测试片',
    candidates: [PROBE({ id: 'p1' }), CMS({ id: 'u1' })],
    filterState: { minResolutionClass: '4K' },
    onPick: () => {},
  });
  assert.strictEqual(rowsOf(body, 'cms:s1').length, 1, '播种 4K 后仅 4K 与未知可见');
  assert.strictEqual(sf.sourcePicker.getFilterState().minResolutionClass, '4K');
});

// ---------------------------------------------------------------------------
// 8) P2 返修：回填后重渲染通道（refresh）与流式筛选条首次可见
// ---------------------------------------------------------------------------

test('A4 面板：流式打开（预建 groups，先无条目）→ appendSource 后来源站按钮才出现', () => {
  const { sf, body } = loadPanel();
  sf.sourcePicker.open({
    title: '测试片',
    groups: [
      { sourceKey: 'cms:s1', sourceName: '源A' },
      { sourceKey: 'kazumi:K', sourceName: 'K规则', ref: { name: 'K规则' } },
    ],
    onPick: () => {},
  });
  const barAtOpen = pickerRoot(body).querySelector('.sfv-picker-filter');
  assert.strictEqual(barAtOpen.querySelector('[data-src-kind="kazumi"]'), null,
    '尚无条目时无法识别类别，不得凭空渲染按钮');

  sf.sourcePicker.appendSource('cms:s1', [{ i: 0, c: CMS({ id: 'c1' }) }]);
  sf.sourcePicker.appendSource('kazumi:K', [{ i: 1, c: CMS({ id: 'k1', kind: 'kazumi', sourceKey: 'kazumi:K', ruleName: 'K' }) }]);
  const chip = pickerRoot(body).querySelector('[data-src-kind="kazumi"]');
  assert.ok(chip, 'appendSource 后须补画筛选条，来源站按钮可见');
  assert.match(chip.textContent, /Kazumi/);
});

test('A4 面板：证据回填后调用 refresh()，行徽章 text → probe（渐进回填）', () => {
  const { sf, body } = loadPanel({ withEnrich: true });
  const c = CMS({ id: 'p1', quality: '1080P' });
  openDirect(sf, [c]);
  let q = qOf(rowsOf(body, 'cms:s1')[0]);
  assert.strictEqual(q.getAttribute('data-mode'), 'text');

  // 模拟 enrich 回填（真实链路由 detail-source onItem → refresh 触发，此处直接驱动刷新通道）
  const enriched = sf.candidateEnrich.enrichCandidate(c, {
    probe: { width: 3840, height: 2160, bitRate: 20000000, codec: 'hevc', formatName: 'matroska', durationSec: 7200, colorTransfer: 'smpte2084' },
    probedAt: 1,
  });
  Object.assign(c, enriched);
  assert.strictEqual(sf.sourcePicker.refresh(), true, '已打开时刷新通道可用');
  q = qOf(rowsOf(body, 'cms:s1')[0]);
  assert.strictEqual(q.getAttribute('data-mode'), 'probe', '实测证据回填后徽章升级为 probe');
  assert.strictEqual(q.getAttribute('data-q'), '4K');
  assert.match(q.querySelector('.sfv-picker-row-q-sub').textContent, /实测/);
  sf.sourcePicker.close();
  assert.strictEqual(sf.sourcePicker.refresh(), false, '未打开时安全空转');
});

test('A4 链路：detail-source 探测成功回填 → onItem → 面板徽章自动升级（端到端）', async () => {
  const { sf, body } = loadPanel({
    withEnrich: true,
    withDetailSource: true,
    probeBridge: (input) => {
      assert.match(input, /^https?:\/\//, '探测输入应为直链');
      return Promise.resolve({
        ok: true,
        data: {
          evidence: { width: 3840, height: 2160, bitRate: 20000000, codec: 'hevc', formatName: 'matroska', durationSec: 7200, colorTransfer: 'smpte2084' },
          source: input,
          probedAt: Date.now(),
        },
      });
    },
    sourcesStub: { getEnabledSources: () => [], search: () => Promise.resolve({ items: [], errors: [] }) },
    kazumiStub: {
      getEnabledSearchRules: () => [{ name: 'K规则' }],
      searchRule: async () => ({ items: [{ title: '测试片', src: '/v/1.html', ruleName: 'K规则', url: 'https://cdn.example/a.mp4' }], errors: [] }),
    },
  });

  sf.detailSource.onPlayClick({ key: 'v1', title: '测试片' }, makeEl('div'));
  await flushTimers();

  const rows = rowsOf(body, 'kazumi:K规则');
  assert.strictEqual(rows.length, 1);
  const q = qOf(rows[0]);
  assert.strictEqual(q.getAttribute('data-mode'), 'probe', '探测成功后无需手动刷新即应升级');
  assert.strictEqual(q.getAttribute('data-q'), '4K');
  assert.match(q.querySelector('.sfv-picker-row-q-sub').textContent, /实测/);
  assert.match(q.querySelector('.sfv-picker-row-q-sub').textContent, /matroska/);

  // 排序联动：同组再来一个低分实测候选时应排在后面（刷新后仍成立）
  const pool = sf.detailSource.getRunStateCandidates();
  assert.ok(pool.some((c) => c.resolutionClass === '4K' && c.sourceQuality && c.sourceQuality.confidence === 'probe'),
    '候选已被回填 probe 字段');
});

test('A4 徽章：源方显式标签优先于文本推断（c.quality 非空即采信，防「4K 预告」噪声盖标）', () => {
  const PF = loadPure();
  assert.strictEqual(PF.badgeModel(CMS({ quality: '蓝光', label: '源A · 4K' })).main, '蓝光');
  assert.strictEqual(PF.badgeModel(CMS({ quality: '枪版', title: '某片 4K' })).main, '枪版');
  assert.strictEqual(PF.badgeModel(CMS({ quality: '1080P', label: '源A · 4K 预告' })).main, '1080P');
  // 无显式标签时才走文本推断
  assert.strictEqual(PF.badgeModel(CMS({ quality: null, label: '源A · 4K' })).main, '4K');
});


// ---------------------------------------------------------------------------
// 9) 降级路径：FFPROBE_NOT_FOUND —— 只显示文本标签，不报错、不阻塞
// ---------------------------------------------------------------------------

test('A4 降级：ffprobe 缺失（FFPROBE_NOT_FOUND）时探测不回填，面板只显示文本标签', async () => {
  const { sf, body } = loadPanel({
    withEnrich: true,
    withDetailSource: true,
    probeBridge: () => Promise.resolve({ ok: false, error: { code: 'FFPROBE_NOT_FOUND', message: 'ffprobe binary missing' } }),
    sourcesStub: { getEnabledSources: () => [], search: () => Promise.resolve({ items: [], errors: [] }) },
    kazumiStub: {
      getEnabledSearchRules: () => [{ name: 'K规则' }],
      searchRule: async () => ({ items: [{ title: '测试片 1080P', src: '/v/1.html', ruleName: 'K规则', url: 'https://cdn.example/a.mp4' }], errors: [] }),
    },
  });

  sf.detailSource.onPlayClick({ key: 'v1', title: '测试片' }, makeEl('div'));
  await flush();

  // 候选未被回填任何实测字段（探测失败路径）
  const pool = sf.detailSource.getRunStateCandidates();
  const cand = pool.filter((c) => c.title === '测试片 1080P')[0];
  assert.ok(cand, '候选应已入池');
  assert.ok(!('resolutionClass' in cand), 'FFPROBE_NOT_FOUND 不得回填 resolutionClass');
  assert.ok(!('sourceQuality' in cand), 'FFPROBE_NOT_FOUND 不得回填 sourceQuality');

  // 面板仍然渲染，且只显示文本标签（无实测副标）
  const rows = rowsOf(body, 'kazumi:K规则');
  assert.strictEqual(rows.length, 1);
  const q = qOf(rows[0]);
  assert.ok(q);
  assert.strictEqual(q.getAttribute('data-mode'), 'text');
  assert.strictEqual(q.getAttribute('data-q'), '1080P');
  assert.strictEqual(q.querySelector('.sfv-picker-row-q-sub'), null, '降级时不得出现实测副标');
  assert.strictEqual(sf.sourcePicker.isOpen(), true, '面板未被探测失败阻塞');
});
