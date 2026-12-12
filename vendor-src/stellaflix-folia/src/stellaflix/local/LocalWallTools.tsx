// 嵌入面墙面工具（B11 起改用上游官方组件；B12 删除两行自研动作）。
//
// 旧的自研 LocalLatticeTools（视图切换 + 18 个特效图标格 + 齿轮）已删除。
// B11 曾给 WallToolsSurface 传两行自研条目「视觉效果 / 歌词播放」；B12 按主人「逐项官方化」
// 要求删除，原因是官方已有等价入口、且这两个概念官方本就不存在：
//   · 视觉效果 = 官方槽位「歌词样式」（visualizer-picker）与快捷排「设置」齿轮，
//     二者打开的就是本面这个官方 ModeStepperRow 抽屉；
//   · 歌词播放 = 官方胶囊点击（wallTools.openPlayer / 胶囊 onNavigateToPlayer），
//     与本面的「切到歌词主视觉」是同一动作。
// 因此面板本体只剩官方行（快捷排 / 音量 / 海报叠色 / 灯光 / 帮助），官方件一并未改；
// 两个动作的宿主实现仍由 useLocalWallToolsHost 提供（快捷排「设置」与胶囊槽位还会用到）。
import { useTranslation } from 'react-i18next';
import { WallToolsSurface } from '@/components/wall/WallToolsButton';
import { WallToolsHostContext, type WallToolsHost } from '@/components/wall/wallToolsHost';

export interface LocalWallToolsProps {
    host: WallToolsHost;
    isDaylight: boolean;
}

export function LocalWallTools({ host, isDaylight }: LocalWallToolsProps) {
    const { t } = useTranslation();

    return (
        <WallToolsHostContext.Provider value={host}>
            <WallToolsSurface
                idPrefix="local-lattice-tools"
                label={t('home.latticeTools')}
                isDaylight={isDaylight}
                entries={[]}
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
