import {
  INTL_CACHE_MS,
  SIGNAL_MARKET,
  US_WATCH_STOCKS,
  completedUsBars,
  loadSignalRuleState,
  signalRuleForDate,
  type SignalRuleState,
  type UsYearBar,
} from "./shared-international";
import {
  barsFromRows,
  computeSignalLight,
  type SignalLightResult,
} from "./engine";
import {
  RADAR_CATEGORIES,
  RADAR_MEMBER_CODES,
  stockProbability,
  streakOf,
  type HistStock,
} from "./shared-market-boards";
import {
  type Ctx,
  z,
} from "./runtime";
import {
  US_SPX_KEY,
  computeIndicatorSeries,
  smaArray,
  stockWeeklyOut,
  usWeeklyFor,
} from "./shared-prediction-engine";
import {
  loadMethodParams,
  paramsFingerprint,
  tzNowParts,
} from "./shared-model-params";
import { ensureRadarData } from "./market-institutional-data";
import { fetchUsBarsBundle } from "./market-weekly-outlook";
import { fetchUsYearBars } from "./market-daily-bars";
import {
  round2,
} from "./shared-market-runtime";
import {
  atr14Of,
  hv20Of,
  meanOf,
  pctBack,
  percentileScores,
  type FactorBar,
} from "./shared-focus-market";

/** The signal light for one US ticker computed from bars already in
 *  hand (completed sessions only, the same freshness guard as
 *  computeUsSignalLights) — light + basis date only; the full
 *  per-condition breakdown lives on the 觀察名單 page. */
function usLightFromBars(
  bars: UsYearBar[],
  ruleState: SignalRuleState,
): {
  light: SignalLightResult["light"];
  date: string | null;
} {
  const { bars: usable, stale } = completedUsBars(bars);
  if (stale || usable.length === 0) {
    return { light: "insufficient", date: null };
  }
  const basisDate = usable[usable.length - 1]?.date ?? null;
  const result = computeSignalLight(
    barsFromRows(usable),
    signalRuleForDate(ruleState, basisDate),
  );
  return { light: result.light, date: result.date };
}

/** Daily change % per session date for one bar series. */
function changePctByDate(bars: UsYearBar[]): Map<string, number> {
  const map = new Map<string, number>();
  bars.forEach((b, i) => {
    const prev = i > 0 ? bars[i - 1] : undefined;
    map.set(
      b.date,
      prev && prev.close > 0
        ? Math.round(((b.close - prev.close) / prev.close) * 10000) / 100
        : 0,
    );
  });
  return map;
}

/** A US ticker's bars as HistStock points (the per-stock model
 *  board's input shape), with the session dates kept alongside. */
type UsSeries = {
  symbol: string;
  name: string;
  dates: string[];
  pts: HistStock[];
};

function usSeriesOf(symbol: string, name: string, bars: UsYearBar[]): UsSeries {
  const dates: string[] = [];
  const pts: HistStock[] = [];
  bars.forEach((b, i) => {
    const prev = i > 0 ? bars[i - 1] : undefined;
    dates.push(b.date);
    pts.push({
      name,
      close: b.close,
      changePct:
        prev && prev.close > 0
          ? Math.round(((b.close - prev.close) / prev.close) * 10000) / 100
          : 0,
      value: b.volume != null ? b.volume * b.close : 0,
      volume: b.volume ?? 0,
    });
  });
  return { symbol, name, dates, pts };
}

const usLightEnum = z.enum([
  "buy",
  "watch",
  "avoid",
  "bottom_watch",
  "insufficient",
]);

const usFactRowOut = z.object({
  symbol: z.string(),
  name: z.string(),
  // Latest session date (YYYY-MM-DD, America/New_York).
  date: z.string(),
  close: z.number(),
  changePct: z.number(),
  status: z.enum(["prev_close", "intraday", "closed_today"]),
  // Latest bar's volume (shares) and traded value (volume × close,
  // USD) from the 1-year bar series.
  volume: z.number().nullable(),
  valueUsd: z.number().nullable(),
  // Prior-year highest high / lowest low the latest close is
  // compared against (null when the series is too short).
  yearHigh: z.number().nullable(),
  yearLow: z.number().nullable(),
  isYearHigh: z.boolean(),
  isYearLow: z.boolean(),
  sessions: z.number(),
  light: usLightEnum,
  lightDate: z.string().nullable(),
  weekly: stockWeeklyOut.nullable(),
});

const usStreakRowOut = z.object({
  symbol: z.string(),
  name: z.string(),
  close: z.number(),
  changePct: z.number(),
  probability: z.number(),
  streakUp: z.number(),
  streakDown: z.number(),
  light: usLightEnum,
  lightDate: z.string().nullable(),
  weekly: stockWeeklyOut.nullable(),
});

