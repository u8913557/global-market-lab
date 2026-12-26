import {
  INTL_CACHE_MS,
  TtlSlotCache,
  US_WATCH_STOCKS,
  completedUsBars,
  type UsYearBar,
  yearBarsCache,
} from "./shared-international";
import {
  STOCK_WEEKLY_SESSIONS,
  US_SPX_KEY,
  addDaysIso,
  bandClass,
  buildWeeklyBacktest,
  buildWeeks,
  stockWeeklyCache,
  stockWeeklyOut,
  stockWeeklyResponse,
  stockWeeklyScan,
  type IndexOhlcDay,
  type StockDayCloses,
  type WeeklyComputation,
  type WeeklyWindow,
  usWeeklyCache,
  usWeeklyFor,
  usWeeklyResponse,
  weeklyExpectation,
  weeklyWindowLabel,
} from "./shared-prediction-engine";
import { PREVIEW_CACHE_MS } from "./market-prediction-preview";
import {
  FLAT_BAND,
  paramsFingerprint,
  type IndexDay,
  type MethodParams,
} from "./shared-model-params";
import { fetchIndexHistory } from "./market-index-history";
import { type Ctx, z } from "./runtime";
import {
  OTC_SYMBOLS,
  WATCHLIST_STOCKS,
  latestCompletedSession,
  latestIndexQuoteRow,
  latestQuoteBySymbol,
  loadMarket,
  taipeiNowParts,
} from "./shared-market-runtime";
import {
  PARTIAL_DAY_MIN_ROWS,
  fetchListedDay,
  fetchOtcDay,
  histCache,
  loadWeeklySnapshot,
  saveWeeklySnapshot,
  toIsoLocal,
  type HistStock,
  warnPartialDay,
} from "./shared-market-boards";
import {
  adjustRowsForActions,
  ensureCorporateActions,
  fetchIndexOhlcWindow,
  getCorporateActions,
  type BarRow,
  type CorpActionRow,
} from "./shared-backtest-model";
import { fetchUsYearBars, fetchYearBars } from "./market-daily-bars";

const weeklyCache = new TtlSlotCache<WeeklyComputation>(PREVIEW_CACHE_MS);

export async function computeWeeklyExpectation(
  wp?: MethodParams,
  historyArg?: IndexDay[],
): Promise<WeeklyComputation> {
  const band = wp?.flatBand ?? FLAT_BAND;
  const windowDaysList = [
    ...new Set([wp?.windowA ?? 60, wp?.windowB ?? 120]),
  ].sort((a, b) => a - b);
  const cacheKey = wp ? paramsFingerprint(wp) : "default";
  // Optional caller-supplied history (the weekly lock shares its
  // one 14-month pull); asOf is still derived from the history
  // actually used, never trusted from the caller.
  const history = historyArg ?? (await fetchIndexHistory(14));
  const asOf = history[history.length - 1]?.date ?? null;
  if (asOf != null) {
    const hit = weeklyCache.get(`${asOf}|${cacheKey}`);
    if (hit !== undefined) return hit;
  }
  const empty: WeeklyComputation = {
    asOf,
    targetWeekEnd: null,
    flatBand: band,
    windows: [],
  };
  if (asOf == null || history.length < 130) return empty;
  const weeks = buildWeeks(history);
  const lastWeek = weeks[weeks.length - 1];
  if (!lastWeek) return empty;
  const lastIndex = history.length - 1;
  const windows: WeeklyWindow[] = windowDaysList.map((windowDays) => {
    const label = weeklyWindowLabel(windowDays);
    const exp = weeklyExpectation(weeks, lastIndex, windowDays);
    // Backtest: replay the same rule at every completed week whose
    // trailing window is fully covered, graded against the NEXT
    // week's actual change. Only past data is used at each step.
    const samples: Array<{
      date: string;
      direction: "up" | "down" | "flat";
      actualChangePct: number;
      prevChangePct: number | null;
    }> = [];
    for (let k = 0; k + 1 < weeks.length; k++) {
      const wk = weeks[k];
      const next = weeks[k + 1];
      if (!wk || !next || next.changePct == null) continue;
      // The latest week may still be in progress (asOf before its
      // Friday): its change is provisional, so it is never a graded
      // backtest target. (When Friday is a holiday this also drops
      // that one completed week — conservative, by design.)
      if (next === lastWeek && asOf < next.friday) continue;
      const e = weeklyExpectation(weeks, wk.lastIndex, windowDays);
      if (!e) continue;
      samples.push({
        date: next.lastDate,
        direction: bandClass(e.expectedPct, band),
        actualChangePct: next.changePct,
        prevChangePct: wk.changePct,
      });
    }
    return {
      windowDays,
      label,
      weeksUsed: exp?.weeksUsed ?? 0,
      expectedPct: exp?.expectedPct ?? null,
      direction: exp ? bandClass(exp.expectedPct, band) : null,
      backtest: samples.length > 0 ? buildWeeklyBacktest(samples, band) : null,
    };
  });
  const value: WeeklyComputation = {
    asOf,
    targetWeekEnd: addDaysIso(lastWeek.friday, 7),
    flatBand: band,
    windows,
  };
  weeklyCache.set(value, `${asOf}|${cacheKey}`);
  return value;
}

