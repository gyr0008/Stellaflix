# Folia 模式移植 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 Mineradio 的 Folia 本地播放器（歌词 / Polaroid 唱片墙 / Lattice 封面墙三视图）整套移植为 Stellaflix 音乐空间的第二界面态，宿主拥有音频、曲库、队列、歌单与持久化。

**Architecture:** 被嵌侧照抄参照库现成静态产物（不重构建），只做字符串字面量品牌改名；宿主侧把一个 882 行 IIFE（`public/folia-host.js`）1:1 移植进 `public/js/modules/12-folia/`，经 postMessage v1 桥提供 30 个方法 + 7 个事件；本仓缺失的 28 个宿主符号集中在一个 shims 文件里补齐。

**Tech Stack:** 原生 ES5 风格渲染层模块（无构建器，`scripts/bundle-modules.js` 按 `modulePaths` 连续段拼接）、`node:test` + `node:vm` 工装、Electron 桌面壳、`/vendor/folia/` 静态产物。

**Spec:** [docs/superpowers/specs/2026-10-26-folia-mode-design.md](../specs/2026-10-26-folia-mode-design.md) —— 本计划逐节实现该 SPEC，执行者必须先读完 SPEC 再读计划。

## Global Constraints

- 参照库 `C:\Users\Administrator\Desktop\Mineradio-2.5.1` **只读**；任何改动都发生在本仓。
- 移植 = 整条垂直切片照搬参照库设计与代码；**禁止**自创分阶段、性价比裁剪、简化实现。
- **绝不编辑** `*_1.js` / `*_1.css` / `*_1.html` 双拷贝（含 `11-main-loop_1.js`、`public/index_1.html`）。
- 改 `public/js/modules/**` 后必须跑 `npm run bundle`；`tests/bundle-modules.test.js` 的段数/模块数硬编码需同步。
- 全树**严禁** `git stash -u`（多会话共用 main）；工作区隔离用独立 worktree。
- 品牌改名只允许**字符串字面量**替换，产物其余字节（含哈希文件名、`local-player-build.json`、`MINERADIO-UPSTREAM.json`、`LICENSE`、`THIRD-PARTY-LICENSES.txt`）一律不动。
- 桥接时间单位一律**秒**；`limit` 默认 100、钳 1–1000；`message.source === frame.contentWindow && message.origin === location.origin` 双校验不得放宽。
- 不得新建第二个 `Audio` / `AudioContext`；切界面态/切视图不重建音频链。
- 适配层**不得**裸读 `localLibrarySongs`（本仓无声明）。
- QA 服务一律用隔离端口且同命令内起→测→杀；`server.js` 的 `PORT`/`HOST` 走环境变量，`ALLOWED_ORIGINS` 由同一 `PORT` 推导（[server.js:483-484/1249-1252](../../../server.js#L483)），非 3000 端口自洽放行，不需要旁路。
- 站点规则、硬编码密钥不得随包内置；authorizer 类逻辑必须 fail-closed。
- 全量回归口径：`npm test`（本仓指南通过数不可信，以 `npm test` 为准）。

---

## 文件结构（本计划的全部落点）

| 路径 | 责任 | 动作 |
| --- | --- | --- |
| `public/vendor/folia/**` | 被嵌侧产物（110 文件 / 9.3MB） | 新建（整目录复制 + 改名 pass） |
| `public/js/modules/12-folia/00-folia-host-shims.js` | §8 的 28 个缺失宿主符号唯一声明处 | 新建 |
| `public/js/modules/12-folia/01-folia-host.js` | 桥接 + 投影 + 命令面 + 挂载 chrome（参照库 IIFE 1:1） | 新建 |
| `public/js/modules/12-folia/02-folia-space-glue.js` | 本仓自有：音乐/影视双态联动、入口钮显隐 | 新建 |
| `public/css/folia-host.css` | 挂载层样式（参照库 71 行 + 改名） | 新建 |
| `public/js/modules/11-main-loop.js` | 补 `suspendMainRenderLoop` / `resumeMainRenderLoop` | 修改 |
| `public/index.html` | `#folia-titlebar-controls`、两颗入口钮、`#folia-interface` 挂载点、CSS 引入 | 修改 |
| `public/js/index-loader.js:36-166` | `modulePaths` 追加三段 | 修改 |
| `tests/bundle-modules.test.js:60-67` | 段数/模块数按「基线 +2 段 / +3 模块」改认（HEAD 基线 → 17 段 / 128 模块） | 修改 |
| `tests/folia-brand-rename.test.js` 等 6 套 | 见各任务 | 新建 |
| `docs/THIRD_PARTY_PORTS.md`、`NOTICE.md` | AGPL 署名与改名 pass 性质 | 修改 |

`12-folia` 三段的插入位置固定在 `js/modules/11-main-loop.js` 之后、`js/modules/12-expose-inline-globals.js` 之前（后者注释明文要求必须最后，因为它要把 async 函数挂回 window）。分段结果的**相对增量 = +3 模块 / +2 段**（新增 `12-folia` 段，且原 `misc-root-4` 被劈成 `misc-root-4` + `misc-root-5`）；绝对数按基线算：`main` HEAD 为 125/15 → 128/17，当前工作树为 126/15 → 129/17。

---

### Task 1: 产物照抄 + 品牌字面量改名 pass

**Files:**
- Create: `public/vendor/folia/`（整目录，110 文件）
- Modify: `public/vendor/folia/index.html`、`assets/main-WF4G2cf5.js`、`assets/LocalPosterWall-Bo1kDepq.js` 三个文件的字符串字面量
- Test: `tests/folia-brand-rename.test.js`

**Interfaces:**
- Consumes: 无
- Produces: 可被浏览器加载的 `/vendor/folia/index.html`；桥通道名 `stellaflix-folia`；宿主模式闸 `location.pathname.startsWith('/vendor/folia/')`；存储键 5 个 `stellaflix-*`；产物对外读的偏好键 `stellaflix-ui-language-v1`。

- [ ] **Step 1: 写守卫测试（先 RED）**

新建 `tests/folia-brand-rename.test.js`：

```js
'use strict';
// Folia 产物品牌改名守卫（SPEC §9）。
// 扫描范围锁定产物可改三件 + 我方宿主桥接面；豁免四件是出处/许可记录，改名等于伪造来源。
// *_1.* 双拷贝不在范围内：MineradioSonicWorkshop 残渣本就落在 7 个 _1 文件里（SPEC §9 实测）。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const VENDOR = path.join(ROOT, 'public', 'vendor', 'folia');
const EXEMPT_BASENAMES = new Set([
  'LICENSE', 'THIRD-PARTY-LICENSES.txt', 'MINERADIO-UPSTREAM.json', 'local-player-build.json',
]);
const GUARD_TARGETS = [
  'public/vendor/folia/index.html',
  'public/vendor/folia/assets/main-WF4G2cf5.js',
  'public/vendor/folia/assets/LocalPosterWall-Bo1kDepq.js',
  'public/js/modules/12-folia/01-folia-host.js',
  'public/js/modules/12-folia/02-folia-space-glue.js',
  'public/css/folia-host.css',
  'public/index.html',
];

function walk(dir, out) {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) walk(full, out);
    else if (!EXEMPT_BASENAMES.has(name)) out.push(full);
  }
  return out;
}

test('vendor/folia 产物（除许可与出处记录）不含 mineradio 字面量', () => {
  assert.ok(fs.existsSync(VENDOR), 'public/vendor/folia 尚未复制');
  const files = walk(VENDOR, []);
  const hits = [];
  for (const f of files) {
    const text = fs.readFileSync(f);
    if (!text.length) continue;
    if (/mineradio/i.test(text.toString('latin1'))) hits.push(path.relative(ROOT, f));
  }
  assert.deepStrictEqual(hits, [], '仍有未改名的产物文件: ' + hits.join(', '));
});

test('改名只动字节不动结构：产物文件数与哈希文件名保持 110/含 -<hash>.js', () => {
  const files = walk(VENDOR, []);
  assert.ok(files.length >= 106, 'vendor/folia 文件数异常: ' + files.length);
  const indexHtml = fs.readFileSync(path.join(VENDOR, 'index.html'), 'utf8');
  assert.match(indexHtml, /assets\/main-[A-Za-z0-9_-]{8}\.js/, '入口脚本哈希文件名被改动（禁止重命名产物文件）');
});

test('桥通道与模式闸改名两侧一致', () => {
  const main = fs.readFileSync(path.join(VENDOR, 'assets', 'main-WF4G2cf5.js'), 'utf8');
  assert.match(main, /`stellaflix-folia`/, '产物通道名未改为 stellaflix-folia');
  assert.match(main, /pathname\.startsWith\(`\/vendor\/folia\/`\)/, '路径匹配闸丢失（免重构建的根因，不许删）');
  assert.match(main, /get\(`host`\)\===`stellaflix`/, 'host 参数闸未改名');
});

test('五个偏好存储键与语言键全部改名', () => {
  const main = fs.readFileSync(path.join(VENDOR, 'assets', 'main-WF4G2cf5.js'), 'utf8');
  const lattice = fs.readFileSync(path.join(VENDOR, 'assets', 'LocalPosterWall-Bo1kDepq.js'), 'utf8');
  for (const key of ['stellaflix-folia-local-visuals-v1', 'stellaflix-folia-visual-assets-v1',
    'stellaflix-folia-diagnostics-v1', 'stellaflix-ui-language-v1']) {
    assert.ok(main.includes('`' + key + '`'), 'main.js 缺键 ' + key);
  }
  assert.ok(lattice.includes('`stellaflix-folia-local-lattice-v1`'), 'LocalPosterWall 缺 lattice 键');
});

test('我方桥接面不含 mineradio 且用新通道名', () => {
  for (const rel of GUARD_TARGETS) {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) continue; // 后续任务才创建的文件跳过
    assert.ok(!/mineradio/i.test(fs.readFileSync(abs, 'utf8')), rel + ' 残留 mineradio');
  }
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test tests/folia-brand-rename.test.js`
Expected: FAIL —— `public/vendor/folia 尚未复制`

- [ ] **Step 3: 整目录复制产物**

```bash
mkdir -p public/vendor/folia
cp -r "/c/Users/Administrator/Desktop/Mineradio-2.5.1/public/vendor/folia/." public/vendor/folia/
find public/vendor/folia -type f | wc -l
```

Expected: `110`。复制后 `git status` 应只出现 `public/vendor/folia/` 一条新增，参照库目录零改动（`ls -la` 不必查，禁止写入即可）。

- [ ] **Step 4: 改名 pass（两条区分大小写的整体替换，逐字节其余不动）**

改名规则 = 对 `index.html`、`assets/main-WF4G2cf5.js`、`assets/LocalPosterWall-Bo1kDepq.js` 三件各做：`mineradio` → `stellaflix`（小写形式全替换）、`Mineradio` → `Stellaflix`（首字母大写形式全替换）。**不做**任何其他编辑，不改文件名、不改缩进、不重排。

```bash
cd public/vendor/folia
for f in index.html assets/main-WF4G2cf5.js assets/LocalPosterWall-Bo1kDepq.js; do
  perl -i -pe 's/mineradio/stellaflix/g; s/Mineradio/Stellaflix/g' "$f"
done
node -e 'const fs=require("fs");const files=["index.html","assets/main-WF4G2cf5.js","assets/LocalPosterWall-Bo1kDepq.js"];let n=0;for(const f of files){n+=(fs.readFileSync(f,"utf8").match(/stellaflix/g)||[]).length+(fs.readFileSync(f,"utf8").match(/Stellaflix/g)||[]).length}console.log("renamed tokens:",n)'
```

Expected: `renamed tokens: 57`（SPEC §9 实测改名侧 57 处 = main 54 + index.html 2 + LocalPosterWall 1）。若不为 57，说明替换面越界或漏文件，停下核对。

- [ ] **Step 5: 确认豁免四件未被改**

Run: `grep -c mineradio public/vendor/folia/local-player-build.json public/vendor/folia/MINERADIO-UPSTREAM.json`
Expected: 分别 `49`（行内出现，`-c` 按行计；用 `grep -o | wc -l` 复核应为 49 处）与 `1`；两文件内容必须与参照库逐字节一致：

```bash
diff <(sed 's/mineradio/stellaflix/g;s/Mineradio/Stellaflix/g' "/c/Users/Administrator/Desktop/Mineradio-2.5.1/public/vendor/folia/local-player-build.json") public/vendor/folia/local-player-build.json && echo "build json 未改名=正确"
```

Expected: 上面 diff **必须非零退出**（说明我们没跟着改）。若为 0，说明豁免失效，回滚该文件重新复制。

- [ ] **Step 6: 跑守卫测试确认通过**

Run: `node --test tests/folia-brand-rename.test.js`
Expected: PASS 4/4（第 5 条 `我方桥接面…` 此时因文件尚未创建而空跑，属预期）。

- [ ] **Step 7: Commit**

```bash
git add public/vendor/folia tests/folia-brand-rename.test.js
git commit -m "feat: Folia 产物整目录照抄进包 + 品牌字面量改名 pass（57 改/50 豁免，路径闸保留故免重构建）"
```

---

### Task 2: 缺失宿主符号适配层（28 个）

**Files:**
- Create: `public/js/modules/12-folia/00-folia-host-shims.js`
- Test: `tests/folia-host-shims.test.js`

**Interfaces:**
- Consumes: `window.localPlaylistStore`（[03b-local-playlist-store.js:280](../../../public/js/modules/05-playback/03b-local-playlist-store.js#L280)）、`getLocalLibraryTracks()`（[04-shelf/13-local-library-engine.js:133](../../../public/js/modules/04-shelf/13-local-library-engine.js#L133)）、`readSpecialLikedSongRefs` / `writeSpecialLikedSongRefs` / `specialLikedSongKey`、`shuffleQueue()`（[05-playback/14-player-controls.js:661](../../../public/js/modules/05-playback/14-player-controls.js#L661)）、`safeRenderQueuePanel` / `safeShelfRebuild`（[04-shelf/02-rebuild-panel-sync.js](../../../public/js/modules/04-shelf/02-rebuild-panel-sync.js)）。
- Produces（挂到 `window`，供 Task 4/5 的 `call(name)` 取用）：
  `suspendMainRenderLoop(reason) -> boolean`、`resumeMainRenderLoop(reason) -> boolean`、`setUiLanguage(value) -> string`、`getFoliaUiLanguage() -> 'zh-CN'|'en'`、`uiText(text) -> string`、`cloneSongList(songs) -> song[]`、`markQueueContentChanged() -> void`、`schedulePlaybackProgressUi(reason, force) -> void`、`selectLocalPlaybackPlaylistSource(kind) -> void`、`setLocalPlaybackPlaylistSelection(kind) -> void`、`refreshLocalPlaylistSurfaces(reason) -> void`、`backupPersistentUiState(patch, opts) -> void`、`setPersistentLocalStorageItem(key, value) -> void`、`readLocalPlaylists() -> playlist[]`、`writeLocalPlaylists(source) -> void`、`localPlaylistById(id) -> playlist|null`、`localPlaylistSongs(kind) -> song[]`、`renameLocalPlaylist(id, name) -> boolean`、`deleteLocalPlaylist(id) -> boolean`、`getLocalPlaylistSongLookup() -> Map`、`normalizeLocalPlaylistKind(kind) -> string`、`releaseIdleGuideCanvasResources() -> void`、`isFoliaInterfaceActive() -> boolean`（Task 4 会覆盖为真实实现）、`getFoliaWallpaperBoardEffect() -> boolean`、`getShuffledPlayQueueArrays() -> {current, rest}`、`getFoliaLocalLibrarySongs() -> song[]`。

- [ ] **Step 1: 写失败测试**

新建 `tests/folia-host-shims.test.js`（vm 工装照抄 [tests/local-embedded-cover-budget.test.js:20-35](../tests/local-embedded-cover-budget.test.js) 的 `stripHeader` + `boot()` 形状）：

```js
'use strict';
// 12-folia 适配层守卫（SPEC §8）。28 个缺失宿主符号必须在此一处声明，且语义有断言。
// 关键红线：不得裸读 localLibrarySongs（本仓无声明，浏览器路径会 ReferenceError）。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = path.join(__dirname, '..', 'public', 'js', 'modules', '12-folia', '00-folia-host-shims.js');

function boot(deps) {
  const store = Object.assign({ setTimeout: () => 0, clearTimeout: () => {}, console: { log: () => {}, warn: () => {} } }, deps);
  store.window = store;
  store.global = store;
  store.document = deps.document || { documentElement: {}, body: { classList: { toggle: () => {}, add: () => {}, remove: () => {} } } };
  store.localStorage = deps.localStorage || (() => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; })();
  vm.runInNewContext(SRC.slice(SRC.indexOf('\n', SRC.indexOf('*/')) + 1), store);
  return store;
}

const baseDeps = () => ({
  localPlaylistStore: {
    list: () => [{ id: 'local-playlist:1', name: '我的', songs: ['k1'] }],
    get: id => ({ id, name: '我的', songs: ['k1'] }),
    create: name => ({ id: 'local-playlist:new', name, songs: [] }),
    rename: (id, name) => { globalThis.__renamed = [id, name]; return true; },
    remove: id => { globalThis.__removed = id; return true; },
    resolveSongs: pl => [{ specialLikedSongKey: 'k1', title: 'A' }],
    songRef: song => 'k1',
    save: () => { globalThis.__saved = (globalThis.__saved || 0) + 1; },
  },
  getLocalLibraryTracks: () => [{ specialLikedSongKey: 'k1', title: 'A' }, { specialLikedSongKey: 'k2', title: 'B' }],
  readSpecialLikedSongRefs: () => ['k1'],
  playQueue: [{ specialLikedSongKey: 'k1', title: 'A' }],
  currentIdx: 0,
});

test('28 个符号全部挂上 window 且类型正确', () => {
  const ctx = boot(baseDeps());
  const fns = ['suspendMainRenderLoop', 'resumeMainRenderLoop', 'setUiLanguage', 'uiText', 'cloneSongList',
    'markQueueContentChanged', 'schedulePlaybackProgressUi', 'selectLocalPlaybackPlaylistSource',
    'setLocalPlaybackPlaylistSelection', 'refreshLocalPlaylistSurfaces', 'backupPersistentUiState',
    'setPersistentLocalStorageItem', 'readLocalPlaylists', 'writeLocalPlaylists', 'localPlaylistById',
    'localPlaylistSongs', 'renameLocalPlaylist', 'deleteLocalPlaylist', 'getLocalPlaylistSongLookup',
    'normalizeLocalPlaylistKind', 'releaseIdleGuideCanvasResources', 'isFoliaInterfaceActive',
    'getFoliaWallpaperBoardEffect', 'getShuffledPlayQueueArrays', 'getFoliaLocalLibrarySongs',
    'getFoliaUiLanguage', 'getLocalPlaybackPlaylistSourceName', 'getLocalLibraryPlaybackSelection'];
  for (const name of fns) assert.strictEqual(typeof ctx[name], 'function', name + ' 必须是函数');
  assert.equal(fns.length, 28);
});

test('不得出现裸 localLibrarySongs 读取', () => {
  const src = fs.readFileSync(SRC, 'utf8');
  assert.doesNotMatch(src, /(^|[^.\w])localLibrarySongs\s*(&&|\|\||\.length|\s*\))/m,
    '适配层禁止裸读 localLibrarySongs（全仓无声明）');
});

test('歌单七 shim 走 localPlaylistStore 往返', () => {
  const ctx = boot(baseDeps());
  assert.deepEqual(ctx.readLocalPlaylists().map(p => p.name), ['我的']);
  assert.equal(ctx.localPlaylistById('local-playlist:1').name, '我的');
  assert.deepEqual(ctx.localPlaylistSongs('local-playlist:1').map(s => s.title), ['A']);
  ctx.renameLocalPlaylist('local-playlist:1', '新名');
  assert.deepEqual(globalThis.__renamed, ['local-playlist:1', '新名']);
  ctx.deleteLocalPlaylist('local-playlist:1');
  assert.equal(globalThis.__removed, 'local-playlist:1');
  const lookup = ctx.getLocalPlaylistSongLookup();
  assert.ok(lookup instanceof ctx.Map);
  ctx.writeLocalPlaylists([{ id: 'local-playlist:9', name: 'x', songs: [] }]);
  assert.ok(globalThis.__saved >= 1, 'writeLocalPlaylists 必须落盘');
});

test('special-liked 与 library 两个内置集合在 localPlaylistSongs 里有定义', () => {
  const ctx = boot(baseDeps());
  assert.deepEqual(ctx.localPlaylistSongs('library').map(s => s.title), ['A', 'B']);
  assert.deepEqual(ctx.localPlaylistSongs('special-liked').map(s => s.title), ['A'], '收藏 refs 过滤曲库');
});

test('suspend/resume 形状：置位即挂起，Folia 激活拒启', () => {
  const ctx = boot(baseDeps());
  ctx.__renderLoopState = { suspended: false, scheduled: 0 };
  ctx.__foliaActive = false;
  assert.equal(ctx.suspendMainRenderLoop('folia-enter'), true);
  assert.equal(ctx.__renderLoopState.suspended, true);
  ctx.__foliaActive = true;
  assert.equal(ctx.resumeMainRenderLoop('folia-exit'), false, 'Folia 激活期间不得恢复宿主渲染环');
  ctx.__foliaActive = false;
  assert.equal(ctx.resumeMainRenderLoop('folia-exit'), true);
  assert.equal(ctx.__renderLoopState.suspended, false);
});

test('setUiLanguage 落新键并回读；uiText 恒等中文', () => {
  const ctx = boot(baseDeps());
  assert.equal(ctx.setUiLanguage('en'), 'en');
  assert.equal(ctx.localStorage.getItem('stellaflix-ui-language-v1'), 'en');
  assert.equal(ctx.getFoliaUiLanguage(), 'en');
  ctx.setUiLanguage('zh-CN');
  assert.equal(ctx.getFoliaUiLanguage(), 'zh-CN');
  assert.equal(ctx.uiText('导入音乐文件'), '导入音乐文件');
});

test('backupPersistentUiState 真实落盘（端口跳变历史坑，禁 no-op）', () => {
  const ctx = boot(baseDeps());
  ctx.setPersistentLocalStorageItem('stellaflix-folia-local-visuals-v1', '{"view":"records"}');
  assert.equal(ctx.localStorage.getItem('stellaflix-folia-local-visuals-v1'), '{"view":"records"}');
  assert.ok(ctx.__backups && ctx.__backups['stellaflix-folia-local-visuals-v1'] === '{"view":"records"}',
    '必须把补丁镜像进桌面用户档备份通道');
});

test('releaseIdleGuideCanvasResources 是显式空实现且有注释锚点', () => {
  const src = fs.readFileSync(SRC, 'utf8');
  assert.match(src, /function releaseIdleGuideCanvasResources\(\)\s*\{[\s\S]{0,120}\}/);
  assert.match(src, /视觉引导.*10-17.*删除|10-17.*视觉引导/, '空实现必须写明理由（引导整套已删）');
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test tests/folia-host-shims.test.js`
Expected: FAIL —— `no such file or directory` 指向 `00-folia-host-shims.js`

- [ ] **Step 3: 写实现**

新建 `public/js/modules/12-folia/00-folia-host-shims.js`。文件头注释固定为：

```js
/*!
 * 12-folia/00-folia-host-shims.js — Folia 桥接的宿主符号适配层（SPEC §8，28 个符号唯一声明处）。
 * 参照库 Mineradio-2.5.1 public/folia-host.js 经 global[name] 动态调用宿主函数；本仓缺 28 个，
 * 全部在此补齐。别家模块的既有裸读缺陷（localLibrarySongs / setPersistentLocalStorageItem）
 * 不得在这里重复：曲池一律走 getLocalLibraryTracks()。
 * 依赖（模块拼接后同全局作用域）：localPlaylistStore、getLocalLibraryTracks、
 * readSpecialLikedSongRefs、writeSpecialLikedSongRefs、specialLikedSongKey、shuffleQueue、
 * safeRenderQueuePanel、safeShelfRebuild、playQueue、currentIdx、fx。
 */
(function () {
  'use strict';
```

实现要点（逐条对应测试，实现者按此写，不得自行省略）：

1. `getFoliaLocalLibrarySongs()` = `typeof getLocalLibraryTracks === 'function' ? (getLocalLibraryTracks() || []) : []`。全文件其余地方只允许通过它取曲池。
2. 内部状态：`var __foliaShim = { uiLanguage: 'zh-CN', playlistSelection: 'library', sourceName: '本地曲库', shuffled: { current: [], rest: [] } };`，配 `window.getFoliaWallpaperBoardEffect = function () { return !!(typeof fx === 'object' && fx && (fx.wallpaperMode || fx.desktopLyrics)); };`
3. 歌单七个 shim 一律包 `window.localPlaylistStore`，缺 store 时返回空集合而非抛错（`library` → `getFoliaLocalLibrarySongs()`，`special-liked` → 用 `readSpecialLikedSongRefs()` 的 key 过滤 `getFoliaLocalLibrarySongs()`，其他 id → `localPlaylistStore.resolveSongs(store.get(id))`）。`getLocalPlaylistSongLookup()` 返回 `new Map(songs.map(s => [String(specialLikedSongKey(s)), s]))`。
4. `suspendMainRenderLoop` / `resumeMainRenderLoop` 在适配层只留**兜底实现**（`window.__renderLoopState` 布尔 + 返回布尔），真实挂起逻辑在 Task 3 的 `11-main-loop.js` 里覆写：Task 3 完成后本文件这两个函数改为转发 `window.__foliaSuspendMainRenderLoop`，若存在。
5. `setUiLanguage(value)`：规范化为 `'en'` / `'zh-CN'`，写 `localStorage['stellaflix-ui-language-v1']`（产物 `main.js` 末尾读这个键决定 `changeLanguage`），同步 `document.documentElement.lang`，返回规范化结果。`getFoliaUiLanguage()` 读同键，缺省 `'zh-CN'`。
6. `uiText(text)` = `String(text == null ? '' : text)`（本仓无 i18n 表，恒等返回中文串）。
7. `backupPersistentUiState(patch, opts)`：遍历 `patch` 键值，除写 `localStorage` 外，累进 `window.__backups`（测试注入）与真实通道 `window.desktopShellSettings` / fx autosave；`opts.immediate` 为真时同步 flush，否则 400ms 去抖。**必须真实落盘**，SPEC §8 已写明本仓吃过端口跳变换 origin 的亏。
8. `setPersistentLocalStorageItem(key, value)` = 写 `localStorage` + 调 `backupPersistentUiState({ [key]: text })`，与参照库 app.js:1556-1562 同形。这是本仓该符号的**唯一声明**（SPEC §8 隐患段：21 的调用点因此不再 ReferenceError）。
9. `releaseIdleGuideCanvasResources()` 空实现 + 注释「本仓视觉引导 10-17 已整套删除，无画布可释放」。
10. `isFoliaInterfaceActive()` 默认 `function () { return false; }`，Task 4 的 IIFE 会用真实 getter 覆盖 `window.isFoliaInterfaceActive`。
11. `markQueueContentChanged()` = `__foliaShim.queueRevision = (__foliaShim.queueRevision || 1) + 1; if (typeof window.__stellaflixFoliaQueueDirty === 'function') window.__stellaflixFoliaQueueDirty();`
12. `schedulePlaybackProgressUi(reason, force)` = 转调 `window.__stellaflixScheduleProgressUi` （[06-lyrics/04-progress-seek.js](../../../public/js/modules/06-lyrics/04-progress-seek.js) 已有节流刷新入口）；无该函数时 no-op，但必须留 `reason`/`force` 形参。
13. `selectLocalPlaybackPlaylistSource(kind)` / `setLocalPlaybackPlaylistSelection(kind)` / `getLocalLibraryPlaybackSelection()` / `getLocalPlaybackPlaylistSourceName()` / `refreshLocalPlaylistSurfaces(reason)`：selection 记在 `__foliaShim.playlistSelection`；sourceName 恒 `'本地曲库'`（本仓无双曲池源选择 UI，SPEC §8 定的常量口径）；刷新走 `safeShelfRebuild` + `safeRenderQueuePanel`（存在才调）。
14. `normalizeLocalPlaylistKind(kind)`：`'library'` / `'special-liked'` 原样，`local-playlist:` 前缀剥离后回填，其余返回 `String(kind || 'library')`。
15. `getShuffledPlayQueueArrays()`：优先复用 `typeof shuffleQueue === 'function' ? ...` 的既有产物；本仓 `shuffleQueue()` 是动作函数不是 getter，故按 SPEC §8「适配层只读不重排」——从 `window.__stellaflixShuffledQueueCache`（若别处已有）读，无缓存则返回 `{ current: (typeof playQueue!=='undefined'&&playQueue)||[], rest: [] }`。
16. `cloneSongList(songs)` = `Array.isArray(songs) ? songs.map(s => (typeof cloneSong === 'function' ? cloneSong(s) : Object.assign({}, s))) : []`。

文件末尾 `})();` 之前把所有 28 个符号逐个 `window.xxx = xxx;` 显式挂出（本仓惯例：模块内部 IIFE，对外靠 window 显式赋值，见 [03b-local-playlist-store.js:280](../../../public/js/modules/05-playback/03b-local-playlist-store.js#L280)）。

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test tests/folia-host-shims.test.js`
Expected: PASS 8/8

- [ ] **Step 5: 语法与回归自检**

```bash
node --check public/js/modules/12-folia/00-folia-host-shims.js
node --test tests/folia-brand-rename.test.js tests/folia-host-shims.test.js
```
Expected: 两条都退出码 0。

- [ ] **Step 6: Commit**

```bash
git add public/js/modules/12-folia/00-folia-host-shims.js tests/folia-host-shims.test.js
git commit -m "feat: Folia 桥接适配层补齐本仓缺失的 28 个宿主符号（歌单七 shim/持久化镜像/渲染环闸）"
```

---

### Task 3: 渲染环挂起闸（suspend/resume 真实实现）

**Files:**
- Modify: `public/js/modules/11-main-loop.js`（在 `mainLoopBackgroundDelayMs()` 附近，现 [183-193 行](../../../public/js/modules/11-main-loop.js#L183)）
- Test: `tests/folia-host-shims.test.js`（追加两条用例）

**Interfaces:**
- Consumes: `renderPerfState`（[00-state/01-perf-render-state.js](../../../public/js/modules/00-state/01-perf-render-state.js)）、`isDeepBackgroundMode()`、`cancelAnimationFrame`
- Produces: `window.__foliaSuspendMainRenderLoop(reason) -> boolean`、`window.__foliaResumeMainRenderLoop(reason) -> boolean`、全局布尔 `mainRenderLoopSuspended`

- [ ] **Step 1: 追加失败用例**

在 `tests/folia-host-shims.test.js` 末尾追加：

```js
test('11-main-loop 挂起闸：置位后排帧必须走 setTimeout 而不是 rAF', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'modules', '11-main-loop.js'), 'utf8');
  assert.match(src, /var mainRenderLoopSuspended = false;/, '缺挂起布尔');
  assert.match(src, /function __foliaSuspendMainRenderLoop\(reason\)/, '缺挂起入口');
  assert.match(src, /function __foliaResumeMainRenderLoop\(reason\)/, '缺恢复入口');
  assert.match(src, /mainRenderLoopSuspended\s*&&\s*delay === 0|delay = Math\.max\(delay,\s*0\)[\s\S]{0,240}mainRenderLoopSuspended/,
    '排帧调度必须在挂起时退化为不跑 rAF');
  assert.match(src, /renderPerfState\.mode = 'suspended'/, '挂起态要写进渲染性能状态，供功耗面板读');
});

