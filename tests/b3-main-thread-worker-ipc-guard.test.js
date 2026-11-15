'use strict';

/**
 * Batch 3 守卫：主线程 / Worker / 解析任务 / IPC / 网络超时
 *
 * 对应计划 `docs/superpowers/plans/2026-11-14-performance-stability-batch-roadmap.md`
 * Batch 3 工作项里「必须有界、可取消、可退订」的硬契约：
 *   ① 节拍 Worker：并发上限 + 超时 + 取消 + 退出销毁（不重复建 Worker 池）
 *   ② 节拍分析链：fetch / decode / 分带渲染都有超时，长循环协作让出
 *   ③ IPC 订阅：install 幂等、dispose 真退订（禁止重复监听）
 *   ④ 网络：KazumiHttpClient 缺省超时，显式 0 仍保留「不超时」语义
 *   ⑤ 主进程进程治理：execFile / 更新清单 fetch / wallpaper 控制进程看门狗
 *   ⑥ 红线：本批不得为降主进程负载新增长驻 Node sidecar
 *
 * 取证口径：①③④ 用 vm 真实执行模块代码（行为级，非文本匹配）；
 * ②⑤⑥ 为源码契约。真机长任务归因见 outputs/perf/b3（beat-analysis.* mark）。
 */

const test = require('node:test');
const assert = require('node:assert');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/**
 * 造一个「标准内建齐全、其余标识符静默降级为 no-op」的沙盒。
 * 模块是同 bundle 全局作用域脚本，加载期会引用邻居模块的符号；
 * 这里只保证被测模块自身逻辑可执行，不模拟完整产品环境。
 */
function makeSandbox(extra) {
  const noop = function () { return undefined; };
  const sandbox = Object.create(global);
  Object.setPrototypeOf(sandbox, new Proxy(global, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (typeof prop === 'symbol') return undefined;
      return noop;
    }
  }));
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  for (const [key, value] of Object.entries(extra || {})) {
    // navigator 之类的内建属性在 global 上是只读 getter，不能用 Object.assign
    Object.defineProperty(sandbox, key, { value: value, writable: true, configurable: true, enumerable: true });
  }
  vm.createContext(sandbox);
  return sandbox;
}

function trackListeners() {
  const map = Object.create(null);
  return {
    map,
    add(type, fn) { (map[type] = map[type] || []).push(fn); },
    remove(type, fn) {
      const list = map[type] || [];
      const at = list.indexOf(fn);
      if (at >= 0) list.splice(at, 1);
    },
    count(type) { return (map[type] || []).length; }
  };
}

function stubDom(track) {
  const el = () => ({
    classList: { add() { }, remove() { }, toggle() { } },
    style: {},
    appendChild() { },
    querySelector() { return null; },
    addEventListener() { },
    removeEventListener() { },
    innerHTML: '',
    textContent: ''
  });
  return {
    document: {
      addEventListener: track.add,
      removeEventListener: track.remove,
      documentElement: el(),
      body: el(),
      getElementById() { return null; },
      querySelector() { return null; },
      createElement: el
    },
    // window === sandbox，窗口级监听也走同一本账
    addEventListener: track.add,
    removeEventListener: track.remove,
    navigator: { userAgent: 'node' },
    fx: {}
  };
}

// ───────────────────────────────────────────────────────────── ① 节拍 Worker

test('① 节拍 Worker 并发守卫：最大并发 1，获取/释放可重入（行为级）', () => {
  const sandbox = makeSandbox({ location: { origin: 'http://localhost' } });
  vm.runInContext(read('public/js/modules/03-beat/00-tempo-worker-cache-prefetch.js'), sandbox, { filename: '00-tempo-worker-cache-prefetch.js' });

  assert.equal(sandbox.BEAT_ANALYSIS_MAX_CONCURRENCY, 1, '节拍分析最大并发必须钉在 1');
  assert.equal(typeof sandbox.beatAnalysisAcquire, 'function');
  assert.equal(typeof sandbox.beatAnalysisRelease, 'function');

  assert.equal(sandbox.beatAnalysisAcquire('t1'), true, '空闲时应取得槽位');
  assert.equal(sandbox.beatAnalysisAcquire('t2'), false, '并发已满时必须拒绝，不得叠加');
  sandbox.beatAnalysisRelease();
  assert.equal(sandbox.beatAnalysisAcquire('t3'), true, '释放后应重新可取');
  sandbox.beatAnalysisRelease();
  sandbox.beatAnalysisRelease();
  assert.equal(sandbox.beatAnalysisInflight, 0, '释放不得把计数压成负数');
  assert.equal(sandbox.beatAnalysisAcquire('t4'), true);
});

