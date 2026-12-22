# 九期 G2 · 公网 swarm / 弱网 / 大文件实测（findings）

- 日期：2026-12-22
- 执行：G2（公网 swarm 与压力场景实测）
- 上游：`2026-12-21-bt-leftover-and-live-test.md` §3-G2；前序 `2026-12-21-bt-live-g1-findings.md`
- 结论：**公网 P2P swarm 已连通，tracker/TCP(uTP) 路径已放行**；但 **UDP tracker 手写探针实现有缺陷、DHT 未隔离验证**，六期「UDP/DHT BLOCKED」不写「不复现」，改标注为 **「DHT 待隔离复测」**。注意 Sintel/bunny **无声明 tracker**，其连通可能来自引擎 `DefaultTrackers`/`RetrackersMode=add` 注入的公共 tracker，不能单独作为 DHT 证据。内核直连实测：Ubuntu 4.08GB 官方种子 3.0s 取元数据、约 2.0s 首 live peer、3.2s 取满 1MiB 首片，对 81,609,728 B（约 2%）偏移取 512KiB 用时 1.7s；Sintel 5.49GB fixture 3.0s 元数据/首 peer、约 9.6–11.3s 首片，对 54,904,552 B（约 1%）偏移取 512KiB 用时 8.5s；**bunny fixture 已是死 swarm**（0 live peer、无元数据）。弱网以引擎侧 2Mbps（`DownloadRateLimit=256` KB/s）等效模拟：起播→seek 80% 恢复 34.5s、无卡死/崩溃，实测吞吐被压到 ~255KB/s，内存峰值 80MB。本地 6 分钟长文件：起播 16.0s、seek 80% 恢复 0.42s、内存峰值 114MB、磁盘归零。**未发现阻塞级产品缺陷，本批零产品代码改动**；移交 G5 项按 §3②/§5 枚举。

## 1. 实测环境与复现

- 出口探测：`_scratch/g-series/tools/g2-netdiag.js`（DNS/UDP/TCP/HTTP/UDP-tracker 独立诊断）。
- 内核直连探针：`_scratch/g-series/tools/g2-egress.js`——直接调用**产品内核** `desktop/stream-kernel/index.js::createTorrserverKernel`（TorrServer sidecar MatriX.152 + 官方 Basic Auth）与 `torrserver-client`，添加 magnet 后轮询 `info`，再发显式 `Range` 验证首片与远端 seek。
- 本地 swarm：`_scratch/g-series/tools/g2-swarm.js`（tracker 41100 + rqbit 做种 + aria2c ×2，每 infohash ≥2 peer 门控；无限速/限速两阶段）。
- 长文件样本：`_scratch/g-series/tools/g2-prep.js` 用 `_up_/media/ffmpeg.exe` 生成 `g2-long.mp4`（360s、1280x720@25、`-b:v 1200k -movflags +faststart`，54,085,068 B，piece 256KiB，infohash `8816b3d45daf1afca444a2c858f9bcdade387bbf`），torrent 指向本地 tracker。
- 弱网等效手段：本机**未安装 Clumsy/WinDivert**（`Get-Command clumsy` 为空），按计划的允许回退改用**客户端侧带宽上限**——TorrServer `BTSets.DownloadRateLimit=256`（实测单位为 KB/s，即 ≈2Mbps）。与真弱网的差距：**不引入丢包/延迟/抖动**，只复现「带宽受限下的缓冲与 seek 恢复」；真弱网（丢包 5%/延迟）仍属 G5 真机项。
- Electron 工作器：`_scratch/g-series/tools/g2-worker.js`（隔离 QA 副本，`STELLAFLIX_STARTUP_QA_USER_DATA` 指向副本，不写主人 profile），编排 `g2-matrix.js`。
- 证据目录：`_scratch/g-series/evidence/`（`g2-*.json/log`）；临时 QA 副本 `_scratch/g-series/runs/g2-*`。
- 合规与隐私边界：`g2-egress.js`/netdiag 只访问 **PD/CC + 官方分发（Ubuntu/Blender）**；netdiag 接触公共 DNS/tracker（8.8.8.8/223.5.5.5、opentrackr/explodie/internetwarriors）属**诊断行为，不含个人数据**；证据外发前须将 `_scratch` 绝对路径与账户名归一化（操作要求，不批量改文件）。
- 临时产物保留期：`_scratch/g-series/runs/` 为 QA 运行残留（现约 469MB / 957 文件；g-series 合计约 2.0GB），**保留至 G5 文档定稿后统一清理**，本批不删除；仓库内仅提交文档/fixture JSON。

