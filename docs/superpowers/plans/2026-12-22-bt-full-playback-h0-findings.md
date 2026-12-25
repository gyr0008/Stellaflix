# H0 · 片单可用性核实与判定基线（findings）

- 日期：2026-12-26（本地时间；tracker scrape 等 UTC 时间已在文中被标注）
- 执行批：H0（**只读核实批**，未修改 `desktop/`、`public/`、`tests/` 任何实现代码）
- 上游：`docs/superpowers/plans/2026-12-22-bt-full-playback-plan.md` §1 / §3-H0 / §5
- 工作区：Stellaflix 本地工作区（Windows / PowerShell / Node v24.18.0；不写用户名路径）
- 合规：仅使用 CC-BY / 公共领域 / 官方分发内容；不涉及任何 PT 私有种子。

## 0. 结论速览

- **片单成立**：公网存在活跃 peer 且可**完整下载**的 Blender CC-BY 短片共 4 部（Big Buck Bunny / Sintel / Tears of Steel / Cosmos Laundromat 的 WebTorrent 官方种子），全部在 H0 内实测 **100% 完成下载 + aria2 piece 校验通过 + ffprobe 全片规格读取成功**。合计 1,198,038,451 B = 1,142.5 MiB ≈ **1.12 GiB**（限制 ≤3 GiB）。
- **体积口径备注**：上述四个分量是 **torrent 声明的总字节**（含外带 SRT/poster 等附属文件），**视频本体更小**——Big Buck Bunny mp4 276,134,947 B、Sintel mp4 129,241,752 B、Tears of Steel webm 571,346,576 B、Cosmos Laundromat mp4 220,087,570 B（四者合计 1,196,810,845 B）。单次限额表述（≤1.5 GiB／次、总 ≤3 GiB）不变。
- **主计划 #1/#2 的 fixture 种子不可用**：`webtorrent-fixtures` 的 `bunny.torrent`（`af8f10f3…`）是 **private=true 且 announce=null** 的死种子；`sintel.torrent`（`c334138e…`）swarm 近乎死亡（0 seeders / 2 leechers，产品内核 40s 探针累计仅 0.8 MiB 且远端 seek 超时，aria2 限时 150s 取到 0 B）。**两者都必须替换为同内容的 WebTorrent 官方种子**（infoHash 见 §2）。
- **archive.org 候选 BLOCKED**：本机对 `archive.org` DNS/HTTPS 均不可达（复核取证 `_scratch/g-series/evidence/h0-netdiag-archive.json`，UTC 2026-12-25T17:28Z：DNS ECONNREFUSED、HTTPS 8s 超时后 ECONNRESET），未核实条目内容，不做任何推测性归因。「BT 通道 vs 内容本身」对照改用 **WebTorrent 官方种子的 `url-list` HTTP web seed + Blender 官方下载目录（含 .md5）** 完成取证（`_scratch/g-series/evidence/h0-webseed.json`）。
- **前提修正**：主计划 §1-#5 与 §5 写「本机无 ffmpeg/ffprobe」——实测 **`_up_/media/ffmpeg.exe | ffprobe.exe` 可用（version 9.1-essentials_build-www.gyan.dev）**，规格探测不再受限，本文所有规格均为 ffprobe 直读全片的高可信结果。

---

## 1. 判定标准确认与量化阈值细化

主计划 §1 的六条「完整播放判定标准」予以确认，并细化为**可在 H1 自动/半自动核对的量化口径**（阈值来源＝本批实测数据，不拍脑袋）：

