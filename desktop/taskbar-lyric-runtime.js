'use strict';
// Windows 任务栏歌词（吸附窗方案，不引入原生模块）。
//
// 设计取舍：
// - 不做原生 SetParent / 任务栏嵌入，只用一个透明、无边框、置顶、skipTaskbar 的
//   Electron BrowserWindow，贴在任务栏长边外侧上方，视觉上等同「状态栏歌词」。
// - 平台门槛：仅 win32 允许建窗；其它平台 setEnabled/update 一律降级为「未创建」，不报错。
// - 点击穿透优先：窗口恒 setIgnoreMouseEvents(true, {forward:true})，不抢任务栏点击。
// - 数据通道复用桌面浮窗：主进程把 desktop-lyrics payload 原样转发到本窗口，
//   页面用同一个 overlay-preload.js 桥（stellaflix-desktop-lyrics-state）消费，
//   行模型归一（normalizeLyricsLine）与逐字比例（wordFillFraction）都复用 B3 的实现，不再造第二套。
// - 依赖注入（screen / BrowserWindow / platform / overlayUrl）：单测用假对象即可覆盖定位与生命周期。
// - Windows 最小尺寸：frameless + transparent 窗口会被系统/Chromium 强制最小高度（本机实测≈39px），
//   因此贴边坐标不能按配置高度直接算，必须读回真实 bounds 后按实际高度重新对齐（见 applyBounds）。

const TASKBAR_LYRIC_CHANNEL = 'stellaflix-desktop-lyrics-state';
const TASKBAR_LYRIC_DEFAULTS = Object.freeze({
  height: 28,
  minHeight: 20,
  maxHeight: 64,
  verticalWidth: 28,
  minVerticalWidth: 20,
  maxVerticalWidth: 64,
});
// 任务栏四边候选顺序（inset 相同时的优先级）；底部最常用，排第一。
const TASKBAR_EDGE_PRIORITY = Object.freeze(['bottom', 'top', 'left', 'right']);
// 小于该值（CSS 像素 / DIP）的 inset 视为「任务栏自动隐藏或不存在」。
const TASKBAR_EDGE_EPSILON = 0.5;
// 允许转发给页面的字段白名单：只带渲染必需项，避免 customFont.dataUrl 等大块数据重复下发。
const TASKBAR_LYRIC_PAYLOAD_KEYS = Object.freeze([
  'text',
  'progress',
  'progressSpan',
  'line',
  'title',
  'artist',
  'playing',
  // 窗口尺寸：页面据此判定任务栏是否竖排（宽 < 高）。真实值由 sendState 用
  // win.getBounds() 覆盖注入，白名单只是允许外部显式传入时透传。
  'width',
  'height',
]);

function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function isTaskbarLyricSupported(platform) {
  return platform === 'win32';
}

/**
 * 从 display.bounds 与 display.workArea 的差值推断任务栏所在边。
 * workArea 已扣除任务栏（Windows），因此四边 inset 中最大者即任务栏位置。
 * @param {{bounds?:object, workArea?:object}} display Electron Display
 * @param {{edgePriority?:string[]}} [options]
 * @returns {{edge:string, thickness:number, insets:object, autoHidden:boolean}}
 */
function detectTaskbarEdge(display, options = {}) {
  const bounds = (display && display.bounds) || { x: 0, y: 0, width: 0, height: 0 };
  const workArea = (display && display.workArea) || bounds;
  const insets = {
    bottom: Math.max(0, (bounds.y + bounds.height) - (workArea.y + workArea.height)),
    top: Math.max(0, workArea.y - bounds.y),
    left: Math.max(0, workArea.x - bounds.x),
    right: Math.max(0, (bounds.x + bounds.width) - (workArea.x + workArea.width)),
  };
  const priority = Array.isArray(options.edgePriority) && options.edgePriority.length
    ? options.edgePriority
    : TASKBAR_EDGE_PRIORITY;
  let edge = 'bottom';
  let thickness = -1;
  for (let i = 0; i < priority.length; i += 1) {
    const name = priority[i];
    if (!Object.prototype.hasOwnProperty.call(insets, name)) continue;
    const value = insets[name];
    // 严格大于才替换：等值时保留优先级靠前的边。
    if (value > thickness) {
      edge = name;
      thickness = value;
    }
  }
  if (thickness <= TASKBAR_EDGE_EPSILON) {
    return { edge: 'bottom', thickness: 0, insets, autoHidden: true };
  }
  return { edge, thickness, insets, autoHidden: false };
}

