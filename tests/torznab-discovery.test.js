'use strict';

/**
 * 六期 B4：Torznab / Jackett 发现层契约测。
 * ----------------------------------------------------------------------------
 * 覆盖（计划 Batch B4 完成标准）：
 *   - 配置存储：预置条目、CRUD、原子写、部分 patch 不清空既有键、迁移/删除不复活；
 *   - XML/JSON 受限解析与归一（含实体解码、torznab attr、base32 info-hash）；
 *   - 去重键（hex/base32 同种）、排序稳定性（rank↓做种↓体积↓标题↑、无 hash 降权）；
 *   - 客户端：超时/HTTP/鉴权/限流/解析固定错误码、重试上限、并发上限、无敏感信息外泄；
 *   - 服务层：短 TTL 缓存、请求限流、无启用索引器、配置变更清缓存；
 *   - IPC 形状与 preload 白名单静态对齐（vm 沙盒）。
 *
 * 运行：node --test tests/torznab-discovery.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const configStore = require('../desktop/torznab/config-store');
const xml = require('../desktop/torznab/xml');
const normalize = require('../desktop/torznab/normalize');
const rank = require('../desktop/torznab/rank');
const client = require('../desktop/torznab/client');
const service = require('../desktop/torznab/service');
const btih = require('../desktop/stream-kernel/btih');
const qualityCore = require('../public/video/quality/quality-core');

const norm = (v) => JSON.parse(JSON.stringify(v));

// 仅测试用：hex → base32（仓库 btih 只提供 base32→hex，这里补一个编码方向构造同种夹具）。
const B32_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';
function hexToBase32(hex) {
  let bits = '';
  for (const ch of String(hex).toLowerCase()) bits += ('0000' + parseInt(ch, 16).toString(2)).slice(-4);
  let out = '';
  for (let i = 0; i < 32; i++) out += B32_ALPHABET[parseInt(bits.slice(i * 5, i * 5 + 5), 2)];
  return out;
}

function tmpDir(tag) { return fs.mkdtempSync(path.join(os.tmpdir(), 'sfv-tz-' + tag + '-')); }

/** 构造一份 Torznab Atom 响应。 */
function atom(items) {
  const body = items.map((it) => {
    const attrs = Object.keys(it.attrs || {}).map((k) =>
      '<torznab:attr name="' + k + '" value="' + String(it.attrs[k]).replace(/&/g, '&amp;') + '"/>').join('');
    return '<item><title>' + it.title + '</title>'
      + '<link>' + (it.link || '') + '</link>'
      + '<guid>' + (it.guid || '') + '</guid>'
      + '<size>' + (it.size === undefined ? '' : it.size) + '</size>'
      + (it.enclosure ? '<enclosure url="' + it.enclosure + '" type="application/x-bittorrent"/>' : '')
      + attrs + '</item>';
  }).join('');
  return '<?xml version="1.0"?><rss version="2.0" xmlns:torznab="http://torznab.com/schemas/2015/feed">'
    + '<channel>' + body + '</channel></rss>';
}

// ===========================================================================
//  一、配置存储
// ===========================================================================

test('B4-config：预置条目字段齐全且默认全部关闭（未启用不外联）', () => {
  assert.ok(configStore.PRESET_INDEXERS.length >= 2);
  for (const p of configStore.PRESET_INDEXERS) {
    for (const k of ['id', 'name', 'url', 'apiKey', 'enabled', 'preset']) {
      assert.ok(Object.prototype.hasOwnProperty.call(p, k), '缺字段 ' + k);
    }
    assert.strictEqual(p.enabled, false, '预置必须默认关闭：' + p.id);
    assert.strictEqual(p.preset, true);
  }
});

test('B4-config：白名单归一——名称必填 / scheme 限定 / 布尔启用 / 未知键丢弃', () => {
  const ok = configStore.normalizeIndexer({ id: 'a', name: 'A', url: 'https://x.test/api', apiKey: 'k', enabled: true, extra: 1 });
  assert.deepStrictEqual(norm(ok), { id: 'a', name: 'A', url: 'https://x.test/api', apiKey: 'k', enabled: true, preset: false });

  assert.strictEqual(configStore.normalizeIndexer({ id: 'b', name: '', url: '' }), null, '名称为空拒绝');
  assert.strictEqual(configStore.normalizeIndexer({ id: 'c', name: 'C', url: 'ftp://x' }), null, '非 http(s) 拒绝');
  assert.strictEqual(configStore.normalizeIndexer({ id: 'd', name: 'D', url: 'javascript:alert(1)' }), null);
  // 字符串 "false" 不得隐式强转成布尔
  const strEnabled = configStore.normalizeIndexer({ id: 'e', name: 'E', enabled: 'false' }, { defaultEnabled: true });
  assert.strictEqual(strEnabled.enabled, true, '非布尔按缺省处理，不隐式强转');
  assert.strictEqual(configStore.normalizeIndexer({ id: 'f', name: 'F' }).enabled, false,
    '未显式启用即为关闭（需用户显式开启）');
  // categories 可选且截断
  const cats = configStore.normalizeIndexer({ id: 'g', name: 'G', categories: ' 2000,5000 ' });
  assert.strictEqual(cats.categories, '2000,5000');
});

