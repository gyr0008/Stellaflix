'use strict';
// B4：Windows 任务栏歌词运行时单测。用假 screen / 假 BrowserWindow 覆盖定位、多屏、
// DPI/workArea 边界与生命周期，不依赖真机 Electron。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {
  TASKBAR_LYRIC_CHANNEL,
  TASKBAR_LYRIC_DEFAULTS,
  clampBoundsToDisplay,
  computeTaskbarLyricBounds,
  createTaskbarLyricRuntime,
  detectTaskbarEdge,
  isTaskbarLyricSupported,
} = require('../desktop/taskbar-lyric-runtime.js');

const PRIMARY_DISPLAY = {
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  workArea: { x: 0, y: 0, width: 1920, height: 1040 }, // 底部任务栏 40px
  scaleFactor: 1,
};
const SECONDARY_DISPLAY = {
  bounds: { x: 1920, y: 0, width: 1280, height: 720 },
  workArea: { x: 1920, y: 0, width: 1280, height: 680 }, // 底部任务栏 40px
  scaleFactor: 1,
};

function fakeScreen(displays, primaryIndex = 0) {
  return {
    getAllDisplays: () => displays,
    getPrimaryDisplay: () => displays[primaryIndex],
    getDisplayMatching: (bounds) => {
      const hit = displays.find((d) => (
        bounds
        && bounds.x >= d.bounds.x
        && bounds.x < d.bounds.x + d.bounds.width
        && bounds.y >= d.bounds.y
        && bounds.y < d.bounds.y + d.bounds.height
      ));
      return hit || displays[primaryIndex];
    },
  };
}

class FakeBrowserWindow {
  constructor(options) {
    this.options = options;
    this.bounds = null;
    this.destroyed = false;
    this.ignoreMouseEvents = null;
    this.sent = [];
    this.url = '';
    this.shown = false;
    this.readyCallback = null;
    this.closeListeners = [];
    FakeBrowserWindow.instances.push(this);
  }
  setBounds(bounds) { this.bounds = { ...bounds }; }
  getBounds() {
    if (this.bounds) return { ...this.bounds };
    return { x: 0, y: 0, width: this.options.width || 0, height: this.options.height || 0 };
  }
  isDestroyed() { return this.destroyed; }
  setAlwaysOnTop() {}
  setVisibleOnAllWorkspaces() {}
  setIgnoreMouseEvents(value) { this.ignoreMouseEvents = value; }
  showInactive() { this.shown = true; }
  once(event, callback) { if (event === 'ready-to-show') this.readyCallback = callback; }
  on(event, callback) { if (event === 'closed') this.closeListeners.push(callback); }
  close() {
    this.destroyed = true;
    // 真实 Electron 的 closed 是异步事件：延迟派发，用于覆盖「快速关→开」竞态。
    setTimeout(() => {
      this.closeListeners.slice().forEach((cb) => cb());
    }, 0);
  }
  destroy() { this.destroyed = true; }
  loadURL(url) { this.url = url; return Promise.resolve(); }
  get webContents() {
    return { send: (channel, payload) => this.sent.push({ channel, payload }) };
  }
}

// 模拟 Windows/Chromium 对 frameless + transparent 窗口强制的最小高度（B9 实测≈39px）：
// setBounds 接受请求值，但 getBounds 读回的真实高度会被抬到下限，y 保持请求值不变。
class MinHeightBrowserWindow extends FakeBrowserWindow {
  constructor(options) {
    super(options);
    this.minHeight = 39;
  }
  setBounds(bounds) {
    this.bounds = {
      ...bounds,
      height: Math.max(Number(bounds.height) || 0, this.minHeight),
    };
  }
}

function makeRuntime(platform = 'win32', displays = [PRIMARY_DISPLAY], WindowImpl = FakeBrowserWindow) {
  FakeBrowserWindow.instances = [];
  const created = [];
  function BrowserWindowSpy(options) {
    const win = new WindowImpl(options);
    created.push(win);
    return win;
  }
  const runtime = createTaskbarLyricRuntime({
    screen: fakeScreen(displays),
    BrowserWindow: BrowserWindowSpy,
    platform,
    preloadPath: '/fake/overlay-preload.js',
    overlayUrl: () => 'http://127.0.0.1:1/taskbar-lyrics.html',
    logger: { warn: () => {} },
  });
  return { runtime, created };
}

test('平台门槛：仅 Windows 支持', () => {
  assert.equal(isTaskbarLyricSupported('win32'), true);
  assert.equal(isTaskbarLyricSupported('darwin'), false);
  assert.equal(isTaskbarLyricSupported('linux'), false);
});