function clampBoundsToDisplay(bounds, displayBounds, edge, minSize = 16, anchorArea = null) {
  const min = Math.max(1, Number(minSize) || 16);
  const area = displayBounds || { x: 0, y: 0, width: 0, height: 0 };
  const anchor = anchorArea || area;
  const next = {
    x: Math.round(Number(bounds.x) || 0),
    y: Math.round(Number(bounds.y) || 0),
    width: Math.round(Number(bounds.width) || min),
    height: Math.round(Number(bounds.height) || min),
  };
  next.width = Math.max(min, Math.min(next.width, area.width));
  next.height = Math.max(min, Math.min(next.height, area.height));
  // 右/下边界 = 显示区原点 + (显示区尺寸 - 窗口尺寸)。负原点副屏（area.x < 0）下
  // 旧写法 Math.max(area.x, ...) 会把边界抬到 0 附近，导致窗口被夹出副屏。
  const maxX = area.x + Math.max(0, area.width - next.width);
  const maxY = area.y + Math.max(0, area.height - next.height);
  next.x = Math.round(clampNumber(next.x, area.x, maxX, area.x));
  next.y = Math.round(clampNumber(next.y, area.y, maxY, area.y));
  // 吸附边贴齐是硬要求：按 anchor（工作区）重新计算贴边坐标，避免被显示区外框拉偏。
  if (edge === 'left') next.x = anchor.x;
  else if (edge === 'right') next.x = anchor.x + anchor.width - next.width;
  else if (edge === 'top') next.y = anchor.y;
  else next.y = anchor.y + anchor.height - next.height;
  return next;
}

/**
 * 计算任务栏歌词窗口应处的位置（DIP，Electron setBounds 同单位）。
 *
 * resolvedSize 用于把「系统强制后的真实尺寸」回灌进贴边计算：Windows 上
 * frameless + transparent 窗口会被系统/Chromium 强制最小高度（本机实测约 39px），
 * 若仍按配置高度（28）算 y，窗口底边会越过屏幕下沿。传入实际尺寸后按它重新对齐。
 * @param {{bounds?:object, workArea?:object, scaleFactor?:number}} display
 * @param {{height?:number, verticalWidth?:number, minHeight?:number, maxHeight?:number,
 *          minVerticalWidth?:number, maxVerticalWidth?:number, edgePriority?:string[]}} [options]
 * @param {{width?:number, height?:number}} [resolvedSize]
 * @returns {{x:number,y:number,width:number,height:number,edge:string,autoHidden:boolean}}
 */
