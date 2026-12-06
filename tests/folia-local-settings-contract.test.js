'use strict';
/*
 * tests/folia-local-settings-contract.test.js — 本地播放器「效果参数」面板契约守卫。
 *
 * 存在理由：0.7.16 → 0.7.28 把 VisualizerSettingsPanelProps 从「扁平的 ${mode}Tuning / on${mode}TuningChange
 *   + 扁平资产 prop」改成了「tuning + onTuningChange + settings」（settings 是 VisualizerTuningSettings：
 *   当前样式的 tuning/setter/resetter，加上 Monet 肖像与 Cappella 表情包/头像的上传清除动作）。
 *   适配层 VisualSettings.tsx 漏改的那一半（只给了 tuning/onTuningChange，没给 settings）在运行期才炸：
 *   MonetSettingsPanel 读 settings.handleUploadMonetPortraitImage 抛
 *   「Cannot read properties of undefined」，打开设置面板即白屏。
 *
 * 这条守卫钉的是**适配层必须交齐的契约面**，不是某个行号：
 *   ① 源码侧：panelProps 三件（tuning/onTuningChange/settings）齐；tuningSettings 里 6 个动作键齐；
 *      且不得再出现 0.7.28 已删除的扁平 prop（出现了就是旧契约回填，面板会读到 undefined）。
 *   ② 源码侧：tuningSettings 里 6 个动作键齐，且 handleSet/Reset*Tuning 指向 useTuningDrafts 的
 *      draft.change/draft.reset——少一个都是把 undefined 当函数传下去。
 *   ③ 产物侧：6 个动作键的字符串字面量必须出现在 public/vendor/folia 里——重建后若适配层回退，
 *      守卫在这里红，而不是等用户点开面板才白屏。
 *
 * 参照源码路径：环境变量 FOLIA_VENDOR_SRC 优先，缺省
 *   <repo>/vendor-src/stellaflix-folia（0.8.2 批次的适配层对应源码，随仓分发）。
 * 该目录缺失时，源码侧用例 t.skip() 并打印原因；
 * 产物侧用例只读本仓 public/vendor/folia，始终真跑。
 *
 * 0.8.2 契约变化：面板不再有扁平 `${mode}Tuning/on${mode}TuningChange` prop，
 * renderSettingsPanel 只收 { t, isDaylight, theme, controlCardBg, rangeInputClass,
 * tuning, onTuningChange, settings }；settings 是 settings store 的 VisualizerTuningSettings
 * 快照（tuning/setter/resetter 由 tuningFields 自动装配 + 6 个资产动作键），滑杆草稿走上游
 * useTuningDrafts（按住只显示、松手落盘），因此 handleSet/Reset*Tuning 指向 draft.change/draft.reset。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const VENDOR = path.join(ROOT, 'public', 'vendor', 'folia');
const SRC_ENV_VAR = 'FOLIA_VENDOR_SRC';
// 0.8.2 批次：适配层对应源码已随仓落在 vendor-src/stellaflix-folia（相对仓库根，不依赖本机绝对路径）。
const SRC_DEFAULT = path.join(ROOT, 'vendor-src', 'stellaflix-folia');
const VENDOR_SRC = process.env[SRC_ENV_VAR] || SRC_DEFAULT;

/** 0.7.28 面板从 settings 里读的 6 个动作键（Monet 肖像 2 个 + Cappella 表情包/头像 4 个）。 */
const SETTINGS_ACTION_KEYS = [
  'handleUploadMonetPortraitImage',
  'handleClearMonetPortraitImage',
  'handleImportCustomCappellaEmojiPack',
  'handleClearCustomCappellaEmojiPack',
  'handleImportCustomCappellaAvatar',
  'handleClearCustomCappellaAvatar',
];

/** 0.7.28 已从 VisualizerSettingsPanelProps 删走的扁平资产 prop；适配层再传就是旧契约回填。 */
const REMOVED_FLAT_PROPS = [
  'monetPortraitImage',
  'onUploadMonetPortraitImage',
  'cappellaCustomEmojiImages',
  'onImportCappellaCustomEmojiPack',
];

/** 截出 `const <name> = {` 起、到该对象字面量收尾的整段文本（按大括号配平，不靠行号）。 */
function readObjectLiteral(source, declaration) {
  const start = source.indexOf(declaration);
  assert.notEqual(start, -1, `源码里找不到 ${declaration} —— 声明改名了，本守卫需同批更新`);
  const open = source.indexOf('{', start);
  assert.notEqual(open, -1, `${declaration} 之后没有对象字面量`);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  assert.fail(`${declaration} 的对象字面量没有配平`);
}

/* ------------------------------------------------------------------ 源码侧 */

