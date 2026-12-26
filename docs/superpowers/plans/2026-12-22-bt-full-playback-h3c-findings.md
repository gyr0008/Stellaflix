# H3-C「启用预热」结果与遗留（2026-12-26）

对应计划：`docs/superpowers/plans/2026-12-22-bt-full-playback-plan.md` §3-H3-C / §4-C。
基线提交：`0f6e27d`（H2 已收口）。本批交付：preload 意图透传链路 + 「未观看任务」超时回收 + 契约测 + 隔离对照实测。

---

## 1. 结论（量化，先给数字）

隔离对照实测：本地 Torznab stub + Blender CC-BY 官方种子，独立 QA userdata 副本，每格 3 次，取中位数。
口径：点击候选行 → mpv 首帧（`duration>0` 且 `time-pos>0`），主进程直读 mpv 属性。

| 片源 | 无预热中位数 | 有预热中位数 | 差值（有 − 无） | 首帧时内核已缓冲（有 vs 无，中位数） |
| --- | --- | --- | --- | --- |
| Big Buck Bunny (263.6 MiB) | 15174 ms | 17044 ms | **+1870 ms（更慢）** | 966656 B vs 671744 B（+44%） |
| Sintel (123.3 MiB) | 13961 ms | 19890 ms | **+5929 ms（更慢）** | 2604919 B vs 1179511 B（+121%） |

单次明细（ms）：BBB 无预热 15174 / 23946 / 14220，有预热 17044 / 18319 / 14639；Sintel 无预热 13471 / 17135 / 13961，有预热 19890 / 13986 / 31666（含一次网络抖动离群）。

对照有效性：H1 实测同口径冷启动基线（计划 §7）为 BBB 14.3 s、ToS 12.3 s、Cosmos 20.0 s、Sintel 16.5 s；本批「无预热」中位数 BBB 15.2 s / Sintel 14.0 s，与 H1 对应片源量级一致（BBB 略慢、Sintel 略快），说明对照有效。

预取实际行为（内核侧逐次记录，12 次运行）：

- 每次点击固定先有 R2-2 既有预热一次（`recv=256 KiB`，两种模式都有）。
- 有界预热分片在 addMagnet 返回后才发起，时刻为点击后 **+7.99 ～ +11.28 s**（内核记录 `firstBoundedAfterClickMs`：BBB 9,287 / 9,512 / 11,283，Sintel 9,970 / 9,477 / 7,987）；首帧时刻跨 **+13.99 ～ +31.67 s**，单次可用预热窗口 **3.36 ～ 23.68 s**——即便窗口最大的样本（Sintel +23.68 s）也只成功落地 2 片，片间间隙吃掉了窗口。
- 单片 1 MiB 串行：成功片以 `okBounded` 计 **共 4 片**（Sintel 三次 1+1+2，均完整落地 1 MiB）；BBB 3 次首片全部失败，Sintel 3 次中两次第 2 片失败、一次第 3 片失败，任一片失败即按设计中止剩余分片（内核记录对失败请求回写 `ok:false`）。
- 因分片串行，后续片在前一片结束后才发出，片间间隙 3.1 ～ 20.4 s（相邻请求 `afterClickMs` 差值）。

**判断（n=3/格，共 12 次运行；中位数与最小值两口径方向一致：BBB +1,870 ms / Sintel +5,929 ms）：真实 swarm 上「有界预热」对点击→首帧没有正收益，反而更慢；它确实多缓冲了字节（+44%/+121%），但带宽与 swarm 吞吐是瓶颈，额外的 Range 请求与播放抢带宽。与 H2「维持现状」的倾向一致——本批把能力做成默认关闭的可选项，不改变默认体验。**

稳健性披露：① 样本有限（每格仅 3 次），且两组单次区间互相交叠——Sintel 最快有预热 13,986 ms 落在无预热三次区间 [13,471, 17,135] 内（仅快于其中一次的 17,135），BBB 最快有预热 14,639 ms 也落在无预热区间 [14,220, 23,946] 内（快于 15,174 / 23,946 两次），故只作方向性结论、不作确定性外推；② 矩阵日志共 9 个 SUMMARY 批次，前 8 批为 runsPerCell=1 的单跑探索批次、整批丢弃（其中 #1/#2/#4/#7 的 Sintel 差值为负：−380 / −4,923 / −1,095 / −3,268 ms；#3 四格全 null/BLOCKED），仅 #9（n=3）计入本节结论。

流量口径：QA 有意压缩限额为头 4 MiB + 尾 1 MiB（生产默认为头 24 MiB / 上限 96 MiB / 尾 2 MiB），以守住本批新增下行预算。**返修前该限额只写进 localStorage、未接线到渲染层 `buildPrefetchChunks`（评审 P1-1），矩阵实测实际走默认计划（Sintel 26 片）；返修后已复测证实接线生效**：Sintel-on ×3，`chunksLenWired=5`、`limitsWired={"minHeadBytes":4194304,"maxHeadBytes":4194304,"tailBytes":1048576}`，每轮有界请求 2 MiB、成功落地 1 MiB，三轮合计请求 6 MiB / 接收 3 MiB（另有一次第 2 片 UNKNOWN 失败按设计中止）。生产默认下预热量更大，但「串行分片等不到首帧」这一结构性结论不变（见 §3）。

