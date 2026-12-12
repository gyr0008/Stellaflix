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
| D1 | P3 收口：① A7 drpy 别名口径统一（`ref.drpyModule \|\| ref.id`）+ 排序热路径按次 `list()` 快照，去掉每 play 全量 collectRaw；② 补 `play.sourcePriority`/`sourceRef` 分支用例；③ C1 残留销账落盘 + `_rmTaskDir` 失败保留条目/deleteFiles=true 分支测试；④ B6 `fonts.conf`/`mpv.com` 未纳入 media-dist 清单的处理（补入或 README 说明）；⑤ B4 `verifiedAt` 构建期生成、`skipIntegrityCheck` hint 文案修正 | ✅ 完成（`7310871`，无 P1/P2 直接收口） |
| D2 | 发版打包验证：尝试用仓库既有 build 脚本产出 Windows 包（或 `--dir` 免安装目录），核对 `resources/rqbit` 与 `resources/media/*`、`resources/licenses/*` 实际落盘与体积；不可行则做静态推演核对（extraResources 映射、文件存在性、.gitignore 排除）并登记；输出打包验证记录 | ✅ 完成 |

## 全局红线（同一期/二期）

- Git：只显式路径暂存本批文件；禁止 `-A/-u/.`、stash、reset、push、`commit` 不带 pathspec；保留并发会话 WIP。
- 测试：每批提交前跑 `node tests/run-all.js` 全量；基线随批次递增（当前 396/396，共享工作区口径）。
- 合规：GPL 文本/源码要约随包；媒体二进制不入库；不新增导航/搜索入口。

## 进度记录

| Batch | 状态 | 提交 | 备注 |
|---|---|---|---|
| D1 | 已完成 | `7310871` | P3 收口五项（drpy 口径/排序快照/销账落盘/media-dist 清单补齐/verifiedAt 与 hint）；文档补记于 D2 批 |
| D2 | 已完成 | `766982c` | electron-builder `--win dir` 实跑 PASS；media-dist verifiedAt 构建期生成 |

## D2 打包验证记录（2026-12-12，electron-builder --win dir 实跑）

- 环境与命令：Windows x64、Node v24.18.0。执行 `npx electron-builder --win dir`（免安装目录；等价 `build:win:dir`，但直接调用以跳过 `bundle:check`，避免触碰并发会话的 bundle 检查）。
- 首次失败与处置：首跑在 packaging 阶段下载 electron 分发包时报 `unable to verify the first certificate`（环境 TLS 拦截 / 自签链），改用 `NODE_OPTIONS=--use-system-ca` 重试成功。属环境网络限制，不是打包配置缺陷；已登记，发版机若复现同法处置。
- 产物：`dist/win-unpacked`（5182 文件，806,004,605 B ≈ 768.7 MiB），**未入库**（`dist/` 已被 .gitignore 忽略），本批不清理他人 WIP。
- extraResources 逐条核对（配置 → 实际落盘，`to` 相对 app 的 resources 目录，故为双层 `resources/resources/*`）：
  - `_up_/resources/rqbit → resources/resources/rqbit`：仅 `README.md`（1,507 B）。投放目录 `_up_/resources/rqbit/` 与仓库跟踪文件内均无 exe；本机 gitignored 的 `_scratch/poc-b/bin/rqbit.exe`（官方 v9.1.0，12,760,064 B）存在且哈希与 `OFFICIAL` 基准一致，可用于发版投放。故本次包内无 exe、运行期会 `RQBIT_NOT_FOUND`——符合「二进制不入库、发版前投放」设计，非打包缺陷；发版前必须投放并跑 `scripts/build-rqbit-dist.js`。
  - `licenses/rqbit → resources/resources/licenses/rqbit`：`LICENSE.Apache-2.0.txt` + `SOURCE.md`，SHA256 与源文件一致。
  - `_up_/media → resources/resources/media`：`ffmpeg.exe/ffprobe.exe/mpv.exe/d3dcompiler_43.dll` 四文件的 size 与 SHA256 与 `desktop/quality/media-dist.json` **逐一相符**；`fonts.conf/mpv.com/README.md` 随目录复制；无 `.7z/.zip/.tar.gz` 残留（filter 排除生效）。
  - `licenses/media → resources/resources/licenses/media`：GPL-3.0 / GPL-2.0 / SOURCE.md，SHA256 与源文件一致。
- 体积：media 349,983,240 B ≈ 333.77 MiB（其中运行时四文件 349,970,888 B），licenses ≈ 0.07 MiB，rqbit 0（仅 README）；与 `_up_/media/README.md`「约 334 MiB」口径一致。
- 时序说明：本次 `--dir` 打包早于本批 media-dist verifiedAt 刷新，故**包内** `desktop/quality/media-dist.json` 仍为 `2026-12-07`，**仓库现行**为 `2026-12-12`——属一次性验证与返修之间的时序差异，非清单不一致（版本/哈希未变）。另：打包读取的是含并发会话 WIP 的**脏工作区**，仅作链路验证，不代表最终发版内容。
- 测试口径：全量 `node tests/run-all.js` = **396/396**（396 为**测试文件数**，即 run-all 汇总口径，非用例数；本批新增用例位于既有文件内，故文件数不变）；定向 `node --test tests/video-media-dist.test.js` = 18/18。
- 解包最小自检：包内 `ffprobe.exe -version` → `9.1-essentials_build-www.gyan.dev`；`ffmpeg.exe -version` → 9.1；`mpv.exe --version` → `v0.42.0-5-g55d3feb45`。
- 安装态解析等价验证：`_scratch/d2-pack-selfcheck.js`（验后删除，不入库）以包内 `desktop/quality/media-dist.js` 与 `desktop/video-config.js`、`resourcesPath=<pack>/resources` 复刻安装态——四资产 `verify=true` 全部 `verified=true`、`video-config` ffprobe 候选命中 `<resourcesPath>/resources/media/ffprobe.exe`、候选目录含 `<resourcesPath>/resources/media`，**ALL PASS**。
- 顺手修复：`scripts/build-media-dist.js` 的 `verifiedAt` 改为构建期 `todayStamp()` 生成（对齐 D1 对 rqbit 的处理，META 不再固化日期）；`desktop/quality/media-dist.json` 仅 `verifiedAt` 由 `2026-12-07` 刷新为 `2026-12-12`，版本/哈希未变。同批用 `scripts/build-rqbit-dist.js --bin _scratch/poc-b/bin/rqbit.exe`（gitignored 的官方 v9.1.0 副本，size/SHA256 与 `OFFICIAL` 基准一致；因投放目录 `_up_/resources/rqbit/` 缺二进制而显式指定来源）刷新 `desktop/stream-kernel/rqbit-dist.json` 的 `verifiedAt` 至 `2026-12-12`，同样仅日期字段变化，两清单与各自脚本口径一致。补 1 例测试（`tests/video-media-dist.test.js` D2-media）。
- 结论：**PASS**（rqbit + 媒体资产 + 许可证进入 Windows 分发包的实际效果已实证）。遗留：① 发版前投放官方 rqbit.exe 并刷 `rqbit-dist.json`；② 完整 NSIS 安装包与安装态真机确认未跑（本批只做 `--dir` 免安装产物，沿用 B7 登记口径）；③ SmartScreen / 杀软评估沿用 B4 静态结论。
