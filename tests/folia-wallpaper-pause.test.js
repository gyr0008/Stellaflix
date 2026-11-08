'use strict';
// Folia × 封面壁纸背景板「暂停而非关闭」通道守卫（评审 MA-2，主人裁定：照参照库做可逆暂停）。
//
// 参照库的真机制是 window.wallpaperBoardEffect.setPaused(!visible)（移植件 01-folia-host.js:363，
// 由 :546 的 setInterface 进出两向各调一次），纯暂停、不碰用户偏好、不落盘。本仓对应的活实例是
// 02-visual/18-cover-wallpaper.js:3 的 coverWallpaperBoardEffect，其 setPaused 由
// public/js/cover-wallpaper-effect.js:270-274 返回、:152 的 scheduleNextDraw 已被暂停 flag 闸住。
//
// 这里只测「暂停通道的耐久语义」：转发到活实例 + 卸载重挂后不得静默恢复绘制。
// 适配层那一端（wallpaperBoardEffect 委派）在 tests/folia-host-shims.test.js，
// 胶合层不得再用 toggleFx 关用户偏好那条在 tests/folia-mount-contract.test.js。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = path.join(__dirname, '..', 'public', 'js', 'modules', '02-visual', '18-cover-wallpaper.js');

function boot() {
  const calls = [];
  const instances = [];
  const canvas = { classList: { add: () => {}, remove: () => {} } };
  const body = { classList: { add: () => {}, remove: () => {}, contains: () => false, toggle: () => {} } };
  const ctx = {
    console: { log: () => {}, warn: () => {}, error: () => {} },
    document: { getElementById: (id) => (id === 'cover-wallpaper-board' ? canvas : null), body },
    requestAnimationFrame: (fn) => { fn(); return 1; },
    performance: { now: () => Date.now() },
    setInterval: () => 0,
    clearInterval: () => {},
    fx: { coverWallpaper: true, coverWallpaperSurface: 'board' },
    isDevelopmentLockedFx: () => false,
  };
  ctx.window = ctx;
  ctx.createCoverWallpaperEffect = () => {
    const inst = {
      applyState: () => {},
      setPaused: (p) => calls.push(['setPaused', p]),
      dispose: () => calls.push(['dispose']),
    };
    instances.push(inst);
    return inst;
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(SRC, 'utf8'), ctx);
  return { ctx, calls, instances };
}

// 记账数组与内层数组都在宿主域新建，跨 realm 原型不会污染 deepEqual。
const paused = (calls) => calls.filter((c) => c[0] === 'setPaused').map((c) => c[1]);

test('暂停入口存在且转发到活背景板实例（setPaused 真通道，不是空壳）', () => {
  const { ctx, calls } = boot();
  assert.equal(typeof ctx.setCoverWallpaperBoardPaused, 'function', '必须暴露可持久的暂停入口给 Folia 适配层');
  assert.ok(ctx.ensureCoverWallpaperBoard(), '前置：背景板挂得上');
  ctx.setCoverWallpaperBoardPaused(true);
  assert.deepEqual(paused(calls), [true], '暂停必须落到活实例上');
  ctx.setCoverWallpaperBoardPaused(false);
  assert.deepEqual(paused(calls), [true, false], '恢复同样要落到活实例（参照库退出 Folia 时 setPaused(false)）');
});

test('暂停中卸载再重挂不得静默恢复绘制：新实例当场补挂 setPaused(true)', () => {
  const { ctx, calls, instances } = boot();
  ctx.setCoverWallpaperBoardPaused(true); // 此刻还没有实例，flag 必须先记住
  assert.equal(instances.length, 0, '前置：暂停入口不自己造实例');
  assert.ok(ctx.ensureCoverWallpaperBoard());
  assert.deepEqual(paused(calls), [true], '新建实例必须立刻收到暂停，否则 Folia 在前台时壁纸又开始画');

  ctx.releaseCoverWallpaperBoard();
  calls.length = 0;
  assert.ok(ctx.ensureCoverWallpaperBoard());
  assert.equal(instances.length, 2, '前置：确实是新实例');
  assert.deepEqual(paused(calls), [true], '重挂后仍须暂停（暂停是会话状态，不随实例生死丢失）');
});

test('取消暂停后重挂不得被旧 flag 误压', () => {
  const { ctx, calls } = boot();
  assert.ok(ctx.ensureCoverWallpaperBoard());
  ctx.setCoverWallpaperBoardPaused(true);
  ctx.setCoverWallpaperBoardPaused(false);
  ctx.releaseCoverWallpaperBoard();
  calls.length = 0;
  assert.ok(ctx.ensureCoverWallpaperBoard());
  assert.deepEqual(paused(calls), [], '已恢复绘制 → 重挂不得再补一次暂停');
});

test('暂停通道只动绘制，不碰用户偏好、不落盘（与 toggleFx 关断路径的本质区别）', () => {
  const { ctx } = boot();
  let saved = 0;
  ctx.saveLyricLayout = () => { saved += 1; };
  ctx.updateFxInputs = () => { throw new Error('暂停不得刷偏好控件'); };
  assert.ok(ctx.ensureCoverWallpaperBoard());
  ctx.setCoverWallpaperBoardPaused(true);
  ctx.setCoverWallpaperBoardPaused(false);
  assert.equal(ctx.fx.coverWallpaper, true, '用户开关必须原样不动');
  assert.equal(saved, 0, '暂停/恢复一律不写盘（评审 MA-2 的损害面就是这条落盘）');
});
