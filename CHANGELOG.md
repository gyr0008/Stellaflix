# Changelog

## v0.1.5（草稿，未发布）

> **发布待主人批准**：当前 `package.json` 保持 `0.1.4`，不 push、不发 Release。以下条目在批准发布前可能继续调整。

- 影视导航只保留**首页**单分页：整页删除「世界」（含一起看、房间/WebRTC/信令、地图瓦片代理）与「汇联」；服务端独占端点（`/api/rooms`、`/api/map-tile/`、`/api/world/*`）同步收口。
- **BT 边看边删**：正常播完（eof）、用户关闭、换源三个触发点一律删除任务与本地数据（`stream.remove(btih,true)`）；关闭窗口时补「退出即删」，残留流式任务一并清盘，对内核未启动/索引缺失容错。qBt「完整下载」为用户主动行为，不受此约束。
- **eof 播毕自动收起**：正常播完后任务与磁盘清空的同时拆除 mpv 浮层 / 控件条（修复 eof 后画面悬空、需手动关闭）；删除在途或失败路径带代次守卫，不误拆新播放层。
- **SPECIAL_PROTO 磁力链直连起播**：应用内规则解析出的 magnet 不再绕行已删的「汇联」页，改为合成最小候选并直接送入全局播放层起播；同步删除「去汇联看进度」死文案。
- **全局播放层解耦**：mpv 播控浮层从页面上下文抽出为全局浮层，挂影视根容器、跨页存活；脚本由动态注入改为静态注册（`global-player.js`），未就绪时调用方按未加载降级。
- **设置入口迁移**：流内核/种子索引器设置由原「汇联」页迁至首页右上工具排齿轮（`#sfv-stream-settings-btn`）。
- **qBt 默认禁用 + 需自备 exe**：`stellaflixVideo.qbt.enabled` 缺省为 `false`，未自备 qBittorrent 时启动不连接；**自动回落仅在手动启用后生效**（包配置 `stellaflixVideo.qbt.enabled=true` 后重启）。命中内核 / 路由判定（route=qbt、`FALLBACK_ERRORS` 等封闭清单）时自动转 qBt 完整下载并提示，不再仅弹手动面板；非清单错误保留失败面板；错误文案统一归一、不泄露桥层原文。禁用链路一律回固定码 `QBT_DISABLED`（查询 / 删除通道同口径、零 HTTP 连接、不直连 8080）。
- **多文件 GUI 选集入口**：≥2 个视频文件的流式任务在控件条显示「选集」，文件名 / 大小一律 textContent；同 torrent 换文件复用 `stream.getUrl(btih,index,{fromlast:false})` 重新取流，**不删除任务**（仅离开该 torrent / 换源到另一 btih 才回收）。
- **UseDisk=true 退出清盘修复**：落盘模式（`UseDisk=true` + 引擎 `TorrentsSavePath`）下，退出 / 更新早退先经引擎 `client.remove(btih,{deleteFiles:true})` 再停内核，并对 store 缓存目录与引擎 `TorrentsSavePath` 双目录兜底清扫；失败条目保留记账、可重试，不谎报已清。
- **Torznab 候选质量分级与推荐**：新增标题解析、Playability 五档与假 4K 体积检测；排序叠加做种对数、swarm 健康、CAM/TS/SCR 与不可播放惩罚，候选面板给出「推荐」徽标与固定枚举理由。
- **体积收益（源码树 + 同源 baseline 口径）**：删除世界专属 vendor 约 16.29MiB（cesium/deck.gl/maplibre/maptiler/loaders 等）与孤儿 3D 模型约 1.25MiB；九期 G3 再删 geojson 约 2.56MB 与 `_archive` 约 211KB（合计 24 个文件）。安装包收益以**同源 baseline（同配方 `3478e8a` 复算）为准：−6.383 MiB**；对已发布 v0.1.4 的 −0.676 MiB **不可比**——已发布包未现场跑 `npm run bundle`（0 个 `.bundle.js`、node_modules 更瘦），不能作为纯净删除收益。
- **实测结论（九期 G1/G2，隔离 QA）**：本地 swarm 端到端五类场景 PASS（起播 / ±seek / eof 删+收起 / 多文件选集 / 换源删 / 退出即删）；**公网 swarm 已连通**（Ubuntu 4.08GB、Sintel 5.49GB 首片与远端 Range seek PASS），tracker/TCP(uTP) 路径放行，但 **DHT 待隔离复测**（UDP tracker 手写探针有缺陷，Sintel/bunny 无声明 tracker）；弱网以引擎侧 2Mbps 限速等效模拟 **PASS**（丢包 / 延迟 / 抖动仍需真机）。
- **BT 完整播放实测（十期 H0–H2）**：官方 WebTorrent 种子（Big Buck Bunny / Tears of Steel / Cosmos Laundromat / Sintel）经本地 Torznab stub 注入候选面板，GUI 端到端起播、seek、eof 收起重跑 PASS；长片分段覆盖全程、主进程 RSS 有界。音轨/字幕切换接入：mpv 属性白名单增 `track-list/aid/sid`，preload 增 `getTracks/setAudioTrack/setSubtitleTrack`（默认无 UI 入口，见遗留）。
- **BT 预热透传与「未观看任务」回收（默认关）**：`ipc-video.getUrl` 透传 preload 意图至内核 prefetch；未观看任务按超时回收，locked 与在播双闸保护，单次点击预取总量上限 32 MiB；实测预取发生在点击后 8–11s、与播放抢带宽，时间收益为负，故默认关闭、不改变默认体验。
- **BT 自动换源自愈（默认关）**：停滞/命中失败码时按候选池自动换源重试（次数可配、默认保守），判据为「下载无进展 + 播放 time-pos 静默」双条件＋seek 抑制窗；因正面标定未完成而默认关闭，避免误触发。
- **默认落盘缓存 + 存储上限**：缺省即向引擎双写 `BitTorr.UseDisk=true` 与 `TorrentsSavePath=<userData>/StellaMedia/cache/stream`；默认配额 8 GiB、条目上限 20、磁盘余量兜底 512 MiB；LRU 淘汰最久未播放、locked/在播硬闸、`put()` 自保护；孤儿清理与磁盘压力深清（statfs 能力守卫）；设置面板新增落盘开关/配额/条目/余量/立即清理。删除语义仍为「边看边删」，未引入「保留」开关。
- **机制结论（十期 H3-E）**：TorrServer 重启会清空未随 `config.db` 持久化的任务目录——落盘缓存生命周期＝单次内核会话；跨会话缓存与看门狗重启丢缓存已登记遗留。
- **发布阻断（发版前必须闭环）**：① `public/video/{anilist-calendar,calendar-store,calendar-enrich,anime-index,bangumi-mirror}.js` 未被 git 跟踪却被 `SFV_SCRIPTS` 引用——干净检出不可构建，且已打进 G4 本地产物（处置＝补提交或临时移除引用）；② 发版包不可字节复现（同配方 **+5.706 MiB**），须固定依赖快照并留存包内清单；③ 并发模块计数钉桩（现场 135 vs 钉死 134）待他批收口。
- **遗留与待真机**：C2 预热暂缓（通道已具备）；qBt 无任务管理入口（`download.*` 通道保留供未来入口）；尾部 `.TS` 判定有误伤风险；accs.db BasicAuth 明文处置待裁决。真机项（导航可达性、设置齿轮、候选面板观感、全局浮层、删除时序、退出清盘、updater 早退清盘、多文件选集 GUI 观感、mpv/overlay 真机时序、真弱网、家庭 / 办公出口、死种慢源体感、DHT 隔离复测）汇总见九期主计划 §4.2，本环境不可得。

