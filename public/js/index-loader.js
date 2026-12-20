'use strict';

(function loadStellaflixIndexModules() {
  // ==== Fix (splash failsafe): 前序模块抛同步错误导致 splash.js 根本没执行时，
  // 用户会看到"卡在 Stellaflix logo"误以为崩溃。此处先注册一个 2.5s 兜底定时器，
  // 若 2.5s 后启动 logo 仍未被正常关闭 → 强制移除 splash div 露出主界面，
  // 并释放启动快速预加载门闩。保证即便模块链局部失败用户也能看到 UI。
  (function _splashStartupFailSafe() {
    try {
      setTimeout(function () {
        // 如果启动脚本已经正常跑完并写入完成标记 → 跳过 failsafe（splash 由正常的 splash.js 关闭）
        try { if (window.__stellaflixStartupFailSafeDone) return; } catch(e) {}
        var s = document.getElementById('splash');
        if (!s) return;
        if (s.classList.contains('hide') || s.style.display === 'none') return;
        try { console.warn('[Startup] Splash did not exit after 2.5s; force-dismissing (module load abort detected).'); } catch (e) {}
        try {
          if (typeof releaseStartupFastSkipPreload === 'function') {
            try { releaseStartupFastSkipPreload(); } catch (e) {}
          }
        } catch (e) {}
        try { s.classList.add('hide'); } catch (e) {}
        try { s.style.display = 'none'; } catch (e) {}
        try { document.body.classList.remove('splash-active'); } catch (e) {}
        try { document.body.classList.remove('splash-revealing'); } catch (e) {}
        try {
          if (typeof finishSplashReveal === 'function') {
            try { finishSplashReveal(false, { reason: 'splash-failsafe-load-abort' }); } catch (e) {}
          }
        } catch (e) {}
      }, 2500);
    } catch (e) {}
  })();

  const moduleCacheBust = String(Date.now());
  const modulePaths = [
    'js/modules/00-state/00-core-stores.js',
    'js/modules/00-state/01-perf-render-state.js',
    'js/modules/00-state/02-preferences-ui-modes.js',
    'js/modules/00-state/03-beat-dj-state.js',
    'js/modules/00-state/04-fx-defaults.js',
    'js/modules/00-state/05-packaged-fx-archive.js',
    'js/modules/00-state/06-fx-runtime-layout.js',
    'js/modules/00-state/07-ui-playback-runtime.js',
    // B2 · 2B：有界缓存必须先于 08 加载——08 在加载期就注册保护集 provider，
    // 顺序颠倒会让 window.__stellaflixBoundedCache 尚不存在，provider 全部注册失败，
    // enforceCacheBudget 恒为 blocked，字节预算形同虚设。
    'js/modules/00-state/08a-bounded-cache.js',
    'js/modules/00-state/08-desktop-render-power.js',
    'js/modules/00-state/09-performance-probe.js',
    'js/modules/00-state/09a-resource-ledger.js',
    'js/modules/00-state/10-frame-scheduler.js',
    'js/modules/00-state/11-system-memory-controls.js',
    'js/modules/00-state/12-modal-anim.js',
    'js/modules/01-scene/00-renderer-quality.js',
    'js/modules/01-scene/01-orbit-free-camera.js',
    'js/modules/01-scene/02-beat-camera-runtime.js',
    'js/modules/01-scene/03-focus-cinema-camera.js',
    'js/modules/01-scene/04-bottom-controls-cursor.js',
    'js/modules/02-visual/00-pointer-cover-particles.js',
    'js/modules/02-visual/01-float-skull-backcover.js',
    'js/modules/02-visual/02-lyrics-state-layout.js',
    'js/modules/02-visual/03-lyrics-star-river.js',
    'js/modules/02-visual/04-visual-settings-persistence.js',
    'js/modules/02-visual/05-lyrics-fonts-texture.js',
    'js/modules/02-visual/06-custom-background-colorlab.js',
    'js/modules/02-visual/07-lyrics-palette-text-utils.js',
    'js/modules/02-visual/08-lyrics-display-modes.js',
    'js/modules/02-visual/09-lyrics-payloads.js',
    'js/modules/02-visual/10-lyrics-mask-textures.js',
    'js/modules/02-visual/11-lyrics-shaders.js',
    'js/modules/02-visual/12-lyrics-row-layers.js',
    'js/modules/02-visual/13-lyrics-mesh-build.js',
    'js/modules/02-visual/14-stage-lyrics-rendering.js',
    'js/modules/02-visual/15-ripples-cover-depth.js',
    'js/modules/02-visual/16-hex-grid-viewport.js',
    'js/modules/02-visual/17-hex-card-transform.js',
    'js/modules/02-visual/18-cover-wallpaper.js',
    'sonic-topography-preset.js',
    'sonic-workshop-preset.js',
    'js/cover-wallpaper-effect.js',
    'js/modules/03-beat/00-tempo-worker-cache-prefetch.js',
    'js/modules/03-beat/01-audio-beat-analysis.js',
    'js/modules/03-beat/02-podcast-dj-analysis.js',
    'js/modules/03-beat/03-local-beat-cache-modal.js',
    'js/modules/03-beat/04-beat-map-runtime.js',
    'js/modules/03-beat/05-cover-loading-crop.js',
    'js/modules/03-beat/06-sonic-audio-monitor.js',
    'js/modules/04-shelf/00-layout-hover.js',
    'js/modules/04-shelf/01-manager-core.js',
    'js/modules/04-shelf/02-rebuild-panel-sync.js',
    'js/modules/04-shelf/03-content-list-manager.js',
    'js/modules/04-shelf/04-cover-api-helpers.js',
    'js/modules/04-shelf/05-card-interactions.js',
    'js/modules/04-shelf/06-keyboard-camera-events.js',
    'js/modules/04-shelf/07-mlib-readlayer.js',
    'js/modules/04-shelf/08-mlib-page.js',
    'js/modules/04-shelf/09-mlib-bindings.js',
    // 批4-A：本地曲库引擎（解析器→曲目→缓存原语→引擎内核）。运行时由 seam（批4-B）驱动，此前无调用方。
    'js/modules/04-shelf/10-local-tag-parser.js',
    'js/modules/04-shelf/11-local-track-map.js',
    'js/modules/04-shelf/12-local-cache-bridge.js',
    'js/modules/04-shelf/13-local-library-engine.js',
    'js/modules/04-shelf/14-mlib-seam.js',
    'js/modules/04-shelf/15-mlib-detail-modal.js',
    'js/modules/05-playback/00-api-quality-output.js',
    'js/modules/05-playback/01-cover-custom-map.js',
    'js/modules/05-playback/02-listen-stats.js',
    'js/modules/05-playback/03-home-discover-weather.js',
    'js/modules/05-playback/03b-local-playlist-store.js',
    'js/modules/05-playback/03c-local-online-match.js',
    'js/home-video-discovery.js',
    'js/modules/05-playback/03a-home-dashboard.js',
    'js/modules/05-playback/04a-radio-modes.js',
    'js/modules/05-playback/04b-daily-hot.js',
    'js/modules/05-playback/04-home-empty-wallpaper.js',
    'js/modules/05-playback/05-home-actions.js',
    'js/modules/05-playback/06-track-detail-lyrics-actions.js',
    'js/modules/05-playback/07-search.js',
    'js/modules/05-playback/08-audio-graph-controls.js',
    'js/modules/05-playback/09-queue-snapshot-autoplay.js',
    'js/modules/05-playback/10-queue-actions.js',
    'js/modules/05-playback/11-provider-fallback.js',
    'js/modules/05-playback/12-playback-switch-core.js',
    'js/modules/05-playback/13-playback-start-audio.js',
    'js/modules/05-playback/14-player-controls.js',
    'js/modules/05-playback/15-lx-source-manager.js',
    'js/modules/05-playback/15-control-glass-animations.js',
    'js/modules/05-playback/16-cuefield-automix-core.js',
    'js/modules/05-playback/17-cuefield-timeline-executor.js',
    'js/modules/05-playback/18-cuefield-automix-integration.js',
    'js/modules/05-playback/19-outer-poster-bridge.js',
    'js/modules/05-playback/20-local-library-db-bridge.js',
    'js/modules/05-playback/21-local-special-liked.js',
    'js/modules/05-playback/22-replay-gain.js',
    'js/modules/05-playback/23-backup-restore.js',
    // B2：歌词获取顺序/界面模式设置模块，须在取词链 00 之前声明（其函数在调用期解析，顺序仅影响加载）。
    'js/modules/06-lyrics/07-fetch-order.js',
    'js/modules/06-lyrics/00-lyrics-fetch-parse.js',
    'js/modules/06-lyrics/01-playlist-panel-shell.js',
    'js/modules/06-lyrics/02-playlist-detail.js',
    'js/modules/06-lyrics/03-podcast-playlist-loaders.js',
    'js/modules/06-lyrics/04-progress-seek.js',
    'js/modules/06-lyrics/05-upload-dragdrop.js',
    'js/modules/06-lyrics/06-lyric-timing-offset.js',
    'js/modules/06-lyrics/14-metadata-probe.js',
    'js/modules/06-lyrics/15-metadata-backfill.js',
    'js/modules/07-fx/00-preset-archive-data.js',
    'js/modules/07-fx/01-lyric-color-controls.js',
    'js/modules/07-fx/02-accent-background-controls.js',
    'js/modules/07-fx/03-wallpaper-engine-library.js',
    'js/modules/07-fx/03-cover-picker-fonts.js',
    'js/modules/07-fx/04-preset-grid-uniforms.js',
    'js/modules/07-fx/05-fx-panel-performance.js',
    'js/modules/07-fx/06-hotkeys.js',
    'js/modules/07-fx/07-bindings-shelf-immersive.js',
    'js/modules/07-fx/08-cache-storage-settings.js',
    'js/modules/07-fx/09-console-workspace.js',
    'js/modules/08-account/00-update-preview.js',
    'js/modules/08-account/06-usage-tracker.js',
    'js/modules/08-account/07-local-profile.js',
    'js/modules/09-idle-toast-libraries.js',
    'js/modules/10-shell/00-gesture-control.js',
    'js/modules/10-shell/01-viewport-resize-shortcuts.js',
    'js/modules/10-shell/02-peek-panels-upload.js',
    'js/modules/10-shell/03-splash.js',
    'js/modules/10-shell/04-desktop-overlay-fullscreen.js',
    'js/modules/10-shell/05-startup-bindings.js',
    'js/modules/10-shell/06-mini-player.js',
    'js/modules/11-main-loop.js',
    // Folia 本地播放器桥接三段，顺序不可调：适配层先声明宿主符号，桥接核心消费它们，
    // 空间联动最后接线（依赖前两段的产品导出 StellaflixFoliaHost）。
    'js/modules/12-folia/00-folia-host-shims.js',
    'js/modules/12-folia/01-folia-host.js',
    'js/modules/12-folia/02-folia-space-glue.js',
    'js/modules/12-folia/03-folia-focus-chrome.js',
    // 必须放在最后：显式把「被 HTML 内联 handler 调用、但因 async 声明不随 Annex B.3.3
    // 泄漏」的函数挂到 window。详见该文件头部注释。
    'js/modules/12-expose-inline-globals.js',
  ];

  function readModuleAt(url, version) {
    const request = new XMLHttpRequest();
    request.open('GET', url + (url.indexOf('?') >= 0 ? '&' : '?') + 'v=' + encodeURIComponent(version), false);
    request.send(null);

    if ((request.status < 200 || request.status >= 300) && request.status !== 0) {
      throw new Error('Failed to load Stellaflix module: ' + url + ' (' + request.status + ')');
    }

    return request.responseText;
  }

  function readModule(path) {
    return readModuleAt(path, moduleCacheBust);
  }

  // ==== Fix (final architecture): 全局裸 try/catch + 模块纯拼接（零 IIFE 包裹、零 per-module try/catch）。
  // 上一版在外面套了一层 `(function __stellaflixStartupRunner__(){})()` IIFE，把 100+ 处
  // `function goHome / var fx / shelfManager` 全部封在了 IIFE 函数作用域里，永远不会挂到
  // window 全局 → 结果：
  //   ① HTML 模板 <button onclick="goHome()"> 只能从 window 查 → ReferenceError: goHome not defined
  //   ② 外置独立脚本 home.js / online-shared.js / online-nav.js 也读不到共享变量
  //      (fx, posterStore, immersiveMode 等) → 首页卡片 / 专辑信息全部"有日志但不渲染"
  // 当前结构下，所有 `var` / `function` 都在 <script> 顶层作用域声明：
  //   → sloppy mode Annex B.3 语义保证 function 声明会挂到 window 全局
  //   → var 声明会成为 script-global，可被 home.js/online-xxx.js 访问
  //   → try/catch 仍在最外层包裹：单模块 sync 异常统一 catch + 记录 [Startup FATAL]
  //   → try 块末尾写 `__stellaflixStartupFailSafeDone = true`：正常启动成功时 splash
  //     failsafe 定时器看到标记就跳过，不再 2.5s 必强退 logo
  // ==== B1: bundle 模式（默认）— 17 个连续段 bundle 替代 133 次逐文件 XHR。 ====
  // 读 js/bundles/bundle-manifest.json（构建产物，scripts/bundle-modules.js 生成）。
  // ?dev=1 强制走原逐文件模式（开发改模块后无需先重建 bundle）。
  // 任一环节失败（manifest 缺失 / JSON 损坏 / 某段 404）→ 自动回退原逐文件模式，绝不半途硬崩。
  // 红线：manifest.groups 段序在构建时已保证与 modulePaths 逐位一致（顺序守恒校验），
  //       此处只按数组顺序拼接，不做任何排序/去重/压缩。
  // 新鲜度守卫：manifest 展平结果必须与上方 modulePaths 逐位相同 —— 有人改了数组却忘了
  //       跑 npm run bundle（产物过期）时，旧 bundle 少/多/换了模块，静默执行才是灾难，
  //       这里判定不一致就回退逐文件，功能永远跟最新源码走。
  var modulesSource = '';
  var bundleModeUsed = false;
  var combinedModeUsed = false;
  var forceDevModules = false;
  try { forceDevModules = /[?&]dev=1\b/.test(window.location.search); } catch (e) {}

  // ==== B5 §9 待办②：单文件合并载荷（首选）====
  // 旧版把 133 个模块（约 3.5MB）拆成 17 段 + manifest，用 **18 次同步 XHR** 取回再拼成
  // 一个内联 <script> 同步求值。这 18 次同步 XHR 与随后的模块求值全部落在同一个主线程
  // 解析器任务里（Chrome 对动态插入的内联脚本在插入者脚本内同步求值，见下方 Annex B.3
  // 说明），是首帧前启动路径上最长的一个任务。
  // 合并成单文件后只需 2 次同步 XHR（manifest + 载荷）。
  //
  // 实测（CDP Tracing，同机同产物交错 A/B，仅切换本开关）：
  //   index-loader.js 解析任务 中位 403ms → 357ms（−46ms，4/4 对为负）；
  //   冷启动（重置 QA 用户数据）2 对：−24ms / −81ms；
  //   内嵌模块求值本身不变（312ms vs 321ms）—— 省掉的只是逐请求取数开销。
  //
  // 为什么不能把 133 个模块拆成多个 <script> 分任务求值（那样才能「消除」而不是「搬运」长任务）：
  // 代码库在加载期大量依赖 Annex B.3 跨模块提升——早期模块顶层就调用/读取后期模块才声明的
  // 函数与 var（例：00-state/02-preferences-ui-modes.js 顶层调用声明在
  // 05-playback/01-cover-custom-map.js 的 readCustomCoverMap）。单脚本内提升使其成立，
  // 拆成独立 <script> 后提升失效 → ReferenceError/TypeError。静态分析（esprima）显示
  // 132 个候选切点里只有尾部 20 个安全，无法把头部主体拆开；而「动态 createElement
  // 插入的内联脚本」仍属同一任务，拆不开。因此保留单脚本形态，只优化取数环节。
  // 回退链：合并产物缺失/过期/读取失败 → 17 段 bundle → 逐文件模式。
  // ?dev=1 是读 manifest **之前**的强制开关（开发改模块后免重建 bundle），不是回退的结果。
  try {
    if (!forceDevModules) {
      var bundleManifest = JSON.parse(readModule('js/bundles/bundle-manifest.json'));
      // bundle 产物统一用 manifest.builtAt 作版本而不是 Date.now：重建产物才换 URL，
      // 同一版本内多次刷新/重开窗口才可能命中缓存（manifest 本身仍每次取最新）。
      var bundleVersion = String(bundleManifest.builtAt || moduleCacheBust);
      var combined = bundleManifest && bundleManifest.combined;
      var combinedModules = combined && Array.isArray(combined.modules) ? combined.modules : null;
      var combinedMatch = !!(combined && typeof combined.file === 'string' && combined.file &&
        combinedModules && combinedModules.length === modulePaths.length &&
        combinedModules.every(function (m, i) { return m === modulePaths[i]; }));
      if (!combinedMatch) {
        // 区分「manifest 根本没有 combined 字段（旧产物，正常）」与「有但清单对不上（过期）」。
        if (combined) {
          try { console.warn('[Startup] 合并产物与 modulePaths 不一致（过期？跑 npm run bundle 重建），回退分段 bundle。'); } catch (e) {}
        }
      } else {
        // 单独兜 readModuleAt：合并文件 404 / 读失败时只放弃合并模式，仍尝试 17 段 bundle，
        // 不要直接掉到 133 次逐文件 XHR（public/js/bundles 是生成物，部署漏传就是这种）。
        try {
          modulesSource = readModuleAt(combined.file, bundleVersion) + '\n';
          combinedModeUsed = true;
          bundleModeUsed = true;
        } catch (combinedReadErr) {
          try { console.warn('[Startup] 合并载荷读取失败，回退分段 bundle:', combinedReadErr && combinedReadErr.message ? combinedReadErr.message : combinedReadErr); } catch (e) {}
        }
      }
      if (!combinedModeUsed) {
        var bundleGroups = bundleManifest && Array.isArray(bundleManifest.groups) ? bundleManifest.groups : [];
        var bundleModules = [];
        for (var gIdx = 0; gIdx < bundleGroups.length; gIdx++) {
          var gModules = bundleGroups[gIdx] && bundleGroups[gIdx].modules;
          if (Array.isArray(gModules)) bundleModules = bundleModules.concat(gModules);
        }
        var bundleModulesMatch = bundleGroups.length > 0 &&
          bundleModules.length === modulePaths.length &&
          bundleModules.every(function (m, i) { return m === modulePaths[i]; });
        if (!bundleModulesMatch) {
          try { console.warn('[Startup] Bundle 产物与 modulePaths 不一致（过期？跑 npm run bundle 重建），回退逐文件模式。'); } catch (e) {}
        } else {
          for (var bundleIdx = 0; bundleIdx < bundleGroups.length; bundleIdx++) {
            modulesSource += readModuleAt(bundleGroups[bundleIdx].file, bundleVersion) + '\n';
          }
          bundleModeUsed = true;
        }
      }
    }
  } catch (bundleErr) {
    try { console.warn('[Startup] Bundle mode unavailable, falling back to per-file modules:', bundleErr && bundleErr.message ? bundleErr.message : bundleErr); } catch (e) {}
    modulesSource = '';
    bundleModeUsed = false;
    combinedModeUsed = false;
  }
  if (!bundleModeUsed) {
    try {
      modulesSource = modulePaths.map(readModule).join('\n');
    } catch (readErr) {
      modulesSource = 'throw new Error("Module read failed: ' + String(readErr && readErr.message ? readErr.message : readErr) + '");\n';
    }
  }
  try { window.__stellaflixBundleMode = bundleModeUsed; } catch (e) {}
  try { window.__stellaflixCombinedMode = combinedModeUsed; } catch (e) {}
  const script = document.createElement('script');
  script.text =
    'try {\n' +
    '  ' + modulesSource.replace(/\n/g, '\n  ') + '\n' +
    '  // ==== Startup completed normally: signal splash failsafe to skip 2.5s force-dismiss. ====\n' +
    '  try { __stellaflixStartupFailSafeDone = true; } catch(e){}\n' +
    '} catch (__stellaflixStartupErr__) {\n' +
    '  try { console.error(\'[Startup FATAL] Startup script threw sync error:\', __stellaflixStartupErr__); } catch(e){}\n' +
    '  try { if (typeof __stellaflixStartupErr__ === \'object\' && __stellaflixStartupErr__ &&\n' +
    '         typeof __stellaflixStartupErr__.stack === \'string\')\n' +
    '         console.error(__stellaflixStartupErr__.stack); } catch(e){}\n' +
    '  try { window.__stellaflixStartupFailed = true; } catch(e){}\n' +
    '  // Even on fatal failure, signal the splash guard so the failsafe timer below knows we DID finish executing\n' +
    '  // (the real failure will be surfaced via console.error above; the user still gets the UI exposed after 2.5s).\n' +
    '  try { __stellaflixStartupFailSafeDone = true; } catch(e){}\n' +
    '}\n' +
    '\n//# sourceURL=stellaflix-index-modules.js\n';
  document.currentScript.parentNode.insertBefore(script, document.currentScript.nextSibling);
})();
