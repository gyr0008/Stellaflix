# 八期 C0 · BT 单页融合影响清单与迁移设计

- 日期：2026-12-20
- 性质：**只读文档批**（本批未改任何实现代码）
- 依据计划：`docs/superpowers/plans/2026-12-20-bt-torrentplayer-fusion.md`
- 替代关系：本文件取代七期草案 `2026-12-20-bt-only-single-nav.md` §2「现状影响面」的细化部分（计划 §7 已声明）；七期批次设计以八期为准。
- 行号口径：以下 文件:行号 均基于 **C0 执行时的工作区快照**（HEAD=`f1fc5ab` + 并发未提交 WIP），后续批次须重新核对。

## 1. 结论摘要

1. 删「汇联」的**前置依赖**是先把 mpv 播控从汇联上下文解耦为全局浮层（计划 C3）；否则 `torrent-playback`/`SPECIAL_PROTO` 会失去宿主。
2. 删「世界」会波及约 20 个 `world-*.js`、9 个 `lighthouse/*`、约 37 个 `tests/world-*.test.js`，以及 `server.js` 的 `/api/rooms`、`/api/map-tile/`、`/api/world/*` 与 `world-api.js`/`world-room-api.js`。
3. **`daily-hot-api.js` / `server.js` 的 `/api/daily-hot`、`/api/platform-charts` 不在删除范围**：其消费方是音乐态首页仪表盘（`public/js/modules/05-playback/03a-home-dashboard.js`、`04b-daily-hot.js`），与世界页无关。C5 不得顺手删。
4. `world-api.js` 疑似**僵尸模块**：`server.js:360` require 后全仓无使用点；可随 C5 一并删除（实施前再 grep 确认）。
5. `public/index.html` 的 `SFV_SCRIPTS` 与 bundle 产物存在**逐位一致性守卫**（index.html:2302-2327），删脚本必须同批重建 bundle（`npm run bundle`），否则加载回退或 `bundle:check` 失败。

## 2. 「汇联」页依赖图

| 文件 | 角色 | 被谁引用 |
|---|---|---|
| `public/video/huilian-page.js` | 页面本体：注册 router id=`discover`（:575）、挂 `SFV.huilianPage`（:573-574）、设置按钮（:512-514） | `nav.js`（NAV_ITEMS.discover）、`index.html` SFV_SCRIPTS |
| `public/video/huilian-queue.js` | 纯状态机 `SFV.huilianQueue`（:194） | `huilian-page.js`、`huilian-player-bar.js:432`（回落错误判定）、若干测试 |
| `public/video/huilian-player-bar.js` | mpv 播控条 `SFV.huilianPlayerBar`（:456） | `huilian-page.js:282-292`、`torrent-playback.js:285-316`、多个 `huilian-*` 测试 |

**拟删**：`huilian-page.js`、`huilian-queue.js`；`huilian-player-bar.js` 在 C3 抽取为全局浮层后删除原文件（或更名 `global-player-bar.js`）。
**拟保留并迁移**：bar 的 mpv overlay 控制、seek、结束事件、破坏性删除能力（见 §4）。
**其他引用**：`nav.js` NAV_ITEMS、`router.js` 页注册、`index.html` SFV_SCRIPTS 三项。

## 3. 「世界」页依赖图