/** The TAIEX weekly-expectation computation behind a durable
 *  snapshot: when weekly_expectation_snapshots already holds a
 *  result whose as_of covers the latest completed session known
 *  locally (the whole-market snapshot's trade date, else the index
 *  quote's completed session) AND whose params_key matches the
 *  current 方法6 parameters, the stored computation is returned
 *  with no FMTQIK download and no recompute. Otherwise the live
 *  computation runs once and a complete result (windows present)
 *  overwrites the snapshot. Shared by getWeeklyExpectation and by
 *  the closing background batch, which pre-computes it after the
 *  close so the 成績 page opens on the stored payload. */
export async function taiexWeeklyData(
  ctx: Ctx,
  wp: MethodParams,
): Promise<WeeklyComputation> {
  const paramsKey = paramsFingerprint(wp);
  const market = await loadMarket(ctx).catch(() => null);
  const completed = latestCompletedSession(
    await latestIndexQuoteRow(ctx).catch(() => null),
    taipeiNowParts(),
  );
  const yardstick = market?.tradeDate || completed || "";
  const snap = await loadWeeklySnapshot<WeeklyComputation>(ctx, "taiex");
  if (
    snap &&
    snap.paramsKey === paramsKey &&
    yardstick !== "" &&
    snap.asOf !== "" &&
    snap.asOf >= yardstick &&
    snap.payload.windows.length > 0
  ) {
    return snap.payload;
  }
  const comp = await computeWeeklyExpectation(wp);
  if (comp.asOf && comp.windows.length > 0) {
    await saveWeeklySnapshot(ctx, "taiex", comp.asOf, paramsKey, comp);
  }
  return comp;
}

/** Scan whole-market daily tables backwards from `latestIso`
 *  until STOCK_WEEKLY_SESSIONS sessions are collected, keeping
 *  only the watchlist symbols' closes. Partial progress is
 *  kept in stockWeeklyScan across calls; one call stops at its
 *  time budget and returns what it has (newest sessions first,
 *  so the short window converges before the long one). */