test('任务栏四边定位：底 / 顶 / 左 / 右', () => {
  const bottom = computeTaskbarLyricBounds(PRIMARY_DISPLAY, {});
  assert.deepEqual(
    { x: bottom.x, y: bottom.y, width: bottom.width, height: bottom.height },
    { x: 0, y: 1040 - TASKBAR_LYRIC_DEFAULTS.height, width: 1920, height: TASKBAR_LYRIC_DEFAULTS.height }
  );
  assert.equal(bottom.edge, 'bottom');

  const topDisplay = {
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    workArea: { x: 0, y: 40, width: 1920, height: 1040 },
  };
  const top = computeTaskbarLyricBounds(topDisplay, {});
  assert.equal(top.edge, 'top');
  assert.equal(top.y, 40);
  assert.equal(top.width, 1920);

  const leftDisplay = {
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    workArea: { x: 40, y: 0, width: 1880, height: 1080 },
  };
  const left = computeTaskbarLyricBounds(leftDisplay, {});
  assert.equal(left.edge, 'left');
  assert.equal(left.x, 40);
  assert.equal(left.width, TASKBAR_LYRIC_DEFAULTS.verticalWidth);
  assert.equal(left.height, 1080);

  const rightDisplay = {
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    workArea: { x: 0, y: 0, width: 1880, height: 1080 },
  };
  const right = computeTaskbarLyricBounds(rightDisplay, {});
  assert.equal(right.edge, 'right');
  assert.equal(right.x, 1880 - TASKBAR_LYRIC_DEFAULTS.verticalWidth);
  assert.equal(right.width, TASKBAR_LYRIC_DEFAULTS.verticalWidth);
  assert.equal(right.height, 1080);
});

test('任务栏自动隐藏 / 无可见 inset 时按底部贴边', () => {
  const hidden = {
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    workArea: { x: 0, y: 0, width: 1920, height: 1080 },
  };
  const detected = detectTaskbarEdge(hidden, {});
  assert.equal(detected.autoHidden, true);
  assert.equal(detected.edge, 'bottom');
  const bounds = computeTaskbarLyricBounds(hidden, {});
  assert.equal(bounds.y, 1080 - TASKBAR_LYRIC_DEFAULTS.height);
  assert.equal(bounds.width, 1920);
});

test('多显示器：按主窗口 bounds 选择目标屏', () => {
  const { runtime } = makeRuntime('win32', [PRIMARY_DISPLAY, SECONDARY_DISPLAY]);
  const bounds = runtime.computeBounds(SECONDARY_DISPLAY, {});
  assert.equal(bounds.x, 1920);
  assert.ok(bounds.width > 0);
  runtime.handleDisplayChanged({ x: 2000, y: 60, width: 10, height: 10 });
  const snapshot = runtime.getSnapshot();
  assert.equal(snapshot.hasWindow, false);

  // 启用后窗口落在主窗口所在的第二块屏（多屏按主窗 bounds 选屏）。
  runtime.setEnabled(true, { text: '歌词', line: null }, { x: 2000, y: 60, width: 10, height: 10 });
  const win = runtime.getWindow();
  assert.ok(win);
  assert.equal(win.getBounds().x, 1920);
  assert.equal(win.getBounds().width, 1280);
  runtime.dispose();
});

test('DPI 与 workArea 边界：窗口始终落在物理屏幕内', () => {
  const hidpi = {
    bounds: { x: 0, y: 0, width: 2560, height: 1440 },
    workArea: { x: 0, y: 0, width: 2560, height: 1380 },
    scaleFactor: 1.5,
  };
  const bounds = computeTaskbarLyricBounds(hidpi, {});
  assert.equal(bounds.height, TASKBAR_LYRIC_DEFAULTS.height);
  assert.ok(bounds.x >= hidpi.bounds.x);
  assert.ok(bounds.y >= hidpi.bounds.y);
  assert.ok(bounds.x + bounds.width <= hidpi.bounds.x + hidpi.bounds.width);
  assert.ok(bounds.y + bounds.height <= hidpi.bounds.y + hidpi.bounds.height);
  assert.equal(bounds.y, 1380 - TASKBAR_LYRIC_DEFAULTS.height);
});

test('极小屏幕：夹取到最小尺寸且不出屏', () => {
  const tiny = {
    bounds: { x: 0, y: 0, width: 40, height: 40 },
    workArea: { x: 0, y: 0, width: 40, height: 40 },
  };
  const bounds = computeTaskbarLyricBounds(tiny, {});
  assert.ok(bounds.width <= 40);
  assert.ok(bounds.height <= 40);
  assert.ok(bounds.x >= 0 && bounds.y >= 0);
  assert.ok(bounds.x + bounds.width <= 40);
  assert.ok(bounds.y + bounds.height <= 40);
});

