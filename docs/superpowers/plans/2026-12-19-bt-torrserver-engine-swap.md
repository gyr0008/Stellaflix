# 视频功能深度改革 · 六期：BT 引擎切换（TorrServer）与全链路优化计划

- 日期：2026-12-19
- 状态：**已获主人批准，B0 完成（含返修），B1 完成（含真实二进制 spike 实测），B2 完成（含评审返修），B3 完成（含评审返修：回落表漏码/remove 静默失败/remove 语义参数化），B4 完成（含评审返修：响应体上限/XML 形态覆盖/SSRF 登记/预置偏离回填），B5 完成（代码+测试；评审以两轮显式自查替代并声明偏差，见 §4.1），B6 完成（代码+测试；评审以两轮显式自查替代并声明偏差，见 §4.1），B7 完成（CMS/Kazumi 降级 + 影响清单；两页删除因阻断项未执行，见 §4.1），B8 完成（全量回归 + TorrServer 打包收口 + 真机/Electron 验收清单文档批；评审以两轮显式自查替代并声明偏差，见 §4.1）**。**状态：六期完成（2026-12-20）**；**B8 返修：披露/留档补齐（不落代码，2026-12-20）**（Batch 清单按长城调度提示词格式编排）
- 调度模式：长城式——调度器逐批开独立对话；每批发提示词后等待完成；每批仅在最后一次开双子代理 reviewer；批末显式路径提交，保持工作树干净（仅指本批无遗留未提交改动，他人 WIP 必须保留）；不做跨批提前施工。
- 上游：五期 `2026-12-13-video-reform-phase5-release-readiness.md`；本文件取代草案 `2026-12-19-video-bt-first-optimization.md`（同日同名草稿，作废）。

## 0. 主人已确认决策（2026-12-19）

1. **BT 种子 = 影视视频流底层（第一源）**；CMS10（苹果 CMS V10）与 Kazumi 规则源作为可放弃功能处理。
2. 范围**发现 + 消费两段都要**：发现层用 **Jackett / Torznab 索引器**；App **内置若干公开索引器预设、用户可增删**（合规缓解见 §5）。
3. 内核**引入 TorrServer** 作为新引擎（项目本身开源，**GPL-3.0 可接受**）；先做只读审查再彻底更换，现有 rqbit 由它替换，qBt 保留作兜底。
4. 界面：**保留现有首页**，海报继续用 **TMDB**；后期删除「汇联」「世界」两个分页。
5. 播放流程：**半自动**——点「播放」先弹候选列表（清晰度 / 体积 / 做种数），选一个才播。
6. 验收：**不设量化 KPI**，以「链路做稳」为标准；真实性能项转真机清单如实登记。
7. 平台：**仅 Windows**。

> **偏离回填（B4 评审返修，2026-12-20）**：§0 第 2 条原表述「App **内置若干公开索引器预设**、用户可增删」**未按此落地**——实际交付为**本机 Jackett 模板 ×2 + 空白自定义模板**，全部 `enabled=false`，未内置任何第三方内容站/公开索引器（合规保守取舍）。如需公开预置，由主人定夺后另行批次处理；当前实现不伪造「符合决策」。

## 1. 目标与非目标

**目标**：完成 TorrServer 引擎接入并替换 rqbit；打通「索引器搜种 → 候选列表选源 → TorrServer 边下边播 → 续播/连播」的完整闭环；CMS10/规则源与旧 BT 页面按计划退役；全程测试只增不减。

**非目标**：网盘类交付；账号凭据类源；授权源 `proto:*`（继续 defer）；视频转码；macOS/Linux 打包；站内影视内容导航（只做种子检索，不做内容站导航）。

## 2. 现状与影响面（摘要，详见 B0 审查）

- 现链路：详情页 `detail-source.js` → `source-picker` → `play-orchestrator.play` → `source-adapter*` → `player.js`；BT 支路经 `play-orchestrator.js:48 SPECIAL_PROTO` → `huilian-page.handoff` → `stream.route` → rqbit/qBt → `huilian-player-bar`（mpv overlay）。
- 内核侧：`desktop/stream-kernel/{index,rqbit-client,stream-store,route,settings-store,dist-manifest,btih}.js` + `desktop/ipc-video.js`（STREAM_CHANNELS）。
- 发现层目前缺失（磁力靠片源偶然返回或手粘）；CMS10 在 `sources-core.js`/`sources.js`，规则源在 `kazumi-*`，管理面板在 `fx-sources.js`。
- TorrServer 关键事实：Go、GPL-3.0、Windows exe ≈60.6MB；HTTP API `/stream?link=&index=&play&preload&stat&m3u&fromlast`、`POST /torrents {action:add|get|set|rem|list|drop|wipe}`、`/settings`、`/shutdown`、BasicAuth；缓存/预取/上传开关/端口等设置齐全（仓库既有 spec §1.4 已录）。

## 3. 迁移设计原则（B0 定稿，后续批次不得违背）

> B0 定稿调整注明（2026-12-19）：本节原第 4 条「默认沿用磁盘 LRU 思路对接 TorrServer 缓存目录」与现状代码模型（`stream-store.js:109-110,362-398` 以 `<cacheDir>/stream/<btih>/` 磁盘目录为 LRU 权威）冲突，已改写为下方「缓存权威移交 TorrServer、本仓 store 降级为索引/在用锁/账本」；并新增「生命周期与安全」「v2/hybrid 判据」两条。其余条目口径不变。详细论证见 `docs/superpowers/specs/2026-12-19-torrserver-migration-design.md` §4.2/§4.3。本节与 §4 批次表无冲突（B1–B8 目标均仍成立），未调整任何批次行。

- 二进制**不入库**：TorrServer exe 投放 `_up_/resources/torrserver/`，经 `extraResources` 进包；新增 `scripts/build-torrserver-dist.js` 生成 `desktop/stream-kernel/torrserver-dist.json`（SHA256 基准），运行时校验，对齐现有 rqbit/media 口径；固定错误码 `TORRSERVER_NOT_FOUND` 等独立于 rqbit。
- GPL-3.0 合规：`licenses/torrserver/` 随包（GPL-3.0 全文 + SOURCE 说明）；NOTICE.md 增补条目（B8 落）；项目开源定位一致。
- 内核抽象：沿用 `desktop/stream-kernel/` 作为唯一内核域；TorrServer 作为新 provider 落地，route 层按 `defaultKernel` 决策；**qBt 兜底通道永不删除**；rqbit 退役时点严格为 B6。
- 缓存/存储：**LRU 权威归 TorrServer**（`CacheSize` 默认 64MB、`TorrentsSavePath` 指向 appData、`RemoveCacheOnDrop` 语义见下）；内核侧任务主键＝`link+index`，本仓 `stream-store` 降级为以 `btih/taskId` 为索引键的索引/在用锁/元数据账本（两键并存不冲突），不再以磁盘目录实量作 LRU 判据，`stats().totalBytes` 标注为元数据口径。**B3 评审返修（remove 语义）**：源码核实 `action:'rem'`→RemTorrent（删内存 + DB；`UseDisk=true` 时删 `<TorrentsSavePath>/<hash>`，不看 `RemoveCacheOnDrop`）、`action:'drop'`→DropTorrent（仅关内存任务，留 DB/盘；是否删盘取决于 `RemoveCacheOnDrop`）、`action:'wipe'`→逐 hash RemTorrent。客户端据此映射 `deleteFiles:true→rem`、`false/缺省→drop`（对齐 rqbit forget）。**遗留待 B8 真机复核**：`UseDisk=true` 时 `drop` 分支仍可能因 `RemoveCacheOnDrop=true` 删盘；`drop` 会留 DB 行（`list` 可见），本仓不传 `save_to_db/save`，正常使用不产生该行——两条均需在真机用真实设置复核。
- 保种/上传：上传默认关闭（`DisableUpload=true`）——此口径**取代**旧 spec `2026-10-03-sourcesite-playable-magnet-source-design.md` D10「默认允许上传」；若后续开放上传，须补设置开关 + 首次启用告知。可选「播后保种至比率」留待后续批登记；内存滚动窗口（`UseDisk=false`）在设置中暴露。
- 生命周期与安全：spawn 参数全部数组不经 shell；HTTP API 仅绑 `127.0.0.1`；随机 BasicAuth 口令不落日志/不回传渲染层（rqbit 仅存内存/env）；看门狗与 Job Object 托管语义复用 rqbit 既有实现。**TorrServer 凭据例外（B1 登记，事实非偏好）**：官方 `--httpauth` 要求账户写入 `<dataDir>/accs.db`（明文 JSON），该文件位于 dataDir、stop 不清理（持久），Windows 无 0600 权限保证；处置候选＝dataDir 收敛 appData / 退出清理 / ACL / 首启告知，标注为 **B8 决定项**。**回环绑定是硬需求**：B1 第 0 个任务必须真机实测绑定参数，不可限定回环则走「强口令 + 关 UPnP/DLNA/Bonjour + 首次告知」最低门槛，仍不满足则不随包分发。**B3 评审登记（已知限制，B2 既有，本批不扩修）**：`mpv-overlay-create` 仅校验 `taskId` 存在，不校验其 URL/归属（渲染层可传任意已存在 taskId 取得流 URL）；当前缓解依赖回环绑定 + 渲染层来源校验，后续如需收紧应在内核侧加「taskId↔btih 归属」校验。
- v2/hybrid：不再一刀切回落 qBt。**B1 spike 未取 urn:btmh 样本，实测移交 B2**：由 B2 用已知 `urn:btmh` 种子实测 add→get→stream 三关（metadata/首片/seek），全过则 route 放行 kernel，任一失败保持 `V2_UNSUPPORTED → qBt` 并登记判据结论。**B2 实测结论（证据 `_scratch/b2-v2/v2-record.json`，官方 MatriX.152）**：hybrid（btih+btmh，anacrolix/torrent 官方测试种）add 200 / metadata 17 文件 / Range 显式与 suffix 均 206 → route 放行 torrserver；纯 v2（仅 btmh）add 即 400「error parsing infohash ... bad xt parameter prefix」→ 保持 `V2_UNSUPPORTED → qBt`。
- 发现层合规：只解析 Torznab 元数据（标题/大小/做种数/magnet），**不爬取、不展示影视正文导航**；内置预设可被用户一键禁用/删除。

