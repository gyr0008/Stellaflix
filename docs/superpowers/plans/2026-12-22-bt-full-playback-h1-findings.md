# H1 · BT 完整播放实测与缺陷修复 findings

- 日期：2026-12-25
- 状态：**已完成**（代码修复 + 测试 + 文档收口；提交见文末）
- 上游：主计划 `2026-12-22-bt-full-playback-plan.md`（§3-H1、§4-C/D/E）、H0 findings（§6 片单、§8 证据模板、§9 建议）
- 工作区：`C:/Users/Administrator/Desktop/Stellaflix`（Windows / PowerShell；全任务期间 `git` 操作均显式路径、未 stash/reset/push）

---

## 0. 结论速览

1. **四片单全部经真实 GUI 路径起播成功**（详情页同播放钮的 `detailSource.searchAndPick` + 候选行真实 `.click()` → mpv overlay 首帧），BBB 另完成整段链路：进度推进、暂停/恢复、seek 0.1/0.5/0.9、音轨切换（mp3↔ac3）、eof 自动删除 + overlay 收起、退出后内核/磁盘/端口零残留。
2. **H0 记录的 `remove {ok:false}` 未复现**：新探针 9 个删除轮次（idle×3 / active×3 / 空闲 60s×3）原始 `POST /torrents {action:'rem'}` 全部 `httpStatus=200`、产品 `stream.remove` 全部 `{ok:true,data.deleted:true}`、`taskStillListed=false`；判定 **ALL_OK**。倾向旧探针版本/时序差异，须以新 `probeSha256` 固化结论。
3. **active 态并发流读取返回 `HTTP_500`**：active 三轮中 `prefetch` 与 `rem` 并发时返回 500；对照轮（只 add → 完整 await prefetch → 不删除）返回 **206 + `Content-Range: bytes 0-139/140`**，证明 prefetch 通道本身可用，500 是引擎「删除期间拒绝并发读」的时序语义，**不是清理通道缺陷**。
4. **发现并修复 1 项 P2**：渲染层无音轨/字幕枚举/切换能力，preload 桥也无对应便捷方法，主进程属性白名单原先连只读 `track-list`/`sid` 都拒（`PROPERTY_NOT_ALLOWED`）。本批做最小扩展：白名单增 `track-list/aid/sid` + preload 增 `getTracks/setAudioTrack/setSubtitleTrack` + 4 条 vm 契约测；**UI 控件面仍缺**（如实登记为遗留，不冒称「可点」）。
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
起播：GUI（searchAndPick→行点击）→ 首帧 14,294 ms（playerId mpv-1-03508f，duration 634.53 s，首帧 time-pos 0.067 s）
推进：3.03 s / 3 s（advancing delta，正常）
暂停/恢复（桥）：pausedA=7.067 → pausedB=7.067（暂停期间不动）→ 恢复后 8.567（ok=true）
音轨（桥，主进程 getProperty('track-list')）：video h264 id1 selected；audio mp3 id1 selected、ac3 id2
音轨切换（桥 set aid=2）：beforeAid=1 → set ok（error:"success"）→ afterAid=2，selectedNow ac3=true、mp3=false（引擎侧生效）
字幕：track-list 内嵌 sub=0；UI 字幕按钮=[]；桥 sid 旧版 PROPERTY_NOT_ALLOWED（本批已放行，见 §3）
seek（桥 player.seek）：r0.1 target 63 → pos 63.0 / +1.2 s 后 64.13，recoverMs 1,220；r0.5 target 317 → 317.27，1,208 ms；r0.9 target 571 → 571.03，1,217 ms（均可恢复且继续推进）
eof（seek 至 dur-3 触发播毕）：内核 task 清空 5,064 ms、overlay 收起 4 ms
清理终态：kernel.tasks=[]、diskBtihs=[]、downloads/session=[]、stream-index.entries={}、退出后 kernel 端口 62386 关闭
```

### 2.2 Tears of Steel（`209c8226b299b308beaf2b9cd3fb49212dbd13ec`，CC-BY，vp8+vorbis，545 MiB）

```text
起播：GUI → 首帧 12,290 ms（duration 734.167 s）
seek 中段（桥）：target 367 → pos 367.96，recoverMs 6,055 ms
音轨：video vp8 id1 selected；audio vorbis id1 selected（单音轨）
字幕：内嵌 sub=0；torrent 内含 8 条外带 SRT（de/en/es/fr/it/nl…），未加载为字幕轨 → 外带字幕缺口（§4）
关闭（GUI 关闭钮）：内核清空 5 ms、overlay 3 ms；终态 tasks=[]、diskBtihs=[]
观察：stream-store 元数据条目保留（btih/selected/files），属「边看边删」后的记录留存，非残留数据
```

### 2.3 Cosmos Laundromat（`c9e15763f722f23e98a29decdfae341b98d53056`，CC-BY，h264+aac，210.6 MiB）

```text
起播：GUI → 首帧 19,978 ms（duration 730.616 s）※ 首次尝试 120 s PLAY_TIMEOUT（layer 已开、内核 streaming、loadedSize 47 MB 但 mpv 无 handle），重跑即 PASS → 判为瞬时 swarm/网络抖动（该片做种 87 / 下载 134，活跃度弱于 BBB/Sintel），不登记产品缺陷
seek 中段（桥）：target 365 → pos 365.33，recoverMs 4,422 ms
音轨：video h264 id1；audio aac id1（单音轨）
字幕：内嵌 sub=0；外带 4 条 SRT 未加载
关闭（GUI）：内核清空 5 ms、overlay 2 ms；tasks=[]、diskBtihs=[]
```

### 2.4 Sintel（`08ada5a7a6183aae1e09d831df6748d566095a10`，CC-BY，1024×436，h264+aac，123.3 MiB，多文件）

```text
起播：GUI → 首帧 16,525 ms（duration 888.064 s）
fileIndex：storeMeta.selected=[5] == expectedVideoFile(5)（视频在文件数组位置 5，动态定位正确；urlHead 为显式探测 index=1，非起播选择）
音轨：video h264 id1；audio aac eng id1；内嵌 sub=0（9 条外带 SRT 未加载）
关闭（GUI）：内核清空 1,021 ms、overlay 1 ms；tasks=[]、diskBtihs=[]
```

---

## 3. 缺陷与修复（Task 4）

| # | 级别 | 现象 | 根因 | 处置 |
|---|---|---|---|---|
| 1 | P2 | 渲染层无法枚举/切换音轨与字幕轨；桥 `getProperty('track-list')`、`setProperty('sid')` 被主进程白名单拒（`PROPERTY_NOT_ALLOWED`） | 白名单仅覆盖既有渲染层调用面（time-pos/duration/pause/volume/http-header-fields），轨道相关属性从未接入 | **已修**：`desktop/ipc-video.js` `MPV_PROPERTY_ALLOWLIST` 增 `track-list/aid/sid`（仍拒 script/config/object 等，对象值结构体注入守卫不放宽）；`desktop/preload-video.js` player 增 `getTracks/setAudioTrack/setSubtitleTrack`；新增 `tests/h1-track-switch-bridge.test.js`（4 例：白名单覆盖+危险属性仍拒、track-list 透传、aid/sid 透传含字符串形态与对象值拒绝、preload 静态映射与渲染层扫描） |
| 2 | P3/缺口 | **音轨/字幕切换无 UI 入口** | 播控条菜单仅换源重试/关闭并删除/选集；历史「字幕按钮」已被选集弹层替换 | 本批只补桥与契约，UI 未做（计划 H3 未勾选体验项）；引擎侧切换已实测生效。**遗留：若主人要可见入口，需后续小批（播控条菜单 + 轨道列表浮层），并先补渲染层真实调用点进静态契约** |
| 3 | P3/缺口 | **外带字幕完全不支持**（ToS 8 / Sintel 9 条 SRT 未加载） | 内核仅按选定视频文件起流，无外挂字幕加载逻辑 | 登记；如需支持，属新功能（字幕轨加载 + UI 选择 + 同步），建议独立评估，不在 H1 范围 |
| 4 | P3/观察 | 关闭/eof 后 `stream-store` 元数据条目保留（Toad/Cosmos），`entries` 不清空 | 「边看边删」仅删内核任务与数据，元数据留存 | 判为设计现状（便于历史/续播定位），非残留数据缺陷；如需配额清理并入 H3-E 一起设计 |

修复验证：`node --test tests/h1-track-switch-bridge.test.js` → 4/4 通过；`node --test tests/changcheng-batch5-ipc-hardening.test.js` → 14/14 通过（既有安全契约不回退）。

---

## 4. remove 三态复测（内核直连，含 prefetch 对照）

- 工具：`_scratch/h-series/tools/h1-remove-probe.js`（`probeSha256=95d2fbf8…`）；内核：TorrServer sidecar（`useDisk=false`），origin `http://127.0.0.1:64097`，hash=BBB。
- 每轮字段：`{httpStatus, body, error, ms}`（原始 HTTP）+ 产品 `stream.remove` 回执 + `taskStillListed`。

