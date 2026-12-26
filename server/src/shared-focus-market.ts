import { atrColumn, atrLast } from "./engine";
import {
  type Ctx,
  z,
} from "./runtime";
import * as schema from "./schema";
import {
  desc,
  inArray,
  sql,
} from "drizzle-orm";
import {
  STOCK_DAY_MONTH_MIN_SESSIONS,
  cachedDownload,
  fetchJson,
  parseNum,
  rocToIso,
  round2,
} from "./shared-market-runtime";
import {
  type InstDay,
  type MarginRow,
} from "./shared-market-boards";

export const warmStepOut = z.object({
  key: z.string(),
  label: z.string(),
  ok: z.boolean(),
  message: z.string(),
  ms: z.number(),
});
export const warmMarketResponse = z.object({
  ok: z.boolean(),
  marketTradeDate: z.string(),
  warmedAt: z.string(),
  steps: z.array(warmStepOut),
});

export const refreshBatchResponse = z.object({
  ok: z.boolean(),
  batch: z.string(),
  at: z.string(),
  steps: z.array(warmStepOut),
});

// ---------------------------------------------------------------------------
// 深入區 (focus detail) — one of the watchlist stocks tracked in
// depth: daily bars / K-line, the same five technical indicators the
// method-3 model votes with, institutional net buy/sell, margin
// balance, the per-stock model probability, that stock's MOPS
// announcements and calendar events, plus a user-set target price
// stored per symbol (focus_state / focus_targets). Everything is
// fetched live from the same public sources as the rest of the
// dashboard; nothing here touches the simulation ledger, the
// prediction locks, the daily records or the mantra stats.
// ---------------------------------------------------------------------------

export const focusBarOut = z.object({
  date: z.string(),
  open: z.number().nullable(),
  high: z.number().nullable(),
  low: z.number().nullable(),
  close: z.number(),
  changePct: z.number().nullable(),
  volumeLots: z.number().nullable(),
  ma5: z.number().nullable(),
  ma10: z.number().nullable(),
  ma20: z.number().nullable(),
  ma60: z.number().nullable(),
  // Per-bar technical-indicator series for the chart's KD / MACD /
  // RSI sub-panels (same computeIndicatorSeries factory as the
  // method-3 votes; null until the series has enough warmup bars).
  k: z.number().nullable(),
  d: z.number().nullable(),
  rsi: z.number().nullable(),
  dif: z.number().nullable(),
  dea: z.number().nullable(),
  hist: z.number().nullable(),
});

export const INTRADAY_CACHE_MS = 60 * 1000;

export function tzHm(epochSec: number, tz: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(epochSec * 1000));
}

// --- 股息入帳紀錄 (real dividend receipts) ---------------------------
// One row per distribution notice the user hands over; amounts are
// transcribed verbatim from the notice, never derived from holdings
// or calendar forecasts.
const dividendBreakdownItem = z.object({
  code: z.string(),
  label: z.string(),
  amount: z.number(),
});

const dividendRecordOut = z.object({
  confirmed:z.boolean().nullable().optional(),
  id: z.number(),
  symbol: z.string(),
  account: z.string(),
  name: z.string(),
  currency: z.string(),
  exDate: z.string(),
  payDate: z.string(),
  units: z.number(),
  perUnit: z.number(),
  grossAmount: z.number(),
  taxWithheld: z.number(),
  nhiPremium: z.number(),
  unclaimed: z.number(),
  fee: z.number(),
  netAmount: z.number(),
  paymentMethod: z.string(),
  bankAccount: z.string(),
  breakdown: z.array(dividendBreakdownItem),
  source: z.string(),
  note: z.string().nullable(),
});

export const dividendRecordsResponse = z.object({
  records: z.array(dividendRecordOut),
  // Combined across ALL broker accounts — the user's rule is that
  // dividend totals always sum both accounts together.
  totalNet: z.number(),
  totalGross: z.number(),
  // Per-account subtotals (records stay listed per account; only
  // the headline totals combine). account "" = the notice did not
  // name a broker account.
  byAccount: z.array(
    z.object({
      account: z.string(),
      count: z.number(),
      totalNet: z.number(),
      totalGross: z.number(),
    }),
  ),
});

type DividendRow = typeof schema.dividendRecords.$inferSelect;

function dividendRowOut(r: DividendRow): z.infer<typeof dividendRecordOut> {
  let breakdown: Array<{ code: string; label: string; amount: number }> = [];
  try {
    const parsed: unknown = JSON.parse(r.breakdown);
    if (Array.isArray(parsed)) {
      breakdown = parsed
        .filter(
          (b): b is { code: unknown; label: unknown; amount: unknown } =>
            typeof b === "object" && b !== null,
        )
        .map((b) => ({
          code: String(b.code ?? ""),
          label: String(b.label ?? ""),
          amount: Number(b.amount ?? 0),
        }))
        .filter((b) => Number.isFinite(b.amount));
    }
  } catch {
    breakdown = [];
  }
  return {
    id: r.id,
    symbol: r.symbol,
    account: r.account,
    name: r.name,
    currency: r.currency,
    exDate: r.exDate,
    payDate: r.payDate,
    units: r.units,
    perUnit: r.perUnit,
    grossAmount: r.grossAmount,
    taxWithheld: r.taxWithheld,
    nhiPremium: r.nhiPremium,
    unclaimed: r.unclaimed,
    fee: r.fee,
    netAmount: r.netAmount,
    paymentMethod: r.paymentMethod,
    bankAccount: r.bankAccount,
    breakdown,
    source: r.source,
    note: r.note,
  };
}

export type DividendReceiptsOut = z.infer<typeof dividendRecordsResponse>;

/** The 股息入帳紀錄 payload behind getDividendRecords — extracted so
 *  the 問一問 Q&A reads the exact same records/totals as the 持股
 *  page card instead of re-querying with its own口徑. */
export async function loadDividendReceipts(
  ctx: Ctx,
): Promise<DividendReceiptsOut> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.dividendRecords)
    .orderBy(desc(schema.dividendRecords.payDate), desc(schema.dividendRecords.id));
  const status=ctx.personal.receiptStatus?.();
  const records = rows.map(r=>({...dividendRowOut(r),confirmed:status?.get(r.id)??null}));
  const byAccountMap = new Map<
    string,
    { account: string; count: number; totalNet: number; totalGross: number }
  >();
  for (const r of records) {
    const g = byAccountMap.get(r.account) ?? {
      account: r.account,
      count: 0,
      totalNet: 0,
      totalGross: 0,
    };
    g.count += 1;
    g.totalNet += r.netAmount;
    g.totalGross += r.grossAmount;
    byAccountMap.set(r.account, g);
  }
  return {
    records,
    totalNet: round2(records.reduce((sum, r) => sum + r.netAmount, 0)),
    totalGross: round2(records.reduce((sum, r) => sum + r.grossAmount, 0)),
    byAccount: [...byAccountMap.values()].map((g) => ({
      ...g,
      totalNet: round2(g.totalNet),
      totalGross: round2(g.totalGross),
    })),
  };
}

