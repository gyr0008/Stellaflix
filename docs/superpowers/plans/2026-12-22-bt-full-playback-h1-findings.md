# H1 · BT 完整播放实测与缺陷修复 findings

- 日期：2026-12-25
- 状态：**已完成（含评审返修补齐）**（代码修复 + 测试 + 文档收口 + 评审 P2 逐条落实；提交见文末）
- 上游：主计划 `2026-12-22-bt-full-playback-plan.md`（§3-H1、§4-C/D/E）、H0 findings（§6 片单、§8 证据模板、§9 建议）
- 工作区：`<workspace>`（Windows / PowerShell；全任务期间 `git` 操作均显式路径、未 stash/reset/push）

---

## 0. 结论速览

1. **四片单全部经真实 GUI 路径起播成功**（详情页同播放钮的 `detailSource.searchAndPick` + 候选行真实 `.click()` → mpv overlay 首帧），BBB 另完成整段链路：进度推进、暂停/恢复、seek 0.1/0.5/0.9、音轨切换（mp3↔ac3）、eof 自动删除 + overlay 收起、退出后内核/磁盘/端口零残留。
2. **H0 记录的 `remove {ok:false}`：BBB 空载 9 轮 + Sintel 等价场景补测均未复现，但结论限定口径**。原探针 active/control 组均以 `fileIndex:1`（BBB 中为 140 B 的 `Big Buck Bunny.en.srt`，视频在 index=2），各轮 `loadedSize=0`，既未构造「视频流读取存活中」，也无 prefetch/rem 交叠起止时间戳；9 轮原始 rem 全 `httpStatus=200`、产品 remove 全 `{ok:true,deleted:true}`、`taskStillListed=false`，只能判定该空载场景 ALL_OK。评审后补做 Sintel 官方种子等价复测（head 206 1 MiB + mid-seek 206 512 KiB、remove 前 `loadedSize=1,916,928`、含并发交叠轮，见 §4.1）：raw rem 仍 200/ok、残留零，**H0 的 `{ok:false}` 仍未复现**。不作「清理通道无缺陷」的普适定性；H0 旧回执缺 `error/ms` 字段无法逐轮复算（口径见 §7）。
3. **删除与并发读交叠时读侧被引擎拒绝（时序语义观察，归因未定）**：active 三轮 `prefetch` 与 `rem` 并发返回 `HTTP_500`；Sintel 补测交叠轮（prefetch 起于 remove 前 307 ms、止于其后 6 ms，`overlap=true`）prefetch 以 `TORRSERVER_REQUEST_FAILED` 失败，而 remove 仍 `200/ok`。对照轮（只 add → 完整 await prefetch → 不删除）同一 prefetch 206 + `Content-Range: bytes 0-139/140` 成功，说明 prefetch 通道本身可用；交叠期失败仅登记为引擎时序语义观察，**不归因、不断言清理通道缺陷**。
4. **发现并修复 1 项 P2**：渲染层无音轨/字幕枚举/切换能力，preload 桥也无对应便捷方法。本批做最小扩展：白名单增 `track-list/aid/sid` + preload 增 `getTracks/setAudioTrack/setSubtitleTrack` + 4 条 vm 契约测。**内核直连调试通道实测生效**（主进程 `mpvGet/mpvSet`）；**preload 便捷面仅 vm 契约测覆盖，未经真机端到端复验**——终跑渲染层桥 track-list/sid 被拒 `PROPERTY_NOT_ALLOWED`，因该轮 matrix 运行早于本批代码落地（时序见 §2.1）。**UI 控件面仍缺**（如实登记为遗留，不冒称「可点」）。
5. **外带字幕完全不支持**（ToS 8 条、Sintel 9 条 SRT 均为独立文件，未被加载为字幕轨；四片内嵌字幕轨实测均为 0）。计划要求为「内嵌字幕」，故不判 P1，登记为功能缺口。
6. 全量回归 **380/382**；2 个失败均为**并发会话未提交 WIP** 导致 `public/js/index-loader.js` 模块数 135≠134（`bundle-modules.test.js` 现场计数断言 + `platform-login-removal.test.js` 派生断言），与本批改动无关（本批不动 `js/modules`）。新增测试 4/4 通过。

