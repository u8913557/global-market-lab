import { heldCodes } from "./services/universe";
import { type Ctx, z } from "./runtime";
import {
  NAME_BY_SYMBOL,
  OTC_SYMBOLS,
  latestQuoteBySymbol,
  loadMarket,
  quoteOut,
  round2,
  taipeiNowParts,
  tradeTimeMinutes,
  type MarketPayload,
} from "./shared-market-runtime";
import {
  focusBarOut,
  focusInstCache,
  focusMarginCache,
  type FocusBar,
} from "./shared-focus-market";
import {
  alignSeries,
  buildHistory,
  calendarEventOut,
  collectInstDays,
  loadCalendar,
  stockProbability,
  streakOf,
  type HistSession,
  type HistStock,
  type InstDay,
  type MarginRow,
} from "./shared-market-boards";
import { srLevelOut } from "./market-support-levels";
import { cacheGet, cacheSet } from "./shared-international";
import { fetchMarginRows, fetchT86Day, fetchTpex3InstiDay } from "./market-institutional-data";
import * as schema from "./schema";
import { eq } from "drizzle-orm";
import { fetchListedFocusBars } from "./market-listed-bars";
import {
  computeIndicatorSeries,
  smaArray,
  techVotes,
  type IndicatorSet,
} from "./shared-prediction-engine";
import { SR_VOL_THRESHOLDS, barsFromRows, scanSrVol } from "./engine";
import { loadMopsAnnouncements } from "./market-announcements";

export const focusDetailResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  symbol: z.string(),
  name: z.string(),
  market: z.enum(["listed", "otc"]),
  isRealHolding: z.boolean(),
  quote: quoteOut.nullable(),
  bars: z.array(focusBarOut),
  // True when the historical bars carry real OHLC (listed stocks,
  // TWSE STOCK_DAY). The three OTC bond ETFs have no working public
  // per-stock OHLC endpoint, so their bars are closes only and the
  // page draws a close line instead of candles — stated on the page.
  ohlc: z.boolean(),
  historyNote: z.string(),
  indicators: z
    .object({
      asOf: z.string(),
      k: z.number(),
      d: z.number(),
      rsi: z.number(),
      dif: z.number(),
      dea: z.number(),
      hist: z.number(),
      ma5: z.number(),
      ma20: z.number(),
      ma60: z.number().nullable(),
      bbUpper: z.number(),
      bbLower: z.number(),
      pctB: z.number(),
      // Method-8 （布林帶均值回歸） cross state for this stock at the
      // latest close: "down" = crossed below the lower band
      // (oversold → 偏漲）, "up" = crossed above the upper band
      // (overbought → 偏跌）, "none" = no cross. Same 20-day / 2σ
      // rule as the bbands sim account and the method-8 index track.
      bbCross: z.enum(["down", "up", "none"]),
      votes: z.array(
        z.object({
          name: z.string(),
          value: z.string(),
          signal: z.enum(["up", "down", "flat"]),
        }),
      ),
    })
    .nullable(),
  inst: z
    .object({
      daysUsed: z.number(),
      rows: z.array(
        z.object({ date: z.string(), netLots: z.number().nullable() }),
      ),
      streakBuy: z.number(),
      streakSell: z.number(),
      totalNetLots: z.number(),
    })
    .nullable(),
  margin: z
    .object({
      date: z.string(),
      todayLots: z.number(),
      deltaLots: z.number(),
    })
    .nullable(),
  model: z
    .object({
      probability: z.number(),
      streakUp: z.number(),
      streakDown: z.number(),
      sessionsUsed: z.number(),
    })
    .nullable(),
  news: z.array(
    z.object({ date: z.string(), time: z.string(), subject: z.string() }),
  ),
  events: z.array(calendarEventOut),
  targetPrice: z.number().nullable(),
  // 支撐壓力 (added 2026-12-11): nearest clustered swing levels
  // from scanSrVol (engine.ts) over this stock's own bars — the
  // last 120 sessions' swing highs/lows clustered by price
  // (1.5% tolerance, >= 2 pivots = clustered level, nearest
  // single-touch cluster as fallback). Distances are signed %
  // vs the reference price: the live MIS quote when one exists,
  // otherwise the latest completed close (reference field says
  // which). Null when the history is too short to cluster.
  supportResistance: z
    .object({
      basisDate: z.string(),
      reference: z.number(),
      referenceLabel: z.string(),
      ohlc: z.boolean(),
      support: srLevelOut.nullable(),
      resistance: srLevelOut.nullable(),
    })
    .nullable(),
});

