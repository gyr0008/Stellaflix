# 视频功能深度改革 · 二期收口计划（Phase 2 Wrap-up）

- 日期：2026-12-07
- 调度模式：沿用长城式——Batch 独立对话执行；每批最后双子代理 reviewer（正确性/回归 + 范围/安全）；P1/P2 返修闭环；逐 hunk 显式路径提交；保留并发 WIP；全量测试只增不减。
- 上游：一期联合计划 `docs/superpowers/plans/2026-12-06-video-reform-joint-plan.md`（A1–A6 / B1–B5 全部完成）、两份 spike spec。

## 已定决策

- 授权源（emby/jellyfin/alist/aliyun/webdv 接线）**继续 defer**，本期不做；A6 已预留 `proto:*` 形态。
- 公网 swarm 真机复测若仍受环境出口限制 → 如实 BLOCKED 登记（同一期口径）。
- 本期只做「收尾、接线、资产投放配置与验收」，不新增功能面。

## Batch 序列

### C 线（小修收口）

| Batch | 内容 | 状态 |
|---|---|---|
| C1 | 遗留小修：`mpv-overlay-destroy` catch 分支 err.message 归一（同类 set-bounds）；stream-kernel add/元数据预算 `metadataTimeoutMs` 默认提升到 ≥30s（对齐 B5 建议）；`forget(deleteFiles=false)` 保留文件的 LRU 计数口径修正；补对应单测 | ⬜ 下一批 |

### A 线（接线）

| Batch | 内容 | 状态 |
|---|---|---|
| A7 | 源注册表优先级注入：`detail-source.collectSourceUnits` 单元顺序按 registry.list() 的 priority 排序；候选复合排序键纳入优先级权重（无新字段时必须退化为旧行为，保留既有夹具） | ⬜ 下一批 |

### B 线（资产投放与验收）

| Batch | 内容 | 状态 |
|---|---|---|
| B6 | 资产投放配置：mpv.exe/d3dcompiler_43.dll/ffmpeg/ffprobe 的 extraResources 与校验清单（复用 B4 build-rqbit-dist 模式，产出 `media-dist.json` 生成脚本 + `_up_` 投放说明 + NOTICE/README 最小更新）；真实二进制不入库，由发版流程按官方来源投放；缺文件时固定码失败关闭 | ✅ 已完成（f42d973 + 评审返修） |
| B7 | 真机/安装态起播验收：资产就位后执行首帧/连播/seek/overlay 销毁时序签字；环境缺资产或 P2P 出口受限则逐项 BLOCKED 登记（附证据与承接建议）；发现小缺陷可直接修并补测 | ✅ 已完成（`a06c500`；逐项签字见「B7 验收记录」） |

## 全局红线（同一期）

- Git：只显式路径暂存本批文件；禁止 `-A/-u/.`、stash、reset、push；保留并发会话 WIP。
- 测试：每批提交前跑 `node tests/run-all.js` 全量；新用例随批提交；基线随批次递增（当前 **396/396**，共享工作区口径，B7 验收时点 2026-12-07）。
- 合规：不新增导航/搜索/站点入口；探测仅展示；BT 仅本机播放消费；凭据/URL/绝对路径不外泄。
- Review：每批一次双子代理，P1/P2 必须返修闭环后才算完成。

## 进度记录

| Batch | 状态 | 提交 | 备注 |
|---|---|---|---|
| C1 | 已完成 | `edbb088` + `c6da88a` | 遗留小修：mpv-overlay-destroy catch 归一；stream-kernel add/元数据预算 ≥30s；forget 保留文件 |
| A7 | 已完成 | `e093b60` | 源注册表优先级注入 detail-source 候选排序 |
| B6 | 已完成（含评审返修） | `f42d973` + `10962d7` | 媒体资产投放配置/清单/文档/测试；全量 396/396 |
| B7 | 已完成（含评审返修） | `a06c500` + `0bc329e` + 返修提交（见下） | 项 1 资产解析 PASS；项 2 主进程级最小起播 PASS（完整 Electron QA 通道环境 BLOCKED）；项 3 公网 swarm 数据面 BLOCKED；项 4 overlay 时序待真机；顺手修复 probeFast 路径透传与 inflight key |

