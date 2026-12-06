// stellaflix 适配层重定向：按「解析后的绝对路径」把上游模块换成本地实现。
//   ① services/db（分析文件内）→ 本地内存分析缓存；
//   ② stores/useVisualizerAssetStore → local/localVisualizerAssetStore.ts
//      （自持 restore + stored* 派生，isLoading 能收口）；
//   ③ services/{cappellaAvatarPack,cappellaEmojiPack,monetBackgroundImage,monetPortraitImage}
//      → local/localVisualAssetServices.ts（读写走独立视觉资产库，不落宿主缓存）。
// 相对路径与 `@/` 前缀两种引用都覆盖（vite alias 只认原始说明符，拦不住相对引用）。
import path from 'node:path';
import type { Plugin } from 'vite';

const ANALYSIS_CACHE = path.resolve(__dirname, 'local/analysis-cache.ts');
const UPSTREAM_DB = path.resolve(__dirname, '../services/db.ts');
const ANALYSIS_FILES = new Set([
  path.resolve(__dirname, '../services/analysis/drumHits.ts'),
  path.resolve(__dirname, '../services/analysis/vocalEnvelope.ts'),
]);

const LOCAL_VISUALIZER_ASSET_STORE = path.resolve(__dirname, 'local/localVisualizerAssetStore.ts');
const UPSTREAM_VISUALIZER_ASSET_STORE = path.resolve(__dirname, '../stores/useVisualizerAssetStore');

const LOCAL_ASSET_SERVICES = path.resolve(__dirname, 'local/localVisualAssetServices.ts');
const UPSTREAM_ASSET_SERVICES = new Set(
  ['cappellaAvatarPack', 'cappellaEmojiPack', 'monetBackgroundImage', 'monetPortraitImage']
    .map(name => path.resolve(__dirname, `../services/${name}`)),
);

export function stellaflixRedirects(): Plugin {
  return {
    name: 'stellaflix-redirects',
    enforce: 'pre',
    resolveId(source, importer) {
      if (!importer) return null;

      if (ANALYSIS_FILES.has(importer)) {
        if (source === '@/services/db') return ANALYSIS_CACHE;
        if (!source.startsWith('.')) return null;
        const target = path.resolve(path.dirname(importer), source);
        if (target === UPSTREAM_DB) return ANALYSIS_CACHE;
        return null;
      }

      // `@/` 前缀引用：直接比对解析后的上游路径。
      if (source.startsWith('@/')) {
        const upstream = path.resolve(__dirname, '..', source.slice(2));
        if (upstream === UPSTREAM_VISUALIZER_ASSET_STORE) return LOCAL_VISUALIZER_ASSET_STORE;
        if (UPSTREAM_ASSET_SERVICES.has(upstream)) return LOCAL_ASSET_SERVICES;
        return null;
      }

      if (!source.startsWith('.')) return null;
      const target = path.resolve(path.dirname(importer), source);
      if (target === UPSTREAM_VISUALIZER_ASSET_STORE) return LOCAL_VISUALIZER_ASSET_STORE;
      if (UPSTREAM_ASSET_SERVICES.has(target)) return LOCAL_ASSET_SERVICES;
      return null;
    },
  };
}