const boardValidationOut = z
  .object({
    evalDays: z.number(),
    upSamples: z.number(),
    upHitRate: z.number().nullable(),
    upAvgExcess: z.number().nullable(),
    downSamples: z.number(),
    downHitRate: z.number().nullable(),
    downAvgExcess: z.number().nullable(),
  })
  .nullable();

export const usBoardsResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  tradeDate: z.string(),
  sessionsUsed: z.number(),
  // Latest S&P 500 daily change % — the US boards' benchmark.
  benchmarkChangePct: z.number().nullable(),
  facts: z.array(usFactRowOut),
  up: z.array(usStreakRowOut),
  down: z.array(usStreakRowOut),
  validation: boardValidationOut,
});

export type UsBoardsOut = z.infer<typeof usBoardsResponse>;
type UsStreakRow = z.infer<typeof usStreakRowOut>;

function usStreakRowAt(
  series: UsSeries,
  t: number,
  extras: {
    light: UsStreakRow["light"];
    lightDate: string | null;
    weekly: UsStreakRow["weekly"];
  },
): UsStreakRow | null {
  const upto = series.pts.slice(0, t + 1);
  if (upto.length < 21) return null;
  const atPt = series.pts[t];
  if (!atPt) return null;
  const st = streakOf(upto);
  return {
    symbol: series.symbol,
    name: series.name,
    close: atPt.close,
    changePct: atPt.changePct,
    probability: stockProbability(upto),
    streakUp: st.up,
    streakDown: st.down,
    light: extras.light,
    lightDate: extras.lightDate,
    weekly: extras.weekly,
  };
}

let usBoardsCache: { key: string; at: number; value: UsBoardsOut } | null =
  null;

