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
import React, { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import LatticePlaybackProvider, { type LatticePlaybackActions } from '@/components/app/lattice/LatticePlaybackProvider';
import { LatticeTransportContext, type LatticeTransport } from '@/components/app/lattice/LatticeTransportContext';
import LatticeLyricsProvider from '@/components/app/lattice/lyrics/LatticeLyricsProvider';
import type { LatticeLyricSource } from '@/components/app/lattice/lyrics/types';
import { buildLatticeTiles, type LatticeTile } from '@/components/app/lattice/latticeModel';
import PosterWall from '@/components/app/lattice/PosterWall';
import '@/components/wall/wall.css';
import '@/components/app/lattice/Lattice.css';
import FloatingPlayerControls, { type SlotContextFromApp, type TrackNavigation } from '@/components/FloatingPlayerControls';
import { DEFAULT_THEME } from '@/services/baseThemes';
import { findLatestActiveLineIndex } from '@/utils/appPlaybackHelpers';
import { useLatticeSettingsStore } from '@/stores/useLatticeSettingsStore';
import { usePlayerChromeSettingsStore } from '@/stores/usePlayerChromeSettingsStore';
import { resolvePlaybackNeighbors } from '@/utils/playbackNeighbors';
import { getPlaybackSongKey } from '@/utils/appPlaybackGuards';
import { loopModeToPlayMode, nextLoopMode, toPlayerState, type BridgeTrackProjection } from './localPlayerData';
import { LOCAL_PLAYER_I18N_NAMESPACE } from './localPlayerI18n';
import { readLocalLatticePreferences, readLocalVisualPreferences } from './localSettings';
import { LocalVisualSettings } from './LocalVisualSettings';
import { LocalVisualStage } from './LocalVisualStage';
import { LocalLatticeTools, type LatticeWallView } from './LocalLatticeTools';
import { LocalRecordWall } from './LocalRecordWall';
import { PlaylistSwitcher } from './PlaylistSwitcher';
import { useLocalPlayer } from './useLocalPlayer';

const asSeconds = (value: number) => Math.max(0, Number.isFinite(value) ? value : 0);
/** 与上游命令面板 playbackCommands 的 VOLUME_STEP 保持一致。 */
const VOLUME_STEP = 0.05;
const clampUnit = (value: number) => Math.min(1, Math.max(0, value));

export default function LocalPlayer() {
    const { t } = useTranslation();
    // vendor 嵌入面自己的文案命名空间（空态 / 未连接 / 无歌词 / 恢复页等）。
    const { t: lt } = useTranslation(LOCAL_PLAYER_I18N_NAMESPACE);
    // 「视觉效果」设置面板：入口已并入顶部工具行（LocalLatticeTools）的齿轮。
    const [showVisualSettings, setShowVisualSettings] = useState(false);
    // 墙面视图：posters=上游 PosterWall（原形态）；records=自绘蜂窝网格。
    const [wallView, setWallView] = useState<LatticeWallView>('posters');
    const player = useLocalPlayer();
    const {
        state, queue, currentSong, currentTime, lyricCurrentTime, loopMode,
        command, pause, resume, error, clearError,
        lyrics, lyricsUnavailable, tracksSource, tracksPlaylistId, tracksTotal, tracks,
        currentIndex, playlists, switchToPlaylist, refreshPlaylists,
    } = player;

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

    // 蜂窝网格（LocalRecordWall）：点卡片即播放该 id，与海报墙同一条宿主命令。
    const handlePlayRecord = useCallback((track: BridgeTrackProjection) => {
        void command('play', { id: track.id });
    }, [command]);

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

    const handleOpenPlayer = useCallback(() => {
        ensureFoliaInterface();
    }, [ensureFoliaInterface]);

    const handleNavigateToPlayer = useCallback(() => {
        ensureFoliaInterface();
    }, [ensureFoliaInterface]);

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
     * 已支持（12 条，均为纯传输/音量控制，不需要额外 UI 表面）：
     *   playback-prev / playback-next        → previous / next
     *   playback-play / playback-pause        → resume / pause
     *   playback-toggle                      → 按当前状态分派（playing→pause，有曲→resume，空队列→togglePlay）
     *   playback-loop / playback-shuffle     → setPlayMode（循环三态 / shuffle 开关）
     *   playback-like                        → toggleLike
     *   playback-mute                        → setMuted
     *   playback-volume-up / volume-down     → setVolume(±VOLUME_STEP)
     *
     * 明确降级为 disabled（宿主无对应 case，或需要本切片不提供的 UI 表面）：
     *   queue / navigate-lattice             → 打开队列面板 / 切到歌曲墙（本面即墙，无面板）
     *   playback-add-to-playlist             → addToPlaylist 需要 playlistId，缺选择界面
     *   sleep-timer / locate-playing-song / song-notes-mark-moment / settings-subtitles /
     *   visualizer-picker / playback-equalizer / playback-clear-queue /
     *   playback-auto-match-best-lyric / playback-toggle-pure-music / 音效与增益类
     *                                        → 宿主 30 个 case 里没有对应方法
     * TODO(commands): 后续做设置面板 / 队列面板时，把上面这些 case 一一接线。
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
        staticMode: true,
    }), [currentTime, lyricLineIndex, lyrics, state]);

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
        canShuffle: queue.length > 1,
        onLike: toggleLike,
        isLiked: state?.currentTrack?.liked ?? false,
        likeDisabled: !state?.currentTrack,
        invokeCommandById,
        canInvokeCommandById,
    }), [canInvokeCommandById, invokeCommandById, queue.length, state, toggleLike, toggleShuffle]);

    const duration = state?.duration ?? 0;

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
                    className={`lattice-root lattice-queue-root ${isDaylight ? 'is-daylight' : ''} ${effectiveVignette ? 'has-vignette' : ''} ${effectiveLightsOn ? '' : 'is-lights-out'} ${effectivePosterTintEnabled ? 'has-poster-tint' : ''} ${posterTintUseCustomColor ? 'uses-custom-poster-tint' : ''} ${effectiveBadgeCurrentOnly ? 'has-badge-current-only' : ''}`}
                    data-testid="local-poster-wall"
                    style={{
                        '--lattice-poster-tint-color': posterTintColor,
                        '--lattice-poster-tint-intensity': posterTintIntensity,
                    } as React.CSSProperties}
                    aria-label={t('home.latticeLabel')}
                >
                    {/*
                      可视化舞台：.lattice-root 的第一个子节点，位于根背景之上、
                      PosterWall/LocalRecordWall 与歌词层之下（DOM 序靠后则墙卡在上）。
                      墙所在层（.lattice-field / .local-record-wall）捕获指针，墙卡点击优先；
                      舞台自身 pointer-events:none。渲染失败由自带边界降级为无背景。
                    */}
                    <LocalVisualStage
                        currentTime={currentTime}
                        lyricCurrentTime={lyricCurrentTime}
                        duration={duration}
                        paused={!(state?.playing ?? false)}
                        lines={lyrics?.lines ?? []}
                        isDaylight={isDaylight}
                        currentSong={currentSong}
                    />
                    {wallView === 'posters' ? (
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
                        <LocalRecordWall
                            tracks={tracks}
                            currentTrackId={state?.currentTrack?.id ?? null}
                            onPlay={handlePlayRecord}
                        />
                    )}
                    {/* 歌词拿不到时的本地降级文案：只声明「无歌词」，不伪造空源行。 */}
                    {lyricsUnavailable && (
                        <div className="local-no-lyrics" role="status" data-testid="local-no-lyrics">
                            {lt('noLyrics')}
                        </div>
                    )}
                    {tiles.length === 0 && (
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

            <LocalLatticeTools
                view={wallView}
                onViewChange={setWallView}
                onOpenSettings={() => setShowVisualSettings(true)}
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
