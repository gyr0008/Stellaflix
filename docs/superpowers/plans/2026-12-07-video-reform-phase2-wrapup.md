# 视频功能深度改革 · 二期收口计划（Phase 2 Wrap-up）

- 日期：2026-12-07
- 调度模式：沿用长城式——Batch 独立对话执行；每批最后双子代理 reviewer（正确性/回归 + 范围/安全）；P1/P2 返修闭环；逐 hunk 显式路径提交；保留并发 WIP；全量测试只增不减。
- 上游：一期联合计划 `docs/superpowers/plans/2026-12-06-video-reform-joint-plan.md`（A1–A6 / B1–B5 全部完成）、两份 spike spec。

## 已定决策

- 授权源（emby/jellyfin/alist/aliyun/webdv 接线）**继续 defer**，本期不做；A6 已预留 `proto:*` 形态。
- 公网 swarm 真机复测若仍受环境出口限制 → 如实 BLOCKED 登记（同一期口径）。
- 本期只做「收尾、接线、资产投放配置与验收」，不新增功能面。

## Batch 序列

### C 线（小修收口）

| Batch | 内容 | 状态 |
|---|---|---|
| C1 | 遗留小修：`mpv-overlay-destroy` catch 分支 err.message 归一（同类 set-bounds）；stream-kernel add/元数据预算 `metadataTimeoutMs` 默认提升到 ≥30s（对齐 B5 建议）；`forget(deleteFiles=false)` 保留文件的 LRU 计数口径修正；补对应单测 | ⬜ 下一批 |

### A 线（接线）

| Batch | 内容 | 状态 |
|---|---|---|
| A7 | 源注册表优先级注入：`detail-source.collectSourceUnits` 单元顺序按 registry.list() 的 priority 排序；候选复合排序键纳入优先级权重（无新字段时必须退化为旧行为，保留既有夹具） | ⬜ 下一批 |

### B 线（资产投放与验收）

| Batch | 内容 | 状态 |
|---|---|---|
| B6 | 资产投放配置：mpv.exe/d3dcompiler_43.dll/ffmpeg/ffprobe 的 extraResources 与校验清单（复用 B4 build-rqbit-dist 模式，产出 `media-dist.json` 生成脚本 + `_up_` 投放说明 + NOTICE/README 最小更新）；真实二进制不入库，由发版流程按官方来源投放；缺文件时固定码失败关闭 | ✅ 已完成（f42d973 + 评审返修） |
| B7 | 真机/安装态起播验收：资产就位后执行首帧/连播/seek/overlay 销毁时序签字；环境缺资产或 P2P 出口受限则逐项 BLOCKED 登记（附证据与承接建议）；发现小缺陷可直接修并补测 | ⬜ |

## 全局红线（同一期）

- Git：只显式路径暂存本批文件；禁止 `-A/-u/.`、stash、reset、push；保留并发会话 WIP。
- 测试：每批提交前跑 `node tests/run-all.js` 全量；新用例随批提交；基线随批次递增（当前 393/393，共享工作区口径）。
- 合规：不新增导航/搜索/站点入口；探测仅展示；BT 仅本机播放消费；凭据/URL/绝对路径不外泄。
- Review：每批一次双子代理，P1/P2 必须返修闭环后才算完成。

## 进度记录

| Batch | 状态 | 提交 | 备注 |
|---|---|---|---|
| C1 | 待执行 | | |
| A7 | 待执行 | | |
| B6 | 已完成（含评审返修） | f42d973 + 返修提交 | 媒体资产投放配置/清单/文档/测试；全量 396/396 |
| B7 | 待执行 | | |

## 已知 defer / 遗留（B6 登记）

- **运行期哈希校验 defer**：`desktop/quality/media-dist.js` 的 `verify=true`（SHA256 轻校验）本批不接入生产路径——ffprobe/ffmpeg/mpv 单文件 100MB+，每次探测/起播都哈希会显著拖慢。分发完整性由 `scripts/build-media-dist.js` 的官方来源 + 独立基准 + fail-close 保证；运行期默认仅存在性解析，缺失沿用既有固定码。是否启用运行期校验留待后续批次评估（已在模块头注释登记）。
- **`resolveMpvAssets` 搜索口径**：并发会话未提交的 mpv 资产自检 WIP（工作区保留，未纳入本批提交）；其落地时需切到 `_up_/media` / `<resourcesPath>/resources/media` 搜索目录，并与 DLL 仅显式配置时校验的口径对齐。
- **随包体积**：约 334 MiB 增量（ffmpeg/ffprobe 各 ~105 MiB、mpv ~119 MiB），B7 验收前需确认安装包预算。
- **P3**：`_up_/media` 的 `fonts.conf`/`mpv.com` 为支持文件，未逐文件纳入 `media-dist.json`（随目录复制，README 已注明）。
