'use strict';

// quick-check 的本地曲库持久化守卫。历史同名用例依赖已删除的 desktop/local-music-library，
// 这里按现行架构（desktop/local-library-store.js 的真实 SQLite 层）重写：
//   ① 扫描落库 + 解析结果（标签/封面/歌词）写入；
//   ② 关闭句柄模拟应用退出；
//   ③ 用同一路径新开句柄，验证三类数据跨「重启」仍在，且形状与渲染层快照一致。
// 运行：node --test tests/local-music-library-persistence.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const storeModule = require('../desktop/local-library-store.js');

/** 伪 PNG：仅要求 data URL 能逐字节往返，不追求可解码。 */
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

/** 最小 FLAC 容器：STREAMINFO + VORBIS_COMMENT(TITLE/ARTIST/ALBUM/LYRICS) + PICTURE。 */
function buildFlac() {
  const u32le = (v) => { const o = Buffer.alloc(4); o.writeUInt32LE(v >>> 0, 0); return o; };
  const u32be = (v) => { const o = Buffer.alloc(4); o.writeUInt32BE(v >>> 0, 0); return o; };
  const header = (type, last, len) => Buffer.from([(last ? 0x80 : 0) | (type & 0x7f), (len >>> 16) & 0xff, (len >>> 8) & 0xff, len & 0xff]);
  const block = (type, last, body) => Buffer.concat([header(type, last, body.length), body]);
  const streamInfo = Buffer.alloc(34);
  streamInfo.writeUInt16BE(4096, 0);
  streamInfo.writeUInt16BE(4096, 2);
  streamInfo[10] = 0x0a;
  streamInfo[11] = 0xc4;
  streamInfo[12] = 0x40;
  const vendor = Buffer.from('sf', 'utf8');
  // 长度前缀必须按 UTF-8 实际字节数写，不能凭字符数估算（中文一字三字节）。
  const vtag = (text) => { const b = Buffer.from(text, 'utf8'); return [u32le(b.length), b]; };
  const vorbisBody = Buffer.concat([
    u32le(vendor.length), vendor, u32le(4),
    ...vtag('TITLE=持久标题'),
    ...vtag('ARTIST=持久艺人'),
    ...vtag('ALBUM=持久专辑'),
    ...vtag('LYRICS=持久歌词'),
  ]);
  const png = PNG_BYTES;
  const mime = Buffer.from('image/png', 'ascii');
  const pictureBody = Buffer.concat([
    u32be(3), u32be(mime.length), mime, u32be(0), u32be(64), u32be(64), u32be(24), u32be(0), u32be(png.length), png,
  ]);
  return Buffer.concat([
    Buffer.from('fLaC', 'ascii'),
    block(0, false, streamInfo),
    block(4, false, vorbisBody),
    block(6, true, pictureBody),
  ]);
}

