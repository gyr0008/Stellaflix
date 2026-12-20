'use strict';

/**
 * Stellaflare 影视态 — Torznab 响应受限解析 (torznab/xml.js)
 * ----------------------------------------------------------------------------
 * 六期 Batch B4（发现层）新增。
 *
 * 为什么不用现成 XML 解析库：仓库运行时依赖里没有 XML 解析器（仅 devDep jsdom，
 * 属构建/测试期工具，不引为运行时依赖）。Torznab（Newznab Atom）响应结构固定且
 * 简单，因此这里做**受限的标签提取**：只认 <item>/<title>/<link>/<guid>/<size>/
 * <enclosure>/<attr> 这几个标签，不构造通用 DOM、不支持任意 XML 特性。
 *
 * 安全边界（重要）：
 *   - 输入必须是字符串；超过 MAX_FEED_BYTES 直接判解析失败（防超大响应打爆内存）；
 *     上限与 `desktop/protocol-adapters.js` 的 `network.maxResponseBytes` 默认口径一致（2 MiB），
 *     `client.js` 传输层用同一数值做断连护栏；
 *   - 最多取 MAX_ITEMS 条（超出截断，超量在 stats 里如实标注 truncated）；
 *   - 只提取元数据字段；不执行/不加载响应里的任何 URL（URL 由后续客户端按需使用）；
 *   - 实体只做有限解码（&amp; &lt; &gt; &quot; &apos; 与十进制/十六进制数字实体），
 *     不递归展开自定义实体（不存在的 DTD/外部实体一律忽略）；
 *   - 命名空间前缀放宽到 `(?:torznab|newznab):`；`<link>`/`<enclosure>` 同时支持成对标签与
 *     自闭合 `href`/`url` 提取（实测部分索引器只给自闭合 link）。
 *
 * 依赖：零依赖（纯字符串处理），可被 node:test + vm 沙盒直接加载。
 */

// 响应体上限：对齐 desktop/protocol-adapters.js DEFAULT_MAX_RESPONSE_BYTES（2 MiB）。
const MAX_FEED_BYTES = 2 * 1024 * 1024;
const MAX_ITEMS = 200;

/** 有限命名空间前缀：Torznab 规范为 torznab:，Newznab 系实现常见 newznab:。 */
const NS_PREFIX = '(?:(?:torznab|newznab):)?';

/** 去掉 CDATA 包裹；非字符串返回 ''。 */
function stripCdata(s) {
  if (typeof s !== 'string') return '';
  const t = s.trim();
  if (t.startsWith('<![CDATA[') && t.endsWith(']]>')) return t.slice(9, -3);
  return s;
}

const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** 有限实体解码（命名白名单 + 数字实体）；未知实体原样保留。 */
function decodeXmlEntities(s) {
  if (!s) return '';
  return String(s).replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]{1,8});/g, (whole, body) => {
    if (body[0] === '#') {
      let code;
      if (body[1] === 'x' || body[1] === 'X') code = parseInt(body.slice(2), 16);
      else code = parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return whole;
      try { return String.fromCodePoint(code); } catch (_) { return whole; }
    }
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, body) ? NAMED_ENTITIES[body] : whole;
  });
}

function matchTag(block, tag) {
  const re = new RegExp('<' + tag + '\\b[^>]*>([\\s\\S]*?)<\\/' + tag + '>', 'i');
  const m = re.exec(block);
  return m ? decodeXmlEntities(stripCdata(m[1])).trim() : '';
}

