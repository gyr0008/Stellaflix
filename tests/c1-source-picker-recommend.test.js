'use strict';

/**
 * 八期 C1：候选面板「推荐」徽标与理由串渲染契约（public/video/source-picker.js）。
 * ----------------------------------------------------------------------------
 * 覆盖计划 §3-C1 完成标准（渲染层）：
 *   - recommendModel 白名单过滤：reasonKeys 中的任意/恶意键只经固定枚举映射，
 *     绝不把远端原文或未登记键带进 DOM（一律 textContent）；
 *   - 理由串 / 推荐徽标的 textContent 与顺序；无内容不渲染；
 *   - rank.js 的 12 个 reasonKeys 与 source-picker.js REASON_LABELS 键集 parity。
 *
 * 手法：node:test + node:vm + 假 DOM（tests/helpers/huilian-harness），不触网、不起真子进程。
 * 运行：node --test tests/c1-source-picker-recommend.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, 'public', 'video', p), 'utf8');
const { makeEl } = require('./helpers/huilian-harness');

const GIB = 1024 * 1024 * 1024;
const MIB = 1024 * 1024;

/** 装载 source-picker.js（仅本模块，模拟 index.html 的 window 环境）。 */
function loadPicker() {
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
    kazumi: { getEnabledSearchRules: () => [], searchRule: async () => ({ items: [] }) },
    online: { playEpisode: () => {} },
    player: { getVideoEl: () => null },
    sources: { getEnabledSources: () => [], search: () => Promise.resolve({ items: [], errors: [] }) },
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
  vm.runInContext(read('source-picker.js'), sandbox, { filename: 'source-picker.js' });
  return { sf, doc, body, sandbox };
}

function cand(extra) {
  return Object.assign({
    id: 'c1', label: '源A · 条目', sub: '影片 (2020)', title: '影片',
    kind: 'cms', group: '源A', isEmbed: false, sourceKey: 'cms:s1',
    _ref: { sourceId: 's1', vodId: '1', sourceName: '源A' },
  }, extra || {});
}

function rows(body) {
  return body.querySelectorAll('.sfv-picker-row');
}

// ===========================================================================
//  一、recommendModel 白名单与映射
// ===========================================================================

test('C1-推荐模型：仅白名单键映射为中文文案，恶意键被过滤', () => {
  const { sandbox } = loadPicker();
  const model = sandbox.StellaflixVideo.sourcePicker._test.recommendModel;

  const evil = model({
    recommended: true,
    reasonKeys: [
      'uhd',
      '<img src=x onerror=alert(1)>',
      'constructor',
      '__proto__',
      'prototype',
      'alert(1)',
    ],
  });
  assert.strictEqual(evil.recommended, true);
  assert.strictEqual(evil.reasonText, '4K', '只有已登记的白名单键进入文案');
  assert.ok(evil.reasonText.indexOf('<') < 0 && evil.reasonText.indexOf('alert') < 0,
    '不得出现任意远端文本');

  // 非数组/空数组安全降级（跨 vm realm，逐字段断言）
  const emptyCases = [model(null), model({}), model({ reasonKeys: 'uhd' })];
  for (const r of emptyCases) {
    assert.strictEqual(r.recommended, false);
    assert.strictEqual(r.reasonText, '');
  }

  // 同义键去重：重复键只出现一次
  const dup = model({ reasonKeys: ['uhd', 'uhd', 'hdr'] });
  assert.strictEqual(dup.reasonText, '4K · HDR');
});

// ===========================================================================
//  二、DOM：推荐徽标与理由串 textContent
// ===========================================================================

test('C1-面板渲染：推荐徽标/理由串走 textContent，无内容不渲染', () => {
  const { sf, body } = loadPicker();
  sf.sourcePicker.open({
    title: '测试片',
    candidates: [
      cand({
        id: 'r1', recommended: true, reasonKeys: ['uhd', 'hdr'],
      }),
      cand({
        id: 'r2', recommended: false, reasonKeys: ['no_seeders', 'few_seeders'],
      }),
      cand({ id: 'r3', recommended: false, reasonKeys: [] }),
    ],
    onPick: () => {},
  });

  const rs = rows(body);
  assert.strictEqual(rs.length, 3);

  const rec0 = rs[0].querySelector('.sfv-picker-row-rec');
  assert.ok(rec0, 'best pick 应渲染推荐徽标');
  assert.strictEqual(rec0.textContent, '推荐');
  assert.strictEqual(rs[0].querySelector('.sfv-picker-row-reason').textContent, '4K · HDR');

  // 非推荐行不渲染徽标，但可渲染理由串（固定枚举）
  assert.strictEqual(rs[1].querySelector('.sfv-picker-row-rec'), null, '非 best pick 无徽标');
  assert.strictEqual(rs[1].querySelector('.sfv-picker-row-reason').textContent, '无做种 · 做种过少');

  // 无任何理由键 → 两个节点都不渲染
  assert.strictEqual(rs[2].querySelector('.sfv-picker-row-rec'), null);
  assert.strictEqual(rs[2].querySelector('.sfv-picker-row-reason'), null);
});

// ===========================================================================
//  三、键集 parity：rank.js 产出的 reasonKeys 枚举 ↔ REASON_LABELS
// ===========================================================================

test('C1-键集 parity：rank 12 个 reasonKeys 与 REASON_LABELS 完全一致', () => {
  const rank = require('../desktop/torznab/rank');
  const { sandbox } = loadPicker();
  const labels = sandbox.StellaflixVideo.sourcePicker._test.REASON_LABELS;

  const item = (title, sizeBytes, seeders, extra) => Object.assign({
    title, sizeBytes, seeders, leechers: null, infoHash: '', magnet: '', link: '',
  }, extra || {});

  // 逐键构造可触发该 reasonKey 的条目（与 rank/quality 词表口径一致）。
  const triggers = [
    item('Movie 2160p BluRay REMUX HDR', 14 * GIB, 5),            // uhd / hdr
    item('Movie 2160p Dolby Vision x265', 14 * GIB, 5),           // dolby_vision
    item('Movie 1080p CAM x264', 2 * GIB, 5),                     // cam
    item('Movie 1080p x264', GIB, 0),                             // no_seeders
    item('Movie 1080p x264', GIB, 1),                             // few_seeders
    item('Movie 1080p x264', GIB, null),                          // seeders_unknown
    item('Movie 2160p HEVC', 100 * MIB, 5),                        // suspect_size
    item('Movie 1080p BluRay DTS x264', 2 * GIB, 5),               // unplayable
    item('Movie 1080p XviD avi', 2 * GIB, 5),                      // needs_full_player
    item('Algorithms textbook', 100 * MIB, 5, { categories: ['7000'] }), // not_video
    item('Lectures on Physics audiobook', 100 * MIB, 5),           // audio_content
  ];

  const produced = new Set();
  for (const it of triggers) {
    for (const k of rank.reasonKeysOf(it)) produced.add(k);
  }
  const labelKeys = new Set(Object.keys(labels));
  assert.deepStrictEqual([...produced].sort(), [...labelKeys].sort(),
    'rank 可产出的 reasonKeys 与渲染层白名单必须一一对应');

  // 反向：每个白名单值都必须是非空中文文案，且不含 HTML 元字符。
  for (const k of labelKeys) {
    const v = labels[k];
    assert.strictEqual(typeof v, 'string');
    assert.ok(v.length > 0, '空文案 ' + k);
    assert.ok(!/[<>]/.test(v), '文案不得含 HTML 元字符：' + k);
  }
});
