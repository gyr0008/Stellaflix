# 九期 G3 · 遗留代码清理批（findings）

- 日期：2026-12-22
- 执行：G3（计划 `2026-12-21-bt-leftover-and-live-test.md` §3-G3；上游八期 §4.3；G1 findings §3-④）
- 范围：只做清单内项目；产品裁决项只登记不实施。共享工作树大量他会话 WIP，全程逐 hunk 隔离提交。

## 1. 必修项结论

### ① UseDisk=true 退出清盘不彻底（P2）——已修复

- 根因复核：`shutdownStreamRuntime`（`desktop/ipc-video.js`）原先 `kernel.stop()` 再 `store.remove(deleteFiles=true)`，从未调用引擎侧 `client.remove(...,{deleteFiles:true})`；且 store 缓存目录 `<cacheDir>/stream/<btih>` 与引擎 `TorrentsSavePath`（默认 `<dataDir>/downloads`）不同处，`UseDisk=true` 时 `<TorrentsSavePath>/<hash>` 分片残留（G1 quit-cleanup 实证 `diskZero=false`）。
- 处置（落点 `desktop/ipc-video.js`）：
  - 顺序改为**停内核前**对候选 btih（store 索引 ∪ store 磁盘目录 ∪ 引擎 list 可见任务）逐个 `client.remove(btih,{deleteFiles:true})`，复用 stream.delete 通道语义；失败条目**保留 store 记账**（下次 close/start 可重试），不谎报已清。
  - 停内核后仍清 store 索引与本地目录；随后按读到的 `TorrentsSavePath`（相对路径按内核 dataDir 解析）+ store 流目录做**双目录兜底清扫**；读不到时回退引擎默认 `<dataDir>/downloads`。
  - 幂等/容错：未装配运行时静默跳过；内核未启动/无 client 时直接扫盘兜底；单条失败不阻断其余；停内核失败如实回 `stopFailed`。
  - 新增导出 `shutdownForUpdaterInstall()`（更新安装早退共用同一清理入口）。
- QA 复验（G1 同款 quit-cleanup，`UseDisk=true` + `TorrentsSavePath=downloads`）：**PASS**（59.5s），退出后 `downloads=[]`、`cache/stream=NO_DIR`、`diskZero=true`，`kernelStopped/storeEmpty/diskBtihsEmpty/indexEntriesEmpty` 全 true。证据：`_scratch/g-series/evidence/g3-quit-cleanup.json`、`g3-quit-cleanup.log`。
- 回归：新增 `tests/g3-leftover-cleanup.test.js`（7 例，含顺序/失败保留/双目录/未运行兜底）；`tests/c3-exit-cleanup.test.js` 注释同步新契约。

### ② `updaterInstallPending` 早退绕过退出清理——已修复

- 根因：`desktop/main.js` before-quit 的 updaterInstallPending 分支只收 mpv/downloadManager 便 return，绕过 stream-kernel 清理。
- 处置：抽出 `handleUpdaterInstallQuit(event)`——`event.preventDefault()` 后**有界**执行 `shutdownVideoForUpdaterInstall()`（先收 mpv 再停内核删残留，与全量退出同序）+ `downloadManager.shutdown()`，10s 预算到点即 `app.quit()`；单次受理守卫防循环。NSIS 安装包在 `quitAndInstall` 内已 spawn（异步），短暂延迟不影响安装。
- 落点：`desktop/main.js`（import + flag + helper + before-quit 委派）、`desktop/ipc-video.js`（`shutdownForUpdaterInstall`）。
- 回归：静态（分支委派 helper、helper 内 preventDefault/清理/app.quit）+ 行为（vm 注入假运行时，断言 mpv→kernel-stop→store-remove 同序）。

### ③ `preload-video.js` qbt-list/qbt-files/qbt-progress——按裁决改为「qBt 默认禁用、通道保留」

- 原结论（保留待裁决）已被主人 2026-12-22 裁决取代：**qBt 默认禁用**（B）。`package.json` `stellaflixVideo.qbt.enabled=false`，`desktop/video-config.js` 缺省即禁用（`=== true` 才启用），未自备 qBittorrent 时不再尝试连接。
- `download-manager.start()` 禁用时回固定码 `QBT_DISABLED`（不再裸 message `qbt disabled`）；`torrent-playback.describeError` 补中文映射「qBt 默认禁用，需自备 qBittorrent，并在包配置 `stellaflixVideo.qbt.enabled=true` 后重启」。
- `preload-video.js` CHANNELS 上方注释改写为「qBt 默认禁用；download.* 通道保留供手动开启/未来 UI」，三通道与 ipc-video 三 handler 仍保留（锁契约）。
- 落点：`desktop/preload-video.js`、`desktop/download-manager.js`、`desktop/video-config.js`、`package.json`、`public/video/torrent-playback.js`、`public/video/stream-kernel-settings.js`；`tests/g3-leftover-cleanup.test.js` 同步锁定。

