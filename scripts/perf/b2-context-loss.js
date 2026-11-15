'use strict';
/**
 * B2 · 2C WebGL 上下文丢失 / 恢复验证（真机故障注入）。
 *
 * 做法：杀掉 GPU 进程 → Chromium 让渲染进程的 WebGL 上下文丢失并在其后恢复。
 * 观察三项：
 *   1) 恢复后渲染环仍在出帧（frames 增量 > 0，fps 回到平台）；
 *   2) 资源数量可恢复（textures/geometries/ledger live 不翻倍、不归零后不回来）；
 *   3) 画面不是黑的（capturePage 平均亮度与注入前同量级）。
 *
 * 用法： npx electron scripts/perf/b2-context-loss.js [--hold-ms 25000]
 */

const launch = require('./lib/launch');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const k = String(argv[i]).replace(/^--/, '');
    out[k] = argv[i + 1] && !String(argv[i + 1]).startsWith('--') ? argv[i + 1] : true;
    if (out[k] !== true) i += 1;
  }
  return out;
}

// 返回 { mean, nonBlackRatio, max }：离屏 QA 窗口的画面亮度随曲目/可视化状态大幅波动，
// 单看 mean 绝对值不可靠；「没有黑屏」用非黑像素占比 + 最大亮度判定更稳。
function luminanceStats(bitmap) {
  if (!bitmap || !bitmap.length) return null;
  let sum = 0;
  let n = 0;
  let nonBlack = 0;
  let max = 0;
  const step = 16 * 4; // 每 16 个像素取一个（BGRA）
  for (let i = 0; i + 2 < bitmap.length; i += step) {
    const b = bitmap[i] || 0;
    const g = bitmap[i + 1] || 0;
    const r = bitmap[i + 2] || 0;
    const y = r * 0.299 + g * 0.587 + b * 0.114;
    sum += y;
    if (y > 12) nonBlack += 1;
    if (y > max) max = y;
    n += 1;
  }
  if (!n) return null;
  return { mean: Math.round((sum / n) * 10) / 10, nonBlackRatio: Math.round((nonBlack / n) * 1000) / 1000, max: Math.round(max) };
}

async function snapshot(win, label) {
  const text = await win.webContents.executeJavaScript(
    `(function () {
      var snap = window.__stellaflixPerfSnapshot ? window.__stellaflixPerfSnapshot() : null;
      var st = window.__stellaflixRendererContextState ? window.__stellaflixRendererContextState() : null;
      return JSON.stringify({
        label: ${JSON.stringify(label)},
        at: Date.now(),
        context: st,
        renderer: snap && snap.renderer ? {
          textures: snap.renderer.textures,
          geometries: snap.renderer.geometries,
          calls: snap.renderer.calls,
          triangles: snap.renderer.triangles,
          ledger: snap.renderer.ledger ? {
            liveCount: snap.renderer.ledger.liveCount,
            liveBytes: snap.renderer.ledger.liveBytes,
            byKind: snap.renderer.ledger.byKind,
            disposedTotal: snap.renderer.ledger.disposedTotal,
          } : null,
        } : null,
        renderPerf: (function () {
          var p = window.__stellaflixRenderPerf;
          return p ? { fps: p.fps, frames: p.frames, mode: p.mode } : null;
        })(),
        cacheCounts: snap && snap.runtime ? snap.runtime.cacheCounts : null,
        heapMB: Math.round((performance.memory ? performance.memory.usedJSHeapSize : 0) / 1048576),
        // 诊断：恢复后不出帧时必须能区分是「渲染环被挂起」还是「恢复逻辑没跑」
        diag: (function () {
          function call(fn) { try { return fn(); } catch (e) { return 'ERR:' + String(e && e.message || e).slice(0, 80); } }
          var el = window.renderer && window.renderer.domElement;
          return {
            desktopRuntimeState: window.desktopRuntimeState || null,
            foliaActive: call(function () { return isFoliaInterfaceActive(); }),
            deepBackground: call(function () { return isDeepBackgroundMode(); }),
            suspendedLoop: !!window.__stellaflixMainFrameGates,
            bodyClass: String(document.body ? document.body.className : '').slice(0, 200),
            canvas: el ? { w: el.width, h: el.height, cw: el.clientWidth, ch: el.clientHeight } : null,
          };
        })(),
      });
    })()`, true);
  return JSON.parse(text || '{}');
}

