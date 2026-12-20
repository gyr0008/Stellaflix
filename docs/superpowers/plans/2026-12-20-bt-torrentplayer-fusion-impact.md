# 八期 C0 · BT 单页融合影响清单与迁移设计

- 日期：2026-12-20
- 性质：**只读文档批**（本批未改任何实现代码）
- 依据计划：`docs/superpowers/plans/2026-12-20-bt-torrentplayer-fusion.md`
- 替代关系：本文件取代七期草案 `2026-12-20-bt-only-single-nav.md` §2「现状影响面」的细化部分（计划 §7 已声明）；七期批次设计以八期为准。
- 行号口径：以下 文件:行号 均基于 **C0 执行时的工作区快照**（HEAD=`4e16c02` + 并发未提交 WIP）。后续批次须重新核对。
- 评审状态：已通过双子评审（正确性无 P1；范围评审 2×P1、6×P2、6×P3），本版为**返修后 v2**，吸收情况见 §11。

## 1. 结论摘要

1. 删「汇联」的**前置依赖**是先把 mpv 播控从汇联上下文解耦为全局浮层（计划 C3）；否则 `torrent-playback`/`SPECIAL_PROTO` 会失去宿主。
2. 删「世界」会波及约 20 个 `world-*.js`、`lighthouse/**`（8 js + 1 css）、约 38 个 `tests/world-*.test.js`、`server.js` 端点、`world-api.js`/`world-room-api.js`，以及 `public/vendor/` 下**约 17MB 世界专属资产**（cesium/deck.gl/hearthere/maplibre/maptiler/loaders）。
3. **`daily-hot-api.js` / `server.js` 的 `/api/daily-hot`、`/api/platform-charts` 不在删除范围**：消费方是音乐态首页仪表盘（`public/js/modules/05-playback/03a-home-dashboard.js:2354`、`04b-daily-hot.js:239`）。C5 不得误删。
4. `world-api.js` 为**僵尸模块**：`server.js:360` require 后全仓零使用点（含 tests），可随 C5 删除。
5. `public/index.html` 的 `SFV_SCRIPTS` 与 bundle 产物存在逐位一致性守卫（:2302-2327），删脚本必须同批 `npm run bundle`；bundle 产物不入库（`.gitignore:108`），构建时 `bundle:check` 会校验。
6. 两个必须主人拍板的语义变更：SPECIAL_PROTO 磁力链删页后的去向（§5）；退出应用时的任务清理（§9）。

## 2. 「汇联」页依赖图

| 文件 | 角色 | 被谁引用 |
|---|---|---|
| `public/video/huilian-page.js` | 页面本体：自注册 router id=`discover`（:575）、挂 `SFV.huilianPage`（:573-574）、设置按钮（:512-514） | `nav.js` NAV_ITEMS.discover、`online-nav.js:166-167` case、`index.html` SFV_SCRIPTS |
| `public/video/huilian-queue.js` | 纯状态机 `SFV.huilianQueue`（:194），含回落谓词 `isStreamFallbackError`/`makeAddParams` | `huilian-page.js`、`huilian-player-bar.js:432`、若干测试 |
| `public/video/huilian-player-bar.js` | mpv 播控条 `SFV.huilianPlayerBar`（:456） | `huilian-page.js:282-292`、`torrent-playback.js:285-316`、多个 `huilian-*` 测试 |

注：`router.js` 只提供注册机制，**不含** discover/world 条目（页面自注册）。`torrent-playback.js` 对 `huilianQueue` 仅注释提及（:9/:12/:20），真实调用点是 bar:432。

**拟删**：`huilian-page.js`、`huilian-queue.js`；`huilian-player-bar.js` 在 C3 抽取为全局浮层后删除原文件（或更名 `global-player-bar.js`）。
**拟保留并迁移**：bar 的 mpv overlay 控制/seek/结束事件/破坏性删除；`isStreamFallbackError`/`makeAddParams` 迁到全局 bar 或新 `bt-fallback.js`（§7）。