- 页面：`page-world.js`（router id=`world`，:384）；依赖 `world-params/globe/pick/lighthouse-effects/poster-color/lighthouse-deck/social/ui/map-actions/data/movies/room/sync/flags/sky/ht-panel`。
- 专属 CSS：`index.html:46-47` 的 `video/lighthouse/lighthouse.css`、`video/world-ht-panel.css`。
- 一起看：`lighthouse/{config,edge-local,state,room,webrtc,sync,ui,security}.js`（9 个）。
- 服务端：`server.js:360/362` require `world-api.js`、`world-room-api.js`；`server.js:2910-2915` `/api/rooms` 与 `/api/room*`；`:2921-2967` `/api/map-tile/{z}/{y}/{x}`；`:2904-2905` `/api/world/{beacons,quakes,satellites}` REMOVED 收口。
- 热映链路：`page-world.js:73-76` 与 `:216-224` 调 `SFV.worldMovies.refresh()` 和 `detailSource.smartResumePlay()`。后者是**通用详情页能力**（`home-continue-watching.js:114`、`watch-history.js:600` 也在用），只删世界侧调用，不动 `smartResumePlay`。
- **拟删**：上述 `world-*.js`、`page-world.js`、`lighthouse/**`、两条 CSS link、`world-api.js`、`world-room-api.js`、对应端点与 `:2904` 收口块、相关 `tests/world-*.test.js`。
- `public/video/_archive/` 内的历史世界/汇联归档**不参与构建与 test runner**，保留不动（避免污染历史）。

## 4. 「边看边删」三触发点（文件:行号）

| 触发 | 位置 | 现状 | 改动 |
|---|---|---|---|
| 正常播完 | `huilian-player-bar.js:245 handleEnded` → `:251 stopStreamSeeding()`（`:237`，仅 `remove(btih,false)`） | 只停做种、留任务与文件 | eof 分支改为 `bridge.stream.remove(btih, true)`；error/quit 分支按既有口径处理（不误删） |
| 用户关闭 | `torrent-playback.js:464 api.close` → `reset()` | 只拆 UI/停轮询 | close 时对**本轮 btih** 执行 `remove(true)`；代次 ++ 防在途回调误删 |
| 换源 | `torrent-playback.js:452 start`（`reset()` 后起新代次） | 旧任务可能残留 | `start` 记录上一 btih，新代次启动前/失败重试切换时 `remove(old,true)` |

约束：仅删**本轮/本层记录的 btih**，绝不按 hash 前缀批量删；qBt 下载任务（`download.*`）不受影响；删除失败复用既有固定码 `STREAM_CLEANUP_FAILED`（`torrent-playback.js:109` 文案已就绪）。同会话内「选集」（同 torrent 切 index）不触发删除，只有离开该 torrent 才删。

## 5. 全局播放浮层设计（C3 落地草案）

现状：`torrent-playback.buildLayer()`（:177-208）已挂 `document.body`（或传入 host），接近全局；唯一障碍是 `play-orchestrator.js:162` 经 `SFV.huilianPage.handoff` 转交磁力链。

建议接口（伪代码）：

```
SFV.globalPlayer = {
  mount(host?)            // 挂到影视根容器（#sfv-browse / bodyEl），幂等
  start({candidate, candidates, view})  // 委托 torrentPlayback.start，host 固定为全局层
  close()                 // 委托 torrentPlayback.close（含边看边删）
  currentBtih()           // 供 SPECIAL_PROTO / 状态展示
}
```

- `play-orchestrator.js` 的 SPECIAL_PROTO 分支改为直连 `SFV.globalPlayer.start(...)`，删除 `SFV.huilianPage` 依赖。
- 影视态退出（`online.js`/`online-nav.js` 的 leave/goHome）时卸载全局层并触发关闭语义。
- `torrent-playback` 内部把 `layer.host` 默认改为全局宿主，`mountPlayer` 复用现有 `SFV.huilianPlayerBar.create`（C3 先把 bar 抽为不依赖汇联页的全局模块，例如 `global-player-bar.js`，保持同名导出以便最小改动）。

## 6. 设置入口新落点（C4）

现状核实：**没有现成的影视设置齿轮**。`index.html:575` 仅有 `#sfv-capsule-search-btn`（顶部右上工具排）；唯一流内核/索引器入口是 `huilian-page.js:512-514` 的「流式设置」按钮，弹层为 `SFV.streamKernelSettings.open()`（`stream-kernel-settings.js:600`，自带 `#sfv-stream-settings-modal` 遮罩）。