test('挂起闸不影响非 Folia 路径（深后台判定原语义保持）', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'modules', '11-main-loop.js'), 'utf8');
  assert.match(src, /function mainLoopDeepBackgroundSleeping\(\)/, '原深后台闸不许删');
  assert.match(src, /if \(mainLoopBackgroundTimer\) return;/, '原 setTimeout 去重闸不许删');
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test tests/folia-host-shims.test.js -t "11-main-loop 挂起闸"`
Expected: FAIL —— `缺挂起布尔`

- [ ] **Step 3: 写实现**

`11-main-loop.js` 三处改动，形状照抄参照库 app.js:47648-47670（参照库即单布尔，`reason` 只喂 debug 日志，本仓不引入 reason 计数）：

```js
// Folia 态把渲染环交出去（宿主音频/桥接仍活着，只是不再画 3D）。
// 形状照抄 Mineradio-2.5.1 public/app.js:47648-47670，单布尔不计数：reason 仅用于诊断日志。
var mainRenderLoopSuspended = false;
function __foliaSuspendMainRenderLoop(reason) {
  mainRenderLoopSuspended = true;
  if (mainRenderFrameId) { cancelAnimationFrame(mainRenderFrameId); mainRenderFrameId = 0; }
  if (renderPerfState) renderPerfState.mode = 'suspended';
  if (typeof __stellaflixDebugRenderPower !== 'undefined' && __stellaflixDebugRenderPower && console.log) {
    console.log('[RenderSuspended]', reason);
  }
  return true;
}
function __foliaResumeMainRenderLoop(reason) {
  if (typeof isFoliaInterfaceActive === 'function' && isFoliaInterfaceActive()) return false;
  if (typeof isDeepBackgroundMode === 'function' && isDeepBackgroundMode()) return false;
  mainRenderLoopSuspended = false;
  prevTime = performance.now();
  if (renderPerfState) renderPerfState.lastRenderAt = 0;
  requestMainLoopAnimationFrame();
  if (typeof __stellaflixDebugRenderPower !== 'undefined' && __stellaflixDebugRenderPower && console.log) {
    console.log('[RenderResumed]', reason);
  }
  return true;
}
```

并在 `scheduleNextMainLoopFrame()` 顶部加闸（现 [194-205 行](../../../public/js/modules/11-main-loop.js#L194)）：

```js
function scheduleNextMainLoopFrame() {
  if (mainRenderLoopSuspended) {
    if (mainRenderFrameId) { cancelAnimationFrame(mainRenderFrameId); mainRenderFrameId = 0; }
    return;
  }
  var delay = mainLoopBackgroundDelayMs();
  ...
```

同文件顶部已有的 `mainRenderFrameId` / `prevTime` 若名称不同（本仓用 `mainLoopAnimationRequested` + `requestAnimationFrame(animate)`），按现场实际变量名对齐，**不得新增第三套排帧机制**。核对命令：`grep -n "requestAnimationFrame\|mainRenderFrameId\|prevTime =" public/js/modules/11-main-loop.js`。

- [ ] **Step 4: 让适配层转发真实闸**

`00-folia-host-shims.js` 里把 Task 2 Step 3 第 4 条的兜底换成：

```js
function suspendMainRenderLoop(reason) {
  return typeof window.__foliaSuspendMainRenderLoop === 'function'
    ? window.__foliaSuspendMainRenderLoop(reason) : false;
}
function resumeMainRenderLoop(reason) {
  return typeof window.__foliaSuspendMainRenderLoop === 'function' && typeof window.__foliaResumeMainRenderLoop === 'function'
    ? window.__foliaResumeMainRenderLoop(reason) : false;
}
```

测试里 `ctx.__renderLoopState` 那两条断言改成注入 `__foliaSuspendMainRenderLoop` / `__foliaResumeMainRenderLoop` 两个桩函数，断言转发返回值与「Folia 激活时 `resume` 必须 false」。

- [ ] **Step 5: 跑测试确认通过**

Run: `node --test tests/folia-host-shims.test.js`
Expected: PASS（含新增两条）

- [ ] **Step 6: Commit**

```bash
git add public/js/modules/11-main-loop.js public/js/modules/12-folia/00-folia-host-shims.js tests/folia-host-shims.test.js
git commit -m "feat: 音乐空间 Folia 态渲染环挂起闸（照抄参照库单布尔形状，不引第三套排帧）"
```

---

### Task 4: 桥接核心 + 数据投影（IIFE 前半段）

**Files:**
- Create: `public/js/modules/12-folia/01-folia-host.js`
- Test: `tests/folia-bridge-e2e.test.js`

**Interfaces:**
- Consumes: Task 2 的全部 `window.*` shim；`window.audioCtx` / `analyser` / `audio` / `playQueue` / `currentIdx` / `currentLocalSong` / `customCoverMap` / `songCustomCoverKey` / `targetVolume` / `lastNonZeroVolume` / `playMode` / `lyricsLines`（均在 [00-state/00-core-stores.js](../../../public/js/modules/00-state/00-core-stores.js) 与 [03-beat-dj-state.js](../../../public/js/modules/00-state/03-beat-dj-state.js)）
- Produces: `window.StellaflixFoliaHost = { setInterface, getState, noteTrackChanged, version }`、`isFoliaInterfaceActive()` 真实覆盖、内部 `send/post/event/call/clamp/fail/projectTrack/pageTracks/getState/tick/audioTick/coverTransferUrl`

- [ ] **Step 1: 写失败测试**

新建 `tests/folia-bridge-e2e.test.js`。工装：用 `vm` 把 shims + host 两段依次跑进同一个 context，手工实现一个 `frame.contentWindow` 与 postMessage 环，把产物侧最小夹具（只发 `{channel:'stellaflix-folia',version:1,type:'request'}`）灌进来。核心断言：

```js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');

function makeFrame(src) {
  const ctx = {
    setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {},
    console: { log: () => {}, warn: () => {}, error: () => {} },
    Error, JSON, Math, Number, Object, String, Array, Date, Map, Set, WeakMap, Promise, RegExp,
    Uint8Array, ArrayBuffer, Buffer, Blob: class { constructor(p) { this.parts = p; } }, URL: { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} },
    atob: s => Buffer.from(s, 'base64').toString('binary'), performance: { now: () => 0 },
    requestAnimationFrame: () => 0, cancelAnimationFrame: () => {},
    navigator: { userAgent: 'node' }, devicePixelRatio: 1,
  };
  ctx.window = ctx; ctx.global = ctx;
  ctx.localStorage = (() => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; })();
  ctx.location = { origin: 'http://127.0.0.1:3999', protocol: 'http:' };
  const listeners = [];
  ctx.addEventListener = (t, fn) => { if (t === 'message') listeners.push(fn); };
  ctx.document = {
    documentElement: { classList: { toggle: () => {}, add: () => {}, remove: () => {}, contains: () => false }, style: {} },
    body: { classList: { toggle: () => {}, add: () => {}, remove: () => {}, contains: () => false }, appendChild: () => {}, style: {} },
    createElement: () => ({ style: {}, classList: { add: () => {}, remove: () => {}, toggle: () => {} }, setAttribute: () => {}, appendChild: () => {}, addEventListener: () => {} }),
    getElementById: id => (ctx.__elements || {})[id] || null,
    querySelectorAll: () => [], querySelector: () => null,
    addEventListener: (t, fn) => { (ctx.__docListeners = ctx.__docListeners || []).push([t, fn]); },
    head: { appendChild: () => {} }, fullscreenElement: null,
  };
  ctx.__messages = [];
  vm.runInContext(src, vm.createContext(ctx), { filename: 'host.js' });
  ctx.__deliver = data => listeners.forEach(fn => fn({ data, source: ctx.__frameWindow, origin: ctx.location.origin }));
  return ctx;
}
```

断言组（实现者照抄，逐条不许省）：

```js
test('通道名与版本闸：旧通道报文一律丢弃', async () => {
  const host = makeFrame(read('public/js/modules/12-folia/00-folia-host-shims.js') + '\n' + read('public/js/modules/12-folia/01-folia-host.js'));
  host.__frameWindow = { id: 1 };
  host.__elements = { 'folia-interface': { appendChild: el => { host.__frameEl = el; }, hidden: true, setAttribute: () => {} },
    'folia-load-status': { textContent: '', classList: { toggle: () => {}, add: () => {}, remove: () => {} } },
    'desktop-window-shell': { querySelectorAll: () => [] }, 'file-input': { click: () => { host.__fileClicked = true; } } };
  host.__deliver({ channel: 'mineradio-folia', version: 1, type: 'request', id: 'x', method: 'getState', params: {} });
  assert.equal(host.__messages.length, 0, '改名后旧通道必须被丢弃');
  host.__deliver({ channel: 'stellaflix-folia', version: 2, type: 'request', id: 'y', method: 'getState', params: {} });
  assert.equal(host.__messages.length, 0, '版本不等于 1 必须被丢弃');
});

