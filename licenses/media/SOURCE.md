# 媒体资产许可证与源码锚点（B6）

本目录随包投放到 `resources/licenses/media/`（extraResources），满足 GPL
再分发的许可证文本与源码获取途径要求。校验清单见 `desktop/quality/media-dist.json`。

## FFmpeg / ffprobe 9.1（GPL-3.0）

- 许可证全文：`LICENSE.GPL-3.0.txt`
- 二进制归档（版本锁定）：https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.7z
  - 归档 SHA256：`835b9a733445ba7a56a37a26cf7bde84e2f3ce7da2a8ec984276bb2abb1b922c`
    （与 GitHub Release asset digest、gyan.dev 发布页 `.sha256` 一致）
  - 文件级摘要：见 `desktop/quality/media-dist.json`
- 对应源码获取途径：FFmpeg 9.1 官方源码 commit
  https://github.com/FFmpeg/FFmpeg/commit/74e4393595 （tag `n9.1`；亦见
  https://ffmpeg.org/releases/ffmpeg-9.1.tar.xz ）
- 说明：该 essentials 构建启用 GPL 组件（libx264/libx265 等，含 `--enable-version3`），
  按 GPLv3 授权，**不是** LGPL 构建。

## mpv v0.42.0-5-g55d3feb45（GPL-2.0-or-later）

- 许可证全文：`LICENSE.GPL-2.0.txt`
- 二进制归档（版本锁定）：https://sourceforge.net/projects/mpv-player-windows/files/64bit-v3/mpv-x86_64-v3-20261108-git-55d3feb45c.7z/download
  - 归档 SHA256：`93c15ef696a4f208259c819a40e39a1c8219723063cee13c67e88bd7304d7d65`
  - 文件级摘要：见 `desktop/quality/media-dist.json`
- 对应源码获取途径：mpv master commit
  https://github.com/mpv-player/mpv/archive/55d3feb45c3dda1afd02b3087d3463c57d6514f7.tar.gz
  （完整 commit `55d3feb45c3dda1afd02b3087d3463c57d6514f7`，2026-11-05）
- 随包支持文件：`mpv.com`（Windows 无控制台启动器）、`fonts.conf`（fontconfig
  配置）同属该官方归档，随 `resources/media/` 整体复制。二者为**非运行期按名解析
  的资产**，故不逐文件纳入 `desktop/quality/media-dist.json`；完整理由见
  `_up_/media/README.md`「支持文件为何不逐文件列入清单」。

## d3dcompiler_43.dll（Microsoft Software License Terms，专有）

- 随 mpv 构建再分发的微软 DirectX/Windows SDK 运行时组件，文件版本
  `10.0.18362.1`，Authenticode 签名有效（Microsoft Corporation）。
- 许可条款以微软最终用户许可（EULA）为准，不属 GPL 文本范畴；本目录不提供其
  许可证全文（组件为微软随 SDK/系统分发物）。
