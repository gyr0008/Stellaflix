// 嵌入面版的墙面工具宿主（对齐上游 components/app/wall-tools/useAppWallToolsHost.ts 的形态）：
// 把官方 WallToolsButton/WallToolsSurface 需要的 WallToolsHost 从宿主桥命令组装出来，
// 身份稳定（动作经 latest.current 读最新依赖），可用性变化时通知面板重画。
//
// 与官方 App 的差异（嵌入面取舍，见 b1-notes B11「未官方化的残留」）：
// - 主题生成：宿主没有对应能力，固定 unavailable；
// - 队列洗牌：走宿主 setPlayMode(shuffle)，不是官方「打乱队列顺序」，语义是随机播放开关；
// - 音量预览：直接下发 setVolume（宿主没有独立的输出增益预览）；
// - 队列浮岛设为只读：宿主可查询队列（getQueue）但没有 reorder/remove/clear/save 的 RPC case，
//   因此投影上游 usePlaybackStore 时把 activePlaybackContext 标成 'stage'，
//   官方 WallToolsQueueIsland 的只读分支会隐藏/禁用所有改写动作，只保留点歌播放。
import { useLayoutEffect, useRef, useState } from 'react';
import type { SongResult } from '@/types';
import type { WallToolsHost, WallToolsHostSnapshot } from '@/components/wall/wallToolsHost';

export type LocalWallToolsHostDeps = {
    /** 队列至少两首才允许随机。 */
    canShuffleQueue: boolean;
    /** 切歌单/排序无关：宿主没有「洗一次队列」，这里映射成随机播放开关。 */
    shuffleQueue: () => void;
    /** 音量预览（松手也会经官方行提交到同一 store action）。 */
    previewVolume: (volume: number) => void;
    /** 前往播放页：嵌入面无独立路由，与胶囊/海报卡同一动作——确保停在 folia 并切到歌词主视觉。 */
    openPlayer: () => void;
    /** 打开视觉效果抽屉（官方设置里的视觉模式选择）。 */
    openSettings: () => void;
    /** 队列浮岛点歌：只换歌、不跳页。 */
    playQueueSong: (song: SongResult) => void;
};

type HostStore = {
    host: WallToolsHost;
    publish: (snapshot: WallToolsHostSnapshot) => void;
};

const createHostStore = (latest: { current: LocalWallToolsHostDeps }): HostStore => {
    let snapshot: WallToolsHostSnapshot = { themeGeneration: 'unavailable', canShuffleQueue: false };
    const listeners = new Set<() => void>();
    return {
        host: {
            getSnapshot: () => snapshot,
            subscribe: listener => {
                listeners.add(listener);
                return () => listeners.delete(listener);
            },
            shuffleQueue: () => latest.current.shuffleQueue(),
            generateTheme: () => undefined,
            previewVolume: volume => latest.current.previewVolume(volume),
            openPlayer: () => latest.current.openPlayer(),
            openSettings: () => latest.current.openSettings(),
            playQueueSong: song => latest.current.playQueueSong(song),
            // 只读浮岛不可达这几格；仍给出安全空实现满足宿主契约。
            playQueueSongNext: () => undefined,
            moveQueueSongToEnd: () => undefined,
            removeQueueSong: () => undefined,
            moveQueueSong: () => undefined,
            clearQueue: () => undefined,
            saveQueueAsPlaylist: async () => undefined,
        },
        publish: next => {
            if (next.themeGeneration === snapshot.themeGeneration && next.canShuffleQueue === snapshot.canShuffleQueue) return;
            snapshot = next;
            for (const listener of listeners) listener();
        },
    };
};

export const useLocalWallToolsHost = (deps: LocalWallToolsHostDeps): WallToolsHost => {
    const latest = useRef(deps);
    latest.current = deps;
    const [store] = useState(() => createHostStore(latest));
    useLayoutEffect(() => {
        store.publish({ themeGeneration: 'unavailable', canShuffleQueue: deps.canShuffleQueue });
    }, [store, deps.canShuffleQueue]);
    return store.host;
};
