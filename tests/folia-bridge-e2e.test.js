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
//
// Task 6a 交付态登记（2026-10-31 摘 skip，四条断言体逐字未动）：L371-585（setInterface/ensureFrame 调用链）
// 与 L770-881（含 StellaflixFoliaHost 冻结导出 L804-806）已全部按参照行序落地，bootHost 走产品入口
// setInterface('folia') 真挂载，用例 2-4+冒烟条 5/5 转绿（观测：无需给工装加任何播放符号桩，
// getQueue 路径未触碰 cloneSong/playQueueAt —— baseDeps 现有面已够）。
// 用例 1「弱通过」推理的实证（scratch，node -e 走同一 __deliver 口）：
//   未挂载+正确通道 → 0 响应（skip 时代它和「谁都听不见」不可区分）；
//   已挂载+正确通道 → 1 响应（正对照，现由用例 2-4 常驻持有）；
//   已挂载+旧通道/错版本 → 0 响应（通道/版本闸自此有鉴别力）。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const H = require('./helpers/folia-bridge-harness.js');
const { makeFrame, bootHost, call } = H;

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

// 挂载闸（参照 :752 → ensureFrame :317 ← setInterface :527-546）：Task 6a 已落地 L371-585（setInterface）
// 与 L804-806（StellaflixFoliaHost 冻结导出），工装 bootHost 走产品入口 setInterface('folia') 真挂载。
// 原 SKIP_T6_MOUNT（Task 5c 交付态的诚实 skip 登记）已随闸通摘除；四条用例的断言体一字未改。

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

test('握手：首次合法请求把挂载点标 ready 并回 getState', async () => {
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

test('时间单位一律秒：position/duration 不得是毫秒量级', async () => {
  const host = bootHost({ audio: { currentTime: 42.5, duration: 180.25 } });
  const res = await call(host, 'getState');
  assert.ok(res.position < 1000 && res.duration < 1000, '秒口径：' + JSON.stringify([res.position, res.duration]));
});

test('listTracks 分页：limit 默认 100、钳 1-1000，返回投影而非 live 对象', async () => {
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
test('冒烟：getQueue 投影键集与 listTracks 一致', async () => {
  const host = bootHost({ songs: 5 });
  const queue = await call(host, 'getQueue', {});
  const tracks = await call(host, 'listTracks', {});
  assert.ok(queue.items.length > 0 && tracks.items.length > 0, '前置：两侧都得有投影项');
  assert.deepEqual(Object.keys(queue.items[0]).sort(), Object.keys(tracks.items[0]).sort(),
    'getQueue 与 listTracks 的投影键集必须一致（同一 pageTracks/projectTrack）');
});

// D4（Task 5c 移交，参照库 L745-747 + setInterface L527-546）：switchInterface 的两态契约。
// 改名后只有 'folia'/'stellaflix' 两个合法值（参照原形 'mineradio' 必须被拒），
// 且切到 'folia' 必须走真挂载：document.body 挂上 folia-interface-active、挂载点摘掉 hidden。
test('switchInterface 契约：只认 folia/stellaflix，其余一律 INVALID_INTERFACE，切 folia 必须真挂载', async () => {
  const host = bootHost();
  await Promise.resolve();
  assert.ok(!host.__mountError, '前置：bootHost 挂载不得报错：' + (host.__mountError && host.__mountError.message));
  const off = await call(host, 'switchInterface', { mode: 'stellaflix' });
  assert.equal(off.interface, 'stellaflix', 'getState.interface 必须跟随切换（参照 :145 三目）');
  assert.equal(host.__elements['folia-interface'].hidden, true, '切走必须把挂载点藏回');
  const on = await call(host, 'switchInterface', { mode: 'folia' });
  assert.equal(on.interface, 'folia');
  assert.equal(host.__elements['folia-interface'].hidden, false, '挂载点必须停止 hidden（参照 :535 mount.hidden=!active）');
  assert.ok(host.document.body.classList.contains('folia-interface-active'),
    'document.body 必须挂上 folia-interface-active（参照 :532 classList.toggle）');
  for (const bad of ['mineradio', 'Folia', '', 'folia ', 'stellaflix ', null, undefined, 1]) {
    const err = await call(host, 'switchInterface', { mode: bad }).then(() => null, (e) => e);
    assert.ok(err, '非法 mode ' + JSON.stringify(bad) + ' 必须被拒');
    assert.equal(err.code, 'INVALID_INTERFACE', '非法 mode ' + JSON.stringify(bad) + ' 的错码必须是 INVALID_INTERFACE（参照 :746）');
  }
});