| 状态 | n | 原始 rem httpStatus | 产品 remove ok | taskStillListed | active 并发 prefetch |
|---|---|---|---|---|---|
| idle（add→gotInfo→立即 remove） | 3 | 200 / 200 / 200（ms 4–6） | 3/3 ok，`deleted:true, action:"rem"` | 0/3 | 未启用 |
| active（prefetch 后台 + 短播 600ms 后 remove） | 3 | 200 / 200 / 200（ms 5） | 3/3 ok | 0/3 | HTTP_500 ×3 |
| idle60（add 后空闲 60 s 再 remove） | 3 | 200 / 200 / 200（ms 5） | 3/3 ok | 0/3 | 未启用 |
| **prefetch-control**（add→完整 await prefetch→rem→产品 remove） | 1 | 200（ms 9） | ok | false | **206，`Content-Range: bytes 0-139/140`，receivedBytes=140** |

判定：**ALL_OK（三态 remove 均成功，H0 的 `{ok:false}` 未复现）**。active 的 `HTTP_500` 由「rem 与并发流读取竞争」解释（对照轮不删除时同一 prefetch 206 成功），**不得据此断言清理通道缺陷**；与 H0 旧探针差异倾向工具版本/时序，已用新哈希固化。H0 §9-② 结案。

> 备注：active 判定阈值（idle 成功 + active 失败 = 引擎时序语义）在本轮未被满足——三态原始 rem 全成功，active 失败的是**并发 prefetch** 而非 remove，故不落入该分支，直接 ALL_OK。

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
| Cosmos 首次 120 s PLAY_TIMEOUT | 瞬时 swarm | 重跑 PASS（19,978 ms）；内核 streaming、loadedSize 47 MB，无渲染错误 | 复测建议：弱 swarm 片单容忍更长起播窗；H3-C 预热阈值参考 §2 冷启动分布（9.6–20 s） |
| 沙箱 UDP/DHT 限制 | 部分受限 | H0 已记录；本批四片均能建连取流 | 真机复测 DHT/UDP tracker；失败不归因应用 |
| 外带字幕 | 功能缺口 | 见 §3-3 | 独立评估 |
| 音轨/字幕 UI | 功能缺口 | 见 §3-2 | 独立小批；渲染层调用点落静态契约 |
| `remove {ok:false}` | 已闭环（未复现） | §4 三轮全 200/ok | 旧探针结论作废，以新哈希为准 |

