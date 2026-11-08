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

test('壁纸联动：只收显示权、不改用户偏好；背景板走移植件的可逆暂停通道（评审 MA-2）', () => {
  const glue = read('public/js/modules/12-folia/02-folia-space-glue.js');
  // 负向断言必须落在「去注释后的代码」上：头注释里为解释裁定而提到 toggleFx，不能算调用。
  const code = glue.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  assert.match(code, /wallpaperMode/, '必须感知完整桌面模式开关');
  assert.match(code, /coverWallpaper/, '必须感知封面壁纸层开关');
  assert.match(code, /folia-interface-active/, '必须观察 Folia 界面态（body class）');
  assert.match(code, /MutationObserver/, '必须用观察者桥接 Folia 态与壁纸态（不改 1:1 移植件）');
  assert.match(code, /nowWallpaper && !prevWallpaper/, '保留「壁纸刚开启 → 收 Folia」这条显示权规则');
  assert.doesNotMatch(code, /toggleFx\s*\(/,
    '禁止经 toggleFx 关壁纸开关：该路径含 saveLyricLayout 落盘，关掉就跨重启不回（MA-2）');
  assert.doesNotMatch(code, /suppressWallpaper/, '压制函数必须整条删除，不许留死码');

  // 跨文件名字契约：shims 用 `typeof setCoverWallpaperBoardPaused === 'function'` 兜底，
  // 名字写错就是静默 no-op（暂停/恢复两向全落空且测试不报），所以必须在此对齐真实声明处。
  const shims = read('public/js/modules/12-folia/00-folia-host-shims.js');
  assert.match(shims, /window\.wallpaperBoardEffect\s*=\s*\{/, 'wallpaperBoardEffect 必须是真适配器，不再是 null');
  assert.match(shims, /setPaused:\s*function/, '01-folia-host.js:363/:577 消费的是 .setPaused(bool)');
  assert.match(shims, /setCoverWallpaperBoardPaused\(/, '适配器必须委派到背景板暂停通道');
  const board = read('public/js/modules/02-visual/18-cover-wallpaper.js');
  assert.match(board, /function setCoverWallpaperBoardPaused\(/, '暂停通道的唯一声明处必须与适配器里的名字逐字一致');
  const host = read('public/js/modules/12-folia/01-folia-host.js');
  assert.match(host, /wallpaperBoardEffect\.setPaused\(!visible\)/, '1:1 移植件的暂停调用点不得改动');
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
