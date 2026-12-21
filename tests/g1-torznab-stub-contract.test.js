'use strict';

/**
 * G1：伪 Torznab 索引器响应契约（XML → 受限解析 → 归一 → 分级/推荐）。
 * ----------------------------------------------------------------------------
 * 背景：G0 基线用 globalPlayer.startMagnet 直连，绕过了「详情 → 候选面板」发现链；
 *   G1 在隔离 QA 里用本地伪索引器打通该链（_scratch/g-series/tools/torznab-stub.js）。
 *   本用例把该桩的**响应形态**固化为回归：确保它严格落在 desktop/torznab/xml.js
 *   的受限解析面内（item/title/link/guid/size/enclosure/torznab:attr/category），
 *   并经 normalize/rank 产出 C1 分级与推荐徽标，且远端文本全程可安全进 DOM。
 *
 * 不触网、不起子进程；XML 由内联同构生成器产出（与 gitignore 的真桩逐字段对齐，见下）。
 * 运行：node --test tests/g1-torznab-stub-contract.test.js
 */
const test = require('node:test');
const assert = require('node:assert');

const xml = require('../desktop/torznab/xml');
const normalize = require('../desktop/torznab/normalize');
const rank = require('../desktop/torznab/rank');

const H = (c) => c.repeat(40);
const MAG = (h) => 'magnet:?xt=urn:btih:' + h;

/**
 * 内联同构生成器：逐字段对齐 `_scratch/g-series/tools/torznab-stub.js` 的
 * `buildAtomXml`（esc + item/title/link/guid/size/enclosure/torznab:attr/category，
 * 根为 RSS 2.0）。**不直接 require 真桩**——该文件位于 .gitignore 的 `_scratch/`，
 * 测试 require 它会在干净克隆/CI 上不可复现；故在此内联同构实现并加注，
 * 契约覆盖面与真桩一致（G1 评审 P3 二选一：选内联）。
 */
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildAtomXml(entries) {
  const list = Array.isArray(entries) ? entries : [];
  const items = list.map((e, i) => {
    const magnet = String(e.magnet || '');
    const infoHash = String(e.infoHash || (magnet.match(/btih:([A-Za-z0-9]+)/i) || [])[1] || '');
    const attrs = [];
    if (infoHash) attrs.push(['infohash', infoHash]);
    if (e.seeders !== undefined && e.seeders !== null) attrs.push(['seeders', String(e.seeders)]);
    if (e.leechers !== undefined && e.leechers !== null) attrs.push(['leechers', String(e.leechers)]);
    if (e.size !== undefined && e.size !== null) attrs.push(['size', String(e.size)]);
    const attrXml = attrs.map(([k, v]) => '    <torznab:attr name="' + esc(k) + '" value="' + esc(v) + '"/>').join('\n');
    const cat = e.category !== undefined && e.category !== null ? String(e.category) : '5000';
    return [
      '  <item>',
      '    <title>' + esc(e.title) + '</title>',
      '    <link>' + esc(magnet) + '</link>',
      '    <guid>' + esc(e.guid || ('g1-' + i)) + '</guid>',
      '    <pubDate>' + esc(e.pubDate || 'Mon, 01 Jan 2024 00:00:00 +0000') + '</pubDate>',
      '    <size>' + esc(e.size != null ? e.size : 0) + '</size>',
      '    <enclosure url="' + esc(magnet) + '" type="application/x-bittorrent" length="' + esc(e.size != null ? e.size : 0) + '"/>',
      '    <category>' + esc(cat) + '</category>',
      attrXml,
      '  </item>',
    ].filter(Boolean).join('\n');
  }).join('\n');

  return '<?xml version="1.0" encoding="utf-8"?>\n'
    + '<rss version="2.0" xmlns:torznab="http://torznab.com/schemas/2015/feed">\n'
    + '<channel>\n'
    + '<title>G1 stub Torznab</title>\n'
    + items + '\n'
    + '</channel>\n'
    + '</rss>\n';
}

/** 样本条目（字段与真桩 spec 条目同形），交由 buildAtomXml 生成 XML。 */
function item(o) {
  return {
    title: o.title,
    magnet: MAG(o.infoHash),
    infoHash: o.infoHash,
    seeders: o.seeders,
    leechers: o.leechers,
    size: o.size,
    category: o.category,
  };
}

function feed(entries) {
  return buildAtomXml(entries);
}

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

