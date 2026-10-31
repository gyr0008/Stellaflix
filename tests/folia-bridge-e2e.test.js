'use strict';
// 12-folia 桥接端到端（Task 4 建组，Task 5 追加命令面用例，Task 6 追加挂载/chrome 用例）。
// 工装在 tests/helpers/folia-bridge-harness.js（裁定：不得在本文件内内联，Task 5 要复用同一套）。
// 桩语义局限（真实 postMessage 的 origin 校验/结构化克隆/异步派发未复刻）见该文件头注释，
// 只有 Task 9 的真机浏览器验收能覆盖这一层。
//
// Task 4 交付态如实登记（照抄 brief 的 4 条断言，一条没改、一条没删）：本组只移植了参照库 L1-370，
// 而下面 4 条要的东西不在这段里 ——
//   · 报文监听器注册在参照库 L807（Task 6）、onMessage 闸与响应在 L751-768（Task 5）、
//     挂载 iframe 的 ensureFrame() 只由 setInterface() 的 L529 调用（Task 6）、
//     listTracks 的 case 在 L586-750（Task 5）。
//   · 控制器裁定（2026-10-26 fix1）：这 4 条的实际被测物是 Task 5 的分发器，故本轮全部改成
//     { skip: '...' } 交下去 —— 断言体、bootHost/call 用法一字不动，Task 5 只需删掉那个选项。
//     在此之前本组必须绿（4 skip），否则 npm test 在特性分支上是常红的。
// 为什么第 1 条也算 skip（而不是「已经通过」）：见该用例上方的 vacuity 说明。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const H = require('./helpers/folia-bridge-harness.js');
const { makeFrame, bootHost, call } = H;

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const SKIP_T5 = { skip: 'Task 5：onMessage/handle（参照库 L586-768）尚未落地，本任务无被测分发器'
  + '（报文监听器注册在参照库 L807 = Task 6，故 Task 5 单独落地后本条仍可能红，届时按实裁定）' };

// 现状（Task 4 交付态）：下面两条断言都拿 __messages.length === 0 当结论，而此刻一个 message 监听器都没注册
// （host.__messageListeners.length === 0），所以「什么都没发」是「没人处理」的必然结果，不是通道闸筛掉的结果 ——
// 本条因此空过（vacuous）。让它真正有鉴别力的断言属于 Task 5：onMessage 的闸（参照库 L754
// `data.channel !== CHANNEL` 提前 return）必须先注册并能收报文，才能证明旧通道是被「丢弃」而不是「无人应答」。
test('通道名与版本闸：旧通道报文一律丢弃', SKIP_T5, async () => {
  const host = makeFrame(read('public/js/modules/12-folia/00-folia-host-shims.js') + '\n' + read('public/js/modules/12-folia/01-folia-host.js'));
  host.__frameWindow = { id: 1 };
  host.__elements = { 'folia-interface': { appendChild: el => { host.__frameEl = el; }, hidden: true, setAttribute: () => {} },
    'folia-load-status': { textContent: '', classList: { toggle: () => {}, add: () => {}, remove: () => {} } },
    'desktop-window-shell': { querySelectorAll: () => [] }, 'file-input': { click: () => { host.__fileClicked = true; } } };
  host.__deliver({ channel: 'mineradio-folia', version: 1, type: 'request', id: 'x', method: 'getState', params: {} });
  assert.equal(host.__messages.length, 0, '改名后旧通道必须被丢弃');
  host.__deliver({ channel: 'stellaflix-folia', version: 2, type: 'request', id: 'y', method: 'getState', params: {} });
  assert.equal(host.__messages.length, 0, '版本不等于 1 必须被丢弃');
});

test('握手：首次合法请求把挂载点标 ready 并回 getState', SKIP_T5, async () => {
  const host = bootHost();
  await Promise.resolve();
  host.__deliver({ channel: 'stellaflix-folia', version: 1, type: 'request', id: 'r1', method: 'getState', params: {} });
  await new Promise(r => process.nextTick(r));
  const reply = host.__messages.find(m => m.id === 'r1');
  assert.ok(reply, 'getState 必须有响应');
  assert.equal(reply.channel, 'stellaflix-folia');
  assert.equal(reply.ok, true);
  assert.equal(typeof reply.result.position, 'number');
  assert.ok(!('duration' in reply.result) || typeof reply.result.duration === 'number');
  assert.equal(host.__elements['folia-interface'].hidden, false, '首次请求前 iframe 必须先挂载');
});

test('时间单位一律秒：position/duration 不得是毫秒量级', SKIP_T5, async () => {
  const host = bootHost({ audio: { currentTime: 42.5, duration: 180.25 } });
  const res = await call(host, 'getState');
  assert.ok(res.position < 1000 && res.duration < 1000, '秒口径：' + JSON.stringify([res.position, res.duration]));
});

test('listTracks 分页：limit 默认 100、钳 1-1000，返回投影而非 live 对象', SKIP_T5, async () => {
  const host = bootHost({ songs: 1500 });
  const page = await call(host, 'listTracks', {});
  assert.equal(page.items.length, 100);
  assert.equal(page.total, 1500);
  const clamped = await call(host, 'listTracks', { limit: 99999 });
  assert.equal(clamped.items.length, 1000);
  const low = await call(host, 'listTracks', { limit: 0 });
  assert.equal(low.items.length, 1);
  assert.ok(!('localFile' in page.items[0]), '投影不得外泄 live song 字段');
  assert.deepEqual(Object.keys(page.items[0]).sort(), ['album', 'artist', 'cover', 'duration', 'filePath', 'format', 'id', 'liked', 'title'].sort());
});
