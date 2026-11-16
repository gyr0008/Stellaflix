'use strict';

// Stellaflix Tauri PoC —— 极简 CDP 客户端（Batch 6A 真机测量用）。
// 只实现测量需要的三件事：列 target、连 WebSocket、Runtime.evaluate。
// 依赖 Node 22+ 内置全局 WebSocket，不引入 npm 依赖。

const http = require('http');

function getJson(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (err) { reject(err); }
      });
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs || 5000, () => req.destroy(new Error('CDP_HTTP_TIMEOUT')));
  });
}

async function listTargets(port) {
  return getJson(`http://127.0.0.1:${port}/json/list`);
}

function connect(wsUrl, timeoutMs) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => {
      try { ws.close(); } catch (_e) { /* ignore */ }
      reject(new Error('CDP_WS_TIMEOUT'));
    }, timeoutMs || 10000);
    ws.onerror = (err) => {
      clearTimeout(timer);
      reject(new Error('CDP_WS_ERROR:' + (err && err.message ? err.message : 'unknown')));
    };
    ws.onopen = () => {
      clearTimeout(timer);
      let nextId = 0;
      const pending = new Map();
      ws.onmessage = (event) => {
        let msg;
        try { msg = JSON.parse(event.data); } catch (_e) { return; }
        if (!msg.id || !pending.has(msg.id)) return;
        const entry = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) entry.reject(new Error(JSON.stringify(msg.error)));
        else entry.resolve(msg.result);
      };
      const send = (method, params) => new Promise((res, rej) => {
        const id = ++nextId;
        pending.set(id, { resolve: res, reject: rej });
        ws.send(JSON.stringify({ id, method, params: params || {} }));
      });
      resolve({
        send,
        close: () => { try { ws.close(); } catch (_e) { /* ignore */ } },
        raw: ws,
      });
    };
  });
}

async function evaluate(cdp, expression, options) {
  const opts = options || {};
  const result = await cdp.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: opts.awaitPromise !== false,
    userGesture: opts.userGesture !== false,
  });
  if (result.exceptionDetails) {
    const detail = result.exceptionDetails;
    throw new Error('CDP_EVAL_EXCEPTION: ' + JSON.stringify({
      text: detail.text,
      description: detail.exception && detail.exception.description,
    }));
  }
  return result.result ? result.result.value : undefined;
}

async function waitFor(cdp, expression, options) {
  const opts = options || {};
  const timeoutMs = opts.timeoutMs || 60000;
  const intervalMs = opts.intervalMs || 400;
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try {
      last = await evaluate(cdp, expression, { awaitPromise: false, userGesture: false });
      if (last) return last;
    } catch (_e) { /* 页面尚未就绪时 evaluate 可能抛错，按未就绪处理 */ }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error('CDP_WAIT_TIMEOUT: ' + expression.slice(0, 120));
}

module.exports = { listTargets, connect, evaluate, waitFor };
