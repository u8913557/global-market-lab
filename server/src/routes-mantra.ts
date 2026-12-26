import {
  defineAction,
  type ActionsModule,
  z,
} from "./runtime";
import {
  deleteDayResponse,
  openingHoldingsResponse,
  portfolioTradeRequest,
  portfolioTradeResponse,
  recordDayResponse,
  recordImprovedMantraResponse,
  resetPortfolioResponse,
} from "./focus-market";
import {
  executeBuy,
  executeSell,
  quoteTradeGateError,
} from "./market-runtime";
import {
  STARTING_CASH,
  ensurePortfolioState,
} from "./shared-market-runtime";
import * as schema from "./schema";
import {
  and,
  eq,
} from "drizzle-orm";
import {
  handleRecordDay,
  recordDayRequest,
  handleRecordOpeningHoldings,
  recordOpeningHoldingsRequest,
} from "./services/calendar-portfolio-handler";


export const routesMantra = {

  // 觸發方式：代理寫入（口訣模擬交易由代理依判定記錄，UI 無表單）。UI 未呼叫（P1 盤點，見 docs/action-triggers.md）。
  recordPortfolioTrade: defineAction({
    description:
      "Executes one paper trade against the cash portfolio (any watchlist stock). Buys are paid from cash, whole lots only — no odd-lot buys: shares default to 1,000 (1 lot); a whole-lot count is rounded down to whole lots and to what the cash affords; if cash cannot afford 1 lot the buy is 0 shares (ok=false); a non-lot count is rejected (ok=false). Zero fees; long-only. No day trading: shares bought on the trade date cannot be sold that same day (server-enforced). Sells: for the 16 core holdings only shares above the 1-lot minimum are sold — the minimum applies once a position exists (a position established by buying); for the picks (the non-core watchlist names — the current watchlist minus the 16 core holdings, derived dynamically so the pool follows watchlist additions/removals, ETFs included) a sell liquidates the pick's sellable holding and frees its slot when nothing remains. At most 10 pick stocks at once (pool and slots widened 2026-12-10 by user decision). Freshness gate (2026-12-23): a trade dated today is refused with ok=false and the stale/missing-quote reason when the anchor quote is stale (intraday trade date before today or lagging over 5 minutes), the symbol has no quote dated today, or the session has not opened — refreshQuote first and only judge/trade on its fresh verdict; historical records dated before today are never blocked. Returns ok=false with a message when the trade cannot execute.",
    request: portfolioTradeRequest,
    response: portfolioTradeResponse,
    async handler(
      ctx,
      args,
    ): Promise<z.infer<typeof portfolioTradeResponse>> {
      // Freshness gate: a trade dated today executes only on a
      // fresh quote (see quoteTradeGateError). Historical records
      // (date < today) are never blocked or rewritten.
      const gateError = await quoteTradeGateError(ctx, {
        date: args.date,
        symbol: args.symbol,
      });
      if (gateError) {
        const state = await ensurePortfolioState(ctx);
        return { ok: false, message: gateError, cash: state.cash, trade: null };
      }
      const result =
        args.side === "buy"
          ? await executeBuy(ctx, args)
          : await executeSell(ctx, args);
      const state = await ensurePortfolioState(ctx);
      if (result.ok) ctx.invalidateQueries();
      return {
        ok: result.ok,
        message: result.message,
        cash: state.cash,
        trade: result.trade,
      };
    },
  }),

  // 觸發方式：代理寫入（開局持股授予，UI 無表單）。UI 未呼叫（P1 盤點，見 docs/action-triggers.md）。
  recordOpeningHoldings: defineAction({
    description:
      "Grants the portfolio's opening holdings for one date: each listed stock becomes a position at the given cost price WITHOUT deducting cash (starting holdings), and a matching history row is recorded with the cash balance unchanged. Runs only when the portfolio has no positions and no trades yet; otherwise returns ok=false and changes nothing.",
    request: recordOpeningHoldingsRequest,
    response: openingHoldingsResponse,
    async handler(ctx, args) {
      return handleRecordOpeningHoldings(ctx, args);
    },
  }),

  // 觸發方式：代理寫入（改良口訣記錄，UI 無表單）。UI 未呼叫（P1 盤點，見 docs/action-triggers.md）。
  recordImprovedMantra: defineAction({
    description:
      "Records one improved mantra induced from the simulation data (per-mantra hit rates and per-signal paper P/L), with an optional note on the data basis. Intended to stay unused until a few weeks of data have accumulated.",
    request: z.object({
      text: z.string().min(1).max(2000),
      note: z.string().max(2000).nullable().optional(),
    }),
    response: recordImprovedMantraResponse,
    async handler(
      ctx,
      args,
    ): Promise<z.infer<typeof recordImprovedMantraResponse>> {
      const db = ctx.db<typeof schema>();
      const inserted = await db
        .insert(schema.improvedMantras)
        .values({ text: args.text, note: args.note ?? null })
        .returning({ id: schema.improvedMantras.id });
      const row = inserted[0];
      if (!row) throw new Error("recordImprovedMantra: insert returned no rows");
      ctx.invalidateQueries();
      return { ok: true as const, id: row.id };
    },
  }),

  // 觸發方式：代理寫入・破壞性（刪除全部口訣部位與交易、現金回復 NT$1,000,000；每日紀錄不動。執行前須使用者明確指示）。UI 未呼叫（P1 盤點，見 docs/action-triggers.md）。
  resetPortfolio: defineAction({
    description:
      "Resets the cash paper portfolio: deletes all positions and portfolio trades and restores the cash balance to the NT$1,000,000 starting amount. Daily records are not touched.",
    request: z.object({}),
    response: resetPortfolioResponse,
    async handler(ctx): Promise<z.infer<typeof resetPortfolioResponse>> {
      const db = ctx.db<typeof schema>();
      await ensurePortfolioState(ctx);
      await db.delete(schema.portfolioTrades);
      await db.delete(schema.positions);
      await db
        .update(schema.portfolioState)
        .set({ cash: STARTING_CASH, updatedAt: new Date() })
        .where(eq(schema.portfolioState.id, 1));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  // 觸發方式：代理寫入（每日口訣判定紀錄，UI 無表單）。UI 未呼叫（P1 盤點，見 docs/action-triggers.md）。
  recordDay: defineAction({
    description:
      "Records (or replaces) one daily record for a trading day: the date, the day's TAIEX open/high/low/close with change points and percent, the matched mantra scenario text (the day's judgment + hypothetical operations), and the closing verdict text. Optionally also records that day's structured per-mantra outcomes (mantraOutcomes) for the win-rate section, replacing any previously stored outcomes for the date. The day's trades are NOT recorded here — they come from recordPortfolioTrade and attach to the day automatically by date.",
    request: recordDayRequest,
    response: recordDayResponse,
    async handler(ctx, args) {
      return handleRecordDay(ctx, args);
    },
  }),

  // 觸發方式：代理寫入・破壞性（刪除指定日紀錄與該日口訣結果列。執行前須使用者明確指示）。UI 未呼叫（P1 盤點，見 docs/action-triggers.md）。
  deleteDay: defineAction({
    description:
      "Deletes one daily record by day id, together with that date's per-mantra outcome rows. The cash portfolio and its trade history are not affected.",
    request: z.object({ dayId: z.number().int().positive() }),
    response: deleteDayResponse,
    async handler(ctx, args): Promise<z.infer<typeof deleteDayResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.days)
        .where(eq(schema.days.id, args.dayId))
        .limit(1);
      const row = rows[0];
      if (row) {
        await db
          .delete(schema.mantraStats)
          .where(
            and(
              eq(schema.mantraStats.date, row.date),
              eq(schema.mantraStats.era, row.era),
            ),
          );
      }
      // Second step retried once: there is no transaction wrapping
      // the two deletes, so if this delete fails after the
      // mantraStats rows above are already gone, the day row would
      // be left behind with its per-mantra outcomes deleted — a
      // torn state no later scan can distinguish from a day
      // legitimately recorded without mantraOutcomes. The order
      // must not be swapped (deleting the day first would orphan
      // the stats rows, and loadMantraStats does not join days, so
      // orphan verdicts would still render). Re-running deleteDay
      // is idempotent, so one immediate retry plus an explicit
      // error (telling the caller to re-run) covers the gap.
      const deleteDayRow = () =>
        db.delete(schema.days).where(eq(schema.days.id, args.dayId));
      try {
        await deleteDayRow();
      } catch (firstErr) {
        try {
          await deleteDayRow();
        } catch (secondErr) {
          ctx.invalidateQueries();
          throw new Error(
            `刪除每日紀錄失敗（dayId ${args.dayId}${row ? `、${row.date}、第 ${row.era} 代` : ""}）：該日的口訣判定列已刪除，但每日紀錄列刪除重試一次仍失敗（${secondErr instanceof Error ? secondErr.message : String(secondErr)}；首次錯誤：${firstErr instanceof Error ? firstErr.message : String(firstErr)}）。再次執行刪除即可補齊，不會重複刪除其他資料。`,
          );
        }
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
} satisfies ActionsModule;