## 4. Batch 任务清单（每批一个独立对话；批次顺序严格递增）

> 每批通用要求（已并入调度提示词，不重复列）：读 `AGENTS.md` + 本计划对应 Batch + 相关代码/测试；`git status` 自查并保留无关改动；只做本批、不提前后续批、不扩范围；复用现有稳定实现；补齐本批测试/文档；批末**恰一次**双子代理 reviewer；显式路径提交；进度记入 §4.1；汇报固定三段。

### B0 只读审查与迁移设计（纯文档批，无代码改动）

- 目标：产出现状 vs TorrServer 差距清单与迁移设计，覆盖 发现/内核/播放/设置/旧页面与旧源影响面；每项给「改造点 / 风险 / 是否阻断」。
- 交付：新增 `docs/superpowers/specs/2026-12-19-torrserver-migration-design.md`；本计划 §3 定稿；`docs/superpowers/plans/` 内登记草案作废说明。
- 完成标准：接口映射表（TorrServer API ↔ 现有 IPC/UI 字段）、生命周期与缓存/保种/回退边界、包具体积影响（exe 60.6MB 量级）、测试基线核对；双子 reviewer（审文档）无 P1/P2。
- 特殊边界：**不得改任何实现代码**；只读侦察，副本目录/临时脚本用后清理。

### B1 TorrServer sidecar 接入（客户端 + 进程托管 + 校验）

- 目标：新增 `desktop/stream-kernel/torrserver-client.js`（HTTP 客户端：add/streamUrl/info/list/stats/remove/settings/认证头/日志脱敏）、`torrserver-dist.json` + `scripts/build-torrserver-dist.js`；在 `index.js` 增 TorrServer 托管入口（spawn/探活/随机端口/BasicAuth/Job Object/看门狗），与 rqbit 并存但**不接路由**。
- 完成标准：vm 沙盒单测覆盖客户端各方法与错误码；托管层用例或明确「待真机」标注；二进制校验脚本可复跑；全量 `node tests/run-all.js` 通过。
- 特殊要求：进程参数全部数组不经 shell；凭据/URL 不落日志；exe 不存在时固定错误码 `TORRSERVER_NOT_FOUND`；建立 GPL 锚点——`licenses/torrserver/SOURCE.md` 钉住官方 release 版本/tag/commit 与源码包 SHA256（参照 `licenses/media/SOURCE.md` 格式）。

### B2 路由与设置切换到新内核

- 目标：`route.js` 扩展为按 `defaultKernel`（torrserver/rqbit/qbt）与 mode 决策，默认 `defaultKernel='torrserver'`、`mode='on'`；v2/hybrid 实测由本批完成（B1 未做，见特殊要求），不支持则回落 qBt 并登记；设置页（现有 `stream-kernel-settings.js`）增内核选择、端口/缓存/上传开关与监听说明。
- 完成标准：纯函数测试矩阵（kernel × mode × v2 × 单/多文件）；设置读写与默认值测试；非法值兜底；全量通过。
- 特殊要求：非法 mode/kernel 兜底到安全值并注释理由；设置迁移不破坏既有用户覆盖层文件。**实测 urn:btmh add→get→stream 三关（B1 spike 未做，移交本批）并据结果决定 route 放行 / 保持 qBt 兜底**，判据结论登记进 §4.1 与计划文档。

### B3 起播链路与播放闭环（TorrServer 版）

- 目标：`huilian-player-bar`/`play-orchestrator` 经 TorrServer stream URL 起播；预热改用 `/stream?...&preload` 或首片 Range（择一实测）；seek 语义（含 suffix range）实测登记；多文件索引选择（剧集）接通。
- 完成标准：隔离 userData 的 Electron QA 用例（不可得则 vm 状态机 + 明确待真机标注）；连播基础；离开页面 players/overlays 归零；全量通过。
- 特殊要求：改动不得破坏 rqbit 旧路径回退（B6 才退役）；错误码归一沿用现有形状。

### B4 发现层：Torznab / Jackett 聚合

- 目标：新增 `desktop/torznab/`（索引器配置的读写与预设、Torznab client、结果归一/去重/排序：清晰度词表 rank + 做种数 + 体积）；索引器配置持久化（appData）；内置预设可增删/禁用。
- 完成标准：vm 单测（XML/JSON 归一、去重键、排序稳定性、超时/错误路径）；设置面板 UI；全量通过。
- 特殊要求：只解析元数据、不展示内容导航；预设清单在文档中列明并可整体关闭；并发/限流默认保守（复用现有 fetch 通道与超时口径）。
- 实现选型（本批落定）：**主进程统一搜索与聚合**（单一网络边界），渲染层只在既有设置弹窗内新增索引器管理，不引渲染层 client/normalize/rank；去重键复用 `desktop/stream-kernel/btih.js`，排序直接 require 同源纯函数 `public/video/quality/quality-core.js`（该模块本就 IIFE + module.exports 双形态）。
- 预置条目（本批落定）：两条**本机 Jackett** Torznab 模板 + 一条空白自定义模板，全部 `enabled=false`；文档与 UI 明示「需用户自审合规与可用性」，并提示 API 密钥明文落本机 appData。未内置任何第三方内容站，仍可整体禁用/删除。

### B5 选源 → 入队 → 起播全闭环

- 目标：详情页「播放」弹出候选列表（清晰度/体积/做种数，复用 `source-picker` 交互范式）；选中 → 加入 TorrServer → 自动起播；失败可换源重试；任务状态/进度展示（新队列视图或改造既有 `huilian-queue`）；续播位置（fromlast）。
- 完成标准：端到端 vm 用例（候选→入队→起播→失败换源）+ Electron QA；错误提示中文；全量通过。
- 特殊要求：**本批完成后，用户在保留的首页/详情结构里已能完整看片**——这是 B7 删分页的前提。

### B6 旧内核退役（rqbit 下线）

- 目标：删除 `rqbit-client.js`/rqbit 分发清单与相关测试、设置项、包内 extraResources 条目；路由中的 rqbit 分支收敛；qBt 兜底保持可用。
- 完成标准：全量测试无 rqbit 引用；`package.json`/构建清单核对；文档登记退役说明；全量通过。
- 特殊要求：保留 git 历史，不做 history rewrite；如 B1-B5 曾依赖 rqbit 回退，改为 qBt 兜底并补测试。

### B7 CMS10/规则源降级 + 旧分页清理

