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

### ③ `preload-video.js` 死白名单——已登记保留（二选一取「显式登记」）

- 结论：`qbtList/qbtFiles/qbtProgress` 全仓无渲染层消费者，但正是主计划 §6-1「qBt 无任务管理入口（列表·进度·删除）」未来最小入口的数据源；**保留并显式登记**，不擅自移除。若主人裁决「接受现状」，再连同 `desktop/ipc-video.js` 三个 handler 一并下线。
- 落点：`desktop/preload-video.js` CHANNELS 上方登记注释；`tests/g3-leftover-cleanup.test.js` 锁定 download 命名空间形状与三通道，且断言 ipc-video 三 handler 仍在（保留则不删）。

## 2. 可选小改评估（均登记不做）

- **eof 播毕即收起无缓冲**：现为删除落地即拆 bar/overlay（G1 已修残留）。加 2–3s grace/结尾帧停留属交互口径，主人未拍板；登记为产品项。
- **尾部 `.TS` 判定误伤**：`desktop/torznab/quality.js` 中 `containerOf` 末尾 `ts` → legacy，`sourceOf` 仅非末尾 `ts` 判 telesync。加「发行上下文」二次确认规则不确定、易引入新误伤（如真实 TS 容器文件），维持登记不做。

## 3. 登记清单（不改行为）

- **`makeAddParams`**：全仓 grep 为零，确认随 queue 页退役（回落判定由 bar 内联表与 route.js 承担）。
- **qBt exe 缺失 + 默认启用**：`package.json:159-168` `enabled=true`、`exePath=_up_/resources/qbittorrent/qbittorrent.exe`，该目录不存在且未进 `build.extraResources`/`files`；任何 qBt 回落不可用。随包投放 or 关闭默认待主人裁决。
- **多文件 BT 无 GUI 选集入口**：`stream.getUrl(btih,fileIndex)` 与 store `files[]` 已具备能力（G1 桥级验证两 index 取流互异），播放器/播放层无选集控件。缺失功能待裁决。
- **资产体积**：`public/data/boundaries/world-countries.geojson` 1928KB、`china-provinces` 569KB、`china-cities` 1KB（合计约 2.5MB）；`public/video/_archive` 211KB。打包去留待裁决。
- **accs.db BasicAuth 明文**：TorrServer `--httpauth` 账户落 `<dataDir>/accs.db`（`StellaMedia/stream-kernel/`），stop 不清理、Windows 无 0600 保证。处置待裁决。
- **并发会话模块计数钉桩失败**：`tests/bundle-modules.test.js`、`tests/platform-login-removal.test.js` 仍钉 134，现场 135（`public/js/modules/03-beat/07-style-probe.js` 未提交 WIP）。归属该模块维护者，G3 未动。

## 4. 测试与全量回归

- 新增 `tests/g3-leftover-cleanup.test.js` 7 例；相关集合（c3/g3/stream-kernel-ipc/b3/b3-torrserver/video-reform-c1/quality-probe-ipc/local-library-db-stats-ipc）**116/116 通过**，日志 `_scratch/g-series/evidence/g3-unit.log`。
- 全量 `node tests/run-all.js`：**375/378**；3 个失败均为他会话 WIP，与本批无关：
  - `bundle-modules.test.js` / `platform-login-removal.test.js`：模块计数 135≠134（上述 style-probe WIP）；
  - `video-bundle-scripts.test.js`：`video/bundles/sfv-08.bundle.js` 产物过期（并发源码改动未重建）。
- 本批曾触发并修复一处契约 proximity 回归：`local-library-db-stats-ipc.test.js` 要求 `before-quit` 起始 1500 字符内出现 `closeLocalLibraryStore`；G3 将 updater 早退逻辑抽为独立 helper 后恢复通过。

## 5. 提交

- `5f66879`（本地 main，未 push）：产品代码 3 文件（ipc-video / main / preload-video）+ 新测试 + 本 findings + 主计划 §7。
- 共享工作树其余 WIP（mpv-asset-info、bangumi-mirror、qing 预置等）未纳入本提交，逐 hunk 隔离核对无误。
