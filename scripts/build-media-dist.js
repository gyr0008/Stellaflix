'use strict';

/**
 * B6：媒体资产（ffmpeg / ffprobe / mpv）分发清单生成脚本
 * ----------------------------------------------------------------------------
 * 用途：发版前把官方来源的媒体二进制放入 `_up_/media/`，运行本脚本生成/刷新
 * `desktop/quality/media-dist.json`（逐文件：版本 / 来源 / 许可证 / 体积 /
 * SHA256 / 签名状态）。运行期 desktop/quality/media-dist.js 按该清单做存在性
 * 解析与可选轻校验；缺文件返回固定码 MEDIA_ASSET_NOT_FOUND。
 *
 * 独立基准（防循环锚点）：脚本内置各文件的官方期望 SHA256 与体积；被校验文件
 * 与基准不一致时默认失败——绝不把「放错版本 / 被替换」的文件静默固化成期望值。
 * 仅在显式 `--accept-mismatch` 时放行（输出警示并在清单中留审计标记），供可信
 * 的自用构建走开发者开关路径。
 *
 * 用法：
 *   node scripts/build-media-dist.js                    # 读 _up_/media
 *   node scripts/build-media-dist.js --dir <path>       # 显式指定投放目录
 *   node scripts/build-media-dist.js --accept-mismatch  # 接受非官方基准（警告+审计标记）
 *
 * 红线：真实二进制不入库（.gitignore 忽略 _up_/media 下 exe/dll/com/压缩包）；
 * 入库的只有本清单。更换版本时同步修改下方 ASSETS / OFFICIAL 与
 * _up_/media/README.md、NOTICE.md。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_DIR = path.join(ROOT, '_up_', 'media');
const MANIFEST_PATH = path.join(ROOT, 'desktop', 'quality', 'media-dist.json');

// verifiedAt 不写死：每次构建按当天日期生成（D2），清单反映真实生成时点，
// 与 scripts/build-torrserver-dist.js 的口径一致。
const META = Object.freeze({
  name: 'media-assets',
  platform: 'win32-x64',
  stagingDir: '_up_/media',
  packagedDir: 'resources/media',
});

/** 本地时区当天日期（YYYY-MM-DD）；可注入 Date 便于测试。 */
function todayStamp(date) {
  const d = date || new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return y + '-' + m + '-' + day;
}