---

## 1. 测试方法与口径

- **Torznab stub**：`_scratch/h-series/stub-torznab.js`（不入库），服务 H0 定稿的 4 部官方 WebTorrent 种子（infoHash/体积与 fixtures 逐一校验 mismatch=0），`/healthz` 就绪，监听 `127.0.0.1:41280`。
- **隔离 QA 环境**：复制 `_scratch/h-series/qa-userdata/` 为每场景独立副本（`runs/<scenario>-<ts>`），写入仅启用 `h1-stub` 的索引器配置；**产品默认 mode='on'，未改任何默认值**。Electron 以 `STELLAFLIX_STARTUP_QA_HIDDEN=1` + `STELLAFLIX_STARTUP_QA_USER_DATA=<副本>` + `NO_SINGLE_INSTANCE=1` 启动，窗口 URL 含 `127.0.0.1:<port>`，全程不写主人真实 profile。
- **路径诚实标注**：每步记录 `path` 字段——`detailSource.searchAndPick(同详情页播放钮)` + 真实 `.click()` 属 GUI 等价路径；seek/暂停/音轨切换/remove 复测走**桥接或内核直连调试通道**（主进程 `getProperty/setProperty`、`stream.*`、TorrServer 客户端 + 原始 HTTP），不得冒充 UI 可点。
- **磁盘口径**：产品内核 `useDisk=false`（内存滚动），故「落盘残留」断言无判定力；证据中同时记录 `useDisk`，以 `tasks=[]`、`diskBtihs=[]`、`downloads/session=[]`、退出后端口关闭为准。
- **数字可复现**：所有命令、时间戳、原始输出在证据 JSON；探针附 `probeSha256` 防工具漂移。

---

## 2. 逐片实测记录（按 H0 §8 模板）

公共字段：`probeSha256`（remove 探针）=`95d2fbf8a5a41a45e08731f5db134961941a1a9ff91c376b92b0bfc0a4f586c5`；`clientSha256`（torrserver-client.js）=`12aa2033d9bf0ee46c6036462e1c9dada60c36e8bea8dfb31181aa9fc6aec50b`。片源/torrent SHA256、scrape、ffprobe 规格沿用 H0 §3–§5（不重复取证）。

### 2.1 Big Buck Bunny（`dd8255ecdc7ca55fb0bbf81323d87062db1f6d1c`，CC-BY，1080p30，263.6 MiB）

```text
起播：GUI（searchAndPick→行点击）→ 首帧 14,294 ms（playerId mpv-1-03508f，duration 634.53 s，首帧 time-pos 0.067 s）；※ 首轮曾 120 s PLAY_TIMEOUT（coldStartMs≈120,297，layer 已开、内核 streaming、loadedSize 47 MB 但 mpv 无 handle），重跑 PASS——与其它首跑停顿同签名，归因未定（§6）
推进：3.03 s / 3 s（advancing delta，正常）
暂停/恢复（桥）：pausedA=7.067 → pausedB=7.067（暂停期间不动）→ 恢复后 8.567（ok=true）
音轨读取（内核直连，主进程 `getProperty('track-list')`）：video h264 id1 selected；audio mp3 id1 selected、ac3 id2
音轨切换（内核直连 `setProperty('aid',2)`）：beforeAid=1 → set ok（error:"success"）→ afterAid=2，selectedNow ac3=true、mp3=false（引擎侧生效）
字幕：track-list 内嵌 sub=0；UI 字幕按钮=[]；内核直连读 `sid` 在本轮未单独取证（bridgeSid 拒绝见下）
seek（桥 player.seek）：r0.1 target 63 → pos 63.0 / +1.2 s 后 64.13，recoverMs 1,220；r0.5 target 317 → 317.27，1,208 ms；r0.9 target 571 → 571.03，1,217 ms（均可恢复且继续推进）
eof（seek 至 dur-3 触发播毕）：内核 task 清空 5,064 ms、overlay 收起 4 ms（口径：自 seek 调用返回起算到 tasks=[]，含尾部下载与自动删除全程，非纯清理时延）
清理终态：kernel.tasks=[]、diskBtihs=[]、downloads/session=[]、stream-index.entries={}、退出后 kernel 端口 62386 关闭

aid/sid 语义（防 UI 误传）：`aid`/`sid` 取 `track-list[].id`，**1-based**（video/audio/sub 各自独立编号）；`setAudioTrack/setSubtitleTrack` 的 `trackId` 直接透传该 id（另允许 `'no'` 关闭字幕），不得传 0-based 数组下标。
桥接时序说明：本轮证据中 `bridge_track_list`/`bridge_sid` 均为 `PROPERTY_NOT_ALLOWED`——该轮 matrix（18:19–18:20Z）早于白名单修复提交 e4207cf（18:36Z），属修复前口径；**修复后的渲染层桥未再经真机复验**，preload 便捷面目前仅 vm 契约测覆盖（§3、§6）。
```