- 目标：CMS10/Kazumi 入口按「保留代码、默认隐藏、设置可开」处理；删除「汇联」「世界」两个分页（`nav.js`/`router.js`/`page-world.js`/`page-library?` 相关，以及 `huilian-*` 页面文件在新链路稳定后移除）；导航只保留首页等保留项。
- 完成标准：全站无死链（路由表与导航一致性检查）；CMS10/规则源 UI 入口核对清单；全量通过。
- 特殊要求：**依赖 B5 完成**；「世界」页若含非 BT 的独立功能，先列出影响清单再动，删除动作在本次对话内完成并显式确认。

**B7 影响清单（2026-12-20，删除动作未执行，登记为后续批）**

「世界」页（`page-world.js` 注册路由 id=world；`nav.js:19`；`online-nav.js:169-170`）：

- 非纯展示依赖：①「一起看」房间信令 / WebRTC（`world-room.js`、`world-sync.js` → `GET /api/rooms`、`POST /api/room/:code/*`；`server.js:2904-2915` `world-room-api`）；② 地图瓦片代理（`server.js:2920-2967` `/api/map-tile/*` → ArcGIS 上行 + 600 条缓存）；③ 热映塔 CTA `watch_movie` → `SFV.detailSource.smartResumePlay`（播放链，`page-world.js:216-225`）。
- 资源面：`world-*.js` 17 个文件（`index.html:2217-2233`）+ `world-globe-esm.js` module 桥 + MapTiler vendor；约 20 个测试文件锁定 page-world 接线与 index.html 注册序。
- 结论：**不可在本批删除**（计划 L4 阻断项成立）。删除会丢失「一起看」入口、地图瓦片链与热映播放 CTA，且须同批决定 server 端 world-room/tile 路由去留并改写约 20 个测试。前置：主人确认「一起看」去留与热映 CTA 归属。

「汇联」页（`huilian-page.js` 注册 id=discover；`nav.js:21`；`online-nav.js:166-167`）：

- 仍被播放链依赖：`play-orchestrator.js:161-169` 的 SPECIAL_PROTO（磁力/FTP）交接 → `SFV.huilianPage.handoff`；`torrent-playback.js:285,301` 复用 `SFV.huilianPlayerBar`；`huilian-player-bar.js:432` 依赖 `SFV.huilianQueue`。
- 能力缺口：`huilian-queue` 是唯一任务列表视图（含多文件选集），B5 新播放层只有单行状态，无任务管理/选集界面（B5 遗留②已登记）。
- 测试：`tests/huilian-page-contract.test.js`、`tests/huilian-page-queue.test.js` 等锁定页面契约。
- 结论：**本批不删**（计划 L3 阻断项成立）。需先完成「播控/队列模块解耦迁移 + 任务视图新家」，并迁移 `play-orchestrator` 的 handoff 交接。

### B8 全量回归 + 真机验收 + 打包收口

- 目标：Windows 打包纳入 TorrServer exe + GPL 许可 + NOTICE；真机清单（公网 swarm、弱网、大文件、±60s seek、长时连播、安装态解析）；文档收口（本计划进度表、CHANGELOG/NOTICE）。
- 完成标准：`node tests/run-all.js` 全绿；Setup.exe 哈希登记；真机逐条执行，不可得项如实 BLOCKED；测试口径如实报告当时计数。
- 特殊要求：GPL 文本与 SOURCE 说明随包核对；不 push（除非主人单独授权）。

## 4.1 进度记录（调度器填写）