## 未发布（歌词能力补齐）

- 旁挂/内嵌歌词多格式时间轴解析：支持 SRT、ASS/SSA、WebVTT、TTML、增强型 LRC（逐字）与 LRC `[offset:]`；KRC/QRC 解密产物改走逐字解析，不再退化为纯文本。
- 可配置歌词获取顺序：默认「内嵌 > 旁挂逐字 > 旁挂 LRC > 在线逐字 > 在线 LRC > 聚合搜索」，可在设置中拖拽排序并迁移旧配置；新增「歌词界面」选项（舞台词 / 桌面浮窗 / 都要）。
- 桌面悬浮窗支持逐字高亮：按词级时间轴填充，无逐字数据时保持原单行渲染。
- Windows 任务栏歌词：透明置顶吸附窗，四边任务栏定位、点击穿透、锁定态一致，开关持久化，默认关闭。
- M4A/MP4 内嵌歌词提取：读取 `©lyr` 与 iTunes freeform `LYRICS`，兼容 UTF-16/BOM、畸形 box 安全回退。
- 任务栏歌词后台保活：主循环节拍/同步/帧率三处门控纳入任务栏开关，只开任务栏歌词也能持续滚动。
- 修复并发场景下计数守卫口径，四批累计新增 88 个歌词专项用例（后续 B6/B6.1 另增 M4A 与门控用例）。
- 待真机验证：任务栏歌词 DPI/自动隐藏/全屏遮挡观感，桌面浮窗逐字在自定义字体下的对齐，以及新护栏对真实源播放的回归（清单见 `docs/superpowers/plans/2026-12-20-lyrics-capability-batch-plan.md`）。