## 2. 可选小改评估（均登记不做）

- **eof 播毕即收起无缓冲**：现为删除落地即拆 bar/overlay（G1 已修残留）。加 2–3s grace/结尾帧停留属交互口径，主人未拍板；登记为产品项。
- **尾部 `.TS` 判定误伤**：`desktop/torznab/quality.js` 中 `containerOf` 末尾 `ts` → legacy，`sourceOf` 仅非末尾 `ts` 判 telesync。加「发行上下文」二次确认规则不确定、易引入新误伤（如真实 TS 容器文件），维持登记不做。

## 3. 登记清单（不改行为）

- **`makeAddParams`**：全仓 grep 为零，确认随 queue 页退役（回落判定由 bar 内联表与 route.js 承担）。
- **qBt exe 缺失 + 默认启用**：**已由裁决 B 落实（见 §6-B）**——qBt 默认禁用；exe 缺失项收敛为「需自备 qBittorrent」的可执行口径，不再要求随包投放。
- **多文件 BT 无 GUI 选集入口**：**已由裁决 A 落实（见 §6-A）**——`huilian-player-bar.js` 新增 `.huilian-episodes` 选集控件，≥2 视频文件时渲染。
- **资产体积（已删除，裁决C）**：`public/data/boundaries/world-countries.geojson`、`china-provinces.geojson`、`china-cities.geojson`（合计约 2.5MB）与 `public/video/_archive/` 21 个文件（约 211KB）已按主人裁决**逐个显式路径删除**（`git rm -- <精确路径>`，无通配符/递归）；删前核对 `public/desktop/server/tests/scripts/build/package.json` 活代码零引用（仅 docs 与 tests/_archive 历史命中）。落点见 §6-C。
- **accs.db BasicAuth 明文**：TorrServer `--httpauth` 账户落 `<dataDir>/accs.db`（`StellaMedia/stream-kernel/`），stop 不清理、Windows 无 0600 保证。处置待裁决。
- **并发会话模块计数钉桩失败**：`tests/bundle-modules.test.js`、`tests/platform-login-removal.test.js` 仍钉 134，现场 135（`public/js/modules/03-beat/07-style-probe.js` 未提交 WIP）。归属该模块维护者，G3 未动。

## 4. 测试与全量回归

- 用例规模：`tests/g3-leftover-cleanup.test.js` 8 例（含 retained 引擎快照复核、qBt 四通道守卫）；裁决落实 `tests/g3-multifile-selector.test.js` 11 例（CSS 存在性/当前集短路/切换时序与索引同步/取流失败保留现场/重建失败补回控件条/白名单 parity/越界钉桩等）、`tests/b5-torrent-playback.test.js` A2 接线 1 例。相关集合（c3/g3/stream-kernel-ipc/b3/b3-torrserver/video-reform-c1/quality-probe-ipc/local-library-db-stats-ipc）**116/116 通过**，日志 `_scratch/g-series/evidence/g3-unit.log`。
- 全量 `node tests/run-all.js`：**首跑（G3 收尾，提交 `5f66879`）375/378（3 失败）**；**终跑（裁决落实 + 本次评审返修后）377/379（稳定 2 失败）**。稳定失败均为他会话 WIP，与本批无关：
  - `bundle-modules.test.js` / `platform-login-removal.test.js`：模块计数 135≠134（`public/js/modules/03-beat/07-style-probe.js` 并发未提交 WIP）。
  - 并发会话占口期间，`local-api-origin-guard` / `lx-metadata-routes` / `folia-static-surface` / `drpy-*` 等端口类用例会偶发 `EADDRINUSE`；单独复跑均通过，非本批引入。
  - 本批改动 `public/video` 源文件后已 `node scripts/bundle-video-scripts.js` 重建产物，`video-bundle-scripts.test.js` 恢复通过（否则报产物过期）。
