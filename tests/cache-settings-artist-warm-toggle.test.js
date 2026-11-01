'use strict';

// 批E-4：控制台「缓存与存储」里的联网补全开关回归。
// 为什么单独测：这是全应用唯一会让程序主动访问第三方的功能，开关必须可见、可关、状态可读，
// 而且控制台模块只许转调执行体（window.stellaMlibWarm），不许复制一份抓取判断。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createFakeDom } = require('./helpers/mlib-fake-dom');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'modules', '07-fx', '08-cache-storage-settings.js'), 'utf8');
const INDEX_SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');

/**
 * 造一个只有开关面板的最小 DOM，并装载控制台模块。
 * @param {object|null} warm 执行体桩；null 表示「不可用」。
 * @returns {object} fake DOM。
 */
function bootPanel(warm) {
  const fake = createFakeDom({
    mount: [{
      tag: 'div', id: 'artist-warm-panel', children: [
        { tag: 'b', id: 'artist-warm-state', text: '读取中…' },
        { tag: 'button', id: 'artist-warm-toggle', text: '切换' },
        { tag: 'button', id: 'artist-warm-run', text: '立即补一轮' },
      ],
    }],
  });
  if (warm) fake.win.stellaMlibWarm = warm;
  fake.win.loadScript(SRC, '08-cache-storage-settings.js');
  return fake;
}

/**
 * 造一个执行体桩，记录调用。
 * @param {boolean} initial 初始开关。
 * @returns {object} 桩。
 */
function makeWarm(initial) {
  const state = { enabled: !!initial, setCalls: [], runCalls: 0 };
  return {
    isEnabled: () => state.enabled,
    setEnabled: (v) => { state.enabled = !!v; state.setCalls.push(!!v); },
    runNow: () => { state.runCalls += 1; return Promise.resolve({ done: 2, attempted: 2 }); },
    status: () => ({ enabled: state.enabled }),
    __state: state,
  };
}

const textOf = (f, id) => f.win.document.getElementById(id).textContent;

test('① 打开面板即反映当前状态（开 → 已开启 / 钮写「关闭」）', () => {
  const warm = makeWarm(true);
  const f = bootPanel(warm);
  f.win.refreshStellaflixArtistWarmState();
  assert.equal(textOf(f, 'artist-warm-state'), '已开启');
  assert.equal(textOf(f, 'artist-warm-toggle'), '关闭', '开着时钮应显示「关闭」，点它才是关');
  assert.equal(f.win.document.getElementById('artist-warm-run').disabled, false);
});

test('② 点切换：真的把执行体关掉，面板同步', () => {
  const warm = makeWarm(true);
  const f = bootPanel(warm);
  f.win.refreshStellaflixArtistWarmState();
  f.win.toggleStellaflixArtistWarm();
  assert.deepEqual(warm.__state.setCalls, [false], '必须把 false 传给执行体');
  assert.equal(textOf(f, 'artist-warm-state'), '已关闭');
  assert.equal(textOf(f, 'artist-warm-toggle'), '开启');
});

test('③ 关掉后「立即补一轮」被禁且点了也不执行', () => {
  const warm = makeWarm(true);
  const f = bootPanel(warm);
  f.win.toggleStellaflixArtistWarm(); // true → false
  assert.equal(f.win.document.getElementById('artist-warm-run').disabled, true, '关着时手动补必须禁用');
  f.win.runStellaflixArtistWarmNow();
  assert.equal(warm.__state.runCalls, 0, '关着时点补全不许真的发请求（否则「关闭」形同虚设）');
});

test('④ 开着时手动补一轮：跑一次并把结果写回面板', async () => {
  const warm = makeWarm(true);
  const f = bootPanel(warm);
  f.win.refreshStellaflixArtistWarmState();
  f.win.runStellaflixArtistWarmNow();
  assert.equal(warm.__state.runCalls, 1);
  assert.equal(textOf(f, 'artist-warm-state'), '补全中…');
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(textOf(f, 'artist-warm-state'), '已补 2 位');
});

test('⑤ 执行体缺席（纯浏览器/旧壳）：显示「不可用」，两颗钮都禁用', () => {
  const f = bootPanel(null);
  const ok = f.win.refreshStellaflixArtistWarmState();
  assert.equal(ok, false);
  assert.equal(textOf(f, 'artist-warm-state'), '不可用');
  assert.equal(f.win.document.getElementById('artist-warm-toggle').disabled, true);
  assert.equal(f.win.document.getElementById('artist-warm-run').disabled, true);
  // 缺席时点钮不应抛（内联 onclick 会直接打到这里）
  f.win.toggleStellaflixArtistWarm();
  f.win.runStellaflixArtistWarmNow();
});

test('⑥ 挂点守卫：index.html 里有面板与两颗钮，且 onclick 指向显式挂到 window 的函数', () => {
  assert.match(INDEX_SRC, /id="artist-warm-state"/);
  assert.match(INDEX_SRC, /id="artist-warm-toggle"[\s\S]{0,120}onclick="toggleStellaflixArtistWarm\(\)"/);
  assert.match(INDEX_SRC, /id="artist-warm-run"[\s\S]{0,120}onclick="runStellaflixArtistWarmNow\(\)"/);
  // 内联 onclick 只认全局：块内 function 靠 Annex B 泄漏不可靠，必须显式挂。
  assert.match(SRC, /window\.toggleStellaflixArtistWarm = toggleStellaflixArtistWarm/);
  assert.match(SRC, /window\.runStellaflixArtistWarmNow = runStellaflixArtistWarmNow/);
});

test('⑦ 控制台模块只许转调，不许复制一份抓取判断', () => {
  assert.equal(SRC.includes('/api/artist/enrich'), false, '抓取逻辑只在 04-shelf/08，控制台不得再写一份');
  assert.equal(SRC.includes('ARTIST_WARM_LIMIT'), false, '限额也只许有一份真相源');
  assert.match(SRC, /window\.stellaMlibWarm/, '必须经执行体的面读写状态');
});
