'use strict';

/**
 * 八期 C1：Torznab 候选质量分级纯函数契约（desktop/torznab/quality.js）。
 * ----------------------------------------------------------------------------
 * 覆盖计划 §3-C1 完成标准：
 *   - 标题分词 / release_like 门控（分辨率/编码/年份至少一类）；
 *   - Resolution / Source / HDR / Container / Audio 推断（含 CAM/TS/SCR、DV 仅 4K）；
 *   - Playability 五档（容器 + 编码 + 音频组合）；
 *   - suspect_size（声称 2160p 且体积已知且 < 600MiB）；
 *   - ContentKind（类别千位 2/5=视频、3=音频、1/4/7=非视频 + 名称词表补充）；
 *   - 导出冻结；分辨率排序口径复用 quality-core（不另立档位权重）。
 *
 * 运行：node --test tests/c1-torznab-quality.test.js
 */
const test = require('node:test');
const assert = require('node:assert');

const q = require('../desktop/torznab/quality');
const qualityCore = require('../public/video/quality/quality-core');

const GIB = 1024 * 1024 * 1024;
const MIB = 1024 * 1024;

// ===========================================================================
//  一、分词与 release_like 门控
// ===========================================================================

test('C1-quality-分词：小写化、数字间点保留、flat 视图供相邻词匹配', () => {
  assert.deepStrictEqual(q.tokenize('Movie DD5.1 H.264 HDR10+ WEB-DL'),
    ['movie', 'dd5.1', 'h.264', 'hdr10plus', 'web', 'dl']);
  // flat 视图把点拆开：h.264 → h,264；web-dl 本来就是 web,dl
  assert.deepStrictEqual(q.flatTokens('Movie DD5.1 H.264 WEB-DL'),
    ['movie', 'dd5', '1', 'h', '264', 'web', 'dl']);
});

test('C1-quality-release 门控：分辨率/编码，或「年份 + 其它发行特征」', () => {
  assert.strictEqual(q.isReleaseLike('Movie 1080p'), true, '分辨率');
  assert.strictEqual(q.isReleaseLike('Movie x264'), true, '编码');
  assert.strictEqual(q.isReleaseLike('Movie 2026 BluRay'), true, '年份 + 片源特征');
  assert.strictEqual(q.isReleaseLike('Movie 2026'), false, '孤立年份不放行');
  assert.strictEqual(q.isReleaseLike('Cambridge lectures on physics'), false);
  assert.strictEqual(q.isReleaseLike('Webcam basics'), false);
  assert.strictEqual(q.isReleaseLike('DV camcorder repair guide'), false, '裸 DV 不算证据');
  // 门控收紧反例：仅孤立年份时不得把普通词当 CAM/TC/SCR/TS
  assert.strictEqual(q.isReleaseLike('TS Eliot selected poems 1998'), false);
  assert.strictEqual(q.isReleaseLike('SCR blog 2024 recap'), false);
  assert.strictEqual(q.sourceOf('TS Eliot selected poems 1998'), 'Unknown');
  assert.strictEqual(q.sourceOf('SCR blog 2024 recap'), 'Unknown');
  // 门控生效：普通英文词不会被当成 CAM
  assert.strictEqual(q.sourceOf('Scrubs complete'), 'Unknown');
  assert.strictEqual(q.sourceOf('TS Eliot poetry reading'), 'Unknown');
  assert.strictEqual(q.sourceOf('lecture01.ts'), 'Unknown', '末尾 .ts 是扩展名');
});

// ===========================================================================
//  二、Resolution / Source / HDR
// ===========================================================================

test('C1-quality-Resolution：六档口径 + 与 quality-core 档位同源', () => {
  const cases = [
    ['Movie 2160p', '2160p'], ['Movie 4K UHD', '2160p'],
    ['Movie 1440p', '1440p'], ['Movie 2560x1440', '1440p'],
    ['Movie 1080p', '1080p'], ['Movie 1920x1080', '1080p'],
    ['Movie 720p', '720p'], ['Movie 480p', 'SD'], ['Movie DVDRip', 'SD'],
    ['Cambridge lectures', 'Unknown'],
  ];
  for (const [title, want] of cases) {
    assert.strictEqual(q.resolutionOf(title), want, title);
  }
  // 排序权重仍来自 quality-core，本模块不另立档位全序
  const a = q.analyze('Movie 4K');
  const b = q.analyze('Movie 1080p');
  assert.strictEqual(a.resolutionClass, '4K');
  assert.ok(qualityCore.resolutionRank(a.resolutionClass) > qualityCore.resolutionRank(b.resolutionClass),
    '4K 档权重必须高于 1080P（复用 quality-core）');
});

