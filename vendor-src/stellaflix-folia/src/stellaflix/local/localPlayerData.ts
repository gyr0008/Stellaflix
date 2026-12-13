// 宿主桥投影数据 → 上游播放模型的映射。
//
// 宿主 getState/listTracks 返回的是压缩投影（见 01-folia-host.js projectTrack/pageTracks）：
// { id, title, artist, album, duration(秒), cover, liked, filePath, format }。
// 上游 PosterWall / FloatingPlayerControls 需要 SongResult，这里只做最小无损映射：
// - sourceRef 一律按 local（宿主投影不区分本地/在线，但 id 已经是 trackId，键两侧一致即可）；
// - cover 放 album.coverUrl（getSongCoverUrl / buildLatticeTiles 都从这里取）。
import { PlayerState, type Line, type SongResult } from '@/types';

export type HostPlayMode = 'loop' | 'shuffle' | 'single';
export type HostUiLanguage = 'en' | 'zh-CN';
export type HostInterface = 'folia' | 'stellaflix';

export interface BridgeTrackProjection {
    id: string;
    title: string;
    artist: string;
    album: string;
    /** 秒。 */
    duration: number;
    cover: string;
    liked: boolean;
    filePath: string;
    format: string;
}

export interface BridgeStateProjection {
    currentTrack: BridgeTrackProjection | null;
    currentIndex: number;
    position: number;
    duration: number;
    playing: boolean;
    playbackRate: number;
    volume: number;
    muted: boolean;
    playMode: HostPlayMode;
    playbackPlaylistId: string | null;
    playbackPlaylistName: string | null;
    queueRevision: number;
    libraryRevision: number;
    lyricsRevision: number;
    uiLanguage: HostUiLanguage;
    interface: HostInterface;
}

const asFiniteNumber = (value: unknown, fallback = 0): number => (
    typeof value === 'number' && Number.isFinite(value) ? value : fallback
);

const asNonEmptyString = (value: unknown): string => (
    typeof value === 'string' ? value : ''
);

export const normalizeTrackProjection = (raw: unknown): BridgeTrackProjection | null => {
    if (!raw || typeof raw !== 'object') return null;
    const record = raw as Record<string, unknown>;
    const id = asNonEmptyString(record.id);
    if (!id) return null;
    return {
        id,
        title: asNonEmptyString(record.title) || id,
        artist: asNonEmptyString(record.artist),
        album: asNonEmptyString(record.album),
        duration: Math.max(0, asFiniteNumber(record.duration)),
        cover: asNonEmptyString(record.cover),
        liked: record.liked === true,
        filePath: asNonEmptyString(record.filePath),
        format: asNonEmptyString(record.format),
    };
};

/**
 * 宿主 listPlaylists 的条目（01-folia-host.js listPlaylists/projectPlaylist）：
 * { id, name, count, cover, readOnly }。名字与数量一律以宿主返回为准。
 */
export interface HostPlaylistProjection {
    id: string;
    name: string;
    count: number;
    readOnly: boolean;
}

export const normalizeHostPlaylists = (raw: unknown): HostPlaylistProjection[] => {
    if (!Array.isArray(raw)) return [];
    const playlists: HostPlaylistProjection[] = [];
    for (const entry of raw) {
        if (!entry || typeof entry !== 'object') continue;
        const record = entry as Record<string, unknown>;
        const id = asNonEmptyString(record.id);
        if (!id) continue;
        playlists.push({
            id,
            name: asNonEmptyString(record.name) || id,
            count: Math.max(0, Math.round(asFiniteNumber(record.count))),
            readOnly: record.readOnly === true,
        });
    }
    return playlists;
};

/** listTracks/getQueue 的 pageTracks 形状：{ items, total, offset, limit }。 */
export const normalizeTrackPage = (raw: unknown): BridgeTrackProjection[] => {
    if (!raw || typeof raw !== 'object') return [];
    const items = (raw as Record<string, unknown>).items;
    if (!Array.isArray(items)) return [];
    return dedupeTrackProjections(items
        .map(normalizeTrackProjection)
        .filter((track): track is BridgeTrackProjection => track !== null));
};

