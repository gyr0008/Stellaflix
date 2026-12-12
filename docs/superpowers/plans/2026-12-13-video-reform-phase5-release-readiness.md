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
| R1 | 安装包重建与资产核验：`npx electron-builder --win`（直接调用以跳过 `bundle:check`，事后补跑门禁）→ 包内 `resources/resources/{rqbit,media,licenses}` 存在性与哈希逐一核对 → 隔离目录实跑包内二进制 `--version`（ffprobe/mpv/ffmpeg）→ 实测体积（Setup.exe / win-unpacked / 较 0.1.2 增量）→ **保留 Setup.exe 并登记 SHA256** 供主人真机验证使用，其余中间产物核对后清理；结果写入本文档 | ✅ |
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
| R1 | ✅ 完成 | `75c15fa` + `fe8da6a` | Setup.exe 232,486,183 B，SHA256 `8224B8AA…79246`；包内资产哈希全 PASS；隔离实跑三 exe 版本正确；测试 397/397（执行时刻口径）；双子 reviewer 无 P1/P2 |
| R2 | ⬜ | | |

## R1 交付记录（2026-12-13）

- 环境与命令：Windows x64、Node v24.18.0、electron-builder 26.15.3、Electron 42.4.1。执行 `NODE_OPTIONS=--use-system-ca npx electron-builder --win`（直接调用以跳过 `bundle:check`；target 取自 `package.json` 的 `build.win.target=nsis x64`）。首跑即成功（exit=0），未触发 EBUSY 重试；日志关键行：`packaging platform=win32 arch=x64 electron=42.4.1 appOutDir=dist\win-unpacked` → `building target=nsis file=dist\Stellaflix-0.1.4-Setup.exe` → `building block map`。
- 门禁补跑：`npm run bundle:check` → 合并载荷 + 17 段 / 133 个模块、video 11 段 / 148 个脚本，产物与源码逐字节一致（builtAt 分别 2026-12-12T18:00:02Z / 11:37:35Z），exit=0。**PASS**
- 产物登记（供主人真机验证）：`dist/Stellaflix-0.1.4-Setup.exe` size=**232,486,183 B**（约 221.72 MiB），SHA256=**`8224B8AA8E01F8DBEAC54E69C3A5ABA0E698896B766FA9186BE653D18BE79246`**。同批 `.blockmap`（242,888 B）、`latest.yml`（349 B）、`builder-debug.yml`（8,830 B）核对后已删（见清理复核）。
- 落盘核对（`dist/win-unpacked/resources/resources/`，逐一与仓库基准比对）：
  - `rqbit/rqbit.exe` size=12,760,064 B、SHA256=`9fb0c0dbe63ea7ca04611039e0244e570d115e79d3a0d4ac2bba22b9d80f3cbc` = `desktop/stream-kernel/rqbit-dist.json` 基准。**PASS**
  - `media/ffmpeg.exe` `ed8f66cb…bc07`(110,590,976 B)、`ffprobe.exe` `df0199f6…1a08`(110,374,912 B)、`mpv.exe` `26a3caad…8202`(124,523,008 B)、`d3dcompiler_43.dll` `4b074a39…0345`(4,481,992 B)，与 `desktop/quality/media-dist.json` 逐项相符；随附 `fonts.conf`/`mpv.com`/`README.md`。**PASS**
  - `licenses/{rqbit,media}/` 五文件逐文件与 `licenses/` 源 SHA256 相同（rqbit：Apache-2.0.txt `4c65353c…d44d`、SOURCE.md `415670d2…036c`；media：GPL-2.0.txt `edaef632…33f6`、GPL-3.0.txt `3972dc97…6986`、SOURCE.md `7ed10953…ab6e`）。**PASS**
