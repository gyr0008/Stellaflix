'use strict';

// 批E-1：艺人元信息缓存（artist_meta）存储层回归。
// 钉住七件事：
//   ① 新库打开即建表（追加表，无迁移脚本）；
//   ② 全字段往返，releases 数组能原样还原；
//   ③ 合并式写入 —— 只写发行列表不抹头像/简介，只写头像不抹发行列表；
//   ④ pinned=1 的行，自动抓取写回不得改 resolved_id / resolved_name；
//   ⑤ pinArtistMeta 传空串＝解绑：身份清空但 pinned 仍为真（此后不再自动抓）；
//   ⑥ markArtistMetaFail 只自增计数与时间戳，不动身份与内容；
//   ⑦ 老库（没有 artist_meta 表）打开后自动补表且立即可用。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const store = require('../desktop/local-library-store.js');

/**
 * 在临时目录里开一个真实 SQLite 曲库，跑完连 WAL/shm 一起删掉。
 * @param {Function} run 测试体，接收 store 句柄与目录。
 * @returns {Promise<void>} 测试体结果。
 */
async function withStore(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stellaflix-artist-meta-'));
  const handle = store.createLocalLibraryStore({ directory: dir });
  try {
    return await run(handle, dir);
  } finally {
    try { handle.close(); } catch (_e) { /* 关闭失败交给 rm */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_e) { /* 临时目录由系统回收 */ }
  }
}

/**
 * 直接开库查结构（store 关掉之后用，避免与连接争锁）。
 * @param {string} dir 临时目录。
 * @param {Function} run 查询体，接收 db。
 * @returns {*} 查询体返回值。
 */
function inspectDb(dir, run) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(dir, 'library.db'), { readOnly: true });
  try {
    return run(db);
  } finally {
    db.close();
  }
}

const FULL = {
  key: '陶喆',
  resolvedId: '5196',
  resolvedName: '陶喆',
  avatarUrl: 'https://p4.music.126.net/a.jpg',
  brief: '华语流行歌手',
  musicSize: 407,
  albumSize: 31,
  releases: [
    { id: 267786859, name: 'STUPID POP SONGS', type: '专辑', publishTime: 1744646400000, size: 15 },
    { id: 184498476, name: '小子', type: 'Single', publishTime: 1706803200000, size: 1 },
  ],
  metaFetchedAt: 1793400000000,
  releasesFetchedAt: 1793400000000,
};

test('① 新库打开即建表（追加表，不需要迁移脚本）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stellaflix-artist-meta-new-'));
  try {
    const handle = store.createLocalLibraryStore({ directory: dir });
    try {
      assert.equal(handle.writeArtistMeta(FULL).saved, 1);
    } finally {
      handle.close();
    }
    // 关库后直接查 sqlite_master：表与索引都真的落盘了，不是内存态假象。
    const seen = inspectDb(dir, (db) => ({
      tables: db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name),
      indexes: db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map((r) => r.name),
      rows: db.prepare('SELECT COUNT(*) AS n FROM artist_meta').get().n,
    }));
    assert.ok(seen.tables.includes('artist_meta'), 'artist_meta 必须真的建出来');
    assert.ok(seen.indexes.includes('idx_artist_meta_updated'), 'updated_at 索引必须存在');
    assert.equal(seen.rows, 1);
    // 追加表不得挤掉既有表：原有 7 张仍在。
    ['meta', 'roots', 'dirs', 'files', 'song_stats', 'assets', 'lyrics'].forEach((name) => {
      assert.ok(seen.tables.includes(name), name + ' 不应因为新增 artist_meta 而消失');
    });
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_e) { /* 系统回收 */ }
  }
});

test('② 全字段往返，releases 还原成数组而不是字符串', async () => {
  await withStore(async (handle) => {
    handle.writeArtistMeta(FULL);
    const res = handle.readArtistMeta(['陶喆']);
    assert.equal(res.ok, true);
    const rec = res.records['陶喆'];
    assert.equal(rec.resolvedId, '5196');
    assert.equal(rec.resolvedName, '陶喆');
    assert.equal(rec.avatarUrl, FULL.avatarUrl);
    assert.equal(rec.brief, FULL.brief);
    assert.equal(rec.musicSize, 407);
    assert.equal(rec.albumSize, 31);
    assert.equal(rec.metaFetchedAt, FULL.metaFetchedAt);
    assert.equal(rec.pinned, false);
    assert.equal(Array.isArray(rec.releases), true);
    assert.equal(rec.releases.length, 2);
    assert.equal(rec.releases[0].name, 'STUPID POP SONGS');
    assert.equal(rec.releases[1].type, 'Single');
  });
});

