type Flow = { date: string; amount: number };
type Point = { date: string; total: number };
const time = (s: string) => Date.parse(s) / 86400000;
export function xirr(flows: Flow[]) {
  const origin = flows[0]?.date;
  if (
    !origin ||
    !flows.some((f) => f.amount > 0) ||
    !flows.some((f) => f.amount < 0)
  )
    return null;
  const value = (rate: number) =>
    flows.reduce(
      (sum, f) =>
        sum +
        f.amount * Math.exp((-rate * (time(f.date) - time(origin))) / 365),
      0,
    );
  let low = -12,
    high = 12;
  if (!(value(low) > 0 && value(high) < 0)) return null;
  for (let i = 0; i < 90; i++) {
    const mid = (low + high) / 2;
    if (value(mid) > 0) low = mid;
    else high = mid;
  }
  return Math.expm1((low + high) / 2);
}
// End-of-day flows. A dividend and its subsequent purchase offset exactly once.
export function performance(points: Point[], cash: Flow[]) {
  const first = points[0],
    last = points.at(-1);
  if (!first || !last || first.date >= last.date || first.total <= 0)
    return null;
  const flows = cash
    .filter((f) => f.date > first.date && f.date <= last.date)
    .sort((a, b) => a.date.localeCompare(b.date));
  let wealth = 1,
    peak = 1,
    drawdown = 0,
    prior = first.total,
    i = 0;
  for (const p of points.slice(1)) {
    let net = 0;
    while (i < flows.length && flows[i]!.date <= p.date)
      net += flows[i++]!.amount;
    if (prior <= 0 || p.total + net < 0) return null;
    wealth *= (p.total + net) / prior;
    peak = Math.max(peak, wealth);
    drawdown = Math.min(drawdown, wealth / peak - 1);
    prior = p.total;
  }
  const timed = [
    { date: first.date, amount: -first.total },
    ...flows,
    { date: last.date, amount: last.total },
  ];
  return {
    twr: wealth - 1,
    drawdown,
    xirr: xirr(timed),
    profit: timed.reduce((s, f) => s + f.amount, 0),
  };
}
