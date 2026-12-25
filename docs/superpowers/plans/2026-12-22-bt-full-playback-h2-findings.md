# H2 · 长时与压力实测 findings

- 日期：2026-12-25
- 状态：**已完成（无产品 P1；工具修复 3 处 + 沿自 H1 的机制边界复现 1 条，均在 `_scratch` 内）**
- 上游：主计划 `2026-12-22-bt-full-playback-plan.md`（§3-H2、§4-G、H3-C/D/E）、H0/H1 findings
- 工作区：`<workspace>`（Windows / PowerShell；全任务期间 `git` 操作均显式路径、未 stash/reset/push/amend）
- 前序：H1（提交 e4207cf + a93fcbf）；本批开工基线 HEAD=`b49a1fd`

---

## 0. 结论速览

1. **长时连续播放达标**：Sintel 官方种子（`08ada5a7…`，129,302,391 B，888.064 s）经**真实 GUI 起播**（详情页同播放钮 `detailSource.searchAndPick` + 候选行 `.click()`），合并覆盖 **0.13 → 878.08 s = 98.88%**、`reachedEnd=true`、全程 **0 次 >3 s 停顿**；分段探针另证 **124/124 段连续覆盖整文件**、Σ接收字节 == fileSize、`contiguousAll=true`（判定 PASS；口径限 Range 契约＋范围拼接自洽，不含内容完整性，见 §2.1）。
2. **资源不随播放时长单调增长（默认配置）**：主进程 RSS 159.99–162.78 MB（slope **+0.307 MB/min**，首/末三分位 160.41 → 161.88）；内核 RSS 78.8–258 MB（随下载上升、片尾后回落，非时长线性）；**落盘峰值恒 34,605 B**（≈0.03 MiB，`downloads/session=0`；该值＝dataDir 整树基线字节，含引擎自身 `accs.db/config.db/settings.json`，非媒体数据）——默认 `UseDisk=false` 内存模式下几无落盘。
3. **快进恢复时间**：±60 s、回片头均 ~1.21–1.22 s（与 H1 ~1.2 s 基线一致）；唯一大跳 `tail_minus30`（跨远端已加载区）2.83 s。四跳全部 `ok=true` 且继续推进。
4. **断点恢复语义闭环、非缺陷**：正常关闭后重进 **fromlast=false、从头播**（「边看边删」设计使然，关闭即删任务并清空 `addedBtihs` 销账）；异常退出（崩溃）后 **stream-index 残留条目存在**，重启内核未运行 → 产品走 stale 分支销账重加，仍 `cached:false`。计划 §4-G「fromlast 强化」为**未选**项，故从 0 播属设计边界；但发现 **stale 分支 `remove(btih,{deleteFiles:false})` 在 `UseDisk=true` 下会留下无索引孤儿目录**，列为 H3-E 前置约束（默认配置无此数据）。
5. **磁盘水位：默认通道结构性不可观测**。向引擎数据目录 `settings.json` 注入 `BitTorr.UseDisk=true` 后内核读回仍为 `false`。**对照实验定性**（`_scratch/h-series/tools/h2-usedisk-control.js` / `-negative.js`）：负对照仅写 `UseDisk=true` → 引擎静默丢弃（读回 false、文件被重写回 false、无 downloads 目录）；正对照同时写 `TorrentsSavePath=<绝对路径>` → 被接受并真实落盘分片（savePath 累计 **3,178,496 B**，`remove(deleteFiles:true)` 后清零）→ 机制为**引擎要求 `UseDisk` 与 `TorrentsSavePath` 双写**。产品侧 `applyTorrserverDefaults` 只在 `sets.UseDisk === undefined` 时兜底 false，不覆盖已定义值，「产品覆盖」假说与代码语义矛盾；且产品设置白名单不含 `UseDisk`、从不设置 `TorrentsSavePath`，默认配置因此没有落盘通道。实测 store `totalBytes` 恒 0、`diskBtihs` 恒空、dataDir 恒 34,605 B。**LRU/配额在当前默认配置下没有计量对象**；仅以合成探针证实机制语义（见 §2.5）。据此给 H3-E 的设计二选一与可用阈值。
6. **弱网限速：参数链通，但未能证明显式节流**。`DownloadRateLimit=262144` 被 `settingsSet` 接受、prefetch 与播放均正常（206 / 0 停顿）；但 control 与 limited 两组实测吞吐同为 avg 0.156 Mbps（swarm 自身低于上限），**无可分辨差异**。判定「部分可行／未证实」，需高速 swarm 对照复测（§5）。
7. 本批**未发现产品 P1**，无代码修复与新增 vm 用例；`tests/stream-kernel-store.test.js` + `tests/video-reform-c1.test.js` 复跑 **21/21 通过**（证明本批未触碰仓库代码、既有 store 契约未被并发 WIP 破坏）。

