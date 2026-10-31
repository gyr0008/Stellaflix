'use strict';
/*
 * tests/helpers/folia-bridge-harness.js — 12-folia 桥接端到端工装（Task 4 建，Task 5/6 复用）。
 *
 * 为什么要单独成文件：Task 5（handle() 30 个 case + onMessage 闸）与 Task 6（setInterface/挂载/chrome）
 * 要用同一套 vm 夹具，写两遍必然分叉。
 *
 * 已如实登记的工装局限（只有 Task 9 真机浏览器验收能覆盖）：
 *   ① frame.contentWindow.postMessage 桩成「同步 push 进 ctx.__messages」——真实 postMessage 的
 *      origin 校验、结构化克隆、异步派发、MessageEvent 语义都没有复刻。这是桥接侧**唯一**的观测口。
 *   ② document.createElement('iframe') 只给断言用得上的最小面（contentWindow / contentDocument /
 *      setAttribute / style / addEventListener / classList / remove），没有 DOM 语义。
 *      contentWindow.postMessage 是同步入 __messages 的桩；产物侧 document 带 add/removeEventListener
 *      记账（Task 4 修复轮补的，原先没有 —— Task 6 的 chrome 监听一挂就会 TypeError），但不派发事件。
 *   ③ setTimeout/clearTimeout 是「记录回调、由测试手动推进」的可控假定时器（比 brief 的 () => 0
 *      多一点能力，供 Task 5 驱动 tick / flushTrackChanges 去抖）。
 *   ④ 宿主函数（songCoverSrc / getPlaybackCurrentSeconds / …）与曲库是桩，不是真实模块；桩的语义按
 *      本仓真实实现写（06-lyrics/04-progress-seek.js:137-147、05-playback/01-cover-custom-map.js:242）。
 */

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..', '..');
const SHIMS_PATH = path.join(ROOT, 'public', 'js', 'modules', '12-folia', '00-folia-host-shims.js');
const HOST_PATH = path.join(ROOT, 'public', 'js', 'modules', '12-folia', '01-folia-host.js');
// Task 5d：保序往返要用**真** store（03b 的 replaceSongs 就是被测入口），可选拼进同一个 context。
const STORE_PATH = path.join(ROOT, 'public', 'js', 'modules', '05-playback', '03b-local-playlist-store.js');

function readSource(abs) {
  // 缺文件直接 ENOENT —— 「01-folia-host.js 还没写」就是 RED 的成因，不要在工装里兜底。
  return fs.readFileSync(abs, 'utf8');
}

// 拼接后的桥接源码：适配层在前、桥接核心在后（与 bundle 段序一致，同一 vm context 共享全局）。
// opts.realStore → 最前面再拼 03b 本地歌单 store（保序写回的真实现，替代 localPlaylistStore 桩）。
function sources(opts) {
  const o = opts || {};
  return (o.realStore ? readSource(STORE_PATH) + '\n' : '')
    + readSource(SHIMS_PATH) + '\n' + readSource(HOST_PATH);
}

// 可控假定时器：回调不自动跑，测试里 __advanceTimers() 手动推进。
function makeTimers() {
  const pending = new Map();
  const intervals = new Map();
  let nextId = 1;
  return {
    setTimeout: (cb) => { const id = nextId++; pending.set(id, cb); return id; },
    clearTimeout: (id) => { pending.delete(id); },
    setInterval: (cb) => { const id = nextId++; intervals.set(id, cb); return id; },
    clearInterval: (id) => { intervals.delete(id); },
    advance: () => {
      const cbs = Array.from(pending.values());
      pending.clear();
      cbs.forEach((cb) => { try { cb(); } catch (e) { /* 回调内错误由被测代码自己负责，工装不吞断言 */ } });
      return cbs.length;
    },
    pending: () => pending.size,
    tick: () => intervals.size,
  };
}

function makeClassList(state) {
  const store = state || {};
  return {
    add: (c) => { store[c] = true; },
    remove: (c) => { store[c] = false; },
    toggle: (c, force) => { store[c] = force === undefined ? !store[c] : !!force; },
    contains: (c) => !!store[c],
  };
}

