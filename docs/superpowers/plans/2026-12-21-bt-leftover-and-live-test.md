# 九期 · 遗留清理 + BT 种子实测计划（长城式）

- 日期：2026-12-21
- 状态：**待执行（G0 起逐批派发）**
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

## 4. 红线

沿用仓库与八期红线：显式路径提交、禁 `-A/-u/.`、stash/reset/push；保留并发 WIP（当前共享工作树大量他会话改动，一律 hunk 隔离）；每批一次双子 reviewer；测试只增不减；注释/文案中文；IPC `{ok,data}/{ok,error}`；远端不可信文本 textContent；探针/QA 一律跑在副本目录，不写主人真实 profile。

## 5. 风险

- 公网 P2P 出口可能被沙箱阻断（六期已 BLOCKED），G2 需备本地替代。
- 大文件（5.5GB）与长时连播耗时/占盘；用首片/限时策略，避免全量下载。
- seeder 客户端可能缺失；G0 需先确认，否则改用应用自身 TorrServer 互种（两个隔离实例）或 ffmpeg 样本+公共 tracker。
- 并发会话持续改共享文件（index-loader/package.json/desktop/ipc-video.js 等）；每批先 `git status` 枚举再隔离提交。

## 6. 待主人裁决（执行前或对应批次前）

1. qBt 无任务管理入口 + 默认启用：**已裁决（2026-12-22）→ 默认禁用**（`package.json stellaflixVideo.qbt.enabled=false`，`video-config` 缺省即禁用）；`download.*` 通道与三个 IPC handler 保留，供用户手动开启 / 未来最小任务管理入口（列表·进度·删除）。落点见 `2026-12-22-bt-live-g3-findings.md` §6-B。
2. 预热（C2）：启用（需设计未观看任务生命周期）/ 继续暂缓登记。**维持暂缓登记**（本批未裁决）。
3. geojson 约 2.56MB、`_archive` 约 211KB：**已裁决（2026-12-22）→ 从仓库删除**（G3 落实，逐个显式路径 `git rm`，共 24 个文件）。落点见 G3 findings §6-C。
4. 是否批准 G4 重打包（版本号是否升 0.1.5、是否发布）。**已裁决（2026-12-22）→ 只重打包核对**：允许本地干净 worktree 重建并核对体积/包内容；**不升版本号（保持 0.1.4）、不 push、不发 Release**。落点见 `2026-12-21-bt-live-g4-repackage.md`。

## 7. 执行进度

- **G0（已完成）**：样本清单 `tests/fixtures/bt-seed-manifest.json`；隔离 QA；基线 PASS（起播 6.85s / ±60s seek / eof 删 4.05s / 磁盘归零）。见 `2026-12-21-bt-live-baseline.md`。
- **G1（已完成，2026-12-22）**：本地 swarm 端到端实测五类场景全部 PASS（详情→候选面板→起播 / eof 删+播放层收起 / 多文件 fileIndex 选集 / BT→BT 换源删 / 退出即删）；修复 2 个实测缺陷（eof 后 bar/overlay 残留 P1、close 返回值契约 P2），新增 `tests/g1-lifecycle-regression.test.js`、`tests/g1-torznab-stub-contract.test.js`；登记 qBt 打包组合缺陷、多文件无 GUI 选集入口。详见 `2026-12-21-bt-live-g1-findings.md`。
  - 测试 seeder 决策：常驻 aria2c（每种子一进程并行做种；tracker 每 infohash ≥2 peer 门控）。
