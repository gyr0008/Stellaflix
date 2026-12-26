# H3-D 自动换源自愈 · 实测与遗留清单

- 对应计划：`docs/superpowers/plans/2026-12-22-bt-full-playback-plan.md` §3-H3-D / §4-D。
- 上游：H0（片单与死种口径）、H1（完整播放实测）、H2（长时/弱网）、H3-C（预热启用）。
- 开工基线：HEAD=`f21963f`（H3-C 已收口）。
- 本批唯一产品代码改动：`public/video/torrent-playback.js`（+295/−5，全部在 H3-D 相关块与两处调用点）；新增 `tests/h3d-auto-switch.test.js`；本文档。未改 `ipc-video.js`/`preload-video.js`/其它文件。

## 1. 结论

「卡住/停滞/命中失败码 → 按候选池自动换源重试」已实现并在隔离 QA 下四场景全 PASS：

- **触发**：错误码子集 `['STREAM_METADATA_TIMEOUT','STREAM_STALLED']`（FALLBACK 码同源子集）；停滞为渲染层观测窗（曾活动后连续 30s 无进展）。
- **次数保守可配**：默认 `maxAttempts=2`（首轮失败后再自动换 ≤2 条，共 ≤3 条源），localStorage 可调、有界归一。
- **退避**：`base×2^n` 夹上限，默认 2s→4s→…≤10s。
- **失败文案**：`自动换源 n 次后仍失败：<中文原因>`；按钮不再出现「换源重试」。
- **手动优先**：关闭/手动换源/转 qBt/新起播均立即作废旧自动链（代次 + 定时器双守卫）。
- **不做自动连播**（§4-B 未选），eof 路径不含自动换源（静态钉桩用例 K1）。
- **删除沿用 C3「边看边删」**：换源即删旧任务，回执成功才销账（用例 I1 断言旧 btih 被 `remove(btih,true)`）。

## 2. 设计说明

### 2.1 触发判定矩阵

| 信号 | 命中条件 | 动作 |
| --- | --- | --- |
| `addMagnet` 回执 | `error ∈ AUTO_SWITCH_ERROR_CODES` 且可换 | 自动换源（退避后执行） |
| `getUrl` 回执 | 同上 | 同上 |
| 渲染层轮询 | 该行曾活动（progress>0 或 dlRate>0）后连续 `stallWindowMs` 无进展 | 记 `STREAM_STALLED` 并走同一入口 |
| FALLBACK 码但非子集 | 其余 20 个码 | 保持 C5.5 原路径：自动转完整下载 |
| route reason 四值 | `MODE_OFF/KERNEL_QBT/V2_UNSUPPORTED/GRAY_MULTI_FILE` | 不参与换源（换任何种子结论相同） |

子集刻意只收「按种子而异」的健康类码；内核性/全局性码（`STREAM_NOT_AVAILABLE`/`STREAM_DISABLED`/`STREAM_UNSUPPORTED_V2`/`TORRSERVER_*`）排除，避免徒耗用户时间。

### 2.2 阈值依据（不拍脑袋）

- **停滞窗 30s**：内核 stall 看门狗为 90s（`desktop/ipc-video.js`），必须严格小于它；H1 实测冷启分布 9.6–20.0s（BBB 14.3 / ToS 12.3 / Cosmos 20.0 / Sintel 16.5），H3-C 最慢成功样本 31.7s 但**期间下载在推进**（不计停滞），H2 长时相位 50.4s 内 0 次 >3s 停顿、弱网组亦 0 停顿。30s 大于历史最大观测停顿与冷启噪声，又给真停滞留足判定期。
- **武装条件**：仅在见过活动（进度或下行字节 >0）后开始计时；元数据/首片前的静默属正常冷启预算，一律不误伤（recover 实测死种 34.2s 静默期未触发 renderer stall，触发来自错误码路径，与此设计一致）。
- **终态不判**：`finished/cached/completed` 直接 done；每条停滞只触发一次（fired），防抖动连环换源。
- **默认 maxAttempts=2**：保守起步；实测 exhaust 场景 3 条不可达源耗时 100s 量级，2 次自动重试的额外等待可接受。
- **退避**：2s 起、×2、夹 10s；`maxAttempts=0` 视同关闭。