- 本批曾触发并修复一处契约 proximity 回归：`local-library-db-stats-ipc.test.js` 要求 `before-quit` 起始 1500 字符内出现 `closeLocalLibraryStore`；G3 将 updater 早退逻辑抽为独立 helper 后恢复通过。
- **真机项（补登）**：① updater 早退清盘时序——`quitAndInstall` 有界清理（mpv→内核 stop→store/磁盘）落地后安装器方可接管；② 多文件选集 GUI 观感——长名截断/限宽换行/超高滚动/当前集高亮/切换时延。

## 5. 提交

- `5f66879`（本地 main，未 push）：产品代码 3 文件（ipc-video / main / preload-video）+ 新测试 + 本 findings + 主计划 §7。
- 共享工作树其余 WIP（mpv-asset-info、bangumi-mirror、qing 预置等）未纳入本提交，逐 hunk 隔离核对无误。
- 裁决落实批（2026-12-22）：见 §6；提交 `95b6dbb`（本地 main，未 push），含 A/B/C 三裁决、24 个资产删除与新回归用例。
- `6d1d403`：preload 保留注释对齐裁决口径（「qBt 默认禁用；download.* 通道保留供手动开启/未来 UI」）。
- **评审返修批（2026-12-22）**：`ea69748`（本地 main，未 push）——按 G3 评审清单落地 8 项（见 §7）；仅本批 15 个显式路径，共享 WIP（mpv-asset-info / bangumi-mirror / qing 预置等）逐 hunk 隔离未纳入。

## 6. 主人裁决落实（2026-12-22，A/B/C）

### A. 多文件 GUI「选集」入口（最小实现）

- 触发条件：流式任务含 **≥2 个视频文件**（扩展名白名单与 `desktop/ipc-video.js` 的 `STREAM_VIDEO_EXTS` 对齐；非视频伴生文件不计入）。不足 2 个不渲染任何控件。
- 展示：`huilian-player-bar.js` 控件条新增 `.huilian-episodes`，逐项 `.huilian-episode`，文本为 `文件名 · 大小`（如 `ep01.mkv · 1 MB`）；远端文件名/大小一律 **textContent**，禁 innerHTML；当前集 `.active`。
- 切换：点击复用既有 `stream.getUrl(btih, fileIndex, {fromlast:false})` 重新取流，随后销毁旧 overlay/控件条并重建画面；失败上浮固定文案「获取流式地址失败」，不重建、不删除。
- **删除红线**：同 torrent 换文件**不调用** `stream.remove`/`download.delete`，边看边删只由关闭/eof/离开该 torrent（换源到另一 btih）触发；旧文件数据仍属该 torrent，由引擎按整种语义回收，不会误删整个任务。
- 数据来源：`desktop/ipc-video.js` 的 stream-add 成功/缓存命中响应新增 `files`（store 文件快照 `{index,name,size}`），`torrent-playback.mountPlayer` 透传 `files` 给播控条。`list` 行原已带 `files`。
- 落点：`public/video/huilian-player-bar.js`（`EPISODE_VIDEO_EXTS`/`selectEpisode`/mountDom 渲染）、`public/video/torrent-playback.js`（startSpec.files 注入 + describeError 增 `QBT_DISABLED`）、`desktop/ipc-video.js`（add 响应带 files）、`tests/g3-multifile-selector.test.js`（4 例，含「换文件不删任务」断言）、`tests/b5-torrent-playback.test.js`（A2 接线 1 例）。

### B. qBt 默认禁用

- `package.json` `stellaflixVideo.qbt.enabled=false`（注：裁决文称 `build.toolsets.qbt`，实际配置路径为 `stellaflixVideo.qbt`，已按真实路径落实）；`desktop/video-config.js` 缺省改为「显式 `=== true` 才启用」，缺配置也不回落启用。
- 禁用链路核对：启动仅 `setConfig/cleanOrphans`，不自动连接；`qbt-add` 触发时 `download.start()` 回固定码 **`QBT_DISABLED`**（替代裸 message）；查询/删除通道 `listTorrents/getTorrentFiles/deleteTorrent/getProgress` 同口径回 `QBT_DISABLED`，禁用态零 HTTP 连接（不直连 8080）。`describeError` 呈现可执行口径「qBt 默认禁用，需自备 qBittorrent，并在包配置 `stellaflixVideo.qbt.enabled=true` 后重启」；无未捕获异常、无静默重试。
- 设置文案：内核选择/模式说明与 mode=off 标签统一为可执行口径「需自备 qBittorrent，并在包配置 `stellaflixVideo.qbt.enabled=true` 后重启」，并新增独立提示行；**不新增设置开关**（保持裁决最小面）。`preload-video.js` 保留注释改写为「qBt 默认禁用；download.* 通道保留供手动开启/未来 UI」。
- 落点：`package.json`、`desktop/video-config.js`、`desktop/download-manager.js`、`desktop/preload-video.js`、`public/video/stream-kernel-settings.js`、`public/video/torrent-playback.js`；`tests/g3-leftover-cleanup.test.js` ③ 同步。

