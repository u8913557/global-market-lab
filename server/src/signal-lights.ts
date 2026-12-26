import {
  type Ctx,
  z,
} from "./runtime";
import {
  INTL_CACHE_MS,
  SIGNAL_MARKET,
  TW_SIGNAL_MARKET,
  TW_SIGNAL_STOCKS,
  TtlSlotCache,
  US_WATCH_STOCKS,
  completedUsBars,
  fetchBarsOrEmpty,
  loadSignalRuleState,
  roundSignal,
  signalLightsCache,
  signalMarketToday,
  signalRuleForDate,
  signalRuleLabel,
  signalRuleStateOut,
  signalRuleStateOutOf,
  storeSignalLightIfMissing,
  type CompletedBars,
  type FetchYearBars,
  type SignalRuleState,
  type UsYearBar,
} from "./shared-international";
import { completedTwBars, twSignalLightsCache } from "./market-signal-analysis";
import { fetchTwYearBars, fetchTwYearBarsRouted } from "./market-taiwan-bars";
import { fetchUsLongBars, fetchUsYearBars } from "./market-daily-bars";
import { srLevelOut } from "./market-support-levels";
import * as schema from "./schema";
import {
  and,
  asc,
  desc,
  eq,
} from "drizzle-orm";
import {
  SIGNAL_LIGHT_THRESHOLDS,
  SIGNAL_RULE_CANDIDATES,
  SR_VOL_THRESHOLDS,
  avoidConfirmationPassed,
  barsFromRows,
  computeSignalIndicators,
  computeSignalLight,
  scanPatterns,
  scanSrVol,
  signalLightAt,
  type Bars,
  type PatternHit,
  type PatternScanResult,
  type SignalLightKind,
  type SignalRuleCandidate,
  type SrVolHit,
  type SrVolResult,
} from "./engine";
import {
  round2,
} from "./shared-market-runtime";
import {
  isoAddDays,
} from "./shared-etf-history";

/** Long-history bars for one Taiwan ticker (diagnostic 3-year
 *  replay): the identical TWSE-first routing as fetchTwYearBars —
 *  STOCK_DAY official monthly reports for listed names (42 months:
 *  3 calendar years + indicator warmup; months already stored in
 *  twse_daily_bars are read back instead of refetched — the same
 *  STOCK_DAY data, the backfill's 已存不重抓 discipline — and
 *  fetched months are stored as they land), Yahoo .TWO for TPEx
 *  names, Yahoo fallback on a STOCK_DAY outage. Only the window
 *  lengthens; the source policy is unchanged. */
async function fetchTwLongBars(
  symbol: string,
  ctx?: Ctx,
): Promise<UsYearBar[]> {
  try {
    return (await fetchTwYearBarsRouted(symbol, true, ctx)).value;
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Signal-light history read + gap backfill (added 2026-12-13,
// completing the 燈號 feature): signal_lights was write-only until
// now — the daily writers accumulated one row per stock per session
// but nothing read them back, so per-day lights and flips were
// invisible. getSignalLightHistory is the read-only query over the
// stored rows (never recomputes, never writes): per stock the
// stored daily lights oldest-first with flip events derived from
// consecutive stored rows, plus a per-date coverage summary against
// the current pool so a partial day (e.g. 2026-12-08 Taiwan, when
// only 13 of 33 were stored) shows its missing symbols by name
// instead of looking complete. backfillSignalLightDate fills such
// a gap honestly: for one past session date it recomputes each
// missing stock's light from the real daily bars ending that day
// (prefix computation, no look-ahead — the same bars and engine as
// the live lights) and inserts only the missing rows; existing
// rows are never rewritten, and a stock whose bars do not cover
// the date (or lack 60 bars of history) stays missing and is
// reported by name — never fabricated. Thresholds unchanged;
// bottom_watch stays an observation flag, not a buy signal.
// ---------------------------------------------------------------------------

const signalHistoryEntryOut = z.object({
  date: z.string(),
  light: z.enum(["buy", "watch", "avoid", "bottom_watch", "insufficient"]),
  // Rule version the stored row was computed under (v1/v2 never
  // mixed: each entry is labelled, runs stop at a version change).
  ruleVersion: z.enum(["v1", "v2"]),
  candidateKey: z.enum(["v2a", "v2b", "v2c"]).nullable(),
  // Close from the stored indicator snapshot, null when the
  // snapshot carries none.
  close: z.number().nullable(),
});

const signalHistoryFlipOut = z.object({
  date: z.string(),
  from: z.enum(["buy", "watch", "avoid", "bottom_watch", "insufficient"]),
  to: z.enum(["buy", "watch", "avoid", "bottom_watch", "insufficient"]),
  fromRuleVersion: z.enum(["v1", "v2"]),
  toRuleVersion: z.enum(["v1", "v2"]),
  // True when the flip coincides with the v1 -> v2 switch: the
  // two lights were computed under different rules.
  versionChanged: z.boolean(),
});

export const signalLightHistoryResponse = z.object({
  market: z.enum(["US", "TW"]),
  ruleState: signalRuleStateOut,
  // Pool size the coverage counts are judged against (the current
  // watchlist pool for the market).
  poolTotal: z.number(),
  totalRows: z.number(),
  firstDate: z.string().nullable(),
  lastDate: z.string().nullable(),
  stocks: z.array(
    z.object({
      symbol: z.string(),
      name: z.string(),
      entries: z.array(signalHistoryEntryOut),
      flips: z.array(signalHistoryFlipOut),
      // Current run: the latest stored light and how many
      // consecutive stored sessions it has held.
      latestLight: z
        .enum(["buy", "watch", "avoid", "bottom_watch", "insufficient"])
        .nullable(),
      latestDate: z.string().nullable(),
      latestRuleVersion: z.enum(["v1", "v2"]).nullable(),
      latestCandidateKey: z.enum(["v2a", "v2b", "v2c"]).nullable(),
      runDays: z.number(),
    }),
  ),
  // One row per stored session date, newest first: how many pool
  // stocks have a stored light that day and which are missing.
  coverage: z.array(
    z.object({
      date: z.string(),
      stored: z.number(),
      missing: z.array(z.string()),
    }),
  ),
});

export type SignalLightHistoryOut = z.infer<typeof signalLightHistoryResponse>;

function signalPool(market: "US" | "TW"): Array<{ symbol: string; name: string }> {
  return market === "TW" ? TW_SIGNAL_STOCKS : US_WATCH_STOCKS;
}

export async function loadSignalLightHistory(
  ctx: Ctx,
  market: "US" | "TW",
): Promise<SignalLightHistoryOut> {
  const pool = signalPool(market);
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.signalLights)
    .where(eq(schema.signalLights.market, market))
    .orderBy(asc(schema.signalLights.date), asc(schema.signalLights.symbol));
  const bySymbol = new Map<string, SignalLightHistoryOut["stocks"][number]>();
  for (const s of pool) {
    bySymbol.set(s.symbol, {
      symbol: s.symbol,
      name: s.name,
      entries: [],
      flips: [],
      latestLight: null,
      latestDate: null,
      latestRuleVersion: null,
      latestCandidateKey: null,
      runDays: 0,
    });
  }
  const storedByDate = new Map<string, Set<string>>();
  for (const row of rows) {
    let set = storedByDate.get(row.date);
    if (!set) {
      set = new Set();
      storedByDate.set(row.date, set);
    }
    set.add(row.symbol);
    // Rows for symbols no longer in the pool still count toward
    // totalRows/coverage dates but get no per-stock section.
    const stock = bySymbol.get(row.symbol);
    if (!stock) continue;
    let close: number | null = null;
    try {
      const snap = JSON.parse(row.snapshot) as {
        indicators?: { close?: unknown } | null;
      };
      const c = snap.indicators?.close;
      if (typeof c === "number" && Number.isFinite(c)) close = c;
    } catch {
      close = null;
    }
    const prev = stock.entries[stock.entries.length - 1];
    if (prev && prev.light !== row.light) {
      stock.flips.push({
        date: row.date,
        from: prev.light,
        to: row.light,
        fromRuleVersion: prev.ruleVersion,
        toRuleVersion: row.ruleVersion,
        versionChanged:
          prev.ruleVersion !== row.ruleVersion ||
          prev.candidateKey !== row.candidateKey,
      });
    }
    stock.entries.push({
      date: row.date,
      light: row.light,
      ruleVersion: row.ruleVersion,
      candidateKey: row.candidateKey,
      close,
    });
  }
  for (const stock of bySymbol.values()) {
    const last = stock.entries[stock.entries.length - 1];
    if (!last) continue;
    stock.latestLight = last.light;
    stock.latestDate = last.date;
    stock.latestRuleVersion = last.ruleVersion;
    stock.latestCandidateKey = last.candidateKey;
    let run = 0;
    for (let i = stock.entries.length - 1; i >= 0; i--) {
      const entry = stock.entries[i];
      // A run never spans a rule-version change (v1/v2 不混算）.
      if (
        entry?.light !== last.light ||
        entry?.ruleVersion !== last.ruleVersion ||
        entry?.candidateKey !== last.candidateKey
      ) {
        break;
      }
      run += 1;
    }
    stock.runDays = run;
  }
  const coverage = [...storedByDate.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([date, set]) => ({
      date,
      stored: pool.filter((s) => set.has(s.symbol)).length,
      missing: pool.filter((s) => !set.has(s.symbol)).map((s) => s.symbol),
    }));
  const dates = [...storedByDate.keys()].sort();
  const ruleState = await loadSignalRuleState(ctx, market);
  return {
    market,
    ruleState: signalRuleStateOutOf(ruleState),
    poolTotal: pool.length,
    totalRows: rows.length,
    firstDate: dates[0] ?? null,
    lastDate: dates[dates.length - 1] ?? null,
    stocks: [...bySymbol.values()],
    coverage,
  };
}

const signalBackfillDateOut = z.object({
  ok: z.boolean(),
  message: z.string(),
  market: z.enum(["US", "TW"]),
  date: z.string(),
  poolTotal: z.number(),
  alreadyStored: z.number(),
  filled: z.array(
    z.object({
      symbol: z.string(),
      name: z.string(),
      light: z.enum(["buy", "watch", "avoid", "bottom_watch"]),
      ruleVersion: z.enum(["v1", "v2"]),
      candidateKey: z.enum(["v2a", "v2b", "v2c"]).nullable(),
    }),
  ),
  // Stocks that could not be honestly recomputed for the date,
  // each with the reason — left missing, never fabricated.
  stillMissing: z.array(
    z.object({ symbol: z.string(), name: z.string(), reason: z.string() }),
  ),
  storedAfter: z.number(),
});

type SignalBackfillDateOut = z.infer<typeof signalBackfillDateOut>;

/** Recompute and insert the missing signal_lights rows for one
 *  past session date. Only stocks with no stored row that day are
 *  touched; the light comes from computeSignalLight over the real
 *  daily bars up to and including that date (the same bar sources
 *  as the live lights: TWSE-first routed bars for TW, Yahoo for
 *  US). A stock is left missing when its bars do not include the
 *  date itself or the engine reports insufficient history. */
async function backfillSignalLightDate(
  ctx: Ctx,
  market: "US" | "TW",
  date: string,
): Promise<SignalBackfillDateOut> {
  const pool = signalPool(market);
  const db = ctx.db<typeof schema>();
  const existing = await db
    .select({ symbol: schema.signalLights.symbol })
    .from(schema.signalLights)
    .where(
      and(
        eq(schema.signalLights.market, market),
        eq(schema.signalLights.date, date),
      ),
    );
  const have = new Set(existing.map((r) => r.symbol));
  const missingPool = pool.filter((s) => !have.has(s.symbol));
  // A gap before the v2 effective date is backfilled under v1,
  // on/after it under the adopted candidate — never restated.
  const ruleState = await loadSignalRuleState(ctx, market);
  if (ruleState.loadError) {
    // Rule in force unknown: filling under the v1 fallback could
    // permanently stamp the wrong rule version. Skip this date;
    // the gap stays visible and can be backfilled on a later run.
    const marketLabel = market === "TW" ? "台股" : "美股";
    return {
      ok: false,
      message: `${marketLabel}燈號 ${date} 未補算：規則狀態查詢失敗（${ruleState.loadError}），生效規則未知，避免以錯誤規則寫入；既有紀錄未更動，稍後重跑即可補上。`,
      market,
      date,
      poolTotal: pool.length,
      alreadyStored: have.size,
      filled: [],
      stillMissing: missingPool.map((s) => ({
        symbol: s.symbol,
        name: s.name,
        reason: "規則狀態查詢失敗，未補算",
      })),
      storedAfter: have.size,
    };
  }
  const rule = signalRuleForDate(ruleState, date);
  const filled: SignalBackfillDateOut["filled"] = [];
  const stillMissing: SignalBackfillDateOut["stillMissing"] = [];
  await Promise.all(
    missingPool.map(async (s) => {
      const bars = await fetchBarsOrEmpty(
        market === "TW" ? fetchTwYearBars : fetchUsYearBars,
        s.symbol,
      );
      const idx = bars.findIndex((b) => b.date === date);
      if (idx < 0) {
        stillMissing.push({
          symbol: s.symbol,
          name: s.name,
          reason: "日線來源沒有該交易日的資料，未補造",
        });
        return;
      }
      try {
        const result = roundSignal(
          computeSignalLight(barsFromRows(bars.slice(0, idx + 1)), rule),
        );
        if (result.light === "insufficient" || result.date !== date) {
          stillMissing.push({
            symbol: s.symbol,
            name: s.name,
            reason: `該日以前日線不足 ${SIGNAL_LIGHT_THRESHOLDS.minBars} 根，燈號資料不足，未補造`,
          });
          return;
        }
        // Insert-if-missing: a concurrent writer storing first also
        // counts as present for this date.
        await storeSignalLightIfMissing(ctx, market, s.symbol, result);
        filled.push({
          symbol: s.symbol,
          name: s.name,
          light: result.light,
          ruleVersion: result.ruleVersion,
          candidateKey: result.candidateKey,
        });
      } catch {
        // One stock's computation/write failure must not sink the
        // whole backfill (Promise.all would reject and lose the
        // storedAfter tally and the response).
        stillMissing.push({
          symbol: s.symbol,
          name: s.name,
          reason: "燈號計算失敗",
        });
      }
    }),
  );
  filled.sort((a, b) => a.symbol.localeCompare(b.symbol));
  stillMissing.sort((a, b) => a.symbol.localeCompare(b.symbol));
  const after = await db
    .select({ symbol: schema.signalLights.symbol })
    .from(schema.signalLights)
    .where(
      and(
        eq(schema.signalLights.market, market),
        eq(schema.signalLights.date, date),
      ),
    );
  const storedAfter = pool.filter((s) =>
    after.some((r) => r.symbol === s.symbol),
  ).length;
  if (filled.length > 0) {
    if (market === "TW") twSignalLightsCache.clear();
    else signalLightsCache.clear();
    ctx.invalidateQueries();
  }
  const marketLabel = market === "TW" ? "台股" : "美股";
  return {
    ok: stillMissing.length === 0,
    message:
      missingPool.length === 0
        ? `${marketLabel}燈號 ${date} 已齊全（${storedAfter}／${pool.length} 檔），無需補算，既有紀錄未更動。`
        : `${marketLabel}燈號 ${date} 補算完成：原已存 ${have.size} 檔、本次以當日真實日線補上 ${filled.length} 檔，該日現存 ${storedAfter}／${pool.length} 檔${stillMissing.length > 0 ? `；仍缺 ${stillMissing.length} 檔（${stillMissing.map((m) => m.symbol).join("、")}），原因見明細，未補造` : "，已齊全"}。既有紀錄未更動。`,
    market,
    date,
    poolTotal: pool.length,
    alreadyStored: have.size,
    filled,
    stillMissing,
    storedAfter,
  };
}

export const signalBackfillResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  market: z.enum(["US", "TW"]),
  results: z.array(signalBackfillDateOut),
});

