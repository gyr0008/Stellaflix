'use strict';
/**
 * H1：BT 完整播放——音轨/字幕轨道切换桥接契约测。
 * ----------------------------------------------------------------------------
 * 背景：十期实测确认引擎侧音轨切换生效（BBB mp3↔ac3，aid 1→2），但渲染层
 * 无轨道枚举/切换入口（播控条仅换源/关闭/选集），preload 亦无对应便捷方法。
 * 本批做最小能力扩展：
 *   - desktop/ipc-video.js MPV_PROPERTY_ALLOWLIST 增 track-list / aid / sid；
 *   - desktop/preload-video.js player 增 getTracks / setAudioTrack / setSubtitleTrack。
 * 本测覆盖：
 *   1. 白名单包含三项且仍拒危险属性（script/config/object）；
 *   2. get-property 'track-list' 放行并透传；set-property 'aid'/'sid' 放行并透传；
 *      对象值仍被 INVALID_PROPERTY_VALUE 拒绝（结构体注入守卫不放宽）；
 *   3. preload 桥便捷方法到通道 + 属性名的静态映射（后续 UI 接入不得误接通道）。
 *
 * 轨道 id 语义（防 UI 误传）：aid/sid 取 track-list[].id，1-based，video/audio/sub
 * 各自独立编号；getTracks/setAudioTrack/setSubtitleTrack 直接透传该 id（另允许
 * 'no' 关闭字幕），不得传 0-based 数组下标。preload 便捷面目前仅有本测（vm 契约级）
 * 覆盖，真机端到端复验未完成：H1 终跑渲染层桥 track-list/sid 被拒发生在白名单修复
 * 提交之前（见 findings §2.1），修复后未再经真机验证。
 *
 * 运行：node --test tests/h1-track-switch-bridge.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');

// ---------------------------------------------------------------------------
// ipc-video.js vm harness（与「长城」Batch5 同款 stub electron/控制器）
// ---------------------------------------------------------------------------

function makeTrustEnv() {
  const winContents = { isDestroyed: () => false, getURL: () => 'file:///app/index.html' };
  const mainWindow = { isDestroyed: () => false, webContents: winContents };
  const checker = (event) => {
    try {
      if (!event || !event.sender || !mainWindow || mainWindow.isDestroyed()) return false;
      if (event.sender !== mainWindow.webContents || event.sender.isDestroyed()) return false;
      if (event.senderFrame && event.senderFrame.parent) return false;
      const url = (event.senderFrame && event.senderFrame.url) || event.sender.getURL();
      return url === 'file:///app/index.html';
    } catch (_) {
      return false;
    }
  };
  return { checker, trustedEvent: () => ({ sender: winContents, senderFrame: { url: 'file:///app/index.html' } }) };
}

function loadIpcVideo(opts) {
  const o = opts || {};
  const src = fs.readFileSync(path.join(ROOT, 'desktop', 'ipc-video.js'), 'utf8');
  const handlers = {};
  const calls = { getProperty: [], setProperty: [] };
  const mpvCtrlStub = {
    setConfig: () => {},
    setEventBroadcast: () => {},
    createPlayer: () => Promise.resolve({ id: 'mpv-t', pid: 1 }),
    destroyPlayer: () => Promise.resolve(true),
    command: () => Promise.resolve({ data: {} }),
    getProperty: (id, name) => { calls.getProperty.push([id, name]); return Promise.resolve(name === 'track-list' ? [{ id: 1, type: 'audio', selected: true }] : 0); },
    setProperty: (id, name, value) => { calls.setProperty.push([id, name, value]); return Promise.resolve({}); },
    seek: () => Promise.resolve({}),
    stopAndClean: () => Promise.resolve({}),
    resolveMpvAssets: () => ({}),
    listPlayers: () => [],
    createOverlay: () => Promise.resolve({ ok: true, data: {} }),
    destroyOverlay: () => Promise.resolve(true),
    setOverlayRect: () => true,
  };
  const stubs = {
    electron: { ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } } },
    './mpv-controller': mpvCtrlStub,
    './download-manager': { setConfig: () => {}, start: () => Promise.resolve(), addTorrent: () => Promise.resolve({}), listTorrents: () => Promise.resolve([]), getTorrentFiles: () => Promise.resolve([]), deleteTorrent: () => Promise.resolve(true), getProgress: () => Promise.resolve({}) },
    './ffprobe': { setConfig: () => {}, probe: () => Promise.resolve({}) },
    './video-config': { get: () => ({ mpv: {} }) },
    './protocol-adapters': { emby: {}, alist: {}, aliyun: {}, webdav: {} },
  };
  const sandbox = { require: (id) => stubs[id] || {}, console, module: { exports: {} }, __dirname: path.join(ROOT, 'desktop') };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: 'ipc-video.js' });
  sandbox.module.exports.initIpc(o.initOptions || {});
  return { handlers, calls };
}

const CH = {
  get: 'stellaflix-video:mpv-get-property',
  set: 'stellaflix-video:mpv-set-property',
};

test('H1：属性白名单含 track-list/aid/sid，且危险属性仍被拒', async () => {
  const { MPV_PROPERTY_ALLOWLIST } = require('../desktop/ipc-video');
  for (const p of ['time-pos', 'duration', 'pause', 'volume', 'http-header-fields', 'track-list', 'aid', 'sid']) {
    assert.ok(MPV_PROPERTY_ALLOWLIST.has(p), '缺少合法属性：' + p);
  }
  const env = makeTrustEnv();
  const { handlers, calls } = loadIpcVideo({ initOptions: { isTrustedSender: env.checker } });
  for (const name of ['script', 'config', 'object', 'user-data', 'playlist']) {
    const before = calls.getProperty.length;
    const r = await handlers[CH.get](env.trustedEvent(), { id: 'mpv-1', name });
    assert.strictEqual(r.ok, false, '应被拒：' + name);
    assert.strictEqual(calls.getProperty.length, before, '被拒请求不得触达控制器');
  }
});

test('H1：get-property track-list 放行并透传；set-property aid/sid 放行并透传', async () => {
  const env = makeTrustEnv();
  const { handlers, calls } = loadIpcVideo({ initOptions: { isTrustedSender: env.checker } });

  const g = await handlers[CH.get](env.trustedEvent(), { id: 'mpv-h1', name: 'track-list' });
  assert.strictEqual(g.ok, true, 'track-list 应放行');
  assert.deepStrictEqual(g.data, [{ id: 1, type: 'audio', selected: true }], '返回值须为控制器原始值');
  assert.deepStrictEqual(calls.getProperty, [['mpv-h1', 'track-list']]);

  const s1 = await handlers[CH.set](env.trustedEvent(), { id: 'mpv-h1', name: 'aid', value: 2 });
  assert.strictEqual(s1.ok, true, 'aid 应放行');
  const s2 = await handlers[CH.set](env.trustedEvent(), { id: 'mpv-h1', name: 'sid', value: 3 });
  assert.strictEqual(s2.ok, true, 'sid 应放行');
  assert.deepStrictEqual(calls.setProperty, [
    ['mpv-h1', 'aid', 2],
    ['mpv-h1', 'sid', 3],
  ]);

  // 字符串形态的 track id 同样放行（mpv 允许 "yes"/"no"/数字串）
  const s3 = await handlers[CH.set](env.trustedEvent(), { id: 'mpv-h1', name: 'sid', value: 'no' });
  assert.strictEqual(s3.ok, true, 'sid=no 字符串应放行');

  // 结构体注入守卫不放宽：对象值仍拒
  const bad = await handlers[CH.set](env.trustedEvent(), { id: 'mpv-h1', name: 'aid', value: { id: 9 } });
  assert.strictEqual(bad.ok, false);
  assert.strictEqual(bad.error, 'INVALID_PROPERTY_VALUE');
});

test('H1：preload 便捷方法到通道+属性名的静态映射', () => {
  const src = fs.readFileSync(path.join(ROOT, 'desktop', 'preload-video.js'), 'utf8');
  assert.ok(/getTracks:\s*\(id\)\s*=>\s*ipcRenderer\.invoke\(\s*CHANNELS\.mpvGetProperty,\s*\{\s*id,\s*name:\s*'track-list'\s*\}\s*\)/.test(src),
    'getTracks 必须经 mpv-get-property 通道读 track-list');
  assert.ok(/setAudioTrack:\s*\(id,\s*trackId\)\s*=>\s*ipcRenderer\.invoke\(\s*CHANNELS\.mpvSetProperty,\s*\{\s*id,\s*name:\s*'aid',\s*value:\s*trackId\s*\}\s*\)/.test(src),
    'setAudioTrack 必须经 mpv-set-property 通道写 aid');
  assert.ok(/setSubtitleTrack:\s*\(id,\s*trackId\)\s*=>\s*ipcRenderer\.invoke\(\s*CHANNELS\.mpvSetProperty,\s*\{\s*id,\s*name:\s*'sid',\s*value:\s*trackId\s*\}\s*\)/.test(src),
    'setSubtitleTrack 必须经 mpv-set-property 通道写 sid');
});

test('H1：渲染层桥静态扫描——public/video 未出现新的未登记属性名', () => {
  const { MPV_PROPERTY_ALLOWLIST } = require('../desktop/ipc-video');
  const dir = path.join(ROOT, 'public', 'video');
  const used = new Set();
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js'))) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const m of text.matchAll(/\.setProperty\(\s*playerId\s*,\s*'([^']+)'/g)) used.add(m[1]);
    for (const m of text.matchAll(/\.getProperty\(\s*playerId\s*,\s*'([^']+)'/g)) used.add(m[1]);
    for (const m of text.matchAll(/pollOne\(\s*'([^']+)'/g)) used.add(m[1]);
  }
  for (const p of used) assert.ok(MPV_PROPERTY_ALLOWLIST.has(p), '属性不在白名单：' + p);
});
