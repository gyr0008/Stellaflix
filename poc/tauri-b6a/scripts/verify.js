#!/usr/bin/env node
'use strict';

// Stellaflix Tauri PoC 功能验证（Batch 6A 必测项）。
// 覆盖：本地音频播放、文件选择桥可用性、配置读写、窗口控制、一条自定义桥、
//       文件授权（未授权路径必须被拒）、异常退出（进程树无残留）。
//
// 口径：所有能力都通过 PoC 自定义桥 + 页面既有音频栈验证；页面 HTML/CSS/JS 不改动。

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, execFileSync } = require('child_process');
const cdp = require('./cdp');

const ROOT = path.resolve(__dirname, '..', '..', '..');

const MUSIC_ROOT = process.env.POC_MUSIC_ROOT || 'C:/Users/Administrator/Music';
const FIXED_FLAC = process.env.POC_FIXED_FLAC || path.join(MUSIC_ROOT, '东风破 - 周杰伦.flac');
const OUTSIDE_FILE = 'C:/Windows/win.ini';
// 两类典型越权：同前缀兄弟目录（`Music2`）、以及用 `..` 折返到兄弟目录。
// 字符串前缀比较会把 `Music` 误命中 `Music2`，必须固定成用例钉住。
const OUTSIDE_SIBLING = 'C:/Users/Administrator/Music2/evil.flac';
const OUTSIDE_TRAVERSAL = 'C:/Users/Administrator/Music/../Music2/evil.flac';

function parseArgs(argv) {
  const out = { variant: 'rust-host', port: 3000, cdpPort: 9222, debug: false };
  for (let i = 0; i < argv.length; i += 1) {
    const key = String(argv[i]).replace(/^--/, '');
    const value = argv[i + 1];
    if (key === 'variant') out.variant = String(value);
    else if (key === 'port') out.port = Number(value) || 3000;
    else if (key === 'cdp-port') out.cdpPort = Number(value) || 9222;
    else if (key === 'debug') out.debug = true;
  }
  return out;
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function exePath(variant, debug) {
  if (debug) {
    return path.join(ROOT, 'poc', 'tauri-b6a', variant, 'src-tauri', 'target', 'debug', `stellaflix-poc-${variant}.exe`);
  }
  const release = path.join(ROOT, 'poc', 'tauri-b6a', variant, 'src-tauri', 'target', 'release', `stellaflix-poc-${variant}.exe`);
  if (fs.existsSync(release)) return release;
  return path.join(ROOT, 'poc', 'tauri-b6a', variant, 'src-tauri', 'target', 'debug', `stellaflix-poc-${variant}.exe`);
}

function psSync(command, timeoutMs) {
  try {
    return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
      windowsHide: true, timeout: Number(timeoutMs) || 20000, encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 32 * 1024 * 1024,
    });
  } catch (_e) { return ''; }
}