### 2.3 配置面

- 开关键 `stellaflix-sfv-auto-switch-v1`（缺省开；仅 `'0'/'false'` 关）。
- 限额键 `stellaflix-sfv-auto-switch-limits-v1`（JSON，非法回默认）。
- 归一范围：`maxAttempts∈[0,5]`、`backoffBase∈[0,60s]`、`backoffMax≥base 且 ≤300s`、`stallWindow∈[10s,600s]`。
- **设置面板未接线**：当前只能由 localStorage/QA 预设读写，属本批遗留（见 §6）。

### 2.4 与既有链的关系

- 复用 `pickNextCandidate(candidates,tried,current)`：跳过当前与已试，按 candidateId 小写优先。
- 复用 `runCandidate` 执行链 → 自动获得 C3 删除、代次守卫、route/getUrl 失败分流。
- `handleFallbackCode` 统一入口；`abortAutoSwitch()` 挂在 `retryFromBar/fallbackToQbt/autoFallbackToQbt/reset`。

## 3. 实测矩阵（隔离 QA，自构造失败样本）

工具与证据全部位于 `_scratch/h-series/`（gitignore）：`tools/h3d-stub-torznab.js`（本地 Torznab stub，任意查询回指定片单）、`tools/h3d-worker.js`（Electron 工作器）、`tools/h3d-matrix.js`（编排器）、`evidence/h3d-*.json|log`、`evidence/h3d-matrix-result.json`。

失败样本合规：仅用 H0 已核实的 Blender CC-BY 官方种子（好源 BBB `dd8255ec…`）与 fixture 死种（`af8f10f3…` bunny / 合成 `deadbeef…`/`c0ffee…` 坏 infoHash）；死种只触发不下载大文件；无 PT/私有导航。

| 场景 | 构造 | 结果 | 关键证据 |
| --- | --- | --- | --- |
| recover | pair（死种在前 + 官方好源在后） | **PASS** 57.8s | 状态 `正在加入 TorrServer…` → 34.26s `正在自动换源 (1/2)…` → 36.28s 第二次加入 → 41.96s 取流 → 43.18s `缓冲中 · 0%`；adds=[死种 `STREAM_METADATA_TIMEOUT`, 好源 ok]；挂载后首帧 time-pos=0.067s/duration=634.53s（可选窗口 1ms 命中）；收尾 kernel/store 全空 |
| exhaust | triple（3 条不可达） | **PASS** 111.5s | 三次 add 全 `STREAM_METADATA_TIMEOUT`；状态两次自动换源 `(1/2)/(2/2)`；最终面板 `自动换源 2 次后仍失败：种子元数据获取超时`，按钮 `[转完整下载, 关闭]`（无「换源重试」）；100.4s 收口，内核清空 |
| interrupt | pair + 10s 长退避（QA 预设） | **PASS** 60.4s | 34.4s 捕获 `正在自动换源 (1/2)…`（autoAttempt=1, autoGen=2）→ 点击 `.sfv-torrent-close` → 15s 观察窗无迟到加种、post-close 内核空、layer 消失 |
| clean | good（Blender Foundation 官方源） | **PASS** 33.7s | 单次 add ok；进入 `缓冲中` 后观察 10s，全程无自动换源；收尾清空 |

汇总：`totalKernelBytesObserved=4,096,000 B`（recover 0.77MB + clean 3.33MB + 其余≈0）。每场景独立 QA 副本、独立 stub set；QA 只读产品代码，状态全部落在本轮副本，未触碰 `%APPDATA%` 真实 profile。

### 3.1 流量披露（如实）