test('开关默认关闭；创建 / 销毁幂等', () => {
  const { runtime, created } = makeRuntime();
  const initial = runtime.getSnapshot();
  assert.equal(initial.supported, true);
  assert.equal(initial.enabled, false);
  assert.equal(initial.hasWindow, false);
  assert.equal(created.length, 0);

  runtime.setEnabled(false);
  assert.equal(created.length, 0);

  const first = runtime.setEnabled(true, { text: '第一句' });
  assert.equal(first.created, true);
  assert.equal(created.length, 1);
  const second = runtime.setEnabled(true, { text: '第二句' });
  assert.equal(second.created, true);
  assert.equal(created.length, 1); // 幂等：不重建
  assert.equal(runtime.getWindow().getBounds().width, 1920);

  runtime.dispose();
  assert.equal(runtime.getSnapshot().hasWindow, false);
  assert.doesNotThrow(() => runtime.dispose());
  assert.equal(created.length, 1);
});

test('非 Windows：不创建窗口且不报错', () => {
  const { runtime, created } = makeRuntime('darwin');
  assert.equal(runtime.isSupported(), false);
  const result = runtime.setEnabled(true, { text: '歌词' });
  assert.equal(result.ok, true);
  assert.equal(result.created, false);
  assert.equal(result.reason, 'UNSUPPORTED_PLATFORM');
  assert.equal(created.length, 0);
  const updated = runtime.update({ text: '歌词' });
  assert.equal(updated.delivered, false);
  assert.doesNotThrow(() => runtime.dispose());
});