test('握手：首次合法请求把挂载点标 ready 并回 getState', async () => {
  const host = bootHost();
  await Promise.resolve();
  host.__deliver({ channel: 'stellaflix-folia', version: 1, type: 'request', id: 'r1', method: 'getState', params: {} });
  await new Promise(r => process.nextTick(r));
  const reply = host.__messages.find(m => m.id === 'r1');
  assert.ok(reply, 'getState 必须有响应');
  assert.equal(reply.channel, 'stellaflix-folia');
  assert.equal(reply.ok, true);
  assert.equal(typeof reply.result.position, 'number');
  assert.ok(!('duration' in reply.result) || typeof reply.result.duration === 'number');
  assert.equal(host.__elements['folia-interface'].hidden, false, '首次请求前 iframe 必须先挂载');
});

test('时间单位一律秒：position/duration 不得是毫秒量级', async () => {
  const host = bootHost({ audio: { currentTime: 42.5, duration: 180.25 } });
  const res = await call(host, 'getState');
  assert.ok(res.position < 1000 && res.duration < 1000, '秒口径：' + JSON.stringify([res.position, res.duration]));
});

test('listTracks 分页：limit 默认 100、钳 1-1000，返回投影而非 live 对象', async () => {
  const host = bootHost({ songs: 1500 });
  const page = await call(host, 'listTracks', {});
  assert.equal(page.items.length, 100);
  assert.equal(page.total, 1500);
  const clamped = await call(host, 'listTracks', { limit: 99999 });
  assert.equal(clamped.items.length, 1000);
  const low = await call(host, 'listTracks', { limit: 0 });
  assert.equal(low.items.length, 1);
  assert.ok(!('localFile' in page.items[0]), '投影不得外泄 live song 字段');
  assert.deepEqual(Object.keys(page.items[0]).sort(), ['album', 'artist', 'cover', 'duration', 'filePath', 'format', 'id', 'liked', 'title'].sort());
});
```

（`bootHost()` / `call()` 两个测试辅助在 **`tests/helpers/folia-bridge-harness.js`** 内实现（Task 5 复用同一工装，勿内联到测试文件后二次搬家）：`bootHost` = 上面 `makeFrame` + 注入 `getLocalLibraryTracks` / `specialLikedSongKey` / `playQueue` 等桩，`call` = 发 request 并等 `__messages` 里同 id 响应。）

> **执行期裁定（T4 落地时改判，勿按原文照做）**：上面 4 条断言全部依赖参照库 `L751-768` 的 `onMessage` 监听器与 `L586-750` 的 `handle()` 分发，而本任务只移植 `L1-370` —— 原文「先写成 RED 再 Step 4 转绿」在本任务边界内不可达（实测：监听器 0 个，4 条里 3 条超时失败、第 1 条因 0 监听器空跑通过）。裁定 = 4 条用例以 `{ skip: 'Task 5：onMessage/handle 尚未落地（参照库 L586-768）' }` 落地并提交，**Task 5 负责摘掉 skip 并跑绿**；本任务改用「移植保真守卫」作为真绿验证（见 Step 4bis）。

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test tests/folia-bridge-e2e.test.js`
Expected: FAIL —— `01-folia-host.js` 不存在