export async function computeUsBoards(ctx: Ctx): Promise<UsBoardsOut> {
  const allParams = await loadMethodParams(ctx);
  const wp = allParams.weekly;
  const ruleState = await loadSignalRuleState(ctx, SIGNAL_MARKET);
  const cacheKey = `${paramsFingerprint(wp)}|${ruleState.activeRule}|${ruleState.effectiveFrom ?? ""}${ruleState.loadError ? "|load-error" : ""}`;
  if (
    usBoardsCache &&
    usBoardsCache.key === cacheKey &&
    Date.now() - usBoardsCache.at < INTL_CACHE_MS
  ) {
    return usBoardsCache.value;
  }
  const bundle = await fetchUsBarsBundle();
  // Completed sessions only (completedUsBars, the signal lights'
  // rule): today's intraday bar (before 16:00 ET) never enters
  // the boards, the benchmark, tradeDate or sessionsUsed — the
  // page presents these as 收盤 figures. The live intraday quote
  // (fetchUsWatchStocks) is deliberately not consulted here.
  const spxBars = completedUsBars(bundle.get(US_SPX_KEY) ?? []).bars;
  const spxChange = changePctByDate(spxBars);
  const lastSpx = spxBars[spxBars.length - 1];
  const benchmarkChangePct = lastSpx
    ? (spxChange.get(lastSpx.date) ?? null)
    : null;

  const facts: UsBoardsOut["facts"] = [];
  const seriesList: UsSeries[] = [];
  const extrasBySymbol = new Map<
    string,
    { light: UsStreakRow["light"]; lightDate: string | null; weekly: UsStreakRow["weekly"] }
  >();
  let tradeDate = "";
  let sessionsUsed = 0;
  const etToday = tzNowParts("America/New_York").date;
  for (const s of US_WATCH_STOCKS) {
    const bars = completedUsBars(bundle.get(s.symbol) ?? []).bars;
    const series = usSeriesOf(s.symbol, s.name, bars);
    seriesList.push(series);
    const light = usLightFromBars(bars, ruleState);
    const weekly = bars.length > 0 ? usWeeklyFor(s.symbol, bars, wp) : null;
    extrasBySymbol.set(s.symbol, {
      light: light.light,
      lightDate: light.date,
      weekly,
    });
    const lastBar = bars[bars.length - 1];
    if (lastBar && lastBar.date > tradeDate) tradeDate = lastBar.date;
    sessionsUsed = Math.max(sessionsUsed, bars.length);
    if (!lastBar) continue;
    const prior = bars.slice(0, -1);
    const yearHigh =
      prior.length > 0
        ? Math.max(...prior.map((b) => b.high))
        : null;
    const yearLow =
      prior.length > 0 ? Math.min(...prior.map((b) => b.low)) : null;
    const lastPt = series.pts[bars.length - 1];
    facts.push({
      symbol: s.symbol,
      name: s.name,
      date: lastBar.date,
      close: lastBar.close,
      changePct: lastPt?.changePct ?? 0,
      // bars are completed sessions only, so a bar dated today
      // (ET) has already closed; anything older is the prev close.
      status: lastBar.date === etToday ? "closed_today" : "prev_close",
      volume: lastBar.volume ?? null,
      valueUsd:
        lastBar.volume != null
          ? Math.round(lastBar.volume * lastBar.close)
          : null,
      yearHigh: yearHigh != null ? round2(yearHigh) : null,
      yearLow: yearLow != null ? round2(yearLow) : null,
      isYearHigh: yearHigh != null && lastBar.close >= yearHigh,
      isYearLow: yearLow != null && lastBar.close <= yearLow,
      sessions: bars.length,
      light: light.light,
      lightDate: light.date,
      weekly,
    });
  }

  const dummyExtras = {
    light: "insufficient" as const,
    lightDate: null,
    weekly: null,
  };
  const latestRows: UsStreakRow[] = [];
  for (const series of seriesList) {
    if (series.pts.length === 0) continue;
    const row = usStreakRowAt(
      series,
      series.pts.length - 1,
      extrasBySymbol.get(series.symbol) ?? dummyExtras,
    );
    if (row) latestRows.push(row);
  }
  const up = latestRows
    .filter((r) => r.streakUp >= 2)
    .sort((a, b) => b.probability - a.probability || b.streakUp - a.streakUp)
    .slice(0, 20);
  const down = latestRows
    .filter((r) => r.streakDown >= 2)
    .sort((a, b) => a.probability - b.probability || b.streakDown - a.streakDown)
    .slice(0, 20);

  // Validation: replay the same board rule over the last ~20
  // sessions; a pick hits when its next-session return beats (up
  // board) or trails (down board) the S&P 500 that day — the US
  // counterpart of the Taiwan boards' TAIEX benchmark.
  let evalDays = 0;
  let upSamples = 0;
  let upHits = 0;
  let upExcess = 0;
  let downSamples = 0;
  let downHits = 0;
  let downExcess = 0;
  const spxDates = spxBars.map((b) => b.date);
  const dateIdxBySymbol = new Map<string, Map<string, number>>();
  for (const series of seriesList) {
    const m = new Map<string, number>();
    series.dates.forEach((d, i) => m.set(d, i));
    dateIdxBySymbol.set(series.symbol, m);
  }
  const firstEval = Math.max(25, spxDates.length - 21);
  for (let t = firstEval; t < spxDates.length - 1; t++) {
    const evalDate = spxDates[t];
    if (!evalDate) continue;
    evalDays += 1;
    const cand: Array<{ row: UsStreakRow; series: UsSeries; idx: number }> =
      [];
    for (const series of seriesList) {
      const idx = dateIdxBySymbol.get(series.symbol)?.get(evalDate);
      if (idx == null) continue;
      const row = usStreakRowAt(series, idx, dummyExtras);
      if (row) cand.push({ row, series, idx });
    }
    const upPicks = cand
      .filter((c) => c.row.streakUp >= 2)
      .sort(
        (a, b) =>
          b.row.probability - a.row.probability ||
          b.row.streakUp - a.row.streakUp,
      )
      .slice(0, 20);
    const downPicks = cand
      .filter((c) => c.row.streakDown >= 2)
      .sort(
        (a, b) =>
          a.row.probability - b.row.probability ||
          b.row.streakDown - a.row.streakDown,
      )
      .slice(0, 20);
    for (const p of upPicks) {
      const np = p.series.pts[p.idx + 1];
      const nextDate = p.series.dates[p.idx + 1];
      if (!np || !nextDate) continue;
      const bench = spxChange.get(nextDate);
      if (bench == null) continue;
      const excess = np.changePct - bench;
      upSamples += 1;
      upExcess += excess;
      if (excess > 0) upHits += 1;
    }
    for (const p of downPicks) {
      const np = p.series.pts[p.idx + 1];
      const nextDate = p.series.dates[p.idx + 1];
      if (!np || !nextDate) continue;
      const bench = spxChange.get(nextDate);
      if (bench == null) continue;
      const excess = np.changePct - bench;
      downSamples += 1;
      downExcess += excess;
      if (excess < 0) downHits += 1;
    }
  }
  const validation: UsBoardsOut["validation"] =
    evalDays > 0
      ? {
          evalDays,
          upSamples,
          upHitRate:
            upSamples > 0
              ? Math.round((upHits / upSamples) * 1000) / 10
              : null,
          upAvgExcess:
            upSamples > 0
              ? Math.round((upExcess / upSamples) * 100) / 100
              : null,
          downSamples,
          downHitRate:
            downSamples > 0
              ? Math.round((downHits / downSamples) * 1000) / 10
              : null,
          downAvgExcess:
            downSamples > 0
              ? Math.round((downExcess / downSamples) * 100) / 100
              : null,
        }
      : null;

  const value: UsBoardsOut = {
    ok: facts.length > 0,
    message:
      facts.length > 0
        ? "美股排行已計算"
        : "美股日線來源暫時無回應，請稍後再試。",
    tradeDate,
    sessionsUsed,
    benchmarkChangePct:
      benchmarkChangePct != null ? round2(benchmarkChangePct) : null,
    facts,
    up,
    down,
    validation,
  };
  if (value.ok && ruleState.loadError == null) {
    usBoardsCache = { key: cacheKey, at: Date.now(), value };
  }
  return value;
}

