# 十期 · 真实 BT 完整播放实测与功能补齐计划（已定稿）

- 日期：2026-12-22
- 状态：**已收官；十期全部批次（H0/H1/H2/H3-C/H3-D/H3-E/H4）已完成**（结论与证据见 §7 与各 findings；本地 main ahead origin/main 87，未 push）——样本范围＝B（Blender CC-BY 短片 + archive.org PD 长片，见 §1）；删除语义＝维持自动删；功能＝预热/自动换源/存储上限；手动添加入口暂缓（由调度侧用本地 Torznab stub 注入候选面板测试）。
- 上游：九期 `2026-12-21-bt-leftover-and-live-test.md`（G0–G5 完成，未发布）；合法样本目录 `2026-12-22-bt-seed-catalog.md`
- 目标：用**真正可完整获取并整段播放**的 BT 种子（高清电影/短片），验证「完整播放」体验，发现缺陷，并按主人选择补齐功能。
- 合规边界：只用公共领域 / CC / 官方开源分发；不做盗版导航、不内置 PT。

## 0. 一句话思路

先解决「有没有能完整看完的种子」——公网有活跃 peer 且可完整下载的**开源/公共领域高清影片**；再围绕「整段观看」暴露问题（起播、seek、长时间稳定性、磁盘/内存、连播、结束处理）；最后按主人勾选的功能项开批实现。

## 1. 样本清单（已定：选 B＝Blender CC-BY 短片 + archive.org PD 长片）

H0 逐项核实下列候选的「可完整获取性」，最终确定 **3–5 部测试片单**（顺序即优先级，前者落选则顺延）：

| # | 样本 | 种子来源（infoHash） | 体积 / 形态 | 许可 | 测什么 |
|---|---|---|---|---|---|
| 1 | Big Buck Bunny 1080p | webtorrent-fixtures `bunny.torrent`（`af8f10f30bf9aefecf3686922bfa0d5bd290a395`） | 434,839,491 B；单 MP4，1080p30 stereo | CC-BY 3.0 | 完整短片链路基线（起播/seek/eof） |
| 2 | Sintel 4K | webtorrent-fixtures `sintel.torrent`（`c334138ef5bfc2d568ea7324e0e2a3a7ec229bdd`） | 5,490,455,272 B；单 MKV，x264/DTS + SRT | CC-BY 3.0 | 长时 + 高码率 + 多轨 + 字幕 |
| 3 | Internet Archive PD 长片 | archive.org 条目 magnet/.torrent（如 *Night of the Living Dead* 1968、*Plan 9 from Outer Space*） | 约 700MB–1.5GB；单文件 MP4/MKV，~90min | PD | 真正的「电影长片」整段观看 |
| 4 | Blender 官方在 archive.org 的发布条目（对照） | archive.org 上 Blender Foundation 影片条目（自带 magnet + HTTP 直链） | 同 #1/#2 | CC-BY 3.0 | **区分「BT 通道问题」与「内容本身问题」**（HTTP 直链取同一文件做校验对照） |
| 5 | （可选）本地生成对照片 | 本机 ffmpeg | 自制 | 自制 | 已知时长/分片的确定性基线。**H0 实测更正**：`_up_/media/ffmpeg.exe`／`ffprobe.exe`（9.1-essentials_build）可用（PATH 中仍无），已生成 20s/720p 基线 |

核实口径（H0 执行）：

- **可获取性**：tracker scrape（HTTP announce）有活跃 peer；或能从 swarm 实际取到数据。沙箱对 UDP/DHT 可能受限，若 swarm 不可用则如实记为 BLOCKED，不得据此断言应用缺陷（沿用九期 G2 口径）。
- **完整性**：能下到 100%，或**分段覆盖全片**且各段落点/字节范围可拼接核对（因「边看边删」不保留全片，见 §2-1）。
- **规格**：分辨率≥720p、时长≥5 分钟、音轨/字幕轨道数。H0 起可用 `_up_/media/ffprobe.exe` 直读全片（原「本机无 ffmpeg/ffprobe」的前提已作废）。
- **证据**：peer 数、下载速率、完成度、耗时、落点路径、体积峰值。

**完整播放判定标准（H0 产出，H1/H2 通用）**：① 全片连续播放无中断，或分段覆盖全程且时序无缝；② 任意位置 seek 后可恢复播放；③ 音轨/字幕切换生效（多轨片）；④ 暂停/恢复、快进正常；⑤ 全程内存与磁盘占用有界（记录峰值，不随播放时长单调增长）；⑥ 结束后按「边看边删」正确清理。

