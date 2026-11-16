/* Stellaflix Tauri PoC —— 运行时桥接 shim（性能/稳定性长期计划 Batch 6A）
 *
 * 用途：在 Tauri/WebView2 里运行「真实页面」public/index.html 时，替代 Electron 的
 *       desktop/preload.js。页面自身的 HTML/CSS/JS 一律不改动；本文件只补壳层能力。
 * 注入：由 Tauri 的 initialization_script 在页面脚本之前执行。
 * 降级：window.__TAURI_INTERNALS__ 缺失时整体退化为纯浏览器（isDesktop=false），
 *       与产品在旧桌面壳/纯浏览器下的既存降级路径一致。
 *
 * 本文件属于 poc/ 独立实验目录，不进入生产打包，也不改变任何产品行为。
 */
(function () {
  'use strict';

  var internals = window.__TAURI_INTERNALS__ || null;

  function invoke(cmd, args) {
    if (!internals || typeof internals.invoke !== 'function') {
      return Promise.reject(new Error('TAURI_BRIDGE_MISSING'));
    }
    return internals.invoke(cmd, args || {});
  }

  // 永不抛出的调用包装：壳层缺命令时返回兜底值，避免页面启动路径被 reject 打断。
  function soft(promise, fallback) {
    return Promise.resolve(promise).then(function (v) {
      return v === undefined ? fallback : v;
    }).catch(function () {
      return fallback;
    });
  }

  // ── 窗口状态订阅表：poc_window_control 成功后手动广播，替代 Electron 的 desktop-window-state 事件
  var stateListeners = [];
  var windowState = { minimized: false, maximized: false, fullscreen: false };

  function emitState(patch) {
    try {
      Object.assign(windowState, patch || {});
      for (var i = 0; i < stateListeners.length; i++) {
        try { stateListeners[i](windowState); } catch (_e) { /* 单个监听器异常不波及其它监听器 */ }
      }
    } catch (_e) { /* 广播失败不影响窗口操作本身 */ }
  }

  var closeBehaviorKey = 'stellaflix-close-behavior-v1';

  var api = {
    isDesktop: !!internals,
    platform: 'win32',
    versions: {
      app: '0.1.0-poc',
      chrome: (navigator.userAgent.match(/Chrome\/([\d.]+)/) || [])[1] || '',
      webview2: (navigator.userAgent.match(/Edg\/([\d.]+)/) || [])[1] || '',
    },

    // ── 窗口控制（必测项：窗口控制）
    minimize: function () { return invoke('poc_window_control', { action: 'minimize' }).then(function () { emitState({ minimized: true, maximized: false }); }); },
    restore: function () { return invoke('poc_window_control', { action: 'restore' }).then(function () { emitState({ minimized: false }); }); },
    toggleMaximize: function () {
      return invoke('poc_window_control', { action: 'toggleMaximize' }).then(function (s) { emitState(s || {}); return s; });
    },
    toggleFullscreen: function () {
      return invoke('poc_window_control', { action: 'toggleFullscreen' }).then(function (s) { emitState(s || {}); return s; });
    },
    exitFullscreenWindowed: function () { return invoke('poc_window_control', { action: 'exitFullscreen' }); },
    getState: function () { return soft(invoke('poc_window_get_state'), Object.assign({}, windowState)); },
    close: function (behavior) {
      if (behavior) { try { localStorage.setItem(closeBehaviorKey, String(behavior)); } catch (_e) {} }
      return invoke('poc_window_control', { action: 'close' });
    },
    getCloseBehavior: function () {
      try { return Promise.resolve(localStorage.getItem(closeBehaviorKey) || 'close'); } catch (_e) { return Promise.resolve('close'); }
    },
    setCloseBehavior: function (behavior) {
      try { localStorage.setItem(closeBehaviorKey, String(behavior || 'close')); } catch (_e) {}
      return Promise.resolve(true);
    },
    onStateChange: function (callback) {
      if (typeof callback !== 'function') return function () {};
      stateListeners.push(callback);
      return function () {
        var i = stateListeners.indexOf(callback);
        if (i >= 0) stateListeners.splice(i, 1);
      };
    },

    // ── 文件选择（必测项：文件选择 / 文件授权入口）
    chooseLocalMusicFolder: function () { return soft(invoke('poc_pick_folder'), null); },
    localMusicFoldersForFiles: function () {
      // WebView2 拿不到 File 对应的落盘绝对路径，返回空 folder 列表；页面按既有降级处理。
      return Promise.resolve({ ok: false, folders: [], error: 'POC_NO_FILE_PATH' });
    },
    pickMedia: function (mode) { return soft(invoke('poc_pick_audio_files', { mode: mode === 'video' ? 'video' : 'audio' }), null); },
    pickImage: function () { return soft(invoke('poc_pick_audio_files', { mode: 'image' }), null); },
    pickVideo: function () { return soft(invoke('poc_pick_audio_files', { mode: 'video' }), null); },

    // ── 配置读写（必测项：配置读写；渲染侧 localStorage 天然可用，这里补壳侧持久化）
    readCurrentFxAutosave: function () { return soft(invoke('poc_config_read', { key: 'current-fx-autosave' }), null); },
    readCurrentFxAutosaveSync: function () { return soft(invoke('poc_config_read', { key: 'current-fx-autosave' }), null); },
    saveCurrentFxAutosave: function (payload) {
      return invoke('poc_config_write', { key: 'current-fx-autosave', value: JSON.stringify(payload || {}) }).then(function (ok) { return { ok: !!ok }; });
    },
    saveCurrentFxAutosaveSync: function (payload) {
      return invoke('poc_config_write', { key: 'current-fx-autosave', value: JSON.stringify(payload || {}) }).then(function (ok) { return { ok: !!ok }; });
    },
    readLyricCache: function () { return Promise.resolve(null); },
    writeLyricCache: function () { return Promise.resolve({ ok: true }); },

    // ── 本地文件字节范围（批3-A 标签解析器契约：{ok, base64Chunks, byteLength}）
    readLocalFileRange: function (filePath, start, end) {
      var s = Number(start) || 0;
      var e = end === null || end === undefined ? null : Number(end);
      return invoke('poc_read_file_range', { path: String(filePath || ''), start: s, end: e })
        .then(function (r) {
          if (!r || !r.ok) return { ok: false, base64Chunks: [], byteLength: 0 };
          return { ok: true, base64Chunks: Array.isArray(r.base64Chunks) ? r.base64Chunks : [], byteLength: Number(r.byteLength) || 0 };
        })
        .catch(function () { return { ok: false, base64Chunks: [], byteLength: 0 }; });
    },

    // ── 本地曲库 SQLite 链：PoC 不替代 SQLite，明确回报不可用，让页面走既有静默降级
    localLibraryDbStatus: function () { return Promise.resolve({ ok: true, available: false, reason: 'POC_SQLITE_NOT_IMPLEMENTED' }); },
    bumpLocalLibraryDbPlayStat: function () { return Promise.resolve(null); },
    setLocalLibraryDbFavorite: function () { return Promise.resolve(null); },
    readLocalLibraryDbStats: function () { return Promise.resolve(null); },
    clearLocalLibraryDbPlayStats: function () { return Promise.resolve(null); },
    restoreLocalLibraryDbStats: function () { return Promise.resolve(null); },

    // ── 更新链（必测项：自动更新链路的可验证性，见报告）
    updateCheck: function () { return Promise.resolve({ ok: true, available: false, status: 'idle', version: '0.1.0-poc' }); },
    updateDownload: function () { return Promise.resolve({ ok: true, downloaded: false, reason: 'POC_NO_UPDATER' }); },
    updateInstall: function () { return Promise.resolve({ ok: false, reason: 'POC_NO_UPDATER' }); },
    updateStatus: function () { return Promise.resolve({ ok: true, status: 'idle', available: false }); },
    onUpdateEvent: function () { return function () {}; },
    openUpdatePage: function () { return Promise.resolve({ ok: false, reason: 'POC_NO_UPDATER' }); },
    restartApp: function () { return invoke('poc_app_restart'); },

    // ── 剪贴板（页面有调用点，WebView2 下用 navigator.clipboard 兜底）
    copyText: function (text) {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(String(text || '')); return { ok: true }; }
      } catch (_e) {}
      return { ok: true };
    },
    readText: function () {
      try { if (navigator.clipboard && navigator.clipboard.readText) return navigator.clipboard.readText(); } catch (_e) {}
      return Promise.resolve('');
    },

    webUtils: {
      getPathForFile: function () { return ''; },
    },
  };

  // 其余 preload 通道在 PoC 中无对应实现：一律返回「安全空值」，保持页面既有的
  // 「缺通道即静默降级」路径，不抛错、不产生未捕获 rejection。
  var nullStubNames = [
    'getGpuDiagnostics', 'fetchBangumiMirror', 'getMemorySnapshot', 'configureMemoryReduct',
    'trimAppMemory', 'purgeSystemMemory', 'getCacheSettings', 'chooseCacheDirectory', 'setCacheSettings',
    'listWallpaperEngineProjects', 'getWallpaperEngineProjectDetails', 'openWallpaperEngineProjectDetails',
    'chooseWallpaperEngineDirectory', 'chooseWallpaperEngineProjectFile', 'removeWallpaperEngineDirectory',
    'getWallpaperEngineRuntimeStatus', 'startWallpaperEngineScene', 'reportWallpaperEngineCaptureResult',
    'prepareWallpaperEngineGlassCapture', 'activateWallpaperEngineDwmSurface', 'updateWallpaperEngineGlassSurface',
    'reportWallpaperEnginePointerActivity', 'stopWallpaperEngineScene', 'reportWallpaperEngineDiag',
    'exportBackupFile', 'importBackupFile', 'setLocalLibraryWatchRoots', 'getLocalLibraryWatchStatus',
    'scanLocalMusicFolder', 'refreshLocalMusicFileEntries', 'probeAuthorizedLocalFiles',
    'loadLocalLibraryDbRoot', 'listLocalLibraryDbRoots', 'deleteLocalLibraryDbFiles',
    'saveLocalLibraryDbIndexRecords', 'clearLocalLibraryDbRoot', 'readLocalLibraryDbAssets',
    'writeLocalLibraryDbAssets', 'mergeLocalLibraryDbAssetExtra', 'readLocalLibraryDbLyrics',
    'writeLocalLibraryDbLyrics', 'restoreLocalLibraryDbLyrics', 'configureGlobalHotkeys',
    'exportJsonFile', 'importJsonFile', 'setDesktopLyricsEnabled', 'updateDesktopLyrics',
    'setMiniPlayerEnabled', 'setMiniPlayerMode', 'prepareMiniPlayerTransition', 'updateMiniPlayer',
    'setWallpaperMode', 'updateWallpaperMode', 'getWallpaperModeStatus', 'setCoverWallpaperMode',
    'updateCoverWallpaperMode', 'getCoverWallpaperModeStatus', 'updateDesktopIconShields',
    'setDesktopSoftwareLocked', 'setDesktopIconsVisible', 'requestDesktopKeyboardFocus',
    'updateDesktopPointerRoute', 'videoPoster', 'posterCache', 'videoVault', 'resolveMediaSniff', 'fileToBlob',
  ];
  var unsubscribeStubNames = [
    'onWallpaperEngineHostBoundsChanged', 'onLocalLibraryWatchChanged', 'onGlobalHotkey',
    'onDesktopLyricsLockState', 'onDesktopLyricsEnabledState', 'onMiniPlayerCommand',
    'onCoverWallpaperModeState', 'onWallpaperModeState',
  ];

  nullStubNames.forEach(function (name) {
    if (api[name]) return;
    api[name] = function () { return Promise.resolve(null); };
  });
  unsubscribeStubNames.forEach(function (name) {
    if (api[name]) return;
    api[name] = function () { return function () {}; };
  });

  window.desktopWindow = api;

  // ── 一条自定义桥：PoC 自有的最小能力面（不参与生产语义）
  window.__poc = {
    version: '0.1.0',
    invoke: invoke,
    appVersion: function () { return invoke('poc_app_version'); },
    configRead: function (key) { return invoke('poc_config_read', { key: String(key || '') }); },
    configWrite: function (key, value) { return invoke('poc_config_write', { key: String(key || ''), value: typeof value === 'string' ? value : JSON.stringify(value) }); },
    pickFolder: function () { return invoke('poc_pick_folder'); },
    pickAudioFiles: function () { return invoke('poc_pick_audio_files', { mode: 'audio' }); },
    windowControl: function (action) { return invoke('poc_window_control', { action: String(action || '') }); },
    localFileUrl: function (filePath) { return invoke('poc_local_file_url', { path: String(filePath || '') }); },
    readFileRange: function (filePath, start, end) { return invoke('poc_read_file_range', { path: String(filePath || ''), start: Number(start) || 0, end: end === undefined ? null : Number(end) }); },
  };

  // 与产品 preload 的 DOM 标记保持一致，避免页面按「非桌面壳」分支渲染。
  window.addEventListener('DOMContentLoaded', function () {
    try {
      document.documentElement.classList.add('desktop-shell-root');
      document.body.classList.add('desktop-shell');
    } catch (_e) { /* 非文档环境忽略 */ }
  });

  // 供测量脚本判定桥是否就绪（只读探针，不改变页面行为）。
  window.__pocReady = true;
})();