### 1.1 被测代码基线

- 实测时 HEAD=`3b0cfdc`（G2 文档提交 `1904705` 于实测结束后落盘，仅文档）；`desktop/stream-kernel/**` 工作树 **clean**，被测内核即已提交代码（最近代码提交 `8de6f61`）。
- 共享工作树关键脏状态（实测同期已存在，非本批改动）：`desktop/ipc-video.js`、`desktop/mpv-controller.js`、`desktop/preload-video.js` 未提交 WIP（diffstat 约 +60 行量级）；`public/video/**` 大面积修改/未跟踪。均不在本批提交范围，结论只依赖 `desktop/stream-kernel/**` 与独立探针。
- 样本台账：`tests/fixtures/bt-seed-manifest.json` 补登 Ubuntu 官方种子——`https://releases.ubuntu.com/24.04.5/ubuntu-24.04.5-live-server-amd64.iso.torrent`（cdimage daily-live 目录亦探测，无 .torrent），infohash `a3b4136a174e30b121a6bb6ab75b577ea7eda5f3`、torrentSha256 `81d2234a304fbed595c78df9ec243ae7695263f591f3dabedcb808e5cd7615c8`、许可「Canonical 官方分发」；其余为 webtorrent-fixtures。该条为**手工补登**（G0 的 `build-manifest.js` 只覆盖 webtorrent-fixtures，重跑会丢此条，需先扩充生成器）。

## 2. 场景与结果

### 2.1 出口探测（`g2-netdiag.json`）

| 项 | 结果 |
|---|---|
| DNS（tracker/DHT 引导/blender/ubuntu） | 全部解析成功 |
| UDP：手工 DNS 查询 8.8.8.8:53 / 223.5.5.5:53 | **均收到响应**（rcode 0，ancount 2）——仅证明 UDP 出网可达，不等于 DHT/tracker 路径可用 |
| TCP：download.blender.org:443 / cdimage.ubuntu.com:443 / tracker.internetwarriors.net:1337 | 均连接成功 |
| HTTP：blender 目录 / ubuntu daily-live | 均 200 |
| UDP tracker（opentrackr/explodie） | opentrackr 有回包但握手解析不符（len 33），explodie 超时；**探针实现有缺陷**，见下注 |

结论：**公网 P2P swarm 已连通**——tracker/TCP(uTP) 路径已放行（Ubuntu 官方 https tracker 与 Sintel peer 均取到元数据与字节）；但 **UDP tracker 手写探针实现有缺陷**（connect 响应字段口径不符、HTTP announce 二进制编码返回 400），且 **DHT 未做隔离验证**（未关闭 tracker/DefaultTrackers 单测 DHT），故六期「UDP/DHT BLOCKED」不写「本机不复现」，改标注为 **「DHT 待隔离复测」**。

