# 十期 H4 · 回归收口（findings 与汇总）

- 批次：十期计划 `2026-12-22-bt-full-playback-plan.md` §3-H4
- 日期：2026-12-26
- 状态：**已完成**（文档批：无产品代码改动；两种口径全量回归 + CHANGELOG v0.1.5 补充 + 真机清单 + 发布阻断对齐）
- 起点：`HEAD = 1a5a9d6`（H0/H1/H2/H3-C/H3-D/H3-E 均已收口）
- 隐私边界：全程只读源码树与 `_scratch/`；未读 `%APPDATA%` 真实 profile，未新增任何种子下载。
- 说明：计划文档 §7 的 H4 行与头部状态按调度约束由调度侧回填，本文不改计划文件。

---

## 1. 全量回归（两种口径）

两种口径都在**共享脏工作树**上执行（并发会话在 `desktop/*`、`public/*`、`tests/*`、`public/js/index-loader.js` 等处有未提交 WIP），结论只代表该时刻工作树。

### 1.1 口径① 文件级：`node tests/run-all.js`

结果：**通过 383 / 总 385，失败 2**。

| 失败文件 | 断言 | 现场值 | 钉桩值 |
|---|---|---|---|
| `tests/bundle-modules.test.js` | `paths.length` | 135 | 134 |
| `tests/platform-login-removal.test.js` | `modulePaths 实数与钉桩一致` | 135 | 134 |

`run-all.js` 逐文件另起进程串行执行（`spawn(process.execPath, [file])`，`PER_FILE_TIMEOUT_MS=90s`），因此不存在跨文件端口/全局态竞争——这也解释了为何聚合口径多出的失败在本口径消失（见 §1.3）。本轮复跑留档：`_scratch/h4/run-all.log`（与两种聚合口径日志同目录、命名对称）。

### 1.2 口径② 聚合：`node --test tests/*.test.js`

同一命令在默认并发与 `--test-concurrency=1` 下各跑一次，均留存完整日志于 `_scratch/h4/agg-concurrent.log`、`_scratch/h4/agg-serial.log`：

| 运行方式 | tests | pass | fail | skipped | 失败构成 |
|---|---|---|---|---|---|
| 默认并发 | 3505 | 3498 | 3 | 4 | 2 个模块计数钉桩 + `platform-playlist-import`（加载期 EADDRINUSE） |
| `--test-concurrency=1` | 3507 | 3500 | 3 | 4 | 2 个模块计数钉桩 + `b4-stability-recovery-guard`（加载期断言失败） |

两次运行的标称总数不同（3505 vs 3507）**不是用例数量变化**，而是 Node 测试运行器对「加载期就崩掉的文件」仍登记 1 个文件级失败单元、却不登记其内部子用例；该现象只在文件含子用例时才拉低标称总数：

- 基线取串行的 **3507**。`b4-stability-recovery-guard` 内部没有任何 `node:test` 的 `test()` 注册用例，其加载成败不影响总数，故串行总数就是基线。
- 默认并发下 `platform-playlist-import` 在加载期因 EADDRINUSE 崩溃，其内部 **3** 个子用例塌缩成 **1** 个文件级失败单元：3507 − 3 + 1 = **3505**，比基线少 2。
- 串行运行为 **3507**，与记录一致：该轮 `b4-stability-recovery-guard` 虽也在加载期断言失败，但没有子用例可丢，总数不变。

本地对照验证：`b4-stability-recovery-guard.test.js` 全文无 `node:test` 引用、无 `test(...)` 注册（仅顶层顺序调用自定义 `testXxx()` 函数）；`platform-playlist-import.test.js` 恰有 3 条 `test(`。因此「加载期失败的文件按 1 个失败单元计」只适用于**含子用例文件的塌缩**，不能据此推出「底层用例总量恒为某一定值」。

### 1.3 失败逐一定性（可复核证据）

**A. 模块计数钉桩 135 ≠ 134（两种口径都失败，稳定复现）——归属：并发会话未提交 WIP，非本计划引入。**

证据链：

