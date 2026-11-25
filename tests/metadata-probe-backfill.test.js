'use strict';

/**
 * 封面/歌词拉源补齐（主人 11-08 三裁定：懒补+批补 / 视觉控制台入口 / 本地落 SQLite）契约测试。
 *
 * 覆盖：
 *   ① 探针 probeTrackMetadata 字段判定（纯函数，不发网络）。
 *   ② 闸门拆除断言（证伪）：本地歌能走聚合搜索补齐通道（拆闸前恒 return null）。
 *   ③ maybeFetchLxCover 本地闸收窄：仅「当前播放的本地曲」放行，列表渲染不发网络。
 *   ④ 批补引擎：scanGaps 统计 / 串行批补 / 本地落库形状 / 失败负缓存 / 可停。
 *   ⑤ 水合回灌 online 封面分支：'online' 资产进 song.cover，内嵌照旧进 localCoverDataUrl。
 *
 * 全部加载真实生产源码（vm 切片/整文件），不手搓模拟实现。
 * 运行：node --test tests/metadata-probe-backfill.test.js
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const PROBE_SRC = read('public/js/modules/06-lyrics/14-metadata-probe.js');
const BACKFILL_SRC = read('public/js/modules/06-lyrics/15-metadata-backfill.js');
const LYRIC_SRC = read('public/js/modules/06-lyrics/00-lyrics-fetch-parse.js');
const COVER_SRC = read('public/js/modules/05-playback/01-cover-custom-map.js');
const BLOCK2 = read('public/js/modules/04-shelf/11-local-track-map.js');
const ENGINE_SRC = read('public/js/modules/04-shelf/13-local-library-engine.js');

const ONLINE_PIC = 'https://cdn.example/cover.jpg';
const LYRIC_TEXT = '[00:01.00]测试歌词';

function stripHeader(src) {
  const lines = src.split('\n');
  let i = 0;
  while (i < lines.length && (lines[i].startsWith('//') || lines[i].trim() === '')) i += 1;
  return lines.slice(i).join('\n');
}

/* ---------------------------------------------------------------- ① 探针 */

function makeProbeSandbox(customCover) {
  const ctx = {
    Object, String, Boolean,
    getCustomCoverForSong: () => customCover || '',
  };
  vm.runInNewContext(PROBE_SRC, ctx);
  return ctx;
}

test('① 探针：本地内嵌齐全 → hasCover/hasLyric 真；缺歌名 → 不可补', () => {
  const ctx = makeProbeSandbox();
  const full = ctx.probeTrackMetadata({
    type: 'local', localKey: 'k1', name: '东风破', artist: '周杰伦',
    localCoverDataUrl: 'data:image/jpeg;base64,AAAA', localLyricText: LYRIC_TEXT,
  });
  assert.equal(full.hasCover, true);
  assert.equal(full.coverSource, 'embedded');
  assert.equal(full.hasLyric, true);
  assert.equal(full.isLocal, true);
  assert.equal(full.canBackfill, true);

  const blank = ctx.probeTrackMetadata({ type: 'local', localKey: 'k2' });
  assert.equal(blank.hasCover, false);
  assert.equal(blank.hasLyric, false);
  assert.equal(blank.canBackfill, false, '无歌名的歌搜不了，宁可留白');
});

test('① 探针：自定义封面优先于在线/内嵌；在线歌判 online', () => {
  const ctx = makeProbeSandbox('data:image/png;base64,CUSTOM');
  const p = ctx.probeTrackMetadata({
    name: '歌', artist: '人', cover: 'https://x/a.jpg', localCoverDataUrl: 'data:image/jpeg;base64,AAAA',
  });
  assert.equal(p.coverSource, 'custom', '自定义封面优先级最高');
  assert.equal(p.hasLyric, false);
});

/* ------------------------------------------------- ② 闸门拆除（证伪） */

// 切片：lxMatchNorm → fetchLxCoverViaSearch 结束（persistentLyricCacheKey 之前）。
const LS = LYRIC_SRC.indexOf('function lxMatchNorm');
const LE = LYRIC_SRC.indexOf('function persistentLyricCacheKey');
assert.ok(LS >= 0 && LE > LS, '搜索补齐切片接缝缺失');
const SEARCH_SLICE = LYRIC_SRC.slice(LS, LE);

function makeSearchSandbox(searchResponse, lyricPayload) {
  const ctx = {
    Object, String, Array, Promise, Date, Math,
    apiJson: (url) => {
      if (String(url).indexOf('/api/lx-source/search') === 0) return Promise.resolve(searchResponse);
      return Promise.resolve(null);
    },
    fetchLxLyricPayload: () => Promise.resolve(lyricPayload || null),
    // fetchLxCoverUrl 故意不定义：验证 fetchLxCoverViaSearch 的 pic 直链主通道不受影响
  };
  vm.runInNewContext(SEARCH_SLICE, ctx);
  return ctx;
}

