import {
  DEFAULT_STRATEGY_PARAMS,
  IndicatorFactory,
  barsFromRows,
  buildStrategySignals,
  computeStats,
  simulateBasketBuyHold,
  simulateBuyHold,
  simulateDca,
  simulateDividendReinvest,
  simulateFromSignals,
  simulateRebalance,
  simulateRotation,
  type Bars,
  type BasketSeries,
  type BlockedSignal,
  type CostSummary,
  type DividendRecord,
  type DrawdownEvent,
  type MultiSimResult,
  type PerfStats,
  type PortfolioLeg,
  type RealModeOptions,
  type SimOptions,
  type SimOrder,
  type SimResult,
  type SimTrade,
  type StrategyId,
  type StrategyParams,
  type TickKind,
} from "./engine";
import {
  STRATEGY_LABELS,
  STRATEGY_PARAM_LABELS,
  fetchOtcStrategyBars,
  loadStrategyBars,
} from "./market-strategy-bars";
import { beginnerListsData, instBoardsData, yearBoardsData } from "./market-board-queries";
import { computeInstData, updateInstRadar } from "./market-institutional-data";
import { computeMethodTrials } from "./market-method-trials";
import { computePredictionPreview } from "./market-prediction-preview";
import { computeUsMarket } from "./market-us-market";
import { doRefreshCalendar } from "./market-calendar-refresh";
import { doRefreshQuote } from "./market-quote-refresh";
import { etfCardsData } from "./market-etf-cards";
import { fetchStockDayMonth } from "./market-listed-bars";
import { loadSharedMarketSnapshot } from "./market-market-snapshot";
import { runChannelClose } from "./market-channel-trading";
import { sectorRotationData } from "./market-sector-rotation";
import { stockWeeklyData, taiexWeeklyData, usWeeklyData } from "./market-weekly-outlook";
import {
  type Ctx,
  z,
} from "./runtime";
import {
  NAME_BY_SYMBOL,
  OTC_SYMBOLS,
  WATCHLIST_STOCKS,
  dlGet,
  dlIsFresh,
  dlParse,
  dlPut,
  doRefreshMarket,
  fetchJson,
  loadMarket,
  taipeiNowParts,
} from "./shared-market-runtime";
import {
  fetchIndexOhlcWindow,
  tickKindOf,
  type CorpActionRow,
} from "./shared-backtest-model";
import {
  US_WATCH_STOCKS,
  cacheGet,
  cacheSet,
  normalizeYahooTicker,
  tzDateIso,
} from "./shared-international";
import {
  persistBacktestArchive,
  persistStrategyRun,
  type BacktestArchiveInput as ArchiveInput,
} from "./strategy-persistence";
import * as schema from "./schema";
import {
  eq,
  inArray,
  sql,
} from "drizzle-orm";
import {
  insertChunked,
  isoAddDays,
  marketTableData,
  type DailyBarInsert,
} from "./shared-etf-history";
import {
  loadStockDayMonthStats,
  monthIsComplete,
  refreshBatchResponse,
  warmMarketResponse,
  warmStepOut,
} from "./shared-focus-market";
import {
  buildHistory,
  computeStockBoards,
} from "./shared-market-boards";
import {
  loadMethodParams,
} from "./shared-model-params";
import {
  stockBoardsData,
} from "./shared-simulation-engine";

// Phase 4: stop-loss / take-profit is an exit overlay that can be
// attached to any signal strategy — not a template of its own. Its
// two parameters join a strategy's parameter list whenever the
// overlay is enabled, so grid search / walk-forward / robustness can
// sweep them like any other parameter.
const STOP_PARAM_LABELS: Array<{ key: keyof StrategyParams; label: string }> =
  [
    { key: "stopLossPct", label: "停損幅度（%）" },
    { key: "takeProfitPct", label: "停利幅度（%）" },
  ];

export const SIGNAL_STRATEGIES = new Set<StrategyId>([
  "ma_cross",
  "rsi",
  "macd",
  "bbands",
  "momentum",
  "mean_rev",
  "gp_model",
]);

export const MULTI_STRATEGIES = new Set<StrategyId>(["rotation", "rebalance"]);

export function paramLabelsFor(
  strategy: StrategyId,
  stopEnabled: boolean,
): Array<{ key: keyof StrategyParams; label: string }> {
  const base = STRATEGY_PARAM_LABELS[strategy];
  return stopEnabled && SIGNAL_STRATEGIES.has(strategy)
    ? [...base, ...STOP_PARAM_LABELS]
    : base;
}

/** Non-numeric strategy configuration shared by the four research
 *  actions: the stop overlay switch, DCA frequency, and the basket
 *  configuration for the two portfolio strategies. */
type StrategyConfig = {
  stopEnabled: boolean;
  dcaFreq: "monthly" | "weekly";
  basket: string[];
  weights: Array<{ symbol: string; weightPct: number }>;
  rebalanceFreq: "monthly" | "quarterly";
  /** Trading rules: odd-lot buys allowed (default false = whole
   *  lots, preserving pre-rules backtest numbers). */
  allowOddLot: boolean;
  /** Trading rules: use corporate-action-adjusted prices (default
   *  true); false = raw exchange prices. */
  useAdjusted: boolean;
  /** Layer 2 (real mode): master switch, default false — off means
   *  every simulator behaves exactly as before. */
  realMode: boolean;
  /** Real mode: commission discount multiplier (0.6 = 六折）. */
  feeDiscount: number;
  /** Real mode: fixed slippage, basis points. */
  slippageBps: number;
  /** Real mode: volume-share cap, % of the session's volume. */
  volumeLimitPct: number;
  /** Real mode: settlement rule — "loose" (default; sale proceeds
   *  usable for buys immediately, like most Taiwan brokers) or
   *  "strict" (T+2: proceeds usable two sessions after the sale). */
  settlementRule: "loose" | "strict";
};

export const DEFAULT_ROTATION_BASKET = ["0050", "0056", "00878", "00919", "006208"];
const DEFAULT_REBALANCE_WEIGHTS = [
  { symbol: "0050", weightPct: 60 },
  { symbol: "00679B", weightPct: 40 },
];

export function weightsMapOf(
  weights: Array<{ symbol: string; weightPct: number }>,
): Map<string, number> {
  return new Map(weights.map((w) => [w.symbol, w.weightPct / 100]));
}

// Grid-search prewarm for the OTC symbols: fetchOtcStrategyBars
// scans ~66 daily TPEx tables per symbol, and each table takes
// seconds to arrive, so broadcasting over the three OTC watchlist
// symbols one by one stacks three slow scans and can exceed the
// action time limit. The three symbols need the SAME day tables, so
// the grid handler first fetches each date once — in wider parallel
// batches, stopping as soon as every missing symbol has its 66
// sessions, mirroring fetchOtcStrategyBars' scan window and row
// parsing exactly — and stores the per-symbol bars in the same
// otcStrategyBarsCache the normal path reads. Best effort: on any
// failure nothing is stored and the normal per-symbol path runs.
export async function prewarmOtcGridBars(ctx: Ctx, symbols: string[]): Promise<void> {
  const wanted = symbols.filter((s) => OTC_SYMBOLS.has(s));
  if (wanted.length === 0) return;
  try {
    const marketSnap = await loadMarket(ctx);
    const latestIso = marketSnap?.tradeDate || taipeiNowParts().today;
    // fetchOtcStrategyBars is stored-first now and each TPEx day
    // table stores every OTC symbol at once, so prewarming is just
    // running the normal path per symbol (2026-12-23 入庫）.
    await Promise.all(
      wanted.map((s) => fetchOtcStrategyBars(s, latestIso).catch(() => [])),
    );
  } catch {
    // Best effort only — the normal per-symbol path still runs.
  }
}

/** Display shape for one corporate action (strategy responses). */
export function corpActionOut(a: CorpActionRow): {
  date: string;
  kind: string;
  label: string;
  detail: string;
  source: string;
} {
  return {
    date: a.actionDate,
    kind: a.kind,
    label:
      a.kind === "split"
        ? `股票分割 1 拆 ${a.ratio ?? "—"}`
        : "除息（現金股利）",
    detail:
      a.note ??
      (a.kind === "split"
        ? `比例 ${a.ratio ?? "—"}`
        : `每股 NT$${a.cashAmount ?? "—"}`),
    source: a.source,
  };
}
export const BASKET_HISTORY_NOTE =
  "組合標的逐日 OHLC：上市成分為證交所 STOCK_DAY 月報（已回補日線自 2023-01-01 起、0050 自 2017 年起）、櫃買成分 00679B 為 Yahoo Finance 日線回補自 2017-01-17（掛牌日）起並以櫃買中心每日收盤行情補齊近期、其他櫃買成分為櫃買中心每日收盤行情（近 66 個交易日），各標的以其實際資料範圍對齊";

// --- Seasonality analysis ---------------------------------------------------
// Monthly seasonality for the TAIEX and the watchlist stocks: per-
// calendar-month return statistics over complete years, plus an
// exhaustive search for the "hold only in these months" combination
// with the highest compounded return at each round-trip count
// (1 / 2 / 3 blocks of consecutive months per year; a block wraps the
// year boundary, so Nov–Feb counts as one round trip). Months outside
// the combination earn 0% (cash), no fees — the same zero-fee
// convention as the mantra ledger, disclosed on the page together
// with the overfitting warning.
// Sources: TAIEX month-end closes come from the durable index_history
// cache (TWSE MI_5MINS_HIST, 1999→) with Yahoo Finance ^TWII monthly
// bars filling any months the cache is missing (the TWSE tables fail
// intermittently); per-stock month closes come from Yahoo Finance
// monthly bars (adjclose — dividend/split-adjusted — falling back to
// close), one request per symbol, cached in memory for 12 hours. The
// current, still-incomplete month is excluded. Yahoo's monthly bars
// are not split-consistent across their whole history (0050, below),
// so every fetched series passes through repairMonthlyScaleBreaks
// before any return is computed from it.

type MonthClose = { ym: string; close: number };

type YahooMonthly = { months: MonthClose[]; repairNotes: string[] };

// Yahoo's monthly bars carry a scale seam where a later split was
// applied to only part of the history: 0050's series switches scale
// at 2014-01 — bars before it were never adjusted for the 2025 1:4
// split, bars from it on were (verified 2026-12-01 against TWSE
// STOCK_DAY: the 2014-02 month-end raw close is NT$58.30, exactly
// Yahoo's 14.575 × 4; the 2014-01 seam ratio is 0.2453, which
// fabricated a −75.47% month that poisoned every January statistic,
// the buy-and-hold total and the combination search). Repair rule: a
// month-over-month jump beyond ±40% whose implied factor snaps to a
// whole number (2–10, within 5%) and whose new level persists (the
// following month does not jump back by the same factor) is a scale
// seam, not a market move — rescale every earlier month by the
// snapped factor so all returns are computed on one scale. Genuine
// crash / rally months never snap to a whole-number factor (checked
// across the whole watchlist on 2026-12-01: the worst genuine months,
// e.g. 2891 2008-10 −44.8% and 2317 2000-01 −46.8%, sit 6–20% away
// from any integer factor) and are left untouched. Each repair is
// reported in repairNotes and disclosed on the page via sourceNote.
function repairMonthlyScaleBreaks(input: MonthClose[]): YahooMonthly {
  const months = input.map((m) => ({ ...m }));
  const notes: string[] = [];
  for (let i = 1; i < months.length; i++) {
    const prev = months[i - 1];
    const cur = months[i];
    if (!prev || !cur || prev.close <= 0 || cur.close <= 0) continue;
    const ratio = cur.close / prev.close;
    if (Math.abs(ratio - 1) <= 0.4) continue;
    const k = ratio > 1 ? ratio : 1 / ratio;
    const snapped = Math.round(k);
    if (snapped < 2 || snapped > 10) continue;
    if (Math.abs(k - snapped) / snapped > 0.05) continue;
    const next = months[i + 1];
    if (next && next.close > 0) {
      const back = next.close / cur.close;
      if (Math.abs(back - 1) > 0.4) {
        const kb = back > 1 ? back : 1 / back;
        if (Math.abs(kb - snapped) / snapped <= 0.05) continue;
      }
    }
    const mult = ratio > 1 ? snapped : 1 / snapped;
    for (let j = 0; j < i; j++) {
      const m = months[j];
      if (m) m.close *= mult;
    }
    notes.push(
      `資料校正：Yahoo 月線在 ${cur.ym} 前後有約 ${snapped} 倍的尺度斷點（分割調整不一致），${cur.ym} 之前的月收盤已換算至同一尺度`,
    );
  }
  return { months, repairNotes: notes };
}

const yahooMonthlyCache = new Map<
  string,
  { at: number; data: YahooMonthly }
>();
const YAHOO_MONTHLY_CACHE_MS = 12 * 60 * 60 * 1000;

async function fetchYahooMonthlyCloses(
  symbol: string,
): Promise<YahooMonthly> {
  const suffix = OTC_SYMBOLS.has(symbol) ? "TWO" : "TW";
  return fetchYahooMonthlyByTicker(`${symbol}.${suffix}`, symbol);
}

