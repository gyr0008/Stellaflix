'use strict';

/**
 * Stellaflare 影视态 — 种子索引器配置持久化 (torznab/config-store.js)
 * ----------------------------------------------------------------------------
 * 「视频功能深度改革」六期 · Batch B4（发现层：Torznab / Jackett 聚合）新增。
 *
 * 背景：BT 优先后，「发现层」需要一份用户可维护的索引器清单（Jackett / Torznab），
 * 与流式内核的用户覆盖层（stream-kernel/settings-store.js）同构：写在 appData，
 * 读取时归一、写入时读-合并-写（部分 patch 不清空既有键）。
 *
 * 契约：
 *   - 只做「已知字段 + 合法类型」的白名单归一，未知字段一律丢弃（不抛）；
 *   - name 必填；url 允许为空串（模板/待填写）或 http(s)；apiKey 仅本机落盘；
 *   - enabled 默认关闭：预置条目与新加条目都必须由用户在设置面板显式启用，
 *     未启用绝不发起任何外部请求（合规缓解：不做内容站导航、不自动外联）；
 *   - 写入原子化（tmp + rename），失败抛出带 code='TORZNAB_CONFIG_IO' 的 Error；
 *   - 文件缺失时返回预置清单（不静默伪造用户意图）；文件损坏返回空清单；
 *   - 只做种子元数据检索配置，不保存任何站点导航/分类入口。
 *
 * 依赖：仅 node:fs / node:path，可被主进程与 node:test + vm 沙盒直接加载。
 */

const fs = require('fs');
const path = require('path');

const CONFIG_FILE_NAME = 'torznab-indexers.json';
const CONFIG_VERSION = 1;
// 上限保护：防止渲染层异常提交超大清单拖垮主进程与磁盘。
const MAX_INDEXERS = 64;
const MAX_NAME_LEN = 160;
const MAX_URL_LEN = 512;
const MAX_KEY_LEN = 512;

/**
 * 预置条目（均为「自备/本机」模板，不含任何第三方内容站导航）：
 *   - 两条指向本机 Jackett 的标准 Torznab 入口（需用户自行部署并填写 apikey）；
 *   - 一条空白自定义模板，供用户填入自己的 Torznab 地址。
 * 全部 enabled=false，且 UI/文档明示「需用户自审合规与可用性」。
 */
const PRESET_INDEXERS = Object.freeze([
  Object.freeze({
    id: 'jackett-local-all',
    name: 'Jackett（本机·聚合全部索引器）',
    url: 'http://127.0.0.1:9117/api/v2.0/indexers/all/results/torznab',
    apiKey: '',
    enabled: false,
    preset: true,
    categories: '',
  }),
  Object.freeze({
    id: 'jackett-local-torznab',
    name: 'Jackett（本机·Torznab 兼容入口）',
    url: 'http://127.0.0.1:9117/torznab/all',
    apiKey: '',
    enabled: false,
    preset: true,
    categories: '',
  }),
  Object.freeze({
    id: 'custom-template',
    name: '自定义 Torznab 索引器（请填写地址与密钥）',
    url: '',
    apiKey: '',
    enabled: false,
    preset: true,
    categories: '',
  }),
]);

function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }

/** 生成稳定且不含敏感信息的条目 id（仅用于用户新增且未给 id 时）。 */
function makeId() {
  return 'idx-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
}

/**
 * 单条归一。返回归一后的对象；无法归一（非对象 / 名称缺失 / URL 非法）返回 null。
 * @param {*} raw
 * @param {{defaultEnabled?:boolean, fallbackId?:string}} [opts]
 */
function normalizeIndexer(raw, opts) {
  const o = (opts && typeof opts === 'object') ? opts : {};
  if (!isObj(raw)) return null;
  let id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id) id = o.fallbackId || '';
  if (!id) return null;
  // id 只允许安全字符，避免落盘/日志里出现换行等控制符
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(id)) return null;

  let name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name) return null;
  if (name.length > MAX_NAME_LEN) name = name.slice(0, MAX_NAME_LEN);

  let url = typeof raw.url === 'string' ? raw.url.trim() : '';
  if (url.length > MAX_URL_LEN) return null;
  if (url !== '') {
    let u = null;
    try { u = new URL(url); } catch (_) { return null; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  }

  const apiKey = typeof raw.apiKey === 'string' ? raw.apiKey : '';
  if (apiKey.length > MAX_KEY_LEN) return null;

  // 启用开关只认真布尔：字符串 "false" 之类一律不隐式强转，按缺省处理。
  const enabled = typeof raw.enabled === 'boolean'
    ? raw.enabled
    : (o.defaultEnabled === true);

  const out = {
    id,
    name,
    url,
    apiKey,
    enabled: !!enabled,
    preset: raw.preset === true,
  };
  if (typeof raw.categories === 'string') {
    const cats = raw.categories.trim().slice(0, 120);
    if (cats) out.categories = cats;
  }
  return out;
}

