# 九期 G4 · BT 干净重打包与体积/包内容核对（只重打包，不发布）

- 日期：2026-12-22
- 执行：G4（仅本地重打包与核对；**不改版本号、不 push、不发 Release**）
- 依据：六期 `docs/superpowers/plans/2026-12-19-bt-torrserver-engine-swap.md` §9「发版前置要求」/§11 发布记录；八期 `docs/superpowers/plans/2026-12-20-bt-torrentplayer-fusion.md` §4.3-⑩；九期主计划 `docs/superpowers/plans/2026-12-21-bt-leftover-and-live-test.md` §4.2-G4
- 主人裁决：**只重打包核对**（版本号是否升 0.1.5 / 是否发布均不在本批；`package.json` 保持 `0.1.4`）

## 1. 构建口径

| 项 | 值 |
|---|---|
| 发布提交（HEAD） | `7900dcfc1fa891df5f4cfdf1b123a2e230b28886`（`7900dcf` 歌词：回填 B8 完成进度与 P3 登记） |
| 干净 worktree | `C:\Users\Administrator\Desktop\Stellaflix\.worktrees\g4-build`（`git worktree add --detach .worktrees/g4-build HEAD`） |
| 依赖 | 主工作区 `node_modules`（473.8 MB） robocopy 复制；`electron 42.4.1` / `electron-builder 26.15.3` / node v24.18.0 |
| `_up_` 投放 | `_up_/media/*`（6 个二进制/配置）+ `_up_/resources/torrserver/TorrServer-windows-amd64.exe`；licenses 由 worktree 跟踪文件提供 |
| bundle | worktree 内现场 `npm run bundle`（`public/js/bundles` 134 模块 / `public/video/bundles` 123 脚本；产物 gitignore，不入库） |
| 构建命令 | `npm run build:win`（= `bundle:check` + `electron-builder --win nsis`），exit=0 |
| 构建耗时 | **121.2 s** |
| 工作树洁净度 | worktree `git status --porcelain` **除 5 个未跟踪脚本外为空**：`public/video/{anilist-calendar,calendar-store,calendar-enrich,anime-index,bangumi-mirror}.js`（见 §5-P1）；未并入其他共享工作区 WIP |

对照构建（同配方复算基线，用于体积归因，非交付物）：`.worktrees/g4-base` @ `3478e8a`（v0.1.4 发布记录所称 HEAD），同 `node_modules`、同 `_up_` 投放、同现场 bundle，`npm run build:win` exit=0，耗时 **279.4 s**。

## 2. 产物

| 项 | 值 |
|---|---|
| worktree 产物 | `C:\Users\Administrator\Desktop\Stellaflix\.worktrees\g4-build\dist\Stellaflix-0.1.4-Setup.exe` |
| 归档产物（保留） | `C:\Users\Administrator\Desktop\Stellaflix\outputs\g4-repackage\Stellaflix-0.1.4-Setup.g4-rebuild.exe` |
| 大小 | **241,848,018 B**（230.64 MiB） |
| SHA256 | `F843638954927BB5B8FD33C8F9936A5FF415A4ACF47574912D1A657B19CB7E51` |
| blockmap | `Stellaflix-0.1.4-Setup.g4-rebuild.exe.blockmap`（253,473 B） |
| 其他留档 | `latest.yml`、`builder-debug.yml`（electron-builder 调试输出；不含 `extraResources`，见 §4.3）、`content-check.json`、`final-numbers.json`、`build-win.log`、`build-win-baseline-3478e8a.log`（均在 `outputs/g4-repackage/`；其中 `latest.yml` 有误发布风险，见 §5.3） |

同批未生成独立 SHA256SUMS 文件名（避免与发布档混淆）；哈希以上表与 `final-numbers.json` 为准。

## 3. 体积对比（口径重写）

**结论先行**：主对照＝**同源 baseline 复算（`3478e8a`）**；已发布 v0.1.4 包仅作参考，且「对已发布包 −0.676 MiB」**不是纯净的删除收益**。评审解包复核：已发布包**未现场跑 `npm run bundle`**（内含 **0 个 `.bundle.js`**、`node_modules` **781 文件 / 10.29MB**）；而 baseline 复算与 G4 均为现场构建，`.bundle.js` 评审复算记 **29 个**（G4 本地实测 **26 个**＝js 侧 18 + 视频侧 8，差额为已删世界/歌单段落），`node_modules` **2,285 文件 / 26,229,363 B**。因此 G4 载荷实际比已发布包**大约 5.4MB**，只是新增 bundles/node_modules 多为高压缩文本/JSON，压缩后包体反而显小。

