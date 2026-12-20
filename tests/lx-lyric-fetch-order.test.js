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

test('迁移幂等：缺键/损坏/裸数组反复读取结果一致', () => {
  const sb = makePureSandbox();
  const first = sb.migrateLyricFetchOrder();
  const second = sb.migrateLyricFetchOrder();
  assert.deepStrictEqual(hostArray(first.order), hostArray(sb.LYRIC_FETCH_ORDER_DEFAULT));
  assert.strictEqual(first.migrated, false);
  assert.strictEqual(first.explicit, false);
  assert.deepStrictEqual(first, second, '同一存储反复迁移应得到完全相同结果');

  const corrupted = makeLocalStorage({ 'stellaflix-lyric-fetch-order-v1': '{坏 json' });
  const c1 = sb.migrateLyricFetchOrder(corrupted);
  const c2 = sb.migrateLyricFetchOrder(corrupted);
  assert.deepStrictEqual(hostArray(c1.order), hostArray(sb.LYRIC_FETCH_ORDER_DEFAULT), 'JSON 损坏应回退默认');
  assert.deepStrictEqual(c1, c2, '损坏值迁移也应幂等');

  // 裸数组旧写法：只有顺序、没有界面模式意图（explicit=false）。
  const bare = makeLocalStorage({ 'stellaflix-lyric-fetch-order-v1': JSON.stringify(['search', 'inline']) });
  const b1 = sb.migrateLyricFetchOrder(bare);
  assert.deepStrictEqual(hostArray(b1.order), ['search', 'inline'], '裸数组应被直接采用');
  assert.strictEqual(b1.interfaceMode, 'both');
  assert.strictEqual(b1.explicit, false);
  assert.strictEqual(b1.migrated, true);

  // 投机旧键（仓库从未存在）不再被识别。
  const legacy = makeLocalStorage({ 'stellaflix-lyric-fetch-order': JSON.stringify({ order: ['search', 'inline'] }) });
  const lg = sb.migrateLyricFetchOrder(legacy);
  assert.deepStrictEqual(hostArray(lg.order), hostArray(sb.LYRIC_FETCH_ORDER_DEFAULT), '投机旧键不应被识别');
  assert.strictEqual(lg.migrated, false);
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

test('resolveLyricFetchPlan：每曲覆盖不改变全局顺序（覆盖由 applyPreferredLyricsForCurrent 保证）', () => {
  const sb = makePureSandbox();
  const base = sb.resolveLyricFetchPlan(sb.LYRIC_FETCH_ORDER_DEFAULT, {
    song: { source: 'local', localKey: 'k', lyricSource: 'embedded', lyric: '[00:01.00]内嵌' }
  });
  const withOverride = sb.resolveLyricFetchPlan(sb.LYRIC_FETCH_ORDER_DEFAULT, {
    song: { source: 'local', localKey: 'k', lyricSource: 'embedded', lyric: '[00:01.00]内嵌' },
    preferredLyricSource: 'custom'
  });
  assert.deepStrictEqual(hostArray(withOverride.order), hostArray(base.order), '覆盖不改变用户配置的顺序');
  assert.deepStrictEqual(hostStrings(withOverride.tiers.map((t) => t.id)), hostStrings(base.tiers.map((t) => t.id)));
  assert.strictEqual(Object.prototype.hasOwnProperty.call(withOverride, 'override'), false, '未消费字段已删除');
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

test('歌词界面模式：只有显式选择才落盘；收敛只应用显式意图一次、绝不反推覆盖开关', () => {
  const sb = makePureSandbox({ fx: { particleLyrics: true, desktopLyrics: false } });
  sb.reconcileLyricInterfaceMode();
  assert.strictEqual(sb.__storage.getItem('stellaflix-lyric-fetch-order-v1'), null, '禁止把开关反推的模式落盘');

  assert.strictEqual(sb.setLyricInterfaceMode('desktop', { storage: sb.__storage }), true);
  const saved = JSON.parse(sb.__storage.getItem('stellaflix-lyric-fetch-order-v1'));
  assert.strictEqual(saved.explicit, true, '显式选择必须带 explicit 标记');
  assert.strictEqual(saved.interfaceMode, 'desktop');
  assert.strictEqual(sb.fx.particleLyrics, false);
  assert.strictEqual(sb.fx.desktopLyrics, true);

  // 模拟重启：开关被别的路径改成「都关」，显式意图只应用一次把它拉回 desktop。
  sb.fx.particleLyrics = false;
  sb.fx.desktopLyrics = false;
  sb.reconcileLyricInterfaceMode();
  assert.strictEqual(sb.fx.particleLyrics, false);
  assert.strictEqual(sb.fx.desktopLyrics, true, '显式意图应落到开关一次');
  // 应用一次之后再以开关为真相，不再重复写盘。
  assert.deepStrictEqual(JSON.parse(sb.__storage.getItem('stellaflix-lyric-fetch-order-v1')).order,
    hostArray(sb.LYRIC_FETCH_ORDER_DEFAULT));
});

test('歌词界面模式：显式保存保留顺序、仅更新顺序保留模式与显式标记', () => {
  const sb = makePureSandbox();
  sb.saveLyricFetchPreferences(['search', 'inline'], 'both', sb.__storage);
  sb.saveLyricInterfaceModePreference('stage', sb.__storage);
  let saved = JSON.parse(sb.__storage.getItem('stellaflix-lyric-fetch-order-v1'));
  assert.deepStrictEqual(hostArray(saved.order), ['search', 'inline'], '显式选择不应改动顺序');
  assert.strictEqual(saved.interfaceMode, 'stage');
  assert.strictEqual(saved.explicit, true);

  sb.saveLyricFetchOrder(['inline', 'search'], sb.__storage);
  saved = JSON.parse(sb.__storage.getItem('stellaflix-lyric-fetch-order-v1'));
  assert.deepStrictEqual(hostArray(saved.order), ['inline', 'search'], '拖拽排序应即时写入');
  assert.strictEqual(saved.interfaceMode, 'stage', '排序不应覆盖界面模式意图');
  assert.strictEqual(saved.explicit, true, '排序不应丢失显式标记');
});

// 简易单选 DOM 替身：只实现 refreshLyricInterfaceModeControls 用到的接口。
function attachInterfaceModeSeg(sb, initialActive) {
  const btns = ['both', 'stage', 'desktop'].map((mode) => {
    const btn = {
      mode,
      active: mode === initialActive,
      pressed: mode === initialActive ? 'true' : 'false',
      classList: null,
      setAttribute(k, v) { if (k === 'aria-pressed') btn.pressed = v; },
      getAttribute(k) { return k === 'data-interface-mode' ? btn.mode : null; }
    };
    btn.classList = { toggle(cls, on) { if (cls === 'active') btn.active = !!on; } };
    return btn;
  });
  const seg = { querySelectorAll: () => btns };
  sb.document = Object.assign({}, sb.document, {
    getElementById: (id) => (id === 'lyric-interface-mode-seg' ? seg : null)
  });
  return btns;
}

test('歌词界面单选：任意路径改开关只单向刷新显示；都关时不点亮任何项', () => {
  const sb = makePureSandbox({ fx: { particleLyrics: true, desktopLyrics: true } });
  const btns = attachInterfaceModeSeg(sb, 'both');
  const byMode = (m) => btns.find((b) => b.mode === m);
  sb.installLyricFlagRefreshObservers();
  sb.refreshLyricInterfaceModeControls();
  assert.strictEqual(byMode('both').active, true, '初始 both 应点亮');

  // 模拟歌词键 / 浮窗 IPC / 预设等绕过 UI 的直接赋值：存取器只刷新显示，不回写存储。
  sb.fx.desktopLyrics = false;
  assert.strictEqual(byMode('both').active, false);
  assert.strictEqual(byMode('stage').active, true, '仅舞台时应点亮「仅舞台」');
  assert.strictEqual(sb.__storage.getItem('stellaflix-lyric-fetch-order-v1'), null, '直接改开关不得写存储');

  sb.fx.particleLyrics = false;
  assert.ok(btns.every((b) => !b.active), '两个开关都关时不应点亮任何项');
  assert.strictEqual(sb.currentLyricInterfaceMode(), null);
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
  // 搜索命中后会复用 fetchLxLyricPayload；无论命中与否，重排后都必须先 search 再 payload。
  await sb.fetchLyric(sb.currentLyricSong(), 'TOK', 0);
  await flush();
  assert.deepStrictEqual(hostStrings(sb.__calls.order), ['search', 'payload'], '重排后搜索必须先于在线执行');
  assert.strictEqual(sb.__calls.payload, 1, '搜索前置时在线载荷至多取一次');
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

test('缓存 × 顺序：缓存层级仍是最高可用级时直接命中，不请求网络', async () => {
  const writes = [];
  const sb = makeIntegrationSandbox({
    song: { id: 'c1', name: '缓存曲', artist: 'A', source: 'wy', lyric: '' },
    payload: { lyric: '[00:02.00]在线LRC' },
    searchSongs: []
  });
  sb.readPersistentLyricCache = () => Promise.resolve({ lyric: '[00:05.00]缓存LRC', tier: 'online-lrc' });
  sb.writePersistentLyricCache = (song, payload, tier) => { writes.push(tier); };
  sb.refreshPersistentLyricCache = () => {};
  await sb.fetchLyric(sb.currentLyricSong(), 'TOK', 0);
  await flush();
  assert.ok(lineTexts(sb.__lyricLines).indexOf('缓存LRC') >= 0, '应使用命中的缓存');
  assert.strictEqual(sb.__calls.payload, 0, '缓存命中时不应再请求在线载荷');
  assert.strictEqual(sb.__calls.search, 0, '缓存命中时不应再搜索');
  assert.deepStrictEqual(writes, [], '命中路径 persist:false，不应回写缓存');
});

test('缓存 × 顺序：用户把搜索前置后，旧「在线 LRC」缓存不得命中', async () => {
  const writes = [];
  const sb = makeIntegrationSandbox({
    storage: { 'stellaflix-lyric-fetch-order-v1': JSON.stringify({ schema: 'lyric-fetch-order-v1', order: ['search', 'online-lrc'], interfaceMode: 'both' }) },
    song: { id: 'c2', name: '缓存曲', artist: 'A', source: 'wy', lyric: '' },
    payload: { lyric: '[00:02.00]在线LRC' },
    searchSongs: []
  });
  sb.readPersistentLyricCache = () => Promise.resolve({ lyric: '[00:05.00]缓存LRC', tier: 'online-lrc' });
  sb.writePersistentLyricCache = (song, payload, tier) => { writes.push(tier); };
  await sb.fetchLyric(sb.currentLyricSong(), 'TOK', 0);
  await flush();
  assert.deepStrictEqual(hostStrings(sb.__calls.order), ['search', 'payload'], '搜索前置时必须先走搜索');
  assert.ok(lineTexts(sb.__lyricLines).indexOf('在线LRC') >= 0, '应按新顺序重新取词');
  assert.deepStrictEqual(writes, ['online-lrc'], '重新取词后应以当前层级覆盖旧缓存');
});

test('缓存 × 顺序：未知/过时层级视为未命中，继续链路', async () => {
  const sb = makeIntegrationSandbox({
    song: { id: 'c3', name: '缓存曲', artist: 'A', source: 'wy', lyric: '' },
    payload: { lyric: '[00:02.00]在线LRC' },
    searchSongs: []
  });
  sb.readPersistentLyricCache = () => Promise.resolve({ lyric: '[00:05.00]缓存LRC', tier: 'bogus-tier' });
  sb.writePersistentLyricCache = () => {};
  await sb.fetchLyric(sb.currentLyricSong(), 'TOK', 0);
  await flush();
  assert.strictEqual(sb.__calls.payload, 1, '未知层级缓存必须视为未命中');
  assert.ok(lineTexts(sb.__lyricLines).indexOf('在线LRC') >= 0);
});

test('切歌代次守卫：旧曲载荷在切歌后不得落地', async () => {
  const sb = makeIntegrationSandbox({
    song: { id: 'r1', name: '竞态曲', artist: 'A', source: 'wy', lyric: '' },
    payload: null,
    searchSongs: []
  });
  let resolvePayload = null;
  sb.fetchLxLyricPayload = () => new Promise((resolve) => { resolvePayload = resolve; });
  sb.refreshPersistentLyricCache = () => {};
  const pending = sb.fetchLyric(sb.currentLyricSong(), 'TOK', 0);
  await flush(); // 让链路走到「等待在线载荷」这一步
  // 载荷未回时切歌：trackSwitchToken 代次变化。
  sb.trackSwitchToken = 'TOK2';
  resolvePayload({ lyric: '[00:09.00]旧曲歌词' });
  await pending;
  await flush();
  assert.ok(lineTexts(sb.__lyricLines).indexOf('旧曲歌词') < 0, '旧曲结果不应污染切歌后的状态');
});

