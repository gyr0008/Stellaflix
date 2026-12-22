# 八期 · BT 单页融合计划（结合 TorrentPlayer 调研）

- 日期：2026-12-20
- 状态：**已执行（未发布）**——C0–C5.5 已按批完成并逐批评审返修闭环；C6 文档收口已完成（本文件 §4.1–§4.3，见 git log，未 push）。发布与重打包另行裁决。
- 上游：六期 `2026-12-19-bt-torrserver-engine-swap.md`（已发布 v0.1.4）；七期草案 `2026-12-20-bt-only-single-nav.md`（本文件为其增补替代版）
- 调研对象：GitHub `torrentplayer/torrentplayer`（Rust + Tauri v2 + Svelte，Apache-2.0/MIT，v0.3.3，1008 stars，2026-12-15 仍在更新）
- 主人指令：先调研该仓库并结合进我们的计划；**计划文档先给主人通关，再执行**

## 0. 已确认决策（沿用七期 §0）

1. 影视导航只保留**首页**；「世界」「汇联」整页删除（含一起看、房间/WebRTC/信令、地图瓦片代理等专属依赖）。
2. **不设首页搜种子入口**；种子选择只在详情页的**多源面板**（用户手动选条目），与 B5 候选面板一致。
3. **BT 边看边删**：正常播完 / 用户关闭 / 换源即删任务与本地数据（`stream.remove(btih, true)`）；不做常驻任务列表，不做续播任务持久化。
4. CMS10/Kazumi 维持六期「默认隐藏、设置可开」，与 Torznab 共用多源面板。
5. 原挂在「汇联」页的流内核/索引器设置入口必须迁出（落首页工具区或既有设置弹窗）。
6. qBt「完整下载」是用户主动行为，**不受边看边删约束**（B5 失败兜底「转完整下载」保留）。
7. （2026-12-20 主人拍板）SPECIAL_PROTO 磁力链删页后改为**合成最小候选并直连全局播放层起播**；同步删除 play-orchestrator 的「去汇联看进度」死文案。
8. （2026-12-20 主人拍板）**退出即删**：main.js 关闭窗口路径补 stream-kernel 清理，残留任务按 `remove(deleteFiles=true)` 处理（对内核未启动/索引缺失容错），不采用「启动对账回收」方案。
9. （2026-12-20 主人拍板）qBt 连续性采用 **②自动回落**：内核/路由判定走 qBt（route=qbt、FALLBACK_ERRORS 命中）时**自动** `download.addTorrent`，不再仅弹手动面板；**不补**下载管理 UI（任务列表/进度/删除入口仍缺，登记遗留）。

## 1. 调研结论（TorrentPlayer 是什么、和我们差在哪）

TorrentPlayer 是一款开源桌面 BT 流媒体播放器：自建 streaming-first 引擎 `torrentplayer-swarm`（截止式调度、seek 取消、头尾预热），librqbit 仅作 magnet 元数据解析与可选引擎；播放走本机回环 HTTP range server（`127.0.0.1` 随机端口 + 每会话 token）；UI 为 Svelte，后端 Tauri/Rust。搜索走其自建聚合服务 emberglow.tech（SSE 流式 + fanout 降级），排序用「相关性 → watch score（做种对数 + swarm 健康 + 清晰度/源/HDR/可播放性/CAM/假4K 惩罚）」。另有队列后台下载、续播检查点（10s 双向阈值）、存储上限+天数清理、WireGuard/SOCKS5 kill switch。

**值得吸收的三件事**（子代理调研结论）：一是表驱动标题解析 + 可播放性分级，是防「黑屏/无声」的第一道闸，纯函数易移植；二是「快慢分组聚合 + 2s settle + 只下头尾」用很小代价换近瞬时起播与稳定选源；三是持久化的保守设计——原子写、异常先备份、degraded 不清理、10 秒续播窗口——把兜底做扎实。

**不可照搬**：Tauri/Rust 引擎与 ts-rs DTO；系统 WebView 的 Dolby/DTS 转 AAC（我们用 mpv 原生解码，无此需求）；中心化 emberglow 搜索（合规/隐私，且我们已有 Jackett/Torznab 路线）；WireGuard/kill switch（超范围）；多平台（我们仅 Windows）；量化 benchmark KPI（主人已明确不设）。

## 2. 我们对它的取舍（逐项）

| 借鉴点 | 处置 | 理由 |
|---|---|---|
| quality.rs 标题解析 + Playability 五档 + 假4K体积检测（600MiB） | **采用**，新模块实现，不改已冻结的 `quality-core.js` | 提升候选面板可信度；`quality-core.js` 契约与 16 例不动 |
| rank.rs watch_score（做种对数/swarm 健康/CAM/假4K/不可播放惩罚） | **采用（改造）**，叠加到现有「清晰度优先」排序上作为惩罚项与推荐理由 | 保持既有排序直觉，避免推倒重来；relevance 仍由面板硬过滤负责 |
| best pick「推荐」标记 + 理由文案 | **采用** | 低成本高感知；理由串来自固定枚举，不含远端原文 |
| fanout 快慢分组聚合 | **部分采用（默认不做）**：现有多索引器串行/并发≤3 保留；「慢源超时不阻塞整体返回」由 C1 评估，若收益不足则登记遗留 | 现有限流/缓存/2MiB 上限已够稳；分组改造收益有限 |
| settle 2s + preloadTopResult 预热 | **可选采用（默认关）**：选中候选预取头尾（len/30 夹 24–96MiB + 尾 2MiB） | 体验提升明显，但引入「未观看任务」生命周期与磁盘占用，需专门设计清理 |
| source.rs 链接护栏（16KiB/16MiB、重定向≤5 禁降级、magnet tracker 限 20） | **按需采用**：仅作用于用户粘贴/导入链接路径；**放开内网/回环**（NAS/Jellyfin/本地内核） | 与既有取舍一致 |
| queue.json 原子写/异常备份/degraded 不清理 | **不采用**（我们无边看边删任务持久化队列）；其思想并入进度/设置存储审计 | 边看边删后无常驻任务 |
| progress.rs 10s 续播窗口 | **不采用**（主人已定边看边删、不做续播任务持久化；位置信息按 fromlast 口径） | 需求已否决 |
| storage.cacheLimitGb/cleanupAfterDays 双阈值清理 | **不做**（后续可议） | 边看边删已大幅降低磁盘占用；本期聚焦单页改造 |

