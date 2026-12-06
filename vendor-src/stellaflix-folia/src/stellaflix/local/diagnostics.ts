// ErrorBoundary 诊断环形缓冲（对齐 vendor `CA`/`kA`/`OA`，bridge-peer-spec.md §7.3）。
//
// 键名逐字保留：stellaflix-folia-diagnostics-v1。规则与 vendor 一致：
// - 读取时原始文本 > 96KB 直接清空（防止坏数据无限膨胀）；
// - 条目字段截断 at≤32 / surface≤80 / message≤400 / stack≤2500 / componentStack≤1500；
// - 只保留末 12 条；同 surface+message+stack 且间隔 <1s 去重；
// - 导出文件名 stellaflix-folia-diagnostics.json，形状 {schema:1, userAgent, errors}。
//
// 说明：vendor 的 `at` 是字符串时间戳（截断到 32），这里存 epoch 毫秒数，导出时格式化为 ISO，
// 便于离线比对；其余语义逐条对齐。
import { readStoredRaw, writeStoredRaw } from './bridge/storage';

export const DIAGNOSTICS_STORAGE_KEY = 'stellaflix-folia-diagnostics-v1';
export const DIAGNOSTICS_EXPORT_FILENAME = 'stellaflix-folia-diagnostics.json';

const MAX_RAW_BYTES = 96 * 1024;
const MAX_ENTRIES = 12;
const DEDUPE_WINDOW_MS = 1000;
const LIMITS = { surface: 80, message: 400, stack: 2500, componentStack: 1500 } as const;

export interface DiagnosticEntry {
    /** epoch 毫秒。 */
    at: number;
    surface: string;
    message: string;
    stack?: string;
    componentStack?: string;
}

interface DiagnosticsFile {
    schema: 1;
    userAgent: string;
    errors: DiagnosticEntry[];
}

const truncate = (value: unknown, limit: number): string => {
    if (typeof value !== 'string') return '';
    return value.length > limit ? value.slice(0, limit) : value;
};

const isEntry = (value: unknown): value is DiagnosticEntry => (
    !!value && typeof value === 'object'
    && typeof (value as { at?: unknown }).at === 'number'
    && typeof (value as { message?: unknown }).message === 'string'
);

/** 容错解析：历史上可能存过裸数组或 {errors:[...]} 包装，两种都认。 */
export const readDiagnostics = (): DiagnosticEntry[] => {
    const raw = readStoredRaw(DIAGNOSTICS_STORAGE_KEY);
    if (!raw) return [];
    if (raw.length > MAX_RAW_BYTES) {
        // 超限即清空：坏数据不该一直占着槽位。
        writeStoredRaw(DIAGNOSTICS_STORAGE_KEY, '');
        return [];
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return [];
    }
    let list: unknown[] = [];
    if (Array.isArray(parsed)) {
        list = parsed;
    } else if (parsed && typeof parsed === 'object'
        && Array.isArray((parsed as { errors?: unknown }).errors)) {
        list = (parsed as { errors: unknown[] }).errors;
    }
    return list.filter(isEntry).slice(-MAX_ENTRIES);
};

const toMessage = (error: unknown): string => (
    error instanceof Error ? error.message : String(error)
);

const toStack = (error: unknown): string => (
    error instanceof Error && typeof error.stack === 'string' ? error.stack : ''
);

/**
 * 追加一条诊断。surface 形如 `${view}:${mode}`（vendor ErrorBoundary 的用法）。
 * @param extraStack 覆盖默认 error.stack（例如 window error 事件只有 message）。
 */
export const recordDiagnostic = (input: {
    error: unknown;
    surface: string;
    componentStack?: string | null;
    extraStack?: string;
    at?: number;
}): void => {
    const now = input.at ?? Date.now();
    const entry: DiagnosticEntry = {
        at: now,
        surface: truncate(input.surface, LIMITS.surface),
        message: truncate(toMessage(input.error), LIMITS.message),
        stack: truncate(input.extraStack ?? toStack(input.error), LIMITS.stack) || undefined,
        componentStack: truncate(input.componentStack ?? '', LIMITS.componentStack) || undefined,
    };
    const existing = readDiagnostics();
    const last = existing[existing.length - 1];
    if (last && last.surface === entry.surface && last.message === entry.message
        && (last.stack ?? '') === (entry.stack ?? '') && now - last.at < DEDUPE_WINDOW_MS) {
        return;
    }
    const next = [...existing, entry].slice(-MAX_ENTRIES);
    writeStoredRaw(DIAGNOSTICS_STORAGE_KEY, JSON.stringify(next));
};

/** 组装导出内容（也用于单测/排障时读取）。 */
export const buildDiagnosticsExport = (errors = readDiagnostics()): DiagnosticsFile => ({
    schema: 1,
    userAgent: typeof navigator === 'undefined' ? '' : navigator.userAgent,
    errors,
});

/** 触发浏览器下载 stellaflix-folia-diagnostics.json。 */
export const exportDiagnostics = (): void => {
    if (typeof document === 'undefined') return;
    const payload = JSON.stringify(buildDiagnosticsExport(), null, 2);
    const blob = new Blob([payload], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    try {
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = DIAGNOSTICS_EXPORT_FILENAME;
        anchor.style.display = 'none';
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
    } finally {
        // 下载由浏览器接管后对象 URL 即可释放；失败路径也清理。
        setTimeout(() => URL.revokeObjectURL(url), 0);
    }
};