function launch(opts) {
  const exe = exePath(opts.variant, opts.debug);
  if (!fs.existsSync(exe)) throw new Error('PoC 可执行文件不存在: ' + exe);
  const env = Object.assign({}, process.env, {
    POC_PORT: String(opts.port),
    POC_MUSIC_ROOTS: MUSIC_ROOT,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${opts.cdpPort}`,
  });
  const child = spawn(exe, [], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = ''; let stderr = '';
  child.stdout.on('data', (d) => { stdout += String(d); });
  child.stderr.on('data', (d) => { stderr += String(d); });
  return { child, getStdout: () => stdout, getStderr: () => stderr, exe };
}

function httpGet(url, headers) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers: headers || {} }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.setTimeout(8000, () => req.destroy(new Error('HTTP_TIMEOUT')));
  });
}

function killTree(rootPid) {
  const raw = psSync(`taskkill /F /T /PID ${rootPid}`);
  return /SUCCESS|成功/.test(raw) || !/not find|找不到/.test(raw);
}

// 启动前释放 PoC 自建端口：上一次运行 / 超时中断可能留下孤儿 node 还在监听，
// 它会让本轮 node 绑定失败（EADDRINUSE），页面由孤儿服务而本轮不自知。
function killPortListener(port) {
  // 只回收 PoC 自己起的监听者：默认端口 3000 正是生产 dev server，
  // 无归属校验会误杀无关进程树。判据：监听进程名属于 PoC 宿主或 node.exe。
  const owned = /^stellaflix-poc-.*\.exe$|^node\.exe$/i;
  const raw = psSync(
    `Get-NetTCPConnection -State Listen -LocalPort ${Number(port)} -ErrorAction SilentlyContinue | ` +
      'ForEach-Object { $p = Get-CimInstance Win32_Process -Filter "ProcessId=$($_.OwningProcess)" ; ' +
      'if ($p) { "$($_.OwningProcess)|$($p.Name)" } }'
  );
  const killed = [];
  for (const line of raw.split(/\r?\n/)) {
    const [pidText, name] = String(line).trim().split('|');
    const pid = Number(pidText);
    if (!Number.isFinite(pid) || pid <= 0) continue;
    if (!owned.test(String(name || '').trim())) continue;
    psSync(`taskkill /F /T /PID ${pid}`);
    killed.push(pid);
  }
  return killed;
}

function check(name, ok, detail) {
  return { name, ok: !!ok, detail: detail === undefined ? null : detail };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const results = [];
  const portReleased = killPortListener(opts.port);
  const launched = launch(opts);
  const exeUsed = exePath(opts.variant, opts.debug);
  let client = null;
  let target = null;
  try {
    let targets = [];
    const deadline = Date.now() + 90000;
    while (Date.now() < deadline) {
      try {
        targets = await cdp.listTargets(opts.cdpPort);
        target = (targets || []).find((t) => t.type === 'page' && String(t.url || '').indexOf(`127.0.0.1:${opts.port}`) >= 0);
        if (target) break;
      } catch (_e) { /* CDP 未就绪 */ }
      await sleep(400);
    }
    if (!target) throw new Error('未找到 PoC 页面 target');
    client = await cdp.connect(target.webSocketDebuggerUrl);
    await cdp.waitFor(client, 'window.__pocReady === true', { timeoutMs: 90000 });
    await cdp.waitFor(client, '!!(window.__stellaflixPerf && window.__stellaflixPerf.summary)', { timeoutMs: 90000 });

    // 1) 桥就绪
    const bridge = await cdp.evaluate(client, 'JSON.stringify({ready:!!window.__pocReady, isDesktop:!!(window.desktopWindow&&window.desktopWindow.isDesktop), version:window.__poc&&window.__poc.version})', { awaitPromise: false, userGesture: false });
    const bridgeInfo = JSON.parse(String(bridge));
    results.push(check('bridge_ready', bridgeInfo.ready && bridgeInfo.isDesktop, bridgeInfo));

    // 2) 版本
    const version = await cdp.evaluate(client, '(async()=>await window.__poc.appVersion())()', { awaitPromise: true });
    results.push(check('app_version', String(version).length > 0, { version }));

    // 3) 配置读写
    const cfg = await cdp.evaluate(client, `(async()=>{
      const w = await window.__poc.configWrite('verify-key', 'poc-value-42');
      const r = await window.__poc.configRead('verify-key');
      const missing = await window.__poc.configRead('definitely-missing-key');
      return JSON.stringify({w, r, missing});
    })()`, { awaitPromise: true });
    const cfgInfo = JSON.parse(String(cfg));
    results.push(check('config_roundtrip', cfgInfo.w === true && cfgInfo.r === 'poc-value-42' && cfgInfo.missing === null, cfgInfo));

    // 4) 本地文件 URL 与 Range
    const fileInfo = fs.statSync(FIXED_FLAC);
    const urlJson = await cdp.evaluate(client, `(async()=>await window.__poc.localFileUrl(${JSON.stringify(FIXED_FLAC)}))()`, { awaitPromise: true });
    const fileUrl = String(urlJson);
    const head = await httpGet(fileUrl, { Range: 'bytes=0-1023' });
    const expectedHead = fs.readFileSync(FIXED_FLAC).subarray(0, 1024);
    const rangeOk = head.status === 206
      && head.headers['content-range'] === `bytes 0-1023/${fileInfo.size}`
      && head.body.equals(expectedHead);
    results.push(check('local_file_range', rangeOk, {
      status: head.status, contentRange: head.headers['content-range'], expected: `bytes 0-1023/${fileInfo.size}`,
      bodyMatches: head.body.equals(expectedHead),
    }));

    // 5) 文件授权：错误 token / 越权路径 必须被拒
    const badTokenUrl = fileUrl.replace(/token=[^&]+/, 'token=wrong-token');
    const badToken = await httpGet(badTokenUrl);
async function localFileStatus(p) {
  const u = await cdp.evaluate(client, `(async()=>await window.__poc.localFileUrl(${JSON.stringify(p)}))()`, { awaitPromise: true });
  const res = await httpGet(String(u), { Range: 'bytes=0-15' });
  return res.status;
}
const outside = await localFileStatus(OUTSIDE_FILE);
const sibling = await localFileStatus(OUTSIDE_SIBLING);
const traversal = await localFileStatus(OUTSIDE_TRAVERSAL);
results.push(check('file_authorization',
badToken.status === 403 && outside === 403 && sibling === 403 && traversal === 403, {
wrongTokenStatus: badToken.status, outsidePathStatus: outside, siblingStatus: sibling,
traversalStatus: traversal, siblingPath: OUTSIDE_SIBLING, traversalPath: OUTSIDE_TRAVERSAL,
}));

    // 6) 窗口控制
    const win = await cdp.evaluate(client, `(async()=>{
      await window.__poc.windowControl('minimize');
      await new Promise(r=>setTimeout(r,700));
      const st1 = await window.__poc.invoke('poc_window_get_state',{});
      await window.__poc.windowControl('restore');
      await new Promise(r=>setTimeout(r,700));
      const st2 = await window.__poc.invoke('poc_window_get_state',{});
      await window.__poc.windowControl('toggleMaximize');
      await new Promise(r=>setTimeout(r,900));
      const st3 = await window.__poc.invoke('poc_window_get_state',{});
      await window.__poc.windowControl('toggleMaximize');
      await new Promise(r=>setTimeout(r,900));
      const st4 = await window.__poc.invoke('poc_window_get_state',{});
      return JSON.stringify({st1,st2,st3,st4});
    })()`, { awaitPromise: true });
    const winInfo = JSON.parse(String(win));
    results.push(check('window_control',
      winInfo.st1.minimized === true && winInfo.st2.minimized === false
      && winInfo.st3.maximized === true && winInfo.st4.maximized === false,
      winInfo));

    // 7) 本地音频播放（页面既有音频栈 + 真实本地 FLAC）
    const play = await cdp.evaluate(client, `(async function(){
      var target = ${JSON.stringify(FIXED_FLAC)};
      var url = await window.__poc.localFileUrl(target);
      var song = { name:'东风破', title:'东风破', artist:'周杰伦', album:'叶惠美', type:'local', source:'local',
        localFormat:'flac', format:'flac', localKey:'poc-'+target, localFileId:'poc-'+target,
        localFilePathAbsolute:target, localPath:target, localUrl:url, cover:'' };
      window.playQueue = [song];
      window.currentIdx = 0;
      var r = window.playQueueAt(0, { manual: true });
      if (r && r.catch) r.catch(function(){});
      await new Promise(function(res){ setTimeout(res, 9000); });
      return JSON.stringify({ playing: !!window.playing, queueLength: Array.isArray(window.playQueue)?window.playQueue.length:null,
        audio: window.audio ? { paused:!!window.audio.paused, time:Number(window.audio.currentTime), duration:Number(window.audio.duration),
          readyState:Number(window.audio.readyState), src:String(window.audio.src).slice(0,160) } : null,
        current: window.currentLocalSong ? { name:String(window.currentLocalSong.name||''), format:String(window.currentLocalSong.format||window.currentLocalSong.localFormat||'') } : null });
    })()`, { awaitPromise: true });
    const playInfo = JSON.parse(String(play));
    const playOk = playInfo.playing === true && playInfo.audio
      && playInfo.audio.time > 0.5 && playInfo.audio.readyState >= 3 && playInfo.audio.duration > 0;
    results.push(check('local_playback', playOk, playInfo));

    // 8) 异常退出：强杀进程树后不得有残留
    await sleep(500);
    const killed = killTree(launched.child.pid);
    await sleep(2500);
    const exeName = `stellaflix-poc-${opts.variant}.exe`;
    const residual = psSync(`Get-Process -Name '${exeName.replace('.exe','')}' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id`);
    const residualPids = String(residual).split(/\r?\n/).map((s) => Number(String(s).trim())).filter((n) => Number.isFinite(n) && n > 0);
    results.push(check('abnormal_exit_cleanup', killed && residualPids.length === 0, { killed, residualPids }));

    const summary = {
      variant: opts.variant,
      exe: exeUsed,
      musicRoot: MUSIC_ROOT,
      fixedFlac: FIXED_FLAC,
      fileSize: fileInfo.size,
      checks: results,
      passed: results.filter((r) => r.ok).length,
      total: results.length,
      ok: results.every((r) => r.ok),
      finishedAt: Date.now(),
    };
    const outDir = path.join(ROOT, 'outputs', 'perf', 'b6a', 'verify');
    fs.mkdirSync(outDir, { recursive: true });
    const outFile = path.join(outDir, `${opts.variant}.json`);
    fs.writeFileSync(outFile, JSON.stringify(summary, null, 2));
    console.log(JSON.stringify(summary, null, 2));
  } catch (err) {
    const summary = {
      variant: opts.variant, ok: false, error: String(err && err.message || err),
      checks: results, finishedAt: Date.now(),
    };
    const outDir = path.join(ROOT, 'outputs', 'perf', 'b6a', 'verify');
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, `${opts.variant}.json`), JSON.stringify(summary, null, 2));
    console.error('[b6a] 验证失败:', err && err.stack || err);
    process.exitCode = 1;
  } finally {
    if (client) client.close();
    try { launched.child.kill(); } catch (_e) { /* ignore */ }
    await sleep(400);
    try { killTree(launched.child.pid); } catch (_e) { /* ignore */ }
  }
}

main();