export type FocusBar = {
  date: string;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number;
  changePct: number | null;
  volumeLots: number | null;
  /** Exact traded volume in shares (strategy engine's layer-2
   *  volume models); null where the source carries none. */
  volumeShares?: number | null;
};

// Listed per-stock daily bars from TWSE STOCK_DAY monthly reports
// (~14 months back by default — enough for the chart's 1Y range
// plus MA60 / indicator warmup; the diagnostic 3-year replay asks
// for 42 months through the same path). Cached per (symbol,
// latest session date, months) for
// 30 min — keying on the date (not just the month) means the
// first read after a new session closes refetches instead of
// serving yesterday's series from a pre-close cache entry. Since
// 2026-12-12 this is also fetchTwYearBars' primary source
// (TWSE-first policy), so a whole-watchlist consumer can ask for
// 33 symbols × 14 months at once: STOCK_DAY month fetches go
// through a small semaphore instead of bursting ~460 requests at
// the exchange.
export const focusBarsCache = new Map<
  string,
  { at: number; bars: FocusBar[] }
>();

let stockDayInflight = 0;
const stockDayWaiters: Array<() => void> = [];
export async function withStockDaySlot<T>(fn: () => Promise<T>): Promise<T> {
  if (stockDayInflight >= 12) {
    await new Promise<void>((resolve) => stockDayWaiters.push(resolve));
  }
  stockDayInflight += 1;
  try {
    return await fn();
  } finally {
    stockDayInflight -= 1;
    stockDayWaiters.shift()?.();
  }
}

// --- STOCK_DAY month fetch + completeness (refactor item 21) -------
// One shared implementation for the three month-fetching paths that
// each used to hand-roll "stored-month stats → < 10 = missing →
// fetch with one retry → insertChunked": fetchListedFocusBarsInner
// (42-month diagnostic, Promise.all + semaphore), the 0050 segment
// of backfillRebalanceHistory (Promise.all + semaphore), and
// backfillTwseHistoryStep Phase A (sequential cursor, no semaphore,
// twseSleep(1200) between months — the caller keeps that pacing).
// Callers keep their own concurrency/throttling via useSlot and
// their own failure semantics via the result's errorKind: "stat"
// (TWSE answered non-OK on every attempt) vs "thrown" (network /
// HTTP / store failure on every attempt — Phase A pauses its cursor
// on this, the other two just record a missing/failed month).

export type StockDayMonthStat = {
  /** Stored sessions in twse_daily_bars for the month. */
  n: number;
  /** Latest fetched_at among the stored rows (ms), 0 when none. */
  fetchedMs: number;
  /** Official reply already proved the month genuinely short. */
  confirmedShort: boolean;
};

/** Pure completeness predicate over a preloaded month stat.
 *  `requireFetchedAfterMonthEnd` is fetchListedFocusBarsInner's
 *  extra guard: a month stored mid-way (e.g. by the focus page)
 *  is refetched once it becomes a past month, so >= MIN sessions
 *  only counts when fetched after the month ended. A
 *  confirmed-short marker always counts (it is only ever written
 *  from an official reply fetched after the month ended). */
export function stockDayMonthIsComplete(
  stat: StockDayMonthStat | undefined,
  ym: string,
  opts?: { requireFetchedAfterMonthEnd?: boolean },
): boolean {
  if (!stat) return false;
  if (stat.confirmedShort) return true;
  if (stat.n < STOCK_DAY_MONTH_MIN_SESSIONS) return false;
  if (opts?.requireFetchedAfterMonthEnd) {
    const y = Number(ym.slice(0, 4));
    const m = Number(ym.slice(4, 6));
    // First instant of the following month (Taipei month end is
    // safely before this UTC boundary for a completeness check
    // with a day of slack either way).
    return stat.fetchedMs >= Date.UTC(y, m, 1);
  }
  return true;
}

/** `${code}:${yyyymm}` keys of confirmed-short months. Best-effort:
 *  an unreadable marker table reads as "no markers" (months just
 *  refetch, the pre-marker behaviour) instead of failing callers. */
export async function loadConfirmedShortMonths(
  ctx: Ctx,
  codes: string[],
): Promise<Set<string>> {
  const out = new Set<string>();
  if (codes.length === 0) return out;
  try {
    const db = ctx.db<typeof schema>();
    const rows = await db
      .select()
      .from(schema.twseStockDayShortMonths)
      .where(inArray(schema.twseStockDayShortMonths.code, codes));
    for (const r of rows) out.add(`${r.code}:${r.yearMonth}`);
  } catch {
    // Marker store unreadable: no markers, refetch as before.
  }
  return out;
}

/** Stored-month stats for many codes at once, keyed
 *  `${code}:${yyyymm}` — the bulk form monthIsComplete reads, so
 *  cursor/Promise.all callers check thousands of months with two
 *  queries instead of one query per month. */
export async function loadStockDayMonthStats(
  ctx: Ctx,
  codes: string[],
): Promise<Map<string, StockDayMonthStat>> {
  const stats = new Map<string, StockDayMonthStat>();
  if (codes.length === 0) return stats;
  const db = ctx.db<typeof schema>();
  const stored = await db
    .select({
      code: schema.twseDailyBars.code,
      ym: sql<string>`substr(${schema.twseDailyBars.date}, 1, 7)`,
      n: sql<number>`count(*)`,
      fetchedMs: sql<number>`max(${schema.twseDailyBars.fetchedAt})`,
    })
    .from(schema.twseDailyBars)
    .where(inArray(schema.twseDailyBars.code, codes))
    .groupBy(
      schema.twseDailyBars.code,
      sql`substr(${schema.twseDailyBars.date}, 1, 7)`,
    );
  for (const s of stored) {
    stats.set(`${s.code}:${s.ym.replace("-", "")}`, {
      n: s.n,
      fetchedMs: s.fetchedMs ?? 0,
      confirmedShort: false,
    });
  }
  for (const key of await loadConfirmedShortMonths(ctx, codes)) {
    const stat = stats.get(key) ?? { n: 0, fetchedMs: 0, confirmedShort: false };
    stat.confirmedShort = true;
    stats.set(key, stat);
  }
  return stats;
}

