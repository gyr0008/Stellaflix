'use strict';

// QA 离屏实例启动器：复制曲库副本、独立端口、独立 userData，不触碰用户真实实例与偏好。
// 复用 desktop/main.js 本体的既存 QA 通道，不新增第二套启动逻辑。

const fs = require('fs');
const path = require('path');
// 必须在任何 await 之前拿到 electron app 句柄：否则等待子进程期间 app 可能已经 ready，
// 之后再 require desktop/main.js 会撞上 registerSchemesAsPrivileged 的 ready 前置校验。
const { app: electronApp, BrowserWindow: ElectronBrowserWindow } = require('electron');
const { ROOT, QA_DIR, REAL_DB, OUT_ROOT, ensureDir, sleep } = require('./util');

const DEFAULT_PORT = 34111;
const MAIN_WINDOW_TIMEOUT_MS = 120000;

function qaPort() {
  const raw = Number(process.env.PERF_QA_PORT);
  return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : DEFAULT_PORT;
}

function prepareQaUserData() {
  // 上一轮被硬杀（taskkill）后，QA userData 的 GPU/Quota 缓存可能处于锁定或半损坏状态，
  // 表现为启动期 "Unable to move the cache: 拒绝访问" 与窗口异常关闭。
  // 需要在下一轮开始前重置时设置 PERF_QA_RESET_USER_DATA=1。
  if (String(process.env.PERF_QA_RESET_USER_DATA || '') === '1' && fs.existsSync(QA_DIR)) {
    try {
      fs.rmSync(QA_DIR, { recursive: true, force: true });
    } catch (_e) { /* 重置失败不阻塞，后续缓存错误会被记录 */ }
  }
  ensureDir(QA_DIR);
  const dest = path.join(QA_DIR, 'library.db');
  let copied = false;
  let bytes = 0;
  if (fs.existsSync(REAL_DB)) {
    fs.copyFileSync(REAL_DB, dest);
    copied = fs.existsSync(dest);
    if (copied) bytes = fs.statSync(dest).size;
  }
  return { dir: QA_DIR, dbCopied: copied, dbBytes: bytes };
}

function applyQaEnv(port) {
  process.env.STELLAFLIX_STARTUP_QA_HIDDEN = '1';
  process.env.STELLAFLIX_STARTUP_QA_USER_DATA = QA_DIR;
  process.env.STELLAFLIX_USER_DATA = QA_DIR;
  process.env.STELLAFLIX_QA_SERVER_PORT = String(port);
  process.env.STELLAFLIX_STARTUP_QA_EXIT_MS = '0';
}

function isMainWindow(win, port) {
  try {
    const url = String(win.webContents.getURL() || '');
    return url.indexOf('127.0.0.1:' + port) >= 0 && url.indexOf('startupAttempt') >= 0;
  } catch (_e) {
    return false;
  }
}

async function findMainWindow(BrowserWindow, port, timeoutMs) {
  const deadline = Date.now() + (timeoutMs || MAIN_WINDOW_TIMEOUT_MS);
  while (Date.now() < deadline) {
    const wins = (BrowserWindow || ElectronBrowserWindow).getAllWindows();
    for (const win of wins) {
      if (!win.isDestroyed() && isMainWindow(win, port)) return win;
    }
    await sleep(400);
  }
  throw new Error('MAIN_WINDOW_TIMEOUT');
}

async function launch(options) {
  const opts = options || {};
  const port = opts.port || qaPort();
  const qa = prepareQaUserData();
  applyQaEnv(port);

  const app = electronApp;
  const BrowserWindow = ElectronBrowserWindow;
  const startedAt = Date.now();
  require(path.join(ROOT, 'desktop', 'main.js'));

  await app.whenReady();
  const readyAt = Date.now();
  const win = await findMainWindow(BrowserWindow, port, opts.windowTimeoutMs || MAIN_WINDOW_TIMEOUT_MS);
  const windowFoundAt = Date.now();

  return {
    app,
    BrowserWindow,
    win,
    port,
    qa,
    timings: {
      launchedAt: startedAt,
      appReadyAt: readyAt,
      windowFoundAt,
      appReadyMs: readyAt - startedAt,
      windowFoundMs: windowFoundAt - startedAt,
    },
  };
}

function windowsSnapshot(BrowserWindow) {
  return BrowserWindow.getAllWindows().map((w) => {
    let url = '';
    try { url = w.webContents.getURL(); } catch (_e) { /* ignore */ }
    return {
      id: w.id,
      title: String(w.getTitle() || '').slice(0, 80),
      url: String(url).slice(0, 160),
      visible: w.isVisible(),
      opacity: (function () { try { return w.getOpacity(); } catch (_e) { return null; } })(),
      destroyed: w.isDestroyed(),
    };
  });
}

module.exports = {
  launch,
  findMainWindow,
  windowsSnapshot,
  prepareQaUserData,
  applyQaEnv,
  isMainWindow,
  qaPort,
  DEFAULT_PORT,
};
