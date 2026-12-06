'use strict';

/**
 * B4：rqbit sidecar 分发清单与轻量完整性校验 (dist-manifest.js)
 * ----------------------------------------------------------------------------
 * 职责：
 *   - 读取随包分发的 rqbit-dist.json（版本 / 来源 / 体积 / SHA256 / 签名状态）；
 *   - 对解析命中的可执行文件做「读文件 → SHA256」比对，失败给出固定错误码；
 *   - 纯函数 + 可注入 io（readFileSync / createHash），便于 vm 沙盒单测。
 *
 * 校验定位（取舍留档）：
 *   - 采用「构建期生成清单 + 运行时轻校验」，不是安全边界：清单与二进制同包，
 *     无法抵御同源篡改；它拦截的是安装后损坏 / 被替换 / 投放了错误构建。
 *   - 成本极低（12.7MB 单次哈希，仅 start/诊断时一次），不做异步化。
 *   - 真正的供应链锚点是发版流程只取官方 release + 记录校验值 + 后续代码签名；
 *     见 docs/superpowers/plans/2026-12-06-video-reform-joint-plan.md「B4」。
 *
 * 固定错误码与 B1 的 FFPROBE/RQBIT 风格一致：
 *   RQBIT_NOT_FOUND / RQBIT_CHECKSUM_MISMATCH / RQBIT_UNREADABLE。
 * 本模块不写日志、不含凭据。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MANIFEST_FILE = path.join(__dirname, 'rqbit-dist.json');

const CODES = Object.freeze({
  NOT_FOUND: 'RQBIT_NOT_FOUND',
  CHECKSUM_MISMATCH: 'RQBIT_CHECKSUM_MISMATCH',
  UNREADABLE: 'RQBIT_UNREADABLE',
});

function defaultIo() {
  return {
    readFileSync: (p) => fs.readFileSync(p),
    createHash: (alg) => crypto.createHash(alg),
  };
}

/**
 * 读取并最小校验分发清单；缺失 / 损坏 / 缺关键字段一律返回 null，
 * 由调用方决定「跳过校验」还是报错（内核侧：null 时保持既有存在性解析语义）。
 */
function readManifest(file) {
  const p = file || MANIFEST_FILE;
  try {
    const m = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (!m || typeof m !== 'object') return null;
    if (typeof m.sha256 !== 'string' || !/^[a-fA-F0-9]{64}$/.test(m.sha256)) return null;
    if (typeof m.sizeBytes !== 'number' || m.sizeBytes <= 0) return null;
    return m;
  } catch (_) {
    return null;
  }
}

/** 十六进制小写摘要（buf 可为 Buffer/TypedArray）。 */
function sha256Hex(buf, io) {
  const sink = io || defaultIo();
  const h = sink.createHash('sha256');
  h.update(buf);
  return h.digest('hex').toLowerCase();
}

/**
 * 校验单个候选可执行文件。
 * @returns {{ok:true, sha256:string, sizeBytes:number} |
 *           {ok:false, code:string, message:string, expected?:string, actual?:string}}
 */
function verifyRqbitCandidate(exePath, manifest, io) {
  if (!exePath) return { ok: false, code: CODES.NOT_FOUND, message: 'empty candidate path' };
  if (!manifest || typeof manifest.sha256 !== 'string') {
    return { ok: false, code: CODES.UNREADABLE, message: '分发清单缺失或字段不全' };
  }
  const sink = io || defaultIo();
  let buf;
  try {
    buf = sink.readFileSync(exePath);
  } catch (e) {
    return { ok: false, code: CODES.UNREADABLE, message: String((e && e.message) || e) };
  }
  const actual = sha256Hex(buf, sink);
  const expected = manifest.sha256.toLowerCase();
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

module.exports = {
  MANIFEST_FILE,
  CODES,
  readManifest,
  sha256Hex,
  verifyRqbitCandidate,
};
