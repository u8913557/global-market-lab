import { type StrategyId, type StrategyParams } from "./engine";
import { labels as methodNames } from "./strategy-registry";
import {
  NAME_BY_SYMBOL,
  OTC_SYMBOLS,
  TPEX_DAY_REFERER,
  TPEX_DAY_URL,
  dlGet,
  dlIsFresh,
  dlPut,
  fetchJson,
  latestQuoteBySymbol,
  loadMarket,
  parseNum,
  taipeiNowParts,
} from "./shared-market-runtime";
import { rocSlashOf, toIsoLocal } from "./shared-market-boards";
import { storeCtx } from "./action-context";
import { insertChunked, isoAddDays, type DailyBarInsert } from "./shared-etf-history";
import * as schema from "./schema";
import { type FocusBar } from "./shared-focus-market";
import { and, desc, eq, gte, lte, sql } from "drizzle-orm";
import {
  LISTED_HISTORY_NOTE,
  adjustRowsForActions,
  fetchIndexOhlcWindow,
  getCorporateActions,
  loadStoredStrategyBars,
  otcStrategyBarsCache,
  type StrategyBarsResult,
} from "./shared-backtest-model";
import { type Ctx } from "./runtime";
import { fetchListedFocusBars } from "./market-listed-bars";

// ---------------------------------------------------------------------------
// 策略回測 (strategy backtest, phase 1 of the vectorbt-style research
// engine) — runStrategyBacktest runs one strategy template over one
// symbol through the core engine in server/src/engine.ts: indicator
// factory columns -> entry/exit boolean columns -> portfolio
// simulation from signals -> performance stats vs the buy-and-hold
// benchmark. Read-only: it writes no rows and touches no existing
// track (mantra simulation, the five prediction methods, the paper
// ledger, daily records, schedules all untouched).
//
// Data (the site's existing, verified pipelines only):
//   - 加權指數 (symbol "t00"): TWSE 發行量加權股價指數歷史資料
//     (MI_5MINS_HIST monthly OHLC tables, 1999-01-05 -> now, the
//     same source the mantra backtest uses). Months are cached in
//     the index_history table — past months are immutable and never
//     refetched; only the current month refreshes — fetched in
//     WAF-safe batches of 8 with a gentle retry pass, exactly like
//     fetchIndexOhlcHistory, and stored per batch so a long first
//     fill resumes instead of restarting.
//   - Listed watchlist stocks: TWSE STOCK_DAY monthly reports —
//     the backfilled twse_daily_bars store (2023-01-01 -> now;
//     0050 back to 2017-01, see backfillRebalanceHistory) supplies
//     the requested window plus 400 days of warmup, and the focus
//     page's fetchListedFocusBars (~14 months, offline-first)
//     overlays the tail for freshness. (Until 2026-12-14 only the
//     recent window loaded, so long-period listed/basket runs
//     silently converged to ~15 months.)
//   - The three OTC bond ETFs: TPEx daily quote tables DO carry
//     open/high/low (fields 4-6, verified 2026-11-30 against the
//     115/11/27 payload), so real OHLC bars are assembled per session
//     over the same ~66-session window buildHistory covers.
//     00679B additionally has Yahoo Finance daily bars backfilled
//     into twse_daily_bars from its 2017-01-17 listing
//     (backfillRebalanceHistory, 2026-12-14) merged under the TPEx
//     recent overlay, so the 再平衡 basket (0050 60% / 00679B 40%)
//     genuinely spans 近 1 / 3 / 5 年； 近 10 / 20 年 still converge
//     because 00679B only listed in 2017.
// Signals are computed on closes (with pre-window warmup bars) and
// executed at the next session's open; the run window starts flat.
// ---------------------------------------------------------------------------

export const STRATEGY_LABELS: Record<StrategyId, string> = {
  ma_cross: "雙均線交叉",
  rsi: "RSI 超買超賣",
  macd: "MACD 趨勢",
  bbands: methodNames.bbands,
  buyhold: "買進持有",
  dca: "定期定額",
  momentum: "動能",
  mean_rev: "均值回歸",
  rotation: "ETF 輪動",
  rebalance: "再平衡",
  dividend: "股息再投入",
  gp_model: methodNames.gp + "（交易版）",
};

export const STRATEGY_PARAM_LABELS: Record<
  StrategyId,
  Array<{ key: keyof StrategyParams; label: string }>
