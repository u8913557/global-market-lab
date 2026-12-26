import { type Ctx, z } from "./runtime";
import {
  MANTRA_ERA_START,
  ensurePortfolioState,
  latestQuoteBySymbol,
  mantraArchiveOut,
  portfolioOut,
  positionOut,
  quoteOut,
  round2,
  toPortfolioTradeOut,
} from "./shared-market-runtime";
import * as schema from "./schema";
import { and, asc, desc, eq } from "drizzle-orm";
import {
  maxDrawdownPctOf,
  repairInterruptedMantraRestart,
  repairMantraLedgerIfTorn,
} from "./shared-simulation-engine";

/** The closed era's archive for the current portfolio view, or
 *  null while era 1 is still live. Reads the frozen mantra_archives
 *  row plus the era's own trades and snapshot curve — history is
 *  read back exactly as recorded, never recomputed. */
async function loadMantraArchive(
  ctx: Ctx,
  currentEra: number,
): Promise<z.infer<typeof mantraArchiveOut> | null> {
  if (currentEra < 2) return null;
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.mantraArchives)
    .where(eq(schema.mantraArchives.era, currentEra - 1))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  const tradeRows = await db
    .select()
    .from(schema.portfolioTrades)
    .where(eq(schema.portfolioTrades.era, row.era))
    .orderBy(desc(schema.portfolioTrades.id));
  const snaps = await db
    .select()
    .from(schema.simSnapshots)
    .where(
      and(
        eq(schema.simSnapshots.accountKey, "mantra"),
        eq(schema.simSnapshots.era, row.era),
      ),
    )
    .orderBy(asc(schema.simSnapshots.date));
  const curve = snaps
    .filter((s) => s.date >= row.startDate && s.date <= row.endDate)
    .map((s) => ({ date: s.date, total: s.totalAssets }));
  let positions: z.infer<typeof mantraArchiveOut>["positions"] = [];
  try {
    const parsed = JSON.parse(row.positionsJson) as unknown;
    if (Array.isArray(parsed)) {
      positions = parsed
        .filter(
          (p): p is { symbol: string; name: string; shares: number; avgCost: number } =>
            typeof p === "object" &&
            p !== null &&
            typeof (p as { symbol?: unknown }).symbol === "string" &&
            typeof (p as { shares?: unknown }).shares === "number",
        )
        .map((p) => ({
          symbol: p.symbol,
          name: typeof p.name === "string" ? p.name : p.symbol,
          shares: p.shares,
          avgCost: typeof p.avgCost === "number" ? p.avgCost : 0,
        }));
    }
  } catch {
    positions = [];
  }
  return {
    era: row.era,
    startDate: row.startDate,
    endDate: row.endDate,
    startingCash: row.startingCash,
    openingTotal: row.openingTotal,
    finalCash: row.finalCash,
    finalPositionsValue: row.finalPositionsValue,
    finalTotalAssets: row.finalTotalAssets,
    returnPct:
      row.openingTotal > 0
        ? Math.round(
            ((row.finalTotalAssets - row.openingTotal) / row.openingTotal) *
              10000,
          ) / 100
        : null,
    maxDrawdownPct: maxDrawdownPctOf(curve.map((c) => c.total)),
    positions,
    trades: tradeRows.map(toPortfolioTradeOut),
    curve,
  };
}

export async function loadPortfolio(
  ctx: Ctx,
  quotesBySymbol?: Map<string, z.infer<typeof quoteOut>>,
): Promise<z.infer<typeof portfolioOut>> {
  const db = ctx.db<typeof schema>();
  // Integrity repairs first (all no-ops on a healthy ledger): a
  // manual restart torn mid-flight is completed, then any cash /
  // position state that disagrees with the era's trade history is
  // rebuilt from the trades.
  await repairInterruptedMantraRestart(ctx);
  await repairMantraLedgerIfTorn(ctx);
  const state = await ensurePortfolioState(ctx);
  const positionRows = await db
    .select()
    .from(schema.positions)
    .orderBy(asc(schema.positions.symbol));
  const tradeRows = await db
    .select()
    .from(schema.portfolioTrades)
    .where(eq(schema.portfolioTrades.era, state.era))
    .orderBy(desc(schema.portfolioTrades.id));
  // Callers that already loaded the quotes (loadLedger) pass them
  // in so the same snapshot set values the portfolio — no second
  // latestQuoteBySymbol round trip, and the ledger's quotes and
  // portfolio marks can never disagree within one response.
  const quotes = quotesBySymbol ?? (await latestQuoteBySymbol(ctx));

  let positionsValue = 0;
  let unrealizedPnl = 0;
  const positions: z.infer<typeof positionOut>[] = positionRows
    .filter((p) => p.shares > 0)
    .map((p) => {
      const latest = quotes.get(p.symbol)?.latest ?? null;
      const markPrice = latest ?? p.avgCost;
      const marketValue = round2(markPrice * p.shares);
      const pnl = round2((markPrice - p.avgCost) * p.shares);
      positionsValue += marketValue;
      unrealizedPnl += pnl;
      return {
        symbol: p.symbol,
        name: p.name,
        shares: p.shares,
        avgCost: p.avgCost,
        latestPrice: latest,
        marketValue,
        unrealizedPnl: pnl,
        unrealizedPct:
          p.avgCost > 0
            ? Math.round(((markPrice - p.avgCost) / p.avgCost) * 10000) / 100
            : null,
      };
    });

  const realizedPnl = tradeRows.reduce(
    (sum, t) => sum + (t.realizedPnl ?? 0),
    0,
  );

  // Stale disclosure only — derived from the same quote snapshot,
  // no numeric field above changes. Freshest tradeDate is the
  // newest across ALL quotes (indices included, as in
  // stockWeeklyData's latestIso) so a suspended holding's old
  // quote is flagged even when it is the only position, while a
  // uniform weekend/holiday snapshot flags nothing.
  let freshestTradeDate = "";
  for (const q of quotes.values()) {
    if (q.tradeDate && q.tradeDate > freshestTradeDate)
      freshestTradeDate = q.tradeDate;
  }
  const staleSymbols = positions
    .filter((p) => {
      const q = quotes.get(p.symbol);
      return (
        !q || q.latest == null || !q.tradeDate || q.tradeDate !== freshestTradeDate
      );
    })
    .map((p) => p.symbol);

  return {
    startingCash: state.startingCash,
    cash: state.cash,
    positionsValue: round2(positionsValue),
    totalAssets: round2(state.cash + positionsValue),
    unrealizedPnl: round2(unrealizedPnl),
    realizedPnl: round2(realizedPnl),
    positions,
    staleSymbols,
    quotedCount: positions.length - staleSymbols.length,
    trades: tradeRows.map(toPortfolioTradeOut),
    era: state.era,
    // Every era opens cash-only, so the opening total is always
    // the era's starting cash; the open date is the era's recorded
    // start (MANTRA_ERA_START only backstops a missing value on
    // the current era 1).
    openDate: state.eraStartDate ?? MANTRA_ERA_START,
    openingTotal: state.startingCash,
    archive: await loadMantraArchive(ctx, state.era),
  };
}
