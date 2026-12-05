'use strict';

/**
 * Stellaflare 影视态 — 主进程 IPC 集中处理器 (ipc-video.js)
 * ----------------------------------------------------------------------------
 * 注册所有 stellaflix-video:* 的 IPC 通道，把 invoke 派发到 mpv-controller /
 * download-manager / ffprobe / protocol-adapters。
 *
 * 与现有 main.js 的关系：
 *   - main.js 保留音乐态的所有 handler 不动
 *   - ipc-video.js 在 main.js 启动时由 initIpc() 注册到同一 ipcMain 实例
 *   - 二者职责清晰：音乐态 handler 在 main.js，影视态 handler 在本文件
 *
 * 加载顺序：main.js → require('./ipc-video') → initIpc()
 *
 * Batch 5（IPC 安全加固）：
 *   - 所有 handler 经 handle() 统一做发送方校验（main.js 注入 isTrustedMainWindowIpc）；
 *   - mpv-command / mpv-get-property / mpv-set-property 走命令/属性白名单，
 *     白名单逐个对齐 preload 桥（window.stellaflixVideo.player）在渲染层的真实使用点。
 *
 * Batch 6（协议适配器安全）：
 *   - protocol-resolve-* 先过 video-config.protocols.*.enabled 门禁，禁用即 {ok:false}，
 *     不触达适配器；未配置 protocols 时按默认放行（兼容旧配置与既有测试）。
 */

const { ipcMain } = require('electron');
const mpvCtrl = require('./mpv-controller');
const download = require('./download-manager');
const ffprobe = require('./ffprobe');
const videoConfig = require('./video-config');
const protocolAdapters = require('./protocol-adapters');

let _log = () => {};

// -----------------------------------------------------------------------
//  Batch 5：发送方校验 + 命令/属性白名单
// -----------------------------------------------------------------------
// 校验器由 main.js 注入（复用其 isTrustedMainWindowIpc：仅主窗口本地文档、非子框架）。
// 未注入时保持既有派发行为（与 bangumi-mirror 的 opt-in 模式一致；既有单测/工具以无 sender
// 事件直接调用 handler，注入后由 main.js 在生产路径统一接管）。
let _isTrustedSender = null;

// mpv JSON IPC 命令白名单：对齐 preload 暴露面在渲染层的全部真实使用点。
// 目前仅在线 mpv 内核起播使用 player.command(id, ['loadfile', url])；
// 'stop' 为内部 stopAndClean 专用（不经 IPC command 通道），故不在列。
const MPV_COMMAND_ALLOWLIST = new Set(['loadfile']);

// 属性白名单：对齐渲染层 getProperty/setProperty 实际读写的属性——
// time-pos / duration（进度轮询）、pause / volume（汇联播控条）、http-header-fields（内核直连头）。
const MPV_PROPERTY_ALLOWLIST = new Set(['time-pos', 'duration', 'pause', 'volume', 'http-header-fields']);

/** 统一注册：先做发送方校验（注入时），再派发。返回形状一律 {ok:true,data} / {ok:false,error}。 */
function handle(channel, fn) {
  ipcMain.handle(channel, (event, ...args) => {
    if (typeof _isTrustedSender === 'function' && !_isTrustedSender(event)) {
      return { ok: false, error: 'UNTRUSTED_SENDER' };
    }
    return fn(...args);
  });
}

/** 校验 mpv 命令数组；返回 null（放行）或 {ok:false,error}（拒绝）。 */
function checkCommand(cmd) {
  if (!Array.isArray(cmd) || cmd.length === 0) return { ok: false, error: 'INVALID_COMMAND' };
  const name = cmd[0];
  if (typeof name !== 'string' || !MPV_COMMAND_ALLOWLIST.has(name)) {
    return { ok: false, error: 'COMMAND_NOT_ALLOWED' };
  }
  // loadfile 仅接受 [loadfile, url] 形态（渲染层唯一用法），多余参数一律拒绝
  if (name === 'loadfile' && (cmd.length !== 2 || typeof cmd[1] !== 'string')) {
    return { ok: false, error: 'INVALID_COMMAND_ARGS' };
  }
  for (let i = 1; i < cmd.length; i++) {
    const v = cmd[i];
    if (v !== null && typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') {
      return { ok: false, error: 'INVALID_COMMAND_ARGS' };
    }
  }
  return null;
}

/** 校验属性名/值；返回 null（放行）或 {ok:false,error}（拒绝）。 */
function checkProperty(name, value) {
  if (typeof name !== 'string' || !MPV_PROPERTY_ALLOWLIST.has(name)) {
    return { ok: false, error: 'PROPERTY_NOT_ALLOWED' };
  }
  if (value !== undefined && value !== null
      && typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
    return { ok: false, error: 'INVALID_PROPERTY_VALUE' };
  }
  return null;
}

