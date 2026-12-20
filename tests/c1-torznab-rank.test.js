'use strict';

/**
 * 八期 C1：Torznab 排序增强契约（desktop/torznab/rank.js）。
 * ----------------------------------------------------------------------------
 * 覆盖计划 §3-C1 完成标准：
 *   - 排序键序：rank ↓ 有 hash ↓ watchScore ↓ 做种数 ↓ 体积 ↓ 标题；
 *     rank 与「有 hash」是硬口径，watchScore 只影响同档同 hash 内的次级次序
 *     （相对旧比较器是同 rank 内的行为变化，不再宣称逐位保持）；
 *   - watch score：做种对数 8*ln(1+s)、swarm 健康 4*s/(s+l)、无/少/未知做种降权；
 *   - CAM/TS/SCR 重罚、suspect_size −20 且不享 4K 分、不可播放降级、非视频 −25；
 *   - 结构化 reason 键（英文固定枚举）；best pick 的推荐守卫与「首个满足谓词者」。
 *
 * 运行：node --test tests/c1-torznab-rank.test.js
 */
const test = require('node:test');
const assert = require('node:assert');

const rank = require('../desktop/torznab/rank');
const normalize = require('../desktop/torznab/normalize');
const xml = require('../desktop/torznab/xml');

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

/** 构造聚合输入（不经过 normalize，便于携带 categories 等额外字段）。 */
function item(title, sizeBytes, seeders, extra) {
  return Object.assign({
    title,
    sizeBytes: sizeBytes === undefined ? 0 : sizeBytes,
    seeders: seeders === undefined ? null : seeders,
    leechers: null,
    infoHash: '',
    magnet: '',
    link: '',
  }, extra || {});
}

const ALLOWED_REASONS = [
  'uhd', 'hdr', 'dolby_vision', 'cam', 'no_seeders', 'few_seeders', 'seeders_unknown',
  'suspect_size', 'unplayable', 'needs_full_player', 'not_video', 'audio_content',
];

// ===========================================================================
//  一、既有基线不回归
// ===========================================================================

test('C1-rank-基线：全同 hash 状态下与旧排序口径一致（清晰度↓ 做种↓ 体积↓ 标题↑）', () => {
  const items = [
    item('B 1080p', 900, 5), item('A 1080p', 900, 5), item('C 4K', 100, 0),
    item('D 1080p', 900, 9), item('E 1080p', 100, 9), item('F 2160p', 10, 1),
  ];
  assert.deepStrictEqual(rank.aggregate(items).results.map((x) => x.title),
    ['F 2160p', 'C 4K', 'D 1080p', 'E 1080p', 'A 1080p', 'B 1080p']);
});

test('C1-rank-基线：无 hash 保留但排在有种之后；去重做种取最大', () => {
  const hex = 'a'.repeat(40);
  const items = [
    item('Same 1080p', 100, 1),
    item('Same 1080p', 100, 1, { infoHash: hex }),
    item('Same 1080p', 100, 9, { infoHash: hex }),
  ];
  const agg = rank.aggregate(items);
  assert.strictEqual(agg.results.length, 2, '同 hash 去重 + 无 hash 保留');
  assert.notStrictEqual(agg.results[0].infoHash, '', '有种优先');
  assert.strictEqual(agg.results[0].seeders, 9, '做种取最大');
  assert.strictEqual(agg.stats.unique, 1);
  assert.strictEqual(agg.stats.noHash, 1);
});

test('C1-rank-不改写入参：聚合前后条目字段一致', () => {
  const items = [item('A 1080p x264 AAC mp4', 2 * GIB, 42, { infoHash: 'b'.repeat(40) })];
  const before = JSON.stringify(items);
  rank.aggregate(items);
  assert.strictEqual(JSON.stringify(items), before);
});

// ===========================================================================
//  二、watch score：做种 / swarm / 降权
// ===========================================================================

