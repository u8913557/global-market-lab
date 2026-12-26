import {
  type IndexDay,
  type IntlIndexData,
  type IntlIndexDay,
  type IntlIndexDef,
  type IntlSessionStatus,
  tzNowParts,
} from "./shared-model-params";
import {
  type Ctx,
  z,
} from "./runtime";
import * as schema from "./schema";
import {
  and,
  asc,
  desc,
  eq,
  gte,
  sql,
} from "drizzle-orm";
import {
  OTC_SYMBOLS,
  WATCHLIST_STOCKS,
  fetchJson,
  taipeiNowParts,
  upsertChunked,
} from "./shared-market-runtime";
import {
  storeCtx,
} from "./action-context";
import {
  barsFromRows,
  computeSignalLight,
  signalRuleCandidate,
  type SignalLightResult,
  type SignalRuleCandidateKey,
  type SignalRuleKey,
} from "./engine";

export function intlSessionStatus(
  def: IntlIndexDef,
  day: IntlIndexDay,
): IntlSessionStatus {
  const now = tzNowParts(def.tz);
  if (day.date !== now.date) return "prev_close";
  return now.minutes >= def.closeMin ? "closed_today" : "intraday";
}

export const intlCache: { current: { at: number; data: IntlIndexData[] } | null } = { current: null };
export const INTL_CACHE_MS = 10 * 60 * 1000;

export function tzDateIso(epochSec: number, tz: string): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(epochSec * 1000));
}

// Durable international-index snapshot: the same data fetchIntlIndices
// keeps in the process-local intlCache, written to intl_snapshots so
// the freshness survives a server-process or VM restart. The 2026-12-01
// 14:10 warm filled only the old process's memory; the VM rebooted at
// 14:34 and getDataStatus then read intl null, while the DB-backed
// quote/market/calendar rows (14:11) survived. The 10-minute TTL still
// governs re-fetching inside fetchIntlIndices; this table only records
// when the cache was last filled, with the same fill time.
export async function loadIntlSnapshot(
  ctx: Ctx,
): Promise<{ fetchedAt: string; data: IntlIndexData[] } | null> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.intlSnapshots)
    .orderBy(desc(schema.intlSnapshots.id))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  try {
    const data = JSON.parse(row.payload) as IntlIndexData[];
    if (!Array.isArray(data) || data.length === 0) return null;
    return { fetchedAt: row.fetchedAt.toISOString(), data };
  } catch {
    return null;
  }
}

export async function saveIntlSnapshot(
  ctx: Ctx,
  data: IntlIndexData[],
  fetchedAtMs: number,
): Promise<void> {
  const db = ctx.db<typeof schema>();
  const payload = JSON.stringify(data);
  // Dedup (2026-12-23 入庫）: the daily bars themselves now live in
  // yahoo_daily_bars; this snapshot is only a freshness record, so
  // an identical payload is not appended again and old records are
  // pruned to the newest 20.
  const latest = await db
    .select()
    .from(schema.intlSnapshots)
    .orderBy(desc(schema.intlSnapshots.id))
    .limit(1);
  if (latest[0]?.payload === payload) return;
  await db.insert(schema.intlSnapshots).values({
    payload,
    fetchedAt: new Date(fetchedAtMs),
  });
  await db.run(
    sql`DELETE FROM intl_snapshots WHERE id NOT IN (SELECT id FROM intl_snapshots ORDER BY id DESC LIMIT 20)`,
  );
}

// Latest session of one index group ("us" | "asia"): the freshest
// last-day across the group's indices, with each index's own latest
// day kept (indices can differ by a day around holidays).
// Display-only indices (費城半導體) are excluded: this feeds the
// gp model's 美股隔夜／日韓早盤 signals, whose averages must stay
// exactly as defined (US = the three majors).
export function intlGroupLatest(
  data: IntlIndexData[],
  group: "us" | "asia",
): Array<{ def: IntlIndexDef; day: IntlIndexDay }> {
  return data
    .filter((d) => d.def.group === group && !d.def.displayOnly)
    .map((d) => {
      const day = d.days[d.days.length - 1];
      return day ? { def: d.def, day } : null;
    })
    .filter((x): x is { def: IntlIndexDef; day: IntlIndexDay } => x != null);
}

// Correlation of an index's session changes with the TAIEX changes
// they precede. US sessions pair with the first TAIEX session
// strictly after the US date; Asia sessions pair with the TAIEX
// session on the same date (they open earlier that morning), or the
// next one when the TAIEX was closed that day.
export function intlCorrelation(
  idx: IntlIndexData,
  history: IndexDay[],
): { samples: number; corr: number | null; sameDirRate: number | null } {
  const pairs: Array<{ x: number; y: number }> = [];
  for (const day of idx.days) {
    if (day.changePct === 0) continue;
    const target =
      idx.def.group === "us"
        ? history.find((h) => h.date > day.date)
        : history.find((h) => h.date >= day.date);
    if (!target) continue;
    pairs.push({ x: day.changePct, y: target.changePct });
  }
  const recent = pairs.slice(-120);
  if (recent.length < 20) return { samples: recent.length, corr: null, sameDirRate: null };
  const mx = recent.reduce((s, p) => s + p.x, 0) / recent.length;
  const my = recent.reduce((s, p) => s + p.y, 0) / recent.length;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  let same = 0;
  for (const p of recent) {
    sxy += (p.x - mx) * (p.y - my);
    sxx += (p.x - mx) ** 2;
    syy += (p.y - my) ** 2;
    if ((p.x > 0 && p.y > 0) || (p.x < 0 && p.y < 0)) same += 1;
  }
  return {
    samples: recent.length,
    corr:
      sxx > 0 && syy > 0
        ? Math.round((sxy / Math.sqrt(sxx * syy)) * 100) / 100
        : null,
    sameDirRate: Math.round((same / recent.length) * 1000) / 10,
  };
}

