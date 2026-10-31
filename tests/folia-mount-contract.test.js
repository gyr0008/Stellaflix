'use strict';
// Task 6b 挂载层契约（SPEC §4.3 / brief Step 1）。
// 纯静态断言：index.html 四要素、folia-host.css 前置条件、02-folia-space-glue.js 联动接线，
// 以及 01-folia-host.js（1:1 移植件）里被挂载层依赖的真实符号。不执行 DOM。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('index.html 挂载契约四要素齐备', () => {
  const html = read('public/index.html');
  assert.match(html, /<div id="folia-titlebar-controls"><\/div>\s*<\/div>\s*<div class="desktop-window-controls">/,
    'portal 容器必须紧跟 .desktop-app-title 且在 .desktop-window-controls 之前（产物 Ex() 靠 body.desktop-shell + 拖拽区定位）');
  assert.match(html, /id="folia-switch-btn"[^>]*data-folia-switch/, '缺标题栏 Folia 入口钮');
  assert.match(html, /id="folia-import-files"[^>]*data-folia-import/, '缺标题栏导入钮');
  assert.match(html, /<div id="folia-interface" hidden aria-hidden="true"><div id="folia-load-status" role="status">正在加载 Folia…<\/div><\/div>/,
    '挂载点必须初始 hidden 且内含 load-status');
  assert.match(html, /<link rel="stylesheet" href="css\/folia-host\.css">/, '未引入挂载层样式');
  assert.match(html, /<input type="file" id="file-input"/, 'importFiles 依赖 #file-input');
});

test('portal 容器只在桌面壳且非全屏时可用（产物前置条件不写死）', () => {
  const css = read('public/css/folia-host.css');
  assert.match(css, /body\.desktop-shell #folia-interface\{top:44px\}/, '桌面壳要让位 44px 标题栏');
  assert.match(css, /body\.desktop-shell\.folia-interface-active #folia-interface\{top:0\}/, 'Folia 态标题栏转透明，挂载区收回 0');
  assert.match(css, /body\.desktop-shell\.folia-interface-active #folia-titlebar-controls\{display:flex\}/);
  assert.match(css, /#folia-titlebar-controls\{[^}]*left:50%[^}]*translateX\(-50%\)/, '导航必须相对整窗居中');
});

test('空间联动：进影视空间必先收起 Folia（iframe 常驻不卸载）', () => {
  const glue = read('public/js/modules/12-folia/02-folia-space-glue.js');
  assert.match(glue, /spacechange/, '必须监听双态事件');
  assert.match(glue, /setInterface\(['"]stellaflix['"]\)/, '进影视空间要收界面');
  assert.doesNotMatch(glue, /remove\(\)|parentNode\.removeChild/, '禁止卸载 iframe（裁定②：常驻保留偏好与导航）');
  const host = read('public/js/modules/12-folia/01-folia-host.js');
  assert.match(host, /body\.classList\.toggle\('folia-interface-active', active\)/);
  // 真实 getter 覆盖 shims 的 false 桩：1:1 移植件把 getter 挂在 window 上
  // （`window.isFoliaInterfaceActive = function () { return active; }`），命名函数版 false 桩在 00-folia-host-shims.js。
  // brief 模板写的 /function isFoliaInterfaceActive\(\)/ 落在 shims 侧而非移植件；此处按移植件真实形态断言覆盖关系。
  assert.match(host, /window\.isFoliaInterfaceActive\s*=\s*function/, '移植件必须以真实 getter 覆盖 shims 的 false 桩');
  const shims = read('public/js/modules/12-folia/00-folia-host-shims.js');
  assert.match(shims, /function isFoliaInterfaceActive\(\)/, 'shims 兜底 false 桩必须存在（供移植件覆盖）');
  assert.match(host, /class=['"]?stellaflix-bar-hidden|classList\.toggle\('stellaflix-bar-hidden'/, '注入样式类必须随品牌改名两侧一致');
});

test('壁纸桌面层与 Folia 界面态互斥（本仓真开关 fx.wallpaperMode / fx.coverWallpaper）', () => {
  const glue = read('public/js/modules/12-folia/02-folia-space-glue.js');
  assert.match(glue, /wallpaperMode/, '必须感知完整桌面模式开关');
  assert.match(glue, /coverWallpaper/, '必须感知封面壁纸层开关');
  assert.match(glue, /folia-interface-active/, '必须观察 Folia 界面态（body class）');
  assert.match(glue, /MutationObserver/, '必须用观察者桥接 Folia 态与壁纸态（不改 1:1 移植件）');
});

test('启动持久化：glue 经 window.StellaflixFoliaHost 恢复界面态', () => {
  const glue = read('public/js/modules/12-folia/02-folia-space-glue.js');
  assert.match(glue, /window\.StellaflixFoliaHost/, '启动恢复经移植件导出面，不自造 setInterface');
});

test('桥接代码不残留旧通道/旧模式值', () => {
  for (const f of ['00-folia-host-shims.js', '01-folia-host.js', '02-folia-space-glue.js']) {
    const src = read('public/js/modules/12-folia/' + f);
    assert.ok(!/mineradio/i.test(src), f + ' 残留 mineradio');
  }
  const host = read('public/js/modules/12-folia/01-folia-host.js');
  assert.match(host, /params\.mode !== 'folia' && params\.mode !== 'stellaflix'/, 'switchInterface 合法值必须同步改名');
});

test('modulePaths：12-folia 三段齐且在 main-loop 之后、expose-globals 之前', () => {
  const loader = read('public/js/index-loader.js');
  const arr = loader.match(/const modulePaths = \[([\s\S]*?)\];/)[1];
  const paths = [...arr.matchAll(/'([^']+\.js)'/g)].map((m) => m[1]);
  const i = paths.indexOf('js/modules/12-folia/00-folia-host-shims.js');
  assert.ok(i > 0, 'shims 未入列');
  assert.equal(paths[i - 1], 'js/modules/11-main-loop.js');
  assert.deepEqual(paths.slice(i, i + 3), [
    'js/modules/12-folia/00-folia-host-shims.js',
    'js/modules/12-folia/01-folia-host.js',
    'js/modules/12-folia/02-folia-space-glue.js',
  ], '三段顺序即执行顺序：适配层 → 桥接核心 → 空间联动');
  assert.equal(paths[paths.length - 1], 'js/modules/12-expose-inline-globals.js', 'expose 必须仍在最后');
});
