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
| 工作树洁净度 | worktree `git status --porcelain` 为空；未并入任何共享工作区未提交 WIP（唯一例外见 §5-P2） |

对照构建（同配方复算基线，用于体积归因，非交付物）：`.worktrees/g4-base` @ `3478e8a`（v0.1.4 发布记录所称 HEAD），同 `node_modules`、同 `_up_` 投放、同现场 bundle，`npm run build:win` exit=0，耗时 **279.4 s**。

## 2. 产物

| 项 | 值 |
|---|---|
| worktree 产物 | `C:\Users\Administrator\Desktop\Stellaflix\.worktrees\g4-build\dist\Stellaflix-0.1.4-Setup.exe` |
| 归档产物（保留） | `C:\Users\Administrator\Desktop\Stellaflix\outputs\g4-repackage\Stellaflix-0.1.4-Setup.g4-rebuild.exe` |
| 大小 | **241,848,018 B**（230.64 MiB） |
| SHA256 | `F843638954927BB5B8FD33C8F9936A5FF415A4ACF47574912D1A657B19CB7E51` |
| blockmap | `Stellaflix-0.1.4-Setup.g4-rebuild.exe.blockmap`（253,473 B） |
| 其他留档 | `latest.yml`、`builder-debug.yml`（刷新后的生效配置）、`content-check.json`、`final-numbers.json`、`build-win.log`、`build-win-baseline-3478e8a.log`（均在 `outputs/g4-repackage/`） |

同批未生成独立 SHA256SUMS 文件名（避免与发布档混淆）；哈希以上表与 `final-numbers.json` 为准。

## 3. 体积对比

| 对象 | 大小 (B) | SHA256（前 16） | 口径 |
|---|---|---|---|
| v0.1.4 发布包（基线） | 242,557,123 | `1D90583B…074ED` | 六期 §11 干净 worktree（`3478e8a`）重建，已发布 |
| 同配方基线复算（`3478e8a`） | 248,540,583 | `5544C1DD…E079E` | 本次新建 worktree、复制同一 `node_modules` 后重建 |
| **G4 新包（HEAD `7900dcf`）** | **241,848,018** | `F8436389…7E51` | 本批交付 |

差值：

- 对**已发布 v0.1.4 基线**：**−709,105 B（−0.676 MiB，约 −0.29%）**。
- 对**同配方基线复算**：**−6,692,565 B（−6.383 MiB，约 −2.69%）**。
- 复现性缺口：同配方基线复算比已发布包**大 5,983,460 B（+5.706 MiB）**——见 §5-P2，属工具链/依赖漂移，非内容差异结论。

解包载荷（`dist/win-unpacked`，electron-builder 打进 NSIS 的同一份输入）归因：

| 载荷分区 | 同配方基线复算 | G4 新包 | 差值 |
|---|---|---|---|
| 合计 | 870,083,489 | 850,048,519 | −20,034,970 B（−19.11 MiB） |
| `resources/app/public` | 55,810,768 | 35,731,854 | −20,078,914 B |
| `resources/app/desktop` | 1,523,336 | 1,594,167 | +70,831 B |
| `resources/resources`（torrserver+media+licenses） | 414,318,217 | 414,318,217 | 0 |
| `resources/app/node_modules` | 26,229,363 | 26,229,363 | 0 |

即：源码树删除的世界 vendor（约 16.29 MiB）+ geojson（约 2.56 MiB）+ `_archive`（约 211 KB）在载荷层兑现约 −20 MiB；安装包体积只 −0.68 MiB（对已发布包）是因为增量集中在高压缩文本/JSON，且包体由 `Stellaflix.exe`(232 MB)、`media`(约 350 MB)、`torrserver`(64 MB) 等低压缩二进制主导。

## 4. 包内容核验

方法：以 `dist/win-unpacked`（electron-builder 打包输入，NSIS 内嵌 `app-64.7z` 的同源产物）为对象；本环境无 7z 工具，未独立解包安装包内 `app-64.7z`，改以载荷目录 + 安装包本体 SHA256 双重取证。

