'use strict';

/**
 * 九期 G3 · 裁决A：多文件「选集」入口回归。
 * ----------------------------------------------------------------------------
 * 覆盖：
 *   - 仅当流式任务含 ≥2 个视频文件时渲染「选集」；文件名/大小走 textContent（禁 innerHTML）；
 *   - 点击选集按新 fileIndex 调 stream.getUrl(btih, index, {fromlast:false}) 重新取流起播；
 *   - **同 torrent 换文件不触发任何删除**（stream.remove/download.delete 均为零），
 *     只有离开该 torrent（关闭并删除）才回收任务——边看边删语义不被切换误触发；
 *   - 单视频文件 / 无 files 时不显示选集。
 *
 * 运行：node --test tests/g3-multifile-selector.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const { loadPlayer, makeStage, fire } = require('./helpers/huilian-harness');

const BTIH = 'a'.repeat(40);
const RECT = { x: 20, y: 240, width: 640, height: 360 };
const FILES = [
  { index: 1, name: 'ep01.mkv', size: 1048576 },
  { index: 2, name: 'ep02.mkv', size: 3 * 1048576 },
  { index: 3, name: 'readme.txt', size: 512 },
];
const flush = () => new Promise((r) => setImmediate(r));

function setup(opts) {
  const o = opts || {};
  const calls = { createOverlay: [], destroyOverlay: [], getUrl: [], remove: [], stopAndClean: [] };
  let overlaySeq = 0;
  const t = loadPlayer({
    bridge: {
      player: {
        createOverlay: (opt) => {
          calls.createOverlay.push(opt);
          overlaySeq += 1;
          return Promise.resolve({ ok: true, data: { playerId: 'mpv-' + overlaySeq } });
        },
        destroyOverlay: (id) => { calls.destroyOverlay.push(id); return Promise.resolve({ ok: true, data: true }); },
        setBounds: () => Promise.resolve({ ok: true, data: true }),
        stopAndClean: (id) => { calls.stopAndClean.push(id); return Promise.resolve({ ok: true, data: true }); },
        getProperty: () => Promise.resolve({ ok: true, data: null }),
        setProperty: () => Promise.resolve({ ok: true, data: null }),
        seek: () => Promise.resolve({ ok: true, data: null }),
        onEvent: () => () => {},
      },
      download: {
        delete: (hash, del) => { calls.downloadDelete = calls.downloadDelete || []; calls.downloadDelete.push([hash, del]); return Promise.resolve({ ok: true, data: true }); },
      },
    },
  });
  // mergeBridge 只合并默认域（player/download/ffmpeg）；stream 需显式挂上（与既有 B2 用例同法）
  t.bridge.stream = {
    getUrl: (btih, idx, opt) => {
      calls.getUrl.push([btih, idx, !!(opt && opt.fromlast)]);
      if (o.getUrlError) return Promise.resolve({ ok: false, error: o.getUrlError });
      return Promise.resolve({
        ok: true,
        data: { btih, taskId: 'task-1', fileIndex: idx, url: 'http://127.0.0.1:9/stream/' + idx },
      });
    },
    remove: (btih, del) => { calls.remove.push([btih, del]); return Promise.resolve({ ok: true, data: true }); },
  };
  t.sandbox.Date = { now: () => 10000 };
  t.sandbox.setInterval = () => 1;
  t.sandbox.clearInterval = () => {};
  t.calls = calls;
  t.errors = [];
  t.stage = makeStage(t.body, RECT);
  t.current = null;
  t.create = (extra) => {
    t.current = t.bar.create(Object.assign({
      bridge: t.bridge,
      container: t.stage,
      hash: BTIH,
      onClose: () => {},
      onError: (msg) => t.errors.push(String((msg && msg.message) || msg)),
      isStale: () => false,
      file: { name: 'ep01.mkv', stream_btih: BTIH, stream_index: 0 },
      files: FILES,
    }, extra || {}));
    return t.current;
  };
  return t;
}

test('G3-A：≥2 视频文件才显示「选集」；列名为 textContent，含名称与大小', async () => {
  const t = setup();
  await t.create();
  await flush();
  const box = t.body.querySelector('.huilian-episodes');
  assert.ok(box, '应渲染选集控件');
  assert.strictEqual(box.querySelectorAll('.huilian-episode').length, 2, '非视频文件不计入');
  const texts = box.querySelectorAll('.huilian-episode').map((b) => b.textContent);
  assert.ok(texts[0].indexOf('ep01.mkv') >= 0 && texts[0].indexOf('MB') >= 0, '首集应含名称与大小：' + texts[0]);
  assert.ok(texts[1].indexOf('ep02.mkv') >= 0, '次集名称应原样呈现（textContent）');
  assert.strictEqual(box.querySelector('.huilian-episode[data-index="0"]').classList.contains('active'), true, '当前集高亮');
});

test('G3-A：单视频文件不显示选集（非视频伴生文件不算）', async () => {
  const t = setup();
  await t.create({ files: [{ index: 1, name: 'only.mkv', size: 1 }, { index: 2, name: 'poster.jpg', size: 2 }] });
  await flush();
  assert.strictEqual(t.body.querySelector('.huilian-episodes'), null, '仅一个视频文件不得显示选集');
});

test('G3-A：点击选集按新 fileIndex 重新取流；同 torrent 换文件不删任务', async () => {
  const t = setup();
  await t.create();
  await flush();
  const before = t.calls.createOverlay.length;
  const btn = t.body.querySelector('.huilian-episode[data-index="1"]');
  assert.ok(btn, '应有第二集按钮');
  fire(btn, 'click');
  await flush();
  // 取流参数：数组位置 1 + fromlast=false
  assert.deepStrictEqual(t.calls.getUrl[t.calls.getUrl.length - 1], [BTIH, 1, false], '应按新 fileIndex 取流');
  assert.strictEqual(t.calls.createOverlay.length, before + 1, '换文件后应以新 URL 重建 overlay');
  assert.strictEqual(t.calls.createOverlay[t.calls.createOverlay.length - 1].url, 'http://127.0.0.1:9/stream/1');
  // 红线：同 torrent 换文件绝不触发删除（删除只属于离开该 torrent）
  assert.deepStrictEqual(t.calls.remove, [], '切文件不得调用 stream.remove');
  assert.ok(!t.calls.downloadDelete, '切文件不得调用 download.delete');
  assert.strictEqual(t.body.querySelector('.huilian-episode[data-index="1"]').classList.contains('active'), true, '新选中集应高亮');
  // 只有离开该 torrent 才回收
  fire(t.body.querySelector('#huilian-close-del'), 'click');
  await flush();
  assert.deepStrictEqual(t.calls.remove, [[BTIH, true]], '关闭并删除才回收任务，且只回收本 torrent');
});

test('G3-A：换文件取流失败上浮错误，且不删除任务、不重建 overlay', async () => {
  const t = setup({ getUrlError: 'STREAM_STALLED' });
  await t.create({ file: { name: 'ep01.mkv', stream_url: 'http://127.0.0.1:9/stream/0', stream_btih: BTIH, stream_index: 0 } });
  await flush();
  const before = t.calls.createOverlay.length;
  fire(t.body.querySelector('.huilian-episode[data-index="1"]'), 'click');
  await flush();
  assert.strictEqual(t.calls.createOverlay.length, before, '取流失败不得重建 overlay');
  assert.deepStrictEqual(t.calls.remove, [], '取流失败不得删除任务');
  assert.ok(t.errors.join('\n').indexOf('获取流式地址失败') >= 0, '应上浮固定文案');
});