## 2. 现状与冲突（必须先决）

1. **边看边删 vs 完整播放**【已决：维持自动删，选 C】：完整观看测试期间若一播完就被删，则改为以**分段覆盖全程＋关闭/换源路径**核验为主，全片连续性用时序记录与分段证据拼接；不引入「保留」开关、不改删除语义。
2. **没有手动添加入口**：只能经 Torznab 索引器检索后点选。**测试通道（已定）**：H0/H1 起由调度侧搭一个**本地 Torznab stub 索引器**（仅服务 §1 片单），把候选直接注入详情页多源面板，绕开「无 UI 可粘贴 magnet」的限制；stub 属测试脚手架，不入库或按 .gitignore 隔离（见 §4-A）。
3. **预热暂缓**（C2 遗留）：起播/seek 有冷启动成本，影响长片体验（见 §4-C）。
4. qBt 默认禁用：完整下载回落不可用（除非自备 exe）。

## 3. 批次清单（H0–H4，长城式：每批独立对话、批末一次双子 reviewer、P1/P2 返修闭环、显式路径提交、保留并发 WIP）

- **H0 片单可用性核实与判定基线（只读批）**【已完成，结果见 §7】
  - 逐一核实 §1 候选：tracker peer 活跃度、能否实际取流（可受限下载，体积上限约 1.5GiB／次、总 ≤3GiB、单次 ≤15min，落 `_scratch/g-series/`）、规格（分辨率/时长/音轨）。
  - 确定最终 **3–5 部片单**与每部的证据模板（步骤/耗时/完成度/速率/落点/体积）。
  - 产出物：`docs/superpowers/plans/2026-12-22-bt-full-playback-h0-findings.md`（含判定标准确认、BLOCKED 项、真机复测建议）。
  - 边界：不改任何实现代码；可写文档与 `_scratch/`；完成后调度侧双子评审（文档+证据口径）。
- **H1 完整播放实测与缺陷修复**【已完成，结果见 §7】：用本地 Torznab stub 注入候选面板，按片单整段播放（全片或分段覆盖全程）；覆盖 seek 任意位置、暂停/恢复、快进、音轨切换（多轨片）、内嵌字幕；记录并修复崩溃/卡顿/泄漏/画质/eof 处理问题，补 vm 用例。依赖 H0。
- **H2 长时与压力**【已完成，结果见 §7】：超长片（Sintel 4K / PD 长片）、弱网限速、断点恢复（fromlast）、磁盘水位；非阻塞项登记。依赖 H1。
- **H3 功能实现（三个独立子批，各自提交＋双评）**
  - **H3-C 启用预热**【已完成，结果见 §7】：`ipc-video.getUrl` 透传 preload，起播前预取头尾；设计「未观看任务」的清理时机（超时/退出/eof），避免常驻垃圾。
  - **H3-D 自动换源自愈**【已完成，结果见 §7】：停滞/错误码命中时按候选池自动换源重试，次数可配（默认保守），失败给明确文案；与既有手动「换源重试」共用 `pickNextCandidate`。
  - **H3-E 存储上限与清理**【已完成，结果见 §7】：磁盘配额 + 最旧清理（仅清「未在播/已完成」任务），配额可配并默认保守；**不引入「保留」开关**（§2-1）。方向经主人拍板取 **A 彻底版＝默认落盘 + 配额**。
  - 依赖 H1/H2 的实测结论（阈值取自数据，不拍脑袋）。
- **H4 回归收口**【已完成，结果见 §7】：全量回归两种口径、CHANGELOG v0.1.5 补充、真机清单更新、遗留汇总与发布阻断对齐。

## 4. 功能项（已勾选：C / D / E；其余本轮不做）

- **A. 手动添加种子入口**【暂缓，不实现 UI】：设置或详情页「粘贴 magnet / 选择本地 .torrent」。主人指示：先测试，由调度侧用**本地 Torznab stub** 把片单候选注入详情页多源面板（见 §2-2）；本批不实现 UI，若 H1–H3 暴露出强需求再议。
- **B. 自动连播**【未选】：同一合集/剧集多文件或相邻种子播完接下一集（当前播完即删、无连播）。
- **C. 启用预热（C2 遗留）**【已选 → H3-C】：对选中候选预取头尾（内核 `streamUrl(...,{preload})`/`prefetch(hash)` 通道已具备，缺 `ipc-video.getUrl` 透传），降低起播/seek 冷启动；必须设计「未观看任务」清理时机（超时/eof/退出）。
- **D. 自动换源自愈**【已选 → H3-D】：卡住/停滞/命中失败码时按候选池自动换源重试（现为手动），重试次数可配且默认保守；复用 `torrent-playback.pickNextCandidate` 与 `QBT_ROUTE_REASONS`/`FALLBACK_ERROR_CODES` 判定口径。
- **E. 存储上限与清理**【已选 → H3-E，取「上限+清理」】：磁盘配额 + 最旧清理，仅清「未在播/已完成」任务，配额可配且默认保守；防长片/多任务占盘失控。**不引入「保留」开关**（§2-1），删除语义不变。
- **F. 完整观看模式（测试友好）**【未选】：测试期「看完不删」会把「边看边删」语义分叉，本轮不用；整段核验靠分段覆盖（§1）。
- **G. 播放体验项**【未选，按需再议】：断点续播（fromlast 强化）、片头跳过、速度/音量记忆。

