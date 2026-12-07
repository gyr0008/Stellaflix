'use strict';
/**
 * tests/quality-probe-service.test.js — 质量探测服务契约测（方向 A · Batch A2）
 * ----------------------------------------------------------------------------
 * 覆盖计划 Batch A2 完成标准：
 *   1. probe-service 缓存命中 / 成功 TTL 过期 / 失败负缓存 / 负缓存过期 / 损坏重建；
 *   2. key 归一（trim、sha256 前 16 位）；
 *   3. 并发复用 ffprobe 既有限流（≤3）与同 input inflight 去重，不另起闸门；
 *   4. 日志只含脱敏摘要（完整 URL / query / 凭据不得出现）；
 *   5. ffprobe 缺失时返回固定错误码且零 spawn（不静默降级）；
 *   6. ffprobe.probeFast(fast=true) 实际下发 -probesize/-analyzeduration。
 *
 * 手法：node:test + node:vm 载入真实源码 + 假 child_process.spawn（真实限流链路）。
 * 运行：node --test tests/quality-probe-service.test.js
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
const DESKTOP_DIR = path.join(ROOT, 'desktop');
const FFPROBE_SRC = path.join(DESKTOP_DIR, 'ffprobe.js');
const SERVICE_SRC = path.join(DESKTOP_DIR, 'quality', 'probe-service.js');
const VIDEO_CONFIG = require(path.join(DESKTOP_DIR, 'video-config.js'));

// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------

const SAMPLE_RAW = {
  format: { duration: '120.5', size: '1048576', bit_rate: '8000000', format_name: 'matroska,webm' },
  streams: [
    {
      index: 0, codec_type: 'video', codec_name: 'hevc', width: 2560, height: 1440,
      bit_rate: '7000000', r_frame_rate: '24000/1001', color_space: 'bt709',
      color_transfer: 'smpte2084', color_primaries: 'bt709', profile: 'Main 10',
    },
    { index: 1, codec_type: 'audio', codec_name: 'aac', bit_rate: '128000', language: 'chi' },
  ],
};

function mkTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sfv-a2-'));
}

/** 造一个「存在」的伪 ffprobe 可执行文件，供路径解析判定通过 */
function mkFakeFfprobeExe(dir) {
  const p = path.join(dir, 'ffprobe.exe');
  fs.writeFileSync(p, 'dummy', 'utf8');
  return p;
}

// ---------------------------------------------------------------------------
// harness：真实 ffprobe.js（vm + 假 spawn），保留其限流/去重语义
// ---------------------------------------------------------------------------

function loadFfprobeWithSpawn(spawnFn) {
  const src = fs.readFileSync(FFPROBE_SRC, 'utf8');
  const sandbox = {
    require: (id) => {
      if (id === 'child_process') return { spawn: spawnFn, spawnSync: () => ({}) };
      if (id === 'fs') return fs;
      if (id === 'path') return path;
      return {};
    },
    module: { exports: {} },
    __dirname: DESKTOP_DIR,
    console,
    process,
    setTimeout,
    clearTimeout,
  };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: 'ffprobe.js' });
  return sandbox.module.exports;
}

/**
 * 假 spawn：记录并发/调用，按 behavior(input, seq) 决定成功/失败。
 * behavior 返回 { code, stderr, throw, code(err.code), raw, delayMs }。
 */
function makeSpawn(behavior) {
  const state = { active: 0, maxActive: 0, calls: [] };
  const fn = function (exe, args) {
    const input = args[args.length - 1];
    state.calls.push({ exe, args: args.slice(), input });
    state.active += 1;
    state.maxActive = Math.max(state.maxActive, state.active);
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stdout.setEncoding = () => {};
    child.stderr = new EventEmitter();
    child.stderr.setEncoding = () => {};
    child.pid = 1000 + state.calls.length;
    child.kill = () => {};
    const b = behavior(input, state.calls.length) || {};
    const delay = b.delayMs == null ? 8 : b.delayMs;
    setTimeout(() => {
      state.active -= 1;
      if (b.throw) {
        const e = new Error(b.throw);
        if (b.errCode) e.code = b.errCode;
        child.emit('error', e);
        return;
      }
      if (b.stderr) child.stderr.emit('data', b.stderr);
      if (b.stdout !== undefined) child.stdout.emit('data', b.stdout);
      else child.stdout.emit('data', JSON.stringify(b.raw || SAMPLE_RAW));
      child.emit('exit', b.code == null ? 0 : b.code);
    }, delay);
    return child;
  };
  return { state, fn };
}