| 编号 | 判定项 | 量化口径（H1 执行） | 本批基线 |
|---|---|---|---|
| ① | 全片连续 / 分段覆盖无缝 | 分段请求的 `Content-Range` 首尾相接、拼接后总字节数 = 文件 size；或连续播放无 buffering 中断 >3s | 产品内核对官方 Sintel 实测：head `bytes 0-1048575/129241752` + seek `bytes 64620876-65145163/129241752` 均 206 且范围正确（见 §4-③） |
| ② | 任意位置 seek 后恢复 | 对 ≥3 个不同 offset（头部 / 中部 / 尾部）发 Range，均返回 206 且 `receivedBytes` 与请求长度一致；单次 seek 数据到达 ≤30s（1080p 量级） | 官方 Sintel 中部 seek 64,620,876 B：18.95s 收到 524,288 B（≈27.0 KiB/s）；fixture Sintel 4K 远端 seek 超时（见 §7） |
| ③ | 音轨/字幕切换生效 | 多轨片的音轨数 / 字幕轨数可在内核 `files` 中枚举，切换请求返回 200/206 | 官方 Sintel 内核 `files` 枚举 11 个文件（视频 index 6 + 9 个 SRT + poster） |
| ④ | 暂停/恢复/快进正常 | 暂停期间磁盘/内存增长为 0；恢复后 5s 内速率回到暂停前量级 | 待 H1（本批未起播放器） |
| ⑤ | 内存/磁盘有界 | 记录播放全程峰值；TorrServer `CacheSize=67108864`（64 MiB）+ `UseDisk=false` 内存滚动窗口，峰值不应随时长单调增长 | 内核设置已确认（§4-③）；播放态峰值待 H1 |
| ⑥ | 结束后按边看边删清理 | 任务 remove 后 session 目录无残留、无孤儿进程/监听端口 | **本批发现回执异常**：`remove` 返回 `{ok:false}`，且回执缺 error/耗时字段、与当前工具/客户端契约不一致（§4-③），需 H1 按 §8 模板复测 |

**规格合格线**（沿用主计划 §1）：分辨率高度 ≥720px、时长 ≥5min、音轨数 ≥1、字幕轨道/外带字幕可获取。按此线：**官方 Sintel 只有 1024×436，不合格**（详见 §6 定位说明）。

---

## 2. 候选核实表（逐项结论）

| # | 候选（主计划口径） | infoHash | 结论 | 关键证据 |
|---|---|---|---|---|
| 1 | Big Buck Bunny 1080p（webtorrent-fixtures `bunny.torrent`） | `af8f10f30bf9aefecf3686922bfa0d5bd290a395` | **BLOCKED（死种子）** | `private=true`、`announce=null`、`createdBy=uTorrent/3320`；opentrackr HTTP scrape 返回 `files={}`（bodyLen 11）；产品内核探针（九期 G2 既有证据，UTC 2026-12-21T20:24Z）：约 75s 观察窗 `peakPeers=0`、`firstPeerAt=null`、`gotInfo=null`，prefetch `HTTP_500`、终态 `HTTP_404`（`_scratch/g-series/evidence/g2-egress-bunny.json`） |
| 1' | **同内容替代**：WebTorrent 官方 Big Buck Bunny | `dd8255ecdc7ca55fb0bbf81323d87062db1f6d1c` | **OK** | opentrackr UDP scrape @2026-12-25T16:28Z：504 seeders / 148 leechers / 18,683 completed；实测 100% 下载（§4） |
| 2 | Sintel 4K（webtorrent-fixtures `sintel.torrent`） | `c334138ef5bfc2d568ea7324e0e2a3a7ec229bdd` | **部分可用但不推荐（本轮不使用）** | 单文件 MKV `Sintel.2010.4K.DMRip.x264.DD.DTS.SRT-MaLLIeHbKa.mkv`（5,490,455,272 B）；opentrackr 0 seeds / 2 leechers / 4 downloaded；产品内核 40s 观察：`liveSeeders=2/total=4`，head 请求 458,752 B 用时 41,664ms（≈11 KiB/s），远端 offset 2,745,227,636 seek **TORRSERVER_TIMEOUT 40,007ms**，累计 `loadedSize=851,968 B`（0.015%）；aria2 `--stop=150` 实测 0 B（终态 `INPR`；过程进度行 CN 在 2–6 波动、SD:0，末次进度行 `CN:4`）。体积 5.1GiB 亦超本批单次配额 |
| 2' | **同内容替代**：WebTorrent 官方 Sintel | `08ada5a7a6183aae1e09d831df6748d566095a10` | **OK（可完整获取）** | opentrackr 405/149/35,214（explodie 另有 88/48/0）；实测 100% 下载（§4）。**注意分辨率仅 1024×436** |
| 3 | archive.org PD 长片（*Night of the Living Dead* 等） | — | **BLOCKED（本机网络不可达）** | 复核取证 `_scratch/g-series/evidence/h0-netdiag-archive.json`（UTC 2026-12-25T17:28Z）：`dns.resolve4('archive.org')` → ECONNREFUSED；HTTPS GET 8s 超时后 ECONNRESET；条目内容未核实 |
| 4 | archive.org 上 Blender 官方条目（BT vs HTTP 对照） | — | **BLOCKED（同上）；对照以替代方案完成** | 证据文件同 #3；WebTorrent 官方种子自带 `url-list` HTTP web seed：HEAD 200、`content-length` 精确匹配、`accept-ranges=bytes`（复测见 `_scratch/g-series/evidence/h0-webseed.json`）；Blender 官方下载目录清单本次复测重新取到（§4-④）。archive.org 条目本身未核实 |
| 5 | 本地 ffmpeg 生成基线 | — | **OK** | `_up_/media/ffmpeg.exe` 9.1 可用；已生成 `gen-baseline.mp4`（1280×720 / 30fps / 20.0s / h264+aac / 597,908 B / SHA256 `A82857166D2B9AA9820125CC16D7337F66790574429E64FA0FFB6F040F23E656`） |

