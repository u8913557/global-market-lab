import { clamp, type IndexDay, tzNowParts } from "./shared-model-params";
import {
  etfCardsInflight,
  etfClosesForDate,
  etfDividendHistory,
  insertChunked,
  isoAddDays,
  isoDiffDays,
  isoWeekday,
  mapPool,
  marketTableData,
  prevWeekdayIso,
  twseSleep,
  type DailyBarInsert,
  type EtfCards,
  type EtfClosesSnap,
  weeklyKd,
} from "./shared-etf-history";
import { type Ctx, z } from "./runtime";
import {
  INTL_CACHE_MS,
  TW_SIGNAL_MARKET,
  TW_SIGNAL_STOCKS,
  TW_SUFFIX_CACHE,
  TtlSlotCache,
  assembleSignalStocks,
  cacheGet,
  cacheSet,
  computeSignalLightsFor,
  loadLatestStoredSignalStocks,
  loadSignalRuleState,
  signalRuleLabel,
  signalRuleStateOutOf,
  twSuffixOrder,
  type SignalLightStockResult,
  type SignalLightsOut,
  type SignalRuleState,
  type UsYearBar,
  tzDateIso,
} from "./shared-international";
import { fetchLongBars, fetchYearBars } from "./market-daily-bars";
import {
  HOLDING_SYMBOLS,
  NAME_BY_SYMBOL,
  OTC_SYMBOLS,
  STARTING_CASH,
  STOCK_DAY_MONTH_MIN_SESSIONS,
  STOCK_DAY_URL,
  TPEX_DAY_REFERER,
  TPEX_DAY_URL,
  TPEX_MARGIN_REFERER,
  TPEX_MARGIN_URL,
  WATCHLIST_STOCKS,
  cachedDownload,
  dlGet,
  dlIsFresh,
  dlParse,
  dlPut,
  doRefreshMarket,
  fetchJson,
  latestQuoteBySymbol,
  loadIntradaySession,
  loadMarket,
  parseNum,
  quoteOut,
  round2,
  routeTwData,
  sleepMs,
  storeIntradaySession,
  taipeiEpochSec,
  taipeiNowParts,
  tradeTimeMinutes,
  type IntradayPointRow,
  type MarketPayload,
  type RoutedTwData,
} from "./shared-market-runtime";
import {
  RADAR_MEMBER_CODES,
  RADAR_SESSIONS,
  alignSeries,
  buildHistory,
  calendarEventOut,
  collectInstDays,
  computeTopBuyAmount,
  fetchEtfBasics,
  fetchOtcDay,
  fetchT86DayUncached,
  fetchTpex3InstiDayUncached,
  instCache,
  instRadarUpdateResponse,
  instRowOut,
  instStreakRows,
  loadBoardSnapshot,
  loadCalendar,
  loadRadarDays,
  radarInflight,
  rocSlashOf,
  rocSlashToIso,
  saveBoardSnapshot,
  saveRadarDay,
  stockProbability,
  streakOf,
  toIsoLocal,
  type BeginnerLists,
  type HistSession,
  type HistStock,
  type InstDay,
  type InstNet,
  type InstStreakRow,
  type MarginRow,
  type RadarDayPayload,
  type RadarStockDay,
  type YearBoards,
  yearCache,
  yearRowOut,
} from "./shared-market-boards";
import { storeCtx } from "./action-context";
import * as schema from "./schema";
import { and, asc, desc, eq, gte, inArray, lt, lte, sql } from "drizzle-orm";
import {
  loadMiMargnLatest,
  loadSharedMarketSnapshot,
  sharedMarketStateKey,
  type SharedFuturesLeg,
} from "./market-market-snapshot";
import {
  COMPOSITE_SECTORS,
  INTRADAY_CACHE_MS,
  atr14Of,
  factorBarsCache,
  factorCache,
  factorInflight,
  factorOtcCache,
  factorOtcPartial,
  factorSentimentSchema,
  fetchBwibbu,
  fetchIndustryMap,
  focusBarOut,
  focusBarsCache,
  focusBarsInflight,
  focusInstCache,
  focusMarginCache,
  hv20Of,
  loadConfirmedShortMonths,
  loadStockDayMonthStats,
  meanOf,
  monthIsComplete,
  pctBack,
  percentileScores,
  sectorCache,
  sectorInflight,
  sectorsOf,
  stockDayMonthIsComplete,
  type FactorBar,
  type FactorBundle,
  type FocusBar,
  type FuturesLeg,
  type HoldingsNewsItem,
  type RawFactorRow,
  type SectorRotation,
  type SectorRow,
  type StockDayMonthResult,
  type StockDayMonthStat,
  tzHm,
  withStockDaySlot,
} from "./shared-focus-market";
import {
  fetchMisEtfNav,
  loadStoredDailyBars,
  storeFetchedDailyBars,
  type MisEtfNavRow,
} from "./shared-fundamentals";
import {
  computeIndicatorSeries,
  smaArray,
  techVotes,
  type IndicatorSet,
} from "./shared-prediction-engine";
import {
  SR_VOL_THRESHOLDS,
  barsFromRows,
  computeDrawdowns,
  scanSrVol,
  type StrategyId,
  type StrategyParams,
} from "./engine";
import { ensureMopsAnnouncements, loadMopsAnnouncements } from "./market-announcements";
import {
  LISTED_HISTORY_NOTE,
  SIM_OPEN_DATE,
  SIM_TEMPLATE_ACCOUNTS,
  adjustRowsForActions,
  ensureCorporateActions,
  fetchIndexOhlcWindow,
  getCorporateActions,
  loadDividendRecords,
  loadStoredStrategyBars,
  otcStrategyBarsCache,
  type BarRow,
  type StrategyBarsResult,
} from "./shared-backtest-model";
import { labels as methodNames } from "./strategy-registry";
import {
  CHANNEL_00631L_SPLIT_DATE,
  CHANNEL_00631L_SPLIT_RATIO,
  CHANNEL_KEY,
  CHANNEL_OPEN_DATE,
  CHANNEL_SIGNAL_LOCK_START,
  channelSignalCache,
  computeChannelSignal,
  loadChannelStateRow,
  maxAffordableShares,
  maybeLockChannelSignal,
  monthsCovering,
  rebalanceChannelAccount,
  repairSimLedgerIfTorn,
  saveChannelState,
  simAccountPositions,
  simBuy,
  stockDayCloseCache,
  type ChannelIntradayOut,
  type ChannelSignal,
  type ChannelSignalLockResult,
  type InstBoardsOut,
  upsertSimSnapshot,
} from "./shared-simulation-engine";
import { ETF_CATEGORIES, classifyEtf, dividendCadence } from "./etf-categories";
import {
  AI_FACTOR_KEYS,
  AI_FACTOR_LABEL,
  aiFmtNum,
  aiFmtPct,
  aiModelStateToOut,
  aiSignalsCache,
  aiSwingLevels,
  loadAiModelState,
  loadCombinedPositions,
  type AiFactorKey,
  type AiSignalRow,
  type AiSignalsOut,
} from "./shared-ai-judgments";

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

/** Trim the intraday bar and judge staleness for one Taiwan
 *  ticker's bars (13:30 Asia/Taipei close; 14-day freshness bound
 *  sized for the Lunar New Year closure — see the Phase 3 note). */
export function completedTwBars(bars: UsYearBar[]): {
  bars: UsYearBar[];
  stale: boolean;
} {
  const now = taipeiNowParts();
  let usable = bars;
  const last = bars[bars.length - 1];
  if (last && last.date === now.today && now.minutes < 13 * 60 + 30) {
    usable = bars.slice(0, -1);
  }
  const lastUsable = usable[usable.length - 1];
  if (!lastUsable) return { bars: usable, stale: true };
  const ageDays =
    (new Date(`${now.today}T00:00:00Z`).getTime() -
      new Date(`${lastUsable.date}T00:00:00Z`).getTime()) /
    86_400_000;
  return { bars: usable, stale: ageDays > 14 };
}

export async function computeTwSignalLights(
  ruleState: SignalRuleState,
  ctx?: Ctx,
): Promise<SignalLightStockResult[]> {
  return computeSignalLightsFor(
    ruleState,
    TW_SIGNAL_STOCKS,
    (symbol) => fetchTwYearBars(symbol, ctx),
    completedTwBars,
  );
}

export const twSignalLightsCache = new TtlSlotCache<SignalLightsOut>(INTL_CACHE_MS);

export async function buildTwSignalLights(ctx: Ctx): Promise<SignalLightsOut> {
  const ruleState = await loadSignalRuleState(ctx, TW_SIGNAL_MARKET);
  const cacheKey = `${ruleState.activeRule}|${ruleState.effectiveFrom ?? ""}${ruleState.loadError ? "|load-error" : ""}`;
  const cachedLights = twSignalLightsCache.get(cacheKey);
  if (cachedLights) return cachedLights;
  const storedFirst = await storedSignalStocksIfCurrent(
    ctx,
    TW_SIGNAL_MARKET,
    TW_SIGNAL_STOCKS.map((s) => s.symbol),
    14,
    "Asia/Taipei",
    13 * 60 + 30,
  );
  if (storedFirst) {
    const asOf = storedFirst.reduce<string | null>(
      (m, s) => (s.date && (m == null || s.date > m) ? s.date : m),
      null,
    );
    return {
      ok: true,
      message: `台股燈號（${signalRuleLabel(ruleState.activeRule)}；已存燈號，基準日 ${asOf ?? ""}，每日台股收盤後更新）`,
      asOf,
      ruleState: signalRuleStateOutOf(ruleState),
      stocks: storedFirst,
    };
  }
  const computed = await computeTwSignalLights(ruleState, ctx);
  const { stocks, asOf, fallbackCount } = await assembleSignalStocks(
    ctx,
    TW_SIGNAL_MARKET,
    computed,
    14,
    "Asia/Taipei",
    ruleState.loadError == null,
  );
  const value: SignalLightsOut = {
    ok: stocks.some((s) => s.light !== "insufficient"),
    message: `台股燈號試算完成（${signalRuleLabel(ruleState.activeRule)}${ruleState.pending ? `；v2 已判定採用，自 ${ruleState.effectiveFrom} 起生效` : ""}）${ruleState.loadError ? "；規則狀態查詢失敗，生效規則未知，本次試算未寫入歷史" : ""}${fallbackCount > 0 ? `；即時日線暫時無法取得，${fallbackCount} 檔顯示已存燈號（基準日見各檔）` : ""}`,
    asOf,
    ruleState: signalRuleStateOutOf(ruleState),
    stocks,
  };
  // A fallback round is not cached: the next read retries the
  // live fetch instead of pinning stored lights for 10 minutes.
  if (value.ok && fallbackCount === 0 && ruleState.loadError == null) {
    twSignalLightsCache.set(value, cacheKey);
  }
  return value;
}

// ---------------------------------------------------------------------------
// 支撐壓力與波動提醒 (support / resistance + volatility scan,
// added 2026-12-11) — scanSrVol (engine.ts) over the SAME watchlist
// Taiwan watchlist pool and the SAME Yahoo 1-year daily bars as
// the pattern scan (fetchTwYearBars + completedTwBars). Two fact
// families per stock: clustered swing-level breaks (levels from
// the bars before the latest session, no look-ahead) and the
// latest session's volatility facts against their published
// thresholds (SR_VOL_THRESHOLDS). Per-stock nearest support /
// resistance levels ride along in the same response — the 深入區
// page computes its own copy from its own bars (see
// loadFocusDetail), the watchlist section reads them here.
// Close-only series skip only the ATR fact. Results are cached
// 10 minutes; hits are stored in sr_vol_signals keyed by
// (basis_date, symbol, kind, signal_date) — the daily writer is
// updateSrVolScan on the 14:05 Asia/Taipei run, and the read path
// stores best-effort exactly like the pattern scan.
// ---------------------------------------------------------------------------

export const srLevelOut = z.object({
  price: z.number(),
  touches: z.number(),
  lastDate: z.string(),
  distancePct: z.number(),
});

// Stored institutional day tables (2026-12-23 入庫）: a finalized
// T86 / TPEx 3insti day is never refetched; a not-yet-published or
// holiday null rechecks briefly (20 min) near the publication
// boundary and is final-empty for older dates. Payloads prune
// after 40 days to bound DB growth.
async function fetchInstDayStored(
  market: "t86" | "tpex3insti",
  iso: string,
  fetcher: (iso: string) => Promise<InstDay | null>,
): Promise<InstDay | null> {
  const key = `inst-day:${market}:${iso}`;
  const row = await dlGet(key);
  if (dlIsFresh(row)) {
    const payload = dlParse<{ nets: Array<[string, InstNet]> | null }>(row);
    if (payload) {
      return payload.nets
        ? { date: iso, nets: new Map(payload.nets) }
        : null;
    }
  }
  const day = await fetcher(iso);
  const today = taipeiNowParts().today;
  const ttl =
    day != null
      ? iso < today
        ? null
        : 20 * 60 * 1000
      : iso >= prevWeekdayIso(today)
        ? 20 * 60 * 1000
        : null;
  await dlPut(
    key,
    "inst_day",
    { nets: day ? [...day.nets.entries()] : null },
    market === "t86" ? "證交所 T86" : "櫃買中心三大法人",
    iso,
    ttl,
  );
  const ctx = storeCtx();
  if (ctx) {
    try {
      const db = ctx.db<typeof schema>();
      await db.run(
        sql`DELETE FROM download_cache WHERE dataset = 'inst_day' AND data_date < ${isoAddDays(today, -40)}`,
      );
    } catch {
      // Prune is housekeeping only.
    }
  }
  return day;
}

export async function fetchT86Day(iso: string): Promise<InstDay | null> {
  return fetchInstDayStored("t86", iso, fetchT86DayUncached);
}

export async function fetchTpex3InstiDay(iso: string): Promise<InstDay | null> {
  return fetchInstDayStored("tpex3insti", iso, fetchTpex3InstiDayUncached);
}

export async function fetchMarginRows(latestIso: string): Promise<MarginRow[]> {
  const rows: MarginRow[] = [];
  try {
    const data = await loadMiMargnLatest();
    for (const r of data) {
      const prev = parseNum(r["融資前日餘額"]);
      const today = parseNum(r["融資今日餘額"]);
      const code = (r["股票代號"] ?? "").trim();
      if (!code || prev == null || today == null) continue;
      rows.push({
        code,
        name: (r["股票名稱"] ?? "").trim(),
        market: "listed",
        deltaLots: today - prev,
        todayLots: today,
      });
    }
  } catch {
    // listed margin unavailable; OTC may still come through
  }
  try {
    const { value: data } = await cachedDownload(
      `tpex-margin:${latestIso}`,
      "tpex_margin",
      "櫃買中心融資餘額",
      latestIso < taipeiNowParts().today ? null : 30 * 60 * 1000,
      async () =>
        (await fetchJson(TPEX_MARGIN_URL(rocSlashOf(latestIso)), 25000, {
          Referer: TPEX_MARGIN_REFERER,
        })) as { tables?: Array<{ data?: string[][] }> },
      () => latestIso,
    );
    for (const r of data.tables?.[0]?.data ?? []) {
      const prev = parseNum(r[2]);
      const today = parseNum(r[6]);
      const code = (r[0] ?? "").trim();
      if (!code || prev == null || today == null) continue;
      rows.push({
        code,
        name: (r[1] ?? "").trim(),
        market: "otc",
        deltaLots: today - prev,
        todayLots: today,
      });
    }
  } catch {
    // OTC margin unavailable
  }
  return rows;
}

export async function computeInstData(latestIso: string) {
  if (
    instCache.current &&
    instCache.current.key === latestIso &&
    Date.now() - instCache.current.at < 30 * 60 * 1000
  ) {
    return instCache.current.data;
  }
  const [listedDays, otcDays, marginRows] = await Promise.all([
    collectInstDays(latestIso, fetchT86Day),
    collectInstDays(latestIso, fetchTpex3InstiDay),
    fetchMarginRows(latestIso),
  ]);
  const all = [
    ...instStreakRows(listedDays, "listed"),
    ...instStreakRows(otcDays, "otc"),
  ];
  const marginUp = marginRows
    .filter((r) => r.deltaLots > 0)
    .sort((a, b) => b.deltaLots - a.deltaLots)
    .slice(0, 30);
  const data = {
    daysUsed: Math.max(listedDays.length, otcDays.length),
    all,
    marginUp,
    // Raw day maps, kept so the 今日法人買超金額排行 can reuse the
    // same fetched days instead of re-fetching them.
    listedDays,
    otcDays,
  };
  instCache.current = { key: latestIso, at: Date.now(), data };
  return data;
}

// Fetch one session's institutional reports and keep only the radar
// constituents, with that session's closes attached. Returns null
// when either market's report is unavailable (non-trading day, not
// yet published, or both sources down) so the caller can retry on
// a later run instead of storing an empty day as final.
async function fetchRadarDay(
  session: HistSession,
): Promise<RadarDayPayload | null> {
  // One retry each: the TPEx endpoint intermittently resets the
  // connection or answers an HTML error page (observed 2026-12-23).
  const withRetry = async (
    fetcher: (iso: string) => Promise<InstDay | null>,
  ): Promise<InstDay | null> => {
    const first = await fetcher(session.date).catch(() => null);
    if (first) return first;
    await sleepMs(1000);
    return fetcher(session.date).catch(() => null);
  };
  const [listed, otc] = await Promise.all([
    withRetry(fetchT86Day),
    withRetry(fetchTpex3InstiDay),
  ]);
  // Both markets must answer: storing a listed-only day as final
  // would silently drop every OTC constituent from that session.
  if (!listed || !otc) return null;
  const stocks: Record<string, RadarStockDay> = {};
  const collect = (day: InstDay | null, market: "listed" | "otc") => {
    if (!day) return;
    for (const [code, info] of day.nets) {
      if (!RADAR_MEMBER_CODES.has(code)) continue;
      const close = session[market].get(code)?.close ?? null;
      stocks[code] = [
        info.foreign,
        info.trust,
        info.dealer,
        close != null && close > 0 ? close : null,
        info.name,
        market,
      ];
    }
  };
  collect(listed, "listed");
  collect(otc, "otc");
  // A usable day must cover most constituents; a near-empty payload
  // is a truncated source response, not final data.
  if (Object.keys(stocks).length < RADAR_MEMBER_CODES.size * 0.7) {
    return null;
  }
  return { stocks };
}

// Ensure the last RADAR_SESSIONS sessions of institutional data are
// stored, downloading only the missing ones (batches of 4 sessions,
// both markets in parallel inside a session). Shared by the read
// action (self-heal / first backfill), the manual update button,
// the boards batch and the 16:10 cron. Concurrent callers join the
// same in-flight run.
export async function ensureRadarData(ctx: Ctx): Promise<{
  sessions: HistSession[];
  days: Map<string, RadarDayPayload>;
  fetched: number;
  message: string;
}> {
  if (radarInflight.current) return radarInflight.current;
  radarInflight.current = (async () => {
    try {
      // Refresh the whole-market snapshot first (local-reuse rules
      // make this a no-op when it is already current): the 16:10
      // cron must not inherit a stale tradeDate from a missed
      // closing batch and pin the radar a session behind.
      await doRefreshMarket(ctx).catch(() => null);
      const market = await loadMarket(ctx);
      if (!market) {
        return {
          sessions: [],
          days: new Map(),
          fetched: 0,
          message: "全市場收盤快照尚未建立（背景預熱尚未完成），請稍後再試。",
        };
      }
      // The whole-market OpenAPI snapshot can lag a session behind
      // (STOCK_DAY_ALL still on the prior date hours after the
      // close, observed 2026-12-23 22:51) while the dated
      // MI_INDEX day table already has today. After the close on a
      // weekday, let buildHistory try today directly; a holiday /
      // unpublished day simply yields no session and the window
      // ends at the prior session as before.
      const nowParts = taipeiNowParts();
      const latestCandidate =
        nowParts.dow >= 1 &&
        nowParts.dow <= 5 &&
        nowParts.minutes >= 13 * 60 + 35 &&
        nowParts.today > market.tradeDate
          ? nowParts.today
          : market.tradeDate;
      const allSessions = await buildHistory(latestCandidate, ctx);
      const sessions = allSessions.slice(-RADAR_SESSIONS);
      const days = await loadRadarDays(ctx);
      // Newest first, with a per-call time budget: the TPEx report
      // endpoint regularly takes 10-27s, so a cold 56-session
      // backfill cannot finish inside one action call. Partial
      // progress is stored session by session; the page, the
      // boards batch and the 16:10 cron keep calling until the
      // window is complete (daily updates only ever miss 1 day).
      const missing = sessions
        .filter((s) => !days.has(s.date))
        .sort((a, b) => b.date.localeCompare(a.date));
      let fetched = 0;
      const failed: string[] = [];
      const deadline = Date.now() + 75_000;
      for (let i = 0; i < missing.length; i += 6) {
        if (i > 0 && Date.now() > deadline) break;
        const batch = missing.slice(i, i + 6);
        const results = await Promise.all(
          batch.map(async (s) => {
            const payload = await fetchRadarDay(s).catch(() => null);
            return { session: s, payload };
          }),
        );
        for (const { session, payload } of results) {
          if (payload) {
            days.set(session.date, payload);
            fetched += 1;
            await saveRadarDay(ctx, session.date, payload);
          } else {
            failed.push(session.date);
          }
        }
        if (i + 6 < missing.length) await sleepMs(300);
      }
      // Prune stored days that fell out of the working window.
      const oldest = sessions[0]?.date;
      if (oldest) {
        try {
          const db = ctx.db<typeof schema>();
          await db
            .delete(schema.instRadarDays)
            .where(lt(schema.instRadarDays.date, oldest));
        } catch {
          // Housekeeping only.
        }
        for (const date of [...days.keys()]) {
          if (date < oldest) days.delete(date);
        }
      }
      const covered = sessions.filter((s) => days.has(s.date)).length;
      const remaining = sessions.length - covered;
      const message =
        remaining > 0
          ? `已存 ${covered}/${sessions.length} 個交易日；尚缺 ${remaining} 日（回填分段進行中${failed.length > 0 ? `，${failed.length} 日報表暫時抓不到` : ""}），會自動接續。`
          : `已存 ${covered} 個交易日三大法人資料。`;
      return { sessions, days, fetched, message };
    } finally {
      radarInflight.current = null;
    }
  })();
  return radarInflight.current;
}

export async function updateInstRadar(
  ctx: Ctx,
): Promise<z.infer<typeof instRadarUpdateResponse>> {
  const { sessions, days, fetched, message } = await ensureRadarData(ctx);
  const covered = sessions.filter((s) => days.has(s.date));
  return {
    ok: covered.length >= 26,
    message,
    storedSessions: covered.length,
    targetSessions: sessions.length,
    fetchedSessions: fetched,
    latestDate: covered[covered.length - 1]?.date ?? "",
  };
}

