# 九期 G2 · 公网 swarm / 弱网 / 大文件实测（findings）

- 日期：2026-12-22
- 执行：G2（公网 swarm 与压力场景实测）
- 上游：`2026-12-21-bt-leftover-and-live-test.md` §3-G2；前序 `2026-12-21-bt-live-g1-findings.md`
- 结论：**公网出口放行（UDP/DHT 未被阻断）**，六期「UDP/DHT BLOCKED」结论在本机不复现。内核直连实测：Ubuntu 4.0GB 官方种子 3.0s 取元数据、2.0s 首 peer、3.2s 取 1MiB 首片，81.6MB 远端 Range 1.7s 命中；Sintel 5.5GB fixture 3.0s 元数据/首 peer、11.3s 首片、54.9MB 远端 Range 8.5s 命中；**bunny fixture 已是死 swarm**（0 live peer、无元数据）。弱网以引擎侧 2Mbps（`DownloadRateLimit=256` KB/s）等效模拟：起播→seek 80% 恢复 34.5s、无卡死/崩溃，实测吞吐被压到 ~255KB/s，内存峰值 80MB。本地 6 分钟长文件：起播 16.0s、seek 80% 恢复 0.42s、内存峰值 114MB、磁盘归零。**未发现阻塞级产品缺陷，本批零产品代码改动**；登记 3 项移交 G5。

## 1. 实测环境与复现

- 出口探测：`_scratch/g-series/tools/g2-netdiag.js`（DNS/UDP/TCP/HTTP/UDP-tracker 独立诊断）。
- 内核直连探针：`_scratch/g-series/tools/g2-egress.js`——直接调用**产品内核** `desktop/stream-kernel/index.js::createTorrserverKernel`（TorrServer sidecar MatriX.152 + 官方 Basic Auth）与 `torrserver-client`，添加 magnet 后轮询 `info`，再发显式 `Range` 验证首片与远端 seek。
- 本地 swarm：`_scratch/g-series/tools/g2-swarm.js`（tracker 41100 + rqbit 做种 + aria2c ×2，每 infohash ≥2 peer 门控；无限速/限速两阶段）。
- 长文件样本：`_scratch/g-series/tools/g2-prep.js` 用 `_up_/media/ffmpeg.exe` 生成 `g2-long.mp4`（360s、1280x720@25、`-b:v 1200k -movflags +faststart`，54,085,068 B，piece 256KiB，infohash `8816b3d45daf1afca444a2c858f9bcdade387bbf`），torrent 指向本地 tracker。
- 弱网等效手段：本机**未安装 Clumsy/WinDivert**（`Get-Command clumsy` 为空），按计划的允许回退改用**客户端侧带宽上限**——TorrServer `BTSets.DownloadRateLimit=256`（实测单位为 KB/s，即 ≈2Mbps）。与真弱网的差距：**不引入丢包/延迟/抖动**，只复现「带宽受限下的缓冲与 seek 恢复」；真弱网（丢包 5%/延迟）仍属 G5 真机项。
- Electron 工作器：`_scratch/g-series/tools/g2-worker.js`（隔离 QA 副本，`STELLAFLIX_STARTUP_QA_USER_DATA` 指向副本，不写主人 profile），编排 `g2-matrix.js`。
- 证据目录：`_scratch/g-series/evidence/`（`g2-*.json/log`）；临时 QA 副本 `_scratch/g-series/runs/g2-*`。

## 2. 场景与结果

### 2.1 出口探测（`g2-netdiag.json`）

| 项 | 结果 |
|---|---|
| DNS（tracker/DHT 引导/blender/ubuntu） | 全部解析成功 |
| UDP：手工 DNS 查询 8.8.8.8:53 / 223.5.5.5:53 | **均收到响应**（rcode 0，ancount 2） |
| TCP：download.blender.org:443 / cdimage.ubuntu.com:443 / tracker.internetwarriors.net:1337 | 均连接成功 |
| HTTP：blender 目录 / ubuntu daily-live | 均 200 |
| UDP tracker（opentrackr/explodie） | opentrackr 有响应但握手解析不符（len 33），explodie 超时；**不作为阻断证据**（见下注） |

结论：本机对公网 UDP/TCP 出网均放行，DHT 引导可用；六期「UDP/DHT 阻断」结论**不复现**。

> 注：`udp://` tracker 手写探针的 connect 响应解析与官方实现存在字段口径差异（opentrackr 回包 33B），HTTP tracker 直发 announce 因二进制 info_hash 编码返回 400；这两条仅说明**探针实现**不完善，不能证明 tracker 不可达——引擎自身的 announce 已成功拿到 peer（见 2.2）。

### 2.2 公网 swarm 内核直连（`g2-egress-*.json`）

