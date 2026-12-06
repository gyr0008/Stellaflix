'use strict';
/**
 * tests/quality-core.test.js — 片源质量核心纯函数单测（方向 A · Batch A1）
 * ----------------------------------------------------------------------------
 * 覆盖：resolutionClassOf 归一/边界/非法输入、resolutionRank 全序、
 *       resolutionClassFromText 词表（4K/1440P/2K/1080P/720P + 歧义口径）、
 *       hdrHintsFromText（HDR/DV 与「杜比」不误判）、qualityScoreOf 融合/
 *       优先级/HDR-DV 加成/封顶/单调性，以及源码纯净性（零 DOM/Electron/网络）。
 *
 * 手法：node:test + node:vm 沙盒载入 public/video/quality/quality-core.js。
 * 运行：node --test tests/quality-core.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const SRC_PATH = path.join(ROOT, 'public', 'video', 'quality', 'quality-core.js');
const src = fs.readFileSync(SRC_PATH, 'utf8');

function loadCore() {
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: 'quality-core.js' });
  return sandbox.StellaflixVideo.qualityCore;
}

const QC = loadCore();

// --------------------------------------------------------------------------- 挂载

test('模块经 SFV.qualityCore 挂载且导出齐备', () => {
  assert.ok(QC, 'vm 沙盒中应挂到 StellaflixVideo.qualityCore');
  ['resolutionClassOf', 'resolutionRank', 'resolutionClassFromText',
    'hdrHintsFromText', 'qualityScoreOf'].forEach((k) => {
    assert.equal(typeof QC[k], 'function', '缺少导出函数 ' + k);
  });
  // 无 window 时 this 兜底仍可用；CommonJS 直载路径亦可用
  const required = require(SRC_PATH);
  assert.equal(typeof required.resolutionClassOf, 'function', 'require 直载应可用');
  // 常量与导出面冻结，外部写入不得破坏确定性
  assert.ok(Object.isFrozen(QC), 'qualityCore 导出面应冻结');
  assert.ok(Object.isFrozen(QC.RESOLUTION_CLASSES), 'RESOLUTION_CLASSES 应冻结');
  assert.ok(Object.isFrozen(QC.RESOLUTION_RANKS), 'RESOLUTION_RANKS 应冻结');
  assert.ok(Object.isFrozen(QC.QUALITY_SCORE_BASES), 'QUALITY_SCORE_BASES 应冻结');
});

// --------------------------------------------------------------------------- 归一

test('resolutionClassOf：标准档与 POC 钉死边界', () => {
  const cases = [
    [3840, 2160, '4K'], [4096, 2160, '4K'],
    [3840, 2159, '4K'], [3839, 2160, '4K'], // 任一维达标即 4K
    [2560, 1440, '1440P'], [2200, 1440, '1440P'],
    [2048, 1080, '2K'], [1998, 1080, '2K'],
    [1990, 1100, '2K'], [2559, 1080, '2K'],   // DCI 2K 专段上下边界
    [1989, 1080, '1080P'], [1920, 1080, '1080P'], [2560, 1080, '1080P'],
    [1280, 720, '720P'], [1080, 1920, '1080P'],
    [640, 480, 'SD'], [100, 100, 'SD']
  ];
  cases.forEach(([w, h, want]) => {
    assert.equal(QC.resolutionClassOf(w, h), want, `${w}x${h} 应归 ${want}`);
  });
});

test('resolutionClassOf：数字字符串可接受，非法输入一律 null', () => {
  assert.equal(QC.resolutionClassOf('1920', '1080'), '1080P', '纯数字字符串应按数值处理');
  const bad = [
    [null, 1080], [1920, null], [undefined, 1080], [1920],
    [0, 1080], [1920, 0], [-1920, 1080], [1920, -1080],
    [1920.5, 1080], [NaN, 1080], [Infinity, 1080],
    ['abc', 1080], [{}, 1080], [true, 1080], ['', 1080]
  ];
  bad.forEach(([w, h]) => {
    assert.strictEqual(QC.resolutionClassOf(w, h), null, `${String(w)}x${String(h)} 应为 null`);
  });
});

test('resolutionRank：六档全序，未知/null 为 -1', () => {
  const ranks = { SD: 0, '720P': 1, '1080P': 2, '2K': 3, '1440P': 4, '4K': 5 };
  Object.keys(ranks).forEach((cls) => {
    assert.equal(QC.resolutionRank(cls), ranks[cls], cls + ' 权重应为 ' + ranks[cls]);
  });
  assert.equal(QC.resolutionRank(null), -1);
  assert.equal(QC.resolutionRank(''), -1);
  assert.equal(QC.resolutionRank('8K'), -1);
  assert.equal(QC.resolutionRank(undefined), -1);
});

// --------------------------------------------------------------------------- 文本推断

test('resolutionClassFromText：4K 家族（含全角/大小写）', () => {
  ['4K', '4k', 'UHD', 'uhd', '2160p', '2160P', '3840', '2160', '４Ｋ', 'ＵＨＤ']
    .forEach((t) => assert.equal(QC.resolutionClassFromText(t), '4K', `「${t}」应归 4K`));
  assert.equal(QC.resolutionClassFromText('某剧 4K版'), '4K');
});

test('resolutionClassFromText：1440P / 2K 歧义按口径裁决', () => {
  ['1440p', '1440P', '1440', '2560', '2560×1440', '2560x1440', '2560*1440']
    .forEach((t) => assert.equal(QC.resolutionClassFromText(t), '1440P', `「${t}」应归 1440P`));
  ['2K', '2k', 'QHD', 'qhd'].forEach((t) => {
    assert.equal(QC.resolutionClassFromText(t), '2K', `「${t}」应归 2K`);
  });
  // 「2560 / 1440p」优先于裸 2K
  assert.equal(QC.resolutionClassFromText('2K 2560'), '1440P');
  assert.equal(QC.resolutionClassFromText('2K 1440p 版'), '1440P');
});

test('resolutionClassFromText：集数/序号守卫（第N集等不得判出档位）', () => {
  ['第1080集', '1080集', '第2160集', '第1440集', '第1080期', '1080话', '第720集']
    .forEach((t) => assert.strictEqual(QC.resolutionClassFromText(t), null, `「${t}」不得凭空判档`));
  // 正常标题不得被守卫误伤
  [['1080p 高清', '1080P'], ['4K版', '4K'], ['1080P全集', '1080P'],
    ['HD中字', '720P'], ['全高清修复', '1080P']]
    .forEach(([t, want]) => {
      assert.equal(QC.resolutionClassFromText(t), want, `「${t}」应仍为 ${want}`);
    });
});

test('文本入口类型收敛：非字符串安全降级、不抛未捕获异常', () => {
  const hostile = [Object.create(null), { toString: null }];
  hostile.forEach((v) => {
    assert.doesNotThrow(() => QC.resolutionClassFromText(v), 'resolutionClassFromText 不得抛错');
    assert.strictEqual(QC.resolutionClassFromText(v), null);
    assert.doesNotThrow(() => QC.hdrHintsFromText(v), 'hdrHintsFromText 不得抛错');
    const got = QC.hdrHintsFromText(v);
    assert.strictEqual(got.hdr, false);
    assert.strictEqual(got.dv, false);
  });
  assert.equal(QC.resolutionClassFromText(1920), null, '纯数字不臆测档位');
});

test('resolutionClassFromText：1080P / 720P 与宁缺毋滥', () => {
  ['1080p', '1080P', '1080', 'fhd', 'FHD', '高清', '全高清'].forEach((t) => {
    assert.equal(QC.resolutionClassFromText(t), '1080P', `「${t}」应归 1080P`);
  });
  ['720p', '720P', '720', 'HD', 'HD中字'].forEach((t) => {
    assert.equal(QC.resolutionClassFromText(t), '720P', `「${t}」应归 720P`);
  });
  ['bfzym3u8', 'NBY', '', null, undefined, 'hidden hdri', 'HDRI', '已完结', '标清']
    .forEach((t) => assert.strictEqual(QC.resolutionClassFromText(t), null, `「${String(t)}」不应产生档位`));
});

test('resolutionClassFromText：显式几何优先（DCI 2K）与全角稳健', () => {
  assert.equal(QC.resolutionClassFromText('2048×1080'), '2K', 'DCI 2K 不得被 1080 关键词拉低');
  assert.equal(QC.resolutionClassFromText('2048x1080'), '2K');
  assert.equal(QC.resolutionClassFromText('1998×1080'), '2K');
  assert.equal(QC.resolutionClassFromText('1920×1080'), '1080P');
  assert.equal(QC.resolutionClassFromText('3840×2160'), '4K');
  assert.equal(QC.resolutionClassFromText('4096×2160'), '4K');
  assert.equal(QC.resolutionClassFromText('对比 1920×1080 与 3840×2160'), '4K', '多组几何取最高档');
  assert.equal(QC.resolutionClassFromText('１９２０×１０８０'), '1080P', '全角数字先归一');
});

// --------------------------------------------------------------------------- HDR / DV

test('hdrHintsFromText：HDR/DV 判定与「杜比」不误判', () => {
  const cases = [
    ['HDR', { hdr: true, dv: false }],
    ['HDR10', { hdr: true, dv: false }],
    ['HDR10+', { hdr: true, dv: false }],
    ['hlg', { hdr: true, dv: false }],
    ['Dolby Vision', { hdr: true, dv: true }],
    ['dolbyvision', { hdr: true, dv: true }],
    ['杜比视界', { hdr: true, dv: true }],
    ['DV', { hdr: true, dv: true }],
    ['dv版', { hdr: true, dv: true }],
    ['DV HDR', { hdr: true, dv: true }],
    ['杜比', { hdr: false, dv: false }],
    ['杜比全景声', { hdr: false, dv: false }],
    ['杜比音效', { hdr: false, dv: false }],
    ['Dolby Atmos', { hdr: false, dv: false }],
    ['', { hdr: false, dv: false }],
    [null, { hdr: false, dv: false }]
  ];
  cases.forEach(([t, want]) => {
    const got = QC.hdrHintsFromText(t);
    // vm 对象的 prototype 属沙盒 realm，deepStrictEqual 需先投影回主 realm
    assert.deepStrictEqual({ hdr: got.hdr, dv: got.dv }, want, `「${String(t)}」HDR/DV 判定错误`);
  });
  assert.equal(QC.hdrHintsFromText('').hdr, false);
  assert.equal(QC.hdrHintsFromText('').dv, false);
});

// --------------------------------------------------------------------------- 分数融合

test('qualityScoreOf：中性分与基础档位', () => {
  assert.equal(QC.qualityScoreOf({}), 50, '无任何证据 → 中性 50');
  assert.equal(QC.qualityScoreOf(null), 50);
  const bases = { SD: 15, '720P': 30, '1080P': 55, '2K': 70, '1440P': 80, '4K': 92 };
  Object.keys(bases).forEach((cls) => {
    assert.equal(QC.qualityScoreOf({ textClass: cls }), bases[cls], cls + ' 基础分');
  });
});

test('qualityScoreOf：证据优先级 probe > manifest > text', () => {
  assert.equal(QC.qualityScoreOf({ textClass: '4K', manifestClass: '720P', probeClass: '1080P' }), 55,
    'probe 证据权重最高，档位取 probe');
  assert.equal(QC.qualityScoreOf({ textClass: '4K', manifestClass: '720P' }), 30,
    '无 probe 时信 manifest');
  assert.equal(QC.qualityScoreOf({ textClass: '4K' }), 92);
  assert.equal(QC.qualityScoreOf({ textClass: '8K' }), 50, '未知档位忽略 → 中性');
});

test('qualityScoreOf：HDR +3 / DV +5 且封顶 100', () => {
  assert.equal(QC.qualityScoreOf({ textClass: '1080P', hdr: true }), 58);
  assert.equal(QC.qualityScoreOf({ textClass: '1080P', dv: true }), 60);
  assert.equal(QC.qualityScoreOf({ textClass: '1080P', hdr: true, dv: true }), 63);
  assert.equal(QC.qualityScoreOf({ probeClass: '4K', hdr: true, dv: true }), 100, '封顶 100');
});

test('qualityScoreOf：分辨率越高总分越高（单调性）', () => {
  const order = ['SD', '720P', '1080P', '2K', '1440P', '4K'];
  for (let i = 1; i < order.length; i++) {
    const lo = QC.qualityScoreOf({ textClass: order[i - 1] });
    const hi = QC.qualityScoreOf({ textClass: order[i] });
    assert.ok(hi > lo, `${order[i]}(${hi}) 应高于 ${order[i - 1]}(${lo})`);
  }
  // probeClass 高于 textClass 时总分更高
  const withText = QC.qualityScoreOf({ textClass: '1080P' });
  const withProbe = QC.qualityScoreOf({ textClass: '1080P', probeClass: '4K' });
  assert.ok(withProbe > withText, 'probe 升级到 4K 后总分应更高');
});

// --------------------------------------------------------------------------- 纯净性

test('源码纯净性：零 DOM / Electron / 网络依赖', () => {
  const code = src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
  assert.ok(!/\bdocument\s*\./.test(code), '不得引用 document');
  assert.ok(!/localStorage|sessionStorage/.test(code), '不得触碰存储');
  assert.ok(!/XMLHttpRequest|\bfetch\s*\(|net\.|http\.request|https\./.test(code), '不得发网络请求');
  assert.ok(!/ipcRenderer|ipcMain|electron/i.test(code), '不得依赖 Electron');
  assert.ok(!/\brequire\s*\(/.test(code), '不得 require 第三方模块');
});
