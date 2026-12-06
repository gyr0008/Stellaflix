// 【已弃用，未被引用】嵌入面本地面：有限海报拼贴（每首歌一张卡）。
//
// B7 起墙面恢复上游 `@/components/app/lattice/PosterWall`（原形态），本文件不再挂载，
// 仅保留作为历史实现与回归对照。文件刻意保留（不删除）：「有限网格」可在需要时快速回退。
// 黑屏守卫（tests/folia-static-surface.test.js）已改为钉真实渲染的 lattice 类名
// （`.lattice-field` / `.lattice-world`），不再从本文件读取类名，新代码请勿 import 本模块。
//
// 为什么曾被启用：上游 queue wall 是「无限周期 lattice」——layout.ts 让每个 cell 的
// cellSlots 个座位按 `queueIndex % totalEntries` 取歌，并把整个 cell 周期性平铺到平面上；
// 相机视野一旦跨 cell 就必然看到同一批歌反复出现（11 首也会画出几十张重复卡）。
// 那是上游产品刻意的设计；B7 验收拍板以「恢复原形态」为准，故重新交给上游 PosterWall。
//
// 这里曾保留上游的视觉语言（封面背景、角标、正在播高亮、展开后的 LatticePlaybackControls
// 与歌词上下文），布局为有限网格：tiles 数组里每个 tile 只渲染一张卡。
import React, { useCallback, useMemo, useState } from 'react';
import type { KeyboardEvent, MouseEvent } from 'react';
import { getSizedCoverUrl } from '@/utils/coverUrl';
import LatticePlaybackControls from '@/components/app/lattice/LatticePlaybackControls';
import type { LatticeTile } from '@/components/app/lattice/latticeModel';

type LocalPosterWallProps = {
    tiles: LatticeTile[];
    onPlay: (tile: LatticeTile) => void;
    /** #834：双击海报。正在播的那张只恢复播放，不暂停。 */
    onPlayFromWall: (tile: LatticeTile) => void;
    onTogglePlayback: () => void;
    onSeek: (time: number) => void;
    onOpenPlayer: () => void;
};

const COVER_SIZE = 512;

const coverOf = (tile: LatticeTile): string => (
    tile.coverUrl ? getSizedCoverUrl(tile.coverUrl, COVER_SIZE) || tile.coverUrl : ''
);

const badgeOf = (tile: LatticeTile, index: number): string => (
    tile.section === 'now'
        ? `正在播放 · ${index + 1}`
        : String(index + 1).padStart(2, '0')
);

export default function LocalPosterWall({
    tiles,
    onPlay,
    onPlayFromWall,
    onTogglePlayback,
    onSeek,
    onOpenPlayer,
}: LocalPosterWallProps) {
    const [expandedId, setExpandedId] = useState<string | null>(null);

    const handleClick = useCallback((tile: LatticeTile) => {
        setExpandedId(current => (current === tile.id ? null : tile.id));
    }, []);

    const handleDoubleClick = useCallback((event: MouseEvent<HTMLElement>, tile: LatticeTile) => {
        event.stopPropagation();
        onPlayFromWall(tile);
    }, [onPlayFromWall]);

    const handleKeyDown = useCallback((event: KeyboardEvent<HTMLElement>, tile: LatticeTile) => {
        if (event.key === 'Escape') {
            setExpandedId(null);
            return;
        }
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            setExpandedId(current => (current === tile.id ? null : tile.id));
        }
    }, []);

    const gridClassName = useMemo(
        () => `local-poster-grid${expandedId ? ' has-expanded' : ''}`,
        [expandedId],
    );

    return (
        <div className={gridClassName} data-testid="local-poster-grid">
            {tiles.map((tile, index) => {
                const expanded = expandedId === tile.id;
                const cover = coverOf(tile);
                return (
                    <article
                        key={tile.id}
                        className={[
                            'local-poster',
                            tile.section === 'now' ? 'is-current' : '',
                            expanded ? 'is-expanded' : '',
                        ].filter(Boolean).join(' ')}
                        style={cover ? { backgroundImage: `url("${cover}")` } : undefined}
                        role="button"
                        tabIndex={0}
                        aria-expanded={expanded}
                        aria-label={`${tile.title} · ${tile.artist}`}
                        onClick={() => handleClick(tile)}
                        onDoubleClick={event => handleDoubleClick(event, tile)}
                        onKeyDown={event => handleKeyDown(event, tile)}
                    >
                        <span className={`local-poster-badge${tile.section === 'now' ? ' is-current' : ''}`}>
                            {badgeOf(tile, index)}
                        </span>
                        <span className="local-poster-copy">
                            <strong>{tile.title}</strong>
                            <small>{tile.artist}</small>
                        </span>
                        {expanded && tile.kind === 'song' && (
                            <span
                                className="local-poster-chrome"
                                onClick={event => event.stopPropagation()}
                            >
                                <LatticePlaybackControls
                                    revealed
                                    tile={tile}
                                    onPlay={onPlay}
                                    onTogglePlayback={onTogglePlayback}
                                    onSeek={onSeek}
                                    onOpenPlayer={onOpenPlayer}
                                />
                            </span>
                        )}
                    </article>
                );
            })}
        </div>
    );
}
