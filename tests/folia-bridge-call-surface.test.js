'use strict';
/*
 * tests/folia-bridge-call-surface.test.js — Folia 桥 `call('name'` 消费面守卫（Task 5a 交付 2；Task 5b 改判）。
 *
 * 存在理由：参照 public/folia-host.js 经 global[name] 动态调宿主符号。SPEC §8 的「28 缺失符号」只对本仓
 * 模块拼接层数了一遍，漏掉了**根脚本层**（public/js/agent-adapter.js / public/js/agent-music-tools.js）——
 * setPlayMode / createLocalPlaylist 因此漏网：本仓对它们只有「读」，唯一同名实现在 agent-music-tools.js
 * 的 IIFE 私有作用域里（:3 起整个文件被包，声明全部带缩进、不是 window 属性），桥一到 runtime 就 TypeError。
 *
 * Task 5b 两处改判：
 *   (A) 消费面**真名 46，不是 44**。folia-host.js:722 是
 *       `source.forEach(function (entry) { if (call(method === 'addToPlaylist' ? 'addSongToLocalPlaylist'
 *        : 'removeSongFromLocalPlaylist', params.playlistId, entry)) count++; });`
 *     第一实参是个三元，「`call(` 后紧跟字符串字面量」的老扫法整条漏掉 **两个** 名字：
 *     addSongToLocalPlaylist / removeSongFromLocalPlaylist。新扫法读**每个 call 的第一实参全表达式**、
 *     收集其中所有字符串字面量，只剔除「紧跟比较符（=== / !== / == / !=）右侧」的模式串
 *     （addToPlaylist 是 `method === 'addToPlaylist'` 的被比较值，不是宿主符号），
 *     并只认真正的裸 `call(`（排除 `Array.prototype.forEach.call(` 这类原生 `.call(`——其巨大实参括号里
 *     混进来的 'INPUT'/'file' 是 DOM 判定串，不是消费名）。守卫**自己发现**动态名，不依赖人手列。
 *   (B) 适配层 19→21 名**去行锚**。Task 5a 把 19 个符号钉到 00-folia-host-shims.js 的行号，
 *       任何后续插入都会撞表（Task 5b/5c/5d/6 都要往里加），故把它们改成**名字锚**：
 *       只要该文件里存在一个「全局可见声明形状」（window.X = 赋值 或 列 0 function X(）即算命中。
 *       仍保留**别家模块**（agent-adapter.js / 各 modules/05-playback 等）的精确 file:line 钉扎——
 *       那不是我方会随手插拔的文件，行漂移不是本特性关注点。
 *
 * 两个实测陷阱（Task 5a 规格点明，Task 5b 保持，分类器必须继续拒判；
 *   具体行号在 2026-11-08 并入 main 后已按磁盘重钉，见下方「守卫自检」）：
 *   陷阱1（读当声明）：agent-adapter.js 里的 `if (typeof window.setPlayMode === 'function') {` ——
 *     子串 `window.setPlayMode` 命中，但 typeof + === 是**读**，不是赋值。
 *   陷阱2（IIFE 私有当全局）：agent-music-tools.js 里缩进的 `  function setPlayMode(input) {` ——
 *     `function setPlayMode(` 命中，但缩进 2 格（文件开头的 installStellaflixAgentMusicTools
 *     IIFE 包体），不是全局声明；createLocalPlaylist 同理。全局函数声明必须**列 0**。
 *
 * 参照文件路径：环境变量 FOLIA_REF_HOST_JS 优先，缺省
 *   C:/Users/Administrator/Desktop/Mineradio-2.5.1/public/folia-host.js
 * 参照产品不随本仓分发：路径不在本机时依赖参照的用例 t.skip() 并打印原因
 * （同 tests/folia-host-port-fidelity.test.js:311-316 的既定做法）。守卫自检/表自洽用例不读参照文件，始终真跑。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const REF_ENV_VAR = 'FOLIA_REF_HOST_JS';
const REF_DEFAULT = 'C:/Users/Administrator/Desktop/Mineradio-2.5.1/public/folia-host.js';
const REF_PATH = process.env[REF_ENV_VAR] || REF_DEFAULT;

// 控制器实测口径：参照 public/folia-host.js 消费面**真名 46**（Task 5b 补上三元漏掉的两个）。
const EXPECTED_CALL_NAMES = 46;

const SHIMS = 'public/js/modules/12-folia/00-folia-host-shims.js';

// Task 5b 去行锚：适配层（00-folia-host-shims.js）里我方会持续插入的符号，只按「名字 + 全局可见声明形状」钉，
// 不钉行号——否则 Task 5c/5d/6 每次往挂载块加一个 window.X = 就撞表。锚定判定见 declaresInFile。
const SHIMS_ANCHORED = [
  'suspendMainRenderLoop', 'resumeMainRenderLoop', 'setUiLanguage', 'cloneSongList',
  'markQueueContentChanged', 'schedulePlaybackProgressUi', 'selectLocalPlaybackPlaylistSource',
  'setLocalPlaybackPlaylistSelection', 'refreshLocalPlaylistSurfaces', 'backupPersistentUiState',
  'readLocalPlaylists', 'writeLocalPlaylists', 'localPlaylistById', 'localPlaylistSongs',
  'renameLocalPlaylist', 'deleteLocalPlaylist', 'getLocalPlaylistSongLookup',
  'setPlayMode',                          // Task 5a 新增（此前本仓只有 agent-adapter.js 里的 typeof 读）
  'createLocalPlaylist',                  // Task 5a 新增（此前本仓只有 agent-music-tools.js 的 IIFE 私有）
  'addSongToLocalPlaylist',               // Task 5b 新增（三元消费名；参照 app.js:22208 (id, song)）
  'removeSongFromLocalPlaylist',          // Task 5b 新增（三元消费名；参照 app.js:22218 (id, song)）
];

// 别家模块（非适配层）里的既有全局声明：精确 file:line 钉扎。
// 2026-11-08 Folia 并入 main 后按合并副本磁盘逐项重钉：main 侧 50 个提交让 9 处行号漂移
// （06-track-detail-lyrics-actions.js 1731→1354 等）。重钉由脚本真回磁盘求「全局声明形状」
// 所在行得到，25 个名字全部命中，未删改任何产品代码 —— 是行漂移，不是桥接符号丢失。
// 二次合流（main 9cf4201：入库 23-backup-restore、改写 21-local-special-liked）再重钉
// syncLocalLibraryDbFavorite 210→217；其余 24 项与三个陷阱行（116/707/1490）复核未变。
// 注：行号锚属既有测试设计，main 每次改动这些文件都需同步重钉；若后续频繁漂移，
// 宜按项目「断言是什么、不断言第几个」的铁律改为文件内名字锚，本轮合并暂不做此重构。
// FF 合入 main 后按主仓工作区（含另一工作线 100 项未提交改动）再重钉两处：
// playQueueAt 1369→1349（本地删掉 20 行歌词按需加载块）、songCoverSrc 241→318
// （本地插入「封面跨源借图」段）；陷阱行 116/707/1490、savePlaybackSession 399 未变。
// 2026-11-14 另一工作线再动这两个文件，按磁盘逐项回读重钉：
// playQueueAt 1349→1354（声明是列 0 `async function playQueueAt(idx, opts)`，1334 那行是 typeof 读）、
// songCoverSrc 318→346（声明是列 0 `function songCoverSrc(song, size)`，318 已是「封面延迟」注释）；
// 陷阱行 116/707/1490 与 savePlaybackSession 399 复核未变。
// 2026-11-15 该工作线继续改 01-cover-custom-map.js（09:55），songCoverSrc 346→408 再重钉。
// 2026-11-25 LX_COVER_PIC_EMPTY_SOURCES 声明从段首迁到 maybeFetchLxCover 之前，songCoverSrc 408→409 再重钉。
const PINNED = {
  // —— 模块拼接层的既有全局（列 0 function / async function）——
  cloneSong: ['public/js/modules/05-playback/06-track-detail-lyrics-actions.js', 1354],
  toggleLikeSong: ['public/js/modules/05-playback/06-track-detail-lyrics-actions.js', 1246],
  updateLikeButtons: ['public/js/modules/05-playback/06-track-detail-lyrics-actions.js', 1165],
  nextTrack: ['public/js/modules/05-playback/14-player-controls.js', 628],
  prevTrack: ['public/js/modules/05-playback/14-player-controls.js', 652],
  togglePlay: ['public/js/modules/05-playback/14-player-controls.js', 539],
  playQueueAt: ['public/js/modules/05-playback/13-playback-start-audio.js', 1354],
  setVolume: ['public/js/modules/05-playback/08-audio-graph-controls.js', 612],
  getSpecialLikedSongs: ['public/js/modules/05-playback/21-local-special-liked.js', 125],
  isSpecialLikedSong: ['public/js/modules/05-playback/21-local-special-liked.js', 118],
  readSpecialLikedSongRefs: ['public/js/modules/05-playback/21-local-special-liked.js', 71],
  writeSpecialLikedSongRefs: ['public/js/modules/05-playback/21-local-special-liked.js', 80],
  specialLikedSongKey: ['public/js/modules/05-playback/21-local-special-liked.js', 32],
  specialLikedSongRef: ['public/js/modules/05-playback/21-local-special-liked.js', 43],
  syncLocalLibraryDbFavorite: ['public/js/modules/05-playback/21-local-special-liked.js', 217],
  songCoverSrc: ['public/js/modules/05-playback/01-cover-custom-map.js', 409],
  getPlaybackDurationSeconds: ['public/js/modules/06-lyrics/04-progress-seek.js', 141],
  getPlaybackCurrentSeconds: ['public/js/modules/06-lyrics/04-progress-seek.js', 145],
  playbackDurationFromSong: ['public/js/modules/06-lyrics/04-progress-seek.js', 137],
  safeShelfRebuild: ['public/js/modules/04-shelf/02-rebuild-panel-sync.js', 1],
  safeRenderQueuePanel: ['public/js/modules/04-shelf/02-rebuild-panel-sync.js', 44],
  syncBeatMapPlaybackCursor: ['public/js/modules/03-beat/04-beat-map-runtime.js', 35],
  // —— 根脚本层（SPEC §8 漏计的那一层；agent-music-tools.js 按陷阱2规则整层无效，故无表项）——
  clearLocalLibraryPassiveQueue: ['public/js/agent-adapter.js', 345],
  openLocalFolderImport: ['public/js/agent-adapter.js', 232],
  // 399 是主声明 window.savePlaybackSession = function；438 是 || 兜底，不钉后者。
  savePlaybackSession: ['public/js/agent-adapter.js', 399],
};

// 完整 name→声明处表 = 适配层（名字锚）∪ 别家模块（行锚）。
const DECLARATIONS = {};
for (const name of SHIMS_ANCHORED) DECLARATIONS[name] = { file: SHIMS, anchored: true };
for (const name of Object.keys(PINNED)) DECLARATIONS[name] = { file: PINNED[name][0], line: PINNED[name][1] };

/* ---------------------------------------------------------------- 分类器 */

