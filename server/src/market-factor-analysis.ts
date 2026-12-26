import { heldCodes } from "./services/universe";
import {
  atr14Of,
  factorBarsCache,
  factorCache,
  factorInflight,
  factorOtcCache,
  factorOtcPartial,
  factorSentimentSchema,
  fetchBwibbu,
  hv20Of,
  loadStockDayMonthStats,
  stockDayMonthIsComplete,
  type FactorBar,
  type FactorBundle,
  type RawFactorRow,
} from "./shared-focus-market";
import { storeCtx } from "./action-context";
import * as schema from "./schema";
import { and, asc, eq, gte } from "drizzle-orm";
import { fetchStockDayMonth } from "./market-listed-bars";
import { type Ctx } from "./runtime";
import { isoAddDays } from "./shared-etf-history";
import { ensureMopsAnnouncements, loadMopsAnnouncements } from "./market-announcements";
import {
  NAME_BY_SYMBOL,
  OTC_SYMBOLS,
  WATCHLIST_STOCKS,
  latestQuoteBySymbol,
  loadMarket,
  round2,
  taipeiNowParts,
} from "./shared-market-runtime";
import {
  alignSeries,
  buildHistory,
  fetchOtcDay,
  toIsoLocal,
  type HistStock,
} from "./shared-market-boards";
import { type IndexDay } from "./shared-model-params";
import { loadSharedMarketSnapshot } from "./market-market-snapshot";
import {
  adjustRowsForActions,
  ensureCorporateActions,
  getCorporateActions,
  loadDividendRecords,
  type BarRow,
} from "./shared-backtest-model";
import { computeIndicatorSeries, smaArray } from "./shared-prediction-engine";
import { computeDrawdowns } from "./engine";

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
  const bundle = await marketFactors(ctx);
  const held = heldCodes(ctx);
  return {...bundle,rows:bundle.rows.map(row=>({...row,isRealHolding:held.has(row.symbol)}))};
}

async function marketFactors(ctx: Ctx): Promise<FactorBundle> {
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
          isRealHolding: false,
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
