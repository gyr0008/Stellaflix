'use strict';

/**
 * Stellaflare 影视态 — 渲染进程桥接 (preload-video.js)
 * ----------------------------------------------------------------------------
 * 通过 Electron contextBridge 把视频模块能力暴露给渲染进程（public/video/*.js），
 * 遵循项目已有的 desktopWindow 风格：每个能力 = 一个 invoke / on* 函数对。
 *
 * API 命名空间：window.stellaflixVideo
 *   - player.*            ：mpv 播放器生命周期（create / destroy / command / seek）
 *   - player.on*          ：播放器事件订阅
 *   - protocol.resolve*   ：各协议解析（Emby / Alist / Aliyun / WebDAV）
 *   - download.*          ：qBittorrent 任务管理
 *   - ffmpeg.*            ：ffprobe 元数据探测（原始 MediaInfo，既有链路）
 *   - stream.*            ：stream-kernel 流式任务（添加/列表/删除/取流 URL，B2）
 *   - quality.*           ：质量探测（A3：仅展示用；主进程 probe-service 带缓存/TTL，
 *                          错误为固定码、不含内部路径/URL）
 *
 * 设计原则：
 *   - 只暴露"安全白名单"操作，绝不暴露 shell / fs / child_process
 *   - 路径由主进程解析，渲染进程拿不到 __appData__ 等绝对路径
 *   - 与音乐态 window.desktopWindow 共存，零交叉
 */

const { contextBridge, ipcRenderer } = require('electron');

const CHANNELS = {
  // 播放器
  mpvCreate: 'stellaflix-video:mpv-create',
  mpvDestroy: 'stellaflix-video:mpv-destroy',
  mpvCommand: 'stellaflix-video:mpv-command',
  mpvGetProperty: 'stellaflix-video:mpv-get-property',
  mpvSetProperty: 'stellaflix-video:mpv-set-property',
  mpvSeek: 'stellaflix-video:mpv-seek',
  mpvStopClean: 'stellaflix-video:mpv-stop-clean',
  mpvList: 'stellaflix-video:mpv-list',
  mpvEvent: 'stellaflix-video:mpv-event',
  mpvOverlaySetBounds: 'stellaflix-video:mpv-overlay-set-bounds',
  // 协议
  protocolResolveEmby: 'stellaflix-video:protocol-resolve-emby',
  protocolResolveAlist: 'stellaflix-video:protocol-resolve-alist',
  protocolResolveAliyun: 'stellaflix-video:protocol-resolve-aliyun',
  protocolResolveWebdav: 'stellaflix-video:protocol-resolve-webdav',
  // 下载
  qbtAdd: 'stellaflix-video:qbt-add',
  // 裁决（2026-12-22）：qBt 默认禁用（package.json stellaflixVideo.qbt.enabled=false，
  // video-config 缺省即禁用）；download.* 通道保留供手动开启/未来 UI。
  // 禁用时 qbt-add 回固定码 QBT_DISABLED，不连接、不静默重试。
  qbtList: 'stellaflix-video:qbt-list',
  qbtFiles: 'stellaflix-video:qbt-files',
  qbtDelete: 'stellaflix-video:qbt-delete',
  qbtProgress: 'stellaflix-video:qbt-progress',
  // ffmpeg
  ffprobeProbe: 'stellaflix-video:ffprobe-probe',
  // quality（A3：渲染层质量探测客户端经此走主进程 probe-service）
  qualityProbe: 'stellaflix-video:quality-probe',
  // stream-kernel（B2：TorrServer 边下边播最小闭环；B3：灰度路由/设置/状态）
  streamAdd: 'stellaflix-video:stream-add',
  streamList: 'stellaflix-video:stream-list',
  streamDelete: 'stellaflix-video:stream-delete',
  streamUrl: 'stellaflix-video:stream-url',
  // H3-C：有界预取（显式 Range，单次 ≤1MiB；渲染层按 preload-plan 分片）
  streamPrefetch: 'stellaflix-video:stream-prefetch',
  streamRoute: 'stellaflix-video:stream-route',
  streamConfigGet: 'stellaflix-video:stream-config-get',
  streamConfigSet: 'stellaflix-video:stream-config-set',
  streamStatus: 'stellaflix-video:stream-status',
  // H3-E：手动「立即清理」（只清未在播/未锁定 + 无索引孤儿）
  streamCleanup: 'stellaflix-video:stream-cleanup',
  // 六期 B4：Torznab 发现层（索引器配置读写 + 搜索聚合）。
  // 只解析种子元数据；不做内容站导航。错误为固定码，不含 URL/apikey。
  torznabConfigGet: 'stellaflix-video:torznab-config-get',
  torznabConfigSet: 'stellaflix-video:torznab-config-set',
  torznabSearch: 'stellaflix-video:torznab-search',
};

