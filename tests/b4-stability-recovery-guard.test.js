'use strict';

// Batch 4 · 稳定性与异常恢复守卫测试。
// 覆盖：崩溃报告脱敏（原始文本 + JSON 序列化形态）、诊断日志双边界、
//       renderer 恢复上限的安全退出、电源/显示器路径、恢复后状态守恒契约。
// 运行：node tests/b4-stability-recovery-guard.test.js

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const appRoot = path.resolve(__dirname, '..');
const policy = require(path.join(appRoot, 'desktop', 'diag-log-policy.js'));
const mainText = fs.readFileSync(path.join(appRoot, 'desktop', 'main.js'), 'utf8');
const weRuntimeText = fs.readFileSync(path.join(appRoot, 'desktop', 'wallpaper-engine-runtime.js'), 'utf8');
const beatDjStateText = fs.readFileSync(
  path.join(appRoot, 'public', 'js', 'modules', '00-state', '03-beat-dj-state.js'),
  'utf8'
);
const preferencesStateText = fs.readFileSync(
  path.join(appRoot, 'public', 'js', 'modules', '00-state', '02-preferences-ui-modes.js'),
  'utf8'
);
const serverText = fs.readFileSync(path.join(appRoot, 'server.js'), 'utf8');
const faultsText = fs.readFileSync(path.join(appRoot, 'scripts', 'perf', 'lib', 'b4-faults.js'), 'utf8');

const TMP_ROOT = path.join(appRoot, 'outputs', 'perf', 'b4', '_guard-tmp');

function sourceBlock(text, startNeedle, endNeedle) {
  const start = text.indexOf(startNeedle);
  assert(start >= 0, `缺少源码片段: ${startNeedle}`);
  const end = text.indexOf(endNeedle, start + startNeedle.length);
  assert(end > start, `缺少源码片段结束标记: ${endNeedle}`);
  return text.slice(start, end);
}

