# vendor-src/stellaflix-folia

Folia **0.8.2**（上游仓库 [chthollyphile/folia-major](https://github.com/chthollyphile/folia-major)）在 Stellaflix 内嵌「本地播放器」面的**对应源码**，随构建批次一起分发。

本目录只含 stellaflix 适配层与构建/部署脚本，**不含** node_modules、package.json、package-lock.json 或任何上游源码文件。上游 0.8.2 源码树需自行获取后，把本目录的内容叠加进去构建（见下）。

## 目录内容

| 路径 | 说明 |
|---|---|
| `src/stellaflix/**` | 嵌入面适配层：入口 `local-entry.tsx`、`redirects.ts`（glob/相对引用重定向），以及 `local/` 下的本地播放器组件、桥接协议（`bridge/`）、数据投影、i18n、视觉资产持久层等 |
| `vite.stellaflix.config.ts` | 嵌入面专用 Vite 配置：单入口 `stellaflix.html`、`base: './'`、three/lucide-icons 分包、去掉 PWA 与 dev 代理插件；叠加上游根目录使用 |
| `stellaflix.html` | 嵌入面 HTML 入口，产出入口页名即 `stellaflix.html` |
| `scripts/gen-manifest.cjs` | 从源码图生成构建清单 `generated-modules.json`（**部署前置必需**，产物守卫测试用） |
| `scripts/deploy-vendor.cjs` | 把构建产物部署到仓库 `public/vendor/folia` |
| `LICENSE` | 上游 Folia 0.8.2 的 AGPL-3.0 许可全文（本目录对应源码的许可） |

## 构建配方

1. 取完整 Folia 0.8.2 源码 checkout（含 `src/`、`packages/`、`dev/`）。本目录不含上游源码与依赖，需自行准备 checkout。
2. 在本目录与 checkout 之间叠加：把 `src/stellaflix/`、`vite.stellaflix.config.ts`、`stellaflix.html` 覆盖到 checkout 根。
3. 安装依赖（`kugoumusicapi` 是 GitHub tarball，必须放开远程包白名单）：

   ```
   npm install --allow-remote=all
   ```

4. 跑上游资源构建：

   ```
   node dev/sources/build.mjs
   ```

5. 用本目录配置构建嵌入面：

   ```
   ELECTRON=true npx vite build --config vite.stellaflix.config.ts
   ```

   产物落在 `dist-stellaflix/`，其中入口为 `dist-stellaflix/stellaflix.html`。

6. 生成本次构建的模块清单（**部署前置必需**：`deploy-vendor.cjs` 会把它写成产物侧
   `local-player-build.json`，产物守卫用它判断本地 store / 适配层组件是否真的进了包）：

   ```
   node scripts/gen-manifest.cjs <checkoutRoot>
   ```

   输出默认写到 `scripts/generated-modules.json`；也可传第二个参数指定输出路径。当前 0.8.2 基线约 670 个模块，其中 `src/stellaflix/local/localVisualizerAssetStore.ts` 必须在列。该文件是中间物，已进 `.gitignore`，由部署现场生成。

7. 部署到仓库（会清空并重建 `public/vendor/folia/assets`，部署前请先备份现产物）：

   ```
   node scripts/deploy-vendor.cjs --dist <checkout>/dist-stellaflix --upstream <checkoutRoot>
   ```

   该脚本用上游版本号与 `--reference`（缺省 `v<version>`）写两份出处记录
   （`MINERADIO-UPSTREAM.json` / `STELLAFLIX-UPSTREAM.json`，含 `license: AGPL-3.0` 与
   `referenceRevision`）与构建清单，入口 `stellaflix.html` 部署后改名 `index.html`。
   两份出处记录的 `retrievedFrom` 只记 basename/URL（或 `--retrieved-from` 显式给定），绝不拼接本机绝对路径。
   `--upstream` 用于读上游 `package.json` 版本号与 `LICENSE`/`THIRD-PARTY-LICENSES.txt`；不传则不猜本机路径，
   版本记为 `unknown`、跳过许可文件覆盖。其余路径可参数化：`--repo` / `--vendor` / `--dist` /
   `--manifest` / `--entry` / `--retrieved-from` / `--reference`；加 `--dry-run` 只打印计划不写盘。
   未生成 manifest 时部署不报错退出，而是显著告警并删除产物侧旧 `local-player-build.json`
   （避免守卫读到上一批的过期 modules）。

## 许可与出处

上游 Folia 采用 **GNU Affero General Public License v3.0（AGPL-3.0）**，本目录 `LICENSE` 即该许可全文（复制自上游 0.8.2）。本目录内的 stellaflix 适配层为在该许可证下的对应源码，随产物一并分发，同样适用 AGPL-3.0。

- 上游项目：Folia — https://github.com/chthollyphile/folia-major
- 上游版本：0.8.2（chthollyphile/folia-major 官方源码；发布标签 `v0.8.2`，commit `2ac1f6262d2f9f342217ea7a0b3df5bf63c9f72b`）
- 上游源码来源：用户提供的源码目录（无 VCS 元数据；部署时经 `--upstream <dir>` 指定，缺省不猜路径）
- 适配层：Stellaflix 本地播放器面（`src/stellaflix/**`），构建产物用于 `/vendor/folia/index.html?host=stellaflix&surface=local-player-v3`

产物侧出处以 `public/vendor/folia/STELLAFLIX-UPSTREAM.json` 与 `public/vendor/folia/MINERADIO-UPSTREAM.json` 为准（由 `deploy-vendor.cjs` 写入，含 `version` / `license` / `referenceRevision`）。两份记录现在都写 0.8.2 出处；`MINERADIO-UPSTREAM.json` 只是文件名沿用旧品牌，内容同为 0.8.2（Mineradio 0.7.16 / 0.7.28 历史在 `_backup-0.7.16/` 与 git 历史中）。注意：本机这份上游快照没有 `.git`，出处记录里的 `referenceRevision` 默认写版本发布标签（如 `v0.8.2`）；若构建实际对应的提交已知，部署时用 `--reference <commit>` 显式钉住。

产物侧 `THIRD-PARTY-LICENSES.txt` **不是 0.8.2 的清单**，而是上一代（Mineradio 2.5.1 / 0.7.28 基线）产物随附的第三方清单：上游 0.8.2 源码树并未提供该文件，`deploy-vendor.cjs` 在未提供上游文件时缺省保留现存版本，所以它继续随包分发。B5.1 批次已从这份遗留清单里移除 0.8.2 不再依赖的 `i18next-browser-languagedetector@8.2.1` 条目（上游 `package.json` 只声明 `i18next` 与 `react-i18next`）；其余条目未逐项核对，可能仍含历史包或漏掉 0.8.2 新增依赖，因此只能当历史参考，不能当作 0.8.2 的完整合规清单。后续拿到 0.8.2 对应清单时应整体替换。