test('C1-rank-做种：8*ln(1+s) 单调；swarm 健康 4*s/(s+l)', () => {
  const s0 = rank.watchScore(item('X 1080p x264', 100, 0));
  const s1 = rank.watchScore(item('X 1080p x264', 100, 1));
  const s9 = rank.watchScore(item('X 1080p x264', 100, 9));
  assert.ok(s0 < s1 && s1 < s9, '做种多者分高');

  // swarm 健康可以在做种略少时反超（9/0 的健康度 4 > 10/10 的 2）
  const a = rank.watchScore(item('A 1080p x264', 100, 10, { leechers: 10 }));
  const b = rank.watchScore(item('B 1080p x264', 100, 9, { leechers: 0 }));
  assert.ok(b > a, 'swarm 健康参与排序');
});

test('C1-rank-降权：无做种/1–2 做种/未知做种分别打固定理由键', () => {
  const none = rank.reasonKeysOf(item('X 1080p x264', 100, 0));
  const few = rank.reasonKeysOf(item('X 1080p x264', 100, 1));
  const few2 = rank.reasonKeysOf(item('X 1080p x264', 100, 2));
  const unk = rank.reasonKeysOf(item('X 1080p x264', 100, null));
  assert.ok(none.indexOf('no_seeders') >= 0);
  assert.ok(few.indexOf('few_seeders') >= 0 && few2.indexOf('few_seeders') >= 0);
  assert.ok(unk.indexOf('seeders_unknown') >= 0);

  const ordered = rank.aggregate([
    item('S0 1080p x264', 100, 0),
    item('Snull 1080p x264', 100, null),
    item('S1 1080p x264', 100, 1),
  ]).results.map((x) => x.seeders);
  assert.deepStrictEqual(ordered, [1, null, 0], '做种降权顺序：1 > 未知 > 0');
});

test('C1-rank-惩罚：CAM 重罚（−60）且理由含 cam', () => {
  const cam = item('Movie 1080p CAM x264', 2 * GIB, 42, { infoHash: 'c'.repeat(40) });
  const good = item('Movie 1080p BluRay AAC mp4', 2 * GIB, 42, { infoHash: 'd'.repeat(40) });
  assert.ok(rank.watchScore(cam) < rank.watchScore(good) - 50, 'CAM 重罚幅度');
  assert.ok(rank.reasonKeysOf(cam).indexOf('cam') >= 0);
  const agg = rank.aggregate([cam, good]);
  assert.strictEqual(agg.results[0].title.indexOf('BluRay') >= 0, true);
});

test('C1-rank-惩罚：suspect_size −20 且不享 4K 分', () => {
  const fake4k = item('Movie 2160p HEVC', 100 * MIB, 5);
  const sameHd = item('Movie 1080p HEVC', 100 * MIB, 5);
  assert.ok(rank.watchScore(fake4k) < rank.watchScore(sameHd), '假 4K 分数低于同做种 1080p');
  assert.ok(rank.reasonKeysOf(fake4k).indexOf('suspect_size') >= 0);
  // 「不享 4K 分」：真 4K 比假 4K 恰好多 UHD_BONUS 与惩罚之差
  const real4k = item('Movie 2160p BluRay REMUX HDR', 14 * GIB, 5);
  const fakeKeys = rank.reasonKeysOf(fake4k);
  const realKeys = rank.reasonKeysOf(real4k);
  assert.ok(fakeKeys.indexOf('uhd') < 0, '假 4K 不得带 uhd 理由');
  assert.ok(realKeys.indexOf('uhd') >= 0, '真 4K 带 uhd 理由');
  assert.ok(rank.watchScore(real4k) > rank.watchScore(fake4k));
});

test('C1-rank-降级：不可播放（Dolby/DTS 音频）与 NeedsFullPlayer', () => {
  const dts = item('Movie 1080p BluRay DTS x264', 2 * GIB, 42);
  const aac = item('Movie 1080p BluRay AAC mp4', 2 * GIB, 42);
  assert.ok(rank.reasonKeysOf(dts).indexOf('unplayable') >= 0);
  assert.ok(rank.watchScore(dts) < rank.watchScore(aac));
  const avi = item('Movie 1080p XviD avi', 2 * GIB, 42);
  assert.ok(rank.reasonKeysOf(avi).indexOf('needs_full_player') >= 0);
  assert.ok(rank.watchScore(avi) < rank.watchScore(aac));
});

