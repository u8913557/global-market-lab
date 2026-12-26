import {
  BLS_DEC2026_URL,
  MI_INDEX_DAY_URL,
  T86_URL,
  TPEX_3INSTI_REFERER,
  TPEX_3INSTI_URL,
  TPEX_DAY_REFERER,
  TPEX_DAY_URL,
  cachedDownload,
  dlGet,
  dlIsFresh,
  dlPut,
  fetchJson,
  parseNum,
  rocToIso,
  taipeiNowParts,
} from "./shared-market-runtime";
import {
  type Ctx,
  z,
} from "./runtime";
import * as schema from "./schema";
import {
  asc,
  desc,
  eq,
  inArray,
  lt,
} from "drizzle-orm";
import {
  storeCtx,
} from "./action-context";
import {
  clamp,
} from "./shared-model-params";

// ---------------------------------------------------------------------------
// Calendar （行事曆） — diverse, real events from public sources.
//
// Auto rows (replaced on every refreshCalendar):
//   - Ex-dividend / ex-rights forecasts: TWSE OpenAPI TWT48U_ALL
//     (listed) + TPEx OpenAPI tpex_exright_prepost (OTC).
//   - Investor conferences: MOPS daily major-news feed (TWSE OpenAPI
//     t187ap04_L); announcements whose subject mentions 法人說明會 /
//     法說會 are parsed for the conference date, time and venue from
//     the announcement body.
//   - US dividend events (added 2026-12-10): Yahoo Finance chart API
//     with events=div,split for the 14 US watchlist tickers —
//     verified live 2026-12-10 that the events payload carries
//     declared dividends (ex-date + amount per share; splits are
//     returned too but not used). US auto rows are insert-if-missing
//     and are NOT deleted by the refresh's auto-row replacement
//     (that covers Taiwan auto rows only; Yahoo only carries
//     declared dividends, so a US row Yahoo stops returning is a
//     past event that stays true, not a forecast to retract) —
//     but the expired-event prune below applies to them too.
// US earnings dates are KNOWN_EVENTS below (manual, like 00919's):
// no reliable free auto source exists; the 13 individual stocks'
// next-quarter dates (QQQ is an ETF — no earnings date)
// were checked 2026-12-10 against published earnings calendars and
// are labelled 預估 with their sources.
// Known rows (insert-if-missing, never overwritten): user-confirmed
// dividend events (00878 / 00679B pay 2026-12-11; 00919 Q4 amount
// announcement expected 2026-11-30–12-01), the 006208 split vote and
// beneficiaries' meeting, the E.Sun (2884) conference already carried
// by this page, statutory / exchange-rule domestic dates, and
// international events verified against the official published
// schedules (Federal Reserve FOMC calendar; BLS December 2026 release
// schedule; ECB and BoJ meeting calendars). Times for US releases are
// shown in both ET and Taipei time (EST = UTC-5 in December).
//
// Expired-event retention (user rule, 2026-12-12): past events are
// kept for 7 days so they can still be looked back on, then deleted
// on refresh — every category, known and auto rows alike, so the
// table never accumulates without bound. An event counts as past
// once its last day (endDate, else date) has gone by; it is pruned
// when that last day is more than 7 days before today (Asia/Taipei),
// i.e. last day < today − 7. The prune runs at the end of
// doRefreshCalendar, which every refresh path shares (the 更新資料
// button's refreshCalendar, the warmup and the closing data batch),
// and the sources below never re-insert a pruned event: known rows
// past the cutoff are no longer seeded, and the auto fetches skip
// dates before it. loadCalendar likewise only returns events whose
// last day is within the window, so the page's 已過事件 section can
// only ever show the last 7 days even between refreshes.
// ---------------------------------------------------------------------------

export const CAL_RANGE_START = "2026-11-28";
export const CAL_RANGE_END = "2027-01-15";
const CAL_PAST_KEEP_DAYS = 7;