---

## 3. Peer 活跃度证据（tracker scrape）

工具：`_scratch/g-series/tools/h0-tracker-probe.js`（HTTP scrape，`info_hash` 为 20 字节二进制逐字节 `%XX` 编码）、`h0-udp-tracker.js`（UDP connect/scrape，protocol_id `0x41727101980`）、`h0-torrent-meta.js`（自写 bencode 解析 infoHash/pieceLength/trackers/url-list）。原始响应保留二进制键，ASCII 用 latin1、二进制用 hex 双通道显示。

### 3.1 WebTorrent 官方免费种子（opentrackr `udp://tracker.opentrackr.org:1337` scrape，UTC 2026-12-25T16:28:07Z）

| 种子 | infoHash | 大小 (B) | seeders | leechers | downloaded |
|---|---|---|---|---|---|
| Big Buck Bunny | `dd8255ecdc7ca55fb0bbf81323d87062db1f6d1c` | 276,445,467 | 504 | 148 | 18,683 |
| Cosmos Laundromat | `c9e15763f722f23e98a29decdfae341b98d53056` | 220,864,086 | 87 | 134 | 1,282 |
| Sintel | `08ada5a7a6183aae1e09d831df6748d566095a10` | 129,302,391 | 405 | 149 | 35,214 |
| Tears of Steel | `209c8226b299b308beaf2b9cd3fb49212dbd13ec` | 571,426,507 | 91 | 18 | 1,895 |

补充：explodie（`udp://explodie.org:6969`）对 Sintel 返回 88 seeders / 48 leechers / 0 downloaded。其余 tracker（leechers-paradise、coppersurfer、empire-js 等）UDP connect 超时——如实登记为「部分 tracker 不可达」，不影响 opentrackr/explodie 的结论。

### 3.2 实现正确性对照

Ubuntu 24.04.5 live-server 官方 HTTP tracker（`https://torrent.ubuntu.com/scrape`，UTC 2026-12-25T16:17:22Z）：792 seeders / 40 leechers / 14 downloaded，两个镜像 tracker 返回一致 → scrape 解析实现可信。

### 3.3 fixture 死/弱 swarm

- `bunny.torrent`：scrape 返回 `{}`（无任何 peer 记录）。
- `sintel.torrent`（fixture 4K）：scrape 0 seeds / 2 leechers / 4 downloaded。
- 结论口径沿用九期 G2：swarm 不可用**不得直接归因为应用缺陷**；本批以「 tracker 记录 + 独立客户端（aria2）+ 产品内核」三路证据互证。

---