## 5. 红线与风险

沿用仓库红线（显式路径/hunk 隔离、禁 `-A/-u/.`、stash/reset/push、每批一次双评、测试只增不减、远端不可信文本 textContent、IPC `{ok,data}/{ok,error}`、异步代次守卫）。风险与约束：

- 长片完整下载耗时/占盘：H0/H1 受限下载（≤1.5GiB／次、总 ≤3GiB、单次 ≤15min），落 `_scratch/g-series/`（已 gitignore），不留大文件入库。
- 4K 高码率对沙箱出口的压力：先在 H0 测链路与速率，达不到就降级到 1080p 片单并在 findings 中如实记 BLOCKED。
- 沙箱 UDP/DHT 可能受限：peer 活跃度用 tracker scrape 佐证，swarm 取流失败不得直接归因为应用缺陷（沿用九期 G2 口径），必要时登记「需真机/灰度机复测」。
- 「边看边删」下做整段核验：证据必须带时序与分段落点，删除后仍可复现（重跑步骤写清）。
- ~~本机无 ffmpeg/ffprobe~~【H0 已更正】：`_up_/media/{ffmpeg,ffprobe}.exe` 9.1 可用，规格探测走 ffprobe 直读；后续批次不得再按「无工具」设计。
- 并发会话仍在共享工作树改文件：提交一律 hunk 隔离、只提交本批文件。

## 6. 主人拍板记录

- **2026-12-22 首轮**：删除语义＝维持「边看边删」（选 C，不加保留开关）；功能＝预热（C）、自动换源（D）、存储上限（E）；未选自动连播（B）与体验项（G）；手动添加入口暂缓，改由调度侧本地 Torznab stub 注入候选面板测试。
- **2026-12-22 次轮**：样本范围＝**选 B**（Blender CC-BY 短片 + archive.org PD 长片；含 #4 HTTP 对照条目），计划据此定稿并开工 H0。

## 7. 进度回填