function computeTaskbarLyricBounds(display, options = {}, resolvedSize = null) {
  const bounds = (display && display.bounds) || { x: 0, y: 0, width: 0, height: 0 };
  const workArea = (display && display.workArea) || bounds;
  const detected = detectTaskbarEdge(display, options);
  const resolvedHeight = resolvedSize && Number.isFinite(Number(resolvedSize.height))
    ? Math.round(Number(resolvedSize.height))
    : null;
  const resolvedWidth = resolvedSize && Number.isFinite(Number(resolvedSize.width))
    ? Math.round(Number(resolvedSize.width))
    : null;
  const height = resolvedHeight != null ? resolvedHeight : Math.round(clampNumber(
    options.height,
    options.minHeight == null ? TASKBAR_LYRIC_DEFAULTS.minHeight : options.minHeight,
    options.maxHeight == null ? TASKBAR_LYRIC_DEFAULTS.maxHeight : options.maxHeight,
    TASKBAR_LYRIC_DEFAULTS.height
  ));
  const verticalWidth = resolvedWidth != null ? resolvedWidth : Math.round(clampNumber(
    options.verticalWidth,
    options.minVerticalWidth == null ? TASKBAR_LYRIC_DEFAULTS.minVerticalWidth : options.minVerticalWidth,
    options.maxVerticalWidth == null ? TASKBAR_LYRIC_DEFAULTS.maxVerticalWidth : options.maxVerticalWidth,
    TASKBAR_LYRIC_DEFAULTS.verticalWidth
  ));

  let x = workArea.x;
  let y = workArea.y;
  let width = workArea.width;
  let winHeight = height;
  if (detected.edge === 'top') {
    x = workArea.x;
    y = workArea.y;
    width = workArea.width;
    winHeight = height;
  } else if (detected.edge === 'left') {
    x = workArea.x;
    y = workArea.y;
    width = verticalWidth;
    winHeight = workArea.height;
  } else if (detected.edge === 'right') {
    x = workArea.x + workArea.width - verticalWidth;
    y = workArea.y;
    width = verticalWidth;
    winHeight = workArea.height;
  } else {
    // bottom：默认，含任务栏自动隐藏时按屏幕底边贴齐。
    x = workArea.x;
    y = workArea.y + workArea.height - height;
    width = workArea.width;
    winHeight = height;
  }

  const clamped = clampBoundsToDisplay(
    { x, y, width, height: winHeight },
    bounds,
    detected.edge,
    Math.min(height, verticalWidth),
    workArea
  );
  return {
    x: clamped.x,
    y: clamped.y,
    width: clamped.width,
    height: clamped.height,
    edge: detected.edge,
    autoHidden: detected.autoHidden,
  };
}

/**
 * 创建任务栏歌词运行时。
 * @param {object} deps { screen, BrowserWindow, platform, overlayUrl, preloadPath, logger, options }
 */
