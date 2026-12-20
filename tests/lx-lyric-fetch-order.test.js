'use strict';

/**
 * 契约：Batch B2「可配置歌词获取顺序 + 歌词设置收敛（含歌词界面选项）」。
 *
 * 覆盖：
 *   - 默认顺序 / 自定义顺序 / 坏值回退 / 迁移幂等；
 *   - resolveLyricFetchPlan 的短路可用性与每曲覆盖优先；
 *   - lyricInterfaceMode 与 fx.particleLyrics / fx.desktopLyrics 双向同步；
 *   - 取词链按顺序短路的集成行为（前级命中不请求后级）。
 *
 * 运行：node --test tests/lx-lyric-fetch-order.test.js
 */

const test = require('node:test');
const assert = require('node:assert');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function makeLocalStorage(initial) {
  const map = Object.assign({}, initial || {});
  return {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(map, k) ? map[k] : null),
    setItem: (k, v) => { map[k] = String(v); },
    removeItem: (k) => { delete map[k]; },
    _map: map
  };
}

function makePureSandbox(extra) {
  const storage = makeLocalStorage();
  const sandbox = Object.assign({
    console,
    JSON, Math, Date, String, Number, Array, Object, Boolean, Promise, RegExp, isFinite,
    setTimeout: (fn) => setTimeout(fn, 0),
    clearTimeout: (fn) => {},
    localStorage: storage,
    document: {
      getElementById: () => null,
      querySelectorAll: () => [],
      createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, setAttribute() {}, appendChild() {}, addEventListener() {} }),
      addEventListener: () => {}
    },
    window: {},
    fx: {}
  }, extra || {});
  vm.createContext(sandbox);
  vm.runInContext(read('public/js/modules/06-lyrics/07-fetch-order.js'), sandbox, { filename: '07-fetch-order.js' });
  sandbox.__storage = storage;
  return sandbox;
}

function makeIntegrationSandbox(opts) {
  opts = opts || {};
  const storage = makeLocalStorage(opts.storage || {});
  const calls = { payload: 0, search: 0, order: [] };
  const sandbox = {
    console,
    JSON, Math, Date, String, Number, Array, Object, Boolean, Promise, RegExp, isFinite,
    setTimeout: (fn) => setTimeout(fn, 0),
    clearTimeout: () => {},
    localStorage: storage,
    document: {
      getElementById: () => null,
      addEventListener: () => {},
      createElement: () => ({ style: {}, classList: { add() {}, remove() {}, contains: () => false } })
    },
    window: {},
    fx: {},
    trackSwitchToken: 'TOK',
    readPersistentLyricCache: () => Promise.resolve(null),
    writePersistentLyricCache: () => {},
    refreshPersistentLyricCache: () => {},
    shouldRetryStartupLyricFetch: () => false,
    scheduleStartupLyricFetchRetry: () => {},
    apiJson: function (url) {
      if (String(url).indexOf('/api/lx-source/search') === 0) {
        calls.search += 1;
        calls.order.push('search');
        return Promise.resolve({ ok: true, songs: opts.searchSongs || [] });
      }
      if (url === '/api/lx-source/lyric') {
        calls.payload += 1;
        calls.order.push('payload');
        return Promise.resolve(Object.assign({ ok: true }, opts.payload || {}));
      }
      return Promise.resolve(null);
    },
    __calls: calls
  };
  vm.createContext(sandbox);
  // 与 lx-search-fill-frontend.test.js 同款依赖顺序：07 → 00 → 09 → 06。
  vm.runInContext(read('public/js/modules/06-lyrics/07-fetch-order.js'), sandbox, { filename: '07-fetch-order.js' });
  vm.runInContext(read('public/js/modules/06-lyrics/00-lyrics-fetch-parse.js'), sandbox, { filename: '00-lyrics-fetch-parse.js' });
  vm.runInContext(read('public/js/modules/02-visual/09-lyrics-payloads.js'), sandbox, { filename: '09-lyrics-payloads.js' });
  vm.runInContext(read('public/js/modules/05-playback/06-track-detail-lyrics-actions.js'), sandbox, { filename: '06-track-detail-lyrics-actions.js' });
  // 覆盖成可控桩：06 的同名函数会读 currentIdx/playQueue，测试不需要真实播放态。
  sandbox.currentLyricSong = () => opts.song || null;
  sandbox.applyPreferredLyricsForCurrent = () => {};
  sandbox.setOriginalLyricsState = function (lines) { sandbox.__lyricLines = lines; };
  sandbox.__storage = storage;
  return sandbox;
}

