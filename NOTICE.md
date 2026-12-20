# NOTICE

Stellaflix 使用了以下第三方项目或服务。各项目版权归其原作者所有。

## Third-party Libraries

- Electron
- Three.js
- GSAP
- music-tempo
- NeteaseCloudMusicApi
- mpg123-decoder
- hls.js 1.7.1 (Apache-2.0) — vendored at `public/vendor/hls.min.js`
- flv.js 1.6.2 (Apache-2.0) — vendored at `public/vendor/flv.min.js`
- Anime4K v4.0.1 (MIT) — 9 mpv hook shaders vendored at `public/vendor/sr/glsl/` (Clamp_Highlights / Restore_CNN_M / Upscale_CNN_x2_M / Upscale_Denoise_CNN_x2_S / AutoDownscalePre_x2 / AutoDownscalePre_x4 / Upscale_CNN_x2_S / Restore_CNN_VL / Upscale_CNN_x2_VL), from [bloc97/Anime4K](https://github.com/bloc97/Anime4K) tag `v4.0.1`; license text at `public/vendor/sr/LICENSE.Anime4K.txt`
- FSRCNNX_x2_8-0-4-1.glsl (GPL-3.0) — vendored at `public/vendor/sr/glsl/FSRCNNX_x2_8-0-4-1.glsl`, from [igv/FSRCNN-TensorFlow](https://github.com/igv/FSRCNN-TensorFlow) release `1.1`; license text at `public/vendor/sr/LICENSE.FSRCNNX.txt`
- FSRCNNX_x2_16-0-4-1.glsl (GPL-3.0) — vendored at `public/vendor/sr/glsl/FSRCNNX_x2_16-0-4-1.glsl`, same source/release/license as the 8-0-4-1 variant above; used by SR tier 2 (luma chain).
- Deband.glsl (self-written, Stellaflix original) — vendored at `public/vendor/sr/glsl/Deband.glsl`. A custom luma-chain debanding pass (`//!HOOK LUMA` + `//!BIND HOOKED`) authored for Stellaflix SR tier 2; not derived from a third-party project.
- Folia 0.7.16 (AGPL-3.0) — local playback player interface vendored at `public/vendor/folia/`, from [chthollyphile/folia-major](https://github.com/chthollyphile/folia-major) commit `d824c0b854e54d5411cb072092999823e9bd7071`; upstream license texts ship in the same directory (`LICENSE`, `THIRD-PARTY-LICENSES.txt`).
- FFmpeg 9.1 (GPL-3.0) — 影视态质量探测（ffprobe）与解码回落运行时，gyan.dev Windows essentials 构建（含 GPL 组件，按 GPLv3 授权，非 LGPL），随包分发于 `resources/media/ffmpeg.exe` 与 `resources/media/ffprobe.exe`（开发期投放 `_up_/media/`）；二进制来源 [GyanD/codexffmpeg release 9.1](https://github.com/GyanD/codexffmpeg/releases/tag/9.1)（归档 SHA256 `835b9a73…b1b922c`）；许可证全文见 `licenses/media/LICENSE.GPL-3.0.txt`；源码获取途径：FFmpeg 9.1 commit [74e4393595](https://github.com/FFmpeg/FFmpeg/commit/74e4393595)，锚点汇总见 `licenses/media/SOURCE.md`；校验清单见 `desktop/quality/media-dist.json`。
- mpv v0.42.0-5-g55d3feb45 (GPL-2.0-or-later) — 在线 mpv 播放内核，SourceForge `mpv-player-windows`（shinchiro CI）Windows x86_64 静态构建，随包分发于 `resources/media/mpv.exe`（开发期投放 `_up_/media/`）；二进制来源 [SourceForge mpv-x86_64-v3-20261108-git-55d3feb45c.7z](https://sourceforge.net/projects/mpv-player-windows/files/64bit-v3/mpv-x86_64-v3-20261108-git-55d3feb45c.7z/download)；许可证全文见 `licenses/media/LICENSE.GPL-2.0.txt`；源码获取途径：mpv commit [55d3feb45c3dda1afd02b3087d3463c57d6514f7](https://github.com/mpv-player/mpv/archive/55d3feb45c3dda1afd02b3087d3463c57d6514f7.tar.gz)，锚点汇总见 `licenses/media/SOURCE.md`；校验清单见 `desktop/quality/media-dist.json`。
- d3dcompiler_43.dll 10.0.18362.1 (Microsoft Software License Terms，专有) — 随 mpv 构建再分发的微软 DirectX/Windows SDK 运行时组件，Authenticode 签名有效（Microsoft Corporation）；许可条款以微软最终用户许可为准，不属 GPL 文本范畴。
- TorrServer MatriX.152 (GPL-3.0) — 影视态 BT 种子流式引擎 sidecar（六期起替换 rqbit），Go 单文件进程，随包分发于 `resources/torrserver/TorrServer-windows-amd64.exe`（开发期投放 `_up_/resources/torrserver/`）；二进制来源 [YouROK/TorrServer release MatriX.152](https://github.com/YouROK/TorrServer/releases/tag/MatriX.152)（64,239,616 B，SHA256 `aaedd084…3d74`，Authenticode `NotSigned`）；许可证全文见 `licenses/torrserver/LICENSE.GPL-3.0.txt`；源码获取途径：[TorrServer commit cfec6c99699471d96d781fe3a3e30f300fc56a5](https://github.com/YouROK/TorrServer/commit/cfefc6c99699471d96d781fe3a3e30f300fc56a5)（源码包 SHA256 `7dab6b86…ca86`），锚点汇总见 `licenses/torrserver/SOURCE.md`；校验清单见 `desktop/stream-kernel/torrserver-dist.json`。该组件为独立外部进程，不链接进本仓代码，GPL-3.0 义务通过「随包许可文本 + 源码获取说明」履行。

## Community Contributions

- Cuefield AutoMix planner/runtime: adapted for experimental local testing from [SLYysl/cuefield-stellaflix](https://github.com/SLYysl/cuefield-stellaflix) (GPL-3.0). The optional remote-feedback component from that repository is not included; Stellaflix stores Cuefield ratings locally in the current user's data directory.
- Wallpaper Engine local-library detection and import UX: independently adapted from the approach used by [ww085213/Stellaflix-LX-Music](https://github.com/ww085213/Stellaflix-LX-Music) at commit `a5ef80a219709080700be5b1d00f1ea71a5a2576` (GPL-3.0). Stellaflix only indexes local `project.json` metadata; it does not execute imported Web/Application projects or replace the user's existing background-media settings.
- Full-desktop main-window mode and home-dashboard information hierarchy: initially adapted from [ww085213/Stellaflix-LX-Music](https://github.com/ww085213/Stellaflix-LX-Music) at commit `82826df814c32853d99697c0ee60f749a2fcad79`, with the homepage refreshed against `812e2dc2e18bbc263e61dbd0206cb765e003d6e9` (GPL-3.0). Stellaflix keeps its own provider, queue, playlist, listening-history, WorkerW validation, DPI, lifecycle, and cleanup implementations; see `docs/THIRD_PARTY_PORTS.md` in the corresponding source distribution.
- Qishui Passport Web QR authentication bridge: focused port from [Wx2yZx/Stellaflix-Qishui-QR-Login](https://github.com/Wx2yZx/Stellaflix-Qishui-QR-Login) at commit `aaadaab7d011714f94fbe45b382ba8dcc7cf17b9` (declared `GPL-3.0-only`). Only the official QR create/poll, security-signing host, session persistence, and second-verification path are integrated; Stellaflix keeps its own catalogue, playlist, entitlement, and playback adapters. The bundled ByteDance/Qishui web security runtime resources remain the property of their respective rights holders and are used only to interoperate with the user's own official account session.

## Third-party Services

Stellaflix 可能与网易云音乐、QQ 音乐等第三方音乐服务进行用户自有账号相关的本地客户端交互。

Stellaflix 不是任何音乐平台的官方客户端，也不隶属于网易云音乐、QQ 音乐或腾讯音乐娱乐集团。请用户自行遵守对应平台的服务协议、版权规则和会员权益规则。

## Original Design

Stellaflix 名称、SF Logo、界面视觉设计、启动动画方向、粒子视觉体验和电影镜头系统的产品表达属于作者原创设计。

emily 作为 Stellaflix 早期视觉底层想法与 `emily` 视觉预设改进方向的共创者和灵感来源之一，特此致谢。

感谢小天才e宝、应春日、锋将军、軌跡、林中、骊、风痕、花椰菜🥦在早期体验、测试反馈和发布准备中的帮助。
