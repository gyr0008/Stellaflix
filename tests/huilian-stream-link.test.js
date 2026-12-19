'use strict';

/**
 * B2：汇联页 ↔ stream-kernel 端到端接线契约测（review P2-3）。
 * ----------------------------------------------------------------------------
 * 真实调用链：bridge.stream.list 合成任务行 → 点击展开本地文件行 →
 * bridge.stream.getUrl(btih, idx) 取无凭据 URL → huilianPlayerBar.createOverlay
 * （profile:'stream' + streamTaskId，主进程据此注入认证头）。
 * 手法：复用 huilian-harness（真实 queue/player-bar/page 接线），仅替换桥 stub。
 * 运行：node --test tests/huilian-stream-link.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const { loadPage, fire } = require('./helpers/huilian-harness');

const BTIH = '43519d14444904f6015e1a0d92018068fb0a49fa';
const RECT = { x: 20, y: 240, width: 640, height: 360 };

const norm = (v) => JSON.parse(JSON.stringify(v));
const flush = () => new Promise((r) => setImmediate(r));

function setup(streamRows, opts) {
  const o = opts || {};
  const calls = { list: [], getUrl: [], createOverlay: [] };
  const timers = [];
  const loaded = loadPage({
    bridge: {
      download: {
        list: () => Promise.resolve({ ok: true, data: [] }),
        files: () => Promise.resolve({ ok: true, data: [] }),
      },
      player: {
        createOverlay: (opt) => { calls.createOverlay.push(opt); return Promise.resolve({ ok: true, data: { playerId: 'mpv-1' } }); },
        destroyOverlay: () => Promise.resolve({ ok: true, data: true }),
        setBounds: () => Promise.resolve({ ok: true, data: true }),
        getProperty: () => Promise.resolve({ ok: true, data: null }),
        setProperty: () => Promise.resolve({ ok: true, data: null }),
        seek: () => Promise.resolve({ ok: true, data: null }),
        stopAndClean: () => Promise.resolve({ ok: true, data: true }),
        onEvent: () => () => {},
      },
    },
  });
  loaded.sandbox.Date = { now: () => 10000 };
  loaded.sandbox.setInterval = (fn, delay) => { timers.push({ fn, delay, id: timers.length + 1 }); return timers.length; };
  loaded.sandbox.clearInterval = () => {};
  loaded.page.mount(loaded.host);
  loaded.stage = loaded.doc.querySelector('.huilian-stage');
  loaded.stage._rect = Object.assign({}, RECT);
  loaded.bridge.stream = {
    list: () => { calls.list.push(1); return Promise.resolve(streamRows); },
    getUrl: (btih, idx) => {
      calls.getUrl.push([btih, idx]);
      return Promise.resolve({
        ok: true,
        data: { btih, taskId: 'task-1', fileIndex: idx, url: 'http://127.0.0.1:34521/torrents/task-1/stream/' + idx },
      });
    },
  };
  if (o.streamListError) loaded.bridge.stream.list = () => Promise.reject(new Error('bridge down'));
  return Object.assign(loaded, { calls, timers });
}

async function tick(t) {
  await flush();
  await Promise.all(t.timers.filter((x) => x.delay === 2000).map((x) => x.fn()));
  await flush();
}

test('B2-link：stream.list 任务行可展开出文件并触发完整起播链', async () => {
  const t = setup({ ok: true, data: [{ btih: BTIH, taskId: 'task-1', name: '演示电影', state: 'streaming', progress: 0.9, sizeBytes: 1048576, selected: [0] }] });
  await tick(t);

  const row = t.doc.querySelector('.huilian-task[data-hash="' + BTIH + '"]');
  assert.ok(row, '流式任务应出现在列表');
  assert.ok(row.textContent.indexOf('演示电影') >= 0);
  // P1/D12：无健康度字段时按 -- 占位，不臆造数值
  assert.ok(row.textContent.indexOf('种子 -- / 下载者 -- / 下载 --') >= 0,
    '缺健康度字段应显示 --，实际：' + row.textContent);
  assert.strictEqual(t.calls.list.length > 0, true, '轮询应请求 stream.list');

  fire(row, 'click');
  await flush();
  const file = t.doc.querySelector('.huilian-file[data-index="0"]');
  assert.ok(file, '流式任务应本地合成文件行');
  assert.strictEqual(file.getAttribute('data-playable'), '1');

  fire(file, 'click');
  await flush();
  await flush();
  assert.deepStrictEqual(norm(t.calls.getUrl), [[BTIH, 0]], '应经 getUrl 取流地址');
  assert.strictEqual(t.calls.createOverlay.length, 1, '应创建 overlay');
  assert.deepStrictEqual(norm(t.calls.createOverlay[0]), {
    url: 'http://127.0.0.1:34521/torrents/task-1/stream/0',
    title: '演示电影',
    profile: 'stream',
    streamTaskId: 'task-1',
    streamBtih: BTIH,
    x: RECT.x, y: RECT.y, width: RECT.width, height: RECT.height,
  });
  assert.strictEqual(t.calls.createOverlay[0].url.indexOf('@'), -1, '渲染层 URL 无凭据');
});

test('B2-link：stream.list 异常静默退化为纯 qBt（既有链路不受影响）', async () => {
  const t = setup(null, { streamListError: true });
  await tick(t);
  assert.strictEqual(t.doc.querySelectorAll('.huilian-task').length, 0);
  assert.strictEqual(t.doc.querySelector('.huilian-error').textContent, '', '不应把流式桥错误抛给用户');
});

test('R2-1：qBt 不可用（download.list ok:false）时仍渲染 stream.list 任务行', async () => {
  // 真机缺陷：原实现因 download.list early-return，纯流式任务在 qBt 未配置时完全不显示
  const t = setup({ ok: true, data: [{ btih: BTIH, taskId: 'task-1', name: '演示电影', state: 'streaming', progress: 0.5, sizeBytes: 1048576, selected: [0] }] });
  t.bridge.download.list = () => Promise.resolve({ ok: false, error: 'qBt 未配置' });
  await tick(t);
  const row = t.doc.querySelector('.huilian-task[data-hash="' + BTIH + '"]');
  assert.ok(row, 'qBt 不可用时流式任务仍应出现');
  assert.strictEqual(t.doc.querySelector('.huilian-error').textContent, '', '单源失败不提示');
});

test('R2-1：两源都不可用才提示获取失败；两源正常空列表保持空态', async () => {
  const bothDown = setup(null);
  bothDown.bridge.download.list = () => Promise.resolve({ ok: false, error: 'qBt 离线' });
  await tick(bothDown);
  assert.strictEqual(bothDown.doc.querySelector('.huilian-error').textContent, 'qBt 离线');

  const emptyOk = setup(null);
  await tick(emptyOk);
  assert.strictEqual(emptyOk.doc.querySelector('.huilian-error').textContent, '', '正常空态不得报错');
  assert.strictEqual(emptyOk.doc.querySelectorAll('.huilian-task').length, 0);
});

test('P1-health：stream.list 携带 seeders/dlRate 时任务行展示健康度', async () => {
  const t = setup({ ok: true, data: [{
    btih: BTIH, taskId: 'task-1', name: '演示电影', state: 'streaming',
    progress: 0.5, sizeBytes: 1048576, selected: [0], seeders: 3, dlRate: 1.5,
  }] });
  await tick(t);
  const row = t.doc.querySelector('.huilian-task[data-hash="' + BTIH + '"]');
  assert.ok(row, '流式任务应出现在列表');
  const text = row.textContent;
  assert.ok(text.indexOf('种子 3') >= 0, '应展示 live_seeders，实际：' + text);
  assert.ok(text.indexOf('下载者 --') >= 0, '内核无 leechers 字段应显示 --，实际：' + text);
  assert.ok(text.indexOf('下载 1.5 MiB/s') >= 0, '应展示下载速率，实际：' + text);
});
