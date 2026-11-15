'use strict';

/**
 * B2 · 2B 守卫测试：有界缓存的「条数 + 像素字节」双上限、保护集与分批释放。
 * 运行：node --test tests/b2-bounded-cache.test.js
 *
 * 证伪记录（修复前会失败）：
 *   1. 08a-bounded-cache.js 在 B2 之前不存在 → 本文件的 vm 加载直接抛错；
 *   2. 源码守卫断言 08-desktop-render-power.js 必须声明四个缓存的字节预算与
 *      保护集 provider 注册 —— 修复前该断言失败；
 *   3. 源码守卫断言 home.js 的跨态海报 object URL 必须有 trackCrossPosterUrl
 *      闭环 —— 修复前该断言失败。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const BOUNDED_CACHE_SRC = path.join(ROOT, 'public/js/modules/00-state/08a-bounded-cache.js');
const RENDER_POWER_SRC = path.join(ROOT, 'public/js/modules/00-state/08-desktop-render-power.js');
const VIDEO_HOME_SRC = path.join(ROOT, 'public/video/home.js');
const BROWSE3D_CACHE_SRC = path.join(ROOT, 'public/video/page-browse-3d-image-cache.js');

function loadBoundedCache() {
  const source = fs.readFileSync(BOUNDED_CACHE_SRC, 'utf8');
  const sandbox = {
    performance: { now: () => Date.now() },
    setTimeout: setTimeout,
    clearTimeout: clearTimeout,
    Math, Date, Array, Object, Number, String, JSON,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: '08a-bounded-cache.js' });
  return { api: sandbox.__stellaflixBoundedCache };
}

test('字节估算公式：image/canvas 记 w*h*4，texture 含 mipmap 时为 4/3，dataUrl 记 base64 净载荷', () => {
  const { api } = loadBoundedCache();
  assert.equal(api.estimateImageBytes({ naturalWidth: 640, naturalHeight: 480 }), 640 * 480 * 4);
  assert.equal(api.estimateImageBytes(null), 0);
  assert.equal(api.estimateCanvasBytes({ width: 256, height: 256 }), 256 * 256 * 4);
  assert.equal(api.estimateTextureBytes(512, 512, false), 512 * 512 * 4);
  assert.equal(api.estimateTextureBytes(512, 512, true), Math.round(512 * 512 * 4 * 4 / 3));
  // dataURL：'data:image/png;base64,' 长 22，载荷 4 字符 → ceil(4*3/4)=3
  const url = 'data:image/png;base64,AAAA';
  assert.equal(api.estimateDataUrlBytes(url), Math.ceil((url.length - 22) * 3 / 4));
  // 非 dataURL 不计像素字节（不得把 URL 数当显存）
  assert.equal(api.estimateDataUrlBytes('blob:https://x/y'), 0);
  assert.match(api.BYTE_FORMULAS.image, /不含 mipmap/);
});

test('enforceCacheBudget：条数上限生效，且同步维护 orderKeys', () => {
  const { api } = loadBoundedCache();
  const cache = {};
  const order = [];
  for (let i = 0; i < 6; i++) { cache['k' + i] = { i }; order.push('k' + i); }
  const r = api.enforceCacheBudget(cache, { maxEntries: 3, orderKeys: order });
  assert.equal(r.evicted, 3);
  assert.equal(r.entries, 3);
  assert.deepEqual(Object.keys(cache), ['k3', 'k4', 'k5']);
  assert.deepEqual(order, ['k3', 'k4', 'k5']);
});

test('enforceCacheBudget：字节上限独立生效（条数未超也可因字节淘汰）', () => {
  const { api } = loadBoundedCache();
  const cache = {
    a: { bytes: 100 },
    b: { bytes: 100 },
    c: { bytes: 100 },
  };
  const r = api.enforceCacheBudget(cache, {
    maxEntries: 10,
    maxBytes: 250,
    byteOf: (rec) => rec.bytes,
  });
  assert.equal(r.evicted, 1);
  assert.equal(r.bytes, 200);
  assert.equal('a' in cache, false);
  assert.ok('b' in cache && 'c' in cache);
});

test('enforceCacheBudget：保护集优先，全部受保护时放弃淘汰（blocked 语义）', () => {
  const { api } = loadBoundedCache();
  api.setProtectionProvider('testProtect', () => ({ keep: true }));
  const cache = { keep: { bytes: 500 }, drop: { bytes: 500 } };
  const r = api.enforceCacheBudget(cache, {
    maxEntries: 1,
    maxBytes: 10,
    byteOf: (rec) => rec.bytes,
    protectKey: 'testProtect',
    isProtected: (key) => key === 'keep',
  });
  assert.equal(r.evicted, 1);
  assert.equal('keep' in cache, true);
  assert.equal('drop' in cache, false);

  const allProtected = { keep: { bytes: 500 } };
  const r2 = api.enforceCacheBudget(allProtected, {
    maxEntries: 0,
    maxBytes: 10,
    byteOf: (rec) => rec.bytes,
    protectKey: 'testProtect',
    isProtected: () => true,
  });
  // 只有 1 条时 maxEntries=0 视为不限，字节超限但无可淘汰对象 → 不误删
  assert.equal(r2.evicted, 0);
  assert.equal('keep' in allProtected, true);
});

test('enforceCacheBudget：拿不到保护集合时拒绝淘汰', () => {
  const { api } = loadBoundedCache();
  const cache = { a: { bytes: 500 }, b: { bytes: 500 } };
  const r = api.enforceCacheBudget(cache, {
    maxEntries: 1,
    byteOf: (rec) => rec.bytes,
    protectKey: 'never-registered',
  });
  assert.equal(r.blocked, true);
  assert.equal(r.evicted, 0);
  assert.equal(Object.keys(cache).length, 2);
});

test('分批释放：大批量回收被切成多批，最终全部执行', async () => {
  const { api } = loadBoundedCache();
  const released = [];
  const items = [];
  for (let i = 0; i < 30; i++) items.push(i);
  api.enqueueBatchedReleases(items, (item) => released.push(item));
  assert.ok(api.batchedReleaseStats().pending >= 1);
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(released.length, 30);
  assert.equal(api.batchedReleaseStats().pending, 0);
  assert.ok(api.batchedReleaseStats().ticks >= 2, '30 个对象应分至少 2 批（每批 12）');
});

test('源码守卫：08 必须为四个缓存声明字节预算并注册保护集 provider', () => {
  const src = fs.readFileSync(RENDER_POWER_SRC, 'utf8');
  for (const name of ['playlistCovers', 'coverDepth', 'beatMaps', 'djBeatMaps']) {
    assert.match(src, new RegExp(name + ':\\s*\\{[\\s\\S]{0,160}?bytes:'), `缺少 ${name} 的字节预算`);
    assert.match(src, new RegExp("setProtectionProvider\\('" + name + "'"), `缺少 ${name} 的保护集 provider`);
  }
  assert.match(src, /estimateBeatMapBytes/, '缺少节拍图字节估算');
});

test('源码守卫：影视态海报缓存必须有字节上限与统计', () => {
  const src = fs.readFileSync(BROWSE3D_CACHE_SRC, 'utf8');
  assert.match(src, /TEXTURE_MAX_BYTES\s*=\s*48\s*\*\s*1024\s*\*\s*1024/);
  assert.match(src, /w \* h \* 4/, '字节公式必须是 w*h*4（不含 mipmap）');
  assert.match(src, /imageCacheStats/, '缺少缓存统计出口');
});

test('源码守卫：跨态海报 object URL 必须有 revoke 闭环', () => {
  const src = fs.readFileSync(VIDEO_HOME_SRC, 'utf8');
  assert.match(src, /function trackCrossPosterUrl\(/);
  assert.match(src, /function releaseCrossPosterUrls\(/);
  assert.match(src, /revokeObjectUrl\(list\.shift\(\)\)/);
  // 三处跨态 createObjectURL 都必须经过 trackCrossPosterUrl
  const creates = src.match(/\(global\.URL \|\| global\.webkitURL\)\.createObjectURL\(/g) || [];
  const tracked = src.match(/trackCrossPosterUrl\((?:'(?:music|video)'),\s*\(global\.URL \|\| global\.webkitURL\)\.createObjectURL\(/g) || [];
  assert.equal(tracked.length, 3, '三处跨态 createObjectURL 都要走台账');
  assert.ok(creates.length >= 3);
});