// ---------------------------------------------------------------------------
// US sector rotation （板塊頁美股版） — hybrid design (user-approved
// 2026-12-10): the 11 GICS sector SPDR ETFs are the skeleton (each
// backed by dozens to hundreds of stocks, so the rotation is a real
// sector signal), computed with the SAME rule as the Taiwan sector
// page — 1/5/20-session returns, relative strength vs the benchmark
// (here the S&P 500 instead of the TAIEX), and the same
// 強勢/轉強/轉弱/弱勢 category from the 5- and 20-session RS signs.
// The 13 individual stocks of the 14-ticker watchlist are mapped
// into their sectors and listed under each ETF with their own
// change %, signal light and 方法6 (QQQ, the Nasdaq-100 ETF, spans
// sectors and is deliberately not mapped to a single one)
// weekly expectation. The ETFs are display-only. There is no US
// institutional-investor flow source, so the 資金流向 section is
// not computed for the US view (the page states this).
// ---------------------------------------------------------------------------

const US_SECTOR_DEFS: Array<{ etf: string; name: string; members: string[] }> =
  [
    {
      etf: "XLK",
      name: "科技",
      members: ["NVDA", "QCOM", "AMD", "AVGO", "TSM", "MSFT", "AAPL", "FTNT"],
    },
    { etf: "XLC", name: "通訊服務", members: ["GOOGL", "META"] },
    { etf: "XLY", name: "非必需消費", members: ["AMZN", "TSLA"] },
    { etf: "XLV", name: "醫療", members: ["BIIB"] },
    { etf: "XLF", name: "金融", members: [] },
    { etf: "XLE", name: "能源", members: [] },
    { etf: "XLB", name: "原物料", members: [] },
    { etf: "XLI", name: "工業", members: [] },
    { etf: "XLU", name: "公用", members: [] },
    { etf: "XLP", name: "必需消費", members: [] },
    { etf: "XLRE", name: "房地產", members: [] },
  ];

const usSectorMemberOut = z.object({
  symbol: z.string(),
  name: z.string(),
  changePct: z.number().nullable(),
  light: usLightEnum,
  lightDate: z.string().nullable(),
  weekly: stockWeeklyOut.nullable(),
});

const usSectorRowOut = z.object({
  etf: z.string(),
  name: z.string(),
  close: z.number().nullable(),
  chg1d: z.number().nullable(),
  chg5d: z.number().nullable(),
  chg20d: z.number().nullable(),
  // Relative strength vs the S&P 500 over 5 / 20 sessions (pp).
  rs5: z.number().nullable(),
  rs20: z.number().nullable(),
  category: z.enum(["strong", "turningUp", "turningDown", "weak", "unknown"]),
  members: z.array(usSectorMemberOut),
});

export const usSectorsResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  tradeDate: z.string(),
  benchmark: z.object({
    chg1d: z.number().nullable(),
    chg5d: z.number().nullable(),
    chg20d: z.number().nullable(),
  }),
  counts: z.object({
    strong: z.number(),
    turningUp: z.number(),
    turningDown: z.number(),
    weak: z.number(),
  }),
  sectors: z.array(usSectorRowOut),
});

export type UsSectorsOut = z.infer<typeof usSectorsResponse>;

async function fetchUsSectorEtfBars(): Promise<Map<string, UsYearBar[]>> {
  // No bundle-level cache here either (architecture fix #3): the
  // per-symbol bar-store underneath fetchUsYearBars is the single
  // caching layer — this map is just the parallel fan-out.
  const map = new Map<string, UsYearBar[]>();
  await Promise.all(
    US_SECTOR_DEFS.map(async (def) => {
      try {
        map.set(def.etf, await fetchUsYearBars(def.etf));
      } catch {
        map.set(def.etf, []);
      }
    }),
  );
  return map;
}

