# 九期 G1 · 本地 swarm 端到端实测与问题修复（findings）

- 日期：2026-12-22
- 执行：G1（本地 swarm 端到端实测 + 缺陷修复）
- 上游：`2026-12-21-bt-leftover-and-live-test.md` §3-G1；基线 `2026-12-21-bt-live-baseline.md`
- 结论：五个场景（起播/±seek/eof 删/多文件选集/换源删/关闭删/退出即删）均取得过 PASS/PLAY_OK 单轮证据（见 §2）；**末次全量矩阵为 PARTIAL**——quit-cleanup 的 verdict=PLAY_OK 不被矩阵「全 PASS」判定接受，且当时磁盘断言在 `UseDisk=false` 下恒真。eof 播放层残留修复后已重跑验证（overlayGone=true）。本批另修复 close 返回值契约并新增 2 个回归测试文件；评审返修（见 §7）进一步收紧门控/verdict、修正退出即删证据链并做删除失败记账处置；登记 3 项移交（qBt 打包组合缺陷、多文件无 GUI 选集入口、真机公网 swarm）。

## 1. 实测环境与复现

- 隔离 QA：每轮从 `_scratch/g-series/qa-userdata` 复制独立副本（`_scratch/g-series/runs/<scenario>-<ts>/`），写入 `STELLAFLIX_STARTUP_QA_USER_DATA`；**不写主人 profile**。
- 本地 swarm：`tracker.js`（41100，按 info_hash 分桶 + `/stats`）+ rqbit 做种（API 41101 / BT 41102）+ **aria2c 每种子一个进程并行做种**（41120+2i）+ 伪 Torznab（41180）。
- 样本（`_scratch/g-series/tools/g1-prep.js`）：`leaves`(362KB epub)、`alice`/`folder`（LF 归一副本）、`numbers`(3 文件)、`lots-of-numbers`(6 文件)、`g1-video-300.mp4`(300s ffmpeg testsrc2)、`g1-multi`（自制两段 mp4 多文件种子，用于选集）。所有 fixture torrent 重定向 announce 到本地 tracker（infohash 不变，逐项对照 `tests/fixtures/bt-seed-manifest.json`）。
- 伪索引器：`_scratch/g-series/tools/torznab-stub.js` 输出 **RSS 2.0 XML**（函数名 `buildAtomXml` 为历史命名；item/title/link/guid/size/enclosure/torznab:attr/category），条目含 CAM、假 4K、无做种、做种未知等形态，用于验证 C1 分级与推荐徽标。
- 编排：`node _scratch/g-series/tools/g1-matrix.js --no-prep`；单场景 `--scenarios <name>`。证据：`_scratch/g-series/evidence/g1-<scenario>.json`、`g1-matrix-result.json`、`g1-<scenario>.log`。

**做种就绪门控（重要）**：tracker `/stats` 中每个 infohash 至少 2 个 peer 宣告（rqbit + aria2c）才开跑。G0 结论「TorrServer↔rqbit 单做种不稳」被证实为实测失败主因之一；此外发现 aria2c **单进程多 torrent 参数会串行下载**，靠后的种子在门控超时内转不到 SEED，故改为一种子一进程。

## 2. 矩阵结果

| 场景 | 链路 | 结果（最终轮） | 证据 |
|---|---|---|---|
| gui-leaves-close | 详情→候选面板（伪索引器）→点行起播→点 × 关闭 | **PASS** 57.1s；关闭删 ≤25s，磁盘归零，overlay/player 全空 | `g1-gui-leaves-close.json` |
| eof-video | 300s 视频起播→seek 至片尾→eof 自动删 | **PASS** 59.2s（评审返修后重跑；verdict 已纳入 `overlayGone`）；`deletedBy=eof`，overlay 3ms 内收起，层拆除，磁盘归零 | `g1-eof-video.json` |
| multifile-numbers | 自制两段 mp4 多文件种子起播→fileIndex 0/1 取流→关闭删 | **PASS** 54.1s；store `files.length=2`，两个 index 取流 URL 互异，删除后磁盘归零 | `g1-multifile-numbers.json` |
| switch-bt-bt | leaves 起播→再搜 alice 换源起播 | **PASS** 75.3s；旧 btih 任务被回收，仅留新任务，关闭后归零 | `g1-switch-bt-bt.json` |
| quit-cleanup | 视频起播→`app.quit()`（真实 before-quit→will-quit 链） | **PARTIAL_OR_BLOCKED** 59.3s（评审返修后重跑：verdict 收紧 + `UseDisk=true` 非恒真磁盘断言）；内核已停/`kernel.tasks=[]`/store 空/`stream-index entries={}`，但 `<TorrentsSavePath>/<hash>` 磁盘分片残留（`diskZero=false`，见问题④） | `g1-quit-cleanup.json` |

