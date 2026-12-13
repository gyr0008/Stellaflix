// 本地播放器根壳（嵌入面 Home）：
//   Home  = 上游 PosterWall（@/components/app/lattice/PosterWall，0.8.2 原版无限 lattice，未改一行）
//   底部 = 上游 FloatingPlayerControls
//
// Provider 链沿用上游 Lattice.tsx 的嵌套顺序（由内向外）：
//   LatticeTransportContext.Provider
//     → LatticePlaybackProvider
//       → LatticeLyricsProvider
//         → PosterWall（挂在 .lattice-root 舞台内）
// FloatingPlayerControls 不依赖 React Context，直接读 zustand store（底栏偏移/槽位）。
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import LatticePlaybackProvider, { type LatticePlaybackActions } from '@/components/app/lattice/LatticePlaybackProvider';
import { LatticeTransportContext, type LatticeTransport } from '@/components/app/lattice/LatticeTransportContext';
import LatticeLyricsProvider from '@/components/app/lattice/lyrics/LatticeLyricsProvider';
import type { LatticeLyricSource } from '@/components/app/lattice/lyrics/types';
import { buildLatticeTiles, type LatticeTile } from '@/components/app/lattice/latticeModel';
import PosterWall from '@/components/app/lattice/PosterWall';
import '@/components/wall/wall.css';
import '@/components/app/lattice/Lattice.css';
// B11：官方墙面工具面板（WallToolsSurface + 官方行）与左上角返回钮，未改一行。
import WallBackButton from '@/components/wall/WallBackButton';
import '@/components/wall/WallBackButton.css';
import FloatingPlayerControls, { type SlotContextFromApp, type TrackNavigation } from '@/components/FloatingPlayerControls';
import { DEFAULT_THEME } from '@/services/baseThemes';
import { findLatestActiveLineIndex } from '@/utils/appPlaybackHelpers';
import { useLatticeSettingsStore } from '@/stores/useLatticeSettingsStore';
import { useThemeSettingsStore } from '@/stores/useThemeSettingsStore';
import { usePlayerChromeSettingsStore } from '@/stores/usePlayerChromeSettingsStore';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { resolvePlaybackNeighbors } from '@/utils/playbackNeighbors';
import { getPlaybackSongKey } from '@/utils/appPlaybackGuards';
import { loopModeToPlayMode, nextLoopMode, toPlayerState } from './localPlayerData';
import { LOCAL_PLAYER_I18N_NAMESPACE } from './localPlayerI18n';
import { readLocalLatticePreferences, readLocalVisualPreferences } from './localSettings';
import { LocalVisualSettings } from './LocalVisualSettings';
import { LocalVisualStage } from './LocalVisualStage';
import { LocalWallTools } from './LocalWallTools';
import { useLocalWallToolsHost } from './useLocalWallToolsHost';
import { useHostAudioMirror } from './useHostAudioMirror';
import {
    readStoredLatticeWallView,
    writeStoredLatticeWallView,
    type LatticeWallView,
} from './localWallView';
import { PlaylistSwitcher } from './PlaylistSwitcher';
import { useLocalPlayer } from './useLocalPlayer';

const asSeconds = (value: number) => Math.max(0, Number.isFinite(value) ? value : 0);
/** 与上游命令面板 playbackCommands 的 VOLUME_STEP 保持一致。 */
const VOLUME_STEP = 0.05;
const clampUnit = (value: number) => Math.min(1, Math.max(0, value));
/**
 * B15：空态提示的确认延迟（毫秒）。首次空回执起满该时长才显示「暂无可用歌词」，
 * 避免慢取词/仅 fallback 曲目被过早宣判成无词；data-lyric-state 属性仍即时镜像。
 */
const LYRIC_EMPTY_HINT_DELAY_MS = 8000;

