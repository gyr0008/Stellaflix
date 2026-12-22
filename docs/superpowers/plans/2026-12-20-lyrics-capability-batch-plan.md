# 歌词能力补齐 —— 分批实施计划（2026-12-20）

来源：2026-12-20 歌词系统审查（对应「歌词界面」「歌词获取顺序（内嵌>SPL>LRC）」「悬浮窗状态栏歌词」三个候选功能）。

目标：在不改动现有播放行为的前提下，补齐「旁挂/内嵌多格式时间轴解析」「可配置的歌词获取顺序」「桌面悬浮窗逐字」「Windows 任务栏歌词」，并把分散的歌词设置收敛到统一入口。

## Global Constraints

- **Git**：只暂存本 Batch 明确列出的文件路径（`git add <path>`）；含他人 WIP 的文件必须逐 hunk 精确暂存（`git hash-object -w` + `git update-index --cacheinfo` 或 `git add -p` 后确认），禁止 `git add -A`/`./`、禁止 `stash`/`reset`/`push`/改写历史；提交信息中文、简明。
- **当前含 WIP 的相关文件**（禁止整文件带走）：`desktop/main.js`、`package.json`、`public/index.html`、`public/js/modules/00-state/00-core-stores.js`、`public/js/modules/04-shelf/13-local-library-engine.js`。
- **边界**：严格按各 Batch 的 Files 列表施工，不提前做后续 Batch，不做计划外重构、不扩范围、不加 emoji；注释与用户可见文案用中文。
- **防御性**：异步回调必须有失效守卫（代次/序号模式）；新增 IPC 一律 `{ok:true,data}` / `{ok:false,error}` 形状；vm 沙盒优先覆盖，无法单测的真机项如实标注「待真机验证」。
- **测试**：每批结束跑相关用例，并跑全量 `node tests/run-all.js`；不得引入新的失败。基线以本计划执行时的实测输出为准（开工时在后台运行中）。
- **提交粒度**：每批恰好一个内容提交（文档/收口批除外），提交前自查两轮（实现者自检 + 调度侧 reviewer 双子代理）。
- 三处候选功能与批次对应：①歌词界面＝B2 的设置收敛；②获取顺序＝B1+B2；③悬浮窗状态栏＝B3+B4。

---

## Batch B1：旁挂/内嵌多格式时间轴解析

**目标**：旁挂歌词不再「非 LRC 即纯文本」。支持 SRT、ASS/SSA、WebVTT、TTML、增强型 LRC（`<mm:ss.xx>` 逐字）、wordtime LRC；LRC `[offset:]` 元数据生效；KRC/QRC 解密结果交给逐字/增强 LRC 解析器而非裸文本。

**依据（file:line）**

- 旁挂发现清单含 `lrc|txt|srt|vtt|ass|ssa|yrc|krc|qrc|ttml` 且已有格式优先级：`public/js/modules/04-shelf/11-local-track-map.js:18-20`；但读取链只解密 KRC/QRC 后交给 `parseLyricText`（仅 LRC 时间轴）。
- 内嵌提取与解密器集中在 `public/js/modules/04-shelf/10-local-tag-parser.js`（ID3v2 `:1725/:1752`、FLAC `:2998`、OGG `:2234`、WAV `:2440`、APE `:2738`、DSF `:2827`、KRC `:46-70`、QRC `:354-433`）。
- 在线解析层时间轴/逐字参考：`public/js/modules/06-lyrics/00-lyrics-fetch-parse.js:521-799`（LRC / yrc / lxlyric / 翻译合并），统一行模型向其对齐。
- 调度入口：`extractEmbeddedLyricsText()` `10-local-tag-parser.js:3204-3224`；M4A/AAC 无分支（本批只登记，不实现）。

**Files**

- `public/js/modules/04-shelf/10-local-tag-parser.js`
- `public/js/modules/04-shelf/11-local-track-map.js`
- `public/js/modules/04-shelf/13-local-library-engine.js`（仅在需接线时；该文件含 WIP，必须逐 hunk 暂存）
- `tests/local-sidecar-multiformat.test.js`（新增）