1. `git show HEAD:public/js/index-loader.js | grep -c style-probe` → **0**；工作树 `public/js/index-loader.js` → **1**。
2. `git diff -- public/js/index-loader.js` 中唯一新增行是 `'js/modules/03-beat/07-style-probe.js',`。
3. `git ls-files --error-unmatch -- public/js/modules/03-beat/07-style-probe.js` → 无输出（**未跟踪**）；该文件仅存在于共享工作区。
4. 两个失败断言的期望值均为 134，且注释已写明「风格探测批（并发未提交）落地后现场重数为 135，由该批再 +1」。
5. 本计划全部提交（十期起点 `a49b1ca..HEAD`）**未触碰** `public/js/index-loader.js`（见 §5 提交清单）；九期 G5 起同一签名失败已登记为发布阻断③。

结论：属并发「风格探测批」的在途件，本批红线禁止带走或代改；维持「仍存在」。

**B. `tests/platform-playlist-import.test.js` 聚合并发下失败（仅口径②默认并发）——归属：测试间端口竞争，预存在问题，非本计划引入。**

证据：并发日志第 3111 行 `Error: listen EADDRINUSE: address already in use 127.0.0.1:3999`；该文件与 `tests/lx-source-routes.test.js`、`tests/lx-audio-proxy.test.js` 一样在进程内 `require('../server.js')` 并监听固定 `PORT=3999`。单跑 `node --test tests/platform-playlist-import.test.js` → **3/3 PASS**；`run-all.js`（串行单进程/文件）也 PASS；串行聚合（`--test-concurrency=1`）同样 PASS。故为「多文件同端口 + 并发」的隔离缺口，与本计划无关。

**C. `tests/b4-stability-recovery-guard.test.js` 串行聚合下偶发失败——归属：预存在的时序抖动，非本计划引入。**

证据：串行日志显示其在 `tests/b4-stability-recovery-guard.test.js:184` 抛出 `[FAIL] AssertionError: 最新文件必须保留（实际保留 ...00-06..00-10.log）`——`pruneLogFiles` 的「最新文件」判定在 **mtime 粒度内不可靠**：实测 12 个文件落在 3–5 个不同毫秒，同一毫秒内的先后无法稳定区分，即使排序稳定也无法挽救，导致「最新一份」偶发误判。单跑 10/10 PASS；`run-all.js` PASS；默认并发聚合 PASS。该测试只读 `desktop/diag-log-policy.js` 等源码文本，本计划提交对该文件零改动（`git log a49b1ca..HEAD -- desktop/diag-log-policy.js` 为空）。

**D. 本计划是否引入真实失败：否。** 两种口径的稳定失败只有 A（预存在并发钉桩），B/C 为口径相关的环境噪声且均单跑通过。与 H3-E 收口时记录的基线（`run-all` 383/385、2 失败同源）完全一致，无新增产品缺陷，故本批不做回归修复、不新增测试（避免为噪声加桩）。

---

## 2. CHANGELOG v0.1.5 补充

在 `CHANGELOG.md` 的 `## v0.1.5（草稿，未发布）` 段内、九期 G1/G2 实测条目之后、「发布阻断」条目之前，按时间顺序补入 **5 条**（只加不改旧条目）：

1. **BT 完整播放实测（十期 H0–H2）**：官方 WebTorrent 种子（Big Buck Bunny / Tears of Steel / Cosmos Laundromat / Sintel）经本地 Torznab stub 注入候选面板，GUI 端到端起播/seek/eof 收起重跑 PASS；长片分段覆盖全程、主进程 RSS 有界。音轨/字幕切换接入：mpv 属性白名单增 `track-list/aid/sid`，preload 增 `getTracks/setAudioTrack/setSubtitleTrack`（默认无 UI 入口，见遗留）。
2. **BT 预热透传与「未观看任务」回收（默认关）**：`ipc-video.getUrl` 透传 preload 意图至内核 prefetch；未观看任务按超时回收，locked 与在播双闸保护，单次点击预取总量上限 32 MiB；实测预取发生在点击后 8–11s、与播放抢带宽，时间收益为负，故默认关闭、不改变默认体验。
3. **BT 自动换源自愈（默认关）**：停滞/命中失败码时按候选池自动换源重试（次数可配、默认保守），判据为「下载无进展 + 播放 time-pos 静默」双条件＋seek 抑制窗；因正面标定未完成而默认关闭，避免误触发。
4. **默认落盘缓存 + 存储上限**：缺省即向引擎双写 `BitTorr.UseDisk=true` 与 `TorrentsSavePath=<userData>/StellaMedia/cache/stream`；默认配额 8 GiB、条目上限 20、磁盘余量兜底 512 MiB；LRU 淘汰最久未播放、locked/在播硬闸、`put()` 自保护；孤儿清理与磁盘压力深清（statfs 能力守卫）；设置面板新增落盘开关/配额/条目/余量/立即清理。删除语义仍为「边看边删」，未引入「保留」开关。
5. **机制结论**：TorrServer 重启会清空未随 `config.db` 持久化的任务目录——落盘缓存生命周期＝单次内核会话；跨会话缓存与看门狗重启丢缓存已登记遗留。

