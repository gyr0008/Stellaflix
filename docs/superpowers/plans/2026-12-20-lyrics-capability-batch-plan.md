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

## 执行进度

- **B1 已完成**：提交 `340d625`（旁挂多格式解析）+ `36fe3b9`（返修）。双子 reviewer 结论：无 P1，P2×1（剥标记篡改 LRC/TXT 正文）已闭环；全量实测 412/412。
- B1 遗留 P3（登记，不在后续批次范围，除注明外）：多时间戳行共用 words 且 offset 二次叠加（**B3 接逐字时必须先修**）；charCount/c0-c1 码点口径与消费方不一致（同上）；序列化桥不转义 `[`/`]`/换行；内联时间绝对/相对启发式误判；`[offset:]` 仅对之后行生效；循环内重复建正则；`parseSidecarLyricText` 失败返回空文本的回退不对称；测试依赖工作树中的 hydrate WIP（并发会话改动时需复跑）。
- 口径登记：内嵌提取（`extractEmbeddedLyricsText`）仍只返回原始文本，内嵌 SRT/ASS/TTML 不获得时间轴；B1 只解决旁挂链。如需扩展到内嵌，另立批次。
- **B2 已完成**：提交 `ebcbd19`（功能）+ `efb0d5f`（返修）。双子 reviewer 结论：P1×2、P2×2，均已闭环。返修要点：计数钉桩改为「提交自身一致」的 134（工作树 135 来自并发会话未提交的 `03-beat/07-style-probe.js`，由该批落地时自行 +1）；界面模式改为「flags 为唯一真相源 + 显式保存才应用」，不再覆盖用户手动开关；缓存写入记录产出层级、读取按顺序命中；裸数组旧键迁移与死代码清理。全量口径：除上述他方 WIP 造成的 2 个守卫失败外全绿。
- **B3 已完成**：提交 `7eb83d0`（功能）+ `0811938`（返修）。双子 reviewer 结论：无 P1，P2×2 已闭环——①逐字高亮改为按时间轴区间（宽度仅作兜底）；②码点口径在生产者侧统一折算为 UTF-16 码元（preload 只做防御夹取），未动上游 `10-local-tag-parser.js`/`14-stage-lyrics-rendering.js`（舞台码点口径改造另行登记）。全量除他方 WIP 计数守卫 2 例外全绿。
- **B4 已完成**：提交 `84f5ca0`（功能）+ `e81026d`（返修）。期间并发会话 `66b4643` 曾误删任务栏开关 UI，已由 `a7cf1f4` 恢复；本批返修基于恢复后的 HEAD 施工。双子 reviewer 结论：无 P1，P2×2、P3 若干，已闭环关开竞态（closed 身份守卫）、wordsDegraded 空白、竖排死码（注入 width/height + 白名单）、clampBounds 公式；并补齐 `fx.taskbarLyrics` 默认值/持久化/启动恢复与推送门控 `desktopLyrics || taskbarLyrics`。全量除他方 WIP 计数守卫 2 例外全绿。
- **B5 已完成（调度侧收口）**：全量回归实测 367/374；7 例失败全部归因他方并发 WIP——`bundle-modules`/`platform-login-removal`（计数钉桩 134 vs 工作树 135，style-probe 未提交）＋`c3-global-player`/`huilian-*`×3/`video-bundle-scripts`（加载 `public/video/*` 在制文件语法错误/产物过期）。本计划文件本身涉及的用例全绿。已更新 CHANGELOG「未发布（歌词能力补齐）」条目并提交收口。
- **B6 已完成**：提交 `d7722f2`（任务栏保活门控三处 + M4A/MP4 内嵌歌词 ©lyr/freeform LYRICS，最小 box 遍历）+ `3745c76`（reviewer P3：mean/name 归一、去 NUL、扫描计数上限、注释）+ 后续 name 侧去 NUL 微修。双子 reviewer 两轮均无 P1/P2；M4A 测试 20/20。全量仍仅他方 WIP 计数守卫 2 例失败。
- 仍未闭合（登记）：舞台 `lyricKaraokeWordRanges` 码点口径改造（上游，未动）；B1 遗留「序列化桥不转义 `[`/`]`」「内联时间绝对/相对启发式」；M4A 元数据三次解析各自建 session 的 IO 增量（大曲库启动水合）；真机验证清单 5 项未执行。

## 真机验证清单（B5 登记，未执行）

1. Windows 任务栏歌词：DPI 缩放（125%/150%）下贴边与字号；任务栏自动隐藏/移动/四边切换时的重算时序；全屏游戏/视频遮挡与 z-order；仅开任务栏歌词（不开桌面浮窗）时当前句持续滚动。
2. 桌面悬浮窗逐字：真实字体与自定义字体 DataURL 下逐字填充对齐；长句/N 词上限观感；帧率预算实测；锁定/点击穿透真机点验。
3. 获取顺序设置：拖拽排序在窄窗/触屏下的可用性；修改顺序后对缓存曲目的生效符合预期（缓存层级感知）。
4. 多格式解析：真实 QRC/KRC 逐字样本抽验；GBK/BOM/CRLF 本地文件回归。
5. 启动恢复：`taskbarLyrics` 持久化为开后冷启动是否重建吸附窗（含多屏）。

## 已知设计取舍 / 遗留登记

- SPL 是第三方应用私有规范，本计划不引入；统一用「旁挂逐字/LRC + 在线逐字/LRC」分级。
- M4A/MP4 内嵌歌词已由 B6 支持（©lyr 与 iTunes freeform LYRICS）；AAC 裸流无容器不支持；内嵌音频中的 SRT/ASS/TTML 文本仍不获得时间轴（B1 只解决旁挂链），如需扩展另立批次。
- KRC/QRC 解密依赖平台专有格式，仅用于本地文件自有数据，不做联网抓取。
- Android 状态栏歌词（Lyricon/Flyme/SuperLyric）不适用于桌面端，B4 只做 Windows 任务栏 + 托盘标题。
