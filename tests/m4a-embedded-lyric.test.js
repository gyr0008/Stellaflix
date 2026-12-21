'use strict';
// 歌词能力补齐 B6-b：M4A/MP4 内嵌歌词提取回归。
// 全部用内存构造的 MP4 box，不依赖真实文件；覆盖标准 ©lyr、iTunes freeform
// ----:com.apple.iTunes:LYRICS、二者并存优先级、无歌词、截断/畸形 box、64 位
// largesize、非 UTF-8（UTF-16LE 带 BOM）与 .aac 裸流排除。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function read(p) { return fs.readFileSync(path.join(__dirname, '..', p), 'utf8'); }

/**
 * 截取本地标签解析实现（与 local-format-tag-parsing.test.js 同锚点）。
 * @returns {string} 可在隔离上下文执行的源码。
 */
function readLocalTagParserSource() {
  const source = read('public/js/modules/04-shelf/10-local-tag-parser.js');
  const start = source.indexOf('function base64ChunksToBytes(');
  assert.ok(start >= 0, '未找到本地标签解析实现');
  return source.slice(start);
}

function u32(value) {
  const out = Buffer.alloc(4);
  out.writeUInt32BE(value >>> 0, 0);
  return out;
}

function fourCC(text) {
  return Buffer.from(String(text), 'latin1');
}

/**
 * 构造一个 MP4 atom。
 * @param {string} type 4 字节 atom 类型。
 * @param {Buffer} payload atom 载荷。
 * @param {{largesize?:boolean}} opts 使用 64 位 largesize 头。
 * @returns {Buffer} 完整 atom 字节。
 */
function atom(type, payload, opts) {
  const body = Buffer.concat([fourCC(type), payload || Buffer.alloc(0)]);
  if (opts && opts.largesize) {
    const total = 16 + (payload ? payload.length : 0);
    const wide = Buffer.alloc(8);
    wide.writeUInt32BE(Math.floor(total / 0x100000000), 0);
    wide.writeUInt32BE(total % 0x100000000, 4);
    return Buffer.concat([u32(1), fourCC(type), wide, payload || Buffer.alloc(0)]);
  }
  return Buffer.concat([u32(8 + (payload ? payload.length : 0)), body]);
}

/**
 * 构造 iTunes data atom：4 字节类型指示器 + 4 字节区域指示器 + 文本。
 * @param {Buffer} text 文本字节。
 * @param {number} dataType iTunes 数据类型（1=UTF-8，2=UTF-16BE）。
 * @returns {Buffer} data atom。
 */
function dataAtom(text, dataType) {
  const indicator = Buffer.alloc(4);
  indicator[3] = dataType & 0xff;
  indicator[2] = (dataType >> 8) & 0xff;
  indicator[1] = (dataType >> 16) & 0xff;
  return atom('data', Buffer.concat([indicator, Buffer.alloc(4), text]));
}

function utf8(text) { return Buffer.from(text, 'utf8'); }

function utf16leWithBom(text) {
  return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
}

function ilst(items) { return atom('ilst', Buffer.concat(items)); }

function copyrightLyricAtom(text, dataType) {
  return atom('\u00a9lyr', dataAtom(text, dataType == null ? 1 : dataType));
}

function freeformLyricsAtom(text, dataType) {
  return freeformLyricsAtomVariant(text, dataType, 'com.apple.iTunes', 'LYRICS');
}

/**
 * 构造 mean/name 可定制的 freeform 歌词项，用于验证匹配口径。
 * @param {Buffer} text 歌词字节。
 * @param {number} dataType iTunes 数据类型。
 * @param {string} meanText mean 文本（latin1）。
 * @param {string} nameText name 文本（latin1）。
 * @returns {Buffer} `----` atom。
 */
function freeformLyricsAtomVariant(text, dataType, meanText, nameText) {
  const mean = atom('mean', Buffer.concat([u32(0), Buffer.from(meanText, 'latin1')]));
  const name = atom('name', Buffer.concat([u32(0), Buffer.from(nameText, 'latin1')]));
  const data = dataAtom(text, dataType == null ? 1 : dataType);
  return atom('----', Buffer.concat([mean, name, data]));
}

function namedAtom(type, text) {
  return atom(type, dataAtom(utf8(text), 1));
}

/**
 * 把 ilst 包成完整可解析的 m4a：ftyp + moov/udta/meta/ilst。
 * @param {Buffer} items ilst 内容。
 * @param {{moovLargesize?:boolean}=} opts moov 是否用 largesize 头。
 * @returns {Buffer} 完整文件字节。
 */
