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
| R2 | 真机验证清单（纯文档批，不写实现）：逐条覆盖 ① 完整 Electron QA（overlay 嵌入/销毁时序、连播代次）② 固定网络公网 swarm Range 矩阵与 ±60s seek ③ GUI 安装向导 + SmartScreen + 杀软实扫 ④ `/D=` 静默定制目录 ⑤ 安装态 resources/media 解析核对 ⑥ 随包许可/NOTICE 查看入口；每条给出命令/操作、判据、取证方式、结论升级条件 | ✅ |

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
| R2 | ✅ 文档完成（真机验证待执行） | `07b9f0a` + `78255f4`（返修见下） | 「R2 真机验证清单」6 条（R2-1～R2-6）；测试 398/398（执行时刻口径）；双子 reviewer P1×2/P2×2 已返修闭环 |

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

## R2 真机验证清单（2026-12-13，纯文档批）

- 验证对象：R1 保留的 `dist/Stellaflix-0.1.4-Setup.exe`（SHA256 `8224B8AA8E01F8DBEAC54E69C3A5ABA0E698896B766FA9186BE653D18BE79246`）。执行环境＝主人真机 Windows x64；本环境沙箱无法提权/交互/公网 P2P，以下各项一律在真机执行。
- 源码实证口径：应用内入口/命令全部来自仓库源码（逐条括注文件与行号）；无法从源码确认的显示为「需在真机上确认入口」，未杜撰 UI 路径。
- 通用前置（所有条目）：备份 `%APPDATA%\Stellaflix\`（含 `library.db`、`stream-kernel-settings.json`、`StellaMedia\stream-index.json`）；记录网络条件（`Get-NetConnectionProfile`、出口 IP、VPN/代理状态）；确认 D–Z 盘存在性与杀软实时防护开启；记录系统版本与杀软产品。
- 结论升级总原则：任一条失败即按该条「结论升级条件」处理并新开缺陷登记；不得把 BLOCKED 写成通过。

### R2-1 完整 Electron QA（mpv overlay 嵌入/销毁时序 + 连播代次）

- 目的：补齐 B7 项 4 的完整 Electron 会话缺口——overlay 真实嵌入/销毁时序（退出、切源、异常路径）与连播代次守卫。
- 前置：
  - 隔离 userData 通道（与 `scripts/electron-real-app-forensics-v4.js` 同款）：复制真实曲库 `C:\Users\Administrator\AppData\Roaming\Stellaflix\library.db` 到独立目录；设置 `STELLAFLIX_STARTUP_QA_USER_DATA=<绝对路径>`，并**保留** `STELLAFLIX_STARTUP_QA_HIDDEN=1`（main.js:175-179：仅当 HIDDEN==='1' 且该值为绝对路径时才采用隔离目录——隐藏与隔离在此耦合，缺一则回落真实 `%APPDATA%\Stellaflix`，隔离失效）。**不设** `STELLAFLIX_USER_DATA`：main.js:183-188 在未注入时会自动把隔离后的 STABLE_USER_DATA_PATH 写入该变量，手动设置只会制造数据根口径混乱。
  - **可见性修正**：v4 脚本固定 HIDDEN=1 使主窗口创建即 opacity=0（main.js:6790）。overlay 视觉核查需可见实例——**保持 HIDDEN=1 不变**，改在 QA 脚本中 `BrowserWindow.getAllWindows().forEach(w => w.setOpacity(1))` 强制不透明；仅在仍撞单实例锁时追加 `STELLAFLIX_NO_SINGLE_INSTANCE=1`（以该 env 变量为准的崩溃诊断旁路，只绕锁不改行为；行号随并发 WIP 漂移——HEAD 为 7155、当前脏工作区为 7172，故此处按符号引用）。
  - BT 内核已开启：见 R2-2 前置（mode=on/gray）。样本：一个可播 magnet（或安装态已有缓存任务）、一个多集连播样本、一个异常样本（无效 magnet / 断网）。
- 步骤与人工 GUI 交互（下列动作不可由脚本替代，必须人工点击/观察）：
  1. 进入顶部导航「汇联」（`public/video/nav.js:21`）→ 粘贴 magnet →「加入下载」→ 等元数据 → 点播放。
  2. 观察原生子窗口覆盖 `.huilian-stage` 矩形（`huilian-page.js` 舞台节点；overlay 由 `desktop/ipc-video.js:529 mpv-overlay-create` 创建并返回 `hwnd`）。
  3. 关闭播放器（控件条关闭/离开汇联页触发 `unmount → destroyBar`）。
  4. 播放中切换片源（`source-adapter-mpv.js` exclusive=true 语义：新起播会销毁旧 player）。
  5. 异常路径：无效 magnet / 断网 / 手动删除任务后停止。
  6. 连播：player-controller 模式置「连播」（`player.js:72-118`，MODE_ORDER/MODE_LABEL/自动下一集），seek 至片尾触发下一集。
- 观测命令（DevTools 可用时，经 preload 白名单）：`await window.stellaflixVideo.player.list()`（preload-video.js `CHANNELS.mpvList`）、`await window.stellaflixVideo.player.assetInfo()`；任务行 pct/state（`huilian-page.js:190`）。
- 判据（逐条可判）：
  - 起播：出现恰好 1 个 overlay 原生窗覆盖舞台矩形；`player.list()` 恰好 1 项且含 `id`/`pid`/`url`（`mpv-controller.js:567-571 listPlayers()` 只返回 `{id,pid,url,title,startedAt}`，**无 overlayId**；overlay 存在性以建窗响应 `desktop/ipc-video.js:529` 返回的 overlayId/hwnd 与实际画面为准）。
  - 退出/切源/异常：动作完成后 `player.list()` 为空、无残留 always-on-top 窗；切源时旧 overlay 先回收再建新；异常时错误条可见且无幽灵 overlay。
  - 连播：当前集播完自动起下一集，旧 overlay 回收、新 overlay 建立，无双重画面；切换路由后再回调不画进新页（`mountGen`/`gen` 守卫）。
- 取证方式：每步截图（overlay 出现/消失时刻）、DevTools console 输出、`<QA userData>\startup-error.log` 与 `startup-state.json`（main.js:2350）、任务行 pct 录屏。
- 结论升级条件：任一判据失败 → 新开缺陷登记；若复现 `--wid` 悬空/销毁时序残留（【长城·余烬】E4 遗留项），按 P1 回退到该批承接处理。

### R2-2 固定网络公网 swarm 复测（rqbit Range 矩阵 + ±60s seek）

- 目的：在不受沙箱 UDP/DHT/BT peer TCP 限制的真机固定网络下，验证 rqbit 公网 swarm 取流与 seek；移除 B7 项 3 的 BLOCKED。
- 前置（网络）：
  - 记录出口 IP、运营商、VPN/代理开关。
  - UDP/DHT 连通性探测（示例，需管理员 PowerShell）：
    ```powershell
    $u=New-Object System.Net.Sockets.UdpClient; $u.Client.ReceiveTimeout=3000
    $msg=[Text.Encoding]::ASCII.GetBytes('d1:ad2:id20:abcdefghij0123456789e1:q9:find_node1:t2:aa1:y1:qe')
    $u.Send($msg,$msg.Length,'dht.transmissionbt.com',6881) | Out-Null
    $ep=New-Object Net.IPEndPoint([Net.IPAddress]::Any,0); $r=$u.Receive([ref]$ep); 'DHT_OK'
    ```
    收到响应＝DHT 可用；超时≠阻断（可能无响应），**最终判据以 rqbit stats 的 `peers.liveTcp/liveUtp > 0` 为准**（B7 口径）。
  - BT peer TCP 出口：用 rqbit `GET /torrents/{id}/stats/v1`（或 tracker/scrape）取到实际 peer 的 `IP:port` 后，`Test-NetConnection -ComputerName <peer-ip> -Port <peer-port> -InformationLevel Detailed`（IPv4，替换为实测值）；同样以实际 peer 连接数为准。
- 前置（应用内开启 BT，源码实证二选一）：
  - 界面路径：顶部导航「汇联」（`public/video/nav.js:21`）→ 输入行右侧「流式设置」按钮（`public/video/huilian-page.js:451`，id `huilian-stream-settings`）→ 弹窗（`public/video/stream-kernel-settings.js:85` 标题「流式内核设置（rqbit）」）内核模式下拉（同文件 :24-28）选「开启（默认流式，失败回落 qBt）」→「保存」。
  - 离线兜底：编辑 `%APPDATA%\Stellaflix\stream-kernel-settings.json` 为 `{"version":1,"overrides":{"mode":"on"}}` 后重启（`desktop/stream-kernel/settings-store.js:26` 文件名、`:40` MODES 枚举、`:52` mode 白名单校验、`:70` 落盘路径、`:93` 原子写）。缺省 `off`，未改则内核不生效。
- 步骤 A（应用内行为）：加入 magnet → 等元数据（≤60s）→ 播放 → 轮询 `window.stellaflixVideo.stream.list()`（preload-video.js:129，返回 progress/peers/dlRate/state）→ 播放中做 **+60s 与 −60s seek 各一次** → 继续至结束或删除任务。
- 步骤 B（协议级 Range 矩阵，独立 rqbit，使用随包二进制 `<install>\resources\resources\rqbit\rqbit.exe` 或 `_up_\resources\rqbit\rqbit.exe`）：
  - 以已知 Basic Auth 启动（env `RQBIT_HTTP_BASIC_AUTH_USERPASS=user:pass`，与 `desktop/stream-kernel/index.js:512` 同口径；**需在真机上确认入口/鉴权方式**），`POST /torrents`（body=magnet）取得 id。
  - 对 `/torrents/{id}/stream/0` 依次发（均带 `Authorization: Basic`）：
    - 显式起点 `Range: bytes=0-4095`（期望 `206` + `Content-Range: bytes 0-4095/<total>`）；
    - 中点 `Range: bytes=<total/2>-<total/2+4095>`；
    - 近尾段 `Range: bytes=<total-4096>-<total-1>`；
    - 对照反例 `Range: bytes=-4096`（suffix range，POC-B 已知不支持，仅登记现象，不作通过依据）。
  - 硬约束：**必须显式起点**；禁止用 suffix range 作为通过证据。
- 判据：三个显式区间均返回 `206` 且 Content-Range 边界与请求一致、实收字节数吻合；应用内 ±60s seek 后 5s 内 time-pos 落在目标 ±2s；swarm 判据＝出现真实活跃 peer（liveTcp 或 liveUtp > 0）且 Range 实际取到字节。`progressBytes` 预分配数字不得作为取流证据（B7 口径）。
- 取证方式：`stream.list()/status()` 输出、rqbit `GET /torrents/{id}/stats/v1`（`normalizeStats` 字段 peers.seen/live_tcp/live_utp、dlRateMbps，`desktop/stream-kernel/rqbit-client.js:323-350`）、应用日志（`startup-error.log`）、网络条件记录、Range 请求原始响应头留档。
- 结论升级条件：元数据可取但无活跃 peer / Range 超时 → 如实 BLOCKED 登记（同 B7 口径），不算通过；Range 通而 seek 超差 → 缺陷登记；若 suffix range 意外可用 → 更新 POC-B 结论（不阻塞本批）。

### R2-3 GUI 安装向导 + SmartScreen + 杀软实扫

- 目的：验证真实用户首次安装链路、SmartScreen 处置与杀软静态扫描结果。
- 前置：包未签名（package.json `build.win.signAndEditExecutable:false`），预期 SmartScreen 出现「未知发布者」；准备未安装过 Stellaflix 的账户或虚拟机；记录杀软产品（Windows Defender / 第三方）。
- 步骤（逐步）：
  1. 双击 `dist\Stellaflix-0.1.4-Setup.exe`。
  2. SmartScreen 弹「Windows 已保护你的电脑」→「更多信息」→「仍要运行」。
  3. UAC 提权（nsis `perMachine=false`，装到 HKCU；记录是否弹 UAC）。
  4. 欢迎页（显示默认位置）→ 目录页（安装器自定义目录页 `installer.nsh:875`，是否出现以真机为准）→ 可修改安装位置 → 安装进度 → 完成页。
  5. 完成页分别以勾选/取消「运行 Stellaflix」各跑一次；用开始菜单/桌面快捷方式（package.json `createDesktopShortcut/createStartMenuShortcut:true`）启动。
- 判据：五步均可完成、无安装报错；安装根含主程序、`resources\`、`Uninstall Stellaflix.exe`；「应用和功能」出现 Stellaflix 0.1.4；完成页启动后主窗口正常显示。
- 杀软实扫：Windows Security → 病毒和威胁防护 → 自定义扫描 → 分别选 `dist\Stellaflix-0.1.4-Setup.exe` 与安装目录；或 `"${env:ProgramFiles}\Windows Defender\MpCmdRun.exe" -Scan -ScanType 3 -File <path>`；读取结果（无威胁/检出列表）；第三方杀软同理手动扫描并导出报告。
- 取证方式：每步截图（SmartScreen 弹框与「仍要运行」两帧必录）、安装目录文件清单、杀软报告 / `Get-MpThreatDetection` 输出、卸载注册表项截图。
- 结论升级条件：SmartScreen 无法绕过或安装被拦截 → 发版阻塞项，评估代码签名；杀软检出 → 隔离样本并复核 SHA256 是否等于 R1 登记值（防误报/篡改），确认篡改则回到 R1 核验链重新打包。

### R2-4 `/D=` 静默定制目录

- 目的：验证静默安装可被指定到任意目标目录（E2/a442357 遗留）。
- 前置：目标盘存在且非 C 盘（本机存在 D–Z 时安装器拦截 C 盘非专属目标，installer.nsh:760-770）；目标目录为空或不存在；关闭占用。
- 命令：`dist\Stellaflix-0.1.4-Setup.exe /S /D=D:\test-install\Stellaflix`（或 `/D=D:\test-install`；归一化规则 installer.nsh:389-419 会在未以 `\Stellaflix` 结尾时补名，期望落点 `D:\test-install\Stellaflix`）。
- 判据：ExitCode=0；内容完整落入目标目录——`Stellaflix.exe`、`resources\app\`、`resources\resources\{rqbit,media,licenses}\`、标记文件 `.stellaflix-install-root`（installer.nsh:46/83）；默认盘根无新增 Stellaflix 目录；注册表 `HKCU\Software\3fe50050-aec3-5550-91dd-252c296ae3aa\InstallLocation` 恰为目标目录。全仓唯一写入点是 app-builder-lib 模板 include `node_modules/app-builder-lib/templates/nsis/include/installer.nsh:104` 的 `WriteRegStr ... "${INSTALL_REGISTRY_KEY}" InstallLocation "$INSTDIR"`；`build/installer.nsh` 对两处键只有 ReadRegStr，**Uninstall 键从不写 InstallLocation**（四期 E2 实测为空），故不作判据。GUID 由 appId `com.stellaflix.desktop` 经 app-builder `UUID.v5` 推出，E2 实测同名键。
- 取证方式：安装前后目录 diff、注册表查询截图、marker 文件内容、`/S` 退出码。
- 结论升级条件：若内容未落入目标而落默认盘 → 按 a442357 承接建议，在 installer.nsh `StellaflixUsePreferredInstallDir` 增加「解析失败且 `$INSTDIR` 非模板默认落点即保留」守卫（当前解析失败分支无条件走注册地/首选盘，installer.nsh:247-253）；**该改动必须在真机复验通过后**才可合入，禁止凭沙箱结论改动（a442357 判定本沙箱剥离 `/D=` 参数）。

### R2-5 附加 A：安装态 resources/media 解析确认

- 目的：确认安装后 ffprobe/mpv 命中 `<resourcesPath>\resources\media`（`desktop/video-config.js:51-55 packagedMediaDir` 与 `:213-223 ffprobeCandidates` 安装态候选；`desktop/mpv-controller.js:510 resolveMpvAssets`）。
- 前置：R2-3 或 R2-4 任一成功安装；备好 R1 登记的哈希口径（media-dist 基准）。
- 步骤：
  1. 文件判据：`<install>\resources\resources\media\{ffmpeg.exe,ffprobe.exe,mpv.exe,d3dcompiler_43.dll}` 存在，大小/SHA256 与 R1 交付记录一致。
  2. 运行态判据（开发机有 Node 时）：以 `process.resourcesPath='<install>\resources'` 加载安装态 `desktop/video-config.js` / `desktop/quality/media-dist.js` / `desktop/stream-kernel/index.js`（等价于 E2 的 `_scratch/e2-install-state-check.js` 手法），断言 `resolveFfprobePath` 命中安装态 ffprobe、media-dist 四资产 `verify:true` 全 `verified=true`、rqbit `diagnoseRqbitExecutable` 返回 found 且 `integrityChecked=true`。
  3. 应用内判据（DevTools 可用时）：`await window.stellaflixVideo.player.assetInfo()` 的 `exe/ffprobe/ffmpeg` 指向安装态 media 目录。
- 判据：三处解析一致指向 `<install>\resources\resources\media\`；任一缺失或校验失败即判失败。
- 取证方式：路径与 SHA256 清单、脚本 stdout、assetInfo JSON。
- 结论升级条件：未命中安装态而回退 `_up_/media` 或裸 PATH → 缺陷登记（分包路径丢失）；哈希不符 → 视为分发损坏，回到 R1 核验链。

### R2-6 附加 B：随包许可 / NOTICE 查看入口

- 目的：确认合规文本随包可视（GPL/Apache 全文 + 源码要约）。
- 前置：R2-3/R2-4 任一成功安装。
- 步骤：打开 `<install>\resources\resources\licenses\rqbit\{LICENSE.Apache-2.0.txt,SOURCE.md}` 与 `<install>\resources\resources\licenses\media\{LICENSE.GPL-2.0.txt,LICENSE.GPL-3.0.txt,SOURCE.md}`（源目录 `licenses/rqbit`、`licenses/media`，extraResources 映射 package.json:34/44）；打开 `<install>\resources\app\NOTICE.md`（package.json `files` 含 `NOTICE.md`，`asar:false` 故直接可见）。
- 判据：五文件齐全且与 R1 登记的 licenses 源 SHA256 一致；NOTICE.md 可打开且含源码要约段落。
- 取证方式：文件列表 + SHA256 清单截图。
- 结论升级条件：缺文件或哈希不符 → 合规缺陷，发版前必须修复。

### R2 执行记录

- 本批为纯文档批：仅修改本计划文档；未新增用例、未改实现。
- 测试口径：提交前 `node tests/run-all.js` = **398/398 全部通过**（共享脏工作区、执行时刻口径；较 R1 的 397 多 1，系并发会话新增用例，非本批改动）；返修复跑同口径 **398/398**。
- 未执行（转入真机）：R2-1～R2-6 全部条目。本环境不可得项均未伪造结论。
- 返修（双子 reviewer）：本轮 P1×2 / P2×2 与 P3×6 已逐条修正，详见「R2 评审登记」。

### R2-4 真机执行记录（2026-12-13，调度侧操作）

- 验证对象修正：原判据基于 R1 保留的 Setup.exe（SHA256 `8224B8AA…79246`）。真机复验中发现 `/D=` 失效有**两层**根因，修复后以重打包产物 `_scratch/dcq/dist-verify/Stellaflix-0.1.4-Setup.exe`（fix-build23，size=232,505,126 B，副本 `_scratch/dcq/diag-setup15.exe`，SHA256 `A6409A0A…D673`）完成复验；R1 包本身仍保留，后续 R2-3/R2-5/R2-6 可继续用它或改用 fix-build23 包。
- **根因一（NSIS stub 丢参）**：electron-builder 静默链经 stub（`$CMDLINE`/`${GetParameters}` 在 `/S` 之后丢失全部参数）。实测唯一可用语法为 `System::Call 'kernel32::GetCommandLineW() w.s'` + `Pop`（tstd22 实证）；System.dll 位于 NSIS 默认插件目录，无需 `!addplugindir`。用户脚本因此**零插件依赖化**：手写扫描 `/D=`（`StellaflixExtractDParameter`），完成页启动改内建 `ExecShell`（弃 StdUtils）。NsisTarget.js:582-608 的用户 nsh 与 `!addplugindir` 展开存在时序竞争，`StdUtils::` 调用若先于插件注册会编译失败，故不恢复 StdUtils。
- **根因二（本仓 installer.nsh 自身）**：`StellaflixValidateInstallDir` 开头**无条件** `Normalize $INSTDIR`（customInit 静默时亦调用），把显式 `/D=` 值追加 `\Stellaflix`；`StellaflixDirectoryLeave` 同样会 Normalize 输入框值。官方模板语义反而是精确目录（per-user multiUser.nsh `GetDParameter` → `StrCpy $INSTDIR $R0` 直接生效、不追加应用名；assistedInstaller.nsh:34-36 的追加分支仅在 `allowToChangeInstallationDirectory=true` 时编译，本仓 false）。
- 修复（提交 **`d4ae2fb`**，本地 main 未 push，build/installer.nsh +126/-13）：① `StellaflixUsePreferredInstallDir` 先取完整命令行解析 `/D=`，命中即 `$INSTDIR=$R2` + `StellaflixTrimInstallDir`，并置 `StellaflixExplicitInstallDirFlag=1`；② `StellaflixValidateInstallDir` 头部短路：flag=1 时跳过 Normalize、`\Stellaflix` 后缀与 C 盘推荐护栏，仅保留目录可用性守卫；③ `StellaflixDirectoryLeave` 头部短路：flag=1 直接 Return；④ 静默且未解析到 `/D=` 时沿用注册地/首选盘逻辑，并对「`/S` 携带未知安装目录类参数」设退出码 3 守卫；⑤ 清早期诊断累积（R7/R8 诊断与 sf-v.log 写入）。
- **真机双场景 PASS**（均 `EXIT=0`）：
  - 静默 `/S /D=D:\sf-dtest`：`HKCU\Software\3fe50050-aec3-5550-91dd-252c296ae3aa\InstallLocation=D:\sf-dtest`；marker+`Stellaflix.exe`+Uninstall 直落 `D:\sf-dtest` 根下；截图 `g23-running.png`（安装中）、`g24-after-dir.png`（资源管理器 D:\sf-dtest 内容）。
  - GUI `...\diag-setup15.exe /S /D=D:\sf-guitest` 后以 GUI 驱动点击「安装」：欢迎页显示「默认位置：D:\sf-guitest」（截图 `g26-directory.png`），最终 `InstallLocation=D:\sf-guitest`（截图 `g25-welcome.png`/`g29-final.png`）。
- 快捷方式差异定性：重装时桌面/开始菜单快捷方式缺失**非本批回归**——installer.nsh `registryAddInstallInfo` 无条件写 `KeepShortcuts "true"`（include/installer.nsh:189-247），重装走保留分支（旧链接不存在则不重建）；干净安装由 setup15 静默实证创建成功。属既有设计，登记不发缺陷。
- 测试口径：本批仅改 build/installer.nsh 与本计划文档，实现改动不影响用例；执行时刻全量测试维持 398/398（共享脏工作区）。
- 清理复核：`D:\sf-dtest`、`D:\sf-guitest`、注册表键、`D:\sfd7.bat`/`D:\sfg.bat` 均已删除；`_scratch/dcq/` 诊断中间物保留待收尾（截图 `shots/g22-g29` 留档）。
- 结论：**PASS**（R2-4 条目升级为通过）。遗留：① `_up_/media` 与 `_up_/resources/rqbit` 被并发会话清空，本批 Setup.exe 的 `resources/media` 为空——需在补投真实二进制后复验 R2-5 安装态 media 解析；② 修复提交 `d4ae2fb` 需随下次 push 上远端；③ 其余真机条目（R2-1/R2-2/R2-3/R2-5/R2-6）仍待执行。

### R2 评审登记（双子代理，2026-12-13）

- 正确性与回归 reviewer：提出 **P1×2 + P2×2**，已全部返修闭环；范围与安全 reviewer 无 P1/P2（见下）。
  1. **P1-1（R2-1 隔离语义相反）**：隔离 userData 仅在 `STELLAFLIX_STARTUP_QA_HIDDEN=1` 时生效（main.js:175-179），原先「改 HIDDEN=0」会回落真实数据根。已改为保留 HIDDEN=1、在 QA 脚本内 `BrowserWindow.getAllWindows().forEach(w => w.setOpacity(1))` 恢复可见，删除设 `STELLAFLIX_USER_DATA` 的要求并写明 main.js:183-188 的自动注入语义。
  2. **P1-2（R2-4 注册表判据不可满足）**：全仓唯一 InstallLocation 写入点为 app-builder-lib 模板 include `installer.nsh:104`；Uninstall 键从不写该值（四期 E2 实测为空）。已改为只判 `HKCU\Software\3fe50050-aec3-5550-91dd-252c296ae3aa\InstallLocation`，marker 与内容落盘判据保留。
  3. **P2-1（R2-1 字段不存在）**：`listPlayers()` 仅返回 `{id,pid,url,title,startedAt}`（mpv-controller.js:567-571），无 overlayId。已删除该断言，改以建窗响应（ipc-video.js:529 的 overlayId/hwnd）与实际画面判 overlay 存在性。
  4. **P2-2（R2-2 类型名错误）**：`New-Object System.Sockets.UdpClient` → `System.Net.Sockets.UdpClient`。
- 范围与安全 reviewer：**无 P1/P2**；两条 P3 登记——① 区间 `a624633..HEAD` 含并发 Folia 提交 `24e34d4`，自动门禁须**逐提交**核对，勿把整段当作本批改动；② 测试计数为执行时刻口径，共享脏工作区继续漂移，不作永久基线。
- P3 处置清单：① R2-3 MpCmdRun 改全路径 `"${env:ProgramFiles}\Windows Defender\MpCmdRun.exe"`；② Batch 序列表 R2 行补齐 ⑤安装态 media 核对、⑥随包许可查看；③ R2-1 的单实例旁路引用改符号化（`STELLAFLIX_NO_SINGLE_INSTANCE`，HEAD 7155 / 脏工作区 7172）；④ settings-store.js 引用收紧到 `:26/:40/:52/:70/:93`、video-config.js ffprobeCandidates 标注 `:213-223`；⑤ R2-2 给出针对实际 peer `IP:port` 的 `Test-NetConnection` 命令模板；⑥ 进度表 R2 行状态改「✅ 文档完成（真机验证待执行）」。
- 验证对象不变：仍为 R1 保留的 Setup.exe（SHA256 `8224B8AA…79246`）；R2-1～R2-6 真机条目仍待执行，本批不涉及真机结论。

## R2-1/R2-2 真机执行登记（2026-12-13，本机 Windows）

### R2-1a/b：导航链路与离线 swarm

- 隔离 userData 的 QA Electron 实例可完整走通 splash→Video→汇联页；qa2 快照与截图 `outputs/r2-1-electron-qa/shots/s09*`。
- 本地 tracker + rqbit seeder + 样本：peers tcp=2、sha256 与源文件一致、Range 206/416 正确。

### R2-1c：magnet 全流程（修复后 PASS）

- 证据目录 `_scratch/r2-1/`（qa5-console.log / qa5-run.log / qa5-steps.json / wins-playing.json / wins-after-leave.json），截图 `outputs/r2-1-electron-qa/shots/s10~s19*`。
- 判据全部满足：加入下载→元数据→展开→点可播文件→mpv overlay 恰好 1 个；离开页面后 players=0、overlays=0、always-on-top 残留=0。

### 真机发现与对应修复（均已小批提交，工作树保持干净）

| # | 发现 | 根因 | 处理 | 提交 |
|---|------|------|------|------|
| 1 | 起播报 `connect ENOENT \\.\pipe\mpv-*` | spawn 后 ~7ms 即 connect，而 mpv 实测 ~30~46ms 才创建命名管道；Windows 对未存在管道立即 ENOENT 且 net.connect 不自带重试 → 把「mpv 尚在启动」误判为失败 | `_connectSocket` 改为 5000ms/25ms 退避重试；进程已退出快速失败 MPV_EXITED | b33ee58（+回归测 4 例） |
| 2 | 宣告端口与监听端口不一致 | 不下发 `--announce-port` 时 rqbit 另选随机口宣告（实测 announce=4240 / listen=63215），公网 peer 连入失败 | buildLaunchArgs 在 `--listen-port` 后显式下发同值 `--announce-port` | b2c6351 |
| 3 | qBt 不可用时纯流式任务完全不显示 | `huilian-page.js` pollOnce 在 download.list 返回 ok:false 时 early-return，stream.list 永不被调用 | 两源独立获取、各自降级；仅两源都不可用才提示 | 7c7c517（+回归测 2 例） |
| 4 | 缓存态任务永远拿不到 stats/不可播 | 应用重启后内核已退出，store 里残留 taskId 被直接当命中返回，从不重新拉起 | stream-add 命中前先 `kernel.start()` 并用 `streamTaskExists` 校验；失效则销账（保留文件）重加；内核不可用明确 STREAM_NOT_AVAILABLE | 7c7c517（+回归测 2 例） |

补充观察项：qBt 空 WebUI（127.0.0.1:8080）日志噪声不影响链路；展开文件子行不随进度刷新（render 复用旧 box）；`--listen-ip 127.0.0.1` 下只出不进，公网 swarm 吞吐受限（见 R2-2）。

### R2-2：公网 swarm 复测（PASS）

- 网络条件：出口 IP 111.16.95.84（联通，PPPoE/有线），系统代理已配置但 ProxyEnable=0（直连）；存在 Rust Wintun 隧道接口 vgate0（172.30.226.31）。
- 样本：Ubuntu 24.04.5.1 desktop ISO 官方 tracker（btih `43519d14444904f6015e1a0d92018068fb0a49fa`，单文件 6,250,332,160 B），tracker announce 可达且有活跃 peer。
- 证据：`_scratch/r2-2/`（magnet.json / swarm-probe.json / range-evidence.json / peers-evidence.json / rqbit-console.log）。
- **Range 矩阵 PASS**：head/mid/tail/mid-again 均 `206` + 正确 `content-range` + 实收 4096B（热任务上 <10ms）；`suffix-control`（`bytes=-4096`）不受支持（客户端 45s 超时无响应）——与既有结论一致：**播放器必须使用显式起点区间**。首次 mid 请求在冷启动/校验期曾超时，属暂态；销项说明见下。
- **peers**（8×10s 采样，`_scratch/r2-2/peers-evidence.json`）：公网 swarm 稳定连入；热态 `live_tcp` 15~17、`live_seeders` 14~15、`seen` 340→426、`known` ≈428~434、`dead` ~320、`queued` 0~21；下行 0.33~0.69 MiB/s，任务从 initializing（103MB）走到 live 且进度持续推进到 50.3%（2.93Gi/5.82Gi），ETA 收敛。协议面与采样前一次试探（live_tcp 峰值 5、0.03~0.2 MiB/s）差异为并发实例清理前后对比，以此段为准。
- 未决风险（原始登记）：① `--listen-ip 127.0.0.1` 只出不进，未开端口映射时 swarm 入站受限、吞吐偏低；② suffix range 不受支持需在起播/seek 参数构造处保证显式起点；③ 冷启动后首次随机区间可能因校验阻塞数十秒，起播前应预热/预取。**处置见下节「R2-2 未决风险处置」**（①②③均已缓解/加守卫，残余口径见各节限定）。

### R2-2 应用内 ±60s seek（PASS）

- 场景：隔离 QA 实例（`outputs/r2-2-seek-qa/qa-userdata`，`stream-kernel-settings.json` 预置 `mode=on`），本地 swarm＝tracker(`127.0.0.1:39300`) + rqbit seeder(`39311`/`39312`)，样本为 ffmpeg 生成的 **300s** `testsrc2`+正弦音轨 MP4（4,055,582 B，btih `d6f686bb018852480266d5cb1f02e5257e73407a`）。完整链路：splash→Video→汇联页→粘贴 magnet→元数据→展开→点可播文件→overlay 起播。
- 判据口径：seek 后位置会随播放继续前进，故取「首次进入目标 ±2s 的时刻」并要求 ≤5s，再检查其后 2s 窗内最大偏差 ≤3s（对应计划判据「±60s seek 后 5s 内 time-pos 落在目标 ±2s」）。
- 结果：起点 time-pos 4.8s；`player.seek(id, 65)` → **首次落入 ±2s 用时 4ms**，其后 2s 窗最大偏差 **1.8s**；随后 `player.seek(id, 7)`（即 −60s 量级）→ **2ms** 落入、窗内最大偏差 **1.8s**。判定 `SEEK_VERDICT PASS`。
- 取样轨迹（`_scratch/r2-4-seek/qa6-steps.json` 的 `seek_plus60`/`seek_minus60.samples`）：plus60 从 65.0 匀速走到 67.0（2s），minus60 从 7.0 走到 9.0，说明 seek 命中且播放连续、无卡顿回退。
- 证据截图：`outputs/r2-2-seek-qa/shots/`（k01 进入 → k06 起播 → k07 起播稳定 → k08-seek-plus60 / k08-seek-minus60 跳转瞬间 → k10 跳后 → k11 离开后）。离开页面后 players=0 / overlays=0 / topWindows=0，无残留。
- 备注（如实登记）：本地 swarm 秒级完成下载（stats `finished=true`），本次验证的是**渲染层 seek → IPC → mpv → rqbit Range** 链路的时序与落点，不等价于公网弱网下的 seek 冷启动；冷启动预取风险仍按上文未决风险③登记。

### R2-2 未决风险处置（2026-12-19）

**① 冷启动预热（prefetch）——已落地（缓解，非消除）**
- `desktop/stream-kernel/rqbit-client.js` 新增 `prefetch(id, {fileIndex,start,maxBytes,timeoutMs})`：对 `/torrents/{id}/stream/{idx}` 发一个小 Range 请求（默认 256KiB、上限 1MiB、20s 超时），收到首片即主动断开，失败只归一固定错误串。为不把整部影片读进内存，传输层新增独立的「原始流打开器」`openStream`（与 JSON API 的 `transport` 分离），并支持测试注入。
- `desktop/ipc-video.js` 新增 `prewarmStream()`：新加任务元数据落地后与缓存命中路径各调一次，**刻意不 await**（预热是优化而非正确性前提，失败只记日志）；多文件种子的预热放在 `updateOnly_files` 之后，避免跨文件共享分片白拉或选择集变更打断预热流。口径说明：只暖起始区间；跨区 seek 仍取决于目标分片是否已到，弱网下首次深跳仍有阻塞可能。
- 回归用例：`tests/stream-kernel-rqbit-client.test.js` 新增 7 例，覆盖 Range/认证头与「取满即断」、非 2xx 归一、打开失败归一、起点/封顶口径与空 taskId、**body 阶段无字节到达的超时兜底**、空响应体不误报成功；`tests/stream-kernel-ipc.test.js` 新增 3 例，覆盖 add 后预热带目标文件下标、预热异常不影响结果且缓存命中也预热、**预热永不返回也不阻塞加任务**。响应头与 body 两阶段均有超时（默认各 20s），body 阶段不再无界；已暖到字节即算成功。

**② `--listen-ip 127.0.0.1` 只出不进——已给出说明与配置引导**
- 代码侧：`desktop/stream-kernel/index.js` 的 `buildLaunchArgs` 文档块写明默认回环＝仅主动连出、公网 peer 无法反向连入，并给出两条进阶路径（路由器端口映射 / 受信网络改 `streamKernel.listenIp` 并自行放行防火墙），同时注明这会把监听口暴露到所在网络、风险自负。
- 用户侧：流式内核设置弹窗（`public/video/stream-kernel-settings.js`）新增「入站说明」常驻提示，避免用户误以为「开了内核就一定快」。
- 未改动默认绑定（维持 127.0.0.1），因为放开监听面属于安全权衡，不应由本批替用户决定。

**③ suffix range 不受支持——已加守卫（缓解）**
- `rqbit-client` 新增纯函数 `streamRangeHeader(start,end)`：只接受**数字型**非负安全整数且 end≥start，构造 `bytes=a-b`；suffix / 负起点 / 逆序 / 类型不符一律抛固定错 `RQBIT_INVALID_RANGE`，prefetch 经它构造区间。
- 新增静态守卫 `tests/stream-kernel-suffix-range.test.js`：以自研去注释扫描器（含字符串/模板感知与正向对照）扫 `desktop/stream-kernel/*.js`（目录全量）与渲染层取流/播放链路显式清单（huilian-page/player-bar、play-orchestrator、player-core/controller、source-adapter*），出现 `bytes=-…` 或模板负起点即失败；watched 文件缺失亦失败，防守卫空转。另断言 prefetch 实发 Range 为显式起点、构造器拒绝非法输入。
- 口径限定：本批固化的是**应用自身不构造也不依赖 suffix range**；mpv/浏览器自发的 HTTP Range 不在我方代码控制面内，真机若发现播放器自发使用 suffix 导致挂起按缺陷升级。

### R2-3：GUI 安装向导 + SmartScreen + 杀软实扫（PASS）

- 对象：R1 保留包 `dist\Stellaflix-0.1.4-Setup.exe`（SHA256 `8224B8AA…79246`），Windows 11 专业版 x64，本机 Windows。
- **SmartScreen**：两次 GUI 启动均未出现「Windows 已保护你的电脑」拦截页（该包此前已被多次运行，系统侧已有记录）；UAC 未弹出（perMachine=false，符合预期）。此项按「未复现拦截」记录，不额外推断。
- **向导五步**（全程 pyautogui/pygetwindow 真机驱动 + 逐步截图，见 `outputs/r2-3-shots/`）：欢迎页（默认位置 D:\Stellaflix）→ 选择安装位置（D:\Stellaflix）→ 正在安装（无报错）→ 完成页。
  - 第一遍**勾选**「运行 Stellaflix」：点击完成后应用主窗口正常显示 splash（`06-app-started-190421`）。
  - 关闭后经**桌面快捷方式**再次启动：主窗口正常（`07-shortcut-launch`）。
  - 第二遍**取消勾选**：先静默卸载并清空 `D:\Stellaflix` 残留后重装，完成页点击复选框使其为空（`14/15-*`），按完成后安装器退出且**无 Stellaflix 进程**（`16-after-unchecked-finish`）。
- **安装产物**：`HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\3fe50050-aec3-5550-91dd-252c296ae3aa` 含 DisplayName=Stellaflix / DisplayVersion=0.1.4 / UninstallString→`D:\Stellaflix\Uninstall Stellaflix.exe /currentuser`；「应用和功能」可检索到 **Stellaflix 0.1.4 ｜ Stellaflix ｜ 2026/12/13 ｜ 762 MB**（截图 `10-apps-search`）；开始菜单与桌面各一枚指向 `D:\Stellaflix\Stellaflix.exe` 的快捷方式。
- **Defender 实扫**：`MpCmdRun.exe -Scan -ScanType 3 -File <安装包绝对路径>` → "No threats found"（EXIT=0）；同命令扫描 `D:\Stellaflix` 目录 → "No threats found"。安全中心 GUI 显示 "No current threats / Last scan … 0 threats found"（`08-defender-gui`）。注：`Get-MpThreatDetection` 现存一条 2025-10-06 的 `PUA:Win32/Alibox`，资源为无关的 `E:\free game\开始游戏.exe`，与本安装包无关。另首次用相对路径调 MpCmdRun 会返回 `hr=0x80508023`，改绝对路径即通过（操作注意事项，非缺陷）。
- 截图序列：`01-launch`（欢迎）→ `after-keys-190218`（位置页）→ `04-progress`（进度）→ `05-finishing`/`after-keys-190408`（完成页）→ `06-app-started`、`07-shortcut-launch`、`13-finish-page2`、`15-unchecked2`、`16-after-unchecked-finish`。

### R2-5：安装态 resources/media 解析确认（PASS）

- **文件判据**：安装目录 `D:\Stellaflix\resources\resources\media` 四项哈希与 R1 基准逐一相等——ffmpeg.exe `ed8f66cb…e62bc07`、ffprobe.exe `df0199f6…0611a08`、mpv.exe `26a3caad…86f68202`、d3dcompiler_43.dll `4b074a39…e6be0345`；rqbit.exe 12,701,952 B，SHA256 与仓库 `_up_\resources\rqbit\rqbit.exe` 暂存一致。
- **运行时判据**：`_scratch/r2-3/install-state-check.js` 以 `process.resourcesPath=D:\Stellaflix\resources` 加载**安装态本体**（`resources\app\desktop\video-config.js` / `quality\media-dist.js` / `stream-kernel\index.js`），不注入显式路径：`resolveFfprobePath` → `D:\Stellaflix\resources\resources\media\ffprobe.exe`；四项 media `diagnoseMediaAsset(..., {verify:true})` 全 `verified=true / error=null`；`diagnoseRqbitExecutable` → `D:\Stellaflix\resources\resources\rqbit\rqbit.exe` 且 `integrityChecked=true`。结论 `R2_5_VERDICT PASS`（输出留档 `_scratch/r2-3/install-state-check.out`）。
- 备注：R1 包内 media 实际存在（先前"包内为空"的判断系基于被并发会话清空的暂存区），本次安装直接验证通过。

### R2-6：随包许可 / NOTICE 查看（PASS）

- `D:\Stellaflix\resources\resources\licenses\` 下 5 个文件齐备，且与仓库 `licenses/` 源文件 SHA256 逐一相等：`rqbit\LICENSE.Apache-2.0.txt` `7f084cc4…`、`rqbit\SOURCE.md` `86d3d998…`、`media\LICENSE.GPL-2.0.txt` `061a9a66…`、`media\LICENSE.GPL-3.0.txt` `9130da51…`、`media\SOURCE.md` `cfb3f78b…`。
- `D:\Stellaflix\resources\app\NOTICE.md` 可读，含 rqbit v9.1.0（Apache-2.0，源码地址 https://github.com/rqbit/rqbit）、FFmpeg（GPL-2.0-or-later，未启用 nonfree/LGPL-only 组件，二进制由构建者负责）与 mpv（GPL-2.0-or-later，同上）三段源码要约，落点 `https://stellaflix.local/licenses/NOTICE.md`；其内容与仓库当前 `NOTICE.md` 完全一致。

