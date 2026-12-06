'use strict';

/**
 * 回归：Folia 顶部导航的「沉浸播放」(⤢) 按钮必须在中英文界面都可见。
 *
 * 缺陷（2026-11-14 真机截图）：宿主用 `button[aria-label="沉浸播放"]{display:none}`
 * 隐藏按钮，但产物的 aria-label 走 i18n——zh-CN 是「沉浸播放」、en 是 `Immersive player`，
 * 于是中文藏掉、英文漏出，两种语言的顶部导航不一致。
 * 主人裁定：恢复按钮（两边都显示），宿主 chrome 自动隐藏先并存、真机验证。
 *
 * 证伪：把任意一条抑制规则加回以下任一文件，对应用例必须变红。
 * 运行：node --test tests/folia-immersive-button-visible.test.js
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const CSS = read('public/css/folia-host.css');
const HOST = read('public/js/modules/12-folia/01-folia-host.js');
const BUNDLE = read('public/js/bundles/12-folia.bundle.js');
// 入口块名带构建哈希，升级重构建后必变；0.8.2 起入口块是 assets/stellaflix-*.js（旧 0.7.28 是 main-*.js）。
// 从 index.html 反查任意 <name>-<hash>.js，避免守卫跟着入口改名漂移。
const VENDORED = (() => {
  const src = read('public/vendor/folia/index.html')
    .match(/<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["']\.\/(assets\/[A-Za-z0-9_-]+-[A-Za-z0-9_-]{8}\.js)["']/i);
  assert.ok(src, 'index.html 缺 module 入口脚本（assets/<name>-<hash>.js）');
  return read('public/vendor/folia/' + src[1]);
})();

// 隐藏规则的已知形态：按 aria-label 匹配（容忍属性值/花括号内空白），中英文案都要覆盖。
// 注：只覆盖目前见过的这一种写法，不等于穷举所有可能的隐藏手段。
const hideRulePattern = (label) => new RegExp(
  `button\\[aria-label=["']\\s*${label}\\s*["']\\]\\s*\\{\\s*display\\s*:\\s*none`,
  'i',
);
const HIDING_LABELS = ['沉浸播放', 'Immersive player'];
const HIDE_RULES = HIDING_LABELS.map(hideRulePattern);
const hidingMatches = (text) => HIDE_RULES
  .map((rule, index) => (rule.test(text) ? HIDING_LABELS[index] : null))
  .filter(Boolean);

test('宿主 CSS：不得按任意一种语言的 aria-label 隐藏沉浸按钮', () => {
  const hit = hidingMatches(CSS);
  assert.deepEqual(hit, [], `宿主 CSS 里不应再存在按 aria-label 匹配的隐藏规则（命中：${hit.join(' / ') || '无'}）`);
});

test('桥接层注入样式：不得把隐藏规则注入 iframe 文档', () => {
  const hit = hidingMatches(HOST);
  assert.deepEqual(hit, [], `01-folia-host.js 的 injectBarStyle 不应再注入该规则（命中：${hit.join(' / ') || '无'}）`);
});

test('真机 bundle：源码与打包产物一致，均无隐藏规则', () => {
  const hit = hidingMatches(BUNDLE);
  assert.deepEqual(hit, [], `12-folia.bundle.js 里不应残留隐藏规则（改源码必须重打 bundle；命中：${hit.join(' / ') || '无'}）`);
});

test('产物契约：i18n 双语 focus 文案仍在字典里（0.8.2 表面暂无沉浸按钮，隐藏规则不得回潮）', () => {
  assert.ok(VENDORED.includes('focus:`沉浸播放`'), '中文 i18n 应含 focus=沉浸播放');
  assert.ok(VENDORED.includes('focus:`Immersive player`'), '英文 i18n 应含 focus=Immersive player');
  // 0.8.2 嵌入面重建后没有 focus 模式/「沉浸播放」按钮（属后续批次评估），旧产物里
  // `"aria-label":s(\`focus\`)` 的按钮已不存在。这条守卫转为钉住两件事：双语文案留在字典里
  // （表面补回按钮时可直接取用），以及隐藏规则不得回潮（见上面三条宿主侧断言）。
});