async function scanStockDays(
  latestIso: string,
  budgetMs: number,
): Promise<{ days: StockDayCloses[]; complete: boolean }> {
  if (!stockWeeklyScan.current || stockWeeklyScan.current.key !== latestIso) {
    stockWeeklyScan.current = {
      key: latestIso,
      days: [],
      nextCursor: addDaysIso(latestIso, 1),
      scanned: 0,
      done: false,
    };
    // Seed from buildHistory's cache when this worker already has
    // it: its 66 sessions cover the short window outright, and the
    // scan below only has to walk the older stretch.
    if (histCache.current && histCache.current.key === latestIso) {
      const seeded: StockDayCloses[] = [];
      for (const sess of histCache.current.data) {
        const closes = new Map<string, number>();
        for (const s of WATCHLIST_STOCKS) {
          const st = OTC_SYMBOLS.has(s.symbol)
            ? sess.otc.get(s.symbol)
            : sess.listed.get(s.symbol);
          if (st) closes.set(s.symbol, st.close);
        }
        seeded.push({ date: sess.date, closes });
      }
      if (seeded.length > 0) {
        seeded.sort((a, b) => b.date.localeCompare(a.date));
        stockWeeklyScan.current.days = seeded;
        stockWeeklyScan.current.nextCursor =
          seeded[seeded.length - 1]?.date ?? stockWeeklyScan.current.nextCursor;
        // The seeded stretch consumed roughly its calendar span
        // of the scan cap; leave the rest for the older stretch.
        stockWeeklyScan.current.scanned = Math.min(100, seeded.length * 2);
      }
    }
  }
  const scan = stockWeeklyScan.current;
  if (!scan.done) {
    const startedAt = Date.now();
    const cursor = new Date(`${scan.nextCursor}T00:00:00`);
    while (
      scan.days.length < STOCK_WEEKLY_SESSIONS &&
      scan.scanned < 210 &&
      Date.now() - startedAt < budgetMs
    ) {
      const batch: string[] = [];
      while (batch.length < 12 && scan.scanned < 210) {
        cursor.setDate(cursor.getDate() - 1);
        scan.scanned += 1;
        const dow = cursor.getDay();
        if (dow === 0 || dow === 6) continue;
        batch.push(toIsoLocal(cursor));
      }
      scan.nextCursor = toIsoLocal(cursor);
      const results = await Promise.all(
        batch.map(async (iso) => {
          const listed = await fetchListedDay(iso).catch(() => null);
          if (!listed || listed.stocks.size < PARTIAL_DAY_MIN_ROWS)
            return null;
          warnPartialDay("fetchListedDay", iso, listed.stocks.size);
          const otc = await fetchOtcDay(iso).catch(
            () => new Map<string, HistStock>(),
          );
          const closes = new Map<string, number>();
          for (const s of WATCHLIST_STOCKS) {
            const st = OTC_SYMBOLS.has(s.symbol)
              ? otc.get(s.symbol)
              : listed.stocks.get(s.symbol);
            if (st) closes.set(s.symbol, st.close);
          }
          return { date: iso, closes };
        }),
      );
      for (const r of results) if (r) scan.days.push(r);
    }
    if (
      scan.days.length >= STOCK_WEEKLY_SESSIONS ||
      scan.scanned >= 210
    ) {
      scan.done = true;
    }
  }
  const days = scan.days
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date));
  return { days, complete: scan.done };
}

/** The watchlist stocks' weekly expectations behind a durable
 *  snapshot (weekly_expectation_snapshots, scope "tw_stocks"):
 *  when the stored payload's as_of covers the latest session known
 *  locally and its params_key matches the current 方法6
 *  parameters, the stored payload is served with no whole-market
 *  scan and no recompute. Otherwise the scan + computation below
 *  runs, and only a COMPLETE scan's result overwrites the snapshot
 *  (a partial scan must not freeze 資料不足 windows in place —
 *  the same rule as the in-memory cache). Shared by
 *  getStockWeeklyExpectations and by the closing / boards
 *  background batches, which pre-compute it after the close so
 *  the 觀察名單 / 持股 pages open on the stored payload. */
