// 嵌入面「视觉效果」设置面板（vendor 的 VisualSettings.tsx 重建，按上游 0.8.2 契约对齐）。
//
// 0.8.2 不再有扁平的 ${mode}Tuning / on${mode}TuningChange 面板 prop：renderSettingsPanel 只认
//   { t, isDaylight, theme, controlCardBg, rangeInputClass, tuning, onTuningChange, settings }
// 其中 settings 是 settings store 的 VisualizerTuningSettings 快照：当前样式的 tuning/setter/
// resetter 由 store 按各 tuning.ts 的声明自动装配，6 个资产动作键（Monet 肖像 + Cappella 表情包/
// 头像）也由 store 从 portraitUpload.ts / customPacks.ts 装出来。
// 因此这里不自己拼一份平行状态，而是：
//   ① 读 selectVisualizerSettingsSnapshot() 拿到 store 字段；
//   ② 用上游 useTuningDrafts 做滑杆草稿（按住只显示、松手才落盘）；
//   ③ 组出 panelProps 三件 + 6 个动作键交给当前样式的 renderSettingsPanel。
import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import { selectVisualizerSettingsSnapshot, useVisualizerSettingsStore } from '@/stores/useVisualizerSettingsStore';
import { getVisualizerModeLabel, getVisualizerRegistryEntry, VISUALIZER_REGISTRY } from '@/components/visualizer/registry';
import { useTuningDrafts } from '@/components/visualizer/window/useTuningDrafts';
import type { VisualizerTuningSettings } from '@/components/visualizer/tuningDefinition';
import { DEFAULT_THEME } from '@/services/baseThemes';
import type { VisualizerMode } from '@/types';
import { LOCAL_PLAYER_I18N_NAMESPACE } from './localPlayerI18n';
import { readLocalVisualPreferences } from './localSettings';

type Fields = Record<string, unknown>;

interface LocalVisualSettingsProps {
    onClose: () => void;
}

export const LocalVisualSettings: React.FC<LocalVisualSettingsProps> = ({ onClose }) => {
    const { t } = useTranslation();
    const { t: lt } = useTranslation(LOCAL_PLAYER_I18N_NAMESPACE);

    // 上游 settings store 的全量字段（含各样式 tuning/handleSet*/handleReset* 与 6 个资产动作键）。
    const settings = useVisualizerSettingsStore(useShallow(selectVisualizerSettingsSnapshot)) as VisualizerTuningSettings & Fields;
    const visualizerMode = useVisualizerSettingsStore(state => state.visualizerMode);
    const handleSetVisualizerMode = useVisualizerSettingsStore(state => state.handleSetVisualizerMode);

    const isDaylight = useMemo(() => readLocalVisualPreferences().daylight === true, []);
    const drafts = useTuningDrafts(settings);
    const draft = drafts.styleDraft(visualizerMode);
    const entry = getVisualizerRegistryEntry(visualizerMode);

    const modeTitle = visualizerMode.charAt(0).toUpperCase() + visualizerMode.slice(1);

    /*
     * settings 契约对象：store 快照已经带了当前样式的 `${mode}Tuning` /
     * `handleSet${Mode}Tuning` / `handleReset${Mode}Tuning`（tuningFields 自动装配），
     * 这里用草稿值覆盖 tuning 字段，并把 6 个资产动作键显式列出，保证面板拿到的名字齐。
     */
    const tuningSettings = {
        ...settings,
        [`${visualizerMode}Tuning`]: draft.tuning,
        [`handleSet${modeTitle}Tuning`]: (patch: object) => draft.change(patch),
        [`handleReset${modeTitle}Tuning`]: () => draft.reset?.(),
        handleUploadMonetPortraitImage: settings.handleUploadMonetPortraitImage,
        handleClearMonetPortraitImage: settings.handleClearMonetPortraitImage,
        handleImportCustomCappellaEmojiPack: settings.handleImportCustomCappellaEmojiPack,
        handleClearCustomCappellaEmojiPack: settings.handleClearCustomCappellaEmojiPack,
        handleImportCustomCappellaAvatar: settings.handleImportCustomCappellaAvatar,
        handleClearCustomCappellaAvatar: settings.handleClearCustomCappellaAvatar,
    } as unknown as VisualizerTuningSettings;

    // renderSettingsPanel 的三件：tuning / onTuningChange / settings（外加 0.8.2 的四个外观入参）。
    const panelProps = {
        t,
        isDaylight,
        theme: DEFAULT_THEME,
        controlCardBg: 'rgba(255, 255, 255, 0.04)',
        rangeInputClass: 'local-setting-range',
        tuning: draft.tuning,
        onTuningChange: (patch: object) => draft.change(patch),
        settings: tuningSettings,
        onSliderPointerDown: drafts.onSliderPointerDown,
        onSliderCommit: drafts.onSliderCommit,
    };

    const panel = entry.renderSettingsPanel?.(panelProps);

    return (
        <aside className="local-settings local-glass" data-testid="local-visual-settings">
            <div className="local-panel-title">
                <strong>{lt('visuals')}</strong>
                <div>
                    <button
                        type="button"
                        aria-label={lt('reset')}
                        title={lt('reset')}
                        onClick={() => draft.reset?.()}
                    >
                        {lt('reset')}
                    </button>
                    <button type="button" aria-label={lt('close')} onClick={onClose}>
                        {lt('close')}
                    </button>
                </div>
            </div>
            <div className="local-settings-body">
                <label className="local-setting">
                    <span>{lt('visuals')}</span>
                    <select
                        aria-label={lt('visuals')}
                        data-testid="local-visual-mode"
                        value={visualizerMode}
                        onChange={event => handleSetVisualizerMode(event.target.value as VisualizerMode)}
                    >
                        {VISUALIZER_REGISTRY.map(option => (
                            <option key={option.mode} value={option.mode}>
                                {getVisualizerModeLabel(option.mode, key => t(key))}
                            </option>
                        ))}
                    </select>
                </label>
                {panel ?? <p className="local-settings-empty">{t('options.lyricStyleNoOptions')}</p>}
            </div>
        </aside>
    );
};

export default LocalVisualSettings;
