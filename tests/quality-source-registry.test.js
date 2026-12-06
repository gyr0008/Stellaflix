'use strict';
/**
 * tests/quality-source-registry.test.js — 源注册表（投影视图）单测（方向 A · Batch A6）
 * ----------------------------------------------------------------------------
 * 覆盖计划 Batch A6：
 *   1. 聚合投影：CMS10 / T4(drpy) / Kazumi 规则统一为 SourceEntry（kind/id/refId/enabled）；
 *   2. 排序：priority 降序、createdAt 升序、id 稳定兜底；
 *   3. 优先级：写入/收敛/拒绝非法值，且**绝不注入既有源对象**（normalizeSource 白名单约束）；
 *   4. 启用禁用：写回各自原 store（CMS → sources.setEnabled，Kazumi → kazumi.setEnabled），
 *      同时记录投影层覆盖；
 *   5. 投影一致性：原 store 增删后 list() 自动跟随；
 *   6. 持久化：localStorage 落盘 + 同 storage 重建实例后保留；
 *   7. 订阅：变更通知与退订；
 *   8. 降级：Kazumi 引擎不可用时不抛错、只投影 CMS。
 *
 * 手法：node:test + node:vm；localStorage 手写内存 stub（可在多个沙盒间共享以验证持久化）。
 * 运行：node --test tests/quality-source-registry.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('path');
const vm = require('node:vm');
const { URL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const SOURCES_CORE = path.join(ROOT, 'public', 'video', 'sources-core.js');
const REGISTRY_SRC = path.join(ROOT, 'public', 'video', 'quality', 'source-registry.js');
const sourcesCoreCode = fs.readFileSync(SOURCES_CORE, 'utf8');
const registryCode = fs.readFileSync(REGISTRY_SRC, 'utf8');

/** 内存 localStorage：跨沙盒共享即可模拟「重启后仍在」。 */
function makeLocalStorage(initial) {
  const map = new Map(Object.entries(initial || {}));
  return {
    getItem: (k) => (map.has(String(k)) ? map.get(String(k)) : null),
    setItem: (k, v) => { map.set(String(k), String(v)); },
    removeItem: (k) => { map.delete(String(k)); },
    clear: () => { map.clear(); },
    _dump: () => Object.fromEntries(map)
  };
}

/**
 * 建沙盒并载入 sources-core + source-registry。
 * @param {Object} storage 共享 localStorage stub
 * @param {Object} [kazumiStub] 可选 Kazumi 桥接面
 */
