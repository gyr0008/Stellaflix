function stellaflixCacheStorageNode(id) {
  return document.getElementById(id);
}

function formatStellaflixCacheBytes(value) {
  var bytes = Math.max(0, Number(value) || 0);
  if (bytes < 1024) return bytes + ' B';
  var units = ['KB', 'MB', 'GB', 'TB'];
  var index = -1;
  do {
    bytes /= 1024;
    index += 1;
  } while (bytes >= 1024 && index < units.length - 1);
  return (bytes >= 100 || index === 0 ? bytes.toFixed(0) : bytes.toFixed(1)) + ' ' + units[index];
}

function setStellaflixCacheStorageText(id, value) {
  var node = stellaflixCacheStorageNode(id);
  if (node) node.textContent = value == null || value === '' ? '—' : String(value);
}

function applyStellaflixCacheSettings(snapshot) {
  if (!snapshot || !snapshot.ok) {
    setStellaflixCacheStorageText('cache-storage-total', '读取失败');
    setStellaflixCacheStorageText('cache-storage-note', snapshot && snapshot.error ? ('缓存设置不可用：' + snapshot.error) : '缓存设置不可用');
    return;
  }
  var settings = snapshot.settings || {};
  var usage = snapshot.usage || {};
  setStellaflixCacheStorageText('cache-storage-root', settings.rootPath);
  setStellaflixCacheStorageText('cache-storage-total', '已占用 ' + formatStellaflixCacheBytes(usage.totalManagedBytes));
  setStellaflixCacheStorageText('cache-storage-lyrics-path', settings.lyricsPath);
  setStellaflixCacheStorageText('cache-storage-lyrics-size', formatStellaflixCacheBytes(usage.lyricsBytes));
  setStellaflixCacheStorageText('cache-storage-chromium-path', settings.activeChromiumPath || settings.chromiumPath);
  setStellaflixCacheStorageText('cache-storage-chromium-size', formatStellaflixCacheBytes(usage.chromiumBytes));
  setStellaflixCacheStorageText('cache-storage-beatmaps-path', settings.activeBeatmapsPath || settings.beatmapsPath);
  setStellaflixCacheStorageText('cache-storage-beatmaps-size', formatStellaflixCacheBytes(usage.beatmapsBytes));
  setStellaflixCacheStorageText('cache-storage-wallpaper-path', settings.activeWallpaperEnginePath || settings.wallpaperEnginePath);
  setStellaflixCacheStorageText('cache-storage-wallpaper-size', formatStellaflixCacheBytes(usage.wallpaperEngineBytes));
  setStellaflixCacheStorageText('cache-storage-userdata-path', settings.userDataPath || '系统安全数据目录');
  setStellaflixCacheStorageText('cache-storage-userdata-size', formatStellaflixCacheBytes(usage.userDataBytes));
  var restartButton = stellaflixCacheStorageNode('cache-storage-restart');
  if (restartButton) restartButton.hidden = !settings.restartRequired;
  setStellaflixCacheStorageText(
    'cache-storage-note',
    settings.restartRequired
      ? '歌词缓存已切换；封面、网络、音频分片、节奏分析与 WE 静音场景将在重启后改用新目录。'
      : '歌词缓存立即生效；封面、网络、音频分片、节奏分析与 WE 静音场景已使用此目录。'
  );
}

function refreshStellaflixCacheSettings() {
  // 面板每次刷新占用时顺带对齐「联网补全」开关状态：用户可能在别的入口改过。
  refreshStellaflixArtistWarmState();
  if (!window.desktopWindow || typeof window.desktopWindow.getCacheSettings !== 'function') {
    applyStellaflixCacheSettings({ ok: false, error: '仅桌面版支持本地缓存路径设置' });
    return Promise.resolve();
  }
  setStellaflixCacheStorageText('cache-storage-total', '正在统计...');
  return window.desktopWindow.getCacheSettings().then(applyStellaflixCacheSettings).catch(function (error) {
    applyStellaflixCacheSettings({ ok: false, error: error && error.message || '读取失败' });
  });
}

