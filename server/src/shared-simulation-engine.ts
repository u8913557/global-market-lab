import {
  type Ctx,
  z,
} from "./runtime";
import { CHANNEL_TARGET_BEARISH, CHANNEL_TARGET_BULLISH } from "./shared/constants";
import * as schema from "./schema";
import {
  SIM_NAME_BY_SYMBOL,
  STARTING_CASH,
  ensurePortfolioState,
  loadMarket,
  round2,
  taipeiNowParts,
} from "./shared-market-runtime";
import {
  and,
  asc,
  eq,
} from "drizzle-orm";
import {
  atrColumn,
  channelVoteTarget,
  realCommission,
  realTax,
} from "./engine";
import {
  tickKindOf,
} from "./shared-backtest-model";
import {
  marketTableResponse,
} from "./shared-prediction-engine";
import {
  buildHistory,
  computeStockBoards,
  instBoardsResponse,
  loadBoardSnapshot,
  saveBoardSnapshot,
  type StockBoards,
} from "./shared-market-boards";

// Sim-account cost model = the backtest's real mode (engine
// realCommission / realTax): 0.1425% x 0.6 discount, min NT$20 per
// order; sell tax by tickKindOf (stock 0.3% / ETF 0.1%). Buy cost
// basis includes the commission, as in the backtest.
export const SIM_FEE_DISCOUNT = 0.6;

export async function upsertSimSnapshot(
  ctx: Ctx,
  accountKey: string,
  date: string,
  cash: number,
  positionsValue: number,
  totalAssets: number,
  era: number,
  stale = false,
  staleSymbols: string[] = [],
): Promise<void> {
  const db = ctx.db<typeof schema>();
  // One row per (account, era, date) — the (account_key, era, date)
  // unique index (migration 0026) backs this upsert: a later
  // checkpoint the same day replaces the earlier checkpoint's
  // values for that day. The upsert is idempotent on that unique
  // key, so retry it once on failure; if both attempts fail, throw
  // an explicit error naming the snapshot instead of letting the
  // raw driver error surface without context (restart callers run
  // this after the archive insert and before the era flip, so a
  // failure here is still before any irreversible step and the
  // whole restart can be re-run).
  const upsert = () =>
    db
      .insert(schema.simSnapshots)
      .values({
        accountKey,
        era,
        date,
        cash,
        positionsValue,
        totalAssets,
        stale: stale ? 1 : 0,
        staleSymbols: JSON.stringify(staleSymbols),
      })
      .onConflictDoUpdate({
        target: [
          schema.simSnapshots.accountKey,
          schema.simSnapshots.era,
          schema.simSnapshots.date,
        ],
        set: {
          cash,
          positionsValue,
          totalAssets,
          stale: stale ? 1 : 0,
          staleSymbols: JSON.stringify(staleSymbols),
        },
      });
  try {
    await upsert();
  } catch (firstErr) {
    try {
      await upsert();
    } catch (secondErr) {
      throw new Error(
        `模擬帳戶快照寫入失敗（帳戶 ${accountKey}、第 ${era} 代、${date}，已重試一次仍失敗）：${secondErr instanceof Error ? secondErr.message : String(secondErr)}（首次錯誤：${firstErr instanceof Error ? firstErr.message : String(firstErr)}）`,
      );
    }
  }
}

export function maxDrawdownPctOf(totals: number[]): number | null {
  if (totals.length < 2) return null;
  let peak = -Infinity;
  let worst = 0;
  for (const t of totals) {
    if (t > peak) peak = t;
    if (peak > 0) worst = Math.min(worst, ((t - peak) / peak) * 100);
  }
  return Math.round(worst * 100) / 100;
}

/** Replay one era's trades into its end positions (shares and the
 *  running weighted average cost), using the exact arithmetic the
 *  trade executors use: a buy folds its total cash cost (amount,
 *  plus commission for the sim accounts) into the average, rounded
 *  to 4 decimals at each step; a sell only removes shares. `cost`
 *  is the buy's total cash cost (mantra: amount; sim: amount +
 *  commission). Used to rebuild an archive's final positions when
 *  the live positions table was lost mid-restart, and to verify
 *  the mantra ledger against its trade history. */
export function replayPositionsFromTrades(
  trades: Array<{
    symbol: string;
    name: string;
    side: "buy" | "sell";
    shares: number;
    cost: number;
  }>,
): Array<{ symbol: string; name: string; shares: number; avgCost: number }> {
  const map = new Map<
    string,
    { symbol: string; name: string; shares: number; avgCost: number }
  >();
  for (const t of trades) {
    const cur = map.get(t.symbol);
    if (t.side === "buy") {
      if (cur) {
        const totalShares = cur.shares + t.shares;
        cur.avgCost =
          Math.round(((cur.avgCost * cur.shares + t.cost) / totalShares) * 10000) /
          10000;
        cur.shares = totalShares;
      } else {
        map.set(t.symbol, {
          symbol: t.symbol,
          name: t.name,
          shares: t.shares,
          avgCost: Math.round((t.cost / t.shares) * 10000) / 10000,
        });
      }
    } else if (cur) {
      cur.shares -= t.shares;
      if (cur.shares <= 0) map.delete(t.symbol);
    }
  }
  return [...map.values()].filter((p) => p.shares > 0);
}

/** Restart repair (the no-transaction fallback for the era
 *  transitions): the restart steps run in the order archive insert
 *  → opening snapshot → era flip → positions delete (the delete,
 *  the only irreversible step, goes last), so a crash can leave
 *  only benign or detectable half-states. This helper, called from
 *  loadPortfolio before anything reads the ledger, repairs the two
 *  detectable ones:
 *   1. The closed era's archive row exists and the positions are
 *      already gone, but the era was never flipped (the pre-0027
 *      step order deleted positions before flipping): complete the
 *      restart — flip the era, reset the cash, write the opening
 *      snapshot. The archive row is the source of truth and is
 *      never rewritten; the era is re-read before flipping, so
 *      running the repair twice changes nothing the second time.
 *   2. The era WAS flipped but the positions delete never ran
 *      (the new step order's only torn state): the leftover rows
 *      predate the era and the era has no trades of its own yet —
 *      positions in this ledger only ever come from trades — so
 *      delete them to complete the restart.
 *  A torn state with NO archive row cannot be detected here (it is
 *  indistinguishable from "restart never started"); the restart
 *  paths themselves cover it, because they compute the archive
 *  from snapshots / trade replays when the live positions are
 *  already gone. */
