# 视频功能深度改革 · 联合执行计划（方向 A + 方向 B）

- 日期：2026-12-06
- 调度模式：长城式——按 Batch 顺序为每批开独立对话执行；每批最后开一次双子代理 reviewer；P1/P2 返修闭环；逐 hunk 显式路径提交；保留无关 WIP；全量测试只增不减。
- 上游设计：`docs/superpowers/specs/2026-12-06-hd-source-quality-framework-spike.md`（A）、`docs/superpowers/specs/2026-12-06-bt-streaming-kernel-spike.md`（B）。
- 环境偏差说明：沙箱禁用 `paw` CLI，「独立项目对话」以子代理串行派发实现；Batch 子代理不得再开子代理，reviewer 一对由调度侧在每批后补开。

## 已定决策（2026-12-06）

- 形态：spike；两线并行推进（A 线与 B 线各自串行，线间并行）。
- 授权源（emby/jellyfin/alist/aliyun/webdav 接线）：**defer**，质量体系稳定后再议。
- ffprobe 实测结果：**仅展示与手动排序参考，不参与自动选源**。
- ffprobe 来源：**随包携带精简二进制（ffmpeg-static 类官方构建 + SHA256 校验）+ 用户可覆盖路径**；缺文件时明确报错，不静默降级。
  - **defer 登记**：「随包携带 + SHA256 校验」的打包落地未在 A2 交付（A2 只交付路径解析、显式报错与 probeFast 快探）；承接批次建议 A3 或独立打包小批（对齐 B4 打包节奏）。
- BT 内核：rqbit sidecar，qBt 兜底；BT v2/hybrid 路由 qBt；不做种（任务级语义，见 B 系列注释）。
- 灰度：`mode=off/gray/on`，**默认 off**。

## Batch 序列

### A 线（质量体系）

| Batch | 内容 | 状态 |
|---|---|---|
| A1 | `public/video/quality/quality-core.js` 纯函数 + 单测 | ✅ 完成（39bdf64 + 返修 24db240，16 例） |
| A2 | ffprobe 探测服务：`desktop/quality/probe-service.js`（缓存/TTL/并发复用/日志净化）+ ffprobe 路径解析与二进制携带方案 + 收口 `probeFast` gap；单测 | ✅ 完成（ed1ff39 + 返修提交，20 例）；二进制携带/校验打包 **defer→A3** |
| A3 | 渲染接入：IPC/preload 桥接（sender 校验、白名单）+ `public/video/quality/probe-client.js`（会话队列/退避/缓存读）+ 候选 enrich（stale 守卫）；单测 | ✅ 完成（017561c + 返修 3309831，35 例） |
| A4 | 面板与筛选：片源选择器「实测」徽章、最低清晰度过滤、来源站筛选（仅展示，不改自动选源）；单测 | ✅ 完成（df0f37b + 返修 41b51a3，32 例） |
| A5 | 词表并轨：`search-filter-core` 与 qualityCore 统一，两侧同修「第N集」类误判，保留旧夹具回归护栏；单测 | ✅ 完成（5e3cd44，14 例；无 P1/P2 直接收口） |
| A6 | 源注册表 `source-registry.js`（投影聚合/启用禁用/优先级/localStorage）+ IMDb 存在性维度；单测 | ✅ 完成（1806f30 + 返修 69a223c，17 例） |

### B 线（BT 流式内核）