**完成标准**

- 新增 `parseSrtText/parseAssText/parseVttText/parseTtmlText/parseEnhancedLrcText`，并以统一入口 `parseSidecarLyricText(text, ext)` 分发；输出与既有歌词行模型一致（行级 `start/text`，逐字字段可选）。
- LRC `[offset:]` 解析并在行时间上生效；`[ti/ar/al]` 元数据不污染行。
- KRC/QRC 解密产物走增强 LRC/逐字解析；原「退化为纯文本」路径移除。
- 测试覆盖：每种格式各一正例 + 一坏例（缺时间戳/空文件/编码异常），offset 断言，KRC/QRC 各一例。
- 全量 `npm test` 通过；只提交本批文件。

**特殊要求**：不改 `06-lyrics/00-lyrics-fetch-parse.js`（B2 范围）；不重构既有解析器结构，只增加旁路。

---

## Batch B2：可配置获取顺序 + 歌词设置收敛（含「歌词界面」选项）

**目标**：把隐式取词链改成用户可拖拽排序的显式优先级，并在歌词设置区提供统一入口。

**目标顺序（默认值，可配置）**：内嵌歌词 → 旁挂逐字（qrc/krc/yrc/eslrc/wordtime.lrc）→ 旁挂 LRC → 在线逐字（yrc/lxlyric）→ 在线 LRC → 聚合搜索补齐。每曲覆盖（`preferredLyricSourceForSong` 语义）保持最高优先。

**「歌词界面」选项**：新增 `lyricInterfaceMode` ∈ `both | stage | desktop`（默认沿用现状语义，等价于两个既有开关都为开），与 `fx.particleLyrics`、`fx.desktopLyrics` 双向同步，避免新增第三套语义。

**依据（file:line）**

- 前端唯一取词链与三级重试：`06-lyrics/00-lyrics-fetch-parse.js:425-480`；响应归一 `parseLyricResponseToOriginalState` `:351-382`；内嵌合并 `mergeInlineLyricResponseForSong` `:326-335`；跨源借用 `lx-source-host.js:1411-1456`；聚合搜索 `:130,154-181`。
- 设置持久化：`public/js/modules/02-visual/04-visual-settings-persistence.js:730-762`（`stellaflix-lyric-layout-v1`，schema `desktop-lyrics-v3`）；key 注册在 `public/js/modules/00-state/00-core-stores.js:108-114`。
- 设置面板 DOM：`public/index.html:937-1075`（「歌词外观」fold）；桌面浮窗窗口 `desktop/main.js:3103-3145`。

**Files**

- `public/js/modules/06-lyrics/00-lyrics-fetch-parse.js`
- `public/js/modules/06-lyrics/07-fetch-order.js`（新增，默认顺序 + 迁移/读取）
- `public/js/modules/00-state/00-core-stores.js`（脏，逐 hunk）
- `public/js/modules/02-visual/04-visual-settings-persistence.js`
- `public/index.html`（脏，仅设置面板区块）
- `tests/lx-lyric-fetch-order.test.js`（新增）

**完成标准**

- 新增 `stellaflix-lyric-fetch-order-v1` 与 `lyricInterfaceMode` 持久化，含旧键迁移（缺省即默认顺序）。
- 取词链按配置顺序短路；每曲覆盖仍优先；无任何可用级时兜底不变。
- 设置面板新增「歌词获取顺序」拖拽排序与「歌词界面」单选；改动即时生效（无需重启）。
- 测试：顺序可配、短路正确、每曲覆盖优先、旧设置迁移幂等。
- 全量测试通过；只提交本批文件（index.html / core-stores 精确暂存）。

---

## Batch B3：桌面悬浮窗逐字歌词

**目标**：桌面浮窗支持逐字/行级高亮，兼容旧单行模式。

**依据（file:line）**

- 浮窗创建：`desktop/main.js:3103-3145`（透明置顶、skipTaskbar）；preload：`desktop/overlay-preload.js`；页面：`public/desktop-lyrics.html`。
- payload 生产者：`public/js/modules/10-shell/04-desktop-overlay-fullscreen.js:1044-1078`，现仅 `text + progress/progressSpan`，无 words。
- 行/逐字模型：`06-lyrics/00-lyrics-fetch-parse.js:521-799`；舞台词逐字渲染参考 `public/js/modules/02-visual/08-lyrics-display-modes.js`。

