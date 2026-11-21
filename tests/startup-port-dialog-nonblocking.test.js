'use strict';

/**
 * tests/startup-port-dialog-nonblocking.test.js — B5 §9 遗留：启动失败 / 端口占用路径不得再阻塞主进程
 *
 * 背景：B4 已把「恢复上限」和「运行期未捕获异常」的 dialog.showErrorBox 改成非阻塞
 * showMessageBox，但启动失败路径（reportWindowCreationFailure）与端口锁杀进程失败路径
 * （acquireLockedPort）仍留在同步阻塞的 showErrorBox。Windows 上 showErrorBox 会同步
 * 阻塞主进程，前者会让 setImmediate(app.quit()) 永远等不到执行（只弹框不退出），
 * 后者会把端口锁重试循环冻在弹窗上。
 *
 * 契约：
 *   ① desktop/main.js 产品路径不得再出现 dialog.showErrorBox(
 *   ② 启动失败：非阻塞提示 + appQuitting + 有界 setTimeout(app.quit) 退出，不再 setImmediate 秒退
 *   ③ 端口锁杀进程失败：非阻塞提示，循环继续探测/重试
 *   ④ 有界退出等待是正且有上限的常量
 *   ⑤ showNonBlockingErrorDialog 仍走非阻塞 dialog.showMessageBox
 *   ⑥ 端口锁决策层契约不回退：仍调用 buildPortLockDialog，且不硬编码 defaultId:0 / 按钮组
 *   ⑦ 启动失败等待期间 window-all-closed 不得抢先退出（否则 8s 提示窗口被瞬间收走）
 *
 * 运行：node --test tests/startup-port-dialog-nonblocking.test.js
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const mainText = fs.readFileSync(path.join(ROOT, 'desktop', 'main.js'), 'utf8');

function sourceBlock(text, startNeedle, endNeedle) {
  const start = text.indexOf(startNeedle);
  assert(start >= 0, `缺少源码片段: ${startNeedle}`);
  const end = text.indexOf(endNeedle, start + startNeedle.length);
  assert(end > start, `缺少源码片段结束标记: ${endNeedle}`);
  return text.slice(start, end);
}

test('① 产品路径不再出现同步阻塞的 dialog.showErrorBox', () => {
  assert.equal(mainText.includes('dialog.showErrorBox('), false,
    'desktop/main.js 不得再使用 dialog.showErrorBox（Windows 上同步阻塞主进程）');
});

test('② 启动失败路径：非阻塞提示 + 有界退出，不再 setImmediate 秒退', () => {
  const block = sourceBlock(mainText, 'function reportWindowCreationFailure(context, error)', 'function bindStartupFailureHandlers()');
  assert.match(block, /showNonBlockingErrorDialog\(`Stellaflix 启动失败/,
    '启动失败必须用非阻塞提示，且保留「Stellaflix 启动失败」标题供回归定位');
  assert.match(block, /appQuitting\s*=\s*true/, '启动失败必须标记退出，避免 0 窗口僵尸进程');
  assert.match(block, /setTimeout\(\(\)\s*=>\s*app\.quit\(\),\s*STARTUP_FAILURE_DIALOG_QUIT_MS\)/,
    '启动失败必须走有界退出，而不是立刻 quit（用户看不到原因）');
  assert.doesNotMatch(block, /setImmediate\(\(\)\s*=>\s*app\.quit\(\)\)/,
    '启动失败不得再用 setImmediate 秒退（非阻塞提示还没来得及显示）');
});

test('③ 端口锁杀进程失败路径：非阻塞提示，循环继续', () => {
  const block = sourceBlock(mainText, 'async function acquireLockedPort(port)', 'function startupDelay');
  assert.match(block, /showNonBlockingErrorDialog\(\s*'无法结束占用进程'/,
    '结束占用失败必须用非阻塞提示，不能冻住端口锁循环');
  assert.doesNotMatch(block, /dialog\.showErrorBox\(/);
  assert.match(block, /buildPortLockDialog\s*\(/, '端口锁仍必须走纯决策层');
  assert.doesNotMatch(block, /defaultId:\s*0/, '端口锁弹窗不得再把杀进程设成默认按钮');
  assert.doesNotMatch(block, /buttons:\s*\[\s*'结束占用并重试'/, '按钮组应由决策层给出');
});

test('④ 有界退出等待是正且有上限的常量', () => {
  const match = mainText.match(/STARTUP_FAILURE_DIALOG_QUIT_MS\s*=\s*(\d+)/);
  assert(match, '必须定义 STARTUP_FAILURE_DIALOG_QUIT_MS');
  const value = Number(match[1]);
  assert(Number.isFinite(value) && value > 0 && value <= 60000,
    `启动失败退出等待必须是有界常量（实际 ${value}）`);
});

test('⑤ showNonBlockingErrorDialog 仍走非阻塞 showMessageBox', () => {
  const block = sourceBlock(mainText, 'function showNonBlockingErrorDialog(title, message)', 'function recoverMainWindowAfterRendererGone');
  assert.match(block, /dialog\.showMessageBox/, '错误提示必须走非阻塞 showMessageBox');
  assert.doesNotMatch(block, /dialog\.showErrorBox/);
  assert.match(block, /mainWindow/, '提示必须挂在存活主窗口上，否则会被遮挡');
});

test('⑥ 端口锁纯决策层不回退', () => {
  const src = fs.readFileSync(path.join(ROOT, 'desktop', 'port-lock.js'), 'utf8');
  assert.doesNotMatch(src, /require\('electron'\)/);
  assert.doesNotMatch(src, /showMessageBox/);
  const { buildPortLockDialog } = require(path.join(ROOT, 'desktop', 'port-lock.js'));
  const d = buildPortLockDialog(3000, { pid: '4321', name: 'node.exe' });
  const killIdx = d.buttons.findIndex((b) => /结束|kill/i.test(b));
  assert.ok(killIdx >= 0, '自身残留进程仍应提供结束按钮');
  assert.notEqual(d.defaultId, killIdx, 'defaultId 不得是杀进程项');
  assert.equal(d.buttons[d.defaultId], d.buttons[d.cancelId], '回车与 Esc 必须落在同一安全项');
});

test('⑦ 启动失败等待期间 window-all-closed 不得抢先退出', () => {
  const block = sourceBlock(mainText, "app.on('window-all-closed'", "app.on('before-quit'");
  assert.match(block, /if \(startupFailureQuitPending\) return;/,
    'window-all-closed 必须尊重启动失败的有界退出等待，否则提示窗口被瞬间收走');
  assert.match(mainText, /let startupFailureQuitPending = false;/, '必须声明 startupFailureQuitPending');
  const failure = sourceBlock(mainText, 'function reportWindowCreationFailure(context, error)', 'function bindStartupFailureHandlers()');
  assert.match(failure, /startupFailureQuitPending = true;/, '启动失败必须置位该标志');
  assert.match(failure, /mainWindow = null;/, '失败窗口必须先摘除，避免提示挂在待销毁窗口上');
  assert.match(failure, /if \(!startupFailureQuitPending\)/, '重复失败不得重复安排退出/重复弹提示');
});
