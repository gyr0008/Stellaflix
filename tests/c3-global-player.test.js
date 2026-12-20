'use strict';

/**
 * 八期 C3：全局播放层 + SPECIAL_PROTO 直连 + bar 删除时机 契约测。
 * ----------------------------------------------------------------------------
 * 覆盖（计划 §3-C3 / C0 §4-§5 完成标准）：
 *   A. SFV.globalPlayer 契约：mount 默认 document.body；start/startMagnet 委托既有
 *      SFV.torrentPlayback；close/currentBtih 语义；
 *   B. startMagnet 合成最小候选（magnet/title）并直连起播，返回受理结果；
 *   C. SPECIAL_PROTO 磁力链直连全局层起播（八期 C4 删页后无任何页面 handoff），
 *      编排器直连全局层且绝不把磁力喂给播放器；
 *   D. 边看边删——bar 的 eof：流式任务 remove(btih,true) 且不弹「已播完」两钮面板；
 *   E. 边界：离开详情页/未触发删除路径时不得删（无 remove 调用）。
 *
 * 手法：node vm + 假 DOM + 假桥，真实加载 huilian-player-bar / torrent-playback /
 * global-player / play-orchestrator（非 mock），与 index.html 生产接线同构。
 * 运行：node --test tests/c3-global-player.test.js
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, 'public', 'video', p), 'utf8');
const { makeEl } = require('./helpers/huilian-harness');

const HASH_A = 'a'.repeat(40);
const MAG_A = 'magnet:?xt=urn:btih:' + HASH_A;
const norm = (v) => JSON.parse(JSON.stringify(v));
const flush = async (n) => { for (let i = 0; i < (n || 40); i++) await Promise.resolve(); };

/**
 * 装载渲染层四件套：huilian-player-bar + torrent-playback + global-player +
 * play-orchestrator。bridge 为记录型假桥；sandbox 只装幸存全局模块，
 * 以证明 SPECIAL_PROTO 直连不依赖任何已删页面。
 */
function load(opts) {
  opts = opts || {};
  const body = makeEl('body');
  const customHost = makeEl('div');
  const docListeners = {};
  const doc = {
    createElement: (tag) => makeEl(tag),
    body,
    documentElement: body,
    addEventListener: (type, fn) => { (docListeners[type] = docListeners[type] || []).push(fn); },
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
    clearInterval: () => {},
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
    onEvent: (id, ev, cb) => { events.push({ id, ev, cb }); return () => {}; },
  };
  const stream = {
    route: () => Promise.resolve({ ok: true, data: { decision: 'kernel', reason: 'OK' } }),
    addMagnet: (m) => { calls.add.push(m); return Promise.resolve({ ok: true, data: { btih: HASH_A, taskId: 't1', name: '片名A', fileIndex: 0 } }); },
    getUrl: (btih, idx, o) => { calls.url.push([btih, idx, o]); return Promise.resolve({ ok: true, data: { url: 'http://127.0.0.1:1/stream', taskId: 't1' } }); },
    list: () => Promise.resolve({ ok: true, data: [{ btih: HASH_A, name: '片名A', state: 'streaming', progress: 0.4, seeders: 9, dlRateMbps: 1.2 }] }),
    remove: (btih, del) => { calls.remove.push([btih, del]); return Promise.resolve({ ok: true, data: {} }); },
  };
  const download = { addTorrent: () => Promise.resolve({ ok: true, data: {} }) };
  const opened = [];
  const failMsgs = [];
  const stv = Object.assign({}, {
    detail: { toast: (m) => (opts.toast ? opts.toast(m) : undefined) },
    player, stream, download,
    source: { open: (meta) => { opened.push(meta.url); return true; } },
    watchHistory: { add: () => {} },
    detailSource: {
      confirmPlaybackSwitch: () => {},
      failPlaybackSwitch: (m) => failMsgs.push(String(m)),
    },
  }, opts.sfvOverride || {});
  sandbox.stellaflixVideo = stv;
  sandbox.StellaflixVideo = stv;

  vm.runInContext(read('huilian-player-bar.js'), sandbox, { filename: 'huilian-player-bar.js' });
  vm.runInContext(read('torrent-playback.js'), sandbox, { filename: 'torrent-playback.js' });
  vm.runInContext(read('global-player.js'), sandbox, { filename: 'global-player.js' });
  if (!opts.skipOrchestrator) {
    vm.runInContext(read('play-orchestrator.js'), sandbox, { filename: 'play-orchestrator.js' });
    sandbox.StellaflixVideo.playOrchestrator.init({
      toast: (m) => (opts.toast ? opts.toast(m) : undefined),
      recordMeta: () => {}, recordHistory: () => {}, captureReturn: () => {},
      resolvePic: () => '', close: () => {},
    });
  }

  return {
    sf: sandbox.StellaflixVideo, doc, body, customHost, timers, calls, events, opened, failMsgs,
    torrentPlayback: sandbox.StellaflixVideo.torrentPlayback,
    /** 派发 document 级事件（如 visibilitychange），驱动全局层隐藏红线。 */
    fireDoc: (type) => { (docListeners[type] || []).slice().forEach((fn) => fn({ type })); },
  };
}

