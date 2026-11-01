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

const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const path = require('node:path');

// 复用 desktop/port-lock.js 的 netstat 纯解析层（不重复造轮子，也不引 electron 依赖）。
// 该模块是纯函数集合，node 单测环境可直接 require。
const { parseListeningPid } = require('../../desktop/port-lock.js');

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

// MA-1 身份闸的地基：返回当前正以 LISTENING 占用 PORT 的进程 PID（无则 null）。
// 走真实 netstat -ano + port-lock 的纯解析层，不靠“谁能回声 200”来判断归属。
async function listenOwnerPid() {
  try {
    const out = execFileSync('netstat', ['-ano'], { encoding: 'utf8', timeout: 5000 });
    return parseListeningPid(out, PORT);
  } catch (_) {
    return null;
  }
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
      if (res.status === 200) {
        // 身份闸（MA-1）：确认 3999 确实是这个 child 在监听，而非端口上已有的陌生实例。
        // 旧实现只认“任意 200 即就绪”，会被第三方服务骗过（65ms 内就把别人的 200 当自己就绪）。
        let owner = null;
        try { owner = await listenOwnerPid(); } catch (_) {}
        if (owner && owner !== String(child.pid)) {
          await killQaServer(child);
          throw new Error(
            `QA server 端口 ${PORT} 已被陌生实例（PID ${owner}）占用，已拒起；` +
            `绝不把别人的 200 当成自己的实例就绪（MA-1 身份闸）`,
          );
        }
        return { child, origin: ORIGIN };
      }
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

module.exports = { spawnQaServer, killQaServer, PORT, HOST, ORIGIN, listenOwnerPid };