export async function repairInterruptedMantraRestart(ctx: Ctx): Promise<void> {
  const db = ctx.db<typeof schema>();
  const state = await ensurePortfolioState(ctx);
  const archiveRows = await db
    .select()
    .from(schema.mantraArchives)
    .where(eq(schema.mantraArchives.era, state.era))
    .limit(1);
  const archive = archiveRows[0];
  if (archive) {
    const posRows = await db.select().from(schema.positions);
    if (posRows.some((p) => p.shares > 0)) return;
    // Case 1: complete the restart. Re-read the era first — if it
    // moved since, another path already repaired it.
    const fresh = await ensurePortfolioState(ctx);
    if (fresh.era !== state.era) return;
    const today = taipeiNowParts().today;
    // Date the new era from the archive's endDate, not the repair
    // day: in the normal restart path endDate is the restart day
    // itself (when the closing era has a snapshot that day) or its
    // last snapshot day, so it recovers the original restart date
    // when this repair runs days later. Capped at today so a stray
    // future endDate cannot start the era in the future.
    const restartDate =
      archive.endDate && archive.endDate <= today ? archive.endDate : today;
    await db
      .update(schema.portfolioState)
      .set({
        cash: STARTING_CASH,
        era: state.era + 1,
        eraStartDate: restartDate,
        updatedAt: new Date(),
      })
      .where(eq(schema.portfolioState.id, 1));
    await upsertSimSnapshot(
      ctx,
      "mantra",
      restartDate,
      STARTING_CASH,
      0,
      STARTING_CASH,
      state.era + 1,
    );
    return;
  }
  // Case 2: era flipped, positions delete never ran.
  if (state.era >= 2 && state.eraStartDate) {
    const prevRows = await db
      .select()
      .from(schema.mantraArchives)
      .where(eq(schema.mantraArchives.era, state.era - 1))
      .limit(1);
    const prev = prevRows[0];
    if (!prev || prev.endDate > state.eraStartDate) return;
    const eraTrades = await db
      .select({ id: schema.portfolioTrades.id })
      .from(schema.portfolioTrades)
      .where(eq(schema.portfolioTrades.era, state.era))
      .limit(1);
    if (eraTrades.length > 0) return;
    const posRows = await db.select().from(schema.positions);
    if (posRows.some((p) => p.shares > 0)) {
      await db.delete(schema.positions);
    }
  }
}

/** Orphan-state repair for the mantra ledger: positions and cash
 *  are a pure function of the era's trades (every executor claims
 *  the trade row first, then writes position → cash), so a crash
 *  between the trade insert and the position / cash writes leaves
 *  the stored cash / positions disagreeing with the trade
 *  history. Detected on the
 *  loadPortfolio read path and repaired by replaying the era's
 *  trades — the trade rows are the facts; cash and positions are
 *  rebuilt to match them. In a healthy ledger the replay is
 *  identical and nothing is written. */
export async function repairMantraLedgerIfTorn(ctx: Ctx): Promise<void> {
  const db = ctx.db<typeof schema>();
  const state = await ensurePortfolioState(ctx);
  const trades = await db
    .select()
    .from(schema.portfolioTrades)
    .where(eq(schema.portfolioTrades.era, state.era))
    .orderBy(asc(schema.portfolioTrades.id));
  const last = trades[trades.length - 1];
  if (!last) return;
  if (Math.abs(state.cash - last.cashAfter) > 0.005) {
    await db
      .update(schema.portfolioState)
      .set({ cash: last.cashAfter, updatedAt: new Date() })
      .where(eq(schema.portfolioState.id, 1));
  }
  const replayed = replayPositionsFromTrades(
    trades.map((t) => ({
      symbol: t.symbol,
      name: t.name,
      side: t.side,
      shares: t.shares,
      cost: t.amount,
    })),
  );
  const posRows = await db.select().from(schema.positions);
  const current = new Map(
    posRows.filter((p) => p.shares > 0).map((p) => [p.symbol, p]),
  );
  let diverged = current.size !== replayed.length;
  if (!diverged) {
    for (const r of replayed) {
      const c = current.get(r.symbol);
      if (!c || c.shares !== r.shares || Math.abs(c.avgCost - r.avgCost) > 0.01) {
        diverged = true;
        break;
      }
    }
  }
  if (diverged) {
    await db.delete(schema.positions);
    const now = new Date();
    for (const r of replayed) {
      await db.insert(schema.positions).values({
        symbol: r.symbol,
        name: r.name,
        shares: r.shares,
        avgCost: r.avgCost,
        updatedAt: now,
      });
    }
  }
}

/** Orphan-state repair for the sim ledgers, the counterpart of
 *  repairMantraLedgerIfTorn: each sim account's cash and positions
 *  are a pure function of its current era's trades (simBuy /
 *  simSell claim the trade row first, then write position →
 *  cash), so a crash between the trade insert and the position /
 *  cash writes leaves the stored cash / positions disagreeing
 *  with the trade history.
 *  Detected on the sim read paths (getSimAccounts, the checkpoint
 *  and channel-close runs, restart, manual correction — every
 *  entry point that reads a sim ledger) and repaired by replaying
 *  the era's trades: the trade rows are the facts, cash is the
 *  last trade's cashAfter, positions are the replay (buy cost =
 *  amount + commission, the same fold simBuy uses). An era with
 *  no trades yet is left alone (see the guard below): positions
 *  or cash may legitimately predate the trade ledger. Only
 *  current-era rows are ever
 *  touched: leftover closed-era positions stay untouched (reads
 *  are era-filtered, so they are invisible). In a healthy ledger
 *  the replay is identical and nothing is written. */
export async function repairSimLedgerIfTorn(ctx: Ctx): Promise<void> {
  const db = ctx.db<typeof schema>();
  const accounts = await db.select().from(schema.simAccounts);
  for (const acc of accounts) {
    const trades = await db
      .select()
      .from(schema.simTrades)
      .where(
        and(
          eq(schema.simTrades.accountKey, acc.key),
          eq(schema.simTrades.era, acc.era),
        ),
      )
      .orderBy(asc(schema.simTrades.id));
    const last = trades[trades.length - 1];
    // Self-hosted guard (restored from the pre-merge version): no
    // trades in the current era means nothing to replay against,
    // and positions/cash may legitimately predate the trade ledger
    // (seeded fixtures, opening grants) — never delete them or
    // reset cash to startingCash on a guess. A torn claim-first
    // write still has its trade row, so real tears are repaired.
    if (!last) continue;
    const expectedCash = last.cashAfter;
    if (Math.abs(acc.cash - expectedCash) > 0.005) {
      await db
        .update(schema.simAccounts)
        .set({ cash: expectedCash, updatedAt: new Date() })
        .where(
          and(
            eq(schema.simAccounts.id, acc.id),
            eq(schema.simAccounts.era, acc.era),
          ),
        );
    }
    const replayed = replayPositionsFromTrades(
      trades.map((t) => ({
        symbol: t.symbol,
        name: t.name,
        side: t.side,
        shares: t.shares,
        cost: t.amount + t.commission,
      })),
    );
    const posRows = await db
      .select()
      .from(schema.simPositions)
      .where(
        and(
          eq(schema.simPositions.accountKey, acc.key),
          eq(schema.simPositions.era, acc.era),
        ),
      );
    const current = new Map(
      posRows.filter((p) => p.shares > 0).map((p) => [p.symbol, p]),
    );
    let diverged = current.size !== replayed.length;
    if (!diverged) {
      for (const r of replayed) {
        const c = current.get(r.symbol);
        if (!c || c.shares !== r.shares || Math.abs(c.avgCost - r.avgCost) > 0.01) {
          diverged = true;
          break;
        }
      }
    }
    if (diverged) {
      await db
        .delete(schema.simPositions)
        .where(
          and(
            eq(schema.simPositions.accountKey, acc.key),
            eq(schema.simPositions.era, acc.era),
          ),
        );
      const now = new Date();
      for (const r of replayed) {
        await db.insert(schema.simPositions).values({
          accountKey: acc.key,
          era: acc.era,
          symbol: r.symbol,
          name: r.name,
          shares: r.shares,
          avgCost: r.avgCost,
          updatedAt: now,
        });
      }
    }
  }
}

export type SimAccountRow = typeof schema.simAccounts.$inferSelect;

