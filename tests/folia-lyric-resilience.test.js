'use strict';
/*
 * tests/folia-lyric-resilience.test.js — B15/B15.1「歌词即刻可达」契约守卫（含 B14 基线）。
 *
 * 存在理由：B13 已打通「进入空窗」的退避恢复链路，但代码层仍留着三个会**永久空行**的缺口：
 *   ① 每曲 16 次请求硬上限（LYRIC_MAX_REQUESTS_PER_TRACK），预算耗尽即停；
 *   ② 空回执排重试被 playing !== false 门住、心跳要求 playing === true、resume 上升沿不补拉；
 *   ③ 宿主仅 fallback / 无可交付词时嵌入面纯空白，无法区分「还没取到」与「宿主也没有」。
 * B14 逐项收口：删硬上限转稳态补拉、空回执无条件排重试、resume/可见性恢复补拉、
 * 舞台暴露 data-lyric-state、歌词态空态提示、frame-load 补推一次 lyrics。
 * B15/B15.1 再加密早拍（250ms 起）、把三处「恢复机会」的退避档位归零、空态延后到 8s、
 * fallback 占位词透传；B15.1 评审返修补口：三处归零不得被 lyricsRetryTimerRef.current === null
 * 短路（否则有挂起 timer 时近似 no-op），本守卫逐处结构化钉死归零 + 紧跟重排。
 *
 * 这条守卫钉的是**契约面**，不是某个行号：
 *   ① 源码侧：lyricResilience 无 exhausted/无硬上限常量、档位用完返回稳态间隔、闸门只剩时间维度；
 *   ② 源码侧：useLocalPlayer 不再自持请求计数、空回执分支去掉 playing 门、applyLyrics 空行也排重试、
 *      applyState 捕获 previous 判 resume 上升沿、visibility 恢复可见补拉；
 *   ③ 源码侧：LocalVisualStage 有 lyricState/data-lyric-state；LocalPlayer 传 prop 并渲染空态提示；
 *   ④ 源码侧：local.css 有空态样式；i18n 双语有 noLyricsHint；宿主 frame-load 推 lyrics。
 *   ⑤ 产物侧：上述标记必须出现在 public/vendor/folia——重建后若适配层回退，守卫在这里红，
 *      而不是等用户看到空白歌词才被发现。
 *
 * 参照源码路径：环境变量 FOLIA_VENDOR_SRC 优先，缺省 <repo>/vendor-src/stellaflix-folia。
 * 该目录缺失时，源码侧用例 t.skip() 并打印原因；产物侧用例只读本仓 public/vendor/folia，始终真跑。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const VENDOR = path.join(ROOT, 'public', 'vendor', 'folia');
const SRC_ENV_VAR = 'FOLIA_VENDOR_SRC';
const SRC_DEFAULT = path.join(ROOT, 'vendor-src', 'stellaflix-folia');
const VENDOR_SRC = process.env[SRC_ENV_VAR] || SRC_DEFAULT;
const LOCAL_DIR = path.join(VENDOR_SRC, 'src', 'stellaflix', 'local');
const HOST_FILE = path.join(ROOT, 'public', 'js', 'modules', '12-folia', '01-folia-host.js');

const SKIP_HINT = `vendor-src 源码树不在本机（试过 ${VENDOR_SRC}）。产物侧用例仍真跑；`
  + `要跑源码侧请设 ${SRC_ENV_VAR}=<repo>/vendor-src/stellaflix-folia。`;

/** 读取源码文件；不存在时跳过本用例。 */
const readSource = (t, file) => {
  if (!fs.existsSync(file)) {
    t.skip(SKIP_HINT);
    return null;
  }
  return fs.readFileSync(file, 'utf8');
};

/** 截出 [fromMarker, toMarker) 的区域文本，两个标记都必须存在。 */
const sliceBetween = (source, fromMarker, toMarker, label) => {
  const from = source.indexOf(fromMarker);
  assert.notEqual(from, -1, `源码里找不到 ${label || fromMarker} —— 声明改名了，本守卫需同批更新`);
  const to = source.indexOf(toMarker, from + fromMarker.length);
  assert.notEqual(to, -1, `源码里找不到 ${label ? label + ' 的结束标记' : toMarker}`);
  return source.slice(from, to);
};