C1 分级/推荐在真 GUI 面板可见：CAM/无做种条目标「枪版/抢先版 · 无做种 · 疑似假 4K」，BluRay 可做种条目带「推荐」徽标（见 `g1-*.log` 的 `picker_rows` 快照）。

预修复基线对照（同一脚本、未修代码 + 较弱门控）：eof 场景 `overlayAutoCollapsed=false`（任务/磁盘已清但 mpv player 与 overlay 仍在），`multifile/quit` 因做种未就绪失败——即下文缺陷②的实证。

## 3. 问题清单

### ② eof 后播放层残留 —— P1，已修复

- 现象：流式任务正常播毕后内核任务与磁盘均已清空，但 mpv player/overlay 仍存在（G0 run8 `final`：`players` 非空、`overlay.visible=true`；G1 预修复复现 `overlayAutoCollapsed=false`）。
- 定性：**本仓缺陷**。根因在 `public/video/huilian-player-bar.js` 的 `handleEnded`：eof 分支只调 `deleteStreamTask()`，从未拆 bar/overlay，画面与 mpv 进程悬空。
- 处置：`deleteStreamTask()` 改为返回 Promise；eof 删除落地后 `api.destroy()`（销毁 overlay/控件条）并复用既有 `onClose()`（torrentPlayback 传入的是 `api.close()`）拆掉整个播放层、统一销账；删除失败也照拆。回归：`tests/g1-lifecycle-regression.test.js`（含删除失败路径）。
- 验证：修复后 eof 场景 `overlayGone=true`（3ms）、`layer=false`、mpv `players=[]`，该场景 PASS（评审返修后已重跑复验）。

### ③ close() 返回值契约 —— P2，已修复

- 现象：`globalPlayer.close()` 把 `torrentPlayback.close()` 的 `undefined` 当 falsy；G0 run7 实录「CLOSE NOOP」，调用方无法区分「已受理」与「无运行时」。
- 定性：**本仓 API 契约缺陷**（非纯脚本误判）。`global-player.js` 文档明示 close 幂等且回布尔，委托层却无返回值。
- 处置：`torrentPlayback.close()` 回收后 `return true`；委托层缺席时 `globalPlayer.close()` 仍回 `false`。回归：同上测试文件。
- 备注：run7 中「内核任务 20s 未回收」与当时做种不稳/删除通道未完成有关；健康 swarm 下复测 close 删除 ≤25s 且磁盘归零（本批多次 PASS）。若后续再遇，应查 `stream.remove` 固定码日志而非 close 语义。

### ④ 退出即删在 `UseDisk=true` 下残留内核磁盘缓存 —— P2，评审返修新发现（本批只固化证据）

- 现象：quit-cleanup 强制 `UseDisk=true` + `TorrentsSavePath=downloads` 后，起播期 `downloads/<btih>/` 出现分片；`app.quit()` 走完整 before-quit→will-quit 链后，内核已停、`kernel.tasks` 空、store 空、`stream-index entries={}`，但 `downloads/<btih>/{4,47}`（各 64KiB）仍在。
- 定性：**本仓缺陷（配置相关）**。`shutdownStreamRuntime` 先 `kernel.stop()` 再 `store.remove(deleteFiles=true)`，而 store 缓存目录（`StellaMedia/cache/stream/<btih>`）与引擎 `TorrentsSavePath`（`StellaMedia/stream-kernel/downloads/<btih>`）不是同一处；引擎侧删除通道 `client.remove(rem, UseDisk=true)` 未在退出路径调用。默认 `UseDisk=false`（内存滚动窗口）不触发，用户开启落盘后「退出即删」不彻底。
- 处置建议：退出清理时先经 `client.remove(btih,{deleteFiles:true})`（内核仍在运行）再 `kernel.stop()`；或把 store 缓存目录与内核 dataDir/`TorrentsSavePath` 对齐。按批次红线本批只落地证据链，不改产品代码。
- 证据：`g1-quit-cleanup.json` 的 `postQuit`（`useDisk=true`、`kernelTasks=[]`（停核后口径，残留由 store/磁盘账本推导）、`diskZero=false`、`residualTaskCount=0`、`checks.*`、`verdictReasons.*`）。

### qBt 打包声明缺失 + 默认启用 —— P1/P2，登记移交 G5（本批不修）

- 现象：`package.json` `build.qbt.enabled=true`、`exePath=_up_/resources/qbittorrent/qbittorrent.exe`，但该目录不存在，且 `build.extraResources`/`build.files` 均未包含；任何 qBt 回落/完整下载路径不可用。
- 处置：按红线只做登记与单测/stub 口径；随包投放 or 关闭默认属产品裁决（主计划 §7-1，已裁决默认禁用）。本批所有实测走 torrserver 内核，不触发 qBt。

