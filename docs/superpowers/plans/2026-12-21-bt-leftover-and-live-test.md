# 九期 · 遗留清理 + BT 种子实测计划（长城式）

- 日期：2026-12-21
- 状态：**已执行（未发布）**（G0–G5 全部完成；**发布待主人批准**——当前 `package.json` 保持 0.1.4、不 push、不发 Release）
- 上游：八期 `2026-12-20-bt-torrentplayer-fusion.md`（C0–C5.5 已完成，未发布）＋六期 `2026-12-19-bt-torrserver-engine-swap.md`
- 主人指令：先处理遗留任务；设计 batch；**上网与 GitHub 搜索 BT 种子进行实测**，发现问题与缺失功能并更新测试；按长城提示词逐批调度（每批一次双子 reviewer）。
- 合规边界：仅使用**公共领域 / CC / 官方开源**内容做 swarm 测试；不做盗版资源导航与索引。

## 0. 输入：遗留清单（八期 §4.3 十条 + 六期遗留）

代码/行为类：① C2 预热暂缓；② qBt 无任务管理入口；⑤ `preload-video.js` 死白名单 `qbtList/qbtFiles/qbtProgress`；⑥ `makeAddParams` 已退役确认；⑦ eof 后播放层未自动收起；⑧ 尾部 `.TS` 判定误伤；⑨ 并发钉桩失败（他批收口）；⑩ 体积收益需重打包兑现。资产类：③ geojson 约 2.56MB；④ `_archive` 约 211KB。六期遗留：accs.db BasicAuth 明文落 dataDir；deleteFiles/drop/wipe 真机语义；公网 swarm/弱网/≥60GB/长时连播/GUI/SmartScreen/杀软/安装态。

## 1. 调研结论：合法测试种子样本（已核实可达）