const player = {
  create: (opts) => ipcRenderer.invoke(CHANNELS.mpvCreate, opts || {}),
  destroy: (id) => ipcRenderer.invoke(CHANNELS.mpvDestroy, id),
  command: (id, cmdArr) => ipcRenderer.invoke(CHANNELS.mpvCommand, { id, cmd: cmdArr }),
  getProperty: (id, name) => ipcRenderer.invoke(CHANNELS.mpvGetProperty, { id, name }),
  setProperty: (id, name, value) => ipcRenderer.invoke(CHANNELS.mpvSetProperty, { id, name, value }),
  // H1：轨道便捷面（映射主进程已放行的 track-list / aid / sid）。
  // 引擎侧音轨切换十期实测生效（BBB mp3↔ac3）；渲染层暂无切换 UI，先补齐桥接与契约测，
  // 供后续播控条接入；其余属性仍走 getProperty/setProperty 白名单校验。
  getTracks: (id) => ipcRenderer.invoke(CHANNELS.mpvGetProperty, { id, name: 'track-list' }),
  setAudioTrack: (id, trackId) => ipcRenderer.invoke(CHANNELS.mpvSetProperty, { id, name: 'aid', value: trackId }),
  setSubtitleTrack: (id, trackId) => ipcRenderer.invoke(CHANNELS.mpvSetProperty, { id, name: 'sid', value: trackId }),
  seek: (id, sec) => ipcRenderer.invoke(CHANNELS.mpvSeek, { id, sec }),
  stopAndClean: (id) => ipcRenderer.invoke(CHANNELS.mpvStopClean, id),
  list: () => ipcRenderer.invoke(CHANNELS.mpvList),
  // B2：opts 可携带 streamTaskId / streamBtih；主进程据此补 Authorization 头（凭据不下发）
  createOverlay: (opts) => ipcRenderer.invoke('stellaflix-video:mpv-overlay-create', opts || {}),
  destroyOverlay: (playerId) => ipcRenderer.invoke('stellaflix-video:mpv-overlay-destroy', playerId),
  // D1：同步 overlay 到视频容器矩形；rect 为 getBoundingClientRect（CSS px）
  setBounds: (playerId, rect) => ipcRenderer.invoke(CHANNELS.mpvOverlaySetBounds, { id: playerId, rect }),
  onEvent: (playerId, event, cb) => {
    if (typeof cb !== 'function') return () => {};
    const ch = CHANNELS.mpvEvent + ':' + playerId + ':' + event;
    const listener = (_evt, payload) => cb(payload);
    ipcRenderer.on(ch, listener);
    return () => ipcRenderer.removeListener(ch, listener);
  },
  onAllEvents: (playerId, cb) => player.onEvent(playerId, '*', cb),
};

const protocol = {
  resolveEmby: (url, creds) => ipcRenderer.invoke(CHANNELS.protocolResolveEmby, { url, creds }),
  resolveAlist: (url, token) => ipcRenderer.invoke(CHANNELS.protocolResolveAlist, { url, token }),
  resolveAliyun: (fileId, driveId, refreshToken) => ipcRenderer.invoke(CHANNELS.protocolResolveAliyun, { fileId, driveId, refreshToken }),
  resolveWebdav: (url, creds) => ipcRenderer.invoke(CHANNELS.protocolResolveWebdav, { url, creds }),
};

const download = {
  addTorrent: (opts) => ipcRenderer.invoke(CHANNELS.qbtAdd, opts || {}),
  list: (filter) => ipcRenderer.invoke(CHANNELS.qbtList, filter),
  files: (hash) => ipcRenderer.invoke(CHANNELS.qbtFiles, hash),
  delete: (hash, deleteFiles) => ipcRenderer.invoke(CHANNELS.qbtDelete, { hash, deleteFiles }),
  progress: (hash) => ipcRenderer.invoke(CHANNELS.qbtProgress, hash),
};

const ffmpeg = {
  probe: (input) => ipcRenderer.invoke(CHANNELS.ffprobeProbe, { input }),
};

