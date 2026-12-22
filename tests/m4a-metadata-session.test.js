'use strict';
// 歌词能力补齐 B8：M4A 元数据解析 session 复用（冷启动 IO）回归。
// 同一首 m4a 的标签/封面/歌词三段只创建一次 readM4aMetadataSession；单独调用仍各自建会话；
// 不同文件 / 并发解析互不复用；坏文件按原路径 fail-closed。全部内存构造，不依赖真实文件。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function read(p) { return fs.readFileSync(path.join(__dirname, '..', p), 'utf8'); }
function stripHeader(src) {
  const lines = src.split('\n');
  let i = 0;
  while (i < lines.length && (lines[i].startsWith('//') || lines[i].trim() === '')) i += 1;
  return lines.slice(i).join('\n');
}

function u32(value) {
  const out = Buffer.alloc(4);
  out.writeUInt32BE(value >>> 0, 0);
  return out;
}
function fourCC(text) { return Buffer.from(String(text), 'latin1'); }

function atom(type, payload) {
  return Buffer.concat([u32(8 + (payload ? payload.length : 0)), fourCC(type), payload || Buffer.alloc(0)]);
}

function dataAtom(text, dataType) {
  const indicator = Buffer.alloc(4);
  indicator[3] = dataType & 0xff;
  return atom('data', Buffer.concat([indicator, Buffer.alloc(4), text]));
}

function namedAtom(type, text) { return atom(type, dataAtom(Buffer.from(text, 'utf8'), 1)); }

function lyricAtom(text) { return atom('\u00a9lyr', dataAtom(Buffer.from(text, 'utf8'), 1)); }

function coverAtom(image, dataType) { return atom('covr', dataAtom(image, dataType)); }

function ilst(items) { return atom('ilst', Buffer.concat(items)); }

function m4aFile(items) {
  const meta = atom('meta', Buffer.concat([u32(0), items]));
  const udta = atom('udta', meta);
  const moov = atom('moov', udta);
  const ftyp = atom('ftyp', Buffer.concat([fourCC('M4A '), u32(0), fourCC('M4A ')]));
  return Buffer.concat([ftyp, moov]);
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1, 2, 3, 4, 5, 6, 7]);
const LRC_TEXT = '[00:01.000]第一句歌词\n[00:05.500]第二句歌词';

function buildM4a(title, artist) {
  return m4aFile(ilst([
    namedAtom('\u00a9nam', title),
    namedAtom('\u00a9art', artist),
    lyricAtom(LRC_TEXT),
    coverAtom(PNG, 14),
  ]));
}

/**
 * 加载 block2 + block1 + 引擎，并在脚本作用域内给 readM4aMetadataSession 套上计数壳。
 * @param {Array<{name:string,bytes:Buffer,fail?:boolean}>} entries 内存夹具。
 * @returns {object} 隔离上下文与计数接口。
 */
function loadHarness(entries) {
  const table = Object.create(null);
  for (let i = 0; i < (entries || []).length; i += 1) {
    const entry = entries[i];
    const fullPath = 'C:\\Music\\' + entry.name;
    table[fullPath] = {
      name: entry.name,
      fullPath,
      size: entry.bytes.length,
      bytes: entry.bytes,
      fail: !!entry.fail,
    };
  }

  function readLocalFileRange(fullPath, start, end) {
    const entry = table[fullPath];
    if (!entry) return Promise.resolve({ ok: false, base64Chunks: [], byteLength: 0 });
    if (entry.fail) return Promise.reject(new Error('模拟 IPC 读取失败'));
    const from = Math.min(Math.max(0, start), entry.bytes.length);
    const stop = end == null ? entry.bytes.length : Math.min(entry.bytes.length, end);
    const range = entry.bytes.subarray(from, Math.max(from, stop));
    return Promise.resolve({ ok: true, base64Chunks: [range.toString('base64')], byteLength: range.length });
  }

  const context = {
    Array, Blob, Error, Intl, Math, Number, Object, Promise, String, TextDecoder, Uint8Array, atob, btoa,
    LOCAL_ASSET_LIGHT_SCAN_BYTES: 4 * 1024 * 1024,
    console: { warn: () => {}, log: () => {} },
    playQueue: [], currentIdx: -1,
    window: { desktopWindow: { isDesktop: true, readLocalFileRange } },
  };

  const src = stripHeader(read('public/js/modules/04-shelf/11-local-track-map.js')) + '\n'
    + stripHeader(read('public/js/modules/04-shelf/10-local-tag-parser.js')) + '\n'
    + stripHeader(read('public/js/modules/04-shelf/13-local-library-engine.js'));
  // 计数壳必须在同一脚本作用域内重绑定函数声明，才能拦住三个消费入口的自建调用。
  const instrumented = src
    + '\nvar __b8SessionCreates = 0;'
    + '\nvar __b8OrigReadSession = readM4aMetadataSession;'
    + '\nreadM4aMetadataSession = function (file, opts) { __b8SessionCreates += 1; return __b8OrigReadSession(file, opts); };'
    + '\nthis.parse = parseLocalTrackMetadata;'
    + '\nthis.extractTags = extractLocalMetadataTags;'
    + '\nthis.extractCover = extractEmbeddedCoverSource;'
    + '\nthis.extractLyrics = extractEmbeddedLyricsText;'
    + '\nthis.countSessions = function () { return __b8SessionCreates; };'
    + '\nthis.resetSessionCount = function () { __b8SessionCreates = 0; };';
  vm.runInNewContext(instrumented, context);

  function file(name) {
    const entry = table['C:\\Music\\' + name];
    assert.ok(entry, '未注册夹具文件 ' + name);
    return { name: entry.name, fullPath: entry.fullPath, size: entry.size, url: 'http://127.0.0.1:3000/api/local-file?x' };
  }

  function song(name) {
    return {
      type: 'local', name, localKey: 'C:\\Music\\' + name + ':1:1',
      localUrl: 'http://127.0.0.1:3000/api/local-file?x',
      localFile: file(name),
      duration: 0,
    };
  }

  return { context, file, song };
}

