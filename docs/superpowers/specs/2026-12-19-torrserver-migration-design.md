# TorrServer 引擎迁移设计（六期 · BT 引擎切换 · B0 只读审查）

- 日期：2026-12-19
- 批次：Batch B0（纯文档批，无代码改动）
- 上游计划：`docs/superpowers/plans/2026-12-19-bt-torrserver-engine-swap.md`
- 取证基线：B0 执行时的工作区快照（当时 `HEAD=6a83b51` + 并发会话 WIP，本文件只引用不改）；**行号以 B0 执行时的工作区快照为准**，commit 基线复核以 `git show <sha>:<path>` 为准
- 结论口径：所有条目标注出处；无法核实的一律写「待实测」，不臆造

---

## 0. B0 结论摘要

1. **TorrServer 替换 rqbit 在架构上可行**：现有 `desktop/stream-kernel/` 已具备「sidecar 托管 + HTTP 客户端 + btih 索引 + 灰度路由 + 用户覆盖层」五件复用资产；新增 TorrServer 只需按 provider 形态补 `torrserver-client.js` / `torrserver-dist.json` / 托管入口与路由分支。
2. **最大语义落差不在进程层，而在「缓存/存储模型」与「发现层缺失」**：现有 LRU 以 `<cacheDir>/stream/<btih>/` 磁盘目录为权威（`stream-store.js:109-110,362-398`），而 TorrServer 自带 `CacheSize/TorrentsSavePath/ReaderReadAHead/RemoveCacheOnDrop` 语义（旧 spec §1.4，`docs/superpowers/specs/2026-10-03-sourcesite-playable-magnet-source-design.md:50`）。必须明确定稿 LRU 归属，否则会出现「双重计数 / 重复占盘 / 索引与磁盘不一致」。
3. **发现层是硬阻断**：现状无任何 Torznab/Jackett 聚合能力，候选面板只有 CMS/Kazumi 两类单元（`detail-source.js:611-622`），磁力只能靠片源偶然返回或手粘。B5 闭环前必须先落 B4。
4. **qBt 兜底、rqbit 回退两条保命通道在 B5 之前都不得破坏**：rqbit 退役时点严格为 B6。
5. **上传默认关闭（`DisableUpload=true`）与旧 spec D10「默认允许上传」相反**，以新计划 §3 为准（冲突登记见 §4.3）。
6. **测试基线核对**：`tests/run-all.js` 非递归扫描 `tests/*.test.js`（`tests/run-all.js:16-17`），当前顶层实际 **402** 个，与计划 §5「约 402」一致；另 `tests/_archive/` 下 3 个历史文件不参与。本批无代码改动，未跑全量。

---

## 1. 现状事实（只读侦察，含出处）

### 1.1 两条播放链路并存

- 普通链路：详情页 `detail-source.searchAndPick`（`public/video/detail-source.js:359`）→ `collectSourceUnits`（`:611-622`，仅 `cms`/`kazumi` 两类）→ `SFV.sourcePicker.open`（`:408-419`）→ `play-orchestrator.play`（`public/video/play-orchestrator.js:123`）→ `source-adapter*` → `player.js`。
- BT 支路：特殊协议命中 `SPECIAL_PROTO=/^(ftp|magnet|thunder|ws:)/i`（`play-orchestrator.js:48`）→ `:161-169` 调 `SFV.huilianPage.handoff(playUrl)` → `huilian-page.js:413-423 handoff` → `:367-398` 先 `b.stream.route(magnet)` 灰度判定，`kernel` 则 `b.stream.addMagnet`，失败回落 `addViaQbt`（`:323-337`）→ 渲染层 `huilian-player-bar.js:52-92 resolveStart` → mpv overlay。
- 桥：`desktop/preload-video.js:54-62` 暴露 8 个 `stellaflix-video:stream-*` 通道，`:124-138` 组装 `stream` 对象（`addMagnet/list/remove/getUrl/route/getConfig/setConfig/status`）。
- IPC：`desktop/ipc-video.js:109-119 STREAM_CHANNELS`、`:121-135 STREAM_ERR`、`:647-743 add`、`:745-825 list`、`:827-865 delete`、`:867-917 url`、`:921-932 route`、`:935-956 configGet`、`:959-977 configSet`、`:980-998 status`。
- 内核：`desktop/stream-kernel/index.js:390 createStreamKernel`（spawn/探活/随机端口/BasicAuth env/Job Object/看门狗）、`rqbit-client.js:122 createRqbitClient`、`stream-store.js:92 createStreamStore`、`route.js:46 resolveStreamRoute`、`settings-store.js:50 normalizeOverrides`、`dist-manifest.js:72 verifyRqbitCandidate`、`btih.js:63 normalizeBtih`。
- 质量词表可复用：`public/video/quality/quality-core.js`（分辨率 rank 全序，供候选排序）。