| 对象 | 大小 (B) | SHA256（前 16） | 构建口径 |
|---|---|---|---|
| 已发布 v0.1.4（六期 §11，**参考**） | 242,557,123 | `1D90583B…074ED` | 干净 worktree @`3478e8a`，**未现场 bundle**（0 `.bundle.js`；node_modules 781 文件/10.29MB） |
| 同配方基线复算（`3478e8a`，**主对照**） | 248,540,583 | `5544C1DD…E079E` | 本次新建 worktree、复制同一 `node_modules`、现场 `npm run bundle`（29 `.bundle.js`；node_modules 2,285/26.23MB） |
| **G4 新包（HEAD `7900dcf`）** | **241,848,018** | `F8436389…7E51` | 同配方现场构建（本地实测 26 `.bundle.js`＝js 侧 18 + 视频侧 8，合计 9,148,701 B；node_modules 2,285/26.23MB） |

差值：

- **主对照（对同配方基线复算）**：**−6,692,565 B（−6.383 MiB，约 −2.69%）**——对应源码树删除的世界 vendor/geojson/`_archive`（载荷层 −20.0 MiB）。
- **参考（对已发布 v0.1.4）**：**−709,105 B（−0.676 MiB，约 −0.29%）**——**非纯净删除收益**：已发布包无现场 bundles 且 node_modules 更瘦，G4 载荷实际更大（约 +5.4MB），靠压缩显小。
- **复现性缺口**：同配方基线复算比已发布包**大 5,983,460 B（+5.706 MiB）**——**发布阻断**，见 §5-P1。

差异分解（已发布包 → baseline/G4 现场复算，解释「载荷为何反而更大」）：

| 差异项 | 已发布 v0.1.4 | baseline/G4 现场复算 | 量级 |
|---|---|---|---|
| `.bundle.js` | 0 个 | 29（评审口径；G4 本地实测 26） | G4 实测 9,148,701 B（29 个约 9.57MB） |
| `node_modules` | 781 文件 / 10.29MB | 2,285 文件 / 26,229,363 B | 约 +15.4MB（按 10.29MB 口径 +15,439,516 B） |
| 五脚本（`SFV_SCRIPTS` 引用但未跟踪，见 §5-P1） | 不含 | 含 | +29,804 B |
| 世界 vendor / geojson / `_archive` | 含 | baseline 含；**G4 已删** | G4 相对 baseline −20.0 MiB |

即：现场 bundles + 全量 `node_modules` + 五脚本合计新增约 25MB 载荷，被 G4 删世界件（约 20MiB）抵消后，G4 载荷仍比已发布包大约 5.4MB；包体最终显小是压缩效应，不是删除收益。

解包载荷（`dist/win-unpacked`，electron-builder 打进 NSIS 的同一份输入）归因：

| 载荷分区 | 同配方基线复算 | G4 新包 | 差值 |
|---|---|---|---|
| 合计 | 870,083,489 | 850,048,519 | −20,034,970 B（−19.11 MiB） |
| `resources/app/public` | 55,810,768 | 35,731,854 | −20,078,914 B |
| `resources/app/desktop` | 1,523,336 | 1,594,167 | +70,831 B |
| `resources/resources`（torrserver+media+licenses） | 414,318,217 | 414,318,217 | 0 |
| `resources/app/node_modules` | 26,229,363 | 26,229,363 | 0 |
| 根分区残差（`win-unpacked` 顶层 Electron 运行时/`Stellaflix.exe` 等，＝合计 − 上四行） | 372,201,805 | 372,174,918 | −26,887 B |

即：源码树删除的世界 vendor（约 16.29 MiB）+ geojson（约 2.56 MiB）+ `_archive`（约 211 KB）在载荷层兑现约 −20 MiB；安装包体积只 −0.68 MiB（对已发布包）是压缩效应（增量集中在高压缩文本/JSON，且包体由 `Stellaflix.exe`(232 MB)、`media`(约 350 MB)、`torrserver`(64 MB) 等低压缩二进制主导），纯净对照应以同配方 baseline 复算为准。

