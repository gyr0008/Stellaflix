// 本地可视化舞台（旧表面命名：LocalVisualStage）。
//
// 挂载上游 0.8.2 原版 VisualizerRenderer，按 VisualizerSharedProps 真实契约接线：
//   mode                ← 上游 useVisualizerSettingsStore.visualizerMode（工具行/设置面板写的就是它）
//   currentTime         ← 现有平滑歌词时钟（useLocalPlayer 的 lyricCurrentTime）
//   duration/paused     ← 宿主 state
//   currentLineIndex    ← 由 lyricCurrentTime 变化时按现有歌词映射重算
//   lines               ← 现有宿主歌词映射（host lyrics → 上游 Line）
//   theme/subtitleTheme ← 按 types.ts Theme 构造（深色取 DEFAULT_THEME，日光取 DAYLIGHT_THEME）
//   audioPower/audioBands ← bridge/audioStream 的分频内存环；无真实 PCM 时用墙钟呼吸近似
//   coverUrl/seed/song* ← currentSong
//   visualizerTunings / onVisualizerTuningChange / monet·cappella 资产
//                       ← 上游 tuning store + 本地视觉资产 store
//
// 挂载层级：作为 .lattice-root 的第一个子节点（根背景先画、舞台铺满其上），
// PosterWall 的 DOM 序更靠后仍在舞台上；容器 pointer-events:none，墙卡点击优先。
// 渲染失败由自带 ErrorBoundary 降级为「无背景」，不白屏。
import React, { useEffect, useMemo, useState } from 'react';
import { motionValue, type MotionValue } from 'framer-motion';
import VisualizerRenderer from '@/components/visualizer/VisualizerRenderer';
import { recordDiagnostic } from './diagnostics';
import { NO_LYRIC_LINES } from '@/utils/lyrics/noLyricLines';
import { findLatestActiveLineIndex } from '@/utils/appPlaybackHelpers';
import { DEFAULT_THEME, DAYLIGHT_THEME } from '@/services/baseThemes';
import type { AudioBands as AudioBandSignals, Theme, VisualizerMode } from '@/types';
import type { SongResult } from '@/types';
import type { Line } from '@/types';
import { getVisualizerTuning } from '@/components/visualizer/tuningRegistry';
import { useVisualizerSettingsStore } from '@/stores/useVisualizerSettingsStore';
import { useThemeSettingsStore } from '@/stores/useThemeSettingsStore';
import { useVisualizerTunings } from '@/components/visualizer/useVisualizerTunings';
import { useVisualizerStyleAssets } from '@/components/visualizer/useVisualizerStyleAssets';
import { useVisualizerBackgroundConfig } from '@/components/visualizer/useVisualizerBackgroundConfig';
import { getLatestAudioFrame, resolveAudioBands } from './audioStream';

/** 舞台 Props：数据面由 LocalPlayer 从现有 Hook 注入，模式/调校/资产由本组件读 store。 */
export interface LocalVisualStageProps {
    /** 现有平滑播放时钟（VisualizerRenderer 用它推进歌词与动画）。 */
    currentTime: MotionValue<number>;
    /** 现有歌词时钟：currentLineIndex 跟它走，保证切行与宿主一致。 */
    lyricCurrentTime: MotionValue<number>;
    duration: number;
    paused: boolean;
    lines: Line[];
    isDaylight: boolean;
    currentSong: SongResult | null;
    /**
     * 当前歌词请求/回执对应的 trackId（含空行回执）；无则为空串。
     * 只读镜像给 data-lyric-track-id，供探针与报障定位「行数属于哪首」。
     */
    lyricTrackId?: string;
    /**
     * 歌词可达性状态：idle=无当前曲；loading=取词中/未知；loaded=已有非空行；
     * empty=宿主确认无词。只读镜像给 data-lyric-state，供探针区分「还没取到」与「宿主也没有」。
     */
    lyricState?: 'idle' | 'loading' | 'loaded' | 'empty';
}

const clamp01 = (value: number) => Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));

/**
 * 音频信号来源：优先消费宿主 `audio` 事件落下的分频内存环（bridge/audioStream）。
 *
 * 宿主没在播或没有 analyser 时内存环是空的，此时多数样式会画成近乎静止的画面。
 * 为了让「切换样式可见」在嵌入面成立，这里补一路墙钟「呼吸」近似（低频正弦错相），
 * 仅在没有新鲜 FFT 帧时启用；一旦真实帧到来立即让位给真实能量，不做任何新的音频引擎。
 */
