# Third-party ports

## Stellaflix-LX-Music desktop/home reference

- Upstream: `ww085213/Stellaflix-LX-Music`
- Initial reference revision: `82826df814c32853d99697c0ee60f749a2fcad79`
- Homepage refresh revision: `812e2dc2e18bbc263e61dbd0206cb765e003d6e9`
- License: GNU GPL v3 (`GPL-3.0-only`)
- Port dates: 2026-07-18 (initial), 2026-07-19 (homepage refresh)

Stellaflix's full desktop mode adapts the upstream idea of moving the existing
Electron main-window HWND between the Windows WorkerW desktop layer and an
interactive top-level window. The native attach/detach code in this project was
rewritten around the optimized edition's fail-closed WorkerW discovery, DPI
conversion, structured acknowledgements, serialized lifecycle, and cleanup
requirements.

The home dashboard adapts the upstream information hierarchy (continue,
library, daily recommendations, recent playback, today's listening, next up,
discovery, and radio entry points). Its data adapters use this project's current
multi-provider discovery, playlist, search, playback queue, and listen-history
state. Upstream LX-only server routes and the legacy standalone wallpaper
overlay were not copied.

The 2026-07-19 refresh additionally adapts the three-song "For You" strip,
stable cover-image swaps, in-place quick-card updates, daily-review hover
feedback, and compact-height scrolling/settings behavior. These features remain
implemented against Stellaflix's existing provider, weather-radio, local-library,
queue, and playback modules rather than the upstream LX/local-only data model.

After the 2026-10-31 LX source alignment, music search and playback-URL
resolution are driven by the LX-compatible user-script host (`lx-source-host.js`)
and the bundled scrapers in `lx-search.js`; the per-platform account providers
were retired. The home information hierarchy and interactions are unchanged.

The combined application remains distributed under the repository's GNU GPL v3
license. Preserve this notice and the corresponding source when redistributing
modified builds.

## LX user-script source host and bundled scrapers

- Upstream: `Mineradio-LX-Music` 1.7.0 (a Mineradio fork carrying the LX Music
  user-API runtime)
- Declared license: `GPL-3.0-only`
- Port dates: 2026-10 batch T1–T16 (source host), 2026-10 batch T15.5a (scraper
  metadata routes)

`lx-source-host.js` runs user-supplied LX `user_api` scripts inside a Node.js
`vm` sandbox: script storage under the app user-data `sources/` directory,
URL/file/APIKEY import, availability checks, batch enable/disable/delete, a
priority-ordered fallback chain, quality-downgrade probing, and an LRU resolve
cache. `lx-search.js` ports the upstream no-cookie search scrapers (tx/wy/kw/kg/mg),
playlist search variants, ranking seeds, and the circuit-breaker/cooldown cache
semantics. Upstream Mineradio-specific storage paths were translated to this
application's own user-data identity; protocol constants (`LX_*` error prefixes,
source/action whitelists, endpoint signatures) are kept verbatim as protocol
vocabulary, not branding.

## Qishui Passport Web QR authentication (retired)

- Upstream: `Wx2yZx/Stellaflix-Qishui-QR-Login`
- Reference revision: `aaadaab7d011714f94fbe45b382ba8dcc7cf17b9`
- Declared license: `GPL-3.0-only`
- Port date: 2026-07-30
- Retirement date: 2026-10-31

Stellaflix ported only the official Passport Web QR authentication boundary:
an isolated hidden Electron security host, the Qishui web signing bootstrap,
QR creation and polling, account-session cookie persistence, and the official
second-verification UI when the service requests it. The upstream whole-project
installer was not run, and no application files were wholesale replaced.

This port was retired as a whole in the 2026-10-31 LX source alignment: the
platform login chain, `qishui-api.js`, and the `qishui-auth-v6/` web security
runtime were deleted, and the already-unreferenced `qishui-audio-decryptor/`
packaging entries were removed, so no Qishui credentials are collected or
stored. The record above is kept for provenance and license attribution only.

## Folia 本地播放器界面（public/vendor/folia）

- Upstream: Folia 0.8.2 — https://github.com/chthollyphile/folia-major
- Reference revision: 发布标签 `v0.8.2`（commit `2ac1f6262d2f9f342217ea7a0b3df5bf63c9f72b`）；产物侧出处见 `public/vendor/folia/STELLAFLIX-UPSTREAM.json`（含 `version` / `license` / `referenceRevision`，由 `vendor-src/stellaflix-folia/scripts/deploy-vendor.cjs` 写入）
- Declared license: `AGPL-3.0`
- 本批适配层位置: `vendor-src/stellaflix-folia/`（`src/stellaflix/**` + `vite.stellaflix.config.ts` + `scripts/` + `LICENSE`），构建配方与部署口径见该目录 `README.md`
- 历史: 0.7.16 / `d824c0b854e54d5411cb072092999823e9bd7071`（备份 `_backup-0.7.16/public-vendor-folia/`）→ 0.7.28 / `a44758bbc02929225ca7304b5a4c4580d7b4e87b`（Mineradio 2.5.1 中间母体，2026-11-14）→ 0.8.2（2026-12-06 以官方源码完整重建嵌入面）
- 桥接协议未变: 宿主 `public/js/modules/12-folia/*` 与产物之间的 `stellaflix-folia` v1 通道、request/response/event 三态信封、方法集与事件集保持；0.8.2 批次只按上游源码重建对等端与本地表面，不改协议。
- 黑屏根因与修复: 旧产物 CSS 缺 `.lattice-field` / `.lattice-world` / `.lattice-poster` 基础布局规则，海报卡全为 `position:static` 竖向堆叠，世界容器被撑到十几万像素高，相机停在空白区表现为整屏纯黑。修复为换回与 JS 匹配的完整 0.8.2 产物包（本地海报墙改有限网格，不再依赖无限 lattice 周期平铺），并加产物完整性回归：`tests/folia-static-surface.test.js` 扫描 `public/vendor/folia/assets/*.css` 断言上述三条 lattice 选择器存在。
- 出处口径: `STELLAFLIX-UPSTREAM.json` 为主出处记录（版本/许可/referenceRevision），`MINERADIO-UPSTREAM.json` 保留为 Mineradio 中间母体的历史记录；守卫测试改读前者，品牌改名豁免清单两份都含。

Folia 部分保持 AGPL-3.0，不重新标记为本仓许可；AGPL 对应源码以 `vendor-src/stellaflix-folia/` 形式随同批次分发。上游许可全文见 `vendor-src/stellaflix-folia/LICENSE` 与 `public/vendor/folia/LICENSE` / `public/vendor/folia/THIRD-PARTY-LICENSES.txt`。
