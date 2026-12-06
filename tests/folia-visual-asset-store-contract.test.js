'use strict';
/*
 * tests/folia-visual-asset-store-contract.test.js — 嵌入面「用户上传视觉资产」契约守卫。
 *
 * 存在理由（2026-11-15 用户实测发现）：莫奈面板的「上传肖像图 / 清空肖像图」和「自定义图片」选项
 * 全是灰的，Cappella（群唱）面板的头像/表情包导入按钮同样点不动。根因是两套状态没打通：
 *   ① 0.7.28 的面板与渲染层只读 stores/useVisualizerAssetStore（*Image / isLoading*）；
 *   ② 完整应用由 hooks/useAppPreferences 在挂载时把存档读回 store 并把 isLoading 置 false，
 *      嵌入面不加载那个 hook —— isLoading 永远停在初始 true，上传按钮因此永久 disabled；
 *   ③ 适配层的上传/清空只写自己的 React state，从不写那个 store —— 就算 loading 收口了，
 *      *Image 也永远为 null，清空按钮与「自定义」选项照样禁用。
 * 本仓的做法是把上游 store 经 vite alias 换成 src/mineradio/local/localVisualizerAssetStore.ts
 * （自持 restore + stored→对象 URL 派生），并让 useLocalVisualAssets 只写那个 store。
 * 本守卫把这条链路钉住：上游字段改名、alias 丢失、hook 退回自持 state，都会在构建期红，
 * 而不是等用户点开面板才发现按钮点不动。
 *
 * 参照文件路径：环境变量 FOLIA_VENDOR_SRC 优先，缺省
 *   <repo>/vendor-src/stellaflix-folia（0.8.2 批次适配层对应源码，随仓分发）。
 * 该目录缺失时依赖参照的用例 t.skip()；产物侧用例始终真跑。
 *
 * 0.8.2 契约：上游 store 仍由面板/渲染层按名取用，但嵌入构建经 vite alias +
 * redirects（enforce:'pre'）把 `@/stores/useVisualizerAssetStore` 与四个资产 service
 * 换成本地实现；本地 store 字段逐字复刻上游，并自持 restore + stored*→对象 URL 派生。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SRC_ENV_VAR = 'FOLIA_VENDOR_SRC';
// 0.8.2 批次：适配层对应源码随仓落在 vendor-src/stellaflix-folia（相对仓库根）。
const SRC_DEFAULT = path.join(ROOT, 'vendor-src', 'stellaflix-folia');
const VENDOR_SRC = process.env[SRC_ENV_VAR] || SRC_DEFAULT;
const LOCAL_STORE = path.join(VENDOR_SRC, 'src/stellaflix/local/localVisualizerAssetStore.ts');
const ASSET_SERVICES = path.join(VENDOR_SRC, 'src/stellaflix/local/localVisualAssetServices.ts');
const VITE_CONFIG = path.join(VENDOR_SRC, 'vite.stellaflix.config.ts');
const REDIRECTS = path.join(VENDOR_SRC, 'src/stellaflix/redirects.ts');
const BUILD_MANIFEST = path.join(ROOT, 'public/vendor/folia/local-player-build.json');
const BUNDLE = path.join(ROOT, 'public/vendor/folia/assets');

const readIfPresent = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);

/**
 * 上游 0.8.2 stores/useVisualizerAssetStore 的 VisualizerAssetState 字段基准
 * （12 个状态/加载字段 + 12 个 setter，逐字取自上游源码）。本地实现必须逐个复刻，
 * 面板按名取用，缺一个就是 undefined。
 */
const EXPECTED_UPSTREAM_KEYS = [
  'storedCappellaEmojiPack', 'cappellaCustomEmojiImages', 'isLoadingCappellaCustomEmojiPack',
  'storedCappellaAvatarPack', 'cappellaCustomAvatarImages', 'isLoadingCappellaCustomAvatarPack',
  'storedMonetBackgroundImage', 'monetBackgroundImage', 'isLoadingMonetBackgroundImage',
  'storedMonetPortraitImage', 'monetPortraitImage', 'isLoadingMonetPortraitImage',
  'setStoredCappellaEmojiPack', 'setCappellaCustomEmojiImages', 'setIsLoadingCappellaCustomEmojiPack',
  'setStoredCappellaAvatarPack', 'setCappellaCustomAvatarImages', 'setIsLoadingCappellaCustomAvatarPack',
  'setStoredMonetBackgroundImage', 'setMonetBackgroundImage', 'setIsLoadingMonetBackgroundImage',
  'setStoredMonetPortraitImage', 'setMonetPortraitImage', 'setIsLoadingMonetPortraitImage',
];