/** harness：真实 probe-service（vm），内部挂真实 ffprobe（独立 vm） */
function loadService(spawnFn, cfg) {
  const ffprobeApi = loadFfprobeWithSpawn(spawnFn);
  const src = fs.readFileSync(SERVICE_SRC, 'utf8');
  const sandbox = {
    require: (id) => {
      if (id === '../ffprobe') return ffprobeApi;
      if (id === '../video-config') return VIDEO_CONFIG;
      if (id === 'fs') return fs;
      if (id === 'path') return path;
      if (id === 'crypto') return crypto;
      return {};
    },
    module: { exports: {} },
    __dirname: path.join(DESKTOP_DIR, 'quality'),
    console,
    process,
    setTimeout,
    clearTimeout,
    URL,
    URLSearchParams,
  };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: 'probe-service.js' });
  const svc = sandbox.module.exports;
  if (cfg) svc.setConfig(cfg);
  return svc;
}

function makeCfg(tmpDir, extraProbe) {
  const probe = Object.assign({
    enabled: true,
    ffprobePath: mkFakeFfprobeExe(tmpDir),
    timeoutMs: 5000,
    cacheEnabled: true,
  }, extraProbe || {});
  return {
    appData: tmpDir,
    mediaLibrary: { rootDir: path.join(tmpDir, 'StellaMedia') },
    mpv: {},
    quality: { probe },
  };
}

function cacheFileOf(tmpDir) {
  return path.join(tmpDir, 'StellaMedia', 'quality-probe-cache.json');
}

function writeCache(tmpDir, obj) {
  const f = cacheFileOf(tmpDir);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(obj));
  return f;
}

// ---------------------------------------------------------------------------
// 1) 基本探测 + 证据归一
// ---------------------------------------------------------------------------