## 3. Batch 任务清单（C0–C6；映射七期 C0–C4）

### C0 只读影响清单与迁移设计（纯文档批，含借鉴对照）

- 产出 `docs/superpowers/plans/2026-12-20-bt-torrentplayer-fusion-impact.md`：两分页逐文件依赖图与死引用清单；全局播放浮层设计；「边看边删」三个触发点（eof/关闭/换源）映射到具体文件与行号；设置入口新落点核实（已知按钮在 `huilian-page.js:513`，弹层为 `SFV.streamKernelSettings.open()`）；`/api/rooms`、`/api/map-tile/`、`/api/world/*`、`world-api.js`/`world-room-api.js` 等独占资源清单；测试与真机影响。
- 新模块落点草案：`desktop/torznab/quality.js`（标题解析/Playability/假4K）、`desktop/torznab/preload-plan.js`（若采用预热）——C0 核实与现有 `normalize/rank/service` 的边界。
- 边界：只读；产出后调度侧双子评审（文档批）再进入 C1。

### C1 候选质量分级与排序增强（TorrentPlayer 借鉴核心）

- 新增 `desktop/torznab/quality.js`：词表切分 + `release_like` 门控 + Resolution/Source/HDR/Container/Audio 推断 + Playability 五档 + `suspect_size`（2160p 且体积 < 600MiB）。纯函数、零网络，可被 node:test 与 vm 加载。
- 扩展 `desktop/torznab/rank.js`：在现有「清晰度↓ 有hash↓ 做种数↓ 体积↓ 标题」之上叠加惩罚/奖励项（做种对数、swarm 健康、CAM/TS/SCR −60、假4K −20、不可播放降级、非视频 −25），并输出固定枚举的理由文案；保持既有比较器与全部旧用例通过。
- `detail-source.js` 候选面板增加「推荐」徽标与理由串（远端文本一律 textContent）。
- 完成标准：新增用例覆盖 quality/rank（含 CAM/假4K/无做种降权）；全量回归无新增失败。

#### C1 返修记录（评审后，2026-12-20；被修提交 `94f3640`）

- **排序口径回归**：比较器键序改回「清晰度 rank ↓ 有 hash ↓ watchScore ↓ 做种数 ↓ 体积 ↓ 标题」，有 hash 为硬口径；相对旧比较器是同 rank 内的行为变化，文件头注释与提交信息均如实描述（不再写「逐位保持」）。
- **推荐守卫**：`isRecommendable` 前置 `magnet || infoHash`；排序后**首个**满足谓词者打 `recommended:true`（允许首行不推荐、次行起推荐），用例同步反转「非首位不得推荐」断言。
- **ContentKind 类别接线**：`xml.js` 提取 `<category>` / `attr name="category"`（逗号分隔收敛），`normalize.js` 新增 `categories` 数组字段（只加字段），`rank.js` 维持读取；补 `parseFeed→normalize→aggregate` 管道级用例（`<category>7000` → NotVideo / not_video / −25）。
- **质量细节**：裸 `DV`@4K 隐含 HDR；`release_like` 收紧为「分辨率/编码，或年份+其它发行特征」（孤立年份不再放行 CAM/TC/SCR/TS）；音频词表补 `EAC-3`/连写变体；`categoryKindOf` 先判 game/software 并加词边界（`Video Games`/`Facebook` 不误伤）；比较器复用已挂载的 `watchScore/qualityInfo`，避免重复 analyze。
- **测试补强**：新增 `tests/c1-source-picker-recommend.test.js`（vm 沙盒，白名单过滤/文案/键集 parity）；删除凑数与恒真断言；补精确 watchScore（s=50,l=10）、经 normalize 的无 hash/有 hash 回归。
- **遗留（登记，不改行为）**：① 尾部 `.TS` 仍按扩展名处理（`containerOf` 判 legacy→NeedsFullPlayer，`sourceOf` 不判 telesync）；该判定对真实 telesync 命名存在误伤风险，本批不做行为改动。② fanout「快慢分组聚合」经 C1 评估＝**不做**（现有限流/缓存/2MiB 上限已够稳），继续保留既有串行/并发≤3。③ `qualityInfo`/`watchScore` 透传暂无消费者，仅留作诊断。④ 真机项：候选面板观感与推荐理由可读性待真机复核。

### C2 「选中即预热」（可选批，默认关闭；请主人单独拍板）

- 前置（C0 已核实）：`desktop/ipc-video.js:1082` 的 `getUrl(btih, fileIndex, {fromlast})` **无 preload 参数**；内核侧 `desktop/stream-kernel/torrserver-client.js:457 streamUrl(...,{preload,fromlast,stat})` 与 `:292 prefetch(hash)` 已具备预热通道，无需新内核。本批只需扩 `getUrl`/`redactedStreamUrl` 的 preload 透传。
- 若可行：详情页对 best pick 预取 head=clamp(len/30,24–96MiB)+tail 2MiB；开关 `stellaflix-sfv-preload-best-v1` 默认关；**预热任务必须本会话有效**：离开详情页 / 起播其他源 / 退出应用即 `remove(deleteFiles=true)`，绝不跨会话残留。
- 若成本或语义风险过高：本批降级为「仅排序+理由」（C1 已完成），预热登记遗留。
- 完成标准：vm 用例覆盖预热创建/驱逐/清理时机；真机项登记（本环境不可得则标注）。

### C3 全局播放层解耦 + 「边看边删」语义（七期 C1）