export type SignalBackfillOut = z.infer<typeof signalBackfillResponse>;

/** Backfill several gap dates in one call (the 2026-12-08 Taiwan
 *  gap plus 7805's missing 2026-12-09 row): each date is repaired
 *  independently by backfillSignalLightDate — insert-missing only,
 *  existing rows untouched, unrecoverable stocks reported. */
export async function backfillSignalLightDates(
  ctx: Ctx,
  market: "US" | "TW",
  dates: string[],
): Promise<SignalBackfillOut> {
  const results: SignalBackfillDateOut[] = [];
  for (const date of dates) {
    results.push(await backfillSignalLightDate(ctx, market, date));
  }
  const missingTotal = results.reduce(
    (n, r) => n + r.stillMissing.length,
    0,
  );
  return {
    ok: missingTotal === 0,
    message: results.map((r) => r.message).join(" "),
    market,
    results,
  };
}

// ---------------------------------------------------------------------------
// 型態與背離掃描 (pattern / divergence / volume scan, added
// 2026-12-11) — scanPatterns (engine.ts) over the SAME watchlist
// Taiwan watchlist pool and the SAME daily bars as the
// Taiwan signal lights (fetchTwYearBars + completedTwBars: only
// completed Taiwan sessions, the 14-day staleness guard sized for
// the Lunar New Year closure). Three fact families per stock —
// K線型態， price-vs-RSI / price-vs-MACD divergences, and volume-
// price anomalies — each hit dated to its occurrence session with
// a one-line factual note. No direction calls, no advice.
// Series that are effectively close-only (the OTC bond ETFs: no
// real intraday range in the feed) are scanned only for what
// closes can prove — the engine reports hasOhlc / hasVolume per
// stock and the page discloses which stocks were close-only.
// Results are cached 10 minutes like the lights; hits are stored
// in pattern_signals keyed by (basis_date, symbol, kind,
// signal_date) — the daily writer is updatePatternScan on the
// 14:05 Asia/Taipei run, and the read path stores best-effort for
// a basis date it computed first, exactly like the lights.
// ---------------------------------------------------------------------------

const patternSignalOut = z.object({
  symbol: z.string(),
  name: z.string(),
  category: z.enum(["pattern", "divergence", "volume"]),
  kind: z.string(),
  // Occurrence session date, YYYY-MM-DD.
  date: z.string(),
  note: z.string(),
  // First swing-point date for the two-point kinds (divergences
  // and double bottoms carry detail.date1 from the engine); the
  // focus chart uses it to anchor the marker / connector at the
  // earlier swing point. Null for single-bar kinds.
  anchorDate: z.string().nullable(),
});

const patternScopeOut = z.object({
  symbol: z.string(),
  name: z.string(),
  // The stock's own basis session (its latest completed bar).
  basisDate: z.string().nullable(),
  // False = effectively close-only feed: only close-provable
  // families were scanned for this stock.
  ohlc: z.boolean(),
  volume: z.boolean(),
});

export const patternScanResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  // The freshest basis date across the watchlist stocks (YYYY-MM-DD).
  asOf: z.string().nullable(),
  signals: z.array(patternSignalOut),
  scopes: z.array(patternScopeOut),
});

export type PatternScanOut = z.infer<typeof patternScanResponse>;

/** One stock's simple-scan outcome: result is null exactly when
 *  the feed was stale/missing (stale: true). */
type SimpleStockScan<R> = {
  symbol: string;
  name: string;
  stale: boolean;
  basisDate: string | null;
  result: R | null;
};

type PatternStockScan = SimpleStockScan<PatternScanResult>;

/** Per-stock scan shared by the pattern and SR/vol twins, which
 *  differ only in engine (scanPatterns / scanSrVol). Failure
 *  semantics are preserved exactly as the twins had them, and
 *  they differ from the signal lights on purpose-or-not: a fetch
 *  failure or stale feed degrades that one stock to
 *  { stale: true, result: null }, but the engine call is NOT
 *  wrapped — an engine throw rejects the whole Promise.all
 *  batch. Do not "fix" that into per-stock result: null here;
 *  changing the scans' failure behavior is the user's call. */
async function computeSimpleScan<R>(
  pool: ReadonlyArray<{ symbol: string; name: string }>,
  fetchBars: FetchYearBars,
  completed: CompletedBars,
  engine: (bars: Bars) => R,
): Promise<Array<SimpleStockScan<R>>> {
  return Promise.all(
    pool.map(async (s) => {
      const bars = await fetchBarsOrEmpty(fetchBars, s.symbol);
      const { bars: usable, stale } = completed(bars);
      const basisDate = usable[usable.length - 1]?.date ?? null;
      if (stale || usable.length === 0) {
        return {
          symbol: s.symbol,
          name: s.name,
          stale: true,
          basisDate,
          result: null,
        };
      }
      return {
        symbol: s.symbol,
        name: s.name,
        stale: false,
        basisDate,
        result: engine(barsFromRows(usable)),
      };
    }),
  );
}

export async function computePatternScan(ctx?: Ctx): Promise<PatternStockScan[]> {
  return computeSimpleScan(
    TW_SIGNAL_STOCKS,
    (symbol) => fetchTwYearBars(symbol, ctx),
    completedTwBars,
    scanPatterns,
  );
}

/** Persist one scan hit when its (basis_date, symbol, kind,
 *  signal_date) row does not exist yet; returns true when a row
 *  was inserted. Never overwrites — a stored scan result for a
 *  basis date stands. */
export async function storePatternSignalIfMissing(
  ctx: Ctx,
  basisDate: string,
  symbol: string,
  hit: PatternHit,
): Promise<boolean> {
  const db = ctx.db<typeof schema>();
  const inserted = await db
    .insert(schema.patternSignals)
    .values({
      basisDate,
      symbol,
      category: hit.category,
      kind: hit.kind,
      signalDate: hit.date,
      note: hit.note,
      detail: JSON.stringify(hit.detail),
    })
    .onConflictDoNothing()
    .returning({ id: schema.patternSignals.id });
  return inserted.length > 0;
}

export const patternScanCache = new TtlSlotCache<PatternScanOut>(INTL_CACHE_MS);

export async function buildPatternScan(ctx: Ctx): Promise<PatternScanOut> {
  const cachedScan = patternScanCache.get();
  if (cachedScan) return cachedScan;
  const computed = await computePatternScan(ctx);
  const signals: PatternScanOut["signals"] = [];
  const scopes: PatternScanOut["scopes"] = [];
  let asOf: string | null = null;
  for (const entry of computed) {
    scopes.push({
      symbol: entry.symbol,
      name: entry.name,
      basisDate: entry.stale ? null : entry.basisDate,
      ohlc: entry.result?.hasOhlc ?? false,
      volume: entry.result?.hasVolume ?? false,
    });
    if (entry.stale || !entry.result || !entry.basisDate) continue;
    if (asOf == null || entry.basisDate > asOf) asOf = entry.basisDate;
    for (const hit of entry.result.hits) {
      signals.push({
        symbol: entry.symbol,
        name: entry.name,
        category: hit.category,
        kind: hit.kind,
        date: hit.date,
        note: hit.note,
        anchorDate:
          typeof hit.detail.date1 === "string" ? hit.detail.date1 : null,
      });
      try {
        await storePatternSignalIfMissing(
          ctx,
          entry.basisDate,
          entry.symbol,
          hit,
        );
      } catch {
        // History is best-effort on the read path; the 14:05 cron
        // action is the durable writer and reports its own failures.
      }
    }
  }
  signals.sort(
    (a, b) =>
      b.date.localeCompare(a.date) ||
      a.symbol.localeCompare(b.symbol) ||
      a.kind.localeCompare(b.kind),
  );
  const value: PatternScanOut = {
    ok: computed.some((e) => !e.stale),
    message: "型態與背離掃描完成",
    asOf,
    signals,
    scopes,
  };
  if (value.ok) patternScanCache.set(value);
  return value;
}

const srVolSignalOut = z.object({
  symbol: z.string(),
  name: z.string(),
  category: z.enum(["sr", "volatility"]),
  kind: z.string(),
  date: z.string(),
  note: z.string(),
});

const srVolStockOut = z.object({
  symbol: z.string(),
  name: z.string(),
  basisDate: z.string().nullable(),
  ohlc: z.boolean(),
  close: z.number().nullable(),
  support: srLevelOut.nullable(),
  resistance: srLevelOut.nullable(),
  ma20: z.number().nullable(),
  biasPct: z.number().nullable(),
  bbWidthPct: z.number().nullable(),
  bbPercentile: z.number().nullable(),
  atr14: z.number().nullable(),
  atrMedian: z.number().nullable(),
  atrRatio: z.number().nullable(),
  high60: z.number().nullable(),
  drawdownPct: z.number().nullable(),
});

export const srVolScanResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  asOf: z.string().nullable(),
  thresholds: z.object({
    lookback: z.number(),
    clusterTolPct: z.number(),
    minTouches: z.number(),
    biasPct: z.number(),
    bbLookback: z.number(),
    bbSqueezePctile: z.number(),
    bbExpandPctile: z.number(),
    atrPeriod: z.number(),
    atrLookback: z.number(),
    atrRatio: z.number(),
    ddWindow: z.number(),
    ddPct: z.number(),
  }),
  signals: z.array(srVolSignalOut),
  stocks: z.array(srVolStockOut),
});

export type SrVolScanOut = z.infer<typeof srVolScanResponse>;

export const SR_VOL_THRESHOLDS_OUT = {
  lookback: SR_VOL_THRESHOLDS.lookback,
  clusterTolPct: SR_VOL_THRESHOLDS.clusterTolPct,
  minTouches: SR_VOL_THRESHOLDS.minTouches,
  biasPct: SR_VOL_THRESHOLDS.biasPct,
  bbLookback: SR_VOL_THRESHOLDS.bbLookback,
  bbSqueezePctile: SR_VOL_THRESHOLDS.bbSqueezePctile,
  bbExpandPctile: SR_VOL_THRESHOLDS.bbExpandPctile,
  atrPeriod: SR_VOL_THRESHOLDS.atrPeriod,
  atrLookback: SR_VOL_THRESHOLDS.atrLookback,
  atrRatio: SR_VOL_THRESHOLDS.atrRatio,
  ddWindow: SR_VOL_THRESHOLDS.ddWindow,
  ddPct: SR_VOL_THRESHOLDS.ddPct,
};