---

## 1. 测试方法与口径

- **种子与片源**：沿用 H0 定稿 WebTorrent 官方同内容种子（Blender CC-BY）：Sintel `08ada5a7a6183aae1e09d831df6748d566095a10`（视频 `index=6`）、Big Buck Bunny `dd8255…`（`index=2`）、Tears of Steel `209c8226…`（webm `index=9`）、Cosmos Laundromat `c9e15763…`（`index=5`）。Torznab stub 仅启用 `h1-stub`（`127.0.0.1:41280`）。
- **隔离 QA**：每场景复制 `_scratch/h-series/qa-userdata/` → `runs/<scenario>-<ts>`；Electron 以 `STELLAFLIX_STARTUP_QA_HIDDEN=1` + `STELLAFLIX_STARTUP_QA_USER_DATA=<副本>` + `STELLAFLIX_NO_SINGLE_INSTANCE=1` 启动，全程不读不写 `%APPDATA%` 真实 profile。H1 登记的 qa-userdata 隐私项（mediaToken／音频路径／历史收藏／`library.db` 邮箱等）**本批继续扩散**：`runs/` 现有 **43 份**场景副本，均为真实数据快照且未脱敏；全部位于 `.gitignore` 内、**未提交入库**。验收后由调度侧决定清理或脱敏期限（本批不擅自删除）。
- **GUI 等价路径标注**：起播＝`searchAndPick(同详情页播放钮)` + 真实 `.click()`（含开屏 `#splash.ready` 等待后点击）；**seek/采样/磁盘/限速/清理走桥接或内核直连调试通道**（`torrentPlayback`/`stream.*`/TorrServer 客户端 + 原始 HTTP + 主进程 job host），不冒充 UI 可点。渲染层 UI 未覆盖断点/磁盘场景（无对应入口），沿用 H1 口径登记为遗留。
- **采样与判定**：内核资源/落盘监控每相位 5（warmup）/28（phase1）/7（phaseFf）点，全场景合计 **40 点**（约 10 s 间隔）；播放位置轮询 **385 点**（59／290／36）。停顿＝单次无前进 >3 s（STALL_MS=3000），统计**剔除 seek 后 8 s 抑制窗与相位间非播放时段**；覆盖＝**最远播放位置占比**（实现 `coveredRatio=maxPos/dur`，h2-worker.js:660-670；按采样区间求并集口径约 98.75%，含 302.04→303.04 间隙）；`reachedEnd` 阈值 dur−30 s。内存取主进程 RSS/heapTotal 与内核子进程 RSS（`kernelPid`）；磁盘取 QA 副本 `dataDir/downloads/session/cache/stream` 分项字节。
- **预算**：单次实验最长 `sintel-long` 464,196 ms（spawn 预算 900 s）；单次下行最大 segprobe 129,241,752 B（≪1.5 GiB）；累计新增下行可核算下限 **343,675,133 B ≈ 343.7 MB**（segprobe 129,241,752 + sintel-long 83,427,191 + crash 48,496,503 + relaunch 76,218,231 + diskwater prefetch 4,194,304 + ratelimit 2,097,152 B），含 resume/reenter 两相位未逐字计量的缓冲下载，**未超 500 MB 目标上限**（方向不变）。
- **工具**：`_scratch/h-series/tools/h2-worker.js` + `h2-matrix.js`（矩阵编排：逐场景复制 QA 副本、写 stub 配置、`spawnSync(ELECTRON,[WORKER])`、证据落 `evidence/h2-<scenario>[-<phase>].json`）。所有数字可在证据 JSON 复算。

---

## 2. 逐场景记录