// 宿主 DOM 契约夹具（SPEC §4.2）：四个 id 靶点 + querySelectorAll 空集。
// 测试可以整体替换 ctx.__elements（brief 的通道闸用例就是这么写的），所以必须按 id 动态查。
//
// Task 4 修复轮统一补齐能力面（Task 5/6 的盲 TypeError 预防，不改任何断言语义）：
//   · 四个夹具一律带 classList —— updateStatus()（参照库 L313-318）对 'folia-load-status' 和
//     'folia-interface' 都调 classList.toggle，而 setInterface()/chrome（Task 6）会对更多节点调它；
//     原先 'desktop-window-shell' 与 'file-input' 没有 classList，一被碰到就是 undefined 报错。
//   · 一律带 children / setAttribute / removeAttribute / style，供 setOriginalVisualsVisible()
//     的 Array.prototype.forEach.call(shell.children, …) 与安全写法直接跑空集。
//   注意：整块替换 ctx.__elements 的用例（如 e2e 第 1 条的内联字面量）绕过了这里，自带的那份缺什么
//   就是什么 —— 现状无害（onMessage 第一道闸 `if (!frame …)` 在 updateStatus 之前就 return），
//   但 Task 6 若让那条真挂载 iframe，它必须换成 H.makeElements()。
function makeElementFixture(extra) {
  return Object.assign({
    id: '',
    textContent: '',
    hidden: false,
    style: {},
    children: [],
    classList: makeClassList(),
    setAttribute: () => {},
    removeAttribute: () => {},
  }, extra || {});
}

function makeElements() {
  return {
    'folia-interface': makeElementFixture({ id: 'folia-interface', hidden: true,
      appendChild: function (el) { this.children.push(el); } }),
    'folia-load-status': makeElementFixture({ id: 'folia-load-status' }),
    'desktop-window-shell': makeElementFixture({ id: 'desktop-window-shell', querySelectorAll: () => [] }),
    'file-input': makeElementFixture({ id: 'file-input', click: () => {} }),
  };
}

/* ------------------------------------------------- specialLikedKeyTruthTable */

// Task 5f（评审 MI-2）：身份 key 的**唯一口径**。旧工装把 specialLikedSongKey 桩成「裸 localKey」，
// 于是 `local-path:` / `local-meta:` / `online:` 三个身份分支在测试里根本打不出来 —— 池外成员
// 被占位对象覆写落盘那条数据销毁（BL-1）正是被这条路掩盖的。
// 前三个函数逐字复刻 21-local-special-liked.js:12-50；online 身份按 06-track-detail-lyrics-actions.js:1258-1262
// 的 provider:id 规则取形状（真实实现还要认平台字段，这里只保证「在线成员拿得到 online: 前缀」）。
const spPath = (song) => String((song && (song.localFilePathAbsolute || song.localPath
  || (song.localFile && song.localFile.name))) || '').replace(/\\/g, '/').toLowerCase();
const spIsLocal = (song) => {
  if (!song) return false;
  if (song.type === 'local' || song.source === 'local' || song.provider === 'local') return true;
  return !!(song.localKey || song.localFilePathAbsolute);
};
const spAccountStateKey = (song) => {
  const provider = String((song && (song.provider || song.source)) || '').toLowerCase();
  const id = String((song && (song.id || song.songId || song.trackId)) || '');
  return provider && id ? provider + ':' + id : '';
};
const spKey = (song) => {
  if (!song) return '';
  if (spIsLocal(song)) {
    if (song.localKey) return 'local-key:' + String(song.localKey);
    const path = spPath(song);
    if (path) return 'local-path:' + path;
    return 'local-meta:' + String(song.name || song.title || '') + '|' + String(song.artist || song.albumArtist || '');
  }
  const online = spAccountStateKey(song);
  return online ? 'online:' + online : '';
};
const spRef = (song) => ({
  key: spKey(song),
  path: spIsLocal(song) ? spPath(song) : '',
  name: String((song && (song.name || song.title)) || ''),
  artist: String((song && (song.artist || song.albumArtist)) || ''),
});