async function fetchYahooMonthlyByTicker(
  ticker: string,
  cacheKey: string,
): Promise<YahooMonthly> {
  const hit = cacheGet(yahooMonthlyCache, cacheKey);
  if (hit && Date.now() - hit.at < YAHOO_MONTHLY_CACHE_MS) return hit.data;
  // Stored raw month closes (2026-12-23 入庫）: repair runs at read
  // time, never stored. Completed months are final; the check
  // window is 12 h while the newest complete month is missing and
  // 7 days once stored through last month (adjclose restatement
  // after a dividend is picked up on that weekly recheck).
  const key = `yahoo-monthly:${normalizeYahooTicker(ticker)}`;
  const storedRow = await dlGet(key);
  const storedRaw = dlParse<MonthClose[]>(storedRow);
  if (storedRaw && storedRaw.length > 0 && dlIsFresh(storedRow)) {
    const data = repairMonthlyScaleBreaks(storedRaw);
    cacheSet(yahooMonthlyCache, cacheKey, { at: Date.now(), data }, 200);
    return data;
  }
  let rawMonths: MonthClose[];
  try {
    const payload = (await fetchJson(
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?range=max&interval=1mo`,
      20000,
    )) as {
      chart?: {
        result?: Array<{
          timestamp?: number[];
          indicators?: {
            quote?: Array<{ close?: Array<number | null> }>;
            adjclose?: Array<{ adjclose?: Array<number | null> }>;
          };
        }>;
      };
    };
    const result = payload.chart?.result?.[0];
    const stamps = result?.timestamp ?? [];
    const closes = result?.indicators?.quote?.[0]?.close ?? [];
    const adjs = result?.indicators?.adjclose?.[0]?.adjclose ?? [];
    const nowYm = taipeiNowParts().today.slice(0, 7);
    const byYm = new Map<string, number>();
    for (let i = 0; i < stamps.length; i++) {
      const ts = stamps[i];
      if (ts == null) continue;
      const adj = adjs[i];
      const raw = closes[i];
      const close =
        adj != null && Number.isFinite(adj) && adj > 0
          ? adj
          : raw != null && Number.isFinite(raw) && raw > 0
            ? raw
            : null;
      if (close == null) continue;
      const ym = tzDateIso(ts, "Asia/Taipei").slice(0, 7);
      if (ym >= nowYm) continue; // the current month has not ended yet
      byYm.set(ym, close);
    }
    rawMonths = [...byYm.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([ym, close]) => ({ ym, close }));
    if (rawMonths.length === 0 && storedRaw && storedRaw.length > 0) {
      rawMonths = storedRaw;
    }
  } catch (err) {
    if (storedRaw && storedRaw.length > 0) {
      const data = repairMonthlyScaleBreaks(storedRaw);
      cacheSet(yahooMonthlyCache, cacheKey, { at: Date.now(), data }, 200);
      return data;
    }
    throw err;
  }
  const data = repairMonthlyScaleBreaks(rawMonths);
  if (data.months.length > 0) {
    cacheSet(yahooMonthlyCache, cacheKey, { at: Date.now(), data }, 200);
    const nowYm = taipeiNowParts().today.slice(0, 7);
    const lastYm = rawMonths[rawMonths.length - 1]?.ym ?? "";
    const completeThroughLastMonth = lastYm !== "" && nextYm(lastYm) >= nowYm;
    await dlPut(
      key,
      "yahoo_monthly",
      rawMonths,
      "Yahoo Finance 月線",
      lastYm || null,
      completeThroughLastMonth
        ? 7 * 24 * 60 * 60 * 1000
        : YAHOO_MONTHLY_CACHE_MS,
    );
  }
  return data;
}

async function fetchIndexMonthlyCloses(ctx: Ctx): Promise<MonthClose[]> {
  const days = await fetchIndexOhlcWindow(
    ctx,
    "1999-01-01",
    taipeiNowParts().today,
  );
  // Days ascend, so the last write per year-month is the month-end close.
  const twse = new Map<string, number>();
  for (const d of days) twse.set(d.date.slice(0, 7), d.close);
  // The TWSE monthly tables fail intermittently (HiNetCDN 502s inside
  // the loader's parallel bursts), which can leave whole years
  // missing from the cache; Yahoo's ^TWII monthly bars — verified to
  // match the official month-end closes mid-series (2020-02: 11,292.17,
  // 2020-03: 9,708.06) — fill the gaps. TWSE values win wherever the
  // cache has them, which in practice covers the recent years,
  // including the latest month (Yahoo's newest complete monthly bar
  // can lag its final session).
  const yahoo = await fetchYahooMonthlyByTicker("^TWII", "^TWII").catch(
    () => ({ months: [] as MonthClose[], repairNotes: [] as string[] }),
  );
  const nowYm = taipeiNowParts().today.slice(0, 7);
  const merged = new Map<string, number>();
  for (const m of yahoo.months) {
    if (m.ym >= "1999-01" && m.ym < nowYm) merged.set(m.ym, m.close);
  }
  for (const [ym, close] of twse) {
    if (ym >= "1999-01" && ym < nowYm) merged.set(ym, close);
  }
  return [...merged.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([ym, close]) => ({ ym, close }));
}

function nextYm(ym: string): string {
  const y = Number(ym.slice(0, 4));
  const m = Number(ym.slice(5, 7));
  return m === 12
    ? `${y + 1}-01`
    : `${y}-${String(m + 1).padStart(2, "0")}`;
}

const seasonalityMonthStatOut = z.object({
  month: z.number(),
  samples: z.number(),
  avgPct: z.number().nullable(),
  medianPct: z.number().nullable(),
  winRatePct: z.number().nullable(),
  bestPct: z.number().nullable(),
  worstPct: z.number().nullable(),
  compoundPct: z.number().nullable(),
});

const seasonalityComboOut = z.object({
  months: z.array(z.number()),
  blocks: z.number(),
  tradesPerYear: z.number(),
  totalPct: z.number(),
  annualPct: z.number(),
  yearsBeatPct: z.number(),
  positiveYearsPct: z.number(),
  worstYearPct: z.number(),
});

export const seasonalityResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  symbol: z.string(),
  name: z.string(),
  isIndex: z.boolean(),
  sourceNote: z.string(),
  dataFrom: z.string().nullable(),
  dataTo: z.string().nullable(),
  completeYears: z.array(z.number()),
  monthStats: z.array(seasonalityMonthStatOut),
  yearRows: z.array(
    z.object({
      year: z.number(),
      months: z.array(z.number().nullable()),
      yearPct: z.number().nullable(),
    }),
  ),
  buyHold: z
    .object({ totalPct: z.number(), annualPct: z.number() })
    .nullable(),
  combos: z.array(seasonalityComboOut),
});
export type SeasonalityOut = z.infer<typeof seasonalityResponse>;

export async function computeSeasonality(
  ctx: Ctx,
  symbol: string,
  yearsBack: number,
): Promise<SeasonalityOut> {
  const isIndex = symbol === "t00";
  const name = isIndex
    ? "加權指數"
    : (NAME_BY_SYMBOL.get(symbol) ?? symbol);
  const fail = (message: string): SeasonalityOut => ({
    ok: false,
    message,
    symbol,
    name,
    isIndex,
    sourceNote: "",
    dataFrom: null,
    dataTo: null,
    completeYears: [],
    monthStats: [],
    yearRows: [],
    buyHold: null,
    combos: [],
  });
  if (!isIndex && !NAME_BY_SYMBOL.has(symbol)) {
    return fail(`標的「${symbol}」不在 ${WATCHLIST_STOCKS.length} 檔觀察名單內。`);
  }
  const fetched = isIndex
    ? {
        months: await fetchIndexMonthlyCloses(ctx),
        repairNotes: [] as string[],
      }
    : await fetchYahooMonthlyCloses(symbol);
  const months = fetched.months;
  if (months.length < 13) {
    return fail(
      `「${name}」的月線資料不足（僅 ${months.length} 個月），無法計算季節性。`,
    );
  }
  // Monthly returns, only across consecutive months.
  type MonthReturn = { year: number; month: number; ret: number };
  const rets: MonthReturn[] = [];
  for (let i = 1; i < months.length; i++) {
    const prev = months[i - 1];
    const cur = months[i];
    if (!prev || !cur || nextYm(prev.ym) !== cur.ym || prev.close <= 0) {
      continue;
    }
    rets.push({
      year: Number(cur.ym.slice(0, 4)),
      month: Number(cur.ym.slice(5, 7)),
      ret: cur.close / prev.close - 1,
    });
  }
  // Complete years = all 12 monthly returns present.
  const byYear = new Map<number, Map<number, number>>();
  for (const r of rets) {
    let y = byYear.get(r.year);
    if (!y) {
      y = new Map();
      byYear.set(r.year, y);
    }
    y.set(r.month, r.ret);
  }
  const allComplete = [...byYear.entries()]
    .filter(([, m]) => m.size === 12)
    .map(([y]) => y)
    .sort((a, b) => a - b);
  const completeYears =
    yearsBack > 0 ? allComplete.slice(-yearsBack) : allComplete;
  if (completeYears.length === 0) {
    return fail(
      `「${name}」沒有完整的 12 個月年度資料（上市時間太短），無法計算季節性。`,
    );
  }
  const yearSet = new Set(completeYears);
  const winRets = rets.filter((r) => yearSet.has(r.year));

  const pct = (frac: number): number => Math.round(frac * 10000) / 100;
  const monthStats: SeasonalityOut["monthStats"] = [];
  for (let m = 1; m <= 12; m++) {
    const vals = winRets
      .filter((r) => r.month === m)
      .map((r) => r.ret)
      .sort((a, b) => a - b);
    if (vals.length === 0) {
      monthStats.push({
        month: m,
        samples: 0,
        avgPct: null,
        medianPct: null,
        winRatePct: null,
        bestPct: null,
        worstPct: null,
        compoundPct: null,
      });
      continue;
    }
    const mid = Math.floor(vals.length / 2);
    const median =
      vals.length % 2 === 1
        ? (vals[mid] ?? 0)
        : ((vals[mid - 1] ?? 0) + (vals[mid] ?? 0)) / 2;
    monthStats.push({
      month: m,
      samples: vals.length,
      avgPct: pct(vals.reduce((s, v) => s + v, 0) / vals.length),
      medianPct: pct(median),
      winRatePct: pct(vals.filter((v) => v > 0).length / vals.length),
      bestPct: pct(vals[vals.length - 1] ?? 0),
      worstPct: pct(vals[0] ?? 0),
      compoundPct: pct(vals.reduce((s, v) => s * (1 + v), 1) - 1),
    });
  }

  const yearRows: SeasonalityOut["yearRows"] = completeYears.map((y) => {
    const ym = byYear.get(y);
    const cells: Array<number | null> = [];
    let yearFrac: number | null = null;
    if (ym) {
      let acc = 1;
      for (let m = 1; m <= 12; m++) {
        const r = ym.get(m);
        cells.push(r == null ? null : pct(r));
        if (r != null) acc *= 1 + r;
      }
      yearFrac = acc - 1;
    } else {
      for (let m = 1; m <= 12; m++) cells.push(null);
    }
    return {
      year: y,
      months: cells,
      yearPct: yearFrac == null ? null : pct(yearFrac),
    };
  });

  const bhYearFrac = new Map<number, number>();
  let bhTotal = 1;
  for (const y of completeYears) {
    const ym = byYear.get(y);
    if (!ym) continue;
    let acc = 1;
    for (let m = 1; m <= 12; m++) acc *= 1 + (ym.get(m) ?? 0);
    bhYearFrac.set(y, acc - 1);
    bhTotal *= acc;
  }
  const nYears = completeYears.length;
  const buyHold = {
    totalPct: pct(bhTotal - 1),
    annualPct: pct(Math.pow(bhTotal, 1 / nYears) - 1),
  };

  // Exhaustive subset search: for each round-trip count (circular
  // blocks of consecutive months), the subset with the highest
  // compounded return over the window's complete years.
  const combos: SeasonalityOut["combos"] = [];
  if (nYears >= 3) {
    const bestByBlocks = new Map<
      number,
      { mask: number; total: number; yearFracs: number[] }
    >();
    for (let mask = 1; mask < 4096; mask++) {
      let pop = 0;
      let blocks = 0;
      for (let m = 0; m < 12; m++) {
        if (mask & (1 << m)) {
          pop++;
          const prevBit = mask & (1 << ((m + 11) % 12));
          if (!prevBit) blocks++;
        }
      }
      if (pop === 12 || pop > 8 || blocks < 1 || blocks > 3) continue;
      let total = 1;
      const yearFracs: number[] = [];
      for (const y of completeYears) {
        const ym = byYear.get(y);
        if (!ym) continue;
        let acc = 1;
        for (let m = 1; m <= 12; m++) {
          if (mask & (1 << (m - 1))) acc *= 1 + (ym.get(m) ?? 0);
        }
        yearFracs.push(acc - 1);
        total *= acc;
      }
      const cur = bestByBlocks.get(blocks);
      if (!cur || total > cur.total) {
        bestByBlocks.set(blocks, { mask, total, yearFracs });
      }
    }
    for (const blocks of [1, 2, 3]) {
      const best = bestByBlocks.get(blocks);
      if (!best) continue;
      const comboMonths: number[] = [];
      for (let m = 1; m <= 12; m++) {
        if (best.mask & (1 << (m - 1))) comboMonths.push(m);
      }
      const beat = best.yearFracs.filter(
        (f, i) => f > (bhYearFrac.get(completeYears[i] ?? 0) ?? 0),
      ).length;
      combos.push({
        months: comboMonths,
        blocks,
        tradesPerYear: blocks * 2,
        totalPct: pct(best.total - 1),
        annualPct: pct(Math.pow(best.total, 1 / nYears) - 1),
        yearsBeatPct: pct(beat / Math.max(1, best.yearFracs.length)),
        positiveYearsPct: pct(
          best.yearFracs.filter((f) => f > 0).length /
            Math.max(1, best.yearFracs.length),
        ),
        worstYearPct: pct(Math.min(...best.yearFracs)),
      });
    }
  }

  return {
    ok: true,
    message:
      nYears >= 3
        ? ""
        : `完整年度僅 ${nYears} 年（少於 3 年），只列每月統計，不做最佳組合搜尋。`,
    symbol,
    name,
    isIndex,
    sourceNote:
      (isIndex
        ? "加權指數月末收盤：證交所發行量加權股價指數歷史資料（MI_5MINS_HIST）快取為主，缺月以 Yahoo Finance ^TWII 月線補齊；價格指數不含配息"
        : "個股月末收盤：Yahoo Finance 月線還原收盤（adjclose，含配息與分割調整；證交所無還原股價與長歷史月線公開來源，依資料來源政策此項保留 Yahoo）") +
      (fetched.repairNotes.length > 0
        ? `；${fetched.repairNotes.join("；")}`
        : ""),
    dataFrom: months[0]?.ym ?? null,
    dataTo: months[months.length - 1]?.ym ?? null,
    completeYears,
    monthStats,
    yearRows,
    buyHold,
    combos,
  };
}

const strategyStatsOut = z.object({
  startDate: z.string(),
  endDate: z.string(),
  periodDays: z.number(),
  tradingDays: z.number(),
  startValue: z.number(),
  endValue: z.number(),
  totalReturnPct: z.number(),
  annualReturnPct: z.number().nullable(),
  benchmarkReturnPct: z.number().nullable(),
  maxDrawdownPct: z.number(),
  maxDrawdownDays: z.number(),
  totalTrades: z.number(),
  winRatePct: z.number().nullable(),
  bestTradePct: z.number().nullable(),
  worstTradePct: z.number().nullable(),
  avgWinPct: z.number().nullable(),
  avgLossPct: z.number().nullable(),
  profitFactor: z.number().nullable(),
  expectancy: z.number().nullable(),
  sharpe: z.number().nullable(),
  sortino: z.number().nullable(),
  calmar: z.number().nullable(),
  omega: z.number().nullable(),
});

// Layer 2 (real mode): the order log and cost summary shared by the
// strategy responses. Empty / null whenever real mode was off.
const strategyOrderOut = z.object({
  signalDate: z.string(),
  date: z.string(),
  symbol: z.string().nullable(),
  side: z.enum(["buy", "sell"]),
  status: z.enum(["filled", "partial", "unfilled", "pending"]),
  orderedShares: z.number(),
  filledShares: z.number(),
  refPrice: z.number().nullable(),
  price: z.number().nullable(),
  amount: z.number(),
  commission: z.number(),
  tax: z.number(),
  slippageCost: z.number(),
  reason: z.string(),
  note: z.string(),
});

const strategyCostOut = z.object({
  totalCommission: z.number(),
  totalTax: z.number(),
  totalSlippage: z.number(),
  totalCosts: z.number(),
  grossProfit: z.number(),
  netProfit: z.number(),
  grossReturnPct: z.number(),
  netReturnPct: z.number(),
  costSharePct: z.number().nullable(),
  settledCashEnd: z.number(),
  unsettledCashEnd: z.number(),
});

type StrategyCostOut = z.infer<typeof strategyCostOut>;

export function orderToOut(o: SimOrder): z.infer<typeof strategyOrderOut> {
  const r2 = (v: number): number => Math.round(v * 100) / 100;
  return {
    signalDate: o.signalDate,
    date: o.date,
    symbol: o.symbol,
    side: o.side,
    status: o.status,
    orderedShares: Math.round(o.orderedShares * 10000) / 10000,
    filledShares: Math.round(o.filledShares * 10000) / 10000,
    refPrice: o.refPrice == null ? null : r2(o.refPrice),
    price: o.price == null ? null : r2(o.price),
    amount: r2(o.amount),
    commission: r2(o.commission),
    tax: r2(o.tax),
    slippageCost: r2(o.slippageCost),
    reason: o.reason,
    note: o.note,
  };
}

export function costsToOut(c: CostSummary | null): StrategyCostOut | null {
  if (!c) return null;
  const r2 = (v: number): number => Math.round(v * 100) / 100;
  const r4 = (v: number): number => Math.round(v * 10000) / 10000;
  return {
    totalCommission: r2(c.totalCommission),
    totalTax: r2(c.totalTax),
    totalSlippage: r2(c.totalSlippage),
    totalCosts: r2(c.totalCosts),
    grossProfit: r2(c.grossProfit),
    netProfit: r2(c.netProfit),
    grossReturnPct: r4(c.grossReturnPct),
    netReturnPct: r4(c.netReturnPct),
    costSharePct: c.costSharePct == null ? null : r4(c.costSharePct),
    settledCashEnd: r2(c.settledCashEnd),
    unsettledCashEnd: r2(c.unsettledCashEnd),
  };
}

// ---------------------------------------------------------------------------
// FinRL-style multi-objective reward (evaluation layer only — this is
// NOT a trained model and there is no RL training anywhere in this
// artifact; it scores an already-computed backtest run):
//
//   Reward = 年化報酬
//          − 回撤權重 × 最大回撤（幅度）
//          − 波動權重 × 年化波動率
//          − 成本權重 × 交易成本占比（真實模式實際成本 ÷ 初始資金；
//            真實模式關閉時此項為 0）
//          − 換手權重 × 年化換手率（期間總成交金額 ÷ 平均組合價值，年化）
//          ＋ 現金流權重 × 年化股息現金流占比（持有期間實際收到的
//            股息現金 ÷ 初始資金，年化）
//
// Every input comes from the run's own engine outputs (equity curve,
// trades / legs / order log, real-mode cost summary) plus the
// calendar's own ex-dividend records (loadDividendRecords) — no new
// data source. Symbols without dividend records contribute 0 cash
// flow (never estimated); the TAIEX index has no dividends. The
// reward is an ADDITIONAL score: no existing performance figure is
// recomputed or changed by it.
// ---------------------------------------------------------------------------

type RewardWeights = {
  drawdown: number;
  volatility: number;
  cost: number;
  turnover: number;
  cashflow: number;
};

const DEFAULT_REWARD_WEIGHTS: RewardWeights = {
  drawdown: 1,
  volatility: 0.5,
  cost: 1,
  turnover: 0.5,
  cashflow: 1,
};

/** Optional reward-weight request fields shared by the four
 *  research actions. Defaults are the brief's starting point
 *  (drawdown 1.0 / volatility 0.5 / cost 1.0 / turnover 0.5 /
 *  cashflow 1.0) — a starting point only, not backtest-validated. */
export const rewardWeightsArg = {
  rewardDrawdownWeight: z.number().min(0).max(10).optional(),
  rewardVolatilityWeight: z.number().min(0).max(10).optional(),
  rewardCostWeight: z.number().min(0).max(10).optional(),
  rewardTurnoverWeight: z.number().min(0).max(10).optional(),
  rewardCashflowWeight: z.number().min(0).max(10).optional(),
};

export function rewardWeightsFromArgs(args: {
  rewardDrawdownWeight?: number;
  rewardVolatilityWeight?: number;
  rewardCostWeight?: number;
  rewardTurnoverWeight?: number;
  rewardCashflowWeight?: number;
}): RewardWeights {
  return {
    drawdown: args.rewardDrawdownWeight ?? DEFAULT_REWARD_WEIGHTS.drawdown,
    volatility:
      args.rewardVolatilityWeight ?? DEFAULT_REWARD_WEIGHTS.volatility,
    cost: args.rewardCostWeight ?? DEFAULT_REWARD_WEIGHTS.cost,
    turnover: args.rewardTurnoverWeight ?? DEFAULT_REWARD_WEIGHTS.turnover,
    cashflow: args.rewardCashflowWeight ?? DEFAULT_REWARD_WEIGHTS.cashflow,
  };
}

/** One executed fill, normalized across the engine's result shapes
 *  (single-symbol trades, real-mode order log, basket legs). */
type RewardFill = {
  date: string;
  symbol: string;
  side: "buy" | "sell";
  shares: number;
  amount: number;
};

/** Fills of a single-symbol run: the real-mode order log when it
 *  exists (exact filled amounts incl. partial fills), otherwise the
 *  trade list (entry fill + exit fill per trade). */
export function rewardFillsFromSim(sim: SimResult, defaultSymbol: string): RewardFill[] {
  if (sim.orders.length > 0) {
    return sim.orders
      .filter((o) => o.filledShares > 0 && o.date !== "")
      .map((o) => ({
        date: o.date,
        symbol: o.symbol ?? defaultSymbol,
        side: o.side,
        shares: o.filledShares,
        amount: o.amount,
      }));
  }
  const fills: RewardFill[] = [];
  for (const t of sim.trades) {
    fills.push({
      date: t.entryDate,
      symbol: t.symbol ?? defaultSymbol,
      side: "buy",
      shares: t.shares,
      amount: t.shares * t.entryPrice,
    });
    if (!t.open && t.exitDate != null && t.exitPrice != null) {
      fills.push({
        date: t.exitDate,
        symbol: t.symbol ?? defaultSymbol,
        side: "sell",
        shares: t.shares,
        amount: t.shares * t.exitPrice,
      });
    }
  }
  return fills;
}

/** Fills of a basket run: the real-mode order log when present,
 *  otherwise the leg list. */
export function rewardFillsFromMulti(sim: MultiSimResult): RewardFill[] {
  if (sim.orders.length > 0) {
    return sim.orders
      .filter((o) => o.filledShares > 0 && o.date !== "")
      .map((o) => ({
        date: o.date,
        symbol: o.symbol ?? "",
        side: o.side,
        shares: o.filledShares,
        amount: o.amount,
      }));
  }
  return sim.legs.map((l) => ({
    date: l.date,
    symbol: l.symbol,
    side: l.side,
    shares: l.shares,
    amount: l.amount,
  }));
}

/**
 * Dividend cash actually received inside [from, to], from the
 * calendar's ex-dividend records and the run's own fills. Entitlement
 * convention (matches the ex-date mechanics): shares bought strictly
 * before the ex-date count; shares sold strictly before the ex-date
 * no longer count (a sale executed AT the ex-date's open was still
 * held at the record close). Symbols with no records contribute 0 —
 * nothing is estimated.
 */
function rewardDividendCash(
  fills: RewardFill[],
  recordsBySymbol: Map<string, DividendRecord[]>,
  from: string,
  to: string,
): number {
  let total = 0;
  for (const [symbol, records] of recordsBySymbol) {
    const symFills = fills.filter((f) => f.symbol === symbol);
    if (symFills.length === 0) continue;
    for (const rec of records) {
      if (rec.date < from || rec.date > to) continue;
      let held = 0;
      for (const f of symFills) {
        if (f.date < rec.date) {
          held += f.side === "buy" ? f.shares : -f.shares;
        }
      }
      if (held > 0) total += held * rec.amountPerShare;
    }
  }
  return total;
}

export type RewardCalc = {
  /** The reward score, as a fraction (0.12 = 12 points). */
  score: number;
  annReturn: number;
  drawdown: number;
  volatility: number;
  costRatio: number;
  costApplied: boolean;
  turnoverAnn: number;
  tradedAmount: number;
  cashflowAnn: number;
  dividendCash: number;
  weights: RewardWeights;
};

/**
 * Scores one finished run. Annualization uses the run's own trading
 * days (252/year), exactly like the engine's other annualized
 * figures. Returns null when the run is too short to annualize
 * (< 2 sessions) or has no positive starting value — the UI then
 * shows —／待更新 instead of a fabricated score.
 */
function computeReward(args: {
  stats: PerfStats;
  equity: Float64Array;
  initCash: number;
  realMode: boolean;
  costs: CostSummary | null;
  tradedAmount: number;
  dividendCash: number;
  weights: RewardWeights;
}): RewardCalc | null {
  const { stats, equity, initCash, weights } = args;
  const n = stats.tradingDays;
  if (n < 2 || !(initCash > 0) || !(stats.startValue > 0)) return null;
  const annReturn =
    stats.endValue > 0
      ? Math.pow(stats.endValue / stats.startValue, 252 / n) - 1
      : -1;
  // Annualized volatility from the equity curve's daily returns —
  // the same return column computeStats builds (day 0 vs initCash).
  const rets: number[] = [];
  for (let i = 0; i < equity.length; i++) {
    const prev = i === 0 ? initCash : (equity[i - 1] ?? initCash);
    const cur = equity[i] ?? initCash;
    rets.push(prev > 0 ? cur / prev - 1 : 0);
  }
  let volatility = 0;
  if (rets.length >= 2) {
    const mean = rets.reduce((s, r) => s + r, 0) / rets.length;
    const variance =
      rets.reduce((s, r) => s + (r - mean) * (r - mean), 0) /
      (rets.length - 1);
    volatility = Math.sqrt(Math.max(0, variance)) * Math.sqrt(252);
  }
  const drawdown = Math.abs(stats.maxDrawdownPct) / 100;
  const costRatio =
    args.realMode && args.costs ? args.costs.totalCosts / initCash : 0;
  let avgEquity = 0;
  for (let i = 0; i < equity.length; i++) avgEquity += equity[i] ?? 0;
  avgEquity = equity.length > 0 ? avgEquity / equity.length : 0;
  const turnoverPeriod =
    avgEquity > 0 ? args.tradedAmount / avgEquity : 0;
  const turnoverAnn = turnoverPeriod * (252 / n);
  const cashflowAnn = (args.dividendCash / initCash) * (252 / n);
  const score =
    annReturn -
    weights.drawdown * drawdown -
    weights.volatility * volatility -
    weights.cost * costRatio -
    weights.turnover * turnoverAnn +
    weights.cashflow * cashflowAnn;
  return {
    score,
    annReturn,
    drawdown,
    volatility,
    costRatio,
    costApplied: args.realMode,
    turnoverAnn,
    tradedAmount: args.tradedAmount,
    cashflowAnn,
    dividendCash: args.dividendCash,
    weights,
  };
}

/** Convenience wrapper: fills → traded amount + dividend cash →
 *  reward, for one single-symbol or basket run. When the run is the
 *  dividend-reinvestment simulation, its own totalDividends (the
 *  cash it actually credited) is authoritative for the cash-flow
 *  term instead of the fills reconstruction. */
export function rewardForRun(args: {
  stats: PerfStats;
  equity: Float64Array;
  initCash: number;
  realMode: boolean;
  costs: CostSummary | null;
  fills: RewardFill[];
  recordsBySymbol: Map<string, DividendRecord[]>;
  from: string;
  to: string;
  weights: RewardWeights;
  simTotalDividends?: number | null;
}): RewardCalc | null {
  const tradedAmount = args.fills.reduce((s, f) => s + f.amount, 0);
  const dividendCash =
    args.simTotalDividends != null
      ? args.simTotalDividends
      : rewardDividendCash(args.fills, args.recordsBySymbol, args.from, args.to);
  return computeReward({
    stats: args.stats,
    equity: args.equity,
    initCash: args.initCash,
    realMode: args.realMode,
    costs: args.costs,
    tradedAmount,
    dividendCash,
    weights: args.weights,
  });
}

/** The dividend-reinvestment simulation's own credited dividend
 *  total, when the run's result carries one (structural check — the
 *  shared SimResult type does not declare it). */
export function simDividendsOf(sim: SimResult): number | null {
  const v = (sim as { totalDividends?: unknown }).totalDividends;
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

const rewardOut = z.object({
  /** Reward score in percentage points (百分點）. */
  score: z.number(),
  annReturnPct: z.number(),
  /** Max drawdown magnitude, positive %. */
  drawdownPct: z.number(),
  drawdownPenalty: z.number(),
  volatilityPct: z.number(),
  volatilityPenalty: z.number(),
  /** Real-mode actual costs ÷ initial cash, % (0 when off). */
  costPct: z.number(),
  costPenalty: z.number(),
  /** Whether real mode was on (the cost term's basis). */
  costApplied: z.boolean(),
  /** Annualized turnover, %. */
  turnoverPct: z.number(),
  turnoverPenalty: z.number(),
  /** Total traded amount inside the window, NT$. */
  tradedAmount: z.number(),
  /** Annualized dividend-cash ratio, %. */
  cashflowPct: z.number(),
  cashflowBonus: z.number(),
  /** Dividend cash actually received inside the window, NT$. */
  dividendCash: z.number(),
  weights: z.object({
    drawdown: z.number(),
    volatility: z.number(),
    cost: z.number(),
    turnover: z.number(),
    cashflow: z.number(),
  }),
});

type RewardOut = z.infer<typeof rewardOut>;

export function rewardToOut(r: RewardCalc | null): RewardOut | null {
  if (!r) return null;
  const p = (v: number): number => Math.round(v * 10000) / 100;
  const m = (v: number): number => Math.round(v * 100) / 100;
  return {
    score: p(r.score),
    annReturnPct: p(r.annReturn),
    drawdownPct: p(r.drawdown),
    drawdownPenalty: p(r.weights.drawdown * r.drawdown),
    volatilityPct: p(r.volatility),
    volatilityPenalty: p(r.weights.volatility * r.volatility),
    costPct: p(r.costRatio),
    costPenalty: p(r.weights.cost * r.costRatio),
    costApplied: r.costApplied,
    turnoverPct: p(r.turnoverAnn),
    turnoverPenalty: p(r.weights.turnover * r.turnoverAnn),
    tradedAmount: m(r.tradedAmount),
    cashflowPct: p(r.cashflowAnn),
    cashflowBonus: p(r.weights.cashflow * r.cashflowAnn),
    dividendCash: m(r.dividendCash),
    weights: { ...r.weights },
  };
}

export const strategyBacktestResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  symbol: z.string(),
  name: z.string(),
  isIndex: z.boolean(),
  strategy: z.string(),
  strategyLabel: z.string(),
  paramsUsed: z.array(
    z.object({ key: z.string(), label: z.string(), value: z.number() }),
  ),
  historyNote: z.string(),
  dataFrom: z.string().nullable(),
  dataTo: z.string().nullable(),
  runFrom: z.string().nullable(),
  runTo: z.string().nullable(),
  sessions: z.number(),
  dates: z.array(z.string()),
  opens: z.array(z.number()),
  highs: z.array(z.number()),
  lows: z.array(z.number()),
  closes: z.array(z.number()),
  overlays: z.array(
    z.object({
      key: z.string(),
      label: z.string(),
      panel: z.enum(["price", "osc"]),
      values: z.array(z.number().nullable()),
    }),
  ),
  equity: z.array(z.number()),
  benchmarkEquity: z.array(z.number()),
  // Drawdown analysis (phase 3): per-bar drawdown % of the strategy
  // equity, the top-10 deepest drawdown episodes, and the underwater
  // summary. Empty / null when the run failed.
  drawdown: z.array(z.number()),
  drawdownEvents: z.array(
    z.object({
      startDate: z.string(),
      troughDate: z.string(),
      recoveryDate: z.string().nullable(),
      depthPct: z.number(),
      durationDays: z.number(),
      underwaterDays: z.number(),
    }),
  ),
  drawdownSummary: z
    .object({
      maxDrawdownPct: z.number(),
      longestUnderwaterDays: z.number(),
      underwaterPct: z.number(),
      eventCount: z.number(),
    })
    .nullable(),
  trades: z.array(
    z.object({
      entryIndex: z.number(),
      entryDate: z.string(),
      entryPrice: z.number(),
      exitIndex: z.number().nullable(),
      exitDate: z.string().nullable(),
      exitPrice: z.number().nullable(),
      shares: z.number(),
      pnl: z.number().nullable(),
      returnPct: z.number().nullable(),
      open: z.boolean(),
      // Phase 4: basket strategies tag each trade with its symbol;
      // the stop overlay tags its exits. Null for plain signal runs.
      symbol: z.string().nullable(),
      exitReason: z.string().nullable(),
    }),
  ),
  // Phase 4: order-level record for the portfolio strategies
  // (rotation switches and rebalance adjustments).
  portfolioTrades: z.array(
    z.object({
      date: z.string(),
      symbol: z.string(),
      name: z.string(),
      side: z.enum(["buy", "sell"]),
      shares: z.number(),
      price: z.number(),
      amount: z.number(),
      reason: z.string(),
    }),
  ),
  // Phase 4: dividend reinvestment detail + the honest coverage
  // statement for the calendar's dividend records.
  dividendEvents: z.array(
    z.object({
      date: z.string(),
      amountPerShare: z.number(),
      sharesHeld: z.number(),
      cashAmount: z.number(),
      reinvestDate: z.string().nullable(),
      reinvestPrice: z.number().nullable(),
      reinvestShares: z.number(),
    }),
  ),
  dividendCoverage: z
    .object({
      recordsTotal: z.number(),
      recordsInWindow: z.number(),
      coverageFrom: z.string().nullable(),
      coverageTo: z.string().nullable(),
      totalDividends: z.number(),
      note: z.string(),
    })
    .nullable(),
  // Phase 4: DCA totals (null for other strategies).
  totalInvested: z.number().nullable(),
  investedReturnPct: z.number().nullable(),
  // Trading rules layer: the symbol's corporate-action list (splits
  // + cash dividends from the corporate_actions table), whether this
  // run's prices were adjusted by them, the odd-lot mode echo, and
  // the signals the ±10% price limit kept from executing.
  corporateActions: z.array(
    z.object({
      date: z.string(),
      kind: z.string(),
      label: z.string(),
      detail: z.string(),
      source: z.string(),
    }),
  ),
  priceAdjusted: z.boolean(),
  oddLotAllowed: z.boolean(),
  // Layer 2: whether real mode was on for this run, its order log
  // and its cost summary (empty / null when off).
  realMode: z.boolean(),
  orders: z.array(strategyOrderOut),
  costs: strategyCostOut.nullable(),
  blockedSignals: z.array(
    z.object({
      signalDate: z.string(),
      executeDate: z.string(),
      side: z.enum(["buy", "sell"]),
      reason: z.enum(["limit_up", "limit_down"]),
      limitPrice: z.number(),
      signalClose: z.number(),
    }),
  ),
  stats: strategyStatsOut.nullable(),
  benchmarkStats: strategyStatsOut.nullable(),
  // FinRL-style multi-objective reward breakdown for the strategy
  // run (null when the run failed or is too short to annualize).
  reward: rewardOut.nullable(),
  // 回測存檔： the archive row id when this run was archived for
  // the 回測比較 page (null when archive:false — the page's
  // automatic first run / drill-in re-runs — or when the archive
  // write failed), plus a plain-language note saying which.
  archiveId: z.number().nullable(),
  archiveNote: z.string(),
  // Set only when the strategy order-book write failed (the
  // backtest figures themselves are unaffected).
  ledgerWarning: z.string().optional(),
});

export type StrategyBacktestOut = z.infer<typeof strategyBacktestResponse>;

export function statsToOut(s: PerfStats): z.infer<typeof strategyStatsOut> {
  const r2 = (v: number | null): number | null =>
    v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100;
  const r4 = (v: number | null): number | null =>
    v == null || !Number.isFinite(v) ? null : Math.round(v * 10000) / 10000;
  return {
    startDate: s.startDate,
    endDate: s.endDate,
    periodDays: s.periodDays,
    tradingDays: s.tradingDays,
    startValue: Math.round(s.startValue * 100) / 100,
    endValue: Math.round(s.endValue * 100) / 100,
    totalReturnPct: r2(s.totalReturnPct) ?? 0,
    annualReturnPct: r2(s.annualReturnPct),
    benchmarkReturnPct: r2(s.benchmarkReturnPct),
    maxDrawdownPct: r2(s.maxDrawdownPct) ?? 0,
    maxDrawdownDays: s.maxDrawdownDays,
    totalTrades: s.totalTrades,
    winRatePct: r2(s.winRatePct),
    bestTradePct: r2(s.bestTradePct),
    worstTradePct: r2(s.worstTradePct),
    avgWinPct: r2(s.avgWinPct),
    avgLossPct: r2(s.avgLossPct),
    profitFactor: r4(s.profitFactor),
    expectancy:
      s.expectancy == null || !Number.isFinite(s.expectancy)
        ? null
        : Math.round(s.expectancy * 100) / 100,
    sharpe: r4(s.sharpe),
    sortino: r4(s.sortino),
    calmar: r4(s.calmar),
    omega: r4(s.omega),
  };
}

// Drawdown output helpers (phase 3): round to 2 decimals, and pick
// the 10 deepest episodes (shallowest-last order is depth ascending,
// i.e. most negative first).
export function r2num(v: number): number {
  return Math.round(v * 100) / 100;
}

export function ddTopEvents(events: DrawdownEvent[]): Array<{
  startDate: string;
  troughDate: string;
  recoveryDate: string | null;
  depthPct: number;
  durationDays: number;
  underwaterDays: number;
}> {
  return [...events]
    .sort((a, b) => a.depthPct - b.depthPct)
    .slice(0, 10)
    .map((e) => ({ ...e, depthPct: r2num(e.depthPct) }));
}

// ---------------------------------------------------------------------------
// 參數網格搜尋 (grid search, phase 2 of the vectorbt-style research
// engine) — runGridSearch broadcasts one strategy over the cross
// product of (symbols x parameter combinations): bars are loaded once
// per symbol through the same loadStrategyBars pipeline, indicator
// columns are shared across combinations through the indicator
// factory cache, and every combination is simulated + scored with
// the same engine pieces as runStrategyBacktest. One run is capped
// at GRID_LIMIT combinations; above the cap the action refuses with
// a message asking for a smaller grid instead of running partially.
// When exactly one symbol and exactly two swept parameters are
// given, the response also carries a heatmap matrix of the sort
// metric (x = second swept parameter, y = first, in strategy order).
// Read-only like runStrategyBacktest: writes nothing, touches no
// other track.
// ---------------------------------------------------------------------------

export const GRID_LIMIT = 1000;

export const PARAM_RANGES: Record<
  keyof StrategyParams,
  { min: number; max: number; integer: boolean }
> = {
  fastPeriod: { min: 2, max: 120, integer: true },
  slowPeriod: { min: 3, max: 250, integer: true },
  rsiPeriod: { min: 2, max: 50, integer: true },
  rsiEntry: { min: 5, max: 50, integer: true },
  rsiExit: { min: 50, max: 95, integer: true },
  macdFast: { min: 2, max: 60, integer: true },
  macdSlow: { min: 3, max: 120, integer: true },
  macdSignal: { min: 2, max: 50, integer: true },
  bbPeriod: { min: 5, max: 120, integer: true },
  bbMult: { min: 0.5, max: 4, integer: false },
  dcaAmount: { min: 100, max: 10000000, integer: true },
  momentumPeriod: { min: 2, max: 250, integer: true },
  mrPeriod: { min: 2, max: 250, integer: true },
  mrThreshold: { min: 0.5, max: 50, integer: false },
  stopLossPct: { min: 0.5, max: 50, integer: false },
  takeProfitPct: { min: 0.5, max: 200, integer: false },
  rotationPeriod: { min: 5, max: 250, integer: true },
  gpEntry: { min: 50, max: 95, integer: true },
  gpExit: { min: 5, max: 50, integer: true },
};

const gridParamSpec = z.object({
  mode: z.enum(["fixed", "sweep"]),
  value: z.number().optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  step: z.number().positive().optional(),
});
type GridParamSpec = z.infer<typeof gridParamSpec>;

export const gridSortBySchema = z.enum([
  "totalReturn",
  "sharpe",
  "profitFactor",
  "maxDrawdown",
  "reward",
]);
export type GridSortBy = z.infer<typeof gridSortBySchema>;

export const GRID_SORT_LABELS: Record<GridSortBy, string> = {
  totalReturn: "總報酬率",
  sharpe: "Sharpe Ratio",
  profitFactor: "獲利因子",
  maxDrawdown: "最大回撤（越小越好）",
  reward: "獎勵分數",
};

export function gridMetricValue(s: PerfStats, sortBy: GridSortBy): number | null {
  const v =
    sortBy === "totalReturn"
      ? s.totalReturnPct
      : sortBy === "sharpe"
        ? s.sharpe
        : sortBy === "profitFactor"
          ? s.profitFactor
          : s.maxDrawdownPct;
  return v != null && Number.isFinite(v) ? v : null;
}

export function expandGridParam(
  key: keyof StrategyParams,
  label: string,
  spec: GridParamSpec | undefined,
): { values: number[] } | { error: string } {
  const range = PARAM_RANGES[key];
  const round = (v: number): number =>
    range.integer ? Math.round(v) : Math.round(v * 10000) / 10000;
  if (!spec || spec.mode === "fixed") {
    const v = spec?.value ?? DEFAULT_STRATEGY_PARAMS[key];
    if (!Number.isFinite(v) || v < range.min || v > range.max) {
      return {
        error: `參數「${label}」的固定值 ${v} 超出允許範圍 ${range.min}–${range.max}，請調整後再試。`,
      };
    }
    return { values: [round(v)] };
  }
  const { min, max, step } = spec;
  if (min == null || max == null || step == null) {
    return {
      error: `參數「${label}」選擇掃描時需要最小值、最大值與步進。`,
    };
  }
  if (step <= 0) {
    return { error: `參數「${label}」的步進必須大於 0。` };
  }
  if (min > max) {
    return {
      error: `參數「${label}」的最小值不可大於最大值。`,
    };
  }
  if (min < range.min || max > range.max) {
    return {
      error: `參數「${label}」的掃描範圍須在 ${range.min}–${range.max} 之間。`,
    };
  }
  const count = Math.floor((max - min) / step + 1e-9) + 1;
  if (count > 250) {
    return {
      error: `參數「${label}」掃描共 ${count} 個值，過多；請加大步進或縮小範圍。`,
    };
  }
  const values: number[] = [];
  for (let i = 0; i < count; i++) {
    const v = round(min + i * step);
    if (values[values.length - 1] !== v) values.push(v);
  }
  return { values };
}

export const gridSearchResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  strategy: z.string(),
  strategyLabel: z.string(),
  sortBy: z.string(),
  sortLabel: z.string(),
  limit: z.number(),
  totalCombos: z.number(),
  combosRun: z.number(),
  elapsedMs: z.number(),
  rows: z.array(
    z.object({
      symbol: z.string(),
      name: z.string(),
      isIndex: z.boolean(),
      params: z.array(
        z.object({ key: z.string(), label: z.string(), value: z.number() }),
      ),
      runFrom: z.string(),
      runTo: z.string(),
      sessions: z.number(),
      stats: strategyStatsOut,
      // Layer 2: the combination's cost summary (null when real
      // mode was off).
      costs: strategyCostOut.nullable(),
      // FinRL-style reward score for this combination, in
      // percentage points (null when too short to annualize).
      rewardScore: z.number().nullable(),
    }),
  ),
  heatmap: z
    .object({
      xKey: z.string(),
      xLabel: z.string(),
      yKey: z.string(),
      yLabel: z.string(),
      xValues: z.array(z.number()),
      yValues: z.array(z.number()),
      cells: z.array(z.array(z.number().nullable())),
    })
    .nullable(),
  skipped: z.array(
    z.object({ symbol: z.string(), name: z.string(), message: z.string() }),
  ),
});

export type GridSearchOut = z.infer<typeof gridSearchResponse>;

// ---------------------------------------------------------------------------
// Walk-Forward 驗證 + 穩健性測試 (phase 3 of the vectorbt-style
// research engine) — runWalkForward rolls through the history in
// consecutive windows: each window first picks the best parameter
// combination on its TRAIN slice (the same grid expansion + sort
// metrics as runGridSearch), then runs that combination on the
// following TEST slice untouched by the selection. The out-of-sample
// equity curve stitches the test slices' equity together (each test
// slice starts from the running chained value). runRobustnessCheck
// takes one parameter set and re-runs the single backtest for every
// neighbouring combination (each parameter at ±1 and ±2 grid steps,
// the steps being the grid search's step definitions, supplied by
// the caller or defaulted below), reporting the performance range,
// the full neighbour table and a sensitivity conclusion. Both are
// read-only like the other strategy actions: they write nothing and
// touch no other track.
// ---------------------------------------------------------------------------

export const WF_WINDOW_LIMIT = 60;
export const ROBUSTNESS_LIMIT = 200;

// Default neighbour steps per parameter — the grid search's step
// definitions (client GRID_DEFAULT_SPECS). The caller may pass its
// own steps; these are the fallback.
export const PARAM_STEPS: Record<keyof StrategyParams, number> = {
  fastPeriod: 5,
  slowPeriod: 10,
  rsiPeriod: 7,
  rsiEntry: 5,
  rsiExit: 5,
  macdFast: 4,
  macdSlow: 5,
  macdSignal: 2,
  bbPeriod: 5,
  bbMult: 0.5,
  dcaAmount: 5000,
  momentumPeriod: 5,
  mrPeriod: 5,
  mrThreshold: 1,
  stopLossPct: 2,
  takeProfitPct: 5,
  rotationPeriod: 10,
  gpEntry: 5,
  gpExit: 5,
};

export const gridParamsArg = z
  .object({
    fastPeriod: gridParamSpec.optional(),
    slowPeriod: gridParamSpec.optional(),
    rsiPeriod: gridParamSpec.optional(),
    rsiEntry: gridParamSpec.optional(),
    rsiExit: gridParamSpec.optional(),
    macdFast: gridParamSpec.optional(),
    macdSlow: gridParamSpec.optional(),
    macdSignal: gridParamSpec.optional(),
    bbPeriod: gridParamSpec.optional(),
    bbMult: gridParamSpec.optional(),
    dcaAmount: gridParamSpec.optional(),
    momentumPeriod: gridParamSpec.optional(),
    mrPeriod: gridParamSpec.optional(),
    mrThreshold: gridParamSpec.optional(),
    stopLossPct: gridParamSpec.optional(),
    takeProfitPct: gridParamSpec.optional(),
    rotationPeriod: gridParamSpec.optional(),
    gpEntry: gridParamSpec.optional(),
    gpExit: gridParamSpec.optional(),
  })
  .optional();

/** The strategy enum shared by all research actions (phase 4: the
 *  full 11-template library; gp_model added 2026-12-01 as the 12th —
 *  方法1's technical sub-model as a trading rule; stop-loss /
 *  take-profit is an overlay, not a template). */
export const strategyEnum = z.enum([
  "ma_cross",
  "rsi",
  "macd",
  "bbands",
  "buyhold",
  "dca",
  "momentum",
  "mean_rev",
  "rotation",
  "rebalance",
  "dividend",
  "gp_model",
]);

/** Flat optional numeric parameters shared by the single backtest,
 *  robustness and comparison requests. */
export const flatParamsArg = {
  fastPeriod: z.number().int().min(2).max(120).optional(),
  slowPeriod: z.number().int().min(3).max(250).optional(),
  rsiPeriod: z.number().int().min(2).max(50).optional(),
  rsiEntry: z.number().int().min(5).max(50).optional(),
  rsiExit: z.number().int().min(50).max(95).optional(),
  macdFast: z.number().int().min(2).max(60).optional(),
  macdSlow: z.number().int().min(3).max(120).optional(),
  macdSignal: z.number().int().min(2).max(50).optional(),
  bbPeriod: z.number().int().min(5).max(120).optional(),
  bbMult: z.number().min(0.5).max(4).optional(),
  dcaAmount: z.number().int().min(100).max(10000000).optional(),
  momentumPeriod: z.number().int().min(2).max(250).optional(),
  mrPeriod: z.number().int().min(2).max(250).optional(),
  mrThreshold: z.number().min(0.5).max(50).optional(),
  stopLossPct: z.number().min(0.5).max(50).optional(),
  takeProfitPct: z.number().min(0.5).max(200).optional(),
  rotationPeriod: z.number().int().min(5).max(250).optional(),
  gpEntry: z.number().int().min(50).max(95).optional(),
  gpExit: z.number().int().min(5).max(50).optional(),
};

/** Non-numeric strategy configuration shared by the research
 *  requests (all optional; defaults applied in the handlers). */
export const strategyConfigArg = {
  stopEnabled: z.boolean().optional(),
  dcaFreq: z.enum(["monthly", "weekly"]).optional(),
  basket: z.array(z.string().min(1).max(10)).min(2).max(21).optional(),
  weights: z
    .array(
      z.object({
        symbol: z.string().min(1).max(10),
        weightPct: z.number().min(1).max(99),
      }),
    )
    .min(2)
    .max(5)
    .optional(),
  rebalanceFreq: z.enum(["monthly", "quarterly"]).optional(),
  allowOddLot: z.boolean().optional(),
  useAdjusted: z.boolean().optional(),
  realMode: z.boolean().optional(),
  feeDiscount: z.number().min(0).max(1).optional(),
  slippageBps: z.number().min(0).max(1000).optional(),
  volumeLimitPct: z.number().min(0.01).max(100).optional(),
  settlementRule: z.enum(["loose", "strict"]).optional(),
};

export function configFromArgs(args: {
  stopEnabled?: boolean;
  dcaFreq?: "monthly" | "weekly";
  basket?: string[];
  weights?: Array<{ symbol: string; weightPct: number }>;
  rebalanceFreq?: "monthly" | "quarterly";
  allowOddLot?: boolean;
  useAdjusted?: boolean;
  realMode?: boolean;
  feeDiscount?: number;
  slippageBps?: number;
  volumeLimitPct?: number;
  settlementRule?: "loose" | "strict";
}): StrategyConfig {
  return {
    stopEnabled: args.stopEnabled ?? false,
    dcaFreq: args.dcaFreq ?? "monthly",
    basket: args.basket ?? [...DEFAULT_ROTATION_BASKET],
    weights: args.weights ?? DEFAULT_REBALANCE_WEIGHTS.map((w) => ({ ...w })),
    rebalanceFreq: args.rebalanceFreq ?? "monthly",
    allowOddLot: args.allowOddLot ?? false,
    useAdjusted: args.useAdjusted ?? true,
    realMode: args.realMode ?? false,
    feeDiscount: args.feeDiscount ?? 0.6,
    slippageBps: args.slippageBps ?? 5,
    volumeLimitPct: args.volumeLimitPct ?? 2.5,
    settlementRule: args.settlementRule ?? "loose",
  };
}

/** The engine's real-mode options for a run, or null when the
 *  master switch is off (the default — behavior unchanged). */
export function realModeOf(config: StrategyConfig): RealModeOptions | null {
  if (!config.realMode) return null;
  return {
    feeDiscount: config.feeDiscount,
    slippageBps: config.slippageBps,
    volumeLimitPct: config.volumeLimitPct,
    settlementRule: config.settlementRule,
  };
}

export function paramsFromFlatArgs(args: {
  fastPeriod?: number;
  slowPeriod?: number;
  rsiPeriod?: number;
  rsiEntry?: number;
  rsiExit?: number;
  macdFast?: number;
  macdSlow?: number;
  macdSignal?: number;
  bbPeriod?: number;
  bbMult?: number;
  dcaAmount?: number;
  momentumPeriod?: number;
  mrPeriod?: number;
  mrThreshold?: number;
  stopLossPct?: number;
  takeProfitPct?: number;
  rotationPeriod?: number;
  gpEntry?: number;
  gpExit?: number;
}): StrategyParams {
  const p: StrategyParams = { ...DEFAULT_STRATEGY_PARAMS };
  for (const key of Object.keys(DEFAULT_STRATEGY_PARAMS) as Array<
    keyof StrategyParams
  >) {
    const v = args[key];
    if (v != null) p[key] = v;
  }
  return p;
}

export type GridExpansion = {
  key: keyof StrategyParams;
  label: string;
  values: number[];
  swept: boolean;
};

/** Expands a strategy's parameter grid exactly like runGridSearch. */
export function expandStrategyGrid(
  strategy: StrategyId,
  paramsArg: z.infer<typeof gridParamsArg>,
  stopEnabled = false,
): { expansions: GridExpansion[]; combos: StrategyParams[] } | { error: string } {
  const expansions: GridExpansion[] = [];
  for (const p of paramLabelsFor(strategy, stopEnabled)) {
    const spec = paramsArg?.[p.key];
    const exp = expandGridParam(p.key, p.label, spec);
    if ("error" in exp) return { error: exp.error };
    expansions.push({
      key: p.key,
      label: p.label,
      values: exp.values,
      swept: spec?.mode === "sweep",
    });
  }
  let combos: StrategyParams[] = [{ ...DEFAULT_STRATEGY_PARAMS }];
  for (const exp of expansions) {
    const next: StrategyParams[] = [];
    for (const c of combos) {
      for (const v of exp.values) next.push({ ...c, [exp.key]: v });
    }
    combos = next;
  }
  return { expansions, combos };
}

export function paramsUsedOf(
  expansions: GridExpansion[],
  params: StrategyParams,
): Array<{ key: string; label: string; value: number }> {
  return expansions.map((e) => ({
    key: e.key,
    label: e.label,
    value: params[e.key],
  }));
}

export function paramsKeyOf(
  expansions: GridExpansion[],
  params: StrategyParams,
): string {
  return expansions.map((e) => `${e.key}=${params[e.key]}`).join("|");
}

/** Slices a Bars column set to [start, end) — a window's own series. */
export function sliceBars(bars: Bars, start: number, end: number): Bars {
  return {
    dates: bars.dates.slice(start, end),
    open: bars.open.slice(start, end),
    high: bars.high.slice(start, end),
    low: bars.low.slice(start, end),
    close: bars.close.slice(start, end),
    volume: bars.volume?.slice(start, end),
  };
}

/**
 * Runs one (strategy, params) over one bar window through the same
 * engine path as the single backtest: signals are built over the
 * full warmup-inclusive series and sliced to the window, the window
 * starts flat, and stats are computed against the window's own
 * buy-and-hold benchmark. Phase 4: also dispatches the two
 * order-schedule strategies (DCA, dividend reinvestment) and passes
 * the stop overlay into the signal simulation when enabled.
 */
export function runWindowBacktest(args: {
  factory: IndicatorFactory;
  seriesKey: string;
  uptoBars: Bars;
  winBars: Bars;
  runStart: number;
  strategy: StrategyId;
  params: StrategyParams;
  opts: {
    initCash: number;
    lotSize: number;
    feeRate: number;
    allowOddLot?: boolean;
    tickKind?: TickKind | null;
    realMode?: RealModeOptions | null;
  };
  config?: { stopEnabled?: boolean; dcaFreq?: "monthly" | "weekly" };
  dividends?: DividendRecord[];
}): {
  stats: PerfStats;
  equity: Float64Array;
  costs: CostSummary | null;
  /** Layer 4: the full simulation result, so the order book /
   *  position recorder can derive this run's executions. Purely
   *  additive — stats / equity / costs are computed exactly as
   *  before. */
  sim: SimResult;
} {
  const bench = simulateBuyHold(args.winBars, args.opts);
  const benchStats = (equity: Float64Array, closedTrades: SimTrade[]) =>
    computeStats({
      dates: args.winBars.dates,
      equity,
      initCash: args.opts.initCash,
      closedTrades,
      benchmarkEquity: bench.equity,
    });
  if (args.strategy === "buyhold") {
    return {
      stats: benchStats(bench.equity, bench.trades.filter((t) => !t.open)),
      equity: bench.equity,
      costs: bench.costs,
      sim: bench,
    };
  }
  if (args.strategy === "dca") {
    const sim = simulateDca(args.winBars, {
      ...args.opts,
      amount: args.params.dcaAmount,
      freq: args.config?.dcaFreq ?? "monthly",
    });
    return { stats: benchStats(sim.equity, []), equity: sim.equity, costs: sim.costs, sim };
  }
  if (args.strategy === "dividend") {
    const sim = simulateDividendReinvest(
      args.winBars,
      args.dividends ?? [],
      args.opts,
    );
    return { stats: benchStats(sim.equity, []), equity: sim.equity, costs: sim.costs, sim };
  }
  const signals = buildStrategySignals(
    args.factory,
    args.seriesKey,
    args.uptoBars,
    args.strategy,
    args.params,
  );
  const simOpts: SimOptions = {
    ...args.opts,
    firstPrevClose:
      args.runStart > 0
        ? (args.uptoBars.close[args.runStart - 1] ?? undefined)
        : undefined,
    ...(args.config?.stopEnabled
      ? {
          stopLossPct: args.params.stopLossPct,
          takeProfitPct: args.params.takeProfitPct,
        }
      : {}),
  };
  const sim = simulateFromSignals(
    args.winBars,
    signals.entries.slice(args.runStart),
    signals.exits.slice(args.runStart),
    simOpts,
  );
  return {
    stats: benchStats(sim.equity, sim.trades.filter((t) => !t.open)),
    equity: sim.equity,
    costs: sim.costs,
    sim,
  };
}

// --- Multi-symbol (rotation / rebalance) plumbing -------------------------

export type BasketLoad = {
  series: BasketSeries[];
  /** Union of the members' session dates inside [from, to]. */
  axis: string[];
  /** Data span across all loaded member rows. */
  dataFrom: string | null;
  dataTo: string | null;
  names: Map<string, string>;
};

export async function loadBasket(
  ctx: Ctx,
  symbols: string[],
  fromIso: string,
  toIso: string,
  adjustMode: "full" | "splitOnly" | "none" = "full",
): Promise<BasketLoad> {
  const series: BasketSeries[] = [];
  const names = new Map<string, string>();
  const axisSet = new Set<string>();
  let dataFrom: string | null = null;
  let dataTo: string | null = null;
  for (const symbol of symbols) {
    const loaded = await loadStrategyBars(ctx, symbol, fromIso, toIso, adjustMode);
    names.set(symbol, loaded.name);
    const rows = loaded.rows;
    if (rows.length > 0) {
      const firstDate = rows[0]?.date ?? null;
      const lastDate = rows[rows.length - 1]?.date ?? null;
      if (firstDate && (dataFrom === null || firstDate < dataFrom)) {
        dataFrom = firstDate;
      }
      if (lastDate && (dataTo === null || lastDate > dataTo)) {
        dataTo = lastDate;
      }
    }
    for (const r of rows) {
      if (r.date >= fromIso && r.date <= toIso) axisSet.add(r.date);
    }
    series.push({
      symbol,
      bars: barsFromRows(rows),
      tickKind: tickKindOf(symbol),
    });
  }
  return {
    series,
    axis: [...axisSet].sort(),
    dataFrom,
    dataTo,
    names,
  };
}

/** Runs one portfolio strategy (rotation / rebalance) over one axis
 *  window: the members' full bar series supply the warmup, the axis
 *  slice is the trading window, and the benchmark is the same basket
 *  bought and held (equal weights for rotation, target weights for
 *  rebalancing). */
export function runMultiWindow(args: {
  basket: BasketLoad;
  axisDates: string[];
  strategy: StrategyId;
  params: StrategyParams;
  config: StrategyConfig;
  opts: {
    initCash: number;
    lotSize: number;
    feeRate: number;
    realMode?: RealModeOptions | null;
  };
}): { stats: PerfStats; equity: Float64Array; sim: MultiSimResult } {
  const { axisDates } = args;
  let sim: MultiSimResult;
  let bench: { equity: Float64Array };
  if (args.strategy === "rotation") {
    sim = simulateRotation(args.basket.series, axisDates, {
      ...args.opts,
      lookback: args.params.rotationPeriod,
    });
    bench = simulateBasketBuyHold(
      args.basket.series,
      axisDates,
      null,
      args.opts,
    );
  } else {
    const weights = weightsMapOf(args.config.weights);
    sim = simulateRebalance(
      args.basket.series,
      axisDates,
      weights,
      args.config.rebalanceFreq,
      args.opts,
    );
    bench = simulateBasketBuyHold(
      args.basket.series,
      axisDates,
      weights,
      args.opts,
    );
  }
  const stats = computeStats({
    dates: axisDates,
    equity: sim.equity,
    initCash: args.opts.initCash,
    closedTrades: sim.closedTrades,
    benchmarkEquity: bench.equity,
  });
  return { stats, equity: sim.equity, sim };
}

const wfWindowOut = z.object({
  index: z.number(),
  trainFrom: z.string(),
  trainTo: z.string(),
  testFrom: z.string(),
  testTo: z.string(),
  bestParams: z.array(
    z.object({ key: z.string(), label: z.string(), value: z.number() }),
  ),
  trainReturnPct: z.number(),
  testReturnPct: z.number(),
  testSharpe: z.number().nullable(),
  testMaxDrawdownPct: z.number(),
  testTrades: z.number(),
  // Layer 2: the test slice's cost summary (null when real mode
  // was off).
  costs: strategyCostOut.nullable(),
});

export const walkForwardResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  symbol: z.string(),
  name: z.string(),
  isIndex: z.boolean(),
  strategy: z.string(),
  strategyLabel: z.string(),
  sortBy: z.string(),
  sortLabel: z.string(),
  historyNote: z.string(),
  dataFrom: z.string().nullable(),
  dataTo: z.string().nullable(),
  runFrom: z.string().nullable(),
  runTo: z.string().nullable(),
  trainDays: z.number(),
  testDays: z.number(),
  stepDays: z.number(),
  windowLimit: z.number(),
  combosPerWindow: z.number(),
  elapsedMs: z.number(),
  windows: z.array(wfWindowOut),
  summary: z
    .object({
      windowCount: z.number(),
      oosTotalReturnPct: z.number(),
      avgWindowReturnPct: z.number(),
      /** Mean of the test windows' FinRL-style reward scores, in
       *  percentage points (null when no window could be scored). */
      avgRewardScore: z.number().nullable(),
      profitableWindowPct: z.number(),
      stableParams: z.array(
        z.object({ key: z.string(), label: z.string(), value: z.number() }),
      ),
      stableParamsLabel: z.string(),
      stableCount: z.number(),
    })
    .nullable(),
  oosDates: z.array(z.string()),
  oosEquity: z.array(z.number()),
});

export type WalkForwardOut = z.infer<typeof walkForwardResponse>;

export const robustnessResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  symbol: z.string(),
  name: z.string(),
  isIndex: z.boolean(),
  strategy: z.string(),
  strategyLabel: z.string(),
  historyNote: z.string(),
  dataFrom: z.string().nullable(),
  dataTo: z.string().nullable(),
  runFrom: z.string().nullable(),
  runTo: z.string().nullable(),
  sessions: z.number(),
  elapsedMs: z.number(),
  baseParams: z.array(
    z.object({ key: z.string(), label: z.string(), value: z.number() }),
  ),
  base: z
    .object({
      totalReturnPct: z.number(),
      sharpe: z.number().nullable(),
      maxDrawdownPct: z.number(),
      profitFactor: z.number().nullable(),
      winRatePct: z.number().nullable(),
      totalTrades: z.number(),
    })
    .nullable(),
  rows: z.array(
    z.object({
      params: z.array(
        z.object({ key: z.string(), label: z.string(), value: z.number() }),
      ),
      isBase: z.boolean(),
      totalReturnPct: z.number(),
      sharpe: z.number().nullable(),
      maxDrawdownPct: z.number(),
      profitFactor: z.number().nullable(),
      winRatePct: z.number().nullable(),
      totalTrades: z.number(),
    }),
  ),
  summary: z
    .object({
      combos: z.number(),
      returnBest: z.number(),
      returnWorst: z.number(),
      returnMedian: z.number(),
      sharpeBest: z.number().nullable(),
      sharpeWorst: z.number().nullable(),
      sharpeMedian: z.number().nullable(),
      profitableSharePct: z.number(),
      maxDeviationPp: z.number(),
    })
    .nullable(),
  conclusion: z.string(),
});

export type RobustnessOut = z.infer<typeof robustnessResponse>;

// ---------------------------------------------------------------------------
// 策略比較 (strategy comparison, phase 4) — runStrategyComparison runs
// every library template (or a chosen subset) over ONE symbol and
// ONE period with each template's default parameters, so the results
// sit side by side: total return, Sharpe, max drawdown, win rate,
// trade count and the same-period benchmark. Signal strategies run
// with the stop overlay at its defaults （停損 8% / 停利 15%); the
// two portfolio strategies run over their default baskets; dividend
// reinvestment runs only when the symbol has calendar dividend
// records (otherwise its row says so). Read-only like the others.
// ---------------------------------------------------------------------------

export const STRATEGY_GROUPS: Record<StrategyId, string> = {
  ma_cross: "趨勢類",
  macd: "趨勢類",
  momentum: "趨勢類",
  gp_model: "趨勢類",
  rsi: "震盪類",
  bbands: "震盪類",
  mean_rev: "震盪類",
  dca: "資產配置類",
  rotation: "資產配置類",
  rebalance: "資產配置類",
  dividend: "資產配置類",
  buyhold: "基準類",
};

export const LIBRARY_ORDER: StrategyId[] = [
  "ma_cross",
  "macd",
  "momentum",
  "gp_model",
  "rsi",
  "bbands",
  "mean_rev",
  "dca",
  "rotation",
  "rebalance",
  "dividend",
  "buyhold",
];

export const comparisonResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  symbol: z.string(),
  name: z.string(),
  isIndex: z.boolean(),
  runFrom: z.string().nullable(),
  runTo: z.string().nullable(),
  sessions: z.number(),
  elapsedMs: z.number(),
  // 回測存檔： how many rows of this comparison were archived for
  // the 回測比較 page (0 when archive:false or nothing ran).
  archivedCount: z.number(),
  rows: z.array(
    z.object({
      strategy: z.string(),
      label: z.string(),
      group: z.string(),
      ok: z.boolean(),
      message: z.string(),
      paramsNote: z.string(),
      totalReturnPct: z.number().nullable(),
      annualReturnPct: z.number().nullable(),
      sharpe: z.number().nullable(),
      maxDrawdownPct: z.number().nullable(),
      winRatePct: z.number().nullable(),
      tradeCount: z.number(),
      benchmarkReturnPct: z.number().nullable(),
      // Layer 2: the strategy's cost summary under real mode
      // (null when real mode was off or the row did not run).
      costs: strategyCostOut.nullable(),
      // FinRL-style reward score for this strategy's run, in
      // percentage points (null when the row did not run or the
      // run is too short to annualize).
      rewardScore: z.number().nullable(),
    }),
  ),
});

export type ComparisonOut = z.infer<typeof comparisonResponse>;

// ---------------------------------------------------------------------------
// Layer 4 — order book & position management (zipline-style Order
// Management / Position Management formalized over layers 1–3).
//
// Every run of the four research tools records its executions into
// strategy_orders and replaces its strategy's rows in
// strategy_positions with the run's end-of-window holdings:
//   - 單一回測 (single) and 策略比較 (compare) record ALL orders.
//   - 網格搜尋 (grid) records only the best-ranked combination's
//     orders (re-run once after ranking); Walk-Forward records only
//     the most-stable (most frequent winning) combination's orders,
//     re-run over the full requested range.
// Orders are derived from the run's OWN simulation result, never
// recomputed differently: in real mode they are the engine's order
// log verbatim (status / partial fills / commission / tax /
// slippage); with real mode off they are normalized from the
// trades (signal strategies / buy-and-hold / DCA / dividend) or the
// portfolio legs (rotation / rebalance), with commission = the
// run's fee rate × amount (0 at the default 0% fee), tax and
// slippage 0 — the layer-2 models simply were not active — plus one
// unfilled order per price-limit-blocked signal. Positions replay
// the recorded orders with the average-cost method (buy fees
// included), the same cost basis the engine's own P/L uses.
// Recording is best-effort: it runs after the response figures are
// computed and any failure is swallowed, so a backtest's numbers
// can never change because of the bookkeeping. The book keeps the
// newest 1,000 orders; older ones are deleted on write.
// ---------------------------------------------------------------------------

export type OrderSource = "single" | "compare" | "grid" | "walk_forward";

export const ORDER_SOURCE_LABELS: Record<OrderSource, string> = {
  single: "單一回測",
  compare: "策略比較",
  grid: "網格搜尋",
  walk_forward: "Walk-Forward",
};

type NormalizedOrder = {
  signalDate: string;
  fillDate: string | null;
  symbol: string;
  side: "buy" | "sell";
  status: "filled" | "partial" | "unfilled" | "pending";
  reason: string;
  orderedShares: number;
  filledShares: number;
  price: number | null;
  amount: number;
  commission: number;
  tax: number;
  slippageCost: number;
  note: string;
};

function strategySymbolName(symbol: string): string {
  return symbol === "t00"
    ? "加權指數"
    : symbol === "basket"
      ? "組合"
      : (NAME_BY_SYMBOL.get(symbol) ?? symbol);
}

/** Real mode: the engine's order log, verbatim. */
export function ordersFromRealOrders(
  simOrders: SimOrder[],
  defaultSymbol: string,
): NormalizedOrder[] {
  return simOrders.map((o) => ({
    signalDate: o.signalDate,
    fillDate:
      (o.status === "filled" || o.status === "partial") && o.date
        ? o.date
        : null,
    symbol: o.symbol ?? defaultSymbol,
    side: o.side,
    status: o.status,
    reason: o.reason,
    orderedShares: o.orderedShares,
    filledShares: o.filledShares,
    price: o.price,
    amount: o.amount,
    commission: o.commission,
    tax: o.tax,
    slippageCost: o.slippageCost,
    note: o.note,
  }));
}

/**
 * Real mode off, single-symbol strategies: one filled order per
 * trade entry and per trade exit, plus one unfilled order per
 * price-limit-blocked signal. Signal strategies date the order to
 * the signal session (the close that produced it); the scheduled
 * strategies (buy-and-hold / DCA / dividend reinvestment) date it
 * to the execution session itself, matching the real-mode logs.
 */
export function ordersFromTrades(args: {
  trades: SimTrade[];
  blocked: BlockedSignal[];
  feeRate: number;
  dates: string[];
  defaultSymbol: string;
  scheduled: boolean;
}): NormalizedOrder[] {
  const out: NormalizedOrder[] = [];
  const signalDateOf = (idx: number, execDate: string): string =>
    args.scheduled
      ? execDate
      : idx > 0
        ? (args.dates[idx - 1] ?? execDate)
        : execDate;
  for (const t of args.trades) {
    const symbol = t.symbol ?? args.defaultSymbol;
    const buyAmount = t.shares * t.entryPrice;
    out.push({
      signalDate: signalDateOf(t.entryIndex, t.entryDate),
      fillDate: t.entryDate,
      symbol,
      side: "buy",
      status: "filled",
      reason: "",
      orderedShares: t.shares,
      filledShares: t.shares,
      price: t.entryPrice,
      amount: buyAmount,
      commission: buyAmount * args.feeRate,
      tax: 0,
      slippageCost: 0,
      note: "",
    });
    if (!t.open && t.exitDate != null && t.exitPrice != null) {
      const sellAmount = t.shares * t.exitPrice;
      const stopNote =
        t.exitReason === "stop_loss"
          ? "停損出場"
          : t.exitReason === "take_profit"
            ? "停利出場"
            : "";
      out.push({
        signalDate:
          t.exitReason != null
            ? t.exitDate
            : signalDateOf(t.exitIndex ?? t.entryIndex, t.exitDate),
        fillDate: t.exitDate,
        symbol,
        side: "sell",
        status: "filled",
        reason: "",
        orderedShares: t.shares,
        filledShares: t.shares,
        price: t.exitPrice,
        amount: sellAmount,
        commission: sellAmount * args.feeRate,
        tax: 0,
        slippageCost: 0,
        note: stopNote,
      });
    }
  }
  for (const b of args.blocked) {
    out.push({
      signalDate: b.signalDate,
      fillDate: null,
      symbol: args.defaultSymbol,
      side: b.side,
      status: "unfilled",
      reason: b.reason,
      orderedShares: 0,
      filledShares: 0,
      price: null,
      amount: 0,
      commission: 0,
      tax: 0,
      slippageCost: 0,
      note:
        b.reason === "limit_up"
          ? `訊號日收盤達漲停 ${Math.round(b.limitPrice * 100) / 100}，原定 ${b.executeDate} 買進未成交`
          : `訊號日收盤達跌停 ${Math.round(b.limitPrice * 100) / 100}，原定 ${b.executeDate} 賣出未成交`,
    });
  }
  out.sort((a, b) =>
    (a.fillDate ?? a.signalDate).localeCompare(b.fillDate ?? b.signalDate),
  );
  return out;
}

/** Real mode off, portfolio strategies: one filled order per leg. */
export function ordersFromLegs(
  legs: PortfolioLeg[],
  feeRate: number,
): NormalizedOrder[] {
  return legs.map((l) => ({
    signalDate: l.date,
    fillDate: l.date,
    symbol: l.symbol,
    side: l.side,
    status: "filled" as const,
    reason: "",
    orderedShares: l.shares,
    filledShares: l.shares,
    price: l.price,
    amount: l.amount,
    commission: l.amount * feeRate,
    tax: 0,
    slippageCost: 0,
    note: l.reason,
  }));
}

/** End-of-run holdings from the recorded orders: average-cost
 *  replay (buy commission folded into the cost basis, exactly the
 *  basis the engine's trade P/L uses; sells shrink the share count
 *  at the running average). */
function replayPositions(
  orders: NormalizedOrder[],
): Array<{ symbol: string; shares: number; avgCost: number }> {
  const by = new Map<string, { shares: number; cost: number }>();
  for (const o of orders) {
    if (
      (o.status !== "filled" && o.status !== "partial") ||
      o.filledShares <= 0 ||
      o.price == null
    ) {
      continue;
    }
    const cur = by.get(o.symbol) ?? { shares: 0, cost: 0 };
    if (o.side === "buy") {
      cur.cost += o.filledShares * o.price + o.commission;
      cur.shares += o.filledShares;
    } else {
      const avg = cur.shares > 0 ? cur.cost / cur.shares : 0;
      cur.shares -= o.filledShares;
      if (cur.shares < 1e-9) {
        cur.shares = 0;
        cur.cost = 0;
      } else {
        cur.cost = avg * cur.shares;
      }
    }
    by.set(o.symbol, cur);
  }
  return [...by.entries()]
    .filter(([, v]) => v.shares > 1e-6)
    .map(([symbol, v]) => ({
      symbol,
      shares: Math.round(v.shares * 10000) / 10000,
      avgCost:
        v.shares > 0 ? Math.round((v.cost / v.shares) * 1000000) / 1000000 : 0,
    }));
}

/** Records one finished run: appends its orders (trimming the book
 *  to the newest 1,000), replaces the strategy's position rows with
 *  the run's end holdings, and upserts the strategy's latest-run
 *  header. Best-effort — never throws into the caller's response. */
export async function recordStrategyRun(
  ctx: Ctx,
  args: {
    strategy: StrategyId;
    source: OrderSource;
    runSymbol: string;
    runFrom: string | null;
    runTo: string | null;
    paramsNote: string;
    orders: NormalizedOrder[];
  },
): Promise<boolean> {
  try {
    const now = new Date();
    const r2 = (v: number): number => Math.round(v * 100) / 100;
    const r4 = (v: number): number => Math.round(v * 10000) / 10000;
    const positions = replayPositions(args.orders);
    persistStrategyRun(ctx.db<typeof schema>(), {
      orders: args.orders.map((o) => ({
        strategy: args.strategy,
        strategyLabel: STRATEGY_LABELS[args.strategy],
        symbol: o.symbol,
        symbolName: strategySymbolName(o.symbol),
        side: o.side,
        status: o.status,
        reason: o.reason,
        orderedShares: r4(o.orderedShares),
        filledShares: r4(o.filledShares),
        orderDate: o.signalDate,
        fillDate: o.fillDate,
        price: o.price == null ? null : r2(o.price),
        amount: r2(o.amount),
        commission: r2(o.commission),
        tax: r2(o.tax),
        slippageCost: r2(o.slippageCost),
        source: args.source,
        note: o.note,
      })),
      positions: positions.map((p) => ({
        strategy: args.strategy,
        strategyLabel: STRATEGY_LABELS[args.strategy],
        symbol: p.symbol,
        symbolName: strategySymbolName(p.symbol),
        shares: p.shares,
        avgCost: p.avgCost,
        source: args.source,
        runSymbol: args.runSymbol,
        runFrom: args.runFrom,
        runTo: args.runTo,
        updatedAt: now,
      })),
      latest: {
        strategy: args.strategy,
        strategyLabel: STRATEGY_LABELS[args.strategy],
        source: args.source,
        runSymbol: args.runSymbol,
        runFrom: args.runFrom,
        runTo: args.runTo,
        paramsNote: args.paramsNote,
        orderCount: args.orders.length,
        updatedAt: now,
      },
    });
    ctx.invalidateQueries();
    return true;
  } catch (err) {
    console.error("Strategy ledger write failed:", err instanceof Error ? err.name : "UnknownError");
    return false;
  }
}

// ---------------------------------------------------------------------------
// 回測存檔 (backtest archive, 2026-12-14): every explicitly-run
// template backtest — 單一回測 one template at a time (the user
// runs templates one by one over 近 10 年 / 近 20 年）, and each
// 策略比較 row — appends one row to strategy_backtest_archives so
// the 回測比較 page can list and side-by-side compare runs across
// templates and periods. Grid search / walk-forward / robustness
// are parameter searches, not template period runs, and stay
// unarchived. The page's automatic first run and drill-in re-runs
// pass archive:false so merely opening / viewing never writes a
// row. Archiving is best-effort like the order book: a failure
// returns null and the response says so, never changing numbers.
// ---------------------------------------------------------------------------

export type BacktestRangeKey =
  | "1y"
  | "3y"
  | "5y"
  | "10y"
  | "20y"
  | "all"
  | "custom";

export const BACKTEST_RANGE_LABELS: Record<BacktestRangeKey, string> = {
  "1y": "近 1 年",
  "3y": "近 3 年",
  "5y": "近 5 年",
  "10y": "近 10 年",
  "20y": "近 20 年",
  all: "完整歷史",
  custom: "自訂期間",
};

export const backtestRangeKeyArg = z
  .enum(["1y", "3y", "5y", "10y", "20y", "all", "custom"])
  .optional();

/** One-line configuration note that makes two archive rows
 *  comparable at a glance （起始資金／手續費／零股／還原價／真實模式）. */
export function backtestConfigNote(args: {
  initCash: number;
  feePct: number;
  config: StrategyConfig;
}): string {
  const c = args.config;
  const parts = [
    `起始資金 NT$${Math.round(args.initCash).toLocaleString("en-US")}`,
    `手續費率 ${args.feePct}%`,
    c.allowOddLot ? "零股模式" : "整股模式",
    c.useAdjusted ? "還原價" : "原始價格",
  ];
  if (c.realMode) {
    parts.push(
      `真實模式（折扣 ${c.feeDiscount}・滑價 ${c.slippageBps} bps・量限 ${c.volumeLimitPct}%・交割${c.settlementRule === "strict" ? "嚴格 T+2" : "寬鬆"}）`,
    );
  }
  return parts.join("・");
}

/** Appends one archive row; returns its id, or null on failure. */
export type BacktestArchiveInput = Omit<ArchiveInput, "strategy" | "rangeKey"> & { strategy: StrategyId; rangeKey: BacktestRangeKey };

export function recordBacktestArchive(ctx: Ctx, input: BacktestArchiveInput) {
  return persistBacktestArchive(ctx, input, {
    strategy: STRATEGY_LABELS[input.strategy],
    range: BACKTEST_RANGE_LABELS[input.rangeKey],
  });
}

const backtestArchiveRowOut = z.object({
  id: z.number(),
  strategy: z.string(),
  strategyLabel: z.string(),
  symbol: z.string(),
  symbolName: z.string(),
  source: z.string(),
  sourceLabel: z.string(),
  rangeKey: z.string(),
  rangeLabel: z.string(),
  requestedFrom: z.string(),
  requestedTo: z.string(),
  runFrom: z.string(),
  runTo: z.string(),
  sessions: z.number(),
  periodDays: z.number(),
  paramsNote: z.string(),
  configNote: z.string(),
  initCash: z.number(),
  startValue: z.number(),
  endValue: z.number(),
  totalReturnPct: z.number(),
  annualReturnPct: z.number().nullable(),
  benchmarkTotalReturnPct: z.number().nullable(),
  benchmarkAnnualReturnPct: z.number().nullable(),
  maxDrawdownPct: z.number(),
  maxDrawdownDays: z.number(),
  sharpe: z.number().nullable(),
  sortino: z.number().nullable(),
  calmar: z.number().nullable(),
  winRatePct: z.number().nullable(),
  tradeCount: z.number(),
  profitFactor: z.number().nullable(),
  bestTradePct: z.number().nullable(),
  worstTradePct: z.number().nullable(),
  rewardScore: z.number().nullable(),
  createdAt: z.string(),
});

const basketCoverageOut = z.object({
  strategy: z.string(),
  label: z.string(),
  members: z.array(
    z.object({
      symbol: z.string(),
      name: z.string(),
      from: z.string().nullable(),
      to: z.string().nullable(),
      note: z.string(),
    }),
  ),
  /** Earliest date every member has data for (the latest member
   *  start); null when a member has no stored span (an OTC member
   *  without backfilled bars). */
  limitingFrom: z.string().nullable(),
  limitingTo: z.string().nullable(),
  /** The member that limits the basket's span, when identifiable. */
  limitingSymbol: z.string().nullable(),
  /** Longest calendar span the basket can genuinely cover;
   *  approximate (66 sessions ≈ 92 days) when an OTC member's
   *  ~66-session window is the limit. */
  maxPeriodDays: z.number().nullable(),
  maxPeriodApprox: z.boolean(),
  note: z.string(),
});

export const backtestArchiveResponse = z.object({
  total: z.number(),
  rows: z.array(backtestArchiveRowOut),
  /** Default-basket data coverage for the two portfolio
   *  templates, so the progress matrix can label the earliest
   *  available date / longest reachable period and disable
   *  one-tap runs a basket's data can never complete. */
  basketCoverage: z.array(basketCoverageOut),
});

type BasketCoverage = z.infer<typeof basketCoverageOut>;

/** Coverage of the two default portfolio baskets from the
 *  backfilled daily-bar store. Every member reports its stored
 *  span — listed members from STOCK_DAY backfill (2023-01-01,
 *  0050 from 2017-01), 00679B from the Yahoo Finance backfill to
 *  its 2017-01-17 listing. An OTC member with nothing stored
 *  (loader scans the TPEx daily tables for ~66 sessions) limits
 *  the basket to roughly that window and is named as the limiter. */
export async function loadBasketCoverage(ctx: Ctx): Promise<BasketCoverage[]> {
  const baskets: Array<{ strategy: StrategyId; symbols: string[] }> = [
    { strategy: "rotation", symbols: [...DEFAULT_ROTATION_BASKET] },
    {
      strategy: "rebalance",
      symbols: DEFAULT_REBALANCE_WEIGHTS.map((w) => w.symbol),
    },
  ];
  const allSymbols = [...new Set(baskets.flatMap((b) => b.symbols))];
  const spanBySymbol = new Map<string, { from: string; to: string }>();
  try {
    const db = ctx.db<typeof schema>();
    const spans = await db
      .select({
        code: schema.twseDailyBars.code,
        from: sql<string>`min(${schema.twseDailyBars.date})`,
        to: sql<string>`max(${schema.twseDailyBars.date})`,
      })
      .from(schema.twseDailyBars)
      .where(inArray(schema.twseDailyBars.code, allSymbols))
      .groupBy(schema.twseDailyBars.code);
    for (const s of spans) {
      if (s.from && s.to) spanBySymbol.set(s.code, { from: s.from, to: s.to });
    }
  } catch {
    // Store unreadable: members report no stored span and the
    // matrix falls back to not disabling anything.
  }
  return baskets.map(({ strategy, symbols }) => {
    const members = symbols.map((symbol) => {
      const name = NAME_BY_SYMBOL.get(symbol) ?? symbol;
      const span = spanBySymbol.get(symbol);
      if (OTC_SYMBOLS.has(symbol)) {
        return {
          symbol,
          name,
          from: span?.from ?? null,
          to: span?.to ?? null,
          note: span
            ? `櫃買成分日線已回補自 ${span.from} 起（Yahoo Finance），近期以櫃買中心每日收盤行情補齊`
            : "櫃買成分僅近 66 個交易日（櫃買中心每日收盤行情）",
        };
      }
      return {
        symbol,
        name,
        from: span?.from ?? null,
        to: span?.to ?? null,
        note: span ? "" : "本站尚無已回補日線",
      };
    });
    const unknownMember = members.find((m) => m.from == null || m.to == null);
    const known = members.filter(
      (m): m is typeof m & { from: string; to: string } =>
        m.from != null && m.to != null,
    );
    const allKnown = known.length === members.length;
    const limitingFrom = allKnown
      ? known.reduce((a, m) => (m.from > a ? m.from : a), known[0]?.from ?? "")
      : null;
    const limitingTo = allKnown
      ? known.reduce((a, m) => (m.to < a ? m.to : a), known[0]?.to ?? "")
      : null;
    const limiters = allKnown
      ? known.filter((m) => m.from === limitingFrom)
      : [];
    const limitingSymbol =
      unknownMember && OTC_SYMBOLS.has(unknownMember.symbol)
        ? unknownMember.symbol
        : limiters.length === 1
          ? (limiters[0]?.symbol ?? null)
          : null;
    let maxPeriodDays: number | null = null;
    let maxPeriodApprox = false;
    if (limitingFrom && limitingTo) {
      maxPeriodDays = Math.max(
        0,
        Math.round(
          (Date.parse(`${limitingTo}T00:00:00Z`) -
            Date.parse(`${limitingFrom}T00:00:00Z`)) /
            86400000,
        ),
      );
    } else if (unknownMember && OTC_SYMBOLS.has(unknownMember.symbol)) {
      // ~66 trading sessions ≈ 92 calendar days.
      maxPeriodDays = 92;
      maxPeriodApprox = true;
    }
    const years =
      maxPeriodDays != null ? (maxPeriodDays / 365.25).toFixed(1) : null;
    const note =
      unknownMember && OTC_SYMBOLS.has(unknownMember.symbol)
        ? `成分 ${unknownMember.symbol} 為櫃買標的，僅近 66 個交易日，組合最長可完整涵蓋約 ${years} 年；更長期間的實際區間會收斂，不計該期間完成。`
        : limitingFrom && limitingTo
          ? `成分日線最早 ${limitingFrom}${limitingSymbol ? `（限制成分 ${limitingSymbol}）` : "（限制成分自該日起）"}，組合最長可完整涵蓋約 ${years} 年（${limitingFrom} → ${limitingTo}）；期間起點早於成分資料的格子達不到完整區間，不計完成。`
          : "成分日線覆蓋待確認，期間完成以實際區間為準。";
    return {
      strategy,
      label: STRATEGY_LABELS[strategy],
      members,
      limitingFrom: limitingFrom || null,
      limitingTo: limitingTo || null,
      limitingSymbol,
      maxPeriodDays,
      maxPeriodApprox,
      note,
    };
  });
}

// --- 再平衡成分歷史回補 (2026-12-14, user request) ---------------------------
//
// The 再平衡 basket (0050 60% / 00679B 40%) could not genuinely run
// any preset period: 00679B had only the TPEx loader's ~66 sessions
// and 0050's stored STOCK_DAY bars start 2023-01-03, so even a
// 00679B-only backfill would leave the 60% leg missing before 2023
// (the basket axis is the union of member dates, so a 近 5 年 run
// would silently hold only the bond leg + cash for its first year).
// This backfill therefore extends BOTH members to 00679B's listing:
//   - 00679B: Yahoo Finance daily bars (00679B.TWO, period1/period2
//     form — range=max downgrades to monthly bars) from 2017-01-17,
//     its TPEx listing date. Yahoo's pre-listing synthetic rows
//     (2017-01-11..13, zero volume) and null rows are dropped, and
//     today's still-forming bar is never stored. Raw (unadjusted)
//     OHLCV, verified identical to the TPEx daily table on
//     2026-12-11 (O 26.67 / H 26.81 / L 26.66 / C 26.79, volume
//     38,668,000 shares); the TPEx official tables are not usable
//     for a 9-year per-stock history from this host.
//   - 0050: TWSE STOCK_DAY monthly reports 2017-01..2022-12 (the
//     official source the rest of its stored bars come from),
//     fetched through the shared STOCK_DAY semaphore; months
//     already stored complete are skipped without a request.
// Insert-missing only (unique (date, code) index): re-running is a
// no-op once complete and later runs top up 00679B's tail. After
// the backfill the basket genuinely spans 近 1 / 3 / 5 年； 近 10 /
// 20 年 and 完整歷史 still cannot complete because 00679B listed
// in 2017 — the matrix labels and disables those cells.

const REBALANCE_HISTORY_FROM = "2017-01-17";

type RebalanceHistoryMember = {
  symbol: string;
  name: string;
  source: string;
  fetched: number;
  inserted: number;
  from: string | null;
  to: string | null;
  sessions: number;
  note: string;
};

async function storedBarSpan(
  ctx: Ctx,
  symbol: string,
): Promise<{ from: string | null; to: string | null; sessions: number }> {
  const db = ctx.db<typeof schema>();
  const agg = await db
    .select({
      from: sql<string | null>`min(${schema.twseDailyBars.date})`,
      to: sql<string | null>`max(${schema.twseDailyBars.date})`,
      n: sql<number>`count(*)`,
    })
    .from(schema.twseDailyBars)
    .where(eq(schema.twseDailyBars.code, symbol));
  const a = agg[0];
  return { from: a?.from ?? null, to: a?.to ?? null, sessions: a?.n ?? 0 };
}

export async function backfillRebalanceHistory(ctx: Ctx): Promise<{
  ok: boolean;
  message: string;
  members: RebalanceHistoryMember[];
}> {
  const members: RebalanceHistoryMember[] = [];

  // 00679B from Yahoo Finance daily bars.
  {
    const symbol = "00679B";
    let fetched = 0;
    let inserted = 0;
    let note = "";
    try {
      // Tail-only (2026-12-23 入庫）: stored bars are final; fetch
      // from a week before the newest stored bar (full history
      // only when nothing is stored yet).
      const spanBefore = await storedBarSpan(ctx, symbol);
      const period1 = spanBefore.to
        ? Math.floor(
            Date.parse(`${isoAddDays(spanBefore.to, -7)}T00:00:00Z`) / 1000,
          )
        : 1483228800;
      const period2 = Math.floor(Date.now() / 1000) + 86400;
      const payload = (await fetchJson(
        `https://query1.finance.yahoo.com/v8/finance/chart/00679B.TWO?period1=${period1}&period2=${period2}&interval=1d`,
        30000,
      )) as {
        chart?: {
          result?: Array<{
            meta?: { previousClose?: number | null };
            timestamp?: number[];
            indicators?: {
              quote?: Array<{
                open?: Array<number | null>;
                high?: Array<number | null>;
                low?: Array<number | null>;
                close?: Array<number | null>;
                volume?: Array<number | null>;
              }>;
            };
          }>;
        };
      };
      const result = payload.chart?.result?.[0];
      const stamps = result?.timestamp ?? [];
      const quote = result?.indicators?.quote?.[0];
      const today = taipeiNowParts().today;
      const round2 = (v: number): number => Math.round(v * 100) / 100;
      const inserts: DailyBarInsert[] = [];
      for (let i = 0; i < stamps.length; i++) {
        const ts = stamps[i];
        if (ts == null) continue;
        const date = tzDateIso(ts, "Asia/Taipei");
        // Listing date floor (drops Yahoo's pre-listing synthetic
        // rows) and never store today's still-forming bar.
        if (date < REBALANCE_HISTORY_FROM || date >= today) continue;
        const close = quote?.close?.[i];
        if (close == null || !Number.isFinite(close) || close <= 0) continue;
        const open = quote?.open?.[i];
        const high = quote?.high?.[i];
        const low = quote?.low?.[i];
        const volume = quote?.volume?.[i];
        inserts.push({
          date,
          code: symbol,
          name: NAME_BY_SYMBOL.get(symbol) ?? symbol,
          open: open != null && Number.isFinite(open) ? round2(open) : round2(close),
          high: high != null && Number.isFinite(high) ? round2(high) : round2(close),
          low: low != null && Number.isFinite(low) ? round2(low) : round2(close),
          close: round2(close),
          volumeShares:
            volume != null && Number.isFinite(volume) ? Math.round(volume) : null,
          source: "YAHOO",
        });
      }
      fetched = inserts.length;
      inserted = await insertChunked(ctx, schema.twseDailyBars, inserts);
    } catch (err) {
      note = `Yahoo Finance 抓取失敗（${err instanceof Error ? err.message : String(err)}），可重跑本回補續補`;
    }
    const span = await storedBarSpan(ctx, symbol);
    members.push({
      symbol,
      name: NAME_BY_SYMBOL.get(symbol) ?? symbol,
      source: "Yahoo Finance 日線（00679B.TWO）",
      fetched,
      inserted,
      from: span.from,
      to: span.to,
      sessions: span.sessions,
      note,
    });
  }

  // 0050 from TWSE STOCK_DAY monthly reports, 2017-01..2022-12.
  {
    const symbol = "0050";
    let fetchedMonths = 0;
    let inserted = 0;
    const failedMonths: string[] = [];
    const months: string[] = [];
    for (let y = 2017; y <= 2022; y++) {
      for (let m = 1; m <= 12; m++) {
        months.push(`${y}${String(m).padStart(2, "0")}`);
      }
    }
    // Complete months (>= STOCK_DAY_MONTH_MIN_SESSIONS stored
    // sessions, or marked confirmed-short) are never refetched; a
    // half-stored month from a failed fetch stays missing and is
    // retried on re-run, as before.
    const monthStats = await loadStockDayMonthStats(ctx, [symbol]);
    const missing: string[] = [];
    for (const month of months) {
      if (!(await monthIsComplete(ctx, symbol, month, { stats: monthStats }))) {
        missing.push(month);
      }
    }
    await Promise.all(
      missing.map(async (month) => {
        const result = await fetchStockDayMonth(symbol, month, {
          ctx,
          retries: 1,
          timeoutMs: 20000,
          useSlot: true,
          store: "full",
        });
        if (result.statOk) fetchedMonths += 1;
        if (result.ok) {
          inserted += result.inserted;
        } else {
          failedMonths.push(month);
        }
      }),
    );
    const span = await storedBarSpan(ctx, symbol);
    members.push({
      symbol,
      name: NAME_BY_SYMBOL.get(symbol) ?? symbol,
      source: "證交所 STOCK_DAY 月報（2017-01～2022-12）",
      fetched: fetchedMonths,
      inserted,
      from: span.from,
      to: span.to,
      sessions: span.sessions,
      note:
        failedMonths.length > 0
          ? `${failedMonths.length} 個月份抓取失敗（${failedMonths.sort().join("、")}），可重跑本回補續補`
          : "",
    });
  }

  const bond = members[0];
  const stock = members[1];
  const ok =
    bond != null &&
    stock != null &&
    bond.from != null &&
    bond.from <= REBALANCE_HISTORY_FROM &&
    stock.from != null &&
    stock.from <= REBALANCE_HISTORY_FROM &&
    members.every((m) => m.note === "");
  const message = ok
    ? `再平衡成分歷史已回補：00679B 日線 ${bond?.from} → ${bond?.to}（${bond?.sessions} 個交易日，Yahoo Finance，本次新增 ${bond?.inserted} 筆）、0050 日線 ${stock?.from} → ${stock?.to}（${stock?.sessions} 個交易日，證交所 STOCK_DAY，本次新增 ${stock?.inserted} 筆）。再平衡近 1／3／5 年可完整執行；近 10／20 年因 00679B 2017-01-17 才掛牌，仍顯示資料不足。`
    : `再平衡成分歷史回補未完整：${members
        .map(
          (m) =>
            `${m.symbol} ${m.from ?? "無資料"} → ${m.to ?? "—"}（${m.sessions} 個交易日，本次新增 ${m.inserted} 筆${m.note ? `；${m.note}` : ""}）`,
        )
        .join("；")}。重跑本回補可續補缺漏。`;
  return { ok, message, members };
}

