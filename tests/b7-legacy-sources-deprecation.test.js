'use strict';

/**
 * 六期 B7：CMS10 / 规则源降级契约。
 * ----------------------------------------------------------------------------
 * 覆盖：
 *   A. fx-sources.js 提供持久化弃用开关 API，CMS10/规则折叠标注「已弃用」，默认折叠；
 *   B. detail-source.collectSourceUnits 在开关关闭时不收集 CMS/Kazumi 单元；
 *   C. 开关开启时恢复既有 CMS/Kazumi 单元；
 *   D. fx-sources 缺席（非桌面/旧环境）时维持既有行为，不静默丢源；
 *   E. 关闭 + 已配置 CMS 源 + Torznab 失败时，hasLegacyUnit=false——不触发自带源兜底，
 *      也不弹「未找到可用播放源」误导 toast（纯 BT 场景语义不回退）。
 *
 * 运行：node --test tests/b7-legacy-sources-deprecation.test.js
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, 'public', 'video', p), 'utf8');
const { makeEl } = require('./helpers/huilian-harness');

const LEGACY_KEY = 'stellaflix-sfv-legacy-sources-v1';
const flush = async (n) => { for (let i = 0; i < (n || 40); i++) await Promise.resolve(); };

function load(opts) {
  opts = opts || {};
  const toasts = [];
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
      isKazumiView: () => false,
    },
    model: { getProgress: () => null, canonicalTrackKey: () => null },
    watchHistory: { update: () => {} },
    kazumi: {
      getEnabledSearchRules: () => (opts.kazumiRules || []),
      searchRule: async () => ({ items: [], errors: [] }),
    },
    online: { playEpisode: (v2, ep, play, o) => playEpisodeCalls.push({ v2, ep, play, o }) },
    player: { getVideoEl: () => null },
    sources: opts.sources || {
      getEnabledSources: () => [],
      search: async () => ({ items: [], errors: [] }),
      detail: async () => ({ ok: false, plays: [] }),
    },
    torrentPlayback: { start: () => {} },
  };
  // 开关替身：默认关闭；opts.legacyOn=true 打开；opts.legacyModule=null 表示 fx-sources 缺席。
  if (opts.legacyModule !== null) {
    sf.fxSources = opts.legacyModule || {
      isLegacySourcesEnabled: () => !!opts.legacyOn,
    };
  }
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
    stellaflixVideo: opts.torznab === false ? {} : {
      torznab: {
        search: () => Promise.resolve({ ok: false, error: 'TORZNAB_NO_INDEXERS' }),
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
  return { ds: sf.detailSource, sf, toasts, playEpisodeCalls };
}

// ---------------------------------------------------------------- A UI 契约

test('A fx-sources：持久化键、已弃用徽章与开关 API 齐备', () => {
  const src = read('fx-sources.js');
  assert.match(src, /LEGACY_SOURCES_STORE_KEY\s*=\s*'stellaflix-sfv-legacy-sources-v1'/,
    '应使用固定持久化键');
  assert.ok(src.includes('已弃用'), 'CMS10/规则面板应有「已弃用」标注');
  assert.match(src, /sfv-fold-badge/, '徽章节点类名应存在');
  assert.match(src, /sfv-legacy-toggle/, '弃用开关按钮应存在');
  assert.match(src, /isLegacySourcesEnabled:\s*isLegacySourcesEnabled/);
  assert.match(src, /setLegacySourcesEnabled:\s*setLegacySourcesEnabled/);
});

test('A2 fx-sources：折叠面板构造时默认不展开（保持折叠态）', () => {
  const src = read('fx-sources.js');
  // makeFold 初始 aria-expanded=false；只有用户点击或 openGroup 才置 true。
  assert.match(src, /head\.setAttribute\('aria-expanded',\s*'false'\)/);
  assert.match(src, /fold\.classList\.toggle\('open',\s*open\)/, '展开只由点击交互驱动');
});

// ---------------------------------------------------------------- B/C/D 单元收集

const cmsSources = () => ({ getEnabledSources: () => [{ id: 's1', name: '站A' }] });

test('B 开关关闭：collectSourceUnits 不收集 CMS/Kazumi 单元', () => {
  const ctx = load({
    legacyOn: false,
    sources: cmsSources(),
    kazumiRules: [{ name: 'K规则' }],
  });
  const units = ctx.ds._test.collectSourceUnits();
  assert.strictEqual(units.length, 1, '关闭旧片源后只应保留 Torznab 单元');
  assert.strictEqual(units[0].kind, 'torznab');
  assert.ok(!units.some((u) => u.kind === 'cms' || u.kind === 'kazumi'));
});

test('C 开关开启：collectSourceUnits 恢复 CMS/Kazumi 单元', () => {
  const ctx = load({
    legacyOn: true,
    sources: cmsSources(),
    kazumiRules: [{ name: 'K规则' }],
  });
  const units = ctx.ds._test.collectSourceUnits();
  assert.strictEqual(units.map((u) => u.kind).sort().join(','), 'cms,kazumi,torznab');
  assert.strictEqual(ctx.ds._test.legacySourcesEnabled(), true);
});

test('D fx-sources 缺席：维持既有行为（兼容非桌面/单测环境）', () => {
  const ctx = load({
    legacyModule: null,
    sources: cmsSources(),
    kazumiRules: [{ name: 'K规则' }],
  });
  assert.strictEqual(ctx.ds._test.legacySourcesEnabled(), true, '缺席时应回落既有行为');
  const units = ctx.ds._test.collectSourceUnits();
  assert.strictEqual(units.map((u) => u.kind).sort().join(','), 'cms,kazumi,torznab');
});

// ---------------------------------------------------------------- E hasLegacyUnit 语义

test('E 开关关闭 + 已配置 CMS + Torznab 失败：不触发自带源兜底、不误导 toast', async () => {
  const ctx = load({
    legacyOn: false,
    sources: cmsSources(),
    kazumiRules: [],
  });
  ctx.ds.onPlayClick({ key: 'v1', title: '测试片', pic: '', year: '2020' }, makeEl('div'));
  await flush();
  assert.strictEqual(ctx.playEpisodeCalls.length, 0, '关闭旧片源后不得走 CMS 自带源兜底');
  assert.deepStrictEqual(ctx.toasts, [], '纯 BT 场景不得弹「未找到可用播放源」误导提示');
});