### 2.1 长时稳定性（`sintel-long` + `h2-segprobe.json`）

| 相位 | 时长 | 停顿(>3s) | 覆盖 | 备注 |
|---|---|---|---|---|
| 冷启 | 15,432 ms 首帧（time-pos 0.125） | — | — | playerId `mpv-1-f0135f`，stream URL `…&index=6&play=1` |
| warmup | 61,003 ms | **0** | 0.13 → 60.08 s（ratio 0.0677，5 点） | — |
| phase1 | 300,362 ms | **0** | 2.67 → 302.04 s（ratio 0.3401，28 点） | dlRate max 2.07 / avg 0.22 Mbps |
| phaseFf（speed=8） | 74,405 ms | **0** | 303.04 → 878.08 s，`eof=true` | 7 点 |
| 合并 | 464,196 ms 全程 | **0** | **0.13 → 878.08 = 98.88%**（maxPos 口径；采样区间并集 ≈98.75%），`reachedEnd=true`，385 点 | 尾部 ~10 s **推测**为 eof 自动删除窗口（无直接证据，登记为推测） |

- 分段覆盖探针（独立场景）：**判定 PASS**（口径＝Range 契约 + 范围拼接自洽，不含内容完整性）——`complete=true`、`coverage.ratio=1`、`sumReceivedBytes=129,241,752 == fileSize`、`contiguousAll=true`、124/124 段 ok、elapsed 112,256 ms；`remove.ok=true`；kernel rssMin 60.7 / max 182.9 MB；diskPeak 34,605 B（dataDir 整树基线，含引擎配置）。
- **口径限制**：prefetch 契约不回响应体，分段连续性由 Range 起止与内容长度推断，**无字节级哈希比对**（如实登记，不作「内容零损坏」定性）。
- peer 波动：live 5–25（多为 21–25），total **259–330 仅覆盖 phase1**（warmup 相曾达 397）；ff 相出现 live=5 的低谷但仍无停顿。

### 2.2 资源峰值（同 `sintel-long` 监控，全场景 40 点）

| 指标 | min | max | avg | 首三分位 | 末三分位 | slope/min | 方向翻转 |
|---|---|---|---|---|---|---|---|
| 主进程 RSS (MB) | 159.99 | 162.78 | 161.02 | 160.41 | 161.88 | **+0.307** | 24 |
| 内核 RSS (MB) | 78.8 | 258.0 | 231.44 | 186.14 | 252.31 | +14.845 | 4 |
| dlRate (Mbps) | 0 | 2.07 | 0.22 | 0.58 | 0.08 | −0.132 | 14 |
| loadedSize (B) | 7,651,191 | 83,427,191 | 74,790,365 | 65,689,621 | 75,036,062 | — | 3 |

- 结论：**主进程 RSS 基本持平（全程振幅 2.79 MB）**，不随 7.7 min 播放单调增长；内核 RSS 随「已加载字节」上升（swarm 缓存）；采样序列尾部出现回落（256→231 MB），而**大幅回落到 65.1 MB 发生在 eof 清理之后，仅见于 stdoutTail**（`[kernel:final] … "rssMb":65.1`），采样窗口内无对应读数，如实区分两个口径。
- 落盘：`dataDirBytes` 全程恒 34,605 B（dataDir 整树基线，含引擎自身配置文件 `accs.db`/`config.db`/`settings.json`，非媒体数据），`downloadsBytes=0`、`sessionBytes=0`；storeStats `totalBytes` 恒 0。**默认配置下「多任务累积落盘」无实际对象**（见 §2.5）。
- 终态清理：`tasks=[]`、`storeEntries=[]`、`diskBtihs=[]`、`mpv.players/handles=[]`、`playback.added=[]`、`isOpen=false`。

### 2.3 快进 / 大步长 seek（桥 `player.seek`）

| tag | target | fromPos | afterPos | recoverMs | ok |
|---|---|---|---|---|---|
| plus60 | 60 | 61.083 | 61.208 | **1,221** | true |
| minus60 | 0.5 | 62.208 | 1.708 | **1,219** | true |
| tail_minus30 | 858.064 | 2.708 | 859.083 | **2,830** | true |
| head | 0 | 860.083 | 1.167 | **1,211** | true |

