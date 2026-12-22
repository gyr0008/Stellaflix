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
const fs = require('node:fs');
const path = require('node:path');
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
  const calls = { createOverlay: [], destroyOverlay: [], getUrl: [], remove: [], stopAndClean: [], order: [] };
  let overlaySeq = 0;
  const t = loadPlayer({
    bridge: {
      player: {
        createOverlay: (opt) => {
          calls.createOverlay.push(opt);
          calls.order.push('create');
          overlaySeq += 1;
          // 可选：按序返回自定义回执（用于「重建失败补回控件条」用例）
          if (Array.isArray(o.createOverlayResults) && o.createOverlayResults.length) {
            return Promise.resolve(o.createOverlayResults.shift());
          }
          return Promise.resolve({ ok: true, data: { playerId: 'mpv-' + overlaySeq } });
        },
        destroyOverlay: (id) => { calls.destroyOverlay.push(id); calls.order.push('destroy'); return Promise.resolve({ ok: true, data: true }); },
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

test('G3-A：player.css 含选集样式与滚动护栏（长名不溢出、当前集有高亮）', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'video', 'player.css'), 'utf8');
  assert.ok(/\.huilian-episodes\s*\{[^}]*flex-wrap\s*:\s*wrap/.test(css), '.huilian-episodes 应整行换行');
  assert.ok(/\.huilian-episodes\s*\{[^}]*max-height/.test(css), '.huilian-episodes 应限高，防多集超出视口');
  assert.ok(/\.huilian-episode\.active\s*\{[^}]*border/.test(css), '.huilian-episode.active 应有边框高亮');
  assert.ok(/\.huilian-episode\.active\s*\{[^}]*background/.test(css), '.huilian-episode.active 应有强调底色');
  assert.ok(/\.sfv-torrent-layer\s*\{[^}]*overflow-y\s*:\s*auto/.test(css), '.sfv-torrent-layer 超高应可滚动');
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

test('G3-A：点击当前集短路——不取流、不重建', async () => {
  const t = setup();
  await t.create();
  await flush();
  const urlN = t.calls.getUrl.length;
  const createN = t.calls.createOverlay.length;
  fire(t.body.querySelector('.huilian-episode[data-index="0"]'), 'click');
  await flush();
  assert.strictEqual(t.calls.getUrl.length, urlN, '点击当前集不得重复取流');
  assert.strictEqual(t.calls.createOverlay.length, createN, '点击当前集不得重建 overlay');
});

test('G3-A：切换时序——先销毁旧 overlay 再创建新；索引同步且高亮迁移', async () => {
  const t = setup();
  const file = { name: 'ep01.mkv', stream_btih: BTIH, stream_index: 0 };
  await t.create({ file });
  await flush();
  const createN = t.calls.createOverlay.length;
  fire(t.body.querySelector('.huilian-episode[data-index="1"]'), 'click');
  await flush();
  const lastDestroy = t.calls.order.lastIndexOf('destroy');
  const lastCreate = t.calls.order.lastIndexOf('create');
  assert.ok(lastDestroy >= 0, '应有旧 overlay 销毁');
  assert.ok(lastDestroy < lastCreate, '旧 overlay 销毁应早于新画面创建');
  assert.strictEqual(t.calls.createOverlay.length, createN + 1, '应以新 URL 重建 overlay');
  assert.strictEqual(file.stream_index, 1, 'file.stream_index 应同步为新选集');
  assert.strictEqual(t.body.querySelector('.huilian-episode[data-index="1"]').classList.contains('active'), true, '新集应高亮');
  assert.strictEqual(t.body.querySelector('.huilian-episode[data-index="0"]').classList.contains('active'), false, '旧集取消高亮');
});

test('G3-A：取流失败保留旧现场，选集控件仍在可再次尝试', async () => {
  const t = setup({ getUrlError: 'STREAM_STALLED' });
  await t.create({ file: { name: 'ep01.mkv', stream_url: 'http://127.0.0.1:9/stream/0', stream_btih: BTIH, stream_index: 0 } });
  await flush();
  fire(t.body.querySelector('.huilian-episode[data-index="1"]'), 'click');
  await flush();
  assert.ok(t.errors.join('\n').indexOf('获取流式地址失败') >= 0, '应上浮固定文案');
  assert.ok(t.body.querySelector('.huilian-episodes'), '失败后控件条不得被拆除，保证可再次选集');
  assert.strictEqual(t.calls.destroyOverlay.length, 0, '取流失败不得销毁旧画面');
});

test('G3-A：重建失败时补回控件条入口（不卡在无条状态）', async () => {
  // 首次 create（boot）成功，第二次 create（换文件）回执失败
  const t = setup({ createOverlayResults: [{ ok: true, data: { playerId: 'mpv-boot' } }, { ok: false, error: 'MPV_INIT_FAILED' }] });
  await t.create();
  await flush();
  fire(t.body.querySelector('.huilian-episode[data-index="1"]'), 'click');
  await flush();
  assert.ok(t.errors.length > 0, '应上浮起播失败');
  assert.ok(t.body.querySelector('.huilian-episodes'), '重建失败应补回含选集的控件条，提供重试入口');
});

test('G3-A：选集视频白名单与主进程 STREAM_VIDEO_EXTS 逐项一致', () => {
  const barSrc = fs.readFileSync(path.join(__dirname, '..', 'public', 'video', 'huilian-player-bar.js'), 'utf8');
  const ipcSrc = fs.readFileSync(path.join(__dirname, '..', 'desktop', 'ipc-video.js'), 'utf8');
  const grab = (src, re, name) => {
    const m = src.match(re);
    assert.ok(m, '应能解析白名单：' + name);
    return m[1].split(',').map((s) => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean).sort();
  };
  const episode = grab(barSrc, /EPISODE_VIDEO_EXTS\s*=\s*\[([^\]]*)\]/, 'EPISODE_VIDEO_EXTS');
  const stream = grab(ipcSrc, /STREAM_VIDEO_EXTS\s*=\s*new Set\(\[([^\]]*)\]\)/, 'STREAM_VIDEO_EXTS');
  assert.deepStrictEqual(episode, stream, '渲染层与主进程视频扩展名白名单必须同源一致');
});

test('G3-A：selectEpisode 对越界 index 做校验（源码钉桩）', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'video', 'huilian-player-bar.js'), 'utf8');
  assert.match(src, /function selectEpisode\(pos\)[\s\S]*?Number\.isInteger\(pos\)/, 'selectEpisode 应校验 pos 为整数');
  assert.match(src, /function selectEpisode\(pos\)[\s\S]*?pos === currentIndex[\s\S]*?return/, 'selectEpisode 应对已选中集短路');
});