// 「这一行是不是 window.<name> 的全局声明」的形状判定（陷阱1/陷阱2 都在这层拒绝）：
//   · typeof 探询行、含比较符（=== / !== / == / !=）的行 → 读，不是声明（陷阱1）。
//   · `function NAME(` / `async function NAME(` 必须**列 0**——缩进即 IIFE 私有（陷阱2）。
//   · `window.NAME = `（右邻非比较符）允许缩进（agent-adapter/shims 的挂载行本就带缩进）。
function isGlobalDeclaration(lineText, name) {
  if (typeof lineText !== 'string') return false;
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (/\btypeof\b/.test(lineText)) return false;
  if (/(===|!==|==|!=)/.test(lineText)) return false;
  if (new RegExp('^(?:async[ ]+)?function[ ]+' + esc + '[ ]*\\(').test(lineText)) return true;
  if (new RegExp('^\\s*window\\.' + esc + '\\s*=(?!=)').test(lineText)) return true;
  return false;
}

function readRepoLine(relFile, lineNo) {
  const abs = path.join(ROOT, relFile);
  const lines = fs.readFileSync(abs, 'utf8').split(/\r?\n/);
  if (!Number.isInteger(lineNo) || lineNo < 1 || lineNo > lines.length) {
    return '<' + relFile + ' 只有 ' + lines.length + ' 行，表却钉到 L' + lineNo + '>';
  }
  return lines[lineNo - 1];
}