| Batch | 内容 | 状态 |
|---|---|---|
| B1 | `desktop/stream-kernel/`（rqbit 托管 + 客户端 + btih）+ 单测 | ✅ 完成（9723ef7 + 返修 0ddfc24，38 例） |
| B2 | 最小可播闭环：IPC/preload 桥接（stream-kernel 操作，sender 校验）+ `stream-store`（btih 索引/LRU/目录布局）+ huilian-player-bar 用 `streamUrl` 起播 + mpv streaming profile（缓存预读/stall 超时/回落 qBt）；单测；真机公网 swarm 复测（阻断则如实登记） | ✅ 完成（ec409f6 + 返修提交，新增约 60 例；真机公网 add→metadata→Range 206 PASS，本机无 mpv 未起播。注：该 PASS 取自 2026-12-06 日间某一网络窗口，此后日内网络策略变化使 UDP/DHT 与 BT peer TCP 出口受限，B5 同日复测已转为 BLOCKED；两项结论不矛盾，复测须记录当时网络条件） |
| B3 | 灰度与设置：`mode=off/gray/on` 生效、设置 UI、失败回落与诊断面板、不做种契约落实（播毕/删除调用 remove） | ✅ 完成（186d2fd + 返修 a61c47b，25 例） |
| B4 | 打包分发：rqbit.exe 进 `extraResources`、未签名 exe 的 SmartScreen/杀软评估、体积与 Apache-2.0 文本随附、来源与校验值文档 | ✅ 完成（f75bb99；签名/杀软静态评估见「B4 交付记录」） |
| B5 | 真机整链路验收：对照 POC 判据逐项签字（首帧、连播、seek、去重占盘、无残留、4K 高码率） | ✅ 完成（真机/安装态逐项签字见「B5 验收记录」；swarm/播放器因环境缺项记 BLOCKED） |

## 全局红线（每批生效）

- Git：只显式路径暂存本批文件；禁止 `-A/-u/.`、stash、reset、push；保留并发会话 WIP。
- 测试：每批提交前跑 `node tests/run-all.js` 全量；新用例随批提交；基线随批次递增（当前实际 391/391，B5 复跑口径）。
- 合规：不新增导航/搜索/站点入口；探测仅展示；BT 仅本机播放消费；凭据与 URL 不入日志。
- Review：每批一次双子代理（正确性/回归 + 范围/安全），P1/P2 必须返修闭环后才算完成。

## 进度记录

| Batch | 状态 | 提交 | 备注 |
|---|---|---|---|
| A1 | 已完成 | 39bdf64 + 24db240 | reviewer 无 P1；P2 集数误判已修 |
| B1 | 已完成 | 9723ef7 + 0ddfc24 | reviewer 无 P1；P2 竞态/合规留档已修 |
| A2 | 已完成 | ed1ff39 + 返修提交 | reviewer 无 P1；P2×3 已闭环（服务改走 probeFast 真快探 / 相对路径按项目根解析 / 二进制携带 defer→A3）；顺手补输入 trim 与 '-' 注入拦截、缓存 500 条上限 |
| B2 | 已完成 | ec409f6 + 返修提交 | reviewer 无 P1；P2×4 已闭环：凭据不下发渲染层（getUrl 脱敏 + 主进程注入 Authorization，argv/meta/listPlayers 均无 userinfo）、LRU 在用锁与删失败自愈、汇联页↔stream.list/getUrl 真实接线、kernel 注释口径修正；全量 382/382+新增用例 |
| B4 | 已完成 | f75bb99 + 两次返修 | extraResources 打包（含 internal-beta）+ rqbit-dist.json SHA256 运行时校验（固定码失败关闭）+ 清单脚本独立官方基准（防循环锚点）+ Apache-2.0/NOTICE 来源声明 + 未签名二进制静态评估；rqbit.exe 不入库；新增 15 例单测 |
| B5 | 已完成 | `a31dff7`（内容承载）+ 空提交 `e09d983`（B5 补记标签）；真 A5 内容为 `5e3cd44` | 历史错位说明：B5 三文件提交时被并发会话的无 pathspec `git commit` 一并带入 `a31dff7`，而该提交信息被误写为「A5：质量词表并轨 quality-core…」，其实际 diff 仅为 B5 的 `stream-store.js` / `tests/stream-kernel-b5.test.js` / 本计划文档；A5 自身内容另由 `5e3cd44` 正常提交。按红线未改写历史，故补空提交 `e09d983` 挂 B5 标签。验收：运行时完整性 / 内核冒烟 / store 三项 PASS；公网 swarm 与播放器起播因环境缺项 BLOCKED（附证据与承接建议）；顺手修正 `stream-store.remove` JSDoc 契约错述并补 1 例回归测 |
| A3 | 已完成 | 017561c + 3309831 | reviewer 无 P1；P2×2 已闭环（会话生命周期接线 + versions 上限、K 全局预算）；顺手移除 persistent URL 落盘口子、dispose 后调用快速失败 |
| A4 | 已完成 | df0f37b + 41b51a3 | reviewer 无 P1；P2 已闭环（appendSource 补画筛选条 + enrich onItem→refresh 渐进回填徽章）；顺手文本标签优先采信 c.quality |
| A5 | 已完成 | 5e3cd44 | reviewer 无 P1/P2；词表并轨 + 第N集守卫 + 2K/1440P 档；差异清单见报告（HDR 收窄、Full HD 覆盖等已登记） |
| A6 | 已完成 | 1806f30 + 69a223c | reviewer 正确性侧无 P1/P2；安全侧 P2 已闭环（启用覆盖与 store 一致性 + 跨面板同步）；normalizePriority 收紧 |
| B3 | 已完成 | 186d2fd + a61c47b | reviewer 无 P1；P2×2 已闭环（缓存上限即时生效、设置回显一致）；播毕 remove 仅 eof 触发 |