export async function stockWeeklyData(
  ctx: Ctx,
  wp: MethodParams,
): Promise<z.infer<typeof stockWeeklyResponse>> {
  const band = wp.flatBand ?? FLAT_BAND;
  const windowDaysList = [
    ...new Set([wp.windowA ?? 60, wp.windowB ?? 120]),
  ].sort((a, b) => a - b);
  const marketSnap = await loadMarket(ctx);
  const quotes = await latestQuoteBySymbol(ctx);
  // latestIso is the newest tradeDate across ALL quotes (the t00 /
  // o00 index quotes included), never marketSnap's date alone and
  // never the first quote the Map happens to iterate: a stalled
  // marketSnapshots row or a suspended stock's old quote must not
  // pin latestIso to a stale session, because the snapshot-reuse
  // check below keys on the same date and would then keep serving
  // the stale payload forever. marketSnap is only a fallback when
  // no quote carries a date at all.
  let latestIso = "";
  for (const q of quotes.values()) {
    if (q.tradeDate && q.tradeDate > latestIso) latestIso = q.tradeDate;
  }
  if (!latestIso) latestIso = marketSnap?.tradeDate ?? "";
  const todayTaipei = taipeiNowParts().today;
  if (!latestIso) latestIso = todayTaipei;
  // Even the newest quote lagging Taipei today by more than 5
  // calendar days (a normal weekend is 3) means the local quote /
  // market snapshots are presumed stalled. In that case both reuse
  // paths below are bypassed and the scan is anchored at today, so
  // it can discover sessions the local snapshots missed; if the
  // scan's newest session still lags, the result message flags the
  // data as possibly stale instead of presenting it as current.
  const quoteAgeDays =
    (Date.parse(`${todayTaipei}T00:00:00Z`) -
      Date.parse(`${latestIso}T00:00:00Z`)) /
    86400000;
  const quotesStale = quoteAgeDays > 5;
  const paramsKey = paramsFingerprint(wp);
  const cacheKey = `${latestIso}|${paramsKey}`;
  // A stored payload is only reusable when it covers the CURRENT
  // watchlist: the list is variable, so a snapshot computed before
  // a name was added (e.g. 7805 on 2026-12-11) must not be served
  // just because its date and parameters still match — the new
  // name would silently vanish from the 下週預測 columns.
  const coversWatchlist = (
    payload: z.infer<typeof stockWeeklyResponse>,
  ): boolean =>
    payload.stocks.length === WATCHLIST_STOCKS.length &&
    WATCHLIST_STOCKS.every((s) =>
      payload.stocks.some((st) => st.symbol === s.symbol),
    );
  if (
    !quotesStale &&
    stockWeeklyCache.current &&
    stockWeeklyCache.current.key === cacheKey &&
    Date.now() - stockWeeklyCache.current.at < PREVIEW_CACHE_MS &&
    coversWatchlist(stockWeeklyCache.current.value)
  ) {
    return stockWeeklyCache.current.value;
  }
  const snap = await loadWeeklySnapshot<z.infer<typeof stockWeeklyResponse>>(
    ctx,
    "tw_stocks",
  );
  if (
    !quotesStale &&
    snap &&
    snap.paramsKey === paramsKey &&
    snap.payload.ok &&
    snap.payload.asOf != null &&
    snap.payload.asOf >= latestIso &&
    coversWatchlist(snap.payload)
  ) {
    stockWeeklyCache.current = { key: cacheKey, at: Date.now(), value: snap.payload };
    return snap.payload;
  }
  const { days: scanDays, complete } = await scanStockDays(
    quotesStale ? todayTaipei : latestIso,
    90000,
  );
  // A today-anchored rescan may have found sessions newer than the
  // stalled local snapshots knew about; the payload's asOf (and the
  // snapshot saved below) must name that actual newest session,
  // not the stale quote date.
  const scannedLatest = scanDays[scanDays.length - 1]?.date ?? "";
  if (scannedLatest > latestIso) latestIso = scannedLatest;
  // Split-adjust each stock's closes through the trading-rules
  // layer (split-only, like the factor pipeline): a split is a
  // pure unit change, so an unadjusted series would fabricate
  // a huge weekly "drop" in the split week (00662's 1-for-5,
  // 2026-11-17). Cash dividends are NOT subtracted — they are
  // real price moves, and the TAIEX track's FMTQIK closes
  // reflect them the same way.
  try {
    await ensureCorporateActions(ctx);
  } catch {
    // table unavailable: series stay raw (no worse than the
    // focus page's closes)
  }
  const stocks: Array<z.infer<typeof stockWeeklyOut>> = await Promise.all(
    WATCHLIST_STOCKS.map(async (s) => {
      const symbol = s.symbol;
      let days: IndexDay[] = [];
      for (const d of scanDays) {
        const close = d.closes.get(symbol);
        if (close != null) {
          days.push({ date: d.date, close, changePct: 0, valueYi: null });
        }
      }
      const actions = await getCorporateActions(ctx, symbol).catch(
        () => [] as CorpActionRow[],
      );
      if (actions.some((a) => a.kind === "split")) {
        const rows: BarRow[] = days.map((d) => ({
          date: d.date,
          open: d.close,
          high: d.close,
          low: d.close,
          close: d.close,
        }));
        const adjusted = adjustRowsForActions(rows, actions, false);
        days = adjusted.map((r) => ({
          date: r.date,
          close: r.close,
          changePct: 0,
          valueYi: null,
        }));
      }
      const asOf =
        days.length > 0 ? (days[days.length - 1]?.date ?? null) : null;
      const weeks = buildWeeks(days);
      const lastIndex = days.length - 1;
      const windows = windowDaysList.map((windowDays) => {
        const exp =
          lastIndex >= 0
            ? weeklyExpectation(weeks, lastIndex, windowDays)
            : null;
        return {
          windowDays,
          label: weeklyWindowLabel(windowDays),
          weeksUsed: exp?.weeksUsed ?? 0,
          expectedPct: exp?.expectedPct ?? null,
          direction: exp ? bandClass(exp.expectedPct, band) : null,
        };
      });
      return { symbol, asOf, windows };
    }),
  );
  // Recover windows a flaky historical fetch dropped this run:
  // when the stored snapshot covers the SAME latest session with
  // the SAME parameters, its non-null windows are the identical
  // computation over the identical data, so a window that came
  // back null now (e.g. a TPEx day table failed mid-scan for the
  // older stretch) falls back to the stored value instead of the
  // recompute overwriting a good window with 資料不足. Stocks
  // absent from the stored snapshot (newly added names) keep
  // their fresh windows untouched.
  let mergedStocks = stocks;
  if (
    snap &&
    snap.paramsKey === paramsKey &&
    snap.payload.ok &&
    snap.payload.asOf === latestIso
  ) {
    const storedBySymbol = new Map(
      snap.payload.stocks.map((s) => [s.symbol, s]),
    );
    mergedStocks = stocks.map((st) => {
      const stored = storedBySymbol.get(st.symbol);
      if (!stored) return st;
      return {
        ...st,
        windows: st.windows.map((w) => {
          if (w.expectedPct != null) return w;
          const sw = stored.windows.find(
            (x) => x.windowDays === w.windowDays,
          );
          return sw && sw.expectedPct != null ? sw : w;
        }),
      };
    });
  }
  const stillStale =
    (Date.parse(`${todayTaipei}T00:00:00Z`) -
      Date.parse(`${latestIso}T00:00:00Z`)) /
      86400000 >
    5;
  const staleNote = stillStale
    ? `最新資料只到 ${latestIso}，距今超過 5 天，資料可能過期`
    : "";
  const value: z.infer<typeof stockWeeklyResponse> = {
    ok: true,
    message: complete
      ? staleNote
        ? `個股週期望值試算完成（${staleNote}）`
        : "個股週期望值試算完成"
      : `個股週期望值試算完成（歷史掃描進行中，涵蓋不足的窗口顯示資料不足${staleNote ? `；${staleNote}` : ""}）`,
    asOf: latestIso,
    flatBand: band,
    stocks: mergedStocks,
  };
  // Only a complete scan earns the caches; a partial result must
  // not freeze 資料不足 windows in place.
  if (complete) {
    stockWeeklyCache.current = { key: cacheKey, at: Date.now(), value };
    await saveWeeklySnapshot(ctx, "tw_stocks", latestIso, paramsKey, value);
  }
  return value;
}

