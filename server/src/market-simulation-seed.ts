import { type Ctx } from "./runtime";
import { CHANNEL_TARGET_BEARISH } from "./shared/constants";
import * as schema from "./schema";
import { SIM_OPEN_DATE, SIM_TEMPLATE_ACCOUNTS } from "./shared-backtest-model";
import { eq } from "drizzle-orm";
import { STARTING_CASH, round2, taipeiNowParts } from "./shared-market-runtime";
import {
  CHANNEL_KEY,
  maxAffordableShares,
  monthsCovering,
  saveChannelState,
  simAccountPositions,
  simBuy,
  upsertSimSnapshot,
} from "./shared-simulation-engine";
import { fetchStockDayCloses, loadChannelSignal } from "./market-channel-inputs";

/** Idempotent seeding of the 模擬交易 layer: the comparison
 * accounts with NT$1,000,000 cash and zero shares (the original four
 * opened 2026-12-02; the weekly / hht method accounts and the bbands
 * template account open on the day they are first seeded). The
 * mantra account is NOT seeded here: its ledger lives in the
 * portfolio tables and its snapshots are written by the daily
 * checkpoints and by (re)starts. Existing rows are never
 * overwritten. */
export async function ensureSimSeed(
  ctx: Ctx,
): Promise<{ created: string[]; problems: string[] }> {
  const db = ctx.db<typeof schema>();
  const created: string[] = [];
  const problems: string[] = [];
  const now = new Date();

  for (const tpl of SIM_TEMPLATE_ACCOUNTS) {
    const existing = await db
      .select()
      .from(schema.simAccounts)
      .where(eq(schema.simAccounts.key, tpl.key))
      .limit(1);
    if (existing[0]) {
      // The rule note is code-owned descriptive copy (the strategy
      // definition), not account data: keep the stored copy in sync
      // when the template's wording changes (e.g. the weekly
      // account's direction rule, revised 2026-12-08). Cash,
      // positions and trades are never touched here.
      if (existing[0].ruleNote !== tpl.ruleNote) {
        await db
          .update(schema.simAccounts)
          .set({ ruleNote: tpl.ruleNote, updatedAt: now })
          .where(eq(schema.simAccounts.key, tpl.key));
      }
      continue;
    }
    // Cash-only opening (user's 2026-12-01 revision): NT$1,000,000
    // cash, zero shares — no granted positions, no opening trades.
    // The original four open on SIM_OPEN_DATE; accounts added later
    // (dynamicStart) open on the day they are first seeded, never
    // backdated. The 轉折通道 account is the one exception: its
    // opening state is pinned to the 2026-12-11 close (openDate),
    // and its opening allocation (50% into 0050 at that close) is
    // recorded below as the era's first trade.
    const openDate =
      tpl.openDate ??
      (tpl.dynamicStart ? taipeiNowParts().today : SIM_OPEN_DATE);
    await db.insert(schema.simAccounts).values({
      key: tpl.key,
      label: tpl.label,
      startDate: openDate,
      startingCash: STARTING_CASH,
      openingValue: 0,
      openingTotal: STARTING_CASH,
      cash: STARTING_CASH,
      ruleNote: tpl.ruleNote,
      createdAt: now,
      updatedAt: now,
    });
    await upsertSimSnapshot(
      ctx,
      tpl.key,
      openDate,
      STARTING_CASH,
      0,
      STARTING_CASH,
      1,
    );
    created.push(`${tpl.label}（現金 NT$1,000,000・持股 0）`);
    if (tpl.key === CHANNEL_KEY) {
      // Opening allocation at the pinned 2026-12-11 close: target
      // 0.5x = 50% of the NT$1,000,000 in 0050, the rest cash, at
      // that session's STOCK_DAY close. If the close cannot be
      // fetched now, the account stays all-cash and the closing
      // batch performs the opening allocation on its next run
      // (runChannelClose treats the opening session specially).
      try {
        const closes = await fetchStockDayCloses(
          "0050",
          monthsCovering(openDate, openDate),
        );
        const price = closes.get(openDate);
        const accRows = await db
          .select()
          .from(schema.simAccounts)
          .where(eq(schema.simAccounts.key, CHANNEL_KEY))
          .limit(1);
        const acc = accRows[0];
        if (price != null && acc) {
          const line = await simBuy(ctx, acc, {
            date: openDate,
            checkpoint: "收盤",
            symbol: "0050",
            price,
            shares: maxAffordableShares(STARTING_CASH * 0.5, price),
            signal: `轉折通道開局配置（${openDate} 收盤訊號目標 0.5 倍）：50% 資金買進 0050、其餘現金`,
          });
          if (line) {
            const posRows = await simAccountPositions(ctx, acc.key);
            const positionsValue = round2(
              posRows.reduce(
                (sum, p) => sum + (p.shares > 0 ? p.shares * price : 0),
                0,
              ),
            );
            await upsertSimSnapshot(
              ctx,
              acc.key,
              openDate,
              acc.cash,
              positionsValue,
              round2(acc.cash + positionsValue),
              acc.era,
            );
            const signal = await loadChannelSignal(ctx);
            if (signal) {
              await saveChannelState(ctx, acc.era, signal, {
                lastProcessedDate: openDate,
                appliedTarget: CHANNEL_TARGET_BEARISH,
              });
            }
          }
        }
      } catch {
        // Opening allocation deferred to the closing batch.
      }
    }
  }
  return { created, problems };
}