/** 清单归一：逐条过滤，保持顺序，超出上限截断。 */
function normalizeIndexers(list, opts) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (let i = 0; i < list.length && out.length < MAX_INDEXERS; i++) {
    const item = normalizeIndexer(list[i], opts);
    if (!item) continue;
    if (seen.has(item.id)) continue; // 同 id 只保留第一条，避免互相覆盖
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

function clonePresetList() {
  return PRESET_INDEXERS.map((x) => Object.assign({}, x));
}

/** 配置文件绝对路径（缺省 appData 时返回 null）。 */
function resolveConfigPath(appData) {
  if (!appData || typeof appData !== 'string') return null;
  try { return path.join(appData, CONFIG_FILE_NAME); } catch (_) { return null; }
}

/**
 * 读配置：文件缺失 → 预置清单；文件损坏 → 空清单（不抛）。
 * 信封形状 {version,indexers} 与裸 {indexers:[...]} 都兼容。
 */
function readConfig(filePath) {
  if (!filePath) return { version: CONFIG_VERSION, indexers: clonePresetList() };
  let raw = null;
  try { raw = fs.readFileSync(filePath, 'utf8'); } catch (_) {
    return { version: CONFIG_VERSION, indexers: clonePresetList() };
  }
  let parsed = null;
  try { parsed = JSON.parse(raw); } catch (_) { return { version: CONFIG_VERSION, indexers: [] }; }
  const list = isObj(parsed) && Array.isArray(parsed.indexers)
    ? parsed.indexers
    : (Array.isArray(parsed) ? parsed : []);
  const version = isObj(parsed) && Number.isInteger(parsed.version) ? parsed.version : CONFIG_VERSION;
  return { version, indexers: normalizeIndexers(list) };
}

/** 原子写整份配置（tmp + rename）；返回归一后的完整配置。 */
function writeConfig(filePath, cfg) {
  if (!filePath) {
    const e = new Error('TORZNAB_CONFIG_IO');
    e.code = 'TORZNAB_CONFIG_IO';
    throw e;
  }
  const src = isObj(cfg) ? cfg : {};
  const out = {
    version: Number.isInteger(src.version) ? src.version : CONFIG_VERSION,
    indexers: normalizeIndexers(Array.isArray(src.indexers) ? src.indexers : []),
  };
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = filePath + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2);
    fs.writeFileSync(tmp, JSON.stringify(out, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
  } catch (err) {
    const e = new Error('TORZNAB_CONFIG_IO');
    e.code = 'TORZNAB_CONFIG_IO';
    e.cause = err;
    throw e;
  }
  return out;
}

/**
 * 首次调用把预置清单落盘（文件缺失才写；已存在/已删除都不再塞回预置）。
 * 这样用户删除预置后重启不会「复活」。
 */
function ensureSeeded(filePath) {
  if (!filePath) return { version: CONFIG_VERSION, indexers: clonePresetList() };
  try {
    if (!fs.existsSync(filePath)) writeConfig(filePath, { version: CONFIG_VERSION, indexers: clonePresetList() });
  } catch (_) { /* 落盘失败降级为内存态，绝不抛给 IPC */ }
  return readConfig(filePath);
}

function listIndexers(filePath) {
  return readConfig(filePath).indexers;
}

function getIndexer(filePath, id) {
  const key = typeof id === 'string' ? id.trim() : '';
  if (!key) return null;
  return readConfig(filePath).indexers.find((x) => x && x.id === key) || null;
}

/** 新增（或同 id 覆盖）。返回 {config, indexer}。 */
function addIndexer(filePath, entry) {
  const cfg = readConfig(filePath);
  const indexer = normalizeIndexer(entry, { defaultEnabled: false });
  if (!indexer) {
    const e = new Error('TORZNAB_INVALID_INDEXER');
    e.code = 'TORZNAB_INVALID_INDEXER';
    throw e;
  }
  const idx = cfg.indexers.findIndex((x) => x.id === indexer.id);
  if (idx >= 0) cfg.indexers[idx] = Object.assign({}, cfg.indexers[idx], indexer);
  else cfg.indexers.push(indexer);
  const written = writeConfig(filePath, cfg);
  return { config: written, indexer: written.indexers.find((x) => x.id === indexer.id) || indexer };
}

/**
 * 局部更新：只叠加「合法」的 patch 字段，既有键不被清空（读-合并-写）。
 * 与整条归一不同——非法 patch 字段（如 url 非 http(s)、enabled 为字符串）**只丢弃该字段**，
 * 其余既有值原样保留，避免一次坏输入把整条配置打回无效。
 * id 不可改；条目不存在时返回 null。
 */
function updateIndexer(filePath, id, patch) {
  const key = typeof id === 'string' ? id.trim() : '';
  if (!key) {
    const e = new Error('TORZNAB_INVALID_INDEXER');
    e.code = 'TORZNAB_INVALID_INDEXER';
    throw e;
  }
  const cfg = readConfig(filePath);
  const idx = cfg.indexers.findIndex((x) => x && x.id === key);
  if (idx < 0) return null;
  const cur = cfg.indexers[idx];
  const p = isObj(patch) ? patch : {};
  const safe = {};

  if (typeof p.name === 'string') {
    const n = p.name.trim();
    if (n) safe.name = n.slice(0, MAX_NAME_LEN);
  }
  if (typeof p.url === 'string') {
    const u = p.url.trim();
    if (u === '') safe.url = '';
    else if (u.length <= MAX_URL_LEN) {
      try {
        const parsed = new URL(u);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') safe.url = u;
      } catch (_) { /* 非法地址：丢弃该字段，保留既有 */ }
    }
  }
  if (typeof p.apiKey === 'string' && p.apiKey.length <= MAX_KEY_LEN) safe.apiKey = p.apiKey;
  if (typeof p.categories === 'string') {
    const c = p.categories.trim().slice(0, 120);
    if (c) safe.categories = c;
  }
  if (typeof p.enabled === 'boolean') safe.enabled = p.enabled;
  if (typeof p.preset === 'boolean') safe.preset = p.preset;

  const merged = normalizeIndexer(Object.assign({}, cur, safe, { id: key }), { defaultEnabled: false });
  if (!merged) return null;
  cfg.indexers[idx] = merged;
  const written = writeConfig(filePath, cfg);
  return { config: written, indexer: written.indexers.find((x) => x.id === key) || merged };
}

function removeIndexer(filePath, id) {
  const key = typeof id === 'string' ? id.trim() : '';
  if (!key) return null;
  const cfg = readConfig(filePath);
  const before = cfg.indexers.length;
  cfg.indexers = cfg.indexers.filter((x) => !(x && x.id === key));
  if (cfg.indexers.length === before) return null;
  const written = writeConfig(filePath, cfg);
  return written;
}

/** 一键启用/禁用（面板开关）。返回更新后的条目。 */
function setEnabled(filePath, id, enabled) {
  const flag = enabled === true;
  const r = updateIndexer(filePath, id, { enabled: flag });
  return r ? r.indexer : null;
}

/** 面板整体保存（读-合并-写语义由 setConfig 承担，这里做整份替换）。 */
function replaceIndexers(filePath, list) {
  const cfg = readConfig(filePath);
  const next = normalizeIndexers(Array.isArray(list) ? list : []);
  return writeConfig(filePath, { version: cfg.version, indexers: next });
}

module.exports = {
  CONFIG_FILE_NAME,
  CONFIG_VERSION,
  MAX_INDEXERS,
  PRESET_INDEXERS,
  normalizeIndexer,
  normalizeIndexers,
  makeId,
  resolveConfigPath,
  readConfig,
  writeConfig,
  ensureSeeded,
  listIndexers,
  getIndexer,
  addIndexer,
  updateIndexer,
  removeIndexer,
  setEnabled,
  replaceIndexers,
};