export async function simAccountPositions(
  ctx: Ctx,
  accountKey: string,
): Promise<Array<typeof schema.simPositions.$inferSelect>> {
  const db = ctx.db<typeof schema>();
  // Defensive era filter: positions of a closed generation must
  // never leak into the live account, even if a restart left rows
  // behind.
  const accRows = await db
    .select()
    .from(schema.simAccounts)
    .where(eq(schema.simAccounts.key, accountKey))
    .limit(1);
  const era = accRows[0]?.era;
  return db
    .select()
    .from(schema.simPositions)
    .where(
      era == null
        ? eq(schema.simPositions.accountKey, accountKey)
        : and(
            eq(schema.simPositions.accountKey, accountKey),
            eq(schema.simPositions.era, era),
          ),
    );
}

/** Largest integer share count whose amount + commission fits the
 * cash on hand (commission model: realCommission at SIM_FEE_DISCOUNT). */
export function maxAffordableShares(cash: number, price: number): number {
  if (!(price > 0) || !(cash > 0)) return 0;
  let shares = Math.floor(cash / price);
  while (
    shares > 0 &&
    shares * price + realCommission(shares * price, SIM_FEE_DISCOUNT) > cash
  ) {
    shares -= 1;
  }
  return shares;
}

/** Buy integer shares into a sim comparison account under the
 * real-mode cost rules (commission into the cost basis, cash cap,
 * one buy per checkpoint/symbol). Returns an action line or null. */
export async function simBuy(
  ctx: Ctx,
  account: SimAccountRow,
  args: {
    date: string;
    checkpoint: string;
    symbol: string;
    price: number;
    shares: number;
    signal: string;
    note?: string | null;
    // Slippage already folded into `price` vs the reference
    // close （轉折通道 rebalances, 5 bps); recorded separately
    // from commission. Omitted = no slippage assumption.
    slippage?: { bps: number; referencePrice: number };
  },
): Promise<string | null> {
  // Self-hosted atomicity (restored from the pre-merge self-hosted
  // version): position + cash + trade row commit or roll back as
  // one immediate transaction, so a rejected write (e.g. a failing
  // sim_trades insert) leaves cash and positions untouched. The
  // Space version has no db.transaction and claim-inserts first;
  // Bun SQLite here does. The callback is fully synchronous
  // (.get/.all/.run), so running inside withSimulationWrite's
  // serialization cannot deadlock — it never re-enters that queue.
  const result = ctx.db<typeof schema>().transaction((db) => {
    const currentAccount = db.select().from(schema.simAccounts).where(eq(schema.simAccounts.id, account.id)).get();
    if (!currentAccount || currentAccount.era !== account.era) return null;
    const dup = db
      .select()
      .from(schema.simTrades)
      .where(
        and(
          eq(schema.simTrades.accountKey, account.key),
          eq(schema.simTrades.era, account.era),
          eq(schema.simTrades.date, args.date),
          eq(schema.simTrades.checkpoint, args.checkpoint),
          eq(schema.simTrades.symbol, args.symbol),
          eq(schema.simTrades.side, "buy"),
        ),
      )
      .limit(1).all();
    if (dup[0]) return null;
    const shares = Math.min(
      Math.floor(args.shares),
      maxAffordableShares(currentAccount.cash, args.price),
    );
    if (shares <= 0) return null;
    const amount = round2(shares * args.price);
    const commission = realCommission(amount, SIM_FEE_DISCOUNT);
    const slippageAmount = args.slippage
      ? round2(shares * Math.abs(args.price - args.slippage.referencePrice))
      : 0;
    const totalCost = round2(amount + commission);
    const cashAfter = round2(currentAccount.cash - totalCost);
    const name = SIM_NAME_BY_SYMBOL.get(args.symbol) ?? args.symbol;
    const now = new Date();
    const pos = db.select().from(schema.simPositions).where(and(
      eq(schema.simPositions.accountKey, account.key),
      eq(schema.simPositions.era, account.era),
      eq(schema.simPositions.symbol, args.symbol),
    )).get();
    if (pos) {
      const totalShares = pos.shares + shares;
      const avgCost = Math.round(((pos.avgCost * pos.shares + totalCost) / totalShares) * 10000) / 10000;
      db.update(schema.simPositions)
        .set({ shares: totalShares, avgCost, name, updatedAt: now })
        .where(eq(schema.simPositions.id, pos.id)).run();
    } else {
      db.insert(schema.simPositions).values({
        accountKey: account.key, era: account.era, symbol: args.symbol,
        name, shares, avgCost: Math.round((totalCost / shares) * 10000) / 10000, updatedAt: now,
      }).run();
    }
    db
      .update(schema.simAccounts)
      .set({ cash: cashAfter, updatedAt: now })
      .where(eq(schema.simAccounts.id, account.id)).run();
    db
      .insert(schema.simTrades)
      .values({
        accountKey: account.key,
        era: account.era,
        date: args.date,
        checkpoint: args.checkpoint,
        symbol: args.symbol,
        name,
        side: "buy",
        shares,
        price: args.price,
        amount,
        commission,
        tax: 0,
        referencePrice: args.slippage?.referencePrice ?? null,
        slippageBps: args.slippage?.bps ?? 0,
        slippageAmount,
        cashAfter,
        realizedPnl: null,
        signal: args.signal,
        note: args.note ?? null,
      }).run();
    const slipNote = args.slippage
      ? `，含滑價 ${args.slippage.bps} bps（收盤價 ${args.slippage.referencePrice}，滑價成本 NT$${slippageAmount.toLocaleString("zh-TW")}，與手續費分開記錄）`
      : "";
    return { cashAfter, message: `${account.label}：買進 ${args.symbol} ${name} ${shares.toLocaleString("zh-TW")} 股 @ ${args.price}${slipNote}（${args.signal}）` };
  }, { behavior: "immediate" });
  if (result) account.cash = result.cashAfter;
  return result?.message ?? null;
}

/** Sell integer shares from a sim comparison account under the
 * real-mode cost rules (commission + sell tax out of the proceeds;
 * no day trading — shares bought today are locked). shares = null
 * sells every sellable share. Returns an action line or null. */
