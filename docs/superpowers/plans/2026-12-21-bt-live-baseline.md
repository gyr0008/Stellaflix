# 九期 G0 · BT 实测基建与基线（只读/脚本批）

- 日期：2026-12-21（评审返修：2026-12-22）
- 执行：G0（测试基建与基线，不改产品业务代码）
- 上游计划：`docs/superpowers/plans/2026-12-21-bt-leftover-and-live-test.md` §1 / §3-G0
- 结论：**基线一条链 PASS**（起播 6.85s、±60s seek PASS、eof 自动删 4.05s、内核任务与磁盘归零）。样本清单与隔离 QA 已落盘；发现 4 个移交项（见 §7）。
- 评审返修摘要：复现命令与产物路径对齐；隐私收敛（真实凭证/个人源与整屏截图剔除，证据只留时序/日志 JSON）；manifest 来源固定 commit + `torrentSha256` + alice/folder 的 CRLF→LF 定性；seeder 结论重定位为「本地测试 swarm 做种端选型」（非内核缺陷）；基线门控口径与 `baseline.js` 对齐；qBt 登记升级为「打包声明缺失＋默认启用」组合缺陷。

## 1. 样本落地与清单

- 来源：GitHub `webtorrent/webtorrent-fixtures`（MIT；README 声明内容 PD/CC）。浅克隆到 `_scratch/bt-fixtures-repo`，工作副本在 `_scratch/bt-fixtures/`（内容本体不入库，`_scratch/` 已 gitignore）。
- **来源固定**：清单 `sourceUrl` 全部指向具体 commit `bab825076af799eeb37a729de06f2e58bd02557a`（由 `gh api repos/webtorrent/webtorrent-fixtures/commits/master --jq .sha` 取得），避免 master 漂移导致清单与上游不一致；可用 `G0_FIXTURES_COMMIT` 覆盖。
- 工具：`_scratch/g-series/tools/build-manifest.js`（自写 bencode 解析，infohash 取原始 info dict 字节 sha1，并与 `desktop/stream-kernel/btih.js` 做 magnet 往返校验）。
- 产物：`tests/fixtures/bt-seed-manifest.json`（9 个种子：alice / leaves / leaves-metadata / folder / numbers / lots-of-numbers / bunny / sintel / corrupt）。字段含 name、sourceUrl（固定 SHA）、`torrentSha256`、license、contentLicense、sizeBytes、infoHash、magnet、files[]、contentLocal、`normalizedFiles?`、usableNote、verify。重复执行生成器逐字节一致（`generatedAt` 固定）。
- 关键核实：
  - `leaves`、`leaves-metadata`、`numbers`、`lots-of-numbers` 本地内容与种子分片**逐 piece 校验一致**，可直接起种。
  - **`alice` / `folder` 的差异是 CRLF→LF**：仓库文本为 CRLF 版（`alice.txt` 167518B，含 3735 个 CR；`folder/file.txt` 16B，含 1 个 CR）。去 CR 做 LF 归一后大小恰为种子声明值（163783B / 15B），且**与种子分片逐 piece 匹配**。故 `usableNote` 记「本地为 CRLF 版，LF 归一后可起种」；归一副本落在 `_scratch/bt-fixtures/normalized/`（不入库），清单以 `normalizedFiles` 记录相对路径。注意原始字节仍与种子不一致（`piecesMatchLocalContent=false`），不可直接拿原文件起种。
  - `bunny`(434MB) / `sintel`(5.49GB) / `corrupt` 仅仓库分发 `.torrent`，内容未下载（按计划不下载超大内容）。
  - `leaves` 与 `leaves-metadata` infohash 相同（d2474e86…），为元数据变体。

## 2. seeder 盘点与 qBt 形态

- 本机客户端：`qbittorrent* / transmission-* / deluge / rtorrent / ffmpeg` 均不在 PATH；发现 `aria2c 1.23.0`（Netease 便携路径）。`_up_/media/ffmpeg.exe|ffprobe.exe` 可用，`_up_/resources/rqbit/rqbit.exe` 可用。
- 应用内置 qBt（`desktop/download-manager.js`）：便携版 qBittorrent + WebUI，默认 `exePath=_up_/resources/qbittorrent/qbittorrent.exe`，端口 8080。**该可执行体缺失且打包声明未覆盖，属「打包声明缺失＋默认启用」组合缺陷，详见 §5-2**。
- 本地 swarm 方案（已验证）：**tracker（`_scratch/g-series/tools/tracker.js`）+ rqbit 做种 + TorrServer 取流**；另加 **aria2c 辅助做种**（见 §5-1）。端口 tracker 41100 / rqbit API 41101 / rqbit BT 41102。

## 3. 隔离 QA