### C. 删除孤儿资产

- 删除 24 个文件（合计约 2.7MB）：`public/data/boundaries/{china-cities,china-provinces,world-countries}.geojson`（3）+ `public/video/_archive/` 全部 21 个文件；全部 `git rm -- <精确路径>` 逐个显式列出，无通配符/递归 `-r`；两个空目录已随之消失。
- 删前核对：`git grep -i boundaries|geojson|_archive` 在 `public/js`、`public/video`、`public/index.html`、`desktop`、`server.js`、`tests`、`scripts`、`build`、`package.json` 活代码零引用；仅 docs 历史与 `tests/_archive/`、`public/video/_archive/` 自身命中（随删/历史）。`package.json build.files` 走 `public/**/*` 通配，无显式白名单条目需要清理；`tests/b3-main-thread-worker-ipc-guard.test.js` 的 `_archive` 排除项保留（防御性，无副作用）。
- 落点：上述 24 个路径 + `docs` 遗留条目（主计划 §6-3、impact §14-P3、G3 findings §3、CHANGELOG）更新为「已删除」。

## 7. G3 评审返修（2026-12-22）

按评审清单逐项落地（被修范围 `5f66879..f00c0c2`）：

1. **qBt 文案可执行化**：`public/video/stream-kernel-settings.js` 的内核选择/模式说明与 mode=off 标签、`public/video/torrent-playback.js` 的 `describeError.QBT_DISABLED` 统一为可执行口径「需自备 qBittorrent，并在包配置 `stellaflixVideo.qbt.enabled=true` 后重启」；**不新增设置开关**（保持裁决最小面）。
2. **选集控件样式**：`public/video/player.css` 增 `.huilian-episodes`（整行排布/限宽换行/限高滚动）与 `.huilian-episode.active`（强调底色+边框）；`.sfv-torrent-layer` 增 `max-height:100vh; overflow-y:auto` 防多集超出视口；`tests/g3-multifile-selector.test.js` 加样式存在性断言。
3. **selectEpisode 时序与短路**：`public/video/huilian-player-bar.js` 改为 `await releaseOverlay()` 后再 `startOverlay()`；点击已选中集短路；越界 pos 校验；切换后同步 `file.stream_index`/`currentIndex`；取流失败保留旧现场，重建失败补回控件条入口。
4. **qBt 查询通道守卫**：`desktop/download-manager.js` 的 `listTorrents/getTorrentFiles/deleteTorrent/getProgress` 在 `!enabled` 时回固定码 `QBT_DISABLED`（与 addTorrent 一致），禁用态零 HTTP 连接。
5. **白名单 parity**：新增 `EPISODE_VIDEO_EXTS` 与 `STREAM_VIDEO_EXTS` 一致性用例（渲染层与主进程同源）。
6. **退出清理 retained 分支（P3-1）**：`desktop/ipc-video.js` 的 `shutdownStreamRuntime` 对引擎 remove 回执非 ok 的条目用 `client.list` 快照复核——引擎确认无该任务则本地 store/目录照扫，仅引擎仍含该任务才保留记账；补两条用例。
7. **文档统一**：findings §3 两条陈旧遗留改口径；主计划 §7 与本 findings §4 的全量数字统一并标首跑/终跑；八期 §4.3 资产两条回填「已删除」；CHANGELOG v0.1.5 补「需先启用 qBt」、`_archive` 体积统一 211KB；补登 updater 早退清盘与选集 GUI 观感为真机项；`tests/_archive` 历史用例标 inert 并注释。
8. **updater 标志复位（P3-2）**：评估结论为**刻意不复位**（复位会与二次 before-quit 组成 preventDefault 循环；且 cleanupStarted 为真时早退分支放行、后续退出仍走全量 dispose，不存在永久跳过），边界写入 `desktop/main.js` 注释与本节登记。

