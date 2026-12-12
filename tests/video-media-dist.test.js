'use strict';

/**
 * B6：媒体资产（ffmpeg / ffprobe / mpv）分发配置与校验清单契约测。
 * ----------------------------------------------------------------------------
 * 覆盖：
 *   - media-dist.json 清单解析与字段契约（版本 / 来源 / 许可证 / 体积 / SHA256）；
 *   - scripts/build-media-dist.js 独立官方基准：缺文件 / 不符默认拒绝写入、
 *     显式 --accept-mismatch 留审计标记且不触碰入库清单；
 *   - 路径命中：开发暂存 `_up_/media` 与安装态 `<resourcesPath>/resources/media`
 *     （假 resourcesPath），video-config / mpv-controller 两侧同口径；
 *   - 缺失不静默：固定错误码 + 候选清单；校验失败固定码。
 *
 * 运行：node --test tests/video-media-dist.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');

const ROOT = path.join(__dirname, '..');
const mediaDist = require(path.join(ROOT, 'desktop', 'quality', 'media-dist.js'));
const buildScript = require(path.join(ROOT, 'scripts', 'build-media-dist.js'));
const VIDEO_CONFIG = require(path.join(ROOT, 'desktop', 'video-config.js'));

const REQUIRED_FILES = ['ffmpeg.exe', 'ffprobe.exe', 'mpv.exe', 'd3dcompiler_43.dll'];

// ---------------------------------------------------------------------------
//  1. 入库清单解析
// ---------------------------------------------------------------------------

test('B6-media：media-dist.json 可读、字段齐全且覆盖四类运行时文件', () => {
  const m = mediaDist.readManifest();
  assert.ok(m, '应读到 desktop/quality/media-dist.json');
  assert.strictEqual(m.name, 'media-assets');
  assert.strictEqual(m.platform, 'win32-x64');
  assert.ok(Array.isArray(m.assets) && m.assets.length >= REQUIRED_FILES.length);
  const names = m.assets.map((a) => a.fileName);
  for (const f of REQUIRED_FILES) {
    assert.ok(names.includes(f), '清单缺少 ' + f);
  }
  for (const a of m.assets) {
    assert.match(a.sha256, /^[a-f0-9]{64}$/, a.fileName + ' 摘要格式');
    assert.ok(a.sizeBytes > 0, a.fileName + ' 体积');
    assert.match(a.sourceUrl, /^https:\/\//, a.fileName + ' 来源 URL');
    assert.ok(a.license && a.version, a.fileName + ' 许可证/版本');
  }
  const byName = Object.fromEntries(m.assets.map((a) => [a.fileName, a]));
  assert.match(byName['ffmpeg.exe'].license, /GPL-3\.0/, 'gyan essentials 为 GPLv3 构建');
  assert.match(byName['mpv.exe'].license, /GPL-2\.0-or-later/, 'mpv 为 GPL-2.0-or-later');
  // 版本锁定与源码要约可审计
  assert.match(byName['ffmpeg.exe'].sourceUrl, /\/9\.1\//, 'FFmpeg 来源应为 9.1 版本锁定归档');
  assert.strictEqual(byName['ffmpeg.exe'].archiveSha256, '835b9a733445ba7a56a37a26cf7bde84e2f3ce7da2a8ec984276bb2abb1b922c');
  assert.ok(/^https:\/\/github\.com\/FFmpeg\/FFmpeg\/commit\//.test(byName['ffmpeg.exe'].upstreamSourceUrl), '应给出版本对应源码获取途径');
  assert.match(byName['mpv.exe'].upstreamSourceUrl, /55d3feb45c3dda1afd02b3087d3463c57d6514f7/);
  // d3dcompiler_43.dll 为微软专有组件，不得挂在 mpv 版本/GPL 下
  assert.match(byName['d3dcompiler_43.dll'].license, /Microsoft/, 'dll 许可应为微软条款');
  assert.strictEqual(byName['d3dcompiler_43.dll'].version, '10.0.18362.1');
});

test('B6-media：readManifest 对损坏/缺字段清单返回 null（不静默）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfv-b6-manifest-'));
  try {
    const bad = path.join(dir, 'bad.json');
    fs.writeFileSync(bad, '{ not json');
    assert.strictEqual(mediaDist.readManifest(bad), null);

    const noAssets = path.join(dir, 'no-assets.json');
    fs.writeFileSync(noAssets, JSON.stringify({ name: 'media-assets', assets: [] }));
    assert.strictEqual(mediaDist.readManifest(noAssets), null);

    const missingField = path.join(dir, 'missing-field.json');
    fs.writeFileSync(missingField, JSON.stringify({
      name: 'media-assets',
      assets: [{ name: 'x', fileName: 'x.exe', version: '1', sourceUrl: 'https://x', license: 'MIT', sha256: 'a'.repeat(64) }],
    }));
    assert.strictEqual(mediaDist.readManifest(missingField), null, '缺 sizeBytes 应判无效');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
//  2. 构建脚本：独立基准 / 失败关闭
// ---------------------------------------------------------------------------

test('B6-media：构建脚本内置基准与入库清单逐条一致（防循环锚点）', () => {
  const manifest = mediaDist.readManifest();
  assert.ok(buildScript.ASSETS.length >= REQUIRED_FILES.length);
  for (const meta of buildScript.ASSETS) {
    const official = buildScript.OFFICIAL[meta.fileName];
    assert.ok(official, meta.fileName + ' 缺少独立官方基准');
    assert.match(official.sha256, /^[a-f0-9]{64}$/, meta.fileName + ' 基准摘要格式');
    assert.ok(official.sizeBytes > 0, meta.fileName + ' 基准体积');
    const entry = manifest.assets.find((a) => a.fileName === meta.fileName);
    assert.strictEqual(entry.sha256, official.sha256, meta.fileName + ' 入库摘要应锚定官方基准');
    assert.strictEqual(entry.sizeBytes, official.sizeBytes, meta.fileName + ' 入库体积应等于官方基准');
  }
});

test('B6-media：缺二进制抛 MEDIA_BINARY_MISSING，不写清单', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfv-b6-miss-'));
  const out = path.join(dir, 'manifest.json');
  try {
    assert.throws(
      () => buildScript.buildManifest(dir, { manifestPath: out }),
      /MEDIA_BINARY_MISSING/,
    );
    assert.ok(!fs.existsSync(out), '缺文件不得产出清单');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('B6-media：非官方二进制默认拒绝写入；--accept-mismatch 才放行并留审计标记', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfv-b6-base-'));
  try {
    // 造出「文件齐但内容全错」的投放目录
    for (const meta of buildScript.ASSETS) {
      fs.writeFileSync(path.join(dir, meta.fileName), Buffer.from('not-the-official-' + meta.fileName));
    }
    const out = path.join(dir, 'manifest.json');
    const before = fs.readFileSync(buildScript.MANIFEST_PATH, 'utf8');

    assert.throws(() => buildScript.buildManifest(dir, { manifestPath: out }), /MEDIA_BINARY_MISMATCH/);
    assert.ok(!fs.existsSync(out), '基准不符不得写出清单');
    assert.strictEqual(fs.readFileSync(buildScript.MANIFEST_PATH, 'utf8'), before, '失败不得改写入库清单');

    const { manifest } = buildScript.buildManifest(dir, { acceptMismatch: true, manifestPath: out });
    assert.ok(fs.existsSync(out), '显式接受应写出临时清单');
    const written = JSON.parse(fs.readFileSync(out, 'utf8'));
    for (const a of written.assets) {
      assert.strictEqual(a.officialMismatchAccepted, true, a.fileName + ' 应留审计标记');
      assert.strictEqual(a.sha256, crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, a.fileName))).digest('hex'));
    }
    assert.strictEqual(fs.readFileSync(buildScript.MANIFEST_PATH, 'utf8'), before, '接受路径也不得改写入库清单');
    assert.notStrictEqual(manifest.assets.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('B6-media：官方投放目录可成功生成清单（幂等刷新）', () => {
  // 仅当本机已按 README 投放真实资产时执行；缺文件则跳过（CI 无二进制属预期）
  const staged = path.join(ROOT, '_up_', 'media');
  const required = buildScript.ASSETS.every((m) => fs.existsSync(path.join(staged, m.fileName)));
  if (!required) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfv-b6-ok-'));
  const out = path.join(dir, 'manifest.json');
  try {
    const { manifest } = buildScript.buildManifest(staged, { manifestPath: out });
    const committed = mediaDist.readManifest();
    assert.deepStrictEqual(
      manifest.assets.map((a) => [a.fileName, a.sha256, a.sizeBytes]),
      committed.assets.map((a) => [a.fileName, a.sha256, a.sizeBytes]),
      '投放目录刷出的清单应与入库清单一致',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
//  3. 路径命中（假 resourcesPath）与缺失不静默
// ---------------------------------------------------------------------------

test('B6-media：resolveMediaAsset 命中开发暂存与安装态 resources/media', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfv-b6-path-'));
  try {
    const staging = path.join(dir, '_up_', 'media');
    const installed = path.join(dir, 'resources', 'media');
    fs.mkdirSync(staging, { recursive: true });
    fs.mkdirSync(installed, { recursive: true });
    fs.writeFileSync(path.join(staging, 'mpv.exe'), 'staging-mpv');
    fs.writeFileSync(path.join(installed, 'ffprobe.exe'), 'installed-ffprobe');

    const devHit = mediaDist.resolveMediaAsset('mpv.exe', { projectRoot: dir });
    assert.strictEqual(devHit.ok, true);
    assert.strictEqual(devHit.path, path.join(staging, 'mpv.exe'));

    const pkgHit = mediaDist.resolveMediaAsset('ffprobe.exe', { resourcesPath: dir });
    assert.strictEqual(pkgHit.ok, true);
    assert.strictEqual(pkgHit.path, path.join(installed, 'ffprobe.exe'));
    assert.ok(Array.isArray(pkgHit.candidates) && pkgHit.candidates.length === 1, '仅安装态时应只列一处候选');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('B6-media：缺失返回 MEDIA_ASSET_NOT_FOUND 且带候选清单（不静默）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfv-b6-404-'));
  try {
    const r = mediaDist.resolveMediaAsset('ffmpeg.exe', { projectRoot: dir, resourcesPath: dir });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.error.code, mediaDist.CODES.NOT_FOUND);
    assert.strictEqual(r.error.code, 'MEDIA_ASSET_NOT_FOUND');
    assert.ok(Array.isArray(r.error.candidates) && r.error.candidates.length === 2, '应列出两处候选');
    assert.ok(r.error.candidates[0].endsWith(path.join('_up_', 'media', 'ffmpeg.exe')));
    assert.ok(r.error.candidates[1].endsWith(path.join('resources', 'media', 'ffmpeg.exe')));
    assert.match(r.error.message, /ffmpeg\.exe/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('B6-media：verifyCandidate 命中 / 不匹配 / 不可读 / io 注入', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfv-b6-verify-'));
  try {
    const good = path.join(dir, 'good.bin');
    const buf = Buffer.from('b6-media-checksum-fixture');
    fs.writeFileSync(good, buf);
    const entry = { fileName: 'good.bin', sha256: crypto.createHash('sha256').update(buf).digest('hex'), sizeBytes: buf.length };

    const ok = mediaDist.verifyCandidate(good, entry);
    assert.strictEqual(ok.ok, true);
    assert.strictEqual(ok.sha256, entry.sha256);

    const bad = mediaDist.verifyCandidate(good, { fileName: 'good.bin', sha256: 'a'.repeat(64), sizeBytes: buf.length });
    assert.strictEqual(bad.ok, false);
    assert.strictEqual(bad.code, 'MEDIA_CHECKSUM_MISMATCH');
    assert.strictEqual(bad.expected, 'a'.repeat(64));

    const unreadable = mediaDist.verifyCandidate(good, entry, {
      readFileSync: () => { const e = new Error('EPERM'); e.code = 'EPERM'; throw e; },
      createHash: (alg) => crypto.createHash(alg),
    });
    assert.strictEqual(unreadable.ok, false);
    assert.strictEqual(unreadable.code, 'MEDIA_ASSET_UNREADABLE');

    const injected = mediaDist.verifyCandidate('virtual:///good.bin', entry, {
      readFileSync: () => buf,
      createHash: (alg) => crypto.createHash(alg),
    });
    assert.strictEqual(injected.ok, true, '注入 io 应完成哈希');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('B6-media：diagnoseMediaAsset 默认存在性、verify=true 走校验且失败给固定码', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfv-b6-diag-'));
  try {
    const installed = path.join(dir, 'resources', 'media');
    fs.mkdirSync(installed, { recursive: true });
    const file = path.join(installed, 'mpv.exe');
    fs.writeFileSync(file, Buffer.from('tampered-asset'));
    const opts = { resourcesPath: dir };
    const manifest = { assets: [{ fileName: 'mpv.exe', sha256: 'b'.repeat(64), sizeBytes: 99 }] };

    const plain = mediaDist.diagnoseMediaAsset('mpv.exe', opts);
    assert.strictEqual(plain.error, null);
    assert.strictEqual(plain.found, file);
    assert.strictEqual(plain.verified, false, '默认不做校验，保持既有存在性语义');

    const checked = mediaDist.diagnoseMediaAsset('mpv.exe', Object.assign({ verify: true, manifest }, opts));
    assert.strictEqual(checked.verified, false);
    assert.strictEqual(checked.error, 'MEDIA_CHECKSUM_MISMATCH');
    assert.strictEqual(checked.expected, 'b'.repeat(64));

    const noEntry = mediaDist.diagnoseMediaAsset('mpv.exe', Object.assign({ verify: true, manifest: { assets: [] } }, opts));
    assert.strictEqual(noEntry.error, 'MEDIA_DIST_MANIFEST_INVALID');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
//  4. video-config / mpv-controller 路径接线
// ---------------------------------------------------------------------------

test('B6-media：video-config ffprobe 候选包含安装态 resources/media（假 resourcesPath）', () => {
  const fake = Object.create(process);
  fake.resourcesPath = path.join('R:', 'Stellaflix', 'resources');
  const previous = process.resourcesPath;
  const desc = Object.getOwnPropertyDescriptor(process, 'resourcesPath');
  try {
    if (desc && desc.configurable) Object.defineProperty(process, 'resourcesPath', { value: fake.resourcesPath, configurable: true });
    else process.resourcesPath = fake.resourcesPath;

    const candidates = VIDEO_CONFIG.ffprobeCandidates({
      quality: { probe: { ffprobePath: 'D:/dev/ffprobe.exe' } },
      mpv: { ffprobePath: 'D:/dev/mpv-ffprobe.exe' },
    });
    const expected = path.join(fake.resourcesPath, 'resources', 'media', 'ffprobe.exe');
    assert.ok(candidates.includes(expected), '候选应含安装态 media 目录：' + candidates.join(' | '));
    assert.strictEqual(VIDEO_CONFIG.packagedMediaDir(), path.join(fake.resourcesPath, 'resources', 'media'));

    const r = VIDEO_CONFIG.resolveFfprobePath({ quality: { probe: { ffprobePath: 'D:/missing/ffprobe.exe' } }, mpv: {} });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.error.code, 'FFPROBE_NOT_FOUND');
    assert.ok(r.error.candidates.includes(expected), '失败候选项也应包含安装态路径');
  } finally {
    if (desc && desc.configurable) Object.defineProperty(process, 'resourcesPath', desc);
    else delete process.resourcesPath;
    if (previous !== undefined) process.resourcesPath = previous;
  }
});

test('B6-media：mpv-controller _findMpvExe 命中假 resourcesPath 安装态', async () => {
  const spawned = [];
  class FakeProc extends EventEmitter {
    constructor() { super(); this.pid = 4321; this.exitCode = null; }
    kill() {}
  }
  const sock = new EventEmitter();
  sock.setEncoding = () => {}; sock.destroy = () => {}; sock.write = () => {};
  const fsStub = {
    // 仅安装态 resources/media 命中，模拟打包后无 _up_ 开发目录
    existsSync: (p) => String(p).indexOf(path.join('resources', 'media')) >= 0,
    unlinkSync: () => {},
  };
  const netStub = { connect: (p, cb) => { if (typeof cb === 'function') setImmediate(cb); return sock; } };
  const cpStub = {
    spawn: (cmd, args) => { spawned.push({ cmd, args }); return new FakeProc(); },
    spawnSync: () => ({ status: 0 }),
  };
  const SRC = fs.readFileSync(path.join(ROOT, 'desktop', 'mpv-controller.js'), 'utf8');
  const fakeProcess = Object.create(process);
  fakeProcess.resourcesPath = path.join('R:', 'Stellaflix', 'resources');
  const sandbox = {
    require: (id) => ({
      'child_process': cpStub, 'net': netStub, 'fs': fsStub, 'path': require('node:path'),
      'os': require('node:os'), 'crypto': require('node:crypto'),
      './win32-job-object': { assign: () => Promise.resolve({ ok: true }) },
    }[id] || {}),
    module: { exports: {} }, exports: {},
    __dirname: path.join(ROOT, 'desktop'),
    console, Buffer, process: fakeProcess, setImmediate, setTimeout, clearTimeout,
    Math, Number, String, Object, Array, JSON, Promise, Error, Date, Map, Set, RegExp,
  };
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox, { filename: 'mpv-controller.js' });
  const mpv = sandbox.module.exports;
  mpv.setConfig({ mpv: {} });

  await mpv.createPlayer({ url: 'http://cdn.example.com/a.mp4' });
  assert.strictEqual(spawned.length, 1, '应起一个 mpv 子进程');
  assert.strictEqual(
    spawned[0].cmd,
    path.join(fakeProcess.resourcesPath, 'resources', 'media', 'mpv.exe'),
    '_findMpvExe 应命中安装态 media 目录',
  );
});

// ---------------------------------------------------------------------------
//  5. 打包配置与 gitignore
// ---------------------------------------------------------------------------

test('B6-media：extraResources 覆盖 _up_/media → resources/media 且排除归档（主包与 internal-beta）', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const entry = (pkg.build.extraResources || []).find((e) => e.from === '_up_/media');
  assert.ok(entry, 'package.json 应配置 _up_/media');
  assert.strictEqual(entry.to, 'resources/media');
  assert.deepStrictEqual(entry.filter, ['**/*', '!*.7z', '!*.zip', '!*.tar.gz'], '复制时应排除下载归档残留');

  const beta = JSON.parse(fs.readFileSync(path.join(ROOT, 'electron-builder.internal-beta.json'), 'utf8'));
  const betaEntry = (beta.extraResources || []).find((e) => e.from === '_up_/media');
  assert.ok(betaEntry, 'internal-beta 需同步投放配置');
  assert.strictEqual(betaEntry.to, 'resources/media');
  assert.deepStrictEqual(betaEntry.filter, ['**/*', '!*.7z', '!*.zip', '!*.tar.gz']);
});