test('C1-quality-Source：CAM/TS/SCR/抢版识别与普通词排除', () => {
  const cams = [
    'New.Movie.2026.HDCAM.x264',
    'New Movie (2026) 1080p TS x264',
    'New.Movie.2026.TELESYNC.720p',
    'New Movie 2026 DVDScr XviD',
    'New Movie 2026 1080p CAM',
    'New.Movie.2026.HDTC.1080p',
  ];
  for (const t of cams) assert.strictEqual(q.sourceOf(t, true), 'CAM', t);

  const notCams = ['Cambridge lectures on physics', 'Webcam basics', 'TS Eliot poetry reading', 'Scrubs complete'];
  for (const t of notCams) assert.strictEqual(q.sourceOf(t, q.isReleaseLike(t)), 'Unknown', t);

  assert.strictEqual(q.sourceOf('Sintel (2010) 720p BRRip x264 -YTS', true), 'BluRay');
  assert.strictEqual(q.sourceOf('Movie 2024 1080p WEB-DL x264', true), 'WebDL');
  assert.strictEqual(q.sourceOf('Movie 2024 1080p WEBRip x264', true), 'WebRip');
  assert.strictEqual(q.sourceOf('Movie 2024 1080p HDTV x264', true), 'HDTV');
  assert.strictEqual(q.sourceOf('Show 480p DVDRip XviD', true), 'DVD');
});

test('C1-quality-HDR：hdr/hdr10plus/dovi/dolbyvision；DV 仅 4K 计', () => {
  assert.strictEqual(q.analyze('Planet.2023.2160p.UHD.BluRay.REMUX.HDR10+.DV.HEVC-GRP').hdr, true);
  const dv4k = q.analyze('Movie 2019 4K Dolby Vision x265');
  assert.strictEqual(dv4k.hdr, true);
  assert.strictEqual(dv4k.dolbyVision, true, '4K 的 DV 才算杜比视界');
  // 裸 DV@4K：词表命中且分辨率 2160p → DV 成立，并隐含 HDR。
  const dvBare4k = q.analyze('Movie 2019 2160p DV x265');
  assert.strictEqual(dvBare4k.dolbyVision, true, '裸 DV@4K 计杜比视界');
  assert.strictEqual(dvBare4k.hdr, true, '裸 DV@4K 隐含 HDR');
  const dv1080 = q.analyze('Movie 2019 1080p Dolby Vision x265');
  assert.strictEqual(dv1080.hdr, true, 'DV 隐含 HDR');
  assert.strictEqual(dv1080.dolbyVision, false, '非 4K 不计 DV');
  assert.strictEqual(q.analyze('DV camcorder repair guide').hdr, false);
  assert.strictEqual(q.analyze('Movie 2019 1080p x264').hdr, false);
});

// ===========================================================================
//  三、Container + Audio 组合
// ===========================================================================

test('C1-quality-Container：mp4/mkv/webm/avi/ts 等', () => {
  assert.strictEqual(q.containerOf('Movie 1080p mp4'), 'mp4');
  assert.strictEqual(q.containerOf('Movie 1080p mkv'), 'mkv');
  assert.strictEqual(q.containerOf('Lecture 01 [720p].webm'), 'webm');
  assert.strictEqual(q.containerOf('Show 480p DVDRip XviD.avi'), 'avi');
  assert.strictEqual(q.containerOf('Show S01E01 1080p TS'), 'ts');
  assert.strictEqual(q.containerOf('Movie 1080p x264'), 'Unknown');
  assert.strictEqual(q.containerOf('Sintel 720p YTS'), 'mp4', 'YTS 约定 MP4');
});

