// 歌词数据韧性策略（纯函数，无 React / 无桥依赖，便于单测）。
//
// 背景：宿主 getLyrics() 只读主应用当前曲已加载好的 window.lyricsLines；
// 嵌入面进入 Folia / 切歌时若歌词尚未就绪，一次空行之后不会重试，
// 表现就是「在播放但歌词一直空着」。这里把「空行退避重试」与「audio 心跳兜底」
// 的判定抽成纯策略，hook 只负责计时器、序号与状态落点。
//
// 上限取舍：
// - 退避重试固定 4 档（250ms / 500ms / 1s / 2s），档位用完后进入**稳态**，按
//   LYRIC_STEADY_INTERVAL_MS 持续补拉，直到拿到非空回执 / 切歌 / 卸载——
//   慢取词或反复空回执的曲目不会再被「每曲 N 次」硬上限永久卡在空行；
// - 任一非空结果立即取消重试并重置档位；切歌 / 卸载一律失效。
//
// B15 早拍加密：首档压到 250ms、累计 3.75s 转 5s 稳态，目的是「宿主一旦就绪，
// 嵌入面最迟一个档位内就捕获」，把主人反馈的「播放要立马出」做到档位级。

/** 空行响应后的退避档位（毫秒）。索引即已消耗档位数。 */
export const LYRIC_RETRY_DELAYS_MS = Object.freeze([250, 500, 1000, 2000]);

/** 心跳最小间隔：audio 事件约 33ms 一拍，节流到秒级才允许再请求。 */
export const LYRIC_HEARTBEAT_INTERVAL_MS = 2000;

/**
 * 明确暂停时重试 timer 的顺延间隔（毫秒）。
 * 暂停期间不消耗退避档位、也不打宿主；用这个短间隔轮询，恢复播放后仍按原档位继续退避。
 */
export const LYRIC_PAUSE_RECHECK_MS = 800;

/**
 * 稳态补拉间隔（毫秒）：退避档位用完后按此间隔持续补拉，直到拿到非空回执 /
 * 切歌 / 卸载。暂停仍按 LYRIC_PAUSE_RECHECK_MS 顺延、不吞档。
 */
export const LYRIC_STEADY_INTERVAL_MS = 5000;

/**
 * 取第 attempt 档退避延迟（attempt 从 0 起）；档位用完返回 null（调用方转稳态补拉）。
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
    /** 本次 timer 应等待的毫秒数；档位用完后为稳态补拉间隔。 */
    delayMs: number;
    /** 是否消耗一个退避档位。只有真正发起请求的那一次才为 true。 */
    consumeAttempt: boolean;
    /** 暂停顺延：不消耗档位，稍后再查是否恢复播放。 */
    deferred: boolean;
}

/**
 * 计算一次空行重试 timer 的等待策略（纯函数，供 hook 与单测共用）。
 *
 * - 明确暂停 → **优先** deferred，delayMs=暂停顺延间隔、**不消耗档位**（恢复播放后仍用原档退避）；
 * - 档位用完 → delayMs=LYRIC_STEADY_INTERVAL_MS、不消耗档位（进入稳态持续补拉，但暂停时仍先顺延）；
 * - 其余 → 使用当前档位并消耗之。
 *
 * 关键修正（B13.1）：旧实现「排 timer 前自增 attempt」，timer 触发时若已暂停就只是 return，
 * 白消耗一档并中断退避链；本策略把「是否消耗档位」绑定到「真正发起请求」的时刻，
 * 暂停只顺延、不吞档。B14 起取消每曲请求硬上限，档位用完转稳态补拉而非放弃。
 *
 * 顺序敏感（B14.1）：暂停判定必须排在 resolveLyricRetryDelay 之前——稳态下档位已用完时，
 * 若先查档位会直接返回 5s 稳态补拉，暂停语义失效、仍每 5s 真实打宿主；先判暂停则无论档位
 * 是否耗尽都只顺延不打扰。
 */
export const planLyricRetry = ({
    attempt,
    playing,
    pauseRecheckMs = LYRIC_PAUSE_RECHECK_MS,
}: LyricRetryPlanInput): LyricRetryPlan => {
    if (playing === false) {
        return { delayMs: pauseRecheckMs, consumeAttempt: false, deferred: true };
    }
    const delay = resolveLyricRetryDelay(attempt);
    if (delay === null) {
        return { delayMs: LYRIC_STEADY_INTERVAL_MS, consumeAttempt: false, deferred: false };
    }
    return { delayMs: delay, consumeAttempt: true, deferred: false };
};

export interface LyricRequestGateInput {
    /** 当前时间戳（Date.now()，与调度侧同源）。 */
    now: number;
    /** 下次允许请求的时间戳；0 表示不限制。 */
    nextAllowedAt: number;
}

/** 统一「下次可请求时间」闸门：重试 timer 与心跳共用，避免互相打架。 */
export const canIssueLyricRequest = ({
    now,
    nextAllowedAt,
}: LyricRequestGateInput): boolean => (
    now >= nextAllowedAt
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
