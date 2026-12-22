'use strict';

/**
 * 六期 B5：BT 候选「入队 → 起播」闭环控制器契约（public/video/torrent-playback.js）。
 * ----------------------------------------------------------------------------
 * 覆盖（计划 Batch B5 完成标准）：
 *   A. 候选 → route(kernel) → addMagnet → getUrl → 复用 huilian-player-bar 起播；
 *   B. 非回落类入队失败 → 面板「换源重试」自动取本轮下一条候选重新入队；
 *   C. 续播口径：命中既有任务（cached）时 getUrl 带 fromlast=true，否则 false；
 *   D. C5.5 自动转 qBt：route reason 四值 / addMagnet·getUrl 命中 FALLBACK_ERRORS
 *      → 自动 download.addTorrent({url:magnet}) + toast，不弹手动面板；
 *   D2. C5.5 未命中清单（非回落错误码 / 未知 reason）→ 仍走原手动失败面板；
 *   D3. C5.5 自动转失败（桥不可用）→ 回落手动面板；同候选不重复自动转；
 *   D5. C5.5 错误文案归一：带 IP/端口/res.body 的原文不得泄漏进 toast/面板；
 *   D6. C5.5 bar 停滞钮自动失败后清去重标记，同轮再次点击可重试；
 *   D4. C5.5 三处回落清单（本文件 / route.js / player-bar）逐项相等；
 *   E. 代次守卫：旧候选迟到回调不得顶掉新起播（起播序号令牌）；
 *   F. C3 边看边删：用户关闭 → 对本轮 btih remove(deleteFiles=true)；
 *   F2. C3 换源：start() 记录上一 btih，起新代次前 remove(old,true)；
 *   F3. C3 播毕：eof 事件 → remove(btih,true) 且不弹「已播完」两钮面板；
 *   G. 纯函数：候选键/状态文案/错误码中文化/下一条选取。
 *
 * 运行：node --test tests/b5-torrent-playback.test.js
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, 'public', 'video', p), 'utf8');
const { makeEl, fire } = require('./helpers/huilian-harness');

const HASH_A = 'a'.repeat(40);
const HASH_B = 'b'.repeat(40);
const MAG_A = 'magnet:?xt=urn:btih:' + HASH_A;
const MAG_B = 'magnet:?xt=urn:btih:' + HASH_B;

function deferred() {
  let res;
  const p = new Promise((r) => { res = r; });
  return { p, res };
}
const flush = async (n) => { for (let i = 0; i < (n || 40); i++) await Promise.resolve(); };
// vm 跨 realm：深比较前归一原型（与仓库既有 vm 测试同口径）
const norm = (v) => JSON.parse(JSON.stringify(v));

/** 装 huilian-player-bar + torrent-playback（真实接线，非 mock）。 */
function load(opts) {
  opts = opts || {};
  const body = makeEl('body');
  const doc = {
    createElement: (tag) => makeEl(tag),
    body,
    documentElement: body,
    addEventListener: () => {},
    removeEventListener: () => {},
    hidden: false,
  };
  const timers = [];
  const sandbox = {
    console, Promise, Date, Math, JSON, RegExp, String, Number, Object, Array, Error,
    Set, Map, isFinite, document: doc,
    setTimeout: (fn) => { try { fn(); } catch (e) {} return 0; },
    clearTimeout: () => {},
    setInterval: (fn) => { timers.push(fn); return timers.length; },
    clearInterval: (id) => { if (id > 0) timers[id - 1] = null; },
    requestAnimationFrame: (fn) => { try { fn(); } catch (e) {} },
    encodeURIComponent, decodeURIComponent,
    StellaflixVideo: { detail: { toast: () => {} } },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.addEventListener = () => {};
  sandbox.removeEventListener = () => {};
  vm.createContext(sandbox);

  const events = [];
  const calls = { add: [], url: [], list: [], remove: [], overlay: [], destroyOverlay: [] };
  const player = {
    createOverlay: (o) => { calls.overlay.push(o); return Promise.resolve({ ok: true, data: { playerId: 'mpv-1', overlayId: 'ovl-1' } }); },
    destroyOverlay: (id) => { calls.destroyOverlay.push(id); return Promise.resolve(true); },
    setBounds: () => Promise.resolve(true),
    command: () => Promise.resolve(null),
    getProperty: () => Promise.resolve({ name: 'time-pos', data: null }),
    setProperty: () => Promise.resolve(null),
    seek: () => Promise.resolve(null),
    stopAndClean: () => Promise.resolve(true),
    onEvent: (id, ev, cb) => { const sub = { id, ev, cb }; events.push(sub); return () => {}; },
  };
  const stream = {
    route: opts.route || (() => Promise.resolve({ ok: true, data: { decision: 'kernel', reason: 'OK' } })),
    addMagnet: opts.addMagnet || ((m) => { calls.add.push(m); return Promise.resolve({ ok: true, data: { btih: HASH_A, taskId: 't1', name: '片名A', fileIndex: 0 } }); }),
    getUrl: opts.getUrl || ((btih, idx, o) => { calls.url.push([btih, idx, o]); return Promise.resolve({ ok: true, data: { url: 'http://127.0.0.1:1/stream', taskId: 't1' } }); }),
    list: opts.list || (() => Promise.resolve({ ok: true, data: [{ btih: HASH_A, name: '片名A', state: 'streaming', progress: 0.4, seeders: 9, dlRateMbps: 1.2 }] })),
    remove: (btih, del) => { calls.remove.push([btih, del]); return Promise.resolve({ ok: true, data: {} }); },
  };
  const download = { addTorrent: opts.addTorrent || ((o) => { calls.qbt = calls.qbt || []; calls.qbt.push(o); return Promise.resolve({ ok: true, data: {} }); }) };
  const stv = Object.assign({ detail: { toast: () => {} } }, { player, stream, download });
  sandbox.stellaflixVideo = stv;
  sandbox.StellaflixVideo = stv;

  vm.runInContext(read('huilian-player-bar.js'), sandbox, { filename: 'huilian-player-bar.js' });
  vm.runInContext(read('torrent-playback.js'), sandbox, { filename: 'torrent-playback.js' });

  return { sf: sandbox.StellaflixVideo, doc, body, timers, calls, events, player };
}

const cand = (hash, title, extra) => Object.assign({
  magnet: 'magnet:?xt=urn:btih:' + hash,
  infoHash: hash, title, sizeBytes: 1073741824, seeders: 9, leechers: 2,
}, extra || {});

const panelButtons = (ctx) => {
  const panel = ctx.body.querySelector('.sfv-torrent-panel');
  assert.ok(panel, '应存在失败面板');
  return panel.querySelectorAll('.sfv-torrent-btn');
};
const findBtn = (ctx, text) => {
  const btns = panelButtons(ctx);
  for (const b of btns) if (b.textContent === text) return b;
  return null;
};

// ---------------------------------------------------------------- A 正常闭环

test('A 候选→route→addMagnet→getUrl→复用 huilian-player-bar 起播，并轮询任务状态', async () => {
  const ctx = load();
  const api = ctx.sf.torrentPlayback;
  api.start({ candidate: cand(HASH_A, '片名A'), candidates: [cand(HASH_A, '片名A')] });
  await flush();

  assert.deepStrictEqual(ctx.calls.url[0].slice(0, 2), [HASH_A, 0], '应按 add 返回的 btih/fileIndex 取流');
  assert.ok(ctx.sf.torrentPlayback._test._getBar(), '应挂上既有播控条');
  assert.ok(ctx.body.querySelector('.sfv-torrent-layer'), '播放层应存在');
  // 状态行：list 行 → 中文状态 + 百分比 + 做种/速率
  const status = ctx.body.querySelector('.sfv-torrent-status').textContent;
  assert.match(status, /片名A/, '状态行应含任务名');
  assert.match(status, /缓冲中/, 'state=streaming 应显示「缓冲中」');
  assert.match(status, /40%/, '进度应展示');
  assert.match(status, /种子 9/, '做种数应展示');
  // 起播源使用无凭据 URL + 任务标识（Authorization 由主进程注入）
  const ov = ctx.calls.overlay[0];
  assert.strictEqual(ov.url, 'http://127.0.0.1:1/stream');
  assert.strictEqual(ov.streamBtih, HASH_A);
});

// G3 裁决A：add 返回的文件快照必须注入播控条，供多文件「选集」使用
test('A2 多文件任务注入文件快照——≥2 视频文件渲染选集；换文件不删任务', async () => {
  const files = [
    { index: 1, name: 'ep01.mkv', size: 1048576 },
    { index: 2, name: 'ep02.mkv', size: 2097152 },
    { index: 3, name: 'poster.jpg', size: 512 },
  ];
  const ctx = load({
    addMagnet: () => Promise.resolve({ ok: true, data: { btih: HASH_A, taskId: 't1', name: '多文件', fileIndex: 0, files } }),
  });
  ctx.sf.torrentPlayback.start({ candidate: cand(HASH_A, '多文件'), candidates: [cand(HASH_A, '多文件')] });
  await flush();
  const box = ctx.body.querySelector('.huilian-episodes');
  assert.ok(box, '应把 files 传给播控条并渲染选集');
  assert.strictEqual(box.querySelectorAll('.huilian-episode').length, 2, '仅视频文件计入');
  fire(box.querySelector('.huilian-episode[data-index="1"]'), 'click');
  await flush();
  const last = norm(ctx.calls.url[ctx.calls.url.length - 1]);
  assert.deepStrictEqual(last.slice(0, 2), [HASH_A, 1], '点击应按新 fileIndex 取流');
  assert.strictEqual(last[2].fromlast, false, '换文件不得续播旧进度');
  assert.strictEqual(ctx.calls.remove.length, 0, '同 torrent 换文件不得删任务');
});

// ---------------------------------------------------------------- B 失败换源

test('B 非回落类入队失败 → 面板「换源重试」取本轮下一条候选重新入队并起播', async () => {
  const tried = [];
  const ctx = load({
    addMagnet: (m) => {
      tried.push(m);
      // C5.5：BT_ADD_FAILED 不在 FALLBACK_ERRORS（输入/编程类错误），仍走手动面板。
      if (m === MAG_A) return Promise.resolve({ ok: false, error: 'BT_ADD_FAILED' });
      return Promise.resolve({ ok: true, data: { btih: HASH_B, taskId: 't2', name: '片名B', fileIndex: 0 } });
    },
  });
  const api = ctx.sf.torrentPlayback;
  api.start({
    candidate: cand(HASH_A, '片名A'),
    candidates: [cand(HASH_A, '片名A'), cand(HASH_B, '片名B')],
  });
  await flush();
  assert.deepStrictEqual(tried, [MAG_A], '先尝试 A');
  assert.match(ctx.body.querySelector('.sfv-torrent-status').textContent, /起播失败/);
  assert.strictEqual(ctx.calls.qbt, undefined, '非回落错误码不得自动转 qBt');
  const retry = findBtn(ctx, '换源重试');
  assert.ok(retry, '失败面板应给「换源重试」');
  fire(retry, 'click');
  await flush();
  assert.deepStrictEqual(tried, [MAG_A, MAG_B], '换源后应尝试 B');
  assert.ok(ctx.sf.torrentPlayback._test._getBar(), 'B 应起播');
  assert.strictEqual(ctx.body.querySelector('.sfv-torrent-panel'), null, '换源起播成功后旧失败面板必须收起');
  const triedMap = ctx.sf.torrentPlayback._test._getTried();
  assert.ok(triedMap[HASH_A], 'A 应被标记已尝试');
});

// ---------------------------------------------------------------- C 续播 fromlast

test('C cached 命中 → getUrl 带 fromlast=true；新任务不带（false）', async () => {
  const ctx = load({
    addMagnet: (m) => Promise.resolve({ ok: true, data: { btih: HASH_A, taskId: 't1', name: 'x', fileIndex: 0, cached: true } }),
  });
  const api = ctx.sf.torrentPlayback;
  api.start({ candidate: cand(HASH_A, '片名A'), candidates: [cand(HASH_A, '片名A')] });
  await flush();
  assert.deepStrictEqual(norm(ctx.calls.url[0]), [HASH_A, 0, { fromlast: true }], '续播应透传 fromlast');

  const ctx2 = load();
  ctx2.sf.torrentPlayback.start({ candidate: cand(HASH_A, '片名A'), candidates: [cand(HASH_A, '片名A')] });
  await flush();
  assert.deepStrictEqual(norm(ctx2.calls.url[0]), [HASH_A, 0, { fromlast: false }], '首启不得带 fromlast');
});

// ---------------------------------------------------------------- C5.5 自动转 qBt

const QBT_REASONS = ['MODE_OFF', 'KERNEL_QBT', 'V2_UNSUPPORTED', 'GRAY_MULTI_FILE'];

test('D route reason 四值 → 自动转 qBt（addTorrent 入参 magnet、固定 toast、关层、不弹手动面板）', async () => {
  for (const reason of QBT_REASONS) {
    const toasts = [];
    const ctx = load({
      route: () => Promise.resolve({ ok: true, data: { decision: 'qbt', reason } }),
    });
    ctx.sf.detail.toast = (m) => toasts.push(String(m));
    const api = ctx.sf.torrentPlayback;
    api.start({ candidate: cand(HASH_A, '片名A'), candidates: [cand(HASH_A, '片名A')] });
    await flush();
    assert.deepStrictEqual(norm(ctx.calls.qbt), [{ url: MAG_A }], reason + '：应把磁力交 qBt');
    assert.ok(toasts.indexOf('已改用完整下载（qBt）') >= 0, reason + '：应有固定中文 toast');
    assert.strictEqual(api.isOpen(), false, reason + '：应关闭/替换播放层');
    assert.strictEqual(ctx.body.querySelector('.sfv-torrent-panel'), null, reason + '：不得弹手动面板');
    assert.strictEqual(ctx.calls.add.length, 0, reason + '：不得入内核');
    assert.deepStrictEqual(ctx.calls.remove, [], reason + '：路由阶段无流式任务，不得有删除动作');
  }
});

test('D-add addMagnet/getUrl 命中 FALLBACK_ERRORS → 自动转 qBt；仅删流式任务，不误删 qBt 任务', async () => {
  // addMagnet 阶段：拿不到 btih，无流式任务可删
  const ctxAdd = load({
    addMagnet: () => Promise.resolve({ ok: false, error: 'STREAM_NOT_FRIENDLY' }),
  });
  ctxAdd.sf.detail.toast = () => {};
  ctxAdd.sf.torrentPlayback.start({ candidate: cand(HASH_A, '片名A'), candidates: [cand(HASH_A, '片名A')] });
  await flush();
  assert.deepStrictEqual(norm(ctxAdd.calls.qbt), [{ url: MAG_A }], 'addMagnet 回落码应自动转 qBt');
  assert.deepStrictEqual(ctxAdd.calls.remove, [], 'addMagnet 阶段无 btih，不得删任务');
  assert.strictEqual(ctxAdd.sf.torrentPlayback.isOpen(), false);

  // getUrl 阶段：已入账 btih，close 语义应回收流式任务；qBt 任务不在 addedBtihs，不受影响
  const deleted = [];
  const ctxUrl = load({
    getUrl: () => Promise.resolve({ ok: false, error: 'STREAM_STALLED' }),
  });
  ctxUrl.sf.detail.toast = () => {};
  ctxUrl.sf.download.delete = (h, d) => { deleted.push([h, d]); return Promise.resolve({ ok: true, data: {} }); };
  ctxUrl.sf.torrentPlayback.start({ candidate: cand(HASH_A, '片名A'), candidates: [cand(HASH_A, '片名A')] });
  await flush();
  assert.deepStrictEqual(norm(ctxUrl.calls.qbt), [{ url: MAG_A }], 'getUrl 回落码应自动转 qBt');
  assert.deepStrictEqual(norm(ctxUrl.calls.remove), [[HASH_A, true]], '应回收已入队的流式任务（deleteFiles=true）');
  assert.deepStrictEqual(deleted, [], 'qBt 完整下载任务不受边看边删约束，绝不能被 download.delete 误删');
  assert.strictEqual(ctxUrl.sf.torrentPlayback.isOpen(), false);
});

test('D2 未命中封闭清单 → 仍走原手动失败面板（无自动 addTorrent）', async () => {
  // 路由调用失败（rr 非 ok）：reason 缺失，不是四值 → 手动面板
  const ctx = load({ route: () => Promise.resolve({ ok: false, error: 'ROUTE_FAILED' }) });
  ctx.sf.torrentPlayback.start({ candidate: cand(HASH_A, '片名A'), candidates: [cand(HASH_A, '片名A')] });
  await flush();
  assert.strictEqual(ctx.calls.qbt, undefined, '未知/缺失 reason 不得自动转');
  assert.ok(panelButtons(ctx).length >= 2, '应保留「转完整下载 / 关闭」手动按钮');
  assert.strictEqual(ctx.sf.torrentPlayback.isOpen(), true, '手动面板下播放层应仍在');

  // 非回落错误码（输入/编程类）→ 手动面板
  const ctx2 = load({ addMagnet: () => Promise.resolve({ ok: false, error: 'INVALID_MAGNET' }) });
  ctx2.sf.torrentPlayback.start({ candidate: cand(HASH_A, '片名A'), candidates: [cand(HASH_A, '片名A')] });
  await flush();
  assert.strictEqual(ctx2.calls.qbt, undefined, 'INVALID_MAGNET 不得自动转');
  assert.ok(findBtn(ctx2, '转完整下载'), '应给手动「转完整下载」');
});

test('D3 自动转失败（桥不可用/addTorrent 失败）→ 回落手动面板；同候选不重复自动转', async () => {
  // (1) 桥不可用：自动分支无法发起 → 原手动面板 + 固定提示，不抛错
  const ctxNoBridge = load({
    route: () => Promise.resolve({ ok: true, data: { decision: 'qbt', reason: 'MODE_OFF' } }),
  });
  delete ctxNoBridge.sf.download.addTorrent;
  ctxNoBridge.sf.torrentPlayback.start({ candidate: cand(HASH_A, '片名A'), candidates: [cand(HASH_A, '片名A')] });
  await flush();
  const tip = ctxNoBridge.body.querySelector('.sfv-torrent-panel-tip');
  assert.ok(tip && /自动转完整下载失败/.test(tip.textContent), '桥不可用应回落手动面板并提示，实际：' + (tip && tip.textContent));

  // (2) addTorrent 明确失败：回落面板仍给「手动转完整下载」，点击可重试（手动不受去重限制）
  const ctxFail = load({
    route: () => Promise.resolve({ ok: true, data: { decision: 'qbt', reason: 'KERNEL_QBT' } }),
  });
  let n = 0;
  ctxFail.sf.download.addTorrent = (o) => { n += 1; return Promise.resolve({ ok: false, error: 'BT_ADD_FAILED' }); };
  ctxFail.sf.torrentPlayback.start({ candidate: cand(HASH_A, '片名A'), candidates: [cand(HASH_A, '片名A')] });
  await flush();
  assert.strictEqual(n, 1, '自动转应尝试一次');
  assert.ok(/自动转完整下载失败/.test(ctxFail.body.querySelector('.sfv-torrent-panel-tip').textContent));
  fire(findBtn(ctxFail, '转完整下载'), 'click'); // 手动重试
  await flush();
  assert.strictEqual(n, 2, '手动「转完整下载」应可再次发起（不与自动去重混淆）');

  // (3) 同候选不重复自动转：bar 停滞面板连点两次，只发起一次 addTorrent
  const gate = deferred();
  const ctxBar = load();
  ctxBar.sf.detail.toast = () => {};
  ctxBar.sf.download.addTorrent = (o) => { n += 1; return gate.p; };
  ctxBar.sf.torrentPlayback.start({ candidate: cand(HASH_A, '片名A'), candidates: [cand(HASH_A, '片名A')] });
  await flush();
  const stalled = ctxBar.events.find((e) => e.ev === 'stalled');
  assert.ok(stalled, '应订阅 stalled 事件');
  stalled.cb({});
  const fb = ctxBar.body.querySelector('#huilian-fallback-qbt');
  assert.ok(fb, '停滞面板应提供「转完整下载」');
  const before = n;
  fire(fb, 'click');
  fire(fb, 'click'); // 第二次：同一候选已自动转过，必须被去重
  assert.strictEqual(n, before + 1, '同一候选不得重复自动转 qBt');
  gate.res({ ok: true, data: {} });
  await flush();
  assert.strictEqual(ctxBar.sf.torrentPlayback.isOpen(), false, '自动转成功后应关闭播放层');
});

test('D5 自动转失败原文（IP/端口/res.body）只泛化展示，不泄漏进 toast/面板', async () => {
  const raw = 'add torrent failed: <html>192.168.1.5:8080/qbt resp body</html>';
  const toasts = [];
  const ctx = load({
    route: () => Promise.resolve({ ok: true, data: { decision: 'qbt', reason: 'MODE_OFF' } }),
  });
  ctx.sf.detail.toast = (m) => toasts.push(String(m));
  ctx.sf.download.addTorrent = () => Promise.resolve({ ok: false, error: raw });
  ctx.sf.torrentPlayback.start({ candidate: cand(HASH_A, '片名A'), candidates: [cand(HASH_A, '片名A')] });
  await flush();

  const tip = ctx.body.querySelector('.sfv-torrent-panel-tip');
  assert.ok(tip, '自动转失败应回落手动面板');
  assert.match(tip.textContent, /自动转完整下载失败/, '应给固定中文提示');
  const shown = [
    tip.textContent,
    ctx.body.querySelector('.sfv-torrent-status').textContent,
    toasts.join('|'),
  ].join('|');
  for (const frag of ['192.168.1.5', '8080', '<html>', 'resp body']) {
    assert.strictEqual(shown.indexOf(frag), -1, 'UI 不得泄漏远端原文片段：' + frag);
  }

  // 手动「转完整下载」失败路径同样只呈现固定文案
  fire(findBtn(ctx, '转完整下载'), 'click');
  await flush();
  assert.ok(toasts.some((t) => /转完整下载失败/.test(t)), '手动失败应有固定提示');
  for (const frag of ['192.168.1.5', '8080', '<html>', 'resp body']) {
    assert.strictEqual(toasts.join('|').indexOf(frag), -1, 'toast 不得泄漏原文片段：' + frag);
  }
});

test('D6 bar 停滞「转完整下载」自动失败后，再次点击可重试（去重标记已清除）', async () => {
  let n = 0;
  const gate = deferred();
  const ctx = load();
  ctx.sf.detail.toast = () => {};
  ctx.sf.download.addTorrent = () => {
    n += 1;
    if (n === 1) return Promise.resolve({ ok: false, error: 'QBT_UNREACHABLE' });
    return gate.p;
  };
  ctx.sf.torrentPlayback.start({ candidate: cand(HASH_A, '片名A'), candidates: [cand(HASH_A, '片名A')] });
  await flush();
  const stalled = ctx.events.find((e) => e.ev === 'stalled');
  assert.ok(stalled, '应订阅 stalled 事件');
  stalled.cb({});
  const fb = ctx.body.querySelector('#huilian-fallback-qbt');
  assert.ok(fb, '停滞面板应提供「转完整下载」');

  fire(fb, 'click');
  await flush();
  assert.strictEqual(n, 1, '首次点击发起一次自动转');
  assert.ok(/自动转完整下载失败/.test(ctx.body.querySelector('.sfv-torrent-panel-tip').textContent),
    '失败应收敛到层内失败面板');
  assert.deepStrictEqual(ctx.sf.torrentPlayback._test._getAutoQbtTried(), [],
    '失败必须清除 autoQbtTried，否则按钮静默失效');

  fire(fb, 'click'); // 第二次不再被去重吞掉
  await flush();
  assert.strictEqual(n, 2, '同轮失败后应可再次点击重试');
  gate.res({ ok: true, data: {} });
  await flush();
  assert.strictEqual(ctx.sf.torrentPlayback.isOpen(), false, '重试成功应收起播放层');
});

test('D4 C5.5 三处回落清单逐项相等（本文件 / route.js / player-bar 内联表）', () => {
  const route = require('../desktop/stream-kernel/route');
  const tpSrc = read('torrent-playback.js');
  const extract = (src, name) => {
    const m = src.match(new RegExp('var ' + name + ' = Object\\.freeze\\(\\[([\\s\\S]*?)\\]\\)'));
    assert.ok(m, '应能找到常量 ' + name);
    return (m[1].match(/'([^']+)'/g) || []).map((s) => s.slice(1, -1));
  };
  const tpFallback = extract(tpSrc, 'FALLBACK_ERROR_CODES');
  const tpReasons = extract(tpSrc, 'QBT_ROUTE_REASONS');
  const barSrc = read('huilian-player-bar.js');
  const barList = ((barSrc.match(/var STREAM_FALLBACK_ERRORS = \[([\s\S]*?)\]/) || [])[1] || '')
    .split(',').map((s) => (s.trim().match(/'([^']+)'/) || [])[1]).filter(Boolean);
  assert.deepStrictEqual(norm(tpFallback), norm(route.FALLBACK_ERRORS),
    'torrent-playback FALLBACK_ERROR_CODES 必须与 route.FALLBACK_ERRORS 逐项相等');
  assert.deepStrictEqual(norm(tpFallback), norm(barList),
    'torrent-playback FALLBACK_ERROR_CODES 必须与 player-bar 内联表逐项相等');
  const routeQbtReasons = Object.keys(route.REASON).map((k) => route.REASON[k]).filter((r) => r !== 'OK');
  assert.deepStrictEqual(norm(tpReasons.sort()), norm(routeQbtReasons.sort()),
    'QBT_ROUTE_REASONS 必须覆盖 route.REASON 中 decision=qbt 的全部取值');
  // 反向断言：输入/清理类错误码刻意不在清单内（回落会掩盖缺陷或造成双下载）
  for (const bad of ['INVALID_MAGNET', 'INVALID_LINK', 'INVALID_RANGE', 'STREAM_CLEANUP_FAILED', 'BT_URL_FAILED']) {
    assert.strictEqual(route.isFallbackError(bad), false, bad + ' 不应在可回落清单内');
  }
});

// ---------------------------------------------------------------- E 代次守卫

test('E 旧候选迟到回调不得顶掉新起播（连点两候选）', async () => {
  const routeGate = deferred();
  const addMag = [];
  const ctx = load({
    route: (m) => (m === MAG_A ? routeGate.p : Promise.resolve({ ok: true, data: { decision: 'kernel', reason: 'OK' } })),
    addMagnet: (m) => { addMag.push(m); return Promise.resolve({ ok: true, data: { btih: m === MAG_A ? HASH_A : HASH_B, taskId: 't', name: m === MAG_A ? 'A' : 'B', fileIndex: 0 } }); },
  });
  const api = ctx.sf.torrentPlayback;
  api.start({ candidate: cand(HASH_A, '片名A'), candidates: [cand(HASH_A, '片名A'), cand(HASH_B, '片名B')] });
  api.start({ candidate: cand(HASH_B, '片名B'), candidates: [cand(HASH_A, '片名A'), cand(HASH_B, '片名B')] });
  await flush();
  assert.deepStrictEqual(addMag, [MAG_B], 'A 在途时被 B 取代，不得入队');
  routeGate.res({ ok: true, data: { decision: 'kernel', reason: 'OK' } }); // A 的 route 迟到
  await flush();
  assert.deepStrictEqual(addMag, [MAG_B], 'A 迟到回调仍不得入队');
  const ov = ctx.calls.overlay[0];
  assert.strictEqual(ov.title, '片名B', '起播应为 B');
});

// ---------------------------------------------------------------- F 关闭即删（C3）

test('F 用户关闭 → 拆画面并删本轮任务+文件；关闭钮文案改为「关闭并删除任务」', async () => {
  const ctx = load();
  const api = ctx.sf.torrentPlayback;
  api.start({ candidate: cand(HASH_A, '片名A'), candidates: [cand(HASH_A, '片名A')] });
  await flush();
  assert.ok(ctx.sf.torrentPlayback._test._getBar());
  const closeBtn = ctx.body.querySelector('.sfv-torrent-close');
  assert.strictEqual(closeBtn.getAttribute('title'), '关闭并删除任务', '关闭钮不得再宣称保留任务');
  api.close();
  assert.strictEqual(ctx.sf.torrentPlayback.isOpen(), false);
  assert.deepStrictEqual(norm(ctx.calls.remove), [[HASH_A, true]], '关闭应删任务+文件（deleteFiles=true）');
  assert.ok(ctx.calls.destroyOverlay.indexOf('mpv-1') >= 0, '应经播控条销毁 overlay');
  assert.strictEqual(ctx.sf.torrentPlayback.currentBtih(), '', '关闭后不得再报 btih');
});

test('F2 起新代次前删掉上一轮任务+文件（换源即删，绝不批量）', async () => {
  const ctx = load({
    addMagnet: (m) => Promise.resolve({
      ok: true,
      data: { btih: m === MAG_A ? HASH_A : HASH_B, taskId: 't', name: m === MAG_A ? 'A' : 'B', fileIndex: 0 },
    }),
  });
  const api = ctx.sf.torrentPlayback;
  api.start({ candidate: cand(HASH_A, '片名A'), candidates: [cand(HASH_A, '片名A'), cand(HASH_B, '片名B')] });
  await flush();
  assert.deepStrictEqual(ctx.calls.remove, [], '首轮起播不得删任务');
  api.start({ candidate: cand(HASH_B, '片名B'), candidates: [cand(HASH_A, '片名A'), cand(HASH_B, '片名B')] });
  await flush();
  assert.deepStrictEqual(norm(ctx.calls.remove), [[HASH_A, true]], '起新代次前应只删上一轮那一个 btih');
});

test('F3 流式任务 eof → remove(btih,true) 且不弹「已播完」两钮面板', async () => {
  const ctx = load();
  const api = ctx.sf.torrentPlayback;
  api.start({ candidate: cand(HASH_A, '片名A'), candidates: [cand(HASH_A, '片名A')] });
  await flush();
  const ended = ctx.events.find((e) => e.ev === 'end-file');
  assert.ok(ended, '应订阅 end-file');
  ended.cb({ reason: 'eof' });
  await flush();
  assert.deepStrictEqual(norm(ctx.calls.remove), [[HASH_A, true]], 'eof 应删任务+文件');
  assert.strictEqual(ctx.body.querySelector('.huilian-done-panel'), null,
    '已自动删就不得再问「删/留」（自相矛盾）');
});

// ---------------------------------------------------------------- F4+ C3 评审补线

test('F4 迟到的 addMagnet 响应（旧代次）→ 补删，无残留', async () => {
  let resolveAddA = null;
  const addedMags = [];
  const ctx = load({
    addMagnet: (m) => {
      addedMags.push(m);
      return (m === MAG_A
        ? new Promise((r) => { resolveAddA = r; })
        : Promise.resolve({ ok: true, data: { btih: HASH_B, taskId: 't2', name: '片名B', fileIndex: 0 } }));
    },
  });
  const api = ctx.sf.torrentPlayback;
  api.start({ candidate: cand(HASH_A, '片名A'), candidates: [cand(HASH_A, '片名A'), cand(HASH_B, '片名B')] });
  await flush();
  assert.deepStrictEqual(addedMags, [MAG_A], '前置：A 的 add 已发出但仍在途');
  assert.deepStrictEqual(ctx.sf.torrentPlayback._test._getAddedBtihs(), [], 'A 尚未入账');
  api.start({ candidate: cand(HASH_B, '片名B'), candidates: [cand(HASH_A, '片名A'), cand(HASH_B, '片名B')] });
  await flush();
  assert.deepStrictEqual(addedMags, [MAG_A, MAG_B], 'B 应已入队');
  resolveAddA({ ok: true, data: { btih: HASH_A, taskId: 't1', name: '片名A', fileIndex: 0 } }); // A 迟到
  await flush();
  assert.ok(ctx.calls.remove.some((r) => r[0] === HASH_A && r[1] === true),
    '迟到的 add 响应必须补删（seq !== startSeq）');
});

test('F5 换源重试即删旧任务：retry 后旧 btih 被 remove(deleteFiles=true)', async () => {
  const ctx = load({
    addMagnet: (m) => Promise.resolve({
      ok: true,
      data: { btih: m === MAG_A ? HASH_A : HASH_B, taskId: 't', name: m === MAG_A ? 'A' : 'B', fileIndex: 0 },
    }),
    getUrl: (btih) => (btih === HASH_A
      ? Promise.resolve({ ok: false, error: 'BT_URL_FAILED' })
      : Promise.resolve({ ok: true, data: { url: 'http://127.0.0.1:1/stream', taskId: 't2' } })),
  });
  const api = ctx.sf.torrentPlayback;
  api.start({ candidate: cand(HASH_A, '片名A'), candidates: [cand(HASH_A, '片名A'), cand(HASH_B, '片名B')] });
  await flush();
  assert.ok(ctx.sf.torrentPlayback._test._getAddedBtihs().indexOf(HASH_A) >= 0, 'A 应已入账');
  const retry = findBtn(ctx, '换源重试');
  assert.ok(retry, 'A 失败后应给「换源重试」');
  fire(retry, 'click');
  await flush();
  assert.ok(ctx.calls.remove.some((r) => r[0] === HASH_A && r[1] === true),
    '换源重试必须删掉被取代的旧任务');
  assert.strictEqual(ctx.sf.torrentPlayback.currentBtih(), HASH_B, '当前任务应为 B');
});

test('F6 同身份重复起播：不删不重下（同 infoHash/magnet）', async () => {
  const ctx = load();
  const api = ctx.sf.torrentPlayback;
  api.start({ candidate: cand(HASH_A, '片名A'), candidates: [cand(HASH_A, '片名A')] });
  await flush();
  assert.deepStrictEqual(ctx.calls.remove, [], '首轮不得删任务');
  const accepted = api.start({ candidate: cand(HASH_A, '片名A'), candidates: [cand(HASH_A, '片名A')] });
  await flush();
  assert.strictEqual(accepted, true);
  assert.strictEqual(ctx.calls.add.length, 1, '同一任务不得重复入队');
  assert.deepStrictEqual(ctx.calls.remove, [], '同身份不得先删后重下');
  assert.strictEqual(ctx.sf.torrentPlayback.currentBtih(), HASH_A);
});

test('F7 删除失败可见：固定码轻提示一次，不抛错', async () => {
  const toasts = [];
  const ctx = load();
  ctx.sf.stream.remove = (btih, del) => {
    ctx.calls.remove.push([btih, del]);
    return Promise.resolve({ ok: false, error: 'STREAM_CLEANUP_FAILED' });
  };
  ctx.sf.detail.toast = (m) => toasts.push(String(m));
  const api = ctx.sf.torrentPlayback;
  api.start({ candidate: cand(HASH_A, '片名A'), candidates: [cand(HASH_A, '片名A')] });
  await flush();
  api.close();
  await flush();
  assert.ok(toasts.some((t) => /任务删除失败/.test(t)), '删除失败必须给用户一次轻提示');
  assert.deepStrictEqual(norm(ctx.calls.remove), [[HASH_A, true]], '仍按 deleteFiles=true 尝试');
  // G1 评审 P3：删除失败保留记账，下一次 close 必须能重试（不再「只提示一次后漏任务」）。
  api.close();
  await flush();
  assert.strictEqual(ctx.calls.remove.length, 2, '删除失败后再次 close 必须重试');
});

// ---------------------------------------------------------------- G 纯函数

test('G 纯函数（沙盒内直读）：pickNextCandidate/statusText/describeError', () => {
  // 控制器以 IIFE 挂 SFV，这里用最小全局再载入一次取 _test
  const sandbox = { Promise, Date, Math, JSON, RegExp, String, Number, Object, Array, Error, Set, Map, isFinite, console };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(read('torrent-playback.js'), sandbox, { filename: 'torrent-playback.js' });
  const T = sandbox.StellaflixVideo.torrentPlayback._test;

  assert.strictEqual(T.candidateId({ infoHash: 'ABCD', title: 'x' }), 'abcd', '候选键应归一小写 hash');
  assert.strictEqual(T.candidateId({ title: 'x', sizeBytes: 1 }), T.candidateId({ title: 'x', sizeBytes: 1 }), '无 hash 键须稳定');

  const A = { magnet: MAG_A, infoHash: HASH_A, title: 'A' };
  const B = { magnet: MAG_B, infoHash: HASH_B, title: 'B' };
  assert.strictEqual(T.pickNextCandidate([A, B], {}, A), B, '跳过当前取下一条');
  assert.strictEqual(T.pickNextCandidate([A, B], { [HASH_B]: 1 }, A), null, '已尝试过不得再取');
  assert.strictEqual(T.pickNextCandidate([A, { title: '无磁' }, B], {}, A), B, '无 magnet 候选跳过');

  assert.match(T.describeError('TORZNAB_NO_INDEXERS'), /索引器/);
  assert.match(T.describeError('SOME_UNKNOWN'), /操作失败/, '未收录串只做泛化展示');
  assert.strictEqual(
    T.describeError('add torrent failed: 192.168.1.5:8080 <html>resp body</html>'),
    '操作失败，请稍后重试',
    '桥层原始 message（含 IP/端口/响应体）绝不回显');
  assert.match(T.describeError('QBT_UNREACHABLE'), /qBt/, '已知 qBt 固定码有中文映射');
  assert.match(T.statusText({ state: 'downloading', progress: 0.5, seeders: 3 }), /下载中.*50%/);
  assert.match(T.statusText({ state: 'live' }), /下载中/, '内核 list state=live 应有中文映射');
  assert.match(T.statusText({ state: 'whatever' }), /whatever/, '未知状态原样呈现不臆造');

  // C5.5：封闭清单判定——四 reason + FALLBACK_ERRORS 命中；输入/清理类与未知码不命中
  for (const r of ['MODE_OFF', 'KERNEL_QBT', 'V2_UNSUPPORTED', 'GRAY_MULTI_FILE']) {
    assert.strictEqual(T.shouldAutoFallbackToQbt(r), true, r + ' 应自动转');
  }
  assert.strictEqual(T.shouldAutoFallbackToQbt('STREAM_STALLED'), true);
  assert.strictEqual(T.shouldAutoFallbackToQbt('TORRSERVER_TIMEOUT'), true);
  for (const bad of ['OK', 'BT_ADD_FAILED', 'INVALID_MAGNET', 'STREAM_CLEANUP_FAILED', '']) {
    assert.strictEqual(T.shouldAutoFallbackToQbt(bad), false, bad + ' 不应自动转');
  }
});