test('① 节拍 Worker 任务四有界：超时 / 取消 / 异常回传 / 退出销毁（源码契约）', () => {
  const src = read('public/js/modules/03-beat/00-tempo-worker-cache-prefetch.js');
  assert.match(src, /beatAnalysisWorkerActive = true;/, 'Worker 段必须占用活跃标记');
  assert.match(src, /if \(beatAnalysisWorkerActive\)/, '已有 Worker 活跃时必须跳过，不得重复建');
  assert.match(src, /worker\.terminate\(\)/, '结果落定后必须销毁 Worker');
  assert.match(src, /music-tempo worker timeout/, '必须有超时分支');
  assert.match(src, /status: 'timeout'/, '超时必须作为结果分类回传，不是静默失败');
  assert.match(src, /status: 'error'/, 'Worker 失败必须作为结果分类回传');
  assert.match(src, /token !== beatMapToken/, '必须响应取消令牌');
  assert.match(src, /worker\.onerror/, '必须监听 Worker 异常');
});

test('① 音乐节拍不重复建 Worker 池：全仓仅一处自建 Worker（源码契约）', () => {
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '_archive' || entry.name === 'bundles' || entry.name === 'vendor') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.js') && !/_\d+\.js$/.test(entry.name)) files.push(full);
    }
  };
  walk(path.join(ROOT, 'public'));
  // `_1.js` 是无人引用的历史副本（不在 modulePaths / index.html 中），不计入自建 Worker 池。
  const hits = files.filter((f) => /new Worker\(/.test(fs.readFileSync(f, 'utf8')));
  assert.deepEqual(hits, [path.join(ROOT, 'public/js/modules/03-beat/00-tempo-worker-cache-prefetch.js')],
    'Batch 3 不得新增第二个自建 Worker 池');
});

// ───────────────────────────────────────────────────────────── ② 节拍分析链

test('② 节拍分析链：fetch / decode / 分带渲染都有超时（源码契约）', () => {
  const shared = read('public/js/modules/03-beat/00-tempo-worker-cache-prefetch.js');
  assert.match(shared, /BEAT_FETCH_TIMEOUT_MS = 20000/);
  assert.match(shared, /BEAT_DECODE_TIMEOUT_MS = 30000/);
  assert.match(shared, /BEAT_RENDER_TIMEOUT_MS = 30000/);
  assert.match(shared, /function fetchWithTimeout\(url, options, timeoutMs\)/);
  assert.match(shared, /function decodeAudioDataWithTimeout\(ctx, arrayBuffer, timeoutMs\)/);
  assert.match(shared, /function withTimeout\(promise, timeoutMs, label\)/);

  const src = read('public/js/modules/03-beat/01-audio-beat-analysis.js');
  assert.match(src, /fetchWithTimeout\(audioUrl, null, BEAT_FETCH_TIMEOUT_MS\)/, '音频拉取必须带超时');
  assert.match(src, /decodeAudioDataWithTimeout\(dc, ab\.slice\(0\), BEAT_DECODE_TIMEOUT_MS\)/, '解码必须带超时');
  assert.match(src, /withTimeout\(off\.startRendering\(\), BEAT_RENDER_TIMEOUT_MS, 'band render'\)/, '离线渲染必须带超时');
  assert.match(src, /reqAbort\(\)/, '令牌失效时必须取消在途拉取');
});

