import { tzNowParts } from "./shared-model-params";
import { isoWeekday, prevWeekdayIso } from "./shared-etf-history";
import { type Ctx } from "./runtime";
import { loadLatestStoredSignalStocks, type SignalLightsOut } from "./shared-international";

/** The latest completed session date expected right now in a
 *  market timezone: today on a weekday once the close has
 *  passed, otherwise the previous weekday. Holidays are not
 *  known here — on a holiday after the close this expects
 *  today, the stored lights (last session) do not cover it,
 *  and the read path falls through to the live computation,
 *  which discovers the holiday from the bars themselves. */
export function expectedLatestSessionDate(
  tz: "America/New_York" | "Asia/Taipei",
  closeMinutes: number,
): string {
  const now = tzNowParts(tz);
  const wd = isoWeekday(now.date);
  if (wd >= 1 && wd <= 5 && now.minutes >= closeMinutes) return now.date;
  return prevWeekdayIso(now.date);
}

/** Assemble one market's 燈號 response stocks from the live
 *  computation, substituting the latest stored light wherever
 *  the live round came back stale/insufficient or lags the
 *  stored session (see loadLatestStoredSignalStocks). Fresh
 *  live results are stored if missing, exactly as before. */
/** Stored-first read (added 2026-12-13, 燈號資料出不來修復）:
 *  燈號 is computed once after each close and does not change
 *  that day, so when the stored rows already cover every pool
 *  symbol through the latest completed session, serve them
 *  directly instead of refetching a year of daily bars for the
 *  whole pool — that cold fetch (33 × 14 STOCK_DAY month
 *  reports) is what left the column blank/timing out on page
 *  open. Returns null when coverage is incomplete or behind
 *  the expected session (post-close before the daily writer,
 *  holidays, writer failure): the caller then computes live,
 *  exactly as before, and stores what it computes. */
export async function storedSignalStocksIfCurrent(
  ctx: Ctx,
  market: string,
  symbols: string[],
  maxAgeDays: number,
  tz: "America/New_York" | "Asia/Taipei",
  closeMinutes: number,
): Promise<SignalLightsOut["stocks"] | null> {
  const stored = await loadLatestStoredSignalStocks(
    ctx,
    market,
    maxAgeDays,
    tz,
  );
  const expected = expectedLatestSessionDate(tz, closeMinutes);
  const stocks: SignalLightsOut["stocks"] = [];
  for (const symbol of symbols) {
    const entry = stored.get(symbol);
    if (!entry || !entry.date || entry.date < expected) return null;
    stocks.push(entry);
  }
  return stocks;
}
