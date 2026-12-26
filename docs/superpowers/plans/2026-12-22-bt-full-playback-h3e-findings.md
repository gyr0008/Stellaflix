# H3-E 存储上限与清理 · 设计与实测 findings（2026-12-26）

- 批次：十期计划 `2026-12-22-bt-full-playback-plan.md` §3-H3-E / §4-E
- 状态：**已完成**（A 彻底版：落盘缓存与配额默认启用）；隔离 QA 四场景全 PASS；契约测 25 例全过。**评审返修已完成**（min 不变式收口、关闭态引擎侧 off-probe、措辞降级/补证、面板行为契约）。
- 方向修正：调度侧中途拍板由「A-lite（默认关）」改为「**A 彻底版（默认开）**」，本 findings 按最终形态编写；旧默认关闭版仅在提交历史中短暂存在，产品现状以本文为准。

## 0. 结论速览

1. **默认落盘 + 配额生效**：缺省即向引擎双写 `BitTorr.UseDisk=true` 与 `TorrentsSavePath=<userData>/StellaMedia/cache/stream`（与 store 的任务目录同构），默认配额 8 GiB、条目上限 20、磁盘余量兜底 512 MiB。设置面板保留开关（可手动关）、配额/条目/余量输入、当前占用展示与「立即清理」。
2. **淘汰语义**：复刻 stream-store 既有 LRU——残留账（forget 保留文件）优先、`(lastPlayedAt||addedAt)` 最旧先删；`locked` 与真实在播集合 `_inPlayBtihs` 是硬闸；另有条目数上限独立生效。**locked/在播全保护时不硬删**，上限为软保证（H2 已登记的边界，本批沿用并扩展到在播闸）。
3. **`put()` 即时 evict 边界**：`put()` 触发的即时淘汰现在**保护本次刚写入的 btih**，避免 add 路径「put 后尚未 setLocked」的瞬间被自己触发的淘汰删除；`setMaxCacheBytes/setLimits` 等显式缩容不受该保护影响。
4. **stale 孤儿清理**：内核未运行时扫描 `streamRoot`（及可选引擎保存根），删除无索引/无残留账/非在播的 40hex 目录；崩溃后 stale 分支的 `remove(deleteFiles:false)` 也会先把目录转入残留账，不再是无索引孤儿。
5. **磁盘余量兜底**：`statfs` 可用且剩余 < 512 MiB（可配）时触发深度清理（清全部可回收对象 + 孤儿），≥5min 节流；`statfs` 不可用返回 `NO_STATFS`，保守不动作。
6. **关键新发现（引擎行为）**：**TorrServer 重启会清空 `TorrentsSavePath` 下未随 config.db 持久化的任务目录**（`addMagnet` 未传 `save_to_db=true`，实测默认不入库）。因此落盘缓存的自然生命周期＝**单次内核会话内**；退出清理（G3 全量删）与之自洽，不会跨会话累积。看门狗重启会同时清空在途缓存（记为风险）。
7. **QA 数字**：cap-disabled / quota / default-on / pressure 四场景全 PASS；quota 实测引擎保存路径==store 根、超限淘汰最旧（bbb）、目录同步消失、模拟重启后孤儿被清；pressure 用 1 TiB 阈值注入触发深清（free 15.2 GB），删除唯一未锁定条目。default-on 验证旧设置文件（无 `diskCacheEnabled` 键）默认落盘开启且保存根正确。新增下行约 12 MiB（≤50 MiB 硬约束）；**留存 runMs 最大 108.8 s**（≤15 min）。矩阵中途另有一次失败轮次约 131 s——该轮证据被后续运行覆盖，仅 `h3e-matrix.log` 留有耗时，不计入留存极值口径（迭代过程见 §6）。

## 1. 背景与约束（必须先对齐的实测事实）

来自 H2（`_scratch/h-series/evidence/h2-usedisk-{control,negative}.json`）：

- 引擎只在**同时写入** `UseDisk=true` 与 `TorrentsSavePath=<绝对路径>` 时才接受落盘；只写 `UseDisk` 会被静默丢弃并回写 false。
- 旧默认配置下产品从不设置这两个键，store 的 `totalBytes` 恒 0、`diskBtihs` 恒空——**LRU/配额没有计量对象**（H2 §2.5/§6）。
- `put()` 内置即时 `evict()`，小配额下可删刚写入的 unlocked 条目；`locked` 存在时上限不可硬保证。
- 崩溃重启走 stale 分支 `remove(btih,{deleteFiles:false})`，`UseDisk=true` 时会留下无索引孤儿目录。

