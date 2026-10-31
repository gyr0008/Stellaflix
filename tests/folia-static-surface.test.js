'use strict';
// Folia 静态面与打包白名单守卫（移植计划 Task 8）。
//
// 端口纪律：本文件只允许占用测试自带的 3999（HOST=127.0.0.1），起→测→杀都在同一进程内完成。
// 3000 是产品默认端口（历史数据丢失根因），测试绝不触碰；也不做“复用已运行实例”的兜底。
// 测试尾部会断言子进程已 exit 且 fetch 3999 失败，证明端口随子进程释放。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { spawnQaServer, killQaServer } = require('./helpers/qa-server');

const ROOT = path.join(__dirname, '..');

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

test('/vendor/folia/index.html 在隔离端口可取且 no-store', async () => {
  const { child, origin } = await spawnQaServer();
  try {
    const res = await fetch(origin + '/vendor/folia/index.html');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('cache-control') || '', /no-store/);
    const html = await res.text();
    assert.match(html, /<title>Folia 本地播放器 · Stellaflix<\/title>/);
    assert.match(html, /name="stellaflix-surface" content="folia-local-player"/);
  } finally {
    await killQaServer(child);
    assert.ok(
      child.exitCode !== null || child.signalCode !== null,
      'QA server 子进程必须已退出，不能留残留 node',
    );
  }
  // 子进程 exit 后端口必须不可连：这是“测试自起自灭、不占 3000/不留 3999”的自证。
  await assert.rejects(
    fetch(origin + '/'),
    '3999 端口必须随 QA server 子进程退出而释放',
  );
});

test('打包白名单覆盖 vendor 产物（build.files 含 public/**/*）', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.ok(
    pkg.build.files.includes('public/**/*'),
    'build.files 必须含 public/**/*，否则 vendor 产物不进安装包（历史坑：白名单漏新根文件）',
  );
  assert.ok(
    !pkg.build.files.some((f) => String(f).includes('vendor/folia') && String(f).startsWith('!')),
    '不得存在把 vendor/folia 排除掉的 negation 条目',
  );
});

test('许可三件随包且未被改名', () => {
  for (const f of ['LICENSE', 'THIRD-PARTY-LICENSES.txt', 'MINERADIO-UPSTREAM.json', 'local-player-build.json']) {
    assert.ok(fs.existsSync(path.join(ROOT, 'public', 'vendor', 'folia', f)), f + ' 缺失');
  }
  const upstream = JSON.parse(read('public/vendor/folia/MINERADIO-UPSTREAM.json'));
  assert.equal(upstream.license, 'AGPL-3.0');
  assert.equal(upstream.version, '0.7.16');
});
