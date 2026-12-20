'use strict';

/**
 * Stellaflix 影视态 — Torznab 候选质量分级纯函数 (torznab/quality.js)
 * ----------------------------------------------------------------------------
 * 八期 C1 新增（吸收 TorrentPlayer `crates/torrentplayer-search/src/quality.rs` 的纯逻辑，
 * 计划 §2/§3-C1）。定位与边界：
 *   - 只解析「用户已自行导入 / 已获授权」的 Torznab 种子标题，做展示与排序参考；
 *     不抓取、不索引任何站点（对齐 quality-core.js 顶部合规定位）。
 *   - 纯函数、零网络、零 DOM、零副作用，可被 node:test 与 vm 沙盒直接加载。
 *   - **独立于 public/video/quality/quality-core.js**：本模块不复制清晰度档位排序口径，
 *     分辨率归一/档位权重继续复用 quality-core.resolutionClassFromText/resolutionRank
 *     （见 rank.js）；此处只补 TorrentPlayer 侧的 release 门控解析、可播放性分级、
 *     假 4K 体积检测与 ContentKind。
 *
 * 口径要点（与上游 Rust 实现对齐，细节见各函数注释）：
 *   - 分词：小写化，保留「数字间点」（如 5.1 / H.264 的 dot 先在 tokens 中保留，
 *     再派生 flat 视图用于相邻词匹配），避免把 5.1 声道拆成两个无关数字。
 *   - release_like 门控：标题须含 分辨率 / 编码 之一，或「年份 + 其它发行特征」；
 *     仅孤立年份不放行（"TS Eliot selected poems 1998" / "SCR blog 2024 recap"
 *     不会被当成 CAM/TC/SCR/TS）。
 *   - DV 仅在 2160p（4K）下计为杜比视界；1080p 的 "DV" 只是普通词。任何 DV
 *     （含裸 `dv`@4K）都隐含 HDR。
 *   - Playability 五档按 容器 + 编码 + 音频 组合判定（内置 webview 播放器视角，规则自定）。
 */

const qualityCore = require('../../public/video/quality/quality-core');

/** 声称 4K 却小于该体积（600 MiB）判疑似假 4K；真实 2160p 常见 15–80 Mbit/s。 */
const MIN_UHD_BYTES = 600 * 1024 * 1024;

const RESOLUTIONS = Object.freeze(['Unknown', 'SD', '720p', '1080p', '1440p', '2160p']);
const SOURCES = Object.freeze(['Unknown', 'BluRay', 'WebDL', 'WebRip', 'HDTV', 'DVD', 'CAM']);
const CONTAINERS = Object.freeze(['Unknown', 'mp4', 'mkv', 'webm', 'avi', 'ts', 'wmv', 'flv', 'mpg']);
const AUDIOS = Object.freeze(['Unknown', 'AAC', 'Opus', 'MP3', 'FLAC', 'Vorbis', 'DD', 'DD+', 'TrueHD', 'DTS']);
const CODECS = Object.freeze(['Unknown', 'x264', 'x265', 'AV1', 'VP9', 'XviD']);
const PLAYABILITY = Object.freeze(['Plays', 'Likely', 'Unlikely', 'NeedsFullPlayer', 'Unknown']);
const CONTENT_KINDS = Object.freeze(['Video', 'Audio', 'NotVideo', 'Unknown']);

/** quality-core 档位 → 本模块展示标签。2K（DCI 2048×1080）高度≈1080p，归入 1080p；
 *  排序仍由 quality-core 的全序 rank 决定（2K > 1080P），展示标签不参与排序。 */
const RESOLUTION_CLASS_LABELS = Object.freeze({
  SD: 'SD', '720P': '720p', '1080P': '1080p', '2K': '1080p', '1440P': '1440p', '4K': '2160p',
});

/* ------------------------------------------------------------------
 * 分词
 * ------------------------------------------------------------------ */

