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
| B4 | 打包分发：rqbit.exe 进 `extraResources`、未签名 exe 的 SmartScreen/杀软评估、体积与 Apache-2.0 文本随附、来源与校验值文档 | ⬜ |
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