## 收尾状态（2026-12-06）

- 联合计划 A1–A6 / B1–B5 全部完成；每批恰好一次双子代理 reviewer，P1/P2 均已返修闭环。
- 全量测试：393/393（共享工作区口径，含并发会话用例）；bundle `--check` 逐字节一致。
- 两处流程事件已登记：① A5/B5 共享索引误扫导致提交信息错位（内容承载于 `a31dff7`，见进度表 B5 行说明）；② 共享工作区大量他人 WIP 全程保留未动。
- 遗留承接清单（下阶段）：公网 swarm 复测（需 P2P 出口灰度机，add/元数据预算建议 ≥30s）；mpv/ffmpeg/ffprobe 随包投放与真机起播验收（首帧/连播/seek/overlay 时序）；`mpv-overlay-destroy` err.message 归一；注册表优先级注入候选排序与授权源（proto:*）接线；IMDb 评分维度（O2）。

## B4 交付记录（2026-12-06，f75bb99 + 返修）

### 打包与校验

- `package.json` 新增 `build.extraResources`：`_up_/resources/rqbit → resources/rqbit`（命中内核既有候选 `<resourcesPath>/resources/rqbit/rqbit.exe`）、`licenses/rqbit → resources/licenses/rqbit`。二进制不入库（`.gitignore` 全局 `*.exe`），投放步骤见 `_up_/resources/rqbit/README.md`；`electron-builder.internal-beta.json` 已同步同款配置（避免灰度包必然 RQBIT_NOT_FOUND）。
- 清单生成有**独立基准防循环锚点**：`scripts/build-rqbit-dist.js` 内置官方 v9.1.0 期望 SHA256 / sizeBytes；被校验二进制不符时默认抛 `RQBIT_BINARY_MISMATCH`、拒绝写清单（绝不把放错版本/被替换的二进制固化为期望值），仅显式 `--accept-mismatch` 放行并输出警示 + 清单留 `officialMismatchAccepted` 审计标记。
- 方案采用「构建期生成清单 + 运行时轻校验」：`desktop/stream-kernel/rqbit-dist.json`（版本 / 来源 / 体积 / SHA256 / 签名状态）由 `scripts/build-rqbit-dist.js` 从官方二进制生成并入库；内核解析命中后做 SHA256 比对。
  - 取舍：单次哈希 12.7MB 成本极低（仅 start / 诊断一次），能拦住安装后损坏、被替换、放错版本；但清单与二进制同包，不是供应链安全边界——真正的锚点是发版流程「只取官方 release + 固定校验值」与后续代码签名。`streamKernel.skipIntegrityCheck=true` 可显式跳过（自用构建场景），默认始终校验。
- 降级固定码（全部失败关闭）：缺文件 `RQBIT_NOT_FOUND`（保持 B1 语义）；哈希不一致 `RQBIT_CHECKSUM_MISMATCH`；候选不可读 `RQBIT_UNREADABLE`；清单缺失/损坏 `RQBIT_DIST_MANIFEST_INVALID`。均不静默改用下一候选、不回落 qBt。新增 15 例单测：清单读取、命中 / 篡改 / 不可读 / io 注入、候选顺序回退、显式跳过、模块缺失兼容与告警、缺文件、清单缺失失败关闭、`start()` 拒发子进程、打包配置、构建脚本基准与拒绝路径。
- 校验模块加载失败时保留「仅存在性解析」以兼容嵌入测试/裁剪环境，但不静默：Electron 主进程模块加载即 `process.emitWarning`，实例创建再经注入 logger 告警一次（已有单测覆盖）。