**Files**

- `public/js/modules/10-shell/04-desktop-overlay-fullscreen.js`
- `desktop/overlay-preload.js`
- `public/desktop-lyrics.html`
- `tests/desktop-lyrics-word-payload.test.js`（新增）

**完成标准**

- payload 增加当前行模型（含逐字数组与起止时间）；无逐字数据时保持单行渲染。
- 逐字进度高亮；窗口尺寸/锁定/点击穿透行为不变。
- 测试覆盖 payload 形状与降级路径；全量测试通过。

---

## Batch B4：Windows 任务栏歌词（吸附窗方案，不做原生模块）

**目标**：任务栏区域显示当前句歌词，作为「状态栏歌词」的桌面落点；macOS/Linux 只登记待办。

**依据**

- 既有基座：桌面浮窗状态 IPC（`overlay-preload.js` / `04-desktop-overlay-fullscreen.js` 的 payload 通道）；托盘 `createOrUpdateTray`（`desktop/main.js` 约 `:2277`）；任务栏显隐脚本 `desktop/desktop-taskbar-runtime.js`。
- 外部先例（只读参考，不复制代码）：SPlayer `windows/taskbar-lyric` 独立窗口 + 原生模块；lx-music-desktop 桌面歌词「在任务栏显示歌词进程」设置。

**Files**

- `desktop/taskbar-lyric-runtime.js`（新增）
- `desktop/main.js`（脏，逐 hunk；仅加窗口创建/销毁/设置开关接线）
- `public/index.html`（设置开关，逐 hunk）
- `tests/taskbar-lyric-runtime.test.js`（新增，vm 假 screen/假 BrowserWindow）

**完成标准**

- 新增透明置顶小窗吸附任务栏（Windows），跟随当前句滚动；可开关、可锁定、随主窗口退出清理。
- 不引入原生构建依赖；不改动现有桌面浮窗语义。
- 测试：位置计算（含多屏/任务栏四边）、销毁幂等、开关默认关闭。
- 真机项（DPI 缩放、全屏游戏遮挡）标注「待真机验证」。

---

## Batch B5：全量回归与文档收口（调度侧）

- 全量 `node tests/run-all.js`；汇总各批提交与遗留真机项。
- 更新本文档进度与 `CHANGELOG.md`（中文条目）。
- 不新增功能代码。

---

## Batch B6：遗留收口（任务栏保活门控 + M4A 内嵌歌词）

**目标**：闭合两项已登记缺口，不改播放主行为。

**B6-a 任务栏歌词保活门控**：`public/js/modules/11-main-loop.js` 现有三处 `(fx.desktopLyrics || fx.wallpaperMode)` 判定（约 :186 节拍、:253 同步、:329 帧率）需纳入 `fx.taskbarLyrics`，使只开任务栏歌词时后台/深睡前仍能收到当前句更新。注意该文件含他人 WIP，必须逐 hunk 精确暂存。

**B6-b M4A/AAC 内嵌歌词提取**：`extractEmbeddedLyricsText()`（`public/js/modules/04-shelf/10-local-tag-parser.js:3810`）新增 `.m4a/.mp4/.aac?`（AAC 无容器，仅 m4a/mp4）分支：最小 MP4 box 遍历，读取 `moov/udta/meta/ilst/©lyr` 文本，并兼容 iTunes freeform `----:com.apple.iTunes:LYRICS`（mean/name/data）；解码复用既有本地文本嗅探/编码处理；坏文件安全回退空串不抛未捕获异常。不得引入第三方依赖。

**Files**

- `public/js/modules/11-main-loop.js`
- `public/js/modules/04-shelf/10-local-tag-parser.js`
- `tests/m4a-embedded-lyric.test.js`（新增）
- `tests/taskbar-lyric-runtime.test.js`（补门控相关断言，如可在 vm 中加载 main-loop）

