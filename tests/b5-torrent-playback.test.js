'use strict';

/**
 * 六期 B5：BT 候选「入队 → 起播」闭环控制器契约（public/video/torrent-playback.js）。
 * ----------------------------------------------------------------------------
 * 覆盖（计划 Batch B5 完成标准）：
 *   A. 候选 → route(kernel) → addMagnet → getUrl → 复用 huilian-player-bar 起播；
 *   B. 失败 → 面板「换源重试」自动取本轮下一条候选重新入队；
 *   C. 续播口径：命中既有任务（cached）时 getUrl 带 fromlast=true，否则 false；
 *   D. route 判 qBt → 面板给「转完整下载」，点击走 qBt 且不重复入队；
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

/** 装 huilian-queue + huilian-player-bar + torrent-playback（真实接线，非 mock）。 */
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

  vm.runInContext(read('huilian-queue.js'), sandbox, { filename: 'huilian-queue.js' });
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

// ---------------------------------------------------------------- B 失败换源

test('B 入队失败 → 面板「换源重试」取本轮下一条候选重新入队并起播', async () => {
  const tried = [];
  const ctx = load({
    addMagnet: (m) => {
      tried.push(m);
      if (m === MAG_A) return Promise.resolve({ ok: false, error: 'TORRSERVER_TIMEOUT' });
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

// ---------------------------------------------------------------- D route qBt

test('D route 判 qBt → 面板「转完整下载」走 qBt 且关闭本层', async () => {
  const ctx = load({ route: () => Promise.resolve({ ok: true, data: { decision: 'qbt', reason: 'MODE_OFF' } }) });
  const api = ctx.sf.torrentPlayback;
  api.start({ candidate: cand(HASH_A, '片名A'), candidates: [cand(HASH_A, '片名A')] });
  await flush();
  const tip = ctx.body.querySelector('.sfv-torrent-panel-tip').textContent;
  assert.match(tip, /关闭边下边播/, '应给出路由原因中文提示');
  const btn = findBtn(ctx, '转完整下载');
  assert.ok(btn, '应提供转完整下载');
  assert.strictEqual(ctx.calls.add.length, 0, '不得入内核');
  fire(btn, 'click');
  await flush();
  assert.deepStrictEqual(norm(ctx.calls.qbt), [{ url: MAG_A }], '应把磁力交 qBt');
  assert.strictEqual(ctx.sf.torrentPlayback.isOpen(), false, '转完整下载后应关闭播放层');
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
  api.close(); // 幂等：不得二次发起
  await flush();
  assert.strictEqual(ctx.calls.remove.length, 1, '无运行时重复 close 不得二次删除');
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
  assert.match(T.describeError('SOME_UNKNOWN'), /SOME_UNKNOWN/, '未知码原样带出便于报障');
  assert.match(T.statusText({ state: 'downloading', progress: 0.5, seeders: 3 }), /下载中.*50%/);
  assert.match(T.statusText({ state: 'live' }), /下载中/, '内核 list state=live 应有中文映射');
  assert.match(T.statusText({ state: 'whatever' }), /whatever/, '未知状态原样呈现不臆造');
});
