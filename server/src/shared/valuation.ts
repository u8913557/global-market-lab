/** A cached price stays visible, but never value mixed trading dates together. */
export function valuationDay(dates: Iterable<string | undefined>) {
  let latest = "";
  for (const day of dates) if (day && day > latest) latest = day;
  return latest;
}
export function sameSession(day: string | undefined, reference: string) {
  return !!day && day === reference;
}