方案：在 `index.html` 顶部 `#top-right` 工具排（`sfv-capsule-search-btn` 同排）新增齿轮按钮，点击调用 `SFV.streamKernelSettings.open()`；C4 随删汇联同批上线。注意避开窗口拖拽区（嵌入面教训不适用于主窗口，但保持与搜索胶囊同排最稳）。

## 7. 新模块落点与职责边界（C1 / C2 暂缓项）

- `desktop/torznab/normalize.js`：Torznab XML → 归一条目（infohash/标题/做种/体积/magnet），不动。
- `desktop/torznab/rank.js`：去重 + 排序（现口径：清晰度↓ 有 hash↓ 做种数↓ 体积↓ 标题；复用 `public/video/quality/quality-core.js`）。C1 在其上叠加惩罚项与理由输出。
- `desktop/torznab/quality.js`（C1 新增）：release 门控解析（Resolution/Source/HDR/Container/Audio）、Playability 五档、`suspect_size`（2160p 且 <600MiB）、ContentKind。**独立于 `quality-core.js`**（后者冻结导出与 16 例不动）；rank.js 调用 quality.js。
- `desktop/torznab/preload-plan.js`（C2 暂缓）：若实施，纯函数计算 head=clamp(len/30,24–96MiB)+tail 2MiB 与选片（最大可播 or 剧集首集自然序）。
- 预热通道现状（C0 核实）：`torrserver-client.js:457 streamUrl(...,{preload,fromlast,play})` 与 `:292 prefetch(hash)`（显式小 Range 热通道，B3 选型）已具备；`ipc-video.js:1082` 的 `getUrl` 目前只透传 `fromlast`（:1126-1128）。若后续启用预热，只需扩 `getUrl`/`redactedStreamUrl` 的 preload 参数，无需引新内核。

## 8. 测试影响与执行要求

- **随页删除**：`tests/world-*.test.js`（约 37 个）、`tests/huilian-page-*.test.js`、`tests/huilian-queue.test.js`、`tests/huilian-mpv-exit-overlay.test.js`、`tests/huilian-overlay-bounds.test.js` 中仅服务汇联页的部分。
- **迁移保留**：mpv overlay / 生命周期 / Job Object 等**通用能力**用例必须迁到全局 bar 载体（`tests/huilian-player-bar*.test.js`、`tests/stream-kernel-b3-torrserver.test.js:408`、`tests/changcheng-batch9-state-and-log-sanitize.test.js:476`），满足「测试只增不减」。
- **改造**：`tests/helpers/huilian-harness.js`、`tests/drpy-special-protocol.test.js`（huilianPage stub → globalPlayer）；`tests/b5-torrent-playback.test.js`/`b5-torznab-candidates.test.js` 增删触发点断言。
- **bundle 一致性**：删 SFV_SCRIPTS 条目后必须运行 `npm run bundle`，并确认 `node tests/run-all.js`（含 `video-bundle-scripts.test.js`）通过；`npm run build:win` 会先 `bundle:check`。
- 本批未运行全量测试（只读文档批）；C1 起各批均需回归。

## 9. 风险与「待真机」

- 并发会话 WIP 覆盖 `nav/router/index.html/server.js/package.json/desktop/ipc-video.js`：所有提交 hunk 隔离，禁止 `-A/-u/.`。
- 删页后入口可达性、全局浮层跨页存活、边看边删时序（eof/关闭/换源）需真机验证；本环境不可得项登记「待真机」。
- 发布包：本期只改代码与 bundle，**不重打包**（计划 C6 登记体积变化后再议）。

## 10. 移交 C1 的内容

C1（候选质量分级与排序增强）不依赖删页，可立即开工；C3（全局浮层 + 边看边删）依赖本文件 §4/§5；C4 依赖 C3 + §6；C5 独立于 C3/C4，但须在 C4 之后（避免导航/脚本同时大改）。预热（C2）按默认暂缓，仅在 §7 留有通道核实结论。
