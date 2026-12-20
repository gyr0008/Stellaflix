'use strict';

/**
 * B6：媒体资产（ffmpeg / ffprobe / mpv）分发清单与轻量校验 (media-dist.js)
 * ----------------------------------------------------------------------------
 * 职责：
 *   - 读取随包分发的 media-dist.json（逐文件：版本 / 来源 / 许可证 / 体积 /
 *     SHA256 / 签名状态）；
 *   - 解析「开发暂存 `_up_/media/`」与「安装态 `<resourcesPath>/resources/media/`」
 *     两处候选，缺文件返回固定错误码，不静默；
 *   - 可选做 SHA256 轻校验（默认关闭，保持既有存在性解析语义不变）。
 *
 * 校验定位与 torrserver-dist 一致：构建期生成清单 + 运行期按需轻校验，不是安全边界；
 * 真正的锚点是发版流程只取官方来源 + 脚本内置独立基准（防循环锚点）。
 *
 * B6 收口说明（评审登记）：
 *   - 分发完整性由发版脚本 scripts/build-media-dist.js 的「官方来源 + 独立基准 +
 *     fail-close」保证，随包清单只是其产物；
 *   - 运行期默认 verify=false 仅做存在性解析，缺失沿用 FFPROBE_NOT_FOUND /
 *     mpv-assets missing 等既有固定码，不额外报「资产未校验」；
 *   - 是否启用运行期哈希校验（verify=true）留待后续批次评估——ffprobe/ffmpeg/mpv
 *     单文件 100MB+，每次探测都哈希会显著拖慢起播，不宜在本批接入。
 *
 * 固定错误码（沿用 FFPROBE_NOT_FOUND / TORRSERVER_* 风格）：
 *   MEDIA_ASSET_NOT_FOUND / MEDIA_CHECKSUM_MISMATCH / MEDIA_ASSET_UNREADABLE /
 *   MEDIA_DIST_MANIFEST_INVALID。
 * 本模块不写日志、不含凭据。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MANIFEST_FILE = path.join(__dirname, 'media-dist.json');
const STAGING_DIR = '_up_/media';
const PACKAGED_DIR = path.join('resources', 'media');

const CODES = Object.freeze({
  NOT_FOUND: 'MEDIA_ASSET_NOT_FOUND',
  CHECKSUM_MISMATCH: 'MEDIA_CHECKSUM_MISMATCH',
  UNREADABLE: 'MEDIA_ASSET_UNREADABLE',
  MANIFEST_INVALID: 'MEDIA_DIST_MANIFEST_INVALID',
});

function defaultIo() {
  return {
    readFileSync: (p) => fs.readFileSync(p),
    createHash: (alg) => crypto.createHash(alg),
  };
}

/** 单条资产字段校验（与 torrserver-dist.json 同名字段口径）。 */
function isValidEntry(e) {
  return !!e && typeof e === 'object'
    && typeof e.name === 'string' && e.name
    && typeof e.fileName === 'string' && e.fileName
    && typeof e.version === 'string' && e.version
    && typeof e.sourceUrl === 'string' && e.sourceUrl
    && typeof e.license === 'string' && e.license
    && typeof e.sha256 === 'string' && /^[a-fA-F0-9]{64}$/.test(e.sha256)
    && typeof e.sizeBytes === 'number' && e.sizeBytes > 0;
}

/**
 * 读取并最小校验分发清单；缺失 / 损坏 / 关键字段不全一律返回 null，
 * 由调用方决定报错还是跳过（禁止静默当作「已校验」）。
 */
function readManifest(file) {
  const p = file || MANIFEST_FILE;
  try {
    const m = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (!m || typeof m !== 'object') return null;
    if (!Array.isArray(m.assets) || m.assets.length === 0) return null;
    if (!m.assets.every(isValidEntry)) return null;
    return m;
  } catch (_) {
    return null;
  }
}

function findAsset(manifest, fileName) {
  if (!manifest || !Array.isArray(manifest.assets)) return null;
  return manifest.assets.find((a) => a && a.fileName === fileName) || null;
}

/** 打包态 media 目录：`<resourcesPath>/resources/media`（与 torrserver 同构）。 */
function packagedMediaDir(resourcesPath) {
  if (!resourcesPath) return null;
  try {
    return path.resolve(String(resourcesPath), PACKAGED_DIR);
  } catch (_) {
    return null;
  }
}

/**
 * 搜索目录顺序：开发暂存 `_up_/media`（项目根）→ 安装态 resources/media。
 * opts: { projectRoot?, resourcesPath? }
 */