条目风格沿用既有 v0.1.5 段落（粗体引导 + 中文陈述 + 数字）。`CHANGELOG.md` 当前工作树无并发 WIP（`git status --porcelain -- CHANGELOG.md` 为空）；提交前仍再核一次 diff，只暂存本批新增行。

---

## 3. 真机清单（各批遗留汇总）

**落点选择说明**：新建本文档而非并入 `2026-10-31-consolidated-real-machine-smoke.md`。后者是 10-31 的通用冒烟总表（本地曲库/ReplayGain/三轴/迷你播放器等 48 项），把 BT 专项项持续累进去会破坏其「一次重启跑完」的收敛形态；BT 项来源批次分散（G1–G5、十期 H0–H3、长城·余烬），独立成表更利于按批次追溯。两表互不替代，本文表格每项均标来源。

**补漏说明**：本表定位是「各批遗留汇总」。补漏前表内 27 项经逐行复核为需真机 21、仍存在 6（原汇总误写 20/7）。为保持汇总表自包含、可追溯，把早期批次已登记但此前漏收的真机项一并补齐（第 28–37 项，来源＝九期 §4.2 / 长城·余烬 E4），不采用「以旧文档为准、本表不重复收录」的豁免写法；补入 10 项后合计 37 项＝需真机 30、仍存在 7。理由：读者不应再回跳旧 findings 才能拼出完整清单。

图例：状态取「需真机」（代码/契约已就绪，只待人耳人眼）/「仍存在」（功能缺口或未决，需后续小批或裁决）/「已消除」（本轮闭环）。第 22/23 项为「行为或证据口径已接受、仅需真机确认」的双重身份项，统一归入「需真机」，§4.1 同步按「需真机」标注，避免两表口径分叉。