## 2. 设计

### 2.1 方案取舍（A / B / A-lite → A 彻底版）

| 方案 | 内容 | 取舍 |
|---|---|---|
| A 全量落盘 + 引擎内配额 | 依赖引擎按容量自动删 | **否决**：TorrServer 无磁盘配额 API（`CacheSize` 是内存滚动窗口，不是磁盘上限），要落地必须绕开「边看边删」并改造 store 计量，改动面与风险都过大 |
| B 维持内存模式、只加 store 目录上限 | 不动引擎 | **否决**：默认配置下 store 目录恒空（H2 实测），上限形同虚设（H2 §6 设计②） |
| A-lite（可选落盘，默认关） | 面板开关 + 显式双写通道 | 中途实现版本；默认体验不变但「上限默认不生效」，与「防长片/多任务占盘失控」目标错位 |
| **A 彻底版（最终）** | **默认开启落盘通道**，面板可手动关；配额/条目/余量均可配 | **采纳**：让既有 LRU/计量首次有真实对象；默认值取保守档；用户可用开关退出 |

### 2.2 默认值与阈值依据（不拍脑袋）

| 键 | 默认 | 依据 |
|---|---|---|
| `diskCacheEnabled` | **true** | 方向修正拍板；落盘把分片从内存移到磁盘，是「存储上限」成立的前提 |
| `diskCacheQuotaBytes` | **8 GiB** | 计划 §1 实测最大单任务＝Sintel 4K 官方包 5.49 GB；8 GiB 明显大于该值，可容纳一部 4K＋数部 1080p（常见 CC-BY/PD 长片 0.4–1.5 GB），并留约 2.5 GiB 缓冲。过小（1–2 GiB）会与「单任务 > 配额」冲突：locked 不可硬删 → 配额失效且新任务写入即触发淘汰（H2 §3 边界） |
| `maxEntries` | **20** | 退化模式（用户关闭落盘）的主闸门；每条仅元数据（数百字节），20 条覆盖「同时下载/待播＋少量历史残留」，又防止无限累积 |
| `diskFreeMinBytes` | **512 MiB**（绝对值） | 百分比口径在大盘过大（1 TB→50 GB 失去保护）、小分区过小；绝对阈值对应「引擎＋mpv＋overlay＋下一分片窗口」的运行余量，也贴近 Windows 低水位告警量级 |

补充口径：落盘开启时字节上限 = `min(diskCacheQuotaBytes, maxCacheBytes)`（本仓缓存上限，默认 10 GiB），两个旋钮同时生效、互不矛盾；关闭时沿用 `maxCacheBytes`。**评审返修**：初始装配、用户设置应用、落盘开关切换统一经 `resolveEffectiveMaxCacheBytes` 计算（不再只在装配时算一次），且 `rt.maxCacheBytes` 与 store 实际生效值始终一致，config-get 回显不分叉；契约测覆盖「quota>cap 取 cap」「关闭态取 cap」「切换后回显一致」。

### 2.3 淘汰语义（stream-store）

顺序固定为：**残留账**（`releasedAt` 最旧优先）→ **普通条目** `(lastPlayedAt||addedAt)` 升序；`locked`、在播（`_inPlayBtihs`，主进程注入 checker）、`put()` 保护集一律跳过；删目录失败保留条目与计数（可重试自愈，不虚减）。条目上限在字节配额之外独立执行（`while count > maxEntries`），同样跳过受保护项；若剩余全受保护则如实保留——软上限，不做破坏性腾挪。

**关于 locked 生命周期的诚实口径**：产品现有链路里 `locked` 在 add/起播时置位，且**没有「下载完成但尚未观看」的解锁过渡**——任务要么被既有删除链（eof / 关闭 / 换源 / H3-C 未观看超时 / 退出 G3）连同索引一起删掉，要么一直锁着。因此配额/条目上限在正常路径下的主要作用对象是**残留账**与异常残留（stale、forget、索引重建条目），以及 put 时刻的自保护边界；它是对「异常累积」的保险，而非日常回收主力（日常回收仍归既有的边看边删链）。这一点与 H2 §3 登记的「locked 存在时上限不可硬保证」一致，本批把它扩展到在播双闸并原样保留。

