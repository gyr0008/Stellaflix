'use strict';
/** 运行：node --test tests/huilian-queue.test.js */
const test = require('node:test');
const assert = require('node:assert');
const vm = require('node:vm');
const fs = require('node:fs');

function load() {
  const sandbox = { window: {}, URL: require('url').URL };
  sandbox.global = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync('public/video/huilian-queue.js', 'utf8'), sandbox, { filename: 'huilian-queue.js' });
  return sandbox.window.StellaflixVideo.huilianQueue;
}

test('makeAddParams: magnet 串走 url', () => {
  const q = load();
  const m = 'magnet:?xt=urn:btih:abc123';
  assert.deepStrictEqual(q.makeAddParams(m, null), { url: m });
});
test('makeAddParams: base64 文件走 torrentBase64+fileName', () => {
  const q = load();
  assert.deepStrictEqual(q.makeAddParams('', { base64: 'QUJD', name: 'a.torrent' }),
    { torrentBase64: 'QUJD', fileName: 'a.torrent' });
});
test('makeAddParams: 非 magnet 文本 → null', () => {
  const q = load();
  assert.strictEqual(q.makeAddParams('http://nope', null), null);
});
test('matchHash: 按 magnet url 认领', () => {
  const q = load();
  const ts = [{ hash: 'h1', url: 'magnet:?xt=urn:btih:abc123' }, { hash: 'h2', url: 'x' }];
  assert.strictEqual(q.matchHash(ts, 'magnet:?xt=urn:btih:abc123'), 'h1');
  assert.strictEqual(q.matchHash(ts, 'magnet:?xt=urn:btih:zzz'), null);
});
test('isPlayable: progress 阈值 5%（0~1 制）', () => {
  const q = load();
  assert.strictEqual(q.isPlayable({ progress: 0.049, size: 10 }), false);
  assert.strictEqual(q.isPlayable({ progress: 0.05, size: 10 }), true);
  assert.strictEqual(q.isPlayable({ progress: 0.9, size: 0 }), false);
});
test('reduceTasks: 视图模型字段与百分比', () => {
  const q = load();
  const rows = q.reduceTasks([{ hash: 'h1', name: '片A', state: 'downloading', progress: 0.5, dlspeed: 1024, upspeed: 0, size: 2048, downloaded: 1024 }]);
  assert.deepStrictEqual(rows, [{ hash: 'h1', name: '片A', state: 'downloading', progress: 0.5, pct: 50, dlspeed: 1024, upspeed: 0 }]);
});

test('P1-health：formatHealth 只展示确实存在的字段，缺失统一 --', () => {
  const q = load();
  assert.strictEqual(q.formatHealth({ seeders: 3, dlRateMbps: 1.5 }),
    '种子 3 / 下载者 -- / 下载 1.5 MiB/s');
  assert.strictEqual(q.formatHealth({}), '种子 -- / 下载者 -- / 下载 --');
  assert.strictEqual(q.formatHealth(null), '种子 -- / 下载者 -- / 下载 --');
  assert.strictEqual(q.formatHealth({ seeders: 0, dlRateMbps: 0 }),
    '种子 0 / 下载者 -- / 下载 0 MiB/s');
  // 非法类型不得渲染成 "NaN"/"undefined"
  assert.strictEqual(q.formatHealth({ seeders: 'x', leechers: {}, dlRateMbps: 'y' }),
    '种子 -- / 下载者 -- / 下载 --');
});

test('P1-health：reduceTasks 健康度字段仅显式携带才输出，qBt 行契约不变', () => {
  const q = load();
  const base = q.reduceTasks([{ hash: 'h1', name: '片A', state: 'downloading', progress: 0.5, dlspeed: 1, upspeed: 2 }]);
  assert.deepStrictEqual(base, [{ hash: 'h1', name: '片A', state: 'downloading', progress: 0.5, pct: 50, dlspeed: 1, upspeed: 2 }]);
  const row = q.reduceTasks([{ hash: 'h2', name: '片B', state: 'streaming', progress: 0.5, seeders: 3, dlRateMbps: 1.5, source: 'stream' }])[0];
  assert.strictEqual(row.seeders, 3);
  assert.strictEqual(row.dlRateMbps, 1.5);
  assert.strictEqual('leechers' in row, false, '内核未提供 leechers，不得凭空造键');
});