| 样本 | 规模 | 来源 | 许可/性质 | 用途 |
|---|---|---|---|---|
| `alice.torrent` / `leaves.torrent` | 小（163KB / 362KB 内容） | GitHub `webtorrent/webtorrent-fixtures`（[仓库](https://github.com/webtorrent/webtorrent-fixtures)，MIT，内容 PD/CC） | 公共领域文本 | 快速起播/删除/错误路径基线 |
| `folder.torrent` / `numbers.torrent` / `lots-of-numbers.torrent` | 极小、多文件/子目录 | 同上 | PD | **多文件选集、子目录、fileIndex** |
| `bunny.torrent`（Big Buck Bunny） | 434MB | 同上（Blender Foundation）；内容可从 [download.blender.org](https://download.blender.org/peach/bigbuckbunny_movies/) 取 | CC-BY | 中等文件流式/seek/首尾预热 |
| `sintel.torrent`（Sintel） | 5.5GB | 同上（Blender Foundation） | CC-BY | 大文件顺序下载/长时连播（可选） |
| Ubuntu Server ISO | 3.8GB | 官方 [cdimage.ubuntu.com](https://cdimage.ubuntu.com/ubuntu-server/noble/daily-live/current/) | Canonical 官方 | 单大文件 + 官方 `.torrent`（若可得）/自建 magnet |
| 本地生成样本 | 可控 | ffmpeg testsrc（沿用五期 R2-2 骨架） | 自制 | 确定性基线（时长/码率已知） |

**结论**：fixtures 仓库覆盖「文本/多文件/子目录/中等/超大」全谱，且自带 `.torrent`（含 magnet），可在隔离 QA 中做**本地 seeder**（内容文件即种子数据）；公网 swarm 用 bunny/sintel/Ubuntu，出口受限则如实记 BLOCKED。搜索副产物：GitHub 上多为 README 示例 magnet（peerflix/DPlayer/torrent-cli 等），不作样本来源。

## 2. 目标

1. 把 §0 遗留逐条**闭环或明确登记**（代码类进 G3，资产类进 G5，产品类请主人裁决）。
2. 用真实种子在隔离环境跑**端到端长城实测**：详情→候选面板→起播→seek→选集→eof 删除→磁盘归零；qBt 自动回落；退出清盘。发现缺陷与缺失功能，**转化为新测试**（红线：测试只增不减）。
3. 不扩大重构范围；不改 product 版本号；重打包仅在 G5 评估后另行批准。

## 3. 批次（G0–G5，每批独立对话、批末一次双子 reviewer）

### G0 测试基建与基线（只读/脚本批，不改产品代码）

- 下载 fixtures 仓库 `.torrent` 与内容到 `_scratch/bt-fixtures/`（gitignored），用 `desktop/stream-kernel/btih.js` 或 `parse-torrent` 语义核对 infohash/magnet/文件列表，产出 `tests/fixtures/bt-seed-manifest.json`（含来源 URL、大小、infohash、许可）。
- 盘点本机可用作 seeder 的客户端（qBittorrent/aria2/transmission/bitcoind? 不；`where qbittorrent*`/`aria2c`），选定本地 swarm 方案（优先复用 R2-2 骨架：tracker + seeder + 隔离 userData）。
- 搭建隔离 QA：复制真实 library.db/配置到 `_scratch/g-series/qa-userdata`（不写主人 profile）；预置 stream-kernel 设置 `{mode:'on',defaultKernel:'torrserver'}`。
- 基线冒烟：隔离实例打开→影视首页→详情→Torznab 面板（可用本地 fixtures 生成的伪索引器或直接 magnet 注入）→起播本地 swarm→seek→eof 删除→磁盘归零；产出 `docs/superpowers/plans/2026-12-21-bt-live-baseline.md`（步骤/耗时/证据路径）。
- 完成标准：manifest 与基线文档落盘；脚本放 `_scratch/g-series/`（临时，结束时按需清理）；提交仅文档/测试 fixture JSON。

### G1 本地 swarm 端到端实测与问题修复

- 按基线跑三类样本：小文件（alice/leaves）、多文件（numbers/lots-of-numbers）、中等视频（bunny 或 ffmpeg 生成 300s）；覆盖：起播时延、±60s seek、选集切换、eof 自动删、边看边删磁盘归零、换源删除、关闭删除、退出即删。
- 记录问题清单（缺陷/缺失功能，按严重度），**在本批内修复阻塞级问题**并补测试；非阻塞项登记移交。
- 完成标准：问题清单+修复提交+新增/更新用例；隔离 QA 证据（截图/日志/时序 json）留档 `_scratch/g-series/evidence/`；全量回归（区分并发失败）。

### G2 公网 swarm 与压力场景实测

- 视出口放行情况跑 bunny/sintel/Ubuntu：起播、健康度（做种/速率）、Range seek、弱网（限速/丢包，可用 Clumsy/netem 类工具，Windows 用 Clumsy）、大文件（sintel 5.5GB 只做首片/seek，不全量下载）。
- 出口被阻断（UDP/DHT）→ 如实记录 BLOCKED 与证据，转「本地 swarm 模拟弱网/慢源」。
- 发现缺陷→修复+测试；缺失功能登记。

### G3 遗留代码清理批

- 逐条处理 §0 代码类：⑦ eof 后自动收起 bar/overlay（保留删除语义）；⑤ 死白名单（移除或加注释并保证 preload 契约测试通过）；⑧ 尾部 `.TS` 判定（改进或明确登记）；⑥ makeAddParams 退役口径确认；⑨ 推动/登记并发钉桩（若仍未收口则列出归属）；④/③ 登记待裁决（不动）。
- qBt UI（②）与预热（①）为**主人裁决项**：本批只落文档，不实现（除非主人已拍板）。
- 完成标准：每条有「已改/已登记」结论；相关用例；全量回归。

### G4 重打包评估与体积核对（视主人批准）

- 干净 worktree（HEAD=待发布提交）重建 `dist/Stellaflix-<ver>-Setup.exe`，与 v0.1.4 对比体积，核对包内不再含世界 vendor/模型、licenses/extraResources 完整、SHA256 记录。
- 若不批准重打包，则只出「体积收益预测 + 重打包步骤清单」。

### G5 回归收口与文档定稿

- 全量回归；CHANGELOG v0.1.5 从草稿转正式（若发布）或保持草稿；计划 §进度/真机/遗留回填；真机清单更新（含公网 swarm 结论）；提交。

## 4. 收口附册（G5 定稿）

### 4.1 执行进度表（G0–G5）

提交均在本地 `main`，**均未 push**。并发会话穿插提交（如 `84f5ca0` / `e81026d` / `3aca6b7` 等）不计入本期；计数口径以各批实测为准。

| 批次 | 提交号 | 内容 | 状态 | 评审结论 |
|---|---|---|---|---|
| G0 | `bd7b01b` / `5de2199` | BT 种子样本清单与本地 swarm 基线（测试基建，不改产品代码）：`tests/fixtures/bt-seed-manifest.json`（9 个种子，来源固定 commit + `torrentSha256`）、隔离 QA 副本、`baseline.js` 一条链 PASS（起播 6.85s / ±60s seek / eof 删 4.05s / 磁盘归零） | 已完成 | 评审返修闭环：清单来源固定、alice/folder CRLF→LF 定性、seeder 结论重定位为「测试选型」、基线门控对齐、隐私收敛、qBt 组合缺陷升级。见 `2026-12-21-bt-live-baseline.md` §7 |
| G1 | `fcf26bd` / `6d77b79` / `771410f` / `f09df85` / `3b0cfdc` | 本地 swarm 端到端实测五类场景（小文件 / 多文件 / 中等视频 / 换源删 / 退出即删）；修复 eof 后播放层残留（P1）与 `close()` 返回值契约（P2）；新增 `tests/g1-lifecycle-regression.test.js`、`tests/g1-torznab-stub-contract.test.js` | 已完成 | 评审返修闭环 8 项（eof 代次守卫、真实退出链证据、就绪门控 / verdict、删除失败记账、XML→RSS 2.0 措辞、契约测试驱动真 stub 等）；各场景 PASS/PLAY_OK，末次矩阵 PARTIAL 属 quit 落盘残留（后由 G3 修复）。全量 375/377，2 失败为并发钉桩 |
| G2 | `1904705` / `cff109c` | 公网 swarm / 弱网 / 大文件实测：出口诊断、内核直连 Ubuntu 4.08GB 与 Sintel 5.49GB（首片 + 远端 Range seek）、本地 6min 720p、2Mbps 限速等效弱网、死种错误路径；**本批零产品代码改动** | 已完成 | 评审返修闭环：结论降级（UDP tracker 手写探针有缺陷、DHT 改标「待隔离复测」）、顶层字段提取缺陷改以 timeline 为准、Ubuntu 官方种子登记、基线台账。见 `2026-12-21-bt-live-g2-findings.md` |
| G3 | `5f66879` / `2683050` / `bdfdca0` / `95b6dbb` / `6d1d403` / `f00c0c2` / `ea69748` / `f70a522` | 遗留代码清理：UseDisk=true 退出清盘双目录收口、updater 早退接入同一清理入口、qBt 三通道按裁决保留；主人裁决落实 A 多文件 GUI 选集入口 / B qBt 默认禁用 / C 删除 24 个孤儿资产（geojson 3 + `_archive` 21） | 已完成 | 评审返修闭环 8 项（qBt 文案可执行化、选集控件样式与时序、查询通道守卫、白名单 parity、retained 引擎快照复核、文档口径统一、updater 标志复位评估）；新增 `g3-leftover-cleanup` / `g3-multifile-selector`。全量首跑 375/378、终跑 377/379，稳定 2 失败均他会话 WIP |
| G4 | `da8d8eb` / `ead3bd4` | 干净 worktree 重打包核对（**不升版本、不 push、不发 Release**）：产物 `outputs/g4-repackage/Stellaflix-0.1.4-Setup.g4-rebuild.exe` = **241,848,018 B / SHA256 `F8436389…7E51`**；extraResources 13 项逐项哈希、禁件三层扫描、载荷分区归因 | 已完成 | 评审返修闭环：体积口径重写（主对照＝同配方 `3478e8a` 复算 **−6.383 MiB**；对已发布包 −0.676 MiB 非纯净收益）、证据修正、两项发布阻断升级、留档卫生。见 `2026-12-21-bt-live-g4-repackage.md` |
| G5 | 本批提交（本地 main，未 push） | 全量回归（378/380，2 失败均并发模块计数钉桩）；§4.1–§4.3 回填；CHANGELOG v0.1.5 草稿更新；真机 / 遗留 / 发布阻断汇总 | 已完成（文档批） | 无产品代码改动；**发布待主人批准** |

### 4.2 真机验证清单（汇总去重）

汇总八期 §4.2（含九期 G3 补登第 9/10 项）与 G1/G2/G4 findings 登记项，去重后如下。**除注明外，本沙箱环境不可得，须在真机（Windows + 安装包）验收。**

| # | 项 | 来源 | 本环境现状 / 可得性 |
|---|---|---|---|
| 1 | 导航只剩首页的入口可达性（首页↔详情↔播放↔返回无空白页、无死链） | 八期 §4.2-1 | 本环境不可得 |
| 2 | 设置齿轮布局与点击（`#sfv-stream-settings-btn` 避开宿主 44px 拖拽区、窄窗不重叠） | 八期 §4.2-2 | 本环境不可得（隔离 QA 以隐藏窗口为主） |
| 3 | 候选面板观感与推荐理由可读性（「推荐」徽标 / 固定枚举理由 / 远端标题 textContent） | 八期 §4.2-3 | 部分：伪索引器 `picker_rows` 已在隔离 QA 取证；真机观感待验 |
| 4 | 全局浮层跨页存活（切页不被 router 清空；`document.hidden` 拆 overlay 不删任务、恢复不自动重挂） | 八期 §4.2-4 | 本环境不可得 |
| 5 | eof / 关闭 / 换源删除时序（不弹「删/留」面板；qBt 完整下载任务不受影响） | 八期 §4.2-5 | 隔离 QA PASS（G1 五类场景）；安装包真机时序待验 |
| 6 | 退出即删清盘（`UseDisk=true` 下 `downloads` 与 `cache/stream` 均空、无脏索引） | 八期 §4.2-6 + G1-④ + G3-① | 隔离 QA PASS（G3 quit-cleanup）；真机安装态待验 |
| 7 | qBt 自动转连通与收尾（改密 / 连不上只回固定中文文案、任务列表可见、层 / bar 收起时机、同 magnet 去重、停滞可重试） | 八期 §4.2-7 + G2 §5 | 本环境不可得（qBt exe 缺失；**默认禁用后仅手动开启才生效**） |
| 8 | 公网 swarm（真实公网起播时间 / Range seek / 健康度） | 八期 §4.2-8 | 本环境已连通（G2：Ubuntu/Sintel 首片 + 远端 Range PASS）；真机固定网络复测待验 |
| 9 | updater 早退清盘时序（`quitAndInstall` 有界清盘先于安装器接管，退出后无残留、更新落地） | 八期 §4.2-9（G3 补登） | 本环境不可得（需 NSIS 安装器交互） |
| 10 | 多文件选集 GUI 观感（≥2 视频文件出现「选集」；长名截断 / 限高滚动 / 当前集高亮；切换失败可重试且不误删） | 八期 §4.2-10（G3 补登） | 桥级已验（fileIndex 取流互异 + 换文件不删任务）；GUI 观感待真机 |
| 11 | mpv / ffmpeg / ffprobe 随包投放与真机起播验收（首帧 / 连播 / seek / overlay 时序） | G1 §5 | 包内哈希 MATCH（G4 静态核对）；运行态待真机 |
| 12 | SmartScreen / 杀软 / 安装态对 overlay `--wid` 的影响 | G1 §5 | 本环境不可得（不可提权 / 交互） |
| 13 | 真弱网（Clumsy / WinDivert：丢包 5% / 延迟 / 抖动） | G2 §5 | 本环境不可得（本机无 Clumsy）；仅覆盖 2Mbps 带宽上限等效 |
| 14 | 真实家庭 / 办公出口 | G2 §5 | 本环境不可得 |
| 15 | 完整 GUI 公网起播 + 低码率整段连播 | G2 §5 | 部分：内核直连 PASS；完整 GUI 整段连播待真机 |
| 16 | 死种 / 慢源等待体验（默认 `metadataTimeoutMs=60000` / `stallTimeoutMs=90000` 预算体感与提示策略） | G2 §5 | 部分：加速轮 60.3s 触发且已 surfaced；默认预算体感待真机 |
| 17 | DHT 隔离复测（关闭 tracker / `DefaultTrackers` 单测 DHT，采集 `RetrackersMode` 实际取值） | G2 §5 | 本环境不可得（Sintel/bunny 无声明 tracker，不能单独作 DHT 证据） |
| 18 | 签名 / SmartScreen / 杀软、GUI 安装向导、`/D=` 静默安装、安装态 torrserver 解析与许可查看 | 六期 §9（B8-8/9/10）+ G4 §5.3 | 本环境不可得 |
| 19 | accs.db BasicAuth 明文处置（dataDir 收敛 / 退出清理 / ACL / 首启告知） | 六期 §10 + G3 §3 | **待主人裁决**；本环境不可得 |

### 4.3 遗留汇总（更新版）

代码 / 行为类：

1. **C2 预热暂缓**——内核侧 `streamUrl(...,{preload})` / `prefetch(hash)` 通道已具备，但 `ipc-video.getUrl` 未透传 preload，本期维持暂缓登记（未裁决启用）。
2. **qBt 无任务管理入口**——仍缺应用内列表 / 进度 / 删除 / 打开入口；默认禁用后 `download.*` 通道与三个 IPC handler 保留，供未来最小任务管理入口。
3. **尾部 `.TS` 判定误伤**——`desktop/torznab/quality.js` 末尾 `ts` 一律判 legacy、仅非末尾 `ts` 判 telesync；加二次确认规则易引入新误伤，G3 评估后维持登记不做。
4. **accs.db BasicAuth 明文**——TorrServer `--httpauth` 账户落 `<dataDir>/accs.db`，stop 不清理、Windows 无 0600 保证；处置待主人裁决。
5. **并发模块计数钉桩**——`bundle-modules` / `platform-login-removal` 现场 135 vs 钉死 134（`public/js/modules/03-beat/07-style-probe.js` 未跟踪），归属该模块维护者，须其补提交 / 补钉。
6. **bunny fixture 已是死 swarm**——样本群体消失（非产品缺陷）；公网实测优先官方 tracker 样本。
7. **死种 / 慢源等待体验**——默认 60s/90s 预算相对公网解析偏紧，错误会 surfaced；建议评估「更早提示 + 后台继续取种」策略。
8. **测试 seeder 依赖 aria2c 常驻**——测试基建选型（一种子一进程 + 每 infohash ≥2 peer 门控），不涉及产品改动。

资产 / 分发类：

9. **geojson 约 2.56MB**——已由 G3 裁决删除（3 个文件，逐个显式路径）。
10. **`_archive` 约 211KB**——已由 G3 裁决删除（21 个文件）。
11. **世界专属 vendor 约 16.29MiB + 孤儿模型约 1.25MiB**——源码树已删（八期 C5）。
12. **体积收益口径**——G4 兑现：主对照＝同配方 `3478e8a` 复算 **−6.383 MiB**；对已发布 v0.1.4 的 −0.676 MiB **不可比**（已发布包未现场 bundle、node_modules 更瘦，不能作为纯净删除收益）。
13. **许可文本行尾 CRLF**——三份 GPL 文本因 `core.autocrlf=true` 字节 MISMATCH、归一后 MATCH；如需一致可在 `extraResources` 前 LF 归一或构建机设 `core.autocrlf=false`。
14. **未独立解包安装包内 `app-64.7z`**——本环境无 7z，已用 electron-builder 同源载荷 `win-unpacked` 取证；如需更强证据可在有 7-Zip 的机器复算。
15. **G4 核对工具未沉淀为脚本**——本次体积 / 内容核对为一次性命令序列，建议在 `scripts/` 下沉淀（如 `g4-verify-package.js`）。
16. **`outputs/g4-repackage/latest.yml` 误发布风险**——其 size/sha512 指向未发布的 g4-rebuild 包；发布前须移出或改名（如 `latest.g4-rebuild.unpublished.yml`），只使用正式 `dist/` 的 `latest.yml`。
17. **`.worktrees/g4-build`（约 1.96GB）保留**——作为 G4 载荷核验唯一可复算现场，发版授权后清理其 `dist/`、`node_modules` 或整树移除。
18. **qBt exe 缺失 + 默认启用**——已收敛为「默认禁用，需自备 qBittorrent」（裁决 B），不再要求随包投放。
19. **UseDisk=true 退出清盘**——已修复（G3：停内核前经引擎 `client.remove(deleteFiles)` + 双目录兜底清扫）。
20. **updater 早退清盘**——已修复（G3：`handleUpdaterInstallQuit` 有界清理）。
21. **多文件 BT 无 GUI 选集入口**——已实现（G3 裁决 A），GUI 观感待真机（§4.2-10）。
22. **eof 后播放层未自动收起**——已修复（G1，eof 删除落地即拆 bar/overlay，含在途 / 失败守卫）。

### 4.4 发布阻断清单（发版前必须闭环）

1. **`SFV_SCRIPTS` 引用未跟踪脚本 → 干净检出不可构建**：`public/video/{anilist-calendar,calendar-store,calendar-enrich,anime-index,bangumi-mirror}.js` 五个文件未被 git 跟踪（HEAD 与 `3478e8a` 均无记录），却被 `public/index.html` 的 `SFV_SCRIPTS` 引用；缺失时 `npm run bundle` 直接失败。**且已打进 G4 本地产物（合计 29,804 B）**，故 g4-rebuild 也不能从提交复现。处置二选一：**A（首选）** 与对应并发会话确认归属后按显式路径补提交；**B** 若不随本版发布，则从 `index.html` 摘除 5 项并重建 bundle。完成后都必须重出安装包并复核 `bundle:check`。
2. **发版包不可字节复现（+5.706 MiB）**：同一提交 `3478e8a` 用同一配方在本次环境重跑得 248,540,583 B，与已发布 242,557,123 B 差 **+5,983,460 B（+5.706 MiB）**；叠加「已发布包未现场 bundle、node_modules 更瘦」的口径差，判据不足以断言哪一方代表正确发版内容。发版前必须固定依赖快照（lockfile + `node_modules` 快照 / 来源）与 bundle 生成口径，并在包内留存清单（`app-64.7z` 内文件清单 + `extraResources` 逐项 size/SHA256）；否则不得发版。
3. **并发模块计数钉桩待他批收口**：`tests/bundle-modules.test.js` / `tests/platform-login-removal.test.js` 现场 135 vs 钉死 134，因未跟踪 `public/js/modules/03-beat/07-style-probe.js`；归属他批补提交 / 补钉。

## 5. 红线

沿用仓库与八期红线：显式路径提交、禁 `-A/-u/.`、stash/reset/push；保留并发 WIP（当前共享工作树大量他会话改动，一律 hunk 隔离）；每批一次双子 reviewer；测试只增不减；注释/文案中文；IPC `{ok,data}/{ok,error}`；远端不可信文本 textContent；探针/QA 一律跑在副本目录，不写主人真实 profile。

## 6. 风险

- 公网 P2P 出口可能被沙箱阻断（六期已 BLOCKED；G2 实测 tracker/TCP(uTP) 路径已放行，DHT 待隔离复测）。
- 大文件（5.5GB）与长时连播耗时/占盘；用首片/限时策略，避免全量下载。
- seeder 客户端可能缺失；G0 需先确认，否则改用应用自身 TorrServer 互种（两个隔离实例）或 ffmpeg 样本+公共 tracker。
- 并发会话持续改共享文件（index-loader/package.json/desktop/ipc-video.js 等）；每批先 `git status` 枚举再隔离提交。

## 7. 待主人裁决（截至 G5：均已裁决 / 落实）

1. qBt 无任务管理入口 + 默认启用：**已裁决（2026-12-22）→ 默认禁用**（`package.json stellaflixVideo.qbt.enabled=false`，`video-config` 缺省即禁用）；`download.*` 通道与三个 IPC handler 保留，供用户手动开启 / 未来最小任务管理入口（列表·进度·删除）。落点见 `2026-12-22-bt-live-g3-findings.md` §6-B。
2. 预热（C2）：启用（需设计未观看任务生命周期）/ 继续暂缓登记。**维持暂缓登记**（本批未裁决）。
3. geojson 约 2.56MB、`_archive` 约 211KB：**已裁决（2026-12-22）→ 从仓库删除**（G3 落实，逐个显式路径 `git rm`，共 24 个文件）。落点见 G3 findings §6-C。
4. 是否批准 G4 重打包（版本号是否升 0.1.5、是否发布）。**已裁决（2026-12-22）→ 只重打包核对**：允许本地干净 worktree 重建并核对体积/包内容；**不升版本号（保持 0.1.4）、不 push、不发 Release**。落点见 `2026-12-21-bt-live-g4-repackage.md`。

## 8. 执行进度（原 §7；汇总表见 §4.1）

- **G0（已完成）**：样本清单 `tests/fixtures/bt-seed-manifest.json`；隔离 QA；基线 PASS（起播 6.85s / ±60s seek / eof 删 4.05s / 磁盘归零）。见 `2026-12-21-bt-live-baseline.md`。
- **G1（已完成，2026-12-22）**：本地 swarm 端到端实测五类场景全部 PASS（详情→候选面板→起播 / eof 删+播放层收起 / 多文件 fileIndex 选集 / BT→BT 换源删 / 退出即删）；修复 2 个实测缺陷（eof 后 bar/overlay 残留 P1、close 返回值契约 P2），新增 `tests/g1-lifecycle-regression.test.js`、`tests/g1-torznab-stub-contract.test.js`；登记 qBt 打包组合缺陷、多文件无 GUI 选集入口。详见 `2026-12-21-bt-live-g1-findings.md`。
  - 测试 seeder 决策：常驻 aria2c（每种子一进程并行做种；tracker 每 infohash ≥2 peer 门控）。
- **G2（已完成，2026-12-22）**：公网 swarm/弱网/大文件实测。**公网 P2P swarm 已连通、tracker/TCP(uTP) 路径已放行**；但 UDP tracker 手写探针实现有缺陷、DHT 未隔离验证，六期「UDP/DHT BLOCKED」改标注为 **「DHT 待隔离复测」**（Sintel/bunny 无声明 tracker，可能由 `DefaultTrackers`/`RetrackersMode=add` 注入公共 tracker，不能单独作 DHT 证据）。内核直连 Ubuntu 4.08GB（3.0s 元数据、约 2.0s 首 live peer、3.2s 首片；对 81,609,728 B 偏移取 512KiB 用时 1.7s）与 Sintel 5.49GB（3.0s 元数据/首 peer、约 9.6–11.3s 首片；对 54,904,552 B 偏移取 512KiB 用时 8.5s）均 PASS；bunny fixture 已是死 swarm（样本问题）。弱网以引擎侧 `DownloadRateLimit=256`KB/s（≈2Mbps）等效模拟：起播→seek 80% 恢复 34.5s、无卡死，内存峰值 80MB；本地 6 分钟 720p 长文件：起播 16.0s、seek 80% 恢复 0.42s、内存峰值 114MB、磁盘归零。未发现阻塞缺陷，本批零产品代码改动。移交 G5 项按 findings §3②/§5 枚举：真弱网（Clumsy/WinDivert）、真实家庭/办公出口、完整 GUI 公网起播 + 低码率整段连播、qBt 可用性链路与「转完整下载」、死种/慢源等待体验，另加 DHT 隔离复测。详见 `2026-12-21-bt-live-g2-findings.md`。
- **G3（已完成，2026-12-22）**：遗留代码清理批。修复 3 项必修：① UseDisk=true 退出清盘不彻底——`shutdownStreamRuntime` 改为停内核前经引擎 `client.remove(btih,{deleteFiles:true})`、失败保留记账、store 流目录与引擎 `TorrentsSavePath` 双目录兜底清扫；② `updaterInstallPending` 早退接入同一清理入口（`handleUpdaterInstallQuit` 有界清理，防循环）；③ `preload-video.js` qbt-list/qbt-files/qbt-progress 原取「显式登记保留」，后经主人裁决改为「qBt 默认禁用、通道保留」（见下）。可选小改（eof grace、尾部 `.TS`）与 accs.db/并发钉桩等登记不做。QA 同款 quit-cleanup（UseDisk=true）复验 PASS（退出后 downloads/cache-stream 均空），证据 `_scratch/g-series/evidence/g3-quit-cleanup.*`；新增 `tests/g3-leftover-cleanup.test.js` 7 例，相关 116/116，**全量首跑 375/378（3 失败，均他会话 WIP）**。提交 `5f66879`。详见 `2026-12-22-bt-live-g3-findings.md`。
- **G3 裁决落实（2026-12-22，主人拍板三项）**：A 多文件 GUI「选集」入口（≥2 视频文件显示；textContent；换文件复用 `stream.getUrl(btih,index,{fromlast:false})`；同 torrent 换文件不删任务，仅离开才回收）；B qBt 默认禁用（package.json/video-config/download-manager 固定码/preload 注释/设置文案）；C 删除 `public/data/boundaries` 3 个 geojson + `public/video/_archive` 21 个文件（共 24 个，逐个显式路径）。落点见 G3 findings §6；提交 `95b6dbb`。
- **G3 评审返修（2026-12-22）**：按评审清单落地 8 项——qBt 文案可执行化（不新增开关）、选集控件样式与滚动护栏、selectEpisode 时序/短路/越界/索引同步/失败恢复、qBt 查询通道禁用守卫、白名单 parity、退出清理 retained 引擎快照复核、文档口径统一（含 `_archive` 211KB、真机项补登）、updater 标志复位评估登记。**全量终跑 377/379（2 失败，均他会话 WIP）**。落点见 G3 findings §7。
- **G4（已完成，2026-12-22；评审返修已补正口径）**：干净 worktree（`.worktrees/g4-build` @ `7900dcf`）重打包核对。产物 `outputs/g4-repackage/Stellaflix-0.1.4-Setup.g4-rebuild.exe` = **241,848,018 B / SHA256 `F8436389…7E51`**。**主对照＝同配方 `3478e8a` 复算（248,540,583 B）：−6,692,565 B（−6.383 MiB；载荷层 −20.0 MiB，主要是世界 vendor/geojson/`_archive`）**；对已发布 v0.1.4（242,557,123 B）虽为 −709,105 B，但**不是纯净删除收益**——已发布包未现场跑 `npm run bundle`（0 个 `.bundle.js`、node_modules 781 文件/10.29MB），G4/复算含现场 bundle（29 个、2,285/26.23MB），G4 载荷实际大约 5.4MB、靠压缩显小。包内核验：cesium/deck.gl/maplibre/maptiler/world-*/`_archive`/boundaries geojson 全部缺席；文件名扫描仅 2 处命中且**均为良性**（`03-podcast-playlist-loaders.js` 歌词模块、`lighthouse-LdHzl7ha.js` Folia 图标 chunk）；torrserver exe 与 media 七资产（含 README.md）哈希 MATCH，licenses 三份 GPL 文本因 `core.autocrlf` 为 CRLF、归一后内容 MATCH；hearthere/tests/_archive 属**打包范围排除，非源码树删除**。**两项发布阻断（P1）：① `SFV_SCRIPTS` 五脚本未被 git 跟踪却被引用（干净检出不可构建，且已打进 g4-rebuild，合计 29,804 B）；② +5.706 MiB 字节不可复现（发版前须固定依赖快照并留存包内清单）。版本号保持 0.1.4，未 push、未发 Release。** 详见 `2026-12-21-bt-live-g4-repackage.md`。
- **G5（已完成，2026-12-22；文档批）**：全量回归 `node tests/run-all.js` **378/380**（2 失败均为并发模块计数钉桩：`bundle-modules` / `platform-login-removal` 现场 135 vs 钉死 134，因未跟踪 `public/js/modules/03-beat/07-style-probe.js`）；`npm run bundle:check` **通过**（合并载荷 + 17 段 / 135 个模块；视频 8 段 / 123 脚本）。回填 §4.1–§4.3、更新 CHANGELOG v0.1.5 草稿、汇总真机清单与发布阻断。提交见 §4.1（本地 main，未 push）。