| 样本 | 规模 | 内核启动 | 首 live peer | 元数据 | 首片 Range 0..1MiB | 结论 |
|---|---|---|---|---|---|---|
| Ubuntu 24.04.5 live-server（官方 .torrent，`releases.ubuntu.com`） | 4.08GB | 4.1s | 2.0s | 3.0s（files=1） | **206**，`Content-Range: bytes 0-1048575/4080486400`，3.2s 收满 1MiB | **PASS** |
| Sintel（webtorrent-fixtures） | 5.49GB | — | 3.0s | 3.0s | **206**，11.3s 收满 1MiB | **PASS**（2 live seeders） |
| Big Buck Bunny（webtorrent-fixtures） | 434MB | 4.1s | 无 | 无（files=0） | `HTTP_500`（14.2s） | **死 swarm**（DHT 残留 total=2、live=0） |

补充：Ubuntu 首轮复测（`g2-egress-ubuntu.json`）首 live peer 5.1s、元数据 6.1s、首片 4.9s、末态 live=11/total=105；Sintel 末态 live=2 seeders。两次结果一致，非偶发。

### 2.3 远端 Range seek（不全量下载）

| 样本 | 落点 | 结果 | 耗时 |
|---|---|---|---|
| Ubuntu 4.08GB | 81,609,728 B（2%） | **206**，`bytes 81609728-82134015/4080486400`，收满 512KiB | 1.7s |
| Sintel 5.49GB | 54,904,552 B（1%） | **206**，收满 512KiB | 8.5s |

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

- 场景：点击死 swarm（bunny）行；QA 强制 `metadataTimeoutMs/stallTimeoutMs=35s`，首帧等待上限 60s。
- 结果：起播失败，UI **有明确反馈**——`.sfv-torrent-status` = 「起播失败」，播放层文案「自动转完整下载失败：操作失败，请稍后重试」，并给出「换源重试 / 转完整下载 / 关闭」动作；任务与磁盘清理正常（tasks=[]、disk zero）。
- 附带发现：流式失败会自动尝试「转完整下载」（qBt），因 **qBt exe 缺失**（G1 已登记）而失败；用户仍有手动兜底，故不构成阻塞。

## 3. 问题清单

### ① bunny fixture 已是死 swarm —— 样本问题（非产品缺陷）

- 现象：同一 fixtures 仓库的 sintel 可达（2 seeders），bunny 无任何 live peer、无元数据，内核 `/stream` 回 `HTTP_500`。
- 定性：样本自身 DHT 群体消失（2013 年种子），不是出口或产品问题；出口由 sintel/Ubuntu 双侧证实。
- 处置：本批以 Ubuntu（官方 tracker）+ sintel（DHT）作为公网对照；建议后续公网实测优先官方 tracker 样本。**不改产品代码**。

### ② 死种/慢源用户等待过长 —— 体验项，登记 G5

- 现象：QA 默认 `metadataTimeoutMs=180000`、`stallTimeoutMs=180000`（`stream-kernel-settings.json` overrides）；死种场景首帧等待 180s 才失败（默认产品值 90s）。
- 定性：既有预算偏保守，属体验/性能取舍，非功能缺陷；错误最终会 surfaced。
- 处置：登记 G5，建议评估「元数据超时后更早提示 + 保留后台继续取种」的可选策略。

### ③ 流式失败自动「转完整下载」依赖 qBt，而 qBt 随包缺失 —— 已知缺口（本批不扩大）

- 现象：死种错误面板显示「自动转完整下载失败：操作失败，请稍后重试」。
- 定性：与 G1 登记的「qBt 打包声明缺失 + 默认启用」同源（主计划 §6-1 待主人裁决），本批不在范围内。
- 处置：维持登记；手动「换源重试/关闭」可用，不阻塞。

### 阻塞缺陷

- **本批未发现崩溃 / 数据错误 / 卡死等阻塞缺陷**，故无产品代码修复与新增回归用例。

## 4. 测试更新

- 无新增/修改仓库测试用例（未发现阻塞缺陷；红线「测试只增不减」不被违反）。
- 本批脚本全部位于 `_scratch/g-series/tools/`（`.gitignore` 覆盖），未入库。

## 5. 真机项登记（移交 G5）

- 真弱网（Clumsy/WinDivert：丢包 5% / 延迟 / 抖动）：本机无 Clumsy，未覆盖；本批仅覆盖带宽上限。
- 公网 swarm 在真实家庭/办公出口的表现（本机放行不代表所有网络）。
- 通过完整 GUI 做公网 swarm 起播：Sintel 码率约 50Mbps、bunny 已死，未做整段连播；建议取低码率公开样本复测。
- qBt 可用性（依赖打包裁决）与「转完整下载」链路。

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
