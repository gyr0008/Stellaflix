'use strict';
// 12-folia 桥接端到端（Task 4 建组，Task 5 追加命令面用例，Task 6 追加挂载/chrome 用例）。
// 工装在 tests/helpers/folia-bridge-harness.js（裁定：不得在本文件内内联，Task 5 要复用同一套）。
// 桩语义局限（真实 postMessage 的 origin 校验/结构化克隆/异步派发未复刻）见该文件头注释，
// 只有 Task 9 的真机浏览器验收能覆盖这一层。
//
// Task 5c 交付态登记（计划缺陷取证，断言体一字未动）：L586-769 分发器与 L807 监听器已落地，
// 用例 1 已摘 skip 并通过（观测：监听器 1 个，报文到达 onMessage 后被丢弃）。
// 但用例 2-4 与冒烟条在本交付态**不可能**跑绿 —— 参照库的通道回合被一道挂载闸挡死：
//   · 参照 public/folia-host.js:752 —— onMessage 第一道闸 `if (!frame || …) return;` 要求 iframe 已挂载；
//   · 闭包变量 frame 全文唯一写入点是参照 :317（ensureFrame 内 `frame = document.createElement('iframe')`）；
//   · ensureFrame（参照 :309 定义）唯一调用点是参照 :529 `if (next) ensureFrame();` —— 在 setInterface
//     （参照 :527-546，属 Task 6 区间 L371-585）之内；用例 2 的 `hidden === false` 唯一写入点同样是
//     setInterface 的参照 :535 `mount.hidden = !active`；
//   · 回包出口 post()（参照 :299-300）同样要求 frame 非空。
// 控制器裁定（2026-10-26 fix1「Task 5 只需删掉那个选项」）在此处失效：不伪造挂载就没有任何回合，
// 工装「偷偷代劳」是 Task 4 已裁掉的路线（见 harness bootHost 注释「让『闸还没移植』如实表现为『无响应』」）。
// 摘除 SKIP_T6_MOUNT 归 Task 6（setInterface 落地即通）；工装侧钩子已备好（bootHost 现走
// setInterface('folia') —— 原 'stellaflix' 实参按参照 :528-529 永不挂载，是工装自身的缺陷，已修）。
// 另：Task 5d 全部 call() 驱动的不变量用例同样受这道闸约束，派发时须带上本段取证。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const H = require('./helpers/folia-bridge-harness.js');
const { makeFrame, bootHost, call } = H;

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

// 挂载闸（参照 :752 → :317 → 唯一调用点 :529 setInterface ∈ Task 6）：Task 5c 交付态开不了任何通道回合。
// 详见文件头「计划缺陷取证」段。断言体与 skip 前逐字一致，未做任何弱化。
const SKIP_T6_MOUNT = { skip: 'Task 6 交接：onMessage 的挂载闸（参照库 :752）要求 setInterface（参照 :527-546，'
  + 'Task 6 区间）先落地；Task 5c 只带来 L586-769+L803+L807，通道回合在 frame 未挂载时必为无响应（已观测）。' };

// Task 5c 摘 skip 后本条通过（已观测），但如实登记：监听器注册（参照 :807）落地后报文确实进入 onMessage，
// 却在第一道挂载闸（参照 :752 `!frame`）就 return —— 通道/版本三元闸（参照 :754）尚未被「筛掉而非无人应答」
// 地覆盖，本条的完全鉴别力仍要等 Task 6 挂载。断言体逐字未动；Task 6 后无需再改本条。
test('通道名与版本闸：旧通道报文一律丢弃', async () => {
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

test('握手：首次合法请求把挂载点标 ready 并回 getState', SKIP_T6_MOUNT, async () => {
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

test('时间单位一律秒：position/duration 不得是毫秒量级', SKIP_T6_MOUNT, async () => {
  const host = bootHost({ audio: { currentTime: 42.5, duration: 180.25 } });
  const res = await call(host, 'getState');
  assert.ok(res.position < 1000 && res.duration < 1000, '秒口径：' + JSON.stringify([res.position, res.duration]));
});

test('listTracks 分页：limit 默认 100、钳 1-1000，返回投影而非 live 对象', SKIP_T6_MOUNT, async () => {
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

// D4 冒烟（Task 5c 只加这一条，真不变量套件归 Task 5d）：getQueue 与 listTracks 两条 case（参照 :622 / :605）
// 共用 pageTracks（参照 :202）投影，投影键集必须逐一致。与用例 2-4 同一道挂载闸，先 skip。
test('冒烟：getQueue 投影键集与 listTracks 一致', SKIP_T6_MOUNT, async () => {
  const host = bootHost({ songs: 5 });
  const queue = await call(host, 'getQueue', {});
  const tracks = await call(host, 'listTracks', {});
  assert.ok(queue.items.length > 0 && tracks.items.length > 0, '前置：两侧都得有投影项');
  assert.deepEqual(Object.keys(queue.items[0]).sort(), Object.keys(tracks.items[0]).sort(),
    'getQueue 与 listTracks 的投影键集必须一致（同一 pageTracks/projectTrack）');
});