export async function simSell(
  ctx: Ctx,
  account: SimAccountRow,
  args: {
    date: string;
    checkpoint: string;
    symbol: string;
    price: number;
    shares: number | null;
    signal: string;
    note?: string | null;
    // Slippage already folded into `price` vs the reference
    // close （轉折通道 rebalances, 5 bps); recorded separately
    // from commission/tax. Omitted = no slippage assumption.
    slippage?: { bps: number; referencePrice: number };
  },
): Promise<string | null> {
  // Self-hosted atomicity: same immediate-transaction guarantee
  // as simBuy above — position + cash + trade row are all-or-none,
  // synchronous inside withSimulationWrite (no deadlock).
  const result = ctx.db<typeof schema>().transaction((db) => {
    const currentAccount = db.select().from(schema.simAccounts).where(eq(schema.simAccounts.id, account.id)).get();
    if (!currentAccount || currentAccount.era !== account.era) return null;
    const dup = db
      .select()
      .from(schema.simTrades)
      .where(
        and(
          eq(schema.simTrades.accountKey, account.key),
          eq(schema.simTrades.era, account.era),
          eq(schema.simTrades.date, args.date),
          eq(schema.simTrades.checkpoint, args.checkpoint),
          eq(schema.simTrades.symbol, args.symbol),
          eq(schema.simTrades.side, "sell"),
        ),
      )
      .limit(1).all();
    if (dup[0]) return null;
    const pos = db.select().from(schema.simPositions).where(and(
      eq(schema.simPositions.accountKey, account.key),
      eq(schema.simPositions.era, account.era),
      eq(schema.simPositions.symbol, args.symbol),
    )).get();
    if (!pos || pos.shares <= 0) return null;
    const todayBuys = db
      .select()
      .from(schema.simTrades)
      .where(
        and(
          eq(schema.simTrades.accountKey, account.key),
          eq(schema.simTrades.era, account.era),
          eq(schema.simTrades.symbol, args.symbol),
          eq(schema.simTrades.date, args.date),
          eq(schema.simTrades.side, "buy"),
        ),
      ).all();
    const boughtToday = todayBuys.reduce((s, t) => s + t.shares, 0);
    const sellable = Math.max(0, pos.shares - boughtToday);
    const shares =
      args.shares == null ? sellable : Math.min(sellable, Math.floor(args.shares));
    if (shares <= 0) return null;
    const amount = round2(shares * args.price);
    const commission = realCommission(amount, SIM_FEE_DISCOUNT);
    const slippageAmount = args.slippage
      ? round2(shares * Math.abs(args.price - args.slippage.referencePrice))
      : 0;
    const tax = realTax(amount, tickKindOf(args.symbol));
    const proceeds = round2(amount - commission - tax);
    const realizedPnl = round2(proceeds - pos.avgCost * shares);
    const cashAfter = round2(currentAccount.cash + proceeds);
    const now = new Date();
    const remaining = pos.shares - shares;
    if (remaining > 0) {
      db
        .update(schema.simPositions)
        .set({ shares: remaining, updatedAt: now })
        .where(eq(schema.simPositions.id, pos.id)).run();
    } else {
      db
        .delete(schema.simPositions)
        .where(eq(schema.simPositions.id, pos.id)).run();
    }
    db
      .update(schema.simAccounts)
      .set({ cash: cashAfter, updatedAt: now })
      .where(eq(schema.simAccounts.id, account.id)).run();
    db
      .insert(schema.simTrades)
      .values({
        accountKey: account.key,
        era: account.era,
        date: args.date,
        checkpoint: args.checkpoint,
        symbol: args.symbol,
        name: pos.name,
        side: "sell",
        shares,
        price: args.price,
        amount,
        commission,
        tax,
        referencePrice: args.slippage?.referencePrice ?? null,
        slippageBps: args.slippage?.bps ?? 0,
        slippageAmount,
        cashAfter,
        realizedPnl,
        signal: args.signal,
        note: args.note ?? null,
      }).run();
    const slipNote = args.slippage
      ? `，含滑價 ${args.slippage.bps} bps（收盤價 ${args.slippage.referencePrice}，滑價成本 NT$${slippageAmount.toLocaleString("zh-TW")}，與手續費分開記錄）`
      : "";
    return { cashAfter, message: `${account.label}：賣出 ${args.symbol} ${pos.name} ${shares.toLocaleString("zh-TW")} 股 @ ${args.price}${slipNote}（${args.signal}）` };
  }, { behavior: "immediate" });
  if (result) account.cash = result.cashAfter;
  return result?.message ?? null;
}

// ---------------------------------------------------------------------------
// 轉折通道 paper account (added 2026-12-13) — the ninth sim ledger,
// following 陳柊豪's shared 台股轉折通道策略 report
// (MANUAL_SUMMARY_v2.md, shared 2026-12-12). Signal, computed once
// per session after the close from the TAIEX daily OHLC history
// (index_history, TWSE MI_5MINS_HIST — the same durable cache the
// backtest engine reads):
//   - Log prices throughout. TR = max(ln(H/L), |ln(H/prevC)|,
//     |ln(L/prevC)|); ATR = 14-day mean of TR.
//   - Pivot confirmation (threshold k): while tracking up,
//     remember the highest close; a close retracing more than
//     kxATR (log) from it confirms that high and flips tracking
//     down (and the mirror image for lows).
//   - Channel: upper = last confirmed high, lower = last confirmed
//     low, S = exp((ln upper + ln lower) / 2).
//   - State: inside the channel the target follows S's last redraw
//     direction (S up -> 1.5x, S down -> 0.5x); a close above the
//     upper bound is an up-breakout (1.5x) until the next high
//     confirms and S redraws; a close below the lower bound is a
//     down-breakout (0.5x) until the next low confirms.
// Signal rule versions: a single k=3 machine set the target until
// the 2026-12-18 session. From the 2026-12-21 close (user
// decision that day after the close, before the next session's
// adjustment — 「我們也改五 k 投票版」, following 柊豪's switch to
// the same version) the target comes from the five-k vote:
// k = 1.5 / 2 / 2.5 / 3 / 4 independent state machines on the
// same ATR 14, >= 3 bullish votes -> 1.5x, <= 2 -> 0.5x (the
// variant validated 2026-12-13: 2026-12-18 was 1/5 bullish,
// reproduced exactly by this computation; 2026-12-21 flipped to
// 3/5). Days before the switch keep their k=3 target, switches
// and segments — history is never recomputed under the new rule,
// and the 2026-12-21 signal lock, written under k=3 before the
// decision, stays frozen and labelled k3 (locks from 2026-12-22
// record the vote). The displayed channel bounds / S / tracking
// candidate are the k=3 machine's, labelled the reference
// channel; each voter's own bounds travel in `voters`.
// Verified 2026-12-13 against the report (k=3): 2026-12-11 close
// 36,814.39, channel 36,033 / 38,922 / 42,043, target 0.5x.
// Execution: the closing batch (refreshDataBatch batch="closing",
// weekday 14:20) adjusts the account at each session's close
// toward the target set by the PREVIOUS session's signal (the
// opening allocation at the 2026-12-11 close uses that close's own
// 0.5x target, per the pinned opening state), rebalancing only
// when the actual multiple deviates from target by more than 0.1.
// 1.5x = 50% 0050 + 50% 00631L; 0.5x = 50% 0050 + 50% cash.
// Execution / valuation prices for both ETFs are TWSE STOCK_DAY
// closes; 00631L pre-2026-03-31 closes are restated for its
// 1-for-22 split. Costs follow the other sim accounts (real-mode:
// commission 0.1425% x 0.6, min NT$20; ETF sell tax 0.1%), plus
// (added 2026-12-13, REPORT.md §8) a fixed 5 bps slippage on
// every rebalance leg: buys execute at close x 1.0005, sells at
// close x 0.9995, and the slippage cost is recorded per trade
// separately from commission (sim_trades reference_price /
// slippage_bps / slippage_amount). The pinned 2026-12-11 opening
// allocation predates the slippage assumption and is not
// rewritten. Each session's signal is locked after its close into
// sim_channel_signal_locks from go-live (2026-12-14) onward,
// accumulating daily for a review after half a year; no
// historical backfill is imported.
// Paper simulation only — no trading advice.
// ---------------------------------------------------------------------------