test('A2：探测成功返回 ProbeEvidence，字段口径对齐 spec §4.1', async () => {
  const dir = mkTmpDir();
  try {
    const spawn = makeSpawn(() => ({}));
    const svc = loadService(spawn.fn, makeCfg(dir));
    const r = await svc.probe('https://cdn.example.com/movie.mp4');
    assert.strictEqual(r.ok, true, '应探测成功');
    assert.strictEqual(r.data.source, 'probe');
    const ev = r.data.evidence;
    assert.strictEqual(ev.width, 2560);
    assert.strictEqual(ev.height, 1440);
    assert.strictEqual(ev.bitRate, 7000000, '取流级 bit_rate');
    assert.strictEqual(ev.codec, 'hevc');
    assert.strictEqual(ev.colorTransfer, 'smpte2084');
    assert.strictEqual(ev.formatName, 'matroska,webm');
    assert.strictEqual(ev.durationSec, 120.5);
    assert.strictEqual(ev.dolbyVisionProfile, null);
    assert.strictEqual(spawn.state.calls.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('A2：quality.probe.enabled=false 直接返回 PROBE_DISABLED，零 spawn', async () => {
  const dir = mkTmpDir();
  try {
    const spawn = makeSpawn(() => ({}));
    const svc = loadService(spawn.fn, makeCfg(dir, { enabled: false }));
    const r = await svc.probe('https://cdn.example.com/a.mp4');
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.error.code, 'PROBE_DISABLED');
    assert.strictEqual(spawn.state.calls.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('A2：探测走 probeFast(fast=true)，实际下发 -probesize/-analyzeduration', async () => {
  const dir = mkTmpDir();
  try {
    const spawn = makeSpawn(() => ({}));
    const svc = loadService(spawn.fn, makeCfg(dir));
    const r = await svc.probe('https://cdn.example.com/fast-consume.mp4');
    assert.strictEqual(r.ok, true);
    const args = spawn.state.calls[0].args;
    assert.ok(args.includes('-probesize') && args.includes('3M'), '服务应注入 -probesize 3M');
    assert.ok(args.includes('-analyzeduration') && args.includes('2M'), '服务应注入 -analyzeduration 2M');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('A2：输入 trim 归一——key 与实际下发的 input 一致', async () => {
  const dir = mkTmpDir();
  try {
    const spawn = makeSpawn(() => ({}));
    const svc = loadService(spawn.fn, makeCfg(dir));
    const padded = '   https://cdn.example.com/trim.mp4   ';
    const r = await svc.probe(padded);
    assert.strictEqual(r.ok, true);
    assert.strictEqual(spawn.state.calls[0].input, 'https://cdn.example.com/trim.mp4', '实际探测 input 应为 trim 后值');
    // 再探一次无空白版本：应命中同一缓存（零新增 spawn）
    const again = await svc.probe('https://cdn.example.com/trim.mp4');
    assert.strictEqual(again.ok, true);
    assert.strictEqual(again.data.source, 'cache');
    assert.strictEqual(spawn.state.calls.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('A2：拒绝空输入与 '-' 开头输入（防 ffprobe 选项注入），零 spawn', async () => {
  const dir = mkTmpDir();
  try {
    const spawn = makeSpawn(() => ({}));
    const svc = loadService(spawn.fn, makeCfg(dir));
    for (const bad of ['', '   ', '-probesize', '--hide-banner']) {
      const r = await svc.probe(bad);
      assert.strictEqual(r.ok, false, JSON.stringify(bad));
      assert.strictEqual(r.error.code, 'PROBE_INVALID_INPUT', JSON.stringify(bad));
    }
    assert.strictEqual(spawn.state.calls.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 2) 缓存：命中 / TTL / 负缓存 / 重建
// ---------------------------------------------------------------------------

test('A2：缓存命中不再 spawn，source=cache', async () => {
  const dir = mkTmpDir();
  try {
    const url = 'https://cdn.example.com/cached.mp4';
    const key = loadService(() => { throw new Error('不应被调用'); }, makeCfg(dir)).cacheKey(url);
    writeCache(dir, {
      version: 1,
      entries: { [key]: { ok: true, evidence: { width: 1920, height: 1080 }, probedAt: Date.now() } },
    });
    const spawn = makeSpawn(() => ({}));
    const svc = loadService(spawn.fn, makeCfg(dir));
    const r = await svc.probe(url);
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.data.source, 'cache');
    assert.deepStrictEqual({ width: r.data.evidence.width, height: r.data.evidence.height }, { width: 1920, height: 1080 });
    assert.strictEqual(spawn.state.calls.length, 0, '命中缓存不得触发探测');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('A2：成功条目超过 7 天 TTL 即过期，需重新探测', async () => {
  const dir = mkTmpDir();
  try {
    const url = 'https://cdn.example.com/stale.mp4';
    const probe = makeCfg(dir);
    const key = loadService(() => {}, probe).cacheKey(url);
    writeCache(dir, {
      version: 1,
      entries: {
        [key]: { ok: true, evidence: { width: 640, height: 480 }, probedAt: Date.now() - (7 * 24 * 60 * 60 * 1000) - 1000 },
      },
    });
    const spawn = makeSpawn(() => ({}));
    const svc = loadService(spawn.fn, probe);
    const r = await svc.probe(url);
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.data.source, 'probe', '过期后应重新探测');
    assert.strictEqual(r.data.evidence.width, 2560, '应取新结果而非陈旧缓存');
    assert.strictEqual(spawn.state.calls.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('A2：失败负缓存 30 分钟内不重复打慢源，超期后再探', async () => {
  const dir = mkTmpDir();
  try {
    let mode = 'fail';
    const spawn = makeSpawn(() => (mode === 'fail'
      ? { code: 1, stderr: 'Invalid data found when processing input' }
      : {}));
    const probe = makeCfg(dir);
    const svc = loadService(spawn.fn, probe);
    const url = 'https://cdn.example.com/flaky.mp4';

    const first = await svc.probe(url);
    assert.strictEqual(first.ok, false);
    assert.strictEqual(first.error.code, 'FFPROBE_EXIT');
    assert.strictEqual(spawn.state.calls.length, 1);

    mode = 'success';
    const second = await svc.probe(url);
    assert.strictEqual(second.ok, false, '负缓存期内应直接返回失败');
    assert.strictEqual(second.source, 'cache');
    assert.strictEqual(spawn.state.calls.length, 1, '负缓存命中不得再 spawn');

    // 手工把负缓存时间推到老于 30 分钟
    const key = svc.cacheKey(url);
    writeCache(dir, {
      version: 1,
      entries: { [key]: { ok: false, code: 'FFPROBE_EXIT', message: 'x', probedAt: Date.now() - (30 * 60 * 1000) - 1000 } },
    });
    svc.clearCache(); // 强制下次重新读盘
    const third = await svc.probe(url);
    assert.strictEqual(third.ok, true, '负缓存过期后应重新探测');
    assert.strictEqual(spawn.state.calls.length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('A2：缓存文件损坏时重建并可继续探测', async () => {
  const dir = mkTmpDir();
  try {
    const f = cacheFileOf(dir);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, '{损坏的 json', 'utf8');
    const spawn = makeSpawn(() => ({}));
    const svc = loadService(spawn.fn, makeCfg(dir));
    const r = await svc.probe('https://cdn.example.com/rebuild.mp4');
    assert.strictEqual(r.ok, true);
    const parsed = JSON.parse(fs.readFileSync(f, 'utf8'));
    assert.ok(parsed && parsed.entries && typeof parsed.entries === 'object', '坏文件应被重建为合法 JSON');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('A2：cacheKey 归一——trim 后 sha256 前 16 位，输入不同则 key 不同', () => {
  const dir = mkTmpDir();
  try {
    const svc = loadService(() => {}, makeCfg(dir));
    const a = svc.cacheKey('  https://cdn.example.com/a.mp4  ');
    const b = svc.cacheKey('https://cdn.example.com/a.mp4');
    assert.strictEqual(a, b, '首尾空白应归一');
    assert.match(a, /^[0-9a-f]{16}$/, '应为 16 位十六进制');
    assert.notStrictEqual(a, svc.cacheKey('https://cdn.example.com/b.mp4'));
    assert.strictEqual(svc.cacheKey(null), svc.cacheKey(''), 'null 与空串归一相同');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('A2：缓存条数上限 500，超出按最旧淘汰', async () => {
  const dir = mkTmpDir();
  try {
    const probe = makeCfg(dir);
    const now = Date.now();
    // 预置 501 条近期有效条目（含一个明确最旧键）
    const entries = {};
    for (let i = 0; i < 501; i++) {
      entries['k' + String(i).padStart(3, '0')] = {
        ok: true, evidence: { width: 640 }, probedAt: now - (501 - i),
      };
    }
    const oldestKey = 'k000';
    writeCache(dir, { version: 1, entries });

    const spawn = makeSpawn(() => ({}));
    const svc = loadService(spawn.fn, probe);
    const r = await svc.probe('https://cdn.example.com/cap.mp4');
    assert.strictEqual(r.ok, true);

    const cache = JSON.parse(fs.readFileSync(cacheFileOf(dir), 'utf8'));
    const keys = Object.keys(cache.entries);
    assert.ok(keys.length <= 500, '条数应被限制在 500，实测 ' + keys.length);
    assert.ok(!keys.includes(oldestKey), '最旧条目应被淘汰');
    assert.ok(keys.includes(svc.cacheKey('https://cdn.example.com/cap.mp4')), '新探测结果应保留');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 3) 并发复用：≤3 限流 + 同 input 去重（不另起闸门）
// ---------------------------------------------------------------------------

test('A2：并发复用 ffprobe 限流（≤3）与 inflight 去重（同 input 一次 spawn）', async () => {
  const dir = mkTmpDir();
  try {
    const spawn = makeSpawn(() => ({}));
    const svc = loadService(spawn.fn, makeCfg(dir));
    const urls = Array.from({ length: 6 }, (_, i) => 'https://cdn.example.com/conc-' + i + '.mp4');

    const results = await Promise.all(urls.map((u) => svc.probe(u)));
    assert.ok(results.every((r) => r.ok), '全部应成功');
    assert.ok(spawn.state.maxActive <= 3, '并发不得超过 ffprobe 上限 3，实测 ' + spawn.state.maxActive);
    assert.strictEqual(spawn.state.maxActive > 0, true);

    // 同 input 并发去重
    const dup = 'https://cdn.example.com/dup.mp4';
    const [r1, r2] = await Promise.all([svc.probe(dup), svc.probe(dup)]);
    assert.strictEqual(r1.ok, true);
    assert.strictEqual(r2.ok, true);
    const dupCalls = spawn.state.calls.filter((c) => c.input === dup);
    assert.strictEqual(dupCalls.length, 1, '同 input 并发只应触达 ffprobe 一次');

    // 缓存落盘含全部唯一 key
    const cache = JSON.parse(fs.readFileSync(cacheFileOf(dir), 'utf8'));
    assert.strictEqual(Object.keys(cache.entries).length, 7, '6 个并发 + 1 个去重输入');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 4) 日志净化
// ---------------------------------------------------------------------------

test('A2：日志只含 URL 摘要，不含完整 query / 凭据', async () => {
  const dir = mkTmpDir();
  try {
    const logs = [];
    const spawn = makeSpawn(() => ({}));
    const svc = loadService(spawn.fn, makeCfg(dir));
    svc.setLogger((level, msg) => logs.push(level + ' ' + msg));

    const secretUrl = 'https://cdn.example.com/media/private/file.mp4?token=SUPERSECRET123&sig=ABCDEFG';
    const r = await svc.probe(secretUrl);
    assert.strictEqual(r.ok, true);

    const joined = logs.join('\n');
    assert.ok(!joined.includes('SUPERSECRET123'), '日志不得含 query token');
    assert.ok(!joined.includes('sig=ABCDEFG'), '日志不得含签名字段');
    assert.ok(!joined.includes(secretUrl), '日志不得含完整 URL');
    assert.ok(joined.includes('https://cdn.example.com'), '应保留 scheme://host 摘要');
    assert.ok(joined.includes('?...'), 'query 应以 ?... 收口');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('A2：失败详情中的 URL 同样被净化（stderr 回显不得泄漏 token）', async () => {
  const dir = mkTmpDir();
  try {
    const logs = [];
    const leaky = 'https://cdn.example.com/x.mp4?token=LEAKME999';
    const spawn = makeSpawn(() => ({ code: 1, stderr: leaky + ': Invalid data' }));
    const svc = loadService(spawn.fn, makeCfg(dir));
    svc.setLogger((level, msg) => logs.push(level + ' ' + msg));

    const r = await svc.probe(leaky);
    assert.strictEqual(r.ok, false);
    const joined = logs.join('\n');
    assert.ok(!joined.includes('LEAKME999'), '错误详情不得含 token');
    assert.ok(!joined.includes(leaky), '错误详情不得含完整 URL');
    assert.ok(joined.includes('FFPROBE_EXIT'), '应记录固定错误码');
    // 返回给调用方的 message 也必须是净化后的
    assert.ok(!r.error.message.includes('LEAKME999'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 5) ffprobe 缺失：固定错误码 + 零 spawn
// ---------------------------------------------------------------------------

test('A2：ffprobe 缺失返回 FFPROBE_NOT_FOUND，不静默降级、不 spawn', async () => {
  const dir = mkTmpDir();
  const oldPath = process.env.PATH;
  try {
    process.env.PATH = ''; // 裸名 ffprobe 也无法经 PATH 命中
    const spawn = makeSpawn(() => ({}));
    const cfg = makeCfg(dir, { ffprobePath: path.join(dir, 'missing', 'ffprobe.exe') });
    const svc = loadService(spawn.fn, cfg);
    const logs = [];
    svc.setLogger((level, msg) => logs.push(level + ' ' + msg));

    const r = await svc.probe('https://cdn.example.com/a.mp4');
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.error.code, 'FFPROBE_NOT_FOUND');
    assert.strictEqual(spawn.state.calls.length, 0, '缺可执行文件时不得尝试 spawn');
    assert.ok(logs.join('\n').includes('FFPROBE_NOT_FOUND'), '详情应入日志');
  } finally {
    process.env.PATH = oldPath;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('A2：video-config 候选顺序与显式解析结论', () => {
  const dir = mkTmpDir();
  try {
    const exe = mkFakeFfprobeExe(dir);
    const cfg = {
      quality: { probe: { ffprobePath: exe } },
      mpv: { ffprobePath: path.join(dir, 'other-ffprobe.exe') },
    };
    const ok = VIDEO_CONFIG.resolveFfprobePath(cfg);
    assert.strictEqual(ok.ok, true);
    assert.strictEqual(ok.path, exe, 'quality.probe.ffprobePath 优先');
    assert.deepStrictEqual(ok.candidates, [exe, cfg.mpv.ffprobePath, 'ffprobe']);

    const bad = VIDEO_CONFIG.resolveFfprobePath({
      quality: { probe: { ffprobePath: path.join(dir, 'nope.exe') } },
      mpv: {},
    });
    assert.strictEqual(bad.ok, false);
    assert.strictEqual(bad.error.code, VIDEO_CONFIG.FFPROBE_NOT_FOUND);
    assert.ok(Array.isArray(bad.error.candidates));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('A2：相对候选按项目根解析（cwd≠项目根时不受影响）', () => {
  const oldCwd = process.cwd();
  const tmp = mkTmpDir();
  try {
    process.chdir(tmp);
    const r = VIDEO_CONFIG.resolveFfprobePath({
      quality: { probe: { ffprobePath: './package.json' } },
      mpv: {},
    });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.path, path.join(ROOT, 'package.json'), '应相对项目根而非 cwd');
    assert.ok(!fs.existsSync(path.join(tmp, 'package.json')), 'cwd 下并不存在该文件');
  } finally {
    process.chdir(oldCwd);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('A2：video-config.init 暴露 quality.probe 默认字段', () => {
  const cfg = VIDEO_CONFIG.init({ appData: 'X:\\AppData' });
  assert.ok(cfg.quality && cfg.quality.probe, '应有 quality.probe 节');
  assert.strictEqual(cfg.quality.probe.enabled, true);
  assert.strictEqual(cfg.quality.probe.cacheEnabled, true);
  assert.strictEqual(cfg.quality.probe.timeoutMs, 8000);
  assert.strictEqual(cfg.quality.probe.ffprobePath, '_up_/media/ffprobe.exe');
});

// ---------------------------------------------------------------------------
// 6) probeFast gap 收口
// ---------------------------------------------------------------------------

test('A2：probeFast(fast=true) 实际下发 -probesize/-analyzeduration；未开 fast 不下发', async () => {
  const spawn = makeSpawn(() => ({}));
  const fp = loadFfprobeWithSpawn(spawn.fn);

  await fp.probeFast('https://cdn.example.com/fast-1.mp4', { fast: true });
  const a1 = spawn.state.calls[0].args;
  assert.ok(a1.includes('-probesize'), 'fast=true 应下发 -probesize');
  assert.ok(a1.includes('3M'), '默认 probesize=3M');
  assert.ok(a1.includes('-analyzeduration'), 'fast=true 应下发 -analyzeduration');
  assert.ok(a1.includes('2M'), '默认 analyzeduration=2M');
  assert.strictEqual(a1[a1.length - 1], 'https://cdn.example.com/fast-1.mp4', '参数须位于 input 之前');

  await fp.probeFast('https://cdn.example.com/fast-2.mp4', {
    fast: true, probesize: '1M', analyzeduration: '500000',
  });
  const a2 = spawn.state.calls[1].args;
  assert.ok(a2.includes('1M') && a2.includes('500000'), '自定义探测上限应生效');

  await fp.probeFast('https://cdn.example.com/fast-3.mp4', {});
  assert.ok(!spawn.state.calls[2].args.includes('-probesize'), '未开 fast 不得注入参数');
  assert.ok(!spawn.state.calls[2].args.includes('-analyzeduration'), '未开 fast 不得注入参数');

  await fp.probe('https://cdn.example.com/fast-4.mp4');
  assert.ok(!spawn.state.calls[3].args.includes('-probesize'), '普通 probe 不受影响');
});

test('A2：probeRaw 显式 ffprobePath 覆盖配置路径', async () => {
  const dir = mkTmpDir();
  try {
    const exe = mkFakeFfprobeExe(dir);
    const spawn = makeSpawn(() => ({}));
    const fp = loadFfprobeWithSpawn(spawn.fn);
    fp.setConfig({ mpv: { ffprobePath: path.join(dir, 'cfg-ffprobe.exe') } });
    await fp.probeRaw('https://cdn.example.com/raw.mp4', { ffprobePath: exe });
    assert.strictEqual(spawn.state.calls[0].exe, exe, 'opts.ffprobePath 应优先生效');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// B7 回归：probeFast 曾把 opts.ffprobePath 丢弃，导致 probe-service 解析出的
// 安装态 / 暂存 ffprobe 路径不生效，PATH 无裸名 ffprobe 时 ENOENT 误报为
// FFPROBE_NOT_FOUND。本例锁死「probeFast 透传显式路径」契约。
test('B7：probeFast 透传 ffprobePath（服务解析路径不得被丢弃）', async () => {
  const dir = mkTmpDir();
  try {
    const exe = mkFakeFfprobeExe(dir);
    const spawn = makeSpawn(() => ({}));
    const fp = loadFfprobeWithSpawn(spawn.fn);
    // 配置指向另一个不存在的路径；显式注入必须优先，不得回落配置或裸名
    fp.setConfig({ mpv: { ffprobePath: path.join(dir, 'missing', 'ffprobe.exe') } });
    await fp.probeFast('https://cdn.example.com/fast-explicit.mp4', {
      fast: true,
      ffprobePath: exe,
    });
    assert.strictEqual(spawn.state.calls[0].exe, exe,
      'probeFast 应把 opts.ffprobePath 透传给底层 spawn');
    assert.ok(spawn.state.calls[0].args.includes('-probesize'), 'fast 参数仍应保留');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// B7 返修：inflight 去重 key 未含 ffprobePath，同一 URL 的两次探测若使用不同
// 可执行文件（暂存/安装态）会被错误合并。锁死「路径不同不去重」契约。
test('B7：inflight key 纳入 ffprobePath（不同二进制不共享去重）', async () => {
  const dir = mkTmpDir();
  try {
    const sub = path.join(dir, 'b');
    fs.mkdirSync(sub, { recursive: true });
    const exeA = mkFakeFfprobeExe(dir);      // <dir>/ffprobe.exe
    const exeB = mkFakeFfprobeExe(sub);      // <dir>/b/ffprobe.exe
    const spawn = makeSpawn(() => ({}));
    const fp = loadFfprobeWithSpawn(spawn.fn);
    const input = 'https://cdn.example.com/same.mp4';
    const [r1, r2] = await Promise.all([
      fp.probe(input, { ffprobePath: exeA }),
      fp.probe(input, { ffprobePath: exeB }),
    ]);
    assert.ok(r1 && r1.format && r2 && r2.format, '两次探测均应成功');
    const calls = spawn.state.calls.filter((c) => c.input === input);
    assert.strictEqual(calls.length, 2, '不同 ffprobePath 不应共享 inflight 去重');
    assert.deepStrictEqual(calls.map((c) => c.exe).sort(), [exeA, exeB].sort());
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