---

## 2. 设计：preload 意图透传链路

链路：渲染层 `torrent-playback.js` → `desktop/preload-video.js`（contextBridge 白名单）→ IPC `stellaflix-video:stream-prefetch` / `stellaflix-video:stream-url` → `desktop/ipc-video.js` → `desktop/stream-kernel/torrserver-client.js` 的 `prefetch(taskId,{fileIndex,start,maxBytes,timeoutMs})` / `streamUrl(...,{preload})`。

- **新增纯函数模块** `desktop/stream-kernel/preload-plan.js`：分片计划（头段 clamp(size/30, minHead, maxHead) + 尾段 tailBytes）、开关键 `stellaflix-sfv-preload-best-v1`（默认关）、限额键 `stellaflix-sfv-preload-limits-v1`、`selectUnwatchedEntries` 严格口径选择器。渲染层 `torrent-playback.js` 内维护**逐项一致的镜像**（契约测跨模块 deep-equal 钉死）。
- **`getUrl` 透传**：仅当 `preload === true` 才在 URL 参数里带 `preload` 键；缺省时 options 形状保持 `{fromlast:false}` 不变（既有 44 条 ipc/白名单契约测全部继续通过）。注意该标志在内核侧是**引擎级整文件 preload、下行不可限**，产品路径默认不用。
- **`prefetch` 新通道**：沿用 `handle()` 包装的 sender 信任校验与 `{ok,data}/{ok,error}` 信封，错误码走 `normalizeStreamError` 固定串（`INVALID_MAGNET` / `TASK_NOT_FOUND` / `NOT_AVAILABLE`）；`start/maxBytes/timeoutMs` 主进程二次归一（单片下限 1 MiB、上限夹到 `MAX_PREFETCH_BYTES`，timeout 上限 60 s）。
- **渲染层执行体** `kickBoundedPrefetch`：fire-and-forget、按分片顺序串行、`seq` 代次守卫（换源/关闭即停）、任一片失败即放弃剩余，不重试不并发，带宽始终让给正常播放。

## 3. 设计：「未观看任务」回收策略

触发时机如下，前两条为既有能力、本批只补超时链：

| 触发 | 归属 | 动作 |
| --- | --- | --- |
| eof / 用户关闭 / 换源 | 渲染层 C3 记账（`addedBtihs` / `reclaimBtihs` / `forgetBtihs`）+ 播控条 | 逐条 `remove(deleteFiles=true)` |
| 退出应用 | G3 `shutdownStreamRuntime` | 全量 `remove(deleteFiles=true)` |
| 超时（本批新增） | `ipc-video.add` 成功后 `maybeSweepUnwatched(rt)`（≥60 s 节流） | 清扫「从未起播」历史残留 |

超时链严格口径（`selectUnwatchedEntries`，评审 P1-2 返修后）：仅 `btih` 与 `taskId` 齐全、不在 `_inPlayBtihs`（主进程在 url 成功时登记的真实在播集合）、`lastPlayedAt` 为空/0（即从未起播）、`addedAt` 起算闲置 ≥ 阈值（默认 10 min）的条目。**看过的任务一律不进该链**（由上面三条既有链负责）。`locked` 不再作一票否决：add/cached 路径会 `setLocked(btih,true)` 且全仓无 `setLocked(false)`，若 locked 仍是一票否决，「正常加入且从未起播」的残留将永远不被超时链回收；因此选择器放行 `locked && lastPlayedAt==0 && 非在播 && idle≥阈值`，真实在播保护改由 **`_inPlayBtihs` + `lastPlayedAt>0`** 承担（任一命中即跳过）。内核不可用时只清本地索引（幂等，不谎报已删引擎任务）；引擎删除失败则保留条目待下一轮重试。

与计划 §4-C 清单的差异及原因：eof / 用户关闭 / 换源沿用 C3/G3 既有链，本批未改动；退出应用 G3 全量清理同样不受 locked/在播影响。本批新增的超时链**只在 `add` 成功后触发**并受 ≥60 s 节流约束（契约测钉死），它是既有清理链之外的补充触发点，而非独立第四条清理链。

## 4. 异常路径实测观察

- 预取首片失败（TorrServer 对该文件/分片直接返回失败）：按设计静默中止后续分片，不影响起播——BBB 3 次全部如此，起播与清理均正常。
- 关闭后内核清空：12 次运行全部 `kernelEmpty=true`、磁盘无残留（含 on 模式），说明预热引入的额外字节随任务删除一并清走。
- 分片请求在途时关闭：在途 `prefetch` promise 不阻塞关闭链（`close-wait` ≤ 60 s 内任务清空）。
- 未复现项：seek 恢复（H2 约 1.2 s）不受本批影响；引擎级 `preload=1` 仍未启用。

## 5. 测试与自检

