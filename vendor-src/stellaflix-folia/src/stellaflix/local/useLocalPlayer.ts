// 本地播放器控制器 Hook：挂载即从桥拉 getState/getQueue，订阅宿主事件，包装命令副作用。
//
// 对齐 vendor `di()`（控制器）与 `Ti()`（列表 Hook）：
// - 成功副作用沿用「像 state 就当 state，否则非查询方法补一次 getState」的启发式；
// - 列表主数据源改为 getQueue（真实播放队列）；getQueue 失败或队列为空时明确降级 listTracks；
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
    dedupeTrackProjections,
    normalizeHostLyrics,
    normalizeHostState,
    normalizeHostTrackPage,
    normalizeTrackPage,
    toLoopMode,
    toLyricLines,
    toSongResult,
    type BridgeStateProjection,
    type BridgeTrackProjection,
} from './localPlayerData';

/** 这些方法的返回不是 state，命令成功后不需要补取 getState。 */
const QUERY_METHODS = new Set(['listTracks', 'listPlaylists', 'getQueue', 'getLyrics']);

/** 会改动队列顺序/内容的命令：成功后立即重取队列页，不等下一拍 state 的 queueRevision。 */
const QUEUE_MUTATING_METHODS = new Set(['play', 'playQueue', 'setQueue', 'addToQueue', 'next', 'previous']);

/** getQueue 分页参数（宿主 pageTracks 的 limit 上限是 1000）。 */
const QUEUE_PAGE_LIMIT = 1000;
/** 一次性最多取 10 页 = 10,000 首；再大的队列留给后续虚拟列表切片。 */
const QUEUE_MAX_PAGES = 10;
/** listTracks 兼容路径的单页大小，保持第一片行为。 */
const LIBRARY_FALLBACK_LIMIT = 200;

export type TracksSource = 'queue' | 'library';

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
    /** 墙上画的列表（getQueue 优先，library 兼容降级），已映射成上游 SongResult。 */
    queue: ReturnType<typeof toSongResult>[];
    currentSong: ReturnType<typeof toSongResult> | null;
    tracks: BridgeTrackProjection[];
    /** 当前 tracks 的来源：queue=真实播放队列；library=getQueue 不可用时的曲库降级。 */
    tracksSource: TracksSource;
    /** 队列模式下的播放头位置（getQueue.currentIndex）；library 模式为 -1。 */
    currentIndex: number;
    error: string | null;
    currentTime: MotionValue<number>;
    lyricCurrentTime: MotionValue<number>;
    loopMode: 'off' | 'all' | 'one';
    lyrics: LyricData | null;
    /** 当前曲已确认拿不到歌词（用于本地降级文案）。 */
    lyricsUnavailable: boolean;
    command: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
    pause: () => Promise<unknown>;
    resume: () => Promise<unknown>;
    clearError: () => void;
}