- 将 mpv 播控浮层从汇联上下文解耦为**全局浮层**（挂影视根容器，任何页可用）；`torrent-playback` 与 SPECIAL_PROTO 磁力链改直连全局层，去掉 `SFV.huilianPage.handoff` 依赖（现依赖点：`play-orchestrator.js:162`；`huilian-page.js:573-574`）。
- 边看边删落地：eof（`huilian-player-bar.js` 的 `handleEnded`，现仅 `stopStreamSeeding()=remove(btih,false)`）改为删除任务+文件（`remove(btih,true)`）；用户关闭、换源同理；加代次守卫，确保不误删其它任务（qBt 下载任务不受影响）。移除任务列表渲染与轮询展示。
- 设置面板在本批做成**可复用弹层**（已存在 `SFV.streamKernelSettings.open()`，仅需新挂载点）。
- 完成标准：vm 用例覆盖三触发点与删除时机、失败码归一；隔离 QA 不可得标「待真机」；全量回归无新增失败。

#### C3 返修记录（评审后，2026-12-20；被修提交 `a1f57d1`）

- **P1 语义反转闭环**：产品口径＝正常播完 / 用户关闭 / 换源一律删任务+本地数据，**不存在「保留」**。`huilian-player-bar.js` 删除「仅关闭」`#huilian-keep` 控件与结束面板「保留文件」按钮；error/quit 结束面板只留「换源重试 / 关闭并删除」。`torrent-playback.close()` 对所有关闭路径回收本轮全部已入队 btih（`remove(btih,true)`，幂等）。
- **P2 记账改集合**：`addedBtihs`（btih→入队代次）取代单值 `activeBtih`；`start()/close()` 回收全部旧轮条目，换源重试回收本轮被取代条目；迟到的 `addMagnet` 响应（`seq !== startSeq`）单独补删。补测：retry 后旧 btih 被 remove、迟到 add 无残留。
- **P2 首次选源接 delete**：`detail-source.playCandidate` 非 torznab 分支起始处补 `SFV.globalPlayer.close()`，与 `switchPlaybackSource` 对齐。
- **P2 回落表第三份**：`tests/stream-kernel-b3-torrserver.test.js` 同时比对 `route.FALLBACK_ERRORS`、`huilian-queue.STREAM_FALLBACK_ERRORS`、`huilian-player-bar` 内联表，确保 C4 删 queue 后仍有效。
- **P2 退出清理顺序**：`main.js` before-quit 将 stream 清理移到 `mpvController.shutdown()` 之后（Windows 文件占用）；`shutdownStreamRuntime` 以 `stopFailed/error` 如实区分停内核失败，不再静默 `ok:true`。
- **P2 删除失败可见**：`removeActiveTask`/bar `deleteStreamTask` 的 catch 记固定码 `STREAM_CLEANUP_FAILED` + btih（不含 URL/凭据）；close/eof 路径每轮一次轻提示。
- **P3 SPECIAL_PROTO 收口**：仅 `magnet:` 直连 `globalPlayer.startMagnet`；`ftp/thunder/ws` 维持「需配置对应下载通道/不支持」提示，不喂 qBt；补齐 `view/name` 传参（层标题不再回退「BT 播放」）。
- **P3 currentBtih 复位与同身份**：eof 由 bar 自动删后控制器同步销账；`start()` 比对 infoHash/magnet 指纹，同一任务不删不重下。
- **P3 注释漂移**：`torrent-playback.js` 头部去掉 `SFV.huilianQueue` 依赖描述；bar 「红线：不调 download.delete」等注释改写。`huilian-page.js:573` handoff 说明属禁改文件，未动，随 C4 删页自然消失。
- **登记（不改代码）**：① C4 前置——`global-player.js` 由动态注入改为静态注册进 `index.html` SFV_SCRIPTS（插在 `torrent-playback.js` 后）+ `npm run bundle`，并补「脚本未就绪时调用方按未加载降级、可恢复」说明；② 退出即删会一并清掉历史残留（含 C1 前「保留文件」残留），属预期语义退役；③ `updaterInstallPending` 早退分支未接入退出清理；④ `restoreCollectionsPage` 只关层不触发删除（与「离开详情页不删」一致）；⑤ eof 后播放层未自动收起（画面静止需手动关），C4/C6 评估。

### C4 删除「汇联」页与队列壳（七期 C2）

- 删 `huilian-page.js`/`huilian-queue.js` 及汇联专属样式/脚本注册；`huilian-player-bar.js` 若在 C3 抽取为全局浮层则删除原文件（或更名 global 版）。
- 设置入口落位：首页工具区齿轮 → `SFV.streamKernelSettings.open()`（含流内核与种子索引器面板）。
- 死链检查：nav/router/index.html 一致性；全仓 grep `huilianPage`/`huilianQueue` 残留为零（文档历史除外）。
- 用户路径收口为：首页 → 详情 → 多源面板 → 播（边看边删）。

#### C4 执行记录（2026-12-20）

- 删除 `public/video/huilian-page.js`、`public/video/huilian-queue.js`；`index.html` SFV_SCRIPTS 同步移除两项，并静态注册 `video/global-player.js`（紧邻 `torrent-playback.js` 之后）；`torrent-playback.js` 尾部运行时注入逻辑删除。
- 设置入口迁至首页右上工具排 `#sfv-stream-settings-btn`（齿轮，title/aria-label「流式设置」）→ `SFV.streamKernelSettings.open()`；原页内「流式设置」按钮随页删除。
- `nav.js` 去 discover（余 world/home），`online-nav.js` 去 discover case；`player.css` 清除页面专属样式（wrap/input/btn/browse/error/tasks/files），保留全局播放层与播控条仍在用的规则。
- 测试收尾：删纯汇联页用例 5 个（huilian-page-contract / huilian-page-queue / huilian-queue / huilian-css-contract / huilian-stream-link）；`tests/helpers/huilian-harness.js` 改为「全局层 + bar」最小装载（loadPlayer/makeStage/makeEl/fire）；迁移 huilian-player-bar(-stream)、stream-kernel-b3(-torrserver)、torznab-discovery、drpy-special-protocol、changcheng-batch9、b5/c3 相关断言；qbt 两测本即直接调用，保留。mpv overlay/生命周期/Job Object 用例（desktop 侧）与本批无关，保留。
- grep 判据：`huilianPage`/`huilianQueue` 在 public/desktop/server.js/tests 为零（排除 `_archive/`、docs 与 bundles 生成物）；nav/router/index/online-nav 无 discover 条目。
- 全量回归口径统一为**提交时实测 406/409**（此前文档误记 406/408）；剩余 3 失败均为并发会话未提交 WIP（bundle-modules / platform-login-removal / desktop-lyrics-word-payload），非本批引入、未代改。
- 计数差异说明：bundle-modules 与 platform-login-removal 的「135 vs 134」来自并发会话新增模块后未同步钉桩，与 C4 删页无关。
- 遗留：eof 自动删后播放层未自动收起（C3 登记，C4/C6 评估）；真机项（设置入口可达性、边看边删时序、入口布局）待真机。

