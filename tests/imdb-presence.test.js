'use strict';
/**
 * tests/imdb-presence.test.js — IMDb 存在性维度单测（方向 A · Batch A6）
 * ----------------------------------------------------------------------------
 * 覆盖计划 Batch A6 / 上游设计 §3.8 与 O2：
 *   1. normalizeImdbId：tt+7~8 位数字、大小写/空白/裸数字归一，非法一律 null；
 *   2. applyImdbPresence：把 tmdb.getExternalIds 的 { imdbId } 或原始 { imdb_id }
 *      透传成候选字段，缺失/非法降级为 null，且不改写入参候选（深冻结夹具）；
 *   3. href：有效 id → IMDb 页面地址，无效 → null；
 *   4. 候选合并链路：candidateEnrich.enrichCandidate 支持 bundle.imdbId，
 *      未给出时不新增字段（向后兼容），非法值落 null。
 *
 * 手法：node:test + node:vm 载入源码纯函数，不触网、不需要 TMDB key。
 * 运行：node --test tests/imdb-presence.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const IMDB_SRC = path.join(ROOT, 'public', 'video', 'quality', 'imdb-presence.js');
const CORE_SRC = path.join(ROOT, 'public', 'video', 'quality', 'quality-core.js');
const ENRICH_SRC = path.join(ROOT, 'public', 'video', 'quality', 'candidate-enrich.js');

function loadSandbox(extraSrc, extraFile) {
  const sandbox = {
    console, Object, Array, Number, String, Boolean, JSON, Date, RegExp, Error, Map, Set,
    Math, isFinite, Promise, Symbol, Reflect,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  if (extraSrc) vm.runInContext(extraSrc, sandbox, { filename: extraFile || 'extra.js' });
  return sandbox;
}

function loadImdb() {
  const sandbox = loadSandbox(fs.readFileSync(IMDB_SRC, 'utf8'), 'imdb-presence.js');
  return sandbox.StellaflixVideo.imdbPresence;
}

function loadEnrichWithImdb() {
  const sandbox = {
    console, Object, Array, Number, String, Boolean, JSON, Date, RegExp, Error, Map, Set,
    Math, isFinite, Promise, Symbol, Reflect,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(CORE_SRC, 'utf8'), sandbox, { filename: 'quality-core.js' });
  vm.runInContext(fs.readFileSync(ENRICH_SRC, 'utf8'), sandbox, { filename: 'candidate-enrich.js' });
  vm.runInContext(fs.readFileSync(IMDB_SRC, 'utf8'), sandbox, { filename: 'imdb-presence.js' });
  return sandbox.StellaflixVideo;
}

// ---------------------------------------------------------------------------

test('A6 IMDb 归一：合法形态统一小写，非法/缺失降级 null', () => {
  const IP = loadImdb();
  assert.ok(IP, '应挂载 SFV.imdbPresence');
  assert.ok(Object.isFrozen(IP), '导出面应冻结');
  ['tt0111161', 'TT0111161', ' tt0111161 ', '0111161'].forEach((v) => {
    assert.equal(IP.normalizeImdbId(v), 'tt0111161', `应归一 ${v}`);
  });
  assert.equal(IP.normalizeImdbId('tt12345678'), 'tt12345678', '8 位数字合法');
  ['', null, undefined, 'abc', 'tt123', 'tt123456789', 'nm0000001', 'https://www.imdb.com/title/tt0111161/', 0, false]
    .forEach((v) => {
      assert.strictEqual(IP.normalizeImdbId(v), null, `${String(v)} 应判为 null`);
    });
});

test('A6 href：有效 id 生成 IMDb 地址，无效返回 null', () => {
  const IP = loadImdb();
  assert.equal(IP.href('tt0111161'), 'https://www.imdb.com/title/tt0111161/');
  assert.equal(IP.href('0111161'), 'https://www.imdb.com/title/tt0111161/');
  assert.equal(IP.href(null), null);
  assert.equal(IP.href('nm0000001'), null);
});

test('A6 applyImdbPresence：imdbId 透传且不改写入参（深冻结夹具）', () => {
  const IP = loadImdb();
  const candidate = Object.freeze({
    id: 'cms:1:2', label: '源A', title: '影片', quality: '1080P',
    sourceKey: 'cms:1', _ref: Object.freeze({ url: 'https://cdn/a.mp4' })
  });
  const out = IP.applyImdbPresence(candidate, { imdbId: 'tt0111161' });
  assert.notStrictEqual(out, candidate, '必须返回新对象');
  assert.equal(out.imdbId, 'tt0111161');
  assert.ok(Object.isFrozen(candidate));
  assert.ok(!('imdbId' in candidate), '原候选不得被改写');
  // 两种外部 ID 形态都接受
  assert.equal(IP.applyImdbPresence({}, { imdb_id: 'TT0111161' }).imdbId, 'tt0111161');
  assert.equal(IP.applyImdbPresence({}, {}).imdbId, null, '缺失显式落 null');
  assert.equal(IP.applyImdbPresence({}, { imdbId: 'nm0000001' }).imdbId, null, '非法显式落 null');
});

test('A6 候选合并链路：bundle.imdbId 写入候选；未给出时不新增字段', () => {
  const SFV = loadEnrichWithImdb();
  const base = { id: 'k:1:x', label: '规则甲', title: '影片', quality: '1080P', sourceKey: 'kazumi:规则甲' };
  // 未给出 imdbId：向后兼容，不新增字段
  const noField = SFV.candidateEnrich.enrichCandidate(base, {
    probe: { width: 1920, height: 1080 }
  });
  assert.ok(!('imdbId' in noField), '无 imdbId 证据时不得新增字段');
  // 给出即透传
  const withId = SFV.candidateEnrich.enrichCandidate(base, {
    probe: { width: 1920, height: 1080 },
    imdbId: 'tt0111161'
  });
  assert.equal(withId.imdbId, 'tt0111161');
  // 非法降级 null（字段存在但无事实）
  const bad = SFV.candidateEnrich.enrichCandidate(base, { imdbId: 'nm0000001' });
  assert.ok('imdbId' in bad);
  assert.strictEqual(bad.imdbId, null);
});