### 1.2 关键既有约束（红线延长）

- Git：只显式路径暂存，禁 `-A/-u/.`、stash、reset、push（`AGENTS.md:15`）。
- 测试：不得引入新的全量失败，改哪类补哪类（`AGENTS.md:16`）。
- `public/video/kazumi/**` 禁改（旧 spec §8.10，`docs/superpowers/specs/2026-10-03-sourcesite-playable-magnet-source-design.md:216`）。
- 外部文本只走 `el()`/`createElement` + `textContent`，禁 `innerHTML`（同上）。
- 口令不进日志/错误文案/UI（旧 spec §8.2）。
- 只提交 magnet URL，不转发站点 header/cookie（旧 spec §8.3）。

---

## 2. 差距清单（分域）

> 每条给「改造点 / 风险 / 是否阻断 / 涉及文件（含行号）」。阻断级定义：不完成则 B5 无法闭环或违反红线。

### 2.1 发现层

| # | 改造点 | 风险 | 阻断 | 涉及文件（行号） |
|---|---|---|---|---|
| F1 | 新增 Torznab/Jackett 聚合：索引器配置读写（appData）、client、XML/JSON 归一、去重键（btih）、排序（清晰度 rank + 做种数 + 体积） | 外部索引器可用性不稳、超时/限流；合规（只解析元数据） | **是** | B4 实际落地为 `desktop/torznab/**`（主进程统一搜索聚合）；B5 接入 `detail-source.js:611-622`（增 `kind:'torznab'` 单元）、`detail-source.js:435-461 queryOneUnit` |
| F2 | 候选条目新增「体积 / 做种数」字段并在面板展示 | 字段缺失需显示 `--`，禁止臆造 | 否（可降级） | `source-picker.js:32,153-156`（现仅 `c.quality`）；消费端 `huilian-queue.js:123-132 formatHealth` 已支持 `seeders/dlRateMbps` |
| F3 | 「搜索入口」红线解除后的边界：只做种子元数据检索，不做内容导航 | 越界成内容站导航 | 否（合规约束） | 红线出处＝三四五期计划「不新增导航/搜索入口」（如 `docs/superpowers/plans/2026-12-13-video-reform-phase5-release-readiness.md:32`）＋ `desktop/stream-kernel/index.js:21-22` 合规边界注释；旧 spec §8.1 只是「零内置规则」（站点/tracker），非本红线出处 |

### 2.2 内核