function mediaSearchDirs(opts) {
  const o = opts || {};
  const dirs = [];
  const push = (d) => { if (d && dirs.indexOf(d) < 0) dirs.push(d); };
  if (o.projectRoot) push(path.resolve(String(o.projectRoot), STAGING_DIR));
  const pkg = packagedMediaDir(o.resourcesPath);
  if (pkg) push(pkg);
  return dirs;
}

function collectCandidates(fileName, opts) {
  return mediaSearchDirs(opts).map((d) => path.join(d, fileName));
}

/** 十六进制小写摘要（buf 可为 Buffer/TypedArray）。 */
function sha256Hex(buf, io) {
  const sink = io || defaultIo();
  const h = sink.createHash('sha256');
  h.update(buf);
  return h.digest('hex').toLowerCase();
}

/**
 * 校验单个候选文件。
 * @returns {{ok:true, sha256:string, sizeBytes:number} |
 *           {ok:false, code:string, message:string, expected?:string, actual?:string}}
 */
function verifyCandidate(filePath, entry, io) {
  if (!filePath) return { ok: false, code: CODES.NOT_FOUND, message: 'empty candidate path' };
  if (!entry || typeof entry.sha256 !== 'string') {
    return { ok: false, code: CODES.MANIFEST_INVALID, message: '分发清单缺失或字段不全' };
  }
  const sink = io || defaultIo();
  let buf;
  try {
    buf = sink.readFileSync(filePath);
  } catch (e) {
    return { ok: false, code: CODES.UNREADABLE, message: String((e && e.message) || e) };
  }
  const actual = sha256Hex(buf, sink);
  const expected = entry.sha256.toLowerCase();
  if (actual !== expected) {
    return {
      ok: false,
      code: CODES.CHECKSUM_MISMATCH,
      expected,
      actual,
      sizeBytes: buf.length,
    };
  }
  return { ok: true, sha256: actual, sizeBytes: buf.length };
}

function exists(p) {
  try {
    return !!p && fs.existsSync(p);
  } catch (_) {
    return false;
  }
}

/**
 * 存在性解析（不静默降级）：无命中返回固定码 + 候选清单。
 * 成功：{ ok:true, path, candidates }
 * 失败：{ ok:false, error:{ code:'MEDIA_ASSET_NOT_FOUND', message, candidates } }
 */
function resolveMediaAsset(fileName, opts) {
  const o = opts || {};
  const candidates = collectCandidates(fileName, o);
  for (const c of candidates) {
    if (exists(c)) return { ok: true, path: c, candidates };
  }
  return {
    ok: false,
    error: {
      code: CODES.NOT_FOUND,
      message: '未找到媒体资产 ' + fileName + '（候选：' + candidates.join(' / ') + '）',
      candidates,
    },
  };
}

/**
 * 诊断入口：命中后按需校验。
 * opts.verify=false（默认）时仅存在性，不改变既有起播/探测语义；
 * opts.verify=true 时对命中项做 SHA256 比对，失败给出固定码。
 */
function diagnoseMediaAsset(fileName, opts) {
  const o = opts || {};
  const r = resolveMediaAsset(fileName, o);
  const manifest = o.manifest || readManifest(o.manifestFile);
  const entry = findAsset(manifest, fileName) || null;
  if (!r.ok) {
    return {
      found: null, path: null, entry, verified: false,
      error: r.error.code, hint: r.error.message, candidates: r.error.candidates,
    };
  }
  const out = { found: r.path, path: r.path, entry, verified: false, error: null, candidates: r.candidates };
  if (!o.verify) return out;
  if (!entry) {
    out.error = CODES.MANIFEST_INVALID;
    out.hint = '分发清单缺失或缺少 ' + fileName + ' 条目';
    return out;
  }
  const v = verifyCandidate(r.path, entry, o.io);
  if (!v.ok) {
    out.error = v.code;
    out.hint = v.message || ('校验失败：' + v.code);
    out.expected = v.expected;
    out.actual = v.actual;
    return out;
  }
  out.verified = true;
  out.sha256 = v.sha256;
  out.sizeBytes = v.sizeBytes;
  return out;
}

module.exports = {
  MANIFEST_FILE,
  STAGING_DIR,
  PACKAGED_DIR,
  CODES,
  isValidEntry,
  readManifest,
  findAsset,
  packagedMediaDir,
  mediaSearchDirs,
  collectCandidates,
  sha256Hex,
  verifyCandidate,
  resolveMediaAsset,
  diagnoseMediaAsset,
};