**完成标准**

- 三处门控在 `desktopLyrics=false, taskbarLyrics=true` 时分别返回/执行与原 desktopLyrics 相同的节拍、同步与帧率语义；有对应断言。
- M4A 测试覆盖：标准 `©lyr`、freeform LYRICS、无歌词 m4a、截断/畸形 box、非 UTF-8 编码字节；均以内存构造，不依赖真实文件。
- 全量 `node tests/run-all.js`：预期仍只有他方 WIP 计数守卫 2 例失败，其余全绿。
- 不新增模块文件（计数保持 134）；新提交（勿 amend），中文信息，例如「歌词：B6 遗留收口（任务栏保活门控、M4A 内嵌歌词）」。

---

## Batch B7：序列化桥正文污染收口

**目标**：`serializeLyricLinesToLrc()`（`public/js/modules/04-shelf/10-local-tag-parser.js`）把行文本原样拼进 `[mm:ss.xx]` 后，若文本含 CR/LF 会产生额外 LRC 行，可能伪造时间轴（reviewer 实测 `[00:01.00]正常\n[00:99.00]伪造` 回读出两行）。

**要求**：序列化前清理正文中的 CR/LF/孤立 CR 与 NUL，折叠为单个空格，确保「serialize → parseLyricText」回环不增加行数、不产生伪造时间行；不得改变不含这些字符的正常文本输出。同时在本批文档登记：**「舞台 `lyricKaraokeWordRanges` 码点口径」遗留经核对已消解**——在线 yrc/lx 逐字与 B3 归一后的旁挂生产者均为 UTF-16 码元口径，舞台 `text.slice(0,c0)` 与之同坐标系，无需再改上游。

**Files（经执行者实证后修订）**

- `public/js/modules/04-shelf/10-local-tag-parser.js`
- `public/js/modules/06-lyrics/00-lyrics-fetch-parse.js`（解析器时间标签锚定）
- `tests/local-sidecar-multiformat.test.js`
- `tests/lx-lyric-lx-source.test.js`（仅在需要补在线侧锚定用例时）

**完成标准**：新增回环断言——含 `[00:99.00]` 的污染文本经序列化回读行数不变、无伪造时间行；`[合唱]` 等正常方括号文本原样保留；在线 LRC 行首多时间标签仍保持重复行语义；原有歌词用例不失效；只提交上述文件。

---

## Batch B8：M4A 元数据解析 session 复用（冷启动 IO）

**目标**：`readM4aMetadataSession()` 现被标签、封面、歌词三处各自创建（`:2143/:2156/:2273`），而 `parseLocalTrackMetadata()`（`public/js/modules/04-shelf/13-local-library-engine.js:202`）顺序执行三者，导致同一首 m4a 多次 range 读取。让同一首歌的三次提取共享一个 session，减少冷启动 IO。

**要求**：保持既有公开入口签名与单次调用语义不变（单独调用仍自建 session）；共享仅限同一次 track 元数据解析；不同文件/并发解析不得串会话；坏文件按原路径 fail-closed。可选实现方式：内部 `opts.session`/显式 session 参数 + 引擎侧一次创建传递，或模块级按文件标识的短时缓存（须说明失效与并发策略）。

**Files**

- `public/js/modules/04-shelf/10-local-tag-parser.js`
- `public/js/modules/04-shelf/13-local-library-engine.js`（含他人 WIP，逐 hunk 精确暂存）
- `tests/m4a-metadata-session.test.js`（新增，vm 计数 session 创建次数）

**完成标准**：同一 track 的 tags+cover+lyrics 路径 session 创建次数由 3 降为 1（断言计数）；单函数调用仍创建 1 次；不同 track 互不复用；既有 M4A/元数据用例不失效；全量除他方计数守卫外全绿；新提交（勿 amend），中文信息，例如「歌词：M4A 元数据 session 复用」。

---

## 执行进度

