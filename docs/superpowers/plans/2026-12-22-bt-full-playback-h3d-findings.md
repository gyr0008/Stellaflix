# H3-D 自动换源自愈 · 实测与遗留清单

- 对应计划：`docs/superpowers/plans/2026-12-22-bt-full-playback-plan.md` §3-H3-D / §4-D。
- 上游：H0（片单与死种口径）、H1（完整播放实测）、H2（长时/弱网）、H3-C（预热启用）。
- 开工基线：HEAD=`f21963f`（H3-C 已收口）。
- 本批唯一产品代码改动：`public/video/torrent-playback.js`（+295/−5，全部在 H3-D 相关块与两处调用点）；新增 `tests/h3d-auto-switch.test.js`；本文档。未改 `ipc-video.js`/`preload-video.js`/其它文件。

## 0. 评审返修（H3-D-R1，2026-12-26）

初版（`ea2ea8f`）经正确性/范围双评：正确性侧 P1×1、范围侧无 P1（P2×1）。以下为返修补齐后的口径；与初版冲突处以本节为准。

- **P1 停滞判据类别错位（已改行为）**：原 `evaluateStallTick` 仅凭「下载无进展」判停滞，把缓存淘汰/正常播放中的下载平台期误当播放停滞。H2 保留采样可直接复算误触发：`phaseFf` 约 62s `dlRate=0`（loadedSize 74.25MB→67.04MB，系缓存淘汰）而播放推进到片尾（`eof=true`、`coveredRatio=0.9888`）；`phase1` 约 31s progress 恒定（83,427,191B）亦播放正常（time-pos 2.67→302.04），同期日志 `stalls=0`。现改为**双条件**：下载无进展 **且** 播放位置（time-pos）未推进，两侧各自连续 `stallWindowMs` 静默才触发；新增 vm 用例 M1（H2 采样形态）钉桩。
- **seek/倍速抑制窗**：相邻采样位置跳跃 >5s 判为 seek/拖拽/高速倍速；跳转不计入「播放推进」，并设 **8s** 抑制窗（H2 seek 恢复实测 1.2–2.83s），抑制窗内即使双窗已满也不触发。
- **默认开关改为关**：`readAutoSwitchToggle` 缺省 `false`（仅 `'1'/'true'` 开）。理由：正面标定缺失期间，误触发代价（多候选池中途切源并经 C3 删除当前任务、丢播放位置；单候选池 no-next → autoFallbackToQbt → 自动开始 qBt 完整下载并 `api.close()` 中断播放）大于收益。重新开启前的标定计划见 §6-6。
- **P2 退避期旧 tick 覆盖状态行**：`startPolling` 快照记录 `autoGen` 代次；自动换源决策（`startAutoSwitch`/`abortAutoSwitch`）自增后，代次不符的旧 tick（含异步回执）整体失效，不再把「正在自动换源 (n/m)…」改回旧候选文案。用例 B3。
- **P2 文案口径**：「次数耗尽后不再展示换源重试钮」仅在**候选池耗尽**时成立；若仍有未试候选，fail 面板保留手动「换源重试」（E1/E2 分侧钉桩）。
- **P2 流量披露补全**：见 §3.1。
- **P2 模块头注释归因**：初版所写「最长单次非前进 2.83s」实为 H2 `tail_minus30` 的 seek 恢复耗时，非停滞指标；已改为引用正确指标（全程 0 次 >3s 停顿）。

## 1. 结论

「卡住/停滞/命中失败码 → 按候选池自动换源重试」已实现并在隔离 QA 下四场景全 PASS：

- **触发**：错误码子集 `['STREAM_METADATA_TIMEOUT','STREAM_STALLED']`（FALLBACK 码同源子集）；停滞为渲染层**双条件观测**（下载无进展 **且** 播放位置未推进，各连续 30s；seek/倍速后 8s 抑制窗）。**开关默认关**（评审 P1，见 §0 与 §6-6）。
- **次数保守可配**：开启时默认 `maxAttempts=2`（首轮失败后再自动换 ≤2 条，共 ≤3 条源），localStorage 可调、有界归一。
- **退避**：`base×2^n` 夹上限，默认 2s→4s→…≤10s。
- **失败文案**：`自动换源 n 次后仍失败：<中文原因>`；**自动重试不再发生；若仍有未试候选，保留手动「换源重试」**——仅在候选池耗尽时才不再出现该钮（初版口径已更正，见 §0）。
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

子集刻意只收「按种子而异」的健康类码；内核性/全局性码（`STREAM_NOT_AVAILABLE`/`STREAM_DISABLED`/`STREAM_UNSUPPORTED_V2`/`STREAM_NOT_FRIENDLY`/`TORRSERVER_*`）排除——多文件灰度模式对整个候选池结论一致，属全局策略而非种子健康问题，避免徒耗用户时间（代码注释同步，见 §6-8）。

### 2.2 阈值依据（不拍脑袋）