## 4. 受限实测记录（真实取流）

**约束遵守**：单次下载 ≤1.5 GiB、总量 ≤3 GiB、单次 ≤15min、落点均在 `_scratch/g-series/h0-*`（已 gitignore）；未启动完整 app、未触碰主人真实 profile（QA 仅复制 settings.json 到隔离目录）。

**隔离与复原（硬约束，后续批次同样适用）**：只允许把 profile **复制**到 `_scratch/` 隔离目录供 QA，不得让内核/设置指向主人真实 profile；`--check-certificate=false` **仅限本批离线 aria2 取证命令**，产品内核、TorrServer 及任何默认/生产路径**禁止关闭 TLS 校验**；复测完成后清理 `kernel-data-*` 与下载落点。

### 4.1 完整下载（aria2c 1.23.0；命令行见下，不记录安装绝对路径）

统一命令模板（`<torrent>` 为 WebTorrent 官方种子）：

```powershell
aria2c -d <落点目录> --seed-time=0 --file-allocation=none `
  --allow-overwrite=true --check-certificate=false `
  --stop=900 --console-log-level=notice --enable-color=false <torrent>
```

`--stop=900` 为 15min 兜底，四次下载均未触发；`--check-certificate=false` 用于绕开本机 CA 缺口（日志曾报 `SSL/TLS handshake failure: unable to get local issuer certificate`，关闭校验后 web seed 正常 200）——属**环境工具链问题，非内容/swarm 问题**。

| 片 | 起始→完成（本地） | 耗时 | 体积 | 平均速率 | 峰值（控制台读数） | 完成度 |
|---|---|---|---|---|---|---|
| Big Buck Bunny | 00:43:31.96 → 00:46:55.11 | 203.2s | 276,445,467 B（263 MiB） | 1.30 MiB/s | ~10 MiB/s（swarm 爬坡后） | 100%，aria2 piece 校验无 checksum 报错 |
| Sintel | 00:48:30.58 → 00:50:04.99 | 94.4s | 129,302,391 B（123 MiB） | 1.31 MiB/s | ~10 MiB/s | 100% |
| Tears of Steel | 00:50:47.07 → 00:54:35.51 | 228.4s | 571,426,507 B（544 MiB） | 2.39 MiB/s | 9.8 MiB/s（末段） | 100%；中途出现一次速率崩塌（CN 57→11、DL 一度 ~170KiB/s、ETA 53min）后自行恢复 |
| Cosmos Laundromat | 00:55:00.21 → 00:56:37.47 | 97.3s | 220,864,086 B（210 MiB） | 2.16 MiB/s | ~10 MiB/s | 100% |

合计 1,198,038,451 B = 1,142.5 MiB ≈ **1.12 GiB < 3 GiB**；四次单次均 <15min。四个分量为 torrent 声明总字节（含外带 SRT/poster），视频本体分别为 276,134,947 / 129,241,752 / 571,346,576 / 220,087,570 B。日志：`_scratch/g-series/h0/aria-{bbb3,sintel,tos,cosmos}.log`（含 `Download complete:` 行与 `share ratio was 0.0, uploaded/downloaded=0B/<size>` 行）。

> 诚实性备注：峰值速率来自 aria2 控制台进度行瞬时读数（当次会话输出），**未持久化到磁盘日志**；如需可复现的峰值，应加 `--summary-interval=1` 并用 RPC `tellStatus` 采样。磁盘日志可复现的是起止时间与完整体积（平均速率）。

意外记录：一次误用官方 `sintel.torrent` 重复下载（`-d dl-sintel-fixture`，中途主动中止，未得到全片），其价值是留下了**起播爬坡曲线**（约 90s 内 CN 1→45、SD 0→18、DL 10KiB→563KiB/s）；该目录数据不作为证据使用。

### 4.2 弱 swarm 限时尝试（fixture Sintel 4K）

