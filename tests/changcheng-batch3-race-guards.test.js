'use strict';

/**
 * 「长城」Batch 3 竞态守卫回归（选源与分享页探测）。
 *
 * 覆盖三处已识别竞态：
 *  1. detail-source.playCandidate：CMS/Kazumi 两条异步解析分支此前无会话令牌，
 *     连点候选 A/B 时先发的慢请求会覆盖后一次选择。现在每次选源自增 pickSeq，
 *     过期回调整段丢弃。
 *  2. source-adapter.probeSharePageAndOpen：8s 分享页探测只有超时分支 abort，
 *     正常路径回调无条件起播；现在按 playbackSeq 判定失效（退出/换片后丢弃）。
 *  3. source-adapter-hls native fallback 分支未带 {seq}，tryNativeFallback 的
 *     失效守卫被跳过；现在与其它回退调用点一致携带 {seq}。
 *
 * 运行：node --test tests/changcheng-batch3-race-guards.test.js
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const VIDEO_DIR = path.join(__dirname, '..', 'public', 'video');
const readSrc = (name) => fs.readFileSync(path.join(VIDEO_DIR, name), 'utf8');

function deferred() {
  let res, rej;
  const p = new Promise((resolve, reject) => { res = resolve; rej = reject; });
  return { p, res, rej };
}

const flush = async (n) => { for (let i = 0; i < (n || 40); i++) await Promise.resolve(); };

// ================================================================ 1. detail-source

function loadDetailSource(deps) {
  const doc = { createElement: () => ({ style: {}, appendChild() {}, setAttribute() {} }), addEventListener() {}, removeEventListener() {} };
  const sf = Object.assign({
    detail: {
      toast: deps.toast || (() => {}),
      classifyCandidateEmbed: () => false,
      isKazumiView: (v) => !!(v && v.isKazumi),
    },
    model: { canonicalTrackKey: () => null },
    online: { playEpisode: deps.playEpisode },
    sources: deps.sources,
    kazumi: deps.kazumi,
  }, deps.sfvExtra || {});
  const sandbox = {
    console, Promise, Date, Math, JSON, RegExp, String, Number, Object, Array, Error,
    Set, Map, document: doc,
    setTimeout: (fn) => { const t = setTimeout(fn); if (t && t.unref) t.unref(); return t; },
    clearTimeout,
    StellaflixVideo: sf,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  sf.detailSource = undefined;
  vm.runInContext(readSrc('detail-source.js'), sandbox, { filename: 'detail-source.js' });
  return { ds: sf.detailSource, sf, sandbox };
}

const cmsCand = (sourceId, vodId, name) => ({
  id: 'cms:' + sourceId + ':' + vodId,
  kind: 'cms',
  label: name,
  title: name,
  _ref: { sourceId, vodId, sourceName: name },
});
const kzCand = (ruleName, src) => ({
  id: 'kz:' + ruleName + ':' + src,
  kind: 'kazumi',
  label: ruleName,
  title: ruleName,
  _ref: { ruleName, src },
});

const onePlay = (from, url) => ({ from: from || '线路1', episodes: [{ name: '第1集', url: url || 'http://cdn.example.com/1.mp4', index: 0 }] });

test('1A CMS 连点 A/B：先发的慢请求不得覆盖后一次选择', async () => {
  const pending = {};
  const played = [];
  const view = { key: 'v1', title: '测试片' };
  const { ds } = loadDetailSource({
    playEpisode: (v, ep, play) => played.push(v.key + '|' + (play && play.from)),
    sources: {
      detail: (sourceId) => {
        if (!pending[sourceId]) pending[sourceId] = deferred();
        return pending[sourceId].p;
      },
    },
  });

  ds.playCandidate(cmsCand('s1', '1', '源A'), view, null);
  ds.playCandidate(cmsCand('s2', '2', '源B'), view, null);

  // B 先回来：只有 B 应起播
  pending.s2.res({ ok: true, plays: [onePlay('B线路')] });
  await flush();
  assert.strictEqual(played.length, 1, '只应起播一次');
  assert.strictEqual(played[0], 's2:2|B线路', '后一次选择应优先起播');

  // A 后回来：必须整段丢弃，不得再播 A、也不得覆盖 B
  pending.s1.res({ ok: true, plays: [onePlay('A线路')] });
  await flush();
  assert.deepStrictEqual(played, ['s2:2|B线路'], '过期的 A 回调不得起播（Batch 3 竞态）');
});

test('1B Kazumi 连点 A/B：过期分支同样丢弃', async () => {
  const pending = {};
  const played = [];
  const view = { key: 'v2', title: '测试片', isKazumi: false };
  const { ds } = loadDetailSource({
    playEpisode: (v) => played.push(v.key),
    kazumi: {
      getChapters: (ruleName) => {
        if (!pending[ruleName]) pending[ruleName] = deferred();
        return pending[ruleName].p;
      },
    },
  });

  ds.playCandidate(kzCand('ruleA', 'a'), view, null);
  ds.playCandidate(kzCand('ruleB', 'b'), view, null);

  pending.ruleB.res({ plays: [onePlay('B规则', 'http://cdn.example.com/b.m3u8')] });
  await flush();
  assert.deepStrictEqual(played, ['kazumi:ruleB:b'], '后一次 Kazumi 选择应起播');

  pending.ruleA.res({ plays: [onePlay('A规则', 'http://cdn.example.com/a.m3u8')] });
  await flush();
  assert.deepStrictEqual(played, ['kazumi:ruleB:b'], '过期的 Kazumi 回调不得起播');
});

test('1C 单次选源正常路径不回归（守卫不误伤）', async () => {
  const played = [];
  const view = { key: 'v3', title: '测试片' };
  const d = deferred();
  const { ds } = loadDetailSource({
    playEpisode: (v) => played.push(v.key),
    sources: { detail: () => d.p },
  });

  ds.playCandidate(cmsCand('s1', '9', '源A'), view, null);
  d.res({ ok: true, plays: [onePlay('唯一线路')] });
  await flush();
  assert.deepStrictEqual(played, ['s1:9'], '单次选源应照常起播');
});

test('1D 过期选择的失败回调不弹错误提示（避免误导）', async () => {
  const toasts = [];
  const view = { key: 'v4', title: '测试片' };
  const pending = {};
  const { ds } = loadDetailSource({
    toast: (m) => toasts.push(m),
    playEpisode: () => {},
    sources: {
      detail: (sourceId) => {
        if (!pending[sourceId]) pending[sourceId] = deferred();
        return pending[sourceId].p;
      },
    },
  });

  ds.playCandidate(cmsCand('s1', '1', '源A'), view, null);
  ds.playCandidate(cmsCand('s2', '2', '源B'), view, null);
  pending.s1.rej(new Error('boom')); // 只有先发的 A 失败，且已被 B 取代
  await flush();
  assert.strictEqual(toasts.filter((m) => /失败/.test(m)).length, 0,
    '已被取代的选择失败不得弹提示');
});

// ================================================================ 2. probeSharePageAndOpen

function makeAdapterSandbox(opts) {
  const listeners = {};
  const sandbox = Object.assign({
    console: { log() {}, warn() {}, error() {}, info() {} },
    Promise, Date, Math, JSON, RegExp, String, Number, Object, Array, Error, URL, TextDecoder,
    encodeURIComponent, decodeURIComponent,
    setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); if (t && t.unref) t.unref(); return t; },
    clearTimeout: (id) => clearTimeout(id),
    location: { href: 'http://localhost:3000/', origin: 'http://localhost:3000' },
    document: undefined,
    fetch: opts.fetch,
    StellaflixVideo: opts.sfv,
  }, opts.extra || {});
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(readSrc('source-adapter-core.js'), sandbox, { filename: 'source-adapter-core.js' });
  vm.runInContext(readSrc('source-adapter.js'), sandbox, { filename: 'source-adapter.js' });
  return sandbox;
}

const htmlResponse = (html, contentType) => ({
  headers: { get: () => contentType || 'text/html; charset=utf-8' },
  body: {
    getReader: () => {
      const bytes = new TextEncoder().encode(html);
      let done = false;
      return {
        read: () => Promise.resolve(done ? { done: true } : (done = true, { done: false, value: bytes })),
        cancel: () => Promise.resolve(),
      };
    },
    cancel: () => Promise.resolve(),
  },
});

function makePlayer(seqRef, calls) {
  const videoEl = { src: '', load() {}, play: () => Promise.reject(new Error('no')) };
  return {
    prepareForPlay(id, title) { seqRef.v += 1; calls.push(['prepareForPlay', id]); },
    setCurrentUrl() {},
    openUrl(url, o) { calls.push(['openUrl', url]); },
    getVideoEl() { return videoEl; },
    getPlaybackSeq() { return seqRef.v; },
    isStaleSeq(s) { return s !== seqRef.v; },
  };
}

test('2A 分享页探测正常命中：解析出真实流并起播（行为不回归）', async () => {
  const calls = [];
  const seqRef = { v: 1 };
  let attachHls = null;
  const sandbox = makeAdapterSandbox({
    fetch: () => Promise.resolve(htmlResponse('<script>var main = "/real/index.m3u8?sign=abc"</script>')),
    sfv: {
      player: makePlayer(seqRef, calls),
      online: { toast() {} },
      sourceAdapterHls: { attachHls: (el, url) => { attachHls = url; return Promise.resolve(true); }, destroy() {} },
      sourceAdapterDiag: { showDiagnosticOverlay() {} },
    },
  });
  const SFV = sandbox.StellaflixVideo;
  const ret = SFV.source.open({ url: 'http://elsewhere.example.com/share/hash123', title: 'T', id: 'cms:1:9:0' });
  assert.ok(ret && typeof ret.then === 'function', 'unknown-extension 应返回探测 Promise');
  await ret;
  assert.strictEqual(attachHls, 'http://elsewhere.example.com/real/index.m3u8?sign=abc',
    '命中分享页应解析出真实流并交给 HLS');
  assert.strictEqual(calls.filter((c) => c[0] === 'openUrl').length, 0, '命中后不应回落 openUrl');
});

test('2B 探测期间退出/换片：回调到达时不得再点亮播放器或起播', async () => {
  const calls = [];
  const seqRef = { v: 1 };
  const d = deferred();
  let attachHls = 0;
  const sandbox = makeAdapterSandbox({
    fetch: () => d.p,
    sfv: {
      player: makePlayer(seqRef, calls),
      online: { toast() {} },
      sourceAdapterHls: { attachHls: () => { attachHls += 1; return Promise.resolve(true); }, destroy() {} },
      sourceAdapterDiag: { showDiagnosticOverlay() {} },
    },
  });
  const SFV = sandbox.StellaflixVideo;
  const ret = SFV.source.open({ url: 'http://elsewhere.example.com/share/hash123', title: 'T', id: 'cms:1:9:0' });

  seqRef.v += 1; // 模拟用户退出播放器 / 切换片源
  d.res(htmlResponse('<script>var main = "/real/index.m3u8?sign=abc"</script>'));
  const out = await ret;

  assert.strictEqual(out, false, '失效探测应放弃起播');
  assert.strictEqual(attachHls, 0, '失效后不得再走 HLS 起播');
  assert.strictEqual(calls.filter((c) => c[0] === 'openUrl').length, 0, '失效后不得回落 openUrl');
  assert.strictEqual(calls.filter((c) => c[0] === 'prepareForPlay').length, 1,
    '只应保留探测前的那次 prepareForPlay');
});

test('2C 探测被中断后到达的回调不得起播', async () => {
  const calls = [];
  const seqRef = { v: 1 };
  const d = deferred();
  const sandbox = makeAdapterSandbox({
    fetch: () => d.p,
    sfv: {
      player: makePlayer(seqRef, calls),
      online: { toast() {} },
      sourceAdapterHls: { attachHls: () => Promise.resolve(true), destroy() {} },
      sourceAdapterDiag: { showDiagnosticOverlay() {} },
    },
  });
  const SFV = sandbox.StellaflixVideo;
  const ret = SFV.source.open({ url: 'http://elsewhere.example.com/share/hash123', title: 'T', id: 'cms:1:9:0' });
  seqRef.v += 1;
  d.rej(new Error('aborted'));
  const out = await ret;
  assert.strictEqual(out, false, '中断后到达的结果必须被丢弃');
  assert.strictEqual(calls.filter((c) => c[0] === 'openUrl').length, 0);
});

test('2D 非 HTML 直链（无需再解析）：正常回落 openUrl 不回归', async () => {
  const calls = [];
  const seqRef = { v: 1 };
  const sandbox = makeAdapterSandbox({
    fetch: () => Promise.resolve({
      headers: { get: () => 'video/mp2t' },
      body: { cancel: () => Promise.resolve() },
    }),
    sfv: {
      player: makePlayer(seqRef, calls),
      online: { toast() {} },
      sourceAdapterHls: { attachHls: () => Promise.resolve(true), destroy() {} },
      sourceAdapterDiag: { showDiagnosticOverlay() {} },
    },
  });
  const SFV = sandbox.StellaflixVideo;
  await SFV.source.open({ url: 'http://elsewhere.example.com/share/hash123', title: 'T', id: 'cms:1:9:0' });
  assert.deepStrictEqual(calls.filter((c) => c[0] === 'openUrl').map((c) => c[1]),
    ['/api/proxy?url=' + encodeURIComponent('http://elsewhere.example.com/share/hash123')],
    '非 HTML 应按原直链（跨域走代理）回落');
});

// ================================================================ 3. hls native fallback {seq}

function loadHlsSandbox(isStaleSeq, fallbackImpl) {
  const calls = [];
  const seqRef = { v: 11 };
  let fallbackOpts = null;
  const sf = {
    sourceAdapterCore: undefined,
    player: {
      getPlaybackSeq: () => seqRef.v,
      isStaleSeq: (s) => isStaleSeq(s, seqRef.v),
    },
    source: undefined,
    sourceAdapterHls: undefined,
    sourceAdapterDiag: { showDiagnosticOverlay() {} },
    online: { toast() {} },
  };
  const videoEl = {
    src: '', paused: true,
    addEventListener() {}, removeEventListener() {}, load() {}, play: () => Promise.reject(new Error('no')),
  };
  const sandbox = {
    console: { log() {}, warn() {}, error() {}, info() {} },
    Promise, Date, Math, JSON, RegExp, String, Number, Object, Array, Error, URL,
    encodeURIComponent, decodeURIComponent,
    location: { href: 'http://localhost:3000/', origin: 'http://localhost:3000' },
    Hls: { isSupported: () => false },
    StellaflixVideo: sf,
    setTimeout: (fn) => { const t = setTimeout(fn); if (t && t.unref) t.unref(); return t; },
    clearTimeout,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(readSrc('source-adapter-core.js'), sandbox, { filename: 'source-adapter-core.js' });
  vm.runInContext(readSrc('source-adapter.js'), sandbox, { filename: 'source-adapter.js' });
  // hls 子系统在加载期捕获 tryNativeFallback，故必须在加载它之前注入实现。
  sandbox.StellaflixVideo.source.tryNativeFallback = fallbackImpl || function (el, url, o) {
    fallbackOpts = o;
    calls.push(['fallback', url]);
    return Promise.resolve(true);
  };
  sf.sourceAdapterHls = undefined;
  vm.runInContext(readSrc('source-adapter-hls.js'), sandbox, { filename: 'source-adapter-hls.js' });
  return { sandbox, sf, videoEl, seqRef, getFallbackOpts: () => fallbackOpts, calls };
}

test('3A native fallback 分支必须把 {seq} 传给 tryNativeFallback', async () => {
  const env = loadHlsSandbox(() => false);
  const opts = { id: 'x', onError() {} };
  const r = await env.sf.sourceAdapterHls.attachHls(env.videoEl, 'https://cdn.example.com/a.m3u8', opts);
  assert.strictEqual(r, true, 'hls.js 不支持时应回退原生');
  assert.ok(env.getFallbackOpts(), '应调用原生回退');
  assert.strictEqual(typeof env.getFallbackOpts().seq, 'number', '回退参数须携带 seq');
  assert.strictEqual(env.getFallbackOpts().seq, env.seqRef.v, 'seq 应为当前播放会话序号');
});

test('3B seq 已失效时 native fallback 不得触碰 videoEl', async () => {
  let staleCalls = 0;
  // 第一次判定（loadHlsLib 后的现存守卫）放行；随后的回退内判定视为失效，
  // 模拟「挂载检查通过后会话才被取代」的时序。
  const env = loadHlsSandbox(() => { staleCalls += 1; return staleCalls > 1; }, function (el, url, o) {
    // 复用真实实现语义：带 seq 且已失效则放弃；缺 seq（旧行为）会落到设置 src
    if (typeof o.seq === 'number' && env.sf.player.isStaleSeq(o.seq)) return Promise.resolve(false);
    el.src = url;
    return Promise.resolve(true);
  });
  const r = await env.sf.sourceAdapterHls.attachHls(env.videoEl, 'https://cdn.example.com/a.m3u8', { onError() {} });
  assert.strictEqual(r, false, '失效会话的回退必须放弃');
  assert.strictEqual(env.videoEl.src, '', '失效时不得设置 videoEl.src（防止退出后后台起播）');
});