export const deleteBacktestArchiveResponse = z.object({
  ok: z.boolean(),
  deleted: z.number(),
  message: z.string(),
});

const strategyOrderRowOut = z.object({
  id: z.number(),
  strategy: z.string(),
  strategyLabel: z.string(),
  symbol: z.string(),
  symbolName: z.string(),
  side: z.enum(["buy", "sell"]),
  status: z.enum(["filled", "partial", "unfilled", "pending"]),
  reason: z.string(),
  orderedShares: z.number(),
  filledShares: z.number(),
  orderDate: z.string(),
  fillDate: z.string().nullable(),
  price: z.number().nullable(),
  amount: z.number(),
  commission: z.number(),
  tax: z.number(),
  slippageCost: z.number(),
  source: z.string(),
  sourceLabel: z.string(),
  note: z.string(),
  createdAt: z.string(),
});

export const strategyOrdersResponse = z.object({
  total: z.number(),
  matched: z.number(),
  retentionLimit: z.number(),
  orders: z.array(strategyOrderRowOut),
});

export const strategyPositionsResponse = z.object({
  runs: z.array(
    z.object({
      strategy: z.string(),
      strategyLabel: z.string(),
      source: z.string(),
      sourceLabel: z.string(),
      runSymbol: z.string(),
      runFrom: z.string().nullable(),
      runTo: z.string().nullable(),
      paramsNote: z.string(),
      orderCount: z.number(),
      updatedAt: z.string(),
    }),
  ),
  positions: z.array(
    z.object({
      strategy: z.string(),
      strategyLabel: z.string(),
      symbol: z.string(),
      symbolName: z.string(),
      shares: z.number(),
      avgCost: z.number(),
      latestPrice: z.number().nullable(),
      quoteDate: z.string().nullable(),
      marketValue: z.number().nullable(),
      unrealizedPnl: z.number().nullable(),
      unrealizedPct: z.number().nullable(),
      source: z.string(),
      sourceLabel: z.string(),
    }),
  ),
});