### 2.2 Tears of Steel（`209c8226b299b308beaf2b9cd3fb49212dbd13ec`，CC-BY，vp8+vorbis，545 MiB）

```text
起播：GUI → 首帧 12,290 ms（duration 734.167 s）
seek 中段（桥）：target 367 → pos 367.96，recoverMs 6,055 ms
音轨：video vp8 id1 selected；audio vorbis id1 selected（单音轨）
字幕：内嵌 sub=0；torrent 内含 8 条外带 SRT（de/en/es/fr/it/nl…），未加载为字幕轨 → 外带字幕缺口（§3-3）
关闭（GUI 关闭钮）：内核清空 5 ms、overlay 3 ms（单次实测；自关闭点击后起算到 `tasks=[]`，含引擎删除往返，非纯清理时延）；终态 tasks=[]、diskBtihs=[]
观察：stream-store 元数据条目保留（btih/selected/files），属「边看边删」后的记录留存，非残留数据
```

### 2.3 Cosmos Laundromat（`c9e15763f722f23e98a29decdfae341b98d53056`，CC-BY，h264+aac，210.6 MiB）

```text
起播：GUI → 首帧 19,978 ms（duration 730.616 s）※ 首次尝试 120 s PLAY_TIMEOUT（coldStartMs≈120,383；layer 已开、内核 streaming、loadedSize 47 MB 但 mpv 无 handle），重跑即 PASS。该停顿与 BBB 首跑 PLAY_TIMEOUT、remove-retest 首跑 NO_STREAM_RUNTIME 同签名重复出现，**归因未定**（弱 swarm / 冷启动 / 环境因素未区分），不登记产品缺陷但如实披露（§6）
seek 中段（桥）：target 365 → pos 365.33，recoverMs 4,422 ms
音轨：video h264 id1；audio aac id1（单音轨）
字幕：内嵌 sub=0；外带 4 条 SRT 未加载
关闭（GUI）：内核清空 5 ms、overlay 2 ms（单次实测，口径同 §2.2）；tasks=[]、diskBtihs=[]
```

### 2.4 Sintel（`08ada5a7a6183aae1e09d831df6748d566095a10`，CC-BY，1024×436，h264+aac，123.3 MiB，多文件）

```text
起播：GUI → 首帧 16,525 ms（duration 888.064 s）
fileIndex：storeMeta.selected=[5] == expectedVideoFile(5)（视频在文件数组位置 5，动态定位正确；urlHead 为显式探测 index=1，非起播选择）
音轨：video h264 id1；audio aac eng id1；内嵌 sub=0（9 条外带 SRT 未加载）
关闭（GUI）：内核清空 1,021 ms、overlay 1 ms（单次实测，口径同 §2.2）；tasks=[]、diskBtihs=[]
```

---

## 3. 缺陷与修复（Task 4）