function createTaskbarLyricRuntime(deps = {}) {
  const screen = deps.screen || null;
  const BrowserWindowCtor = deps.BrowserWindow || null;
  const platform = deps.platform || (typeof process !== 'undefined' ? process.platform : '');
  const overlayUrl = typeof deps.overlayUrl === 'function' ? deps.overlayUrl : () => '';
  const preloadPath = typeof deps.preloadPath === 'string' ? deps.preloadPath : '';
  const logger = deps.logger || console;
  const options = {
    ...TASKBAR_LYRIC_DEFAULTS,
    ...(deps.options || {}),
  };

  let win = null;
  let enabled = false;
  let lastPayload = null;

  function isSupported() {
    return isTaskbarLyricSupported(platform);
  }

  function selectDisplay(preferredBounds) {
    if (!screen) return null;
    try {
      if (preferredBounds && typeof screen.getDisplayMatching === 'function') {
        const matched = screen.getDisplayMatching(preferredBounds);
        if (matched) return matched;
      }
      if (typeof screen.getPrimaryDisplay === 'function') return screen.getPrimaryDisplay();
    } catch (e) {
      logger.warn('[TaskbarLyric] display selection failed:', e && e.message ? e.message : e);
    }
    return null;
  }

  function readWindowBounds(winRef) {
    try {
      return typeof winRef.getBounds === 'function' ? winRef.getBounds() : null;
    } catch (_) {
      return null;
    }
  }

  function sameBounds(a, b) {
    if (!a || !b) return false;
    return Math.round(Number(a.x)) === Math.round(Number(b.x))
      && Math.round(Number(a.y)) === Math.round(Number(b.y))
      && Math.round(Number(a.width)) === Math.round(Number(b.width))
      && Math.round(Number(a.height)) === Math.round(Number(b.height));
  }

  /**
   * 落位并贴边。Windows/Chromium 会强制窗口最小尺寸（本机 frameless+transparent
   * 实测最小高约 39px），请求高度可能小于该下限。这里最多三轮收敛：先按配置落位，
   * 再读回真实 bounds，用真实尺寸重算贴边坐标，保证底边不越出屏幕且贴齐任务栏内沿。
   */
  function applyBounds(winRef, preferredBounds) {
    if (!winRef || (typeof winRef.isDestroyed === 'function' && winRef.isDestroyed())) return null;
    const display = selectDisplay(preferredBounds);
    if (!display) return null;
    const edge = detectTaskbarEdge(display, options).edge;
    let next = computeTaskbarLyricBounds(display, options);
    for (let pass = 0; pass < 3; pass += 1) {
      const current = readWindowBounds(winRef);
      if (current && sameBounds(current, next)) break;
      if (typeof winRef.setBounds === 'function') winRef.setBounds(next, false);
      const actual = readWindowBounds(winRef);
      if (!actual) break;
      const resolved = {};
      if ((edge === 'top' || edge === 'bottom')
        && Math.round(Number(actual.height)) !== Math.round(Number(next.height))) {
        resolved.height = Math.round(Number(actual.height));
      }
      if ((edge === 'left' || edge === 'right')
        && Math.round(Number(actual.width)) !== Math.round(Number(next.width))) {
        resolved.width = Math.round(Number(actual.width));
      }
      if (!Object.keys(resolved).length) break;
      const revised = computeTaskbarLyricBounds(display, options, resolved);
      if (sameBounds(revised, next)) break;
      next = revised;
    }
    return next;
  }

  function normalizePayload(payload) {
    const source = payload && typeof payload === 'object' ? payload : {};
    const out = {};
    for (let i = 0; i < TASKBAR_LYRIC_PAYLOAD_KEYS.length; i += 1) {
      const key = TASKBAR_LYRIC_PAYLOAD_KEYS[i];
      if (Object.prototype.hasOwnProperty.call(source, key)) out[key] = source[key];
    }
    return out;
  }

  function sendState() {
    if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) return false;
    if (!win.webContents || typeof win.webContents.send !== 'function') return false;
    const payload = {
      enabled: true,
      ...normalizePayload(lastPayload),
    };
    // 注入真实窗口尺寸（DIP），页面据此判定竖排；取不到时不下发，避免误判。
    try {
      const bounds = typeof win.getBounds === 'function' ? win.getBounds() : null;
      if (bounds) {
        payload.width = Math.round(Number(bounds.width) || 0);
        payload.height = Math.round(Number(bounds.height) || 0);
      }
    } catch (_) { /* 假窗口无 getBounds 时忽略 */ }
    win.webContents.send(TASKBAR_LYRIC_CHANNEL, payload);
    return true;
  }

  function createWindow(payload) {
    if (!isSupported()) return null;
    if (win && !(typeof win.isDestroyed === 'function' && win.isDestroyed())) return win;
    if (typeof BrowserWindowCtor !== 'function') return null;
    const created = new BrowserWindowCtor({
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      movable: false,
      focusable: false,
      skipTaskbar: true,
      show: false,
      title: 'Stellaflix Taskbar Lyrics',
      webPreferences: {
        preload: preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        backgroundThrottling: false,
      },
    });
    win = created;
    try {
      if (typeof created.setAlwaysOnTop === 'function') created.setAlwaysOnTop(true, 'screen-saver');
    } catch (e) {
      logger.warn('[TaskbarLyric] always-on-top setup skipped:', e && e.message ? e.message : e);
    }
    try {
      if (typeof created.setVisibleOnAllWorkspaces === 'function') {
        created.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
      }
    } catch (_) { /* 非 macOS 常不支持，忽略 */ }
    // 点击穿透优先：本窗口永远不接管指针，避免挡住任务栏。
    try {
      if (typeof created.setIgnoreMouseEvents === 'function') created.setIgnoreMouseEvents(true, { forward: true });
    } catch (e) {
      logger.warn('[TaskbarLyric] click-through setup skipped:', e && e.message ? e.message : e);
    }
    applyBounds(created, null);
    if (typeof created.once === 'function') {
      created.once('ready-to-show', () => {
        // 身份守卫：旧窗的延迟 ready-to-show 不得操作（show/send）新窗。
        if (win !== created) return;
        if (typeof win.isDestroyed === 'function' && win.isDestroyed()) return;
        if (typeof win.showInactive === 'function') win.showInactive();
        sendState();
        // 显示阶段系统仍可能把窗口抬到最小尺寸，按真实 bounds 再收敛一次贴边。
        applyBounds(created, null);
      });
    }
    if (typeof created.on === 'function') {
      created.on('closed', () => {
        // 竞态守卫：只有「当前实例」被关闭才清句柄；快速关→开时旧窗的异步
        // closed 不得把新窗句柄清空，否则窗口失控且再也关不掉。
        if (win === created) win = null;
      });
    }
    try {
      const url = overlayUrl();
      if (url && typeof created.loadURL === 'function') {
        Promise.resolve(created.loadURL(url)).catch((e) => {
          logger.warn('[TaskbarLyric] load failed:', e && e.message ? e.message : e);
        });
      }
    } catch (e) {
      logger.warn('[TaskbarLyric] load failed:', e && e.message ? e.message : e);
    }
    if (payload) lastPayload = payload;
    return created;
  }

  function destroyWindow() {
    const target = win;
    win = null;
    if (!target) return false;
    try {
      if (typeof target.isDestroyed === 'function' && target.isDestroyed()) return false;
    } catch (_) { /* 假窗口可能没有该方法 */ }
    try {
      if (typeof target.close === 'function') target.close();
      else if (typeof target.destroy === 'function') target.destroy();
    } catch (e) {
      logger.warn('[TaskbarLyric] window close failed:', e && e.message ? e.message : e);
      try {
        if (typeof target.destroy === 'function') target.destroy();
      } catch (_) { /* 尽最大努力清理 */ }
    }
    return true;
  }

  /**
   * 开关。幂等：重复 true 不重建窗口；重复 false 不重复销毁。
   * @param {boolean} value
   * @param {object} [payload]
   * @param {object} [preferredBounds] 主窗口 bounds，用于多屏时选择目标显示器。
   */
  function setEnabled(value, payload, preferredBounds) {
    if (!isSupported()) {
      enabled = false;
      destroyWindow();
      return { ok: true, enabled: false, created: false, reason: 'UNSUPPORTED_PLATFORM' };
    }
    if (payload && typeof payload === 'object') lastPayload = payload;
    const next = value === true;
    if (!next) {
      enabled = false;
      destroyWindow();
      return { ok: true, enabled: false, created: false };
    }
    enabled = true;
    if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) {
      createWindow(lastPayload);
      applyBounds(win, preferredBounds || null);
    } else {
      applyBounds(win, preferredBounds || null);
    }
    sendState();
    return {
      ok: true,
      enabled: true,
      created: !!(win && !(typeof win.isDestroyed === 'function' && win.isDestroyed())),
    };
  }

  /**
   * 转发一句歌词。仅在窗口存在时投递；返回 delivered 便于测试与诊断。
   */
  function update(payload) {
    if (payload && typeof payload === 'object') lastPayload = payload;
    if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) {
      return { ok: true, delivered: false, reason: 'WINDOW_NOT_READY' };
    }
    return { ok: true, delivered: sendState() };
  }

  /**
   * 显示器布局变化（插拔屏、任务栏移动、DPI 变化）时重算并贴边。
   * @param {object} [preferredBounds] 主窗口 bounds，用于多屏选择。
   */
  function handleDisplayChanged(preferredBounds) {
    if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) {
      return { ok: true, repositioned: false };
    }
    const next = applyBounds(win, preferredBounds || null);
    return { ok: true, repositioned: !!next, bounds: next };
  }

  /** 退出 / 主窗口关闭清理。幂等。 */
  function dispose() {
    enabled = false;
    lastPayload = null;
    destroyWindow();
    return { ok: true };
  }

  function getSnapshot() {
    return {
      supported: isSupported(),
      enabled,
      hasWindow: !!(win && !(typeof win.isDestroyed === 'function' && win.isDestroyed())),
      bounds: computeTaskbarLyricBounds(selectDisplay(null) || { bounds: { x: 0, y: 0, width: 0, height: 0 } }, options),
    };
  }

  return {
    isSupported,
    setEnabled,
    update,
    handleDisplayChanged,
    dispose,
    getSnapshot,
    computeBounds: (display, opts) => computeTaskbarLyricBounds(display, { ...options, ...(opts || {}) }),
    getWindow: () => win,
  };
}

module.exports = {
  TASKBAR_EDGE_PRIORITY,
  TASKBAR_LYRIC_CHANNEL,
  TASKBAR_LYRIC_DEFAULTS,
  clampBoundsToDisplay,
  computeTaskbarLyricBounds,
  createTaskbarLyricRuntime,
  detectTaskbarEdge,
  isTaskbarLyricSupported,
};