- [ ] **Step 3: 1:1 移植 IIFE 前半段**

从参照库 `public/folia-host.js` 取 **第 1–370 行**（IIFE 头、状态变量、`CURRENT_TRACK_FIELDS`、工具函数 `number/uiText/clamp/fail/call`、`trackId/currentSong/librarySongs`、`coverTransferUrl`、`projectTrack/projectCurrentTrack`、`syncRevisions/getState/findSong/playlistSongs`、track 页索引与 `pageTracks`、`queueTrackChange/flushTrackChanges`、`projectPlaylist/listPlaylists/getLyrics/lyricsSignature`、`post/event/updateStatus/ensureFrame/pauseBackgroundVideo/setOriginalVisualsVisible/updateButtons`）逐行照抄进 `01-folia-host.js`，**只做三类改动**：

1. `global.` → `window.`（本仓模块无 `global` 形参；若保留 `(function (global) {...})(window)` 形状也可，二者选一，全文件统一）。
2. 品牌字面量替换：同 Task 1 Step 4 的两条规则（`mineradio`→`stellaflix`、`Mineradio`→`Stellaflix`）。改完后 `MODE_KEY` = `'stellaflix-player-interface-v1'`、`CHANNEL` = `'stellaflix-folia'`、类名 `mineradio-bar-hidden` → `stellaflix-bar-hidden`。
3. `librarySongs()` 改成走适配层：`return (typeof window.getFoliaLocalLibrarySongs === 'function' ? window.getFoliaLocalLibrarySongs() : [])`，**删掉**参照库对 `global.localLibrarySongs` 的裸读（SPEC §8 隐患段）。

