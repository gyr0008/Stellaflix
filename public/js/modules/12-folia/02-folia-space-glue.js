/*!
 * 12-folia/02-folia-space-glue.js — Folia 界面态与「音乐/影视双空间」「壁纸桌面层」的联动。
 * SPEC §4.3。参照库既无空间概念也无本仓的壁纸桌面层，故此文件是本仓自有胶合层，
 * 不主张 1:1；移植件 01-folia-host.js 保持字节忠实，本层只在其外围接线。
 *
 * 规则三条：
 *  1) Folia 只是「音乐空间」内部的一种界面态——进入影视空间必先收起 Folia；
 *  2) 入口钮（标题栏 Folia / 导入文件）仅在音乐空间可见；
 *  3) Folia 界面态与壁纸桌面层（fx.wallpaperMode / fx.coverWallpaper）互斥，后打开者胜。
 *
 * 依赖（均为纯拼接后的全局，运行时逐项 typeof 兜底，缺失即静默降级）：
 *  - window.StellaflixFoliaHost.setInterface      —— 01-folia-host.js 移植件导出面（不自造 setInterface）
 *  - window.StellaflixVideo.state.getSpace()/EVENT —— public/video/state.js
 *      （注意：本仓真实方法是 getSpace()/isVideo()/isMusic()，brief 里的 isVideoSpace() 在本仓不存在，按现场 API 适配）
 *  - fx.wallpaperMode / fx.coverWallpaper + toggleFx() —— public/js/modules/07-fx/07-bindings-shelf-immersive.js:392/404
 *      （复用本仓真实开关的关断路径，见 07-fx/06-hotkeys.js:105 同款：置 flag → updateFxInputs → applyWallpaperModeState）
 */
(function () {
  'use strict';

  // 与 01-folia-host.js MODE_KEY 同值（01-folia-host.js:13）：用于影视空间校正移植件的无条件恢复。
  var MODE_KEY = 'stellaflix-player-interface-v1';

  function host() {
    return (typeof window.StellaflixFoliaHost !== 'undefined') ? window.StellaflixFoliaHost : null;
  }
  function videoState() {
    return (typeof window.StellaflixVideo !== 'undefined' && window.StellaflixVideo.state)
      ? window.StellaflixVideo.state : null;
  }
  function spaceEvent() {
    var st = videoState();
    return (st && st.EVENT) ? st.EVENT : 'spacechange';
  }
  function isMusicSpace() {
    var st = videoState();
    if (st && typeof st.getSpace === 'function') {
      try { return st.getSpace() !== 'video'; } catch (e) { /* fallthrough */ }
    }
    return true; // 影视态根件尚未加载：默认音乐空间，保证入口钮不误隐、不误收界面
  }
  function foliaActive() {
    try { return !!(document.body && document.body.classList && document.body.classList.contains('folia-interface-active')); }
    catch (e) { return false; }
  }

  function collapseFolia() {
    var h = host();
    if (h && typeof h.setInterface === 'function') {
      try { h.setInterface('stellaflix'); } catch (e) { console.warn('[FoliaGlueCollapse]', e); }
    }
  }

  function syncEntryVisibility() {
    var show = isMusicSpace();
    var btn = document.getElementById('folia-switch-btn');
    var imp = document.getElementById('folia-import-files');
    if (btn) btn.hidden = !show;
    if (imp) imp.hidden = !show;
  }

  // ── 壁纸桌面层互斥 ───────────────────────────────────────────────
  // 读「完整桌面模式」用 body class（applyWallpaperModeState 落 desktop-wallpaper-mode，见 10-shell/04:1151）；
  // 读「封面壁纸层」fx.coverWallpaper 无 body class 信号，直接读 flag（Folia 的 opaque 覆盖层本已在视觉上压住它）。
  function wallpaperOn() {
    try {
      if (typeof fx !== 'undefined' && fx && (fx.wallpaperMode || fx.coverWallpaper)) return true;
    } catch (e) { /* fx 尚未定义 */ }
    try {
      if (document.body && document.body.classList && document.body.classList.contains('desktop-wallpaper-mode')) return true;
    } catch (e) { /* ignore */ }
    return false;
  }
  // 复用本仓真实开关关断路径（toggleFx 内已含持久化/toast/apply），不新造偏好键。
  function suppressWallpaper() {
    if (typeof toggleFx !== 'function' || typeof fx === 'undefined' || !fx) return;
    try {
      if (fx.wallpaperMode) toggleFx('wallpaperMode');
      if (fx.coverWallpaper) toggleFx('coverWallpaper');
    } catch (e) { console.warn('[FoliaGlueWallpaper]', e); }
  }

  var prevFolia = false;
  var prevWallpaper = false;
  function reconcile() {
    var nowFolia = foliaActive();
    var nowWallpaper = wallpaperOn();
    if (nowFolia && !prevFolia && nowWallpaper) suppressWallpaper();      // Folia 刚进入 → 收壁纸桌面层（对齐参照库入场即挂起壁纸板）
    else if (nowWallpaper && !prevWallpaper && nowFolia) collapseFolia(); // 壁纸刚开启 → 收 Folia（后打开者胜）
    prevFolia = nowFolia;
    prevWallpaper = wallpaperOn();
    syncEntryVisibility();
  }

  // ── 启动恢复：影视空间校正 + 音乐空间补恢复持久化界面态 ───────────
  function restoreInterfaceMode() {
    if (!isMusicSpace()) { collapseFolia(); return; } // 移植件 MODE_KEY 恢复无条件（01-folia-host.js:884），在影视空间需被本层校正回stellaflix
    var h = host();
    if (h && typeof h.setInterface === 'function' && !foliaActive()) {
      var saved = null;
      try { saved = window.localStorage.getItem(MODE_KEY); } catch (e) { /* 隐私模式静默 */ }
      if (saved === 'folia') {
        try { h.setInterface('folia'); } catch (e) { console.warn('[FoliaGlueRestore]', e); }
      }
    }
  }

  function init() {
    try {
      if (document.body && typeof window.MutationObserver === 'function') {
        var mo = new window.MutationObserver(reconcile);
        mo.observe(document.body, { attributes: true, attributeFilter: ['class'] });
      }
    } catch (e) { console.warn('[FoliaGlueObserver]', e); }
    window.addEventListener(spaceEvent(), onSpaceChange);
    restoreInterfaceMode();
    reconcile();
  }
  function onSpaceChange() {
    if (!isMusicSpace()) collapseFolia(); // 进影视空间先收起 Folia（iframe 常驻不卸载，裁定②）
    reconcile();
  }

  if (document.body) init();
  else document.addEventListener('DOMContentLoaded', init);
})();