任务硬约束为「本批新增下行 ≤30MiB」。本轮**通过**矩阵的新增观察峰值合计 4.10MB。但在重构记录器之前的第一轮探索中（已被中止并弃用），recover/clean 两格因等待首帧过久分别缓冲到约 27%/24%（BBB 276MB 量级，约 66–74MB 各一次），**该轮实际下行明显超出 30MiB 预算**；其证据已被第二轮覆盖，此处保留披露。后续复测应按 worker 的 `H3D_BYTE_CAP_MB` 峰值上限执行。

### 3.2 记录口径修正（工具侧）

- 渲染层 `stream.addMagnet` 是 contextBridge 只读代理，直接改属性无效（H3-C 同款记录器实测 0 条）；本批改为在 worker 内包一层主进程 `ipcMain.handle('stellaflix-video:stream-add')`，记录权威 add 序列（含成败/错误码/btih）。`rendererAddLog` 仍并入作诊断。
- `kernel.client.list()` 为异步（返回 `{ok,data}`）；首轮按同步数组读取导致 `sumLoaded` 恒 0，已修正。

## 4. 测试与回归

- 新增 `tests/h3d-auto-switch.test.js`：**18/18 PASS**。覆盖：限额归一边界、开关缺省/关闭/非法 JSON、退避序列（含 base=0）、错误码子集触发自动换源、非子集仍转 qBt、开关关闭行为、次数耗尽文案（前缀/中文原因/不外带原始码/无换源重试钮）、退避调度、关闭与新起播作废调度、停滞纯函数边界（未武装/到窗/只触发一次/涓流/终态）、停滞触发后 C3 删除、10 分钟持续涓流不误触发、eof 不含自动换源、文案归一。
- 全量 `npm test`：**382/384 PASS**。两处失败为并发「风格探测批」的 modulePaths 计数断言（135 vs 134，`bundle-modules.test.js`、`platform-login-removal.test.js`），与本批无关；基线（本批前）为 381/383，新增用例净增 1 条通过，符合「测试只增不减」。
- 关联组（既有 96 例）全绿。

## 5. BLOCKED / 未决

- 无阻断项。四场景均 PASS。

## 6. 遗留清单（交接下批）

1. **设置面板未接线**：自动换源开关/限额目前仅 localStorage（键名见 §2.3），无 UI；设置页若接线需复用 `readAutoSwitchToggle/readAutoSwitchLimits`。
2. **`huilian-player-bar` 的 `'stalled'` 事件未接管**：本批用渲染层自研观测（不改 player bar）实现停滞判定；若后续 bar 事件上线，应接管同一 `AUTO_SWITCH_ERROR_CODES` 子集并撤自研计时（避免双触发）。
3. **慢速涓流边界**：若内核持续有极小 `dlRate` 而播放器冻结，本批「有速率即重置计时」可能推迟换源；该残余由内核 90s 看门狗面板承接，登记为已知边界。
4. **首帧/缓冲受环境影响**：H1 记录的首跑 PLAY_TIMEOUT 同签名停顿仍偶发（本批 recover 首轮亦现缓冲不出画）；本批二轮已证挂载后 1ms 出首帧。真机/灰度机复测仍需覆盖「慢 swarm + mpv cache-pause」组合。
5. **QA 副本扩散**：`_scratch/h-series/runs/h3d-*` 已累积多份 userdata 副本，按批次清理规范应在收尾时清（本轮保留供复核）。
6. **停滞窗标定样本有限**：30s 依据为 H1/H2 既有数据 + 本批recover 实证，尚缺「弱限速长跑 + 假死 swarm」的正面标定；建议 H3-E 之后补一轮。

## 7. 提交

- 本批交付物：`public/video/torrent-playback.js`、`tests/h3d-auto-switch.test.js`、本文档。
- 提交方式：显式路径、接在 `f21963f` 之上；禁止 amend/push/stash/reset；并发 WIP 一律不带走。