| # | 改造点 | 风险 | 阻断 | 涉及文件（行号） |
|---|---|---|---|---|
| K1 | 新增 `torrserver-client.js`（HTTP：add/get/list/set/rem/streamUrl/info/stats/settings/认证头/日志脱敏） | 端点字段与旧 spec 摘录存在差异；错误码需独立 | **是** | 新增；镜像 `rqbit-client.js:122-400` |
| K2 | 新增 TorrServer 托管入口（spawn/探活/随机端口/BasicAuth/Job Object/看门狗），与 rqbit 并存但不接路由（B1） | 启动参数、健康端点、监听绑定方式待实测 | **是** | 新增；复用 `index.js:309-332 pickFreePort`、`:363-380 assignToJobObject`、`:623-666 watchdog` |
| K3 | 新增 `torrserver-dist.json` + `scripts/build-torrserver-dist.js`，运行时 SHA256 校验 | 复用 rqbit 清单会张冠李戴 | **是** | 新增；对齐 `dist-manifest.js:27,29-33`、`scripts/build-rqbit-dist.js:29-58,79-106`；固定错误码 `TORRSERVER_NOT_FOUND` 等 |
| K4 | **缓存/LRU 归属定稿**（见 §4.2）：TorrServer 自管 `CacheSize`；本仓 store 降级为索引/在用锁/元数据账本 | 双重计数、重复占盘、索引与磁盘不一致 | **是** | `stream-store.js:24-26,109-110,362-398,400-422`；设置 `settings-store.js:30-39` |
| K5 | 设置面扩展：内核选择（torrserver/rqbit/qbt）、端口、CacheSize、DisableUpload、UseDisk、PeersListenPort、RetrackersMode | 非法值兜底；迁移不破坏既有覆盖层文件 | 否 | `settings-store.js:30-68`；`video-config.js:156-179`；UI `stream-kernel-settings.js:85-121` |
| K6 | v2/hybrid 决策：现一律 qBt（`route.js:50`），TorrServer 支持与否待 B1 实测 | 高码率新种多为 v2/hybrid，误判会降级体验 | 否（有 qBt 兜底） | `route.js:24-30,46-55`；`btih.js:74-76`；计划 §4 B2 |
| K7 | rqbit 退役（B6）：删 client/分发清单/extraResources/设置项/路由分支 | 过早删除会断回退 | 否 | `rqbit-client.js`、`rqbit-dist.json`、`package.json:29-36`、`settings-store.js:33`、`route.js` |
| K8 | `settings-store` 的 `defaultKernel` 缺枚举校验（任意字符串原样收，`settings-store.js:54`） | 脏值静默生效 | 否 | `settings-store.js:41,50-68`；`video-config.js:270-277` |

### 2.3 播放

| # | 改造点 | 风险 | 阻断 | 涉及文件（行号） |
|---|---|---|---|---|
| P1 | handoff 语义升级：「选源 → 入队 → 自动起播」，不再只转交队列 | 破坏 rqbit 旧路径回退（B6 才退役） | **是** | `play-orchestrator.js:159-170`；`huilian-page.js:413-423` |
| P2 | 起播 URL 获取改走 TorrServer `/stream?link&index`（现为 `getUrl(btih,index)` → `redactedStreamUrl(taskId,idx)`） | 渲染层不得接触凭据的既有约束需保持 | **是** | `huilian-player-bar.js:52-92`；`ipc-video.js:867-917`；`preload-video.js:131` |
| P3 | seek 语义与 suffix range 兼容性实测登记 | 远距 seek 等待 piece；suffix range 是否支持未知 | 否（实测后定） | `rqbit-client.js:81-90`（rqbit 明确不支持 suffix）；旧 spec §1.4:47 |
| P4 | 多文件/剧集索引选择与选择性下载接通 | TorrServer 选择性下载 API 形态未知 | 否 | `ipc-video.js:208-219,729-732`；`rqbit-client.js:237-248`（仅 rqbit 语义） |
| P5 | 续播位置（`/stream?...&fromlast`）语义与来源 | 引擎内记 vs 外部传入未知 | 否 | 旧 spec §1.4:47；`player.js` 进度键 |
| P6 | 播毕停做种/清索引映射到 TorrServer（DisableUpload + rem） | 「不做种」契约需等价落地 | 否 | `huilian-player-bar.js:230-248`；`index.js:24-30`（决策留档） |
| P7 | mpv Authorization 注入复用（`--http-header-fields=Authorization: ...`） | 若 TorrServer 认证头形态不同需改 | 否 | `ipc-video.js:548-579`；`mpv-controller.js:383-386` |

### 2.4 设置

| # | 改造点 | 风险 | 阻断 | 涉及文件（行号） |
|---|---|---|---|---|
| S1 | 设置页增内核选择、端口/缓存/上传开关与监听说明 | 与既有 mode 三态语义叠加后用户理解成本 | 否 | `stream-kernel-settings.js:24-27,85-121` |
| S2 | 设置入口从「汇联」页提升到影视设置主区 | 入口变更需导航/控制台联动 | 否 | `huilian-page.js:473-479`；B7 删页前置 |

### 2.5 旧页面与旧源

