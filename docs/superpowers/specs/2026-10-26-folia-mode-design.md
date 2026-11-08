# Folia 模式移植设计（2026-10-26）

参照物：`C:\Users\Administrator\Desktop\Mineradio-2.5.1`（只读）。
本节所有「有来源」结论均已在参照库与本仓现场取证；标注「AI推理」的是设计判断。

## 1. 目标

把 Mineradio 的 **Folia 本地播放器**（第二界面态）整套移植进 Stellaflix 音乐空间：
歌词 / 悬浮唱片墙（Polaroid）/ 封面拼贴墙（Lattice）三视图、14 种原歌词 renderer、5 种本地背景、
视觉参数面板与图片素材入口，全部由宿主（Stellaflix）拥有音频、曲库、队列、歌单与持久化，
Folia 产物只作为被嵌界面通过本地 frame bridge 请求这些能力。

范围口径 = 整条垂直切片照搬参照库设计与代码（不分阶段、不做性价比裁剪）。

## 2. 已拍板的六项裁定

| # | 裁定 | 落点 |
| --- | --- | --- |
| ① | **照抄 vendor 现成产物**，不重构建 | `Mineradio-2.5.1/public/vendor/folia/**`（110 文件 / 9.3MB）整目录复制进本仓 `public/vendor/folia/` |
| ② | **音乐空间内的第二界面态**：iframe 挂主窗 DOM、标题栏入口、切换不重建音频、iframe 常驻不卸载、影视空间不受影响 | 新增 `stellaflix-folia` 模块段 + `#folia-interface` 覆盖层 |
| ③ | **产物进包 + 源码同批另包**（参照物口径） | `build.files` 已含 `public/**/*`，无需改白名单；AGPL 对应源码走另包 |
| ④ | **本地优先 + 在线歌投影** | 桥接数据面以本地曲库为主，在线歌投影成 `Track` 只读条目 |
| ⑤ | **品牌改名 = 字符串字面量改名 pass** | 复制产物后只改字符串字面量，逐处出 diff 供审；产物其余字节不动 |
| ⑥ | **标题栏形态 = 照参照库：标题栏全保留 + portal 容器** | Folia 态保留更新/音源/DIY/最小化/全屏/关闭全部钮；在拖拽区插 `#folia-titlebar-controls` 由产物 portal 四颗视图钮 |

## 3. 交付物清单

新增：

- `public/vendor/folia/**` —— 复制 + 改名 pass 后的产物（110 文件）。
- `public/js/modules/12-folia/` —— 宿主侧模块段（见 §7）。
- `public/css/folia-host.css` —— 照抄参照库 `public/folia-host.css`（71 行），改名 pass 同步。
- `docs/THIRD_PARTY_PORTS.md` 新增 Folia 段、`NOTICE.md` 新增条目。
- `tests/` 新增 6 套（见 §10）。

修改：

- `public/index.html` —— 拖拽区插 `#folia-titlebar-controls`；`.desktop-window-controls` 插 `#folia-switch-btn` / `#folia-import-files`；`</body>` 前插 `#folia-interface` 挂载点；引入 `folia-host.css`。
- `public/js/index-loader.modulePaths` + `npm run bundle` 重出产物；`tests/bundle-modules.test.js` 计数同步。
- `public/js/modules/11-main-loop.js` —— 补 `suspendMainRenderLoop` / `resumeMainRenderLoop`（同步 `11-main-loop_1.js` 双拷贝由主人另行决定，本 SPEC 默认不动 `*_1.*`）。
- `package.json` —— 仅当需要 extraResources 口径调整时才改；当前判断不需要（`build.files` 已含 `public/**/*`）。

不改：`desktop/main.js`、`desktop/preload.js`（桥接全部走渲染层，无新 IPC 通道）。

## 4. 挂载层设计

### 4.1 iframe 与生命周期

- URL：`/vendor/folia/index.html?host=stellaflix&surface=local-player-v3`。
  `host=stellaflix` 是改名 pass 后产物闸里的新值；`surface` 参数照抄参照库，作用是绕开「同 URL 命中旧缓存」，
  本仓 `server.js` 的 `serveStatic` 一律发 `no-store`（实测结论），该坑在本仓不存在，但参数保留无害。
- **宿主模式闸**：产物原文为
  `window.parent!==window && (searchParams.get('host')==='mineradio' || window.location.pathname.startsWith('/vendor/folia/'))`。
  主人已确认走**路径匹配**：本仓产物正好落在 `/vendor/folia/`（`public/vendor/` 目录已存在 cesium/deck.gl，无路径冲突），故即使 `host` 参数改名遗漏，闸仍然打开——这是本方案不需要重构建的根因。