// 注意：__stellaflixRenderPerf.frames 是「本秒已渲染帧数」，每秒被 sampleRenderPerf 清零，
// 跨秒窗口直接做差会得到负数（B0 早期口径就这么错过）。出帧活性以 fps（每秒重算）为准，
// longFrames 是累计值，可作为辅助增量。
async function frameDelta(win, ms) {
  const read = () => win.webContents.executeJavaScript(
    `(function () { var p = window.__stellaflixRenderPerf; return JSON.stringify(p ? { frames: p.frames, fps: p.fps, longFrames: p.longFrames, skipped: p.skipped, mode: p.mode } : null); })()`, true);
  const b = JSON.parse((await read()) || 'null');
  await new Promise((r) => setTimeout(r, ms));
  const a = JSON.parse((await read()) || 'null');
  if (!b || !a) return null;
  return {
    framesDelta: Number(a.frames) - Number(b.frames),
    fpsAfter: a.fps,
    modeAfter: a.mode,
    longFramesDelta: Number(a.longFrames) - Number(b.longFrames),
    skippedDelta: Number(a.skipped) - Number(b.skipped),
    windowMs: ms,
  };
}

function saveShot(win, file) {
  return win.webContents.capturePage().then((shot) => require('fs').promises.writeFile(file, shot.toPNG()));
}

function shotPath(name) {
  return require('path').join(__dirname, '..', '..', 'outputs', 'perf', 'b2', name);
}