| # | 级别 | 现象 | 根因 | 处置 |
|---|---|---|---|---|
| 1 | P2 | 渲染层无法枚举/切换音轨与字幕轨；桥 `getProperty('track-list')`、`setProperty('sid')` 被主进程白名单拒（`PROPERTY_NOT_ALLOWED`） | 白名单仅覆盖既有渲染层调用面（time-pos/duration/pause/volume/http-header-fields），轨道相关属性从未接入 | **已修**：`desktop/ipc-video.js` `MPV_PROPERTY_ALLOWLIST` 增 `track-list/aid/sid`（仍拒 script/config/object 等，对象值结构体注入守卫不放宽）；`desktop/preload-video.js` player 增 `getTracks/setAudioTrack/setSubtitleTrack`；新增 `tests/h1-track-switch-bridge.test.js`（4 例：白名单覆盖+危险属性仍拒、track-list 透传、aid/sid 透传含字符串形态与对象值拒绝、preload 静态映射与渲染层扫描）。**验证边界**：内核直连通道实测生效（§2.1）；真机端到端未完成——终跑 bridge 拒绝发生在修复提交之前（§2.1 时序说明），修复后仅 vm 契约测 + 静态扫描覆盖，**渲染层桥与 preload 便捷面未经真机复验**（§6） |
| 2 | P3/缺口 | **音轨/字幕切换无 UI 入口** | 播控条菜单仅换源重试/关闭并删除/选集；历史「字幕按钮」已被选集弹层替换 | 本批只补桥与契约，UI 未做（计划 H3 未勾选体验项）；引擎侧切换已实测生效（内核直连）。**遗留：若主人要可见入口，需后续小批（播控条菜单 + 轨道列表浮层），并先补渲染层真实调用点进静态契约** |
| 3 | P3/缺口 | **外带字幕完全不支持**（ToS 8 / Sintel 9 条 SRT 未加载） | 内核仅按选定视频文件起流，无外挂字幕加载逻辑 | 登记；如需支持，属新功能（字幕轨加载 + UI 选择 + 同步），建议独立评估，不在 H1 范围 |
| 4 | P3/观察 | 关闭/eof 后 `stream-store` 元数据条目保留（ToS/Cosmos），`entries` 不清空 | 「边看边删」仅删内核任务与数据，元数据留存 | 判为设计现状（便于历史/续播定位），非残留数据缺陷；如需配额清理并入 H3-E 一起设计 |

修复验证：`node --test tests/h1-track-switch-bridge.test.js` → 4/4 通过；`node --test tests/changcheng-batch5-ipc-hardening.test.js` → 14/14 通过（既有安全契约不回退）。二者均为 vm 契约级；真机端到端复验未做（§6）。

---

## 4. remove 复测（两代探针：BBB 空载 9+1 轮 + Sintel 等价场景）

### 4.0 BBB 原探针（`h1-remove-probe.js`）与口径局限

- 工具：`_scratch/h-series/tools/h1-remove-probe.js`（结果级 `probeSha256=95d2fbf8…`，经当前文件复算一致；`clientSha256=12aa2033…`）；内核 TorrServer sidecar（`useDisk=false`），origin `http://127.0.0.1:64097`，hash=BBB。
- **关键局限（评审 P2-1 根因）**：active/control 组均用 `fileIndex:1`——BBB 中 index 1 是 140 B 的 `Big Buck Bunny.en.srt`，视频在 index=2；所有轮 `loadedSize=0`，**未构造「视频流读取存活中」**，也未记录 prefetch/rem 交叠起止时间戳。故原「ALL_OK」只覆盖空载场景，不能外推。
- 每轮字段：历史 raw 为 `{ms, body, httpStatus}`（成功轮无错误体，未单列 `error`）；`ms` 为单次 HTTP 往返耗时（`Date.now()` 差），非端到端清理时延。旧证据文件不追改。

