'use strict';

/**
 * 六期 B2：TorrServer 路由决策扩展与设置默认值契约测。
 * ----------------------------------------------------------------------------
 * 覆盖（计划 Batch B2）：
 *   - route：defaultKernel × mode × 种子类型（v1/v2/hybrid）× 文件数 的决策矩阵，
 *     含非法值兜底；B2 实测结论落码——torrserver 放行 hybrid、纯 v2 回落 qBt；
 *   - settings-store：新增 TorrServer 键白名单归一、默认值、旧覆盖层迁移兼容；
 *   - video-config：缺省 defaultKernel=torrserver / mode=on，非法内核兜底；
 *   - btih：magnetKind / isV2OnlyMagnet / isHybridMagnet 判别。
 *
 * 运行：node --test tests/stream-kernel-b2-route-settings.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const route = require('../desktop/stream-kernel/route');
const btih = require('../desktop/stream-kernel/btih');
const settingsStore = require('../desktop/stream-kernel/settings-store');
const videoConfig = require('../desktop/video-config');

const V1 = 'magnet:?xt=urn:btih:43519d14444904f6015e1a0d92018068fb0a49fa&tr=https%3A%2F%2Fa%2Fannounce';
const V2_ONLY = 'magnet:?xt=urn:btmh:1220caf1e1c30e81cb361b9ee167c4aa64228a7fa9f6105232b28ad099f3a302e&dn=v2';
// anacrolix/torrent 官方 hybrid 测试种（B2 实测三关通过）
const HYBRID = 'magnet:?xt=urn:btih:631a31dd0a46257d5078c0dee4e66e26f73e42ac'
  + '&xt=urn:btmh:1220d8dd32ac93357c368556af3ac1d95c9d76bd0dff6fa9833ecdac3d53134efabb&dn=hybrid';

const norm = (v) => JSON.parse(JSON.stringify(v));

// ===========================================================================
//  一、btih 种子类型判别
// ===========================================================================

test('B2-btih：magnetKind 区分 v1 / v2 / hybrid / unknown', () => {
  assert.equal(btih.magnetKind(V1), 'v1');
  assert.equal(btih.magnetKind(V2_ONLY), 'v2');
  assert.equal(btih.magnetKind(HYBRID), 'hybrid');
  assert.equal(btih.magnetKind(''), 'unknown');
  assert.equal(btih.magnetKind(null), 'unknown');
  assert.equal(btih.isV2OnlyMagnet(V2_ONLY), true);
  assert.equal(btih.isV2OnlyMagnet(HYBRID), false);
  assert.equal(btih.isHybridMagnet(HYBRID), true);
  assert.equal(btih.isHybridMagnet(V2_ONLY), false);
  // 既有语义保持：isV2Magnet 对 v2/hybrid 均为真
  assert.equal(btih.isV2Magnet(V2_ONLY), true);
  assert.equal(btih.isV2Magnet(HYBRID), true);
  assert.equal(btih.isV2Magnet(V1), false);
});

// ===========================================================================
//  二、route 决策矩阵（含 B2 实测结论）
// ===========================================================================

test('B2-route：normalizeKernel 白名单归一（缺省/非法 → torrserver）', () => {
  assert.equal(route.normalizeKernel(undefined), 'torrserver');
  assert.equal(route.normalizeKernel(''), 'torrserver');
  assert.equal(route.normalizeKernel('yolo'), 'torrserver');
  assert.equal(route.normalizeKernel('rqbit'), 'rqbit');
  assert.equal(route.normalizeKernel('qbt'), 'qbt');
  assert.equal(route.DEFAULT_KERNEL, 'torrserver');
  assert.deepEqual([...route.KERNELS], ['torrserver', 'rqbit', 'qbt']);
});

test('B2-route：torrserver 放行 hybrid（实测三关通过），纯 v2 回落 qBt', () => {
  const h = route.resolveStreamRoute({ magnet: HYBRID, mode: 'on', defaultKernel: 'torrserver' });
  assert.deepEqual(norm(h), {
    mode: 'on', defaultKernel: 'torrserver', kernel: 'torrserver', decision: 'kernel', reason: 'OK',
  });
  const v = route.resolveStreamRoute({ magnet: V2_ONLY, mode: 'on', defaultKernel: 'torrserver' });
  assert.deepEqual(norm(v), {
    mode: 'on', defaultKernel: 'torrserver', kernel: null, decision: 'qbt', reason: 'V2_UNSUPPORTED',
  });
});

test('B2-route：rqbit 对 v2/hybrid 均不支持；qbt 内核恒 qBt', () => {
  for (const m of [V2_ONLY, HYBRID]) {
    const r = route.resolveStreamRoute({ magnet: m, mode: 'on', defaultKernel: 'rqbit' });
    assert.equal(r.decision, 'qbt', m.slice(0, 24));
    assert.equal(r.reason, 'V2_UNSUPPORTED');
    assert.equal(r.kernel, null);
  }
  const q = route.resolveStreamRoute({ magnet: V1, mode: 'on', defaultKernel: 'qbt' });
  assert.deepEqual(norm(q), {
    mode: 'on', defaultKernel: 'qbt', kernel: 'qbt', decision: 'qbt', reason: 'KERNEL_QBT',
  });
});

test('B2-route：kernel × mode × 文件数 × 种子类型矩阵', () => {
  const cases = [
    // [defaultKernel, mode, magnet, fileCount, decision, reason]
    ['torrserver', 'on', V1, undefined, 'kernel', 'OK'],
    ['torrserver', 'on', V1, 1, 'kernel', 'OK'],
    ['torrserver', 'on', V1, 9, 'kernel', 'OK'],
    ['torrserver', 'gray', V1, 1, 'kernel', 'OK'],
    ['torrserver', 'gray', V1, 2, 'qbt', 'GRAY_MULTI_FILE'],
    ['torrserver', 'off', V1, 1, 'qbt', 'MODE_OFF'],
    ['torrserver', 'on', HYBRID, 1, 'kernel', 'OK'],
    ['torrserver', 'on', V2_ONLY, 1, 'qbt', 'V2_UNSUPPORTED'],
    ['rqbit', 'on', V1, 1, 'kernel', 'OK'],
    ['rqbit', 'on', HYBRID, 1, 'qbt', 'V2_UNSUPPORTED'],
    ['rqbit', 'on', V2_ONLY, 1, 'qbt', 'V2_UNSUPPORTED'],
    ['qbt', 'on', V1, 1, 'qbt', 'KERNEL_QBT'],
    ['qbt', 'gray', V1, 1, 'qbt', 'KERNEL_QBT'],
    ['qbt', 'off', V1, 1, 'qbt', 'MODE_OFF'], // mode=off 优先于 KERNEL_QBT
  ];
  for (const c of cases) {
    const input = { magnet: c[2], mode: c[1], defaultKernel: c[0] };
    if (c[3] !== undefined) input.fileCount = c[3];
    const r = norm(route.resolveStreamRoute(input));
    assert.equal(r.defaultKernel, c[0], 'kernel 归一 ' + JSON.stringify(c));
    assert.equal(r.decision, c[4], 'decision ' + JSON.stringify(c));
    assert.equal(r.reason, c[5], 'reason ' + JSON.stringify(c));
    const expKernel = c[5] === 'MODE_OFF'
      ? null
      : (c[4] === 'kernel' ? c[0] : (c[0] === 'qbt' ? 'qbt' : null));
    assert.equal(r.kernel, expKernel);
  }
});

test('B2-route：非法 mode/kernel 兜底到安全值并注释口径', () => {
  const badMode = route.resolveStreamRoute({ magnet: V1, mode: 'hacked', defaultKernel: 'torrserver' });
  assert.equal(badMode.mode, 'off');
  assert.equal(badMode.decision, 'qbt');
  const badKernel = route.resolveStreamRoute({ magnet: V1, mode: 'on', defaultKernel: 'hacked' });
  assert.equal(badKernel.defaultKernel, 'torrserver');
  assert.equal(badKernel.decision, 'kernel');
  assert.equal(badKernel.kernel, 'torrserver');
});

test('B2-route：FALLBACK_ERRORS 与 isFallbackError 保持可用', () => {
  assert.equal(route.isFallbackError('STREAM_UNSUPPORTED_V2'), true);
  assert.equal(route.isFallbackError('STREAM_DISABLED'), true);
  assert.equal(route.isFallbackError('NOPE'), false);
});

// ===========================================================================
//  三、settings-store：默认值 / 新键白名单 / 迁移兼容
// ===========================================================================

test('B2-settings：DEFAULT_STREAM_KERNEL 缺省 on + torrserver + TorrServer 键', () => {
  const d = settingsStore.DEFAULT_STREAM_KERNEL;
  assert.equal(d.mode, 'on');
  assert.equal(d.defaultKernel, 'torrserver');
  assert.equal(d.port, 0);
  assert.equal(d.cacheSizeBytes, 64 * 1024 * 1024);
  assert.equal(d.disableUpload, true);
  assert.equal(d.listenIp, '127.0.0.1');
  assert.ok(settingsStore.KERNELS.has('torrserver'));
});

test('B2-settings：新键只收白名单与合法类型（布尔/范围/正数）', () => {
  const out = settingsStore.normalizeOverrides({
    defaultKernel: 'rqbit',
    port: 45678,
    cacheSizeBytes: 128 * 1024 * 1024,
    disableUpload: false,
    listenIp: ' 0.0.0.0 ',
  });
  assert.equal(out.defaultKernel, 'rqbit');
  assert.equal(out.port, 45678);
  assert.equal(out.cacheSizeBytes, 128 * 1024 * 1024);
  assert.equal(out.disableUpload, false);
  assert.equal(out.listenIp, '0.0.0.0');

  const bad = settingsStore.normalizeOverrides({
    defaultKernel: 'yolo', port: -1, cacheSizeBytes: 0, disableUpload: 'false', listenIp: '   ',
  });
  assert.equal('defaultKernel' in bad, false, '非法内核丢弃');
  assert.equal('port' in bad, false, '负端口丢弃');
  assert.equal('cacheSizeBytes' in bad, false, '非正缓存丢弃');
  assert.equal('disableUpload' in bad, false, '字符串不得隐式强转');
  assert.equal('listenIp' in bad, false, '空白监听地址丢弃');
  assert.equal('port' in settingsStore.normalizeOverrides({ port: 65536 }), false);
  assert.equal(settingsStore.normalizeOverrides({ port: 0 }).port, 0, '0=随机合法');
});

test('B2-settings：旧覆盖层迁移——旧信封只带回旧键，其余由 video-config 默认补齐', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfv-b2-mig-'));
  try {
    const file = path.join(dir, settingsStore.SETTINGS_FILE_NAME);
    // 旧版本用户覆盖层：只有 mode/executable/maxCacheBytes
    fs.writeFileSync(file, JSON.stringify({
      version: 1,
      overrides: { mode: 'gray', executable: 'C:\\old\\rqbit.exe', maxCacheBytes: 2048 },
    }), 'utf8');
    const ov = settingsStore.readOverrides(file);
    assert.equal(ov.mode, 'gray');
    assert.equal(ov.executable, 'C:\\old\\rqbit.exe');
    assert.equal(ov.maxCacheBytes, 2048);
    assert.equal('defaultKernel' in ov, false, '旧文件不含新键，不伪造用户意图');

    // 裸覆盖对象（无信封）同样可读
    fs.writeFileSync(file, JSON.stringify({ mode: 'off' }), 'utf8');
    assert.deepEqual(settingsStore.readOverrides(file), { mode: 'off' });

    // 损坏文件仍回空，不抛
    fs.writeFileSync(file, '{ bad json', 'utf8');
    assert.deepEqual(settingsStore.readOverrides(file), {});
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('B2-settings：显式 legacy defaultKernel=rqbit 覆盖层被保留（迁移不篡改用户选择）', () => {
  const out = settingsStore.normalizeOverrides({ defaultKernel: 'rqbit' });
  assert.equal(out.defaultKernel, 'rqbit');
});

// ===========================================================================
//  四、video-config：缺省与兜底
// ===========================================================================

test('B2-config：init 缺省 mode=on + defaultKernel=torrserver + TorrServer 键', () => {
  const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'sfv-b2-vc-'));
  try {
    videoConfig.init({ appData, exeDir: path.join(appData, 'exe') });
    const sk = videoConfig.get().streamKernel;
    assert.equal(sk.mode, 'on');
    assert.equal(sk.defaultKernel, 'torrserver');
    assert.equal(sk.port, 0);
    assert.equal(sk.cacheSizeBytes, 64 * 1024 * 1024);
    assert.equal(sk.disableUpload, true);
    assert.equal(sk.listenIp, '127.0.0.1');
    assert.equal(sk.maxCacheBytes, 10737418240);

    // 运行期覆盖：合法新键生效
    videoConfig.applyStreamKernelOverrides({
      defaultKernel: 'rqbit', port: 45678, cacheSizeBytes: 1024 * 1024,
      disableUpload: false, listenIp: '0.0.0.0',
    });
    const sk2 = videoConfig.get().streamKernel;
    assert.equal(sk2.defaultKernel, 'rqbit');
    assert.equal(sk2.port, 45678);
    assert.equal(sk2.cacheSizeBytes, 1024 * 1024);
    assert.equal(sk2.disableUpload, false);
    assert.equal(sk2.listenIp, '0.0.0.0');

    // 非法内核被白名单归一丢弃，既有合法值不被改写（与 mode 同口径）
    videoConfig.applyStreamKernelOverrides({ defaultKernel: 'hacked' });
    assert.equal(videoConfig.get().streamKernel.defaultKernel, 'rqbit');
    // 非法 mode 不改值（白名单归一丢弃）
    videoConfig.applyStreamKernelOverrides({ mode: 'hacked' });
    assert.equal(videoConfig.get().streamKernel.mode, 'on');
  } finally {
    fs.rmSync(appData, { recursive: true, force: true });
    delete require.cache[require.resolve('../desktop/video-config')];
  }
});