function m4aFile(items, opts) {
  const meta = atom('meta', Buffer.concat([u32(0), items]));
  const udta = atom('udta', meta);
  const moov = atom('moov', udta, opts && opts.moovLargesize ? { largesize: true } : undefined);
  const ftyp = atom('ftyp', Buffer.concat([fourCC('M4A '), u32(0), fourCC('M4A ')]));
  return Buffer.concat([ftyp, moov]);
}

/**
 * 创建按夹具声明大小返回字节的标签解析环境（沿用格式解析用例的桥接桩风格）。
 * @param {Array<{name:string,bytes:Buffer,size?:number}>} entries 内存夹具。
 * @returns {object} 隔离上下文与文件访问器。
 */
function createM4aHarness(entries) {
  const table = Object.create(null);
  for (let i = 0; i < (entries || []).length; i += 1) {
    const entry = entries[i];
    const fullPath = 'C:\\Music\\' + entry.name;
    table[fullPath] = {
      name: entry.name,
      fullPath,
      bytes: entry.bytes,
      size: Number(entry.size) || entry.bytes.length,
      fail: !!entry.fail,
    };
  }

  function localFileSize(file) { return Number(file && file.size) || 0; }
  function localFullPath(file) { return String((file && file.fullPath) || ''); }

  function readLocalFileRange(fullPath, start, end) {
    const entry = table[fullPath];
    if (!entry) return Promise.resolve({ ok: false, base64Chunks: [], byteLength: 0 });
    if (entry.fail) return Promise.reject(new Error('模拟 IPC 读取失败'));
    const from = Math.min(Math.max(0, start), entry.bytes.length);
    const stop = end == null ? entry.bytes.length : Math.min(entry.bytes.length, end);
    const range = entry.bytes.subarray(from, Math.max(from, stop));
    return Promise.resolve({
      ok: true,
      base64Chunks: [range.toString('base64')],
      byteLength: range.length,
    });
  }

  const context = {
    Array, Blob, Error, Math, Number, Object, Promise, String, TextDecoder, Uint8Array, atob,
    console: { warn: () => {}, log: () => {} },
    desktopLocalMusicApi: () => ({ readLocalFileRange }),
    localFileSize,
    localFullPath,
  };
  vm.runInNewContext(
    readLocalTagParserSource()
      + '\nthis.extractLyrics = extractEmbeddedLyricsText;'
      + '\nthis.extractM4aLyrics = extractM4aEmbeddedLyricsText;'
      + '\nthis.M4A_MAX_ATOM_HEADERS = M4A_MAX_ATOM_HEADERS;',
    context,
  );

  function file(name) {
    const entry = table['C:\\Music\\' + name];
    assert.ok(entry, '未注册夹具文件 ' + name);
    return entry;
  }

  return { context, file };
}

const LRC_TEXT = '[00:01.000]第一句歌词\n[00:05.500]第二句歌词';
// 与实现中的 M4A_MAX_ATOM_HEADERS 保持一致，用于构造超上限畸形项。
const M4A_SCAN_LIMIT = 4096;

test('标准 ©lyr：UTF-8 LRC 文本原样取出', async () => {
  const { context, file } = createM4aHarness([
    { name: 'standard.m4a', bytes: m4aFile(ilst([copyrightLyricAtom(utf8(LRC_TEXT), 1)])) },
  ]);
  assert.equal(await context.extractLyrics(file('standard.m4a')), LRC_TEXT);
});

test('.mp4 扩展名同样走 M4A 容器分支', async () => {
  const { context, file } = createM4aHarness([
    { name: 'video-track.mp4', bytes: m4aFile(ilst([copyrightLyricAtom(utf8(LRC_TEXT), 1)])) },
  ]);
  assert.equal(await context.extractLyrics(file('video-track.mp4')), LRC_TEXT);
});

test('freeform ----:com.apple.iTunes:LYRICS 兼容读取', async () => {
  const { context, file } = createM4aHarness([
    { name: 'freeform.m4a', bytes: m4aFile(ilst([freeformLyricsAtom(utf8(LRC_TEXT), 1)])) },
  ]);
  assert.equal(await context.extractLyrics(file('freeform.m4a')), LRC_TEXT);
});

test('©lyr 与 freeform 并存时优先标准 ©lyr', async () => {
  const { context, file } = createM4aHarness([
    {
      name: 'both.m4a',
      bytes: m4aFile(ilst([
        freeformLyricsAtom(utf8('[00:02.000]freeform 不该命中'), 1),
        copyrightLyricAtom(utf8(LRC_TEXT), 1),
      ])),
    },
  ]);
  assert.equal(await context.extractLyrics(file('both.m4a')), LRC_TEXT);
});