#### C4 评审返修记录（2026-12-20，被修提交 `8de6f61`，返修提交 `3b40576`）

- **P1 设置齿轮死链**：`public/index.html` 齿轮 onclick 误用不存在的 `window.SFV` 命名空间（影视态实为 `window.StellaflixVideo`），改为正确守卫并在未加载时静默短路；`#sfv-capsule-search-btn` 回退分支同步修正（保留主路径 `_sfvTryToggleSearch`）。
- **P1 测试手法**：`tests/stream-kernel-b3.test.js` 相关用例不再用正则匹配源码自证，改为从 index.html 取出真实 onclick 表达式、在带 `StellaflixVideo` 命名空间的 vm 沙盒里按函数体执行，断言 `open()` 被调用；并覆盖命名空间缺失时的安全短路。
- **P2 visibility 红线迁移**：旧汇联页 `document.hidden → destroyBar()/destroyOverlay`（只拆画面不删任务）语义迁入全局层 `torrent-playback.js`（`ensureVisibilityGuard/detachForHidden`）：隐藏销 bar/overlay 与轮询但保留 layer 与任务记账；恢复显示**不自动重挂**。`tests/c3-global-player.test.js` 新增 F1/F2：隐藏→overlay 销毁且任务仍在、恢复显示不重建；新一轮起播后可再次触发。bar 级「destroy 只销 overlay 不删任务」仍由 `huilian-player-bar.test.js` 用例 4 覆盖。
- **P2 CSS 契约补测**：重增小型 `tests/huilian-css-contract.test.js`——真实驱动 bar 到「控件条/播完面板/降级面板」收集 class，核验 `player.css` 存在 `.huilian-stage/.huilian-bar/.huilian-done-panel/.huilian-degraded-panel` 规则，闭合「huilian-css-contract 删除」的净减缺口。
- **P3 注释/死面收口**：`huilian-player-bar.js` 「由汇联页注入」改为「由全局播放层注入」、`:351` 失效的 `.huilian-error` 表述更正；`router.js` 「3 个分页」改为「首页/世界 2 个分页（汇联已删）」；`tests/helpers/huilian-harness.js` 头注释装载顺序更正为实际的 `huilian-player-bar → torrent-playback → global-player`。
- **登记（随页退役/未擅动）**：① `makeAddParams` 随 queue 页删除退役（回落判定已由 bar 内联表与 route.js 承担）；② 原「addMagnet 失败自动转 qBt」用例随页删除，能力改由失败面板手动「转完整下载」承担；③ `desktop/preload-video.js` 的 `qbtList/qbtFiles/qbtProgress` 白名单暂无幸存 UI 消费，仅登记不擅动。
- **全量复测**：本批新增 5 例后实测 406/410；4 失败中 bundle-modules / platform-login-removal 为例行并发钉桩差异（135 vs 134 来自并发新模块），proxy-image-disk-cache（外网依赖抖动）、video-bundle-scripts（共享工作树顺序敏感）单独重跑均通过，非本批引入。

### C5 删除「世界」页全套（七期 C3）

- 删 `page-world.js`、`world-*.js`、`lighthouse/**` 及专属测试；删/收口 `world-api.js`、`world-room-api.js`；`server.js` 删独占端点 `/api/rooms`、`/api/map-tile/{z}/{y}/{x}`、`/api/world/*` REMOVED 收口；index.html 清理脚本与 CSS 注册。
- 热映 CTA 等对世界的引用：择一删除入口或改指向详情页，并在 C0 文档说明（需 C0 确认 `daily-hot-api.js` 是否被世界页独占）。
- 完成标准：路由/导航只剩首页；`grep -i world` 仅剩文档历史；全量无新增失败。

#### C5 执行记录（2026-12-20）