## 4. 包内容核验

方法：以 `dist/win-unpacked`（electron-builder 打包输入，NSIS 内嵌 `app-64.7z` 的同源产物）为对象；本环境无 7z 工具，未独立解包安装包内 `app-64.7z`，改以载荷目录 + 安装包本体 SHA256 双重取证。

### 4.1 extraResources 逐项哈希（13 项）

清单来源：`package.json` `build.extraResources`（四条映射，见 §4.3）；下表覆盖其全部落包产物。

| 包内路径 | 大小 (B) | 结论 |
|---|---|---|
| `resources/resources/torrserver/TorrServer-windows-amd64.exe` | 64,239,616 | **MATCH**（= `aaedd084…3d74` / `desktop/stream-kernel/torrserver-dist.json`） |
| `resources/resources/media/d3dcompiler_43.dll` | 4,481,992 | **MATCH** |
| `resources/resources/media/ffmpeg.exe` | 110,590,976 | **MATCH** |
| `resources/resources/media/ffprobe.exe` | 110,374,912 | **MATCH** |
| `resources/resources/media/fonts.conf` | 2,522 | **MATCH** |
| `resources/resources/media/mpv.com` | 3,584 | **MATCH** |
| `resources/resources/media/mpv.exe` | 124,523,008 | **MATCH** |
| `resources/resources/media/README.md` | 6,246 | **MATCH**（源 `_up_/media/README.md` SHA256 `5222ec6f…dde0`） |
| `resources/resources/licenses/media/LICENSE.GPL-2.0.txt` | 18,322 | 字节 **MISMATCH**，CRLF→LF 归一后 **MATCH**（内容一致） |
| `resources/resources/licenses/media/LICENSE.GPL-3.0.txt` | 35,823 | 字节 **MISMATCH**，归一后 **MATCH** |
| `resources/resources/licenses/media/SOURCE.md` | 2,408 | **MATCH** |
| `resources/resources/licenses/torrserver/LICENSE.GPL-3.0.txt` | 35,823 | 字节 **MISMATCH**，归一后 **MATCH** |
| `resources/resources/licenses/torrserver/SOURCE.md` | 2,985 | **MATCH** |

许可文本差异定性：`core.autocrlf=true`，worktree 检出把 HEAD 的 LF blob 转成 CRLF，extraResources 原样随包；三份 GPL 文本归一化后 SHA256 与源一致（`3972dc97…` / `edaef632…`）。属行尾产物、非内容缺陷。

### 4.2 禁件清单核验（cesium/deck.gl/hearthere/maplibre/maptiler/loaders/lighthouse/world-*/`_archive`/boundaries geojson）

三层检查，方法可复现：

1. **全载荷文件名扫描**：递归遍历 `win-unpacked` 全部文件，按关键字匹配文件名 → 仅 2 处命中，均为正常组件：`public/js/modules/06-lyrics/03-podcast-playlist-loaders.js`（10,729 B，歌词加载模块）、`public/vendor/folia/assets/folium-icons/lighthouse-LdHzl7ha.js`（677 B，Folia 图标 chunk）。
2. **关键路径探针**：`resources/app/public/data/boundaries`、`resources/app/public/video/_archive`、`resources/app/hearthere-3d-earth`、`resources/app/tests/_archive`、`resources/app/public/vendor/hearthere`、`resources/app/_hearthere_assets` 全部 **ABSENT**。其中 `hearthere-3d-earth/`（tracked）与 `tests/_archive/`（tracked）仍存在于源码树，仅因不在 `package.json build.files` 打包范围内而未进包——属**打包范围排除，非源码树删除**；`_hearthere_assets/` 为未跟踪本地件，同样因打包范围缺席。真正从源码树删除的是 G3 的 `public/data/boundaries`、`public/video/_archive`（两者在源码树已不存在），`public/vendor/hearthere` 亦无源码实体。
3. **内容扫描**：对 `public`/`desktop`/`build`/`cuefield`/`server.js` 等 2,312 个 js/html/json/css 文件做内容检索——`cesium` / `deck.gl` / `maplibre` / `maptiler` / `world-countries` / `china-provinces` / `china-cities` / `hearthere` 命中 **0**；`TorrServer` 命中 20（预期引用）；`_archive` 命中 5（均为 `05-packaged-fx-archive.js`、`00-preset-archive-data.js` 等正常模块名）；`boundaries` 命中 3（Folia/cuefield 代码词，非数据文件）。

