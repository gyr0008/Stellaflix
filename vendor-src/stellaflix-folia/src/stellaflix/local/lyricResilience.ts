// 歌词数据韧性策略（纯函数，无 React / 无桥依赖，便于单测）。
//
// 背景：宿主 getLyrics() 只读主应用当前曲已加载好的 window.lyricsLines；
// 嵌入面进入 Folia / 切歌时若歌词尚未就绪，一次空行之后不会重试，
// 表现就是「在播放但歌词一直空着」。这里把「空行退避重试」与「audio 心跳兜底」
// 的判定抽成纯策略，hook 只负责计时器、序号与状态落点。
//
// 上限取舍：
// - 退避重试固定 3 档（600ms / 1.8s / 4s），预算耗尽后交给心跳按固定间隔兜底；
// - 心跳每首曲最多再发 LYRIC_MAX_REQUESTS_PER_TRACK-次，避免对确实无歌词的曲目
//   在整个播放过程里无限轮询打宿主；
// - 任一非空结果立即取消重试并重置预算；切歌 / 卸载一律失效。

/** 空行响应后的退避档位（毫秒）。索引即已消耗档位数。 */
export const LYRIC_RETRY_DELAYS_MS = Object.freeze([600, 1800, 4000]);

/** 心跳最小间隔：audio 事件约 33ms 一拍，节流到秒级才允许再请求。 */
export const LYRIC_HEARTBEAT_INTERVAL_MS = 2000;

/**
 * 明确暂停时重试 timer 的顺延间隔（毫秒）。
 * 暂停期间不消耗退避档位、也不打宿主；用这个短间隔轮询，恢复播放后仍按原档位继续退避。
 */
export const LYRIC_PAUSE_RECHECK_MS = 800;

/**
 * 每首曲主动请求歌词的总上限（含切歌后的首次请求）。
 * 1 次首发 + 3 次退避重试 + 12 次心跳兜底 = 16；超出后本曲不再主动请求，
 * 只等宿主 lyrics 事件或下一次切歌。
 */
export const LYRIC_MAX_REQUESTS_PER_TRACK = 16;

/**
 * 取第 attempt 档退避延迟（attempt 从 0 起）；预算耗尽返回 null。
 * 纯查表：负数/NaN 收敛到 0，超出档位返回 null。
 */
export const resolveLyricRetryDelay = (attempt: number): number | null => {
    const index = Number.isFinite(attempt) ? Math.floor(attempt) : 0;
    if (index < 0 || index >= LYRIC_RETRY_DELAYS_MS.length) return null;
    return LYRIC_RETRY_DELAYS_MS[index];
};

export interface LyricRetryPlanInput {
    /** 已消耗的退避档位数（0 起）。 */
    attempt: number;
    /** 宿主明确暂停时为 false；未知（undefined）按在播处理（与闸门既有口径一致）。 */
    playing?: boolean;
    /** 暂停顺延间隔，默认 LYRIC_PAUSE_RECHECK_MS。 */
    pauseRecheckMs?: number;
}

export interface LyricRetryPlan {
    /** 本次 timer 应等待的毫秒数；exhausted 时为 0（交由心跳接管）。 */
    delayMs: number;
    /** 是否消耗一个退避档位。只有真正发起请求的那一次才为 true。 */
    consumeAttempt: boolean;
    /** 档位耗尽：不再排 timer，打开闸门让心跳节流兜底。 */
    exhausted: boolean;
    /** 暂停顺延：不消耗档位，稍后再查是否恢复播放。 */
    deferred: boolean;
}

/**
 * 计算一次空行重试 timer 的等待策略（纯函数，供 hook 与单测共用）。
 *
 * - 档位耗尽 → exhausted，delayMs=0、不消耗档位（心跳以固定间隔接管）；
 * - 明确暂停 → deferred，delayMs=暂停顺延间隔、**不消耗档位**（恢复播放后仍用原档退避）；
 * - 其余 → 使用当前档位并消耗之。
 *
 * 关键修正（B13.1）：旧实现「排 timer 前自增 attempt」，timer 触发时若已暂停就只是 return，
 * 白消耗一档并中断退避链；本策略把「是否消耗档位」绑定到「真正发起请求」的时刻，
 * 暂停只顺延、不吞档，每曲总请求上限（LYRIC_MAX_REQUESTS_PER_TRACK）语义不变。
 */
export const planLyricRetry = ({
    attempt,
    playing,
    pauseRecheckMs = LYRIC_PAUSE_RECHECK_MS,
}: LyricRetryPlanInput): LyricRetryPlan => {
    const delay = resolveLyricRetryDelay(attempt);
    if (delay === null) {
        return { delayMs: 0, consumeAttempt: false, exhausted: true, deferred: false };
    }
    if (playing === false) {
        return { delayMs: pauseRecheckMs, consumeAttempt: false, exhausted: false, deferred: true };
    }
    return { delayMs: delay, consumeAttempt: true, exhausted: false, deferred: false };
};

export interface LyricRequestGateInput {
    /** 当前时间戳（Date.now()，与调度侧同源）。 */
    now: number;
    /** 下次允许请求的时间戳；0 表示不限制。 */
    nextAllowedAt: number;
    /** 本曲已发出的主动请求次数。 */
    requestCount: number;
    /** 单曲上限（默认 LYRIC_MAX_REQUESTS_PER_TRACK）。 */
    maxRequests?: number;
}

/** 统一「下次可请求时间 + 单曲总预算」闸门：重试 timer 与心跳共用，避免互相打架。 */
export const canIssueLyricRequest = ({
    now,
    nextAllowedAt,
    requestCount,
    maxRequests = LYRIC_MAX_REQUESTS_PER_TRACK,
}: LyricRequestGateInput): boolean => (
    now >= nextAllowedAt && requestCount < maxRequests
);

export interface LyricHeartbeatInput {
    now: number;
    /** 上一次主动请求的时间戳。 */
    lastRequestAt: number;
    intervalMs?: number;
    /** 只有宿主明确在播才心跳（暂停/未知不打扰）。 */
    playing: boolean;
    /** 当前已落地的行数；非空不心跳。 */
    linesLength: number;
}

/** audio 事件心跳判定：行空 + 播放中 + 距上次请求超过节流间隔。 */
export const shouldLyricHeartbeat = ({
    now,
    lastRequestAt,
    intervalMs = LYRIC_HEARTBEAT_INTERVAL_MS,
    playing,
    linesLength,
}: LyricHeartbeatInput): boolean => (
    playing && linesLength === 0 && now - lastRequestAt >= intervalMs
);