const intlIndexOut = z.object({
  key: z.string(),
  name: z.string(),
  group: z.enum(["us", "asia"]),
  // True for display-only indices (費城半導體): shown on the card
  // but never counted in any prediction average / signal.
  displayOnly: z.boolean(),
  date: z.string(),
  close: z.number(),
  changePct: z.number(),
  // Session status of the latest bar, judged in the exchange's own
  // timezone: prev_close | intraday | closed_today (see header).
  status: z.enum(["prev_close", "intraday", "closed_today"]),
  corrSamples: z.number(),
  corr: z.number().nullable(),
  sameDirRate: z.number().nullable(),
});

export const usMarketResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  indices: z.array(intlIndexOut),
});

export type UsMarketOut = z.infer<typeof usMarketResponse>;

// ---------------------------------------------------------------------------
// US watchlist stocks — DISPLAY ONLY (added 2026-12-08 at the user's
// direction: add NVDA / GOOGL / QCOM / MSFT / AAPL / AMZN / META /
// TSLA / AMD / AVGO / TSM to the watchlist; BIIB / FTNT added
// 2026-12-09, Phase 0; QQQ — the Invesco Nasdaq-100 ETF — added
// 2026-12-14). Fourteen US-listed names
// shown as a quote-only block on the 觀察名單 page. Source: Yahoo
// Finance chart API (daily bars, 3mo) — the same source as the
// international indices above; prices in USD; session dates and
// status judged in America/New_York (16:00 ET close), reusing the
// intl machinery. These tickers are deliberately NOT part of
// WATCHLIST_STOCKS / ALL_STOCKS: they never enter the mantra ledger,
// the four sim accounts, the focus picker, the factor screener or
// any strategy scope, and nothing about them is stored — fetched
// live and cached 10 minutes in memory, like fetchIntlIndices.
// ---------------------------------------------------------------------------

export const US_WATCH_STOCKS: Array<{ symbol: string; name: string }> = [
  { symbol: "NVDA", name: "NVIDIA 輝達" },
  { symbol: "GOOGL", name: "Alphabet（Google）" },
  { symbol: "QCOM", name: "高通 Qualcomm" },
  { symbol: "MSFT", name: "微軟 Microsoft" },
  { symbol: "AAPL", name: "蘋果 Apple" },
  { symbol: "AMZN", name: "亞馬遜 Amazon" },
  { symbol: "META", name: "Meta" },
  { symbol: "TSLA", name: "特斯拉 Tesla" },
  { symbol: "AMD", name: "超微 AMD" },
  { symbol: "AVGO", name: "博通 Broadcom" },
  { symbol: "TSM", name: "台積電 ADR" },
  { symbol: "BIIB", name: "百健 Biogen" },
  { symbol: "FTNT", name: "飛塔 Fortinet" },
  { symbol: "QQQ", name: "Invesco QQQ" },
];

export type UsYearBar = {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number | null;
};

// ---------------------------------------------------------------------------
// Single bar-store for Yahoo 1-year daily bars (architecture fix
// #3, 2026-12-10). Before this, the same 1y series was fetched
// 3–4 times for the 14 US tickers (watch quotes, signal lights,
// weekly expectations, boards bundle) and 2–3 times for the watchlist
// Taiwan tickers, each fetcher carrying its own copy of the parse
// loop and its own (or no) cache. Now every 1y consumer reads
// through fetchYearBars: one cache + in-flight layer keyed by the
// raw Yahoo ticker + range ("NVDA|1y", "2330.TW|1y" — US and TW
// tickers never collide, so one Map serves both), TTL
// INTL_CACHE_MS like the other market-data caches. A failed fetch
// propagates to the caller (US callers rely on the throw) and is
// never cached; an all-empty result is not cached either, so a
// transient empty reply retries on the next call. The other Yahoo
// chart uses in this file (international indices close-only, the
// 3mo quote series, dividend events, monthly bars, 6mo closes)
// have different payload shapes and deliberately do NOT go
// through yahooChart — what is shared is only the fetchJson call
// for the 1y OHLCV shape below.
// ---------------------------------------------------------------------------

// Bounded LRU for the in-process caches below: they previously had
// TTL checks on read but no capacity limit or eviction, so caches
// keyed by session date / month (focusBarsCache, stockDayCloseCache,
// focusInst/Margin) grew by a fresh entry per symbol per day for as
// long as the Space process lived. cacheGet marks a hit as most
// recently used; cacheSet evicts least-recently-used entries past
// the cap. TTL semantics and read logic are unchanged — expiry is
// still judged by each reader, and an expired entry that a reader
// keeps as a failure fallback (ETF NAV/scale) survives until it is
// evicted by capacity, exactly as before within the cap.
export function cacheGet<K, V>(cache: Map<K, V>, key: K): V | undefined {
  const value = cache.get(key);
  if (value !== undefined) {
    cache.delete(key);
    cache.set(key, value);
  }
  return value;
}

export function cacheSet<K, V>(
  cache: Map<K, V>,
  key: K,
  value: V,
  maxEntries: number,
): void {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > maxEntries) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

