'use strict';

/**
 * 契约：歌曲自身无封面（song.cover 为空，且非自定义封面）时，songCoverSrc 应通过
 * 跨源借图机制异步调用 /api/lx-source/pic 借封面，回填 song.cover，
 * 使后续同步 songCoverSrc 命中、且当前播放曲的 #thumb-cover 重绘。
 *
 * 借图请求体契约与歌词完全一致：{ source, musicInfo }（source 来自 lxLyricSourceForSong）。
 * 本地/汽水/Spotify/lx 自定义源（lxLyricSourceForSong 返回 ''）不发网络。
 *
 * 注意 2026-11-14「封面延迟」：pic 恒返空的规范源（wy/tx/kw/kg/mg）在 maybeFetchLxCover 里
 * 跳过第一阶段直取、直接走搜索补齐（权威用例见 tests/lx-metadata-latency.test.js）。
 * 本文件钉的是直取通道本身，因此统一用 provider 别名源（netease→wy）：
 * 它同样映射到 lx 源、会真实发出 /api/lx-source/pic，但不在跳过表键位上。
 * （生产里这类别名源的 /pic 常因上游恒空而白跑一趟，最终仍靠搜索兜底；
 *   规范源的「跳过直取」语义由 tests/lx-metadata-latency.test.js 单独钉死。）
 *
 * 运行：node --test tests/lx-cover-frontend-wiring.test.js
 */

const test = require('node:test');
const assert = require('node:assert');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function makeSandbox(opts) {
  opts = opts || {};
  const picCalls = [];
  // 可被覆盖的封面渲染桩：默认记录调用，便于断言回填后是否重绘三个渲染点
  const coverRefreshCalls = { setControlCoverSrc: [], loadCoverFromUrl: [] };
  const sandbox = {
    console,
    JSON, Math, Date, String, Number, Array, Object, Boolean, Promise,
    setTimeout: (fn) => setTimeout(fn, 0),
    customCoverMap: {},
    CUSTOM_COVER_STORE_KEY: 'test-cover-key',
    trackSwitchToken: opts.trackSwitchToken || 'tok-cur',
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    // 默认无元素；若 opts.elements 提供则按 id 返回对应假元素
    document: {
      getElementById: (id) => (opts.elements && opts.elements[id]) || null,
      addEventListener: () => {},
      createElement: () => ({ style: {}, classList: { add() {}, remove() {}, contains: () => false } })
    },
    window: {},
    // 桩：底部导航「专辑详情」容器重绘
    setControlCoverSrc: function (src) { coverRefreshCalls.setControlCoverSrc.push(src); },
    // 桩：now-playing 主背景（WebGL 涟漪封面）重绘
    loadCoverFromUrl: function (src, o) { coverRefreshCalls.loadCoverFromUrl.push({ src: src, opts: o }); }
  };
  if (typeof opts.currentCoverSong === 'function') sandbox.currentCoverSong = opts.currentCoverSong;
  // 模拟后端 /api/lx-source/pic：按 source 返回一个 http(s) 封面 URL
  sandbox.apiJson = function (url, o) {
    if (url === '/api/lx-source/pic') {
      const body = o && o.body ? JSON.parse(o.body) : {};
      picCalls.push({ url, body });
      const src = body.source;
      return Promise.resolve({ ok: true, source: src, url: 'https://cover/' + src + '/' + (body.musicInfo && body.musicInfo.id || 'x') + '.jpg' });
    }
    return Promise.resolve(null);
  };
  sandbox.__picCalls = picCalls;
  sandbox.__coverRefreshCalls = coverRefreshCalls;
  vm.createContext(sandbox);
  vm.runInContext(read('public/js/modules/05-playback/01-cover-custom-map.js'), sandbox, { filename: '01-cover-custom-map.js' });
  vm.runInContext(read('public/js/modules/06-lyrics/00-lyrics-fetch-parse.js'), sandbox, { filename: '00-lyrics-fetch-parse.js' });
  return sandbox;
}