> 注 1：`udp://` tracker 手写探针的 connect 响应解析与官方实现存在字段口径差异（opentrackr 回包 33B），HTTP tracker 直发 announce 因二进制 info_hash 编码返回 400；这两条仅说明**探针实现**不完善，不能证明 tracker 不可达——引擎自身的 announce 已成功拿到 peer（见 2.2）。
> 注 2：Sintel/bunny 磁链**无声明 tracker**（`declaredTrackers=null`），而引擎设置快照含 `DefaultTrackers`（公共 tracker 列表，511 字符）且 `DisableDHT=false`；若 `RetrackersMode=add` 生效，公共 tracker 会被注入。因此 **Sintel 的成功不能单独证明 DHT 可用**；`RetrackersMode` 实际取值本轮未采集，列入 DHT 隔离复测项。
> 注 3：netdiag 接触公共 DNS/tracker 属网络诊断，无个人数据；证据外发前需归一化 `_scratch` 路径与账户名。

### 2.2 公网 swarm 内核直连（`g2-egress-*.json`）

| 样本 | 规模 | 内核启动 | 首 live peer | 元数据 | 首片 Range 0..1MiB | 结论 |
|---|---|---|---|---|---|---|
| Ubuntu 24.04.5 live-server（官方 .torrent，`releases.ubuntu.com`） | 4.08GB | 3.9–4.1s | 约 2.0s | 3.0s（files=1） | **206**，`Content-Range: bytes 0-1048575/4080486400`，3.2s 收满 1MiB | **PASS** |
| Sintel（webtorrent-fixtures） | 5.49GB | 3.9s | 约 2.0–3.0s | 3.0s | **206**，9.6–11.3s 收满 1MiB | **PASS**（末态 2–3 live seeders） |
| Big Buck Bunny（webtorrent-fixtures） | 434MB | 4.1s | 无 | 无（files=0） | `HTTP_500`（14.2s） | **死 swarm**（DHT 残留 total=2、live=0） |

> 口径注记（避免引用顶层字段）：`g2-egress-ubuntu.json` 顶层 `firstPeerAtMs=null`、`peakPeers=0`、`firstBytesAtMs=null`，与同文件 `timeline`（t≈5.1s 出现 live=5、峰值 9）矛盾，系探针汇总字段提取缺陷。本轮一律**以 `timeline`/`prefetchHead`/`seekProbe`/`final` 为准**，不引用该四项顶层字段；上表数字取自各自的 `-seek` 复跑与首轮 timeline。
>
> 补充：Ubuntu 首轮（`g2-egress-ubuntu.json`）由 timeline 读得首 live peer≈5.1s、元数据≈6.1s、首片 4.9s、末态 live=11/total=105；Sintel 末态 live=2 seeders。两次结果一致，非偶发。

### 2.3 远端 Range seek（不全量下载）

| 样本 | Range 起点（偏移量） | 实际取用量 | 结果 | 耗时 | 等效速率 |
|---|---|---|---|---|---|
| Ubuntu 4.08GB | 81,609,728 B（约 2%） | 512KiB（524,288 B） | **206**，`bytes 81609728-82134015/4080486400`，收满 | 1.7s | ≈301KB/s |
| Sintel 5.49GB | 54,904,552 B（约 1%） | 512KiB（524,288 B） | **206**，`bytes 54904552-55428839/5490455272`，收满 | 8.5s | ≈60KB/s |

> 口径注记：表中「81.6MB / 54.9MB」是 **Range 起点偏移量**，不是下载量；两次实测均只取 512KiB，勿把偏移量误读为吞吐或体积。等效速率为单次 Range 样本，不代表持续带宽。

结论：TorrServer 对任意偏移的显式 Range 能直接定位并返回正确 Content-Range，无需预先全量下载。

### 2.4 大文件首片 / seek（本地 6 分钟 720p，`g2-large.json`，verdict=PASS）

- 起播到首帧（mpv duration 可读且 time-pos 连续前进）：**16.0s**（含 TorrServer 冷启动 ~4s、元数据与首片校验）。
- seek 到 80%（288s/360s）：**0.42s** 落到目标并继续推进（10s 观察 +10s 位置）。
- 内核任务关闭后清空（≤45s 窗口内 3ms 级）；`downloads/session` 磁盘归零（`UseDisk=false`）。
- 资源有界：TorrServer 工作集峰值 **114MB**（CacheSize=64MB），全速段吞吐 ~10MB/s；无内存/磁盘无界增长迹象。