## 3. 「世界」页依赖图

- 页面：`page-world.js`（自注册 router id=`world`，:384）；依赖 `world-params/globe/pick/lighthouse-effects/poster-color/lighthouse-deck/social/ui/map-actions/data/movies/room/sync/flags/sky/ht-panel`（约 20 个）。
- **index.html 注册**：SFV_SCRIPTS 中 `lighthouse/config.js`(:2148)、`lighthouse/security|edge-local|state|room|webrtc|sync|ui`(:2210-2216)、`world-params…world-ht-panel`(:2217-2233)、`page-world.js`(:2234)；另有 ESM 入口 `:2379 <script type="module" src="video/world-globe-esm.js">`（删页必须同删，否则残留必然 404 的 module）。
- **CSS**：`<link>` `video/lighthouse/lighthouse.css`(:46)、`video/world-ht-panel.css`(:47)；作用域死规则 `public/css/index.css:652-767`（`body.sfv-world-page` 约 20 条）、`public/video/player.css:1706-1719`。
- **vendor 资产**（仅世界链引用，合计约 17MB）：`public/vendor/{cesium 11.8MB, deck.gl 1.7MB, hearthere 0.9MB, maplibre 1.0MB, maptiler 1.6MB, loaders 0.06MB}`。引用点：`world-globe.js:42-52`、`world-globe-esm.js:39-41`、`world-lighthouse-deck.js:59`、`public/world-globe-harness.html`、`public/world-m0-webgl-harness.html`。删资产前需处理 `vendor/maptiler/LICENSES.md` 与 NOTICE 口径。
- 一起看：`lighthouse/`（8 js + lighthouse.css）。
- 服务端：`server.js:360/:362` require `world-api.js`/`world-room-api.js`；`:2910-2917` `/api/rooms` 与 `/api/room*`；`:2919-2970` `/api/map-tile/{z}/{y}/{x}`；`:2904-2905` `/api/world/{beacons,quakes,satellites}` REMOVED 收口（按整块删，勿按锚点行硬删）。
- 热映链路：`page-world.js:73-76`、`:216-224` 调 `SFV.worldMovies.refresh()` 与 `detailSource.smartResumePlay()`。后者是**通用详情页能力**（`home-continue-watching.js:114`、`watch-history.js:600` 也在用），只删世界侧调用，不动 `smartResumePlay`。
- **拟删**：上述 `world-*.js`、`page-world.js`、`lighthouse/**`、两条 `<link>` 与作用域 CSS、`world-globe-esm.js`、`:2379` module、`world-api.js`、`world-room-api.js`、对应端点、dev harness html（`public/world-globe-harness.html`、`public/world-m0-webgl-harness.html`）、世界专属 vendor、相关 `tests/world-*.test.js`。
- `public/video/_archive/` 历史归档**不参与构建与 test runner**，保留不动；完成判据中的 grep 必须排除 `_archive/` 与 `docs/`。

## 4. 「边看边删」触发点（文件:行号）

| 触发 | 位置 | 现状 | 改动 |
|---|---|---|---|
| 正常播完 | `huilian-player-bar.js:245 handleEnded` → `:251 stopStreamSeeding()`（`:237-240`，`remove(btih,false)`） | 只停做种、留任务与文件；随后弹「已播完」面板（给删/留两钮） | eof 分支改为 `bridge.stream.remove(btih, true)`；**删掉该完成面板**（否则「已自动删却又问是否删」自相矛盾） |
| 用户关闭 | `torrent-playback.js:464 api.close` → `reset()`；关闭钮 title「关闭（保留任务）」（:190） | 只拆 UI/停轮询 | close 时对本轮 btih `remove(true)`；title 改为「关闭并删除任务」；bar 的「仅关闭」`keepOnly()`（:314）语义并入 close |
| 换源（BT→BT） | `torrent-playback.js:452 start`（`reset()` 后起新代次） | 旧任务可能残留 | start 记录上一 btih，新代次启动前 `remove(old,true)` |
| 换源（BT→非 BT） | `detail-source.js:130-146 switchPlaybackSource`：非 torznab 分支直接走 `doPlayEpisode` 等 | **无任何 torrentPlayback.close 调用**（全仓仅 :140/:919 两处 start） | 非 torznab 分支先 `globalPlayer.close()` 再切源 |
| 离开详情页（未切源） | — | — | **不删**：全局层跨页存活（否则与 §5 目标冲突）；仅显式关闭/切源/退出影视态删 |