## B7 验收记录（2026-12-07，资产就位起播验收）

- 环境：Windows x64、Node v24.18.0。被测资产为 B6 投放的 `_up_/media/{ffmpeg,ffprobe,mpv}.exe + d3dcompiler_43.dll`（验收前已按 `desktop/quality/media-dist.json` 逐文件 SHA256 复核通过）；BT 内核 rqbit.exe v9.1.0 取自 `_scratch/poc-b/bin/`（不入库）。
- 验收脚本全部位于 `_scratch/b7-verify/`（`_scratch/` 已被 .gitignore 忽略，不进仓库）：`assets3.js`（项 1）、`playback.js`（项 2）、`swarm-public.js`（项 3）；同目录 `<脚本名>.log` 为 stdout 留档（仅证据，不入库）。
- 口径沿用 B5：凡依赖完整 Electron 会话或公网 P2P 数据面的条目，环境缺项一律如实记 BLOCKED 并给取证，不伪造数据。

### 逐项签字表

| # | 验收项 | 结论 | 关键证据（摘要） |
|---|---|---|---|
| 1 | 资产解析：`_up_/media` 与新 resourcesPath 候选命中真实 ffprobe/mpv；实跑探测；缺失固定码 | **PASS** | 暂存与「仅安装态」两种场景下 `video-config.resolveFfprobePath` / `mpv-controller.resolveMpvAssets` / `media-dist` 三处均命中真实二进制且 `missing=[]`；`ffprobe -version` 9.1 实测；本地样本与 http(s) 直链探测成功；缺失/篡改分别回 `FFPROBE_NOT_FOUND` / `MEDIA_ASSET_NOT_FOUND` / `MEDIA_CHECKSUM_MISMATCH` |
| 2 | 起播链路：kernel start→add→streamUrl→首帧 | **PASS**（退化为「主进程级最小起播」；完整 Electron QA 通道环境 BLOCKED） | `createStreamKernel` 真实拉起 rqbit（本地 swarm），`addMagnet` 9~15ms 拿到 metadata，Range `bytes=0-4095` 返回 206/4096B，`mpv.exe` 经 IPC 实测首帧 320×180、时长 12.008s，seek 6s 落到 6.407s |
| 3 | 公网 swarm 复测 | **BLOCKED**（数据面；metadata 面部分恢复） | UDP DHT `dht.transmissionbt.com:6881` timeout；公网 magnet `addMagnet` 17.308s 取得 metadata（files=1），但 `seen/liveTcp=0`，Range 请求超时未返回 |
| 4 | overlay 销毁时序 / seek / 连播 | **BLOCKED（环境）→待真机清单**（本环境无法完整签字） | 真机 Electron QA 通道未跑通（见项 2）；mpv 层 seek 已抽测通过，±60s 与连播依赖完整 Electron 会话与渲染层代次 |

### 项 1 资产解析（PASS）

方法：`_scratch/b7-verify/assets3.js`。为区分「开发暂存」与「仅安装态」，用 `desktop/` + `package.json` 的真实拷贝（`app-copy/`，工程内无 `_up_/media`）叠加伪装的 `process.resourcesPath=<install>/resources`（extraResources 把 `_up_/media` 复制到 `resources/media`），分别调用仓库模块与副本模块。