- 目录：`_scratch/g-series/qa-userdata`（从真实 profile 复制 library.db / sources / video-vault / torznab-indexers 等；不写主人 profile）。
- **隐私收敛（评审返修）**：QA 副本已剔除真实凭证/个人源文件（`sources/qing-gateway-ticket.json`、`sources/active-source.json`、`sources/qing-device-id`、`sources/sources.json`；应用运行可能再生成仅含内置源的空壳 `sources.json`，不含凭证）；旧整屏截图（含主人桌面/小组件）已删除，`baseline.js` 不再截图，证据只保留时序/日志 JSON。
- 预置：`stream-kernel-settings.json = {"version":1,"overrides":{"mode":"on","defaultKernel":"torrserver","metadataTimeoutMs":180000,"stallTimeoutMs":180000}}`（超时放大仅为 QA 容忍慢速本地 swarm，非产品改动）。
- 启动参数沿用 R2-2：`STELLAFLIX_STARTUP_QA_HIDDEN=1`、`STELLAFLIX_STARTUP_QA_USER_DATA=<副本>`、`STELLAFLIX_QA_SERVER_PORT=34066`、`STELLAFLIX_NO_SINGLE_INSTANCE=1`。
- 入口说明：详情→候选面板依赖 Torznab 索引器（本机预设均 disabled、无 Jackett），故基线用 `SFV.globalPlayer.startMagnet(magnet,{name,view,sizeBytes})` —— 这是产品自身「SPECIAL_PROTO 磁力直连」路径，等价「候选面板已选中该磁力」。伪索引器留 G1。

## 4. 基线结果（`_scratch/g-series/tools/baseline.js`）

证据：`_scratch/g-series/evidence/baseline-steps.json`（18 步完整时序/数据，评审返修补跑生成）、`baseline-console.log`、`baseline-result.json`（摘要）、`seeder-comparison.json`（做种端对照）。**不含整屏截图**。样本：ffmpeg testsrc2 生成 180s / 640×360 / 6.14MB（确定性），自建 torrent + 本地 tracker。

| 环节 | 结果 |
|---|---|
| swarm_ready | tracker/rqbit/aria2 就绪；seeder add 200，100% |
| start_magnet | ACCEPTED |
| 起播 | **PLAY_OK true，6.85s**；stage `playing=1`；mpv overlay 1100×619 visible |
| seek | POS0=0.04、DUR=180；+60 → 落点 62.48（err 2.48s）；−60 → 落点 4.52（err 2.52s）；**VERDICT PASS** |
| eof | SEEK_EOF(176) 后 **EOF_DELETED true，4.05s**（内核任务清空） |
| 磁盘归零 | `downloads/session` 空、`stream-index.json entries={}`、`kernelTasksEmpty=true` |

门控口径（文档与 `baseline.js` 唯一对齐）：

- **seek 阈值 ±3s**：`SEEK_TOLERANCE_SEC = 3`，+60/−60 落点误差均 ≤3s 记 `seekVerdict=PASS`。
- **verdict 纳入 seekVerdict**：`verdict = playOk && seekVerdict==='PASS' && deletedBy && diskZero` 四者齐备才 `PASS`。
- **`baseline-result.json` 的 `steps`** 为「步骤名 + 时间」摘要（`stepsDetailFile` 字段指向 `evidence/baseline-steps.json`）；完整时序/数据只在 `baseline-steps.json`，两者不再混淆。

`baseline-result.json` 关键字段：`{"verdict":"PASS","playOk":true,"seekVerdict":"PASS","deletedBy":"eof","diskZero":true,...}`。

## 5. 阻塞点与限制（重要）

1. **本地测试 swarm 的做种端选型（非产品内核缺陷）**：仅 rqbit 做种时，TorrServer 长时间停在 `Torrent getting info`，元数据/分片取不动（`diag-kernel.log` / `diag-kernel-run.log`：`activePeers=0`、stat API `TORRSERVER_INVALID_ARGUMENT`）。对照证据（全部落盘 `evidence/seeder-comparison.json`）：
   - **rqbit↔rqbit 正常**：经本地 tracker 互传，B 下载 94/94 pieces、6143939B、1150ms（`seeder-rqbit-rqbit.log`、`diag3-tracker.log`）。
   - **LAN tracker 仍不行**：tracker 绑本机 LAN IP 后 TorrServer Range 仍 500（`seeder-lan-tracker.log`：`tsTotalPeers=6`、rqbit `live=0`；`lan-tracker.log`/`lan-seeder.log`）。
   - 加入 aria2c 后恢复并基线通过，但 **aria2c 同时改变 peer 数与元数据可得性**（它先下载全量再向 tracker 宣告），**不是单一变量**，不能据此判定 rqbit 单独做种存在缺陷。
   - 产品侧背景：默认内核 TorrServer `disableUpload=true` 本就不做种（`desktop/stream-kernel/settings-store.js:45`），rqbit 已退役（同文件 `RETIRED_KERNELS`，`settings-store.js:53`）。因此这是**测试 seeder 选型问题**。→ G1 只需决定「测试 seeder 是否常驻 aria2c」。
