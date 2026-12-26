import {
  defineAction,
  type ActionsModule,
  z,
} from "./runtime";
import {
  SIGNAL_MARKET,
  TW_SIGNAL_MARKET,
  TW_SIGNAL_STOCKS,
  US_WATCH_STOCKS,
  completedUsBars,
  loadSignalRuleState,
  roundSignal,
  signalLightsCache,
  signalLightsResponse,
  signalRuleLabel,
  signalRuleStateOut,
  signalRuleStateOutOf,
  storeSignalLightIfMissing,
  type SignalLightsOut,
  type UsYearBar,
} from "./shared-international";
import {
  buildSignalLights,
  computeUsSignalLights,
} from "./international";
import * as schema from "./schema";
import {
  and,
  eq,
} from "drizzle-orm";
import {
  buildTwSignalLights,
  computeTwSignalLights,
  twSignalLightsCache,
} from "./market-signal-analysis";
import { fetchUsYearBars } from "./market-daily-bars";
import {
  SIGNAL_LIGHT_THRESHOLDS,
  barsFromRows,
  computeSignalLight,
} from "./engine";
import {
  SR_VOL_THRESHOLDS_OUT,
  backfillSignalLightDates,
  buildPatternScan,
  buildSignalReplay,
  buildSrVolScan,
  buildTwSignalReplay,
  computePatternScan,
  computeSrVolScan,
  emptySegment,
  evaluateSignalLightV2Adoption,
  loadLatestSignalReplayRun,
  loadSignalLightHistory,
  patternScanCache,
  patternScanResponse,
  segmentOut,
  signalBackfillResponse,
  signalLightHistoryResponse,
  signalReplayResponse,
  signalV2AdoptionResponse,
  srVolScanCache,
  srVolScanResponse,
  storePatternSignalIfMissing,
  storeSrVolSignalIfMissing,
  type PatternScanOut,
  type SignalBackfillOut,
  type SignalLightHistoryOut,
  type SignalReplayOut,
  type SignalV2AdoptionOut,
  type SrVolScanOut,
} from "./signal-lights";