test('② 节拍分析长循环协作让出 + 归因 mark（源码契约）', () => {
  const src = read('public/js/modules/03-beat/01-audio-beat-analysis.js');
  // 长循环必须分批让出，且每次让出后检查取消令牌
  assert.match(src, /await yieldToPaint\(\);(\s|\n)*if \(token !== beatMapToken\) return/, '让出后必须检查取消令牌');
  assert.match(src, /beatPerfMarkSince\('frameEnergy'/, '逐帧能量必须留归因 mark');
  assert.match(src, /beatPerfMarkSince\('candidateScan'/, '候选扫描必须留归因 mark');
  assert.match(src, /beatPerfMarkSince\('softGroovePhase'/, 'soft-groove 相位必须留归因 mark');
  assert.match(src, /beatPerfMarkSince\('thinCamera'/, '节拍抽稀必须留归因 mark');
});

test('② 播客 DJ 分析链同样有界（源码契约）', () => {
  const src = read('public/js/modules/03-beat/02-podcast-dj-analysis.js');
  assert.match(src, /fetchWithTimeout\(fetchAudioUrl, null, BEAT_FETCH_TIMEOUT_MS\)/);
  assert.match(src, /decodeAudioDataWithTimeout\(dc, ab, BEAT_DECODE_TIMEOUT_MS\)/);
  assert.match(src, /dc\.close\(\)/, '解码上下文必须关闭');
});

test('B3-3 本地元数据解析：不 Worker 化、不加按曲让出，但保留分段归因 mark（源码契约）', () => {
  const src = read('public/js/modules/04-shelf/13-local-library-engine.js');
  // 真机结论（11 首 / 363MB 导入）：tags/cover 多数 3–8ms，最大文件 ~75ms，
  // 同窗口长任务恒为 2 个（63–72ms），且都落在单次 parse 调用内部。
  // 该路径不在 B0 热点 Top 清单内（Top15 全是 11-main-loop.js 帧成本），
  // 实测「按曲目让出」不减长任务、反让导入墙钟 447ms→586ms，故两边都不做。
  assert.doesNotMatch(src, /new Worker\(/, '本地元数据解析不得自建 Worker');
  assert.doesNotMatch(src, /shouldYieldLocalMetaParseSlice/, '已被证伪的按曲让出不得回流');
  assert.match(src, /localMetaPerfBegin\('localMeta\.lyrics'\)/, '歌词段必须有归因 mark');
  assert.match(src, /localMetaPerfBegin\('localMeta\.persist'\)/, '落库段必须有归因 mark');
  const parser = read('public/js/modules/04-shelf/10-local-tag-parser.js');
  assert.match(parser, /localMetaPerfBegin\('localMeta\.tags'\)/, '标签段必须有归因 mark');
  assert.match(parser, /localMetaPerfBegin\('localMeta\.cover'\)/, '封面段必须有归因 mark');
});

test('B3-7 S6 GPU 候选证伪：渲染侧没有离屏渲染目标构造点（源码契约）', () => {
  // B2 §6.4 把 S6 剩余增长归因到 GPU 原生侧，并留了候选「按预设/空间切换释放离屏渲染目标」。
  // 该候选成立的前提是存在构造点：B2 台账 renderTarget 计数为 0，这里再从源码侧独立复核一次。
  // 结论：无点可释放，本批不做，登记 Batch 4（驱动/合成侧核查）。
  const walk = (dir, out) => {
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name);
      if (fs.statSync(p).isDirectory()) walk(p, out);
      else if (name.endsWith('.js')) out.push(p);
    }
    return out;
  };
  const sites = walk(path.join(ROOT, 'public/js/modules'), [])
    .concat(walk(path.join(ROOT, 'public/video'), []))
    .filter((p) => /new\s+(?:THREE\.)?WebGLRenderTarget(?:Cube)?\s*\(/.test(fs.readFileSync(p, 'utf8')));
  assert.deepEqual(sites, [], `发现离屏渲染目标构造点，B3-7 判定需重做：${sites.join(', ')}`);
  // 台账仍在包装它：一旦将来出现构造点，计数不会漏。
  assert.match(read('public/js/modules/00-state/09a-resource-ledger.js'), /tryWrap\('WebGLRenderTarget', 'renderTarget'\)/);
});

// ───────────────────────────────────────────────────────────── ③ IPC 订阅

test('③ IPC 订阅：重复 install 不叠加监听，dispose 真退订（行为级）', () => {
  const track = trackListeners();
  const sandbox = makeSandbox(stubDom(track));
  sandbox.window.desktopWindow = {
    onStateChange() { return function unsubscribe() { }; },
    getState() { return Promise.resolve({}); },
    getGpuDiagnostics() { return Promise.resolve(null); }
  };
  vm.runInContext(read('public/js/modules/00-state/08-desktop-render-power.js'), sandbox, { filename: '08-desktop-render-power.js' });

  const hooks = sandbox.window.__stellaflixRenderPowerHooks;
  assert.ok(hooks, '必须暴露 install/dispose/status');
  assert.deepEqual(hooks.status(), { active: false, domHandlers: false, stateUnsubscribed: false });

  hooks.install();
  hooks.install();
  hooks.install();
  assert.equal(track.count('visibilitychange'), 1, '重复 install 不得叠加 visibilitychange 监听');
  assert.equal(track.count('focus'), 1, '重复 install 不得叠加 focus 监听');
  assert.equal(track.count('blur'), 1, '重复 install 不得叠加 blur 监听');
  assert.equal(hooks.status().active, true);

  assert.equal(hooks.dispose(), true, '首次 dispose 应报告已拆');
  assert.equal(track.count('visibilitychange'), 0, 'dispose 必须退订 visibilitychange');
  assert.equal(track.count('focus'), 0, 'dispose 必须退订 focus');
  assert.equal(track.count('blur'), 0, 'dispose 必须退订 blur');
  assert.equal(hooks.status().active, false);
  assert.equal(hooks.dispose(), false, '重复 dispose 不得重复拆');

  hooks.install();
  assert.equal(track.count('visibilitychange'), 1, 'dispose 后应可重新安装');
  assert.equal(hooks.status().active, true);
});

test('③ 状态订阅必须可退订：preload 订阅 API 返回 removeListener（源码契约）', () => {
  const src = read('desktop/preload.js');
  assert.match(src, /removeListener/, 'preload 订阅必须给出退订通道');
  const render = read('public/js/modules/00-state/08-desktop-render-power.js');
  assert.match(render, /desktopWindowStateUnsubscribe = window\.desktopWindow\.onStateChange\(updateDesktopRuntimeState\) \|\| null/,
    '窗口状态订阅必须保存退订句柄');
  assert.match(render, /desktopWindowStateUnsubscribe\(\)/, '退订句柄必须被调用');
});

// ───────────────────────────────────────────────────────────── ④ 网络超时

test('④ KazumiHttpClient：缺省必须有超时，且缺省值落在有界区间（行为级）', async () => {
  const sandbox = makeSandbox({});
  let captured = null;
  sandbox.fetch = function (url, opts) {
    captured = { url: url, opts: opts };
    return Promise.resolve({ ok: true, status: 200, statusText: 'OK', text: () => Promise.resolve('body') });
  };
  vm.runInContext(read('public/video/kazumi/http-client.js'), sandbox, { filename: 'http-client.js' });
  const http = sandbox.KazumiHttpClient;
  assert.ok(http, 'KazumiHttpClient 应挂到全局');

  assert.ok(http.DEFAULT_TIMEOUT_MS >= 5000 && http.DEFAULT_TIMEOUT_MS <= 30000,
    '缺省超时必须在有界区间内（实际 ' + http.DEFAULT_TIMEOUT_MS + '）');

  const text = await http.get('https://example.com/a');
  assert.equal(text, 'body');
  assert.ok(captured.opts.signal, 'get() 缺省必须带超时 signal，否则目标站挂起时不可取消');

  const postCaptured = { signal: null };
  sandbox.fetch = function (url, opts) { postCaptured.signal = opts.signal; return Promise.resolve({ ok: true, status: 200, statusText: 'OK', text: () => Promise.resolve('') }); };
  await http.post('https://example.com/b', { a: 1 });
  assert.ok(postCaptured.signal, 'post() 缺省必须带超时 signal');
});

test('④ KazumiHttpClient：显式 0 仍表示不超时，缺省不再是无超时（行为级）', () => {
  const sandbox = makeSandbox({});
  vm.runInContext(read('public/video/kazumi/http-client.js'), sandbox, { filename: 'http-client.js' });
  const http = sandbox.KazumiHttpClient;

  const explicitZero = http.withTimeout(null, 0);
  assert.equal(explicitZero.signal, null, '显式 0 必须保留「不超时」语义（兼容性）');
  explicitZero.dispose();

  const byDefault = http.withTimeout(null, null);
  assert.ok(byDefault.signal, '缺省必须回落到缺省超时，而不是无超时');
  byDefault.dispose();
});

test('④ KazumiHttpClient：超时真的触发 abort，dispose 会移除外部 signal 监听（行为级）', async () => {
  const sandbox = makeSandbox({});
  vm.runInContext(read('public/video/kazumi/http-client.js'), sandbox, { filename: 'http-client.js' });
  const http = sandbox.KazumiHttpClient;

  const to = http.withTimeout(null, 40);
  await new Promise((resolve) => setTimeout(resolve, 140));
  assert.equal(to.signal.aborted, true, '超时后必须 abort');
  to.dispose();

  const external = new AbortController();
  let added = 0;
  let removed = 0;
  const origAdd = external.signal.addEventListener.bind(external.signal);
  const origRemove = external.signal.removeEventListener.bind(external.signal);
  external.signal.addEventListener = function (...args) { added += 1; return origAdd(...args); };
  external.signal.removeEventListener = function (...args) { removed += 1; return origRemove(...args); };

  const scoped = http.withTimeout(external.signal, 5000);
  assert.equal(added, 1, '应把外部 abort 转发进内部控制器');
  scoped.dispose();
  assert.equal(removed, 1, 'dispose 必须移除监听，避免调用方复用 signal 时泄漏');
});

test('④ 自定义规则仓库 / 播放源兜底 fetch 有界（源码契约）', () => {
  const repo = read('public/video/kazumi/rules-repo-client.js');
  assert.match(repo, /function fetchWithTimeout\(target, signal\)/, '规则仓库兜底 fetch 必须带超时');
  assert.match(repo, /fetchWithTimeout\(proxied\)/);
  assert.match(repo, /fetchWithTimeout\(url\)/);

  const bridge = read('public/video/kazumi-bridge.js');
  assert.match(bridge, /function fetchViaProxy\(targetUrl, method, signal\)/, '播放源兜底 fetch 必须带超时');
  assert.match(bridge, /fetchViaProxy\(episodePageUrl, 'GET'\)/, '剧集页解析必须走有界兜底');

  const captcha = read('public/video/kazumi-bridge-captcha.js');
  assert.match(captcha, /function withDefaultTimeout\(signal\)/, '验证码重查必须带超时');
  assert.match(captcha, /to\.dispose\(\)/, '验证码重查必须释放超时件');

  const danmaku = read('public/video/danmaku/client.js');
  assert.match(danmaku, /function withRequestTimeout\(signal\)/, '弹幕匹配请求必须带超时');
});

// ───────────────────────────────────────────────────────────── ⑤ 主进程进程治理

test('⑤ 主进程子进程调用必须带超时（源码契约）', () => {
  const main = read('desktop/main.js');
  const execCalls = main.match(/execFile\(/g) || [];
  assert.ok(execCalls.length >= 3, 'execText / taskkill / powershell 三处都应保留');
  assert.match(main, /execFile\(command, args, \{ windowsHide: true, encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL' \}/,
    'execText 必须有超时与强杀信号');
  assert.match(main, /execFile\('taskkill', \[[^\]]*\], \{ windowsHide: true, timeout: 10000, killSignal: 'SIGKILL' \}/,
    'taskkill 必须有超时');

  const server = read('server.js');
  assert.match(server, /execFile\('reg'[\s\S]{0,200}?timeout: 8000/s, 'reg 代理查询必须有超时');
  assert.match(server, /fetchWithTimeout\(value, \{[\s\S]{0,160}?\}, 12000\)/,
    '更新清单 fetch 必须有超时');
});

test('⑤ wallpaper 控制进程：非零退出与看门狗都必须 settle（源码契约）', () => {
  const src = read('desktop/wallpaper-engine-runtime.js');
  assert.match(src, /watchdog = setTimeout\(/, '控制进程必须有看门狗');
  assert.match(src, /child\.once\('exit', \(code, signal\)/, '必须监听退出，避免 Promise 永久悬挂');
  assert.match(src, /child\.kill\(\)/, '看门狗到期必须尝试杀进程');
});

// ───────────────────────────────────────────────────────────── ⑥ 红线

test('⑥ 红线：不得为降主进程负载新增长驻 Node sidecar（源码契约）', () => {
  const files = fs.readdirSync(path.join(ROOT, 'desktop')).filter((f) => f.endsWith('.js')).map((f) => path.join('desktop', f));
  files.push('server.js');
  const offenders = [];
  for (const rel of files) {
    const src = read(rel);
    if (/\bfork\s*\(/.test(src)) offenders.push(rel + ': fork()');
    if (/spawn\s*\(\s*['"]node['"]/.test(src)) offenders.push(rel + ': spawn(node)');
    if (/utilityProcess/.test(src)) offenders.push(rel + ': utilityProcess');
  }
  assert.deepEqual(offenders, [], '本批不得引入长驻 Node sidecar / utilityProcess');
});

test('⑥ 证伪：旧的「缺省无超时」实现不得回流', () => {
  const src = read('public/video/kazumi/http-client.js');
  assert.doesNotMatch(src, /@param \{number\} \[options\.timeoutMs=0\] - 超时毫秒数（0 表示无超时）/,
    '缺省已从 0（无超时）改为有界值，旧契约注释不得回流');
  assert.doesNotMatch(src, /if \(!timeoutMs \|\| timeoutMs <= 0\) return \{ signal: signal \|\| null/,
    '缺省路径不得再直接返回无超时');
});