`aria2c ... --stop=150 _scratch/bt-fixtures/sintel.torrent`（落点 `dl-sintel4k-head`，2026-12-26 01:02:10 起）：终态 **`INPR`、`0 B`**——日志 `_scratch/g-series/h0/aria-sintel4k-head.log` 末尾为 `12/26 01:04:40 [NOTICE] 150 second(s) has passed. Stopping application.` 与 `67e682|INPR|       0B/s|_scratch/g-series/h0/dl-sintel4k-head/Sintel...mkv`；过程进度行 CN 在 **2–6** 间波动（末次进度行 `CN:4 SD:0 DL:0B`，`SD:0` 全程为 0），退出码 7。结合 §2#2 的内核数据（head 458,752 B / 41.7s），判定该 fixture 在当前网络下**不可用于实测**。

### 4.3 产品内核取流探针（官方 Sintel，`_scratch/g-series/tools/h0-swarm-probe.js`）

直接调用 `desktop/stream-kernel` 的 `createTorrserverKernel`（复制 QA settings.json，DHT 开、上传关，180s 看门狗）：

- 内核启动 7,074ms；首个 peer 5,056ms；`gotInfo` 6,069ms；观测期 peakPeers=3（活跃连接数显著低于 swarm 规模 total=354，受 TorrServer `ConnectionsLimit` 默认上限影响，但非零）。
- 动态定位视频文件：`videoFileIndex=6`（`Sintel/Sintel.mp4`，1-based；`fileIndex=1` 指向 `Sintel.de.srt`，直接对 64MB 偏移取 Range **预计** 416——本次**未实测** index=1 的 Range，属推断；H1 可用官方 Sintel 顺带实测，探针已按动态定位修复同一坑）。
- `prefetch(hash,{fileIndex:6,start:0,maxBytes:1MiB})`：**206，`bytes 0-1048575/129241752`，1,048,576 B，用时 5,586ms**（≈183 KiB/s）。
- 中部 seek：offset 64,620,876 → **206，`bytes 64620876-65145163/129241752`，524,288 B，用时 18,950ms**（≈27.0 KiB/s）。
- 终态：`live=17 / liveSeeders=17 / total=354`，`loadedSize=5,488,640 B`。
- 引擎设置：`DisableDHT=false`、`RetrackersMode=1`、`CacheSize=67108864`（64 MiB）。
- **`remove` 回执 `{ok:false}`** —— 如实登记。契约提示：该回执**未携带 error/耗时字段**，与当前探针工具（`_scratch/g-series/tools/h0-swarm-probe.js` 的 `steps.remove` 契约会记录 `{ok,error}`）及当前客户端（`torrserver-client.js` 的 `requestJson` 失败必带固定 error 串）的输出契约不一致；不排除当时运行细节与磁盘现状存在差异，需 H1 复测区分「探针时序/参数」与「清理路径缺陷」。
- 原始证据：`_scratch/g-series/evidence/h0-swarm-sintel-official.json`。

### 4.4 「BT 通道 vs 内容本身」对照（替代 #4）

- WebTorrent 官方种子自带 `url-list`（HTTPS web seed）：对真实路径 `/torrents/Big%20Buck%20Bunny/Big%20Buck%20Bunny.mp4` HEAD 得 200、`content-length` 与种子声明精确一致、`accept-ranges=bytes`（首次用错误路径得过 404，已纠正）。**H0 复测证据**：`_scratch/g-series/evidence/h0-webseed.json`（含 UTC 时间戳；BBB status=200 / content-length=276,134,947 / accept-ranges=bytes，Sintel 同理 content-length=129,241,752）。
- 吞吐对照：HTTP 单连接取 4 MiB 用时 289.9s ≈ **14.1 KiB/s**；BT swarm 聚合峰值 ~10 MiB/s → **通道差异显著，内容本身完整**（piece 校验 + ffprobe 双重确认）。
- Blender 官方下载目录可达且提供 `.md5`：`peach/bigbuckbunny_movies/`（`big_buck_bunny_1080p_h264.mov.zip` 725,106,348 B）、`durian/movies/`（`Sintel.2010.1080p.mkv.zip` 1,179,531,420 B、`Sintel.2010.4k.mkv.zip` 4,506,488,537 B、`sintel_4k.mov.zip` 5,471,005,010 B、`Sintel-Bluray.iso` 1,593,180,160 B）。**本次复测重新取到完整清单**（含体积，落盘于 `h0-webseed.json` 的 `parsed.peachBigBuckBunnyMovies` / `parsed.durianMovies`）。可作为后续「同内容不同发行版」校验源。

