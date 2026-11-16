/* Stellaflix Tauri PoC —— B6B 探针桥（注入式，仅探针自用）。
 * 探针页面通过 window.__B6B.invoke 调 Rust 命令；CDP 也可直接用 __TAURI_INTERNALS__。
 */
(function () {
  'use strict';
  var internals = window.__TAURI_INTERNALS__ || null;
  window.__B6B = {
    ready: !!internals,
    invoke: function (cmd, args) {
      if (!internals) return Promise.reject(new Error('TAURI_BRIDGE_MISSING'));
      return internals.invoke(cmd, args || {});
    },
  };
})();
