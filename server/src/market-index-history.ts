import {
  fetchIndexHistoryUncached,
  indexHistoryCache,
  indexHistoryInflight,
  type IndexDay,
} from "./shared-model-params";
import { taipeiNowParts } from "./shared-market-runtime";
import { INTL_CACHE_MS } from "./shared-international";

export async function fetchIndexHistory(monthCount = 7): Promise<IndexDay[]> {
  // FMTQIK returns one month per call; pull the last 7 months to
  // cover 100 base-rate days + 60 backtest days + buffers. 方法6
  // (weekly expectation) passes 14 so its 120-session window still
  // leaves dozens of weekly backtest samples.
  // Month list derived from the Taipei calendar (taipeiNowParts is
  // the canonical "today" source), computed with pure string /
  // integer arithmetic so the server's own timezone never shifts
  // the month boundary.
  const [tpYear = 2026, tpMonth = 1] = taipeiNowParts()
    .today.slice(0, 7)
    .split("-")
    .map(Number);
  const months: string[] = [];
  for (let i = 0; i < monthCount; i++) {
    const total = tpYear * 12 + (tpMonth - 1) - i;
    const y = Math.floor(total / 12);
    const m = (total % 12) + 1;
    months.push(`${y}${String(m).padStart(2, "0")}01`);
  }
  const cacheKey = `${monthCount}|${months.join(",")}`;
  if (
    indexHistoryCache.current &&
    indexHistoryCache.current.key === cacheKey &&
    Date.now() - indexHistoryCache.current.at < INTL_CACHE_MS
  ) {
    return indexHistoryCache.current.days;
  }
  const inflight = indexHistoryInflight.get(cacheKey);
  if (inflight) return inflight;
  const promise = (async () => {
    try {
      const days = await fetchIndexHistoryUncached(months);
      const minDays = monthCount >= 14 ? 130 : 30;
      if (days.length >= minDays) {
        indexHistoryCache.current = { key: cacheKey, at: Date.now(), days };
      }
      return days;
    } finally {
      indexHistoryInflight.delete(cacheKey);
    }
  })();
  indexHistoryInflight.set(cacheKey, promise);
  return promise;
}