test('payload 白名单转发到既有 desktop-lyrics 通道（复用 overlay-preload 桥）', () => {
  const { runtime } = makeRuntime();
  runtime.setEnabled(true, { text: '当前句' });
  const win = runtime.getWindow();
  win.sent.length = 0;
  const payload = {
    text: '当前句',
    progress: 0.4,
    progressSpan: 4.8,
    line: { text: '当前句', start: 1, end: 3, words: [{ text: '当前句', start: 1, duration: 2, c0: 0, c1: 3 }] },
    title: '歌名',
    artist: '歌手',
    playing: true,
    customFont: { dataUrl: 'data:font;base64,AAAA' },
    internalToken: 'secret',
  };
  const result = runtime.update(payload);
  assert.equal(result.delivered, true);
  assert.equal(win.sent.length, 1);
  assert.equal(win.sent[0].channel, TASKBAR_LYRIC_CHANNEL);
  assert.equal(TASKBAR_LYRIC_CHANNEL, 'stellaflix-desktop-lyrics-state');
  const forwarded = win.sent[0].payload;
  assert.equal(forwarded.text, '当前句');
  assert.equal(forwarded.line.text, '当前句');
  assert.equal(forwarded.playing, true);
  assert.equal(forwarded.enabled, true);
  assert.equal(Object.prototype.hasOwnProperty.call(forwarded, 'customFont'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(forwarded, 'internalToken'), false);
  runtime.dispose();
});

test('窗口属性：透明 / 无边框 / 置顶 / skipTaskbar / 点击穿透', () => {
  const { runtime, created } = makeRuntime();
  runtime.setEnabled(true, {});
  assert.equal(created.length, 1);
  const opts = created[0].options;
  assert.equal(opts.frame, false);
  assert.equal(opts.transparent, true);
  assert.equal(opts.skipTaskbar, true);
  assert.equal(opts.focusable, false);
  assert.equal(opts.show, false);
  assert.equal(opts.webPreferences.preload, '/fake/overlay-preload.js');
  assert.equal(created[0].ignoreMouseEvents, true);
  runtime.dispose();
});

test('显示器变化时重算并贴边', () => {
  const { runtime, created } = makeRuntime('win32', [PRIMARY_DISPLAY, SECONDARY_DISPLAY]);
  runtime.setEnabled(true, {});
  const win = created[0];
  assert.equal(win.getBounds().width, 1920);
  const moved = runtime.handleDisplayChanged({ x: 1920, y: 0, width: 10, height: 10 });
  assert.equal(moved.repositioned, true);
  assert.equal(win.getBounds().x, 1920);
  assert.equal(win.getBounds().width, 1280);
  assert.equal(win.getBounds().height, TASKBAR_LYRIC_DEFAULTS.height);
});

test('随主窗口退出清理：dispose 幂等且释放窗口', () => {
  const { runtime, created } = makeRuntime();
  runtime.setEnabled(true, { text: '收尾' });
  assert.equal(created.length, 1);
  assert.equal(created[0].destroyed, false);
  runtime.dispose();
  assert.equal(created[0].destroyed, true);
  assert.equal(runtime.getSnapshot().enabled, false);
  runtime.dispose();
  assert.equal(created[0].destroyed, true);
});

test('异步 closed 竞态：快速关→开时旧窗的 closed 不得清掉新窗句柄', async () => {
  const { runtime, created } = makeRuntime();
  runtime.setEnabled(true, { text: '旧窗' });
  assert.equal(created.length, 1);
  const oldWin = created[0];

  runtime.setEnabled(false);          // destroyWindow 同步置空 + 异步 close
  const reopened = runtime.setEnabled(true, { text: '新窗' });
  assert.equal(reopened.created, true);
  assert.equal(created.length, 2, '关→开必须创建新窗');
  const newWin = created[1];
  assert.equal(runtime.getWindow(), newWin);

  await new Promise((resolve) => setTimeout(resolve, 5)); // 放行旧窗 closed
  assert.equal(runtime.getWindow(), newWin, '旧窗 closed 不得把新窗句柄置空');
  assert.equal(newWin.destroyed, false, '新窗必须仍然受运行时管理（可关闭）');
  runtime.dispose();
  assert.equal(newWin.destroyed, true);
});

test('sendState 注入真实窗口尺寸（页面据此判定竖排）', () => {
  const { runtime } = makeRuntime();
  runtime.setEnabled(true, {});
  const win = runtime.getWindow();
  const bounds = win.getBounds();
  win.sent.length = 0;
  runtime.update({ text: '当前句' });
  assert.equal(win.sent.length, 1);
  const payload = win.sent[0].payload;
  assert.equal(payload.width, Math.round(bounds.width));
  assert.equal(payload.height, Math.round(bounds.height));
  runtime.dispose();
});

test('夹取边界：正/负原点副屏都不允许窗口超出显示区右、下缘', () => {
  const positiveOrigin = { x: 1920, y: 0, width: 1280, height: 720 };
  const clampedPos = clampBoundsToDisplay(
    { x: 99999, y: -99999, width: 1280, height: 40 },
    positiveOrigin,
    'bottom',
    16,
    { x: 1920, y: 0, width: 1280, height: 680 }
  );
  assert.ok(clampedPos.x + clampedPos.width <= positiveOrigin.x + positiveOrigin.width,
    '正原点副屏不得被旧公式抬到显示区外');
  assert.ok(clampedPos.y >= positiveOrigin.y);

  const negativeOrigin = { x: -1920, y: 0, width: 1920, height: 1080 };
  const clampedNeg = clampBoundsToDisplay(
    { x: 99999, y: 99999, width: 28, height: 1080 },
    negativeOrigin,
    'left',
    16,
    { x: -1880, y: 0, width: 1880, height: 1080 }
  );
  assert.equal(clampedNeg.x, -1880, '左任务栏贴齐负原点副屏的工作区左缘');
  assert.ok(clampedNeg.x >= negativeOrigin.x);
  assert.ok(clampedNeg.x + clampedNeg.width <= negativeOrigin.x + negativeOrigin.width);
  assert.ok(clampedNeg.y + clampedNeg.height <= negativeOrigin.y + negativeOrigin.height);
});

// —— 任务栏歌词页面渲染（public/taskbar-lyrics.html）——

function fakeTbElement(tag) {
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    className: '',
    style: {},
    children: [],
    _text: '',
    classList: {
      add(...names) {
        const set = new Set(el.className.split(/\s+/).filter(Boolean));
        names.forEach((n) => set.add(n));
        el.className = [...set].join(' ');
      },
      remove(...names) {
        const set = new Set(el.className.split(/\s+/).filter(Boolean));
        names.forEach((n) => set.delete(n));
        el.className = [...set].join(' ');
      },
      toggle(name, force) {
        const has = el.className.split(/\s+/).includes(name);
        const on = force == null ? !has : !!force;
        if (on) el.classList.add(name); else el.classList.remove(name);
      },
      contains(name) { return el.className.split(/\s+/).includes(name); },
    },
    appendChild(child) {
      if (child && child.__fragment) el.children.push(...child.children);
      else el.children.push(child);
      return child;
    },
    setAttribute() {},
    getAttribute() { return null; },
    addEventListener() {},
  };
  Object.defineProperty(el, 'textContent', {
    get() {
      if (!el.children.length) return el._text;
      return el.children.map((child) => (child && child.textContent) || '').join('');
    },
    set(value) { el.children = []; el._text = String(value); },
  });
  return el;
}