export const CHANNEL_KEY = "channel";
export const CHANNEL_OPEN_DATE = "2026-12-11";
const CHANNEL_ATR_DAYS = 14;
// Five-k vote (from the 2026-12-21 signal): five independent
// pivot-confirmation machines on the same ATR; the k=3 machine
// doubles as the displayed reference channel.
const CHANNEL_KS = [1.5, 2, 2.5, 3, 4];
const CHANNEL_REFERENCE_K = 3;
export const CHANNEL_VOTE_START = "2026-12-21";
const CHANNEL_REBALANCE_BAND = 0.1;
// Rebalance slippage assumption (REPORT.md §8): 5 bps each way,
// buy = close x (1 + 0.0005), sell = close x (1 - 0.0005),
// recorded separately from commission.
export const CHANNEL_SLIPPAGE_BPS = 5;
const CHANNEL_SLIPPAGE_RATE = CHANNEL_SLIPPAGE_BPS / 10000;
// First session whose signal lock is recorded (go-live of the
// signal-lock feature; earlier sessions are never backfilled).
export const CHANNEL_SIGNAL_LOCK_START = "2026-12-14";
// 00631L 1-for-22 split effective date (see the corporate-actions
// seed): STOCK_DAY closes before it are on the pre-split scale.
export const CHANNEL_00631L_SPLIT_DATE = "2026-03-31";
export const CHANNEL_00631L_SPLIT_RATIO = 22;

type ChannelVoterState = {
  k: number;
  lower: number;
  mid: number;
  upper: number;
  mode: "in" | "upbreak" | "downbreak";
  target: number;
  tracking: "up" | "down";
  candidate: number;
  candidateDate: string;
};

export type ChannelDayState = {
  date: string;
  close: number;
  atr: number;
  // k=3 reference channel bounds / S / tracking candidate.
  lower: number;
  mid: number;
  upper: number;
  mode: "in" | "upbreak" | "downbreak";
  // Effective target under the rule in force that day.
  target: number;
  tracking: "up" | "down";
  candidate: number;
  candidateDate: string;
  // Rule in force ("k3" before CHANNEL_VOTE_START, else "vote5"),
  // the k=3 machine's own target, the bullish vote count, the
  // vote's target, and every ready voter's state.
  rule: "k3" | "vote5";
  k3Target: number;
  votes: number;
  voteTarget: number;
  voters: ChannelVoterState[];
};

export type ChannelSignal = {
  days: ChannelDayState[];
  latest: ChannelDayState;
  switches: Array<{
    date: string;
    to: number;
    close: number;
    rule: "k3" | "vote5";
    votes: number;
  }>;
};

/** Pure channel-signal computation over TAIEX daily OHLC rows
 *  (ascending): the five k machines run in parallel on one ATR
 *  series. Days before the k=3 reference channel exists (warmup)
 *  carry no state and are omitted. The effective target follows
 *  k=3 before CHANNEL_VOTE_START and the five-k vote from then
 *  on, so pre-switch history, switches and segments are exactly
 *  what the account actually ran. */
export function computeChannelSignal(
  rows: Array<{ date: string; high: number; low: number; close: number }>,
): ChannelSignal | null {
  // 轉折通道 ATR14: simple 14-day mean of LOG true ranges (ratio),
  // first bar included — the single engine ATR under its
  // "sma-log-incl-first" semantics, numerically identical to the
  // historical inline loop (判讀數值不變；與 Wilder 價格單位的
  // ATR14 是不同量，見 engine.ts atrColumn 說明）.
  const atrCol = atrColumn(
    Float64Array.from(rows, (r) => r.high),
    Float64Array.from(rows, (r) => r.low),
    Float64Array.from(rows, (r) => r.close),
    CHANNEL_ATR_DAYS,
    "sma-log-incl-first",
  );
  const atrOf = (i: number): number | null => {
    const v = atrCol[i] ?? NaN;
    return Number.isFinite(v) ? v : null;
  };

  type Machine = {
    k: number;
    tracking: "up" | "down";
    candidate: number;
    candidateDate: string;
    upper: number | null;
    lower: number | null;
    mid: number | null;
    mode: ChannelVoterState["mode"];
    target: number | null;
  };
  const machines: Machine[] = CHANNEL_KS.map((k) => ({
    k,
    tracking: "up",
    candidate: rows[0]?.close ?? 0,
    candidateDate: rows[0]?.date ?? "",
    upper: null,
    lower: null,
    mid: null,
    mode: "in",
    target: null,
  }));
  const days: ChannelDayState[] = [];
  const switches: ChannelSignal["switches"] = [];
  let prevTarget: number | null = null;

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const atr = atrOf(i);
    if (!r || atr == null) continue;
    for (const m of machines) {
      const thr = m.k * atr;
      let confirmed = false;
      if (m.tracking === "up") {
        if (r.close > m.candidate) {
          m.candidate = r.close;
          m.candidateDate = r.date;
        }
        if (Math.log(m.candidate / r.close) > thr) {
          m.upper = m.candidate;
          m.tracking = "down";
          m.candidate = r.close;
          m.candidateDate = r.date;
          confirmed = true;
        }
      } else {
        if (r.close < m.candidate) {
          m.candidate = r.close;
          m.candidateDate = r.date;
        }
        if (Math.log(r.close / m.candidate) > thr) {
          m.lower = m.candidate;
          m.tracking = "up";
          m.candidate = r.close;
          m.candidateDate = r.date;
          confirmed = true;
        }
      }
      if (confirmed && m.upper != null && m.lower != null) {
        const newMid = Math.exp((Math.log(m.upper) + Math.log(m.lower)) / 2);
        if (m.mid != null && newMid !== m.mid) {
          m.mode = "in";
          m.target = newMid > m.mid ? 1.5 : 0.5;
        }
        m.mid = newMid;
      }
      if (m.upper != null && m.lower != null && m.mid != null) {
        if (r.close > m.upper && m.mode !== "upbreak") {
          m.mode = "upbreak";
          m.target = 1.5;
        } else if (r.close < m.lower && m.mode !== "downbreak") {
          m.mode = "downbreak";
          m.target = 0.5;
        }
      }
    }
    const ref = machines.find((m) => m.k === CHANNEL_REFERENCE_K);
    if (
      !ref ||
      ref.upper == null ||
      ref.lower == null ||
      ref.mid == null ||
      ref.target == null
    ) {
      continue;
    }
    const voters: ChannelVoterState[] = machines.flatMap((m) =>
      m.upper != null && m.lower != null && m.mid != null && m.target != null
        ? [
            {
              k: m.k,
              lower: m.lower,
              mid: m.mid,
              upper: m.upper,
              mode: m.mode,
              target: m.target,
              tracking: m.tracking,
              candidate: m.candidate,
              candidateDate: m.candidateDate,
            },
          ]
        : [],
    );
    // Until all five machines have a channel (warmup), the vote
    // is not formed and falls back to the k=3 target; by the vote
    // era all five are long since ready. (engine.channelVoteTarget)
    const { votes, voteTarget } = channelVoteTarget(
      voters.map((v) => v.target),
      ref.target,
      CHANNEL_KS.length,
    );
    const rule: ChannelDayState["rule"] =
      r.date >= CHANNEL_VOTE_START ? "vote5" : "k3";
    const target = rule === "vote5" ? voteTarget : ref.target;
    if (prevTarget != null && target !== prevTarget) {
      switches.push({ date: r.date, to: target, close: r.close, rule, votes });
    }
    prevTarget = target;
    days.push({
      date: r.date,
      close: r.close,
      atr,
      lower: ref.lower,
      mid: ref.mid,
      upper: ref.upper,
      mode: ref.mode,
      target,
      tracking: ref.tracking,
      candidate: ref.candidate,
      candidateDate: ref.candidateDate,
      rule,
      k3Target: ref.target,
      votes,
      voteTarget,
      voters,
    });
  }
  const latest = days[days.length - 1];
  if (!latest) return null;
  return { days, latest, switches };
}

