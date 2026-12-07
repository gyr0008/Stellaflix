// 顶部工具行（旧表面命名：LocalLatticeTools）。
//
// 位置：拖拽条（宿主 #desktop-titlebar 高 44px）下方，top:54px。
// 内容三件：
//   ① 视图切换（海报墙 / 蜂窝网格）；
//   ② 特效图标格：直接迭代上游 VISUALIZER_REGISTRY，点击即调 store 的 handleSetVisualizerMode
//      （与设置面板里的下拉同一动作，这里用图标格而不是 select，贴合旧表面形态）；
//   ③ 设置齿轮：打开 LocalVisualSettings 的唯一可达入口。
import React, { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { Hexagon, LayoutGrid, SlidersHorizontal } from 'lucide-react';
import { VISUALIZER_REGISTRY, getVisualizerModeLabel } from '@/components/visualizer/registry';
import { useVisualizerSettingsStore } from '@/stores/useVisualizerSettingsStore';
import type { VisualizerMode } from '@/types';
import { LOCAL_PLAYER_I18N_NAMESPACE } from './localPlayerI18n';

/** 墙面视图：posters=上游 PosterWall（原形态）；records=自绘蜂窝网格。 */
export type LatticeWallView = 'posters' | 'records';

export interface LocalLatticeToolsProps {
    view: LatticeWallView;
    onViewChange: (view: LatticeWallView) => void;
    onOpenSettings: () => void;
}

// 与各模式 entry.tsx 里 glyph 的画框参数保持一致（modeGlyphs.tsx 的 GLYPH_FRAME）。
const GLYPH_FRAME = {
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.6,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
} as const;

export function LocalLatticeTools({
    view,
    onViewChange,
    onOpenSettings,
}: LocalLatticeToolsProps) {
    const { t } = useTranslation();
    const { t: lt } = useTranslation(LOCAL_PLAYER_I18N_NAMESPACE);
    const visualizerMode = useVisualizerSettingsStore(state => state.visualizerMode);
    const handleSetVisualizerMode = useVisualizerSettingsStore(state => state.handleSetVisualizerMode);

    const selectMode = useCallback((mode: VisualizerMode) => {
        if (mode === visualizerMode) return;
        // 与设置面板的下拉走同一个 store action（写 localStorage + 关随机轮换 + 提示）。
        handleSetVisualizerMode(mode);
    }, [handleSetVisualizerMode, visualizerMode]);

    return (
        <div
            className="local-lattice-tools"
            data-testid="local-lattice-tools"
            role="toolbar"
            aria-label={lt('visuals')}
        >
            <div className="local-tools-group" data-testid="local-view-switch" role="group">
                <button
                    type="button"
                    className={`local-tool-view${view === 'posters' ? ' is-active' : ''}`}
                    data-testid="local-view-posters"
                    aria-pressed={view === 'posters'}
                    title={lt('posterWall')}
                    onClick={() => onViewChange('posters')}
                >
                    <LayoutGrid size={14} />
                    <span>{lt('posterWall')}</span>
                </button>
                <button
                    type="button"
                    className={`local-tool-view${view === 'records' ? ' is-active' : ''}`}
                    data-testid="local-view-records"
                    aria-pressed={view === 'records'}
                    title={lt('hexGrid')}
                    onClick={() => onViewChange('records')}
                >
                    <Hexagon size={14} />
                    <span>{lt('hexGrid')}</span>
                </button>
            </div>

            <span className="local-tools-sep" />

            <div className="local-tools-effects" data-testid="local-visualizer-modes" role="group" aria-label={lt('effects')}>
                {VISUALIZER_REGISTRY.map(entry => {
                    const active = entry.mode === visualizerMode;
                    const label = getVisualizerModeLabel(entry.mode, key => t(key));
                    return (
                        <button
                            key={entry.mode}
                            type="button"
                            className={`local-tool-btn${active ? ' is-active' : ''}`}
                            data-testid={`local-visualizer-mode-${entry.mode}`}
                            aria-pressed={active}
                            aria-label={label}
                            title={label}
                            onClick={() => selectMode(entry.mode)}
                        >
                            <svg width={16} height={16} {...GLYPH_FRAME} aria-hidden="true" focusable="false">
                                {entry.glyph}
                            </svg>
                        </button>
                    );
                })}
            </div>

            <span className="local-tools-sep" />

            <button
                type="button"
                className="local-tool-btn"
                data-testid="local-open-visual-settings"
                aria-label={lt('visuals')}
                title={lt('visuals')}
                onClick={onOpenSettings}
            >
                <SlidersHorizontal size={16} />
            </button>
        </div>
    );
}

export default LocalLatticeTools;
