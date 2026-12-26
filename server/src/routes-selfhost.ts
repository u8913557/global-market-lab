// Self-hosted-only actions: the five actions with no Space
// counterpart, concentrated here so shared routes-* modules stay
// diffable against the Space originals (see docs/sync-map.json,
// classification selfhost-only). Dispositions (2026-12-26 alignment):
// backfillUsSignalLights is a manual one-off backfill tool, never
// scheduled; getHoldingQuotes / getTodayMarket /
// getSimAccountArchives are legacy read-only entrances already
// covered by wider page actions (client uses none of them);
// restartMantraAccount is a legacy compatibility entrance for the
// same implementation restartSimAccount reaches with
// accountKey=mantra. None are added to Space. actions.ts inserts
// each back at its historical position, so the aggregated action
// name order is unchanged.
import {
  defineAction,
  type ActionsModule,
  z,
} from "./runtime";
import {
  loadMarketPredictions,
  predictionOut,
  simArchiveKey,
} from "./market-runtime";
import {
  ensurePortfolioState,
  latestQuoteBySymbol,
  loadMarket,
  marketOut,
  quoteOut,
  taipeiNowParts,
} from "./shared-market-runtime";
import {
  SIGNAL_MARKET,
  US_WATCH_STOCKS,
  completedUsBars,
  roundSignal,
  signalLightsCache,
  storeSignalLightIfMissing,
  type UsYearBar,
} from "./shared-international";
import { fetchUsYearBars } from "./market-daily-bars";
import {
  SIGNAL_LIGHT_THRESHOLDS,
  barsFromRows,
  computeSignalLight,
} from "./engine";
import {
  restartMantraAccount,
  simTradeOut,
} from "./simulation-engine";
import * as schema from "./schema";
import {
  and,
  desc,
  eq,
  or,
} from "drizzle-orm";

export const routesSelfhost = {
  getHoldingQuotes: defineAction({
    description: "Reads cached stock and index quotes for the holdings page.",
    request: z.object({}),
    response: z.object({ quotes: z.array(quoteOut), indexQuote: quoteOut.nullable() }),
    async handler(ctx) {
      const quotes = await latestQuoteBySymbol(ctx);
      const indexQuote = quotes.get("t00") ?? null;
      quotes.delete("t00");
      quotes.delete("o00");
      return { quotes: [...quotes.values()], indexQuote };
    },
  }),

  getTodayMarket: defineAction({
    description: "Reads the cached Taiwan indices and market snapshot for the Today page.",
    request: z.object({}),
    response: z.object({
      indexQuote: quoteOut.nullable(),
      otcIndexQuote: quoteOut.nullable(),
      market: marketOut.nullable(),
      predictions: z.array(predictionOut),
    }),
    async handler(ctx) {
      const quotes = await latestQuoteBySymbol(ctx);
      return {
        indexQuote: quotes.get("t00") ?? null,
        otcIndexQuote: quotes.get("o00") ?? null,
        market: await loadMarket(ctx),
        predictions: await loadMarketPredictions(ctx),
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

  restartMantraAccount: defineAction({
    description: "Archives the original mantra simulation account and starts the comparison account after explicit confirmation. The generation must match the current era; the archive/restart itself is the shared restartMantraAccount implementation (same path as restartSimAccount with accountKey mantra).",
    request: z.object({ generation: z.number().int().positive(), confirmed: z.literal(true) }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      const state = await ensurePortfolioState(ctx);
      if (state.era !== args.generation) {
        return {
          ok: false,
          message: "重新開局未完成：帳戶世代不符，請重新整理後確認帳戶狀態。",
        };
      }
      const restarted = await restartMantraAccount(ctx, taipeiNowParts().today);
      if (restarted.ok) ctx.invalidateQueries();
      return restarted;
    },
  }),

  getSimAccountArchives: defineAction({
    description: "Lists the archived generations and preserved trades of a simulation account.",
    request: z.object({ accountKey: z.enum(["mantra", "gp_model", "ma_cross", "dca", "buyhold", "weekly", "hht", "bbands", "channel"]) }),
    response: z.array(z.object({
      id: z.number(), generation: z.number(), startDate: z.string(), endDate: z.string(),
      openingTotal: z.number(), finalTotal: z.number(), trades: z.array(simTradeOut),
    })),
    handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      if (args.accountKey === "mantra") {
        return db.select().from(schema.mantraArchives).orderBy(desc(schema.mantraArchives.era)).all()
          .map((archive) => ({
            id: archive.id,
            generation: archive.era,
            startDate: archive.startDate,
            endDate: archive.endDate,
            openingTotal: archive.openingTotal,
            finalTotal: archive.finalTotalAssets,
            trades: db.select().from(schema.portfolioTrades)
              .where(eq(schema.portfolioTrades.era, archive.era))
              .orderBy(desc(schema.portfolioTrades.id)).all()
              .map((trade) => ({
                id: trade.id, date: trade.date, checkpoint: "",
                symbol: trade.symbol, name: trade.name, side: trade.side,
                shares: trade.shares, price: trade.price, amount: trade.amount,
                commission: 0, tax: 0, referencePrice: null, slippageBps: 0,
                slippageAmount: 0, cashAfter: trade.cashAfter,
                realizedPnl: trade.realizedPnl, signal: trade.mantra,
                note: trade.note,
              })),
          }));
      }
      const archives = db.select().from(schema.simAccountArchives)
        .where(eq(schema.simAccountArchives.accountKey, args.accountKey))
        .orderBy(desc(schema.simAccountArchives.era)).all();
      return archives.map((archive) => ({
        id: archive.id,
        generation: archive.era,
        startDate: archive.startDate,
        endDate: archive.endDate,
        openingTotal: archive.openingTotal,
        finalTotal: archive.finalTotalAssets,
        // Current storage keeps trades under the account key split
        // by era; legacy self-hosted rows moved them under
        // archive:<id>. Accept both.
        trades: db.select().from(schema.simTrades)
          .where(or(
            and(
              eq(schema.simTrades.accountKey, args.accountKey),
              eq(schema.simTrades.era, archive.era),
            ),
            eq(schema.simTrades.accountKey, simArchiveKey(archive.id)),
          ))
          .orderBy(desc(schema.simTrades.id)).all()
          .map((trade) => ({
            id: trade.id, date: trade.date, checkpoint: trade.checkpoint,
            symbol: trade.symbol, name: trade.name, side: trade.side,
            shares: trade.shares, price: trade.price, amount: trade.amount,
            commission: trade.commission, tax: trade.tax,
            referencePrice: trade.referencePrice,
            slippageBps: trade.slippageBps,
            slippageAmount: trade.slippageAmount,
            cashAfter: trade.cashAfter, realizedPnl: trade.realizedPnl,
            signal: trade.signal, note: trade.note,
          })),
      }));
    },
  }),

} satisfies ActionsModule;