/* ------------------------------------------------------------ installHostStubs */

// Task 5d：桥接消费的宿主符号里，有一批由本仓 05-playback / platform-playlist-import 提供
// （cloneSong、playQueueAt、setVolume、toggleLikeSong、openLocalFolderImport、渲染与落盘…），
// 而工装只拼 12-folia 两段 —— 缺一个就整条命令打成 HOST_NOT_READY，不变量根本没有行为可钉。
// 桩补在工装，绝不补进 01-folia-host.js（那是参照库 1:1 端口，受 fidelity 测试保护）。
// 三条纪律：
//   ① 只在名字确实缺席时落桩：baseDeps 与测试显式传入的桩永远优先（Object.assign 先于本函数）。
//   ② 语义照本仓真实实现（每条注明出处），空壳桩会让「不该动 audio」这类断言假绿。
//   ③ 每次调用记账进 ctx.__hostCalls（{name,args}）：「桥接一次都没碰播放」只能靠记账断言。
function installHostStubs(ctx) {
  const calls = (ctx.__hostCalls = ctx.__hostCalls || []);
  const liked = (ctx.__likedRefs instanceof Map) ? ctx.__likedRefs : (ctx.__likedRefs = new Map());
  const songKey = (song) => String((song && (song.localKey || song.id)) || '');
  // 21-local-special-liked.js:43-50：引用是 {key,path,name,artist} **对象**，不是裸字符串 ——
  // 桥接的 setPlaylistTracks 把这批对象原样塞进 songRefs 再交给 writeLocalPlaylists，
  // 桩回成字符串就等于替被测代码省掉了一次解构，形状必须照真实现（同文件头 ② 的口径）。
  const refOf = (song) => ({
    key: songKey(song),
    path: String((song && (song.localFilePathAbsolute || song.localPath)) || ''),
    name: String((song && (song.name || song.title)) || ''),
    artist: String((song && (song.artist || song.albumArtist)) || ''),
  });
  const refKey = (ref) => String((ref && typeof ref === 'object' ? ref.key : ref) || '');
  const record = (name, args) => { calls.push({ name: name, args: Array.prototype.slice.call(args || []) }); };
  if (typeof ctx.__callsOf !== 'function') {
    ctx.__callsOf = (name) => calls.filter((c) => !name || c.name === name).map((c) => c.args);
    ctx.__called = (name) => ctx.__callsOf(name).length;
  }
  const host = (name) => (typeof ctx[name] === 'function' ? ctx[name] : null);
  const stubs = {
    // 06-track-detail-lyrics-actions.js:1731（Object.assign 浅拷 + 封面水合，水合在这里不参与语义）
    cloneSong: (song) => (song && typeof song === 'object' ? Object.assign({}, song) : song || null),
    // 13-playback-start-audio.js:932：真正会加载/播放音频的唯一入口
    playQueueAt: async function (idx, opts) {
      record('playQueueAt', arguments);
      const queue = ctx.playQueue || [];
      if (idx < 0 || idx >= queue.length) return false;
      ctx.currentIdx = idx;
      ctx.currentLocalSong = queue[idx];
      const audio = ctx.audio;
      if (audio) {
        audio.paused = false;
        if (!audio.src) audio.src = 'blob:played-' + songKey(queue[idx]);
        if (typeof audio.play === 'function') { try { await audio.play(); } catch (e) { } }
      }
      return true;
    },
    // 14-player-controls.js:628 / :652（shuffle 下的 skipShuffleOrder 选项与本题无关，只搬下标）
    nextTrack: function () {
      record('nextTrack', arguments);
      const queue = ctx.playQueue || [];
      if (!queue.length) return;
      ctx.currentIdx = (Number(ctx.currentIdx) + 1 + queue.length) % queue.length;
      const fn = stubs.playQueueAt;
      return fn(ctx.currentIdx, { manual: true });
    },
    prevTrack: function () {
      record('prevTrack', arguments);
      const queue = ctx.playQueue || [];
      if (!queue.length) return;
      ctx.currentIdx = (Number(ctx.currentIdx) - 1 + queue.length) % queue.length;
      return stubs.playQueueAt(ctx.currentIdx, { manual: true });
    },
    // 14-player-controls.js:539：只翻 audio.paused / play() / pause()
    togglePlay: async function () {
      record('togglePlay', arguments);
      const audio = ctx.audio;
      if (!audio) return;
      if (audio.paused) {
        audio.paused = false;
        if (typeof audio.play === 'function') { try { await audio.play(); } catch (e) { } }
      } else {
        audio.paused = true;
        if (typeof audio.pause === 'function') audio.pause();
      }
    },
    // 08-audio-graph-controls.js:605-611：targetVolume 夹紧、>0.01 才记 lastNonZeroVolume
    setVolume: function (value) {
      record('setVolume', arguments);
      const next = Math.max(0, Math.min(1, Number(value) || 0));
      ctx.targetVolume = next;
      if (next > 0.01) ctx.lastNonZeroVolume = next;
      if (ctx.audio) ctx.audio.volume = next;
    },
    // 21-local-special-liked.js:160-175（本地歌走「特别喜欢」表 + 同步 SQLite favorite）
    toggleLikeSong: async function (song) {
      record('toggleLikeSong', arguments);
      const key = songKey(song);
      if (!key) return false;
      const db = host('syncLocalLibraryDbFavorite');
      if (liked.has(key)) {
        liked.delete(key);
        if (db) db(song, false);
        return false;
      }
      liked.set(key, refOf(song));
      if (db) db(song, true);
      return true;
    },
    specialLikedSongRef: (song) => refOf(song),
    readSpecialLikedSongRefs: () => Array.from(liked.values()),
    writeSpecialLikedSongRefs: function (refs) {
      record('writeSpecialLikedSongRefs', arguments);
      liked.clear();
      (Array.isArray(refs) ? refs : []).forEach((ref) => { const k = refKey(ref); if (k) liked.set(k, ref); });
      return true;
    },
    isSpecialLikedSong: (song) => liked.has(songKey(song)),
    // 21-local-special-liked.js:125：按引用表回曲池对象（桥接拿它做 previous.concat(source) 差集）
    getSpecialLikedSongs: () => (ctx.__songs || []).filter((song) => liked.has(songKey(song))),
    syncLocalLibraryDbFavorite: function (song, value) { record('syncLocalLibraryDbFavorite', [songKey(song), !!value]); },
    updateLikeButtons: function () { record('updateLikeButtons', arguments); },
    // platform-playlist-import.js:531-535（真实现委托 openHomeLocalImport；这里两者都留痕）
    openLocalFolderImport: async function () {
      record('openLocalFolderImport', arguments);
      const open = host('openHomeLocalImport');
      if (open) open();
      return { ok: true };
    },
    // 渲染/落盘/游标这一层在工装里没有 DOM 与音频图，只留调用痕迹（桥接的「不该调」断言用得上）
    clearLocalLibraryPassiveQueue: function () { record('clearLocalLibraryPassiveQueue', arguments); },
    safeRenderQueuePanel: function () { record('safeRenderQueuePanel', arguments); },
    safeShelfRebuild: function () { record('safeShelfRebuild', arguments); },
    savePlaybackSession: function () { record('savePlaybackSession', arguments); return true; },
    syncBeatMapPlaybackCursor: function () { record('syncBeatMapPlaybackCursor', arguments); },
  };
  for (const name of Object.keys(stubs)) {
    if (typeof ctx[name] !== 'function') ctx[name] = stubs[name];
  }
  return ctx;
}

