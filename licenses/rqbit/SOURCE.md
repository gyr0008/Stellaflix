# rqbit sidecar 分发说明（B4）

- 上游：[iatson/rqbit](https://github.com/ikatson/rqbit) v9.1.0（Apache-2.0）
- 文件：`rqbit.exe`（Windows x64，单文件 12,760,064 字节）
- 来源：<https://github.com/ikatson/rqbit/releases/download/v9.1.0/rqbit.exe>
- SHA256：`9fb0c0dbe63ea7ca04611039e0244e570d115e79d3a0d4ac2bba22b9d80f3cbc`
- Authenticode：NotSigned（无签名者，FileVersion / ProductName 均为空）
- 打包：由 `package.json` 的 `build.extraResources` 复制到安装包
  `resources/resources/rqbit/rqbit.exe`；`desktop/stream-kernel/index.js` 的解析候选
  已覆盖该路径。二进制不入库，仅投放于 `_up_/resources/rqbit/`（见该目录 README）。
- 校验：`desktop/stream-kernel/rqbit-dist.json`；内核运行时做 SHA256 轻校验，
  失败报 `RQBIT_CHECKSUM_MISMATCH`，缺文件报 `RQBIT_NOT_FOUND`，均不静默降级。
- 许可证全文：`LICENSE.Apache-2.0.txt`（本目录）。
- 签名 / 杀软静态评估与取舍留档：见
  `docs/superpowers/plans/2026-12-06-video-reform-joint-plan.md`「B4 交付记录」。