/** Is one stored STOCK_DAY month complete? Reads the month's
 *  twse_daily_bars stats plus its confirmed-short marker; bulk
 *  callers preload loadStockDayMonthStats and apply
 *  stockDayMonthIsComplete to the same stats instead. */
export async function monthIsComplete(
  ctx: Ctx,
  code: string,
  ym: string,
  opts?: {
    requireFetchedAfterMonthEnd?: boolean;
    /** Preloaded loadStockDayMonthStats map (bulk callers). */
    stats?: Map<string, StockDayMonthStat>;
  },
): Promise<boolean> {
  const stats = opts?.stats ?? (await loadStockDayMonthStats(ctx, [code]));
  return stockDayMonthIsComplete(stats.get(`${code}:${ym}`), ym, opts);
}

export type StockDayMonthResult = {
  /** stat === "OK" and the store (if any) succeeded. */
  ok: boolean;
  /** stat === "OK" was seen, even if storing then failed. */
  statOk: boolean;
  errorKind: "stat" | "thrown" | null;
  errorMessage: string | null;
  stat: string | null;
  /** Rows in the official reply (before validity filtering). */
  rawCount: number;
  bars: FocusBar[];
  /** Rows actually inserted (counted for store: "full" only). */
  inserted: number;
  /** This fetch marked the month confirmed-short. */
  confirmedShort: boolean;
};

export const focusBarsInflight = new Map<string, Promise<FocusBar[]>>();

// Whole-market institutional day maps, cached per market + latest
// session for the focus page (collectInstDays fetches 8 sessions of
// T86 / TPEx 3insti — too heavy to redo on every stock switch).
export const focusInstCache = new Map<
  string,
  { at: number; days: InstDay[] }
>();

export const focusMarginCache = new Map<
  string,
  { at: number; rows: MarginRow[] }
>();

// ---------------------------------------------------------------------------
// 大盤走勢 (TAIEX technical chart) — the Today page's broker-style
// index chart: daily candlesticks with MA5/10/20/60, a 成交金額
// volume panel and KD / MACD / RSI sub-panel series, switchable over
// 1M / 3M / 6M / 1Y on the client. Sources are the ones the rest of
// the dashboard already uses: closes + 成交金額 from TWSE FMTQIK
// (fetchIndexHistory, 16 months so the 1Y window keeps full MA60 /
// indicator warmup), OHLC from the durable MI_5MINS_HIST
// index_history cache (fetchIndexOhlcWindow). Indicators come from
// the same computeIndicatorSeries factory as method 3 and the focus
// page (KD's RSV is the close-range approximation — FMTQIK carries
// closes only — disclosed on the page). Today's in-progress session
// is appended from the live MIS t00 quote, like the focus page.
// Read-only; nothing is stored beyond the index_history cache fill
// fetchIndexOhlcWindow already performs.
// ---------------------------------------------------------------------------

const indexChartBarOut = z.object({
  date: z.string(),
  open: z.number(),
  high: z.number(),
  low: z.number(),
  close: z.number(),
  changePct: z.number().nullable(),
  // Listed-market total trade value that day, NT$ 億 (FMTQIK 成交金額）.
  volumeYi: z.number().nullable(),
  ma5: z.number().nullable(),
  ma10: z.number().nullable(),
  ma20: z.number().nullable(),
  ma60: z.number().nullable(),
  k: z.number().nullable(),
  d: z.number().nullable(),
  rsi: z.number().nullable(),
  dif: z.number().nullable(),
  dea: z.number().nullable(),
  hist: z.number().nullable(),
});

export const indexChartResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  asOf: z.string().nullable(),
  bars: z.array(indexChartBarOut),
});

export type IndexChartOut = z.infer<typeof indexChartResponse>;

// ---------------------------------------------------------------------------
// 道氏理論 (Dow Theory) tool — the 道氏 page's market-trend reading.
//
// Everything is computed live from sources the dashboard already uses:
//   - TAIEX closes + listed-market trade value （成交金額， NT$ 億） from
//     TWSE FMTQIK via fetchIndexHistory(25) (~2 years of sessions, so
//     the 主要趨勢 layer has more than the theory's one-year horizon),
//     with today's in-progress session appended from the live MIS t00
//     quote exactly like loadIndexChart.
//   - The classic 指數相互驗證 pair — Dow Jones Industrial (^DJI) and
//     Dow Jones Transportation (^DJT) daily closes from Yahoo Finance
//     chart API (the same source as the international indices), 2y —
//     extended 2026-12-22 at the user's request with the Philadelphia
//     Semiconductor Index (^SOX) and Nasdaq Composite (^IXIC) judged
//     the same way, as a tech/semiconductor cross-check beside (not
//     part of) the original Dow pair.
//
// Method (disclosed on the page; deterministic rules, no model):
//   - Swing pivots by zigzag on closes: 主要趨勢 threshold 8%,
//     次級趨勢 3.5%. The last, still-forming extreme is kept as an
//     unconfirmed （進行中） pivot — Dow's "trend continues until a
//     definite reversal" made mechanical: a pivot only confirms after
//     price moves the threshold against it.
//   - Each layer's direction from the last two swing highs/lows:
//     頭頭高＋底底高 = 多頭， 頭頭低＋底底低 = 空頭， otherwise 盤整／
//     未明； a close beyond the last swing high/low counts as the
//     breakout confirmation the theory waits for.
//   - 小型趨勢 from the last 5/10 sessions and price vs MA5/MA10.
//   - 主要趨勢階段 （累積／大眾參與／分配・過度， mirrored in a bear
//     market as 初跌／恐慌下跌／築底） is a disclosed heuristic score
//     over trend gain/drawdown, duration, position in the 2y range,
//     deviation from MA200 and the 成交金額 trend — labelled 推估 on
//     the page, with the inputs listed as reasons.
//   - 成交量驗證： average 成交金額 on up vs down sessions (last 20)
//     and the 20-session average vs the prior 60.
//   - 123 法則 reversal watch on the secondary pivots, and the key
//     levels （前高／前低 at both layers, 52-week range, MA200) with
//     distance from the latest close.
// Read-only; nothing is stored. Unavailable sources degrade to
// ok=false / null sections, never invented numbers.
// ---------------------------------------------------------------------------