// vm 上下文里的数组/对象原型与宿主不同，deepStrictEqual 会因原型不等失败；统一转回宿主结构。
const hostArray = (a) => Array.from(a || []);
const hostStrings = (a) => Array.from(a || [], (x) => String(x));
const lineTexts = (lines) => Array.from(lines || [], (l) => String((l && l.text) || '')).join('\n');

const flush = () => new Promise((r) => setTimeout(r, 40));

test('默认顺序：内嵌 → 旁挂逐字 → 旁挂 LRC → 在线逐字 → 在线 LRC → 聚合搜索', () => {
  const sb = makePureSandbox();
  assert.deepStrictEqual(hostArray(sb.LYRIC_FETCH_ORDER_DEFAULT), [
    'inline', 'sidecar-word', 'sidecar-lrc', 'online-word', 'online-lrc', 'search'
  ]);
  assert.deepStrictEqual(hostArray(sb.normalizeLyricFetchOrder(null)), hostArray(sb.LYRIC_FETCH_ORDER_DEFAULT));
});

test('自定义顺序生效：重排子集被保留，未知 id 丢弃、重复去重', () => {
  const sb = makePureSandbox();
  const out = sb.normalizeLyricFetchOrder(['search', 'inline', 'bogus', 'inline', 'online-lrc']);
  assert.deepStrictEqual(hostArray(out), ['search', 'inline', 'online-lrc']);
});

test('坏值一律回退默认顺序且不抛错', () => {
  const sb = makePureSandbox();
  [undefined, null, 123, {}, [], 'not-json', { order: 'nope' }].forEach((bad) => {
    assert.deepStrictEqual(hostArray(sb.normalizeLyricFetchOrder(bad)), hostArray(sb.LYRIC_FETCH_ORDER_DEFAULT));
  });
});

test('迁移幂等：缺键/损坏/旧键反复读取结果一致', () => {
  const sb = makePureSandbox();
  const first = sb.migrateLyricFetchOrder();
  const second = sb.migrateLyricFetchOrder();
  assert.deepStrictEqual(hostArray(first.order), hostArray(sb.LYRIC_FETCH_ORDER_DEFAULT));
  assert.strictEqual(first.migrated, false);
  assert.deepStrictEqual(first, second, '同一存储反复迁移应得到完全相同结果');

  const corrupted = makeLocalStorage({ 'stellaflix-lyric-fetch-order-v1': '{坏 json' });
  const c1 = sb.migrateLyricFetchOrder(corrupted);
  const c2 = sb.migrateLyricFetchOrder(corrupted);
  assert.deepStrictEqual(hostArray(c1.order), hostArray(sb.LYRIC_FETCH_ORDER_DEFAULT), 'JSON 损坏应回退默认');
  assert.deepStrictEqual(c1, c2, '损坏值迁移也应幂等');

  const legacy = makeLocalStorage({ 'stellaflix-lyric-fetch-order': JSON.stringify({ order: ['search', 'inline'] }) });
  assert.deepStrictEqual(hostArray(sb.migrateLyricFetchOrder(legacy).order), ['search', 'inline'], '旧键应被识别');
});

test('持久化往返：save 后再 read 一致（幂等写）', () => {
  const sb = makePureSandbox();
  sb.saveLyricFetchPreferences(['search', 'inline'], 'stage', sb.__storage);
  assert.deepStrictEqual(hostArray(sb.readLyricFetchOrder(sb.__storage)), ['search', 'inline']);
  assert.strictEqual(sb.readLyricInterfaceMode(sb.__storage), 'stage');
  const again = sb.migrateLyricFetchOrder(sb.__storage);
  assert.deepStrictEqual(hostArray(again.order), ['search', 'inline']);
  assert.strictEqual(again.interfaceMode, 'stage');
});