约束：仅删**本轮/本层记录的 btih**，绝不批量；qBt 下载任务（`download.*`）不受影响（`stream.delete` 只打 TorrServer `client.remove(taskId)`，`ipc-video.js:1042-1079`，且对缺失任务幂等返回 ok）；删除失败复用固定码 `STREAM_CLEANUP_FAILED`（`torrent-playback.js:109`）。

## 5. 全局播放浮层设计（C3 落地草案）

现状：`torrent-playback.buildLayer()`（:177-208）已挂 `document.body`（或传入 host）；障碍是 `play-orchestrator.js:162` 经 `SFV.huilianPage.handoff` 转交，而 handoff 实为「填输入框→onAdd→submitParams」（`huilian-page.js:451-462`），是**入队不自动播**。

建议接口（伪代码）：

```
SFV.globalPlayer = {
  mount(host?)                              // 默认 document.body，幂等
  start({candidate, candidates, view})      // 委托 torrentPlayback.start
  startMagnet(magnet, {name?, view?})       // 合成最小 candidate 后走 start（见下）
  close()                                   // 委托 torrentPlayback.close（含边看边删）
  currentBtih()
}
```

- **挂载位置取 `document.body`**，不要挂 router host（`router.go/leave` 会 `host.innerHTML=''`，`router.js:50-57`），否则切页静默清空且不触发删除。
- 退出清理钩子：`online-nav.js:373-400 close()` 目前只做 `router.leave()+destroyDetail()`，需补 `globalPlayer.close()`；spacechange 分支（`:119-122`）已调 close，同一路径生效。删除幂等，重复调安全。
- `play-orchestrator.js` SPECIAL_PROTO 分支改直连 `SFV.globalPlayer.startMagnet(...)`，删除 `SFV.huilianPage` 依赖，并同步删改 toast 文案（`:163-164` 现写「影视『汇联』页看进度」，删页后成死文案）。
- **待主人确认（行为变更）**：SPECIAL_PROTO 是应用内规则解析出的可播 magnet，原语义＝静默入队去汇联看进度。删页后两案：A＝合成候选并**直接起播**（推荐，等价用户已选中该链接）；B＝不入队，提示去详情页多源面板选源。C3 实施前需拍板。

## 6. 设置入口新落点（C4）

现状核实：**没有现成的影视设置齿轮**。`index.html:575` 顶部右上工具排有 `#sfv-capsule-search-btn`，同排还有 `user-capsule-hide-btn`(:573-574)、`home-btn`(:578)；唯一流内核/索引器入口是 `huilian-page.js:512-514` 的「流式设置」按钮，弹层为 `SFV.streamKernelSettings.open()`（`stream-kernel-settings.js:600`，自带 `#sfv-stream-settings-modal` 遮罩）。

方案：在 `#top-right` 工具排（搜索胶囊旁）新增齿轮按钮 → `SFV.streamKernelSettings.open()`；C4 随删汇联同批上线，注意同排布局宽度。

## 7. 新模块落点与职责边界（C1 / C2 暂缓项）