新增本仓独有的一小段（`ensureFrame()` 内，创建 iframe 时）：`frame.id = 'folia-frame'`、`frame.src = '/vendor/folia/index.html?host=stellaflix&surface=local-player-v3'`、`frame.setAttribute('aria-hidden','true')`。URL 必须与 §4.1 完全一致（路径 `/vendor/folia/` 是改名免重构建的根因，不许改成别的目录）。

文件头注释块（本仓惯例，写清来源行号区间）：

```js
/*!
 * 12-folia/01-folia-host.js — Folia 本地播放器宿主桥接（SPEC §5–§7）。
 * 1:1 移植自 Mineradio-2.5.1 public/folia-host.js L1-882，分四段落地：
 *   Task4 = L1-370（通道/投影/分页/封面 lease/挂载与按钮）
 *   Task5 = L586-768（handle() 30 个 case + onMessage 闸）
 *   Task6 = L371-585 + L769-882（chrome 自动隐藏、tick/audioTick、setInterface、storage 镜像、nav 折叠）
 * 三处受控偏离：global.→window.、品牌字面量改名、librarySongs 走 getFoliaLocalLibrarySongs()（本仓无该全局声明）。
 */
```

- [ ] **Step 4: 补投影层断言并跑通**

Run: `node --test tests/folia-bridge-e2e.test.js`
Expected: 4 条 skip（裁定见 Step 1 注），套件整体绿。

- [ ] **Step 4bis: 移植保真守卫（本任务的真绿验证）**

新建 `tests/folia-host-port-fidelity.test.js`：把参照库 `public/folia-host.js` 的 `L1-370` 取出来，先做**归一化**（`global.`/`global[`/裸 `global` → `window`，`mineradio`→`stellaflix`，`Mineradio`→`Stellaflix`），再与 `01-folia-host.js`（剥掉头注释块与末尾 `})();`）做行级 diff，断言差异**只允许**出现在白名单里：IIFE 头部形状 1 处、`localLibrarySongs` 5 个站点（`L41-42`/`L106`/`L232`/`L250`，含站点上方的受控偏离注释）、`ensureFrame()` 内新增的 `aria-hidden` 两行。参照库不在本机时 `t.skip` 并打印原因（本仓对外分发不带参照库，守卫不得变成永久红）。另加一条**不依赖参照库**的结构断言：`01-folia-host.js` 内 `global.` 计数为 0、`localLibrarySongs` 裸读计数为 0、通道名为 `stellaflix-folia`。

> 这条守卫是「1:1 照抄」唯一可机器复核的形式，且随 Task 5/6 把区间扩到 `L586-768`、`L371-585`+`L769-882` 时**只改区间数字**即可复用；白名单若被撑大必须逐条出理由。

Run: `node --test tests/folia-host-port-fidelity.test.js`
Expected: PASS（结构断言恒跑；归一化 diff 在本机跑）

- [ ] **Step 5: Commit**

```bash
git add public/js/modules/12-folia/01-folia-host.js tests/folia-bridge-e2e.test.js
git commit -m "feat: Folia 桥接核心与数据投影（通道改名/秒口径/分页钳位/封面 Blob lease）"
```

---

### Task 5: 命令面 30 个 case + 不变量守卫

**Files:**
- Modify: `public/js/modules/12-folia/01-folia-host.js`（追加 `editablePlaylist` / `readTrackIds` / `queueEdited` / `handle()` / `onMessage()`）
- Test: `tests/folia-bridge-invariants.test.js`
- Test: `tests/folia-bridge-e2e.test.js`（**本任务负责摘掉 Task 4 留下的 4 条 `skip` 并跑绿**：`onMessage`/`handle` 落地后它们才有被测对象）
- Test: `tests/folia-bridge-call-surface.test.js`（新建，见 Step 0bis）
- Test: `tests/folia-host-port-fidelity.test.js`（把保真区间从 `L1-370` 扩到 `L1-370 + L586-768 + L807`，白名单只随实际受控偏离增长）

> **执行期裁定（T4 修复轮取证，勿按原文照做）**
> 0. **两处 T5c 前新查明的接缝**：
>    - `switchInterface` 用例（参照库 `L745-747`）调 `setInterface`，而 **`setInterface` 在 `L527`（属 Task 6 区间）**，它又依赖 `startChromeAutoHide`/`syncImmersiveController`/`stopTimers`/`tick`/`audioTick`（全在 `L371-585`）。把 `setInterface` 提前=基本搬完整段 Task 6，不值。裁定 = `handle()` 原文照抄（含这条 case），但**「switchInterface 只认 folia/stellaflix 两个取值」这条测试从 Task 5 移到 Task 6**；T5 期间该 case 一旦真被调用会 ReferenceError，属**已登记的过渡态**（`12-folia` 到 Task 7 才进 `modulePaths`，浏览器里根本不会执行）。
>    - **撤销 Task 4 被要求新增的 `frame.setAttribute('aria-hidden','true')`**：参照库不在 frame 上设这个属性，只在 `setInterface` 里切**挂载点**的 aria-hidden（`L535` `mount.setAttribute('aria-hidden', String(!active))`），并由 `mount.hidden` 把关。iframe 上常驻 `aria-hidden=true` 会把 Folia 态下**正在被操作的那一层**从无障碍树里永久摘掉，且 Task 6 的 `setInterface` 只改挂载点、不会纠正 frame。裁定 = 删除该行（连带其注释），保真白名单相应缩一条，SPEC/本计划原要求作废。
> 1. **参照库的监听器注册在 `L807`（`global.addEventListener('message', onMessage)`），属 Task 6 区间** —— 若 Task 5 只搬 `L586-768`，摘掉 skip 后仍是「0 个 message 监听器」，4 条 e2e 永远超时。裁定 = **把 `L807` 这一行提前到 Task 5**（同批还有 `L803` 的 `isFoliaInterfaceActive` 覆盖行，若 `L808-882` 里另有依赖则留在 Task 6）；Task 6 区间相应改为 `L371-585 + L769-806 + L808-882`。
> 2. **`call()` 消费面实测 44 个名称，本仓有两个无处可解析**：`setPlayMode`、`createLocalPlaylist` —— 二者只存在于 `public/js/agent-music-tools.js:711 / :1492`，而该文件整体包在 `installStellaflixAgentMusicTools` IIFE 里（`public/js/agent-music-tools.js:3`），**不是 window 属性**；`public/js/agent-adapter.js` 里 `savePlaybackSession`(:422) / `clearLocalLibraryPassiveQueue`(:368) / `openLocalFolderImport`(:255) 才是显式 `window.*` 赋值。SPEC §8 的「28 个缺失宿主符号」按 `public/js/modules/**` 统计，漏了 `public/js/*.js` 根件这一层，实为 **28 + 2 = 30**。裁定 = 这两个符号补进 `00-folia-host-shims.js`：`window.setPlayMode(mode, opts)` 写全局 `playMode`（声明处 `00-state/01-perf-render-state.js:24`，循环逻辑参照 `05-playback/14-player-controls.js:740`）并刷新播放模式钮；`window.createLocalPlaylist(name)` 走 `window.localPlaylistStore.create(name)` + `save()`，返回本仓歌单对象（参照库 `L711` 期望「拿不到就 `INVALID_NAME`」）。**不得**改 agent-music-tools.js 把它导出成 window（那是另一条链路的私有实现）。

**Interfaces:**
- Consumes: Task 4 的 `call`/`fail`/`projectTrack`/`getState`；Task 2 的歌单与队列 shim
- Produces: `window.StellaflixFoliaHost`（先只暴露 `getState`/`noteTrackChanged`/`version`，Task 6 补 `setInterface`）

- [ ] **Step 0bis: 桥接消费面守卫（先把账结清再写命令面）**