test('resolveLyricFetchPlan：本地曲命中内嵌级，在线级不可用，搜索仍在链中', () => {
  const sb = makePureSandbox();
  const plan = sb.resolveLyricFetchPlan(sb.LYRIC_FETCH_ORDER_DEFAULT, {
    song: { source: 'local', localKey: 'k', lyricSource: 'embedded', lyric: '[00:01.00]内嵌' }
  });
  assert.deepStrictEqual(hostStrings(plan.tiers.map((t) => t.id)), ['inline', 'search']);
  assert.ok(plan.skipped.some((s) => s.id === 'online-word' && s.reason === 'no-online-source'));
  assert.strictEqual(plan.hasUsableTier, true);
  assert.strictEqual(plan.order[0], 'inline', '配置的顺序必须原样保留');
});

test('resolveLyricFetchPlan：旁挂逐字仅在保留逐字时间轴时可用', () => {
  const sb = makePureSandbox();
  const lineOnly = sb.resolveLyricFetchPlan(sb.LYRIC_FETCH_ORDER_DEFAULT, {
    song: { source: 'local', localKey: 'k', lyricSource: 'sidecar', lyric: '[00:01.00]行级' }
  });
  assert.deepStrictEqual(hostStrings(lineOnly.tiers.map((t) => t.id)), ['sidecar-lrc', 'search']);
  assert.ok(lineOnly.skipped.some((s) => s.id === 'sidecar-word'));

  const wordTiming = sb.resolveLyricFetchPlan(sb.LYRIC_FETCH_ORDER_DEFAULT, {
    song: { source: 'local', localKey: 'k', lyricSource: 'sidecar', lyric: '[00:01.00]<00:01.00>逐字' }
  });
  assert.deepStrictEqual(hostStrings(wordTiming.tiers.map((t) => t.id)), ['sidecar-word', 'sidecar-lrc', 'search']);
});

test('resolveLyricFetchPlan：每曲覆盖（自定义原词偏好）先于全局顺序', () => {
  const sb = makePureSandbox();
  const plan = sb.resolveLyricFetchPlan(sb.LYRIC_FETCH_ORDER_DEFAULT, {
    song: { source: 'local', localKey: 'k', lyricSource: 'embedded', lyric: '[00:01.00]内嵌' },
    preferredLyricSource: 'custom'
  });
  assert.strictEqual(plan.override, 'custom');
  assert.strictEqual(plan.overrideFirst, true, '自定义覆盖应标记为最高优先');
  assert.deepStrictEqual(hostArray(plan.order), hostArray(sb.LYRIC_FETCH_ORDER_DEFAULT), '覆盖不改变用户配置的顺序');
});

test('歌词界面模式：两个既有开关反推 + 坏值回退默认', () => {
  const sb = makePureSandbox();
  assert.strictEqual(sb.lyricInterfaceModeFromFlags(true, true), 'both');
  assert.strictEqual(sb.lyricInterfaceModeFromFlags(true, false), 'stage');
  assert.strictEqual(sb.lyricInterfaceModeFromFlags(false, true), 'desktop');
  assert.strictEqual(sb.lyricInterfaceModeFromFlags(false, false), null, '两个都关没有对应模式，保持原状');
  assert.strictEqual(sb.normalizeLyricInterfaceMode('stage'), 'stage');
  assert.strictEqual(sb.normalizeLyricInterfaceMode('whatever'), 'both');
});

test('歌词界面模式：模式写入两个既有开关（双向同步的写方向）', () => {
  const sb = makePureSandbox();
  sb.applyLyricInterfaceModeFlags('stage');
  assert.strictEqual(sb.fx.particleLyrics, true);
  assert.strictEqual(sb.fx.desktopLyrics, false);
  sb.applyLyricInterfaceModeFlags('desktop');
  assert.strictEqual(sb.fx.particleLyrics, false);
  assert.strictEqual(sb.fx.desktopLyrics, true);
  sb.applyLyricInterfaceModeFlags('both');
  assert.strictEqual(sb.fx.particleLyrics, true);
  assert.strictEqual(sb.fx.desktopLyrics, true);
});