| # | 项 | 来源批次 | 当前状态 | 建议验证方式 |
|---|---|---|---|---|
| 1 | mpv overlay 销毁时序与 `--wid` 悬空（eof/换源/退出切换时浮层拆除与窗口绑定） | H0/H1、九期 G1、长城·余烬 E4 | 需真机 | 真机连续操作 起播→eof→换源→退出，观察浮层残留/黑屏；SmartScreen/杀软环境下验 `--wid` |
| 2 | 渲染层桥 `track-list/aid/sid` 与 preload 便捷面端到端 | H1 | 需真机 | 真机多轨片（Sintel）经渲染层/DevTools 调 `getTracks`/`setAudioTrack`/`setSubtitleTrack` |
| 3 | 音轨/字幕切换 UI 入口 | H1 | 仍存在 | 需后续小批（播控条菜单＋轨道列表浮层）；先补渲染层调用点进静态契约 |
| 4 | 外带字幕 | H1 | 仍存在 | 独立评估；真机加载 `.srt`/`.ass` |
| 5 | 预热收益真机 P2P 复测 | H3-C | 需真机 | 出口更好的灰度机重跑同一矩阵（BBB/Sintel × 开关 × n≥3），验证「串行分片等不到首帧」是否带宽结构所致 |
| 6 | 自动换源正面标定（弱限速长跑＋假死 swarm） | H3-D | 需真机 | ① `DownloadRateLimit` 生效下长跑确认不误触发；② 构造能拿 metadata、随后 0 下行且 time-pos 冻结的假死 swarm，确认窗内触发并换源成功；通过后再改默认 |
| 7 | 设置页端到端点击验收（落盘开关/配额/条目/余量/立即清理） | H3-E | 需真机 | 真机设置面板逐项点击、重启回读、配额填 0 可见拦截 |
| 8 | 默认落盘后内核 RSS / 磁盘前后对照 | H3-E | 需真机 | Sintel 长时采样：落盘开 vs 手动关，对比内核 RSS 与磁盘占用（H2 采样为旧口径，不得引用） |
| 9 | 跨会话缓存与看门狗重启行为 | H3-E | 需真机 | 真机崩溃/看门狗重启后核对重下、索引一致性与残留目录 |
| 10 | 公网 swarm 复测（UDP/DHT 隔离） | 九期 G2、H0/H1 | 需真机 | 关闭 tracker/`DefaultTrackers` 单测 DHT，采集 `RetrackersMode`；失败不得归因应用 |
| 11 | 真弱网（丢包 5%/延迟/抖动） | 九期 G2 | 需真机 | Clumsy/WinDivert 或灰度机；本机无工具，仅做过带宽上限等效 |
| 12 | 真实家庭/办公出口 | 九期 G2 | 需真机 | 换网络复测公网 swarm |
| 13 | 完整 GUI 公网起播 + 低码率整段连播 | 九期 G2、H2 | 需真机 | 取低码率公开样本走详情页候选面板整段连播 |
| 14 | 死种/慢源等待体感（默认 60s/90s 预算与提示策略） | 九期 G2 | 需真机 | 真机默认预算下观察提示与等待体验 |
| 15 | 4K 高码率出口压力 | H0 | 需真机 | 真机 + 先用 HTTP 直链测出口，再决定 4K 片单 |
| 16 | archive.org PD 长片片单 | H0 | 需真机 | 换到可访问 archive.org 的网络后复核条目与 magnet |
| 17 | qBt 可用性链路与「转完整下载」 | 九期 G2/G3 | 需真机 | 需用户自备 exe（默认禁用），开启后验回落链路 |
| 18 | mpv/ffmpeg/ffprobe 随包投放与真机起播验收 | 九期 G1/G4 | 需真机 | 安装态首帧/连播/seek/overlay 时序（包内哈希已 MATCH） |
| 19 | 多文件选集 GUI 观感 | 九期 G3 | 需真机 | 长名截断/限高滚动/当前集高亮/切换失败可重试且不误删 |
| 20 | SmartScreen/杀软/安装态对 overlay `--wid` 的影响 | 九期 G1 | 需真机 | 安装态真机 |
| 21 | E2 新护栏对真实 Emby/Jellyfin/aliyun 源回归 | 长城·余烬 | 需真机 | 真机接真实授权源完整播放回归 |
| 22 | 启动导航 −3 竞态 | H2 | 需真机 | matrix 增加启动重试并复测 |
| 23 | 分段内容字节级哈希 | H2 | 需真机 | 真机用 TorrServer `/stream` 全量拉取做一次 SHA256（单列下行预算） |
| 24 | 渲染层 UI 覆盖断点/磁盘/限速场景 | H2 | 仍存在 | 需先加对应 UI 入口 |
| 25 | 设置面板 preload 开关/限额 UI | H3-C | 仍存在 | 接线后真机点击验收 |
| 26 | `huilian-player-bar` `stalled` 事件接管 | H3-D | 仍存在 | bar 事件上线时接管同一 `AUTO_SWITCH_ERROR_CODES` 子集并撤自研计时 |
| 27 | 同码不同表面（player-bar 自有回落 vs `torrent-playback` 自动链） | H3-D | 仍存在 | 接线设置开关时统一口径或明确分工 |
| 28 | 导航只剩首页的入口可达性（首页↔详情↔播放↔返回无空白页、无死链） | 九期 §4.2-1 | 需真机 | 真机逐页往返点击，确认无空白页/死链 |
| 29 | 设置齿轮布局与点击（`#sfv-stream-settings-btn` 避开宿主 44px 拖拽区、窄窗不重叠） | 九期 §4.2-2 | 需真机 | 真机点击设置齿轮并拖窄窗口，验证可点且不重叠 |
| 30 | 候选面板观感与推荐理由可读性（「推荐」徽标 / 固定枚举理由 / 远端标题 textContent） | 九期 §4.2-3 | 需真机 | 真机候选面板观感验收 |
| 31 | 全局浮层跨页存活（切页不被 router 清空；`document.hidden` 拆 overlay 不删任务、恢复不自动重挂） | 九期 §4.2-4 | 需真机 | 真机切页与后台恢复场景验证 |
| 32 | 退出即删清盘（`UseDisk=true` 下 downloads 与 cache/stream 均空、无脏索引） | 九期 §4.2-6 | 需真机 | 安装态真机退出后核对两目录与索引 |
| 33 | updater 早退清盘时序（`quitAndInstall` 有界清盘先于安装器接管） | 九期 §4.2-9 | 需真机 | NSIS 安装器交互环境验证退出后无残留、更新落地 |
| 34 | 安装向导 / `/D=` 静默安装 / 安装态 torrserver 解析与许可查看 | 九期 §4.2-18 | 需真机 | 安装包真机走向导与静默两条路径并查看许可 |
| 35 | accs.db BasicAuth 明文处置（dataDir 收敛 / 退出清理 / ACL / 首启告知） | 九期 §4.2-19 | 仍存在 | 待主人裁决；裁决后按结论执行 |
| 36 | SR 编译超时降级（慢机 5s 硬超时回退原生播放，UI/持久化/引擎三态一致、无残留 canvas 遮挡） | 长城·余烬 E4-2 | 需真机 | 真机首次切画质增强档，观察回退与三态一致 |
| 37 | danmaku 开关停请求（关闭弹幕源后既有请求停止、重开恢复） | 长城·余烬 E4-3 | 需真机 | 真机开关弹幕源并观测请求停止/恢复 |

