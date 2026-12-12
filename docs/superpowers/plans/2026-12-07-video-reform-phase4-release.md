# 视频功能深度改革 · 四期发布准备计划（Phase 4 Release Prep）

- 日期：2026-12-07
- 调度模式：长城式（Batch 独立对话；每批一次双子 reviewer；P1/P2 返修闭环；显式路径提交；保留并发 WIP；测试只增不减）。
- 上游：三期 `2026-12-07-video-reform-phase3-final.md`（D2 打包验证记录）。
- 背景缺口：D2 实证「投放目录与跟踪文件内无 rqbit.exe」，发版流程缺投放步骤。

## 已定决策

- 只投放**官方 v9.1.0 副本**（以 `_scratch/poc-b/bin/rqbit.exe` 为来源，SHA256 须等于 `OFFICIAL.sha256`），投放位置 `_up_/resources/rqbit/`（gitignored，不入库）。
- 不 push；不改写历史；构建产物不入库。
- 真机交互（GUI 安装向导、杀软弹窗）不可用时用静默安装 + 产物核对替代或如实 BLOCKED。

## Batch 序列

| Batch | 内容 | 状态 |
|---|---|---|
| E1 | rqbit 投放：复制官方副本到 `_up_/resources/rqbit/rqbit.exe` → 跑 `scripts/build-rqbit-dist.js` 刷新清单（仅 verifiedAt 类差异）→ 复核哈希/体积/签名 → 重跑 `electron-builder --win dir`（或说明为何可复用 D2 产物做增量核对），核对包内 `resources/resources/rqbit/rqbit.exe` 存在且哈希与清单一致、运行期解析候选命中 | ✅ 完成 |
| E2 | 安装包验证：尝试构建 NSIS 安装包（或仓库既有 installer 脚本）；能静默安装则安装后核对 `resources/{rqbit,media,licenses}` 落盘与 ffprobe/mpv `-version`；不可行则静态推演（配置/体积/权限）+ 如实 BLOCKED 登记；结果写入计划文档 | ⬜ |

## 全局红线

- Git：显式路径提交；禁止 `-A/-u/.`、stash、reset、push、不带 pathspec 的 commit；二进制不入库。
- 测试：每批提交前跑 `node tests/run-all.js`（当前基线 396 个测试文件；共享工作区口径如实报告）。
- 合规：GPL/Apache 文本随包；不新增导航/搜索入口。

## 进度记录

| Batch | 状态 | 提交 | 备注 |
|---|---|---|---|
| E1 | 已完成 | 补记于本文件下一提交 | rqbit 官方副本投放 + `--win dir` 打包复验 PASS；清单仅日期口径无 diff；安装态解析 verify=true 命中 |
| E2 | 待执行 | | |

## E1 投放与复验记录（2026-12-12）

- 来源校验：`_scratch/poc-b/bin/rqbit.exe` size=12,760,064、SHA256=`9fb0c0dbe63ea7ca04611039e0244e570d115e79d3a0d4ac2bba22b9d80f3cbc`，与 `scripts/build-rqbit-dist.js` 内置 `OFFICIAL.sha256/sizeBytes` 完全一致，允许投放。
- 投放：复制官方副本到 `_up_/resources/rqbit/rqbit.exe`，目标 size/SHA256 与来源一致；`git check-ignore -v _up_/resources/rqbit/rqbit.exe` 命中 `.gitignore:15:*.exe`，`git status --short -- _up_/resources/rqbit/` 为空——二进制不入库。
- 清单刷新：`node scripts/build-rqbit-dist.js --bin _up_/resources/rqbit/rqbit.exe` 输出 version=9.1.0 / size=12760064 / sha256 同基准；`git diff -- desktop/stream-kernel/rqbit-dist.json` **为空**——D2 已用同哈希 POC 副本把 `verifiedAt` 刷到 `2026-12-12`，版本/哈希本批无变化，无信息性差异可落。
- 打包复验：`NODE_OPTIONS=--use-system-ca npx electron-builder --win dir`（直接调用以跳过 `bundle:check`）实跑成功，产物 `dist/win-unpacked`（未入库）。包内 `resources/resources/rqbit/rqbit.exe` 存在，size=12,760,064、SHA256 与清单逐一相符；包内 `desktop/stream-kernel/rqbit-dist.json` 字段与仓库现行一致。D2 旧产物已重写，本项为投放后的真实产物证据。
- 安装态复刻：临时脚本以**包内** `desktop/stream-kernel/{index.js,dist-manifest.js}` + `process.resourcesPath=<pack>/resources` 调 `diagnoseRqbitExecutable({})` → `found=<pack>/resources/resources/rqbit/rqbit.exe`、`integrityChecked=true`、`error=null`、`rejected=null`；`verifyRqbitCandidate` 返回 `{ok:true, sha256:…f3cbc, sizeBytes:12760064}`。结论 **PASS**（脚本验后删除，不入库）。
- 测试口径：全量 `node tests/run-all.js`（共享工作区脏工作区口径）首次 **395/396**——唯一失败为 `platform-login-removal.test.js` 的「① /api/weather/radio 电台主体不被连坐」（`AbortSignal.timeout(20000)` TimeoutError，全量并发负载下超时）；单独重跑该文件 **99/99 通过**，随后复跑全量 **396/396 全部通过**。判定为环境负载型 flake，与本批改动无关（本批仅文档 + gitignored 二进制投放）。本批未新增用例。
- 结论：**PASS**——官方 rqbit v9.1.0 副本投放、清单一致、Windows `--dir` 分发包含该二进制且运行期解析/校验命中。遗留不变：完整 NSIS 安装包与真机安装态确认归 E2；SmartScreen/杀软评估沿用静态结论。
