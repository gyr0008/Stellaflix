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

对照有效性：H2 同口径冷启动基线为 BBB 14.3 s、Sintel 16.5 s，本批「无预热」中位数 15.2 s / 14.0 s，量级一致，说明对照有效。

预取实际行为（内核侧逐次记录，12 次运行）：

- 每次点击固定先有 R2-2 既有预热一次（`recv=256 KiB`，两种模式都有）。
- 有界预热分片在 addMagnet 返回后才发起，时刻为点击后 **+8.0 ～ +11.5 s**；而首帧出现在 +14 ～ +20 s，**可用预热窗口只有 3 ～ 6 s**。
- 单片 1 MiB 串行：成功片（Sintel 3 次中共 5 片）落地 1 MiB；失败片（BBB 2/3 次首片即失败、Sintel 第 2 片两次失败）按设计立即中止后续分片。
- 因分片串行，后续片在前一片结束后才发出，片间间隙 4 ～ 20 s，等不到播完就已过首帧。

**判断：真实 swarm 上「有界预热」对点击→首帧没有正收益，中位反而更慢；它确实多缓冲了字节（+44%/+121%），但带宽与 swarm 吞吐是瓶颈，额外的 Range 请求与播放抢带宽。与 H2「维持现状」的倾向一致——本批把能力做成默认关闭的可选项，不改变默认体验。**

流量口径：QA 有意压缩限额为头 4 MiB + 尾 1 MiB（生产默认为头 24 MiB / 上限 96 MiB / 尾 2 MiB），以守住新增下行 ≤50 MB 的预算；生产默认下预热量更大，但「预热窗口 < 首帧时间」这一结构性结论不变（见 §3）。

---

## 2. 设计：preload 意图透传链路

链路：渲染层 `torrent-playback.js` → `desktop/preload-video.js`（contextBridge 白名单）→ IPC `stellaflix-video:stream-prefetch` / `stellaflix-video:stream-url` → `desktop/ipc-video.js` → `desktop/stream-kernel/torrserver-client.js` 的 `prefetch(taskId,{fileIndex,start,maxBytes,timeoutMs})` / `streamUrl(...,{preload})`。

- **新增纯函数模块** `desktop/stream-kernel/preload-plan.js`：分片计划（头段 clamp(size/30, minHead, maxHead) + 尾段 tailBytes）、开关键 `stellaflix-sfv-preload-best-v1`（默认关）、限额键 `stellaflix-sfv-preload-limits-v1`、`selectUnwatchedEntries` 严格口径选择器。渲染层 `torrent-playback.js` 内维护**逐项一致的镜像**（契约测跨模块 deep-equal 钉死）。
- **`getUrl` 透传**：仅当 `preload === true` 才在 URL 参数里带 `preload` 键；缺省时 options 形状保持 `{fromlast:false}` 不变（既有 44 条 ipc/白名单契约测全部继续通过）。注意该标志在内核侧是**引擎级整文件 preload、下行不可限**，产品路径默认不用。
- **`prefetch` 新通道**：沿用 `handle()` 包装的 sender 信任校验与 `{ok,data}/{ok,error}` 信封，错误码走 `normalizeStreamError` 固定串（`INVALID_MAGNET` / `TASK_NOT_FOUND` / `NOT_AVAILABLE`）；`start/maxBytes/timeoutMs` 主进程二次归一（单片下限 1 MiB、上限夹到 `MAX_PREFETCH_BYTES`，timeout 上限 60 s）。
- **渲染层执行体** `kickBoundedPrefetch`：fire-and-forget、按分片顺序串行、`seq` 代次守卫（换源/关闭即停）、任一片失败即放弃剩余，不重试不并发，带宽始终让给正常播放。

## 3. 设计：「未观看任务」回收策略

触发时机分四条链，前三条为既有能力、本批只补第四条超时链：