export type DowPivot = {
  date: string;
  close: number;
  kind: "high" | "low";
  confirmed: boolean;
  idx: number;
};

/** Zigzag swing pivots on closes. A pivot confirms only after price
 *  retraces `thresholdPct` against the extreme; the final extreme is
 *  returned unconfirmed （進行中）. */
export function zigzagPivots(
  days: Array<{ date: string; close: number }>,
  thresholdPct: number,
): DowPivot[] {
  const thr = thresholdPct / 100;
  const pivots: DowPivot[] = [];
  if (days.length === 0) return pivots;
  const first = days[0];
  if (!first) return pivots;
  let dir = 0; // 1 = up leg (tracking candidate high), -1 = down leg
  let hi = { idx: 0, close: first.close };
  let lo = { idx: 0, close: first.close };
  const push = (
    p: { idx: number; close: number },
    kind: "high" | "low",
    confirmed: boolean,
  ) => {
    const d = days[p.idx];
    if (d) {
      pivots.push({ date: d.date, close: round2(p.close), kind, confirmed, idx: p.idx });
    }
  };
  for (let i = 1; i < days.length; i++) {
    const v = days[i]?.close;
    if (v == null || !Number.isFinite(v)) continue;
    if (dir === 0) {
      if (v > hi.close) hi = { idx: i, close: v };
      if (v < lo.close) lo = { idx: i, close: v };
      if (lo.idx < i && v >= lo.close * (1 + thr)) {
        push(lo, "low", true);
        dir = 1;
        hi = { idx: i, close: v };
      } else if (hi.idx < i && v <= hi.close * (1 - thr)) {
        push(hi, "high", true);
        dir = -1;
        lo = { idx: i, close: v };
      }
    } else if (dir === 1) {
      if (v > hi.close) {
        hi = { idx: i, close: v };
      } else if (v <= hi.close * (1 - thr)) {
        push(hi, "high", true);
        dir = -1;
        lo = { idx: i, close: v };
      }
    } else {
      if (v < lo.close) {
        lo = { idx: i, close: v };
      } else if (v >= lo.close * (1 + thr)) {
        push(lo, "low", true);
        dir = 1;
        hi = { idx: i, close: v };
      }
    }
  }
  if (dir === 1) push(hi, "high", false);
  else if (dir === -1) push(lo, "low", false);
  return pivots;
}

export type DowDirection = "up" | "down" | "range";

type DowLayer = {
  direction: DowDirection;
  label: string;
  structure: string;
  lastHigh: DowPivot | null;
  prevHigh: DowPivot | null;
  lastLow: DowPivot | null;
  prevLow: DowPivot | null;
  /** Move from the most recent pivot to the latest close, %. */
  legPct: number | null;
  legSessions: number | null;
  legFrom: DowPivot | null;
};

/** Direction of one trend layer from its swing structure. The
 *  in-progress extreme counts as the latest swing point (it can only
 *  extend, or confirm when price retraces the threshold). */
export function dowLayer(pivots: DowPivot[], lastClose: number, lastIdx: number): DowLayer {
  const highs = pivots.filter((p) => p.kind === "high");
  const lows = pivots.filter((p) => p.kind === "low");
  const lastHigh = highs[highs.length - 1] ?? null;
  const prevHigh = highs[highs.length - 2] ?? null;
  const lastLow = lows[lows.length - 1] ?? null;
  const prevLow = lows[lows.length - 2] ?? null;
  const hh = lastHigh != null && prevHigh != null && lastHigh.close > prevHigh.close;
  const hl = lastLow != null && prevLow != null && lastLow.close > prevLow.close;
  const lh = lastHigh != null && prevHigh != null && lastHigh.close < prevHigh.close;
  const ll = lastLow != null && prevLow != null && lastLow.close < prevLow.close;
  const brokeHigh = lastHigh != null && lastClose > lastHigh.close;
  const brokeLow = lastLow != null && lastClose < lastLow.close;

  let direction: DowDirection = "range";
  if ((hh && hl) || (brokeHigh && hl)) direction = "up";
  else if ((lh && ll) || (brokeLow && lh)) direction = "down";

  const parts: string[] = [];
  if (hh) parts.push("頭頭高");
  else if (lh) parts.push("頭頭低");
  if (hl) parts.push("底底高");
  else if (ll) parts.push("底底低");
  if (brokeHigh && direction === "up") parts.push("收盤突破前高");
  if (brokeLow && direction === "down") parts.push("收盤跌破前低");
  const structure =
    parts.length > 0 ? parts.join("、") : "轉折點不足，結構未明";
  const label =
    direction === "up" ? "多頭" : direction === "down" ? "空頭" : "盤整／未明";

  // The current leg runs from the last CONFIRMED pivot to the latest
  // close; the in-progress extreme is the leg's far end, not its start
  // (otherwise a leg ending at today's close reads as 0% / 0 sessions).
  const confirmedPivots = pivots.filter((p) => p.confirmed);
  const legFrom =
    confirmedPivots[confirmedPivots.length - 1] ??
    pivots[pivots.length - 1] ??
    null;
  const legPct =
    legFrom && legFrom.close > 0
      ? round2(((lastClose - legFrom.close) / legFrom.close) * 100)
      : null;
  const legSessions = legFrom ? lastIdx - legFrom.idx : null;
  return {
    direction,
    label,
    structure,
    lastHigh,
    prevHigh,
    lastLow,
    prevLow,
    legPct,
    legSessions,
    legFrom,
  };
}

export const dowPivotOut = z.object({
  date: z.string(),
  close: z.number(),
  kind: z.enum(["high", "low"]),
  confirmed: z.boolean(),
});

const dowLayerOut = z.object({
  direction: z.enum(["up", "down", "range"]),
  label: z.string(),
  structure: z.string(),
  lastHigh: dowPivotOut.nullable(),
  prevHigh: dowPivotOut.nullable(),
  lastLow: dowPivotOut.nullable(),
  prevLow: dowPivotOut.nullable(),
  legPct: z.number().nullable(),
  legSessions: z.number().nullable(),
  legFrom: dowPivotOut.nullable(),
});

export function toDowLayerOut(layer: DowLayer): z.infer<typeof dowLayerOut> {
  const p = (x: DowPivot | null) =>
    x ? { date: x.date, close: x.close, kind: x.kind, confirmed: x.confirmed } : null;
  return {
    direction: layer.direction,
    label: layer.label,
    structure: layer.structure,
    lastHigh: p(layer.lastHigh),
    prevHigh: p(layer.prevHigh),
    lastLow: p(layer.lastLow),
    prevLow: p(layer.prevLow),
    legPct: layer.legPct,
    legSessions: layer.legSessions,
    legFrom: p(layer.legFrom),
  };
}