type SrVolStockScan = SimpleStockScan<SrVolResult>;

export async function computeSrVolScan(ctx?: Ctx): Promise<SrVolStockScan[]> {
  return computeSimpleScan(
    TW_SIGNAL_STOCKS,
    (symbol) => fetchTwYearBars(symbol, ctx),
    completedTwBars,
    scanSrVol,
  );
}

export async function storeSrVolSignalIfMissing(
  ctx: Ctx,
  basisDate: string,
  symbol: string,
  hit: SrVolHit,
): Promise<boolean> {
  const db = ctx.db<typeof schema>();
  const inserted = await db
    .insert(schema.srVolSignals)
    .values({
      basisDate,
      symbol,
      category: hit.category,
      kind: hit.kind,
      signalDate: hit.date,
      note: hit.note,
      detail: JSON.stringify(hit.detail),
    })
    .onConflictDoNothing()
    .returning({ id: schema.srVolSignals.id });
  return inserted.length > 0;
}

export const srVolScanCache = new TtlSlotCache<SrVolScanOut>(INTL_CACHE_MS);

export async function buildSrVolScan(ctx: Ctx): Promise<SrVolScanOut> {
  const cachedScan = srVolScanCache.get();
  if (cachedScan) return cachedScan;
  const computed = await computeSrVolScan(ctx);
  const signals: SrVolScanOut["signals"] = [];
  const stocks: SrVolScanOut["stocks"] = [];
  let asOf: string | null = null;
  for (const entry of computed) {
    const r = entry.stale ? null : entry.result;
    stocks.push({
      symbol: entry.symbol,
      name: entry.name,
      basisDate: r?.basisDate ?? null,
      ohlc: r?.hasOhlc ?? false,
      close: r?.close ?? null,
      support: r?.support ?? null,
      resistance: r?.resistance ?? null,
      ma20: r?.ma20 ?? null,
      biasPct: r?.biasPct ?? null,
      bbWidthPct: r?.bbWidthPct ?? null,
      bbPercentile: r?.bbPercentile ?? null,
      atr14: r?.atr14 ?? null,
      atrMedian: r?.atrMedian ?? null,
      atrRatio: r?.atrRatio ?? null,
      high60: r?.high60 ?? null,
      drawdownPct: r?.drawdownPct ?? null,
    });
    if (entry.stale || !entry.result || !entry.basisDate) continue;
    if (asOf == null || entry.basisDate > asOf) asOf = entry.basisDate;
    for (const hit of entry.result.hits) {
      signals.push({
        symbol: entry.symbol,
        name: entry.name,
        category: hit.category,
        kind: hit.kind,
        date: hit.date,
        note: hit.note,
      });
      try {
        await storeSrVolSignalIfMissing(
          ctx,
          entry.basisDate,
          entry.symbol,
          hit,
        );
      } catch {
        // Best-effort on the read path; the 14:05 cron action is
        // the durable writer.
      }
    }
  }
  signals.sort(
    (a, b) =>
      b.date.localeCompare(a.date) ||
      a.symbol.localeCompare(b.symbol) ||
      a.kind.localeCompare(b.kind),
  );
  const value: SrVolScanOut = {
    ok: computed.some((e) => !e.stale),
    message: "支撐壓力與波動掃描完成",
    asOf,
    thresholds: SR_VOL_THRESHOLDS_OUT,
    signals,
    stocks,
  };
  if (value.ok) srVolScanCache.set(value);
  return value;
}

// ---------------------------------------------------------------------------
// Signal-light historical replay + walk-forward (Phase 1b, added
// 2026-12-10) — validates the v1 thresholds WITHOUT changing them:
// SIGNAL_LIGHT_THRESHOLDS is read, never written; candidate
// results reach the live engine only through the recorded
// adoption decision, never directly from a replay. The replay walks
// each of the 14 US tickers' Yahoo 1-year daily bars day by day,
// reading each day's light off indicator columns computed once over
// the full series (every column is causal — windowed or recursive
// over past bars only — so the value read at day i is exactly the
// no-look-ahead prefix value of that day, bit for bit).
// Scoring follows the research report §3.4:
//   - 買進 buy: forward 5 / 20-session close up = right, down =
//     wrong (an exactly-flat forward close is neither — counted
//     separately and excluded from the hit rate).
//   - 避開 avoid: forward close down = right, up = wrong.
//   - 抄底觀察 bottom_watch: within the next 10 sessions the close
//     reaches +5% from the signal-day close before any close
//     breaks −5% = right; a −5% break first, or 10 full sessions
//     with no +5% rebound, = wrong; a truncated window with
//     neither event is unscored (pending).
//   - 觀望 watch: never scored (it is the default, not a call).
// Days without enough forward bars are unscored, never guessed.
// The same completed-session / staleness guard as Phase 1 applies
// (completedUsBars): a stale or missing feed makes that ticker
// 資料不足 and it is excluded from every aggregate — old data
// never produces a replay light.
//
// Walk-forward (the codebase's established 60/40 shape, cf. the
// method optimizer): per ticker the replay days split by signal
// date into an in-sample first 60% and an out-of-sample last 40%.
// Since 2026-12-13 (v2 candidates + expectancy, user: 「修規則 +
// 計分方式」) scoring is dual-track — direction hit rates as
// above, plus per-signal expectancy (buy: forward return; avoid:
// minus the forward return, i.e. decline avoided or opportunity
// cost; bottom_watch: rebound-trade exit return; pooled mean and
// payoff ratio) — and selection is over three pre-declared v2
// STRUCTURE candidates (engine.ts SIGNAL_RULE_CANDIDATES: avoid
// leg + downtrend-continuation confirmation, bottom rebound
// scoring relaxed), chosen in-sample by overall expectancy and
// compared untouched against the v1 baseline out-of-sample. The
// old %b/RSI threshold-variant grid is retired: tuning caps
// in-sample never won out-of-sample. Candidate lights are
// re-derived analytically from the base day's snapshot (only the
// avoid leg changes); the replay totals/gate always remain the
// v1 baseline, and daily adoption is a separate recorded
// decision (evaluateSignalLightV2Adoption). The verdict (the
// Phase 2 gate) applies the four criteria the user confirmed on
// 2026-12-10 (sample size, combined hit rate vs chance,
// out-of-sample stability, light noisiness) with thresholds
// unchanged — all four must pass; each candidate is also judged
// by the same four criteria informationally.
//
//// Phase 3 (added 2026-12-10) runs the IDENTICAL replay for the
// Taiwan watchlist pool (Yahoo .TW/.TWO bars,
// completedTwBars guard) via TW_REPLAY_CONFIG — same scoring, same
// walk-forward, same four criteria; only the gate wording differs
// （通過：可進選股帳戶 / 未通過：不進選股帳戶）. No selection sim
// account is built in this phase either way.
//
// Diagnostic 3-year rerun (added 2026-12-13, user: 「拉長歷史重跑
// 一次看看」): both markets also run the identical replay with the
// signal window lengthened to the last 3 calendar years (bars
// fetched with ~120 extra warmup days; warmup days feed the
// indicators only, never count as signal days). Engine,
// thresholds, scoring, the 60/40 split and the sources (Yahoo
// daily bars for US / TPEx, TWSE STOCK_DAY for listed TW names)
// are unchanged. The 3-year result is archived separately
// (signal_replay_runs.window_years = 3) and shown as a diagnostic
// comparison; the gate verdict remains the 1-year run's, and even
// a 3-year pass opens no account and changes no threshold.
// ---------------------------------------------------------------------------

type ReplayDay = {
  /** Index into the ticker's usable bars (forward scoring). */
  idx: number;
  date: string;
  light: Exclude<SignalLightKind, "insufficient">;
  close: number;
  pctB: number;
  rsi: number;
  /** v2 avoid-confirmation inputs from the day's snapshot. */
  ret5: number;
  isNew20Low: boolean;
  ma20Slope5: number;
  bottomMatched: boolean;
  /** v1 avoid leg matched (before any v2 confirmation). */
  avoidMatched: boolean;
  buyAboveMa: boolean;
  buyTrendLeg: boolean;
  buyMacd: boolean;
  buyRet20: boolean;
  /** Watch day whose ONLY failed buy condition is the %b cap. */
  pctbEdge: boolean;
};


/** Direction counts plus per-signal P&L accumulation (added
 *  2026-12-13, 方向＋期望值雙軌）: pnl is the signal's forward
 *  profit in % — buy: forward return; avoid: minus the forward
 *  return (positive = decline avoided, negative = opportunity
 *  cost of avoiding a riser); bottom_watch: the rebound trade's
 *  exit return (barrier or window-end close). Each scored signal
 *  day counts once; overlapping signals are not a portfolio and
 *  no costs are deducted — expectancy here describes the light,
 *  not a tradable account. */
type ScoreBucket = {
  scored: number;
  right: number;
  wrong: number;
  flat: number;
  pnlSum: number;
  pnlCount: number;
  winSum: number;
  winCount: number;
  /** Sum of |pnl| over losing signals (positive magnitude). */
  lossSum: number;
  lossCount: number;
};

type BuyScore = ScoreBucket & { retSum: number; retCount: number };

function emptyBucket(): ScoreBucket {
  return {
    scored: 0,
    right: 0,
    wrong: 0,
    flat: 0,
    pnlSum: 0,
    pnlCount: 0,
    winSum: 0,
    winCount: 0,
    lossSum: 0,
    lossCount: 0,
  };
}

function emptyBuyScore(): BuyScore {
  return { ...emptyBucket(), retSum: 0, retCount: 0 };
}

function addPnl(bucket: ScoreBucket, pnl: number): void {
  bucket.pnlSum += pnl;
  bucket.pnlCount += 1;
  if (pnl > 0) {
    bucket.winSum += pnl;
    bucket.winCount += 1;
  } else if (pnl < 0) {
    bucket.lossSum += -pnl;
    bucket.lossCount += 1;
  }
}

function mergeBucket(a: ScoreBucket, b: ScoreBucket): ScoreBucket {
  return {
    scored: a.scored + b.scored,
    right: a.right + b.right,
    wrong: a.wrong + b.wrong,
    flat: a.flat + b.flat,
    pnlSum: a.pnlSum + b.pnlSum,
    pnlCount: a.pnlCount + b.pnlCount,
    winSum: a.winSum + b.winSum,
    winCount: a.winCount + b.winCount,
    lossSum: a.lossSum + b.lossSum,
    lossCount: a.lossCount + b.lossCount,
  };
}

function mergeBuyScore(a: BuyScore, b: BuyScore): BuyScore {
  return {
    ...mergeBucket(a, b),
    retSum: a.retSum + b.retSum,
    retCount: a.retCount + b.retCount,
  };
}

function avgPnlOf(b: ScoreBucket): number | null {
  return b.pnlCount > 0 ? b.pnlSum / b.pnlCount : null;
}

function hitRateOf(b: ScoreBucket): number | null {
  const decided = b.right + b.wrong;
  return decided > 0 ? Math.round((b.right / decided) * 1000) / 10 : null;
}

type SegmentAcc = {
  days: number;
  buy5: BuyScore;
  buy20: BuyScore;
  avoid5: ScoreBucket;
  avoid20: ScoreBucket;
  bottom10: ScoreBucket;
};

export function emptySegment(): SegmentAcc {
  return {
    days: 0,
    buy5: emptyBuyScore(),
    buy20: emptyBuyScore(),
    avoid5: emptyBucket(),
    avoid20: emptyBucket(),
    bottom10: emptyBucket(),
  };
}

function mergeSegment(a: SegmentAcc, b: SegmentAcc): SegmentAcc {
  return {
    days: a.days + b.days,
    buy5: mergeBuyScore(a.buy5, b.buy5),
    buy20: mergeBuyScore(a.buy20, b.buy20),
    avoid5: mergeBucket(a.avoid5, b.avoid5),
    avoid20: mergeBucket(a.avoid20, b.avoid20),
    bottom10: mergeBucket(a.bottom10, b.bottom10),
  };
}

/** bottom_watch rebound scoring rule: +5% within `window`
 *  sessions before breaking `downPct` (v1: 10 / −5; v2 candidates
 *  relax one or both). The trade P&L exits at the barrier close,
 *  or at the window-end close when neither barrier is touched. */
type BottomScoreRule = { window: number; downPct: number };
const V1_BOTTOM_RULE: BottomScoreRule = { window: 10, downPct: -5 };

/** Walk-forward split: first 60% of each ticker's signal days are
 *  the in-sample segment, the rest out-of-sample. */
const REPLAY_SPLIT = 0.6;

type BottomOutcome = {
  outcome: "right" | "wrong" | "pending";
  exitRet: number | null;
};

/** bottom_watch rebound outcome for one day under one scoring rule
 *  (null when the day's close cannot anchor a trade). */