test('③ 合并式写入：只写发行不抹头像，只写头像不抹发行', async () => {
  await withStore(async (handle) => {
    handle.writeArtistMeta(FULL);
    // 只补发行列表：头像/简介必须留着（两个 TTL 分开抓，谁都不能抹谁）。
    handle.writeArtistMeta({ key: '陶喆', releases: [{ id: 1, name: '新专辑', type: '专辑' }], releasesFetchedAt: 1793500000000 });
    let rec = handle.readArtistMeta(['陶喆']).records['陶喆'];
    assert.equal(rec.avatarUrl, FULL.avatarUrl, '刷新发行不得抹掉头像');
    assert.equal(rec.brief, FULL.brief, '刷新发行不得抹掉简介');
    assert.equal(rec.releases.length, 1, '发行应被替换成新的那一条');
    assert.equal(rec.releases[0].name, '新专辑');

    // 只补头像：发行列表必须留着。
    handle.writeArtistMeta({ key: '陶喆', avatarUrl: 'https://p4.music.126.net/b.jpg', metaFetchedAt: 1793600000000 });
    rec = handle.readArtistMeta(['陶喆']).records['陶喆'];
    assert.equal(rec.avatarUrl, 'https://p4.music.126.net/b.jpg', '头像应更新');
    assert.equal(rec.releases.length, 1, '刷新头像不得抹掉发行列表');
    assert.equal(rec.releases[0].name, '新专辑');
  });
});

test('④ pinned=1 的行，自动抓取写回不得改身份', async () => {
  await withStore(async (handle) => {
    handle.writeArtistMeta(FULL);
    const pinned = handle.pinArtistMeta('陶喆', '5196', '陶佶');
    assert.equal(pinned.ok, true);
    assert.equal(handle.readArtistMeta(['陶喆']).records['陶喆'].pinned, true);

    // 模拟自动抓取「换了个同名艺人」：身份列必须被冻结，内容列照常更新。
    handle.writeArtistMeta({
      key: '陶喆',
      resolvedId: '31213543', // 那个只有 2 首歌的同名号
      resolvedName: '陶喆',
      avatarUrl: 'https://p4.music.126.net/c.jpg',
      musicSize: 2,
    });
    const rec = handle.readArtistMeta(['陶喆']).records['陶喆'];
    assert.equal(rec.resolvedId, '5196', '用户钉过的身份不许被自动抓取改掉');
    assert.equal(rec.resolvedName, '陶佶', '用户钉过的名字同样冻结');
    assert.equal(rec.avatarUrl, 'https://p4.music.126.net/c.jpg', '内容列仍应接受更新');
    assert.equal(rec.musicSize, 2, '量级字段属于内容，不受冻结影响');
  });
});

test('⑤ pinArtistMeta 传空串＝解绑：身份与派生内容一起清空，pinned 仍在', async () => {
  await withStore(async (handle) => {
    handle.writeArtistMeta(FULL);
    handle.pinArtistMeta('陶喆', '', '');
    const rec = handle.readArtistMeta(['陶喆']).records['陶喆'];
    assert.equal(rec.resolvedId, '', '解绑后身份应为空');
    assert.equal(rec.resolvedName, '');
    assert.equal(rec.pinned, true, '解绑不等于恢复自动抓取，用户说过「都不是」就要一直不抓');
    // 身份没了，旧头像/简介/发行就属于「没有这个人」——必须一起清，
    // 否则页面会拿上一位的照片配空身份（比不显示更糟）。
    assert.equal(rec.avatarUrl, '', '解绑必须清头像');
    assert.equal(rec.brief, '', '解绑必须清简介');
    assert.deepEqual(rec.releases, [], '解绑必须清发行列表');
    assert.equal(rec.metaFetchedAt, 0, 'TTL 时间戳也要清，避免拿旧数据当新鲜');
  });
});

