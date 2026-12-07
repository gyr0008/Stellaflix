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
| `d3dcompiler_43.dll` | 随 mpv 构建 | 同上（微软运行时组件） | 见微软最终用户许可 | Valid (Microsoft Corporation) |

随包支持文件（不单独列入清单，随目录整体复制）：`mpv.com`、`fonts.conf`。
现行上游 Windows mpv 为**静态构建**（mpv.exe 自带 FFmpeg / libplacebo 等），
不再附带 `mpv-1.dll`；`mpv-controller.resolveMpvAssets` 已按此口径适配
（DLL 仅在调用方显式配置旧式 `dllPath` 时才计入缺失）。

## 操作步骤（发版前）

1. 下载官方发布归档：
   - FFmpeg 9.1 essentials：<https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.7z>
     （归档 SHA256 `835b9a73…b1b922c`，发布页提供 `.sha256` 供独立核对）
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
`mpv-controller.resolveMpvAssets` / `_findMpvExe` 已覆盖该约定。

## 注意

- 二进制**不入库**：`.gitignore` 已忽略本目录 `*.exe / *.dll / *.com / *.7z /
  *.zip / fonts.conf`；入库的只有本 README 与 `desktop/quality/media-dist.json`。
- 缺文件时在线 mpv 内核不可切换、质量探测报 `FFPROBE_NOT_FOUND`，均不静默降级。
- 随包体积增量约 334 MiB（ffmpeg/ffprobe 各约 105 MiB，mpv 约 119 MiB），
  发版前需确认分发与安装包体积预算。
- GPL 归属：FFmpeg 9.1（gyan.dev essentials）与 mpv 均为 GPL 授权，随包二进制
  对应条款见 `NOTICE.md`；发版包应按 GPL 要求随附许可证文本与获取源码途径。