- iframe **常驻不卸载**：首次进入 Folia 态才 `ensureFrame()`（照抄参照库惰性挂载），此后只切 `hidden`，不 `remove()`；参照库验收口径「keep the iframe mounted when switching back so settings and navigation survive」原样继承。
- 载入超时与失败态由 `#folia-load-status` 呈现（照抄参照库 `updateStatus` / `loadFailed` 逻辑）。

### 4.2 DOM 契约（宿主侧必须存在）

产物与宿主包装层引用到的宿主 id/class，逐个已取证：

| 元素 | 出处 | 本仓现状 |
| --- | --- | --- |
| `#folia-interface`（内含 `#folia-frame` + `#folia-load-status`） | folia-host.js:306/312/534 | 需新增 |
| `#folia-titlebar-controls` | 产物 `main.js` `Ex()`：`window.parent.document.getElementById(...)` | 需新增，插在 `.desktop-drag-region` 内 `.desktop-app-title` 之后 |
| `body.desktop-shell` 且**不含** `desktop-fullscreen`，且非 `document.fullscreenElement` | 同 `Ex()` 返回值前置条件 | 已有（`public/css/index.css:407`）；全屏时产物自动回退页内导航，不报错 |
| `#desktop-window-shell` | folia-host.js:332（暂停背景 video） | 已有 index.html:42 |
| `#file-input` | folia-host.js:742（`importFiles` 转发） | 已有 index.html:1684 |
| `[data-folia-switch]` / `[data-folia-import]` / `#folia-expand-proxy` / `#folia-floating-switch` / `#folia-floating-import` / `#top-right` / `#fullscreen-diy-zone` | folia-host.js:356/362/491/828/840 悬停自动隐藏靶点 | 需新增 switch/import 两颗钮；`#top-right`、`#fullscreen-diy-zone` 已有 |

### 4.3 与双态状态机的关系

- Folia 态**不是**第三个空间，而是音乐空间内部的界面态：`StellaflixVideo.state.spaceMode` 保持 `'music'`，
  仅新增 body class `folia-interface-active`（照抄参照库命名，见 `folia-host.css` 全部选择器）。