export async function fetchIndexOhlcHistory(ctx: Ctx): Promise<{
  days: IndexOhlcDay[];
  monthsLoaded: number;
  monthsRequested: number;
}> {
  // Full history 1999-01 (the exchange's floor) through the current
  // month, served from the durable index_history cache via
  // fetchIndexOhlcWindow: past months already stored are never
  // refetched, missing months are fetched in WAF-safe batches of 8
  // (gentle retry batches of 3) and written per batch so a long
  // first fill resumes instead of restarting, and only the current
  // month refreshes on use. A repeat call therefore costs one
  // monthly request instead of ~336. monthsLoaded counts the
  // distinct months actually present in the returned series, so a
  // month that could not be fetched (and was never cached) still
  // shows up as a shortfall against monthsRequested.
  const now = new Date();
  const currentYm = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const monthsRequested =
    (now.getFullYear() - 1999) * 12 + (now.getMonth() + 1);
  const days = await fetchIndexOhlcWindow(
    ctx,
    "1999-01-01",
    `${currentYm}-31`,
  );
  const monthsLoaded = new Set(days.map((d) => d.date.slice(0, 7))).size;
  return { days, monthsLoaded, monthsRequested };
}

/** 1-year daily bars for the 14 US tickers plus the S&P 500
 *  benchmark (map key "^GSPC"), fetched in parallel — the US
 *  boards / sectors / factor views all read from it. There is
 *  deliberately no bundle-level cache or in-flight here any more
 *  (architecture fix #3): the per-symbol bar-store underneath is
 *  the single caching layer, and a second bundle TTL (same 10
 *  minutes but stamped at a different moment) could serve a
 *  bundle hit while one member symbol had already expired. A
 *  ticker whose fetch fails maps to an empty series and its rows
 *  honestly degrade （資料不足）, never invented numbers. */
