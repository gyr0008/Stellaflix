'use strict';
// B4：Windows 任务栏歌词运行时单测。用假 screen / 假 BrowserWindow 覆盖定位、多屏、
// DPI/workArea 边界与生命周期，不依赖真机 Electron。

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  TASKBAR_LYRIC_CHANNEL,
  TASKBAR_LYRIC_DEFAULTS,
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
    this.closeListeners.forEach((cb) => cb());
  }
  destroy() { this.destroyed = true; }
  loadURL(url) { this.url = url; return Promise.resolve(); }
  get webContents() {
    return { send: (channel, payload) => this.sent.push({ channel, payload }) };
  }
}

function makeRuntime(platform = 'win32', displays = [PRIMARY_DISPLAY]) {
  FakeBrowserWindow.instances = [];
  const created = [];
  function BrowserWindowSpy(options) {
    const win = new FakeBrowserWindow(options);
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