| # | 改造点 | 风险 | 阻断 | 涉及文件（行号） |
|---|---|---|---|---|
| L1 | CMS10 降级：保留代码、默认隐藏、设置可开 | 注册表投影/搜索链联动失效 | 否 | `sources-core.js:12-16,57-110`；`sources.js`；`fx-sources.js:27,195-216,251-283` |
| L2 | Kazumi 同 L1；**红线禁改仍生效** | 误改触发红线 | 否 | `public/video/kazumi/**`（index/rule-engine/rule-schema/http-client/url-utils/xpath-engine/rules-repo-client）；`kazumi-bridge*.js` |
| L3 | 删「汇联」分页（B7） | `play-orchestrator` 依赖 `SFV.huilianPage` 常驻（`huilian-page.js:535-537` 注释），须先改交接 | **是**（B7 前置） | `nav.js:21`；`router.js`（通用 `register()`，无汇联专属行）；`huilian-page.js`；`index.html:2292-2294`（SFV_SCRIPTS 内 huilian 三件套注册） |
| L4 | 删「世界」分页（B7），须先出影响清单 | 该页承载非 BT 功能：一起看房间信令（`server.js:2909-2915`）、地图瓦片代理（`:2919-2942`） | **是**（B7 前置） | `page-world.js`；`world-*.js`（`index.html:2217-2233`）；`server.js` world-room-api/tile |
| L5 | 导航/路由一致性检查（只保留首页等） | 死链 | 否 | `nav.js:19-21`；`router.js` |
| L6 | qBt 兜底通道永不删除 | 误删断保命链 | 否 | `desktop/download-manager.js:26,100-133,295-344` |
| L7 | `source-adapter` 无 `bt` kind（`source-adapter-core.js:195-215` 仅 local/direct/hls/unsupported）——BT 交付层从未落地 | 文档口径与实现不一致 | 否 | `source-adapter*.js`；旧 spec §5「deliverable='stream'+magnet」分支未实现 |

**域分布小结**：发现层 3 条（1 阻断）、内核 8 条（4 阻断）、播放 7 条（2 阻断）、设置 2 条、旧页面/旧源 7 条（2 阻断）。合计 27 条，阻断 9 条。

---

## 3. 接口映射表（TorrServer ↔ 现有 IPC/渲染层）

> 标注口径：**已有可复用** = 现有通道/字段可直接承接，仅需 provider 换实现；**需新增** = 需加通道或字段；**需降级** = 该能力本期不做或退回 qBt/占位。TorrServer 端点依据旧 spec §1.4/§6（`:47-50,158-163`），字段细节凡未实测均标「待实测」。

| TorrServer 调用 | 现有对应 | 渲染层字段 | 结论 |
|---|---|---|---|
| `GET /stream?link=<magnet\|hash>&index=<n>&play` | `stream.url` → `redactedStreamUrl(taskId, idx)`（`ipc-video.js:909-911`） | `huilian-player-bar` `src.url` | **需改造**：内核侧主键＝`link+index`；本仓 store 索引键仍为 `btih/taskId`（并存不冲突）；返回 `application/octet-stream` 一致（旧 spec §1.4:47） |
| `GET /stream?...&preload` | `client.prefetch(id,{fileIndex})` / `prewarmStream`（`ipc-video.js:264-275`） | — | **需改造**：preload 精确语义与是否替代 prefetch 待实测 |
| `GET /stream?...&fromlast` | 无 | — | **需新增**：续播位置来源待实测（引擎内记 / 外部传入） |
| `GET /stream?...&stat` | `client.stats(id)` 部分字段 | — | **需新增/待实测**：返回结构未取证 |
| `GET /stream?...&m3u` | 无 | — | **需降级**：本期不用，登记备查 |
| `POST /torrents {action:'add', link}` | `client.addMagnet(magnet)` + `waitForStreamMetadata`（`ipc-video.js:278-299`） | add 返回 `{btih,taskId,name,cached,fileIndex,fileCount}` | **需改造**：内核侧任务标识改 `hash/link`（本仓 store 索引键仍 `btih/taskId`）；元数据等待改用 `action:'get'`/`list` |
| `POST /torrents {action:'get', hash}` | `client.info(id)`（`rqbit-client.js:193-198`） | `files[]/index` | **需改造**：文件列表字段名待实测 |
| `POST /torrents {action:'set', hash, ...}` | `updateOnlyFiles`（`rqbit-client.js:237-248`） | `selected` | **需实测**：选择性下载参数名与语义 |
| `POST /torrents {action:'rem', hash}` | `client.remove(id,{deleteFiles:false})`（`rqbit-client.js:271-278`） | — | **需改造**：TorrServer 无 `deleteFiles` 二分。**B3 评审已定映射**：`deleteFiles:true→rem`（RemTorrent 删内存+DB，UseDisk 时删缓存）、`false/缺省→drop`（仅关内存，留 DB/盘）；残留不确定项见六期计划 §3，待 B8 真机复核 |
| `POST /torrents {action:'list'}` | `client.list()`（`rqbit-client.js:185-190`） | list 行 `{state,progress,sizeBytes,peers,seeders,dlRate,ulRate,eta,...}`（`ipc-video.js:792-806`） | **需改造**：摘要字段映射待实测（含做种数 seeders） |
| `POST /torrents {action:'drop'/'wipe'}` | 无 | — | **需新增（可降级）**：批量运维，非闭环必需 |
| `GET /settings` / 设置写入 | 无 | `configGet/configSet` 字段 | **需新增**：**设置写入机制（GET 还是 POST、body 形状）待实测**；用户可见项进设置面板 |
| `GET /shutdown` | `kernel.stop()`（SIGTERM→kill 树，`index.js:573-615`） | — | **需改造**：优雅关闭端点优先，再 kill 兜底 |
| BasicAuth | `authHeader()` / userinfo（`rqbit-client.js:369-388`） | 不落渲染层 | **已有可复用**：同为 `Authorization: Basic` 头注入模式（`ipc-video.js:570-573`），前提是 TorrServer 用同名头（待实测） |
| `GET /`（探活，待实测） | `client.health()`（`rqbit-client.js:180-182`） | `status.running/ready/available`（`ipc-video.js:980-998`） | **需改造**：TorrServer 探活端点候选 `/` 或 `/settings`，判据＝200 且认证通过 |

