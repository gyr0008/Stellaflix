# 媒体资产运行时分发目录（B6）

本目录是 ffmpeg / ffprobe / mpv 运行时的**开发期投放点**。发版打包时由
`package.json` 与 `electron-builder.internal-beta.json` 的 `build.extraResources`
整体复制到安装包 `resources/media/`；`desktop/quality/media-dist.json` 是随包
校验清单，`desktop/quality/media-dist.js` 负责存在性解析与可选轻校验。

## 投放文件

| 文件 | 版本 | 上游来源 | 许可证 | Authenticode |
|---|---|---|---|---|
| `ffmpeg.exe` | 9.1 essentials | [gyan.dev](https://www.gyan.dev/ffmpeg/builds/) / [GyanD/codexffmpeg](https://github.com/GyanD/codexffmpeg) | GPL-3.0（含 GPL 组件，非 LGPL） | NotSigned |
| `ffprobe.exe` | 9.1 essentials | 同上 | GPL-3.0 | NotSigned |
| `mpv.exe` | v0.42.0-5-g55d3feb45 | [SourceForge mpv-player-windows](https://sourceforge.net/projects/mpv-player-windows/files/64bit-v3/)（shinchiro CI 构建，mpv.io 官方 Windows 分发） | GPL-2.0-or-later | NotSigned |
| `d3dcompiler_43.dll` | 10.0.18362.1（Windows SDK） | 随 mpv 构建再分发的微软运行时组件 | Microsoft Software License Terms（专有，非 GPL） | Valid (Microsoft Corporation) |

随包支持文件：`mpv.com`、`fonts.conf`（随 mpv 官方归档分发，随目录整体复制；
不逐文件列入 `media-dist.json` 的理由见下节「支持文件为何不逐文件列入清单」）。
现行上游 Windows mpv 为**静态构建**（mpv.exe 自带 FFmpeg / libplacebo 等），
不再附带 `mpv-1.dll`；`video-config` 的 `dllPath` 默认已置空（旧式 libmpv 布局
需显式配置才校验 DLL）。

### 支持文件为何不逐文件列入清单

`mpv.com`（Windows 无控制台启动器）与 `fonts.conf`（fontconfig 配置）确属 mpv
官方归档组件，但二者都是**非运行期按名解析的资产**：没有任何代码路径单独查找或
校验它们（`video-config` 只解析 ffprobe / mpv / ffmpeg 路径，`desktop/quality/
media-dist.js` 的存在性解析也只针对清单内的运行时文件）。把它们逐文件纳入
`media-dist.json` 只会扩大 fail-close 面而不产生实际保护；其分发完整性由
`extraResources` 的整目录复制与归档 SHA256 版本锚点共同保证。若日后出现
「按名加载支持文件」的代码路径，再补入清单并配独立基准。

## GPL 许可证与源码获取途径

随包二进制对应许可证全文随包投放于 `resources/licenses/media/`（源出
`licenses/media/`）：FFmpeg → `LICENSE.GPL-3.0.txt`；mpv → `LICENSE.GPL-2.0.txt`
（GPL-2.0-or-later）；版本锁定锚点见 `licenses/media/SOURCE.md`。发版包应按
GPL 第 6 条要求，随附许可证文本并提供对应版本源码获取途径（下表 URL）。

| 组件 | 版本锁定二进制归档 | 对应源码获取 |
|---|---|---|
| FFmpeg 9.1 | [GyanD/codexffmpeg 9.1](https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.7z)（归档 SHA256 `835b9a73…b1b922c`） | [FFmpeg 9.1 commit 74e4393595](https://github.com/FFmpeg/FFmpeg/commit/74e4393595) |
| mpv v0.42.0-5-g55d3feb45 | [SourceForge mpv-x86_64-v3-20261108-git-55d3feb45c.7z](https://sourceforge.net/projects/mpv-player-windows/files/64bit-v3/mpv-x86_64-v3-20261108-git-55d3feb45c.7z/download) | [mpv commit 55d3feb45c3dda1afd02b3087d3463c57d6514f7](https://github.com/mpv-player/mpv/archive/55d3feb45c3dda1afd02b3087d3463c57d6514f7.tar.gz) |

## 操作步骤（发版前）

1. 下载官方发布归档：
   - FFmpeg 9.1 essentials（版本锁定）：<https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.7z>
     （归档 SHA256 `835b9a73…b1b922c`，发布页 <https://www.gyan.dev/ffmpeg/builds/> 提供 `.sha256` 供独立核对）
   - mpv：<https://sourceforge.net/projects/mpv-player-windows/files/64bit-v3/mpv-x86_64-v3-20261108-git-55d3feb45c.7z/download>
2. 解包后把 `bin/ffmpeg.exe`、`bin/ffprobe.exe` 与 `mpv.exe`、
   `d3dcompiler_43.dll`（可选 `mpv.com`、`fonts.conf`）放入本目录；
3. 运行 `node scripts/build-media-dist.js` 刷新校验清单。脚本内置官方文件级
   期望摘要与体积（防循环锚点），**不一致默认失败**——不会把放错版本 / 被替换
   的文件静默固化为期望值；
4. 可信的自用构建才用 `--accept-mismatch` 显式放行（输出警示并在清单留
   `officialMismatchAccepted` 审计标记），**不要用重刷入库清单的方式绕过**。

## 校验与失败码

- 构建期：缺文件 `MEDIA_BINARY_MISSING`；摘要/体积不符 `MEDIA_BINARY_MISMATCH`
  （默认拒绝写入清单）；投放目录不存在 `MEDIA_DIST_DIR_MISSING`。
- 运行期（`desktop/quality/media-dist.js`）：缺文件 `MEDIA_ASSET_NOT_FOUND`；
  校验不符 `MEDIA_CHECKSUM_MISMATCH`；候选不可读 `MEDIA_ASSET_UNREADABLE`；
  清单缺失/损坏 `MEDIA_DIST_MANIFEST_INVALID`。均失败关闭，不静默回退。

运行期解析顺序：开发暂存 `_up_/media/<file>`（项目根相对）→ 安装态
`<resourcesPath>/resources/media/<file>`；`video-config` 的 ffprobe 候选与
`mpv-controller._findMpvExe` 已覆盖该约定（起播路径）。更完整的资产自检
（`resolveMpvAssets`，含 ffmpeg/ffprobe/依赖 DLL 清单）属并发会话未提交 WIP，
由后续批次承接并与本目录搜索口径对齐。

## 注意

- 二进制**不入库**：`.gitignore` 已忽略本目录 `*.exe / *.dll / *.com / *.7z /
  *.zip / fonts.conf`；入库的只有本 README、`desktop/quality/media-dist.json`
  与 `licenses/media/`（GPL 全文与 SOURCE 锚点）。
- extraResources 复制 `_up_/media` 时以 filter 排除 `*.7z / *.zip / *.tar.gz`，
  避免把下载残留打进安装包。
- 缺文件时在线 mpv 内核不可切换、质量探测报 `FFPROBE_NOT_FOUND`，均不静默降级。
- 随包体积增量约 334 MiB（ffmpeg/ffprobe 各约 105 MiB，mpv 约 119 MiB），
  发版前需确认分发与安装包体积预算。
- GPL 归属：FFmpeg 9.1（essentials）与 mpv 为 GPL 授权（d3dcompiler_43.dll 为
  微软专有许可），对应条款见 `NOTICE.md`；许可证全文与版本锁定源码要约随包投放
  于 `resources/licenses/media/`。
