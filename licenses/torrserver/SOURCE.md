# TorrServer sidecar 分发说明（六期 B1）

- 上游：[YouROK/TorrServer](https://github.com/YouROK/TorrServer) `MatriX.152`（GPL-3.0）
- release：<https://github.com/YouROK/TorrServer/releases/tag/MatriX.152>
  - tag 对象：`d29cd7fa85d1458d7392af4e0f86e48983fff1d7`（annotated tag）
  - 对应源码 commit：`cfefc6c99699471d96d781fe3a3e30f300fc56a5`
    （<https://github.com/YouROK/TorrServer/commit/cfefc6c99699471d96d781fe3a3e30f300fc56a5>）
  - 发布日期：2026-11-27
- 文件：`TorrServer-windows-amd64.exe`（Windows x64，单文件 64,239,616 字节）
- 来源：<https://github.com/YouROK/TorrServer/releases/download/MatriX.152/TorrServer-windows-amd64.exe>
- SHA256：`aaedd084184a25356f2c2b8aaaff411a3106f63919c8ff3203dd4b52a12b3d74`
  （B1 已本地下载复算，与 GitHub Releases API 的 asset `digest` 一致；取证见
  `_scratch/b1-torrserver/verify.json`）
- Authenticode：`NotSigned`（评审返修复算：`Status=NotSigned`、`FileVersion`/`ProductName` 为空，
  取证见 `_scratch/b1-torrserver/verify.json` 的 `binary.authenticode`）
- 源码包获取途径：<https://github.com/YouROK/TorrServer/archive/cfefc6c99699471d96d781fe3a3e30f300fc56a5.tar.gz>
  （评审返修完整重下成功：53,673,683 字节，SHA256
  `7dab6b864110c7e591fd954182fa7d9c3fc41c60957398952d6120d30f40ca86`；gzip/tar 完整性
  校验通过（解压 140,298,240 字节、598 个文件），顶层目录与 commit `cfec6c…` 一致，
  含 `server/version/version.go`（`Version = "MatriX.152"`）与 GPL-3.0 `LICENSE`。
  取证见 `_scratch/b1-torrserver/TorrServer-src-official.tar.gz` 与
  `_scratch/b1-torrserver/fetch-src-log.json`。注意 GitHub codeload 不保证跨时点
  字节级可复现，发版环境复算如不一致以官方 release 对应 commit 为准。）
- 打包：由 `package.json` / `electron-builder.internal-beta.json` 的 `build.extraResources`
  复制到安装包 `resources/resources/torrserver/`；`desktop/stream-kernel/index.js` 的
  解析候选已覆盖该路径。二进制不入库，仅投放于 `_up_/resources/torrserver/`。
  （extraResources 条目与 NOTICE 增补由 B8 落。）
- 校验：`desktop/stream-kernel/torrserver-dist.json`；内核运行时做 SHA256 + 体积轻校验。
  清单由 `scripts/build-torrserver-dist.js` 生成，脚本内置官方 MatriX.152 独立基准
  （`sha256=aaedd084…3d74`、`sizeBytes=64239616`），不符默认拒绝写入。
  固定错误码：缺文件 `TORRSERVER_NOT_FOUND`、体积不符 `TORRSERVER_SIZE_MISMATCH`、
  哈希不一致 `TORRSERVER_CHECKSUM_MISMATCH`、候选不可读 `TORRSERVER_UNREADABLE`、
  清单缺失/损坏 `TORRSERVER_DIST_MANIFEST_INVALID`（均失败关闭，不静默降级）。
- 许可证全文：`LICENSE.GPL-3.0.txt`（本目录，GPL-3.0）。
- 合规边界：随包的是外部独立进程，不链接进本仓代码；GPL-3.0 义务通过「随包许可文本
  + 源码获取说明」履行。