function freshDir(label) {
  const dir = path.join(TMP_ROOT, label + '-' + process.pid + '-' + Date.now());
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// ---------------------------------------------------------------- 1. 脱敏

function testRedaction() {
  const { redactSensitiveText, redactSensitiveJson } = policy;

  // --- 查询串 / URL ---
  const url = redactSensitiveText('https://media.example.com/a.mp4?token=SECRET123&idx=7&sign=abc');
  assert(!/SECRET123/.test(url), 'URL token 必须被脱敏');
  assert(!/sign=abc/.test(url), 'URL sign 必须被脱敏');
  assert(/idx=7/.test(url), '非敏感查询参数必须保留，便于定位问题');

  // HTML 实体分隔符
  const amp = redactSensitiveText('http://h/x?a=1&amp;password=SECRET123');
  assert(!/SECRET123/.test(amp), '&amp; 分隔的敏感参数也必须脱敏');

  // 本地媒体代理地址：path 值是 percent-encoded 的本地绝对路径
  const proxy = redactSensitiveText('http://127.0.0.1:3000/api/local-file?token=SECRET&path=C%3A%5CUsers%5CAdministrator%5CMusic%5Ca.flac');
  assert(!/SECRET/.test(proxy), '媒体代理 token 必须被脱敏');
  assert(!/Administrator/.test(proxy), '媒体代理 path 里的用户名必须被脱敏（percent-encoded 形态）');

  // 纯数字/布尔字面量不得误伤
  const safeQuery = redactSensitiveText('http://127.0.0.1:3000/?startupAttempt=1&idx=7&code=200&sign=1&auth=false');
  assert(/startupAttempt=1/.test(safeQuery), '本地回环地址不得被误伤');
  assert(/code=200/.test(safeQuery), '纯数字诊断参数不得被误伤');
  assert(/auth=false/.test(safeQuery), '布尔诊断参数不得被误伤');

  // --- header / 凭证 ---
  const header = redactSensitiveText('Authorization: Bearer abc.def.ghi');
  assert(!/abc\.def/.test(header), 'Authorization 值必须被脱敏');
  assert(/Authorization: \[redacted\]/.test(header), 'Authorization 键名保留、值脱敏');

  const quoted = redactSensitiveText('Authorization: "Bearer SECRET123"');
  assert(!/SECRET123/.test(quoted), '引号包裹的 header 值必须脱敏');

  // Cookie 多值：整段脱敏，不能只脱第一项
  const cookie = redactSensitiveText('Cookie: theme=dark; session=SECRET123');
  assert(!/SECRET123/.test(cookie), 'Cookie 中非首项的凭证必须脱敏');
  assert(!/theme=dark/.test(cookie), 'Cookie 值整段脱敏，避免只脱一项造成误判');

  const bareForm = redactSensitiveText('login failed: password=SECRET123 user=admin');
  assert(!/SECRET123/.test(bareForm), '裸 key=value 形态的密码必须脱敏');
  assert(/user=admin/.test(bareForm), '非敏感键值必须保留');

  const bareBearer = redactSensitiveText('auth header missing, got: Bearer abcdef123456');
  assert(!/abcdef123456/.test(bareBearer), '裸 Bearer 令牌必须脱敏');

  // --- 隐私路径 ---
  const winPath = redactSensitiveText('C:\\Users\\Administrator\\Music\\song.flac');
  assert(!/Administrator/.test(winPath), 'Windows 用户目录用户名必须被脱敏');
  assert(/song\.flac/.test(winPath), '文件名必须保留，便于定位问题');

  const winShort = redactSensitiveText('C:\\Users\\Administrator');
  assert(!/Administrator/.test(winShort), '仅一级的 Windows 用户目录也要脱敏（off-by-one）');

  // 非用户目录不得被误伤
  const otherDrive = redactSensitiveText('D:\\Games\\WallpaperEngine\\wallpaper32.exe');
  assert(otherDrive === 'D:\\Games\\WallpaperEngine\\wallpaper32.exe', '非用户目录的盘符路径不得被截断');

  const slashPath = redactSensitiveText('C:/Users/Administrator/Music/song.flac');
  assert(!/Administrator/.test(slashPath), '正斜杠形态的 Windows 隐私路径必须被脱敏');

  const unc = redactSensitiveText('\\\\server\\share\\Users\\Alice\\file.flac');
  assert(!/Alice/.test(unc), 'UNC 用户目录必须被脱敏');

  const unixPath = redactSensitiveText('/home/alice/Music/song.flac');
  assert(!/alice/.test(unixPath), 'Unix 完整隐私路径必须被脱敏');

  const unixShort = redactSensitiveText('/Users/Administrator');
  assert(!/Administrator/.test(unixShort), '仅一级的 Unix 用户目录也要被脱敏');

  const userinfo = redactSensitiveText('https://user:pass@host.example.com/x');
  assert(!/:pass@/.test(userinfo), 'URL userinfo 密码必须被脱敏');
  assert(/host\.example\.com/.test(userinfo), 'host 必须保留');

  // --- JSON 序列化形态（崩溃 extras 的真实形态）---
  const json = redactSensitiveJson({ url: 'https://h/x?token=zzz', userData: 'C:\\Users\\Bob\\AppData' });
  assert(!/zzz/.test(json), 'JSON 内的 token 必须被脱敏');
  assert(!/Bob/.test(json), 'JSON 内的 Windows 隐私路径必须被脱敏（JSON 转义形态）');

  const jsonKey = redactSensitiveJson({ token: 'TOPSECRET', password: 'P@ss', access_token: 'AT' });
  assert(!/TOPSECRET/.test(jsonKey), 'JSON 键形态 "token":"..." 必须脱敏（引号会让普通 header 规则失配）');
  assert(!/P@ss/.test(jsonKey), 'JSON 键形态 "password":"..." 必须脱敏');
  assert(!/\bAT\b/.test(jsonKey), 'JSON 键形态 "access_token":"..." 必须脱敏');

  const jsonSafe = redactSensitiveJson({ code: 200, ok: true, idx: 7 });
  assert(/200/.test(jsonSafe) && /"ok":true/.test(jsonSafe), 'JSON 里的数字/布尔不得误伤');

  // --- 引号结尾的路径：JSON 值形如 "C:\\Users\\Alice" 时路径正好结束于用户名 ---
  const jsonPathEnd = redactSensitiveJson({ userData: 'C:\\Users\\Alice' });
  assert(!/Alice/.test(jsonPathEnd), 'JSON 引号结尾的 Windows 隐私路径必须脱敏（lookahead 需含引号）');
  const jsonPathEndFwd = redactSensitiveJson({ u: 'C:/Users/Alice' });
  assert(!/Alice/.test(jsonPathEndFwd), 'JSON 引号结尾的正斜杠隐私路径必须脱敏');
  const jsonPathEndUnc = redactSensitiveJson({ u: '\\\\srv\\share\\Users\\Alice' });
  assert(!/Alice/.test(jsonPathEndUnc), 'JSON 引号结尾的 UNC 隐私路径必须脱敏');
  const lowerWinPath = redactSensitiveText('C:\\users\\Administrator\\a.flac');
  assert(!/Administrator/.test(lowerWinPath), 'Windows 路径大小写不敏感（C:\\users\\...）');

  // --- 强凭证键：值是纯数字/布尔也必须脱敏 ---
  assert(!/12345/.test(redactSensitiveText('password=12345')), '数字形态的密码不得因「纯数字豁免」漏脱');
  assert(!/000111/.test(redactSensitiveText('token=000111')), '数字形态的 token 不得漏脱');
  assert(!/12345/.test(redactSensitiveJson({ password: 12345 })), 'JSON 数字形态的 password 不得漏脱');
  assert(!/true/.test(redactSensitiveJson({ token: true })), 'JSON 布尔形态的 token 不得漏脱');

  // --- Authorization 多段值：不能只脱第一段 ---
  const digest = redactSensitiveText('Authorization: Digest username="bob", uri="/x"');
  assert(!/bob/.test(digest), 'Authorization 多段凭证不得只脱第一段');
  const tokenScheme = redactSensitiveText('Authorization: Token abcdef123456');
  assert(!/abcdef123456/.test(tokenScheme), 'Token 方案也必须整段脱敏');

  // --- code/key 是诊断字段名，不得整类脱掉 ---
  const startupState = redactSensitiveJson({ phase: 'failed', code: 'SF-BOOT-GPU' });
  assert(/SF-BOOT-GPU/.test(startupState), 'startup-state.json 的错误码不得被当凭证脱掉（否则无法定位启动失败）');
  assert(/"key":"F5"/.test(redactSensitiveJson({ key: 'F5' })), 'key 作为快捷键字段不得被脱掉');
  // 但查询串里的 code/key 仍按凭证处理
  assert(!/abc123/.test(redactSensitiveText('?code=abc123&x=1')), '查询串里的 code 仍必须脱敏（OAuth code）');

  // --- percent-encoded 用户目录：必须由编码规则真正命中 ---
  // （键名 foo 不在敏感键列表，避开查询串规则，确保走的是 WIN_USER_DIR_ENCODED_RE）
  const encoded = redactSensitiveText('https://h/p?foo=C%3A%5CUsers%5CAdministrator%5CMusic%5Ca.flac');
  assert(!/Administrator/.test(encoded), 'percent-encoded 用户目录必须被脱敏（真正命中编码规则）');
}

// ---------------------------------------------------------------- 2. 日志边界

function testPruneBounds() {
  const dir = freshDir('prune');
  const names = [];
  for (let i = 0; i < 12; i += 1) {
    const name = `stellaflix-crash-2026-01-01T00-00-${String(i).padStart(2, '0')}.log`;
    fs.writeFileSync(path.join(dir, name), 'x'.repeat(1024));
    names.push(name);
  }
  const removed = policy.pruneLogFiles(dir, { maxFiles: 5, maxTotalBytes: 6 * 1024 });
  const left = fs.readdirSync(dir);
  assert(left.length <= 5, `crash-logs 文件数必须 ≤ 上限（实际 ${left.length}）`);
  const total = left.reduce((sum, name) => sum + fs.statSync(path.join(dir, name)).size, 0);
  assert(total <= 6 * 1024, `crash-logs 总字节必须 ≤ 上限（实际 ${total}）`);
  assert(removed.length > 0, '必须记录被清理的旧文件');
  // 下界：最新的那份必须还在，且内容不能被删光
  assert(left.length >= 1, '淘汰不得删光，最新一份必须保留');
  const newest = names[names.length - 1];
  assert(left.indexOf(newest) >= 0, `最新文件必须保留（实际保留 ${left.join(',')}）`);
  assert(fs.readFileSync(path.join(dir, newest), 'utf8').length === 1024, '保留文件的原始内容不得被破坏');

  // 单个超大文件不得把目录删空
  const dir2 = freshDir('prune-big');
  fs.writeFileSync(path.join(dir2, 'old.log'), 'y'.repeat(1024));
  fs.writeFileSync(path.join(dir2, 'new.log'), 'z'.repeat(9 * 1024 * 1024));
  policy.pruneLogFiles(dir2, { maxFiles: 8, maxTotalBytes: 4 * 1024 * 1024 });
  const left2 = fs.readdirSync(dir2);
  assert(left2.length >= 1, '新写入的超大文件不得被整份删除（否则日志路径失效）');
}

function testAppendBounded() {
  const dir = freshDir('append');
  const file = path.join(dir, 'startup-error.log');
  const chunk = 'y'.repeat(4096) + '\n';
  for (let i = 0; i < 20; i += 1) policy.appendBounded(file, chunk, 8192);
  const size = fs.statSync(file).size;
  assert(size <= 8192, `单文件日志必须严格 ≤ 字节上限（实际 ${size}）`);
  const text = fs.readFileSync(file, 'utf8');
  assert(text.indexOf('[truncated]') >= 0, '超限必须留下截断标记，不能静默丢失');
  assert(text.indexOf('y') >= 0, '截断后仍必须保留内容，不能只剩标记');

  // 大 payload 单次写入也要封顶
  const big = path.join(dir, 'big.log');
  policy.appendBounded(big, 'q'.repeat(5000), 1024);
  assert(fs.statSync(big).size <= 1024, '单次超限写入也必须严格 ≤ 上限');
}

// ---------------------------------------------------------------- 3. 主进程契约

function testCrashDiagPolicyWiring() {
  const diagBlock = sourceBlock(mainText, 'function _diag(tag, detail, extras)', "process.on('uncaughtException'");
  assert(diagBlock.indexOf('redactSensitiveJson') >= 0, '_diag 必须对 Detail/Extras 脱敏');
  assert(diagBlock.indexOf('redactSensitiveText') >= 0, '_diag 必须对 Error 文本脱敏');
  assert(diagBlock.indexOf('pruneLogFiles') >= 0, '_diag 必须清理 crash-logs 边界');
  assert(diagBlock.indexOf('crashLogMaxFiles') >= 0, 'crash-logs 必须使用数量上限常量');

  const errorLogBlock = sourceBlock(mainText, 'function writeStartupErrorLog(context, code, error)', 'function startupStageLabel');
  assert(errorLogBlock.indexOf('appendBounded') >= 0, '启动错误日志必须走有界追加');
  assert(errorLogBlock.indexOf('startupErrorMaxBytes') >= 0, '启动错误日志必须有字节上限常量');
  assert(errorLogBlock.indexOf('redactSensitiveText') >= 0, '启动错误日志必须脱敏（含 userData 隐私路径）');

  const metricsBlock = sourceBlock(mainText, 'function logAppMetricsSnapshot(tag)', 'function stopUnresponsiveMetrics()');
  assert(metricsBlock.indexOf('appendBounded') >= 0, 'unresponsive 指标日志必须走有界追加');
  assert(metricsBlock.indexOf('metricsMaxBytes') >= 0, 'unresponsive 指标日志必须有字节上限常量');

  const startupStateBlock = sourceBlock(mainText, 'function writeStartupState(phase, detail = {})', 'function writeStartupErrorLog');
  assert(startupStateBlock.indexOf('redactSensitiveJson') >= 0, 'startup-state.json 含 userData/sessionData，落盘前必须脱敏');

  const quitBlock = sourceBlock(mainText, 'const originalQuit = app.quit.bind(app);', 'bindStartupFailureHandlers();');
  assert(quitBlock.indexOf('app-quit.log') >= 0, '正常退出必须写独立记录，不得占用 crash-logs 配额');

  const weDiagBlock = sourceBlock(weRuntimeText, 'function weDiag(event, fields = {})', 'function noteWeDiagEvent');
  assert(weDiagBlock.indexOf('appendBounded') >= 0, 'Wallpaper Engine 诊断日志必须有界');
  assert(weDiagBlock.indexOf('redactSensitiveText') >= 0, 'Wallpaper Engine 诊断行必须脱敏');

  // 「所有诊断日志」包括本地服务的渲染诊断落盘，不得漏掉。
  const diagRoute = sourceBlock(serverText, "if (pn === '/api/diag-log') {", '// ---------- 海报平均色');
  assert(diagRoute.indexOf('appendBounded') >= 0, '渲染诊断落盘必须走有界追加');
  assert(diagRoute.indexOf('redactSensitiveText') >= 0, '渲染诊断落盘必须先脱敏');
  assert(diagRoute.indexOf('appendFileSync') < 0, '渲染诊断落盘不得回到无界追加');
}

function testRecoveryLimitSafeExit() {
  const recoveryBlock = sourceBlock(
    mainText,
    'function recoverMainWindowAfterRendererGone(win, details = {}, cleanupPromise = null)',
    'async function loadMainWindowWithRetry(win)'
  );
  assert(recoveryBlock.indexOf('dialog.showErrorBox(') < 0, '恢复上限路径不得使用同步阻塞的 showErrorBox（会假死）');
  assert(recoveryBlock.indexOf('showNonBlockingErrorDialog') >= 0, '恢复失败必须给出非阻塞的用户提示');
  assert(recoveryBlock.indexOf('appQuitting = true') >= 0, '达到恢复上限必须标记退出');
  assert(/setTimeout\(\(\) => app\.quit\(\), RECOVERY_FAILURE_DIALOG_QUIT_MS\)/.test(recoveryBlock), '达到恢复上限必须有界退出');

  // 上限必须由「返回值门控」，而不是只调用一次就继续走恢复
  assert(/if\s*\(!attempt\)/.test(recoveryBlock), '恢复尝试必须用 reserveMainWindowRendererRecoveryAttempt() 的返回值门控，否则会变成无限 reload');
  const maxAttempts = Number((mainText.match(/RENDERER_RECOVERY_MAX_ATTEMPTS\s*=\s*(\d+)/) || [])[1]);
  assert(Number.isFinite(maxAttempts) && maxAttempts >= 1 && maxAttempts <= 10,
    `恢复次数上限必须是有界常量（实际 ${maxAttempts}）`);
  const windowMs = Number((mainText.match(/RENDERER_RECOVERY_WINDOW_MS\s*=\s*(\d+)/) || [])[1]);
  assert(Number.isFinite(windowMs) && windowMs > 0, `恢复窗口必须是有界常量（实际 ${windowMs}）`);

  const helperBlock = sourceBlock(mainText, 'function showNonBlockingErrorDialog(title, message)', 'function recoverMainWindowAfterRendererGone');
  assert(helperBlock.indexOf('dialog.showMessageBox') >= 0, '错误提示必须走非阻塞 showMessageBox');
  assert(helperBlock.indexOf('mainWindow') >= 0, '错误提示必须挂在存活主窗口上，否则会被遮挡');

  const uncaughtBlock = sourceBlock(mainText, "process.on('uncaughtException', (error) => {", "process.on('unhandledRejection'");
  assert(uncaughtBlock.indexOf('showNonBlockingErrorDialog') >= 0, '运行期未捕获异常不得阻塞主进程');
  assert(uncaughtBlock.indexOf('dialog.showErrorBox(') < 0, '运行期未捕获异常不得使用 showErrorBox');
  assert(uncaughtBlock.indexOf('lastUncaughtDialogKey') >= 0, '异常风暴必须做弹窗去重');

  // 退出链路的同步清理块：任何一步抛错都不能阻断后续的退出重试
  const quitCleanup = sourceBlock(mainText, "if (appQuitCleanupPromise) return;", 'const quitMainWindow =');
  for (const fn of ['clearWallpaperEngineCaptureGrant', 'wallpaperEngineLibrary.dispose', 'closeLocalLibraryWatcher', 'closeLocalLibraryStore']) {
    const line = quitCleanup.split('\n').find((l) => l.indexOf(fn) >= 0) || '';
    assert(/try\s*\{/.test(line), `退出清理 ${fn} 必须包 try/catch，否则抛错会吊住退出`);
  }
}

function testPowerAndDisplayPaths() {
  assert(/powerMonitor\.on\('resume'/.test(mainText), '系统唤醒必须有处理路径');
  assert(/powerMonitor\.on\('unlock-screen'/.test(mainText), '锁屏解锁必须有处理路径');
  assert(/screen\.on\('display-added'/.test(mainText), '显示器插拔必须有处理路径');
  assert(/screen\.on\('display-removed'/.test(mainText), '显示器拔出必须有处理路径');
  assert(/screen\.on\('display-metrics-changed'/.test(mainText), '刷新率/缩放变化必须有处理路径');
  const displayBlock = sourceBlock(mainText, 'const handleDisplayLayoutChanged =', "screen.on('display-metrics-changed'");
  assert(displayBlock.indexOf('ensureMainWindowInsideDisplay') >= 0, '显示布局变化后必须把主窗口拉回可用显示区');
  assert(displayBlock.indexOf('coverWallpaperRuntime.reconcile') >= 0, '显示布局变化后必须协调壁纸层');
  // 注册处必须真的挂了非空处理器，而不是只注册不做处理
  const registration = mainText.slice(mainText.indexOf("screen.on('display-metrics-changed'"), mainText.indexOf("screen.on('display-metrics-changed'") + 200);
  assert(/handleDisplayLayoutChanged/.test(registration), 'display-metrics-changed 必须挂到具体处理器');
}

function testStateConservationContract() {
  // 恢复后能否保留状态，取决于渲染层是否在重载后重新读取持久化存储。
  assert(preferencesStateText.indexOf("localStorage.getItem('apex-player-volume')") >= 0,
    '音量设置必须从持久化存储读取（readSavedVolume 定义在 02-preferences-ui-modes.js），否则崩溃恢复会静默重置用户设置');
  assert(beatDjStateText.indexOf('var targetVolume = readSavedVolume()') >= 0,
    '启动时必须以持久化音量初始化 targetVolume（消费点 03-beat-dj-state.js）');
  const recoveryBlock = sourceBlock(
    mainText,
    'function recoverMainWindowAfterRendererGone(win, details = {}, cleanupPromise = null)',
    'async function loadMainWindowWithRetry(win)'
  );
  assert(recoveryBlock.indexOf('const keepFullscreen = win.isFullScreen() || windowFullscreenActive') >= 0, '恢复必须快照窗口全屏状态');
  assert(recoveryBlock.indexOf('const keepIntentionallyHidden = win.__stellaflixIntentionalHide === true') >= 0, '恢复必须快照托盘主动隐藏状态');
  assert(recoveryBlock.indexOf('loadMainWindowWithRetry') >= 0, '恢复必须走与启动同一套有界重载链路（同文档 → localStorage 状态守恒）');
}

// 数值契约：边界常量不能只「存在」，还要是计划要求的值。
function testDiagLogDefaultsContract() {
  const d = policy.DEFAULTS;
  assert(d.crashLogMaxFiles === 8, `crash-logs 文件数上限应为 8（实际 ${d.crashLogMaxFiles}）`);
  assert(d.crashLogMaxTotalBytes === 4 * 1024 * 1024, `crash-logs 总字节上限应为 4 MB（实际 ${d.crashLogMaxTotalBytes}）`);
  assert(d.crashLogMaxFileBytes > 0 && d.crashLogMaxFileBytes <= d.crashLogMaxTotalBytes,
    `单份崩溃报告上限必须为正且不超过目录总量（实际 ${d.crashLogMaxFileBytes}）`);
  assert(d.startupErrorMaxBytes === 1024 * 1024, `启动错误日志上限应为 1 MB（实际 ${d.startupErrorMaxBytes}）`);
  assert(d.metricsMaxBytes === 256 * 1024, `unresponsive 指标日志上限应为 256 KB（实际 ${d.metricsMaxBytes}）`);
  // _diag 必须真的用单文件上限，否则 prune 保留最新一份时总量仍可被巨型报告击穿
  const diagBlock = sourceBlock(mainText, 'function _diag(tag, detail, extras)', "process.on('uncaughtException'");
  assert(diagBlock.indexOf('crashLogMaxFileBytes') >= 0, '_diag 必须对单份崩溃报告使用字节上限');
  assert(diagBlock.indexOf('[truncated]') >= 0, '单份报告超限必须留下截断标记');
  // app-quit.log 不得未脱敏（主进程栈帧含完整用户目录）
  const quitBlock = sourceBlock(mainText, 'const originalQuit = app.quit.bind(app);', 'bindStartupFailureHandlers();');
  assert(quitBlock.indexOf('redactSensitiveJson') >= 0, 'app-quit.log 落盘前必须脱敏');
  // 启动错误日志写盘失败必须有日志，且不得声称日志一定存在
  assert(/if\s*\(!wrote\)/.test(mainText), 'appendBounded 返回 false 时必须有告警，不能静默当成功');
  // 退出清理的每项失败必须可诊断（不能又回到静默吞掉）
  const quitCleanup = sourceBlock(mainText, "if (appQuitCleanupPromise) return;", 'const quitMainWindow =');
  assert(!/\/\* ignore \*\//.test(quitCleanup), '退出清理不得再静默吞掉异常（资源回收必须可诊断）');
}

// 故障注入工装的口径契约：避免「假通过」与「恒空的比对」。
function testFaultHarnessContract() {
  assert(faultsText.indexOf('diffWindowState') >= 0, '工装必须提供专门的窗口状态比对（windowState 字段与 store 零交集）');
  assert(faultsText.indexOf('rec.windowDiff = diffWindowState(') >= 0, 'windowDiff 必须用 diffWindowState 计算');
  assert(faultsText.indexOf('diffState(winBefore') < 0, '不得再用 diffState 比较窗口状态（字段零交集 → windowDiff 恒为 {}）');
  assert(faultsText.indexOf('rec.winBefore = winBefore') >= 0, '窗口状态比对必须保留注入前快照，否则无法事后核对');
  // renderer-gone / limit 轮必须观测到 render-process-gone，而不是「调用没抛错」
  assert(faultsText.indexOf('crashRendererAndObserve') >= 0, 'renderer 崩溃注入必须监听 render-process-gone 事件');
  assert(faultsText.indexOf('rec.injected = true') < 0, 'renderer-gone 不得把「调用成功」直接记为注入成功');
  assert(faultsText.indexOf('round.injected = true') < 0, 'limit 轮不得把「调用成功」直接记为注入成功');
  // 退出后的主机级残留证据
  assert(faultsText.indexOf('sampleResidualElectron') >= 0, '安全退出轮必须落盘主机级残留进程证据');
}

try {
  testRedaction();
  testPruneBounds();
  testAppendBounded();
  testCrashDiagPolicyWiring();
  testRecoveryLimitSafeExit();
  testPowerAndDisplayPaths();
  testStateConservationContract();
  testDiagLogDefaultsContract();
  testFaultHarnessContract();
  console.log('[OK] B4 稳定性与异常恢复守卫：脱敏（含 JSON/引号/编码形态）/ 日志双边界 / 单份上限 / 恢复上限安全退出 / 电源与显示路径 / 状态守恒契约');
} catch (error) {
  console.error('[FAIL] ' + (error && error.stack || error));
  process.exitCode = 1;
} finally {
  try { fs.rmSync(TMP_ROOT, { recursive: true, force: true }); } catch (_e) { /* 清理失败不影响结论 */ }
}
