// 本地播放器控制器 Hook：挂载即从桥拉 getState/listTracks/listPlaylists，订阅宿主事件，包装命令副作用。
//
// 对齐 vendor `di()`（控制器）与 `Ti()`（列表 Hook）：
// - 成功副作用沿用「像 state 就当 state，否则非查询方法补一次 getState」的启发式；
// - 墙面列表主数据源是 listTracks({ playlistId })：宿主的「全部可见曲」双池目录
//   （本地扫到的文件 + 导入歌单在线对象），按 offset 翻页取全量（pageTracks limit≤1000）；
// - getQueue 只作可选辅助：拿 currentIndex/revision 校准当前曲位置；拿不到就用 currentSong.id
//   在目录里定位，绝不把墙静默换成播放队列；
// - 位置走 rAF 平滑时钟（vendor 用 0.5*rate 的粗补偿，这里按 anchor + elapsed*rate 连续推进）；
// - 歌词消费 lyrics 事件，并在切歌时主动 getLyrics（宿主也会自动推）。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motionValue, type MotionValue } from 'framer-motion';
import i18n from '@/i18n/config';
import type { LyricData, Line } from '@/types';
import {
    BRIDGE_NOT_CONNECTED_MESSAGE,
    getBridgeTransport,
} from './bridge/transport';
import { consumeAudioEvent } from './audioStream';
import {
    LYRIC_HEARTBEAT_INTERVAL_MS,
    canIssueLyricRequest,
    planLyricRetry,
    shouldLyricHeartbeat,
} from './lyricResilience';
import {
    dedupeTrackProjections,
    normalizeHostLyrics,
    normalizeHostPlaylists,
    normalizeHostState,
    normalizeHostTrackPage,
    toLoopMode,
    toLyricLines,
    toSongResult,
    type BridgeStateProjection,
    type BridgeTrackProjection,
    type HostPlaylistProjection,
} from './localPlayerData';

/** 这些方法的返回不是 state，命令成功后不需要补取 getState。 */
const QUERY_METHODS = new Set(['listTracks', 'listPlaylists', 'getQueue', 'getLyrics']);

/** 会改动队列顺序/内容的命令：成功后立即重取墙面目录，不等下一拍 state 的 queueRevision。 */
const QUEUE_MUTATING_METHODS = new Set(['play', 'playQueue', 'setQueue', 'addToQueue', 'next', 'previous']);

/** listTracks 分页参数（宿主 pageTracks 的 limit 上限是 1000）。 */
const TRACKS_PAGE_LIMIT = 1000;
/** 一次性最多取 10 页 = 10,000 首；再大的目录留给后续虚拟列表切片。 */
const TRACKS_MAX_PAGES = 10;
/** getQueue 只作可选的位置校准，取一页即可拿到 currentIndex/revision。 */
const QUEUE_PROBE_LIMIT = 1;

/**
 * 墙面列表来源：library=listTracks 目录（主源）；unavailable=目录拉取失败后的显式降级
 * （保留上一次列表并置错误条，不回落成播放队列）。
 */
export type TracksSource = 'library' | 'unavailable';

const sameTrackFields = (a: BridgeTrackProjection, b: BridgeTrackProjection) => (
    a.id === b.id && a.title === b.title && a.artist === b.artist && a.album === b.album
    && a.duration === b.duration && a.cover === b.cover && a.liked === b.liked
    && a.filePath === b.filePath && a.format === b.format
);

/** 同源整页替换；同 id 且字段全等时保留旧对象身份，避免海报无谓重渲染。 */
const mergeTrackPage = (previous: BridgeTrackProjection[], incoming: BridgeTrackProjection[]) => (
    incoming.map((track, index) => {
        const old = previous[index];
        return old && sameTrackFields(old, track) ? old : track;
    })
);

/** 跨数据源切换（queue ↔ library）时按 id 保留旧身份，顺序以下发列表为准。 */
const adoptTrackIdentities = (previous: BridgeTrackProjection[], incoming: BridgeTrackProjection[]) => (
    incoming.map(track => {
        const old = previous.find(item => item.id === track.id);
        return old && sameTrackFields(old, track) ? old : track;
    })
);