// In-process cache: the signal only changes after a close, and the
// index window read refreshes the current month from TWSE, so page
// opens reuse a 10-minute-old computation.
export const channelSignalCache: { current: { at: number; signal: ChannelSignal } | null } = { current: null };

/** Trigger prices from a channel state, worded as the strategy's
 *  own rules (paper account only). Vote-era triggers are the
 *  closes that would flip enough voters to change the majority,
 *  approximated from today's ATR and each voter's bounds /
 *  candidate (the same approximation the k=3 triggers always
 *  used; tomorrow's ATR will shift them slightly). */
export function channelTriggers(
  s: ChannelDayState,
): Array<{ condition: string; price: number; result: string }> {
  if (s.rule === "vote5" && s.voters.length === CHANNEL_KS.length) {
    return channelVoteTriggers(s);
  }
  const out: Array<{ condition: string; price: number; result: string }> = [];
  const thr = CHANNEL_REFERENCE_K * s.atr;
  if (s.target < 1) {
    out.push({
      condition: "收盤站上 k=3 參考通道上緣",
      price: Math.round(s.upper),
      result: `向上突破，目標轉 ${CHANNEL_TARGET_BULLISH} 倍`,
    });
    if (s.tracking === "down") {
      const confirmPrice = s.candidate * Math.exp(thr);
      const newMid = Math.exp(
        (Math.log(s.upper) + Math.log(s.candidate)) / 2,
      );
      out.push({
        condition: `收盤站上確認低點 ${Math.round(s.candidate).toLocaleString("zh-TW")} 的門檻`,
        price: Math.round(confirmPrice),
        result:
          newMid > s.mid
            ? `S 重畫為約 ${Math.round(newMid).toLocaleString("zh-TW")}（往上），目標轉 ${CHANNEL_TARGET_BULLISH} 倍`
            : `S 重畫為約 ${Math.round(newMid).toLocaleString("zh-TW")}（往下），維持 ${CHANNEL_TARGET_BEARISH} 倍`,
      });
    }
    out.push({
      condition: "收盤跌破 k=3 參考通道下緣",
      price: Math.round(s.lower),
      result: `向下跌破，維持 ${CHANNEL_TARGET_BEARISH} 倍`,
    });
  } else {
    out.push({
      condition: "收盤跌破 k=3 參考通道下緣",
      price: Math.round(s.lower),
      result: `向下跌破，目標轉 ${CHANNEL_TARGET_BEARISH} 倍`,
    });
    if (s.tracking === "up") {
      const confirmPrice = s.candidate * Math.exp(-thr);
      const newMid = Math.exp(
        (Math.log(s.lower) + Math.log(s.candidate)) / 2,
      );
      out.push({
        condition: `收盤跌破確認高點 ${Math.round(s.candidate).toLocaleString("zh-TW")} 的門檻`,
        price: Math.round(confirmPrice),
        result:
          newMid < s.mid
            ? `S 重畫為約 ${Math.round(newMid).toLocaleString("zh-TW")}（往下），目標轉 ${CHANNEL_TARGET_BEARISH} 倍`
            : `S 重畫為約 ${Math.round(newMid).toLocaleString("zh-TW")}（往上），維持 ${CHANNEL_TARGET_BULLISH} 倍`,
      });
    }
    out.push({
      condition: "收盤站上 k=3 參考通道上緣",
      price: Math.round(s.upper),
      result: `向上突破，維持 ${CHANNEL_TARGET_BULLISH} 倍`,
    });
  }
  return out;
}

/** Five-k vote triggers: each voter's first flip price in each
 *  direction (breakout past its bound, or confirming its tracked
 *  candidate with S redrawing across), then the close at which
 *  enough voters flip to change the majority, plus the nearest
 *  single-voter flips that only move the vote count. */
function channelVoteTriggers(
  s: ChannelDayState,
): Array<{ condition: string; price: number; result: string }> {
  type Flip = { k: number; price: number };
  // Bearish voters flip bullish at the lower of: closing above
  // their upper bound, or confirming the tracked low with S
  // redrawing upward.
  const upFlips: Flip[] = s.voters
    .filter((v) => v.target < 1)
    .map((v) => {
      const prices = [v.upper];
      if (v.tracking === "down") {
        const newMid = Math.exp((Math.log(v.upper) + Math.log(v.candidate)) / 2);
        if (newMid > v.mid) prices.push(v.candidate * Math.exp(v.k * s.atr));
      }
      return { k: v.k, price: Math.min(...prices) };
    })
    .sort((a, b) => a.price - b.price);
  // Bullish voters flip bearish at the higher of: closing below
  // their lower bound, or confirming the tracked high with S
  // redrawing downward.
  const downFlips: Flip[] = s.voters
    .filter((v) => v.target >= 1)
    .map((v) => {
      const prices = [v.lower];
      if (v.tracking === "up") {
        const newMid = Math.exp((Math.log(v.lower) + Math.log(v.candidate)) / 2);
        if (newMid < v.mid) prices.push(v.candidate * Math.exp(-v.k * s.atr));
      }
      return { k: v.k, price: Math.max(...prices) };
    })
    .sort((a, b) => b.price - a.price);
  const ks = (flips: Flip[]) => flips.map((f) => `k=${f.k}`).join("、");
  const out: Array<{ condition: string; price: number; result: string }> = [];
  if (s.target < 1) {
    const need = 3 - s.votes;
    const flip = upFlips[need - 1];
    if (flip) {
      out.push({
        condition: `收盤站上觸發價（${ks(upFlips.slice(0, need))} 轉偏多，投票達 3/5）`,
        price: Math.round(flip.price),
        result: `五 k 投票轉偏多，目標轉 ${CHANNEL_TARGET_BULLISH} 倍`,
      });
    }
    const nearestUp = upFlips[0];
    if (need > 1 && nearestUp) {
      out.push({
        condition: `收盤站上觸發價（k=${nearestUp.k} 先轉偏多，投票升至 ${s.votes + 1}/5）`,
        price: Math.round(nearestUp.price),
        result: `五 k 投票仍偏空，維持 ${CHANNEL_TARGET_BEARISH} 倍`,
      });
    }
    const nearestDown = downFlips[0];
    if (nearestDown) {
      out.push({
        condition: `收盤跌破觸發價（k=${nearestDown.k} 轉偏空，投票降至 ${s.votes - 1}/5）`,
        price: Math.round(nearestDown.price),
        result: `五 k 投票仍偏空，維持 ${CHANNEL_TARGET_BEARISH} 倍`,
      });
    }
  } else {
    const need = s.votes - 2;
    const flip = downFlips[need - 1];
    if (flip) {
      out.push({
        condition: `收盤跌破觸發價（${ks(downFlips.slice(0, need))} 轉偏空，投票降至 2/5）`,
        price: Math.round(flip.price),
        result: `五 k 投票轉偏空，目標轉 ${CHANNEL_TARGET_BEARISH} 倍`,
      });
    }
    const nearestDown = downFlips[0];
    if (need > 1 && nearestDown) {
      out.push({
        condition: `收盤跌破觸發價（k=${nearestDown.k} 先轉偏空，投票降至 ${s.votes - 1}/5）`,
        price: Math.round(nearestDown.price),
        result: `五 k 投票仍偏多，維持 ${CHANNEL_TARGET_BULLISH} 倍`,
      });
    }
    const nearestUp = upFlips[0];
    if (nearestUp) {
      out.push({
        condition: `收盤站上觸發價（k=${nearestUp.k} 轉偏多，投票升至 ${s.votes + 1}/5）`,
        price: Math.round(nearestUp.price),
        result: `五 k 投票仍偏多，維持 ${CHANNEL_TARGET_BULLISH} 倍`,
      });
    }
  }
  return out;
}