test('② 拆闸证伪：本地歌也能经聚合搜索补到歌词与封面（拆闸前恒 null）', async () => {
  const ctx = makeSearchSandbox(
    { songs: [{ name: '罗生门', singer: '梨冻紧', source: 'wy', songmid: '1', pic: ONLINE_PIC }] },
    { lyric: LYRIC_TEXT }
  );
  const localSong = { type: 'local', localKey: 'k', name: '罗生门', artist: '梨冻紧' };
  const lyric = await ctx.fetchLxLyricViaSearch(localSong);
  assert.ok(lyric && lyric.lyric === LYRIC_TEXT, '本地歌应能借搜索通道补词');
  const pic = await ctx.fetchLxCoverViaSearch(localSong);
  assert.equal(pic, ONLINE_PIC, '本地歌应能借搜索通道补封面（best.pic 直链）');
});

test('② 严格匹配不破：歌名归一不相等 → 不回填（宁可留白）', async () => {
  const ctx = makeSearchSandbox(
    { songs: [{ name: '完全不同的歌', singer: '某人', source: 'wy', songmid: '2', pic: ONLINE_PIC }] },
    { lyric: LYRIC_TEXT }
  );
  const out = await ctx.fetchLxCoverViaSearch({ type: 'local', localKey: 'k', name: '罗生门', artist: '梨冻紧' });
  assert.equal(out, null, '歌名不匹配必须留白');
});

/* ------------------------------------------ ③ maybeFetchLxCover 本地闸收窄 */

const CS = COVER_SRC.indexOf('function metaBackfillIsCurrentLocalSong');
const CE = COVER_SRC.indexOf('function songCoverSrc');
assert.ok(CS >= 0 && CE > CS, 'maybeFetchLxCover 切片接缝缺失');
const COVER_SLICE = COVER_SRC.slice(CS, CE);

function makeCoverBorrowSandbox(opts) {
  const calls = { searched: 0, persisted: [] };
  const ctx = {
    Object, String, Promise,
    _lxCoverResolved: Object.create(null),
    _lxCoverInflight: Object.create(null),
    songCustomCoverKey: (song) => 'local:' + (song.localKey || 'x'),
    fetchLxCoverUrl: () => Promise.resolve(null), // 直取通道恒空 → 走搜索
    fetchLxCoverViaSearch: (song) => { calls.searched++; return Promise.resolve(opts.searchResult || null); },
    triggerLxCoverRefresh: () => {},
    window: {
      currentLocalSong: opts.currentLocalSong || null,
      playQueue: opts.playQueue || [], currentIdx: opts.currentIdx != null ? opts.currentIdx : -1,
      stellaMetaBackfill: { persistLocalCover: (song, url) => { calls.persisted.push({ song, url }); } },
    },
    __calls: calls,
  };
  vm.runInNewContext(COVER_SLICE + '\nthis.borrow = maybeFetchLxCover;', ctx);
  return ctx;
}

const tick = () => new Promise((r) => setTimeout(r, 0));

test('③ 当前播放的本地曲 → 放行借图，命中后回调落库钩子', async () => {
  const song = { type: 'local', localKey: 'k1', name: '歌一' };
  const ctx = makeCoverBorrowSandbox({ currentLocalSong: song, searchResult: ONLINE_PIC });
  ctx.borrow(song);
  await tick(); await tick();
  assert.equal(song.cover, ONLINE_PIC, '当前曲应被回填 song.cover');
  assert.equal(ctx.__calls.persisted.length, 1, '本地曲命中应触发落库钩子');
  assert.equal(ctx.__calls.persisted[0].url, ONLINE_PIC);
});

test('③ 非当前的本地曲（列表渲染场景）→ 不联网，不发搜索', async () => {
  const song = { type: 'local', localKey: 'k2', name: '歌二' };
  const ctx = makeCoverBorrowSandbox({ currentLocalSong: null, playQueue: [], currentIdx: -1, searchResult: ONLINE_PIC });
  ctx.borrow(song);
  await tick(); await tick();
  assert.equal(ctx.__calls.searched, 0, '列表渲染绝不能触发搜索风暴');
  assert.equal(song.cover, undefined);
  assert.equal(ctx.__calls.persisted.length, 0);
});

test('③ 在线曲行为不回归：非当前也照常借图（既有语义）', async () => {
  const song = { source: 'wy', songmid: '9', name: '在线歌' };
  const ctx = makeCoverBorrowSandbox({ searchResult: ONLINE_PIC });
  ctx.borrow(song);
  await tick(); await tick();
  assert.equal(song.cover, ONLINE_PIC, '在线借图原有行为不变');
});

/* ------------------------------------------------------- ④ 批补引擎 */

