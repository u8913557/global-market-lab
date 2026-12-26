// Self-hosted: base holdings are empty by default; personal data is
// supplied at runtime via personal-sync, never committed.

export const REAL_HOLDINGS: Record<
  string,
  { shares: number; avgCost: number }
> = {};

export const REAL_HOLDINGS_KGI: Record<
  string,
  { shares: number; avgCost: number }
> = {};

export const BROKER_ACCOUNTS = ["帳號一", "帳號二"] as const;

export const REAL_TOTAL_COST_KGI = 0;

export const REAL_TOTAL_COST = 0;

// ---------------------------------------------------------------------------
// Manual-trade adjustment — the ONE implementation shared by the
// server （問一問持股事實、持股總覽 totals in actions.ts) and the
// client （持股頁 buildPositionTimelines replay in
// pages-personal.tsx). The rule: trades apply on top of the
// broker-screenshot base position in date order (ties by trade
// id); a buy adds shares and re-weights the average cost; a sell
// removes shares at the RUNNING average cost (cost/shares at that
// moment, not the original base average), and an oversell flattens
// the position to shares 0 / cost 0. The arithmetic order below is
// load-bearing — every consumer's shares/avgCost figures are
// bit-identical only while buys add cost before shares and sells
// deduct sold × running-average before reducing shares.
// ---------------------------------------------------------------------------

/** The trade fields the adjustment reads. Both sides' trade rows
 *  satisfy this shape: the server's real_trades rows and the
 *  client's getRealTrades rows (side is the "buy" | "sell" enum on
 *  both). Extra fields (account, symbol, …) are ignored. */
export type HoldingTrade = {
  id: number;
  date: string;
  side: "buy" | "sell";
  shares: number;
  price: number;
  /** Buy fee in cents, folded into cost once; absent = 0. The
   *  average cost is fee-inclusive (broker 持有成本 basis), so no
   *  separate fee amount is added on top anywhere. */
  feeCents?: number;
};

/** Running position while replaying trades: shares held and their
 *  total cost (average cost = cost / shares). */
export type PositionCostState = { shares: number; cost: number };

/** Apply one manual trade to a running position, returning the new
 *  state (the input state is not mutated). */
export function applyTrade(
  state: PositionCostState,
  trade: Pick<HoldingTrade, "side" | "shares" | "price" | "feeCents">,
): PositionCostState {
  let { shares, cost } = state;
  if (trade.side === "buy") {
    cost += trade.shares * trade.price + (trade.feeCents ?? 0) / 100;
    shares += trade.shares;
  } else {
    const avg = shares > 0 ? cost / shares : 0;
    const sold = Math.min(trade.shares, shares);
    cost -= sold * avg;
    shares -= sold;
    if (shares <= 0) {
      shares = 0;
      cost = 0;
    }
  }
  return { shares, cost };
}

/** Base position plus all of `trades` (sorted by date, then id),
 *  as { shares, avgCost } — avgCost is 0 when nothing is held. */
export function adjustPosition(
  base: { shares: number; avgCost: number },
  trades: readonly HoldingTrade[],
): { shares: number; avgCost: number } {
  let state: PositionCostState = {
    shares: base.shares,
    cost: base.shares * base.avgCost,
  };
  const sorted = trades
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  for (const t of sorted) {
    state = applyTrade(state, t);
  }
  return {
    shares: state.shares,
    avgCost: state.shares > 0 ? state.cost / state.shares : 0,
  };
}
