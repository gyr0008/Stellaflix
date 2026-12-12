// 墙面视图（旧表面命名沿用 latticeWallForm 语义，B11 起收敛为官方两态）：
//   poster = 上游 PosterWall（原形态，默认）
//   lyrics = 歌词/可视化主视觉（官方 VisualizerRenderer 铺满 .lattice-root，墙 DOM 条件隐藏）
//
// B8/B10 的 'hex'（自绘蜂窝网格）与三态切换组已按主人拍板移除：官方没有对应的
// 「海报墙 / 蜂窝 / 歌词」切换 UI，自绘切换组不再保留。旧存档里的 'hex' / 'posters'
// 一律归一到 'poster'，避免老用户进来停在已删除的视图上。
//
// 选择持久化到 localStorage，键名沿用 stellaflix-folia-local-*-v1 家族：
//   stellaflix-folia-local-wall-view-v1
import { readStoredJson, writeStoredJson } from './bridge/storage';

export const LOCAL_WALL_VIEW_STORAGE_KEY = 'stellaflix-folia-local-wall-view-v1';

export type LatticeWallView = 'poster' | 'lyrics';

/** 非法/缺失/已删除的旧值一律回落海报墙（原形态默认），不把未知字符串带进渲染分支。 */
export function normalizeLatticeWallView(value: unknown): LatticeWallView {
    if (typeof value !== 'string') return 'poster';
    // 旧表面命名：posters=海报墙；hex/records 已移除，回到默认海报墙。
    if (value === 'posters' || value === 'poster') return 'poster';
    if (value === 'lyrics') return 'lyrics';
    return 'poster';
}

export function readStoredLatticeWallView(): LatticeWallView {
    return normalizeLatticeWallView(readStoredJson<string>(LOCAL_WALL_VIEW_STORAGE_KEY));
}

export function writeStoredLatticeWallView(view: LatticeWallView): void {
    writeStoredJson(LOCAL_WALL_VIEW_STORAGE_KEY, view);
}