/**
 * 小写分词。先把 `hdr10+` 归一成 `hdr10plus`（加号会丢失），再按「非字母/数字/点」切分；
 * 去掉首尾孤点但**保留数字间点**（5.1、1.080p 等），满足「数字间点保留」口径。
 * Unicode 字母/数字保留（俄文音频书名等），中文会被并成整词，无副作用。
 */
function tokenize(title) {
  const s = String(title == null ? '' : title)
    .toLowerCase()
    .replace(/hdr10\+/g, 'hdr10plus ');
  const out = [];
  const raw = s.split(/[^\p{L}\p{N}.]+/u);
  for (let i = 0; i < raw.length; i++) {
    const t = raw[i].replace(/^\.+|\.+$/g, '');
    if (t) out.push(t);
  }
  return out;
}

/** flat 视图：在 tokens 基础上再把点拆开，供相邻词匹配（h.264→h,264；web-dl 已是 web,dl）。 */
function flatTokens(title) {
  const toks = tokenize(title);
  const out = [];
  for (let i = 0; i < toks.length; i++) {
    const parts = toks[i].split('.');
    for (let j = 0; j < parts.length; j++) if (parts[j]) out.push(parts[j]);
  }
  return out;
}

function hasWord(tokens, w) {
  for (let i = 0; i < tokens.length; i++) if (tokens[i] === w) return true;
  return false;
}

function anyWord(tokens, list) {
  for (let i = 0; i < tokens.length; i++) {
    if (list.indexOf(tokens[i]) >= 0) return true;
  }
  return false;
}

function pair(tokens, a, b) {
  for (let i = 0; i + 1 < tokens.length; i++) {
    if (tokens[i] === a && tokens[i + 1] === b) return true;
  }
  return false;
}

function triple(tokens, a, b, c) {
  for (let i = 0; i + 2 < tokens.length; i++) {
    if (tokens[i] === a && tokens[i + 1] === b && tokens[i + 2] === c) return true;
  }
  return false;
}

/** 形如 `aac` / `aac2` / `dd5` / `ddp5`：词根后只允许跟数字。 */
function stem(tokens, name) {
  for (let i = 0; i < tokens.length; i++) {
    const w = tokens[i];
    if (w.length >= name.length && w.slice(0, name.length) === name) {
      const rest = w.slice(name.length);
      let ok = true;
      for (let j = 0; j < rest.length; j++) {
        if (rest.charCodeAt(j) < 48 || rest.charCodeAt(j) > 57) { ok = false; break; }
      }
      if (ok) return true;
    }
  }
  return false;
}

function isYearWord(w) {
  if (!/^\d{4}$/.test(w)) return false;
  const n = Number(w);
  return n >= 1900 && n <= 2099;
}

/* ------------------------------------------------------------------
 * 1. 分辨率
 * ------------------------------------------------------------------ */

/**
 * 分辨率推断（2160p/1440p/1080p/720p/SD/Unknown）。
 * 优先复用 quality-core 文本推断（显式几何 > 关键词，含集数守卫）；quality-core 不认
 * SD/480p/dvdrip，此处用小词表补齐；无证据返回 'Unknown'（绝不臆测）。
 */
function resolutionOf(title) {
  let cls = null;
  try { cls = qualityCore.resolutionClassFromText(title); } catch (_) { cls = null; }
  if (cls && Object.prototype.hasOwnProperty.call(RESOLUTION_CLASS_LABELS, cls)) {
    return RESOLUTION_CLASS_LABELS[cls];
  }
  const low = String(title == null ? '' : title).toLowerCase();
  if (/(?:^|[^a-z0-9])(480p|576p|360p|240p|sd)(?![a-z0-9])/.test(low)) return 'SD';
  if (/dvdrip/.test(low)) return 'SD';
  return 'Unknown';
}

/* ------------------------------------------------------------------
 * 2. 视频编码
 * ------------------------------------------------------------------ */

