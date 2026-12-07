// 歌单切换入口（旧表面命名：PlaylistSwitcher）。
//
// 位置：墙面左上角（设置入口已并入墙面工具行，见 LocalLatticeTools 的齿轮）。
// 交互：listPlaylists 列出「全部音乐 / 本地音乐 / 特别喜欢 / 自建歌单」；
// 点击后先用宿主 switchPlaylist 切播放源（返回 getState），再由 useLocalPlayer
// 用 listTracks({ playlistId }) 重取该源目录刷新墙面。名字/数量一律用宿主返回。
import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ListMusic } from 'lucide-react';
import { LOCAL_PLAYER_I18N_NAMESPACE } from './localPlayerI18n';
import type { HostPlaylistProjection } from './localPlayerData';
import { PlaylistSwitcherMenu } from './PlaylistSwitcherMenu';

export interface PlaylistSwitcherProps {
    playlists: HostPlaylistProjection[];
    activeId: string;
    onSwitch: (playlistId: string) => Promise<void>;
    onRefresh: () => Promise<void>;
}

export function PlaylistSwitcher({
    playlists,
    activeId,
    onSwitch,
    onRefresh,
}: PlaylistSwitcherProps) {
    const { t } = useTranslation(LOCAL_PLAYER_I18N_NAMESPACE);
    const [open, setOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const [failure, setFailure] = useState<string | null>(null);

    const current = playlists.find((playlist) => playlist.id === activeId) ?? null;

    const close = useCallback(() => {
        setOpen(false);
        setFailure(null);
    }, []);

    const toggle = useCallback(() => {
        setOpen((value) => {
            const next = !value;
            if (next) {
                setFailure(null);
                void onRefresh().catch(() => undefined);
            }
            return next;
        });
    }, [onRefresh]);

    useEffect(() => {
        if (!open) return undefined;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                event.stopPropagation();
                close();
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [open, close]);

    const handleSelect = useCallback(async (playlistId: string) => {
        if (busy || playlistId === activeId) {
            close();
            return;
        }
        setBusy(true);
        setFailure(null);
        try {
            await onSwitch(playlistId);
            close();
        } catch (error) {
            // 统一 i18n 兜底 + 宿主错误文案：传输层只把宿主 message 带过来（code 被丢弃），
            // 所以这里给「歌单切换失败」一个本地标签，宿主原文照旧展示，不丢信息。
            const detail = error instanceof Error && error.message ? error.message : String(error);
            setFailure(detail ? `${t('playlistSwitchFailed')}：${detail}` : t('playlistSwitchFailed'));
        } finally {
            setBusy(false);
        }
    }, [activeId, busy, close, onSwitch, t]);

    return (
        <div className="local-playlist-switcher" data-testid="local-playlist-switcher">
            <button
                type="button"
                className="local-playlist-button"
                data-testid="local-open-playlist-switcher"
                aria-haspopup="menu"
                aria-expanded={open}
                aria-label={t('switchPlaylist')}
                title={t('switchPlaylist')}
                onClick={toggle}
            >
                <ListMusic size={16} />
                <span className="local-playlist-button-name">
                    {current ? current.name : t('allMusic')}
                </span>
            </button>
            {open && (
                <>
                    <div
                        className="local-playlist-backdrop"
                        data-testid="local-playlist-backdrop"
                        onClick={close}
                    />
                    {failure && (
                        <div className="local-playlist-error" role="alert" data-testid="local-playlist-error">
                            {failure}
                        </div>
                    )}
                    <PlaylistSwitcherMenu
                        playlists={playlists}
                        activeId={activeId}
                        loading={busy}
                        onSelect={(playlistId) => { void handleSelect(playlistId); }}
                    />
                </>
            )}
        </div>
    );
}

export default PlaylistSwitcher;
