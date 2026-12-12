# 视频功能深度改革 · 三期收尾计划（Phase 3 Final）

- 日期：2026-12-07
- 调度模式：沿用长城式（Batch 独立对话执行；每批一次双子 reviewer；P1/P2 返修闭环；逐 hunk 显式路径提交；保留并发 WIP；全量测试只增不减）。
- 上游：一期 `2026-12-06-video-reform-joint-plan.md`、二期 `2026-12-07-video-reform-phase2-wrapup.md`。
- 本期待真机项（完整 Electron QA、公网 swarm Range 矩阵、安装态真机确认）**不在本期**，已登记遗留；本期只做本地可闭环事项。

## 已定决策

- 授权源（proto:*）继续 defer；IMDb 评分维度（O2）不做，维持存在性。
- 不 push、不改写历史；并发批次**串行**执行（吸取一期 a31dff7 误扫教训）。
- 打包验证允许退化：完整 electron-builder 不可行时做配置/产物推演级验证并如实登记。

## Batch 序列

| Batch | 内容 | 状态 |
|---|---|---|
| D1 | P3 收口：① A7 drpy 别名口径统一（`ref.drpyModule \|\| ref.id`）+ 排序热路径按次 `list()` 快照，去掉每 play 全量 collectRaw；② 补 `play.sourcePriority`/`sourceRef` 分支用例；③ C1 残留销账落盘 + `_rmTaskDir` 失败保留条目/deleteFiles=true 分支测试；④ B6 `fonts.conf`/`mpv.com` 未纳入 media-dist 清单的处理（补入或 README 说明）；⑤ B4 `verifiedAt` 构建期生成、`skipIntegrityCheck` hint 文案修正 | ⬜ 下一批 |
| D2 | 发版打包验证：尝试用仓库既有 build 脚本产出 Windows 包（或 `--dir` 免安装目录），核对 `resources/rqbit` 与 `resources/media/*`、`resources/licenses/*` 实际落盘与体积；不可行则做静态推演核对（extraResources 映射、文件存在性、.gitignore 排除）并登记；输出打包验证记录 | ⬜ |

## 全局红线（同一期/二期）

- Git：只显式路径暂存本批文件；禁止 `-A/-u/.`、stash、reset、push、`commit` 不带 pathspec；保留并发会话 WIP。
- 测试：每批提交前跑 `node tests/run-all.js` 全量；基线随批次递增（当前 396/396，共享工作区口径）。
- 合规：GPL 文本/源码要约随包；媒体二进制不入库；不新增导航/搜索入口。

## 进度记录

| Batch | 状态 | 提交 | 备注 |
|---|---|---|---|
| D1 | 待执行 | | |
| D2 | 待执行 | | |
