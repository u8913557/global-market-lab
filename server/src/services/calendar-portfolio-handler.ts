// services/calendar-portfolio-handler — 胖 handler 下沉（P2）：
// 自架扁平 routes 的 handler 本體逐字搬移至此，route 只留
// description + request schema 引用 + 一行委派（action 名與順序不變）。
import { type Ctx } from "../runtime";
import {
  z,
} from "../runtime";
import {
  openingHoldingsResponse,
  recordDayResponse,
} from "../focus-market";
import {
  STOCK_SYMBOLS,
} from "../market-runtime";
import {
  NAME_BY_SYMBOL,
  ensurePortfolioState,
  portfolioTradeOut,
  round2,
  toPortfolioTradeOut,
} from "../shared-market-runtime";
import * as schema from "../schema";
import {
  and,
  eq,
  notInArray,
} from "drizzle-orm";
import {
  savePredictionSnapshot,
} from "../prediction-engine";

export const recordDayRequest = z.object({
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
    });

export async function handleRecordDay(ctx: Ctx, args: z.infer<typeof recordDayRequest>): Promise<z.infer<typeof recordDayResponse>> {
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
    }

export const recordOpeningHoldingsRequest = z.object({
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
    });

export async function handleRecordOpeningHoldings(ctx: Ctx, args: z.infer<typeof recordOpeningHoldingsRequest>): Promise<z.infer<typeof openingHoldingsResponse>> {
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
    }
