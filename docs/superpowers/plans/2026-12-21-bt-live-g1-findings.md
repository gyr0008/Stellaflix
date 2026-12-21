# 九期 G1 · 本地 swarm 端到端实测与问题修复（findings）

- 日期：2026-12-22
- 执行：G1（本地 swarm 端到端实测 + 缺陷修复）
- 上游：`2026-12-21-bt-leftover-and-live-test.md` §3-G1；基线 `2026-12-21-bt-live-baseline.md`
- 结论：**五类场景全部 PASS**（起播/±seek/eof 删/多文件选集/换源删/关闭删/退出即删）；修复 2 个实测确认缺陷（eof 播放层残留、close 返回值契约），新增 2 个回归测试文件；登记 3 项移交（qBt 打包组合缺陷、多文件无 GUI 选集入口、真机公网 swarm）。

## 1. 实测环境与复现

- 隔离 QA：每轮从 `_scratch/g-series/qa-userdata` 复制独立副本（`_scratch/g-series/runs/<scenario>-<ts>/`），写入 `STELLAFLIX_STARTUP_QA_USER_DATA`；**不写主人 profile**。
- 本地 swarm：`tracker.js`（41100，按 info_hash 分桶 + `/stats`）+ rqbit 做种（API 41101 / BT 41102）+ **aria2c 每种子一个进程并行做种**（41120+2i）+ 伪 Torznab（41180）。
- 样本（`_scratch/g-series/tools/g1-prep.js`）：`leaves`(362KB epub)、`alice`/`folder`（LF 归一副本）、`numbers`(3 文件)、`lots-of-numbers`(6 文件)、`g1-video-300.mp4`(300s ffmpeg testsrc2)、`g1-multi`（自制两段 mp4 多文件种子，用于选集）。所有 fixture torrent 重定向 announce 到本地 tracker（infohash 不变，逐项对照 `tests/fixtures/bt-seed-manifest.json`）。
- 伪索引器：`_scratch/g-series/tools/torznab-stub.js` 输出 Atom XML（item/title/link/guid/size/enclosure/torznab:attr/category），条目含 CAM、假 4K、无做种、做种未知等形态，用于验证 C1 分级与推荐徽标。
- 编排：`node _scratch/g-series/tools/g1-matrix.js --no-prep`；单场景 `--scenarios <name>`。证据：`_scratch/g-series/evidence/g1-<scenario>.json`、`g1-matrix-result.json`、`g1-<scenario>.log`。

**做种就绪门控（重要）**：tracker `/stats` 中每个 infohash 至少 2 个 peer 宣告（rqbit + aria2c）才开跑。G0 结论「TorrServer↔rqbit 单做种不稳」被证实为实测失败主因之一；此外发现 aria2c **单进程多 torrent 参数会串行下载**，靠后的种子在门控超时内转不到 SEED，故改为一种子一进程。

## 2. 矩阵结果

| 场景 | 链路 | 结果（最终轮） | 证据 |
|---|---|---|---|
| gui-leaves-close | 详情→候选面板（伪索引器）→点行起播→点 × 关闭 | **PASS** 57.1s；关闭删 ≤25s，磁盘归零，overlay/player 全空 | `g1-gui-leaves-close.json` |
| eof-video | 300s 视频起播→seek 至片尾→eof 自动删 | **PASS** 60.6s；`deletedBy=eof`，overlay 2ms 内收起，层拆除，磁盘归零 | `g1-eof-video.json` |
| multifile-numbers | 自制两段 mp4 多文件种子起播→fileIndex 0/1 取流→关闭删 | **PASS** 54.1s；store `files.length=2`，两个 index 取流 URL 互异，删除后磁盘归零 | `g1-multifile-numbers.json` |
| switch-bt-bt | leaves 起播→再搜 alice 换源起播 | **PASS** 75.3s；旧 btih 任务被回收，仅留新任务，关闭后归零 | `g1-switch-bt-bt.json` |
| quit-cleanup | 视频起播→`app.quit()`（真实 before-quit 链） | **PLAY_OK** 54.6s；退出后副本 `downloads/session` 均空（`postQuitDiskZero=true`） | `g1-quit-cleanup.json` |

C1 分级/推荐在真 GUI 面板可见：CAM/无做种条目标「枪版/抢先版 · 无做种 · 疑似假 4K」，BluRay 可做种条目带「推荐」徽标（见 `g1-*.log` 的 `picker_rows` 快照）。

预修复基线对照（同一脚本、未修代码 + 较弱门控）：eof 场景 `overlayAutoCollapsed=false`（任务/磁盘已清但 mpv player 与 overlay 仍在），`multifile/quit` 因做种未就绪失败——即下文缺陷②的实证。

## 3. 问题清单

### ② eof 后播放层残留 —— P1，已修复