(async () => {
  const args = parseArgs(process.argv.slice(2));
  const holdMs = Number(args['hold-ms']) > 0 ? Number(args['hold-ms']) : 25000;
  const { app, win } = await launch.launch({});
  const out = { ok: false, steps: {} };
  try {
    await new Promise((r) => setTimeout(r, 12000));
    // 与 S4/S6 的 SETUP_JS 对齐：撤掉启动 splash，否则量到的是启动页而不是 3D 舞台。
    await win.webContents.executeJavaScript(
      `(function () {
        try { if (typeof dismissSplash === 'function') dismissSplash({ instant: true }); } catch (e) {}
        try { var sp = document.getElementById('splash'); if (sp) { sp.classList.add('hide'); sp.style.display = 'none'; } document.body.classList.remove('splash-active', 'splash-revealing'); } catch (e) {}
        try { if (window.stellaflixFoliaHost && window.stellaflixFoliaHost.setInterface) window.stellaflixFoliaHost.setInterface('stellaflix'); } catch (e) {}
        try { if (window.StellaflixVideo && window.StellaflixVideo.state && window.StellaflixVideo.state.setSpace) window.StellaflixVideo.state.setSpace('music'); } catch (e) {}
        return String(document.body.className);
      })()`, true);
    // 确保在播放：3D 舞台与歌词质量纹理工况
    await win.webContents.executeJavaScript(
      `(async function () { try { if (window.playing !== true && typeof window.playQueueAt === 'function') { window.playQueueAt(0, { manual: true }); } await new Promise(function (r) { setTimeout(r, 9000); }); } catch (e) {} return 1; })()`, true);
    await new Promise((r) => setTimeout(r, 4000));

    const shotBefore = await win.webContents.capturePage();
    out.steps.before = await snapshot(win, 'before');
    out.steps.beforeShot = luminanceStats(shotBefore.toBitmap());
    await saveShot(win, shotPath('context-before.png'));
    out.steps.framesBefore = await frameDelta(win, 5000);

    // ── 注入：杀 GPU 进程（Chromium 会丢上下文再恢复） ──
    const metrics = app.getAppMetrics();
    const gpuPids = (metrics || []).filter((m) => String(m.type || '') === 'GPU').map((m) => Number(m.pid));
    out.steps.injected = { gpuPids, at: Date.now() };
    let killed = 0;
    for (const pid of gpuPids) {
      try { process.kill(pid, 'SIGKILL'); killed += 1; } catch (e) { /* 记录但继续 */ }
    }
    out.steps.injected.killed = killed;

    await new Promise((r) => setTimeout(r, holdMs));
    out.steps.after = await snapshot(win, 'after');
    out.steps.framesAfter = await frameDelta(win, 5000);
    // 新 renderer 的已上传纹理是懒加载的：等一个稳定期再取资源数量，避开上传中途的低谷。
    await new Promise((r) => setTimeout(r, 6000));
    out.steps.afterSettled = await snapshot(win, 'afterSettled');
    const shotAfter = await win.webContents.capturePage();
    out.steps.afterShot = luminanceStats(shotAfter.toBitmap());
    await saveShot(win, shotPath('context-after.png'));

    const b = out.steps.before || {};
    const a = out.steps.after || {};
    const s = out.steps.afterSettled || a;
    const bT = b.renderer && b.renderer.textures;
    const aT = s.renderer && s.renderer.textures;
    const bLedger = b.renderer && b.renderer.ledger || {};
    const aLedger = s.renderer && s.renderer.ledger || {};
    const bShot = out.steps.beforeShot;
    const aShot = out.steps.afterShot;
    out.verdict = {
      contextRecovered: !!(a.context && a.context.recoveries > 0),
      framesResumed: !!(out.steps.framesAfter && out.steps.framesAfter.fpsAfter >= 30),
      // 资源数量口径：ledger（JS 侧常驻对象）是主证据——它不随懒上传时机波动；
      // renderer.info.memory.textures 只作辅助，要求在稳定期回到注入前的一个合理比例。
      texturesRestored: !!(
        (aLedger.liveCount && bLedger.liveCount && aLedger.liveCount >= Math.floor(bLedger.liveCount * 0.7)) ||
        (typeof aT === 'number' && typeof bT === 'number' && aT >= Math.floor(bT * 0.7))
      ),
      texturesNotDuplicated: !!(
        (aLedger.liveCount && bLedger.liveCount)
          ? aLedger.liveCount <= Math.ceil(bLedger.liveCount * 1.3)
          : (typeof aT === 'number' && bT > 0 ? aT <= Math.ceil(bT * 1.6) : true)
      ),
      // 黑屏判定：非黑像素占比与峰值亮度双条件，避免离屏窗口亮度随可视化状态漂移误判
      visibleNotBlack: !!(
        aShot && bShot &&
        aShot.nonBlackRatio >= Math.max(0.05, bShot.nonBlackRatio * 0.5) &&
        aShot.max >= Math.max(40, bShot.max * 0.3)
      ),
      beforeTextures: bT,
      afterTextures: aT,
      beforeLedgerLive: bLedger.liveCount,
      afterLedgerLive: aLedger.liveCount,
      beforeLedgerBytes: bLedger.liveBytes,
      afterLedgerBytes: aLedger.liveBytes,
      beforeLuminance: bShot && bShot.mean,
      afterLuminance: aShot && aShot.mean,
      beforeNonBlackRatio: bShot && bShot.nonBlackRatio,
      afterNonBlackRatio: aShot && aShot.nonBlackRatio,
      framesBefore: out.steps.framesBefore,
      framesAfter: out.steps.framesAfter,
    };
    out.ok = out.verdict.contextRecovered && out.verdict.framesResumed && out.verdict.visibleNotBlack && out.verdict.texturesNotDuplicated;
  } catch (e) {
    out.error = String((e && e.message) || e).slice(0, 300);
  } finally {
    console.log('B2_CONTEXT_LOSS ' + JSON.stringify(out));
    try { app.quit(); } catch (e) { /* ignore */ }
    setTimeout(() => process.exit(out.ok ? 0 : 1), 1500);
  }
})();
