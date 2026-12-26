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
  meanOf,
  percentileScores,
  stockDayMonthIsComplete,
  type FactorBar,
  type FactorBundle,
  type FuturesLeg,
  type HoldingsNewsItem,
  type RawFactorRow,
} from "./shared-focus-market";
import { storeCtx } from "./action-context";
import * as schema from "./schema";
import { and, asc, desc, eq, gte, inArray } from "drizzle-orm";
import { fetchStockDayMonth } from "./market-listed-bars";
import { type Ctx } from "./runtime";
import { isoAddDays } from "./shared-etf-history";
import { ensureMopsAnnouncements, loadMopsAnnouncements } from "./market-announcements";
import {
  HOLDING_SYMBOLS,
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
import { clamp, type IndexDay } from "./shared-model-params";
import {
  loadSharedMarketSnapshot,
  sharedMarketStateKey,
  type SharedFuturesLeg,
} from "./market-market-snapshot";
import {
  adjustRowsForActions,
  ensureCorporateActions,
  getCorporateActions,
  loadDividendRecords,
  type BarRow,
} from "./shared-backtest-model";
import { computeIndicatorSeries, smaArray } from "./shared-prediction-engine";
import { computeDrawdowns } from "./engine";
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
import { type UsYearBar } from "./shared-international";
import { fetchTwYearBarsRouted } from "./market-taiwan-bars";
import { completedTwBars } from "./market-signal-analysis";
import { fetchMisEtfNav, type MisEtfNavRow } from "./shared-fundamentals";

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