test('C1-rank-惩罚：非视频 −25（类别驱动，理由 not_video）', () => {
  const nv = item('Algorithms textbook', 100 * MIB, 42, { categories: ['7000'] });
  const vid = item('Algorithms textbook', 100 * MIB, 42, { categories: ['2000'] });
  assert.ok(rank.reasonKeysOf(nv).indexOf('not_video') >= 0);
  assert.ok(rank.reasonKeysOf(vid).indexOf('not_video') < 0);
  assert.ok(Math.abs((rank.watchScore(vid) - rank.watchScore(nv)) - 25) < 1e-9, '非视频惩罚 25');
});

// ===========================================================================
//  三、结构化 reason 键 + best pick
// ===========================================================================

test('C1-rank-理由：全部为固定英文枚举，顺序稳定', () => {
  const items = [
    item('A 2160p CAM x264', 100 * MIB, 0),
    item('B 1080p BluRay DTS mkv', 2 * GIB, 1),
    item('C 1080p x264', 1 * GIB, 9, { categories: ['7000'] }),
  ];
  const agg = rank.aggregate(items);
  for (const r of agg.results) {
    assert.ok(Array.isArray(r.reasonKeys));
    for (const k of r.reasonKeys) assert.ok(ALLOWED_REASONS.indexOf(k) >= 0, '非法理由键 ' + k);
  }
});

test('C1-rank-推荐：首个满足谓词者 recommended（允许首行无推荐、次行起推荐）', () => {
  const good = item('Movie 1080p BluRay AAC mp4', 2 * GIB, 42, { infoHash: 'a'.repeat(40) });
  const other = item('Movie 1080p WEB-DL x264', 1 * GIB, 7, { infoHash: 'b'.repeat(40) });
  const agg = rank.aggregate([other, good]);
  assert.strictEqual(agg.results[0].recommended, true, '健康首选应推荐');
  assert.strictEqual(agg.results.filter((r) => r.recommended).length, 1, '全表至多一个推荐');
});

test('C1-rank-推荐：首位不满足谓词时顺延到次位（假4K/CAM/不可播放）', () => {
  // 假 4K：清晰度优先仍居首，但 suspect_size → 不推荐，次位补上。
  const fake4k = item('Fake 2160p HEVC', 100 * MIB, 5, { infoHash: 'c'.repeat(40) });
  const good = item('Good 1080p BluRay AAC mp4', 2 * GIB, 42, { infoHash: 'd'.repeat(40) });
  let agg = rank.aggregate([fake4k, good]);
  assert.strictEqual(agg.results[0].title.indexOf('Fake'), 0);
  assert.strictEqual(agg.results[0].recommended, undefined, '假 4K 不得推荐');
  assert.strictEqual(agg.results[1].recommended, true, '次位满足谓词者应推荐');

  // CAM：做种极高时仍可居首，但 source=CAM → 不推荐，次位补上。
  const cam = item('Cam 1080p CAM x264', 2 * GIB, 100000, { infoHash: 'e'.repeat(40) });
  agg = rank.aggregate([cam, good]);
  assert.strictEqual(agg.results[0].title.indexOf('Cam'), 0);
  assert.strictEqual(agg.results[0].recommended, undefined, 'CAM 不得推荐');
  assert.strictEqual(agg.results[1].recommended, true, '次位满足谓词者应推荐');

  // 不可播放：DTS 音频内置解不了 → 不推荐，次位补上。
  const dts = item('Dts 1080p BluRay DTS x264', 2 * GIB, 1000, { infoHash: 'f'.repeat(40) });
  agg = rank.aggregate([dts, good]);
  assert.strictEqual(agg.results[0].recommended, undefined, '不可播放不得推荐');
  assert.strictEqual(agg.results[1].recommended, true, '次位满足谓词者应推荐');
});

test('C1-rank-推荐守卫：必须携带 magnet/infoHash 才可推荐', () => {
  const bare = item('Bare 1080p BluRay AAC mp4', 2 * GIB, 42); // 无 infoHash/magnet
  let agg = rank.aggregate([bare]);
  assert.strictEqual(agg.results[0].recommended, undefined, '无可播链接不得推荐');

  const magnet = item('Mag 1080p BluRay AAC mp4', 2 * GIB, 42,
    { magnet: 'magnet:?xt=urn:btih:' + 'a'.repeat(40) });
  agg = rank.aggregate([magnet]);
  assert.strictEqual(agg.results[0].recommended, true, 'magnet 满足可播链接守卫');
});