---

## 4. 生命周期与边界

### 4.1 spawn / 探活 / 端口 / 认证 / 看门狗 / Job Object

- **spawn**：完全复用 `index.js:272-297,390-556` 形态——参数全部数组不经 shell、`windowsHide:true`、`detached:false`、`stdio:['ignore','ignore','ignore']`、复制 `process.env` 后清前缀变量、随机强口令（`crypto.randomBytes(20).toString('base64url')`，`index.js:335-337`）、`cwd=dataDir`。TorrServer 启动参数（端口/监听/缓存/上传开关）**待实测**后固化为 `buildTorrserverLaunchArgs` 纯函数。
- **探活**：就绪轮询骨架复用 `index.js:449-481 waitForReady`（`_client.health()` + 进程退出即失败 + 250ms tick + 超时）。TorrServer 的 health 语义与端点**待实测**。
- **端口**：`pickFreePort()`（`index.js:309-332`）直接复用；HTTP API 仅绑 `127.0.0.1`（`KERNEL_DEFAULTS.listenIp`，`index.js:86`）。BT 监听地址默认同样仅回环（对齐 rqbit 的「只出不进」取舍，`index.js:260-270` 留档）。
- **安全硬需求（旧 spec §6:178）**：只允许 `127.0.0.1` 监听；**B1 第 0 个任务必须实测绑定参数是否可用**。若无法限定回环 → 降级门槛＝随机强 BasicAuth + 关 UPnP/DLNA/Bonjour + 首次启用告知；仍不满足则**不随包分发**。
- **认证**：BasicAuth（旧 spec §1.4:48）；随机口令仅存内存/子进程 env，不落日志、不回传渲染层（复用 `rqbit-client` 的 `authHeader/redactedStreamUrl` 模式）。是否落盘 cred 文件**待实测**后定；默认建议仅内存（与 rqbit 现状一致，减少落盘面）。
- **看门狗**：复用 `index.js:623-666`（health 连续失败 2 次 → 重启一次 → `markUnavailable`），定时器 `unref`。
- **Job Object**：复用 `assignToJobObject`（`index.js:363-380`），守卫 `typeof (jobObject && jobObject.assign) === 'function'` + 局部 pid 引用 + try/catch + Promise.resolve 包裹；非 Windows 降级普通 kill。
- **退出**：优先 `GET /shutdown`（待实测），随后 `stop()` 的 SIGTERM→`taskkill /T /F` 兜底（`index.js:343-352,573-615`），最后 Job Object 连带回收。

### 4.2 缓存目录与 LRU 对接（定稿）