export async function fetchUsBarsBundle(): Promise<Map<string, UsYearBar[]>> {
  const map = new Map<string, UsYearBar[]>();
  const jobs: Array<Promise<void>> = US_WATCH_STOCKS.map(async (s) => {
    try {
      map.set(s.symbol, await fetchUsYearBars(s.symbol));
    } catch {
      map.set(s.symbol, []);
    }
  });
  jobs.push(
    (async () => {
      try {
        map.set(US_SPX_KEY, await fetchUsYearBars("%5EGSPC"));
      } catch {
        map.set(US_SPX_KEY, []);
      }
    })(),
  );
  await Promise.all(jobs);
  return map;
}

/** The 14 US tickers' weekly expectations behind a durable
 *  snapshot (weekly_expectation_snapshots, scope "us_stocks"):
 *  the snapshot is served when its params_key matches the current
 *  方法6 parameters AND every ticker's newest completed-session
 *  date in the shared bar-store (completedUsBars — an intraday
 *  bar for today does not count) still equals the as_of stored
 *  for that ticker
 *  in the payload — i.e. no newer US session has been seen since
 *  the snapshot was computed. When the bar-store is cold for any
 *  ticker the current dates cannot be verified without fetching,
 *  so the live computation runs (its fetches warm the store) and
 *  a successful result overwrites the snapshot. Shared by
 *  getUsWeeklyExpectations and by the intl background batch,
 *  which pre-computes it each morning after the US close so the
 *  觀察名單 page opens on the stored payload. */
export async function usWeeklyData(
  ctx: Ctx,
  wp: MethodParams,
): Promise<z.infer<typeof usWeeklyResponse>> {
  const band = wp.flatBand ?? FLAT_BAND;
  const paramsKey = paramsFingerprint(wp);
  if (
    usWeeklyCache.current &&
    usWeeklyCache.current.key === paramsKey &&
    Date.now() - usWeeklyCache.current.at < INTL_CACHE_MS
  ) {
    return usWeeklyCache.current.value;
  }
  const snap = await loadWeeklySnapshot<z.infer<typeof usWeeklyResponse>>(
    ctx,
    "us_stocks",
  );
  if (snap && snap.paramsKey === paramsKey && snap.payload.ok) {
    const storedAsOf = new Map(
      snap.payload.stocks.map((s) => [s.symbol, s.asOf]),
    );
    let allMatch = snap.payload.stocks.length === US_WATCH_STOCKS.length;
    if (allMatch) {
      for (const s of US_WATCH_STOCKS) {
        const entry = yearBarsCache.getEntry(`${s.symbol}|1y`);
        const usable = entry ? completedUsBars(entry.value).bars : [];
        const lastBar = usable[usable.length - 1];
        if (!lastBar || storedAsOf.get(s.symbol) !== lastBar.date) {
          allMatch = false;
          break;
        }
      }
    }
    if (allMatch) {
      usWeeklyCache.current = { key: paramsKey, at: Date.now(), value: snap.payload };
      return snap.payload;
    }
  }
  // Bars come from the shared bar-store and the windows are
  // computed by usWeeklyFor — the SAME implementation the
  // boards / sectors actions use, so the figures agree
  // everywhere by construction (this handler used to carry an
  // inline copy of the computation over fetchUsYearCloses).
  const stocks: Array<z.infer<typeof stockWeeklyOut>> = await Promise.all(
    US_WATCH_STOCKS.map(async (s) => {
      let bars: UsYearBar[] = [];
      try {
        bars = await fetchYearBars(s.symbol, "America/New_York");
      } catch {
        bars = [];
      }
      return usWeeklyFor(s.symbol, bars, wp);
    }),
  );
  const value: z.infer<typeof usWeeklyResponse> = {
    ok: stocks.some((s) => s.asOf != null),
    message: "美股個股週期望值試算完成",
    flatBand: band,
    stocks,
  };
  if (value.ok) {
    usWeeklyCache.current = { key: paramsKey, at: Date.now(), value };
    let newest = "";
    for (const s of stocks) {
      if (s.asOf && s.asOf > newest) newest = s.asOf;
    }
    await saveWeeklySnapshot(ctx, "us_stocks", newest, paramsKey, value);
  }
  return value;
}