- **前端删除**：`public/video/page-world.js`、`world-data/flags/globe-esm/globe/ht-panel.css/ht-panel/lighthouse-deck/lighthouse-effects/map-actions/movies/params/pick/poster-color/room/sky/social/sync/ui.js`（19 个）、`public/video/lighthouse/**`（9 个）、`public/world-globe-harness.html`、`public/world-m0-webgl-harness.html`。
- **注册清理**：`public/index.html` 删 2 条 `<link>`（lighthouse.css / world-ht-panel.css）、SFV_SCRIPTS 内 25 项（`lighthouse/config.js` + lighthouse 7 + world 17）、`:2379` 的 `world-globe-esm.js` module script；`npm run bundle` 重建为 **123 脚本 / 8 段**（strict 段消失），`bundle:check` 通过。
- **导航**：`nav.js` NAV_ITEMS 只余 `{key:'home'}`；`online-nav.js` 去 `case 'world'`，`close()` 注释改为通用「退出必卸载当前 router 分页」语义（不再提已删页）。
- **服务端**：删 `worldApi`/`worldRoomApi` require 与 `mapTileCache`；按整块删 `/api/world/{beacons,quakes,satellites}` REMOVED 收口、`/api/rooms`|`/api/room*`、`/api/map-tile/{z}/{y}/{x}` 三块；删 `world-api.js`、`world-room-api.js`。**保留** `/api/daily-hot`、`/api/platform-charts`（音乐态首页仪表盘消费，实测 `03a-home-dashboard.js`/`04b-daily-hot.js` 引用）。`node --check server.js` 通过。
- **样式**：`public/css/index.css` 删 `body.sfv-world-page` 悬浮胶囊整段（约 125 行）；`public/video/player.css` 删「世界页独立化」段（约 19 行）。
- **vendor**：删 `public/vendor/{cesium,deck.gl,hearthere,maplibre,maptiler,loaders}`（约 16.4MB）；`NOTICE.md` 无这些条目，`vendor/maptiler/LICENSES.md` 随目录删除（未再分发，许可义务终止）；`hearthere-3d-earth/` 为上游参考源码、不在 C0 清单，保留登记。
- **测试**：删 `tests/world-*.test.js` 38 个 + `world-m0-webgl-probe.js`/`-main.js`；`video-bundle-scripts.test.js` 测试②现场断言改为「无 strict 文件 → 返回空数组」，虚构样本文件名同步去 world 化。
- **实测点名修复（影响文档 §8 未列）**：`tests/platform-login-removal.test.js` ⑤ 原断言 server 保留 `/api/world/beacons` REMOVED 守卫，随 C5 删除后必挂 → 去掉该断言并更新用例名；`tests/bangumi-sheet-layer-ordering.test.js` 头注释对已删 `world-titlebar-peek.test.js` 的 dangling 引用一并收口。
- **grep 判据**：世界页专有模式（`page-world`/`lighthouse`/`sfv-world-page`/`world-*` 模块名/`worldApi`/`worldRoomApi`/`/api/rooms`/`/api/room`/`map-tile`/`SFV.world*`）在 `public/ desktop/ server.js tests/` 为 **0**（排除 `_archive/`、`bundles/` 生成物、剩余无关 vendor 目录）。裸 `grep -i world` 剩余命中均为无关词：Electron `exposeInMainWorld`、Folia `.lattice-world`、`hello world` 测试串、Three.js `W_world` 变量。
- **回归（可复现口径）**：`npm run bundle:check` 通过（123 脚本 / 8 段）；`node tests/run-all.js` 提交时实测 **371/373**——净删 40 个世界相关测试文件（38 个 `world-*.test.js` + 2 个 webgl probe），固定失败仅 `bundle-modules` / `platform-login-removal` 两例，均为并发会话新增模块导致的钉桩差异（`modulePaths` 现场 135 vs 用例钉死 134），与 C5 删页无关，并发批回滚或补钉即恢复绿；`node --check server.js` 通过。
- **遗留（待主人裁决）**：`public/data/boundaries/world-countries.geojson` 已无消费者，但不在 C0 删除清单内，本批保留；真机项（导航只剩首页后的入口可达性）本环境不可得，登记待真机。

#### C5 评审返修记录（2026-12-20，被修提交 `66b4643` + `d8577ce`）

- **P1 恢复被误删的任务栏歌词 UI**：`66b4643` 删除 `public/index.html` 世界注册时连带删掉了父提交 `84f5ca0`（歌词：Windows 任务栏歌词）加入的 `#t-taskbarLyrics` 开关与 `syncTaskbarLyricSetting()` 脚本块。返修先用 `git show 84f5ca0:public/index.html` 取回精确原文比对，确认工作区已有恢复内容与原文**逐字节一致**；随后按 hunk 只暂存这两块（+42 行：开关 3 行 + 脚本块 39 行），`public/index.html` 由 HEAD 的 2348 行恢复到 2390 行。恢复后重跑 `npm run bundle` + `bundle:check` 均通过。**提交只含这两个 hunk，未夹带其它会话 WIP**。
- **P2 路由/导航能力补测**：新增 `tests/router-nav-generic.test.js`（4 例）：`router.go` 切页先卸载当前页并清空宿主、未注册 id 空操作且 unmount 抛错不阻断切换；`router.leave` 清 `currentId` 并卸载、无当前页幂等不重复卸载；`nav` 的 `NAV_ITEMS` 只渲染 home（含 `world/huilian/discover` 不得回潮断言）。同步修正 `public/video/router.js` 头注释（不再提「世界 / 2 个分页」，改为「导航只余 home 一个入口」）。
- **P3 注释/报文通用化**：`scripts/bundle-video-scripts.js:17` 的 strict 独占段说明去掉「现场只有 world-lighthouse-effects.js」的失效点名（改为历史口径 + 规则保留原因）；`tests/podcast-removal.test.js` 两处 `/api/world/*` 报文/注释改为通用 REMOVED 收口口径。
- **P3 孤儿模型清理**：`public/models/lighthouse.glb` / `lighthouse.obj`（合计约 1.3MB）删世界页后全仓仅 `_archive/` 引用，随批物理删除；打包体积同步减少。
- **P3 守卫反向断言**：`tests/platform-login-removal.test.js` ⑤ 补「`/api/world/*` REMOVED 守卫已下线」反证（防回潮），守卫计数报文去掉「世界页」。
- **P3 遗留登记补全**：见影响文档 §14（geojson / `_archive/` / `hearthere-3d-earth/` 的打包去留）。
- **P3 计划前瞻口径**：`66b4643`/`d8577ce` 的回填在 C5 段落旁加入了 §0.9 决策与 **C5.5 内核失败自动转 qBt** 小节（主人已拍板、**代码未实现**）。口径＝**计划前瞻，代码待 C5.5 批次落地**，不计入 C5 完成面。
- **P3 中文注释残留**：`online-nav.js` / `page-bg-diy.js` 中「汇联/世界」注释改为通用表述；`player.css` 同类历史注释一并收口（保留 C4 删除说明一行）。

### C5.5 内核失败自动转 qBt（新增批，主人 2026-12-20 拍板 §0.9）