### 多文件 BT 无 GUI 选集入口 —— P3，登记移交

- 现象：`stream.getUrl(btih, fileIndex)` 与 store `files[]` 已具备多文件选取能力，但播放器/播放层无「选集/换文件」控件（`huilian-player-bar` 的「换文件」按钮实际是关闭并交出控制器）。
- 处置：本批以桥级用例验证 fileIndex 切换（两 index 取流 URL 互异 + 关闭删除）；GUI 选集入口登记待产品裁决。

### 测试 seeder 需 aria2c 常驻 —— 测试基建决策（已定）

- 结论：**是**。仅 rqbit 做种时 TorrServer 元数据/分片可得性不稳；aria2c 拉全量转 SEED 后可靠。做种就绪门控已固化进 `g1-swarm.js`（每 infohash ≥2 peer）。此为测试选型，不涉及产品改动。

## 4. 测试更新（只增不减）

- 新增 `tests/g1-lifecycle-regression.test.js`（8 例）：close 返回 true/委托缺席 false；eof 自动删+拆 overlay/层；非 eof 不删不拆；删除失败仍收起；**删除在途时起新候选旧回调不拆新层**；**删除失败（`{ok:false}`/reject）保留记账并可重试**。
- 新增 `tests/g1-torznab-stub-contract.test.js`（4 例）：桩形态 XML 受限解析、归一字段齐备、C1 理由/推荐标记、XML 元字符转义往返；**生成器内联**（真桩在 .gitignore 的 `_scratch/`，直接 require 不可复现，见文件注）。
- 既有相关用例回归通过（实测，非估算）：`huilian-player-bar*.test.js` 80 例 + `c3-global-player.test.js` 14 例 + `b5-torrent-playback.test.js` 19 例 = **113 例**；其中 b5 F7 同步改为「删除失败保留记账、再次 close 重试」。
- 全量 `npm test`：**375/377 通过**；唯一 2 个失败为**并发会话 WIP** 所致——`public/js/index-loader.js` 新增 `js/modules/03-beat/07-style-probe.js`（模块数 134→135），`tests/bundle-modules.test.js` / `tests/platform-login-removal.test.js` 仍钉 134，与本批改动无关（归属该模块的测试维护者）。
- 提交：`fcf26bd` + 评审返修 `771410f`（本地 main，未 push）。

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

## 7. 评审返修（G1-R，2026-12-22）

- P2 eof 异步回调代次守卫：`huilian-player-bar.handleEnded` 的删除 `.then` 增加 `stale(myGen)` 守卫（`destroyed/gen/isStale`），删除在途期间起新候选时旧回调不再拆新播放层；新增竞态用例（去掉守卫即失败，已证伪）。
- P2 退出即删证据链：`g1-worker` quit 分支不再 `finally app.exit(0)`（原实现绕过 before-quit 清理），改为真实退出链 + `will-quit` 拦截采集；断言 `kernel.tasks`/`storeEntries`/`streamIndexEntries` 为空并记录 `app-quit.log` 二次 quit 信号。强制 QA 轮 `UseDisk=true`（实测引擎仅在同时写 `TorrentsSavePath` 时接受该设置），磁盘断言从此非恒真——并因此暴露问题④。
- P2 门控与 verdict：`g1-matrix` 只解析 `{"event":"ready","ready":true}` 才算就绪（此前 `ready:false` 也会放行）；eof 场景 verdict 必须 `overlayGone===true`。
- P2 结论口径：改为「各场景均取得过 PASS/PLAY_OK 单轮证据」，披露末次全量矩阵 PARTIAL（quit=PLAY_OK 不被接受）与 eof 修复后重跑；修正用例计数为实测、XML 措辞为 RSS 2.0。
- P3 契约测试驱动真 stub：真桩在 .gitignore 的 `_scratch/`，直接 require 不可复现，故测试内联同构生成器并加注（二选一，选内联）。
- P3 close 文档同步：`global-player.js` 注释与 `torrentPlayback.close()` 返回语义对齐（idle 也回 true＝已受理）。
- P3 删除失败处置：`reclaimBtihs` 改为收到成功回执才销账，失败保留 `addedBtihs` 记账（下次 close/start 重试）；在途去重避免并发重发；补 `{ok:false}`/reject 两用例，b5 F7 同步改口径。
- 重跑证据：`_scratch/g-series/evidence/g1-eof-rerun.log`、`g1-quit-final2.log`、`g1-eof-video.json`、`g1-quit-cleanup.json`；单测 45 例（b5+c3+g1 两文件）与相关 113 例全绿。