### 评审返修（P2×1 + 顺手项）

- **P2（必修）**：清单生成脚本原先直接对被校验二进制算哈希并覆盖入库清单，构成循环锚点（放错版本会被静默固化为期望值）。已改为脚本内置官方 v9.1.0 基准（SHA256 / sizeBytes），不符默认失败且不改写入库清单；仅 `--accept-mismatch` 显式放行（警示 + 审计标记），README 同步「自用构建用 skipIntegrityCheck，勿重刷入库清单」口径；补测试验证失败不改写清单。
- `desktop/ipc-video.js` 的 `mpv-overlay-create` catch 分支改用 `normalizeStreamError(err)`，避免 B4 固定码明细中的绝对路径进入渲染层。
- `_up_/resources/rqbit/README.md` 补齐 `RQBIT_UNREADABLE` / `RQBIT_DIST_MANIFEST_INVALID` 错误码。
- `electron-builder.internal-beta.json` 补同款 `extraResources`。
- P3 登记：`mpv-overlay-destroy` catch 分支仍直传 `err.message`（同类风险，本批未改，避免扩大 diff）。

### 签名 / 杀软静态评估（B4 核心结论）

依据 POC-B 静态事实（本批未在本机执行杀软扫描）：

- 签名：Authenticode `NotSigned`、无签名者；FileVersion / ProductName 均为空（无版本资源）。当前主程序 `signAndEditExecutable:false` 且无证书配置，产品整体本就未签名——SmartScreen「未知发布者」基线已存在；新增 sidecar 不改变这一档，但多一个未签名 PE 会放大启发式与云端查杀面。
- 体积：单文件 12,760,064 字节（约 12.2 MiB），无安装器、无依赖目录；运行依赖系统 UCRT，不需要管理员权限即可监听回环。
- 预期行为：首次运行 / 解压可能触发 SmartScreen 与 Defender 云查杀提示；P2P / Torrent 关键字、新哈希、未签名三者叠加，误报风险评为**低-中**（Rust 静态 PE 通常误报率较低，哈希公开可审计，但不能排除个别厂商启发式拦截）。
- 建议（待用户 / 评审拍板）：
  1. 灰度前向 Microsoft（MDSI）及主要杀软厂商提交该 SHA256 样本加白并留存回执；
  2. 评估代码签名证书：OV 约 $200–500/年、EV 约 $400–800/年（国内 CA 通常 ¥1000–3000/年量级）；EV 对 SmartScreen 信誉建立最快，OV 需积累信誉；
  3. 未签名阶段仅小范围灰度，保留 `skipIntegrityCheck` 作为用户自救开关（默认仍校验官方哈希）；签名落地前不做大规模公开发布。
- 来源与合规：Apache-2.0 全文随包（`licenses/rqbit/LICENSE.Apache-2.0.txt`），NOTICE.md 已加来源声明；内核仅以独立进程通信、不分发其源码，无 GPL 传染问题（对齐 §6.3）。

### 验证与后续

- 定向验证：`tests/stream-kernel-dist.test.js` 15/15；`tests/stream-kernel-ipc.test.js` 17/17（overlay-create 归一化改动）；stream-kernel 全部套件通过。
- 全量 `node tests/run-all.js`：通过 389 / 总 389，全部通过（共享工作区口径；此前并发会话遗留的过期 bundle 已由对方修复）。
- 留给 B5 真机验收：首帧 / 连播 / seek / 去重占盘 / 无残留 / 4K 高码率；并需真机确认安装后 `resources/resources/rqbit/rqbit.exe` 命中与校验行为正常。

## B5 验收记录（2026-12-06，真机 / 安装态）

