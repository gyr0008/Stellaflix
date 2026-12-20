'use strict';
/**
 * 全局播放层测试 harness：node vm + 假 DOM + 假桥加载影视态全局播放模块。
 * ----------------------------------------------------------------------------
 * C4：「汇联」页与队列壳已删除，播控能力收敛为全局层（torrent-playback +
 * global-player + huilian-player-bar）。本 harness 只装载这些幸存模块，
 * 按 index.html SFV_SCRIPTS 实际顺序：huilian-player-bar → torrent-playback → global-player。
 *
 * 选择器支持：#id / .class / TAG 及 [attr]、[attr="v"] 谓词（可与前缀组合，如 .a[data-b="c"]）。
 * 定时器：sandbox.setInterval/clearInterval 由调用方按需替换为登记式假定时器
 * （bar 的 500ms 兜底同步 / torrent-playback 的 2000ms 状态轮询）。
 *
 * 用法：
 *   const { loadPlayer, fire, makeEl } = require('./helpers/huilian-harness');
 *   const t = loadPlayer({ bridge: true });          // 默认 stub 桥
 *   t.sandbox.StellaflixVideo.torrentPlayback.start({ candidate, host: t.body });
 *   const bar = t.sandbox.StellaflixVideo.torrentPlayback._test._getBar();
 *
 * bridge 取值：
 *   null/undefined → 不注入 window.stellaflixVideo（非桌面降级分支）；
 *   true           → 注入默认 stub { player, download, ffmpeg }（桌面分支）；
 *   对象           → 按 { player:{}, download:{}, ffmpeg:{} } 深合并覆盖默认 stub。
 * 默认 stub 与 desktop/preload-video.js 对齐；onEvent 订阅登记进 events 数组并返回退订函数。
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

function makeClassList(el) {
  const set = new Set();
  return {
    add(...names) { names.forEach((n) => set.add(n)); },
    remove(...names) { names.forEach((n) => set.delete(n)); },
    toggle(name, force) {
      const want = force === undefined ? !set.has(name) : !!force;
      if (want) set.add(name); else set.delete(name);
      return want;
    },
    contains(name) { return set.has(name); },
    _set: set,
  };
}

function makeEl(tag) {
  const el = {
    tagName: String(tag).toUpperCase(),
    children: [],
    parent: null,
    style: { setProperty(name, value) { this[name] = value; } },
    attributes: {},
    listeners: {},
    textContent: '',
    disabled: false,
    _innerHTML: '',
    _rect: { x: 0, y: 0, width: 0, height: 0 },
  };
  el.classList = makeClassList(el);
  el.getBoundingClientRect = function () { return Object.assign({}, this._rect); };
  el.appendChild = function (child) { child.parent = this; this.children.push(child); return child; };
  el.removeChild = function (child) {
    const i = this.children.indexOf(child);
    if (i >= 0) this.children.splice(i, 1);
    child.parent = null;
    return child;
  };
  el.setAttribute = function (name, value) {
    this.attributes[name] = String(value);
    if (name === 'class') {
      this.classList._set.clear();
      String(value).split(/\s+/).filter(Boolean).forEach((c) => this.classList.add(c));
    }
  };
  el.getAttribute = function (name) {
    return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null;
  };
  el.addEventListener = function (type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); };
  el.removeEventListener = function (type, fn) {
    const list = this.listeners[type] || [];
    const i = list.indexOf(fn);
    if (i >= 0) list.splice(i, 1);
  };
  el.querySelectorAll = function (selector) {
    const out = [];
    (function walk(node) {
      if (matches(node, selector)) out.push(node);
      node.children.forEach((child) => walk(child));
    })(this);
    return out;
  };
  el.querySelector = function (selector) { return this.querySelectorAll(selector)[0] || null; };
  Object.defineProperty(el, 'innerHTML', {
    get() { return this._innerHTML; },
    set(value) {
      this._innerHTML = value;
      this.children.forEach((c) => { c.parent = null; });
      this.children = [];
    },
  });
  Object.defineProperty(el, 'className', {
    get() { return Array.from(this.classList._set).join(' '); },
    set(value) { this.setAttribute('class', String(value)); },
  });
  Object.defineProperty(el, 'parentNode', { get() { return this.parent; } });
  Object.defineProperty(el, 'parentElement', { get() { return this.parent; } });
  return el;
}

function matches(node, selector) {
  const sel = String(selector).trim();
  const attrRe = /\[([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]+)))?\]/g;
  let base = sel;
  let m;
  while ((m = attrRe.exec(sel))) {
    const value = node.getAttribute(m[1]);
    if (value === null) return false;
    const want = m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4];
    if (want !== undefined && value !== String(want)) return false;
    base = base.replace(m[0], '');
  }
  if (!base) return true;
  if (base[0] === '#') return !!node.attributes && node.attributes.id === base.slice(1);
  if (base[0] === '.') return node.classList && node.classList.contains(base.slice(1));
  return node.tagName === base.toUpperCase();
}

/** 派发假事件（沿用 hex-wall.test.js 约定，自动补 stopPropagation/preventDefault/target）。 */
function fire(el, type, event) {
  const ev = Object.assign({ type, stopPropagation() {}, preventDefault() {}, target: el }, event || {});
  (el.listeners[type] || []).slice().forEach((fn) => fn(ev));
}

function promise(data) { return Promise.resolve({ ok: true, data }); }