function loadTaskbarPage() {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'taskbar-lyrics.html'), 'utf8');
  const match = html.match(/<script>\s*([\s\S]*?)\s*<\/script>/);
  assert.ok(match, '任务栏歌词页缺少脚本块');
  const lineEl = fakeTbElement('div');
  const bodyEl = fakeTbElement('body');
  let stateHandler = null;
  const sandbox = {
    document: {
      getElementById: (id) => (id === 'tb-line' ? lineEl : null),
      createElement: (tag) => fakeTbElement(tag),
      createDocumentFragment: () => ({ __fragment: true, children: [], appendChild(child) { this.children.push(child); } }),
      body: bodyEl,
      readyState: 'loading',
      addEventListener() {},
    },
    performance: { now: () => 10000 },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    navigator: { userAgent: 'Windows' },
    console, Object, Promise, Math, Number, String, Array, JSON, isFinite,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.window.desktopOverlay = {
    normalizeLyricsLine(line) {
      if (!line || typeof line !== 'object') return null;
      const text = String(line.text == null ? '' : line.text);
      if (!text) return null;
      return {
        text,
        start: Math.max(0, Number(line.start) || 0),
        end: Math.max(0, Number(line.end) || 0),
        duration: Math.max(0, Number(line.duration) || 0),
        index: Number(line.index) || 0,
        translation: String(line.translation || ''),
        words: Array.isArray(line.words) ? line.words : [],
        wordsDegraded: line.wordsDegraded === true,
      };
    },
    wordFillFraction(p0, p1, p) {
      if (!(p1 > p0)) return p >= p1 ? 1 : 0;
      return Math.max(0, Math.min(1, (p - p0) / (p1 - p0)));
    },
    onLyricsState(cb) { stateHandler = cb; },
  };
  vm.createContext(sandbox);
  vm.runInContext(match[1], sandbox);
  assert.equal(typeof stateHandler, 'function', '页面必须注册状态回调');
  return { els: { line: lineEl, body: bodyEl }, apply: (payload) => stateHandler(payload) };
}

test('页面：wordsDegraded 词降级时整行线性进度渲染，不留空', () => {
  const { els, apply } = loadTaskbarPage();
  apply({
    enabled: true,
    text: '整行歌词',
    progress: 0.4,
    progressSpan: 2,
    playing: false,
    line: { text: '整行歌词', start: 0, end: 2, duration: 2, index: 0, words: [], wordsDegraded: true },
  });
  assert.equal(els.line.textContent, '整行歌词', '降级不得留空');
  assert.equal(els.line.children.length, 1);
  assert.equal(els.line.children[0].className, 'w');
  assert.ok(String(els.line.children[0].style.backgroundImage).includes('linear-gradient'),
    '降级路径应为整行 + 线性进度');
});

test('页面：无逐字普通行同样整行渲染（回归）', () => {
  const { els, apply } = loadTaskbarPage();
  apply({
    enabled: true,
    text: '普通一行',
    progress: 0.2,
    progressSpan: 2,
    playing: false,
    line: { text: '普通一行', start: 0, end: 2, duration: 2, index: 0, words: [] },
  });
  assert.equal(els.line.textContent, '普通一行');
  assert.equal(els.line.children.length, 1);
});

test('页面：竖排任务栏（宽 < 高）加 vertical，横向移除', () => {
  const { els, apply } = loadTaskbarPage();
  apply({ enabled: true, text: '竖排', width: 28, height: 1080 });
  assert.ok(els.body.classList.contains('vertical'), '窄高窗口应判为竖排');
  apply({ enabled: true, text: '横排', width: 1920, height: 28 });
  assert.ok(!els.body.classList.contains('vertical'), '宽扁窗口应移除竖排');
});

// —— 设置一致性：默认值 / 保存触发 / 持久化往返 / 启动恢复 ——

test('P3-1 默认值：fxDefaults.taskbarLyrics 为 false', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public/js/modules/00-state/04-fx-defaults.js'), 'utf8');
  assert.match(src, /taskbarLyrics:\s*false/, '任务栏歌词开关必须默认关闭');
});

test('P3-3 保存触发列表登记 taskbarLyrics', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public/js/modules/07-fx/07-bindings-shelf-immersive.js'), 'utf8');
  const saveLine = src.split(/\r?\n/).find((line) => line.includes("key === 'desktopLyricsHighlight'"));
  assert.ok(saveLine, '应能定位 toggleFx 的保存触发行');
  assert.match(saveLine, /key === 'taskbarLyrics'/, 'toggleFx 必须为 taskbarLyrics 触发持久化保存');
});