export const dowConfirmIndexOut = z.object({
  close: z.number(),
  date: z.string(),
  direction: z.enum(["up", "down", "range"]),
  label: z.string(),
  structure: z.string(),
  high52: z.number(),
  high52Date: z.string(),
  distFromHighPct: z.number(),
});

export const dowTheoryResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  asOf: z.string().nullable(),
  sessions: z.number(),
  close: z.number().nullable(),
  changePct: z.number().nullable(),
  live: z.boolean(),
  primary: dowLayerOut.nullable(),
  secondary: dowLayerOut.nullable(),
  minor: z
    .object({
      direction: z.enum(["up", "down", "range"]),
      label: z.string(),
      chg5: z.number().nullable(),
      chg10: z.number().nullable(),
      ma5: z.number().nullable(),
      ma10: z.number().nullable(),
      note: z.string(),
    })
    .nullable(),
  stage: z
    .object({
      name: z.string(),
      score: z.number(),
      reasons: z.array(z.string()),
      trendStartDate: z.string().nullable(),
      trendSessions: z.number().nullable(),
      trendMovePct: z.number().nullable(),
    })
    .nullable(),
  volume: z
    .object({
      avg20Yi: z.number().nullable(),
      avgPrior60Yi: z.number().nullable(),
      trendPct: z.number().nullable(),
      upDayAvgYi: z.number().nullable(),
      downDayAvgYi: z.number().nullable(),
      upDownRatio: z.number().nullable(),
      verdict: z.string(),
    })
    .nullable(),
  levels: z.array(
    z.object({
      label: z.string(),
      value: z.number(),
      date: z.string().nullable(),
      distPct: z.number(),
    }),
  ),
  rule123: z
    .object({
      title: z.string(),
      steps: z.array(
        z.object({ label: z.string(), done: z.boolean(), note: z.string() }),
      ),
      verdict: z.string(),
    })
    .nullable(),
  confirmation: z
    .object({
      // Each index is independently nullable: one failed Yahoo fetch
      // must not blank the other three （費城半導體／那斯達克 added
      // 2026-12-22 beside the classic 工業／運輸 pair).
      industrial: dowConfirmIndexOut.nullable(),
      transportation: dowConfirmIndexOut.nullable(),
      semiconductor: dowConfirmIndexOut.nullable(),
      nasdaq: dowConfirmIndexOut.nullable(),
      verdict: z.string(),
    })
    .nullable(),
  chart: z.array(
    z.object({
      date: z.string(),
      close: z.number(),
      ma60: z.number().nullable(),
      ma200: z.number().nullable(),
    }),
  ),
  primaryPivots: z.array(dowPivotOut),
  secondaryPivots: z.array(dowPivotOut),
});

export type DowTheoryOut = z.infer<typeof dowTheoryResponse>;

export type DowConfirmSeries = Array<{ date: string; close: number }> | null;

export const dowPairCache: { current: {
  at: number;
  data: DowConfirmSeries;
  trans: DowConfirmSeries;
  sox: DowConfirmSeries;
  nasdaq: DowConfirmSeries;
} | null } = { current: null };

// ---------------------------------------------------------------------------
// Sector rotation （板塊輪動）
//
// One row per TWSE sector index (the 37 類股指數 already shown on the
// Today page). Everything is computed live at open from the same
// public sources as the rest of the dashboard — nothing is stored:
//
//   - 1/5/20-session returns: from the official sector index closes
//     carried by the 66-session full-market history (MI_INDEX by
//     date, 指數 table). Relative strength (RS) = the sector return
//     minus the TAIEX return over the same horizon.
//   - Rotation category (RRG-style quadrants on RS): 強勢 = RS5 ≥ 0
//     and RS20 ≥ 0; 轉強 = RS5 ≥ 0, RS20 < 0; 轉弱 = RS5 < 0,
//     RS20 ≥ 0; 弱勢 = both < 0.
//   - Volume change: the sector's constituent share volume on the
//     latest session vs the average of the prior 5 sessions (%).
//     Constituents come from the official industry classification
//     (TWSE t187ap03_L 產業別 for listed, TPEx mopsfin_t187ap03_O
//     SecuritiesIndustryCode for OTC — the same code table; verified
//     2026-11-29 against known companies, e.g. 2330→24 半導體，
//     2317→31 其他電子， 6505→23 油電燃氣， 1707→22 生技醫療）.
//   - Institutional flow: per-stock foreign + trust net (TWSE T86 /
//     TPEx 3insti, the same nets as the 排行 boards) summed over the
//     sector's constituents — latest session and last-5-session
//     cumulative, in lots.
//   - Money-flow distribution （資金流向分布）: the same reports'
//     three-party split （外資 / 投信 / 自營商 — dealer from T86
//     column 11, TPEx 3insti column 22, both 自行買賣＋避險 totals,
//     verified 2026-11-30 against each payload's own total column)
//     converted to money amounts as net shares × that session's
//     close (NT$ 億）, per sector and for the whole market.
//   - Leader / laggard: the sector's strongest / weakest stock on
//     the latest session by change %, among constituents with at
//     least NT$5M traded value (fallback: all traded constituents).
//
// Composite indices aggregate their primary industries: 電子工業 =
// the eight electronics industries; 化學生技醫療 = 化學＋生技醫療；
// 水泥窯製 = 水泥＋玻璃陶瓷； 塑膠化工 = 塑膠＋化學； 機電 = 電機機械
// ＋電器電纜＋電子工業. OTC industries 32 文化創意 / 33 農業科技
// have no TWSE sector index and are not aggregated.
// ---------------------------------------------------------------------------

const TWSE_COMPANY_URL = "https://openapi.twse.com.tw/v1/opendata/t187ap03_L";
const TPEX_COMPANY_URL = "https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_O";