- **B1 已完成**：提交 `340d625`（旁挂多格式解析）+ `36fe3b9`（返修）。双子 reviewer 结论：无 P1，P2×1（剥标记篡改 LRC/TXT 正文）已闭环；全量实测 412/412。
- B1 遗留 P3（登记，不在后续批次范围，除注明外）：多时间戳行共用 words 且 offset 二次叠加（**B3 接逐字时必须先修**）；charCount/c0-c1 码点口径与消费方不一致（同上）；序列化桥不转义 `[`/`]`/换行；内联时间绝对/相对启发式误判；`[offset:]` 仅对之后行生效；循环内重复建正则；`parseSidecarLyricText` 失败返回空文本的回退不对称；测试依赖工作树中的 hydrate WIP（并发会话改动时需复跑）。
- 口径登记：内嵌提取（`extractEmbeddedLyricsText`）仍只返回原始文本，内嵌 SRT/ASS/TTML 不获得时间轴；B1 只解决旁挂链。如需扩展到内嵌，另立批次。
- **B2 已完成**：提交 `ebcbd19`（功能）+ `efb0d5f`（返修）。双子 reviewer 结论：P1×2、P2×2，均已闭环。返修要点：计数钉桩改为「提交自身一致」的 134（工作树 135 来自并发会话未提交的 `03-beat/07-style-probe.js`，由该批落地时自行 +1）；界面模式改为「flags 为唯一真相源 + 显式保存才应用」，不再覆盖用户手动开关；缓存写入记录产出层级、读取按顺序命中；裸数组旧键迁移与死代码清理。全量口径：除上述他方 WIP 造成的 2 个守卫失败外全绿。
- **B3 已完成**：提交 `7eb83d0`（功能）+ `0811938`（返修）。双子 reviewer 结论：无 P1，P2×2 已闭环——①逐字高亮改为按时间轴区间（宽度仅作兜底）；②码点口径在生产者侧统一折算为 UTF-16 码元（preload 只做防御夹取），未动上游 `10-local-tag-parser.js`/`14-stage-lyrics-rendering.js`（舞台码点口径改造另行登记）。全量除他方 WIP 计数守卫 2 例外全绿。
- **B4 已完成**：提交 `84f5ca0`（功能）+ `e81026d`（返修）。期间并发会话 `66b4643` 曾误删任务栏开关 UI，已由 `a7cf1f4` 恢复；本批返修基于恢复后的 HEAD 施工。双子 reviewer 结论：无 P1，P2×2、P3 若干，已闭环关开竞态（closed 身份守卫）、wordsDegraded 空白、竖排死码（注入 width/height + 白名单）、clampBounds 公式；并补齐 `fx.taskbarLyrics` 默认值/持久化/启动恢复与推送门控 `desktopLyrics || taskbarLyrics`。全量除他方 WIP 计数守卫 2 例外全绿。
- **B5 已完成（调度侧收口）**：全量回归实测 367/374；7 例失败全部归因他方并发 WIP——`bundle-modules`/`platform-login-removal`（计数钉桩 134 vs 工作树 135，style-probe 未提交）＋`c3-global-player`/`huilian-*`×3/`video-bundle-scripts`（加载 `public/video/*` 在制文件语法错误/产物过期）。本计划文件本身涉及的用例全绿。已更新 CHANGELOG「未发布（歌词能力补齐）」条目并提交收口。
- **B6 已完成**：提交 `d7722f2`（任务栏保活门控三处 + M4A/MP4 内嵌歌词 ©lyr/freeform LYRICS，最小 box 遍历）+ `3745c76`（reviewer P3：mean/name 归一、去 NUL、扫描计数上限、注释）+ 后续 name 侧去 NUL 微修。双子 reviewer 两轮均无 P1/P2；M4A 测试 20/20。全量仍仅他方 WIP 计数守卫 2 例失败。
- 仍未闭合（登记）：B1 遗留「内联时间绝对/相对启发式误判」（罕见，暂不改）；M4A 元数据三次解析各自建 session 的 IO 增量（B8 处理）；真机验证清单 5 项未执行。**已消解**：原登记的「舞台 `lyricKaraokeWordRanges` 码点口径改造」——经核对在线 yrc/lx 与 B3 归一后的旁挂生产者均为 UTF-16 码元口径，舞台按 `text.slice(0,c0)` 消费同坐标系，无需改造；B7 残留：正文以**相邻**时钟方括号开头时仍有固有歧义（与 B1「序列化桥不转义 `[`/`]`」同源），触发苛刻，暂不扩大改动。
- **B7 已完成**：提交 `9de35c3`（serializer 清理 CR/LF/孤立 CR/NUL 折叠为单空格 + `parseLyricText` 时间标签改行首锚定，多前导标签重复行语义不变；补回环、`[合唱]` 保留、坏输入安全断言）。全量实测 377/379，仅他方 WIP 计数守卫 2 例失败（135 vs 134）。reviewer 不可用（本次执行工具集限制），由调度侧补开双子代理。工作树另保留非本批 WIP：`tests/lx-lyric-lx-source.test.js` 中 T15.5b③/③b 的聚合搜索契约修正（对应 `ff98948` 已提交行为、HEAD 旧断言失效），未暂存、未回退。
- **B7 返修链**：`02b2507`（标签严格相邻，关闭 `[00:01.000] [00:99.00]` 回环增行）→ 二次 reviewer P2 → `9b9c7e8`（`/^\s*(?:\[…\])+/` 恢复前导空白容错，标签间仍零空白相邻）。两轮 reviewer 终审均无 P1/P2；全量 377/379 口径不变。
- **B8 已完成**：提交 `7b4e436`（`prepareM4aMetadataSession`/`m4aMetadataSessionFor` 复用链 + `parseLocalTrackMetadata` 预建一次下传，坏文件 fail-closed 回落）。双子 reviewer 无 P1/P2；新用例 8/8，全量 378/380（仅他方计数守卫 2 例）。P3 登记：`m4aMetadataSessionFor` 传入 session 时忽略 `opts.light`（当前无 light 调用方）；坏文件路径多一次失败预建读取；`localMeta.tags` perf mark 不再包含 moov 扫描（归因漂移）；三处 JSDoc 未提 `m4aSession`；坏文件测试断言可收紧为精确计数。
- **B9 T1/T2 已执行（自动部分）**：发现两个真缺陷（开关入口被工作台移除、贴边越界 11px）与刷新率侧效应；结果详见「Batch B9」执行结果小节。T3–T5 转人工。
- **B10 已完成**：提交 `1732517`（任务栏开关登记进 `FX_CONSOLE_LAYOUT`「歌词 · 桌面歌词」分组；运行时读回系统强制后的真实高度再重算贴边，`ready-to-show` 与 `display changed` 均会收敛）。新增 `tests/console-workspace-placement.test.js`（jsdom 真实重组落位 + onclick 切换断言），`tests/taskbar-lyric-runtime.test.js` 补最小高度回灌与工作区变化断言。真机探针（真实 Electron + Win32 `GetWindowRect`）实测 2560×1440@100%：窗口 bounds `0,1401,2560×39`、Win32 rect 底边 1440 = 屏幕底沿 = 工作区下沿，越界 0px（≤1px）、离贴边目标 0px（≤2px）；辅助 `--force-device-scale-factor` 1.25/1.5 档归一化后底边仍贴齐工作区下沿。全量 379/381，仅他方 WIP 计数守卫 2 例失败（135 vs 134）。reviewer 不可用（本次工具集限制），由实现者两轮自查替代，提交待调度侧补开双子 reviewer。P3 登记：125%/150% 真机 DPI、任务栏四边、自动隐藏显隐动画仍是 B9 转人工阻断项；非 autoHide 任务栏下窗口保持 B4 既有「底边贴齐工作区下沿」语义（未改为压任务栏外沿）。双子 reviewer 终审：**无 P1/P2**；补充 P3——ready-to-show 中 `sendState()` 早于最终 `applyBounds`、收敛无「未收敛」信号、`getSnapshot/computeBounds` 仍按配置高 28（诊断口径漂移）、单测未覆盖左/右最小宽度回灌与真实 DPI、测试读取含 WIP 的 `index.html`、`.worktrees/g4-build` 存在陈旧副本。辅助 DPI 证据仅证明按 workArea 重算，真实 125%/150% 仍需人工。