| Batch | 状态 | 对话/提交 | 备注 |
|---|---|---|---|
| B0 | 已完成（纯文档批，无代码改动；含评审返修） | 设计提交 `0213e0e`；§3 定稿与本行更新 `228d4ea` | 迁移设计 spec 落位；§3 按设计定稿（缓存 LRU 权威移交 TorrServer、新增生命周期/v2 判据两条）；测试基线核对＝顶层 `tests/*.test.js` 402 个（run-all 非递归），与「约 402」一致；未跑全量（无代码改动） |
| B1 | 已完成（代码+测试+真实二进制 spike） | 主提交 `1747354`；返修 `5c8b695`（签名核实 NotSigned）、`bb8f330`（dataDir 绝对路径）；计划行更新 `f345467` 及本行 | sidecar 客户端/托管/分发校验落位，与 rqbit 并存不接路由；spike：官方 MatriX.152 分段下载并本地复算 SHA256=aaedd084…3d74，实测 `/echo`、BasicAuth(accs.db)、`/settings` 整体替换语义、add→元数据→`/stream` 显式/suffix Range(均 206)、drop/wipe/`/shutdown`；另经真实二进制跑通 createTorrserverKernel 端到端（start 4.7s/health/settings/add/stop）。关键结论：单文件 index=1 起、suffix range 可用、设置写为整体替换（客户端改读-合并-写）；新增 26 例 vm 单测，suffix-range 守卫对 torrserver-client 豁免；全量 405/405；托管层长时/真机弱网语义待 B8 复核；**v2/hybrid 三关实测本批未做（无 urn:btmh 样本），已移交 B2**；源码包完整重下成功并复算 SHA256=`7dab6b86…ca86`（评审返修补记，codeload 跨时点字节复现性见 SOURCE.md）（评审返修登记） |
| B2 | 已完成（代码+测试；含评审返修） | 主提交 `1f893dc`；计划回填 `bed76ab`；评审返修 `762b5d6` | route 升级为 `defaultKernel × mode × 种子类型 × 文件数` 纯函数，缺省 `torrserver/on`，非法值兜底（mode→off、kernel→torrserver），输出 `{mode,defaultKernel,kernel,decision,reason}`；**v2/hybrid 实测三关结论**：hybrid（btih+btmh，anacrolix 官方测试种）add 200/metadata 17 文件/Range 显式+suffix 均 206 → 放行 torrserver，纯 v2（仅 btmh）add 400「bad xt parameter prefix」→ 保持 `V2_UNSUPPORTED → qBt`（证据 `_scratch/b2-v2/v2-record.json`）；设置默认切 torrserver，新增 port/cacheSizeBytes/disableUpload/listenIp 白名单与旧覆盖层迁移兼容，面板增内核选择/端口/TorrServer 缓存/上传开关/监听地址/accs.db 事实说明；新增 B2 契约测 12 例，全量 404/406（余 2 项为并发 drpy WIP 失败，与本批无关）。**评审返修**：①`getStreamRuntime` 按 `defaultKernel` 选内核（torrserver→TorrServer sidecar / rqbit→原内核 / qbt 保持旁路），`config-set` 同步 `rt.defaultKernel` 并热切换内核句柄；②listenIp 面板文案分内核说明（TorrServer=HTTP API 绑定 / rqbit=BT 监听）+ 非回环即时安全提示；③`settings-store.writeOverrides` 改读-合并-写，部分 patch 不清空既有键；④撤下 `tests/stream-kernel-b3.test.js` 的 `liveSeeders` fixture/断言（生产 `live_seeders` 映射为来源不明的工作树 WIP，未夹带）——**seeders 转发移交 B3 随实现同批提交**。遗留：B3 落地起播、accs.db 处置（B8）、上传首次告知（后续批） |
| B3 | 已完成（代码+测试；含评审返修） | 主提交 `3912ad8`；返修 `1860ef2`（剔除误入的他会话 mpv-asset-info WIP，工作树保留）；**评审返修 `6730d63`**（回落表补漏码 / forget 对账收口 / remove 语义参数化 / 两处夹具对齐）；本行回填见下 | **起播闭环**：`torrserver-client` 补齐 rqbit 同构面（`__provider`/`addMagnet`/`prefetch`/`remove(hash,opts)`/归一 id·state·progressBytes·finished·peers·seeders），`ipc-video` 新增 provider 分派与内核下标换算（TorrServer `file_stats[].id` 1 起 ↔ 数组位置），起播/预热/列表全链路可走 TorrServer；`createRuntimeKernel` 早已按 `defaultKernel` 选内核（B2）。**预热选型实测**（`_scratch/b3-torrserver-e2e/b3-e2e-record.json`）：`/stream?...&preload`（不带 play）200/17ms、引擎侧 `loaded_size` 0→4055582（窗口由 CacheSize×PreloadCache 决定、不可控）；首片显式 Range `bytes=0-262143` 206/256KiB —— **采用后者**（有界、与 rqbit prefetch 对称）。**seek 口径（如实）**：TorrServer 侧已实测 +60s——按码率换算偏移 811116 的显式 Range 206 + Content-Range 精确，返回字节与原样本逐字节一致；suffix `bytes=-1024` 206。**-60s 复用 rqbit 旧证**（未对 TorrServer 重测）；**mpv↔TorrServer 全链 ±60s 待 B8 真机**。**多文件/剧集**：`store.files` 快照（内核下标/名称/体积）+ `list` 行转发，汇联页展开真实文件列表按媒体扩展名设闸可选集起播；TorrServer 无选择性下载 API（源码核实），整种下载、按 index 取流。**seeders 移交落地**：list 行转发 `liveSeeders`（rqbit stats/v1 / TorrServer connected_seeders）与 peers/速率，渲染层 `formatHealth` 展示「种子/下载者/下载」，leechers 缺失显示 `--` 不臆造。**可回落**：`TORRSERVER_*` 不可用/启动/瞬时族纳入 `route.FALLBACK_ERRORS` 与渲染层回落表（INVALID_JSON/ARGUMENT/LINK/RANGE 不入），内核起不来可自动转 qBt。**测试**：新增 `tests/stream-kernel-b3-torrserver.test.js` 17 例（client 同构/add/url 下标/list 健康度/启动失败固定码不泄漏路径/route 回落矩阵与两表逐项相等/多文件选集 UI/回落 UI/forget 对账三态）；全量 407/407（共享脏工作区；已重建本地 bundle 产物）。**干净 worktree(HEAD=6730d63 + 补齐索引引用但未跟踪的文件 + 现场 bundle 重建)** 351/360，9 项失败均为既有环境/并发缺口（folia×3、fx-sources-drpy-fold、inline-handler-definitions、local-profile-entry、lx-lyric-lx-source、metadata-probe-backfill、startup-port-dialog-nonblocking），与本批无交集；分母 360＝上轮 359＋本批新增 `tests/stream-kernel-b3-torrserver.test.js`（通过），共享脏工作区全量 407/407（含 49 个未跟踪 WIP 测试文件），留档 `_scratch/b3-torrserver-e2e/b3-clean-snapshot-record.json`。**评审返修要点**：①回落表补 `TORRSERVER_SIZE_MISMATCH`/`TORRSERVER_UNREADABLE`（route 与渲染层两表同步，新增逐项相等用例）；②`forgetStreamTask` 收口——remove 异常/`!ok` 或按 id/infoHash 对账仍命中即返回不可回落 `STREAM_CLEANUP_FAILED`，避免残留任务与 qBt 回落形成双下载；③`remove` 按 `deleteFiles` 映射 `rem`/`drop`（源码依据见 §3），残留不确定项待 B8 真机复核。**QA 口径**：Electron 隔离 userData 全链路未取得——真实 TorrServer+本地 swarm 已验 HTTP 层（元数据/预热/Range/seek 字节级），真实 mpv v0.42 经命名管道 IPC 对 Range HTTP 完成 relative seek +60（time-pos 2.47→68.2）；mpv↔TorrServer↔本地 seeder 全链在重复运行后握手不稳，标 **BLOCKED/待真机**（证据 `_scratch/b3-torrserver-e2e/b3-verify-evidence.json`）。遗留：preload 端点语义已登记不用；accs.db 处置仍 B8；公网 swarm 与安装态验收 B8 |
| B4 | 已完成（代码+测试；含评审返修） | 主提交 `86c4bab`；评审返修 `94ea7a6`；计划/spec 回填见下 | 发现层基础设施：`desktop/torznab/{config-store,xml,normalize,rank,client,service}.js`；IPC 三通道 `torznab-config-get/set`、`torznab-search`（preload 白名单同步，`{ok,data}` 形状 + 发送方校验）。聚合口径：归一 hex info-hash（base32/hex 同种，复用 `btih.js`）去重、做种取各源最大；排序 rank↓做种↓体积↓标题↑（直接复用 `quality-core`），无 hash 保留但降权。预置 3 条（本机 Jackett×2 + 自定义模板）默认禁用，UI/文档明示合规自审与密钥明文落盘。新增 `tests/torznab-discovery.test.js` 24 例（XML/JSON 受限解析与归一、base32 去重、排序稳定性、超时/重试/错误码、配置迁移与部分 patch 不清空既有键、IPC 形状、设置面板 UI）。全量共享工作区 **408/408**；干净 worktree（HEAD=`86c4bab` + 补齐索引引用但未跟踪文件 + 现场重建两份 bundle）**352/361**，9 项失败与 B3 干净快照同集合（folia×3、fx-sources-drpy-fold、inline-handler-definitions、local-profile-entry、lx-lyric-lx-source、metadata-probe-backfill、startup-port-dialog-nonblocking），**无本批新增失败**。遗留：索引器真实可用性需真机/用户自备（B5 消费结果）；未做渲染层镜像模块（见「实现选型」）；密钥明文落盘已 UI 明示。**评审返修（`94ea7a6`）**：①响应体上限——传输层累计超 2 MiB（对齐 `protocol-adapters`）即 `destroy()` 并归一 `TORZNAB_RESPONSE_TOO_LARGE`，`parseFeed`/JSON 入口先判大小；②XML 形态覆盖——自闭合 `<link href>`/`<enclosure>`、`(?:torznab|newznab):` 前缀、`readAttr` 精确 name 匹配（防 `filename` 误命中）、normalize 增 magneturl/downloadurl 回退；③SSRF/内网直连登记——spec §5＋本节＋UI 提示，不做内网拦截（用户自助配置、自担风险）；④预置偏离如实回填（§0）；⑤P3——计划状态行/§4-B4 路径/B5 移交契约、service 缓存上限 32、IPC 白名单扩充、删死代码并修 `userDataPath` 注入。测试 24→29 例，全量共享工作区 408/408 |
| B5 | 已完成（代码+测试；评审以两轮显式自查替代并声明偏差） | 主提交 `bde0a3c`；评审返修 `b1cf082`（detail-source 消费 hasLegacyUnit 守卫）、`caac498`（list state=live 中文映射与断言）；计划回填 `e1d307e` | 新增 `public/video/torrent-playback.js` 闭环控制器与 BT 播放层；Torznab 接入详情页候选面板（BT 第一源）；`stream.getUrl` 增 `fromlast` 续播口径；新增 `tests/b5-torrent-playback.test.js`（7 例）+ `tests/b5-torznab-candidates.test.js`（5 例）+ IPC 2 例；视频 bundle 重建 149 脚本；全量共享脏工作区 **410/410**（基线 408/408）；Electron QA 待真机，口径见下。**评审偏差（调度侧已补评）**：批内无子代理工具，未开成双子代理 reviewer，以两轮显式自查替代并声明；本批未留干净 worktree 快照计数（仅共享脏工作区口径），如需可后续补做 |
| B6 | 已完成（代码+测试；评审以两轮显式自查替代并声明偏差） | 主提交 `187401e`；计划回填 `fb2d617`；**评审返修 `fdf3899`**（进程托管覆盖缺口/prefetch 边界/死 stub 与注释）；本行回填见下 | **旧内核退役**：删除 `desktop/stream-kernel/rqbit-client.js`、`rqbit-dist.json`、`dist-manifest.js` 与专属测试 5 个（client/auth/suffix-range/dist/process）；`index.js` 移除 `createStreamKernel` 及 rqbit 专属解析/启动参数/helper（保留共享的 pickFreePort/看门狗/Job Object/KillProcessTree），`route.js` 合法内核收敛为 torrserver/qbt，`settings-store.js` 读时把旧覆盖层退役内核迁移为 torrserver，`video-config.js` 白名单同步收敛；`ipc-video.js` 去掉 provider 分支/updateOnlyFiles/RQBIT 错误码，运行时句柄统一 TorrServer；分发侧删 `package.json`/electron-builder 的 rqbit extraResources、`licenses/rqbit/`、`_up_/resources/rqbit/README.md`（本地 exe 保留不入库），NOTICE 条目按依赖移除处置。**迁移与兼容**：route/settings/video-config 三层均把旧内核值归一到 torrserver；新增 legacy→torrserver 迁移测试。**验证**：共享脏工作区全量 **405/405**；干净快照（HEAD+本批补丁+补齐索引引用未跟踪文件+现场重建两份 bundle）**349/358**，9 项失败与 B3/B4 同集合（folia×3、fx-sources-drpy-fold、inline-handler-definitions、local-profile-entry、lx-lyric-lx-source、metadata-probe-backfill、startup-port-dialog-nonblocking），无本批新增失败；静态核对 electron-builder 配置不再指向已删目录。**评审返修补口（`fdf3899`）**：`stream-kernel-process.test.js` 删除后的 5 条覆盖缺口已移植进 `tests/stream-kernel-torrserver-host.test.js`（start 进行中 stop / stop 进行中 start / assign 同步抛错 / assign 非 Promise / assign 延迟 reject）；prefetch 边界由 1 例补到 4 类（maxBytes 封顶+上限钳制、空响应体不算成功、超时归一、部分字节超时仍算成功）；清理 3 处死 `updateOnlyFiles` stub；修正 `ipc-video.js` 「内核选择性下载」注释为 TorrServer 整种下载、按 index 取流；localStorage 陈旧内核值过滤归一（下拉不空白）。**评审偏差（调度侧已补评）**：批内无子代理，以两轮显式自查替代并声明；干净快照计数＝**349/358**（分母 358，9 项既有环境失败）。全量与干净快照复跑见提交说明。遗留见下 |
| B7 | 已完成（CMS/Kazumi 降级 + 影响清单；两页删除因阻断项未执行） | 主提交 `1f7621f`；纠错 `59c07f6`（pathspec 误纳他会话 WIP，剔除后净效果＝本批改动，未改写历史）；计划回填 `6ebf7fe`；本行回填见下 | CMS10/规则降级：`fx-sources.js` 面板默认折叠 + 「已弃用」徽章 + 持久化开关（`stellaflix-sfv-legacy-sources-v1`，默认关闭），暴露 is/set/toggleLegacySources；`detail-source.collectSourceUnits` 仅在开关开启时收集 CMS/Kazumi 单元，fx-sources 缺席时回落既有行为（非桌面/单测环境不静默丢源）；纯 BT 场景 hasLegacyUnit=false 不误触兜底。新增 `tests/b7-legacy-sources-deprecation.test.js` 6 例；共享脏工作区全量 **406/406**（基线 405＋本批 1）。**评审偏差（调度侧已补评）**：批内无子代理，以两轮显式自查替代并声明；本批未留干净 worktree 快照计数（仅共享脏工作区口径）。影响清单（见上）：**世界页不可删**（一起看房间信令/WebRTC、地图瓦片代理、watch_movie→smartResumePlay 播放链；约 20 个测试锁定接线与注册序），**汇联页条件不成立**（play-orchestrator SPECIAL_PROTO→huilianPage.handoff、torrent-playback 复用 huilianPlayerBar、huilian-queue 是唯一任务/选集视图），两者均登记后续批。遗留：旧分页实际删除与「播控/队列解耦迁移」未做；真机验收仍归 B8 |
| B8 | 已完成（全量回归 + 打包收口 + 真机/Electron 清单文档批；评审以两轮显式自查替代并声明偏差；含返修） | 代码/配置/许可/文档本体提交 `2cb3f0f`；§4.1 回填 `9472665`（本行）；B8 返修补登记见备注 | **全量回归**：共享脏工作区 `node tests/run-all.js` **406/406**（与 B7 基线一致）；干净 worktree（`.worktrees/b8-clean`，HEAD=`6ebf7fe` + 补齐 SFV_SCRIPTS 引用的 5 个未跟踪脚本 + 现场 `npm run bundle` 重建两份 bundle）**350/359**，9 项失败＝既有环境/并发缺口集合（folia-focus-chrome、folia-immersive-button-visible、folia-lyric-resilience、fx-sources-drpy-fold、inline-handler-definitions、local-profile-entry、lx-lyric-lx-source、metadata-probe-backfill、startup-port-dialog-nonblocking），**无新增失败**。**投放**：`_up_/resources/torrserver/TorrServer-windows-amd64.exe` 64,239,616 B / SHA256 `aaedd084…3d74`，与 `desktop/stream-kernel/torrserver-dist.json` 一致。**打包配置**：`package.json` 与 `electron-builder.internal-beta.json` 的 `extraResources` 各增 torrserver 两条（exe + licenses）；`licenses/torrserver/` 随包；NOTICE.md 增补 TorrServer GPL-3.0 条目（源码要约指向 SOURCE.md）。**打包实测**：`NODE_OPTIONS=--use-system-ca npx electron-builder --win` exit=0；Setup.exe **248,873,331 B / SHA256 `3E4D2B2626A57E7C27A092298170901621CD17C6987FE4FD2A695790D077C25C`**；包内 `resources/resources/torrserver` exe 哈希＝清单基准，`media` 四资产＝`media-dist.json`，`licenses/{media,torrserver}` 5 文件＝源逐项 MATCH，`NOTICE.md` 与工作树一致；`npm run bundle:check` PASS。**Electron QA**：隔离 userData 真实主进程启动 PASS（v4 hostDiffs=0/windowDiffs=0）；BT/TorrServer 应用内 magnet 全链 BLOCKED（本地 TorrServer↔rqbit swarm 未建 peer，元数据缺失→无 overlay；直连诊断同因 BLOCKED_METADATA，证据 `_scratch/b8-qa/`）。**评审偏差**：批内无子代理，以两轮显式自查替代并声明。**B8 返修披露（2026-12-20，P2）**：本次 Setup.exe 系**共享脏工作区**构建，包内 `NOTICE.md`/`desktop/main.js`/`public/index.html` 等与 HEAD 不一致（含他会话 WIP、与构建时工作树一致），**不代表可从提交复现的发版内容**；真机验证对象的构建口径须在发版时改为干净 worktree 重建（参照四期/五期口径）。包内 torrserver exe/media/licenses 共 10 项只读解包逐项 MATCH（size/SHA256，留档 `_scratch/b8-qa/package-contents-check.json`）。**B8-1 证据强度有限**：启动结论仅以 v4 `hostDiffs=0/windowDiffs=0` 为主证，缺 BT/TorrServer overlay 内容探针，不得外推应用内播放内容正确性。`.worktrees/b8-clean` 已清理，**350/359** 凭执行日志复核（分母 359＝当时顶层 `.test.js` 口径；9 项为既有环境/并发缺口集合，无本批新增失败）。发版前置要求与构建口径披露见 §9。真机清单见 §9 |