- 缓冲内三跳均 ~1.2 s，**与 H1 ~1.2 s 基线一致**；唯一 2.83 s 的大跳是「从片头附近跨到片尾前 30 s」的远端区域，仍成功恢复且继续推进。无失败样本（§4-G/H3-D 无实测输入，如实说明）。

### 2.4 断点恢复与「边看边删」（`resume-reenter` / `crash-relaunch`）

**正常关闭后重进**（`h2-resume-reenter.json`）：
- firstStart 20,823 ms，`fromlastInUrl=false`，firstPos 0.208；playPhase 50,363 ms **0 停顿**到 49.54 s。
- 关闭后：`tasks=[]`、`storeEntries=[]`、`diskBtihs=[]`、`playback.added=[]`（**销账干净**）。
- 重进 12,909 ms，`fromlastInUrl=false`，firstPos 0.166667，`startedOk=true`；reenterPhase 8.17 → 22.54。
- 语义：关闭即按「边看边删」移除任务（`remove(k,true)`）并清 `addedBtihs`，故重进视为新任务、从 0 播。**符合当前设计**；续播能力取决于计划 §4-G（**未选**），不判缺陷。

**异常退出后重启**（`h2-crash-relaunch-crash.json` / `-relaunch.json`，同一 runDir）：
- crash 相：77,719 ms，`fromlast=false`，lastPos 54.71；`persistedBeforeExit={exists:true, entries=["08ada5…"], residuals=[]}`；内核 streaming，loadedSize **48,496,503 B**；disk 34,605 B。
- relaunch 相：`persistedAtBoot.entries=["08ada5…"]`、`kernelAtBoot.running=false`；重进起播 80,139 ms，`fromlast=false`，lastPos 54.92；`kernelAfterReenter.tasks=[08ada5… streaming loadedSize 76,218,231]`（同 btih 重新接管）；`afterClose.tasks=[]`、`diskBtihs=[]`；`persistedAfterClose.entries=[]`。
- 机制：`ipc-video.js` add handler 中 `cached:true` 仅在「store 有条目 **且** 内核 `streamTaskExists` 仍存活」时成立；重启后内核任务不存在 → 走 stale 分支 `rt.store.remove(btih,{deleteFiles:false})` 后重加，返回 `cached:false`。
- **风险登记（非本配置 P1）**：stale 分支用 `deleteFiles:false`。默认 `UseDisk=false` 时任务目录为空、无数据可孤儿；若未来开放 `UseDisk=true`，该分支会在引擎 save path 留下**无索引孤儿目录**（无条目、不被 LRU 计量/回收）。列为 **H3-E 前置约束**，需真机 UseDisk=true 验证（§5-BLOCKED-1）。

### 2.5 磁盘水位与多任务累积（`h2-diskwater.json` + 隔离机制复现）

**产品侧事实**：
- 向 QA 副本写入 `<runDir>/StellaMedia/stream-kernel/settings.json` 的 `BitTorr.UseDisk=true` **无效（引擎静默丢弃，非产品覆盖）**：内核启动后实测 `engineSettings.UseDisk=false`（同时观察到 `CacheSize=67,108,864`、`ConnectionsLimit=25`、`DisableUpload=true` 被接受）。**对照实验**（`evidence/h2-usedisk-negative.json` / `h2-usedisk-control.json`）：仅写 `UseDisk=true` → 读回 false、文件被重写 false、无 downloads 目录；同时写 `TorrentsSavePath=<绝对路径>` → 接受并落盘分片（savePath 累计 3,178,496 B、remove 后 0、下行 2,097,152 B）。产品 `applyTorrserverDefaults` 仅在 `sets.UseDisk === undefined` 时兜底 false，不覆盖已定义 true，**「产品覆盖」假说与代码语义矛盾**；门槛在引擎双写。
- 4 个任务（bbb/sintel/tos/cosmos）add 全 `ok`、`cached=false`；各 prefetch `206`、receivedBytes=1,048,576；cumulative `peakDataDir=34,605 B`、`peakDownloads=0`、`peakSession=0`、`sumPrefetch=4,194,304 B`。
- `storeStats.count` 1→4 但 **`totalBytes` 恒 0**；`diskBtihs` 恒空。**默认配置下 store/LRU 对真实落盘无作用域**。
- 终态观察（登记不深究）：内核 `list` 仅 3 个 streaming 任务（缺 bbb），而 store 索引仍 4 条——引擎 list 与本地索引口径存在可见差异，供 H3-E 复核。