/* ------------------------------------------------------------------ 源码侧：策略纯函数 */

test('lyricResilience：导出稳态间隔，删掉每曲请求硬上限与 exhausted', (t) => {
  const source = readSource(t, path.join(LOCAL_DIR, 'lyricResilience.ts'));
  if (source === null) return;

  assert.match(source, /export const LYRIC_STEADY_INTERVAL_MS = 5000;/,
    '缺少 LYRIC_STEADY_INTERVAL_MS=5000：退避档位用完后无人接班，慢取词的曲目会永久停在空行');
  assert.ok(!source.includes('LYRIC_MAX_REQUESTS_PER_TRACK'),
    '又出现 LYRIC_MAX_REQUESTS_PER_TRACK：每曲 16 次硬上限回归，反复空回执的曲目会被永久卡在 0');
  assert.ok(!source.includes('exhausted'),
    '又出现 exhausted：「档位用完即放弃」的旧语义回归，稳态补拉就废了');

  // 档位用完（resolveLyricRetryDelay 返回 null）时必须返回稳态间隔，而不是 0/exhausted。
  const planFn = sliceBetween(source, 'export const planLyricRetry', 'export interface LyricRequestGateInput', 'planLyricRetry');
  assert.match(planFn, /delayMs:\s*LYRIC_STEADY_INTERVAL_MS/,
    'planLyricRetry 未在档位用完时返回 LYRIC_STEADY_INTERVAL_MS：退避链断开后不会持续补拉');

  // B14.1 顺序敏感：暂停判定必须排在查档位之前。稳态下档位已耗尽时，若先查档位会直接返回
  // 5s 稳态补拉，暂停语义失效、仍每 5s 真实打宿主；先判暂停则任何档位下都只顺延不打扰。
  const pauseBranchIdx = planFn.indexOf('playing === false');
  const delayLookupIdx = planFn.indexOf('resolveLyricRetryDelay(');
  assert.notEqual(pauseBranchIdx, -1,
    'planLyricRetry 函数体里找不到 playing === false 分支：暂停顺延语义丢了');
  assert.notEqual(delayLookupIdx, -1,
    'planLyricRetry 函数体里找不到 resolveLyricRetryDelay( 调用：策略结构变了，本守卫需同批更新');
  assert.ok(pauseBranchIdx < delayLookupIdx,
    'planLyricRetry 的 playing === false 分支必须出现在 resolveLyricRetryDelay( 之前：'
    + '否则稳态（档位耗尽）下暂停仍会按 5s 真实打宿主，P2-1 回归');

  // 闸门只剩「下次可请求时间」一维：次数上限删除后，requestCount/maxRequests 不该再出现在入参面。
  const gateFn = sliceBetween(source, 'export const canIssueLyricRequest', 'export interface LyricHeartbeatInput', 'canIssueLyricRequest');
  assert.ok(!gateFn.includes('requestCount'),
    'canIssueLyricRequest 又收 requestCount：每曲请求次数上限从后门回来了');
  assert.ok(!gateFn.includes('maxRequests'),
    'canIssueLyricRequest 又收 maxRequests：每曲请求次数上限从后门回来了');

  // B15 早拍加密：档位字面量必须是 [250, 500, 1000, 2000]——宿主一旦就绪，
  // 最迟一个档位内被捕获；回退到 600ms 起会让「播放立马出」变成 ~0.6s 才首拍。
  assert.match(source, /\[250,\s*500,\s*1000,\s*2000\]/,
    '早拍档位未加密为 [250, 500, 1000, 2000]：回退到 600ms 起的首拍会让歌词迟滞，主人反馈的「2 秒太慢」会复现');
});

/* ------------------------------------------------------------------ 源码侧：Hook 接入 */