## v0.1.4

- 影视态视频底层切换为 BT 种子：引入 TorrServer（GPL-3.0）sidecar 替换 rqbit，支持磁力边下边播、Range seek 与按文件选集；rqbit 及其分发/许可条目全量退役。
- 新增种子发现层：Jackett/Torznab 索引器接入（配置面板、并发聚合、去重排序、限流缓存）；详情页点「播放」先出候选列表（清晰度/体积/做种数），选中即自动入队起播，失败可换源或兜底 qBt。
- 播放体验：冷启动预热改为有界首片 Range；任务健康度（做种/速率）与文件选集展示；续播位置透传。
- CMS10/规则片源进入弃用态：默认隐藏、可在设置开启；「汇联/世界」等旧页暂保留。
- 打包与合规：安装包纳入 TorrServer 与 GPL-3.0 许可文本、源码锚点与 NOTICE 条目；媒体与内核二进制按哈希清单校验。
- 待真机验证：公网 swarm、弱网、大文件、GUI/SmartScreen/杀软、安装态运行（清单见计划文档 §9）。

## v0.1.3

- 观看历史升级为番剧聚合模型：一部番一条记录，卡片显示「第 N 话」，删除时联动清除各集进度，并兼容 v1 数据迁移。
- 新增 Subsonic/Navidrome 远程音乐库：服务端接口、UI 接入，本地音乐弹窗改为从列表选歌播放。
- 新增片库海报墙与首页收藏浮层，下线旧版合集页。
- 新增 HLS 广告过滤与播放卡顿看门狗。
- 播放器支持跨源续播与剧集线路导航；修复观看历史回写与首页续播返回。
- 新增 Agent 日推与播放意图前缀解析。
- 修复 Wallpaper Engine 原生引擎中央黑屏、本地音乐封面跨源污染等问题。
- 补充海报墙、Subsonic、HLS 广告过滤等回归测试。
- 新增 `scripts/verify-pack-requirements.js`：发版前后校验安装包是否含启动必需文件（含汽水运行时）与生产依赖。
- 本安装包已按完整依赖与本机汽水运行时目录打包，并通过 `resources/app` 启动 require 校验。

## v0.1.2

- 修复应用内更新下载卡在 100% 不进入安装：增加下载/校验看门狗，卡住自动切镜像或降级网盘；100% 后提示「正在校验」。

## v0.1.1