**机制探针（合成目录，`lruProbe`）**：seed 4 real + A–E（10 MiB×5）= count 9 / 50 MiB。（步骤字段 `evicted` 实为上一步 `setMaxCacheBytes` 返回的**生效后上限**而非淘汰量，本返修已更名为 `maxCacheBytesAfter`；仅工具改名，历史证据保留原字段。）

| 步骤 | 结果 |
|---|---|
| setMaxCacheBytes(25 MiB) | count 6 / **20 MiB**，剩 d4/e5（A/B/C 淘汰，整目录为单位） |
| setMaxCacheBytes(12 MiB)（D/E locked） | **仍 20 MiB**——locked 保护生效，**配额可被超出，不可硬保证** |
| unlock D 后再压 12 MiB | 10 MiB，剩 e5（最旧 unlocked 先淘汰） |
| put F(8 MiB) 后 remove(F,{deleteFiles:false}) 造残留 | `residualCount=0`、total 10 MiB——**残留未建立** |
| setMax 18/15 MiB | 无变化 |

- **对第 4 步的机制澄清（隔离 node 复现，`_scratch` 内已清理）**：`store.put()` 在写入后**立即执行 `evict()`**（stream-store.js:302）。当时 max=12 MiB、E(10 MiB) locked、F(8 MiB) unlocked → evict 把**刚写入的 F 自己删除**，因此残留从未产生（`residualCount=0`、目录消失）。这不是缺陷证据，而是**边界行为**：当上限被 locked 占用而新任务是非锁定条目时，新任务的目录可能被即刻删除。默认 10 GiB 上限下极难触达；若 H3-E 采用小配额必须评估（§6）。
- 残留优先回收本身已由 C1 vm 用例覆盖（`video-reform-c1.test.js` 21/21 通过），本轮合成探针未重复验证。

### 2.6 弱网限速可行性（`h2-ratelimit.json`，最新一轮 5:41）

| 组 | DownloadRateLimit | avg | max | 耗时 | prefetch |
|---|---|---|---|---|---|
| control | 0（未设限） | 0.156 Mbps | 0.400 | 6,818 ms | 206 / 1,048,576 B |
| limited | 262,144 B/s | 0.156 Mbps | 0.425 | 8,559 ms | 206 / 1,048,576 B |

- **参数链通**：`settingsSet({DownloadRateLimit:262144})` 被接受并在内核生效；起播/UI 正常（`uiLimited` 3,029 ms、0 停顿）。
- **未证明显式节流**：两组吞吐不可分辨（swarm 自身速率低于 256 KiB/s 上限），**不得声称已验证限速生效**。
- cleanup 全空；elapsed 71,305 ms。

---

## 3. 缺陷与修复

**产品缺陷：本批无 P1、无 P2。** 因此无仓库代码改动、无新增 `tests/` 用例。

**工具修复 3 处（仅 `_scratch/h-series/tools/`，不入库）**：
1. `searchAndClick(query, marker)` 增加 `if (!marker) marker = query;` 缺省回落——crash/relaunch 相位只传片名，原实现使 `waitRows` 内 `marker.toLowerCase()` 抛 `TypeError`（栈：h2-worker.js:326 ← 371 ← 938 ← 926）。
2. 三处漏 `await`：`persistedIndexInfo()` 为 async，原 `JSON.stringify` 得到 `{}`，导致 persist 字段全空（行 930/957/972）。修复后 `node --check` SYNTAX_OK，重跑拿到真实 `entries/residuals`。
3. `lruProbe` 步骤字段语义更正：`evicted` → `maxCacheBytesAfter`（`setMaxCacheBytes` 返回的是生效后的上限而非淘汰量，原字段名误导；仅工具改名，历史证据保留原字段）。

**沿自 H1 的机制边界复现 1 条**：segprobe 清理挂起——`client.remove(deleteFiles:true)` / `kernel.stop` 后残留 `stellaflix-job-host-*.ps1` 拖住 node 进程；**建议给 remove/stop 加超时**，否则单次实验可能悬挂（登记为复测/基建项）。