/**
 * 默认桥 stub：方法名/返回形状对齐 desktop/preload-video.js 真实暴露面。
 * onEvent 按订阅登记进 events 数组并返回退订函数（真实 preload onEvent 即返回 unsubscribe）。
 */
function defaultBridge(events) {
  const subscribe = (playerId, event, cb) => {
    const sub = { playerId, event, cb, removed: false };
    events.push(sub);
    return () => { sub.removed = true; };
  };
  return {
    player: {
      createOverlay: () => promise({ overlayId: 'ovl-test', playerId: 'mpv-test', pid: 4321, hwnd: '00' }),
      destroyOverlay: (playerId) => promise(!!playerId),
      setBounds: () => promise(true),
      command: () => promise(null),
      getProperty: (_id, name) => promise({ name, data: null }),
      setProperty: () => promise(null),
      seek: () => promise(null),
      stopAndClean: () => promise(true),
      list: () => promise([]),
      onEvent: subscribe,
      onAllEvents: (playerId, cb) => subscribe(playerId, '*', cb),
    },
    download: {
      addTorrent: (opts) => promise(Object.assign({ hash: '' }, opts || {})),
      list: () => promise([]),
      files: () => promise([]),
      progress: () => promise(0),
      delete: () => promise(true),
    },
    ffmpeg: {},
  };
}

function mergeBridge(custom, events) {
  const base = defaultBridge(events);
  if (!custom || typeof custom !== 'object') return base;
  Object.keys(base).forEach((domain) => {
    if (custom[domain] && typeof custom[domain] === 'object') {
      Object.assign(base[domain], custom[domain]);
    }
  });
  return base;
}

/**
 * 装载全局播放层。options.modules 可指定子集：
 *   'torrent' 仅 torrent-playback；'bar' 仅 huilian-player-bar；缺省全部（生产顺序）。
 */
function loadPlayer(options) {
  const opts = options || {};
  const sandbox = {
    console, Math, Number, Array, Object, String, Boolean, Promise, Set, Map, JSON, Date,
    setTimeout, clearTimeout, setInterval, clearInterval, RegExp, Error,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  sandbox.listeners = {};
  sandbox.addEventListener = function (type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); };
  sandbox.removeEventListener = function (type, fn) {
    const list = this.listeners[type] || [];
    const i = list.indexOf(fn);
    if (i >= 0) list.splice(i, 1);
  };

  const body = makeEl('body');
  const docListeners = {};
  sandbox.document = {
    createElement: (tag) => makeEl(tag),
    getElementById: (id) => (body.attributes.id === id ? body : body.querySelector('#' + id)),
    body,
    head: body,
    documentElement: body,
    hidden: false,
    querySelectorAll: (sel) => body.querySelectorAll(sel),
    querySelector: (sel) => (matches(body, sel) ? body : body.querySelector(sel)),
    listeners: docListeners,
    addEventListener: (type, fn) => { (docListeners[type] = docListeners[type] || []).push(fn); },
    removeEventListener: (type, fn) => {
      const list = docListeners[type] || [];
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    },
  };

  vm.createContext(sandbox);

  const uiCalls = [];
  const events = [];
  sandbox.StellaflixVideo = {
    ui: {
      setTitle: (v) => uiCalls.push(['setTitle', v]),
      setBrowseChrome: (v) => uiCalls.push(['setBrowseChrome', v]),
    },
    detail: { toast: (msg) => uiCalls.push(['toast', msg]) },
  };

  if (opts.bridge) sandbox.stellaflixVideo = mergeBridge(opts.bridge === true ? null : opts.bridge, events);
  else sandbox.stellaflixVideo = {};

  const which = opts.modules || 'all';
  // 与 index.html SFV_SCRIPTS 同序：huilian-player-bar → torrent-playback → global-player
  if (which === 'all' || which === 'bar') {
    vm.runInContext(read('public/video/huilian-player-bar.js'), sandbox, { filename: 'huilian-player-bar.js' });
  }
  if (which === 'all' || which === 'torrent') {
    vm.runInContext(read('public/video/torrent-playback.js'), sandbox, { filename: 'torrent-playback.js' });
  }
  if (which === 'all' || which === 'global') {
    vm.runInContext(read('public/video/global-player.js'), sandbox, { filename: 'global-player.js' });
  }

  const host = makeEl('div');
  body.appendChild(host);
  const SFV = sandbox.StellaflixVideo;
  return {
    sandbox, doc: sandbox.document, body, host, events, uiCalls,
    bridge: sandbox.stellaflixVideo || null,
    torrentPlayback: SFV.torrentPlayback || null,
    globalPlayer: SFV.globalPlayer || null,
    bar: SFV.huilianPlayerBar || null,
    /** 当前播放层（torrentPlayback 构建）；无则 null。 */
    layer: () => (SFV.torrentPlayback && SFV.torrentPlayback._test ? SFV.torrentPlayback._test._getLayer() : null),
    /** 当前播控条实例；无则 null。 */
    barInstance: () => (SFV.torrentPlayback && SFV.torrentPlayback._test ? SFV.torrentPlayback._test._getBar() : null),
  };
}

/** 造一个带可视矩形的播放容器（挂到 host 下），供直接驱动 huilianPlayerBar.create。 */
function makeStage(host, rect) {
  const el = makeEl('div');
  el.className = 'huilian-stage';
  el._rect = Object.assign({ x: 0, y: 0, width: 640, height: 360 }, rect || {});
  (host || null) && host.appendChild && host.appendChild(el);
  return el;
}

module.exports = { loadPlayer, makeStage, fire, makeEl };
