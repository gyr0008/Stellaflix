// 宿主音量/静音 与 上游官方 useAudioSettingsStore 的双向镜像。
//
// 为什么需要：官方 WallToolsButton 的公用行（音量滑条、静音钮）读的是上游
// useAudioSettingsStore；嵌入面的真实音量在宿主 state 里。不接上就会出现
// 「滑条停在默认值、拖了也不影响播放」的假控件。
//
// 方向一（宿主 → store）：state tick 时把 volume/muted 写进官方 store，仅在不同值时写。
// 方向二（store → 宿主）：用户在官方面板里拖滑条/点静音时，把变化下发宿主命令。
// 用 last 引用去重，避免两个方向互相回环。
import { useEffect, useRef, useState } from 'react';
import { useAudioSettingsStore } from '@/stores/useAudioSettingsStore';
import type { BridgeStateProjection } from './localPlayerData';

export const useHostAudioMirror = (
    state: BridgeStateProjection | null,
    command: (method: string, params?: Record<string, unknown>) => Promise<unknown>,
): void => {
    const last = useRef<{ volume: number | null; muted: boolean | null }>({ volume: null, muted: null });
    /**
     * 必须先收到过一次宿主 state 才允许回推。
     * 官方 store 的初值来自 webview localStorage（可能是上一次会话的旧音量），
     * 挂载瞬间回推会用它覆盖宿主真实音量；等首个 state 到达后再开始订阅/推送，
     * 此时 store 已被方向一写成宿主真值，last 也同步，不会互相回环。
     */
    const [hasHostState, setHasHostState] = useState(false);

    // 宿主 → 上游 store。
    useEffect(() => {
        if (!state) return;
        setHasHostState(true);
        const volume = Number.isFinite(state.volume) ? state.volume : 1;
        const muted = Boolean(state.muted);
        const store = useAudioSettingsStore.getState();
        if (last.current.volume !== volume) {
            last.current.volume = volume;
            store.handleSetVolume(volume);
        }
        if (last.current.muted !== muted) {
            last.current.muted = muted;
            store.handleSetMuted(muted);
        }
    }, [state]);

    // 上游 store（官方面板的用户操作）→ 宿主。只推音量变化与静音翻转；
    // 静音态不下发音量，避免把宿主的 lastNonZeroVolume 覆盖成 0。
    useEffect(() => {
        if (!hasHostState) return undefined;
        const push = (next: { volume: number; isMuted: boolean }) => {
            const muted = Boolean(next.isMuted);
            if (last.current.muted !== muted) {
                last.current.muted = muted;
                void command('setMuted', { muted });
                return;
            }
            if (muted) return;
            const volume = Number.isFinite(next.volume) ? next.volume : 1;
            if (last.current.volume !== volume) {
                last.current.volume = volume;
                void command('setVolume', { volume });
            }
        };
        push(useAudioSettingsStore.getState());
        return useAudioSettingsStore.subscribe(push);
    }, [command, hasHostState]);
};
