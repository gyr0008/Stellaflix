'use strict';

/**
 * 六期 B1：TorrServer sidecar 分发清单生成脚本
 * ----------------------------------------------------------------------------
 * 用途：发版前把官方 release 的 TorrServer-windows-amd64.exe 放入
 * `_up_/resources/torrserver/`，运行本脚本生成/刷新
 * `desktop/stream-kernel/torrserver-dist.json`（版本 / 来源 / 体积 / SHA256）。
 * 内核运行时按该清单做轻校验，校验失败报 TORRSERVER_CHECKSUM_MISMATCH。
 *
 * 独立基准（防循环锚点）：脚本内置官方 MatriX.152 Windows amd64 的期望 SHA256
 * 与体积（取自 GitHub Release asset digest，见 _scratch/b1-torrserver/release-meta.json）。
 * 被校验二进制与基准不一致时默认失败——绝不把「放错版本 / 被替换」的二进制静默
 * 固化成期望值。仅在显式 `--accept-mismatch` 时放行（输出警示并在清单中留审计
 * 标记），供可信的自用构建走开发者开关路径。
 *
 * 用法：
 *   node scripts/build-torrserver-dist.js                    # 读 _up_/resources/torrserver/...
 *   node scripts/build-torrserver-dist.js --bin <path>       # 显式指定二进制
 *   node scripts/build-torrserver-dist.js --accept-mismatch  # 接受非官方基准（警告+审计标记）
 *
 * 红线：exe 二进制不入库（.gitignore 全局忽略 *.exe）；入库的是本清单。
 * 更换版本时同步修改下方 META 与 OFFICIAL 基准，并同步 licenses/torrserver/SOURCE.md。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_BIN = path.join(ROOT, '_up_', 'resources', 'torrserver', 'TorrServer-windows-amd64.exe');
const MANIFEST_PATH = path.join(ROOT, 'desktop', 'stream-kernel', 'torrserver-dist.json');

// MatriX.152 固定元数据（升级版本时改这里，并同步 licenses/torrserver/SOURCE.md）
// verifiedAt 不写死：每次构建按当天日期生成，清单反映真实生成时点。
const META = Object.freeze({
  name: 'torrserver',
  version: 'MatriX.152',
  releaseTag: 'MatriX.152',
  platform: 'win32-x64',
  fileName: 'TorrServer-windows-amd64.exe',
  sourceUrl: 'https://github.com/YouROK/TorrServer/releases/download/MatriX.152/TorrServer-windows-amd64.exe',
  license: 'GPL-3.0',
  authenticode: 'NotSigned',
});

/** 本地时区当天日期（YYYY-MM-DD）；可注入 Date 便于测试。 */
function todayStamp(date) {
  const d = date || new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return y + '-' + m + '-' + day;
}

// 独立基准：官方 MatriX.152 Windows amd64 release 的实测摘要与体积
// 来源：GitHub Releases API asset.digest（2026-12-19 抓取，见 _scratch 取证）
const OFFICIAL = Object.freeze({
  sha256: 'aaedd084184a25356f2c2b8aaaff411a3106f63919c8ff3203dd4b52a12b3d74',
  sizeBytes: 64239616,
});

function sha256File(filePath) {
  const buf = fs.readFileSync(filePath);
  return { hash: crypto.createHash('sha256').update(buf).digest('hex'), sizeBytes: buf.length };
}

/** 与官方基准比对；返回不一致原因数组（空 = 匹配）。 */
function officialDiff(hash, sizeBytes) {
  const diff = [];
  if (hash !== OFFICIAL.sha256) diff.push('sha256 期望 ' + OFFICIAL.sha256 + ' 实际 ' + hash);
  if (sizeBytes !== OFFICIAL.sizeBytes) diff.push('sizeBytes 期望 ' + OFFICIAL.sizeBytes + ' 实际 ' + sizeBytes);
  return diff;
}

/**
 * 生成清单并落盘。二进制缺失 / 与官方基准不一致（未显式接受）都抛固定码，不静默。
 * @param {string} binPath
 * @param {{acceptMismatch?:boolean, manifestPath?:string}} [opts]
 * @returns {{manifest:object, binPath:string}}
 */
function buildManifest(binPath, opts) {
  const o = opts || {};
  const p = path.resolve(binPath || DEFAULT_BIN);
  if (!fs.existsSync(p)) {
    throw new Error('TORRSERVER_BINARY_MISSING: ' + p + '（请放官方 v' + META.version + ' release 二进制）');
  }
  const { hash, sizeBytes } = sha256File(p);
  const diff = officialDiff(hash, sizeBytes);
  if (diff.length && !o.acceptMismatch) {
    throw new Error(
      'TORRSERVER_BINARY_MISMATCH: ' + diff.join('；')
      + '。已拒绝写入清单（防循环锚点：不把未验证二进制固化为期望值）；'
      + '可信的自用构建请显式 --accept-mismatch 并同步更新说明，运行时用 '
      + 'torrserver.skipIntegrityCheck=true。',
    );
  }
  if (diff.length && o.acceptMismatch) {
    console.warn('[torrserver-dist] 警告：二进制与官方 v' + META.version + ' 基准不一致（' + diff.join('；') + '）；已按显式 --accept-mismatch 放行，清单将写入实际值并标记 officialMismatchAccepted。');
  }
  const manifest = Object.assign(
    {},
    META,
    diff.length ? { officialMismatchAccepted: true } : {},
    { sizeBytes, sha256: hash, verifiedAt: todayStamp() },
  );
  fs.writeFileSync(o.manifestPath || MANIFEST_PATH, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return { manifest, binPath: p };
}

function parseArgs(argv) {
  const out = { bin: '', acceptMismatch: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--bin' && argv[i + 1]) {
      out.bin = argv[i + 1];
      i += 1;
    } else if (argv[i] === '--accept-mismatch') {
      out.acceptMismatch = true;
    }
  }
  return out;
}

function main(argv) {
  const args = parseArgs(argv || []);
  const { manifest, binPath } = buildManifest(args.bin, { acceptMismatch: args.acceptMismatch });
  console.log('[torrserver-dist] binary=' + binPath);
  console.log('[torrserver-dist] version=' + manifest.version + ' size=' + manifest.sizeBytes + ' sha256=' + manifest.sha256);
  console.log('[torrserver-dist] manifest=' + MANIFEST_PATH);
  return manifest;
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error('[torrserver-dist] ' + ((e && e.message) || e));
    process.exit(1);
  }
}

module.exports = { META, OFFICIAL, DEFAULT_BIN, MANIFEST_PATH, sha256File, officialDiff, todayStamp, buildManifest, parseArgs, main };