/** Earliest last-day still kept: today (Asia/Taipei) − 7 days. */
export function calendarKeepFromIso(): string {
  const d = new Date(`${taipeiNowParts().today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - CAL_PAST_KEEP_DAYS);
  return d.toISOString().slice(0, 10);
}

/** An event's last day — the date the retention rule judges. */
function calendarEventLastDay(e: {
  date: string;
  endDate?: string | null;
}): string {
  return e.endDate ?? e.date;
}

/**
 * Delete every event whose last day is more than 7 days past,
 * whatever its category or origin. Returns how many were deleted.
 */
export async function pruneExpiredCalendarEvents(ctx: Ctx): Promise<number> {
  const db = ctx.db<typeof schema>();
  const keepFrom = calendarKeepFromIso();
  const rows = await db
    .select({
      id: schema.calendarEvents.id,
      date: schema.calendarEvents.date,
      endDate: schema.calendarEvents.endDate,
    })
    .from(schema.calendarEvents);
  const expiredIds = rows
    .filter((r) => calendarEventLastDay(r) < keepFrom)
    .map((r) => r.id);
  if (expiredIds.length === 0) return 0;
  await db
    .delete(schema.calendarEvents)
    .where(inArray(schema.calendarEvents.id, expiredIds));
  return expiredIds.length;
}

type KnownEvent = {
  date: string;
  endDate?: string;
  timeLabel: string;
  title: string;
  detail: string;
  kind: string;
  symbol?: string;
  name?: string;
  source: string;
  sourceUrl?: string;
  sortOrder: number;
};

const KNOWN_EVENTS: KnownEvent[] = [
  {
    date: "2026-11-17",
    timeLabel: "",
    title: "00878 國泰永續高股息・除息",
    detail: "每股配息 NT$1.25，預定 2026-12-11 發放。",
    kind: "exdiv",
    symbol: "00878",
    name: "國泰永續高股息",
    source: "使用者確認之配息紀錄（國泰投信公告）",
    sortOrder: 10,
  },
  {
    date: "2026-11-20",
    timeLabel: "",
    title: "00679B 元大美債20年・除息",
    detail: "每股配息 NT$0.28，預定 2026-12-11 發放。",
    kind: "exdiv",
    symbol: "00679B",
    name: "元大美債20年",
    source: "使用者確認之配息紀錄（元大投信公告）",
    sortOrder: 10,
  },
  {
    date: "2026-11-30",
    endDate: "2026-12-01",
    timeLabel: "",
    title: "00919 群益台灣精選高息・第四季配息金額公告（預計）",
    detail: "公告時點預計 11/30 或 12/01，每股金額待群益投信正式公告後確認。",
    kind: "announce",
    symbol: "00919",
    name: "群益台灣精選高息",
    source: "使用者提供（群益投信配息公告時程）",
    sortOrder: 5,
  },
  {
    date: "2026-12-01",
    timeLabel: "10:00 美東／23:00 台北",
    title: "美國 JOLTS 職缺報告（10 月）",
    detail: "美國勞工統計局（BLS）公布 10 月職缺與勞動力流動調查。",
    kind: "intl",
    source: "美國勞工統計局（BLS）2026 年 12 月發布行事曆",
    sourceUrl: BLS_DEC2026_URL,
    sortOrder: 20,
  },
  {
    date: "2026-12-01",
    timeLabel: "",
    title: "玉山金（2884）線上法說會",
    detail: "玉山金控線上法人說明會。",
    kind: "conference",
    symbol: "2884",
    name: "玉山金",
    source: "公開資訊觀測站法說會公告",
    sortOrder: 15,
  },
  {
    date: "2026-12-04",
    timeLabel: "08:30 美東／21:30 台北",
    title: "美國非農就業報告（11 月 Employment Situation）",
    detail: "BLS 公布 11 月非農就業人數與失業率。",
    kind: "intl",
    source: "美國勞工統計局（BLS）2026 年 12 月發布行事曆",
    sourceUrl: BLS_DEC2026_URL,
    sortOrder: 20,
  },
  {
    date: "2026-12-08",
    endDate: "2026-12-09",
    timeLabel: "決策 12/09 14:00 美東／12/10 03:00 台北",
    title: "美國聯準會 FOMC 利率會議（12/08–12/09）",
    detail: "2026 年最後一次 FOMC 會議，附經濟預測摘要（SEP）與點陣圖；決策聲明於 12/09 美東 14:00 公布，主席記者會 14:30。",
    kind: "intl",
    source: "美國聯準會（Federal Reserve）FOMC 會議行事曆",
    sourceUrl: "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm",
    sortOrder: 20,
  },
  {
    date: "2026-12-10",
    timeLabel: "08:30 美東／21:30 台北",
    title: "美國 CPI 消費者物價指數（11 月）",
    detail: "BLS 公布 11 月 CPI。",
    kind: "intl",
    source: "美國勞工統計局（BLS）2026 年 12 月發布行事曆",
    sourceUrl: BLS_DEC2026_URL,
    sortOrder: 20,
  },
  {
    date: "2026-12-10",
    timeLabel: "",
    title: "上市櫃公司 11 月營收公告截止",
    detail: "依規定，上市櫃公司應於每月 10 日前公告上月營業收入（遇假日順延）。",
    kind: "domestic",
    source: "公開資訊觀測站每月營收公告規定",
    sortOrder: 25,
  },
  {
    date: "2026-12-11",
    timeLabel: "",
    title: "00878 國泰永續高股息・配息發放日",
    detail: "每股 NT$1.25 入帳。",
    kind: "exdiv",
    symbol: "00878",
    name: "國泰永續高股息",
    source: "使用者確認（國泰投信配息公告）",
    sortOrder: 8,
  },
  {
    date: "2026-12-11",
    timeLabel: "",
    title: "00679B 元大美債20年・配息發放日",
    detail: "每股 NT$0.28 入帳，與 00878 同日發放。",
    kind: "exdiv",
    symbol: "00679B",
    name: "元大美債20年",
    source: "使用者確認（元大投信配息公告）",
    sortOrder: 9,
  },
  {
    date: "2026-12-15",
    timeLabel: "08:30 美東／21:30 台北",
    title: "美國 PPI 生產者物價指數（11 月）",
    detail: "BLS 公布 11 月 PPI。",
    kind: "intl",
    source: "美國勞工統計局（BLS）2026 年 12 月發布行事曆",
    sourceUrl: BLS_DEC2026_URL,
    sortOrder: 20,
  },
  {
    date: "2026-12-15",
    timeLabel: "",
    title: "006208 富邦台50・一分割為七電子投票截止",
    detail: "006208 分割議案受益人會議電子投票截止日。",
    kind: "company",
    symbol: "006208",
    name: "富邦台50",
    source: "富邦投信受益人會議公告（使用者投票紀錄）",
    sortOrder: 10,
  },
  {
    date: "2026-12-16",
    timeLabel: "",
    title: "台指期 12 月合約最後交易日（結算）",
    detail: "期交所股價指數期貨月合約於到期月份第三個星期三最後交易，2026 年 12 月第三個星期三為 12/16。",
    kind: "domestic",
    source: "臺灣期貨交易所契約規格（第三個星期三規則）",
    sortOrder: 25,
  },
  {
    date: "2026-12-16",
    endDate: "2026-12-17",
    timeLabel: "決策 12/17 14:15 歐洲中部／21:15 台北",
    title: "歐洲央行 ECB 貨幣政策會議（12/16–12/17）",
    detail: "ECB 管理委員會貨幣政策會議，利率決策與記者會於 12/17。",
    kind: "intl",
    source: "歐洲央行（ECB）會議行事曆",
    sourceUrl: "https://www.ecb.europa.eu/press/calendars/mgcgc/html/index.en.html",
    sortOrder: 20,
  },
  {
    date: "2026-12-17",
    endDate: "2026-12-18",
    timeLabel: "決策 12/18（無固定公布時間）",
    title: "日本央行 BoJ 金融政策決定會議（12/17–12/18）",
    detail: "日本銀行金融政策決定會議，政策決定於 12/18 公布（無固定時刻）。",
    kind: "intl",
    source: "日本銀行（BoJ）會議行事曆",
    sourceUrl: "http://www.boj.or.jp/en/mopo/mpmsche_minu/index.htm",
    sortOrder: 20,
  },
  {
    date: "2026-12-18",
    timeLabel: "",
    title: "006208 富邦台50・受益人會議",
    detail: "006208 一分割為七議案受益人會議。",
    kind: "company",
    symbol: "006208",
    name: "富邦台50",
    source: "富邦投信受益人會議公告（使用者投票紀錄）",
    sortOrder: 10,
  },
  // --- US watchlist earnings dates (added 2026-12-10): the next
  // quarterly report date for each of the 13 individual US
  // stocks (QQQ is an ETF — no earnings date), checked
  // 2026-12-10 against published earnings calendars. All are
  // ESTIMATES (the companies have not formally announced most of
  // them yet) and are labelled 預估 with the Eastern date stated;
  // Taipei conversions assume EST (UTC−5, +13h vs Taipei). AVGO had
  // just reported on 2026-12-09, so its next date is Q1 FY2027.
  {
    date: "2027-01-21",
    timeLabel: "14:00 台北／01:00 美東",
    title: "台積電 ADR（TSM）・2026 年第四季財報（預估）",
    detail:
      "台積電 2026 年第四季法說會，預估於台北時間 14:00 舉行（美東 01:00）。日期為財報日曆預估（Zacks／MarketBeat），公司尚未正式公告；部分日曆列 1 月中旬，以台積電正式公告為準。",
    kind: "company",
    symbol: "TSM",
    name: "台積電 ADR",
    source: "財報日曆預估（Zacks／MarketBeat，2026-12-10 查核）",
    sortOrder: 12,
  },
  {
    date: "2027-01-27",
    timeLabel: "盤後（美東）／隔日清晨（台北）",
    title: "微軟 Microsoft（MSFT）・財報日（預估）",
    detail:
      "微軟公布 2027 會計年度第二季財報（美東盤後，電話會議約 17:30 美東／隔日 06:30 台北）。日期為 MarketBeat 財報日曆的預估（公司尚未正式公告），以美東日期為準；實際時間以公司公告為準。",
    kind: "company",
    symbol: "MSFT",
    name: "微軟 Microsoft",
    source: "MarketBeat 財報日曆（預估，2026-12-10 查核）",
    sortOrder: 12,
  },
  {
    date: "2027-01-27",
    timeLabel: "盤後（美東）／隔日清晨（台北）",
    title: "Meta（META）・財報日（預估）",
    detail:
      "Meta 公布 2026 年第四季財報（美東盤後）。日期為 MarketBeat 財報日曆的預估（公司尚未正式公告），以美東日期為準；實際時間以公司公告為準。",
    kind: "company",
    symbol: "META",
    name: "Meta",
    source: "MarketBeat 財報日曆（預估，2026-12-10 查核）",
    sortOrder: 12,
  },
  {
    date: "2027-01-27",
    timeLabel: "盤後（美東）／隔日清晨（台北）",
    title: "特斯拉 Tesla（TSLA）・財報日（預估）",
    detail:
      "特斯拉公布 2026 年第四季財報（美東盤後）。日期為 MarketBeat 財報日曆的預估（公司尚未正式公告），以美東日期為準；實際時間以公司公告為準。",
    kind: "company",
    symbol: "TSLA",
    name: "特斯拉 Tesla",
    source: "MarketBeat 財報日曆（預估，2026-12-10 查核）",
    sortOrder: 12,
  },
  {
    date: "2027-02-02",
    timeLabel: "盤後（美東）／隔日清晨（台北）",
    title: "超微 AMD（AMD）・財報日（預估）",
    detail:
      "超微公布 2026 年第四季財報（美東盤後）。日期為 MarketBeat 財報日曆的預估（公司尚未正式公告），以美東日期為準；實際時間以公司公告為準。",
    kind: "company",
    symbol: "AMD",
    name: "超微 AMD",
    source: "MarketBeat 財報日曆（預估，2026-12-10 查核）",
    sortOrder: 12,
  },
  {
    date: "2027-02-03",
    timeLabel: "盤後（美東）／隔日清晨（台北）",
    title: "Alphabet（GOOGL）・財報日（預估）",
    detail:
      "Alphabet 公布 2026 年第四季財報（美東盤後）。日期為 MarketBeat 財報日曆的預估（公司尚未正式公告），以美東日期為準；實際時間以公司公告為準。",
    kind: "company",
    symbol: "GOOGL",
    name: "Alphabet（Google）",
    source: "MarketBeat 財報日曆（預估，2026-12-10 查核）",
    sortOrder: 12,
  },
  {
    date: "2027-02-03",
    timeLabel: "盤後（美東）／隔日清晨（台北）",
    title: "高通 Qualcomm（QCOM）・財報日（預估）",
    detail:
      "高通公布 2027 會計年度第一季財報（美東盤後）。日期為 MarketBeat 財報日曆的預估（公司尚未正式公告），以美東日期為準；實際時間以公司公告為準。",
    kind: "company",
    symbol: "QCOM",
    name: "高通 Qualcomm",
    source: "MarketBeat 財報日曆（預估，2026-12-10 查核）",
    sortOrder: 12,
  },
  {
    date: "2027-02-04",
    timeLabel: "盤後（美東）／隔日清晨（台北）",
    title: "蘋果 Apple（AAPL）・財報日（預估）",
    detail:
      "蘋果公布 2027 會計年度第一季財報（美東盤後，約 16:30 美東／隔日 05:30 台北）。日期為 MarketBeat 財報日曆的預估（公司尚未正式公告），以美東日期為準；實際時間以公司公告為準。",
    kind: "company",
    symbol: "AAPL",
    name: "蘋果 Apple",
    source: "MarketBeat 財報日曆（預估，2026-12-10 查核）",
    sortOrder: 12,
  },
  {
    date: "2027-02-04",
    timeLabel: "盤後（美東）／隔日清晨（台北）",
    title: "亞馬遜 Amazon（AMZN）・財報日（預估）",
    detail:
      "亞馬遜公布 2026 年第四季財報（美東盤後）。日期為 MarketBeat 財報日曆的預估（公司尚未正式公告），以美東日期為準；實際時間以公司公告為準。",
    kind: "company",
    symbol: "AMZN",
    name: "亞馬遜 Amazon",
    source: "MarketBeat 財報日曆（預估，2026-12-10 查核）",
    sortOrder: 12,
  },
  {
    date: "2027-02-04",
    timeLabel: "盤後（美東）／隔日清晨（台北）",
    title: "飛塔 Fortinet（FTNT）・財報日（預估）",
    detail:
      "飛塔公布 2026 年第四季財報（美東盤後）。日期為 MarketBeat 財報日曆的預估（公司尚未正式公告；各日曆估計介於 2 月 3–9 日），以美東日期為準；實際時間以公司公告為準。",
    kind: "company",
    symbol: "FTNT",
    name: "飛塔 Fortinet",
    source: "MarketBeat 財報日曆（預估，2026-12-10 查核）",
    sortOrder: 12,
  },
  {
    date: "2027-02-05",
    timeLabel: "盤前（美東）／同日晚間（台北）",
    title: "百健 Biogen（BIIB）・財報日（預估）",
    detail:
      "百健公布 2026 年第四季財報（美東盤前）。日期為 MarketBeat 財報日曆的預估（公司尚未正式公告；各日曆估計介於 2 月 4–5 日），以美東日期為準；實際時間以公司公告為準。",
    kind: "company",
    symbol: "BIIB",
    name: "百健 Biogen",
    source: "MarketBeat 財報日曆（預估，2026-12-10 查核）",
    sortOrder: 12,
  },
  {
    date: "2027-02-24",
    timeLabel: "盤後（美東）／隔日清晨（台北）",
    title: "NVIDIA 輝達（NVDA）・財報日（預估）",
    detail:
      "輝達公布 2027 會計年度第四季財報（美東盤後）。日期為 MarketBeat 財報日曆的預估（公司尚未正式公告），以美東日期為準；實際時間以公司公告為準。",
    kind: "company",
    symbol: "NVDA",
    name: "NVIDIA 輝達",
    source: "MarketBeat 財報日曆（預估，2026-12-10 查核）",
    sortOrder: 12,
  },
  {
    date: "2027-03-03",
    timeLabel: "盤後（美東）／隔日清晨（台北）",
    title: "博通 Broadcom（AVGO）・財報日（預估）",
    detail:
      "博通公布 2027 會計年度第一季財報（美東盤後，電話會議 17:00 美東／隔日 06:00 台北）。上一季已於 2026-12-09 公布；本日為下一季的預估日期（公司尚未正式公告），以美東日期為準；實際時間以公司公告為準。",
    kind: "company",
    symbol: "AVGO",
    name: "博通 Broadcom",
    source: "財報日曆預估（howmanytradingdays，2026-12-10 查核）",
    sourceUrl: "https://howmanytradingdays.com/earnings/avgo",
    sortOrder: 12,
  },
];

// ROC slash date "115/12/01" -> "2026-12-01"; "" when unparsable.
export function rocSlashToIso(raw: string): string {
  const parts = raw.trim().split("/");
  if (parts.length !== 3) return "";
  const y = Number(parts[0]);
  if (!Number.isFinite(y) || y < 100) return "";
  return `${y + 1911}-${(parts[1] ?? "").padStart(2, "0")}-${(parts[2] ?? "").padStart(2, "0")}`;
}

export const calendarEventOut = z.object({
  id: z.number(),
  date: z.string(),
  endDate: z.string().nullable(),
  timeLabel: z.string(),
  title: z.string(),
  detail: z.string(),
  kind: z.string(),
  symbol: z.string().nullable(),
  name: z.string().nullable(),
  source: z.string(),
  sourceUrl: z.string().nullable(),
  origin: z.enum(["known", "auto"]),
});

export const calendarResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  events: z.array(calendarEventOut),
  autoCount: z.number(),
  fetchedAt: z.string().nullable(),
});

type CalendarEventRow = typeof schema.calendarEvents.$inferSelect;

function toCalendarEventOut(
  row: CalendarEventRow,
): z.infer<typeof calendarEventOut> {
  return {
    id: row.id,
    date: row.date,
    endDate: row.endDate,
    timeLabel: row.timeLabel,
    title: row.title,
    detail: row.detail,
    kind: row.kind,
    symbol: row.symbol,
    name: row.name,
    source: row.source,
    sourceUrl: row.sourceUrl,
    origin: row.origin,
  };
}

export async function ensureKnownCalendarEvents(ctx: Ctx): Promise<void> {
  const db = ctx.db<typeof schema>();
  const existing = await db
    .select()
    .from(schema.calendarEvents)
    .where(eq(schema.calendarEvents.origin, "known"));
  const keys = new Set(existing.map((r) => `${r.date}|${r.title}`));
  const byKey = new Map(existing.map((r) => [`${r.date}|${r.title}`, r]));
  const now = new Date();
  const keepFrom = calendarKeepFromIso();
  for (const e of KNOWN_EVENTS) {
    // A known event expired more than 7 days ago was pruned on
    // purpose — never seed it back.
    if (calendarEventLastDay(e) < keepFrom) continue;
    // Backfill the official source link onto rows inserted before the
    // link was recorded (insert-if-missing alone would never add it).
    const existingRow = byKey.get(`${e.date}|${e.title}`);
    if (existingRow && e.sourceUrl && !existingRow.sourceUrl) {
      await db
        .update(schema.calendarEvents)
        .set({ sourceUrl: e.sourceUrl, updatedAt: now })
        .where(eq(schema.calendarEvents.id, existingRow.id));
    }
    if (keys.has(`${e.date}|${e.title}`)) continue;
    await db.insert(schema.calendarEvents).values({
      date: e.date,
      endDate: e.endDate ?? null,
      timeLabel: e.timeLabel,
      title: e.title,
      detail: e.detail,
      kind: e.kind,
      symbol: e.symbol ?? null,
      name: e.name ?? null,
      source: e.source,
      sourceUrl: e.sourceUrl ?? null,
      origin: "known",
      sortOrder: e.sortOrder,
      createdAt: now,
      updatedAt: now,
    });
  }
}

export async function loadCalendar(
  ctx: Ctx,
): Promise<z.infer<typeof calendarResponse>> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.calendarEvents)
    .orderBy(
      asc(schema.calendarEvents.date),
      asc(schema.calendarEvents.sortOrder),
      asc(schema.calendarEvents.id),
    );
  // Only events still inside the retention window are returned:
  // upcoming events plus those that ended within the last 7 days.
  const keepFrom = calendarKeepFromIso();
  const visible = rows.filter((r) => calendarEventLastDay(r) >= keepFrom);
  const auto = visible.filter((r) => r.origin === "auto");
  const latestAuto = auto[auto.length - 1];
  return {
    ok: true,
    message: "行事曆已載入",
    events: visible.map(toCalendarEventOut),
    autoCount: auto.length,
    fetchedAt: latestAuto ? latestAuto.createdAt.toISOString() : null,
  };
}

// ---------------------------------------------------------------------------
// Full-market history + per-stock model boards （連漲榜／連空榜）
//
// History: the last 66 completed sessions of ALL listed + OTC stocks
// (TWSE MI_INDEX by date, table 每日收盤行情（全部）; TPEx stk_wn1430
// se=EW by date), keeping close / changePct / trade value per stock.
// Built lazily, cached in memory keyed by the latest session (the
// inputs cannot change while the market is closed; 30-min TTL while
// intraday). The per-stock model mirrors the index model's disclosed
// method: base = the stock's own up-day share over the last 40
// sessions; adjustments = 5-day momentum (+1.5 pp per +1%, cap ±6)
// and deviation from the 20-day mean (+1 pp per +1%, cap ±5).
// Boards: 連漲 = up-streak ≥ 2 sessions ranked by next-day up
// probability; 連空 = down-streak ≥ 2 ranked by lowest probability.
// Validation replays the same rule over the last ~20 sessions and
// scores each pick's next-day excess return vs the TAIEX.
// ---------------------------------------------------------------------------

export type HistStock = {
  name: string;
  close: number;
  changePct: number;
  // Signed price change vs the previous close, when the source
  // table carries it (optional: older stored sessions lack it).
  change?: number;
  value: number;
  // Shares traded that session （成交股數） — the sector rotation
  // page aggregates these into per-sector volume.
  volume: number;
};
export type HistSession = {
  date: string;
  indexChangePct: number;
  listed: Map<string, HistStock>;
  otc: Map<string, HistStock>;
  // Official TWSE sector （類股） index closes for the session, from
  // the same MI_INDEX-by-date payload's 指數 table (name without the
  // 類指數 suffix) — the 板塊 page's 1/5/20-day sector returns and
  // relative strength are computed from these closes.
  sectorCloses: Map<string, number>;
  // TAIEX close for the session (0 when the index table was absent).
  taiexClose: number;
};

// ISO date round-trip helper ONLY (Date <-> YYYY-MM-DD in the
// runtime's local zone). Never use it to compute "today": the
// canonical Taipei today / now is taipeiNowParts().
export function toIsoLocal(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function rocSlashOf(iso: string): string {
  const [y = "2026", m = "01", dd = "01"] = iso.split("-");
  return `${Number(y) - 1911}/${m}/${dd}`;
}

// A whole-market day table normally carries 1000+ rows. Fewer than
// PARTIAL_DAY_MIN_ROWS rows is an empty/non-trading response and the
// day is invalid; between that floor and 100 rows is a partial
// response (half-day session, source-side truncation) — the day is
// kept so 連買／連賣 streaks and history windows do not break, and
// the shortfall is logged via warnPartialDay.
export const PARTIAL_DAY_MIN_ROWS = 10;
export function warnPartialDay(source: string, iso: string, rows: number): void {
  if (rows < 100) {
    console.warn(
      `[partial-day] ${source} ${iso}: only ${rows} rows (full day is 1000+); keeping the partial day`,
    );
  }
}

// Locate a column by its header name in a TWSE/TPEx table's fields
// array (headers may carry padding spaces or <br> markup). Returns
// -1 when absent — callers must bail out instead of guessing an
// index, so a source-side column change fails loudly, not silently.
export function fieldIndex(fields: string[] | undefined, ...names: string[]): number {
  if (!fields) return -1;
  const norm = fields.map((f) =>
    f.replace(/<[^>]*>/g, "").replace(/\s+/g, ""),
  );
  for (const name of names) {
    const i = norm.indexOf(name.replace(/\s+/g, ""));
    if (i >= 0) return i;
  }
  return -1;
}

/** One stored whole-market session by date (history_sessions), or
 *  null. Direct day-table callers read this first so a finalized
 *  session is never downloaded again (2026-12-23 入庫）. */
async function loadStoredHistSession(
  iso: string,
): Promise<HistSession | null> {
  const ctx = storeCtx();
  if (!ctx) return null;
  try {
    const db = ctx.db<typeof schema>();
    const rows = await db
      .select()
      .from(schema.historySessions)
      .where(eq(schema.historySessions.date, iso))
      .limit(1);
    const row = rows[0];
    return row ? deserializeHistSession(row.date, row.payload) : null;
  } catch {
    return null;
  }
}

export async function fetchListedDay(
  iso: string,
  opts?: { forceFresh?: boolean },
): Promise<{
  indexChangePct: number;
  stocks: Map<string, HistStock>;
  sectorCloses: Map<string, number>;
  taiexClose: number;
} | null> {
  if (!opts?.forceFresh) {
    const stored = await loadStoredHistSession(iso);
    if (stored) {
      return {
        indexChangePct: stored.indexChangePct,
        stocks: stored.listed,
        sectorCloses: stored.sectorCloses,
        taiexClose: stored.taiexClose,
      };
    }
    const emptyMarker = await dlGet(`hist-empty:${iso}`);
    if (dlIsFresh(emptyMarker)) return null;
  }
  const data = (await fetchJson(
    MI_INDEX_DAY_URL(iso.replace(/-/g, "")),
    25000,
  )) as {
    stat?: string;
    tables?: Array<{ fields?: string[]; data?: string[][] }>;
  };
  if (data.stat !== "OK" || !data.tables) return null;
  let indexChangePct = 0;
  const idxTable = data.tables.find(
    (t) =>
      fieldIndex(t.fields, "指數") >= 0 &&
      fieldIndex(t.fields, "收盤指數") >= 0,
  );
  const idxNameCol = fieldIndex(idxTable?.fields, "指數");
  const idxCloseCol = fieldIndex(idxTable?.fields, "收盤指數");
  const idxPctCol = fieldIndex(idxTable?.fields, "漲跌百分比(%)");
  if (idxTable && (idxNameCol < 0 || idxCloseCol < 0 || idxPctCol < 0)) {
    console.warn(
      `[fetchListedDay ${iso}] 指數表表頭缺欄位 fields=${JSON.stringify(idxTable.fields)}`,
    );
  }
  const idxRow =
    idxNameCol >= 0
      ? idxTable?.data?.find((r) =>
          (r[idxNameCol] ?? "").startsWith("發行量加權股價指數"),
        )
      : undefined;
  if (idxRow && idxPctCol >= 0)
    indexChangePct = parseNum(idxRow[idxPctCol]) ?? 0;
  // The same 指數 table carries every 類股指數 close plus the TAIEX
  // close — captured for the sector rotation page (verified
  // 2026-11-29: 37 類指數 rows alongside 發行量加權股價指數）.
  const sectorCloses = new Map<string, number>();
  let taiexClose = 0;
  if (idxNameCol >= 0 && idxCloseCol >= 0) {
    for (const r of idxTable?.data ?? []) {
      const nm = (r[idxNameCol] ?? "").trim();
      const close = parseNum(r[idxCloseCol]);
      if (close == null || close <= 0) continue;
      if (nm.startsWith("發行量加權股價指數")) taiexClose = close;
      else if (nm.endsWith("類指數"))
        sectorCloses.set(nm.replace(/類指數$/, ""), close);
    }
  }
  const table = data.tables.find(
    (t) =>
      fieldIndex(t.fields, "證券代號") >= 0 &&
      fieldIndex(t.fields, "收盤價") >= 0,
  );
  if (!table?.data) return null;
  const col = {
    code: fieldIndex(table.fields, "證券代號"),
    name: fieldIndex(table.fields, "證券名稱"),
    volume: fieldIndex(table.fields, "成交股數"),
    value: fieldIndex(table.fields, "成交金額"),
    close: fieldIndex(table.fields, "收盤價"),
    sign: fieldIndex(table.fields, "漲跌(+/-)"),
    change: fieldIndex(table.fields, "漲跌價差"),
  };
  if (Object.values(col).some((i) => i < 0)) {
    console.warn(
      `[fetchListedDay ${iso}] 證券表表頭缺欄位 fields=${JSON.stringify(table.fields)}`,
    );
    return null;
  }
  const stocks = new Map<string, HistStock>();
  for (const r of table.data) {
    const code = (r[col.code] ?? "").trim();
    const close = parseNum(r[col.close]);
    if (!code || close == null || close <= 0) continue;
    const signHtml = r[col.sign] ?? "";
    const sign = signHtml.includes("+") ? 1 : signHtml.includes("-") ? -1 : 0;
    const change = sign * (parseNum(r[col.change]) ?? 0);
    const prev = close - change;
    stocks.set(code, {
      name: (r[col.name] ?? "").trim(),
      close,
      changePct: prev > 0 ? Math.round((change / prev) * 10000) / 100 : 0,
      change,
      value: parseNum(r[col.value]) ?? 0,
      volume: parseNum(r[col.volume]) ?? 0,
    });
  }
  return { indexChangePct, stocks, sectorCloses, taiexClose };
}

/** TPEx daily quote table for one date. With keepNoCloseEtf, OTC
 *  ETFs that had no trade that session (close "----") are kept
 *  with close 0 so the ETF card list can include them as dormant
 *  instead of silently dropping them; every other caller keeps
 *  the close>0 filter. */
export async function fetchOtcDay(
  iso: string,
  opts?: { keepNoCloseEtf?: boolean; forceFresh?: boolean },
): Promise<Map<string, HistStock>> {
  if (!opts?.forceFresh && !opts?.keepNoCloseEtf) {
    const stored = await loadStoredHistSession(iso);
    if (stored && stored.otc.size > 0) return stored.otc;
  }
  const data = (await fetchJson(TPEX_DAY_URL(rocSlashOf(iso)), 25000, {
    Referer: TPEX_DAY_REFERER,
  })) as {
    stat?: string;
    tables?: Array<{ fields?: string[]; data?: string[][] }>;
  };
  const stocks = new Map<string, HistStock>();
  // TPEx reports stat "ok" (lowercase); anything else — or a missing
  // stat — is not a usable day table.
  if ((data.stat ?? "").toLowerCase() !== "ok") {
    console.warn(
      `[fetchOtcDay ${iso}] stat 非 ok：${JSON.stringify(data.stat ?? null)}`,
    );
    return stocks;
  }
  const table = (data.tables ?? []).find(
    (t) =>
      fieldIndex(t.fields, "代號") >= 0 && fieldIndex(t.fields, "收盤") >= 0,
  );
  if (!table?.data) {
    console.warn(`[fetchOtcDay ${iso}] 找不到代號／收盤行情表`);
    return stocks;
  }
  const col = {
    code: fieldIndex(table.fields, "代號"),
    name: fieldIndex(table.fields, "名稱"),
    close: fieldIndex(table.fields, "收盤"),
    change: fieldIndex(table.fields, "漲跌"),
    volume: fieldIndex(table.fields, "成交股數"),
    value: fieldIndex(table.fields, "成交金額(元)", "成交金額"),
  };
  if (Object.values(col).some((i) => i < 0)) {
    console.warn(
      `[fetchOtcDay ${iso}] 行情表表頭缺欄位 fields=${JSON.stringify(table.fields)}`,
    );
    return stocks;
  }
  for (const r of table.data) {
    const code = (r[col.code] ?? "").trim();
    const close = parseNum(r[col.close]);
    const change = parseNum(r[col.change]);
    if (!code) continue;
    if (close == null || close <= 0 || change == null) {
      if (opts?.keepNoCloseEtf && code.startsWith("00")) {
        stocks.set(code, {
          name: (r[col.name] ?? "").trim(),
          close: 0,
          changePct: 0,
          change: 0,
          value: parseNum(r[col.value]) ?? 0,
          volume: parseNum(r[col.volume]) ?? 0,
        });
      }
      continue;
    }
    const prev = close - change;
    stocks.set(code, {
      name: (r[col.name] ?? "").trim(),
      close,
      changePct: prev > 0 ? Math.round((change / prev) * 10000) / 100 : 0,
      change,
      // TPEx daily table: 成交股數 = shares, 成交金額（元） = value.
      value: parseNum(r[col.value]) ?? 0,
      volume: parseNum(r[col.volume]) ?? 0,
    });
  }
  return stocks;
}

const HIST_SESSIONS = 66;
export const histCache: { current: { key: string; at: number; data: HistSession[] } | null } = { current: null };
// Keyed by latestIso (like indexHistoryInflight / yearBarsInflight) so a
// request for a newer session never joins an in-flight build keyed to an
// older latestIso and receives its stale window.
const histInflight = new Map<string, Promise<HistSession[]>>();

// ---------------------------------------------------------------------------
// Durable history store (history_sessions) + computed-payload cache
// (board_snapshots). Policy (user request 2026-12-11): everything
// downloaded is stored in the database; read paths serve the stored
// copy first; background refreshes run in classified batches; data
// that cannot change after the close is never re-downloaded or
// overwritten. A stored history session older than the current
// latest session is final exchange data — buildHistory reads it
// from the DB and never fetches it again. Only missing sessions
// are downloaded, and the newest session is revalidated at most
// once per 30 minutes (the old in-memory TTL), in case a build ran
// before the exchange finished publishing that day's file.
// ---------------------------------------------------------------------------

function serializeHistSession(s: HistSession): string {
  return JSON.stringify({
    indexChangePct: s.indexChangePct,
    taiexClose: s.taiexClose,
    sectorCloses: [...s.sectorCloses.entries()],
    listed: [...s.listed.entries()],
    otc: [...s.otc.entries()],
  });
}

function deserializeHistSession(
  date: string,
  payload: string,
): HistSession | null {
  try {
    const raw = JSON.parse(payload) as {
      indexChangePct?: number;
      taiexClose?: number;
      sectorCloses?: Array<[string, number]>;
      listed?: Array<[string, HistStock]>;
      otc?: Array<[string, HistStock]>;
    };
    if (!Array.isArray(raw.listed) || raw.listed.length < PARTIAL_DAY_MIN_ROWS)
      return null;
    warnPartialDay("deserializeHistSession", date, raw.listed.length);
    return {
      date,
      indexChangePct: raw.indexChangePct ?? 0,
      taiexClose: raw.taiexClose ?? 0,
      sectorCloses: new Map(raw.sectorCloses ?? []),
      listed: new Map(raw.listed),
      otc: new Map(raw.otc ?? []),
    };
  } catch {
    return null;
  }
}

async function loadStoredHistSessions(
  ctx: Ctx,
): Promise<Map<string, { session: HistSession; fetchedAt: number }>> {
  const out = new Map<string, { session: HistSession; fetchedAt: number }>();
  try {
    const db = ctx.db<typeof schema>();
    const rows = await db
      .select()
      .from(schema.historySessions)
      .orderBy(desc(schema.historySessions.date))
      .limit(90);
    for (const row of rows) {
      const session = deserializeHistSession(row.date, row.payload);
      if (session) {
        out.set(row.date, {
          session,
          fetchedAt: row.fetchedAt.getTime(),
        });
      }
    }
  } catch {
    // Durable store unavailable (e.g. migration not applied yet):
    // fall through to live fetches, exactly the pre-0031 behavior.
  }
  return out;
}

async function saveStoredHistSession(
  ctx: Ctx,
  session: HistSession,
): Promise<void> {
  try {
    const db = ctx.db<typeof schema>();
    const payload = serializeHistSession(session);
    const now = new Date();
    await db
      .insert(schema.historySessions)
      .values({ date: session.date, payload, fetchedAt: now })
      .onConflictDoUpdate({
        target: schema.historySessions.date,
        set: { payload, fetchedAt: now },
      });
  } catch {
    // A failed store write never fails the read that produced the
    // session; the in-memory cache still serves this process.
  }
}

async function pruneStoredHistSessions(
  ctx: Ctx,
  keepFromDate: string,
): Promise<void> {
  try {
    const db = ctx.db<typeof schema>();
    await db
      .delete(schema.historySessions)
      .where(lt(schema.historySessions.date, keepFromDate));
  } catch {
    // Pruning is housekeeping only.
  }
}

export async function loadBoardSnapshot<T>(
  ctx: Ctx,
  key: string,
): Promise<{ tradeDate: string; payload: T; computedAt: number } | null> {
  try {
    const db = ctx.db<typeof schema>();
    const rows = await db
      .select()
      .from(schema.boardSnapshots)
      .where(eq(schema.boardSnapshots.key, key))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    return {
      tradeDate: row.tradeDate,
      payload: JSON.parse(row.payload) as T,
      computedAt: row.computedAt.getTime(),
    };
  } catch {
    return null;
  }
}

export async function saveBoardSnapshot(
  ctx: Ctx,
  key: string,
  tradeDate: string,
  payload: unknown,
): Promise<void> {
  try {
    const db = ctx.db<typeof schema>();
    const text = JSON.stringify(payload);
    const now = new Date();
    await db
      .insert(schema.boardSnapshots)
      .values({ key, tradeDate, payload: text, computedAt: now })
      .onConflictDoUpdate({
        target: schema.boardSnapshots.key,
        set: { tradeDate, payload: text, computedAt: now },
      });
  } catch {
    // Cache-write failure never fails the read path.
  }
}

// ---------------------------------------------------------------------------
// Durable weekly-expectation snapshots (weekly_expectation_snapshots,
// added 2026-12-11, user request: the 方法6・週期望值 results are
// computed once and stored together with the trading date they were
// computed against and the window parameters; a read whose latest
// session and parameters both match the stored row serves the
// stored payload with no recompute and no download, and only a
// newer session or a parameter change recomputes — so after the
// close each scope is computed at most once per day. The three
// scopes are "taiex" (the index track), "tw_stocks" (the watchlist
// stocks) and "us_stocks" (the 14 US tickers). The
// per-scope data functions live next to their computations below
// (taiexWeeklyData / stockWeeklyData / usWeeklyData); the closing
// and intl background batches call them after the closing data
// lands so page opens read the stored payload directly.
// ---------------------------------------------------------------------------

type WeeklyScope = "taiex" | "tw_stocks" | "us_stocks";

export async function loadWeeklySnapshot<T>(
  ctx: Ctx,
  scope: WeeklyScope,
): Promise<{
  asOf: string;
  paramsKey: string;
  payload: T;
  computedAt: number;
} | null> {
  try {
    const db = ctx.db<typeof schema>();
    const rows = await db
      .select()
      .from(schema.weeklyExpectationSnapshots)
      .where(eq(schema.weeklyExpectationSnapshots.scope, scope))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    return {
      asOf: row.asOf,
      paramsKey: row.paramsKey,
      payload: JSON.parse(row.payload) as T,
      computedAt: row.computedAt.getTime(),
    };
  } catch {
    return null;
  }
}

export async function saveWeeklySnapshot(
  ctx: Ctx,
  scope: WeeklyScope,
  asOf: string,
  paramsKey: string,
  payload: unknown,
): Promise<void> {
  try {
    const db = ctx.db<typeof schema>();
    const text = JSON.stringify(payload);
    const now = new Date();
    await db
      .insert(schema.weeklyExpectationSnapshots)
      .values({ scope, asOf, paramsKey, payload: text, computedAt: now })
      .onConflictDoUpdate({
        target: schema.weeklyExpectationSnapshots.scope,
        set: { asOf, paramsKey, payload: text, computedAt: now },
      });
  } catch {
    // Cache-write failure never fails the read path.
  }
}

export async function buildHistory(
  latestIso: string,
  ctx?: Ctx,
): Promise<HistSession[]> {
  if (
    histCache.current &&
    histCache.current.key === latestIso &&
    Date.now() - histCache.current.at < 30 * 60 * 1000
  ) {
    return histCache.current.data;
  }
  const inflight = histInflight.get(latestIso);
  if (inflight) return inflight;
  const promise = (async () => {
    try {
      const stored = ctx
        ? await loadStoredHistSessions(ctx)
        : new Map<string, { session: HistSession; fetchedAt: number }>();
      const sessions: HistSession[] = [];
      const cursor = new Date(`${latestIso}T00:00:00`);
      let scanned = 0;
      while (sessions.length < HIST_SESSIONS && scanned < 150) {
        const batch: string[] = [];
        while (batch.length < 6 && scanned < 150) {
          const iso = toIsoLocal(cursor);
          const dow = cursor.getDay();
          cursor.setDate(cursor.getDate() - 1);
          scanned += 1;
          if (dow === 0 || dow === 6) continue;
          batch.push(iso);
        }
        const results = await Promise.all(
          batch.map(async (iso) => {
            // Stored sessions are served from the database without
            // any download. Only the newest session (== latestIso)
            // is revalidated once it is 30+ minutes old; every
            // older stored session is final and never refetched.
            const hit = stored.get(iso);
            if (
              hit &&
              (iso !== latestIso ||
                Date.now() - hit.fetchedAt < 30 * 60 * 1000)
            ) {
              return hit.session;
            }
            let listedFailed = false;
            const listed = await fetchListedDay(iso, {
              forceFresh: iso === latestIso && hit != null,
            }).catch(() => {
              listedFailed = true;
              return null;
            });
            if (!listed || listed.stocks.size < PARTIAL_DAY_MIN_ROWS) {
              // Official empty reply for a past weekday = holiday:
              // mark it final-empty so rebuilds stop refetching it.
              // A thrown fetch (network) never marks.
              if (!listed && !listedFailed && iso < taipeiNowParts().today) {
                await dlPut(
                  `hist-empty:${iso}`,
                  "history_sessions",
                  { empty: true },
                  "證交所 MI_INDEX",
                  iso,
                  null,
                );
              }
              return null;
            }
            warnPartialDay("fetchListedDay", iso, listed.stocks.size);
            const otc = await fetchOtcDay(iso, {
              forceFresh: iso === latestIso && hit != null,
            }).catch(() => new Map<string, HistStock>());
            const session = {
              date: iso,
              indexChangePct: listed.indexChangePct,
              listed: listed.stocks,
              otc,
              sectorCloses: listed.sectorCloses,
              taiexClose: listed.taiexClose,
            } satisfies HistSession;
            // A partial day (< 100 listed rows) serves this build
            // but is not persisted: stored older sessions are never
            // refetched, so persisting a transient truncation would
            // freeze it. The next build refetches and can heal it.
            if (ctx && listed.stocks.size >= 100)
              await saveStoredHistSession(ctx, session);
            return session;
          }),
        );
        for (const r of results) if (r) sessions.push(r);
      }
      sessions.sort((a, b) => a.date.localeCompare(b.date));
      histCache.current = { key: latestIso, at: Date.now(), data: sessions };
      // Keep the durable store bounded to the working window plus
      // a small buffer; older sessions are outside every consumer's
      // 66-session window.
      const oldest = sessions[0];
      if (ctx && oldest) {
        const keepFrom = new Date(`${oldest.date}T00:00:00`);
        keepFrom.setDate(keepFrom.getDate() - 14);
        await pruneStoredHistSessions(ctx, toIsoLocal(keepFrom));
      }
      return sessions;
    } finally {
      histInflight.delete(latestIso);
    }
  })();
  histInflight.set(latestIso, promise);
  return promise;
}

type AlignedStock = {
  code: string;
  name: string;
  market: "listed" | "otc";
  pts: Array<HistStock | null>;
};

export function alignSeries(sessions: HistSession[]): Map<string, AlignedStock> {
  const map = new Map<string, AlignedStock>();
  sessions.forEach((s, i) => {
    for (const market of ["listed", "otc"] as const) {
      for (const [code, st] of s[market]) {
        const key = `${market}:${code}`;
        let entry = map.get(key);
        if (!entry) {
          entry = {
            code,
            name: st.name,
            market,
            pts: new Array<HistStock | null>(sessions.length).fill(null),
          };
          map.set(key, entry);
        }
        entry.pts[i] = st;
        if (st.name) entry.name = st.name;
      }
    }
  });
  return map;
}

export function stockProbability(pts: HistStock[]): number {
  const win = pts.slice(-41);
  const last = win[win.length - 1];
  if (!last) return 50;
  const baseWin = win.slice(-40);
  const ups = baseWin.filter((p) => p.changePct > 0).length;
  const base = baseWin.length > 0 ? (ups / baseWin.length) * 100 : 50;
  let adj = 0;
  if (win.length >= 6) {
    const ref = win[win.length - 6];
    if (ref && ref.close > 0) {
      adj += clamp(((last.close - ref.close) / ref.close) * 100 * 1.5, -6, 6);
    }
  }
  if (win.length >= 20) {
    const ma = win.slice(-20).reduce((s, p) => s + p.close, 0) / 20;
    if (ma > 0) adj += clamp(((last.close - ma) / ma) * 100 * 1.0, -5, 5);
  }
  return Math.round(clamp(base + adj, 5, 95) * 10) / 10;
}

export function streakOf(pts: HistStock[]): { up: number; down: number } {
  let up = 0;
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    if (!p || p.changePct <= 0) break;
    up += 1;
  }
  let down = 0;
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    if (!p || p.changePct >= 0) break;
    down += 1;
  }
  return { up, down };
}

const stockBoardRow = z.object({
  code: z.string(),
  name: z.string(),
  market: z.enum(["listed", "otc"]),
  close: z.number(),
  changePct: z.number(),
  probability: z.number(),
  streakUp: z.number(),
  streakDown: z.number(),
});

type StockBoardRow = z.infer<typeof stockBoardRow>;

function boardRowAt(
  s: AlignedStock,
  uptoPts: HistStock[],
  atPt: HistStock,
): StockBoardRow {
  const st = streakOf(uptoPts);
  return {
    code: s.code,
    name: s.name,
    market: s.market,
    close: atPt.close,
    changePct: atPt.changePct,
    probability: stockProbability(uptoPts),
    streakUp: st.up,
    streakDown: st.down,
  };
}

export const stockBoardsResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  tradeDate: z.string(),
  sessionsUsed: z.number(),
  up: z.array(stockBoardRow),
  down: z.array(stockBoardRow),
  etfBullish: z.array(stockBoardRow),
  validation: z
    .object({
      evalDays: z.number(),
      upSamples: z.number(),
      upHitRate: z.number().nullable(),
      upAvgExcess: z.number().nullable(),
      downSamples: z.number(),
      downHitRate: z.number().nullable(),
      downAvgExcess: z.number().nullable(),
    })
    .nullable(),
});

export type StockBoards = z.infer<typeof stockBoardsResponse>;

export function computeStockBoards(sessions: HistSession[]): StockBoards {
  const aligned = alignSeries(sessions);
  const latestIdx = sessions.length - 1;
  const rows: StockBoardRow[] = [];
  for (const s of aligned.values()) {
    const atPt = s.pts[latestIdx];
    if (!atPt) continue;
    const pts = s.pts.filter((p): p is HistStock => p != null);
    if (pts.length < 21) continue;
    rows.push(boardRowAt(s, pts, atPt));
  }
  const up = rows
    .filter((r) => r.streakUp >= 2)
    .sort((a, b) => b.probability - a.probability || b.streakUp - a.streakUp)
    .slice(0, 20);
  const down = rows
    .filter((r) => r.streakDown >= 2)
    .sort((a, b) => a.probability - b.probability || b.streakDown - a.streakDown)
    .slice(0, 20);
  const etfBullish = rows
    .filter(
      (r) => r.market === "listed" && r.code.startsWith("00") && r.probability >= 55,
    )
    .sort((a, b) => b.probability - a.probability)
    .slice(0, 12);

  // Validation: replay the board rule on the last ~20 sessions; a pick
  // hits when its next-session return beats (up board) or trails
  // (down board) the TAIEX that day.
  let evalDays = 0;
  let upSamples = 0;
  let upHits = 0;
  let upExcess = 0;
  let downSamples = 0;
  let downHits = 0;
  let downExcess = 0;
  const firstEval = Math.max(25, sessions.length - 21);
  for (let t = firstEval; t < sessions.length - 1; t++) {
    const next = sessions[t + 1];
    if (!next) continue;
    evalDays += 1;
    const cand: StockBoardRow[] = [];
    for (const s of aligned.values()) {
      const atPt = s.pts[t];
      if (!atPt) continue;
      const upto = s.pts
        .slice(0, t + 1)
        .filter((p): p is HistStock => p != null);
      if (upto.length < 21) continue;
      cand.push(boardRowAt(s, upto, atPt));
    }
    const upPicks = cand
      .filter((r) => r.streakUp >= 2)
      .sort((a, b) => b.probability - a.probability)
      .slice(0, 20);
    const downPicks = cand
      .filter((r) => r.streakDown >= 2)
      .sort((a, b) => a.probability - b.probability)
      .slice(0, 20);
    for (const p of upPicks) {
      const s = aligned.get(`${p.market}:${p.code}`);
      const np = s?.pts[t + 1];
      if (!np) continue;
      const excess = np.changePct - next.indexChangePct;
      upSamples += 1;
      upExcess += excess;
      if (excess > 0) upHits += 1;
    }
    for (const p of downPicks) {
      const s = aligned.get(`${p.market}:${p.code}`);
      const np = s?.pts[t + 1];
      if (!np) continue;
      const excess = np.changePct - next.indexChangePct;
      downSamples += 1;
      downExcess += excess;
      if (excess < 0) downHits += 1;
    }
  }
  const latest = sessions[latestIdx];
  return {
    ok: true,
    message: "個股模型榜已計算",
    tradeDate: latest?.date ?? "",
    sessionsUsed: sessions.length,
    up,
    down,
    etfBullish,
    validation: {
      evalDays,
      upSamples,
      upHitRate:
        upSamples > 0 ? Math.round((upHits / upSamples) * 1000) / 10 : null,
      upAvgExcess:
        upSamples > 0 ? Math.round((upExcess / upSamples) * 100) / 100 : null,
      downSamples,
      downHitRate:
        downSamples > 0
          ? Math.round((downHits / downSamples) * 1000) / 10
          : null,
      downAvgExcess:
        downSamples > 0
          ? Math.round((downExcess / downSamples) * 100) / 100
          : null,
    },
  };
}

// ---------------------------------------------------------------------------
// Institutional streak boards （連買／連賣） + margin board （融資大增）
//
// 連買／連賣： foreign investors (incl. dealer) + investment trust net
// buy/sell per stock, consecutive sessions — TWSE T86 by date for
// listed, TPEx 3insti hedge table by date for OTC; last 8 sessions.
// 融資大增： margin balance change (today − previous, in lots) — TWSE
// MI_MARGN per-stock rows for listed, TPEx margin balance table for
// OTC, latest session only.
// ---------------------------------------------------------------------------

// net keeps the long-standing page convention （外資＋投信）;
// foreign / trust / dealer are the three-party split in shares —
// foreign includes the foreign-investor dealer desks, dealer is
// the proprietary dealers' total （自行買賣＋避險）.
export type InstNet = {
  name: string;
  net: number;
  foreign: number;
  trust: number;
  dealer: number;
};

export type InstDay = {
  date: string;
  nets: Map<string, InstNet>;
};

export async function fetchT86DayUncached(iso: string): Promise<InstDay | null> {
  const data = (await fetchJson(T86_URL(iso.replace(/-/g, "")), 25000)) as {
    stat?: string;
    data?: string[][];
  };
  if (
    data.stat !== "OK" ||
    !data.data ||
    data.data.length < PARTIAL_DAY_MIN_ROWS
  )
    return null;
  warnPartialDay("fetchT86Day", iso, data.data.length);
  const nets = new Map<string, InstNet>();
  for (const r of data.data) {
    const code = (r[0] ?? "").trim();
    if (!code) continue;
    // T86 columns (verified 2026-11-30 against the payload's own
    // fields header; the three parties sum to its 三大法人 column):
    // 外陸資買賣超（不含外資自營商） r[4]、外資自營商 r[7]、
    // 投信 r[10]、自營商合計 r[11]（自行買賣＋避險）.
    const foreign = (parseNum(r[4]) ?? 0) + (parseNum(r[7]) ?? 0);
    const trust = parseNum(r[10]) ?? 0;
    const dealer = parseNum(r[11]) ?? 0;
    nets.set(code, {
      name: (r[1] ?? "").trim(),
      net: foreign + trust,
      foreign,
      trust,
      dealer,
    });
  }
  return { date: iso, nets };
}

export async function fetchTpex3InstiDayUncached(iso: string): Promise<InstDay | null> {
  const data = (await fetchJson(TPEX_3INSTI_URL(rocSlashOf(iso)), 25000, {
    Referer: TPEX_3INSTI_REFERER,
  })) as { tables?: Array<{ data?: string[][] }> };
  const rows = data.tables?.[0]?.data ?? [];
  if (rows.length < PARTIAL_DAY_MIN_ROWS) return null;
  warnPartialDay("fetchTpex3InstiDay", iso, rows.length);
  const nets = new Map<string, InstNet>();
  for (const r of rows) {
    const code = (r[0] ?? "").trim();
    if (!code) continue;
    // TPEx 3insti columns are seven （買進／賣出／買賣超） groups
    // (verified 2026-11-30; the three parties sum to the payload's
    // own 三大法人買賣超合計 last column): 外資及陸資合計買賣超
    // r[10]、投信 r[13]、自營商合計 r[22]（自行買賣 r[16]＋避險 r[19]）.
    const foreign = parseNum(r[10]) ?? 0;
    const trust = parseNum(r[13]) ?? 0;
    const dealer = parseNum(r[22]) ?? 0;
    nets.set(code, {
      name: (r[1] ?? "").trim(),
      net: foreign + trust,
      foreign,
      trust,
      dealer,
    });
  }
  return { date: iso, nets };
}

export async function collectInstDays(
  latestIso: string,
  fetcher: (iso: string) => Promise<InstDay | null>,
  want = 8,
): Promise<InstDay[]> {
  const days: InstDay[] = [];
  const cursor = new Date(`${latestIso}T00:00:00`);
  let scanned = 0;
  while (days.length < want && scanned < 22) {
    const batch: string[] = [];
    while (batch.length < 4 && scanned < 22) {
      const iso = toIsoLocal(cursor);
      const dow = cursor.getDay();
      cursor.setDate(cursor.getDate() - 1);
      scanned += 1;
      if (dow === 0 || dow === 6) continue;
      batch.push(iso);
    }
    const results = await Promise.all(
      batch.map(async (iso) => {
        try {
          return await fetcher(iso);
        } catch {
          return null;
        }
      }),
    );
    for (const r of results) if (r) days.push(r);
  }
  return days.slice(0, want);
}

export type InstStreakRow = {
  code: string;
  name: string;
  market: "listed" | "otc";
  streakBuy: number;
  streakSell: number;
  buyTotal: number;
  sellTotal: number;
  latestNet: number;
};

export function instStreakRows(days: InstDay[], market: "listed" | "otc"): InstStreakRow[] {
  const first = days[0];
  if (!first) return [];
  const out: InstStreakRow[] = [];
  for (const [code, info] of first.nets) {
    let streakBuy = 0;
    let buyTotal = 0;
    for (const d of days) {
      const e = d.nets.get(code);
      if (!e || e.net <= 0) break;
      streakBuy += 1;
      buyTotal += e.net;
    }
    let streakSell = 0;
    let sellTotal = 0;
    for (const d of days) {
      const e = d.nets.get(code);
      if (!e || e.net >= 0) break;
      streakSell += 1;
      sellTotal += e.net;
    }
    out.push({
      code,
      name: info.name,
      market,
      streakBuy,
      streakSell,
      buyTotal,
      sellTotal,
      latestNet: info.net,
    });
  }
  return out;
}

export const instRowOut = z.object({
  code: z.string(),
  name: z.string(),
  market: z.enum(["listed", "otc"]),
  streak: z.number(),
  totalNetLots: z.number(),
  latestNetLots: z.number(),
});
const marginRowOut = z.object({
  code: z.string(),
  name: z.string(),
  market: z.enum(["listed", "otc"]),
  deltaLots: z.number(),
  todayLots: z.number(),
});
// 今日法人買超金額排行 row: one session's foreign + trust net
// buying converted to NT$ 億 at that session's close (net shares ×
// close ÷ 1e8). foreignYi / trustYi are signed (a party can be a
// net seller while the combined total still ranks positive).
const instBuyRowOut = z.object({
  code: z.string(),
  name: z.string(),
  market: z.enum(["listed", "otc"]),
  close: z.number(),
  changePct: z.number(),
  foreignYi: z.number(),
  trustYi: z.number(),
  totalYi: z.number(),
});
export const instBoardsResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  tradeDate: z.string(),
  daysUsed: z.number(),
  netBuy: z.array(instRowOut),
  netSell: z.array(instRowOut),
  marginUp: z.array(marginRowOut),
  // The latest session actually present in the T86 / TPEx 3insti
  // reports (T86 is published after the close, so intraday this is
  // the previous session — the page labels the ranking with it).
  instDate: z.string(),
  topBuy: z.array(instBuyRowOut),
});

export type MarginRow = z.infer<typeof marginRowOut>;

export const instCache: { current: {
  key: string;
  at: number;
  data: {
    daysUsed: number;
    all: InstStreakRow[];
    marginUp: MarginRow[];
    listedDays: InstDay[];
    otcDays: InstDay[];
  };
} | null } = { current: null };

// 今日法人買超金額排行： the latest session present in the T86
// (listed) / TPEx 3insti (OTC) reports, ranked by foreign + trust
// combined net buying in NT$ 億 (net shares × that session's close
// from the full-market history, the same conversion the 板塊
// money-flow distribution uses). T86 is published after the close,
// so before publication the latest available session is the
// previous trading day — its date is returned as instDate and the
// page labels the ranking with it.
export async function computeTopBuyAmount(
  listedDays: InstDay[],
  otcDays: InstDay[],
): Promise<{ instDate: string; topBuy: z.infer<typeof instBuyRowOut>[] }> {
  // Closes / change % for the ranking come from that same session's
  // daily close tables (one fetch per market — NOT the 66-session
  // history, which would make this board as slow as the model
  // boards). Each market uses its own report's latest date, which
  // can differ by a day around publication time.
  const listedDate = listedDays[0]?.date ?? "";
  const otcDate = otcDays[0]?.date ?? "";
  const [listedDay, otcStocks] = await Promise.all([
    listedDate
      ? fetchListedDay(listedDate).catch(() => null)
      : Promise.resolve(null),
    otcDate ? fetchOtcDay(otcDate).catch(() => null) : Promise.resolve(null),
  ]);
  const rows: z.infer<typeof instBuyRowOut>[] = [];
  const collect = (
    days: InstDay[],
    market: "listed" | "otc",
    closes: Map<string, HistStock> | null,
  ) => {
    const day = days[0];
    if (!day || !closes) return;
    for (const [code, info] of day.nets) {
      if (info.net <= 0) continue;
      const st = closes.get(code);
      if (!st) continue;
      const yi = (shares: number) =>
        Math.round(((shares * st.close) / 1e8) * 100) / 100;
      rows.push({
        code,
        name: info.name || st.name,
        market,
        close: st.close,
        changePct: st.changePct,
        foreignYi: yi(info.foreign),
        trustYi: yi(info.trust),
        totalYi: yi(info.net),
      });
    }
  };
  collect(listedDays, "listed", listedDay?.stocks ?? null);
  collect(otcDays, "otc", otcStocks);
  rows.sort((a, b) => b.totalYi - a.totalYi);
  return {
    instDate: listedDate || otcDate,
    topBuy: rows.slice(0, 10),
  };
}

// ---------------------------------------------------------------------------
// 三大法人資金雷達 (added 2026-12-23, user request with reference
// screenshots): four-quadrant bubble chart of institutional money
// flow over 30 self-built thematic sectors in 5 categories. Data:
// TWSE T86 (listed) + TPEx 3insti (OTC) per-stock three-party net
// shares (foreign incl. foreign dealer desks / investment trust /
// dealers 自行買賣＋避險）, converted to NT$ 億 at that session's
// close from the durable history_sessions store (net shares x
// close / 1e8 — the same estimate the 板塊 money-flow distribution
// uses). Constituents are 5-15 representative names per sector,
// hand-picked 2026-12-23 and verified code-by-code against the
// 2026-12-22 T86 / TPEx reports (every code present with the
// expected name; 5264/1203/6806/6022 were absent and replaced by
// 2474/1227/6869/6028). Stored per session in inst_radar_days
// (final data, never refetched); the read path backfills missing
// sessions up to the last RADAR_SESSIONS sessions (56 ≈ 2.5 months,
// enough for the 5d window + prior-20d baseline + 15d trail over
// an 18-session slider range) and the weekday boards batch plus a
// dedicated 16:10 cron keep it current after each close. The
// client computes the quadrant coordinates (x = last-5-session net
// amount, y = 5-session mean daily flow minus prior-20-session
// mean) from the daily series returned here.
// ---------------------------------------------------------------------------

export const RADAR_SESSIONS = 56;

type RadarSectorDef = { id: string; name: string; members: string[] };
type RadarCategoryDef = {
  id: string;
  name: string;
  sectors: RadarSectorDef[];
};

export const RADAR_CATEGORIES: RadarCategoryDef[] = [
  {
    id: "semi",
    name: "半導體",
    sectors: [
      { id: "foundry", name: "晶圓代工", members: ["2330", "2303", "6770", "5347", "3707"] },
      {
        id: "ic-design",
        name: "IC設計",
        members: ["2454", "3034", "2379", "3443", "3661", "4966", "5269", "5274", "6415", "8299", "6533", "8016"],
      },
      {
        id: "dram",
        name: "DRAM/記憶體",
        members: ["2408", "2344", "2337", "3260", "4967", "2451", "3006", "5289"],
      },
      {
        id: "packaging",
        name: "封測",
        members: ["3711", "6239", "6257", "2449", "8150", "6147", "3264", "3374", "2369", "6525"],
      },
      {
        id: "semi-equipment",
        name: "半導體設備",
        members: ["3680", "6196", "3131", "6187", "6640", "3413", "2467", "5443", "3563", "6488", "6182", "3583"],
      },
    ],
  },
  {
    id: "ai-hardware",
    name: "AI硬體",
    sectors: [
      {
        id: "ai-server",
        name: "AI伺服器",
        members: ["2317", "2382", "3231", "6669", "2356", "3706", "2376", "2357", "2377"],
      },
      {
        id: "pcb",
        name: "PCB",
        members: ["2368", "2383", "6274", "6213", "3037", "8046", "3189", "4958", "2313", "2367", "5469", "6141"],
      },
      {
        id: "cooling",
        name: "散熱/液冷",
        members: ["3017", "3324", "2421", "3653", "8996", "6230", "3483", "6125", "6805"],
      },
      {
        id: "psu",
        name: "電源供應器",
        members: ["2308", "2301", "6282", "6409", "6412", "3015", "6121", "6781"],
      },
      {
        id: "networking",
        name: "網通",
        members: ["2345", "3596", "5388", "6285", "3704", "4906", "2419", "2332", "3029"],
      },
      {
        id: "optical",
        name: "光通訊/CPO",
        members: ["3081", "3450", "4979", "6442", "3363", "4991", "3163", "6426", "4908", "2485"],
      },
      {
        id: "panel",
        name: "面板",
        members: ["2409", "3481", "6116", "3673", "8069", "6278", "3149", "4960"],
      },
      {
        id: "passive",
        name: "被動元件",
        members: ["2327", "2492", "3026", "6173", "2478", "2375", "3042", "6127"],
      },
      {
        id: "connector",
        name: "連接器",
        members: ["3533", "3665", "3023", "2392", "6279", "6190", "3605", "6290"],
      },
      {
        id: "chassis",
        name: "機殼",
        members: ["8210", "3693", "2059", "6117", "3013", "2354", "2474"],
      },
      {
        id: "assembly",
        name: "組裝代工",
        members: ["2324", "4938", "2352", "2353", "2395", "6414", "3022", "6166"],
      },
      {
        id: "robot",
        name: "機器人",
        members: ["2049", "1590", "2464", "8374", "6188", "2360", "1536", "4583", "2359", "8234"],
      },
    ],
  },
  {
    id: "finance",
    name: "金融",
    sectors: [
      {
        id: "bank",
        name: "銀行金融",
        members: ["2881", "2882", "2891", "2884", "2886", "2892", "2880", "2883", "2885", "2890", "5880", "2887"],
      },
      {
        id: "insurance",
        name: "保險",
        members: ["2850", "2832", "2851", "2852", "5871", "6028"],
      },
      {
        id: "securities",
        name: "證券",
        members: ["6005", "6024", "2855", "6016", "6020", "6026", "6015", "6021", "6023"],
      },
    ],
  },
  {
    id: "traditional",
    name: "傳產",
    sectors: [
      {
        id: "shipping",
        name: "航運",
        members: ["2603", "2609", "2615", "2618", "2610", "2637", "2605", "2612", "5608"],
      },
      {
        id: "steel",
        name: "鋼鐵",
        members: ["2002", "2006", "2014", "2027", "2031", "9958", "2015"],
      },
      {
        id: "petrochem",
        name: "塑化",
        members: ["1301", "1303", "1326", "6505", "1314", "1312", "1304", "1305", "1308", "1710"],
      },
      {
        id: "construction",
        name: "營建",
        members: ["2542", "5522", "2548", "2501", "2515", "2539", "3052", "2543"],
      },
      {
        id: "food",
        name: "食品",
        members: ["1216", "1201", "1229", "1232", "1210", "1234", "1227", "1215"],
      },
      {
        id: "auto-parts",
        name: "汽車零組件",
        members: ["2207", "2201", "1319", "2231", "1524", "1522", "6605", "2227", "2206"],
      },
    ],
  },
  {
    id: "other",
    name: "其他",
    sectors: [
      {
        id: "biotech",
        name: "生技醫療",
        members: ["6446", "6472", "1762", "1795", "4743", "6547", "8436", "4147", "4128", "4736"],
      },
      {
        id: "telecom",
        name: "電信",
        members: ["2412", "3045", "4904", "6146", "8071"],
      },
      {
        id: "green-power",
        name: "綠能重電",
        members: ["1513", "1519", "1503", "1514", "6869", "3708", "6443", "3576", "6244"],
      },
      {
        id: "tourism-food",
        name: "觀光餐飲",
        members: ["2707", "2727", "2731", "2712", "5706", "2723", "1268", "2739", "2912"],
      },
    ],
  },
];

export const RADAR_MEMBER_CODES: ReadonlySet<string> = new Set(
  RADAR_CATEGORIES.flatMap((c) => c.sectors.flatMap((s) => s.members)),
);

// Stored per-session payload: one tuple per constituent present in
// that session's institutional reports.
// [foreignShares, trustShares, dealerShares, close|null, name, market]
export type RadarStockDay = [
  number,
  number,
  number,
  number | null,
  string,
  "listed" | "otc",
];
export type RadarDayPayload = { stocks: Record<string, RadarStockDay> };

export const instRadarUpdateResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  storedSessions: z.number(),
  targetSessions: z.number(),
  fetchedSessions: z.number(),
  latestDate: z.string(),
});

export async function loadRadarDays(
  ctx: Ctx,
): Promise<Map<string, RadarDayPayload>> {
  const out = new Map<string, RadarDayPayload>();
  try {
    const db = ctx.db<typeof schema>();
    const rows = await db
      .select()
      .from(schema.instRadarDays)
      .orderBy(desc(schema.instRadarDays.date))
      .limit(RADAR_SESSIONS + 30);
    for (const row of rows) {
      try {
        const payload = JSON.parse(row.payload) as RadarDayPayload;
        if (payload && typeof payload.stocks === "object") {
          out.set(row.date, payload);
        }
      } catch {
        // Corrupt row: treated as missing and refetched.
      }
    }
  } catch {
    // Store unavailable (migration not applied yet): fetch live.
  }
  return out;
}

export async function saveRadarDay(
  ctx: Ctx,
  date: string,
  payload: RadarDayPayload,
): Promise<void> {
  try {
    const db = ctx.db<typeof schema>();
    const text = JSON.stringify(payload);
    const now = new Date();
    await db
      .insert(schema.instRadarDays)
      .values({ date, payload: text, fetchedAt: now })
      .onConflictDoUpdate({
        target: schema.instRadarDays.date,
        set: { payload: text, fetchedAt: now },
      });
  } catch {
    // A failed store write never fails the read that fetched it.
  }
}

export const radarInflight: { current: Promise<{
  sessions: HistSession[];
  days: Map<string, RadarDayPayload>;
  fetched: number;
  message: string;
}> | null } = { current: null };

// ---------------------------------------------------------------------------
// 52-week high / low boards （創一年新高／新低）
//
// Candidates: the latest snapshot's listed top movers (gainers,
// losers, trade value — the stocks that can plausibly print a new
// extreme). Each candidate's last 12 months of daily bars come from
// the TWSE per-stock STOCK_DAY report; the latest close is compared
// with the prior 52 weeks' highest high / lowest low (today excluded
// from the range). OTC per-stock history has no working public
// endpoint (TPEx st43 returns empty), so the boards cover listed
// candidates and say so.
// ---------------------------------------------------------------------------

export const yearRowOut = z.object({
  code: z.string(),
  name: z.string(),
  close: z.number(),
  yearHigh: z.number().nullable(),
  yearLow: z.number().nullable(),
  sessions: z.number(),
});
export const yearBoardsResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  tradeDate: z.string(),
  coverage: z.number(),
  highs: z.array(yearRowOut),
  lows: z.array(yearRowOut),
});
export type YearBoards = z.infer<typeof yearBoardsResponse>;

export const yearCache: { current: { key: string; at: number; data: YearBoards } | null } = { current: null };

// ---------------------------------------------------------------------------
// ETF basics (TWSE OpenAPI t187ap47_L 上市 ETF 基本資料） — units
// outstanding per fund, shared by the ETF page and 新手 lists. Scale
// is estimated as units × latest close and labeled as an estimate.
// NOTE: TWSE BWIBBU_ALL （殖利率彙總） covers individual stocks only —
// verified 2026-11-28: 1,088 rows, zero 00-prefixed codes — so it
// cannot supply ETF dividend yields, and no other official aggregate
// ETF yield / NAV feed was reachable; the pages state that gap
// instead of substituting another metric.
// ---------------------------------------------------------------------------

const ETF_BASICS_URL =
  "https://openapi.twse.com.tw/v1/opendata/t187ap47_L";

type EtfBasicDetail = {
  name: string;
  indexName: string;
  fundType: string;
  listingDate: string;
  units: number | null;
};

let etfBasicsCache: {
  at: number;
  tradeDate: string;
  map: Map<string, number>;
  details: Map<string, EtfBasicDetail>;
} | null = null;

export async function fetchEtfBasics(): Promise<{
  tradeDate: string;
  map: Map<string, number>;
  details: Map<string, EtfBasicDetail>;
}> {
  if (etfBasicsCache && Date.now() - etfBasicsCache.at < 6 * 60 * 60 * 1000) {
    return etfBasicsCache;
  }
  const { value: rows } = await cachedDownload(
    "etf-basics:latest",
    "etf_basics",
    "證交所 t187ap47_L",
    6 * 60 * 60 * 1000,
    async () =>
      (await fetchJson(ETF_BASICS_URL, 25000)) as Array<
        Record<string, string>
      >,
  );
  const map = new Map<string, number>();
  const details = new Map<string, EtfBasicDetail>();
  for (const r of rows) {
    const code = (r["基金代號"] ?? "").trim();
    if (!code) continue;
    const units = parseNum(r["發行單位數/轉換數"]);
    if (units != null) map.set(code, units);
    details.set(code, {
      name: (r["基金簡稱"] ?? "").trim(),
      indexName: (r["標的指數/追蹤指數名稱"] ?? "").trim(),
      fundType: (r["基金類型"] ?? "").trim(),
      listingDate: r["上市日期"] ? rocToIso(r["上市日期"].trim()) : "",
      units,
    });
  }
  const first = rows[0];
  const tradeDate = first?.["出表日期"] ? rocToIso(first["出表日期"]) : "";
  etfBasicsCache = { at: Date.now(), tradeDate, map, details };
  return etfBasicsCache;
}

// ---------------------------------------------------------------------------
// 新手 lists — computed from the history + institutional data above.
// Long-term: listed ETFs ranked by 20-day average trade value
// (liquidity), with estimated scale (units outstanding × close,
// t187ap47_L), ~60-session return and max drawdown over the fetched
// window. Short-term screen: the published conditions （外資＋投信連買
// ≥ 3 日、站上月線與季線、近 20 日平均成交金額 ≥ 5,000 萬、股價 ≥ 10
// 元） applied for real.
// ---------------------------------------------------------------------------

export const beginnerResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  tradeDate: z.string(),
  longEtfs: z.array(
    z.object({
      code: z.string(),
      name: z.string(),
      close: z.number(),
      changePct: z.number(),
      avgValueYi: z.number(),
      scaleYi: z.number().nullable(),
      retPct: z.number(),
      retSessions: z.number(),
      maxDrawdownPct: z.number(),
    }),
  ),
  shortPicks: z.array(
    z.object({
      code: z.string(),
      name: z.string(),
      market: z.enum(["listed", "otc"]),
      close: z.number(),
      changePct: z.number(),
      streak: z.number(),
      avgValueYi: z.number(),
      ma20: z.number(),
      ma60: z.number(),
    }),
  ),
});
export type BeginnerLists = z.infer<typeof beginnerResponse>;