test('B6-media：licenses/media 随包投放且 GPL 全文齐备', () => {
  const expected = ['LICENSE.GPL-3.0.txt', 'LICENSE.GPL-2.0.txt', 'SOURCE.md'];
  for (const name of expected) {
    const p = path.join(ROOT, 'licenses', 'media', name);
    assert.ok(fs.existsSync(p), '缺少许可证文件 ' + name);
    assert.ok(fs.statSync(p).size > 0, name + ' 不应为空');
  }
  const gpl3 = fs.readFileSync(path.join(ROOT, 'licenses', 'media', 'LICENSE.GPL-3.0.txt'), 'utf8');
  const gpl2 = fs.readFileSync(path.join(ROOT, 'licenses', 'media', 'LICENSE.GPL-2.0.txt'), 'utf8');
  assert.match(gpl3, /GNU GENERAL PUBLIC LICENSE\s+Version 3, 29 June 2007/);
  assert.match(gpl3, /END OF TERMS AND CONDITIONS/);
  assert.match(gpl2, /GNU GENERAL PUBLIC LICENSE\s+Version 2, June 1991/);
  assert.match(gpl2, /END OF TERMS AND CONDITIONS/);

  for (const [file, key] of [[path.join(ROOT, 'package.json'), 'build'], [path.join(ROOT, 'electron-builder.internal-beta.json'), null]]) {
    const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
    const list = key ? cfg[key].extraResources : cfg.extraResources;
    const lic = (list || []).find((e) => e.from === 'licenses/media');
    assert.ok(lic, file + ' 应配置 licenses/media 投放');
    assert.strictEqual(lic.to, 'resources/licenses/media');
  }
});