export const strategyScheduleResponse = z.object({
  today: z.string(),
  lastSession: z.string().nullable(),
  schedules: z.array(
    z.object({
      key: z.string(),
      label: z.string(),
      rule: z.string(),
      nextDate: z.string(),
      estimated: z.boolean(),
    }),
  ),
});

// Shared step runner for the background warmup / batched refresh:
// times one step, isolates its failure, and records the outcome in
// the caller's steps array (the caller keeps owning and returning it).
async function runBatchStep(
  steps: Array<z.infer<typeof warmStepOut>>,
  key: string,
  label: string,
  fn: () => Promise<{ ok: boolean; message: string }>,
): Promise<void> {
  const started = Date.now();
  try {
    const r = await fn();
    steps.push({
      key,
      label,
      ok: r.ok,
      message: r.message,
      ms: Date.now() - started,
    });
  } catch (err) {
    steps.push({
      key,
      label,
      ok: false,
      message: err instanceof Error ? err.message : String(err),
      ms: Date.now() - started,
    });
  }
}

// ---------------------------------------------------------------------------
// Background warmup (背景預熱）: run by the weekday 14:10 artifact-action
// cron so the heavy data paths are already warm when the user opens the
// page. Steps run SEQUENTIALLY (never parallel fan-out against the
// exchange APIs) and each step is isolated: one source failing records
// its own failure and the remaining steps still run. Durable results
// land in the existing stores (quote_snapshots / market_snapshots /
// calendar_events); the compute steps only fill the existing in-memory
// caches (66-session history, prediction preview, method trials,
// sector rotation, institutional data, international indices) — no
// prediction, lock, grading or ledger logic runs here.
// ---------------------------------------------------------------------------