/** tracksChanged 增量合并（vendor Ti.wi）：按 id 覆盖，searchableChanged 已由宿主保证需要重查时忽略。 */
const mergeTrackUpdates = (previous: BridgeTrackProjection[], data: unknown): BridgeTrackProjection[] => {
    if (!Array.isArray(data)) return previous;
    const updates = (data as { updates?: unknown[] }).updates;
    if (!Array.isArray(updates)) return previous;
    let next = previous;
    for (const entry of updates) {
        const record = entry as { track?: unknown } | null;
        const track = record && typeof record === 'object'
            ? (record as { track?: unknown }).track
            : undefined;
        const projectionRaw = (track ?? {}) as Record<string, unknown>;
        const projected = {
            ...projectionRaw,
            // tracksChanged 的 track 是宿主歌曲对象或投影，二者都缺投影字段时用 id 找旧条目保留展示值。
        };
        const id = typeof projected.id === 'string' ? projected.id : '';
        if (!id) continue;
        const index = next.findIndex(item => item.id === id);
        if (index < 0) continue;
        const merged: BridgeTrackProjection = {
            ...next[index],
            ...projected,
            id,
            title: typeof projected.title === 'string' ? projected.title : next[index].title,
            artist: typeof projected.artist === 'string' ? projected.artist : next[index].artist,
            album: typeof projected.album === 'string' ? projected.album : next[index].album,
            duration: typeof projected.duration === 'number' && Number.isFinite(projected.duration)
                ? projected.duration
                : next[index].duration,
            cover: typeof projected.cover === 'string' ? projected.cover : next[index].cover,
            liked: typeof projected.liked === 'boolean' ? projected.liked : next[index].liked,
            filePath: typeof projected.filePath === 'string' ? projected.filePath : next[index].filePath,
            format: typeof projected.format === 'string' ? projected.format : next[index].format,
        };
        if (sameTrackFields(next[index], merged)) continue;
        next = [...next.slice(0, index), merged, ...next.slice(index + 1)];
    }
    return next;
};

const toMessage = (error: unknown): string => (
    error instanceof Error ? error.message : String(error)
);

/** state 投影的形状判据（vendor y.current 启发式的结构化版本）。 */
const isStateLike = (value: unknown): value is Record<string, unknown> => (
    !!value && typeof value === 'object' && 'currentTrack' in value && 'position' in value
);

/** 宿主 state 的 uiLanguage 是界面语言权威；只在真的不同时切换（vendor zA 同款）。 */
const syncUiLanguage = (language: string | null | undefined): void => {
    if (language && language !== i18n.language) {
        void i18n.changeLanguage(language);
    }
};

export interface LocalPlayerController {
    connected: boolean;
    state: BridgeStateProjection | null;
    /** 墙上画的列表（listTracks 目录，按 playlistId 取全量），已映射成上游 SongResult。 */
    queue: ReturnType<typeof toSongResult>[];
    /**
     * 真实播放队列（getQueue 全量翻页）。仅供官方 WallToolsQueueIsland 投影使用；
     * 墙面数据源仍是 listTracks 目录（B7 拍板），两者不是同一份。
     */
    playQueue: ReturnType<typeof toSongResult>[];
    currentSong: ReturnType<typeof toSongResult> | null;
    tracks: BridgeTrackProjection[];
    /** 当前 tracks 的来源：library=listTracks 目录；unavailable=目录拉取失败（不回落队列）。 */
    tracksSource: TracksSource;
    /** 当前墙面目录的 playlistId（library/local-only/special-liked/local-playlist:*）。 */
    tracksPlaylistId: string;
    /** 当前目录的总条数（宿主 pageTracks.total，含未翻到的部分）。 */
    tracksTotal: number;
    /** 播放头在当前目录里的位置；-1=未定位。仅诊断/高亮用，墙的 section 由 currentSong 决定。 */
    currentIndex: number;
    /** listPlaylists 的结果（全部音乐/本地音乐/特别喜欢 + 自建歌单）。 */
    playlists: HostPlaylistProjection[];
    error: string | null;
    currentTime: MotionValue<number>;
    lyricCurrentTime: MotionValue<number>;
    loopMode: 'off' | 'all' | 'one';
    lyrics: LyricData | null;
    /** 当前曲已确认拿不到歌词（用于本地降级文案）。 */
    lyricsUnavailable: boolean;
    /**
     * 最近一次歌词请求/回执对应的 trackId（含空行回执）；无当前曲或已切歌清空。
     * 只读镜像给舞台 data-lyric-track-id，便于探针与报障。
     */
    lyricsLoadedFor: string | null;
    command: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
    pause: () => Promise<unknown>;
    resume: () => Promise<unknown>;
    /** 切歌单：先让宿主 switchPlaylist（返回 getState），再用 listTracks(playlistId) 刷新墙。 */
    switchToPlaylist: (playlistId: string) => Promise<void>;
    refreshPlaylists: () => Promise<void>;
    clearError: () => void;
}