---

## 5. 规格探测结果（ffprobe 9.1 直读全片，高可信）

| 片 | 容器/编码 | 分辨率 | 帧率 | 时长 | 音轨 | 内嵌字幕 | 外带字幕 | SHA1 / SHA256 |
|---|---|---|---|---|---|---|---|---|
| Big Buck Bunny | MP4 / h264 | 1920×1080 | 30 | 634.6s | mp3 48kHz stereo + ac3 48kHz 5.1 | 0 | 1（en） | `18CD76F6A91B799E7170B0EF51FAC0CF6BB6882B` / `AE51005850B0FF757FE60C3DD7A12D754D3CD2397D87D939B55235E457F97658` |
| Sintel | MP4 / h264 | **1024×436** | 24 | 888.064s | aac 48kHz 5.1 | 0 | 9（de/en/es/fr/it/nl/pl/pt/ru） | `50F1C70EEABBE3445D11A1C602C7851648156C2D` / `1DC6F2CA9762DFCC7D1B1843129A3E4F351D1FE935DEA2241C7B359C11EBC1D8` |
| Tears of Steel | WebM / vp8 + vorbis | 1920×800 | 24 | 734.167s | vorbis 48kHz stereo | 0 | 8（de/en/es/fr/it/nl/no/ru） | `CF4E06A2D7E60E41CFF98FA8163A0A0A5B03D3D9` / `328253280A05E6B14A92F1F43D818D9B7D38AB5D3F6D5D98606198FD3DAEF2FF` |
| Cosmos Laundromat | MP4 / h264 + aac | 1920×804 | 24 | 730.6s | aac 44.1kHz stereo | 0 | 4（en/es/fr/it） | `25C14461F067643515E93F1B89558C8AA78A74C1` / `ED4F43B895920072F8E995520D85F8470708A2909258AB5B6D102E7A3F5FCA0F` |
| 本地基线 gen-baseline.mp4 | MP4 / h264 + aac | 1280×720 | 30 | 20.0s | aac 44.1kHz mono | 0 | 0 | SHA256 `A82857166D2B9AA9820125CC16D7337F66790574429E64FA0FFB6F040F23E656` |

要点：四部的**内嵌字幕均为 0**，字幕能力只能靠外带 SRT 文件验证；音轨切换样本只有 BBB（双音轨 mp3/ac3）。fixture Sintel 4K 的规格**未实测**（MKV 头未取到，仅有种子声明文件名，不作规格依据）。

---

## 6. 最终片单（3–5 部 + 优先级 + 顺延规则）

优先级即执行顺序，前者不合格则顺延到下一部：

| 顺位 | 片 | infoHash | 为什么选它 | 验收定位 |
|---|---|---|---|---|
| 1 | **Big Buck Bunny**（官方 WebTorrent） | `dd8255ecdc7ca55fb0bbf81323d87062db1f6d1c` | 唯一满足全部规格线（1080p30、634.6s、双音轨、1 SRT），swarm 最健康（504 seeds） | 完整链路基线：起播 / seek / eof / 双音轨切换 |
| 2 | **Tears of Steel**（官方 WebTorrent） | `209c8226b299b308beaf2b9cd3fb49212dbd13ec` | 体积最大（544 MiB）的 VP8/WebM 样本，8 个外带字幕，含长时稳定性样本 | 长时播放、字幕挂载、VP8 解码路径 |
| 3 | **Cosmos Laundromat**（官方 WebTorrent） | `c9e15763f722f23e98a29decdfae341b98d53056` | 中等体积（210 MiB）、MP4/h264、4 字幕；与 ToS 形成「同批次不同片源」交叉验证 | 常规回归、多字幕切换 |
| 4 | **Sintel**（官方 WebTorrent） | `08ada5a7a6183aae1e09d831df6748d566095a10` | 时长最长（888s）、9 个外带字幕、swarm 健康（405 seeds） | **定位为「长片 + 多字幕」样本，不是高清样本**（1024×436 不满足规格线，需在 H1 标注） |
| 对照 | **gen-baseline.mp4**（本地生成） | —（本地文件 SHA256 见 §5） | 时长/编码/文件完全确定，无需网络 | 确定性回归对照（seek/暂停/内存基线），排除网络噪声 |

