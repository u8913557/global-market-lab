import { TW_SUFFIX_CACHE, twSuffixOrder, type UsYearBar } from "./shared-international";
import { fetchLongBars, fetchYearBars } from "./market-daily-bars";
import { type Ctx } from "./runtime";
import {
  OTC_SYMBOLS,
  routeTwData,
  taipeiNowParts,
  type RoutedTwData,
} from "./shared-market-runtime";
import { fetchListedFocusBars } from "./market-listed-bars";
import { expectedLatestSessionDate } from "./market-signal-sessions";

/** Yahoo daily OHLCV bars for one Taiwan ticker — the Yahoo leg
 *  of the daily routing (fetchTwYearBarsRouted's fallback, which
 *  also serves TPEx names straight through routeTwData's
 *  unavailableReason short-circuit). `range` picks the window:
 *  "1y" is the shared 1-year bar-store (fetchYearBars), "3y" the
 *  diagnostic long-history window (fetchLongBars); `tz` is the
 *  session timezone the bars are dated in (Asia/Taipei for every
 *  Taiwan caller). Suffixes are probed in twSuffixOrder and the
 *  first suffix returning a non-empty series wins and is
 *  remembered in TW_SUFFIX_CACHE; a suffix that throws or comes
 *  back empty falls through to the next, and when neither yields
 *  bars the result is [] (the daily path's long-standing failure
 *  semantics — no source yields [], never a throw). Daily shape
 *  only: the 1-minute intraday series has a different shape and
 *  its own helper (fetchYahooTwMinutes) — the two never share a
 *  parser. */
async function fetchYahooTwBars(
  symbol: string,
  range: "1y" | "3y",
  tz: "America/New_York" | "Asia/Taipei",
): Promise<UsYearBar[]> {
  for (const suffix of twSuffixOrder(symbol)) {
    try {
      const bars =
        range === "3y"
          ? await fetchLongBars(`${symbol}${suffix}`, tz)
          : await fetchYearBars(`${symbol}${suffix}`, tz);
      if (bars.length > 0) {
        TW_SUFFIX_CACHE.set(symbol, suffix);
        return bars;
      }
    } catch {
      // try the next suffix
    }
  }
  return [];
}

/** Daily OHLCV bars for one Taiwan ticker over the past year,
 *  TWSE-first (data-source policy, user 2026-12-12: 台股資料證交所
 *  有就優先用證交所，其次 Yahoo Finance). Listed names read the
 *  official TWSE STOCK_DAY monthly reports (~14 months, the same
 *  fetchListedFocusBars the focus page K-line already uses —
 *  official 成交股數 volume, which is more complete than Yahoo's:
 *  verified 2026-12-12, 2330 on 2026-12-11 TWSE 39,832,879 shares
 *  vs Yahoo 32,852,446, OHLC identical). TPEx names have no public
 *  per-stock OHLC endpoint (see loadFocusDetail), so they keep
 *  Yahoo .TWO; a listed name whose STOCK_DAY fetch comes back
 *  empty (exchange outage) also falls back to Yahoo rather than
 *  reporting no data. Consumers （台股燈號／型態掃描／支撐壓力量能
 *  掃描／燈號回放／持股總市值歷史回填） and their formulas are
 *  unchanged — only the bar source moved. Session dates are
 *  Asia/Taipei. Failure semantics unchanged: no source yields []. */
export async function fetchTwYearBarsRouted(
  symbol: string,
  long = false,
  ctx?: Ctx,
): Promise<RoutedTwData<UsYearBar[]>> {
  const isOtc = OTC_SYMBOLS.has(symbol);
  return routeTwData<UsYearBar[]>({
    primary: {
      source: "twse",
      label: "證交所 STOCK_DAY",
      run: async () => {
        const focusBars = await fetchListedFocusBars(
          symbol,
          taipeiNowParts().today,
          ctx,
          // Long (diagnostic 3-year) window: 42 monthly reports
          // cover 3 calendar years plus the indicator warmup.
          long ? 42 : 14,
          // 1-year path (2026-12-13 燈號出不來修復）: stored
          // STOCK_DAY bars may serve only when they already
          // cover the latest completed session — the 燈號/掃描
          // consumers must never compute on a lagging series
          // when a live fetch would see the new close. The long
          // diagnostic path keeps its stored-months discipline.
          long
            ? undefined
            : expectedLatestSessionDate("Asia/Taipei", 13 * 60 + 30),
        );
        const bars: UsYearBar[] = [];
        for (const b of focusBars) {
          if (b.open == null || b.high == null || b.low == null) continue;
          bars.push({
            date: b.date,
            open: b.open,
            high: b.high,
            low: b.low,
            close: b.close,
            volume: b.volumeShares ?? null,
          });
        }
        return bars;
      },
    },
    // A year of sessions is ~240 bars; a handful means the
    // STOCK_DAY months mostly failed — route to Yahoo instead of
    // feeding indicators a stub series. The long diagnostic
    // window expects ~800 bars; under a year of them means the
    // monthly reports mostly failed (a genuinely young listing
    // falls back to Yahoo, which carries the same short history).
    accept: (bars) => {
      if (!long) return bars.length >= 60;
      if (bars.length < 240) return false;
      // Interior-hole guard: a month between the first and last
      // bar months holding almost no sessions means STOCK_DAY
      // reports mostly failed — route to Yahoo instead of
      // replaying over a series with a silent gap. (Months
      // before a young listing's first bar are not interior.)
      const perMonth = new Map<string, number>();
      for (const b of bars) {
        const ym = b.date.slice(0, 7);
        perMonth.set(ym, (perMonth.get(ym) ?? 0) + 1);
      }
      const firstYm = bars[0]?.date.slice(0, 7) ?? "";
      const lastYm = bars[bars.length - 1]?.date.slice(0, 7) ?? "";
      for (const [ym, n] of perMonth) {
        if (ym > firstYm && ym < lastYm && n < 5) return false;
      }
      // A wholly missing interior month leaves no entry at all.
      const cursor = new Date(`${firstYm}-01T00:00:00Z`);
      while (cursor.toISOString().slice(0, 7) < lastYm) {
        cursor.setUTCMonth(cursor.getUTCMonth() + 1);
        const ym = cursor.toISOString().slice(0, 7);
        if (ym < lastYm && !perMonth.has(ym)) return false;
      }
      return true;
    },
    unavailableReason: isOtc
      ? "上櫃個股無公開逐日 OHLC 來源（櫃買盤後報表亦可能擋雲端主機）"
      : undefined,
    fallback: {
      source: "yahoo",
      label: "Yahoo Finance 日線",
      run: () =>
        fetchYahooTwBars(symbol, long ? "3y" : "1y", "Asia/Taipei"),
    },
  });
}

export async function fetchTwYearBars(
  symbol: string,
  ctx?: Ctx,
): Promise<UsYearBar[]> {
  try {
    return (await fetchTwYearBarsRouted(symbol, false, ctx)).value;
  } catch {
    return [];
  }
}