## Batch B9：真机验证（任务卡 T1–T5，GUI）

**共享前置**

- 使用隔离 userData 副本启动（参照 `scripts/electron-real-app-forensics-v4.js` 的 `STELLAFLIX_STARTUP_QA_*` + `NO_SINGLE_INSTANCE=1` 口径），禁止写主人真实 profile。
- 证据统一留档 `outputs/lyrics-realmachine-qa/<任务号>/`：截图 + 运行时状态 JSON + 一行结论；每项结束恢复默认（任务栏歌词/桌面歌词关闭、界面模式默认、顺序默认）。
- 执行方式二选一：人工按卡执行并回填结论；或由调度侧派子代理用桌面键鼠/截图能力执行（需允许 GUI 交互，且每项设超时）。

### T1 任务栏贴边与 DPI
- 目的：验证四边任务栏定位与缩放坐标系。
- 步骤：底部任务栏在 100%/125%/150% 缩放下分别开启任务栏歌词；任务栏移至顶/左/右（每次触发 display changed 后观察）；有副屏时在主窗所在屏验证。
- 通过判据：窗口长边与任务栏外沿对齐（目视 ≤2px 偏差）、不压任务栏图标；竖排态单行可读；缩放后不漂移。
- 证据：三档 DPI × 四边截图 + 窗口 bounds 日志。

