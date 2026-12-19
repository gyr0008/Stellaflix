'use strict';

/**
 * R2-2 未决风险③（suffix range 不受支持）静态守卫。
 * ----------------------------------------------------------------------------
 * 背景：rqbit v9.1.0 实测不支持 suffix range（`bytes=-N`，会挂起不响应），R2-2 结论是
 * 「播放器必须使用显式起点区间」。本文件把该口径钉成可执行不变量：
 *   1) 流式链路源码中不得出现 suffix range 构造（bytes=- / 模板负起点）；
 *   2) rqbit-client 的 streamRangeHeader 只接受显式起点（数字型非负安全整数、end>=start）。
 *
 * 手法：纯静态扫描（自研去注释扫描器，含正向对照）+ vm 载入模块断言纯函数；不发网络请求。
 * 例外：六期 B1 起 `torrserver-client.js` 排除在扫描外——TorrServer 实测支持 suffix range，
 *       rqbit 口径不适用于新引擎（其自身单测另行钉住 suffix 行为）。
 * 运行：node --test tests/stream-kernel-suffix-range.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const CLIENT_PATH = path.join(ROOT, 'desktop', 'stream-kernel', 'rqbit-client.js');

/** desktop/stream-kernel 全目录 + 渲染层取流/播放链路的显式清单。 */
function watchedFiles() {
  const kernelDir = path.join(ROOT, 'desktop', 'stream-kernel');
  const kernel = fs.readdirSync(kernelDir)
    .filter((f) => f.endsWith('.js'))
    // 六期 B1：TorrServer（MatriX.152）实测**支持** suffix range（`bytes=-N` → 206，
    // 见 _scratch/b1-torrserver/verify.json），故其客户端不适用 rqbit 的「显式起点」
    // 不变量；rqbit 与既有渲染链路仍受本守卫约束。
    .filter((f) => f !== 'torrserver-client.js')
    .map((f) => 'desktop/stream-kernel/' + f);
  const rest = [
    'desktop/ipc-video.js',
    'public/video/huilian-player-bar.js',
    'public/video/huilian-page.js',
    'public/video/play-orchestrator.js',
    'public/video/player-core.js',
    'public/video/player-controller.js',
    'public/video/source-adapter.js',
    'public/video/source-adapter-hls.js',
    'public/video/source-adapter-mpv.js',
  ];
  return kernel.concat(rest);
}

/**
 * 逐字符扫描去掉注释（支持 ' " ` 字符串与转义），避免把字符串里的 `//`、`/*`
 * 误当注释，也避免行注释遮蔽同一行后半段的真实代码。
 */
function stripComments(text) {
  let out = '';
  let state = 'code';
  const n = text.length;
  for (let i = 0; i < n;) {
    const ch = text[i];
    const nx = text[i + 1];
    if (state === 'code') {
      if (ch === '/' && nx === '/') { state = 'line'; i += 2; continue; }
      if (ch === '/' && nx === '*') { state = 'block'; i += 2; continue; }
      if (ch === "'") { state = 'sq'; out += ch; i += 1; continue; }
      if (ch === '"') { state = 'dq'; out += ch; i += 1; continue; }
      if (ch === '`') { state = 'tpl'; out += ch; i += 1; continue; }
      out += ch; i += 1; continue;
    }
    if (state === 'line') { if (ch === '\n') { state = 'code'; out += '\n'; } i += 1; continue; }
    if (state === 'block') {
      if (ch === '*' && nx === '/') { state = 'code'; i += 2; } else { if (ch === '\n') out += '\n'; i += 1; }
      continue;
    }
    out += ch;
    if (ch === '\\') { if (i + 1 < n) { out += text[i + 1]; i += 2; } else { i += 1; } continue; }
    if ((state === 'sq' && ch === "'") || (state === 'dq' && ch === '"') || (state === 'tpl' && ch === '`')) state = 'code';
    i += 1;
  }
  return out;
}