- **停滞窗 30s（双条件）**：内核 stall 看门狗为 90s（`desktop/ipc-video.js`），必须严格小于它；H1 实测冷启分布 9.6–20.0s（BBB 14.3 / ToS 12.3 / Cosmos 20.0 / Sintel 16.5），H3-C 最慢成功样本 31.7s 但**期间下载在推进**（不计停滞），H2 长时相位 0 次 >3s 停顿。现行判据要求**下载侧**连续 30s 无 progress/dlRate 进展、**且播放侧** time-pos 连续 30s 未推进；任一侧在窗内有进展即不触发。H2 保留采样给出的反例是播放侧证据的必要来源：`phaseFf` 约 62s `dlRate=0` 而 time-pos 303.04→878.08（eof），`phase1` 约 31s progress 恒定为 83,427,191B 而 time-pos 2.67→302.04——只看下载必然误触发。
- **seek/倍速抑制窗 8s**：相邻采样位置跳跃 >5s 视为 seek/拖拽/高速倍速；跳转本身不计入「播放推进」，并设 8s 抑制窗。依据：H2 seek 恢复实测 ±60s/回片头 1.21–1.22s、跨远端大跳 tail_minus30 2.83s，8s（H2 的 8s 量级）留足余量且远小于 30s 停滞窗；2s 轮询下正常 1x 步长约 2s，5s 阈不会把高速倍速误记为进展。
- **默认关（评审 P1）**：开关缺省 false，标定完成前不默认启用；理由与重新开启计划见 §0/§6-6。
- **武装条件**：仅在见过活动（进度或下行字节 >0）后开始计时；元数据/首片前的静默属正常冷启预算，一律不误伤（recover 实测死种 34.2s 静默期未触发 renderer stall，触发来自错误码路径，与此设计一致）。播放侧同理：首个有效 time-pos 样本才武装，缺失样本期间永不触发（宁可不换，也不凭下载单侧信号误伤）。
- **终态不判**：`finished/cached/completed` 直接 done；每条停滞只触发一次（fired），防抖动连环换源。
- **默认 maxAttempts=2**：保守起步；实测 exhaust 场景 3 条不可达源耗时 100s 量级，2 次自动重试的额外等待可接受。
- **退避**：2s 起、×2、夹 10s；`maxAttempts=0` 视同关闭。

### 2.3 配置面

- 开关键 `stellaflix-sfv-auto-switch-v1`（**缺省关**；仅 `'1'/'true'` 开——评审 P1，见 §0/§6-6）。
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

任务硬约束为「本批新增下行 ≤30MiB」。**最终轮**（记录器修正后）通过矩阵的新增观察峰值合计 **4,096,000 B = 4.10MB**（recover 770,048 + clean 3,325,952；interrupt/exhaust 均为 0），可由 `h3d-matrix-result.json` 逐项复算。另有三点如实补披露：

- 「第一轮 66–74MB」来自**记录器重构前的探索轮**（已中止弃用）：当时无独立字节数值留档，系按「缓冲百分比 × 文件大小」的当时代理人估算（BBB 276MB 量级、约 27%/24%），不作为计量证据。
- **次轮（记录器修正前）下行未计量**：`h3d-matrix.log` 前半段各场景 `kernelBytesPeak=0/undefined`、`totalKernelBytesObserved=0`（记录器缺陷所致），该轮下行未单独披露、也无法回溯，此处补披露。
- **峰值采样口径**：worker 约每 2.5s 采样一次内核字节，对瞬时字节峰值略有低估，故 4.10MB 为采样口径下的下限。

后续复测应按 worker 的 `H3D_BYTE_CAP_MB` 峰值上限执行。

### 3.2 记录口径修正（工具侧）

- 渲染层 `stream.addMagnet` 是 contextBridge 只读代理，直接改属性无效（H3-C 同款记录器实测 0 条）；本批改为在 worker 内包一层主进程 `ipcMain.handle('stellaflix-video:stream-add')`，记录权威 add 序列（含成败/错误码/btih）。`rendererAddLog` 仍并入作诊断。
- `kernel.client.list()` 为异步（返回 `{ok,data}`）；首轮按同步数组读取导致 `sumLoaded` 恒 0，已修正。

## 4. 测试与回归

- 新增 `tests/h3d-auto-switch.test.js`：返修后 **25/25 PASS**。覆盖：限额归一边界、开关缺省**关**/显式开/关闭/非法 JSON、退避序列（含 base=0）、错误码子集、错误码触发自动换源、非子集仍转 qBt、缺省关与显式关、次数耗尽文案（未耗尽保留手动换源 / 池耗尽不再出现）、退避调度、退避中旧 tick 不覆盖状态行、关闭与新起播作废调度、停滞纯函数双条件边界（任一侧推进/两侧静默/无播放样本/seek 抑制窗/涓流/终态/只触发一次）、停滞触发后 C3 删除、10 分钟持续涓流不误触发、H2 采样形态（零下载+播放推进）不误触发、eof 不含自动换源、文案归一。
- 关联组回归（`b5-torrent-playback`/`huilian-*`/`c3-global-player`/`stream-kernel-b5`）：**115/115 PASS**。
- 全量 `npm test`：见 §4.1（返修收尾实测）。