// Official industry code -> the matching TWSE sector index name
// (name without the 類指數 suffix). Codes 07/13/19/32/33/34/91 have
// no sector index (07 化學工業 was renumbered 21; 91 = TDRs).
export const INDUSTRY_TO_SECTOR: Record<string, string> = {
  "01": "水泥",
  "02": "食品",
  "03": "塑膠",
  "04": "紡織纖維",
  "05": "電機機械",
  "06": "電器電纜",
  "08": "玻璃陶瓷",
  "09": "造紙",
  "10": "鋼鐵",
  "11": "橡膠",
  "12": "汽車",
  "14": "建材營造",
  "15": "航運",
  "16": "觀光餐旅",
  "17": "金融保險",
  "18": "貿易百貨",
  "20": "其他",
  "21": "化學",
  "22": "生技醫療",
  "23": "油電燃氣",
  "24": "半導體",
  "25": "電腦及週邊設備",
  "26": "光電",
  "27": "通信網路",
  "28": "電子零組件",
  "29": "電子通路",
  "30": "資訊服務",
  "31": "其他電子",
  "35": "綠能環保",
  "36": "數位雲端",
  "37": "運動休閒",
  "38": "居家生活",
};

const ELECTRONICS_SECTORS = [
  "半導體",
  "電腦及週邊設備",
  "光電",
  "通信網路",
  "電子零組件",
  "電子通路",
  "資訊服務",
  "其他電子",
];
export const COMPOSITE_SECTORS: Record<string, string[]> = {
  電子工業: ELECTRONICS_SECTORS,
  化學生技醫療: ["化學", "生技醫療"],
  水泥窯製: ["水泥", "玻璃陶瓷"],
  塑膠化工: ["塑膠", "化學"],
  機電: ["電機機械", "電器電纜", ...ELECTRONICS_SECTORS],
};

/** All sector-index names a stock belongs to (primary + composites). */
export function sectorsOf(primary: string | undefined): string[] {
  if (!primary) return [];
  const out = [primary];
  for (const [composite, parts] of Object.entries(COMPOSITE_SECTORS)) {
    if (parts.includes(primary)) out.push(composite);
  }
  return out;
}

let industryCache: { at: number; map: Map<string, string> } | null = null;

/** Official company basic-data rows for one market, stored in
 *  download_cache (24 h check) and shared by the industry map and
 *  company profiles so the two tables download at most once a day
 *  between them (2026-12-23 入庫）. */
export async function loadCompanyRows(
  market: "listed" | "otc",
): Promise<Array<Record<string, string>>> {
  const { value } = await cachedDownload(
    `company-rows:${market}`,
    "company_basics",
    market === "listed" ? "證交所 t187ap03_L" : "櫃買中心 mopsfin_t187ap03_O",
    24 * 60 * 60 * 1000,
    async () =>
      (await fetchJson(
        market === "listed" ? TWSE_COMPANY_URL : TPEX_COMPANY_URL,
        30000,
      )) as Array<Record<string, string>>,
  );
  return value;
}

/** code (per market) -> primary sector name, from the official
 *  listed / OTC company basic-data tables. Cached 12 h; a failed
 *  fetch yields an empty map and the aggregates degrade to null. */
export async function fetchIndustryMap(): Promise<Map<string, string>> {
  if (industryCache && Date.now() - industryCache.at < 12 * 60 * 60 * 1000) {
    return industryCache.map;
  }
  const map = new Map<string, string>();
  try {
    const rows = await loadCompanyRows("listed");
    for (const r of rows) {
      const code = (r["公司代號"] ?? "").trim();
      const sector = INDUSTRY_TO_SECTOR[(r["產業別"] ?? "").trim()];
      if (code && sector) map.set(`listed:${code}`, sector);
    }
  } catch {
    // listed industry table unavailable; OTC may still come through
  }
  try {
    const rows = await loadCompanyRows("otc");
    for (const r of rows) {
      const code = (r.SecuritiesCompanyCode ?? "").trim();
      const sector =
        INDUSTRY_TO_SECTOR[(r.SecuritiesIndustryCode ?? "").trim()];
      if (code && sector) map.set(`otc:${code}`, sector);
    }
  } catch {
    // OTC industry table unavailable
  }
  if (map.size > 0) industryCache = { at: Date.now(), map };
  return map;
}

const sectorStockOut = z.object({
  code: z.string(),
  name: z.string(),
  changePct: z.number(),
});
const sectorRowOut = z.object({
  name: z.string(),
  close: z.number().nullable(),
  chg1d: z.number().nullable(),
  chg5d: z.number().nullable(),
  chg20d: z.number().nullable(),
  // Relative strength vs the TAIEX over 5 / 20 sessions (pp).
  rs5: z.number().nullable(),
  rs20: z.number().nullable(),
  category: z.enum(["strong", "turningUp", "turningDown", "weak", "unknown"]),
  // Latest-session constituent volume vs the prior-5-session average.
  volumeChangePct: z.number().nullable(),
  // Foreign + trust net over the sector's constituents, in lots.
  instLatestLots: z.number().nullable(),
  inst5dLots: z.number().nullable(),
  // 資金流向分布： true for the five composite indices （電子工業 /
  // 化學生技醫療 / 水泥窯製 / 塑膠化工 / 機電） whose constituents are
  // already counted under their primary sectors — the distribution
  // ranking excludes them to avoid double counting.
  composite: z.boolean(),
  // Three-party net amounts in NT$ 億， estimated as net shares ×
  // that session's close (the exchanges publish per-stock share
  // counts, not money amounts). total = foreign + trust + dealer.
  foreignLatestYi: z.number().nullable(),
  trustLatestYi: z.number().nullable(),
  dealerLatestYi: z.number().nullable(),
  totalLatestYi: z.number().nullable(),
  foreign5dYi: z.number().nullable(),
  trust5dYi: z.number().nullable(),
  dealer5dYi: z.number().nullable(),
  total5dYi: z.number().nullable(),
  leader: sectorStockOut.nullable(),
  laggard: sectorStockOut.nullable(),
  stockCount: z.number(),
  // 主要成分股 (six-section sector cards, 2026-12-13): the sector's
  // constituents with the largest traded value on the latest session
  // (top 8, NT$ 億), from the same latest-session pool as
  // leader/laggard. Traded value is disclosed on the page; it is not
  // a market-cap weight.
  topConstituents: z.array(
    sectorStockOut.extend({ valueYi: z.number() }),
  ),
});
export const sectorRotationResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  tradeDate: z.string(),
  taiex: z.object({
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
  sectors: z.array(sectorRowOut),
  sessionsUsed: z.number(),
  instDaysUsed: z.number(),
  // Whole-market three-party money flow (NT$ 億， same close-price
  // estimate as the per-sector amounts), summed over every stock in
  // the TWSE T86 + TPEx 3insti reports — independent of the sector
  // mapping, so unclassified stocks are included here.
  flow: z.object({
    latestDate: z.string(),
    foreignYi: z.number().nullable(),
    trustYi: z.number().nullable(),
    dealerYi: z.number().nullable(),
    totalYi: z.number().nullable(),
    foreign5dYi: z.number().nullable(),
    trust5dYi: z.number().nullable(),
    dealer5dYi: z.number().nullable(),
    total5dYi: z.number().nullable(),
  }),
});

