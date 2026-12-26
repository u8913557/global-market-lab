// Manual-trade adjustment logic (client copy of the shared rule in
// server/src/real-holdings-logic.ts). Kept apart from data.ts
// holdings data so syncing logic never touches position data.
/** One manual-trade step on a position state: buys add shares and
 *  re-weight the average cost; sells remove shares at the running
 *  average (an oversell flattens the position). Same rule as the
 *  server's askAdjustPosition loop, so client timelines agree
 *  with the server's per-call adjustment. */
export function applyTrade(
  state: { shares: number; cost: number },
  t: { side: "buy" | "sell"; shares: number; price: number; feeCents?: number },
): { shares: number; cost: number } {
  let { shares, cost } = state;
  if (t.side === "buy") {
    cost += t.shares * t.price + (t.feeCents ?? 0) / 100; // buy fee folded into cost once
    shares += t.shares;
  } else {
    const avg = shares > 0 ? cost / shares : 0;
    const sold = Math.min(t.shares, shares);
    cost -= sold * avg;
    shares -= sold;
    if (shares <= 0) {
      shares = 0;
      cost = 0;
    }
  }
  return { shares, cost };
}