export async function computeYearBoards(ctx: Ctx): Promise<YearBoards> {
  const market = await loadMarket(ctx);
  if (!market) {
    return {
      ok: false,
      message: "全市場收盤快照尚未建立（背景預熱尚未完成），請稍後再試。",
      tradeDate: "",
      coverage: 0,
      highs: [],
      lows: [],
    };
  }
  const latestIso = market.tradeDate;
  if (
    yearCache.current &&
    yearCache.current.key === latestIso &&
    Date.now() - yearCache.current.at < 6 * 60 * 60 * 1000
  ) {
    return yearCache.current.data;
  }
  // Candidates are picked from the FULL listed market (the 66-session
  // history's latest session): top 15 by trade value, top 15 gainers,
  // top 15 losers — not just the snapshot's top-10 lists. The page
  // states this coverage explicitly; it is not an all-stock scan
  // (per-stock 12-month fetches are the bottleneck).
  const candidates = new Map<string, { name: string; close: number }>();
  try {
    const sessions = await buildHistory(latestIso, ctx);
    const aligned = alignSeries(sessions);
    const latestIdx = sessions.length - 1;
    type Cand = { code: string; name: string; close: number; changePct: number; value: number };
    const all: Cand[] = [];
    for (const s of aligned.values()) {
      if (s.market !== "listed") continue;
      const pt = s.pts[latestIdx];
      if (!pt) continue;
      all.push({
        code: s.code,
        name: s.name,
        close: pt.close,
        changePct: pt.changePct,
        value: pt.value,
      });
    }
    const picks: Cand[] = [
      ...all.slice().sort((a, b) => b.value - a.value).slice(0, 15),
      ...all.slice().sort((a, b) => b.changePct - a.changePct).slice(0, 15),
      ...all.slice().sort((a, b) => a.changePct - b.changePct).slice(0, 15),
    ];
    for (const m of picks) {
      if (!candidates.has(m.code)) {
        candidates.set(m.code, { name: m.name, close: m.close });
      }
    }
  } catch {
    // History unavailable: fall back to the snapshot's top lists.
  }
  if (candidates.size === 0) {
    for (const m of [
      ...market.listed.valueTop,
      ...market.listed.up,
      ...market.listed.down,
    ]) {
      if (!candidates.has(m.code)) {
        candidates.set(m.code, { name: m.name, close: m.close });
      }
    }
  }
  const codes = [...candidates.keys()].slice(0, 45);
  const months: string[] = [];
  {
    const d = new Date(`${latestIso}T00:00:00`);
    for (let i = 0; i < 12; i++) {
      months.push(
        `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}`,
      );
      d.setMonth(d.getMonth() - 1);
    }
  }
  // Stored-first (2026-12-23 入庫）: complete past months serve
  // from twse_daily_bars and are never refetched; only missing /
  // incomplete months and a stale current month download, and
  // every fetched month is stored for the next run.
  const bars = new Map<string, Array<{ date: string; high: number; low: number }>>();
  const pushBar = (code: string, date: string, high: number | null, low: number | null) => {
    if (high == null || low == null) return;
    const list = bars.get(code) ?? [];
    list.push({ date, high, low });
    bars.set(code, list);
  };
  const stats = await loadStockDayMonthStats(ctx, codes).catch(
    () => new Map<string, StockDayMonthStat>(),
  );
  const currentMonth = months[0] ?? "";
  const tasks: Array<{ code: string; month: string }> = [];
  for (const code of codes) {
    for (const month of months) {
      const stat = stats.get(`${code}:${month}`);
      const complete =
        month === currentMonth
          ? stat != null && Date.now() - stat.fetchedMs < 6 * 60 * 60 * 1000
          : stockDayMonthIsComplete(stat, month, {
              requireFetchedAfterMonthEnd: true,
            });
      if (!complete) tasks.push({ code, month });
    }
  }
  // Stored bars for every candidate in the window.
  try {
    const oldestMonth = months[months.length - 1] ?? "";
    const fromIso = `${oldestMonth.slice(0, 4)}-${oldestMonth.slice(4, 6)}-01`;
    const db = ctx.db<typeof schema>();
    const rows = await db
      .select()
      .from(schema.twseDailyBars)
      .where(
        and(
          inArray(schema.twseDailyBars.code, codes),
          gte(schema.twseDailyBars.date, fromIso),
        ),
      );
    for (const r of rows) pushBar(r.code, r.date, r.high, r.low);
  } catch {
    // Store unreadable: fetched months below still serve.
  }
  const fetchedKeys = new Set<string>();
  for (let i = 0; i < tasks.length; i += 30) {
    const chunk = tasks.slice(i, i + 30);
    await Promise.all(
      chunk.map(async (t) => {
        const res = await fetchStockDayMonth(t.code, t.month, {
          ctx,
          retries: 0,
          timeoutMs: 12000,
        }).catch(() => null);
        if (!res?.ok) return;
        for (const b of res.bars) {
          const key = `${t.code}:${b.date}`;
          if (fetchedKeys.has(key)) continue;
          fetchedKeys.add(key);
          // Stored copy may already carry this date (incomplete
          // month refetch) — dedupe by date below via Map rebuild.
          pushBar(t.code, b.date, b.high, b.low);
        }
      }),
    );
  }
  for (const [code, list] of bars) {
    const byDate = new Map(list.map((b) => [b.date, b]));
    bars.set(code, [...byDate.values()]);
  }
  const highs: z.infer<typeof yearRowOut>[] = [];
  const lows: z.infer<typeof yearRowOut>[] = [];
  for (const code of codes) {
    const cand = candidates.get(code);
    const list = (bars.get(code) ?? []).filter((b) => b.date < latestIso);
    if (!cand || list.length < 100) continue;
    const yearHigh = Math.max(...list.map((b) => b.high));
    const yearLow = Math.min(...list.map((b) => b.low));
    const row = {
      code,
      name: cand.name,
      close: cand.close,
      yearHigh,
      yearLow,
      sessions: list.length,
    };
    if (cand.close >= yearHigh) highs.push(row);
    if (cand.close <= yearLow) lows.push(row);
  }
  highs.sort(
    (a, b) => b.close / (b.yearHigh ?? 1) - a.close / (a.yearHigh ?? 1),
  );
  lows.sort((a, b) => a.close / (a.yearLow ?? 1) - b.close / (b.yearLow ?? 1));
  const result: YearBoards = {
    ok: true,
    message: "一年新高／新低已比對",
    tradeDate: latestIso,
    coverage: codes.length,
    highs: highs.slice(0, 12),
    lows: lows.slice(0, 12),
  };
  yearCache.current = { key: latestIso, at: Date.now(), data: result };
  return result;
}

export async function computeBeginnerLists(ctx: Ctx): Promise<BeginnerLists> {
  const market = await loadMarket(ctx);
  if (!market) {
    return {
      ok: false,
      message: "全市場收盤快照尚未建立（背景預熱尚未完成），請稍後再試。",
      tradeDate: "",
      longEtfs: [],
      shortPicks: [],
    };
  }
  const latestIso = market.tradeDate;
  const sessions = await buildHistory(latestIso, ctx);
  const aligned = alignSeries(sessions);
  const etfBasics = await fetchEtfBasics().catch(() => null);
  const latestIdx = sessions.length - 1;

  const longEtfs: BeginnerLists["longEtfs"] = [];
  for (const s of aligned.values()) {
    if (s.market !== "listed" || !s.code.startsWith("00")) continue;
    const atPt = s.pts[latestIdx];
    if (!atPt) continue;
    const pts = s.pts.filter((p): p is HistStock => p != null);
    if (pts.length < 40) continue;
    const last20 = pts.slice(-20);
    const avgValue = last20.reduce((sum, p) => sum + p.value, 0) / last20.length;
    const backIdx = Math.max(0, pts.length - 61);
    const base = pts[backIdx];
    if (!base || base.close <= 0) continue;
    let peak = pts[0]?.close ?? 0;
    let maxDd = 0;
    for (const p of pts) {
      if (p.close > peak) peak = p.close;
      if (peak > 0) maxDd = Math.min(maxDd, ((p.close - peak) / peak) * 100);
    }
    longEtfs.push({
      code: s.code,
      name: s.name,
      close: atPt.close,
      changePct: atPt.changePct,
      avgValueYi: Math.round((avgValue / 1e8) * 100) / 100,
      scaleYi: (() => {
        const units = etfBasics?.map.get(s.code);
        return units != null
          ? Math.round(((units * atPt.close) / 1e8) * 100) / 100
          : null;
      })(),
      retPct: Math.round(((atPt.close / base.close) - 1) * 10000) / 100,
      retSessions: pts.length - 1 - backIdx,
      maxDrawdownPct: Math.round(maxDd * 100) / 100,
    });
  }
  longEtfs.sort((a, b) => b.avgValueYi - a.avgValueYi);

  const inst = await computeInstData(latestIso);
  const shortPicks: BeginnerLists["shortPicks"] = [];
  for (const row of inst.all) {
    if (row.streakBuy < 3) continue;
    const s = aligned.get(`${row.market}:${row.code}`);
    if (!s) continue;
    const atPt = s.pts[latestIdx];
    if (!atPt || atPt.close < 10) continue;
    const pts = s.pts.filter((p): p is HistStock => p != null);
    if (pts.length < 61) continue;
    const last20 = pts.slice(-20);
    const avgValue = last20.reduce((sum, p) => sum + p.value, 0) / last20.length;
    if (avgValue < 5e7) continue;
    const ma20 = last20.reduce((sum, p) => sum + p.close, 0) / 20;
    const ma60 = pts.slice(-60).reduce((sum, p) => sum + p.close, 0) / 60;
    if (!(atPt.close > ma20 && atPt.close > ma60)) continue;
    shortPicks.push({
      code: row.code,
      name: row.name,
      market: row.market,
      close: atPt.close,
      changePct: atPt.changePct,
      streak: row.streakBuy,
      avgValueYi: Math.round((avgValue / 1e8) * 100) / 100,
      ma20: Math.round(ma20 * 100) / 100,
      ma60: Math.round(ma60 * 100) / 100,
    });
  }
  shortPicks.sort((a, b) => b.streak - a.streak || b.avgValueYi - a.avgValueYi);

  const latest = sessions[latestIdx];
  return {
    ok: true,
    message: "新手名單已計算",
    tradeDate: latest?.date ?? latestIso,
    longEtfs: longEtfs.slice(0, 10),
    shortPicks: shortPicks.slice(0, 15),
  };
}

export const focusDetailResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  symbol: z.string(),
  name: z.string(),
  market: z.enum(["listed", "otc"]),
  isRealHolding: z.boolean(),
  quote: quoteOut.nullable(),
  bars: z.array(focusBarOut),
  // True when the historical bars carry real OHLC (listed stocks,
  // TWSE STOCK_DAY). The three OTC bond ETFs have no working public
  // per-stock OHLC endpoint, so their bars are closes only and the
  // page draws a close line instead of candles — stated on the page.
  ohlc: z.boolean(),
  historyNote: z.string(),
  indicators: z
    .object({
      asOf: z.string(),
      k: z.number(),
      d: z.number(),
      rsi: z.number(),
      dif: z.number(),
      dea: z.number(),
      hist: z.number(),
      ma5: z.number(),
      ma20: z.number(),
      ma60: z.number().nullable(),
      bbUpper: z.number(),
      bbLower: z.number(),
      pctB: z.number(),
      // Method-8 （布林帶均值回歸） cross state for this stock at the
      // latest close: "down" = crossed below the lower band
      // (oversold → 偏漲）, "up" = crossed above the upper band
      // (overbought → 偏跌）, "none" = no cross. Same 20-day / 2σ
      // rule as the bbands sim account and the method-8 index track.
      bbCross: z.enum(["down", "up", "none"]),
      votes: z.array(
        z.object({
          name: z.string(),
          value: z.string(),
          signal: z.enum(["up", "down", "flat"]),
        }),
      ),
    })
    .nullable(),
  inst: z
    .object({
      daysUsed: z.number(),
      rows: z.array(
        z.object({ date: z.string(), netLots: z.number().nullable() }),
      ),
      streakBuy: z.number(),
      streakSell: z.number(),
      totalNetLots: z.number(),
    })
    .nullable(),
  margin: z
    .object({
      date: z.string(),
      todayLots: z.number(),
      deltaLots: z.number(),
    })
    .nullable(),
  model: z
    .object({
      probability: z.number(),
      streakUp: z.number(),
      streakDown: z.number(),
      sessionsUsed: z.number(),
    })
    .nullable(),
  news: z.array(
    z.object({ date: z.string(), time: z.string(), subject: z.string() }),
  ),
  events: z.array(calendarEventOut),
  targetPrice: z.number().nullable(),
  // 支撐壓力 (added 2026-12-11): nearest clustered swing levels
  // from scanSrVol (engine.ts) over this stock's own bars — the
  // last 120 sessions' swing highs/lows clustered by price
  // (1.5% tolerance, >= 2 pivots = clustered level, nearest
  // single-touch cluster as fallback). Distances are signed %
  // vs the reference price: the live MIS quote when one exists,
  // otherwise the latest completed close (reference field says
  // which). Null when the history is too short to cluster.
  supportResistance: z
    .object({
      basisDate: z.string(),
      reference: z.number(),
      referenceLabel: z.string(),
      ohlc: z.boolean(),
      support: srLevelOut.nullable(),
      resistance: srLevelOut.nullable(),
    })
    .nullable(),
});

export type FocusDetail = z.infer<typeof focusDetailResponse>;

/** Fetch one STOCK_DAY month (yyyymm) with `retries` extra attempts
 *  (default 1, 400ms apart — the retry all three callers used, now
 *  also Phase A's), parse its bars, and store them when a ctx is
 *  given: store "full" insertChunked with every STOCK_DAY field
 *  (backfills), store "focus" via storeFetchedDailyBars' subset
 *  (the diagnostic path, best-effort as before), store "none" /
 *  no ctx parses only. A past month whose official reply is
 *  stat === "OK" with fewer than STOCK_DAY_MONTH_MIN_SESSIONS rows
 *  is marked confirmed-short so completeness checks stop
 *  refetching it; a failed/non-OK reply never marks, the current
 *  (still partial) month never marks, and neither does a reply
 *  whose rows do not all belong to the requested month. */
export async function fetchStockDayMonth(
  symbol: string,
  month: string,
  opts?: {
    ctx?: Ctx;
    retries?: number;
    timeoutMs?: number;
    /** Route through the 12-wide STOCK_DAY semaphore. Phase A
     *  passes false: it is sequential and paces itself with
     *  twseSleep(1200), exactly as before. */
    useSlot?: boolean;
    store?: "full" | "focus" | "none";
  },
): Promise<StockDayMonthResult> {
  const ctx = opts?.ctx;
  const retries = opts?.retries ?? 1;
  const timeoutMs = opts?.timeoutMs ?? 20000;
  const store = ctx ? (opts?.store ?? "full") : "none";
  let lastError: unknown = null;
  let statOkSeen = false;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const fetchMonth = () =>
        fetchJson(STOCK_DAY_URL(month, symbol), timeoutMs);
      const data = (await (opts?.useSlot === false
        ? fetchMonth()
        : withStockDaySlot(fetchMonth))) as {
        stat?: string;
        data?: string[][];
      };
      if (data.stat !== "OK" || !data.data) {
        if (attempt < retries) {
          await twseSleep(400);
          continue;
        }
        return {
          ok: false,
          statOk: false,
          errorKind: "stat",
          errorMessage: null,
          stat: data.stat ?? null,
          rawCount: data.data?.length ?? 0,
          bars: [],
          inserted: 0,
          confirmedShort: false,
        };
      }
      statOkSeen = true;
      const bars: FocusBar[] = [];
      const inserts: DailyBarInsert[] = [];
      let allRowsInMonth = true;
      for (const r of data.data) {
        const iso = r[0] ? rocSlashToIso(r[0]) : "";
        if (!iso.startsWith(`${month.slice(0, 4)}-${month.slice(4, 6)}-`)) {
          allRowsInMonth = false;
        }
        const close = parseNum(r[6]);
        if (!iso || close == null || close <= 0) continue;
        const shares = parseNum(r[1]);
        bars.push({
          date: iso,
          open: parseNum(r[3]),
          high: parseNum(r[4]),
          low: parseNum(r[5]),
          close,
          changePct: null,
          volumeLots: shares != null ? Math.round(shares / 1000) : null,
          volumeShares: shares,
        });
        inserts.push({
          date: iso,
          code: symbol,
          name: NAME_BY_SYMBOL.get(symbol) ?? symbol,
          volumeShares: shares,
          value: parseNum(r[2]),
          open: parseNum(r[3]),
          high: parseNum(r[4]),
          low: parseNum(r[5]),
          close,
          changePoints: parseNum((r[7] ?? "").trim()),
          trades: parseNum(r[8]),
          source: "STOCK_DAY",
        });
      }
      let inserted = 0;
      if (ctx && store === "full") {
        inserted = await insertChunked(ctx, schema.twseDailyBars, inserts);
      } else if (ctx && store === "focus" && bars.length > 0) {
        await storeFetchedDailyBars(ctx, symbol, bars);
      }
      // Confirmed-short marking: only a complete official reply
      // (stat OK, every row in the requested month) for a month
      // that has already ended, and only when the bars were
      // actually stored here — a parse-only fetch must not mark a
      // month complete while its bars live nowhere.
      let confirmedShort = false;
      const currentMonth = taipeiNowParts().today.slice(0, 7).replace("-", "");
      if (
        ctx &&
        store !== "none" &&
        data.data.length < STOCK_DAY_MONTH_MIN_SESSIONS &&
        month < currentMonth &&
        allRowsInMonth
      ) {
        try {
          const db = ctx.db<typeof schema>();
          await db
            .insert(schema.twseStockDayShortMonths)
            .values({
              code: symbol,
              yearMonth: month,
              rowCount: data.data.length,
              fetchedAt: new Date(),
            })
            .onConflictDoUpdate({
              target: [
                schema.twseStockDayShortMonths.code,
                schema.twseStockDayShortMonths.yearMonth,
              ],
              set: { rowCount: data.data.length, fetchedAt: new Date() },
            });
          confirmedShort = true;
        } catch {
          // Best-effort marker; the bars are stored regardless and
          // an unmarked short month simply refetches next time.
        }
      }
      return {
        ok: true,
        statOk: true,
        errorKind: null,
        errorMessage: null,
        stat: data.stat,
        rawCount: data.data.length,
        bars,
        inserted,
        confirmedShort,
      };
    } catch (err) {
      lastError = err;
      if (attempt < retries) {
        await twseSleep(400);
        continue;
      }
    }
  }
  return {
    ok: false,
    statOk: statOkSeen,
    errorKind: "thrown",
    errorMessage:
      lastError instanceof Error ? lastError.message : String(lastError),
    stat: null,
    rawCount: 0,
    bars: [],
    inserted: 0,
    confirmedShort: false,
  };
}

/** In-flight dedupe (added 2026-12-13, 燈號資料出不來修復）: the
 *  watchlist page fires the 燈號 / 型態掃描 / 支撐壓力 queries
 *  together and each used to start its own 33 × 14 STOCK_DAY
 *  month fetches on a cold cache — ~1,400 requests queueing on
 *  the 12-wide semaphore, slow enough to time the actions out
 *  and blank every 燈號/標注 cell. Concurrent callers for the
 *  same (symbol, latest session, window) now share one fetch,
 *  like fetchYearBars already did for Yahoo. A shared round may
 *  skip one caller's store-as-fetched side effect; the next
 *  unshared fetch stores as usual. */
export async function fetchListedFocusBars(
  symbol: string,
  latestIso: string,
  ctx?: Ctx,
  monthsBack = 14,
  storedMinLastDate?: string,
): Promise<FocusBar[]> {
  const key = `${symbol}:${latestIso}:${monthsBack}:${storedMinLastDate ?? ""}`;
  const inflight = focusBarsInflight.get(key);
  if (inflight) return inflight;
  const promise = fetchListedFocusBarsInner(
    symbol,
    latestIso,
    ctx,
    monthsBack,
    storedMinLastDate,
  )
    .finally(() => {
      focusBarsInflight.delete(key);
    });
  focusBarsInflight.set(key, promise);
  return promise;
}

async function fetchListedFocusBarsInner(
  symbol: string,
  latestIso: string,
  ctx?: Ctx,
  monthsBack = 14,
  storedMinLastDate?: string,
): Promise<FocusBar[]> {
  const key = `${symbol}:${latestIso}:${monthsBack}`;
  const hit = cacheGet(focusBarsCache, key);
  if (
    hit &&
    Date.now() - hit.at < 30 * 60 * 1000 &&
    // A caller with a freshness floor never takes a cached
    // series that ends before it (the focus path may cache a
    // one-session-lagging stored series after the close).
    (!storedMinLastDate ||
      (hit.bars[hit.bars.length - 1]?.date ?? "") >= storedMinLastDate)
  ) {
    return hit.bars;
  }
  // Offline-first (2026-12-12 user request): when the local
  // twse_daily_bars store already covers this code through the
  // latest completed session, serve it without touching TWSE.
  if (ctx && monthsBack <= 14) {
    const stored = await loadStoredDailyBars(
      ctx,
      symbol,
      latestIso,
      storedMinLastDate,
    );
    if (stored && stored.length > 0) {
      cacheSet(focusBarsCache, key, { at: Date.now(), bars: stored }, 500);
      return stored;
    }
  }
  const months: string[] = [];
  {
    const d = new Date(`${latestIso}T00:00:00`);
    for (let i = 0; i < monthsBack; i++) {
      months.push(
        `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}`,
      );
      d.setMonth(d.getMonth() - 1);
    }
  }
  const byDate = new Map<string, FocusBar>();
  // Long diagnostic window (42 months, added 2026-12-13): a cold
  // fetch is ~42 STOCK_DAY reports per listed stock (~1,200 for
  // the watchlist), so stored months are never refetched — the
  // same 已存不重抓 discipline as the history backfill. The rows
  // read back are the identical STOCK_DAY official bars (stored
  // by earlier fetches / the backfill), so the source is
  // unchanged; only missing months and the current month (for
  // freshness) go live, and each fetched month is stored as soon
  // as it lands, so an interrupted first run still makes
  // progress. A stored past month counts as complete only when
  // it holds >= STOCK_DAY_MONTH_MIN_SESSIONS sessions AND was
  // fetched after that month ended (a month stored mid-way, e.g.
  // by the focus page, is refetched once it becomes a past
  // month) — or when it is marked confirmed-short, the official
  // reply itself having proved it genuinely has fewer sessions
  // (fetchStockDayMonth / monthIsComplete, refactor item 21).
  let monthsToFetch = months;
  const storeAsFetched = ctx != null && monthsBack > 14;
  if (storeAsFetched && ctx) {
    try {
      const oldestMonth = months[months.length - 1] ?? "";
      const fromIso = `${oldestMonth.slice(0, 4)}-${oldestMonth.slice(4, 6)}-01`;
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.twseDailyBars)
        .where(
          and(
            eq(schema.twseDailyBars.code, symbol),
            gte(schema.twseDailyBars.date, fromIso),
          ),
        )
        .orderBy(asc(schema.twseDailyBars.date));
      const monthStats = new Map<string, StockDayMonthStat>();
      for (const r of rows) {
        byDate.set(r.date, {
          date: r.date,
          open: r.open,
          high: r.high,
          low: r.low,
          close: r.close,
          changePct: null,
          volumeLots:
            r.volumeShares != null ? Math.round(r.volumeShares / 1000) : null,
          volumeShares: r.volumeShares,
        });
        const ym = r.date.slice(0, 7).replace("-", "");
        const stat =
          monthStats.get(`${symbol}:${ym}`) ??
          { n: 0, fetchedMs: 0, confirmedShort: false };
        stat.n += 1;
        stat.fetchedMs = Math.max(stat.fetchedMs, r.fetchedAt.getTime());
        monthStats.set(`${symbol}:${ym}`, stat);
      }
      for (const key of await loadConfirmedShortMonths(ctx, [symbol])) {
        const stat =
          monthStats.get(key) ?? { n: 0, fetchedMs: 0, confirmedShort: false };
        stat.confirmedShort = true;
        monthStats.set(key, stat);
      }
      const currentMonth = months[0] ?? "";
      monthsToFetch = [];
      for (const month of months) {
        if (
          month === currentMonth ||
          !(await monthIsComplete(ctx, symbol, month, {
            requireFetchedAfterMonthEnd: true,
            stats: monthStats,
          }))
        ) {
          monthsToFetch.push(month);
        }
      }
    } catch {
      // Store unreadable: fall back to fetching every month live.
      byDate.clear();
      monthsToFetch = months;
    }
  }
  await Promise.all(
    monthsToFetch.map(async (month) => {
      // One retry per month (inside fetchStockDayMonth): a
      // whole-watchlist burst can drop individual months to TWSE
      // throttling, and a silently shortened series would distort
      // MA60/dd60 inputs. A month that still fails just shortens
      // the series, as before.
      const result = await fetchStockDayMonth(symbol, month, {
        ctx,
        retries: 1,
        timeoutMs: 15000,
        useSlot: true,
        store: storeAsFetched ? "focus" : "none",
      });
      for (const bar of result.bars) byDate.set(bar.date, bar);
    }),
  );
  const bars = [...byDate.values()].sort((a, b) =>
    a.date.localeCompare(b.date),
  );
  // Never cache an empty result: a transient TWSE outage would
  // otherwise pin "no bars" for 30 minutes (and block the Yahoo
  // fallback verdict in fetchTwYearBars from recovering).
  if (bars.length > 0) {
    cacheSet(focusBarsCache, key, { at: Date.now(), bars }, 500);
  }
  // Keep what was fetched: the store grows toward full offline
  // coverage and stored sessions are never refetched by backfill.
  if (ctx && !storeAsFetched && bars.length > 0) {
    void storeFetchedDailyBars(ctx, symbol, bars);
  }
  return bars;
}

export async function focusInstDays(
  market: "listed" | "otc",
  latestIso: string,
): Promise<InstDay[]> {
  const key = `${market}:${latestIso}`;
  const hit = cacheGet(focusInstCache, key);
  if (hit && Date.now() - hit.at < 30 * 60 * 1000) return hit.days;
  const days = await collectInstDays(
    latestIso,
    market === "listed" ? fetchT86Day : fetchTpex3InstiDay,
  );
  cacheSet(focusInstCache, key, { at: Date.now(), days }, 16);
  return days;
}

async function focusMarginRows(latestIso: string): Promise<MarginRow[]> {
  const hit = cacheGet(focusMarginCache, latestIso);
  if (hit && Date.now() - hit.at < 30 * 60 * 1000) return hit.rows;
  const rows = await fetchMarginRows(latestIso);
  cacheSet(focusMarginCache, latestIso, { at: Date.now(), rows }, 8);
  return rows;
}