function chooseStellaflixCacheRoot() {
  if (!window.desktopWindow || typeof window.desktopWindow.chooseCacheDirectory !== 'function') return;
  window.desktopWindow.chooseCacheDirectory().then(function (choice) {
    if (!choice || !choice.ok || choice.canceled || !choice.rootPath) return;
    return window.desktopWindow.setCacheSettings({ rootPath: choice.rootPath });
  }).then(function (snapshot) {
    if (snapshot) applyStellaflixCacheSettings(snapshot);
  }).catch(function (error) {
    applyStellaflixCacheSettings({ ok: false, error: error && error.message || '保存失败' });
  });
}

function restartStellaflixForCachePath() {
  if (!window.desktopWindow || typeof window.desktopWindow.restartApp !== 'function') return;
  window.desktopWindow.restartApp();
}

// ---------------------------------------------------------------------------
// 联网补全开关（批E-4）
// 这是全应用唯一会让程序主动访问第三方（网易云）的功能，所以开关必须可见、可关、状态可读。
// 真正的执行体在 04-shelf/08-mlib-page.js 的 window.stellaMlibWarm；本模块只管面板上的这两颗钮，
// 不复制任何抓取逻辑（关掉就是关掉，不存在第二套判断）。
// ---------------------------------------------------------------------------

/**
 * 取补全执行体；未加载（纯浏览器/旧壳）时返回 null。
 * @returns {object|null} window.stellaMlibWarm。
 */
function stellaflixArtistWarmApi() {
  var api = typeof window !== 'undefined' ? window.stellaMlibWarm : null;
  return api && typeof api.isEnabled === 'function' ? api : null;
}

/**
 * 把当前开关状态刷到面板上。三态：可用且开 / 可用且关 / 不可用。
 * @returns {boolean} 是否可读。
 */
function refreshStellaflixArtistWarmState() {
  var api = stellaflixArtistWarmApi();
  var stateNode = document.getElementById('artist-warm-state');
  var toggleBtn = document.getElementById('artist-warm-toggle');
  var runBtn = document.getElementById('artist-warm-run');
  if (!api) {
    if (stateNode) stateNode.textContent = '不可用';
    if (toggleBtn) { toggleBtn.disabled = true; toggleBtn.textContent = '切换'; }
    if (runBtn) runBtn.disabled = true;
    return false;
  }
  var enabled = api.isEnabled() !== false;
  if (stateNode) stateNode.textContent = enabled ? '已开启' : '已关闭';
  if (toggleBtn) {
    toggleBtn.disabled = false;
    toggleBtn.textContent = enabled ? '关闭' : '开启';
  }
  if (runBtn) runBtn.disabled = !enabled; // 关着时不许手动补（否则「关闭」形同虚设）
  return true;
}

/**
 * 开/关联网补全。切换后立刻刷新面板，并把结论写回（执行体自己持久化）。
 * @returns {void}
 */
function toggleStellaflixArtistWarm() {
  var api = stellaflixArtistWarmApi();
  if (!api || typeof api.setEnabled !== 'function') return;
  api.setEnabled(!(api.isEnabled() !== false));
  refreshStellaflixArtistWarmState();
}

/**
 * 手动补一轮（用户点「立即补一轮」）。关着时不动。
 * @returns {void}
 */
function runStellaflixArtistWarmNow() {
  var api = stellaflixArtistWarmApi();
  if (!api || typeof api.runNow !== 'function') return;
  if (api.isEnabled() === false) return;
  var stateNode = document.getElementById('artist-warm-state');
  if (stateNode) stateNode.textContent = '补全中…';
  var result = api.runNow();
  var done = function (res) {
    var state = document.getElementById('artist-warm-state');
    if (!state) return;
    var n = res && typeof res.done === 'number' ? res.done : 0;
    state.textContent = n > 0 ? ('已补 ' + n + ' 位') : '本轮没有可补的';
  };
  if (result && typeof result.then === 'function') {
    result.then(done, function () {
      var state = document.getElementById('artist-warm-state');
      if (state) state.textContent = '补全失败';
    });
  }
}

// 内联 onclick 只认全局：块内的普通 function 靠 Annex B 泄漏不可靠，必须显式挂。
window.toggleStellaflixArtistWarm = toggleStellaflixArtistWarm;
window.runStellaflixArtistWarmNow = runStellaflixArtistWarmNow;
window.refreshStellaflixArtistWarmState = refreshStellaflixArtistWarmState;

setTimeout(refreshStellaflixCacheSettings, 450);
setTimeout(refreshStellaflixArtistWarmState, 500);
