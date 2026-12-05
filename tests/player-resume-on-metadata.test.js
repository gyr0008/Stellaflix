'use strict';

/**
 * 「长城」Batch 2 契约：常规起播路径的断点续播必须在媒体元数据就绪后一次性落点。
 *
 * 背景（2026-12-06 审查）：player.js 的 restoreProgress 在设置 src / HLS attach 之前
 * 直接赋 currentTime，readyState=HAVE_NOTHING 时抛 InvalidStateError 被空 catch 吞掉，
 * 于是 openUrl/openFile/HLS 常规路径从未真正续播；loadedmetadata 只 updateTime。
 * 现在改为登记待恢复位置，等 loadedmetadata（HLS 即 MANIFEST_PARSED 之后）再 seek，
 * 且单次会话只跳一次（_resumeApplied），旧会话登记的待跳位置不得在新会话生效。
 *
 * 另含静态契约：play-orchestrator.js 的 meta.resumeAt 死字段已删除且全仓无残留。
 *
 * 运行：node --test tests/player-resume-on-metadata.test.js
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

// 模拟媒体元素：元数据未就绪 duration=NaN；统计 currentTime 赋值次数（seek 次数）
function installMediaSpy(win, video) {
  const media = { cur: 0, dur: NaN, seeks: 0 };
  Object.defineProperty(video, 'currentTime', {
    configurable: true,
    get() { return media.cur; },
    set(v) { media.cur = v; media.seeks++; },
  });
  Object.defineProperty(video, 'duration', {
    configurable: true,
    get() { return media.dur; },
  });
  // jsdom 未实现媒体控制方法，替换为可控桩，避免起播流程抛错
  video.play = () => ({ catch() {} });
  video.pause = () => {};
  video.load = () => {};
  return media;
}

function buildEnv(opts) {
  opts = opts || {};
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'http://localhost:3000/',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const win = dom.window;
  win.eval(read('public/video/player-core.js'));
  win.StellaflixVideo.state = {
    _space: 'video',
    getSpace() { return this._space; },
    setSpace(s) { this._space = s; },
  };
  const progressByKey = opts.progressByKey || {};
  const defaultProgress = opts.defaultProgress !== undefined ? opts.defaultProgress : { position: 42, duration: 600 };
  const store = { getCalls: [] };
  win.StellaflixVideo.model = {
    getProgress(id) { store.getCalls.push(id); return progressByKey[id] || defaultProgress; },
    addToLibrary() {},
    setProgress() {},
  };
  win.StellaflixVideo.watchHistory = { update() {}, formatDuration: (s) => String(s) };
  win.StellaflixVideo.online = { toast() {} };
  win.eval(read('public/video/player.js'));

  const video = win.StellaflixVideo.player.getVideoEl();
  const media = installMediaSpy(win, video);
  const fireMetadata = () => {
    media.dur = 600;
    video.dispatchEvent(new win.Event('loadedmetadata'));
  };
  const fireRaw = (name) => video.dispatchEvent(new win.Event(name));
  return { win, dom, video, media, store, fireMetadata, fireRaw, SFV: win.StellaflixVideo };
}

// ---------------------------------------------------------------- 直链 openUrl

test('openUrl：元数据未就绪不落点，loadedmetadata 后一次性续播且不重复 seek', () => {
  const env = buildEnv({ defaultProgress: { position: 42, duration: 600 } });
  try {
    env.SFV.player.openUrl('https://cdn.example.com/a.mp4', { id: 'k1', title: '测试片' });

    // 关键回归点：src 刚设置、duration 未知时不得写 currentTime（旧实现在此抛错被吞）
    assert.equal(env.media.seeks, 0, '元数据未就绪时不得 seek');
    assert.ok(Number.isNaN(env.media.dur), '测试前置：元数据尚未到达');
    assert.ok(env.store.getCalls.includes('k1'), '续播读取的进度键必须是本次起播 id');

    env.fireMetadata();
    assert.equal(env.media.cur, 42, '元数据就绪后应落到历史进度 42s');
    assert.equal(env.media.seeks, 1, '只应 seek 一次');

    env.fireMetadata(); // 重复事件不得造成二次跳变
    assert.equal(env.media.cur, 42, '重复 loadedmetadata 不得改变位置');
    assert.equal(env.media.seeks, 1, '重复 loadedmetadata 不得重复 seek');
  } finally {
    env.dom.window.close();
  }
});

// ---------------------------------------------------------------- 本地文件 openFile

test('openFile：本地文件同样在元数据就绪后由历史进度续播', () => {
  const env = buildEnv({ defaultProgress: { position: 7, duration: 300 } });
  try {
    env.SFV.player.openFile({ name: 'a.mp4', path: 'C:\\media\\a.mp4' });
    assert.equal(env.media.seeks, 0, 'openFile 也不得在元数据就绪前落点');

    env.fireMetadata();
    assert.equal(env.media.cur, 7, 'openFile 应在元数据就绪后落到历史进度 7s');
    assert.equal(env.media.seeks, 1, 'openFile 只应 seek 一次');
  } finally {
    env.dom.window.close();
  }
});

// ---------------------------------------------------------------- HLS 路径（prepareForPlay + source.open）

test('HLS 路径（source.open → prepareForPlay）：prepareForPlay 不提前落点，MANIFEST_PARSED 后一次性 seek', async () => {
  const env = buildEnv({ defaultProgress: { position: 95, duration: 600 } });
  try {
    // 加载三源适配层（core + adapter），并桩掉 hls.js 挂载：只验证准备阶段的时序
    env.win.eval(read('public/video/source-adapter-core.js'));
    env.win.StellaflixVideo.sourceAdapterHls = {
      attachHls: () => Promise.resolve(true),
      destroy: () => {},
    };
    env.win.eval(read('public/video/source-adapter.js'));

    const opened = env.SFV.source.open({
      url: 'https://cdn.example.com/v/index.m3u8',
      id: 'kz1',
      title: 'HLS 片',
    });
    assert.equal(opened && typeof opened.then, 'function', 'HLS 分支应返回 Promise（attachHls 桩）');
    await opened;

    assert.equal(env.media.seeks, 0, 'HLS prepareForPlay 阶段不得落点（hls.js 尚未 attach/解析清单）');

    // 模拟 hls.js 解析完清单、media 元素触发 loadedmetadata（MANIFEST_PARSED 之后）
    env.fireMetadata();
    assert.equal(env.media.cur, 95, 'HLS 元数据就绪后应落到历史进度 95s');
    assert.equal(env.media.seeks, 1, 'HLS 只应 seek 一次');

    env.fireMetadata();
    assert.equal(env.media.seeks, 1, 'HLS 重复 loadedmetadata 不得重复 seek');
  } finally {
    env.dom.window.close();
  }
});

// ---------------------------------------------------------------- 边界与失效守卫

test('durationchange 兜底：loadedmetadata 时 duration 仍非有限，随后 duration 变化再落点', () => {
  const env = buildEnv({ defaultProgress: { position: 42, duration: 600 } });
  try {
    env.SFV.player.openUrl('https://cdn.example.com/hls.mp4', { id: 'mse', title: 'MSE 片' });

    // MSE/HLS 首帧：metadata 已到但 duration 仍是 NaN（直播/清单未给时长）
    env.fireRaw('loadedmetadata');
    assert.equal(env.media.seeks, 0, 'duration 未知时不得落点');

    env.fireRaw('durationchange'); // duration 依旧未知：仍不落点
    assert.equal(env.media.seeks, 0, 'duration 仍非有限时不得落点');

    env.media.dur = 600;
    env.fireRaw('durationchange'); // 时长就绪：兜底落点
    assert.equal(env.media.cur, 42, 'durationchange 应兜底完成续播');
    assert.equal(env.media.seeks, 1, '兜底只应 seek 一次');

    env.fireRaw('durationchange'); // 幂等：不重复 seek
    assert.equal(env.media.seeks, 1, '重复 durationchange 不得重复 seek');
  } finally {
    env.dom.window.close();
  }
});

test('close() 失效守卫：退出后旧会话登记不得生效，且不影响下一次起播', () => {
  const env = buildEnv({
    progressByKey: { a: { position: 11, duration: 600 }, b: { position: 22, duration: 600 } },
    defaultProgress: null,
  });
  try {
    env.SFV.player.openUrl('https://cdn.example.com/a.mp4', { id: 'a', title: 'A' });
    assert.equal(env.media.seeks, 0, '首次起播尚未到元数据阶段');

    env.SFV.player.close(); // playbackSeq++，旧登记失效
    env.fireMetadata();
    env.fireRaw('durationchange');
    assert.equal(env.media.seeks, 0, 'close() 之后旧会话的待跳位置不得生效');
    assert.equal(env.media.cur, 0, 'close() 之后不得出现残留 seek');

    // close() 不应污染新会话：按新进度键正常续播
    env.SFV.player.openUrl('https://cdn.example.com/b.mp4', { id: 'b', title: 'B' });
    env.fireMetadata();
    assert.equal(env.media.cur, 22, 'close() 后的新会话应按自身进度键续播');
    assert.equal(env.media.seeks, 1, '新会话只应 seek 一次');
  } finally {
    env.dom.window.close();
  }
});

test('已看完（position >= duration）：不 seek，从头播放（保持旧语义）', () => {
  const env = buildEnv({ defaultProgress: { position: 600, duration: 600 } });
  try {
    env.SFV.player.openUrl('https://cdn.example.com/b.mp4', { id: 'done', title: '看过的片' });
    env.fireMetadata();
    assert.equal(env.media.seeks, 0, '已看完不得 seek 到结尾前一帧');
    assert.equal(env.media.cur, 0, '已看完应从头播放');
  } finally {
    env.dom.window.close();
  }
});

test('换片失效守卫：上一会话登记的待跳位置不得在新会话生效', () => {
  const env = buildEnv({
    progressByKey: { old: { position: 11, duration: 600 }, next: { position: 22, duration: 600 } },
  });
  try {
    env.SFV.player.openUrl('https://cdn.example.com/old.mp4', { id: 'old', title: '旧片' });
    assert.equal(env.media.seeks, 0, '首次起播尚未到元数据阶段');

    // 元数据到达前快速切到新片（playbackSeq 递增，旧登记失效）
    env.SFV.player.openUrl('https://cdn.example.com/next.mp4', { id: 'next', title: '新片' });
    env.fireMetadata();

    assert.equal(env.media.cur, 22, '必须应用新会话的进度键，而不是旧会话遗留位置');
    assert.equal(env.media.seeks, 1, '旧会话登记不得引发额外 seek');
  } finally {
    env.dom.window.close();
  }
});

// ---------------------------------------------------------------- 死字段静态契约

// 去掉注释行，只对可执行代码断言（说明性注释提到旧字段名是允许的）
function codeOnly(src) {
  return src.split('\n').filter((l) => !/^\s*(\/\/|\/\*|\*)/.test(l)).join('\n');
}

test('play-orchestrator.js 不再制造无消费方的 resumeAt 死字段', () => {
  const orchCode = codeOnly(read('public/video/play-orchestrator.js'));
  assert.ok(!/resumeAt/.test(orchCode), '编排器不得再写入 resumeAt（应删除死字段或明确消费）');
  assert.ok(!/meta\.resumeAt/.test(orchCode), '不得向 meta 注入 resumeAt');

  // 全影视链路源码 grep：不得有其它 resumeAt 生产/消费点（bundles 为生成产物，单独排除）
  const videoDir = path.join(ROOT, 'public', 'video');
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      return e.name === 'bundles' ? [] : walk(p); // 打包产物由源文件生成，不参与源码契约
    }
    return e.name.endsWith('.js') ? [p] : [];
  });
  const leftover = walk(videoDir)
    .filter((f) => !f.endsWith('player.js')) // player.js 内为 _pendingResumePos 等内部命名，不含 resumeAt
    .filter((f) => /resumeAt/.test(codeOnly(fs.readFileSync(f, 'utf8'))));
  assert.deepEqual(leftover, [], '影视链路不得残留 resumeAt 字段：' + leftover.join(', '));
});