### T2 任务栏动态重算与遮挡
- 步骤：自动隐藏任务栏触发显示/隐藏；任务栏移动与分辨率切换；全屏视频/游戏进入与退出。
- 通过判据：重算后贴边正确、无错位残留窗口；点击穿透全程有效（任务栏可正常点击）；全屏遮挡行为符合预期（置顶不被普通窗口盖住、退出后恢复）；无崩溃。

### T3 桌面浮窗逐字视觉
- 数据：在线逐字源（yrc/lx）与本地 KRC/QRC 逐字各≥1 首。
- 步骤：普通字体与自定义字体（DataURL）分别播放；长句与词数上限场景；「桌面歌词高亮跟随」开/关两态；锁定态下尝试拖拽与点击。
- 通过判据：逐字边界与演唱进度一致（抽帧比对）；无空白/丢字/错字；锁定态不可拖动且点击穿透。

### T4 获取顺序交互与缓存语义
- 步骤：窄窗（约 <520px）下拖拽与上移/下移排序；触屏（若设备支持）；修改顺序后分别验证未缓存曲目即时生效、已缓存曲目按缓存层级感知跳过/更新符合预期。
- 通过判据：控件不溢出、保存刷新后顺序保持、无 JS 报错；缓存语义与 B2 设计一致。

### T5 多格式真实样本与启动恢复
- 数据：真实 QRC/KRC 逐字样本各≥3（含翻译/罗马音更好）；GBK/BOM/CRLF 本地 LRC/SRT 样本若干。
- 步骤：逐曲播放核对文本与时间轴；坏样本 fail-closed 不阻塞曲库扫描；将 `taskbarLyrics` 持久化为开后冷启动（含多屏）验证吸附窗重建。
- 通过判据：无乱码、逐字时间轴合理、冷启动恢复一致。

### 登记规则
- 任一项失败：记录复现步骤与证据，回滚到默认设置，并按 P1/P2 决定是否补 B10 修复批；不得在真机批夹带代码修改。

