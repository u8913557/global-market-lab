// services/intl-bars — 國際指數定義、時區 helper、TTL 快取與
// Yahoo 日線入庫/fetchYearBars（P2 自 shared-snapshot 拆出）。
// 原 shared-snapshot 樞紐同時裝國際資料層與共用市場快照/
// 預測預覽；拆分後相依單向：shared-snapshot → intl-bars。
import * as schema from "../schema";
import { and, asc, eq, gte } from "drizzle-orm";
import { dlGet, dlIsFresh, dlParse, dlPut, fetchJson, upsertChunked } from "../shared-market-runtime";
import { isoAddDays } from "../shared-etf-history";
import { storeCtx } from "../action-context";
import { INTL_CACHE_MS } from "../shared-international";

// ---------------------------------------------------------------------------
// International indices — US majors (S&P 500 / Nasdaq Composite /
// Dow Jones) as the overnight signal, plus KOSPI and Nikkei 225,
// which open before the TAIEX (08:00 Taipei) and serve as a same-day
// early reference. Index-level only (no single stocks), per the
// user's scope. Source: Yahoo Finance chart API (daily bars, 1y) —
// tested live 2026-11-30 (^GSPC returned 251 sessions through
// 2026-11-27). Session dates are derived in each exchange's own
// timezone. Used three ways, all disclosed on the page:
//   1. Reference: the Today page's 國際指數 card + the daily
//      report's market overview show each index's latest session.
//      The card also shows the Philadelphia Semiconductor Index
//      (費城半導體, ^SOX, added 2026-12-02 at the user's request,
//      Yahoo chart API tested live the same day) and the VIX
//      volatility index (^VIX, added 2026-12-16 at the user's
//      request, Yahoo chart API tested live the same day: latest
//      close 25.4; Cboe session judged in America/Chicago, 15:15 CT
//      close) — DISPLAY ONLY:
//      its def carries displayOnly, and every prediction / report
//      consumer below filters displayOnly indices out, so the US
//      averages stay the mean of the same three majors as before.
//   2. Prediction: computePredictionPreview adds two signals —
//      美股隔夜 (mean of the 3 US indices' latest change, +2 pp per
//      +1%, cap ±5) and 日韓早盤 (mean of KOSPI/Nikkei latest
//      change, +1.5 pp per +1%, cap ±4; at the 07:30 final lock the
//      "latest" Asia session is the previous day's close, at the
//      21:30 preliminary it is that day's close).
//   3. Correlation: each index's session change vs the TAIEX change
//      it precedes (US -> next TAIEX session; KOSPI/Nikkei -> the
//      same-date TAIEX session), Pearson r + same-direction share
//      over the available paired history (up to ~120 pairs).
// The LSTM lock prompt also receives the five prediction indices'
// latest changes as context (display-only 費城半導體 excluded).
// Nothing is stored; figures are computed live
// and cached 10 minutes in memory.
// Each index's latest bar also carries a session status for the
// card: prev_close (上一交易日收盤 — the latest bar predates today
// in the exchange's own timezone), intraday (盤中暫值 — the bar IS
// today's session and that market is still trading), or
// closed_today (當日收盤 — today's session, past the close). The
// status is display-only: prediction locks keep reading the latest
// bar exactly as before.
// ---------------------------------------------------------------------------

export type IntlIndexDef = {
  key: string;
  yahoo: string;
  name: string;
  tz: string;
  group: "us" | "asia";
  // Regular-session close, minutes after midnight in tz.
  closeMin: number;
  // Display-only indices (費城半導體 / VIX 恐慌指數) are fetched and shown on the
  // 國際指數 card (with their TAIEX correlation, like the others)
  // but are excluded from every prediction input and from the
  // daily report's stored snapshot: intlGroupLatest /
  // intlGroupMeanBefore filter them out, and the LSTM context and
  // buildDailyReport skip them explicitly.
  displayOnly?: boolean;
};


const INTL_INDICES: IntlIndexDef[] = [
  { key: "spx", yahoo: "%5EGSPC", name: "S&P 500", tz: "America/New_York", group: "us", closeMin: 16 * 60 },
  { key: "ixic", yahoo: "%5EIXIC", name: "那斯達克綜合", tz: "America/New_York", group: "us", closeMin: 16 * 60 },
  { key: "dji", yahoo: "%5EDJI", name: "道瓊工業", tz: "America/New_York", group: "us", closeMin: 16 * 60 },
  { key: "sox", yahoo: "%5ESOX", name: "費城半導體", tz: "America/New_York", group: "us", closeMin: 16 * 60, displayOnly: true },
  // VIX: display-only like 費城半導體 — shown on the 國際指數 card
  // and read by the 開盤前預估 vote (getPreOpenEstimate), never
  // counted in any 方法1–8 average / signal / lock / report snapshot.
  { key: "vix", yahoo: "%5EVIX", name: "VIX 恐慌指數", tz: "America/Chicago", group: "us", closeMin: 15 * 60 + 15, displayOnly: true },
  { key: "kospi", yahoo: "%5EKS11", name: "韓國 KOSPI", tz: "Asia/Seoul", group: "asia", closeMin: 15 * 60 + 30 },
  { key: "nikkei", yahoo: "%5EN225", name: "日經 225", tz: "Asia/Tokyo", group: "asia", closeMin: 15 * 60 + 30 },
];


export type IntlIndexDay = { date: string; close: number; changePct: number };

export type IntlIndexData = { def: IntlIndexDef; days: IntlIndexDay[] };


// Current wall-clock date (YYYY-MM-DD) and minutes-after-midnight in
// an IANA timezone.
export function tzNowParts(tz: string): { date: string; minutes: number } {
  const now = new Date();
  const date = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  const hm = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(now);
  const [h = 0, m = 0] = hm.split(":").map(Number);
  return { date, minutes: h * 60 + m };
}


export let intlCache: { at: number; data: IntlIndexData[] } | null = null;


export function tzDateIso(epochSec: number, tz: string): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(epochSec * 1000));
}


export async function fetchIntlIndices(force = false): Promise<IntlIndexData[]> {
  if (!force && intlCache && Date.now() - intlCache.at < INTL_CACHE_MS) {
    return intlCache.data;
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
  if (data.length > 0) intlCache = { at: Date.now(), data };
  return data;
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


export type UsYearBar = {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number | null;
};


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

type YahooStoredBar = UsYearBar & { adjClose: number | null };

type YahooDailyCoverage = {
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


async function fetchYahooDailySegment(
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


async function storeYahooDailyBars(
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


async function loadStoredYahooDailyBars(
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


async function loadStoredYahooDividends(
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
