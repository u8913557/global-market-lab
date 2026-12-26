import { type Ctx } from "./runtime";
import {
  focusBarsCache,
  focusBarsInflight,
  loadConfirmedShortMonths,
  monthIsComplete,
  type FocusBar,
  type StockDayMonthResult,
  type StockDayMonthStat,
  withStockDaySlot,
} from "./shared-focus-market";
import {
  NAME_BY_SYMBOL,
  STOCK_DAY_MONTH_MIN_SESSIONS,
  STOCK_DAY_URL,
  fetchJson,
  parseNum,
  taipeiNowParts,
} from "./shared-market-runtime";
import { insertChunked, twseSleep, type DailyBarInsert } from "./shared-etf-history";
import { rocSlashToIso } from "./shared-market-boards";
import * as schema from "./schema";
import { loadStoredDailyBars, storeFetchedDailyBars } from "./shared-fundamentals";
import { cacheGet, cacheSet } from "./shared-international";
import { and, asc, eq, gte } from "drizzle-orm";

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