**边界行为登记（非缺陷）**：`put()` 内置即时 `evict()` 可删除刚写入的唯一 unlocked 条目（§2.5）；locked 存在时配额不可硬保证；stale 分支 `deleteFiles:false` 的孤儿目录风险（§2.4）。

---

## 4. 回归与并发 WIP 说明

- 本批**未改任何仓库产品文件**，仅读产品代码核对机制；`git status` 中的大量 WIP（`desktop/ipc-video.js`、`main.js`、`preload-video.js`、`public/js/index-loader.js`、`public/video/*` 等）**全部未触碰、未带入提交**。
- 复跑相关契约测确认既有 store 行为未被并发 WIP 破坏：`node --test tests/stream-kernel-store.test.js tests/video-reform-c1.test.js` → **21/21 通过**（含 locked 保护、残留优先回收、上限降档即时生效等本批引用结论对应的用例）。
- 未执行全量 `npm test`：本批无产品代码改动，且全量受并发会话 index-loader 钉桩影响（H1 已登记 380/382 同类基线），不重复取证。

---

## 5. BLOCKED 与真机复测清单

1. **UseDisk=true 下的真实配额与孤儿目录**（BLOCKED）：根因已定位为**引擎要求 `UseDisk`+`TorrentsSavePath` 双写**（§2.5 对照实验）；产品设置白名单不含 `UseDisk`、也从不设置 `TorrentsSavePath`，默认配置没有启用通道，故本批无法构造真实落盘→LRU→释放观测（改用内核直连对照实验取机制证据）。需产品改造开放通道后真机验证：多任务落盘峰值、`maxCacheBytes` 淘汰、stale 分支 `deleteFiles:false` 是否留无索引目录、引擎 save path 与 store 目录关系统一。
2. **弱网限速未证实**（BLOCKED）：需人为高速 swarm 或本地限流对照，才能区分「参数未生效」与「swarm 低于上限」。
3. **启动导航 −3 竞态**（复测）：`sintel-long` 首跑出现 3.5 s 导航 −3，复用启动窗口后偶发；原样重跑成功。必要时给 matrix 增加启动重试。
4. **渲染层 UI 未覆盖**：断点/磁盘/限速均走桥接与内核直连；UI 无对应入口（沿用 H1 口径），终机 UI 复验待 H4。
5. **分段内容完整性**：无字节级哈希（prefetch 不回响应体），仅 Range 连续性证据；如需强证据可在真机用 TorrServer `/stream` 全量拉取做一次 SHA256（会显著增加下行，需单列预算）。
6. **diskwater 终态索引/引擎差异**（观察）：内核 list 3 任务 vs store 4 条目，未深究。
7. **residual 合成探针失效**：已由隔离 repro 澄清（§2.5），residual 回收语义有 C1 vm 用例保障。

---

## 6. 对 H3-C / H3-D / H3-E 的建议与可用阈值

**H3-C 预热启用**：本批未发现「必须预热才能起播」的证据——冷启 15.4 s、首帧 time-pos 0.125 s，prefetch 后 300 s 相位 0 停顿；peer/带宽波动大（dlRate 0–2.07 Mbps）是主要抖动源，属 swarm 侧而非预热可解。**建议**：维持现有 prefetch 链（已足够），无需新增预热逻辑；若做，收益需在更弱 swarm 上量化。

**H3-D 自动换源自愈**：本批**未提供直接实测输入**（无失败/换源样本）；可引用的邻近证据是四次 seek 全部恢复（1.21–2.83 s）且无失败。**建议**：H3-D 需自行构造失败样本（杀流、断种、坏片）取证，本批不给阈值。