### 2.5 弱网等效：2Mbps 带宽上限（`g2-slow.json`，verdict=PASS）

- 手段：QA 副本预置 + 运行时 `settingsSet` 写入 `DownloadRateLimit=256`（读回 256；采样核算实际吞吐 253–256KB/s，上限生效）。
- 起播首帧：**10.2s**；seek 80% 恢复：**34.5s**（需回源取该处数据），落到 288.4s 后继续推进；无渲染层错误（`.huilian-error` 空）、无卡死。
- 关闭后内核任务清空 3ms、磁盘归零；工作集峰值 **80MB**。

### 2.6 附加：死种错误路径（`g2-dead.json`，verdict=PARTIAL_OR_BLOCKED）

- 场景：点击死 swarm（bunny）行；本批以 `--fast-timeouts` 把 QA 覆盖的 `metadataTimeoutMs/stallTimeoutMs` 压到 35s，首帧等待上限 60s。
- 等待口径（三种并列，勿混淆）：① **产品默认** `metadataTimeoutMs=60000`/`stallTimeoutMs=90000`（`desktop/stream-kernel/settings-store.js` 缺省）；② **QA 覆盖** 180s/180s（`_scratch/g-series/qa-userdata/stream-kernel-settings.json`，仅测试环境）；③ **本批加速轮** 35s/35s + 首帧上限 60s，**实测 60.3s（60,292ms）触发起播失败**。用户可见等待取决于①，②③仅为测试口径。
- 结果：起播失败，UI **有明确反馈**——`.sfv-torrent-status` = 「起播失败」，播放层文案「自动转完整下载失败：操作失败，请稍后重试」，并给出「换源重试 / 转完整下载 / 关闭」动作；任务与磁盘清理正常（tasks=[]、disk zero）。
- 附带发现：流式失败会自动尝试「转完整下载」（qBt），因 **qBt exe 缺失**（G1 已登记）而失败；用户仍有手动兜底，故不构成阻塞。

## 3. 问题清单

### ① bunny fixture 已是死 swarm —— 样本问题（非产品缺陷）

- 现象：同一 fixtures 仓库的 sintel 可达（2 seeders），bunny 无任何 live peer、无元数据，内核 `/stream` 回 `HTTP_500`。
- 定性：样本自身群体消失（2013 年种子），不是出口或产品问题；出口由 sintel/Ubuntu 双侧证实（Sintel 侧未隔离 DHT，见 §2.1 注 2）。
- 处置：本批以 Ubuntu（官方 tracker）+ sintel（含注入 tracker 可能）作为公网对照；建议后续公网实测优先官方 tracker 样本，并补 DHT 隔离复测。**不改产品代码**。

### ② 死种/慢源用户等待过长 —— 体验项，登记 G5

- 现象（三种口径并列）：产品默认 `metadataTimeoutMs=60000`/`stallTimeoutMs=90000`；QA 覆盖 180s/180s；本批加速轮 35s/35s + 首帧上限 60s，实测 60.3s 触发失败。本批结论只依据加速轮，不外推默认体验。
- 定性：默认预算相对公网解析耗时偏紧，属体验/性能取舍，非功能缺陷；错误最终会 surfaced。
- 处置：登记 G5，建议评估「元数据超时后更早提示 + 保留后台继续取种」的可选策略，并以真机死种/慢源复核默认预算体感。

### ③ 流式失败自动「转完整下载」依赖 qBt，而 qBt 随包缺失 —— 已知缺口（本批不扩大）

- 现象：死种错误面板显示「自动转完整下载失败：操作失败，请稍后重试」。
- 定性：与 G1 登记的「qBt 打包声明缺失 + 默认启用」同源（主计划 §7-1，已裁决默认禁用），本批不在范围内。
- 处置：维持登记；手动「换源重试/关闭」可用，不阻塞。