- 现行为：`torrent-playback.runCandidate` 在 route=`qbt`/内核失败时只弹面板给手动「转完整下载」（:345-366 fail/fallbackToQbt）。
- 改为：命中「应走 qBt」的固定情形时**自动** `b.download.addTorrent({url:magnet})` 并 toast 告知，随后关闭/替换播放层；非 fallback 类错误维持现有失败面板。判据复用 `desktop/stream-kernel/route.js` 的 `FALLBACK_ERRORS` 与 route reason（KERNEL_QBT/MODE_OFF/V2_UNSUPPORTED/GRAY_MULTI_FILE）。
- 边界：自动转仅针对 BT 候选；qBt 任务不受边看边删约束；不新增下载管理 UI；失败时保留手动重试按钮。
- 完成标准：vm 用例覆盖各 qBt 判定分支的自动/手动行为；全量回归；计划回填。

#### C5.5 执行记录（2026-12-20）

- **实现**（`public/video/torrent-playback.js`）：新增封闭判据常量 `QBT_ROUTE_REASONS`（route reason 四值 MODE_OFF/KERNEL_QBT/V2_UNSUPPORTED/GRAY_MULTI_FILE）与 `FALLBACK_ERROR_CODES`（与 `desktop/stream-kernel/route.js` 的 `FALLBACK_ERRORS`、`huilian-player-bar.js` 内联表**逐项同源**）；`runCandidate` 在 route / addMagnet / getUrl 三处命中即走 `autoFallbackToQbt` → `download.addTorrent({url:magnet})` + 固定 toast「已改用完整下载（qBt）」+ `api.close()`，不弹手动面板。
- **手动口径保留**：未命中清单的错误仍走原失败面板（换源重试 / 转完整下载 / 关闭）；自动转失败（桥不可用 / addTorrent 失败）回落该面板并提示。共享转换核心 `convertToQbt`；bar 的 `onFallbackQbt` 接线改指同一自动路径（去重 + 失败回落），消除第三份仅手动的实现。
- **边界**：仅 BT 候选；qBt 任务不记入 `addedBtihs`，边看边删/退出清理均不误删；同一候选每轮只自动一次（`autoQbtTried`，reset 清空）。内核运行期停滞/超时族（STREAM_STALLED / STREAM_METADATA_TIMEOUT / TORRSERVER_*）经 FALLBACK_ERRORS 纳入自动清单。
- **测试**：`tests/b5-torrent-playback.test.js` 扩至 17 例——四 route reason 自动分支、addMagnet/getUrl FALLBACK 自动分支（断言入参 magnet、流式任务回收、qBt 不被 download.delete）、非清单手动分支、自动失败回落与手动重试、bar 连点去重、三处清单一致性用例（含反向断言）。b5 全绿；相关套件 91/91。
- **回归**：`node tests/run-all.js` 实测 **372/374**，余 2 失败均为并发会话新增模块的钉桩差异（`bundle-modules` / `platform-login-removal`，现场 135 vs 钉死 134），与本批无关；`npm run bundle` + `npm run bundle:check` 通过（bundle 产物按脚本改动重建）。

#### C5.5 评审返修（C5.5-R1，2026-12-20）

- **P2 错误文案归一**：`torrent-playback.describeError` 对**未收录 error 串**只做泛化展示（统一兜底「操作失败，请稍后重试」），不再把桥层原始 message 拼进 toast/面板——download.* 边界可能回传带 IP/端口/res.body 的原文；新增 `QBT_UNREACHABLE` / `QBT_NOT_FOUND` / `QBT_ADD_FAILED` 中文映射备用；头注释「桥层错误已是固定英文串」已纠正为「一律归一、未收录不泄露原文」。新增 D5 用例：模拟主进程返回含 IP/端口/`res.body` 的 message，断言 UI 只出现固定中文文案、零原文泄漏（自动与手动两条路径均覆盖）。
- **P3 bar 回落按钮静默失效**：`autoFallbackToQbt` 在失败（桥不可用 / 缺 magnet / addTorrent 失败）时立即清除该候选的 `autoQbtTried` 标记，保证同一轮内再次点击 bar 停滞「转完整下载」可重新发起并获反馈；失败统一收敛到层内失败面板，避免 bar 降级面板与层内面板语义混淆。新增 D6 用例（首次失败清标记 → 二次点击重试成功关层）。
- **P3 注释/结构**：删除头注释失真的「单文件 ≤ 500 行」；`convertToQbt(c,o,seq,handlers)` 成为唯一转换核心（只发起 addTorrent + 归一结果，不弹 toast/面板/关层），自动路径仅额外注入 toast/close/去重与失败回落，手动路径只注入提示文案，消除两份实现漂移。
- **口径明确（登记）**：仅 **route reason 四值** 与 **addMagnet / getUrl 命中 FALLBACK_ERRORS** 的返回码才自动转 qBt；**播放中停滞（bar stalled）仍需用户点击**「转完整下载」，不自动触发。
- **真机项登记（本环境不可得，待真机）**：① qBt 实机连通性（qbt-add 首启改密/连不上时 UI 是否只呈现固定中文文案、日志不含原文）；② 自动转收尾时序（addTorrent 返回 ok 后 qBt 任务在列表可见、已入队流式任务回收无残留、层/bar 收起时机）；③ 同一 magnet 是否被 qBt 重复入队（qBt 自身去重 vs `autoQbtTried` 各管一段）；④ bar 停滞按钮在「自动失败 → 同轮重试」链路中的可达性与反馈。
- **测试**：`tests/b5-torrent-playback.test.js` 由 17 例扩至 **19 例**（新增 D5/D6），b5 全绿；全量回归见下条。

### C6 全量回归 + 收口（七期 C4）

- 全量回归两种口径；回填进度表；CHANGELOG 增 v0.1.5 待发版草稿（不发布）；真机清单更新；遗留汇总（含体积变化、是否建议重打包）。

#### C6 执行记录（2026-12-21，文档批）

