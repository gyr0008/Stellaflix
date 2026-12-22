'use strict';

// 歌词能力补齐 B1：旁挂多格式时间轴解析回归。
// 覆盖 SRT / ASS / SSA / WebVTT / TTML / 增强型 LRC（含 [offset:]）与 KRC/QRC 明文，
// 统一入口 parseSidecarLyricText 的行模型、坏例降级、序列化回写与引擎读取接线。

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
function near(actual, expected, eps = 1e-6, message = '') {
  if (typeof eps === 'string') { message = eps; eps = 1e-6; }
  assert.ok(Math.abs(Number(actual) - Number(expected)) <= eps, message || `期望约 ${expected}，实际 ${actual}`);
}
function emptyLines(result) {
  assert.equal(Array.isArray(result.lines) && result.lines.length, 0, '应为空行');
}

// 从下游模块源码中精确抽取指定函数（按花括号配对），用于把真实的 parseLyricText 注入沙箱。
function extractFnSource(src, name) {
  const start = src.indexOf('function ' + name + '(');
  if (start < 0) throw new Error('未找到函数 ' + name);
  let i = src.indexOf('{', start), depth = 0, end = -1;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
  }
  if (end < 0) throw new Error('函数括号不配对 ' + name);
  return src.slice(start, end);
}

function boot() {
  const store = new Map();
  const context = {
    Array, ArrayBuffer, Blob, Buffer, Error, Intl, JSON, Math, Number, Object, Promise, String,
    Uint8Array, Int32Array, TextDecoder, URL, atob, btoa, Response, DecompressionStream,
    console: { warn: () => {}, log: () => {} },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
    },
    hydrateCustomCover: (song) => song,
    songCustomLyricKey: (song) => (song && song.name ? 'key:' + song.name : ''),
    LOCAL_LYRIC_PICK_STORE_KEY: 'stellaflix-local-lyric-picks-v1',
    localLyricPicks: {},
    localLyricPicksHydrated: false,
    window: { TextDecoder },
  };
  vm.runInNewContext(
    stripHeader(read('public/js/modules/04-shelf/11-local-track-map.js')) + '\n'
    + stripHeader(read('public/js/modules/04-shelf/10-local-tag-parser.js')),
    context
  );
  // 注入下游读者 parseLyricText（与线上 06-lyrics 同源码），供序列化回环断言使用。
  const lyricsSrc = read('public/js/modules/06-lyrics/00-lyrics-fetch-parse.js');
  vm.runInNewContext(
    extractFnSource(lyricsSrc, 'lyricTagTimeToSeconds') + '\n'
    + extractFnSource(lyricsSrc, 'finalizeLyricLineDurations') + '\n'
    + extractFnSource(lyricsSrc, 'parseLyricText'),
    context
  );
  return context;
}

const SRT = [
  '1',
  '00:00:01,000 --> 00:00:04,000',
  '第一句歌词',
  '',
  '2',
  '00:00:05,500 --> 00:00:07,000',
  '第二句 <b>加粗</b>',
  '',
].join('\n');

const VTT = [
  'WEBVTT',
  '',
  '1',
  '00:01.000 --> 00:04.000',
  '第一句歌词',
  '',
  '2',
  '00:05.500 --> 00:07.000',
  '第二句 &amp; 尾声',
  '',
].join('\n');

const ASS = [
  '[Script Info]',
  'Title: 测试',
  '',
  '[V4+ Styles]',
  'Format: Name, Fontname',
  'Style: Default,,12',
  '',
  '[Events]',
  'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  'Dialogue: 0,0:00:01.00,0:00:04.00,Default,,0,0,0,,第一句歌词',
  'Dialogue: 0,0:00:05.50,0:00:07.00,Default,,0,0,0,,第二句,含逗号',
  '',
].join('\n');