const useLocalVisualizerAudio = () => {
    const audioPower = useMemo(() => motionValue(0), []);
    const audioBands = useMemo<AudioBandSignals>(() => ({
        bass: motionValue(0),
        lowMid: motionValue(0),
        mid: motionValue(0),
        vocal: motionValue(0),
        treble: motionValue(0),
        spectrum: motionValue(new Uint8Array(0)),
    }), []);

    useEffect(() => {
        let handle = 0;
        const tick = () => {
            const frame = getLatestAudioFrame();
            const fresh = !!frame && Date.now() - frame.at < 1500;
            // 真实分频：把 0..255 归一到 0..1。
            const real = fresh ? resolveAudioBands(frame) : null;
            const wall = performance.now() / 1000;
            // 近似呼吸：六个错相正弦，幅度各不相同，足以让各样式的强度映射动起来。
            const approx = {
                bass: 0.28 + 0.5 * (0.5 + 0.5 * Math.sin(wall * 0.7)),
                lowMid: 0.22 + 0.46 * (0.5 + 0.5 * Math.sin(wall * 0.9 + 0.8)),
                mid: 0.18 + 0.42 * (0.5 + 0.5 * Math.sin(wall * 1.15 + 1.7)),
                vocal: 0.14 + 0.38 * (0.5 + 0.5 * Math.sin(wall * 1.4 + 2.6)),
                treble: 0.1 + 0.34 * (0.5 + 0.5 * Math.sin(wall * 1.7 + 3.5)),
            };
            const target = real
                ? {
                    bass: clamp01(real.bass / 255),
                    lowMid: clamp01(real.lowMid / 255),
                    mid: clamp01(real.mid / 255),
                    vocal: clamp01(real.vocal / 255),
                    treble: clamp01(real.treble / 255),
                    level: clamp01(real.level / 255),
                }
                : {
                    bass: approx.bass,
                    lowMid: approx.lowMid,
                    mid: approx.mid,
                    vocal: approx.vocal,
                    treble: approx.treble,
                    level: (approx.bass + approx.lowMid + approx.mid + approx.vocal + approx.treble) / 5,
                };
            // 逐帧平滑，避免高频 FFT 抖动把画面上下打碎。
            const ease = 0.25;
            audioPower.set(clamp01(audioPower.get() + (target.level - audioPower.get()) * ease));
            audioBands.bass.set(clamp01(audioBands.bass.get() + (target.bass - audioBands.bass.get()) * ease));
            audioBands.lowMid.set(clamp01(audioBands.lowMid.get() + (target.lowMid - audioBands.lowMid.get()) * ease));
            audioBands.mid.set(clamp01(audioBands.mid.get() + (target.mid - audioBands.mid.get()) * ease));
            audioBands.vocal.set(clamp01(audioBands.vocal.get() + (target.vocal - audioBands.vocal.get()) * ease));
            audioBands.treble.set(clamp01(audioBands.treble.get() + (target.treble - audioBands.treble.get()) * ease));
            if (fresh && frame && audioBands.spectrum) {
                audioBands.spectrum.set(frame.spectrum as unknown as Uint8Array<ArrayBuffer>);
            }
            handle = window.requestAnimationFrame(tick);
        };
        handle = window.requestAnimationFrame(tick);
        return () => window.cancelAnimationFrame(handle);
    }, [audioBands, audioPower]);

    return { audioPower, audioBands };
};

/** 舞台级错误边界：渲染失败只丢背景，绝不让整面白屏。 */
interface LocalVisualStageErrorBoundaryState {
    failed: boolean;
}

class LocalVisualStageErrorBoundary extends React.Component<
    { children: React.ReactNode },
    LocalVisualStageErrorBoundaryState
> {
    state: LocalVisualStageErrorBoundaryState = { failed: false };

    static getDerivedStateFromError(): LocalVisualStageErrorBoundaryState {
        return { failed: true };
    }

    componentDidCatch(error: unknown): void {
        // 与 LocalErrorBoundary 同口径：记录诊断环形日志便于导出，不打断宿主；舞台降级为无背景。
        recordDiagnostic({ error, surface: 'folia-local-visual-stage' });
        console.warn('[Folia] 可视化表面渲染失败，已降级为无背景', error);
    }

    render(): React.ReactNode {
        return this.state.failed ? null : this.props.children;
    }
}

/**
 * 单样式切换时换掉边界实例：某个样式抛错后，切到别的样式应重新尝试，而不是永久黑背景。
 */