对照验证（证明检查方法有效）：同配方基线复算包内**确实存在** `public/vendor/{cesium,deck.gl,loaders,maplibre,maptiler}`、`public/data/boundaries`、`public/video/_archive`；G4 新包对应位置全部消失。另：`world-*` 文件名命中 0。

### 4.3 夹带/隐私与口径一致性

| 检查 | 结论 |
|---|---|
| 用户数据/密钥夹带 | 无 `accs.db` / `*.cookie` / `.env` / token 实体文件（仅源码文件名 `qbt-credential.js` 等） |
| `package.json` 版本 | 包内 = worktree = **0.1.4**（未升版本） |
| `NOTICE.md` | 包内与 worktree **逐字节一致**，含 TorrServer GPL-3.0 条目 |
| `torrserver-dist.json` | 包内与 worktree **SHA256 一致**（`9aa12676…`），exe 哈希 = 其基准 |
| `extraResources` 生效配置 | 以 `package.json` `build.extraResources` 四条为准：`_up_/media`→`resources/media`、`licenses/media`→`resources/licenses/media`、`_up_/resources/torrserver`→`resources/torrserver`、`licenses/torrserver`→`resources/licenses/torrserver`（filter `**/*`）。**实测 `dist/builder-debug.yml` 不含 `_up_/extraResources` 段**（electron-builder 输出特性），不作该项证据 |
| 生产依赖 | `resources/app/node_modules` 26,229,363 B，与基线复算一致（无额外膨胀） |

## 5. 遗留与风险

### 5.1 发布阻断项（P1，发版前必须闭环）

- **P1-1｜`SFV_SCRIPTS` 引用的 5 个脚本未被 git 跟踪 → 干净检出不可构建，且已打进本地产物**：`public/index.html` 的 `SFV_SCRIPTS` 引用 `video/{anilist-calendar,calendar-store,calendar-enrich,anime-index,bangumi-mirror}.js`，五者在 HEAD 与 `3478e8a` 均**未被 git 跟踪**（`git log --all` 无记录），仅存于共享工作区。缺失时 `npm run bundle` 直接失败（`SFV_SCRIPTS 引用的文件不存在`），故本批按六期 B8 既有口径把它们补进 worktree 后构建。**这不是「他会话 WIP」，而是提交树自身缺口**；且本批产物实际包含这 5 个未跟踪文件（合计 **29,804 B**），因此 g4-rebuild 同样不能从提交复现。处置路径二选一（完成后都必须重出安装包并复核 `bundle:check`）：
  - **A 补提交（首选）**：先与对应并发会话（anime-index / 日历功能）确认归属，再按显式路径把这 5 个文件补提交；随后干净 worktree 重建。
  - **B 临时移除引用**：若这些功能不随本版发布，从 `index.html` 的 `SFV_SCRIPTS` 摘除 5 项并 `npm run bundle` 重建（保持逐位一致守卫），再打包。
  禁止把「共享工作区存在」当作可复现依据。
- **P1-2｜发布包不可字节复现（+5.706 MiB）**：同一提交 `3478e8a` 用同一配方在本次环境重跑得 248,540,583 B，与已发布 242,557,123 B 差 **+5,983,460 B（+5.706 MiB）**；叠加 §3 的口径差（已发布包未现场 bundle、node_modules 更瘦），判据不足以断言哪一方代表「正确发版内容」。发版前必须固定 `node_modules`（lockfile + 依赖快照/来源）与 bundle 生成口径，并在包内留存清单（`app-64.7z` 内文件清单 + `extraResources` 逐项 size/SHA256）；否则不得发版。

### 5.2 一般遗留