const SSA = [
  '[Script Info]',
  'Title: 测试',
  '',
  '[V4 Styles]',
  'Format: Name, Fontname',
  'Style: Default,,12',
  '',
  '[Events]',
  'Format: Marked, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  'Dialogue: Marked=0,0:00:01.00,0:00:04.00,Default,,0,0,0,,SSA 第一句',
  '',
].join('\n');

const TTML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<tt xmlns="http://www.w3.org/ns/ttml" xml:lang="zh">',
  '<body><div>',
  '<p begin="00:00:01.500" end="00:00:04.000">第一句 <span>歌词</span></p>',
  '<p begin="00:00:05.000" end="00:00:07.000">第二句 &amp; 尾声</p>',
  '</div></body>',
  '</tt>',
].join('\n');

const ENHANCED_LRC = [
  '[ti:歌名]',
  '[ar:歌手]',
  '[offset:-200]',
  '[00:01.50]<0,120>逐<120,130>字',
  '[00:04.00]整行歌词',
  '',
].join('\n');

const KRC_PLAIN = [
  '[ar:测试歌手]',
  '[offset:500]',
  '[4898,1738]<0,312,0>海<312,293,0>阔<605,293,0>天',
  '[7000,1500]<0,400,0>空',
  '',
].join('\n');

const QRC_PLAIN = [
  '[1000,500]你(0,150)好(150,200)世界(350,150)',
  '[2000,600]<0,250>第<250,250>二',
  '',
].join('\n');

// P2 回归：LRC/TXT 正文里的尖括号、花括号属于歌词内容，不得被当字幕标记删掉。
const LRC_ANGLE_BRACE = [
  '[00:01.00]a < b 且 c > d {副歌}',
  '[00:05.00]普通一行',
  '',
].join('\n');

// B7 回归：SRT 正文含时钟形态方括号——序列化回写后不得被下游解析器当成时间标签。
const SRT_BRACKET_POISON = [
  '1',
  '00:00:01,000 --> 00:00:04,000',
  '正常 [00:99.00]伪造',
  '',
].join('\n');

// P3-2 回归：Format 重排 Start/End 后仍要按名字取字段。
const ASS_REORDERED = [
  '[Script Info]',
  'Title: 测试',
  '',
  '[Events]',
  'Format: Layer, End, Start, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  'Dialogue: 0,0:00:04.00,0:00:01.00,Default,,0,0,0,,重排句',
  '',
].join('\n');

// P3-3 回归：SRT 的 mm:ss,mmm 两段时钟写法。
const SRT_SHORT_CLOCK = [
  '1',
  '00:01,000 --> 00:04,000',
  '短时钟第一句',
  '',
  '2',
  '05:05,500 --> 07:00,000',
  '短时钟第二句',
  '',
].join('\n');

test('SRT：正例产出正确的行级时间轴与文本', () => {
  const ctx = boot();
  const r = ctx.parseSidecarLyricText(SRT, 'srt');
  assert.equal(r.format, 'srt');
  assert.equal(r.lines.length, 2);
  near(r.lines[0].start, 1.0);
  near(r.lines[0].t, 1.0);
  assert.equal(r.lines[0].text, '第一句歌词');
  near(r.lines[1].start, 5.5);
  assert.equal(r.lines[1].text, '第二句 加粗', '应剥掉字幕标记');
});

test('SRT：坏例（无时间轴/空内容）安全降级为空行', () => {
  const ctx = boot();
  emptyLines(ctx.parseSidecarLyricText('没有时间轴的纯文本', 'srt'));
  emptyLines(ctx.parseSidecarLyricText('', 'srt'));
  emptyLines(ctx.parseSidecarLyricText(null, 'srt'));
});

test('ASS：正例按 Format 的 Text 字段取正文并保留转义逗号', () => {
  const ctx = boot();
  const r = ctx.parseSidecarLyricText(ASS, 'ass');
  assert.equal(r.lines.length, 2);
  near(r.lines[0].start, 1.0);
  assert.equal(r.lines[0].text, '第一句歌词');
  near(r.lines[1].start, 5.5);
  assert.equal(r.lines[1].text, '第二句,含逗号');
});

