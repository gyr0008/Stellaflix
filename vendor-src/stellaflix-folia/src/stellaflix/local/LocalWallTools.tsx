// 嵌入面墙面工具（B11：改用上游官方组件）。
//
// 旧的自研 LocalLatticeTools（视图切换 + 18 个特效图标格 + 齿轮）已删除。
// 这里直接挂上游 `WallToolsSurface`（WallToolsButton 的面板本体，未改一行）：
//   - 音量滑条 / 静音：由 useHostAudioMirror 接到宿主真实音量；
//   - 海报叠色 / 开灯关灯 / 帮助：官方行，读写同一个 useLatticeSettingsStore；
//   - 快捷排的「队列」：由 WallToolsQueueIsland 读上游 usePlaybackStore 的只读投影；
//   - 自己的两行（视觉效果 / 歌词播放）由官方 WallToolsRow 渲染，动作由嵌入面给出；
//   - host（wallToolsHost）由 useLocalWallToolsHost 从宿主桥命令组装。
import React from 'react';
import { useTranslation } from 'react-i18next';
import { MicVocal, SlidersHorizontal } from 'lucide-react';
import { WallToolsSurface, type WallToolsEntry } from '@/components/wall/WallToolsButton';
import { WallToolsHostContext, type WallToolsHost } from '@/components/wall/wallToolsHost';
import { LOCAL_PLAYER_I18N_NAMESPACE } from './localPlayerI18n';
import type { LatticeWallView } from './localWallView';

export interface LocalWallToolsProps {
    host: WallToolsHost;
    isDaylight: boolean;
    view: LatticeWallView;
    onToggleLyricsView: () => void;
    onOpenSettings: () => void;
}

export function LocalWallTools({
    host,
    isDaylight,
    view,
    onToggleLyricsView,
    onOpenSettings,
}: LocalWallToolsProps) {
    const { t } = useTranslation();
    const { t: lt } = useTranslation(LOCAL_PLAYER_I18N_NAMESPACE);

    const entries = React.useMemo<WallToolsEntry[]>(() => [
        {
            kind: 'action',
            id: 'visual-effects',
            icon: SlidersHorizontal,
            label: lt('visuals'),
            // 官方设置里的视觉模式选择（ModeStepperRow）在这个抽屉里；不收起面板，方便对比。
            keepOpen: true,
            onSelect: onOpenSettings,
        },
        {
            kind: 'action',
            id: 'lyrics-view',
            icon: MicVocal,
            label: lt('lyricsPlay'),
            value: view === 'lyrics' ? lt('lyricsPlay') : undefined,
            keepOpen: true,
            onSelect: onToggleLyricsView,
        },
    ], [lt, onOpenSettings, onToggleLyricsView, view]);

    return (
        <WallToolsHostContext.Provider value={host}>
            <WallToolsSurface
                idPrefix="local-lattice-tools"
                label={t('home.latticeTools')}
                isDaylight={isDaylight}
                entries={entries}
                help={(
                    <>
                        <li>
                            <span>{t('home.latticeHelpPoster')}</span>
                            <span className="lattice-tools-help-key"><kbd>ESC</kbd>{t('home.latticeHelpReturn')}</span>
                        </li>
                        <li><span>{t('home.latticeHelpMove')}</span></li>
                    </>
                )}
            />
        </WallToolsHostContext.Provider>
    );
}

export default LocalWallTools;
