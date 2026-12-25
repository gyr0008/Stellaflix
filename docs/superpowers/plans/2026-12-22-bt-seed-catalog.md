# BT 种子可用清单与 PT 支持口径（2026-12-22）

- 用途：回答「本项目能否用 PT 种子播放、可用的种子有哪些」。
- 合规边界：仅收录**公共领域 / CC / 官方开源分发**样本；不收录、不导航、不代配置任何 PT（私有 tracker）站点或账户凭据。
- 数据来源：九期 G0 manifest `tests/fixtures/bt-seed-manifest.json`（webtorrent-fixtures 固定 commit `bab82507…`）＋ 官方入口核验。

## 0. 结论：PT 种子能不能播？

**技术上可以，产品上不主张、不内置、不鼓励。**

- 技术链：`.torrent`/magnet（含 passkey announce、`private=1`）→ 详情页多源面板 → `stream.addTorrent` → TorrServer/libtorrent 经 tracker 取流 → Range 起播/seek。九期实测已覆盖 tracker 路径（公网 Ubuntu/Sintel 均经官方 tracker 取流成功）。
- 为什么不宜作为产品能力：① PT 站点规则普遍**要求上传/分享率**并**禁止流媒体边下边播客户端与多开做种**——本项目默认 `disableUpload=true`（不做种），PT 无法维持 ratio；一旦开启做种又常违反站点对流媒体工具的禁令，易致**账号封禁**。② passkey 属个人账户凭据，应用**不得内置/分发 PT 种子或账户信息**，否则等同分享受版权保护内容与账户授权。③ 因此应用只保留通用 Torznab/magnet 能力：是否接入、如何配置、合规与账号风险由用户自行承担。

一句话：**用户自备账号与索引器时，能力上能播；请遵守所在站点规则，风险自负；官方不支持、不提供任何 PT 站点或种子。**

## 1. 可直接使用的合法种子（10 条，含 magnet）

来源：`webtorrent/webtorrent-fixtures`（MIT；内容 PD/CC-BY 3.0）＋ Canonical 官方。`.torrent` 原始字节 SHA256 见 manifest；内容本体本地留档于 `_scratch/bt-fixtures/`（gitignored）。

| # | 名称 | 大小 | 内容许可 | magnet |
|---|---|---|---|---|
| 1 | alice（爱丽丝文本） | 160 KB | PD | `magnet:?xt=urn:btih:722fe65b2aa26d14f35b4ad627d20236e481d924&dn=alice` |
| 2 | leaves（草叶集 epub） | 354 KB | PD | `magnet:?xt=urn:btih:d2474e86c95b19b8bcfdb92bc12c9d44667cfa36&dn=leaves` |
| 3 | leaves-metadata（元数据变体） | 354 KB | PD | `magnet:?xt=urn:btih:d2474e86c95b19b8bcfdb92bc12c9d44667cfa36&dn=leaves-metadata` |
| 4 | folder（单文件目录） | 15 B | PD | `magnet:?xt=urn:btih:b88da2caac6648e6c7d7687e3f89085f7e230e6b&dn=folder` |
| 5 | numbers（3 文件） | 6 B | PD | `magnet:?xt=urn:btih:89d97c2261a21b040cf11caa661a3ba7233bb7e6&dn=numbers` |
| 6 | lots-of-numbers（6 文件子目录） | 12 B | PD | `magnet:?xt=urn:btih:114ead6243792ba56297edbb9a78dfba84d4fc00&dn=lots-of-numbers` |
| 7 | bunny（Big Buck Bunny 1080p） | 435 MB | CC-BY 3.0 | `magnet:?xt=urn:btih:af8f10f30bf9aefecf3686922bfa0d5bd290a395&dn=bunny` |
| 8 | sintel（Sintel 4K） | 5.49 GB | CC-BY 3.0 | `magnet:?xt=urn:btih:c334138ef5bfc2d568ea7324e0e2a3a7ec229bdd&dn=sintel` |
| 9 | corrupt（错误路径样本） | 354 KB | PD | `magnet:?xt=urn:btih:a8c5ba22839b4a22c99cc8197dcfcbf558ef1e09&dn=corrupt` |
| 10 | ubuntu-24.04.5-live-server（官方 ISO） | 4.08 GB | Canonical 官方分发 | `magnet:?xt=urn:btih:a3b4136a174e30b121a6bb6ab75b577ea7eda5f3&tr=https%3A%2F%2Ftorrent.ubuntu.com%2Fannounce&tr=https%3A%2F%2Fipv6.torrent.ubuntu.com%2Fannounce` |

提示：`alice`/`folder` 本地内容为 CRLF 版，LF 归一后可起种；`bunny`/`sintel`/`ubuntu` 仅登记 `.torrent` 与哈希（内容未随仓库分发）；`corrupt` 专用于错误路径。本地 swarm 做种需 aria2c 常驻（见九期 baseline §5-1）。

## 2. 更多官方 / PD / CC 入口（自行取 `.torrent`）

- [Ubuntu releases](https://releases.ubuntu.com/) / [cdimage](https://cdimage.ubuntu.com/)：各版本官方 `.torrent`。
- [Debian 安装介质（含 BitTorrent）](https://get.debian.org/)：官方镜像/种子。
- [Fedora Workstation 下载](https://fedoraproject.org/workstation/download/)：官方 torrent 入口。
- [Blender 开源电影](https://download.blender.org/peach/bigbuckbunny_movies/)：Big Buck Bunny 等 CC-BY 片源（可自建/找官方种子）。
- [Internet Archive](https://archive.org/)：大量公共领域影像/音频/文本，条目页提供 magnet。
- [Wikimedia dumps](https://dumps.wikimedia.org/)：维基百科等 CC 数据转储。
- [LibreOffice 官方](https://www.libreoffice.org/download/download-libreoffice/)：安装包提供 `.torrent`（示例 `.../LibreOffice_26.8.4_Win_x86-64.msi.torrent`）。

## 3. 用户自配 PT 的合规说明（仅技术，不涉及具体站点）

1. 前置：你必须是该站授权用户；种子/passkey/RSS 仅供本人使用，勿外泄或再分发。
2. 若站点提供 **Torznab/Jackett** 兼容接口：在本项目「设置 → 种子索引器」新增索引器（URL＋API key），详情页候选面板即会出现该站结果；密码类字段按站内提示填写，项目会提示明文存储风险。
3. 直接磁力/`.torrent`：可经应用内 magnet 起播链（SPECIAL_PROTO/全局层）加载。
4. 风险：边下边播＋默认不做种 → 多数 PT 规则下无法保号；多开/流式客户端可能被认定违规。**账号与封禁风险由用户自担**；本项目不提供站点列表、不做自动配置、不保存/上传 passkey 到任何远端。