const flush = () => new Promise((r) => setTimeout(r, 50));

test('无 cover 的 netease 歌曲（别名→wy）：首次同步返回空串，借图后回填 song.cover 且二次命中', async () => {
  const sb = makeSandbox();
  const song = { id: '999', name: 'Test', artist: 'Artist', source: 'netease', cover: '' };

  // 首次：同步返回空串（尚未借到），但同时触发了异步借图
  const first = sb.songCoverSrc(song, 400);
  assert.strictEqual(first, '', '无 cover 时首次同步应返回空串');
  assert.strictEqual(sb.__picCalls.length, 1, '应已发起一次 /api/lx-source/pic 请求');
  assert.strictEqual(sb.__picCalls[0].url, '/api/lx-source/pic', '请求路径应为 /api/lx-source/pic');
  assert.strictEqual(sb.__picCalls[0].body.source, 'wy', '请求体 source 应为 wy（来自 lxLyricSourceForSong）');
  assert.strictEqual(sb.__picCalls[0].body.musicInfo.id, '999', '请求体 musicInfo.id 应为歌曲 id');

  await flush();

  // 二次：借到的封面已回填 song.cover，同步 songCoverSrc 命中
  const second = sb.songCoverSrc(song, 400);
  assert.strictEqual(song.cover, 'https://cover/wy/999.jpg', 'song.cover 应被回填为借到的裸 URL');
  assert.ok(second.startsWith('https://cover/wy/999.jpg'), '二次 songCoverSrc 应返回借来的封面');
  assert.ok(second.includes('param=400y400'), '封面应带尺寸参数（coverUrlWithSize 行为不变）');
});

test('同曲重复调用 songCoverSrc 只发起一次借图请求（inflight 去重）', async () => {
  const sb = makeSandbox();
  const song = { id: '999', name: 'Test', artist: 'Artist', source: 'netease', cover: '' };
  sb.songCoverSrc(song, 60);
  sb.songCoverSrc(song, 360);
  sb.songCoverSrc(song, 400);
  assert.strictEqual(sb.__picCalls.length, 1, '同一首歌多次读取封面只应借图一次');
  await flush();
  sb.songCoverSrc(song, 400);
  assert.strictEqual(sb.__picCalls.length, 1, '借到后不应重复发请求');
});

test('本地源（source=local）无 lx 映射：不发网络借图，始终返回空串', async () => {
  const sb = makeSandbox();
  const song = { id: 'l1', name: 'Local', artist: 'A', source: 'local', cover: '' };
  const first = sb.songCoverSrc(song, 400);
  assert.strictEqual(first, '', '本地源无封面时返回空串');
  await flush();
  const second = sb.songCoverSrc(song, 400);
  assert.strictEqual(second, '', '本地源不应借到任何封面');
  assert.strictEqual(sb.__picCalls.length, 0, '本地源不应发起 /api/lx-source/pic 请求');
});

test('已借到封面后再次读取不重复借图，且无 cover 的失败结果（空）不重试', async () => {
  const sb = makeSandbox();
  // 第一次：借到
  const a = { id: 'a1', source: 'netease', cover: '' };
  sb.songCoverSrc(a, 400);
  await flush();
  assert.strictEqual(a.cover, 'https://cover/wy/a1.jpg');
  const callsAfterFirst = sb.__picCalls.length;
  // 再次读取，仍无本地 cover 变动
  sb.songCoverSrc(a, 400);
  await flush();
  assert.strictEqual(sb.__picCalls.length, callsAfterFirst, '已借到后不应再发请求');

  // 第二次：后端返回无图（ok 但 url 空）→ 标记失败，不重试
  const sb2 = makeSandbox();
  sb2.apiJson = function (url, opts) {
    if (url === '/api/lx-source/pic') {
      sb2.__picCalls.push({ url, body: JSON.parse(opts.body) });
      return Promise.resolve({ ok: true, source: 'wy', url: '' });
    }
    return Promise.resolve(null);
  };
  const b = { id: 'b1', source: 'netease', cover: '' };
  sb2.songCoverSrc(b, 400);
  await flush();
  assert.strictEqual(b.cover, '', '借不到封面时 song.cover 不应被错误填充');
  sb2.songCoverSrc(b, 400);
  await flush();
  assert.strictEqual(sb2.__picCalls.length, 1, '借图失败（空结果）不应重试');
});

