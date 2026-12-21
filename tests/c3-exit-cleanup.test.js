'use strict';

/**
 * 八期 C3：退出清理（main.js before-quit → ipc-video.shutdownStreamRuntime）契约测。
 * ----------------------------------------------------------------------------
 * 覆盖（计划 §0.8 / C0 §9「退出即删」）：
 *   - 已装配运行时：停内核后经引擎删除通道与 store.remove(deleteFiles=true) 双通道清理；
 *     （G3 起引擎 client.remove 提前到停内核之前，见 tests/g3-leftover-cleanup.test.js）
 *   - 未装配运行时：静默跳过（内核此时必未启动）；
 *   - 容错：内核 stop 抛错、store 缺失、单个 remove 失败都不阻断其余清理；
 *   - 静态：main.js before-quit 确实调用 shutdownStreamRuntime。
 *
 * 手法：vm 载入 desktop/ipc-video.js 源码 + stub 依赖（同 stream-kernel-ipc.test.js）。
 * 运行：node --test tests/c3-exit-cleanup.test.js
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const IPC_SRC = fs.readFileSync(path.join(ROOT, 'desktop', 'ipc-video.js'), 'utf8');
const MAIN_SRC = fs.readFileSync(path.join(ROOT, 'desktop', 'main.js'), 'utf8');

function loadIpc() {
  const handlers = {};
  const stubs = {
    electron: { ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } } },
    './mpv-controller': {},
    './download-manager': {},
    './ffprobe': {},
    './video-config': { get: () => ({}) },
    './protocol-adapters': {},
    './stream-kernel/btih': require('../desktop/stream-kernel/btih'),
    './stream-kernel/route': require('../desktop/stream-kernel/route'),
  };
  const sandbox = {
    require: (id) => (Object.prototype.hasOwnProperty.call(stubs, id) ? stubs[id] : {}),
    console, module: { exports: {} }, __dirname: path.join(ROOT, 'desktop'),
    setTimeout, clearTimeout, setImmediate,
    Date, Map, Set, Number, String, Boolean, Array, Object, JSON, Promise, Error, RegExp, Math,
  };
  vm.createContext(sandbox);
  vm.runInContext(IPC_SRC, sandbox, { filename: 'ipc-video.js' });
  return sandbox.module.exports;
}

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
// vm 跨 realm：数组原型与宿主不等，深比较前 JSON 归一（同仓库既有 vm 测试口径）
const arr = (v) => JSON.parse(JSON.stringify(v));

test('未装配运行时：静默跳过，不报错', async () => {
  const mod = loadIpc();
  const r = await mod.shutdownStreamRuntime();
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.skipped, true);
  assert.deepStrictEqual(arr(r.removed), []);
});

test('已装配运行时：先停内核，再对索引+磁盘并集 remove(deleteFiles=true)', async () => {
  const mod = loadIpc();
  const order = [];
  const removed = [];
  const store = {
    list: () => [{ btih: A }],
    diskBtihs: () => [A, B], // B 为残留账本/孤儿（不在 entries）
    remove: (btih, opts) => { removed.push([btih, opts.deleteFiles]); return true; },
  };
  const kernel = { stop: async () => { order.push('kernel-stop'); } };
  mod._setStreamRuntimeForTest({ store, kernel });
  const r = await mod.shutdownStreamRuntime();
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.stopped, true);
  assert.deepStrictEqual(order, ['kernel-stop'], '必须先停内核再清文件');
  assert.deepStrictEqual(removed.sort(), [[A, true], [B, true]], '两个 btih 都删且带 deleteFiles=true');
  assert.deepStrictEqual(arr(r.removed).sort(), [A, B]);
});

test('容错：内核 stop 抛错时如实上报 stopFailed（不静默声称成功），单个 remove 失败不阻断其余清理', async () => {
  const mod = loadIpc();
  const removed = [];
  const store = {
    list: () => [{ btih: A }, { btih: B }],
    diskBtihs: () => [],
    remove: (btih) => { if (btih === A) throw new Error('disk busy'); removed.push(btih); return true; },
  };
  const kernel = { stop: async () => { throw new Error('already gone'); } };
  mod._setStreamRuntimeForTest({ store, kernel });
  const r = await mod.shutdownStreamRuntime();
  assert.strictEqual(r.ok, false, '停内核失败不得返回 ok:true');
  assert.strictEqual(r.stopFailed, true, '必须带 stopFailed 标记');
  assert.ok(/already gone/.test(r.error || ''), '应带回固定错误信息');
  assert.deepStrictEqual(removed, [B], 'A 失败后 B 仍被清理');
});

test('静态：main.js before-quit 调用 shutdownVideoStreamRuntime（退出即删接线）', () => {
  assert.match(MAIN_SRC, /shutdownStreamRuntime:\s*shutdownVideoStreamRuntime/, 'main.js 必须引入退出清理');
  const block = MAIN_SRC.match(/app\.on\('before-quit'[\s\S]*?\n  \}\);/);
  assert.ok(block, '应能定位 before-quit 处理器');
  assert.match(block[0], /shutdownVideoStreamRuntime\(\)/, 'before-quit 必须调用退出清理');
  // C3 评审 P2：stream 清理必须排在 mpvController.shutdown 之后（Windows 文件占用）
  assert.match(block[0],
    /await Promise\.resolve\(\)\.then\(\(\) => mpvController\.shutdown\(\)\)[\s\S]*?shutdownVideoStreamRuntime\(\)/,
    'stream 任务删除必须晚于 mpv 关闭');
});