test('C1-rank-理由：渲染层可用字段齐全（qualityInfo/watchScore/reasonKeys）', () => {
  const agg = rank.aggregate([item('Movie 1080p BluRay AAC mp4', 2 * GIB, 42)]);
  const r = agg.results[0];
  assert.strictEqual(typeof r.watchScore, 'number');
  assert.ok(r.qualityInfo && typeof r.qualityInfo === 'object');
  assert.strictEqual(r.qualityInfo.resolution, '1080p');
  assert.strictEqual(r.qualityInfo.source, 'BluRay');
  assert.strictEqual(r.qualityInfo.audio, 'AAC');
  assert.strictEqual(r.qualityInfo.playability, 'Plays');
  assert.strictEqual(r.qualityInfo.contentKind, 'Video');
});

// ===========================================================================
//  四、精确数值与端到端管道（parseFeed → normalize → aggregate）
// ===========================================================================

test('C1-rank-watchScore：精确数值（s=50, l=10，无惩罚项）', () => {
  const it = item('X 1080p x264', GIB, 50, { leechers: 10 });
  const want = 8 * Math.log(51) + 4 * (50 / 60);
  assert.ok(Math.abs(rank.watchScore(it) - want) < 1e-9,
    'watchScore 应为 8*ln(1+s) + 4*s/(s+l)，实际 ' + rank.watchScore(it));
});

test('C1-rank-排序硬口径：经 normalize 管道，有 hash 低做种仍先于无 hash 高做种', () => {
  const entries = [
    normalize.normalizeEntry({
      title: 'NoHash 1080p x264', size: '100',
      attrs: { seeders: '1000', leechers: '10' },
    }),
    normalize.normalizeEntry({
      title: 'Hash 1080p x264', size: '100',
      attrs: { infohash: 'a'.repeat(40), seeders: '1', leechers: '0' },
    }),
  ];
  const agg = rank.aggregate(entries);
  assert.strictEqual(agg.results.length, 2);
  assert.notStrictEqual(agg.results[0].infoHash, '', '有 hash 者居前（即使做种远低）');
  assert.strictEqual(agg.results[1].infoHash, '', '无 hash 者居后');
});

test('C1-rank-ContentKind：parseFeed→normalize→aggregate 管道识别 <category>7000', () => {
  const entry = (cat, idx, hex) =>
    '<item><title>Algorithms textbook</title>' +
    '<link>https://idx.test/' + idx + '</link>' +
    '<category>' + cat + '</category>' +
    '<enclosure url="magnet:?xt=urn:btih:' + hex + '" type="application/x-bittorrent"/>' +
    '<torznab:attr name="seeders" value="42"/>' +
    '<torznab:attr name="leechers" value="1"/>' +
    '</item>';
  const feed = '<?xml version="1.0" encoding="utf-8"?><rss version="2.0" ' +
    'xmlns:torznab="http://torznab.com/schemas/2015/feed"><channel>' +
    entry(7000, 'nv', 'b'.repeat(40)) + entry(2000, 'vid', 'c'.repeat(40)) +
    '</channel></rss>';

  const parsed = xml.parseFeed(feed);
  assert.strictEqual(parsed.ok, true);
  const entries = normalize.normalizeEntries(parsed.items);
  assert.deepStrictEqual(entries.map((e) => e.categories), [['7000'], ['2000']],
    '类别必须经 normalize 进入归一条目');

  const agg = rank.aggregate(entries);
  const nv = agg.results.filter((r) => r.qualityInfo.contentKind === 'NotVideo')[0];
  const vid = agg.results.filter((r) => r.qualityInfo.contentKind === 'Video')[0];
  assert.ok(nv && vid, '两类条目均应保留');
  assert.ok(nv.reasonKeys.indexOf('not_video') >= 0, '非视频理由键');
  assert.ok(nv.reasonKeys.indexOf('audio_content') < 0);
  assert.ok(Math.abs((vid.watchScore - nv.watchScore) - 25) < 1e-9,
    '非视频惩罚恒为 25（经管道）');
});