const cand = (hash, title, extra) => Object.assign({
  magnet: 'magnet:?xt=urn:btih:' + hash,
  infoHash: hash, title, sizeBytes: 1073741824, seeders: 9, leechers: 2,
}, extra || {});

// ---------------------------------------------------------------- A 基本契约

test('A1 mount 默认 document.body；startMagnet 起播后播放层挂 body', async () => {
  const ctx = load();
  const gp = ctx.sf.globalPlayer;
  assert.deepStrictEqual(Object.keys(gp).sort(), ['close', 'currentBtih', 'mount', 'start', 'startMagnet']);
  assert.strictEqual(gp.mount(), ctx.body, '缺省挂载点必须是 document.body（不是 router host）');
  assert.strictEqual(gp.mount(ctx.body), ctx.body, 'mount 幂等');

  const ok = gp.startMagnet(MAG_A, { name: '片名A' });
  assert.strictEqual(ok, true, '受理成功应返回 true');
  await flush();
  assert.strictEqual(ctx.calls.add[0], MAG_A, '合成候选的 magnet 必须原样入队');
  assert.ok(ctx.body.querySelector('.sfv-torrent-layer'), '播放层应挂到 document.body');
});

test('A1b 显式 mount(host) 后 start/startMagnet 透传该 host', async () => {
  const ctx = load();
  assert.strictEqual(ctx.sf.globalPlayer.mount(ctx.customHost), ctx.customHost);
  ctx.sf.globalPlayer.startMagnet(MAG_A, { name: '片名A' });
  await flush();
  assert.ok(ctx.customHost.querySelector('.sfv-torrent-layer'), '应挂到显式 host');
  assert.strictEqual(ctx.body.querySelector('.sfv-torrent-layer'), null, '不得挂到 body');
});

test('A2 startMagnet 缺磁串/缺委托层时安全降级为 false', () => {
  const ctx = load();
  assert.strictEqual(ctx.sf.globalPlayer.startMagnet(''), false);
  assert.strictEqual(ctx.sf.globalPlayer.startMagnet(null), false);
  const bare = load({ skipOrchestrator: true, sfvOverride: { torrentPlayback: undefined } });
  delete bare.sf.torrentPlayback; // 模拟裁剪/未加载环境
  assert.strictEqual(bare.sf.globalPlayer.startMagnet(MAG_A, {}), false);
  assert.strictEqual(bare.sf.globalPlayer.currentBtih(), '');
});

// ---------------------------------------------------------------- B start/close/currentBtih

test('B1 start 委托既有控制器（候选池透传，供换源重试）', async () => {
  const ctx = load();
  const pool = [cand(HASH_A, '片名A')];
  const accepted = ctx.sf.globalPlayer.start({ candidate: pool[0], candidates: pool, view: { title: '片' } });
  assert.strictEqual(accepted, true);
  await flush();
  assert.strictEqual(ctx.sf.torrentPlayback.isOpen(), true);
  assert.strictEqual(ctx.sf.globalPlayer.currentBtih(), HASH_A, '起播后应报本轮 btih');
  assert.strictEqual(ctx.sf.torrentPlayback._test._getTried()[HASH_A], true, '候选应被标记已尝试');
});