export type SectorRotation = z.infer<typeof sectorRotationResponse>;
export type SectorRow = z.infer<typeof sectorRowOut>;

export function pctBack(series: Array<number | null>, back: number): number | null {
  const lastIdx = series.length - 1;
  const last = series[lastIdx];
  if (last == null || last <= 0) return null;
  const ref = series[lastIdx - back];
  if (ref == null || ref <= 0) return null;
  return round2(((last - ref) / ref) * 100);
}

export const sectorCache: { current: { key: string; at: number; data: SectorRotation } | null } = { current: null };
export const sectorInflight: { current: Promise<SectorRotation> | null } = { current: null };

// ---------------------------------------------------------------------------
// Layer 3: Factor Pipeline + stock screener （因子選股） — a unified
// factor-analysis flow over the watchlist only (16 real
// holdings + 5 picks + 11 watch-only stocks added 2026-12-03), in
// the spirit of zipline-reloaded's Pipeline Engine: every stock is
// turned into the same factor vector, each factor family is
// cross-sectionally standardized (percentile rank across the watchlist)
// and the composite is
// a weighted mean over the families that are actually available for
// that stock (weights renormalized; the page lists which families
// entered each stock's score). Sources are the ones the dashboard
// already uses — TWSE STOCK_DAY per-stock bars (listed) / the
// 66-session full-market history (OTC closes), the indicator factory
// via computeIndicatorSeries (the SAME implementation as the focus
// page, so RSI / MACD match it exactly), calendar_events
// ex-dividend records with amounts (loadDividendRecords), the MOPS
// announcement feed scored by the same ctx.inference sentiment
// approach as the daily report, and TWSE BWIBBU_ALL for PE / PB /
// yield of individual stocks. Bar series are split-adjusted through
// the trading-rules layer's corporate-actions table (split-only,
// via adjustRowsForActions) so a split never fabricates a return.
// Anything without a real source stays
// null and is shown as —／待接資料： quality (ROE/ROA) and growth
// (EPS/revenue growth) have no financial-statement source and are
// always unavailable; BWIBBU covers individual stocks only, so ETFs
// have no PE/PB; stocks with no recent MOPS announcement have no
// sentiment (never a fabricated 0); stocks with no ex-dividend
// record have no dividend factor. Raw factors are cached in memory
// for 30 minutes keyed by the latest session (the site's usual TTL);
// family scores and the composite are recomputed per request from
// the cached raw factors so page-adjusted weights apply instantly.
// Read-only: writes no stored rows, touches no other feature.
// ---------------------------------------------------------------------------

const BWIBBU_ALL_URL =
  "https://openapi.twse.com.tw/v1/exchangeReport/BWIBBU_ALL";

export const factorRowOut = z.object({
  symbol: z.string(),
  name: z.string(),
  market: z.enum(["listed", "otc"]),
  isRealHolding: z.boolean(),
  dataDate: z.string(),
  close: z.number().nullable(),
  sessions: z.number(),
  mom20: z.number().nullable(),
  mom60: z.number().nullable(),
  mom120: z.number().nullable(),
  atr14: z.number().nullable(),
  atrPct: z.number().nullable(),
  hv20: z.number().nullable(),
  avgVolLots20: z.number().nullable(),
  avgValueYi20: z.number().nullable(),
  rsi14: z.number().nullable(),
  macdDif: z.number().nullable(),
  macdDea: z.number().nullable(),
  macdHist: z.number().nullable(),
  ma20: z.number().nullable(),
  ma60: z.number().nullable(),
  vsMa20Pct: z.number().nullable(),
  vsMa60Pct: z.number().nullable(),
  beta: z.number().nullable(),
  maxDrawdownPct: z.number().nullable(),
  divYield: z.number().nullable(),
  divPayouts1y: z.number().nullable(),
  divAmount1y: z.number().nullable(),
  divCv: z.number().nullable(),
  pe: z.number().nullable(),
  pb: z.number().nullable(),
  bwYield: z.number().nullable(),
  sentimentScore: z.number().nullable(),
  sentimentCount: z.number(),
  sentimentLatestDate: z.string().nullable(),
  familyScores: z.object({
    value: z.number().nullable(),
    quality: z.number().nullable(),
    growth: z.number().nullable(),
    momentum: z.number().nullable(),
    dividend: z.number().nullable(),
    sentiment: z.number().nullable(),
    risk: z.number().nullable(),
  }),
  familiesUsed: z.array(z.string()),
  composite: z.number().nullable(),
  unavailable: z.array(z.string()),
});
export type FactorRowOut = z.infer<typeof factorRowOut>;

export type FactorBar = {
  date: string;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number;
  volumeShares: number | null;
  // Traded value (NT$) when the source carries it (STOCK_DAY 成交金額
  // / TPEx 成交金額）; otherwise estimated as close × shares.
  value: number | null;
};

export type RawFactorRow = Omit<
  FactorRowOut,
  "familyScores" | "familiesUsed" | "composite" | "unavailable"
> & {
  // Scoring-only inputs kept off the wire shape: PE/PB enter the
  // value percentile only when positive (a negative PE is a loss,
  // not a bargain); stability enters via -CV.
  peForScore: number | null;
  pbForScore: number | null;
};

export type FactorBundle = {
  asOfDate: string;
  bwibbuDate: string | null;
  sentimentOk: boolean;
  rows: RawFactorRow[];
};

export const factorBarsCache = new Map<
  string,
  { at: number; bars: FactorBar[] }
>();

let bwibbuCache: {
  at: number;
  date: string | null;
  byCode: Map<string, { pe: number | null; pb: number | null; yield: number | null }>;
} | null = null;

