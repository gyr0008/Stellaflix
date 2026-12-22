'use strict';

/**
 * 九期 G3 · 遗留代码清理批回归（计划 §3-G3 / G1 findings §3-④）。
 * ----------------------------------------------------------------------------
 * 覆盖：
 *   ① UseDisk=true 退出清盘：停内核前先经引擎 client.remove(btih,{deleteFiles:true})，
 *      成功后才清 store；失败保留记账；store 流目录与引擎 TorrentsSavePath 双目录兜底清扫；
 *   ② 更新安装（quitAndInstall）早退路径接入同一清理入口（有界、防循环）；
 *   ③ preload-video.js qbt-list/qbt-files/qbt-progress：qBt **默认禁用**（裁决 2026-12-22），
 *      download.* 通道保留供手动开启/未来任务管理 UI；锁定通道形状与固定码 QBT_DISABLED。
 *
 * 手法：vm 载入 desktop/ipc-video.js 源码 + stub 依赖 + _setStreamRuntimeForTest 注入假运行时。
 * 运行：node --test tests/g3-leftover-cleanup.test.js
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const IPC_SRC = fs.readFileSync(path.join(ROOT, 'desktop', 'ipc-video.js'), 'utf8');
const MAIN_SRC = fs.readFileSync(path.join(ROOT, 'desktop', 'main.js'), 'utf8');
const PRELOAD_SRC = fs.readFileSync(path.join(ROOT, 'desktop', 'preload-video.js'), 'utf8');

function loadIpc(overrides) {
  const stubs = Object.assign({
    electron: { ipcMain: { handle: () => {} } },
    './mpv-controller': {},
    './download-manager': {},
    './ffprobe': {},
    './video-config': { get: () => ({}) },
    './protocol-adapters': {},
    './stream-kernel/btih': require('../desktop/stream-kernel/btih'),
    './stream-kernel/route': require('../desktop/stream-kernel/route'),
    fs,
    path,
  }, overrides || {});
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

function loadPreload() {
  const exposed = {};
  const invoked = [];
  const ipcRenderer = {
    invoke: (ch, payload) => { invoked.push([ch, payload]); return Promise.resolve({ ok: true, data: {} }); },
    on: () => {},
    removeListener: () => {},
  };
  const sandbox = {
    require: (id) => (id === 'electron'
      ? { contextBridge: { exposeInMainWorld: (k, v) => { exposed[k] = v; } }, ipcRenderer }
      : {}),
    module: { exports: {} },
    __dirname: path.join(ROOT, 'desktop'),
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(PRELOAD_SRC, sandbox, { filename: 'preload-video.js' });
  return { exposed, invoked };
}

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const arr = (v) => JSON.parse(JSON.stringify(v));

function tmpDir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'stellaflix-g3-' + tag + '-'));
}

// ---------------------------------------------------------------------------
// ① 退出清盘：引擎删除通道先行 + 双目录兜底
// ---------------------------------------------------------------------------

test('G3-①：停内核前对 store∪磁盘 ∪ 引擎任务逐个 client.remove(deleteFiles=true)，成功后才清 store', async () => {
  const mod = loadIpc();
  const order = [];
  const engineRemoved = [];
  const storeRemoved = [];
  const store = {
    list: () => [{ btih: A }],
    diskBtihs: () => [A, B],
    streamRoot: () => '',
    remove: (b, o) => { order.push('store-remove'); storeRemoved.push([b, o.deleteFiles]); return true; },
  };
  const kernel = {
    state: { running: true },
    client: {
      list: async () => { order.push('engine-list'); return { ok: true, data: [{ infoHash: A }] }; },
      settingsGet: async () => ({ ok: true, data: { TorrentsSavePath: 'downloads' } }),
      remove: async (h, o) => { order.push('engine-remove'); engineRemoved.push([h, o.deleteFiles]); return { ok: true }; },
    },
    stop: async () => { order.push('kernel-stop'); },
  };
  mod._setStreamRuntimeForTest({ cfg: {}, store, kernel });
  const r = await mod.shutdownStreamRuntime();
  // 每个候选：engine-remove 必须早于 kernel-stop；store.remove 必须晚于 kernel-stop
  const firstStop = order.indexOf('kernel-stop');
  const engineIdxs = order.map((s, i) => (s === 'engine-remove' ? i : -1)).filter((i) => i >= 0);
  const storeIdxs = order.map((s, i) => (s === 'store-remove' ? i : -1)).filter((i) => i >= 0);
  assert.ok(engineIdxs.every((i) => i < firstStop), '引擎 remove 必须全部早于停内核');
  assert.ok(storeIdxs.every((i) => i > firstStop), 'store 清理必须晚于停内核');
  assert.deepStrictEqual(arr(engineRemoved).sort(), [[A, true], [B, true]], '两个 btih 都经引擎删除且带 deleteFiles=true');
  assert.deepStrictEqual(arr(storeRemoved).sort(), [[A, true], [B, true]], '成功项随后清 store');
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.stopped, true);
  assert.deepStrictEqual(arr(r.retained), [], '无失败时不保留记账');
});

test('G3-①：remove 回执失败且引擎快照仍含该任务——保留 store 记账（不谎报已清）', async () => {
  const mod = loadIpc();
  const storeRemoved = [];
  const store = {
    list: () => [{ btih: A }, { btih: B }],
    diskBtihs: () => [],
    streamRoot: () => '',
    remove: (b, o) => { storeRemoved.push([b, o.deleteFiles]); return true; },
  };
  // 引擎 list 两次都含 A：复核快照判定「删除确实失败」→ 保留记账
  const kernel = {
    state: { running: true },
    client: {
      list: async () => ({ ok: true, data: [{ infoHash: A }] }),
      settingsGet: async () => ({ ok: true, data: {} }),
      remove: async (h) => (h === A ? { ok: false, error: 'BUSY' } : { ok: true }),
    },
    stop: async () => {},
  };
  mod._setStreamRuntimeForTest({ cfg: {}, store, kernel });
  const r = await mod.shutdownStreamRuntime();
  assert.deepStrictEqual(arr(storeRemoved), [[B, true]], '仅引擎确认已删除项清 store');
  assert.deepStrictEqual(arr(r.removed), [B]);
  assert.deepStrictEqual(arr(r.retained), [A], '引擎仍含该任务：保留记账，下次可重试');
});

test('G3-①：remove 回执非 ok 但引擎确认已无该任务——本地 store/目录仍清扫', async () => {
  const mod = loadIpc();
  const root = tmpDir('retained');
  const storeRoot = path.join(root, 'cache', 'stream');
  fs.mkdirSync(path.join(storeRoot, A), { recursive: true });
  let listCalls = 0;
  const store = {
    list: () => [{ btih: A }],
    diskBtihs: () => [A],
    streamRoot: () => storeRoot,
    remove: () => true,
  };
  const kernel = {
    state: { running: true },
    client: {
      // 首次枚举含 A；remove 后复核快照为空 → 引擎确认无此任务
      list: async () => { listCalls += 1; return { ok: true, data: listCalls === 1 ? [{ infoHash: A }] : [] }; },
      settingsGet: async () => ({ ok: true, data: {} }),
      remove: async () => ({ ok: false, error: 'REMOVE_TIMEOUT' }),
    },
    stop: async () => {},
  };
  mod._setStreamRuntimeForTest({ cfg: {}, store, kernel });
  const r = await mod.shutdownStreamRuntime();
  assert.deepStrictEqual(arr(r.retained), [], '引擎确认无任务时不得保留记账');
  assert.ok(r.removed.indexOf(A) >= 0, '应清 store 索引');
  assert.deepStrictEqual(fs.readdirSync(storeRoot), [], '本地流目录也应兜底清扫');
  fs.rmSync(root, { recursive: true, force: true });
});

test('G3-①：双目录兜底——store 流目录与引擎 TorrentsSavePath 残留均被清扫', async () => {
  const mod = loadIpc();
  const root = tmpDir('dirs');
  const storeRoot = path.join(root, 'cache', 'stream');
  const engineRoot = path.join(root, 'stream-kernel', 'downloads');
  fs.mkdirSync(path.join(storeRoot, A), { recursive: true });
  fs.mkdirSync(path.join(engineRoot, A), { recursive: true });
  const store = {
    list: () => [{ btih: A }],
    diskBtihs: () => [A],
    streamRoot: () => storeRoot,
    remove: () => true,
  };
  const kernel = {
    state: { running: true },
    client: {
      list: async () => ({ ok: true, data: [] }),
      settingsGet: async () => ({ ok: true, data: { TorrentsSavePath: engineRoot } }),
      // 引擎回执 ok 但目录仍在（模拟 rem 未落盘/异常），验证兜底清扫
      remove: async () => ({ ok: true }),
    },
    stop: async () => {},
  };
  mod._setStreamRuntimeForTest({ cfg: {}, store, kernel });
  const r = await mod.shutdownStreamRuntime();
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(fs.readdirSync(storeRoot), [], 'store 流目录应清空');
  assert.deepStrictEqual(fs.readdirSync(engineRoot), [], '引擎 TorrentsSavePath 目录应清空');
  fs.rmSync(root, { recursive: true, force: true });
});

test('G3-①：内核未运行——仍清 store 索引并按默认 downloads 兜底扫盘（幂等/容错）', async () => {
  const mod = loadIpc();
  const root = tmpDir('norun');
  const storeRoot = path.join(root, 'cache', 'stream');
  const defaultDownloads = path.join(root, 'stream-kernel', 'downloads');
  fs.mkdirSync(path.join(defaultDownloads, B), { recursive: true });
  const store = {
    list: () => [{ btih: B }],
    diskBtihs: () => [B],
    streamRoot: () => storeRoot,
    remove: () => true,
  };
  const kernel = { state: { running: false }, client: null, stop: async () => {} };
  mod._setStreamRuntimeForTest({ cfg: { mediaLibrary: { rootDir: root } }, store, kernel });
  const r = await mod.shutdownStreamRuntime();
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(fs.readdirSync(defaultDownloads), [], '内核未运行也要清默认落盘子目录');
  fs.rmSync(root, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// ② 更新安装早退路径
// ---------------------------------------------------------------------------

test('G3-②：shutdownForUpdaterInstall 先收 mpv，再复用 shutdownStreamRuntime（同序）', async () => {
  const order = [];
  const mod = loadIpc({
    './mpv-controller': { shutdown: async () => { order.push('mpv-shutdown'); } },
  });
  const store = {
    list: () => [{ btih: A }],
    diskBtihs: () => [],
    streamRoot: () => '',
    remove: () => { order.push('store-remove'); return true; },
  };
  const kernel = {
    state: { running: true },
    client: {
      list: async () => ({ ok: true, data: [] }),
      settingsGet: async () => ({ ok: true, data: {} }),
      remove: async () => ({ ok: true }),
    },
    stop: async () => { order.push('kernel-stop'); },
  };
  mod._setStreamRuntimeForTest({ cfg: {}, store, kernel });
  const r = await mod.shutdownForUpdaterInstall();
  assert.deepStrictEqual(order, ['mpv-shutdown', 'kernel-stop', 'store-remove'], 'mpv 先收、再停内核、后清 store');
  assert.strictEqual(r.ok, true);
});

test('G3-②：main.js 更新待装早退分支接入同一清理入口且防循环', () => {
  assert.match(MAIN_SRC, /updaterInstallCleanupStarted/, '应有单次受理守卫');
  const call = MAIN_SRC.match(/if \(updaterInstallPending\) \{[\s\S]*?\}/);
  assert.ok(call, '应能定位 updaterInstallPending 早退分支');
  assert.match(call[0], /handleUpdaterInstallQuit\(event\)/, '早退分支须委派有界清理 helper');
  const fn = MAIN_SRC.match(/function handleUpdaterInstallQuit\(event\) \{[\s\S]*?\n  \}/);
  assert.ok(fn, '应能定位 handleUpdaterInstallQuit');
  assert.match(fn[0], /event\.preventDefault\(\)/, '早退须 preventDefault 以等待异步清理');
  assert.match(fn[0], /shutdownVideoForUpdaterInstall\(\)/, '早退必须调用同一 stream 清理入口');
  assert.match(fn[0], /app\.quit\(\)/, '有界清理后主动放行退出');
});

// ---------------------------------------------------------------------------
// ③ qBt 默认禁用：download.* 通道保留
// ---------------------------------------------------------------------------

test('G3-③：preload 保留 download.* 通道并注明 qBt 默认禁用', async () => {
  const { exposed, invoked } = loadPreload();
  const bridge = exposed.stellaflixVideo;
  assert.deepStrictEqual(
    Object.keys(bridge.download).sort(),
    ['addTorrent', 'delete', 'files', 'list', 'progress'],
    '下载命名空间形状被锁定；调整需同步改这里',
  );
  await bridge.download.list('all');
  await bridge.download.files(A);
  await bridge.download.progress(A);
  assert.deepStrictEqual(arr(invoked), [
    ['stellaflix-video:qbt-list', 'all'],
    ['stellaflix-video:qbt-files', A],
    ['stellaflix-video:qbt-progress', A],
  ]);
  // 裁决口径留档：默认禁用 + 通道保留（不再宣称「显式保留待裁决」）
  assert.match(PRELOAD_SRC, /qBt 默认禁用/, 'preload 应注明 qBt 默认禁用');
  assert.match(PRELOAD_SRC, /download\.\* 通道/, 'preload 应注明 download.* 通道保留');
  // IPC 侧 handler 形状保持（通道保留则不擅自删）
  for (const ch of ['stellaflix-video:qbt-list', 'stellaflix-video:qbt-files', 'stellaflix-video:qbt-progress']) {
    assert.ok(IPC_SRC.indexOf("handle('" + ch + "'") >= 0, 'ipc-video 应保留 handler：' + ch);
  }
});

test('G3-③：qBt 默认禁用——package.json 关闭、video-config 缺省即禁用、start 回固定码', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.strictEqual(pkg.stellaflixVideo.qbt.enabled, false, 'package.json 默认关闭 qBt');
  delete require.cache[require.resolve('../desktop/video-config')];
  const vc = require('../desktop/video-config');
  const cfg = vc.init({ appData: path.join(os.tmpdir(), 'sfv-g3-qbt') });
  assert.strictEqual(cfg.qbt.enabled, false, 'package.json 未显式开启时 video-config 必须禁用');
  const dm = require('../desktop/download-manager');
  dm.setConfig({ qbt: { enabled: false } });
  // 禁用态所有 qBt 通道（含查询/删除）一律回固定码，且不得发起任何 HTTP 连接（不直连 8080）
  const http = require('node:http');
  const origRequest = http.request;
  let requested = 0;
  http.request = function () { requested += 1; return origRequest.apply(http, arguments); };
  try {
    await assert.rejects(() => dm.start(), /QBT_DISABLED/, '禁用时 start 应回固定码且不连接');
    await assert.rejects(() => dm.listTorrents('all'), /QBT_DISABLED/, '禁用时 listTorrents 应回固定码');
    await assert.rejects(() => dm.getTorrentFiles(A), /QBT_DISABLED/, '禁用时 getTorrentFiles 应回固定码');
    await assert.rejects(() => dm.deleteTorrent(A, true), /QBT_DISABLED/, '禁用时 deleteTorrent 应回固定码');
    await assert.rejects(() => dm.getProgress(A), /QBT_DISABLED/, '禁用时 getProgress 应回固定码');
    assert.strictEqual(requested, 0, '禁用态不得发起任何 qBt HTTP 请求');
  } finally {
    http.request = origRequest;
  }
});
