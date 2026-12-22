'use strict';

/**
 * tests/lx-lyric-lx-source.test.js — 批 T15.5b（改道批）：歌词统一走 /api/lx-source/lyric
 *
 * 契约（T15.5a §6 + 本分支 server.js POST /api/lx-source/lyric）：
 *   POST body {source, musicInfo} → {ok:true, source, lyric, tlyric, rlyric, lxlyric}；
 *   失败 502 LX_SOURCE_LYRIC_FAILED。前端不得再消费官方歌词路由
 *   （/api/lyric、/api/qq/lyric、/api/kugou/lyric、/api/qishui/lyric、/api/spotify/lyric），
 *   网易云翻译兜底链（/api/search + /api/lyric）随上游一并删除；
 *   无 lx 源映射（汽水/Spotify/本地/播客/lx-custom-source）不发网络，优雅降级「暂无歌词」标题兜底。
 * 手法：vm 顶层加载 00-lyrics-fetch-parse.js（函数全部落全局），apiJson 走沙箱记录桩。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const P_LYRIC = 'public/js/modules/06-lyrics/00-lyrics-fetch-parse.js';
const lyricSource = fs.readFileSync(path.join(ROOT, P_LYRIC), 'utf8');

function makeEl() {
  return {
    textContent: '',
    innerHTML: '',
    style: {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    querySelectorAll: () => [],
    querySelector: () => null,
    addEventListener() {},
  };
}

function makeSandbox(overrides) {
  const calls = { api: [], lyricStates: [], preferred: [] };
  const sandbox = Object.assign({
    console, JSON, Math, Date, String, Number, Array, Object, Boolean, Promise, RegExp, Error,
    setTimeout, clearTimeout, encodeURIComponent, decodeURIComponent, AbortController,
    calls,
    trackSwitchToken: 1,
    playQueue: [],
    currentIdx: 0,
    audio: null,
    document: {
      getElementById: () => makeEl(),
      querySelector: () => null,
      querySelectorAll: () => [],
    },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    // 生产环境里 05-playback 束的函数经 Annex B 泄漏为全局；此处复刻语义（07-search.js:434-448）。
    songProviderKey: (song) => {
      if (song && (song.provider === 'qq' || song.source === 'qq')) return 'qq';
      if (song && (song.provider === 'kugou' || song.source === 'kugou' || song.hash || song.audioHash)) return 'kugou';
      if (song && (song.provider === 'qishui' || song.source === 'qishui')) return 'qishui';
      if (song && (song.provider === 'spotify' || song.source === 'spotify' || song.spotifyId)) return 'spotify';
      return 'netease';
    },
    playbackDurationFromSong: () => 206,
    normalizeStageLyricText: (v) => String(v == null ? '' : v).trim(),
    // 同上：cloneLyricLine(s) 定义于 05-playback/06-track-detail-lyrics-actions.js:795-804，
    // attachLyricTranslations/parseLyricResponseToOriginalState 依赖它，沙箱按生产语义复刻。
    cloneLyricLine: (line) => (line && typeof line === 'object'
      ? Object.assign({}, line, Array.isArray(line.words) ? { words: line.words.map((w) => Object.assign({}, w)) } : {})
      : line),
    cloneLyricLines: (lines) => (Array.isArray(lines) ? lines : []).map((line) => sandbox.cloneLyricLine(line)),
    setOriginalLyricsState: (lines, karaoke, timing, trans, transSource) => {
      calls.lyricStates.push({ lines, karaoke, timing, trans, transSource });
    },
    applyPreferredLyricsForCurrent: () => { calls.preferred.push(1); },
    updateCustomLyricControls: () => {},
    currentLyricSong: () => sandbox.__song || null,
    originalLyricsState: null,
    lyricsLines: [],
    lyricsHasNativeKaraoke: false,
    lyricsTimingSource: 'pending',
    lyricsTranslationLines: [],
    lyricsTranslationSource: 'none',
    startupAutoplayPreference: false,
    restoredLastPlaybackSnapshot: false,
    pendingPlaybackResumeAt: 0,
    apiJson: async (url, opts) => {
      calls.api.push({ url, opts });
      if (sandbox.__apiImpl) return sandbox.__apiImpl(url, opts);
      return { ok: true, source: 'tx', lyric: '[00:01.00]第一行\n[00:05.00]第二行', tlyric: '', rlyric: '', lxlyric: '' };
    },
  }, overrides || {});
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(lyricSource, sandbox, { filename: P_LYRIC });
  return sandbox;
}

function parseBody(sb, i) {
  const call = sb.calls.api[i || 0];
  assert.ok(call, 'apiJson 必须被调用');
  return JSON.parse(call.opts.body);
}

test('T15.5b歌词①：QQ 歌走 POST /api/lx-source/lyric（source=tx + musicInfo.mid），不再有官方 /api/qq/lyric', async () => {
  const sb = makeSandbox();
  await sb.fetchLyric({ source: 'qq', provider: 'qq', name: '夜空中最亮的星', artist: 'xyz', mid: 'ABC123', id: '004' }, 1, 0);
  assert.equal(sb.calls.api.length, 1, '只应命中一次歌词请求: ' + JSON.stringify(sb.calls.api.map((c) => c.url)));
  assert.equal(sb.calls.api[0].url, '/api/lx-source/lyric');
  assert.equal(sb.calls.api[0].opts.method, 'POST');
  const body = parseBody(sb);
  assert.equal(body.source, 'tx');
  assert.equal(body.musicInfo.mid, 'ABC123');
  assert.equal(body.musicInfo.name, '夜空中最亮的星');
  assert.equal(body.musicInfo.singer, 'xyz');
  const state = sb.calls.lyricStates[sb.calls.lyricStates.length - 1];
  assert.ok(state && state.lines && state.lines.length >= 2, '响应必须被映射为歌词行');
  assert.equal(state.lines[0].text, '第一行');
});

test('T15.5b歌词②：酷狗→kg（hash 透传）、网易云→wy、lx 源名直通（kw/mg）', async () => {
  const sb = makeSandbox();
  await sb.fetchLyric({ source: 'kugou', name: '海阔天空', artist: 'Beyond', hash: 'H123456' }, 1, 0);
  assert.equal(parseBody(sb).source, 'kg');
  assert.equal(parseBody(sb).musicInfo.hash, 'H123456');
  const sb2 = makeSandbox();
  await sb2.fetchLyric({ source: 'netease', name: 'n', artist: 'a', id: 123 }, 1, 0);
  assert.equal(parseBody(sb2).source, 'wy');
  const sb3 = makeSandbox();
  await sb3.fetchLyric({ source: 'kw', name: 'n', artist: 'a', songmid: 'k1' }, 1, 0);
  assert.equal(parseBody(sb3).source, 'kw');
  const sb4 = makeSandbox();
  await sb4.fetchLyric({ source: 'mg', name: 'n', artist: 'a', id: 'm1' }, 1, 0);
  assert.equal(parseBody(sb4).source, 'mg');
  [sb, sb2, sb3, sb4].forEach((s) => {
    assert.equal(s.calls.api[0].url, '/api/lx-source/lyric');
  });
});

test('T15.5b歌词③：汽水/Spotify/本地无 lx 映射——零网络、优雅降级标题兜底（T16c：播客态已整条下线，fixture 随批摘除）', async () => {
  const songs = [
    { source: 'qishui', provider: 'qishui', name: '汽水曲', artist: 'a', id: 'q1' },
    { source: 'spotify', provider: 'spotify', name: 'SP曲', artist: 'a', spotifyId: 's1' },
    { type: 'local', source: 'local', name: '本地曲', artist: 'a', localUrl: 'file:///x.mp3' },
  ];
  for (const song of songs) {
    const sb = makeSandbox();
    await sb.fetchLyric(song, 1, 0);
    assert.equal(sb.calls.api.length, 0, '不得发起歌词请求（无 lx 源映射）: ' + song.name + ' -> ' + JSON.stringify(sb.calls.api.map((c) => c.url)));
    const state = sb.calls.lyricStates[sb.calls.lyricStates.length - 1];
    assert.ok(state, '必须落一个降级状态: ' + song.name);
    assert.equal(state.timing, 'fallback');
    assert.ok(state.lines.length === 1 && state.lines[0].fallback === true, '标题兜底行（暂无歌词形态）: ' + song.name);
  }
});

test('T15.5b歌词④：lxlyric 逐字歌词解析（上游 parseLxWordLyricText 形态，source=lx-karaoke）', async () => {
  const sb = makeSandbox({
    __apiImpl: async () => ({
      ok: true,
      source: 'tx',
      lyric: '[00:01.00]第一行',
      tlyric: '',
      lxlyric: '[00:02.00]<200,400>He[00:02.60]<0,600>llo\n[00:04.00]<200,500>世[00:04.50]<0,500>界',
    }),
  });
  await sb.fetchLyric({ source: 'tx', name: 'n', singer: 'a', mid: 'm' }, 1, 0);
  const state = sb.calls.lyricStates[sb.calls.lyricStates.length - 1];
  const karaoke = (state.lines || []).filter((line) => line.words && line.words.length);
  assert.ok(karaoke.length >= 2, 'lxlyric 逐字行必须生效: ' + JSON.stringify(state.lines));
  assert.equal(karaoke[0].text, 'Hello');
  assert.equal(karaoke[0].words[0].text, 'He');
  assert.ok(karaoke[0].words[0].t >= 2.1 && karaoke[0].words[0].t <= 2.6, '词首字相对时间=行时+start/1000: ' + karaoke[0].words[0].t);
  assert.equal(karaoke[0].words[0].source || 'lx-karaoke', 'lx-karaoke');
});

test('T15.5b歌词⑤：队列预取/缓存刷新同样改道 lx，且不再有网易云翻译兜底链', () => {
  const text = lyricSource;
  assert.ok(!/\/api\/qq\/lyric/.test(text), '官方 QQ 歌词路由不得回潮');
  assert.ok(!/\/api\/kugou\/lyric/.test(text), '官方酷狗歌词路由不得回潮');
  assert.ok(!/\/api\/qishui\/lyric/.test(text), '官方汽水歌词路由不得回潮');
  assert.ok(!/\/api\/spotify\/lyric/.test(text), '官方 Spotify 歌词路由不得回潮');
  assert.ok(!/'\/api\/lyric\?id='/.test(text), '官方网易云歌词路由不得回潮');
  assert.ok(!/\/api\/search\?keywords=/.test(text), '翻译兜底链（官方搜索）必须随上游删除');
  assert.ok(!/scheduleNeteaseLyricTranslationFallback/.test(text), '网易云翻译兜底调度链必须退役');
  assert.ok(!/findNeteaseLyricFallbackCandidate/.test(text), '网易云兜底候选查找必须退役');
});

test('T15.5b歌词⑥：裸 id 调用（旧 /api/lyric?id= 语义）映射 wy 且带 id', async () => {
  const sb = makeSandbox();
  await sb.fetchLyric(95237, 1, 0);
  assert.equal(sb.calls.api.length, 1);
  assert.equal(sb.calls.api[0].url, '/api/lx-source/lyric');
  assert.equal(parseBody(sb).source, 'wy');
  assert.equal(String(parseBody(sb).musicInfo.id), '95237');
});

// B7（含返修）：parseLyricText 时间标签改为行首严格相邻锚定，避免正文方括号伪造时间行。

test('B7 在线侧：行中时钟形态方括号按普通文本保留，不伪造时间行', () => {
  const sb = makeSandbox();
  const parsed = sb.parseLyricText('[00:01.00]正常 [00:99.00]伪造\n[00:05.00]普通');
  assert.equal(parsed.length, 2, '不得因行中方括号增加行数');
  assert.equal(parsed[0].text, '正常 [00:99.00]伪造');
  assert.ok(parsed.every((l) => l.t < 99), '不得出现 99s 伪造时间');
  assert.equal(parsed[1].text, '普通');
});

test('B7 在线侧：一行多个前导时间标签仍按既有语义产出重复行', () => {
  const sb = makeSandbox();
  const parsed = sb.parseLyricText('[00:01.00][00:03.00]同一句');
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].t, 1);
  assert.equal(parsed[1].t, 3);
  assert.equal(parsed[0].text, '同一句');
  assert.equal(parsed[1].text, '同一句');
});

test('B7 在线侧：metadata 行不进行程；行首缩进/制表符/BOM 容错恢复', () => {
  const sb = makeSandbox();
  const parsed = sb.parseLyricText('[ti:歌名]\n[ar:歌手]\n[00:02.00]正文');
  assert.equal(parsed.length, 1, 'ti/ar 元数据不得成为歌词行');
  assert.equal(parsed[0].t, 2);
  assert.equal(parsed[0].text, '正文');
  // 行首空白属真实 LRC 偶见写法（自定义歌词粘贴、外部工具导出），必须可解析且正文不被吞。
  const indented = sb.parseLyricText('  [00:02.00]正文');
  assert.equal(indented.length, 1, '行首空格后的时间标签应正常解析');
  assert.equal(indented[0].t, 2);
  assert.equal(indented[0].text, '正文');
  const tabbed = sb.parseLyricText('\t[00:02.00]正文');
  assert.equal(tabbed.length, 1, '行首制表符后的时间标签应正常解析');
  assert.equal(tabbed[0].text, '正文');
  // \s 含 U+FEFF，文件头 BOM 不应吞掉首个标签行。
  const bom = sb.parseLyricText('\uFEFF[00:02.00]正文');
  assert.equal(bom.length, 1, 'BOM 视作前导空白，首个标签行仍可解析');
  assert.equal(bom[0].text, '正文');
});

test('B7 在线侧：坏输入安全（null/非字符串/空文本/纯标签行）', () => {
  const sb = makeSandbox();
  assert.equal(sb.parseLyricText(null).length, 0, 'null 应为空行');
  assert.equal(sb.parseLyricText(undefined).length, 0, 'undefined 应为空行');
  assert.equal(sb.parseLyricText(123).length, 0, '非字符串应为空行');
  assert.equal(sb.parseLyricText('').length, 0, '空串应为空行');
  assert.equal(sb.parseLyricText('   \n\t\n').length, 0, '纯空白应为空行');
  assert.equal(sb.parseLyricText('[00:01.00]').length, 0, '只有标签没有正文的行应跳过');
  assert.equal(sb.parseLyricText('[00:01.00][00:02.00]').length, 0, '多个前导标签但无正文应跳过');
  const spaced = sb.parseLyricText('  [00:01.00] 正文 ');
  assert.equal(spaced.length, 1, '行首空白+标签后的正文仍正常解析');
  assert.equal(spaced[0].t, 1);
  assert.equal(spaced[0].text, '正文', '标签后/正文首尾留白应被 trim');
  const multiSpaced = sb.parseLyricText('[00:01.00] [00:02.00] 正文');
  assert.equal(multiSpaced.length, 1, '前导标签间空白不再视为同一组标签，后续方括号并入正文');
  assert.equal(multiSpaced[0].t, 1);
  assert.equal(multiSpaced[0].text, '[00:02.00] 正文');
  const spaceText = sb.parseLyricText('[00:01.00] 文本');
  assert.equal(spaceText.length, 1, '标签后跟空格正文仍正常解析');
  assert.equal(spaceText[0].t, 1);
  assert.equal(spaceText[0].text, '文本');
});

test('B7 返修：序列化折叠空格后的回环不增行（行首空白+方括号）', () => {
  const sb = makeSandbox();
  // serializeLyricLinesToLrc 会把正文里的 CR/LF/NUL 折成单个空格，这里直接构造其输出形态。
  const folded = '[00:01.000]' + '\n[00:99.00]伪造'.replace(/[\r\n\x00]+/g, ' ');
  assert.equal(folded, '[00:01.000] [00:99.00]伪造');
  const parsed = sb.parseLyricText(folded) || [];
  assert.equal(parsed.length, 1, '回读不得因折叠空格把正文方括号变成第二个时间标签');
  assert.equal(parsed[0].t, 1, '不得伪造 [00:99] 时间行');
  assert.ok(parsed[0].text.indexOf('[00:99.00]') >= 0, '原方括号片段应保留在正文里');
  assert.ok(parsed[0].text.indexOf('伪造') >= 0, '原正文片段应完整保留');
});
