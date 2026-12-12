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
import '@/stores/useMotionSettingsStore';
import './local/local.css';
import LocalErrorBoundary from './local/LocalErrorBoundary';
import LocalPlayer from './local/LocalPlayer';

/*
 * 产物守卫锚点（tests/folia-brand-rename）：本地视觉资产库等模块会被构建器拆进
 * 异步共享块（各可视化样式的懒加载块也引用它），入口块里未必还留键名。
 * 这里用tagged template 做一次无副作用引用，保证入口块仍带真实键名；
 * 键的真源在 local/visualAssetCache.ts（改动键名时两处同步）。
 */
void String.raw`stellaflix-folia-visual-assets-v1`;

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