- `desktop/torznab/normalize.js`：Torznab XML → 归一条目，不动。
- `desktop/torznab/rank.js`：去重 + 排序（现口径：清晰度↓ 有 hash↓ 做种数↓ 体积↓ 标题；复用 `public/video/quality/quality-core.js`）。C1 叠加惩罚项与理由输出。
- `desktop/torznab/quality.js`（C1 新增）：release 门控解析（Resolution/Source/HDR/Container/Audio）、Playability 五档、`suspect_size`（2160p 且 <600MiB）、ContentKind。**独立于 `quality-core.js`**（冻结导出与 16 例不动）；rank.js 调用 quality.js。
- `desktop/torznab/preload-plan.js`（C2 暂缓）：纯函数算 head=clamp(len/30,24–96MiB)+tail 2MiB 与选片（最大可播 or 剧集首集自然序）。
- **回落谓词迁移**：`SFV.huilianQueue.isStreamFallbackError/makeAddParams` 的唯一幸存消费者是 `huilian-player-bar.js:432`（主进程等价表在 `desktop/stream-kernel/route.js:107`）。C4 删 queue.js 前，把这两个纯函数迁入 `global-player-bar.js`（或新 `bt-fallback.js`），并同步 `tests/stream-kernel-b3-torrserver.test.js:400-413` 的「两表逐项相等」用例。
- 预热通道现状（C0 核实）：`desktop/stream-kernel/torrserver-client.js:457 streamUrl(link, idx, {preload, fromlast, stat})`（`play` 恒发 1，非入参）与 `:292 prefetch(hash)`（显式小 Range 热通道，B3 选型）已具备；`desktop/ipc-video.js:1082` 的 `getUrl` 目前只透传 `fromlast`（:1126-1128），**无 preload 参数、也无 cached 门控**（计划 C2 前置描述需按此更正，见 §11）。

## 8. 测试影响（逐文件三态）

**随页删除**：`tests/world-*.test.js`（38 个）、`tests/huilian-page-contract.test.js`、`tests/huilian-page-queue.test.js`、`tests/huilian-queue.test.js`、`tests/huilian-stream-link.test.js`、`tests/world-m0-webgl-probe.js`（不进 run-all，随 harness 删）。
（更正：`tests/huilian-mpv-exit-overlay.test.js`、`tests/huilian-overlay-bounds.test.js` 实为**保留**，见下「迁移保留」；`huilian-css-contract.test.js` 删除后由 C4 评审返修补回小型版。）

**迁移保留（通用能力，禁止净减）**：mpv overlay/生命周期/Job Object 用例迁到全局 bar 载体——`tests/huilian-player-bar*.test.js`、`tests/huilian-mpv-exit-overlay.test.js`、`tests/huilian-overlay-bounds.test.js`、`tests/stream-kernel-b3-torrserver.test.js:400-413`（回落两表相等 + :408 huilianQueue stub）、`tests/changcheng-batch9-state-and-log-sanitize.test.js:476`、`tests/changcheng-batch7-lifecycle-recycle.test.js`、`tests/changcheng-batch5-ipc-hardening.test.js`。**qBt 凭证/buildAddFormBody 用例仅存在于** `tests/huilian-qbt-credential.test.js`、`tests/huilian-qbt-upload-form.test.js`，必须迁移保留（qBt 完整下载是保留能力）。

**改造**：`tests/helpers/huilian-harness.js`、`tests/drpy-special-protocol.test.js`（huilianPage stub → globalPlayer，样本来自 :30/:48/:57/:86）、`tests/source-picker-retry.test.js:29`（依赖 harness 的 makeEl/fire）、`tests/b5-torrent-playback.test.js`（测试 F :231/:239 断言「close 不得调 remove」必须反转；:124-238 增删触发点断言）、`tests/b5-torznab-candidates.test.js`、`tests/b7-legacy-sources-deprecation.test.js:61`、`tests/video-reform-c1.test.js:313`。

**点名修复**：`tests/video-bundle-scripts.test.js:52-56` 测试②断言 `detectUseStrictFiles(...) === ['video/world-lighthouse-effects.js']`，删该文件后必挂——改为「唯一 strict 文件不存在时返回空数组」的新现场断言（测试①的虚构数组不动）；manifest 中 `sfv-06-world-lighthouse-effects.bundle.js` 段由 `npm run bundle` 重建后消失。

