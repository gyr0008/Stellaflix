'use strict';

/**
 * B2：mpv-controller 流式 profile 契约测。
 * ----------------------------------------------------------------------------
 * 覆盖（计划 Batch B2 完成标准「mpv 参数包含/排除项断言」）：
 *   - 固定流式参数表内容（cache / cache-secs / demuxer 预读 / 网络超时）；
 *   - createPlayer(profile:'stream') 的 spawn argv 含流式参数且位于 `--` 之前；
 *   - 本地文件（无 profile）argv 不含流式参数（qBt 回落路径不受影响）；
 *   - 既有 extraArgs 白名单扩容后仍拦截能力型选项（--script 等）；
 *   - evaluateStreamStall 纯函数真值表 + 超时常量取值留档。
 *
 * 手法：vm 载入 mpv-controller 源码 + 假 child_process/net/fs（沿用长城 Batch5 风格）。
 * 运行：node --test tests/mpv-stream-profile.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const ROOT = path.join(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'desktop', 'mpv-controller.js'), 'utf8');

function loadMpv() {
  const spawnCalls = [];
  class FakeProc extends EventEmitter {
    constructor() { super(); this.pid = 4321; this.exitCode = null; this.killed = false; }
    kill() { this.killed = true; }
  }
  function makeSock() {
    const s = new EventEmitter();
    s.setEncoding = () => {}; s.destroy = () => {}; s.write = () => {};
    return s;
  }
  const fakeFs = { existsSync: () => true, unlinkSync: () => {} };
  const fakeNet = { connect: (p, cb) => { const s = makeSock(); if (typeof cb === 'function') setImmediate(cb); return s; } };
  const fakeCp = {
    spawn: (cmd, args) => { spawnCalls.push(args); return new FakeProc(); },
    spawnSync: () => ({ status: 0 }),
  };
  const stubs = {
    child_process: fakeCp, net: fakeNet, fs: fakeFs,
    path: require('node:path'), os: require('node:os'), crypto: require('node:crypto'),
    electron: {},
    './win32-job-object': { assign: () => Promise.resolve({ ok: true }) },
  };
  const sandbox = {
    require: (id) => (Object.prototype.hasOwnProperty.call(stubs, id) ? stubs[id] : {}),
    module: { exports: {} }, exports: {},
    __dirname: path.join(ROOT, 'desktop'),
    console, Buffer, process, setImmediate, setTimeout, clearTimeout,
    Math, Number, String, Object, Array, JSON, Promise, Error, Date, Map, Set, RegExp,
    URL, URLSearchParams,
  };
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox, { filename: 'mpv-controller.js' });
  const mpv = sandbox.module.exports;
  mpv.setConfig({ mpv: { enableLogging: false } });
  return { mpv, spawnCalls };
}

const terminatorIndex = (args) => (args || []).indexOf('--');

test('B2-mpv：流式参数表为固定表，含 cache/预读/网络超时，不含能力型选项', () => {
  const { mpv } = loadMpv();
  const args = mpv.buildStreamingArgs();
  assert.ok(args.includes('--cache=yes'), '应显式打开 cache');
  assert.ok(args.some((a) => a.startsWith('--cache-secs=')), '应有 cache-secs');
  assert.ok(args.includes('--demuxer-readahead-secs=30'), '预读应放大到 30s');
  assert.ok(args.includes('--demuxer-max-bytes=256MiB'), '磁盘缓存上限 256MiB');
  assert.ok(args.includes('--network-timeout=30'), 'lavf 网络超时 30s');
  for (const dangerous of ['--script=evil.lua', '--input-ipc-server=/x', '--wid=1']) {
    assert.strictEqual(args.indexOf(dangerous), -1, '不得含能力型参数：' + dangerous);
  }
});

test('B2-mpv：参数表冻结——调用方改动返回副本不影响常量', () => {
  const { mpv } = loadMpv();
  const copy = mpv.buildStreamingArgs();
  copy.push('--hacked=1');
  assert.strictEqual(mpv.MPV_STREAMING_ARGS.indexOf('--hacked=1'), -1);
});

test('B2-mpv：profile=stream 的 argv 含流式参数且全部位于 `--` 终止符之前', async () => {
  const { mpv, spawnCalls } = loadMpv();
  await mpv.createPlayer({ url: 'http://127.0.0.1:9/torrents/1/stream/0', profile: 'stream' });
  const args = spawnCalls[spawnCalls.length - 1];
  const ti = terminatorIndex(args);
  assert.ok(ti >= 0, '应有 -- 终止符');
  for (const flag of mpv.buildStreamingArgs()) {
    const i = args.indexOf(flag);
    assert.ok(i >= 0 && i < ti, '流式参数应在 -- 之前：' + flag);
  }
  assert.strictEqual(args[ti + 1], 'http://127.0.0.1:9/torrents/1/stream/0');
});

test('B2-mpv：本地文件（无 profile）不注入流式参数——qBt 回落路径行为不变', async () => {
  const { mpv, spawnCalls } = loadMpv();
  await mpv.createPlayer({ url: 'D:/dl/a.mkv' });
  const args = spawnCalls[spawnCalls.length - 1];
  for (const flag of mpv.buildStreamingArgs()) {
    // demuxer-max-bytes/readahead-secs 本地链路有默认值，但不应是流式档位的取值
    if (flag === '--demuxer-max-bytes=256MiB' || flag === '--demuxer-readahead-secs=30'
      || flag === '--cache=yes' || flag === '--network-timeout=30' || flag.indexOf('--cache-secs=') === 0) {
      assert.strictEqual(args.indexOf(flag), -1, '本地链路不得出现流式参数：' + flag);
    }
  }
});

test('B2-mpv：extraArgs 白名单扩容——cache/cache-secs/network-timeout 放行，能力型仍拦截', async () => {
  const { mpv, spawnCalls } = loadMpv();
  const legit = ['--cache=no', '--cache-secs=10', '--network-timeout=5'];
  const dangerous = ['--script=evil.lua', '--input-ipc-server=/x', '--script-opts=a=b'];
  await mpv.createPlayer({ url: 'http://cdn/a.mp4', extraArgs: [...legit, ...dangerous] });
  const args = spawnCalls[spawnCalls.length - 1];
  for (const l of legit) assert.ok(args.indexOf(l) >= 0, '合法参数须保留：' + l);
  for (const d of dangerous) assert.strictEqual(args.indexOf(d), -1, '危险参数须拦截：' + d);
});

test('B2-mpv：evaluateStreamStall 真值表 + 超时常量留档', () => {
  const { mpv } = loadMpv();
  assert.strictEqual(mpv.evaluateStreamStall(null), true);
  assert.strictEqual(mpv.evaluateStreamStall({}), true);
  assert.strictEqual(mpv.evaluateStreamStall({ duration: 0, timePos: 0, progressBytes: 0 }), true);
  assert.strictEqual(mpv.evaluateStreamStall({ duration: 12, timePos: 0, progressBytes: 0 }), false, 'duration>0 即在动');
  assert.strictEqual(mpv.evaluateStreamStall({ duration: 0, timePos: 1.5, progressBytes: 0 }), false, 'time-pos>0 即在动');
  assert.strictEqual(mpv.evaluateStreamStall({ duration: 0, timePos: 0, progressBytes: 4096 }), false, '已有下载字节即在动');
  // §3.7 默认值：metadata 60s / stall 90s
  assert.strictEqual(mpv.MPV_STREAM_PROFILE.metadataTimeoutMs, 60000);
  assert.strictEqual(mpv.MPV_STREAM_PROFILE.stallTimeoutMs, 90000);
});

test('B2-mpv：流式 argv/meta 剥离 userinfo——凭据绝不进进程命令行', async () => {
  const { mpv, spawnCalls } = loadMpv();
  await mpv.createPlayer({ url: 'http://user:pw@127.0.0.1:9/torrents/1/stream/0', profile: 'stream' });
  const args = spawnCalls[spawnCalls.length - 1];
  const ti = terminatorIndex(args);
  assert.strictEqual(args[ti + 1], 'http://127.0.0.1:9/torrents/1/stream/0');
  assert.strictEqual(args.join(' ').indexOf('user:pw'), -1, 'argv 不得含凭据');
  const rows = mpv.listPlayers();
  assert.strictEqual(rows[0].url, 'http://127.0.0.1:9/torrents/1/stream/0');
});

test('B2-mpv：listPlayers/redactUrl 脱敏（防御性，正常链路已无 userinfo）', async () => {
  const { mpv } = loadMpv();
  assert.strictEqual(mpv.redactUrl('http://a:b@h/x'), 'http://h/x');
  assert.strictEqual(mpv.redactUrl('http://h/x'), 'http://h/x');
  assert.strictEqual(mpv.redactUrl(null), null);
  await mpv.createPlayer({ url: 'http://u:p@h/y.mp4' }); // 非流式源不改写（由上游保证）
  assert.strictEqual(mpv.listPlayers()[0].url, 'http://h/y.mp4');
});

test('B2-mpv：白名单放行 --http-header-fields（认证头注入键），能力型仍拦截', async () => {
  const { mpv, spawnCalls } = loadMpv();
  await mpv.createPlayer({
    url: 'http://127.0.0.1:9/torrents/1/stream/0',
    extraArgs: ['--http-header-fields=Authorization: Basic dGVzdA==', '--script=evil.lua'],
  });
  const args = spawnCalls[spawnCalls.length - 1];
  assert.ok(args.indexOf('--http-header-fields=Authorization: Basic dGVzdA==') >= 0);
  assert.strictEqual(args.indexOf('--script=evil.lua'), -1);
});
