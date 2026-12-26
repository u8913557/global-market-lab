import { type Ctx, z } from "./runtime";
import { valuationDay, sameSession } from "./shared/valuation";
import {
  latestQuoteBySymbol,
  personalAccountBases,
  round2,
} from "./shared-market-runtime";
// Totals only, for the 日報 page's 晨間筆記「持股異動」segment: the
// morning-briefing rule is 總市值 + 未實現損益 with no individual
// holdings listed, so this loader never returns per-stock rows.
// Same口徑 as the 持股 page overview and 問一問 (askHoldingsFacts):
// synced-checkpoint base positions （帳號一 / 帳號二, personal-sync)
// adjusted by manual real trades past each checkpoint, marked with the
// latest stored quote per symbol; unified missing-quote
// semantics (P1): an account total is null （不可得） while any
// holding is unquoted (quotedMarketValue discloses the partial
// sum), and the combined line is null unless both accounts are
// complete. When complete, P/L is against the full cost sum.
// The combined line is the two accounts added,
// labelled as such on the page （持股總覽仍分開列示）.
const holdingsTotalsAccountOut = z.object({
  account: z.string(),
  // Null （不可得） while any holding in the account is unquoted
  // (unified missing-quote semantics, P1); quotedMarketValue is
  // the quoted subset's partial sum for disclosure only.
  totalMarketValue: z.number().nullable(),
  quotedMarketValue: z.number().nullable(),
  unrealizedPnl: z.number().nullable(),
  unrealizedPct: z.number().nullable(),
  quotedCount: z.number(),
  holdingCount: z.number(),
});
export const holdingsTotalsResponse = z.object({
  ok: z.boolean(),
  totalMarketValue: z.number().nullable(),
  quotedMarketValue: z.number().nullable(),
  unrealizedPnl: z.number().nullable(),
  unrealizedPct: z.number().nullable(),
  quotedCount: z.number(),
  holdingCount: z.number(),
  // Newest quote trade date behind the totals (null when no quote).
  quoteDate: z.string().nullable(),
  accounts: z.array(holdingsTotalsAccountOut),
});
export type HoldingsTotalsOut = z.infer<typeof holdingsTotalsResponse>;

export async function loadHoldingsTotals(ctx: Ctx): Promise<HoldingsTotalsOut> {
  const quotes = await latestQuoteBySymbol(ctx);
  const positions = ctx.personal.positionSnapshot();
  const day = valuationDay(
    [...quotes.values()]
      .filter((q) => q.symbol !== "o00")
      .map((q) => q.tradeDate),
  );
  const quoteDate = day || null;
  const accounts = personalAccountBases(ctx).map(({ account }) => {
    let holdingCount = 0,
      quotedCount = 0,
      totalMarketValue = 0,
      fullCost = 0,
      quotedCost = 0;
    for (const pos of positions) {
      if (pos.account !== account || pos.shares <= 0) continue;
      holdingCount++;
      const cost = pos.shares * pos.averageCost;
      fullCost += cost;
      const q = quotes.get(pos.code);
      if (q?.latest == null || !sameSession(q.tradeDate, day)) continue;
      quotedCount++;
      totalMarketValue += pos.shares * q.latest;
      quotedCost += cost;
    }
    const allQuoted = holdingCount > 0 && quotedCount === holdingCount;
    // Unified missing-quote semantics (P1): totals null while any
    // holding is unquoted; quotedMarketValue discloses the partial
    // sum. All-quoted arithmetic (mv vs full cost) is unchanged.
    const quotedMv = quotedCount > 0 ? round2(totalMarketValue) : null;
    const mv = allQuoted ? quotedMv : null;
    const pnl = mv != null ? round2(mv - fullCost) : null;
    return {
      account,
      totalMarketValue: mv,
      quotedMarketValue: quotedMv,
      unrealizedPnl: pnl,
      unrealizedPct:
        pnl != null && fullCost > 0 ? round2((pnl / fullCost) * 100) : null,
      quotedCount,
      holdingCount,
      costBasis: fullCost,
      quotedCost,
    };
  });
  // Combined total only when EVERY account is fully quoted;
  // otherwise null with the partial quoted sum disclosed.
  const allComplete =
    accounts.some((a) => a.holdingCount > 0) &&
    accounts.every((a) => !a.holdingCount || a.totalMarketValue != null);
  const combinedMv = allComplete
    ? round2(accounts.reduce((s, a) => s + (a.totalMarketValue ?? 0), 0))
    : null;
  const combinedQuotedMv = accounts.some((a) => a.quotedMarketValue != null)
    ? round2(accounts.reduce((s, a) => s + (a.quotedMarketValue ?? 0), 0))
    : null;
  const combinedPnl =
    combinedMv != null
      ? round2(accounts.reduce((s, a) => s + (a.unrealizedPnl ?? 0), 0))
      : null;
  const combinedCostBasis = accounts.reduce((s, a) => s + a.costBasis, 0);
  return {
    ok: true,
    totalMarketValue: combinedMv,
    quotedMarketValue: combinedQuotedMv,
    unrealizedPnl: combinedPnl,
    unrealizedPct:
      combinedPnl != null && combinedCostBasis > 0
        ? round2((combinedPnl / combinedCostBasis) * 100)
        : null,
    quotedCount: accounts.reduce((s, a) => s + a.quotedCount, 0),
    holdingCount: accounts.reduce((s, a) => s + a.holdingCount, 0),
    quoteDate,
    accounts: accounts.map(
      ({ costBasis: _costBasis, quotedCost: _quotedCost, ...rest }) => rest,
    ),
  };
}