function bottomOutcomeOf(
  day: ReplayDay,
  closes: number[],
  bottomRule: BottomScoreRule,
): BottomOutcome | null {
  const c0 = closes[day.idx];
  if (c0 == null || !(c0 > 0)) return null;
  let outcome: BottomOutcome["outcome"] = "pending";
  let exitRet: number | null = null;
  let windowFull = true;
  for (let j = 1; j <= bottomRule.window; j++) {
    const c = closes[day.idx + j];
    if (c == null) {
      windowFull = false;
      break;
    }
    const ret = (c / c0 - 1) * 100;
    if (ret <= bottomRule.downPct) {
      outcome = "wrong";
      exitRet = ret;
      break;
    }
    if (ret >= 5) {
      outcome = "right";
      exitRet = ret;
      break;
    }
    if (j === bottomRule.window) exitRet = ret;
  }
  if (outcome === "pending" && windowFull) outcome = "wrong";
  return { outcome, exitRet };
}

/** Add one day's precomputed forward outcome to a segment under
 *  one light label. `acc.days` is set by the caller. */
function applyDayScore(
  acc: SegmentAcc,
  light: ReplayDay["light"],
  fwd5: number | null,
  fwd20: number | null,
  bottom: BottomOutcome | null,
): void {
  if (light === "buy" || light === "avoid") {
    for (const horizon of [5, 20] as const) {
      const ret = horizon === 5 ? fwd5 : fwd20;
      if (ret == null) continue;
      const isBuy = light === "buy";
      const bucket = isBuy
        ? horizon === 5
          ? acc.buy5
          : acc.buy20
        : horizon === 5
          ? acc.avoid5
          : acc.avoid20;
      bucket.scored += 1;
      if (ret === 0) bucket.flat += 1;
      else if (isBuy ? ret > 0 : ret < 0) bucket.right += 1;
      else bucket.wrong += 1;
      addPnl(bucket, isBuy ? ret : -ret);
      if (isBuy) {
        const bs = bucket as BuyScore;
        bs.retSum += ret;
        bs.retCount += 1;
      }
    }
  } else if (light === "bottom_watch" && bottom) {
    if (bottom.outcome === "right") {
      acc.bottom10.scored += 1;
      acc.bottom10.right += 1;
      if (bottom.exitRet != null) addPnl(acc.bottom10, bottom.exitRet);
    } else if (bottom.outcome === "wrong") {
      acc.bottom10.scored += 1;
      acc.bottom10.wrong += 1;
      if (bottom.exitRet != null) addPnl(acc.bottom10, bottom.exitRet);
    }
  }
}

type CandidateScoring = {
  inSeg: SegmentAcc;
  outSeg: SegmentAcc;
  totals: SegmentAcc;
  dist: { buy: number; watch: number; avoid: number; bottom: number };
  buyRuns: number;
};

/** Everything the replay aggregates from one ticker's days: the
 *  v1 stock total, its walk-forward in/out segments, and each v2
 *  candidate's in/out/total segments with light distribution. */
type ReplayScoring = {
  stock: SegmentAcc;
  inSeg: SegmentAcc;
  outSeg: SegmentAcc;
  candidates: CandidateScoring[];
};

function emptyReplayScoring(): ReplayScoring {
  return {
    stock: emptySegment(),
    inSeg: emptySegment(),
    outSeg: emptySegment(),
    candidates: SIGNAL_RULE_CANDIDATES.map(() => ({
      inSeg: emptySegment(),
      outSeg: emptySegment(),
      totals: emptySegment(),
      dist: { buy: 0, watch: 0, avoid: 0, bottom: 0 },
      buyRuns: 0,
    })),
  };
}

/**
 * Score one ticker's replay days in ONE pass, per report §3.4 plus
 * the expectancy P&L per scored signal (see ScoreBucket). This
 * replaces thirteen separate segment scorings of the same days
 * (stock total, market total, walk-forward in/out, and in/out/total
 * for each of the three v2 candidates): each day's forward returns
 * are computed once and shared by every segment and candidate, and
 * only the bottom_watch window walk repeats per candidate because
 * its window/barrier differ by candidate. Every accumulator still
 * receives its days in the original order, so all sums (and thus
 * every reported number) are identical to the thirteen-pass form.
 */
function scoreReplayDays(
  days: ReplayDay[],
  closes: number[],
): ReplayScoring {
  const cut = Math.floor(days.length * REPLAY_SPLIT);
  const scoring = emptyReplayScoring();
  scoring.stock.days = days.length;
  scoring.inSeg.days = cut;
  scoring.outSeg.days = days.length - cut;
  for (const cs of scoring.candidates) {
    cs.inSeg.days = cut;
    cs.outSeg.days = days.length - cut;
    cs.totals.days = days.length;
  }
  const fwdRet = (idx: number, horizon: number): number | null => {
    const base = closes[idx];
    const fwd = closes[idx + horizon];
    if (base == null || fwd == null || !(base > 0)) return null;
    return (fwd / base - 1) * 100;
  };
  const prevCandLight: Array<ReplayDay["light"] | null> =
    SIGNAL_RULE_CANDIDATES.map(() => null);
  for (let k = 0; k < days.length; k++) {
    const day = days[k];
    if (!day) continue;
    const inSample = k < cut;
    const candLights = SIGNAL_RULE_CANDIDATES.map((candidate) =>
      candidateLight(day, candidate),
    );
    const needsFwd =
      day.light === "buy" ||
      day.light === "avoid" ||
      candLights.some((l) => l === "buy" || l === "avoid");
    const fwd5 = needsFwd ? fwdRet(day.idx, 5) : null;
    const fwd20 = needsFwd ? fwdRet(day.idx, 20) : null;
    const bottomV1 =
      day.light === "bottom_watch"
        ? bottomOutcomeOf(day, closes, V1_BOTTOM_RULE)
        : null;
    applyDayScore(scoring.stock, day.light, fwd5, fwd20, bottomV1);
    applyDayScore(
      inSample ? scoring.inSeg : scoring.outSeg,
      day.light,
      fwd5,
      fwd20,
      bottomV1,
    );
    SIGNAL_RULE_CANDIDATES.forEach((candidate, ci) => {
      const cs = scoring.candidates[ci];
      const light = candLights[ci];
      if (!cs || !light) return;
      const bottom =
        light === "bottom_watch"
          ? bottomOutcomeOf(day, closes, {
              window: candidate.bottomWindow,
              downPct: candidate.bottomDownPct,
            })
          : null;
      applyDayScore(
        inSample ? cs.inSeg : cs.outSeg,
        light,
        fwd5,
        fwd20,
        bottom,
      );
      applyDayScore(cs.totals, light, fwd5, fwd20, bottom);
      if (light === "buy") cs.dist.buy += 1;
      else if (light === "watch") cs.dist.watch += 1;
      else if (light === "avoid") cs.dist.avoid += 1;
      else cs.dist.bottom += 1;
      if (light === "buy" && prevCandLight[ci] !== "buy") cs.buyRuns += 1;
      prevCandLight[ci] = light;
    });
  }
  return scoring;
}

/** The light a v2 candidate structure would have produced for one
 *  replay day, derived from the base (v1) day's snapshot: only the
 *  avoid leg changes (it additionally needs the candidate's
 *  downtrend-continuation confirmation; a v1 avoid day without it
 *  falls through to the buy check, in practice 觀望 since close <
 *  MA20). bottom_watch and buy are structurally unchanged, and
 *  SIGNAL_LIGHT_THRESHOLDS (%b / RSI caps included) are untouched. */
function candidateLight(
  day: ReplayDay,
  candidate: SignalRuleCandidate,
): ReplayDay["light"] {
  const T = SIGNAL_LIGHT_THRESHOLDS;
  if (day.bottomMatched) return "bottom_watch";
  if (
    day.avoidMatched &&
    avoidConfirmationPassed(candidate, day.ret5, day.isNew20Low, day.ma20Slope5)
  ) {
    return "avoid";
  }
  const buy =
    day.buyAboveMa &&
    day.buyTrendLeg &&
    day.buyMacd &&
    day.buyRet20 &&
    day.rsi >= T.rsiBuyMin &&
    day.rsi < T.rsiBuyMax &&
    day.pctB >= T.pctBBuyMin &&
    day.pctB <= T.pctBBuyMax;
  return buy ? "buy" : "watch";
}

const replayBucketOut = z.object({
  scored: z.number(),
  right: z.number(),
  wrong: z.number(),
  flat: z.number(),
  hitRate: z.number().nullable(),
  // Mean per-signal P&L % (expectancy leg); default keeps runs
  // archived before expectancy scoring readable.
  avgPnl: z.number().nullable().default(null),
});

const replayBuyOut = replayBucketOut.extend({
  avgRet: z.number().nullable(),
});

/** Expectancy summary of one segment (added 2026-12-13): per-leg
 *  mean P&L plus the pooled per-signal mean and payoff ratio
 *  （賺賠比 = 平均獲利 / 平均虧損） across buy20 + avoid20 +
 *  bottom rebound trades. Horizons differ per leg by design. */
const replayExpectancyOut = z.object({
  buy20AvgPnl: z.number().nullable(),
  avoid20AvgPnl: z.number().nullable(),
  bottomAvgPnl: z.number().nullable(),
  overallAvgPnl: z.number().nullable(),
  payoffRatio: z.number().nullable(),
  avgWin: z.number().nullable(),
  avgLoss: z.number().nullable(),
  winCount: z.number(),
  lossCount: z.number(),
  signalCount: z.number(),
});

const EMPTY_EXPECTANCY = {
  buy20AvgPnl: null,
  avoid20AvgPnl: null,
  bottomAvgPnl: null,
  overallAvgPnl: null,
  payoffRatio: null,
  avgWin: null,
  avgLoss: null,
  winCount: 0,
  lossCount: 0,
  signalCount: 0,
};

const replaySegmentOut = z.object({
  days: z.number(),
  buy5: replayBuyOut,
  buy20: replayBuyOut,
  avoid5: replayBucketOut,
  avoid20: replayBucketOut,
  bottom10: replayBucketOut,
  expectancy: replayExpectancyOut.default(EMPTY_EXPECTANCY),
});

function bucketOut(b: ScoreBucket) {
  const avg = avgPnlOf(b);
  return {
    scored: b.scored,
    right: b.right,
    wrong: b.wrong,
    flat: b.flat,
    hitRate: hitRateOf(b),
    avgPnl: avg == null ? null : round2(avg),
  };
}

function expectancyOf(acc: SegmentAcc) {
  const legs = [acc.buy20, acc.avoid20, acc.bottom10];
  const pnlSum = legs.reduce((n, b) => n + b.pnlSum, 0);
  const pnlCount = legs.reduce((n, b) => n + b.pnlCount, 0);
  const winSum = legs.reduce((n, b) => n + b.winSum, 0);
  const winCount = legs.reduce((n, b) => n + b.winCount, 0);
  const lossSum = legs.reduce((n, b) => n + b.lossSum, 0);
  const lossCount = legs.reduce((n, b) => n + b.lossCount, 0);
  const avgWin = winCount > 0 ? winSum / winCount : null;
  const avgLoss = lossCount > 0 ? lossSum / lossCount : null;
  const legAvg = (b: ScoreBucket) => {
    const v = avgPnlOf(b);
    return v == null ? null : round2(v);
  };
  return {
    buy20AvgPnl: legAvg(acc.buy20),
    avoid20AvgPnl: legAvg(acc.avoid20),
    bottomAvgPnl: legAvg(acc.bottom10),
    overallAvgPnl: pnlCount > 0 ? round2(pnlSum / pnlCount) : null,
    payoffRatio:
      avgWin != null && avgLoss != null && avgLoss > 0
        ? round2(avgWin / avgLoss)
        : null,
    avgWin: avgWin == null ? null : round2(avgWin),
    avgLoss: avgLoss == null ? null : round2(avgLoss),
    winCount,
    lossCount,
    signalCount: pnlCount,
  };
}

function buyOut(b: BuyScore) {
  return {
    ...bucketOut(b),
    avgRet:
      b.retCount > 0 ? Math.round((b.retSum / b.retCount) * 100) / 100 : null,
  };
}

export function segmentOut(acc: SegmentAcc) {
  return {
    days: acc.days,
    buy5: buyOut(acc.buy5),
    buy20: buyOut(acc.buy20),
    avoid5: bucketOut(acc.avoid5),
    avoid20: bucketOut(acc.avoid20),
    bottom10: bucketOut(acc.bottom10),
    expectancy: expectancyOf(acc),
  };
}

const replayStockOut = z.object({
  symbol: z.string(),
  name: z.string(),
  ok: z.boolean(),
  message: z.string(),
  barsUsed: z.number(),
  firstDate: z.string().nullable(),
  lastDate: z.string().nullable(),
  latestLight: z
    .enum(["buy", "watch", "avoid", "bottom_watch"])
    .nullable(),
  days: z.number(),
  distBuy: z.number(),
  distWatch: z.number(),
  distAvoid: z.number(),
  distBottom: z.number(),
  flips: z.number(),
  buyWatchFlips: z.number(),
  pctbEdgeFlips: z.number(),
  pctbEdgeDays: z.number(),
  /** Consecutive-buy runs and their mean length in sessions —
   *  gate criterion 4 （燈號不太吵） is judged on the totals. */
  buyRuns: z.number(),
  avgBuyRunDays: z.number().nullable(),
  scores: replaySegmentOut,
});