**B5 移交契约（B4 落地，评审返修补写）**：渲染层经 preload `stellaflixVideo.torznab.search({query})` → IPC `stellaflix-video:torznab-search` → `desktop/torznab/service.js`。成功返回 `{ok:true,data:{query,results[],errors[],stats,cached}}`；失败 `{ok:false,error}`，`error` 为固定码（`TORZNAB_INVALID_QUERY`/`NO_INDEXERS`/`RATE_LIMITED`/`RESPONSE_TOO_LARGE`/`SEARCH_FAILED`/`INTERNAL`）。`result` 字段清单：`title`（远端不可信文本，展示必须 `textContent`，禁止 `innerHTML`）、`sizeBytes`（整数，缺失为 0）、`seeders`/`leechers`（整数或 `null`）、`infoHash`（小写 hex，可能为空串）、`magnet`（可播种链接）、`link`（仅 http(s) 详情页，可能为空串）。`errors[]` 元素 `{id,error}` 为单索引器固定错误码；`stats={indexers,succeeded,failed,input,unique,noHash}`。B5 选源时优先取 `magnet`，并沿用既有「标题/体积/做种数」展示口径。

**B5 实现要点（2026-12-19）**：

- **新增闭环控制器 `public/video/torrent-playback.js`**：候选 → `stream.route`（kernel/qBt 判定）→ `stream.addMagnet` 入 TorrServer → `stream.getUrl(btih,index,{fromlast})` 取无凭据流地址 → **复用既有 `huilian-player-bar`** 挂 mpv overlay 起播（媒体控制/seek/停种/删除语义零重写）→ 2s 轮询 `stream.list` 在播放层状态行展示任务名/状态/百分比/做种数/速率。失败面板给「换源重试 / 转完整下载 / 关闭」；起播代次令牌使旧候选迟到回调整段丢弃；关闭只拆画面保留任务（不调 `stream.remove`）。全局策略拒绝（mode=off / 内核=qbt）不展示「换源重试」，避免重复失败。
- **`detail-source.js`**：`collectSourceUnits` 增 `kind:'torznab'`——BT 为第一源，发现层桥可用即参与（不依赖 CMS/Kazumi 是否配置，未导入片源也能看片）；`queryOneUnit` 增 Torznab 分支（失败固定码转中文提示）；抽公共 `appendUnitCandidates`（Torznab **跳过**相关性过滤与 probe 入队：英文/原版片名会被中文片名过滤误杀、且无 http 直链可探测）；`normalizeTorznabItem`/`btCandidateId`（info-hash 归一，无 hash 用标题+体积稳定键）；`playCandidate`/`switchPlaybackSource` 的 torznab 分支交控制器；`hasLegacyUnit` 守卫——纯 BT 场景不触发「自带源兜底」误导 toast；续播池排除 Torznab（本批不并轨）。
- **`source-picker.js`**：BT 行徽章「BT」（不再误称「直链」）；错误态支持自定义中文提示（`setStatus` 第三参 + 非错误态清空，防旧提示污染）；Torznab none 态只给「手动检索」（无别名概念）。
- **`quality/panel-filters.js`**：来源类别增 `torznab`（标签「种子」），筛选条可按种子类别显隐。
- **`desktop/preload-video.js` + `desktop/ipc-video.js`**：`stream.getUrl` 增可选 `fromlast`（透传内核 `/stream?...&fromlast`；rqbit 客户端忽略该可选参数，行为不变）。**续播口径**＝命中既有任务（`cached:true`）时带 `fromlast`，真实引擎侧语义（引擎内记 vs 外部传入）仍待 B8 真机复核。
- **测试**：新增 `tests/b5-torrent-playback.test.js` 7 例（正常闭环/失败换源/fromlast/route qBt/代次守卫/关闭保留任务/纯函数）、`tests/b5-torznab-candidates.test.js` 5 例（第一源与行字段/选中入队/错误码中文/重试/既有兜底不回退）；`tests/stream-kernel-ipc.test.js` 补 2 例（fromlast 透传、preload 白名单签名）。视频 bundle 已重建（SFV_SCRIPTS 149 脚本）。全量共享脏工作区 **410/410**（开工基线 408/408，增量即本批两个新测试文件；`video-bundle-scripts` 现场产物校验通过）。Electron QA（隔离 userData）本批**未取得**，列遗留①。
- **评审偏差登记**：本批执行环境无子代理工具，未开成双子代理 reviewer；以两轮显式自查替代（①正确性/回归：链路状态机、竞态、复用面、回归用例全过；②范围/安全：远端文本 textContent、错误码不含 URL/凭据、不提前做 B6/B7、Git 按 hunk 隔离）。此偏差与既有批次（长城 batch8 等）同口径。
- **遗留/登记**：① Electron QA（隔离 userData 全链路）本批未取得，**待真机**；② `fromlast` 服务端真实语义与「多文件种子选集」未在 B5 播放层暴露（add 默认取内核选定索引；既有汇联队列仍可展开选集，B7 删页前需迁移该能力或另行批次）；③ 失败转 qBt 后内核残留任务与 qBt 可能并存（与汇联页既有回落同口径，未扩修）；④ 播放层固定挂 body，路由切换不自动关层（有关闭钮）；⑤ BT 播放暂不写「观看历史/继续观看」（本批目标未要求；若需在保留首页展示观看进度，由后续批次接 `model`/`watchHistory`，并把 btih↔影片键映射落盘）；⑥ accs.db/公网 swarm/长时连播等仍归 B8。