- **修复连点桌面图标导致应用被强制退出**：二次启动不再 `taskkill` 正在运行的主进程；改为聚焦已有窗口后静默退出。

## v0.1.0

- 正式版本号纠正为 0.1.0（此前误写为 2.1.0）。
- 优化 Wallpaper Engine 壁纸与全屏模式的兼容性。
- 改进登录、账号状态和本地曲库体验。
- 提升长时间运行与连续播放稳定性。
- 修复多行歌词与 3D 歌单架的显示层级。
- 优化更新入口：应用内自动更新为主，网盘/Release 外链为辅。

- 修复多行歌词与 3D 歌单架的显示层级。
- 优化更新入口与安装包获取流程。

## v2.0.2

- 修复 QQ 会员状态识别与登录同步。
- 修复无可用音源时反复切换导致的卡顿与闪退。
- 提升连续播放、异常恢复与账号状态提示的稳定性。

## v2.0.1

- 修正部分账号状态识别。
- 改进汽水音乐本地登录态检测。
- 修正首次主题色与 3D 歌单架显示层级。
- 提升播放与启动稳定性。

## v2.0.0

- 全面优化视觉层次与动态表现，整体观感更统一。
- 桌面模式与全屏交互更自然，桌面使用体验更完整。
- 重整主页与搜索体验，推荐、历史和长列表浏览更顺手。
- 修复连续播放与切歌稳定性问题，并优化启动和后台性能。

## v1.1.1

- P0 installer safety fix: installation now defaults to the first available non-C drive from `D:\Stellaflix` through `Z:\Stellaflix`; it falls back to `C:\Stellaflix` only when no D-Z drive exists.
- The installer now forces the target path into a dedicated `Stellaflix` folder, blocks non-empty non-Stellaflix-owned targets, and blocks C drive installs when a D-Z drive is available.
- Existing registered installs in a dedicated `...\Stellaflix` folder are adopted in place so users can run the new setup over their current installation and receive the safe uninstaller.
- Existing dedicated `...\Stellaflix` folders that already contain Stellaflix files can be overwritten even if they were created before the new safety marker existed.
- The new uninstaller no longer removes the whole installation root or app subfolders recursively; it deletes only known top-level Stellaflix/Electron files and leaves unrelated files in place.
- Legacy uninstallers without the new safety marker are skipped during install; the setup deletes only the old `Uninstall Stellaflix.exe` file and registry entry so it cannot indirectly trigger an older unsafe uninstall routine.
- Installer/uninstaller safety fixes require the full setup package; quick patch JSON files must not be used as the only delivery path for this issue.

## v1.1.0

- 纯净安装发布版：从当前 `resources/app` 可信源码重新构建 1.1.0 安装包，旧打包产物、旧备份包和旧安装包不再作为发布来源。
- 重要安全说明：`v1.0.10` 及更早旧安装包不再建议继续安装或传播，请先隔离旧安装包；本次不提供从 `v1.0.10` 到 `v1.1.0` 的软件内本地更新，请到 GitHub Release 手动下载 `v1.1.0` 进行纯净安装。
- 默认视觉参数更新：将 `默认测试.json` 作为首次启动默认用户存档和软件内视觉参数默认值；新用户首次启动即使用同一份快照，用户存档中自动预置「默认测试」。
- 默认视觉快照包括：`emily` 视觉预设、封面粒子分辨率 `1.55`、电影镜头强度 `0.5`、歌词发光 `0.28`、高亮色 `#fac900`、发光色 `#008aff`、UI/Home/视觉图标白色、3D 歌单架静态常驻、播客歌单默认关闭、侧向角度 `-15`。
- 3D 歌单架新增内容开关：可关闭播客歌单，可选择是否把「我的歌单」与「收藏歌单」合并成一条连续滚动列表。
- 3D 歌单架交互修复：动态/静态详情页绑定分流，静态详情页跟随封面粒子世界轴，动态详情页跟随镜头；常驻歌单架未命中时不再长期挡歌词，命中卡片时才浮起到前景。
- 3D 歌单详情页修复：详情页打开后保持更完整的页面显示和中心高亮行；修复固定/常驻状态下详情页被歌词或卡片遮挡、动态镜头触发区异常、滚轮高亮不同步等问题。
- 歌词透明度修复：详情页选歌/切歌时新词不再突然跳亮；详情页打开时歌词保持可读，但降低发光层并保持在详情页下层，避免遮挡中心高亮行。
- 高级设置新增性能项：后台策略支持自动优化、保持运行、停止释放；画质档位支持低/中/高/超高；直播后台保持开启后不再进入低占用暂停。
- 用户存档修复：应用用户视觉存档后会提交播放态视觉预设，跳转歌曲、切歌不再回退到上一个视觉预设。
- 全屏/控制台修复：视觉预设热键按钮不再被全屏 DIY 悬浮入口遮挡；视觉控制台隐藏按钮会跟随一起隐藏，不再残留一个孤立标记。
- 更新 Electron / electron-builder 依赖，修复已知高风险构建依赖告警。
- 修复软件内更新失败后的循环体验：快速补丁失败后不再自动反复拉完整安装包，完整安装包下载完成后也不再自动打开，需用户手动确认。
- 更新下载会复用本地已校验通过的安装包，避免重复下载同一文件。