export const LocalVisualStage: React.FC<LocalVisualStageProps> = ({
    currentTime,
    lyricCurrentTime,
    duration,
    paused,
    lines,
    isDaylight,
    currentSong,
    lyricTrackId = '',
    lyricState = 'idle',
}) => {
    const visualizerMode = useVisualizerSettingsStore(state => state.visualizerMode) as VisualizerMode;
    const handleSetMonetTuning = useVisualizerSettingsStore(state => state.handleSetMonetTuning);
    const visualizerTunings = useVisualizerTunings();
    const assets = useVisualizerStyleAssets();
    const background = useVisualizerBackgroundConfig();
    const visualizerOpacity = useVisualizerSettingsStore(state => state.visualizerOpacity);
    // B12：静态模式接官方主题设置（上游 useVisualizerRendererModel 也是读它），不再硬编码 false。
    const staticMode = useThemeSettingsStore(state => state.staticMode);

    const { audioPower, audioBands } = useLocalVisualizerAudio();

    // 当前行跟歌词时钟走（时钟每帧写，只有真的换行才触发重渲染）。
    const [currentLineIndex, setCurrentLineIndex] = useState(() => (
        lines.length > 0 ? Math.max(0, findLatestActiveLineIndex(lines, lyricCurrentTime.get())) : 0
    ));
    useEffect(() => {
        const update = (value: number) => {
            const next = lines.length > 0 ? Math.max(0, findLatestActiveLineIndex(lines, value)) : 0;
            setCurrentLineIndex(previous => (previous === next ? previous : next));
        };
        update(lyricCurrentTime.get());
        return lyricCurrentTime.on('change', update);
    }, [lines, lyricCurrentTime]);

    // 样式自己在舞台上改 tuning（莫奈拖立绘、Machi 视角等）：落到它声明的 store setter。
    const onVisualizerTuningChange = React.useCallback((patch: object) => {
        const tuning = getVisualizerTuning(visualizerMode);
        const save = tuning
            ? (useVisualizerSettingsStore.getState() as unknown as Record<string, unknown>)[tuning.settingsSetterKey]
            : undefined;
        if (typeof save === 'function') save(patch);
    }, [visualizerMode]);

    const theme: Theme = isDaylight ? DAYLIGHT_THEME : DEFAULT_THEME;

    // 几何种子：当前曲 id，缺曲目时退到「geometry-<mode>」（与上游 buildVisualizerTheme 同口径）。
    const seed = currentSong?.id ?? `geometry-${visualizerMode}`;
    const songTitle = currentSong?.name ?? null;
    const songArtist = currentSong?.artists?.[0]?.name ?? null;
    const songAlbum = currentSong?.album?.name ?? null;
    const coverUrl = currentSong?.album?.coverUrl ?? null;

    return (
        <div
            className="local-visual-stage"
            data-testid="local-visual-stage"
            data-mode={visualizerMode}
            /* B12.1：把官方 store 的 staticMode 暴露给 QA 探针（zustand store 未挂全局），
               用于核对「store 值 = 传入渲染器 prop」一致。 */
            data-static-mode={staticMode ? 'on' : 'off'}
            /* B13：歌词管道只读镜像——行数与「当前请求的 trackId」，不改 UI，仅供探针/报障。 */
            data-lyric-lines={String(lines.length)}
            data-lyric-track-id={lyricTrackId}
            /* B14：可达性状态镜像（idle/loading/loaded/empty），供探针区分空窗性质。 */
            data-lyric-state={lyricState}
            aria-hidden="true"
        >
            {/*
              每个样式一个边界实例：某个样式崩了只丢它的背景，切走再切回会重新尝试。
              key=visualizerMode 同时保证 renderer 的懒加载代码块按样式切换。
            */}
            <LocalVisualStageErrorBoundary key={visualizerMode}>
                <VisualizerRenderer
                    mode={visualizerMode}
                    currentTime={currentTime}
                    duration={duration}
                    currentLineIndex={currentLineIndex}
                    lines={lines.length > 0 ? lines : NO_LYRIC_LINES}
                    theme={theme}
                    subtitleTheme={theme}
                    isDaylight={isDaylight}
                    audioPower={audioPower}
                    audioBands={audioBands}
                    showText
                    songTitle={songTitle}
                    songArtist={songArtist}
                    songAlbum={songAlbum}
                    coverUrl={coverUrl}
                    seed={seed}
                    paused={paused}
                    staticMode={staticMode}
                    visualizerOpacity={visualizerOpacity}
                    background={background}
                    visualizerTunings={visualizerTunings}
                    onVisualizerTuningChange={onVisualizerTuningChange}
                    onMonetTuningChange={handleSetMonetTuning}
                    isPlayerChromeHidden
                    hideTranslationSubtitle={false}
                    showSubtitleTranslation={Boolean(lines.some(line => line.translation))}
                    {...assets}
                />
            </LocalVisualStageErrorBoundary>
        </div>
    );
};

export default LocalVisualStage;
