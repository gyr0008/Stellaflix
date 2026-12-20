'use strict';
/**
 * C4：全局播控条样式↔DOM 静态契约锁（小型版，替代随页删除的 huilian-css-contract）。
 * ----------------------------------------------------------------------------
 * 手法：用 tests/helpers/huilian-harness 真实驱动幸存的 huilian-player-bar 到
 * 「挂载控件条 / 播完面板 / 意外退出降级面板」三个视觉状态，遍历渲染树收集真实
 * class，再逐个核验 public/video/player.css 存在对应规则——非正则自证源码。
 * 运行：node --test tests/huilian-css-contract.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { loadPlayer, makeStage } = require('./helpers/huilian-harness');

const CSS_PATH = path.join(__dirname, '..', 'public', 'video', 'player.css');
// 剥离注释后再查：契约只看真实规则，允许注释中提及历史类名
const cssRules = () => fs.readFileSync(CSS_PATH, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const RECT = { x: 0, y: 0, width: 640, height: 360 };
const flush = () => new Promise((r) => setImmediate(r));

/** 遍历假 DOM 渲染树收集 class 令牌。 */
function walk(node, out) {
  const cls = node.getAttribute && node.getAttribute('class');
  if (cls) String(cls).split(/\s+/).filter(Boolean).forEach((c) => out.add(c));
  (node.children || []).forEach((k) => walk(k, out));
}

function emit(t, event, payload) {
  t.events.filter((e) => e.event === event && !e.removed)
    .forEach((e) => e.cb(payload || { event: event, id: e.playerId }));
}

/** 驱动一条全局播控条到指定终态，返回渲染树采集器与文档查询面。 */
async function drive(endEvent) {
  const t = loadPlayer({ bridge: true });
  t.sandbox.Date = { now: () => 10000 };
  const timers = [];
  t.sandbox.setInterval = (fn) => { timers.push(fn); return timers.length; };
  t.sandbox.clearInterval = () => {};
  t.stage = makeStage(t.body, RECT);
  t.bar.create({
    bridge: t.bridge,
    container: t.stage,
    file: { name: 'a.mkv', size: 1048576, stream_url: 'http://127.0.0.1:1/stream' },
    hash: 'HASH1',
    onClose: () => {},
    onError: () => {},
    isStale: () => false,
  });
  await flush();
  await flush();
  if (endEvent) emit(t, endEvent, { event: endEvent, id: 'mpv-test' });
  await flush();
  return t;
}

test('huilian 播控面真实 class 在 player.css 均有规则（stage/bar/done/degraded）', async () => {
  const classes = new Set();

  const bar = await drive(null);
  assert.ok(bar.doc.querySelector('.huilian-bar'), '前置：应挂载 .huilian-bar');
  walk(bar.body, classes);

  const done = await drive('end-file');
  assert.ok(done.doc.querySelector('.huilian-done-panel'), '前置：end-file 应出现 .huilian-done-panel');
  walk(done.body, classes);

  const degraded = await drive('shutdown');
  assert.ok(degraded.doc.querySelector('.huilian-degraded-panel'), '前置：shutdown 应出现 .huilian-degraded-panel');
  walk(degraded.body, classes);

  // 期望清单：渲染树必须真实产出，缺一即场景驱动退化
  ['huilian-stage', 'huilian-bar', 'huilian-done-panel', 'huilian-degraded-panel']
    .forEach((c) => assert.ok(classes.has(c), '渲染树未采集到 class：' + c));

  const css = cssRules();
  Array.from(classes).filter((c) => c.indexOf('huilian-') === 0).forEach((c) => {
    assert.ok(css.indexOf('.' + c) >= 0,
      'player.css 缺少 .' + c + ' 规则（渲染器会产出一个无样式的节点）');
  });
});
