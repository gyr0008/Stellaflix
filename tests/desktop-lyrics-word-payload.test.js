'use strict';

/**
 * tests/desktop-lyrics-word-payload.test.js — 桌面悬浮窗逐字歌词（计划 Batch B3）
 *
 * 覆盖：
 *   ① 生产者 payload 形状：有逐字 / 无逐字两态，旧字段保持不变；
 *   ② 共享 words 的多时间戳行降级为无逐字且不污染上游对象；
 *   ③ preload 桥：onLyricsState 原样转发、码点下标折算为 UTF-16 码元偏移；
 *   ④ 进度边界：行首 / 行尾 / 超出范围与退化区间；
 *   ⑤ 页面渲染：逐字 span 组装、无逐字回退单行、词状态随进度更新；
 *   ⑥ P2-1：词区间按时间轴（宽度比例不同时以时间为准，缺失时回退宽度）；
 *   ⑦ P2-2：生产者码点折算 + producer 时间轴进度经 preload 到页面 fill 的端到端一致。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const APP_ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(APP_ROOT, rel), 'utf8');
const PRODUCER_REL = 'public/js/modules/10-shell/04-desktop-overlay-fullscreen.js';
const PRELOAD_REL = 'desktop/overlay-preload.js';
const PAGE_REL = 'public/desktop-lyrics.html';

// —— ① 生产者沙盒 ——

function buildProducerSandbox(overrides) {
  overrides = overrides || {};
  const calls = { lyrics: [], intervals: [] };
  const lyricsLines = overrides.lyricsLines || [];
  const sandbox = {
    fx: Object.assign({
      desktopLyrics: true, desktopLyricsSize: 1, desktopLyricsOpacity: .92, desktopLyricsY: .76,
      desktopLyricsClickThrough: true, lyricGlowParticles: false, desktopLyricsCinema: true,
      desktopLyricsHighlight: false, desktopLyricsFps: 60, lyricFont: '', lyricLetterSpacing: 0,
      lyricScale: 1, lyricGlow: false, lyricGlowBeat: false, lyricGlowStrength: 0,
    }, overrides.fx || {}),
    fxDefaults: { desktopLyricsSize: 1, desktopLyricsOpacity: .92, desktopLyricsY: .76 },
    playQueue: overrides.playQueue || [{ name: 'Song A', artist: 'Artist B' }],
    currentIdx: 0,
    playing: overrides.playing !== false,
    audio: Object.assign({ currentTime: 5, duration: 60, playbackRate: 1 }, overrides.audio || {}),
    lyricsLines: lyricsLines,
    currentLyricSong: () => ({ name: 'Song A', artist: 'Artist B' }),
    songCoverSrc: () => '',
    stageLyrics: null,
    beatPulse: 0,
    bass: 0,
    djMode: null,
    currentDjBeatMap: null,
    currentBeatMap: null,
    lyricsHasNativeKaraoke: false,
    clampRange: (v, min, max) => Math.max(min, Math.min(max, Number(v) || 0)),
    isDevelopmentLockedFx: () => false,
    normalizeDesktopLyricsFps: (v) => Number(v) || 0,
    normalizeHexColor: (value, fallback) => fallback || '#d6f8ff',
    lyricFontStackForKey: () => 'Inter,"Noto Sans SC"',
    customLyricFontRecordForKey: () => null,
    lyricFontWeightValue: () => 900,
    lyricLineHeightFactor: () => 1,
    packLocalBeatMap: (map) => map,
    getAdjustedLyricPlaybackTime: (t) => t,
    currentLyricFallbackText: () => '',
    // 真实进度函数挂在 02-visual/14-stage-lyrics-rendering.js，这里用可预期的桩。
    getLyricLineProgress: () => .5,
    document: {
      hidden: false,
      addEventListener() {},
      body: { classList: { add() {}, remove() {}, toggle() {} } },
      documentElement: { classList: { add() {}, remove() {}, toggle() {} }, style: { setProperty() {} } },
      getElementById: () => null,
      querySelectorAll: () => [],
    },
    window: { matchMedia: () => ({ matches: false }), addEventListener() {}, desktopWindow: {} },
    performance: { now: () => 10000 },
    setInterval: (cb) => { if (typeof cb === 'function') calls.intervals.push(cb); return 0; },
    clearInterval: () => {},
    setTimeout: () => 0,
    clearTimeout: () => {},
    console, Object, Promise, Math, Number, String, Array, JSON, isFinite, parseInt, parseFloat,
  };
  vm.createContext(sandbox);
  vm.runInContext(read(PRODUCER_REL), sandbox);
  // 模块内部自行声明了 getDesktopWindowApi（上下文全局函数会覆盖注入的同名属性），
  // 运行后重新指向测试桥，push 路径才会真正把 payload 交给 updateDesktopLyrics。
  sandbox.getDesktopWindowApi = () => ({
    updateDesktopLyrics: (payload) => { calls.lyrics.push(payload); return Promise.resolve({ ok: true }); },
  });
  return { sandbox, calls };
}

test('①a payload 含逐字：line 形状完整、words 数值化、旧字段不丢', () => {
  const words = [
    { text: '你', t: 5, d: .5, c0: 0, c1: 1 },
    { text: '好', t: 5.5, d: .5, c0: 1, c1: 2 },
    { text: '世', t: 6, d: .5, c0: 2, c1: 3 },
    { text: '界', t: 6.5, d: .5, c0: 3, c1: 4 },
  ];
  const { sandbox } = buildProducerSandbox({
    lyricsLines: [
      { t: 5, text: '你好世界', duration: 2, charCount: 4, words, source: 'yrc-word' },
      { t: 7, text: '下一句', duration: 2, charCount: 3 },
    ],
  });
  const payload = sandbox.desktopLyricsPayload(false, false);
  assert.equal(payload.text, '你好世界');
  assert.equal(typeof payload.progress, 'number');
  assert.equal(payload.progressSpan, 2);
  assert.ok(Object.prototype.hasOwnProperty.call(payload, 'title'));
  assert.ok(Object.prototype.hasOwnProperty.call(payload, 'artist'));
  assert.ok(Object.prototype.hasOwnProperty.call(payload, 'playing'));
  const line = payload.line;
  assert.ok(line, '必须有 line 模型');
  assert.equal(line.text, '你好世界');
  assert.equal(line.start, 5);
  assert.equal(line.end, 7);
  assert.equal(line.duration, 2);
  assert.equal(line.index, 0);
  assert.equal(line.charCount, 4);
  assert.equal(JSON.stringify(line.words), JSON.stringify([
    { text: '你', start: 5, duration: .5, c0: 0, c1: 1 },
    { text: '好', start: 5.5, duration: .5, c0: 1, c1: 2 },
    { text: '世', start: 6, duration: .5, c0: 2, c1: 3 },
    { text: '界', start: 6.5, duration: .5, c0: 3, c1: 4 },
  ]));
  assert.equal(line.wordsDegraded, false);
});

test('①b payload 无逐字：line.words 为空数组，文本与进度照旧', () => {
  const { sandbox } = buildProducerSandbox({
    lyricsLines: [
      { t: 5, text: '纯行级', duration: 2, charCount: 3 },
      { t: 7, text: '下一句', duration: 2, charCount: 3 },
    ],
  });
  const payload = sandbox.desktopLyricsPayload(false, false);
  assert.equal(payload.text, '纯行级');
  assert.ok(payload.line, '无逐字也要给出可用行模型');
  assert.equal(payload.line.words.length, 0);
  assert.equal(payload.line.wordsDegraded, false);
  assert.equal(payload.line.translation, '');
});

test('①c 共享 words 的多时间戳行：降级为空逐字且不改写上游 words', () => {
  const sharedWords = [
    { text: '歌', t: 1, d: .5, c0: 0, c1: 1 },
  ];
  const lines = [
    { t: 5, text: '重复句', duration: 2, charCount: 3, words: sharedWords },
    { t: 9, text: '重复句', duration: 2, charCount: 3, words: sharedWords },
  ];
  // 直接用同一引用构造，模拟旁挂解析的共享数组缺陷
  const { sandbox } = buildProducerSandbox({ lyricsLines: lines });
  const before = sharedWords.map((w) => ({ ...w }));
  const payload = sandbox.desktopLyricsPayload(false, false);
  assert.ok(payload.line);
  assert.equal(payload.line.wordsDegraded, true);
  assert.equal(payload.line.words.length, 0, '共享 words 必须降级为空');
  assert.equal(JSON.stringify(sharedWords), JSON.stringify(before), '不得改写上游逐字对象');
});

test('①d 无歌词行时 line 为 null，页面应回退标题单行', () => {
  const { sandbox } = buildProducerSandbox({ lyricsLines: [], playing: false });
  const payload = sandbox.desktopLyricsPayload(false, false);
  assert.equal(payload.line, null);
  assert.equal(typeof payload.text, 'string');
});

// —— ② preload 桥 ——

function loadPreload() {
  const listeners = {};
  const exposed = {};
  const ipcRenderer = {
    on(channel, listener) { (listeners[channel] = listeners[channel] || []).push(listener); },
    removeListener(channel, listener) {
      const list = listeners[channel] || [];
      const at = list.indexOf(listener);
      if (at >= 0) list.splice(at, 1);
    },
    invoke() { return Promise.resolve({ ok: true }); },
  };
  const electron = {
    contextBridge: { exposeInMainWorld: (key, value) => { exposed[key] = value; } },
    ipcRenderer,
  };
  const sandbox = {
    require: (name) => (name === 'electron' ? electron : undefined),
    console, Object, Promise, Math, Number, String, Array, JSON, isFinite,
  };
  vm.createContext(sandbox);
  vm.runInContext(read(PRELOAD_REL), sandbox);
  return { exposed, listeners };
}

test('②a onLyricsState 原样转发 payload 给回调', () => {
  const { exposed, listeners } = loadPreload();
  assert.equal(typeof exposed.desktopOverlay.onLyricsState, 'function');
  const received = [];
  exposed.desktopOverlay.onLyricsState((payload) => received.push(payload));
  const raw = { text: '你好', progress: .3, line: { text: '你好', words: [{ text: '你', c0: 0, c1: 1 }] } };
  listeners['stellaflix-desktop-lyrics-state'].forEach((listener) => listener({}, raw));
  assert.equal(received.length, 1);
  assert.equal(received[0], raw, '桥必须原样转发，不得吞字段');
});

test('②b 码点下标折算为 UTF-16 码元偏移（代理对（辅助平面汉字）场景）', () => {
  const { exposed } = loadPreload();
  const text = 'a\u{20000}b';
  // 旁挂解析按码点生成下标：辅助平面汉字是 1 个码点但 2 个 UTF-16 码元
  const line = exposed.desktopOverlay.normalizeLyricsLine({
    text,
    start: 0,
    end: 1,
    words: [
      { text: 'a', start: 0, duration: .2, c0: 0, c1: 1 },
      { text: '\u{20000}', start: .2, duration: .2, c0: 1, c1: 2 },
      { text: 'b', start: .4, duration: .2, c0: 2, c1: 3 },
    ],
  });
  assert.ok(line);
  assert.equal(line.words.length, 3);
  line.words.forEach((w) => assert.equal(text.slice(w.c0, w.c1), w.text, '切片必须还原逐字文本'));
  assert.deepEqual(line.words.map((w) => [w.c0, w.c1]), [[0, 1], [1, 3], [3, 4]]);
});

test('②c 畸形逐字丢弃 / 越界夹取 / 空输入不报错', () => {
  const { exposed } = loadPreload();
  assert.equal(exposed.desktopOverlay.normalizeLyricsLine(null), null);
  const line = exposed.desktopOverlay.normalizeLyricsLine({
    text: '甲乙',
    start: 1,
    end: 3,
    words: [
      { text: '', start: 1, duration: .1, c0: 0, c1: 0 },
      { text: '甲', start: 1, duration: 0, c0: -5, c1: 99 },
      { text: '乙', start: 2, duration: -1, c0: 1, c1: 2 },
      { text: '丙', start: 2, duration: .2, c0: 9, c1: 10 },
    ],
  });
  assert.equal(line.words.length, 2);
  assert.equal(line.words[0].text, '甲');
  assert.ok(line.words[0].c0 >= 0 && line.words[0].c1 <= 2, '越界下标被夹到文本长度内');
  assert.equal(line.words[1].duration, 0, '负时长归零而不是抛错');
  assert.equal(line.wordsDegraded, false);
});

// —— ③ 进度边界 ——

test('③ wordFillFraction 边界：行首 / 行尾 / 超出 / 退化区间', () => {
  const { exposed } = loadPreload();
  assert.equal(exposed.desktopOverlay.wordFillFraction(0, 1, 0), 0, '行首未到为 0');
  assert.equal(exposed.desktopOverlay.wordFillFraction(0, 1, 1), 1, '行尾已过为 1');
  assert.equal(exposed.desktopOverlay.wordFillFraction(0, 1, -3), 0, '小于 0 夹到 0');
  assert.equal(exposed.desktopOverlay.wordFillFraction(0, 1, 9), 1, '大于 1 夹到 1');
  assert.ok(Math.abs(exposed.desktopOverlay.wordFillFraction(.2, .4, .3) - .5) < 1e-9, '区间内线性');
  assert.equal(exposed.desktopOverlay.wordFillFraction(.2, .2, .1), 0, '零宽区间未到达为 0');
  assert.equal(exposed.desktopOverlay.wordFillFraction(.2, .2, .2), 1, '零宽区间到达即满');
  assert.equal(exposed.desktopOverlay.wordFillFraction(NaN, NaN, NaN), 1, '非法数值按 0 处理，零宽区间视为已到达');
});

// —— ④ 页面渲染 ——

function fakeTextNode(text) {
  return { nodeType: 3, textContent: String(text), children: [] };
}

function fakeElement(tag) {
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    className: '',
    style: { setProperty(name, value) { this[name] = value; } },
    attributes: {},
    children: [],
    _text: '',
    classList: {
      add(...names) { const set = new Set(el.className.split(/\s+/).filter(Boolean)); names.forEach((n) => set.add(n)); el.className = [...set].join(' '); },
      remove(...names) { const set = new Set(el.className.split(/\s+/).filter(Boolean)); names.forEach((n) => set.delete(n)); el.className = [...set].join(' '); },
      toggle(name, force) { const has = el.className.split(/\s+/).includes(name); const on = force == null ? !has : !!force; if (on) el.classList.add(name); else el.classList.remove(name); },
      contains(name) { return el.className.split(/\s+/).includes(name); },
    },
    setAttribute(name, value) { el.attributes[name] = String(value); },
    getAttribute(name) { return name in el.attributes ? el.attributes[name] : null; },
    appendChild(child) { el.children.push(child); return child; },
    removeChild(child) { const at = el.children.indexOf(child); if (at >= 0) el.children.splice(at, 1); return child; },
    addEventListener() {},
    getBoundingClientRect() { return { left: 0, top: 0, right: 400, bottom: 60, width: 400, height: 60 }; },
    getContext() { return fakeCtx(); },
  };
  Object.defineProperty(el, 'firstChild', { get: () => el.children[0] || null });
  Object.defineProperty(el, 'textContent', {
    get() {
      if (!el.children.length) return el._text;
      return el.children.map((child) => child.textContent || '').join('');
    },
    set(value) { el.children = []; el._text = String(value); },
  });
  return el;
}

function fakeCtx() {
  return {
    font: '',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineJoin: '',
    filter: '',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {}, restore() {}, setTransform() {}, translate() {}, scale() {},
    beginPath() {}, arc() {}, fill() {}, stroke() {},
    measureText(text) {
      const size = parseFloat(this.font) || 16;
      return { width: String(text || '').length * size * .6 };
    },
    fillText() {}, strokeText() {},
    createRadialGradient() { return { addColorStop() {} }; },
  };
}

function loadDesktopLyricsPage() {
  const html = read(PAGE_REL);
  const match = html.match(/<script>\s*([\s\S]*?)\s*<\/script>/);
  assert.ok(match, '页面缺少脚本块');
  const els = {
    fx: fakeElement('canvas'), stage: fakeElement('div'), lyricViewport: fakeElement('div'),
    line: fakeElement('div'), lockHint: fakeElement('div'), lockText: fakeElement('span'),
    closeLyricsBtn: fakeElement('button'),
  };
  let rafQueue = [];
  const sandbox = {
    document: {
      hidden: false,
      body: fakeElement('body'),
      documentElement: fakeElement('html'),
      getElementById: (id) => els[id] || null,
      createElement: (tag) => fakeElement(tag),
      createTextNode: fakeTextNode,
      addEventListener() {},
      fonts: null,
    },
    innerWidth: 920,
    innerHeight: 190,
    devicePixelRatio: 1,
    performance: { now: () => 10000 },
    requestAnimationFrame: (cb) => { rafQueue.push(cb); return rafQueue.length; },
    cancelAnimationFrame() {},
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    URLSearchParams,
    location: { search: '' },
    addEventListener() {},
    console, Object, Promise, Math, Number, String, Array, JSON, isFinite, parseInt, parseFloat,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.window.desktopOverlay = {
    normalizeLyricsLine: (line) => getPageBridge().normalizeLyricsLine(line),
    wordFillFraction: (p0, p1, p) => getPageBridge().wordFillFraction(p0, p1, p),
  };
  vm.createContext(sandbox);
  vm.runInContext(match[1], sandbox);
  function pumpRAF(nowMs) {
    const queue = rafQueue;
    rafQueue = [];
    queue.forEach((cb) => cb(nowMs));
  }
  return { sandbox, els, pumpRAF };
}

let pageBridgeCache = null;
function getPageBridge() {
  if (!pageBridgeCache) pageBridgeCache = loadPreload().exposed.desktopOverlay;
  return pageBridgeCache;
}

test('④a 页面逐字组装：词 span + 间隔文本节点，拼接等于原文本', () => {
  const { sandbox, els } = loadDesktopLyricsPage();
  sandbox.__stellaflixDesktopLyricsApplyState({
    enabled: true,
    text: '你好 世界',
    progress: 0,
    progressSpan: 2,
    playing: true,
    highlightFollow: false,
    colors: { primary: '#f6fdff', secondary: '#a8f6ff', highlight: '#fff0b8', glow: '#9cffdf' },
    line: {
      text: '你好 世界',
      start: 5,
      end: 7,
      duration: 2,
      index: 0,
      charCount: 6,
      translation: 'Hello world',
      words: [
        { text: '你', start: 5, duration: .4, c0: 0, c1: 1 },
        { text: '好', start: 5.4, duration: .4, c0: 1, c1: 2 },
        { text: '世界', start: 5.8, duration: .8, c0: 3, c1: 5 },
      ],
    },
  });
  const line = els.line;
  assert.ok(line.classList.contains('words'), '有逐字时进入逐字模式');
  const spans = line.children.filter((child) => child.className === 'w');
  assert.equal(spans.length, 3, '三个词各一个 span');
  assert.equal(line.textContent, '你好 世界', '拼接必须还原整行文本');
  assert.equal(line.getAttribute('data-text'), '你好 世界');
});

test('④b 无逐字回退单行渲染，不残留词 span', () => {
  const { sandbox, els } = loadDesktopLyricsPage();
  const base = {
    enabled: true, progress: .5, progressSpan: 2, playing: true, highlightFollow: false,
    colors: { primary: '#f6fdff', secondary: '#a8f6ff', highlight: '#fff0b8', glow: '#9cffdf' },
  };
  sandbox.__stellaflixDesktopLyricsApplyState(Object.assign({}, base, {
    text: '先有词', line: { text: '先有词', start: 0, end: 2, duration: 2, charCount: 3, words: [{ text: '先', start: 0, duration: 1, c0: 0, c1: 1 }] },
  }));
  assert.equal(els.line.children.filter((child) => child.className === 'w').length, 1);
  sandbox.__stellaflixDesktopLyricsApplyState(Object.assign({}, base, { text: '后无词', line: null }));
  assert.ok(!els.line.classList.contains('words'), '无逐字必须退出逐字模式');
  assert.equal(els.line.textContent, '后无词', '无逐字维持单行渲染');
  assert.equal(els.line.children.filter((child) => child.className === 'w').length, 0);
});

test('④c 高亮开启时词状态随进度推进（未开始 / 部分 / 全过）', () => {
  const { sandbox, els, pumpRAF } = loadDesktopLyricsPage();
  sandbox.__stellaflixDesktopLyricsApplyState({
    enabled: true,
    text: '甲乙丙',
    progress: .5,
    progressSpan: 3,
    playing: false,
    highlightFollow: true,
    colors: { primary: '#111111', secondary: '#222222', highlight: '#ffcc00', glow: '#333333' },
    line: {
      text: '甲乙丙',
      start: 0,
      end: 3,
      duration: 3,
      charCount: 3,
      words: [
        { text: '甲', start: 0, duration: 1, c0: 0, c1: 1 },
        { text: '乙', start: 1, duration: 1, c0: 1, c1: 2 },
        { text: '丙', start: 2, duration: 1, c0: 2, c1: 3 },
      ],
    },
  });
  const spans = els.line.children.filter((child) => child.className === 'w');
  assert.equal(spans.length, 3);
  pumpRAF(10000);
  assert.equal(spans[0].style.color, 'rgb(255,204,0)', '已完成的词用高亮色');
  assert.ok(String(spans[1].style.background).includes('rgb(255,204,0)'), '进行中的词用裁剪渐变');
  assert.equal(spans[2].style.color, 'rgb(17,17,17)', '未到的词保持基础色');
});

test('④d 高亮关闭时逐字模式与旧单行观感一致（统一基础色）', () => {
  const { sandbox, els, pumpRAF } = loadDesktopLyricsPage();
  sandbox.__stellaflixDesktopLyricsApplyState({
    enabled: true,
    text: '甲乙',
    progress: 1,
    progressSpan: 2,
    playing: false,
    highlightFollow: false,
    colors: { primary: '#abcdef', secondary: '#a8f6ff', highlight: '#fff0b8', glow: '#9cffdf' },
    line: {
      text: '甲乙',
      start: 0,
      end: 2,
      duration: 2,
      charCount: 2,
      words: [
        { text: '甲', start: 0, duration: 1, c0: 0, c1: 1 },
        { text: '乙', start: 1, duration: 1, c0: 1, c1: 2 },
      ],
    },
  });
  pumpRAF(10000);
  const spans = els.line.children.filter((child) => child.className === 'w');
  spans.forEach((span) => assert.equal(span.style.color, 'rgb(171,205,239)', '关闭高亮时不着高亮色'));
});

// —— ⑤ P2-1：词区间按时间轴 ——

test('⑤a 词时长比例与宽度比例不同时，fill 边界按时间轴而非水平宽度', () => {
  const { sandbox, els, pumpRAF } = loadDesktopLyricsPage();
  sandbox.__stellaflixDesktopLyricsApplyState({
    enabled: true,
    text: '甲乙',
    progress: .3,
    progressSpan: 4,
    playing: false,
    highlightFollow: true,
    colors: { primary: '#111111', secondary: '#222222', highlight: '#ffcc00', glow: '#333333' },
    line: {
      text: '甲乙',
      start: 0,
      end: 4,
      duration: 4,
      index: 0,
      charCount: 2,
      // 「甲」只占 0..0.5 秒（时间 1/8），但宽度占一半；「乙」占 0.5..4 秒。
      words: [
        { text: '甲', start: 0, duration: .5, c0: 0, c1: 1 },
        { text: '乙', start: .5, duration: 3.5, c0: 1, c1: 2 },
      ],
    },
  });
  const spans = els.line.children.filter((child) => child.className === 'w');
  assert.equal(spans.length, 2);
  pumpRAF(10000);
  assert.equal(spans[0].style.color, 'rgb(255,204,0)', '甲按时间已结束，应为完成态');
  assert.equal(spans[0].style.background, 'none', '完成态不保留裁剪渐变');
  assert.ok(String(spans[1].style.background).includes('rgb(255,204,0)'), '乙按时间进行中，应为裁剪渐变');
});

test('⑤b 行/词时间数据缺失时回退水平宽度占比', () => {
  const { sandbox, els, pumpRAF } = loadDesktopLyricsPage();
  sandbox.__stellaflixDesktopLyricsApplyState({
    enabled: true,
    text: '甲乙',
    progress: .3,
    progressSpan: 4,
    playing: false,
    highlightFollow: true,
    colors: { primary: '#111111', secondary: '#222222', highlight: '#ffcc00', glow: '#333333' },
    line: {
      text: '甲乙',
      start: 0,
      end: 0,
      duration: 0,
      index: 0,
      charCount: 2,
      words: [
        { text: '甲', c0: 0, c1: 1 },
        { text: '乙', c0: 1, c1: 2 },
      ],
    },
  });
  const spans = els.line.children.filter((child) => child.className === 'w');
  pumpRAF(10000);
  // 时间跨度为 0，只能按宽度：两词各占一半，progress .3 落在「甲」内且未完成。
  assert.ok(String(spans[0].style.background).includes('linear-gradient'), '回退宽度占比后「甲」应为部分填充');
  assert.notEqual(spans[0].style.color, 'rgb(255,204,0)', '部分填充不得着完成色');
});

test('⑤c 有关键词模式但无有效词 span 时不加 words 类', () => {
  const { sandbox, els } = loadDesktopLyricsPage();
  sandbox.__stellaflixDesktopLyricsApplyState({
    enabled: true,
    text: '甲乙',
    progress: .1,
    progressSpan: 2,
    playing: false,
    highlightFollow: true,
    colors: { primary: '#111111', secondary: '#222222', highlight: '#ffcc00', glow: '#333333' },
    line: {
      text: '甲乙',
      start: 0,
      end: 2,
      duration: 2,
      index: 0,
      charCount: 2,
      words: [
        { text: '', start: 0, duration: 1, c0: 0, c1: 0 },
        { text: '丙', start: 0, duration: 1, c0: 9, c1: 9 },
      ],
    },
  });
  assert.ok(!els.line.classList.contains('words'), '没有有效词 span 必须退出逐字模式');
  assert.equal(els.line.textContent, '甲乙', '仍应完整渲染整行文本');
});

// —— ⑥ P2-2：码点口径全链同坐标系 ——

test('⑥a 生产者把码点下标折算为 UTF-16 码元偏移（辅助平面字符）', () => {
  const text = 'a\u{20000}b';
  const { sandbox } = buildProducerSandbox({
    lyricsLines: [
      { t: 0, text, duration: 4, charCount: 3, words: [
        { text: 'a', t: 0, d: 1, c0: 0, c1: 1 },
        { text: '\u{20000}', t: 1, d: 2, c0: 1, c1: 2 },
        { text: 'b', t: 3, d: 1, c0: 2, c1: 3 },
      ]},
      { t: 4, text: '下一句', duration: 2, charCount: 3 },
    ],
    audio: { currentTime: 1.5, duration: 6, playbackRate: 1 },
  });
  const payload = sandbox.desktopLyricsPayload(false, false);
  assert.equal(payload.line.text, text);
  assert.equal(JSON.stringify(payload.line.words.map((w) => [w.c0, w.c1])), JSON.stringify([[0, 1], [1, 3], [3, 4]]));
  payload.line.words.forEach((w) => assert.equal(text.slice(w.c0, w.c1), w.text, '切片必须还原逐字文本'));
});

test('⑥b 端到端：producer 时间轴进度 → preload → 页面词区间 fill 一致（辅助平面字符）', () => {
  const text = 'a\u{20000}b';
  const { sandbox } = buildProducerSandbox({
    lyricsLines: [
      { t: 0, text, duration: 4, charCount: 3, words: [
        { text: 'a', t: 0, d: 1, c0: 0, c1: 1 },
        { text: '\u{20000}', t: 1, d: 2, c0: 1, c1: 2 },
        { text: 'b', t: 3, d: 1, c0: 2, c1: 3 },
      ]},
      { t: 4, text: '下一句', duration: 2, charCount: 3 },
    ],
    audio: { currentTime: 1.5, duration: 6, playbackRate: 1 },
  });
  const payload = sandbox.desktopLyricsPayload(false, false);
  assert.equal(payload.progress, .375, '有逐字时生产者按时间轴给出整行进度');
  assert.equal(JSON.stringify(payload.line.words.map((w) => [w.c0, w.c1])), JSON.stringify([[0, 1], [1, 3], [3, 4]]));
  const normalized = getPageBridge().normalizeLyricsLine(payload.line);
  assert.equal(
    JSON.stringify(normalized.words.map((w) => [w.c0, w.c1])),
    JSON.stringify([[0, 1], [1, 3], [3, 4]]),
    'preload 不得对已正确的下标二次换算'
  );
  const { sandbox: page, els, pumpRAF } = loadDesktopLyricsPage();
  page.__stellaflixDesktopLyricsApplyState({
    enabled: true,
    text: payload.text,
    progress: payload.progress,
    progressSpan: payload.progressSpan,
    playing: false,
    highlightFollow: true,
    colors: { primary: '#111111', secondary: '#222222', highlight: '#ffcc00', glow: '#333333' },
    line: normalized,
  });
  const spans = els.line.children.filter((child) => child.className === 'w');
  assert.equal(spans.length, 3);
  assert.equal(spans.map((span) => span.textContent).join(''), text, '词 span 拼接必须还原原文');
  pumpRAF(10000);
  // 时间区间 a[0,.25] / 𠀀[.25,.75] / b[.75,1]，progress .375 → a 完成、𠀀 半程、b 未到。
  assert.equal(spans[0].style.color, 'rgb(255,204,0)', 'a 应为完成态');
  assert.ok(String(spans[1].style.background).includes('rgb(255,204,0)'), '辅助平面词应为部分填充');
  assert.equal(spans[2].style.color, 'rgb(17,17,17)', 'b 应为未到达态');
});

// —— ⑦ B4 返修：数据推送门控纳入任务栏歌词 ——

test('⑦a 仅任务栏歌词开启（桌面浮窗关）时，保活 interval 仍持续推送当前句', () => {
  const { calls } = buildProducerSandbox({
    fx: { desktopLyrics: false, taskbarLyrics: true, desktopLyricsFps: 60 },
  });
  assert.ok(calls.intervals.length >= 1, '应捕获桌面浮窗保活 interval');
  calls.lyrics.length = 0;
  calls.intervals.forEach((cb) => cb());
  assert.ok(calls.lyrics.length >= 1, 'taskbarLyrics 单独开启必须触发 updateDesktopLyrics 推送');
  assert.equal(calls.lyrics[0].enabled, false, 'payload.enabled 仍只反映桌面浮窗，不冒充已开启');
});

test('⑦b 两个开关都关时保活 interval 不推送（不回归）', () => {
  const { calls } = buildProducerSandbox({
    fx: { desktopLyrics: false, taskbarLyrics: false, desktopLyricsFps: 60 },
  });
  calls.lyrics.length = 0;
  calls.intervals.forEach((cb) => cb());
  assert.equal(calls.lyrics.length, 0, '无桌面歌词面时必须保持静默');
});