test('C1-quality-Audio：web 系优先 + DD/DD+/TrueHD/DTS 组合', () => {
  const cases = [
    ['Movie.2024.1080p.WEB-DL.DDP5.1.H.264-GRP', 'DD+'],
    ['Movie 2024 1080p WEB-DL DD+ 5.1 x264', 'DD+'],
    ['Movie.2024.2160p.WEB-DL.DDP5.1.Atmos.HEVC', 'DD+'],
    ['Movie 2024 1080p WEB E-AC-3 x264', 'DD+'],
    ['Movie 2024 1080p WEB-DL EAC-3 x264', 'DD+', 'EAC-3 连写变体'],
    ['Movie.2024.2160p.UHD.BluRay.EAC-3.HEVC', 'DD+', '点分连写变体'],
    ['Movie.2024.720p.HDTV.DD5.1.x264', 'DD'],
    ['Movie 2024 DVDRip AC3 XviD', 'DD'],
    ['Movie 2024 1080p BluRay AC-3 x264', 'DD'],
    ['Movie 2024 1080p DD 2.0', 'DD'],
    ['Movie.2024.1080p.BluRay.DTS-HD.MA.5.1.x264', 'DTS'],
    ['Movie.2024.2160p.UHD.BluRay.DTS-X.7.1', 'DTS'],
    ['Movie.2024.2160p.BluRay.REMUX.TrueHD.7.1.Atmos', 'TrueHD'],
    ['Movie.2024.1080p.WEB-DL.AAC2.0.H.264', 'AAC'],
    ['Movie 2024 1080p WEBRip x265 Opus', 'Opus'],
    ['Movie 2024 1080p BluRay DTS AAC x264', 'AAC', 'web 系优先'],
    ['Album [FLAC]', 'FLAC'],
  ];
  for (const [title, want] of cases) assert.strictEqual(q.audioOf(title, true), want, title);

  for (const title of ['Sintel 2010 1080p x264', 'Add+ multiply lecture', 'DD notes', 'Kodd2 drill']) {
    assert.strictEqual(q.audioOf(title, q.isReleaseLike(title)), 'Unknown', title);
  }
});

test('C1-quality-Playability：五档按容器+编码+音频组合判定', () => {
  const p = (container, codec, audio) => q.playabilityOf({ container, codec, audio });
  assert.strictEqual(p('mp4', 'x264', 'AAC'), 'Plays');
  assert.strictEqual(p('mp4', 'Unknown', 'AAC'), 'Plays');
  assert.strictEqual(p('mp4', 'x265', 'AAC'), 'Likely');
  assert.strictEqual(p('webm', 'VP9', 'Opus'), 'Plays');
  assert.strictEqual(p('mkv', 'Unknown', 'AAC'), 'Likely');
  assert.strictEqual(p('mkv', 'x264', 'AAC'), 'Likely');
  assert.strictEqual(p('Unknown', 'x265', 'AAC'), 'Unlikely', 'HEVC 不在 MP4/WebM');
  assert.strictEqual(p('mkv', 'x265', 'AAC'), 'Unlikely');
  assert.strictEqual(p('mp4', 'x264', 'DTS'), 'Unlikely', 'Dolby/DTS 系内置解不了');
  assert.strictEqual(p('mp4', 'x264', 'DD+'), 'Unlikely');
  assert.strictEqual(p('avi', 'x264', 'AAC'), 'NeedsFullPlayer');
  assert.strictEqual(p('ts', 'x264', 'AAC'), 'NeedsFullPlayer');
  assert.strictEqual(p('Unknown', 'XviD', 'AAC'), 'NeedsFullPlayer');
  assert.strictEqual(p('Unknown', 'Unknown', 'Unknown'), 'Unknown', '没说就不臆测');
});

