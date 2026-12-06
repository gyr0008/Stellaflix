'use strict';
/**
 * tests/quality-candidate-enrich.test.js — 候选质量证据合并契约测（方向 A · Batch A3）
 * ----------------------------------------------------------------------------
 * 覆盖计划 Batch A3 完成标准：
 *   1. enrichCandidate 纯函数：ProbeEvidence / manifest 合并为面板用质量字段；
 *      原始候选不被改写（深冻结夹具 + 键存在性断言）；
 *   2. 证据优先级 probe > manifest > text，confidence 与分数融合符合 A1 口径；
 *   3. 会话 stale 守卫：探测返回晚于候选版本（同候选重复入队 / reset）时整条丢弃；
 *   4. 会话只探测 http(s) 直链、每轮 limit K、apply 显式回填、onError 失败降级。
 *
 * 手法：node:test + node:vm 先载入 quality-core.js（A1）再载入 candidate-enrich.js；
 *      探测客户端用手写 deferred 假件，不触网、不起真子进程。
 * 运行：node --test tests/quality-candidate-enrich.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const CORE_SRC = path.join(ROOT, 'public', 'video', 'quality', 'quality-core.js');
const ENRICH_SRC = path.join(ROOT, 'public', 'video', 'quality', 'candidate-enrich.js');

function loadEnrich() {
  const sandbox = {
    console, Object, Array, Number, String, Boolean, JSON, Date, RegExp, Error, Map, Set,
    Math, isFinite, Promise, Symbol, Reflect,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(CORE_SRC, 'utf8'), sandbox, { filename: 'quality-core.js' });
  vm.runInContext(fs.readFileSync(ENRICH_SRC, 'utf8'), sandbox, { filename: 'candidate-enrich.js' });
  return sandbox.StellaflixVideo.candidateEnrich;
}

function deferred() {
  let resolve, reject;
  const p = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { p, resolve, reject };
}

/** 手写假探测客户端：每次调用入 calls，返回可控 deferred。 */
function fakeProbeClient() {
  const calls = [];
  return {
    calls,
    probe(input) {
      const d = deferred();
      calls.push({ input, d });
      return d.p;
    },
  };
}