export async function computeUsSectors(ctx: Ctx): Promise<UsSectorsOut> {
  const allParams = await loadMethodParams(ctx);
  const wp = allParams.weekly;
  const ruleState = await loadSignalRuleState(ctx, SIGNAL_MARKET);
  const [bundle, etfBars] = await Promise.all([
    fetchUsBarsBundle(),
    fetchUsSectorEtfBars(),
  ]);
  const nameBySymbol = new Map(US_WATCH_STOCKS.map((s) => [s.symbol, s.name]));
  // Completed sessions only (completedUsBars, the signal lights'
  // rule) for the benchmark, every sector ETF and every member:
  // today's intraday bar (before 16:00 ET) never enters chg1d /
  // chg5d / chg20d, RS, member changePct or tradeDate — the page
  // presents these as 收盤 figures.
  const spxCloses = completedUsBars(bundle.get(US_SPX_KEY) ?? []).bars.map(
    (b) => b.close,
  );
  const benchmark = {
    chg1d: pctBack(spxCloses, 1),
    chg5d: pctBack(spxCloses, 5),
    chg20d: pctBack(spxCloses, 20),
  };
  let tradeDate = "";
  const rows: UsSectorsOut["sectors"] = US_SECTOR_DEFS.map((def) => {
    const bars = completedUsBars(etfBars.get(def.etf) ?? []).bars;
    const closes = bars.map((b) => b.close);
    const lastBar = bars[bars.length - 1];
    if (lastBar && lastBar.date > tradeDate) tradeDate = lastBar.date;
    const chg1d = pctBack(closes, 1);
    const chg5d = pctBack(closes, 5);
    const chg20d = pctBack(closes, 20);
    const rs5 =
      chg5d != null && benchmark.chg5d != null
        ? round2(chg5d - benchmark.chg5d)
        : null;
    const rs20 =
      chg20d != null && benchmark.chg20d != null
        ? round2(chg20d - benchmark.chg20d)
        : null;
    const category: UsSectorsOut["sectors"][number]["category"] =
      rs5 == null || rs20 == null
        ? "unknown"
        : rs20 >= 0 && rs5 >= 0
          ? "strong"
          : rs20 < 0 && rs5 >= 0
            ? "turningUp"
            : rs20 >= 0 && rs5 < 0
              ? "turningDown"
              : "weak";
    const members = def.members.map((symbol) => {
      const memberBars = completedUsBars(bundle.get(symbol) ?? []).bars;
      const light = usLightFromBars(memberBars, ruleState);
      return {
        symbol,
        name: nameBySymbol.get(symbol) ?? symbol,
        changePct: pctBack(
          memberBars.map((b) => b.close),
          1,
        ),
        light: light.light,
        lightDate: light.date,
        weekly:
          memberBars.length > 0 ? usWeeklyFor(symbol, memberBars, wp) : null,
      };
    });
    return {
      etf: def.etf,
      name: def.name,
      close: lastBar ? round2(lastBar.close) : null,
      chg1d,
      chg5d,
      chg20d,
      rs5,
      rs20,
      category,
      members,
    };
  });
  const catRank: Record<UsSectorsOut["sectors"][number]["category"], number> =
    { strong: 0, turningUp: 1, turningDown: 2, weak: 3, unknown: 4 };
  rows.sort(
    (a, b) =>
      catRank[a.category] - catRank[b.category] ||
      (b.rs20 ?? -Infinity) - (a.rs20 ?? -Infinity),
  );
  return {
    ok: rows.some((r) => r.close != null),
    message:
      rows.some((r) => r.close != null)
        ? "美股板塊輪動已計算"
        : "美股板塊 ETF 日線來源暫時無回應，請稍後再試。",
    tradeDate,
    benchmark,
    counts: {
      strong: rows.filter((r) => r.category === "strong").length,
      turningUp: rows.filter((r) => r.category === "turningUp").length,
      turningDown: rows.filter((r) => r.category === "turningDown").length,
      weak: rows.filter((r) => r.category === "weak").length,
    },
    sectors: rows,
  };
}

// ---------------------------------------------------------------------------
// US factor screener （因子選股美股縮減版） — only the three families
// the Yahoo daily bars can honestly feed: 動能 (20/60/120-session
// returns), 波動 (ATR % and annualized 20-session historical
// volatility — lower volatility scores higher), 技術面 (RSI-14 and
// MACD from the same computeIndicatorSeries factory as the focus
// page, plus close vs MA20/MA60). 價值/品質/成長/新聞情緒 have no
// US source on this site and are not computed (the page says so).
// Scoring mirrors the Taiwan screener: each component is
// percentile-ranked across the 14 tickers, family scores average
// their components, and the composite is the caller's weighted mean
// over the families available per stock. Read-only research.
// ---------------------------------------------------------------------------