test('ASS：坏例（只有 [Script Info]）安全降级为空行', () => {
  const ctx = boot();
  const r = ctx.parseSidecarLyricText('[Script Info]\nTitle: 无事件段\n', 'ass');
  emptyLines(r);
});

test('SSA：正例走同一解析器且不吃 [V4 Styles] 段', () => {
  const ctx = boot();
  const r = ctx.parseSidecarLyricText(SSA, 'ssa');
  assert.equal(r.format, 'ssa');
  assert.equal(r.lines.length, 1);
  near(r.lines[0].start, 1.0);
  assert.equal(r.lines[0].text, 'SSA 第一句');
});

test('SSA：坏例（空文件）安全降级为空行', () => {
  const ctx = boot();
  emptyLines(ctx.parseSidecarLyricText('', 'ssa'));
});

test('WebVTT：正例解析时钟与实体', () => {
  const ctx = boot();
  const r = ctx.parseSidecarLyricText(VTT, 'vtt');
  assert.equal(r.lines.length, 2);
  near(r.lines[0].start, 1.0);
  assert.equal(r.lines[0].text, '第一句歌词');
  near(r.lines[1].start, 5.5);
  assert.equal(r.lines[1].text, '第二句 & 尾声', '应解码 XML 实体');
});

test('WebVTT：坏例（只有头与 NOTE 块）安全降级为空行', () => {
  const ctx = boot();
  const r = ctx.parseSidecarLyricText('WEBVTT\n\nNOTE 无时间轴\n', 'vtt');
  emptyLines(r);
});

test('TTML：正例解析 p 的 begin/end 并剥内部 span', () => {
  const ctx = boot();
  const r = ctx.parseSidecarLyricText(TTML, 'ttml');
  assert.equal(r.lines.length, 2);
  near(r.lines[0].start, 1.5);
  assert.equal(r.lines[0].text, '第一句 歌词');
  near(r.lines[1].start, 5.0);
  assert.equal(r.lines[1].text, '第二句 & 尾声');
});

test('TTML：坏例（无 p 节点）安全降级为空行', () => {
  const ctx = boot();
  emptyLines(ctx.parseSidecarLyricText('<tt><body><div></div></body></tt>', 'ttml'));
});

test('增强 LRC：[offset:] 生效，[ti/ar] 不进歌词行，逐字可用', () => {
  const ctx = boot();
  const r = ctx.parseSidecarLyricText(ENHANCED_LRC, 'lrc');
  near(r.offset, -0.2);
  assert.equal(r.lines.length, 2, '元数据行不得成为歌词行');
  near(r.lines[0].start, 1.3, '00:01.50 加 -200ms');
  assert.equal(r.lines[0].text, '逐字');
  assert.ok(Array.isArray(r.lines[0].words) && r.lines[0].words.length === 2, '应产出逐字');
  near(r.lines[0].words[0].start, 1.3);
  near(r.lines[0].words[1].start, 1.42);
  near(r.lines[1].start, 3.8, '00:04.00 加 -200ms');
  assert.equal(r.lines[1].text, '整行歌词');
});

test('增强 LRC：坏例（只有元数据）安全降级为空行', () => {
  const ctx = boot();
  const r = ctx.parseSidecarLyricText('[ti:只有元数据]\n[ar:歌手]\n[al:专辑]', 'lrc');
  emptyLines(r);
  assert.equal(r.text, '');
});

test('KRC 明文：解密产物不再退化为裸文本，行级与逐字时间都可用', () => {
  const ctx = boot();
  const r = ctx.parseSidecarLyricText(KRC_PLAIN, 'krc');
  assert.equal(r.format, 'krc');
  near(r.offset, 0.5);
  assert.equal(r.lines.length, 2);
  near(r.lines[0].start, 5.398, '4898ms + 500ms');
  assert.equal(r.lines[0].text, '海阔天');
  assert.ok(r.lines[0].words && r.lines[0].words.length === 3, '应产出逐字');
  near(r.lines[0].words[1].start, 5.398 + 0.312);
  near(r.lines[1].start, 7.5);
});