export type FocusDetail = z.infer<typeof focusDetailResponse>;

export async function focusInstDays(
  market: "listed" | "otc",
  latestIso: string,
): Promise<InstDay[]> {
  const key = `${market}:${latestIso}`;
  const hit = cacheGet(focusInstCache, key);
  if (hit && Date.now() - hit.at < 30 * 60 * 1000) return hit.days;
  const days = await collectInstDays(
    latestIso,
    market === "listed" ? fetchT86Day : fetchTpex3InstiDay,
  );
  cacheSet(focusInstCache, key, { at: Date.now(), days }, 16);
  return days;
}

async function focusMarginRows(latestIso: string): Promise<MarginRow[]> {
  const hit = cacheGet(focusMarginCache, latestIso);
  if (hit && Date.now() - hit.at < 30 * 60 * 1000) return hit.rows;
  const rows = await fetchMarginRows(latestIso);
  cacheSet(focusMarginCache, latestIso, { at: Date.now(), rows }, 8);
  return rows;
}

export async function loadFocusDetail(
  ctx: Ctx,
  symbol: string,
): Promise<FocusDetail> {
  const name = NAME_BY_SYMBOL.get(symbol) ?? symbol;
  const market: "listed" | "otc" = OTC_SYMBOLS.has(symbol)
    ? "otc"
    : "listed";
  const db = ctx.db<typeof schema>();
  // The opening quote / market reads must never take the whole page
  // down: if either throws (e.g. the quote store is briefly
  // unavailable under heavy load), degrade to no live quote and let
  // the rest of the assembly run — with no bars and no quote the
  // result is the ok=false "暫時無法取得" payload, which the page
  // renders as a message card instead of a blank result area.
  let quote: z.infer<typeof quoteOut> | null = null;
  try {
    const quotes = await latestQuoteBySymbol(ctx);
    quote = quotes.get(symbol) ?? null;
  } catch {
    quote = null;
  }
  let marketSnap: MarketPayload | null = null;
  try {
    marketSnap = await loadMarket(ctx);
  } catch {
    marketSnap = null;
  }
  const latestIso =
    marketSnap?.tradeDate || quote?.tradeDate || taipeiNowParts().today;

  const targetRows = await db
    .select()
    .from(schema.focusTargets)
    .where(eq(schema.focusTargets.symbol, symbol))
    .limit(1);
  const targetPrice = targetRows[0]?.targetPrice ?? null;

  const base: FocusDetail = {
    ok: false,
    message: "",
    symbol,
    name,
    market,
    isRealHolding: heldCodes(ctx).has(symbol),
    quote,
    bars: [],
    ohlc: market === "listed",
    historyNote: "",
    indicators: null,
    inst: null,
    margin: null,
    model: null,
    news: [],
    events: [],
    targetPrice,
    supportResistance: null,
  };

  // --- Bars ------------------------------------------------------------
  let bars: FocusBar[] = [];
  let sessions: HistSession[] = [];
  try {
    sessions = await buildHistory(latestIso, ctx);
  } catch {
    sessions = [];
  }
  if (market === "listed") {
    try {
      bars = await fetchListedFocusBars(symbol, latestIso, ctx);
    } catch {
      bars = [];
    }
    base.historyNote =
      "上市個股逐日 OHLC 與成交量：證交所 STOCK_DAY 月報（近 14 個月）";
  }
  if (bars.length === 0 && sessions.length > 0) {
    // OTC (or listed fallback): closes from the full-market daily
    // history — no public per-stock OHLC endpoint for TPEx stocks.
    const aligned = alignSeries(sessions);
    const entry = aligned.get(`${market}:${symbol}`);
    if (entry) {
      entry.pts.forEach((pt, i) => {
        const s = sessions[i];
        if (!pt || !s) return;
        bars.push({
          date: s.date,
          open: null,
          high: null,
          low: null,
          close: pt.close,
          changePct: pt.changePct,
          volumeLots: null,
        });
      });
    }
    base.ohlc = false;
    base.historyNote =
      market === "otc"
        ? "櫃買個股無公開逐日 OHLC 來源，收盤走勢取自櫃買中心每日收盤行情（近 66 個交易日）"
        : "逐日 OHLC 暫時無法取得，改以證交所每日收盤行情的收盤序列顯示";
  }
  // Append today's live bar from the MIS quote when it is newer than
  // the last completed bar.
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
      changePct: quote.changePct,
      volumeLots: null,
    });
  }
  // Fill changePct from consecutive closes where missing.
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const prev = bars[i - 1];
    if (!b) continue;
    if (b.changePct == null && prev && prev.close > 0) {
      b.changePct = round2(((b.close - prev.close) / prev.close) * 100);
    }
  }

  // MA overlays + indicators from the bar closes.
  const closes = bars.map((b) => b.close);
  const ma5Arr = smaArray(closes, 5);
  const ma10Arr = smaArray(closes, 10);
  const ma20Arr = smaArray(closes, 20);
  const ma60Arr = smaArray(closes, 60);
  const { sets: barSets } =
    bars.length > 0
      ? computeIndicatorSeries(closes)
      : { sets: [] as Array<IndicatorSet | null> };
  const r3n = (v: number | null | undefined) =>
    v != null && Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null;
  base.bars = bars.map((b, i) => {
    const s = barSets[i] ?? null;
    return {
      ...b,
      ma5: ma5Arr[i] != null ? round2(ma5Arr[i] as number) : null,
      ma10: ma10Arr[i] != null ? round2(ma10Arr[i] as number) : null,
      ma20: ma20Arr[i] != null ? round2(ma20Arr[i] as number) : null,
      ma60: ma60Arr[i] != null ? round2(ma60Arr[i] as number) : null,
      k: s ? round2(s.k) : null,
      d: s ? round2(s.d) : null,
      rsi: s ? round2(s.rsi) : null,
      dif: s ? r3n(s.dif) : null,
      dea: s ? r3n(s.dea) : null,
      hist: s ? r3n(s.hist) : null,
    };
  });

  if (bars.length > 0) {
    const sets = barSets;
    for (let i = sets.length - 1; i >= 0; i--) {
      const set = sets[i];
      const bar = bars[i];
      if (!set || !bar) continue;
      let sd = 0;
      let sdN = 0;
      for (let j = Math.max(0, i - 19); j <= i; j++) {
        const close = closes[j];
        if (close == null) continue;
        const dev = close - set.mid;
        sd += dev * dev;
        sdN += 1;
      }
      sd = Math.sqrt(sd / Math.max(1, sdN));
      const r3 = (n: number) => Math.round(n * 1000) / 1000;
      // Method-8 cross state: previous close vs previous bands.
      let bbCross: "down" | "up" | "none" = "none";
      const prevSet = i > 0 ? sets[i - 1] : undefined;
      const prevClose = i > 0 ? closes[i - 1] : undefined;
      if (prevSet && prevClose != null) {
        let psd = 0;
        let psdN = 0;
        for (let j = Math.max(0, i - 20); j <= i - 1; j++) {
          const close = closes[j];
          if (close == null) continue;
          const dev = close - prevSet.mid;
          psd += dev * dev;
          psdN += 1;
        }
        psd = Math.sqrt(psd / Math.max(1, psdN));
        const pUp = prevSet.mid + 2 * psd;
        const pLo = prevSet.mid - 2 * psd;
        const cUp = set.mid + 2 * sd;
        const cLo = set.mid - 2 * sd;
        if (prevClose >= pLo && bar.close < cLo) bbCross = "down";
        else if (prevClose <= pUp && bar.close > cUp) bbCross = "up";
      }
      base.indicators = {
        asOf: bar.date,
        k: round2(set.k),
        d: round2(set.d),
        rsi: round2(set.rsi),
        dif: r3(set.dif),
        dea: r3(set.dea),
        hist: r3(set.hist),
        ma5: round2(set.ma5),
        ma20: round2(set.ma20),
        ma60: ma60Arr[i] != null ? round2(ma60Arr[i] as number) : null,
        bbUpper: round2(set.mid + 2 * sd),
        bbLower: round2(set.mid - 2 * sd),
        pctB: round2(set.pctB),
        bbCross,
        votes: techVotes(set),
      };
      break;
    }
  }

  // --- Support / resistance (scanSrVol over this stock's bars) --------
  // Levels rest on COMPLETED bars only: when the live MIS bar for
  // today was appended above it is excluded from the clustering
  // (its date is the quote's trade date and it is the last bar);
  // the live quote itself is the distance reference when present.
  try {
    const lastBarDate = bars[bars.length - 1]?.date ?? null;
    const liveAppended =
      quote != null &&
      quote.latest != null &&
      quote.tradeDate !== "" &&
      lastBarDate === quote.tradeDate &&
      bars.length > 1 &&
      // The appended bar is the only bar carrying the quote date
      // beyond the completed history: completed bars end earlier.
      (bars[bars.length - 2]?.date ?? "") < quote.tradeDate &&
      tradeTimeMinutes(quote.tradeTime) < 13 * 60 + 30;
    const completedBars = liveAppended ? bars.slice(0, -1) : bars;
    if (completedBars.length >= SR_VOL_THRESHOLDS.minBars) {
      const sr = scanSrVol(
        barsFromRows(
          completedBars.map((b) => ({
            date: b.date,
            open: b.open ?? b.close,
            high: b.high ?? b.close,
            low: b.low ?? b.close,
            close: b.close,
            volume: b.volumeShares ?? null,
          })),
        ),
        quote?.latest ?? undefined,
      );
      if (sr.basisDate != null && sr.close != null) {
        const useLive =
          quote?.latest != null && Number.isFinite(quote.latest) && quote.latest > 0;
        base.supportResistance = {
          basisDate: sr.basisDate,
          reference: useLive ? (quote?.latest as number) : sr.close,
          referenceLabel: useLive ? "即時價" : "最新收盤",
          ohlc: sr.hasOhlc,
          support: sr.support,
          resistance: sr.resistance,
        };
      }
    }
  } catch {
    base.supportResistance = null;
  }

  // --- Institutional + margin ------------------------------------------
  try {
    const days = await focusInstDays(market, latestIso);
    if (days.length > 0) {
      const rows = days.map((d) => {
        const e = d.nets.get(symbol);
        return {
          date: d.date,
          netLots: e ? Math.round(e.net / 1000) : null,
        };
      });
      let streakBuy = 0;
      for (const r of rows) {
        if (r.netLots == null || r.netLots <= 0) break;
        streakBuy += 1;
      }
      let streakSell = 0;
      for (const r of rows) {
        if (r.netLots == null || r.netLots >= 0) break;
        streakSell += 1;
      }
      base.inst = {
        daysUsed: days.length,
        rows,
        streakBuy,
        streakSell,
        totalNetLots: rows.reduce((s, r) => s + (r.netLots ?? 0), 0),
      };
    }
  } catch {
    base.inst = null;
  }
  try {
    const rows = await focusMarginRows(latestIso);
    const row = rows.find((r) => r.code === symbol);
    if (row) {
      base.margin = {
        date: latestIso,
        todayLots: row.todayLots,
        deltaLots: row.deltaLots,
      };
    }
  } catch {
    base.margin = null;
  }

  // --- Per-stock model probability (same disclosed model as 排行） ----
  if (sessions.length >= 30) {
    const aligned = alignSeries(sessions);
    const entry = aligned.get(`${market}:${symbol}`);
    if (entry) {
      const pts = entry.pts.filter((p): p is HistStock => p != null);
      if (pts.length >= 21) {
        const st = streakOf(pts);
        base.model = {
          probability: stockProbability(pts),
          streakUp: st.up,
          streakDown: st.down,
          sessionsUsed: sessions.length,
        };
      }
    }
  }

  // --- News (stored MOPS major announcements for this stock) -------
  try {
    const rows = await loadMopsAnnouncements([symbol], { limit: 8 });
    base.news = rows.map((r) => ({
      date: r.date,
      time: r.time,
      subject: r.subject,
    }));
  } catch {
    base.news = [];
  }

  // --- Calendar events for this stock -----------------------------------
  try {
    const cal = await loadCalendar(ctx);
    base.events = cal.events.filter((e) => e.symbol === symbol);
  } catch {
    base.events = [];
  }

  base.ok = bars.length > 0 || quote != null;
  base.message = base.ok
    ? "深入區資料已更新"
    : "深入區資料暫時無法取得，請稍後重新整理。";
  return base;
}