// STOCK_DAY closes for the channel account's two ETFs, fetched per
// month on demand and cached in-process. 00631L closes before its
// 2026-03-31 1-for-22 split are divided by 22 (restated onto the
// post-split scale); 0050 closes are as traded.
export const stockDayCloseCache = new Map<
  string,
  { at: number; closes: Map<string, number> }
>();

export function monthsCovering(fromIso: string, toIso: string): string[] {
  const months: string[] = [];
  const cursor = new Date(`${fromIso.slice(0, 7)}-01T00:00:00`);
  const endYm = toIso.slice(0, 7);
  while (true) {
    const ym = `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, "0")}`;
    if (ym > endYm) break;
    months.push(ym.replace("-", ""));
    cursor.setMonth(cursor.getMonth() + 1);
  }
  return months;
}

export async function loadChannelStateRow(
  ctx: Ctx,
  era: number,
): Promise<typeof schema.simChannelState.$inferSelect | null> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.simChannelState)
    .where(
      and(
        eq(schema.simChannelState.accountKey, CHANNEL_KEY),
        eq(schema.simChannelState.era, era),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

export async function saveChannelState(
  ctx: Ctx,
  era: number,
  signal: ChannelSignal,
  patch: { lastProcessedDate?: string; appliedTarget?: number },
): Promise<void> {
  const db = ctx.db<typeof schema>();
  const s = signal.latest;
  const values = {
    accountKey: CHANNEL_KEY,
    era,
    lastProcessedDate: patch.lastProcessedDate ?? null,
    appliedTarget: patch.appliedTarget ?? null,
    signalDate: s.date,
    signalTarget: s.target,
    channelLower: s.lower,
    channelMid: s.mid,
    channelUpper: s.upper,
    indexClose: s.close,
    atr: s.atr,
    tracking: s.tracking,
    candidate: s.candidate,
    candidateDate: s.candidateDate,
    mode: s.mode,
    signalRule: s.rule,
    bullishVotes: s.votes,
    votesJson: JSON.stringify(s.voters),
    lastSwitchDate:
      signal.switches[signal.switches.length - 1]?.date ?? null,
    switchesJson: JSON.stringify(signal.switches.slice(-20)),
    updatedAt: new Date(),
  };
  const existing = await loadChannelStateRow(ctx, era);
  if (existing) {
    await db
      .update(schema.simChannelState)
      .set({
        ...values,
        // Never move the execution ledger backwards.
        lastProcessedDate:
          patch.lastProcessedDate != null &&
          (existing.lastProcessedDate == null ||
            patch.lastProcessedDate > existing.lastProcessedDate)
            ? patch.lastProcessedDate
            : existing.lastProcessedDate,
        appliedTarget: patch.appliedTarget ?? existing.appliedTarget,
      })
      .where(eq(schema.simChannelState.id, existing.id));
  } else {
    await db
      .insert(schema.simChannelState)
      .values(values)
      .onConflictDoNothing();
  }
}

/** Outcome of a channel-signal lock attempt. `locked` is true
 *  when a lock row for the session exists after the attempt
 *  (newly written, or already present from an earlier attempt
 *  the same day); when false, `reason` says why in words the
 *  closing-batch message can surface verbatim, so a gap in the
 *  half-year review sample is traceable instead of silent.
 *  `alreadyLocked` distinguishes the idempotent re-attempt. */
export type ChannelSignalLockResult = {
  locked: boolean;
  alreadyLocked: boolean;
  reason: string | null;
};

/** Lock today's channel signal after the close (REPORT.md §8
 *  signal lock): direction, target multiple, channel lower / S /
 *  upper and trigger prices, frozen as computed today into
 *  sim_channel_signal_locks. Only the current session is ever
 *  locked, and only on/after go-live — a missed day stays
 *  missing instead of being backfilled from history, and no
 *  pre-go-live session is imported. Insert-if-missing on
 *  (account, date), so the closing batch and a same-evening
 *  page read can both attempt it safely. The guard conditions
 *  are unchanged; a refused attempt now returns its reason
 *  instead of a bare false. */
export async function maybeLockChannelSignal(
  ctx: Ctx,
  era: number,
  signal: ChannelSignal,
): Promise<ChannelSignalLockResult> {
  const day = signal.latest;
  const now = taipeiNowParts();
  if (day.date !== now.today) {
    return {
      locked: false,
      alreadyLocked: false,
      reason: `今日（${now.today}）訊號未鎖定：signal.latest 為 ${day.date}，非今日（MI_5MINS_HIST 今日列尚未刊出，或今日非交易日）`,
    };
  }
  if (day.date < CHANNEL_SIGNAL_LOCK_START) {
    return {
      locked: false,
      alreadyLocked: false,
      reason: `${day.date} 訊號未鎖定：早於鎖定起始日 ${CHANNEL_SIGNAL_LOCK_START}，依設計不鎖定、不回補`,
    };
  }
  if (now.minutes < 13 * 60 + 30) {
    const hh = String(Math.floor(now.minutes / 60)).padStart(2, "0");
    const mm = String(now.minutes % 60).padStart(2, "0");
    return {
      locked: false,
      alreadyLocked: false,
      reason: `今日（${now.today}）訊號未鎖定：尚未過 13:30（目前台北時間 ${hh}:${mm}）`,
    };
  }
  const db = ctx.db<typeof schema>();
  const inserted = await db
    .insert(schema.simChannelSignalLocks)
    .values({
      accountKey: CHANNEL_KEY,
      era,
      date: day.date,
      direction: day.target >= 1 ? "偏多" : "偏空",
      targetMultiple: day.target,
      channelLower: day.lower,
      channelMid: day.mid,
      channelUpper: day.upper,
      indexClose: day.close,
      atr: day.atr,
      mode: day.mode,
      signalRule: day.rule,
      bullishVotes: day.rule === "vote5" ? day.votes : null,
      votesJson:
        day.rule === "vote5" ? JSON.stringify(day.voters) : "[]",
      triggersJson: JSON.stringify(channelTriggers(day)),
      lockedAt: new Date(),
    })
    .onConflictDoNothing()
    .returning({ id: schema.simChannelSignalLocks.id });
  // No row inserted means the (account, date) unique key was
  // already taken: today's signal was locked by an earlier
  // attempt (closing batch or post-close page read), which is
  // a locked state, not a miss.
  return inserted.length > 0
    ? { locked: true, alreadyLocked: false, reason: null }
    : { locked: true, alreadyLocked: true, reason: null };
}

/** Rebalance the channel account to a target multiple at one
 *  session's STOCK_DAY closes. Returns action lines (possibly
 *  empty when the actual multiple is already within the 0.1 band).
 *  Sells run before buys so sale proceeds fund the buys; each
 *  symbol trades at most once (netted), so the no-day-trading rule
 *  in simSell never blocks a rebalance leg. */
export async function rebalanceChannelAccount(
  ctx: Ctx,
  account: SimAccountRow,
  date: string,
  target: number,
  prices: { "0050": number; "00631L": number },
  signalText: string,
): Promise<string[]> {
  const positions = await simAccountPositions(ctx, account.key);
  const held = (symbol: string): number =>
    positions.find((p) => p.symbol === symbol)?.shares ?? 0;
  const mv0050 = held("0050") * prices["0050"];
  const mv00631L = held("00631L") * prices["00631L"];
  const total = account.cash + mv0050 + mv00631L;
  if (!(total > 0)) return [];
  const actual = (mv0050 + 2 * mv00631L) / total;
  if (Math.abs(actual - target) <= CHANNEL_REBALANCE_BAND) return [];

  const want0050 = Math.floor((total * 0.5) / prices["0050"]);
  const want00631L =
    target >= 1 ? Math.floor((total * 0.5) / prices["00631L"]) : 0;
  const lines: string[] = [];
  const legs: Array<{ symbol: "0050" | "00631L"; want: number }> = [
    { symbol: "0050", want: want0050 },
    { symbol: "00631L", want: want00631L },
  ];
  // Target share counts are sized at the closes; execution
  // prices carry the 5 bps slippage (sell below the close, buy
  // above it), recorded per trade separately from commission.
  const execPrice = (close: number, side: "buy" | "sell"): number =>
    Math.round(
      close *
        (side === "buy"
          ? 1 + CHANNEL_SLIPPAGE_RATE
          : 1 - CHANNEL_SLIPPAGE_RATE) *
        10000,
    ) / 10000;
  for (const leg of legs) {
    const diff = held(leg.symbol) - leg.want;
    if (diff <= 0) continue;
    const line = await simSell(ctx, account, {
      date,
      checkpoint: "收盤",
      symbol: leg.symbol,
      price: execPrice(prices[leg.symbol], "sell"),
      shares: diff,
      signal: signalText,
      slippage: {
        bps: CHANNEL_SLIPPAGE_BPS,
        referencePrice: prices[leg.symbol],
      },
    });
    if (line) lines.push(line);
  }
  for (const leg of legs) {
    const diff = leg.want - held(leg.symbol);
    if (diff <= 0) continue;
    const line = await simBuy(ctx, account, {
      date,
      checkpoint: "收盤",
      symbol: leg.symbol,
      price: execPrice(prices[leg.symbol], "buy"),
      shares: diff,
      signal: signalText,
      slippage: {
        bps: CHANNEL_SLIPPAGE_BPS,
        referencePrice: prices[leg.symbol],
      },
    });
    if (line) lines.push(line);
  }
  return lines;
}

// ---------------------------------------------------------------------------
// 轉折通道即時追蹤 (added 2026-12-16, user request: 預設建議（預測）
// on the 回測 page, designed around the existing channel strategy).
// Presentation only: the signal, bounds and trigger prices come from
// the same computeChannelSignal / channelTriggers the paper account
// already runs (ATR 14, five-k vote from the 2026-12-21 signal,
// k=3 before it, 1.5x / 0.5x, close-computed, next-session
// adjustment, 5 bps rebalance slippage), the money figures from
// the channel sim account's own ledger
// valued exactly as getSimAccounts values it, and the buy-and-hold
// 0050 comparison from the same NT$ opening amount at the account's
// opening-session 0050 STOCK_DAY close under the same commission
// model. No new signal logic, no new data source, no stored rows:
// segments before the account opened carry signal dates and index
// moves only (no ledger P&L exists for them), and a segment's ledger
// P&L is measured between account snapshot totals at the adjustment
// closes, stated on the page. Intraday, the locked signal stands and
// the live TAIEX quote is shown against the trigger prices as an
// estimate （推估） — the signal itself still only changes at a close.
// Split placement (2026-12-16, user 「改成拆開放」): live half in the
// 作戰室, history half （分段明細） on the 回測 page; same payload.
// The 分段明細 chart also switches 1/5/15/30/60 分 vs 長期K線 (user
// follow-up same day): short intervals aggregate the Space's
// existing Yahoo ^TWII 1-minute channel (same endpoint the war-room
// script already reads, range=5d for OHLC bars) client-side, with
// the daily channel bounds drawn as trigger-price reference lines;
// on fetch failure the cause is stated and daily bars are never
// dressed up as intraday.
// ---------------------------------------------------------------------------

export const channelIntradayResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  fetchedAt: z.string(),
  /** 1-minute OHLC bars, Taiwan cash session only, oldest first. */
  bars: z.array(
    z.object({
      date: z.string(),
      /** Minutes since midnight, Asia/Taipei (540 = 09:00). */
      minutes: z.number(),
      open: z.number(),
      high: z.number(),
      low: z.number(),
      close: z.number(),
    }),
  ),
  firstDate: z.string().nullable(),
  lastDate: z.string().nullable(),
  lastTime: z.string().nullable(),
  /** True when the newest bar is today's session (still forming or
   *  just closed); false on weekends/holidays/after a stale feed. */
  isToday: z.boolean(),
});