test('B2 close 删本轮任务+文件并清空 currentBtih（幂等）', async () => {
  const ctx = load();
  ctx.sf.globalPlayer.startMagnet(MAG_A, { name: '片名A' });
  await flush();
  assert.strictEqual(ctx.sf.globalPlayer.currentBtih(), HASH_A);
  ctx.sf.globalPlayer.close();
  assert.deepStrictEqual(norm(ctx.calls.remove), [[HASH_A, true]], 'close 即删任务+文件');
  assert.strictEqual(ctx.sf.globalPlayer.currentBtih(), '');
  assert.strictEqual(ctx.sf.torrentPlayback.isOpen(), false);
  ctx.sf.globalPlayer.close(); // 二次调安全
  assert.strictEqual(ctx.calls.remove.length, 1, '无运行时重复 close 不得二次删除');
});

// ---------------------------------------------------------------- C SPECIAL_PROTO 直连

test('C1 磁力链直连全局层起播（不经任何页面 handoff）', async () => {
  const ctx = load();
  assert.ok(ctx.sf.globalPlayer && typeof ctx.sf.globalPlayer.startMagnet === 'function',
    '全局层应已装配（静态注册后同名入口可用）');
  const view = { key: 'k', title: '片子', source: { id: 'drpy:示例', name: '示例' }, vodId: '1' };
  ctx.sf.playOrchestrator.play(view, { index: 0, name: '第1集', url: MAG_A }, { episodes: [] });
  await flush();
  assert.deepStrictEqual(ctx.calls.add, [MAG_A], '磁力应直连全局层入队');
  assert.deepStrictEqual(ctx.opened, [], '绝不得把磁力喂给播放器');
  assert.strictEqual(ctx.sf.globalPlayer.currentBtih(), HASH_A, '全局层应持有本轮 btih');
  assert.deepStrictEqual(ctx.failMsgs, [], '已受理起播不应回滚切换态');
});

test('C2 全局层不可用（脚本未加载）时走既有失败码，不抛错', () => {
  const ctx = load({ sfvOverride: { globalPlayer: undefined } });
  delete ctx.sf.globalPlayer;
  const view = { key: 'k', title: '片子', source: { id: 'drpy:示例', name: '示例' }, vodId: '1' };
  assert.doesNotThrow(() => {
    ctx.sf.playOrchestrator.play(view, { index: 0, name: '第1集', url: 'ftp://host/电影.mp4' }, { episodes: [] });
  });
  assert.deepStrictEqual(ctx.opened, []);
  assert.ok(ctx.failMsgs.length >= 1, '未受理必须落失败态');
});

// ---------------------------------------------------------------- D bar 删除时机

test('D1 流式任务 eof → remove(btih,true) 且不弹「已播完」两钮面板', async () => {
  const ctx = load();
  ctx.sf.globalPlayer.startMagnet(MAG_A, { name: '片名A' });
  await flush();
  const ended = ctx.events.find((e) => e.ev === 'end-file');
  assert.ok(ended, '应订阅 end-file');
  ended.cb({ reason: 'eof' });
  await flush();
  assert.deepStrictEqual(norm(ctx.calls.remove), [[HASH_A, true]], 'eof 应删任务+文件');
  assert.strictEqual(ctx.body.querySelector('.huilian-done-panel'), null, '已自动删不得再问删/留');
});

test('D2 非正常结束（error）不删任务，只给「关闭并删除」（无保留入口）', async () => {
  const ctx = load();
  ctx.sf.globalPlayer.startMagnet(MAG_A, { name: '片名A' });
  await flush();
  const ended = ctx.events.find((e) => e.ev === 'end-file');
  ended.cb({ reason: 'error' });
  await flush();
  assert.deepStrictEqual(ctx.calls.remove, [], 'error 不得自动删任务');
  const panel = ctx.body.querySelector('.huilian-done-panel');
  assert.ok(panel, 'error 仍走结束面板');
  assert.strictEqual(panel.querySelector('#huilian-done-keep'), null, '不得再有「保留文件」');
  const del = panel.querySelector('#huilian-done-del');
  assert.ok(del && del.textContent === '关闭并删除', '按钮文案应为「关闭并删除」');
});

test('D2b error 且有可选片源：面板给「换源重试 / 关闭并删除」', async () => {
  const ctx = load();
  const pool = [cand(HASH_A, '片名A'), cand('b'.repeat(40), '片名B')];
  ctx.sf.globalPlayer.start({ candidate: pool[0], candidates: pool, view: { title: '片' } });
  await flush();
  const ended = ctx.events.find((e) => e.ev === 'end-file');
  ended.cb({ reason: 'error' });
  await flush();
  const panel = ctx.body.querySelector('.huilian-done-panel');
  assert.ok(panel, '应出现结束面板');
  const retry = panel.querySelector('#huilian-done-retry');
  assert.ok(retry && retry.textContent === '换源重试', '应给「换源重试」');
  assert.ok(panel.querySelector('#huilian-done-del').textContent === '关闭并删除', '应给「关闭并删除」');
});