- 现象：流式任务正常播毕后内核任务与磁盘均已清空，但 mpv player/overlay 仍存在（G0 run8 `final`：`players` 非空、`overlay.visible=true`；G1 预修复复现 `overlayAutoCollapsed=false`）。
- 定性：**本仓缺陷**。根因在 `public/video/huilian-player-bar.js` 的 `handleEnded`：eof 分支只调 `deleteStreamTask()`，从未拆 bar/overlay，画面与 mpv 进程悬空。
- 处置：`deleteStreamTask()` 改为返回 Promise；eof 删除落地后 `api.destroy()`（销毁 overlay/控件条）并复用既有 `onClose()`（torrentPlayback 传入的是 `api.close()`）拆掉整个播放层、统一销账；删除失败也照拆。回归：`tests/g1-lifecycle-regression.test.js`（含删除失败路径）。
- 验证：修复后 eof 场景 `overlayGone=true`（2ms）、`layer=false`、mpv `players=[]`，全量 PASS。

### ③ close() 返回值契约 —— P2，已修复

- 现象：`globalPlayer.close()` 把 `torrentPlayback.close()` 的 `undefined` 当 falsy；G0 run7 实录「CLOSE NOOP」，调用方无法区分「已受理」与「无运行时」。
- 定性：**本仓 API 契约缺陷**（非纯脚本误判）。`global-player.js` 文档明示 close 幂等且回布尔，委托层却无返回值。
- 处置：`torrentPlayback.close()` 回收后 `return true`；委托层缺席时 `globalPlayer.close()` 仍回 `false`。回归：同上测试文件。
- 备注：run7 中「内核任务 20s 未回收」与当时做种不稳/删除通道未完成有关；健康 swarm 下复测 close 删除 ≤25s 且磁盘归零（本批多次 PASS）。若后续再遇，应查 `stream.remove` 固定码日志而非 close 语义。

### qBt 打包声明缺失 + 默认启用 —— P1/P2，登记移交 G5（本批不修）

- 现象：`package.json` `build.qbt.enabled=true`、`exePath=_up_/resources/qbittorrent/qbittorrent.exe`，但该目录不存在，且 `build.extraResources`/`build.files` 均未包含；任何 qBt 回落/完整下载路径不可用。
- 处置：按红线只做登记与单测/stub 口径；随包投放 or 关闭默认属产品裁决（主计划 §6-1）。本批所有实测走 torrserver 内核，不触发 qBt。

### 多文件 BT 无 GUI 选集入口 —— P3，登记移交

- 现象：`stream.getUrl(btih, fileIndex)` 与 store `files[]` 已具备多文件选取能力，但播放器/播放层无「选集/换文件」控件（`huilian-player-bar` 的「换文件」按钮实际是关闭并交出控制器）。
- 处置：本批以桥级用例验证 fileIndex 切换（两 index 取流 URL 互异 + 关闭删除）；GUI 选集入口登记待产品裁决。

### 测试 seeder 需 aria2c 常驻 —— 测试基建决策（已定）

- 结论：**是**。仅 rqbit 做种时 TorrServer 元数据/分片可得性不稳；aria2c 拉全量转 SEED 后可靠。做种就绪门控已固化进 `g1-swarm.js`（每 infohash ≥2 peer）。此为测试选型，不涉及产品改动。

## 4. 测试更新（只增不减）

- 新增 `tests/g1-lifecycle-regression.test.js`（5 例）：close 返回 true/委托缺席 false；eof 自动删+拆 overlay/层；非 eof 不删不拆；删除失败仍收起。
- 新增 `tests/g1-torznab-stub-contract.test.js`（4 例）：桩形态 XML 受限解析、归一字段齐备、C1 理由/推荐标记、XML 元字符转义往返。
- 既有相关用例回归通过：`huilian-player-bar*.test.js`、`c3-global-player.test.js`、`b5-torrent-playback.test.js` 共 61 例。
- 全量 `npm test`：**375/377 通过**；唯一 2 个失败为**并发会话 WIP** 所致——`public/js/index-loader.js` 新增 `js/modules/03-beat/07-style-probe.js`（模块数 134→135），`tests/bundle-modules.test.js` / `tests/platform-login-removal.test.js` 仍钉 134，与本批改动无关（归属该模块的测试维护者）。
- 提交：`fcf26bd`（本地 main，未 push）。

## 5. 真机项登记（本批无法自动化）

- 公网 swarm（bunny/sintel/Ubuntu）与健康度/弱网/大文件首片：仍属 G2；本批 tracker 不支持 UDP/DHT/私有种子标志。
- mpv/ffmpeg/ffprobe 随包投放与真机起播验收（首帧/连播/seek/overlay 时序）：G4/G5。
- SmartScreen/杀软/安装态对 overlay `--wid` 的影响：G5 真机清单。
- qBt 真机可用性：依赖打包裁决（见问题清单）。

## 6. 复现命令

```powershell
# 样本/索引/种子准备（gitignored）
node _scratch/g-series/tools/g1-prep.js
# 本地 swarm 自检（做种就绪门控）
node _scratch/g-series/tools/g1-swarm.js --setup
# 全矩阵（每场景独立 QA 副本）
node _scratch/g-series/tools/g1-matrix.js
# 单场景
node _scratch/g-series/tools/g1-matrix.js --no-prep --scenarios eof-video
# 新增回归
node --test tests/g1-lifecycle-regression.test.js
node --test tests/g1-torznab-stub-contract.test.js
```