- 环境：Windows x64、Node v24.18.0；被测二进制为官方 rqbit.exe v9.1.0（SHA256 `9fb0c0db…f3cbc`），取自 `_scratch/poc-b/bin/`（不入库），通过内核解析链真实 spawn。
- 验收脚本全部位于 `_scratch/b5-verify/`（`_scratch/` 已被 .gitignore 忽略，不进仓库）：`integrity.js`、`kernel-smoke.js`、`magnet-classify.js`、`swarm-retry.js`、`store-verify.js`；同目录另有本轮复跑产生的 `<脚本名>.log` stdout 留档（仅证据，不入库）。
- 说明：B5 按「真机/安装态可复现」口径执行；凡依赖公网 P2P 出口或本机 mpv 资产的条目，若环境缺项一律如实记 BLOCKED 并给取证，不伪造数据。

### 逐项签字表

| # | 验收项 | 结论 | 关键证据（摘要） |
|---|---|---|---|
| 1 | 运行时完整性：安装态路径解析 + SHA256 校验 + 固定错误码 | **PASS** | 伪装 `process.resourcesPath=<install>/resources` 并把官方二进制投放到 `<resourcesPath>/resources/rqbit/rqbit.exe` 后命中，`error=null / integrityChecked=true`；独立哈希 size=12760064、sha256=`9fb0c0db…f3cbc`（820ms 冷读）与清单一致 |
| 2 | 内核冒烟：start→health→stop（真实二进制） | **PASS** | `startMs=1346`（含一次 SHA256）、`health ok version=9.1.0`、`stopMs=4`；stop 后 `tasklist /FI "PID eq <pid>"` 返回「No tasks are running」（无残留进程） |
| 3 | swarm 流式：公网 magnet add→metadata→Range 206 | **BLOCKED**（网络条件敏感，无法稳定签字） | 首测 15s/90s 均 `RQBIT_TIMEOUT`、UDP DHT timeout、peer TCP 口 ECONNREFUSED；同日复跑出现成功样本（14.6s 取得 metadata、liveTcp=2/liveSeeders=1）但 Range 30s 未返回，另一 90s 样本仍超时（详见下文） |
| 4 | 播放器起播：streamUrl → mpv / `<video>` | **BLOCKED** | `_up_/mpv/mpv.exe`、`_up_/ffmpeg/mpv.exe`、`mpv-1.dll` 全缺；打包配置无 mpv 投放项（详见下文） |
| 5 | store 行为：btih 索引 / LRU / remove 真实文件系统抽查 | **PASS** | 8/8 断言通过：LRU 淘汰最久未播、在用锁跳过、forget 留目录 / delete 删目录、重复删除 false、索引持久化与损坏重建（详见下文） |

### 项 1 运行时完整性（PASS）

方法：`_scratch/b5-verify/integrity.js` 在 require 内核前用 `Object.defineProperty(process,'resourcesPath',…)` 指向临时目录 `_scratch/b5-verify/installed`，模拟 electron-builder `extraResources` 的投放结果（`to: resources/rqbit`），随后调用真实 `desktop/stream-kernel/index.js` 的 `diagnoseRqbitExecutable`。

- 场景 A（安装态命中）：`found=…\installed\resources\rqbit\rqbit.exe`，`error=null`，`integrityChecked=true`，`rejected=undefined`。
- 场景 B（缺文件）：`found=null`，`error=RQBIT_NOT_FOUND`，提示指向 `_up_/resources/rqbit` 且明示「不会静默回落到 qBt」。
- 场景 C（篡改末字节）：`error=RQBIT_CHECKSUM_MISMATCH`，`rejected[0]` 记录 expected/actual（失败关闭，未改用后续候选）。
- 场景 D（`skipIntegrityCheck=true`）：仍命中，`integrityChecked=false`（自用构建开关生效）。
- 场景 E（显式 `executable` 覆盖）：回归 B1 语义，命中正常。
- 成功路径不落日志（仅 `started/stopped`），符合「凭据/绝对路径不入日志」约束。

### 项 2 内核冒烟（PASS）

命令：`node _scratch/b5-verify/kernel-smoke.js`。启动参数为数组形态（仅回环 API、随机高位端口、随机 Basic Auth、禁 UPnP/LSD/DHT 持久化）；子进程 pid 挂入既有 Job Object 语义（`assign` 守卫）。实测：

