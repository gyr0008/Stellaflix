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
import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import { selectVisualizerSettingsSnapshot, useVisualizerSettingsStore } from '@/stores/useVisualizerSettingsStore';
import { getVisualizerModeLabel, getVisualizerRegistryEntry, VISUALIZER_REGISTRY } from '@/components/visualizer/registry';
import { useTuningDrafts } from '@/components/visualizer/window/useTuningDrafts';
import type { VisualizerTuningSettings } from '@/components/visualizer/tuningDefinition';
import { DAYLIGHT_THEME, DEFAULT_THEME } from '@/services/baseThemes';
import { PlayerState, type VisualizerMode } from '@/types';
// 官方「设置 → 外观 → 歌词样式」行：步进箭头 + 可展开的模式选择格（B11 起用它取代自研 select）。
import ModeStepperRow from '@/components/panelTab/controls/ModeStepperRow';
import { useVisualizerModeStepper } from '@/hooks/useVisualizerModeStepper';
import {
    drawLyricStyleChoice,
    drawLyricStyleChoiceGlyph,
    RANDOM_VISUALIZER_CHOICE,
    selectLyricStyleChoice,
} from '@/components/visualizer/random/lyricStyleChoices';
// B12：小图改为官方实时预览——与设置页同一套 LyricPreviewProvider 时钟/主题链。
import { LyricPreviewProvider, type LyricPreviewLook } from '@/components/visualizer/preview/LyricPreviewContext';
import { usePreviewClock } from '@/components/visualizer/preview/usePreviewClock';
import { panelMakesImages } from '@/components/panelTab/controls/panelPictures';
import { useVisualizerTunings } from '@/components/visualizer/useVisualizerTunings';
import { useVisualizerBackgroundConfig } from '@/components/visualizer/useVisualizerBackgroundConfig';
import { useTypographySettingsStore } from '@/stores/useTypographySettingsStore';
import { selectDisplayPlayerState, usePlaybackStore } from '@/stores/usePlaybackStore';
import { settingsTokens } from '@/components/modal/settings/kit/kitTheme';
import type { PictureState } from '@/components/modal/settings/kit';
import { LOCAL_PLAYER_I18N_NAMESPACE } from './localPlayerI18n';
import { readLocalVisualPreferences } from './localSettings';

type Fields = Record<string, unknown>;

/*
 * 上游 AppearanceSection 直接把官方 drawLyricStyleChoice* 当稳定引用交给 ModeStepperRow：
 * PictureGrid 的每个 Tile 是 memo，picture/glyph 引用一变就会让 19 个 tile 全部重渲染。
 * 本面的 Value 是 string，故用模块级包装（每次渲染都是同一函数身份），不要写成内联箭头。
 */
const renderLocalModeGlyph = (mode: string) => drawLyricStyleChoiceGlyph(mode as VisualizerMode);
const renderLocalModePicture = (mode: string, state: PictureState) => (
    drawLyricStyleChoice(mode as VisualizerMode, state)
);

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

    // 官方外观区的「歌词样式」行：同一个 registry 顺序 + 「随机」选项，步进/选择都走上游
    // useVisualizerModeStepper / selectLyricStyleChoice（与设置页完全同一套动作）。
    const randomEnabled = useVisualizerSettingsStore(state => state.randomVisualizerModePerSong);
    const visualizerOptions = useMemo(() => ([
        ...VISUALIZER_REGISTRY.map(option => ({
            value: option.mode as string,
            label: getVisualizerModeLabel(option.mode, key => t(key)),
        })),
        { value: RANDOM_VISUALIZER_CHOICE, label: t('ui.visualizerRandom') },
    ]), [t]);
    const stepVisualizerMode = useVisualizerModeStepper(visualizerOptions.map(option => option.value as VisualizerMode));
    const [isModePickerOpen, setIsModePickerOpen] = useState(false);

    /*
     * 官方实时预览链（B12）：与设置页 AppearanceSection 同一条链——
     * usePreviewClock 的样例时钟只在选择器开着时走；主题/调校/字号/背景都取官方 store，
     * 小图由官方 drawLyricStyleChoice → LyricStylePicture 真画样式（不再用字形降级）。
     * 嵌入面没有「切歌换主题」的歌级主题，主题仅由本面的日光偏好决定，故直接取当前主题。
     */
    const previewClock = usePreviewClock({ mode: visualizerMode, paused: !isModePickerOpen });
    const previewTunings = useVisualizerTunings();
    const lyricsFontScale = useTypographySettingsStore(state => state.lyricsFontScale);
    const pictureLook = useMemo<LyricPreviewLook>(
        () => ({ visualizerTunings: previewTunings, lyricsFontScale }),
        [previewTunings, lyricsFontScale],
    );
    const pictureBackground = useVisualizerBackgroundConfig();
    const isPlaying = usePlaybackStore(state => selectDisplayPlayerState(state) === PlayerState.PLAYING);
    const pictureTheme = useMemo(() => (isDaylight ? DAYLIGHT_THEME : DEFAULT_THEME), [isDaylight]);

    return (
        <aside
            className="local-settings local-glass st-window"
            data-testid="local-visual-settings"
            style={settingsTokens(isDaylight)}
        >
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
                {/*
                  官方模式选择行（步进箭头 + 展开小图格）。B12 起小图走官方实时预览：
                  外层 LyricPreviewProvider 提供样例时钟/主题/调校，renderPicture 直接用官方
                  drawLyricStyleChoice（内部是 LyricStylePicture，真画样式而不是字形）。
                  PickerMoreButton 在上游是「去完整设置」；本抽屉本身就是完整设置面，没有更深一层，
                  所以标签用「关闭」、动作就是关抽屉（先收小图格再关抽屉），避免留下名为 visuals 却只是关闭的误导。
                */}
                <LyricPreviewProvider
                    clock={previewClock}
                    theme={pictureTheme}
                    isDaylight={isDaylight}
                    look={pictureLook}
                    background={pictureBackground}
                    making={panelMakesImages({ playing: isPlaying, pickerOpen: isModePickerOpen })}
                >
                    <ModeStepperRow<string>
                        value={randomEnabled ? RANDOM_VISUALIZER_CHOICE : visualizerMode}
                        options={visualizerOptions}
                        onSelect={mode => selectLyricStyleChoice(mode as VisualizerMode, handleSetVisualizerMode)}
                        onStep={stepVisualizerMode}
                        renderGlyph={renderLocalModeGlyph}
                        renderPicture={renderLocalModePicture}
                        caption={t('ui.animationMode')}
                        moreLabel={lt('close')}
                        onOpenMore={onClose}
                        open={isModePickerOpen}
                        onOpenChange={setIsModePickerOpen}
                    />
                </LyricPreviewProvider>
                {panel ?? <p className="local-settings-empty">{t('options.lyricStyleNoOptions')}</p>}
            </div>
        </aside>
    );
};

export default LocalVisualSettings;
