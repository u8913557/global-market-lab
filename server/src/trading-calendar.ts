import type { Database } from "bun:sqlite";

// Weekday closures from TWSE holidaySchedule. The exchange also lists open days.
const closed = new Set<string>();
for (const [year, dates] of Object.entries({
  2026: "0101 0212 0213 0216 0217 0218 0219 0220 0227 0403 0406 0501 0619 0925 0928 1009 1026 1225",
  2027: "0101 0202 0203 0204 0205 0208 0209 0210 0301 0405 0406 0430 0609 0915 0928 1011 1025 1224 1231",
})) for (const md of dates.split(" ")) closed.add(year + "-" + md.slice(0,2) + "-" + md.slice(2));

export function isSession(day: string) {
  const dow = new Date(day + "T00:00:00Z").getUTCDay();
  return dow >= 1 && dow <= 5 && !day.endsWith("-01-01") && !closed.has(day);
}
export function nextSessionDate(day: string) {
  const d = new Date(day + "T00:00:00Z");
  do { d.setUTCDate(d.getUTCDate()+1); } while (!isSession(d.toISOString().slice(0,10)));
  return d.toISOString().slice(0,10);
}
export function closures(rows: unknown, year: number): string[] {
  if (!Array.isArray(rows)) return [];
  return rows.filter(r => Array.isArray(r) && typeof r[0] === "string" &&
    r[0].startsWith(year+"-") && /^\d{4}-\d\d-\d\d$/.test(r[0]) &&
    typeof r[1] === "string" && !/開始交易|最後交易|補行交易/.test(r[1])).map(r => r[0]);
}
export function maintainCalendar(db: Database) {
  db.exec("CREATE TABLE IF NOT EXISTS exchange_closures (day TEXT PRIMARY KEY)");
  for (const row of db.query<{day:string},[]>("SELECT day FROM exchange_closures").all()) closed.add(row.day);
  const refresh = async () => {
    const y = new Date(Date.now()+28800000).getUTCFullYear();
    for (const year of [y,y+1]) {
      try {
        const r = await fetch("https://www.twse.com.tw/rwd/zh/holidaySchedule/holidaySchedule?response=json&date="+year+"0101",
          {signal:AbortSignal.timeout(8000)});
        if (!r.ok) continue;
        const dates = closures(((await r.json()) as {data:unknown}).data,year);
        if (dates.length < 5) continue;
        const save = db.query("INSERT OR IGNORE INTO exchange_closures VALUES (?)");
        for (const date of dates) { save.run(date); closed.add(date); }
      } catch { console.warn("Using saved exchange calendar", year); }
    }
  };
  void refresh();
  setInterval(refresh, 6*3600000).unref();
}

export function canLock(target: string, kind: string, now: {today:string; minutes:number}, expected?:string) {
  if (!isSession(target) || (expected && target !== expected)) return false;
  return kind === "final" ? target === now.today && now.minutes >= 450 && now.minutes < 540 : target > now.today;
}