/* ---------------------------------------------------------------- makeFrame */

// makeFrame(src?, deps?)：把（默认 = 适配层 + 桥接核心）跑进一个新 vm context，
// 返回 context 本体（ctx.window === ctx，故 window.* 与 ctx.* 同一份）。
function makeFrame(src, deps) {
  if (typeof src === 'object' && src !== null && arguments.length === 1) {
    deps = src; src = undefined;
  }
  const timers = makeTimers();
  const ctx = {
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    console: { log: () => {}, warn: () => {}, error: () => {} },
    Error, JSON, Math, Number, Object, String, Array, Date, Map, Set, WeakMap, WeakSet, Promise, RegExp,
    Uint8Array, ArrayBuffer, Buffer,
    Blob: class { constructor(parts) { this.parts = parts; } },
    URL: { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} },
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    performance: { now: () => 0 },
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    navigator: { userAgent: 'node' },
    devicePixelRatio: 1,
    innerWidth: 1280,
    innerHeight: 720,
  };
  ctx.window = ctx;
  ctx.self = ctx;
  ctx.global = ctx;
  // 注入宿主状态/宿主函数桩（必须在 createContext 之前挂好：桥接核心按值读 window.audio 等）。
  Object.assign(ctx, deps || {});

  ctx.localStorage = (() => {
    const m = new Map();
    return {
      getItem: (k) => (m.has(k) ? m.get(k) : null),
      setItem: (k, v) => m.set(k, String(v)),
      removeItem: (k) => m.delete(k),
    };
  })();
  ctx.location = { origin: 'http://127.0.0.1:3999', protocol: 'http:', href: 'http://127.0.0.1:3999/' };

  const listeners = [];
  ctx.addEventListener = (t, fn) => { if (t === 'message') listeners.push(fn); };
  ctx.__messageListeners = listeners;

  ctx.__elements = makeElements();
  // Task 5d：importFiles 的唯一可观测副作用就是点这一下（01-folia-host.js:754 input.click()）。
  ctx.__fileClicks = 0;
  if (ctx.__elements['file-input']) ctx.__elements['file-input'].click = () => { ctx.__fileClicks++; };
  ctx.__frames = [];
  ctx.document = {
    documentElement: { classList: makeClassList(), style: {}, setAttribute: () => {}, lang: 'zh-CN' },
    body: { classList: makeClassList(), style: {}, appendChild: () => {}, setAttribute: () => {}, contains: () => false },
    createElement: (tag) => {
      if (String(tag).toLowerCase() === 'iframe') {
        const frame = {
          tagName: 'IFRAME',
          id: '',
          title: '',
          src: '',
          style: {},
          classList: makeClassList(),
          attributes: {},
          setAttribute: function (k, v) { this.attributes[k] = String(v); },
          removeAttribute: function (k) { delete this.attributes[k]; },
          addEventListener: function (t, fn) {
            (frame.__listeners[t] = frame.__listeners[t] || []).push(fn);
          },
          __listeners: {},
          contentWindow: null,
          // Task 5c 预补（Task 6 交接件）：setInterface('folia') 收尾有 `if (frame) frame.focus()`
          //（参照库 :545 一带），缺它就在 Task 6 挂载链尾 TypeError 并污染 __mountError 记账。
          focus: function () {},
          remove: function () { ctx.__frames = ctx.__frames.filter(f => f !== frame); },
        };
        // 观测口：宿主 post() 的每一条报文都进 __messages（真实语义局限见文件头 ①）。
        const frameDoc = {
          body: { classList: makeClassList(), style: {} },
          head: { appendChild: () => {} },
          querySelector: () => null,
          querySelectorAll: () => [],
          getElementById: () => null,
          createElement: () => ({ style: {}, setAttribute: () => {}, appendChild: () => {} }),
          documentElement: { classList: makeClassList(), style: {}, setAttribute: () => {} },
          // Task 6 补齐：chrome 自动隐藏要在产物侧 document 上挂/摘 pointer 监听
          //（参照库 L482-484 frameActivityDoc.removeEventListener('pointermove', …)）。
          // 缺了它就是 Task 6 一挂载立刻 TypeError；这里只记账、不模拟事件派发。
          __listeners: {},
          addEventListener: function (t, fn) { (this.__listeners[t] = this.__listeners[t] || []).push(fn); },
          removeEventListener: function (t, fn) {
            this.__listeners[t] = (this.__listeners[t] || []).filter((f) => f !== fn);
          },
        };
        frame.contentWindow = {
          postMessage: (msg) => { ctx.__messages.push(msg); },
          document: frameDoc,
        };
        // 参照库 L463 先读 frame.contentDocument 再回退 contentWindow.document；真实 iframe 两者同一个 doc，
        // 夹具也照同一个对象给出，免得 Task 6 拿到 undefined 再走回退分支时误判成「没挂上」。
        frame.contentDocument = frameDoc;
        ctx.__frames.push(frame);
        ctx.__frameEl = frame;
        // 挂载即把 contentWindow 认成「报文来源」，否则 onMessage 的 source 校验永远不过（Task 5+）。
        if (!ctx.__frameWindow) ctx.__frameWindow = frame.contentWindow;
        return frame;
      }
      return {
        tagName: String(tag).toUpperCase(),
        style: {},
        classList: makeClassList(),
        attributes: {},
        children: [],
        setAttribute: function (k, v) { this.attributes[k] = String(v); },
        removeAttribute: function (k) { delete this.attributes[k]; },
        appendChild: function (el) { this.children.push(el); },
        addEventListener: () => {},
        remove: () => {},
      };
    },
    getElementById: (id) => (ctx.__elements || {})[id] || null,
    querySelectorAll: () => [],
    querySelector: () => null,
    addEventListener: (t, fn) => { (ctx.__docListeners = ctx.__docListeners || []).push([t, fn]); },
    head: { appendChild: () => {} },
    fullscreenElement: null,
    hidden: false,
    visibilityState: 'visible',
  };

  ctx.__messages = [];
  ctx.__frameWindow = null;
  // 宿主符号桩必须在 runInContext 之前落好：桥接核心的 observeMutation()（01-folia-host.js:869-876）
  // 按「当下 window 上有没有这个函数」决定包不包，晚灌进去的桩会漏掉那层包装、观测面就不一致了。
  installHostStubs(ctx);
  vm.runInContext(src === undefined ? sources() : src, vm.createContext(ctx), { filename: 'folia-host.js' });

  // 产物侧最小夹具：只发 {channel,version,type:'request'}，来源与 origin 走「已挂载」那一套。
  ctx.__deliver = (data, override) => {
    const event = Object.assign({
      data,
      source: ctx.__frameWindow,
      origin: ctx.location.origin,
      storageArea: ctx.localStorage,
    }, override || {});
    listeners.forEach((fn) => fn(event));
    return event;
  };
  ctx.__advanceTimers = timers.advance;
  ctx.__pendingTimers = timers.pending;
  ctx.__intervalCount = timers.tick;
  return ctx;
}