- **P2｜许可文本行尾**：见 §4.1；如需包内与 HEAD blob 完全一致，可在 `extraResources` 前做 LF 归一或设置 `core.autocrlf=false` 的构建机。
- **P2｜未独立解包安装包内 `app-64.7z`**：本环境无 7z；已用 electron-builder 同源载荷 `win-unpacked` 取证。若需更强证据，可在有 7-Zip 的机器上对 `Setup.exe` 内嵌 `app-64.7z` 复算（六期 §9 方法）。
- **P3｜核对工具未沉淀为脚本**：本次体积/内容核对为一次性命令序列。建议后续在 `scripts/` 下沉淀（如 `g4-verify-package.js`）：固化 `.bundle.js` 计数、禁件文件名/关键路径探针、`extraResources` 逐项哈希、载荷分区统计与根分区残差。本批仅登记，不实现。

### 5.3 留档与归档卫生

- **outputs 路径脱敏要求**：`content-check.json` 的 `payloadRoot` 是本机绝对路径（`C:\Users\Administrator\Desktop\Stellaflix\.worktrees\g4-build\...`）；`builder-debug.yml`/`build-win*.log` 亦含工作区与 Temp 绝对路径。归档或外发前必须替换为仓库相对占位（如 `<repo>/.worktrees/g4-build/dist/win-unpacked`）。本次留档仅限本地，未外发。
- **`latest.yml` 误发布风险**：当前 `outputs/g4-repackage/latest.yml` 的 `url/path` 指向 `Stellaflix-0.1.4-Setup.exe`，但 size/sha512 取的是**未发布的 g4-rebuild 包**（241,848,018 B）。若把 `outputs/` 当作发布目录整体投喂更新通道，会把未发布包当作 v0.1.4 推给用户。建议**移出 outputs 或改名**（如 `latest.g4-rebuild.unpublished.yml`），发布时只使用正式 `dist/` 目录的 `latest.yml`。
- **`.worktrees/g4-build`（约 1.96GB）处置决定**：**保留至 G5 收口/发版授权**——它是本批载荷与内容核验的唯一可复算现场，且 baseline 对照 worktree（`.worktrees/g4-base`）已不存在，只剩日志与两个安装包可查。保留期间不纳入任何提交；发版授权后清理其 `dist/`、`node_modules`（约 1.9GiB）或整树 `git worktree remove`。
- **outputs JSON 字段说明刷新**：`content-check.json` 增补第 13 项 `media/README.md`；`final-numbers.json` 增补主对照/参考口径、载荷根分区字段。两文件位于 gitignored `outputs/`，只作本地留档，不入库。

- **不在本批**：签名/SmartScreen/杀软、GUI 安装向导、公网 swarm 真机项、升级 `latest.yml`/`publish` 均不做；版本号不动、不 push、不发 Release。

## 6. 发布步骤清单（供后续批准时执行，本批未做）

1. 固定构建环境：`git worktree add --detach <dir> <发布提交>`；`npm ci` 并**固定依赖快照（lockfile + `node_modules` 快照/来源）** + 投放 `_up_`；`core.autocrlf=false`（如需许可文本与 HEAD 一致）。
2. 闭环 `SFV_SCRIPTS` 的 5 个未跟踪脚本（按 §5.1-P1-1 路径 A 补提交或路径 B 移除引用），确保干净检出可 `npm run bundle`，随后重出安装包并复核 `bundle:check`。
3. `npm run build:win`，记录耗时、exit code。
4. 对 `dist/Stellaflix-<ver>-Setup.exe` 记 SHA256；用 7z 只读解包内嵌 `app-64.7z`，逐项复算 `resources/resources/{torrserver,media,licenses}`，并留存**包内文件清单**与载荷分区统计（含根分区残差口径）。
5. 核对包内无世界 vendor/模型、geojson、`_archive`、用户数据/密钥；NOTICE/package.json/`*-dist.json` 口径一致。
6. 决定版本号与是否发 Release；发版需主人单独授权（本批禁项）。
7. 发布源只取正式 `dist/` 目录；`outputs/g4-repackage/latest.yml` 指向未发布 g4-rebuild 包，**不得作为发布源**（§5.3），发布前移出或改名。

## 7. 红线遵从

未 push、未发 GitHub Release、未改 `package.json` 版本号、未改产品代码；未使用 `-A/-u/.`、stash/reset/push；仅改本批文档（G4/主计划/八期计划）与 gitignored `outputs` 内 JSON 说明，并显式路径提交（中文提交信息）；未再开子代理。