export const usFactorWeightsIn = z.object({
  momentum: z.number().min(0).max(100),
  volatility: z.number().min(0).max(100),
  technical: z.number().min(0).max(100),
});

export const DEFAULT_US_FACTOR_WEIGHTS: z.infer<typeof usFactorWeightsIn> = {
  momentum: 34,
  volatility: 33,
  technical: 33,
};

const usFactorRowOut = z.object({
  symbol: z.string(),
  name: z.string(),
  dataDate: z.string(),
  close: z.number().nullable(),
  changePct: z.number().nullable(),
  sessions: z.number(),
  mom20: z.number().nullable(),
  mom60: z.number().nullable(),
  mom120: z.number().nullable(),
  atr14: z.number().nullable(),
  atrPct: z.number().nullable(),
  hv20: z.number().nullable(),
  // 20-session average volume (shares) and traded value (USD).
  avgVolShares20: z.number().nullable(),
  avgValueUsd20: z.number().nullable(),
  rsi14: z.number().nullable(),
  macdDif: z.number().nullable(),
  macdDea: z.number().nullable(),
  macdHist: z.number().nullable(),
  ma20: z.number().nullable(),
  ma60: z.number().nullable(),
  vsMa20Pct: z.number().nullable(),
  vsMa60Pct: z.number().nullable(),
  familyScores: z.object({
    momentum: z.number().nullable(),
    volatility: z.number().nullable(),
    technical: z.number().nullable(),
  }),
  familiesUsed: z.array(z.string()),
  composite: z.number().nullable(),
  unavailable: z.array(z.string()),
});

export const usFactorScreenerResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  asOfDate: z.string(),
  weightsUsed: usFactorWeightsIn,
  rows: z.array(usFactorRowOut),
});

export type UsFactorScreenerOut = z.infer<typeof usFactorScreenerResponse>;
type UsFactorWeights = z.infer<typeof usFactorWeightsIn>;
type UsFactorRawRow = Omit<
  z.infer<typeof usFactorRowOut>,
  "familyScores" | "familiesUsed" | "composite" | "unavailable"
>;