function makeEngineSandbox(pool, stubs) {
  const writes = { assets: [], lyrics: [] };
  const ctx = {
    Object, String, Array, Promise, Date, Math, setTimeout,
    console: { warn() {}, log() {} },
    window: null,
    probeTrackMetadata,
    metaProbeIsLocalSong,
    songCustomCoverKey: (song) => song.localKey ? 'local:' + song.localKey : (song.source || 'x') + ':' + (song.songmid || song.id),
    getFoliaCatalogSongs: () => pool,
    fetchLxCoverViaSearch: (song) => Promise.resolve(stubs.coverFor ? (stubs.coverFor(song) || null) : null),
    fetchLxLyricViaSearch: (song) => Promise.resolve(stubs.lyricFor ? (stubs.lyricFor(song) || null) : null),
    callLocalLibraryDb: (method, rows) => {
      if (method === 'writeLocalLibraryDbAssets') writes.assets.push(...rows);
      if (method === 'writeLocalLibraryDbLyrics') writes.lyrics.push(...rows);
      return Promise.resolve({ ok: true });
    },
    triggerLxCoverRefresh: () => {},
    applyFetchedLyricResponse: () => ({}),
    trackSwitchToken: 1,
  };
  ctx.window = ctx; // 引擎里 window.playQueue / window.stellaMetaBackfill 都指全局（装载前挂好）
  vm.runInNewContext(BACKFILL_SRC, ctx);
  ctx.__writes = writes;
  return ctx;
}

const LOCAL_FULL = { type: 'local', localKey: 'lk1', name: '齐全歌', artist: 'A', localCoverDataUrl: 'data:image/jpeg;base64,A', lyric: '词' };
const LOCAL_NO_COVER = { type: 'local', localKey: 'lk2', name: '缺封面歌', artist: 'B', lyric: '词' };
const LOCAL_NO_LYRIC = { type: 'local', localKey: 'lk3', name: '缺歌词歌', artist: 'C', localCoverDataUrl: 'data:image/jpeg;base64,C' };
const ONLINE_MISSING = { source: 'wy', songmid: 'w1', name: '在线缺歌', artist: 'D' };

test('④ scanGaps：只统计可搜的缺失，齐全歌与无歌名歌不计数', () => {
  const ctx = makeEngineSandbox(
    [LOCAL_FULL, LOCAL_NO_COVER, LOCAL_NO_LYRIC, ONLINE_MISSING, { type: 'local', localKey: 'lk9' }],
    {}
  );
  const gaps = ctx.scanMetaBackfillGaps();
  assert.equal(gaps.total, 5);
  assert.equal(gaps.noCover, 2, '缺封面=缺封面歌+在线缺歌');
  assert.equal(gaps.noLyric, 2, '缺歌词=缺歌词歌+在线缺歌');
  assert.equal(gaps.missing, 3, '任一缺失都算：缺封面歌+缺歌词歌+在线缺歌');
  assert.equal(gaps.unsearchable, 1, '无歌名的本地歌进 unsearchable');
});

test('④ 批补：串行补齐 + 本地曲落库（assets/lyrics 带 online 来源）', async () => {
  const ctx = makeEngineSandbox([LOCAL_FULL, LOCAL_NO_COVER, LOCAL_NO_LYRIC], {
    coverFor: (s) => (s.localKey === 'lk2' ? ONLINE_PIC : null),
    lyricFor: (s) => (s.localKey === 'lk3' ? { lyric: LYRIC_TEXT } : null),
  });
  ctx.METABACKFILL_BATCH_DELAY_MS = 0;
  const progress = [];
  const res = await ctx.runMetaBackfillBatch({ onProgress: (p) => progress.push(p.done) });
  assert.equal(res.ok, true);
  assert.equal(res.done, 2, '齐全歌不进批队');
  assert.equal(res.cover, 1);
  assert.equal(res.lyric, 1);
  assert.ok(progress.length >= 2, '进度有回调');
  // 齐全歌不被覆盖
  assert.equal(LOCAL_FULL.cover, undefined, '已有内嵌封面的歌不得被联网覆盖');
  // 落库形状
  assert.equal(ctx.__writes.assets.length, 1);
  assert.equal(ctx.__writes.assets[0].id, 'lk2');
  assert.equal(ctx.__writes.assets[0].localCoverSource, 'online');
  assert.equal(ctx.__writes.lyrics.length, 1);
  assert.equal(ctx.__writes.lyrics[0].id, 'lk3');
  assert.equal(ctx.__writes.lyrics[0].localLyricSource, 'online');
  // 内存回填
  assert.equal(LOCAL_NO_COVER.cover, ONLINE_PIC);
  assert.equal(LOCAL_NO_LYRIC.lyric, LYRIC_TEXT);
});