// 资产元数据（升级版本时改这里，并同步 _up_/media/README.md、licenses/media/SOURCE.md 与 NOTICE.md）。
// sourceUrl 为版本锁定的官方二进制归档；upstreamSourceUrl 为 GPL 对应源码获取途径。
const ASSETS = Object.freeze([
  {
    name: 'ffmpeg',
    fileName: 'ffmpeg.exe',
    version: '9.1',
    license: 'GPL-3.0',
    sourceUrl: 'https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.7z',
    sourcePage: 'https://www.gyan.dev/ffmpeg/builds/#libraries',
    archiveName: 'ffmpeg-9.1-essentials_build.7z',
    archiveVersion: '9.1',
    archiveSha256: '835b9a733445ba7a56a37a26cf7bde84e2f3ce7da2a8ec984276bb2abb1b922c',
    upstreamSourceUrl: 'https://github.com/FFmpeg/FFmpeg/commit/74e4393595',
    upstreamSourceRef: 'FFmpeg 9.1 release（tag n9.1 / commit 74e4393595）',
    authenticode: 'NotSigned',
  },
  {
    name: 'ffprobe',
    fileName: 'ffprobe.exe',
    version: '9.1',
    license: 'GPL-3.0',
    sourceUrl: 'https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.7z',
    sourcePage: 'https://www.gyan.dev/ffmpeg/builds/#libraries',
    archiveName: 'ffmpeg-9.1-essentials_build.7z',
    archiveVersion: '9.1',
    archiveSha256: '835b9a733445ba7a56a37a26cf7bde84e2f3ce7da2a8ec984276bb2abb1b922c',
    upstreamSourceUrl: 'https://github.com/FFmpeg/FFmpeg/commit/74e4393595',
    upstreamSourceRef: 'FFmpeg 9.1 release（tag n9.1 / commit 74e4393595）',
    authenticode: 'NotSigned',
  },
  {
    name: 'mpv',
    fileName: 'mpv.exe',
    version: 'v0.42.0-5-g55d3feb45',
    license: 'GPL-2.0-or-later',
    sourceUrl: 'https://sourceforge.net/projects/mpv-player-windows/files/64bit-v3/mpv-x86_64-v3-20261108-git-55d3feb45c.7z/download',
    sourcePage: 'https://sourceforge.net/projects/mpv-player-windows/files/64bit-v3/',
    archiveName: 'mpv-x86_64-v3-20261108-git-55d3feb45c.7z',
    archiveVersion: 'v0.42.0-5-g55d3feb45',
    archiveSha256: '93c15ef696a4f208259c819a40e39a1c8219723063cee13c67e88bd7304d7d65',
    upstreamSourceUrl: 'https://github.com/mpv-player/mpv/archive/55d3feb45c3dda1afd02b3087d3463c57d6514f7.tar.gz',
    upstreamSourceRef: 'mpv master commit 55d3feb45c3dda1afd02b3087d3463c57d6514f7（2026-11-05）',
    authenticode: 'NotSigned',
  },
  {
    name: 'mpv-directx-runtime',
    fileName: 'd3dcompiler_43.dll',
    version: '10.0.18362.1',
    license: 'Microsoft Software License Terms (proprietary)',
    sourceUrl: 'https://sourceforge.net/projects/mpv-player-windows/files/64bit-v3/mpv-x86_64-v3-20261108-git-55d3feb45c.7z/download',
    sourcePage: 'https://sourceforge.net/projects/mpv-player-windows/files/64bit-v3/',
    archiveName: 'mpv-x86_64-v3-20261108-git-55d3feb45c.7z',
    archiveVersion: 'v0.42.0-5-g55d3feb45',
    archiveSha256: '93c15ef696a4f208259c819a40e39a1c8219723063cee13c67e88bd7304d7d65',
    upstreamSourceUrl: '',
    upstreamSourceRef: 'Microsoft Windows SDK / DirectX 运行时组件（随 mpv 构建再分发）',
    authenticode: 'Valid (Microsoft Corporation)',
  },
]);

// 独立基准：官方文件的实测摘要与体积（文件级，与上游发布归档摘要相互独立）
const OFFICIAL = Object.freeze({
  'ffmpeg.exe': Object.freeze({
    sha256: 'ed8f66cb877087a96f5bbb40a2944f0e764f2ad8870d5cb647360d912e62bc07',
    sizeBytes: 110590976,
  }),
  'ffprobe.exe': Object.freeze({
    sha256: 'df0199f606faa88e9ad192732a7c3987acfb647663534c297772e17730611a08',
    sizeBytes: 110374912,
  }),
  'mpv.exe': Object.freeze({
    sha256: '26a3caad3a9c8426c846cf50106028bc1ba2f4f1dc1bd053323b015486f68202',
    sizeBytes: 124523008,
  }),
  'd3dcompiler_43.dll': Object.freeze({
    sha256: '4b074a3976399dc735484f5d43d04b519b7bdee8ac719d9ab8ed6bd4e6be0345',
    sizeBytes: 4481992,
  }),
});

function sha256File(filePath) {
  const buf = fs.readFileSync(filePath);
  return { hash: crypto.createHash('sha256').update(buf).digest('hex'), sizeBytes: buf.length };
}