test('同一 track 的标签+封面+歌词共享一次 session（计数 3→1）且结果完整', async () => {
  const h = loadHarness([{ name: 'shared.m4a', bytes: buildM4a('标签标题', '标签艺人') }]);
  h.context.resetSessionCount();
  const s = h.song('shared.m4a');
  const res = await h.context.parse(s);
  assert.equal(res.ok, true);
  assert.equal(h.context.countSessions(), 1, '同一首歌只应创建一次 M4A metadata session');
  assert.equal(res.hasCover, true, '封面仍应解析成功');
  assert.equal(res.hasLyric, true, '歌词仍应解析成功');
  assert.equal(s.name, '标签标题', '标签仍应应用');
  assert.ok(String(s.localLyricText || '').indexOf('第一句歌词') >= 0, '歌词文本应正确');
  assert.ok(/^data:/.test(s.localCoverDataUrl || ''), '封面应为 data: URL');
});

test('对照：不共享时同一 track 会创建 3 次 session（证明计数非空转）', async () => {
  const h = loadHarness([{ name: 'baseline.m4a', bytes: buildM4a('对照', '艺人') }]);
  const origin = h.context.prepareM4aMetadataSession;
  h.context.prepareM4aMetadataSession = function () { return null; };
  try {
    h.context.resetSessionCount();
    await h.context.parse(h.song('baseline.m4a'));
    assert.equal(h.context.countSessions(), 3, '未共享时标签/封面/歌词三段应各建一次 session');
  } finally {
    h.context.prepareM4aMetadataSession = origin;
  }
});

test('单独调用公开入口仍各自创建一次 session', async () => {
  const h = loadHarness([{ name: 'single.m4a', bytes: buildM4a('单调用', '艺人') }]);
  const f = h.file('single.m4a');
  h.context.resetSessionCount();
  await h.context.extractTags(f);
  assert.equal(h.context.countSessions(), 1, 'extractLocalMetadataTags 单独调用应自建 1 次');
  await h.context.extractCover(f);
  assert.equal(h.context.countSessions(), 2, 'extractEmbeddedCoverSource 单独调用应自建 1 次');
  await h.context.extractLyrics(f);
  assert.equal(h.context.countSessions(), 3, 'extractEmbeddedLyricsText 单独调用应自建 1 次');
});

test('不同 track 互不复用 session', async () => {
  const h = loadHarness([
    { name: 'a.m4a', bytes: buildM4a('曲目A', '艺人A') },
    { name: 'b.m4a', bytes: buildM4a('曲目B', '艺人B') },
  ]);
  h.context.resetSessionCount();
  const sa = h.song('a.m4a');
  const sb = h.song('b.m4a');
  await h.context.parse(sa);
  await h.context.parse(sb);
  assert.equal(h.context.countSessions(), 2, '两首不同的歌应各建自己的 session');
  assert.equal(sa.name, '曲目A');
  assert.equal(sb.name, '曲目B');
});

test('并发解析不同 track 不串会话、结果不混', async () => {
  const h = loadHarness([
    { name: 'c1.m4a', bytes: buildM4a('并发一', '艺人一') },
    { name: 'c2.m4a', bytes: buildM4a('并发二', '艺人二') },
  ]);
  h.context.resetSessionCount();
  const s1 = h.song('c1.m4a');
  const s2 = h.song('c2.m4a');
  await Promise.all([h.context.parse(s1), h.context.parse(s2)]);
  assert.equal(h.context.countSessions(), 2, '并发两首应各建自己的 session');
  assert.equal(s1.name, '并发一');
  assert.equal(s2.name, '并发二');
  assert.ok(String(s2.localLyricText || '').indexOf('第一句歌词') >= 0, '并发下歌词不得串到另一首');
});

test('同一 track 的两次独立解析各自新建 session（共享仅限同一次解析）', async () => {
  const h = loadHarness([{ name: 'twice.m4a', bytes: buildM4a('两次', '艺人') }]);
  h.context.resetSessionCount();
  await h.context.parse(h.song('twice.m4a'));
  await h.context.parse(h.song('twice.m4a'));
  assert.equal(h.context.countSessions(), 2, '每次 parseLocalTrackMetadata 只共享自己那一次');
});

test('.mp4 容器同样只建一次 session 且歌词可取', async () => {
  const h = loadHarness([{ name: 'track.mp4', bytes: buildM4a('MP4曲', '艺人') }]);
  h.context.resetSessionCount();
  const res = await h.context.parse(h.song('track.mp4'));
  assert.equal(res.hasLyric, true);
  assert.equal(h.context.countSessions(), 1, '.mp4 也应共享唯一一次 session');
});

test('坏文件（IPC 拒绝）fail-closed：不抛异常、无封面无歌词', async () => {
  const h = loadHarness([{ name: 'broken.m4a', bytes: buildM4a('坏文件', '艺人'), fail: true }]);
  h.context.resetSessionCount();
  const s = h.song('broken.m4a');
  const res = await h.context.parse(s);
  assert.equal(res.ok, true, '坏文件不应让 parse 失败');
  assert.equal(res.hasCover, false, '坏文件不应有封面');
  assert.equal(res.hasLyric, false, '坏文件不应有歌词');
  assert.notEqual(s.name, '坏文件', '坏文件的伪标签不应被应用');
  assert.ok(h.context.countSessions() >= 1, '坏文件仍应尝试建 session（原路径 fail-closed）');
});