> = {
  ma_cross: [
    { key: "fastPeriod", label: "快速均線期間（SMA・日）" },
    { key: "slowPeriod", label: "慢速均線期間（SMA・日）" },
  ],
  rsi: [
    { key: "rsiPeriod", label: "RSI 期間（日）" },
    { key: "rsiEntry", label: "進場門檻（RSI 下穿）" },
    { key: "rsiExit", label: "出場門檻（RSI 上穿）" },
  ],
  macd: [
    { key: "macdFast", label: "快線期間（EMA・日）" },
    { key: "macdSlow", label: "慢線期間（EMA・日）" },
    { key: "macdSignal", label: "訊號線期間（EMA・日）" },
  ],
  bbands: [
    { key: "bbPeriod", label: "布林帶期間（SMA・日）" },
    { key: "bbMult", label: "標準差倍數（σ）" },
  ],
  buyhold: [],
  dca: [{ key: "dcaAmount", label: "每次買進金額（元）" }],
  momentum: [{ key: "momentumPeriod", label: "動能回看期間（日）" }],
  mean_rev: [
    { key: "mrPeriod", label: "均線期間（SMA・日）" },
    { key: "mrThreshold", label: "進場偏離門檻（%）" },
  ],
  rotation: [{ key: "rotationPeriod", label: "輪動回看期間（日）" }],
  rebalance: [],
  dividend: [],
  gp_model: [
    { key: "gpEntry", label: "進場門檻（上漲機率 ≥ %）" },
    { key: "gpExit", label: "出場門檻（上漲機率 ≤ %）" },
  ],
};

/** One TPEx whole-market day table, stored (2026-12-23 入庫）:
 *  bars for every OTC watchlist symbol land in twse_daily_bars
 *  (source TPEX_DAY) and a per-date marker records the table was
 *  fetched — final for past dates (holidays included), 30-minute
 *  recheck for today. Returns the parsed rows, or null when the
 *  table is already stored / unavailable. */
async function ensureTpexDayTable(
  iso: string,
): Promise<Array<Record<string, string>> | null> {
  const marker = await dlGet(`tpex-day:${iso}`);
  if (dlIsFresh(marker)) return null;
  const data = (await fetchJson(TPEX_DAY_URL(rocSlashOf(iso)), 25000, {
    Referer: TPEX_DAY_REFERER,
  })) as { tables?: Array<{ data?: string[][] }> };
  const rawRows = data.tables?.[0]?.data ?? [];
  const ctx = storeCtx();
  if (ctx && rawRows.length > 0) {
    const inserts: DailyBarInsert[] = [];
    for (const r of rawRows) {
      const code = (r[0] ?? "").trim();
      if (!OTC_SYMBOLS.has(code)) continue;
      const close = parseNum(r[2]);
      if (close == null || close <= 0) continue;
      inserts.push({
        date: iso,
        code,
        name: (r[1] ?? "").trim() || (NAME_BY_SYMBOL.get(code) ?? code),
        open: parseNum(r[4]),
        high: parseNum(r[5]),
        low: parseNum(r[6]),
        close,
        changePoints: parseNum(r[3]),
        volumeShares: parseNum(r[8]),
        value: null,
        trades: null,
        source: "TPEX_DAY",
      });
    }
    if (inserts.length > 0) {
      await insertChunked(ctx, schema.twseDailyBars, inserts).catch(
        () => 0,
      );
    }
  }
  await dlPut(
    `tpex-day:${iso}`,
    "tpex_day",
    { rows: rawRows.length },
    "櫃買中心每日收盤行情",
    iso,
    iso < taipeiNowParts().today ? null : 30 * 60 * 1000,
  );
  return rawRows.map((r) => ({
    code: (r[0] ?? "").trim(),
    close: r[2] ?? "",
    open: r[4] ?? "",
    high: r[5] ?? "",
    low: r[6] ?? "",
    volumeShares: r[8] ?? "",
  }));
}

async function loadStoredOtcBars(
  symbol: string,
  latestIso: string,
): Promise<Map<string, FocusBar>> {
  const byDate = new Map<string, FocusBar>();
  const ctx = storeCtx();
  if (!ctx) return byDate;
  try {
    const db = ctx.db<typeof schema>();
    const rows = await db
      .select()
      .from(schema.twseDailyBars)
      .where(
        and(
          eq(schema.twseDailyBars.code, symbol),
          lte(schema.twseDailyBars.date, latestIso),
          gte(schema.twseDailyBars.date, isoAddDays(latestIso, -220)),
        ),
      )
      .orderBy(desc(schema.twseDailyBars.date))
      .limit(90);
    for (const r of rows) {
      byDate.set(r.date, {
        date: r.date,
        open: r.open,
        high: r.high,
        low: r.low,
        close: r.close,
        changePct: null,
        volumeLots: null,
        volumeShares: r.volumeShares,
      });
    }
  } catch {
    // Store unreadable: the scan below fetches as before.
  }
  return byDate;
}