合计 **37 项**：需真机 30、仍存在 7。

---

## 4. 遗留汇总与发布阻断对齐

### 4.1 本计划 findings 遗留总表

标注口径：「已消除」＝本计划内闭环；「仍存在」＝功能缺口/未决/已知边界，需后续小批或裁决；「需真机」＝实现与契约测就绪，只差真机验收（与 §3 对应）。

| 来源 | 遗留项 | 状态 |
|---|---|---|
| H0 | fixture `bunny.torrent` 死种子 / `sintel.torrent` 0 seeds | 已消除（片单改用官方 WebTorrent 同内容种子） |
| H0 | archive.org PD 长片/条目本机不可达 | 仍存在（网络环境问题，需真机网络） |
| H0 | 内核 `remove {ok:false}` 旧回执归因未定 | 仍存在（H1 等价复测未复现，缺 error/ms 字段无法逐轮复算） |
| H1 | 音轨/字幕切换 UI 入口缺失 | 仍存在 |
| H1 | 外带字幕 | 仍存在 |
| H1 | 渲染层桥 / preload 便捷面真机复验 | 需真机 |
| H1 | BBB/Cosmos 首跑 120s PLAY_TIMEOUT 同签名停顿 | 仍存在（重跑 PASS，频率统计未定论，勿单列 swarm 归因） |
| H2 | `UseDisk=true` 真实配额与孤儿目录（BLOCKED） | 已消除（H3-E 产品化双写通道并落 LRU/孤儿清理；真机验收见 §3-8/9） |
| H2 | 弱网限速未证明显式节流 | 仍存在（需高速 swarm/本地限流对照） |
| H2 | 启动导航 −3 竞态 | 需真机（行为已接受，仅需真机确认；见 §3-22） |
| H2 | 渲染层 UI 未覆盖断点/磁盘/限速 | 仍存在 |
| H2 | 分段内容无字节级哈希 | 需真机（Range 拼接口径已接受，字节级哈希待真机补强；见 §3-23） |
| H2 | diskwater 终态索引/引擎差异 | 仍存在 |
| H3-C | 默认关闭即最终形态 | 仍存在（交由真机数据再议） |
| H3-C | 设置面板无 preload 开关/限额 UI | 仍存在 |
| H3-C | 引擎级 `preload=1` 刻意不启用 | 仍存在（设计取舍） |
| H3-C | 串行分片真实 swarm 片间间隙 3.1～20.4s | 仍存在（默认关；重启需改「首片成功后即停」） |
| H3-D | 设置面板未接线 | 仍存在 |
| H3-D | bar `stalled` 事件未接管 | 仍存在 |
| H3-D | 慢速涓流边界（dlRate>0 但播放器冻结） | 仍存在（由内核 90s 看门狗面板承接） |
| H3-D | 首帧/缓冲受环境影响（慢 swarm + mpv cache-pause） | 需真机 |
| H3-D | QA 副本扩散（`_scratch/h-series/runs/h3d-*`） | 仍存在（收尾清理） |
| H3-D | 重新开启自动换源的前置正面标定 | 需真机 |
| H3-D | 同码不同表面 | 仍存在 |
| H3-E | 真机 RSS/磁盘前后对照 | 需真机 |
| H3-E | 跨会话缓存未做（缓存生命周期＝单会话） | 仍存在 |
| H3-E | 看门狗重启丢缓存（触发重下） | 仍存在 |
| H3-E | 磁盘水位仅回环可观测（statfs 不支持时静默跳过） | 仍存在 |
| H3-E | 面板 UI 未经真机点击验收 | 需真机 |
| H3-E | `put()` 只保护本次写入条目 | 仍存在（有意口径） |
| H3-E | 「下载完成自动解锁」未决 | 仍存在（牵动删除时机，建议单独评估） |
| H3-E | 扫描最坏成本约 2.6s（8 GiB/128 KiB 外推） | 仍存在（维护链已节流，登记为已知成本） |
| H3-E | 矩阵汇总件历史丢失 | 已消除（改为累积 history + 时间戳独立证据） |

