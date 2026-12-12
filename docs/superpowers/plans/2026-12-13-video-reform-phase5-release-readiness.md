# 视频功能深度改革 · 五期发版就绪计划（Phase 5 Release Readiness）

- 日期：2026-12-13
- 调度模式：长城式（Batch 独立项目对话；每批最后开一次双子代理 reviewer；P1/P2 返修闭环；显式路径提交；保留并发会话 WIP；测试只增不减）。
- 上游：四期 `2026-12-07-video-reform-phase4-release.md`（E1/E2 完成；`/D=` 核查记录提交 `a442357`）。
- 目标：① 把本地 131 个未推送提交推到 origin/main（远端当前仍停在 `3e8ab3d`）；② 从当前状态重建 0.1.4 安装包，实测 rqbit 与媒体资产进包后的真实体积、包内落盘与哈希（杀软/GUI 本环境不可进行，转入真机清单）；③ 形成一份可直接执行的真机验证清单，覆盖遗留三项与 `/D=`。

## 背景与前置核查（2026-12-13）

- 本地领先 origin/main **131 个提交**（2295 文件、+121,388 / −662），全部只在本机；增量经检查不含 `.exe/.dll/.zip/.7z/.tar.gz/.bin/.iso` 类文件。最近提交 `a442357`（`/D=` 兼容性核查）。
- 分发资产齐备且与清单一致：
  - `_up_/resources/rqbit/rqbit.exe` size=12,760,064 B，SHA256 `9fb0c0dbe63ea7ca04611039e0244e570d115e79d3a0d4ac2bba22b9d80f3cbc`，等于 `desktop/stream-kernel/rqbit-dist.json` 基准。
  - `_up_/media/`：ffmpeg 110,590,976 B / ffprobe 110,374,912 B / mpv 124,523,008 B / d3dcompiler_43.dll 4,481,992 B，另有 fonts.conf / mpv.com / README.md；四资产 SHA256 与 `desktop/quality/media-dist.json` 逐项相符。
  - `_scratch/poc-b/bin` 官方副本已按 2026-12-12 清理删除；不影响重建——投放件已在位且校验一致。
- `dist/` 现状：仅 0.1.0–0.1.2 历史 Setup 与 `winunpacked-builtin*` 目录、`builder-effective-config.yaml`；E2 的 0.1.4 产物已按清理记录删除。`package.json` version=0.1.4，`build.win.target=nsis x64`。
- 环境约束（必须如实披露）：工作区含并发会话 WIP（Folia 嵌入面，大量 modified 文件）。本计划所有构建均为「脏工作区口径」——只证明打包链路与资产核验，不代表可从提交复现的发版内容；`bundle:check` 门禁事后补跑并留档。沙箱无法提权/交互，GUI 安装向导、SmartScreen、杀软实扫一律记入真机清单（R2），不得伪造结论。

## Batch 序列

| Batch | 内容 | 状态 |
|---|---|---|
| R0 | 推送本地 main → origin/main（调度侧执行；须主人明确授权后运行；完成后核对 `git rev-list --count origin/main..HEAD` = 0） | ✅ 完成 |
| R1 | 安装包重建与资产核验：`npx electron-builder --win`（直接调用以跳过 `bundle:check`，事后补跑门禁）→ 包内 `resources/resources/{rqbit,media,licenses}` 存在性与哈希逐一核对 → 隔离目录实跑包内二进制 `--version`（ffprobe/mpv/ffmpeg）→ 实测体积（Setup.exe / win-unpacked / 较 0.1.2 增量）→ **保留 Setup.exe 并登记 SHA256** 供主人真机验证使用，其余中间产物核对后清理；结果写入本文档 | ⬜ |
| R2 | 真机验证清单（纯文档批，不写实现）：逐条覆盖 ① 完整 Electron QA（overlay 嵌入/销毁时序、连播代次）② 固定网络公网 swarm Range 矩阵与 ±60s seek ③ GUI 安装向导 + SmartScreen + 杀软实扫 ④ `/D=` 静默定制目录；每条给出命令/操作、判据、取证方式、结论升级条件 | ⬜ |

（如 R1 实测体积超出发版预算，另立 R3 登记裁剪候选方案；本计划不实施裁剪。）

## 全局红线（每批生效）

- Git：只显式路径暂存本批文件；禁止 `-A/-u/.`、stash、reset、push（R0 除外且须授权）、不带 pathspec 的 commit；保留并发会话 WIP；二进制不入库。
- 测试：每批提交前跑 `node tests/run-all.js`（基线 396/396，共享工作区口径如实报告）；新用例随批提交。
- 合规：GPL/Apache 文本随包；不新增导航/搜索入口；探测仅展示。
- 真实性：杀软/GUI/公网 P2P 等本环境不可得项，一律如实 BLOCKED 并写入真机清单，不得伪造结论。
- Review：每批一次双子代理（正确性/回归 + 范围/安全），P1/P2 必须返修闭环后才算完成。

## 进度记录

| Batch | 状态 | 提交 | 备注 |
|---|---|---|---|
| R0 | ✅ 完成 | 无文件改动（仅推送） | `git push origin main`：`3e8ab3d..261e6b9`，exit=0；fetch 复核 `origin/main..HEAD` = 0、`origin/main` = `261e6b9`。131 个提交已备份到远端 |
| R1 | ⬜ | | |
| R2 | ⬜ | | |
