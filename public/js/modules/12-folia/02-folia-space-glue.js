/*!
 * 12-folia/02-folia-space-glue.js — Folia 界面态与「音乐/影视双空间」「壁纸桌面层」的联动。
 * SPEC §4.3。参照库既无空间概念也无本仓的壁纸桌面层，故此文件是本仓自有胶合层，
 * 不主张 1:1；移植件 01-folia-host.js 保持字节忠实，本层只在其外围接线。
 *
 * 规则三条：
 *  1) Folia 只是「音乐空间」内部的一种界面态——进入影视空间必先收起 Folia；
 *  2) 入口钮（标题栏 Folia / 导入文件）仅在音乐空间可见；
 *  3) 壁纸刚开启时收起 Folia（显示权「后打开者胜」）；反方向只暂停封面壁纸背景板的绘制
 *     （移植件 wallpaperBoardEffect.setPaused 通道），不改用户偏好、不落盘。
 *     「桌面态壁纸与 Folia 同屏」的观感是真机验收项，不由本层替用户做视觉裁决。
 *
 * 依赖（均为纯拼接后的全局，运行时逐项 typeof 兜底，缺失即静默降级）：
 *  - window.StellaflixFoliaHost.setInterface      —— 01-folia-host.js 移植件导出面（不自造 setInterface）
 *  - window.StellaflixVideo.state.getSpace()/EVENT —— public/video/state.js
 *      （注意：本仓真实方法是 getSpace()/isVideo()/isMusic()，brief 里的 isVideoSpace() 在本仓不存在，按现场 API 适配）
 *  - fx.wallpaperMode / fx.coverWallpaper —— 只读，用于判断壁纸是否刚开启；本层不调用 toggleFx()
 *      （toggleFx 见 07-fx/07-bindings-shelf-immersive.js:404，含 saveLyricLayout 落盘，属改用户偏好）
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
  var prevWallpaper = false;
  function reconcile() {
    var nowWallpaper = wallpaperOn();
    // 壁纸刚开启且 Folia 正在前台 → 收 Folia（「后打开者胜」说的是显示权，不是替用户改偏好）。
    // 反方向不再用 toggleFx 关开关：那条路径含 saveLyricLayout 落盘，关掉就跨重启不回（评审 MA-2）。
    // 封面壁纸背景板改由移植件自己的可逆通道承接 —— 01-folia-host.js:363 的
    // wallpaperBoardEffect.setPaused(!visible)，由 :546 的 setInterface 进出两向各调一次，
    // 适配层委派到 02-visual/18-cover-wallpaper.js 的 setCoverWallpaperBoardPaused（只停绘制）。
    if (nowWallpaper && !prevWallpaper && foliaActive()) collapseFolia();
    prevWallpaper = nowWallpaper;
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