## v1.0.10

- 重做桌面歌词视觉与交互：保持软件内歌词质感，优化白底可读性、长歌词滚动、锁定穿透、电影震动与最小化状态一致性。
- 修复安魂预设歌词位置无法调整的问题，当前嘴部歌词原位置作为原点，景深改为按视角前后移动。
- 歌词布局新增上下角度与左右角度调节，并会随本地布局和用户存档保存。
- 歌词镜头绑定开启时避让右侧 3D 歌单架，安魂预设也同步处理，避免遮挡歌单架操作。
- 新增方向键上下调节音量，每次 5%，输入框和滑条聚焦时不会误触。
- 调整更新包规则：补丁包命名使用 `旧版本→新版本` 表达，且以后只为低于新版的最近 4 个版本生成快速补丁。

## v1.0.9

- 修复安装包深色界面中部分文字仍为黑色导致看不清的问题，安装器改为浅色高对比界面。
- 安装包支持用户自由选择安装目录；默认仍优先 `D:\Stellaflix`，选择盘根目录时会自动补全 `Stellaflix` 文件夹。
- 修复软件可重复打开的问题，重复启动时会聚焦当前已运行的窗口。
- 修复软件每次启动都会自动创建/刷新桌面快捷方式的问题。

## v1.0.8

- 修复 QQ 音乐登录后头像/昵称与播放授权状态不同步的问题，歌单能读但歌曲无法播放时会优先识别真实播放票据缺失。
- Home 左侧大卡片改为施工提示，并支持在 Home 页手动展开播放器控制台。
- 视觉预设顺序调整为 emily、安魂、星河、唱片、星球、滚筒、虚空；安魂十字架选中态保持同款蓝色。
- 视觉控制台新增 4 个槽位的“用户存档”，可保存粒子、颜色、滑条和歌词外观习惯，并支持卡片内直接命名。
- 修复重启后歌词预设/自定义颜色没有立即恢复到舞台歌词的问题。
- 播放与暂停增加音频淡入淡出，降低手动启停时的突兀感。

## v1.0.7

- 反正没什么人看，布想写日志了

## v1.0.6

- 反正没什么人看，布想写日志了

## v1.0.5

- 优化 GitHub 更新下载：默认优先尝试国内加速线路，失败后自动切换下一条线路，最后兜底 GitHub 直连。
- 更新弹窗新增下载速度、已下载大小、预计剩余时间、当前线路和线路尝试次数显示。
- 更新失败时保留具体失败原因和已尝试线路数量，方便用户判断是超时、DNS、HTTP、校验失败还是资源未同步。
- 下载完整安装包和快速补丁都会校验 release digest，避免镜像缓存异常导致坏包被应用。
- 修复旧版本快速补丁匹配过宽的问题，确保 `1.0.0`、`1.0.1`、`1.0.2`、`1.0.3` 只会匹配各自对应的补丁包。