**新增**：C1 quality/rank 用例；C3 全局层与三触发点用例；C5 删页后 `grep` 判据用例（可选）。

**判据**：C4「grep huilianPage/huilianQueue 为零」、C5「grep -i world 仅剩文档历史」必须排除 `public/video/_archive/`、`_archive` 测试与 `docs/`。

## 9. 风险与「待真机」

- **退出清理缺口（已定案）**：`main.js` before-quit（约 :7312-7419）只 `mpvController.shutdown()+downloadManager.shutdown()`，**不停 stream-kernel**（`desktop/stream-kernel/index.js:618 stop()` 生产路径无人调），且 `stream-store` 索引持久化 appData。主人拍板采用**退出即删**：before-quit 补停内核 + 残留任务 `remove(deleteFiles=true)`，对内核未启动/索引缺失容错；不做启动对账。C3 落地、C6 真机验证。
- 并发会话 WIP：规模远超固定清单（实测 git status 条目以百计，含 `detail-source.js`、`daily-hot-api.js`、`NOTICE.md`、`lx-source-host.js`、`public/js/modules/*`、`public/css/*`）。**每批提交前先 `git status` 枚举，逐 hunk 隔离**，禁止 `-A/-u/.`、stash/reset/push。
- bundle：删 SFV_SCRIPTS 后必须 `npm run bundle`，硬性完成标准＝`node tests/run-all.js` 通过且 `npm run bundle:check` 无差异（`build:win` 前置会校验，产物缺失/过期直接失败）。产物不入库。
- vendor 回收：删世界专属 vendor 前核对 `vendor/maptiler/LICENSES.md` 与 NOTICE/第三方清单口径；harness html 随删。
- 真机项：删页后入口可达性、全局浮层跨页存活、边看边删时序（eof/关闭/换源）、退出清理——本环境不可得，登记「待真机」。

**C6 收口补充（2026-12-21，本环境不可得）**：在以上基础上补齐本期新增真机项并汇总为主计划 §4.2——导航只剩首页的入口可达性、设置齿轮布局与点击、候选面板观感与推荐理由可读性、退出即删清盘、qBt 自动转连通/收尾（含错误文案归一）、公网 swarm（沿用六期）。逐项清单以主计划 §4.2 为准。
- 发布包：本期不重打包（C6 登记体积变化后再议）。

## 10. 移交后续批次

C1（质量分级/排序增强）不依赖删页，可立即开工；C3（全局浮层 + 边看边删）依赖 §4/§5/§9；C4 依赖 C3 + §2/§6/§7；C5 独立但建议在 C4 后（避免导航/脚本同时大改）。预热（C2）按默认暂缓，通道核实结论见 §7。

## 11. 评审遗留与待主人确认

**已闭环（本轮 v2 修订）**：§3 补 index.html:2379 module、vendor 资产、作用域 CSS、harness、server 块边界；§2/§3 补 online-nav case；§4 补非 BT 换源与 eof UI 矛盾；§5 补 startMagnet/挂载位置/退出钩子；§7 补回落谓词迁移；§8 补测试三态与 bundle 点名；§9 补退出清理与通用 WIP 策略。

**已拍板（2026-12-20，主人确认）**：
1. SPECIAL_PROTO → **A 直连起播**：`play-orchestrator.js:162` 改调 `SFV.globalPlayer.startMagnet(magnet,{name,view})`，删除「去汇联看进度」文案。
2. 退出清理 → **A 退出即删**：`main.js` before-quit 补 stream-kernel 停进程 + 残留任务 `remove(deleteFiles=true)`（对内核未启动/索引缺失容错）；不做启动对账。

**需在主计划同步的两处口径**（本轮已改）：
- 计划 §3-C2 前置「`getUrl(...,{preload})` 仅在 cached 时透传」与事实不符 → 已改为「getUrl 无 preload 参数；preload/prefetch 通道在 kernel client 层已具备」。
- 计划 §2「fanout 慢源超时不阻塞整体返回」无批次承接 → 已标注「C1 评估，默认不做，登记遗留」。