2. **qBt 打包声明缺失＋默认启用（组合缺陷）**：`package.json:159-168` 默认 `qbt.enabled=true` 指向 `_up_/resources/qbittorrent/qbittorrent.exe`，但 `build.extraResources`（`package.json:27-48`）与 `build.files`（`package.json:53-83`）**均未包含该目录**，且实测该目录不存在 —— 即「打包声明缺失＋默认启用」的组合缺陷，任何 qBt 回落/完整下载路径不可用。移交 G1/G5 裁决（随包投放 or 关闭默认/移除内置路径假设）。
3. **生命周期残留（疑似缺陷，待 G1 复核）**：eof 自动删后 `final` 快照仍见 mpv player/overlay（`players` 非空、overlay visible），与八期 §12「eof 后播放层未自动收起」一致；另一次运行（run7）中 `globalPlayer.close()` 返回 NOOP 且内核任务 20s 未回收。

## 6. 复现命令

依赖与替代方案：

- node（脚本承载）、Electron（`./node_modules/electron/dist/electron.exe`，基线宿主）、ffmpeg（`_up_/media/ffmpeg.exe`）。
- `_up_/resources/rqbit/rqbit.exe`、`_up_/resources/torrserver/TorrServer-windows-amd64.exe`（本地 swarm）。
- **aria2c 可选**：`baseline.js` 按 `G0_ARIA2C` 环境变量 → PATH 探测（where/which）→ 已知 Netease 便携路径依次解析；都缺失时基线照常运行，只是少一个辅助做种端。替代方案：把 `aria2c.exe` 放进 PATH，或 `set G0_ARIA2C=<绝对路径>`。

```
# 0) 样本仓库（一次性；内容本体不入库）
git clone https://github.com/webtorrent/webtorrent-fixtures.git _scratch/bt-fixtures-repo
#    将 .torrent 与文本内容按仓库布局放到 _scratch/bt-fixtures/（生成器读取该目录）

# 1) 重建样本清单（重复执行逐字节一致；sourceUrl 固定 commit SHA）
node _scratch/g-series/tools/build-manifest.js

# 2) 生成 180s 确定性样本
& .\_up_\media\ffmpeg.exe -f lavfi -i testsrc2=size=640x360:rate=25 -t 180 -pix_fmt yuv420p -c:v libx264 -preset veryfast -crf 34 -movflags +faststart _scratch\g-series\sample\g0-baseline.mp4

# 3) 生成 torrent + magnet 到显式路径（infoHash 应为 3bbaf879d23fcacc7161a08583fb1ef0259ca438）
node _scratch\g-series\tools\mktorrent.js _scratch\g-series\sample\g0-baseline.mp4 g0-baseline.mp4 41100 _scratch\g-series\sample\g0-baseline.torrent _scratch\g-series\sample\g0-baseline.magnet.txt

# 4) 基线（产物：evidence/baseline-steps.json、baseline-result.json、baseline-console.log）
& .\node_modules\electron\dist\electron.exe _scratch\g-series\tools\baseline.js

# 5) 做种端对照
node _scratch\g-series\tools\diag-two-rqbit.js
$env:G0_TRACKER_HOST='<本机LAN-IP>'; $env:G0_LAN_TORRENT='_scratch/g-series/sample/g0-lan.torrent'; node _scratch\g-series\tools\diag-lan.js
```

## 7. 留给 G1 的清单

- **测试 seeder 决策（唯一必答）**：测试 seeder 是否常驻 aria2c（对应 §5-1；这是测试基建选型，不涉及产品内核改动）。
- 用 manifest 中可直接起种的样本补三类链路：小文件（leaves 362KB）、多文件/子目录（numbers、lots-of-numbers——注意 fileIndex 与 `info.files` 顺序）、确定性视频（g0-baseline）；alice/folder 需先用 `normalizedFiles` 的 LF 副本起种。
- 验证「详情→候选面板→选集」全 GUI：搭本地伪 Torznab 索引器（返回上述 magnet），覆盖选集切换与 fileIndex。
- 复核 §5-3 两个疑似缺陷（close 不删、eof 后 overlay 未收起），确认后按红线修+补测。
- **qBt 组合缺陷裁决**（§5-2）：随包投放 qBittorrent，还是关闭默认/移除内置路径假设；移 G1/G5。
- 公网 swarm（bunny/sintel/Ubuntu）仍为 G2；本基线的 tracker 为极简实现，不支持 UDP/DHT/私有种子标志。