/** 从标签属性串里取属性值（支持双引号/单引号/无引号）。 */
function readAttr(tagText, name) {
  // 精确属性名匹配：负向环视排除 filename= / data-name= 之类的子串误命中。
  const re = new RegExp('(?<![A-Za-z0-9_.:-])' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s"\'>]+))', 'i');
  const m = re.exec(tagText);
  if (!m) return '';
  return decodeXmlEntities(m[1] !== undefined ? m[1] : (m[2] !== undefined ? m[2] : m[3]));
}

/** 提取所有 `<enclosure .../>` / `<attr .../>` 形态的标签属性串（含成对开标签，容错）。 */
function collectSelfClosing(block, tag) {
  const out = [];
  const re = new RegExp('<' + tag + '\\b([^>]*?)\\/?>', 'gi');
  let m;
  while ((m = re.exec(block)) !== null) out.push(m[1]);
  return out;
}

/**
 * 提取条目类别：`<category>` 元素值、`<category value="...">`、torznab/newznab
 * `attr name="category"`（复用已解析 attrs）。允许逗号/空白分隔的多类别串。
 * @returns {string[]} 去重后的类别值（原样字符串，不做数值归一）
 */
function collectCategories(block, attrs) {
  const out = [];
  const pushText = (text) => {
    const v = decodeXmlEntities(stripCdata(String(text == null ? '' : text))).trim();
    if (!v) return;
    const parts = v.split(/[\s,]+/);
    for (let i = 0; i < parts.length; i++) {
      if (parts[i] && out.indexOf(parts[i]) < 0) out.push(parts[i]);
    }
  };
  const catTags = collectSelfClosing(block, 'category');
  for (let i = 0; i < catTags.length; i++) {
    const val = readAttr(catTags[i], 'value');
    if (val) pushText(val);
  }
  const pairRe = /<category\b[^>]*>([\s\S]*?)<\/category>/gi;
  let m;
  while ((m = pairRe.exec(block)) !== null) pushText(m[1]);
  if (attrs && typeof attrs === 'object') {
    const byName = attrs.category || attrs.Category;
    if (byName != null && byName !== '') pushText(byName);
  }
  return out;
}

/**
 * 解析 Torznab Atom/RSS XML。
 * @param {string} text
 * @returns {{ok:boolean, items?:Array<object>, reason?:string, truncated?:boolean}}
 */
function parseTorznabXml(text) {
  if (typeof text !== 'string' || text === '') return { ok: false, reason: 'EMPTY' };
  if (Buffer.byteLength(text, 'utf8') > MAX_FEED_BYTES) return { ok: false, reason: 'TOO_LARGE' };
  const itemRe = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  const items = [];
  let truncated = false;
  let m;
  while ((m = itemRe.exec(text)) !== null) {
    if (items.length >= MAX_ITEMS) { truncated = true; break; }
    const block = m[1];
    const attrs = {};
    const attrTags = collectSelfClosing(block, NS_PREFIX + 'attr');
    for (let i = 0; i < attrTags.length; i++) {
      const name = readAttr(attrTags[i], 'name');
      if (name) attrs[name.toLowerCase()] = readAttr(attrTags[i], 'value');
    }
    // enclosure：成对或自闭合；命名空间前缀一并容错。
    let enclosureUrl = '';
    let enclosureType = '';
    const encTags = collectSelfClosing(block, NS_PREFIX + 'enclosure');
    if (encTags.length) {
      enclosureUrl = readAttr(encTags[0], 'url');
      enclosureType = readAttr(encTags[0], 'type');
    }
    // link：优先成对标签文本；缺失时回退自闭合 `<link href="..."/>`（实测形态）。
    let linkVal = matchTag(block, 'link');
    if (!linkVal) {
      const linkTags = collectSelfClosing(block, NS_PREFIX + 'link');
      if (linkTags.length) linkVal = readAttr(linkTags[0], 'href');
    }
    items.push({
      title: matchTag(block, 'title'),
      link: linkVal,
      guid: matchTag(block, 'guid'),
      size: matchTag(block, 'size'),
      pubDate: matchTag(block, 'pubDate'),
      enclosureUrl,
      enclosureType,
      categories: collectCategories(block, attrs),
      attrs,
    });
  }
  return { ok: true, items, truncated };
}

/**
 * 解析 JSON 形态结果（部分 Jackett/聚合实现支持 format=json）。
 * 兼容 {results:[...]} / 顶层数组；字段名大小写与常见别名一并收敛。
 * @returns {{ok:boolean, items?:Array<object>, reason?:string}}
 */
function parseTorznabJson(text) {
  if (typeof text !== 'string' || text === '') return { ok: false, reason: 'EMPTY' };
  // 先判大小再解析：JSON.parse 对超大输入同样会打爆内存。
  if (Buffer.byteLength(text, 'utf8') > MAX_FEED_BYTES) return { ok: false, reason: 'TOO_LARGE' };
  let data = null;
  try { data = JSON.parse(text); } catch (_) { return { ok: false, reason: 'BAD_JSON' }; }
  const list = Array.isArray(data) ? data
    : (data && typeof data === 'object' && Array.isArray(data.results)) ? data.results
      : (data && typeof data === 'object' && Array.isArray(data.items)) ? data.items
        : null;
  if (!list) return { ok: false, reason: 'NO_RESULTS' };
  const items = [];
  for (let i = 0; i < list.length && items.length < MAX_ITEMS; i++) {
    const r = list[i];
    if (!r || typeof r !== 'object') continue;
    const pick = (...keys) => {
      for (let k = 0; k < keys.length; k++) {
        const v = r[keys[k]];
        if (v !== undefined && v !== null && v !== '') return v;
      }
      return '';
    };
    const attrs = {};
    if (r.attrs && typeof r.attrs === 'object') {
      Object.keys(r.attrs).forEach((k) => { attrs[String(k).toLowerCase()] = r.attrs[k]; });
    }
    // 类别：数组原样收敛为字符串数组；单串按逗号/空白拆（与 XML 口径一致）。
    const catsRaw = pick('categories', 'category', 'cat');
    const cats = [];
    const catParts = Array.isArray(catsRaw)
      ? catsRaw.map((x) => String(x))
      : String(catsRaw || '').split(/[\s,]+/);
    for (let ci = 0; ci < catParts.length; ci++) {
      const cv = catParts[ci].trim();
      if (cv && cats.indexOf(cv) < 0) cats.push(cv);
    }
    // JSON 常见字段名 → torznab attr 口径（seeders/leechers/infohash）
    const seeders = pick('seeders', 'seeders_count', 'Seeders');
    const leechers = pick('leechers', 'leechers_count', 'Leechers');
    const infohash = pick('infoHash', 'infohash', 'info_hash');
    if (seeders !== '') attrs.seeders = seeders;
    if (leechers !== '') attrs.leechers = leechers;
    if (infohash !== '') attrs.infohash = infohash;
    items.push({
      title: String(pick('title', 'name') || '').trim(),
      link: String(pick('link', 'url', 'downloadUrl', 'download_url', 'guid') || '').trim(),
      guid: String(pick('guid', 'id') || '').trim(),
      size: pick('size', 'sizeBytes', 'size_bytes', 'length'),
      pubDate: String(pick('pubDate', 'date', 'published') || ''),
      enclosureUrl: String(pick('magnetUri', 'magnet_uri', 'magnet', 'enclosureUrl') || '').trim(),
      enclosureType: '',
      categories: cats,
      attrs,
    });
  }
  return { ok: true, items };
}

/** 按内容形态自动选择解析器（XML 优先，其次 JSON）。 */
function parseFeed(text) {
  if (typeof text !== 'string' || text === '') return { ok: false, reason: 'EMPTY' };
  // 大小护栏前置：无论 XML/JSON，超限一律不进入解析。
  if (Buffer.byteLength(text, 'utf8') > MAX_FEED_BYTES) return { ok: false, reason: 'TOO_LARGE' };
  const head = text.slice(0, 200).trim().toLowerCase();
  if (head.startsWith('{') || head.startsWith('[')) {
    const j = parseTorznabJson(text);
    if (j.ok) return j;
    return { ok: false, reason: j.reason || 'BAD_JSON' };
  }
  return parseTorznabXml(text);
}

module.exports = {
  MAX_FEED_BYTES,
  MAX_ITEMS,
  stripCdata,
  decodeXmlEntities,
  parseTorznabXml,
  parseTorznabJson,
  parseFeed,
};