| 状态 | n | 原始 rem httpStatus（逐轮 ms） | 产品 remove ok | taskStillListed | active 并发 prefetch |
|---|---|---|---|---|---|
| idle（add→gotInfo→立即 remove） | 3 | 200 / 200 / 200（6 / 4 / 5 ms） | 3/3 ok，`deleted:true, action:"rem"` | 0/3 | 未启用 |
| active（prefetch 后台 + 短播 600ms 后 remove） | 3 | 200 / 200 / 200（5 / 4 / 5 ms） | 3/3 ok | 0/3 | HTTP_500 ×3 |
| idle60（add 后空闲 60 s 再 remove） | 3 | 200 / 200 / 200（5 / 5 / 5 ms） | 3/3 ok | 0/3 | 未启用 |
| **prefetch-control**（add→完整 await prefetch→rem→产品 remove） | 1 | 200（9 ms） | ok | false | **206，`Content-Range: bytes 0-139/140`，receivedBytes=140** |

判定（限定口径）：**BBB 空载场景三态 remove 均成功**；原「ALL_OK（H0 `{ok:false}` 未复现）」的普适结论作废，仅保留「该空载口径下未复现」。active 的 `HTTP_500` 发生在**并发 prefetch** 而非 remove；对照轮同一 prefetch 206 成功，故不据此断言清理通道缺陷；读侧失败归因未定。H0 §9-② 只能结案为「旧探针场景未能在新口径下复现」。

> 备注（原口径）：active 判定阈值（idle 成功 + active 失败 = 引擎时序语义）在本轮未被满足——三态原始 rem 全成功，active 失败的是**并发 prefetch** 而非 remove，故不落入该分支。该说明仅适用于空载口径。

### 4.1 Sintel 等价复测（评审后补做，2026-12-25）

- 工具：`_scratch/h-series/tools/h1-remove-sintel-probe.js`，顶层 `probeSha256=da4f58e672fe2a29eba2c7a84e1ae2dee269b3f403770eef37f998e301b8458f`、`clientSha256=12aa2033…`（复算一致）；官方 magnet `magnet:?xt=urn:btih:08ada5a7a6183aae1e09d831df6748d566095a10&dn=Sintel`，动态定位视频 `fileIndex=6`（`Sintel/Sintel.mp4`，129,241,752 B；fixtures 预期 6）。
- 场景对齐 H0：head `prefetch(start=0,maxBytes=1 MiB)` → **206 `bytes 0-1048575/129241752`**（5,948 ms，receivedBytes=1,048,576，error=null，`19:06:36.535Z→19:06:42.483Z`）；mid-seek `prefetch(start=64,620,876,maxBytes=512 KiB)` → **206 `bytes 64620876-65145163/129241752`**（2,782 ms，receivedBytes=524,288，error=null）。
- remove 前 `loadedSize=1,916,928`（state=`streaming`，peers live 9/total 156，`19:06:45.268Z`）；raw rem **httpStatus=200、ms=9、body 空、error=null**（`.268Z→.277Z`）；产品 `stream.remove` `{ok:true, data:{id, deleted:true, action:"rem"}}`、ms=2、error=null。
- remove 后：1.0 s 复核 `taskStillListed=false`、`tasks=[]`；`downloads/session` 目录 `NO_DIR`（内存模式，磁盘零残留沿用同口径限制）。
- 并发交叠轮：prefetch 起于 `19:06:53.587Z`、remove 起于 `.894Z`、prefetch 止于 `.912Z`、remove 止于 `.918Z`（**overlap=true**，交叠 24 ms）；该 prefetch 以 `TORRSERVER_REQUEST_FAILED` 失败（325 ms，无 HTTP 状态码），raw rem 200/21 ms/error=null，产品 remove ok/deleted=true；随后 `taskStillListed=false`、磁盘 NO_DIR。
- 结论：**Sintel / post-seek / `loadedSize>0` 与并发交叠场景下，H0 的 `{ok:false}` 仍未复现**。与 H0 差异（同种子、同 head/mid-seek Range 参数）倾向内核版本/时序，**归因未定**。本轮为**内核直连等价场景**（真实网络 Range 读取，非 Electron/mpv 真实起播链），该差距登记 §6。
- 资源口径：本次下行约 1.5 MiB、总耗时约 28 s，符合 H0 限额（单次 ≤1.5 GiB / ≤15 min）；产物仅落 `_scratch/h-series/`。

