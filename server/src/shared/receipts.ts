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

/** 可再投入股息餘額（元）：累計已入帳實收 − 已再投入。
 *  只計 paidBy 的紀錄，未發放/待確認不提前使用。 */
export function reinvestableBalance(
  receipts: readonly (Receipt & { netAmount: number })[],
  reinvested: number,
  day: string,
): number {
  const earned = receipts
    .filter((r) => paidBy(r, day))
    .reduce((s, r) => s + r.netAmount, 0);
  return earned - reinvested;
}