test('D3 eof 自动删除失败：固定码诊断 + 一次轻提示，不抛错', async () => {
  const toasts = [];
  const ctx = load({ toast: (m) => toasts.push(String(m)) });
  ctx.sf.stream.remove = () => Promise.resolve({ ok: false, error: 'STREAM_CLEANUP_FAILED' });
  ctx.sf.globalPlayer.startMagnet(MAG_A, { name: '片名A' });
  await flush();
  const ended = ctx.events.find((e) => e.ev === 'end-file');
  ended.cb({ reason: 'eof' });
  await flush(10);
  assert.ok(toasts.some((t) => /任务删除失败/.test(t)), 'eof 删除失败必须给用户一次轻提示');
});

// ---------------------------------------------------------------- E 边界

test('E1 离开详情页（未切源/未关闭/未播毕）不得删任务', async () => {
  const ctx = load();
  ctx.sf.globalPlayer.startMagnet(MAG_A, { name: '片名A' });
  await flush();
  assert.strictEqual(ctx.sf.globalPlayer.currentBtih(), HASH_A);
  // 全局层跨页存活：不做任何触发动作时，remove 必须为空。
  await flush(10);
  assert.deepStrictEqual(ctx.calls.remove, [], '跨页存活期间不得删任务');
  assert.strictEqual(ctx.sf.torrentPlayback.isOpen(), true, '播放层仍在');
});

// ---------------------------------------------------------------- F 隐藏红线（原汇联页 I4 语义）

test('F1 窗口隐藏：只拆画面不删任务；恢复显示不自动重挂', async () => {
  const ctx = load();
  ctx.sf.globalPlayer.startMagnet(MAG_A, { name: '片名A' });
  await flush();
  assert.ok(ctx.body.querySelector('.huilian-bar'), '前置：起播后应挂载播控条');
  assert.strictEqual(ctx.calls.destroyOverlay.length, 0, '前置：起播只创建 overlay');

  ctx.doc.hidden = true;
  ctx.fireDoc('visibilitychange');
  await flush();
  assert.strictEqual(ctx.calls.destroyOverlay.length, 1, '隐藏应经 bar.destroy() 销毁 overlay');
  assert.deepStrictEqual(ctx.calls.remove, [], '隐藏红线只拆画面，不得删任务');
  assert.ok(ctx.sf.torrentPlayback._test._getAddedBtihs().indexOf(HASH_A) >= 0,
    '隐藏后任务记账仍保留');
  assert.strictEqual(ctx.sf.torrentPlayback.isOpen(), true, '隐藏不关播放层');

  // 恢复显示：旧口径为「拆画面留任务」，不自动重建 overlay/播控条
  ctx.doc.hidden = false;
  ctx.fireDoc('visibilitychange');
  await flush(10);
  assert.strictEqual(ctx.calls.overlay.length, 1, '恢复显示不得自动重建 overlay');
  assert.strictEqual(ctx.body.querySelector('.huilian-bar'), null, '恢复显示不得自动重挂控件条');
  assert.deepStrictEqual(ctx.calls.remove, [], '恢复显示也不得删任务');
});

test('F2 隐藏拆画面后重新起播：新一轮仍可再次触发隐藏拆画面', async () => {
  const ctx = load();
  ctx.sf.globalPlayer.startMagnet(MAG_A, { name: '片名A' });
  await flush();
  ctx.doc.hidden = true;
  ctx.fireDoc('visibilitychange');
  await flush();
  assert.strictEqual(ctx.calls.destroyOverlay.length, 1);

  // 重新起播同一身份：同身份守卫不重下，但 reset() 已复位 hiddenDetached
  ctx.sf.globalPlayer.close();
  await flush();
  ctx.sf.globalPlayer.startMagnet(MAG_A, { name: '片名A' });
  await flush();
  assert.ok(ctx.body.querySelector('.huilian-bar'), '重新起播应重挂控件条');
  ctx.doc.hidden = true;
  ctx.fireDoc('visibilitychange');
  await flush();
  assert.strictEqual(ctx.calls.destroyOverlay.length, 2, '新一轮隐藏应再次拆画面');
});

