'use strict';

/**
 * B5：stream-store remove 返回契约回归（真机/安装态验收签字批）。
 * ----------------------------------------------------------------------------
 * 背景：B5 验收抽查发现 stream-store.remove 的 JSDoc 写「幂等：不存在也返回 true」，
 * 与实现（返回该条目此前是否存在，不存在为 false）相反。行为本身经 B2 测试确认是
 * 有意为之（IPC delete 忽略返回值做幂等成功），故本批只修正文档并补测锁死契约，
 * 避免后续调用方据 false 误判删除失败。
 *
 * 运行：node --test tests/stream-kernel-b5.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createStreamStore } = require('../desktop/stream-kernel/stream-store.js');

test('B5-store：remove 返回「此前是否存在」（true=移除条目 / false=本就不存在）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfv-b5-store-'));
  try {
    const A = 'a'.repeat(40);
    const seed = 'b'.repeat(40);
    const store = createStreamStore({ cacheDir: dir, maxCacheBytes: 10000 });

    // 先落一份有效索引，避免「索引缺失 → 按盘重建」把手工目录认领成条目
    store.put({
      btih: seed, magnet: 'magnet:?xt=urn:btih:' + seed, name: 'seed',
      taskId: 's', selected: [0], sizeBytes: 1,
    });

    // 磁盘有目录但索引无条目：不算已删条目，且 forget 语义保留目录
    fs.mkdirSync(store.storePath(A), { recursive: true });
    fs.writeFileSync(path.join(store.storePath(A), 'f.bin'), Buffer.alloc(64, 1));
    assert.strictEqual(store.remove(A, { deleteFiles: false }), false, '未入索引的目录不得谎报存在');
    assert.strictEqual(fs.existsSync(store.storePath(A)), true, 'forget 仍应保留数据目录');

    // 入索引后删除返回 true；重复删除返回 false
    store.put({
      btih: A, magnet: 'magnet:?xt=urn:btih:' + A, name: 'A',
      taskId: '1', selected: [0], sizeBytes: 64,
    });
    assert.strictEqual(store.remove(A, { deleteFiles: false }), true, '确有条目被移除应为 true');
    assert.strictEqual(store.remove(A, { deleteFiles: false }), false, '重复删除应为 false（调用方勿据此判失败）');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
