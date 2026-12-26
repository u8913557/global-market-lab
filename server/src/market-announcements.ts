import { rocSlashToIso } from "./shared-market-boards";
import {
  MOPS_FEED_CHECK_TTL_MS,
  MOPS_NEWS_URL,
  dlGet,
  dlIsFresh,
  dlPut,
  fetchJson,
  mopsSyncInflight,
  rocToIso,
  taipeiNowParts,
  type MopsAnnouncement,
  upsertChunked,
} from "./shared-market-runtime";
import * as schema from "./schema";
import { storeCtx } from "./action-context";
import { and, desc, gte, inArray, like, or } from "drizzle-orm";
import { isoAddDays } from "./shared-etf-history";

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
  if (mopsSyncInflight.current) return mopsSyncInflight.current;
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
      mopsSyncInflight.current = null;
    }
  })();
  mopsSyncInflight.current = run;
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