## v1.0.4

- 优化最小化/隐藏窗口时的后台占用：只有真正最小化、不可见或文档隐藏时进入深度低占用；可见但失焦、副屏显示时保持正常帧率和电影镜头。
- 修复桌面全屏模式下 3D 视觉画布尺寸不同步导致的裁切/偏上问题；全屏、退出全屏和窗口 resize 后会连续刷新主渲染视口。
- 优化播放器控制台自动隐藏时的残影：隐藏状态不再保留玻璃背景、滤镜和阴影，同时保留显示时的原有玻璃质感。
- 视觉控制台新增“控制台玻璃色差”滑条，并给视觉控制台悬浮按钮增加贴边自动隐藏按钮。
- 左侧“我的歌单”详情页改为分批加载更多歌曲，放大“加载更多”按钮，详情头部支持滚动置顶和回到顶部。
- 沉浸模式恢复左侧歌单栏、3D 歌单架和默认封面渐变背景的可用性。

## v1.0.3

- 重构视觉预设控制台的信息结构，新增 `预设 / 外观 / 歌词 / 动态 / 高级` 五个分区，减少功能堆叠带来的操作压力。
- 优化色轮和封面取色面板的自适应定位，弹层会贴近触发按钮并限制在当前窗口内，降低不同分辨率下错位或越界的概率。
- 修复背景颜色状态混淆问题：纯黑色现在代表真正的黑色背景，封面渐变改为独立模式，控制台会明确显示“封面渐变”。
- 保留并优化根据专辑封面生成背景渐变的功能，避免点击默认时才触发、左侧色块却显示黑色的误导。

## v1.0.2

- Add collect-to-playlist and play-next actions to artist detail songs.
- Publish quick patches for `1.0.1 -> 1.0.2` and `1.0.0 -> 1.0.2`, plus a full installer for cross-version upgrades.

## v1.0.1

- Smooth Emily visual loading and track-change transitions.
- Remove the forced loading-state jump, shorten the Emily cover color mix, and fade cover depth in gradually.
- Publish a `1.0.0 -> 1.0.1` quick patch so installed users can receive an update prompt.

## v1.0.0

- 调整播放器控制台显隐规则：播放、切歌、天气电台开播不再主动弹出底部控制台；只有底部手柄/热区唤出时显示，鼠标移出热区后快速收起。
- 修复播放器控制台进度条不随播放推进的问题：进度条和时间显示现在会优先使用真实音频时长，并在浏览器暂未返回 duration 时使用歌曲 metadata 兜底。
- 修复网易云 / QQ 扫码成功但登录态不落地的问题：网易云不再因资料接口短暂无 profile 立刻清空 cookie，QQ 登录支持新式 `psrf_*` / `wx*` token。
- 修复播放/暂停按钮手动恢复播放失效：手动点击路径现在会在用户点击同步栈内先调用 `audio.play()`，再恢复音频分析器，避免错过浏览器用户激活窗口。
- 修复播放准备阶段的栈溢出会拖死控制台的问题：歌词预置、封面加载、喜欢状态、Home 状态、listen session 和 beatmap / DJ 视觉预热均改为隔离执行，任何非音频链路异常不再阻断真实切歌。
- `playQueueAt` 增加播放阶段日志；若后续仍出现异常，控制台会标明 `source-url`、`visual-prep`、`audio-start` 等阶段，界面不再直接弹出 `Maximum call stack size exceeded`。
- 单曲循环的 `ended` 回调改为异步再入，避免浏览器在音频结束事件中同步重进 `playQueueAt` 引发递归风险。
- 修复天气电台 / 歌单播放链路的控制台递归风险：不再运行时重写播放、上一首、下一首按钮的 `onclick`，避免 `Maximum call stack size exceeded`。
- 切歌开始时立即刷新队列高亮和迷你队列计数；即使浏览器拦截自动播放，标题、时长、队列当前项也保持同步。
- Home 天气电台主按钮和天气卡片统一到同一启动入口，并增加启动 busy 锁，避免重复点击并发开播。
- 修复右键唤起 3D 歌单架时误唤出播放器控制台：歌单架打开期间会硬隐藏底部控制台，并阻止热区/播放态 reveal。

