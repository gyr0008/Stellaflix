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
| A3 | 渲染接入：IPC/preload 桥接（sender 校验、白名单）+ `public/video/quality/probe-client.js`（会话队列/退避/缓存读）+ 候选 enrich（stale 守卫）；单测 | ⬜ |
| A4 | 面板与筛选：片源选择器「实测」徽章、最低清晰度过滤、来源站筛选（仅展示，不改自动选源）；单测 | ⬜ |
| A5 | 词表并轨：`search-filter-core` 与 qualityCore 统一，两侧同修「第N集」类误判，保留旧夹具回归护栏；单测 | ⬜ |
| A6 | 源注册表 `source-registry.js`（投影聚合/启用禁用/优先级/localStorage）+ IMDb 存在性维度；单测 | ⬜ |

### B 线（BT 流式内核）

| Batch | 内容 | 状态 |
|---|---|---|
| B1 | `desktop/stream-kernel/`（rqbit 托管 + 客户端 + btih）+ 单测 | ✅ 完成（9723ef7 + 返修 0ddfc24，38 例） |
| B2 | 最小可播闭环：IPC/preload 桥接（stream-kernel 操作，sender 校验）+ `stream-store`（btih 索引/LRU/目录布局）+ huilian-player-bar 用 `streamUrl` 起播 + mpv streaming profile（缓存预读/stall 超时/回落 qBt）；单测；真机公网 swarm 复测（阻断则如实登记） | ✅ 完成（ec409f6 + 返修提交，新增约 60 例；真机公网 add→metadata→Range 206 PASS，本机无 mpv 未起播） |
| B3 | 灰度与设置：`mode=off/gray/on` 生效、设置 UI、失败回落与诊断面板、不做种契约落实（播毕/删除调用 remove） | ⬜ |
| B4 | 打包分发：rqbit.exe 进 `extraResources`、未签名 exe 的 SmartScreen/杀软评估、体积与 Apache-2.0 文本随附、来源与校验值文档 | ✅ 完成（f75bb99；签名/杀软静态评估见「B4 交付记录」） |
| B5 | 真机整链路验收：对照 POC 判据逐项签字（首帧、连播、seek、去重占盘、无残留、4K 高码率） | ⬜ |

## 全局红线（每批生效）

- Git：只显式路径暂存本批文件；禁止 `-A/-u/.`、stash、reset、push；保留并发会话 WIP。
- 测试：每批提交前跑 `node tests/run-all.js` 全量；新用例随批提交；基线随批次递增（当前 382/382）。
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
