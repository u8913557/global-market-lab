export type Asset = { code: string; mv: number; shares: number };
export function plan(
  rows: Asset[],
  targets: Record<string, number>,
  budget: number,
) {
  if (
    !Number.isFinite(budget) ||
    budget < 0 ||
    !rows.length ||
    rows.some(
      (r) =>
        !(r.mv > 0 && r.shares > 0) ||
        !Number.isFinite(targets[r.code]) ||
        targets[r.code]! < 0,
    )
  )
    return null;
  if (Math.abs(rows.reduce((s, r) => s + targets[r.code]!, 0) - 100) > 0.001)
    return null;
  const total = rows.reduce((s, r) => s + r.mv, 0);
  const gaps = rows.map((r) =>
    Math.max(0, ((total + budget) * targets[r.code]!) / 100 - r.mv),
  );
  const need = gaps.reduce((s, x) => s + x, 0);
  let spent = 0;
  const orders = rows.map((r, i) => {
    const price = r.mv / r.shares;
    const qty = need ? Math.floor((budget * gaps[i]!) / need / price) : 0;
    const amount = qty * price;
    spent += amount;
    return {
      ...r,
      qty,
      amount,
      before: (r.mv / total) * 100,
      after: ((r.mv + amount) / (total + budget)) * 100,
    };
  });
  return { orders, spent, cash: Math.max(0, budget - spent) };
}