**结论：LRU 权威移交 TorrServer，本仓 `stream-store` 降级为索引/在用锁/元数据账本。**

理由：TorrServer 自带 `CacheSize`（默认 64MB）、`ReaderReadAHead`、`TorrentsSavePath`、`RemoveCacheOnDrop`、`PreloadCache`（旧 spec §1.4:50）。现有 `stream-store` 的 LRU 以「`<cacheDir>/stream/<btih>/` 目录实量」为判据（`stream-store.js:109-110,362-398`），这套模型与 TorrServer 的缓存/落盘布局不同；强行沿用会造成双重计数或把引擎缓存当成本仓目录误删。定稿如下：

- 本仓 store 保留：索引键 `btih/taskId`（与内核侧 `link+index` 主键并存不冲突）、`selected`、在用锁、`lastPlayedAt`、跨内核去重认领（B2 起改为同时支持 `torrserver`/`rqbit` provider 标记）。
- 本仓 store 不再作为磁盘 LRU 权威：`sizeBytes` 取任务元数据声明的纳入下载体积（复用 `ipc-video.js:250-256 streamTotalBytes`），`stats().totalBytes` 标注为「元数据口径，非磁盘实量」，避免误导设置页。
- TorrServer 侧：`CacheSize` 默认 64MB（可在设置面板上调），`TorrentsSavePath` 指向 appData 固定目录；`UseDisk=false`（内存滚动窗口）与 `CacheSize` 均在设置中暴露（计划 §3）。`RemoveCacheOnDrop` 语义**待实测**。
- 该定稿与计划 §3 第 4 条「默认沿用磁盘 LRU 思路对接 TorrServer 缓存目录」表述不同，已按本节（§4.2）更新计划 §3 并注明（计划 §3 已同步改写）。

### 4.3 上传默认关闭 / qBt 兜底 / 退役时点 / v2

- **上传**：`DisableUpload=true` 为默认（计划 §3）。与旧 spec D10「默认允许上传」相反，**以新计划为准**；设置面板必须提供开关（若后续开放，需配首次启用告知，旧 spec §8.8）。
- **qBt 兜底永不删除**：`download-manager.js` 全套保留；`route` 的 `FALLBACK_ERRORS`（`route.js:58-65`）与渲染层 `STREAM_FALLBACK_ERRORS`（`huilian-queue.js:105-112`）在 B6 后继续服务 qBt 兜底路径。
- **rqbit 退役时点 = B6**：B1–B5 期间 rqbit 必须可被路由回落（如 TorrServer 失败且 qBt 不可用时，至少保留诊断信息）。
- **v2/hybrid 支持「待 B1 实测」的验证方法与判据**：
  - 方法：B1 sidecar 接入后，取已知 v2/hybrid magnet（`urn:btmh`，含 32 位 base32 v2 hash 或 hybrid 双 hash）分别执行 `action:'add'` → `action:'get'` → `/stream?...&play`：①能否解析 metadata（拿到文件列表）；②能否出首片（Range 206 + `Content-Length`）；③远距 seek 是否可用；④是否报错/空转。
  - 判据：①②③ 全部通过 → 允许 TorrServer 处理 v2/hybrid，`route.js` 增加 kernel 分支（移除 `V2_UNSUPPORTED` 一刀切）；任一失败 → `route` 保持 `V2_UNSUPPORTED → qBt`，登记实测结论与错误码，体验降级但不阻断。
  - 环境限制：公网 swarm 需真机（沙箱 UDP/DHT 阻断，见既有 POC-B BLOCKED 记录）。

---

### 4.4 B5 落地补充（2026-12-19）

