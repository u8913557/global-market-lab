// services/http-cache — fetch helper 與 durable download 快取層
// （P2 自 core.ts 拆出）：下載資料存本地 DB、不重複下載、只補
// 缺少或新的；ambient ctx 見 ctx.ts。
import * as schema from "../schema";
import { addClosures, CALENDAR_BUILTIN_THROUGH, closures as calendarClosures } from "../trading-calendar";
import { eq, sql } from "drizzle-orm";
import { taipeiNowParts } from "../shared/taipei-date";
import { storeCtx } from "./ctx";

/** Human-readable fetch failure, keeping the transport cause code
 *  (ECONNRESET / ETIMEDOUT / ...) that Bun/undici bury in
 *  `error.cause` — the 2026-12-22 quote-refresh failures surfaced
 *  only as a bare "fetch failed" / "The operation was aborted",
 *  which made the reset-vs-timeout distinction invisible in the
 *  stored failure reason. */
export function describeFetchError(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const cause = (err as { cause?: unknown }).cause;
  const code =
    cause != null && typeof cause === "object" && "code" in cause
      ? String((cause as { code?: unknown }).code ?? "")
      : "";
  const causeMessage =
    cause instanceof Error && cause.message !== err.message
      ? cause.message
      : "";
  const detail = [code, causeMessage].filter(Boolean).join(" ");
  return detail ? `${err.message}（${detail}）` : err.message;
}


export function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}


export async function fetchJson(
  url: string,
  timeoutMs = 20000,
  extraHeaders?: Record<string, string>,
): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0", ...extraHeaders },
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
    return await res.json();
  } catch (err) {
    // Re-throw with the cause code attached (see describeFetchError);
    // HTTP errors keep their "HTTP <status> from <host>" prefix so
    // callers matching on it are unaffected.
    throw new Error(describeFetchError(err));
  } finally {
    clearTimeout(timer);
  }
}


// ROC date "1151127" -> "2026-11-27"; "" when the format is not
// exactly 7 digits (callers treat "" as missing data — never store
// the raw string as a tradeDate).
export function rocToIso(raw: string): string {
  const s = raw.trim();
  if (!/^\d{7}$/.test(s)) return "";
  const year = Number(s.slice(0, 3)) + 1911;
  return `${year}-${s.slice(3, 5)}-${s.slice(5, 7)}`;
}


// "HH:MM" / "HH:MM:SS" -> minutes since midnight; -1 when
// unparsable. Time-of-day comparisons go through this instead of
// string comparison, which silently breaks if a source ever drops
// zero-padding (e.g. "9:05" vs "13:30").
export function tradeTimeMinutes(raw: string): number {
  const m = /^(\d{1,2}):(\d{2})/.exec(raw.trim());
  if (!m) return -1;
  return Number(m[1]) * 60 + Number(m[2]);
}


