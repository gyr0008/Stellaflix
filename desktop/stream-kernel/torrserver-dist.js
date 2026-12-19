'use strict';

/**
 * 六期 B1：TorrServer sidecar 分发清单与轻量完整性校验 (stream-kernel/torrserver-dist.js)
 * ----------------------------------------------------------------------------
 * 职责与 dist-manifest.js（rqbit）完全同构，错误码独立为 TORRSERVER_*：
 *   - 读取随包分发的 torrserver-dist.json（版本 / 来源 / 体积 / SHA256）；
 *   - 对解析命中的可执行文件做「读文件 → SHA256」比对，失败给出固定错误码；
 *   - 纯函数 + 可注入 io（readFileSync / createHash），便于 vm 沙盒单测。
 *
 * 校验定位（与 rqbit 口径一致，取舍留档）：构建期生成清单 + 运行时轻校验，
 * 不是安全边界；清单与二进制同包，无法抵御同源篡改，只拦截安装后损坏 / 被替换 /
 * 投放错误构建。真正的供应链锚点是发版流程只取官方 release + 记录校验值。
 *
 * 固定错误码：
 *   TORRSERVER_NOT_FOUND / TORRSERVER_SIZE_MISMATCH / TORRSERVER_CHECKSUM_MISMATCH /
 *   TORRSERVER_UNREADABLE。
 * 本模块不写日志、不含凭据。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MANIFEST_FILE = path.join(__dirname, 'torrserver-dist.json');

const CODES = Object.freeze({
  NOT_FOUND: 'TORRSERVER_NOT_FOUND',
  SIZE_MISMATCH: 'TORRSERVER_SIZE_MISMATCH',
  CHECKSUM_MISMATCH: 'TORRSERVER_CHECKSUM_MISMATCH',
  UNREADABLE: 'TORRSERVER_UNREADABLE',
});

function defaultIo() {
  return {
    readFileSync: (p) => fs.readFileSync(p),
    createHash: (alg) => crypto.createHash(alg),
  };
}

/** 读取并最小校验分发清单；缺失 / 损坏 / 缺关键字段返回 null。 */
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
function verifyTorrserverCandidate(exePath, manifest, io) {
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
  // 体积先比对：与清单不符直接失败关闭，避免「截断后恰好哈希不同」之外的重打包误判。
  if (typeof manifest.sizeBytes === 'number' && buf.length !== manifest.sizeBytes) {
    return {
      ok: false,
      code: CODES.SIZE_MISMATCH,
      expectedSize: manifest.sizeBytes,
      actualSize: buf.length,
    };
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
  verifyTorrserverCandidate,
};