- **发现层接入（F1/P1 落地）**：`detail-source.collectSourceUnits` 增 `kind:'torznab'` 单元（BT 第一源，桥可用即参与）；`queryOneUnit` 经 preload `stellaflixVideo.torznab.search` 走主进程聚合（B4 移交契约不变）。Torznab 结果跳过硬核相关性过滤与 probe 入队：索引器标题常为英文/原版名，按中文片名过滤会误杀；BT 候选无 http 直链可探测。
- **`fromlast` 续播桥接（P5 部分落地）**：`stream.getUrl(btih,index,{fromlast})` 增可选参数——preload 白名单透传布尔，`ipc-video` 传给内核 `redactedStreamUrl(taskId,kernelIdx,{fromlast})`（TorrServer `/stream?...&fromlast` 原生支持；rqbit 客户端忽略该参，行为不变）。口径＝命中既有任务（`cached:true`）时带 `fromlast`；引擎侧真实语义（引擎内记 vs 外部传入）与断点精度仍待 B8 真机复核。
- **起播面**：新增 `public/video/torrent-playback.js` 只做「候选 → 任务 → 起播」编排，媒体控制/seek/停种/删除复用 `huilian-player-bar.js`（汇联页同款），不新造播放器生命周期。失败面板给换源重试/转完整下载/关闭。
- **未并轨项（登记）**：多文件种子的「选集」未在新播放层暴露（add 默认取内核选定索引）；既有汇联队列的展开选集能力在 B7 删页前需迁移或另行批次。失败转 qBt 后内核残留任务可能与 qBt 并存（与既有回落同口径）。

## 5. 打包与合规

- **体积与投放**：`TorrServer-windows-amd64.exe` ≈ **60.6 MB**（gst 变体 94.2 MB，旧 spec §1.4:52）→ `_up_/resources/torrserver/`。`*.exe` 已被 `.gitignore:15` 全局忽略，**二进制不入库**口径天然成立；入库的只有校验清单与许可文本。
- **extraResources**：`package.json:27-48` 现共 **4 条**＝rqbit 两条（`_up_/resources/rqbit` → `resources/rqbit`；`licenses/rqbit` → `resources/licenses/rqbit`）＋ media 两条（`_up_/media` → `resources/media`；`licenses/media` → `resources/licenses/media`）（可核验：`git show 6a83b51:package.json`）。B8 需新增两条 torrserver 对应项。注意旧 spec §6:156 的历史教训（白名单漏新根文件导致产物缺件）——`build.files`（`package.json:53-83`）不含 `_up_`，extraResources 独立于 files，但 B8 仍须核对 after-pack 与安装态解析。
- **校验脚本**：`scripts/build-torrserver-dist.js` 对齐 `scripts/build-rqbit-dist.js`（独立官方基准防循环锚点、`--accept-mismatch` 显式放行留审计标记、`verifiedAt` 按天生成），输出 `desktop/stream-kernel/torrserver-dist.json`；运行时校验复用 `dist-manifest.js` 的 io 注入思路，错误码独立为 `TORRSERVER_NOT_FOUND` / `TORRSERVER_CHECKSUM_MISMATCH` / `TORRSERVER_UNREADABLE` / `TORRSERVER_DIST_MANIFEST_INVALID`。
- **GPL-3.0 合规**：`licenses/torrserver/` 随包（GPL-3.0 全文 + SOURCE.md：官方仓库/commit/发布日期/源码获取地址）；`NOTICE.md` 增补条目（现状 :20 为 rqbit 条目；当前 NOTICE.md 处于并发 WIP，**B0 不动**，条目由 B8 落）。GPL 文本与 SOURCE 说明随包核对列入 B8 验收。
- **发现层合规边界**：只解析 Torznab 元数据（标题/大小/做种数/magnet），不爬取、不展示影视正文导航（计划 §3/§5；旧 spec §8.1 零内置规则、§8.3 只提交 magnet、§8.4 fixtures 脱敏）；内置预设可被用户一键禁用/删除。
- **SSRF/内网直连（B4 登记，2026-12-20）**：主进程按用户在设置面板填写的 http(s) 地址**直接发起请求**（限协议，不做内网/回环拦截——与既有 `desktop/protocol-adapters.js` 取舍一致，避免破坏 NAS/本机 Jackett 等自助部署）。定性为**用户自助配置、自担风险**：UI 已明示仅填信任地址；请求有超时/重试上限/响应体上限，失败以固定错误码提示、不泄漏 URL/密钥。
- **聚合形态说明**：随包的是外部独立进程，不链接进本仓代码；GPL-3.0 义务通过「随包许可文本 + 源码获取说明」履行（旧 spec §6:184）。

---

## 6. 测试策略

### 6.1 vm 单测（可在 node:test + node:vm 沙盒覆盖）