test('B6-media：package.json stellaflixVideo 指向新投放目录', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const mpv = pkg.stellaflixVideo.mpv;
  assert.strictEqual(mpv.ffmpegPath, '_up_/media/ffmpeg.exe');
  assert.strictEqual(mpv.ffprobePath, '_up_/media/ffprobe.exe');
  assert.ok(!mpv.dllPath, '现代静态构建不应保留隐式 dllPath');
});

test('B6-media：.gitignore 忽略投放目录内二进制（README 仍跟踪）', () => {
  const gi = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
  assert.match(gi, /_up_\/media\/\*\.exe/);
  assert.match(gi, /_up_\/media\/\*\.dll/);
});

test('D1-media：fonts.conf/mpv.com 不纳入清单的理由已在 README/SOURCE 明示', () => {
  const m = mediaDist.readManifest();
  const names = m.assets.map((a) => a.fileName);
  for (const f of ['fonts.conf', 'mpv.com']) {
    assert.ok(!names.includes(f), f + ' 属非运行时解析支持文件，不应逐文件列入清单');
  }
  const readme = fs.readFileSync(path.join(ROOT, '_up_', 'media', 'README.md'), 'utf8');
  const source = fs.readFileSync(path.join(ROOT, 'licenses', 'media', 'SOURCE.md'), 'utf8');
  for (const doc of [readme, source]) {
    assert.match(doc, /fonts\.conf/, '应点名 fonts.conf');
    assert.match(doc, /mpv\.com/, '应点名 mpv.com');
    assert.match(doc, /非运行期按名解析/, '应说明不纳入清单的理由');
  }
});