export function useLocalPlayer(): LocalPlayerController {
    const [state, setState] = useState<BridgeStateProjection | null>(null);
    const [tracks, setTracks] = useState<BridgeTrackProjection[]>([]);
    const [tracksSource, setTracksSource] = useState<TracksSource>('queue');
    const [currentIndex, setCurrentIndex] = useState(-1);
    const [lyricsLines, setLyricsLines] = useState<Line[]>([]);
    const [lyricsLoadedFor, setLyricsLoadedFor] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const stateRef = useRef<BridgeStateProjection | null>(null);
    const tracksRef = useRef<BridgeTrackProjection[]>([]);
    const tracksSourceRef = useRef<TracksSource>('queue');
    const lyricsTrackIdRef = useRef<string | null>(null);
    const lyricsRequestSeq = useRef(0);
    /** 命令路径（play/next…）切歌时复用主 effect 里的 getLyrics 请求，避免重复实现与竞态。 */
    const requestLyricsRef = useRef<() => void>(() => undefined);
    const lastQueueRevisionRef = useRef<number | null>(null);
    const queueRefreshTimer = useRef<number | null>(null);
    /** 重取序号：只接受最后一次 refreshTracks 的结果，避免并发翻页互相覆盖/追加。 */
    const tracksRequestSeq = useRef(0);
    const refreshRef = useRef<{ refreshState: () => void; refreshTracks: () => void; } | null>(null);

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

        const applyLyrics = (raw: unknown) => {
            if (!alive) return;
            const page = normalizeHostLyrics(raw);
            const currentId = stateRef.current?.currentTrack?.id ?? null;
            // 宿主事件带 trackId 时只认当前曲的回执；不带则按当前曲处理。
            if (page.trackId && currentId && page.trackId !== currentId) return;
            const targetId = currentId ?? page.trackId ?? null;
            if (!targetId) return;
            setLyricsLoadedFor(targetId);
            setLyricsLines(toLyricLines(page));
        };

        const requestLyrics = () => {
            const currentId = stateRef.current?.currentTrack?.id ?? null;
            if (!currentId) {
                setLyricsLoadedFor(null);
                setLyricsLines([]);
                return;
            }
            const seq = ++lyricsRequestSeq.current;
            transport.request('getLyrics')
                .then((raw: unknown) => {
                    if (!alive || seq !== lyricsRequestSeq.current) return;
                    const page = normalizeHostLyrics(raw);
                    if (page.trackId && page.trackId !== currentId) return;
                    setLyricsLoadedFor(currentId);
                    setLyricsLines(toLyricLines(page));
                })
                .catch(() => {
                    // 歌词拉取失败：保持空行，交给空态文案兜底（vendor 同样不弹错误）。
                });
        };

        const applyState = (raw: unknown) => {
            if (!alive) return;
            const next = normalizeHostState(raw);
            stateRef.current = next;
            setState(next);
            setError(null);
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
                setLyricsLines([]);
                setLyricsLoadedFor(null);
                if (trackId) requestLyrics();
            }

            // 队列 revision 变化：真实队列可能被宿主面板改动，重取一次（防抖）。
            // 不区分当前来源：library 降级期间队列若被填充，也要能升回 queue。
            const previousRevision = lastQueueRevisionRef.current;
            lastQueueRevisionRef.current = next.queueRevision;
            if (previousRevision !== null && next.queueRevision !== previousRevision) {
                if (queueRefreshTimer.current !== null) window.clearTimeout(queueRefreshTimer.current);
                queueRefreshTimer.current = window.setTimeout(() => {
                    queueRefreshTimer.current = null;
                    if (alive) void refreshRef.current?.refreshTracks();
                }, 120);
            }
        };

        const refreshState = () => transport.request('getState')
            .then(applyState)
            .catch((requestError: unknown) => {
                if (alive) setError(toMessage(requestError));
            });

        /**
         * 队列语义：getQueue 一次性翻完（宿主 limit≤1000）。失败或队列为空时
         * 明确降级 listTracks（曲库条目仍能在墙上点播）。
         *
         * TODO(search): 宿主 pageTracks/getQueue 支持 query + offset 的检索，但本切片没有搜索框，
         * vendor Ti 的 query 防抖/最小间隔未接线 —— 当前是「整队列一次取」的明确降级。
         */
        const refreshTracks = async () => {
            const requestSeq = ++tracksRequestSeq.current;
            const isStale = () => !alive || requestSeq !== tracksRequestSeq.current;
            try {
                const items: BridgeTrackProjection[] = [];
                let offset = 0;
                let total = 0;
                let headIndex = -1;
                for (let page = 0; page < QUEUE_MAX_PAGES; page += 1) {
                    const raw = await transport.request('getQueue', { offset, limit: QUEUE_PAGE_LIMIT });
                    if (isStale()) return;
                    const normalized = normalizeHostTrackPage(raw);
                    if (page === 0) {
                        total = normalized.total;
                        headIndex = normalized.currentIndex;
                    }
                    items.push(...normalized.items);
                    if (!normalized.items.length) break;
                    offset += normalized.items.length;
                    if (offset >= total) break;
                }
                // 整表替换前先按 id 去重并截到 total：跨页重叠/重复 id 不会进 tiles。
                const incoming = dedupeTrackProjections(items).slice(0, Math.max(0, total));
                if (alive && total > 0 && incoming.length > 0) {
                    const previousSource = tracksSourceRef.current;
                    const merged = previousSource === 'queue'
                        ? mergeTrackPage(tracksRef.current, incoming)
                        : adoptTrackIdentities(tracksRef.current, incoming);
                    tracksRef.current = merged;
                    tracksSourceRef.current = 'queue';
                    setTracks(merged);
                    setTracksSource('queue');
                    setCurrentIndex(headIndex);
                    return;
                }
                // 队列为空不是错误：降级曲库，墙面不因此空白。
            } catch {
                // getQueue 不可用（老宿主/裁剪页）：落到下面的 listTracks。
            }
            if (isStale()) return;
            try {
                const raw = await transport.request('listTracks', { limit: LIBRARY_FALLBACK_LIMIT });
                if (isStale()) return;
                const incoming = dedupeTrackProjections(normalizeTrackPage(raw));
                const merged = tracksSourceRef.current === 'library'
                    ? mergeTrackPage(tracksRef.current, incoming)
                    : adoptTrackIdentities(tracksRef.current, incoming);
                tracksRef.current = merged;
                tracksSourceRef.current = 'library';
                setTracks(merged);
                setTracksSource('library');
                setCurrentIndex(-1);
            } catch {
                // 列表失败兜底空页（不弹错误），与 vendor 的 Si 一致。
                if (alive && requestSeq === tracksRequestSeq.current) {
                    tracksRef.current = [];
                    tracksSourceRef.current = 'queue';
                    setTracks([]);
                    setTracksSource('queue');
                    setCurrentIndex(-1);
                }
            }
        };

        refreshRef.current = { refreshState, refreshTracks };
        requestLyricsRef.current = requestLyrics;
        void refreshState();
        void refreshTracks();

        const unsubscribes = [
            transport.subscribe('state', applyState),
            transport.subscribe('lyrics', applyLyrics),
            transport.subscribe('audio', (data) => {
                // FFT 事件高频（33ms）：只进内存缓存，不进 React 状态。
                consumeAudioEvent(data);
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
                    void refreshTracks();
                }
            }),
        ];

        const onVisibilityChange = () => {
            if (document.visibilityState === 'visible') {
                void refreshState();
                void refreshTracks();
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
            lyricsRequestSeq.current += 1;
            requestLyricsRef.current = () => undefined;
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
            }
            return result;
        } catch (requestError) {
            setError(toMessage(requestError));
            throw requestError;
        }
    }, [currentTime, lyricCurrentTime]);

    const pause = useCallback(() => command('pause'), [command]);
    const resume = useCallback(() => command('resume'), [command]);

    const queue = useMemo(() => tracks.map(toSongResult), [tracks]);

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
        currentSong,
        tracks,
        tracksSource,
        currentIndex,
        error,
        currentTime,
        lyricCurrentTime,
        loopMode,
        lyrics,
        lyricsUnavailable,
        command,
        pause,
        resume,
        clearError: () => setError(null),
    };
}
