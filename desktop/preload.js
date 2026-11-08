const { contextBridge, ipcRenderer, clipboard, webUtils } = require('electron');

contextBridge.exposeInMainWorld('desktopWindow', {
  isDesktop: true,
  minimize: () => ipcRenderer.invoke('desktop-window-minimize'),
  restore: () => ipcRenderer.invoke('desktop-window-restore'),
  toggleMaximize: () => ipcRenderer.invoke('desktop-window-toggle-maximize'),
  toggleFullscreen: () => ipcRenderer.invoke('desktop-window-toggle-fullscreen'),
  exitFullscreenWindowed: () => ipcRenderer.invoke('desktop-window-exit-fullscreen-windowed'),
  getState: () => ipcRenderer.invoke('desktop-window-get-state'),
  getGpuDiagnostics: () => ipcRenderer.invoke('stellaflix-get-gpu-diagnostics'),
  getMemorySnapshot: () => ipcRenderer.invoke('stellaflix-memory-get-snapshot'),
  configureMemoryReduct: (payload) => ipcRenderer.invoke('stellaflix-memory-configure-auto', payload || {}),
  trimAppMemory: (payload) => ipcRenderer.invoke('stellaflix-memory-trim-app', payload || {}),
  purgeSystemMemory: (payload) => ipcRenderer.invoke('stellaflix-memory-purge-system', payload || {}),
  getCacheSettings: () => ipcRenderer.invoke('stellaflix-cache-get-settings'),
  chooseCacheDirectory: () => ipcRenderer.invoke('stellaflix-cache-choose-directory'),
  setCacheSettings: (payload) => ipcRenderer.invoke('stellaflix-cache-set-settings', payload || {}),
  listWallpaperEngineProjects: (payload) => ipcRenderer.invoke('stellaflix-wallpaper-engine-list', payload || {}),
  getWallpaperEngineProjectDetails: (id) => ipcRenderer.invoke('stellaflix-wallpaper-engine-project-details', String(id || '')),
  openWallpaperEngineProjectDetails: (id, target) => ipcRenderer.invoke('stellaflix-wallpaper-engine-open-project-details', {
    id: String(id || ''),
    target: target === 'workshop' ? 'workshop' : 'we',
  }),
  chooseWallpaperEngineDirectory: () => ipcRenderer.invoke('stellaflix-wallpaper-engine-choose-directory'),
  chooseWallpaperEngineProjectFile: () => ipcRenderer.invoke('stellaflix-wallpaper-engine-choose-project-file'),
  removeWallpaperEngineDirectory: (rootId) => ipcRenderer.invoke('stellaflix-wallpaper-engine-remove-directory', String(rootId || '')),
  getWallpaperEngineRuntimeStatus: (payload) => ipcRenderer.invoke('stellaflix-wallpaper-engine-runtime-status', payload || {}),
  startWallpaperEngineScene: (payload) => ipcRenderer.invoke('stellaflix-wallpaper-engine-start-scene', payload || {}),
  reportWallpaperEngineCaptureResult: (payload) => ipcRenderer.invoke('stellaflix-wallpaper-engine-capture-result', payload || {}),
  prepareWallpaperEngineGlassCapture: (payload) => ipcRenderer.invoke('stellaflix-wallpaper-engine-prepare-glass-capture', payload || {}),
  activateWallpaperEngineDwmSurface: (payload) => ipcRenderer.invoke('stellaflix-wallpaper-engine-activate-dwm-surface', payload || {}),
  updateWallpaperEngineGlassSurface: (payload) => ipcRenderer.send('stellaflix-wallpaper-engine-glass-surface', payload || {}),
  reportWallpaperEnginePointerActivity: (payload) => ipcRenderer.send('stellaflix-wallpaper-engine-pointer-activity', payload || {}),
  stopWallpaperEngineScene: (payload) => ipcRenderer.invoke('stellaflix-wallpaper-engine-stop-scene', payload || {}),
  reportWallpaperEngineDiag: (payload) => ipcRenderer.send('stellaflix-wallpaper-engine-diag', payload || {}),
  onWallpaperEngineHostBoundsChanged: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload || {});
    ipcRenderer.on('stellaflix-wallpaper-engine-host-bounds-changed', listener);
    return () => ipcRenderer.removeListener('stellaflix-wallpaper-engine-host-bounds-changed', listener);
  },
  // 批4-D 前置：从拖入的 File 反推父文件夹（去重），供新引擎按文件夹导入（渲染层拿不到落盘路径）。
  localMusicFoldersForFiles: (files) => {
    try {
      const path = require('path');
      const folders = [];
      const seen = new Set();
      for (const file of Array.from(files || [])) {
        let filePath = '';
        try {
          filePath = webUtils && typeof webUtils.getPathForFile === 'function' ? webUtils.getPathForFile(file) : '';
        } catch (_) {}
        if (!filePath) continue;
        const dir = path.dirname(filePath);
        const key = dir.toLowerCase();
        if (!seen.has(key)) { seen.add(key); folders.push(dir); }
      }
      return Promise.resolve({ ok: true, folders });
    } catch (e) {
      return Promise.resolve({ ok: false, folders: [], error: (e && e.message) || 'FOLDERS_FOR_FILES_FAILED' });
    }
  },
  localLibraryDbStatus: () => ipcRenderer.invoke('stellaflix-local-library-db-status'),
  bumpLocalLibraryDbPlayStat: (payload) => ipcRenderer.invoke('stellaflix-local-library-db-bump-play', payload || {}),
  setLocalLibraryDbFavorite: (payload) => ipcRenderer.invoke('stellaflix-local-library-db-set-favorite', payload || {}),
  readLocalLibraryDbStats: (payload) => ipcRenderer.invoke('stellaflix-local-library-db-read-stats', payload || {}),
  clearLocalLibraryDbPlayStats: (payload) => ipcRenderer.invoke('stellaflix-local-library-db-clear-play', payload || {}),
  restoreLocalLibraryDbStats: (payload) => ipcRenderer.invoke('stellaflix-local-library-db-restore-stats', payload || {}),
  // 备份文件导出 / 导入：走主进程文件对话框，渲染层只传文本 / 收文本。
  exportBackupFile: (payload) => ipcRenderer.invoke('stellaflix-export-backup-file', payload || {}),
  importBackupFile: () => ipcRenderer.invoke('stellaflix-import-backup-file'),
  // 音乐文件夹自动监控：监控列表由渲染层的曲库根决定，主进程只负责把合并后的变更推回来。
  setLocalLibraryWatchRoots: (folders) => ipcRenderer.invoke('stellaflix-local-library-watch-set-roots', Array.isArray(folders) ? folders : []),
  getLocalLibraryWatchStatus: () => ipcRenderer.invoke('stellaflix-local-library-watch-status'),
  onLocalLibraryWatchChanged: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload || {});
    ipcRenderer.on('stellaflix-local-library-watch-changed', listener);
    return () => ipcRenderer.removeListener('stellaflix-local-library-watch-changed', listener);
  },
  // 批2-B-2：本地曲库扫描 / 落库 / 失效探测的渲染层入口，通道名与 main.js 一一对应。
  chooseLocalMusicFolder: () => ipcRenderer.invoke('stellaflix-local-music-choose-folder'),
  scanLocalMusicFolder: (folderPath, options) => ipcRenderer.invoke('stellaflix-local-music-scan-folder', folderPath, options || {}),
  refreshLocalMusicFileEntries: (folderPath, files) => ipcRenderer.invoke('stellaflix-local-music-refresh-entries', folderPath, files),
  probeAuthorizedLocalFiles: (paths) => ipcRenderer.invoke('stellaflix-local-music-probe-entries', paths),
  loadLocalLibraryDbRoot: (folderPath, options) => ipcRenderer.invoke('stellaflix-local-library-db-load', folderPath, options || {}),
  listLocalLibraryDbRoots: () => ipcRenderer.invoke('stellaflix-local-library-db-list-roots'),
  deleteLocalLibraryDbFiles: (folderPath, songKeys) => ipcRenderer.invoke('stellaflix-local-library-db-delete-files', folderPath, songKeys),
  saveLocalLibraryDbIndexRecords: (folderPath, records) => ipcRenderer.invoke('stellaflix-local-library-db-save-index', folderPath, records),
  clearLocalLibraryDbRoot: (folderPath) => ipcRenderer.invoke('stellaflix-local-library-db-clear', folderPath),
  readLocalLibraryDbAssets: (keys) => ipcRenderer.invoke('stellaflix-local-library-db-read-assets', keys),
  writeLocalLibraryDbAssets: (records) => ipcRenderer.invoke('stellaflix-local-library-db-write-assets', records),
  mergeLocalLibraryDbAssetExtra: (key, fields) => ipcRenderer.invoke('stellaflix-local-library-db-merge-asset-extra', key, fields),
  readLocalLibraryDbLyrics: (keys) => ipcRenderer.invoke('stellaflix-local-library-db-read-lyrics', keys),
  writeLocalLibraryDbLyrics: (records) => ipcRenderer.invoke('stellaflix-local-library-db-write-lyrics', records),
  restoreLocalLibraryDbLyrics: (entries) => ipcRenderer.invoke('stellaflix-local-library-db-restore-lyrics', entries),
  // 批3-A：标签解析器经 IPC 读授权本地文件字节范围（与 /api/local-file 播放代理两条路）。
  readLocalFileRange: (filePath, start, end) => ipcRenderer.invoke('stellaflix-local-file-read-range', String(filePath || ''), start, end),
  readLyricCache: (key) => ipcRenderer.invoke('stellaflix-cache-read-lyric', key || ''),
  writeLyricCache: (key, payload) => ipcRenderer.invoke('stellaflix-cache-write-lyric', key || '', payload || {}),
  close: (behavior) => ipcRenderer.invoke('desktop-window-close', behavior),
  getCloseBehavior: () => ipcRenderer.invoke('desktop-window-get-close-behavior'),
  setCloseBehavior: (behavior) => ipcRenderer.invoke('desktop-window-set-close-behavior', behavior),
  openUpdatePage: (url) => ipcRenderer.invoke('stellaflix-open-update-page', String(url || '')),
  updateCheck: () => ipcRenderer.invoke('stellaflix-update-check'),
  updateDownload: () => ipcRenderer.invoke('stellaflix-update-download'),
  updateInstall: () => ipcRenderer.invoke('stellaflix-update-install'),
  updateStatus: () => ipcRenderer.invoke('stellaflix-update-status'),
  onUpdateEvent: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload || {});
    ipcRenderer.on('stellaflix-update-event', listener);
    return () => ipcRenderer.removeListener('stellaflix-update-event', listener);
  },
  restartApp: () => ipcRenderer.invoke('stellaflix-restart-app'),
  configureGlobalHotkeys: (bindings) => ipcRenderer.invoke('stellaflix-hotkeys-configure-global', bindings || []),
  copyText: (text) => {
    clipboard.writeText(String(text || ''));
    return { ok: true };
  },
  readText: () => ({ ok: true, text: clipboard.readText() || '' }),
  exportJsonFile: (payload) => ipcRenderer.invoke('stellaflix-export-json-file', payload || {}),
  importJsonFile: () => ipcRenderer.invoke('stellaflix-import-json-file'),
  readCurrentFxAutosave: () => ipcRenderer.invoke('stellaflix-current-fx-autosave-read'),
  // Legacy names kept so older call sites do not throw; both are async now.
  readCurrentFxAutosaveSync: () => ipcRenderer.invoke('stellaflix-current-fx-autosave-read'),
  saveCurrentFxAutosaveSync: (payload) => ipcRenderer.invoke('stellaflix-current-fx-autosave-save', payload || {}),
  saveCurrentFxAutosave: (payload) => ipcRenderer.invoke('stellaflix-current-fx-autosave-save', payload || {}),
  onGlobalHotkey: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload || {});
    ipcRenderer.on('stellaflix-global-hotkey', listener);
    return () => ipcRenderer.removeListener('stellaflix-global-hotkey', listener);
  },
  setDesktopLyricsEnabled: (enabled, payload) => ipcRenderer.invoke('stellaflix-desktop-lyrics-set-enabled', !!enabled, payload || {}),
  updateDesktopLyrics: (payload) => ipcRenderer.invoke('stellaflix-desktop-lyrics-update', payload || {}),
  onDesktopLyricsLockState: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload || {});
    ipcRenderer.on('stellaflix-desktop-lyrics-lock-state', listener);
    return () => ipcRenderer.removeListener('stellaflix-desktop-lyrics-lock-state', listener);
  },
  onDesktopLyricsEnabledState: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload || {});
    ipcRenderer.on('stellaflix-desktop-lyrics-enabled-state', listener);
    return () => ipcRenderer.removeListener('stellaflix-desktop-lyrics-enabled-state', listener);
  },
  setMiniPlayerEnabled: (enabled) => ipcRenderer.invoke('stellaflix-mini-player-set-enabled', enabled === true),
  setMiniPlayerMode: (mode) => ipcRenderer.invoke('stellaflix-mini-player-set-mode', String(mode || '')),
  prepareMiniPlayerTransition: () => ipcRenderer.invoke('stellaflix-mini-player-prepare-transition'),
  updateMiniPlayer: (payload) => ipcRenderer.invoke('stellaflix-mini-player-update', payload || {}),
  onMiniPlayerCommand: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload || {});
    ipcRenderer.on('stellaflix-mini-player-command', listener);
    return () => ipcRenderer.removeListener('stellaflix-mini-player-command', listener);
  },
  setWallpaperMode: (enabled, payload) => ipcRenderer.invoke('stellaflix-wallpaper-set-enabled', !!enabled, payload || {}),
  updateWallpaperMode: (payload) => ipcRenderer.invoke('stellaflix-wallpaper-update', payload || {}),
  getWallpaperModeStatus: () => ipcRenderer.invoke('stellaflix-wallpaper-get-status'),
  setCoverWallpaperMode: (enabled, payload) => ipcRenderer.invoke('stellaflix-cover-wallpaper-set-enabled', !!enabled, payload || {}),
  updateCoverWallpaperMode: (payload) => ipcRenderer.invoke('stellaflix-cover-wallpaper-update', payload || {}),
  getCoverWallpaperModeStatus: () => ipcRenderer.invoke('stellaflix-cover-wallpaper-get-status'),
  onCoverWallpaperModeState: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload || {});
    ipcRenderer.on('stellaflix-cover-wallpaper-runtime-state', listener);
    return () => ipcRenderer.removeListener('stellaflix-cover-wallpaper-runtime-state', listener);
  },
  updateDesktopIconShields: (payload) => ipcRenderer.send('stellaflix-full-desktop-icon-shields', payload || {}),
  setDesktopSoftwareLocked: (locked) => ipcRenderer.invoke('stellaflix-full-desktop-set-software-lock', locked === true),
  setDesktopIconsVisible: (visible) => ipcRenderer.invoke('stellaflix-full-desktop-set-icons-visible', visible !== false),
  requestDesktopKeyboardFocus: (reason) => ipcRenderer.invoke(
    'stellaflix-full-desktop-request-keyboard-focus',
    String(reason || 'renderer-pointerdown').slice(0, 80)
  ),
  updateDesktopPointerRoute: (payload) => ipcRenderer.send('stellaflix-full-desktop-pointer-route', {
    overSoftwareUi: payload && payload.overSoftwareUi === true,
    overDesktopControls: payload && payload.overDesktopControls === true,
  }),
  onWallpaperModeState: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload || {});
    ipcRenderer.on('stellaflix-wallpaper-runtime-state', listener);
    return () => ipcRenderer.removeListener('stellaflix-wallpaper-runtime-state', listener);
  },
  onStateChange: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('desktop-window-state', listener);
    return () => ipcRenderer.removeListener('desktop-window-state', listener);
  },
  // ── 影视态桥接：海报持久化 / 海报缓存 / 媒体直链嗅探 ──
  videoPoster: (action, payload) => ipcRenderer.invoke('stellaflix-video-poster', action, payload || null),
  posterCache: (action, payload) => ipcRenderer.invoke('stellaflix-poster-cache', action, payload || null),
  videoVault: (action, payload) => ipcRenderer.invoke('stellaflix-video-vault', action, payload || null),
  resolveMediaSniff: (url, opts) => ipcRenderer.invoke('stellaflix-resolve-media-sniff', Object.assign({ url: url }, opts || {})),
  // ── T-双态独立海报：通用媒体选择器（图片 + 视频） ──
  pickMedia: (mode) => ipcRenderer.invoke('stellaflix-pick-media', (mode === 'video' || mode === 'any') ? mode : 'image'),
  pickImage: () => ipcRenderer.invoke('stellaflix-pick-media', 'image'),
  pickVideo: () => ipcRenderer.invoke('stellaflix-pick-media', 'video'),
  fileToBlob: (absolutePath) => ipcRenderer.invoke('stellaflix-file-to-blob', String(absolutePath || '')),
});

window.addEventListener('DOMContentLoaded', () => {
  document.documentElement.classList.add('desktop-shell-root');
  document.body.classList.add('desktop-shell');
});

// 影视态 preload（暴露 window.stellaflixVideo 命名空间）
try {
  require('./preload-video');
} catch (e) {
  console.warn('[StellaflixVideo] preload-video 加载失败:', e && e.message || e);
}
