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
import { valuePositions } from "./engine";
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

  // Freshest tradeDate across ALL quotes (indices included, as in
  // stockWeeklyData's latestIso): a quote older than that is not
  // a latest price (halted/missing in the newest session), so —
  // exactly as the sim accounts — it does not value the position.
  // A uniform weekend/holiday snapshot shares one date and flags
  // nothing.
  let freshestTradeDate = "";
  for (const q of quotes.values()) {
    if (q.tradeDate && q.tradeDate > freshestTradeDate)
      freshestTradeDate = q.tradeDate;
  }
  const valuation = valuePositions(
    positionRows.filter((p) => p.shares > 0),
    (symbol) => {
      const q = quotes.get(symbol);
      return q && q.tradeDate === freshestTradeDate ? q.latest : null;
    },
  );
  const positions: z.infer<typeof positionOut>[] = valuation.valued.map(
    (p) => ({
      symbol: p.symbol,
      name: p.name,
      shares: p.shares,
      avgCost: p.avgCost,
      latestPrice: p.latestPrice,
      marketValue: p.marketValue,
      unrealizedPnl: p.unrealizedPnl,
      unrealizedPct: p.unrealizedPct,
    }),
  );

  const realizedPnl = tradeRows.reduce(
    (sum, t) => sum + (t.realizedPnl ?? 0),
    0,
  );

  return {
    startingCash: state.startingCash,
    cash: state.cash,
    positionsValue: valuation.positionsValue,
    quotedPositionsValue: valuation.quotedValue,
    totalAssets: valuation.totalAssets(state.cash),
    unrealizedPnl: valuation.unrealizedPnl,
    realizedPnl: round2(realizedPnl),
    positions,
    staleSymbols: valuation.missingSymbols,
    quotedCount: valuation.quotedCount,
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