test('QRC 明文：圆括号逐字标注产出文本与逐字', () => {
  const ctx = boot();
  const r = ctx.parseSidecarLyricText(QRC_PLAIN, 'qrc');
  assert.equal(r.format, 'qrc');
  assert.equal(r.lines.length, 2);
  near(r.lines[0].start, 1.0);
  assert.equal(r.lines[0].text, '你好世界');
  assert.ok(r.lines[0].words && r.lines[0].words.length === 4, '应产出逐字');
  near(r.lines[0].words[0].start, 1.0);
  near(r.lines[1].start, 2.0);
  assert.equal(r.lines[1].text, '第二');
});

test('P2 回归：LRC 正文的尖括号与花括号原样保留（不删比较符号/装饰文本）', () => {
  const ctx = boot();
  const r = ctx.parseSidecarLyricText(LRC_ANGLE_BRACE, 'lrc');
  assert.equal(r.lines.length, 2);
  assert.equal(r.lines[0].text, 'a < b 且 c > d {副歌}', '不得剥掉尖括号/花括号内容');
  assert.equal(r.lines[1].text, '普通一行');
});

test('P3-1 回归：.txt 内含 SRT 时按内容嗅探出时间轴', () => {
  const ctx = boot();
  const r = ctx.parseSidecarLyricText(SRT, 'txt');
  assert.equal(r.format, 'srt', '应嗅探成 srt');
  assert.equal(r.lines.length, 2);
  near(r.lines[0].start, 1.0);
  near(r.lines[1].start, 5.5);
  assert.equal(r.lines[1].text, '第二句 加粗');
});

test('P3-1 回归：.lrc 内含 WebVTT 时按内容嗅探出时间轴', () => {
  const ctx = boot();
  const r = ctx.parseSidecarLyricText(VTT, 'lrc');
  assert.equal(r.format, 'vtt', '应嗅探成 vtt');
  assert.equal(r.lines.length, 2);
  assert.equal(r.lines[1].text, '第二句 & 尾声');
});

test('P3-1 回归：无法嗅探时仍回退扩展名（txt/lrc）', () => {
  const ctx = boot();
  const plainTxt = ctx.parseSidecarLyricText('没有时间轴的纯文本', 'txt');
  assert.equal(plainTxt.format, 'txt');
  emptyLines(plainTxt);
  const lrc = ctx.parseSidecarLyricText('[00:01.00]嗅探', 'lrc');
  assert.equal(lrc.format, 'lrc');
  near(lrc.lines[0].start, 1.0);
});

test('P3-2 回归：ASS Format 重排 Start/End 后仍取对时间与正文', () => {
  const ctx = boot();
  const r = ctx.parseSidecarLyricText(ASS_REORDERED, 'ass');
  assert.equal(r.lines.length, 1);
  near(r.lines[0].start, 1.0, '应按 Format 声明的 Start 索引取值');
  near(r.lines[0].duration, 3.0, '应按 Format 声明的 End 索引取值');
  assert.equal(r.lines[0].text, '重排句');
});

test('P3-3 回归：SRT 接受 mm:ss,mmm 两段时钟', () => {
  const ctx = boot();
  const r = ctx.parseSidecarLyricText(SRT_SHORT_CLOCK, 'srt');
  assert.equal(r.lines.length, 2);
  near(r.lines[0].start, 1.0);
  near(r.lines[0].duration, 3.0);
  near(r.lines[1].start, 305.5);
  assert.equal(r.lines[1].text, '短时钟第二句');
});

test('未知扩展名：按内容嗅探格式（SRT/LRC/KRC）', () => {
  const ctx = boot();
  assert.equal(ctx.parseSidecarLyricText(SRT, '').format, 'srt');
  assert.equal(ctx.parseSidecarLyricText('[00:01.00]嗅探', '').format, 'lrc');
  assert.equal(ctx.parseSidecarLyricText('[1000,500]<0,120>嗅', '').format, 'krc');
});

