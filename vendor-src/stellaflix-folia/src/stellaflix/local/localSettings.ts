// 对等端本地偏好的最小读取层（vendor 的两个 persist store 键）。
// 本切片只读不写：宿主/后续设置面板写入这两个键后，嵌入面启动时接管对应外观。
import { readStoredJson } from './bridge/storage';
import { LOCAL_LATTICE_STORAGE_KEY, LOCAL_VISUALS_STORAGE_KEY } from './bridge/transport';

export interface LocalVisualPreferences {
    /** 日间主题；缺省按夜间。 */
    daylight?: boolean;
}

export interface LocalLatticePreferences {
    vignette?: boolean;
    lightsOn?: boolean;
    posterTintEnabled?: boolean;
    badgeCurrentOnly?: boolean;
}

export const readLocalVisualPreferences = (): LocalVisualPreferences => (
    readStoredJson<LocalVisualPreferences>(LOCAL_VISUALS_STORAGE_KEY) ?? {}
);

export const readLocalLatticePreferences = (): LocalLatticePreferences => (
    readStoredJson<LocalLatticePreferences>(LOCAL_LATTICE_STORAGE_KEY) ?? {}
);