```
start ok pid=36736 port=64309 startMs=1346
health ok=true healthMs=0 data={"server":"rqbit","version":"9.1.0",...完整 API 清单}
stop  ok stopMs=4 state.running=false client=null
tasklist_after_stop=["INFO: No tasks are running which match the specified criteria."]
```

日志仅 `started pid=36736 addr=http://127.0.0.1:64309` 与 `stopped`，无口令、无绝对路径。

### 项 3 swarm 流式（BLOCKED，环境原因）

尝试对象：Ubuntu 24.04.5.1 官方 magnet（btih `43519d14…49fa`，单文件 6.25GB，https tracker）。

- `addMagnet` 默认超时 15s → `RQBIT_TIMEOUT`；放宽客户端超时至 90s → 仍 `RQBIT_TIMEOUT`。
- 分类取证（`magnet-classify.js`，8s×3）：`public-ubuntu` / `dead-local-tracker`(127.0.0.1:1) / `no-tracker-dht-only` 三种 magnet 全部 `RQBIT_TIMEOUT`；对照「本地 .torrent 文件路径」POST 仅 1ms 即返回 `HTTP_400`——说明本地 HTTP API 与请求链路本身响应正常，阻塞点在 magnet 元数据解析所需的 tracker/DHT/peer 网络。
- 网络探测：UDP DHT `dht.transmissionbt.com:6881` 发送后 timeout；TCP tracker 主机 `185.125.190.59:443` 可连；BT peer 口 `185.125.190.59:6917` `ECONNREFUSED`。
- 与 POC-B 记录一致：`_scratch/poc-b/result.json` 的 `real_swarm_test` 已载明同环境「tracker HTTPS 可达但唯一 peer 不支持扩展握手、DHT bootstrap 全 timeout、UDP 被阻断」，本批复核结论相同，未伪造数据。
- 范围映射：§5.2 判据 1（首帧）/2（连播）/3（seek）依赖真实公网 swarm，无法在本环境复测；判据 4（去重占盘）在 POC-B 已 PASS（重复 POST 返回同一 id、任务数不变），本批 store 侧的去重索引抽查亦 PASS，但未重跑 rqbit 二次 add。
- 承接建议：在具备公网 P2P 出口的灰度机/网络对 btih `43519d14…` 复测 add→metadata→Range 206，并以 ±60s seek 复测判据 3；或后续批用受控本地 swarm（POC-B 的 tracker/seeder 脚本）复跑 Range 矩阵，作为「内核侧能力」证据。

**复跑补记（返修轮留档）**：本批收尾复跑 `_scratch/b5-verify/*.log` 时，同日的网络出口状态已变化——`kernel-smoke.log` 中公网 magnet `addMagnet` 于 14.6s 成功（`data=0`）、metadata 就绪（`ubuntu-24.04.5.1-desktop-amd64.iso`, files=1）、stats `seen=230 / liveTcp=2 / liveSeeders=1`，DHT UDP 探测转为 `ok=true`；但同一轮 `range(bytes=0-4095)` 30s 未返回，且 `swarm-retry.log` 的 90s 样本又再次 `RQBIT_TIMEOUT`、`magnet-classify.log` 的三个 8s 样本亦全超时。可见该项失败主因是网络可达性/出口策略不稳定，叠加 rqbit magnet 解析实测约 14~15s、已贴近客户端默认 15s 超时；判据 1–3 在本机仍无法稳定签字，结论维持 BLOCKED。建议把 add/元数据解析预算提到 ≥30s，并在固定网络条件下复测。日志见 `_scratch/b5-verify/{kernel-smoke,swarm-retry,magnet-classify,integrity,store-verify}.log`（部分脚本输出完成后进程未自行退出，由 runner 超时截断，stdout 内容完整）。

### 项 4 播放器起播（BLOCKED，资产缺项）