test('D2-media：verifiedAt 由构建脚本当天生成，不写死在 META（对齐 rqbit 口径）', (t) => {
  assert.match(buildScript.todayStamp(), /^\d{4}-\d{2}-\d{2}$/, 'todayStamp 应为本地日期');
  assert.strictEqual(buildScript.todayStamp(new Date(2026, 11, 7)), '2026-12-07', '应补零且用本地时区月日');
  assert.ok(
    !Object.prototype.hasOwnProperty.call(buildScript.META, 'verifiedAt'),
    'META 不应固化 verifiedAt（否则清单无法反映真实生成时点）',
  );
  assert.match(mediaDist.readManifest().verifiedAt, /^\d{4}-\d{2}-\d{2}$/, '入库清单 verifiedAt 应为日期');

  // 仅当本机已投放真实资产时验证「构建产物当天生成」；缺文件则显式 skip（CI 无二进制属预期）
  const staged = path.join(ROOT, '_up_', 'media');
  const required = buildScript.ASSETS.every((m) => fs.existsSync(path.join(staged, m.fileName)));
  if (!required) {
    t.skip('本机未投放媒体资产（_up_/media 缺运行时二进制），跳过构建产物日期断言');
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfv-d2-date-'));
  try {
    // 先取期望值再构建：避免构建跨本地午夜时 todayStamp() 漂移导致假失败（对齐 stream-kernel-dist 写法）
    const expectedStamp = buildScript.todayStamp();
    const { manifest } = buildScript.buildManifest(staged, { manifestPath: path.join(dir, 'manifest.json') });
    assert.strictEqual(manifest.verifiedAt, expectedStamp, '构建产物 verifiedAt 应为生成当天');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