| 触发 | 归属 | 动作 |
| --- | --- | --- |
| eof / 用户关闭 / 换源 | 渲染层 C3 记账（`addedBtihs` / `reclaimBtihs` / `forgetBtihs`）+ 播控条 | 逐条 `remove(deleteFiles=true)` |
| 退出应用 | G3 `shutdownStreamRuntime` | 全量 `remove(deleteFiles=true)` |
| 超时（本批新增） | `ipc-video.add` 成功后 `maybeSweepUnwatched(rt)`（≥60 s 节流） | 清扫「从未起播」历史残留 |

超时链严格口径（`selectUnwatchedEntries`）：仅 `btih` 与 `taskId` 齐全、`locked !== true`、不在 `inPlayBtihs` 集合、`lastPlayedAt` 为空/0（即从未起播）、`addedAt` 起算闲置 ≥ 阈值（默认 10 min）的条目。**看过的任务一律不进该链**（由上面三条既有链负责），在播任务受 `locked` 与 `inPlayBtihs` **双闸**保护，绝不误删。内核不可用时只清本地索引（幂等，不谎报已删引擎任务）；引擎删除失败则保留条目待下一轮重试。

## 4. 异常路径实测观察

- 预取首片失败（TorrServer 对该文件/分片直接返回失败）：按设计静默中止后续分片，不影响起播——BBB 3 次中 2 次如此，起播与清理均正常。
- 关闭后内核清空：12 次运行全部 `kernelEmpty=true`、磁盘无残留（含 on 模式），说明预热引入的额外字节随任务删除一并清走。
- 分片请求在途时关闭：在途 `prefetch` promise 不阻塞关闭链（`close-wait` ≤ 60 s 内任务清空）。
- 未复现项：seek 恢复（H2 约 1.2 s）不受本批影响；引擎级 `preload=1` 仍未启用。

## 5. 测试与自检

- 新增 `tests/h3c-preload-cleanup.test.js` 10 例：url preload 透传与缺省形状、prefetch 通道注册与伪造 sender 拒绝、prefetch happy/边界/未知任务、清理矩阵（闲置/locked/在播/看过/新鲜五类种子）、内核不可用幂等清索引、删除失败保留、纯选择器口径、渲染层镜像与 desktop 模块跨模块 deep-equal、分片不变式（≤1 MiB、段内连续、总字节 = 头尾预算）、静态源码对齐。
- 回归：`stream-kernel-ipc` + `b5-torrent-playback` 44 例、`stream-kernel-b3-torrserver` / `b5` / `torrserver-client` / `huilian-player-bar-stream` 37 例，全绿；合计本批相关 91 例既有 + 10 例新增全部通过。
- QA 基建两处修正（均在 `_scratch/h-series/`，非产品代码）：① 影视模块默认加载 gitignore 的 bundle 产物，实测前必须 `node scripts/bundle-video-scripts.js` 重建（矩阵已加预检，产物不含 `kickBoundedPrefetch` 直接阻断）；② contextBridge 暴露对象是只读代理，页面侧包裹 `stream.prefetch` 静默失效，改用主进程内核侧高频轮询包裹 `rt.kernel.client.prefetch` 记录。

## 6. 遗留与后续建议

1. **默认关闭即最终形态**：开关默认关，本批未改变默认体验；是否启用交由后续按真机数据再议。
2. 设置面板尚未暴露 preload 开关/限额 UI，目前只有 localStorage 键（`stellaflix-sfv-preload-best-v1` / `-limits-v1`）。
3. 引擎级 `preload=1` 依旧刻意不启用（下行不可限）；`getUrl` 已具备透传能力，若未来要用作「无损整文件预拉」，需要独立的下载预算与计量。
4. 串行分片在真实 swarm 上片间间隙可达 4～20 s；若日后重启该特性，优先考虑「首片成功后即停」或按播放速率自适应，而不是跑满头尾预算。
5. 发版前需 `npm run bundle`（video bundle 为 gitignore 产物）；本批实测已重建，仓库外未提交。
6. 真机复测建议：P2P 出口条件更好的机器上复测同一矩阵，验证「预热窗口 < 首帧时间」是否为带宽结构所致，而非本地 swarm 特性。
