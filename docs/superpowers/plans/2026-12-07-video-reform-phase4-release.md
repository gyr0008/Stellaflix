# 视频功能深度改革 · 四期发布准备计划（Phase 4 Release Prep）

- 日期：2026-12-07
- 调度模式：长城式（Batch 独立对话；每批一次双子 reviewer；P1/P2 返修闭环；显式路径提交；保留并发 WIP；测试只增不减）。
- 上游：三期 `2026-12-07-video-reform-phase3-final.md`（D2 打包验证记录）。
- 背景缺口：D2 实证「投放目录与跟踪文件内无 rqbit.exe」，发版流程缺投放步骤。

## 已定决策

- 只投放**官方 v9.1.0 副本**（以 `_scratch/poc-b/bin/rqbit.exe` 为来源，SHA256 须等于 `OFFICIAL.sha256`），投放位置 `_up_/resources/rqbit/`（gitignored，不入库）。
- 不 push；不改写历史；构建产物不入库。
- 真机交互（GUI 安装向导、杀软弹窗）不可用时用静默安装 + 产物核对替代或如实 BLOCKED。

## Batch 序列

| Batch | 内容 | 状态 |
|---|---|---|
| E1 | rqbit 投放：复制官方副本到 `_up_/resources/rqbit/rqbit.exe` → 跑 `scripts/build-rqbit-dist.js` 刷新清单（仅 verifiedAt 类差异）→ 复核哈希/体积/签名 → 重跑 `electron-builder --win dir`（或说明为何可复用 D2 产物做增量核对），核对包内 `resources/resources/rqbit/rqbit.exe` 存在且哈希与清单一致、运行期解析候选命中 | ⬜ 下一批 |
| E2 | 安装包验证：尝试构建 NSIS 安装包（或仓库既有 installer 脚本）；能静默安装则安装后核对 `resources/{rqbit,media,licenses}` 落盘与 ffprobe/mpv `-version`；不可行则静态推演（配置/体积/权限）+ 如实 BLOCKED 登记；结果写入计划文档 | ⬜ |

## 全局红线

- Git：显式路径提交；禁止 `-A/-u/.`、stash、reset、push、不带 pathspec 的 commit；二进制不入库。
- 测试：每批提交前跑 `node tests/run-all.js`（当前基线 396 个测试文件；共享工作区口径如实报告）。
- 合规：GPL/Apache 文本随包；不新增导航/搜索入口。

## 进度记录

| Batch | 状态 | 提交 | 备注 |
|---|---|---|---|
| E1 | 待执行 | | |
| E2 | 待执行 | | |
