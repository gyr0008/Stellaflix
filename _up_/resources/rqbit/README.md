# rqbit sidecar 运行时分发目录

发布打包前的操作步骤：

1. 从官方 release 下载 Windows x64 二进制：<https://github.com/ikatson/rqbit/releases/tag/v9.1.0>
2. 将 `rqbit.exe`（v9.1.0，SHA256 见 `desktop/stream-kernel/rqbit-dist.json`）放入本目录；
3. 运行 `node scripts/build-rqbit-dist.js` 刷新校验清单；
4. electron-builder 会按 `package.json` 的 `build.extraResources` 把本目录复制到安装包
   `resources/resources/rqbit/`，`desktop/stream-kernel/index.js` 的解析候选已覆盖该路径。

注意：

- `*.exe` 已被 `.gitignore` 全局忽略，二进制不入库；入库的只有校验清单与许可证文本。
- 缺二进制或校验失败时内核给出 `RQBIT_NOT_FOUND` / `RQBIT_CHECKSUM_MISMATCH` 固定错误码，
  不静默回落到 qBt。
- 许可证全文见 `licenses/rqbit/LICENSE.Apache-2.0.txt`（Apache-2.0）。
