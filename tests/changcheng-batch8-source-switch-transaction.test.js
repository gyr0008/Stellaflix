'use strict';

/**
 * 「长城」Batch 8 片源切换事务与回退回归。
 *
 * 覆盖：
 *  1. source-adapter-core.isSupportedPlayUrl：scheme 门闸纯判定（http(s)/协议相对放行，其余拒绝）。
 *  2. 编排器 doPlay 入口 scheme 门闸：非 http(s) 目标不得触碰 source.open/player.openUrl，
 *     并落 failPlaybackSwitch（切换失败信号）。
 *  3. 热切换事务：起播成功才确认 currentKey；异步 open 失败回滚高亮到切换前源。
 *     首次选源不再提前写高亮（解析成功并起播前不得改 currentKey）。
 *  4. 重试计数：某源在途时重试且重试仍失败，仍须触发自带源兜底（旧按次数计数永不触发）。
 *  5. 分享页探测 8s 超时：不得把原分享页 URL 直喂播放器（N2「HTML 不入播放器」收口）。
 *
 * 运行：node --test tests/changcheng-batch8-source-switch-transaction.test.js
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('path');
const vm = require('node:vm');

const VIDEO_DIR = path.join(__dirname, '..', 'public', 'video');
const readSrc = (name) => fs.readFileSync(path.join(VIDEO_DIR, name), 'utf8');

function deferred() {
  let res, rej;
  const p = new Promise((resolve, reject) => { res = resolve; rej = reject; });
  return { p, res, rej };
}

const flush = async (n) => { for (let i = 0; i < (n || 40); i++) await Promise.resolve(); };

// ============================================================ 1. 协议门闸纯判定

function loadCore() {
  const sandbox = {
    console, Promise, Date, Math, JSON, RegExp, String, Number, Object, Array, Error,
    encodeURIComponent, decodeURIComponent,
    location: { href: 'http://localhost:3000/', origin: 'http://localhost:3000' },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(readSrc('source-adapter-core.js'), sandbox, { filename: 'source-adapter-core.js' });
  return sandbox.StellaflixVideo.sourceAdapterCore;
}

test('1 scheme 门闸：http(s) 与协议相对放行，data/javascript/blob/ftp/空值拒绝', () => {
  const core = loadCore();
  assert.strictEqual(typeof core.isSupportedPlayUrl, 'function', 'core 应暴露 isSupportedPlayUrl');
  ['http://cdn.example.com/a.m3u8', 'https://cdn.example.com/a.mp4?x=1', '//cdn.example.com/a.mp4', '/vod/1.m3u8']
    .forEach((u) => assert.strictEqual(core.isSupportedPlayUrl(u), true, '应放行：' + u));
  ['data:text/html,<html></html>', 'javascript:alert(1)', 'blob:http://x/y', 'ftp://host/a.mp4',
   'magnet:?xt=urn:btih:x', '', '   ', null, undefined]
    .forEach((u) => assert.strictEqual(core.isSupportedPlayUrl(u), false, '应拒绝：' + String(u)));
});

// ============================================================ 2/3. 编排器 + detail-source 集成

function loadIntegration(opts) {
  opts = opts || {};
  const toasts = [];
  const opened = [];
  const fails = [];
  const confirmed = [];
  const sandbox = {
    console: { log() {}, warn() {}, error() {}, info() {} },
    Promise, Date, Math, JSON, RegExp, String, Number, Object, Array, Error, Set, Map,
    setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); if (t && t.unref) t.unref(); return t; },
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    encodeURIComponent, decodeURIComponent,
    document: { getElementById: () => null, body: {}, addEventListener() {}, removeEventListener() {} },
    addEventListener() {}, removeEventListener() {},
    StellaflixVideo: {
      detail: {
        toast: (m) => toasts.push(String(m)),
        classifyCandidateEmbed: () => false,
        isKazumiView: (v) => !!(v && v.isKazumi),
      },
      model: { canonicalTrackKey: () => null },
      watchHistory: { update() {} },
      sources: opts.sources,
      kazumi: opts.kazumi,
      player: {
        isOpen: () => true,
        getVideoEl: () => null,
        setMeta() {}, setPlaylist() {}, setPlayEpisodeAt() {}, setRoads() {}, setPlayNext() {},
        openUrl: (url) => { opened.push(url); },
        prepareForPlay() {}, setCurrentUrl() {}, hideOverlay() {},
        getPlaybackSeq: () => 1, isStaleSeq: () => false,
      },
      source: {
        open: (meta) => { opened.push(meta.url); return opts.openResult !== undefined ? opts.openResult : true; },
        setMediaHeaders() {},
      },
    },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(readSrc('play-orchestrator.js'), sandbox, { filename: 'play-orchestrator.js' });
  const SFV = sandbox.StellaflixVideo;
  SFV.detailSource = undefined; // 幂等守卫清除
  vm.runInContext(readSrc('detail-source.js'), sandbox, { filename: 'detail-source.js' });
  // online.playEpisode 薄委托到编排器（与 online-actions 一致）
  SFV.online = { playEpisode: (v, ep, play, o) => SFV.playOrchestrator.play(v, ep, play, o), toast: (m) => toasts.push(String(m)) };
  //  spying：确认/失败信号
  const ds = SFV.detailSource;
  const rawConfirm = ds.confirmPlaybackSwitch;
  const rawFail = ds.failPlaybackSwitch;
  ds.confirmPlaybackSwitch = function () { confirmed.push(ds.getPlaybackSession() && ds.getPlaybackSession().currentKey); rawConfirm(); };
  ds.failPlaybackSwitch = function (msg) { fails.push(String(msg)); rawFail(msg); };
  SFV.playOrchestrator.init({
    toast: (m) => toasts.push(String(m)),
    recordMeta() {}, recordHistory() {}, resolvePic: () => '', captureReturn() {}, close() {},
  });
  return { SFV, ds, toasts, opened, fails, confirmed, sandbox };
}

const cmsCand = (sourceId, vodId, name) => ({
  id: 'cms:' + sourceId + ':' + vodId,
  kind: 'cms',
  label: name,
  title: name,
  _ref: { sourceId, vodId, sourceName: name },
});

const onePlay = (from, url) => ({
  from: from || '线路1',
  episodes: [{ name: '第1集', url: url || 'https://cdn.example.com/1.m3u8', index: 0 }],
});

test('2 doPlay 入口 scheme 门闸：非 http(s) 目标不触碰 source.open，并落失败信号', () => {
  const env = loadIntegration({});
  const view = { key: 'k1', title: '测试片', source: { id: 'cms:1', name: '源1' }, vodId: '1' };
  env.ds.beginPlaybackSession(view, [], 'cms:1:1');
  env.SFV.playOrchestrator.play(view, { url: 'data:text/html,<html></html>', index: 0, name: '第1集' }, null);
  assert.strictEqual(env.opened.length, 0, 'data: 地址绝不得进入 source.open/openUrl');
  assert.ok(env.fails.length >= 1, '应落 failPlaybackSwitch');
  assert.ok(env.toasts.some((t) => /协议不受支持/.test(t)), '应给出协议不支持提示');
  assert.strictEqual(env.ds.getPlaybackSession().currentKey, 'cms:1:1', '失败后应保持在原源');

  env.SFV.playOrchestrator.play(view, { url: 'javascript:alert(1)', index: 0, name: '第1集' }, null);
  assert.strictEqual(env.opened.length, 0, 'javascript: 地址同样拒绝');
});

test('2B 普通 http 直链不受门闸影响', () => {
  const env = loadIntegration({ openResult: true });
  const view = { key: 'k2', title: '测试片', source: { id: 'cms:1', name: '源1' }, vodId: '1' };
  env.SFV.playOrchestrator.play(view, { url: 'https://cdn.example.com/v.m3u8', index: 0, name: '第1集' }, null);
  assert.deepStrictEqual(env.opened, ['https://cdn.example.com/v.m3u8']);
});

test('3A 热切换异步起播失败：回滚高亮到切换前源', async () => {
  const detailD = deferred();
  const env = loadIntegration({
    openResult: Promise.resolve(false),
    sources: { detail: () => detailD.p },
  });
  const view = { key: 'k3', title: '测试片' };
  const candA = cmsCand('s1', '1', '源A');
  const candB = cmsCand('s2', '2', '源B');
  env.ds.beginPlaybackSession(view, [candA], env.ds.candKeyOf(candA));

  env.ds.switchPlaybackSource(candB);
  detailD.res({ ok: true, plays: [onePlay('B线路')] });
  await flush();

  const sess = env.ds.getPlaybackSession();
  assert.strictEqual(sess.currentKey, env.ds.candKeyOf(candA), '起播失败必须回滚到切换前源');
  assert.strictEqual(sess.switching, false, '失败后切换锁必须释放');
  assert.ok(env.toasts.some((t) => /切换片源失败|无法起播/.test(t)), '应给出失败提示');
});

test('3B 热切换起播成功：确认写入新源', async () => {
  const detailD = deferred();
  const env = loadIntegration({
    openResult: true,
    sources: { detail: () => detailD.p },
  });
  const view = { key: 'k4', title: '测试片' };
  const candA = cmsCand('s1', '1', '源A');
  const candB = cmsCand('s2', '2', '源B');
  env.ds.beginPlaybackSession(view, [candA], env.ds.candKeyOf(candA));

  env.ds.switchPlaybackSource(candB);
  detailD.res({ ok: true, plays: [onePlay('B线路')] });
  await flush();

  const sess = env.ds.getPlaybackSession();
  assert.strictEqual(sess.currentKey, env.ds.candKeyOf(candB), '起播成功后应确认新源');
  assert.strictEqual(sess.switching, false);
});

test('3C 首次选源：解析期间不得提前写高亮；起播失败保持原源', async () => {
  const detailD = deferred();
  const env = loadIntegration({
    openResult: Promise.resolve(false),
    sources: { detail: () => detailD.p },
  });
  const view = { key: 'k5', title: '测试片' };
  const candA = cmsCand('s1', '1', '源A');
  const candB = cmsCand('s2', '2', '源B');
  env.ds.beginPlaybackSession(view, [candA], env.ds.candKeyOf(candA));

  env.ds.playCandidate(candB, view, null);
  assert.strictEqual(env.ds.getPlaybackSession().currentKey, env.ds.candKeyOf(candA),
    '解析期间不得提前把高亮写到未起播的源上（Batch 8 修复点）');
  detailD.res({ ok: true, plays: [onePlay('B线路')] });
  await flush();
  assert.strictEqual(env.ds.getPlaybackSession().currentKey, env.ds.candKeyOf(candA),
    '起播失败应保持原源');
});

test('3E 首次选非 BT 源前关闭全局 BT 播放层（边看边删，与 switchPlaybackSource 对齐）', async () => {
  const detailD = deferred();
  const env = loadIntegration({ sources: { detail: () => detailD.p } });
  let closed = 0;
  env.SFV.globalPlayer = { close() { closed += 1; } };
  const view = { key: 'k6', title: '测试片' };
  env.ds.playCandidate(cmsCand('s1', '1', '源A'), view, null);
  assert.strictEqual(closed, 1, '首次选非 BT 源必须触发 globalPlayer.close');
  detailD.res({ ok: true, plays: [onePlay('A线路')] });
  await flush();
});

test('3D 首次选源起播成功：确认写入候选源', async () => {
  const detailD = deferred();
  const env = loadIntegration({
    openResult: true,
    sources: { detail: () => detailD.p },
  });
  const view = { key: 'k6', title: '测试片' };
  const candB = cmsCand('s2', '2', '源B');
  env.ds.beginPlaybackSession(view, [], null);

  env.ds.playCandidate(candB, view, null);
  detailD.res({ ok: true, plays: [onePlay('B线路')] });
  await flush();
  assert.strictEqual(env.ds.getPlaybackSession().currentKey, env.ds.candKeyOf(candB));
});

// ============================================================ 4. 重试计数与自带源兜底

function loadRetryStack(opts) {
  opts = opts || {};
  const played = [];
  const toasts = [];
  const calls = [];
  const search = (kw, o) => {
    const entry = { id: o.sources[0].id, kw, d: deferred() };
    calls.push(entry);
    return entry.d.p;
  };
  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    Promise, Date, Math, JSON, RegExp, String, Number, Object, Array, Error, Set, Map,
    setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); if (t && t.unref) t.unref(); return t; },
    clearTimeout,
    setInterval: () => 0, clearInterval: () => {},
    encodeURIComponent, decodeURIComponent,
    document: { createElement: () => ({ style: {}, appendChild() {}, setAttribute() {} }), addEventListener() {}, removeEventListener() {} },
    StellaflixVideo: {
      detail: { toast: (m) => toasts.push(String(m)), classifyCandidateEmbed: () => false, isKazumiView: (v) => !!(v && v.isKazumi) },
      model: { canonicalTrackKey: () => null },
      watchHistory: { update() {} },
      kazumi: { getEnabledSearchRules: () => [], searchRule: async () => ({ items: [] }) },
      online: { playEpisode: (v) => played.push(v.key) },
      sources: {
        getEnabledSources: () => [{ id: 's1', name: '源A' }, { id: 's2', name: '源B' }],
        search,
        detail: opts.detail || (async () => ({ ok: true, plays: [onePlay('自带源')] })),
      },
    },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(readSrc('detail-source.js'), sandbox, { filename: 'detail-source.js' });
  return { ds: sandbox.StellaflixVideo.detailSource, calls, played, toasts };
}

test('4 在途源重试仍失败：仍须触发自带源兜底（旧按次数计数永不触发）', async () => {
  const env = loadRetryStack({});
  const view = { key: 'v1', title: '测试片', source: { id: 'own', name: '自带源' }, vodId: '1' };
  env.ds.onPlayClick(view, null);

  const s1First = env.calls.filter((c) => c.id === 's1')[0];
  const s2First = env.calls.filter((c) => c.id === 's2')[0];
  s2First.d.res({ items: [], errors: [] }); // s2 先失败落账
  await flush();

  // s1 仍在途时重试 s1：bump 代次，旧回调即将 stale
  await env.ds.retrySource('cms:s1');
  const s1Retry = env.calls.filter((c) => c.id === 's1')[1];
  assert.ok(s1Retry, '应发起 s1 重查');

  s1First.d.res({ items: [], errors: [] }); // 旧回调 stale，丢弃
  await flush();
  s1Retry.d.res({ items: [], errors: [] }); // 重查也失败 → 该源落账
  await flush();

  assert.strictEqual(env.played.length, 1, '全部源落账且无命中时必须回退自带源');
  const sess = env.ds.getPlaybackSession();
  assert.ok(sess && sess.currentKey && sess.currentKey.indexOf('own') >= 0,
    '应起播自带源，实际：' + (sess && sess.currentKey));
});

test('4B 整轮无结果只自动回退一次，重试不重复触发', async () => {
  const env = loadRetryStack({});
  const view = { key: 'v2', title: '测试片', source: { id: 'own', name: '自带源' }, vodId: '1' };
  env.ds.onPlayClick(view, null);
  env.calls.forEach((c) => c.d.res({ items: [], errors: [] }));
  await flush();
  assert.strictEqual(env.played.length, 1, '首轮结束应回退一次');

  await env.ds.retrySource('cms:s1');
  env.calls.filter((c) => c.id === 's1').slice(1)[0].d.res({ items: [], errors: [] });
  await flush();
  assert.strictEqual(env.played.length, 1, '同轮重试不得重复自动回退');
});

// ============================================================ 5. 分享页探测超时

function loadProbeSandbox(fetchImpl) {
  const calls = [];
  let probeTimer = null;
  const seqRef = { v: 1 };
  class FakeAbortController {
    constructor() { this.signal = {}; }
    abort() {}
  }
  const sandbox = {
    console: { log() {}, warn() {}, error() {}, info() {} },
    Promise, Date, Math, JSON, RegExp, String, Number, Object, Array, Error, URL, TextDecoder,
    encodeURIComponent, decodeURIComponent,
    AbortController: FakeAbortController,
    location: { href: 'http://localhost:3000/', origin: 'http://localhost:3000' },
    document: undefined,
    fetch: fetchImpl,
    setTimeout: (fn, ms) => { if (ms === 8000) probeTimer = fn; return 1; },
    clearTimeout: () => {},
    StellaflixVideo: {
      player: {
        prepareForPlay() { calls.push(['prepareForPlay']); },
        setCurrentUrl() {},
        openUrl(url) { calls.push(['openUrl', url]); },
        hideOverlay() { calls.push(['hideOverlay']); },
        getVideoEl() { return { src: '', load() {}, play: () => Promise.reject(new Error('no')) }; },
        getPlaybackSeq: () => seqRef.v,
        isStaleSeq: (s) => s !== seqRef.v,
      },
      online: { toast() { calls.push(['toast']); } },
      sourceAdapterHls: { attachHls: () => Promise.resolve(true), destroy() {} },
      sourceAdapterDiag: { showDiagnosticOverlay() {} },
    },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(readSrc('source-adapter-core.js'), sandbox, { filename: 'source-adapter-core.js' });
  vm.runInContext(readSrc('source-adapter.js'), sandbox, { filename: 'source-adapter.js' });
  vm.runInContext(readSrc('play-orchestrator.js'), sandbox, { filename: 'play-orchestrator.js' });
  return {
    SFV: sandbox.StellaflixVideo,
    calls,
    fireProbeTimeout: () => { if (probeTimer) probeTimer(); },
  };
}

test('5 分享页探测 8s 超时：不得把原分享页 URL 直喂播放器', async () => {
  const env = loadProbeSandbox(() => new Promise(() => {})); // 探测悬挂，只能走超时
  const ret = env.SFV.source.open({ url: 'http://elsewhere.example.com/share/hash123', title: 'T', id: 'cms:1:9:0' });
  await flush(4);
  env.fireProbeTimeout();
  const out = await ret;

  assert.strictEqual(out, false, '超时须放弃起播');
  assert.strictEqual(env.calls.filter((c) => c[0] === 'openUrl').length, 0,
    '超时后绝不得回落 openUrl 直喂分享页 HTML');
});

// -------- reviewer 返修回归：P1 旧切换被新播放意图取代 / P2 失败形态 --------

test('3E 旧切换被新播放意图取代：不得起播、不改写 currentKey（P1）', async () => {
  const detailD = deferred();
  const env = loadIntegration({
    openResult: true,
    sources: { detail: () => detailD.p },
  });
  const view = { key: 'k7', title: '测试片' };
  const candA = cmsCand('s1', '1', '源A');
  const candB = cmsCand('s2', '2', '源B');
  env.ds.beginPlaybackSession(view, [candA], env.ds.candKeyOf(candA));

  env.ds.switchPlaybackSource(candB); // 挂起，detail 未回
  // 新播放意图：smartResumePlay 递增 playIntentSeq（此处无可用源，仅代次生效）
  env.SFV.sources.getEnabledSources = () => [];
  env.ds.smartResumePlay({ title: '另一部片' });
  await flush(4);

  detailD.res({ ok: true, plays: [onePlay('B线路')] }); // 旧切换的迟到回调
  await flush();

  const sess = env.ds.getPlaybackSession();
  assert.strictEqual(sess.currentKey, env.ds.candKeyOf(candA), '旧切换不得改写高亮');
  assert.strictEqual(env.opened.length, 0, '旧切换不得起播（source.open 未被调用）');
  assert.strictEqual(env.confirmed.length, 0, '旧切换不得触发确认');
});

test('6 分享页探测超时：收起播放器遮罩且只提示一次（P2）', async () => {
  const env = loadProbeSandbox(() => new Promise(() => {})); // 探测悬挂，只能走超时
  env.SFV.playOrchestrator.init({
    toast: (m) => env.calls.push(['toast', String(m)]),
    recordMeta() {}, recordHistory() {}, resolvePic: () => '', captureReturn() {}, close() {},
  });
  const view = { key: 'k9', title: '测试片', source: { id: 'cms:1', name: '源1' }, vodId: '1' };
  env.SFV.playOrchestrator.play(view,
    { url: 'http://elsewhere.example.com/share/hash1', index: 0, name: '第1集' }, null);
  await flush(4);
  env.fireProbeTimeout();
  await flush(20);

  assert.strictEqual(env.calls.filter((c) => c[0] === 'hideOverlay').length, 1,
    '失败时必须收起 prepareForPlay 点亮的空遮罩一次');
  const toasts = env.calls.filter((c) => c[0] === 'toast').map((c) => c[1] || '');
  assert.strictEqual(toasts.filter((t) => /该源无法起播/.test(t)).length, 1,
    '失败提示必须去重为一条');
  assert.strictEqual(toasts.filter((t) => /探测超时/.test(t)).length, 0,
    '适配层不得再重复提示探测超时');
  assert.strictEqual(env.calls.filter((c) => Array.isArray(c) && c[0] === 'openUrl').length, 0);
});