test('B4-config：CRUD + 原子写 + 首次种子落盘', () => {
  const dir = tmpDir('crud');
  try {
    const file = configStore.resolveConfigPath(dir);
    const seeded = configStore.ensureSeeded(file);
    assert.strictEqual(seeded.indexers.length, configStore.PRESET_INDEXERS.length);
    assert.ok(fs.existsSync(file), '首次读取应把预置清单落盘');

    const added = configStore.addIndexer(file, { id: 'mine', name: '我的索引器', url: 'https://idx.test/api', apiKey: 'sk', enabled: true });
    assert.strictEqual(added.indexer.id, 'mine');
    assert.strictEqual(added.indexer.preset, false);

    assert.strictEqual(configStore.getIndexer(file, 'mine').name, '我的索引器');
    configStore.setEnabled(file, 'mine', false);
    assert.strictEqual(configStore.getIndexer(file, 'mine').enabled, false);
    assert.strictEqual(configStore.setEnabled(file, 'nope', true), null);

    const removed = configStore.removeIndexer(file, 'mine');
    assert.ok(removed && removed.indexers.findIndex((x) => x.id === 'mine') < 0);
    assert.strictEqual(configStore.removeIndexer(file, 'mine'), null, '重复删除幂等返回 null');

    // 删除预置后重新读取不得复活
    configStore.removeIndexer(file, 'custom-template');
    assert.strictEqual(configStore.getIndexer(file, 'custom-template'), null);
    configStore.ensureSeeded(file);
    assert.strictEqual(configStore.getIndexer(file, 'custom-template'), null, '已删除的预置不得复活');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('B4-config：部分 patch 不清空既有键（读-合并-写）', () => {
  const dir = tmpDir('patch');
  try {
    const file = configStore.resolveConfigPath(dir);
    configStore.ensureSeeded(file);
    configStore.addIndexer(file, {
      id: 'p1', name: '原始名', url: 'https://a.test/api', apiKey: 'key-a', categories: '2000',
    });
    const r = configStore.updateIndexer(file, 'p1', { enabled: true });
    assert.strictEqual(r.indexer.name, '原始名');
    assert.strictEqual(r.indexer.url, 'https://a.test/api');
    assert.strictEqual(r.indexer.apiKey, 'key-a');
    assert.strictEqual(r.indexer.categories, '2000');
    assert.strictEqual(r.indexer.enabled, true);
    // 再改名称，其余仍保留
    const r2 = configStore.updateIndexer(file, 'p1', { name: '新名' });
    assert.strictEqual(r2.indexer.name, '新名');
    assert.strictEqual(r2.indexer.apiKey, 'key-a');
    assert.strictEqual(r2.indexer.enabled, true);
    // 非法 patch 字段被丢弃，不覆盖既有值
    const r3 = configStore.updateIndexer(file, 'p1', { url: 'not-a-url', enabled: 'yes' });
    assert.strictEqual(r3.indexer.url, 'https://a.test/api');
    assert.strictEqual(r3.indexer.enabled, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('B4-config：损坏文件回空清单、裸数组/信封两种形状可读', () => {
  const dir = tmpDir('compat');
  try {
    const file = path.join(dir, configStore.CONFIG_FILE_NAME);
    fs.writeFileSync(file, '{ bad json', 'utf8');
    assert.deepStrictEqual(norm(configStore.readConfig(file)), { version: 1, indexers: [] });
    fs.writeFileSync(file, JSON.stringify({ indexers: [{ id: 'x', name: 'X', url: 'http://x' }] }), 'utf8');
    assert.strictEqual(configStore.readConfig(file).indexers.length, 1);
    fs.writeFileSync(file, JSON.stringify([{ id: 'y', name: 'Y', url: '' }]), 'utf8');
    assert.strictEqual(configStore.readConfig(file).indexers.length, 1);
    // 超上限截断
    const many = [];
    for (let i = 0; i < 100; i++) many.push({ id: 'i' + i, name: 'N' + i });
    const written = configStore.replaceIndexers(file, many);
    assert.strictEqual(written.indexers.length, configStore.MAX_INDEXERS);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ===========================================================================
//  二、XML / JSON 解析与归一
// ===========================================================================

test('B4-xml：Atom 标签提取 + 实体解码 + torznab attr + enclosure', () => {
  const text = atom([{
    title: 'Movie &amp; Show &#39;2160p&#39;',
    link: 'https://idx.test/dl/1',
    guid: 'https://idx.test/t/1',
    size: '1073741824',
    enclosure: 'magnet:?xt=urn:btih:43519D14444904F6015E1A0D92018068FB0A49FA&tr=https%3A%2F%2Fa',
    attrs: { seeders: '12', leechers: '3', infohash: '43519d14444904f6015e1a0d92018068fb0a49fa' },
  }]);
  const parsed = xml.parseTorznabXml(text);
  assert.strictEqual(parsed.ok, true);
  assert.strictEqual(parsed.items.length, 1);
  const raw = parsed.items[0];
  assert.strictEqual(raw.title, "Movie & Show '2160p'");
  assert.strictEqual(raw.attrs.seeders, '12');
  assert.strictEqual(raw.enclosureUrl.indexOf('magnet:?xt=urn:btih:'), 0);

  const item = normalize.normalizeEntry(raw);
  assert.strictEqual(item.title, "Movie & Show '2160p'");
  assert.strictEqual(item.sizeBytes, 1073741824);
  assert.strictEqual(item.seeders, 12);
  assert.strictEqual(item.leechers, 3);
  assert.strictEqual(item.infoHash, '43519d14444904f6015e1a0d92018068fb0a49fa');
  assert.strictEqual(item.magnet.indexOf('magnet:?xt=urn:btih:'), 0);
  assert.strictEqual(item.link, 'https://idx.test/dl/1');
});

test('B4-xml：base32 与 hex 的同一 info-hash 归一为同一去重键', () => {
  const hex = '43519d14444904f6015e1a0d92018068fb0a49fa';
  const b32 = hexToBase32(hex);
  assert.ok(b32 && b32 !== hex, '夹具应为 32 位 base32');
  const a = normalize.normalizeEntry({ title: 'A', attrs: { infohash: hex } });
  const b = normalize.normalizeEntry({ title: 'B', attrs: { infohash: b32 } });
  assert.strictEqual(a.infoHash, hex);
  assert.strictEqual(b.infoHash, hex);
  assert.strictEqual(normalize.dedupeKey(a), normalize.dedupeKey(b));
});

test('B4-xml：无 info-hash 的条目保留但键为 null', () => {
  const item = normalize.normalizeEntry({ title: 'NoHash', size: '10' });
  assert.ok(item);
  assert.strictEqual(item.infoHash, '');
  assert.strictEqual(normalize.dedupeKey(item), null);
  assert.strictEqual(normalize.normalizeEntry({ title: '   ' }), null, '空标题丢弃');
  assert.deepStrictEqual(norm(normalize.normalizeEntries([null, {}, { title: 'X' }])), [
    { title: 'X', sizeBytes: 0, seeders: null, leechers: null, infoHash: '', magnet: '', link: '', categories: [] },
  ]);
});

test('B4-xml：超大响应判失败、超过条目上限截断并标注', () => {
  assert.deepStrictEqual(norm(xml.parseTorznabXml('')), { ok: false, reason: 'EMPTY' });
  const huge = '<rss>' + ('x'.repeat(xml.MAX_FEED_BYTES)) + '</rss>';
  assert.deepStrictEqual(norm(xml.parseTorznabXml(huge)), { ok: false, reason: 'TOO_LARGE' });
  const items = [];
  for (let i = 0; i < xml.MAX_ITEMS + 5; i++) items.push({ title: 'T' + i });
  const parsed = xml.parseTorznabXml(atom(items));
  assert.strictEqual(parsed.items.length, xml.MAX_ITEMS);
  assert.strictEqual(parsed.truncated, true);
});

test('B4-json：结果数组/results 信封/字段别名归一', () => {
  const data = {
    results: [
      { title: 'J1', size: '2048', seeders: 5, leechers: 1, infoHash: 'ABCDEF0123456789ABCDEF0123456789ABCDEF01', magnetUri: 'magnet:?xt=urn:btih:ABCDEF0123456789ABCDEF0123456789ABCDEF01' },
      { name: 'J2', length: 100, seeders: 0, url: 'https://idx.test/j2' },
    ],
  };
  const parsed = xml.parseTorznabJson(JSON.stringify(data));
  assert.strictEqual(parsed.ok, true);
  assert.strictEqual(parsed.items.length, 2);
  const a = normalize.normalizeEntry(parsed.items[0]);
  assert.strictEqual(a.infoHash, 'abcdef0123456789abcdef0123456789abcdef01');
  assert.strictEqual(a.seeders, 5);
  const b = normalize.normalizeEntry(parsed.items[1]);
  assert.strictEqual(b.sizeBytes, 100);
  assert.strictEqual(b.link, 'https://idx.test/j2');
  assert.deepStrictEqual(norm(xml.parseTorznabJson('{ nope')), { ok: false, reason: 'BAD_JSON' });
});

// ===========================================================================
//  三、聚合去重与排序
// ===========================================================================

test('B4-rank：按 info-hash 去重（base32/hex 同种），做种数取最大值', () => {
  const hex = '43519d14444904f6015e1a0d92018068fb0a49fa';
  const b32 = hexToBase32(hex);
  const items = [
    normalize.normalizeEntry({ title: 'Movie 1080p', size: '100', attrs: { infohash: hex, seeders: '5' } }),
    normalize.normalizeEntry({ title: 'Movie 1080p', size: '200', attrs: { infohash: b32, seeders: '9' } }),
  ];
  const agg = rank.aggregate(items);
  assert.strictEqual(agg.results.length, 1, '同 hash 去重');
  assert.strictEqual(agg.results[0].seeders, 9, '做种数取最大');
  assert.strictEqual(agg.stats.unique, 1);
  assert.strictEqual(agg.stats.truncatedByDedupe, 1);
});

test('B4-rank：无 hash 结果保留但降权（同档排在有种之后）', () => {
  const items = [
    normalize.normalizeEntry({ title: 'Same 1080p', size: '100', seeders: 1 }),
    normalize.normalizeEntry({ title: 'Same 1080p', size: '100', attrs: { infohash: 'a'.repeat(40), seeders: 1 } }),
  ];
  const agg = rank.aggregate(items);
  assert.strictEqual(agg.results.length, 2, '无 hash 不丢弃');
  assert.strictEqual(agg.results[0].infoHash !== '', true, '有种结果优先');
  assert.strictEqual(agg.results[1].infoHash, '');
});

test('B4-rank：稳定排序口径 rank↓做种↓体积↓标题↑（复用质量词表）', () => {
  assert.strictEqual(qualityCore.resolutionClassFromText('Movie 4K'), '4K');
  const items = [
    normalize.normalizeEntry({ title: 'B 1080p', size: '900', attrs: { seeders: '5' } }),
    normalize.normalizeEntry({ title: 'A 1080p', size: '900', attrs: { seeders: '5' } }),
    normalize.normalizeEntry({ title: 'C 4K', size: '100', attrs: { seeders: '0' } }),
    normalize.normalizeEntry({ title: 'D 1080p', size: '900', attrs: { seeders: '9' } }),
    normalize.normalizeEntry({ title: 'E 1080p', size: '100', attrs: { seeders: '9' } }),
    normalize.normalizeEntry({ title: 'F 2160p', size: '10', attrs: { seeders: '1' } }),
  ];
  const titles = rank.aggregate(items).results.map((x) => x.title);
  // F/C 同为 4K（rank 5），做种多者 F 在前；然后 1080p 按做种 9>5、体积大者先、标题字典序
  assert.deepStrictEqual(titles, ['F 2160p', 'C 4K', 'D 1080p', 'E 1080p', 'A 1080p', 'B 1080p']);
  // 两次聚合结果一致（稳定性）
  assert.deepStrictEqual(rank.aggregate(items).results.map((x) => x.title), titles);
});

// ===========================================================================
//  四、客户端
// ===========================================================================

test('B4-client：buildSearchUrl 叠加 Torznab 参数并保留既有 query', () => {
  const u = client.buildSearchUrl(
    { url: 'https://idx.test/api?apikey=old', apiKey: 'new', categories: '2000,5000' }, 'hello world');
  const parsed = new URL(u);
  assert.strictEqual(parsed.searchParams.get('t'), 'search');
  assert.strictEqual(parsed.searchParams.get('q'), 'hello world');
  assert.strictEqual(parsed.searchParams.get('apikey'), 'new');
  assert.strictEqual(parsed.searchParams.get('cat'), '2000,5000');
  assert.throws(() => client.buildSearchUrl({ url: 'ftp://x' }, 'q'));
  assert.throws(() => client.buildSearchUrl({ url: '' }, 'q'));
});

test('B4-client：成功解析 + 固定错误码 + 无敏感信息外泄', async () => {
  const indexer = { id: 'i1', name: 'I1', url: 'https://idx.test/api', apiKey: 'SECRET-KEY' };
  const xmlBody = atom([{ title: 'T 1080p', size: '10', attrs: { seeders: '2', infohash: '43519d14444904f6015e1a0d92018068fb0a49fa' } }]);
  let seenHref = '';
  const okTransport = async (o) => { seenHref = o.href; return { status: 200, headers: {}, body: xmlBody }; };
  const okRes = await client.createTorznabClient({ indexer, transport: okTransport }).search('movie');
  assert.strictEqual(okRes.ok, true);
  assert.strictEqual(okRes.data.items.length, 1);
  assert.strictEqual(okRes.data.items[0].title, 'T 1080p');
  assert.strictEqual(seenHref.indexOf('SECRET-KEY') >= 0, true, '请求应携带 apikey');

  const cases = [
    [{ status: 401, headers: {}, body: '' }, client.ERR.FORBIDDEN],
    [{ status: 403, headers: {}, body: '' }, client.ERR.FORBIDDEN],
    [{ status: 429, headers: {}, body: '' }, client.ERR.RATE_LIMITED],
    [{ status: 404, headers: {}, body: '' }, client.ERR.HTTP],
    [{ status: 200, headers: {}, body: '<rss>' + ('x'.repeat(xml.MAX_FEED_BYTES)) + '</rss>' }, client.ERR.PARSE],
  ];
  for (const [res, code] of cases) {
    const r = await client.createTorznabClient({ indexer, transport: async () => res, maxAttempts: 1 }).search('q');
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.error, code);
    const blob = JSON.stringify(r);
    assert.strictEqual(blob.indexOf('idx.test') < 0, true, '错误不得含 URL');
    assert.strictEqual(blob.indexOf('SECRET-KEY') < 0, true, '错误不得含密钥');
  }
});

test('B4-client：超时归一 + 重试上限（仅瞬时错误重试）', async () => {
  const indexer = { id: 'i2', name: 'I2', url: 'https://idx.test/api' };
  let calls = 0;
  const timeoutTransport = async () => { calls++; throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }); };
  const t0 = Date.now();
  const r = await client.createTorznabClient({
    indexer, transport: timeoutTransport, maxAttempts: 3, sleep: () => Promise.resolve(),
  }).search('q');
  assert.strictEqual(r.error, client.ERR.TIMEOUT);
  assert.strictEqual(calls, 3, '重试次数受上限约束');
  assert.ok(Date.now() - t0 < 500, '测试注入的退避应为零延迟');

  let calls500 = 0;
  const r500 = await client.createTorznabClient({
    indexer, transport: async () => { calls500++; return { status: 503, headers: {}, body: '' }; },
    maxAttempts: 2, sleep: () => Promise.resolve(),
  }).search('q');
  assert.strictEqual(r500.error, client.ERR.HTTP);
  assert.strictEqual(calls500, 2);

  let calls404 = 0;
  const r404 = await client.createTorznabClient({
    indexer, transport: async () => { calls404++; return { status: 404, headers: {}, body: '' }; },
    maxAttempts: 3, sleep: () => Promise.resolve(),
  }).search('q');
  assert.strictEqual(r404.error, client.ERR.HTTP);
  assert.strictEqual(calls404, 1, '非瞬时错误不得重试');
});

test('B4-client：多索引器并发上限 3，单源失败不影响整体并聚合', async () => {
  const mk = (id, title, seeders) => ({
    id, name: id, url: 'https://' + id + '.test/api', enabled: true,
    _title: title, _seeders: seeders,
  });
  const indexers = [mk('a', 'Movie 4K', '1'), mk('b', 'Movie 1080p', '9'), mk('c', 'Bad', '0'), mk('d', 'Movie 1080p', '9'), mk('e', 'Other 720p', '2')];
  let active = 0;
  let maxActive = 0;
  const transport = async (o) => {
    active++; maxActive = Math.max(maxActive, active);
    await new Promise((r) => setTimeout(r, 5));
    active--;
    const host = new URL(o.href).host;
    if (host.startsWith('c.')) return { status: 500, headers: {}, body: '' };
    const t = host.startsWith('a.') ? 'Movie 4K' : (host.startsWith('e.') ? 'Other 720p' : 'Movie 1080p');
    const s = host.startsWith('b.') ? '9' : '2';
    // b/d 故意同 hash，验证跨索引器去重；a/e 各自独立
    const role = host.charAt(0);
    const hash = (role === 'a' ? 'a' : role === 'e' ? 'e' : 'b') + '0'.repeat(39);
    return { status: 200, headers: {}, body: atom([{ title: t, size: '100', attrs: { seeders: s, infohash: hash } }]) };
  };
  const r = await client.searchAll(indexers, 'movie', { transport, concurrency: 3, maxAttempts: 1, sleep: () => Promise.resolve() });
  assert.strictEqual(maxActive <= 3, true, '并发不得超过上限，实得 ' + maxActive);
  assert.strictEqual(r.errors.length, 1);
  assert.strictEqual(r.errors[0].id, 'c');
  assert.strictEqual(r.stats.succeeded, 4);
  assert.strictEqual(r.results.length, 3, '成功源去重后（4K / 1080p / 720p）');
  assert.strictEqual(r.results[0].title, 'Movie 4K', '最高档位在前');
});

// ===========================================================================
//  五、服务层（限流 / 缓存 / 配置）
// ===========================================================================

test('B4-service：短 TTL 缓存命中、限流、无启用索引器、非法查询', async () => {
  const dir = tmpDir('svc');
  try {
    const file = configStore.resolveConfigPath(dir);
    configStore.replaceIndexers(file, [{ id: 's1', name: 'S1', url: 'https://s1.test/api', enabled: true }]);
    let now = 1000000;
    const svc = service.createTorznabService({
      configPath: file, now: () => now, minIntervalMs: 1000, cacheTtlMs: 20000,
      clientOpts: {
        transport: async () => ({ status: 200, headers: {}, body: atom([{ title: 'S 1080p', size: '1' }]) }),
      },
    });
    const empty = await svc.search({ query: '   ' });
    assert.deepStrictEqual(norm(empty), { ok: false, error: 'TORZNAB_INVALID_QUERY' });

    const first = await svc.search({ query: 'abc' });
    assert.strictEqual(first.ok, true);
    assert.strictEqual(first.data.cached, false);
    const hit = await svc.search({ query: 'ABC' });
    assert.strictEqual(hit.data.cached, true, '大小写归一的 query 命中缓存');

    const limited = await svc.search({ query: 'def' });
    assert.deepStrictEqual(norm(limited), { ok: false, error: 'TORZNAB_RATE_LIMITED' });

    now += 20001; // 越过 TTL
    const fresh = await svc.search({ query: 'abc' });
    assert.strictEqual(fresh.data.cached, false);

    // 禁用全部索引器 → NO_INDEXERS（不发起请求）
    configStore.replaceIndexers(file, [{ id: 's1', name: 'S1', url: 'https://s1.test/api', enabled: false }]);
    svc.clearCache();
    now += 100000;
    const none = await svc.search({ query: 'xyz' });
    assert.deepStrictEqual(norm(none), { ok: false, error: 'TORZNAB_NO_INDEXERS' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('B4-service：setConfig 整份归一保存并清缓存；updateIndexer 局部合并', () => {
  const dir = tmpDir('svcset');
  try {
    const file = configStore.resolveConfigPath(dir);
    const svc = service.createTorznabService({ configPath: file });
    const cfg = svc.setConfig({ indexers: [
      { id: 'a', name: 'A', url: 'https://a.test/api', apiKey: 'ka', enabled: true },
      { id: 'bad', name: '', url: 'ftp://x' },
    ] });
    assert.strictEqual(cfg.indexers.length, 1, '非法条目被归一丢弃');
    assert.strictEqual(cfg.indexers[0].id, 'a');
    assert.deepStrictEqual(svc.getConfig(), cfg);

    const upd = svc.updateIndexer('a', { enabled: false });
    assert.strictEqual(upd.enabled, false);
    assert.strictEqual(upd.apiKey, 'ka', '局部更新不清空既有键');
    assert.throws(() => svc.updateIndexer('missing', { enabled: true }), /TORZNAB_NOT_FOUND/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ===========================================================================
//  六、IPC 形状与 preload 白名单（vm 沙盒）
// ===========================================================================

const IPC_SRC = fs.readFileSync(path.join(ROOT, 'desktop', 'ipc-video.js'), 'utf8');
const PRELOAD_SRC = fs.readFileSync(path.join(ROOT, 'desktop', 'preload-video.js'), 'utf8');

function loadIpc() {
  const winContents = { isDestroyed: () => false, getURL: () => 'file:///app/index.html' };
  const mainWindow = { isDestroyed: () => false, webContents: winContents };
  const checker = (event) => {
    try {
      if (!event || !event.sender || event.sender !== mainWindow.webContents) return false;
      if (event.senderFrame && event.senderFrame.parent) return false;
      const url = (event.senderFrame && event.senderFrame.url) || event.sender.getURL();
      return url === 'file:///app/index.html';
    } catch (_) { return false; }
  };
  const handlers = {};
  const mpvStub = {
    setConfig: () => {}, setEventBroadcast: () => {},
    createPlayer: () => Promise.resolve({}), destroyPlayer: () => Promise.resolve(true),
    command: () => Promise.resolve({}), getProperty: () => Promise.resolve(0),
    setProperty: () => Promise.resolve({}), seek: () => Promise.resolve({}),
    stopAndClean: () => Promise.resolve({}), resolveMpvAssets: () => ({}), listPlayers: () => [],
    createOverlay: () => Promise.resolve({ ok: true, data: {} }),
    destroyOverlay: () => Promise.resolve(true), setOverlayRect: () => true,
  };
  const dlStub = {
    setConfig: () => {}, start: () => Promise.resolve(), addTorrent: () => Promise.resolve({}),
    listTorrents: () => Promise.resolve([]), getTorrentFiles: () => Promise.resolve([]),
    deleteTorrent: () => Promise.resolve(true), getProgress: () => Promise.resolve({}),
  };
  const stubs = {
    electron: { ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } } },
    './mpv-controller': mpvStub,
    './download-manager': dlStub,
    './ffprobe': { setConfig: () => {}, probe: () => Promise.resolve({}) },
    './video-config': { get: () => ({}) },
    './protocol-adapters': { emby: {}, alist: {}, aliyun: {}, webdav: {} },
    './stream-kernel/btih': btih,
    './stream-kernel/route': require('../desktop/stream-kernel/route'),
  };
  const sandbox = {
    require: (id) => (Object.prototype.hasOwnProperty.call(stubs, id) ? stubs[id] : {}),
    console, module: { exports: {} }, __dirname: path.join(ROOT, 'desktop'),
    setTimeout, clearTimeout, setImmediate,
    Date, Map, Set, Number, String, Boolean, Array, Object, JSON, Promise, Error, RegExp, Math,
  };
  vm.createContext(sandbox);
  vm.runInContext(IPC_SRC, sandbox, { filename: 'ipc-video.js' });
  sandbox.module.exports.initIpc({ isTrustedSender: checker });
  return {
    mod: sandbox.module.exports,
    handlers,
    trusted: () => ({ sender: winContents, senderFrame: { url: 'file:///app/index.html' } }),
    forged: () => ({ sender: winContents, senderFrame: { url: 'https://evil.example/' } }),
  };
}

test('B4-ipc：三个通道已注册且全部走发送方校验', async () => {
  const env = loadIpc();
  const chs = ['stellaflix-video:torznab-config-get', 'stellaflix-video:torznab-config-set', 'stellaflix-video:torznab-search'];
  for (const ch of chs) {
    assert.strictEqual(typeof env.handlers[ch], 'function', '缺少通道 ' + ch);
    const r = await env.handlers[ch](env.forged(), {});
    assert.deepStrictEqual(norm(r), { ok: false, error: 'UNTRUSTED_SENDER' });
  }
});

test('B4-ipc：config-get/config-set/search 形状与错误归一', async () => {
  const env = loadIpc();
  let searchCalls = 0;
  env.mod._setTorznabServiceForTest({
    getConfig: () => ({ version: 1, indexers: [{ id: 'a', name: 'A', url: '', apiKey: '', enabled: false, preset: true }] }),
    setConfig: (p) => ({ version: 1, indexers: p.indexers }),
    search: async ({ query }) => { searchCalls++; return query === 'ok' ? { ok: true, data: { query, results: [], errors: [], stats: {} } } : { ok: false, error: 'TORZNAB_NO_INDEXERS' }; },
  });
  const get = await env.handlers['stellaflix-video:torznab-config-get'](env.trusted());
  assert.strictEqual(get.ok, true);
  assert.strictEqual(get.data.indexers[0].id, 'a');

  const badSet = await env.handlers['stellaflix-video:torznab-config-set'](env.trusted(), { nope: 1 });
  assert.deepStrictEqual(norm(badSet), { ok: false, error: 'TORZNAB_INVALID_CONFIG' });
  const set = await env.handlers['stellaflix-video:torznab-config-set'](env.trusted(), { indexers: [{ id: 'z', name: 'Z' }] });
  assert.strictEqual(set.ok, true);
  assert.strictEqual(set.data.indexers[0].id, 'z');

  const okSearch = await env.handlers['stellaflix-video:torznab-search'](env.trusted(), { query: 'ok' });
  assert.strictEqual(okSearch.ok, true);
  assert.strictEqual(okSearch.data.query, 'ok');
  const noSearch = await env.handlers['stellaflix-video:torznab-search'](env.trusted(), { query: 'no' });
  assert.deepStrictEqual(norm(noSearch), { ok: false, error: 'TORZNAB_NO_INDEXERS' });
  assert.strictEqual(searchCalls, 2);
  const badType = await env.handlers['stellaflix-video:torznab-search'](env.trusted(), { query: 12 });
  assert.deepStrictEqual(norm(badType), { ok: false, error: 'TORZNAB_SEARCH_FAILED' });

  // 服务抛错 → 固定码，message 不外泄
  env.mod._setTorznabServiceForTest({
    getConfig: () => ({ version: 1, indexers: [] }),
    setConfig: () => { const e = new Error('https://secret.test/sk'); e.code = 'TORZNAB_CONFIG_IO'; throw e; },
    search: async () => ({ ok: true, data: {} }),
  });
  const ioErr = await env.handlers['stellaflix-video:torznab-config-set'](env.trusted(), { indexers: [] });
  assert.deepStrictEqual(norm(ioErr), { ok: false, error: 'TORZNAB_CONFIG_IO' });
  assert.strictEqual(JSON.stringify(ioErr).indexOf('secret.test') < 0, true);
  assert.strictEqual(env.mod.normalizeTorznabError(new Error('C:\\path\\boom')), 'TORZNAB_INTERNAL');
});

test('B4-preload：白名单暴露 torznab.getConfig/setConfig/search 与三通道', () => {
  for (const ch of ['stellaflix-video:torznab-config-get', 'stellaflix-video:torznab-config-set', 'stellaflix-video:torznab-search']) {
    assert.ok(PRELOAD_SRC.indexOf("'" + ch + "'") >= 0, 'preload 缺少通道 ' + ch);
  }
  assert.ok(/torznab\s*=\s*\{[\s\S]*?getConfig/.test(PRELOAD_SRC), 'preload 应暴露 torznab.getConfig');
  assert.ok(/torznab\s*=\s*\{[\s\S]*?setConfig/.test(PRELOAD_SRC));
  assert.ok(/torznab\s*=\s*\{[\s\S]*?search/.test(PRELOAD_SRC));
  assert.ok(/contextBridge\.exposeInMainWorld\('stellaflixVideo',\s*\{[\s\S]*?\btorznab\b/.test(PRELOAD_SRC),
    'contextBridge 应导出 torznab 命名空间');
});

// ===========================================================================
//  六点五、B4 评审返修：响应体上限 / XML 形态覆盖 / 缓存淘汰
// ===========================================================================

test('B4-fix：传输层响应体超上限立即断连并归一固定码（无未捕获异常）', async () => {
  const http = require('node:http');
  const server = http.createServer((req, res) => {
    req.on('error', () => {});
    res.on('error', () => {});
    res.writeHead(200, { 'content-type': 'text/plain' });
    // 直接回超过默认上限的响应体，客户端应在累积超限时 destroy。
    res.end('x'.repeat(client.DEFAULT_MAX_RESPONSE_BYTES + 4096));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    const indexer = { id: 'big', name: 'Big', url: 'http://127.0.0.1:' + port + '/api', apiKey: 'SK' };
    const r = await client.createTorznabClient({ indexer, maxAttempts: 1, timeoutMs: 5000 }).search('q');
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.error, client.ERR.RESPONSE_TOO_LARGE);
    const blob = JSON.stringify(r);
    assert.strictEqual(blob.indexOf('127.0.0.1') < 0, true, '错误不得含 URL');
    assert.strictEqual(blob.indexOf('SK') < 0, true, '错误不得含密钥');
  } finally {
    if (server.closeAllConnections) server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('B4-fix：解析入口先判大小（parseFeed 对 XML/JSON 一致生效）', () => {
  const big = 'x'.repeat(xml.MAX_FEED_BYTES);
  assert.deepStrictEqual(norm(xml.parseFeed('{' + '"pad":"' + big + '"}')), { ok: false, reason: 'TOO_LARGE' });
  assert.deepStrictEqual(norm(xml.parseFeed('<rss>' + big + '</rss>')), { ok: false, reason: 'TOO_LARGE' });
  assert.deepStrictEqual(norm(xml.parseTorznabJson('[' + '"pad":"' + big + '"]')), { ok: false, reason: 'TOO_LARGE' });
  assert.strictEqual(xml.MAX_FEED_BYTES, 2 * 1024 * 1024, '上限口径对齐 protocol-adapters 默认 2 MiB');
});

test('B4-fix：自闭合 link / newznab:attr / magneturl、downloadurl 回退', () => {
  const hex = '43519d14444904f6015e1a0d92018068fb0a49fa';
  const magnet = 'magnet:?xt=urn:btih:' + hex + '&tr=https%3A%2F%2Fa';
  const wrap = (items) => '<?xml version="1.0"?><rss version="2.0" xmlns:newznab="http://newznab.com/schemas"><channel>' + items + '</channel></rss>';

  // 形态 1：自闭合 <link href="magnet:…"/>
  let parsed = xml.parseTorznabXml(wrap(
    '<item><title>SelfLink 1080p</title><link href="' + magnet + '"/><size>5</size></item>'));
  assert.strictEqual(parsed.ok, true);
  assert.strictEqual(parsed.items[0].link, magnet, '自闭合 link 的 href 应被提取');
  let item = normalize.normalizeEntry(parsed.items[0]);
  assert.strictEqual(item.infoHash, hex);
  assert.strictEqual(item.magnet, magnet);

  // 形态 2：仅 <newznab:attr name="magneturl">（无 link/enclosure/infohash）
  parsed = xml.parseTorznabXml(wrap(
    '<item><title>AttrMag 1080p</title>'
    + '<newznab:attr name="magneturl" value="' + magnet + '"/>'
    + '<newznab:attr name="seeders" value="7"/></item>'));
  assert.strictEqual(parsed.items[0].attrs.magneturl, magnet, 'newznab:attr 前缀应被识别');
  item = normalize.normalizeEntry(parsed.items[0]);
  assert.strictEqual(item.infoHash, hex);
  assert.strictEqual(item.magnet, magnet);
  assert.strictEqual(item.seeders, 7);

  // 形态 3：downloadurl 回退
  parsed = xml.parseTorznabXml(wrap(
    '<item><title>DlUrl 1080p</title>'
    + '<torznab:attr name="downloadurl" value="' + magnet + '"/></item>'));
  item = normalize.normalizeEntry(parsed.items[0]);
  assert.strictEqual(item.infoHash, hex);
  assert.strictEqual(item.magnet, magnet);

  // readAttr 精确匹配：filename 不得被误当作 name
  parsed = xml.parseTorznabXml(wrap(
    '<item><title>Exact 1080p</title>'
    + '<torznab:attr filename="must-not-match" name="magneturl" value="' + magnet + '"/></item>'));
  assert.strictEqual(parsed.items[0].attrs.magneturl, magnet, 'name 应精确命中，不被 filename 干扰');
  assert.strictEqual(parsed.items[0].attrs['must-not-match'], undefined,
    '旧实现会把 filename 的值误当 name，修复后不应存在该键');
});

test('B4-fix：服务缓存条目数有上限（超出淘汰最旧）', async () => {
  const dir = tmpDir('svccache');
  try {
    const file = configStore.resolveConfigPath(dir);
    configStore.replaceIndexers(file, [{ id: 'c1', name: 'C1', url: 'https://c1.test/api', enabled: true }]);
    let now = 1000000;
    const svc = service.createTorznabService({
      configPath: file, now: () => now, minIntervalMs: 0, cacheTtlMs: 100000,
      clientOpts: {
        transport: async () => ({ status: 200, headers: {}, body: atom([{ title: 'S 1080p', size: '1' }]) }),
      },
    });
    for (let i = 0; i < service.MAX_CACHE_ENTRIES + 5; i++) {
      now += 10;
      const r = await svc.search({ query: 'q' + i });
      assert.strictEqual(r.ok, true);
    }
    assert.ok(svc._cacheSize() <= service.MAX_CACHE_ENTRIES,
      '缓存应受上限约束，实得 ' + svc._cacheSize());
    assert.strictEqual(service.MAX_CACHE_ENTRIES, 32);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('B4-fix：service/client 固定码纳入 TORZNAB_KNOWN 白名单', () => {
  const env = loadIpc();
  for (const code of [
    'TORZNAB_INVALID_QUERY', 'TORZNAB_NO_INDEXERS', 'TORZNAB_RATE_LIMITED', 'TORZNAB_RESPONSE_TOO_LARGE',
  ]) {
    const e = new Error('x');
    e.code = code;
    assert.strictEqual(env.mod.normalizeTorznabError(e), code, '白名单应放行 ' + code);
  }
  const unknown = new Error('x');
  unknown.code = 'TORZNAB_WHATEVER';
  assert.strictEqual(env.mod.normalizeTorznabError(unknown), 'TORZNAB_INTERNAL');
});

// ===========================================================================
//  七、设置面板「种子索引器」区（渲染层展示与保存）
// ===========================================================================

const { loadPage, fire } = require('./helpers/huilian-harness');
const SETTINGS_SRC = fs.readFileSync(path.join(ROOT, 'public', 'video', 'stream-kernel-settings.js'), 'utf8');
const flush = () => new Promise((r) => setImmediate(r));

function tzUiSetup() {
  const calls = { getConfig: 0, setConfig: [] };
  const loaded = loadPage({
    bridge: {
      download: { list: () => Promise.resolve({ ok: true, data: [] }), files: () => Promise.resolve({ ok: true, data: [] }) },
      player: {
        createOverlay: () => Promise.resolve({ ok: true, data: {} }),
        destroyOverlay: () => Promise.resolve({ ok: true, data: true }),
      },
    },
  });
  const mem = new Map();
  loaded.sandbox.localStorage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k),
  };
  // 页面挂载会装真实定时器，这里改成登记式假定时器，避免测试进程被句柄挂住不退
  const timers = [];
  loaded.sandbox.setInterval = (fn, d) => { timers.push({ fn, delay: d, id: timers.length + 1 }); return timers.length; };
  loaded.sandbox.clearInterval = () => {};
  loaded.bridge.stream = {
    getConfig: () => Promise.resolve({
      ok: true,
      data: {
        mode: 'on', defaultKernel: 'torrserver', dataDir: 'D:/x', maxCacheBytes: 10737418240,
        port: 0, cacheSizeBytes: 64 * 1024 * 1024, disableUpload: true, listenIp: '127.0.0.1',
      },
    }),
    setConfig: (p) => Promise.resolve({ ok: true, data: { overrides: p, mode: 'on' } }),
    status: () => Promise.resolve({ ok: true, data: {} }),
  };
  loaded.bridge.torznab = {
    getConfig: () => {
      calls.getConfig++;
      return Promise.resolve({
        ok: true,
        data: {
          version: 1,
          indexers: [
            { id: 'p1', name: '预置A', url: 'http://127.0.0.1:9117/torznab/all', apiKey: '', enabled: false, preset: true },
            { id: 'u1', name: '我的B', url: 'https://b.test/api', apiKey: 'sk', enabled: true, categories: '2000' },
          ],
        },
      });
    },
    setConfig: (list) => { calls.setConfig.push(list); return Promise.resolve({ ok: true, data: { version: 1, indexers: list } }); },
    search: () => Promise.resolve({ ok: true, data: { query: '', results: [], errors: [], stats: {} } }),
  };
  vm.runInContext(SETTINGS_SRC, loaded.sandbox, { filename: 'stream-kernel-settings.js' });
  loaded.page.mount(loaded.host);
  return Object.assign(loaded, { calls, mem });
}

test('B4-ui：索引器列表渲染 + 启用开关/编辑/删除走整份保存', async () => {
  const t = tzUiSetup();
  fire(t.doc.querySelector('#huilian-stream-settings'), 'click');
  await flush();
  await flush();
  const modal = t.doc.getElementById('sfv-stream-settings-modal');
  assert.ok(modal, '设置弹窗应挂载');
  const rows = modal.querySelectorAll('.sfv-torznab-row');
  assert.strictEqual(rows.length, 2, '应渲染两条索引器');
  assert.ok(callsText(modal).indexOf('合规提示') >= 0, '应有合规提示');
  assert.strictEqual(t.calls.getConfig >= 1, true);

  // 启用预置 A → 整份提交，enabled=true（真实浏览器里事件冒泡到列表容器，测试用显式 target 模拟）
  const listEl = modal.querySelector('[data-role="torznab-list"]');
  const toggle = listEl.querySelector('[data-role="torznab-toggle"][data-id="p1"]');
  assert.ok(toggle, '应有启用开关');
  toggle.checked = true;
  fire(listEl, 'change', { target: toggle });
  await flush(); await flush();
  assert.strictEqual(t.calls.setConfig.length, 1);
  const saved = t.calls.setConfig[0];
  assert.strictEqual(saved.find((x) => x.id === 'p1').enabled, true);
  assert.strictEqual(saved.find((x) => x.id === 'u1').apiKey, 'sk', '既有密钥不被清空');

  // 删除 u1 → 整份提交后不含 u1
  const del = listEl.querySelector('[data-role="torznab-del"][data-id="u1"]');
  assert.ok(del, '应有删除按钮');
  fire(listEl, 'click', { target: del });
  await flush(); await flush();
  assert.strictEqual(t.calls.setConfig.length, 2);
  assert.strictEqual(t.calls.setConfig[1].findIndex((x) => x.id === 'u1') < 0, true);
});

test('B4-ui：新增索引器保存整份清单；空名称/非法地址被拦截', async () => {
  const t = tzUiSetup();
  fire(t.doc.querySelector('#huilian-stream-settings'), 'click');
  await flush(); await flush();
  const modal = t.doc.getElementById('sfv-stream-settings-modal');
  fire(modal.querySelector('[data-role="torznab-add"]'), 'click');
  await flush();
  const form = modal.querySelector('[data-role="torznab-form"]');
  assert.notStrictEqual(form.style.display, 'none', '点击新增应展开表单');

  const name = modal.querySelector('[data-role="torznab-name"]');
  const url = modal.querySelector('[data-role="torznab-url"]');
  name.value = '新源';
  url.value = 'ftp://bad';
  fire(modal.querySelector('[data-role="torznab-save"]'), 'click');
  await flush(); await flush();
  assert.strictEqual(t.calls.setConfig.length, 0, '非法地址不得保存');
  assert.ok(modal.querySelector('[data-role="torznab-error"]').textContent.indexOf('http') >= 0, '应给出错误提示');

  url.value = 'https://new.test/api';
  fire(modal.querySelector('[data-role="torznab-save"]'), 'click');
  await flush(); await flush();
  assert.strictEqual(t.calls.setConfig.length, 1);
  const list = t.calls.setConfig[0];
  assert.strictEqual(list.length, 3, '新增后共三条');
  assert.strictEqual(list[2].name, '新源');
  assert.strictEqual(list[2].preset, false);
});

function callsText(root) {
  return root.querySelectorAll('.sfv-tmdb-settings-note').map((n) => n.textContent).join('\n');
}