export async function doWarmMarketData(
  ctx: Ctx,
): Promise<z.infer<typeof warmMarketResponse>> {
  const steps: Array<z.infer<typeof warmStepOut>> = [];

  // The warm is the scheduled maintainer: it forces its fetches so a
  // newly published close file is picked up even when a page open
  // fetched (and cached the older file) minutes earlier.
  await runBatchStep(steps, "quote", "即時報價", async () => {
    const r = await doRefreshQuote(ctx, { force: true });
    return { ok: r.ok, message: r.message };
  });
  await runBatchStep(steps, "market", "全市場快照", async () => {
    const r = await doRefreshMarket(ctx, { force: true });
    return { ok: r.ok, message: r.message };
  });
  await runBatchStep(steps, "calendar", "行事曆", async () => {
    const r = await doRefreshCalendar(ctx);
    return { ok: r.ok, message: r.message };
  });

  const market = await loadMarket(ctx);
  const tradeDate = market?.tradeDate ?? "";
  if (tradeDate) {
    await runBatchStep(steps, "history", "66 日全市場歷史與模型榜", async () => {
      const sessions = await buildHistory(tradeDate, ctx);
      if (sessions.length < 30) {
        return {
          ok: false,
          message: `歷史交易日不足（${sessions.length} 日）`,
        };
      }
      const boards = computeStockBoards(sessions);
      return {
        ok: boards.ok,
        message: `${boards.message}（${sessions.length} 個交易日）`,
      };
    });
    await runBatchStep(steps, "inst", "法人與融資資料", async () => {
      const data = await computeInstData(tradeDate);
      return {
        ok: data.daysUsed > 0,
        message: `法人資料 ${data.daysUsed} 個交易日`,
      };
    });
  } else {
    steps.push({
      key: "history",
      label: "66 日全市場歷史與模型榜",
      ok: false,
      message: "全市場快照尚未建立，略過",
      ms: 0,
    });
    steps.push({
      key: "inst",
      label: "法人與融資資料",
      ok: false,
      message: "全市場快照尚未建立，略過",
      ms: 0,
    });
  }

  const warmParams = await loadMethodParams(ctx);
  await runBatchStep(steps, "preview", "大盤預測試算", async () => {
    const r = await computePredictionPreview(warmParams.gp);
    return {
      ok: r.ok,
      message: r.ok ? `試算基準日 ${r.asOf ?? "—"}` : r.message,
    };
  });
  await runBatchStep(steps, "methods", "方法3／4試算", async () => {
    const r = await computeMethodTrials(warmParams.tech, warmParams.arima);
    const ok = r.tech != null || r.arima != null;
    return {
      ok,
      message: ok
        ? `試算基準日 ${r.asOf ?? "—"}`
        : "方法3／4試算未產生結果",
    };
  });
  await runBatchStep(steps, "sectors", "板塊輪動", async () => {
    const r = await sectorRotationData(ctx);
    return { ok: r.ok, message: r.message };
  });
  await runBatchStep(steps, "intl", "國際指數", async () => {
    const r = await computeUsMarket(ctx);
    return {
      ok: r.ok,
      message: r.ok ? `已取得 ${r.indices.length} 個指數` : r.message,
    };
  });
  // Durable board snapshots: precompute the 排行／新手 payloads into
  // board_snapshots so the pages serve the stored copy on open.
  // Each data function skips its compute when the stored snapshot
  // already belongs to the current session, so this step is cheap
  // on days when nothing changed.
  await runBatchStep(steps, "boards", "看板快照（法人／一年高低／新手）", async () => {
    const inst = await instBoardsData(ctx);
    const year = await yearBoardsData(ctx);
    const beginner = await beginnerListsData(ctx);
    const parts = [
      `法人 ${inst.ok ? "OK" : "失敗"}`,
      `一年高低 ${year.ok ? "OK" : "失敗"}`,
      `新手 ${beginner.ok ? "OK" : "失敗"}`,
    ];
    return {
      ok: inst.ok && year.ok && beginner.ok,
      message: parts.join("・"),
    };
  });
  await runBatchStep(steps, "tables", "行情表快照（上市／櫃買）", async () => {
    const listed = await marketTableData(ctx, "listed");
    const otc = await marketTableData(ctx, "otc");
    return {
      ok: listed.ok && otc.ok,
      message: `上市 ${listed.rows.length} 檔・櫃買 ${otc.rows.length} 檔`,
    };
  });
  // Rebuild the one shared market snapshot last, so every module
  // opened after the warm reads the warmed copy.
  await runBatchStep(steps, "sharedmarket", "共用市場快照", async () => {
    const m = await loadSharedMarketSnapshot({ force: true });
    return {
      ok: m.indexHistory.length > 0 || m.tx.night != null,
      message: `快照 ${m.snapshotAt}・指數基準日 ${m.indexAsOf ?? "—"}・夜盤 ${m.tx.night?.label ?? "未取得"}`,
    };
  });

  return {
    ok: steps.every((s) => s.ok),
    marketTradeDate: tradeDate,
    warmedAt: new Date().toISOString(),
    steps,
  };
}

