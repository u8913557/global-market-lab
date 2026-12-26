import {
  INTL_INDICES,
  type IntlIndexData,
  type IntlIndexDay,
  tzNowParts,
} from "./shared-model-params";
import { INTL_CACHE_MS, intlCache } from "./shared-international";
import { isoAddDays } from "./shared-etf-history";
import { ensureYahooDailyBars } from "./market-daily-bars";

export async function fetchIntlIndices(force = false): Promise<IntlIndexData[]> {
  if (!force && intlCache.current && Date.now() - intlCache.current.at < INTL_CACHE_MS) {
    return intlCache.current.data;
  }
  const fetched = await Promise.all(
    INTL_INDICES.map(async (def) => {
      try {
        // Stored daily bars (2026-12-23 入庫）; force only rechecks
        // the tail, never re-downloads the stored year.
        const fromIso = isoAddDays(tzNowParts(def.tz).date, -372);
        const { bars } = await ensureYahooDailyBars(def.yahoo, def.tz, fromIso, {
          force,
        });
        const byDate = new Map<string, number>(
          bars.map((b) => [b.date, b.close]),
        );
        const dates = [...byDate.keys()].sort();
        const days: IntlIndexDay[] = dates.map((date, i) => {
          const close = byDate.get(date) ?? 0;
          const prev = i > 0 ? (byDate.get(dates[i - 1] ?? "") ?? null) : null;
          return {
            date,
            close: Math.round(close * 100) / 100,
            changePct:
              prev != null && prev > 0
                ? Math.round(((close - prev) / prev) * 10000) / 100
                : 0,
          };
        });
        if (days.length < 2) return null;
        return { def, days } satisfies IntlIndexData;
      } catch {
        return null;
      }
    }),
  );
  const data = fetched.filter((d): d is IntlIndexData => d != null);
  if (data.length > 0) intlCache.current = { at: Date.now(), data };
  return data;
}