function codecOf(title) {
  const t = flatTokens(title);
  if (hasWord(t, 'x265') || hasWord(t, 'h265') || hasWord(t, 'hevc') || pair(t, 'h', '265')) return 'x265';
  if (hasWord(t, 'av1')) return 'AV1';
  if (hasWord(t, 'vp9')) return 'VP9';
  if (hasWord(t, 'x264') || hasWord(t, 'h264') || hasWord(t, 'avc') || pair(t, 'h', '264')) return 'x264';
  if (hasWord(t, 'yts') || hasWord(t, 'yify')) return 'x264'; // YTS/YIFY 约定 x264
  if (hasWord(t, 'xvid') || hasWord(t, 'divx')) return 'XviD';
  return 'Unknown';
}

/* ------------------------------------------------------------------
 * 3. HDR / DV
 * ------------------------------------------------------------------ */

/**
 * HDR 判定；`dolbyVision` 仅在 2160p（4K）下成立（TorrentPlayer 口径："DV 仅 4K 计"）。
 * 词表覆盖 hdr / hdr10 / hdr10plus / hlg / dovi / dolbyvision / dolby vision / 杜比视界。
 */
function hdrOf(title) {
  const t = flatTokens(title);
  const low = String(title == null ? '' : title).toLowerCase();
  let hdr = hasWord(t, 'hdr') || hasWord(t, 'hdr10') || hasWord(t, 'hdr10plus')
    || hasWord(t, 'hlg') || hasWord(t, 'dovi') || hasWord(t, 'dolbyvision')
    || pair(t, 'dolby', 'vision') || /杜比视界/.test(low);
  let dv = hasWord(t, 'dovi') || hasWord(t, 'dolbyvision') || pair(t, 'dolby', 'vision');
  if (!dv && hasWord(t, 'dv') && resolutionOf(title) === '2160p') dv = true;
  // 「DV 仅 4K 计」：杜比视界标记只在 2160p 下成立；HDR 本身仍由 DV 隐含。
  // 这里不复用 quality-core 的 dv⇒hdr 真值化口径（它会让 1080p 的 "DV camcorder"
  // 误判成 HDR），而是按本模块词表自行判定，语义与 TorrentPlayer 一致。
  if (dv) hdr = true; // 裸 DV@4K / Dolby Vision 一律隐含 HDR
  const res = resolutionOf(title);
  return { hdr: !!hdr, dolbyVision: !!(dv && res === '2160p') };
}

/* ------------------------------------------------------------------
 * 4. 来源
 * ------------------------------------------------------------------ */

const CAM_WORDS = Object.freeze([
  'camrip', 'hdcam', 'hqcam', 'telesync', 'hdts', 'hdtc', 'telecine',
  'screener', 'dvdscr', 'bdscr', 'webscreener', 'predvd',
]);

/**
 * 「其它发行特征」词：片源/容器/音频/HDR/常见发行版本标记。release_like 门控要求
 * 「分辨率/编码」或「年份 + 该类特征」，避免孤立年份把 CAM/TC/SCR/TS 普通词当源标签。
 * 注意：不含裸 `cam`/`tc`/`scr`/`ts`（歧义大）与裸 `dv`（1080p 常见普通词）。
 */
const RELEASE_FEATURE_WORDS = Object.freeze([
  // 容器
  'mp4', 'm4v', 'mkv', 'webm', 'avi', 'wmv', 'flv', 'm2ts', 'mpg', 'mpeg',
  // 片源（含无歧义的长词 CAM 家族）
  'bluray', 'bdrip', 'brrip', 'bdremux', 'remux', 'webdl', 'webrip', 'hdtv', 'pdtv',
  'dvdrip', 'dvd', 'dvd5', 'dvd9', 'camrip', 'hdcam', 'hqcam', 'telesync', 'hdts',
  'hdtc', 'telecine', 'screener', 'dvdscr', 'bdscr', 'webscreener', 'predvd',
  // 音频
  'aac', 'opus', 'mp3', 'flac', 'vorbis', 'dd', 'ddp', 'ddplus', 'ac3', 'eac3', 'eac',
  'dts', 'truehd', 'atmos', 'dolby', 'digital',
  // 视频 / HDR 标记
  'hdr', 'hdr10', 'hdr10plus', 'hlg', 'dovi', 'dolbyvision', 'vision', 'hevc', 'h265',
  'h264', 'avc', 'x264', 'x265', 'av1', 'vp9', 'xvid', 'divx',
  // 发行版本标记
  'proper', 'repack', 'extended', 'unrated', 'remastered', 'internal', 'limited',
]);