export async function loadFocusDetail(
  ctx: Ctx,
  symbol: string,
): Promise<FocusDetail> {
  const name = NAME_BY_SYMBOL.get(symbol) ?? symbol;
  const market: "listed" | "otc" = OTC_SYMBOLS.has(symbol)
    ? "otc"
    : "listed";
  const db = ctx.db<typeof schema>();
  // The opening quote / market reads must never take the whole page
  // down: if either throws (e.g. the quote store is briefly
  // unavailable under heavy load), degrade to no live quote and let
  // the rest of the assembly run — with no bars and no quote the
  // result is the ok=false "暫時無法取得" payload, which the page
  // renders as a message card instead of a blank result area.
  let quote: z.infer<typeof quoteOut> | null = null;
  try {
    const quotes = await latestQuoteBySymbol(ctx);
    quote = quotes.get(symbol) ?? null;
  } catch {
    quote = null;
  }
  let marketSnap: MarketPayload | null = null;
  try {
    marketSnap = await loadMarket(ctx);
  } catch {
    marketSnap = null;
  }
  const latestIso =
    marketSnap?.tradeDate || quote?.tradeDate || taipeiNowParts().today;

  const targetRows = await db
    .select()
    .from(schema.focusTargets)
    .where(eq(schema.focusTargets.symbol, symbol))
    .limit(1);
  const targetPrice = targetRows[0]?.targetPrice ?? null;

  const base: FocusDetail = {
    ok: false,
    message: "",
    symbol,
    name,
    market,
    isRealHolding: HOLDING_SYMBOLS.has(symbol),
    quote,
    bars: [],
    ohlc: market === "listed",
    historyNote: "",
    indicators: null,
    inst: null,
    margin: null,
    model: null,
    news: [],
    events: [],
    targetPrice,
    supportResistance: null,
  };

  // --- Bars ------------------------------------------------------------
  let bars: FocusBar[] = [];
  let sessions: HistSession[] = [];
  try {
    sessions = await buildHistory(latestIso, ctx);
  } catch {
    sessions = [];
  }
  if (market === "listed") {
    try {
      bars = await fetchListedFocusBars(symbol, latestIso, ctx);
    } catch {
      bars = [];
    }
    base.historyNote =
      "上市個股逐日 OHLC 與成交量：證交所 STOCK_DAY 月報（近 14 個月）";
  }
  if (bars.length === 0 && sessions.length > 0) {
    // OTC (or listed fallback): closes from the full-market daily
    // history — no public per-stock OHLC endpoint for TPEx stocks.
    const aligned = alignSeries(sessions);
    const entry = aligned.get(`${market}:${symbol}`);
    if (entry) {
      entry.pts.forEach((pt, i) => {
        const s = sessions[i];
        if (!pt || !s) return;
        bars.push({
          date: s.date,
          open: null,
          high: null,
          low: null,
          close: pt.close,
          changePct: pt.changePct,
          volumeLots: null,
        });
      });
    }
    base.ohlc = false;
    base.historyNote =
      market === "otc"
        ? "櫃買個股無公開逐日 OHLC 來源，收盤走勢取自櫃買中心每日收盤行情（近 66 個交易日）"
        : "逐日 OHLC 暫時無法取得，改以證交所每日收盤行情的收盤序列顯示";
  }
  // Append today's live bar from the MIS quote when it is newer than
  // the last completed bar.
  const lastBar = bars[bars.length - 1];
  if (
    quote &&
    quote.latest != null &&
    quote.tradeDate &&
    (!lastBar || lastBar.date < quote.tradeDate)
  ) {
    bars.push({
      date: quote.tradeDate,
      open: quote.open,
      high: quote.high,
      low: quote.low,
      close: quote.latest,
      changePct: quote.changePct,
      volumeLots: null,
    });
  }
  // Fill changePct from consecutive closes where missing.
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const prev = bars[i - 1];
    if (!b) continue;
    if (b.changePct == null && prev && prev.close > 0) {
      b.changePct = round2(((b.close - prev.close) / prev.close) * 100);
    }
  }

  // MA overlays + indicators from the bar closes.
  const closes = bars.map((b) => b.close);
  const ma5Arr = smaArray(closes, 5);
  const ma10Arr = smaArray(closes, 10);
  const ma20Arr = smaArray(closes, 20);
  const ma60Arr = smaArray(closes, 60);
  const { sets: barSets } =
    bars.length > 0
      ? computeIndicatorSeries(closes)
      : { sets: [] as Array<IndicatorSet | null> };
  const r3n = (v: number | null | undefined) =>
    v != null && Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null;
  base.bars = bars.map((b, i) => {
    const s = barSets[i] ?? null;
    return {
      ...b,
      ma5: ma5Arr[i] != null ? round2(ma5Arr[i] as number) : null,
      ma10: ma10Arr[i] != null ? round2(ma10Arr[i] as number) : null,
      ma20: ma20Arr[i] != null ? round2(ma20Arr[i] as number) : null,
      ma60: ma60Arr[i] != null ? round2(ma60Arr[i] as number) : null,
      k: s ? round2(s.k) : null,
      d: s ? round2(s.d) : null,
      rsi: s ? round2(s.rsi) : null,
      dif: s ? r3n(s.dif) : null,
      dea: s ? r3n(s.dea) : null,
      hist: s ? r3n(s.hist) : null,
    };
  });

  if (bars.length > 0) {
    const sets = barSets;
    for (let i = sets.length - 1; i >= 0; i--) {
      const set = sets[i];
      const bar = bars[i];
      if (!set || !bar) continue;
      let sd = 0;
      let sdN = 0;
      for (let j = Math.max(0, i - 19); j <= i; j++) {
        const close = closes[j];
        if (close == null) continue;
        const dev = close - set.mid;
        sd += dev * dev;
        sdN += 1;
      }
      sd = Math.sqrt(sd / Math.max(1, sdN));
      const r3 = (n: number) => Math.round(n * 1000) / 1000;
      // Method-8 cross state: previous close vs previous bands.
      let bbCross: "down" | "up" | "none" = "none";
      const prevSet = i > 0 ? sets[i - 1] : undefined;
      const prevClose = i > 0 ? closes[i - 1] : undefined;
      if (prevSet && prevClose != null) {
        let psd = 0;
        let psdN = 0;
        for (let j = Math.max(0, i - 20); j <= i - 1; j++) {
          const close = closes[j];
          if (close == null) continue;
          const dev = close - prevSet.mid;
          psd += dev * dev;
          psdN += 1;
        }
        psd = Math.sqrt(psd / Math.max(1, psdN));
        const pUp = prevSet.mid + 2 * psd;
        const pLo = prevSet.mid - 2 * psd;
        const cUp = set.mid + 2 * sd;
        const cLo = set.mid - 2 * sd;
        if (prevClose >= pLo && bar.close < cLo) bbCross = "down";
        else if (prevClose <= pUp && bar.close > cUp) bbCross = "up";
      }
      base.indicators = {
        asOf: bar.date,
        k: round2(set.k),
        d: round2(set.d),
        rsi: round2(set.rsi),
        dif: r3(set.dif),
        dea: r3(set.dea),
        hist: r3(set.hist),
        ma5: round2(set.ma5),
        ma20: round2(set.ma20),
        ma60: ma60Arr[i] != null ? round2(ma60Arr[i] as number) : null,
        bbUpper: round2(set.mid + 2 * sd),
        bbLower: round2(set.mid - 2 * sd),
        pctB: round2(set.pctB),
        bbCross,
        votes: techVotes(set),
      };
      break;
    }
  }

  // --- Support / resistance (scanSrVol over this stock's bars) --------
  // Levels rest on COMPLETED bars only: when the live MIS bar for
  // today was appended above it is excluded from the clustering
  // (its date is the quote's trade date and it is the last bar);
  // the live quote itself is the distance reference when present.
  try {
    const lastBarDate = bars[bars.length - 1]?.date ?? null;
    const liveAppended =
      quote != null &&
      quote.latest != null &&
      quote.tradeDate !== "" &&
      lastBarDate === quote.tradeDate &&
      bars.length > 1 &&
      // The appended bar is the only bar carrying the quote date
      // beyond the completed history: completed bars end earlier.
      (bars[bars.length - 2]?.date ?? "") < quote.tradeDate &&
      tradeTimeMinutes(quote.tradeTime) < 13 * 60 + 30;
    const completedBars = liveAppended ? bars.slice(0, -1) : bars;
    if (completedBars.length >= SR_VOL_THRESHOLDS.minBars) {
      const sr = scanSrVol(
        barsFromRows(
          completedBars.map((b) => ({
            date: b.date,
            open: b.open ?? b.close,
            high: b.high ?? b.close,
            low: b.low ?? b.close,
            close: b.close,
            volume: b.volumeShares ?? null,
          })),
        ),
        quote?.latest ?? undefined,
      );
      if (sr.basisDate != null && sr.close != null) {
        const useLive =
          quote?.latest != null && Number.isFinite(quote.latest) && quote.latest > 0;
        base.supportResistance = {
          basisDate: sr.basisDate,
          reference: useLive ? (quote?.latest as number) : sr.close,
          referenceLabel: useLive ? "即時價" : "最新收盤",
          ohlc: sr.hasOhlc,
          support: sr.support,
          resistance: sr.resistance,
        };
      }
    }
  } catch {
    base.supportResistance = null;
  }

  // --- Institutional + margin ------------------------------------------
  try {
    const days = await focusInstDays(market, latestIso);
    if (days.length > 0) {
      const rows = days.map((d) => {
        const e = d.nets.get(symbol);
        return {
          date: d.date,
          netLots: e ? Math.round(e.net / 1000) : null,
        };
      });
      let streakBuy = 0;
      for (const r of rows) {
        if (r.netLots == null || r.netLots <= 0) break;
        streakBuy += 1;
      }
      let streakSell = 0;
      for (const r of rows) {
        if (r.netLots == null || r.netLots >= 0) break;
        streakSell += 1;
      }
      base.inst = {
        daysUsed: days.length,
        rows,
        streakBuy,
        streakSell,
        totalNetLots: rows.reduce((s, r) => s + (r.netLots ?? 0), 0),
      };
    }
  } catch {
    base.inst = null;
  }
  try {
    const rows = await focusMarginRows(latestIso);
    const row = rows.find((r) => r.code === symbol);
    if (row) {
      base.margin = {
        date: latestIso,
        todayLots: row.todayLots,
        deltaLots: row.deltaLots,
      };
    }
  } catch {
    base.margin = null;
  }

  // --- Per-stock model probability (same disclosed model as 排行） ----
  if (sessions.length >= 30) {
    const aligned = alignSeries(sessions);
    const entry = aligned.get(`${market}:${symbol}`);
    if (entry) {
      const pts = entry.pts.filter((p): p is HistStock => p != null);
      if (pts.length >= 21) {
        const st = streakOf(pts);
        base.model = {
          probability: stockProbability(pts),
          streakUp: st.up,
          streakDown: st.down,
          sessionsUsed: sessions.length,
        };
      }
    }
  }

  // --- News (stored MOPS major announcements for this stock) -------
  try {
    const rows = await loadMopsAnnouncements([symbol], { limit: 8 });
    base.news = rows.map((r) => ({
      date: r.date,
      time: r.time,
      subject: r.subject,
    }));
  } catch {
    base.news = [];
  }

  // --- Calendar events for this stock -----------------------------------
  try {
    const cal = await loadCalendar(ctx);
    base.events = cal.events.filter((e) => e.symbol === symbol);
  } catch {
    base.events = [];
  }

  base.ok = bars.length > 0 || quote != null;
  base.message = base.ok
    ? "深入區資料已更新"
    : "深入區資料暫時無法取得，請稍後重新整理。";
  return base;
}

export async function computeSectorRotation(ctx: Ctx): Promise<SectorRotation> {
  const empty: SectorRotation = {
    ok: false,
    message: "",
    tradeDate: "",
    taiex: { chg1d: null, chg5d: null, chg20d: null },
    counts: { strong: 0, turningUp: 0, turningDown: 0, weak: 0 },
    sectors: [],
    sessionsUsed: 0,
    instDaysUsed: 0,
    flow: {
      latestDate: "",
      foreignYi: null,
      trustYi: null,
      dealerYi: null,
      totalYi: null,
      foreign5dYi: null,
      trust5dYi: null,
      dealer5dYi: null,
      total5dYi: null,
    },
  };
  const market = await loadMarket(ctx);
  if (!market) {
    return {
      ...empty,
      message: "全市場收盤快照尚未建立（背景預熱尚未完成），請稍後再試。",
    };
  }
  if (
    sectorCache.current &&
    sectorCache.current.key === market.tradeDate &&
    // An empty-sectors result is never a valid cache hit: it means
    // the computation ran against a snapshot whose sector list was
    // missing, and serving it blanks the 類股強弱 card for 30 min.
    sectorCache.current.data.sectors.length > 0 &&
    Date.now() - sectorCache.current.at < 30 * 60 * 1000
  ) {
    return sectorCache.current.data;
  }
  if (sectorInflight.current) return sectorInflight.current;
  sectorInflight.current = (async (): Promise<SectorRotation> => {
    try {
      const sessions = await buildHistory(market.tradeDate, ctx);
      if (sessions.length < 6) {
        return {
          ...empty,
          tradeDate: market.tradeDate,
          message: "全市場歷史資料不足，板塊輪動暫時無法計算。",
          sessionsUsed: sessions.length,
        };
      }
      const [industry, listedInstDays, otcInstDays] = await Promise.all([
        fetchIndustryMap(),
        focusInstDays("listed", market.tradeDate),
        focusInstDays("otc", market.tradeDate),
      ]);
      const n = sessions.length;
      const lastSession = sessions[n - 1];

      // TAIEX reference returns from the official closes.
      const taiexSeries = sessions.map((s) =>
        s.taiexClose > 0 ? s.taiexClose : null,
      );
      const taiex = {
        chg1d: pctBack(taiexSeries, 1),
        chg5d: pctBack(taiexSeries, 5),
        chg20d: pctBack(taiexSeries, 20),
      };

      // Sector names: the snapshot's 37 類股 (canonical list), in the
      // snapshot's own order as a fallback ordering. When the
      // snapshot's sector list is empty (its MI_INDEX fetch failed
      // while the stock tables succeeded), fall back to the sector
      // names the history sessions themselves carry — the same 37
      // names, since every return below is computed from those
      // closes anyway (2026-12-13: an empty list produced an
      // ok:true payload with zero sectors).
      const names =
        market.sectors.length > 0
          ? market.sectors.map((s) => s.name)
          : [...(lastSession?.sectorCloses.keys() ?? [])];
      if (names.length === 0) {
        return {
          ...empty,
          tradeDate: market.tradeDate,
          message: "類股指數資料尚待更新，板塊輪動暫時無法計算。",
          sessionsUsed: n,
        };
      }

      // Per-sector constituent volume by session index + latest
      // session leader / laggard candidates.
      const volBySector = new Map<string, number[]>();
      const latestPool = new Map<
        string,
        Array<{ code: string; name: string; changePct: number; value: number }>
      >();
      sessions.forEach((s, i) => {
        for (const mkt of ["listed", "otc"] as const) {
          for (const [code, st] of s[mkt]) {
            const targets = sectorsOf(industry.get(`${mkt}:${code}`));
            if (targets.length === 0) continue;
            for (const sec of targets) {
              let arr = volBySector.get(sec);
              if (!arr) {
                arr = new Array<number>(n).fill(0);
                volBySector.set(sec, arr);
              }
              arr[i] = (arr[i] ?? 0) + st.volume;
              if (i === n - 1) {
                let pool = latestPool.get(sec);
                if (!pool) {
                  pool = [];
                  latestPool.set(sec, pool);
                }
                pool.push({
                  code,
                  name: st.name,
                  changePct: st.changePct,
                  value: st.value,
                });
              }
            }
          }
        }
      });

      // Per-sector institutional nets (shares), keyed by session
      // date — the listed and OTC day lists are fetched separately
      // and could misalign by index if one source drops a day.
      const instBySector = new Map<string, Map<string, number>>();
      const addInst = (days: InstDay[], mkt: "listed" | "otc") => {
        for (const day of days) {
          for (const [code, info] of day.nets) {
            const targets = sectorsOf(industry.get(`${mkt}:${code}`));
            for (const sec of targets) {
              let byDate = instBySector.get(sec);
              if (!byDate) {
                byDate = new Map<string, number>();
                instBySector.set(sec, byDate);
              }
              byDate.set(day.date, (byDate.get(day.date) ?? 0) + info.net);
            }
          }
        }
      };
      addInst(listedInstDays, "listed");
      addInst(otcInstDays, "otc");
      const instDates = [
        ...new Set([
          ...listedInstDays.map((d) => d.date),
          ...otcInstDays.map((d) => d.date),
        ]),
      ].sort((a, b) => b.localeCompare(a));
      const instDaysUsed = instDates.length;

      // --- 資金流向分布： three-party money flow -------------------
      // Amounts are estimated per stock as net shares × that
      // session's close from the full-market history, in NT$ 億.
      // Sector amounts aggregate over the same sector targets as
      // the share nets above; market totals aggregate over every
      // stock in the two institutional reports, independent of the
      // sector mapping. A stock-day whose close is missing from the
      // history is skipped here (its shares still count in the lots
      // columns above).
      type PartyAmt = { foreign: number; trust: number; dealer: number };
      const zeroAmt = (): PartyAmt => ({ foreign: 0, trust: 0, dealer: 0 });
      const closeOf = new Map<string, number>();
      for (const s of sessions) {
        for (const mkt of ["listed", "otc"] as const) {
          for (const [code, st] of s[mkt]) {
            if (st.close > 0) closeOf.set(`${s.date}|${mkt}:${code}`, st.close);
          }
        }
      }
      const flowBySector = new Map<string, Map<string, PartyAmt>>();
      const marketByKey = new Map<string, PartyAmt>();
      const addFlow = (days: InstDay[], mkt: "listed" | "otc") => {
        for (const day of days) {
          for (const [code, info] of day.nets) {
            const close = closeOf.get(`${day.date}|${mkt}:${code}`);
            if (close == null) continue;
            const f = (info.foreign * close) / 1e8;
            const t = (info.trust * close) / 1e8;
            const d = (info.dealer * close) / 1e8;
            const mk = `${mkt}|${day.date}`;
            let m = marketByKey.get(mk);
            if (!m) {
              m = zeroAmt();
              marketByKey.set(mk, m);
            }
            m.foreign += f;
            m.trust += t;
            m.dealer += d;
            for (const sec of sectorsOf(industry.get(`${mkt}:${code}`))) {
              let byDate = flowBySector.get(sec);
              if (!byDate) {
                byDate = new Map<string, PartyAmt>();
                flowBySector.set(sec, byDate);
              }
              let a = byDate.get(day.date);
              if (!a) {
                a = zeroAmt();
                byDate.set(day.date, a);
              }
              a.foreign += f;
              a.trust += t;
              a.dealer += d;
            }
          }
        }
      };
      addFlow(listedInstDays, "listed");
      addFlow(otcInstDays, "otc");
      // Whole-market totals: each market contributes its own latest
      // session and its own last-5-session window.
      const marketPick = (pick: (a: PartyAmt) => number) => {
        const latestParts: number[] = [];
        const cumParts: number[] = [];
        const per = (days: InstDay[], mkt: "listed" | "otc") => {
          const first = days[0];
          const l = first
            ? marketByKey.get(`${mkt}|${first.date}`)
            : undefined;
          if (l) latestParts.push(pick(l));
          for (const d of days.slice(0, 5)) {
            const a = marketByKey.get(`${mkt}|${d.date}`);
            if (a) cumParts.push(pick(a));
          }
        };
        per(listedInstDays, "listed");
        per(otcInstDays, "otc");
        const sum = (xs: number[]) => xs.reduce((s, v) => s + v, 0);
        return {
          latest: latestParts.length > 0 ? round2(sum(latestParts)) : null,
          cum: cumParts.length > 0 ? round2(sum(cumParts)) : null,
        };
      };
      const mForeign = marketPick((a) => a.foreign);
      const mTrust = marketPick((a) => a.trust);
      const mDealer = marketPick((a) => a.dealer);
      const mTotal = marketPick((a) => a.foreign + a.trust + a.dealer);
      const flow = {
        latestDate: instDates[0] ?? "",
        foreignYi: mForeign.latest,
        trustYi: mTrust.latest,
        dealerYi: mDealer.latest,
        totalYi: mTotal.latest,
        foreign5dYi: mForeign.cum,
        trust5dYi: mTrust.cum,
        dealer5dYi: mDealer.cum,
        total5dYi: mTotal.cum,
      };

      const catRank: Record<SectorRow["category"], number> = {
        strong: 0,
        turningUp: 1,
        turningDown: 2,
        weak: 3,
        unknown: 4,
      };
      const rows: SectorRow[] = names.map((name) => {
        const series = sessions.map((s) => s.sectorCloses.get(name) ?? null);
        const chg1d = pctBack(series, 1);
        const chg5d = pctBack(series, 5);
        const chg20d = pctBack(series, 20);
        const rs5 =
          chg5d != null && taiex.chg5d != null
            ? round2(chg5d - taiex.chg5d)
            : null;
        const rs20 =
          chg20d != null && taiex.chg20d != null
            ? round2(chg20d - taiex.chg20d)
            : null;
        const category: SectorRow["category"] =
          rs5 == null || rs20 == null
            ? "unknown"
            : rs20 >= 0 && rs5 >= 0
              ? "strong"
              : rs20 < 0 && rs5 >= 0
                ? "turningUp"
                : rs20 >= 0 && rs5 < 0
                  ? "turningDown"
                  : "weak";

        const vols = volBySector.get(name);
        let volumeChangePct: number | null = null;
        if (vols && n >= 6) {
          const latest = vols[n - 1] ?? 0;
          const prior = vols.slice(n - 6, n - 1);
          const avg =
            prior.length > 0
              ? prior.reduce((a, b) => a + b, 0) / prior.length
              : 0;
          if (avg > 0) volumeChangePct = round2((latest / avg - 1) * 100);
        }

        const inst = instBySector.get(name);
        const instLatestLots =
          inst && instDates.length > 0
            ? Math.round((inst.get(instDates[0] ?? "") ?? 0) / 1000)
            : null;
        const inst5dLots =
          inst && instDates.length > 0
            ? Math.round(
                instDates
                  .slice(0, 5)
                  .reduce((sum, d) => sum + (inst.get(d) ?? 0), 0) / 1000,
              )
            : null;

        const flowMap = flowBySector.get(name);
        const fLatest =
          flowMap && instDates.length > 0
            ? flowMap.get(instDates[0] ?? "")
            : undefined;
        const f5 = (pick: (a: PartyAmt) => number): number | null =>
          flowMap
            ? round2(
                instDates.slice(0, 5).reduce((s, d) => {
                  const a = flowMap.get(d);
                  return a ? s + pick(a) : s;
                }, 0),
              )
            : null;

        const pool = latestPool.get(name) ?? [];
        const liquid = pool.filter((p) => p.value >= 5_000_000);
        const pick = liquid.length > 0 ? liquid : pool;
        let leader: SectorRow["leader"] = null;
        let laggard: SectorRow["laggard"] = null;
        if (pick.length > 0) {
          const byPct = [...pick].sort((a, b) => b.changePct - a.changePct);
          const top = byPct[0];
          const bot = byPct[byPct.length - 1];
          if (top)
            leader = { code: top.code, name: top.name, changePct: top.changePct };
          if (bot)
            laggard = {
              code: bot.code,
              name: bot.name,
              changePct: bot.changePct,
            };
        }

        const topConstituents = [...pool]
          .sort((a, b) => b.value - a.value)
          .slice(0, 8)
          .map((p) => ({
            code: p.code,
            name: p.name,
            changePct: p.changePct,
            valueYi: round2(p.value / 1e8),
          }));

        return {
          name,
          close: lastSession?.sectorCloses.get(name) ?? null,
          chg1d,
          chg5d,
          chg20d,
          rs5,
          rs20,
          category,
          volumeChangePct,
          instLatestLots,
          inst5dLots,
          composite: name in COMPOSITE_SECTORS,
          foreignLatestYi: fLatest ? round2(fLatest.foreign) : null,
          trustLatestYi: fLatest ? round2(fLatest.trust) : null,
          dealerLatestYi: fLatest ? round2(fLatest.dealer) : null,
          totalLatestYi: fLatest
            ? round2(fLatest.foreign + fLatest.trust + fLatest.dealer)
            : null,
          foreign5dYi: f5((a) => a.foreign),
          trust5dYi: f5((a) => a.trust),
          dealer5dYi: f5((a) => a.dealer),
          total5dYi: f5((a) => a.foreign + a.trust + a.dealer),
          leader,
          laggard,
          stockCount: pool.length,
          topConstituents,
        };
      });
      rows.sort(
        (a, b) =>
          catRank[a.category] - catRank[b.category] ||
          (b.rs20 ?? -999) - (a.rs20 ?? -999),
      );
      const counts = {
        strong: rows.filter((r) => r.category === "strong").length,
        turningUp: rows.filter((r) => r.category === "turningUp").length,
        turningDown: rows.filter((r) => r.category === "turningDown").length,
        weak: rows.filter((r) => r.category === "weak").length,
      };
      const data: SectorRotation = {
        ok: true,
        message: "板塊輪動已計算",
        tradeDate: market.tradeDate,
        taiex,
        counts,
        sectors: rows,
        sessionsUsed: n,
        instDaysUsed,
        flow,
      };
      sectorCache.current = { key: market.tradeDate, at: Date.now(), data };
      return data;
    } catch (err) {
      return {
        ...empty,
        tradeDate: market.tradeDate,
        message: `板塊輪動計算失敗：${err instanceof Error ? err.message : String(err)}`,
      };
    } finally {
      sectorInflight.current = null;
    }
  })();
  return sectorInflight.current;
}