- **全量回归**：`node tests/run-all.js` 实测 **372 / 374**（文件级），失败仅 `bundle-modules.test.js`、`platform-login-removal.test.js` 两例，均为 `135 vs 134` 钉桩差异；`npm run bundle:check` 通过（合并载荷 + 17 段 / **135 个模块**；video **8 段 / 123 个脚本**，产物与源码逐字节一致）。
- **失败归属核实**：现场模块数 135 来自并发会话未跟踪文件 `public/js/modules/03-beat/07-style-probe.js`（`git status` 为 `??`，`git log --all` 无该文件提交），非本期限任何 C0–C5.5 提交引入；用例钉死 134 属他批，本批如实记录、不代改。
- **文档产出**：§4.1 执行进度表（C0–C5.5）、§4.2 真机验证清单（8 项，本环境不可得）、§4.3 遗留汇总（10 条）；`CHANGELOG.md` 增 `## v0.1.5（草稿，未发布）`；impact §9 补 C6 真机口径。文首状态改为「已执行（未发布）」。
- **版本与打包**：未改 `package.json` 版本号（保持 0.1.4），未重打包；体积收益（约 16.29MiB vendor + 1.25MiB 模型）为源码树口径，待重打包兑现（§4.3-⑩）。

## 4. 需要主人拍板的决策项（执行前）

1. **预热**（C2）：做（默认关）/ 不做 / 只做排序不做预热。推荐「先不做，仅 C1 排序+理由」，预热登记后续版本。
2. **排序口径**：A＝保持「清晰度优先」叠加惩罚项（改动小，推荐）；B＝改为「相关性→watch score」完全对齐 TorrentPlayer（改动大，需重写比较器与用例）。
3. **是否引入存储上限/自动清理**：建议本期不做。
4. **CMS/Kazumi 隐藏开关位置**：维持现详情页/设置内，随设置面板迁移，不新增入口。
5. **qBt 完整下载任务**：确认不受边看边删约束（本文件 §0.6 已按是处理）。
6. **qBt 完整下载的产品连续性（已拍板 §0.9）**：采用②补自动回落；不补下载管理 UI（任务列表/进度/删除/打开入口仍缺，登记遗留）。

### 4.1 执行进度表（C0–C5.5，C6 本批收口）

提交均在本地 `main`，均未 push。计数口径以各批「执行/返修记录」的提交时实测为准。

| 批次 | 提交号 | 内容 | 状态 | 评审结论 |
|---|---|---|---|---|
| C0 | `4e16c02` / `3735bf9` | 只读影响清单与迁移设计（`…-fusion-impact.md`，含依赖图、死引用、边看边删三触发点、vendor/端点独占清单） | 已完成 | 双子评审通过：正确性无 P1；范围评审 2×P1、6×P2、6×P3 全部返修闭环（impact v2） |
| 语义落定 | `ac29ebc` | SPECIAL_PROTO 磁力链直连起播 + 退出即删两项主人拍板落档 | 已落档 | 主人 2026-12-20 拍板（§0.7 / §0.8） |
| C1 | `94f3640` / `cfaa765` | Torznab 候选质量分级与排序增强：新增 `desktop/torznab/quality.js`（Playability 五档/`suspect_size`/ContentKind），`rank.js` 叠加 watch score 惩罚与固定枚举理由，面板加「推荐」徽标 | 已完成 | 评审返修闭环：排序口径回归（清晰度↓有 hash↓watchScore↓…）、推荐守卫与 ContentKind 类别接线 |
| C2 | —（无提交） | 「选中即预热」（可选批，默认关） | **暂缓（不做）** | 经 C1 评估默认不做；内核预热通道已具备（impact §7/§12），仅排序+理由交付，登记遗留（§4.3-①） |
| C3 | `a1f57d1` / `ec6171b` | mpv 播控解耦为全局浮层（`global-player.js`）+ 边看边删三触发点（eof/关闭/换源），移除 `SFV.huilianPage.handoff` 依赖 | 已完成 | 评审返修闭环：保留语义退役、记账改集合、首次选源接 delete、退出清理顺序、删除失败可见 |
| C4 | `8de6f61` / `3b40576` / `e6038b8` | 删「汇联」页与队列壳；设置入口迁首页工具排齿轮；`global-player.js` 静态注册进 `index.html` | 已完成 | 评审返修闭环：设置齿轮死链修复、visibility 隐藏红线迁移、CSS 契约补测、注释收口；统一全量计数口径 406/409→406/410 |
| C5 | `66b4643` / `d8577ce` / `a7cf1f4` / `ff78215` | 删「世界」页全套（含一起看/`lighthouse/**`）、服务端独占端点、专属 vendor 与孤儿模型 | 已完成 | 评审返修闭环：恢复被误删的任务栏歌词 UI、router/nav 通用补测、注释通用化、孤儿模型清理；实测 371/373（余 2 为并发钉桩差异） |
| C5.5 | `4e6e878` / `9cb65c6` | 内核/路由判定走 qBt 时**自动**转完整下载（封闭判据 + 去重 + bar 同路径 + 失败回落） | 已完成 | 评审返修闭环：错误文案归一、bar 回落可重试、转换核心统一；实测 372/374 |
| C6 | 本批提交（见 git log，未 push） | 全量回归 + 进度回填 + CHANGELOG v0.1.5 草稿 + 真机清单 + 遗留汇总 | 已完成（文档批） | 见 §4.1–§4.3；本环境不可得真机 |

### 4.2 真机验证清单（本环境不可得，全部待真机）

以下项在沙箱内不可复现，须在真机（Windows + 安装包）验收；沿用六期公网 swarm 口径。