const replayVariantOut = z.object({
  pctbMax: z.number(),
  rsiMax: z.number(),
  isCurrent: z.boolean(),
  isSelected: z.boolean(),
  inHitRate: z.number().nullable(),
  inScored: z.number(),
  outHitRate: z.number().nullable(),
  outScored: z.number(),
});

/** One v2 structure candidate's walk-forward result (added
 *  2026-12-13): direction + expectancy on the in-sample segment
 *  (selection), the out-of-sample segment (the win/lose test
 *  against the v1 baseline in totals/walkForward) and the whole
 *  window, plus the four gate criteria judged on its totals with
 *  the unchanged Phase 2 thresholds. */
const replayStructureCandidateOut = z.object({
  key: z.enum(["v2a", "v2b", "v2c"]),
  label: z.string(),
  avoidRule: z.string(),
  bottomRule: z.string(),
  bottomWindow: z.number(),
  bottomDownPct: z.number(),
  isSelected: z.boolean(),
  /** Out-of-sample: expectancy above v1 AND combined buy+avoid
   *  20-session hit rate not below v1, each leg >= 10 scored. */
  beatsV1Out: z.boolean(),
  distBuy: z.number(),
  distWatch: z.number(),
  distAvoid: z.number(),
  distBottom: z.number(),
  inSample: replaySegmentOut,
  outSample: replaySegmentOut,
  totals: replaySegmentOut,
  criteriaPassCount: z.number(),
  criteria: z.array(
    z.object({
      key: z.string(),
      title: z.string(),
      pass: z.boolean(),
      detail: z.string(),
    }),
  ),
});

export const signalReplayResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  asOf: z.string().nullable(),
  // Replay window in calendar years (added 2026-12-13): 1 = the
  // gate-judging run, 3 = the diagnostic comparison. Defaults keep
  // result JSON archived before these fields existed readable
  // (those rows are the 1-year runs).
  windowYears: z.number().default(1),
  // True for the 3-year diagnostic: reported for comparison only,
  // never the Phase 2 / 選股帳戶 verdict.
  diagnostic: z.boolean().default(false),
  // Earliest signal day across the ok stocks / latest basis date.
  windowFrom: z.string().nullable().default(null),
  windowTo: z.string().nullable().default(null),
  // When this replay was executed and stored (ISO instant), null
  // for a failed/insufficient run that stored nothing. Added
  // 2026-12-13 with signal_replay_runs persistence.
  executedAt: z.string().nullable(),
  stocksOk: z.number(),
  stocksTotal: z.number(),
  totals: z.object({
    days: z.number(),
    distBuy: z.number(),
    distWatch: z.number(),
    distAvoid: z.number(),
    distBottom: z.number(),
    flips: z.number(),
    buyWatchFlips: z.number(),
    pctbEdgeFlips: z.number(),
    pctbEdgeDays: z.number(),
    buyRuns: z.number(),
    avgBuyRunDays: z.number().nullable(),
    scores: replaySegmentOut,
  }),
  stocks: z.array(replayStockOut),
  walkForward: z.object({
    splitPct: z.number(),
    inFrom: z.string().nullable(),
    inTo: z.string().nullable(),
    outFrom: z.string().nullable(),
    outTo: z.string().nullable(),
    inSample: replaySegmentOut,
    outSample: replaySegmentOut,
    // Legacy %b/RSI threshold-variant grid (pre-2026-12-13 runs);
    // new runs return [] — selection moved to structure candidates.
    variants: z.array(replayVariantOut).default([]),
    structureCandidates: z.array(replayStructureCandidateOut).default([]),
    selectedCandidateKey: z
      .enum(["v2a", "v2b", "v2c"])
      .nullable()
      .default(null),
    selectedBeatsV1Out: z.boolean().default(false),
    gate: z.enum(["pass", "fail", "insufficient"]),
    gateTitle: z.string(),
    /** The four user-confirmed Phase 2 gate criteria (2026-12-10),
     *  each with its actual numbers and its own pass/fail — ALL
     *  four must pass to enter Phase 2. */
    criteria: z.array(
      z.object({
        key: z.string(),
        title: z.string(),
        pass: z.boolean(),
        detail: z.string(),
      }),
    ),
    reasons: z.array(z.string()),
    proposals: z.array(z.string()),
  }),
  thresholds: z.object({
    pctbBuyMin: z.number(),
    pctbBuyMax: z.number(),
    rsiBuyMin: z.number(),
    rsiBuyMax: z.number(),
    pctbBottomMax: z.number(),
  }),
});

export type SignalReplayOut = z.infer<typeof signalReplayResponse>;

type ReplayStockWork = {
  stock: SignalReplayOut["stocks"][number];
  days: ReplayDay[];
  closes: number[];
  scored: ReplayScoring;
};

/** One replay run's market binding: which pool, which bar source
 *  and completed-session guard, and how the gate verdict is worded.
 *  Phase 1b runs it for the US pool (gate → Phase 2); Phase 3 runs
 *  the identical computation for the Taiwan watchlist pool (gate →
 *  選股帳戶）. The scoring, walk-forward and criteria are shared —
 *  only the pool, the feed and the verdict wording differ. */
type SignalReplayConfig = {
  stocks: Array<{ symbol: string; name: string }>;
  fetchBars: (symbol: string, ctx?: Ctx) => Promise<UsYearBar[]>;
  completed: (bars: UsYearBar[]) => { bars: UsYearBar[]; stale: boolean };
  gatePassTitle: string;
  gateFailTitle: string;
  /** What passing unlocks ("Phase 2" / "選股帳戶"). */
  gateTarget: string;
  /** The account a pass would open ("模擬帳戶" / "選股帳戶"). */
  gateAccount: string;
  /** Signal window in calendar years: 1 (gate verdict) or 3
   *  (diagnostic comparison, added 2026-12-13). */
  windowYears: 1 | 3;
  /** Diagnostic runs are archived and shown separately and never
   *  decide Phase 2 / 選股帳戶 entry, pass or fail. */
  diagnostic: boolean;
};

