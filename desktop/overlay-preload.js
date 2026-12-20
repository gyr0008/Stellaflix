const { contextBridge, ipcRenderer } = require('electron');

function bind(channel, callback) {
  if (typeof callback !== 'function') return () => {};
  const listener = (_event, payload) => callback(payload || {});
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

// 逐字填充比例：把播放位置 p 折算进单个词的比例区间 [p0,p1]。
// 边界统一夹在 [0,1]：行首未到为 0，行尾已过为 1，超出范围按端点处理。
function wordFillFraction(p0, p1, p) {
  let a = Number(p0);
  let b = Number(p1);
  let x = Number(p);
  if (!isFinite(a)) a = 0;
  if (!isFinite(b)) b = a;
  if (!isFinite(x)) x = 0;
  a = Math.max(0, Math.min(1, a));
  b = Math.max(a, Math.min(1, b));
  x = Math.max(0, Math.min(1, x));
  if (!(b > a)) return x >= b ? 1 : 0;
  return Math.max(0, Math.min(1, (x - a) / (b - a)));
}

// 码点下标 → UTF-16 码元偏移（代理对算 2 个码元）。
function codepointToUtf16(text, cpIndex) {
  let n = Number(cpIndex);
  if (!isFinite(n) || n <= 0) return 0;
  let offset = 0, cp = 0;
  for (let i = 0; i < text.length && cp < n; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xD800 && code <= 0xDBFF && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1);
      if (low >= 0xDC00 && low <= 0xDFFF) { offset += 2; i++; cp++; continue; }
    }
    offset += 1; cp++;
  }
  return offset;
}

// 规范化浮窗歌词行模型：只做形状与数值兜底，不改语义。
// c0/c1 的码点→UTF-16 折算由生产者统一负责；此处仅在切片无法还原逐字文本时
// 做一次性判定（先按码点重算，再 indexOf 兜底），已正确的下标原样保留，不二次换算。
function normalizeLyricsLine(line) {
  if (!line || typeof line !== 'object') return null;
  const safe = Object.assign({}, line);
  safe.text = String(safe.text == null ? '' : safe.text);
  safe.start = Math.max(0, Number(safe.start) || 0);
  safe.end = Math.max(safe.start, Number(safe.end) || safe.start);
  safe.duration = Math.max(0, Number(safe.duration) || (safe.end - safe.start));
  safe.index = Number(safe.index) || 0;
  safe.charCount = Math.max(1, Number(safe.charCount) || safe.text.length || 1);
  safe.translation = String(safe.translation || '');
  safe.wordsDegraded = safe.wordsDegraded === true;
  const rawWords = Array.isArray(safe.words) ? safe.words : [];
  const textLen = safe.text.length;
  safe.words = rawWords.map((w) => {
    w = w && typeof w === 'object' ? w : {};
    const wt = String(w.text == null ? '' : w.text);
    if (!wt) return null;
    let c0 = Math.floor(Number(w.c0));
    let c1 = Math.ceil(Number(w.c1));
    if (!isFinite(c0) || !isFinite(c1)) { c0 = -1; c1 = -1; }
    let u0 = -1, u1 = -1;
    const hasRaw = isFinite(c0) && isFinite(c1) && c1 > c0;
    if (hasRaw && safe.text.slice(c0, c1) === wt) {
      u0 = c0; u1 = c1;
    } else if (hasRaw) {
      const cp0 = codepointToUtf16(safe.text, Math.floor(c0));
      const cp1 = codepointToUtf16(safe.text, Math.ceil(c1));
      if (cp1 > cp0 && safe.text.slice(cp0, cp1) === wt) { u0 = cp0; u1 = cp1; }
    }
    if (u0 < 0 && wt) {
      const found = safe.text.indexOf(wt);
      if (found >= 0) { u0 = found; u1 = found + wt.length; }
    }
    c0 = Math.max(0, Math.min(textLen, isFinite(u0) ? u0 : 0));
    c1 = Math.max(c0, Math.min(textLen, isFinite(u1) ? u1 : c0));
    if (c1 <= c0) return null;
    let start = Number(w.start);
    if (!isFinite(start)) start = Number(w.t);
    if (!isFinite(start)) start = safe.start;
    start = Math.max(0, Math.min(safe.end, start));
    let duration = Number(w.duration);
    if (!isFinite(duration) || duration <= 0) duration = Number(w.d);
    if (!isFinite(duration) || duration < 0) duration = 0;
    duration = Math.max(0, Math.min(Math.max(0, safe.end - start), duration));
    return { text: wt, start, duration, c0, c1 };
  }).filter(Boolean);
  return safe;
}

contextBridge.exposeInMainWorld('desktopOverlay', {
  onLyricsState: (callback) => bind('stellaflix-desktop-lyrics-state', callback),
  onWallpaperState: (callback) => bind('stellaflix-wallpaper-state', callback),
  setLyricsDrag: (dragging) => ipcRenderer.invoke('stellaflix-desktop-lyrics-set-dragging', !!dragging),
  setLyricsPointerCapture: (active) => ipcRenderer.invoke('stellaflix-desktop-lyrics-set-pointer-capture', !!active),
  setLyricsHotBounds: (bounds) => ipcRenderer.invoke('stellaflix-desktop-lyrics-set-hot-bounds', bounds || {}),
  setLyricsLockState: (locked) => ipcRenderer.invoke('stellaflix-desktop-lyrics-set-lock-state', !!locked),
  moveLyricsBy: (dx, dy) => ipcRenderer.invoke('stellaflix-desktop-lyrics-move-by', Number(dx) || 0, Number(dy) || 0),
  closeLyrics: () => ipcRenderer.invoke('stellaflix-desktop-lyrics-set-enabled', false, {}),
  normalizeLyricsLine,
  wordFillFraction,
});
