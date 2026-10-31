'use strict';
/*
 * tests/folia-bridge-call-surface.test.js — Folia 桥 `call('name'` 消费面守卫（Task 5a 交付 2）。
 *
 * 存在理由：参照 public/folia-host.js 经 global[name] 动态调宿主符号。SPEC §8 的「28 缺失符号」只对本仓
 * 模块拼接层数了一遍，漏掉了**根脚本层**（public/js/agent-adapter.js / public/js/agent-music-tools.js）——
 * setPlayMode / createLocalPlaylist 因此漏网：本仓对它们只有「读」，唯一同名实现在 agent-music-tools.js
 * 的 IIFE 私有作用域里（:3 起整个文件被包，声明全部带缩进、不是 window 属性），桥一到 runtime 就 TypeError。
 *
 * 因此本守卫三件事缺一不可：
 *   ① 参照消费名**实数 44** 钉死（参照库将来加 case 时在这里变红，而不是在用户手里）；
 *   ② name → 声明处 **file:line 逐行回读**并按形状判定（只查「文件里有没有这个名字」会被下面两个陷阱击穿）；
 *   ③ 搜索面必须含根脚本层（表里的 agent-adapter.js 三条就是证据：clearLocalLibraryPassiveQueue /
 *      openLocalFolderImport / savePlaybackSession 都声明在那儿）。
 *
 * 两个实测陷阱（「守卫自检」用例逐条真读盘演示，分类器必须拒判）：
 *   陷阱1（读当声明）：agent-adapter.js:139 `if (typeof window.setPlayMode === 'function') {` ——
 *     子串 `window.setPlayMode` 命中，但 typeof + === 是**读**，不是赋值。
 *   陷阱2（IIFE 私有当全局）：agent-music-tools.js:711 `  function setPlayMode(input) {` ——
 *     `function setPlayMode(` 命中，但缩进 2 格（:3 的 installStellaflixAgentMusicTools IIFE 包体），不是全局声明；
 *     :1492 的 createLocalPlaylist 同理。全局函数声明必须**列 0**。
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

// 控制器实测口径：参照 public/folia-host.js 里 call('name' 的 distinct 名字个数。
const EXPECTED_CALL_NAMES = 44;

const SHIMS = 'public/js/modules/12-folia/00-folia-host-shims.js';

// name → [声明文件（仓内相对路径）, 1 基行号]。
// 行号是对「该名字此刻真的能在 runtime 以 window.<name> 解析」的钉扎：文件被改动导致行漂移时，
// 用例 1 会点名并要求重读磁盘更新本表——这是特性不是脆弱：适配层每一次搬家都必须在守卫面前重新登记。
const DECLARATIONS = {
  // —— 12-folia/00-folia-host-shims.js（SPEC §8 适配层 + Task 5a 消费面补洞两个）——
  suspendMainRenderLoop: [SHIMS, 726],
  resumeMainRenderLoop: [SHIMS, 727],
  setUiLanguage: [SHIMS, 728],
  cloneSongList: [SHIMS, 731],
  markQueueContentChanged: [SHIMS, 732],
  schedulePlaybackProgressUi: [SHIMS, 733],
  selectLocalPlaybackPlaylistSource: [SHIMS, 734],
  setLocalPlaybackPlaylistSelection: [SHIMS, 735],
  refreshLocalPlaylistSurfaces: [SHIMS, 736],
  backupPersistentUiState: [SHIMS, 737],
  readLocalPlaylists: [SHIMS, 739],
  writeLocalPlaylists: [SHIMS, 740],
  localPlaylistById: [SHIMS, 741],
  localPlaylistSongs: [SHIMS, 742],
  renameLocalPlaylist: [SHIMS, 743],
  deleteLocalPlaylist: [SHIMS, 744],
  getLocalPlaylistSongLookup: [SHIMS, 745],
  setPlayMode: [SHIMS, 756],                 // Task 5a 新增（此前本仓只有 agent-adapter.js:139 的读）
  createLocalPlaylist: [SHIMS, 757],         // Task 5a 新增（此前本仓只有 agent-music-tools.js:1492 的 IIFE 私有）
  // —— 模块拼接层的既有全局（列 0 function / async function）——
  cloneSong: ['public/js/modules/05-playback/06-track-detail-lyrics-actions.js', 1731],
  toggleLikeSong: ['public/js/modules/05-playback/06-track-detail-lyrics-actions.js', 1426],
  updateLikeButtons: ['public/js/modules/05-playback/06-track-detail-lyrics-actions.js', 1310],
  nextTrack: ['public/js/modules/05-playback/14-player-controls.js', 628],
  prevTrack: ['public/js/modules/05-playback/14-player-controls.js', 652],
  togglePlay: ['public/js/modules/05-playback/14-player-controls.js', 539],
  playQueueAt: ['public/js/modules/05-playback/13-playback-start-audio.js', 932],
  setVolume: ['public/js/modules/05-playback/08-audio-graph-controls.js', 605],
  getSpecialLikedSongs: ['public/js/modules/05-playback/21-local-special-liked.js', 125],
  isSpecialLikedSong: ['public/js/modules/05-playback/21-local-special-liked.js', 118],
  readSpecialLikedSongRefs: ['public/js/modules/05-playback/21-local-special-liked.js', 71],
  writeSpecialLikedSongRefs: ['public/js/modules/05-playback/21-local-special-liked.js', 80],
  specialLikedSongKey: ['public/js/modules/05-playback/21-local-special-liked.js', 32],
  specialLikedSongRef: ['public/js/modules/05-playback/21-local-special-liked.js', 43],
  syncLocalLibraryDbFavorite: ['public/js/modules/05-playback/21-local-special-liked.js', 210],
  songCoverSrc: ['public/js/modules/05-playback/01-cover-custom-map.js', 242],
  getPlaybackDurationSeconds: ['public/js/modules/06-lyrics/04-progress-seek.js', 141],
  getPlaybackCurrentSeconds: ['public/js/modules/06-lyrics/04-progress-seek.js', 145],
  playbackDurationFromSong: ['public/js/modules/06-lyrics/04-progress-seek.js', 137],
  safeShelfRebuild: ['public/js/modules/04-shelf/02-rebuild-panel-sync.js', 1],
  safeRenderQueuePanel: ['public/js/modules/04-shelf/02-rebuild-panel-sync.js', 44],
  syncBeatMapPlaybackCursor: ['public/js/modules/03-beat/04-beat-map-runtime.js', 35],
  // —— 根脚本层（SPEC §8 漏计的那一层；agent-music-tools.js 按陷阱2规则整层无效，故无表项）——
  clearLocalLibraryPassiveQueue: ['public/js/agent-adapter.js', 368],
  openLocalFolderImport: ['public/js/agent-adapter.js', 255],
  savePlaybackSession: ['public/js/agent-adapter.js', 422],
};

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

function extractCallNames(refSource) {
  const found = new Set();
  const re = /call\('([A-Za-z0-9_]+)'/g;
  let m;
  while ((m = re.exec(refSource)) !== null) found.add(m[1]);
  return found;
}

/* ------------------------------------------------------------------- 用例 */

