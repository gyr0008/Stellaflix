# rqbit sidecar 分发说明（B4）

- 上游：[iatson/rqbit](https://github.com/ikatson/rqbit) v9.1.0（Apache-2.0）
- 文件：`rqbit.exe`（Windows x64，单文件 12,760,064 字节）
- 来源：<https://github.com/ikatson/rqbit/releases/download/v9.1.0/rqbit.exe>
- SHA256：`9fb0c0dbe63ea7ca04611039e0244e570d115e79d3a0d4ac2bba22b9d80f3cbc`
- Authenticode：NotSigned（无签名者，FileVersion / ProductName 均为空）
- 打包：由 `package.json` 的 `build.extraResources` 复制到安装包
  `resources/resources/rqbit/rqbit.exe`；`desktop/stream-kernel/index.js` 的解析候选
  已覆盖该路径。二进制不入库，仅投放于 `_up_/resources/rqbit/`（见该目录 README）。
- 校验：`desktop/stream-kernel/rqbit-dist.json`；内核运行时做 SHA256 轻校验。
  清单由 `scripts/build-rqbit-dist.js` 生成，脚本内置官方 v9.1.0 独立基准
  （`sha256=9fb0c0db…f3cbc`、`sizeBytes=12760064`），不符默认拒绝写入。
  固定错误码：缺文件 `RQBIT_NOT_FOUND`、哈希不一致 `RQBIT_CHECKSUM_MISMATCH`、
  候选不可读 `RQBIT_UNREADABLE`、清单缺失/损坏 `RQBIT_DIST_MANIFEST_INVALID`
  （均失败关闭，不静默降级）。
- 许可证全文：`LICENSE.Apache-2.0.txt`（本目录）。
- 签名 / 杀软静态评估与取舍留档：见
  `docs/superpowers/plans/2026-12-06-video-reform-joint-plan.md`「B4 交付记录」。
