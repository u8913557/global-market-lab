export type Receipt = { payDate: string; confirmed?: boolean | null };
export function paidBy(r: Receipt, day: string) {
  return r.payDate <= day && r.confirmed !== false;
}

export function eligibleShares(
  current: number,
  exDate: string,
  trades: readonly { date: string; side: string; shares: number }[],
) {
  return Math.max(
    0,
    trades.reduce(
      (qty, t) =>
        t.date < exDate ? qty : qty + (t.side === "buy" ? -t.shares : t.shares),
      current,
    ),
  );
}