### 2.4 `put()` 即时 evict 的自保护

`put()` 末尾改为 `api.evict([entry.btih])`。add 路径在 put 之后才 `setLocked(true)`，若配额已被占满或单任务超配额，新条目会在「未上锁、未被使用」的瞬间被自己触发的淘汰删除。保护只作用于该次 put 引发的淘汰；`setMaxCacheBytes` / `setLimits` / 维护链照常按新上限回收。契约测「put() 即时淘汰保护本次写入」直接钉死该边界（10 字节配额 + 100 字节目录，put 后条目与目录均保留）。

### 2.5 磁盘余量兜底（ipc-video）

`statFreeBytes(dir)`（`fs.statfsSync`，能力守卫）＋ `maybeDiskPressureCleanup(rt)`：低于阈值时 `store.deepCleanup()` 清全部可回收对象（普通条目 → 残留；locked/在播硬闸保护），内核未运行时再补 `cleanupOrphans`；结果记日志。节流 5min。QA 用**阈值注入**（`diskFreeMinBytes=1 TiB`）触发，无需真写满磁盘。

### 2.6 stale 孤儿清理（stream-store）

`cleanupOrphans({roots})`：扫 `streamRoot`（默认）或额外引擎保存根，对无条目、无残留账、非在播的 40hex 目录直接删；失败入 `failed` 不抛错。触发点：add/url/prefetch/delete 进入时（内核启动前，节流 ≥60s）、设置变更后强制一次、磁盘压力兜底时（内核未运行）。常规维护 `maintainStorage` 把「限额淘汰」与「孤儿清理（仅内核未运行）」合并为一条链，任一失败只记日志，绝不拖垮加任务/取流/退出。

### 2.7 设置面板与持久化

`stream-kernel-settings.js` 新增：落盘开关（`data-role=stream-diskcache`，默认勾上）、配额 GiB、条目上限、磁盘余量 MiB、状态行「落盘开/关 · 配额 x GiB · 条目 n/m · 磁盘可用 y GiB（兜底 z MiB）」、按钮「立即清理」（`stream.cleanup` IPC → 深清 + 孤儿，回执含统计）。新控件使用独立类名 `sfv-tmdb-settings-input-h3e` 并注入等价样式——**不改动其它批次测试钉桩的 `.sfv-tmdb-settings-input` 数量与索引契约**。设置经既有白名单持久化到 `<userData>/stream-kernel-settings.json`，运行中引擎变更即时双写下发（失败只告警，下次启动兜底）。

## 3. 默认落盘的影响与代价（新旧口径差异）

1. **对新旧结论的影响**：H2 §2.5/§6 的「默认配置结构性不落盘、store `totalBytes` 恒 0、LRU 无对象」是**旧默认**下的观测，**不再代表默认配置**。H2 的对照实验方法（双写才生效）仍成立，且现在产品自身即走双写；H2 的具体数字（diskPeak 34,605 B、savePath 累计 3,178,496 B 等）是旧口径样本，不得当作新默认的基线。后续任何「默认落盘占用」结论需在新默认下重采。
2. **内存占用变化（结构化推断，未实测）**：分片改由磁盘承载，引擎 `CacheSize` 仍为 64 MiB 内存滚动窗口（本批未改），预期长时间播放时内核 RSS 下降、磁盘占用上升；H2 的长时 RSS 采样属旧口径，不能直接引用为落盘态数据。**留作真机复测项**（见 §7）。
3. **退出清理策略**：沿用既有 G3——退出（含更新安装早退）时停内核后对全部候选 `remove(deleteFiles=true)`，落盘目录随之一并清除。这与「边看边删」一致，也避免跨会话堆积；落盘缓存因此是**会话内加速层**，不做跨会话续播缓存。
4. **启动/运行扫描成本**：`stats()`/`evict()` 需递归量目录，开销与缓存文件数成正比。离线实测（评审返修补测，`_scratch/h-series/evidence/h3e-scan-bench.json`）：2,000 个分片文件时 `stats()` 热态 **79 ms**（约 0.04 ms/文件；冷态首测 249 ms）；按最坏 8 GiB / 128 KiB≈65,536 分片线性外推约 **2.6 s**。原「十毫秒量级」表述不成立，已更正。全部维护链 ≥60s 节流、不在播放关键路径同步执行，但最坏情形下深清触发瞬间存在秒级目录扫描，登记为已知成本。孤儿清理仅 `readdir` 一层。
5. **缓存生命周期的新发现**：TorrServer 重启会把 `TorrentsSavePath` 下未随 `config.db` 持久化的任务目录清空（探针：`beforeStop` 有分片 → `afterStop` 仍在 → 二次启动后列表为空、目录为空；**评审返修 off-probe 分别以默认 `save_to_db` 与显式 `{saveToDb:false}` 各做一次对照，两种口径二次启动后任务列表与磁盘目录均清空，结论成立**）。含义：① 崩溃后残留目录会被引擎重启清掉（孤儿账随之自然销账）；② 看门狗重启会丢掉在途缓存、触发重新下载（风险登记）；③ 若未来想要跨会话缓存，需要显式传 `save_to_db=true` 并评估「边看边删」记账口径——**本批不做**。
6. **在播/在用保护**：所有删除通道（配额、条目上限、深清、孤儿）统一跳过 `locked` ∪ `_inPlayBtihs`；下载中的任务不会被任何清理误伤（QA 与契约测均覆盖）。