export async function fetchOtcStrategyBars(
  symbol: string,
  latestIso: string,
): Promise<FocusBar[]> {
  const key = `${symbol}:${latestIso.slice(0, 7)}`;
  const hit = otcStrategyBarsCache.get(key);
  if (hit && Date.now() - hit.at < 30 * 60 * 1000) return hit.bars;
  // Stored bars first; walk back downloading only dates with no
  // stored bar and no final day-table marker (2026-12-23 入庫）.
  const byDate = await loadStoredOtcBars(symbol, latestIso);
  const cursor = new Date(`${latestIso}T00:00:00`);
  let scanned = 0;
  while (byDate.size < 66 && scanned < 150) {
    const batch: string[] = [];
    while (batch.length < 6 && scanned < 150) {
      const iso = toIsoLocal(cursor);
      const dow = cursor.getDay();
      cursor.setDate(cursor.getDate() - 1);
      scanned += 1;
      if (dow === 0 || dow === 6) continue;
      if (byDate.has(iso)) continue;
      batch.push(iso);
    }
    if (batch.length === 0) break;
    await Promise.all(
      batch.map(async (iso) => {
        try {
          const rows = await ensureTpexDayTable(iso);
          if (!rows) {
            // Already stored (or final-empty): re-read this date.
            const stored = await loadStoredOtcBars(symbol, iso);
            const bar = stored.get(iso);
            if (bar) byDate.set(iso, bar);
            return;
          }
          const row = rows.find((r) => r.code === symbol);
          if (!row) return;
          const close = parseNum(row.close);
          if (close == null || close <= 0) return;
          byDate.set(iso, {
            date: iso,
            open: parseNum(row.open),
            high: parseNum(row.high),
            low: parseNum(row.low),
            close,
            changePct: null,
            volumeLots: null,
            volumeShares: parseNum(row.volumeShares),
          });
        } catch {
          // one missing session just shortens the series
        }
      }),
    );
  }
  const bars = [...byDate.values()]
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-66);
  otcStrategyBarsCache.set(key, { at: Date.now(), bars });
  return bars;
}