- 场景 A（开发暂存）：`resolveFfprobePath` → `_up_/media/ffprobe.exe`；`resolveMpvAssets` → `mpv.exe`/`ffmpeg.exe`/`ffprobe.exe` 全命中、`missing=[]`；`media-dist` 对 mpv.exe `verify=true` `verified=true`（size=124523008，sha256 `26a3caad…`）。
- 场景 B（仅安装态，副本工程无 `_up_/media`）：三处解析均命中 `<resourcesPath>/resources/media/*`，`dll=d3dcompiler_43.dll`，`missing=[]`；`media-dist verify(mpv)` `verified=true`。
- 场景 C（失败关闭）：无候选 → `FFPROBE_NOT_FOUND`（候选列表完整回传）、`MEDIA_ASSET_NOT_FOUND`；把 `ffprobe.exe` 末字节篡改后 `verify=true` → `MEDIA_CHECKSUM_MISMATCH`、`verified=false`（不改用后续候选）。
- 场景 D（实跑）：`ffprobe.exe -version` 输出 `ffprobe version 9.1-essentials_build-www.gyan.dev`；`probe-service.probe()` 对本地样本 `_scratch/folia-0802-build/.../clip-a.webm` 在暂存与仅安装态两种配置下均成功（320×180、vp8、111071bps、12.008s），二次探测走缓存 `source=cache`；http(s) 直链 `https://www.w3schools.com/html/mov_bbb.mp4` 探测成功（320×176、h264、300570bps、10.027s）。

**顺手修复（本批）**：`desktop/ffprobe.js` 的 `probeFast` 原实现只透传 `timeoutMs/-probesize/-analyzeduration`，把调用方传入的 `opts.ffprobePath` 丢弃——`probe-service` 特意解析出的暂存/安装态路径因此失效，退回 `_config.mpv.ffprobePath` 或裸名 `ffprobe`，PATH 无该命令时 spawn ENOENT 被误报成 `FFPROBE_NOT_FOUND`（本批项 1 实跑复现）。修复为透传 `ffprobePath`（3 行），并补回归测 `tests/quality-probe-service.test.js`「B7：probeFast 透传 ffprobePath」锁死契约。

### 项 2 起播链路（PASS，主进程级最小起播）

- 优先尝试既有真机 QA 通道：`node_modules/electron/dist/electron.exe scripts/electron-real-app-forensics-v4.js`（分别以 `NO_SINGLE_INSTANCE=1` 与 `STELLAFLIX_NO_SINGLE_INSTANCE=1` 启动，附加 `--no-sandbox`）。三次均**立即退出码 0、stdout 为空**，`outputs/real-app-forensics-v4/report.json` 时间戳未刷新（停留 14:01），完整 Electron 会话在本环境不可复现 → 该项记 BLOCKED（环境），按预案退化。
- 退化路径（`playback.js`，真实内核 + 真实 mpv）：本地 swarm = 最小 HTTP tracker（`127.0.0.1:34530`，POC-B 同款）+ seeder rqbit 实例（`--watch-folder` 载入 `clip.torrent`，数据文件就位后 `finished=true`、100%）+ 由真实 `clip-a.webm` 生成的单文件种子（btih `55c15e1e…b546`）。
- 实测链路：`createStreamKernel.start` → `health ok`；`client.addMagnet` 9~15ms 返回 taskId 且 metadata 就绪（`name=clip-a.webm files=1`）；`GET /torrents/0/stream/0` + `Range: bytes=0-4095` → `206`、`Content-Range: bytes 0-4095/166719`、4096B；`mpv.exe --input-ipc-server + --vo=null` 加载 streamUrl，IPC 轮询 `video-params/duration` 得到 **320×180 / 12.008s（首帧可放）**；再 `seek 6 absolute` → `time-pos=6.407`（≤2s 容差内）。含密 streamUrl 仅内存使用，日志只留 `redactedStreamUrl`。
- 说明：该路径验证的是「内核→Range→mpv 解码」能力面；`mpv-controller` 的 `--wid` overlay 嵌入与 `huilian-player-bar` 代次仍属项 4 真机范畴。

### 项 3 公网 swarm 复测（BLOCKED，数据面）

