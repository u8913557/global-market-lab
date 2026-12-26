import {
  INTL_CACHE_MS,
  REPLAY_DIAGNOSTIC_YEARS,
  REPLAY_WARMUP_DAYS,
  fetchYahooDailySegment,
  loadStoredYahooDailyBars,
  loadStoredYahooDividends,
  normalizeYahooTicker,
  storeYahooDailyBars,
  type UsYearBar,
  type YahooDailyCoverage,
  type YahooStoredBar,
  yearBarsCache,
  yearBarsInflight,
} from "./shared-international";
import { tzNowParts } from "./shared-model-params";
import { dlGet, dlIsFresh, dlParse, dlPut } from "./shared-market-runtime";
import { isoAddDays } from "./shared-etf-history";

/** Stored Yahoo daily bars from fromIso, downloading only the
 *  missing head / new tail. Throws only when nothing is stored and
 *  the download fails (the old fetchYearBars contract). */
export async function ensureYahooDailyBars(
  rawTicker: string,
  tz: string,
  fromIso: string,
  opts?: { withEvents?: boolean; force?: boolean },
): Promise<{
  bars: YahooStoredBar[];
  dividends: Array<{ date: string; amount: number }>;
}> {
  const norm = normalizeYahooTicker(rawTicker);
  const today = tzNowParts(tz).date;
  const coverageKey = `yahoo-daily-coverage:${norm}`;
  const coverageRow = await dlGet(coverageKey);
  const coverage = dlParse<YahooDailyCoverage>(coverageRow);
  const stored = await loadStoredYahooDailyBars(norm, fromIso);
  const needHead = !coverage || coverage.from > fromIso;
  const needTail =
    opts?.force === true || !coverage || !dlIsFresh(coverageRow);
  if (!needHead && !needTail && stored.length > 0) {
    return { bars: stored, dividends: await loadStoredYahooDividends(norm) };
  }
  try {
    let newFrom = coverage?.from ?? fromIso;
    let newTo = coverage?.to ?? "";
    let lastDiv = coverage?.lastDividendExDate ?? null;
    const segments: Array<{ from: string; to: string }> = [];
    if (needHead) {
      segments.push({
        from: fromIso,
        to: coverage ? isoAddDays(coverage.from, 1) : today,
      });
    }
    if (needTail && coverage) {
      segments.push({ from: isoAddDays(coverage.to, -1), to: today });
    }
    if (segments.length === 0) segments.push({ from: fromIso, to: today });
    let fetchedAny = false;
    let restateAdj = false;
    for (const seg of segments) {
      const { bars, dividends } = await fetchYahooDailySegment(
        norm,
        tz,
        seg.from,
        seg.to,
        opts?.withEvents === true,
      );
      if (bars.length > 0) fetchedAny = true;
      await storeYahooDailyBars(norm, tz, bars, dividends);
      for (const b of bars) {
        if (b.date < newFrom || !newFrom) newFrom = b.date;
        if (b.date > newTo) newTo = b.date;
      }
      for (const d of dividends) {
        if (lastDiv == null || d.date > lastDiv) {
          if (coverage && lastDiv != null && d.date > (coverage.to ?? "")) {
            restateAdj = true;
          }
          lastDiv = d.date;
        }
      }
    }
    if (restateAdj && coverage) {
      // New dividend event: Yahoo restated adjClose history —
      // refetch the stored span once so stored adjClose matches.
      const { bars, dividends } = await fetchYahooDailySegment(
        norm,
        tz,
        coverage.from,
        today,
        true,
      );
      await storeYahooDailyBars(norm, tz, bars, dividends);
    }
    if (fetchedAny || stored.length > 0) {
      await dlPut(
        coverageKey,
        "yahoo_daily_bars",
        {
          from: newFrom || fromIso,
          to: newTo || today,
          lastDividendExDate: lastDiv,
        } satisfies YahooDailyCoverage,
        "Yahoo Finance",
        newTo || null,
        INTL_CACHE_MS,
      );
    }
  } catch (err) {
    if (stored.length === 0) throw err;
    // Stored bars serve while Yahoo is unreachable (labelled by
    // their dates at every consumer, as before).
  }
  const bars = await loadStoredYahooDailyBars(norm, fromIso);
  return {
    bars: bars.length > 0 ? bars : stored,
    dividends: await loadStoredYahooDividends(norm),
  };
}

/** The one fetch path for Yahoo 1-year daily bars, shared by the
 *  US and Taiwan consumers. `yahooTicker` is the raw Yahoo symbol
 *  ("NVDA", "%5EGSPC", "2330.TW"); `tz` is that market's session
 *  timezone. */
export async function fetchYearBars(
  yahooTicker: string,
  tz: "America/New_York" | "Asia/Taipei",
): Promise<UsYearBar[]> {
  const key = `${yahooTicker}|1y`;
  const cached = yearBarsCache.get(key);
  if (cached !== undefined) return cached;
  const inflight = yearBarsInflight.get(key);
  if (inflight) return inflight;
  const promise = (async () => {
    try {
      // Durable store first (2026-12-23 入庫）: only the missing
      // head / new tail is downloaded; stored bars serve the rest.
      const fromIso = isoAddDays(tzNowParts(tz).date, -372);
      const { bars } = await ensureYahooDailyBars(yahooTicker, tz, fromIso);
      if (bars.length > 0) {
        yearBarsCache.set(key, bars);
      }
      return bars;
    } finally {
      yearBarsInflight.delete(key);
    }
  })();
  yearBarsInflight.set(key, promise);
  return promise;
}

/** Yahoo daily OHLCV bars for one US ticker over the past year
 *  (America/New_York session dates) — a thin shell over the shared
 *  bar-store; kept under this name so every existing caller is
 *  untouched. */
export async function fetchUsYearBars(symbol: string): Promise<UsYearBar[]> {
  return fetchYearBars(symbol, "America/New_York");
}

/** Yahoo daily OHLCV bars covering the last 3 calendar years plus
 *  indicator warmup, for one raw Yahoo ticker. */
export async function fetchLongBars(
  yahooTicker: string,
  tz: "America/New_York" | "Asia/Taipei",
): Promise<UsYearBar[]> {
  const key = `${yahooTicker}|3y`;
  const cached = yearBarsCache.get(key);
  if (cached !== undefined) return cached;
  const inflight = yearBarsInflight.get(key);
  if (inflight) return inflight;
  const promise = (async () => {
    try {
      const fromIso = isoAddDays(
        tzNowParts(tz).date,
        -Math.round(REPLAY_DIAGNOSTIC_YEARS * 365.25 + REPLAY_WARMUP_DAYS),
      );
      const { bars } = await ensureYahooDailyBars(yahooTicker, tz, fromIso);
      if (bars.length > 0) {
        yearBarsCache.set(key, bars);
      }
      return bars;
    } finally {
      yearBarsInflight.delete(key);
    }
  })();
  yearBarsInflight.set(key, promise);
  return promise;
}

/** Yahoo long-history bars for one US ticker (diagnostic replay). */
export async function fetchUsLongBars(symbol: string): Promise<UsYearBar[]> {
  return fetchLongBars(symbol, "America/New_York");
}
