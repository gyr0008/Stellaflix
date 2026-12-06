/*!
 * 12-folia/03-folia-focus-chrome.js — 产物「沉浸播放」(focus) 与宿主右上角窗口按钮联动。
 *
 * 主人 2026-11-14 裁定：点顶部中间胶囊的 ⤢（沉浸播放 / focus）后，右上角 6 个窗口按钮
 * 也要一起隐藏；退出 focus 时立即恢复，不依赖鼠标唤醒。
 *
 * 为什么需要观察器：产物 focus 是 iframe 内部 React state，不发 RPC 给宿主
 * （2026-11-14 在当时的 0.7.28 产物入口块里取证：onFocus 只切内部 state，并渲染
 *  .local-exit-focus「显示控制栏」退出钮；现 0.8.2 嵌入面尚未实现 focus 表面，
 *  该选择器暂不出现，本模块退化为无操作）。
 * 因此以 iframe 文档里 .local-exit-focus 元素的出现/消失作为 focus 的可靠标志，
 * 镜像成宿主 body class `folia-focus-active`，由 folia-host.css 负责隐藏。
 *
 * 为什么不碰 01-folia-host.js：它是与参照库 1:1 移植的受控文件（保真守卫管着），
 * 本联动属于宿主增量行为，独立放适配层，不产生新的移植偏离。
 */
(function () {
  'use strict';
  var FOCUS_CLASS = 'folia-focus-active';
  var EXIT_FOCUS_SELECTOR = '.local-exit-focus';
  var observedDoc = null, docObserver = null;

  function setFocus(on) {
    if (document.body) document.body.classList.toggle(FOCUS_CLASS, !!on);
  }

  /** 由 iframe 文档当前状态同步宿主 class（供观察器回调与工装直调）。 */
  function syncFromDoc(doc) {
    var on = false;
    try { on = !!(doc && doc.querySelector && doc.querySelector(EXIT_FOCUS_SELECTOR)); } catch (e) { on = false; }
    setFocus(on);
  }

  function attachDoc() {
    var frame = document.getElementById('folia-frame');
    if (!frame) return;
    var doc;
    try { doc = frame.contentDocument || (frame.contentWindow && frame.contentWindow.document); } catch (e) { return; }
    if (!doc || !doc.body) return;
    if (doc === observedDoc) { syncFromDoc(doc); return; }
    if (docObserver) docObserver.disconnect();
    observedDoc = doc;
    docObserver = new MutationObserver(function () { syncFromDoc(doc); });
    docObserver.observe(doc.body, { childList: true, subtree: true });
    syncFromDoc(doc);
  }

  function detachDoc() {
    if (docObserver) { docObserver.disconnect(); docObserver = null; }
    observedDoc = null;
    setFocus(false);
  }

  function start() {
    if (!document.body) return;
    // ① 离开 Folia 界面态：立即恢复窗口按钮，避免 class 残留。
    new MutationObserver(function () {
      if (!document.body.classList.contains('folia-interface-active')) { detachDoc(); return; }
      attachDoc();
    }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
    // ② iframe 是懒创建的（ensureFrame），挂载/重建后要重新接管其文档。
    var mount = document.getElementById('folia-interface');
    if (mount) new MutationObserver(attachDoc).observe(mount, { childList: true });
    // ③ iframe 重载后 contentDocument 换成新文档对象，重置后重挂。load 不冒泡，用捕获阶段接。
    document.addEventListener('load', function (e) {
      if (e && e.target && e.target.id === 'folia-frame') { detachDoc(); attachDoc(); }
    }, true);
    attachDoc();
  }

  window.stellaFoliaFocusChrome = { sync: syncFromDoc, attach: attachDoc, focusClass: FOCUS_CLASS };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