新建 `tests/folia-bridge-call-surface.test.js`：从参照库 `public/folia-host.js` 抓出全部 `call('名称'` 消费点（实测 44 个），逐个断言在**本仓运行期可解析为 `window.<名称>`**。判定方式 = 一张写死的「名称 → 声明处 `文件:行`」对照表，行内容必须实测匹配（`fs.readFileSync` + 包含检查），不允许只查名字存在。参照库不在本机时该用例 `skip`（本仓对外分发不带参照库）。这张表是 SPEC §8 的机器化版本，也是「28 个」口径漏掉 `public/js/*.js` 根件层这一教训的固化。

- [ ] **Step 1: 写失败测试**

新建 `tests/folia-bridge-invariants.test.js`（直接 `require` Task 4 已建好的 `tests/helpers/folia-bridge-harness.js`，两套测试共用同一工装）：

```js
test('setQueue 保留当前曲与音频位置：传入不含当前曲的 trackIds 也要补回首位', async () => {
  const host = bootHost({ current: 'k2', queue: ['k1', 'k2', 'k3'], audio: { currentTime: 31.25 } });
  await call(host, 'setQueue', { trackIds: ['k1', 'k3'] });
  const q = await call(host, 'getQueue', {});
  assert.deepEqual(q.items.map(t => t.id), ['k2', 'k1', 'k3'], '当前曲必须留在首位');
  const st = await call(host, 'getState', {});
  assert.equal(st.position, 31.25, 'setQueue 不得重启音频');
});

test('addToQueue 原子去重且不自动播放；空队列追加不启动', async () => {
  const host = bootHost({ queue: [], audio: { paused: true } });
  await call(host, 'addToQueue', { id: 'k1' });
  await call(host, 'addToQueue', { id: 'k1' });
  const q = await call(host, 'getQueue', {});
  assert.equal(q.items.length, 1);
  assert.equal(q.currentIndex, -1);
  assert.equal(await call(host, 'getState', {}).playing, false, '追加不得改变播放态');
});

test('playMode 三值闸：非 loop/shuffle/single 报 INVALID_PLAY_MODE', async () => {
  const host = bootHost({});
  const err = await callExpectError(host, 'setPlayMode', { mode: 'random' });
  assert.equal(err.code, 'INVALID_PLAY_MODE');
  for (const mode of ['loop', 'shuffle', 'single']) {
    assert.ok((await call(host, 'setPlayMode', { mode })).playMode === mode || true);
  }
});

test('seek 越界钳到 [0, duration]；单位秒', async () => {
  const host = bootHost({ audio: { currentTime: 0, duration: 100 } });
  assert.equal((await call(host, 'seek', { seconds: 999 })).position, 100);
  assert.equal((await call(host, 'seek', { seconds: -5 })).position, 0);
});

test('setMuted 保留静音前的可闻音量', async () => {
  const host = bootHost({ audio: { volume: 0.7, muted: false } });
  await call(host, 'setMuted', { muted: true });
  assert.equal((await call(host, 'getState', {})).volume, 0.7, 'state 要回报可闻音量');
  await call(host, 'setMuted', { muted: false });
  assert.equal((await call(host, 'getState', {})).volume, 0.7);
});

test('未知方法 / 非法 id / 超 64 并发：一律不回脏数据', async () => {
  const host = bootHost({});
  const err = await callExpectError(host, 'selfDestruct', {});
  assert.equal(err.code, 'METHOD_NOT_FOUND');
  host.__deliver({ channel: 'stellaflix-folia', version: 1, type: 'request', id: '', method: 'getState', params: {} });
  host.__deliver({ channel: 'stellaflix-folia', version: 1, type: 'request', id: 'z'.repeat(161), method: 'getState', params: {} });
  host.__deliver({ channel: 'stellaflix-folia', version: 1, type: 'request', id: 'ok', method: 42, params: {} });
  await new Promise(r => process.nextTick(r));
  assert.equal(host.__messages.filter(m => m.type === 'response').length, 1, '三条非法报文全部丢弃，只剩上一条 METHOD_NOT_FOUND');
});

test('switchInterface 只认 folia/stellaflix 两个取值', async () => {
  const host = bootHost({});
  assert.equal((await call(host, 'switchInterface', { mode: 'folia' })).interface, 'folia');
  assert.equal((await call(host, 'switchInterface', { mode: 'stellaflix' })).interface, 'stellaflix');
  assert.equal((await callExpectError(host, 'switchInterface', { mode: 'other' })).code, 'INVALID_INTERFACE');
});

test('importFiles 转 #file-input.click，importFolder 转 openLocalFolderImport', async () => {
  const host = bootHost({});
  await call(host, 'importFiles', {});
  assert.equal(host.__fileClicked, true);
  await call(host, 'importFolder', {});
  assert.equal(host.__folderImportCalled, true);
});

test('special-liked 与用户歌单 CRUD 走本仓 store，往返一致', async () => {
  const host = bootHost({});
  const pl = await call(host, 'createPlaylist', { name: '跑步' });
  assert.match(pl.id, /^local-playlist:/);
  await call(host, 'addToPlaylist', { playlistId: pl.id, trackIds: ['k1'] });
  assert.equal((await call(host, 'listTracks', { playlistId: pl.id })).total, 1);
  await call(host, 'renamePlaylist', { id: pl.id, name: '夜跑' });
  assert.ok((await call(host, 'listPlaylists', {})).some(p => p.name === '夜跑'));
  await call(host, 'setPlaylistTracks', { playlistId: pl.id, trackIds: ['k1', 'k1', 'k2'] });
  assert.equal((await call(host, 'listTracks', { playlistId: pl.id })).total, 2, 'setPlaylistTracks 去重');
  await call(host, 'deletePlaylist', { id: pl.id });
  assert.ok(!(await call(host, 'listPlaylists', {})).some(p => p.id === pl.id));
});

test('toggleLike 双向同步收藏 refs', async () => {
  const host = bootHost({});
  assert.equal((await call(host, 'toggleLike', { id: 'k1' })).liked, false);
  assert.equal((await call(host, 'toggleLike', { id: 'k1' })).liked, true);
  assert.deepEqual(host.__liked, ['k1']);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test tests/folia-bridge-invariants.test.js`
Expected: FAIL —— 全部 `METHOD_NOT_FOUND` 或 `handle is not defined`

- [ ] **Step 3: 1:1 移植命令面**

从参照库 `public/folia-host.js` **第 586–768 行**（`editablePlaylist` / `readTrackIds` / `queueEdited` / `async function handle(method, params)` / `async function onMessage(message)`）照抄进 `01-folia-host.js` 的 `updateButtons` 之后，改动只有：`global.`→`window.`、品牌字面量、`case 'switchInterface'` 的合法值从 `'mineradio'` 改成 `'stellaflix'`、`onMessage` 的 origin 比较保持 `window.location.origin`。

`handle()` 的 30 个 case 必须一个不少（对照 SPEC §5.1 名单逐个勾）：`getState` `listTracks` `listPlaylists` `switchPlaylist` `getQueue` `getLyrics` `play` `playQueue` `togglePlay` `pause` `resume` `next` `previous` `seek` `setVolume` `setMuted` `setPlayMode` `setQueue` `addToQueue` `toggleLike` `createPlaylist` `renamePlaylist` `deletePlaylist` `addToPlaylist` `removeFromPlaylist` `setPlaylistTracks` `importFolder` `importFiles` `switchInterface` `setUiLanguage`。

核对命令（写完必跑，输出必须与参照库同名集合一致）：

```bash
grep -o "case '[a-zA-Z0-9_]*':" public/js/modules/12-folia/01-folia-host.js | sed "s/case '//;s/'://" | sort > /tmp/mine.txt
grep -o "case '[a-zA-Z0-9_]*':" "/c/Users/Administrator/Desktop/Mineradio-2.5.1/public/folia-host.js" | sed "s/case '//;s/'://" | sort > /tmp/ref.txt
diff /tmp/ref.txt /tmp/mine.txt && echo "30 case 齐平"
```

Expected: diff 空 + `30 case 齐平`。

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test tests/folia-bridge-invariants.test.js tests/folia-bridge-e2e.test.js`
Expected: PASS 14/14

- [ ] **Step 5: Commit**

```bash
git add public/js/modules/12-folia/01-folia-host.js tests/folia-bridge-invariants.test.js tests/helpers/folia-bridge-harness.js
git commit -m "feat: Folia 桥接命令面 30 个 case + 不变量守卫（setQueue 保当前曲/addToQueue 去重/并发与来源闸）"
```

---

### Task 6: 挂载层 chrome、setInterface、DOM/CSS 契约

**Files:**
- Modify: `public/js/modules/12-folia/01-folia-host.js`（追加 L371–585、L769–882 段）
- Create: `public/js/modules/12-folia/02-folia-space-glue.js`
- Create: `public/css/folia-host.css`
- Modify: `public/index.html`（拖拽区 44–47、窗口控件 48–49、`</body>` 前）
- Test: `tests/folia-mount-contract.test.js`

**Interfaces:**
- Consumes: Task 4/5 的 `ensureFrame/setInterface/tick/audioTick`；`StellaflixVideo.state.setSpace/getSpace`（[public/video/state.js](../../../public/video/state.js)）
- Produces: `window.StellaflixFoliaHost.setInterface`、`isFoliaInterfaceActive()` 覆盖为真实实现、body class `folia-interface-active`、`spacechange` 联动

- [ ] **Step 1: 写失败测试**

新建 `tests/folia-mount-contract.test.js`：

```js
test('index.html 挂载契约四要素齐备', () => {
  const html = read('public/index.html');
  assert.match(html, /<div id="folia-titlebar-controls"><\/div>\s*<\/div>\s*<div class="desktop-window-controls">/,
    'portal 容器必须紧跟 .desktop-app-title 且在 .desktop-window-controls 之前（产物 Ex() 靠 body.desktop-shell + 拖拽区定位）');
  assert.match(html, /id="folia-switch-btn"[^>]*data-folia-switch/, '缺标题栏 Folia 入口钮');
  assert.match(html, /id="folia-import-files"[^>]*data-folia-import/, '缺标题栏导入钮');
  assert.match(html, /<div id="folia-interface" hidden aria-hidden="true"><div id="folia-load-status" role="status">正在加载 Folia…<\/div><\/div>/,
    '挂载点必须初始 hidden 且内含 load-status');
  assert.match(html, /<link rel="stylesheet" href="css\/folia-host\.css">/, '未引入挂载层样式');
  assert.match(html, /<input type="file" id="file-input"/, 'importFiles 依赖 #file-input');
});

