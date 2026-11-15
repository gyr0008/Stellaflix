'use strict';

// 场景驱动器：给每个场景提供统一的 ctx（renderer JS 执行、CDP、阶段标记、采样器）。
// 只读/只驱动，不修改产品代码。

const { sleep, safeJsonParse, truncate } = require('./util');
const { INSTALL_JS, SAMPLE_JS, FULL_JS, RESET_JS } = require('./renderer-probe');

async function evalJson(win, code, timeoutMs) {
  const raw = await Promise.race([
    win.webContents.executeJavaScript(code, true),
    sleep(timeoutMs || 30000).then(() => null),
  ]);
  if (typeof raw !== 'string') return { __nonString: String(raw == null ? 'null' : raw).slice(0, 200) };
  return safeJsonParse(raw, { __parseError: raw.slice(0, 200) });
}

function createCdp(win) {
  let attached = false;
  async function attach() {
    const dbg = win.webContents.debugger;
    if (!dbg) throw new Error('DEBUGGER_UNAVAILABLE');
    if (!dbg.isAttached()) dbg.attach('1.3');
    attached = true;
    return dbg;
  }
  function send(dbg, method, params) {
    return new Promise((resolve, reject) => {
      dbg.sendCommand(method, params || {}).then(resolve, reject);
    });
  }
  async function evalOnCdp(dbg, expression, awaitPromise) {
    const res = await send(dbg, 'Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: !!awaitPromise,
    });
    if (res && res.exceptionDetails) {
      return { __cdpException: String((res.exceptionDetails.exception && res.exceptionDetails.exception.description) || res.exceptionDetails.text || '').slice(0, 300) };
    }
    return res && res.result ? res.result.value : null;
  }
  async function setFileInputFilesabsolutePath(filePath) {
    const dbg = await attach();
    // getVideoEl() 会 ensureOverlay()：隐藏 file input 在 overlay 首次创建时才存在
    await evalOnCdp(dbg, `(function () {
      try {
        var SFV = window.StellaflixVideo;
        if (SFV && SFV.player && SFV.player.getVideoEl) SFV.player.getVideoEl();
        return 'ok';
      } catch (e) { return 'err:' + e; }
    })()`);
    await send(dbg, 'DOM.enable');
    const doc = await send(dbg, 'DOM.getDocument', { depth: -1 });
    const nodeId = (doc.root && doc.root.nodeId) || 0;
    const q = await send(dbg, 'DOM.querySelector', {
      nodeId,
      selector: 'input[type="file"][accept="video/*"]',
    });
    if (!q.nodeId) return { ok: false, error: 'FILE_INPUT_NOT_FOUND' };
    await send(dbg, 'DOM.setFileInputFiles', { files: [filePath], nodeId: q.nodeId });
    const dispatched = await evalOnCdp(dbg, `(function () {
      var i = document.querySelector('input[type="file"][accept="video/*"]');
      if (!i) return 'NO_INPUT';
      i.dispatchEvent(new Event('change', { bubbles: true }));
      return 'DISPATCHED files=' + (i.files ? i.files.length : 0);
    })()`);
    return { ok: true, dispatched };
  }
  async function countEventListeners(selectors) {
    const list = Array.isArray(selectors) ? selectors : [selectors];
    const targets = {};
    let anyOk = false;
    try {
      const dbg = await attach();
      await send(dbg, 'DOM.enable');
      for (const selector of list) {
        // B2 · 2A 测量修正：必须把 *目标对象本身* 求值成 remote object 再取 objectId。
        // 旧实现返回的是 `{found:true}` 这个新对象，`getEventListeners` 查的是空对象，
        // 于是 window/document 恒为 0（B0 基线里这个指标一直是空读数）。
        const expr = `(function () {
          var target = (${selector});
          if (!target) return 'MISSING';
          return target;
        })()`;
        const res = await send(dbg, 'Runtime.evaluate', { expression: expr, returnByValue: false });
        if (res && res.exceptionDetails) {
          targets[selector] = { ok: false, error: 'EVAL_EXCEPTION' };
          continue;
        }
        const objectId = res && res.result && res.result.objectId;
        if (!objectId) { targets[selector] = { ok: false, error: 'NO_OBJECT' }; continue; }
        const listeners = await send(dbg, 'DOMDebugger.getEventListeners', { objectId, depth: 0, pierce: true });
        const arr = (listeners && listeners.listeners) || [];
        const byType = {};
        for (const item of arr) {
          const t = String(item.type || 'unknown');
          byType[t] = (byType[t] || 0) + 1;
        }
        targets[selector] = { ok: true, total: arr.length, byType };
        anyOk = true;
      }
    } catch (error) {
      return { ok: false, error: truncate(error && error.message || error, 160), targets };
    }
    let total = 0;
    for (const key of Object.keys(targets)) {
      if (targets[key] && targets[key].ok) total += Number(targets[key].total) || 0;
    }
    return { ok: anyOk, total, targets };
  }
  async function mouseMove(x, y, type) {
    const dbg = await attach();
    await send(dbg, 'Input.dispatchMouseEvent', {
      type: type || 'mouseMoved', x, y, button: 'none', buttons: 0, clickCount: 0,
    });
  }
  async function detach() {
    if (!attached) return;
    try { win.webContents.debugger.detach(); } catch (_e) { /* ignore */ }
    attached = false;
  }
  return { attach, send, evalOnCdp, setFileInputFilesabsolutePath, countEventListeners, mouseMove, detach };
}

function createCtx(win, app, sampler, cdp, meta) {
  const events = [];
  const ctx = {
    win,
    app,
    sampler,
    cdp,
    meta,
    events,
    async js(code, timeoutMs) {
      return evalJson(win, code, timeoutMs);
    },
    async step(name, durationMs, code, options) {
      const opts = options || {};
      sampler.setPhase(name);
      events.push({ at: Date.now(), kind: 'phase', phase: name });
      let result = null;
      if (code) {
        try {
          result = await ctx.js(code, opts.timeoutMs);
        } catch (error) {
          result = { __error: truncate(error && error.message || error, 240) };
        }
      }
      if (durationMs) await sleep(durationMs);
      return result;
    },
    async full() {
      return ctx.js(FULL_JS, 60000);
    },
    async sample() {
      return ctx.js(SAMPLE_JS, 30000);
    },
    async reset() {
      return ctx.js(RESET_JS, 15000);
    },
    async install() {
      return ctx.js(INSTALL_JS, 15000);
    },
    record(key, value) {
      events.push({ at: Date.now(), kind: 'record', key, value });
    },
    note(text) {
      events.push({ at: Date.now(), kind: 'note', text: truncate(text, 300) });
    },
    uncovered(text) {
      events.push({ at: Date.now(), kind: 'uncovered', text: truncate(text, 300) });
    },
  };
  return ctx;
}

module.exports = { createCtx, createCdp, evalJson };