export function useLocalPlayer(): LocalPlayerController {
    const [state, setState] = useState<BridgeStateProjection | null>(null);
    const [tracks, setTracks] = useState<BridgeTrackProjection[]>([]);
    // 真实播放队列（官方队列浮岛的只读投影用）；与墙面目录分开维护。
    const [playQueue, setPlayQueue] = useState<BridgeTrackProjection[]>([]);
    const [tracksSource, setTracksSource] = useState<TracksSource>('library');
    const [tracksPlaylistId, setTracksPlaylistId] = useState('library');
    const [tracksTotal, setTracksTotal] = useState(0);
    const [currentIndex, setCurrentIndex] = useState(-1);
    const [playlists, setPlaylists] = useState<HostPlaylistProjection[]>([]);
    const [lyricsLines, setLyricsLines] = useState<Line[]>([]);
    const [lyricsLoadedFor, setLyricsLoadedFor] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const stateRef = useRef<BridgeStateProjection | null>(null);
    const tracksRef = useRef<BridgeTrackProjection[]>([]);
    const tracksSourceRef = useRef<TracksSource>('library');
    const tracksPlaylistIdRef = useRef('library');
    /**
     * 初始播放源只播种一次：进入 Folia 时若主应用已在自建歌单/特别喜欢，墙面目录与切换器
     * 高亮都要跟宿主 getState().playbackPlaylistId 对齐。之后 PlaylistSwitcher 的显式选择优先，
     * 不被后续 state 事件反复改写（见 applyState / switchToPlaylist）。
     */
    const didSeedPlaylistRef = useRef(false);
    const lyricsTrackIdRef = useRef<string | null>(null);
    const lyricsRequestSeq = useRef(0);
    /**
     * 歌词行的 ref 镜像：audio 事件回调是长生命周期闭包，不能读 React state（会拿到旧值）。
     * 任何 setLyricsLines 都必须同步写这里。
     */
    const lyricsLinesRef = useRef<Line[]>([]);
    /** 空行退避重试 timer（卸载/切歌/拿到内容时清理）。 */
    const lyricsRetryTimerRef = useRef<number | null>(null);
    /** 已消耗的退避档位数（0..LYRIC_RETRY_DELAYS_MS.length，用完转稳态补拉）。 */
    const lyricsRetryAttemptRef = useRef(0);
    /** 下次允许请求的时间戳；重试 timer 与心跳共用同一闸门。 */
    const lyricsNextAllowedAtRef = useRef(0);
    /** 上次主动请求时间戳；心跳节流用。 */
    const lyricsLastRequestAtRef = useRef(0);
    /** 当前挂着的重试 timer 对应的 trackId；切歌即失效。 */
    const lyricsRetryTrackIdRef = useRef<string | null>(null);
    /** 命令路径（play/next…）切歌时复用主 effect 里的 getLyrics 请求，避免重复实现与竞态。 */
    const requestLyricsRef = useRef<() => void>(() => undefined);
    /** 同上：命令路径切歌时重置本曲重试预算/闸门。 */
    const resetLyricRetryRef = useRef<() => void>(() => undefined);
    const lastQueueRevisionRef = useRef<number | null>(null);
    const queueRefreshTimer = useRef<number | null>(null);
    /**
     * 重取序号：各自独立，只接受本函数最后一次调用的结果。
     * 墙面目录（listTracks）与真实播放队列（getQueue）是两份数据、两条刷新链，
     * 共用一个序号会让「同时连发两者」时后发者把先发者的在途结果判成 stale 静默丢弃
     * （queueRevision 防抖 / visibility / visibilitychange / 命令后都会同步连发）。
     */
    const tracksRequestSeq = useRef(0);
    const playQueueRequestSeq = useRef(0);
    const refreshRef = useRef<{
        refreshState: () => void;
        refreshTracks: (playlistId?: string) => Promise<void>;
        refreshPlayQueue: () => Promise<void>;
        refreshPlaylists: () => Promise<void>;
    } | null>(null);

    // 平滑时钟锚点：state tick（可见 5Hz）写入，rAF 在两拍之间连续推进。
    const anchorRef = useRef({ position: 0, duration: 0, playing: false, rate: 1, at: 0 });

    // MotionValue 保持身份：ProgressBar / LatticeChromeTime 通过 useMotionValueEvent 订阅它。
    const currentTime = useMemo(() => motionValue(0), []);
    const lyricCurrentTime = useMemo(() => motionValue(0), []);

    useEffect(() => {
        const transport = getBridgeTransport();
        if (!transport.isConnected()) {
            setError(BRIDGE_NOT_CONNECTED_MESSAGE);
            return undefined;
        }
        let alive = true;
        transport.ensureListener();
        const stopActivityGate = transport.installActivityGate();

        /** 清理重试 timer；切歌/卸载/拿到内容时调用。 */
        const clearLyricRetryTimer = () => {
            if (lyricsRetryTimerRef.current !== null) window.clearTimeout(lyricsRetryTimerRef.current);
            lyricsRetryTimerRef.current = null;
            lyricsRetryTrackIdRef.current = null;
        };

        /** 切歌/卸载：清空本曲的全部重试档位与闸门。 */
        const resetLyricRetryState = () => {
            clearLyricRetryTimer();
            lyricsRetryAttemptRef.current = 0;
            lyricsNextAllowedAtRef.current = 0;
            lyricsLastRequestAtRef.current = 0;
        };

        /** 该 trackId 仍是宿主当前曲才算有效（切歌即失效）。 */
        const isCurrentLyricTrack = (trackId: string | null): boolean => (
            !!trackId && trackId === (stateRef.current?.currentTrack?.id ?? null)
        );

        const requestLyrics = () => {
            const currentId = stateRef.current?.currentTrack?.id ?? null;
            if (!currentId) {
                setLyricsLoadedFor(null);
                lyricsLinesRef.current = [];
                setLyricsLines([]);
                return;
            }
            const now = Date.now();
            // 统一时间闸门：重试 timer、心跳、切歌首发都先过这里，避免并发/重复请求。
            // B14：不再有每曲请求次数上限，只按「下次允许时间」节流。
            if (!canIssueLyricRequest({
                now,
                nextAllowedAt: lyricsNextAllowedAtRef.current,
            })) return;
            lyricsNextAllowedAtRef.current = now;
            lyricsLastRequestAtRef.current = now;
            const seq = ++lyricsRequestSeq.current;
            transport.request('getLyrics')
                .then((raw: unknown) => {
                    if (!alive || seq !== lyricsRequestSeq.current) return;
                    const page = normalizeHostLyrics(raw);
                    if (page.trackId && page.trackId !== currentId) return;
                    const lines = toLyricLines(page);
                    setLyricsLoadedFor(currentId);
                    lyricsLinesRef.current = lines;
                    setLyricsLines(lines);
                    if (lines.length > 0) {
                        // 拿到内容即以内容为准：撤掉重试 timer，重置本曲退避档位与闸门。
                        clearLyricRetryTimer();
                        lyricsRetryAttemptRef.current = 0;
                        lyricsNextAllowedAtRef.current = 0;
                        return;
                    }
                    // 空行：只要还是当前曲就排重试（暂停中由 planLyricRetry 顺延、不吞档）。
                    if (isCurrentLyricTrack(currentId)) {
                        scheduleLyricRetry(currentId);
                    }
                })
                .catch(() => {
                    // 拉取失败同样按空行处理（保持空行，排重试补拉；不弹错误）。
                    if (!alive || seq !== lyricsRequestSeq.current) return;
                    if (isCurrentLyricTrack(currentId)) {
                        scheduleLyricRetry(currentId);
                    }
                });
        };

        /**
         * 空行退避重试：档位用完后进入稳态，按 LYRIC_STEADY_INTERVAL_MS 持续补拉
         * （与心跳共用 lyricsNextAllowedAtRef，不会同时打宿主），直到拿到非空回执 /
         * 切歌 / 卸载；暂停中按短间隔顺延、不吞档。
         *
         * B13.1 修「暂停吞档」：旧实现排 timer 前就自增 attempt，timer 触发时若已暂停
         * 只是 return，白消耗一档并中断退避链。现在改为触发时先判暂停——
         * 暂停则按 LYRIC_PAUSE_RECHECK_MS 顺延、**不消耗档位**；恢复播放后仍按原档位退避。
         * 只有真正发起请求的那次才 consumeAttempt。
         */
        const scheduleLyricRetry = (trackId: string) => {
            clearLyricRetryTimer();
            lyricsRetryTrackIdRef.current = trackId;
            const arm = () => {
                // 排队时按当前档位 + 当前播放态决定等待时长（暂停态给短顺延）。
                const plan = planLyricRetry({
                    attempt: lyricsRetryAttemptRef.current,
                    playing: stateRef.current?.playing !== false,
                });
                lyricsRetryTimerRef.current = window.setTimeout(() => {
                    lyricsRetryTimerRef.current = null;
                    // 切歌即失效：timer 只服务调度它时那首曲。
                    if (!alive || lyricsRetryTrackIdRef.current !== trackId) return;
                    if (lyricsLinesRef.current.length > 0) return;
                    // 触发时再判一次（B13.1 核心分支）：暂停则顺延、不吞档。
                    const fire = planLyricRetry({
                        attempt: lyricsRetryAttemptRef.current,
                        playing: stateRef.current?.playing !== false,
                    });
                    if (fire.deferred) {
                        arm();
                        return;
                    }
                    // 真正发起请求时才消耗当前档位。
                    if (fire.consumeAttempt) lyricsRetryAttemptRef.current += 1;
                    requestLyrics();
                }, plan.delayMs);
            };
            arm();
        };

        const applyLyrics = (raw: unknown) => {
            if (!alive) return;
            const page = normalizeHostLyrics(raw);
            const currentId = stateRef.current?.currentTrack?.id ?? null;
            // 宿主事件带 trackId 时只认当前曲的回执；不带则按当前曲处理。
            if (page.trackId && currentId && page.trackId !== currentId) return;
            const targetId = currentId ?? page.trackId ?? null;
            if (!targetId) return;
            const lines = toLyricLines(page);
            setLyricsLoadedFor(targetId);
            lyricsLinesRef.current = lines;
            setLyricsLines(lines);
            if (lines.length > 0) {
                // 拿到内容即以内容为准：撤掉重试 timer，重置本曲退避档位与闸门。
                clearLyricRetryTimer();
                lyricsRetryAttemptRef.current = 0;
                lyricsNextAllowedAtRef.current = 0;
            } else if (isCurrentLyricTrack(targetId)) {
                // 事件路径的空回执同样排重试（暂停中由 planLyricRetry 顺延、不吞档）。
                scheduleLyricRetry(targetId);
            }
        };

        /** audio 事件心跳：33ms 高频，只在「行空 + 播放中 + 距上次请求超过节流」时再请求一次。 */
        const handleLyricHeartbeat = () => {
            if (!alive) return;
            const currentId = stateRef.current?.currentTrack?.id ?? null;
            if (!currentId || lyricsTrackIdRef.current !== currentId) return;
            if (!shouldLyricHeartbeat({
                now: Date.now(),
                lastRequestAt: lyricsLastRequestAtRef.current,
                intervalMs: LYRIC_HEARTBEAT_INTERVAL_MS,
                playing: stateRef.current?.playing === true,
                linesLength: lyricsLinesRef.current.length,
            })) return;
            requestLyrics();
        };

        const applyState = (raw: unknown) => {
            if (!alive) return;
            const next = normalizeHostState(raw);
            const previous = stateRef.current;
            stateRef.current = next;
            setState(next);
            setError(null);
            // 初始播放源同步：宿主 getState().playbackPlaylistId 是主应用当前播放源。
            // 首次拿到时播种成墙面目录（拿不到就保持 'library'），之后用户显式切换优先。
            if (!didSeedPlaylistRef.current) {
                didSeedPlaylistRef.current = true;
                const hostPlaylistId = next.playbackPlaylistId;
                if (hostPlaylistId && tracksPlaylistIdRef.current !== hostPlaylistId) {
                    tracksPlaylistIdRef.current = hostPlaylistId;
                    setTracksPlaylistId(hostPlaylistId);
                }
            }
            // 界面语言以宿主 state.uiLanguage 为准（vendor zA 同款）：localPlayer 命名空间随之切换。
            syncUiLanguage(next.uiLanguage);
            const now = typeof performance === 'undefined' ? Date.now() : performance.now();
            anchorRef.current = {
                position: next.position,
                duration: next.duration,
                playing: next.playing,
                rate: next.playbackRate || 1,
                at: now,
            };
            currentTime.set(next.position);
            lyricCurrentTime.set(next.position);

            // 切歌：清空旧行并主动拉一次歌词（宿主也会在 700ms 节流后推 lyrics 事件）。
            const trackId = next.currentTrack?.id ?? null;
            if (trackId !== lyricsTrackIdRef.current) {
                lyricsTrackIdRef.current = trackId;
                resetLyricRetryState();
                lyricsLinesRef.current = [];
                setLyricsLines([]);
                setLyricsLoadedFor(null);
                if (trackId) requestLyrics();
            }

            /*
             * B14：resume 上升沿（含首次拿到 state、previous 为 null）且行仍空时补排一次重试，
             * 关闭「暂停中拿不到词、恢复播放后也没人再拉」的永久空窗。
             */
            if (trackId
                && lyricsLinesRef.current.length === 0
                && previous?.playing !== true
                && next.playing === true
            ) {
                // B15.1：恢复播放=新的取词机会，先把退避档位归零，避免稳态 5s 档上干等下一拍。
                lyricsRetryAttemptRef.current = 0;
                // 归零后重排 250ms 早拍，替换任何挂起 timer（state tick 不会为此风暴）。
                scheduleLyricRetry(trackId);
            }

            // 目录顺序与队列顺序可不一致：当前曲位置按 id 在已加载目录里定位；
            // 定位不到时不改写（保留上一次的值）。currentIndex 仅作诊断/高亮。
            if (trackId) {
                const located = tracksRef.current.findIndex(item => item.id === trackId);
                if (located >= 0) setCurrentIndex(located);
            }

            // 队列 revision 变化：宿主面板可能改队列/切播放源，重取一次目录并重新定位（防抖）。
            const previousRevision = lastQueueRevisionRef.current;
            lastQueueRevisionRef.current = next.queueRevision;
            if (previousRevision !== null && next.queueRevision !== previousRevision) {
                if (queueRefreshTimer.current !== null) window.clearTimeout(queueRefreshTimer.current);
                queueRefreshTimer.current = window.setTimeout(() => {
                    queueRefreshTimer.current = null;
                    if (!alive) return;
                    void refreshRef.current?.refreshTracks();
                    void refreshRef.current?.refreshPlayQueue();
                }, 120);
            }
        };

        const refreshState = () => transport.request('getState')
            .then(applyState)
            .catch((requestError: unknown) => {
                if (alive) setError(toMessage(requestError));
            });

        /**
         * 目录语义：listTracks({ playlistId }) 一次性翻完（宿主 limit≤1000）。
         * 这是「全部可见曲」双池目录，墙按它画；不再把播放队列当墙面列表。
         *
         * getQueue 仅用于校准 currentIndex：取一页拿到宿主 currentIdx/revision；
         * 拿不到或位置对不上当前曲时，用 currentSong.id 在目录里定位。
         */
        const refreshTracks = async (playlistId?: string) => {
            const previousPlaylistId = tracksPlaylistIdRef.current;
            if (playlistId !== undefined && playlistId !== previousPlaylistId) {
                tracksPlaylistIdRef.current = playlistId;
                setTracksPlaylistId(playlistId);
            }
            const targetPlaylistId = tracksPlaylistIdRef.current;
            const requestSeq = ++tracksRequestSeq.current;
            const isStale = () => !alive || requestSeq !== tracksRequestSeq.current;

            /** 可选校准：getQueue 的 currentIndex 只有在确实指向当前曲时才采信。 */
            const resolveCurrentIndex = async (items: BridgeTrackProjection[]): Promise<number> => {
                const currentId = stateRef.current?.currentTrack?.id ?? null;
                let index = -1;
                try {
                    const raw = await transport.request('getQueue', { offset: 0, limit: QUEUE_PROBE_LIMIT });
                    if (!isStale()) {
                        const probe = normalizeHostTrackPage(raw);
                        if (probe.currentIndex >= 0 && probe.currentIndex < items.length) index = probe.currentIndex;
                        // 位置与当前曲不符（队列与目录顺序不同）时丢弃，交给 id 定位。
                        if (currentId && items[index]?.id !== currentId) index = -1;
                    }
                } catch {
                    // getQueue 不可用：明确降级为 id 定位，不是「把墙换成队列」。
                }
                if (index < 0 && currentId) index = items.findIndex(item => item.id === currentId);
                return index;
            };

            try {
                const items: BridgeTrackProjection[] = [];
                let offset = 0;
                let total = 0;
                for (let page = 0; page < TRACKS_MAX_PAGES; page += 1) {
                    const raw = await transport.request('listTracks', {
                        playlistId: targetPlaylistId,
                        offset,
                        limit: TRACKS_PAGE_LIMIT,
                    });
                    if (isStale()) return;
                    const normalized = normalizeHostTrackPage(raw);
                    if (page === 0) total = normalized.total;
                    items.push(...normalized.items);
                    if (!normalized.items.length) break;
                    offset += normalized.items.length;
                    if (offset >= total) break;
                }
                // 整表替换前按 id 去重并截到 total：跨页重叠/重复 id 不会进 tiles。
                const incoming = dedupeTrackProjections(items).slice(0, Math.max(0, total));
                const samePlaylist = tracksSourceRef.current === 'library'
                    && previousPlaylistId === targetPlaylistId
                    && tracksRef.current.length > 0;
                const merged = samePlaylist
                    ? mergeTrackPage(tracksRef.current, incoming)
                    : adoptTrackIdentities(tracksRef.current, incoming);
                tracksRef.current = merged;
                tracksSourceRef.current = 'library';
                setTracks(merged);
                setTracksSource('library');
                setTracksTotal(total);
                if (isStale()) return;
                const located = await resolveCurrentIndex(merged);
                if (!isStale()) setCurrentIndex(located);
            } catch (requestError) {
                // 目录拉取失败：保留上一次列表 + 显式错误条，绝不静默变成播放队列。
                if (isStale()) return;
                tracksSourceRef.current = 'unavailable';
                setTracksSource('unavailable');
                setError(toMessage(requestError));
            }
        };

        /**
         * 真实播放队列（getQueue 全量翻页，参数与目录一致）。
         * 失败时保留上一次的队列，不弹错误条（这只是官方队列浮岛的投影数据，不是墙面来源）。
         */
        const refreshPlayQueue = async () => {
            // 队列刷新只与队列刷新竞态：用独立序号，避免被并发的 refreshTracks 判 stale。
            const requestSeq = ++playQueueRequestSeq.current;
            const isStale = () => !alive || requestSeq !== playQueueRequestSeq.current;
            try {
                const items: BridgeTrackProjection[] = [];
                let offset = 0;
                let total = 0;
                for (let page = 0; page < TRACKS_MAX_PAGES; page += 1) {
                    const raw = await transport.request('getQueue', { offset, limit: TRACKS_PAGE_LIMIT });
                    if (isStale()) return;
                    const normalized = normalizeHostTrackPage(raw);
                    if (page === 0) total = normalized.total;
                    items.push(...normalized.items);
                    if (!normalized.items.length) break;
                    offset += normalized.items.length;
                    if (offset >= total) break;
                }
                if (isStale()) return;
                setPlayQueue(dedupeTrackProjections(items).slice(0, Math.max(0, total)));
            } catch {
                // 拿不到就不更新：浮岛显示上一次的成功结果。
            }
        };

        /** listPlaylists：全部音乐/本地音乐/特别喜欢 + 自建歌单（名字与数量一律用宿主返回）。 */
        const refreshPlaylists = async () => {
            try {
                const raw = await transport.request('listPlaylists');
                if (!alive) return;
                setPlaylists(normalizeHostPlaylists(raw));
            } catch {
                // 歌单列表是辅助信息：拿不到就保留旧列表，不遮挡墙面。
            }
        };

        refreshRef.current = { refreshState, refreshTracks, refreshPlaylists, refreshPlayQueue };
        requestLyricsRef.current = requestLyrics;
        resetLyricRetryRef.current = resetLyricRetryState;
        // 先 getState 播种宿主当前播放源，再用该 playlistId 拉目录，避免启动瞬间画错源。
        void (async () => {
            await refreshState();
            await refreshTracks();
            void refreshPlayQueue();
        })();
        void refreshPlaylists();

        const unsubscribes = [
            transport.subscribe('state', applyState),
            transport.subscribe('lyrics', applyLyrics),
            transport.subscribe('audio', (data) => {
                // FFT 事件高频（33ms）：只进内存缓存，不进 React 状态。
                consumeAudioEvent(data);
                // 心跳兜底：行仍空且宿主在播时，按节流间隔补一次 getLyrics。
                handleLyricHeartbeat();
            }),
            transport.subscribe('tracksChanged', (data) => {
                if (!alive) return;
                const next = mergeTrackUpdates(tracksRef.current, data);
                tracksRef.current = next;
                setTracks(next);
            }),
            transport.subscribe('visibility', (data) => {
                if (!alive) return;
                const active = Boolean(data && typeof data === 'object' && (data as { active?: unknown }).active);
                if (active) {
                    void refreshState();
                    void refreshPlaylists();
                    void refreshTracks();
                    void refreshPlayQueue();
                    // B14：恢复可见时若仍空行、仍是当前曲，补排一次。
                    const visibleTrackId = lyricsTrackIdRef.current;
                    if (visibleTrackId
                        && lyricsLinesRef.current.length === 0
                        && isCurrentLyricTrack(visibleTrackId)
                    ) {
                        // B15.1：重新可见=新的取词机会，归零档位后再补拉，避免等稳态 5s 档。
                        lyricsRetryAttemptRef.current = 0;
                        // 归零后重排 250ms 早拍，替换任何挂起 timer（visibility 为边沿触发，不会风暴）。
                        scheduleLyricRetry(visibleTrackId);
                    }
                }
            }),
        ];

        const onVisibilityChange = () => {
            if (document.visibilityState === 'visible') {
                void refreshState();
                void refreshPlaylists();
                void refreshTracks();
                void refreshPlayQueue();
                // B14：同 visibility 事件——恢复可见时仍空行则补排一次重试。
                const visibleTrackId = lyricsTrackIdRef.current;
                if (visibleTrackId
                    && lyricsLinesRef.current.length === 0
                    && isCurrentLyricTrack(visibleTrackId)
                ) {
                    // B15.1：重新可见=新的取词机会，归零档位后再补拉，避免等稳态 5s 档。
                    lyricsRetryAttemptRef.current = 0;
                    // 归零后重排 250ms 早拍，替换任何挂起 timer（visibilitychange 为边沿触发，不会风暴）。
                    scheduleLyricRetry(visibleTrackId);
                }
            }
        };
        document.addEventListener('visibilitychange', onVisibilityChange);

        return () => {
            alive = false;
            unsubscribes.forEach((unsubscribe) => unsubscribe());
            stopActivityGate();
            document.removeEventListener('visibilitychange', onVisibilityChange);
            if (queueRefreshTimer.current !== null) window.clearTimeout(queueRefreshTimer.current);
            queueRefreshTimer.current = null;
            // 歌词重试 timer 一并清理，避免卸载后仍打宿主。
            clearLyricRetryTimer();
            resetLyricRetryState();
            lyricsRequestSeq.current += 1;
            playQueueRequestSeq.current += 1;
            requestLyricsRef.current = () => undefined;
            resetLyricRetryRef.current = () => undefined;
            refreshRef.current = null;
        };
    }, [currentTime, lyricCurrentTime]);

    // 平滑时钟：可见时逐帧推进；暂停/隐藏时由门控的 rAF 自然停住。
    useEffect(() => {
        if (typeof window === 'undefined') return undefined;
        let stopped = false;
        let handle = 0;
        const step = () => {
            if (stopped) return;
            const anchor = anchorRef.current;
            let value = anchor.position;
            if (anchor.playing) {
                value = anchor.position + ((performance.now() - anchor.at) / 1000) * anchor.rate;
                // 有已知时长时不要跑过头（下一拍 state 会纠正）。
                if (anchor.duration > 0 && value > anchor.duration) value = anchor.duration;
            }
            currentTime.set(value);
            lyricCurrentTime.set(value);
            handle = window.requestAnimationFrame(step);
        };
        handle = window.requestAnimationFrame(step);
        return () => {
            stopped = true;
            if (handle) window.cancelAnimationFrame(handle);
        };
    }, [currentTime, lyricCurrentTime]);

    const command = useCallback(async (method: string, params: Record<string, unknown> = {}) => {
        const transport = getBridgeTransport();
        try {
            const result = await transport.request(method, params);
            // vendor y.current 启发式：含 currentTrack + position 即视为 state；否则非查询方法补 getState。
            if (isStateLike(result)) {
                const next = normalizeHostState(result);
                stateRef.current = next;
                setState(next);
                setError(null);
                syncUiLanguage(next.uiLanguage);
                const now = typeof performance === 'undefined' ? Date.now() : performance.now();
                anchorRef.current = {
                    position: next.position,
                    duration: next.duration,
                    playing: next.playing,
                    rate: next.playbackRate || 1,
                    at: now,
                };
                currentTime.set(next.position);
                lyricCurrentTime.set(next.position);
                const trackId = next.currentTrack?.id ?? null;
                if (trackId !== lyricsTrackIdRef.current) {
                    lyricsTrackIdRef.current = trackId;
                    resetLyricRetryRef.current();
                    lyricsLinesRef.current = [];
                    setLyricsLines([]);
                    setLyricsLoadedFor(null);
                    // 命令切歌与 state 事件共用同一请求入口（带序号防竞态）。
                    requestLyricsRef.current();
                }
            } else if (!QUERY_METHODS.has(method)) {
                void refreshRef.current?.refreshState();
            }
            if (QUEUE_MUTATING_METHODS.has(method)) {
                // play/next/previous 等不保证 bump queueRevision，立即重取一次队列页。
                void refreshRef.current?.refreshTracks();
                void refreshRef.current?.refreshPlayQueue();
            }
            return result;
        } catch (requestError) {
            setError(toMessage(requestError));
            throw requestError;
        }
    }, [currentTime, lyricCurrentTime]);

    const pause = useCallback(() => command('pause'), [command]);
    const resume = useCallback(() => command('resume'), [command]);

    /**
     * 切歌单：先让宿主 switchPlaylist（它返回 getState，command 顺带应用），
     * 再用 listTracks({ playlistId }) 重取该源目录刷新墙面，最后同步宿主返回的歌单名/数量。
     */
    const switchToPlaylist = useCallback(async (playlistId: string) => {
        // 用户显式选择优先于初始播种：即使首次 getState 还没回来也不被它覆盖。
        didSeedPlaylistRef.current = true;
        await command('switchPlaylist', { playlistId });
        tracksPlaylistIdRef.current = playlistId;
        setTracksPlaylistId(playlistId);
        await refreshRef.current?.refreshTracks(playlistId);
        await refreshRef.current?.refreshPlaylists();
    }, [command]);

    const refreshPlaylists = useCallback(async () => {
        await refreshRef.current?.refreshPlaylists();
    }, []);

    const queue = useMemo(() => tracks.map(toSongResult), [tracks]);

    // 真实播放队列（官方队列浮岛投影用），与上面的墙面目录不是同一份。
    const playQueueSongs = useMemo(() => playQueue.map(toSongResult), [playQueue]);

    const currentSong = useMemo(() => (
        state?.currentTrack ? toSongResult(state.currentTrack) : null
    ), [state]);

    const loopMode = toLoopMode(state?.playMode ?? 'loop');

    const currentTrackId = state?.currentTrack?.id ?? null;
    const lyrics = useMemo<LyricData | null>(() => (
        currentTrackId && lyricsLoadedFor === currentTrackId && lyricsLines.length > 0
            ? { lines: lyricsLines }
            : null
    ), [currentTrackId, lyricsLines, lyricsLoadedFor]);
    const lyricsUnavailable = Boolean(
        currentTrackId && lyricsLoadedFor === currentTrackId && lyricsLines.length === 0,
    );

    return {
        connected: true,
        state,
        queue,
        playQueue: playQueueSongs,
        currentSong,
        tracks,
        tracksSource,
        tracksPlaylistId,
        tracksTotal,
        currentIndex,
        playlists,
        error,
        currentTime,
        lyricCurrentTime,
        loopMode,
        lyrics,
        lyricsUnavailable,
        lyricsLoadedFor,
        command,
        pause,
        resume,
        switchToPlaylist,
        refreshPlaylists,
        clearError: () => setError(null),
    };
}
