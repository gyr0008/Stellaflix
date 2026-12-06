// 歌单菜单（旧表面命名：PlaylistSwitcherMenu）。
//
// 纯展示件：数据一律来自宿主 listPlaylists（名字/数量由宿主返回），
// 选中回调交给 PlaylistSwitcher 去走 switchPlaylist + listTracks。
import React from 'react';
import { useTranslation } from 'react-i18next';
import { LOCAL_PLAYER_I18N_NAMESPACE } from './localPlayerI18n';
import type { HostPlaylistProjection } from './localPlayerData';

export interface PlaylistSwitcherMenuProps {
    playlists: HostPlaylistProjection[];
    activeId: string;
    loading: boolean;
    onSelect: (playlistId: string) => void;
}

export function PlaylistSwitcherMenu({
    playlists,
    activeId,
    loading,
    onSelect,
}: PlaylistSwitcherMenuProps) {
    const { t } = useTranslation(LOCAL_PLAYER_I18N_NAMESPACE);
    return (
        <div
            className="local-playlist-menu"
            role="menu"
            aria-label={t('playlists')}
            data-testid="local-playlist-menu"
        >
            {playlists.map((playlist) => {
                const selected = playlist.id === activeId;
                return (
                    <button
                        key={playlist.id}
                        type="button"
                        role="menuitemradio"
                        aria-checked={selected}
                        className={[
                            'local-playlist-item',
                            selected ? 'is-active' : '',
                            playlist.readOnly ? 'is-read-only' : '',
                        ].filter(Boolean).join(' ')}
                        data-testid={`local-playlist-item-${playlist.id}`}
                        onClick={() => onSelect(playlist.id)}
                    >
                        <span className="local-playlist-name">{playlist.name}</span>
                        <span className="local-playlist-count">
                            {playlist.count === 0 ? t('playlistEmpty') : t('tracks', { count: playlist.count })}
                        </span>
                    </button>
                );
            })}
            {loading && <div className="local-playlist-empty">{t('loading')}</div>}
            {!loading && playlists.length === 0 && (
                <div className="local-playlist-empty">{t('noPlaylists')}</div>
            )}
        </div>
    );
}

export default PlaylistSwitcherMenu;