test('useLocalPlayer：去硬上限、空回执无条件排重试、resume 上升沿与可见性补拉', (t) => {
  const source = readSource(t, path.join(LOCAL_DIR, 'useLocalPlayer.ts'));
  if (source === null) return;

  assert.ok(!source.includes('lyricsRequestCountRef'),
    '又出现 lyricsRequestCountRef：每曲请求计数回来了，16 次上限会重新卡死慢取词曲目');
  assert.ok(!source.includes('plan.exhausted') && !source.includes('fire.exhausted'),
    '又出现 plan/fire.exhausted 分支：「档位用完即放弃」回归，稳态补拉被短路');

  // requestLyrics 的 .then 空行分支：不得再用 playing !== false 把补拉门住。
  const requestIdx = source.indexOf("transport.request('getLyrics')");
  assert.notEqual(requestIdx, -1, '找不到 transport.request(\'getLyrics\')：请求入口改名了，本守卫需同批更新');
  const thenIdx = source.indexOf('.then(', requestIdx);
  assert.notEqual(thenIdx, -1, 'getLyrics 之后找不到 .then：响应处理结构变了，本守卫需同批更新');
  const catchIdx = source.indexOf('.catch(', thenIdx);
  assert.notEqual(catchIdx, -1, 'getLyrics 的 .then 之后找不到 .catch：响应处理结构变了，本守卫需同批更新');
  const thenRegion = source.slice(thenIdx, catchIdx);
  assert.ok(!thenRegion.includes('playing !== false'),
    '.then 空行分支仍有 playing !== false：暂停/未知态拿到空回执后不再补拉，会永久空行');
  assert.match(thenRegion, /scheduleLyricRetry\(currentId\)/,
    '.then 空行分支没有 scheduleLyricRetry(currentId)：拿到空回执后不会补拉');

  // .catch（拉取失败）同样按空行处理：必须排重试，否则网络抖动后永久空行。
  const catchEndIdx = source.indexOf('});', catchIdx);
  assert.notEqual(catchEndIdx, -1, '.catch 块找不到结束标记：结构变了，本守卫需同批更新');
  const catchRegion = source.slice(catchIdx, catchEndIdx);
  assert.match(catchRegion, /scheduleLyricRetry\(currentId\)/,
    '.catch 分支没有 scheduleLyricRetry(currentId)：拉取失败后会永久空行');

  // fire.deferred → arm()：planLyricRetry 判暂停后必须重排 timer（不消耗档位、不请求）。
  assert.match(source, /if \(fire\.deferred\) \{\s*arm\(\);\s*return;\s*\}/,
    '缺 fire.deferred → arm() 路径：暂停顺延不会重排 timer，暂停语义在 hook 侧断链');

  // applyLyrics：事件路径的空回执同样要排重试（目标仍是当前曲时）。
  const applyLyricsRegion = sliceBetween(
    source,
    'const applyLyrics = (raw: unknown) => {',
    '/** audio 事件心跳',
    'applyLyrics',
  );
  assert.match(applyLyricsRegion, /scheduleLyricRetry\(targetId\)/,
    'applyLyrics 空行分支没有 scheduleLyricRetry(targetId)：宿主事件带回的空回执不会触发补拉');

  // applyState：先在 stateRef.current = next 之前捕获 previous，再判 resume 上升沿补拉。
  const applyStateRegion = sliceBetween(
    source,
    'const applyState = (raw: unknown) => {',
    'const refreshState = () =>',
    'applyState',
  );
  assert.match(applyStateRegion, /const previous = stateRef\.current;\s*\r?\n\s*stateRef\.current = next;/,
    'applyState 未在 stateRef.current = next 前捕获 previous：判不出 resume 上升沿');
  assert.ok(applyStateRegion.includes('previous?.playing !== true'),
    'applyState 的上升沿判断缺 previous?.playing !== true：暂停中拿不到词、恢复后没人补拉');
  assert.ok(applyStateRegion.includes('next.playing === true'),
    'applyState 的上升沿判断缺 next.playing === true：判不出恢复播放的时机');
  assert.match(applyStateRegion, /scheduleLyricRetry\(trackId\)/,
    'applyState 上升沿没有 scheduleLyricRetry(trackId)：resume 后不会补拉，可能永久空行');
  // B15.1：resume 上升沿是「新的取词机会」，补拉前必须先把退避档位归零，
  // 否则会一直在稳态 5s 档上等下一拍（等于没补拉）；且不得被 timer-null 守卫短路。
  assert.ok(applyStateRegion.includes('lyricsRetryAttemptRef.current = 0;'),
    'applyState 的 resume 补拉前没有 lyricsRetryAttemptRef.current = 0：恢复播放后会从当前档位继续退避，仍要等最多 5s');
  assert.ok(!applyStateRegion.includes('lyricsRetryTimerRef.current === null'),
    'applyState 的 resume 补拉判据仍有 lyricsRetryTimerRef.current === null：有挂起 timer 时归零被短路成 no-op（P2-1 回归）');
  assert.match(applyStateRegion, /lyricsRetryAttemptRef\.current = 0;\s*(?:\/\/[^\n]*\r?\n\s*)*scheduleLyricRetry\(/,
    'applyState 归零后未紧跟 scheduleLyricRetry(：档位归零了却不重排早拍');

  // visibility 订阅回调：恢复可见且仍空行时补排一次重试。
  // 结束标记收窄到「订阅回调收尾的下一段声明」，避免把 onVisibilityChange 那处也包进来
  // （旧的 ']);' 会一路吃到 useEffect 尾部的依赖数组，导致删掉订阅回调内的归零断言仍绿）。
  const visibilityRegion = sliceBetween(
    source,
    "transport.subscribe('visibility'",
    '\n\n        const onVisibilityChange = () => {',
    'visibility 订阅',
  );
  assert.match(visibilityRegion, /scheduleLyricRetry\(/,
    'visibility 订阅回调没有 scheduleLyricRetry(：界面重新可见时不会补拉仍空的歌词');
  assert.ok(visibilityRegion.includes('lyricsRetryAttemptRef.current = 0;'),
    'visibility 订阅补拉前没有 lyricsRetryAttemptRef.current = 0：重新可见后仍按旧档位退避');
  assert.ok(!visibilityRegion.includes('lyricsRetryTimerRef.current === null'),
    'visibility 订阅补拉判据仍有 lyricsRetryTimerRef.current === null：有挂起 timer 时归零被短路成 no-op（P2-1 回归）');
  assert.match(visibilityRegion, /lyricsRetryAttemptRef\.current = 0;\s*(?:\/\/[^\n]*\r?\n\s*)*scheduleLyricRetry\(/,
    'visibility 订阅归零后未紧跟 scheduleLyricRetry(：档位归零了却不重排早拍');

  // document.visibilitychange 路径同样要归零（与上面订阅是两条独立恢复入口）。
  const docVisibilityRegion = sliceBetween(
    source,
    'const onVisibilityChange = () => {',
    "document.addEventListener('visibilitychange'",
    'onVisibilityChange',
  );
  assert.ok(docVisibilityRegion.includes('lyricsRetryAttemptRef.current = 0;'),
    'onVisibilityChange 补拉前没有 lyricsRetryAttemptRef.current = 0：标签页切回后会按旧档位退避');
  assert.ok(!docVisibilityRegion.includes('lyricsRetryTimerRef.current === null'),
    'onVisibilityChange 补拉判据仍有 lyricsRetryTimerRef.current === null：有挂起 timer 时归零被短路成 no-op（P2-1 回归）');
  assert.match(docVisibilityRegion, /lyricsRetryAttemptRef\.current = 0;\s*(?:\/\/[^\n]*\r?\n\s*)*scheduleLyricRetry\(/,
    'onVisibilityChange 归零后未紧跟 scheduleLyricRetry(：档位归零了却不重排早拍');
});

/* ------------------------------------------------------------------ 源码侧：UI 契约面 */

test('LocalVisualStage：暴露 lyricState 与 data-lyric-state', (t) => {
  const source = readSource(t, path.join(LOCAL_DIR, 'LocalVisualStage.tsx'));
  if (source === null) return;
  assert.match(source, /lyricState\?: 'idle' \| 'loading' \| 'loaded' \| 'empty';/,
    'LocalVisualStageProps 缺 lyricState 联合类型：状态镜像没有类型出口');
  assert.match(source, /data-lyric-state=\{lyricState\}/,
    '舞台 div 缺 data-lyric-state={lyricState}：探针无法区分「还没取到」与「宿主无词」');
});

test('LocalPlayer：向舞台传 lyricState，并在歌词态渲染空态提示', (t) => {
  const source = readSource(t, path.join(LOCAL_DIR, 'LocalPlayer.tsx'));
  if (source === null) return;
  assert.match(source, /lyricState=\{lyricState\}/,
    'LocalPlayer 未把 lyricState 传给 LocalVisualStage：data-lyric-state 永远是 idle');
  assert.ok(source.includes('local-lyrics-empty'),
    'LocalPlayer 缺 .local-lyrics-empty：歌词态宿主无词时仍是一片空白，用户无法区分卡死与无词');
  assert.ok(source.includes('noLyricsHint'),
    'LocalPlayer 缺 noLyricsHint：空态提示没有文案键');
  // 空态提示只在歌词态渲染（海报态已有左下角的 .local-no-lyrics 胶囊）。
  assert.match(source, /wallView === 'lyrics' && lyricState === 'empty'/,
    '空态提示的渲染条件应是「歌词态且 empty」：条件写错会在取词中闪提示或在海报态误显');

  // B15：空态提示从 2s 延后到首次空回执起满 8s，慢取词不再被过早宣判「无词」。
  assert.match(source, /const LYRIC_EMPTY_HINT_DELAY_MS = 8000;/,
    '缺 LYRIC_EMPTY_HINT_DELAY_MS = 8000：空态提示会退回 B14 的 2s 闪现，慢取词曲目先看到「暂无可用歌词」假象');
  assert.ok(source.includes('lyricsEmptySinceRef'),
    '缺 lyricsEmptySinceRef：没有记录首次 empty 时刻，无法按剩余时间确认空态');
  assert.ok(!/, 2000\)/.test(source),
    '又出现旧的 , 2000) 定时写法：空态提示会退回 2s 即亮，B15 的 8s 延迟确认被短路');
});

test('local.css：新增 .local-lyrics-empty 规则', (t) => {
  const source = readSource(t, path.join(LOCAL_DIR, 'local.css'));
  if (source === null) return;
  assert.match(source, /\.local-lyrics-empty\s*\{/,
    'local.css 缺 .local-lyrics-empty：空态提示没有样式，会退化成左上角裸文本');
});

test('localPlayerI18n：zh-CN / en 都有 noLyricsHint', (t) => {
  const source = readSource(t, path.join(LOCAL_DIR, 'localPlayerI18n.ts'));
  if (source === null) return;
  const zh = sliceBetween(source, '"zh-CN": {', '"en": {', 'zh-CN 段');
  const en = sliceBetween(source, '"en": {', '\n};', 'en 段');
  assert.ok(zh.includes('"noLyricsHint"'), 'zh-CN 字典缺 noLyricsHint：中文界面空态提示会漏键');
  assert.ok(en.includes('"noLyricsHint"'), 'en 字典缺 noLyricsHint：英文界面空态提示会漏键');
});

test('01-folia-host.js：frame load 除 visibility 外补推一次 lyrics', (t) => {
  if (!fs.existsSync(HOST_FILE)) {
    t.skip(`宿主文件不在本机（试过 ${HOST_FILE}）。`);
    return;
  }
  const source = fs.readFileSync(HOST_FILE, 'utf8');
  // 结束标记用监听体内的独有语句，避开 event('visibility', {...}) 行尾的 `});`。
  const region = sliceBetween(
    source,
    "frame.addEventListener('load'",
    'if (active) attachFrameActivity();',
    'frame load 监听',
  );
  assert.ok(region.includes("event('visibility'"),
    'frame load 监听丢了 event(\'visibility\')：会把既有可见性同步改坏');
  assert.ok(region.includes("event('lyrics'"),
    'frame load 监听缺 event(\'lyrics\', getLyrics())：宿主事件早于订阅的首帧竞态没关，进入即空窗');
});

test('01-folia-host.js：getLyrics 透传 fallback 行（只跳过无文本行）', (t) => {
  if (!fs.existsSync(HOST_FILE)) {
    t.skip(`宿主文件不在本机（试过 ${HOST_FILE}）。`);
    return;
  }
  const source = fs.readFileSync(HOST_FILE, 'utf8');
  const region = sliceBetween(source, 'function getLyrics() {', 'function lyricsSignature()', 'getLyrics');
  assert.ok(!region.includes('|| line.fallback'),
    'getLyrics 又整行丢弃 fallback：经典模式会显示「歌名 - 歌手」占位词，嵌入面却空白');
  assert.match(region, /if \(!line \|\| !line\.text\) continue;/,
    'getLyrics 过滤条件应只跳过无文本行：fallback 透传后慢取词曲目才有占位词可显示');
});

/* ------------------------------------------------------------------ 产物侧 */

test('产物带着 B14 标记：重建后适配层回退会在这里红，而不是等用户看到空白', () => {
  assert.ok(fs.existsSync(VENDOR), 'public/vendor/folia 尚未复制');
  const files = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      if (fs.statSync(full).isDirectory()) walk(full);
      else files.push(full);
    }
  };
  walk(VENDOR);
  const buffers = files.map(file => fs.readFileSync(file));
  // ASCII 标记按 latin1 读（与既有产物守卫同口径）；中文文案是 UTF-8 字节，必须按 utf8 解码，
  // 否则按 latin1 会得到乱码、永远匹配不到原文。
  const all = buffers.map(buf => buf.toString('latin1')).join('\n');
  const allUtf8 = buffers.map(buf => buf.toString('utf8')).join('\n');
  assert.ok(all.includes('data-lyric-state'),
    '产物里找不到 data-lyric-state：LocalVisualStage 的状态镜像没进包，探针/报障失去依据');
  // B14.1：local-lyrics-empty 收紧为「className 与 data-testid 同现」的组合形态——
  // 只出现类名可能是别的元素/字符串，两者一起才说明空态提示组件真进了构建图。
  assert.match(all, /className"?\s*[=:]\s*["'`]local-lyrics-empty["'`]/,
    '产物里找不到 className 为 local-lyrics-empty 的节点：歌词态空态提示组件没进包，宿主无词时用户仍看到纯空白');
  assert.match(all, /data-testid"?\s*[=:]\s*["'`]local-lyrics-empty["'`]/,
    '产物里找不到 data-testid=local-lyrics-empty：QA/报障定位不到空态提示节点');
  assert.ok(allUtf8.includes('当前歌曲暂无可用歌词'),
    '产物里找不到「当前歌曲暂无可用歌词」：i18n 文案没进包，中文空态提示会漏成原始键');
  assert.ok(allUtf8.includes('No lyrics available for this song'),
    '产物里找不到英文案 No lyrics available for this song：en 字典文案没进包，英文空态提示会漏成原始键');

  /*
   * CSS 规则必须落在 index.html 真正链接（rel=stylesheet）的某个 assets/*.css 里，
   * 否则「规则写在被引入的文件之外」会假绿（照抄 tests/folia-static-surface.test.js 的
   * linkedCss 口径：modulepreload 只是预载，不算样式引入）。
   */
  const htmlPath = path.join(VENDOR, 'index.html');
  assert.ok(fs.existsSync(htmlPath), '产物缺 index.html，无法核对 CSS 链接');
  const html = fs.readFileSync(htmlPath, 'utf8');
  const assetsDir = path.join(VENDOR, 'assets');
  const cssFiles = fs.readdirSync(assetsDir).filter((name) => name.endsWith('.css'));
  assert.ok(cssFiles.length > 0, 'assets 下没有 CSS 产物');
  const cssText = new Map(cssFiles.map((name) => [
    name,
    fs.readFileSync(path.join(assetsDir, name), 'utf8'),
  ]));
  const linkedCss = [...html.matchAll(/<link\b[^>]*\brel=["']stylesheet["'][^>]*>/gi)]
    .map((tag) => (tag[0].match(/\bhref=["']([^"']+)["']/i) || [])[1])
    .filter(Boolean)
    .map((href) => href.replace(/^\.\//, '').replace(/^assets\//, ''))
    .filter((file) => cssText.has(file));
  assert.ok(linkedCss.length > 0, 'index.html 未链接任何 assets/*.css');
  const emptyRuleFile = [...cssText.entries()].find(([, text]) => text.includes('.local-lyrics-empty{'));
  assert.ok(emptyRuleFile, '产物 CSS 缺 .local-lyrics-empty{ 规则：空态提示没有样式，会退化成裸文本')
  assert.ok(linkedCss.includes(emptyRuleFile[0]),
    `${emptyRuleFile[0]} 含 .local-lyrics-empty{ 但未被 index.html 链接（假绿：规则不在生效样式里）`);
});