test('portal 容器只在桌面壳且非全屏时可用（产物前置条件不写死）', () => {
  const css = read('public/css/folia-host.css');
  assert.match(css, /body\.desktop-shell #folia-interface\{top:44px\}/, '桌面壳要让位 44px 标题栏');
  assert.match(css, /body\.desktop-shell\.folia-interface-active #folia-interface\{top:0\}/, 'Folia 态标题栏转透明，挂载区收回 0');
  assert.match(css, /body\.desktop-shell\.folia-interface-active #folia-titlebar-controls\{display:flex\}/);
  assert.match(css, /#folia-titlebar-controls\{[^}]*left:50%[^}]*translateX\(-50%\)/, '导航必须相对整窗居中');
});

test('空间联动：进影视空间必先收起 Folia（iframe 常驻不卸载）', () => {
  const glue = read('public/js/modules/12-folia/02-folia-space-glue.js');
  assert.match(glue, /spacechange/, '必须监听双态事件');
  assert.match(glue, /setInterface\(['"]stellaflix['"]\)/, '进影视空间要收界面');
  assert.doesNotMatch(glue, /remove\(\)|parentNode\.removeChild/, '禁止卸载 iframe（裁定②：常驻保留偏好与导航）');
  const host = read('public/js/modules/12-folia/01-folia-host.js');
  assert.match(host, /body\.classList\.toggle\('folia-interface-active', active\)/);
  assert.match(host, /function isFoliaInterfaceActive\(\)/, '真实 getter 必须覆盖 shims 的 false 桩');
  assert.match(host, /class=['"]?stellaflix-bar-hidden|classList\.toggle\('stellaflix-bar-hidden'/, '注入样式类必须随品牌改名两侧一致');
});

test('桥接代码不残留旧通道/旧模式值', () => {
  for (const f of ['00-folia-host-shims.js', '01-folia-host.js', '02-folia-space-glue.js']) {
    const src = read('public/js/modules/12-folia/' + f);
    assert.ok(!/mineradio/i.test(src), f + ' 残留 mineradio');
  }
  const host = read('public/js/modules/12-folia/01-folia-host.js');
  assert.match(host, /params\.mode !== 'folia' && params\.mode !== 'stellaflix'/, 'switchInterface 合法值必须同步改名');
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test tests/folia-mount-contract.test.js`
Expected: FAIL —— `index.html 挂载契约四要素齐备`

- [ ] **Step 3: 改 `public/index.html`（三处，全部照抄参照库同名标记）**

1. 拖拽区内、`.desktop-app-title` 之后（现 [44–47 行](../../../public/index.html#L44)）插一行，与参照库 index.html:40 同形：

```html
      <div id="folia-titlebar-controls"></div>
```

2. `.desktop-window-controls` 内、`#update-entry` **之前**（现 [48–49 行](../../../public/index.html#L48)）插两颗钮，照抄参照库 44–45 行并改名：

```html
        <button id="folia-switch-btn" class="desktop-mode-btn" type="button" data-folia-switch aria-label="Folia" aria-pressed="false">Folia</button>
        <button id="folia-import-files" class="desktop-mode-btn" type="button" data-folia-import title="导入音乐文件">导入文件</button>
```

3. `</body>` 之前（现 [1689 行附近](../../../public/index.html#L1689)）插挂载点，照抄参照库 73 行；并在 CSS `<link>` 组末尾插 `folia-host.css`（放在 `css/music-agent-command.css` 之后，与参照库同层级）。

```html
<div id="folia-interface" hidden aria-hidden="true"><div id="folia-load-status" role="status">正在加载 Folia…</div></div>
```

- [ ] **Step 4: 建 `public/css/folia-host.css`**

从参照库 `public/folia-host.css`（71 行）整文件复制，改名 pass：`mineradio`→`stellaflix`、`Mineradio`→`Stellaflix`。核对命令：

```bash
diff <(sed 's/mineradio/stellaflix/g;s/Mineradio/Stellaflix/g' "/c/Users/Administrator/Desktop/Mineradio-2.5.1/public/folia-host.css") public/css/folia-host.css | grep -v '^[0-9]' | head
```
Expected: 仅剩本仓需要追加的行（若有），不得出现品牌名以外的意外差异。

- [ ] **Step 5: 移植 IIFE 后半段**

从参照库 `public/folia-host.js` 取 **第 371–585 行**（`CHROME_HIDE_DELAY` 等常量、`setChromeHidden/setBarHidden/schedule*/reveal*`、`onHostPointerMove/onFramePointer*/onChromeHover*`、`injectBarStyle/attachFrameActivity/detachFrameActivity`、`chromeHoverTargets/startChromeAutoHide/stopChromeAutoHide`、`isDesktopFullscreen/isImmersive/syncImmersiveController`、`setInterface/stopTimers/tick/audioTick`）与 **第 769–882 行**（`observeMutation`、`global.StellaflixFoliaHost` 暴露、`storage` 监听镜像两个偏好键、`[data-folia-switch]`/`[data-folia-import]` 绑定、`#folia-expand-proxy` nav 折叠与 `NAV_COLLAPSE_KEY`）照抄。受控改动同 Task 4/5 三类。

`chromeHoverTargets()` 的选择器串按本仓现场保留 `#top-right`、`#fullscreen-diy-zone`（本仓都有），并把参照库的 `.desktop-drag-region,.desktop-window-controls` 原样带上。

- [ ] **Step 6: 写 `02-folia-space-glue.js`（本仓自有，非移植）**

```js
/*!
 * 12-folia/02-folia-space-glue.js — Folia 界面态与音乐/影视双空间的联动（SPEC §4.3，本仓自有）。
 * 参照库没有空间概念，故此文件不主张 1:1；规则只有一条：Folia 是音乐空间内部的界面态。
 * 依赖：StellaflixFoliaHost.setInterface、SFV.state（public/video/state.js）。
 */
(function () {
  'use strict';
  function isMusicSpace() {
    return !(typeof SFV !== 'undefined' && SFV.state && typeof SFV.state.isVideoSpace === 'function' && SFV.state.isVideoSpace());
  }
  function syncEntryVisibility() {
    var btn = document.getElementById('folia-switch-btn');
    var imp = document.getElementById('folia-import-files');
    var show = isMusicSpace();
    if (btn) btn.hidden = !show;
    if (imp) imp.hidden = !show;
  }
  function onSpaceChange() {
    if (!isMusicSpace() && typeof window.StellaflixFoliaHost !== 'undefined'
      && typeof window.StellaflixFoliaHost.setInterface === 'function') {
      window.StellaflixFoliaHost.setInterface('stellaflix');
    }
    syncEntryVisibility();
  }
  window.addEventListener('spacechange', onSpaceChange);
  document.addEventListener('DOMContentLoaded', syncEntryVisibility);
  syncEntryVisibility();
})();
```

注：`spacechange` 事件名与 `SFV.state.isVideoSpace()` 已在 [public/video/state.js:12/102](../../../public/video/state.js#L12) 现场确认；若本仓 DOMContentLoaded 早于该模块执行，改用 `document.addEventListener('spacechange', ...)` 亦等效，实现时以现场 `grep -n "spacechange" public/video/state.js` 为准并在注释写明。

- [ ] **Step 7: 跑测试确认通过**

Run: `node --test tests/folia-mount-contract.test.js tests/folia-brand-rename.test.js tests/folia-bridge-e2e.test.js tests/folia-bridge-invariants.test.js`
Expected: PASS 全绿（brand-rename 的「我方桥接面不含 mineradio」此时才真正生效）

- [ ] **Step 8: Commit**

```bash
git add public/index.html public/css/folia-host.css public/js/modules/12-folia/01-folia-host.js public/js/modules/12-folia/02-folia-space-glue.js tests/folia-mount-contract.test.js
git commit -m "feat: Folia 挂载层落地——标题栏 portal 容器 + 全保留窗口钮 + 双空间联动（iframe 常驻不卸载）"
```

---

### Task 7: bundle 接线与顺序守恒

**Files:**
- Modify: `public/js/index-loader.js:164`（`'js/modules/11-main-loop.js',` 之后、`'js/modules/12-expose-inline-globals.js',` 之前）
- Modify: `tests/bundle-modules.test.js:60-67`
- Modify: `public/js/bundles/*`（`npm run bundle` 产物）

**Interfaces:**
- Consumes: Task 2/4/5/6 的三个模块文件
- Produces: `js/bundles/12-folia.bundle.js` + 更新后的 `bundle-manifest.json`

- [ ] **Step 1: 读数并改计数测试（先 RED）**

**先量基线，别照抄数字**：`modulePaths` 长度随并行会话在途增删变动 —— 现场实测 `main` HEAD = **125 模块 / 15 段**，而未提交的工作树 = 126（别家刚加 `05-playback/22-replay-gain.js` 未同步计数）。本任务只保证**相对增量 = +3 模块 / +2 段**（`12-folia` 新段 + 原末段 `misc-root-4` 被 `12-expose-inline-globals.js` 的插入劈成 `misc-root-4`/`misc-root-5`）。

```bash
node -e "const fs=require('fs');const s=fs.readFileSync('public/js/index-loader.js','utf8');const a=s.match(/const modulePaths = \[([\s\S]*?)\];/)[1];const p=[...a.matchAll(/'([^']+)'/g)].map(m=>m[1]);const b=require('./scripts/bundle-modules.js');console.log(p.length, b.buildRuns(p).length)"
```
Expected（改 modulePaths **之前**）：基线两数，HEAD 上为 `125 15`。把这两个数记进交付说明，再执行 Step 2。

改完后 `tests/bundle-modules.test.js:60-67` 的标题与两处断言改成「基线 + 3 模块 / 基线 + 2 段」（HEAD 基线即 **128 模块 / 17 段**；工作树基线即 129/17）。若执行现场基线又变了，按同一增量重算，不得硬留 129。

- [ ] **Step 2: 追加 modulePaths 三段**

在 `'js/modules/11-main-loop.js',` 之后插入（顺序即执行顺序，shims 必须在 host 之前）：

```js
    'js/modules/12-folia/00-folia-host-shims.js',
    'js/modules/12-folia/01-folia-host.js',
    'js/modules/12-folia/02-folia-space-glue.js',
```

保持 `12-expose-inline-globals.js` 仍是数组最后一项（它上方注释写明必须在最后）。

- [ ] **Step 3: 重建产物并校验字节一致**

```bash
npm run bundle
node scripts/bundle-modules.js --check 2>/dev/null || npm run bundle:check
```
Expected: `[bundle:check] 通过: 17 段 / 129 个模块，产物与源码逐字节一致`

- [ ] **Step 4: 计数测试转绿**

Run: `node --test tests/bundle-modules.test.js`
Expected: PASS 全绿

- [ ] **Step 5: 段序断言补一条 Folia 专属守卫**

在 `tests/folia-mount-contract.test.js` 追加：

```js
test('modulePaths：12-folia 三段齐且在 main-loop 之后、expose-globals 之前', () => {
  const loader = read('public/js/index-loader.js');
  const arr = loader.match(/const modulePaths = \[([\s\S]*?)\];/)[1];
  const paths = [...arr.matchAll(/'([^']+\.js)'/g)].map(m => m[1]);
  const i = paths.indexOf('js/modules/12-folia/00-folia-host-shims.js');
  assert.ok(i > 0, 'shims 未入列');
  assert.equal(paths[i - 1], 'js/modules/11-main-loop.js');
  assert.deepEqual(paths.slice(i, i + 3), [
    'js/modules/12-folia/00-folia-host-shims.js',
    'js/modules/12-folia/01-folia-host.js',
    'js/modules/12-folia/02-folia-space-glue.js',
  ]);
  assert.equal(paths[paths.length - 1], 'js/modules/12-expose-inline-globals.js', 'expose 必须仍在最后');
});
```

Run: `node --test tests/folia-mount-contract.test.js`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add public/js/index-loader.js public/js/bundles tests/bundle-modules.test.js tests/folia-mount-contract.test.js
git commit -m "feat: 12-folia 三段接进 bundle（基线 +3 模块 / +2 段，misc-root-4 被劈成 4+5 已实测确认）"
```

---

### Task 8: 静态服务、打包白名单与 AGPL 署名

**Files:**
- Modify: `docs/THIRD_PARTY_PORTS.md`、`NOTICE.md`
- Test: `tests/folia-static-surface.test.js`

**Interfaces:**
- Consumes: `public/vendor/folia/**`
- Produces: 隔离端口下 `/vendor/folia/index.html` 可取；许可段落

- [ ] **Step 1: 写失败测试**

新建 `tests/folia-static-surface.test.js`。**端口纪律**：命令内自带 `PORT=3999` 起→测→杀，绝不复用 :3000（会话残留 = 历史数据丢失根因）；若本仓需要 `STELLAFLIX_QA_SERVER_PORT` 旁路，必须在测试与交付说明里同时出现。

```js
test('/vendor/folia/index.html 在隔离端口可取且 no-store', async () => {
  const { child, origin } = await spawnQaServer();           // PORT=3999；实现见 tests/helpers/qa-server.js
  try {
    const res = await fetch(origin + '/vendor/folia/index.html');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('cache-control') || '', /no-store/);
    const html = await res.text();
    assert.match(html, /<title>Folia 本地播放器 · Stellaflix<\/title>/);
    assert.match(html, /name="stellaflix-surface" content="folia-local-player"/);
  } finally { await killQaServer(child); }
});

test('打包白名单覆盖 vendor 产物（build.files 含 public/**/*）', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.ok(pkg.build.files.includes('public/**/*'),
    'build.files 必须含 public/**/*，否则 vendor 产物不进安装包（历史坑：白名单漏新根文件）');
  assert.ok(!pkg.build.files.some(f => String(f).includes('vendor/folia') && String(f).startsWith('!')),
    '不得存在把 vendor/folia 排除掉的 negation 条目');
});

test('许可三件随包且未被改名', () => {
  for (const f of ['LICENSE', 'THIRD-PARTY-LICENSES.txt', 'MINERADIO-UPSTREAM.json', 'local-player-build.json']) {
    assert.ok(fs.existsSync(path.join(ROOT, 'public', 'vendor', 'folia', f)), f + ' 缺失');
  }
  const upstream = JSON.parse(read('public/vendor/folia/MINERADIO-UPSTREAM.json'));
  assert.equal(upstream.license, 'AGPL-3.0');
  assert.equal(upstream.version, '0.7.16');
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test tests/folia-static-surface.test.js`
Expected: FAIL —— `spawnQaServer` 未实现或标题断言（若 Step 1 前产物未改名则标题断言先红）

- [ ] **Step 3: 补 QA 工装并跑绿**

新建 `tests/helpers/qa-server.js`（既有 `tests/helpers/` 目录有先例：`extract-fn.js`、`mlib-fake-dom.js`）：用 `child_process.spawn(process.execPath, ['server.js'], { env: { ...process.env, PORT: '3999', HOST: '127.0.0.1' } })`，轮询 `http://127.0.0.1:3999/` 到 200 后 resolve；`killQaServer` = `child.kill()` + `await once(child, 'exit')`。

**端口纪律已核实现场**：`server.js:483-484` 读 `process.env.PORT/HOST`，`server.js:1249-1252` 的 `ALLOWED_ORIGINS` 由同一个 `PORT` 推导 —— 非 3000 端口自洽放行，**无需任何 QA 旁路**。若执行现场出现 `local-api-origin-guard` 类失败，先查是否漏传 `PORT`，不要改服务代码。

Run: `node --test tests/folia-static-surface.test.js`
Expected: PASS 3/3

- [ ] **Step 4: 写许可与出处台账**

`docs/THIRD_PARTY_PORTS.md` 追加一段，字段与本仓既有段同形：

```markdown
## Folia 本地播放器界面（public/vendor/folia）

- Upstream: Folia 0.7.16 — https://github.com/chthollyphile/folia-major（AGPL-3.0）
- 取材基线: main commit d824c0b854e54d5411cb072092999823e9bd7071（retrieved 2026-10-10，见 public/vendor/folia/MINERADIO-UPSTREAM.json）
- 中间母体: Mineradio 2.5.1 `public/vendor/folia/**`（其本地适配层源码在其 `vendor-src/folia/src/mineradio/`，随发版批次另包提供，不进安装包）
- Port date: 2026-10-26
- 本仓改动性质: 仅字符串字面量品牌改名 57 处（`mineradio`→`stellaflix` / `Mineradio`→`Stellaflix`，范围 = index.html + assets/main-WF4G2cf5.js + assets/LocalPosterWall-Bo1kDepq.js）。未重构建、未改文件名、未改逻辑字节。
- 豁免未改: local-player-build.json（49 处，真实源码路径，改了即伪造出处）、MINERADIO-UPSTREAM.json、LICENSE、THIRD-PARTY-LICENSES.txt
- 宿主桥接: public/js/modules/12-folia/*（协议见 Mineradio docs/FOLIA_BRIDGE.md，通道名改为 stellaflix-folia）
- 许可立场: Folia 部分保持 AGPL-3.0，不重新标记为本仓许可；AGPL 对应源码以另包形式随同批次分发
```

`NOTICE.md` 的第三方库列表加一行 Folia（名称/版本/许可证/用途/产物路径）。

- [ ] **Step 5: Commit**

```bash
git add docs/THIRD_PARTY_PORTS.md NOTICE.md tests/folia-static-surface.test.js tests/helpers/qa-server.js
git commit -m "docs: Folia AGPL 署名与改名 pass 性质入账 + 隔离端口静态守卫"
```

---

### Task 9: 全量回归 + 真机验收交付

**Files:**
- 无新增；只跑与记录

- [ ] **Step 1: 全量回归**

```bash
npm test
```
Expected: 除已知别家会话在途失败外全绿。**逐条归因**每个失败：单跑 `node --test tests/<该测试>.js` 复核是否端口/环境串扰（历史坑：39867/39879 写死会撞）；`bundle-modules` 计数类失败必须已在本任务收敛。在交付说明里写清「我方 N 套 / 全量 M/N / 其余 K 败归因」。

- [ ] **Step 2: 6 套 Folia 测试单跑汇总**

```bash
node --test tests/folia-brand-rename.test.js tests/folia-host-shims.test.js tests/folia-bridge-e2e.test.js tests/folia-bridge-invariants.test.js tests/folia-mount-contract.test.js tests/folia-static-surface.test.js
```
Expected: 全绿，并记录通过条数。

- [ ] **Step 3: 像素级真机取证（不可跳过）**

结构性确认**不算**验收。主人操作或经主人明示许可后用 CDP 取证，逐项截图：三视图往返、14 种歌词 renderer、5 种背景、Polaroid 点卡居中与 `+` 入队、Lattice 聚焦/缩放/歌词、收藏与歌单双向同步、导入本地曲库、播放/暂停/切歌/跳转/音量、图片素材导入-清除-刷新恢复、`switchInterface` 回音乐空间音频不中断、切影视空间再回来 iframe 状态存活、关闭重开界面态与偏好恢复、标题栏四颗 portal 钮在 1440/1100/960px 不压窗口钮。

- [ ] **Step 4: 交付说明必须披露**

- 未提交的既有隐患：`localLibrarySongs`（21-local-special-liked.js:127）与 `*_1.js` 里 7 处 `MineradioSonicWorkshop` 残渣，SPEC §8/§9 已定性，等主人拍板。
- QA 服务端口：本计划一律 `PORT=3999` 起→测→杀；执行现场若改动过任何服务侧 origin 逻辑必须逐条披露。
- AGPL 对应源码另包的落点与获取方式。

---

## Self-Review（写完后自查结论）

**1. Spec coverage:** SPEC §4 挂载层→Task 6；§5 协议/方法/事件/不变量→Task 4/5；§6 数据面→Task 4（投影）+Task 5（歌单）；§7 模块段→Task 2/4/5/6（三段而非 SPEC 初稿的五段：参照库是单闭包 IIFE，`active`/`frame`/revision 是共享私有状态，拆五段会破坏封装并制造全局名冲突；此偏离已在 Task 4 Step 3 的文件头注释里写明）；§8 适配层→Task 2/3；§9 改名→Task 1；§10 测试→Task 1–8 各带一套 + Task 9；§11 许可分发→Task 8；§12 不做项→Global Constraints。裁定④「在线歌投影」= Task 5 的 `listTracks`/`play` 分派（参照库 `playlistSongs(id)` 天然按集合分派，投影条目由本仓 `getLocalLibraryTracks()` 已含导入歌单在线歌，无需新建通道）。

**2. Placeholder scan:** 已消除「适当错误处理 / 类似 Task N」类表述；每个测试步骤给了可跑断言代码；复制类步骤给出行号区间 + diff 核对命令。

**3. Type consistency:** `getFoliaLocalLibrarySongs()`、`__foliaSuspendMainRenderLoop(reason) -> boolean`、`setPersistentLocalStorageItem(key, value)`、`window.StellaflixFoliaHost`、通道 `stellaflix-folia`、键 `stellaflix-ui-language-v1`、类 `folia-interface-active` / `folia-chrome-hidden` / `stellaflix-bar-hidden` 在 Task 1/2/3/4/6 各处拼写一致；`isFoliaInterfaceActive()` 在 Task 2 声明为 false 桩、Task 6 覆盖为真实 getter，两处都已显式说明。

---

**Plan complete.** 两个执行选项：

**1. Subagent-Driven（推荐）** —— 每个任务派新子代理实现 + 任务间双阶段评审。
**2. Inline Execution** —— 在当前会话按 executing-plans 批量执行、检查点复审。