### 4.1 全量回归（返修收尾）

- **`npm test`（逐文件串行，权威口径）：382/384 文件 PASS，失败 2**——`bundle-modules.test.js`、`platform-login-removal.test.js` 的 modulePaths 计数断言（135 vs 134），系并发「风格探测批」未提交 WIP 所致，与本批无关；与初版基线（381/383，同样这 2 处失败）相比净增 1 个通过文件（本批新增用例文件）。
- **聚合口径 `node --test tests/*.test.js`：3480 tests / 3472 pass / 4 fail**。4 处失败中 2 处即上述计数断言；另 2 处为 `drpy-sidecar.test.js`、`platform-playlist-import.test.js` 的文件级报错，二者**单独运行均 PASS**（单进程全量并跑时资源/端口相互干扰的环境性失败），不计入产品缺陷。
- **本批用例文件：25/25 PASS**；关联组 115/115 PASS。
- 说明：为使 `video-bundle-scripts.test.js` ⑥（产物与源码逐字节一致）通过，返修补交前重建了 gitignored 产物 `public/video/bundles/*`；该目录不入库、不带入提交。

## 5. BLOCKED / 未决

- 无阻断项。最终轮四场景（recover/exhaust/interrupt/clean）均 PASS；返修不涉及真机重跑，产品行为改动均有 vm 钉桩。

## 6. 遗留清单（交接下批）

1. **设置面板未接线**：自动换源开关/限额目前仅 localStorage（键名见 §2.3），无 UI；设置页若接线需复用 `readAutoSwitchToggle/readAutoSwitchLimits`。
2. **`huilian-player-bar` 的 `'stalled'` 事件未接管**：本批用渲染层自研观测（不改 player bar）实现停滞判定；若后续 bar 事件上线，应接管同一 `AUTO_SWITCH_ERROR_CODES` 子集并撤自研计时（避免双触发）。
3. **慢速涓流边界**：双条件下若内核持续有极小 `dlRate>0` 而播放器冻结，下载侧「有速率即重置计时」仍会推迟换源；该残余由内核 90s 看门狗面板承接，登记为已知边界。
4. **首帧/缓冲受环境影响**：H1 记录的首跑 PLAY_TIMEOUT 同签名停顿仍偶发（本批 recover 首轮亦现缓冲不出画）；本批二轮已证挂载后 1ms 出首帧。真机/灰度机复测仍需覆盖「慢 swarm + mpv cache-pause」组合。
5. **QA 副本扩散**：`_scratch/h-series/runs/h3d-*` 已累积多份 userdata 副本，按批次清理规范应在收尾时清（本轮保留供复核）。
6. **重新开启自动换源的前置标定（默认关的原因）**：需补一轮「弱限速长跑 + 假死 swarm」正面标定：① 弱限速（`DownloadRateLimit` 生效）下长时间播放，确认不误触发；② 构造假死 swarm（能拿 metadata、随后 0 下行且 mpv time-pos 冻结），确认窗内触发并换源成功；③ 标定通过后改 `readAutoSwitchToggle` 缺省并同步设置面板。当前 30s/8s 阈值取自 H1/H2 数据与 seek 恢复实测，尚缺这两项正面证据。
7. **同码不同表面（观察项）**：`huilian-player-bar` 自有回落面（`resolveStart` 命中 `STREAM_FALLBACK_ERRORS` 直接展示手动「转完整下载」，不经自动换源）与 `torrent-playback` 的自动链并存，同一错误码在不同表面可能给出不同动作；后续接线设置开关时需统一两处口径或明确分工。
8. **排除清单已补列**：`AUTO_SWITCH_ERROR_CODES` 的排除清单（代码注释 + 本文 §2.1）补入 `STREAM_NOT_FRIENDLY`——多文件灰度模式对整个候选池一致，属全局策略。
9. **QA 工作树口径（观察项）**：本轮 QA 跑在共享脏工作树上——`desktop/*` 有并发会话未提交 WIP，`public/video/bundles/*`（gitignored）构建时间晚于部分源文件；故真机 QA 结论只代表该时刻工作树，不代表任何单一提交。返修本身为纯 vm 用例，不受此影响。

## 7. 提交

- 本批交付物：`public/video/torrent-playback.js`、`tests/h3d-auto-switch.test.js`、本文档。
- 提交方式：显式路径、接在 `ea2ea8f`（初版）之上；禁止 amend/push/stash/reset；并发 WIP 一律不带走。因红线禁 amend，返修提交号不在此自引用，由调度侧登记于计划进度。
