'use strict';
// Folia 静态面与打包白名单守卫（移植计划 Task 8）。
//
// 端口纪律：本文件只允许占用测试自带的 3999（HOST=127.0.0.1），起→测→杀都在同一进程内完成。
// 3000 是产品默认端口（历史数据丢失根因），测试绝不触碰；也不做“复用已运行实例”的兜底。
// 测试尾部会断言子进程已 exit 且 fetch 3999 失败，证明端口随子进程释放。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const { spawnQaServer, killQaServer, PORT, ORIGIN, listenOwnerPid } = require('./helpers/qa-server');

const ROOT = path.join(__dirname, '..');

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

// 一次性诱饵：只在该测试体内活着，finally 必关。
function listenDecoy() {
  const sock = require('node:net');
  const server = sock.createServer((conn) => {
    conn.on('error', () => {});
    conn.on('data', () => {
      const body = 'FOREIGN-INSTANCE\n';
      conn.write('HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: '
        + Buffer.byteLength(body) + '\r\nConnection: close\r\n\r\n' + body);
      conn.end();
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(Number(PORT), '127.0.0.1', () => resolve(server));
  });
}
const closeDecoy = (server) => new Promise((resolve) => server.close(resolve));

test('MA-1 身份闸：3999 被陌生实例占着时 spawnQaServer 必须直接报错，绝不把「有人应答」当成「我的实例起来了」', async () => {
  // 评审探针 p5 的常驻版。旧实现（轮询到任意 200 即就绪）65ms 就会对陌生服务报 ready，
  // 后续测试流量全打到别人身上 —— 头注释那句「绝不连上已有实例」当时并不成立。
  const decoy = await listenDecoy().catch((err) => {
    throw new Error('诱饵起不来，3999 已被本机某个陌生进程占用（先把端口腾出来再测）：' + err.message);
  });
  try {
    await assert.rejects(spawnQaServer(), (err) => {
      assert.match(err.message, /3999/, '错误里必须点明是哪个端口');
      assert.match(err.message, /占用|被占/, '必须是「端口被占」这一类前置拒绝，不是「启动即退出」或超时');
      return true;
    }, '陌生实例在场时工装必须拒起，而不是把它的 200 当成就绪');
  } finally {
    await closeDecoy(decoy);
  }
});

test('MA-1 端口持有者自证走真实解析层：本进程监听 3999 时 listenOwnerPid() 认出的就是自己', async () => {
  // 身份闸的地基（desktop/port-lock.js 的 netstat 纯解析层）。这条测不出来说明
  // spawnQaServer 的「PID === child.pid」那一步在这台机器上是空转。
  const own = net.createServer();
  await new Promise((resolve, reject) => {
    own.once('error', reject);
    own.listen(Number(PORT), '127.0.0.1', resolve);
  });
  try {
    const owner = await listenOwnerPid();
    assert.equal(owner, String(process.pid), 'netstat 取到的监听者 PID 必须就是本进程');
  } finally {
    await new Promise((resolve) => own.close(resolve));
  }
});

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
