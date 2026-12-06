'use strict';

/**
 * 回归：产物「沉浸播放」(focus) 期间，宿主右上角 6 个窗口按钮必须隐藏；退出 focus 立刻恢复。
 *
 * 主人 2026-11-14 裁定（A 触发 + 退出即恢复）：
 *   - 触发＝点顶部中间胶囊 ⤢（产物 focus），不是主界面「全沉浸式」、也不是 idle 自动隐藏。
 *   - 恢复＝退出 focus 时移除 body class，不依赖鼠标唤醒（避免 iframe 事件宿主收不到的老死锁）。
 *
 * 实现要点（证伪点）：
 *   1) CSS 用 display:none!important 而不是 opacity —— :29/:31 的 idle 常驻保护带
 *      !important 且特异性更高，但只声明 opacity/pointer-events，与 display 不冲突。
 *   2) 产物不发 RPC，focus 状态靠 iframe 内 .local-exit-focus 元素镜像；产物改类名需同步改观察器。
 *      （0.8.2 嵌入面重建后未实现 focus 模式，产物暂无该元素，联动保持 inert——见 ③。）
 *   3) 新文件必须登记 index-loader.js 的 modulePaths，否则 bundler 不打包、真机不加载。
 *
 * 全部加载真实生产源码；运行：node --test tests/folia-focus-chrome.test.js
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const CSS = read('public/css/folia-host.css');
const GLUE = read('public/js/modules/12-folia/03-folia-focus-chrome.js');
const LOADER = read('public/js/index-loader.js');
// 入口块名带构建哈希，升级重构建后必变；0.8.2 起入口块是 assets/stellaflix-*.js（旧 0.7.28 是 main-*.js）。
// 从 index.html 反查任意 <name>-<hash>.js，避免守卫跟着入口改名漂移。
const VENDORED = (() => {
  const src = read('public/vendor/folia/index.html')
    .match(/<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["']\.\/(assets\/[A-Za-z0-9_-]+-[A-Za-z0-9_-]{8}\.js)["']/i);
  assert.ok(src, 'index.html 缺 module 入口脚本（assets/<name>-<hash>.js）');
  return read('public/vendor/folia/' + src[1]);
})();

const HIDE_RULE = 'body.folia-interface-active.folia-focus-active #desktop-titlebar .desktop-window-controls{display:none!important}';

test('① CSS：focus 态整组隐藏右上角窗口按钮（display 绕开 idle 常驻保护）', () => {
  assert.ok(CSS.includes(HIDE_RULE), '必须存在带 folia-focus-active 作用域的 display:none 规则');
  assert.ok(!CSS.includes('body.folia-interface-active.folia-focus-active #desktop-titlebar .desktop-window-controls{opacity:0'),
    '不得退回 opacity 方案（会被 :29 的 opacity:1!important + 更高特异性压过）');
});

test('② 方向 B 不回归：idle 自动隐藏时窗口按钮仍常驻', () => {
  assert.ok(CSS.includes('.desktop-window-controls{opacity:1!important;pointer-events:auto!important}'),
    ':29 的窗口态常驻保护必须原样保留');
  assert.ok(CSS.includes(':not(.desktop-fullscreen):not(.desktop-wallpaper-mode)'),
    '常驻保护的作用域锁（排除全屏/壁纸态）不得丢失');
});

test('③ 联动模块已登记 loader；0.8.2 表面无 focus 退出钮，联动保持 inert', () => {
  assert.ok(LOADER.includes('js/modules/12-folia/03-folia-focus-chrome.js'), '新模块必须登记 modulePaths');
  assert.ok(GLUE.includes("'.local-exit-focus'"), '观察器必须按该类名检测 focus 状态');
  // 0.8.2 嵌入面重建后不再实现 focus 模式，产物里没有 .local-exit-focus 退出钮，
  // 宿主联动因此保持 inert（不加 folia-focus-active）。若后续表面补回该钮，观察器可直接生效。
  assert.ok(VENDORED.includes('local-poster-wall'), '产物应含 0.8.2 本地海报墙表面');
  assert.equal(VENDORED.includes('local-exit-focus'), false, '0.8.2 表面不应出现旧 focus 退出钮类名');
});

test('④ 进入/退出 focus：body.folia-focus-active 加减，退出立即恢复', () => {
  const classes = new Set();
  const body = {
    classList: {
      contains: (c) => classes.has(c),
      toggle: (c, on) => { if (on) classes.add(c); else classes.delete(c); },
    },
  };
  const documentMock = {
    readyState: 'complete',
    body,
    getElementById: (id) => (id === 'folia-interface' ? {} : null),
    addEventListener: () => {},
  };
  class MutationObserverMock { observe() {} disconnect() {} }
  const ctx = { window: {}, document: documentMock, MutationObserver: MutationObserverMock };
  vm.runInNewContext(GLUE, ctx);
  const api = ctx.window.stellaFoliaFocusChrome;
  assert.ok(api && typeof api.sync === 'function', '模块应导出可直调的 sync 供验证');
  assert.equal(api.focusClass, 'folia-focus-active');

  // 进入 focus：iframe 文档出现「显示控制栏」退出钮
  api.sync({ querySelector: (sel) => (sel === '.local-exit-focus' ? {} : null) });
  assert.ok(classes.has('folia-focus-active'), '进入 focus 应加上隐藏 class');

  // 退出 focus：退出钮消失 → 立即移除 class（不依赖鼠标唤醒）
  api.sync({ querySelector: () => null });
  assert.ok(!classes.has('folia-focus-active'), '退出 focus 应立即恢复窗口按钮');
});