test('序列化回标准 LRC 后可被再次解析（下游桥）', () => {
  const ctx = boot();
  const first = ctx.parseSidecarLyricText(SRT, 'srt');
  assert.ok(first.text.indexOf('[00:01.000]') === 0, '首行应为 LRC 时间标签');
  const second = ctx.parseSidecarLyricText(first.text, 'lrc');
  assert.equal(second.lines.length, first.lines.length);
  for (let i = 0; i < first.lines.length; i++) {
    near(second.lines[i].start, first.lines[i].start);
    assert.equal(second.lines[i].text, first.lines[i].text);
  }
});

test('readLocalSidecarLyric：File 字节经解码后给出结构化行与 LRC 文本', async () => {
  const ctx = boot();
  const bytes = new Uint8Array(Buffer.from(SRT, 'utf8'));
  const file = { name: 'song.srt', arrayBuffer: async () => bytes };
  const out = await ctx.readLocalSidecarLyric(file);
  assert.equal(out.format, 'srt');
  assert.equal(out.lines.length, 2);
  assert.equal(out.text, '[00:01.000]第一句歌词\n[00:05.500]第二句 加粗', '应显式序列化为标准 LRC');
});

test('readLocalSidecarLyric：BOM + CRLF 字节仍能解析出时间轴', async () => {
  const ctx = boot();
  const raw = String.fromCharCode(0xFEFF) + SRT.replace(/\n/g, '\r\n');
  const bytes = new Uint8Array(Buffer.from(raw, 'utf8'));
  const file = { name: 'song.srt', arrayBuffer: async () => bytes };
  const out = await ctx.readLocalSidecarLyric(file);
  assert.equal(out.format, 'srt');
  assert.equal(out.lines.length, 2);
  near(out.lines[0].start, 1.0);
  assert.equal(out.lines[1].text, '第二句 加粗', 'CRLF 与 BOM 不应污染正文');
});

test('readLocalSidecarLyric：解析不出时间轴时退回原始文本', async () => {
  const ctx = boot();
  const raw = '纯文本没有时间轴';
  const bytes = new Uint8Array(Buffer.from(raw, 'utf8'));
  const file = { name: 'song.txt', arrayBuffer: async () => bytes };
  const out = await ctx.readLocalSidecarLyric(file);
  assert.equal(out.lines.length, 0, '应为空行');
  assert.equal(out.text, raw, '无时间轴时保持既有降级行为');
});