/* ---------------------------------------------------------------- baseDeps */

function makeSongs(count) {
  const songs = [];
  for (let i = 0; i < count; i++) {
    songs.push({
      type: 'local',
      localKey: 'song-' + i,
      id: 'song-' + i,
      name: 'Track ' + i,
      title: 'Track ' + i,
      artist: 'Artist ' + (i % 7),
      album: 'Album ' + (i % 5),
      duration: 180 + (i % 60),
      format: 'flac',
      localFilePathAbsolute: 'C:/music/track-' + i + '.flac',
      cover: '',
    });
  }
  return songs;
}

// 宿主符号桩：语义照本仓真实实现（见文件头 ④）。songs / audio 两个键是「配置」，不是 window 符号。
function baseDeps(opts) {
  const o = opts || {};
  const songs = Array.isArray(o.songList) ? o.songList : makeSongs(typeof o.songs === 'number' ? o.songs : 2);
  const audio = o.audio || {
    currentTime: 0, duration: 0, paused: true, ended: false, src: '',
    volume: 1, muted: false, playbackRate: 1,
    play: () => Promise.resolve(), pause: () => {},
  };
  // 收藏态一处真相（Task 5d）：liked 是 key → 引用对象 的 Map，与 installHostStubs 的桩共用，
  // 「桥接 toggleLike → isSpecialLikedSong 翻转」才不是两个各说各话的桩。
  // 引用形状照 21-local-special-liked.js:43-50（{key,path,name,artist}），不是裸字符串。
  const keyOf = (song) => String((song && (song.localKey || song.id)) || '');
  const refOf = (song) => ({
    key: keyOf(song),
    path: String((song && (song.localFilePathAbsolute || song.localPath)) || ''),
    name: String((song && (song.name || song.title)) || ''),
    artist: String((song && (song.artist || song.albumArtist)) || ''),
  });
  const refKeyOf = (ref) => String((ref && typeof ref === 'object' ? ref.key : ref) || '');
  const liked = new Map();
  (Array.isArray(o.likedRefs) ? o.likedRefs : []).forEach((ref) => {
    const key = refKeyOf(ref);
    if (key) liked.set(key, typeof ref === 'object' && ref !== null ? ref : refOf({ localKey: key }));
  });
  const deps = {
    audio,
    playQueue: o.playQueue || songs.slice(),
    currentIdx: typeof o.currentIdx === 'number' ? o.currentIdx : 0,
    currentLocalSong: o.currentLocalSong !== undefined ? o.currentLocalSong : songs[0],
    targetVolume: 1,
    lastNonZeroVolume: 1,
    playMode: 'loop',
    lyricsLines: [],
    customCoverMap: {},
    songCustomCoverKey: (song) => (song && song.localKey) || '',
    audioCtx: null,
    analyser: null,
    localPlaylistStore: null,
    __likedRefs: liked,
    // 曲库：每次新建数组（与真实 13-local-library-engine.js:131-138 同形）；
    // revision 稳定 → 适配层按 revision 缓存同一引用（12-folia/00:129-152）。
    getLocalLibraryTracks: () => songs.slice(),
    getLocalLibraryStats: () => ({ ready: true, revision: o.revision === undefined ? 7 : o.revision, rootCount: 1, trackCount: songs.length }),
    // Task 5f（评审 MI-2）：把 21 的真值表补齐。旧桩只有 localKey 一支，`local-path:`/`local-meta:`/
    // `online:` 三支在测试里根本产不出来 → 「曲池解析不到的成员」这条分支不可达，
    // BL-1（池外成员被占位对象覆写落盘、名字/封面/时长全丢）因此一路绿灯。
    // 带 localKey 的本地歌仍交裸 localKey（投影 id 与既有断言按它，适配层 canonicalRefKey 会归一）；
    // 其余身份一律走 spKey（与 21-local-special-liked.js:32-42 同口径）。
    specialLikedSongKey: (song) => ((song && song.localKey) ? String(song.localKey) : spKey(song)),
    // Task 5e（m3）：ref 侧对带 localKey 的本地歌保持 `local-key:` 前缀（21:43-50 的真实形状），
    // 桥接 :745 把这批对象原样塞进 list.songRefs，写回侧必须按规范 key 交付，M3 才有得比对。
    specialLikedSongRef: (song) => Object.assign({}, spRef(song), {
      key: song && song.localKey ? 'local-key:' + song.localKey : spKey(song),
    }),
    readSpecialLikedSongRefs: () => Array.from(liked.values()),
    writeSpecialLikedSongRefs: (refs) => {
      liked.clear();
      (Array.isArray(refs) ? refs : []).forEach((ref) => {
        const key = refKeyOf(ref);
        if (key) liked.set(key, typeof ref === 'object' && ref !== null ? ref : refOf({ localKey: key }));
      });
      return true;
    },
    isSpecialLikedSong: (song) => liked.has(keyOf(song)),
    getSpecialLikedSongs: () => songs.filter((song) => liked.has(keyOf(song))),
    songCoverSrc: (song) => (song && song.cover) || '',
    playbackDurationFromSong: (song) => (song && Number(song.duration)) || 0,
    getPlaybackCurrentSeconds: () => (Number.isFinite(audio.currentTime) && audio.currentTime > 0 ? audio.currentTime : 0),
    getPlaybackDurationSeconds: () => (Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0),
    scheduleMainRendererViewportRefresh: () => {},
    __songs: songs,
  };
  // 其余显式传入的键原样覆盖（bootHost({ audio: {...} }) 走的就是这条）。
  // realStore 是工装自己的拼源开关，不进 context。
  for (const key of Object.keys(o)) {
    if (key === 'songs' || key === 'songList' || key === 'revision' || key === 'realStore') continue;
    deps[key] = o[key];
  }
  return deps;
}

