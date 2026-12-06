'use strict';

/**
 * B2：huilian-player-bar 流式起播接入契约测。
 * ----------------------------------------------------------------------------
 * 覆盖（计划 Batch B2 完成标准）：
 *   - file.streamUrl 作为起播源，优先于 content_path；createOverlay 收到
 *     {url:streamUrl, profile:'stream', ...} 且沿用既有 gen/mountGen/isStale 守卫；
 *   - streamUrl 与 content_path 皆空才判不可播（错误文案上浮）；
 *   - 在途 overlay 遇 unmount/重挂：过期响应被丢弃并销毁，不画进新页（既有竞态守卫复用）。
 *
 * 手法：复用 tests/helpers/huilian-harness.js（真实 huilian-queue/player-bar/page 接线）。
 * 运行：node --test tests/huilian-player-bar-stream.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const { loadPage, fire } = require('./helpers/huilian-harness');

const MAGNET = 'magnet:?xt=urn:btih:43519d14444904f6015e1a0d92018068fb0a49fa&tr=https%3A%2F%2Fa%2Fannounce';
const BTIH = '43519d14444904f6015e1a0d92018068fb0a49fa';
const STREAM_URL = 'http://127.0.0.1:34521/torrents/task-1/stream/0';
const RECT = { x: 20, y: 240, width: 640, height: 360 };

const norm = (v) => JSON.parse(JSON.stringify(v));
const flush = () => new Promise((r) => setImmediate(r));

function setup(files, opts) {
  const o = opts || {};
  const calls = { createOverlay: [], destroyOverlay: [], stopAndClean: [], delete: [] };
  const clock = { t: 10000 };
  let overlayResolve = null;

  const loaded = loadPage({
    bridge: {
      player: {
        createOverlay: (opt) => {
          calls.createOverlay.push(opt);
          if (o.overlayError) return Promise.resolve({ ok: false, error: o.overlayError });
          if (o.overlayPending) return new Promise((res) => { overlayResolve = res; });
          return Promise.resolve({ ok: true, data: { playerId: 'mpv-' + (calls.createOverlay.length) } });
        },
        setBounds: () => Promise.resolve({ ok: true, data: true }),
        destroyOverlay: (id) => { calls.destroyOverlay.push(id); return Promise.resolve({ ok: true, data: true }); },
        stopAndClean: (id) => { calls.stopAndClean.push(id); return Promise.resolve({ ok: true, data: true }); },
        getProperty: () => Promise.resolve({ ok: true, data: null }),
        setProperty: () => Promise.resolve({ ok: true, data: null }),
        seek: () => Promise.resolve({ ok: true, data: null }),
        command: () => Promise.resolve({ ok: true, data: null }),
        onEvent: () => () => {},
      },
      download: {
        addTorrent: () => Promise.resolve({ ok: true, data: { hash: '' } }),
        list: () => Promise.resolve({
          ok: true,
          data: [{ hash: 'HASH1', name: '流式任务', state: 'downloading', progress: 0.5, dlspeed: 1, upspeed: 1, url: MAGNET }],
        }),
        files: () => Promise.resolve({ ok: true, data: files }),
        delete: (hash, del) => { calls.delete.push([hash, del]); return Promise.resolve({ ok: true, data: true }); },
      },
    },
  });

  loaded.sandbox.Date = { now: () => clock.t };
  const timers = [];
  loaded.sandbox.setInterval = (fn, delay) => { timers.push({ fn, delay, id: timers.length + 1 }); return timers.length; };
  loaded.sandbox.clearInterval = () => {};

  loaded.page.mount(loaded.host);
  const t = Object.assign({}, loaded, { calls, clock, timers, resolveOverlay: (r) => { if (overlayResolve) overlayResolve(r); } });
  t.stage = t.doc.querySelector('.huilian-stage');
  assert.ok(t.stage, '前置：应渲染 .huilian-stage');
  t.stage._rect = Object.assign({}, RECT);
  return t;
}

async function playFile(t, index) {
  t.doc.querySelector('#huilian-input').value = MAGNET;
  fire(t.doc.querySelector('#huilian-add'), 'click');
  await flush();
  await Promise.all(t.timers.filter((x) => x.delay === 2000).map((x) => x.fn()));
  await flush();
  fire(t.doc.querySelector('.huilian-task[data-hash="HASH1"]'), 'click');
  await flush();
  fire(t.doc.querySelector('.huilian-file[data-index="' + (index || 0) + '"]'), 'click');
  await flush();
}

test('B2-bar：streamUrl 作为起播源——createOverlay 收 url + profile:"stream" + 容器 rect', async () => {
  const t = setup([
    { name: 'a.mkv', progress: 0.9, size: 1048576, stream_url: STREAM_URL },
  ]);
  await playFile(t);
  assert.strictEqual(t.calls.createOverlay.length, 1, '应发起一次 overlay 创建');
  assert.deepStrictEqual(norm(t.calls.createOverlay[0]), {
    url: STREAM_URL,
    title: 'a.mkv',
    profile: 'stream',
    x: RECT.x, y: RECT.y, width: RECT.width, height: RECT.height,
  });
  assert.ok(t.doc.querySelector('.huilian-bar'), '成功后应渲染控件条');
});

test('B2-bar：camelCase streamUrl 字段同样生效（snake/camel 兼容）', async () => {
  const t = setup([
    { name: 'b.mkv', progress: 0.9, size: 1048576, streamUrl: STREAM_URL },
  ]);
  await playFile(t);
  assert.strictEqual(t.calls.createOverlay[0].url, STREAM_URL);
  assert.strictEqual(t.calls.createOverlay[0].profile, 'stream');
});

test('B2-bar：streamUrl 与 content_path 并列时优先 streamUrl', async () => {
  const t = setup([
    { name: 'c.mkv', progress: 0.9, size: 1048576, content_path: 'D:/dl/c.mkv', stream_url: STREAM_URL },
  ]);
  await playFile(t);
  assert.strictEqual(t.calls.createOverlay[0].url, STREAM_URL);
  assert.strictEqual(t.calls.createOverlay[0].profile, 'stream');
});

test('B2-bar：两者皆空才判不可播——错误上浮且不创建 overlay', async () => {
  const t = setup([
    { name: 'd.mkv', progress: 0.9, size: 1048576 },
  ]);
  await playFile(t);
  assert.strictEqual(t.calls.createOverlay.length, 0);
  const err = t.doc.querySelector('.huilian-error').textContent;
  assert.ok(err.indexOf('既无流式地址') >= 0 && err.indexOf('content_path') >= 0, '实际：' + err);
});

test('B2-bar：流式源沿用既有竞态守卫——在途 overlay 遇 unmount/重挂即销毁、不画进新页', async () => {
  const t = setup([
    { name: 'a.mkv', progress: 0.9, size: 1048576, stream_url: STREAM_URL },
  ], { overlayPending: true });
  await playFile(t);
  t.page.unmount();
  t.page.mount(t.host);            // 挂载代次递增：在途响应作废
  t.resolveOverlay({ ok: true, data: { playerId: 'mpv-late' } });
  await flush();
  assert.deepStrictEqual(t.calls.destroyOverlay, ['mpv-late'], '过期流式 overlay 落地后必须销毁');
  assert.strictEqual(t.host.querySelectorAll('.huilian-bar').length, 0, '过期响应不得在新页渲染控件条');
});

test('B2-bar：stream_btih 经 bridge.stream.getUrl 解析无凭据 URL 起播（真实调用链）', async () => {
  let called = null;
  const t = setup([
    { name: 's.mkv', progress: 0.9, size: 1048576, stream_btih: BTIH, stream_index: 2 },
  ]);
  t.bridge.stream = {
    getUrl: (btih, idx) => {
      called = [btih, idx];
      return Promise.resolve({
        ok: true,
        data: { btih: BTIH, taskId: 'task-1', fileIndex: 2, url: 'http://127.0.0.1:34521/torrents/task-1/stream/2' },
      });
    },
  };
  await playFile(t);
  assert.deepStrictEqual(called, [BTIH, 2]);
  assert.deepStrictEqual(norm(t.calls.createOverlay[0]), {
    url: 'http://127.0.0.1:34521/torrents/task-1/stream/2',
    title: 's.mkv',
    profile: 'stream',
    streamTaskId: 'task-1',
    streamBtih: BTIH,
    x: RECT.x, y: RECT.y, width: RECT.width, height: RECT.height,
  });
  assert.strictEqual(t.calls.createOverlay[0].streamTaskId, 'task-1', 'taskId 供主进程注入认证头');
});

test('B2-bar：getUrl 失败上浮错误且不创建 overlay', async () => {
  const t = setup([
    { name: 's.mkv', progress: 0.9, size: 1048576, stream_btih: BTIH },
  ]);
  t.bridge.stream = { getUrl: () => Promise.resolve({ ok: false, error: 'STREAM_STALLED' }) };
  await playFile(t);
  assert.strictEqual(t.calls.createOverlay.length, 0);
  assert.ok(t.doc.querySelector('.huilian-error').textContent.indexOf('获取流式地址失败') >= 0);
});

test('B2-bar：getUrl 在途遇 unmount/重挂即丢弃——不创建、不报错、不画进新页', async () => {
  const t = setup([
    { name: 's.mkv', progress: 0.9, size: 1048576, stream_btih: BTIH },
  ]);
  let resolveGet = null;
  t.bridge.stream = { getUrl: () => new Promise((res) => { resolveGet = res; }) };
  t.doc.querySelector('#huilian-input').value = MAGNET;
  fire(t.doc.querySelector('#huilian-add'), 'click');
  await flush();
  await Promise.all(t.timers.filter((x) => x.delay === 2000).map((x) => x.fn()));
  await flush();
  fire(t.doc.querySelector('.huilian-task[data-hash="HASH1"]'), 'click');
  await flush();
  fire(t.doc.querySelector('.huilian-file[data-index="0"]'), 'click');
  await flush();
  t.page.unmount();
  t.page.mount(t.host);
  resolveGet({ ok: true, data: { url: STREAM_URL, taskId: 'task-1' } });
  await flush();
  assert.strictEqual(t.calls.createOverlay.length, 0, '过期 getSource 响应不得创建 overlay');
  assert.strictEqual(t.host.querySelectorAll('.huilian-bar').length, 0);
});