test('⑥ markArtistMetaFail 只自增计数，不动身份与内容', async () => {
  await withStore(async (handle) => {
    handle.writeArtistMeta(FULL);
    const first = handle.markArtistMetaFail('陶喆', 'NETWORK');
    assert.equal(first.ok, true);
    assert.equal(first.failCount, 1);
    assert.ok(first.lastFailAt > 0);
    const second = handle.markArtistMetaFail('陶喆', 'RISK_CONTROL');
    assert.equal(second.failCount, 2, '失败次数必须累加（调用方据此做指数退避）');

    const rec = handle.readArtistMeta(['陶喆']).records['陶喆'];
    assert.equal(rec.resolvedId, '5196', '记失败不得动身份');
    assert.equal(rec.avatarUrl, FULL.avatarUrl, '记失败不得动内容');
    assert.equal(rec.failCode, 'RISK_CONTROL', '失败代码应记最后一次');
    assert.equal(rec.failCount, 2);
  });
  // 没写过的键也要能记失败（首抓就失败的场景），行要建得出来。
  await withStore(async (handle) => {
    const res = handle.markArtistMetaFail('新艺人', 'NOT_FOUND');
    assert.equal(res.ok, true);
    assert.equal(res.failCount, 1);
    const rec = handle.readArtistMeta(['新艺人']).records['新艺人'];
    assert.equal(rec.resolvedId, '');
    assert.equal(rec.pinned, false);
  });
});

test('⑦ clearArtistMeta 清空全部行', async () => {
  await withStore(async (handle) => {
    handle.writeArtistMeta([FULL, { key: '卢广仲', resolvedId: '3690', avatarUrl: 'https://x/l.jpg' }]);
    assert.equal(Object.keys(handle.readArtistMeta(['陶喆', '卢广仲']).records).length, 2);
    const cleared = handle.clearArtistMeta();
    assert.equal(cleared.ok, true);
    assert.equal(cleared.removed, 2);
    assert.deepEqual(handle.readArtistMeta(['陶喆', '卢广仲']).records, {});
  });
});

test('⑧ 老库（没有 artist_meta 表）打开后自动补表，且已有数据不受影响', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stellaflix-artist-meta-old-'));
  const filePath = path.join(dir, 'library.db');
  try {
    // 手工造一个「批E 之前」的库：只有 meta 表，没有 artist_meta。
    {
      const { DatabaseSync } = require('node:sqlite');
      const db = new DatabaseSync(filePath);
      db.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '')");
      db.exec("INSERT INTO meta (key, value) VALUES ('probe', 'keep-me')");
      db.close();
    }
    const before = inspectDb(dir, (db) => db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='artist_meta'").all().length);
    assert.equal(before, 0, '前置条件：老库里确实没有这张表');

    const handle = store.createLocalLibraryStore({ filePath: filePath });
    try {
      assert.equal(handle.writeArtistMeta(FULL).ok, true);
      assert.equal(handle.readArtistMeta(['陶喆']).records['陶喆'].resolvedId, '5196');
    } finally {
      handle.close();
    }

    const after = inspectDb(dir, (db) => ({
      table: db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='artist_meta'").all().length,
      row: db.prepare('SELECT resolved_id FROM artist_meta WHERE key=?').get('陶喆'),
      kept: db.prepare("SELECT value FROM meta WHERE key='probe'").get(),
    }));
    assert.equal(after.table, 1, '打开老库应自动建出 artist_meta');
    assert.equal(after.row && after.row.resolved_id, '5196', '写入应真的落盘');
    assert.equal(after.kept && after.kept.value, 'keep-me', '补表不得碰既有数据');
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_e) { /* 系统回收 */ }
  }
});

test('⑨ 钉到另一位时清空上一位的内容（否则新身份会顶着旧头像）', async () => {
  await withStore(async (handle) => {
    handle.writeArtistMeta(FULL);
    handle.pinArtistMeta('陶喆', '31213543', '陶喆'); // 换到另一位同名艺人
    const rec = handle.readArtistMeta(['陶喆']).records['陶喆'];
    assert.equal(rec.resolvedId, '31213543', '身份应换成新的');
    assert.equal(rec.avatarUrl, '', '旧头像属于上一位，必须清');
    assert.deepEqual(rec.releases, [], '旧发行同样要清');
    assert.equal(rec.metaFetchedAt, 0, 'TTL 归零，强制下次重抓');
    assert.equal(rec.pinned, true);
  });
});

test('⑩ unpinArtistMeta 解冻并清空派生数据（「恢复自动」）', async () => {
  await withStore(async (handle) => {
    handle.writeArtistMeta(FULL);
    handle.pinArtistMeta('陶喆', '5196', '陶喆');
    const res = handle.unpinArtistMeta('陶喆');
    assert.equal(res.ok, true);
    assert.equal(res.removed, 1);
    const rec = handle.readArtistMeta(['陶喆']).records['陶喆'];
    assert.equal(rec.pinned, false, '解冻后应恢复自动匹配');
    assert.equal(rec.resolvedId, '');
    assert.equal(rec.avatarUrl, '');
    assert.deepEqual(rec.releases, []);
    assert.equal(rec.failCount, 0, '解冻应连失败计数一起清，否则会立刻被退避挡住');
  });
});
