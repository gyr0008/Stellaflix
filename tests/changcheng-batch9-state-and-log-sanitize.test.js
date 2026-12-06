'use strict';
/*
 * 「长城」Batch 9：SR 三态一致性 / danmaku 源开关接线 / watch-history.clear 清进度 /
 * huilian-queue info-hash 认领 / 日志摘要化 的合约测试。
 * 运行：node --test tests/changcheng-batch9-state-and-log-sanitize.test.js
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
function readRel(p) { return fs.readFileSync(path.join(ROOT, p), 'utf8'); }

function makeLocalStorage(initial) {
  const data = Object.assign({}, initial || {});
  return {
    _data: data,
    getItem: (k) => (Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null),
    setItem: (k, v) => { data[k] = String(v); },
    removeItem: (k) => { delete data[k]; },
    _dump: () => JSON.parse(JSON.stringify(data)),
  };
}

// ---------------------------------------------------------------- DOM 基础件

function makeNode(tag) {
  const node = {
    tagName: tag, className: '', textContent: '', value: '', placeholder: '',
    type: '', disabled: false, title: '', style: {}, children: [], parentNode: null,
    clientWidth: 800, clientHeight: 450, width: 0, height: 0, offsetWidth: 260,
    classList: {
      _s: new Set(),
      add(c) { this._s.add(c); },
      remove(c) { this._s.delete(c); },
      toggle(c, on) { if (on === undefined) { this._s.has(c) ? this._s.delete(c) : this._s.add(c); } else if (on) this._s.add(c); else this._s.delete(c); },
      contains(c) { return this._s.has(c); },
    },
    appendChild(c) { node.children.push(c); c.parentNode = node; return c; },
    insertBefore(c) { node.children.unshift(c); c.parentNode = node; return c; },
    removeChild(c) { const i = node.children.indexOf(c); if (i >= 0) node.children.splice(i, 1); c.parentNode = null; return c; },
    addEventListener(ev, fn) { node._l = node._l || {}; (node._l[ev] = node._l[ev] || []).push(fn); },
    removeEventListener() {},
    dispatch(ev, e) { (node._l && node._l[ev] || []).forEach((fn) => fn(e || {})); },
    getBoundingClientRect() { return { x: 0, y: 0, left: 0, top: 0, width: 800, height: 450 }; },
    setAttribute() {}, getAttribute() { return null; },
    querySelector() { return null; }, querySelectorAll() { return []; },
  };
  return node;
}

function walk(node, out) {
  out = out || [];
  if (!node) return out;
  if (node.tagName === 'button') out.push(node);
  (node.children || []).forEach((c) => walk(c, out));
  return out;
}

// ---------------------------------------------------------------- SR 组合沙箱

function makeSrEnv(options) {
  options = options || {};
  const store = {};
  const localStorage = makeLocalStorage(store);
  const toastLog = [];
  const listeners = {};
  const timers = [];
  let now = 0, nextTimer = 1;

  const overlayHost = makeNode('div');
  const document = {
    hidden: false,
    getElementById(id) { return id === 'sfv-overlay' ? overlayHost : null; },
    createElement(tag) { return makeNode(tag); },
    addEventListener() {}, removeEventListener() {},
    body: makeNode('body'),
  };
  document.body.appendChild = function (c) {
    if (c && c.className === 'sfv-sr-toast') {
      let v = '';
      Object.defineProperty(c, 'textContent', {
        get() { return v; },
        set(x) { v = String(x); toastLog.push(v); },
        configurable: true,
      });
    }
    document.body.children.push(c); c.parentNode = document.body; return c;
  };

  const video = makeNode('video');
  Object.assign(video, {
    videoWidth: 1280, videoHeight: 720, currentTime: 0, paused: false, readyState: 4,
    src: '', currentSrc: '',
    requestVideoFrameCallback() { return 1; },
    cancelVideoFrameCallback() {},
    getVideoPlaybackQuality() { return { totalVideoFrames: 0, droppedVideoFrames: 0 }; },
    play() { return Promise.resolve(); },
    load() {},
  });

  const glStub = new Proxy({}, {
    get(t, p) { if (!(p in t)) t[p] = function () { return 0; }; return t[p]; },
  });
  const core = {
    gl: glStub, maxTex: 8192,
    getProgram() {
      if (options.compileMode === 'timeout') {
        const e = new Error('compile boom'); e.code = 'SR_COMPILE_TIMEOUT'; throw e;
      }
      if (options.compileMode === 'error') throw new Error('unexpected compile error');
      return { id: 'prog' };
    },
    uploadVideoFrame() { return { id: 'srctex' }; },
    acquireTarget(w, h) { return { tex: { w, h }, w, h }; },
    drawPass() {}, resetTargets() {}, dispose() {},
  };

  const presets = [
    { id: 'off', label: '关闭' },
    { id: 'hd', label: '高清档', mode: 'rgb', files: [{ text: 'x' }], refine: false },
    { id: 'ultra', label: '超清档', mode: 'rgb', files: [{ text: 'x' }], refine: false },
  ];

  const sfv = {};
  const sandbox = {
    console: { log() {}, warn() {}, error() {}, info() {} },
    performance: { now: () => now },
    devicePixelRatio: 1,
    Promise, JSON, Math, Date, String, Number, Object, Array, Error, RegExp,
    setTimeout(fn, ms) { const t = { id: nextTimer, fn, time: now + (ms || 0) }; timers.push(t); return nextTimer++; },
    clearTimeout(id) { const i = timers.findIndex((t) => t.id === id); if (i >= 0) timers.splice(i, 1); },
    requestAnimationFrame(fn) { return sandbox.setTimeout(() => fn(now), 16); },
    cancelAnimationFrame(id) { sandbox.clearTimeout(id); },
    addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
    removeEventListener() {},
    document, localStorage,
    StellaflixVideo: sfv,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  sfv.player = { getVideoEl: () => video };
  sfv.srHook = { parseShader: () => [{ hook: 'MAIN' }], buildFragment: () => 'fs', evalRPN: () => 0 };
  sfv.srCore = { createCore: () => core };
  sfv.srPresets = {
    LIST: presets,
    byId(id) { return presets.find((p) => p.id === id) || null; },
    degrade() { return null; },
    load(id) {
      if (options.loadError) return Promise.reject(new Error('preset load failed'));
      return Promise.resolve(sfv.srPresets.byId(id));
    },
  };

  vm.runInNewContext(readRel('public/video/sr/sr-engine.js'), sandbox, { filename: 'sr-engine.js' });
  vm.runInNewContext(readRel('public/video/sr/sr-ui.js'), sandbox, { filename: 'sr-ui.js' });

  const setPresetCalls = [];
  const origSetPreset = sfv.srEngine.setPreset;
  sfv.srEngine.setPreset = function (p) {
    setPresetCalls.push(p && p.id ? p.id : null);
    return origSetPreset.call(sfv.srEngine, p);
  };

  function advance(ms) {
    const target = now + ms;
    for (;;) {
      const due = timers.filter((t) => t.time <= target).sort((a, b) => a.time - b.time || a.id - b.id);
      if (!due.length) break;
      const t = due[0];
      timers.splice(timers.indexOf(t), 1);
      now = t.time;
      t.fn();
    }
    now = target;
  }
  async function flush() {
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    advance(0);
    await Promise.resolve(); await Promise.resolve();
  }
  function emit(ev, detail) {
    (listeners[ev] || []).forEach((fn) => fn({ detail, preventDefault() {} }));
  }

  return { sandbox, sfv, storeData: localStorage._data, toastLog, setPresetCalls, advance, flush, emit, options };
}

test('SR 编译超时：引擎/持久化/UI 三态一致收敛为 off，且不重复超时', async () => {
  const env = makeSrEnv({ compileMode: 'timeout' });
  env.sfv.srUi.apply('ultra');
  await env.flush();

  assert.equal(env.sfv.srUi.getPreset(), 'off', '超时后 UI 当前档位须回到 off');
  assert.equal(JSON.parse(env.storeData['stellaflix-video-sr']).preset, 'off', '失败档位不得落盘');
  assert.equal(env.sfv.srEngine.getStatus().preset, 'off', '引擎 preset 须为 off');
  assert.equal(env.sfv.srEngine.getStatus().status, 'compile-timeout', '引擎须同步登记编译超时态');
  const timeoutToasts = env.toastLog.filter((m) => m.indexOf('编译超时') >= 0);
  assert.equal(timeoutToasts.length, 1, '编译超时只提示一次，不得与通用回退文案双弹');

  const before = env.setPresetCalls.filter((x) => x === 'ultra').length;
  env.emit('sfv:player-open', {});
  await env.flush();
  assert.equal(env.setPresetCalls.filter((x) => x === 'ultra').length, before,
    '收敛为 off 后，起播恢复不得再尝试失败档位（否则每次起播重复 5s 超时）');
});

test('SR 编译成功：持久化在编译成功之后才写入', async () => {
  const env = makeSrEnv({ compileMode: 'ok' });
  env.sfv.srUi.apply('hd');
  assert.equal(env.storeData['stellaflix-video-sr'], undefined, '编译前不得提前持久化 saved.preset');
  await env.flush();
  assert.equal(env.sfv.srUi.getPreset(), 'hd');
  assert.equal(JSON.parse(env.storeData['stellaflix-video-sr']).preset, 'hd');
  assert.equal(env.sfv.srEngine.getStatus().preset, 'hd');
});

test('SR setPreset 非超时抛错：回退上一档并落盘', async () => {
  const env = makeSrEnv({ compileMode: 'ok' });
  env.sfv.srUi.apply('hd');
  await env.flush();
  env.options.compileMode = 'error';
  env.sfv.srUi.apply('ultra');
  await env.flush();
  assert.equal(env.sfv.srUi.getPreset(), 'hd', '抛错须回退上一档');
  assert.equal(JSON.parse(env.storeData['stellaflix-video-sr']).preset, 'hd');
  assert.equal(env.setPresetCalls[env.setPresetCalls.length - 1], 'hd', '引擎须恢复到上一档');
});

test('SR preset 加载失败：死三元修复——真正恢复上一档', async () => {
  const env = makeSrEnv({ compileMode: 'ok' });
  env.sfv.srUi.apply('hd');
  await env.flush();
  env.options.loadError = true;
  env.sfv.srUi.apply('ultra');
  await env.flush();
  assert.equal(env.sfv.srUi.getPreset(), 'hd');
  assert.equal(JSON.parse(env.storeData['stellaflix-video-sr']).preset, 'hd');
  assert.equal(env.setPresetCalls[env.setPresetCalls.length - 1], 'hd',
    'current!==off 时须把上一档实体交给引擎，而不是恒传 null');
  assert.ok(env.toastLog.some((m) => m.indexOf('已回退到上一档位') >= 0));
});

test('SR：旧 load 迟到 reject 不得覆盖用户后来切的新档位', async () => {
  const env = makeSrEnv({ compileMode: 'ok' });
  let rejectHd;
  const hdPending = new Promise((res, rej) => { rejectHd = rej; });
  env.sfv.srPresets.load = (id) => (id === 'hd'
    ? hdPending
    : Promise.resolve(env.sfv.srPresets.byId(id)));

  env.sfv.srUi.apply('hd');          // load('hd') 挂起
  await env.flush();
  env.sfv.srUi.apply('ultra');       // 用户改选 ultra，且成功
  await env.flush();
  assert.equal(env.sfv.srUi.getPreset(), 'ultra');
  assert.equal(JSON.parse(env.storeData['stellaflix-video-sr']).preset, 'ultra');

  rejectHd(new Error('late reject'));
  await env.flush();
  assert.equal(env.sfv.srUi.getPreset(), 'ultra', '迟到的 reject 不得把三者打回 hd/off');
  assert.equal(JSON.parse(env.storeData['stellaflix-video-sr']).preset, 'ultra');
});

test('SR 起播恢复在途期间用户切档：过期结果不覆盖新选择', async () => {
  const env = makeSrEnv({ compileMode: 'ok' });
  let resolveLoad;
  env.sfv.srPresets.load = (id) => new Promise((res) => { resolveLoad = () => res(env.sfv.srPresets.byId(id)); });
  env.emit('sfv:player-open', {});
  env.sfv.srUi.apply('hd');
  await env.flush();
  resolveLoad(); // 旧恢复请求此时才落地
  await env.flush();
  assert.equal(env.sfv.srUi.getPreset(), 'hd', '用户新选择不被旧恢复回调改写');
});

// ---------------------------------------------------------------- danmaku 源开关

function makeDanmakuEnv(savedOptions) {
  const store = {};
  if (savedOptions) store['stellaflix-danmaku-options'] = JSON.stringify(savedOptions);
  const localStorage = makeLocalStorage(store);

  const document = {
    hidden: false,
    createElement: (t) => makeNode(t),
    getElementById() { return null; },
    querySelector() { return null; },
    addEventListener() {}, removeEventListener() {},
    body: makeNode('body'),
  };

  const sfv = {};
  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    document, localStorage,
    Promise, JSON, Math, Date, String, Number, Object, Array, Error, RegExp,
    setTimeout(fn) { return setTimeout(fn); }, clearTimeout(id) { clearTimeout(id); },
    addEventListener() {}, removeEventListener() {},
    StellaflixVideo: sfv,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  sfv.player = {
    danmaku: { setOptions() {}, setVisible() {}, setAutoLoad() {} },
    isOpen() { return false; },
  };
  sfv.danmaku = sfv.danmaku || {};
  sfv.danmaku.client = {
    getCredentials() { return null; },
    hasCredentials() { return false; },
    setCredentials() {},
  };

  vm.runInNewContext(readRel('public/video/danmaku/sources.js'), sandbox, { filename: 'sources.js' });
  vm.runInNewContext(readRel('public/video/danmaku/ui.js'), sandbox, { filename: 'ui.js' });

  const enabledCalls = [];
  const origSetEnabled = sfv.danmaku.sources.setEnabled;
  sfv.danmaku.sources.setEnabled = function (id, on) {
    enabledCalls.push([id, on]);
    return origSetEnabled(id, on);
  };

  return { sfv, storeData: localStorage._data, enabledCalls, document };
}

function openPanelAndGet(env) {
  env.sfv.danmaku.ui.openPanel();
  const body = env.document.body;
  return body.children[body.children.length - 1];
}

function clickToggle(panel, label) {
  const btn = walk(panel).find((b) => {
    const row = b.parentNode;
    const lab = row && row.children && row.children[0];
    return lab && lab.textContent === label;
  });
  assert.ok(btn, '找不到开关：' + label);
  btn.dispatch('click');
  return btn;
}

test('danmaku：面板初始化把已保存源开关同步到 sources 框架', () => {
  const env = makeDanmakuEnv({ enabledSources: { bilibili: true, gamer: true, dandanplay: false } });
  env.sfv.danmaku.ui.init();
  assert.equal(env.sfv.danmaku.sources.isEnabled('dandanplay'), false,
    '已保存的关闭状态须在启动时真正落到 SourceManager');
  assert.ok(env.enabledCalls.some((c) => c[0] === 'dandanplay' && c[1] === false));
});

test('danmaku：三源开关点击经 applyAndSave 调 setEnabled（含未注册源）', () => {
  const env = makeDanmakuEnv();
  env.sfv.danmaku.ui.init();
  const panel = openPanelAndGet(env);

  clickToggle(panel, 'BiliBili');
  clickToggle(panel, 'Gamer');
  clickToggle(panel, '弹弹play');

  assert.ok(env.enabledCalls.some((c) => c[0] === 'bilibili' && c[1] === false),
    'BiliBili 关闭须调用 sources.setEnabled');
  assert.ok(env.enabledCalls.some((c) => c[0] === 'gamer' && c[1] === false),
    'Gamer 关闭须调用 sources.setEnabled');
  assert.ok(env.enabledCalls.some((c) => c[0] === 'dandanplay' && c[1] === false),
    '弹弹play 关闭须调用 sources.setEnabled');

  // 默认注册的弹弹play：关闭后 SourceManager 必须真的停用它（否则仍会发请求）
  assert.equal(env.sfv.danmaku.sources.isEnabled('dandanplay'), false);

  const saved = JSON.parse(env.storeData['stellaflix-danmaku-options']);
  assert.equal(saved.enabledSources.bilibili, false);
  assert.equal(saved.enabledSources.gamer, false);
  assert.equal(saved.enabledSources.dandanplay, false);
});

test('danmaku：重新打开开关恢复启用', () => {
  const env = makeDanmakuEnv();
  env.sfv.danmaku.ui.init();
  const panel = openPanelAndGet(env);
  clickToggle(panel, '弹弹play');
  clickToggle(panel, '弹弹play');
  assert.equal(env.sfv.danmaku.sources.isEnabled('dandanplay'), true);
  const dandanCalls = env.enabledCalls.filter((c) => c[0] === 'dandanplay');
  assert.deepEqual(dandanCalls.slice(-2), [['dandanplay', false], ['dandanplay', true]],
    '两次点击应产生 关→开 的最后一次转换');
});

// ---------------------------------------------------------------- watch-history.clear

function loadHistoryEnv(initial) {
  const localStorage = makeLocalStorage(initial);
  const window = {
    localStorage,
    document: { createElement: () => makeNode('div') },
    console,
    addEventListener() {}, removeEventListener() {},
    getComputedStyle: () => ({ gap: '18px' }),
    confirm: () => true,
  };
  window.window = window;
  vm.runInNewContext(readRel('public/video/watch-history.js'), { window, localStorage, console }, { filename: 'watch-history.js' });
  return { store: window.StellaflixVideo.watchHistory, localStorage, window };
}

function attachSpyModel(env) {
  vm.runInNewContext(readRel('public/video/model.js'),
    { window: env.window, localStorage: env.localStorage, console }, { filename: 'model.js' });
  const real = env.window.StellaflixVideo.model;
  const calls = [];
  const model = {
    clearProgressByPrefix: (p) => { calls.push(p); return real.clearProgressByPrefix(p); },
    setProgress: (id, pos, dur) => real.setProgress(id, pos, dur),
    getProgress: (id) => real.getProgress(id),
  };
  env.window.StellaflixVideo.model = model;
  return { calls, model };
}

function progressKeys(env) {
  return Object.keys(JSON.parse(env.localStorage.getItem('stellaflix-video-progress') || '{}')).sort();
}

test('watch-history.clear：清空历史时按片级前缀连带清 model 进度', () => {
  const env = loadHistoryEnv();
  const { calls, model } = attachSpyModel(env);
  env.store.add({ key: 'cms:s1:100:0', title: '片A', ts: Date.now(), sourceId: 'cms:s1', vodId: 100 });
  env.store.add({ key: 'cms:s2:200:0', title: '片B', ts: Date.now(), sourceId: 'cms:s2', vodId: 200 });
  model.setProgress('cms:s1:100:0', 10, 100);
  model.setProgress('cms:s1:100:1', 20, 100);
  model.setProgress('cms:s2:200:0', 30, 100);
  model.setProgress('cms:s9:999:0', 40, 100); // 无关片

  const rest = env.store.clear();
  assert.equal(rest.length, 0);
  assert.equal(env.store.getCount(), 0);
  assert.deepEqual(calls.sort(), ['cms:s1:100:', 'cms:s2:200:']);
  assert.deepEqual(progressKeys(env), ['cms:s9:999:0'], '无关片进度不受影响');
});

test('watch-history.clear：无 model 时不抛错照常清空', () => {
  const env = loadHistoryEnv();
  env.store.add({ key: 'cms:s1:100:0', title: '片A', ts: Date.now(), sourceId: 'cms:s1', vodId: 100 });
  assert.doesNotThrow(() => env.store.clear());
  assert.equal(env.store.getCount(), 0);
});

test('watch-history.clear：脏塌缩记录（裸 sourceId 前缀）不清进度，避免跨片误删', () => {
  // 旧版本曾把 model 两段键塌成过裸 sourceId（seriesKey='s1'）：此时前缀会跨片误删。
  const env = loadHistoryEnv({
    'stellaflix-watch-history-v2': JSON.stringify([
      { seriesKey: 's1', key: 's1:1048:0', title: '旧A', pic: '', ts: Date.now() },
    ]),
  });
  const { calls, model } = attachSpyModel(env);
  model.setProgress('s1:1048:0', 10, 100);
  model.setProgress('s1:77:0', 20, 100);
  env.store.clear();
  assert.deepEqual(calls, [], '结构上无法证明只覆盖一部番时不得清进度');
  assert.deepEqual(progressKeys(env), ['s1:1048:0', 's1:77:0']);
});

// ---------------------------------------------------------------- huilian-queue info-hash

function loadQueue() {
  const sandbox = { window: {}, URL: require('url').URL };
  sandbox.global = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(readRel('public/video/huilian-queue.js'), sandbox, { filename: 'huilian-queue.js' });
  return sandbox.window.StellaflixVideo.huilianQueue;
}

const HEX = '0123456789abcdef0123456789abcdef01234567';
const B32 = 'AERUKZ4JVPG66AJDIVTYTK6N54ASGRLH';

test('matchHash：qBittorrent 规范化 magnet_uri（不同 tracker/大小写）仍按 info-hash 命中', () => {
  const q = loadQueue();
  const user = 'magnet:?xt=urn:btih:' + B32 + '&tr=udp%3A%2F%2Ftracker.one';
  const ts = [{
    hash: 'h1',
    magnet_uri: 'magnet:?xt=urn:btih:' + HEX.toUpperCase() + '&dn=%E7%89%87A&tr=udp%3A%2F%2Ftracker.two',
  }];
  assert.equal(q.matchHash(ts, user), 'h1');
});

test('matchHash：base32 用户串 vs hex 条目 hash 相互命中', () => {
  const q = loadQueue();
  assert.equal(q.matchHash([{ hash: HEX, name: 'x' }], 'magnet:?xt=urn:btih:' + B32), HEX);
  assert.equal(q.matchHash([{ hash: B32, name: 'x' }], 'magnet:?xt=urn:btih:' + HEX), B32);
});

test('matchHash：info-hash 不同不认领；全串精确匹配旧行为保留', () => {
  const q = loadQueue();
  const other = 'magnet:?xt=urn:btih:ffffffffffffffffffffffffffffffffffffffff';
  assert.equal(q.matchHash([{ hash: 'h1', magnet_uri: 'magnet:?xt=urn:btih:' + HEX }], other), null);
  assert.equal(q.matchHash([{ hash: 'h1', url: 'magnet:?xt=urn:btih:' + B32 }], 'magnet:?xt=urn:btih:' + B32), 'h1');
});

test('matchHash：无 btih 的 magnet 只走全串相等；命中条目缺 hash 返回 null', () => {
  const q = loadQueue();
  assert.equal(q.matchHash([{ hash: 'h1', magnet_uri: 'magnet:?dn=x' }], 'magnet:?dn=x'), 'h1');
  assert.equal(q.matchHash([{ hash: 'h1', magnet_uri: 'magnet:?dn=x' }], 'magnet:?dn=y'), null);
  assert.equal(q.matchHash([{ magnet_uri: 'magnet:?xt=urn:btih:' + HEX }], 'magnet:?xt=urn:btih:' + HEX), null);
  assert.equal(q.matchHash([], ''), null);
});

// ---------------------------------------------------------------- 日志摘要化静态契约

test('日志摘要化：目标文件不得再整串打印 URL 变量', () => {
  const hls = readRel('public/video/source-adapter-hls.js');
  const adapter = readRel('public/video/source-adapter.js');
  const mpv = readRel('public/video/source-adapter-mpv.js');
  const orch = readRel('public/video/play-orchestrator.js');
  const sources = readRel('public/video/sources.js');

  assert.ok(!hls.includes("'[SFV HLS] rawUrl:', rawUrl"), 'attachHls rawUrl 须走 urlSummary');
  assert.ok(!hls.includes("'[SFV HLS] url was:', playUrl"), 'loadSource 异常不得打印完整 playUrl');
  assert.ok(!hls.includes('global.console.error(rawUrl)'), '失败 URL 块不得打印原始 URL');
  assert.ok(!adapter.includes("global.console.error('[SFV HLS] URL that failed:', url);"), 'native 异步错误须摘要');
  assert.ok(!adapter.includes("String(r && r.rawUrl).slice(0, 120)"), 'M7b 诊断须摘要');
  assert.ok(!mpv.includes('url.slice(0, 120)'), 'mpv 接管日志须摘要');
  assert.ok(!orch.includes('String(playUrl).slice(0, 160)'), '编排器 M10 须摘要');
  assert.ok(!orch.includes('String(ep.url).slice(0, 120)'), 'Kazumi 超时常量须摘要');
  assert.ok(!orch.includes("停止降级:', ep.url"), 'Kazumi 未命中日志须摘要');
  assert.ok(!sources.includes("' -> ' + url)"), 'sources.search 抓取日志须摘要');

  // 正面：摘要函数确实在位
  assert.ok(hls.includes('urlSummary(rawUrl)') && adapter.includes('urlSummary(r && r.playUrl)'));
  assert.ok(mpv.includes('safeUrlSummary(url)') && orch.includes('logUrl(playUrl)') && sources.includes('logUrl(url)'));
});