// Single-slot TTL cache shared by the scan/signal-light builders
// (signalLights / twSignalLights / patternScan / srVolScan) and by
// preview/weekly's asOf-keyed slots (which fold the asOf into the
// key, `${asOf}|${paramsKey}`), each of which used to hand-roll the
// same { at, key?, value } | null slot with its own key/TTL check.
// Semantics are exactly the old slots': one entry only (a set
// overwrites, never a per-key map), a hit needs the same key
// (keyless slots match any read) and Date.now() - at < ttlMs, a
// miss or an expired entry is left in place (so a key that flips
// back within the TTL hits again), and writers still decide
// whether a round is cacheable at all before calling set (e.g.
// preview/weekly never write when the history is too short — that
// guard stays at the call site). clear() is the old `cache = null`
// manual invalidation (cron writers, backfill, rule-adoption
// decision); invalidate(key) clears only when the stored entry
// carries that key. Known inherent gap of the asOf-keyed slots,
// unchanged: if the history content for the same asOf is revised,
// the old value still hits until the TTL expires.
export class TtlSlotCache<V> {
  private entry: { at: number; key: string | null; value: V } | null = null;

  constructor(private readonly ttlMs: number) {}

  get(key?: string): V | undefined {
    const entry = this.entry;
    if (
      entry &&
      (key === undefined || entry.key === key) &&
      Date.now() - entry.at < this.ttlMs
    ) {
      return entry.value;
    }
    return undefined;
  }

  set(value: V, key?: string): void {
    this.entry = { at: Date.now(), key: key ?? null, value };
  }

  clear(): void {
    this.entry = null;
  }

  invalidate(key?: string): void {
    if (key === undefined || this.entry?.key === key) this.entry = null;
  }
}

// Per-key TTL map cache (the yearBars bar-store): a Map<key, { at,
// value }> with the same bounded-LRU discipline cacheGet/cacheSet
// gave the hand-rolled Map. Semantics are exactly the old Map's:
// get() marks the entry most-recently-used (even when expired,
// as cacheGet did before the reader judged freshness) and returns
// the value only while Date.now() - at < ttlMs; an expired entry
// is left in place, never deleted on read. getEntry() is the raw
// bypass read (usWeeklyData's snapshot-asOf comparison): it
// returns the stored { at, value } entry with NO TTL check and NO
// LRU touch, so a stale entry can still be read for comparison,
// exactly as the old direct Map.get did. set() overwrites and
// evicts least-recently-used entries past maxEntries; writers
// still decide cacheability (yearBars writes only non-empty bars,
// a failed fetch is never cached and still throws). clear() drops
// the whole Map; invalidate(key) deletes just that key.
class TtlMapCache<V> {
  private entries = new Map<string, { at: number; value: V }>();

  constructor(
    private readonly ttlMs: number,
    private readonly maxEntries: number,
  ) {}

  get(key: string): V | undefined {
    const entry = this.entries.get(key);
    if (entry !== undefined) {
      this.entries.delete(key);
      this.entries.set(key, entry);
      if (Date.now() - entry.at < this.ttlMs) return entry.value;
    }
    return undefined;
  }

  getEntry(key: string): { at: number; value: V } | undefined {
    return this.entries.get(key);
  }

