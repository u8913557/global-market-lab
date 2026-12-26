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
  STOCK_SYMBOLS,
  executeBuy,
  executeSell,
  quoteTradeGateError,
} from "./market-runtime";
import {
  NAME_BY_SYMBOL,
  STARTING_CASH,
  ensurePortfolioState,
  portfolioTradeOut,
  round2,
  toPortfolioTradeOut,
} from "./shared-market-runtime";
import * as schema from "./schema";
import {
  and,
  eq,
  notInArray,
} from "drizzle-orm";
import {
  savePredictionSnapshot,
} from "./prediction-engine";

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
    request: z.object({
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      note: z.string().max(1000).default("開局起始持有（不扣現金）"),
      holdings: z
        .array(
          z.object({
            symbol: z.enum(STOCK_SYMBOLS),
            price: z.number().positive(),
            shares: z.number().int().positive().max(10000000).default(1000),
          }),
        )
        .min(1)
        .max(21),
    }),
    response: openingHoldingsResponse,
    async handler(
      ctx,
      args,
    ): Promise<z.infer<typeof openingHoldingsResponse>> {
      const db = ctx.db<typeof schema>();
      const state = await ensurePortfolioState(ctx);
      // Dedupe by symbol before writing (keep the first entry): positions.symbol
      // is unique, so a duplicate later in the array would throw mid-loop after
      // earlier rows were already written, leaving a partial grant behind.
      const seenSymbols = new Set<string>();
      const holdings = args.holdings.filter((h) => {
        if (seenSymbols.has(h.symbol)) return false;
        seenSymbols.add(h.symbol);
        return true;
      });
      // No db.transaction wraps the per-holding writes, so a crash
      // mid-grant leaves a partial opening. That half-state must be
      // resumable, not a permanent refusal: when every existing
      // trade / position row is exactly a subset of THIS opening
      // grant (same date, note, era, shares and price), re-running
      // completes the missing holdings; any unrelated row keeps the
      // original refusal.
      const existingTrades = await db.select().from(schema.portfolioTrades);
      const existingPositions = await db.select().from(schema.positions);
      const holdingBySymbol = new Map<string, (typeof holdings)[number]>(
        holdings.map((h) => [h.symbol, h]),
      );
      const isPartialGrant =
        existingTrades.every((t) => {
          const h = holdingBySymbol.get(t.symbol);
          return (
            h != null &&
            t.date === args.date &&
            t.side === "buy" &&
            t.mantra === "" &&
            t.note === args.note &&
            t.era === state.era &&
            t.shares === h.shares &&
            Math.abs(t.price - h.price) < 0.0001
          );
        }) &&
        existingPositions.every((pos) => {
          const h = holdingBySymbol.get(pos.symbol);
          return (
            h != null &&
            pos.shares === h.shares &&
            Math.abs(pos.avgCost - h.price) < 0.0001
          );
        });
      if (
        (existingTrades.length > 0 || existingPositions.length > 0) &&
        !isPartialGrant
      ) {
        return {
          ok: false,
          message: "組合已有持股或交易紀錄，開局起始持有未重複執行。",
          cash: state.cash,
          trades: [],
        };
      }
      const resumed =
        existingTrades.length > 0 || existingPositions.length > 0;
      const now = new Date();
      const done: z.infer<typeof portfolioTradeOut>[] = [];
      for (const h of holdings) {
        const name = NAME_BY_SYMBOL.get(h.symbol) ?? h.symbol;
        // Claim the trade row first (unique on date/symbol/side/
        // mantra/era): trade rows are the ledger facts and
        // repairMantraLedgerIfTorn rebuilds positions from them, so
        // a crash between the two writes is repaired on the next
        // read — and this action itself can resume the grant.
        const inserted = await db
          .insert(schema.portfolioTrades)
          .values({
            date: args.date,
            symbol: h.symbol,
            name,
            side: "buy",
            shares: h.shares,
            price: h.price,
            amount: round2(h.shares * h.price),
            mantra: "",
            note: args.note,
            cashAfter: state.cash,
            realizedPnl: null,
            era: state.era,
          })
          .onConflictDoNothing()
          .returning();
        await db
          .insert(schema.positions)
          .values({
            symbol: h.symbol,
            name,
            shares: h.shares,
            avgCost: h.price,
            updatedAt: now,
          })
          .onConflictDoNothing();
        const row =
          inserted[0] ??
          existingTrades.find(
            (t) =>
              t.symbol === h.symbol &&
              t.date === args.date &&
              t.era === state.era,
          );
        if (row) done.push(toPortfolioTradeOut(row));
      }
      if (done.length > 0) ctx.invalidateQueries();
      const complete = done.length === holdings.length;
      return {
        ok: complete,
        message: complete
          ? `已記錄 ${done.length} 檔開局起始持有（不扣現金）${resumed ? "（含續補先前中斷的開局）" : ""}，現金餘額 NT$${state.cash.toLocaleString("zh-TW")}。`
          : `開局起始持有僅完成 ${done.length}/${holdings.length} 檔，未完成的標的再次執行本動作即可續補（已寫入的不會重複）。`,
        cash: state.cash,
        trades: done,
      };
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
    request: z.object({
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      prevClose: z.number().positive().nullable().optional(),
      open: z.number().positive().nullable().optional(),
      high: z.number().positive().nullable().optional(),
      low: z.number().positive().nullable().optional(),
      close: z.number().positive().nullable().optional(),
      changePoints: z.number().nullable().optional(),
      changePct: z.number().nullable().optional(),
      matched: z.string().max(2000).default(""),
      verdict: z.string().max(4000).default(""),
      note: z.string().max(2000).nullable().optional(),
      mantraOutcomes: z
        .array(
          z.object({
            mantra: z.string().regex(/^\d{2}$/),
            outcome: z.enum(["right", "wrong", "unclear"]),
          }),
        )
        .max(8)
        .optional(),
    }),
    response: recordDayResponse,
    async handler(ctx, args): Promise<z.infer<typeof recordDayResponse>> {
      const db = ctx.db<typeof schema>();
      const now = new Date();
      const state = await ensurePortfolioState(ctx);
      const existing = await db
        .select()
        .from(schema.days)
        .where(eq(schema.days.date, args.date))
        .limit(1);
      let dayId: number;
      const existingRow = existing[0];
      // A re-recorded day keeps the era it was first written under;
      // a new day takes the account's current era.
      const dayEra = existingRow?.era ?? state.era;
      const dayValues = {
        era: dayEra,
        prevClose: args.prevClose ?? null,
        open: args.open ?? null,
        high: args.high ?? null,
        low: args.low ?? null,
        close: args.close ?? null,
        changePoints: args.changePoints ?? null,
        changePct: args.changePct ?? null,
        matched: args.matched,
        verdict: args.verdict,
        note: args.note ?? null,
        updatedAt: now,
      };
      // Single-statement upsert claiming the days.date unique key
      // (no db.transaction; the pre-read above only fixes the era a
      // re-recorded day keeps).
      const upserted = await db
        .insert(schema.days)
        .values({ date: args.date, ...dayValues })
        .onConflictDoUpdate({
          target: schema.days.date,
          set: dayValues,
        })
        .returning({ id: schema.days.id });
      const upsertedRow = upserted[0];
      if (!upsertedRow)
        throw new Error("recordDay: day upsert returned no rows");
      dayId = upsertedRow.id;
      if (args.mantraOutcomes) {
        // Dedupe by mantra first (last entry wins): the (era, date,
        // mantra) unique index would otherwise keep the first of a
        // duplicated pair silently.
        const outcomeByMantra = new Map<
          string,
          "right" | "wrong" | "unclear"
        >();
        for (const o of args.mantraOutcomes)
          outcomeByMantra.set(o.mantra, o.outcome);
        // Upsert the new set BEFORE deleting anything — never
        // delete-then-insert, which left the day with no outcome
        // rows at all when an insert failed midway. A failure here
        // leaves old + new rows side by side and re-recording the
        // same day completes the replace; only mantras the request
        // no longer carries are removed, last.
        for (const [mantra, outcome] of outcomeByMantra) {
          await db
            .insert(schema.mantraStats)
            .values({ date: args.date, era: dayEra, mantra, outcome })
            .onConflictDoUpdate({
              target: [
                schema.mantraStats.era,
                schema.mantraStats.date,
                schema.mantraStats.mantra,
              ],
              set: { outcome },
            });
        }
        if (outcomeByMantra.size > 0) {
          await db
            .delete(schema.mantraStats)
            .where(
              and(
                eq(schema.mantraStats.date, args.date),
                eq(schema.mantraStats.era, dayEra),
                notInArray(schema.mantraStats.mantra, [
                  ...outcomeByMantra.keys(),
                ]),
              ),
            );
        } else {
          await db
            .delete(schema.mantraStats)
            .where(
              and(
                eq(schema.mantraStats.date, args.date),
                eq(schema.mantraStats.era, dayEra),
              ),
            );
        }
      }
      // Lock-time input snapshot for the mantra track: the day's
      // index context and scenario judgment exactly as recorded, so
      // the daily record keeps its inputs next to its verdict. The
      // day row and outcome rows above are already written and
      // there is no transaction to roll them back, so a snapshot
      // failure is retried once and then reported explicitly:
      // re-recording the same day is idempotent and completes it.
      const snapshotArgs = {
        method: "mantra" as const,
        targetDate: args.date,
        kind: "",
        era: dayEra,
        asOf: args.date,
        payload: {
          day: {
            prevClose: args.prevClose ?? null,
            open: args.open ?? null,
            high: args.high ?? null,
            low: args.low ?? null,
            close: args.close ?? null,
            changePoints: args.changePoints ?? null,
            changePct: args.changePct ?? null,
          },
          matched: args.matched,
          mantraOutcomes: args.mantraOutcomes ?? null,
        },
      };
      try {
        await savePredictionSnapshot(ctx, snapshotArgs);
      } catch (firstErr) {
        try {
          await savePredictionSnapshot(ctx, snapshotArgs);
        } catch {
          throw new Error(
            `recordDay: ${args.date} 每日紀錄與口訣判定已寫入，但鎖定輸入快照寫入失敗（${firstErr instanceof Error ? firstErr.message : String(firstErr)}）；再次記錄同一天即可補齊快照，不會重複寫入。`,
          );
        }
      }
      ctx.invalidateQueries();
      return { ok: true, dayId };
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