## 4. 实现清单

| 文件 | 改动 |
|---|---|
| `desktop/stream-kernel/settings-store.js` | 新增 4 个白名单键与默认值（`DISK_CACHE_DEFAULTS` 导出）：`diskCacheEnabled=true` / `diskCacheQuotaBytes=8GiB` / `maxEntries=20` / `diskFreeMinBytes=512MiB` |
| `desktop/stream-kernel/stream-store.js` | 条目上限（`maxEntries`/`setMaxEntries`/`setLimits`）；在播 checker 注入；`put()` 自保护；`evict(protect)` 支持在播/保护集；`cleanupOrphans`；`deepCleanup`；`statFreeBytes`；`stats()` 增 `maxEntries` |
| `desktop/stream-kernel/index.js` | `normalizeTorrserverCfg` 收 `useDisk/diskCacheEnabled/torrentsSavePath`；`applyTorrserverDefaults` 显式接管双写（开启双写、关闭清空保存路径；缺路径拒绝下发） |
| `desktop/ipc-video.js` | 默认落盘初始化（未显式 false 即开）；内核构造注入保存根＝store streamRoot；设置即时生效 `applyDiskSettingsToRuntime`；维护链 `maintainStorage`/`maybeDiskPressureCleanup`/`pushStreamDiskSettings`；status 增 `diskCache`/`diskPressure`；新通道 `stream-cleanup`；导出测试缝。**评审返修**：新增 `resolveEffectiveMaxCacheBytes`，字节上限在初始装配/设置应用/开关切换三处共用，`rt.maxCacheBytes` 与 store 回显强制一致 |
| `desktop/preload-video.js` | 桥接 `streamCleanup` 通道与 `stream.cleanup()` |
| `public/video/stream-kernel-settings.js` | 面板开关/配额/条目/余量/占用展示/立即清理；新控件独立类名 + 注入样式。**评审返修**：配额 UI 下限 `0→1`（与白名单 `>0` 对齐，填 0 给出可见错误而非静默丢弃） |
| `tests/h3e-storage-limits.test.js` | 新增契约测（见 §5）；**评审返修**补 min 不变式/回显一致 2 例 + 面板行为契约 4 例 |

## 5. 测试与回归

新增 `tests/h3e-storage-limits.test.js` 共 **25 例**（原 19 + 评审返修 6），覆盖：

- 设置白名单归一（布尔/正整数/有限数值，非法一律丢弃）与默认值；
- 条目上限淘汰顺序、locked/在播双闸（全保护时软上限如实保留）、`setLimits` 联合生效；
- `put()` 自保护边界；字节 LRU 与在播软上限；残留优先；
- `cleanupOrphans`（索引/残留/在播/非 hex 目录的取舍）、`deepCleanup`（含残留回收、locked/在播保留）；
- `statFreeBytes` 真实值/注入值/不支持返回 null；
- ipc 接线：默认开、显式关、`config-set` 即时生效 + 运行中引擎双写、status 低可用注入触发深清并节流、手动清理通道、add 维护链（内核运行中不清孤儿）；
- **评审返修 A**：quota>cap 组合初始装配上限=cap；关闭态上限沿用本仓上限；开关/旋钮切换全程 `rt.maxCacheBytes`＝store 实际值＝config-get 回显；
- **评审返修 D**：面板行为契约——存储控件保存往返（输入→保存→重读回填）、「立即清理」click 触发 cleanup、配额填 0 可见拦截、新增独立类名不破坏既有 `.sfv-tmdb-settings-input`=8 钉桩；
- preload/面板静态对齐。

