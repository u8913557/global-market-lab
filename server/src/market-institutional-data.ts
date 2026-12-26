import {
  RADAR_MEMBER_CODES,
  RADAR_SESSIONS,
  buildHistory,
  collectInstDays,
  fetchT86DayUncached,
  fetchTpex3InstiDayUncached,
  instCache,
  instRadarUpdateResponse,
  instStreakRows,
  loadRadarDays,
  radarInflight,
  rocSlashOf,
  saveRadarDay,
  type HistSession,
  type InstDay,
  type InstNet,
  type MarginRow,
  type RadarDayPayload,
  type RadarStockDay,
} from "./shared-market-boards";
import {
  TPEX_MARGIN_REFERER,
  TPEX_MARGIN_URL,
  cachedDownload,
  dlGet,
  dlIsFresh,
  dlParse,
  dlPut,
  doRefreshMarket,
  fetchJson,
  loadMarket,
  parseNum,
  sleepMs,
  taipeiNowParts,
} from "./shared-market-runtime";
import { isoAddDays, prevWeekdayIso } from "./shared-etf-history";
import { storeCtx } from "./action-context";
import * as schema from "./schema";
import { lt, sql } from "drizzle-orm";
import { loadMiMargnLatest } from "./market-market-snapshot";
import { type Ctx, z } from "./runtime";

// Stored institutional day tables (2026-12-23 入庫）: a finalized
// T86 / TPEx 3insti day is never refetched; a not-yet-published or
// holiday null rechecks briefly (20 min) near the publication
// boundary and is final-empty for older dates. Payloads prune
// after 40 days to bound DB growth.
async function fetchInstDayStored(
  market: "t86" | "tpex3insti",
  iso: string,
  fetcher: (iso: string) => Promise<InstDay | null>,
): Promise<InstDay | null> {
  const key = `inst-day:${market}:${iso}`;
  const row = await dlGet(key);
  if (dlIsFresh(row)) {
    const payload = dlParse<{ nets: Array<[string, InstNet]> | null }>(row);
    if (payload) {
      return payload.nets
        ? { date: iso, nets: new Map(payload.nets) }
        : null;
    }
  }
  const day = await fetcher(iso);
  const today = taipeiNowParts().today;
  const ttl =
    day != null
      ? iso < today
        ? null
        : 20 * 60 * 1000
      : iso >= prevWeekdayIso(today)
        ? 20 * 60 * 1000
        : null;
  await dlPut(
    key,
    "inst_day",
    { nets: day ? [...day.nets.entries()] : null },
    market === "t86" ? "證交所 T86" : "櫃買中心三大法人",
    iso,
    ttl,
  );
  const ctx = storeCtx();
  if (ctx) {
    try {
      const db = ctx.db<typeof schema>();
      await db.run(
        sql`DELETE FROM download_cache WHERE dataset = 'inst_day' AND data_date < ${isoAddDays(today, -40)}`,
      );
    } catch {
      // Prune is housekeeping only.
    }
  }
  return day;
}

export async function fetchT86Day(iso: string): Promise<InstDay | null> {
  return fetchInstDayStored("t86", iso, fetchT86DayUncached);
}

export async function fetchTpex3InstiDay(iso: string): Promise<InstDay | null> {
  return fetchInstDayStored("tpex3insti", iso, fetchTpex3InstiDayUncached);
}

export async function fetchMarginRows(latestIso: string): Promise<MarginRow[]> {
  const rows: MarginRow[] = [];
  try {
    const data = await loadMiMargnLatest();
    for (const r of data) {
      const prev = parseNum(r["融資前日餘額"]);
      const today = parseNum(r["融資今日餘額"]);
      const code = (r["股票代號"] ?? "").trim();
      if (!code || prev == null || today == null) continue;
      rows.push({
        code,
        name: (r["股票名稱"] ?? "").trim(),
        market: "listed",
        deltaLots: today - prev,
        todayLots: today,
      });
    }
  } catch {
    // listed margin unavailable; OTC may still come through
  }
  try {
    const { value: data } = await cachedDownload(
      `tpex-margin:${latestIso}`,
      "tpex_margin",
      "櫃買中心融資餘額",
      latestIso < taipeiNowParts().today ? null : 30 * 60 * 1000,
      async () =>
        (await fetchJson(TPEX_MARGIN_URL(rocSlashOf(latestIso)), 25000, {
          Referer: TPEX_MARGIN_REFERER,
        })) as { tables?: Array<{ data?: string[][] }> },
      () => latestIso,
    );
    for (const r of data.tables?.[0]?.data ?? []) {
      const prev = parseNum(r[2]);
      const today = parseNum(r[6]);
      const code = (r[0] ?? "").trim();
      if (!code || prev == null || today == null) continue;
      rows.push({
        code,
        name: (r[1] ?? "").trim(),
        market: "otc",
        deltaLots: today - prev,
        todayLots: today,
      });
    }
  } catch {
    // OTC margin unavailable
  }
  return rows;
}

