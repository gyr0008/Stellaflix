'use strict';
// B10-a：任务栏歌词开关必须登记进视觉控制台布局。
// 本仓控制台会按 FX_CONSOLE_LAYOUT 把控件搬进分组，未登记的 .fx-toggle 会被顶层
// 残余清扫从 #fx-panel 摘掉（B9-T1 缺陷）。这里用 jsdom 真的跑一遍重组来验证落位，
// 并用开关自身的 onclick 验证点击切换 fx.taskbarLyrics 的行为。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const indexHtml = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
const consoleSource = fs.readFileSync(
  path.join(ROOT, 'public', 'js', 'modules', '07-fx', '09-console-workspace.js'),
  'utf8',
);

test('B10-a 任务栏歌词开关登记进「歌词 · 桌面歌词」分组并真实落位', () => {
  assert.match(consoleSource, /fxConsoleItem\('t-taskbarLyrics',\s*'任务栏歌词'/,
    'FX_CONSOLE_LAYOUT 缺少任务栏歌词开关');

  const { JSDOM } = require('jsdom');
  const dom = new JSDOM(indexHtml);
  const document = dom.window.document;
  const context = vm.createContext({
    document,
    window: dom.window,
    console: { warn() {}, log() {}, error() {} },
    fxPanelTab: 'lyrics',
    setFxPanelTab() {},
  });
  vm.runInContext(consoleSource.replace(/^'use strict';/m, ''), context, { filename: '09-console-workspace.js' });
  context.organizeFxConsoleWorkspace();

  const node = document.getElementById('t-taskbarLyrics');
  assert.ok(node && node.isConnected, '任务栏歌词开关被控制台残余回收摘掉了');
  const group = node.closest('[data-fx-console-group]');
  assert.ok(group, '任务栏歌词没有落进任何控制台分组');
  assert.equal(group.getAttribute('data-fx-console-group'), 'desktop', '应落在「桌面歌词」分组');
  const page = node.closest('.fx-tab-page');
  assert.ok(page && page.getAttribute('data-fx-page') === 'lyrics', '应落在「歌词」标签页');
  assert.notEqual(node.parentNode, document.getElementById('fx-panel'), '不得留在 #fx-panel 顶层游离态');

  const entry = context.fxConsoleRegistry.find((item) => item.element === node);
  assert.ok(entry, '控制台注册表缺少任务栏歌词条目');
  assert.equal(entry.title, '任务栏歌词');
  assert.equal(entry.tab, 'lyrics');
});

test('B10-a 点击开关切换 fx.taskbarLyrics 并触发主进程同步', () => {
  const { JSDOM } = require('jsdom');
  const document = new JSDOM(indexHtml).window.document;
  const el = document.getElementById('t-taskbarLyrics');
  const onclick = el.getAttribute('onclick');
  assert.ok(onclick, '任务栏歌词开关缺少 onclick');
  assert.match(onclick, /toggleFx\('taskbarLyrics'\)/);
  assert.match(onclick, /syncTaskbarLyricSetting/);

  const state = { fx: { taskbarLyrics: false }, synced: [] };
  const sandbox = {
    toggleFx(key) { state.fx[key] = !state.fx[key]; },
    window: {},
  };
  sandbox.window.fx = state.fx;
  sandbox.window.syncTaskbarLyricSetting = function () { state.synced.push(state.fx.taskbarLyrics); };
  vm.createContext(sandbox);

  vm.runInContext(onclick, sandbox);
  assert.equal(state.fx.taskbarLyrics, true, '一次点击应开启任务栏歌词');
  assert.deepEqual(state.synced, [true], '点击后应把开关标志推给主进程');

  vm.runInContext(onclick, sandbox);
  assert.equal(state.fx.taskbarLyrics, false, '再次点击应关闭任务栏歌词');
  assert.deepEqual(state.synced, [true, false]);
});