async function fetchFactorListedBars(
  symbol: string,
  latestIso: string,
): Promise<FactorBar[]> {
  const ym = latestIso.slice(0, 7).replace("-", "");
  const key = `${symbol}:${ym}`;
  const hit = factorBarsCache.get(key);
  if (hit && Date.now() - hit.at < 30 * 60 * 1000) return hit.bars;
  const months: string[] = [];
  {
    const d = new Date(`${latestIso}T00:00:00`);
    for (let i = 0; i < 7; i++) {
      months.push(
        `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}`,
      );
      d.setMonth(d.getMonth() - 1);
    }
  }
  const byDate = new Map<string, FactorBar>();
  // Stored-first (2026-12-23 入庫）: complete past months serve
  // from twse_daily_bars; only missing/incomplete months and the
  // current month (when its stored copy is >30 min old) download,
  // through fetchStockDayMonth so fetched bars are stored.
  const ctx = storeCtx();
  const currentMonth = months[0] ?? "";
  let monthsToFetch = months;
  if (ctx) {
    try {
      const oldestMonth = months[months.length - 1] ?? "";
      const fromIso = `${oldestMonth.slice(0, 4)}-${oldestMonth.slice(4, 6)}-01`;
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.twseDailyBars)
        .where(
          and(
            eq(schema.twseDailyBars.code, symbol),
            gte(schema.twseDailyBars.date, fromIso),
          ),
        )
        .orderBy(asc(schema.twseDailyBars.date));
      for (const r of rows) {
        byDate.set(r.date, {
          date: r.date,
          open: r.open,
          high: r.high,
          low: r.low,
          close: r.close,
          volumeShares: r.volumeShares,
          value: r.value,
        });
      }
      const stats = await loadStockDayMonthStats(ctx, [symbol]);
      monthsToFetch = months.filter((month) => {
        const stat = stats.get(`${symbol}:${month}`);
        if (month === currentMonth) {
          return !(stat && Date.now() - stat.fetchedMs < 30 * 60 * 1000);
        }
        return !stockDayMonthIsComplete(stat, month, {
          requireFetchedAfterMonthEnd: true,
        });
      });
    } catch {
      monthsToFetch = months;
    }
  }
  const fetchMonth = async (month: string): Promise<boolean> => {
    const res = await fetchStockDayMonth(symbol, month, {
      ctx: ctx ?? undefined,
      retries: 0,
      timeoutMs: 15000,
    }).catch(() => null);
    if (!res?.ok) return false;
    for (const b of res.bars) {
      byDate.set(b.date, {
        date: b.date,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        volumeShares: b.volumeShares ?? null,
        value: byDate.get(b.date)?.value ?? null,
      });
    }
    return true;
  };
  const results = await Promise.all(monthsToFetch.map(fetchMonth));
  // One retry for any month that failed (TWSE drops months under
  // load; a missing month silently shortens the series and shifts
  // the 120-day base).
  const failed = monthsToFetch.filter((_, i) => !results[i]);
  if (failed.length > 0) {
    await Promise.all(failed.map(fetchMonth));
  }
  const bars = [...byDate.values()].sort((a, b) =>
    a.date.localeCompare(b.date),
  );
  // Only cache a substantially complete pull (~7 months ≈ 140
  // sessions); a short series stays uncached so the next open
  // retries the missing months instead of serving thin data.
  if (bars.length >= 120) {
    factorBarsCache.set(key, { at: Date.now(), bars });
  }
  return bars;
}

/** MOPS announcement sentiment for the watchlist stocks — the
 *  daily report's pipeline (t187ap04_L feed + one ctx.inference
 *  scoring pass, -100..+100) widened from the 16 holdings to all 21.
 *  "Recent" = the feed's announcements dated within 45 days before
 *  the latest session; at most the 3 newest per stock are scored and
 *  averaged. A stock with no recent announcement gets NO entry —
 *  sentiment unavailable, never a fabricated 0. */
async function scoreFactorSentiment(
  ctx: Ctx,
  asOf: string,
): Promise<{
  ok: boolean;
  bySymbol: Map<string, { score: number; count: number; latestDate: string }>;
}> {
  const bySymbol = new Map<
    string,
    { score: number; count: number; latestDate: string }
  >();
  const cutoff = isoAddDays(asOf, -45);
  // Stored announcements (feed syncs at most every 10 minutes and
  // accumulates locally, so the 45-day window is real history, not
  // just the feed's latest day). An empty store with the feed down
  // reports unavailable, never a fabricated neutral.
  const rows = await loadMopsAnnouncements([...NAME_BY_SYMBOL.keys()], {
    sinceDate: cutoff,
    limit: 500,
  });
  if (rows.length === 0) {
    const sync = await ensureMopsAnnouncements();
    if (!sync.ok) return { ok: false, bySymbol };
  }
  type Item = { symbol: string; date: string; subject: string };
  const perSymbol = new Map<string, Item[]>();
  for (const r of rows) {
    const code = r.code;
    const date = r.date;
    const subject = r.subject;
    if (!subject) continue;
    if (date > asOf || date < cutoff) continue;
    const list = perSymbol.get(code) ?? [];
    list.push({ symbol: code, date, subject });
    perSymbol.set(code, list);
  }
  const items: Item[] = [];
  for (const list of perSymbol.values()) {
    list.sort((a, b) => b.date.localeCompare(a.date));
    items.push(...list.slice(0, 3));
  }
  if (items.length === 0) return { ok: true, bySymbol };
  try {
    const prompt = `你是台股公告情緒分析師。請逐條評斷下列公開資訊觀測站重大訊息對該公司股價的情緒分數（-100 最負面到 +100 最正面，例行公告、無實質影響者給接近 0 的分數）。只能依公告主旨本身判斷，不得編造公告未提及的資訊，不得給買賣建議。index 對應下方編號。\n\n${items
      .map((it, i) => `${i}. [${it.symbol} ${NAME_BY_SYMBOL.get(it.symbol) ?? ""}] ${it.subject}（${it.date}）`)
      .join("\n")}`;
    const result = await ctx.inference.complete(prompt, {
      schema: factorSentimentSchema,
      timeout_secs: 30,
    });
    const sums = new Map<string, { sum: number; count: number; latest: string }>();
    for (const s of result.scores) {
      const it = items[s.index];
      if (!it) continue;
      const cur = sums.get(it.symbol) ?? { sum: 0, count: 0, latest: it.date };
      cur.sum += s.score;
      cur.count += 1;
      if (it.date > cur.latest) cur.latest = it.date;
      sums.set(it.symbol, cur);
    }
    for (const [symbol, v] of sums) {
      bySymbol.set(symbol, {
        score: Math.round((v.sum / v.count) * 10) / 10,
        count: v.count,
        latestDate: v.latest,
      });
    }
    return { ok: true, bySymbol };
  } catch {
    // AI unavailable: sentiment stays unavailable for every stock
    // this run — never a heuristic stand-in.
    return { ok: false, bySymbol: new Map() };
  }
}

export async function computeFactorBundle(ctx: Ctx): Promise<FactorBundle> {
  const quotes = await latestQuoteBySymbol(ctx);
  const marketSnap = await loadMarket(ctx);
  let latestIso = marketSnap?.tradeDate ?? "";
  for (const q of quotes.values()) {
    if (q.tradeDate && q.tradeDate > latestIso) latestIso = q.tradeDate;
  }
  if (!latestIso) latestIso = taipeiNowParts().today;

  if (
    factorCache.current &&
    factorCache.current.key === latestIso &&
    Date.now() - factorCache.current.at < 30 * 60 * 1000
  ) {
    return factorCache.current.data;
  }
  if (factorInflight.current) return factorInflight.current;
  factorInflight.current = (async (): Promise<FactorBundle> => {
    try {
      // All inputs load concurrently: TPEx daily tables for the 3
      // OTC bond ETFs (closes + volume + value only — TPEx publishes
      // no per-stock OHLC, so their ATR stays unavailable), TAIEX
      // closes (beta), BWIBBU (value), MOPS sentiment, and the 18
      // listed stocks' STOCK_DAY bars in parallel groups.
      const otcBarsPromise = (async (): Promise<Map<string, FactorBar[]>> => {
        const cached = factorOtcCache.get(latestIso);
        if (cached && Date.now() - cached.at < 30 * 60 * 1000) {
          return cached.bySymbol;
        }
        // Preferred source: the shared 66-session full-market
        // history (same TPEx daily tables, already parsed) when it
        // is warm or completes quickly. Its inflight promise keeps
        // warming in the background for later calls either way.
        const hist = await Promise.race([
          buildHistory(latestIso, ctx).catch(() => null),
          new Promise<null>((resolve) =>
            setTimeout(() => resolve(null), 20000),
          ),
        ]);
        if (hist && hist.length > 0) {
          const aligned = alignSeries(hist);
          const fromHist = new Map<string, FactorBar[]>();
          let complete = true;
          for (const s of WATCHLIST_STOCKS) {
            if (!OTC_SYMBOLS.has(s.symbol)) continue;
            const list: FactorBar[] = [];
            const entry = aligned.get(`otc:${s.symbol}`);
            if (entry) {
              entry.pts.forEach((pt, i) => {
                const sess = hist[i];
                if (!pt || !sess) return;
                list.push({
                  date: sess.date,
                  open: null,
                  high: null,
                  low: null,
                  close: pt.close,
                  volumeShares: pt.volume,
                  value: pt.value,
                });
              });
            }
            if (list.length < 40) complete = false;
            fromHist.set(s.symbol, list);
          }
          if (complete) {
            factorOtcCache.set(latestIso, {
              at: Date.now(),
              bySymbol: fromHist,
            });
            return fromHist;
          }
        }
        // Fallback: scan the TPEx daily tables directly, resuming
        // from the partial progress of earlier attempts (kept in
        // factorOtcPartial) so repeated opens converge on the full
        // 66 sessions even when the endpoint is slow.
        if (!factorOtcPartial.current || factorOtcPartial.current.key !== latestIso) {
          factorOtcPartial.current = { key: latestIso, byDate: new Map() };
          for (const s of WATCHLIST_STOCKS) {
            if (OTC_SYMBOLS.has(s.symbol)) {
              factorOtcPartial.current.byDate.set(s.symbol, new Map());
            }
          }
        }
        const partial = factorOtcPartial.current;
        const collectedDates = (): number => {
          const first = partial.byDate.values().next().value;
          return first ? first.size : 0;
        };
        const cursor = new Date(`${latestIso}T00:00:00`);
        const startedAt = Date.now();
        let scanned = 0;
        // Overall 45s budget: the TPEx web endpoint can hang until
        // its per-fetch timeout; a partial series (fewer sessions,
        // some factors honestly unavailable) beats a hung pipeline.
        while (
          collectedDates() < 66 &&
          scanned < 150 &&
          Date.now() - startedAt < 45000
        ) {
          const batch: string[] = [];
          while (batch.length < 8 && scanned < 150) {
            const iso = toIsoLocal(cursor);
            const dow = cursor.getDay();
            cursor.setDate(cursor.getDate() - 1);
            scanned += 1;
            if (dow === 0 || dow === 6) continue;
            batch.push(iso);
          }
          const results = await Promise.all(
            batch.map(async (iso) => {
              const otc = await fetchOtcDay(iso).catch(
                () => new Map<string, HistStock>(),
              );
              return { iso, otc };
            }),
          );
          for (const { iso, otc } of results) {
            for (const [symbol, byDateMap] of partial.byDate) {
              const pt = otc.get(symbol);
              if (!pt || byDateMap.has(iso)) continue;
              byDateMap.set(iso, {
                date: iso,
                open: null,
                high: null,
                low: null,
                close: pt.close,
                volumeShares: pt.volume,
                value: pt.value,
              });
            }
          }
        }
        const bySymbol = new Map<string, FactorBar[]>();
        for (const [symbol, byDateMap] of partial.byDate) {
          bySymbol.set(
            symbol,
            [...byDateMap.values()].sort((a, b) =>
              a.date.localeCompare(b.date),
            ),
          );
        }
        const minLen = Math.min(
          ...[...bySymbol.values()].map((l) => l.length),
          Number.POSITIVE_INFINITY,
        );
        if (minLen >= 40) {
          factorOtcCache.set(latestIso, { at: Date.now(), bySymbol });
          factorOtcPartial.current = null;
        }
        return bySymbol;
      })();
      const listedBarsPromise = (async (): Promise<Map<string, FactorBar[]>> => {
        const listed = WATCHLIST_STOCKS.filter(
          (s) => !OTC_SYMBOLS.has(s.symbol),
        );
        const bySymbol = new Map<string, FactorBar[]>();
        for (let i = 0; i < listed.length; i += 6) {
          const group = listed.slice(i, i + 6);
          await Promise.all(
            group.map(async (s) => {
              try {
                bySymbol.set(
                  s.symbol,
                  await fetchFactorListedBars(s.symbol, latestIso),
                );
              } catch {
                bySymbol.set(s.symbol, []);
              }
            }),
          );
        }
        return bySymbol;
      })();
      const idxHistoryPromise = (async (): Promise<IndexDay[]> => {
        // Shared market snapshot index history (no module-local
        // 30-minute copy).
        return (
          (await loadSharedMarketSnapshot().catch(() => null))
            ?.indexHistory ?? []
        );
      })();
      const [otcBars, listedBars, idxHistory, bwibbu, sentiment] =
        await Promise.all([
          otcBarsPromise,
          listedBarsPromise,
          idxHistoryPromise,
          fetchBwibbu(),
          scoreFactorSentiment(ctx, latestIso),
        ]);
      const indexCloses = new Map(idxHistory.map((d) => [d.date, d.close]));
      try {
        await ensureCorporateActions(ctx);
      } catch {
        // actions table unavailable: bars stay raw (no worse than
        // the focus page's series)
      }

      const rows: RawFactorRow[] = [];
      for (const stock of WATCHLIST_STOCKS) {
        const symbol = stock.symbol;
        const market: "listed" | "otc" = OTC_SYMBOLS.has(symbol)
          ? "otc"
          : "listed";
        let bars: FactorBar[] =
          market === "listed"
            ? (listedBars.get(symbol) ?? [])
            : (otcBars.get(symbol) ?? []);
        // Append today's live bar from the MIS quote when newer than
        // the last completed bar — the same assembly as the focus
        // page, so RSI / MACD agree with it bar for bar.
        const quote = quotes.get(symbol) ?? null;
        const lastBar = bars[bars.length - 1];
        if (
          quote &&
          quote.latest != null &&
          quote.tradeDate &&
          (!lastBar || lastBar.date < quote.tradeDate)
        ) {
          bars.push({
            date: quote.tradeDate,
            open: quote.open,
            high: quote.high,
            low: quote.low,
            close: quote.latest,
            volumeShares: null,
            value: null,
          });
        }
        // Split adjustment via the trading-rules layer's own
        // corporate-actions table and adjuster (split-only: cash
        // dividends are real price moves for factor purposes, but an
        // unadjusted split would fabricate a −80% "return", e.g.
        // 00662's 1-for-5 split on 2026-11-17). Pre-split volumes
        // scale by the same ratio so liquidity averages stay
        // continuous.
        try {
          const actions = await getCorporateActions(ctx, symbol);
          const splits = actions.filter(
            (a) => a.kind === "split" && a.ratio != null && a.ratio > 0,
          );
          if (splits.length > 0 && bars.length > 0) {
            const asRows: BarRow[] = bars.map((b) => ({
              date: b.date,
              open: b.open ?? b.close,
              high: b.high ?? b.close,
              low: b.low ?? b.close,
              close: b.close,
            }));
            const adjusted = adjustRowsForActions(asRows, actions, false);
            bars = bars.map((b, i) => {
              const a = adjusted[i];
              if (!a) return b;
              let splitFactor = 1;
              for (const s of splits) {
                if (b.date < s.actionDate) splitFactor *= s.ratio ?? 1;
              }
              return {
                ...b,
                open: b.open != null ? a.open : null,
                high: b.high != null ? a.high : null,
                low: b.low != null ? a.low : null,
                close: a.close,
                volumeShares:
                  b.volumeShares != null
                    ? b.volumeShares * splitFactor
                    : null,
              };
            });
          }
        } catch {
          // no corporate actions recorded: raw series
        }
        const closes = bars.map((b) => b.close);
        const n = closes.length;
        const last = n - 1;
        const close = n > 0 ? (closes[last] ?? null) : null;
        const dataDate = n > 0 ? (bars[last]?.date ?? "") : "";
        const ret = (k: number): number | null => {
          if (last - k < 0 || close == null) return null;
          const base = closes[last - k] ?? 0;
          return base > 0 ? round2((close / base - 1) * 100) : null;
        };

        const atr = atr14Of(bars);
        const hv = hv20Of(closes);
        const ma20Arr = smaArray(closes, 20);
        const ma60Arr = smaArray(closes, 60);
        const ma20 = last >= 0 ? (ma20Arr[last] ?? null) : null;
        const ma60 = last >= 0 ? (ma60Arr[last] ?? null) : null;
        let rsi14: number | null = null;
        let macdDif: number | null = null;
        let macdDea: number | null = null;
        let macdHist: number | null = null;
        if (n > 0) {
          const { sets } = computeIndicatorSeries(closes);
          for (let i = sets.length - 1; i >= 0; i--) {
            const set = sets[i];
            if (!set) continue;
            rsi14 = round2(set.rsi);
            macdDif = Math.round(set.dif * 1000) / 1000;
            macdDea = Math.round(set.dea * 1000) / 1000;
            macdHist = Math.round(set.hist * 1000) / 1000;
            break;
          }
        }

        // Liquidity: last 20 bars that carry a volume figure.
        const volBars = bars.filter((b) => b.volumeShares != null).slice(-20);
        let avgVolLots20: number | null = null;
        let avgValueYi20: number | null = null;
        if (volBars.length >= 20) {
          const totalShares = volBars.reduce(
            (s, b) => s + (b.volumeShares ?? 0),
            0,
          );
          avgVolLots20 = Math.round(totalShares / volBars.length / 1000);
          const totalValue = volBars.reduce(
            (s, b) => s + (b.value ?? b.close * (b.volumeShares ?? 0)),
            0,
          );
          avgValueYi20 = round2(totalValue / volBars.length / 1e8);
        }

        // Beta vs TAIEX over date-aligned daily returns (last 120
        // pairs, at least 40 required).
        let beta: number | null = null;
        {
          const pairs: Array<{ s: number; m: number }> = [];
          for (let i = 1; i < n; i++) {
            const b = bars[i];
            const prev = bars[i - 1];
            if (!b || !prev) continue;
            const mCur = indexCloses.get(b.date);
            const mPrev = indexCloses.get(prev.date);
            if (mCur == null || mPrev == null || mPrev <= 0 || prev.close <= 0)
              continue;
            pairs.push({
              s: b.close / prev.close - 1,
              m: mCur / mPrev - 1,
            });
          }
          const use = pairs.slice(-120);
          if (use.length >= 40) {
            const ms = use.reduce((s, p) => s + p.s, 0) / use.length;
            const mm = use.reduce((s, p) => s + p.m, 0) / use.length;
            let cov = 0;
            let varM = 0;
            for (const p of use) {
              cov += (p.s - ms) * (p.m - mm);
              varM += (p.m - mm) * (p.m - mm);
            }
            if (varM > 0) beta = Math.round((cov / varM) * 100) / 100;
          }
        }

        // Max drawdown over the whole fetched window, computed by
        // the engine's own drawdown analysis on the close series.
        let maxDrawdownPct: number | null = null;
        if (n >= 2 && close != null) {
          const dd = computeDrawdowns({
            dates: bars.map((b) => b.date),
            equity: Float64Array.from(closes),
            initCash: closes[0] ?? close,
          });
          maxDrawdownPct = round2(dd.maxDrawdownPct);
        }

        // Dividend family: calendar ex-dividend records with amounts
        // only, payments dated on/before the latest session.
        let divYield: number | null = null;
        let divPayouts1y: number | null = null;
        let divAmount1y: number | null = null;
        let divCv: number | null = null;
        try {
          const div = await loadDividendRecords(ctx, symbol);
          const past = div.records.filter((r) => r.date <= latestIso);
          if (past.length > 0 && close != null && close > 0) {
            const since1y = isoAddDays(latestIso, -365);
            const in1y = past.filter((r) => r.date > since1y);
            const amount1y = in1y.reduce((s, r) => s + r.amountPerShare, 0);
            divAmount1y = round2(amount1y);
            divPayouts1y = in1y.length;
            divYield = round2((amount1y / close) * 100);
            const since3y = isoAddDays(latestIso, -1095);
            const amounts3y = past
              .filter((r) => r.date > since3y)
              .map((r) => r.amountPerShare);
            if (amounts3y.length >= 2) {
              const mean =
                amounts3y.reduce((s, v) => s + v, 0) / amounts3y.length;
              if (mean > 0) {
                const sd = Math.sqrt(
                  amounts3y.reduce((s, v) => s + (v - mean) * (v - mean), 0) /
                    amounts3y.length,
                );
                divCv = Math.round((sd / mean) * 1000) / 1000;
              }
            }
          }
        } catch {
          // no usable dividend records: family stays unavailable
        }

        const bw = bwibbu.byCode.get(symbol) ?? null;
        const sent = sentiment.bySymbol.get(symbol) ?? null;

        rows.push({
          symbol,
          name: stock.name,
          market,
          isRealHolding: HOLDING_SYMBOLS.has(symbol),
          dataDate,
          close,
          sessions: n,
          mom20: ret(20),
          mom60: ret(60),
          mom120: ret(120),
          atr14: atr != null ? round2(atr) : null,
          atrPct:
            atr != null && close != null && close > 0
              ? round2((atr / close) * 100)
              : null,
          hv20: hv != null ? round2(hv) : null,
          avgVolLots20,
          avgValueYi20,
          rsi14,
          macdDif,
          macdDea,
          macdHist,
          ma20: ma20 != null ? round2(ma20) : null,
          ma60: ma60 != null ? round2(ma60) : null,
          vsMa20Pct:
            ma20 != null && close != null && ma20 > 0
              ? round2((close / ma20 - 1) * 100)
              : null,
          vsMa60Pct:
            ma60 != null && close != null && ma60 > 0
              ? round2((close / ma60 - 1) * 100)
              : null,
          beta,
          maxDrawdownPct,
          divYield,
          divPayouts1y,
          divAmount1y,
          divCv,
          pe: bw?.pe ?? null,
          pb: bw?.pb ?? null,
          bwYield: bw?.yield ?? null,
          peForScore: bw?.pe != null && bw.pe > 0 ? bw.pe : null,
          pbForScore: bw?.pb != null && bw.pb > 0 ? bw.pb : null,
          sentimentScore: sent?.score ?? null,
          sentimentCount: sent?.count ?? 0,
          sentimentLatestDate: sent?.latestDate ?? null,
        });
      }

      const bundle: FactorBundle = {
        asOfDate: latestIso,
        bwibbuDate: bwibbu.date,
        sentimentOk: sentiment.ok,
        rows,
      };
      // A bundle whose OTC series came out degraded (the TPEx scan
      // hit its time budget) is returned but NOT cached, so the next
      // open retries instead of serving thin data for 30 minutes.
      const otcMin = Math.min(
        ...rows
          .filter((r) => r.market === "otc")
          .map((r) => r.sessions),
        Number.POSITIVE_INFINITY,
      );
      if (otcMin >= 40) {
        factorCache.current = { key: latestIso, at: Date.now(), data: bundle };
      }
      return bundle;
    } finally {
      factorInflight.current = null;
    }
  })();
  return factorInflight.current;
}

export async function fetchHoldingsNewsItems(): Promise<HoldingsNewsItem[]> {
  // Stored MOPS announcements (see ensureMopsAnnouncements); the
  // caller slices to the newest 10 for the report.
  const rows = await loadMopsAnnouncements([...HOLDING_SYMBOLS], {
    limit: 60,
  });
  return rows.map((r) => ({
    date: r.date,
    time: r.time,
    code: r.code,
    name: r.name,
    subject: r.subject,
  }));
}

// One TAIFEX daily-report fetch -> the front-month leg of a contract
// (highest day-session volume, spread months excluded): day last /
// settlement and the 盤後 (night) last vs the PREVIOUS trading
// day's settlement (the 盤後 row's own Change / % pairing — the
// same-report day settlement is a different session's base and
// mispaired the change until the 2026-12-16 fix). For TX the
// night leg additionally prefers the live quote via the shared
// resolution layer (Yahoo Taiwan WTX& primary since 2026-12-22,
// TAIFEX MIS backup), so a morning/evening read gets the newest
// night session instead of the report's lagging row; a stale TX
// night (newer session exists, no live source has it) reports
// nightLast/nightPct null rather than an old quote. CDF has no
// verified live-quote mapping here and stays report-based with
// the corrected pairing.
export async function fetchTaifexFutures(): Promise<{
  tx: FuturesLeg | null;
  tsmc: FuturesLeg | null;
}> {
  // 日報/AI view of the one shared market snapshot — the same TX/CDF
  // legs 作戰室/方法1/開盤前預估 read. A stale night keeps its value
  // with nightStale + the reason (display parity with 作戰室）;
  // scoring consumers gate on nightUsable.
  const market = await loadSharedMarketSnapshot();
  const leg = (shared: SharedFuturesLeg): FuturesLeg | null => {
    if (!shared.day && !shared.night) return null;
    const night = shared.night;
    return {
      month: night?.month || shared.month,
      dayLast: shared.day?.last ?? null,
      // 對照結算： the settlement the night change pairs against
      // (previous trading day's day settlement) when a night leg
      // exists, else the report day settlement.
      daySettle:
        shared.contract === "TX"
          ? (night?.base ?? shared.day?.settle ?? shared.day?.last ?? null)
          : (shared.day?.settle ?? shared.day?.last ?? null),
      nightLast: night?.last ?? null,
      nightPct:
        night?.changePct != null ? round2(night.changePct) : null,
      nightSource: night?.source ?? null,
      nightLabel: night?.label ?? null,
      nightQuoteTime: night?.quoteTime ?? null,
      nightNote: shared.nightNote,
      nightStale: night?.stale ?? false,
      nightUsable: shared.nightUsable,
      nightEndDate: night?.endDate ?? null,
      snapshotAt: market.snapshotAt,
    };
  };
  return { tx: leg(market.tx), tsmc: leg(market.tsmc) };
}