export async function computeInstData(latestIso: string) {
  if (
    instCache.current &&
    instCache.current.key === latestIso &&
    Date.now() - instCache.current.at < 30 * 60 * 1000
  ) {
    return instCache.current.data;
  }
  const [listedDays, otcDays, marginRows] = await Promise.all([
    collectInstDays(latestIso, fetchT86Day),
    collectInstDays(latestIso, fetchTpex3InstiDay),
    fetchMarginRows(latestIso),
  ]);
  const all = [
    ...instStreakRows(listedDays, "listed"),
    ...instStreakRows(otcDays, "otc"),
  ];
  const marginUp = marginRows
    .filter((r) => r.deltaLots > 0)
    .sort((a, b) => b.deltaLots - a.deltaLots)
    .slice(0, 30);
  const data = {
    daysUsed: Math.max(listedDays.length, otcDays.length),
    all,
    marginUp,
    // Raw day maps, kept so the 今日法人買超金額排行 can reuse the
    // same fetched days instead of re-fetching them.
    listedDays,
    otcDays,
  };
  instCache.current = { key: latestIso, at: Date.now(), data };
  return data;
}

// Fetch one session's institutional reports and keep only the radar
// constituents, with that session's closes attached. Returns null
// when either market's report is unavailable (non-trading day, not
// yet published, or both sources down) so the caller can retry on
// a later run instead of storing an empty day as final.
async function fetchRadarDay(
  session: HistSession,
): Promise<RadarDayPayload | null> {
  // One retry each: the TPEx endpoint intermittently resets the
  // connection or answers an HTML error page (observed 2026-12-23).
  const withRetry = async (
    fetcher: (iso: string) => Promise<InstDay | null>,
  ): Promise<InstDay | null> => {
    const first = await fetcher(session.date).catch(() => null);
    if (first) return first;
    await sleepMs(1000);
    return fetcher(session.date).catch(() => null);
  };
  const [listed, otc] = await Promise.all([
    withRetry(fetchT86Day),
    withRetry(fetchTpex3InstiDay),
  ]);
  // Both markets must answer: storing a listed-only day as final
  // would silently drop every OTC constituent from that session.
  if (!listed || !otc) return null;
  const stocks: Record<string, RadarStockDay> = {};
  const collect = (day: InstDay | null, market: "listed" | "otc") => {
    if (!day) return;
    for (const [code, info] of day.nets) {
      if (!RADAR_MEMBER_CODES.has(code)) continue;
      const close = session[market].get(code)?.close ?? null;
      stocks[code] = [
        info.foreign,
        info.trust,
        info.dealer,
        close != null && close > 0 ? close : null,
        info.name,
        market,
      ];
    }
  };
  collect(listed, "listed");
  collect(otc, "otc");
  // A usable day must cover most constituents; a near-empty payload
  // is a truncated source response, not final data.
  if (Object.keys(stocks).length < RADAR_MEMBER_CODES.size * 0.7) {
    return null;
  }
  return { stocks };
}

