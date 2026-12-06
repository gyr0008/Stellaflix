// 对等端本地持久化的安全读写：键名逐字保留（见 transport.ts），坏 JSON / 隐私模式一律回落。
import { LOCAL_LATTICE_STORAGE_KEY, LOCAL_VISUALS_STORAGE_KEY } from './transport';

export { LOCAL_LATTICE_STORAGE_KEY, LOCAL_VISUALS_STORAGE_KEY };

export const readStoredJson = <T>(key: string): T | null => {
    if (typeof window === 'undefined') return null;
    try {
        const raw = window.localStorage.getItem(key);
        if (!raw) return null;
        return JSON.parse(raw) as T;
    } catch {
        return null;
    }
};

export const writeStoredJson = (key: string, value: unknown): void => {
    if (typeof window === 'undefined') return;
    try {
        window.localStorage.setItem(key, JSON.stringify(value));
    } catch {
        // 存储不可用（隐私模式 / 超限）：本地偏好丢失，不影响播放链路。
    }
};

/**
 * 原始文本读写：给诊断环形缓冲用（写入前要先量字节长度，JSON 序列化在调用方做）。
 */
export const readStoredRaw = (key: string): string | null => {
    if (typeof window === 'undefined') return null;
    try {
        return window.localStorage.getItem(key);
    } catch {
        return null;
    }
};

export const writeStoredRaw = (key: string, raw: string): void => {
    if (typeof window === 'undefined') return;
    try {
        window.localStorage.setItem(key, raw);
    } catch {
        // 同 writeStoredJson：静默降级。
    }
};
