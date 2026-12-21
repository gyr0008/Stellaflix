'use strict';

/**
 * G1 实测缺陷回归：eof 后播放层自动收起 + close 返回值契约。
 * ----------------------------------------------------------------------------
 * 来源：九期 G1 本地 swarm 端到端实测（docs/superpowers/plans/2026-12-21-bt-live-g1-findings.md）。
 *
 * 缺陷②（eof 残留）：流式任务正常播毕后，内核任务与磁盘已清空，但 mpv player/overlay
 *   与控件条仍存活（G0 run8 final 快照 players 非空、overlay visible=true）。
 *   根因：huilian-player-bar.handleEnded 的 eof 分支只调 deleteStreamTask()，从未拆播放层。
 *   修复：删除落地后接管 api.destroy()（幂等），确保「任务删除 → 画面/进程收起」时序确定。
 *
 * 缺陷③（close 语义）：torrentPlayback.close() 无返回值，globalPlayer.close() 随之回
 *   undefined；调用方按布尔判定会把「已受理关闭」误报为 NOOP（G0 run7「CLOSE NOOP」口径）。
 *   修复：close 回 true（已受理）；委托层缺席时 globalPlayer.close() 仍回 false。
 *
 * 手法：node:test + node:vm + 假 DOM/假桥，真实加载 huilian-player-bar /
 * torrent-playback / global-player（非 mock）。不触网、不起子进程。
 * 运行：node --test tests/g1-lifecycle-regression.test.js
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
const flush = async (n) => { for (let i = 0; i < (n || 60); i++) await Promise.resolve(); };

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
    clearInterval: () => {},
    requestAnimationFrame: (fn) => { try { fn(); } catch (e) {} },
    encodeURIComponent, decodeURIComponent,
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
  const stv = Object.assign({}, {
    detail: { toast: () => {} },
    player, stream, download,
  }, opts.sfvOverride || {});
  sandbox.stellaflixVideo = stv;
  sandbox.StellaflixVideo = stv;

  vm.runInContext(read('huilian-player-bar.js'), sandbox, { filename: 'huilian-player-bar.js' });
  vm.runInContext(read('torrent-playback.js'), sandbox, { filename: 'torrent-playback.js' });
  if (!opts.skipGlobal) vm.runInContext(read('global-player.js'), sandbox, { filename: 'global-player.js' });

  return {
    sf: sandbox.StellaflixVideo, doc, body, timers, calls, events,
    torrentPlayback: sandbox.StellaflixVideo.torrentPlayback,
    fireEvent: (name, payload) => {
      events.filter((e) => e.ev === name).forEach((e) => e.cb(payload));
    },
  };
}

// ===========================================================================
//  一、close 返回值契约（缺陷③）
// ===========================================================================

test('G1-close：已受理关闭必须回 true（否则调用方误判 NOOP）', async () => {
  const ctx = load();
  // 无活跃任务时也属「已受理」：委托层存在即执行了回收流程。
  assert.strictEqual(ctx.sf.globalPlayer.close(), true);
  await flush();
  assert.deepStrictEqual(norm(ctx.calls.remove), [], '无入队任务不得产生删除调用');

  ctx.sf.globalPlayer.startMagnet(MAG_A, { name: '片名A' });
  await flush();
  assert.strictEqual(ctx.sf.globalPlayer.currentBtih(), HASH_A);
  assert.strictEqual(ctx.sf.globalPlayer.close(), true, '关闭受理必须为真');
  await flush();
  assert.deepStrictEqual(norm(ctx.calls.remove), [[HASH_A, true]]);
});

test('G1-close：委托层缺席时 globalPlayer.close() 安全回 false', async () => {
  const ctx = load({ skipGlobal: false, sfvOverride: { torrentPlayback: undefined } });
  delete ctx.sf.torrentPlayback;
  assert.strictEqual(ctx.sf.globalPlayer.close(), false);
  assert.strictEqual(ctx.sf.globalPlayer.currentBtih(), '');
});

// ===========================================================================
//  二、eof 后播放层自动收起（缺陷②）
// ===========================================================================

test('G1-eof：流式任务播毕自动删任务+文件，并拆除 bar/overlay（不留残帧/进程）', async () => {
  const ctx = load();
  ctx.sf.globalPlayer.startMagnet(MAG_A, { name: '片名A' });
  await flush();
  assert.ok(ctx.body.querySelector('.huilian-bar'), '起播后应有控件条');
  assert.strictEqual(ctx.calls.destroyOverlay.length, 0, '起播阶段不得销毁 overlay');

  ctx.fireEvent('end-file', { reason: 'eof' });
  await flush();

  assert.deepStrictEqual(norm(ctx.calls.remove), [[HASH_A, true]], 'eof 应删任务+文件');
  assert.deepStrictEqual(norm(ctx.calls.destroyOverlay), ['mpv-1'], 'eof 删除落地后必须销毁 overlay');
  assert.strictEqual(ctx.body.querySelectorAll('.huilian-bar').length, 0, 'eof 后控件条应收起');
  assert.strictEqual(ctx.body.querySelector('.sfv-torrent-layer'), null, 'eof 后整个播放层应拆除');
  assert.strictEqual(ctx.sf.torrentPlayback.isOpen(), false, 'eof 自动收起后全局层应关闭');
});

test('G1-eof：非正常结束（error）不自动删、不拆画面，只给面板', async () => {
  const ctx = load();
  ctx.sf.globalPlayer.startMagnet(MAG_A, { name: '片名A' });
  await flush();

  ctx.fireEvent('end-file', { reason: 'error' });
  await flush();

  assert.deepStrictEqual(norm(ctx.calls.remove), [], '非 eof 不得自动删任务');
  assert.deepStrictEqual(norm(ctx.calls.destroyOverlay), [], '非 eof 不得销毁 overlay');
  assert.ok(ctx.body.querySelector('.huilian-done-panel'), '非正常结束应展示「播放已结束」面板');
  assert.ok(ctx.body.querySelector('.huilian-bar'), '非正常结束保留控件条待用户决策');
});

test('G1-eof：删除失败也要收起播放层（不留悬空画面）', async () => {
  const ctx = load();
  const origRemove = ctx.sf.stream.remove;
  ctx.sf.stream.remove = (btih, del) => { ctx.calls.remove.push([btih, del]); return Promise.resolve({ ok: false, error: 'STREAM_CLEANUP_FAILED' }); };
  try {
    ctx.sf.globalPlayer.startMagnet(MAG_A, { name: '片名A' });
    await flush();
    ctx.fireEvent('end-file', { reason: 'eof' });
    await flush();
    assert.deepStrictEqual(norm(ctx.calls.destroyOverlay), ['mpv-1'], '删除失败亦须拆播放层');
    assert.strictEqual(ctx.body.querySelectorAll('.huilian-bar').length, 0);
    assert.strictEqual(ctx.sf.torrentPlayback.isOpen(), false, '删除失败仍应收起整个播放层');
  } finally {
    ctx.sf.stream.remove = origRemove;
  }
});