test('① 本地 store 复刻上游 store 的全部字段与 setter（基准清单取自上游 0.8.2）', (t) => {
  const local = readIfPresent(LOCAL_STORE);
  if (!local) { t.skip('缺少本地 store 源码'); return; }
  const missing = EXPECTED_UPSTREAM_KEYS.filter(key => !new RegExp(`\\b${key}\\b`).test(local));
  assert.deepEqual(missing, [], `本地 localVisualizerAssetStore 缺上游字段：${missing.join(', ')}`
    + ' —— 面板按名取它会拿到 undefined（上传按钮 / 清空按钮 / 「自定义」选项失效）');
});

test('② 本地 store 自持 restore：四组资产读档且把 isLoading 收口为 false', (t) => {
  const local = readIfPresent(LOCAL_STORE);
  if (!local) { t.skip('缺少本地 store 源码'); return; }
  for (const key of ['cappella_custom_emoji_pack', 'cappella_custom_avatar', 'monet_background_image', 'monet_portrait_image']) {
    assert.match(local, new RegExp(`['"\`]${key}['"\`]`), `本地 store 不认资产键 ${key}`);
  }
  // 关键回归点：restore 必须把四个 loading 置 false，否则上传按钮永久禁用（用户实测的故障）。
  assert.match(local, /isLoadingCappellaCustomEmojiPack\s*,\s*false|false as never|setIsLoading\w+\(false\)/,
    '本地 store 没有把资产 loading 收口为 false');
  assert.match(local, /restoreLocalVisualizerAssets/, '缺少 restore 入口，嵌入面永远不会读回已保存的图');
});

test('③ vite 把上游 useVisualizerAssetStore 换成本地实现', (t) => {
  const config = readIfPresent(VITE_CONFIG);
  if (!config) { t.skip('缺少 vite.stellaflix.config.ts'); return; }
  assert.match(config, /stores\/useVisualizerAssetStore/,
    '嵌入构建不再替换 useVisualizerAssetStore —— 面板会读上游 store，isLoading 永远为 true');
  assert.match(config, /localVisualizerAssetStore/,
    'alias 没有指向本地实现 localVisualizerAssetStore.ts');
});

test('④ 相对/@ 两种引用都被重定向到本地 store 与资产 service（上传链路只有一份真源）', (t) => {
  const redirects = readIfPresent(REDIRECTS);
  const services = readIfPresent(ASSET_SERVICES);
  if (!redirects || !services) { t.skip('缺少 redirects.ts 或 localVisualAssetServices.ts'); return; }
  // vite alias 只认原始说明符，拦不住相对引用；redirects（enforce:'pre'）必须兜底。
  assert.match(redirects, /stores\/useVisualizerAssetStore/,
    'redirects 未覆盖上游 store 的相对/@ 引用 —— 会出现两份真源');
  assert.match(redirects, /localVisualizerAssetStore/,
    'redirects 没有指向本地实现 localVisualizerAssetStore.ts');
  assert.match(redirects, /localVisualAssetServices/,
    'redirects 未把四个上游资产 service 换成本地实现');
  // 本地 service 是存储唯一落点：不再写上游 services/db。
  assert.doesNotMatch(services, /from\s+['"][^'"]*services\/db/,
    '本地资产 service 仍引用上游 services/db（会污染宿主缓存）');
});

test('⑤ 产物含四组资产键，且 store 模块真的进了包', (t) => {
  const manifest = readIfPresent(BUILD_MANIFEST);
  if (!manifest || !fs.existsSync(BUNDLE)) { t.skip('产物缺失，先执行 node scripts/gen-manifest.cjs <checkoutRoot> 与 deploy-vendor.cjs'); return; }
  const scope = JSON.parse(manifest);
  assert.ok(scope.modules.some(id => /src\/stellaflix\/local\/localVisualizerAssetStore\.ts$/.test(id)),
    '产物模块清单里没有本地资产 store —— alias 没生效或构建过期');
  const chunks = fs.readdirSync(BUNDLE).filter(name => name.endsWith('.js'));
  const text = chunks.map(name => fs.readFileSync(path.join(BUNDLE, name), 'utf8')).join('\n');
  for (const key of ['cappella_custom_emoji_pack', 'cappella_custom_avatar', 'monet_background_image', 'monet_portrait_image']) {
    assert.ok(text.includes(key), `产物里找不到资产键 ${key}`);
  }
});
