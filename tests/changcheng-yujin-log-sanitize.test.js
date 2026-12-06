'use strict';

/**
 * 「长城·余烬」Batch E1 契约：日志 URL 脱敏与 __sfv_failed_* 生命周期。
 *
 * 覆盖：
 *   1) source-adapter-core.urlSummary：合法带 token URL 的 query/hash 不外泄；
 *   2) urlSummary 解析失败兜底（safeUrlSummaryFallback）：只输出 scheme://host[:port]，
 *      畸形 URL 里夹带的 token/query/userinfo 一律不进日志；
 *   3) player.openUrl/openFile/prepareForPlay 入口与 close 必须清除
 *      __sfv_failed_url / __sfv_failed_playUrl，失败当次仍保留（DevTools 可见）。
 *
 * 运行：node --test tests/changcheng-yujin-log-sanitize.test.js
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

// ---------------------------------------------------------------- URL 摘要

function loadCore() {
  const sb = { console, Buffer, URL };
  sb.window = sb; sb.globalThis = sb;
  sb.location = { href: 'http://127.0.0.1:3000/', origin: 'http://127.0.0.1:3000' };
  vm.createContext(sb);
  vm.runInContext(read('public/video/source-adapter-core.js'), sb);
  return sb.StellaflixVideo.sourceAdapterCore;
}

test('urlSummary：合法带 token URL 只保留结构，query/hash 不外泄', () => {
  const SAC = loadCore();
  const TOKEN = 'SECRET-TOKEN-ABCDEF';
  const s = SAC.urlSummary(
    'https://cdn.example.com:8443/media/file.m3u8?token=' + TOKEN + '&sig=SIGN#frag'
  );
  assert.equal(s, 'https://cdn.example.com:8443/media/file.m3u8?...');
  assert.ok(!s.includes(TOKEN));
  assert.ok(!s.includes('SIGN'));
  assert.ok(!s.includes('#frag'));
});

test('_urlSummaryFallback：暴露且对空值/非 URL 文本安全', () => {
  const fb = loadCore()._urlSummaryFallback;
  assert.equal(typeof fb, 'function');
  assert.equal(fb(''), '(empty)');
  assert.equal(fb(null), '(empty)');
  assert.equal(fb(undefined), '(empty)');
  // 非 URL 文本：在 ? / # 前收口
  assert.equal(fb('plain text ?token=SECRET-TOKEN-ABCDEF'), 'plain text ');
});

test('urlSummary：畸形带 token URL 走兜底，token/path 不进日志', () => {
  const SAC = loadCore();
  const TOKEN = 'SECRET-TOKEN-ABCDEF';
  // 含空格 → new URL 抛错 → parseUrl 返回 null → 安全兜底
  const s = SAC.urlSummary('http://bad host/path?token=' + TOKEN + '#x');
  assert.equal(s, 'http://bad');
  assert.ok(!s.includes(TOKEN), 'token 不得出现在兜底输出');
  assert.ok(!s.includes('/path'), '路径不得出现在兜底输出');
});

test('urlSummary：畸形 userinfo URL 兜底去掉 user:pass，仅留 authority', () => {
  const SAC = loadCore();
  const PASS = 'p@ssw0rd';
  const s = SAC.urlSummary('https://user:' + encodeURIComponent(PASS) + '@bad host/x?t=1');
  assert.ok(!s.includes('@'), 'userinfo 不得原样保留');
  assert.ok(!s.includes('t=1'), 'query 不得进入兜底输出');
  assert.ok(/^https:\/\/[^\/?#]+$/.test(s), '兜底输出必须是 scheme://authority 形态: ' + s);
});

// ---------------------------------------------------------------- 失败标记生命周期

// 复用 Batch 4 的 jsdom 播放器基座（player-core + player，媒体 API 打桩）。
function installMediaSpy(win, video) {
  const media = { cur: 0, dur: NaN, seeks: 0, pauses: 0, loads: 0, isPaused: true };
  Object.defineProperty(video, 'currentTime', {
    configurable: true,
    get() { return media.cur; },
    set(v) { media.cur = v; media.seeks++; },
  });
  Object.defineProperty(video, 'duration', {
    configurable: true,
    get() { return media.dur; },
  });
  Object.defineProperty(video, 'paused', {
    configurable: true,
    get() { return media.isPaused; },
  });
  video.play = () => { media.isPaused = false; return { catch() {} }; };
  video.pause = () => {
    media.pauses++;
    if (media.isPaused) return;
    media.isPaused = true;
    setTimeout(() => { try { video.dispatchEvent(new win.Event('pause')); } catch (e) {} }, 0);
  };
  video.load = () => { media.loads++; };
  return media;
}

function buildEnv() {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'http://localhost:3000/',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const win = dom.window;
  win.eval(read('public/video/player-core.js'));
  win.StellaflixVideo.state = {
    _space: 'video',
    getSpace() { return this._space; },
    setSpace(s) { this._space = s; },
  };
  win.StellaflixVideo.model = {
    getProgress() { return null; },
    addToLibrary() {},
    setProgress() {},
  };
  win.StellaflixVideo.watchHistory = { update() {}, formatDuration: (s) => String(s) };
  win.StellaflixVideo.online = { toast() {} };
  win.eval(read('public/video/player.js'));

  const video = win.StellaflixVideo.player.getVideoEl();
  const media = installMediaSpy(win, video);
  let blobSeq = 0;
  win.URL.createObjectURL = function () { blobSeq += 1; return 'blob:fake-' + blobSeq; };
  win.URL.revokeObjectURL = function () {};
  return { win, dom, video, media, SFV: win.StellaflixVideo };
}

test('__sfv_failed_url：失败后立即可见，下一次 openUrl 起播即清除', () => {
  const env = buildEnv();
  try {
    const g = env.win;
    assert.equal(g.__sfv_failed_url, undefined);

    env.SFV.player.openUrl('https://cdn.example.com/a.mp4', { id: 'A', title: 'A' });
    assert.equal(g.__sfv_failed_url, undefined, '新起播不应残留旧失败标记');

    env.video.dispatchEvent(new env.win.Event('error')); // 模拟媒体 error
    assert.equal(g.__sfv_failed_url, 'https://cdn.example.com/a.mp4', '失败时标记必须可见');

    env.SFV.player.openUrl('https://cdn.example.com/b.mp4', { id: 'B', title: 'B' });
    assert.equal(g.__sfv_failed_url, undefined, '下一次起播必须清除失败标记');
    assert.equal(g.__sfv_failed_playUrl, undefined);
  } finally {
    env.dom.window.close();
  }
});

test('__sfv_failed_url：openFile 与 prepareForPlay 入口同样清除', () => {
  const env = buildEnv();
  try {
    const g = env.win;

    env.SFV.player.openUrl('https://cdn.example.com/a.mp4', { id: 'A', title: 'A' });
    env.video.dispatchEvent(new env.win.Event('error'));
    assert.ok(g.__sfv_failed_url, '前置：失败标记已写入');

    env.SFV.player.openFile(new env.win.Blob(['x']));
    assert.equal(g.__sfv_failed_url, undefined, 'openFile 必须清除失败标记');

    env.SFV.player.openUrl('https://cdn.example.com/c.mp4', { id: 'C', title: 'C' });
    env.video.dispatchEvent(new env.win.Event('error'));
    assert.ok(g.__sfv_failed_url, '前置：再次失败标记已写入');

    env.SFV.player.prepareForPlay('D', 'D');
    assert.equal(g.__sfv_failed_url, undefined, 'prepareForPlay 必须清除失败标记');
  } finally {
    env.dom.window.close();
  }
});

test('__sfv_failed_url：close 关闭播放器时清除', () => {
  const env = buildEnv();
  try {
    const g = env.win;
    env.SFV.player.openUrl('https://cdn.example.com/a.mp4', { id: 'A', title: 'A' });
    env.video.dispatchEvent(new env.win.Event('error'));
    assert.ok(g.__sfv_failed_url, '前置：失败标记已写入');

    env.SFV.player.close();
    assert.equal(g.__sfv_failed_url, undefined, 'close 必须清除失败标记');
    assert.equal(g.__sfv_failed_playUrl, undefined);
  } finally {
    env.dom.window.close();
  }
});