/** 返回命中行：suffix range 构造（含模板负起点）。 */
function findSuffixOffenders(rel) {
  const p = path.join(ROOT, rel);
  const lines = stripComments(fs.readFileSync(p, 'utf8')).split(/\r?\n/);
  const hits = [];
  lines.forEach((line, i) => {
    if (/\bbytes\s*=\s*-(?!\s*>)/.test(line)) hits.push(rel + ':' + (i + 1) + ': ' + line.trim());
    else if (/bytes\s*=\s*\$\{\s*-\s*/.test(line)) hits.push(rel + ':' + (i + 1) + ': ' + line.trim());
  });
  return hits;
}

test('R2-2-guard：扫描器自身有效（正向对照，防守卫退化）', () => {
  const good = findSuffixOffendersOfText("const u='https://h/x'; const h='bytes=0-10';");
  assert.deepStrictEqual(good, [], '合法显式区间不应误报');
  const bad = findSuffixOffendersOfText("const u='http://h/x'; const h='bytes=-4096';");
  assert.strictEqual(bad.length, 1, '同行 URL 后紧跟的 suffix 构造必须被发现');
  const tpl = findSuffixOffendersOfText('h = `bytes=${-n}-10`;');
  assert.strictEqual(tpl.length, 1, '模板负起点应被发现');
});

/** 供正向对照复用：对任意文本做同款判定。 */
function findSuffixOffendersOfText(text) {
  const hits = [];
  stripComments(text).split(/\r?\n/).forEach((line, i) => {
    if (/\bbytes\s*=\s*-(?!\s*>)/.test(line)) hits.push('text:' + (i + 1));
    else if (/bytes\s*=\s*\$\{\s*-\s*/.test(line)) hits.push('text:' + (i + 1));
  });
  return hits;
}

test('R2-2-guard：流式链路源码不得构造 suffix range（bytes=-N / 负起点）', () => {
  const files = watchedFiles();
  assert.ok(files.length >= 8, 'watched 清单过小，守卫可能空转：' + files.length);
  const offenders = [];
  for (const rel of files) {
    const p = path.join(ROOT, rel);
    assert.ok(fs.existsSync(p), 'watched 文件缺失会让守卫静默空转：' + rel);
    offenders.push(...findSuffixOffenders(rel));
  }
  assert.deepStrictEqual(offenders, [], '发现 suffix range 构造：\n' + offenders.join('\n'));
});

test('R2-2-guard：prefetch 一律构造显式起点 Range（正整数、含两端）', async () => {
  const mod = loadClientModule();
  const seen = [];
  const handlers = {};
  const res = {
    on(ev, fn) { (handlers[ev] = handlers[ev] || []).push(fn); },
    destroy() {}, resume() {},
    _emit(ev, arg) { (handlers[ev] || []).forEach((f) => f(arg)); },
  };
  const c = mod.createRqbitClient({
    baseUrl: 'http://127.0.0.1:9', authUser: 'u', authPassword: 'p',
    openStream: (o) => { seen.push(o); return Promise.resolve({ status: 206, headers: { 'content-range': 'bytes 1-2/3' }, res }); },
  });
  const p = c.prefetch(1, { fileIndex: 2, start: 512 });
  await new Promise((r) => setTimeout(r, 0)); // 等 prefetch 挂上监听器
  res._emit('data', Buffer.alloc(8));
  res._emit('end');
  const out = await p;
  assert.strictEqual(out.ok, true, JSON.stringify(out));
  assert.strictEqual(seen.length, 1, '只应发一次预热请求');
  assert.strictEqual(seen[0].headers.Range, 'bytes=512-262655', '默认 256KiB 上限、显式起点与终点');
  assert.strictEqual(seen[0].href.endsWith('/torrents/1/stream/2'), true);
});

test('R2-2-guard：streamRangeHeader 拒绝 suffix / 负起点 / 逆序与非安全整数', () => {
  const { streamRangeHeader } = loadClientModule();

  assert.strictEqual(streamRangeHeader(0, 0), 'bytes=0-0');
  assert.strictEqual(streamRangeHeader(10, 10), 'bytes=10-10');
  assert.strictEqual(streamRangeHeader(0, 262143), 'bytes=0-262143');

  for (const [s, e] of [[-1, 10], [10, -1], [10, 9], [1.5, 2], ['5', 9], [null, 1],
    [Number.MAX_SAFE_INTEGER + 1, Number.MAX_SAFE_INTEGER + 2]]) {
    assert.throws(() => streamRangeHeader(s, e), /RQBIT_INVALID_RANGE/, `应拒绝 start=${String(s)} end=${String(e)}`);
  }
  // 接近安全整数上限的合法闭区间仍应通过（长度极小）
  assert.strictEqual(streamRangeHeader(Number.MAX_SAFE_INTEGER - 8, Number.MAX_SAFE_INTEGER),
    'bytes=' + (Number.MAX_SAFE_INTEGER - 8) + '-' + Number.MAX_SAFE_INTEGER);
});

function loadClientModule() {
  const src = fs.readFileSync(CLIENT_PATH, 'utf8');
  const sandbox = {
    require: () => ({ request() { throw new Error('no http'); } }),
    module: { exports: {} }, __dirname: path.dirname(CLIENT_PATH), console,
    Buffer, URL, URLSearchParams, Promise, Date, Math, JSON, Object, Array, String, Number, RegExp,
    Error, setTimeout, clearTimeout,
  };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: 'rqbit-client.js' });
  return sandbox.module.exports;
}