export function parseNum(value: string | undefined | null): number | null {
  if (value == null) return null;
  const n = Number.parseFloat(String(value).replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : null;
}



type DownloadCacheRow = {
  key: string;
  dataset: string;
  payload: string;
  source: string;
  dataDate: string | null;
  fetchedAt: Date;
  expiresAt: Date | null;
};


export async function dlGet(key: string): Promise<DownloadCacheRow | null> {
  const ctx = storeCtx();
  if (!ctx) return null;
  try {
    const db = ctx.db<typeof schema>();
    const rows = await db
      .select()
      .from(schema.downloadCache)
      .where(eq(schema.downloadCache.key, key))
      .limit(1);
    return rows[0] ?? null;
  } catch {
    return null;
  }
}


/** Store one download_cache row. ttlMs null = final, never refetch. */
export async function dlPut(
  key: string,
  dataset: string,
  payload: unknown,
  source: string,
  dataDate: string | null,
  ttlMs: number | null,
): Promise<void> {
  const ctx = storeCtx();
  if (!ctx) return;
  try {
    const db = ctx.db<typeof schema>();
    const now = new Date();
    const values = {
      key,
      dataset,
      payload: JSON.stringify(payload ?? null),
      source,
      dataDate,
      fetchedAt: now,
      expiresAt: ttlMs == null ? null : new Date(now.getTime() + ttlMs),
    };
    await db
      .insert(schema.downloadCache)
      .values(values)
      .onConflictDoUpdate({ target: schema.downloadCache.key, set: values });
  } catch {
    // Cache write failure must not fail the read that fetched the
    // data; the next read simply downloads again (old behaviour).
  }
}


export function dlIsFresh(row: DownloadCacheRow | null): boolean {
  if (!row) return false;
  return row.expiresAt == null || row.expiresAt.getTime() > Date.now();
}


export function dlParse<T>(row: DownloadCacheRow | null): T | null {
  if (!row) return null;
  try {
    return JSON.parse(row.payload) as T;
  } catch {
    return null;
  }
}


// TWSE session-calendar refresh (Space counterpart of the
// self-hosted maintainCalendar loop, which relied on bun:sqlite +
// setInterval): closures for this year and next are fetched from
// the TWSE holidaySchedule endpoint at most every 6 hours per
// process, stored in the download cache, and merged into the
// trading-calendar module's in-memory set. The built-in table
// covers through CALENDAR_BUILTIN_THROUGH, so a failed fetch is
// only surfaced (as a snapshot error) once the current year is
// past that table and no stored closures cover it — then the
// session judgement may be wrong on holidays and must say so.
let exchangeCalendarCheckedAt = 0;

let exchangeCalendarNote: string | null = null;


export async function ensureExchangeCalendar(): Promise<string | null> {
  if (Date.now() - exchangeCalendarCheckedAt < 6 * 3600 * 1000) {
    return exchangeCalendarNote;
  }
  exchangeCalendarCheckedAt = Date.now();
  const year = Number(taipeiNowParts().today.slice(0, 4));
  const row = await dlGet("exchange-closures");
  const stored = dlParse<{ dates: string[] }>(row);
  const storedDates = Array.isArray(stored?.dates) ? stored.dates : [];
  if (storedDates.length) addClosures(storedDates);
  if (dlIsFresh(row) && storedDates.length) {
    exchangeCalendarNote = null;
    return null;
  }
  const fetched: string[] = [];
  await Promise.all(
    [year, year + 1].map(async (y) => {
      try {
        const r = await fetch(
          `https://www.twse.com.tw/rwd/zh/holidaySchedule/holidaySchedule?response=json&date=${y}0101`,
          { signal: AbortSignal.timeout(8000) },
        );
        if (!r.ok) return;
        const dates = calendarClosures(
          ((await r.json()) as { data: unknown }).data,
          y,
        );
        if (dates.length >= 5) fetched.push(...dates);
      } catch {
        // Keep the stored / built-in calendar for this year.
      }
    }),
  );
  if (fetched.length) {
    addClosures(fetched);
    const merged = [...new Set([...storedDates, ...fetched])].sort();
    await dlPut(
      "exchange-closures",
      "exchange_calendar",
      { dates: merged },
      "證交所休市日曆（holidaySchedule）",
      null,
      6 * 3600 * 1000,
    );
  }
  const covered =
    year <= CALENDAR_BUILTIN_THROUGH ||
    [...storedDates, ...fetched].some((d) => d.startsWith(`${year}-`));
  exchangeCalendarNote = covered
    ? null
    : `證交所休市日曆未取得（${year} 年不在內建休市表內，休市判斷可能不準）`;
  return exchangeCalendarNote;
}


/** DB-backed download: serve the stored payload while fresh
 *  (expires_at in the future, or final); only when missing/stale
 *  run the fetcher once, store its result, and serve that. On a
 *  fetch failure with a stale stored copy, the stored copy is
 *  served (labelled by its fetchedAt via the return) instead of
 *  failing — callers that must surface errors check fromCache /
 *  fetchedAt. Without a stored copy the error propagates, exactly
 *  like the old direct fetch. */
export async function cachedDownload<T>(
  key: string,
  dataset: string,
  source: string,
  ttlMs: number | null,
  fetcher: () => Promise<T>,
  dataDateOf?: (value: T) => string | null,
): Promise<{ value: T; fromCache: boolean; fetchedAt: number }> {
  const row = await dlGet(key);
  if (dlIsFresh(row)) {
    const value = dlParse<T>(row);
    if (value != null && row) {
      return { value, fromCache: true, fetchedAt: row.fetchedAt.getTime() };
    }
  }
  try {
    const value = await fetcher();
    await dlPut(key, dataset, value, source, dataDateOf?.(value) ?? null, ttlMs);
    return { value, fromCache: false, fetchedAt: Date.now() };
  } catch (err) {
    const stale = dlParse<T>(row);
    if (stale != null && row) {
      return { value: stale, fromCache: true, fetchedAt: row.fetchedAt.getTime() };
    }
    throw err;
  }
}


/** Chunked upsert for the durable market stores. Rows are plain
 *  column objects; target is the table's unique key columns. */
export async function upsertChunked(
  table:
    | typeof schema.intradayPoints
    | typeof schema.openingBars
    | typeof schema.yahooDailyBars
    | typeof schema.yahooDividendEvents
    | typeof schema.taifexFuturesDaily
    | typeof schema.txNightSnapshots
    | typeof schema.liveOrderBooks
    | typeof schema.mopsAnnouncements,
  rows: Array<Record<string, unknown>>,
  target: unknown[],
  updateColumns: string[],
): Promise<void> {
  const ctx = storeCtx();
  if (!ctx || rows.length === 0) return;
  const db = ctx.db<typeof schema>();
  try {
  for (let i = 0; i < rows.length; i += 200) {
    const chunk = rows.slice(i, i + 200);
    const set: Record<string, unknown> = {};
    for (const col of updateColumns) {
      set[col] = sql.raw(`excluded.${camelToSnake(col)}`);
    }
    await db
      .insert(table as never)
      .values(chunk as never[])
      .onConflictDoUpdate({ target: target as never, set: set as never });
  }
  } catch {
    // Best-effort store (see dlPut): a failed cache write never
    // fails the read that fetched the data.
  }
}


function camelToSnake(name: string): string {
  return name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
}