- 对象：Ubuntu 24.04.5.1 官方 magnet（btih `43519d14…49fa`，单文件 6.25GB，https tracker）。
- `addMagnet` 放宽至 45s 后 **ok=true，17.308s**（C1 把 add/元数据预算抬到 ≥30s 后不再贴近默认超时），metadata `files=1`——tracker HTTPS 元数据面可用。
- 但随后 `stats` 为 `initializing`、`progressBytes=2889875456`（约 2.69 GiB / 总量 ~46%，`finished=false`）、`peers.seen=0/liveTcp=0`；对 stream 端点发 `Range: bytes=0-4095` 25s 超时未返回。UDP DHT `dht.transmissionbt.com:6881` 发送后 8s timeout。
- 口径说明：`progressBytes≈46%` 与 `seen=0/liveTcp=0` 并存，系 rqbit 统计/预分配口径（该 torrent 在环境里可能命中过历史下载目录或稀疏预分配），**不能作为数据面可取流的证据**；判定依据以「实际能否取到字节」为准——Range 请求超时、无活跃 peer，故仍判 BLOCKED。后续复测若出现真实 peer 与 Range 206 再升级结论。
- 结论：与 B5 一致——**元数据面部分恢复、数据面仍受环境出口限制**，判据 1–3 无法稳定签字，维持 BLOCKED；未伪造数据。

### 项 4 overlay 销毁时序 / seek / 连播（BLOCKED（环境）→待真机清单）

- overlay 销毁时序依赖 Electron `BrowserWindow` + `--wid` 嵌入与 `mpv-controller._teardownOverlay/destroyPlayer/destroyOverlay` 的真实窗口生命周期；真机 QA 通道本环境未跑通，无法抽样 → 登记待真机。
- seek：mpv 层已对本地流抽测（6s 定位到 6.407s，PASS）；§5.2 的 ±60s 判据需要长内容（如 6.25GB 公网样本），数据面 blocked，一并待真机/固定网络复测。
- 连播（下一集切换/代次守卫）：需渲染层 `huilian-player-bar` 参与，未真机 → 待真机。

### 验证与后续

- 定向验证：`node --test tests/quality-probe-service.test.js` **22/22 通过**（含 B7 新增 2 例：probeFast 路径透传、inflight key 纳入 ffprobePath）。
- 全量 `node tests/run-all.js`：**通过 396 / 总 396，全部通过**（共享工作区口径；本批新增用例已计入，较开工基线净变化来自并发会话用例）。
- 评审返修（无 P1）：项 3 补记 `progressBytes` 与统计口径说明；进度表补登 C1/A7/B6/B7 提交号并把红线基线更新为 396/396；项 4 用词统一为「BLOCKED（环境）→待真机清单」；代码侧把 `ffprobePath` 纳入 inflight 去重 key 并补 1 例回归（22/22）。
- 待真机清单：① 完整 Electron QA 通道（overlay 嵌入/销毁时序、连播代次）；② 固定网络下的公网 swarm Range 矩阵与 ±60s seek；③ 安装态真机确认 `resources/media` 解析（本批以伪装 + 隔离副本等价验证）。

## 已知 defer / 遗留（B6 登记）

- **运行期哈希校验 defer**：`desktop/quality/media-dist.js` 的 `verify=true`（SHA256 轻校验）本批不接入生产路径——ffprobe/ffmpeg/mpv 单文件 100MB+，每次探测/起播都哈希会显著拖慢。分发完整性由 `scripts/build-media-dist.js` 的官方来源 + 独立基准 + fail-close 保证；运行期默认仅存在性解析，缺失沿用既有固定码。是否启用运行期校验留待后续批次评估（已在模块头注释登记）。
- **`resolveMpvAssets` 搜索口径**：并发会话未提交的 mpv 资产自检 WIP（工作区保留，未纳入本批提交）；其落地时需切到 `_up_/media` / `<resourcesPath>/resources/media` 搜索目录，并与 DLL 仅显式配置时校验的口径对齐。
- **随包体积**：约 334 MiB 增量（ffmpeg/ffprobe 各 ~105 MiB、mpv ~119 MiB），B7 验收前需确认安装包预算。
- **P3**：`_up_/media` 的 `fonts.conf`/`mpv.com` 为支持文件，未逐文件纳入 `media-dist.json`（随目录复制，README 已注明）。
