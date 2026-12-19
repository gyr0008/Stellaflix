'use strict';

/**
 * 六期 B1：TorrServer 分发清单与校验脚本契约测。
 * ----------------------------------------------------------------------------
 * 覆盖：
 *   - torrserver-dist.js：清单读取、SHA256 命中 / 不匹配 / 不可读 / io 注入；
 *   - scripts/build-torrserver-dist.js：官方基准命中 / 不命中拒绝改写、
 *     --accept-mismatch 留审计标记、缺二进制固定码、verifiedAt 构建期生成。
 *
 * 运行：node --test tests/stream-kernel-torrserver-dist.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');
const tsDist = require(path.join(ROOT, 'desktop', 'stream-kernel', 'torrserver-dist.js'));
const buildScript = require(path.join(ROOT, 'scripts', 'build-torrserver-dist.js'));

test('B1-ts-dist：清单元数据与官方基准一致', () => {
  assert.strictEqual(buildScript.META.name, 'torrserver');
  assert.strictEqual(buildScript.META.version, 'MatriX.152');
  assert.strictEqual(buildScript.META.releaseTag, 'MatriX.152');
  assert.strictEqual(buildScript.META.platform, 'win32-x64');
  assert.strictEqual(buildScript.META.license, 'GPL-3.0');
  assert.ok(buildScript.MANIFEST_PATH.endsWith(['desktop', 'stream-kernel', 'torrserver-dist.json'].join(path.sep)));
  assert.match(buildScript.OFFICIAL.sha256, /^[a-f0-9]{64}$/);
  assert.ok(buildScript.OFFICIAL.sizeBytes > 0);
});

test('B1-ts-dist：随包清单存在时锚定官方基准（缺失则跳过，发版必须补齐）', () => {
  let m = null;
  try { m = tsDist.readManifest(); } catch (_) { m = null; }
  if (!m) {
    assert.strictEqual(fs.existsSync(buildScript.MANIFEST_PATH), false,
      '未提交清单时不应读到任何清单；发版前需运行构建脚本补齐');
    return;
  }
  assert.strictEqual(m.sha256, buildScript.OFFICIAL.sha256);
  assert.strictEqual(m.sizeBytes, buildScript.OFFICIAL.sizeBytes);
  assert.strictEqual(m.license, 'GPL-3.0');
});

test('B1-ts-dist：verifyTorrserverCandidate 命中 / 不匹配 / 不可读 / io 注入', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfv-b1-ts-dist-'));
  try {
    const good = path.join(dir, 'good.bin');
    const bad = path.join(dir, 'bad.bin');
    const buf = Buffer.from('torrserver-b1-checksum-fixture');
    fs.writeFileSync(good, buf);
    // 等长篡改：确保命中的是哈希路径而非新增的体积比对（体积用例见下）
    const badBuf = Buffer.from(buf);
    badBuf[0] ^= 0xff;
    fs.writeFileSync(bad, badBuf);
    const expected = crypto.createHash('sha256').update(buf).digest('hex');
    const manifest = { version: 'MatriX.152', sha256: expected, sizeBytes: buf.length };

    const ok = tsDist.verifyTorrserverCandidate(good, manifest);
    assert.strictEqual(ok.ok, true);
    assert.strictEqual(ok.sha256, expected);

    const mismatch = tsDist.verifyTorrserverCandidate(bad, manifest);
    assert.strictEqual(mismatch.ok, false);
    assert.strictEqual(mismatch.code, 'TORRSERVER_CHECKSUM_MISMATCH');

    // 评审返修：体积比对——哈希一致但清单体积不符（构造注入 io）必须失败关闭
    const sizeBad = tsDist.verifyTorrserverCandidate('virtual:///ts.exe', manifest, {
      readFileSync: () => Buffer.concat([buf, Buffer.from('x')]),
      createHash: (alg) => crypto.createHash(alg),
    });
    assert.strictEqual(sizeBad.ok, false);
    assert.strictEqual(sizeBad.code, 'TORRSERVER_SIZE_MISMATCH');
    assert.strictEqual(sizeBad.expectedSize, buf.length);
    assert.strictEqual(sizeBad.actualSize, buf.length + 1);

    const missing = tsDist.verifyTorrserverCandidate(path.join(dir, 'nope.bin'), manifest);
    assert.strictEqual(missing.ok, false);
    assert.strictEqual(missing.code, 'TORRSERVER_UNREADABLE');

    const injected = tsDist.verifyTorrserverCandidate('virtual:///ts.exe', manifest, {
      readFileSync: () => buf,
      createHash: (alg) => crypto.createHash(alg),
    });
    assert.strictEqual(injected.ok, true, '注入 io 应完成哈希');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('B1-ts-dist：构建脚本缺二进制报 TORRSERVER_BINARY_MISSING', () => {
  assert.throws(
    () => buildScript.buildManifest(path.join(os.tmpdir(), 'sfv-b1-ts-definitely-missing.exe')),
    /TORRSERVER_BINARY_MISSING/,
  );
});

test('B1-ts-dist：非官方二进制默认拒绝写入（防循环锚点，不改入库清单）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfv-b1-ts-baseline-'));
  try {
    const fake = path.join(dir, 'TorrServer-windows-amd64.exe');
    fs.writeFileSync(fake, Buffer.from('not-the-official-build'));
    const before = fs.existsSync(buildScript.MANIFEST_PATH)
      ? fs.readFileSync(buildScript.MANIFEST_PATH, 'utf8')
      : null;
    assert.throws(() => buildScript.buildManifest(fake), /TORRSERVER_BINARY_MISMATCH/);
    if (before !== null) {
      assert.strictEqual(fs.readFileSync(buildScript.MANIFEST_PATH, 'utf8'), before);
    }
    const out = path.join(dir, 'manifest.json');
    const { manifest } = buildScript.buildManifest(fake, { acceptMismatch: true, manifestPath: out });
    assert.strictEqual(manifest.officialMismatchAccepted, true);
    assert.strictEqual(manifest.sha256, crypto.createHash('sha256').update(fs.readFileSync(fake)).digest('hex'));
    if (before !== null) {
      assert.strictEqual(fs.readFileSync(buildScript.MANIFEST_PATH, 'utf8'), before, '接受路径也不得改写入库清单');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('B1-ts-dist：verifiedAt 构建期生成（当天日期），不写死', () => {
  const stamp = buildScript.todayStamp();
  assert.match(stamp, /^\d{4}-\d{2}-\d{2}$/);
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  assert.strictEqual(stamp, now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate()));
  assert.strictEqual(buildScript.todayStamp(new Date(2026, 11, 7)), '2026-12-07');
  assert.ok(!('verifiedAt' in buildScript.META), 'META 不应固化日期');
});
