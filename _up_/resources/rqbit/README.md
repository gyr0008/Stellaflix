# rqbit sidecar 运行时分发目录

发布打包前的操作步骤：

1. 从官方 release 下载 Windows x64 二进制：<https://github.com/ikatson/rqbit/releases/tag/v9.1.0>
2. 将 `rqbit.exe`（v9.1.0，SHA256 见 `desktop/stream-kernel/rqbit-dist.json`）放入本目录；
3. 运行 `node scripts/build-rqbit-dist.js` 刷新校验清单。脚本内置官方 v9.1.0 基准
   （`sha256=9fb0c0db…f3cbc`、`sizeBytes=12760064`），**不一致默认失败**——不会把放错版本
   或被替换的二进制静默固化为期望值；可信的自用构建才用 `--accept-mismatch` 显式放行
   （输出警示并在清单留 `officialMismatchAccepted` 审计标记），运行时改用
   `streamKernel.skipIntegrityCheck=true` 开发者开关，**不要用重刷入库清单的方式绕过**；
4. electron-builder 会按 `package.json` / `electron-builder.internal-beta.json` 的
   `build.extraResources` 把本目录复制到安装包 `resources/resources/rqbit/`，
   `desktop/stream-kernel/index.js` 的解析候选已覆盖该路径。

注意：

- `*.exe` 已被 `.gitignore` 全局忽略，二进制不入库；入库的只有校验清单与许可证文本。
- 失败一律走固定错误码且不静默：缺文件 `RQBIT_NOT_FOUND`、哈希不符
  `RQBIT_CHECKSUM_MISMATCH`、候选不可读 `RQBIT_UNREADABLE`、清单缺失/损坏
  `RQBIT_DIST_MANIFEST_INVALID`；内核不回落到 qBt。
- 许可证全文见 `licenses/rqbit/LICENSE.Apache-2.0.txt`（Apache-2.0）。