  set(key: string, value: V): void {
    this.entries.delete(key);
    this.entries.set(key, { at: Date.now(), value });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  clear(): void {
    this.entries.clear();
  }

  invalidate(key: string): void {
    this.entries.delete(key);
  }
}

// --- Yahoo daily bars入庫 (2026-12-23) ----------------------------------
// US tickers, indices, TWD=X and Taiwan fallback tickers share one
// durable store (yahoo_daily_bars + coverage in download_cache).
// A read serves stored bars; downloads happen only for the missing
// head segment (requested window starts before stored coverage) or
// the new tail (coverage check due every INTL_CACHE_MS, overlapping
// the last stored bar so a provisional intraday bar finalizes).
// Stored final bars are never re-downloaded. adjClose is stored as
// served; when a tail fetch reveals a dividend event newer than
// any previously stored, Yahoo has restated adjClose history, so
// the stored span is refetched once to restate it.

export type YahooStoredBar = UsYearBar & { adjClose: number | null };
export type YahooDailyCoverage = {
  from: string;
  to: string;
  lastDividendExDate: string | null;
};

export function normalizeYahooTicker(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export async function fetchYahooDailySegment(
  normTicker: string,
  tz: string,
  fromIso: string,
  toIso: string,
  withEvents: boolean,
): Promise<{
  bars: YahooStoredBar[];
  dividends: Array<{ date: string; amount: number }>;
}> {
  const period1 = Math.floor(Date.parse(`${fromIso}T00:00:00Z`) / 1000) - 86400;
  const period2 =
    Math.floor(Date.parse(`${toIso}T00:00:00Z`) / 1000) + 2 * 86400;
  const payload = (await fetchJson(
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(normTicker)}?period1=${period1}&period2=${period2}&interval=1d${withEvents ? "&events=div,split" : ""}`,
    25000,
  )) as {
    chart?: {
      result?: Array<{
        timestamp?: number[];
        indicators?: {
          quote?: Array<{
            open?: Array<number | null>;
            high?: Array<number | null>;
            low?: Array<number | null>;
            close?: Array<number | null>;
            volume?: Array<number | null>;
          }>;
          adjclose?: Array<{ adjclose?: Array<number | null> }>;
        };
        events?: {
          dividends?: Record<string, { amount?: number; date?: number }>;
        };
      }>;
    };
  };
  const result = payload.chart?.result?.[0];
  const stamps = result?.timestamp ?? [];
  const quote = result?.indicators?.quote?.[0];
  const adjs = result?.indicators?.adjclose?.[0]?.adjclose ?? [];
  const byDate = new Map<string, YahooStoredBar>();
  for (let i = 0; i < stamps.length; i++) {
    const ts = stamps[i];
    const close = quote?.close?.[i];
    if (ts == null || close == null || !Number.isFinite(close)) continue;
    const date = tzDateIso(ts, tz);
    const open = quote?.open?.[i];
    const high = quote?.high?.[i];
    const low = quote?.low?.[i];
    // Same rule as parseYahooChartBars: a bar missing any OHLC leg
    // is skipped, never completed by copying the close.
    if (
      open == null || !Number.isFinite(open) ||
      high == null || !Number.isFinite(high) ||
      low == null || !Number.isFinite(low)
    ) {
      continue;
    }
    const volume = quote?.volume?.[i];
    const adj = adjs[i];
    byDate.set(date, {
      date,
      open,
      high,
      low,
      close,
      volume: volume != null && Number.isFinite(volume) ? volume : null,
      adjClose: adj != null && Number.isFinite(adj) ? adj : null,
    });
  }
  const dividends = Object.values(result?.events?.dividends ?? {})
    .filter(
      (d): d is { amount: number; date: number } =>
        d.amount != null && d.amount > 0 && d.date != null,
    )
    .map((d) => ({ date: tzDateIso(d.date, tz), amount: d.amount }))
    .sort((a, b) => a.date.localeCompare(b.date));
  return {
    bars: [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)),
    dividends,
  };
}

export async function storeYahooDailyBars(
  normTicker: string,
  tz: string,
  bars: YahooStoredBar[],
  dividends: Array<{ date: string; amount: number }>,
): Promise<void> {
  const today = tzNowParts(tz).date;
  const now = new Date();
  await upsertChunked(
    schema.yahooDailyBars,
    bars.map((b) => ({
      ticker: normTicker,
      date: b.date,
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
      adjClose: b.adjClose,
      volume: b.volume,
      final: b.date < today ? 1 : 0,
      fetchedAt: now,
    })),
    [schema.yahooDailyBars.ticker, schema.yahooDailyBars.date],
    ["open", "high", "low", "close", "adjClose", "volume", "final", "fetchedAt"],
  );
  if (dividends.length > 0) {
    await upsertChunked(
      schema.yahooDividendEvents,
      dividends.map((d) => ({
        ticker: normTicker,
        exDate: d.date,
        amount: d.amount,
        fetchedAt: now,
      })),
      [schema.yahooDividendEvents.ticker, schema.yahooDividendEvents.exDate],
      ["amount", "fetchedAt"],
    );
  }
}

export async function loadStoredYahooDailyBars(
  normTicker: string,
  fromIso: string,
): Promise<YahooStoredBar[]> {
  const ctx = storeCtx();
  if (!ctx) return [];
  try {
    const db = ctx.db<typeof schema>();
    const rows = await db
      .select()
      .from(schema.yahooDailyBars)
      .where(
        and(
          eq(schema.yahooDailyBars.ticker, normTicker),
          gte(schema.yahooDailyBars.date, fromIso),
        ),
      )
      .orderBy(asc(schema.yahooDailyBars.date));
    return rows.map((r) => ({
      date: r.date,
      open: r.open ?? r.close,
      high: r.high ?? r.close,
      low: r.low ?? r.close,
      close: r.close,
      volume: r.volume,
      adjClose: r.adjClose,
    }));
  } catch {
    return [];
  }
}

export async function loadStoredYahooDividends(
  normTicker: string,
): Promise<Array<{ date: string; amount: number }>> {
  const ctx = storeCtx();
  if (!ctx) return [];
  try {
    const db = ctx.db<typeof schema>();
    const rows = await db
      .select()
      .from(schema.yahooDividendEvents)
      .where(eq(schema.yahooDividendEvents.ticker, normTicker))
      .orderBy(asc(schema.yahooDividendEvents.exDate));
    return rows.map((r) => ({ date: r.exDate, amount: r.amount }));
  } catch {
    return [];
  }
}

export const yearBarsCache = new TtlMapCache<UsYearBar[]>(INTL_CACHE_MS, 300);
export const yearBarsInflight = new Map<string, Promise<UsYearBar[]>>();

// ---------------------------------------------------------------------------
// Long-history bars for the 3-year diagnostic replay (added
// 2026-12-13): the same sources as the 1-year replay, only a longer
// window — Yahoo Finance daily bars via period1/period2 (US tickers
// and TPEx names) and TWSE STOCK_DAY monthly reports (listed
// names, fetchTwLongBars below). The fetch starts
// REPLAY_WARMUP_DAYS before the 3-calendar-year signal window so
// the engine's 60-bar minimum and its recursive indicators (RSI /
// MACD / KD, seeded at the series start) are warmed up before the
// first signal day; warmup bars feed indicators only and never
// count as signal days (computeSignalReplay trims to the window).
// Cached in the same bar-store maps under a "|3y" key, same TTL.
// ---------------------------------------------------------------------------

export const REPLAY_DIAGNOSTIC_YEARS = 3;
export const REPLAY_WARMUP_DAYS = 120;

// ---------------------------------------------------------------------------
// Signal lights （燈號引擎 Phase 1, added 2026-12-09) — the
// market-agnostic computeSignalLight (engine.ts) applied to the 14
// US watchlist tickers only. Lights are computed from COMPLETED US
// sessions: a bar dated today (America/New_York) counts only once
// the 16:00 ET close has passed; before that it is an intraday bar
// and is dropped, so the light always rests on the last completed
// close. Freshness guard (the same discipline as the sim
// checkpoint's trading-day check): when the newest completed bar is
// more than 6 calendar days behind the New York date — a broken or
// stale feed, not a holiday stretch — the stock reports 資料不足
// instead of lighting a lamp on old data. Computed lights are
// stored in signal_lights (one row per stock per session) by both
// getSignalLights (when it computes a session with no stored row)
// and updateSignalLights (the daily ~05:45 Taipei cron).
// ---------------------------------------------------------------------------

export const SIGNAL_MARKET = "US";

// ---------------------------------------------------------------------------
// Signal rule version state (added 2026-12-13, v2 candidates):
// each market's daily lights run v1 until evaluateSignalLightV2Adoption
// records a decision in signal_rule_state — v2 (one of the three
// pre-declared structure candidates in engine.ts) only when the
// in-sample-selected candidate beat v1 out-of-sample in BOTH the
// 1-year and 3-year replays, effective from the session after the
// decision so stored v1 history is never rewritten and v1/v2 rows
// never mix. No decision row = v1. A recorded v1 decision is final
// for this evaluation: later manual replays do not silently flip
// the daily writer.
// ---------------------------------------------------------------------------

export type SignalRuleState = {
  market: "US" | "TW";
  decided: boolean;
  /** The recorded decision's version (v2 may still be pending). */
  ruleVersion: "v1" | "v2";
  candidateKey: SignalRuleCandidateKey | null;
  effectiveFrom: string | null;
  decidedAt: string | null;
  /** Rule in force for a session dated today (market timezone). */
  activeRule: SignalRuleKey;
  /** v2 decided but its effective date has not arrived yet. */
  pending: boolean;
  evidence: Record<string, unknown> | null;
  /** Non-null only when the state query itself failed — distinct
   *  from "no decision row" (decided=false, loadError=null). On a
   *  load error the rule in force is UNKNOWN: readers may show the
   *  v1 fallback labelled as such, but writers must not store
   *  lights computed under it (an adopted v2 would silently flip
   *  back to v1 for that session, permanently). */
  loadError: string | null;
};

export function signalRuleLabel(rule: SignalRuleKey): string {
  const candidate = signalRuleCandidate(rule);
  return candidate ? `規則 v2・${candidate.label}` : "規則 v1";
}

export function signalMarketToday(market: "US" | "TW"): string {
  return market === "TW"
    ? taipeiNowParts().today
    : tzNowParts("America/New_York").date;
}

/** The rule a session date falls under for one market's decision:
 *  v2 only on/after its effective date, v1 before it (backfill of
 *  a pre-adoption gap stays v1 — history is not restated). */
export function signalRuleForDate(
  state: SignalRuleState,
  date: string | null,
): SignalRuleKey {
  if (
    state.ruleVersion === "v2" &&
    state.candidateKey &&
    state.effectiveFrom &&
    date != null &&
    date >= state.effectiveFrom
  ) {
    return state.candidateKey;
  }
  return "v1";
}

export async function loadSignalRuleState(
  ctx: Ctx,
  market: "US" | "TW",
): Promise<SignalRuleState> {
  const fallback: SignalRuleState = {
    market,
    decided: false,
    ruleVersion: "v1",
    candidateKey: null,
    effectiveFrom: null,
    decidedAt: null,
    activeRule: "v1",
    pending: false,
    evidence: null,
    loadError: null,
  };
  try {
    const db = ctx.db<typeof schema>();
    const rows = await db
      .select()
      .from(schema.signalRuleState)
      .where(eq(schema.signalRuleState.market, market))
      .limit(1);
    const row = rows[0];
    if (!row) return fallback;
    let evidence: Record<string, unknown> | null = null;
    try {
      const parsed = JSON.parse(row.evidenceJson) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        evidence = parsed as Record<string, unknown>;
      }
    } catch {
      evidence = null;
    }
    const state: SignalRuleState = {
      ...fallback,
      decided: true,
      ruleVersion: row.ruleVersion,
      candidateKey: row.candidateKey,
      effectiveFrom: row.effectiveFrom,
      decidedAt: row.decidedAt.toISOString(),
      evidence,
    };
    state.activeRule = signalRuleForDate(state, signalMarketToday(market));
    state.pending =
      state.ruleVersion === "v2" && state.activeRule === "v1";
    return state;
  } catch (err) {
    // Query failure is NOT "no decision": surface it so callers can
    // tell the two apart instead of silently running v1.
    const message = err instanceof Error ? err.message : String(err);
    console.error(
      `loadSignalRuleState(${market}) failed: ${message}`,
    );
    return { ...fallback, loadError: message };
  }
}

export const signalRuleStateOut = z.object({
  market: z.enum(["US", "TW"]),
  decided: z.boolean(),
  ruleVersion: z.enum(["v1", "v2"]),
  candidateKey: z.enum(["v2a", "v2b", "v2c"]).nullable(),
  effectiveFrom: z.string().nullable(),
  decidedAt: z.string().nullable(),
  activeRule: z.enum(["v1", "v2a", "v2b", "v2c"]),
  activeLabel: z.string(),
  pending: z.boolean(),
  // Non-null when the rule-state query failed (rule unknown,
  // v1 shown as fallback only); null for a recorded decision
  // and for "no decision yet" alike.
  loadError: z.string().nullable(),
});

export function signalRuleStateOutOf(state: SignalRuleState) {
  return {
    market: state.market,
    decided: state.decided,
    ruleVersion: state.ruleVersion,
    candidateKey: state.candidateKey,
    effectiveFrom: state.effectiveFrom,
    decidedAt: state.decidedAt,
    activeRule: state.activeRule,
    activeLabel: signalRuleLabel(state.activeRule),
    pending: state.pending,
    loadError: state.loadError,
  };
}

export type SignalLightStockResult = {
  symbol: string;
  result: SignalLightResult;
  stale: boolean;
};

/** Trim intraday bars and judge staleness for one ticker's bars. */
export function completedUsBars(bars: UsYearBar[]): {
  bars: UsYearBar[];
  stale: boolean;
} {
  const now = tzNowParts("America/New_York");
  let usable = bars;
  const last = bars[bars.length - 1];
  if (last && last.date === now.date && now.minutes < 16 * 60) {
    usable = bars.slice(0, -1);
  }
  const lastUsable = usable[usable.length - 1];
  if (!lastUsable) return { bars: usable, stale: true };
  const ageDays =
    (new Date(`${now.date}T00:00:00Z`).getTime() -
      new Date(`${lastUsable.date}T00:00:00Z`).getTime()) /
    86_400_000;
  return { bars: usable, stale: ageDays > 6 };
}

/** One ticker's year of daily bars, by symbol — the fetch half of
 *  the per-stock scans below (fetchUsYearBars, or fetchTwYearBars
 *  with ctx bound by the caller). */
export type FetchYearBars = (symbol: string) => Promise<UsYearBar[]>;

/** Trim intraday bars and judge staleness — completedUsBars /
 *  completedTwBars, one per market's session clock. */
export type CompletedBars = (bars: UsYearBar[]) => {
  bars: UsYearBar[];
  stale: boolean;
};

/** Fetch one ticker's bars, [] on failure: a dead feed for one
 *  stock reads as "no bars" (stale / insufficient downstream),
 *  never as a rejected pool. Shared by the signal lights, the
 *  simple scans and the gap backfill — the only piece of the
 *  backfill that joins them; its date truncation, missing-pool
 *  filter and writes stay its own. */
export async function fetchBarsOrEmpty(
  fetchBars: FetchYearBars,
  symbol: string,
): Promise<UsYearBar[]> {
  try {
    return await fetchBars(symbol);
  } catch {
    return [];
  }
}

/** The 資料不足 light for a stock whose bars are stale/missing or
 *  whose computation failed, stamped with the rule in force for
 *  its basis date. */
function insufficientLightResult(
  rule: SignalRuleKey,
  basisDate: string | null,
  barsUsed: number,
): SignalLightResult {
  return {
    light: "insufficient",
    ruleVersion: rule === "v1" ? "v1" : "v2",
    candidateKey: rule === "v1" ? null : rule,
    date: basisDate,
    barsUsed,
    indicators: null,
    groups: [],
  };
}

/** Per-stock signal lights for one market's pool — the shared
 *  skeleton of computeUsSignalLights / computeTwSignalLights,
 *  which differ only in pool, bar fetch and completed-session
 *  guard. Failure semantics are the lights' own and deliberate:
 *  a fetch failure, a stale feed and even a computeSignalLight
 *  throw all degrade that one stock to 資料不足 — one stock's
 *  malformed bars must not sink the whole pool's lights
 *  (Promise.all would reject and the read path would return no
 *  stocks at all). The simple scans do NOT share this: their
 *  engine throw still rejects the whole batch (computeSimpleScan). */
export async function computeSignalLightsFor(
  ruleState: SignalRuleState,
  pool: ReadonlyArray<{ symbol: string }>,
  fetchBars: FetchYearBars,
  completed: CompletedBars,
): Promise<SignalLightStockResult[]> {
  return Promise.all(
    pool.map(async (s) => {
      const bars = await fetchBarsOrEmpty(fetchBars, s.symbol);
      const { bars: usable, stale } = completed(bars);
      const basisDate = usable[usable.length - 1]?.date ?? null;
      const rule = signalRuleForDate(ruleState, basisDate);
      if (stale || usable.length === 0) {
        return {
          symbol: s.symbol,
          stale: true,
          result: insufficientLightResult(rule, basisDate, usable.length),
        };
      }
      try {
        return {
          symbol: s.symbol,
          stale: false,
          result: computeSignalLight(barsFromRows(usable), rule),
        };
      } catch {
        return {
          symbol: s.symbol,
          stale: true,
          result: insufficientLightResult(rule, basisDate, usable.length),
        };
      }
    }),
  );
}

const signalConditionOut = z.object({
  key: z.string(),
  label: z.string(),
  passed: z.boolean(),
  detail: z.string(),
});

const signalGroupOut = z.object({
  light: z.enum(["buy", "watch", "avoid", "bottom_watch"]),
  label: z.string(),
  rule: z.string(),
  matched: z.boolean(),
  conditions: z.array(signalConditionOut),
});

const signalIndicatorsOut = z.object({
  close: z.number(),
  ma20: z.number(),
  ma60: z.number(),
  ma20Slope5: z.number(),
  rsi: z.number(),
  dif: z.number(),
  dea: z.number(),
  hist: z.number(),
  pctB: z.number(),
  k: z.number(),
  d: z.number(),
  ret20: z.number(),
  dd60: z.number(),
  // Nullable: lights served from a stored signal_lights snapshot
  // written before these three fields existed carry null here —
  // the stored snapshot is shown as stored, never backfilled with
  // invented numbers (2026-12-13 燈號出不來修復）.
  ret5: z.number().nullable(),
  prior20LowClose: z.number().nullable(),
  isNew20Low: z.boolean().nullable(),
  trendUp: z.boolean(),
  trendDown: z.boolean(),
  macdBull: z.boolean(),
  macdBear: z.boolean(),
});

const signalLightStockOut = z.object({
  symbol: z.string(),
  // Basis session date (America/New_York), null when no usable bar.
  date: z.string().nullable(),
  light: z.enum(["buy", "watch", "avoid", "bottom_watch", "insufficient"]),
  // Rule version this stock's light was computed under.
  ruleVersion: z.enum(["v1", "v2"]),
  candidateKey: z.enum(["v2a", "v2b", "v2c"]).nullable(),
  barsUsed: z.number(),
  indicators: signalIndicatorsOut.nullable(),
  groups: z.array(signalGroupOut),
});

export const signalLightsResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  // The freshest basis date across the 14 tickers (YYYY-MM-DD, ET).
  asOf: z.string().nullable(),
  // This market's v2 adoption decision / rule in force.
  ruleState: signalRuleStateOut,
  stocks: z.array(signalLightStockOut),
});

export type SignalLightsOut = z.infer<typeof signalLightsResponse>;

export function roundSignal(value: SignalLightResult): SignalLightResult {
  const r2 = (v: number) => Math.round(v * 100) / 100;
  if (!value.indicators) return value;
  const ind = value.indicators;
  return {
    ...value,
    indicators: {
      close: r2(ind.close),
      ma20: r2(ind.ma20),
      ma60: r2(ind.ma60),
      ma20Slope5: r2(ind.ma20Slope5),
      rsi: r2(ind.rsi),
      dif: r2(ind.dif),
      dea: r2(ind.dea),
      hist: r2(ind.hist),
      pctB: Math.round(ind.pctB * 1000) / 1000,
      k: r2(ind.k),
      d: r2(ind.d),
      ret20: r2(ind.ret20),
      dd60: r2(ind.dd60),
      ret5: r2(ind.ret5),
      prior20LowClose: r2(ind.prior20LowClose),
      isNew20Low: ind.isNew20Low,
      trendUp: ind.trendUp,
      trendDown: ind.trendDown,
      macdBull: ind.macdBull,
      macdBear: ind.macdBear,
    },
  };
}

/** Persist one computed light when its (date, market, symbol) row
 *  does not exist yet; returns true when a row was inserted. Never
 *  overwrites: a session's light, once computed from its completed
 *  close, does not change that day. The market is part of the key:
 *  US and TW rows live in the same table but never mix. */
export async function storeSignalLightIfMissing(
  ctx: Ctx,
  market: string,
  symbol: string,
  result: SignalLightResult,
): Promise<boolean> {
  if (!result.date || result.light === "insufficient") return false;
  const db = ctx.db<typeof schema>();
  // The (date, market, symbol) unique index is the guard: insert
  // with onConflictDoNothing and let the RETURNING set say whether
  // this call actually wrote the row — no pre-select, no swallowed
  // constraint error.
  const inserted = await db
    .insert(schema.signalLights)
    .values({
      date: result.date,
      market,
      symbol,
      light: result.light,
      ruleVersion: result.ruleVersion,
      candidateKey: result.candidateKey,
      snapshot: JSON.stringify({
        indicators: result.indicators,
        groups: result.groups,
        barsUsed: result.barsUsed,
        ruleVersion: result.ruleVersion,
        candidateKey: result.candidateKey,
      }),
    })
    .onConflictDoNothing()
    .returning({ id: schema.signalLights.id });
  return inserted.length > 0;
}

/** Latest stored light per symbol for one market, rebuilt into
 *  the response shape from the signal_lights snapshot (added
 *  2026-12-13, 燈號資料出不來修復）: the read path used to depend
 *  entirely on a live daily-bar fetch, so a slow/failed STOCK_DAY
 *  or Yahoo round left every 燈號 cell blank even though the
 *  daily writers had already stored that session's lights. Now a
 *  stock whose live computation is stale/insufficient (or whose
 *  live basis date lags the stored one) falls back to its latest
 *  stored row — same light, same snapshot, basis date shown as
 *  stored. Rows older than the market's freshness bound (the
 *  same bound the live path uses) are not served: an old lamp is
 *  never lit as if current. Snapshot fields added after a row
 *  was stored read back as null, never invented. */
export async function loadLatestStoredSignalStocks(
  ctx: Ctx,
  market: string,
  maxAgeDays: number,
  tz: "America/New_York" | "Asia/Taipei",
): Promise<Map<string, SignalLightsOut["stocks"][number]>> {
  const out = new Map<string, SignalLightsOut["stocks"][number]>();
  try {
    const db = ctx.db<typeof schema>();
    const rows = await db
      .select()
      .from(schema.signalLights)
      .where(eq(schema.signalLights.market, market))
      .orderBy(desc(schema.signalLights.date));
    const today = tzNowParts(tz).date;
    const num = (v: unknown): number | null =>
      typeof v === "number" && Number.isFinite(v) ? v : null;
    for (const row of rows) {
      if (out.has(row.symbol)) continue;
      const ageDays =
        (new Date(`${today}T00:00:00Z`).getTime() -
          new Date(`${row.date}T00:00:00Z`).getTime()) /
        86_400_000;
      if (ageDays > maxAgeDays || row.light === "insufficient") continue;
      let snap: {
        indicators?: Record<string, unknown> | null;
        groups?: unknown;
        barsUsed?: unknown;
      } = {};
      try {
        snap = JSON.parse(row.snapshot) as typeof snap;
      } catch {
        snap = {};
      }
      const raw = snap.indicators ?? null;
      const required = raw
        ? ([
            "close",
            "ma20",
            "ma60",
            "ma20Slope5",
            "rsi",
            "dif",
            "dea",
            "hist",
            "pctB",
            "k",
            "d",
            "ret20",
            "dd60",
          ] as const)
        : [];
      const indicators =
        raw && required.every((k) => num(raw[k]) != null)
          ? {
              close: num(raw.close) ?? 0,
              ma20: num(raw.ma20) ?? 0,
              ma60: num(raw.ma60) ?? 0,
              ma20Slope5: num(raw.ma20Slope5) ?? 0,
              rsi: num(raw.rsi) ?? 0,
              dif: num(raw.dif) ?? 0,
              dea: num(raw.dea) ?? 0,
              hist: num(raw.hist) ?? 0,
              pctB: num(raw.pctB) ?? 0,
              k: num(raw.k) ?? 0,
              d: num(raw.d) ?? 0,
              ret20: num(raw.ret20) ?? 0,
              dd60: num(raw.dd60) ?? 0,
              ret5: num(raw.ret5),
              prior20LowClose: num(raw.prior20LowClose),
              isNew20Low:
                typeof raw.isNew20Low === "boolean" ? raw.isNew20Low : null,
              trendUp: raw.trendUp === true,
              trendDown: raw.trendDown === true,
              macdBull: raw.macdBull === true,
              macdBear: raw.macdBear === true,
            }
          : null;
      const groups = Array.isArray(snap.groups)
        ? (snap.groups as SignalLightsOut["stocks"][number]["groups"]).filter(
            (g) =>
              g != null &&
              typeof g === "object" &&
              typeof g.label === "string" &&
              Array.isArray(g.conditions),
          )
        : [];
      out.set(row.symbol, {
        symbol: row.symbol,
        date: row.date,
        light: row.light,
        ruleVersion: row.ruleVersion,
        candidateKey: row.candidateKey,
        barsUsed: num(snap.barsUsed) ?? 0,
        indicators,
        groups,
      });
    }
  } catch {
    // Stored fallback is best-effort; the live result stands alone.
  }
  return out;
}

export async function assembleSignalStocks(
  ctx: Ctx,
  market: string,
  computed: SignalLightStockResult[],
  maxAgeDays: number,
  tz: "America/New_York" | "Asia/Taipei",
  // False when the rule state failed to load: display the live
  // computation but never store it under an unknown rule.
  storeComputed = true,
): Promise<{
  stocks: SignalLightsOut["stocks"];
  asOf: string | null;
  fallbackCount: number;
}> {
  const stored = await loadLatestStoredSignalStocks(
    ctx,
    market,
    maxAgeDays,
    tz,
  );
  const stocks: SignalLightsOut["stocks"] = [];
  let asOf: string | null = null;
  let fallbackCount = 0;
  for (const entry of computed) {
    const rounded = roundSignal(entry.result);
    if (!entry.stale && storeComputed) {
      try {
        await storeSignalLightIfMissing(ctx, market, entry.symbol, rounded);
      } catch {
        // History is best-effort on the read path; the cron action
        // is the durable writer and reports its own failures.
      }
    }
    const live: SignalLightsOut["stocks"][number] = {
      symbol: entry.symbol,
      date: entry.stale ? null : rounded.date,
      light: entry.stale ? "insufficient" : rounded.light,
      ruleVersion: rounded.ruleVersion,
      candidateKey: rounded.candidateKey,
      barsUsed: rounded.barsUsed,
      indicators: entry.stale ? null : rounded.indicators,
      groups: entry.stale ? [] : rounded.groups,
    };
    const fallback = stored.get(entry.symbol);
    const useFallback =
      fallback != null &&
      (live.light === "insufficient" ||
        (fallback.date != null &&
          live.date != null &&
          fallback.date > live.date));
    const chosen = useFallback && fallback ? fallback : live;
    if (useFallback) fallbackCount += 1;
    if (chosen.date && (asOf == null || chosen.date > asOf)) {
      asOf = chosen.date;
    }
    stocks.push(chosen);
  }
  return { stocks, asOf, fallbackCount };
}

export const signalLightsCache = new TtlSlotCache<SignalLightsOut>(INTL_CACHE_MS);

// ---------------------------------------------------------------------------
// Taiwan signal lights （燈號引擎 Phase 3, added 2026-12-10) — the
// SAME market-agnostic computeSignalLight engine and the SAME
// read-only SIGNAL_LIGHT_THRESHOLDS as the US lights, applied to
// the Taiwan watchlist (WATCHLIST_STOCKS) only — the
// selection pool is the watchlist, nothing outside it. Bars come
// from fetchTwYearBars — TWSE STOCK_DAY official daily OHLCV for
// listed names since the 2026-12-12 TWSE-first policy, Yahoo
// .TWO only for TPEx names (the bond ETFs + 7805; no public
// per-stock OHLC source, and TPEx post-close reports may block
// cloud hosts) or a TWSE outage. Lights rest
// on COMPLETED Taiwan sessions only: a bar dated today
// (Asia/Taipei) counts only once the 13:30 close has passed.
// Freshness guard, same discipline as Phase 1: the newest
// completed bar may lag the Taipei date by at most 14 calendar
// days — Taiwan's longest regular closure (the Lunar New Year
// break) runs about 11 days, so 14 still separates a holiday
// stretch from a broken feed; anything older, or a failed fetch,
// reports 資料不足 and never lights a lamp on old data. Rows are
// stored in signal_lights with market "TW", kept apart from the
// US rows by the (date, market, symbol) key, and never overwritten
// once stored. The daily writer is updateTwSignalLights on the
// 14:05 Asia/Taipei run (after the Taiwan close).
// ---------------------------------------------------------------------------

export const TW_SIGNAL_MARKET = "TW";

/** The selection pool: exactly the watchlist. */
export const TW_SIGNAL_STOCKS: Array<{ symbol: string; name: string }> =
  WATCHLIST_STOCKS.map((s) => ({ symbol: s.symbol, name: s.name }));

/** symbol → the Yahoo suffix (.TW / .TWO) that resolved for it,
 *  remembered for the life of the process. Before this cache the
 *  three TPEx bond ETFs paid a wasted .TW probe on every single
 *  fetch; now the probe happens once and every Taiwan Yahoo
 *  consumer (fetchYahooTwBars / fetchYahooTwMinutes) shares the
 *  verdict. */
export const TW_SUFFIX_CACHE = new Map<string, ".TW" | ".TWO">();

/** Suffix probe order for one Taiwan symbol: the remembered suffix
 *  first when known; otherwise OTC_SYMBOLS only decides which
 *  suffix is TRIED first (TPEx names .TWO, TWSE names .TW) — it
 *  never decides the result, the first suffix that returns a
 *  series wins. */
export function twSuffixOrder(symbol: string): Array<".TW" | ".TWO"> {
  const known = TW_SUFFIX_CACHE.get(symbol);
  if (known) return [known, known === ".TW" ? ".TWO" : ".TW"];
  return OTC_SYMBOLS.has(symbol) ? [".TWO", ".TW"] : [".TW", ".TWO"];
}