- 新增 `tests/h3c-preload-cleanup.test.js` **16 例**（初版 10 例 + 评审返修 6 例）：url preload 透传与缺省形状、prefetch 通道注册与伪造 sender 拒绝、prefetch happy/边界/未知任务、清理矩阵（闲置/locked/在播/看过/新鲜五类种子）、内核不可用幂等清索引、删除失败保留、纯选择器口径、渲染层镜像与 desktop 模块跨模块 deep-equal、分片不变式（≤1 MiB、段内连续、总字节 = 头尾预算）、静态源码对齐；返修新增：P1-2 选择器放行「locked + 从未起播 + 非在播 + 闲置超阈值」→回收 / 同条件在播→不回收两用例、主进程在播登记（url 成功即登记、delete 即清除）、add 路径 ≥60 s 节流、`readPreloadLimits` 与主进程 `readLimits` 对 8 种 storage 逐项 deep-equal、压缩限额下 Sintel 26 片→5 片、32 MiB 总量帽双侧一致、`buildPrefetchChunks(fileSize, readPreloadLimits())` 静态接线正则。
- 回归：全量 `node --test tests/` 381 PASS / 2 FAIL，唯一两处失败为共享工作区并发「风格探测批」未提交改动导致的 modulePaths 计数断言（实测 135 vs 期望 134，`bundle-modules.test.js` 与 `platform-login-removal.test.js` 同源），与本批无关；本批相关定向组 `stream-kernel-ipc`+`b5-torrent-playback` 44 例、`stream-kernel-b3*`/`torrserver-client`/`huilian-player-bar-stream` 37 例均 PASS。
- A 项复测（Sintel-on ×3，见 §1 流量口径）：接线前默认计划 26 片 → 接线后 5 片，限额键被真实读取并生效。
- QA 基建修正（均在 `_scratch/h-series/`，非产品代码）：① 影视模块默认加载 gitignore 的 bundle 产物，实测前必须 `node scripts/bundle-video-scripts.js` 重建（矩阵/复测已加预检，产物不含 `kickBoundedPrefetch`/`readPreloadLimits` 直接阻断）；② contextBridge 暴露对象是只读代理，页面侧包裹 `stream.prefetch` 静默失效，改用主进程内核侧高频轮询包裹 `rt.kernel.client.prefetch` 记录；③ 复测单独使用 `evidence-retest/` 与独立端口（41282/34113），不污染原矩阵证据。

## 6. 遗留与后续建议

1. **默认关闭即最终形态**：开关默认关，本批未改变默认体验；是否启用交由后续按真机数据再议。
2. 设置面板尚未暴露 preload 开关/限额 UI，目前只有 localStorage 键（`stellaflix-sfv-preload-best-v1` / `-limits-v1`）。
3. 引擎级 `preload=1` 依旧刻意不启用（下行不可限）；`getUrl` 已具备透传能力，若未来要用作「无损整文件预拉」，需要独立的下载预算与计量。
4. 串行分片在真实 swarm 上片间间隙实测 3.1～20.4 s；若日后重启该特性，优先考虑「首片成功后即停」或按播放速率自适应，而不是跑满头尾预算。
5. **单次点击总量硬上限（评审 P2 返修）**：新增 `MAX_PREFETCH_TOTAL_BYTES = 32 MiB`（`preload-plan.js` 与渲染层镜像同值），超限先削尾段、再削头段。依据：原理论最大为 head clamp 上限 96 MiB + 尾 2 MiB ≈ 98 MiB，而默认计划仅 26 MiB；32 MiB 给自定义限额留约 23% 余量，同时把单次点击钉在「一部短片首尾」量级。默认计划数值不变；两侧常量由契约测 deep-equal 钉死。
6. 发版前需 `npm run bundle`（video bundle 为 gitignore 产物）；本批实测已重建，仓库外未提交。
7. 真机复测建议：P2P 出口条件更好的机器上复测同一矩阵，验证「串行分片等不到首帧」是否为带宽结构所致，而非本地 swarm 特性。

## 7. 证据索引与复算口径

- `_scratch/h-series/evidence/h3c-matrix.log`：矩阵原始日志，含全部 **9 个 SUMMARY 批次**（#1–#8 为 runsPerCell=1 单跑探索批次、整批丢弃；#9 为唯一计入结论的 n=3 批次）。
- `_scratch/h-series/evidence/h3c-run-<tag>.json` ×12：逐轮完整证据。§1 的时刻（`kernelPrefetch.firstBoundedAfterClickMs`）、成功片（`kernelPrefetch.okBounded`）、请求/接收字节、首帧缓冲（`finalMp`/`kernel_at-first-frame`）均可由此复算；每轮另有页面侧 `prefetch` 字段，因 contextBridge 只读代理包裹失效而恒为 0，**不具口径效力，一律以内核侧 `kernelPrefetch` 为准**。
- `_scratch/h-series/evidence/h3c-matrix-result.json`：聚合结果，仅保留最后一批（#9）；被丢弃批次的数字只能从 log 的 SUMMARY 原文回查。
- `_scratch/h-series/evidence-retest/h3c-retest-result.json` + `h3c-retest-run-<tag>.json`：A 项返修后的压缩限额复测（Sintel-on ×3，端口 41282/34113），用于证明 `chunksLenWired=5` 与限额键读取生效。