export async function computeUsFactorScreener(
  weights: UsFactorWeights,
): Promise<UsFactorScreenerOut> {
  const bundle = await fetchUsBarsBundle();
  const rawRows: UsFactorRawRow[] = [];
  let asOfDate = "";
  for (const s of US_WATCH_STOCKS) {
    // Completed sessions only (completedUsBars, the signal
    // lights' rule): today's intraday bar (before 16:00 ET)
    // never enters the factor inputs, dataDate or asOfDate.
    const bars = completedUsBars(bundle.get(s.symbol) ?? []).bars;
    const fBars: FactorBar[] = bars.map((b) => ({
      date: b.date,
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
      volumeShares: b.volume,
      value: b.volume != null ? b.close * b.volume : null,
    }));
    const closes = fBars.map((b) => b.close);
    const n = closes.length;
    const last = n - 1;
    const close = n > 0 ? (closes[last] ?? null) : null;
    const dataDate = n > 0 ? (bars[last]?.date ?? "") : "";
    if (dataDate > asOfDate) asOfDate = dataDate;
    const prevClose = n >= 2 ? (closes[last - 1] ?? null) : null;
    const ret = (k: number): number | null => {
      if (last - k < 0 || close == null) return null;
      const base = closes[last - k] ?? 0;
      return base > 0 ? round2((close / base - 1) * 100) : null;
    };
    const atr = atr14Of(fBars);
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
    const volBars = fBars.filter((b) => b.volumeShares != null).slice(-20);
    let avgVolShares20: number | null = null;
    let avgValueUsd20: number | null = null;
    if (volBars.length >= 20) {
      avgVolShares20 = Math.round(
        volBars.reduce((sum, b) => sum + (b.volumeShares ?? 0), 0) /
          volBars.length,
      );
      avgValueUsd20 = Math.round(
        volBars.reduce(
          (sum, b) => sum + (b.value ?? b.close * (b.volumeShares ?? 0)),
          0,
        ) / volBars.length,
      );
    }
    rawRows.push({
      symbol: s.symbol,
      name: s.name,
      dataDate,
      close: close != null ? round2(close) : null,
      changePct:
        close != null && prevClose != null && prevClose > 0
          ? round2(((close - prevClose) / prevClose) * 100)
          : null,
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
      avgVolShares20,
      avgValueUsd20,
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
    });
  }

  const familyOf = (
    pick: (r: UsFactorRawRow) => Array<{ value: number | null; invert: boolean }>,
  ): Map<string, number | null> => {
    const first = rawRows[0];
    const template = first ? pick(first) : [];
    const componentMaps: Array<Map<string, number>> = [];
    for (let c = 0; c < template.length; c++) {
      componentMaps.push(
        percentileScores(
          rawRows.map((r) => ({
            symbol: r.symbol,
            value: pick(r)[c]?.value ?? null,
          })),
          template[c]?.invert ?? false,
        ),
      );
    }
    const out = new Map<string, number | null>();
    for (const r of rawRows) {
      out.set(
        r.symbol,
        meanOf(componentMaps.map((m) => m.get(r.symbol) ?? null)),
      );
    }
    return out;
  };
  const momentumMap = familyOf((r) => [
    { value: r.mom20, invert: false },
    { value: r.mom60, invert: false },
    { value: r.mom120, invert: false },
  ]);
  const volatilityMap = familyOf((r) => [
    { value: r.atrPct, invert: true },
    { value: r.hv20, invert: true },
  ]);
  const technicalMap = familyOf((r) => [
    { value: r.rsi14, invert: false },
    { value: r.macdHist, invert: false },
    { value: r.vsMa20Pct, invert: false },
    { value: r.vsMa60Pct, invert: false },
  ]);

  const rows: UsFactorScreenerOut["rows"] = rawRows.map((r) => {
    const scores = {
      momentum: momentumMap.get(r.symbol) ?? null,
      volatility: volatilityMap.get(r.symbol) ?? null,
      technical: technicalMap.get(r.symbol) ?? null,
    };
    let denom = 0;
    let numer = 0;
    const familiesUsed: string[] = [];
    for (const key of ["momentum", "volatility", "technical"] as const) {
      const score = scores[key];
      const w = weights[key];
      if (score != null && w > 0) {
        denom += w;
        numer += score * w;
        familiesUsed.push(key);
      }
    }
    const unavailable: string[] = [];
    if (r.mom120 == null)
      unavailable.push(`120 日動能（歷史僅 ${r.sessions} 個交易日）`);
    if (r.atr14 == null) unavailable.push("ATR（資料不足）");
    if (r.hv20 == null) unavailable.push("歷史波動率（資料不足）");
    if (r.avgVolShares20 == null) unavailable.push("流動性（成交量資料不足）");
    if (r.rsi14 == null) unavailable.push("技術指標（資料不足）");
    return {
      ...r,
      familyScores: scores,
      familiesUsed,
      composite: denom > 0 ? Math.round((numer / denom) * 10) / 10 : null,
      unavailable,
    };
  });
  rows.sort((a, b) => (b.composite ?? -1) - (a.composite ?? -1));
  return {
    ok: rows.some((r) => r.sessions > 0),
    message:
      rows.some((r) => r.sessions > 0)
        ? "美股因子 Pipeline 計算完成"
        : "美股日線來源暫時無回應，請稍後再試。",
    asOfDate,
    weightsUsed: weights,
    rows,
  };
}

const radarStockOut = z.object({
  code: z.string(),
  name: z.string(),
  market: z.enum(["listed", "otc"]),
  // Latest stored session's close / change % (null when the stock
  // had no close in the history store that session).
  close: z.number().nullable(),
  changePct: z.number().nullable(),
  // Daily three-party total net amount (NT$ 億）, aligned to dates;
  // null = stock absent from that session's reports or no close
  // available to convert shares to an amount.
  dailyYi: z.array(z.number().nullable()),
});

const radarSectorOut = z.object({
  id: z.string(),
  name: z.string(),
  categoryId: z.string(),
  members: z.array(z.string()),
  // Daily party-split net amounts (NT$ 億）, aligned to dates.
  foreignYi: z.array(z.number()),
  trustYi: z.array(z.number()),
  dealerYi: z.array(z.number()),
});

export const instRadarResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  // Session dates covered, ascending; the last one is the newest
  // session with institutional data stored.
  dates: z.array(z.string()),
  categories: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      sectorIds: z.array(z.string()),
    }),
  ),
  sectors: z.array(radarSectorOut),
  stocks: z.array(radarStockOut),
  // Constituent stock-days skipped because no close was available
  // to convert net shares into an amount (disclosed on the page).
  missingCloseDays: z.number(),
  updatedAt: z.string(),
});

export type InstRadar = z.infer<typeof instRadarResponse>;