| 批次 | 状态 | 产物 / 关键结论 | 提交 |
|---|---|---|---|
| H0 片单核实与判定基线 | **已完成**（双评：无遗留 P1；P1×1/P2×7 已返修） | findings：`2026-12-22-bt-full-playback-h0-findings.md`。**结论**：① fixture `bunny.torrent`（private=true、无 tracker）与 `sintel.torrent`（0 seeds）不可用，改用 **WebTorrent 官方同内容种子**；② 最终片单＝Big Buck Bunny(`dd8255ec…`) → Tears of Steel(`209c8226…`) → Cosmos Laundromat(`c9e15763…`) → Sintel(`08ada5a7…`，1024×436，仅豁免分辨率，定位「长片＋多字幕」）＋本地基线 `gen-baseline.mp4`；四部均实测 **100% 下载 + piece 校验 + ffprobe 直读全片**（合计 1,198,038,451 B ≈1.12 GiB）；③ archive.org PD 长片/条目本机 DNS+HTTPS 不可达 → BLOCKED（需换网络复测）；④ 产品内核对官方 Sintel：首 peer ~5s、prefetch/中部 seek 均 206 正常，终态 live=17；⑤ 待复测：`remove` 回执 `{ok:false}`（记录缺 error/ms，需区分探针时序 vs 清理缺陷）、多文件 fileIndex（产品侧已有动态定位，不登记缺陷） | a031066（初版）+ b52818a（评审返修） |
| H1 完整播放实测与修复 | **已完成**（双评无 P1；P2×6 已返修闭环） | findings：`2026-12-22-bt-full-playback-h1-findings.md`。**结论**：① stub 注入后四片详情页候选面板 GUI 端到端实测全 PASS——click→首帧 BBB 14.3s／ToS 12.3s／Cosmos 20.0s／Sintel 16.5s，seek recover ~1.2s，eof 内核清理 5.06s、overlay 4ms；② 修复音轨切换桥接：mpv 属性白名单新增 `track-list/aid/sid` + preload 便捷面（getTracks/setAudioTrack/setSubtitleTrack）+ 4 例 vm 契约测（引擎侧 ac3 轨切换实测生效；渲染层无 UI 入口，登记为遗留）；③ remove 三态复测 9 轮 `{ok:false}` 未复现，另补 **Sintel 等价复测**（视频 fileIndex=6、remove 前 loadedSize=1,916,928、raw rem httpStatus=200／ok:true／deleted:true、随后磁盘 NO_DIR）→ 「非清理通道缺陷」定性撤销，H0 读侧失败归因未定；④ 全量回归 380/382（2 失败为并发会话 index-loader 钉桩 135≠134，与本批无关）；⑤ 遗留：音轨/字幕 UI 入口、外带字幕、preload 便捷面未经真机端到端复验（仅契约测）、抽样未覆盖整片连续播放/快进/资源峰值（留 H2） | e4207cf（实测收口）+ a93fcbf（评审返修） |
| H2 长时与压力 | **已完成**（无产品 P1/P2；工具修复 3 处 + 沿自 H1 的机制边界复现 1 条，均在 `_scratch`，未入库） | findings：`2026-12-22-bt-full-playback-h2-findings.md`。**结论**：① Sintel 官方种子 GUI 起播合并覆盖 **98.88%（0.13→878.08 s）、全程 0 次 >3s 停顿**，分段探针 **124/124 段连续覆盖、Σ==fileSize**（PASS，口径限 Range 契约＋拼接自洽，无字节级哈希）；② 主进程 RSS 159.99–162.78 MB（slope +0.307 MB/min，非单调），内核 RSS 78.8–258 MB 随下载升/eof 落，**落盘峰值恒 34,605 B**（dataDir 整树基线、含引擎配置文件，非媒体数据）；③ seek ±60s/回片头 ~1.21–1.22 s（同 H1 基线），跨远端大跳 tail_minus30 2.83 s，四跳全 ok；④ 断点恢复语义闭环：关闭后重进 fromlast=false 从 0 播、`addedBtihs`/tasks/store/diskBtihs 销账全空；崩溃重启 stream-index 残留 → stale 分支 `remove(btih,{deleteFiles:false})` 重加 cached=false（§4-G 未选，不判缺陷；**UseDisk=true 下该分支留孤儿目录 → H3-E 前置约束**）；⑤ **默认配置无落盘通道**：注入 `BitTorr.UseDisk=true` 后引擎读回仍 false；对照实验证明引擎要求 **`UseDisk`+`TorrentsSavePath` 双写**才生效（产品 `applyTorrserverDefaults` 仅 undefined 兜底、不覆盖已定义值，设置白名单亦不含），store `totalBytes` 恒 0 → LRU/配额无计量对象；机制探针证实整目录淘汰、locked 保护（12 MiB 上限下 2×10 MiB locked 仍占 20 MiB）、`put()` 内置即时 evict 可删刚写入的 unlocked 新条目；⑥ 弱网限速参数链通（DownloadRateLimit=262144 生效、prefetch/播放正常）但 control/limited 吞吐同为 0.156 Mbps，**未证明显式节流**；⑦ 预算：累计新增下行 **343,675,133 B ≈343.7 MB** 下限（129.2＋83.4＋48.5＋76.2＋4.2＋2.1 MB，未超 500 MB 目标）、单次最大 129 MB、单次实验最长 464 s；⑧ 遗留/BLOCKED：UseDisk=true 真实配额与孤儿行为、限速高速 swarm 对照、启动导航 −3 竞态、渲染层 UI 未覆盖、分段无字节级哈希 | 初版提交 `15a817a` 仅含 findings + 本行回填（无仓库代码改动）；评审返修另起新提交（仅两份文档，见 findings §8） |
| H3-C 预热启用 | **已完成**（双评无遗留 P1；P1×2/P2×5 已返修闭环） | findings：`2026-12-22-bt-full-playback-h3c-findings.md`。**结论**：① preload 透传链打通（渲染层镜像分片计划 → preload-video 白名单 → ipc-video handler → 内核 prefetch），默认关闭、不改默认体验；② 隔离对照实测（BBB/Sintel 各 3 次中位数）：开启后 click→首帧 **+1.9s／+5.9s**（min 口径 +0.4/+0.5s，n=3 样本有限）——预取发生在点击后 +8~11s（addMagnet 占大头）、可用窗口仅 3.4~23.7s 且与播放抢带宽，时间收益为负；与 H2「维持现状」一致；③ 「未观看任务」超时回收经返修收口：locked 不再一票否决，在播双闸（`_inPlayBtihs` + lastPlayedAt>0）保护在播，60s 节流、内核不可用只清索引幂等；④ 限额键此前未接线（P1）已修复并复测证实（压缩 26→5 片；有界下行请求 6MiB/接收 3MiB）；新增单次点击总量帽 32MiB；⑤ 遗留：设置面板无 preload UI（仅 localStorage 键）、引擎级 preload 不启用、真机 P2P 复测建议 | 4b44dcf（实现+findings）+ f0f3182（评审返修） |
| H3-D 自动换源自愈 | **已完成**（双评无遗留 P1；P1×1/P2×5 已返修闭环） | findings：`2026-12-22-bt-full-playback-h3d-findings.md`。**结论**：① 触发码取 `FALLBACK_ERROR_CODES` 真子集 `STREAM_METADATA_TIMEOUT`/`STREAM_STALLED`（其余走 C5.5 转 qBt）；停滞＝曾活动后连续 30s 无进展；默认 maxAttempts=2、退避≤10s、localStorage 开关与限额有界归一；② QA 四场景全 PASS（recover 死种→自动换源 57.8s 恢复；exhaust 次数耗尽明确文案；interrupt 手动中断无迟到加种；clean 无误触发）；③ 评审发现**判据类别错位**（以「下载无进展」推断「播放停滞」，H2 保留采样可复算误触发），已改双条件（下载＋播放 time-pos 双侧静默）、seek 抑制窗 8s，**默认开关改为关**（正面标定未完成前不默认开启）；④ 遗留：设置面板未接线、bar 的 `stalled` 事件未接管、弱限速＋假死 swarm 正面标定待做 | ea2ea8f + a234999（评审返修） |
| H3-E 存储上限与清理 | **已完成**（双评无 P1；P2×2 已返修闭环） | findings：`2026-12-22-bt-full-playback-h3e-findings.md`。**方向**：主人拍板 **A 彻底版＝默认落盘 + 配额**。**结论**：① 缺省即接管 `UseDisk=true` + `TorrentsSavePath=<userData>/StellaMedia/cache/stream` 双写（面板可手动关闭，非隐藏开关）；删除语义仍为「边看边删」，未引入「保留」开关；② 默认值：配额 8 GiB（＞实测最大单任务 5.49 GB＋留 4K 与数部 1080p 余量）、条目上限 20、磁盘余量 512 MiB；LRU 淘汰＝最久未播放＋locked∪在播双硬闸＋`put()` 自保护，另有 cleanupOrphans 与 deepCleanup（statfs 能力守卫）；③ QA 四场景全 PASS（cap-disabled / quota / default-on / pressure），返修补 off-probe 11/11（关闭态引擎回读确认、`save_to_db` 双口径重启清空实证）；④ **重大机制发现**：TorrServer 重启会清空未入库任务目录 → 落盘缓存生命周期＝单次内核会话（跨会话缓存与看门狗重启丢缓存已登记遗留）；⑤ `min(配额, 缓存上限)` 不变式已统一收口、回显不再分叉；测试 25 例全过、全量 383/385（2 失败为并发 WIP）；⑥ 遗留：真机 RSS 前后对照、设置页端到端点击验收留 H4 | 2daf065＋69508bf（实现）→ 475b0ee＋5c7fcba（评审返修） |
| H4 回归收口 | **已完成**（双评无遗留 P1；P1×1/P2×1 已返修闭环） | findings：`2026-12-22-bt-full-playback-h4-wrapup.md`。**结论**：① 两种口径回归——`run-all` 383/385；聚合默认并发 tests 3505/3498/3/4、串行 3507/3501/2/4；失败定性均为并发会话 WIP（index-loader 钉桩 135≠134）或环境性抖动（EADDRINUSE 3999、mtime 粒度排序），**本计划零引入真实失败**；② 修正计数模型（基线 3507；ppi 加载期塌缩使并发少 2）；③ CHANGELOG v0.1.5 纯新增 5 条；④ 真机清单 37 项（需真机 30／仍存在 7，含九期与长城·余烬补漏 10 项）；⑤ 发布阻断对齐：干净检出不可构建经 `git archive` 复跑 bundle 脚本 exit 1 坐实仍存在；字节复现需固定依赖快照后人工复算；钉桩归属「风格探测批」 | 3c1b357 → c0c3d7f（评审返修） |