/**
 * 按 id 去重（保留首次出现、保持下发顺序）。
 *
 * getQueue 翻页 / queueRevision 防抖重取 / listTracks 降级都经过这里：即使宿主某一页
 * 因 revision 竞态出现重叠，或历史数据里同一 trackId 重复，墙面也不会画出重复卡片。
 */
export const dedupeTrackProjections = (tracks: BridgeTrackProjection[]): BridgeTrackProjection[] => {
    const seen = new Set<string>();
    const result: BridgeTrackProjection[] = [];
    for (const track of tracks) {
        if (seen.has(track.id)) continue;
        seen.add(track.id);
        result.push(track);
    }
    return result;
};

/**
 * getQueue 的分页页（含该 case 私有的 currentIndex / revision，见 bridge-peer-spec.md §3.2）。
 * listTracks 不返回这两个字段，缺省 -1 / 0，不影响统一处理。
 */
export interface HostTrackPage {
    items: BridgeTrackProjection[];
    total: number;
    offset: number;
    limit: number;
    currentIndex: number;
    revision: number;
}

export const normalizeHostTrackPage = (raw: unknown): HostTrackPage => {
    if (!raw || typeof raw !== 'object') {
        return { items: [], total: 0, offset: 0, limit: 0, currentIndex: -1, revision: 0 };
    }
    const record = raw as Record<string, unknown>;
    return {
        items: normalizeTrackPage(record),
        total: Math.max(0, Math.round(asFiniteNumber(record.total))),
        offset: Math.max(0, Math.round(asFiniteNumber(record.offset))),
        limit: Math.max(0, Math.round(asFiniteNumber(record.limit))),
        currentIndex: Math.round(asFiniteNumber(record.currentIndex, -1)),
        revision: Math.round(asFiniteNumber(record.revision)),
    };
};

/**
 * 宿主 getLyrics / lyrics 事件 → 上游歌词行。
 * 宿主行形状：{ time, endTime, text, translation, words:[{time,duration,text}] }；
 * 上游 Line 需要 { startTime, endTime, fullText, words:[{startTime,endTime,text}] }。
 * 宿主只过滤空文本行，fallback 占位行透传（B15）；这里对空文本行再兜一层。
 */
export interface HostLyricLine {
    startTime: number;
    endTime: number;
    fullText: string;
    translation?: string;
    words: Array<{ startTime: number; endTime: number; text: string; }>;
}

export interface HostLyricPage {
    trackId: string;
    lines: HostLyricLine[];
}

const asSeconds = (value: unknown, fallback = 0): number => (
    typeof value === 'number' && Number.isFinite(value) ? value : fallback
);

const asTrimmedString = (value: unknown): string => (
    typeof value === 'string' ? value.trim() : ''
);

export const normalizeHostLyrics = (raw: unknown): HostLyricPage => {
    const empty: HostLyricPage = { trackId: '', lines: [] };
    if (!raw || typeof raw !== 'object') return empty;
    const record = raw as Record<string, unknown>;
    const source = Array.isArray(record.lines) ? record.lines : [];
    const lines: HostLyricLine[] = [];
    for (const entry of source) {
        if (!entry || typeof entry !== 'object') continue;
        const line = entry as Record<string, unknown>;
        const fullText = asTrimmedString(line.text);
        if (!fullText) continue;
        const startTime = Math.max(0, asSeconds(line.time));
        const endTime = Math.max(startTime, asSeconds(line.endTime, startTime + 4.8));
        const rawWords = Array.isArray(line.words) ? line.words : [];
        const words = rawWords.map((word) => {
            const item = (word ?? {}) as Record<string, unknown>;
            const wordStart = Math.max(0, asSeconds(item.time, startTime));
            return {
                startTime: wordStart,
                endTime: Math.max(wordStart, wordStart + Math.max(0, asSeconds(item.duration, 0))),
                text: typeof item.text === 'string' ? item.text : '',
            };
        }).filter(word => word.text.length > 0);
        lines.push({
            startTime,
            endTime,
            fullText,
            ...(asTrimmedString(line.translation) ? { translation: asTrimmedString(line.translation) } : {}),
            words,
        });
    }
    return {
        trackId: typeof record.trackId === 'string' ? record.trackId : '',
        lines,
    };
};