function okProbe(evidence, probedAt) {
  return { ok: true, data: { evidence, source: 'probe', probedAt: probedAt || 1 } };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

// ---------------------------------------------------------------------------
// 1) 纯函数 enrichCandidate
// ---------------------------------------------------------------------------

test('A3 enrich：实测证据合并且不改写原始候选（深冻结夹具）', () => {
  const enrich = loadEnrich();
  const original = Object.freeze({
    id: 'cms:1:2', label: '源A · 高清', sub: '影片', title: '影片',
    quality: '1080P', kind: 'cms', group: '源A', sourceKey: 'cms:1',
    _ref: Object.freeze({ url: 'https://cdn/a.mp4?token=SECRET' }),
  });
  const out = enrich.enrichCandidate(original, {
    probe: { width: 2560, height: 1440, bitRate: 7000000, colorTransfer: 'smpte2084', formatName: 'matroska' },
    probedAt: 999,
  });
  assert.notStrictEqual(out, original, '必须返回新对象');
  assert.strictEqual(out.resolutionClass, '1440P');
  assert.strictEqual(out.sourceQuality.confidence, 'probe');
  assert.strictEqual(out.sourceQuality.hdr, true);
  assert.strictEqual(out.sourceQuality.dolbyVision, false);
  assert.strictEqual(out.sourceQuality.score, 83, '1440P(80) + HDR(3)');
  assert.strictEqual(out.bitrateKbps, 7000);
  assert.strictEqual(out.containerFormat, 'matroska');
  assert.strictEqual(out.sourceQuality.probedAt, 999);
  // 原候选保持冻结且未新增字段
  assert.ok(Object.isFrozen(original));
  assert.ok(!('resolutionClass' in original));
  assert.ok(!('sourceQuality' in original));
  // 新增质量字段不得携带 URL / token（_ref 为既有字段，浅拷贝语义不变）
  const added = {
    resolutionClass: out.resolutionClass,
    sourceQuality: out.sourceQuality,
    bitrateKbps: out.bitrateKbps,
    containerFormat: out.containerFormat,
  };
  assert.ok(!JSON.stringify(added).includes('SECRET'));
  assert.ok(!JSON.stringify(added).includes('https://'));
});

test('A3 enrich：DCI 2K（2048×1080）归 2K 档，分数取 2K 基础分', () => {
  const enrich = loadEnrich();
  const out = enrich.enrichCandidate({ id: 'x', quality: null }, {
    probe: { width: 2048, height: 1080, colorTransfer: 'bt709' },
  });
  assert.strictEqual(out.resolutionClass, '2K');
  assert.strictEqual(out.sourceQuality.class, '2K');
  assert.strictEqual(out.sourceQuality.score, 70);
  assert.strictEqual(out.sourceQuality.hdr, false);
});

test('A3 enrich：manifest 优先级低于 probe、高于 text；无证据时不加字段', () => {
  const enrich = loadEnrich();
  const base = { id: 'x', quality: '1080P', title: '影片' };

  const byManifest = enrich.enrichCandidate(base, {
    manifest: { width: 1920, height: 1080, hdr: false },
  });
  assert.strictEqual(byManifest.resolutionClass, '1080P');
  assert.strictEqual(byManifest.sourceQuality.confidence, 'manifest');

  const probeBeatsManifest = enrich.enrichCandidate(base, {
    probe: { width: 2560, height: 1440 },
    manifest: { width: 1920, height: 1080 },
  });
  assert.strictEqual(probeBeatsManifest.resolutionClass, '1440P');
  assert.strictEqual(probeBeatsManifest.sourceQuality.confidence, 'probe');

  const noEvidence = enrich.enrichCandidate(base, {});
  assert.ok(!('resolutionClass' in noEvidence), '无证据不得凭文本造出新字段');
  assert.ok(!('sourceQuality' in noEvidence));
  assert.deepStrictEqual(Object.keys(noEvidence).sort(), Object.keys(base).sort());
});

test('A3 enrich：畸形证据安全降级（null/非对象/空对象）', () => {
  const enrich = loadEnrich();
  for (const bundle of [null, undefined, { probe: null }, { manifest: {} }, { probe: { width: 'abc' } }]) {
    const out = enrich.enrichCandidate({ id: 'y' }, bundle);
    assert.ok(out && typeof out === 'object', '不得抛错');
  }
});

// ---------------------------------------------------------------------------
// 2) 会话 stale 守卫
// ---------------------------------------------------------------------------

test('A3 session：同输入重复入队不重复派发（跨源去重），仅交付一次', async () => {
  const enrich = loadEnrich();
  const fc = fakeProbeClient();
  const items = [];
  const s = enrich.createSession({ probeClient: fc, onItem: (e) => items.push(e) });
  const c = { id: 'a', _ref: { url: 'https://cdn/a.mp4' } };

  s.enqueue([c]);           // 首次派发（本轮预算内）
  s.enqueue([c]);           // 同一输入在途 → 跳过，不重复占预算
  await tick();             // 会话经微任务派发探测

  assert.strictEqual(fc.calls.length, 1, '同输入只应探测一次');
  fc.calls[0].d.resolve(okProbe({ width: 2560, height: 1440 }));
  await tick();
  assert.strictEqual(items.length, 1);
  assert.strictEqual(items[0].resolutionClass, '1440P');

  // 已 settled 后再入队同输入仍跳过（下一轮 beginRound 才会重新取证）
  s.enqueue([c]);
  await tick();
  assert.strictEqual(fc.calls.length, 1);
});

test('A3 session：reset 使在途结果失效（换轮语义）', async () => {
  const enrich = loadEnrich();
  const fc = fakeProbeClient();
  const items = [];
  const s = enrich.createSession({ probeClient: fc, onItem: (e) => items.push(e) });
  const c = { id: 'b', _ref: { url: 'https://cdn/b.mp4' } };

  s.enqueue([c]);
  await tick();
  s.reset(); // 新一轮搜索开始：旧在途全部作废
  fc.calls[0].d.resolve(okProbe({ width: 1920, height: 1080 }));
  await tick();
  assert.strictEqual(items.length, 0);
});

test('A3 session：apply 显式回填仅对当前版本生效', async () => {
  const enrich = loadEnrich();
  const fc = fakeProbeClient();
  const c = { id: 'c', _ref: { url: 'https://cdn/c.mp4' } };
  const s = enrich.createSession({
    probeClient: fc,
    apply: (enriched, original) => { Object.assign(original, enriched); },
  });

  s.enqueue([c]);
  await tick();
  fc.calls[0].d.resolve(okProbe({ width: 1920, height: 1080 }));
  await tick();
  assert.strictEqual(c.resolutionClass, '1080P');
  assert.strictEqual(c.sourceQuality.confidence, 'probe');
});

test('A3 session：探测预算按「整轮搜索」全局共享，跨源合计 ≤ K（P2 返修）', async () => {
  const enrich = loadEnrich();
  const fc = fakeProbeClient();
  const s = enrich.createSession({ probeClient: fc, limit: 3 });
  s.beginRound();
  const mk = (tag, n) => Array.from({ length: n }, (_, i) => ({
    id: tag + i, _ref: { url: 'https://cdn/' + tag + i + '.mp4' },
  }));

  s.enqueue(mk('a', 2)); await tick();
  assert.strictEqual(fc.calls.length, 2);
  s.enqueue(mk('b', 2)); await tick();   // 仅剩 1 个预算
  assert.strictEqual(fc.calls.length, 3);
  s.enqueue(mk('c', 2)); await tick();   // 预算耗尽，零派发
  assert.strictEqual(fc.calls.length, 3, '单轮全局派发不得超过 K');
  assert.strictEqual(s.stats().budgetLeft, 0);

  // 新一轮重置预算与去重集
  s.beginRound();
  assert.strictEqual(s.stats().budgetLeft, 3);
  s.enqueue([{ id: 'r', _ref: { url: 'https://cdn/r.mp4' } }]);
  await tick();
  assert.strictEqual(fc.calls.length, 4);
});

test('A3 session：versions 跟踪表有上限（500），超出清最旧（P2 返修）', () => {
  const enrich = loadEnrich();
  const s = enrich.createSession({ probeClient: null, limit: 1000 });
  const list = Array.from({ length: 520 }, (_, i) => ({ id: 'c' + i, _ref: { url: 'https://cdn/' + i + '.mp4' } }));
  const picked = s.enqueue(list);
  assert.strictEqual(picked.length, 520);
  assert.strictEqual(s.stats().tracked, enrich.TRACK_CAP, '跟踪表应收敛到上限');
});

test('A3 session：close 后拒绝入队且 isClosed 可见', () => {
  const enrich = loadEnrich();
  const fc = fakeProbeClient();
  const s = enrich.createSession({ probeClient: fc });
  s.close();
  assert.strictEqual(s.isClosed(), true);
  assert.strictEqual(Array.from(s.enqueue([{ id: 'x', _ref: { url: 'https://cdn/x.mp4' } }])).length, 0);
});

// ---------------------------------------------------------------------------
// 3) 会话输入筛选 / limit / 失败降级
// ---------------------------------------------------------------------------

test('A3 session：默认只探测 http(s) 直链，缺直链静默跳过', async () => {
  const enrich = loadEnrich();
  const fc = fakeProbeClient();
  const s = enrich.createSession({ probeClient: fc });
  const picked = s.enqueue([
    { id: 'no-url' },
    { id: 'ftp', _ref: { url: 'ftp://cdn/x.mp4' } },
    { id: 'ref-only', _ref: { src: 'https://cdn/detail' } },
    { id: 'ok', _ref: { url: 'https://cdn/play.mp4' } },
  ]);
  await tick();
  assert.deepStrictEqual(Array.from(picked, (c) => c.id), ['ok'], '仅直链候选进入探测');
  assert.strictEqual(fc.calls.length, 1);
  assert.strictEqual(fc.calls[0].input, 'https://cdn/play.mp4');
});

test('A3 session：每轮 limit K 控制派发数量', async () => {
  const enrich = loadEnrich();
  const fc = fakeProbeClient();
  const s = enrich.createSession({ probeClient: fc, limit: 3 });
  const list = Array.from({ length: 10 }, (_, i) => ({ id: 'c' + i, _ref: { url: 'https://cdn/' + i + '.mp4' } }));
  const picked = s.enqueue(list);
  await tick();
  assert.strictEqual(picked.length, 3);
  assert.strictEqual(fc.calls.length, 3);
});

test('A3 session：探测失败走 onError，不回填、不抛出', async () => {
  const enrich = loadEnrich();
  const fc = fakeProbeClient();
  const errors = [];
  const items = [];
  const s = enrich.createSession({
    probeClient: fc,
    onError: (c, res) => errors.push([c, res]),
    onItem: (e) => items.push(e),
  });
  const c = { id: 'fail', _ref: { url: 'https://cdn/fail.mp4' } };
  s.enqueue([c]);
  await tick();
  fc.calls[0].d.resolve({ ok: false, error: { code: 'FFPROBE_NOT_FOUND' } });
  await tick();
  assert.strictEqual(errors.length, 1);
  assert.strictEqual(errors[0][0], c);
  assert.strictEqual(items.length, 0);
  assert.ok(!('sourceQuality' in c));
});

test('A3 session：探测客户端缺失时走 onError 且不抛出', async () => {
  const enrich = loadEnrich();
  const errors = [];
  const s = enrich.createSession({ probeClient: null, onError: (c) => errors.push(c) });
  const c = { id: 'noc', _ref: { url: 'https://cdn/x.mp4' } };
  const picked = s.enqueue([c]);
  assert.strictEqual(picked.length, 1);
  await tick();
  assert.strictEqual(errors.length, 1);
});

test('A3 session：stats 反映轮次与在途数', async () => {
  const enrich = loadEnrich();
  const fc = fakeProbeClient();
  const s = enrich.createSession({ probeClient: fc });
  const c = { id: 's', _ref: { url: 'https://cdn/s.mp4' } };
  s.enqueue([c]);
  await tick();
  const st0 = s.stats();
  assert.strictEqual(st0.version, 1);
  assert.strictEqual(st0.pending, 1);
  fc.calls[0].d.resolve(okProbe({ width: 1080 }));
  return tick().then(() => {
    const st = s.stats();
    assert.strictEqual(st.pending, 0);
  });
});

test('A3 接线：detail-source 用整轮预算 + 默认会话；detail.js destroy 关闭会话（P2 返修）', () => {
  const ds = fs.readFileSync(path.join(ROOT, 'public', 'video', 'detail-source.js'), 'utf8');
  assert.ok(ds.includes('.getDefaultSession().beginRound()'), '搜索入口应开启整轮预算');
  assert.ok(/getDefaultSession\(\)\s*\n?\s*\.enqueue\(/.test(ds), '候选入队应走默认会话');

  const detail = fs.readFileSync(path.join(ROOT, 'public', 'video', 'detail.js'), 'utf8');
  assert.ok(detail.includes('.getDefaultSession().close()'), '详情页销毁应关闭探测会话');
  assert.ok(/probeClient[\s\S]{0,80}getDefaultClient\(\)\.dispose\(\)/.test(detail), '详情页销毁应释放探测客户端');
});