- `torrserver-client`：各方法正常/超时/非 2xx/非法 JSON/认证失败/路径拼接；`streamRangeHeader`（若 TorrServer 支持 suffix range 则放宽，否则沿用 rqbit 的显式起点拒绝，`rqbit-client.js:81-90`）；`redactedStreamUrl` 不含凭据。
- `build-torrserver-dist.js`：官方基准命中/不命中、`--accept-mismatch`、二进制缺失固定码。
- `route` 决策矩阵：`kernel(torrserver/rqbit/qbt) × mode(off/gray/on) × v2(是/否) × 单/多文件`，含非法值兜底。
- `settings-store` 扩展后的白名单归一（新键类型/范围校验，沿用 `settings-store.js:57-66` 的「先校类型」原则）。
- `btih`：`isV2Magnet` 复用（`btih.js:74-76`）。
- `stream-store`：provider 标记扩展后的索引/在用锁/对账用例。

### 6.2 必须真机（不可 vm 覆盖）

spawn/探活/端口占用/认证注入/看门狗重启/Job Object 回收（可用假 proc + vm 做逻辑覆盖，但进程语义须真机）；公网 swarm；弱网；大文件；±60s seek；长时连播；`DisableUpload` 生效核验；缓存稳态；安装态 `resourcesPath` 解析；GPL 文本/SOURCE/NOTICE 随包核对。

### 6.3 真机清单草案（B8 执行，逐条 PASS/BLOCKED 如实登记）

| # | 项 | 判据 |
|---|---|---|
| R1 | 公网 swarm 起播 | 真实公网 magnet 出首帧，记录耗时 |
| R2 | 弱网（限速/丢包） | 元数据超时/stall 文案正确，回落 qBt 可用 |
| R3 | 大文件（≥60GB 单文件） | 首帧耗时实测记录，无整文件读取 |
| R4 | ±60s seek | 目标点附近 piece 到达后可达，记录等待 |
| R5 | 长时连播（≥2h） | 无句柄泄漏、无 overlay 残留、缓存不无限增长 |
| R6 | v2/hybrid 专项 | 按 §4.3 判据记录 |
| R7 | DisableUpload | 抓包/对端确认无对外上传 |
| R8 | 缓存稳态 | `UseDisk=false`/`CacheSize` 生效，磁盘增量受控 |
| R9 | 回环监听证明 | 端口扫描确认不对外监听 |
| R10 | 安装态解析 | 安装包内 `resources/resources/torrserver/` 命中，SHA256 校验通过 |
| R11 | 许可随包 | `licenses/torrserver/` 与 NOTICE 条目齐全 |
| R12 | 口令零泄漏 | 日志/错误文案/UI 全文检索无凭据 |

### 6.4 测试基线核对（本批）

- `tests/run-all.js:16-17` 为 `readdirSync(TESTS_DIR).filter(f => f.endsWith('.test.js'))`，**非递归**。
- 顶层 `tests/*.test.js` 实测 **402** 个（与计划 §5「约 402」一致）；`tests/_archive/` 另有 3 个历史文件不参与。
- 本批无代码改动，按硬约束未跑全量；引用本口径时须注明「共享脏工作区、未执行」。

---

## 7. 遗留与后续 Batch 交接

- **B1**：TorrServer sidecar 接入（client + 托管 + 校验 + 第 0 任务真机 spike：回环绑定、探活端点、启动参数、`/settings` 写入机制、`/stream` 各参数语义、BasicAuth 头形态）。
- **B2**：路由与设置切换；落实 §4.2 的 store 降级；`defaultKernel='torrserver'`。
- **B3**：起播闭环（P1/P2/P4/P5/P6/P7）；suffix range 与 seek 实测登记。
- **B4**：发现层（F1/F2）。
- **B5**：选源→入队→起播全闭环（L3 删页前置）。
- **B6**：rqbit 退役（K7）。
- **B7**：CMS10/Kazumi 降级 + 删「汇联」「世界」（L3/L4 影响清单先行）。
- **B8**：打包与合规落盘（§5 extraResources/licenses/NOTICE）+ 真机清单（§6.3）。

## 8. 登记：草案作废说明

计划 `docs/superpowers/plans/2026-12-19-bt-torrserver-engine-swap.md:6` 已声明本文件取代草案 `2026-12-19-video-bt-first-optimization.md`；草案首部 `:3` 亦自带「已作废（2026-12-19）」说明。B0 复核确认该作废说明仍然成立，两处口径一致，无需新增动作。
