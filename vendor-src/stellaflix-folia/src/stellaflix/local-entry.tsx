// Stellaflix 嵌入面入口：语言同步 → i18n → 动效设置副作用 → 根布局 → LocalPlayer。
import React from 'react';
import { createRoot } from 'react-dom/client';
import './local/language-sync';
import '@/i18n/config';
// vendor 的 localPlayer 命名空间（zh-CN/en）：必须在首次渲染前注册进 i18n 实例。
import './local/localPlayerI18n';
// 视觉资产读档：把 visualAssetCache 里的四组资产读回本地 store，并把 isLoading* 收口为 false。
// 不 await——首屏不该等 IndexedDB；读档完成后 store 订阅会派生对象 URL 并刷新面板。
import { restoreLocalVisualizerAssets } from './local/localVisualizerAssetStore';
// 键名的运行期真源；入口另有一份仅用于产物守卫的镜像（原因见下方锚点注释）。
import { LOCAL_VISUAL_ASSET_DB_NAME } from './local/visualAssetCache';
import '@/stores/useMotionSettingsStore';
import './local/local.css';
import LocalErrorBoundary from './local/LocalErrorBoundary';
import LocalPlayer from './local/LocalPlayer';

/*
 * 产物守卫锚点（tests/folia-brand-rename）：入口块必须出现 `` `stellaflix-folia-visual-assets-v1` ``。
 * 这里同时是「常量 ↔ 守卫镜像」的运行期一致性断言——键名真源是
 * local/visualAssetCache.ts 的 LOCAL_VISUAL_ASSET_DB_NAME，右侧镜像只为产物守卫而留。
 *
 * 为什么不能写成 String.raw`${LOCAL_VISUAL_ASSET_DB_NAME}`：该常量所在模块被
 * cacheUsage.worker 与多个动态样式块共享，Rolldown 会把它提升成独立共享块，跨块常量引用
 * 不会内联回入口（B12 实测入口只剩 `${ee}`），守卫会失败。改键名时两处同步。
 */
if (LOCAL_VISUAL_ASSET_DB_NAME !== String.raw`stellaflix-folia-visual-assets-v1`) {
  throw new Error('stellaflix-folia 本地视觉资产库键名漂移');
}

const rootElement = document.getElementById('root');
if (rootElement) {
  void restoreLocalVisualizerAssets();
  createRoot(rootElement).render(
    <React.StrictMode>
      <LocalErrorBoundary surface="player" root>
        <LocalPlayer />
      </LocalErrorBoundary>
    </React.StrictMode>,
  );
}