export const routesSignals = {

  getSignalLights: defineAction({
    description:
      "Returns the 燈號 (signal light) for each of the 14 US watchlist tickers, computed live by the market-agnostic computeSignalLight engine from Yahoo Finance 1-year daily OHLCV bars: checks run in order — 抄底觀察 bottom_watch (oversold %b<0.15 / RSI<30 / K<20, plus a deep pullback, and not uptrend; an observation flag, never a buy signal), 避開 avoid (close < MA20 < MA60 with weak momentum and negative 20-day return; under an adopted v2 candidate it additionally needs downtrend continuation — 5-session return < 0 and/or a close below the prior 20-session closing low, per candidate), 買進 buy (all six trend/momentum conditions), otherwise 觀望 watch; fewer than 60 completed bars or a stale feed (newest completed bar over 6 days behind the New York date) honestly returns insufficient （資料不足） and never lights a lamp on old data. Each stock carries its basis session date (America/New_York), its rule version (v1, or v2 + candidate key once evaluateSignalLightV2Adoption has adopted one for the US market effective that session), the indicator snapshot and the per-condition pass/fail groups for the expandable UI; the response also carries the market's ruleState. Results are cached 10 minutes (INTL_CACHE_MS, like the other US reads); a freshly computed session's light is also written to signal_lights (stamped with its rule version) if no row exists yet. A ticker whose live bars fail or come back stale falls back to its latest stored signal_lights row within the freshness bound (basis date as stored, named in the message; such a round is not cached), so a feed hiccup never blanks the whole column. No sim account reads these.",
    request: z.object({}),
    response: signalLightsResponse,
    async handler(ctx): Promise<SignalLightsOut> {
      try {
        return await buildSignalLights(ctx);
      } catch {
        return {
          ok: false,
          message: "美股燈號暫時無法取得。",
          asOf: null,
          ruleState: signalRuleStateOutOf(
            await loadSignalRuleState(ctx, SIGNAL_MARKET),
          ),
          stocks: [],
        };
      }
    },
  }),

  updateSignalLights: defineAction({
    description:
      "Daily post-close writer for the 燈號 history (scheduled ~05:45 Asia/Taipei, after the US close): fetches Yahoo Finance 1-year daily bars for the 14 US watchlist tickers, computes each ticker's signal light from completed sessions only (intraday bars dropped; stale feeds skipped, never stored), and inserts one signal_lights row per ticker for its latest completed session when that (date, market, symbol) row does not exist yet, stamped with the rule version in force for that session (v1, or the adopted v2 candidate on/after its effective date) — a session's light, once stored, is never rewritten and v1/v2 rows never mix. Returns how many rows were written, the basis date and the rule state.",
    request: z.object({}),
    response: z.object({
      ok: z.boolean(),
      message: z.string(),
      asOf: z.string().nullable(),
      written: z.number(),
      // Total signal_lights rows stored for the basis date after
      // this run (newly written + already present from an earlier
      // same-day computation — the dedupe count).
      storedRows: z.number(),
      ruleState: signalRuleStateOut,
    }),
    async handler(ctx) {
      const ruleState = await loadSignalRuleState(ctx, SIGNAL_MARKET);
      if (ruleState.loadError) {
        // Skip today's write rather than stamp lights with the
        // wrong rule; the next run backfills the session.
        return {
          ok: false,
          message: `美股燈號未寫入：規則狀態查詢失敗（${ruleState.loadError}），生效規則未知，避免以錯誤規則寫入；下次更新會補上。`,
          asOf: null,
          written: 0,
          storedRows: 0,
          ruleState: signalRuleStateOutOf(ruleState),
        };
      }
      const computed = await computeUsSignalLights(ruleState);
      let written = 0;
      let computedCount = 0;
      let asOf: string | null = null;
      for (const entry of computed) {
        if (entry.stale || entry.result.light === "insufficient") continue;
        const rounded = roundSignal(entry.result);
        if (!rounded.date) continue;
        computedCount += 1;
        if (await storeSignalLightIfMissing(ctx, SIGNAL_MARKET, entry.symbol, rounded)) {
          written += 1;
        }
        if (asOf == null || rounded.date > asOf) asOf = rounded.date;
      }
      let storedRows = 0;
      if (asOf) {
        const db = ctx.db<typeof schema>();
        const rows = await db
          .select({ id: schema.signalLights.id })
          .from(schema.signalLights)
          .where(
            and(
              eq(schema.signalLights.date, asOf),
              eq(schema.signalLights.market, SIGNAL_MARKET),
            ),
          );
        storedRows = rows.length;
      }
      signalLightsCache.clear();
      if (written > 0) ctx.invalidateQueries();
      return {
        ok: computedCount > 0,
        message:
          computedCount > 0
            ? `美股燈號已更新（${signalRuleLabel(ruleState.activeRule)}）：基準日 ${asOf ?? ""}，${computedCount} 檔有燈號，本次新寫入 ${written} 列，歷史表該日共存 ${storedRows} 列（同日已存者去重跳過、不覆寫）。`
            : "美股燈號未寫入：資料不足或來源暫時無回應。",
        asOf,
        written,
        storedRows,
        ruleState: signalRuleStateOutOf(ruleState),
      };
    },
  }),

  backfillUsSignalLights: defineAction({
    description:
      "Backfills stored 燈號 history rows for one US watchlist symbol (default QQQ, added to the watchlist 2026-12-14 with no prior history): recomputes the v1 signal light for each completed session in the requested date range (default: every session the Yahoo Finance 1-year daily bars cover) from that session's own prefix of bars — no look-ahead, same engine and thresholds as the live lights — and inserts one signal_lights row per session (market US) only when that (date, market, symbol) row does not exist yet; existing rows are never rewritten. Sessions with fewer than 60 preceding bars stay empty and are reported as skipped, never fabricated. No schema change; after this runs, the daily ~05:45 updateSignalLights keeps writing each new session. Manual one-off call after deploy.",
    request: z.object({
      // US watchlist symbol to backfill; defaults to QQQ.
      symbol: z.string().optional(),
      // Inclusive YYYY-MM-DD bounds; default is the full range the
      // fetched bars cover.
      fromDate: z.string().optional(),
      toDate: z.string().optional(),
    }),
    response: z.object({
      ok: z.boolean(),
      message: z.string(),
      symbol: z.string(),
      name: z.string(),
      from: z.string().nullable(),
      to: z.string().nullable(),
      // Completed sessions inside the requested range.
      sessions: z.number(),
      // Rows newly inserted by this call.
      written: z.number(),
      // Sessions whose row already existed (skipped, not rewritten).
      alreadyStored: z.number(),
      // Sessions left empty for lack of 60 warm-up bars.
      skippedWarmup: z.number(),
    }),
    async handler(ctx, args) {
      const symbol = (args.symbol ?? "QQQ").toUpperCase();
      const def = US_WATCH_STOCKS.find((s) => s.symbol === symbol);
      const empty = {
        ok: false,
        message: "",
        symbol,
        name: def?.name ?? "",
        from: null as string | null,
        to: null as string | null,
        sessions: 0,
        written: 0,
        alreadyStored: 0,
        skippedWarmup: 0,
      };
      if (!def) {
        return {
          ...empty,
          message: `${symbol} 不在美股觀察名單（目前 ${US_WATCH_STOCKS.length} 檔），未回填。`,
        };
      }
      let bars: UsYearBar[] = [];
      try {
        bars = await fetchUsYearBars(symbol);
      } catch {
        bars = [];
      }
      // Only completed sessions count: today's bar is dropped
      // before the 16:00 ET close, exactly as the live lights do.
      const { bars: usable, stale } = completedUsBars(bars);
      if (stale || usable.length === 0) {
        return {
          ...empty,
          message: `${symbol}（${def.name}）日線來源暫時無回應或過期，未回填。`,
        };
      }
      const minBars = SIGNAL_LIGHT_THRESHOLDS.minBars;
      const from = args.fromDate ?? usable[0]?.date ?? null;
      const to = args.toDate ?? usable[usable.length - 1]?.date ?? null;
      let sessions = 0;
      let written = 0;
      let alreadyStored = 0;
      let skippedWarmup = 0;
      for (let i = 0; i < usable.length; i++) {
        const bar = usable[i];
        if (!bar || !from || !to) continue;
        if (bar.date < from || bar.date > to) continue;
        sessions += 1;
        if (i + 1 < minBars) {
          skippedWarmup += 1;
          continue;
        }
        const result = roundSignal(
          computeSignalLight(barsFromRows(usable.slice(0, i + 1))),
        );
        if (result.light === "insufficient" || result.date !== bar.date) {
          skippedWarmup += 1;
          continue;
        }
        if (
          await storeSignalLightIfMissing(ctx, SIGNAL_MARKET, symbol, result)
        ) {
          written += 1;
        } else {
          alreadyStored += 1;
        }
      }
      if (written > 0) {
        signalLightsCache.clear();
        ctx.invalidateQueries();
      }
      return {
        ok: sessions > 0,
        message:
          sessions > 0
            ? `${symbol}（${def.name}）燈號回填完成：${from}～${to} 共 ${sessions} 個交易日，本次新寫入 ${written} 列、已存 ${alreadyStored} 列跳過、暖機不足留空 ${skippedWarmup} 列（未補造）。`
            : `${symbol}（${def.name}）在 ${from ?? "—"}～${to ?? "—"} 沒有交易日，未寫入。`,
        symbol,
        name: def.name,
        from,
        to,
        sessions,
        written,
        alreadyStored,
        skippedWarmup,
      };
    },
  }),

  runSignalLightReplay: defineAction({
    description:
      "Phase 1b validation of the US signal-light rules (computeSignalLight v1): replays the light day by day over Yahoo Finance 1-year daily bars for the 14 US watchlist tickers (causal full-series indicators read day by day, no look-ahead) and scores it per research report §3.4 — buy: forward 5/20-session close up = right; avoid: forward close down = right; bottom_watch: a +5% close rebound within 10 sessions before any −5% break = right; watch is never scored. Returns per-ticker and total hit rates with sample counts, light distribution, flip counts (including flips attributable solely to the %b 1.05 cap — watch days where every other buy condition passed), buy signals' average forward returns, plus direction+expectancy dual-track scoring (per-leg mean forward P&L — buy 20-session average return, avoid's average avoided decline, bottom_watch rebound-trade average return — pooled per-signal expectancy and payoff ratio), and a 60/40 walk-forward over three pre-declared v2 structure candidates （避開加跌勢延續確認＋抄底反彈判定放寬； %b/RSI threshold values never change): selected on the in-sample segment by overall expectancy and compared untouched against the v1 baseline out-of-sample (beats v1 only when expectancy is strictly higher and combined direction is not lower), ending in a Phase 2 gate verdict judged by the four user-confirmed criteria (each scored light type has >= 10 samples; buy+avoid combined hit rate above 50% at 5 and 20 sessions and at least 55% at 20; the out-of-sample combined rate drops no more than 10pp versus in-sample and stays above 50%; the buy light's mean run is at least 3 sessions and bottom_watch's rebound hit rate is above 50%) — all four must pass, each is reported with its actual numbers and its own pass/fail — with each candidate's four-criteria pass count under the unchanged thresholds. The shipped SIGNAL_LIGHT_THRESHOLDS are never modified by this action, and a single replay never switches the daily writer (adoption is evaluateSignalLightV2Adoption's recorded decision). Tickers whose feed is missing or stale (newest completed bar over 6 days behind the New York date) report 資料不足 and are excluded from every aggregate. Cached 10 minutes like the other US reads; a freshly computed ok run is archived to signal_replay_runs with its execution time (cache hits and failed runs store nothing), so the latest conclusion stays readable via getLatestSignalReplayRuns without recomputing. With windowYears=3 it instead runs the diagnostic comparison: the identical engine, thresholds, scoring and 60/40 walk-forward over the last 3 calendar years of signal days (Yahoo daily bars fetched with ~120 warmup days before the window; warmup days feed indicators only), archived separately with window_years=3 — the Phase 2 verdict remains the 1-year run\u2019s, and even a 3-year pass opens no account and changes no threshold.",
    request: z.object({
      windowYears: z.union([z.literal(1), z.literal(3)]).optional(),
    }),
    response: signalReplayResponse,
    async handler(ctx, args): Promise<SignalReplayOut> {
      try {
        return await buildSignalReplay(ctx, args.windowYears ?? 1);
      } catch {
        return {
          ok: false,
          message: "燈號回放暫時無法執行，請稍後再試。",
          asOf: null,
          windowYears: args.windowYears ?? 1,
          diagnostic: (args.windowYears ?? 1) === 3,
          windowFrom: null,
          windowTo: null,
          executedAt: null,
          stocksOk: 0,
          stocksTotal: US_WATCH_STOCKS.length,
          totals: {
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
          },
          stocks: [],
          walkForward: {
            splitPct: 60,
            inFrom: null,
            inTo: null,
            outFrom: null,
            outTo: null,
            inSample: segmentOut(emptySegment()),
            outSample: segmentOut(emptySegment()),
            variants: [],
            structureCandidates: [],
            selectedCandidateKey: null,
            selectedBeatsV1Out: false,
            gate: "insufficient",
            gateTitle: "資料不足，無法判定",
            criteria: [],
            reasons: ["回放執行失敗，沒有可用的結果。"],
            proposals: [],
          },
          thresholds: {
            pctbBuyMin: SIGNAL_LIGHT_THRESHOLDS.pctBBuyMin,
            pctbBuyMax: SIGNAL_LIGHT_THRESHOLDS.pctBBuyMax,
            rsiBuyMin: SIGNAL_LIGHT_THRESHOLDS.rsiBuyMin,
            rsiBuyMax: SIGNAL_LIGHT_THRESHOLDS.rsiBuyMax,
            pctbBottomMax: SIGNAL_LIGHT_THRESHOLDS.pctBBottomMax,
          },
        };
      }
    },
  }),

  getTwSignalLights: defineAction({
    description:
      "Returns the 燈號 (signal light) for each of the Taiwan watchlist stocks — the Phase 3 selection pool is exactly the watchlist, nothing outside it — computed live by the same market-agnostic computeSignalLight engine and the same read-only SIGNAL_LIGHT_THRESHOLDS as the US lights, from daily OHLCV bars routed TWSE-first through the data-source layer (TWSE STOCK_DAY official bars for listed names, Yahoo Finance .TWO for TPEx names such as the bond ETFs, Yahoo fallback on a TWSE outage): checks run in the same order — 抄底觀察 bottom_watch (an observation flag, never a buy signal), 避開 avoid, 買進 buy, otherwise 觀望 watch. Only completed Taiwan sessions are used (today's bar counts only after the 13:30 Asia/Taipei close); fewer than 60 completed bars, a failed fetch, or a stale feed (newest completed bar over 14 calendar days behind the Taipei date — the bound is sized for the Lunar New Year closure) honestly returns insufficient （資料不足） and never lights a lamp on old data. Each stock carries its basis date (the Taiwan trading day), the indicator snapshot and the per-condition pass/fail groups for the expandable UI. Results are cached 10 minutes; a freshly computed session's light is also written to signal_lights with market TW (kept apart from the US rows, stamped with its rule version) if no row exists yet; each stock and the response carry the rule version/state (v1, or an adopted v2 candidate). A stock whose live bars fail or come back stale falls back to its latest stored signal_lights row within the 14-day freshness bound (basis date as stored, named in the message; such a round is not cached), and concurrent STOCK_DAY month fetches are deduped in flight across the 燈號/型態/支撐壓力 consumers, so a cold page open no longer storms the exchange and blanks the column. No sim account reads these lights.",
    request: z.object({}),
    response: signalLightsResponse,
    async handler(ctx): Promise<SignalLightsOut> {
      try {
        return await buildTwSignalLights(ctx);
      } catch {
        return {
          ok: false,
          message: "台股燈號暫時無法取得。",
          asOf: null,
          ruleState: signalRuleStateOutOf(
            await loadSignalRuleState(ctx, TW_SIGNAL_MARKET),
          ),
          stocks: [],
        };
      }
    },
  }),

  updateTwSignalLights: defineAction({
    description:
      "Daily post-close writer for the Taiwan 燈號 history (scheduled 14:05 Asia/Taipei, after the Taiwan close, on the same run as the daily quote refresh): fetches daily bars for the watchlist stocks through the Taiwan data-source routing layer (TWSE STOCK_DAY official bars for listed names, Yahoo Finance .TWO for TPEx names), computes each stock's signal light from completed Taiwan sessions only (the intraday bar is dropped before the 13:30 close; stale or missing feeds are skipped, never stored), and inserts one signal_lights row per stock with market TW for its latest completed session when that (date, market, symbol) row does not exist yet, stamped with the rule version in force for that session (v1, or the adopted v2 candidate on/after its effective date) — a session's light, once stored, is never rewritten, TW rows never mix with the US rows, and v1/v2 rows never mix. Returns how many rows were written, the basis date (the Taiwan trading day) and the rule state.",
    request: z.object({}),
    response: z.object({
      ok: z.boolean(),
      message: z.string(),
      asOf: z.string().nullable(),
      written: z.number(),
      // Total signal_lights rows stored for market TW on the basis
      // date after this run (newly written + already present from
      // an earlier same-day computation — the dedupe count).
      storedRows: z.number(),
      ruleState: signalRuleStateOut,
    }),
    async handler(ctx) {
      const ruleState = await loadSignalRuleState(ctx, TW_SIGNAL_MARKET);
      if (ruleState.loadError) {
        // Skip today's write rather than stamp lights with the
        // wrong rule; the next run backfills the session.
        return {
          ok: false,
          message: `台股燈號未寫入：規則狀態查詢失敗（${ruleState.loadError}），生效規則未知，避免以錯誤規則寫入；下次更新會補上。`,
          asOf: null,
          written: 0,
          storedRows: 0,
          ruleState: signalRuleStateOutOf(ruleState),
        };
      }
      const computed = await computeTwSignalLights(ruleState, ctx);
      let written = 0;
      let computedCount = 0;
      let asOf: string | null = null;
      for (const entry of computed) {
        if (entry.stale || entry.result.light === "insufficient") continue;
        const rounded = roundSignal(entry.result);
        if (!rounded.date) continue;
        computedCount += 1;
        if (
          await storeSignalLightIfMissing(
            ctx,
            TW_SIGNAL_MARKET,
            entry.symbol,
            rounded,
          )
        ) {
          written += 1;
        }
        if (asOf == null || rounded.date > asOf) asOf = rounded.date;
      }
      let storedRows = 0;
      if (asOf) {
        const db = ctx.db<typeof schema>();
        const rows = await db
          .select({ id: schema.signalLights.id })
          .from(schema.signalLights)
          .where(
            and(
              eq(schema.signalLights.date, asOf),
              eq(schema.signalLights.market, TW_SIGNAL_MARKET),
            ),
          );
        storedRows = rows.length;
      }
      twSignalLightsCache.clear();
      if (written > 0) ctx.invalidateQueries();
      return {
        ok: computedCount > 0,
        message:
          computedCount > 0
            ? `台股燈號已更新（${signalRuleLabel(ruleState.activeRule)}）：基準日 ${asOf ?? ""}，${computedCount} 檔有燈號，本次新寫入 ${written} 列，歷史表該日共存 ${storedRows} 列（同日已存者去重跳過、不覆寫）。`
            : "台股燈號未寫入：資料不足或來源暫時無回應。",
        asOf,
        written,
        storedRows,
        ruleState: signalRuleStateOutOf(ruleState),
      };
    },
  }),

  getPatternScan: defineAction({
    description:
      "Returns the 型態與背離掃描 for the Taiwan watchlist stocks: scanPatterns (engine.ts) over daily bars routed TWSE-first (STOCK_DAY official bars for listed names, Yahoo .TWO for TPEx names; the same source and completed-session guard as the Taiwan signal lights — today's bar counts only after the 13:30 close; a stale or missing feed yields no signals for that stock, never marks on old data). Three fact families: (1) K線型態 — bullish/bearish engulfing, doji, hammer / hanging man (same shape, named by the prior 10 sessions' drift), double bottom, head & shoulders top/bottom (counted only once price closes through the neckline), and unfilled gaps, occurring in the last 10 sessions (structural completions in the last 20); (2) divergences — price vs RSI(14) and price vs MACD DIF(12,26,9), bottom divergence = lower price swing low with a higher indicator swing low, top mirrored, the two swing points 10–20 sessions apart with the second recent; (3) 量價異常 — volume >= 2x the prior 20-session mean （爆量）, close up on below-mean volume （價漲量縮）, close down on above-mean volume （價跌量增）, in the last 5 sessions. Per kind only the most recent occurrence per stock is returned, each with its occurrence date and a one-line factual note carrying the qualifying numbers — facts only, no buy/sell advice. Two-point kinds (divergences, double bottoms) also carry anchorDate, the first swing point's date, so the focus page's K線圖 can mark both swing points. Stocks whose feed is effectively close-only (no real intraday range — the OTC bond ETFs) are scanned only for what closes can prove (close-pivot double bottom / head & shoulders, divergences, volume) and are flagged in scopes with ohlc=false; nothing is reconstructed for them. Results are cached 10 minutes; hits are also stored in pattern_signals for the basis date when missing.",
    request: z.object({}),
    response: patternScanResponse,
    async handler(ctx): Promise<PatternScanOut> {
      try {
        return await buildPatternScan(ctx);
      } catch {
        return {
          ok: false,
          message: "型態與背離掃描暫時無法取得。",
          asOf: null,
          signals: [],
          scopes: [],
        };
      }
    },
  }),

  updatePatternScan: defineAction({
    description:
      "Daily post-close writer for the 型態與背離掃描 history (scheduled 14:05 Asia/Taipei, after the Taiwan close, on the same run as the Taiwan signal-light update): recomputes scanPatterns for the watchlist stocks from TWSE-first routed daily bars (STOCK_DAY listed, Yahoo TPEx) (completed Taiwan sessions only; stale or missing feeds are skipped, never stored) and inserts one pattern_signals row per detected hit keyed by (basis_date, symbol, kind, signal_date) when that row does not exist yet — a stored scan result for a basis date is never rewritten. Returns the basis date, how many hits the fresh scan found, how many rows were newly written, and how many rows the history table holds for that basis date in total.",
    request: z.object({}),
    response: z.object({
      ok: z.boolean(),
      message: z.string(),
      asOf: z.string().nullable(),
      found: z.number(),
      written: z.number(),
      storedRows: z.number(),
    }),
    async handler(ctx) {
      const computed = await computePatternScan(ctx);
      let written = 0;
      let found = 0;
      let scanned = 0;
      let asOf: string | null = null;
      for (const entry of computed) {
        if (entry.stale || !entry.result || !entry.basisDate) continue;
        scanned += 1;
        if (asOf == null || entry.basisDate > asOf) asOf = entry.basisDate;
        for (const hit of entry.result.hits) {
          found += 1;
          if (
            await storePatternSignalIfMissing(
              ctx,
              entry.basisDate,
              entry.symbol,
              hit,
            )
          ) {
            written += 1;
          }
        }
      }
      let storedRows = 0;
      if (asOf) {
        const db = ctx.db<typeof schema>();
        const rows = await db
          .select({ id: schema.patternSignals.id })
          .from(schema.patternSignals)
          .where(eq(schema.patternSignals.basisDate, asOf));
        storedRows = rows.length;
      }
      patternScanCache.clear();
      if (written > 0) ctx.invalidateQueries();
      return {
        ok: scanned > 0,
        message:
          scanned > 0
            ? `型態與背離掃描已更新：基準日 ${asOf ?? ""}，${scanned} 檔完成掃描，共標出 ${found} 項，本次新寫入 ${written} 列，歷史表該基準日共存 ${storedRows} 列（同日已存者去重跳過、不覆寫）。`
            : "型態與背離掃描未寫入：資料不足或來源暫時無回應。",
        asOf,
        found,
        written,
        storedRows,
      };
    },
  }),

  getSrVolScan: defineAction({
    description:
      "Returns the 支撐壓力與波動提醒掃描 for the Taiwan watchlist stocks: scanSrVol (engine.ts) over daily bars routed TWSE-first (STOCK_DAY official bars for listed names, Yahoo .TWO for TPEx names; the same source and completed-session guard as the pattern scan — today's bar counts only after the 13:30 close; a stale or missing feed yields no facts for that stock). Support / resistance levels come from clustering the last 120 sessions' swing highs/lows (5-bar pivots, prices within 1.5% of a cluster median join it, the level is the cluster median; a clustered level needs >= 2 pivots, with the nearest single-touch cluster as fallback). Two fact families, each dated to the latest completed session with a one-line note carrying value + threshold: (1) 支撐壓力 — close breaks below a clustered support / above a clustered resistance, judged against levels computed from the bars BEFORE that session (no look-ahead); (2) 波動 — |close vs MA20| >= 8% （乖離過大）, Bollinger (20, 2σ) bandwidth at/below its 120-session 10th percentile （壓縮） or at/above the 90th （擴張）, ATR(14) >= 1.5x its 120-session median （波動放大）, close drawdown from the 60-session high <= -10%. The response also carries every stock's nearest support / resistance (price, touches, last pivot date, signed distance % vs the latest close) and its indicator values. Stocks whose feed is effectively close-only (the OTC bond ETFs) run everything closes can prove and skip only the ATR fact; nothing is reconstructed. Facts only, no buy/sell advice. Results are cached 10 minutes; hits are also stored in sr_vol_signals for the basis date when missing.",
    request: z.object({}),
    response: srVolScanResponse,
    async handler(ctx): Promise<SrVolScanOut> {
      try {
        return await buildSrVolScan(ctx);
      } catch {
        return {
          ok: false,
          message: "支撐壓力與波動掃描暫時無法取得。",
          asOf: null,
          thresholds: SR_VOL_THRESHOLDS_OUT,
          signals: [],
          stocks: [],
        };
      }
    },
  }),

  updateSrVolScan: defineAction({
    description:
      "Daily post-close writer for the 支撐壓力與波動提醒 history (scheduled 14:05 Asia/Taipei, after the Taiwan close, on the same run as the pattern scan): recomputes scanSrVol for the watchlist stocks from TWSE-first routed daily bars (STOCK_DAY listed, Yahoo TPEx) (completed Taiwan sessions only; stale or missing feeds are skipped, never stored) and inserts one sr_vol_signals row per detected fact keyed by (basis_date, symbol, kind, signal_date) when that row does not exist yet — a stored scan result for a basis date is never rewritten. Returns the basis date, how many facts the fresh scan found, how many rows were newly written, and how many rows the history table holds for that basis date in total.",
    request: z.object({}),
    response: z.object({
      ok: z.boolean(),
      message: z.string(),
      asOf: z.string().nullable(),
      found: z.number(),
      written: z.number(),
      storedRows: z.number(),
    }),
    async handler(ctx) {
      const computed = await computeSrVolScan(ctx);
      let written = 0;
      let found = 0;
      let scanned = 0;
      let asOf: string | null = null;
      for (const entry of computed) {
        if (entry.stale || !entry.result || !entry.basisDate) continue;
        scanned += 1;
        if (asOf == null || entry.basisDate > asOf) asOf = entry.basisDate;
        for (const hit of entry.result.hits) {
          found += 1;
          if (
            await storeSrVolSignalIfMissing(
              ctx,
              entry.basisDate,
              entry.symbol,
              hit,
            )
          ) {
            written += 1;
          }
        }
      }
      let storedRows = 0;
      if (asOf) {
        const db = ctx.db<typeof schema>();
        const rows = await db
          .select({ id: schema.srVolSignals.id })
          .from(schema.srVolSignals)
          .where(eq(schema.srVolSignals.basisDate, asOf));
        storedRows = rows.length;
      }
      srVolScanCache.clear();
      if (written > 0) ctx.invalidateQueries();
      return {
        ok: scanned > 0,
        message:
          scanned > 0
            ? `支撐壓力與波動掃描已更新：基準日 ${asOf ?? ""}，${scanned} 檔完成掃描，共標出 ${found} 項，本次新寫入 ${written} 列，歷史表該基準日共存 ${storedRows} 列（同日已存者去重跳過、不覆寫）。`
            : "支撐壓力與波動掃描未寫入：資料不足或來源暫時無回應。",
        asOf,
        found,
        written,
        storedRows,
      };
    },
  }),

  runTwSignalLightReplay: defineAction({
    description:
      "Phase 3 validation of the Taiwan signal-light rules: the identical replay as runSignalLightReplay (same computeSignalLight v1, same read-only SIGNAL_LIGHT_THRESHOLDS, same research-report §3.4 scoring — buy: forward 5/20-session close up = right; avoid: forward close down = right; bottom_watch: a +5% close rebound within 10 sessions before any −5% break = right; watch never scored — plus the same direction+expectancy dual-track scoring and the same 60/40 walk-forward over the three pre-declared v2 structure candidates selected in-sample by expectancy and compared untouched against the v1 baseline out-of-sample), run over TWSE-first routed daily bars (STOCK_DAY listed, Yahoo .TWO TPEx) for the Taiwan watchlist stocks, causal full-series indicators read day by day with no look-ahead. The gate verdict applies the same four user-confirmed criteria as Phase 1b (each scored light type >= 10 samples; buy+avoid combined hit rate above 50% at 5 and 20 sessions and at least 55% at 20; the out-of-sample combined rate drops no more than 10pp versus in-sample and stays above 50%; the buy light's mean run is at least 3 sessions and bottom_watch's rebound hit rate is above 50%) — all four must pass, each reported with its actual numbers and its own pass/fail, and the banner reads 通過：可進選股帳戶 or 未通過：不進選股帳戶 naming the failed criteria. No selection sim account is created by this action either way, the shipped thresholds are never modified, and a single replay never switches the daily writer. Stocks whose feed is missing or stale report 資料不足 and are excluded from every aggregate. Cached 10 minutes like the US replay; a freshly computed ok run is archived to signal_replay_runs with its execution time (cache hits and failed runs store nothing), so the latest conclusion stays readable via getLatestSignalReplayRuns without recomputing. With windowYears=3 it instead runs the diagnostic comparison: the identical engine, thresholds, scoring and 60/40 walk-forward over the last 3 calendar years of signal days (STOCK_DAY 42 monthly reports for listed names, Yahoo .TWO long history for TPEx names, fetched with indicator warmup before the window; warmup days feed indicators only), archived separately with window_years=3 — the 選股帳戶 verdict remains the 1-year run\u2019s, and even a 3-year pass opens no account and changes no threshold.",
    request: z.object({
      windowYears: z.union([z.literal(1), z.literal(3)]).optional(),
    }),
    response: signalReplayResponse,
    async handler(ctx, args): Promise<SignalReplayOut> {
      try {
        return await buildTwSignalReplay(ctx, args.windowYears ?? 1);
      } catch {
        return {
          ok: false,
          message: "台股燈號回放暫時無法執行，請稍後再試。",
          asOf: null,
          windowYears: args.windowYears ?? 1,
          diagnostic: (args.windowYears ?? 1) === 3,
          windowFrom: null,
          windowTo: null,
          executedAt: null,
          stocksOk: 0,
          stocksTotal: TW_SIGNAL_STOCKS.length,
          totals: {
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
          },
          stocks: [],
          walkForward: {
            splitPct: 60,
            inFrom: null,
            inTo: null,
            outFrom: null,
            outTo: null,
            inSample: segmentOut(emptySegment()),
            outSample: segmentOut(emptySegment()),
            variants: [],
            structureCandidates: [],
            selectedCandidateKey: null,
            selectedBeatsV1Out: false,
            gate: "insufficient",
            gateTitle: "資料不足，無法判定",
            criteria: [],
            reasons: ["回放執行失敗，沒有可用的結果。"],
            proposals: [],
          },
          thresholds: {
            pctbBuyMin: SIGNAL_LIGHT_THRESHOLDS.pctBBuyMin,
            pctbBuyMax: SIGNAL_LIGHT_THRESHOLDS.pctBBuyMax,
            rsiBuyMin: SIGNAL_LIGHT_THRESHOLDS.rsiBuyMin,
            rsiBuyMax: SIGNAL_LIGHT_THRESHOLDS.rsiBuyMax,
            pctbBottomMax: SIGNAL_LIGHT_THRESHOLDS.pctBBottomMax,
          },
        };
      }
    },
  }),

  getSignalLightHistory: defineAction({
    description:
      "Read-only history of the stored 燈號 (signal_lights) for one market (US = the 14 US watchlist tickers, TW = the Taiwan watchlist pool): per stock the stored daily lights oldest-first (date, light, rule version/candidate key, snapshot close), the flip events between consecutive stored sessions (flagging flips that coincide with a v1->v2 switch), and the current run (latest light and version, its date, how many stored sessions it has held without crossing a version change); plus the market's ruleState; plus a per-date coverage summary against the current pool naming any missing symbols, so a partial day is visible as partial. Reads only what the daily writers stored — never recomputes a light and never writes. bottom_watch （抄底觀察） remains an observation flag, not a buy signal.",
    request: z.object({ market: z.enum(["US", "TW"]) }),
    response: signalLightHistoryResponse,
    async handler(ctx, args): Promise<SignalLightHistoryOut> {
      return loadSignalLightHistory(ctx, args.market);
    },
  }),

  backfillSignalLightDate: defineAction({
    description:
      "Fills the missing signal_lights rows for one or more past session dates in one market (US/TW) by recomputing each missing pool stock's 燈號 from the real daily bars ending that day (prefix computation, no look-ahead; TWSE-first routed bars for TW, Yahoo Finance for US — the same sources and computeSignalLight engine as the live lights, thresholds unchanged). Only missing rows are inserted, stamped with the rule version in force for that date (pre-adoption gaps stay v1); existing rows are never rewritten. A stock whose bars do not cover the date or lack 60 bars of history stays missing and is reported with its reason — nothing is fabricated. Idempotent: a complete date writes nothing. Used to repair the 2026-12-08 Taiwan gap (only 13 of the pool were stored that day) and the missing 7805 row on 2026-12-09.",
    request: z.object({
      market: z.enum(["US", "TW"]),
      dates: z
        .array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/))
        .min(1)
        .max(7),
    }),
    response: signalBackfillResponse,
    async handler(ctx, args): Promise<SignalBackfillOut> {
      return backfillSignalLightDates(ctx, args.market, args.dates);
    },
  }),

  getLatestSignalReplayRuns: defineAction({
    description:
      "Returns the most recent archived 燈號回放 run for each market (us = Phase 1b, tw = Phase 3) from signal_replay_runs — the full stored result including the four gate criteria, the verdict and the execution time — or null for a market with no archived run yet. us/tw are the 1-year gate-judging runs; us3y/tw3y are the separately archived 3-year diagnostic comparisons (window_years=3), which never replace the 1-year verdict. Also returns each market's v2 adoption ruleState. Read-only; lets the 成績 page and the replay tabs show the latest conclusion without recomputing. A stored pass never opens a sim account by itself (Phase 2 remains not entered until separately decided).",
    request: z.object({}),
    response: z.object({
      us: signalReplayResponse.nullable(),
      tw: signalReplayResponse.nullable(),
      us3y: signalReplayResponse.nullable(),
      tw3y: signalReplayResponse.nullable(),
      // Per-market v2 adoption decision / rule in force.
      usRuleState: signalRuleStateOut,
      twRuleState: signalRuleStateOut,
    }),
    async handler(ctx) {
      const [us, tw, us3y, tw3y, usRuleState, twRuleState] =
        await Promise.all([
          loadLatestSignalReplayRun(ctx, SIGNAL_MARKET, 1),
          loadLatestSignalReplayRun(ctx, TW_SIGNAL_MARKET, 1),
          loadLatestSignalReplayRun(ctx, SIGNAL_MARKET, 3),
          loadLatestSignalReplayRun(ctx, TW_SIGNAL_MARKET, 3),
          loadSignalRuleState(ctx, SIGNAL_MARKET),
          loadSignalRuleState(ctx, TW_SIGNAL_MARKET),
        ]);
      return {
        us,
        tw,
        us3y,
        tw3y,
        usRuleState: signalRuleStateOutOf(usRuleState),
        twRuleState: signalRuleStateOutOf(twRuleState),
      };
    },
  }),

  evaluateSignalLightV2Adoption: defineAction({
    description:
      "One-shot v2 structure-candidate adoption evaluation for the 燈號 rules (run once post-submit, idempotent): reruns all four replays fresh and archived — US and Taiwan, 1-year and 3-year windows — each scoring the v1 baseline plus the three pre-declared v2 candidates （避開加跌勢延續確認：近 5 日仍跌／跌破前 20 日低點／動能＋趨勢雙確認；抄底反彈判定放寬：窗口 15 日／容忍破 −7.5%／雙放寬；SIGNAL_LIGHT_THRESHOLDS %b/RSI values never change) with direction + expectancy dual-track scoring. Per market, the candidate selected on the 1-year in-sample segment (highest overall expectancy) is adopted as that market's v2 only when it beats v1 out-of-sample in BOTH windows (expectancy strictly higher, combined buy+avoid 20-session hit rate not lower, each leg >= 10 scored); adopted v2 takes effect for daily signal_lights writes from the session after the decision, with rule_version/candidate_key stamped per row and v1 history never rewritten or mixed. Otherwise the decision records 維持 v1. Once both markets are decided, rerunning returns the recorded decision without recomputing. Phase 2 / 選股帳戶 four gate thresholds are unchanged and no account is opened either way. Returns each market's decision plus direction + expectancy summaries of all four reruns and every candidate's out-of-sample comparison against v1.",
    request: z.object({}),
    response: signalV2AdoptionResponse,
    async handler(ctx): Promise<SignalV2AdoptionOut> {
      return evaluateSignalLightV2Adoption(ctx);
    },
  }),

  completeSignalLights: defineAction({
    description:
      "One-shot completion of the 燈號 feature (run once post-submit, idempotent): backfills the missing Taiwan signal_lights rows for 2026-12-08 and 2026-12-09 from the real daily bars (insert-missing only, existing rows untouched, unrecoverable stocks reported), then archives a first US (Phase 1b) and Taiwan (Phase 3) replay conclusion to signal_replay_runs for any market that has none stored yet, so the 成績 page shows the latest gate verdict and execution time immediately. Markets with an archived run are skipped — re-running never duplicates conclusions or rewrites history. Thresholds unchanged; a stored pass opens no sim account (Phase 2 remains not entered).",
    request: z.object({}),
    response: z.object({
      ok: z.boolean(),
      message: z.string(),
      backfill: signalBackfillResponse,
      usGate: z.string().nullable(),
      twGate: z.string().nullable(),
      usExecutedAt: z.string().nullable(),
      twExecutedAt: z.string().nullable(),
    }),
    async handler(ctx) {
      const backfill = await backfillSignalLightDates(ctx, TW_SIGNAL_MARKET, [
        "2026-12-08",
        "2026-12-09",
      ]);
      let us = await loadLatestSignalReplayRun(ctx, SIGNAL_MARKET);
      if (!us) {
        const run = await buildSignalReplay(ctx);
        us = run.ok ? run : null;
      }
      let tw = await loadLatestSignalReplayRun(ctx, TW_SIGNAL_MARKET);
      if (!tw) {
        const run = await buildTwSignalReplay(ctx);
        tw = run.ok ? run : null;
      }
      return {
        ok: backfill.ok && us != null && tw != null,
        message: `${backfill.message} 美股回放結論：${us ? `${us.walkForward.gateTitle}（執行時間 ${us.executedAt ?? "—"}）` : "未能存檔（資料不足或來源無回應）"}；台股回放結論：${tw ? `${tw.walkForward.gateTitle}（執行時間 ${tw.executedAt ?? "—"}）` : "未能存檔（資料不足或來源無回應）"}。`,
        backfill,
        usGate: us?.walkForward.gateTitle ?? null,
        twGate: tw?.walkForward.gateTitle ?? null,
        usExecutedAt: us?.executedAt ?? null,
        twExecutedAt: tw?.executedAt ?? null,
      };
    },
  }),

  completeSignalReplayDiagnostic3y: defineAction({
    description:
      "One-shot diagnostic long-window rerun of the 燈號回放 (run once post-submit, idempotent): for each market (US Phase 1b pool, TW Phase 3 pool) with no archived 3-year diagnostic run yet, runs the identical replay — same computeSignalLight engine, read-only SIGNAL_LIGHT_THRESHOLDS, research-report §3.4 scoring and 60/40 walk-forward — over the last 3 calendar years of signal days (US: Yahoo Finance daily bars; TW: TWSE STOCK_DAY official monthly reports for listed names, Yahoo .TWO for TPEx names; bars fetched with indicator warmup before the window, warmup days never counted as signal days, causal full-series indicators with no look-ahead) and archives it to signal_replay_runs with window_years=3, separately from the 1-year gate conclusion, which it never overwrites or replaces. Markets that already have a diagnostic run are skipped and their stored conclusion is reported. Even a 3-year pass on all four criteria opens no sim account, does not enter Phase 2 / 選股帳戶 and changes no threshold — the verdict remains the 1-year run's. Returns each market's diagnostic gate title, execution time, signal-day window and the four criteria with their actual numbers.",
    request: z.object({}),
    response: z.object({
      ok: z.boolean(),
      message: z.string(),
      usGate: z.string().nullable(),
      twGate: z.string().nullable(),
      usExecutedAt: z.string().nullable(),
      twExecutedAt: z.string().nullable(),
      usWindow: z.string().nullable(),
      twWindow: z.string().nullable(),
      usCriteria: z.array(
        z.object({
          key: z.string(),
          title: z.string(),
          pass: z.boolean(),
          detail: z.string(),
        }),
      ),
      twCriteria: z.array(
        z.object({
          key: z.string(),
          title: z.string(),
          pass: z.boolean(),
          detail: z.string(),
        }),
      ),
    }),
    async handler(ctx) {
      // Both markets in parallel (Yahoo vs TWSE STOCK_DAY — no
      // shared bottleneck), each fault-isolated: one market
      // failing never loses the other's archived diagnostic.
      const runMarket = async (
        market: "US" | "TW",
      ): Promise<SignalReplayOut | null> => {
        try {
          const stored = await loadLatestSignalReplayRun(ctx, market, 3);
          if (stored) return stored;
          const run =
            market === "US"
              ? await buildSignalReplay(ctx, 3)
              : await buildTwSignalReplay(ctx, 3);
          return run.ok ? run : null;
        } catch {
          return null;
        }
      };
      const [us, tw] = await Promise.all([
        runMarket(SIGNAL_MARKET),
        runMarket(TW_SIGNAL_MARKET),
      ]);
      const windowOf = (run: SignalReplayOut | null) =>
        run
          ? `${run.windowFrom ?? "—"} – ${run.windowTo ?? run.asOf ?? "—"}（${run.totals.days} 個燈號日，${run.stocksOk}／${run.stocksTotal} 檔）`
          : null;
      return {
        ok: us != null && tw != null,
        message: `美股近 3 年診斷對照：${us ? `${us.walkForward.gateTitle}（燈號日 ${windowOf(us)}，執行時間 ${us.executedAt ?? "—"}）` : "未能存檔（資料不足或來源無回應）"}；台股近 3 年診斷對照：${tw ? `${tw.walkForward.gateTitle}（燈號日 ${windowOf(tw)}，執行時間 ${tw.executedAt ?? "—"}）` : "未能存檔（資料不足或來源無回應）"}。診斷結果不作為進 Phase 2／選股帳戶的判定，判定仍以近 1 年版存檔結論為準。`,
        usGate: us?.walkForward.gateTitle ?? null,
        twGate: tw?.walkForward.gateTitle ?? null,
        usExecutedAt: us?.executedAt ?? null,
        twExecutedAt: tw?.executedAt ?? null,
        usWindow: windowOf(us),
        twWindow: windowOf(tw),
        usCriteria: us?.walkForward.criteria ?? [],
        twCriteria: tw?.walkForward.criteria ?? [],
      };
    },
  }),
} satisfies ActionsModule;