/** 是否含「其它发行特征」词（用于 release_like 的年份补充证据）。 */
function hasReleaseFeature(title) {
  return anyWord(flatTokens(title), RELEASE_FEATURE_WORDS);
}

/**
 * 来源推断。CAM/TS/SCR 等含糊词只在 release_like 标题里生效；`ts` 只在**非末尾**
 * 出现时算 telesync（末尾 `.ts` 是文件扩展名）。
 */
function sourceOf(title, releaseLike) {
  const t = flatTokens(title);
  let cam = anyWord(t, CAM_WORDS);
  if (!cam && releaseLike) {
    for (let i = 0; i < t.length; i++) {
      const w = t[i];
      if (w === 'cam' || w === 'tc' || w === 'scr') { cam = true; break; }
      if (w === 'ts' && i + 1 < t.length) { cam = true; break; }
    }
  }
  if (cam) return 'CAM';
  if (anyWord(t, ['bluray', 'bdrip', 'brrip', 'bdremux', 'remux']) || pair(t, 'blu', 'ray')) return 'BluRay';
  if (hasWord(t, 'webdl') || pair(t, 'web', 'dl')) return 'WebDL';
  if (hasWord(t, 'webrip') || pair(t, 'web', 'rip')) return 'WebRip';
  if (hasWord(t, 'web')) return 'WebDL';
  if (anyWord(t, ['hdtv', 'pdtv'])) return 'HDTV';
  if (anyWord(t, ['dvdrip', 'dvd', 'dvd5', 'dvd9'])) return 'DVD';
  return 'Unknown';
}

/* ------------------------------------------------------------------
 * 5. 容器
 * ------------------------------------------------------------------ */

/** 容器推断；AVI/WMV/FLV/TS/MPG 归入 legacy（内置 webview 无法直接打开，需完整播放器）。 */
function containerOf(title) {
  const t = flatTokens(title);
  if (anyWord(t, ['mp4', 'm4v']) || hasWord(t, 'yts') || hasWord(t, 'yify')) return 'mp4';
  if (hasWord(t, 'webm')) return 'webm';
  if (hasWord(t, 'mkv')) return 'mkv';
  if (hasWord(t, 'avi')) return 'avi';
  if (hasWord(t, 'wmv')) return 'wmv';
  if (hasWord(t, 'flv')) return 'flv';
  if (hasWord(t, 'm2ts')) return 'ts';
  if (hasWord(t, 'mpg') || hasWord(t, 'mpeg')) return 'mpg';
  if (t.length && t[t.length - 1] === 'ts') return 'ts';
  return 'Unknown';
}

function isLegacyContainer(c) {
  return c === 'avi' || c === 'wmv' || c === 'flv' || c === 'ts' || c === 'mpg';
}

/* ------------------------------------------------------------------
 * 6. 音频
 * ------------------------------------------------------------------ */

/**
 * 音频编码推断。多个编码同时出现时 web 系（AAC/Opus/MP3/FLAC/Vorbis）优先——
 * 片源大概率带一条内置播放器能解的轨；其次 TrueHD > DTS > DD+ > DD。
 * `dd` 裸词只在 release_like 标题里认；`dd+` 用原文匹配（分词会丢加号）。
 */