- 隔离实跑：把包内 media 三件 exe 复制到临时目录 `_scratch/r1-verify/bin/` 后执行——`ffprobe -version` → `9.1-essentials_build-www.gyan.dev`；`ffmpeg -version` → `9.1-essentials_build-www.gyan.dev`；`mpv --version` → `v0.42.0-5-g55d3feb45`（built Nov 8 2026，libplacebo v7.387.0，FFmpeg N-128607-g1ddef7d76）。三件均正常输出，无缺 DLL 报错。
- 体积实测：Setup.exe 232,486,183 B ≈ 221.72 MiB；`win-unpacked` 总字节 819,548,495 B ≈ 781.58 MiB；media 四资产合计 349,970,888 B ≈ 333.76 MiB。较 0.1.2 历史包（117,206,995 B ≈ 111.78 MiB）增量 **+115,279,188 B ≈ +109.94 MiB（+98.4%，比值 1.984）**——增量主体为 media 四资产与 rqbit/许可证/代码增量。未超发版预算口径，无需另立裁剪批。
- 口径披露（如实）：本 Setup.exe 系从**含并发会话 WIP 的脏工作区**直接 electron-builder 产物，只证明「打包链路可用 + 分发资产正确进包且哈希一致」，**不代表可从提交复现的发版内容**；`dist/` 内产物均 gitignored、未入库。杀软/GUI 安装向导/SmartScreen 本环境不可得，一律归 R2 真机清单，未伪造结论。
- 清理复核（删除前 `Test-Path` 全为 True，删除后全为 False）：已删 `dist/win-unpacked`、`dist/Stellaflix-0.1.4-Setup.exe.blockmap`、`dist/builder-debug.yml`、`dist/latest.yml`、`_scratch/r1-verify/`（含构建/核对/实跑日志与二进制副本）；**保留** `dist/Stellaflix-0.1.4-Setup.exe`（True）。`dist/` 现仅剩 0.1.0–0.1.2 历史 Setup 及其 `.blockmap`、0.1.4 Setup.exe 及 2026-09 的 `winunpacked-builtin*`/`builder-effective-config.yaml`（非本批残留，未动）。
- 测试口径：全量 `node tests/run-all.js` = **397/397 全部通过**（共享脏工作区口径；较计划记载基线 396 多 1，系并发会话新增用例，非本批改动）。本批仅改本计划文档，未新增用例、未改实现。
- 结论：**PASS**——NSIS 安装包重建成功，包内 rqbit/media/licenses 资产存在性与哈希全部核对通过，三件 exe 隔离实跑版本号正确，体积与增量如实登记；Setup.exe 已保留待主人真机验证。遗留（转 R2 真机清单）：GUI 安装向导、SmartScreen、杀软实扫、`/D=` 静默定制目录。

### R1 评审登记（双子代理，2026-12-13）

- 正确性与回归 reviewer：**无 P1/P2**。文档数字现场复算全部一致（Setup 大小/SHA256、MiB 换算、增量与比值）；哈希链三方闭合（暂存源 = 清单基准 = extraResources 映射）；提交范围干净；测试口径核对为「R1 执行时刻 397/397 真实，评审时刻因并发新增未跟踪模块瞬态 396/398、并发修复后 398/398」。
- 范围与安全 reviewer：**无 P1/P2**。两提交仅含计划文档；`git rev-list --objects --all` 过滤二进制=0；`.gitignore` 覆盖 dist 与 `_up_` 投放件；显式 pathspec 提交无反证；不可得项均未写成通过。
- P3 登记：
  1. 测试基线随并发会话漂移——以「共享工作区口径、如实报告当时计数」继续登记，勿把任一计数当永久基线。
  2. 证据边界：`win-unpacked` 已清理，其总字节与包内 licenses 逐文件哈希不可直接复验；现有证据=暂存源=清单基准+extraResources 映射，三方一致；如需强证据，可在真机装包后补一次包内核对（并入 R2 清单）。
  3. 并发会话旁证缺口：`public/vendor/folia/assets/subtitleOverlayLayout-CgroAjP4.js` 被删且无同名新哈希对应物（其余 43 个均成对），属 Folia 会话 WIP，由其收口自查，非 R1 所致。
  4. 远端观察：origin/main 停在 `867de63`，本地 ahead=2（`75c15fa`/`fe8da6a`），由调度侧补推。