## 12. C3 评审返修登记（2026-12-20，被修提交 `a1f57d1`）

- **语义拍板落地**：主人 §0.3「边看边删：正常播完 / 用户关闭 / 换源即删任务+本地数据」，**不存在「保留」语义**。bar 的「仅关闭」控件与结束面板「保留文件」按钮已删；error/quit 面板只留「换源重试 / 关闭并删除」。
- **C4 前置（已完成，C4 批次落地）**：`public/video/global-player.js` 已由 `torrent-playback.js` 尾部动态注入改为静态注册进 `index.html` SFV_SCRIPTS（紧邻 `torrent-playback.js` 之后）；脚本未就绪时各调用方按「未加载」降级（不抛错、可恢复）。
- **退出即删的预期副作用**：会一并清掉历史残留任务/文件（含 C1 前「保留文件」语义下留下的残留），属**预期语义退役**，不作数据恢复处理。
- **未接入退出清理的早退分支**：`main.js` before-quit 的 `updaterInstallPending` 早退分支只停 mpv/qBt，未调 `shutdownStreamRuntime`；因更新器路径要求尽快退出，暂不接入，登记备查。
- **`restoreCollectionsPage`**：只关浏览层、不触发 `globalPlayer.close()`（与「离开详情页不删」一致），登记备查；若后续产品口径改为「回首页即删」，需同步补。
- **体验遗留**：eof 自动删后播放层（bar/overlay）未自动收起，画面静止需手动关闭；C4/C6 评估是否补自动收起。
- **测试口径变更**：`huilian-player-bar.test.js`、`huilian-css-contract.test.js`、`video-reform-c1.test.js`、`stream-kernel-b3-torrserver.test.js`、`c3-exit-cleanup.test.js` 中「保留任务/保留文件」命名与断言同步反转为「任何关闭即删」；新增迟到 add、retry 回收、同身份、删除失败、首次选源 close、online-nav close 用例。

## 13. C4 评审返修登记（2026-12-20，被修提交 `8de6f61`，返修提交 `3b40576`）

- **P1 设置齿轮死链**：首页工具排齿轮 onclick 误用不存在的 `window.SFV`（影视态命名空间为 `window.StellaflixVideo`），改为正确守卫、未加载时静默短路；`#sfv-capsule-search-btn` 回退分支同步修正（保留主路径 `_sfvTryToggleSearch`）。
- **P1 测试手法**：`tests/stream-kernel-b3.test.js` 不再以正则匹配源码自证，改为取出真实 onclick 表达式在带命名空间的 vm 沙盒执行并断言 `open()` 调用 + 缺命名空间安全短路。
- **P2 visibility 红线迁移**：旧汇联页 `document.hidden → destroyBar()/destroyOverlay`（只拆画面不删任务）迁入 `torrent-playback.js` 全局层；恢复显示不自动重挂。补 `c3-global-player.test.js` F1/F2（隐藏→overlay 销毁且任务仍在、恢复显示不重建、新一轮可再触发）；bar 级「destroy 只销 overlay 不删任务」由 `huilian-player-bar.test.js` 用例 4 覆盖。
- **P2 CSS 契约补测**：重增小型 `tests/huilian-css-contract.test.js`（驱动 bar 收集真实 class → 核验 `.huilian-stage/.huilian-bar/.huilian-done-panel/.huilian-degraded-panel`），闭合「huilian-css-contract 删除」的净减缺口。
- **P3 注释/死面收口**：`huilian-player-bar.js` 「由汇联页注入」、`:351` 失效 `.huilian-error` 表述；`router.js` 「3 个分页」；`tests/helpers/huilian-harness.js` 头注释装载顺序（实际为 huilian-player-bar → torrent-playback → global-player）。
- **§8 三态更正**：`tests/huilian-mpv-exit-overlay.test.js`、`tests/huilian-overlay-bounds.test.js` 实为**保留**（见「迁移保留」），原「随页删除」清单有误；`huilian-stream-link.test.js` 补充入「随页删除」。
- **计数口径统一**：C4 执行记录统一为提交时实测 **406/409**；余 3 失败均并发 WIP（bundle-modules / platform-login-removal / desktop-lyrics-word-payload），其中「135 vs 134」为并发新增模块所致，非本批。返修复测 406/410（新增 5 例），另 2 个顺序/外网抖动失败单独重跑通过。
- **登记（不改代码，待主人拍板）**：qBt 完整下载连续性——删页后仅剩手动「转完整下载」，无应用内任务列表/进度/删除/打开入口，内核失败自动转 qBt 行为随页消失；列为主计划 §4-6 决策项（补自动回落 / 补最小下载管理入口 / 接受现状）。另登记：`makeAddParams` 随页退役；`addMagnet` 失败自动转 qBt 用例随页删除（能力由手动「转完整下载」承担）；`desktop/preload-video.js` 的 `qbtList/qbtFiles/qbtProgress` 白名单暂无幸存 UI 消费，仅登记不擅动。