- 隔离 3D 歌单架刷新/关闭异常：歌单 API 成功后不再因为 shelf 重建或 3D 详情列表绘制失败而误报“歌单加载失败”。
- 天气电台、歌单、播客、每日推荐和 3D 详情播放入口统一使用安全队列刷新；队列写入后播放器控制台会恢复可点击，不再被 UI 渲染异常拖死。
- 恢复歌单 / 天气电台自动开播为非 manual 路径，并将 `playQueueAt` 前置 UI 阶段纳入兜底，避免队列标题已变但实际音频和上下一首按钮停在旧状态。
- 天气电台音乐来源收窄为网易云搜索，并取消入队前批量播放 URL 探测，避免点击入口时请求堆积造成卡死。
- 天气电台前端复用正在进行的天气加载请求，避免 Home 后台预加载和手动启动同时打到后端。
- 自动播放被系统拦截时，播放器控制台保持可点击并提示手动继续；真正加载失败的队列项会自动跳到下一首。
- 手动下一首 / 上一首现在一定切换实际音频；单曲循环只在自然播完时重复当前曲。
- 切歌开始时立即暂停旧音频，避免出现歌词和 UI 已切走但旧歌还在播的错位。
- 修复天气电台城市经纬度缺失时落到 `(0,0)` 的问题，并在 Open-Meteo 超时/失败时返回临时电台队列。
- 歌单曲目加载增加 `playlist_track_all -> playlist_detail` 降级，减少歌单加载失败。
- 播放队列写入后强制恢复底部控制台可交互状态，避免天气电台或歌单开播后控制台残留不可点击。
- 启动页退出后补 Home 恢复安全网，避免首页隐藏在空场背景后。

- 发布 Stellaflix 首个正式版本，GitHub 主页和安装包版本统一为 `1.0.0`。
- 首页正式版包含天气电台、每日推荐、私人电台、继续听、听歌画像和我的歌单入口。
- 天气电台接入 Open-Meteo，并优先混入每日推荐和私人推荐曲库，过滤 AI / 白噪音 / 雨声助眠等低质结果。
- 修复窗口模式下主页 6 张主卡片在紧凑尺寸中过早堆叠、挤出首屏的问题。
- 保持启动后 Wallpaper 银河背景干净显示，播放后切换到 Emily / 默认播放态视觉。

## v0.9.13

- 开场动画升级为 WebGL 光流线场，融合 `ShipSwiftAnimatedLoop` 的 RGB 分通道、Warp 流动和高亮线场质感。
- 移除刻意的环形/花瓣式爆点，改为更自然的斜向流线相位变化，让启动过程更帅气但不突兀。
- 开场动画播放完成后不再自动进入主页，会停留在“点击进入”状态；点击任意位置或按 Enter/空格后进入 Home。
- 保留 2D canvas fallback，WebGL 不可用时仍能显示启动页。
- 生成 `0.9.12 -> 0.9.13` 快速补丁，用于已安装用户轻量更新。

## v0.9.9

- 统一当前版本号为 `0.9.9`
- 接入 GitHub Releases 更新检测配置
- 增加更新弹窗与更新下载任务接口
- 增加 QQ 音乐与网易云音乐双平台体验方向
- 优化电影镜头节奏分析与 DJ 视觉模式
- 增加自定义封面、自定义歌词、歌词布局和视觉控制相关能力

## 说明

这是首次公开发布前的整理版本。更早版本属于本地迭代记录，暂不展开。