/** 上游 Line：给 LatticeLyricsProvider / FloatingPlayerControls 的 lyrics 用。 */
export const toLyricLines = (page: HostLyricPage | null): Line[] => (
    page ? page.lines.map(line => ({
        startTime: line.startTime,
        endTime: line.endTime,
        fullText: line.fullText,
        ...(line.translation ? { translation: line.translation } : {}),
        words: line.words.map(word => ({ text: word.text, startTime: word.startTime, endTime: word.endTime })),
    })) : []
);

const normalizePlayMode = (value: unknown): HostPlayMode => (
    value === 'loop' || value === 'shuffle' || value === 'single' ? value : 'loop'
);

export const normalizeHostState = (raw: unknown): BridgeStateProjection => {
    const record = (raw ?? {}) as Record<string, unknown>;
    return {
        currentTrack: normalizeTrackProjection(record.currentTrack),
        currentIndex: Math.round(asFiniteNumber(record.currentIndex, -1)),
        position: Math.max(0, asFiniteNumber(record.position)),
        duration: Math.max(0, asFiniteNumber(record.duration)),
        playing: record.playing === true,
        playbackRate: asFiniteNumber(record.playbackRate, 1) || 1,
        volume: Math.min(1, Math.max(0, asFiniteNumber(record.volume, 1))),
        muted: record.muted === true,
        playMode: normalizePlayMode(record.playMode),
        playbackPlaylistId: typeof record.playbackPlaylistId === 'string' ? record.playbackPlaylistId : null,
        playbackPlaylistName: typeof record.playbackPlaylistName === 'string' ? record.playbackPlaylistName : null,
        queueRevision: Math.round(asFiniteNumber(record.queueRevision)),
        libraryRevision: Math.round(asFiniteNumber(record.libraryRevision)),
        lyricsRevision: Math.round(asFiniteNumber(record.lyricsRevision)),
        uiLanguage: record.uiLanguage === 'en' ? 'en' : 'zh-CN',
        interface: record.interface === 'stellaflix' ? 'stellaflix' : 'folia',
    };
};

/** 投影曲目 → 上游统一歌曲模型。列表与当前曲走同一映射，key 才能对上。 */
export const toSongResult = (track: BridgeTrackProjection): SongResult => ({
    id: track.id,
    name: track.title,
    artists: track.artist
        ? [{ id: 0, name: track.artist }]
        : [],
    album: {
        id: 0,
        name: track.album,
        ...(track.cover ? { coverUrl: track.cover } : {}),
    },
    durationMs: Math.round(track.duration * 1000),
    sourceRef: { kind: 'local', mediaId: track.id },
});

export const toPlayerState = (state: BridgeStateProjection | null): PlayerState => {
    if (!state || !state.currentTrack) return PlayerState.IDLE;
    return state.playing ? PlayerState.PLAYING : PlayerState.PAUSED;
};

/** 宿主 playMode → 上游循环语义。宿主没有 off，用 shuffle 顶替 off 档。 */
export const toLoopMode = (playMode: HostPlayMode): 'off' | 'all' | 'one' => (
    playMode === 'loop' ? 'all' : playMode === 'single' ? 'one' : 'off'
);

export const loopModeToPlayMode = (loopMode: 'off' | 'all' | 'one'): HostPlayMode => (
    loopMode === 'all' ? 'loop' : loopMode === 'one' ? 'single' : 'shuffle'
);

/** 上游循环三态循环（off → all → one）对应的宿主 setPlayMode 参数。 */
export const nextLoopMode = (loopMode: 'off' | 'all' | 'one'): 'off' | 'all' | 'one' => (
    loopMode === 'off' ? 'all' : loopMode === 'all' ? 'one' : 'off'
);
