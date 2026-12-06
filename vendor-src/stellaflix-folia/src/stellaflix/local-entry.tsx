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
