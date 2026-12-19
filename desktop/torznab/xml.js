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
 *   - 最多取 MAX_ITEMS 条（超出截断，超量在 stats 里如实标注 truncated）；
 *   - 只提取元数据字段；不执行/不加载响应里的任何 URL（URL 由后续客户端按需使用）；
 *   - 实体只做有限解码（&amp; &lt; &gt; &quot; &apos; 与十进制/十六进制数字实体），
 *     不递归展开自定义实体（不存在的 DTD/外部实体一律忽略）。
 *
 * 依赖：零依赖（纯字符串处理），可被 node:test + vm 沙盒直接加载。
 */

const MAX_FEED_BYTES = 4 * 1024 * 1024; // 4 MiB 响应上限
const MAX_ITEMS = 200;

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
  const re = new RegExp(name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s"\'>]+))', 'i');
  const m = re.exec(tagText);
  if (!m) return '';
  return decodeXmlEntities(m[1] !== undefined ? m[1] : (m[2] !== undefined ? m[2] : m[3]));
}

/** 提取所有 <enclosure .../> 或 <attr .../> 形态的标签属性串。 */
function collectSelfClosing(block, tag) {
  const out = [];
  const re = new RegExp('<' + tag + '\\b([^>]*?)\\/?>', 'gi');
  let m;
  while ((m = re.exec(block)) !== null) out.push(m[1]);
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
    const attrTags = collectSelfClosing(block, '(?:torznab:)?attr');
    for (let i = 0; i < attrTags.length; i++) {
      const name = readAttr(attrTags[i], 'name');
      if (name) attrs[name.toLowerCase()] = readAttr(attrTags[i], 'value');
    }
    let enclosureUrl = '';
    let enclosureType = '';
    const encTags = collectSelfClosing(block, 'enclosure');
    if (encTags.length) {
      enclosureUrl = readAttr(encTags[0], 'url');
      enclosureType = readAttr(encTags[0], 'type');
    }
    items.push({
      title: matchTag(block, 'title'),
      link: matchTag(block, 'link'),
      guid: matchTag(block, 'guid'),
      size: matchTag(block, 'size'),
      pubDate: matchTag(block, 'pubDate'),
      enclosureUrl,
      enclosureType,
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
      attrs,
    });
  }
  return { ok: true, items };
}

/** 按内容形态自动选择解析器（XML 优先，其次 JSON）。 */
function parseFeed(text) {
  if (typeof text !== 'string' || text === '') return { ok: false, reason: 'EMPTY' };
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