test('消费面守卫：参照 call(\'name\' 实数 44 且与本仓 name→声明处表逐一对齐（每行回磁盘重读形状判定）', (t) => {
  if (!fs.existsSync(REF_PATH)) {
    t.skip(`参照库文件不在本机（试过的路径：${REF_PATH}）。参照产品不随本仓分发，这是诚实的缺失而非移植坏了；`
      + `要跑这条请设环境变量 ${REF_ENV_VAR}=<Mineradio-2.5.1>/public/folia-host.js。`
      + `「守卫自检」与「表自洽」两条不依赖参照文件，始终真跑。`);
    return;
  }
  const refNames = extractCallNames(fs.readFileSync(REF_PATH, 'utf8'));
  assert.equal(refNames.size, EXPECTED_CALL_NAMES,
    `参照 folia-host.js 的 call('name' distinct 数不再是 ${EXPECTED_CALL_NAMES}（实测 ${refNames.size}）——`
    + '参照库命令面变了，本表与 SPEC §8 缺口清单都要重数一遍，不许默默放行');

  const tableNames = new Set(Object.keys(DECLARATIONS));
  const missing = [...refNames].filter((n) => !tableNames.has(n));
  const extra = [...tableNames].filter((n) => !refNames.has(n));
  assert.deepEqual(missing, [], '参照消费名没有登记进 name→声明处表（新名字必须在真实声明处钉 file:line）');
  assert.deepEqual(extra, [], '表里钉着参照库已不再消费的旧名字');

  const unresolvable = [];
  for (const name of refNames) {
    const [file, line] = DECLARATIONS[name];
    const text = readRepoLine(file, line);
    if (!isGlobalDeclaration(text, name)) {
      unresolvable.push(`${name} —— ${file}:${line} 实测内容「${String(text).trim()}」不是 window.${name} 的全局声明`);
    }
  }
  assert.deepEqual(unresolvable, [],
    `消费面存在无法以 window.<name> 解析的名字（Task 5a 前正是 setPlayMode/createLocalPlaylist 两个）`);
});