export function dirText(direction: string): string {
  return direction === "up"
    ? "偏漲"
    : direction === "down"
      ? "偏跌"
      : direction === "flat"
        ? "持平"
        : "—";
}

// ---------------------------------------------------------------------------
// 策略回測 (strategy backtest, phase 1 of the vectorbt-style research
// engine) — runStrategyBacktest runs one strategy template over one
// symbol through the core engine in server/src/engine.ts: indicator
// factory columns -> entry/exit boolean columns -> portfolio
// simulation from signals -> performance stats vs the buy-and-hold
// benchmark. Read-only: it writes no rows and touches no existing
// track (mantra simulation, the five prediction methods, the paper
// ledger, daily records, schedules all untouched).
//
// Data (the site's existing, verified pipelines only):
//   - 加權指數 (symbol "t00"): TWSE 發行量加權股價指數歷史資料
//     (MI_5MINS_HIST monthly OHLC tables, 1999-01-05 -> now, the
//     same source the mantra backtest uses). Months are cached in
//     the index_history table — past months are immutable and never
//     refetched; only the current month refreshes — fetched in
//     WAF-safe batches of 8 with a gentle retry pass, exactly like
//     fetchIndexOhlcHistory, and stored per batch so a long first
//     fill resumes instead of restarting.
//   - Listed watchlist stocks: TWSE STOCK_DAY monthly reports —
//     the backfilled twse_daily_bars store (2023-01-01 -> now;
//     0050 back to 2017-01, see backfillRebalanceHistory) supplies
//     the requested window plus 400 days of warmup, and the focus
//     page's fetchListedFocusBars (~14 months, offline-first)
//     overlays the tail for freshness. (Until 2026-12-14 only the
//     recent window loaded, so long-period listed/basket runs
//     silently converged to ~15 months.)
//   - The three OTC bond ETFs: TPEx daily quote tables DO carry
//     open/high/low (fields 4-6, verified 2026-11-30 against the
//     115/11/27 payload), so real OHLC bars are assembled per session
//     over the same ~66-session window buildHistory covers.
//     00679B additionally has Yahoo Finance daily bars backfilled
//     into twse_daily_bars from its 2017-01-17 listing
//     (backfillRebalanceHistory, 2026-12-14) merged under the TPEx
//     recent overlay, so the 再平衡 basket (0050 60% / 00679B 40%)
//     genuinely spans 近 1 / 3 / 5 年； 近 10 / 20 年 still converge
//     because 00679B only listed in 2017.
// Signals are computed on closes (with pre-window warmup bars) and
// executed at the next session's open; the run window starts flat.
// ---------------------------------------------------------------------------

export const STRATEGY_LABELS: Record<StrategyId, string> = {
  ma_cross: "雙均線交叉",
  rsi: "RSI 超買超賣",
  macd: "MACD 趨勢",
  bbands: methodNames.bbands,
  buyhold: "買進持有",
  dca: "定期定額",
  momentum: "動能",
  mean_rev: "均值回歸",
  rotation: "ETF 輪動",
  rebalance: "再平衡",
  dividend: "股息再投入",
  gp_model: methodNames.gp + "（交易版）",
};

export const STRATEGY_PARAM_LABELS: Record<
  StrategyId,
  Array<{ key: keyof StrategyParams; label: string }>
> = {
  ma_cross: [
    { key: "fastPeriod", label: "快速均線期間（SMA・日）" },
    { key: "slowPeriod", label: "慢速均線期間（SMA・日）" },
  ],
  rsi: [
    { key: "rsiPeriod", label: "RSI 期間（日）" },
    { key: "rsiEntry", label: "進場門檻（RSI 下穿）" },
    { key: "rsiExit", label: "出場門檻（RSI 上穿）" },
  ],
  macd: [
    { key: "macdFast", label: "快線期間（EMA・日）" },
    { key: "macdSlow", label: "慢線期間（EMA・日）" },
    { key: "macdSignal", label: "訊號線期間（EMA・日）" },
  ],
  bbands: [
    { key: "bbPeriod", label: "布林帶期間（SMA・日）" },
    { key: "bbMult", label: "標準差倍數（σ）" },
  ],
  buyhold: [],
  dca: [{ key: "dcaAmount", label: "每次買進金額（元）" }],
  momentum: [{ key: "momentumPeriod", label: "動能回看期間（日）" }],
  mean_rev: [
    { key: "mrPeriod", label: "均線期間（SMA・日）" },
    { key: "mrThreshold", label: "進場偏離門檻（%）" },
  ],
  rotation: [{ key: "rotationPeriod", label: "輪動回看期間（日）" }],
  rebalance: [],
  dividend: [],
  gp_model: [
    { key: "gpEntry", label: "進場門檻（上漲機率 ≥ %）" },
    { key: "gpExit", label: "出場門檻（上漲機率 ≤ %）" },
  ],
};

/** One TPEx whole-market day table, stored (2026-12-23 入庫）:
 *  bars for every OTC watchlist symbol land in twse_daily_bars
 *  (source TPEX_DAY) and a per-date marker records the table was
 *  fetched — final for past dates (holidays included), 30-minute
 *  recheck for today. Returns the parsed rows, or null when the
 *  table is already stored / unavailable. */
async function ensureTpexDayTable(
  iso: string,
): Promise<Array<Record<string, string>> | null> {
  const marker = await dlGet(`tpex-day:${iso}`);
  if (dlIsFresh(marker)) return null;
  const data = (await fetchJson(TPEX_DAY_URL(rocSlashOf(iso)), 25000, {
    Referer: TPEX_DAY_REFERER,
  })) as { tables?: Array<{ data?: string[][] }> };
  const rawRows = data.tables?.[0]?.data ?? [];
  const ctx = storeCtx();
  if (ctx && rawRows.length > 0) {
    const inserts: DailyBarInsert[] = [];
    for (const r of rawRows) {
      const code = (r[0] ?? "").trim();
      if (!OTC_SYMBOLS.has(code)) continue;
      const close = parseNum(r[2]);
      if (close == null || close <= 0) continue;
      inserts.push({
        date: iso,
        code,
        name: (r[1] ?? "").trim() || (NAME_BY_SYMBOL.get(code) ?? code),
        open: parseNum(r[4]),
        high: parseNum(r[5]),
        low: parseNum(r[6]),
        close,
        changePoints: parseNum(r[3]),
        volumeShares: parseNum(r[8]),
        value: null,
        trades: null,
        source: "TPEX_DAY",
      });
    }
    if (inserts.length > 0) {
      await insertChunked(ctx, schema.twseDailyBars, inserts).catch(
        () => 0,
      );
    }
  }
  await dlPut(
    `tpex-day:${iso}`,
    "tpex_day",
    { rows: rawRows.length },
    "櫃買中心每日收盤行情",
    iso,
    iso < taipeiNowParts().today ? null : 30 * 60 * 1000,
  );
  return rawRows.map((r) => ({
    code: (r[0] ?? "").trim(),
    close: r[2] ?? "",
    open: r[4] ?? "",
    high: r[5] ?? "",
    low: r[6] ?? "",
    volumeShares: r[8] ?? "",
  }));
}

async function loadStoredOtcBars(
  symbol: string,
  latestIso: string,
): Promise<Map<string, FocusBar>> {
  const byDate = new Map<string, FocusBar>();
  const ctx = storeCtx();
  if (!ctx) return byDate;
  try {
    const db = ctx.db<typeof schema>();
    const rows = await db
      .select()
      .from(schema.twseDailyBars)
      .where(
        and(
          eq(schema.twseDailyBars.code, symbol),
          lte(schema.twseDailyBars.date, latestIso),
          gte(schema.twseDailyBars.date, isoAddDays(latestIso, -220)),
        ),
      )
      .orderBy(desc(schema.twseDailyBars.date))
      .limit(90);
    for (const r of rows) {
      byDate.set(r.date, {
        date: r.date,
        open: r.open,
        high: r.high,
        low: r.low,
        close: r.close,
        changePct: null,
        volumeLots: null,
        volumeShares: r.volumeShares,
      });
    }
  } catch {
    // Store unreadable: the scan below fetches as before.
  }
  return byDate;
}

export async function fetchOtcStrategyBars(
  symbol: string,
  latestIso: string,
): Promise<FocusBar[]> {
  const key = `${symbol}:${latestIso.slice(0, 7)}`;
  const hit = otcStrategyBarsCache.get(key);
  if (hit && Date.now() - hit.at < 30 * 60 * 1000) return hit.bars;
  // Stored bars first; walk back downloading only dates with no
  // stored bar and no final day-table marker (2026-12-23 入庫）.
  const byDate = await loadStoredOtcBars(symbol, latestIso);
  const cursor = new Date(`${latestIso}T00:00:00`);
  let scanned = 0;
  while (byDate.size < 66 && scanned < 150) {
    const batch: string[] = [];
    while (batch.length < 6 && scanned < 150) {
      const iso = toIsoLocal(cursor);
      const dow = cursor.getDay();
      cursor.setDate(cursor.getDate() - 1);
      scanned += 1;
      if (dow === 0 || dow === 6) continue;
      if (byDate.has(iso)) continue;
      batch.push(iso);
    }
    if (batch.length === 0) break;
    await Promise.all(
      batch.map(async (iso) => {
        try {
          const rows = await ensureTpexDayTable(iso);
          if (!rows) {
            // Already stored (or final-empty): re-read this date.
            const stored = await loadStoredOtcBars(symbol, iso);
            const bar = stored.get(iso);
            if (bar) byDate.set(iso, bar);
            return;
          }
          const row = rows.find((r) => r.code === symbol);
          if (!row) return;
          const close = parseNum(row.close);
          if (close == null || close <= 0) return;
          byDate.set(iso, {
            date: iso,
            open: parseNum(row.open),
            high: parseNum(row.high),
            low: parseNum(row.low),
            close,
            changePct: null,
            volumeLots: null,
            volumeShares: parseNum(row.volumeShares),
          });
        } catch {
          // one missing session just shortens the series
        }
      }),
    );
  }
  const bars = [...byDate.values()]
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-66);
  otcStrategyBarsCache.set(key, { at: Date.now(), bars });
  return bars;
}

export async function loadStrategyBars(
  ctx: Ctx,
  symbol: string,
  fromIso: string,
  toIso: string,
  adjustMode: "full" | "splitOnly" | "none" = "full",
): Promise<StrategyBarsResult> {
  const finish = async (
    result: StrategyBarsResult,
  ): Promise<StrategyBarsResult> => {
    if (result.isIndex || adjustMode === "none") return result;
    const actions = await getCorporateActions(ctx, symbol);
    // Only actions already effective inside the data span restate
    // prices: the calendar also carries FUTURE ex-dividend forecasts
    // (e.g. 2330's 2026-12-10), and shifting every earlier price for
    // a dividend that has not gone ex yet would misstate the traded
    // prices. Future actions still appear in the action list.
    const lastDate = result.rows[result.rows.length - 1]?.date ?? "";
    const effective = actions.filter((a) => a.actionDate <= lastDate);
    if (effective.length === 0) return result;
    return {
      ...result,
      rows: adjustRowsForActions(
        result.rows,
        effective,
        adjustMode === "full",
      ),
    };
  };
  if (symbol === "t00") {
    // 400 extra days of warmup so a 250-period slow MA is already
    // defined when the run window opens.
    const days = await fetchIndexOhlcWindow(ctx, isoAddDays(fromIso, -400), toIso);
    return {
      // The index history carries no volume column: layer-2 volume
      // models do not apply to the index (fixed-bps slippage only).
      rows: days.map((d) => ({ ...d, volume: null })),
      isIndex: true,
      name: "加權指數",
      historyNote:
        "加權指數逐日 OHLC：證交所發行量加權股價指數歷史資料（MI_5MINS_HIST 月表），1999 年起",
    };
  }
  const name = NAME_BY_SYMBOL.get(symbol) ?? symbol;
  const marketSnap = await loadMarket(ctx);
  const quotes = await latestQuoteBySymbol(ctx);
  const quote = quotes.get(symbol) ?? null;
  const latestIso =
    marketSnap?.tradeDate || quote?.tradeDate || taipeiNowParts().today;
  if (OTC_SYMBOLS.has(symbol)) {
    // Stored long history first (00679B: Yahoo Finance daily bars
    // backfilled from its 2017-01-17 listing into twse_daily_bars
    // by backfillRebalanceHistory), with the TPEx ~66-session scan
    // overlaying the tail for freshness — the same merge the
    // listed path does. OTC symbols with nothing stored behave
    // exactly as before (TPEx scan only). When the store already
    // covers the latest completed session the slow TPEx scan is
    // skipped, like the listed offline-first read.
    const stored = await loadStoredStrategyBars(
      ctx,
      symbol,
      isoAddDays(fromIso, -400),
      toIso,
    );
    const byDate = new Map<string, StrategyBarsResult["rows"][number]>();
    for (const r of stored) byDate.set(r.date, r);
    const storedLast = stored[stored.length - 1]?.date ?? "";
    if (storedLast < latestIso) {
      const recent = await fetchOtcStrategyBars(symbol, latestIso);
      for (const b of recent) {
        if (b.close <= 0 || b.date > toIso) continue;
        byDate.set(b.date, {
          date: b.date,
          open: b.open ?? b.close,
          high: b.high ?? b.close,
          low: b.low ?? b.close,
          close: b.close,
          volume: b.volumeShares ?? null,
        });
      }
    }
    let historyNote =
      "櫃買個股逐日 OHLC：櫃買中心每日收盤行情（近 66 個交易日）";
    if (stored.length > 0) {
      let spanFrom = stored[0]?.date ?? "";
      try {
        const db = ctx.db<typeof schema>();
        const agg = await db
          .select({
            from: sql<string | null>`min(${schema.twseDailyBars.date})`,
          })
          .from(schema.twseDailyBars)
          .where(eq(schema.twseDailyBars.code, symbol));
        spanFrom = agg[0]?.from ?? spanFrom;
      } catch {
        // Keep the loaded window's first date as the label.
      }
      historyNote = `櫃買個股逐日 OHLC：本站已回補日線自 ${spanFrom} 起（${symbol === "00679B" ? "Yahoo Finance 日線，2017-01-17 掛牌起" : "已存日線"}），近期以櫃買中心每日收盤行情補齊`;
    }
    return finish({
      rows: [...byDate.values()].sort((a, b) =>
        a.date.localeCompare(b.date),
      ),
      isIndex: false,
      name,
      historyNote,
    });
  }
  // Listed bars must cover the REQUESTED window (plus the same
  // 400-day warmup the index path loads), not just the recent
  // window the focus page needs. The backfilled store
  // (twse_daily_bars, STOCK_DAY rows back to 2023-01-01) supplies
  // the long span; the recent-bars path (fetchListedFocusBars,
  // ~14 months, offline-first) overlays the tail so a store that
  // lags the latest completed session never shortens a run that
  // ends today. Before this merge the listed path ignored
  // fromIso/toIso entirely and every long-period basket run
  // converged to the stored recent window (latest session minus
  // 460 days — e.g. ETF rotation 3/5/10/20 年 and 完整歷史 all
  // archived the identical 2025-09-08 → 2026-12-11 window).
  const stored = await loadStoredStrategyBars(
    ctx,
    symbol,
    isoAddDays(fromIso, -400),
    toIso,
  );
  const byDate = new Map<string, StrategyBarsResult["rows"][number]>();
  for (const r of stored) byDate.set(r.date, r);
  // The recent overlay always runs (it is offline-first: a fresh
  // store answers from the same table, a stale one fetches the
  // last ~14 STOCK_DAY months live and stores them), so tail
  // freshness and any recent stored gap behave as they did before
  // the long-span merge.
  const recent = await fetchListedFocusBars(symbol, latestIso, ctx);
  for (const b of recent) {
    if (b.close <= 0 || b.date > toIso) continue;
    byDate.set(b.date, {
      date: b.date,
      open: b.open ?? b.close,
      high: b.high ?? b.close,
      low: b.low ?? b.close,
      close: b.close,
      volume:
        b.volumeShares ??
        (b.volumeLots != null ? b.volumeLots * 1000 : null),
    });
  }
  return finish({
    rows: [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)),
    isIndex: false,
    name,
    historyNote: LISTED_HISTORY_NOTE,
  });
}

/** Idempotent seeding of the 模擬交易 layer: the comparison
 * accounts with NT$1,000,000 cash and zero shares (the original four
 * opened 2026-12-02; the weekly / hht method accounts and the bbands
 * template account open on the day they are first seeded). The
 * mantra account is NOT seeded here: its ledger lives in the
 * portfolio tables and its snapshots are written by the daily
 * checkpoints and by (re)starts. Existing rows are never
 * overwritten. */
export async function ensureSimSeed(
  ctx: Ctx,
): Promise<{ created: string[]; problems: string[] }> {
  const db = ctx.db<typeof schema>();
  const created: string[] = [];
  const problems: string[] = [];
  const now = new Date();

  for (const tpl of SIM_TEMPLATE_ACCOUNTS) {
    const existing = await db
      .select()
      .from(schema.simAccounts)
      .where(eq(schema.simAccounts.key, tpl.key))
      .limit(1);
    if (existing[0]) {
      // The rule note is code-owned descriptive copy (the strategy
      // definition), not account data: keep the stored copy in sync
      // when the template's wording changes (e.g. the weekly
      // account's direction rule, revised 2026-12-08). Cash,
      // positions and trades are never touched here.
      if (existing[0].ruleNote !== tpl.ruleNote) {
        await db
          .update(schema.simAccounts)
          .set({ ruleNote: tpl.ruleNote, updatedAt: now })
          .where(eq(schema.simAccounts.key, tpl.key));
      }
      continue;
    }
    // Cash-only opening (user's 2026-12-01 revision): NT$1,000,000
    // cash, zero shares — no granted positions, no opening trades.
    // The original four open on SIM_OPEN_DATE; accounts added later
    // (dynamicStart) open on the day they are first seeded, never
    // backdated. The 轉折通道 account is the one exception: its
    // opening state is pinned to the 2026-12-11 close (openDate),
    // and its opening allocation (50% into 0050 at that close) is
    // recorded below as the era's first trade.
    const openDate =
      tpl.openDate ??
      (tpl.dynamicStart ? taipeiNowParts().today : SIM_OPEN_DATE);
    await db.insert(schema.simAccounts).values({
      key: tpl.key,
      label: tpl.label,
      startDate: openDate,
      startingCash: STARTING_CASH,
      openingValue: 0,
      openingTotal: STARTING_CASH,
      cash: STARTING_CASH,
      ruleNote: tpl.ruleNote,
      createdAt: now,
      updatedAt: now,
    });
    await upsertSimSnapshot(
      ctx,
      tpl.key,
      openDate,
      STARTING_CASH,
      0,
      STARTING_CASH,
      1,
    );
    created.push(`${tpl.label}（現金 NT$1,000,000・持股 0）`);
    if (tpl.key === CHANNEL_KEY) {
      // Opening allocation at the pinned 2026-12-11 close: target
      // 0.5x = 50% of the NT$1,000,000 in 0050, the rest cash, at
      // that session's STOCK_DAY close. If the close cannot be
      // fetched now, the account stays all-cash and the closing
      // batch performs the opening allocation on its next run
      // (runChannelClose treats the opening session specially).
      try {
        const closes = await fetchStockDayCloses(
          "0050",
          monthsCovering(openDate, openDate),
        );
        const price = closes.get(openDate);
        const accRows = await db
          .select()
          .from(schema.simAccounts)
          .where(eq(schema.simAccounts.key, CHANNEL_KEY))
          .limit(1);
        const acc = accRows[0];
        if (price != null && acc) {
          const line = await simBuy(ctx, acc, {
            date: openDate,
            checkpoint: "收盤",
            symbol: "0050",
            price,
            shares: maxAffordableShares(STARTING_CASH * 0.5, price),
            signal: `轉折通道開局配置（${openDate} 收盤訊號目標 0.5 倍）：50% 資金買進 0050、其餘現金`,
          });
          if (line) {
            const posRows = await simAccountPositions(ctx, acc.key);
            const positionsValue = round2(
              posRows.reduce(
                (sum, p) => sum + (p.shares > 0 ? p.shares * price : 0),
                0,
              ),
            );
            await upsertSimSnapshot(
              ctx,
              acc.key,
              openDate,
              acc.cash,
              positionsValue,
              round2(acc.cash + positionsValue),
              acc.era,
            );
            const signal = await loadChannelSignal(ctx);
            if (signal) {
              await saveChannelState(ctx, acc.era, signal, {
                lastProcessedDate: openDate,
                appliedTarget: 0.5,
              });
            }
          }
        }
      } catch {
        // Opening allocation deferred to the closing batch.
      }
    }
  }
  return { created, problems };
}

export async function loadChannelSignal(ctx: Ctx): Promise<ChannelSignal | null> {
  if (
    channelSignalCache.current &&
    Date.now() - channelSignalCache.current.at < 10 * 60 * 1000
  ) {
    return channelSignalCache.current.signal;
  }
  const today = taipeiNowParts().today;
  // ~4 years of sessions: the report notes 36 months reproduce the
  // full-history signal exactly; 4 years leaves margin.
  const rows = await fetchIndexOhlcWindow(ctx, isoAddDays(today, -1460), today);
  // Only completed sessions count: today's row appears in the
  // MI_5MINS_HIST table after the close, but guard anyway so a
  // pre-close read never signals on an unfinished session.
  const nowMinutes = taipeiNowParts().minutes;
  const completed = rows.filter(
    (r) => r.date < today || nowMinutes >= 13 * 60 + 30,
  );
  const signal = computeChannelSignal(completed);
  if (signal) channelSignalCache.current = { at: Date.now(), signal };
  return signal;
}

export async function fetchStockDayCloses(
  symbol: string,
  months: string[],
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const apply = (iso: string, close: number) => {
    out.set(
      iso,
      symbol === "00631L" && iso < CHANNEL_00631L_SPLIT_DATE
        ? close / CHANNEL_00631L_SPLIT_RATIO
        : close,
    );
  };
  // Stored-first (2026-12-23 入庫）: complete past months serve
  // from twse_daily_bars; only missing/incomplete months and a
  // stale current month download (and are stored).
  const ctx = storeCtx();
  const currentMonth = taipeiNowParts().today.slice(0, 7).replace("-", "");
  let monthsToFetch = months;
  if (ctx && months.length > 0) {
    try {
      const sorted = [...months].sort();
      const oldest = sorted[0] ?? "";
      const fromIso = `${oldest.slice(0, 4)}-${oldest.slice(4, 6)}-01`;
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.twseDailyBars)
        .where(
          and(
            eq(schema.twseDailyBars.code, symbol),
            gte(schema.twseDailyBars.date, fromIso),
          ),
        );
      const wanted = new Set(months);
      for (const r of rows) {
        if (wanted.has(r.date.slice(0, 7).replace("-", ""))) {
          apply(r.date, r.close);
        }
      }
      const stats = await loadStockDayMonthStats(ctx, [symbol]);
      monthsToFetch = months.filter((month) => {
        const stat = stats.get(`${symbol}:${month}`);
        if (month === currentMonth) {
          return !(stat && Date.now() - stat.fetchedMs < 10 * 60 * 1000);
        }
        return !stockDayMonthIsComplete(stat, month, {
          requireFetchedAfterMonthEnd: true,
        });
      });
    } catch {
      monthsToFetch = months;
    }
  }
  await Promise.all(
    monthsToFetch.map(async (month) => {
      const key = `${symbol}:${month}`;
      const hit = cacheGet(stockDayCloseCache, key);
      if (hit && Date.now() - hit.at < 10 * 60 * 1000) {
        for (const [d, c] of hit.closes) out.set(d, c);
        return;
      }
      const closes = new Map<string, number>();
      const res = await fetchStockDayMonth(symbol, month, {
        ctx: ctx ?? undefined,
        retries: 0,
        timeoutMs: 15000,
      }).catch(() => null);
      if (res?.ok) {
        for (const b of res.bars) {
          const v =
            symbol === "00631L" && b.date < CHANNEL_00631L_SPLIT_DATE
              ? b.close / CHANNEL_00631L_SPLIT_RATIO
              : b.close;
          closes.set(b.date, v);
        }
      }
      if (closes.size > 0) {
        cacheSet(stockDayCloseCache, key, { at: Date.now(), closes }, 500);
      }
      for (const [d, c] of closes) out.set(d, c);
    }),
  );
  return out;
}

