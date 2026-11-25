'use strict';

/**
 * 契约：封面/歌词的「源无关搜索补齐」。
 * 触发：歌曲缺封面/歌词时，用歌名+歌手在已启用 LX 源聚合搜索取最佳匹配补齐。
 * 目的：艺人/专辑里那些未加入本地库、source 是自定义源（如猪猪音乐云）的歌，
 *       之前因 lxLyricSourceForSong 返回 '' 而直接放弃，现在应能搜到并补齐。
 *       2026-11-08「拉源补齐适配本地」拆闸后，本地歌也走同一通道（严格歌名匹配仍然生效）。
 *
 * 运行：node --test tests/lx-search-fill-frontend.test.js
 */

const test = require('node:test');
const assert = require('node:assert');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function makeSandbox(extra) {
  const picCalls = [];
  const sandbox = Object.assign({
    console,
    JSON, Math, Date, String, Number, Array, Object, Boolean, Promise,
    setTimeout: (fn) => setTimeout(fn, 0),
    customCoverMap: {},
    CUSTOM_COVER_STORE_KEY: 'test-cover-key',
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    document: {
      getElementById: () => null,
      addEventListener: () => {},
      createElement: () => ({ style: {}, classList: { add() {}, remove() {}, contains: () => false } })
    },
    window: {}
  }, extra || {});
  sandbox.apiJson = function (url, opts) {
    if (String(url).indexOf('/api/lx-source/search') === 0) {
      sandbox.__searchCalls = (sandbox.__searchCalls || 0) + 1;
      return Promise.resolve({ ok: true, songs: sandbox.__searchSongs || [] });
    }
    if (url === '/api/lx-source/lyric') {
      const body = opts && opts.body ? JSON.parse(opts.body) : {};
      return Promise.resolve({ ok: true, source: body.source, lyric: '[00:01.00]借到歌词', tlyric: '', rlyric: '', lxlyric: '' });
    }
    if (url === '/api/lx-source/pic') {
      const body = opts && opts.body ? JSON.parse(opts.body) : {};
      picCalls.push(body);
      return Promise.resolve({ ok: true, source: body.source, url: 'https://cover/' + body.source + '/' + (body.musicInfo && body.musicInfo.id || 'x') + '.jpg' });
    }
    return Promise.resolve(null);
  };
  sandbox.__picCalls = picCalls;
  vm.createContext(sandbox);
  // 加载顺序：01（封面跨源借图）→ 00（歌词取词/搜索补齐，引用 cloneLyricLines / normalizeStageLyricText）
  // → 09（normalizeStageLyricText，被 00 的 attachLyricTranslations 引用）→ 06（cloneLyricLines，被 00 的 parse 链引用）。
  // 不加载则 fetchLyric 的解析链会在 parseLyricResponseToOriginalState 抛 ReferenceError，使搜索补齐的歌词行被静默吞掉。
  vm.runInContext(read('public/js/modules/05-playback/01-cover-custom-map.js'), sandbox, { filename: '01-cover-custom-map.js' });
  vm.runInContext(read('public/js/modules/06-lyrics/00-lyrics-fetch-parse.js'), sandbox, { filename: '00-lyrics-fetch-parse.js' });
  vm.runInContext(read('public/js/modules/02-visual/09-lyrics-payloads.js'), sandbox, { filename: '09-lyrics-payloads.js' });
  vm.runInContext(read('public/js/modules/05-playback/06-track-detail-lyrics-actions.js'), sandbox, { filename: '06-track-detail-lyrics-actions.js' });
  return sandbox;
}

const flush = () => new Promise((r) => setTimeout(r, 50));

const SEARCH_MATCH = [
  { source: 'wy', id: '777', name: 'Test', singer: 'Artist', pic: 'https://s/raw.jpg' },
  { source: 'tx', id: '888', name: 'Test', singer: 'Other', pic: 'https://s/other.jpg' }
];

test('pickBestSearchMatch：歌名精确匹配 + 歌手命中优先；歌名不符返回 null', () => {
  const sb = makeSandbox();
  const song = { name: 'Test', artist: 'Artist' };
  const best = sb.pickBestSearchMatch(SEARCH_MATCH, song);
  assert.strictEqual(best.source, 'wy', '歌手命中的 wy 应优先于歌手不符的 tx');
  assert.strictEqual(sb.pickBestSearchMatch([{ name: 'Different', singer: 'Artist' }], song), null, '歌名不符应返回 null（宁可留白也不错配）');
});