function loadRegistry(storage, kazumiStub) {
  const sandbox = {
    console,
    URL,
    localStorage: storage,
    Date, JSON, Math, isFinite, Set, Map, Promise, Object, Array, Number, String, Boolean, RegExp, Error, Symbol,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(sourcesCoreCode, sandbox, { filename: 'sources-core.js' });
  if (kazumiStub) sandbox.StellaflixVideo.kazumi = kazumiStub;
  vm.runInContext(registryCode, sandbox, { filename: 'source-registry.js' });
  return sandbox.StellaflixVideo;
}

function kazumiStub(rules) {
  const calls = [];
  return {
    calls,
    listRules: () => rules.map((r) => ({ name: r.name, type: r.type || 'xpath', baseUrl: r.baseUrl || '', searchMode: r.searchMode || 'xpath', chapterMode: 'xpath', enabled: r.enabled !== false, valid: true })),
    setEnabled: (name, on) => { calls.push([name, !!on]); }
  };
}

// ---------------------------------------------------------------------------

test('A6 挂载与导出：SFV.sourceRegistry 齐备且 key 固定', () => {
  const storage = makeLocalStorage();
  const SFV = loadRegistry(storage);
  const R = SFV.sourceRegistry;
  assert.ok(R, '应挂载 SFV.sourceRegistry');
  assert.equal(R.STORAGE_KEY, 'stellaflix-video-source-registry-v1');
  ['list', 'get', 'setEnabled', 'setPriority', 'resetPriority', 'subscribe', 'refresh'].forEach((k) => {
    assert.equal(typeof R[k], 'function', '缺少导出 ' + k);
  });
  assert.ok(Object.isFrozen(R), '导出面应冻结');
});

test('A6 聚合投影：CMS10 + T4(drpy) + Kazumi 统一为 SourceEntry', () => {
  const storage = makeLocalStorage();
  const SFV = loadRegistry(storage, kazumiStub([
    { name: '规则甲', enabled: true },
    { name: '规则乙', enabled: false }
  ]));
  SFV.sources.addSource({ id: 'c1', name: '站一', api: 'https://a.example/api.php/provide/vod', addedAt: 100 });
  SFV.sources.addSource({ id: 'c2', name: '站二', api: 'https://b.example/api.php/provide/vod', addedAt: 200, enabled: false });
  SFV.sources.addSource({ id: 'd1', name: 'T4 模块', api: 'http://127.0.0.1:50000/api', type: 'drpy', drpyModule: 'mod_a', addedAt: 300 });

  const list = SFV.sourceRegistry.list();
  const ids = list.map((e) => e.id);
  assert.deepEqual(ids.slice().sort(), ['cms:c1', 'cms:c2', 'drpy:mod_a', 'kazumi:规则甲', 'kazumi:规则乙'].sort());
  const c1 = SFV.sourceRegistry.get('cms:c1');
  assert.equal(c1.kind, 'cms');
  assert.equal(c1.name, '站一');
  assert.equal(c1.enabled, true);
  assert.equal(c1.refId, 'c1');
  assert.equal(c1.priority, 50, '默认优先级 50');
  const d1 = SFV.sourceRegistry.get('drpy:mod_a');
  assert.equal(d1.kind, 'drpy');
  assert.equal(d1.refId, 'd1');
  const k1 = SFV.sourceRegistry.get('kazumi:规则甲');
  assert.equal(k1.kind, 'kazumi');
  assert.equal(k1.refId, '规则甲');
  assert.equal(SFV.sourceRegistry.get('kazumi:规则乙').enabled, false);
  assert.equal(SFV.sourceRegistry.get('nope'), null);
});

test('A6 排序：priority 降序、createdAt 升序、id 兜底稳定', () => {
  const storage = makeLocalStorage();
  const SFV = loadRegistry(storage);
  SFV.sources.addSource({ id: 'a', name: 'A', api: 'https://a.example/x', addedAt: 10 });
  SFV.sources.addSource({ id: 'b', name: 'B', api: 'https://b.example/x', addedAt: 5 });
  SFV.sources.addSource({ id: 'c', name: 'C', api: 'https://c.example/x', addedAt: 20 });
  // 默认全部 50 → createdAt 升序：b(5) a(10) c(20)
  assert.deepEqual(SFV.sourceRegistry.list().map((e) => e.id), ['cms:b', 'cms:a', 'cms:c']);
  SFV.sourceRegistry.setPriority('cms:a', 90);
  SFV.sourceRegistry.setPriority('cms:b', 70);
  // a(90) b(70) c(50)
  assert.deepEqual(SFV.sourceRegistry.list().map((e) => e.id), ['cms:a', 'cms:b', 'cms:c']);
  // 同优先级按 createdAt：把 a 拉回 50 → b(5) a(10) c(20)
  SFV.sourceRegistry.setPriority('cms:a', 50);
  assert.deepEqual(SFV.sourceRegistry.list().map((e) => e.id), ['cms:b', 'cms:a', 'cms:c']);
});

test('A6 优先级只入投影，不污染既有源存储（白名单重建约束）', () => {
  const storage = makeLocalStorage();
  const SFV = loadRegistry(storage);
  SFV.sources.addSource({ id: 'x', name: 'X', api: 'https://x.example/x' });
  assert.equal(SFV.sourceRegistry.setPriority('cms:x', 80), true);
  const stored = SFV.sources.getSources()[0];
  assert.ok(!('priority' in stored), '源对象不得新增 priority 字段');
  assert.ok(!('weight' in stored), '源对象不得新增 weight 字段');
  const raw = JSON.parse(storage.getItem('stellaflix-video-source-registry-v1'));
  assert.equal(raw.priorities['cms:x'], 80);
  assert.equal(SFV.sourceRegistry.get('cms:x').priority, 80);
});

test('A6 setEnabled 写回成功即删投影覆盖；store 与注册表保持一致', () => {
  const storage = makeLocalStorage();
  const kz = kazumiStub([{ name: '规则甲', enabled: true }]);
  const SFV = loadRegistry(storage, kz);
  SFV.sources.addSource({ id: 'c1', name: '站一', api: 'https://a.example/x' });

  assert.equal(SFV.sourceRegistry.setEnabled('cms:c1', false), true);
  assert.equal(SFV.sources.getSources()[0].enabled, false, 'CMS 写回生效');
  const storedAfter = SFV.sources.getSources()[0];
  assert.deepEqual(Object.keys(storedAfter).sort(),
    ['addedAt', 'api', 'enabled', 'id', 'mirrors', 'name'].sort(), '写回仍走白名单字段');

  assert.equal(SFV.sourceRegistry.setEnabled('kazumi:规则甲', false), true);
  assert.deepEqual(kz.calls[kz.calls.length - 1], ['规则甲', false]);

  // P2：写回成功必须删除投影覆盖，避免两面板显示相反状态
  const raw = JSON.parse(storage.getItem('stellaflix-video-source-registry-v1'));
  assert.ok(!Object.prototype.hasOwnProperty.call(raw.overrides, 'cms:c1'),
    'CMS 写回成功后不得残留 override');
  assert.ok(!Object.prototype.hasOwnProperty.call(raw.overrides, 'kazumi:规则甲'),
    'Kazumi 写回成功后不得残留 override');

  SFV.sourceRegistry.setEnabled('cms:c1', true);
  assert.equal(SFV.sources.getSources()[0].enabled, true);
});

test('A6 setEnabled 写回失败才保留投影兜底', () => {
  const storage = makeLocalStorage();
  const SFV = loadRegistry(storage);
  SFV.sources.addSource({ id: 'c1', name: '站一', api: 'https://a.example/x' });
  SFV.sources.setEnabled = function () { return { ok: false }; }; // 模拟写回失败

  assert.equal(SFV.sourceRegistry.setEnabled('cms:c1', false), true);
  assert.equal(SFV.sources.getSources()[0].enabled, true, 'store 未变（写回确实失败）');
  assert.equal(SFV.sourceRegistry.get('cms:c1').enabled, false, '投影层兜底生效');
  const raw = JSON.parse(storage.getItem('stellaflix-video-source-registry-v1'));
  assert.equal(raw.overrides['cms:c1'], false, '失败时才保留 override');
});

test('A6 跨面板一致性（P2 回归）：直接改原 store 与注册表写回最终同态', () => {
  const storage = makeLocalStorage();
  const SFV = loadRegistry(storage);
  SFV.sources.addSource({ id: 'c1', name: '站一', api: 'https://a.example/x' });

  // CMS 面板路径：直接写回 store → 注册表刷新后投影跟随
  SFV.sources.setEnabled('c1', false);
  SFV.sourceRegistry.refresh();
  assert.equal(SFV.sourceRegistry.get('cms:c1').enabled, false);
  assert.equal(SFV.sources.getSources()[0].enabled, false);

  // 注册表路径写回，成功后覆盖被清除；随后 CMS 面板反向修改也不产生旧覆盖误导
  assert.equal(SFV.sourceRegistry.setEnabled('cms:c1', true), true);
  assert.equal(SFV.sources.getSources()[0].enabled, true);
  SFV.sources.setEnabled('c1', false);
  SFV.sourceRegistry.refresh();
  assert.equal(SFV.sourceRegistry.get('cms:c1').enabled, false,
    '反向直改后注册表必须与 store 一致（无残留 override）');
  assert.equal(SFV.sources.getSources()[0].enabled, false);
});

test('A6 投影一致性：原 store 增删后 list() 自动跟随（无需刷新调用）', () => {
  const storage = makeLocalStorage();
  const SFV = loadRegistry(storage);
  assert.equal(SFV.sourceRegistry.list().length, 0);
  SFV.sources.addSource({ id: 'p', name: 'P', api: 'https://p.example/x' });
  assert.equal(SFV.sourceRegistry.list().length, 1);
  SFV.sources.removeSource('p');
  assert.equal(SFV.sourceRegistry.list().length, 0);
});

test('A6 持久化：同一 localStorage 重建实例后优先级与覆盖保留', () => {
  const storage = makeLocalStorage();
  let SFV = loadRegistry(storage);
  SFV.sources.addSource({ id: 'c1', name: '站一', api: 'https://a.example/x' });
  SFV.sourceRegistry.setPriority('cms:c1', 33);
  SFV.sourceRegistry.setEnabled('cms:c1', false);

  // 模拟「重启」：新沙盒 + 同一 storage + 同一份源数据（原 store 亦从 storage 恢复）
  SFV = loadRegistry(storage);
  const entry = SFV.sourceRegistry.get('cms:c1');
  assert.equal(entry.priority, 33, '优先级应持久化');
  assert.equal(entry.enabled, false, '启用覆盖应持久化');
});

test('A6 订阅：变更即通知快照，退订后不再通知', () => {
  const storage = makeLocalStorage();
  const SFV = loadRegistry(storage);
  SFV.sources.addSource({ id: 's', name: 'S', api: 'https://s.example/x' });
  let seen = 0;
  let last = null;
  const off = SFV.sourceRegistry.subscribe((entries) => { seen++; last = entries; });
  SFV.sourceRegistry.setPriority('cms:s', 60);
  assert.equal(seen, 1);
  assert.equal(last[0].priority, 60);
  SFV.sourceRegistry.setEnabled('cms:s', false);
  assert.equal(seen, 2);
  off();
  SFV.sourceRegistry.setPriority('cms:s', 61);
  assert.equal(seen, 2, '退订后不得再收到通知');
});

test('A6 优先级边界：仅接受有限非负数，越界收敛、非法拒绝', () => {
  const storage = makeLocalStorage();
  const SFV = loadRegistry(storage);
  SFV.sources.addSource({ id: 'c', name: 'C', api: 'https://c.example/x' });
  assert.equal(SFV.sourceRegistry.normalizePriority(120), 100);
  assert.equal(SFV.sourceRegistry.normalizePriority(0), 0);
  assert.equal(SFV.sourceRegistry.normalizePriority('77'), 77);
  assert.equal(SFV.sourceRegistry.normalizePriority(12.6), 13);
  // P2 顺手修：拒绝 null / true / '' / 负数 / NaN / 非数字字符串（避免空值静默变 0）
  [null, true, false, '', '   ', -1, -5, NaN, 'abc', {}, []].forEach((v) => {
    assert.strictEqual(SFV.sourceRegistry.normalizePriority(v), null, `${String(v)} 应拒绝`);
  });
  assert.equal(SFV.sourceRegistry.setPriority('cms:c', 'abc'), false);
  assert.equal(SFV.sourceRegistry.setPriority('cms:c', -3), false);
  assert.equal(SFV.sourceRegistry.setPriority('cms:c', 120), true);
  assert.equal(SFV.sourceRegistry.get('cms:c').priority, 100);
  assert.equal(SFV.sourceRegistry.resetPriority('cms:c'), true);
  assert.equal(SFV.sourceRegistry.get('cms:c').priority, 50);
});

test('A6 不存在 id：setEnabled/setPriority/get 均安全失败', () => {
  const storage = makeLocalStorage();
  const SFV = loadRegistry(storage);
  assert.equal(SFV.sourceRegistry.setEnabled('cms:missing', false), false);
  assert.equal(SFV.sourceRegistry.setPriority('cms:missing', 10), false);
  assert.equal(SFV.sourceRegistry.get('cms:missing'), null);
});

test('A6 降级：Kazumi 引擎未加载时只投影 CMS，不抛错', () => {
  const storage = makeLocalStorage();
  const SFV = loadRegistry(storage); // 无 kazumi stub
  SFV.sources.addSource({ id: 'c1', name: '站一', api: 'https://a.example/x' });
  const list = SFV.sourceRegistry.list();
  assert.equal(list.length, 1);
  assert.equal(list[0].id, 'cms:c1');
});
