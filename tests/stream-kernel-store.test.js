'use strict';

/**
 * B2：stream-kernel/stream-store.js 契约测。
 * ----------------------------------------------------------------------------
 * 覆盖：
 *   - 目录布局 <cacheDir>/stream/<btih>/；
 *   - 索引持久化往返（新实例读回同一条目）；
 *   - 原子写（无 .tmp 残留）；
 *   - 索引损坏时按磁盘目录重建并回写合法索引；
 *   - maxCacheBytes LRU 淘汰（最久未播先删、总量回落到上限内、相等不淘汰）；
 *   - remove({deleteFiles}) 删/留数据目录；
 *   - 非法 btih 抛固定 code。
 *
 * 运行：node --test tests/stream-kernel-store.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createStreamStore, INDEX_VERSION } = require('../desktop/stream-kernel/stream-store');

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);

function mkTmp(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sf-stream-store-' + name + '-'));
}

function seedDir(store, btih, bytes) {
  const dir = store.storePath(btih);
  fs.mkdirSync(dir, { recursive: true });
  if (bytes > 0) fs.writeFileSync(path.join(dir, 'blob.bin'), Buffer.alloc(bytes));
  return dir;
}

function readIndex(indexPath) {
  return JSON.parse(fs.readFileSync(indexPath, 'utf8'));
}

test('B2-store：布局为 <cacheDir>/stream/<btih>/，put/list/get 往返', () => {
  const tmp = mkTmp('layout');
  try {
    const store = createStreamStore({ cacheDir: path.join(tmp, 'cache') });
    assert.strictEqual(store.streamRoot(), path.join(tmp, 'cache', 'stream'));
    assert.strictEqual(store.storePath(A), path.join(tmp, 'cache', 'stream', A));

    const e = store.put({
      btih: A, magnet: 'magnet:?xt=urn:btih:' + A, name: '电影A',
      taskId: '11', selected: [0], sizeBytes: 123, addedAt: 5,
    });
    assert.strictEqual(e.btih, A);
    assert.strictEqual(store.get(A).taskId, '11');
    assert.deepStrictEqual(store.list().map((x) => x.btih), [A]);
    assert.ok(fs.existsSync(store.storePath(A)) === false, 'put 只记账，不凭空造目录');
    assert.ok(fs.existsSync(store.indexPath), '索引应落盘');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('B2-store：索引持久化——新实例读回同一条目（含 magnet/name/selected）', () => {
  const tmp = mkTmp('persist');
  try {
    const cacheDir = path.join(tmp, 'cache');
    createStreamStore({ cacheDir }).put({
      btih: B, magnet: 'magnet:?xt=urn:btih:' + B, name: '剧集B',
      taskId: '22', selected: [2], sizeBytes: 99, addedAt: 7, lastPlayedAt: 8,
    });
    const again = createStreamStore({ cacheDir });
    const e = again.get(B);
    assert.ok(e, '重启后应从索引读回');
    assert.strictEqual(e.name, '剧集B');
    assert.strictEqual(e.taskId, '22');
    assert.deepStrictEqual(e.selected, [2]);
    assert.strictEqual(e.magnet, 'magnet:?xt=urn:btih:' + B);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('B2-store：原子写完成——索引目录无 .tmp 残留', () => {
  const tmp = mkTmp('atomic');
  try {
    const store = createStreamStore({ cacheDir: path.join(tmp, 'cache') });
    store.put({ btih: C, name: 'C', taskId: '33', addedAt: 1 });
    const leftovers = fs.readdirSync(path.dirname(store.indexPath))
      .filter((f) => f.indexOf('.tmp-') >= 0);
    assert.deepStrictEqual(leftovers, [], '不得残留 .tmp-*');
    assert.strictEqual(readIndex(store.indexPath).version, INDEX_VERSION);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('B2-store：索引损坏 → 按磁盘目录重建并回写合法索引', () => {
  const tmp = mkTmp('corrupt');
  try {
    const cacheDir = path.join(tmp, 'cache');
    const store = createStreamStore({ cacheDir });
    seedDir(store, A, 10);
    seedDir(store, B, 20);
    fs.mkdirSync(store.streamRoot(), { recursive: true });
    fs.writeFileSync(store.indexPath, 'not-json{{{', 'utf8');

    const rebuilt = createStreamStore({ cacheDir });
    const list = rebuilt.list().map((e) => e.btih).sort();
    assert.deepStrictEqual(list, [A, B], '应按磁盘 40 位 hex 目录重建');
    assert.strictEqual(rebuilt.get(A).taskId, null, '重建条目无内核 taskId');
    assert.ok(readIndex(rebuilt.indexPath).version === INDEX_VERSION, '重建后应回写合法索引');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('B2-store：LRU 淘汰——最久未播先删，总量回落到上限内', () => {
  const tmp = mkTmp('lru');
  try {
    const cacheDir = path.join(tmp, 'cache');
    // 先用大上限建档，确认磁盘合计 6000
    const big = createStreamStore({ cacheDir, maxCacheBytes: 10000 });
    seedDir(big, A, 1000);
    seedDir(big, B, 2000);
    seedDir(big, C, 3000);
    big.put({ btih: A, name: 'A', taskId: '1', addedAt: 100, lastPlayedAt: 100 });
    big.put({ btih: B, name: 'B', taskId: '2', addedAt: 200, lastPlayedAt: 200 });
    big.put({ btih: C, name: 'C', taskId: '3', addedAt: 300, lastPlayedAt: 300 });
    assert.strictEqual(big.stats().totalBytes, 6000, '前置：三目录合计 6000');

    // 同目录换小上限 → evict 应按 lastPlayedAt 升序淘汰
    const lru = createStreamStore({ cacheDir, maxCacheBytes: 3500 });
    lru.evict();
    assert.deepStrictEqual(lru.list().map((e) => e.btih), [C], '应保留最近播的 C');
    assert.strictEqual(fs.existsSync(lru.storePath(A)), false, '淘汰即删数据目录');
    assert.strictEqual(fs.existsSync(lru.storePath(B)), false);
    assert.strictEqual(fs.existsSync(lru.storePath(C)), true);
    assert.ok(lru.stats().totalBytes <= 3500, '总量应回落到上限内');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('B2-store：总量恰好等于上限不淘汰；touch 改变 LRU 顺序', () => {
  const tmp = mkTmp('lru-eq');
  try {
    const cacheDir = path.join(tmp, 'cache');
    const store = createStreamStore({ cacheDir, maxCacheBytes: 3000 });
    seedDir(store, A, 1000);
    seedDir(store, B, 2000);
    store.put({ btih: A, name: 'A', taskId: '1', addedAt: 100, lastPlayedAt: 100 });
    store.put({ btih: B, name: 'B', taskId: '2', addedAt: 200, lastPlayedAt: 200 });
    assert.deepStrictEqual(store.list().map((e) => e.btih).sort(), [A, B], '相等不应淘汰');

    // touch(B) 后 B 变成最近播，A 仍最久未播 → 超限时应先淘汰 A
    store.touch(B);
    seedDir(store, C, 1000);
    store.put({ btih: C, name: 'C', taskId: '3', addedAt: 300, lastPlayedAt: 300 });
    assert.strictEqual(store.get(A), null, 'A 最久未播应被淘汰');
    assert.ok(store.get(B) && store.get(C));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('B2-store：remove 的 deleteFiles 语义（true 删目录 / false 保留）', () => {
  const tmp = mkTmp('remove');
  try {
    const store = createStreamStore({ cacheDir: path.join(tmp, 'cache') });
    seedDir(store, A, 64);
    seedDir(store, B, 64);
    store.put({ btih: A, name: 'A', taskId: '1', addedAt: 1 });
    store.put({ btih: B, name: 'B', taskId: '2', addedAt: 2 });

    assert.strictEqual(store.remove(A, { deleteFiles: false }), true);
    assert.strictEqual(store.get(A), null, '索引条目应删除');
    assert.ok(fs.existsSync(store.storePath(A)), '保留模式不得删数据目录');

    assert.strictEqual(store.remove(B, { deleteFiles: true }), true);
    assert.strictEqual(fs.existsSync(store.storePath(B)), false, '删除模式应删数据目录');
    assert.strictEqual(store.remove(B, { deleteFiles: true }), false, '重复删除幂等且不误报');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('B2-store：非法 btih 抛固定 code，绝不静默接受', () => {
  const tmp = mkTmp('bad');
  try {
    const store = createStreamStore({ cacheDir: path.join(tmp, 'cache') });
    for (const bad of ['', 'xyz', 'A'.repeat(39), 'g'.repeat(40), null, 123]) {
      assert.throws(() => store.get(bad), (e) => e.code === 'STREAM_STORE_INVALID_BTIH', 'btih=' + bad);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('B2-store：在用锁生效——locked 条目不被 LRU 淘汰（下载/起播期间保护）', () => {
  const tmp = mkTmp('lru-lock');
  try {
    const cacheDir = path.join(tmp, 'cache');
    const big = createStreamStore({ cacheDir, maxCacheBytes: 10000 });
    seedDir(big, A, 1000);
    seedDir(big, B, 1000);
    seedDir(big, C, 1000);
    big.put({ btih: A, name: 'A', taskId: '1', addedAt: 100, lastPlayedAt: 100 });
    big.put({ btih: B, name: 'B', taskId: '2', addedAt: 200, lastPlayedAt: 200 });
    big.put({ btih: C, name: 'C', taskId: '3', addedAt: 300, lastPlayedAt: 300 });
    assert.strictEqual(big.setLocked(B, true), true, '在用任务上锁');

    const lru = createStreamStore({ cacheDir, maxCacheBytes: 1500 });
    assert.deepStrictEqual(lru.evict(), [A, C], '应淘汰未锁的 A、C');
    assert.ok(lru.get(B), '在用任务必须保留');
    assert.strictEqual(lru.get(A), null);
    assert.strictEqual(lru.get(C), null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('B2-store：删目录失败保留条目与计数；恢复后可重试（不虚减、可自愈）', () => {
  const tmp = mkTmp('rm-fail');
  try {
    const cacheDir = path.join(tmp, 'cache');
    let fail = true;
    const failing = createStreamStore({
      cacheDir,
      maxCacheBytes: 10000,
      fsImpl: {
        rmSync: (...args) => { if (fail) throw new Error('EBUSY'); return fs.rmSync(...args); },
      },
    });
    seedDir(failing, A, 64);
    failing.put({ btih: A, name: 'A', taskId: '1', addedAt: 1 });
    assert.ok(failing.get(A));

    assert.strictEqual(failing.remove(A, { deleteFiles: true }), true, '返回是否曾存在');
    assert.ok(failing.get(A), '删目录失败不得丢索引条目');
    assert.strictEqual(failing.stats().totalBytes, 64, '计数不得虚减');
    assert.ok(fs.existsSync(failing.storePath(A)), '数据目录仍在');

    // 换真实 fs 的新实例重试：条目应可被删除（自愈）
    fail = false;
    const retry = createStreamStore({ cacheDir });
    assert.strictEqual(retry.remove(A, { deleteFiles: true }), true);
    assert.strictEqual(retry.get(A), null);
    assert.strictEqual(fs.existsSync(retry.storePath(A)), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('D1-store：deleteFiles=true 且删目录失败——保留条目/计数，失败后 forget 转残留；不存在分支不误报', () => {
  const tmp = mkTmp('d1-rm-fail');
  try {
    const cacheDir = path.join(tmp, 'cache');
    const store = createStreamStore({
      cacheDir,
      maxCacheBytes: 10000,
      fsImpl: {
        rmSync: () => { throw new Error('EBUSY'); },
      },
    });
    seedDir(store, A, 64);
    store.put({ btih: A, name: 'A', taskId: '1', addedAt: 1 });

    assert.strictEqual(store.remove(A, { deleteFiles: true }), true, '曾存在应返回 true');
    assert.ok(store.get(A), '删目录失败必须保留索引条目');
    assert.strictEqual(store.stats().totalBytes, 64, '计数不得虚减');
    assert.strictEqual(store.remove(A, { deleteFiles: false }), true, '失败后仍可 forget 转残留账');
    assert.strictEqual(store.stats().residualCount, 1);

    // 本就不存在的 btih：即便删目录抛错也不得误报「曾有条目」
    let rmCalled = false;
    const probe = createStreamStore({
      cacheDir: path.join(tmp, 'cache2'),
      fsImpl: {
        rmSync: () => { rmCalled = true; throw new Error('ENOENT'); },
      },
    });
    assert.strictEqual(probe.remove(B, { deleteFiles: true }), false, '不存在应返回 false');
    assert.strictEqual(rmCalled, true, 'deleteFiles=true 必须尝试删目录');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
