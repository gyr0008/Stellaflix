# 九期 G0 · BT 实测基建与基线（只读/脚本批）

- 日期：2026-12-21
- 执行：G0（测试基建与基线，不改产品业务代码）
- 上游计划：`docs/superpowers/plans/2026-12-21-bt-leftover-and-live-test.md` §1 / §3-G0
- 结论：**基线一条链 PASS**（起播 6.8s、±60s seek PASS、eof 自动删 5.0s、内核任务与磁盘归零）。样本清单与隔离 QA 已落盘；发现 4 个移交项（见 §7）。

## 1. 样本落地与清单

- 来源：GitHub `webtorrent/webtorrent-fixtures`（MIT；README 声明内容 PD/CC）。浅克隆到 `_scratch/bt-fixtures-repo`，工作副本在 `_scratch/bt-fixtures/`（内容本体不入库，`_scratch/` 已 gitignore）。
- 工具：`_scratch/g-series/tools/build-manifest.js`（自写 bencode 解析，infohash 取原始 info dict 字节 sha1，并与 `desktop/stream-kernel/btih.js` 做 magnet 往返校验）。
- 产物：`tests/fixtures/bt-seed-manifest.json`（9 个种子：alice / leaves / leaves-metadata / folder / numbers / lots-of-numbers / bunny / sintel / corrupt）。字段含 name、sourceUrl、license、contentLicense、sizeBytes、infoHash、magnet、files[]、contentLocal、verify。
- 关键核实：
  - `leaves`、`leaves-metadata`、`numbers`、`lots-of-numbers` 本地内容与种子分片**逐 piece 校验一致**，可直接起种。
  - `alice`（仓库 alice.txt 为 167518B，种子声明 163783B）、`folder`（本地多 1 字节换行）与种子分片**不一致**，不可直接起种；已在 `usableNote` 标注。
  - `bunny`(434MB) / `sintel`(5.49GB) / `corrupt` 仅仓库分发 `.torrent`，内容未下载（按计划不下载超大内容）。
  - `leaves` 与 `leaves-metadata` infohash 相同（d2474e86…），为元数据变体。

## 2. seeder 盘点与 qBt 形态

- 本机客户端：`qbittorrent* / transmission-* / deluge / rtorrent / ffmpeg` 均不在 PATH；发现 `aria2c 1.23.0`（`C:\Program Files\Netease\GameViewer\bin\aria2c.exe`）。`_up_/media/ffmpeg.exe|ffprobe.exe` 可用，`_up_/resources/rqbit/rqbit.exe` 可用。
- 应用内置 qBt（`desktop/download-manager.js`）：**便携版 qBittorrent + WebUI**，`exePath` 默认 `_up_/resources/qbittorrent/qbittorrent.exe`（**本工作树不存在**），端口 8080，首启用 admin/adminadmin 登录后随机改密并落 `__appData__/huilian-qbt-cred.json`（D3 凭据编排），API 走 `/api/v2/*`。结论：当前工作树 **qBt 完整下载/自动回落不可用**（可执行体缺失），需 G1/G5 决策投放或登记。
- 本地 swarm 方案（已验证）：**tracker（`_scratch/g-series/tools/tracker.js`，支持 compact/non-compact）+ rqbit 做种 + TorrServer 取流**；另加 **aria2c 辅助做种**（见 §5 阻塞点）。端口 tracker 41100 / rqbit API 41101 / rqbit BT 41102。

## 3. 隔离 QA

- 目录：`_scratch/g-series/qa-userdata`（从真实 profile `C:\Users\Administrator\AppData\Roaming\Stellaflix` **复制** library.db / sources / video-vault / torznab-indexers 等；不写主人 profile）。
- 预置：`stream-kernel-settings.json = {"version":1,"overrides":{"mode":"on","defaultKernel":"torrserver","metadataTimeoutMs":180000,"stallTimeoutMs":180000}}`（超时放大仅为 QA 容忍慢速本地 swarm，非产品改动）。
- 启动参数沿用 R2-2：`STELLAFLIX_STARTUP_QA_HIDDEN=1`、`STELLAFLIX_STARTUP_QA_USER_DATA=<副本>`、`STELLAFLIX_QA_SERVER_PORT=34066`、`STELLAFLIX_NO_SINGLE_INSTANCE=1`。
- 入口说明：详情→候选面板依赖 Torznab 索引器（本机预设均 disabled、无 Jackett），故基线用 `SFV.globalPlayer.startMagnet(magnet,{name,view,sizeBytes})` —— 这是产品自身「SPECIAL_PROTO 磁力直连」路径，等价「候选面板已选中该磁力」。伪索引器留 G1。