**SSRF/内网直连登记（B4 评审返修）**：主进程按用户填写的 http(s) URL 直连（限协议，**不做内网/回环拦截**，与既有 `desktop/protocol-adapters.js` 取舍一致），定性为**用户自助配置、自担风险**；索引器编辑 UI 已加提示，spec §5 同步登记。理由：拦截会破坏 NAS/本机 Jackett 等自助部署场景。

**预置偏离登记（B4 评审返修）**：§0 第 2 条「内置若干公开索引器预设」未落地——实际为本机 Jackett 模板 ×2 + 空白自定义模板且默认全部禁用，未内置任何第三方内容站；如需公开预置由主人定夺（见 §0 偏离回填）。

**B6 遗留/登记（2026-12-20）**：
- 退役兼容：旧用户覆盖层文件在用户下次保存前仍保留旧内核字符串，读取链路已统一归一为 torrserver，不静默改写磁盘；`route`/`video-config` 对未知内核一律回退现默认。
- `grep -i rqbit` 残留仅限：历史计划/spec（`2026-12-06-video-reform-joint-plan`、`phase2/3/4/5`、本计划、`2026-12-19-torrserver-migration-design`）、`settings-store.js` 的 `RETIRED_KERNELS` 迁移字面量、以及两处迁移/负向断言测试；代码运行路径无任何 rqbit 引用。
- 后续：accs.db 处置、公网 swarm/长时连播/真机打包仍归 B8；CMS10/规则源与旧分页清理归 B7。
- 评审偏差：执行环境无子代理，未开成双子代理 reviewer；以两轮显式自查替代（①正确性/回归：三层迁移一致、qBt 兜底与 TorrServer 链路用例全过；②范围/安全：不提前做 B7、Git 按 hunk 隔离并发 WIP、错误码无回归）。

## 5. 全局红线（每批生效）

- Git：只显式路径暂存本批文件；禁止 `-A/-u/.`、stash、reset、push（须主人单独授权）、不带 pathspec 的 commit；保留并发会话 WIP；批末本批改动全部提交。
- 测试：每批提交前跑 `node tests/run-all.js`（当前约 402 个 `.test.js`，基线以执行时刻如实报告）；新用例随批提交；不得引入新的全量失败。
- 边界：严格按 Files/范围施工；不提前做后续 Batch；不做计划外重构；不加 emoji；注释与用户可见文案中文。
- 防御性：异步回调保留既有代次守卫；新增 IPC 一律 `{ok:true,data}` / `{ok:false,error}`。
- 合规：TorrServer GPL-3.0 文本与 SOURCE 随包；发现层只解析元数据、不内置内容站导航/分类浏览入口；**红线豁免范围仅限「搜索入口」**——允许内置若干 Torznab 预设且用户可一键关闭/删除，其余红线（尤其内容站导航/分类浏览入口）不变。
- 二进制：exe 不入库，投放 `_up_/resources/torrserver/`；运行时 SHA256 校验。

## 6. 调度提示词（每批原样发送，仅替换【计划名】与 Batch 号）

```
现在你是【六期 · BT 引擎切换（TorrServer）与全链路优化】计划的执行计划调度器。

你的职责仅限于：严格按照修复计划的 Batch 顺序，为每个 Batch 创建独立项目对话，发送执行提示，等待其完成。不做审查不做代码阅读。仅在上一个 batch 完成的时候，对新对话发送提示词。只有在完全阻断不再工作时，再介入，也只进行简单判断，主要工作交给新对话。提示词如下：

请执行【六期 · BT 引擎切换（TorrServer）与全链路优化】计划的 Batch N。
开始前阅读当前 AGENTS.md、详细计划中对应的 Batch、相关代码与测试，并检查 git status；保留工作区中的无关改动。严格按照该 Batch 规定的目标、范围、文件、完成标准和批次特殊要求执行，只完成当前 Batch，不提前实施后续 Batch，也不要扩大重构范围。
优先复用现有稳定实现，补齐该 Batch 要求的测试、文档或代码。若该 Batch 明确只做测试、文档或验证，就遵守该边界，不自行增加实现。按详细计划和 AGENTS.md 的要求完成 review、验证及进度记录，并修复当前 Batch 引入的问题。
每个 batch（每个对话）只能在最后开一次双子代理 reviewer，不再开启。每个 batch 完成后需要提交代码，保持工作树干净。完成后汇报：本 Batch 完成了什么、修改了哪些文件、验证结果，以及留给后续 Batch 的内容。
```

## 7. 风险与依赖

- B1 依赖 TorrServer 官方 exe 的可获得性与 GPL 文本；若下载受限，转入投放清单与真机验证，不阻断编码（客户端可先对 mock 测）。
- B4 发现层的外部索引器可用性不稳定：需内置超时/失败降级，且预设不含侵权内容导航。
- B6/B7 涉及删除：必须等 B5 闭环验证后再执行；B7「世界」页若承载非 BT 功能，先出影响清单。
- 并发会话持续改写共享工作区：所有测试/提交口径按「共享脏工作区、如实报告」登记。

## 8. 附录：GitHub 内核候选对比（2026-12-19 实测）

| 方案 | 形态/语言 | 许可 | ★ / 最近更新 | 流式+seek | v2/hybrid | 嵌入成本 | 保种控制 |
|---|---|---|---|---|---|---|---|
| rqbit（现役，将退役） | Rust exe + HTTP API | Apache-2.0 | 2,075★ / 26-11-03 | ✅ | ❌ | 低 | 无 ratio |
| **TorrServer（本期选用）** | Go exe + HTTP | GPL-3.0 | 3,316★ / 26-12-15 | ✅ preload/stat/m3u、内存滚动窗口、DLNA/Bonjour、tracker 列表 | 待 B1 实测（底层 anacrolix/torrent） | 低 | DisableUpload 等 |
| libtorrent | C++ 库 | BSD 系 | 6,161★ / 26-12-19 | 需自建流层 | ✅ | 高 | 完整 |
| anacrolix/torrent | Go 库 | MPL-2.0 | 6,155★ / 26-12-16 | 需自建流层 | ✅ | 中 | 完整 |
| rain | Go 库+客户端 | MIT | 1,156★ / 26-12-14 | 部分 | 未核实 | 中 | 有 |
| WebTorrent | JS 库 | MIT | 31,498★ / 26-12-19 | ✅（浏览器仅 WebRTC） | v1 为主 | 中高 | 完整 |