test('封面回填后：当前播放曲的三处渲染点（缩略图/底部导航/WebGL 主背景）一并重绘', async () => {
  const thumbEl = { src: '', removeAttribute() { this.src = ''; } };
  const sandbox = makeSandbox({
    trackSwitchToken: 'tok-cur',
    elements: { 'thumb-cover': thumbEl }
  });
  const song = { id: '999', name: 'Test', artist: 'Artist', source: 'netease', cover: '' };
  // currentCoverSong 返回同一首歌对象，使 triggerLxCoverRefresh 命中“当前播放曲”
  sandbox.currentCoverSong = function () { return song; };

  // 触发异步借图并等待回填
  const first = sandbox.songCoverSrc(song, 400);
  assert.strictEqual(first, '', '无 cover 时首次同步返回空串');
  await flush();

  const expected = 'https://cover/wy/999.jpg?param=400y400';
  assert.strictEqual(song.cover, 'https://cover/wy/999.jpg', 'song.cover 应被回填');

  // ① 缩略图：#thumb-cover.src 被刷新
  assert.strictEqual(thumbEl.src, expected, '#thumb-cover.src 应被刷新为回填封面');
  // ② 底部导航「专辑详情」容器：setControlCoverSrc 被调用且入参一致
  assert.strictEqual(sandbox.__coverRefreshCalls.setControlCoverSrc.length, 1, '应调用一次 setControlCoverSrc 重绘底部导航容器');
  assert.strictEqual(sandbox.__coverRefreshCalls.setControlCoverSrc[0], expected, 'setControlCoverSrc 入参应为回填封面');
  // ③ now-playing 主背景（WebGL 涟漪封面）：loadCoverFromUrl 被调用，携带当前 trackToken 且无过渡
  assert.strictEqual(sandbox.__coverRefreshCalls.loadCoverFromUrl.length, 1, '应调用一次 loadCoverFromUrl 重绘 now-playing 主背景');
  assert.strictEqual(sandbox.__coverRefreshCalls.loadCoverFromUrl[0].src, expected, 'loadCoverFromUrl 入参应为回填封面');
  assert.strictEqual(sandbox.__coverRefreshCalls.loadCoverFromUrl[0].opts.trackToken, 'tok-cur', '应携带当前 trackToken 防止切歌竞态');
  assert.strictEqual(sandbox.__coverRefreshCalls.loadCoverFromUrl[0].opts.noCoverTransition, true, '重绘应跳过过渡动画');
});

test('非当前播放曲回填封面时不触发渲染点重绘（防止串歌竞态）', async () => {
  const sandbox = makeSandbox({ trackSwitchToken: 'tok-cur' });
  const current = { id: 'cur', source: 'wy', cover: 'https://cover/wy/cur.jpg' };
  const other = { id: 'other', name: 'O', artist: 'A', source: 'netease', cover: '' };
  // currentCoverSong 返回 current，与回填的 other 不是同一对象 → 不重绘
  sandbox.currentCoverSong = function () { return current; };

  sandbox.songCoverSrc(other, 400);
  await flush();
  assert.strictEqual(other.cover, 'https://cover/wy/other.jpg', 'other 仍被回填');
  assert.strictEqual(sandbox.__coverRefreshCalls.setControlCoverSrc.length, 0, '非当前曲不应重绘底部导航容器');
  assert.strictEqual(sandbox.__coverRefreshCalls.loadCoverFromUrl.length, 0, '非当前曲不应重绘 now-playing 主背景');
});
