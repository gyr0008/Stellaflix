// 蜂窝网格视图（旧表面命名：LocalRecordWall）。
//
// 几何：直接复用上游 shared 的六边形螺旋坐标
//   `@/library/suites/grid/shared/hexViewport` 的 buildHexGridCoords(count, spacingX, spacingY)
//   （其内部就是 getHexCubicSpiral / getHexCubicAtIndex + baseX/baseY 公式），
//   把当前目录（useLocalPlayer 的 tracks）按中心向外的六边形螺旋转开。
//
// 卡片：自绘。上游 PolaroidCard 依赖 trackSourceState / catalogRefs / 聚合歌单 / Dexie 等一整条
// 服务链（且需要 GridView 的 rAF 框架与拖拽变换），接进嵌入面代价过高；这里保留它的视觉语言
// （圆角封面 + 顶部角标 + 底部渐变文字层 + 正在播高亮）与主题变量（tint / lights-out 由外层
// .lattice-root 的同款 class 驱动），取舍见 b1-notes.md「B8」。
import React, { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { buildHexGridCoords, type HexGridCoord } from '@/library/suites/grid/shared/hexViewport';
import { getSizedCoverUrl } from '@/utils/coverUrl';
import { LOCAL_PLAYER_I18N_NAMESPACE } from './localPlayerI18n';
import type { BridgeTrackProjection } from './localPlayerData';

/** 卡片边长（px）。与 local.css `.local-record-wall` 的 `--local-hex-card-size` 同源，改一处必须同步另一处。 */
const CARD_SIZE = 150;
/** 六边形螺距：横向 172px，纵向 150px（150/172 ≈ 0.87，压扁拼贴比，接近上游共享网格的致密观感）。 */
const SPACING_X = 172;
const SPACING_Y = 150;
/** 画布四周留白。 */
const EDGE_PAD = 32;
/** 蜂窝视图最多渲染的卡片数（螺旋顺序即中心优先，超出部分不画）。 */
const MAX_CARDS = 600;
const COVER_SIZE = 512;

export interface LocalRecordWallProps {
    /** 当前墙面目录（listTracks 投影，已由 useLocalPlayer 去重）。 */
    tracks: BridgeTrackProjection[];
    /** 正在播放的曲目 id（高亮用）。 */
    currentTrackId: string | null;
    onPlay: (track: BridgeTrackProjection) => void;
}

interface CardPlacement {
    track: BridgeTrackProjection;
    left: number;
    top: number;
}

export function LocalRecordWall({
    tracks,
    currentTrackId,
    onPlay,
}: LocalRecordWallProps) {
    const { t } = useTranslation(LOCAL_PLAYER_I18N_NAMESPACE);

    const visibleTracks = useMemo(() => tracks.slice(0, MAX_CARDS), [tracks]);
    const truncated = tracks.length > visibleTracks.length;

    const canvas = useMemo(() => {
        if (visibleTracks.length === 0) return null;
        const coords: HexGridCoord[] = buildHexGridCoords(visibleTracks.length, SPACING_X, SPACING_Y);
        let minX = Number.POSITIVE_INFINITY;
        let minY = Number.POSITIVE_INFINITY;
        let maxX = Number.NEGATIVE_INFINITY;
        let maxY = Number.NEGATIVE_INFINITY;
        for (const coord of coords) {
            if (coord.baseX < minX) minX = coord.baseX;
            if (coord.baseY < minY) minY = coord.baseY;
            if (coord.baseX > maxX) maxX = coord.baseX;
            if (coord.baseY > maxY) maxY = coord.baseY;
        }
        const placements: CardPlacement[] = coords.map((coord, index) => ({
            track: visibleTracks[index],
            left: coord.baseX - minX + EDGE_PAD,
            top: coord.baseY - minY + EDGE_PAD,
        }));
        return {
            width: maxX - minX + CARD_SIZE + EDGE_PAD * 2,
            height: maxY - minY + CARD_SIZE + EDGE_PAD * 2,
            placements,
        };
    }, [visibleTracks]);

    const handleKeyDown = useCallback((event: React.KeyboardEvent<HTMLElement>, track: BridgeTrackProjection) => {
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            onPlay(track);
        }
    }, [onPlay]);

    if (!canvas) return null;

    return (
        <div className="local-record-wall" data-testid="local-record-wall" aria-label={t('hexGrid')}>
            <div
                className="local-record-canvas"
                data-testid="local-record-canvas"
                style={{ width: canvas.width, height: canvas.height }}
            >
                {canvas.placements.map(({ track, left, top }, index) => {
                    const isCurrent = track.id === currentTrackId;
                    const cover = track.cover ? getSizedCoverUrl(track.cover, COVER_SIZE) || track.cover : '';
                    return (
                        <article
                            key={track.id}
                            className={`local-record-card${isCurrent ? ' is-current' : ''}`}
                            style={{
                                left,
                                top,
                                ...(cover ? { backgroundImage: `url("${cover}")` } : null),
                            }}
                            role="button"
                            tabIndex={0}
                            aria-label={`${track.title} · ${track.artist}`}
                            title={`${track.title} · ${track.artist}`}
                            onClick={() => onPlay(track)}
                            onKeyDown={event => handleKeyDown(event, track)}
                        >
                            <span className="local-record-tint" />
                            <span className={`local-record-badge${isCurrent ? ' is-current' : ''}`}>
                                {isCurrent ? `正在播放 · ${index + 1}` : String(index + 1).padStart(2, '0')}
                            </span>
                            <span className="local-record-copy">
                                <strong>{track.title}</strong>
                                <small>{track.artist}</small>
                            </span>
                            <span className="local-record-lights" />
                        </article>
                    );
                })}
            </div>
            {truncated && (
                <div className="local-record-note" role="status" data-testid="local-record-wall-truncated">
                    {t('tooManyCards', { count: MAX_CARDS })}
                </div>
            )}
        </div>
    );
}

export default LocalRecordWall;
