export function newer<T>(old: T | null, next: T | null, stamp: (t:T)=>string | null): T | null {
  if (!old) return next;
  if (!next) return old;
  return (stamp(next) ?? "") < (stamp(old) ?? "") ? old : next;
}

// Keep a separate date for each series. Never attach an older value to a new session.
export function mergeSeries<T extends {def:{key:string}; days:{date:string}[]}>(old:T[], next:T[]) {
  const map = new Map(old.map(row => [row.def.key,row]));
  for (const row of next) {
    if (!row.days.length) continue;
    const prior = map.get(row.def.key);
    const chosen = newer(prior ?? null,row,r => r.days.at(-1)?.date ?? null);
    if (chosen) map.set(row.def.key,chosen);
  }
  return [...map.values()];
}
export function cacheLifetime(degraded: boolean) { return degraded ? 10_000 : 60_000; }