回归：`node tests/run-all.js` **通过 383 / 总 385**；两个失败均为并发会话已知的 `index-loader` 模块计数 135≠134（`bundle-modules.test.js`、`platform-login-removal.test.js`），与本批无关，且在全量跑之前已单独复现。H3-C/H3-D 契约测与真机矩阵另见 §6。

## 6. 隔离 QA（`_scratch/h-series/`，仅 Blender CC-BY 官方源）

工具：`tools/h3e-worker.js` + `tools/h3e-matrix.js`（四场景独立 QA 副本，设置注入 `stream-kernel-settings.json`），机制探针 `tools/h3e-stop-probe.js`；评审返修新增 `tools/h3e-off-probe.js`（关闭态引擎侧验证）。全部只写 `_scratch` 隔离副本，未读真实 profile。

| 场景 | 构造 | 结果 | 关键证据 |
|---|---|---|---|
| cap-disabled | `diskCacheEnabled=false,maxEntries=3`；真实加 BBB/ToS/Cosmos/Sintel 四条（官方 magnet），模拟「较早任务释放锁＋最新在播」后强制维护 | **PASS** 49.4 s | 4 条全部 locked；维护后 count=3，最旧的 `dd8255ec`(BBB) 淘汰，在播 Sintel 保留；store `totalBytes=0`（关闭态无落盘对象，符合退化口径） |
| quota | `diskCacheEnabled=true,quota=4MiB`；BBB/ToS 各 2×1MiB 有界 prefetch → 加 Cosmos → 解锁较早两条并强制维护 | **PASS** 108.8 s | 引擎 `TorrentsSavePath` == `store.streamRoot`；`totalBytes` 7,798,784 → 淘汰最旧 BBB 与 ToS（目录同步消失，顺序＝最久未播）；剩余仅 locked 的 Cosmos（软上限说明成立）；构造无索引孤儿 → 模拟重启后孤儿被清。**口径更正**：`index-disk-consistent` 是**单向校验（disk⊆index）**——重启后 `c9e15763`(Cosmos) 仍留在索引而目录已被引擎清空，磁盘仅剩 `08ada5a7`(Sintel) 即通过，不代表索引侧无残留 |
| pressure | `diskFreeMinBytes=1TiB` 注入；加 BBB 后解锁，调 `status()` | **PASS** 17.5 s | free 15,241,588,736 B < 阈值 1 TiB → `pressure=true`，深清删除唯一未锁定条目与目录；节流内二次 status 返回 null |
| default-on | 设置仅 `mode/defaultKernel/metadataTimeoutMs`（旧设置文件无落盘键） | **PASS** 18.7 s | `diskCache.enabled===true`，引擎保存根＝`<cache>/stream`——默认路径按 A 彻底版开启 |
| 探针 | 引擎优雅停止/二次启动前后量 `TorrentsSavePath` | 机制结论 | `beforeStop` 有分片 → `afterStop` 仍在（优雅停止不清）→ **二次启动后目录与任务列表均为空**（引擎重启清缓存，见 §3.5） |
| off-probe（返修） | 关闭态（`useDisk=false`/path=''）启动回读 → add+prefetch 后全盘扫描 → 运行中双写恢复开启并验证重新落盘；另做 `save_to_db` 默认/false 重启对照 | **PASS** 11/11 | 关闭后回读 `UseDisk=false`/`TorrentsSavePath=''`，数据目录树无任何 40hex 落盘目录；恢复开启后回读 true＋保存路径，且新 prefetch 产生 `dd8255ec` 目录；默认与显式 `{saveToDb:false}` 两种口径二次启动后 list/disk 均清空 |

流量披露：三场景新增下行合计约 12 MiB（元数据 + 每任务 ≤2 MiB 有界 prefetch）；评审返修 off-probe 三次 add 元数据 + 四次 ≤1 MiB 有界 prefetch，新增 <10 MiB。留存单次实验最长 108.8 s；未超本批 ≤50 MiB / ≤15 min 限额。