来源：[rqbit](https://github.com/ikatson/rqbit)、[TorrServer](https://github.com/YouROK/TorrServer)、[libtorrent](https://github.com/arvidn/libtorrent)、[anacrolix/torrent](https://github.com/anacrolix/torrent)、[rain](https://github.com/cenkalti/rain)、[WebTorrent](https://github.com/webtorrent/webtorrent)、[WebTorrent Desktop](https://github.com/webtorrent/webtorrent-desktop)；仓库内既有评估 `docs/superpowers/specs/2026-10-03-sourcesite-playable-magnet-source-design.md`。

## 9. B8 真机 / Electron 验收清单（2026-12-20，文档批）

> 结构复用五期 R2 清单；验证对象＝B8 保留的 `dist/Stellaflix-0.1.4-Setup.exe`（SHA256 `3E4D2B26…C25C`）。**该包系共享脏工作区构建（含他会话 WIP、与 HEAD 不一致），不代表可从提交复现的发版内容；发版须以干净 worktree 重建（详见本节末「发版前置要求」）。**本环境沙箱可跑隔离 userData 的 Electron 主进程与本地回环 swarm，但公网 P2P、GUI 安装向导、杀软实扫、≥60GB 大文件与长时连播不可得，一律如实 BLOCKED，不得写成通过。
>
> 通用前置：备份 `%APPDATA%\Stellaflix\`（含 `library.db`、`stream-kernel-settings.json`、`StellaMedia\stream-index.json`）；记录出口 IP/VPN/杀软；内核设置 `{"version":1,"overrides":{"mode":"on","defaultKernel":"torrserver"}}`（`desktop/stream-kernel/settings-store.js`，缺省已是 torrserver/on，预置仅为显式化）。取证目录：`_scratch/b8-qa/`（本地 swarm + Electron QA）、`outputs/b8-electron-qa/`（隔离 userData）。

| # | 项 | 复现命令 / 操作 | 判据 | 本次结论 |
|---|---|---|---|---|
| B8-1 | Electron 隔离 QA：真实主进程启动 + BT/TorrServer magnet 全链 overlay 时序 | `.\node_modules\electron\dist\electron.exe scripts\electron-real-app-forensics-v4.js`（隔离 userData、窗口强制不透明）；或 `_scratch/b8-qa/run-qa.js`（本地 tracker+rqbit seeder → 汇联页粘贴 magnet → 加入 → 展开 → 起播 → 离开） | 启动：splash→Video→汇联页无崩溃，hostDiffs=0；全链：元数据落地→恰好 1 个 overlay 覆盖 `.huilian-stage`→`player.list()` 1 项→离开后 players=0/overlays=0/always-on-top 残留=0 | **部分**：启动 PASS（v4 `REAL_APP_FORENSICS_V2_DONE hostDiffs=0 windowDiffs=0`）；全链 **BLOCKED**——TorrServer 与本地 seeder 未建立 peer（info 404/空交替、peers=0、文件表为空），无 overlay；直连诊断同因 `BLOCKED_METADATA`（证据 `_scratch/b8-qa/qa-b8-result.json`、`_scratch/b8-diag.log`）。与 B3 全链 BLOCKED 同口径，非代码缺陷结论 |
| B8-2 | 公网 swarm 起播与首帧 | 真机固定网络下，详情页候选/Torznab 或手粘公网 magnet → TorrServer add → `/stream` Range；记录元数据与首帧耗时 | 出现真实活跃 peer（TorrServer `connected_seeders`/`active_peers` > 0）且 Range 实际取到字节；首帧耗时记录 | **BLOCKED**（需公网 P2P 出口的真机） |
| B8-3 | ±60s seek（TorrServer 侧 + 应用内 mpv） | 协议层：对 `/stream?...&index=1` 发显式起点区间（如 `bytes=<off>-<off+65535>`，按码率换算）；应用内：`player.seek(id, ±60)` 前后取 time-pos | 显式区间返回 206 且 Content-Range 边界一致、字节与原文件一致；seek 后 5s 内 time-pos 落目标 ±2s | **部分**：TorrServer 侧 +60s 显式 Range 206 且逐字节一致、suffix 206（B3 证据 `_scratch/b3-torrserver-e2e/b3-e2e-record.json`）；**-60s 复用 rqbit 旧证、应用内 mpv↔TorrServer 全链待真机** |
| B8-4 | 弱网（限速/丢包） | 真机以 Clumsy/网损工具制造延迟丢包；观察元数据超时/stall 文案与回落 qBt | 超时归一为固定中文提示；内核不可用时任务可转 qBt 兜底；无静默卡死 | **BLOCKED**（需真机网损环境） |
| B8-5 | 大文件（≥60GB 单文件） | 真机取 ≥60GB 单文件种，add→`/stream` 首片；ffprobe 仅展示不参与选源 | 首帧耗时实测记录；无整文件读取/无磁盘爆满；`CacheSize`/`UseDisk` 语义受控 | **BLOCKED**（需大文件样本与真机） |
| B8-6 | 长时连播（≥2h） | 真机多集连播或单曲循环 ≥2h；定期采样句柄/overlay/缓存 | 无句柄泄漏、无 overlay 残留、缓存不无限增长；连播代次守卫生效 | **BLOCKED**（需真机长时） |
| B8-7 | v2/hybrid 专项 | 取 hybrid（btih+btmh）与纯 v2（仅 btmh）各一种，走 route→内核/qBt | hybrid 放行 torrserver；纯 v2 保持 `V2_UNSUPPORTED → qBt`（判据见 §3/设计 §4.3） | **BLOCKED**（B2 已在官方 MatriX.152 建立判据；真机再确认） |
| B8-8 | 安装态 resources/torrserver 解析与 SHA256 | 装包后核对 `<install>\resources\resources\torrserver\TorrServer-windows-amd64.exe`；以 `process.resourcesPath` 加载安装态 `desktop/stream-kernel/index.js` 调 `diagnoseTorrserverExecutable` | 命中安装态路径；size/SHA256＝清单基准 `aaedd084…3d74`；`integrityChecked=true` | **静态 PASS**（B8 包内哈希逐项核对通过；`win-unpacked` 已清理）；**安装态运行态待真机** |
| B8-9 | GUI 安装向导 + SmartScreen + 杀软 + `/D=` | 沿用五期 R2-3/R2-4：双击 Setup、SmartScreen「仍要运行」、向导五步、Defender `MpCmdRun -Scan -ScanType 3`；`Setup.exe /S /D=D:\...` | 安装五步无错；`应用和功能` 可见；杀软无检出；`/D=` 落点与 `InstallLocation` 一致 | **BLOCKED**（需真机交互；本环境不可提权/交互） |
| B8-10 | 随包许可 / NOTICE 查看入口 | 安装后打开 `<install>\resources\resources\licenses\torrserver\{LICENSE.GPL-3.0.txt,SOURCE.md}` 与 `<install>\resources\app\NOTICE.md` | 两文件齐全且与源 SHA256 一致；NOTICE 含 TorrServer GPL-3.0 源码要约 | **静态 PASS**（包内 5 个 licenses 文件与源 MATCH、NOTICE 与工作树一致）；**安装目录查看待真机** |
| B8-11 | accs.db 处置 + 口令零泄漏 | 检查 `<dataDir>/accs.db` 明文凭据；全文检索日志/错误文案/UI 无 BasicAuth 口令；决定 dataDir 收敛/退出清理/ACL/首启告知 | 口令不落日志/错误码/UI；accs.db 处置有明确结论并落地 | **待定夺/BLOCKED**：QA userData 实测 `StellaMedia/stream-kernel/accs.db` 持久存在（明文 JSON），B1 登记的 B8 决定项仍需主人拍板 |
| B8-12 | mpv↔TorrServer 全链（B3/B5 遗留） | 真机 TorrServer + 本地/公网 seeder → 起播 → 连播 → 异常路径（无效 magnet/断网/删任务） | overlay 建立/销毁时序正确；异常无幽灵 overlay；连播旧画面回收 | **BLOCKED**（本环境 swarm 不稳，同 B8-1/B3 口径） |

**B8 QA 执行记录（2026-12-20）**：

- 隔离 userData Electron 主进程启动：`scripts/electron-real-app-forensics-v4.js` 跑通，`hostDiffs=0 windowDiffs=0`，Folia 切换/独立窗口层无差异。
- BT/TorrServer 应用内全链：`_scratch/b8-qa/run-qa.js`（tracker 40590 + rqbit seeder 40591/40592 + 隔离 userData）跑到起播步骤，TorrServer 仅拿到任务行、未拿到文件元数据（`files: []`、名称回落 infohash、peers=0），点击可播行无 overlay；判定环境 BLOCKED。直连诊断 `diag-swarm.js` 同因：`client.info` 在 404/true 间交替、无 metadata，`VERDICT BLOCKED_METADATA`。证据：`_scratch/b8-qa/qa-b8-result.json`、`_scratch/b8-qa/qa-b8-console.log`、`_scratch/b8-diag.log`。
- 打包产物：Setup.exe 已保留供真机验证；`win-unpacked` 及 `.blockmap`/`latest.yml`/`builder-debug.yml` 核对后已清理。

**B8 返修补登记：构建口径披露与发版前置要求（2026-12-20）**

- **披露（P2）**：B8 保留的 `dist/Stellaflix-0.1.4-Setup.exe`（248,873,331 B / SHA256 `3E4D2B26…C25C`）系**共享脏工作区**构建——包内 `NOTICE.md`、`desktop/main.js`、`public/index.html` 等与 HEAD(=9472665) 不一致、与构建时工作树一致，含其他并发会话 WIP；因此**不代表可从提交复现的发版内容**。本节全部结论仅对该特定二进制成立，不得外推为「从提交可复现」。逐项 blob 对比与 10 项哈希复算见 `_scratch/b8-qa/package-contents-check.json`。
- **发版前置要求（P2，发版时执行）**：①发版前须以**干净 worktree**（`git worktree add` 到独立目录、checkout 发布提交、不并入任何未提交/未跟踪件）重建安装包，并留存**包内清单**——至少覆盖 `app-64.7z` 内 `resources/resources/{torrserver,media,licenses}` 的逐项 size/SHA256（复用本次 `node_modules/electron-winstaller/vendor/7z.exe` 只读解包方法）。②electron-builder **不读 `.gitignore`**，未跟踪文件会被打入包内——重建前须先清理/归档 `dist/` 残留（现有 `Stellaflix-0.1.0/0.1.1/0.1.2-Setup.exe*`、`winunpacked-builtin/`、`winunpacked-builtin-555dy/`）与工作区未跟踪散落件，避免旧包/临时件夹带。③`dist/builder-effective-config.yaml`（2026-09-13 旧档）**不得作为生效配置证据**，须随重建刷新留档。
- **B8-1 证据强度（P3）**：Electron 隔离 QA 启动项仅有 `hostDiffs=0/windowDiffs=0` 主证，缺 BT/TorrServer overlay 内容探针；该行结论限「主进程/Folia 切换层无回归」，不覆盖应用内播放内容正确性。
- **B8-8/B8-10 静态 PASS 再确认**：包内 10 项（torrserver exe + media 四资产 + licenses 五文件）已用只读方式复算，逐项 size/SHA256 MATCH（安装包本体 SHA256 复算＝`3E4D2B26…C25C`），数值见 `_scratch/b8-qa/package-contents-check.json`。

## 10. 六期遗留清单汇总（截至 B8）

**合规与许可**

- TorrServer GPL-3.0 随包文本/源码要约已落（`licenses/torrserver/`、NOTICE 条目、extraResources）；安装目录查看入口待真机（B8-10）。
- `accs.db` 处置未定：官方 `--httpauth` 将账户写入 `<dataDir>/accs.db`（明文 JSON，stop 不清理、Windows 无 0600 保证）。候选＝dataDir 收敛 appData / 退出清理 / ACL / 首启告知，需主人拍板（B8-11）。
- 发现层 SSRF/内网直连为「用户自助配置、自担风险」取舍，不做拦截（与 `protocol-adapters` 一致），UI 已提示。

**内核与播放**

- `remove` 语义残留：`UseDisk=true` 且 `RemoveCacheOnDrop=true` 时 `drop` 分支仍可能删盘；`drop` 会留 DB 行（`list` 可见）。本仓不传 `save_to_db/save`，正常使用不产生该行——均需真机用真实设置复核（B8-3/B8-12）。
- TorrServer 无选择性下载 API：整种下载、按 index 取流；多文件种子的「选集」未在 B5 新播放层暴露（既有汇联队列仍可展开选集）。
- `fromlast` 服务端真实语义（引擎内记 vs 外部传入）与断点精度未在真机复核。
- `mpv-overlay-create` 仅校验 `taskId` 存在，不校验 URL/归属；缓解依赖回环绑定 + 渲染层来源校验（B3 登记，本批不扩修）。
- 上传默认关闭（`DisableUpload=true`）；若后续开放需补设置开关 + 首次启用告知。
- 设置入口仍位于「汇联」页，未提升到影视设置主区（B7 未删页的连带项）。

**页面与发现层**

- 「世界」「汇联」两分页未删除：世界页承载一起看信令/WebRTC、地图瓦片代理、热映 CTA；汇联页仍是 SPECIAL_PROTO handoff 与唯一任务/选集视图（B7 影响清单）。
- 播控/队列模块解耦迁移未做（B7 前置）。
- §0「内置若干公开索引器预设」未落地：实际为本机 Jackett 模板 ×2 + 空白自定义模板且全部禁用，未内置第三方内容站（预置偏离已回填 §0）。

**测试与分发**

- 全量测试两种口径：共享脏工作区 406/406；干净 worktree 350/359（9 项既有环境失败）。后续并发会话会继续漂移计数，不作永久基线。
- Electron 全链（overlay 时序/连播代次）与真机项（公网 swarm、弱网、≥60GB、±60s seek 应用内、长时连播、v2/hybrid、GUI/SmartScreen/杀软、`/D=`、安装态解析）均待真机，见 §9。
- CHANGELOG.md 仍停在 v0.1.3，未补 v0.1.4/六期条目（既有缺口，非本批引入）；发版前建议由主人决定是否补登。
- `_up_/resources/rqbit/rqbit.exe` 本地保留（不入库），仅作本地 seeder/兜底验证用途；运行路径已无 rqbit 引用。
- **发版前置（P2）**：现有 `dist/Stellaflix-0.1.4-Setup.exe` 系共享脏工作区构建、与 HEAD 不一致，**不得直接发版**；发版须以干净 worktree 重建安装包并留存包内清单（electron-builder 不读 `.gitignore`，重建前须清理 `dist/` 残留 0.1.0–0.1.2、`winunpacked-builtin*` 与未跟踪散落件；旧 `builder-effective-config.yaml` 不作生效配置证据）。详见 §9。**该前置已于 2026-12-20 执行，见 §11。**

## 11. 发布记录（2026-12-20，v0.1.4）

- 构建口径：干净 worktree（`.worktrees/release-014`，HEAD=`3478e8a`）重建，仅投放 `_up_/resources/torrserver` 与 `_up_/media`；产物不含任何未提交 WIP。
- 产物：`dist/Stellaflix-0.1.4-Setup.exe` = **242,557,123 B**，SHA256 **`1D90583BFBB4C0E1E980CA0F947363DAAEB8A1E58BE1F42A98785FF8933074ED`**；同批 `.blockmap`（254,438 B）、`latest.yml`（349 B）、`Stellaflix-0.1.4-SHA256SUMS.txt`。
- 包内核对（只读解包 NSIS 内嵌 `app-64.7z`）：TorrServer exe（＝`aaedd084…3d74` / `torrserver-dist.json`）、media 四资产、`licenses/{media,torrserver}` 逐项 MATCH；无 accs.db / 用户数据 / 密钥夹带；NOTICE 含 TorrServer 条目。
- 发布动作：`origin/main` 推送至 `3478e8a`；tag `v0.1.4` 删除重建到含本记录的提交（原 9 月旧标签从未发过 Release）；GitHub Release 见 `github.com/gyr0008/Stellaflix/releases/tag/v0.1.4`。
- 备注：GPL-3.0 文本在 HEAD 为 CRLF 版本，与工作区 LF 版本**内容一致、仅行尾差异**。