const SAMPLE = feed([
  item({
    title: 'Leaves of Grass 2020 1080p WebDL x264 AAC',
    infoHash: H('a'), seeders: 6, leechers: 1, size: 900 * MIB,
  }),
  item({
    title: 'Alice in Wonderland 2160p CAM x264',
    infoHash: H('b'), seeders: 0, leechers: 0, size: 300 * MIB,
  }),
  item({
    title: 'Numbers Collection 1080p mp4',
    infoHash: H('c'), seeders: '', leechers: 2, size: 6 * MIB,
  }),
  item({
    title: 'Folder Archive 1080p BluRay DTS x264',
    infoHash: H('d'), seeders: 12, leechers: 3, size: 2 * GIB,
  }),
  item({
    title: 'Multi Clip 1080p mp4',
    infoHash: H('e'), seeders: 5, leechers: 1, size: 20 * MIB,
  }),
]);

test('G1-torznab：桩形态 XML 被受限解析器完整解析（item/title/link/size/enclosure/attr/category）', () => {
  const parsed = xml.parseFeed(SAMPLE);
  assert.strictEqual(parsed.ok, true);
  assert.strictEqual(parsed.items.length, 5);
  assert.ok(/<rss version="2.0"/.test(SAMPLE), '桩产物根元素应为 RSS 2.0');

  const first = parsed.items[0];
  assert.strictEqual(first.title, 'Leaves of Grass 2020 1080p WebDL x264 AAC');
  assert.strictEqual(first.link, MAG(H('a')));
  assert.strictEqual(first.enclosureUrl, MAG(H('a')));
  assert.strictEqual(first.enclosureType, 'application/x-bittorrent');
  assert.strictEqual(first.size, String(900 * MIB));
  assert.deepStrictEqual(first.categories, ['5000']);
  assert.strictEqual(first.attrs.seeders, '6');
  assert.strictEqual(first.attrs.infohash, H('a'));
});

test('G1-torznab：归一后 magnet/infohash/做种数字段齐备', () => {
  const items = normalize.normalizeEntries(xml.parseFeed(SAMPLE).items);
  assert.strictEqual(items.length, 5);
  for (const it of items) {
    assert.ok(it.infoHash && it.magnet.indexOf(it.infoHash) >= 0, 'magnet 必须含归一 infohash');
    assert.strictEqual(typeof it.sizeBytes, 'number');
  }
  const cam = items.find((x) => x.title.indexOf('Alice') >= 0);
  assert.strictEqual(cam.seeders, 0);
  assert.strictEqual(cam.leechers, 0);
});

test('G1-torznab：C1 分级理由与推荐标记符合预期（CAM/假4K/无做种/做种未知）', () => {
  const agg = rank.aggregate(normalize.normalizeEntries(xml.parseFeed(SAMPLE).items));
  const byTitle = {};
  for (const r of agg.results) byTitle[r.title] = r;

  const leaves = byTitle['Leaves of Grass 2020 1080p WebDL x264 AAC'];
  const alice = byTitle['Alice in Wonderland 2160p CAM x264'];
  const numbers = byTitle['Numbers Collection 1080p mp4'];
  const folder = byTitle['Folder Archive 1080p BluRay DTS x264'];

  assert.ok(leaves.recommended === true, '可做种/非 CAM/可播放应有推荐标记');
  assert.deepStrictEqual(alice.reasonKeys, ['cam', 'no_seeders', 'suspect_size']);
  assert.ok(numbers.reasonKeys.indexOf('seeders_unknown') >= 0, '缺做种数应标 seeders_unknown');
  assert.ok(folder.reasonKeys.indexOf('unplayable') >= 0, 'DTS 音频应标不可播放');
  assert.ok(agg.stats.unique >= 5, '各 infohash 不同则去重后仍应保留');
});

test('G1-torznab：远端标题中的 XML 元字符被转义/解码后仍为纯文本（可安全 textContent）', () => {
  // 生成器负责服务端转义（与真桩 esc 同口径），解析器应原样还原为纯文本。
  const evil = 'A & B <C> "D" \'E\'';
  const text = feed([item({ title: evil, infoHash: H('f'), seeders: 1, size: 10 * MIB })]);
  const parsed = xml.parseFeed(text);
  assert.strictEqual(parsed.ok, true);
  assert.strictEqual(parsed.items[0].title, evil, '实体应被还原为原始纯文本');
});