// 名字锚判定：全文件里只要有**任意一行**构成该名的全局可见声明（window.X = 赋值 或 列 0 function X(），
// 就算在适配层钉扎成功。不钉行号——适配层挂载块的插入/换行不再撞表。
function declaresInFile(relFile, name) {
  const lines = fs.readFileSync(path.join(ROOT, relFile), 'utf8').split(/\r?\n/);
  return lines.some((lineText) => isGlobalDeclaration(lineText, name));
}

// 统一解析器：行锚名精确回读钉扎行；名字锚名要求文件里存在全局声明形状。
function resolvesName(name) {
  const decl = DECLARATIONS[name];
  if (!decl) return { ok: false, why: name + ' 未登记进 name→声明处表' };
  if (decl.anchored) {
    return declaresInFile(decl.file, name)
      ? { ok: true }
      : { ok: false, why: `${name} —— ${decl.file}（名字锚）里找不到 window.${name} = 赋值或列 0 function ${name}(` };
  }
  const text = readRepoLine(decl.file, decl.line);
  return isGlobalDeclaration(text, name)
    ? { ok: true }
    : { ok: false, why: `${name} —— ${decl.file}:${decl.line} 实测内容「${String(text).trim()}」不是 window.${name} 的全局声明` };
}

// Task 5b 新扫法：读每个**裸** `call(` 的第一实参全表达式，收集其中所有字符串字面量，
// 剔除紧跟比较符右侧者（模式/接口串，如 method === 'addToPlaylist'）。`.call(` 是原生 Function.prototype.call，
// 其括号实参里的 'INPUT'/'file' 之类 DOM 串不是消费名，故只认前面非 `.`/非单词字符的裸 call。
function extractCallNames(refSource) {
  const found = new Set();
  const reCall = /(?:^|[^.A-Za-z0-9_])call\(/g;
  let c;
  while ((c = reCall.exec(refSource)) !== null) {
    const start = c.index + c[0].length;
    let i = start;
    let depth = 1;
    let buf = '';
    while (i < refSource.length && depth > 0) {
      const ch = refSource[i];
      if (ch === '(') depth++;
      else if (ch === ')') { depth--; if (depth === 0) break; }
      buf += ch;
      i++;
    }
    // 第一实参 = 到第一个「顶层逗号」为止（括号/方括号/花括号内逗号不算分隔）。
    let d = 0;
    let firstArg = '';
    for (let q = 0; q < buf.length; q++) {
      const ch = buf[q];
      if (ch === '(' || ch === '[' || ch === '{') d++;
      else if (ch === ')' || ch === ']' || ch === '}') d--;
      if (ch === ',' && d === 0) break;
      firstArg += ch;
    }
    // 收集字面量，但跳过「比较符右侧」那一个（模式串）：前导捕获组非空即剔除。
    const reLit = /(===|!==|==|!=)?\s*'([A-Za-z0-9_]+)'/g;
    let s;
    while ((s = reLit.exec(firstArg)) !== null) {
      if (s[1]) continue;
      found.add(s[2]);
    }
  }
  return found;
}

/* ------------------------------------------------------------------- 用例 */

test('消费面守卫：参照 call(…) 第一实参动态名实数 46（含三元漏网两个）且逐一对齐声明处表', (t) => {
  if (!fs.existsSync(REF_PATH)) {
    t.skip(`参照库文件不在本机（试过的路径：${REF_PATH}）。参照产品不随本仓分发，这是诚实的缺失而非移植坏了；`
      + `要跑这条请设环境变量 ${REF_ENV_VAR}=<Mineradio-2.5.1>/public/folia-host.js。`
      + `「守卫自检」与「表自洽」两条不依赖参照文件，始终真跑。`);
    return;
  }
  const refNames = extractCallNames(fs.readFileSync(REF_PATH, 'utf8'));
  assert.equal(refNames.size, EXPECTED_CALL_NAMES,
    `参照 folia-host.js 的动态消费名实数不再是 ${EXPECTED_CALL_NAMES}（实测 ${refNames.size}）——`
    + '参照库命令面变了，本表与 SPEC §8 缺口清单都要重数一遍，不许默默放行');
  // 三元漏网的两个必须真被新扫法抓到（老「call(' + 字面量」扫法整条看不见它们）——这是本条的存在理由。
  assert.ok(refNames.has('addSongToLocalPlaylist'), '新扫法必须抓到三元 true 支 addSongToLocalPlaylist');
  assert.ok(refNames.has('removeSongFromLocalPlaylist'), '新扫法必须抓到三元 false 支 removeSongFromLocalPlaylist');
  // 反向陷阱：method === 'addToPlaylist' 的被比较串必须被剔出消费名（否则是接口串当符号）。
  assert.ok(!refNames.has('addToPlaylist'), "模式串 'addToPlaylist' 是比较右侧的模式串，不得进消费名");
  assert.ok(!refNames.has('INPUT') && !refNames.has('file'),
    "原生 Array.prototype.forEach.call( 括号里的 DOM 判定串（'INPUT'/'file'）不得混进消费名");

  const tableNames = new Set(Object.keys(DECLARATIONS));
  const missing = [...refNames].filter((n) => !tableNames.has(n));
  const extra = [...tableNames].filter((n) => !refNames.has(n));
  assert.deepEqual(missing, [], '参照消费名没有登记进 name→声明处表（新名字必须在真实声明处钉 file:line 或适配层名字锚）');
  assert.deepEqual(extra, [], '表里钉着参照库已不再消费的旧名字');

  const unresolvable = [];
  for (const name of refNames) {
    const r = resolvesName(name);
    if (!r.ok) unresolvable.push(r.why);
  }
  assert.deepEqual(unresolvable, [],
    '消费面存在无法以 window.<name> 解析的名字（Task 5b 前正是 addSongToLocalPlaylist/removeSongFromLocalPlaylist 两个）');
});

test('表自洽：46 个登记名 = 适配层 21 名字锚 + 别家模块 25 行锚（不读参照文件；每锚真回磁盘）', () => {
  const names = Object.keys(DECLARATIONS);
  assert.equal(names.length, EXPECTED_CALL_NAMES, 'name→声明处表必须恰好 46 项');
  assert.equal(SHIMS_ANCHORED.length, 21, '适配层名字锚应为 21（Task 5a 19 + Task 5b 补 add/removeSongToLocalPlaylist 2）');
  assert.equal(Object.keys(PINNED).length, 25, '别家模块行锚应为 25');
  // 每一项都必须真实回读命中（这一条不依赖参照库，任何机器都得绿）。
  const stale = [];
  for (const name of names) {
    const r = resolvesName(name);
    if (!r.ok) stale.push(r.why);
  }
  assert.deepEqual(stale, [], '钉扎与磁盘不符（适配层搬家/挂载块插入不影响名字锚；别家模块行漂移才需更新 PINNED 行号）');
});

test('守卫自检：两个真实陷阱行必须被分类器拒判，正向样本必须放行（逐条真读盘）', () => {
  // 行号 116 / 707 / 1490 为 2026-11-08 并入 main 后按合并副本磁盘重钉（原 139 / 711 / 1492）。
  const adapterProbe = readRepoLine('public/js/agent-adapter.js', 116);
  assert.ok(adapterProbe.includes('typeof window.setPlayMode') && /===/.test(adapterProbe),
    '前置：agent-adapter.js:116 必须是那句 typeof 读（参照库变更请连同本用例一起重裁）');
  assert.equal(isGlobalDeclaration(adapterProbe, 'setPlayMode'), false,
    '陷阱1：typeof window.X === ... 是读，子串检查会把「window.X =」的误匹配放进表——分类器必须拒');

  const toolsProbe = readRepoLine('public/js/agent-music-tools.js', 707);
  assert.ok(/^\s+function setPlayMode\(/.test(toolsProbe), '前置：agent-music-tools.js:707 是 IIFE 私有 setPlayMode');
  assert.equal(isGlobalDeclaration(toolsProbe, 'setPlayMode'), false,
    '陷阱2：文件开头 installStellaflixAgentMusicTools IIFE 包体，缩进 function 不是全局——列 0 规则必须拒');

  const toolsProbe2 = readRepoLine('public/js/agent-music-tools.js', 1490);
  assert.ok(/^\s+function createLocalPlaylist\(/.test(toolsProbe2), '前置：agent-music-tools.js:1490 是 IIFE 私有 createLocalPlaylist');
  assert.equal(isGlobalDeclaration(toolsProbe2, 'createLocalPlaylist'), false, '陷阱2 对第二个漏网名同样成立');

  // 陷阱对 Task 5b 两个新名也成立：agent-music-tools.js 里的同名 IIFE 私有实现不得被名字锚误当全局。
  // （声明处只在 00-folia-host-shims.js；此处证明「缩进 function」即使扫到也被分类器拒。）
  assert.equal(declaresInFile('public/js/agent-music-tools.js', 'createLocalPlaylist'), false,
    'agent-music-tools.js 整文件 IIFE 包体：即便有 function createLocalPlaylist( 也非列 0，名字锚必须判 false');

  // 正向样本：列 0 函数 / 列 0 async 函数 / 带缩进的 window 赋值，三种合法形状都要放行。
  assert.equal(isGlobalDeclaration(readRepoLine('public/js/modules/05-playback/14-player-controls.js', 628), 'nextTrack'), true);
  assert.equal(isGlobalDeclaration(readRepoLine('public/js/modules/05-playback/13-playback-start-audio.js', 1354), 'playQueueAt'), true);
  assert.equal(isGlobalDeclaration(readRepoLine('public/js/agent-adapter.js', 399), 'savePlaybackSession'), true);
});