## 4. 基线结果（`_scratch/g-series/tools/baseline.js`）

证据：`_scratch/g-series/evidence/baseline-steps.json`（19 步时序）、`baseline-console.log`、`baseline-result.json`、`shots/`。样本：ffmpeg testsrc2 生成 180s / 640×360 / 6.14MB（确定性），自建 torrent + 本地 tracker。

| 环节 | 结果 |
|---|---|
| swarm_ready | tracker/rqbit/aria2 就绪；seeder add 200，100% |
| start_magnet | ACCEPTED |
| 起播 | **PLAY_OK true，6.84s**；stage `playing=1`；mpv overlay 1100×619 visible |
| seek | POS0=0、DUR=180；+60 → 落点 62.48（err 2.48s）；−60 → 落点 4.52（err 2.52s）；**VERDICT PASS** |
| eof | SEEK_EOF(176) 后 **EOF_DELETED true，5.04s**（内核任务清空） |
| 磁盘归零 | `downloads/session` 空、`stream-index.json entries={}`、`kernelTasksEmpty=true` |

`baseline-result.json`：`{"verdict":"PASS","playOk":true,"seekVerdict":"PASS","deletedBy":"eof","diskZero":true}`。

## 5. 阻塞点与限制（重要）

1. **TorrServer↔rqbit 单做种不稳**：仅 rqbit 做种时，TorrServer 长时间停在 `Torrent getting info`，元数据/分片取不动（多轮 diag 复现：`list` 可见任务但 `progressBytes=0`、`activePeers` 0；rqbit 侧 `known>0/live=0`，做种端日志 `torrent finished, not re-queueing`）。加入 aria2c 辅助做种后立刻恢复（kernel `activePeers=1/connectedSeeders=1`，6.8s 起播）。移到 LAN IP tracker 仍不行，非回环过滤问题；rqbit↔rqbit 互传正常。→ G1 需定论「生产环境是否要求多 peer/是否 rqbit 做种能力缺陷」，并考虑 seeder 侧加固。
2. **qBt 可执行体缺失**：`_up_/resources/qbittorrent/qbittorrent.exe` 不在工作树，任何 qBt 回落/完整下载路径无法真机验证。
3. **截图证据弱**：QA 隐藏窗口下 overlay 不可见，`shots/*.png` 两张为同一桌面帧（md5 相同），仅能证明播放条存在；时序 json/日志为主要证据。
4. **生命周期残留（疑似缺陷，待 G1 复核）**：eof 自动删后 `final` 快照仍见 mpv player/overlay（`players` 非空、overlay visible），与八期 §12「eof 后播放层未自动收起」一致；另一次运行（run7）中 `globalPlayer.close()` 返回 NOOP 且内核任务 20s 未回收。

## 6. 复现命令

```
node _scratch/g-series/tools/build-manifest.js                 # 重建样本清单
& .\_up_\media\ffmpeg.exe -f lavfi -i testsrc2=size=640x360:rate=25 -t 180 -pix_fmt yuv420p -c:v libx264 -preset veryfast -crf 34 -movflags +faststart _scratch\g-series\sample\g0-baseline.mp4
node _scratch\g-series\tools\mktorrent.js _scratch\g-series\sample\g0-baseline.mp4 g0-baseline.mp4 41100
& .\node_modules\electron\dist\electron.exe _scratch\g-series\tools\baseline.js
```

## 7. 留给 G1 的清单

- 用 manifest 中可直接起种的样本补三类链路：小文件（leaves 362KB）、多文件/子目录（numbers、lots-of-numbers——注意 fileIndex 与 `info.files` 顺序）、确定性视频（g0-baseline）。
- 验证「详情→候选面板→选集」全 GUI：搭本地伪 Torznab 索引器（返回上述 magnet），覆盖选集切换与 fileIndex。
- 复核 §5-4 两个疑似缺陷（close 不删、eof 后 overlay 未收起），确认后按红线修+补测。
- 解决/登记 §5-1 seeder 稳定性：确认是否把 aria2 列为本地 swarm 常驻辅助做种，或修复 rqbit 做种被 TorrServer 拉取的能力。
- qBt 缺失的可执行体：登记待裁决（投放 or 移除内置路径假设）。
- 公网 swarm（bunny/sintel/Ubuntu）仍为 G2；本基线的 tracker 为极简实现，不支持 UDP/DHT/私有种子标志。
