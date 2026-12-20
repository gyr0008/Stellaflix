'use strict';

/**
 * tests/router-nav-generic.test.js — router / nav 通用能力钉桩（C5 评审返修补测）
 *
 * 背景：C4/C5 连续删页后，导航只余 home、router 只服务注册机制。为防后续批次把
 * 「删页」误做成「改坏路由」，这里补两条与具体页面无关的通用用例：
 *
 *  ① router.go / leave：切页必须先卸载当前页、清空宿主；leave 清 currentId 且
 *     无当前页时幂等（close() 统一经 leave() 卸载，调用方无需再手动 unmount）。
 *  ② nav：NAV_ITEMS 只渲染 home，不多不少（C4 删汇联、C5 删世界后的收口判据）。
 *
 * 写法：vm 沙盒直接加载 public/video/router.js 与 public/video/nav.js，
 * 不依赖任何已删页面文件，也不触碰真实 DOM。
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// ---------------------------------------------------------------- 最小 DOM 桩
function mkClassList(set) {
  return {
    add(c) { set.add(c); },
    remove(c) { set.delete(c); },
    toggle(c, on) {
      if (on === undefined) { set.has(c) ? set.delete(c) : set.add(c); }
      else if (on) set.add(c);
      else set.delete(c);
    },
    contains(c) { return set.has(c); }
  };
}

function matches(node, selector) {
  // 支持本测试用到的 .class 与 [attr="value"] 两种选择器
  let m = /^\.(.+)$/.exec(selector);
  if (m) return String(node.className || '').split(/\s+/).includes(m[1]);
  m = /^\[([\w-]+)="([^"]*)"\]$/.exec(selector);
  if (m) return node.getAttribute && node.getAttribute(m[1]) === m[2];
  return false;
}

function queryAll(node, selector, out) {
  out = out || [];
  for (const c of node.children || []) {
    if (matches(c, selector)) out.push(c);
    queryAll(c, selector, out);
  }
  return out;
}

function mkNode(tag) {
  const set = new Set();
  const node = {
    tagName: String(tag || '').toUpperCase(), id: '', className: '', type: '',
    title: '', textContent: '', innerHTML: '',
    children: [], parentNode: null,
    style: { setProperty() {}, removeProperty() {} },
    classList: mkClassList(set),
    setAttribute(k, v) { node['attr_' + k] = String(v); if (k === 'data-sfv-nav') node.navKey = String(v); },
    getAttribute(k) { return node['attr_' + k] != null ? node['attr_' + k] : null; },
    appendChild(c) { c.parentNode = node; node.children.push(c); return c; },
    removeChild(c) { const i = node.children.indexOf(c); if (i >= 0) node.children.splice(i, 1); return c; },
    addEventListener() {},
    querySelectorAll(sel) { return queryAll(node, sel); },
    querySelector(sel) { return queryAll(node, sel)[0] || null; }
  };
  return node;
}

function buildSandbox() {
  const body = mkNode('body');
  const document = {
    readyState: 'complete',
    body,
    documentElement: mkNode('html'),
    createElement: mkNode,
    getElementById() { return null; },
    addEventListener() {}
  };
  const listeners = {};
  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    document,
    localStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    innerWidth: 1280,
    innerHeight: 720
  };
  sandbox.window = sandbox;
  sandbox.global = sandbox;
  vm.createContext(sandbox);
  return { sandbox, body, listeners };
}

// ---------------------------------------------------------------- ① router
test('① router.go：先卸载当前页、清空宿主，再挂新页', () => {
  const { sandbox } = buildSandbox();
  vm.runInContext(read('public/video/router.js'), sandbox, { filename: 'router.js' });

  const host = mkNode('div');
  const calls = { aMount: 0, bMount: 0, aUnmount: 0, bUnmount: 0 };
  sandbox.StellaflixVideo.router.register({
    id: 'a', title: 'A',
    mount() { calls.aMount += 1; },
    unmount() { calls.aUnmount += 1; }
  });
  sandbox.StellaflixVideo.router.register({
    id: 'b', title: 'B',
    mount() { calls.bMount += 1; },
    unmount() { calls.bUnmount += 1; }
  });
  sandbox.StellaflixVideo.router.setHost(host);

  const r = sandbox.StellaflixVideo.router;
  r.go('a');
  assert.equal(r.currentId(), 'a');
  assert.equal(host.innerHTML, '');
  assert.equal(calls.aMount, 1);

  r.go('b');
  assert.equal(calls.aUnmount, 1, '切页必须先卸载当前页');
  assert.equal(host.innerHTML, '', '切页必须清空宿主');
  assert.equal(r.currentId(), 'b');
  assert.equal(calls.bMount, 1);
  assert.deepEqual(r.listIds(), ['a', 'b']);
});

test('① router.go：未注册 id 空操作；当前页 unmount 抛错也必须完成切换', () => {
  const { sandbox } = buildSandbox();
  vm.runInContext(read('public/video/router.js'), sandbox, { filename: 'router.js' });

  const host = mkNode('div');
  let mounted = 0;
  sandbox.StellaflixVideo.router.register({
    id: 'a', title: 'A',
    mount() { mounted += 1; },
    unmount() { throw new Error('boom'); }
  });
  sandbox.StellaflixVideo.router.setHost(host);
  const r = sandbox.StellaflixVideo.router;

  assert.doesNotThrow(() => r.go('missing'), '未注册 id 应静默空操作');
  assert.equal(r.currentId(), null);
  assert.equal(mounted, 0);

  r.go('a');
  assert.doesNotThrow(() => r.go('a'), '同页重复 go 不应因 unmount 抛错中断');
  assert.equal(r.currentId(), 'a');
});

test('① router.leave：清 currentId 并卸载当前页；无当前页幂等', () => {
  const { sandbox } = buildSandbox();
  vm.runInContext(read('public/video/router.js'), sandbox, { filename: 'router.js' });

  const host = mkNode('div');
  let unmounted = 0;
  sandbox.StellaflixVideo.router.register({
    id: 'a', title: 'A',
    mount() {},
    unmount() { unmounted += 1; }
  });
  const r = sandbox.StellaflixVideo.router;
  r.setHost(host);

  // 无当前页：leave 幂等，不抛错
  assert.doesNotThrow(() => r.leave());
  assert.equal(r.currentId(), null);
  assert.equal(unmounted, 0);

  r.go('a');
  r.leave();
  assert.equal(unmounted, 1);
  assert.equal(r.currentId(), null, 'leave 必须清 currentId');

  // 二次 leave：currentId 已空 → 不再重复卸载
  assert.doesNotThrow(() => r.leave());
  assert.equal(unmounted, 1);
  assert.equal(r.current(), null);
});

// ---------------------------------------------------------------- ② nav
test('② nav：NAV_ITEMS 只渲染 home（C4/C5 删页后收口）', () => {
  const { sandbox, body } = buildSandbox();
  vm.runInContext(read('public/video/nav.js'), sandbox, { filename: 'nav.js' });

  const nav = sandbox.StellaflixVideo.nav;
  assert.ok(nav, 'SFV.nav 必须就绪');
  assert.deepEqual(nav.NAV_ITEMS, [{ key: 'home', label: '首页' }], '导航只允许 home 一项');

  const mounted = nav.mounted;
  assert.ok(mounted, '自动挂载后应能取到 #sfv-nav');
  assert.equal(mounted.id, 'sfv-nav');

  const items = mounted.querySelectorAll('.sfv-nav-item');
  assert.equal(items.length, 1, '只渲染一个导航项');
  assert.equal(items[0].getAttribute('data-sfv-nav'), 'home');
  assert.equal(items[0].textContent, '首页');

  // 不得回潮出已删分页
  for (const dead of ['world', 'huilian', 'discover']) {
    assert.equal(mounted.querySelector('[data-sfv-nav="' + dead + '"]'), null, dead + ' 导航项必须已删除');
  }

  nav.paintActive('home');
  assert.ok(items[0].classList.contains('active'), 'paintActive(home) 应高亮 home');
  nav.paintActive('world');
  assert.ok(!items[0].classList.contains('active'), '未知 key 不得高亮残留项');
});