### B9-T1/T2 执行结果（2026-12-22，自动部分）
- 环境：单屏 2560×1440@100%，任务栏底边 autoHide=true；物理桌面处于锁屏态（OS 级点击被 LockApp 接管，故用 CDP DOM 事件取证）。
- **缺陷 1（UI 回归）**：`#t-taskbarLyrics` 开关被 `07-fx/09-console-workspace.js` 的 `organizeFxConsoleWorkspace()` 静默移除（未注册进 `FX_CONSOLE_LAYOUT`，残余回收只认 input/button 不认 `.fx-toggle`），视觉搜索「任务栏」为空。开启只能靠预置 QA `current-fx-autosave.json{taskbarLyrics:true}` 走启动恢复路径。
- **缺陷 2（贴边越界）**：歌词窗实测 bounds `0,1412,2560×39`，而设计高 28（期望 y=1412 恰好 1440−28）；窗口底部 1451 越出屏底 11px。探针证明同款 frameless+transparent+screen-saver 窗口被系统/Chromium 强制最小高≈39px，与 `TASKBAR_LYRIC_DEFAULTS.height=28/minHeight=20` 不相容。
- 通过项：分辨率切换重算正确（1920×1080 → `0,1052,1920×39`）；最大化遮挡层级为歌词窗>主窗>任务栏并可恢复；关闭开关窗口如期销毁。
- 阻断项（转人工）：125%/150% DPI（需重登录）、任务栏四边（需注册表+重启 Explorer）、自动隐藏显隐动画、点击穿透 OS 层观察（锁屏）。
- 侧效应：T2 分辨率探针后刷新率 144Hz→60Hz 未能还原（驱动只暴露 2560×1440@60），需人工在显示设置/NVIDIA 面板恢复或重启显卡驱动。

---

## Batch B10：真机回归修复（任务栏 UI 入口 + 贴边高度）

**目标**：闭环 B9-T1/T2 发现的两个缺陷；只修这两项，不动其它。

**B10-a 恢复任务栏歌词开关入口**：`public/index.html` 的 `#t-taskbarLyrics`（`.fx-toggle`）被 `public/js/modules/07-fx/09-console-workspace.js` 的 `organizeFxConsoleWorkspace()` 当作残余控件移除。修法二选一：把该开关注册进 `FX_CONSOLE_LAYOUT`（与既有 fx 开关同等待遇），或让残余回收逻辑识别 `.fx-toggle` 容器；以既有桌面歌词等开关的处理方式为参照，保持控制台布局一致。需补测试：开关存在于 DOM、点击可切换 `fx.taskbarLyrics`（静态/行为断言，允许 vm）。

**B10-b 贴边高度**：`desktop/taskbar-lyric-runtime.js` 设 `height=28` 但 Windows 实际最小高≈39px，导致窗口向下越出屏幕 11px。要求：窗口实际显示高度取「设定值与系统最小值的较大者」，并将其**上沿**按任务栏内沿对齐（即底边贴齐任务栏外沿而不越出屏幕），保证任何缩放下底边不超过屏幕工作区；若无法突破系统最小高度，则改以实际高度贴边并在设置/DPI 变化时重算。必须用自动化探针（Electron + Win32 rect，参照 B9 取证方式，不需要锁屏）断言：底边 ≤ 屏幕底沿 + 1px 且与任务栏外沿距离 ≤2px。

**Files**

- `public/index.html`（含他方 WIP，逐 hunk 精确暂存）
- `public/js/modules/07-fx/09-console-workspace.js`
- `desktop/taskbar-lyric-runtime.js`
- `tests/taskbar-lyric-runtime.test.js`（贴边/最小高度断言）
- `tests/console-workspace*.test.js` 或新增（开关存在性与切换断言；先用 git grep 找既有测试落点）

**完成标准**：上述两项有对应断言；用真实 Electron/探针验证贴边（避免只靠 vm）；既有任务栏与控制台用例不失效；全量除他方计数守卫外绿；新提交（勿 amend），中文信息，例如「歌词：B10 真机回归修复（任务栏开关入口、贴边高度）」。

## 已知设计取舍 / 遗留登记

- SPL 是第三方应用私有规范，本计划不引入；统一用「旁挂逐字/LRC + 在线逐字/LRC」分级。
- M4A/MP4 内嵌歌词已由 B6 支持（©lyr 与 iTunes freeform LYRICS）；AAC 裸流无容器不支持；内嵌音频中的 SRT/ASS/TTML 文本仍不获得时间轴（B1 只解决旁挂链），如需扩展另立批次。
- KRC/QRC 解密依赖平台专有格式，仅用于本地文件自有数据，不做联网抓取。
- Android 状态栏歌词（Lyricon/Flyme/SuperLyric）不适用于桌面端，B4 只做 Windows 任务栏 + 托盘标题。
