'use strict';

/**
 * H3-D：BT 自动换源自愈契约（public/video/torrent-playback.js）。
 * ----------------------------------------------------------------------------
 * 对应计划 docs/superpowers/plans/2026-12-22-bt-full-playback-plan.md §3-H3-D / §4-D。
 *
 * 覆盖矩阵：
 *   A. 配置纯函数：限额归一/边界、开关缺省**关**（评审 P1）、退避序列、触发码子集；
 *   B. 错误码触发 → 自动换源成功恢复（状态行「正在自动换源 (n/m)…」）；
 *   C. 非换源码（TORRSERVER_*）不换源，仍按原路径自动转 qBt；缺省关时同样不换源；
 *   D. route reason（MODE_OFF）不换源，仍自动转 qBt；
 *   E. 次数耗尽 → 明确失败文案（已自动换源次数 + 中文映射），仍有未试候选则保留手动入口；
 *   F. 退避延迟序列 base×2^n 夹 cap；退避中旧 tick 不再覆盖状态行（B3）；
 *   G. 用户中断即时生效：关闭/新起播作废旧自动链调度；
 *   H. 停滞判定纯函数（双条件）：任一侧推进不触发 / 两侧静默满窗触发 /
 *      无播放样本不触发 / seek 抑制窗 / 终态不触发 / 只触发一次；
 *   I. 停滞集成：曾活动后冻结 → 自动换源且旧任务按 C3 删除；
 *   J. 不误触发：正常慢速（持续下行）长跑不换源；
 *   M. H2 采样形态回归：零下载但 time-pos 推进（phaseFf/phase1）不误触发。
 *   K. 不做自动连播：eof 路径不触发换源（静态钉桩 + 既有 F3 行为）；
 *   L. 文案归一：最终失败文案为中文映射，不外带固定英文错误串原文。
 *
 * 运行：node --test tests/h3d-auto-switch.test.js
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, 'public', 'video', p), 'utf8');
const { makeEl } = require('./helpers/huilian-harness');

const HA = 'a'.repeat(40);
const HB = 'b'.repeat(40);
const HC = 'c'.repeat(40);
const HD = 'd'.repeat(40);
const MAG = (h) => 'magnet:?xt=urn:btih:' + h;
const hashOf = (m) => String(m || '').replace(/^magnet:\?xt=urn:btih:/, '');
const flush = async (n) => { for (let i = 0; i < (n || 80); i++) await Promise.resolve(); };
const norm = (v) => JSON.parse(JSON.stringify(v));

/** 可控时钟 + 登记式定时器的 vm 装载器（真实接线 huilian-player-bar + torrent-playback）。 */
function load(opts) {
  opts = opts || {};
  const body = makeEl('body');
  const doc = {
    createElement: (t) => makeEl(t),
    body,
    documentElement: body,
    addEventListener: () => {},
    removeEventListener: () => {},
    hidden: false,
  };
  const clock = { now: 0 };
  const timers = [];
  const intervals = [];
  let seqId = 0;
  const sandbox = {
    console, Promise, Math, JSON, RegExp, String, Number, Object, Array, Error,
    Set, Map, isFinite, document: doc,
    Date: { now: () => clock.now },
    setTimeout: (fn, ms) => { const id = ++seqId; timers.push({ id, fn, ms, dead: false }); return id; },
    clearTimeout: (id) => { const t = timers.find((x) => x.id === id); if (t) t.dead = true; },
    setInterval: (fn, ms) => { const id = ++seqId; intervals.push({ id, fn, ms, dead: false }); return id; },
    clearInterval: (id) => { const t = intervals.find((x) => x.id === id); if (t) t.dead = true; },
    encodeURIComponent, decodeURIComponent,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.addEventListener = () => {};
  sandbox.removeEventListener = () => {};
  vm.createContext(sandbox);

  if (opts.storage) sandbox.localStorage = opts.storage;

  const calls = { add: [], url: [], remove: [], qbt: [], overlay: [] };
  const events = [];
  const player = {
    createOverlay: (o) => { calls.overlay.push(o); return Promise.resolve({ ok: true, data: { playerId: 'mpv-' + calls.overlay.length, overlayId: 'ovl-' + calls.overlay.length } }); },
    destroyOverlay: () => Promise.resolve(true),
    setBounds: () => Promise.resolve(true),
    command: () => Promise.resolve(null),
    getProperty: () => Promise.resolve({ name: 'time-pos', data: null }),
    setProperty: () => Promise.resolve(null),
    seek: () => Promise.resolve(null),
    stopAndClean: () => Promise.resolve(true),
    onEvent: (id, ev, cb) => { const sub = { id, ev, cb }; events.push(sub); return () => {}; },
  };
  const rows = (opts.rows || []).slice();
  const defaultAdd = (m) => ({ ok: true, data: { btih: hashOf(m), taskId: 't-' + hashOf(m), name: '片名', fileIndex: 0 } });
  const stream = {
    route: opts.route || (() => Promise.resolve({ ok: true, data: { decision: 'kernel', reason: 'OK' } })),
    addMagnet: (m) => { calls.add.push(m); return Promise.resolve(opts.addPlan ? opts.addPlan(m) : defaultAdd(m)); },
    getUrl: opts.getUrl || ((btih, idx, o) => { calls.url.push([btih, idx, o]); return Promise.resolve({ ok: true, data: { url: 'http://127.0.0.1:1/stream', taskId: 't1' } }); }),
    list: () => Promise.resolve({ ok: true, data: rows }),
    remove: (btih, del) => { calls.remove.push([btih, del]); return Promise.resolve({ ok: true, data: {} }); },
    prefetch: () => Promise.resolve({ ok: true, data: {} }),
  };
  const download = { addTorrent: (o) => { calls.qbt.push(o); return Promise.resolve({ ok: true, data: {} }); } };
  const stv = Object.assign({ detail: { toast: () => {} }, player, stream, download });
  sandbox.stellaflixVideo = stv;
  sandbox.StellaflixVideo = stv;

  vm.runInContext(read('huilian-player-bar.js'), sandbox, { filename: 'huilian-player-bar.js' });
  vm.runInContext(read('torrent-playback.js'), sandbox, { filename: 'torrent-playback.js' });

  const api = sandbox.StellaflixVideo.torrentPlayback;
  const pendingDelays = () => timers.filter((t) => !t.dead).map((t) => t.ms);
  const fireTimers = () => {
    for (const t of timers) {
      if (t.dead) continue;
      t.dead = true;
      try { t.fn(); } catch (e) {}
    }
  };
  const tick = () => { for (const iv of intervals) if (!iv.dead) iv.fn(); };
  const statusText = () => {
    const el = body.querySelector('.sfv-torrent-status');
    return el ? el.textContent : '';
  };
  const panelTip = () => {
    const el = body.querySelector('.sfv-torrent-panel-tip');
    return el ? el.textContent : '';
  };
  const panelLabels = () => {
    const out = [];
    body.querySelectorAll('.sfv-torrent-btn').forEach((b) => out.push(b.textContent));
    return out;
  };
  return {
    sandbox, body, api, calls, rows, clock, timers, intervals,
    pendingDelays, fireTimers, tick, statusText, panelTip, panelLabels,
  };
}

const cand = (hash, title) => ({ magnet: MAG(hash), infoHash: hash, title: title || hash.slice(0, 4), sizeBytes: 1073741824 });

const storageWith = (obj) => {
  const m = new Map(Object.entries(obj));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
};
// 自动换源开关显式开启（评审 P1：缺省关；需要触发自动链的用例一律显式开）。
const ON = () => storageWith({ 'stellaflix-sfv-auto-switch-v1': '1' });

const addFails = (...hashes) => {
  const map = new Map(hashes.map((h) => [MAG(h), true]));
  return (m) => (map.has(m)
    ? { ok: false, error: 'STREAM_METADATA_TIMEOUT' }
    : { ok: true, data: { btih: hashOf(m), taskId: 't-' + hashOf(m), name: '片名', fileIndex: 0 } });
};

// ---------------------------------------------------------------- A 配置纯函数

test('A1 限额归一：缺省值与边界夹取', () => {
  const T = load().api._test;
  assert.deepStrictEqual(norm(T.clampAutoSwitchLimits(undefined)), norm(T.AUTO_SWITCH_DEFAULT_LIMITS));
  assert.deepStrictEqual(norm(T.clampAutoSwitchLimits({})), norm(T.AUTO_SWITCH_DEFAULT_LIMITS));
  assert.strictEqual(T.AUTO_SWITCH_DEFAULT_LIMITS.maxAttempts, 2, '默认保守：最多自动换 2 条');
  const c = T.clampAutoSwitchLimits({ maxAttempts: 99, backoffBaseMs: -5, backoffMaxMs: 1, stallWindowMs: 1 });
  assert.strictEqual(c.maxAttempts, 5, 'maxAttempts 夹到上限 5');
  assert.strictEqual(c.backoffBaseMs, 0, 'backoffBase 夹到下限 0');
  assert.strictEqual(c.backoffMaxMs, 1, 'backoffMax < base 时保持原值（≥base）');
  assert.strictEqual(c.stallWindowMs, 10000, 'stallWindow 夹到下限 10s');
  const c2 = T.clampAutoSwitchLimits({ backoffBaseMs: 5000, backoffMaxMs: 1 });
  assert.strictEqual(c2.backoffMaxMs, 5000, 'cap 不得小于 base');
});

test('A2 开关与限额读取：缺省关（评审 P1）；显式 1/true 开、0/false 关；JSON 非法回默认', () => {
  const def = load({ storage: storageWith({}) }).api._test;
  assert.strictEqual(def.readAutoSwitchToggle(), false, '缺省应关（标定完成前不默认开启）');
  const none = load().api._test;
  assert.strictEqual(none.readAutoSwitchToggle(), false, '无 localStorage 亦应关');
  const on = load({ storage: ON() }).api._test;
  assert.strictEqual(on.readAutoSwitchToggle(), true, '显式 1 应开');
  const onTrue = load({ storage: storageWith({ 'stellaflix-sfv-auto-switch-v1': 'TRUE' }) }).api._test;
  assert.strictEqual(onTrue.readAutoSwitchToggle(), true, '大小写归一后 true 应开');
  const off = load({ storage: storageWith({ 'stellaflix-sfv-auto-switch-v1': '0' }) }).api._test;
  assert.strictEqual(off.readAutoSwitchToggle(), false);
  const offWord = load({ storage: storageWith({ 'stellaflix-sfv-auto-switch-v1': 'false' }) }).api._test;
  assert.strictEqual(offWord.readAutoSwitchToggle(), false);
  const bad = load({ storage: storageWith({ 'stellaflix-sfv-auto-switch-limits-v1': '{oops' }) }).api._test;
  assert.deepStrictEqual(norm(bad.readAutoSwitchLimits()), norm(bad.AUTO_SWITCH_DEFAULT_LIMITS));
  const custom = load({ storage: storageWith({ 'stellaflix-sfv-auto-switch-limits-v1': '{"maxAttempts":3,"stallWindowMs":15000}' }) }).api._test;
  assert.strictEqual(custom.readAutoSwitchLimits().maxAttempts, 3);
  assert.strictEqual(custom.readAutoSwitchLimits().stallWindowMs, 15000);
});

test('A3 退避序列 base×2^n 夹 cap；触发码为回落清单子集', () => {
  const T = load().api._test;
  const lim = { backoffBaseMs: 50, backoffMaxMs: 200, maxAttempts: 5, stallWindowMs: 30000 };
  assert.deepStrictEqual([0, 1, 2, 3].map((i) => T.autoSwitchBackoffMs(i, lim)), [50, 100, 200, 200]);
  assert.strictEqual(T.autoSwitchBackoffMs(0, { backoffBaseMs: 0 }), 0, 'base=0 无退避');
  assert.ok(T.FALLBACK_ERROR_CODES.indexOf('STREAM_STALLED') >= 0);
  assert.deepStrictEqual(norm(T.AUTO_SWITCH_ERROR_CODES), ['STREAM_METADATA_TIMEOUT', 'STREAM_STALLED']);
  assert.ok(T.AUTO_SWITCH_ERROR_CODES.every((c) => T.FALLBACK_ERROR_CODES.indexOf(c) >= 0), '必须是回落清单子集');
  assert.strictEqual(T.isAutoSwitchErrorCode('TORRSERVER_TIMEOUT'), false, '内核性码不参与换源');
  assert.strictEqual(T.isAutoSwitchErrorCode('MODE_OFF'), false, 'route reason 不参与换源');
});

// ---------------------------------------------------------------- B 错误码触发换源

test('B1 addMagnet 命中 STREAM_METADATA_TIMEOUT → 自动换源并恢复播放', async () => {
  const ctx = load({
    storage: ON(),
    addPlan: addFails(HA),
    rows: [{ btih: HA, name: 'A', state: 'streaming', progress: 0.1, dlRate: 1 }],
  });
  ctx.api.start({ candidate: cand(HA, 'A'), candidates: [cand(HA, 'A'), cand(HB, 'B')] });
  await flush();
  assert.deepStrictEqual(ctx.calls.add, [MAG(HA)], '首次只尝试 A');
  assert.ok(ctx.statusText().indexOf('正在自动换源 (1/2)') === 0, '应展示「正在自动换源 (1/2)…」，实际：' + ctx.statusText());
  assert.deepStrictEqual(ctx.pendingDelays(), [2000], '默认退避 2s');
  ctx.fireTimers();
  await flush();
  assert.deepStrictEqual(ctx.calls.add, [MAG(HA), MAG(HB)], '退避后应自动换到 B');
  assert.strictEqual(ctx.calls.overlay.length, 1, 'B 成功挂上播控条（A 未起播，此为首次成功起播）');
  assert.strictEqual(ctx.panelTip(), '', '成功恢复后不应残留失败面板');
  assert.strictEqual(ctx.api._test._getAutoAttempt(), 1, '自动换源计数应为 1');
});

test('B2 getUrl 命中 STREAM_STALLED 同样触发自动换源', async () => {
  const ctx = load({
    storage: ON(),
    getUrl: (btih) => (btih === HA
      ? Promise.resolve({ ok: false, error: 'STREAM_STALLED' })
      : Promise.resolve({ ok: true, data: { url: 'http://127.0.0.1:1/stream', taskId: 't2' } })),
  });
  ctx.api.start({ candidate: cand(HA, 'A'), candidates: [cand(HA, 'A'), cand(HB, 'B')] });
  await flush();
  assert.ok(ctx.statusText().indexOf('正在自动换源 (1/2)') === 0, ctx.statusText());
  ctx.fireTimers();
  await flush();
  assert.deepStrictEqual(ctx.calls.add, [MAG(HA), MAG(HB)]);
});

test('B3 退避等待中旧 tick 不再覆盖状态行（P2）', async () => {
  const ctx = load({
    storage: ON(),
    rows: [{ btih: HA, name: 'A', state: 'streaming', progress: 0.1, dlRate: 1 }],
  });
  ctx.api.start({ candidate: cand(HA, 'A'), candidates: [cand(HA, 'A'), cand(HB, 'B')] });
  await flush();
  assert.strictEqual(ctx.calls.overlay.length, 1, 'A 已起播');

  ctx.clock.now += 10000;
  ctx.rows[0].progress = 0.2;
  ctx.tick();
  await flush();
  ctx.clock.now += 29000;
  ctx.rows[0].dlRate = 0;
  ctx.tick();
  await flush();
  ctx.clock.now += 1000;
  ctx.tick();
  await flush();
  assert.ok(ctx.statusText().indexOf('正在自动换源 (1/2)') === 0, '应已进入退避：' + ctx.statusText());
  assert.deepStrictEqual(ctx.pendingDelays(), [2000]);

  // 退避窗内旧候选快照再次 tick：状态行不得被改回任务状态文案。
  ctx.clock.now += 2000;
  ctx.tick();
  await flush();
  assert.ok(ctx.statusText().indexOf('正在自动换源 (1/2)') === 0, '退避中旧 tick 不得覆盖状态行：' + ctx.statusText());
  assert.deepStrictEqual(ctx.pendingDelays(), [2000], '调度不得重复');

  ctx.fireTimers();
  await flush();
  assert.deepStrictEqual(ctx.calls.add, [MAG(HA), MAG(HB)], '退避后仍只换一次');
});

// ---------------------------------------------------------------- C/D 非换源码与 route reason

test('C1 内核性码 TORRSERVER_TIMEOUT 不换源，仍按原路径自动转 qBt', async () => {
  const ctx = load({
    addPlan: (m) => (m === MAG(HA)
      ? { ok: false, error: 'TORRSERVER_TIMEOUT' }
      : { ok: true, data: { btih: hashOf(m), taskId: 't-' + hashOf(m), name: '片名', fileIndex: 0 } }),
  });
  ctx.api.start({ candidate: cand(HA, 'A'), candidates: [cand(HA, 'A'), cand(HB, 'B')] });
  await flush();
  assert.deepStrictEqual(ctx.calls.add, [MAG(HA)], '不得换到 B');
  assert.deepStrictEqual(ctx.calls.qbt.map((o) => o.url), [MAG(HA)], '应自动转完整下载');
  assert.strictEqual(ctx.panelTip(), '', '走自动转下载，不弹换源失败面板');
  assert.strictEqual(ctx.api.isOpen(), false, '转完整下载后播放层按既有语义关闭');
});

test('D1 route reason MODE_OFF 不换源（全局策略拒绝），仍自动转 qBt', async () => {
  const ctx = load({
    route: () => Promise.resolve({ ok: true, data: { decision: 'qbt', reason: 'MODE_OFF' } }),
  });
  ctx.api.start({ candidate: cand(HA, 'A'), candidates: [cand(HA, 'A'), cand(HB, 'B')] });
  await flush();
  assert.deepStrictEqual(ctx.calls.add, [], 'route 即被拒，不入队任何源');
  assert.deepStrictEqual(ctx.calls.qbt.map((o) => o.url), [MAG(HA)]);
});

test('C2 开关关闭 / 次数为 0：换源码也不自动换源，保持既有自动转 qBt', async () => {
  const off = load({
    storage: storageWith({ 'stellaflix-sfv-auto-switch-v1': '0' }),
    addPlan: addFails(HA),
  });
  off.api.start({ candidate: cand(HA, 'A'), candidates: [cand(HA, 'A'), cand(HB, 'B')] });
  await flush();
  assert.deepStrictEqual(off.calls.add, [MAG(HA)]);
  assert.deepStrictEqual(off.calls.qbt.map((o) => o.url), [MAG(HA)], '关闭后应回落自动转 qBt');
  assert.deepStrictEqual(off.pendingDelays(), [], '不应存在自动换源调度');

  const zero = load({
    storage: storageWith({ 'stellaflix-sfv-auto-switch-limits-v1': '{"maxAttempts":0}' }),
    addPlan: addFails(HA),
  });
  zero.api.start({ candidate: cand(HA, 'A'), candidates: [cand(HA, 'A'), cand(HB, 'B')] });
  await flush();
  assert.deepStrictEqual(zero.calls.qbt.map((o) => o.url), [MAG(HA)]);
});

test('C3 缺省开关为关：错误码命中也不自动换源，仍自动转 qBt（评审 P1）', async () => {
  const def = load({ addPlan: addFails(HA) });   // 不给任何 storage
  def.api.start({ candidate: cand(HA, 'A'), candidates: [cand(HA, 'A'), cand(HB, 'B')] });
  await flush();
  assert.deepStrictEqual(def.calls.add, [MAG(HA)]);
  assert.deepStrictEqual(def.calls.qbt.map((o) => o.url), [MAG(HA)], '应回落自动转 qBt');
  assert.deepStrictEqual(def.pendingDelays(), [], '缺省不得存在自动换源调度');
  assert.strictEqual(def.api.isOpen(), false, '转完整下载后播放层按既有语义关闭');
});

// ---------------------------------------------------------------- E 次数耗尽

test('E1 次数耗尽：明确失败文案（已换 n 次 + 中文映射），保留手动入口', async () => {
  const ctx = load({
    storage: storageWith({
      'stellaflix-sfv-auto-switch-v1': '1',
      'stellaflix-sfv-auto-switch-limits-v1': '{"maxAttempts":1}',
    }),
    addPlan: addFails(HA, HB),
  });
  ctx.api.start({ candidate: cand(HA, 'A'), candidates: [cand(HA, 'A'), cand(HB, 'B'), cand(HC, 'C')] });
  await flush();
  ctx.fireTimers();          // A → B（1/1）
  await flush();
  assert.deepStrictEqual(ctx.calls.add, [MAG(HA), MAG(HB)], '应恰好自动换 1 次');
  assert.ok(ctx.panelTip().indexOf('自动换源 1 次后仍失败') === 0, '实际文案：' + ctx.panelTip());
  assert.ok(ctx.panelTip().indexOf('种子元数据获取超时') > 0, '必须含中文映射原因：' + ctx.panelTip());
  assert.ok(ctx.panelTip().indexOf('STREAM_') < 0, '不得外带固定英文错误串');
  const labels = ctx.panelLabels();
  assert.ok(labels.indexOf('换源重试') >= 0, '仍有未试候选 C，应保留手动换源：' + labels.join('/'));
  assert.ok(labels.indexOf('转完整下载') >= 0);
  assert.ok(labels.indexOf('关闭') >= 0);
  assert.strictEqual(ctx.statusText(), '起播失败');
  assert.strictEqual(ctx.api._test._getAutoAttempt(), 1);
});

test('E2 候选池耗尽：自动重试不再发生且不再出现「换源重试」（口径更正）', async () => {
  const ctx = load({
    storage: storageWith({
      'stellaflix-sfv-auto-switch-v1': '1',
      'stellaflix-sfv-auto-switch-limits-v1': '{"maxAttempts":2}',
    }),
    addPlan: addFails(HA, HB, HC),
  });
  ctx.api.start({ candidate: cand(HA, 'A'), candidates: [cand(HA, 'A'), cand(HB, 'B'), cand(HC, 'C')] });
  await flush();
  ctx.fireTimers();          // A → B（1/2）
  await flush();
  ctx.fireTimers();          // B → C（2/2）
  await flush();
  assert.deepStrictEqual(ctx.calls.add, [MAG(HA), MAG(HB), MAG(HC)], '应恰好自动换 2 次');
  assert.ok(ctx.panelTip().indexOf('自动换源 2 次后仍失败') === 0, '实际文案：' + ctx.panelTip());
  const labels = ctx.panelLabels();
  assert.ok(labels.indexOf('换源重试') < 0, '候选池已耗尽，不应再出现手动换源：' + labels.join('/'));
  assert.deepStrictEqual(labels, ['转完整下载', '关闭']);
});

// ---------------------------------------------------------------- F 退避序列

test('F1 连续换源按 base×2^n 夹 cap 退避', async () => {
  const ctx = load({
    storage: storageWith({
      'stellaflix-sfv-auto-switch-v1': '1',
      'stellaflix-sfv-auto-switch-limits-v1': '{"maxAttempts":3,"backoffBaseMs":50,"backoffMaxMs":200}',
    }),
    addPlan: addFails(HA, HB, HC),
  });
  ctx.api.start({ candidate: cand(HA, 'A'), candidates: [cand(HA, 'A'), cand(HB, 'B'), cand(HC, 'C'), cand(HD, 'D')] });
  await flush();
  assert.deepStrictEqual(ctx.pendingDelays(), [50]);
  ctx.fireTimers();
  await flush();
  assert.deepStrictEqual(ctx.pendingDelays(), [100], '第二次退避 ×2');
  ctx.fireTimers();
  await flush();
  assert.deepStrictEqual(ctx.pendingDelays(), [200], '第三次夹到 cap');
  ctx.fireTimers();
  await flush();
  assert.deepStrictEqual(ctx.calls.add, [MAG(HA), MAG(HB), MAG(HC), MAG(HD)], '三次换源后 D 成功');
  assert.deepStrictEqual(ctx.pendingDelays(), []);
});

// ---------------------------------------------------------------- G 用户中断即时生效

test('G1 退避等待中用户关闭：旧调度立即作废，不再自动换源', async () => {
  const ctx = load({ storage: ON(), addPlan: addFails(HA) });
  ctx.api.start({ candidate: cand(HA, 'A'), candidates: [cand(HA, 'A'), cand(HB, 'B')] });
  await flush();
  assert.deepStrictEqual(ctx.pendingDelays(), [2000]);
  ctx.api.close();
  ctx.fireTimers();
  await flush();
  assert.deepStrictEqual(ctx.calls.add, [MAG(HA)], '关闭后不得再入队 B');
  assert.strictEqual(ctx.api.isOpen(), false);
});

test('G2 退避等待中新起播另一候选：旧自动链代次失效', async () => {
  const ctx = load({ storage: ON(), addPlan: addFails(HA) });
  ctx.api.start({ candidate: cand(HA, 'A'), candidates: [cand(HA, 'A'), cand(HB, 'B'), cand(HC, 'C')] });
  await flush();
  assert.deepStrictEqual(ctx.pendingDelays(), [2000]);
  ctx.api.start({ candidate: cand(HC, 'C'), candidates: [cand(HA, 'A'), cand(HB, 'B'), cand(HC, 'C')] });
  await flush();
  ctx.fireTimers();
  await flush();
  assert.deepStrictEqual(ctx.calls.add, [MAG(HA), MAG(HC)], '旧调度不得把 B 拉进来');
  assert.strictEqual(ctx.api.currentBtih(), HC);
});

// ---------------------------------------------------------------- H 停滞判定纯函数边界

test('H1 停滞判定（双条件）：任一侧推进即不触发；两侧静默满窗才触发；只触发一次', () => {
  const T = load().api._test;
  const win = 30000;
  let snap = null;
  let out = T.evaluateStallTick(snap, { state: 'meta', progress: 0, dlRate: 0 }, 0, win, { pos: 0, dur: 100 });
  assert.strictEqual(out.triggered, false);
  assert.strictEqual(out.snap.armed, false, '元数据静默期不得武装下载计时');

  out = T.evaluateStallTick(out.snap, { state: 'streaming', progress: 0.01, dlRate: 1 }, 1000, win, { pos: 10, dur: 100 });
  assert.strictEqual(out.snap.armed, true, '出现下载活动即武装');
  assert.strictEqual(out.snap.playArmed, true, '出现播放样本即武装');
  snap = out.snap;

  // 下载静默但播放推进（H2 phaseFf/phase1 形态）→ 不触发。
  out = T.evaluateStallTick(snap, { state: 'streaming', progress: 0.01, dlRate: 0 }, 1000 + win - 1, win, { pos: 12, dur: 100 });
  assert.strictEqual(out.triggered, false, '仅下载静默、播放推进不得触发');
  assert.strictEqual(out.snap.lastActivityAt, 1000, '下载静默时不得刷新下载活动时点');
  assert.strictEqual(out.snap.lastPlayActivityAt, 1000 + win - 1, '播放推进应刷新播放活动时点');
  snap = out.snap;

  // 播放也冻结：先验证播放侧窗口边界，再双条件触发。
  out = T.evaluateStallTick(snap, { state: 'streaming', progress: 0.01, dlRate: 0 }, 1000 + win * 2 - 2, win, { pos: 12, dur: 100 });
  assert.strictEqual(out.triggered, false, '播放静默尚差 1ms 不满窗');
  out = T.evaluateStallTick(out.snap, { state: 'streaming', progress: 0.01, dlRate: 0 }, 1000 + win * 2 - 1, win, { pos: 12, dur: 100 });
  assert.strictEqual(out.triggered, true, '下载与播放均静默满窗应触发');
  out = T.evaluateStallTick(out.snap, { state: 'streaming', progress: 0.01, dlRate: 0 }, 1000 + win * 5, win, { pos: 12, dur: 100 });
  assert.strictEqual(out.triggered, false, '同一条停滞只触发一次');
});

test('H1b 无播放位置样本：永不凭下载单侧信号触发（不引入新的误伤面）', () => {
  const T = load().api._test;
  const win = 30000;
  let out = T.evaluateStallTick(null, { state: 'streaming', progress: 0.1, dlRate: 1 }, 0, win, null);
  for (let i = 1; i <= 5; i++) {
    out = T.evaluateStallTick(out.snap, { state: 'streaming', progress: 0.1, dlRate: 0 }, i * win, win, null);
    assert.strictEqual(out.triggered, false, '缺播放证据时第 ' + i + ' 窗不得触发');
  }
  assert.strictEqual(out.snap.playArmed, false);
});

test('H2 停滞判定：持续下行不触发；进度/播放持续推进不触发；终态不触发', () => {
  const T = load().api._test;
  const win = 30000;
  let out = T.evaluateStallTick(null, { state: 'streaming', progress: 0, dlRate: 0.5 }, 0, win, { pos: 10, dur: 100 });
  assert.strictEqual(out.snap.armed, true);
  assert.strictEqual(out.snap.playArmed, true);
  for (let i = 1; i <= 10; i++) {
    out = T.evaluateStallTick(out.snap, { state: 'streaming', progress: 0, dlRate: 0.5 }, i * win, win, { pos: 10, dur: 100 });
    assert.strictEqual(out.triggered, false, '涓流下载也是活动，第 ' + i + ' 窗不得误判');
  }
  let snap2 = T.evaluateStallTick(null, { state: 'streaming', progress: 0, dlRate: 1 }, 0, win, { pos: 0, dur: 100 }).snap;
  for (let i = 1; i <= 5; i++) {
    const o = T.evaluateStallTick(snap2, { state: 'streaming', progress: i * 0.05, dlRate: 0 }, i * 5000, win, { pos: i * 2, dur: 100 });
    assert.strictEqual(o.triggered, false, '进度与播放持续推进不得触发');
    snap2 = o.snap;
  }
  const done = T.evaluateStallTick(snap2, { state: 'finished', progress: 1, dlRate: 0 }, 10 * win, win, { pos: 100, dur: 100 });
  assert.strictEqual(done.triggered, false);
  assert.strictEqual(done.snap.done, true, '已完成态不再判停滞');
  const cached = T.evaluateStallTick(null, { state: 'cached', progress: 1, dlRate: 0 }, 0, win, null);
  assert.strictEqual(cached.snap.done, true);
});

// ---------------------------------------------------------------- I/J 停滞集成

test('I1 曾活动后冻结（下载+播放双侧）→ 自动换源，旧任务按 C3 边看边删移除', async () => {
  const ctx = load({
    storage: ON(),
    rows: [{ btih: HA, name: 'A', state: 'streaming', progress: 0.1, dlRate: 1 }],
  });
  ctx.api.start({ candidate: cand(HA, 'A'), candidates: [cand(HA, 'A'), cand(HB, 'B')] });
  await flush();
  assert.strictEqual(ctx.calls.add.length, 1);
  assert.strictEqual(ctx.calls.overlay.length, 1, 'A 已成功起播');

  ctx.clock.now += 10000;
  ctx.rows[0].progress = 0.2;             // 仍有进展 → 重置计时
  ctx.tick();
  await flush();

  ctx.clock.now += 29000;
  ctx.rows[0].progress = 0.2;             // 冻结
  ctx.rows[0].dlRate = 0;
  ctx.tick();
  await flush();
  assert.deepStrictEqual(ctx.pendingDelays(), [], '窗口未到不得调度');

  ctx.clock.now += 1000;
  ctx.tick();
  await flush();
  assert.deepStrictEqual(ctx.pendingDelays(), [2000], '到达 30s 停滞窗口应调度自动换源');
  assert.ok(ctx.statusText().indexOf('正在自动换源 (1/2)') === 0, ctx.statusText());

  ctx.fireTimers();
  await flush();
  assert.deepStrictEqual(ctx.calls.add, [MAG(HA), MAG(HB)], '应自动换到 B');
  assert.deepStrictEqual(ctx.calls.remove, [[HA, true]], '换源删除沿用 C3：remove(A, deleteFiles=true)');
  assert.strictEqual(ctx.calls.overlay.length, 2, 'B 已起播');
});

test('J1 不误触发：正常慢速长跑（持续涓流）不换源', async () => {
  const ctx = load({
    storage: ON(),
    rows: [{ btih: HA, name: 'A', state: 'streaming', progress: 0.1, dlRate: 0.05 }],
  });
  ctx.api.start({ candidate: cand(HA, 'A'), candidates: [cand(HA, 'A'), cand(HB, 'B')] });
  await flush();
  for (let i = 0; i < 60; i++) {          // 模拟 10 分钟（每步 10s）
    ctx.clock.now += 10000;
    ctx.tick();
    await flush();
  }
  assert.deepStrictEqual(ctx.calls.add, [MAG(HA)], '涓流下载不得触发换源');
  assert.deepStrictEqual(ctx.pendingDelays(), []);
  assert.strictEqual(ctx.calls.overlay.length, 1);
});

// ---------------------------------------------------------------- M H2 采样形态回归（P1）

test('M1 H2 采样形态：零下载但 time-pos 持续推进不得误触发（phaseFf/phase1）', async () => {
  const ctx = load({
    storage: ON(),
    rows: [{ btih: HA, name: 'A', state: 'streaming', progress: 0.5, dlRate: 0 }],
  });
  ctx.api.start({ candidate: cand(HA, 'A'), candidates: [cand(HA, 'A'), cand(HB, 'B')] });
  await flush();
  assert.strictEqual(ctx.calls.overlay.length, 1, 'A 已起播');
  const seek = ctx.body.querySelector('#huilian-seek');
  assert.ok(seek, '播控条应已挂载 seek 控件');

  let pos = 0;
  for (let i = 0; i < 40; i++) {          // ~80s：每步 2s，远超 30s 停滞窗
    ctx.clock.now += 2000;
    pos += 2;                             // 播放持续前进（H2 phaseFf：~62s dlRate=0）
    seek.value = String(pos);
    ctx.tick();
    await flush();
  }
  assert.deepStrictEqual(ctx.calls.add, [MAG(HA)], '下载零进展但播放推进时不得换源');
  assert.deepStrictEqual(ctx.pendingDelays(), [], '不得调度自动换源');
  assert.strictEqual(ctx.calls.overlay.length, 1);
});

test('M2 下载停滞 + 播放停滞 → 触发（双条件成立）', () => {
  const T = load().api._test;
  const win = 30000;
  let out = T.evaluateStallTick(null, { state: 'streaming', progress: 0.2, dlRate: 1 }, 0, win, { pos: 30, dur: 600 });
  assert.strictEqual(out.snap.armed, true);
  assert.strictEqual(out.snap.playArmed, true);
  out = T.evaluateStallTick(out.snap, { state: 'streaming', progress: 0.2, dlRate: 0 }, win - 1, win, { pos: 30, dur: 600 });
  assert.strictEqual(out.triggered, false, '窗口内不触发');
  out = T.evaluateStallTick(out.snap, { state: 'streaming', progress: 0.2, dlRate: 0 }, win, win, { pos: 30, dur: 600 });
  assert.strictEqual(out.triggered, true, '双侧静默满窗应触发');
});

test('M3 seek 抑制窗：位置回跳后 8s 内不触发，出窗后恢复判定', () => {
  const T = load().api._test;
  const win = 30000;
  assert.strictEqual(T.STALL_SEEK_JUMP_SEC, 5, '2s 轮询下区分真实跳转的阈值');
  assert.strictEqual(T.STALL_SEEK_SUPPRESS_MS, 8000, 'H2 seek 恢复实测 1.2–2.83s，取 8s 量级');
  const row = { state: 'streaming', progress: 0.2, dlRate: 0 };
  let out = T.evaluateStallTick(null, { state: 'streaming', progress: 0.2, dlRate: 1 }, 0, win, { pos: 100, dur: 600 });
  out = T.evaluateStallTick(out.snap, row, win - 1, win, { pos: 100, dur: 600 });
  assert.strictEqual(out.triggered, false, 'seek 前窗口未到');
  // 在即将触发的时刻回跳 60s（seek back）：进抑制窗并重置播放基线。
  out = T.evaluateStallTick(out.snap, row, win + 1, win, { pos: 40, dur: 600 });
  assert.strictEqual(out.triggered, false, 'seek 当次不得触发');
  assert.strictEqual(out.snap.suppressUntil, win + 1 + 8000);
  out = T.evaluateStallTick(out.snap, row, win + 2, win, { pos: 40, dur: 600 });
  assert.strictEqual(out.triggered, false, '抑制窗内不得触发');
  out = T.evaluateStallTick(out.snap, row, win + 8000, win, { pos: 40, dur: 600 });
  assert.strictEqual(out.triggered, false, '抑制窗边界内（< suppressUntil）仍不得触发');
  out = T.evaluateStallTick(out.snap, row, win + 8001, win, { pos: 40, dur: 600 });
  assert.strictEqual(out.triggered, true, '出抑制窗且双条件仍成立才触发');
});

// ---------------------------------------------------------------- K/L 不连播与文案

test('K1 不做自动连播：eof 路径不含自动换源（静态钉桩）', () => {
  const src = read('torrent-playback.js');
  const endIdx = src.indexOf('onEnded:');
  assert.ok(endIdx > 0, '应存在 eof 回调');
  const seg = src.slice(endIdx, src.indexOf('onError:', endIdx));
  assert.ok(seg.indexOf('autoSwitch') < 0 && seg.indexOf('pickNextCandidate') < 0,
    'eof 分支不得引入换源调用（不自动连播）');
  assert.ok(src.indexOf("=== 'eof') forgetBtih(startSpec.btih)") > 0, 'eof 销账语义不变');
});

test('L1 最终失败文案为中文映射且不泄漏原始串/内部信息', () => {
  const ctx = load({
    storage: storageWith({
      'stellaflix-sfv-auto-switch-v1': '1',
      'stellaflix-sfv-auto-switch-limits-v1': '{"maxAttempts":1}',
    }),
    addPlan: (m) => ({ ok: false, error: 'STREAM_METADATA_TIMEOUT' }),
    getUrl: () => Promise.resolve({ ok: false, error: 'STREAM_METADATA_TIMEOUT' }),
  });
  ctx.api.start({ candidate: cand(HA, 'A'), candidates: [cand(HA, 'A'), cand(HB, 'B')] });
  return flush().then(() => {
    ctx.fireTimers();
    return flush();
  }).then(() => {
    const tip = ctx.panelTip();
    assert.ok(tip.indexOf('自动换源 1 次后仍失败：种子元数据获取超时') === 0, '实际：' + tip);
    assert.ok(tip.indexOf('STREAM_METADATA_TIMEOUT') < 0, '不得外带固定码原文');
    assert.ok(tip.indexOf('http') < 0 && tip.indexOf('127.0.0.1') < 0, '不得外带网络细节');
  });
});