### 4.1 extraResources 逐项哈希（12 项）

| 包内路径 | 大小 (B) | 结论 |
|---|---|---|
| `resources/resources/torrserver/TorrServer-windows-amd64.exe` | 64,239,616 | **MATCH**（= `aaedd084…3d74` / `desktop/stream-kernel/torrserver-dist.json`） |
| `resources/resources/media/d3dcompiler_43.dll` | 4,481,992 | **MATCH** |
| `resources/resources/media/ffmpeg.exe` | 110,590,976 | **MATCH** |
| `resources/resources/media/ffprobe.exe` | 110,374,912 | **MATCH** |
| `resources/resources/media/fonts.conf` | 2,522 | **MATCH** |
| `resources/resources/media/mpv.com` | 3,584 | **MATCH** |
| `resources/resources/media/mpv.exe` | 124,523,008 | **MATCH** |
| `resources/resources/licenses/media/LICENSE.GPL-2.0.txt` | 18,322 | 字节 **MISMATCH**，CRLF→LF 归一后 **MATCH**（内容一致） |
| `resources/resources/licenses/media/LICENSE.GPL-3.0.txt` | 35,823 | 字节 **MISMATCH**，归一后 **MATCH** |
| `resources/resources/licenses/media/SOURCE.md` | 2,408 | **MATCH** |
| `resources/resources/licenses/torrserver/LICENSE.GPL-3.0.txt` | 35,823 | 字节 **MISMATCH**，归一后 **MATCH** |
| `resources/resources/licenses/torrserver/SOURCE.md` | 2,985 | **MATCH** |

许可文本差异定性：`core.autocrlf=true`，worktree 检出把 HEAD 的 LF blob 转成 CRLF，extraResources 原样随包；三份 GPL 文本归一化后 SHA256 与源一致（`3972dc97…` / `edaef632…`）。属行尾产物、非内容缺陷。

### 4.2 禁件清单核验（cesium/deck.gl/hearthere/maplibre/maptiler/loaders/lighthouse/world-*/`_archive`/boundaries geojson）

三层检查，方法可复现：

1. **全载荷文件名扫描**：递归遍历 `win-unpacked` 全部文件，按关键字匹配文件名 → 仅 2 处命中，均为正常组件：`public/js/modules/06-lyrics/03-podcast-playlist-loaders.js`（10,729 B，歌词加载模块）、`public/vendor/folia/assets/folium-icons/lighthouse-LdHzl7ha.js`（677 B，Folia 图标 chunk）。
2. **关键路径探针**：`resources/app/public/data/boundaries`、`resources/app/public/video/_archive`、`resources/app/hearthere-3d-earth`、`resources/app/tests/_archive`、`resources/app/public/vendor/hearthere`、`resources/app/_hearthere_assets` 全部 **ABSENT**。
3. **内容扫描**：对 `public`/`desktop`/`build`/`cuefield`/`server.js` 等 2,312 个 js/html/json/css 文件做内容检索——`cesium` / `deck.gl` / `maplibre` / `maptiler` / `world-countries` / `china-provinces` / `china-cities` / `hearthere` 命中 **0**；`TorrServer` 命中 20（预期引用）；`_archive` 命中 5（均为 `05-packaged-fx-archive.js`、`00-preset-archive-data.js` 等正常模块名）；`boundaries` 命中 3（Folia/cuefield 代码词，非数据文件）。

对照验证（证明检查方法有效）：同配方基线复算包内**确实存在** `public/vendor/{cesium,deck.gl,loaders,maplibre,maptiler}`、`public/data/boundaries`、`public/video/_archive`；G4 新包对应位置全部消失。另：`world-*` 文件名命中 0。

### 4.3 夹带/隐私与口径一致性