function audioOf(title, releaseLike) {
  const t = flatTokens(title);
  const low = String(title == null ? '' : title).toLowerCase();
  const ddPlus = /(?:^|[^a-z0-9])dd\+/.test(low);

  const webLabels = { aac: 'AAC', opus: 'Opus', mp3: 'MP3', flac: 'FLAC', vorbis: 'Vorbis' };
  for (const name in webLabels) {
    if (Object.prototype.hasOwnProperty.call(webLabels, name) && stem(t, name)) return webLabels[name];
  }
  if (hasWord(t, 'truehd') || pair(t, 'true', 'hd')) return 'TrueHD';
  if (stem(t, 'dts') || anyWord(t, ['dtshd', 'dtsx', 'dtsma', 'dtses'])) return 'DTS';
  if (ddPlus || stem(t, 'ddp') || hasWord(t, 'eac3') || hasWord(t, 'atmos')
    || pair(t, 'eac', '3') || triple(t, 'e', 'ac', '3')
    || triple(t, 'dolby', 'digital', 'plus')) return 'DD+';
  if (stemNonEmpty(t, 'dd') || (releaseLike && hasWord(t, 'dd')) || hasWord(t, 'ac3')
    || pair(t, 'ac', '3') || pair(t, 'dolby', 'digital')) return 'DD';
  return 'Unknown';
}

/** 与 stem 同形，但要求词根后至少跟一位数字（`dd` 裸词不在此列，避免误匹配）。 */
function stemNonEmpty(tokens, name) {
  for (let i = 0; i < tokens.length; i++) {
    const w = tokens[i];
    if (w.length > name.length && w.slice(0, name.length) === name) {
      const rest = w.slice(name.length);
      let ok = true;
      for (let j = 0; j < rest.length; j++) {
        if (rest.charCodeAt(j) < 48 || rest.charCodeAt(j) > 57) { ok = false; break; }
      }
      if (ok) return true;
    }
  }
  return false;
}

/* ------------------------------------------------------------------
 * 7. Playability 五档
 * ------------------------------------------------------------------ */

function silentAudio(a) {
  return a === 'DD' || a === 'DD+' || a === 'TrueHD' || a === 'DTS';
}

/**
 * 可播放性（内置 webview 播放器视角，规则自定并钉死，供排序降级与理由使用）：
 *   - NeedsFullPlayer：legacy 容器（AVI/WMV/FLV/TS/MPG）或 XviD/DivX 编码；
 *   - Unlikely：标题点名 Dolby/DTS 系音频（webview 解不了，画面有声卡风险）；
 *   - Plays：MP4/WebM 容器 + 任意已知编码（H.265 在 MP4/WebM 里标 Likely）；
 *   - Likely：MKV 或未命名容器 + 已知编码；
 *   - Unknown：标题没说（绝不臆测）。
 */
function playabilityOf(analysis) {
  const container = analysis.container;
  const codec = analysis.codec;
  const audio = analysis.audio;
  if (isLegacyContainer(container) || codec === 'XviD') return 'NeedsFullPlayer';
  if (silentAudio(audio)) return 'Unlikely';
  if ((container === 'mp4' || container === 'webm') && codec === 'x265') return 'Likely';
  if (container === 'mp4' || container === 'webm') return 'Plays';
  if (codec === 'x265') return 'Unlikely';
  if (codec !== 'Unknown' || container === 'mkv') return 'Likely';
  return 'Unknown';
}

/* ------------------------------------------------------------------
 * 8. 假 4K 体积检测
 * ------------------------------------------------------------------ */

/** 声称 2160p 且体积已知（>0）且 < 600MiB → 疑似假 4K。体积未知（0/null）不判。 */
function isSuspectSize(resolution, sizeBytes) {
  if (resolution !== '2160p') return false;
  const n = Number(sizeBytes);
  if (!Number.isFinite(n) || n <= 0) return false;
  return n < MIN_UHD_BYTES;
}

/* ------------------------------------------------------------------
 * 9. ContentKind
 * ------------------------------------------------------------------ */