/** Daily-close processing for the 轉折通道 account, run by the
 *  closing batch: for every completed session not yet processed
 *  (catching up in order after missed days), adjust at that
 *  session's close toward the previous session's signal target.
 *  Era 1's opening session (2026-12-11) is special: the opening
 *  allocation targets that close's own signal. Idempotent — the
 *  sim_channel_state ledger records processed sessions, and a
 *  session whose STOCK_DAY closes are unavailable stops the run
 *  for a later retry instead of trading on a guessed price. */
export async function runChannelClose(
  ctx: Ctx,
): Promise<{ ok: boolean; message: string; actions: string[] }> {
  await ensureSimSeed(ctx);
  // Never rebalance on a torn ledger (no-op when healthy).
  await repairSimLedgerIfTorn(ctx);
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.simAccounts)
    .where(eq(schema.simAccounts.key, CHANNEL_KEY))
    .limit(1);
  const account = rows[0];
  if (!account) {
    return { ok: false, message: "轉折通道帳本尚未建立", actions: [] };
  }
  const signal = await loadChannelSignal(ctx);
  if (!signal) {
    return {
      ok: false,
      message: "加權指數歷史不足，轉折通道訊號未計算",
      actions: [],
    };
  }
  const state = await loadChannelStateRow(ctx, account.era);
  const lastProcessed = state?.lastProcessedDate ?? null;
  const pending = signal.days.filter(
    (d) =>
      d.date >= account.startDate &&
      (lastProcessed == null || d.date > lastProcessed),
  );
  const actions: string[] = [];
  let processedThrough = lastProcessed;
  let appliedTarget = state?.appliedTarget ?? null;

  if (pending.length > 0) {
    const first = pending[0];
    const last = pending[pending.length - 1];
    if (first && last) {
      const months = monthsCovering(first.date, last.date);
      const [closes0050, closes00631L] = await Promise.all([
        fetchStockDayCloses("0050", months),
        fetchStockDayCloses("00631L", months),
      ]);
      for (const day of pending) {
        const idx = signal.days.findIndex((d) => d.date === day.date);
        const prev = idx > 0 ? signal.days[idx - 1] : undefined;
        const isOpening =
          account.era === 1 && day.date === CHANNEL_OPEN_DATE;
        const desired = isOpening ? day.target : (prev?.target ?? day.target);
        const p0050 = closes0050.get(day.date);
        const p00631L = closes00631L.get(day.date);
        if (p0050 == null || p00631L == null) {
          actions.push(
            `轉折通道：${day.date} 的 0050／00631L 收盤價尚未取得（證交所 STOCK_DAY），本日調整延後至下次收盤批次。`,
          );
          break;
        }
        const prevRuleText =
          prev?.rule === "vote5"
            ? `五 k 投票 ${prev.votes}/5 票`
            : "k=3";
        const signalText = isOpening
          ? `轉折通道開局配置（${day.date} 收盤訊號目標 ${desired} 倍）：50% 資金買進 0050、其餘現金`
          : `轉折通道訊號（${prev?.date ?? day.date} 收盤${prevRuleText}，目標 ${desired} 倍）：${day.date} 收盤調整到位`;
        const lines = await rebalanceChannelAccount(
          ctx,
          account,
          day.date,
          desired,
          { "0050": p0050, "00631L": p00631L },
          signalText,
        );
        actions.push(...lines);
        appliedTarget = desired;
        processedThrough = day.date;
        // Equity snapshot at this session's closes.
        const posRows = await simAccountPositions(ctx, account.key);
        let positionsValue = 0;
        for (const p of posRows) {
          if (p.shares <= 0) continue;
          const px =
            p.symbol === "0050"
              ? p0050
              : p.symbol === "00631L"
                ? p00631L
                : p.avgCost;
          positionsValue += px * p.shares;
        }
        positionsValue = round2(positionsValue);
        await upsertSimSnapshot(
          ctx,
          account.key,
          day.date,
          account.cash,
          positionsValue,
          round2(account.cash + positionsValue),
          account.era,
        );
      }
    }
  }

  await saveChannelState(ctx, account.era, signal, {
    lastProcessedDate: processedThrough ?? undefined,
    appliedTarget: appliedTarget ?? undefined,
  });
  // Daily signal lock: freeze today's signal (same-day only,
  // from go-live; never backfilled). A refused or failed lock
  // is named in the returned message with its reason — a miss
  // is never backfilled, so this message (kept in the batch
  // run history) is the only trace of why that session is
  // absent from the half-year review sample.
  const lockResult: ChannelSignalLockResult = await maybeLockChannelSignal(
    ctx,
    account.era,
    signal,
  ).catch((err: unknown) => ({
    locked: false,
    alreadyLocked: false,
    reason: `今日訊號未鎖定：鎖定寫入失敗（${err instanceof Error ? err.message : String(err)}）`,
  }));
  // Previous-session gap check (alert only, never backfill):
  // the most recent completed session before today should
  // already carry a lock row once go-live has passed; if it
  // does not, that session was missed and stays missing, but
  // say so here so the gap is discovered the next batch
  // instead of at the half-year review.
  const todayTaipei = taipeiNowParts().today;
  const prevSession = [...signal.days]
    .reverse()
    .find((d) => d.date < todayTaipei);
  let prevGapNote = "";
  if (prevSession && prevSession.date >= CHANNEL_SIGNAL_LOCK_START) {
    const prevLockRows = await db
      .select({ id: schema.simChannelSignalLocks.id })
      .from(schema.simChannelSignalLocks)
      .where(
        and(
          eq(schema.simChannelSignalLocks.accountKey, CHANNEL_KEY),
          eq(schema.simChannelSignalLocks.date, prevSession.date),
        ),
      )
      .limit(1)
      .catch(() => null);
    if (prevLockRows != null && prevLockRows.length === 0) {
      prevGapNote = `；警告：前一交易日 ${prevSession.date} 訊號未鎖定（漏鎖，依設計不回補，半年評比樣本將缺此日）`;
    }
  }
  const lockNote = lockResult.locked
    ? lockResult.alreadyLocked
      ? `，${signal.latest.date} 訊號先前已鎖定存檔`
      : `，${signal.latest.date} 訊號已鎖定存檔`
    : `；${lockResult.reason ?? "今日訊號未鎖定：原因不明"}`;
  const s = signal.latest;
  return {
    ok: true,
    message: `轉折通道訊號（${s.date} 收盤 ${Math.round(s.close).toLocaleString("zh-TW")}，${s.rule === "vote5" ? `五 k 投票 ${s.votes}/5 票` : "k=3"}）：k=3 參考通道 ${Math.round(s.lower).toLocaleString("zh-TW")}／S ${Math.round(s.mid).toLocaleString("zh-TW")}／${Math.round(s.upper).toLocaleString("zh-TW")}，目標 ${s.target} 倍${actions.length > 0 ? `，本次調整 ${actions.length} 筆` : "，無需調整"}${lockNote}${prevGapNote}`,
    actions,
  };
}

/** Stored Yahoo ^TWII 1-minute bars (2026-12-23 入庫）, shared by
 *  the channel chart and the war-room script: sessions accumulate
 *  in intraday_points under symbol ^TWII / source yahoo_1m; a read
 *  inside the 60 s check window serves the DB, otherwise only the
 *  tail after the last stored minute downloads (full 5-day range
 *  only when nothing is stored yet). Throws only when nothing is
 *  stored and the download fails. */
export async function ensureTwiiIntraday(): Promise<{
  bars: ChannelIntradayOut["bars"];
  prevClose: number | null;
  fetchedAt: number;
}> {
  const today = taipeiNowParts().today;
  const fromDate = isoAddDays(today, -9);
  const loadStored = async (): Promise<{
    bars: ChannelIntradayOut["bars"];
    prevClose: number | null;
    fetchedAt: number;
    lastDate: string | null;
    lastMinute: number;
  }> => {
    const ctx = storeCtx();
    const empty = {
      bars: [] as ChannelIntradayOut["bars"],
      prevClose: null,
      fetchedAt: 0,
      lastDate: null,
      lastMinute: 0,
    };
    if (!ctx) return empty;
    try {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.intradayPoints)
        .where(
          and(
            eq(schema.intradayPoints.symbol, "^TWII"),
            eq(schema.intradayPoints.source, "yahoo_1m"),
            gte(schema.intradayPoints.date, fromDate),
          ),
        )
        .orderBy(
          asc(schema.intradayPoints.date),
          asc(schema.intradayPoints.minute),
        );
      const bars = rows
        .filter((r) => r.close != null)
        .map((r) => ({
          date: r.date,
          minutes: r.minute,
          open: r.open ?? r.close ?? 0,
          high: r.high ?? r.close ?? 0,
          low: r.low ?? r.close ?? 0,
          close: r.close ?? 0,
        }));
      const last = bars[bars.length - 1];
      let prevClose: number | null = null;
      let fetchedAt = 0;
      if (last) {
        const session = await loadIntradaySession(
          "^TWII",
          "yahoo_1m",
          last.date,
        );
        prevClose = session?.prevClose ?? null;
        fetchedAt = session?.fetchedAt ?? 0;
      }
      return {
        bars,
        prevClose,
        fetchedAt,
        lastDate: last?.date ?? null,
        lastMinute: last?.minutes ?? 0,
      };
    } catch {
      return empty;
    }
  };
  const stored = await loadStored();
  const marker = await dlGet("twii-1m:checked");
  if (stored.bars.length > 0 && dlIsFresh(marker)) {
    return stored;
  }
  try {
    const query =
      stored.lastDate != null
        ? `period1=${taipeiEpochSec(stored.lastDate, Math.max(0, stored.lastMinute - 1))}&period2=${Math.floor(Date.now() / 1000) + 3600}`
        : "range=5d";
    const payload = (await fetchJson(
      `https://query1.finance.yahoo.com/v8/finance/chart/%5ETWII?interval=1m&${query}`,
      15000,
    )) as {
      chart?: {
        result?: Array<{
          meta?: {
            previousClose?: number | null;
            chartPreviousClose?: number | null;
          };
          timestamp?: number[];
          indicators?: {
            quote?: Array<{
              open?: Array<number | null>;
              high?: Array<number | null>;
              low?: Array<number | null>;
              close?: Array<number | null>;
            }>;
          };
        }>;
      };
    };
    const result = payload.chart?.result?.[0];
    const stamps = result?.timestamp ?? [];
    const quote = result?.indicators?.quote?.[0];
    const byDate = new Map<string, IntradayPointRow[]>();
    for (let i = 0; i < stamps.length; i++) {
      const ts = stamps[i];
      const open = quote?.open?.[i];
      const high = quote?.high?.[i];
      const low = quote?.low?.[i];
      const close = quote?.close?.[i];
      if (
        ts == null ||
        open == null ||
        high == null ||
        low == null ||
        close == null ||
        ![open, high, low, close].every(
          (v) => Number.isFinite(v) && v > 0,
        )
      ) {
        continue;
      }
      const date = tzDateIso(ts, "Asia/Taipei");
      const [h = 0, m = 0] = tzHm(ts, "Asia/Taipei").split(":").map(Number);
      const minutes = h * 60 + m;
      if (minutes < 540 || minutes > 810) continue;
      const list = byDate.get(date) ?? [];
      list.push({
        minute: minutes,
        price: round2(close),
        volume: null,
        value: null,
        open: round2(open),
        high: round2(high),
        low: round2(low),
        close: round2(close),
      });
      byDate.set(date, list);
    }
    if (byDate.size === 0 && stored.bars.length === 0) {
      throw new Error("Yahoo ^TWII 1 分鐘線無資料");
    }
    const prevRaw =
      result?.meta?.previousClose ?? result?.meta?.chartPreviousClose;
    const prevClose =
      prevRaw != null && Number.isFinite(prevRaw) && prevRaw > 0
        ? round2(prevRaw)
        : null;
    const nowParts = taipeiNowParts();
    const dates = [...byDate.keys()].sort();
    for (const date of dates) {
      const points = byDate.get(date) ?? [];
      const lastMinute = points[points.length - 1]?.minute ?? 0;
      const final =
        date < today ||
        (date === today &&
          nowParts.minutes >= 13 * 60 + 35 &&
          lastMinute >= 810);
      await storeIntradaySession(
        "^TWII",
        "yahoo_1m",
        date,
        date === dates[dates.length - 1] ? prevClose : null,
        final,
        points,
      );
    }
    await dlPut(
      "twii-1m:checked",
      "intraday_points",
      { sessions: dates.length },
      "Yahoo Finance ^TWII 1 分鐘線",
      dates[dates.length - 1] ?? null,
      INTRADAY_CACHE_MS,
    );
  } catch (err) {
    if (stored.bars.length === 0) throw err;
  }
  const merged = await loadStored();
  return merged.bars.length > 0 ? merged : stored;
}

/** Yahoo ^TWII 1-minute OHLC, last ~5 trading days — the same
 *  1-minute channel fetchWarIntraday reads for the war-room script,
 *  widened to range=5d and keeping OHLC so the client can aggregate
 *  1/5/15/30/60 分 candles. No new source; failure states the cause. */
export async function loadChannelIntraday(): Promise<ChannelIntradayOut> {
  const fetchedAt = new Date().toISOString();
  try {
    // Stored ^TWII 1-minute bars; only the new tail downloads.
    const { bars } = await ensureTwiiIntraday();
    if (bars.length === 0) throw new Error("Yahoo ^TWII 1 分鐘線無資料");
    const last = bars[bars.length - 1];
    const lastTime = last
      ? `${String(Math.floor(last.minutes / 60)).padStart(2, "0")}:${String(last.minutes % 60).padStart(2, "0")}`
      : null;
    return {
      ok: true,
      message: `Yahoo Finance ^TWII 1 分鐘線（延遲）${bars[0]?.date ?? ""} 至 ${last?.date ?? ""} ${lastTime ?? ""}，共 ${bars.length} 根`,
      fetchedAt,
      bars,
      firstDate: bars[0]?.date ?? null,
      lastDate: last?.date ?? null,
      lastTime,
      isToday: last?.date === taipeiNowParts().today,
    };
  } catch (err) {
    return {
      ok: false,
      message: `短區間分時資料抓取失敗（${err instanceof Error ? err.message : String(err)}）；不以日線冒充短線，長期K線仍可看`,
      fetchedAt,
      bars: [],
      firstDate: null,
      lastDate: null,
      lastTime: null,
      isToday: false,
    };
  }
}

export async function instBoardsData(ctx: Ctx): Promise<InstBoardsOut> {
  const market = await loadMarket(ctx);
  if (!market) {
    return {
      ok: false,
      message: "全市場收盤快照尚未建立（背景預熱尚未完成），請稍後再試。",
      tradeDate: "",
      daysUsed: 0,
      netBuy: [],
      netSell: [],
      marginUp: [],
      instDate: "",
      topBuy: [],
    };
  }
  const snap = await loadBoardSnapshot<InstBoardsOut>(ctx, "inst_boards");
  if (snap && snap.tradeDate === market.tradeDate && snap.payload.ok) {
    return snap.payload;
  }
  try {
    const data = await computeInstData(market.tradeDate);
    const toOut = (
      r: InstStreakRow,
      streak: number,
      total: number,
    ): z.infer<typeof instRowOut> => ({
      code: r.code,
      name: r.name,
      market: r.market,
      streak,
      totalNetLots: Math.round(total / 1000),
      latestNetLots: Math.round(r.latestNet / 1000),
    });
    // The amount ranking is an add-on: if its extra inputs
    // (history closes) fail, the streak / margin boards still
    // return with an empty topBuy rather than failing whole.
    const topBuyResult = await computeTopBuyAmount(
      data.listedDays,
      data.otcDays,
    ).catch(() => ({ instDate: "", topBuy: [] }));
    const result: InstBoardsOut = {
      ok: true,
      message: "法人與融資排行已計算",
      tradeDate: market.tradeDate,
      daysUsed: data.daysUsed,
      netBuy: data.all
        .filter((r) => r.streakBuy >= 2)
        .sort((a, b) => b.streakBuy - a.streakBuy || b.buyTotal - a.buyTotal)
        .slice(0, 30)
        .map((r) => toOut(r, r.streakBuy, r.buyTotal)),
      netSell: data.all
        .filter((r) => r.streakSell >= 2)
        .sort(
          (a, b) => b.streakSell - a.streakSell || a.sellTotal - b.sellTotal,
        )
        .slice(0, 30)
        .map((r) => toOut(r, r.streakSell, r.sellTotal)),
      marginUp: data.marginUp.slice(0, 12),
      instDate: topBuyResult.instDate,
      topBuy: topBuyResult.topBuy,
    };
    await saveBoardSnapshot(ctx, "inst_boards", market.tradeDate, result);
    return result;
  } catch (err) {
    return {
      ok: false,
      message: `法人排行計算失敗：${err instanceof Error ? err.message : String(err)}`,
      tradeDate: market.tradeDate,
      daysUsed: 0,
      netBuy: [],
      netSell: [],
      marginUp: [],
      instDate: "",
      topBuy: [],
    };
  }
}

export async function yearBoardsData(ctx: Ctx): Promise<YearBoards> {
  const market = await loadMarket(ctx);
  if (market) {
    const snap = await loadBoardSnapshot<YearBoards>(ctx, "year_boards");
    if (snap && snap.tradeDate === market.tradeDate && snap.payload.ok) {
      return snap.payload;
    }
  }
  try {
    const result = await computeYearBoards(ctx);
    if (result.ok && result.tradeDate) {
      await saveBoardSnapshot(ctx, "year_boards", result.tradeDate, result);
    }
    return result;
  } catch (err) {
    return {
      ok: false,
      message: `一年新高／新低比對失敗：${err instanceof Error ? err.message : String(err)}`,
      tradeDate: "",
      coverage: 0,
      highs: [],
      lows: [],
    };
  }
}

export async function beginnerListsData(ctx: Ctx): Promise<BeginnerLists> {
  const market = await loadMarket(ctx);
  if (market) {
    const snap = await loadBoardSnapshot<BeginnerLists>(
      ctx,
      "beginner_lists",
    );
    if (snap && snap.tradeDate === market.tradeDate && snap.payload.ok) {
      return snap.payload;
    }
  }
  try {
    const result = await computeBeginnerLists(ctx);
    if (result.ok && result.tradeDate) {
      await saveBoardSnapshot(
        ctx,
        "beginner_lists",
        result.tradeDate,
        result,
      );
    }
    return result;
  } catch (err) {
    return {
      ok: false,
      message: `新手名單計算失敗：${err instanceof Error ? err.message : String(err)}`,
      tradeDate: "",
      longEtfs: [],
      shortPicks: [],
    };
  }
}