test('SQLite 曲库跨句柄重启：标签、封面、歌词仍在且形状不变', async () => {
  assert.equal(storeModule.isLocalLibraryStoreSupported(), true, '当前运行环境必须支持 node:sqlite');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stellaflix-libpersist-'));
  const dbPath = path.join(dir, 'library.db');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stellaflix-libpersist-root-'));
  try {
    const flac = buildFlac();
    const abs = path.join(root, 'track.flac');
    fs.writeFileSync(abs, flac);
    const size = flac.length;
    const mtime = fs.statSync(abs).mtimeMs;
    const pathKey = storeModule.normalizeStorePathKey(abs);
    const fingerprint = storeModule.makeStoreFingerprint(pathKey, size, mtime);
    const songKey = `${abs}:${size}:${mtime}`;
    const coverDataUrl = 'data:image/png;base64,' + PNG_BYTES.toString('base64');

    // ---- 第一次「运行」：扫描落库 + 解析结果写入。
    let row1 = null;
    const first = storeModule.createLocalLibraryStore({ filePath: dbPath });
    try {
      const synced = await first.syncRoot({
        folderPath: root,
        scanMode: 'full',
        truncated: false,
        directories: [{ rel: '', mtime }],
        files: [{ rel: 'track.flac', pathKey, songKey, name: 'track.flac', ext: '.flac', mime: 'audio/flac', isAudio: true, size, mtime }],
      });
      assert.equal(synced.ok, true, '扫描应落库成功');
      assert.equal(synced.total, 1);

      const indexed = first.saveIndexRecords(root, [{
        key: songKey,
        fileSignature: fingerprint,
        name: '持久标题',
        artist: '持久艺人',
        album: '持久专辑',
        genre: 'Jazz',
        duration: 123.5,
        localMetadataLoaded: true,
        updatedAt: 7,
      }]);
      assert.equal(indexed.ok, true, '索引记录应写入');
      assert.equal(indexed.saved, 1, '应命中刚扫到的那一行');

      assert.equal(first.writeAssetRecord({
        id: songKey,
        name: 'track.flac',
        localCoverThumbDataUrl: coverDataUrl,
        localCoverSource: 'embedded',
        localMetadataLoaded: true,
      }).ok, true);

      assert.equal(first.writeLyricRecord({
        id: songKey,
        localLyricText: '[00:00.00]持久歌词',
        localLyricSource: 'tag',
        localMetadataLoaded: true,
      }).ok, true);

      const loaded1 = first.loadRoot(root);
      assert.equal(loaded1.ok, true);
      const row1Found = loaded1.files.find((f) => f.song_key === songKey);
      assert.ok(row1Found, '应能按 song_key 找回文件行');
      row1 = row1Found;
      assert.equal(row1.name, 'track.flac', '扫描写入的文件名不得被标签覆盖');
      assert.equal(row1.title, '持久标题', '标签标题应在库内可见');
      assert.equal(row1.artist, '持久艺人', '标签应在库内可见');
      assert.equal(row1.duration, 123.5);
      assert.equal(Number(row1.metadata_loaded), 1, 'index 判据列必须置位，否则渲染层看不见标签');
    } finally {
      first.close();
    }

    // ---- 第二次「运行」：仅凭磁盘上的库恢复，不再解析任何东西。
    const second = storeModule.createLocalLibraryStore({ filePath: dbPath });
    try {
      assert.equal(second.getStatus().available, true, '重启后库应可用');
      assert.deepEqual(second.listRoots().roots, [root], '根目录记录必须活过重启');

      const loaded2 = second.loadRoot(root);
      assert.equal(loaded2.ok, true);
      assert.equal(loaded2.indexSavedAt > 0, true, 'index_saved_at 必须落盘，否则水合拿不到索引');
      const row2 = loaded2.files.find((f) => f.song_key === songKey);
      assert.ok(row2, '重启后仍应找回同一行');
      assert.equal(row2.name, 'track.flac', '文件级 name 必须保留');
      assert.equal(row2.title, '持久标题', '标题应来自持久化索引');
      assert.equal(row2.artist, '持久艺人');
      assert.equal(row2.album, '持久专辑');
      assert.equal(row2.genre, 'Jazz');
      assert.equal(row2.duration, 123.5);
      assert.equal(Number(row2.metadata_loaded), 1);
      assert.equal(row2.path_key, row1.path_key, '路径键不得在重启往返中漂移');

      const assets2 = second.readAssetRecords([songKey]);
      assert.equal(assets2.ok, true);
      assert.ok(assets2.records[songKey], '封面资产必须跨重启存活');
      assert.equal(assets2.records[songKey].localCoverThumbDataUrl, coverDataUrl, '封面 data URL 应逐字节还原');
      assert.equal(assets2.records[songKey].localCoverSource, 'embedded');

      const lyrics2 = second.readLyricRecords([songKey]);
      assert.equal(lyrics2.ok, true);
      assert.ok(lyrics2.records[songKey], '歌词缓存必须跨重启存活');
      assert.equal(lyrics2.records[songKey].localLyricText, '[00:00.00]持久歌词');
      assert.equal(lyrics2.records[songKey].localLyricSource, 'tag');
    } finally {
      second.close();
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
