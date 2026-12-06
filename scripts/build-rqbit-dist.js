'use strict';

/**
 * B4：rqbit sidecar 分发清单生成脚本
 * ----------------------------------------------------------------------------
 * 用途：发版前把官方 release 的 rqbit.exe 放入 `_up_/resources/rqbit/`，运行本脚本
 * 生成/刷新 `desktop/stream-kernel/rqbit-dist.json`（版本 / 来源 / 体积 / SHA256 /
 * 签名状态）。内核运行时按该清单做轻校验，校验失败报 RQBIT_CHECKSUM_MISMATCH。
 *
 * 用法：
 *   node scripts/build-rqbit-dist.js                 # 读 _up_/resources/rqbit/rqbit.exe
 *   node scripts/build-rqbit-dist.js --bin <path>    # 显式指定二进制（如 POC 目录）
 *
 * 红线：rqbit.exe 二进制不入库（.gitignore 全局忽略 *.exe）；入库的是本清单。
 * 更换版本时同步修改下方 META 的 version / releaseTag / sourceUrl。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_BIN = path.join(ROOT, '_up_', 'resources', 'rqbit', 'rqbit.exe');
const MANIFEST_PATH = path.join(ROOT, 'desktop', 'stream-kernel', 'rqbit-dist.json');

// v9.1.0 固定元数据（升级版本时改这里，并同步 licenses/rqbit/SOURCE.md）
const META = Object.freeze({
  name: 'rqbit',
  version: '9.1.0',
  releaseTag: 'v9.1.0',
  platform: 'win32-x64',
  fileName: 'rqbit.exe',
  sourceUrl: 'https://github.com/ikatson/rqbit/releases/download/v9.1.0/rqbit.exe',
  license: 'Apache-2.0',
  authenticode: 'NotSigned',
  verifiedAt: '2026-12-06',
});

function sha256File(filePath) {
  const buf = fs.readFileSync(filePath);
  return { hash: crypto.createHash('sha256').update(buf).digest('hex'), sizeBytes: buf.length };
}

/**
 * 生成清单并落盘；二进制缺失直接抛固定码，不静默跳过。
 * @returns {{manifest:object, binPath:string}}
 */
function buildManifest(binPath, extra) {
  const p = path.resolve(binPath || DEFAULT_BIN);
  if (!fs.existsSync(p)) {
    throw new Error('RQBIT_BINARY_MISSING: ' + p + '（请放官方 v' + META.version + ' release 二进制）');
  }
  const { hash, sizeBytes } = sha256File(p);
  const manifest = Object.assign({}, META, extra || {}, { sizeBytes, sha256: hash });
  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return { manifest, binPath: p };
}

function parseArgs(argv) {
  const out = { bin: '' };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--bin' && argv[i + 1]) {
      out.bin = argv[i + 1];
      i += 1;
    }
  }
  return out;
}

function main(argv) {
  const args = parseArgs(argv || []);
  const { manifest, binPath } = buildManifest(args.bin);
  console.log('[rqbit-dist] binary=' + binPath);
  console.log('[rqbit-dist] version=' + manifest.version + ' size=' + manifest.sizeBytes + ' sha256=' + manifest.sha256);
  console.log('[rqbit-dist] manifest=' + MANIFEST_PATH);
  return manifest;
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error('[rqbit-dist] ' + ((e && e.message) || e));
    process.exit(1);
  }
}

module.exports = { META, DEFAULT_BIN, MANIFEST_PATH, sha256File, buildManifest, parseArgs, main };