**H3-E 存储上限与清理（本批核心产出）**：
- 现状：默认 `UseDisk=false` ⇒ **store 计量恒 0、LRU 无作用对象**；引擎会丢弃「只写 `UseDisk`」的注入，产品白名单又不含 `UseDisk`、不设置 `TorrentsSavePath`，**当前没有任何可用落盘开关**。任何「存储上限」若建立在 store 目录上，对用户不可见也不生效。
- 设计二选一（必须先定，再谈阈值）：①开放落盘通道（**`UseDisk` 与引擎 `TorrentsSavePath` 必须同时下发**，单写会被引擎丢弃），并把引擎保存目录纳入统一字节计量（目录布局、stale 清理口径随之调整）；②明确「上限只作用于 store 目录」，并接受默认配置下形同虚设（需文档与 UI 明示）。
- 可用阈值/机制参数（实测）：LRU 以**整目录**为单位、locked 跳过、按 `(lastPlayedAt||addedAt)` 最旧淘汰；**locked 存在时上限不可硬保证**（2×10 MiB locked 在 12 MiB 上限下仍占 20 MiB）；`setMaxCacheBytes` 立即触发一次淘汰；`put()` 内置即时淘汰，**小配额下可能删除刚写入的 unlocked 新任务**。
- **不建议**基于本批给出具体 GiB 默认值：缺乏真实落盘分布样本。建议 H3-E 先落①的观测通道，再以「最大单任务体积 × 并发任务数 + 安全余量」方法测定默认值与「最旧清理」触发线（当前默认 10 GiB、无清理触发记录）。
- 若坚持小配额：必须同时处理 stale 分支 `deleteFiles:false` 的孤儿目录，并在 `put` 前做「新条目不被即刻淘汰」的守卫。

---

## 7. 证据索引（均在 `_scratch/h-series/`，gitignore 命中、不入库）

| 文件 | 场景 | 关键值 |
|---|---|---|
| `evidence/h2-sintel-long.json` | 长时+资源+seek | 覆盖 98.88%、0 停顿、冷启 15,432 ms、seek 1221/1219/2830/1211 ms、mainRss slope +0.307 MB/min、diskPeak 34,605 B |
| `evidence/h2-segprobe.json` | 分段覆盖 | 判定 PASS（Range 契约＋拼接自洽，无字节级哈希）、ratio 1、Σ==fileSize、124/124、contiguousAll=true |
| `evidence/h2-resume-reenter.json` | 关闭重进 | 关闭后 tasks/store/diskBtihs/added 全空；重进 fromlast=false firstPos 0.1667 |
| `evidence/h2-crash-relaunch-crash.json` / `-relaunch.json` | 崩溃重启 | persisted entries=["08ada5…"]；stale 销账重加 cached=false；关闭后索引清空 |
| `evidence/h2-diskwater.json` | 磁盘水位 | UseDisk=false（单写被引擎丢弃，对照见 §2.5）；count 1→4、totalBytes 恒 0；LRU 12MiB 上限下 20MiB locked 保持 |
| `evidence/h2-usedisk-control.json` / `h2-usedisk-negative.json` | UseDisk 双写对照 | 负：仅写 UseDisk → 读回 false／无 downloads；正：＋TorrentsSavePath → 接受，savePath 3,178,496 B、remove 后 0、下行 2,097,152 B |
| `evidence/h2-ratelimit.json` | 弱网限速 | 参数链通（262144）；control/limited 均 0.156 Mbps，未证实 |
| `tools/h2-worker.js` / `h2-matrix.js` | 工具 | 工具修复 3 处 + 沿自 H1 的机制边界复现 1 条（§3） |
| `runs/{sintel-long,ratelimit,resume-reenter,crash-relaunch,diskwater}-<ts>/` | 隔离 QA 副本 | Electron/内核 stdout、`torznab-indexers.json` 快照 |

控制台留档：`_scratch/h-series/evidence/*.out`（`h2-matrix-*.out`/`h2-matrix.log`/`h2-matrix-result.json`）。

---

## 8. 提交清单

- 本批交付物：本 findings 文档 + 计划状态表 H2 行回填。初版提交 `15a817a`；**评审返修在本提交之上另起新提交**（不 amend），同样显式路径 `git add -- docs/superpowers/plans/2026-12-22-bt-full-playback-h2-findings.md docs/superpowers/plans/2026-12-22-bt-full-playback-plan.md`。
- 无仓库代码改动（无 P1/P2）；评审返修仅改两份文档 + `_scratch` 工具字段更名（`evicted` → `maxCacheBytesAfter`，不入库）。测试基建改动全部位于 `_scratch`（gitignore，不提交）。
- 全任务期间未 amend、未 push、未 stash/reset；并发 WIP 一律未带入。
