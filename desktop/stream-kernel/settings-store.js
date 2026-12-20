'use strict';

/**
 * Stellaflare 影视态 — 流式内核用户设置持久化 (stream-kernel/settings-store.js)
 * ----------------------------------------------------------------------------
 * 「视频功能深度改革」方向 B · Batch B3 新增。
 *
 * 背景：video-config 的配置单一数据源是 package.json（只读，改动需重启），
 * 但灰度开关（mode）与缓存上限需要用户在设置页实时调整。故本模块提供一份
 * **用户覆盖层**：写落在 <userData>/stream-kernel-settings.json，读取时在
 * video-config.init 内合并到 streamKernel 段（包配置优先默认值，覆盖层只覆盖
 * 显式给出的键）。
 *
 * 契约：
 *   - 只做「已知键 + 合法值」的白名单归一，未知键/非法值一律丢弃（不抛）；
 *   - 写入原子化（tmp + rename），失败抛出带 code='STREAM_SETTINGS_IO' 的 Error；
 *   - 文件缺失/损坏时读取返回空对象（不静默回退到危险值，仅视为无覆盖）。
 *   - 不接触网络、不含凭据；executable/dataDir 为用户本机路径，仅落 userData。
 *
 * 依赖：仅 node:fs / node:path，可被主进程与 node:test 直接使用。
 */

const fs = require('fs');
const path = require('path');

const SETTINGS_FILE_NAME = 'stream-kernel-settings.json';
const SETTINGS_VERSION = 1;

/** 允许被用户覆盖的键与默认值（与 video-config.streamKernel 默认保持一致）。 */
const DEFAULT_STREAM_KERNEL = Object.freeze({
  // 六期 B2：缺省 on + torrserver——内核优先，失败回落 qBt；off/gray/qbt 仍可显式选择
  mode: 'on',
  defaultKernel: 'torrserver',
  executable: '',
  dataDir: '',
  metadataTimeoutMs: 60000,
  stallTimeoutMs: 90000,
  maxCacheBytes: 10 * 1024 * 1024 * 1024, // 10GiB，对齐 mediaLibrary.maxCacheSize
  // B2：TorrServer 运行期设置。port=0 表示托管层随机选口；cacheSizeBytes 为引擎内缓存；
  // disableUpload 默认 true（计划 §3「不上传/不做种」口径）；listenIp 仅回环是硬需求。
  // listenIp 语义：TorrServer＝HTTP API 绑定（关系 accs.db 暴露面）；校验只要求非空，
  // 安全提示由设置面板给出。
  port: 0,
  cacheSizeBytes: 64 * 1024 * 1024,
  disableUpload: true,
  listenIp: '127.0.0.1',
});

const MODES = new Set(['off', 'gray', 'on']);
// 六期 B6：旧内核退役后合法值只余两个；见下方 RETIRED_KERNELS 的读时迁移。
const KERNELS = new Set(['torrserver', 'qbt']);
// 已退役内核 → 归一目标（读覆盖层/包配置时迁移，避免旧用户设置指向不存在的引擎）。
const RETIRED_KERNELS = Object.freeze({ rqbit: 'torrserver' });

function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }

function numOr(v, d) {
  return typeof v === 'number' && Number.isFinite(v) ? v : d;
}

