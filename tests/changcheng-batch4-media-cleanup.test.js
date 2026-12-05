'use strict';

/**
 * 「长城」Batch 4 契约：切换来源时的旧媒体清理与三处泄漏修复。
 *
 * 覆盖：
 *   1) player.openEmbed / prepareForPlay：切换前旧 <video> 被暂停且 src 清空（防双音轨、后台缓冲）；
 *   2) player.openFile：本进程创建的 blob: 对象 URL 在换源 / 退出时被 release，且不重复释放；
 *   3) source-adapter-mpv.open：window resize 监听注册与移除使用同一函数引用，
 *      多次起播/关闭后监听数量不增长。
 *
 * 运行：node --test tests/changcheng-batch4-media-cleanup.test.js
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 需在桩掉 global.window 之前加载：本模块以「require 时刻是否存在 window」决定宿主根，
// 若先塞假 window，工厂会挂到假对象上，导致运行期 global.stellaflixVideo/window 都取不到。
const MPV_ADAPTER = require('../public/video/source-adapter-mpv.js');

// 模拟媒体元素并统计 pause/load/seek 次数（jsdom 未实现媒体控制方法）。
// pause 事件按真实浏览器语义异步派发：同步换源完成后才到达。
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

function buildEnv(opts) {
  opts = opts || {};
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
  const progressByKey = opts.progressByKey || {};
  const defaultProgress = opts.defaultProgress !== undefined ? opts.defaultProgress : null;
  const store = { getCalls: [], progressWrites: [] };
  win.StellaflixVideo.model = {
    getProgress(id) { store.getCalls.push(id); return progressByKey[id] || defaultProgress; },
    addToLibrary() {},
    setProgress(id, pos, dur) { store.progressWrites.push({ id, pos, dur }); },
  };
  win.StellaflixVideo.watchHistory = { update() {}, formatDuration: (s) => String(s) };
  win.StellaflixVideo.online = { toast() {} };
  win.eval(read('public/video/player.js'));

  const video = win.StellaflixVideo.player.getVideoEl();
  const media = installMediaSpy(win, video);
  // jsdom 未实现 createObjectURL/revokeObjectURL，按调用记录打桩
  const revokeCalls = [];
  let blobSeq = 0;
  win.URL.createObjectURL = function () { blobSeq += 1; return 'blob:fake-' + blobSeq; };
  win.URL.revokeObjectURL = function (u) { revokeCalls.push(String(u)); };

  const fireMetadata = () => {
    media.dur = 600;
    video.dispatchEvent(new win.Event('loadedmetadata'));
  };
  const fireRaw = (name) => video.dispatchEvent(new win.Event(name));
  return { win, dom, video, media, store, revokeCalls, fireMetadata, fireRaw, SFV: win.StellaflixVideo };
}

// ---------------------------------------------------------------- embed 清理

test('openEmbed：从原生播放切入时先暂停旧媒体并清空 src（防双音轨/后台缓冲）', () => {
  const env = buildEnv({ defaultProgress: null });
  try {
    env.SFV.player.openUrl('https://cdn.example.com/a.mp4', { id: 'a', title: 'A' });
    assert.ok(env.video.getAttribute('src'), '前置：原生起播已设置 src');
    const pausesBefore = env.media.pauses;

    env.SFV.player.openEmbed('https://parser.example.com/embed', { id: 'e1', title: 'E' });

    assert.ok(env.media.pauses > pausesBefore, 'openEmbed 必须在隐藏前暂停旧媒体');
    assert.ok(!env.video.getAttribute('src'), 'openEmbed 必须清空旧 src，停止后台缓冲');
    assert.equal(env.video.style.display, 'none', '前置：embed 态隐藏原生 video');
  } finally {
    env.dom.window.close();
  }
});

test('prepareForPlay：公共准备入口会暂停既有媒体并清空 src', () => {
  const env = buildEnv({ defaultProgress: null });
  try {
    env.SFV.player.openUrl('https://cdn.example.com/a.mp4', { id: 'a', title: 'A' });
    const pausesBefore = env.media.pauses;

    env.SFV.player.prepareForPlay('b', 'B');

    assert.ok(env.media.pauses > pausesBefore, '再次准备播放时必须暂停上一会话媒体');
    assert.ok(!env.video.getAttribute('src'), '再次准备播放时必须清空上一会话 src');
  } finally {
    env.dom.window.close();
  }
});

test('切源 A→B：程序化清理的异步 pause 不把 B 的进度写成 0（令牌一次性）', async () => {
  const env = buildEnv({ defaultProgress: null });
  try {
    env.SFV.player.openUrl('https://cdn.example.com/a.mp4', { id: 'A', title: 'A' });
    env.video.play();          // A 正在播放
    env.media.cur = 120;       // A 已播到 2 分钟

    env.SFV.player.openUrl('https://cdn.example.com/b.mp4', { id: 'B', title: 'B' }); // 同步换源
    await sleep(5);            // 等真实浏览器语义的异步 pause 事件到达

    assert.deepEqual(
      env.store.progressWrites.filter((w) => w.id === 'B'),
      [],
      '程序化清理产生的 pause 不得触发新片 B 的进度写入'
    );

    // 令牌已被消费：随后用户正常暂停 B 仍须保存，证明抑制只作用于自动暂停
    env.video.play();
    env.media.cur = 30;
    env.media.dur = 600;
    env.video.pause();
    await sleep(5);
    const writesForB = env.store.progressWrites.filter((w) => w.id === 'B');
    assert.equal(writesForB.length, 1, '令牌是一次性的，用户暂停必须照常保存');
    assert.equal(writesForB[0].pos, 30);
  } finally {
    env.dom.window.close();
  }
});

test('用户主动暂停仍保存进度（未被抑制）', async () => {
  const env = buildEnv({ defaultProgress: null });
  try {
    env.SFV.player.openUrl('https://cdn.example.com/a.mp4', { id: 'A', title: 'A' });
    env.video.play();
    env.media.cur = 120;
    env.media.dur = 600;

    env.video.pause(); // 无前置程序化清理，应视为用户暂停
    await sleep(5);

    assert.equal(env.store.progressWrites.length, 1, '用户暂停必须保存一次进度');
    assert.deepEqual(env.store.progressWrites[0], { id: 'A', pos: 120, dur: 600 });
  } finally {
    env.dom.window.close();
  }
});

// ---------------------------------------------------------------- blob URL 释放

test('openFile → openUrl 换源：旧 blob URL 被 release，且不随 close 重复释放', () => {
  const env = buildEnv({ defaultProgress: null });
  try {
    const blob = new env.win.Blob(['x']);
    env.SFV.player.openFile(blob);
    assert.equal(env.video.src, 'blob:fake-1', '前置：openFile 建立 blob: URL');
    assert.deepEqual(env.revokeCalls, [], '起播时尚未释放');

    env.SFV.player.openUrl('https://cdn.example.com/b.mp4', { id: 'b', title: 'B' });
    assert.ok(env.revokeCalls.includes('blob:fake-1'), '换源时必须释放旧 blob: URL');

    env.SFV.player.close();
    assert.equal(env.revokeCalls.filter((u) => u === 'blob:fake-1').length, 1, 'blob URL 不得重复释放');
  } finally {
    env.dom.window.close();
  }
});

test('openFile(blob) → openFile(blob)：每次换源都释放上一个 blob URL', () => {
  const env = buildEnv({ defaultProgress: null });
  try {
    env.SFV.player.openFile(new env.win.Blob(['1']));
    env.SFV.player.openFile(new env.win.Blob(['2']));

    assert.ok(env.revokeCalls.includes('blob:fake-1'), '第二次 openFile 必须释放第一个 blob: URL');
    assert.ok(!env.revokeCalls.includes('blob:fake-2'), '当前仍在使用的 blob: URL 不得释放');
    assert.equal(env.video.src, 'blob:fake-2');
  } finally {
    env.dom.window.close();
  }
});

test('openFile 后直接 close：blob URL 仍被释放', () => {
  const env = buildEnv({ defaultProgress: null });
  try {
    env.SFV.player.openFile(new env.win.Blob(['x']));
    env.SFV.player.close();
    assert.ok(env.revokeCalls.includes('blob:fake-1'), 'close() 必须释放 blob: URL');
  } finally {
    env.dom.window.close();
  }
});

// ---------------------------------------------------------------- mpv resize 监听泄漏

// 安装 mpv 内核的 Electron 桥桩：window.stellaflixVideo（小写）承载主进程 player 能力。
// overrides.createOverlay / setProperty 可替换为受控 Promise，用于模拟异步时序。
function installMpvHarness(overrides) {
  overrides = overrides || {};
  const listeners = [];
  const destroyed = [];
  const saved = {
    window: global.window,
    document: global.document,
    localStorage: global.localStorage,
    CustomEvent: global.CustomEvent,
    Event: global.Event,
    sfv: global.StellaflixVideo,
    bridge: global.stellaflixVideo,
  };
  global.window = {
    addEventListener(type, fn) { listeners.push({ type, fn }); },
    removeEventListener(type, fn) {
      const i = listeners.findIndex((l) => l.type === type && l.fn === fn);
      if (i >= 0) listeners.splice(i, 1);
    },
  };
  global.document = { getElementById() { return null; }, body: {} };
  global.localStorage = {
    _d: { 'sfv-online-kernel': 'mpv' },
    getItem(k) { return Object.prototype.hasOwnProperty.call(this._d, k) ? this._d[k] : null; },
    setItem(k, v) { this._d[k] = String(v); },
    removeItem(k) { delete this._d[k]; },
  };
  global.CustomEvent = class CustomEvent { constructor(type, init) { this.type = type; this.detail = init && init.detail; } };
  global.Event = class Event { constructor(type) { this.type = type; } };
  global.stellaflixVideo = {
    player: {
      createOverlay(...args) {
        if (overrides.createOverlay) return overrides.createOverlay(...args);
        return Promise.resolve({ ok: true, data: { playerId: 'p', overlayId: 'o' } });
      },
      setProperty(...args) {
        if (overrides.setProperty) return overrides.setProperty(...args);
        return Promise.resolve({ ok: true });
      },
      command() { return Promise.resolve({ ok: true }); },
      destroyOverlay(id) { destroyed.push(id); return Promise.resolve({ ok: true }); },
      onEvent() { return function () {}; },
      setBounds() { return Promise.resolve(); },
      assetInfo() { return Promise.resolve({ missing: [] }); },
    },
  };
  return {
    listeners,
    destroyed,
    restore() {
      global.window = saved.window;
      global.document = saved.document;
      global.localStorage = saved.localStorage;
      global.CustomEvent = saved.CustomEvent;
      global.Event = saved.Event;
      global.stellaflixVideo = saved.bridge;
      global.StellaflixVideo = saved.sfv;
    },
  };
}

test('source-adapter-mpv：多次起播/关闭后 window resize 监听数不增长', async () => {
  const h = installMpvHarness();
  const rect = () => ({ x: 0, y: 0, width: 100, height: 50 });
  try {
    const M = MPV_ADAPTER;

    await M.open(rect, 'http://cdn.example.com/a.mp4', {});
    assert.equal(h.listeners.length, 1, '首次起播应注册一个 resize 监听');
    await M.close();
    assert.equal(h.listeners.length, 0, '关闭后必须移除该监听');

    await M.open(rect, 'http://cdn.example.com/b.mp4', {});
    await M.close();
    assert.equal(h.listeners.length, 0, '再次起播/关闭后监听数不得累积');
    assert.equal(h.destroyed.length, 2, '两次起播的 overlay 都应被销毁');
  } finally {
    h.restore();
  }
});

test('source-adapter-mpv：setProperty 未返回时关闭，不得残留 resize 监听', async () => {
  let releaseOverlay;
  let releaseSetProp;
  const overlayGate = new Promise((r) => { releaseOverlay = r; });
  const propGate = new Promise((r) => { releaseSetProp = r; });
  const h = installMpvHarness({
    createOverlay() { return overlayGate.then(() => ({ ok: true, data: { playerId: 'p', overlayId: 'o' } })); },
    setProperty() { return propGate.then(() => ({ ok: true })); },
  });
  const rect = () => ({ x: 0, y: 0, width: 100, height: 50 });
  try {
    const pending = MPV_ADAPTER.open(rect, 'http://cdn.example.com/a.mp4', {});
    await sleep(5);          // open 链已停在 createOverlay
    releaseOverlay();
    await sleep(5);          // session 已赋值，链停在 setProperty
    await MPV_ADAPTER.close(); // 模拟用户此时关闭播放器
    releaseSetProp();
    await pending;

    assert.equal(h.listeners.length, 0, '会话已失效时不得注册 resize 监听');
  } finally {
    h.restore();
  }
});