/** 与官方基准比对；返回不一致原因数组（空 = 匹配）。 */
function officialDiff(meta, hash, sizeBytes) {
  const base = OFFICIAL[meta.fileName];
  const diff = [];
  if (!base || !base.sha256 || base.sizeBytes <= 0) {
    diff.push(meta.fileName + ' 缺少有效官方基准（OFFICIAL 未填完）');
    return diff;
  }
  if (hash !== base.sha256) diff.push(meta.fileName + ' sha256 期望 ' + base.sha256 + ' 实际 ' + hash);
  if (sizeBytes !== base.sizeBytes) diff.push(meta.fileName + ' sizeBytes 期望 ' + base.sizeBytes + ' 实际 ' + sizeBytes);
  return diff;
}

/**
 * 生成清单并落盘。缺文件 / 与官方基准不一致（未显式接受）都抛固定码，不静默。
 * @param {string} dir 投放目录
 * @param {{acceptMismatch?:boolean, manifestPath?:string}} [opts]
 * @returns {{manifest:object, dir:string}}
 */
function buildManifest(dir, opts) {
  const o = opts || {};
  const d = path.resolve(dir || DEFAULT_DIR);
  if (!fs.existsSync(d)) {
    throw new Error('MEDIA_DIST_DIR_MISSING: ' + d + '（请先把官方二进制投放到 _up_/media，见该目录 README.md）');
  }
  const mismatches = [];
  const entries = [];
  for (const meta of ASSETS) {
    const p = path.join(d, meta.fileName);
    if (!fs.existsSync(p)) {
      throw new Error(
        'MEDIA_BINARY_MISSING: ' + p
        + '（请投放 ' + meta.name + ' ' + meta.version + '，来源 ' + meta.sourceUrl + '）',
      );
    }
    const { hash, sizeBytes } = sha256File(p);
    const diff = officialDiff(meta, hash, sizeBytes);
    if (diff.length) mismatches.push(diff.join('；'));
    entries.push(Object.assign({}, meta, { sizeBytes, sha256: hash }));
  }
  if (mismatches.length && !o.acceptMismatch) {
    throw new Error(
      'MEDIA_BINARY_MISMATCH: ' + mismatches.join('；')
      + '。已拒绝写入清单（防循环锚点：不把未验证文件固化为期望值）；'
      + '可信的自用构建请显式 --accept-mismatch 并同步更新说明。',
    );
  }
  if (mismatches.length && o.acceptMismatch) {
    console.warn('[media-dist] 警告：' + mismatches.length + ' 个文件与官方基准不一致，已按显式 --accept-mismatch 放行；清单将写入实际值并标记 officialMismatchAccepted。');
  }
  const flag = mismatches.length ? { officialMismatchAccepted: true } : {};
  const manifest = Object.assign({}, META, flag, { verifiedAt: todayStamp() }, { assets: entries.map((e) => Object.assign({}, e, flag)) });
  fs.writeFileSync(o.manifestPath || MANIFEST_PATH, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return { manifest, dir: d };
}

function parseArgs(argv) {
  const out = { dir: '', acceptMismatch: false, manifest: '' };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--dir' && argv[i + 1]) { out.dir = argv[i + 1]; i += 1; } else if (argv[i] === '--manifest' && argv[i + 1]) { out.manifest = argv[i + 1]; i += 1; } else if (argv[i] === '--accept-mismatch') { out.acceptMismatch = true; }
  }
  return out;
}

function main(argv) {
  const args = parseArgs(argv || []);
  const { manifest, dir } = buildManifest(args.dir, { acceptMismatch: args.acceptMismatch, manifestPath: args.manifest || undefined });
  console.log('[media-dist] dir=' + dir);
  for (const a of manifest.assets) {
    console.log('[media-dist] ' + a.fileName + ' version=' + a.version + ' size=' + a.sizeBytes + ' sha256=' + a.sha256);
  }
  console.log('[media-dist] manifest=' + (args.manifest || MANIFEST_PATH));
  return manifest;
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error('[media-dist] ' + ((e && e.message) || e));
    process.exit(1);
  }
}

module.exports = { META, ASSETS, OFFICIAL, DEFAULT_DIR, MANIFEST_PATH, sha256File, officialDiff, todayStamp, buildManifest, parseArgs, main };