const AUDIO_ONLY_WORDS = Object.freeze([
  'mp3', 'flac', 'm4b', 'm4a', 'wav', 'alac', 'kbps', 'audiobook', 'audiobooks',
  'аудиокнига', 'аудиокниги',
]);
const EBOOK_WORDS = Object.freeze(['pdf', 'epub', 'mobi', 'djvu', 'azw3', 'chm', 'ebook', 'ebooks']);

function audioOnlyWords(t) {
  if (anyWord(t, AUDIO_ONLY_WORDS)) return true;
  if (pair(t, 'audio', 'book')) return true;
  for (let i = 0; i < t.length; i++) {
    const w = t[i];
    if (w.length > 4 && w.slice(-4) === 'kbps') {
      const head = w.slice(0, -4);
      let ok = head.length > 0;
      for (let j = 0; j < head.length; j++) {
        if (head.charCodeAt(j) < 48 || head.charCodeAt(j) > 57) { ok = false; break; }
      }
      if (ok) return true;
    }
  }
  return false;
}

function ebookWords(t) {
  return anyWord(t, EBOOK_WORDS) || pair(t, 'e', 'book');
}

/** 单个类别（Torznab id 或名称）→ ContentKind。 */
function categoryKindOf(cat) {
  if (cat == null) return 'Unknown';
  const s = String(cat).trim();
  if (!s) return 'Unknown';
  if (/^\d+$/.test(s)) {
    const k = Math.floor(Number(s) / 1000);
    if (k === 2 || k === 5) return 'Video';
    if (k === 3) return 'Audio';
    if (k === 1 || k === 4 || k === 7) return 'NotVideo';
    return 'Unknown';
  }
  const low = s.toLowerCase();
  const t = tokenize(s);
  // 先判非视频：游戏/软件/系统/镜像优先，避免 "Video Games" 被 video 误伤。
  if (anyWord(t, ['game', 'games', 'gaming', 'software', 'console', 'consoles',
    'app', 'apps', 'iso', 'emulator', 'rom', 'roms'])
    || /\b(?:pc|mac|linux|windows|android)\b/.test(low)) return 'NotVideo';
  // 有声书优先于书籍（"Audiobooks" / "Audio Book" 不得因 book 落 NotVideo）。
  if (/\baudiobooks?\b/.test(low) || /\baudio\s+book\b/.test(low)) return 'Audio';
  if (/\bbooks?\b|\bcomics?\b|\bebooks?\b/.test(low)) return 'NotVideo';
  if (/\bmovies?\b|\btv\b|\banime\b|\bvideos?\b|\bdocumentar(?:y|ies)\b|\bfilms?\b|\bseries\b/.test(low)) return 'Video';
  if (/\baudio\b|\bmusic\b|\bpodcasts?\b|\bflac\b|\bmp3\b|\blossless\b/.test(low)) return 'Audio';
  return 'Unknown';
}

function categoriesOf(item) {
  const out = [];
  const push = (v) => {
    if (v == null) return;
    if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) push(v[i]); }
    else out.push(v);
  };
  if (item && typeof item === 'object') {
    push(item.categories);
    push(item.category);
    push(item.cat);
  }
  return out;
}

/**
 * ContentKind：Video / Audio / NotVideo / Unknown。
 * 类别千位 2/5=视频、3=音频、1/4/7=非视频；类别缺失或不成依据时用名称词表补充；
 * 视频事实（分辨率/编码/来源/容器）优先于错误类别（"Course 1080p mp4" + Books 仍是 Video）。
 */
function contentKindOf(item, analysis) {
  const t = flatTokens(item && item.title);
  let catKind = 'Unknown';
  const cats = categoriesOf(item);
  for (let i = 0; i < cats.length; i++) {
    const k = categoryKindOf(cats[i]);
    if (k === 'Video') { catKind = 'Video'; break; }
    if (k !== 'Unknown' && catKind === 'Unknown') catKind = k;
  }

  const markers = analysis.resolution !== 'Unknown' || analysis.codec !== 'Unknown'
    || analysis.source !== 'Unknown';
  const unmarked = !markers && analysis.container === 'Unknown';

  if (unmarked && audioOnlyWords(t)) return 'Audio';
  if (unmarked && ebookWords(t)) return 'NotVideo';
  if (catKind === 'Video') return 'Video';
  if ((catKind === 'Audio' || catKind === 'NotVideo') && !markers) return catKind;
  if (markers || analysis.container !== 'Unknown') return 'Video';
  return 'Unknown';
}

