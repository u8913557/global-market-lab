import { type Ctx, z } from "./runtime";
import {
  CAL_RANGE_END,
  CAL_RANGE_START,
  calendarKeepFromIso,
  calendarResponse,
  ensureKnownCalendarEvents,
  loadCalendar,
  pruneExpiredCalendarEvents,
  rocSlashToIso,
} from "./shared-market-boards";
import * as schema from "./schema";
import {
  MOPS_NEWS_URL,
  TPEX_EXRIGHT_URL,
  TWT48U_ALL_URL,
  cachedDownload,
  fetchJson,
  parseNum,
  rocToIso,
  upsertChunked,
} from "./shared-market-runtime";
import { loadMopsConferences } from "./market-announcements";
import { US_WATCH_STOCKS, tzDateIso } from "./shared-international";
import { and, eq, notInArray } from "drizzle-orm";

export async function doRefreshCalendar(
  ctx: Ctx,
): Promise<z.infer<typeof calendarResponse>> {
  const db = ctx.db<typeof schema>();
  await ensureKnownCalendarEvents(ctx);
  const errors: string[] = [];
  const fresh: Array<typeof schema.calendarEvents.$inferInsert> = [];
  const now = new Date();
  // Auto sources only contribute events inside the retention
  // window, so a refresh never re-inserts an event the prune
  // deleted (the forecast tables still list recent past dates).
  const keepFrom = calendarKeepFromIso();
  const freshFrom = keepFrom > CAL_RANGE_START ? keepFrom : CAL_RANGE_START;

  // Per-source stored payloads (2026-12-23 入庫）: each forecast
  // table downloads at most every 6 hours, US dividend events per
  // ticker at most weekly, MOPS conferences read the accumulated
  // announcement store — a refresh with everything fresh downloads
  // nothing and does not churn calendar rows.
  let downloadedAny = false;

  // --- Ex-dividend / ex-rights: TWSE listed forecast table ---
  try {
    const { value: rows, fromCache } = await cachedDownload(
      "calendar:twt48u",
      "calendar_forecast",
      "證交所 TWT48U 除權除息預告表",
      6 * 60 * 60 * 1000,
      async () =>
        (await fetchJson(TWT48U_ALL_URL, 25000)) as Array<
          Record<string, string>
        >,
    );
    if (!fromCache) downloadedAny = true;
    for (const r of rows) {
      const iso = r.Date ? rocToIso(r.Date) : "";
      if (!iso || iso < freshFrom || iso > CAL_RANGE_END) continue;
      const code = r.Code ?? "";
      const name = r.Name ?? "";
      if (!code || !name) continue;
      const type = (r.Exdividend ?? "").trim(); // 息 / 權 / 權息
      const cash = parseNum(r.CashDividend);
      const detail =
        cash != null && cash > 0
          ? `每股現金股利 NT$${Number.parseFloat(cash.toFixed(6))} 元（證交所除權除息預告表）。`
          : "股利金額以發行公司於公開資訊觀測站的公告為準。";
      fresh.push({
        date: iso,
        endDate: null,
        timeLabel: "",
        title: `${name}（${code}）除${type || "權息"}`,
        detail,
        kind: "exdiv",
        symbol: code,
        name,
        source: "證交所 OpenAPI 除權除息預告表（TWT48U）",
        sourceUrl: TWT48U_ALL_URL,
        origin: "auto",
        sortOrder: 30,
        createdAt: now,
        updatedAt: now,
      });
    }
  } catch (err) {
    errors.push(`上市除權息：${err instanceof Error ? err.message : String(err)}`);
  }

  // --- Ex-dividend / ex-rights: TPEx OTC forecast table ---
  try {
    const { value: rows, fromCache } = await cachedDownload(
      "calendar:tpex-exright",
      "calendar_forecast",
      "櫃買中心除權除息預告表",
      6 * 60 * 60 * 1000,
      async () =>
        (await fetchJson(TPEX_EXRIGHT_URL, 30000)) as Array<
          Record<string, string>
        >,
    );
    if (!fromCache) downloadedAny = true;
    for (const r of rows) {
      const iso = r.ExRrightsExDividendDate
        ? rocToIso(r.ExRrightsExDividendDate)
        : "";
      if (!iso || iso < freshFrom || iso > CAL_RANGE_END) continue;
      const code = r.SecuritiesCompanyCode ?? "";
      const name = r.CompanyName ?? "";
      if (!code || !name || /[購售]/.test(name)) continue;
      const type = (r.ExRrightsExDividend ?? "").trim(); // 除息 / 除權
      const cash = parseNum(r.CashDividend);
      const detail =
        cash != null && cash > 0
          ? `每股現金股利 NT$${cash} 元（櫃買中心除權除息預告表）。`
          : "股利金額以發行公司於公開資訊觀測站的公告為準。";
      fresh.push({
        date: iso,
        endDate: null,
        timeLabel: "",
        title: `${name}（${code}）${type || "除權息"}`,
        detail,
        kind: "exdiv",
        symbol: code,
        name,
        source: "櫃買中心 OpenAPI 除權除息預告表",
        sourceUrl: TPEX_EXRIGHT_URL,
        origin: "auto",
        sortOrder: 31,
        createdAt: now,
        updatedAt: now,
      });
    }
  } catch (err) {
    errors.push(`上櫃除權息：${err instanceof Error ? err.message : String(err)}`);
  }

  // --- Investor conferences: stored MOPS announcements (the feed
  // syncs into mops_announcements at most every 10 minutes; the
  // accumulated store keeps conferences announced days ago) ---
  try {
    const { rows, downloaded } = await loadMopsConferences();
    if (downloaded) downloadedAny = true;
    const seen = new Set<string>();
    for (const r of rows) {
      const body = r.body;
      const dateMatch = body.match(
        /召開法人說明會之日期：\s*(\d{3}\/\d{2}\/\d{2})/,
      );
      if (!dateMatch?.[1]) continue;
      const iso = rocSlashToIso(dateMatch[1]);
      if (!iso || iso < freshFrom || iso > CAL_RANGE_END) continue;
      const code = r.code;
      const name = r.name;
      if (!code || !name) continue;
      const key = `${code}|${iso}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const timeMatch = body.match(
        /召開法人說明會之時間：\s*(\d{1,2})\s*時\s*(\d{1,2})\s*分/,
      );
      const timeLabel =
        timeMatch?.[1] && timeMatch?.[2]
          ? `${timeMatch[1].padStart(2, "0")}:${timeMatch[2].padStart(2, "0")}`
          : "";
      const locMatch = body.match(/召開法人說明會之地點：\s*([^\r\n]+)/);
      const venue = locMatch?.[1]?.trim() ?? "";
      const agendaMatch = body.match(
        /法人說明會擇要訊息：\s*([^\r\n]+(?:\r?\n[^\r\n]+)?)/,
      );
      const agenda = (agendaMatch?.[1] ?? "")
        .replace(/\s+/g, " ")
        .split(/5\.其他應敘明事項/)[0]
        ?.trim() ?? "";
      const detailParts: string[] = [];
      if (venue) detailParts.push(`地點：${venue}`);
      if (agenda) detailParts.push(agenda.slice(0, 160));
      fresh.push({
        date: iso,
        endDate: null,
        timeLabel,
        title: `${name}（${code}）法人說明會`,
        detail:
          detailParts.join("・") ||
          "法人說明會，議程以公開資訊觀測站公告為準。",
        kind: "conference",
        symbol: code,
        name,
        source: "公開資訊觀測站重大訊息（法說會公告）",
        sourceUrl: MOPS_NEWS_URL,
        origin: "auto",
        sortOrder: 15,
        createdAt: now,
        updatedAt: now,
      });
      if (seen.size >= 80) break;
    }
  } catch (err) {
    errors.push(`法說會：${err instanceof Error ? err.message : String(err)}`);
  }

  // --- US dividend events: Yahoo Finance chart events=div,split ---
  // Verified live 2026-12-10: the chart payload's events.dividends
  // carries declared dividends (ex-date timestamp + amount). The
  // period window reaches ~200 days forward so already-declared
  // upcoming ex-dates are included; undeclared future dividends do
  // not exist in the source and are never invented. Rows are
  // insert-if-missing; only the 7-day expired-event prune at the
  // end of the refresh deletes them, like every other category.
  let usDivInserted = 0;
  try {
    const usSymbols = US_WATCH_STOCKS.map((s) => s.symbol);
    const existingAuto = await db
      .select({
        date: schema.calendarEvents.date,
        symbol: schema.calendarEvents.symbol,
        kind: schema.calendarEvents.kind,
      })
      .from(schema.calendarEvents)
      .where(eq(schema.calendarEvents.origin, "auto"));
    const existingKeys = new Set(
      existingAuto
        .filter((r) => r.symbol != null && usSymbols.includes(r.symbol))
        .map((r) => `${r.date}|${r.symbol}|${r.kind}`),
    );
    const nowSec = Math.floor(Date.now() / 1000);
    const period1 = nowSec - 150 * 86_400;
    const period2 = nowSec + 200 * 86_400;
    // Per-ticker stored dividend events (2026-12-23 入庫）: declared
    // dividends change rarely, so each ticker downloads at most
    // weekly and only stale/missing tickers fetch; events also
    // accumulate in yahoo_dividend_events. Parallel like before; a
    // failed ticker yields null and is skipped.
    const divPayloads = await Promise.all(
      US_WATCH_STOCKS.map(async (s) => {
        try {
          const { value, fromCache } = await cachedDownload(
            `calendar-us-div:${s.symbol}`,
            "yahoo_dividend_events",
            "Yahoo Finance 股利事件",
            7 * 24 * 60 * 60 * 1000,
            async () => {
              const payload = (await fetchJson(
                `https://query1.finance.yahoo.com/v8/finance/chart/${s.symbol}?period1=${period1}&period2=${period2}&interval=1d&events=div,split`,
                20000,
              )) as {
                chart?: {
                  result?: Array<{
                    events?: {
                      dividends?: Record<
                        string,
                        { amount?: number; date?: number }
                      >;
                    };
                  }>;
                };
              };
              const events = Object.values(
                payload.chart?.result?.[0]?.events?.dividends ?? {},
              )
                .filter(
                  (ev): ev is { amount: number; date: number } =>
                    ev.date != null && ev.amount != null,
                )
                .map((ev) => ({
                  date: tzDateIso(ev.date, "America/New_York"),
                  amount: ev.amount,
                }))
                .sort((a, b) => a.date.localeCompare(b.date));
              await upsertChunked(
                schema.yahooDividendEvents,
                events.map((ev) => ({
                  ticker: s.symbol,
                  exDate: ev.date,
                  amount: ev.amount,
                  fetchedAt: new Date(),
                })),
                [
                  schema.yahooDividendEvents.ticker,
                  schema.yahooDividendEvents.exDate,
                ],
                ["amount", "fetchedAt"],
              );
              return events;
            },
          );
          if (!fromCache) downloadedAny = true;
          return value;
        } catch {
          return null;
        }
      }),
    );
    for (let i = 0; i < US_WATCH_STOCKS.length; i++) {
      const s = US_WATCH_STOCKS[i];
      const dividends = divPayloads[i];
      if (!s || !dividends) continue;
      try {
        for (const ev of dividends) {
          const iso = ev.date;
          if (!iso || iso < keepFrom) continue;
          const key = `${iso}|${s.symbol}|exdiv`;
          if (existingKeys.has(key)) continue;
          existingKeys.add(key);
          await db.insert(schema.calendarEvents).values({
            date: iso,
            endDate: null,
            timeLabel: "",
            title: `${s.name}（${s.symbol}）除息`,
            detail: `每股現金股利 US$${ev.amount} 元（除息日為美東日期；Yahoo Finance chart events 公布之已宣告股利事件）。`,
            kind: "exdiv",
            symbol: s.symbol,
            name: s.name,
            source: "Yahoo Finance 股利事件（chart API events=div）",
            sourceUrl: null,
            origin: "auto",
            sortOrder: 32,
            createdAt: now,
            updatedAt: now,
          });
          usDivInserted += 1;
        }
      } catch {
        // One ticker's failure must not sink the others.
      }
    }
  } catch (err) {
    errors.push(
      `美股除息：${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (fresh.length > 0) {
    // Dedupe across sources by date+symbol+kind (a security appears in
    // only one of TWSE / TPEx, but be safe).
    const dedup = new Map<string, (typeof fresh)[number]>();
    for (const f of fresh) {
      dedup.set(`${f.date}|${f.symbol}|${f.kind}`, f);
    }
    // Replace TAIWAN auto rows only when the assembled set actually
    // changed (2026-12-23 入庫）: with every source served from the
    // local store the rows already match and are left untouched.
    // US auto rows are excluded from the delete — insert-if-missing
    // by design.
    const existingTw = await db
      .select()
      .from(schema.calendarEvents)
      .where(
        and(
          eq(schema.calendarEvents.origin, "auto"),
          notInArray(
            schema.calendarEvents.symbol,
            US_WATCH_STOCKS.map((s) => s.symbol),
          ),
        ),
      );
    const signature = (
      rows: Array<{
        date: string;
        symbol?: string | null;
        kind?: string;
        title: string;
        detail?: string;
      }>,
    ) =>
      rows
        .map((r) => `${r.date}|${r.symbol}|${r.kind}|${r.title}|${r.detail}`)
        .sort()
        .join("\n");
    if (signature(existingTw) !== signature([...dedup.values()])) {
      await db
        .delete(schema.calendarEvents)
        .where(
          and(
            eq(schema.calendarEvents.origin, "auto"),
            notInArray(
              schema.calendarEvents.symbol,
              US_WATCH_STOCKS.map((s) => s.symbol),
            ),
          ),
        );
      for (const f of dedup.values()) {
        await db.insert(schema.calendarEvents).values(f);
      }
    }
  }
  // Retention rule: every refresh deletes events that ended more
  // than 7 days ago (all categories, known and auto alike); the
  // last 7 days stay for looking back. Runs even when a source
  // failed above, so cleanup never waits on a healthy fetch.
  const pruned = await pruneExpiredCalendarEvents(ctx);
  const prunedNote =
    pruned > 0 ? `，已清理過期超過 7 天事件 ${pruned} 筆` : "";
  const loaded = await loadCalendar(ctx);
  return {
    ...loaded,
    ok: errors.length === 0,
    message:
      errors.length === 0
        ? `行事曆已更新：自動事件 ${loaded.autoCount} 筆（除權息預告＋法說會公告＋美股除息${usDivInserted > 0 ? `，本次新增 ${usDivInserted} 筆` : ""}）${downloadedAny ? "" : "（來源皆已存檔，本次未重複下載）"}${prunedNote}`
        : `行事曆部分更新（${errors.join("；")}），其餘來源已更新${prunedNote}`,
  };
}
