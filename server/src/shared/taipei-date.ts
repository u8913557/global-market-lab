// shared/taipei-date — 台北日期/時刻純函式（server/client 共用、
// 自架同步同名同路徑）。P2 收斂原本六份實作：core.taipeiNowParts、
// etf-constituents.taipeiToday、client App/pages-scores 的
// taipeiTodayIso、intraday.taipeiDateOffset、數處 en-CA 格式化。
// 台北 = UTC+8 無日光節約，全部用 +8h 位移算術（與原 server 實作
// 相同）；Intl 格式化版本在日期邊界與位移算術結果一致。

const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;

function isoOfShifted(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

/** 現在的台北日期/分鐘/星期（dow：0=週日）。 */
export function taipeiNowParts(nowMs: number = Date.now()): {
  today: string;
  minutes: number;
  dow: number;
  nowMs: number;
} {
  const d = new Date(nowMs + TAIPEI_OFFSET_MS);
  return {
    today: isoOfShifted(d),
    minutes: d.getUTCHours() * 60 + d.getUTCMinutes(),
    dow: d.getUTCDay(),
    nowMs,
  };
}

/** 今天台北日期 YYYY-MM-DD。 */
export function taipeiTodayIso(nowMs: number = Date.now()): string {
  return isoOfShifted(new Date(nowMs + TAIPEI_OFFSET_MS));
}

/** daysAgo 天前的台北日期 YYYY-MM-DD（0 = 今天）。 */
export function taipeiDateOffset(
  daysAgo: number,
  nowMs: number = Date.now(),
): string {
  return isoOfShifted(
    new Date(nowMs + TAIPEI_OFFSET_MS - daysAgo * 86400000),
  );
}

/** ISO 日期加減天數（UTC 算術，無時區漂移）。 */
export function isoAddDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** ROC slash date "115/12/01" -> "2026-12-01"；不可解析回 ""。 */
export function rocSlashToIso(raw: string): string {
  const parts = raw.trim().split("/");
  if (parts.length !== 3) return "";
  const y = Number(parts[0]);
  if (!Number.isFinite(y) || y < 100) return "";
  return `${y + 1911}-${(parts[1] ?? "").padStart(2, "0")}-${(parts[2] ?? "").padStart(2, "0")}`;
}

/** Epoch seconds for a Taipei date + minute-of-day (no DST). */
export function taipeiEpochSec(date: string, minute: number): number {
  return Math.floor(Date.parse(`${date}T00:00:00+08:00`) / 1000) + minute * 60;
}