1. **导航只剩首页的入口可达性**：删「世界」「汇联」后，底部/顶部导航只剩首页；从首页到详情、播放、返回的全链路无空白页、无死链（原汇联页内入口随页消失）。
2. **设置齿轮布局与点击**：首页右上工具排新增齿轮 `#sfv-stream-settings-btn` 在窄窗/多按钮同排下不重叠、可命中（避开宿主 44px 拖拽区）；点击可打开流内核与种子索引器面板。
3. **候选面板观感与推荐理由可读性**：Torznab 候选列表的「推荐」徽标与固定枚举理由串清晰、不截断；远端标题一律 textContent，无注入/乱码。
4. **全局浮层跨页存活**：影视态切页/返回时 mpv 浮层不被 router 清空、任务不丢；`document.hidden` 隐藏时拆 overlay 不删任务，恢复显示不自动重挂，新一轮起播可再触发。
5. **eof/关闭/换源删除时序**：正常播完自动删任务+文件且不弹「删/留」面板；用户关闭、换源（BT→BT、BT→非 BT）回收本轮 btih；qBt 完整下载任务不受影响。
6. **退出即删清盘**：关闭窗口时残留流式任务按 `remove(deleteFiles=true)` 清空（对内核未启动/索引缺失容错），磁盘无残留、索引无脏条目。
7. **qBt 自动转连通与收尾**：qbt-add 首启改密/连不上时 UI 只呈现固定中文文案、日志不含原文；addTorrent 返回 ok 后 qBt 任务在列表可见、已入队流式任务回收无残留、层/bar 收起时机正确；同一 magnet 不重复入队；bar 停滞按钮「自动失败→同轮重试」可达且有反馈。
8. **公网 swarm（沿用六期）**：真实公网种子的起播时间、Range seek、弱网与大文件表现。
9. **updater 早退清盘时序（九期 G3 补登）**：`quitAndInstall` 触发的 before-quit 有界清理（先收 mpv → 内核 stop → store/磁盘清扫）须在安装器接管前完成；退出后 `downloads` 与流式缓存无残留，更新正常落地。
10. **多文件选集 GUI 观感（九期 G3 补登）**：≥2 视频文件时控件条出现「选集」；长名截断/限宽换行、超高可滚动、当前集强调高亮；切换时旧画面销毁后重建，失败可重试且不误删任务。

### 4.3 遗留汇总（集中登记，待后续批/主人裁决）

1. **C2 预热暂缓**：内核侧 `streamUrl(...,{preload})`/`prefetch(hash)` 通道已具备（impact §7/§12），但 `ipc-video.getUrl` 未透传 preload，且本期默认不做；如需启用需单开批并设计「未观看任务」生命周期与清理。
2. **qBt 无任务管理入口**：自动转/完整下载产生的 qBt 任务没有应用内列表、进度、删除、打开入口（§0.9 明确不补 UI），用户只能去 qBt 自身界面管理。
3. **geojson 打包去留（已删除，历史台账）**：`public/data/boundaries/{china-provinces,china-cities,world-countries}.geojson` 合计约 2.56MB，删世界页后已无消费者；**主人 2026-12-22 裁决删除，九期 G3 已逐个显式路径落实**（见 `2026-12-22-bt-live-g3-findings.md` §6-C）。
4. **`_archive` 打包去留（已删除，历史台账）**：`public/video/_archive/`（21 文件 / 约 211KB）不参与构建与测试，原随 `public/**/*` 进包；**已随裁决C 删除**，`build.files` 走 `public/**/*` 通配，无需新增排除项。
5. **`preload-video.js` 死白名单**：`qbtList/qbtFiles/qbtProgress` 三个 IPC 通道暂无幸存 UI 消费，仅登记不擅动。
6. **`makeAddParams` 随页退役**：原 `huilian-queue.js` 的 `makeAddParams` 已随 C4 删页自然消失（现仓 grep 为零），回落判定由 `torrent-playback`/bar 内联表与 `route.js` 承担。
7. **eof 后播放层未自动收起**：流式任务播毕已自动删任务+文件，但 bar/overlay 仍停留、画面静止需手动关闭（C3 登记，C4/C6 评估未改）。
8. **尾部 `.TS` 判定遗留**：`quality.js` 中 `.ts` 末尾一律按扩展名处理（`containerOf` 判 legacy，`sourceOf` 不判 telesync），对真实 telesync 命名存在误伤风险，本期不做行为改动。
9. **并发失败待他批收口**：`bundle-modules` / `platform-login-removal` 因并发会话未提交模块 `public/js/modules/03-beat/07-style-probe.js`（现场 135 vs 钉死 134）而失败；归属他批，须由其补提交/补钉，本批不代改。
10. **体积收益需重打包兑现（已由九期 G4 兑现，2026-12-22；评审返修补正口径）**：本期删除约 16.29MiB vendor + 约 1.25MiB 模型为源码树口径；九期 G4 以干净 worktree（`7900dcf`）重建后确认包内 vendor/模型/geojson/`_archive` 全部缺席，载荷层 −20.0 MiB。**主对照＝同配方 `3478e8a` 复算：−6.383 MiB**；对已发布 v0.1.4 的 −0.676 MiB **不作为纯净删除收益**——已发布包未现场跑 `npm run bundle`（0 个 `.bundle.js`、node_modules 781 文件/10.29MB），G4/复算含现场 bundle（29 个、2,285/26.23MB），G4 载荷实际大 ~5.4MB、靠压缩显小。详见 `2026-12-21-bt-live-g4-repackage.md` §3。

## 5. 红线

沿用仓库红线：显式路径提交、禁 `-A/-u/.`、stash/reset/push；保留并发 WIP（工作树当前有大量他会话未提交改动，提交一律 hunk 隔离）；每批一次双子 reviewer；测试只增不减；注释/文案中文；异步代次守卫；IPC `{ok,data}/{ok,error}` 形状；远端不可信文本一律 textContent。

## 6. 风险与依赖

- 删世界页会永久移除「一起看」能力（已确认）；服务端僵尸端点须同批清理。
- 「边看边删」误删会中断播放：删除触发严格绑定 eof/关闭/换源并做代次守卫（C3 重点）。
- 预热若引入，会产生「未观看任务」；清理时机不清则会退化为常驻垃圾（C2 前提）。
- 并发会话可能正在改共享文件（nav/router/index.html/server.js/package.json/desktop/ipc-video.js）。
- 本环境不可得真机/公网 swarm，相关验证一律登记「待真机」。

## 7. 与七期草案的关系

本文件取代 `2026-12-20-bt-only-single-nav.md` 的批次设计（七期 C0–C4 → 本期 C0–C6，其中 C1/C2 为新增借鉴批，C3–C6 对应七期 C1–C4）。七期草案保留为历史；若主人批准本期，C0 文档中应注明该替代关系。