test('有 ilst 但无歌词字段时返回空串', async () => {
  const { context, file } = createM4aHarness([
    { name: 'no-lyrics.m4a', bytes: m4aFile(ilst([namedAtom('\u00a9nam', '歌名'), namedAtom('\u00a9art', '歌手')])) },
  ]);
  assert.equal(await context.extractLyrics(file('no-lyrics.m4a')), '');
});

test('moov 使用 64 位 largesize 头仍可解析', async () => {
  const { context, file } = createM4aHarness([
    { name: 'largesize.m4a', bytes: m4aFile(ilst([copyrightLyricAtom(utf8(LRC_TEXT), 1)]), { moovLargesize: true }) },
  ]);
  assert.equal(await context.extractLyrics(file('largesize.m4a')), LRC_TEXT);
});

test('声明大小短于实际字节（截断）时安全返回空串', async () => {
  const bytes = m4aFile(ilst([copyrightLyricAtom(utf8(LRC_TEXT), 1)]));
  const { context, file } = createM4aHarness([
    { name: 'truncated.m4a', bytes, size: bytes.length - 12 },
  ]);
  assert.equal(await context.extractLyrics(file('truncated.m4a')), '');
});

test('非法 atom size（超出文件边界）时安全返回空串', async () => {
  const bad = Buffer.concat([u32(0x7fffffff), fourCC('moov'), Buffer.alloc(8)]);
  const { context, file } = createM4aHarness([{ name: 'bad-size.m4a', bytes: bad }]);
  assert.equal(await context.extractLyrics(file('bad-size.m4a')), '');
});

test('非 m4a 内容改名成 .m4a 时安全返回空串', async () => {
  const { context, file } = createM4aHarness([
    { name: 'not-audio.m4a', bytes: Buffer.from('this is definitely not an mp4 file at all', 'latin1') },
  ]);
  assert.equal(await context.extractLyrics(file('not-audio.m4a')), '');
});

test('UTF-16LE 带 BOM 的歌词字节按 BOM 正确解码', async () => {
  const { context, file } = createM4aHarness([
    // dataType 标成 UTF-8，但实际载荷是 UTF-16LE + BOM，BOM 嗅探应接管。
    { name: 'utf16le.m4a', bytes: m4aFile(ilst([copyrightLyricAtom(utf16leWithBom(LRC_TEXT), 1)])) },
  ]);
  assert.equal(await context.extractLyrics(file('utf16le.m4a')), LRC_TEXT);
});

test('data atom 类型为 UTF-16BE（dataType=2）时正确解码', async () => {
  const be = Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(LRC_TEXT, 'utf16le').swap16()]);
  const { context, file } = createM4aHarness([
    { name: 'utf16be.m4a', bytes: m4aFile(ilst([copyrightLyricAtom(be, 2)])) },
  ]);
  assert.equal(await context.extractLyrics(file('utf16be.m4a')), LRC_TEXT);
});

test('.aac 裸流不在支持范围，返回空串且不抛错', async () => {
  const adts = Buffer.from([0xff, 0xf1, 0x50, 0x80, 0x02, 0x1f, 0xfc]);
  const { context, file } = createM4aHarness([{ name: 'raw.aac', bytes: adts }]);
  assert.equal(await context.extractLyrics(file('raw.aac')), '');
});

test('内部入口 extractM4aEmbeddedLyricsText 对坏输入同样安全', async () => {
  const { context, file } = createM4aHarness([
    { name: 'garbage.m4a', bytes: Buffer.from([0x00, 0x00, 0x00, 0x08, 0x7f, 0x66, 0x74, 0x79]) },
  ]);
  assert.equal(await context.extractM4aLyrics(file('garbage.m4a')), '');
});

test('底层读取拒绝（IPC 故障）时返回空串且不抛未捕获异常', async () => {
  const { context, file } = createM4aHarness([
    { name: 'io-error.m4a', bytes: m4aFile(ilst([copyrightLyricAtom(utf8(LRC_TEXT), 1)])), fail: true },
  ]);
  assert.equal(await context.extractM4aLyrics(file('io-error.m4a')), '', '内层自行兜底');
  assert.equal(await context.extractLyrics(file('io-error.m4a')), '', '外层 catch 也兜住');
});

// ===== B6.1：reviewer P3 收口回归 =====