test('适配层 panelProps 交齐 0.8.2 三件（tuning / onTuningChange / settings）', (t) => {
  const file = path.join(VENDOR_SRC, 'src/stellaflix/local/LocalVisualSettings.tsx');
  if (!fs.existsSync(file)) {
    t.skip(`vendor-src 源码树不在本机（试过 ${file}）。产物侧用例仍真跑；`
      + `要跑源码侧请设 ${SRC_ENV_VAR}=<repo>/vendor-src/stellaflix-folia。`);
    return;
  }
  const source = fs.readFileSync(file, 'utf8');
  const panelProps = readObjectLiteral(source, 'const panelProps = {');
  for (const key of ['tuning', 'onTuningChange', 'settings']) {
    // 两种写法都算交齐：`tuning,` 简写 与 `tuning: …` 全名。
    assert.match(panelProps, new RegExp(`(^|[{,\\s])${key}(\\s*:|,|\\s*})`),
      `panelProps 缺 ${key}：0.8.2 的面板读它会拿到 undefined（设置面板打开即崩）`);
  }
  // settings 必须真的指向那个装配对象，而不是同名局部量。
  assert.match(panelProps, /settings\s*:\s*tuningSettings/, 'panelProps.settings 必须来自 tuningSettings');
  // 旧契约回填：这些 prop 已不存在，传下去等于给面板送 undefined。
  for (const key of REMOVED_FLAT_PROPS) {
    assert.ok(!new RegExp(`\\b${key}\\b`).test(panelProps),
      `panelProps 仍在传已删除的扁平 prop ${key}`);
  }
  assert.match(source, /VisualizerTuningSettings/,
    'LocalVisualSettings.tsx 必须引入 VisualizerTuningSettings（settings 的类型来源）');
});

test('tuningSettings 装齐 6 个动作键，且 handleSet/handleReset 指向草稿 change/reset', (t) => {
  const file = path.join(VENDOR_SRC, 'src/stellaflix/local/LocalVisualSettings.tsx');
  if (!fs.existsSync(file)) {
    t.skip(`vendor-src 源码树不在本机（试过 ${file}）。`);
    return;
  }
  const source = fs.readFileSync(file, 'utf8');
  const tuningSettings = readObjectLiteral(source, 'const tuningSettings = {');
  for (const key of SETTINGS_ACTION_KEYS) {
    assert.ok(tuningSettings.includes(key), `tuningSettings 缺动作键 ${key}`);
  }
  assert.match(tuningSettings, /handleSet\$\{modeTitle\}Tuning[^}]*draft\.change\(/,
    'handleSet*Tuning 必须落到 useTuningDrafts 的 draft.change（滑杆写回 store 的唯一通路）');
  assert.match(tuningSettings, /handleReset\$\{modeTitle\}Tuning[^}]*draft\.reset\?\.\(/,
    'handleReset*Tuning 必须落到 draft.reset');
});

test('0.8.2 取值来自 settings store 快照 + 上游 useTuningDrafts（不再自持平行状态）', (t) => {
  const file = path.join(VENDOR_SRC, 'src/stellaflix/local/LocalVisualSettings.tsx');
  if (!fs.existsSync(file)) {
    t.skip(`vendor-src 源码树不在本机（试过 ${file}）。`);
    return;
  }
  const source = fs.readFileSync(file, 'utf8');
  // 0.8.2 不再有自持的 useVisualSettings：tuning/setter 由 settings store 按 tuningFields 装配，
  // 滑杆草稿走上游 useTuningDrafts（按住只显示、松手落盘）。自持一份会与面板读到的是两份真源。
  assert.match(source, /selectVisualizerSettingsSnapshot/,
    '必须从 settings store 取快照，而不是自持平行状态');
  assert.match(source, /useTuningDrafts/,
    '滑杆草稿必须走上游 useTuningDrafts（按住只显示、松手落盘）');
  assert.match(source, /useVisualizerSettingsStore/,
    '当前样式/模式必须来自 settings store');
});

/* ------------------------------------------------------------------ 产物侧 */

test('产物带着 6 个动作键：重建后适配层回退会在这里红，而不是等用户点开面板白屏', () => {
  assert.ok(fs.existsSync(VENDOR), 'public/vendor/folia 尚未复制');
  const files = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      if (fs.statSync(full).isDirectory()) walk(full);
      else files.push(full);
    }
  };
  walk(VENDOR);
  const all = files.map(file => fs.readFileSync(file).toString('latin1')).join('\n');
  for (const key of SETTINGS_ACTION_KEYS) {
    assert.ok(all.includes(key), `产物里找不到 ${key}：适配层的 settings 装配没进包`);
  }
});
