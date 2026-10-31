'use strict';
/*
 * tests/helpers/qa-server.js — 隔离端口 QA 服务工装（移植计划 Task 8 建）。
 *
 * 为什么固定 3999 且不接受外部传入：本仓历史事故是测试/会话复用产品端口 3000 导致状态串写，
 * 所以工装只认死 3999（HOST=127.0.0.1），端口一旦被占就让 spawn 出来的 server.js 自己 EADDRINUSE
 * 退出、测试报错，绝不“连上已有实例”继续跑。
 *
 * server.js 读 process.env.PORT / HOST（server.js:483-484），ALLOWED_ORIGINS 由同一 PORT 推导
 * （server.js:1249-1252），因此非 3000 端口自洽放行，不需要任何 QA 旁路环境变量。
 *
 * 生命周期约定：spawnQaServer() 轮询 http://127.0.0.1:3999/ 到 200 才 resolve；
 * killQaServer(child) 发 SIGTERM 并 await 'exit'（5s 未退则 SIGKILL 兜底），返回即代表进程已退出。
 */

const { spawn } = require('node:child_process');
const { once } = require('node:events');
const path = require('node:path');

const PORT = '3999';
const HOST = '127.0.0.1';
const ORIGIN = `http://${HOST}:${PORT}`;
const ROOT = path.join(__dirname, '..', '..');
const READY_TIMEOUT_MS = 30000;
const POLL_INTERVAL_MS = 150;
const KILL_TIMEOUT_MS = 5000;

function tail(text, max) {
  const s = String(text || '');
  return s.length > max ? s.slice(-max) : s;
}

async function spawnQaServer() {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT, HOST },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  // 必须持续排空管道：server.js 启动日志不少，管道写满会反过来阻塞子进程。
  let log = '';
  const collect = (chunk) => { log = tail(log + chunk.toString(), 8192); };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);
  child.stdout.on('error', () => {});
  child.stderr.on('error', () => {});

  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `QA server 启动即退出（PORT=${PORT} 是否被占？）exitCode=${child.exitCode} signal=${child.signalCode}\n` +
        `--- server output ---\n${log}`,
      );
    }
    try {
      const res = await fetch(ORIGIN + '/');
      if (res.status === 200) return { child, origin: ORIGIN };
    } catch (_) {
      // 还没监听，继续轮询
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }

  await killQaServer(child);
  throw new Error(`QA server 在 ${READY_TIMEOUT_MS}ms 内未就绪（${ORIGIN}）\n--- server output ---\n${log}`);
}

async function killQaServer(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  // Windows 上 child.kill() 走 TerminateProcess；这里仍加 SIGKILL 兜底防挂起。
  const hardKill = setTimeout(() => {
    try { child.kill('SIGKILL'); } catch (_) {}
  }, KILL_TIMEOUT_MS);
  try {
    child.kill();
  } catch (_) {
    // 进程可能刚好自己退出了
  }
  try {
    await exited;
  } finally {
    clearTimeout(hardKill);
  }
}

module.exports = { spawnQaServer, killQaServer, PORT, HOST, ORIGIN };