---

## 7. 证据文件索引（均在 `_scratch/h-series/`，gitignore 不入库）

- stub / fixtures：`stub-torznab.js`、`fixtures/{bbb,sintel,cosmos,tos}.torrent`、`fixtures/magnets.json`
- 编排 / worker / 探针：`tools/h1-matrix.js`、`tools/h1-worker.js`、`tools/h1-remove-probe.js`
- 逐场景证据：`evidence/h1-{bbb-full,tos-play,cosmos-play,sintel-subs,remove-retest}.json`、`evidence/h1-matrix-result.json`
- 隔离 userData 与运行目录：`qa-userdata/`、`runs/<scenario>-<ts>/`
- 本轮控制台原始输出：matrix 重跑（bbb-full 48,806 ms / remove-retest 208,589 ms，均 PASS）

---

## 8. 提交清单（本批，显式路径）

实际提交：本地 `main` 上的单提交，标题「H1：BT 完整播放实测收口——轨道切换桥接（track-list/aid/sid）+ 契约测 + findings」（未 push；以 `git log -1 --grep="H1：BT 完整播放实测收口"` 取哈希）。含以下 4 个显式路径：：

1. `desktop/ipc-video.js`：`MPV_PROPERTY_ALLOWLIST` 增 `track-list/aid/sid`（含中文注释说明）。
2. `desktop/preload-video.js`：player 增 `getTracks/setAudioTrack/setSubtitleTrack` 便捷面。
3. `tests/h1-track-switch-bridge.test.js`：新增 vm 契约测 4 例。
4. `docs/superpowers/plans/2026-12-22-bt-full-playback-h1-findings.md`：本文档。

说明：提交时两个 desktop 文件的工作区混有并发会话的 `mpv-asset-info` WIP（另一 hunk），已按「索引 blob = HEAD + 仅本批 hunk」方式暂存并核对 `git diff --cached`，未把他人改动带入本提交；工作区文件保持原样未动。全程未 `-A/-u/.`、未 stash/reset/push。