test('引擎接线：旁挂 SRT 经 readLocalSidecarLyric 进入 song.lyric（标准 LRC 文本）', async () => {
  const root = 'D:\\Music';
  const enc = (p) => 'http://127.0.0.1:3000/api/local-file?path=' + encodeURIComponent(p);
  const audioPath = root + '\\track.flac';
  const lrcPath = root + '\\track.srt';
  const srtBytes = Buffer.from(SRT, 'utf8');
  const mk = (fullPath, name, type, size) => ({
    name, fullPath, filePath: fullPath, url: enc(fullPath), relativePath: name, webkitRelativePath: name,
    size, lastModified: 1, type,
  });
  const context = {
    Array, Blob, URL, Error, Intl, Map, Math, Number, Object, Promise, String, TextDecoder, Uint8Array, atob, btoa,
    LOCAL_ASSET_LIGHT_SCAN_BYTES: 4 * 1024 * 1024,
    console: { warn: () => {}, log: () => {} },
    hydrateCustomCover: (song) => song,
    playQueue: [], currentIdx: -1,
    localLibraryDbState: { probed: false, available: false, promise: null, status: null },
    callLocalLibraryDb: (method, a) => {
      if (method === 'loadLocalLibraryDbRoot') {
        return Promise.resolve({
          ok: true, folderPath: a, savedAt: 1,
          files: [mk(audioPath, 'track.flac', 'audio/flac', 10), mk(lrcPath, 'track.srt', 'application/x-subrip', srtBytes.length)],
          index: { records: {} },
        });
      }
      if (method === 'readLocalLibraryDbAssets') return Promise.resolve({ ok: true, records: {} });
      if (method === 'readLocalLibraryDbLyrics') return Promise.resolve({ ok: true, records: {} });
      return Promise.resolve(null);
    },
    window: {
      desktopWindow: {
        isDesktop: true,
        readLocalFileRange: (fp) => {
          if (fp !== lrcPath) return Promise.resolve({ ok: true, base64Chunks: [], byteLength: 0 });
          return Promise.resolve({ ok: true, base64Chunks: [srtBytes.toString('base64')], byteLength: srtBytes.length });
        },
      },
    },
  };
  vm.runInNewContext(
    stripHeader(read('public/js/modules/04-shelf/11-local-track-map.js')) + '\n'
    + stripHeader(read('public/js/modules/04-shelf/10-local-tag-parser.js')) + '\n'
    + stripHeader(read('public/js/modules/04-shelf/13-local-library-engine.js')),
    context
  );
  await context.hydrateLocalLibraryRoot(root);
  const res = await context.parseLocalLibraryRootMetadata(root);
  assert.equal(res.ok, true);
  const song = context.getLocalLibraryTracks()[0];
  assert.equal(song.hasLyric, true);
  assert.ok(String(song.lyric).indexOf('[00:01.000]第一句歌词') >= 0, 'song.lyric 应为标准 LRC 文本');
  assert.ok(String(song.localLyricText).indexOf('[00:05.500]第二句 加粗') >= 0, 'localLyricText 应同步');
});

// B7：序列化桥正文污染收口。下游 parseLyricText 时间标签改为行首锚定，正文中的方括号按普通文本保留。

test('B7 回归：序列化清理 CR/LF/NUL，回读行数与原文一致且无伪造时间行', () => {
  const ctx = boot();
  const dirty = [
    { start: 1, text: '第一行\n第二行' },
    { start: 5, text: '第三行\r\n第四行' },
    { start: 9, text: '含NUL\u0000文本' },
  ];
  const lrc = ctx.serializeLyricLinesToLrc(dirty);
  assert.equal(lrc.split('\n').length, 3, '三个逻辑行不得因正文换行裂成更多物理行');
  const parsed = ctx.parseLyricText(lrc) || [];
  assert.equal(parsed.length, 3, '回读行数必须与原有一致');
  // 逐项比较（vm 跨域数组与宿主 assert 的 prototype 不同，deepEqual 不适用）。
  assert.equal(parsed[0].text, '第一行 第二行');
  assert.equal(parsed[1].text, '第三行 第四行');
  assert.equal(parsed[2].text, '含NUL 文本');
  assert.ok(parsed.every((l) => l.t < 99), '不得出现 [00:99] 类伪造时间行');
});

test('B7 回归：SRT 正文含时钟形态方括号时回环行数不变、不伪造时间行', () => {
  const ctx = boot();
  const r = ctx.parseSidecarLyricText(SRT_BRACKET_POISON, 'srt');
  assert.equal(r.lines.length, 1);
  const parsed = ctx.parseLyricText(r.text) || [];
  assert.equal(parsed.length, 1, '回读行数必须与源行一致');
  assert.ok(parsed[0].t < 99, '不得产生 [00:99] 伪造时间');
  assert.equal(parsed[0].text, '正常 [00:99.00]伪造', '行中方括号应按普通文本保留');
});

test('B7 回归：正文中的 [合唱] 按普通文本保留', () => {
  const ctx = boot();
  const r = ctx.parseSidecarLyricText('[00:01.00]副歌 [合唱]', 'lrc');
  assert.equal(r.lines.length, 1);
  assert.equal(r.lines[0].text, '副歌 [合唱]');
  const parsed = ctx.parseLyricText(r.text) || [];
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].text, '副歌 [合唱]');
});

