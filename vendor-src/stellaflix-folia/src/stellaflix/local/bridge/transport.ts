// Stellaflix 嵌入面 ↔ 宿主桥对等端传输层（纯协议，无 React，可单测）。
//
// 反推自 public/js/modules/12-folia/01-folia-host.js 与 vendor main-BQTBLcMz.js @239860。
// 三种信封：request（对等端→宿主）、response/event（宿主→对等端）。对等端从不向宿主发 event。
// 常量（channel/version/超时/store 键）逐字保留，任一处改动都会静默断链。

export const BRIDGE_CHANNEL = 'stellaflix-folia';
export const BRIDGE_VERSION = 1;

/** 每个 request 的挂起上限；超时文案逐字保留（全角冒号）。 */
export const BRIDGE_REQUEST_TIMEOUT_MS = 60_000;
export const BRIDGE_TIMEOUT_MESSAGE = (method: string) => `Stellaflix 操作超时：${method}`;
export const BRIDGE_NOT_CONNECTED_MESSAGE = '当前页面未连接 Stellaflix';
export const BRIDGE_POST_FAILED_MESSAGE = '无法向 Stellaflix 发送操作';
export const BRIDGE_CLOSED_MESSAGE = 'Folia 界面已关闭';

/**
 * 对等端的两个本地持久化键（0.7.28 vendor 的 Zustand persist store 名）：
 * - 视觉设置（视图/模式/背景/daylight/字号/翻译/tunings）
 * - lattice 拼贴布局
 * 注意：它们是 store 名，不是通道名。见 bridge-peer-spec.md §8.3。
 */
export const LOCAL_VISUALS_STORAGE_KEY = 'stellaflix-folia-local-visuals-v1';
export const LOCAL_LATTICE_STORAGE_KEY = 'stellaflix-folia-local-lattice-v1';

export type BridgeRequestEnvelope = {
    channel: typeof BRIDGE_CHANNEL;
    version: typeof BRIDGE_VERSION;
    type: 'request';
    id: string;
    method: string;
    params?: Record<string, unknown>;
};

export type BridgeResponseEnvelope = {
    channel: typeof BRIDGE_CHANNEL;
    version: typeof BRIDGE_VERSION;
    type: 'response';
    id: string;
    ok: boolean;
    result?: unknown;
    error?: { code?: string; message?: string };
};

export type BridgeEventEnvelope = {
    channel: typeof BRIDGE_CHANNEL;
    version: typeof BRIDGE_VERSION;
    type: 'event';
    event: string;
    data?: unknown;
};

export type BridgeEnvelope = BridgeRequestEnvelope | BridgeResponseEnvelope | BridgeEventEnvelope;

export type BridgeEventHandler = (data: unknown) => void;

/** 传输层的注入点：默认取全局 window；单测可注入假 IO。 */
export interface BridgeIO {
    /** 挂 message/keydown 监听、被劫持 rAF 的那个窗口（iframe 自身）。 */
    scope: Window;
    /** postMessage 的对端（宿主窗口）。 */
    parent: Window;
    /** 用于 targetOrigin 与「路径以 /vendor/folia/ 开头」的宽松连接判定。 */
    location: Location;
}

export const createDefaultBridgeIO = (): BridgeIO => ({
    scope: window,
    parent: window.parent,
    location: window.location,
});

const isRecord = (value: unknown): value is Record<string, unknown> => (
    typeof value === 'object' && value !== null && !Array.isArray(value)
);

export interface BridgeTransport {
    isConnected(): boolean;
    /** 宿主侧 ready：首个通过准入闸的消息到达即置真（含 request 的对称语义）。 */
    isReady(): boolean;
    ensureListener(): void;
    request(method: string, params?: Record<string, unknown>): Promise<unknown>;
    subscribe(event: string, handler: BridgeEventHandler): () => void;
    /** rAF 门控 + visibility dataset + Alt+M；返回撤销函数。 */
    installActivityGate(): () => void;
    dispose(): void;
}

/**
 * 宽松连接判定（vendor `Rn()`）：iframe 里且 `host=stellaflix`，或路径以 `/vendor/folia/` 开头。
 */