---

## 5. 全量回归与并发 WIP 说明

```text
node tests/run-all.js → 通过 380 / 总 382，失败 2
```

两处失败均为同一根因：并发会话未提交的 `public/js/index-loader.js` 新增模块使 `modulePaths` 实为 **135**，而 `tests/bundle-modules.test.js:80` 现场计数断言仍为 **134**（注释已预告「风格探测批落地后现场重数为 135」）；`tests/platform-login-removal.test.js` 的断言从该文件正则取期望值，随之失败。**本批未触碰 `js/modules` / `index-loader.js`**（`git status` 显示上述 WIP 修改属其他会话），不计入 H1 缺陷；建议该批收口时把期望值更新为 135 或改为动态口径。

本批新增/相关测试：`tests/h1-track-switch-bridge.test.js` 4/4 通过。

---

## 6. BLOCKED / 真机复测项

| 项 | 状态 | 事实 | 建议 |
|---|---|---|---|
| 4K / 超长片 | 未测 | 片单最高 1080p（Sintel 1024×436 为多字幕长片豁免） | 沿用 H0 §9-6；真机 + HTTP 直链先测出口 |
| BBB 首跑 120 s PLAY_TIMEOUT | 同签名重复停顿，归因未定 | `coldStartMs≈120,297`（layer 已开、内核 streaming、loadedSize 47,054,848 但 mpv 无 handle），重跑 PASS（9,597 ms 冷启） | 与 Cosmos/remove-retest 首跑一并统计发生频率；若持续复现再按 P3 评估，勿单列 swarm 归因 |
| Cosmos 首跑 120 s PLAY_TIMEOUT | 同签名重复停顿，归因未定 | `coldStartMs≈120,383`（layer 已开、内核 streaming、loadedSize 47 MB 但 mpv 无 handle），重跑 PASS（19,978 ms） | 同上；H3-C 预热阈值参考 §2 冷启动分布（9.6–20 s） |
| remove-retest 首跑 NO_STREAM_RUNTIME | 环境/时序问题（非产品缺陷） | worker 内 `_getStreamRtForTest()` 无 kernel（stream runtime 未就绪），`h1-remove-probe.js:78` 抛错；重跑 PASS（205,929 / 208,589 ms） | 复测脚本先等待 runtime/kernel 就绪再判定，避免把环境未就绪计成场景失败 |
| 沙箱 UDP/DHT 限制 | 部分受限 | H0 已记录；本批四片均能建连取流 | 真机复测 DHT/UDP tracker；失败不归因应用 |
| 外带字幕 | 功能缺口 | 见 §3-3 | 独立评估 |
| 音轨/字幕 UI | 功能缺口 | 见 §3-2 | 独立小批；渲染层调用点落静态契约 |
| 渲染层桥 / preload 便捷面真机复验 | **未完成** | 终跑 bridge 拒绝发生在修复提交前（§2.1）；修复后仅 vm 契约测 + 静态扫描 | H2 或后续小批在真机验证 `getTracks/setAudioTrack/setSubtitleTrack` 端到端；UI 接入前必须完成 |
| `remove {ok:false}` | 部分闭环（限空载口径未复现；Sintel 等价场景亦未复现） | §4：BBB 空载 9+1 轮全 200/ok；§4.1：Sintel `loadedSize=1,916,928` + 并发交叠仍 200/ok、残留零 | H0 旧回执缺 `error/ms` 无法逐轮复算；后续用同一探针覆盖 mpv 真实起播 + 更高覆盖场景再评估，勿以本轮外推 |
| 抽样口径缺口（评审 D） | 已登记，留 H2 | H1 实测未覆盖整片连续播放、分段覆盖全程、快进、内存/磁盘峰值采样；均为短窗/分段探测 | H2 补长时连续播放与快进/seek 矩阵、资源峰值采样后再评估稳定性 |

---