test('表自洽：44 个登记名恰好覆盖参照清单口径（不读参照文件；行漂移必须点名到具体名字）', () => {
  const names = Object.keys(DECLARATIONS);
  assert.equal(names.length, EXPECTED_CALL_NAMES, 'name→声明处表必须恰好 44 项');
  // 每一项都必须真实回读命中（这一条不依赖参照库，任何机器都得绿）。
  const stale = [];
  for (const name of names) {
    const [file, line] = DECLARATIONS[name];
    const text = readRepoLine(file, line);
    if (!isGlobalDeclaration(text, name)) stale.push(`${name} → ${file}:${line}「${String(text).trim()}」`);
  }
  assert.deepEqual(stale, [], '钉扎行已与磁盘不符（适配层搬家后要同步更新表行号，不是改判定规则）');
});

test('守卫自检：两个真实陷阱行必须被分类器拒判，正向样本必须放行（逐条真读盘）', () => {
  const adapter139 = readRepoLine('public/js/agent-adapter.js', 139);
  assert.ok(adapter139.includes('typeof window.setPlayMode') && /===/.test(adapter139),
    '前置：agent-adapter.js:139 必须是那句 typeof 读（参照库变更请连同本用例一起重裁）');
  assert.equal(isGlobalDeclaration(adapter139, 'setPlayMode'), false,
    '陷阱1：typeof window.X === ... 是读，子串检查会把「window.X =」的误匹配放进表——分类器必须拒');

  const tools711 = readRepoLine('public/js/agent-music-tools.js', 711);
  assert.ok(/^\s+function setPlayMode\(/.test(tools711), '前置：agent-music-tools.js:711 是 IIFE 私有 setPlayMode');
  assert.equal(isGlobalDeclaration(tools711, 'setPlayMode'), false,
    '陷阱2：文件被 :3 的 installStellaflixAgentMusicTools IIFE 包体，缩进 function 不是全局——列 0 规则必须拒');

  const tools1492 = readRepoLine('public/js/agent-music-tools.js', 1492);
  assert.ok(/^\s+function createLocalPlaylist\(/.test(tools1492), '前置：agent-music-tools.js:1492 是 IIFE 私有 createLocalPlaylist');
  assert.equal(isGlobalDeclaration(tools1492, 'createLocalPlaylist'), false, '陷阱2 对第二个漏网名同样成立');

  // 正向样本：列 0 函数 / 列 0 async 函数 / 带缩进的 window 赋值，三种合法形状都要放行。
  assert.equal(isGlobalDeclaration(readRepoLine('public/js/modules/05-playback/14-player-controls.js', 628), 'nextTrack'), true);
  assert.equal(isGlobalDeclaration(readRepoLine('public/js/modules/05-playback/13-playback-start-audio.js', 932), 'playQueueAt'), true);
  assert.equal(isGlobalDeclaration(readRepoLine('public/js/agent-adapter.js', 422), 'savePlaybackSession'), true);
});