- 进入影视空间（`setSpace('video')`）时若 Folia 激活，先 `setInterface('stellaflix')` 收起，iframe 保留挂载。
- 影视空间不受影响：`video-space-active` 与 `folia-interface-active` 互斥由包装层单点保证，不往 `public/video/**` 加任何分支。
- 界面态持久化键照抄参照库字面量改名后的实际值：`stellaflix-player-interface-v1`（参照库原文 `mineradio-player-interface-v1`，folia-host.js:5；改名纪律=只对字面量做两条整体替换，不允许顺手重命名键）。产物侧实测不读这个键（`public/vendor/folia/assets/main-WF4G2cf5.js` 内 `player-interface` / `folia-interface-mode` 均 0 命中），故它纯属宿主持久化；宿主经 `setPersistentLocalStorageItem` 写入并镜像到桌面用户档。
  **注意**：该函数在本仓同样「只有调用、没有声明」（唯一命中 [05-playback/21-local-special-liked.js:82](public/js/modules/05-playback/21-local-special-liked.js#L82)，且 [05-playback/22-replay-gain.js:7](public/js/modules/05-playback/22-replay-gain.js#L7) 的注释明文写着「全仓不存在 setPersistentLocalStorageItem，引用它只会得到运行期 ReferenceError」），
  故必须在 `12-folia` 适配层内自带实现，详见 §8 隐患段。

### 4.4 沉浸/自动隐藏

参照库包装层带一整套 chrome 自动隐藏（标题栏、窗口钮、`#top-right`、DIY 区、iframe 内播放条与顶部导航），
实现细节全部照搬：注入 `<style id="stellaflix-immersive-bar-style">` 到 iframe `head`，
用 iframe `body` 上的 `stellaflix-bar-hidden` / `stellaflix-topnav-hidden` class 驱动过渡，
宿主侧 `folia-chrome-hidden` class 驱动标题栏位移（`folia-host.css:15/18/22`）。
产物内 `button[aria-label="沉浸播放"]{display:none}` 的抑制规则一并保留。

### 4.5 壁纸桌面层：暂停而非关闭（增量评审 MA-2，主人裁定）

Task 6b 曾在胶合层用 `toggleFx('wallpaperMode')` / `toggleFx('coverWallpaper')` 在进入 Folia 时**关掉**壁纸开关，
且退出时不恢复。增量评审判为破坏性缺陷（MA-2），主人裁定照参照库做「**暂停而非关闭**」。取证与整改：

- **参照库机制本就在 1:1 移植件里**（有来源）：`01-folia-host.js:363` 的
  `window.wallpaperBoardEffect.setPaused(!visible)` 位于 `setOriginalVisualsVisible` 末尾，
  而 `:546` 的 `setInterface` 调 `setOriginalVisualsVisible(!active)` —— **进、出两个边沿各调一次**，
  另有 `:577` pagehide 调 `setPaused(true)`。故 host 一行未改，缺的只是适配层那一端。
- **本仓真有暂停通道**（有来源，推翻 Task 2「grep `setPaused` 0 命中」的旧依据）：
  [cover-wallpaper-effect.js:272](public/js/cover-wallpaper-effect.js#L272) 工厂返回 `setPaused: setOverlayRenderPaused`，
  `:152` 的 `scheduleNextDraw` 已被 `overlayRenderPaused` 闸住 → 暂停对后续 `applyState` 推送耐久。
- **持久化事实更正**（有来源）：`fx.wallpaperMode` 在存与读两侧都被硬编码为 `false`
  （[04-visual-settings-persistence.js:923](public/js/modules/02-visual/04-visual-settings-persistence.js#L923) / [:412](public/js/modules/02-visual/04-visual-settings-persistence.js#L412)）→ **本就只活一个会话**；
  `fx.coverWallpaper` 才真持久化（`:926` / `:415`）。而 `toggleFx` 对 `coverWallpaper` 会走
  `saveLyricLayout({user:true})`（[07-bindings-shelf-immersive.js:424](public/js/modules/07-fx/07-bindings-shelf-immersive.js#L424)）
  → 旧胶合层关一次就**跨重启不回**，这是 MA-2 的实际损害面。
- **整改落地**：①`00-folia-host-shims.js` 的 `wallpaperBoardEffect` 由 `null` 改为真适配器，
  `setPaused` 委派 `setCoverWallpaperBoardPaused`（缺席静默跳过；`try/catch` 是唯一护栏，因 host `:363` 不包异常，
  抛出去会让整个 `setInterface` 失败）；②`18-cover-wallpaper.js` 增模块级 `coverWallpaperBoardPaused` 标志
  与 `setCoverWallpaperBoardPaused()`，并在 `ensureCoverWallpaperBoard()` 重挂新实例时**当场补挂暂停**
  （实例会被 release/ensure 重建，只推给旧实例等于静默恢复绘制）；③`02-folia-space-glue.js` 整条删除
  `suppressWallpaper()` 与进入边沿的压制分支，只保留「壁纸刚开启 → 收 Folia」这条**显示权**规则。
- **不改用户偏好**：暂停通道只动绘制，不碰 `fx.coverWallpaper`、不调 `updateFxInputs`、不落盘
  （`tests/folia-wallpaper-pause.test.js` 四条用例逐条钉住，含「暂停中卸载再重挂」与「取消暂停后重挂不被旧 flag 误压」）。
- **已知局限（与参照库同形，不擅自修）**：效果工厂内部的 `handleVisibilityChange()` 无条件调
  `setOverlayRenderPaused(document.hidden)`（本仓 [cover-wallpaper-effect.js:246](public/js/cover-wallpaper-effect.js#L246)，
  参照库 `Desktop/Mineradio-2.5.1/public/wallpaper-effect.js:246` **逐字同款**）→ Folia 期间最小化再还原，
  背景板会恢复绘制。因 Folia 覆盖层不透明，后果只是**白耗渲染**而非视觉穿帮；参照库自身即如此，
  故按 1:1 纪律保留，列入 §10 真机验收观察项。
- **适配目标唯一性（有来源）**：参照库 `app.js:45496` 的板面闸是 `fx.wallpaperMode && fx.wallpaperSurface==='board'`，
  本仓无 `wallpaperSurface`（grep 0 命中）、全仓只有一个板面工厂 `createCoverWallpaperEffect` 与一个实例
  `coverWallpaperBoardEffect`（`18-cover-wallpaper.js:67`）→ 它就是唯一真实对应物，不存在「接错板」的第二候选。
- **留作真机验收的缺口**：桌面态壁纸（`fx.wallpaperMode`，独立桌面窗口）与 Folia 同屏时的观感不由代码裁决，
  见 §10 验收清单新增项。

## 5. 桥接协议（改名后的契约）

- 通道名：`stellaflix-folia`（产物 `ar='mineradio-folia'` 与宿主 `CHANNEL` 同步改），`version: 1`。
- 报文形状与语义照抄 `docs/FOLIA_BRIDGE.md`：`request` / `response{ok,error}` / `event`；时间一律**秒**；`limit` 默认 100、钳 1–1000。
- 来源校验照抄：`message.source === frame.contentWindow && message.origin === location.origin`，不匹配直接丢。
  我方沿用参照库的精确 source+origin 双校验，不放宽为 `event.origin` 单校验。
- `switchInterface` 取值同步改名：只接受 `folia` / `stellaflix`，其余报 `INVALID_INTERFACE`（参照库校验在 folia-host.js:745）。
- 并发闸照抄：`inFlight` 去重 + 上限 64。

### 5.1 方法面（参照库实际 30 个 case，含文档表未列的 `switchPlaylist` / `setUiLanguage`）

`getState` `listTracks` `listPlaylists` `switchPlaylist` `getQueue` `getLyrics`
`play` `playQueue` `togglePlay` `pause` `resume` `next` `previous` `seek`
`setVolume` `setMuted` `setPlayMode` `setQueue` `addToQueue` `toggleLike`
`createPlaylist` `renamePlaylist` `deletePlaylist` `addToPlaylist` `removeFromPlaylist`
`setPlaylistTracks` `importFolder` `importFiles` `switchInterface` `setUiLanguage`

（`switchPlaylist` 与 `setUiLanguage` 是参照库 case 表实际提供、`docs/FOLIA_BRIDGE.md` 方法表未列的两个入口，一并保留。）

### 5.2 事件面（7 个，全部照抄节流语义）

- `state`：Folia 激活时每 200ms 轻量状态，不带整库/整队列。
- `libraryChanged` `{revision}` / `queueChanged` `{revision}` / `tracksChanged` `{updates}` / `lyrics` / `visibility{active}` / `audio{frequency:Uint8Array,sampleRate,fftSize}`。
- `audio` 复用我方现有 `analyser`（[00-state/00-core-stores.js](public/js/modules/00-state/00-core-stores.js) 的 `window.audioCtx`/`analyser` 现场），**不新建第二个音频图**；参照库只发频域字节、不发时域。
- 封面：`getState` 里的当前封面若为 `data:image/...`，走一次性 `Blob` URL lease（参照库 folia-host.js:45/57），避免 200ms 心跳重复搬字节；目录页沿用既有缩略图 URL。

### 5.3 不变量（逐条来自参照库，实现时不得松动）

- `setQueue` 永远保留当前已加载曲对象与其音频位置；若 `trackIds` 漏掉当前曲，结果队列首位补回；`currentIndex` 仅在未加载媒体时生效。
- `addToQueue` 原子追加、按稳定 ID 去重、不启动也不重启音频；空队列追加不自动播放。
- 切视图/切界面态不创建 `Audio`/`AudioContext`，只替换视觉组件。
- 读方法返回投影数据，绝不外泄 live song 对象或音频 Blob。

## 6. 数据面：本地优先 + 在线投影（裁定④）

- `listTracks` 默认集合 = 本地曲库（`getLocalLibraryTracks()` 路线，见 §8 隐患条目）。
- 内置歌单：`library`（全部）、`special-liked`（收藏，接我方 [21-local-special-liked.js](public/js/modules/05-playback/21-local-special-liked.js) 的 `readSpecialLikedSongRefs` / `writeSpecialLikedSongRefs` / `syncLocalLibraryDbFavorite`）；用户歌单用不透明 `local-playlist:*` ID，接 `window.localPlaylistStore`（[03b-local-playlist-store.js:280](public/js/modules/05-playback/03b-local-playlist-store.js#L280)，已提供 list/get/create/rename/remove/addSong/removeSong/resolveSongs/songRef/save/load）。
- **在线歌投影**：在线/音源歌曲在 Folia 墙上投影为只读 `Track`（`filePath` 留空串、`format` 取源标注、`cover` 走投影 URL），
  允许浏览与点击播放，但**不进本地曲库持久化、不参与 `importFiles`**；投影条目 `id` 用稳定投影键，保证收藏/队列往返一致。AI推理：这是「投影」而非「镜像」，参照库本地播放器无在线目录，此处是裁定④的必要适配，不改动产物代码，只在宿主 `listTracks`/`play` 里分派。
- 无音频文件路径的投影条目在 Lattice/Polaroid 上的「本地文件信息」面板显示为空，不报错。

## 7. 宿主侧模块段（`public/js/modules/12-folia/`）

照抄参照库单文件 `public/folia-host.js`（882 行）的职责。**定稿为三段而非初稿的五段**（10-26 写计划时改判，已同步进计划）：
参照库整体是一个 `(function (global) {...})(window)` 闭包，`active`/`frame`/四个 revision/封面 lease 表都是**共享私有状态**；
拆成五个拼接文件会破坏封装，并把 `call`/`clamp`/`fail`/`post`/`event`/`getState`/`tick` 这类短名直接暴露进 126 模块的全局作用域造名冲突。
本仓惯例允许模块内部自带 IIFE（见 [03b-local-playlist-store.js:6](../../public/js/modules/05-playback/03b-local-playlist-store.js)）。

| 文件 | 承载 |
| --- | --- |
| `00-folia-host-shims.js` | §8 全部缺失宿主符号的适配层（**集中一处，便于逐条核对**；桥接核心不依赖参照库缺失函数） |
| `01-folia-host.js` | 参照库 IIFE 1:1（改名后）：`CHANNEL`/来源校验/`inFlight` → 投影与分页 → 30 个 case 命令面 → `ensureFrame`/`setInterface`/`tick`/`audioTick` → 悬停自动隐藏与 `#folia-load-status` |
| `02-folia-space-glue.js` | 本仓自有（参照库无空间概念，不主张 1:1）：`spacechange` 联动、入口钮仅音乐空间可见、影视空间进入前收界面 |

分段位置固定在 `11-main-loop.js` 之后、`12-expose-inline-globals.js` 之前，实测 `buildRuns` 的**相对增量 = +3 模块 / +2 段**（`12-folia` 新增一段，原 `misc-root-4` 被劈成两段）；绝对数随基线浮动：`main` HEAD 125/15 → 128/17，当前工作树 126/15 → 129/17。

## 8. 适配层：本仓缺失的宿主符号

参照库 `folia-host.js` 对宿主符号有两类消费：**36 个 `global.*` 直读**与 **44 个 `call('name')` 动态调用**。
逐名 grep 本仓后：直读类缺 **11** 个（`MineradioFoliaHost` 为改名项、`uiLanguage` 全仓仅在注释里被声明为「本仓没有」），
动态调用类缺 **17** 个，两集不重叠，合计 **28 个**本仓没有的宿主符号，全部落在适配层。
（另有 `localLibrarySongs` / `setPersistentLocalStorageItem` 两个符号**字面命中但全仓无声明**，不计入 28，见本节末隐患段。）
下表覆盖其中 27 个；第 28 个 `MineradioFoliaHost` 是包装层对外挂载名，落点在 §9 改名清单第 7 条。
表中 `cloneSong` 本仓已有，一并列出只因它和 `cloneSongList` 成对，实现时只需补后者。

| 缺失符号 | 适配落点 |
| --- | --- |
| `readLocalPlaylists` / `writeLocalPlaylists` / `localPlaylistById` / `localPlaylistSongs` / `renameLocalPlaylist` / `deleteLocalPlaylist` / `getLocalPlaylistSongLookup` | 包 `window.localPlaylistStore` 的七个薄 shim（键与 `songRef` 语义原样） |
| `refreshLocalPlaylistSurfaces` / `setLocalPlaybackPlaylistSelection` / `selectLocalPlaybackPlaylistSource` / `localLibraryPlaybackSelection` / `localPlaybackPlaylistSourceName` | 复用 `03a-home-dashboard` / `14-player-controls` 已有的歌单面板刷新入口；无源选择 UI 时以「本地曲库」为唯一源名返回常量 |
| `markQueueContentChanged` | 递增宿主 `queueRevision` 并派 `queueChanged` |
| `schedulePlaybackProgressUi` | 转发到 `06-lyrics/04-progress-seek.js` 既有进度刷新路径（该文件已持有节流闸） |
| `cloneSongList` / `cloneSong` | 参照库同语义浅拷贝（`cloneSong` 本仓已有，`cloneSongList` 补一行 map） |
| `suspendMainRenderLoop(reason)` / `resumeMainRenderLoop(reason)` | 在 `11-main-loop.js` 补一对布尔闸，形状照抄参照库 app.js:47648-47670：置位→取消排帧→`renderPerfState.mode='suspended'`；`resume` 前置检查「Folia 激活 / 深后台」双双拒启。与参照库一致用**单布尔**，不做 reason 计数（AI推理：参照库即布尔，reason 只用于 debug 日志，不引入新语义） |
| `setUiLanguage` / `uiLanguage` / `uiText` / `refreshFoliaUiLanguage` | 本仓无 i18n 表：`setUiLanguage` 落 localStorage 键 `stellaflix-ui-language-v1`（产物 `main.js` 末尾读该键决定 `zh-CN`/`en`）并写 `document.documentElement.lang`；`uiText` 提供恒等查表返回中文串 |
| `backupPersistentUiState(patch, opts)` | **不是装饰**：参照库用它把 iframe 的两个视觉偏好键（`*-local-visuals-v1` / `*-local-lattice-v1`）镜像进桌面用户档备份（folia-host.js:809-813 的 `storage` 监听）。本仓正是「端口跳变 → localStorage origin 变化 → 数据消失」的历史受害项目，故适配层必须提供真实实现 = 走本仓既有桌面持久化通道（`desktopShellSettings` / fx autosave，见 [02-visual/04-visual-settings-persistence.js](public/js/modules/02-visual/04-visual-settings-persistence.js)），不得写成 no-op |
| `releaseIdleGuideCanvasResources` | no-op（本仓无视觉引导，10-17 已整套删除） |
| `isFoliaInterfaceActive` | 包装层自身状态 getter |
| `wallpaperBoardEffect` | **真适配器（MA-2 整改后）**：只含 `setPaused(bool)`，委派 [02-visual/18-cover-wallpaper.js](public/js/modules/02-visual/18-cover-wallpaper.js) 的 `setCoverWallpaperBoardPaused`（只停绘制，不改偏好、不落盘）。消费点是 1:1 移植件 `01-folia-host.js:363`（由 `:546` 的 `setInterface` 进出两向各调一次）与 `:577`（pagehide）。Task 2 曾裁定挂 `null`，依据「本仓 grep `setPaused` 0 命中」——该 grep 是漏的（[cover-wallpaper-effect.js:272](public/js/cover-wallpaper-effect.js#L272) 工厂确实返回 `setPaused`），裁定已作废，见 §4.5 |
| `normalizeLocalPlaylistKind` / `normalizedLocalPlaylistKind` | 落 `03b-local-playlist-store` 的 kind 归一口径 |
| `shuffledPlayQueueArrays` | 复用 `14-player-controls.js:661 shuffleQueue()` 产出的洗牌数组，适配层只读不重排 |

**已发现隐患（移植不得重复，且必须自带实现）**：本仓有两个符号**只有调用点、没有任何声明**——

1. `localLibrarySongs`：参照库 folia-host.js 裸读它；本仓 [21-local-special-liked.js:127](public/js/modules/05-playback/21-local-special-liked.js#L127) 同样裸读，全仓无声明（只在测试 vm 里注入），浏览器真实路径会 `ReferenceError`。
   桥接层一律改用已存在的 `getLocalLibraryTracks()` / 本地曲库 getter，不引入裸读。
2. `setPersistentLocalStorageItem`：见上，连别家模块的注释都写明它不存在，但 21 仍在调用它。
   适配层在 `12-folia` 内提供**唯一声明**（写 localStorage + 经 `backupPersistentUiState` 镜像桌面用户档）。bundle 段序上 `12-folia` 晚于 `05-playback`，但两者都是运行期调用，后声明不影响 21 的既有行为。

新增守卫测试：断言 `12-folia/*` 与 `public/css/folia-host.css` 内不出现裸 `localLibrarySongs`，且 `setPersistentLocalStorageItem` / `backupPersistentUiState` 在全仓各恰有一处声明。
（这两处既有缺陷是否顺手修 21 的调用点需主人另行拍板，本 SPEC 不擅自扩大改动面。）

### 8.1 执行期口径更正（Task 5a/5b 取证，有来源）

本节开头的「44 个 `call('name')`」是**按字面量 `call('` 扫描**得到的，实测漏了两类：
`agent-music-tools.js:1492` 一类 IIFE 私有的同名实现（不是全局声明，不能算「本仓已有」），
以及 `01-folia-host.js:722` 的三元动态名 `call(method === 'addToPlaylist' ? 'addSongToLocalPlaylist' : 'removeSongFromLocalPlaylist', ...)`。
改按**全实参扫描**后真名为 **46 个**，其中适配层承接 21 个、其余 25 个由本仓既有模块提供；
逐名账目与两条陷阱分类规则钉在 `tests/folia-bridge-call-surface.test.js`，上表的 28 个口径仅作历史留痕。

### 8.2 已知缺口：观察器目标 4 个符号本仓无对应物（Task 5e 评审 M2 登记）

`01-folia-host.js` 的 `observeMutation` 照抄参照库，共观察 10 个宿主符号；其中 4 个本仓**不存在**，
`observeMutation` 在符号非函数时静默 return（参照库原文即如此），故不改 1:1 移植面：

| 符号 | 参照库职责 | 本仓现状 | 实际影响 |
| --- | --- | --- | --- |
| `invalidateLocalPlaylistSongLookup` | 歌单曲目查找缓存失效 | 本仓 `03b` 无同类缓存（grep 0 命中） | 无 —— 没有需要失效的缓存 |
| `refreshLocalMetadataUi` | 元数据改后刷列表 | 对应机制是 `applyLocalMetadataTags`（`04-shelf/11-local-track-map.js:606`）+ `refreshHomeDashboardLocalMusic`，无同名钩子 | `tracksChanged` 的 track-metadata 通路不触发 |
| `scheduleLocalAssetUiRefresh` | 资产缓存异步刷 UI | 本仓资产层是 key/digest 工具（`04-shelf/12-local-cache-bridge.js`），无调度器 | track-asset 通路不触发 |
| `applyLocalAssetCacheToSong` | 把缓存资产写回 song 对象 | 同上，无同名实现 | track-cover/asset 通路不触发 |

后果边界（AI推理）：Folia 打开期间在本仓改元数据/封面，不会立刻增量推给被嵌侧；
但**歌单成员与曲池**这两条实际失效路径已由 Task 5e 的 M1 修复接管（落盘统一经 `window.writeLocalPlaylists`，
宿主 wrapper 的 `libraryRevision++` / `playlistMembership.clear()` 生效），`listTracks` 立即可见，故不影响主流程。
不在本 SPEC 范围内为凑观察器伪造空实现；若日后要做到参照库同等实时性，须先在本仓建真实的元数据/资产刷新钩子再挂名。

## 9. 品牌改名 pass（裁定⑤）

**做法**：产物整目录复制后，只对 `index.html` + `assets/*.js` 做字符串字面量替换，其余字节（含哈希文件名）一律不动，不重构建。
逐处输出 diff 供主人审阅。

实测字面量分布（`grep -roi mineradio public/vendor/folia` 全量 107 处，按文件精确计数）：

| 文件 | 出现次数 | 处理 |
| --- | --- | --- |
| `assets/main-WF4G2cf5.js` | 54 | 改名 |
| `index.html` | 2 | 改名（`<title>` 与 `<meta name="mineradio-surface">`；已核实该 meta 无任何代码读取） |
| `assets/LocalPosterWall-Bo1kDepq.js` | 1 | 改名（存储键 `mineradio-folia-local-lattice-v1`） |
| `local-player-build.json` | 49 | **豁免**：构建清单记录的是 `src/mineradio/*` 真实源码路径，改名等于伪造出处记录 |
| `MINERADIO-UPSTREAM.json` | 1 | **豁免**：上游出处记录 |
| `LICENSE` / `THIRD-PARTY-LICENSES.txt` | 0 | **豁免**：AGPL 署名（实测本就不含该字面量，列此防误删） |

改名侧合计 57 处（54 + 2 + 1），豁免 50 处（49 + 1）。

改名分类清单（逐类两侧同步，缺一即断链）：

1. 桥通道：`mineradio-folia` → `stellaflix-folia`（产物 `ar=` 与宿主 `CHANNEL`）。
2. 宿主模式闸：`get('host')==='mineradio'` → `'stellaflix'`；URL 参数与 `switchInterface{mode}` 同步（宿主 case 校验同改）。
3. 存储键 5 个：`mineradio-folia-local-visuals-v1` / `mineradio-folia-local-lattice-v1` / `mineradio-folia-visual-assets-v1` / `mineradio-folia-diagnostics-v1` / `mineradio-ui-language-v1` → `stellaflix-*` 同名后缀。
4. DOM 钩子：`documentElement.dataset.mineradioActive`（产物自有，自洽改名）；`body.mineradio-bar-hidden` / `mineradio-topnav-hidden` / `#mineradio-immersive-bar-style`（宿主 js + 注入 CSS 同一文件内自洽改名）。
5. 面向用户的品牌文案与 i18n 命名空间：`mineradio:{...}` 三个语言包、`Mineradio 共享播放` / `Return to Mineradio` / `navigate-mineradio` 命令 id、诊断导出文件名 `mineradio-folia-diagnostics.json` → 全部 `Stellaflix` / `stellaflix-*`。
6. 频谱种子 `seed:'mineradio-local'` → `stellaflix-local`（仅视觉种子，改名无副作用）。
7. 宿主包装层对外挂载名 `window.MineradioFoliaHost`（参照库 folia-host.js 定义、本方模块自读自写）→ `window.StellaflixFoliaHost`。
   参照库另读 `global.MineradioSonicWorkshop`：本仓该名字**只存在于 `*_1.js` 双拷贝**（现场取证见下），非本次改名对象，桥接层不引用它。

**守卫测试范围必须避开既有双拷贝残渣（重要，有来源）**：实测 `MineradioSonicWorkshop` 字面量在本仓出现在
`public/js/modules/02-visual/07-lyrics-palette-text-utils_1.js`、`07-fx/02-accent-background-controls_1.js`、
`07-fx/04-preset-grid-uniforms_1.js`、`07-fx/07-bindings-shelf-immersive_1.js`、`11-main-loop_1.js`、
`public/sonic-workshop-preset_1.js`、`scripts/quick-check_1.js` 七处，全部是 `*_1.*` 双拷贝。
按长期约束「绝不编辑 `*_1.js`」，全树扫描会因这些文件永远红。
故 §9 两条守卫测试的扫描范围锁定为：`public/vendor/folia/**`（豁免上表四件）+ `public/js/modules/12-folia/*` +
`public/css/folia-host.css` + `public/index.html`；`*_1.*` 残渣属既有状况，是否清理另行拍板。

**两条守卫测试**：
- `tests/folia-brand-rename.test.js`：上段锁定的扫描范围内，不区分大小写匹配 `mineradio` 必须为 0（豁免文件除外）。
- `tests/folia-bridge-e2e.test.js`：夹具模拟 iframe（同 channel/同 `host` 参数与路径闸两条各测一次）跑一遍 `getState`→`play`→`setQueue`→`addToQueue`→`switchInterface`，改名后仍全通；并断言旧通道名 `mineradio-folia` 报文被拒。

## 10. 测试与验收

新增 6 套（均走本仓既有 `vm.runInNewContext` 工装，端口测试一律 `PORT=3999` 同命令起→测→杀）：

1. `folia-brand-rename.test.js`（§9）
2. `folia-bridge-e2e.test.js`（§9）
3. `folia-bridge-invariants.test.js`：`setQueue` 保当前曲与位置、`addToQueue` 去重不重启、`limit` 钳位、时间单位秒、来源校验拒异源、`inFlight` 上限。
4. `folia-host-shims.test.js`：§8 的 28 个符号（表内 27 + §9 挂载名）逐个可调用且语义有断言（尤其 `suspend`/`resume` 与 Folia 激活拒启、`localPlaylistStore` 七 shim 往返、`backupPersistentUiState` 真实落盘）。
5. `folia-mount-contract.test.js`：`index.html` 含 `#folia-interface` / `#folia-load-status` / `#folia-titlebar-controls`（且落在 `.desktop-drag-region` 内）/ `[data-folia-switch]`；`spacechange` 进影视空间自动收起；bundle 段序与计数守恒。
6. `folia-static-surface.test.js`：`/vendor/folia/index.html` 在隔离端口 200 + `no-store`；产物闸路径匹配成立；`build.files` 覆盖 vendor 目录的断言（防白名单漏新根文件的历史坑）。
   MA-1 追加：3999 被陌生实例占着时 `spawnQaServer()` 必须拒起（复用 `desktop/port-lock.js` 的 netstat 解析层比对监听者 PID），
   且归属判定 **fail-closed**（取不到 PID 也拒），拒绝报错不得被轮询 `catch` 吞掉。

后续追加（不在原 6 套口径内）：`folia-host-port-fidelity.test.js`（1:1 区间/白名单/段账）、
`folia-bridge-call-surface.test.js`（`call(` 全实参扫描，真名 46）、
`folia-wallpaper-pause.test.js`（§4.5 暂停通道四条：双向转发、重挂补挂、取消暂停后不误压、只动绘制不落盘）。

真机验收（需主人操作，至少覆盖参照库同口径）：三视图往返、14 renderer + 5 背景逐个显示、Polaroid 点卡居中/`+` 入队、Lattice 聚焦与缩放、收藏与歌单双向同步、导入本地曲库、播放/暂停/切歌/跳转/音量、图片素材导入/清除/刷新恢复、`switchInterface` 回音乐空间后音频不中断、切影视空间再回来 iframe 状态存活、关闭重开后界面态与视觉偏好恢复。
MA-2 新增两项：①**开着封面壁纸背景板进 Folia 再退出**，退出后背景板必须自行恢复绘制，且设置面板里的开关状态与重启后都未被改动；
②**桌面态壁纸（完整桌面模式）与 Folia 同屏**的观感由主人裁决（代码只保证「壁纸刚开启 → 收 Folia」这条显示权规则）；
附带观察项：Folia 期间最小化再还原，背景板会因工厂内 visibility 钩子恢复绘制（§4.5 已知局限，参照库同形）。
验收须像素级取证（截图/CDP），不接受「结构性确认」。

## 11. 许可与分发（裁定③）

- Folia 上游 `AGPL-3.0`（`MINERADIO-UPSTREAM.json` 记录 version 0.7.16、commit `d824c0b…`、取材 2026-10-10）。产物内 `LICENSE` + `THIRD-PARTY-LICENSES.txt` + 上游记录三件随 `public/vendor/folia/` 进包，不改写、不重新标记为我方许可。
- `docs/THIRD_PARTY_PORTS.md` 新增段：Upstream / revision / License / port date / 本次改名 pass 的性质（字符串字面量替换，不改逻辑）与豁免清单。
- **对应源码另包**：参照物 `vendor-src/folia`（45MB，含上游源码 + `src/mineradio/*` 本地适配层 + 锁文件）整体作为独立归档随发版批次提供，不进安装包 `build.files`（AI推理：安装包体积与 AGPL「完整源码」义务分层满足，与参照库「二进制包不能代替可重建源码材料」同口径）。
- 本仓无 CSP（实测），iframe / blob: / data: 均不受限；无需新增 CSP 段落。

## 12. 明确不做

- 不重构建 Folia 产物、不改产物内任何非字面量字节。
- 不引入 Folia 上游的 Electron/Docker/同步服务/在线 provider/登录/Navidrome/OBS/Stage/Folium 模组。
- 不在 `desktop/**` 加 IPC 通道；不建第二个音频图。
- 不动 `*_1.js` / `*_1.css` / `*_1.html` 双拷贝。
- 不把参照库任何硬编码密钥/站点规则带进包。
- 不改 `localLibrarySongs` 裸读既有缺陷（另行拍板），只保证移植不重复该模式。
