// TWSE trading-session calendar, shared by the prediction locks,
// the daily report, the sim checkpoint and the quote-freshness
// gates (ported from the self-hosted build, 485ab0a + de6d276).
//
// Pure functions only — no bun:sqlite / setInterval maintenance
// loop here. The built-in table below covers 2026–2027; the
// self-hosted scheduler (maintainCalendar in scheduler.ts)
// refreshes closures from the TWSE holidaySchedule endpoint into
// its exchange_closures table and merges them in via
// addClosures(), so later years stay correct without a code
// change. When that fetch fails, the built-in table still
// applies.

/** Last year the built-in closure table covers. */
export const CALENDAR_BUILTIN_THROUGH = 2027;

// Weekday closures from TWSE holidaySchedule. The exchange also
// lists open days （開始交易/最後交易/補行交易）, which are not
// closures — see closures() below.
const closed = new Set<string>();
for (const [year, dates] of Object.entries({
  2026: "0101 0212 0213 0216 0217 0218 0219 0220 0227 0403 0406 0501 0619 0925 0928 1009 1026 1225",
  2027: "0101 0202 0203 0204 0205 0208 0209 0210 0301 0405 0406 0430 0609 0915 0928 1011 1025 1224 1231",
}))
  for (const md of dates.split(" "))
    closed.add(`${year}-${md.slice(0, 2)}-${md.slice(2)}`);

/** Merge fetched/stored closure dates into the in-memory set. */
export function addClosures(dates: Iterable<string>): void {
  for (const day of dates) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(day)) closed.add(day);
  }
}

export function isSession(day: string): boolean {
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay();
  // Jan 1 is a fixed exchange holiday every year, even past the
  // built-in table.
  return dow >= 1 && dow <= 5 && !day.endsWith("-01-01") && !closed.has(day);
}

export function nextSessionDate(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  do {
    d.setUTCDate(d.getUTCDate() + 1);
  } while (!isSession(d.toISOString().slice(0, 10)));
  return d.toISOString().slice(0, 10);
}

export function prevSessionDate(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  do {
    d.setUTCDate(d.getUTCDate() - 1);
  } while (!isSession(d.toISOString().slice(0, 10)));
  return d.toISOString().slice(0, 10);
}

/** Closure dates for one year from a TWSE holidaySchedule
 *  payload's `data` rows ([date, name, ...]). Open-day rows
 *  （開始交易/最後交易/補行交易） are excluded. */
export function closures(rows: unknown, year: number): string[] {
  if (!Array.isArray(rows)) return [];
  return rows
    .filter(
      (r): r is [string, string, ...unknown[]] =>
        Array.isArray(r) &&
        typeof r[0] === "string" &&
        r[0].startsWith(`${year}-`) &&
        /^\d{4}-\d\d-\d\d$/.test(r[0]) &&
        typeof r[1] === "string" &&
        !/開始交易|最後交易|補行交易/.test(r[1]),
    )
    .map((r) => r[0]);
}

/** Prediction-lock window guard (de6d276): the target must be a
 *  trading session and match the scheduler's expected target
 *  when one is given; a final lock only lands on the target day
 *  itself between 07:30 and 09:00 Taipei, a preliminary lock
 *  only for a future target. Note the trade-off: if the
 *  cron fires late (after 09:00) the final lock is refused for
 *  that day instead of locking with intraday information. */
export function canLock(
  target: string,
  kind: string,
  now: { today: string; minutes: number },
  expected?: string,
): boolean {
  if (!isSession(target) || (expected && target !== expected)) return false;
  return kind === "final"
    ? target === now.today && now.minutes >= 450 && now.minutes < 540
    : target > now.today;
}