- 本机核查：`_up_/mpv/mpv.exe`、`_up_/ffmpeg/mpv.exe`、`_up_/ffmpeg/mpv-1.dll`（以及 `ffmpeg.exe`/`ffprobe.exe`）全部缺失；`_up_/` 下仅有 `resources/rqbit/README.md`。
- 打包核查：`package.json` 与 `electron-builder.internal-beta.json` 的 `build.extraResources` 仅含 `_up_/resources/rqbit → resources/rqbit` 与 `licenses/rqbit → resources/licenses/rqbit`，无任何 mpv/ffmpeg 投放项。
- 影响：`huilian-player-bar` 用 `streamUrl` 起 mpv overlay / HTML video 的真机首帧、连播、seek、overlay 销毁时序、4K 高码率表现均无法在本工作区验证（B2 交付已注明「本机无 mpv 未起播」）。
- 承接项（登记，不在 B5 实施）：mpv/ffmpeg/ffprobe 随包分发与 `extraResources`/路径解析接线（与 A2/A3 的 ffprobe「随包携带 + SHA256」defer 登记合并处理）；随后在装有 mpv 的灰度机执行真机起播验收。

### 项 5 store 行为（PASS）

命令：`node _scratch/b5-verify/store-verify.js`（真实临时目录 + 真实 fs），8/8 通过：

- LRU 顺序：X(1000B, lastPlayedAt=5000) 保留、Y(800B, addedAt=2000) 被淘汰且目录删除——按 `lastPlayedAt||addedAt` 升序淘汰正确。
- 在用锁：把最旧的 X 上锁后触发淘汰，X 保留、Y 被淘汰（locked 跳过生效）。
- remove 语义：`deleteFiles=false` 清条目但保留目录（对齐 forget）；`deleteFiles=true` 清条目并删目录；重复删除返回 `false`。
- 持久化：索引文件落盘；新实例重载 `count=2`；索引写坏后按磁盘目录重建 `count=2`。

### 本批顺手修复与登记项

- 修复（≤几行，文案级）：`desktop/stream-kernel/stream-store.js` 的 `remove()` JSDoc 原写「幂等：不存在也返回 true」，与实现（返回该条目此前是否存在，不存在为 false）相反。行为经 B2 测试确认是有意为之（IPC delete 忽略返回值做幂等成功），故只修正文档并补 1 例回归测 `tests/stream-kernel-b5.test.js`（锁死「未入索引不得谎报存在 / 重复删除 false」契约）。
- 登记 1（缓存口径）：`remove(btih, {deleteFiles:false})` 保留的文件不再计入索引与 LRU 统计（`stats()` 只累加在册条目），只有在索引缺失/损坏触发按盘重建时才会被重新认领；大量「forget 留文件」会绕过 `maxCacheBytes` 口径。建议后续批评估是否把无索引孤儿目录纳入盘点（对齐 §3.8 清理器）。
- 登记 2（超时预算）：公网 magnet 的 `addMagnet` 会等待 rqbit 元数据解析，当前由客户端 `timeoutMs`（默认 15s）兜底；桥接层 `waitForStreamMetadata` 的 `metadataTimeoutMs` 只覆盖 add 之后的轮询。复跑实测解析耗时约 14~15s，已贴近默认值——建议直接把 add/元数据阶段预算提到 ≥30s 并纳入桥接预算，避免弱网下 IPC 长挂或「差一点就成功」的超时误判。
- 登记 3（沿用 B4 P3）：`mpv-overlay-destroy` catch 分支仍直传 `err.message`，同类绝对路径外泄风险，待后续小批统一归一。

### 验证与后续

- 定向验证：`node --test tests/stream-kernel-b5.test.js` 1/1 通过；`tests/stream-kernel-dist.test.js`、`tests/stream-kernel-process.test.js`、`tests/stream-kernel-store.test.js`、`tests/stream-kernel-ipc.test.js` 全绿。
- 全量 `node tests/run-all.js`：通过 391 / 总 391，全部通过（共享工作区口径；较 B4 记录基线 389 净增 2，其中本批新增 1 例，其余来自并发会话在用例）。
- 留给后续：公网 swarm 复测（判据 1–3）、真机 mpv 起播（首帧/连播/seek/4K/overlay 时序）、mpv+ffprobe 随包分发、缓存口径与 add 超时预算两项登记、`mpv-overlay-destroy` catch 分支 `err.message` 未归一（绝对路径外泄风险，沿用 B4 P3）。
