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

// 规范化浮窗歌词行模型：只做形状与数值兜底，不改语义。
// 关键是 c0/c1 统一折算为 UTF-16 码元偏移（旁挂解析可能给码点下标），
// 消费方（舞台/浮窗）按字符串切片使用，口径必须一致。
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
  let cursor = 0;
  safe.words = rawWords.map((w) => {
    w = w && typeof w === 'object' ? w : {};
    const wt = String(w.text == null ? '' : w.text);
    if (!wt) return null;
    let c0 = Math.floor(Number(w.c0));
    let c1 = Math.ceil(Number(w.c1));
    if (!isFinite(c0) || !isFinite(c1)) { c0 = -1; c1 = -1; }
    const found = safe.text.indexOf(wt, Math.max(0, Math.min(cursor, textLen)));
    if (found >= 0) {
      c0 = found;
      c1 = found + wt.length;
      cursor = c1;
    }
    c0 = Math.max(0, Math.min(textLen, isFinite(c0) ? c0 : 0));
    c1 = Math.max(c0, Math.min(textLen, isFinite(c1) ? c1 : c0));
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
