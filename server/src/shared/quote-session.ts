
/** Intraday lag (minutes) beyond which a quote counts as stale. */
const QUOTE_STALE_LAG_MINUTES = 5;

type QuoteSessionState =
  | "intraday"
  | "pre_open"
  | "post_close"
  | "non_trading_day";

type QuoteClock = {
  today: string;
  minutes: number;
  dow: number;
  nowMs: number;
};

export type QuoteFreshness = {
  stale: boolean;
  reason: string | null;
  sessionState: QuoteSessionState;
  sessionLabel: string;
  lagMinutes: number | null;
};

export function quoteTimestampMs(tradeDate: string, tradeTime: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(tradeDate)) return null;
  const time = /^\d{1,2}:\d{2}(:\d{2})?$/.test(tradeTime.trim())
    ? tradeTime.trim()
    : "13:30:00";
  const ms = Date.parse(
    `${tradeDate}T${time.length === 5 ? `${time}:00` : time}+08:00`,
  );
  return Number.isFinite(ms) ? ms : null;
}

export function taipeiClockOf(ms: number): QuoteClock {
  const d = new Date(ms + 8 * 60 * 60 * 1000);
  return {
    today: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`,
    minutes: d.getUTCHours() * 60 + d.getUTCMinutes(),
    dow: d.getUTCDay(),
    nowMs: ms,
  };
}

/** Judge one anchor quote against the Taipei clock. Session-aware
 *  so the previous close is never misjudged as stale before the
 *  open, after the close, or on a weekend:
 *  - intraday (weekday 09:00–13:35): stale when the trade date is
 *    not today, or the quote time lags the clock by more than
 *    QUOTE_STALE_LAG_MINUTES, or it is stamped in the future.
 *  - pre-open / weekend: the previous session's close is the
 *    correct quote; not stale.
 *  - post-close (weekday after 13:35): today's close (quote time
 *    at/after 13:20, allowing an illiquid anchor's last trade) is
 *    fresh; a quote still dated before today is stale UNLESS a
 *    source responded after today's close with that previous
 *    close (opts.respondedAfterCloseToday) — that is an exchange
 *    holiday, labelled 疑似休市， not an outage. Trades dated
 *    today are still blocked then by the trade-date check in
 *    quoteTradeGateError.
 *  A weekday holiday during session hours cannot be told apart
 *  from a stuck feed, so it reads stale with the reason naming
 *  both possibilities — blocking judgment is the safe side. */
export function judgeQuoteFreshness(
  quote: { tradeDate: string; tradeTime: string } | null,
  now: QuoteClock,
  opts: { respondedAfterCloseToday?: boolean } = {},
): QuoteFreshness {
  const weekday = now.dow >= 1 && now.dow <= 5;
  const sessionState: QuoteSessionState = !weekday
    ? "non_trading_day"
    : now.minutes < 9 * 60
      ? "pre_open"
      : now.minutes < 13 * 60 + 35
        ? "intraday"
        : "post_close";
  const sessionLabel =
    sessionState === "intraday"
      ? "盤中"
      : sessionState === "pre_open"
        ? "盤前"
        : sessionState === "post_close"
          ? "盤後"
          : "非交易日";
  if (!quote || !quote.tradeDate) {
    return {
      stale: true,
      reason: "尚無可用報價（來源未取得），不以舊值或估算代替",
      sessionState,
      sessionLabel,
      lagMinutes: null,
    };
  }
  const ts = quoteTimestampMs(quote.tradeDate, quote.tradeTime);
  const lagMinutes =
    ts == null ? null : Math.round(((now.nowMs - ts) / 60000) * 10) / 10;
  const stamp = `${quote.tradeDate} ${quote.tradeTime || ""}`.trim();
  if (lagMinutes != null && lagMinutes < -2) {
    return {
      stale: true,
      reason: `報價時間 ${stamp} 在未來（領先約 ${Math.abs(lagMinutes)} 分鐘），來源時間異常，未採用判讀`,
      sessionState,
      sessionLabel,
      lagMinutes,
    };
  }
  if (sessionState === "non_trading_day" || sessionState === "pre_open") {
    return {
      stale: quote.tradeDate > now.today,
      reason:
        quote.tradeDate > now.today
          ? `報價日期 ${quote.tradeDate} 晚於今日 ${now.today}，來源時間異常，未採用判讀`
          : null,
      sessionState,
      sessionLabel:
        sessionState === "pre_open"
          ? "盤前・上一交易日收盤"
          : "非交易日・上一交易日收盤",
      lagMinutes,
    };
  }
  if (sessionState === "intraday") {
    if (quote.tradeDate !== now.today) {
      return {
        stale: true,
        reason: `盤中報價日期為 ${quote.tradeDate}，非今日 ${now.today}（來源未更新或今日休市），不以舊報價判讀或交易`,
        sessionState,
        sessionLabel,
        lagMinutes,
      };
    }
    if (lagMinutes != null && lagMinutes > QUOTE_STALE_LAG_MINUTES) {
      return {
        stale: true,
        reason: `報價時間 ${stamp} 落後目前約 ${lagMinutes} 分鐘（門檻 ${QUOTE_STALE_LAG_MINUTES} 分鐘），視為過期，不判讀不交易`,
        sessionState,
        sessionLabel,
        lagMinutes,
      };
    }
    return { stale: false, reason: null, sessionState, sessionLabel, lagMinutes };
  }
  // post_close
  if (quote.tradeDate === now.today) {
    const quoteMinutes = tradeTimeMinutes(quote.tradeTime);
    if (quoteMinutes >= 13 * 60 + 20) {
      return {
        stale: false,
        reason: null,
        sessionState,
        sessionLabel: "盤後・今日收盤",
        lagMinutes,
      };
    }
    return {
      stale: true,
      reason: `盤後報價只到 ${stamp}，今日收盤報價未取得，不以盤中舊價冒充收盤`,
      sessionState,
      sessionLabel,
      lagMinutes,
    };
  }
  if (opts.respondedAfterCloseToday) {
    return {
      stale: false,
      reason: null,
      sessionState,
      sessionLabel: "盤後・上一交易日收盤（今日疑似休市）",
      lagMinutes,
    };
  }
  return {
    stale: true,
    reason: `盤後報價日期為 ${quote.tradeDate}，今日 ${now.today} 收盤未取得（來源未更新或今日休市）`,
    sessionState,
    sessionLabel,
    lagMinutes,
  };
}

export function tradeTimeMinutes(raw: string): number {
  const m = /^(\d{1,2}):(\d{2})/.exec(raw.trim());
  if (!m) return -1;
  return Number(m[1]) * 60 + Number(m[2]);
}