**顺延规则**：任一顺位在 H1 出现「100% 无法在 15min 内完成下载」或「播放中持续不可恢复」时，跳过该片并在 findings/实测记录中注明原因，继续下一顺位；不得为凑数放宽判定标准。fixture 种子（#1/#2）不再作为候选，仅在需要「弱 swarm 行为」时作为负面对照使用。

**规格线豁免口径**：Sintel（顺位 4）属**仅分辨率一项**的规格豁免（用途＝长片 / 多字幕验证），**不计入满足规格线的样本统计**；满足规格线的样本为 BBB / ToS / Cosmos 三部。

---

## 7. BLOCKED 与真机 / 灰度机复测项

| 项 | 状态 | 事实 | 需要的复测条件 |
|---|---|---|---|
| webtorrent-fixtures `bunny.torrent` | BLOCKED | private=true、无 tracker、scrape `{}`、内核 0 peer / HTTP_500 | 若确需该 fixture，需自备 seeder（本地播种）后复测 |
| webtorrent-fixtures `sintel.torrent`（4K） | 不推荐 | 0 seeds / 2 leechers；内核 head ~11 KiB/s、远端 seek 超时；aria2 150s 得 0 B | 真机 / 灰度机 P2P 出口 + 更长时间窗；单文件 5.1GiB 亦超本批单次配额 |
| archive.org PD 长片（#3） | BLOCKED | DNS ECONNREFUSED、HTTPS ECONNRESET；复核取证 `_scratch/g-series/evidence/h0-netdiag-archive.json`（UTC 2026-12-25T17:28Z） | 换到可访问 archive.org 的网络后再核实条目与 magnet |
| archive.org Blender 条目（#4） | BLOCKED | 同上（同一证据文件）；对照已由 web seed + 官方下载 .md5 替代 | 同上；若复测，优先取 `Sintel.2010.4k.mkv.zip`（4,506,488,537 B）做同内容对照 |
| 4K 高码率出口压力 | 未测 | 本批未获得任何 4K 数据 | 需真机 + 更长窗口；建议先用 HTTP 直链测出口，再决定是否需要 4K 片单 |
| 沙箱 UDP/DHT 受限 | 部分受限 | 多个 UDP tracker connect 超时；官方 Sintel 内核仍建连（5s 内首个 peer） | 真机复测 DHT/UDP tracker 连通性；失败不得归因应用 |
| aria2 证书链 | 环境缺口 | 需 `--check-certificate=false` 才能用 HTTPS web seed | 为工具链补 CA 证书；生产内核走 TorrServer 自身 TLS，不受影响 |
| 内核 `remove` 回执 `{ok:false}` | 待复测 | 官方 Sintel 探针末尾 remove 失败；回执缺 error/耗时字段，与当前工具/客户端契约不一致（见 §4-③） | H1 复测并按 §8 模板记录 `{httpStatus, body, error, ms, probeSha256}`，区分探针调用问题 vs 清理缺陷 |

---

## 8. 证据模板（H1 复用）

每部片单次实测记录以下字段（缺失即判不合格，禁止推测填写）：