test('fetchLxLyricViaSearch：自定义源歌 + 歌名歌手 → 搜索取词成功', async () => {
  const sb = makeSandbox({ __searchSongs: SEARCH_MATCH });
  const song = { id: 'z1', name: 'Test', artist: 'Artist', source: 'zhuzhu', cover: '' };
  const r = await sb.fetchLxLyricViaSearch(song);
  assert.ok(r && r.lyric && r.lyric.indexOf('借到歌词') >= 0, '应通过搜索借到歌词');
});

test('fetchLxLyricViaSearch：本地歌拆闸后也能经搜索借词（11-08 裁定）', async () => {
  const sb = makeSandbox({ __searchSongs: SEARCH_MATCH });
  const song = { id: 'l1', name: 'Test', artist: 'Artist', source: 'local', localKey: 'k' };
  const r = await sb.fetchLxLyricViaSearch(song);
  assert.ok(r && r.lyric && r.lyric.indexOf('借到歌词') >= 0, '本地歌应能经聚合搜索借到歌词');
  assert.strictEqual(sb.__searchCalls || 0, 1, '本地歌应发起一次 /api/lx-source/search');
});

test('fetchLxLyricViaSearch：搜索无匹配 → 返回 null（不借词）', async () => {
  const sb = makeSandbox({ __searchSongs: [{ name: 'NoMatch', singer: 'X' }] });
  const song = { id: 'z2', name: 'Test', artist: 'Artist', source: 'zhuzhu' };
  const r = await sb.fetchLxLyricViaSearch(song);
  assert.strictEqual(r, null, '无歌名匹配应返回 null');
});

test('songCoverSrc + 自定义源歌：首次空串 → 经搜索借到封面回填', async () => {
  const sb = makeSandbox({ __searchSongs: SEARCH_MATCH });
  const song = { id: 'z1', name: 'Test', artist: 'Artist', source: 'zhuzhu', cover: '' };
  const first = sb.songCoverSrc(song, 400);
  assert.strictEqual(first, '', '无 cover 时首次同步返回空串');
  await flush(); // 封面搜索补齐是异步链：songCoverSrc 同步返回空串，搜索在后续 tick 完成
  assert.ok((sb.__searchCalls || 0) >= 1, '应发起搜索补齐');
  // 封面来自搜索命中结果的 pic 直链（LX 源无 pic action，/api/lx-source/pic 恒返空，故取 best.pic）
  assert.strictEqual(song.cover, 'https://s/raw.jpg', '借到封面后应回填 song.cover（取命中源 wy 的 pic 直链）');
  const second = sb.songCoverSrc(song, 400);
  assert.ok(second.startsWith('https://s/raw.jpg'), '二次 songCoverSrc 应返回借来的封面');
});

test('songCoverSrc + 自定义源歌：本地歌不搜索、始终空串', async () => {
  const sb = makeSandbox({ __searchSongs: SEARCH_MATCH });
  const song = { id: 'l1', name: 'Test', artist: 'Artist', source: 'local', localKey: 'k', cover: '' };
  sb.songCoverSrc(song, 400);
  await flush();
  assert.strictEqual(sb.songCoverSrc(song, 400), '', '本地歌不应借图');
  assert.strictEqual(sb.__searchCalls || 0, 0, '本地歌不应搜索');
});

test('fetchLyric：自定义源（无 LX 映射）歌经搜索补齐歌词', async () => {
  const sb = makeSandbox({ __searchSongs: SEARCH_MATCH });
  const song = { id: 'z1', name: 'Test', artist: 'Artist', source: 'zhuzhu', cover: '' };
  // 歌词管线外函数桩（仅用于观察是否补齐，不校验渲染细节）
  sb.trackSwitchToken = 'TOK';
  sb.readPersistentLyricCache = () => Promise.resolve(null);
  sb.refreshPersistentLyricCache = () => {};
  sb.writePersistentLyricCache = () => {};
  sb.setOriginalLyricsState = (lines) => { sb.__lyricLines = lines; };
  sb.applyPreferredLyricsForCurrent = () => {};
  sb.withLyricFallbackForSong = (s, lines) => lines || [];
  sb.cancelPendingTrackFallbackLyrics = () => {};
  sb.currentLyricSong = () => song;
  sb.shouldRetryStartupLyricFetch = () => false;
  sb.scheduleStartupLyricFetchRetry = () => {};
  await sb.fetchLyric(song, 'TOK', 0);
  assert.ok(Array.isArray(sb.__lyricLines) && sb.__lyricLines.length > 0, '应经搜索补齐出歌词行');
  assert.ok(sb.__lyricLines.some((l) => String(l.text || '').indexOf('借到歌词') >= 0), '歌词内容应来自搜索借词');
});