/* ------------------------------------------------------------------
 * 10. 汇总入口
 * ------------------------------------------------------------------ */

/**
 * 解析标题（可选类别/体积），返回完整质量画像。输入可以是标题字符串，也可以是
 * 归一条目对象（{title, sizeBytes, categories/category}）。
 * @returns {{releaseLike:boolean, resolution:string, resolutionClass:string|null,
 *            hdr:boolean, dolbyVision:boolean, codec:string, source:string,
 *            container:string, audio:string, suspectSize:boolean,
 *            contentKind:string, playability:string}}
 */
function analyze(input, category, sizeBytes) {
  let title = '';
  let cats = null;
  let size = null;
  if (input && typeof input === 'object') {
    title = String(input.title == null ? '' : input.title);
    cats = categoriesOf(input);
    size = input.sizeBytes;
  } else {
    title = String(input == null ? '' : input);
  }
  if (category !== undefined) cats = [category];
  if (sizeBytes !== undefined) size = sizeBytes;

  const resolution = resolutionOf(title);
  let resolutionClass = null;
  try { resolutionClass = qualityCore.resolutionClassFromText(title); } catch (_) { resolutionClass = null; }
  const codec = codecOf(title);
  // release_like：分辨率/编码任一，或「年份 + 其它发行特征」。孤立年份不放行
  // （避免 "TS Eliot selected poems 1998" / "SCR blog 2024 recap" 误判 CAM）。
  const hasYear = flatTokens(title).some(isYearWord);
  const releaseLike = resolution !== 'Unknown' || codec !== 'Unknown'
    || (hasYear && hasReleaseFeature(title));
  const src = sourceOf(title, releaseLike);
  const container = containerOf(title);
  const audio = audioOf(title, releaseLike);
  const hints = hdrOf(title);
  const suspectSize = isSuspectSize(resolution, size);
  const analysis = {
    releaseLike: !!releaseLike,
    resolution,
    resolutionClass,
    hdr: hints.hdr,
    dolbyVision: hints.dolbyVision,
    codec,
    source: src,
    container,
    audio,
    suspectSize,
    contentKind: 'Unknown', // 先占位，下面填
    playability: 'Unknown',
  };
  analysis.contentKind = contentKindOf(
    { title: title, categories: cats }, analysis);
  analysis.playability = playabilityOf(analysis);
  return Object.freeze(analysis);
}

/* ------------------------------------------------------------------
 * 导出（冻结，避免外部写入破坏「同一输入多次调用结果一致」）
 * ------------------------------------------------------------------ */

module.exports = Object.freeze({
  MIN_UHD_BYTES,
  RESOLUTIONS,
  SOURCES,
  CONTAINERS,
  AUDIOS,
  CODECS,
  PLAYABILITY,
  CONTENT_KINDS,
  tokenize,
  flatTokens,
  isReleaseLike: function (title) {
    return analyze(title).releaseLike;
  },
  resolutionOf,
  codecOf,
  hdrOf,
  sourceOf: function (title, releaseLike) {
    return sourceOf(title, releaseLike === undefined ? analyze(title).releaseLike : releaseLike);
  },
  containerOf,
  audioOf: function (title, releaseLike) {
    return audioOf(title, releaseLike === undefined ? analyze(title).releaseLike : releaseLike);
  },
  playabilityOf,
  isSuspectSize,
  categoryKindOf,
  contentKindOf: function (item, analysis) {
    return contentKindOf(item, analysis || analyze(item));
  },
  analyze,
});