export type ChannelIntradayOut = z.infer<typeof channelIntradayResponse>;

// getMarketTable cache (local-reuse policy): the exchanges' daily
// quote files change at most once per session, so a parsed table is
// reused while it still IS the latest completed session's file, or
// for 10 minutes after any fetch (the post-close publication lag
// window, where a refetch returns the same older file).
type MarketTableCacheEntry = {
  at: number;
  tradeDate: string;
  message: string;
  rows: z.infer<typeof marketTableResponse>["rows"];
};
export const marketTableCache = new Map<string, MarketTableCacheEntry>();

// ---------------------------------------------------------------------------
// Durable board payloads (board_snapshots). The read paths below are
// shared by the page actions and by the batched background refreshes
// (refreshDataBatch / warmMarketData). Each serves the stored
// payload immediately when it already belongs to the latest
// completed session — no recompute, no download — and recomputes
// and overwrites the stored payload only when a newer session
// exists (a stored failure payload is never served). Sector
// rotation keeps its 30-minute reuse window (its inputs are not
// keyed to a single session as strictly). This is the "show the
// stored data first" half of the 2026-12-11 caching policy; the
// overwrite half is the background batches keeping the snapshots
// current so a page open rarely recomputes at all.
// ---------------------------------------------------------------------------

export type InstBoardsOut = z.infer<typeof instBoardsResponse>;
export type MarketTableOut = z.infer<typeof marketTableResponse>;

export async function stockBoardsData(ctx: Ctx): Promise<StockBoards> {
  const market = await loadMarket(ctx);
  if (!market) {
    return {
      ok: false,
      message: "全市場收盤快照尚未建立（背景預熱尚未完成），請稍後再試。",
      tradeDate: "",
      sessionsUsed: 0,
      up: [],
      down: [],
      etfBullish: [],
      validation: null,
    };
  }
  const snap = await loadBoardSnapshot<StockBoards>(ctx, "stock_boards");
  if (snap && snap.tradeDate === market.tradeDate && snap.payload.ok) {
    return snap.payload;
  }
  try {
    const sessions = await buildHistory(market.tradeDate, ctx);
    if (sessions.length < 30) {
      return {
        ok: false,
        message: "全市場歷史資料不足，模型榜暫時無法計算。",
        tradeDate: market.tradeDate,
        sessionsUsed: sessions.length,
        up: [],
        down: [],
        etfBullish: [],
        validation: null,
      };
    }
    const result = computeStockBoards(sessions);
    if (result.ok) {
      await saveBoardSnapshot(ctx, "stock_boards", market.tradeDate, result);
    }
    return result;
  } catch (err) {
    return {
      ok: false,
      message: `模型榜計算失敗：${err instanceof Error ? err.message : String(err)}`,
      tradeDate: market.tradeDate,
      sessionsUsed: 0,
      up: [],
      down: [],
      etfBullish: [],
      validation: null,
    };
  }
}