test('B7 回归：不含 CR/LF/NUL 的正常正文序列化逐字节不变', () => {
  const ctx = boot();
  const lines = [
    { start: 1, text: '普通一行' },
    { start: 2.5, text: '含 [合唱] 与 <tag> 的正文' },
    { start: 7, text: '  前后留白  ' },
  ];
  assert.equal(
    ctx.serializeLyricLinesToLrc(lines),
    '[00:01.000]普通一行\n[00:02.500]含 [合唱] 与 <tag> 的正文\n[00:07.000]  前后留白  '
  );
});

test('B7 返修：正文换行折叠为空格后回读不增行、不伪造时间行', () => {
  const ctx = boot();
  const dirty = [{ start: 1, text: '\n[00:99.00]伪造' }];
  const lrc = ctx.serializeLyricLinesToLrc(dirty);
  assert.equal(lrc, '[00:01.000] [00:99.00]伪造', '序列化应把正文换行折成单个空格');
  const parsed = ctx.parseLyricText(lrc) || [];
  assert.equal(parsed.length, 1, '回读行数必须与原有一致');
  assert.equal(parsed[0].t, 1, '只保留真实时间标签，不得产生 [00:99] 伪造时间行');
  assert.ok(String(parsed[0].text).indexOf('[00:99.00]') >= 0, '原方括号片段应保留在正文里');
  assert.ok(String(parsed[0].text).indexOf('伪造') >= 0, '原正文片段应完整保留');
});

test('B7 返修：前导标签间空白不再视为同一组标签，后续方括号并入正文', () => {
  const ctx = boot();
  const parsed = ctx.parseLyricText('[00:01.00] [00:99.00]伪造') || [];
  assert.equal(parsed.length, 1, '标签间带空格的第二个方括号不得成为时间标签');
  assert.equal(parsed[0].t, 1);
  assert.equal(parsed[0].text, '[00:99.00]伪造');
});

test('B7 二次返修：下游读者恢复行首空白容错，标签间空白仍严格截断', () => {
  const ctx = boot();
  // 缩进/制表符后的时间标签属真实 LRC 写法，必须可解析且正文不被吞。
  const indented = ctx.parseLyricText('  [00:02.00]正文') || [];
  assert.equal(indented.length, 1);
  assert.equal(indented[0].t, 2);
  assert.equal(indented[0].text, '正文');
  const tabbed = ctx.parseLyricText('\t[00:02.00]正文') || [];
  assert.equal(tabbed.length, 1);
  assert.equal(tabbed[0].text, '正文');
  // 标签之间带空白不得视为同一组前导标签（序列化折叠空格的注入形态）。
  const spaced = ctx.parseLyricText('[00:01.00] [00:99.00]伪造') || [];
  assert.equal(spaced.length, 1, '回环不得因折叠空格把正文方括号变成第二个时间标签');
  assert.equal(spaced[0].t, 1);
  assert.equal(spaced[0].text, '[00:99.00]伪造');
  // 相邻多标签重复行语义不变。
  const multi = ctx.parseLyricText('[00:01.00][00:03.00]同一句') || [];
  assert.equal(multi.length, 2);
  assert.equal(multi[0].t, 1);
  assert.equal(multi[1].t, 3);
  assert.equal(multi[0].text, '同一句');
});

test('B7 回归：序列化对坏输入安全（null/非数组/缺文本行）', () => {
  const ctx = boot();
  assert.equal(ctx.serializeLyricLinesToLrc(null), '', 'null 应为空串');
  assert.equal(ctx.serializeLyricLinesToLrc(undefined), '', 'undefined 应为空串');
  assert.equal(ctx.serializeLyricLinesToLrc([]), '', '空数组应为空串');
  assert.equal(ctx.serializeLyricLinesToLrc([null, {}, { text: '   ' }]), '', '无有效正文应跳过');
  assert.equal(ctx.serializeLyricLinesToLrc([{ start: 1 }]), '', '缺 text 字段应跳过');
});
