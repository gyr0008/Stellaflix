'use strict';
/*
 * tests/helpers/qa-server.js — 隔离端口 QA 服务工装（移植计划 Task 8 建）。
 *
 * 为什么固定 3999 且不接受外部传入：本仓历史事故是测试/会话复用产品端口 3000 导致状态串写，
 * 所以工装只认死 3999（HOST=127.0.0.1），绝不“连上已有实例”继续跑。
 * 这条承诺由**身份闸**兑现，不靠注释：拿到 200 之后还要用 netstat 证明监听者就是本次 child.pid，
 * 对不上（或根本取不到 PID）就杀掉 child 并抛错。只认“端口有人应答 200”会被陌生实例冒领
 * （评审 MA-1 实测：65ms 就把别人的 200 当成自己就绪）。
 *
 * server.js 读 process.env.PORT / HOST（server.js:483-484），ALLOWED_ORIGINS 由同一 PORT 推导
 * （server.js:1249-1252），因此非 3000 端口自洽放行，不需要任何 QA 旁路环境变量。
 *
 * 生命周期约定：spawnQaServer() 轮询 http://127.0.0.1:3999/ 到 200 **且身份自证通过**才 resolve；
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
    let answered = false;
    try {
      const res = await fetch(ORIGIN + '/');
      answered = res.status === 200;
    } catch (_) {
      // 还没监听，继续轮询。这个 catch 只许吞「连不上」，不许吞身份闸的拒绝。
    }
    if (answered) {
      // 身份闸（MA-1）：确认 3999 确实是这个 child 在监听，而非端口上已有的陌生实例。
      // 旧实现只认“任意 200 即就绪”，会被第三方服务骗过（65ms 内就把别人的 200 当自己就绪）。
      // fail-closed：listenOwnerPid() 取不到（netstat 失败/无 LISTENING 行）时回 null，同样拒起 ——
      // 「无法自证归属」不等于「归属没问题」。判定与抛错都放在轮询 catch 之外，否则精确文案会被
      // 吞成下一轮的「启动即退出」，把诊断信息丢掉（signal=SIGTERM 还会误导成 EADDRINUSE）。
      const owner = await listenOwnerPid();
      if (owner !== String(child.pid)) {
        await killQaServer(child);
        throw new Error(owner
          ? `QA server 端口 ${PORT} 已被陌生实例（PID ${owner}）占用，已拒起；`
            + '绝不把别人的 200 当成自己的实例就绪（MA-1 身份闸）'
          : `QA server 端口 ${PORT} 有人应答 200，但 netstat 取不到监听者 PID，无法自证归属 → 拒起`
            + '（MA-1 身份闸 fail-closed）');
      }
      return { child, origin: ORIGIN };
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