### 阻塞缺陷

- **本批未发现崩溃 / 数据错误 / 卡死等阻塞缺陷**，故无产品代码修复与新增回归用例。

## 4. 测试更新

- 无新增/修改仓库测试用例（未发现阻塞缺陷；红线「测试只增不减」不被违反）。
- 本批脚本全部位于 `_scratch/g-series/tools/`（`.gitignore` 覆盖），未入库。

## 5. 真机项登记（移交 G5）

- 真弱网（Clumsy/WinDivert：丢包 5% / 延迟 / 抖动）：本机无 Clumsy，未覆盖；本批仅覆盖带宽上限。
- 真实家庭/办公出口：公网 swarm 在真实家庭/办公网络的表现（本机放行不代表所有网络）。
- 完整 GUI 公网起播 + 低码率整段连播：Sintel 码率约 50Mbps、bunny 已死，未做整段连播；需取低码率公开样本经完整 GUI 复测。
- qBt 可用性链路（依赖打包裁决）与「转完整下载」回落链路。
- 死种/慢源等待体验（§3②）：默认 60s/90s 预算下的真实用户等待与提示策略。
- DHT 隔离复测（§2.1 注 2）：关闭 tracker/`DefaultTrackers` 后单测 DHT，并采集 `RetrackersMode` 实际取值。

## 6. 复现命令

```powershell
# 出口独立诊断
node _scratch/g-series/tools/g2-netdiag.js
# 公网内核直连（Ubuntu，含远端 seek）
node _scratch/g-series/tools/g2-egress.js --torrentfile _scratch/bt-fixtures/ubuntu-24.04.5-live-server-amd64.iso.torrent --name ubuntu-seek --wait 45 --prefetch-bytes 1048576 --seek-ratio 0.02 --out _scratch/g-series/evidence/g2-egress-ubuntu-seek.json
# Sintel
node _scratch/g-series/tools/g2-egress.js --sample sintel --name sintel-seek --wait 45 --prefetch-bytes 1048576 --seek-ratio 0.01 --out _scratch/g-series/evidence/g2-egress-sintel-seek.json
# bunny（死 swarm 复核）
node _scratch/g-series/tools/g2-egress.js --sample bunny --wait 75 --out _scratch/g-series/evidence/g2-egress-bunny.json
# 长文件样本准备
node _scratch/g-series/tools/g2-prep.js
# 大文件首片/seek（本地 swarm）
node _scratch/g-series/tools/g2-matrix.js --scenario large --no-prep
# 弱网等效 2Mbps
node _scratch/g-series/tools/g2-matrix.js --scenario slow --engine-cap 256 --no-prep
# 死种错误路径（加速超时）
node _scratch/g-series/tools/g2-matrix.js --scenario dead --marker "Big Buck Bunny" --fast-timeouts --first-frame-timeout 60000 --no-prep
```

## 7. 证据索引

| 证据 | 路径 |
|---|---|
| 出口诊断 | `_scratch/g-series/evidence/g2-netdiag.json` |
| Ubuntu 首轮 / 远端 seek | `g2-egress-ubuntu.json` / `g2-egress-ubuntu-seek.json` |
| Sintel 首片 / 远端 seek | `g2-egress-sintel.json` / `g2-egress-sintel-seek.json` |
| bunny 死 swarm | `g2-egress-bunny.json` |
| 大文件长时场景 | `g2-large.json` / `g2-large.log` |
| 弱网 2Mbps 场景 | `g2-slow.json` / `g2-slow.log` |
| 死种错误路径 | `g2-dead.json` / `g2-dead.log` |
| swarm/编排日志 | `g2-swarm-subprocess.log`、`g2-matrix.log`、`g2-aria*.log`、`g2-tracker.log` |