export const resolveBridgeConnection = (io: BridgeIO): boolean => (
    io.parent !== io.scope
    && (new URLSearchParams(io.location.search).get('host') === 'stellaflix'
        || io.location.pathname.startsWith('/vendor/folia/'))
);

export function createBridgeTransport(io: BridgeIO): BridgeTransport {
    const pending = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout>; }>();
    const handlers = new Map<string, Set<BridgeEventHandler>>();
    let seq = 0;
    let ready = false;
    let listenerInstalled = false;
    let disposed = false;
    let active = true;
    let restoreRaf: (() => void) | null = null;
    let removeKeydown: (() => void) | null = null;

    const emit = (event: string, data: unknown) => {
        const set = handlers.get(event);
        if (!set) return;
        for (const handler of [...set]) {
            try {
                handler(data);
            } catch (error) {
                console.error('[Stellaflix] Host event failed:', event, error);
            }
        }
    };

    const applyVisibility = (data: unknown) => {
        const next = isRecord(data) ? data.active === true : true;
        active = next;
        try {
            io.scope.document.documentElement.dataset.stellaflixActive = String(next);
        } catch {
            // 文档不可写（沙盒）时忽略：dataset 只是隐式契约，不影响协议。
        }
        if (next) flushFrames();
    };

    const handleMessage = (message: MessageEvent) => {
        if (message.source !== io.parent || message.origin !== io.location.origin) return;
        const data = message.data as Partial<BridgeEnvelope> | null | undefined;
        if (!isRecord(data)) return;
        if (data.channel !== BRIDGE_CHANNEL || data.version !== BRIDGE_VERSION) return;
        // ready 副作用：首个通过准入闸的消息即认为宿主在线，并广播一个本地 ready 事件。
        if (!ready) {
            ready = true;
            emit('ready', { at: Date.now() });
        }
        if (data.type === 'response' && typeof data.id === 'string') {
            const entry = pending.get(data.id);
            if (!entry) return;
            pending.delete(data.id);
            clearTimeout(entry.timer);
            if (data.ok === true) {
                entry.resolve(data.result);
                return;
            }
            const error = isRecord(data.error) ? data.error : {};
            entry.reject(new Error(
                (typeof error.message === 'string' && error.message)
                || (typeof error.code === 'string' && error.code)
                || 'Stellaflix 操作失败',
            ));
            return;
        }
        if (data.type === 'event' && typeof data.event === 'string') {
            if (data.event === 'visibility') applyVisibility(data.data);
            emit(data.event, data.data);
        }
    };

    const ensureListener = () => {
        if (listenerInstalled) return;
        io.scope.addEventListener('message', handleMessage);
        listenerInstalled = true;
    };

    const request = (method: string, params: Record<string, unknown> = {}): Promise<unknown> => {
        if (!resolveBridgeConnection(io)) {
            return Promise.reject(new Error(BRIDGE_NOT_CONNECTED_MESSAGE));
        }
        ensureListener();
        const id = `${Date.now().toString(36)}-${(++seq).toString(36)}`;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                pending.delete(id);
                reject(new Error(BRIDGE_TIMEOUT_MESSAGE(method)));
            }, BRIDGE_REQUEST_TIMEOUT_MS);
            pending.set(id, { resolve, reject, timer });
            const envelope: BridgeRequestEnvelope = {
                channel: BRIDGE_CHANNEL,
                version: BRIDGE_VERSION,
                type: 'request',
                id,
                method,
                params,
            };
            try {
                io.parent.postMessage(envelope, io.location.origin);
            } catch (error) {
                pending.delete(id);
                clearTimeout(timer);
                reject(error instanceof Error ? error : new Error(BRIDGE_POST_FAILED_MESSAGE));
            }
        });
    };

    // ---- rAF 门控（vendor `Hn()`） ----
    type QueuedFrame = { id: number; callback: FrameRequestCallback; };
    let queued: QueuedFrame[] = [];
    let nextFrameId = 1;
    const originalRaf = io.scope.requestAnimationFrame.bind(io.scope);
    const originalCaf = io.scope.cancelAnimationFrame.bind(io.scope);

    const flushFrames = () => {
        if (!active) return;
        const waiting = queued;
        queued = [];
        for (const frame of waiting) {
            originalRaf(frame.callback);
        }
        try {
            io.scope.dispatchEvent(new Event('resize'));
        } catch {
            // 某些嵌入环境没有 Event 构造器：补发 resize 失败不影响回调补发。
        }
    };

    const installActivityGate = (): (() => void) => {
        if (restoreRaf) return restoreRaf;
        const scope = io.scope as Window & {
            requestAnimationFrame?: (callback: FrameRequestCallback) => number;
            cancelAnimationFrame?: (handle: number) => void;
        };
        scope.requestAnimationFrame = (callback: FrameRequestCallback) => {
            if (!active) {
                const id = nextFrameId++;
                queued.push({ id, callback });
                return id;
            }
            return originalRaf(callback);
        };
        scope.cancelAnimationFrame = (handle: number) => {
            const queuedHit = queued.findIndex(frame => frame.id === handle);
            if (queuedHit >= 0) {
                queued.splice(queuedHit, 1);
                return;
            }
            originalCaf(handle);
        };
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.altKey && event.key.toLowerCase() === 'm') {
                void request('switchInterface', { mode: 'stellaflix' }).catch(() => undefined);
            }
        };
        scope.addEventListener('keydown', onKeyDown);
        removeKeydown = () => scope.removeEventListener('keydown', onKeyDown);
        restoreRaf = () => {
            scope.requestAnimationFrame = originalRaf as typeof scope.requestAnimationFrame;
            scope.cancelAnimationFrame = originalCaf as typeof scope.cancelAnimationFrame;
            removeKeydown?.();
            removeKeydown = null;
            queued = [];
            restoreRaf = null;
        };
        return restoreRaf;
    };

    const dispose = () => {
        if (disposed) return;
        disposed = true;
        if (listenerInstalled) {
            io.scope.removeEventListener('message', handleMessage);
            listenerInstalled = false;
        }
        pagehideTarget.removeEventListener('pagehide', onClose);
        restoreRaf?.();
        for (const [id, entry] of [...pending.entries()]) {
            clearTimeout(entry.timer);
            pending.delete(id);
            entry.reject(new Error(BRIDGE_CLOSED_MESSAGE));
        }
        handlers.clear();
    };

    const onClose = () => {
        for (const entry of [...pending.values()]) {
            clearTimeout(entry.timer);
            entry.reject(new Error(BRIDGE_CLOSED_MESSAGE));
        }
        pending.clear();
    };
    const pagehideTarget = io.scope;
    pagehideTarget.addEventListener('pagehide', onClose);

    return {
        isConnected: () => resolveBridgeConnection(io),
        isReady: () => ready,
        ensureListener,
        request,
        subscribe: (event, handler) => {
            const set = handlers.get(event) ?? new Set<BridgeEventHandler>();
            set.add(handler);
            handlers.set(event, set);
            return () => {
                set.delete(handler);
            };
        },
        installActivityGate,
        dispose,
    };
}

/** 未连接时的空实现：request 直接拒绝，避免调用方判空。 */
export const createDisconnectedBridgeTransport = (): BridgeTransport => ({
    isConnected: () => false,
    isReady: () => false,
    ensureListener: () => undefined,
    request: () => Promise.reject(new Error(BRIDGE_NOT_CONNECTED_MESSAGE)),
    subscribe: () => () => undefined,
    installActivityGate: () => () => undefined,
    dispose: () => undefined,
});

let defaultTransport: BridgeTransport | null = null;

/** 全局单例（应用代码用）；单测请用 createBridgeTransport(createDefaultBridgeIO())。 */
export const getBridgeTransport = (): BridgeTransport => {
    if (!defaultTransport) {
        defaultTransport = typeof window === 'undefined'
            ? createDisconnectedBridgeTransport()
            : createBridgeTransport(createDefaultBridgeIO());
    }
    return defaultTransport;
};