- **G2（已完成，2026-12-22）**：公网 swarm/弱网/大文件实测。**公网 P2P swarm 已连通、tracker/TCP(uTP) 路径已放行**；但 UDP tracker 手写探针实现有缺陷、DHT 未隔离验证，六期「UDP/DHT BLOCKED」改标注为 **「DHT 待隔离复测」**（Sintel/bunny 无声明 tracker，可能由 `DefaultTrackers`/`RetrackersMode=add` 注入公共 tracker，不能单独作 DHT 证据）。内核直连 Ubuntu 4.08GB（3.0s 元数据、约 2.0s 首 live peer、3.2s 首片；对 81,609,728 B 偏移取 512KiB 用时 1.7s）与 Sintel 5.49GB（3.0s 元数据/首 peer、约 9.6–11.3s 首片；对 54,904,552 B 偏移取 512KiB 用时 8.5s）均 PASS；bunny fixture 已是死 swarm（样本问题）。弱网以引擎侧 `DownloadRateLimit=256`KB/s（≈2Mbps）等效模拟：起播→seek 80% 恢复 34.5s、无卡死，内存峰值 80MB；本地 6 分钟 720p 长文件：起播 16.0s、seek 80% 恢复 0.42s、内存峰值 114MB、磁盘归零。未发现阻塞缺陷，本批零产品代码改动。移交 G5 项按 findings §3②/§5 枚举：真弱网（Clumsy/WinDivert）、真实家庭/办公出口、完整 GUI 公网起播 + 低码率整段连播、qBt 可用性链路与「转完整下载」、死种/慢源等待体验，另加 DHT 隔离复测。详见 `2026-12-21-bt-live-g2-findings.md`。
- **G3（已完成，2026-12-22）**：遗留代码清理批。修复 3 项必修：① UseDisk=true 退出清盘不彻底——`shutdownStreamRuntime` 改为停内核前经引擎 `client.remove(btih,{deleteFiles:true})`、失败保留记账、store 流目录与引擎 `TorrentsSavePath` 双目录兜底清扫；② `updaterInstallPending` 早退接入同一清理入口（`handleUpdaterInstallQuit` 有界清理，防循环）；③ `preload-video.js` qbt-list/qbt-files/qbt-progress 原取「显式登记保留」，后经主人裁决改为「qBt 默认禁用、通道保留」（见下）。可选小改（eof grace、尾部 `.TS`）与 accs.db/并发钉桩等登记不做。QA 同款 quit-cleanup（UseDisk=true）复验 PASS（退出后 downloads/cache-stream 均空），证据 `_scratch/g-series/evidence/g3-quit-cleanup.*`；新增 `tests/g3-leftover-cleanup.test.js` 7 例，相关 116/116，**全量首跑 375/378（3 失败，均他会话 WIP）**。提交 `5f66879`。详见 `2026-12-22-bt-live-g3-findings.md`。
- **G3 裁决落实（2026-12-22，主人拍板三项）**：A 多文件 GUI「选集」入口（≥2 视频文件显示；textContent；换文件复用 `stream.getUrl(btih,index,{fromlast:false})`；同 torrent 换文件不删任务，仅离开才回收）；B qBt 默认禁用（package.json/video-config/download-manager 固定码/preload 注释/设置文案）；C 删除 `public/data/boundaries` 3 个 geojson + `public/video/_archive` 21 个文件（共 24 个，逐个显式路径）。落点见 G3 findings §6；提交 `95b6dbb`。
- **G3 评审返修（2026-12-22）**：按评审清单落地 8 项——qBt 文案可执行化（不新增开关）、选集控件样式与滚动护栏、selectEpisode 时序/短路/越界/索引同步/失败恢复、qBt 查询通道禁用守卫、白名单 parity、退出清理 retained 引擎快照复核、文档口径统一（含 `_archive` 211KB、真机项补登）、updater 标志复位评估登记。**全量终跑 377/379（2 失败，均他会话 WIP）**。落点见 G3 findings §7。
- **G4（已完成，2026-12-22；评审返修已补正口径）**：干净 worktree（`.worktrees/g4-build` @ `7900dcf`）重打包核对。产物 `outputs/g4-repackage/Stellaflix-0.1.4-Setup.g4-rebuild.exe` = **241,848,018 B / SHA256 `F8436389…7E51`**。**主对照＝同配方 `3478e8a` 复算（248,540,583 B）：−6,692,565 B（−6.383 MiB；载荷层 −20.0 MiB，主要是世界 vendor/geojson/`_archive`）**；对已发布 v0.1.4（242,557,123 B）虽为 −709,105 B，但**不是纯净删除收益**——已发布包未现场跑 `npm run bundle`（0 个 `.bundle.js`、node_modules 781 文件/10.29MB），G4/复算含现场 bundle（29 个、2,285/26.23MB），G4 载荷实际大约 5.4MB、靠压缩显小。包内核验：cesium/deck.gl/maplibre/maptiler/world-*/`_archive`/boundaries geojson 全部缺席；文件名扫描仅 2 处命中且**均为良性**（`03-podcast-playlist-loaders.js` 歌词模块、`lighthouse-LdHzl7ha.js` Folia 图标 chunk）；torrserver exe 与 media 七资产（含 README.md）哈希 MATCH，licenses 三份 GPL 文本因 `core.autocrlf` 为 CRLF、归一后内容 MATCH；hearthere/tests/_archive 属**打包范围排除，非源码树删除**。**两项发布阻断（P1）：① `SFV_SCRIPTS` 五脚本未被 git 跟踪却被引用（干净检出不可构建，且已打进 g4-rebuild，合计 29,804 B）；② +5.706 MiB 字节不可复现（发版前须固定依赖快照并留存包内清单）。版本号保持 0.1.4，未 push、未发 Release。** 详见 `2026-12-21-bt-live-g4-repackage.md`。
- G5：未开始。