function loadPersistenceModule() {
  const REL = 'public/js/modules/02-visual/04-visual-settings-persistence.js';
  const store = {};
  const localStorage = {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
  };
  const sandbox = {
    localStorage,
    LYRIC_LAYOUT_STORE_KEY: 'stellaflix-lyric-layout-v1',
    CURRENT_FX_AUTOSAVE_STORE_KEY: 'stellaflix-current-fx-autosave-v1',
    CURRENT_FX_AUTOSAVE_SCHEMA: 'current-fx-autosave-v2',
    VISUAL_PRESET_SCHEMA: 'skull-preset-v2',
    MAX_VISUAL_PRESET_INDEX: 9,
    fxDefaults: new Proxy({}, { get: (t, k) => (k === 'performanceQuality' ? 'eco' : 0) }),
    normalizeCustomBackgroundMedia: () => null,
    normalizeCustomBackgroundImage: () => '',
    normalizeForegroundFpsMode: () => 'vsync',
    normalizeLyricFontKey: () => 'sans',
    normalizeShelfCameraMode: () => 'dynamic',
    normalizeShelfPresence: () => 'auto',
    shelfDefaultAngleForCameraMode: () => -11,
    normalizeDesktopLyricsFps: () => 0,
    normalizeWallpaperFps: () => 60,
    normalizeCoverResolution: () => 1,
    window: { addEventListener() {}, desktopWindow: {} },
    document: { addEventListener() {} },
    setTimeout: () => 0,
    clearTimeout: () => {},
    console, Object, Promise, Math, Number, String, Array, JSON, isFinite, parseInt, parseFloat, Date, Set, Map,
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', REL), 'utf8'), sandbox);
  return { sandbox, store };
}

test('P3-1/P3-3 持久化往返：读默认 false、写 true 后再读回 true', () => {
  const { sandbox, store } = loadPersistenceModule();

  // 旧档缺键：读取回落默认 false。
  store['stellaflix-current-fx-autosave-v1'] = JSON.stringify({ preset: 0, visualPresetSchema: 'skull-preset-v2' });
  assert.equal(sandbox.readSavedLyricLayout().taskbarLyrics, false);

  // 写入：fx.taskbarLyrics=true 必须落到同一份布局存档。
  sandbox.fx = new Proxy({ taskbarLyrics: true }, { get: (t, k) => (k in t ? t[k] : 0) });
  sandbox.presetMeta = [{}];
  sandbox.startupVisualPreviewActive = false;
  sandbox.playing = false;
  sandbox.currentIdx = -1;
  sandbox.saveLyricLayout({ user: true, reason: 'taskbarLyrics' });
  const saved = JSON.parse(store['stellaflix-current-fx-autosave-v1']);
  assert.equal(saved.taskbarLyrics, true);

  // 再读回：持久化闭环成立。
  assert.equal(sandbox.readSavedLyricLayout().taskbarLyrics, true);
});

function loadTaskbarSettingsScript(userAgent, initialFx) {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const blocks = html.split(/<script>/i).slice(1).map((chunk) => chunk.split(/<\/script>/i)[0]);
  const code = blocks.find((block) => block.includes('syncTaskbarLyricSetting'));
  assert.ok(code, 'index.html 缺少任务栏歌词同步脚本块');
  const el = fakeTbElement('div');
  el.className = '';
  const domReady = [];
  const calls = [];
  const sandbox = {
    document: {
      readyState: 'loading',
      getElementById: (id) => (id === 't-taskbarLyrics' ? el : null),
      addEventListener: (event, cb) => { if (event === 'DOMContentLoaded') domReady.push(cb); },
    },
    navigator: { userAgent },
    console, Object, Promise, Math, Number, String, Array, JSON, isFinite,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.window.fx = initialFx;
  sandbox.window.desktopWindow = {
    updateDesktopLyrics: (payload) => { calls.push(payload); },
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  domReady.forEach((cb) => cb());
  return { el, calls, sync: sandbox.window.syncTaskbarLyricSetting };
}

test('P3-3 启动恢复：持久化为 true 时向主进程推一次 taskbarLyrics:true', () => {
  const restored = loadTaskbarSettingsScript('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', { taskbarLyrics: true });
  assert.ok(restored.el.classList.contains('on'), '开关 UI 必须回填开启态');
  assert.equal(restored.calls.length, 1, '只推一次，不重复建窗');
  assert.equal(restored.calls[0].taskbarLyrics, true);
});

test('P3-3 启动恢复：默认关闭 / 非 Windows 都不推标志', () => {
  const off = loadTaskbarSettingsScript('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', { taskbarLyrics: false });
  assert.equal(off.el.classList.contains('on'), false);
  assert.equal(off.calls.length, 0, '默认关闭不得触发建窗');

  const mac = loadTaskbarSettingsScript('Mozilla/5.0 (Macintosh; Intel Mac OS X)', { taskbarLyrics: true });
  assert.equal(mac.calls.length, 0, '非 Windows 不支持，不得推标志');
  assert.equal(mac.el.style.pointerEvents, 'none', '非 Windows 必须灰显禁用');
});

// ===== B6-a：主循环三处后台保活门控纳入 taskbarLyrics =====
// 11-main-loop.js 依赖大量渲染全局，这里只在 vm 中加载源码并取出三个判定函数，
// 用最小桩替代 frame gate / rAF / document / window，不触碰真实渲染。

/**
 * 在隔离上下文中加载主循环并暴露三处门控函数。
 * @returns {object} 已上下文化的沙盒对象。
 */
function loadMainLoopGates() {
  const listeners = {};
  const sandbox = {
    Array, ArrayBuffer, Error, JSON, Math, Number, Object, Promise, String, Uint8Array,
    TextDecoder,
    performance: { now: () => 0 },
    requestAnimationFrame: () => 0,
    setTimeout: () => 0,
    clearTimeout: () => {},
    console: { log: () => {}, warn: () => {} },
    document: {
      addEventListener: (type, cb) => { listeners[type] = cb; },
      body: { classList: { contains: () => false } },
      hidden: true,
    },
    window: { addEventListener: () => {}, devicePixelRatio: 1 },
    createFrameGate: () => ({}),
    maybeTrimRuntimeCaches: () => {},
  };
  vm.createContext(sandbox);
  const source = fs.readFileSync(
    path.join(__dirname, '..', 'public', 'js', 'modules', '11-main-loop.js'),
    'utf8',
  );
  vm.runInContext(
    source
    + '\n;this.__gates = { delay: mainLoopBackgroundDelayMs, tick: tickDeepBackgroundFrame, fps: targetMainDesktopOverlayFps };',
    sandbox,
    { filename: '11-main-loop.js' },
  );
  return sandbox;
}

/**
 * 构造带深睡开关与计数同步桩的门控环境。
 * @param {object} fx 效果开关快照。
 * @returns {object} 沙盒、同步计数与设置深睡态的助手。
 */
function mainLoopGateHarness(fx) {
  const sandbox = loadMainLoopGates();
  let synced = 0;
  sandbox.fx = fx;
  sandbox.syncDesktopOverlayState = () => { synced += 1; };
  sandbox.isLiveBackgroundKeepMode = () => false;
  function setDeepSleep(deep) {
    sandbox.isDeepBackgroundMode = () => !!deep;
  }
  setDeepSleep(false);
  return {
    sandbox,
    gates: sandbox.__gates,
    getSynced: () => synced,
    setDeepSleep,
  };
}

test('B6-a 节拍：仅开任务栏歌词获得与桌面浮窗一致的 250ms 深睡延迟', () => {
  const h = mainLoopGateHarness({ desktopLyrics: false, taskbarLyrics: true, wallpaperMode: false });
  h.setDeepSleep(true);
  assert.equal(h.gates.delay(), 250);
  h.setDeepSleep(false);
  assert.equal(h.gates.delay(), 0);
});

test('B6-a 同步：仅开任务栏歌词时深睡帧仍调用 syncDesktopOverlayState', () => {
  const h = mainLoopGateHarness({ desktopLyrics: false, taskbarLyrics: true, wallpaperMode: false });
  h.gates.tick(0, 0.25);
  assert.equal(h.getSynced(), 1, '任务栏歌词复用同一条推送通道，必须同步');
});

test('B6-a 帧率：仅开任务栏歌词沿用既有表达式（未配置 60，配置则跟随）', () => {
  const fallback = mainLoopGateHarness({ desktopLyrics: false, taskbarLyrics: true, wallpaperMode: false });
  assert.equal(fallback.gates.fps(0), 60, '无独立任务栏帧率设置，沿用既有默认值');

  const configured = mainLoopGateHarness({ desktopLyrics: false, taskbarLyrics: true, wallpaperMode: false, desktopLyricsFps: 30 });
  assert.equal(configured.gates.fps(0), 30, '任务栏没有独立 fps，跟随既有表达式取值');
});

test('B6-a 全关：任务栏与桌面浮窗都关时不占用保活供给', () => {
  const h = mainLoopGateHarness({ desktopLyrics: false, taskbarLyrics: false, wallpaperMode: false });
  h.setDeepSleep(true);
  assert.equal(h.gates.delay(), 1000, '全关走普通深睡延迟');
  h.gates.tick(0, 0.25);
  assert.equal(h.getSynced(), 0, '全关不得触发歌词推送同步');
  h.setDeepSleep(false);
  assert.equal(h.gates.fps(0), 6, '全关回落到普通叠加层帧率');
});

test('B6-a 回归：桌面浮窗单独开启语义不变（含 desktopLyricsFps=0 的 vsync）', () => {
  const h = mainLoopGateHarness({ desktopLyrics: true, taskbarLyrics: false, wallpaperMode: false, desktopLyricsFps: 45 });
  h.setDeepSleep(true);
  assert.equal(h.gates.delay(), 250);
  h.gates.tick(0, 0.25);
  assert.equal(h.getSynced(), 1);
  h.setDeepSleep(false);
  assert.equal(h.gates.fps(0), 45);

  const vsync = mainLoopGateHarness({ desktopLyrics: true, taskbarLyrics: false, wallpaperMode: false, desktopLyricsFps: 0 });
  vsync.setDeepSleep(false);
  assert.equal(vsync.gates.fps(0), 0, 'desktopLyricsFps=0 仍为不限帧');
});

test('B6-a 帧率：仓库默认 desktopLyricsFps=0 且仅开任务栏歌词为显式不限帧', () => {
  // fxDefaults.desktopLyricsFps 默认为 0，不得被 `|| 60` 误判成缺省。
  const h = mainLoopGateHarness({ desktopLyrics: false, taskbarLyrics: true, wallpaperMode: false, desktopLyricsFps: 0 });
  h.setDeepSleep(false);
  assert.equal(h.gates.fps(0), 0, 'desktopLyricsFps=0 是显式不限帧，与桌面浮窗口径一致');
});

// ===== B10-b：Windows 最小高度约束下按真实尺寸贴边 =====

test('B10-b 计算：回灌系统强制后的实际高度，底边贴齐工作区下沿且不越屏', () => {
  const display = {
    bounds: { x: 0, y: 0, width: 2560, height: 1440 },
    workArea: { x: 0, y: 0, width: 2560, height: 1440 },
  };
  const base = computeTaskbarLyricBounds(display, {});
  assert.equal(base.height, TASKBAR_LYRIC_DEFAULTS.height);
  assert.equal(base.y + base.height, display.workArea.height);

  const forced = computeTaskbarLyricBounds(display, {}, { height: 39 });
  assert.equal(forced.height, 39);
  assert.equal(forced.y, display.workArea.height - 39);
  assert.ok(forced.y + forced.height <= display.bounds.height + 1, '底边不得越出屏幕');
});

test('B10-b 运行时：读回系统最小高度后重算贴边，并在工作区变化时跟随', () => {
  const liveDisplay = {
    bounds: { ...PRIMARY_DISPLAY.bounds },
    workArea: { ...PRIMARY_DISPLAY.workArea },
  };
  const { runtime, created } = makeRuntime('win32', [liveDisplay], MinHeightBrowserWindow);
  runtime.setEnabled(true, { text: '任务栏歌词' });
  const win = created[0];
  const bounds = win.getBounds();
  assert.equal(bounds.height, 39, '应呈现系统强制后的最小高度');
  assert.equal(
    bounds.y + bounds.height,
    liveDisplay.workArea.y + liveDisplay.workArea.height,
    '底边必须贴齐任务栏内沿（工作区下沿）'
  );
  assert.ok(
    bounds.y + bounds.height <= liveDisplay.bounds.y + liveDisplay.bounds.height + 1,
    '底边不得超过屏幕下沿 1px'
  );

  // 任务栏高度 / 分辨率 / DPI 变化后重算仍贴边。
  liveDisplay.workArea = { x: 0, y: 0, width: 1920, height: 1000 };
  runtime.handleDisplayChanged(null);
  const moved = win.getBounds();
  assert.equal(moved.y + moved.height, 1000, '工作区变化后仍贴齐新的下沿');
  assert.ok(moved.y + moved.height <= liveDisplay.bounds.y + liveDisplay.bounds.height + 1);
  runtime.dispose();
});

test('B6-a 组合：wallpaperMode 与任务栏歌词并存不回退既有语义', () => {
  const combined = mainLoopGateHarness({ desktopLyrics: false, taskbarLyrics: true, wallpaperMode: true });
  combined.setDeepSleep(true);
  assert.equal(combined.gates.delay(), 250);
  combined.gates.tick(0, 0.25);
  assert.equal(combined.getSynced(), 1);
  combined.setDeepSleep(false);
  assert.equal(combined.gates.fps(0), 60, '无 fps 配置时沿用属性缺省 60');

  const wallpaperOnly = mainLoopGateHarness({ desktopLyrics: false, taskbarLyrics: false, wallpaperMode: true });
  wallpaperOnly.setDeepSleep(true);
  assert.equal(wallpaperOnly.gates.delay(), 250, '仅壁纸模式的保活语义不变');
});