## 7. 证据文件索引（均在 `_scratch/h-series/`，gitignore 不入库）

- stub / fixtures：`stub-torznab.js`、`fixtures/{bbb,sintel,cosmos,tos}.torrent`、`fixtures/magnets.json`
- 编排 / worker / 探针：`tools/h1-matrix.js`、`tools/h1-worker.js`、`tools/h1-remove-probe.js`（BBB 空载）、`tools/h1-remove-sintel-probe.js`（Sintel 等价复测，评审后新增）
- 逐场景证据：`evidence/h1-{bbb-full,tos-play,cosmos-play,sintel-subs,remove-retest}.json`、`evidence/h1-remove-sintel.json`、`evidence/h1-matrix-result.json`
- 哈希口径：BBB remove-retest 的 `probeSha256=95d2fbf8…` 为**结果级**（历史每轮 raw 仅 `{ms,body,httpStatus}`，无单列 `error`；成功轮无错误体），经当前 `h1-remove-probe.js` 复算一致；Sintel 探针顶层 `probeSha256=da4f58e6…`，且每轮带 `error`（成功为 null）。旧证据文件不追改。
- 失败首跑留档：BBB/Cosmos 首跑 PLAY_TIMEOUT、remove-retest 首跑 NO_STREAM_RUNTIME 仅有 `evidence/h1-matrix.log` 汇总行（含 coldStartMs / 错误栈），无独立 JSON。
- **QA 副本隐私登记**：`qa-userdata/` 与 `runs/<scenario>-<ts>/` 是隔离环境里复制的真实曲库 / 观看数据快照（`local-music-library.json` 的 mediaToken 与音频路径、`video-vault.json` 历史/收藏、`library.db` 艺人邮箱等）。均在 `.gitignore`（`/_scratch/`）内、未入库；验收后应清理或至少脱敏 mediaToken，保留期限由调度侧决定。
- 隔离 userData 与运行目录：`qa-userdata/`、`runs/<scenario>-<ts>/`
- 本轮控制台原始输出：matrix 重跑（bbb-full 48,806 ms / remove-retest 208,589 ms，均 PASS；首跑失败见上条）

---

## 8. 提交清单（本批，显式路径）

实际提交：本地 `main` 上的单提交 **e4207cf**（标题「H1：BT 完整播放实测收口——轨道切换桥接（track-list/aid/sid）+ 契约测 + findings」，未 push），含以下 4 个显式路径：

1. `desktop/ipc-video.js`：`MPV_PROPERTY_ALLOWLIST` 增 `track-list/aid/sid`（含中文注释说明）。
2. `desktop/preload-video.js`：player 增 `getTracks/setAudioTrack/setSubtitleTrack` 便捷面。
3. `tests/h1-track-switch-bridge.test.js`：新增 vm 契约测 4 例。
4. `docs/superpowers/plans/2026-12-22-bt-full-playback-h1-findings.md`：本文档。

**评审返修补齐**：接在 e4207cf 之上的增量提交（仅改 `docs/superpowers/plans/2026-12-22-bt-full-playback-h1-findings.md` 与 `tests/h1-track-switch-bridge.test.js`；标题「H1 评审返修：remove 结论降级 + Sintel 等价复测 + 口径补正」，未 push，哈希以 `git log -1 --grep="H1 评审返修"` 取）。逐条对应 A–F：§0/§4/§6 结论降级并删除「非清理通道缺陷」定性、§4.1 补 Sintel 等价复测、§2.1/§3 标注 preload 真机边界、§6 披露三项首跑停顿与抽样口径缺口、工作区路径改 `<workspace>` + QA 副本隐私登记、双冒号/`ms` 口径/`ToS` 笔误/aid-sid 语义补正。

说明：提交时两个 desktop 文件的工作区混有并发会话的 `mpv-asset-info` WIP（另一 hunk），已按「索引 blob = HEAD + 仅本批 hunk」方式暂存并核对 `git diff --cached`，未把他人改动带入本提交；工作区文件保持原样未动。全程未 `-A/-u/.`、未 stash/reset/push。