/* ------------------------------------------------------------------ bootHost */

// bootHost(deps?)：适配层 + 桥接核心同一 context，并把宿主符号桩灌进去。
// 挂载：桥接核心的 ensureFrame() 只由 setInterface()（参照库 L529，Task 6 段落）调用，
// 故这里在产品 API 存在时走产品自己的入口挂载 iframe —— 没有就原样返回未挂载的 context，
// 让「闸/handler/setInterface 尚未移植」如实表现为「无响应」而不是工装偷偷代劳。
// Task 5c 修正：实参原写 'stellaflix'，但按参照库 :528-529（`var next = mode === 'folia'; if (next) ensureFrame();`）
// 该值永不触发挂载，与上面注释声明的意图矛盾；改 'folia' 让 Task 6 落地 setInterface 后本钩子真的挂上
//（e2e 用例 2-4 与冒烟条等的就是这一步）。Task 5c 交付态 StellaflixFoliaHost 尚不存在，本改动无副作用。
function bootHost(deps) {
  const o = deps || {};
  const ctx = makeFrame(sources({ realStore: !!o.realStore }), baseDeps(o));
  const host = ctx.StellaflixFoliaHost;
  if (host && typeof host.setInterface === 'function') {
    try {
      host.setInterface('folia');
    } catch (e) {
      ctx.__mountError = e;
    }
  }
  return ctx;
}