/** ISO date minus whole calendar years (Feb 29 clamps to Feb 28). */
function isoMinusYears(iso: string, years: number): string {
  const [y = 1970, m = 1, d = 1] = iso.split("-").map(Number);
  const targetYear = y - years;
  const lastDay = new Date(Date.UTC(targetYear, m, 0)).getUTCDate();
  const day = Math.min(d, lastDay);
  return `${targetYear}-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

async function computeSignalReplay(
  cfg: SignalReplayConfig,
  ctx?: Ctx,
): Promise<SignalReplayOut> {
  const T = SIGNAL_LIGHT_THRESHOLDS;
  const works: ReplayStockWork[] = await Promise.all(
    cfg.stocks.map(async (s) => {
      const insufficientStock: SignalReplayOut["stocks"][number] = {
        symbol: s.symbol,
        name: s.name,
        ok: false,
        message: "資料不足：來源無回應或資料過舊，本檔不列入回放。",
        barsUsed: 0,
        firstDate: null,
        lastDate: null,
        latestLight: null,
        days: 0,
        distBuy: 0,
        distWatch: 0,
        distAvoid: 0,
        distBottom: 0,
        flips: 0,
        buyWatchFlips: 0,
        pctbEdgeFlips: 0,
        pctbEdgeDays: 0,
        buyRuns: 0,
        avgBuyRunDays: null,
        scores: segmentOut(emptySegment()),
      };
      let bars: UsYearBar[] = [];
      try {
        bars = await cfg.fetchBars(s.symbol, ctx);
      } catch {
        bars = [];
      }
      const { bars: usable, stale } = cfg.completed(bars);
      if (stale || usable.length < T.minBars) {
        return {
          stock: insufficientStock,
          days: [],
          closes: [],
          scored: emptyReplayScoring(),
        };
      }
      const allBars = barsFromRows(usable);
      const closes = usable.map((b) => b.close);
      // Diagnostic window trim (3-year run only): signal days are
      // the last 3 calendar years ending at this stock's freshest
      // completed session; the fetched warmup bars before the
      // window feed the indicators only and are never
      // counted as signal days. The 1-year gate run keeps its
      // original shape exactly (every day past the 60-bar warmup
      // of the 1-year fetch is a signal day).
      let startIdx = T.minBars - 1;
      if (cfg.diagnostic) {
        const lastUsable = usable[usable.length - 1];
        const cutoff = lastUsable
          ? isoMinusYears(lastUsable.date, cfg.windowYears)
          : "";
        while (
          startIdx < usable.length &&
          (usable[startIdx]?.date ?? "") <= cutoff
        ) {
          startIdx += 1;
        }
      }
      // Indicator columns once over the full series, then each
      // signal day read off them: every column is causal, so day i
      // is bit-identical to recomputing on the prefix ending at i
      // (no look-ahead), without the old O(n^2) prefix recomputation.
      const indicatorSeries = computeSignalIndicators(allBars);
      const days: ReplayDay[] = [];
      for (let i = startIdx; i < usable.length; i++) {
        const res = signalLightAt(indicatorSeries, i);
        if (res.light === "insufficient" || !res.indicators) continue;
        const ind = res.indicators;
        const groupOf = (light: SignalLightKind) =>
          res.groups.find((g) => g.light === light);
        const buyGroup = groupOf("buy");
        const cond = (key: string) =>
          buyGroup?.conditions.find((c) => c.key === key)?.passed ?? false;
        const bottomMatched = groupOf("bottom_watch")?.matched ?? false;
        const avoidMatched = groupOf("avoid")?.matched ?? false;
        const buyAboveMa = cond("buy_above_ma");
        const buyTrendLeg = cond("buy_trend_leg");
        const buyMacd = cond("buy_macd");
        const buyRet20 = cond("buy_ret20");
        const pctbEdge =
          res.light === "watch" &&
          !bottomMatched &&
          !avoidMatched &&
          buyAboveMa &&
          buyTrendLeg &&
          buyMacd &&
          buyRet20 &&
          ind.rsi >= T.rsiBuyMin &&
          ind.rsi < T.rsiBuyMax &&
          ind.pctB >= T.pctBBuyMin &&
          ind.pctB > T.pctBBuyMax;
        days.push({
          idx: i,
          date: usable[i]?.date ?? "",
          light: res.light,
          close: ind.close,
          pctB: ind.pctB,
          rsi: ind.rsi,
          ret5: ind.ret5,
          isNew20Low: ind.isNew20Low,
          ma20Slope5: ind.ma20Slope5,
          bottomMatched,
          avoidMatched,
          buyAboveMa,
          buyTrendLeg,
          buyMacd,
          buyRet20,
          pctbEdge,
        });
      }
      if (days.length === 0) {
        return {
          stock: insufficientStock,
          days: [],
          closes: [],
          scored: emptyReplayScoring(),
        };
      }
      const scored = scoreReplayDays(days, closes);
      let flips = 0;
      let buyWatchFlips = 0;
      let pctbEdgeFlips = 0;
      let pctbEdgeDays = 0;
      let buyRuns = 0;
      const dist = { buy: 0, watch: 0, avoid: 0, bottom_watch: 0 };
      for (let k = 0; k < days.length; k++) {
        const day = days[k];
        if (!day) continue;
        dist[day.light] += 1;
        if (day.pctbEdge) pctbEdgeDays += 1;
        const prev = k > 0 ? days[k - 1] : undefined;
        if (day.light === "buy" && prev?.light !== "buy") buyRuns += 1;
        if (prev && prev.light !== day.light) {
          flips += 1;
          const pair = [prev.light, day.light].sort().join("/");
          if (pair === "buy/watch") {
            buyWatchFlips += 1;
            if (prev.pctbEdge || day.pctbEdge) pctbEdgeFlips += 1;
          }
        }
      }
      const lastDay = days[days.length - 1];
      const stock: SignalReplayOut["stocks"][number] = {
        symbol: s.symbol,
        name: s.name,
        ok: true,
        message: "",
        barsUsed: usable.length,
        firstDate: days[0]?.date ?? null,
        lastDate: lastDay?.date ?? null,
        latestLight: lastDay?.light ?? null,
        days: days.length,
        distBuy: dist.buy,
        distWatch: dist.watch,
        distAvoid: dist.avoid,
        distBottom: dist.bottom_watch,
        flips,
        buyWatchFlips,
        pctbEdgeFlips,
        pctbEdgeDays,
        buyRuns,
        avgBuyRunDays:
          buyRuns > 0 ? Math.round((dist.buy / buyRuns) * 100) / 100 : null,
        scores: segmentOut(scored.stock),
      };
      return { stock, days, closes, scored };
    }),
  );

  const okWorks = works.filter((w) => w.stock.ok);
  const stocksOk = okWorks.length;
  let totalsAcc = emptySegment();
  const totalsDist = { buy: 0, watch: 0, avoid: 0, bottom: 0 };
  let totalsFlips = 0;
  let totalsBuyWatchFlips = 0;
  let totalsPctbEdgeFlips = 0;
  let totalsPctbEdgeDays = 0;
  let totalsBuyRuns = 0;
  let asOf: string | null = null;
  for (const w of okWorks) {
    totalsAcc = mergeSegment(totalsAcc, w.scored.stock);
    totalsDist.buy += w.stock.distBuy;
    totalsDist.watch += w.stock.distWatch;
    totalsDist.avoid += w.stock.distAvoid;
    totalsDist.bottom += w.stock.distBottom;
    totalsFlips += w.stock.flips;
    totalsBuyWatchFlips += w.stock.buyWatchFlips;
    totalsPctbEdgeFlips += w.stock.pctbEdgeFlips;
    totalsPctbEdgeDays += w.stock.pctbEdgeDays;
    totalsBuyRuns += w.stock.buyRuns;
    if (w.stock.lastDate && (asOf == null || w.stock.lastDate > asOf)) {
      asOf = w.stock.lastDate;
    }
  }

  // Walk-forward: per-ticker 60/40 split by signal date. The v1
  // baseline segments are scored exactly as before; the three v2
  // structure candidates (engine.ts SIGNAL_RULE_CANDIDATES) are
  // scored on the SAME split — selected on the in-sample segment,
  // judged against v1 on the out-of-sample segment. The old
  // %b/RSI threshold-variant grid is retired (2026-12-13): tuning
  // caps in-sample never won out-of-sample, so selection is now
  // over rule structure, and SIGNAL_LIGHT_THRESHOLDS never moves.
  let inAcc = emptySegment();
  let outAcc = emptySegment();
  let inFrom: string | null = null;
  let inTo: string | null = null;
  let outFrom: string | null = null;
  let outTo: string | null = null;
  type CandidateWork = {
    candidate: SignalRuleCandidate;
    inAcc: SegmentAcc;
    outAcc: SegmentAcc;
    totalsAcc: SegmentAcc;
    dist: { buy: number; watch: number; avoid: number; bottom: number };
    buyRuns: number;
  };
  const candidateWorks: CandidateWork[] = SIGNAL_RULE_CANDIDATES.map(
    (candidate) => ({
      candidate,
      inAcc: emptySegment(),
      outAcc: emptySegment(),
      totalsAcc: emptySegment(),
      dist: { buy: 0, watch: 0, avoid: 0, bottom: 0 },
      buyRuns: 0,
    }),
  );
  for (const w of okWorks) {
    const cut = Math.floor(w.days.length * REPLAY_SPLIT);
    inAcc = mergeSegment(inAcc, w.scored.inSeg);
    outAcc = mergeSegment(outAcc, w.scored.outSeg);
    for (let k = 0; k < w.days.length; k++) {
      const d = w.days[k];
      if (!d) continue;
      if (k < cut) {
        if (inFrom == null || d.date < inFrom) inFrom = d.date;
        if (inTo == null || d.date > inTo) inTo = d.date;
      } else {
        if (outFrom == null || d.date < outFrom) outFrom = d.date;
        if (outTo == null || d.date > outTo) outTo = d.date;
      }
    }
    candidateWorks.forEach((cw, ci) => {
      const cs = w.scored.candidates[ci];
      if (!cs) return;
      cw.inAcc = mergeSegment(cw.inAcc, cs.inSeg);
      cw.outAcc = mergeSegment(cw.outAcc, cs.outSeg);
      cw.totalsAcc = mergeSegment(cw.totalsAcc, cs.totals);
      cw.dist.buy += cs.dist.buy;
      cw.dist.watch += cs.dist.watch;
      cw.dist.avoid += cs.dist.avoid;
      cw.dist.bottom += cs.dist.bottom;
      cw.buyRuns += cs.buyRuns;
    });
  }
  // Phase 2 gate — the four criteria the user confirmed on
  // 2026-12-10, thresholds unchanged by the v2 work. ALL four
  // must pass to enter Phase 2; each criterion is reported with
  // its own actual numbers and its own pass/fail. The same
  // function judges the v1 baseline (the gate verdict) and each
  // v2 candidate's totals (informational — a candidate passing
  // does not open an account; the user decides after seeing v2).
  //   1. 樣本夠: scored samples of buy / avoid / bottom_watch
  //      each >= 10 (20-session horizon for buy/avoid, the
  //      rebound window for bottom_watch).
  //   2. 命中率贏過亂猜: buy+avoid COMBINED hit rate > 50% at
  //      both 5 and 20 sessions, and >= 55% at 20 sessions.
  //   3. Walk-forward 樣本外沒崩: the out-of-sample combined
  //      20-session hit rate is no more than 10pp below the
  //      in-sample one, and still above 50%.
  //   4. 燈號不太吵: the buy light's mean run length is >= 3
  //      sessions, and bottom_watch's rebound hit rate is > 50%.
  const fmtRate = (v: number | null) => (v == null ? "—" : `${v.toFixed(1)}%`);
  const fmtPnl = (v: number | null) =>
    v == null ? "—" : `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`;
  const combinedRate = (a: ScoreBucket, b: ScoreBucket): number | null => {
    const right = a.right + b.right;
    const decided = right + a.wrong + b.wrong;
    return decided > 0 ? Math.round((right / decided) * 1000) / 10 : null;
  };
  const overallExpectancy = (acc: SegmentAcc): number | null => {
    const legs = [acc.buy20, acc.avoid20, acc.bottom10];
    const count = legs.reduce((n, b) => n + b.pnlCount, 0);
    return count > 0
      ? legs.reduce((n, b) => n + b.pnlSum, 0) / count
      : null;
  };
  type Criterion = SignalReplayOut["walkForward"]["criteria"][number];
  const judgeCriteria = (args: {
    totals: SegmentAcc;
    inSeg: SegmentAcc;
    outSeg: SegmentAcc;
    dist: { buy: number; avoid: number; bottom: number };
    buyRuns: number;
    bottomWindow: number;
  }): Criterion[] => {
    const { totals, inSeg, outSeg, dist, buyRuns, bottomWindow } = args;
    const list: Criterion[] = [];
    list.push({
      key: "samples",
      title: "一、樣本夠：買進、避開、抄底觀察每種燈號至少 10 次",
      pass:
        totals.buy20.scored >= 10 &&
        totals.avoid20.scored >= 10 &&
        totals.bottom10.scored >= 10,
      detail: `計分樣本：買進（20 日）${totals.buy20.scored} 筆、避開（20 日）${totals.avoid20.scored} 筆、抄底觀察（${bottomWindow} 日）${totals.bottom10.scored} 筆；燈號出現次數：買進 ${dist.buy} 日、避開 ${dist.avoid} 日、抄底觀察 ${dist.bottom} 日。三種皆 ≥ 10 筆才算過。`,
    });
    const comb5 = combinedRate(totals.buy5, totals.avoid5);
    const comb20 = combinedRate(totals.buy20, totals.avoid20);
    list.push({
      key: "combined_hit",
      title:
        "二、命中率贏過亂猜：買進＋避開合計，5 日和 20 日都要高於 50%，20 日合計至少 55%",
      pass:
        comb5 != null && comb20 != null && comb5 > 50 && comb20 > 50 && comb20 >= 55,
      detail: `合計命中率：5 日 ${fmtRate(comb5)}、20 日 ${fmtRate(comb20)}。分項：買進 5 日 ${fmtRate(hitRateOf(totals.buy5))}／20 日 ${fmtRate(hitRateOf(totals.buy20))}；避開 5 日 ${fmtRate(hitRateOf(totals.avoid5))}／20 日 ${fmtRate(hitRateOf(totals.avoid20))}。`,
    });
    const inComb20 = combinedRate(inSeg.buy20, inSeg.avoid20);
    const outComb20 = combinedRate(outSeg.buy20, outSeg.avoid20);
    const wfChange =
      inComb20 != null && outComb20 != null
        ? Math.round((outComb20 - inComb20) * 10) / 10
        : null;
    list.push({
      key: "walk_forward",
      title:
        "三、Walk-forward 樣本外沒崩：後段合計命中率不比前段低超過 10 個百分點，而且仍高於 50%",
      pass:
        wfChange != null && outComb20 != null && wfChange >= -10 && outComb20 > 50,
      detail: `合計命中率（買進＋避開、20 日）：選參段 ${fmtRate(inComb20)} → 驗證段 ${fmtRate(outComb20)}（${wfChange == null ? "無法計算" : `${wfChange >= 0 ? "高" : "低"} ${Math.abs(wfChange).toFixed(1)} 個百分點`}）。`,
    });
    const avgRun =
      buyRuns > 0 ? Math.round((dist.buy / buyRuns) * 100) / 100 : null;
    const bottomRate = hitRateOf(totals.bottom10);
    list.push({
      key: "stability",
      title:
        "四、燈號不太吵：買進燈號平均持續至少 3 個交易日；抄底觀察的反彈命中率高於 50%",
      pass:
        avgRun != null && avgRun >= 3 && bottomRate != null && bottomRate > 50,
      detail: `買進燈號共 ${dist.buy} 日、分成 ${buyRuns} 段，平均每段持續 ${avgRun == null ? "—" : avgRun.toFixed(2)} 個交易日；抄底觀察 ${bottomWindow} 日反彈命中率 ${fmtRate(bottomRate)}（${totals.bottom10.right} 對／${totals.bottom10.wrong} 錯）。`,
    });
    return list;
  };

  const reasons: string[] = [];
  const proposals: string[] = [];
  const criteria = judgeCriteria({
    totals: totalsAcc,
    inSeg: inAcc,
    outSeg: outAcc,
    dist: totalsDist,
    buyRuns: totalsBuyRuns,
    bottomWindow: V1_BOTTOM_RULE.window,
  });
  const avgBuyRun =
    totalsBuyRuns > 0
      ? Math.round((totalsDist.buy / totalsBuyRuns) * 100) / 100
      : null;

  // v2 candidate selection + out-of-sample test (pre-declared):
  // selection = highest in-sample overall expectancy (mean
  // per-signal P&L across the three legs), requiring >= 10 scored
  // per leg in-sample; ties break toward the higher in-sample
  // combined 20-session hit rate, then candidate order. A
  // candidate "beats v1" out-of-sample only when its expectancy
  // is strictly above v1's AND its combined buy+avoid 20-session
  // hit rate is not below v1's (direction not sacrificed for
  // expectancy), with >= 10 scored per leg out-of-sample.
  // bottom_watch's hit rate is not part of the win test: its
  // scoring rule is what the candidate relaxes, so that rate is
  // mechanically easier — the bottom leg is judged by its trade
  // expectancy inside the pooled figure instead.
  const v1OutExpectancy = overallExpectancy(outAcc);
  const v1OutCombined20 = combinedRate(outAcc.buy20, outAcc.avoid20);
  const candidateBeatsV1 = (cw: CandidateWork): boolean => {
    const exp = overallExpectancy(cw.outAcc);
    const comb = combinedRate(cw.outAcc.buy20, cw.outAcc.avoid20);
    return (
      exp != null &&
      v1OutExpectancy != null &&
      exp > v1OutExpectancy &&
      comb != null &&
      v1OutCombined20 != null &&
      comb >= v1OutCombined20 &&
      cw.outAcc.buy20.scored >= 10 &&
      cw.outAcc.avoid20.scored >= 10 &&
      cw.outAcc.bottom10.scored >= 10
    );
  };
  let selectedWork: CandidateWork | null = null;
  for (const cw of candidateWorks) {
    if (
      cw.inAcc.buy20.scored < 10 ||
      cw.inAcc.avoid20.scored < 10 ||
      cw.inAcc.bottom10.scored < 10
    ) {
      continue;
    }
    const exp = overallExpectancy(cw.inAcc);
    if (exp == null) continue;
    if (!selectedWork) {
      selectedWork = cw;
      continue;
    }
    const selExp = overallExpectancy(selectedWork.inAcc) ?? -Infinity;
    const comb = combinedRate(cw.inAcc.buy20, cw.inAcc.avoid20) ?? -1;
    const selComb =
      combinedRate(selectedWork.inAcc.buy20, selectedWork.inAcc.avoid20) ?? -1;
    if (exp > selExp || (exp === selExp && comb > selComb)) {
      selectedWork = cw;
    }
  }
  const structureCandidates: SignalReplayOut["walkForward"]["structureCandidates"] =
    candidateWorks.map((cw) => {
      const candCriteria = judgeCriteria({
        totals: cw.totalsAcc,
        inSeg: cw.inAcc,
        outSeg: cw.outAcc,
        dist: cw.dist,
        buyRuns: cw.buyRuns,
        bottomWindow: cw.candidate.bottomWindow,
      });
      return {
        key: cw.candidate.key,
        label: cw.candidate.label,
        avoidRule: cw.candidate.avoidRule,
        bottomRule: cw.candidate.bottomRule,
        bottomWindow: cw.candidate.bottomWindow,
        bottomDownPct: cw.candidate.bottomDownPct,
        isSelected: selectedWork === cw,
        beatsV1Out: candidateBeatsV1(cw),
        distBuy: cw.dist.buy,
        distWatch: cw.dist.watch,
        distAvoid: cw.dist.avoid,
        distBottom: cw.dist.bottom,
        inSample: segmentOut(cw.inAcc),
        outSample: segmentOut(cw.outAcc),
        totals: segmentOut(cw.totalsAcc),
        criteriaPassCount: candCriteria.filter((c) => c.pass).length,
        criteria: candCriteria,
      };
    });
  const selectedCandidateKey = selectedWork?.candidate.key ?? null;
  const selectedBeatsV1Out = selectedWork
    ? candidateBeatsV1(selectedWork)
    : false;

  let gate: SignalReplayOut["walkForward"]["gate"];
  let gateTitle: string;
  if (stocksOk === 0 || totalsAcc.days === 0) {
    gate = "insufficient";
    gateTitle = "資料不足，無法判定";
    reasons.push(
      "沒有任何一檔取得足夠且夠新的日線，四條準則無從計算——這不是未通過，是沒資料可判。",
    );
  } else if (criteria.every((c) => c.pass)) {
    gate = "pass";
    gateTitle = cfg.gatePassTitle;
  } else {
    gate = "fail";
    gateTitle = cfg.gateFailTitle;
    const shortNames: Record<string, string> = {
      samples: "一、樣本夠",
      combined_hit: "二、命中率贏過亂猜",
      walk_forward: "三、樣本外沒崩",
      stability: "四、燈號不太吵",
    };
    const failed = criteria
      .filter((c) => !c.pass)
      .map((c) => shortNames[c.key] ?? c.key);
    reasons.push(
      cfg.diagnostic
        ? `未通過的準則：${failed.join("、")}。這是近 ${cfg.windowYears} 年診斷對照，不作為進 ${cfg.gateTarget} 的判定——判定仍以近 1 年版存檔結論為準；即使四條全過也不自動開${cfg.gateAccount}、不改任何門檻。`
        : `未通過的準則：${failed.join("、")}。四條準則需全過才能進 ${cfg.gateTarget}；未過代表現行規則的證據還不夠，不宜直接上${cfg.gateAccount}。`,
    );
  }
  if (cfg.diagnostic) {
    reasons.push(
      `診斷對照說明：本結果是把回放窗口拉長到近 ${cfg.windowYears} 年（燈號日取最近 ${cfg.windowYears} 個曆年，窗口前的暖機日只供指標計算、不計入燈號日）的診斷重跑，v1 基準、門檻、計分方式與 walk-forward 60/40 切法與近 1 年版完全相同，資料來源也不變。進 ${cfg.gateTarget} 的判定仍以近 1 年版存檔結論為準；即使本診斷四條全過，也不自動開${cfg.gateAccount}、不進 ${cfg.gateTarget}、不改任何門檻。遞迴指標（RSI／MACD／KD）以抓取起點為種子，兩版重疊期間的數值可能微差；歷史較短的標的（上市未滿 ${cfg.windowYears} 年）燈號日較少，每檔明細的燈號日數即其實際窗口。`,
    );
  }
  // Expectancy reading (dual-track scoring): direction alone can
  // miss win/loss magnitude, so the v1 baseline's pooled
  // expectancy is stated next to the hit rates.
  const v1Expectancy = expectancyOf(totalsAcc);
  if (stocksOk > 0) {
    reasons.push(
      `期望值（v1 基準、全窗口）：每筆燈號平均損益 ${fmtPnl(v1Expectancy.overallAvgPnl)}（買進 20 日平均報酬 ${fmtPnl(v1Expectancy.buy20AvgPnl)}、避開平均避掉 ${fmtPnl(v1Expectancy.avoid20AvgPnl)}、抄底反彈交易平均 ${fmtPnl(v1Expectancy.bottomAvgPnl)}；賺賠比 ${v1Expectancy.payoffRatio == null ? "—" : v1Expectancy.payoffRatio.toFixed(2)}，平均獲利 ${fmtPnl(v1Expectancy.avgWin)}／平均虧損 ${v1Expectancy.avgLoss == null ? "—" : `−${v1Expectancy.avgLoss.toFixed(2)}%`}，共 ${v1Expectancy.signalCount} 筆計分燈號）。損益以每筆燈號日等權計、未扣成本、訊號重疊不構成組合績效；避開損益為負代表避開後平均反而上漲（機會成本）。`,
    );
  }
  if (selectedWork) {
    const selInExp = overallExpectancy(selectedWork.inAcc);
    const selOutExp = overallExpectancy(selectedWork.outAcc);
    const selOutComb = combinedRate(
      selectedWork.outAcc.buy20,
      selectedWork.outAcc.avoid20,
    );
    reasons.push(
      `v2 候選選參：三個預先宣告的結構候選（避開加跌勢延續確認＋抄底反彈判定放寬，%b／RSI 門檻不動）以選參段整體期望值挑選，選出${selectedWork.candidate.label}（選參段期望值 ${fmtPnl(selInExp)}）。驗證段對 v1：候選期望值 ${fmtPnl(selOutExp)} vs v1 ${fmtPnl(v1OutExpectancy)}，合計方向命中率（買進＋避開、20 日）${fmtRate(selOutComb)} vs v1 ${fmtRate(v1OutCombined20)}——${selectedBeatsV1Out ? "驗證段贏過 v1（期望值較高且方向未退步）" : "驗證段未贏過 v1（期望值未高於 v1、或方向退步、或驗證段樣本不足），不採用、不硬改"}。日常燈號是否切 v2 由兩市場 1 年＋3 年四次回放的採用判定決定（同一候選須在該市場兩個窗口驗證段都贏 v1），單次回放不直接切換；Phase 2 四條門檻不變，候選的四條通過數見候選表。`,
    );
  } else if (stocksOk > 0) {
    reasons.push(
      "v2 候選選參：三個結構候選在選參段皆有燈號腿樣本不足 10 筆，未選出候選，維持 v1。",
    );
  }

  let windowFrom: string | null = null;
  for (const w of okWorks) {
    if (
      w.stock.firstDate &&
      (windowFrom == null || w.stock.firstDate < windowFrom)
    ) {
      windowFrom = w.stock.firstDate;
    }
  }
  return {
    ok: stocksOk > 0,
    message:
      stocksOk > 0
        ? cfg.diagnostic
          ? `燈號歷史回放（近 ${cfg.windowYears} 年診斷對照）完成：${stocksOk}／${cfg.stocks.length} 檔、共 ${totalsAcc.days} 個燈號日（${windowFrom ?? ""} – ${asOf ?? ""}；窗口前的暖機日只供指標計算、不計入燈號日）。本結果僅供診斷對照，不作為進 ${cfg.gateTarget} 的判定。`
          : `燈號歷史回放完成：${stocksOk}／${cfg.stocks.length} 檔、共 ${totalsAcc.days} 個燈號日（${works.find((w) => w.stock.ok)?.stock.firstDate ?? ""} – ${asOf ?? ""}）。`
        : `燈號回放無法進行：${cfg.stocks.length} 檔全數資料不足。`,
    asOf,
    windowYears: cfg.windowYears,
    diagnostic: cfg.diagnostic,
    windowFrom,
    windowTo: asOf,
    executedAt: null,
    stocksOk,
    stocksTotal: cfg.stocks.length,
    totals: {
      days: totalsAcc.days,
      distBuy: totalsDist.buy,
      distWatch: totalsDist.watch,
      distAvoid: totalsDist.avoid,
      distBottom: totalsDist.bottom,
      flips: totalsFlips,
      buyWatchFlips: totalsBuyWatchFlips,
      pctbEdgeFlips: totalsPctbEdgeFlips,
      pctbEdgeDays: totalsPctbEdgeDays,
      buyRuns: totalsBuyRuns,
      avgBuyRunDays: avgBuyRun,
      scores: segmentOut(totalsAcc),
    },
    stocks: works.map((w) => w.stock),
    walkForward: {
      splitPct: 60,
      inFrom,
      inTo,
      outFrom,
      outTo,
      inSample: segmentOut(inAcc),
      outSample: segmentOut(outAcc),
      variants: [],
      structureCandidates,
      selectedCandidateKey,
      selectedBeatsV1Out,
      gate,
      gateTitle,
      criteria,
      reasons,
      proposals,
    },
    thresholds: {
      pctbBuyMin: T.pctBBuyMin,
      pctbBuyMax: T.pctBBuyMax,
      rsiBuyMin: T.rsiBuyMin,
      rsiBuyMax: T.rsiBuyMax,
      pctbBottomMax: T.pctBBottomMax,
    },
  };
}

const US_REPLAY_CONFIG: SignalReplayConfig = {
  stocks: US_WATCH_STOCKS,
  fetchBars: fetchUsYearBars,
  completed: completedUsBars,
  gatePassTitle: "四條全過：可進 Phase 2（模擬帳戶）",
  gateFailTitle: "未通過：不進 Phase 2",
  gateTarget: "Phase 2",
  gateAccount: "模擬帳戶",
  windowYears: 1,
  diagnostic: false,
};

const TW_REPLAY_CONFIG: SignalReplayConfig = {
  stocks: TW_SIGNAL_STOCKS,
  fetchBars: fetchTwYearBars,
  completed: completedTwBars,
  gatePassTitle: "通過：可進選股帳戶",
  gateFailTitle: "未通過：不進選股帳戶",
  gateTarget: "選股帳戶",
  gateAccount: "選股帳戶",
  windowYears: 1,
  diagnostic: false,
};

// Diagnostic 3-year configs (added 2026-12-13, user: 「拉長歷史重跑
// 一次看看」): the identical engine, thresholds, scoring and 60/40
// walk-forward over the last 3 calendar years of signal days,
// same sources (Yahoo daily bars for US / TPEx, TWSE STOCK_DAY
// for listed TW names). Archived separately (window_years = 3)
// and shown as a diagnostic comparison only — the Phase 2 /
// 選股帳戶 verdict stays with the 1-year run, and even a 3-year
// pass opens no account and changes no threshold.
const US_REPLAY_3Y_CONFIG: SignalReplayConfig = {
  stocks: US_WATCH_STOCKS,
  fetchBars: fetchUsLongBars,
  completed: completedUsBars,
  gatePassTitle:
    "診斷對照（近 3 年）：四條全過——仍不進 Phase 2，判定以近 1 年版為準",
  gateFailTitle: "診斷對照（近 3 年）：未全過——判定以近 1 年版為準",
  gateTarget: "Phase 2",
  gateAccount: "模擬帳戶",
  windowYears: 3,
  diagnostic: true,
};

const TW_REPLAY_3Y_CONFIG: SignalReplayConfig = {
  stocks: TW_SIGNAL_STOCKS,
  fetchBars: fetchTwLongBars,
  completed: completedTwBars,
  gatePassTitle:
    "診斷對照（近 3 年）：四條全過——仍不進選股帳戶，判定以近 1 年版為準",
  gateFailTitle: "診斷對照（近 3 年）：未全過——判定以近 1 年版為準",
  gateTarget: "選股帳戶",
  gateAccount: "選股帳戶",
  windowYears: 3,
  diagnostic: true,
};

const signalReplayCaches = new Map<
  string,
  { at: number; value: SignalReplayOut }
>();

/** Persist one freshly computed, ok replay run (added 2026-12-13):
 *  stamps executedAt, appends a signal_replay_runs row carrying the
 *  full result JSON, and returns the stamped value. A failed or
 *  insufficient replay stores nothing and keeps executedAt null —
 *  the latest stored run remains the last real conclusion. Storage
 *  failure never fails the replay itself: the computed result is
 *  still returned (executedAt stamped, simply not archived). */
async function storeSignalReplayRun(
  ctx: Ctx,
  market: "US" | "TW",
  value: SignalReplayOut,
): Promise<SignalReplayOut> {
  if (!value.ok) return value;
  const executedAt = new Date();
  const stamped: SignalReplayOut = {
    ...value,
    executedAt: executedAt.toISOString(),
  };
  try {
    const db = ctx.db<typeof schema>();
    await db.insert(schema.signalReplayRuns).values({
      market,
      windowYears: stamped.windowYears,
      asOf: stamped.asOf,
      gate: stamped.walkForward.gate,
      gateTitle: stamped.walkForward.gateTitle,
      stocksOk: stamped.stocksOk,
      stocksTotal: stamped.stocksTotal,
      selectedCandidateKey: stamped.walkForward.selectedCandidateKey,
      selectedBeatsV1: stamped.walkForward.selectedCandidateKey
        ? stamped.walkForward.selectedBeatsV1Out
          ? 1
          : 0
        : null,
      resultJson: JSON.stringify(stamped),
      executedAt,
    });
    ctx.invalidateQueries();
  } catch {
    // Archiving is best-effort on the run path; the result above is
    // still the honest outcome of this execution.
  }
  return stamped;
}

export async function buildSignalReplay(
  ctx: Ctx,
  windowYears: 1 | 3 = 1,
  force = false,
): Promise<SignalReplayOut> {
  const cacheKey = `US|${windowYears}`;
  const cached = signalReplayCaches.get(cacheKey);
  if (!force && cached && Date.now() - cached.at < INTL_CACHE_MS) {
    return cached.value;
  }
  const value = await storeSignalReplayRun(
    ctx,
    SIGNAL_MARKET,
    await computeSignalReplay(
      windowYears === 3 ? US_REPLAY_3Y_CONFIG : US_REPLAY_CONFIG,
      ctx,
    ),
  );
  if (value.ok) signalReplayCaches.set(cacheKey, { at: Date.now(), value });
  return value;
}

export async function buildTwSignalReplay(
  ctx: Ctx,
  windowYears: 1 | 3 = 1,
  force = false,
): Promise<SignalReplayOut> {
  const cacheKey = `TW|${windowYears}`;
  const cached = signalReplayCaches.get(cacheKey);
  if (!force && cached && Date.now() - cached.at < INTL_CACHE_MS) {
    return cached.value;
  }
  const value = await storeSignalReplayRun(
    ctx,
    TW_SIGNAL_MARKET,
    await computeSignalReplay(
      windowYears === 3 ? TW_REPLAY_3Y_CONFIG : TW_REPLAY_CONFIG,
      ctx,
    ),
  );
  if (value.ok) signalReplayCaches.set(cacheKey, { at: Date.now(), value });
  return value;
}

/** The latest stored replay run for one market and window, or
 *  null when no such replay has been archived yet. The 1-year
 *  (gate) and 3-year (diagnostic) archives are read separately —
 *  a diagnostic run never stands in for the gate conclusion. The
 *  stored JSON is re-validated against the response schema; a row
 *  that no longer parses reads as absent rather than surfacing a
 *  half-shaped result. */
export async function loadLatestSignalReplayRun(
  ctx: Ctx,
  market: "US" | "TW",
  windowYears: 1 | 3 = 1,
): Promise<SignalReplayOut | null> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.signalReplayRuns)
    .where(
      and(
        eq(schema.signalReplayRuns.market, market),
        eq(schema.signalReplayRuns.windowYears, windowYears),
      ),
    )
    .orderBy(desc(schema.signalReplayRuns.executedAt), desc(schema.signalReplayRuns.id))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  try {
    const parsed = signalReplayResponse.safeParse(JSON.parse(row.resultJson));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// v2 adoption evaluation (added 2026-12-13): reruns all four
// replays (US/TW x 1-year/3-year) fresh and archived, then records
// each market's decision in signal_rule_state. Adoption rule
// (pre-declared): the candidate selected on the market's 1-year
// in-sample segment must beat v1 out-of-sample in BOTH the 1-year
// and the 3-year window (same candidate; expectancy strictly
// above v1 and combined direction not below v1, each leg >= 10
// scored — see candidateBeatsV1). Adopted v2 takes effect from
// the session after the decision; otherwise v1 is recorded as
// the decision （沒贏就維持 v1、不硬改） and later manual replays
// do not flip the daily writer. Idempotent: once both markets
// have a recorded decision, rerunning returns it without
// recomputing or re-archiving. A failed replay writes no decision.
// ---------------------------------------------------------------------------

const signalReplayRunSummaryOut = z.object({
  windowYears: z.number(),
  executedAt: z.string().nullable(),
  asOf: z.string().nullable(),
  windowFrom: z.string().nullable(),
  windowTo: z.string().nullable(),
  days: z.number(),
  gateTitle: z.string(),
  criteriaPassCount: z.number(),
  buy20HitRate: z.number().nullable(),
  avoid20HitRate: z.number().nullable(),
  bottomHitRate: z.number().nullable(),
  combined20HitRate: z.number().nullable(),
  expectancy: replayExpectancyOut,
  outCombined20HitRate: z.number().nullable(),
  outExpectancy: replayExpectancyOut,
  selectedCandidateKey: z.enum(["v2a", "v2b", "v2c"]).nullable(),
  selectedBeatsV1Out: z.boolean(),
  candidates: z.array(
    z.object({
      key: z.enum(["v2a", "v2b", "v2c"]),
      label: z.string(),
      isSelected: z.boolean(),
      beatsV1Out: z.boolean(),
      inExpectancy: z.number().nullable(),
      outExpectancy: z.number().nullable(),
      outCombined20HitRate: z.number().nullable(),
      outAvoid20HitRate: z.number().nullable(),
      outBottomHitRate: z.number().nullable(),
      totalsExpectancy: z.number().nullable(),
      criteriaPassCount: z.number(),
    }),
  ),
});

type SignalReplayRunSummary = z.infer<typeof signalReplayRunSummaryOut>;

function combinedHitRateOf(
  segment: SignalReplayOut["totals"]["scores"],
): number | null {
  const right = segment.buy20.right + segment.avoid20.right;
  const decided = right + segment.buy20.wrong + segment.avoid20.wrong;
  return decided > 0 ? Math.round((right / decided) * 1000) / 10 : null;
}

function summarizeSignalReplayRun(
  run: SignalReplayOut,
): SignalReplayRunSummary {
  const scores = run.totals.scores;
  const out = run.walkForward.outSample;
  return {
    windowYears: run.windowYears,
    executedAt: run.executedAt,
    asOf: run.asOf,
    windowFrom: run.windowFrom,
    windowTo: run.windowTo,
    days: run.totals.days,
    gateTitle: run.walkForward.gateTitle,
    criteriaPassCount: run.walkForward.criteria.filter((c) => c.pass).length,
    buy20HitRate: scores.buy20.hitRate,
    avoid20HitRate: scores.avoid20.hitRate,
    bottomHitRate: scores.bottom10.hitRate,
    combined20HitRate: combinedHitRateOf(scores),
    expectancy: scores.expectancy,
    outCombined20HitRate: combinedHitRateOf(out),
    outExpectancy: out.expectancy,
    selectedCandidateKey: run.walkForward.selectedCandidateKey,
    selectedBeatsV1Out: run.walkForward.selectedBeatsV1Out,
    candidates: run.walkForward.structureCandidates.map((c) => ({
      key: c.key,
      label: c.label,
      isSelected: c.isSelected,
      beatsV1Out: c.beatsV1Out,
      inExpectancy: c.inSample.expectancy.overallAvgPnl,
      outExpectancy: c.outSample.expectancy.overallAvgPnl,
      outCombined20HitRate: combinedHitRateOf(c.outSample),
      outAvoid20HitRate: c.outSample.avoid20.hitRate,
      outBottomHitRate: c.outSample.bottom10.hitRate,
      totalsExpectancy: c.totals.expectancy.overallAvgPnl,
      criteriaPassCount: c.criteriaPassCount,
    })),
  };
}

export const signalV2AdoptionResponse = z.object({
  ok: z.boolean(),
  alreadyDecided: z.boolean(),
  message: z.string(),
  markets: z.array(
    z.object({
      market: z.enum(["US", "TW"]),
      ruleState: signalRuleStateOut,
      run1y: signalReplayRunSummaryOut.nullable(),
      run3y: signalReplayRunSummaryOut.nullable(),
    }),
  ),
});

export type SignalV2AdoptionOut = z.infer<typeof signalV2AdoptionResponse>;

export async function evaluateSignalLightV2Adoption(
  ctx: Ctx,
): Promise<SignalV2AdoptionOut> {
  const [usState, twState] = await Promise.all([
    loadSignalRuleState(ctx, SIGNAL_MARKET),
    loadSignalRuleState(ctx, TW_SIGNAL_MARKET),
  ]);
  if (usState.loadError || twState.loadError) {
    // A failed query must not read as "undecided" and trigger a
    // fresh adoption run over an already-recorded decision.
    return {
      ok: false,
      alreadyDecided: false,
      message: `v2 採用判定未執行：規則狀態查詢失敗（${[usState.loadError ? `美股 ${usState.loadError}` : null, twState.loadError ? `台股 ${twState.loadError}` : null].filter(Boolean).join("；")}），無法確認是否已有判定紀錄；未重跑、未改判，稍後重試。`,
      markets: [
        {
          market: "US",
          ruleState: signalRuleStateOutOf(usState),
          run1y: null,
          run3y: null,
        },
        {
          market: "TW",
          ruleState: signalRuleStateOutOf(twState),
          run1y: null,
          run3y: null,
        },
      ],
    };
  }
  if (usState.decided && twState.decided) {
    const [us1, us3, tw1, tw3] = await Promise.all([
      loadLatestSignalReplayRun(ctx, SIGNAL_MARKET, 1),
      loadLatestSignalReplayRun(ctx, SIGNAL_MARKET, 3),
      loadLatestSignalReplayRun(ctx, TW_SIGNAL_MARKET, 1),
      loadLatestSignalReplayRun(ctx, TW_SIGNAL_MARKET, 3),
    ]);
    return {
      ok: true,
      alreadyDecided: true,
      message: `v2 採用判定已記錄（美股：${usState.ruleVersion === "v2" ? `${signalRuleLabel(usState.candidateKey ?? "v1")}，自 ${usState.effectiveFrom} 起生效` : "維持規則 v1"}；台股：${twState.ruleVersion === "v2" ? `${signalRuleLabel(twState.candidateKey ?? "v1")}，自 ${twState.effectiveFrom} 起生效` : "維持規則 v1"}），不重跑、不自動改判。`,
      markets: [
        {
          market: "US",
          ruleState: signalRuleStateOutOf(usState),
          run1y: us1 ? summarizeSignalReplayRun(us1) : null,
          run3y: us3 ? summarizeSignalReplayRun(us3) : null,
        },
        {
          market: "TW",
          ruleState: signalRuleStateOutOf(twState),
          run1y: tw1 ? summarizeSignalReplayRun(tw1) : null,
          run3y: tw3 ? summarizeSignalReplayRun(tw3) : null,
        },
      ],
    };
  }
  // Fresh reruns, archived: markets in parallel, windows in
  // sequence per market (the TW windows share the STOCK_DAY path).
  const runMarket = async (market: "US" | "TW") => {
    const run1 =
      market === "US"
        ? await buildSignalReplay(ctx, 1, true)
        : await buildTwSignalReplay(ctx, 1, true);
    const run3 =
      market === "US"
        ? await buildSignalReplay(ctx, 3, true)
        : await buildTwSignalReplay(ctx, 3, true);
    return { run1, run3 };
  };
  const [us, tw] = await Promise.all([
    runMarket(SIGNAL_MARKET),
    runMarket(TW_SIGNAL_MARKET),
  ]);
  const runs = [
    { market: "US" as const, state: usState, ...us },
    { market: "TW" as const, state: twState, ...tw },
  ];
  if (runs.some((r) => !r.run1.ok || !r.run3.ok)) {
    return {
      ok: false,
      alreadyDecided: false,
      message:
        "v2 採用判定未完成：至少一次回放資料不足或來源無回應，未寫入任何判定，日常燈號維持 v1；成功的回放已存檔，稍後可重跑判定。",
      markets: runs.map((r) => ({
        market: r.market,
        ruleState: signalRuleStateOutOf(r.state),
        run1y: r.run1.ok ? summarizeSignalReplayRun(r.run1) : null,
        run3y: r.run3.ok ? summarizeSignalReplayRun(r.run3) : null,
      })),
    };
  }
  const db = ctx.db<typeof schema>();
  const decidedStates = new Map<string, SignalRuleState>();
  for (const r of runs) {
    if (r.state.decided) {
      decidedStates.set(r.market, r.state);
      continue;
    }
    const selectedKey = r.run1.walkForward.selectedCandidateKey;
    const candidate3y = selectedKey
      ? r.run3.walkForward.structureCandidates.find(
          (c) => c.key === selectedKey,
        )
      : undefined;
    const adopt = Boolean(
      selectedKey &&
        r.run1.walkForward.selectedBeatsV1Out &&
        candidate3y?.beatsV1Out,
    );
    const effectiveFrom = adopt
      ? isoAddDays(signalMarketToday(r.market), 1)
      : null;
    const evidence = {
      rule: "1 年選參段選出的候選，須在該市場 1 年與 3 年驗證段都贏 v1（期望值嚴格較高且合計方向未退步、每腿驗證樣本 ≥ 10）才採用 v2",
      selectedCandidateKey: selectedKey,
      run1y: summarizeSignalReplayRun(r.run1),
      run3y: summarizeSignalReplayRun(r.run3),
    };
    await db
      .insert(schema.signalRuleState)
      .values({
        market: r.market,
        ruleVersion: adopt ? "v2" : "v1",
        candidateKey: adopt ? selectedKey : null,
        effectiveFrom,
        evidenceJson: JSON.stringify(evidence),
        decidedAt: new Date(),
      })
      .onConflictDoNothing();
    decidedStates.set(r.market, await loadSignalRuleState(ctx, r.market));
  }
  signalLightsCache.clear();
  twSignalLightsCache.clear();
  ctx.invalidateQueries();
  const describe = (market: "US" | "TW", label: string) => {
    const st = decidedStates.get(market);
    if (!st) return `${label}判定未知`;
    return st.ruleVersion === "v2"
      ? `${label}採用 ${signalRuleLabel(st.candidateKey ?? "v1")}，自 ${st.effectiveFrom} 起日常燈號切 v2（此前歷史維持 v1 標記）`
      : `${label}未贏過 v1，維持規則 v1`;
  };
  return {
    ok: true,
    alreadyDecided: false,
    message: `v2 採用判定完成（兩市場 1 年＋3 年回放已重跑存檔）：${describe("US", "美股")}；${describe("TW", "台股")}。Phase 2／選股帳戶四條門檻不變、不自動開帳。`,
    markets: runs.map((r) => ({
      market: r.market,
      ruleState: signalRuleStateOutOf(
        decidedStates.get(r.market) ?? r.state,
      ),
      run1y: summarizeSignalReplayRun(r.run1),
      run3y: summarizeSignalReplayRun(r.run3),
    })),
  };
}