test('④ 失败负缓存：没搜到的歌 10 分钟内不重复打（force 才重试）', async () => {
  const ctx = makeEngineSandbox([ONLINE_MISSING], { coverFor: () => null, lyricFor: () => null });
  const first = await ctx.backfillSongMetadata(ONLINE_MISSING);
  assert.equal(first.cover, false);
  assert.equal(first.lyric, false);
  const second = await ctx.backfillSongMetadata(ONLINE_MISSING);
  assert.equal(second.cooldown, true, '冷却期内应直接跳过');
  const forced = await ctx.backfillSongMetadata(ONLINE_MISSING, { force: true });
  assert.equal(forced.cooldown, false, 'force 应忽略冷却');
});

test('④ 可停：stopBatch 后在下一首边界停，stopped=true', async () => {
  const pool = [];
  for (let i = 0; i < 6; i++) pool.push({ type: 'local', localKey: 's' + i, name: '批量' + i });
  const ctx = makeEngineSandbox(pool, { coverFor: () => ONLINE_PIC });
  ctx.METABACKFILL_BATCH_DELAY_MS = 0;
  const p = ctx.runMetaBackfillBatch({});
  await Promise.resolve(); await Promise.resolve(); // 让首曲开跑
  ctx.stopMetaBackfillBatch();
  const res = await p;
  assert.equal(res.ok, true);
  assert.equal(res.stopped, true, '应报告 stopped');
  assert.ok(res.done < 6, '不应跑完全部（实际 done=' + res.done + '）');
});

/* --------------------------------------------- ⑤ 水合回灌 online 封面分支 */

function audioFile(name) {
  const fullPath = 'C:\\Music\\' + name;
  return {
    name, fullPath, filePath: fullPath,
    url: 'http://127.0.0.1:3000/api/local-file?token=x&path=' + encodeURIComponent(fullPath),
    relativePath: name, webkitRelativePath: name, size: 1, lastModified: 2, type: 'audio/flac',
  };
}

function loadEngine(assetsFor) {
  const context = {
    Array, Blob, Error, Intl, Math, Number, Object, Promise, String, TextDecoder, Uint8Array, atob,
    console: { warn: () => {} },
    hydrateCustomCover: (song) => song,
    playQueue: [], currentIdx: -1,
    callLocalLibraryDb: (method, a) => {
      if (method === 'loadLocalLibraryDbRoot') {
        return Promise.resolve({
          ok: true, savedAt: 1, index: { records: {} },
          files: [audioFile('song-a.flac')],
        });
      }
      if (method === 'readLocalLibraryDbAssets') return Promise.resolve({ ok: true, records: assetsFor(a) });
      return Promise.resolve(null);
    },
  };
  vm.runInNewContext(
    stripHeader(BLOCK2) + '\n' + stripHeader(ENGINE_SRC)
      + '\nthis.api = { hydrateLocalLibraryRoot, getLocalLibraryTracks };',
    context
  );
  return context;
}

test('⑤ 水合回灌：online 资产 → song.cover；内嵌资产 → localCoverDataUrl', async () => {
  // 在线补齐封面：localCoverSource='online'，存 https 直链 → 应进 song.cover
  const onlineCtx = loadEngine((keys) => {
    const rec = {};
    keys.forEach((k) => { rec[k] = { localCoverThumbDataUrl: ONLINE_PIC, localCoverSource: 'online' }; });
    return rec;
  });
  await onlineCtx.api.hydrateLocalLibraryRoot('C:\\Music');
  const onlineTrack = onlineCtx.api.getLocalLibraryTracks()[0];
  assert.equal(onlineTrack.cover, ONLINE_PIC, 'online 资产回灌进 song.cover');
  assert.ok(!onlineTrack.localCoverDataUrl, '不得占用内嵌字段语义');

  // 内嵌封面（source 缺省）照旧进 localCoverDataUrl
  const embeddedCtx = loadEngine((keys) => {
    const rec = {};
    keys.forEach((k) => { rec[k] = { localCoverThumbDataUrl: 'data:image/jpeg;base64,EMBED' }; });
    return rec;
  });
  await embeddedCtx.api.hydrateLocalLibraryRoot('C:\\Music');
  const embeddedTrack = embeddedCtx.api.getLocalLibraryTracks()[0];
  assert.equal(embeddedTrack.localCoverDataUrl, 'data:image/jpeg;base64,EMBED');
  assert.equal(embeddedTrack.cover, undefined);
});

// probeTrackMetadata 在本文件的 sandbox 间共享：预先在 Node 侧加载一份真实实现
const _probeCtx = { Object, String, Boolean };
vm.runInNewContext(PROBE_SRC, _probeCtx);
const probeTrackMetadata = _probeCtx.probeTrackMetadata;
const metaProbeIsLocalSong = _probeCtx.metaProbeIsLocalSong;
