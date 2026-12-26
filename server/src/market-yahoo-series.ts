import { type YahooDailySeries, yahooDailyCache } from "./shared-fundamentals";
import { isoAddDays } from "./shared-etf-history";
import { tzNowParts } from "./shared-model-params";
import { ensureYahooDailyBars } from "./market-daily-bars";

/** Yahoo Finance chart daily series (10 y, close + adjclose +
 *  dividend events) for one ticker — ETF performance/dividends
 *  and benchmark indices. Cached 6 h; failures return an empty
 *  series so callers state 缺資料 instead of substituting. */
export async function fetchYahooDailySeries(
  ticker: string,
  tz: string,
): Promise<YahooDailySeries> {
  const cached = yahooDailyCache.get(ticker);
  if (cached && Date.now() - cached.at < 6 * 60 * 60 * 1000) {
    return cached.series;
  }
  const empty: YahooDailySeries = {
    dates: [],
    close: [],
    adjClose: [],
    dividends: [],
  };
  try {
    // Durable store (2026-12-23 入庫）: 10 years of bars + dividend
    // events accumulate in yahoo_daily_bars / yahoo_dividend_events;
    // only the missing head / new tail downloads. A new dividend
    // event restates stored adjClose once (see ensureYahooDailyBars).
    const fromIso = isoAddDays(tzNowParts(tz).date, -3653);
    const { bars, dividends } = await ensureYahooDailyBars(
      ticker,
      tz,
      fromIso,
      { withEvents: true },
    );
    const series: YahooDailySeries = {
      dates: bars.map((b) => b.date),
      close: bars.map((b) => b.close),
      adjClose: bars.map((b) => b.adjClose ?? b.close),
      dividends: dividends.filter((d) => d.date >= fromIso),
    };
    // Yahoo TW split-adjustment seams: after a split (00662 1拆5
    // in 2026-11) Yahoo sometimes adjusts only the recent segment,
    // leaving a fabricated ~-80% day where the unadjusted history
    // meets the adjusted tail. Repair like the seasonality loader:
    // a >40% jump whose implied factor snaps to a whole number
    // 2–10 within 5% and whose new level persists rescales the
    // earlier segment by that factor. Real crashes in this
    // watchlist stay well under 40% a day.
    const repairSeams = (values: Array<number | null>) => {
      for (let i = 1; i < values.length; i++) {
        const prev = values[i - 1];
        const cur = values[i];
        if (prev == null || cur == null || !(prev > 0) || !(cur > 0)) {
          continue;
        }
        const ratio = cur / prev;
        if (ratio >= 0.6 && ratio <= 1.67) continue;
        const factor = ratio < 1 ? 1 / ratio : ratio;
        const snapped = Math.round(factor);
        if (snapped < 2 || snapped > 10) continue;
        if (Math.abs(factor - snapped) / snapped > 0.05) continue;
        const later = values[Math.min(i + 5, values.length - 1)];
        if (later == null || !(later > 0)) continue;
        const persist = later / cur;
        if (persist < 0.7 || persist > 1.43) continue;
        for (let j = 0; j < i; j++) {
          const v = values[j];
          if (v != null) {
            values[j] = ratio < 1 ? v / snapped : v * snapped;
          }
        }
      }
    };
    repairSeams(series.adjClose);
    repairSeams(series.close);
    if (series.dates.length > 0) {
      yahooDailyCache.set(ticker, { at: Date.now(), series });
    }
    return series;
  } catch {
    return cached?.series ?? empty;
  }
}