export default function LocalPlayer() {
    const { t } = useTranslation();
    // vendor 嵌入面自己的文案命名空间（空态 / 未连接 / 无歌词 / 恢复页等）。
    const { t: lt } = useTranslation(LOCAL_PLAYER_I18N_NAMESPACE);
    // 「视觉效果」设置抽屉：入口是官方快捷排的「设置」齿轮与浮动条槽位「歌词样式」（B12 起自研工具行已删）。
    const [showVisualSettings, setShowVisualSettings] = useState(false);
    /*
     * 墙面两态视图（B11：官方海报墙 + 官方歌词/可视化主视觉）：
     *   poster = 上游 PosterWall（原形态）；
     *   lyrics = 舞台铺满、墙 DOM 条件隐藏。
     * 旧的自绘蜂窝网格视图与三态切换组已移除（官方无对应 UI）。
     * 启动读取 localStorage 键 stellaflix-folia-local-wall-view-v1，重进保持；坏值/旧值回落 poster。
     */
    const [wallView, setWallViewState] = useState<LatticeWallView>(() => readStoredLatticeWallView());
    const setWallView = useCallback((view: LatticeWallView) => {
        setWallViewState(view);
        writeStoredLatticeWallView(view);
    }, []);
    const toggleWallView = useCallback(() => {
        setWallViewState(current => {
            const next: LatticeWallView = current === 'lyrics' ? 'poster' : 'lyrics';
            writeStoredLatticeWallView(next);
            return next;
        });
    }, []);
    const player = useLocalPlayer();
    const {
        state, queue, playQueue, currentSong, currentTime, lyricCurrentTime, loopMode,
        command, pause, resume, error, clearError,
        lyrics, lyricsUnavailable, lyricsLoadedFor, tracksSource, tracksPlaylistId, tracksTotal,
        currentIndex, playlists, switchToPlaylist, refreshPlaylists,
    } = player;

    // 官方 WallToolsButton 的音量行读上游 useAudioSettingsStore；这里把宿主真实音量接过去。
    useHostAudioMirror(state, command);

    /*
     * 把真实播放队列投影进上游 usePlaybackStore，供官方 WallToolsQueueIsland 只读展示。
     * activePlaybackContext 标成 'stage'：宿主没有 reorder/remove/clear/save 的 RPC case，
     * 官方浮岛的只读分支会隐藏/禁用这些改写动作，只保留「点歌播放」。
     * 墙面数据源仍是 listTracks 目录（B7 拍板），这里的 playQueue 不参与墙面渲染。
     */
    const playbackSnapshotRef = useRef<{
        playQueue: typeof playQueue;
        currentSong: typeof currentSong;
        playerState: ReturnType<typeof toPlayerState>;
        duration: number;
    } | null>(null);
    useEffect(() => {
        const durationNow = state?.duration ?? 0;
        const playerState = toPlayerState(state);
        const previous = playbackSnapshotRef.current;
        if (previous
            && previous.playQueue === playQueue
            && previous.currentSong === currentSong
            && previous.playerState === playerState
            && previous.duration === durationNow
        ) return;
        playbackSnapshotRef.current = { playQueue, currentSong, playerState, duration: durationNow };
        usePlaybackStore.setState({
            playQueue,
            currentSong,
            playerState,
            duration: durationNow,
            isFmMode: false,
            activePlaybackContext: 'stage',
        });
    }, [currentSong, playQueue, state]);

    // 墙面外观（与 Lattice.tsx 同一批设置驱动 class / CSS 变量）。
    const vignette = useLatticeSettingsStore(settings => settings.latticeVignette);
    const lightsOn = useLatticeSettingsStore(settings => settings.latticeLightsOn);
    const posterTintEnabled = useLatticeSettingsStore(settings => settings.latticePosterTintEnabled);
    const posterTintUseCustomColor = useLatticeSettingsStore(settings => settings.latticePosterTintUseCustomColor);
    const posterTintColor = useLatticeSettingsStore(settings => settings.latticePosterTintColor);
    const posterTintIntensity = useLatticeSettingsStore(settings => settings.latticePosterTintIntensity);
    const badgeCurrentOnly = useLatticeSettingsStore(settings => settings.latticeBadgeCurrentOnly);

    // 本地持久化偏好（stellaflix-folia-local-*-v1）优先于上游 store 默认值。
    const visualPrefs = useMemo(readLocalVisualPreferences, []);
    const latticePrefs = useMemo(readLocalLatticePreferences, []);
    const isDaylight = visualPrefs.daylight === true;
    // B12：staticMode 接官方主题设置（设置 → 图形 → 静态模式），与上游 App 把
    // visualizerRendererModel（内含 theme.staticMode）同时喂给渲染器与歌词源的做法一致。
    const staticMode = useThemeSettingsStore(state => state.staticMode);
    const effectiveVignette = latticePrefs.vignette ?? vignette;
    const effectiveLightsOn = latticePrefs.lightsOn ?? lightsOn;
    const effectivePosterTintEnabled = latticePrefs.posterTintEnabled ?? posterTintEnabled;
    const effectiveBadgeCurrentOnly = latticePrefs.badgeCurrentOnly ?? badgeCurrentOnly;

    const slotPrimary = usePlayerChromeSettingsStore(settings => settings.playerControlSlotPrimary);
    const slotSecondary = usePlayerChromeSettingsStore(settings => settings.playerControlSlotSecondary);
    const commitBottomBarOffset = usePlayerChromeSettingsStore(settings => settings.handleSetPlayerBottomBarOffset);

    const tiles = useMemo(() => buildLatticeTiles({ queue, currentSong }), [currentSong, queue]);

    const handlePlayTile = useCallback((tile: LatticeTile) => {
        if (tile.kind === 'song') void command('play', { id: tile.song.id });
    }, [command]);

    // #834：双击海报。正在播的那张只恢复播放，不暂停。
    const handlePlayFromWall = useCallback((tile: LatticeTile) => {
        if (tile.kind === 'song' && tile.section === 'now' && state?.currentTrack) {
            if (!state.playing) void resume();
            return;
        }
        handlePlayTile(tile);
    }, [handlePlayTile, resume, state]);

    // 宿主同时支持 pause / resume / togglePlay；这里按当前状态选对应的 case，避免 togglePlay 的歧义。
    // 还没有任何曲目时回落 togglePlay（与 vendor 一致），避免 resume 在空队列上抛错。
    const handleTogglePlayback = useCallback(() => {
        if (state?.playing) void pause();
        else if (state?.currentTrack) void resume();
        else void command('togglePlay');
    }, [command, pause, resume, state]);

    const handleSeek = useCallback((time: number) => {
        void command('seek', { seconds: asSeconds(time) });
    }, [command]);

    /*
     * TODO(player-view): 宿主 01-folia-host.js 的 30 个 RPC case 里没有「打开播放页 / 回到播放页」，
     * 协议里最接近的只有 switchInterface。本切片只有 Home（海报墙）一面，因此这两个回调明确降级：
     * 仅在宿主界面态不是 folia 时把它切回来，否则无操作。等补上播放页表面后改成真正的视图切换。
     */
    const ensureFoliaInterface = useCallback(() => {
        if (state?.interface === 'folia') return;
        void command('switchInterface', { mode: 'folia' }).catch(() => undefined);
    }, [command, state?.interface]);

    /*
     * 官方控件驱动的视图切换：浮动条胶囊点击（onNavigateToPlayer）与展开海报卡的
     * 「打开播放页」（onOpenPlayer）在官方 App 里都是去播放页；嵌入面没有独立播放页路由，
     * 两处统一走同一个动作：确保宿主停在 folia，再切到「歌词/可视化主视觉」，再点一次回海报墙。
     * 工具盘快捷排的「前往播放页」（wallToolsHost.openPlayer）也用同一动作，避免三处语义分叉。
     */
    const handleOpenPlayer = useCallback(() => {
        ensureFoliaInterface();
        toggleWallView();
    }, [ensureFoliaInterface, toggleWallView]);

    const handleNavigateToPlayer = handleOpenPlayer;

    // 墙内没有上一级：上游 PosterWall 的 onBack 契约在此为 no-op（与 vendor 行为一致）。
    const handleBack = useCallback(() => undefined, []);

    const toggleLoop = useCallback(() => {
        const next = nextLoopMode(loopMode);
        void command('setPlayMode', { mode: loopModeToPlayMode(next) });
    }, [command, loopMode]);

    const toggleShuffle = useCallback(() => {
        const target = state?.playMode === 'shuffle' ? 'loop' : 'shuffle';
        void command('setPlayMode', { mode: target });
    }, [command, state]);

    // 官方墙面工具宿主：音量预览下发宿主；点歌只换歌；设置入口开视觉效果抽屉。
    // canShuffleQueue / openPlayer 都用「真实播放队列」语义：前者按 getQueue 投影的长度判断，
    // 后者与胶囊/海报卡同一动作（确保 folia 界面并切到歌词主视觉），见上文 handleOpenPlayer。
    const wallToolsHost = useLocalWallToolsHost({
        canShuffleQueue: playQueue.length > 1,
        shuffleQueue: toggleShuffle,
        previewVolume: volume => { void command('setVolume', { volume }); },
        openPlayer: handleNavigateToPlayer,
        openSettings: () => setShowVisualSettings(true),
        playQueueSong: song => { void command('play', { id: song.id }); },
    });

    const toggleLike = useCallback(() => {
        const id = state?.currentTrack?.id;
        if (id) void command('toggleLike', { id });
    }, [command, state]);

    // 宿主 setMuted(false) 自己会恢复 lastNonZeroVolume，这里只需翻转布尔。
    const toggleMute = useCallback(() => {
        void command('setMuted', { muted: !(state?.muted ?? false) });
    }, [command, state]);

    // 没有音量滑块表面，命令面板的「音量加 / 减」按固定步长走 setVolume。
    const stepVolume = useCallback((delta: number) => {
        void command('setVolume', { volume: clampUnit((state?.volume ?? 1) + delta) });
    }, [command, state]);

    /*
     * 槽位 / 命令面板动作 → 宿主 01-folia-host.js RPC case 的全量映射。
     *
     * 已支持（13 条）：
     *   playback-prev / playback-next        → previous / next
     *   playback-play / playback-pause        → resume / pause
     *   playback-toggle                      → 按当前状态分派（playing→pause，有曲→resume，空队列→togglePlay）
     *   playback-loop / playback-shuffle     → setPlayMode（循环三态 / shuffle 开关）
     *   playback-like                        → toggleLike
     *   playback-mute                        → setMuted
     *   playback-volume-up / volume-down     → setVolume(±VOLUME_STEP)
     *   visualizer-picker                    → 打开官方视觉效果抽屉（B11：官方槽位「歌词样式」入口）
     *
     * 明确降级为 disabled（宿主无对应 case，或需要本切片不提供的 UI 表面）：
     *   queue / navigate-lattice             → 打开队列面板 / 切到歌曲墙（本面即墙，无面板）
     *   playback-add-to-playlist             → addToPlaylist 需要 playlistId，缺选择界面
     *   sleep-timer / locate-playing-song / song-notes-mark-moment / settings-subtitles /
     *   playback-equalizer / playback-clear-queue /
     *   playback-auto-match-best-lyric / playback-toggle-pure-music / 音效与增益类
     *                                        → 宿主 30 个 case 里没有对应方法
     * TODO(commands): 后续做队列编辑 / 歌单面板时，把上面这些 case 一一接线。
     */
    const SUPPORTED_COMMAND_IDS = useMemo<ReadonlySet<string>>(() => new Set([
        'playback-prev',
        'playback-next',
        'playback-play',
        'playback-pause',
        'playback-toggle',
        'playback-loop',
        'playback-shuffle',
        'playback-like',
        'playback-mute',
        'playback-volume-up',
        'playback-volume-down',
        'visualizer-picker',
    ]), []);

    const invokeCommandById = useCallback((commandId: string) => {
        switch (commandId) {
            case 'playback-prev': void command('previous'); break;
            case 'playback-next': void command('next'); break;
            case 'playback-play': void resume(); break;
            case 'playback-pause': void pause(); break;
            case 'playback-toggle': handleTogglePlayback(); break;
            case 'playback-loop': toggleLoop(); break;
            case 'playback-shuffle': toggleShuffle(); break;
            case 'playback-like': toggleLike(); break;
            case 'playback-mute': toggleMute(); break;
            case 'playback-volume-up': stepVolume(VOLUME_STEP); break;
            case 'playback-volume-down': stepVolume(-VOLUME_STEP); break;
            // 官方槽位「歌词样式」：打开同一个视觉效果抽屉（里面是官方 ModeStepperRow）。
            case 'visualizer-picker': setShowVisualSettings(true); break;
            default: break;
        }
    }, [command, handleTogglePlayback, pause, resume, stepVolume, toggleLike, toggleLoop, toggleMute, toggleShuffle]);

    const canInvokeCommandById = useCallback((commandId: string) => (
        SUPPORTED_COMMAND_IDS.has(commandId)
    ), [SUPPORTED_COMMAND_IDS]);

    const actions = useMemo<LatticePlaybackActions>(() => ({
        playback: {
            prev: () => { void command('previous'); },
            next: () => { void command('next'); },
            toggleLoop,
            shuffleQueue: toggleShuffle,
            toggleSongLike: toggleLike,
            isSongLiked: state?.currentTrack?.liked ?? false,
            isFmMode: false,
        },
        loopMode,
        invokeCommandById,
        canInvokeCommandById,
        fmDislike: () => undefined,
    }), [canInvokeCommandById, command, invokeCommandById, loopMode, state, toggleLike, toggleLoop, toggleShuffle]);

    const transport = useMemo<LatticeTransport>(() => ({
        currentSong,
        playerState: toPlayerState(state),
        currentTime,
        playbackDuration: state?.duration ?? 0,
        canTogglePlayback: Boolean(state?.currentTrack),
    }), [currentSong, currentTime, state]);

    // 展开海报卡的歌词画布上下文：宿主 lyrics 事件 / getLyrics 的行映射成上游 Line。
    const lyricLineIndex = lyrics
        ? Math.max(0, findLatestActiveLineIndex(lyrics.lines, lyricCurrentTime.get()))
        : 0;
    const lyricSource = useMemo<LatticeLyricSource>(() => ({
        currentTime,
        currentLineIndex: lyricLineIndex,
        lines: lyrics?.lines ?? [],
        theme: DEFAULT_THEME,
        subtitleTheme: DEFAULT_THEME,
        showSubtitleTranslation: Boolean(lyrics?.lines.some(line => line.translation)),
        hideTranslationSubtitle: true,
        subtitleContentMode: 'none',
        showHarmonySubtitle: false,
        harmonySubtitleBackground: false,
        paused: !(state?.playing ?? false),
        staticMode,
    }), [currentTime, lyricLineIndex, lyrics, state, staticMode]);

    const neighbors = useMemo(() => resolvePlaybackNeighbors({
        playQueue: queue,
        currentSong,
        loopMode,
        isFmMode: false,
        isStageActive: false,
    }), [currentSong, loopMode, queue]);

    const trackNavigation = useMemo<TrackNavigation | null>(() => {
        if (!currentSong) return null;
        return {
            currentTrackKey: getPlaybackSongKey(currentSong),
            onPrev: () => { void command('previous'); },
            onNext: () => { void command('next'); },
            canPrev: neighbors.prev.canGo,
            canNext: neighbors.next.canGo,
            prevTitle: neighbors.prev.title,
            nextTitle: neighbors.next.title,
            prevLabel: t('ui.previousTrack'),
            nextLabel: t('ui.nextTrack'),
        };
    }, [command, currentSong, neighbors, t]);

    const slotContext = useMemo<SlotContextFromApp>(() => ({
        onShuffle: toggleShuffle,
        // 随机播放作用于真实播放队列，可用性按 playQueue 长度判断（墙面目录可能只加载了部分）。
        canShuffle: playQueue.length > 1,
        onLike: toggleLike,
        isLiked: state?.currentTrack?.liked ?? false,
        likeDisabled: !state?.currentTrack,
        invokeCommandById,
        canInvokeCommandById,
    }), [canInvokeCommandById, invokeCommandById, playQueue.length, state, toggleLike, toggleShuffle]);

    const duration = state?.duration ?? 0;

    /*
     * B14：歌词可达性状态镜像——无当前曲=idle；已有非空行=loaded；宿主明确无词=empty；
     * 其余（取词中/未知）=loading。舞台 data-lyric-state 与歌词态空态提示都用它，
     * 让「还没取到」与「宿主也没有」在 UI 上可区分。
     */
    const lyricState = useMemo<'idle' | 'loading' | 'loaded' | 'empty'>(() => {
        if (!currentSong) return 'idle';
        if (lyrics && lyrics.lines.length > 0) return 'loaded';
        if (lyricsUnavailable) return 'empty';
        return 'loading';
    }, [currentSong, lyrics, lyricsUnavailable]);

    /*
     * B15：空态提示「首次空回执起满 8s」才确认。慢取词/仅 fallback 的曲目会先收到一次
     * 空回执（lyricsUnavailable=true），但补拉链（早拍累计 3.75s）可能马上又拿到非空行——
     * B14 的 2s 会让慢取词被过早宣判成「无词」。这里以 ref 记首次 empty 时刻，按剩余
     * 时间排 timer；期间一旦变非 'empty'（拿到词/切歌）立即复位并清 timer，避免旧 timer
     * 把新状态误置为已确认。data-lyric-state 仍由 lyricState 即时镜像，诊断不受延迟影响。
     */
    const [lyricsEmptyConfirmed, setLyricsEmptyConfirmed] = useState(false);
    const lyricsEmptySinceRef = useRef<number | null>(null);
    useEffect(() => {
        if (lyricState !== 'empty') {
            lyricsEmptySinceRef.current = null;
            setLyricsEmptyConfirmed(false);
            return undefined;
        }
        if (lyricsEmptySinceRef.current === null) {
            lyricsEmptySinceRef.current = Date.now();
        }
        const remain = LYRIC_EMPTY_HINT_DELAY_MS - (Date.now() - lyricsEmptySinceRef.current);
        if (remain <= 0) {
            setLyricsEmptyConfirmed(true);
            return undefined;
        }
        const timer = window.setTimeout(() => setLyricsEmptyConfirmed(true), remain);
        return () => window.clearTimeout(timer);
    }, [lyricState]);

    return (
        <div
            className="local-player"
            data-testid="local-player"
            data-active={String(state?.interface === 'folia')}
            data-view="home"
            data-wall-view={wallView}
            data-tracks-source={tracksSource}
            data-tracks-playlist-id={tracksPlaylistId}
            data-tracks-total={String(tracksTotal)}
            data-current-index={String(currentIndex)}
        >
            <div className="local-stage">
                <LatticeTransportContext.Provider value={transport}>
                <LatticePlaybackProvider
                    actions={actions}
                    currentSong={currentSong}
                    queue={queue}
                    lyrics={lyrics}
                    currentTime={currentTime}
                    lyricCurrentTime={lyricCurrentTime}
                    duration={duration}
                    onSeek={handleSeek}
                    isDaylight={isDaylight}
                >
                <LatticeLyricsProvider
                    source={lyricSource}
                    songKey={currentSong ? getPlaybackSongKey(currentSong) : ''}
                    keywordColoringEnabled={false}
                >
                <section
                    className={`lattice-root lattice-queue-root ${isDaylight ? 'is-daylight' : ''} ${effectiveVignette ? 'has-vignette' : ''} ${effectiveLightsOn ? '' : 'is-lights-out'} ${effectivePosterTintEnabled ? 'has-poster-tint' : ''} ${posterTintUseCustomColor ? 'uses-custom-poster-tint' : ''} ${effectiveBadgeCurrentOnly ? 'has-badge-current-only' : ''} ${wallView === 'lyrics' ? 'is-lyrics-view' : ''}`}
                    data-testid="local-poster-wall"
                    /* B12.1：lyricSource.staticMode 的 QA 镜像（与 LocalVisualStage 的
                       data-static-mode 对照，核对 store 值同时喂到渲染器与歌词源）。 */
                    data-lyric-static-mode={staticMode ? 'on' : 'off'}
                    style={{
                        '--lattice-poster-tint-color': posterTintColor,
                        '--lattice-poster-tint-intensity': posterTintIntensity,
                    } as React.CSSProperties}
                    aria-label={t('home.latticeLabel')}
                >
                    {/*
                      可视化舞台：.lattice-root 的第一个子节点，位于根背景之上、
                      PosterWall 之下（DOM 序靠后则墙卡在上）。
                      墙所在层（.lattice-field）捕获指针，墙卡点击优先；
                      舞台自身 pointer-events:none。渲染失败由自带边界降级为无背景。
                      lyrics 态由 .is-lyrics-view 把舞台提到内容层之上并隐藏墙 DOM（见下）。
                    */}
                    <LocalVisualStage
                        currentTime={currentTime}
                        lyricCurrentTime={lyricCurrentTime}
                        duration={duration}
                        paused={!(state?.playing ?? false)}
                        lines={lyrics?.lines ?? []}
                        isDaylight={isDaylight}
                        currentSong={currentSong}
                        lyricTrackId={lyricsLoadedFor ?? ''}
                        lyricState={lyricState}
                    />
                    {/* 官方海报墙；lyrics 态条件不渲染，不跑 lattice 布局与滚动，舞台即主视觉。 */}
                    {wallView === 'poster' ? (
                        <PosterWall
                            tiles={tiles}
                            currentSong={currentSong}
                            onPlay={handlePlayTile}
                            onPlayFromWall={handlePlayFromWall}
                            onTogglePlayback={handleTogglePlayback}
                            onSeek={handleSeek}
                            onOpenPlayer={handleOpenPlayer}
                            onBack={handleBack}
                        />
                    ) : (
                        /* 官方返回钮（WallBackButton）：回到海报墙；位置经 local.css 避让宿主拖拽条与歌单切换器。 */
                        <div className="local-lyrics-back">
                            <WallBackButton label={t('home.latticeBack')} onBack={() => setWallView('poster')} />
                        </div>
                    )}
                    {/*
                      B12 可达性：歌词态的舞台是 aria-hidden=true（画布里的歌词读屏器拿不到），
                      对齐上游 LatticeLyrics 的做法，补一层官方 sr-only 文本给出当前行全文。
                      海报墙态不补——展开海报卡时官方 LatticePoster 自己就有这层。
                    */}
                    {wallView === 'lyrics' && (
                        <span className="sr-only" data-testid="local-lyric-line">{lyrics?.lines[lyricLineIndex]?.fullText ?? ''}</span>
                    )}
                    {/*
                      B15：歌词态且宿主确认无词时给出居中提示，避免「纯空白」被误读为卡死。
                      取词中（loading）不显示——补拉链正在工作，显示反而制造闪动。
                      B15：再加 lyricsEmptyConfirmed，首次空回执可能只是宿主慢，延迟到满 8s 确认避免闪现。
                    */}
                    {wallView === 'lyrics' && lyricState === 'empty' && lyricsEmptyConfirmed && (
                        <div className="local-lyrics-empty" role="status" data-testid="local-lyrics-empty">
                            {lt('noLyricsHint')}
                        </div>
                    )}
                    {/* 歌词拿不到时的本地降级文案：只声明「无歌词」，不伪造空源行。 */}
                    {lyricsUnavailable && wallView === 'poster' && (
                        <div className="local-no-lyrics" role="status" data-testid="local-no-lyrics">
                            {lt('noLyrics')}
                        </div>
                    )}
                    {tiles.length === 0 && wallView === 'poster' && (
                        <div className="lattice-empty">
                            <strong>{lt('emptyLibrary')}</strong>
                            <span>{lt('emptyHint')}</span>
                        </div>
                    )}
                </section>
                </LatticeLyricsProvider>
                </LatticePlaybackProvider>
                </LatticeTransportContext.Provider>
            </div>

            {/*
              官方墙面工具面板（右下角）：快捷排 / 音量 / 叠色 / 灯光 / 帮助都是官方行。
              B12 起不再有自研的「视觉效果 / 歌词播放」两行——官方等价入口见 LocalWallTools 注释。
            */}
            <LocalWallTools
                host={wallToolsHost}
                isDaylight={isDaylight}
            />

            <PlaylistSwitcher
                playlists={playlists}
                activeId={tracksPlaylistId}
                onSwitch={switchToPlaylist}
                onRefresh={refreshPlaylists}
            />

            {showVisualSettings && <LocalVisualSettings onClose={() => setShowVisualSettings(false)} />}

            {!state && (
                <div className="local-welcome" data-testid="local-welcome">
                    <strong>{lt('connecting')}</strong>
                    <span>{lt('emptyHint')}</span>
                </div>
            )}

            {error && (
                <div className="local-error" role="alert" data-testid="local-error">
                    <span>{error}</span>
                    <button type="button" onClick={clearError} aria-label={lt('close')}>×</button>
                </div>
            )}

            <FloatingPlayerControls
                currentSong={state?.currentTrack ? { name: state.currentTrack.title } : null}
                playerState={toPlayerState(state)}
                currentTime={currentTime}
                lyricCurrentTime={lyricCurrentTime}
                duration={duration}
                loopMode={loopMode}
                currentView="home"
                audioSrc={null}
                canTogglePlay={Boolean(state?.currentTrack)}
                lyrics={lyrics}
                onSeek={handleSeek}
                onTogglePlay={handleTogglePlayback}
                onToggleLoop={toggleLoop}
                onNavigateToPlayer={handleNavigateToPlayer}
                noTrackText={t('ui.noTrack')}
                primaryColor="var(--text-primary)"
                secondaryColor="var(--text-secondary)"
                isDaylight={isDaylight}
                trackNavigation={trackNavigation}
                slotPrimary={slotPrimary}
                slotSecondary={slotSecondary}
                slotContext={slotContext}
                onCommitBottomBarOffset={commitBottomBarOffset}
            />
        </div>
    );
}
