// services/feeds — MOPS 重大訊息與分時（intraday）入庫
// （P2 自 core.ts 拆出）：定版資料入庫後不重抓，消費者讀本地累積。
import * as schema from "../schema";
import { and, asc, desc, eq, gte, inArray, like, or, sql } from "drizzle-orm";
import { storeCtx } from "./ctx";
import { dlGet, dlIsFresh, dlPut, fetchJson, rocToIso, upsertChunked } from "./http-cache";
import { isoAddDays, rocSlashToIso, taipeiNowParts } from "../shared/taipei-date";
import { MOPS_NEWS_URL } from "./universe";

// --- MOPS 重大訊息入庫 (2026-12-23) -------------------------------------
// The t187ap04_L feed carries only the latest day's announcements
// and used to be downloaded independently by five consumers
// (calendar 法說會， focus news, factor sentiment, holdings news,
// watchlist news) with nothing stored. Now one shared sync checks
// the feed at most every 10 minutes, inserts only announcements
// whose dedup key is missing into mops_announcements, and every
// consumer reads the accumulated local store — so the 45-day
// sentiment window and upcoming 法說會 announced days ago are real,
// and a feed outage serves the stored announcements instead of
// emptying the cards.

type MopsAnnouncement = {
  code: string;
  name: string;
  date: string;
  time: string;
  subject: string;
  body: string;
  clause: string;
  factDate: string;
};


const MOPS_FEED_CHECK_TTL_MS = 10 * 60 * 1000;

let mopsSyncInflight: Promise<{
  ok: boolean;
  inserted: number;
  downloaded: boolean;
}> | null = null;


function mopsDateToIso(raw: string): string {
  const v = raw.trim();
  if (/^\d{3}\/\d{2}\/\d{2}$/.test(v)) return rocSlashToIso(v);
  if (/^\d{7}$/.test(v)) return rocToIso(v);
  return v;
}


export async function ensureMopsAnnouncements(): Promise<{
  ok: boolean;
  inserted: number;
  downloaded: boolean;
}> {
  const marker = await dlGet("mops:feed-check");
  if (dlIsFresh(marker)) return { ok: true, inserted: 0, downloaded: false };
  if (mopsSyncInflight) return mopsSyncInflight;
  const run = (async (): Promise<{
    ok: boolean;
    inserted: number;
    downloaded: boolean;
  }> => {
    try {
      const rows = (await fetchJson(MOPS_NEWS_URL, 30000)) as Array<
        Record<string, string>
      >;
      const now = new Date();
      const inserts: Array<Record<string, unknown>> = [];
      let feedDate = "";
      for (const r of rows) {
        const code = (r["公司代號"] ?? "").trim();
        const subject = ((r["主旨 "] ?? r["主旨"]) ?? "").trim();
        const date = mopsDateToIso(r["發言日期"] ?? "");
        if (!code || !subject || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
          continue;
        }
        const time = (r["發言時間"] ?? "").trim();
        const clause = (r["符合條款"] ?? "").trim();
        if (!feedDate && r["出表日期"]) {
          feedDate = mopsDateToIso(r["出表日期"]);
        }
        inserts.push({
          dedupKey: `${code}|${date}|${time}|${subject}|${clause}`,
          code,
          name: (r["公司名稱"] ?? "").trim(),
          announceDate: date,
          announceTime: time,
          subject,
          body: r["說明"] ?? "",
          clause,
          factDate: mopsDateToIso(r["事實發生日"] ?? ""),
          source: "MOPS",
          fetchedAt: now,
        });
      }
      await upsertChunked(
        schema.mopsAnnouncements,
        inserts,
        [schema.mopsAnnouncements.dedupKey],
        ["name", "body", "factDate", "fetchedAt"],
      );
      await dlPut(
        "mops:feed-check",
        "mops_announcements",
        { rows: rows.length, stored: inserts.length },
        "公開資訊觀測站 t187ap04_L",
        feedDate || null,
        MOPS_FEED_CHECK_TTL_MS,
      );
      return { ok: true, inserted: inserts.length, downloaded: true };
    } catch {
      // Feed unreachable: consumers serve the stored announcements;
      // ok=false only matters when the store is still empty.
      return { ok: false, inserted: 0, downloaded: true };
    } finally {
      mopsSyncInflight = null;
    }
  })();
  mopsSyncInflight = run;
  return run;
}


/** Stored announcements for the given codes, newest first. Syncs
 *  the feed first when the 10-minute check is due. */
export async function loadMopsAnnouncements(
  codes: string[],
  opts?: { sinceDate?: string; limit?: number },
): Promise<MopsAnnouncement[]> {
  await ensureMopsAnnouncements();
  const ctx = storeCtx();
  if (!ctx || codes.length === 0) return [];
  try {
    const db = ctx.db<typeof schema>();
    const conds = [inArray(schema.mopsAnnouncements.code, codes)];
    if (opts?.sinceDate) {
      conds.push(gte(schema.mopsAnnouncements.announceDate, opts.sinceDate));
    }
    const rows = await db
      .select()
      .from(schema.mopsAnnouncements)
      .where(and(...conds))
      .orderBy(
        desc(schema.mopsAnnouncements.announceDate),
        desc(schema.mopsAnnouncements.announceTime),
        desc(schema.mopsAnnouncements.id),
      )
      .limit(opts?.limit ?? 200);
    return rows.map((r) => ({
      code: r.code,
      name: r.name,
      date: r.announceDate,
      time: r.announceTime,
      subject: r.subject,
      body: r.body,
      clause: r.clause,
      factDate: r.factDate,
    }));
  } catch {
    return [];
  }
}