// Ensure the last RADAR_SESSIONS sessions of institutional data are
// stored, downloading only the missing ones (batches of 4 sessions,
// both markets in parallel inside a session). Shared by the read
// action (self-heal / first backfill), the manual update button,
// the boards batch and the 16:10 cron. Concurrent callers join the
// same in-flight run.
export async function ensureRadarData(ctx: Ctx): Promise<{
  sessions: HistSession[];
  days: Map<string, RadarDayPayload>;
  fetched: number;
  message: string;
}> {
  if (radarInflight.current) return radarInflight.current;
  radarInflight.current = (async () => {
    try {
      // Refresh the whole-market snapshot first (local-reuse rules
      // make this a no-op when it is already current): the 16:10
      // cron must not inherit a stale tradeDate from a missed
      // closing batch and pin the radar a session behind.
      await doRefreshMarket(ctx).catch(() => null);
      const market = await loadMarket(ctx);
      if (!market) {
        return {
          sessions: [],
          days: new Map(),
          fetched: 0,
          message: "全市場收盤快照尚未建立（背景預熱尚未完成），請稍後再試。",
        };
      }
      // The whole-market OpenAPI snapshot can lag a session behind
      // (STOCK_DAY_ALL still on the prior date hours after the
      // close, observed 2026-12-23 22:51) while the dated
      // MI_INDEX day table already has today. After the close on a
      // weekday, let buildHistory try today directly; a holiday /
      // unpublished day simply yields no session and the window
      // ends at the prior session as before.
      const nowParts = taipeiNowParts();
      const latestCandidate =
        nowParts.dow >= 1 &&
        nowParts.dow <= 5 &&
        nowParts.minutes >= 13 * 60 + 35 &&
        nowParts.today > market.tradeDate
          ? nowParts.today
          : market.tradeDate;
      const allSessions = await buildHistory(latestCandidate, ctx);
      const sessions = allSessions.slice(-RADAR_SESSIONS);
      const days = await loadRadarDays(ctx);
      // Newest first, with a per-call time budget: the TPEx report
      // endpoint regularly takes 10-27s, so a cold 56-session
      // backfill cannot finish inside one action call. Partial
      // progress is stored session by session; the page, the
      // boards batch and the 16:10 cron keep calling until the
      // window is complete (daily updates only ever miss 1 day).
      const missing = sessions
        .filter((s) => !days.has(s.date))
        .sort((a, b) => b.date.localeCompare(a.date));
      let fetched = 0;
      const failed: string[] = [];
      const deadline = Date.now() + 75_000;
      for (let i = 0; i < missing.length; i += 6) {
        if (i > 0 && Date.now() > deadline) break;
        const batch = missing.slice(i, i + 6);
        const results = await Promise.all(
          batch.map(async (s) => {
            const payload = await fetchRadarDay(s).catch(() => null);
            return { session: s, payload };
          }),
        );
        for (const { session, payload } of results) {
          if (payload) {
            days.set(session.date, payload);
            fetched += 1;
            await saveRadarDay(ctx, session.date, payload);
          } else {
            failed.push(session.date);
          }
        }
        if (i + 6 < missing.length) await sleepMs(300);
      }
      // Prune stored days that fell out of the working window.
      const oldest = sessions[0]?.date;
      if (oldest) {
        try {
          const db = ctx.db<typeof schema>();
          await db
            .delete(schema.instRadarDays)
            .where(lt(schema.instRadarDays.date, oldest));
        } catch {
          // Housekeeping only.
        }
        for (const date of [...days.keys()]) {
          if (date < oldest) days.delete(date);
        }
      }
      const covered = sessions.filter((s) => days.has(s.date)).length;
      const remaining = sessions.length - covered;
      const message =
        remaining > 0
          ? `已存 ${covered}/${sessions.length} 個交易日；尚缺 ${remaining} 日（回填分段進行中${failed.length > 0 ? `，${failed.length} 日報表暫時抓不到` : ""}），會自動接續。`
          : `已存 ${covered} 個交易日三大法人資料。`;
      return { sessions, days, fetched, message };
    } finally {
      radarInflight.current = null;
    }
  })();
  return radarInflight.current;
}

export async function updateInstRadar(
  ctx: Ctx,
): Promise<z.infer<typeof instRadarUpdateResponse>> {
  const { sessions, days, fetched, message } = await ensureRadarData(ctx);
  const covered = sessions.filter((s) => days.has(s.date));
  return {
    ok: covered.length >= 26,
    message,
    storedSessions: covered.length,
    targetSessions: sessions.length,
    fetchedSessions: fetched,
    latestDate: covered[covered.length - 1]?.date ?? "",
  };
}