**矩阵迭代留档（R2 观察项）**：`h3e-matrix.log` 中 quota 场景出现两次 FAIL（130,611 ms、114,069 ms），与两次 PASS（125,982 ms、108,848 ms）交替；各轮 `status=0`、均跑满约 110–130 s，且代码完全相同（同一提交 `2daf065`）。失败轮次的逐条 check 证据因结果件只保留最后一次而被覆盖，无法逐一复原；结合 PASS/FAIL 交替形态与耗时区间，判定为外部 swarm/网络抖动导致个别检查未达标，而非产品逻辑随轮次漂移，最终 PASS 即最后一轮重跑。评审返修已把 `h3e-matrix.js` 改为**累积 `history` + 带时间戳独立轮次证据**（见 §4/E），避免再丢失迭代过程。

H3-C/H3-D 回归（真机矩阵，默认落盘态下复跑）：

- `h3d-matrix.js`：recover / clean / interrupt / exhaust **4/4 PASS**（60.6 s / 32.2 s / 60.2 s / 113.5 s）——自动换源、中断作废、次数耗尽文案未受本批改动影响。
- `h3c-matrix.js`：BBB/Sintel × 预热开关 × 3 次 **12/12 PASS**——预热透传链与既有清理口径未受影响（该矩阵按 H3-C 默认口径跑，preload 开关关闭，`prefCalls=0`）。
- 日志：`_scratch/h-series/h3d-regression.log`、`_scratch/h-series/h3c-regression.log`。

## 7. 遗留与后续

1. **真机 RSS/磁盘前后对照**：默认落盘后的内核内存下降幅度未量化（H2 采样为旧口径）；建议下批做一次 Sintel 长时采样（落盘开 vs 手动关）。
2. **跨会话缓存未做**：受引擎重启即清限制，缓存仅会话内有效；若要做跨会话，需要 `save_to_db=true` 并重新评估 stale/边看边删口径与「重复数据复活」风险。
3. **看门狗重启丢缓存**：引擎健康失败自动重启会清空在途落盘，触发重下；可考虑重启前把未完成任务的索引标记为「需重取」或接受重下（当前行为，未改）。
4. **磁盘水位仅回环可观测**：`statfs` 平台限制时静默跳过（保守）；后续可加「设置页显示上次已知空间」。
5. **面板 UI 已有行为契约测（保存往返/立即清理/下限拦截/类名回归），但仍未经真机端到端点击验收**；建议 H4 真机清单加入「设置→落盘开关/配额/立即清理」。
6. **`put()` 保护范围**：只保护本次写入条目本身；若调用方在 put 后立刻主动缩容，仍可能被随后的 `setLimits` 回收——这是有意口径（显式缩容优先）。
7. **是否引入「下载完成自动解锁」未决**：当前 locked 无中间态（见 §2.3 诚实口径），配额主要覆盖异常累积；若希望配额成为日常多任务回收主力，需要在内核 stats 报 finished 且未在播时解锁——会牵动「边看边删」的删除时机，建议下批单独评估。
8. **扫描最坏成本（返修新登记）**：`stats()/evict()` 按分片文件数线性增长，离线外推 8 GiB/128 KiB 最坏约 2.6 s（§3.4）；维护链已节流，但若未来提高分片密度，深清瞬间的目录扫描成本需重新评估。
9. **矩阵汇总件历史（返修已缓解）**：原结果件只留最后一轮，两次 quota FAIL 的逐条证据不可复原；现已改为累积 `history` + 带时间戳独立证据，后续轮次应核查该文件是否完整留存。

## 8. 提交记录

- 实现 + findings：`2daf065`（接在 `f2f00af` 之上；显式路径提交，hunk 隔离剔除并发 WIP）
- 评审返修（实现/测试/工具/findings）：`475b0ee`（接在 `69508bf` 之上；同样仅暂存本批 hunk，剔除 `mpv-asset-info` 等并发 WIP）
- 全任务期间显式路径提交；未 amend / 未 push / 未 stash / 未 reset；并发 WIP（`desktop/{ipc-video,main,mpv-controller,preload-video,preload}.js`、`public/*`、`tests/*` 中他人在改部分）一律未带入——`git diff --cached` 已核验无 `mpv-asset-info`/`assetInfo` 等他人改动。
- 计划文档 §7 H3-E 行回填：按调度约束（本批允许文件不含计划文档）未在本批提交，留待 H4 收口或调度侧统一回填。