async function computeEtfCards(ctx: Ctx): Promise<EtfCards> {
  const [table, otcTable] = await Promise.all([
    marketTableData(ctx, "listed"),
    marketTableData(ctx, "otc"),
  ]);
  const tradeDate = table.tradeDate;
  // OTC universe comes from the dated TPEx daily table for the
  // same session, not the TPEx OpenAPI quote file: that file is
  // ~5 MB / 13k rows and regularly outruns its fetch timeout, and
  // a timed-out OTC leg used to degrade the whole payload to
  // listed-only (257 rows, no OTC) which then got cached for the
  // day. The dated table also keeps no-trade OTC ETFs (close 0
  // sentinel) so they surface as dormant instead of vanishing.
  // The OpenAPI table remains the fallback when the dated table
  // cannot supply the session.
  let otcRows: Array<{
    code: string;
    name: string;
    market: "otc";
    open: number | null;
    high: number | null;
    low: number | null;
    close: number;
    change: number;
    changePct: number;
    volume: number;
    value: number;
  }> = [];
  if (tradeDate) {
    const otcDay = await fetchOtcDay(tradeDate, {
      keepNoCloseEtf: true,
    }).catch(() => null);
    if (otcDay) {
      otcRows = [...otcDay.entries()]
        .filter(([code]) => code.startsWith("00"))
        .map(([code, st]) => ({
          code,
          name: st.name || code,
          market: "otc" as const,
          open: null,
          high: null,
          low: null,
          close: st.close,
          change: st.change ?? 0,
          changePct: st.changePct,
          volume: st.volume,
          value: st.value,
        }));
    }
  }
  if (otcRows.length < 50) {
    const fallback = otcTable.rows
      .filter((r) => r.code.startsWith("00"))
      .map((r) => ({ ...r, market: "otc" as const }));
    if (fallback.length > otcRows.length) otcRows = fallback;
  }
  const otcMissing = otcRows.length === 0;
  const etfRows = [
    ...table.rows
      .filter((r) => r.code.startsWith("00"))
      .map((r) => ({ ...r, market: "listed" as const })),
    ...otcRows,
  ];
  if (!table.ok || !tradeDate || etfRows.length === 0) {
    return {
      ok: false,
      payloadVersion: 3,
      message: table.message || "上市行情表暫時無法取得，請稍後再試。",
      tradeDate,
      basicsDate: "",
      computedAt: new Date().toISOString(),
      total: 0,
      listedCount: 0,
      otcCount: 0,
      premiumCovered: 0,
      premiumDate: "",
      counts: [],
      unclassified: 0,
      rows: [],
    };
  }
  const basics = await fetchEtfBasics().catch(() => null);
  // Known splits (corporate_actions seeds) restate pre-split
  // sampled closes; unknown future splits fall to the seam
  // repair in the row computation below.
  await ensureCorporateActions(ctx).catch(() => undefined);
  const splitRows = await ctx
    .db<typeof schema>()
    .select()
    .from(schema.corporateActions)
    .where(eq(schema.corporateActions.kind, "split"))
    .catch(() => []);
  const splitsByCode = new Map<string, Array<{ date: string; ratio: number }>>();
  for (const s of splitRows) {
    if (s.ratio != null && s.ratio > 0) {
      (splitsByCode.get(s.symbol) ?? splitsByCode.set(s.symbol, []).get(s.symbol))?.push({
        date: s.actionDate,
        ratio: s.ratio,
      });
    }
  }

  // Weekly sampled closes: tradeDate, -7d, ..., -364d (53 points).
  // The newest point is the closing table itself.
  const weekTargets: string[] = [];
  for (let w = 52; w >= 1; w--) weekTargets.push(isoAddDays(tradeDate, -7 * w));
  const [weekSnaps, otcWeekSnaps] = await Promise.all([
    mapPool(weekTargets, 6, (iso) => etfClosesForDate(ctx, iso, "listed")),
    mapPool(weekTargets, 6, (iso) => etfClosesForDate(ctx, iso, "otc")),
  ]);
  const missingWeeks =
    weekSnaps.filter((s) => s == null).length +
    otcWeekSnaps.filter((s) => s == null).length;

  // One extra sampled date at tradeDate−30 so the 近1月 range
  // base lands on the nominal window start instead of the
  // weekly grid's −35d point (30 is not a multiple of 7; the
  // other windows align with the grid). Cached per date like
  // the weekly samples; used only as a range base, never in
  // the sparkline/KD series.
  const [m1Snap, otcM1Snap] = await Promise.all([
    etfClosesForDate(ctx, isoAddDays(tradeDate, -30), "listed"),
    etfClosesForDate(ctx, isoAddDays(tradeDate, -30), "otc"),
  ]);

  // Listing-day closes for funds listed within ~a year (their
  // 年報酬 base), one sampled date per distinct listing date.
  const youngListingDates = new Set<string>();
  for (const r of etfRows) {
    const listing = basics?.details.get(r.code)?.listingDate ?? "";
    if (listing && isoDiffDays(listing, tradeDate) < 364) {
      youngListingDates.add(listing);
    }
  }
  const listingSnaps = new Map<string, EtfClosesSnap | null>();
  await mapPool([...youngListingDates], 6, async (iso) => {
    listingSnaps.set(iso, await etfClosesForDate(ctx, iso));
  });

  const divHistory = await etfDividendHistory(ctx, tradeDate).catch(
    () => null,
  );

  // 預估折溢價：證交所 MIS ETF 淨值揭露 (all_etf.txt) — issuer
  // estimated NAV / premium % / previous NAV / units for listed
  // + OTC ETFs, cached 60 s in fetchMisEtfNav. A failed fetch
  // leaves every premium null and is disclosed in the notes;
  // no premium is ever estimated locally.
  const navMap = await fetchMisEtfNav().catch(
    () => new Map<string, MisEtfNavRow>(),
  );

  // OTC ETFs with no trade this session arrive with close 0
  // (keepNoCloseEtf sentinel); fill their close from the latest
  // weekly sampled OTC close, flagged traded=false via volume 0,
  // exactly like listed dormant funds below. Funds with no
  // sampled close at all are excluded and counted for disclosure.
  let otcDormantExcluded = 0;
  for (let i = etfRows.length - 1; i >= 0; i--) {
    const r = etfRows[i];
    if (!r || r.market !== "otc" || r.close > 0) continue;
    let close: number | null = null;
    for (let w = otcWeekSnaps.length - 1; w >= 0; w--) {
      const c = otcWeekSnaps[w]?.closes[r.code];
      if (c != null && c > 0) {
        close = c;
        break;
      }
    }
    if (close == null) {
      otcDormantExcluded += 1;
      etfRows.splice(i, 1);
    } else {
      r.close = close;
      r.change = 0;
      r.changePct = 0;
      r.volume = 0;
      r.value = 0;
    }
  }

  // Listed ETFs absent from the closing table had no trades that
  // session (illiquid funds); include them from the basics file
  // with their latest sampled close, flagged traded=false, so
  // the list covers every listed ETF instead of only traded ones.
  // Funds whose listing date is still in the future are excluded.
  let dormantExcluded = 0;
  let futureListingExcluded = 0;
  if (basics) {
    const present = new Set(etfRows.map((r) => r.code));
    for (const [code, detail] of basics.details) {
      if (present.has(code)) continue;
      if (detail.listingDate && detail.listingDate > tradeDate) {
        futureListingExcluded += 1;
        continue;
      }
      let close: number | null = null;
      for (let i = weekSnaps.length - 1; i >= 0; i--) {
        const c = weekSnaps[i]?.closes[code];
        if (c != null && c > 0) {
          close = c;
          break;
        }
      }
      if (close == null) {
        dormantExcluded += 1;
        continue;
      }
      etfRows.push({
        code,
        name: detail.name || code,
        market: "listed" as const,
        open: null,
        high: null,
        low: null,
        close,
        change: 0,
        changePct: 0,
        volume: 0,
        value: 0,
      });
    }
  }

  const counts = new Map<string, number>();
  let unclassified = 0;
  let seamRepaired = 0;
  const rows: EtfCards["rows"] = etfRows.map((r) => {
    const detail = basics?.details.get(r.code);
    const listingDate = detail?.listingDate ?? "";
    const listedDays = listingDate
      ? isoDiffDays(listingDate, tradeDate)
      : null;

    // Weekly close series, oldest → newest, ending at the
    // closing table's close. Weeks before listing are absent
    // (the fund simply has no row that week).
    const spark: number[] = [];
    const sparkDates: string[] = [];
    let base52: { date: string; close: number } | null = null;
    (r.market === "listed" ? weekSnaps : otcWeekSnaps).forEach((snap, i) => {
      const close = snap?.closes[r.code];
      if (snap && close != null && close > 0) {
        spark.push(close);
        sparkDates.push(snap.resolvedDate);
        if (i === 0) base52 = { date: snap.resolvedDate, close };
      }
    });
    spark.push(r.close);
    sparkDates.push(tradeDate);
    // Split adjustment: restate pre-split samples (and the
    // year-ago base) onto the post-split scale. Known splits use
    // their announced ratio; a remaining >45% weekly cliff whose
    // implied factor snaps to an integer is repaired with that
    // integer and counted for disclosure (a real ETF crash of
    // that size in one sampled week would be misread, which the
    // footnote states).
    const adjustBefore = (date: string, ratio: number) => {
      for (let i = 0; i < spark.length; i++) {
        if ((sparkDates[i] ?? "") < date) spark[i] = (spark[i] ?? 0) / ratio;
      }
      if (base52 && base52.date < date) {
        base52 = { date: base52.date, close: base52.close / ratio };
      }
    };
    // Every split restatement applied to this row (announced +
    // seam-estimated), so dividend amounts inside a return
    // window can be restated onto the same post-split scale.
    const appliedSplits: Array<{ date: string; ratio: number }> = [];
    for (const s of splitsByCode.get(r.code) ?? []) {
      adjustBefore(s.date, s.ratio);
      appliedSplits.push(s);
    }
    for (let i = 1; i < spark.length; i++) {
      const prev = spark[i - 1] ?? 0;
      const cur = spark[i] ?? 0;
      if (prev > 0 && cur > 0 && cur / prev < 0.55) {
        const factor = Math.round(prev / cur);
        if (factor >= 2 && Math.abs(prev / cur / factor - 1) < 0.2) {
          const seamDate = sparkDates[i] ?? tradeDate;
          adjustBefore(seamDate, factor);
          appliedSplits.push({ date: seamDate, ratio: factor });
          seamRepaired += 1;
        }
      }
    }

    let yearReturnPct: number | null = null;
    let yearReturnDays: number | null = null;
    let yearBaseDate = "";
    let yearBaseKind: EtfCards["rows"][number]["yearBaseKind"] = "none";
    let listingClose =
      listingDate && listedDays != null && listedDays < 364
        ? listingSnaps.get(listingDate)?.closes[r.code]
        : undefined;
    if (listingClose != null && listingDate) {
      for (const s of splitsByCode.get(r.code) ?? []) {
        if (listingDate < s.date) listingClose /= s.ratio;
      }
    }
    if (listedDays != null && listedDays >= 364 && base52) {
      const base: { date: string; close: number } = base52;
      yearReturnPct = round2((r.close / base.close - 1) * 100);
      yearReturnDays = isoDiffDays(base.date, tradeDate);
      yearBaseDate = base.date;
      yearBaseKind = "year";
    } else if (
      listingDate &&
      listedDays != null &&
      listingClose != null &&
      listingClose > 0
    ) {
      yearReturnPct = round2((r.close / listingClose - 1) * 100);
      yearReturnDays = listedDays;
      yearBaseDate = listingDate;
      yearBaseKind = "listing";
    } else if (spark.length >= 2) {
      const first = spark[0] ?? 0;
      if (first > 0) {
        yearReturnPct = round2((r.close / first - 1) * 100);
        yearReturnDays = Math.min(364, (spark.length - 1) * 7);
        yearBaseKind = "sample";
      }
    }

    const kd = weeklyKd(spark);
    // TPEx publishes no historical ex-dividend aggregate (its
    // exright_daily endpoint serves only the latest day), so OTC
    // cards state the gap per-field instead of inventing a yield
    // or a monthly-dividend tag.
    const cadence =
      divHistory && r.market === "listed"
        ? dividendCadence(divHistory.events[r.code] ?? [], tradeDate)
        : null;
    const yieldPct =
      cadence && cadence.count12m > 0 && r.close > 0
        ? round2((cadence.sum12m / r.close) * 100)
        : null;
    const tags = classifyEtf({
      code: r.code,
      name: r.name,
      indexName: detail?.indexName ?? "",
      fundType: detail?.fundType ?? "",
      monthlyDividend: cadence?.monthly ?? false,
    });
    if (tags.length === 0) unclassified += 1;
    for (const t of tags) counts.set(t, (counts.get(t) ?? 0) + 1);

    // 區間含息總報酬 (added 2026-12-21, user request:
    // 區間含息報酬＋獎盃＋折溢價都做）. 口徑：簡單加回 — total =
    // (close + Σ distributions with ex-date in (base, tradeDate])
    // / baseClose − 1, no reinvestment compounding; the page
    // states this. Window starts align on the weekly sampled
    // closes: the base is the latest sampled close on/before
    // tradeDate − windowDays (so every fund in a comparison
    // shares the same nominal window; actual base dates travel
    // with the result). A fund listed inside the window uses its
    // listing-day close (basis listing, actual day count shown,
    // never annualized or padded to the full window); without a
    // listing close the earliest sampled close inside the window
    // is the base (basis sample). 當日 uses the closing table's
    // own change, with a distribution ex-dated that session
    // added back. OTC funds have no TWT49U history (TPEx
    // publishes no aggregate), so their totals are price-only
    // and divKnown=false labels them 未含息 — never a silent 0.
    const divKnown = divHistory != null && r.market === "listed";
    const divEvents = divKnown ? (divHistory.events[r.code] ?? []) : [];
    const divSumBetween = (fromExclusive: string): number => {
      let sum = 0;
      for (const e of divEvents) {
        if (e.date <= fromExclusive || e.date > tradeDate) continue;
        let cash = e.cash;
        for (const s of appliedSplits) {
          if (e.date < s.date) cash /= s.ratio;
        }
        sum += cash;
      }
      return Math.round(sum * 10000) / 10000;
    };
    const traded = r.volume > 0;
    const rangeDefs: Array<{
      key: "day" | "m1" | "m3" | "m6" | "y1";
      days: number;
    }> = [
      { key: "day", days: 0 },
      { key: "m1", days: 30 },
      { key: "m3", days: 91 },
      { key: "m6", days: 182 },
      { key: "y1", days: 364 },
    ];
    const ranges: EtfCards["rows"][number]["ranges"] = rangeDefs.map(
      (def) => {
        const none = {
          key: def.key,
          totalReturnPct: null,
          priceReturnPct: null,
          divSum: 0,
          baseDate: "",
          days: null,
          basis: "none" as const,
        };
        if (r.close <= 0) return none;
        if (def.key === "day") {
          if (!traded) return none;
          const prev = r.close - r.change;
          if (prev <= 0) return none;
          const divSum = divSumBetween(isoAddDays(tradeDate, -1));
          return {
            key: def.key,
            totalReturnPct: round2(((r.close + divSum) / prev - 1) * 100),
            priceReturnPct: round2((r.close / prev - 1) * 100),
            divSum,
            baseDate: "",
            days: 1,
            basis: "full" as const,
          };
        }
        const target = isoAddDays(tradeDate, -def.days);
        // Latest sampled close on/before the window start
        // (spark's last point is tradeDate itself, excluded by
        // the date test). A base more than 21 days before the
        // target means sampled weeks are missing around the
        // window start — still the honest aligned base, with
        // its real date shown.
        let base: { date: string; close: number } | null = null;
        for (let i = 0; i < spark.length; i++) {
          const d = sparkDates[i] ?? "";
          const c = spark[i] ?? 0;
          if (d && d <= target && c > 0 && (!base || d > base.date)) {
            base = { date: d, close: c };
          }
        }
        if (def.key === "m1") {
          const snap = r.market === "listed" ? m1Snap : otcM1Snap;
          const c = snap?.closes[r.code];
          if (snap && c != null && c > 0 && snap.resolvedDate <= target) {
            let close = c;
            for (const s of appliedSplits) {
              if (snap.resolvedDate < s.date) close /= s.ratio;
            }
            if (!base || snap.resolvedDate > base.date) {
              base = { date: snap.resolvedDate, close };
            }
          }
        }
        let basis: "full" | "listing" | "sample" = "full";
        if (!base) {
          if (
            listingDate &&
            listingDate > target &&
            listingClose != null &&
            listingClose > 0
          ) {
            base = { date: listingDate, close: listingClose };
            basis = "listing";
          } else {
            // Earliest sampled close inside the window (fund
            // listed inside it without a listing close, or the
            // sampled history simply starts there).
            for (let i = 0; i < spark.length; i++) {
              const d = sparkDates[i] ?? "";
              const c = spark[i] ?? 0;
              if (d && d > target && d < tradeDate && c > 0) {
                base = { date: d, close: c };
                basis = "sample";
                break;
              }
            }
          }
        }
        if (!base || base.close <= 0) return none;
        const divSum = divSumBetween(base.date);
        return {
          key: def.key,
          totalReturnPct: round2(
            ((r.close + divSum) / base.close - 1) * 100,
          ),
          priceReturnPct: round2((r.close / base.close - 1) * 100),
          divSum,
          baseDate: base.date,
          days: isoDiffDays(base.date, tradeDate),
          basis,
        };
      },
    );

    const nav = navMap.get(r.code);
    // Scale: t187ap47_L units for listed funds; OTC funds (and
    // listed funds missing from the basics file) use the MIS
    // disclosure's units outstanding — same units × close
    // estimate, source stated on the page.
    const units = detail?.units ?? nav?.units ?? null;

    return {
      code: r.code,
      name: r.name,
      market: r.market,
      tags,
      close: r.close,
      change: r.change,
      changePct: r.changePct,
      volumeLots: Math.round(r.volume / 1000),
      valueYi: round2(r.value / 1e8),
      traded: r.volume > 0,
      scaleYi:
        units != null && units > 0
          ? round2((units * r.close) / 1e8)
          : null,
      listingDate,
      listedDays,
      yearReturnPct,
      yearReturnDays,
      yearBaseDate,
      yearBaseKind,
      weeklyK: kd?.k ?? null,
      weeklyD: kd?.d ?? null,
      spark,
      yieldPct,
      yieldBasis:
        yieldPct == null
          ? "none"
          : listedDays != null && listedDays < 365
            ? "partial"
            : "ttm",
      divSum12m: cadence?.sum12m ?? 0,
      divCount12m: cadence?.count12m ?? 0,
      freqLabel:
        cadence?.freqLabel ??
        (r.market === "otc" ? "櫃買無除息彙總" : "配息資料暫缺"),
      ranges,
      divKnown,
      premiumPct: nav?.premiumPct ?? null,
      estNav: nav?.estNav ?? null,
      prevNav: nav?.prevNav ?? null,
      premiumDate: nav?.date ?? "",
      premiumTime: nav?.time ?? "",
    };
  });
  rows.sort((a, b) => b.volumeLots - a.volumeLots);

  const listedCount = rows.filter((r) => r.market === "listed").length;
  const otcCount = rows.length - listedCount;
  const premiumCovered = rows.filter((r) => r.premiumPct != null).length;
  const premiumDateCounts = new Map<string, number>();
  for (const r of rows) {
    if (r.premiumPct != null && r.premiumDate) {
      premiumDateCounts.set(
        r.premiumDate,
        (premiumDateCounts.get(r.premiumDate) ?? 0) + 1,
      );
    }
  }
  const premiumDate =
    [...premiumDateCounts.entries()].sort(
      (a, b) => b[1] - a[1] || b[0].localeCompare(a[0]),
    )[0]?.[0] ?? "";

  const notes: string[] = [];
  if (otcMissing)
    notes.push(
      "上櫃 ETF 行情暫時無法取得（櫃買中心逐日表與 OpenAPI 皆未回應），本次僅列上市 ETF，稍後重新整理會再試",
    );
  if (!basics) notes.push("ETF 基本資料暫時無法取得，分類僅依代號與名稱");
  if (missingWeeks > 0)
    notes.push(`週取樣收盤缺 ${missingWeeks} 週，年報酬與週KD 以可用週計算`);
  if (!divHistory)
    notes.push("除息歷史暫時無法取得，殖利率與月配息標籤暫缺");
  if (dormantExcluded > 0)
    notes.push(
      `${dormantExcluded} 檔上市 ETF 長期無成交、近一年週取樣皆無收盤，未列入`,
    );
  if (futureListingExcluded > 0)
    notes.push(
      `${futureListingExcluded} 檔上市 ETF 上市日在未來、尚未掛牌，不列入`,
    );
  if (otcDormantExcluded > 0)
    notes.push(
      `${otcDormantExcluded} 檔上櫃 ETF 無成交且近一年週取樣皆無收盤，未列入`,
    );
  if (seamRepaired > 0)
    notes.push(
      `${seamRepaired} 檔期間內分割比例以價格斷層推估調整（已知分割用公告比例）`,
    );
  if (navMap.size === 0)
    notes.push(
      "折溢價暫時無法取得（證交所 MIS ETF 淨值揭露未回應），逐欄標示無資料",
    );
  else if (premiumCovered < rows.length)
    notes.push(
      `折溢價涵蓋 ${premiumCovered}/${rows.length} 檔（證交所 MIS 淨值揭露未含其餘 ${rows.length - premiumCovered} 檔，逐欄標示無資料）`,
    );

  return {
    ok: true,
    payloadVersion: 3,
    message:
      notes.length > 0
        ? notes.join("；")
        : `上市櫃 ETF ${rows.length} 檔（上市 ${listedCount}・上櫃 ${otcCount}，${tradeDate} 收盤）`,
    tradeDate,
    basicsDate: basics?.tradeDate ?? "",
    computedAt: new Date().toISOString(),
    total: rows.length,
    listedCount,
    otcCount,
    premiumCovered,
    premiumDate,
    counts: ETF_CATEGORIES.map((category) => ({
      category,
      count: counts.get(category) ?? 0,
    })),
    unclassified,
    rows,
  };
}

export async function etfCardsData(ctx: Ctx): Promise<EtfCards> {
  const market = await loadMarket(ctx).catch(() => null);
  if (market?.tradeDate) {
    const snap = await loadBoardSnapshot<EtfCards>(ctx, "etf_cards");
    if (
      snap &&
      snap.tradeDate === market.tradeDate &&
      snap.payload.ok &&
      snap.payload.rows.length > 0 &&
      // Shape guard: snapshots stored before the ranges/premium
      // fields existed must recompute, not fail validation or
      // serve a listed-only payload from before OTC coverage.
      snap.payload.payloadVersion >= 3 &&
      Array.isArray(snap.payload.rows[0]?.ranges) &&
      typeof snap.payload.otcCount === "number" &&
      snap.payload.otcCount > 0
    ) {
      // Premium disclosure updates intraday (~15 s feed, 60 s
      // server cache) while the card snapshot is daily: overlay
      // the freshest all_etf.txt values on the stored rows so
      // 折溢價 and its timestamp stay current. A failed overlay
      // keeps the stored values with their original timestamp.
      const navMap = await fetchMisEtfNav().catch(() => null);
      if (navMap && navMap.size > 0) {
        let covered = 0;
        const dateCounts = new Map<string, number>();
        for (const row of snap.payload.rows) {
          const nav = navMap.get(row.code);
          if (!nav) continue;
          row.premiumPct = nav.premiumPct;
          row.estNav = nav.estNav;
          row.prevNav = nav.prevNav;
          row.premiumDate = nav.date;
          row.premiumTime = nav.time;
          if (nav.premiumPct != null) {
            covered += 1;
            if (nav.date) {
              dateCounts.set(nav.date, (dateCounts.get(nav.date) ?? 0) + 1);
            }
          }
        }
        snap.payload.premiumCovered = covered;
        snap.payload.premiumDate =
          [...dateCounts.entries()].sort(
            (a, b) => b[1] - a[1] || b[0].localeCompare(a[0]),
          )[0]?.[0] ?? snap.payload.premiumDate;
      }
      return snap.payload;
    }
  }
  if (etfCardsInflight.current) return etfCardsInflight.current;
  etfCardsInflight.current = (async () => {
    try {
      const result = await computeEtfCards(ctx);
      // A degraded payload with no OTC leg is served for this
      // request but never stored: caching it would pin the
      // listed-only list for the whole session (the 257-row
      // bug). The next open retries the OTC fetch.
      if (result.ok && result.tradeDate && result.otcCount > 0) {
        await saveBoardSnapshot(ctx, "etf_cards", result.tradeDate, result);
      }
      return result;
    } catch (err) {
      return {
        ok: false,
        payloadVersion: 3,
        message: `ETF 卡片計算失敗：${err instanceof Error ? err.message : String(err)}`,
        tradeDate: "",
        basicsDate: "",
        computedAt: new Date().toISOString(),
        total: 0,
        listedCount: 0,
        otcCount: 0,
        premiumCovered: 0,
        premiumDate: "",
        counts: [],
        unclassified: 0,
        rows: [],
      };
    } finally {
      etfCardsInflight.current = null;
    }
  })();
  return etfCardsInflight.current;
}

export async function sectorRotationData(ctx: Ctx): Promise<SectorRotation> {
  const snap = await loadBoardSnapshot<SectorRotation>(
    ctx,
    "sector_rotation",
  );
  if (
    snap &&
    snap.payload.ok &&
    // A stored empty-sectors payload (computed against a snapshot
    // whose sector list was missing) must recompute, not serve —
    // the every() below is vacuously true for an empty array.
    snap.payload.sectors.length > 0 &&
    // Snapshots stored before the six-section cards (2026-12-13)
    // lack topConstituents; recompute instead of serving them.
    snap.payload.sectors.every((r) => Array.isArray(r.topConstituents)) &&
    Date.now() - snap.computedAt < 30 * 60 * 1000
  ) {
    return snap.payload;
  }
  const result = await computeSectorRotation(ctx);
  if (result.ok && result.sectors.length > 0) {
    await saveBoardSnapshot(
      ctx,
      "sector_rotation",
      result.tradeDate,
      result,
    );
  }
  return result;
}

/** Every number in the model's answer must already appear in the
 *  facts (or the question itself) — same value, commas and a
 *  trailing % aside. Rounding or unit conversion （萬／億） fails the
 *  check and the deterministic draft is used instead, so the
 *  displayed answer always reconciles with its source page.
 *  Dates are checked separately as whole dates, not as loose
 *  number tokens: date/time spans (YYYY-MM-DD, YYYY-MM, 中文年月日，
 *  年第N季 / YYYYQN, M月D日, bare M月, HH:MM) are lifted out of both
 *  sides before the number check — so their components neither
 *  enter the allowed-number pool nor let an invented date pass by
 *  assembling unrelated numbers — and every date in the answer
 *  must match a date the
 *  facts (or question) actually mention, in any format. A fuller
 *  facts date also allows its coarser forms (2026-12-16 allows
 *  2026年12月 / 12月16日 / 12月 / 2026年）, never the reverse: a
 *  day or month the facts never stated fails. */
export function askAnswerNumbersOk(answer: string, allowedText: string): boolean {
  const pad = (n: string): string => n.padStart(2, "0");
  const validYmd = (m: string, d?: string): boolean =>
    Number(m) >= 1 &&
    Number(m) <= 12 &&
    (d == null || (Number(d) >= 1 && Number(d) <= 31));
  // Lift date/time spans out of `text`, returning the remaining
  // text plus canonical keys: D:YYYY-MM-DD, YM:YYYY-MM, MD:MM-DD,
  // Y:YYYY, M:MM, Q:YYYY-N, T:HH:MM[:SS]. Spans whose fields are
  // out of range (e.g. a price like 2026-99) are left in place for
  // the plain number check.
  const extractDates = (text: string): { rest: string; keys: string[] } => {
    const keys: string[] = [];
    const rest = text.replace(
      /(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})|(\d{4})[-/](\d{1,2})|民國\s*(\d{2,3})\s*年\s*(?:(\d{1,2})\s*月(?:\s*(\d{1,2})\s*日)?)?|(\d{4})\s*年\s*(?:第?\s*(\d)\s*季|(\d{1,2})\s*月(?:\s*(\d{1,2})\s*日)?)?|(\d{4})\s*[Qq](\d)|(\d{1,2})\s*月\s*(\d{1,2})\s*日|(?<![\d年月個])(\d{1,2})\s*月(?![\d日])|(?<![\d/])(\d{1,2})\/(\d{1,2})(?![\d/])|(\d{1,2}):(\d{2})(?::(\d{2}))?/g,
      (whole, ...g: (string | undefined)[]) => {
        const [
          isoY, isoM, isoD,
          ymY, ymM,
          rocY, rocM, rocD,
          zhY, zhQ, zhM, zhD,
          qY, qN,
          mdM, mdD,
          bareM,
          slashM, slashD,
          tH, tMin, tSec,
        ] = g;
        let key: string | null = null;
        if (isoY != null && isoM != null && isoD != null) {
          if (validYmd(isoM, isoD)) key = `D:${isoY}-${pad(isoM)}-${pad(isoD)}`;
        } else if (ymY != null && ymM != null) {
          if (validYmd(ymM)) key = `YM:${ymY}-${pad(ymM)}`;
        } else if (rocY != null) {
          const y = String(Number(rocY) + 1911);
          if (rocM == null) key = `Y:${y}`;
          else if (validYmd(rocM, rocD))
            key =
              rocD != null
                ? `D:${y}-${pad(rocM)}-${pad(rocD)}`
                : `YM:${y}-${pad(rocM)}`;
        } else if (zhY != null) {
          if (zhQ != null) {
            if (Number(zhQ) >= 1 && Number(zhQ) <= 4) key = `Q:${zhY}-${zhQ}`;
          } else if (zhM == null) key = `Y:${zhY}`;
          else if (validYmd(zhM, zhD))
            key =
              zhD != null
                ? `D:${zhY}-${pad(zhM)}-${pad(zhD)}`
                : `YM:${zhY}-${pad(zhM)}`;
        } else if (qY != null && qN != null) {
          if (Number(qN) >= 1 && Number(qN) <= 4) key = `Q:${qY}-${qN}`;
        } else if (mdM != null && mdD != null) {
          if (validYmd(mdM, mdD)) key = `MD:${pad(mdM)}-${pad(mdD)}`;
        } else if (bareM != null) {
          if (validYmd(bareM)) key = `M:${pad(bareM)}`;
        } else if (slashM != null && slashD != null) {
          if (validYmd(slashM, slashD))
            key = `MD:${pad(slashM)}-${pad(slashD)}`;
        } else if (tH != null && tMin != null) {
          if (
            Number(tH) <= 23 &&
            Number(tMin) <= 59 &&
            (tSec == null || Number(tSec) <= 59)
          )
            key = `T:${pad(tH)}:${tMin}${tSec != null ? `:${tSec}` : ""}`;
        }
        if (key == null) return whole;
        keys.push(key);
        return " ";
      },
    );
    return { rest, keys };
  };
  const allowedDates = extractDates(allowedText);
  const answerDates = extractDates(answer);
  // Expand each facts date into the coarser forms an answer may
  // legitimately restate it in; finer forms are never invented.
  const allowedDateKeys = new Set<string>();
  for (const key of allowedDates.keys) {
    allowedDateKeys.add(key);
    const [kind, value = ""] = key.split(/:(.*)/s);
    const parts = value.split("-");
    if (kind === "D") {
      allowedDateKeys.add(`YM:${parts[0]}-${parts[1]}`);
      allowedDateKeys.add(`MD:${parts[1]}-${parts[2]}`);
      allowedDateKeys.add(`Y:${parts[0]}`);
      allowedDateKeys.add(`M:${parts[1]}`);
    } else if (kind === "YM" || kind === "Q") {
      allowedDateKeys.add(`Y:${parts[0]}`);
      if (kind === "YM") allowedDateKeys.add(`M:${parts[1]}`);
    } else if (kind === "MD") {
      allowedDateKeys.add(`M:${parts[0]}`);
    } else if (kind === "T" && value.split(":").length === 3) {
      allowedDateKeys.add(`T:${value.slice(0, 5)}`);
    }
  }
  if (!answerDates.keys.every((k) => allowedDateKeys.has(k))) return false;
  const normalize = (raw: string): string => {
    const value = Number.parseFloat(raw.replace(/,/g, "").replace(/%$/, ""));
    return Number.isFinite(value) ? String(Math.round(value * 10000) / 10000) : raw;
  };
  const allowed = new Set(
    (allowedDates.rest.match(/-?[0-9][0-9,]*(?:\.[0-9]+)?%?/g) ?? []).map(normalize),
  );
  const used = answerDates.rest.match(/-?[0-9][0-9,]*(?:\.[0-9]+)?%?/g) ?? [];
  return used.every((n) => allowed.has(normalize(n)));
}