test('freeform mean 匹配口径：尾随 NUL / 首尾空格 / 大小写变体均命中', async () => {
  const variants = [
    'com.apple.iTunes\u0000',
    ' com.apple.iTunes ',
    'COM.APPLE.ITUNES',
    'com.apple.itunes\u0000',
    'com.apple.iTunes\u0000 ',
  ];
  for (const meanText of variants) {
    const { context, file } = createM4aHarness([
      { name: 'mean-variant.m4a', bytes: m4aFile(ilst([freeformLyricsAtomVariant(utf8(LRC_TEXT), 1, meanText, 'LYRICS')])) },
    ]);
    assert.equal(
      await context.extractLyrics(file('mean-variant.m4a')),
      LRC_TEXT,
      `mean=${JSON.stringify(meanText)} 应命中`,
    );
  }
});

test('freeform name 匹配口径：尾随 NUL / 首尾空格 / 大小写变体均命中', async () => {
  const variants = ['LYRICS\u0000', ' LYRICS ', 'lyrics'];
  for (const nameText of variants) {
    const { context, file } = createM4aHarness([
      { name: 'name-variant.m4a', bytes: m4aFile(ilst([freeformLyricsAtomVariant(utf8(LRC_TEXT), 1, 'com.apple.iTunes', nameText)])) },
    ]);
    assert.equal(
      await context.extractLyrics(file('name-variant.m4a')),
      LRC_TEXT,
      `name=${JSON.stringify(nameText)} 应命中`,
    );
  }
});

test('freeform mean 不同命名空间仍不命中', async () => {
  const { context, file } = createM4aHarness([
    {
      name: 'other-mean.m4a',
      bytes: m4aFile(ilst([freeformLyricsAtomVariant(utf8(LRC_TEXT), 1, 'org.example.other', 'LYRICS')])),
    },
  ]);
  assert.equal(await context.extractLyrics(file('other-mean.m4a')), '');
});

test('©lyr 载荷尾部与句中 NUL 在归一前被剔除', async () => {
  const tail = Buffer.concat([utf8(LRC_TEXT), Buffer.from([0, 0])]);
  const { context: ctxTail, file: fileTail } = createM4aHarness([
    { name: 'nul-tail.m4a', bytes: m4aFile(ilst([copyrightLyricAtom(tail, 1)])) },
  ]);
  assert.equal(await ctxTail.extractLyrics(fileTail('nul-tail.m4a')), LRC_TEXT, '尾部 NUL 不得残留');

  const inner = Buffer.concat([
    utf8('[00:01.000]第一句歌词'), Buffer.from([0]),
    utf8('\n[00:05.500]第二句歌词'),
  ]);
  const { context: ctxInner, file: fileInner } = createM4aHarness([
    { name: 'nul-inner.m4a', bytes: m4aFile(ilst([copyrightLyricAtom(inner, 1)])) },
  ]);
  assert.equal(await ctxInner.extractLyrics(fileInner('nul-inner.m4a')), LRC_TEXT, '句中 NUL 同样剔除');
});

test('畸形 ---- 填充 atom 超扫描上限时快速返回空串', async () => {
  const padding = Buffer.concat(Array.from({ length: M4A_SCAN_LIMIT + 16 }, () => atom('free', Buffer.alloc(0))));
  const started = Date.now();
  const { context, file } = createM4aHarness([
    { name: 'flood-freeform.m4a', bytes: m4aFile(ilst([atom('----', padding)])) },
  ]);
  assert.equal(context.M4A_MAX_ATOM_HEADERS, M4A_SCAN_LIMIT, '测试常量与实现扫描上限一致');
  assert.equal(await context.extractLyrics(file('flood-freeform.m4a')), '');
  assert.ok(Date.now() - started < 2000, 'mean 扫描应在计数上限内结束');
});

test('畸形 ©lyr 填充 atom 超扫描上限时快速返回空串', async () => {
  const padding = Buffer.concat(Array.from({ length: M4A_SCAN_LIMIT + 16 }, () => atom('free', Buffer.alloc(0))));
  // 真实 data atom 被大量填充 atom 挡住，扫描上限必须先于读到 data 生效。
  const item = atom('\u00a9lyr', Buffer.concat([padding, dataAtom(utf8(LRC_TEXT), 1)]));
  const started = Date.now();
  const { context, file } = createM4aHarness([
    { name: 'flood-copyright.m4a', bytes: m4aFile(ilst([item])) },
  ]);
  assert.equal(await context.extractLyrics(file('flood-copyright.m4a')), '');
  assert.ok(Date.now() - started < 2000, 'data 扫描应在计数上限内结束');
});