function initIpc(options) {
  const opts = options || {};
  _isTrustedSender = typeof opts.isTrustedSender === 'function' ? opts.isTrustedSender : null;

  const cfg = videoConfig.get();
  mpvCtrl.setConfig(cfg);
  download.setConfig(cfg);
  ffprobe.setConfig(cfg);
  // 存在性守卫：部分测试/工具以裁剪过的协议适配桩加载本模块，未带 setConfig 时跳过
  if (typeof protocolAdapters.setConfig === 'function') protocolAdapters.setConfig(cfg);
  if (cfg.mpv && cfg.mpv.enableLogging) _log = (...a) => console.log('[video-ipc]', ...a);

  // Batch 6：协议适配器门禁——video-config.protocols.*.enabled 真正生效。
  // 未配置 protocols（旧配置或测试桩）时按默认放行，保持既有行为。
  const protocolEnabled = (name) => {
    const p = cfg && cfg.protocols;
    return !p || p[name] !== false;
  };

  // ---- 播放器 ----
  handle('stellaflix-video:mpv-create', async (opts2) => {
    try { const r = await mpvCtrl.createPlayer(opts2); return { ok: true, data: r }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
  handle('stellaflix-video:mpv-destroy', async (id) => {
    try { const r = await mpvCtrl.destroyPlayer(id); return { ok: true, data: r }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
  handle('stellaflix-video:mpv-command', async ({ id, cmd }) => {
    const denied = checkCommand(cmd);
    if (denied) return denied;
    try { const r = await mpvCtrl.command(id, cmd); return { ok: true, data: r }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
  handle('stellaflix-video:mpv-get-property', async ({ id, name }) => {
    const denied = checkProperty(name);
    if (denied) return denied;
    try { const r = await mpvCtrl.getProperty(id, name); return { ok: true, data: r }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
  handle('stellaflix-video:mpv-set-property', async ({ id, name, value }) => {
    const denied = checkProperty(name, value);
    if (denied) return denied;
    try { const r = await mpvCtrl.setProperty(id, name, value); return { ok: true, data: r }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
  handle('stellaflix-video:mpv-seek', async ({ id, sec }) => {
    try { const r = await mpvCtrl.seek(id, sec); return { ok: true, data: r }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
  handle('stellaflix-video:mpv-stop-clean', async (id) => {
    try { const r = await mpvCtrl.stopAndClean(id); return { ok: true, data: r }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
  handle('stellaflix-video:mpv-list', async () => {
    return { ok: true, data: mpvCtrl.listPlayers() };
  });
  handle('stellaflix-video:mpv-overlay-create', async (opts2) => {
    try { const r = await mpvCtrl.createOverlay(opts2); return r; }
    catch (err) { return { ok: false, error: err.message }; }
  });
  handle('stellaflix-video:mpv-overlay-destroy', async (playerId) => {
    try { const r = await mpvCtrl.destroyOverlay(playerId); return { ok: true, data: r }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
  // D1：overlay 窗口 bounds 跟随渲染层视频容器 rect（CSS px，主进程做 zoom/偏移换算）
  handle('stellaflix-video:mpv-overlay-set-bounds', async ({ id, rect }) => {
    try { return { ok: true, data: mpvCtrl.setOverlayRect(id, rect) }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
  // 事件派发：主进程 mpv event → 推送到渲染进程
  mpvCtrl.setEventBroadcast((playerId, event, payload) => {
    let BrowserWindow;
    try { BrowserWindow = require('electron').BrowserWindow; } catch (e) { return; }
    const ch = 'stellaflix-video:mpv-event:' + playerId + ':' + event;
    BrowserWindow.getAllWindows().forEach(w => {
      try { w.webContents.send(ch, payload); } catch (e) {}
    });
  });

  // ---- 协议（Batch 6：先过 enabled 门禁，禁用即拒绝且不触达适配器）----
  handle('stellaflix-video:protocol-resolve-emby', async ({ url, creds }) => {
    if (!protocolEnabled('emby')) return { ok: false, error: 'PROTOCOL_DISABLED' };
    try { const r = await protocolAdapters.emby.resolve(url, creds); return { ok: true, data: r }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
  handle('stellaflix-video:protocol-resolve-alist', async ({ url, token }) => {
    if (!protocolEnabled('alist')) return { ok: false, error: 'PROTOCOL_DISABLED' };
    try { const r = await protocolAdapters.alist.resolve(url, token); return { ok: true, data: r }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
  handle('stellaflix-video:protocol-resolve-aliyun', async ({ fileId, driveId, refreshToken }) => {
    if (!protocolEnabled('aliyun')) return { ok: false, error: 'PROTOCOL_DISABLED' };
    try { const r = await protocolAdapters.aliyun.resolve(fileId, driveId, refreshToken); return { ok: true, data: r }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
  handle('stellaflix-video:protocol-resolve-webdav', async ({ url, creds }) => {
    if (!protocolEnabled('webdav')) return { ok: false, error: 'PROTOCOL_DISABLED' };
    try { const r = await protocolAdapters.webdav.resolve(url, creds); return { ok: true, data: r }; }
    catch (err) { return { ok: false, error: err.message }; }
  });

  // ---- 下载 ----
  handle('stellaflix-video:qbt-add', async (opts2) => {
    try {
      await download.start();
      const r = await download.addTorrent(opts2);
      return { ok: true, data: r };
    } catch (err) { return { ok: false, error: err.message }; }
  });
  handle('stellaflix-video:qbt-list', async (filter) => {
    try { const r = await download.listTorrents(filter); return { ok: true, data: r }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
  handle('stellaflix-video:qbt-files', async (hash) => {
    try { const r = await download.getTorrentFiles(hash); return { ok: true, data: r }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
  handle('stellaflix-video:qbt-delete', async ({ hash, deleteFiles }) => {
    try { const r = await download.deleteTorrent(hash, deleteFiles); return { ok: true, data: r }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
  handle('stellaflix-video:qbt-progress', async (hash) => {
    try { const r = await download.getProgress(hash); return { ok: true, data: r }; }
    catch (err) { return { ok: false, error: err.message }; }
  });

  // ---- ffmpeg ----
  handle('stellaflix-video:ffprobe-probe', async ({ input }) => {
    try { const r = await ffprobe.probe(input); return { ok: true, data: r }; }
    catch (err) { return { ok: false, error: err.message }; }
  });

  _log('video IPC handlers registered');
}

module.exports = {
  initIpc,
  MPV_COMMAND_ALLOWLIST,
  MPV_PROPERTY_ALLOWLIST,
};