// Market-regime score (0-100) shared by every stock's 市場狀態
// factor before the per-stock beta tilt. Components with no real
// input are dropped and named in the evidence; all missing = null.
async function computeAiMarketRegime(ctx: Ctx): Promise<{
  score: number | null;
  evidence: string[];
}> {
  const evidence: string[] = [];
  const parts: Array<{ score: number; weight: number }> = [];
  // One shared market snapshot for 趨勢/美股/費半/夜盤 legs; 廣度
  // stays the whole-market closing snapshot (loadMarket, dated).
  const shared = await loadSharedMarketSnapshot();
  try {
    const history = shared.indexHistory;
    const closes = history.map((d) => d.close);
    const last = history[history.length - 1];
    if (last && closes.length >= 60) {
      const ma20 = smaArray(closes, 20)[closes.length - 1] ?? null;
      const ma60 = smaArray(closes, 60)[closes.length - 1] ?? null;
      const prev20 = closes[closes.length - 21] ?? null;
      const mom20 =
        prev20 != null && prev20 > 0
          ? (last.close / prev20 - 1) * 100
          : null;
      let trend = 50;
      if (ma20 != null && ma20 > 0) {
        trend += clamp((last.close / ma20 - 1) * 100 * 4, -25, 25);
      }
      if (ma60 != null && ma60 > 0) {
        trend += clamp((last.close / ma60 - 1) * 100 * 2, -15, 15);
      }
      if (mom20 != null) trend += clamp(mom20 * 1.5, -10, 10);
      trend = clamp(trend, 0, 100);
      parts.push({ score: trend, weight: 45 });
      evidence.push(
        `加權指數 ${last.date} 收 ${last.close.toLocaleString("en-US")}（${aiFmtPct(last.changePct, 2)}），20 日均線 ${aiFmtNum(ma20, 0)}、60 日均線 ${aiFmtNum(ma60, 0)}、近 20 日 ${aiFmtPct(mom20)}（證交所 FMTQIK）`,
      );
    } else {
      evidence.push("加權指數歷史資料不足，趨勢分項未計入");
    }
  } catch {
    evidence.push("加權指數歷史抓取失敗，趨勢分項未計入");
  }
  try {
    const market = await loadMarket(ctx);
    const b = market?.breadth;
    if (
      market &&
      b &&
      b.listedUp != null &&
      b.listedDown != null &&
      b.listedUp + b.listedDown > 0
    ) {
      const upRatio = (b.listedUp / (b.listedUp + b.listedDown)) * 100;
      parts.push({ score: clamp(upRatio, 0, 100), weight: 15 });
      evidence.push(
        `上市漲跌家數 ${market.tradeDate}：漲 ${b.listedUp} 家、跌 ${b.listedDown} 家（證交所 STOCK_DAY_ALL／櫃買中心）`,
      );
    } else {
      evidence.push("全市場漲跌家數資料不足，廣度分項未計入");
    }
  } catch {
    evidence.push("全市場快照讀取失敗，廣度分項未計入");
  }
  try {
    const intl = shared.intl;
    const latestOf = (key: string) => {
      const d = intl.find((i) => i.def.key === key);
      const day = d?.days[d.days.length - 1];
      return d && day ? { name: d.def.name, day } : null;
    };
    const us = ["spx", "ixic", "dji"]
      .map(latestOf)
      .filter((x): x is NonNullable<typeof x> => x != null);
    if (us.length > 0) {
      const mean =
        us.reduce((s, x) => s + x.day.changePct, 0) / us.length;
      parts.push({ score: clamp(50 + mean * 12, 0, 100), weight: 25 });
      evidence.push(
        `美股隔夜：${us.map((x) => `${x.name} ${aiFmtPct(x.day.changePct, 2)}（${x.day.date}）`).join("、")}（Yahoo Finance）`,
      );
    } else {
      evidence.push("美股指數資料不足，隔夜分項未計入");
    }
    const sox = latestOf("sox");
    if (sox) {
      parts.push({
        score: clamp(50 + sox.day.changePct * 10, 0, 100),
        weight: 15,
      });
      evidence.push(
        `費城半導體 ${aiFmtPct(sox.day.changePct, 2)}（${sox.day.date}，Yahoo Finance）`,
      );
    } else {
      evidence.push("費城半導體資料不足，該分項未計入");
    }
  } catch {
    evidence.push("國際指數抓取失敗，美股／費半分項未計入");
  }
  try {
    const futures = await fetchTaifexFutures();
    if (futures.tx?.nightUsable && futures.tx.nightPct != null) {
      parts.push({
        score: clamp(50 + futures.tx.nightPct * 15, 0, 100),
        weight: 20,
      });
      evidence.push(
        `台指期夜盤 ${futures.tx.nightLast ?? "—"}，較前一交易日日盤結算 ${aiFmtPct(futures.tx.nightPct, 2)}（${futures.tx.nightSource ?? "夜盤行情"}${futures.tx.nightLabel ? `，${futures.tx.nightLabel}` : ""}${futures.tx.nightQuoteTime ? `，報價時間 ${futures.tx.nightQuoteTime} 台北` : ""}）`,
      );
    } else {
      evidence.push(
        `台指期夜盤資料不足或過期，該分項未計入${futures.tx?.nightNote ? `（${futures.tx.nightNote}）` : ""}`,
      );
    }
  } catch {
    evidence.push("台指期資料抓取失敗，夜盤分項未計入");
  }
  if (parts.length === 0) return { score: null, evidence };
  const totalW = parts.reduce((s, p) => s + p.weight, 0);
  const score =
    Math.round(
      (parts.reduce((s, p) => s + p.score * p.weight, 0) / totalW) * 10,
    ) / 10;
  return { score, evidence };
}

// Stored daily bars per watchlist symbol (twse_daily_bars, the
// backfill store) for swing support/resistance; symbols with too
// few stored bars fall back to the routed year-bars fetch.
async function loadAiBars(
  ctx: Ctx,
): Promise<Map<string, { bars: UsYearBar[]; source: string }>> {
  const db = ctx.db<typeof schema>();
  const symbols = WATCHLIST_STOCKS.map((s) => s.symbol);
  const cutoff = isoAddDays(taipeiNowParts().today, -220);
  const rows = await db
    .select()
    .from(schema.twseDailyBars)
    .where(
      and(
        inArray(schema.twseDailyBars.code, symbols),
        gte(schema.twseDailyBars.date, cutoff),
      ),
    )
    .orderBy(asc(schema.twseDailyBars.date));
  const bySymbol = new Map<string, UsYearBar[]>();
  const sourceBySymbol = new Map<string, string>();
  for (const r of rows) {
    if (r.open == null || r.high == null || r.low == null) continue;
    const list = bySymbol.get(r.code) ?? [];
    list.push({
      date: r.date,
      open: r.open,
      high: r.high,
      low: r.low,
      close: r.close,
      volume: r.volumeShares,
    });
    bySymbol.set(r.code, list);
    if (r.source) sourceBySymbol.set(r.code, r.source);
  }
  const out = new Map<string, { bars: UsYearBar[]; source: string }>();
  await Promise.all(
    symbols.map(async (symbol) => {
      const stored = bySymbol.get(symbol) ?? [];
      if (stored.length >= 20) {
        out.set(symbol, {
          bars: stored,
          source:
            sourceBySymbol.get(symbol) === "YAHOO"
              ? "Yahoo Finance 日線（已存）"
              : "證交所 STOCK_DAY／MI_INDEX（已存）",
        });
        return;
      }
      try {
        const routed = await fetchTwYearBarsRouted(symbol, false, ctx);
        const { bars } = completedTwBars(routed.value);
        out.set(symbol, {
          bars,
          source: `${routed.sourceLabel} 日線${routed.fellBack ? `（備援：${routed.fallbackReason ?? ""}）` : ""}`,
        });
      } catch {
        out.set(symbol, { bars: stored, source: "日線資料不足" });
      }
    }),
  );
  return out;
}

export async function computeAiSignals(
  ctx: Ctx,
  opts: { force?: boolean } = {},
): Promise<AiSignalsOut> {
  const state = await loadAiModelState(ctx);
  const shared = await loadSharedMarketSnapshot();
  const cacheKey = `${state.version}|${JSON.stringify(state.weights)}|${state.upThreshold}|${state.downThreshold}|${state.rangeK}|${state.confidenceCap}|${sharedMarketStateKey(shared)}`;
  if (
    !opts.force &&
    aiSignalsCache.current &&
    aiSignalsCache.current.key === cacheKey &&
    Date.now() - aiSignalsCache.current.at < 10 * 60 * 1000
  ) {
    return aiSignalsCache.current.value;
  }
  const db = ctx.db<typeof schema>();
  const [bundle, positions, quotes, regime, barsBySymbol, etfNav, revenueRows] =
    await Promise.all([
      computeFactorBundle(ctx),
      loadCombinedPositions(ctx),
      latestQuoteBySymbol(ctx),
      computeAiMarketRegime(ctx),
      loadAiBars(ctx),
      fetchMisEtfNav().catch(() => new Map<string, MisEtfNavRow>()),
      db
        .select()
        .from(schema.twseRevenueMonthly)
        .where(
          inArray(
            schema.twseRevenueMonthly.code,
            WATCHLIST_STOCKS.map((s) => s.symbol),
          ),
        )
        .orderBy(desc(schema.twseRevenueMonthly.yearMonth)),
    ]);
  const revenueBySymbol = new Map<
    string,
    { yearMonth: string; yoyPct: number | null; cumYoyPct: number | null }
  >();
  for (const r of revenueRows) {
    if (!revenueBySymbol.has(r.code)) {
      revenueBySymbol.set(r.code, {
        yearMonth: r.yearMonth,
        yoyPct: r.yoyPct,
        cumYoyPct: r.cumYoyPct,
      });
    }
  }
  const rows = bundle.rows;
  const pctOf = (
    pick: (r: RawFactorRow) => number | null,
    invert: boolean,
  ) =>
    percentileScores(
      rows.map((r) => ({ symbol: r.symbol, value: pick(r) })),
      invert,
    );
  const mom20P = pctOf((r) => r.mom20, false);
  const mom60P = pctOf((r) => r.mom60, false);
  const mom120P = pctOf((r) => r.mom120, false);
  const peP = pctOf((r) => r.peForScore, true);
  const pbP = pctOf((r) => r.pbForScore, true);
  const bwYieldP = pctOf((r) => r.bwYield, false);
  const divYieldP = pctOf((r) => r.divYield, false);
  const hvP = pctOf((r) => r.hv20, true);
  const atrPctP = pctOf((r) => r.atrPct, true);
  const ddP = pctOf((r) => r.maxDrawdownPct, false);

  const outRows: AiSignalRow[] = rows.map((r) => {
    const pos = positions.get(r.symbol);
    const quote = quotes.get(r.symbol);
    const price = quote?.latest ?? r.close;
    const missing: string[] = [];

    // 趨勢動能： cross-sectional momentum percentile (70%) + MA/RSI
    // alignment (30%). Either leg alone still scores, disclosed.
    const momScore = meanOf([
      mom20P.get(r.symbol) ?? null,
      mom60P.get(r.symbol) ?? null,
      mom120P.get(r.symbol) ?? null,
    ]);
    let alignScore: number | null = null;
    if (price != null && (r.ma20 != null || r.ma60 != null)) {
      let pts = 0;
      let legs = 0;
      if (r.ma20 != null) {
        legs += 1;
        if (price > r.ma20) pts += 1;
      }
      if (r.ma20 != null && r.ma60 != null) {
        legs += 1;
        if (r.ma20 > r.ma60) pts += 1;
      }
      if (r.ma60 != null) {
        legs += 1;
        if (price > r.ma60) pts += 1;
      }
      if (r.rsi14 != null) {
        legs += 1;
        if (r.rsi14 >= 50 && r.rsi14 <= 72) pts += 1;
        else if (r.rsi14 > 72 && r.rsi14 <= 80) pts += 0.5;
      }
      alignScore = legs > 0 ? (pts / legs) * 100 : null;
    }
    const trendScore =
      momScore != null && alignScore != null
        ? Math.round((momScore * 0.7 + alignScore * 0.3) * 10) / 10
        : (momScore ?? alignScore);
    if (trendScore == null) missing.push("趨勢動能（日線歷史不足）");

    // 估值基本面： BWIBBU value percentile + dividend yield (70%)
    // + latest monthly-revenue YoY mapped absolute (30%).
    const valueScore = meanOf([
      peP.get(r.symbol) ?? null,
      pbP.get(r.symbol) ?? null,
      bwYieldP.get(r.symbol) ?? null,
      divYieldP.get(r.symbol) ?? null,
    ]);
    const rev = revenueBySymbol.get(r.symbol);
    const revScore =
      rev?.yoyPct != null
        ? clamp(50 + clamp(rev.yoyPct, -50, 50) * 0.8, 0, 100)
        : null;
    // ETF 折溢價 (證交所 MIS 淨值揭露): discount scores higher.
    const navRow = etfNav.get(r.symbol);
    const premiumScore =
      navRow?.premiumPct != null
        ? clamp(50 - clamp(navRow.premiumPct, -3, 3) * 10, 0, 100)
        : null;
    const valuationParts: Array<{ score: number; weight: number }> = [];
    if (valueScore != null) valuationParts.push({ score: valueScore, weight: 0.5 });
    if (revScore != null) valuationParts.push({ score: revScore, weight: 0.3 });
    if (premiumScore != null)
      valuationParts.push({ score: premiumScore, weight: 0.2 });
    const valuationScore =
      valuationParts.length > 0
        ? Math.round(
            (valuationParts.reduce((sum, x) => sum + x.score * x.weight, 0) /
              valuationParts.reduce((sum, x) => sum + x.weight, 0)) *
              10,
          ) / 10
        : null;
    if (valuationScore == null) {
      missing.push("估值基本面（BWIBBU／股息／月營收／ETF折溢價皆無此檔資料）");
    }

    // 市場狀態： shared regime with a beta tilt.
    const marketScore =
      regime.score == null
        ? null
        : Math.round(
            clamp(
              regime.score +
                (r.beta != null
                  ? (r.beta - 1) * (regime.score - 50) * 0.3
                  : 0),
              0,
              100,
            ) * 10,
          ) / 10;
    if (marketScore == null) missing.push("市場狀態（大盤資料不足）");

    // 波動風險： higher = calmer (inverted volatility percentile).
    const volatilityScore = meanOf([
      hvP.get(r.symbol) ?? null,
      atrPctP.get(r.symbol) ?? null,
      ddP.get(r.symbol) ?? null,
    ]);
    if (volatilityScore == null) missing.push("波動風險（波動資料不足）");

    // 新聞情境： MOPS announcement sentiment; no announcement or AI
    // scoring failure stays 資料不足， never a neutral fill.
    const newsScore =
      r.sentimentScore != null
        ? Math.round(((r.sentimentScore + 100) / 2) * 10) / 10
        : null;
    if (newsScore == null) {
      missing.push(
        bundle.sentimentOk
          ? "新聞情境（近 45 日無重大訊息公告）"
          : "新聞情境（AI 情緒評分未回應）",
      );
    }

    const round1 = (v: number | null) =>
      v == null ? null : Math.round(v * 10) / 10;
    const factorScores: Record<AiFactorKey, number | null> = {
      trend: round1(trendScore),
      valuation: round1(valuationScore),
      market: round1(marketScore),
      volatility: round1(volatilityScore),
      news: round1(newsScore),
    };
    const totalWeight = AI_FACTOR_KEYS.reduce(
      (s, k) => s + state.weights[k],
      0,
    );
    let availWeight = 0;
    let weighted = 0;
    for (const k of AI_FACTOR_KEYS) {
      const s = factorScores[k];
      if (s != null && state.weights[k] > 0) {
        availWeight += state.weights[k];
        weighted += s * state.weights[k];
      }
    }
    const composite =
      availWeight > 0 ? Math.round((weighted / availWeight) * 10) / 10 : null;
    const coverage = totalWeight > 0 ? availWeight / totalWeight : 0;
    let confidence: number | null = null;
    if (composite != null) {
      const present = AI_FACTOR_KEYS.map((k) => factorScores[k]).filter(
        (s): s is number => s != null,
      );
      const mean =
        present.length > 0
          ? present.reduce((s, v) => s + v, 0) / present.length
          : composite;
      const stdev =
        present.length > 1
          ? Math.sqrt(
              present.reduce((s, v) => s + (v - mean) ** 2, 0) /
                present.length,
            )
          : 0;
      let conf = 50 + Math.min(Math.abs(composite - 50), 40) * 0.7;
      conf *= 0.55 + 0.45 * coverage;
      if (stdev > 35) conf -= 14;
      else if (stdev > 25) conf -= 8;
      confidence =
        Math.round(clamp(conf, 35, state.confidenceCap) * 10) / 10;
    }
    const direction: AiSignalRow["direction"] =
      composite == null
        ? "insufficient"
        : composite >= state.upThreshold
          ? "up"
          : composite <= state.downThreshold
            ? "down"
            : "flat";

    const barInfo = barsBySymbol.get(r.symbol);
    const { support, resistance } = aiSwingLevels(barInfo?.bars ?? [], price);
    const atr = r.atr14;
    let stopRef: number | null = null;
    if (price != null) {
      const candidates: number[] = [];
      if (support != null) candidates.push(support * 0.985);
      if (atr != null) candidates.push(price - 2.5 * atr);
      const belowPrice = candidates.filter((c) => c > 0 && c < price);
      stopRef =
        belowPrice.length > 0 ? round2(Math.max(...belowPrice)) : null;
    }
    const dailySigma =
      atr ??
      (r.hv20 != null && price != null
        ? (price * (r.hv20 / 100)) / Math.sqrt(252)
        : null);
    const expectedLow =
      price != null && dailySigma != null
        ? round2(price - state.rangeK * dailySigma)
        : null;
    const expectedHigh =
      price != null && dailySigma != null
        ? round2(price + state.rangeK * dailySigma)
        : null;
    const invalidation =
      direction === "up"
        ? `跌破支撐 ${support != null ? support : "（資料不足）"} 或綜合分數跌破 ${state.downThreshold}，偏多跡象失效`
        : direction === "down"
          ? `站上壓力 ${resistance != null ? resistance : "（資料不足）"} 或綜合分數站上 ${state.upThreshold}，偏空跡象失效`
          : direction === "flat"
            ? `突破壓力 ${resistance != null ? resistance : "（資料不足）"} 轉偏多、跌破支撐 ${support != null ? support : "（資料不足）"} 轉偏空`
            : "資料不足，無法判定失效條件";

    const factors: AiSignalRow["factors"] = [
      {
        key: "trend",
        label: AI_FACTOR_LABEL.trend,
        score: factorScores.trend,
        weight: state.weights.trend,
        evidence: [
          `近 20 日 ${aiFmtPct(r.mom20)}、60 日 ${aiFmtPct(r.mom60)}、120 日 ${aiFmtPct(r.mom120)}（觀察名單相對排名）`,
          `收盤 vs 20 日均線 ${aiFmtPct(r.vsMa20Pct)}、vs 60 日均線 ${aiFmtPct(r.vsMa60Pct)}，RSI14 ${aiFmtNum(r.rsi14, 1)}`,
        ],
        source: `證交所 STOCK_DAY 日線（基準日 ${r.dataDate}，${r.sessions} 個交易日）`,
      },
      {
        key: "valuation",
        label: AI_FACTOR_LABEL.valuation,
        score: factorScores.valuation,
        weight: state.weights.valuation,
        evidence: [
          `本益比 ${aiFmtNum(r.pe, 1)}、股價淨值比 ${aiFmtNum(r.pb)}、BWIBBU 殖利率 ${r.bwYield != null ? `${r.bwYield.toFixed(2)}%` : "資料不足"}、近一年股息殖利率 ${r.divYield != null ? `${r.divYield.toFixed(2)}%` : "資料不足"}`,
          rev
            ? `月營收 ${rev.yearMonth} 年增 ${aiFmtPct(rev.yoyPct)}、累計年增 ${aiFmtPct(rev.cumYoyPct)}`
            : "月營收資料不足（ETF 或未申報）",
          navRow?.premiumPct != null
            ? `ETF 折溢價 ${aiFmtPct(navRow.premiumPct, 2)}（估計淨值 ${aiFmtNum(navRow.estNav)}，${navRow.date} ${navRow.time}，證交所 MIS 淨值揭露）`
            : "ETF 折溢價資料不足或非 ETF",
        ],
        source: `證交所 BWIBBU_ALL（${bundle.bwibbuDate ?? "日期未取得"}）＋月營收申報（證交所／櫃買中心）`,
      },
      {
        key: "market",
        label: AI_FACTOR_LABEL.market,
        score: factorScores.market,
        weight: state.weights.market,
        evidence: [
          `市場狀態總分 ${regime.score != null ? regime.score.toFixed(1) : "資料不足"}，個股 Beta ${aiFmtNum(r.beta)}`,
        ],
        source: "證交所 FMTQIK／全市場快照／台指期夜盤（Yahoo 台灣站 WTX& 優先、期交所備援）／Yahoo Finance 國際指數",
      },
      {
        key: "volatility",
        label: AI_FACTOR_LABEL.volatility,
        score: factorScores.volatility,
        weight: state.weights.volatility,
        evidence: [
          `歷史波動率（20 日年化）${r.hv20 != null ? `${r.hv20.toFixed(1)}%` : "資料不足"}、ATR14 佔價 ${r.atrPct != null ? `${r.atrPct.toFixed(2)}%` : "資料不足"}、最大回撤 ${aiFmtPct(r.maxDrawdownPct)}（分數高＝波動低）`,
        ],
        source: `證交所 STOCK_DAY 日線（基準日 ${r.dataDate}）`,
      },
      {
        key: "news",
        label: AI_FACTOR_LABEL.news,
        score: factorScores.news,
        weight: state.weights.news,
        evidence: [
          r.sentimentScore != null
            ? `近 45 日重大訊息 ${r.sentimentCount} 則，AI 情緒平均 ${r.sentimentScore.toFixed(1)}（-100 至 +100），最新 ${r.sentimentLatestDate ?? "—"}`
            : bundle.sentimentOk
              ? "近 45 日無重大訊息公告，顯示資料不足（不以中性分填補）"
              : "AI 情緒評分未回應，顯示資料不足",
        ],
        source: "公開資訊觀測站重大訊息 t187ap04_L＋AI 情緒評分",
      },
    ];

    return {
      symbol: r.symbol,
      name: r.name,
      isHolding: (pos?.shares ?? 0) > 0,
      shares: pos?.shares ?? 0,
      avgCost: pos ? round2(pos.avgCost) : null,
      price: price != null ? round2(price) : null,
      priceDate: quote?.tradeDate ?? r.dataDate,
      changePct: quote?.changePct ?? null,
      composite,
      direction,
      confidence,
      factors,
      support,
      resistance,
      stopRef,
      expectedLow,
      expectedHigh,
      invalidation,
      missing,
    };
  });
  outRows.sort((a, b) => (b.composite ?? -1) - (a.composite ?? -1));
  const value: AiSignalsOut = {
    ok: outRows.some((r) => r.composite != null),
    message: `五因子跡象已計算（基準日 ${bundle.asOfDate}；分數為觀察名單相對排名與市場狀態的合成，資料不足因子不計入並降低信心度）`,
    asOf: bundle.asOfDate,
    generatedAt: new Date().toISOString(),
    model: aiModelStateToOut(state),
    marketScore: regime.score,
    marketEvidence: regime.evidence,
    rows: outRows,
    sources: [
      "證交所 MIS 即時報價",
      "證交所 STOCK_DAY 日線",
      "證交所 BWIBBU_ALL 估值",
      "證交所／櫃買中心月營收申報",
      "公開資訊觀測站重大訊息 t187ap04_L",
      "證交所 FMTQIK 加權指數歷史",
      "期交所台指期夜盤",
      "Yahoo Finance 國際指數（美股／費半）",
    ],
  };
  if (value.ok) {
    aiSignalsCache.current = { key: cacheKey, at: Date.now(), value };
  }
  return value;
}