/* ---------------------------------------------------------------------- call */

let seq = 0;

// call(ctx, method, params?, opts?)：发一条 request 报文，等 __messages 里同 id 的 response。
// 有界等待（默认 2000ms）：桥接侧还没移植 onMessage 时必须清晰报错，不能把测试挂死。
async function call(ctx, method, params, opts) {
  const o = opts || {};
  const id = o.id || ('req-' + (++seq));
  const packet = {
    channel: o.channel === undefined ? 'stellaflix-folia' : o.channel,
    version: o.version === undefined ? 1 : o.version,
    type: o.type || 'request',
    id: id,
    method: method,
    params: params || {},
  };
  ctx.__deliver(packet, o.event);
  const timeoutMs = o.timeoutMs === undefined ? 2000 : o.timeoutMs;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const reply = (ctx.__messages || []).find((m) => m && m.id === id && m.type === 'response');
    if (reply) {
      if (reply.ok !== true) {
        const err = new Error(method + ' 返回失败：' + ((reply.error && reply.error.message) || JSON.stringify(reply.error)));
        err.code = reply.error && reply.error.code;
        err.reply = reply;
        throw err;
      }
      return reply.result;
    }
    if (Date.now() >= deadline) {
      throw new Error('桥接无响应：' + method + '（id=' + id + '，' + timeoutMs + 'ms 内 __messages 没有同 id 的 response；'
        + '已收到报文 ' + (ctx.__messages || []).length + ' 条，message 监听器 ' + (ctx.__messageListeners || []).length + ' 个）');
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

module.exports = {
  ROOT,
  SHIMS_PATH,
  HOST_PATH,
  readSource,
  sources,
  makeFrame,
  makeElements,
  makeElementFixture,
  makeClassList,
  makeTimers,
  makeSongs,
  baseDeps,
  bootHost,
  call,
};