test('C1-quality-suspect_size：2160p + 已知体积 + <600MiB', () => {
  assert.strictEqual(q.MIN_UHD_BYTES, 600 * MIB);
  const fake = q.analyze({ title: 'Movie.2025.2160p.4K.x265', sizeBytes: 400 * MIB });
  assert.strictEqual(fake.suspectSize, true);
  assert.strictEqual(q.analyze({ title: 'Movie.2025.2160p.4K.x265', sizeBytes: 14 * GIB }).suspectSize, false);
  assert.strictEqual(q.analyze({ title: 'Movie.2025.2160p', sizeBytes: undefined }).suspectSize, false, '体积未知不判');
  assert.strictEqual(q.analyze({ title: 'Movie.2025.2160p', sizeBytes: 0 }).suspectSize, false, '归一后 0=未知');
  assert.strictEqual(q.analyze({ title: 'Movie.2025.1080p', sizeBytes: 300 * MIB }).suspectSize, false, '只查 4K 声称');
});

// ===========================================================================
//  四、ContentKind
// ===========================================================================

test('C1-quality-ContentKind：类别千位 2/5=视频、3=音频、1/4/7=非视频', () => {
  const k = (title, cats) => q.analyze({ title, categories: cats }).contentKind;
  assert.strictEqual(k('Anything', ['2040']), 'Video');
  assert.strictEqual(k('Anything', ['5070']), 'Video');
  assert.strictEqual(k('Album', ['3000']), 'Audio');
  assert.strictEqual(k('Algorithms textbook', ['7000']), 'NotVideo');
  assert.strictEqual(k('Ubuntu 24.04', ['4000']), 'NotVideo');
  assert.strictEqual(k('XXX', ['1000']), 'NotVideo');
  assert.strictEqual(k('Anything', ['6000', '8000']), 'Unknown');
  assert.strictEqual(k('Lecture 3 720p x264', ['Other']), 'Video', '视频事实优先');
  assert.strictEqual(k('Course 1080p mp4', ['Books']), 'Video', '事实压过错误类别');
});

test('C1-quality-ContentKind：名称词表补充（无有效类别时）', () => {
  const k = (title) => q.analyze({ title }).contentKind;
  assert.strictEqual(k('Lectures on Physics audiobook'), 'Audio');
  assert.strictEqual(k('Lectures (Audio Book) m4b'), 'Audio');
  assert.strictEqual(k('Course recordings 320kbps'), 'Audio');
  assert.strictEqual(k('Album [FLAC]'), 'Audio');
  assert.strictEqual(k('Lectures on Physics [PDF]'), 'NotVideo');
  assert.strictEqual(k('Lectures on Physics (e-book, EPUB)'), 'NotVideo');
  assert.strictEqual(k('Kbpsx lectures'), 'Unknown', '整词匹配');
  assert.strictEqual(k('MIT 6.006 lectures'), 'Unknown');
  assert.strictEqual(k('Lecture 1 720p mp4 AAC'), 'Video', '容器也算事实');
});

test('C1-quality-ContentKind：类别名称串识别', () => {
  assert.strictEqual(q.categoryKindOf('Movies/HD'), 'Video');
  assert.strictEqual(q.categoryKindOf('PC/ISO'), 'NotVideo');
  assert.strictEqual(q.categoryKindOf('Music/Lossless'), 'Audio');
  assert.strictEqual(q.categoryKindOf('Audiobooks'), 'Audio');
  assert.strictEqual(q.categoryKindOf('Books/EBook'), 'NotVideo');
  assert.strictEqual(q.categoryKindOf('Other'), 'Unknown');
  // 词边界 + 先判 game/software：避免 Video Games / Facebook 误伤
  assert.strictEqual(q.categoryKindOf('Video Games'), 'NotVideo', '游戏类别不得因 video 命中');
  assert.strictEqual(q.categoryKindOf('PC Game'), 'NotVideo');
  assert.strictEqual(q.categoryKindOf('Xbox Console'), 'NotVideo');
  assert.strictEqual(q.categoryKindOf('Facebook'), 'Unknown', '整串 book 子串不得误判');
});

// ===========================================================================
//  五、导出冻结
// ===========================================================================

test('C1-quality-导出：冻结对象与常量，外部写入无效', () => {
  assert.strictEqual(Object.isFrozen(q), true);
  assert.strictEqual(Object.isFrozen(q.RESOLUTIONS), true);
  assert.strictEqual(Object.isFrozen(q.PLAYABILITY), true);
  assert.throws(() => { q.analyze = function () { return null; }; }, TypeError);
  assert.strictEqual(typeof q.analyze, 'function');
});