// ---------------------------------------------------------------------------
// Batched background refresh (added 2026-12-11, user request: 定時
// 背景更新、分類分批下載）. Each batch is one category of data and
// is run by its own artifact-action cron (see space.json
// managedCronJobs): "quotes" every 30 minutes (the quote refresh's
// local-reuse rule makes off-hours runs no-ops), "closing" on
// weekday afternoons (whole-market snapshot + calendar — both
// skip when the stored copy already is the latest completed
// session), "boards" later in the afternoon once the T86 / margin
// publications are out (history store increment + board snapshots +
// market tables; every step skips when its stored copy is already
// current, so unchanged post-close data is never re-downloaded),
// and "intl" each morning (international indices). The closing
// batch additionally pre-computes the TAIEX + Taiwan-stock
// weekly-expectation snapshots once the closing data is in (the
// boards batch repeats that step as a second chance for the
// whole-market scan, and the intl batch pre-computes the US
// weekly-expectation snapshot after the US close), so the
// 週期望值 columns open on stored payloads. Steps are
// isolated: one failing step never blocks the rest of its batch.
// ---------------------------------------------------------------------------

export async function doRefreshDataBatch(
  ctx: Ctx,
  batch: "quotes" | "closing" | "boards" | "intl",
): Promise<z.infer<typeof refreshBatchResponse>> {
  const steps: Array<z.infer<typeof warmStepOut>> = [];

  if (batch === "quotes") {
    await runBatchStep(steps, "quote", "即時報價", async () => {
      const r = await doRefreshQuote(ctx, {});
      return { ok: r.ok, message: r.message };
    });
  } else if (batch === "closing") {
    await runBatchStep(steps, "market", "全市場快照", async () => {
      const r = await doRefreshMarket(ctx, {});
      return { ok: r.ok, message: r.message };
    });
    await runBatchStep(steps, "calendar", "行事曆", async () => {
      const r = await doRefreshCalendar(ctx);
      return { ok: r.ok, message: r.message };
    });
    // Weekly-expectation snapshots （週期望值快照）: with the day's
    // closing data in place, compute the TAIEX + watchlist results
    // once and store them, so page opens read the stored payload.
    // Both data functions serve/skip when their snapshot already
    // matches the latest session + parameters, so this step is a
    // no-op on days when nothing changed.
    await runBatchStep(steps, "weeklytw", "週期望值快照（指數＋台股）", async () => {
      const wp = (await loadMethodParams(ctx)).weekly;
      const taiex = await taiexWeeklyData(ctx, wp);
      const tw = await stockWeeklyData(ctx, wp);
      const dated = tw.stocks.filter((s) =>
        s.windows.some((w) => w.expectedPct != null),
      ).length;
      return {
        ok: taiex.windows.length > 0 && tw.ok,
        message: `指數基準日 ${taiex.asOf ?? "—"}・台股 ${dated}/${WATCHLIST_STOCKS.length} 檔有值（基準日 ${tw.asOf ?? "—"}）`,
      };
    });
    // 轉折通道 paper account: compute today's channel signal from
    // the closing index data and adjust the account at today's
    // close toward yesterday's signal target (see runChannelClose).
    await runBatchStep(steps, "channel", "轉折通道訊號與調整", async () => {
      const r = await runChannelClose(ctx);
      return {
        ok: r.ok,
        message:
          r.actions.length > 0
            ? `${r.message}；${r.actions.join("；")}`
            : r.message,
      };
    });
  } else if (batch === "boards") {
    const market = await loadMarket(ctx);
    const tradeDate = market?.tradeDate ?? "";
    if (tradeDate) {
      await runBatchStep(steps, "history", "歷史資料庫（增量）", async () => {
        const sessions = await buildHistory(tradeDate, ctx);
        return {
          ok: sessions.length >= 30,
          message: `已存 ${sessions.length} 個交易日（最新 ${sessions[sessions.length - 1]?.date ?? "—"}）`,
        };
      });
    } else {
      steps.push({
        key: "history",
        label: "歷史資料庫（增量）",
        ok: false,
        message: "全市場快照尚未建立，略過",
        ms: 0,
      });
    }
    await runBatchStep(steps, "stockboards", "模型榜快照", async () => {
      const r = await stockBoardsData(ctx);
      return { ok: r.ok, message: r.message };
    });
    await runBatchStep(steps, "instboards", "法人榜快照", async () => {
      const r = await instBoardsData(ctx);
      return { ok: r.ok, message: r.message };
    });
    await runBatchStep(steps, "yearboards", "一年新高低快照", async () => {
      const r = await yearBoardsData(ctx);
      return { ok: r.ok, message: r.message };
    });
    await runBatchStep(steps, "beginner", "新手名單快照", async () => {
      const r = await beginnerListsData(ctx);
      return { ok: r.ok, message: r.message };
    });
    await runBatchStep(steps, "sectors", "板塊輪動快照", async () => {
      const r = await sectorRotationData(ctx);
      return { ok: r.ok, message: r.message };
    });
    await runBatchStep(steps, "etfcards", "ETF 卡片快照", async () => {
      const r = await etfCardsData(ctx);
      return { ok: r.ok, message: r.message };
    });
    // 三大法人資金雷達： store the newest session's T86 / TPEx 3insti
    // constituent rows (only missing sessions download; the 16:10
    // cron repeats this in case the reports publish after 15:10).
    await runBatchStep(steps, "radar", "三大法人資金雷達", async () => {
      const r = await updateInstRadar(ctx);
      return { ok: r.ok, message: r.message };
    });
    await runBatchStep(steps, "tables", "行情表快照（上市／櫃買）", async () => {
      const listed = await marketTableData(ctx, "listed");
      const otc = await marketTableData(ctx, "otc");
      return {
        ok: listed.ok && otc.ok,
        message: `上市 ${listed.rows.length} 檔・櫃買 ${otc.rows.length} 檔`,
      };
    });
    // Second chance for the weekly-expectation snapshots: if the
    // closing batch's whole-market scan ran out of budget before
    // completing, this step continues it (the scan keeps partial
    // progress in-process) now that the history store is warm;
    // when the snapshots are already current it is a pure read.
    await runBatchStep(steps, "weeklytw", "週期望值快照（指數＋台股）", async () => {
      const wp = (await loadMethodParams(ctx)).weekly;
      const taiex = await taiexWeeklyData(ctx, wp);
      const tw = await stockWeeklyData(ctx, wp);
      const dated = tw.stocks.filter((s) =>
        s.windows.some((w) => w.expectedPct != null),
      ).length;
      return {
        ok: taiex.windows.length > 0 && tw.ok,
        message: `指數基準日 ${taiex.asOf ?? "—"}・台股 ${dated}/${WATCHLIST_STOCKS.length} 檔有值（基準日 ${tw.asOf ?? "—"}）`,
      };
    });
  } else {
    await runBatchStep(steps, "intl", "國際指數", async () => {
      const r = await computeUsMarket(ctx);
      return {
        ok: r.ok,
        message: r.ok ? `已取得 ${r.indices.length} 個指數` : r.message,
      };
    });
    // US weekly-expectation snapshot: the US close is final by
    // this morning run, so compute the 14 tickers' results once
    // and store them; usWeeklyData serves/skips when the stored
    // snapshot already matches the newest bars + parameters.
    await runBatchStep(steps, "weeklyus", "週期望值快照（美股）", async () => {
      const wp = (await loadMethodParams(ctx)).weekly;
      const us = await usWeeklyData(ctx, wp);
      const dated = us.stocks.filter((s) =>
        s.windows.some((w) => w.expectedPct != null),
      ).length;
      return {
        ok: us.ok,
        message: `美股 ${dated}/${US_WATCH_STOCKS.length} 檔有值`,
      };
    });
  }

  return {
    ok: steps.every((s) => s.ok),
    batch,
    at: new Date().toISOString(),
    steps,
  };
}