| 检查 | 结论 |
|---|---|
| 用户数据/密钥夹带 | 无 `accs.db` / `*.cookie` / `.env` / token 实体文件（仅源码文件名 `qbt-credential.js` 等） |
| `package.json` 版本 | 包内 = worktree = **0.1.4**（未升版本） |
| `NOTICE.md` | 包内与 worktree **逐字节一致**，含 TorrServer GPL-3.0 条目 |
| `torrserver-dist.json` | 包内与 worktree **SHA256 一致**（`9aa12676…`），exe 哈希 = 其基准 |
| `extraResources` 生效配置 | `dist/builder-debug.yml` 已刷新，含 `_up_/media`、`licenses/media`、`_up_/resources/torrserver`、`licenses/torrserver` 四条 |
| 生产依赖 | `resources/app/node_modules` 26,229,363 B，与基线复算一致（无额外膨胀） |

## 5. 遗留与风险

- **P2｜发布包不可字节复现**：同一提交 `3478e8a` 用同一配方在本次环境重跑得 248,540,583 B，与已发布 242,557,123 B 差 +5.706 MiB。判据不足以断言哪一方代表「正确发版内容」；发版前应固定 `node_modules`（lockfile + 依赖快照）与 bundle 生成口径，并把安装包 SHA256 与包内清单一并留档。
- **P2｜5 个「索引已引用但未跟踪」脚本**：`public/index.html` 的 `SFV_SCRIPTS` 引用 `video/{anilist-calendar,calendar-store,calendar-enrich,anime-index,bangumi-mirror}.js`，五者在 HEAD 与 `3478e8a` 均**未被 git 跟踪**（`git log --all` 无记录），仅存于共享工作区。缺失时 `npm run bundle` 直接失败（`SFV_SCRIPTS 引用的文件不存在`），故本批按六期 B8 既有口径把它们补进 worktree 后构建。**这不是「他会话 WIP」，而是提交树自身缺口**：应由维护者把这 5 个文件补提交（或从 `index.html` 移除引用），否则任何干净检出都无法构建。
- **P3｜许可文本行尾**：见 §4.1；如需包内与 HEAD blob 完全一致，可在 `extraResources` 前做 LF 归一或设置 `core.autocrlf=false` 的构建机。
- **P3｜未独立解包安装包内 `app-64.7z`**：本环境无 7z；已用 electron-builder 同源载荷 `win-unpacked` 取证。若需更强证据，可在有 7-Zip 的机器上对 `Setup.exe` 内嵌 `app-64.7z` 复算（六期 §9 方法）。
- **不在本批**：签名/SmartScreen/杀软、GUI 安装向导、公网 swarm 真机项、升级 `latest.yml`/`publish` 均不做；版本号不动、不 push、不发 Release。

## 6. 发布步骤清单（供后续批准时执行，本批未做）

1. 固定构建环境：`git worktree add --detach <dir> <发布提交>`；`npm ci`（或锁定 `node_modules` 快照）+ 投放 `_up_`；`core.autocrlf=false`（如需许可文本与 HEAD 一致）。
2. 补齐/决策 `SFV_SCRIPTS` 的 5 个未跟踪脚本（补提交或移除引用），确保干净检出可 `npm run bundle`。
3. `npm run build:win`，记录耗时、exit code。
4. 对 `dist/Stellaflix-<ver>-Setup.exe` 记 SHA256；用 7z 只读解包内嵌 `app-64.7z`，逐项复算 `resources/resources/{torrserver,media,licenses}`。
5. 核对包内无世界 vendor/模型、geojson、`_archive`、用户数据/密钥；NOTICE/package.json/`*-dist.json` 口径一致。
6. 决定版本号与是否发 Release；发版需主人单独授权（本批禁项）。

## 7. 红线遵从

未 push、未发 GitHub Release、未改 `package.json` 版本号；未使用 `-A/-u/.`、stash/reset/push；文档与计划改为显式路径提交（中文提交信息）；未再开子代理。