function radarRound3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export async function computeInstRadar(ctx: Ctx): Promise<InstRadar> {
  const { sessions, days, message } = await ensureRadarData(ctx);
  const categories = RADAR_CATEGORIES.map((c) => ({
    id: c.id,
    name: c.name,
    sectorIds: c.sectors.map((s) => s.id),
  }));
  const emptySectors = RADAR_CATEGORIES.flatMap((c) =>
    c.sectors.map((s) => ({
      id: s.id,
      name: s.name,
      categoryId: c.id,
      members: [...s.members],
      foreignYi: [] as number[],
      trustYi: [] as number[],
      dealerYi: [] as number[],
    })),
  );
  // Only sessions with stored institutional data enter the series;
  // a gap day (report not yet published) is dropped, never filled
  // with zeros that would fake a flow reversal.
  const covered = sessions.filter((s) => days.has(s.date));
  if (covered.length < 26) {
    return {
      ok: false,
      message:
        covered.length === 0
          ? message
          : `三大法人資料目前只有 ${covered.length} 個交易日（需至少 26 日才能算近 5 日與前 20 日平均），回填完成後即可顯示。${message}`,
      dates: covered.map((s) => s.date),
      categories,
      sectors: emptySectors,
      stocks: [],
      missingCloseDays: 0,
      updatedAt: new Date().toISOString(),
    };
  }
  const dates = covered.map((s) => s.date);
  // Per-stock daily amounts. A stock-day without a close falls back
  // to that stock's most recent earlier close inside the window;
  // with no close at all the day is null (counted + disclosed).
  const stockMeta = new Map<
    string,
    { name: string; market: "listed" | "otc" }
  >();
  const dailyByCode = new Map<string, Array<number | null>>();
  const partyByCode = new Map<
    string,
    Array<[number, number, number] | null>
  >();
  let missingCloseDays = 0;
  for (const code of RADAR_MEMBER_CODES) {
    dailyByCode.set(code, new Array(dates.length).fill(null));
    partyByCode.set(code, new Array(dates.length).fill(null));
  }
  const lastClose = new Map<string, number>();
  covered.forEach((session, idx) => {
    const payload = days.get(session.date);
    if (!payload) return;
    for (const [code, tuple] of Object.entries(payload.stocks)) {
      const [foreign, trust, dealer, close, name, market] = tuple;
      if (!stockMeta.has(code) || idx === dates.length - 1) {
        stockMeta.set(code, { name, market });
      }
      const useClose = close ?? lastClose.get(code) ?? null;
      if (close != null) lastClose.set(code, close);
      if (useClose == null) {
        missingCloseDays += 1;
        continue;
      }
      const f = radarRound3((foreign * useClose) / 1e8);
      const t = radarRound3((trust * useClose) / 1e8);
      const d = radarRound3((dealer * useClose) / 1e8);
      const party = partyByCode.get(code);
      if (party) party[idx] = [f, t, d];
      const daily = dailyByCode.get(code);
      if (daily) daily[idx] = radarRound3(f + t + d);
    }
  });
  const latestSession = covered[covered.length - 1];
  // Latest available close per constituent inside the window: the
  // newest history session's OTC table can be missing (stored
  // before TPEx published), which must not blank every OTC close.
  const lastHist = new Map<string, HistStock>();
  for (const session of covered) {
    for (const code of RADAR_MEMBER_CODES) {
      const hist = session.listed.get(code) ?? session.otc.get(code);
      if (hist) lastHist.set(code, hist);
    }
  }
  const stocks: z.infer<typeof radarStockOut>[] = [];
  for (const code of RADAR_MEMBER_CODES) {
    const meta = stockMeta.get(code);
    const hist = lastHist.get(code);
    stocks.push({
      code,
      name: meta?.name || hist?.name || code,
      market: meta?.market ?? (latestSession?.otc.has(code) ? "otc" : "listed"),
      close: hist?.close ?? null,
      changePct: hist?.changePct ?? null,
      dailyYi: dailyByCode.get(code) ?? [],
    });
  }
  const sectors = RADAR_CATEGORIES.flatMap((c) =>
    c.sectors.map((s) => {
      const foreignYi = new Array<number>(dates.length).fill(0);
      const trustYi = new Array<number>(dates.length).fill(0);
      const dealerYi = new Array<number>(dates.length).fill(0);
      for (const code of s.members) {
        const party = partyByCode.get(code);
        if (!party) continue;
        party.forEach((p, idx) => {
          if (!p) return;
          foreignYi[idx] = radarRound3((foreignYi[idx] ?? 0) + p[0]);
          trustYi[idx] = radarRound3((trustYi[idx] ?? 0) + p[1]);
          dealerYi[idx] = radarRound3((dealerYi[idx] ?? 0) + p[2]);
        });
      }
      return {
        id: s.id,
        name: s.name,
        categoryId: c.id,
        members: [...s.members],
        foreignYi,
        trustYi,
        dealerYi,
      };
    }),
  );
  return {
    ok: true,
    message,
    dates,
    categories,
    sectors,
    stocks,
    missingCloseDays,
    updatedAt: new Date().toISOString(),
  };
}