### 4.2 仓库既有发布阻断最新状态（截至本批）

| # | 阻断 | 状态 | 本批复核证据 / 处置 |
|---|---|---|---|
| ① | `SFV_SCRIPTS` 引用的 5 个脚本未被 git 跟踪 → 干净检出不可构建 | **仍存在** | 静态＋可执行双证：`git ls-files` 对 5 者均无记录，而 `git show HEAD:public/index.html` 仍引用 5 行；`git archive HEAD` 解出干净树（`_scratch/h4/clean-checkout`）后运行 `node scripts/bundle-video-scripts.js` → **exit 1**，报 `SFV_SCRIPTS 引用的文件不存在: video/anilist-calendar.js`。处置仍是九期 §4.4 的 A（首选，与 anime-index/日历并发会话确认归属后显式路径补提交）或 B（摘除引用并重建 bundle）；本批红线禁止带走未跟踪文件，故不代改。 |
| ② | 发版包不可字节复现（同配方 +5.706 MiB） | **仍存在（需人工/未变）** | 本计划无任何 `package.json`/lockfile/electron-builder/依赖改动（`git log a49b1ca..HEAD` 无相关文件），故阻断状态不变。复算须固定依赖快照（lockfile + `node_modules` 快照/来源）与 bundle 口径、干净 worktree 重打包并留存包内清单；本环境未执行整包构建，**如实标注需人工**。 |
| ③ | 并发模块计数钉桩 135 ≠ 134 | **仍存在** | 见 §1.3-A：根因是未跟踪 `public/js/modules/03-beat/07-style-probe.js` + `index-loader` WIP（风格探测批），非本批文件；维持「待他批收口」。 |

### 4.3 两个专项判断

- **干净检出可构建**：**否（仍不可构建）**。已用可复核方式验证到「运行打包脚本即失败」的强度（§4.2-①），不再是纸面推断。解除条件：补齐/移除 5 脚本引用后，在干净 worktree 重跑 `bundle-video-scripts.js` 与 `bundle:check`。
- **字节复现**：**仍不可字节复现，且本批无法复算**。本批不动依赖与打包配方，无新证据推翻或支持 +5.706 MiB 口径；发版前须按九期 §6 发布步骤固定快照后重算，属人工/发版门禁事项。

---

## 5. 提交记录与边界

- 本批交付物：`CHANGELOG.md`（v0.1.5 段新增 5 条）、本文档。
- 回归证据留档：`_scratch/h4/run-all.log`、`_scratch/h4/agg-concurrent.log`、`_scratch/h4/agg-serial.log`、`_scratch/h4/clean-checkout/`（`git archive HEAD` 的干净检出副本）。均在 gitignore 范围，不入库。
- 显式路径提交，接在 `1a5a9d6` 之上；未 amend / 未 push / 未 stash / 未 reset；并发 WIP（`desktop/*`、`public/*`、`tests/*`、`public/js/index-loader.js`）一律未带入，提交前逐 hunk 复核 diff。
- 评审返修（本提交）：修正 §1.2 总数差算式（基线 3507、并发 3505＝3507−2）、§3 真机项逐行计数与九期/长城补漏、§1.3-C 的 b4 归因措辞、计划外提交区间引用（`e6563d4..HEAD` → `a49b1ca..HEAD`）；新提交接在 `3c1b357` 之上，仍只暂存本文档。
- 计划文档 §7 的 H4 行与头部状态由调度侧回填。