// --- Intraday 分時入庫 (2026-12-23) -------------------------------------
// 1-minute series (focus stock Yahoo minutes, MIS TAIEX 分時， Yahoo
// ^TWII channel / war-room bars) accumulate in intraday_sessions +
// intraday_points. A final session is never refetched; a live
// session is served from the DB inside its 60-second freshness
// window and only the new tail minutes download (1-minute overlap
// for revision). On a source outage the stored session serves,
// labelled by its stored fetch time.

export type IntradayPointRow = {
  minute: number;
  price: number | null;
  volume: number | null;
  value: number | null;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number | null;
};


export type StoredIntradaySession = {
  date: string;
  prevClose: number | null;
  final: boolean;
  fetchedAt: number;
  points: IntradayPointRow[];
};


export async function storeIntradaySession(
  symbol: string,
  source: string,
  date: string,
  prevClose: number | null,
  final: boolean,
  points: IntradayPointRow[],
): Promise<void> {
  const ctx = storeCtx();
  if (!ctx || points.length === 0) return;
  try {
    const db = ctx.db<typeof schema>();
    const now = new Date();
    await db
      .insert(schema.intradaySessions)
      .values({
        symbol,
        source,
        date,
        prevClose,
        tz: "Asia/Taipei",
        final: final ? 1 : 0,
        fetchedAt: now,
      })
      .onConflictDoUpdate({
        target: [
          schema.intradaySessions.symbol,
          schema.intradaySessions.source,
          schema.intradaySessions.date,
        ],
        set: {
          prevClose: prevClose ?? sql.raw("intraday_sessions.prev_close"),
          final: final ? 1 : sql.raw("intraday_sessions.final"),
          fetchedAt: now,
        },
      });
    await upsertChunked(
      schema.intradayPoints,
      points.map((pt) => ({
        symbol,
        source,
        date,
        minute: pt.minute,
        price: pt.price,
        volume: pt.volume,
        value: pt.value,
        open: pt.open,
        high: pt.high,
        low: pt.low,
        close: pt.close,
        fetchedAt: now,
      })),
      [
        schema.intradayPoints.symbol,
        schema.intradayPoints.source,
        schema.intradayPoints.date,
        schema.intradayPoints.minute,
      ],
      ["price", "volume", "value", "open", "high", "low", "close", "fetchedAt"],
    );
  } catch {
    // Best-effort store; the fetched points still serve this read.
  }
}


export async function loadIntradaySession(
  symbol: string,
  source: string,
  date: string,
): Promise<StoredIntradaySession | null> {
  const ctx = storeCtx();
  if (!ctx) return null;
  try {
    const db = ctx.db<typeof schema>();
    const sessions = await db
      .select()
      .from(schema.intradaySessions)
      .where(
        and(
          eq(schema.intradaySessions.symbol, symbol),
          eq(schema.intradaySessions.source, source),
          eq(schema.intradaySessions.date, date),
        ),
      )
      .limit(1);
    const session = sessions[0];
    if (!session) return null;
    const rows = await db
      .select()
      .from(schema.intradayPoints)
      .where(
        and(
          eq(schema.intradayPoints.symbol, symbol),
          eq(schema.intradayPoints.source, source),
          eq(schema.intradayPoints.date, date),
        ),
      )
      .orderBy(asc(schema.intradayPoints.minute));
    if (rows.length === 0) return null;
    return {
      date,
      prevClose: session.prevClose,
      final: session.final === 1,
      fetchedAt: session.fetchedAt.getTime(),
      points: rows.map((r) => ({
        minute: r.minute,
        price: r.price,
        volume: r.volume,
        value: r.value,
        open: r.open,
        high: r.high,
        low: r.low,
        close: r.close,
      })),
    };
  } catch {
    return null;
  }
}


/** Newest stored session date for symbol+source, or null. */
export async function latestIntradaySessionDate(
  symbol: string,
  source: string,
): Promise<string | null> {
  const ctx = storeCtx();
  if (!ctx) return null;
  try {
    const db = ctx.db<typeof schema>();
    const rows = await db
      .select({ date: schema.intradaySessions.date })
      .from(schema.intradaySessions)
      .where(
        and(
          eq(schema.intradaySessions.symbol, symbol),
          eq(schema.intradaySessions.source, source),
        ),
      )
      .orderBy(desc(schema.intradaySessions.date))
      .limit(1);
    return rows[0]?.date ?? null;
  } catch {
    return null;
  }
}




/** Stored 法人說明會 announcements (subject match), newest first —
 *  accumulated locally, so a conference announced days ago but
 *  still upcoming is not lost when the feed rolls to a new day. */
export async function loadMopsConferences(): Promise<{
  rows: MopsAnnouncement[];
  downloaded: boolean;
}> {
  const sync = await ensureMopsAnnouncements();
  const ctx = storeCtx();
  if (!ctx) return { rows: [], downloaded: sync.downloaded };
  try {
    const db = ctx.db<typeof schema>();
    const since = isoAddDays(taipeiNowParts().today, -60);
    const rows = await db
      .select()
      .from(schema.mopsAnnouncements)
      .where(
        and(
          gte(schema.mopsAnnouncements.announceDate, since),
          or(
            like(schema.mopsAnnouncements.subject, "%法人說明會%"),
            like(schema.mopsAnnouncements.subject, "%法說會%"),
          ),
        ),
      )
      .orderBy(
        desc(schema.mopsAnnouncements.announceDate),
        desc(schema.mopsAnnouncements.id),
      )
      .limit(400);
    return {
      downloaded: sync.downloaded,
      rows: rows.map((r) => ({
        code: r.code,
        name: r.name,
        date: r.announceDate,
        time: r.announceTime,
        subject: r.subject,
        body: r.body,
        clause: r.clause,
        factDate: r.factDate,
      })),
    };
  } catch {
    return { rows: [], downloaded: sync.downloaded };
  }
}
