// Stellaflix 嵌入面构建配置：以 Folia 0.8.2 上游为基座，只构建 iframe 内的本地播放器表面。
// 与上游 vite.config.ts 的差异：单入口、base './'、去掉 PWA/dev 代理插件、
// 以及 stellaflix 适配层重定向（见 src/stellaflix/redirects.ts）。
import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { commandPinyinPlugin } from './dev/pinyin/commandPinyinPlugin.mjs';
import { traditionalLocalePlugin } from './dev/i18n/traditionalLocalePlugin.mjs';
import { webSourcePlugin } from './dev/sources/webSourcePlugin.mjs';
import { icuFoliaDataPlugin } from './dev/icuFolia/icuFoliaDataPlugin.mjs';
import { nebbiaStrokesPlugin } from './dev/nebbia/nebbiaStrokesPlugin.mjs';
import { stellaflixRedirects } from './src/stellaflix/redirects.ts';

const root = path.resolve(__dirname);
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf-8'));

// 上游 stores/useVisualizerAssetStore → 嵌入面本地复刻：自持 restoreLocalVisualizerAssets，
// isLoading* 会收口为 false，stored* 派生对象 URL。相对路径引用由 stellaflixRedirects() 兜底。
const LOCAL_VISUALIZER_ASSET_STORE = path.resolve(root, './src/stellaflix/local/localVisualizerAssetStore.ts');

export default defineConfig({
  base: './',
  worker: { format: 'es' },
  build: {
    outDir: 'dist-stellaflix',
    rollupOptions: {
      input: { stellaflix: 'stellaflix.html' },
      output: {
        codeSplitting: {
          groups: [
            { name: 'three', test: /[\\/]node_modules[\\/]three[\\/]/ },
            {
              name: 'lucide-icons',
              test: /[\\/]node_modules[\\/]lucide-react[\\/]dist[\\/]esm[\\/]icons[\\/]/,
              minShareCount: 2,
            },
          ],
        },
        chunkFileNames(chunk) {
          return chunk.moduleIds.some((id) => id.includes('/node_modules/lucide-react/dist/esm/icons/'))
            && chunk.moduleIds.length === 1
            ? 'assets/folium-icons/[name]-[hash].js'
            : 'assets/[name]-[hash].js';
        },
      },
    },
  },
  plugins: [
    stellaflixRedirects(),
    commandPinyinPlugin(),
    traditionalLocalePlugin(),
    webSourcePlugin(),
    icuFoliaDataPlugin(),
    nebbiaStrokesPlugin(),
    react(),
  ],
  define: {
    __COMMIT_HASH__: JSON.stringify('stellaflix-local'),
    __GIT_BRANCH__: JSON.stringify('main'),
    __BUILD_REPO__: JSON.stringify(''),
    __BUILD_COMMIT__: JSON.stringify(''),
    __BUILD_KIND__: JSON.stringify('stellaflix-local-player'),
    __BUILD_HOST__: JSON.stringify('stellaflix'),
    __APP_VERSION__: JSON.stringify(pkg.version),
    __APP_VERSION_LABEL__: JSON.stringify(`${pkg.version}-stellaflix`),
    __APP_RELEASE_CHANNEL__: JSON.stringify('stellaflix'),
    __DOCKER_STACK_VERSION__: JSON.stringify(''),
  },
  resolve: {
    alias: {
      '@': path.resolve(root, './src'),
      '@folia/folium-source-kit': path.resolve(root, './packages/folium-source-kit/src/index.ts'),
      // vite alias：把上游 store 换成本地实现（面板读的 isLoading*/ *Image 都来自这里）。
      '@/stores/useVisualizerAssetStore': LOCAL_VISUALIZER_ASSET_STORE,
    },
  },
});
