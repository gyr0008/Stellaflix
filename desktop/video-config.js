'use strict';

/**
 * Stellaflare 影视态 — 配置读取模块 (video-config.js)
 * ----------------------------------------------------------------------------
 * 从 package.json 的 stellaflixVideo 节点读取配置，解析 __appData__ / __exeDir__
 * 等占位符为绝对路径，给 mpv-controller / download-manager / protocol-adapters 使用。
 *
 * 设计原则：
 *   - 单一数据源：所有视频相关配置都从 package.json 读，不另起 config/*.json
 *   - 路径占位符：__appData__ → app.getPath('userData')；__exeDir__ → exe 所在目录
 *   - 只读：运行期不写回 package.json；用户改配置后重启生效
 *   - 零侵入：本模块不依赖任何 Electron 模块，可被主进程 / 渲染进程共用
 */

const path = require('path');
const fs = require('fs');

// 配置里的相对路径（_up_/...）以此目录为基准解析，避免受启动 cwd 影响
const PROJECT_ROOT = path.resolve(__dirname, '..');

let _cache = null;

/** 读取并缓存 stellaflixVideo 配置 */
function readRaw() {
  if (_cache) return _cache;
  try {
    const pkgPath = path.resolve(__dirname, '..', 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    _cache = pkg.stellaflixVideo || {};
  } catch (e) {
    _cache = {};
  }
  return _cache;
}

/** 解析路径占位符 */
function resolvePlaceholders(value, appPaths) {
  if (typeof value !== 'string') return value;
  let v = value;
  if (appPaths && appPaths.appData) v = v.replace(/__appData__/g, appPaths.appData);
  if (appPaths && appPaths.exeDir)  v = v.replace(/__exeDir__/g, appPaths.exeDir);
  return v;
}

/**
 * B6：安装态媒体资产目录 `<resourcesPath>/resources/media`。
 * 与 desktop/quality/media-dist.js 的 PACKAGED_DIR 约定一致；非 Electron / 无
 * resourcesPath 时返回 null（开发期由项目根相对候选兜底）。
 */
function packagedMediaDir() {
  try {
    const rp = typeof process !== 'undefined' ? process.resourcesPath : '';
    return rp ? path.resolve(String(rp), 'resources', 'media') : null;
  } catch (_) {
    return null;
  }
}

/** 初始化：必须在 app.ready 之后调用，传入 app.getPath 结果 */
function init(appPaths) {
  const raw = readRaw();
  const R = appPaths || {};
  return {
    mpv: {
      dllName: raw.mpv?.dllName || 'mpv-1.dll',
      // B6：现代上游 Windows mpv 构建为静态 mpv.exe，不再附带 mpv-1.dll。
      // dllPath 仅在调用方显式配置（旧式 libmpv 布局）时生效，默认留空，
      // 避免把「不存在的 DLL」误报成资产缺失；投放目录见 package.json stellaflixVideo。
      dllPath: resolvePlaceholders(raw.mpv?.dllPath || '', R),
      ffmpegPath: resolvePlaceholders(raw.mpv?.ffmpegPath || '_up_/media/ffmpeg.exe', R),
      ffprobePath: resolvePlaceholders(raw.mpv?.ffprobePath || '_up_/media/ffprobe.exe', R),
      enableLogging: raw.mpv?.enableLogging !== false,
      logLevel: raw.mpv?.logLevel || 'info',
    },
    decoder: {
      preferredEngine: raw.decoder?.preferredEngine || 'mpv',
      fallbackEngine: raw.decoder?.fallbackEngine || 'ffmpeg',
      maxDecodeWidth: raw.decoder?.maxDecodeWidth || 3840,
      maxDecodeHeight: raw.decoder?.maxDecodeHeight || 2160,
      enableHwDecoding: raw.decoder?.enableHwDecoding !== false,
      hwDecodingBackend: raw.decoder?.hwDecodingBackend || 'auto',
    },
    qbt: {
      // 裁决（2026-12-22）：qBt 默认禁用；仅在 package.json stellaflixVideo.qbt.enabled=true
      // 时启用。缺省不再回落为启用，避免「未自备 qBittorrent 仍尝试连接」的噪音。
      enabled: raw.qbt?.enabled === true,
      exePath: resolvePlaceholders(raw.qbt?.exePath || '_up_/resources/qbittorrent/qbittorrent.exe', R),
      port: raw.qbt?.port || 8080,
      // D3：username/password 的 admin/adminadmin 仅是「首启且 credStore 为空」那一次登录的兜底默认，
      // 首启后由 qbt-credential 随机改密并落盘到 credStorePath，运行期以落盘值为准
      username: raw.qbt?.username || 'admin',
      password: raw.qbt?.password || 'adminadmin',
      credStorePath: resolvePlaceholders(raw.qbt?.credStorePath || '__appData__/huilian-qbt-cred.json', R),
      defaultSavePath: resolvePlaceholders(raw.qbt?.defaultSavePath || '__appData__/Artist', R),
      maxActiveDownloads: raw.qbt?.maxActiveDownloads || 3,
      applyRateLimit: raw.qbt?.applyRateLimit === true,
      globalRateLimit: raw.qbt?.globalRateLimit || 0,
    },
    mediaLibrary: {
      rootDir: resolvePlaceholders(raw.mediaLibrary?.rootDir || '__appData__/StellaMedia', R),
      cacheDir: resolvePlaceholders(raw.mediaLibrary?.cacheDir || '__appData__/StellaMedia/cache', R),
      supportedFormats: raw.mediaLibrary?.supportedFormats || ['mp4', 'mkv', 'avi', 'mov', 'wmv', 'flv', 'webm', 'ts', 'm3u8', 'mpd'],
      maxCacheSize: raw.mediaLibrary?.maxCacheSize || 10737418240,
      autoCleanCache: raw.mediaLibrary?.autoCleanCache !== false,
    },
    network: {
      userAgent: raw.network?.userAgent || 'Stellaflix/0.1.0 Video',
      timeout: raw.network?.timeout || 30000,
      maxRetries: raw.network?.maxRetries || 3,
      // 协议适配层 3xx 跳转上限（防无限递归/放大攻击面）
      maxRedirects: raw.network?.maxRedirects || 5,
      // 协议适配层响应体累积上限（默认 2 MiB，超限 destroy + reject）
      maxResponseBytes: raw.network?.maxResponseBytes || 2 * 1024 * 1024,
      enableProxy: raw.network?.enableProxy === true,
      proxyUrl: raw.network?.proxyUrl || '',
    },
    display: {
      defaultAspectRatio: raw.display?.defaultAspectRatio || '16:9',
      enableSubtitle: raw.display?.enableSubtitle !== false,
      defaultSubtitleLang: raw.display?.defaultSubtitleLang || 'chi',
      defaultAudioLang: raw.display?.defaultAudioLang || 'chi',
      enableVisualizer: raw.display?.enableVisualizer === true,
    },
    protocols: {
      emby: raw.protocols?.emby?.enabled !== false,
      jellyfin: raw.protocols?.jellyfin?.enabled !== false,
      alist: raw.protocols?.alist?.enabled !== false,
      aliyun: raw.protocols?.aliyun?.enabled !== false,
      webdav: raw.protocols?.webdav?.enabled !== false,
    },
    // Batch A2：质量探测（ffprobe）配置。默认候选沿用 _up_/ffmpeg/ffprobe.exe，
    // 解析失败由 resolveFfprobePath 返回固定错误码，不静默降级。
    // B6：默认投放目录改为 _up_/media（与 mpv/ffmpeg 同目录），旧 _up_/ffmpeg
    // 仍由 mpv.ffprobePath 兼容命中；安装态追加 <resourcesPath>/resources/media。
    quality: {
      probe: {
        enabled: raw.quality?.probe?.enabled !== false,
        ffprobePath: resolvePlaceholders(raw.quality?.probe?.ffprobePath || '_up_/media/ffprobe.exe', R),
        timeoutMs: raw.quality?.probe?.timeoutMs || 8000,
        cacheEnabled: raw.quality?.probe?.cacheEnabled !== false,
      },
    },
    // Batch B3：流式内核（TorrServer sidecar）配置。六期 B2 起缺省 mode=on +
    // defaultKernel=torrserver：TorrServer 内核优先，失败由上层回落 qBt；
    // 显式配 off/gray/qbt 仍按原语义生效。
    // 修复 B2 遗留的「getStreamRuntime 读不到 cfg.streamKernel」死路径——本段现在
    // 在 init 时真实产出，package.json 未配置也有完整默认值。
    // 用户覆盖层（设置页）从 <appData>/stream-kernel-settings.json 合并，仅覆盖显式键。
    streamKernel: resolveStreamKernelSection(raw, R),
  };
}

/**
 * 组装 streamKernel 段：package.json 原值为底，叠加 userData 下的用户覆盖层。
 * 延迟 require 设置 store：本模块也会被裁剪过依赖的 vm 测试加载，
 * 未触达 streamKernel 时不应因缺依赖而抛错。
 */
function resolveStreamKernelSection(raw, appPaths) {
  const sk = raw.streamKernel && typeof raw.streamKernel === 'object' ? raw.streamKernel : {};
  const base = {
    mode: sk.mode || 'on',
    // B2：默认内核切到 torrserver（非法值在下方统一兜底）
    defaultKernel: sk.defaultKernel || 'torrserver',
    executable: resolvePlaceholders(sk.executable || '', appPaths),
    // 默认数据目录收敛到 appData（B1 的 tmpdir 仅为内核模块无配置时的兜底）
    dataDir: resolvePlaceholders(sk.dataDir || '__appData__/StellaMedia/stream-kernel', appPaths),
    metadataTimeoutMs: sk.metadataTimeoutMs || 60000,
    stallTimeoutMs: sk.stallTimeoutMs || 90000,
    // 复用 mediaLibrary.maxCacheSize 语义（默认 10GiB），流式缓存计入其中
    maxCacheBytes: sk.maxCacheBytes || raw.mediaLibrary?.maxCacheSize || 10737418240,
    // B2：TorrServer 运行期设置（与 settings-store.DEFAULT_STREAM_KERNEL 对齐）。
    // port=0 表示托管层随机选口；listenIp 仅回环是硬需求（HTTP API 存在 no-auth 直通）。
    // listenIp 语义：TorrServer＝HTTP API 绑定（关系 accs.db 暴露面）。
    port: Number.isInteger(Number(sk.port)) && Number(sk.port) >= 0 && Number(sk.port) <= 65535
      ? Number(sk.port) : 0,
    cacheSizeBytes: Number.isFinite(Number(sk.cacheSizeBytes)) && Number(sk.cacheSizeBytes) > 0
      ? Math.round(Number(sk.cacheSizeBytes)) : 64 * 1024 * 1024,
    disableUpload: sk.disableUpload !== false,
    listenIp: sk.listenIp || '127.0.0.1',
  };
  let overrides = {};
  try {
    const store = require('./stream-kernel/settings-store');
    const p = store.resolveSettingsPath(appPaths && appPaths.appData);
    overrides = store.readOverrides(p);
  } catch (_) { /* 无覆盖层依赖/无 appData：按包配置默认 */ }
  const merged = Object.assign({}, base, overrides);
  // mode 兜底：缺省为 on（P1/D1）；显式非法值一律回退 off（保守，避免脏配置静默走内核）
  if (merged.mode !== 'gray' && merged.mode !== 'on') merged.mode = 'off';
  // B2：内核标识白名单兜底——包配置/覆盖层若给出未知或已退役内核，回退本期默认
  // torrserver，避免 route 收到脏值后静默选择不存在的引擎。
  if (merged.defaultKernel !== 'torrserver' && merged.defaultKernel !== 'qbt') {
    merged.defaultKernel = 'torrserver';
  }
  return merged;
}

/** ffprobe 可执行文件缺失的固定错误码（供上层诊断，禁止静默回退） */
const FFPROBE_NOT_FOUND = 'FFPROBE_NOT_FOUND';

/** 在 PATH 中按平台扩展名查找裸命令名（绝对/相对路径交给 findExecutable） */
function lookupOnPath(name) {
  const dirs = String(process.env.PATH || '').split(path.delimiter);
  const exts = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : [''];
  for (const dir of dirs) {
    if (!dir) continue;
    for (const ext of exts) {
      const p = path.join(dir, name + ext);
      try { if (fs.existsSync(p)) return p; } catch (_) { /* 无权限目录跳过 */ }
    }
  }
  return null;
}

/** 判定单个候选是否可用：绝对路径直接存在性；裸名走 PATH；其余按项目根解析 */
function findExecutable(p) {
  try {
    if (path.isAbsolute(p)) return fs.existsSync(p) ? p : null;
    // 裸命令名（如 ffprobe）交给 PATH 查找，不落到项目根
    if (p.indexOf('/') < 0 && p.indexOf('\\') < 0) return lookupOnPath(p);
    // 配置里的相对路径（如 _up_/ffmpeg/ffprobe.exe）相对项目根解析，
    // 避免以非项目根 cwd 启动时误判（与 mpv-controller.resolveMpvAssets 同口径）
    const abs = path.resolve(PROJECT_ROOT, String(p));
    return fs.existsSync(abs) ? abs : null;
  } catch (_) {
    return null;
  }
}

/** ffprobe 候选顺序：质量探测配置 → 旧 mpv.ffprobePath（向后兼容）→ 安装态 resources/media → PATH 裸名 */
function ffprobeCandidates(cfg) {
  const out = [];
  const push = (p) => { if (typeof p === 'string' && p && out.indexOf(p) < 0) out.push(p); };
  const q = cfg && cfg.quality && cfg.quality.probe;
  if (q) push(q.ffprobePath);
  if (cfg && cfg.mpv) push(cfg.mpv.ffprobePath);
  const pkgDir = packagedMediaDir();
  if (pkgDir) push(path.join(pkgDir, 'ffprobe.exe'));
  push('ffprobe');
  return out;
}

/**
 * 解析可用的 ffprobe 可执行文件。
 * 成功：{ ok:true, path, candidates }
 * 失败：{ ok:false, error:{ code:'FFPROBE_NOT_FOUND', message, candidates } }
 * 设计：本模块不做「找不到就用裸名碰运气」的静默降级，结论交给调用方。
 */
function resolveFfprobePath(cfg) {
  const candidates = ffprobeCandidates(cfg);
  for (const c of candidates) {
    const hit = findExecutable(c);
    if (hit) return { ok: true, path: hit, candidates };
  }
  return {
    ok: false,
    error: {
      code: FFPROBE_NOT_FOUND,
      message: '未找到可用的 ffprobe 可执行文件（候选：' + candidates.join(' / ') + '）',
      candidates,
    },
  };
}

/** 获取已初始化的配置（必须先 init） */
function get() {
  if (!_initialized) throw new Error('video-config 未初始化：请先调用 init()');
  return _config;
}

let _initialized = false;
let _config = null;

function initOnce(appPaths) {
  if (_initialized) return _config;
  _config = init(appPaths);
  _initialized = true;
  return _config;
}

/**
 * 运行期应用用户覆盖（B3 设置页）：只改内存态 streamKernel 段，不落盘。
 * 落盘由调用方（ipc-video 的设置通道）经 settings-store 完成，避免本模块
 * 产生写副作用、保持「配置只读」的既有语义。
 * @param {object} patch 已归一的覆盖字段
 */
function applyStreamKernelOverrides(patch) {
  if (!_config || !_config.streamKernel) return;
  const store = require('./stream-kernel/settings-store');
  const normalized = store.normalizeOverrides(patch || {});
  Object.assign(_config.streamKernel, normalized);
  // 与 resolveStreamKernelSection 同口径：缺省 on，显式非法值回退 off
  if (_config.streamKernel.mode !== 'gray' && _config.streamKernel.mode !== 'on') {
    _config.streamKernel.mode = 'off';
  }
  // B2：内核标识同口径白名单兜底（未知/已退役值一律回退 torrserver）
  const k = _config.streamKernel.defaultKernel;
  if (k !== 'torrserver' && k !== 'qbt') {
    _config.streamKernel.defaultKernel = 'torrserver';
  }
}

module.exports = {
  init: initOnce,
  get,
  readRaw,
  applyStreamKernelOverrides,
  FFPROBE_NOT_FOUND,
  ffprobeCandidates,
  resolveFfprobePath,
  packagedMediaDir,
};