/** 覆盖层归一：只收白名单键；mode 枚举校验；数值必须为正数（maxCacheBytes 允许 ≥0）。 */
function normalizeOverrides(raw) {
  const src = isObj(raw) ? raw : {};
  const out = {};
  if (typeof src.mode === 'string' && MODES.has(src.mode)) out.mode = src.mode;
  // B2：内核选择白名单校验（原先任意字符串原样收，脏值会静默生效）
  // B6：已退役内核在读取时迁移到归一目标；其余非法值仍按原口径丢弃。
  if (typeof src.defaultKernel === 'string') {
    const k = String(src.defaultKernel);
    if (KERNELS.has(k)) out.defaultKernel = k;
    else if (Object.prototype.hasOwnProperty.call(RETIRED_KERNELS, k)) {
      out.defaultKernel = RETIRED_KERNELS[k];
    }
  }
  if (typeof src.executable === 'string') out.executable = src.executable;
  if (typeof src.dataDir === 'string') out.dataDir = src.dataDir;
  // B2：TorrServer 运行期设置。port 允许 0（随机）~65535；缓存为正整数；
  // 上传开关只认真布尔（禁止 "false" 字符串隐式强转）；监听地址去空白后非空即可
  // （语义：TorrServer=HTTP API 绑定，不在此层做回环强制）。
  if (Number.isInteger(src.port) && src.port >= 0 && src.port <= 65535) out.port = src.port;
  if (typeof src.cacheSizeBytes === 'number' && Number.isFinite(src.cacheSizeBytes) && src.cacheSizeBytes > 0) {
    out.cacheSizeBytes = Math.round(src.cacheSizeBytes);
  }
  if (typeof src.disableUpload === 'boolean') out.disableUpload = src.disableUpload;
  if (typeof src.listenIp === 'string' && src.listenIp.trim()) out.listenIp = src.listenIp.trim();
  // 数值键先校类型：避免 true→1 / false→0 / "abc"→NaN 等隐式强转（B3 review）
  if (typeof src.metadataTimeoutMs === 'number' && Number.isFinite(src.metadataTimeoutMs) && src.metadataTimeoutMs > 0) {
    out.metadataTimeoutMs = Math.round(src.metadataTimeoutMs);
  }
  if (typeof src.stallTimeoutMs === 'number' && Number.isFinite(src.stallTimeoutMs) && src.stallTimeoutMs > 0) {
    out.stallTimeoutMs = Math.round(src.stallTimeoutMs);
  }
  if (typeof src.maxCacheBytes === 'number' && Number.isFinite(src.maxCacheBytes) && src.maxCacheBytes >= 0) {
    out.maxCacheBytes = Math.round(src.maxCacheBytes);
  }
  return out;
}

/** 设置文件绝对路径（缺省 appData 时返回 null，调用方据此跳过持久化）。 */
function resolveSettingsPath(appData) {
  if (!appData || typeof appData !== 'string') return null;
  try { return path.join(appData, SETTINGS_FILE_NAME); } catch (_) { return null; }
}

/**
 * 读覆盖层：文件缺失/损坏一律返回 {}（不抛，不写日志）。
 * 兼容两种落盘形状：本模块的 {version, overrides} 信封，以及裸覆盖对象。
 */
function readOverrides(filePath) {
  if (!filePath) return {};
  let raw = null;
  try { raw = fs.readFileSync(filePath, 'utf8'); } catch (_) { return {}; }
  let parsed = null;
  try { parsed = JSON.parse(raw); } catch (_) { return {}; }
  if (isObj(parsed) && isObj(parsed.overrides)) return normalizeOverrides(parsed.overrides);
  return normalizeOverrides(parsed);
}

/**
 * 原子写覆盖层（读-合并-写）。
 * 先读回归一既有覆盖，再用「归一后的 patch」叠加，最后整份原子落盘——
 * 避免面板只提交部分字段时把未管理的键（metadataTimeoutMs/stallTimeoutMs/dataDir 等）清空。
 * patch 中的非法值经归一丢弃，既有键因此保持而非被删。
 * @returns {object} 归一后的完整覆盖层（含既有键）
 */
function writeOverrides(filePath, patch) {
  const prev = readOverrides(filePath);
  const normalizedPatch = normalizeOverrides(patch);
  const merged = Object.assign({}, prev, normalizedPatch);
  if (!filePath) {
    const e = new Error('STREAM_SETTINGS_IO');
    e.code = 'STREAM_SETTINGS_IO';
    throw e;
  }
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = filePath + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2);
    fs.writeFileSync(tmp, JSON.stringify({ version: SETTINGS_VERSION, overrides: merged }, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
  } catch (err) {
    const e = new Error('STREAM_SETTINGS_IO');
    e.code = 'STREAM_SETTINGS_IO';
    e.cause = err;
    throw e;
  }
  return merged;
}

module.exports = {
  SETTINGS_FILE_NAME,
  SETTINGS_VERSION,
  DEFAULT_STREAM_KERNEL,
  MODES,
  KERNELS,
  normalizeOverrides,
  resolveSettingsPath,
  readOverrides,
  writeOverrides,
  numOr,
};