export async function fetchBwibbu(): Promise<{
  date: string | null;
  byCode: Map<string, { pe: number | null; pb: number | null; yield: number | null }>;
}> {
  if (bwibbuCache && Date.now() - bwibbuCache.at < 30 * 60 * 1000) {
    return bwibbuCache;
  }
  const empty = new Map<
    string,
    { pe: number | null; pb: number | null; yield: number | null }
  >();
  try {
    const { value: rows } = await cachedDownload(
      "bwibbu:latest",
      "twse_valuation_daily",
      "證交所 BWIBBU_ALL",
      30 * 60 * 1000,
      async () =>
        (await fetchJson(BWIBBU_ALL_URL, 30000)) as Array<
          Record<string, string>
        >,
    );
    const byCode = new Map<
      string,
      { pe: number | null; pb: number | null; yield: number | null }
    >();
    let date: string | null = null;
    for (const r of rows) {
      const code = (r["Code"] ?? "").trim();
      if (!code) continue;
      if (!date && r["Date"]) {
        const iso = rocToIso(r["Date"].trim());
        if (iso) date = iso;
      }
      byCode.set(code, {
        pe: parseNum(r["PEratio"]),
        pb: parseNum(r["PBratio"]),
        yield: parseNum(r["DividendYield"]),
      });
    }
    bwibbuCache = { at: Date.now(), date, byCode };
    return bwibbuCache;
  } catch {
    // BWIBBU unreachable this run: value factors stay 待接資料.
    return { date: null, byCode: empty };
  }
}

export const factorSentimentSchema = z.object({
  scores: z.array(
    z.object({
      index: z.number(),
      score: z.number().min(-100).max(100),
    }),
  ),
});

/** Wilder ATR(14) over the bars that carry real OHLC (listed only);
 *  null when fewer than 14 true ranges exist. Delegates to the
 *  single engine ATR (atrColumn, "wilder-price" semantics: true
 *  ranges start at the second bar — unlike scanSrVol's
 *  "wilder-price-incl-first", so the two ATR14s can differ
 *  slightly on identical bars; see engine.ts). */
export function atr14Of(bars: FactorBar[]): number | null {
  const col = (pick: (b: FactorBar) => number | null) =>
    Float64Array.from(bars, (b) => pick(b) ?? NaN);
  return atrLast(
    atrColumn(
      col((b) => b.high),
      col((b) => b.low),
      col((b) => b.close),
      14,
      "wilder-price",
    ),
  );
}

/** Annualized 20-session historical volatility (%): population SD
 *  of the last 20 daily log returns × √252. */
export function hv20Of(closes: number[]): number | null {
  if (closes.length < 21) return null;
  const rets: number[] = [];
  for (let i = closes.length - 20; i < closes.length; i++) {
    const cur = closes[i] ?? 0;
    const prev = closes[i - 1] ?? 0;
    if (cur > 0 && prev > 0) rets.push(Math.log(cur / prev));
  }
  if (rets.length < 20) return null;
  const mean = rets.reduce((s, v) => s + v, 0) / rets.length;
  const variance =
    rets.reduce((s, v) => s + (v - mean) * (v - mean), 0) / rets.length;
  return Math.sqrt(variance) * Math.sqrt(252) * 100;
}

export const factorCache: { current: { key: string; at: number; data: FactorBundle } | null } = { current: null };
export const factorInflight: { current: Promise<FactorBundle> | null } = { current: null };
// Partial-input caches so a cold first computation that has to be
// retried converges instead of refetching everything.
export const factorOtcCache = new Map<
  string,
  { at: number; bySymbol: Map<string, FactorBar[]> }
>();
export const factorOtcPartial: { current: {
  key: string;
  byDate: Map<string, Map<string, FactorBar>>;
} | null } = { current: null };

/** Cross-sectional percentile rank (0-100) of each present value in
 *  the sample; ties share the average rank; a single present value
 *  scores 50. invert=true makes smaller raw values score higher. */
export function percentileScores(
  entries: Array<{ symbol: string; value: number | null }>,
  invert: boolean,
): Map<string, number> {
  const present = entries.filter(
    (e): e is { symbol: string; value: number } => e.value != null,
  );
  const out = new Map<string, number>();
  const n = present.length;
  if (n === 0) return out;
  if (n === 1) {
    const only = present[0];
    if (only) out.set(only.symbol, 50);
    return out;
  }
  for (const e of present) {
    let less = 0;
    let equal = 0;
    for (const o of present) {
      if (o.value < e.value) less += 1;
      else if (o.value === e.value) equal += 1;
    }
    const rank = less + (equal + 1) / 2;
    let pct = ((rank - 1) / (n - 1)) * 100;
    if (invert) pct = 100 - pct;
    out.set(e.symbol, Math.round(pct * 10) / 10);
  }
  return out;
}

export function meanOf(values: Array<number | null>): number | null {
  const present = values.filter((v): v is number => v != null);
  if (present.length === 0) return null;
  return (
    Math.round(
      (present.reduce((s, v) => s + v, 0) / present.length) * 10,
    ) / 10
  );
}

// ---------------------------------------------------------------------------
// AI 日報 (daily market report) — one report per target session,
// generated in the morning after the 07:30 final prediction locks
// (weekday 07:45 artifact-action cron) or on demand from the 日報
// page's regenerate button. Everything in the report is assembled
// live at generation time from the same verified sources the rest of
// the dashboard uses — FMTQIK index history, the locked prediction
// rows (market_predictions + method_predictions), the TAIFEX futures
// daily report (TX night session + CDF 台積電期貨）, the sector
// rotation computation, the MOPS holdings announcements and the
// latest mantra daily record — then one ctx.inference call scores
// each news item's sentiment and writes the headline + market
// summary. The finished report is stored as one JSON payload row in
// daily_reports so past reports stay readable exactly as generated.
// If the AI call fails, the data sections are still stored with
// aiOk=false (shown as 待更新 on the page) — never a heuristic
// stand-in — BUT a same-day row that already holds a successful AI
// headline/summary is never overwritten with empty text: the prior
// headline, summary and AI news scores are preserved, the payload's
// aiStatus marks the run as preserved, and every failed inference
// attempt is appended to daily_report_ai_failures with its time and
// error message so the failure stays visible instead of erasing the
// good summary without a trace.
// ---------------------------------------------------------------------------

export type HoldingsNewsItem = {
  date: string;
  time: string;
  code: string;
  name: string;
  subject: string;
};

export type FuturesLeg = {
  month: string;
  dayLast: number | null;
  daySettle: number | null;
  nightLast: number | null;
  nightPct: number | null;
  // Night leg provenance (TX only; CDF stays report-based):
  // source label, session interval, Taipei quote time, and why
  // a fallback served it. Null when the night leg is missing.
  nightSource: string | null;
  nightLabel: string | null;
  nightQuoteTime: string | null;
  nightNote: string | null;
  // Shared-snapshot stale judgement + scoring gate. Display shows
  // the value either way (same as 作戰室）; scorers must check
  // nightUsable, never re-derive staleness from the value's age.
  nightStale: boolean;
  nightUsable: boolean;
  nightEndDate: string | null;
  snapshotAt: string;
};