```text
片单顺位 / infoHash / 许可
种子来源 URL 与 .torrent 落盘路径、SHA256(torrent)
scrape 时间与 seeders/leechers/downloaded（注明 tracker 与协议）
下载命令全文（含全部 flags）与起止时间（本地时间，精确到秒）
落点路径、每文件大小、总体积、完成度
平均速率（体积/耗时）与峰值（注明读数来源；建议 --summary-interval 采样）
aria2 校验结果（有无 checksum 报错）、SHA1/SHA256(媒体文件)
ffprobe 规格：分辨率/帧率/时长/音轨数与编码/内嵌字幕数/外带字幕清单
内核探针：kernelStart/firstPeerAt/gotInfo/peakPeers/fileIndex/prefetchHead Content-Range/prefetch ms/seek offset+Content-Range+ms/final live,liveSeeders,total,loadedSize/remove 回执（字段 `{httpStatus, body, error, ms, probeSha256}`）
分段覆盖的 Content-Range 列表与拼接总字节数核对
Blockquote 形式的「失败/受限说明」（命令、时间、原始错误串）
```

> **探针工具先冻结版本**：每次取证在记录中附 `probeSha256 = SHA256(h0-swarm-probe.js)`，避免工具版本漂移导致 remove 等字段契约不可比。

---

## 9. 对 H1 的建议

1. **用 Torznab stub 注入片单时直接使用官方 infoHash**（§6 表），不要再用 webtorrent-fixtures 的两个 hash；stub 每条候选附 `url-list` web seed 标记，便于「通道 vs 内容」对照。
2. **首选用 Big Buck Bunny 打通全链路**（起播→seek→音轨切换→eof→删除清理），再用 ToS 做长时/字幕，Cosmos 做交叉回归，Sintel 做多字幕长片。
3. **重点关注**：① 起播冷启动（内核首 peer 5s 级，但活跃连接数显著低于 swarm 规模：peakPeers=3 vs total=354，受 TorrServer `ConnectionsLimit` 影响）——这正是 H3-C 预热要解决的；② `remove` 回执 `{ok:false}` 是否复现，并按 §8 记录完整字段；③ 分段覆盖拼接的字节核对（用 §8 模板字段）。
4. **多文件 torrent 的 fileIndex 动态定位：产品侧已实现，不登记为缺陷**。只读核查依据：`desktop/ipc-video.js` 的 `pickStreamFileIndex()`（:323）、`kernelFileIndexOf()`（:343，负责数组位置 → TorrServer 1-based 换算）、`resolveStreamFileIndex()`（:370），调用点约 :1096 / :1133 / :1150 / :1318 / :1325，桥接层始终显式传值；`desktop/stream-kernel/torrserver-client.js` prefetch 的 `idx` 缺省 1（:295）仅是兜底。残余风险＝「扩展名优先」策略在含多个视频文件（预告片/花絮）的种子中可能选中非正片，建议 H1 用官方 Sintel 顺带回归。
5. **放弃「边看边删下保留全片」的幻想**：H1 的整段核验以「分段 Content-Range 覆盖 + 时序记录」为准（§1-①），与主计划 §2-1 一致。
6. 若 H1 需要 4K / 超长片，先在真机/灰度机用 HTTP 直链测出口与 swarm，再决定是否把 fixture Sintel 4K 或 Blender 官方 4K zip 纳入片单。

---

## 附：本批证据文件索引

- 脚本：`_scratch/g-series/tools/{bencode.js,h0-torrent-meta.js,h0-tracker-probe.js,h0-udp-tracker.js,h0-swarm-probe.js,h0-netdiag-archive.js,h0-webseed.js}`
- tracker/swarm JSON：`_scratch/g-series/evidence/{h0-udp-trackers.json,h0-tracker-bunny.json,h0-tracker-sintel.json,h0-tracker-ubuntu.json,h0-sintel-egress.json,h0-swarm-sintel-official.json,g2-egress-bunny.json}`
- 评审返修补证 JSON：`_scratch/g-series/evidence/{h0-netdiag-archive.json,h0-webseed.json}`
- 下载日志与落点：`_scratch/g-series/h0/aria-*.log`、`_scratch/g-series/h0/dl-{bbb,sintel,tos,cosmos}/`
- 本地基线：`_scratch/g-series/h0/gen-baseline.mp4`
- 本文件为 H0 唯一交付物；`desktop/`、`public/`、`tests/` 未被修改。