## 14. C5 评审返修登记（2026-12-20，被修提交 `66b4643` + `d8577ce`）

- **P1 任务栏歌词 UI 恢复（证据）**：`66b4643` 误删父提交 `84f5ca0` 在 `public/index.html` 加入的 `#t-taskbarLyrics` 开关与 `syncTaskbarLyricSetting()` 脚本块。返修以 `git show 84f5ca0:public/index.html` 取回精确原文比对，工作区已有恢复内容与原文逐字节一致；按 hunk 只暂存这两块，文件由 HEAD 的 **2348 行 → 2390 行（+42）**，`npm run bundle` + `bundle:check` 通过。
- **P2 路由/导航能力补测**：新增 `tests/router-nav-generic.test.js`（4 例）覆盖 `router.go/leave`（卸载当前页、清 currentId、无当前页幂等）与「nav 只渲染 home」；`router.js` 头注释同步去「世界 / 2 个分页」表述。
- **P3 打包去留登记（本次补全重点）**：
  - `public/data/boundaries/china-provinces.geojson`（582KB）、`china-cities.geojson`（1.4KB）、`world-countries.geojson`（1.97MB），合计约 **2.56MB**：C5 后无消费者，但不在 C0 删除清单内 → **保留**，随 `build.files` 的 `public/**/*` 打进安装包；若主人要求瘦身可后续单独批删（数据不可再生，未擅动）。
  - `public/video/_archive/`（21 文件 / 约 216KB）：历史归档，不参与构建与 test runner，但位于 `public/` 下仍随 `public/**/*` 进包 → **保留并登记**；如需从安装包剔除，须在 `build.files` 增加 `!public/video/_archive/**`（属打包口径变更，待主人拍板）。
  - `hearthere-3d-earth/`（根目录 7 文件 / 约 72KB）：上游参考源码，根级路径不被 `build.files` 任何条目命中 → **不进安装包**，仅作参考留存。
  - `public/models/lighthouse.glb` / `lighthouse.obj`（约 1.3MB）：世界页 3D 模型，删页后全仓仅 `_archive/` 引用 → 已随本批**物理删除**（二选一取「删除」）。
- **P3 守卫反向断言**：`tests/platform-login-removal.test.js` ⑤ 补 `/api/world/*` REMOVED 守卫「已下线、不得回潮」反证；守卫计数报文去掉世界页口径。
- **P3 计划前瞻口径**：主计划在 C5 段落旁含 §0.9 与 **C5.5 内核失败自动转 qBt** 小节（主人已拍板、代码未实现）——口径＝**计划前瞻，代码待 C5.5**，不计入 C5 完成面。
- **P3 全量回归口径**：净删 40 个世界相关测试文件（38 个 `world-*.test.js` + 2 个 webgl probe）；固定失败仅 `bundle-modules` / `platform-login-removal`（现场 135 vs 钉死 134 的并发新增模块钉桩），与 C5 无关。