export async function loadStrategyBars(
  ctx: Ctx,
  symbol: string,
  fromIso: string,
  toIso: string,
  adjustMode: "full" | "splitOnly" | "none" = "full",
): Promise<StrategyBarsResult> {
  const finish = async (
    result: StrategyBarsResult,
  ): Promise<StrategyBarsResult> => {
    if (result.isIndex || adjustMode === "none") return result;
    const actions = await getCorporateActions(ctx, symbol);
    // Only actions already effective inside the data span restate
    // prices: the calendar also carries FUTURE ex-dividend forecasts
    // (e.g. 2330's 2026-12-10), and shifting every earlier price for
    // a dividend that has not gone ex yet would misstate the traded
    // prices. Future actions still appear in the action list.
    const lastDate = result.rows[result.rows.length - 1]?.date ?? "";
    const effective = actions.filter((a) => a.actionDate <= lastDate);
    if (effective.length === 0) return result;
    return {
      ...result,
      rows: adjustRowsForActions(
        result.rows,
        effective,
        adjustMode === "full",
      ),
    };
  };
  if (symbol === "t00") {
    // 400 extra days of warmup so a 250-period slow MA is already
    // defined when the run window opens.
    const days = await fetchIndexOhlcWindow(ctx, isoAddDays(fromIso, -400), toIso);
    return {
      // The index history carries no volume column: layer-2 volume
      // models do not apply to the index (fixed-bps slippage only).
      rows: days.map((d) => ({ ...d, volume: null })),
      isIndex: true,
      name: "加權指數",
      historyNote:
        "加權指數逐日 OHLC：證交所發行量加權股價指數歷史資料（MI_5MINS_HIST 月表），1999 年起",
    };
  }
  const name = NAME_BY_SYMBOL.get(symbol) ?? symbol;
  const marketSnap = await loadMarket(ctx);
  const quotes = await latestQuoteBySymbol(ctx);
  const quote = quotes.get(symbol) ?? null;
  const latestIso =
    marketSnap?.tradeDate || quote?.tradeDate || taipeiNowParts().today;
  if (OTC_SYMBOLS.has(symbol)) {
    // Stored long history first (00679B: Yahoo Finance daily bars
    // backfilled from its 2017-01-17 listing into twse_daily_bars
    // by backfillRebalanceHistory), with the TPEx ~66-session scan
    // overlaying the tail for freshness — the same merge the
    // listed path does. OTC symbols with nothing stored behave
    // exactly as before (TPEx scan only). When the store already
    // covers the latest completed session the slow TPEx scan is
    // skipped, like the listed offline-first read.
    const stored = await loadStoredStrategyBars(
      ctx,
      symbol,
      isoAddDays(fromIso, -400),
      toIso,
    );
    const byDate = new Map<string, StrategyBarsResult["rows"][number]>();
    for (const r of stored) byDate.set(r.date, r);
    const storedLast = stored[stored.length - 1]?.date ?? "";
    if (storedLast < latestIso) {
      const recent = await fetchOtcStrategyBars(symbol, latestIso);
      for (const b of recent) {
        if (b.close <= 0 || b.date > toIso) continue;
        byDate.set(b.date, {
          date: b.date,
          open: b.open ?? b.close,
          high: b.high ?? b.close,
          low: b.low ?? b.close,
          close: b.close,
          volume: b.volumeShares ?? null,
        });
      }
    }
    let historyNote =
      "櫃買個股逐日 OHLC：櫃買中心每日收盤行情（近 66 個交易日）";
    if (stored.length > 0) {
      let spanFrom = stored[0]?.date ?? "";
      try {
        const db = ctx.db<typeof schema>();
        const agg = await db
          .select({
            from: sql<string | null>`min(${schema.twseDailyBars.date})`,
          })
          .from(schema.twseDailyBars)
          .where(eq(schema.twseDailyBars.code, symbol));
        spanFrom = agg[0]?.from ?? spanFrom;
      } catch {
        // Keep the loaded window's first date as the label.
      }
      historyNote = `櫃買個股逐日 OHLC：本站已回補日線自 ${spanFrom} 起（${symbol === "00679B" ? "Yahoo Finance 日線，2017-01-17 掛牌起" : "已存日線"}），近期以櫃買中心每日收盤行情補齊`;
    }
    return finish({
      rows: [...byDate.values()].sort((a, b) =>
        a.date.localeCompare(b.date),
      ),
      isIndex: false,
      name,
      historyNote,
    });
  }
  // Listed bars must cover the REQUESTED window (plus the same
  // 400-day warmup the index path loads), not just the recent
  // window the focus page needs. The backfilled store
  // (twse_daily_bars, STOCK_DAY rows back to 2023-01-01) supplies
  // the long span; the recent-bars path (fetchListedFocusBars,
  // ~14 months, offline-first) overlays the tail so a store that
  // lags the latest completed session never shortens a run that
  // ends today. Before this merge the listed path ignored
  // fromIso/toIso entirely and every long-period basket run
  // converged to the stored recent window (latest session minus
  // 460 days — e.g. ETF rotation 3/5/10/20 年 and 完整歷史 all
  // archived the identical 2025-09-08 → 2026-12-11 window).
  const stored = await loadStoredStrategyBars(
    ctx,
    symbol,
    isoAddDays(fromIso, -400),
    toIso,
  );
  const byDate = new Map<string, StrategyBarsResult["rows"][number]>();
  for (const r of stored) byDate.set(r.date, r);
  // The recent overlay always runs (it is offline-first: a fresh
  // store answers from the same table, a stale one fetches the
  // last ~14 STOCK_DAY months live and stores them), so tail
  // freshness and any recent stored gap behave as they did before
  // the long-span merge.
  const recent = await fetchListedFocusBars(symbol, latestIso, ctx);
  for (const b of recent) {
    if (b.close <= 0 || b.date > toIso) continue;
    byDate.set(b.date, {
      date: b.date,
      open: b.open ?? b.close,
      high: b.high ?? b.close,
      low: b.low ?? b.close,
      close: b.close,
      volume:
        b.volumeShares ??
        (b.volumeLots != null ? b.volumeLots * 1000 : null),
    });
  }
  return finish({
    rows: [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)),
    isIndex: false,
    name,
    historyNote: LISTED_HISTORY_NOTE,
  });
}