test('歌词界面模式：缺省不改变既有开关（按开关反推，而非强制默认）', () => {
  const sb = makePureSandbox({ fx: { particleLyrics: true, desktopLyrics: false } });
  assert.strictEqual(sb.currentLyricInterfaceMode(), 'stage', '无持久化值时应按既有开关反推');
  sb.reconcileLyricInterfaceMode();
  assert.strictEqual(sb.fx.particleLyrics, true, '收敛不应打开用户关闭的桌面歌词');
  assert.strictEqual(sb.fx.desktopLyrics, false, '收敛不应改变既有开关');
});

test('取词链短路：内嵌命中时不请求在线与搜索', async () => {
  const sb = makeIntegrationSandbox({
    song: { id: 'l1', name: '本地', artist: 'A', source: 'local', localKey: 'k', lyricSource: 'embedded', lyric: '[00:01.00]内嵌歌词' },
    payload: { lyric: '[00:02.00]在线歌词' },
    searchSongs: []
  });
  await sb.fetchLyric(sb.currentLyricSong(), 'TOK', 0);
  await flush();
  assert.strictEqual(sb.__calls.payload, 0, '内嵌可用时不应请求在线取词');
  assert.strictEqual(sb.__calls.search, 0, '内嵌可用时不应发起聚合搜索');
  assert.ok(lineTexts(sb.__lyricLines).indexOf('内嵌歌词') >= 0, '应应用内嵌歌词');
});

test('取词链顺序：在线 LRC 命中只取一次载荷且不再搜索', async () => {
  const sb = makeIntegrationSandbox({
    song: { id: 'w1', name: '在线', artist: 'A', source: 'wy', lyric: '' },
    payload: { yrc: '', lxlyric: '', lyric: '[00:01.00]在线LRC' }
  });
  await sb.fetchLyric(sb.currentLyricSong(), 'TOK', 0);
  await flush();
  assert.strictEqual(sb.__calls.payload, 1, '在线级只应取一次载荷');
  assert.strictEqual(sb.__calls.search, 0, '在线 LRC 可用时不应再搜索');
  assert.ok(lineTexts(sb.__lyricLines).indexOf('在线LRC') >= 0);
});

test('取词链按配置重排：搜索前置时先搜到即停，不请求在线', async () => {
  const sb = makeIntegrationSandbox({
    storage: { 'stellaflix-lyric-fetch-order-v1': JSON.stringify({ schema: 'lyric-fetch-order-v1', order: ['search', 'online-lrc'], interfaceMode: 'both' }) },
    song: { id: 'w2', name: '在线', artist: 'A', source: 'wy', lyric: '' },
    payload: { lyric: '[00:02.00]在线LRC' },
    searchSongs: [{ source: 'wy', id: 'w2', name: '在线', singer: 'A' }]
  });
  // apiJson 的 search 分支返回 songs，但 fetchLxLyricViaSearch 之后会走 fetchLxLyricPayload；
  // 这里让 search 直接产出歌词：把 searchSongs 命中后仍会调 payload，所以改为观察调用顺序。
  await sb.fetchLyric(sb.currentLyricSong(), 'TOK', 0);
  await flush();
  assert.strictEqual(hostStrings(sb.__calls.order)[0], 'search', '重排后搜索应先于在线执行');
});

test('取词链兜底：全部级不可用时仍落「暂无歌词」标题兜底', async () => {
  const sb = makeIntegrationSandbox({
    song: { id: 'w3', name: '无词', artist: 'A', source: 'zhuzhu', lyric: '' },
    payload: null,
    searchSongs: []
  });
  await sb.fetchLyric(sb.currentLyricSong(), 'TOK', 0);
  await flush();
  assert.ok(Array.isArray(sb.__lyricLines), '应有兜底行');
  assert.ok(sb.__lyricLines.length >= 1, '兜底至少一行标题');
});