// quality：A3 渲染层探测客户端白名单。只暴露「按输入探测」一条，主进程负责路径解析、
// 限流、缓存与错误收敛；返回固定码形状，绝不回传内部路径或完整 URL。
const quality = {
  probe: (input) => ipcRenderer.invoke(CHANNELS.qualityProbe, { input }),
};

// stream-kernel 白名单：B2 四条操作（添加 magnet / 任务列表 / 删除 / 取流 URL）
// + B3 三条（灰度路由判定 / 设置读写 / 内核状态）。
// 主进程侧同名 handler 一律走 handle() 的发送方校验；错误为固定码，不含内部路径。
// 凭据口径：getUrl 只返回**无凭据** URL（内核 Basic Auth userinfo 已剥离）；
// 起播时把 taskId/btih 一并传给 player.createOverlay（opts.streamTaskId/streamBtih），
// 由主进程在 mpv-overlay-create 内解析 Authorization 头注入 --http-header-fields——
// 渲染层任何通道都拿不到可用凭据。addMagnet 仅接受 magnet:/http(s):// 源。
// 设置通道只收白名单字段（mode/路径/超时/缓存上限），凭据与端口不外泄。
const stream = {
  addMagnet: (magnet, opts) => ipcRenderer.invoke(
    CHANNELS.streamAdd,
    Object.assign({ magnet }, opts || {}),
  ),
  list: () => ipcRenderer.invoke(CHANNELS.streamList),
  remove: (btih, deleteFiles) => ipcRenderer.invoke(CHANNELS.streamDelete, { btih, deleteFiles }),
  // H3-C：显式 preload 意图透传（payload 恒带布尔 preload——缺省为 false；是否向内核
  // 透传由主进程按 ===true 决定，只有 true 才在 streamUrl 参数里出现 preload 键，
  // 内核该标志为引擎级整文件 preload、下行不可限——产品路径默认不启用，见 preload-plan.js）。
  getUrl: (btih, fileIndex, opts) => ipcRenderer.invoke(
    CHANNELS.streamUrl,
    {
      btih,
      fileIndex,
      fromlast: !!(opts && opts.fromlast),
      preload: !!(opts && opts.preload),
    },
  ),
  // H3-C：有界预取。start/maxBytes/timeoutMs 主进程归一并夹到单次 ≤1MiB；
  // 渲染层按 planPreloadBytes 的计划分片顺序调用。
  prefetch: (btih, fileIndex, opts) => ipcRenderer.invoke(
    CHANNELS.streamPrefetch,
    {
      btih,
      fileIndex,
      start: Number.isFinite(Number(opts && opts.start)) ? Math.max(0, Math.floor(Number(opts && opts.start))) : 0,
      maxBytes: Number.isFinite(Number(opts && opts.maxBytes)) ? Math.max(1, Math.floor(Number(opts && opts.maxBytes))) : 1048576,
      timeoutMs: Number.isFinite(Number(opts && opts.timeoutMs)) ? Math.max(1, Math.floor(Number(opts && opts.timeoutMs))) : undefined,
    },
  ),
  // B3：灰度路由判定（渲染层 submitParams 分叉点）
  route: (magnet) => ipcRenderer.invoke(CHANNELS.streamRoute, { magnet }),
  // B3：设置读写（主进程落 <userData>/stream-kernel-settings.json，白名单字段）
  getConfig: () => ipcRenderer.invoke(CHANNELS.streamConfigGet),
  setConfig: (patch) => ipcRenderer.invoke(CHANNELS.streamConfigSet, patch || {}),
  // B3：内核状态 + 缓存统计（诊断区数据源；不含凭据）
  status: () => ipcRenderer.invoke(CHANNELS.streamStatus),
  // H3-E：手动「立即清理」（只清未在播/未锁定 + 无索引孤儿）
  cleanup: () => ipcRenderer.invoke(CHANNELS.streamCleanup),
};

// 六期 B4：Torznab 发现层白名单。主进程统一搜索与聚合（单一网络边界），
// 渲染层只读取配置、提交编辑与展示归一结果；不接触 apikey 之外的任何上游细节。
const torznab = {
  getConfig: () => ipcRenderer.invoke(CHANNELS.torznabConfigGet),
  setConfig: (indexers) => ipcRenderer.invoke(CHANNELS.torznabConfigSet, { indexers }),
  search: (query) => ipcRenderer.invoke(CHANNELS.torznabSearch, { query }),
};

contextBridge.exposeInMainWorld('stellaflixVideo', {
  player, protocol, download, ffmpeg, stream, quality, torznab,
});
