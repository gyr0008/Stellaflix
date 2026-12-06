// 宿主 `audio` 事件消费（FFT 原始字节）的内存落点。
//
// vendor `li()`（bridge-peer-spec.md §5.5）：Uint8Array.from(data.frequency)，band = sampleRate / fftSize，
// 划分 bass/lowMid/mid/vocal/treble/spectrum 供可视化消费。本切片还没有可视化表面，
// 因此这里只做「校验 + 归一化 + 分频缓存」，让后续切片直接取用；不落盘、不进 React 状态，
// 避免高频事件触发渲染。
//
// TODO(visualizer): 分频边界当前是常见六段近似值，vendor 的精确边界未反推出来；
// 接上可视化后按实际听感再校准。
export interface AudioFrame {
    /** 归一化到 Uint8Array 的频谱字节（0..255）。 */
    spectrum: Uint8Array;
    sampleRate: number;
    fftSize: number;
    at: number;
}

export interface AudioBands {
    bass: number;
    lowMid: number;
    mid: number;
    vocal: number;
    treble: number;
    /** 全频段平均，最省事的强度信号。 */
    level: number;
}

const HISTORY_LIMIT = 32;

let latest: AudioFrame | null = null;
const history: AudioFrame[] = [];

const isRecord = (value: unknown): value is Record<string, unknown> => (
    typeof value === 'object' && value !== null
);

/** 把宿主事件里的 frequency 规整成 Uint8Array；非法数据丢弃（返回 false）。 */
export const consumeAudioEvent = (data: unknown): boolean => {
    if (!isRecord(data)) return false;
    const raw = data.frequency;
    let spectrum: Uint8Array;
    if (raw instanceof Uint8Array) {
        spectrum = raw;
    } else if (Array.isArray(raw) || ArrayBuffer.isView(raw)) {
        try {
            spectrum = Uint8Array.from(raw as unknown as ArrayLike<number>);
        } catch {
            return false;
        }
    } else {
        return false;
    }
    if (!spectrum.length) return false;
    const sampleRate = typeof data.sampleRate === 'number' && Number.isFinite(data.sampleRate) && data.sampleRate > 0
        ? data.sampleRate
        : 44100;
    const fftSize = typeof data.fftSize === 'number' && Number.isFinite(data.fftSize) && data.fftSize > 0
        ? Math.round(data.fftSize)
        : spectrum.length * 2;
    const frame = { spectrum, sampleRate, fftSize, at: Date.now() };
    latest = frame;
    history.push(frame);
    while (history.length > HISTORY_LIMIT) history.shift();
    return true;
};

export const getLatestAudioFrame = (): AudioFrame | null => latest;

export const getAudioHistory = (): readonly AudioFrame[] => history;

/** 单一频段的平均幅值（0..255）；越界返回 0。 */
const bandAverage = (frame: AudioFrame, lowHz: number, highHz: number): number => {
    const binHz = frame.sampleRate / frame.fftSize;
    if (!(binHz > 0)) return 0;
    const first = Math.max(0, Math.floor(lowHz / binHz));
    const last = Math.min(frame.spectrum.length - 1, Math.ceil(highHz / binHz));
    if (last < first) return 0;
    let sum = 0;
    for (let index = first; index <= last; index += 1) sum += frame.spectrum[index];
    return sum / (last - first + 1);
};

export const resolveAudioBands = (frame: AudioFrame | null): AudioBands => {
    if (!frame) return { bass: 0, lowMid: 0, mid: 0, vocal: 0, treble: 0, level: 0 };
    let total = 0;
    for (let index = 0; index < frame.spectrum.length; index += 1) total += frame.spectrum[index];
    return {
        bass: bandAverage(frame, 20, 250),
        lowMid: bandAverage(frame, 250, 2000),
        mid: bandAverage(frame, 2000, 4000),
        vocal: bandAverage(frame, 2000, 5000),
        treble: bandAverage(frame, 5000, 12000),
        level: total / Math.max(1, frame.spectrum.length),
    };
};
