import {
  type Ctx,
  z,
} from "./runtime";
import {
  ETF_ISSUERS,
} from "./etf-constituents";
import * as schema from "./schema";
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  sql,
} from "drizzle-orm";
import {
  MI_INDEX_DAY_URL,
  OTC_SYMBOLS,
  WATCHLIST_STOCKS,
  describeFetchError,
  fetchJson,
  parseNum,
  round2,
  taipeiNowParts,
} from "./shared-market-runtime";
import {
  TWSE_MI_MARGN_DAY_URL,
  fundBackfillProgress,
  fundPeriodThreshold,
  insertChunked,
  isoWeekday,
  parseMarginDay,
  parseMiIndexDay,
  prevWeekdayIso,
  syncFundamentals,
  syncLatestTwse,
  twseSleep,
  type FundBackfillProgress,
  type FundMarket,
  type FundPeriod,
  type IncomeInsert,
  type IncomeVariant,
  type RevenueInsert,
  type ValuationInsert,
} from "./shared-etf-history";
import {
  loadStockDayMonthStats,
  monthIsComplete,
} from "./shared-focus-market";
import { fetchStockDayMonth } from "./market-listed-bars";
import { sectorRotationData } from "./market-sector-rotation";
import {
  tzDateIso,
} from "./shared-international";

// ETF 比較籃成分重疊 (added 2026-12-21, user request: 警示橫幅＋
// 比較籃一起做). Constituent snapshots exist only for the 16 ETFs
// in ETF_ISSUERS (issuer official sites, refreshed monthly; see
// etf-constituents.ts) — every other ETF is reported 未涵蓋 and no
// overlap is estimated for it. Weighted overlap between two covered
// ETFs = Σ over common constituents of min(weightA, weightB), the
// standard holdings-overlap definition; weights are the issuers'
// published % of net assets from each fund's latest stored snapshot
// (data dates may differ per fund and travel with the result).

export const etfCompareOverlapResponse = z.object({
  coveredCodes: z.array(z.string()),
  funds: z.array(
    z.object({
      code: z.string(),
      covered: z.boolean(),
      reason: z.string(),
      issuer: z.string(),
      source: z.string(),
      dataDate: z.string(),
      constituentCount: z.number(),
      totalWeight: z.number(),
    }),
  ),
  pairs: z.array(
    z.object({
      a: z.string(),
      b: z.string(),
      covered: z.boolean(),
      commonCount: z.number(),
      overlapPct: z.number().nullable(),
      commonWeightA: z.number().nullable(),
      commonWeightB: z.number().nullable(),
      topCommon: z.array(
        z.object({
          code: z.string(),
          name: z.string(),
          weightA: z.number(),
          weightB: z.number(),
        }),
      ),
    }),
  ),
});
export type EtfCompareOverlap = z.infer<typeof etfCompareOverlapResponse>;

export async function etfCompareOverlap(
  ctx: Ctx,
  rawCodes: string[],
): Promise<EtfCompareOverlap> {
  const codes = [...new Set(rawCodes.map((c) => c.trim().toUpperCase()))]
    .filter((c) => /^[0-9][0-9A-Z]{3,6}$/.test(c))
    .slice(0, 4);
  const issuerOf = new Map(ETF_ISSUERS.map((e) => [e.etfCode, e.issuer]));
  const db = ctx.db<typeof schema>();
  type Holding = { code: string; name: string; weight: number };
  const holdings = new Map<string, Map<string, Holding>>();
  const funds: EtfCompareOverlap["funds"] = [];
  for (const code of codes) {
    const issuer = issuerOf.get(code) ?? "";
    if (!issuer) {
      funds.push({
        code,
        covered: false,
        reason: "未抓成分股（成分股快照僅涵蓋觀察名單 16 檔 ETF）",
        issuer: "",
        source: "",
        dataDate: "",
        constituentCount: 0,
        totalWeight: 0,
      });
      continue;
    }
    const dateRows = await db
      .select({ dataDate: schema.etfConstituents.dataDate })
      .from(schema.etfConstituents)
      .where(eq(schema.etfConstituents.etfCode, code))
      .groupBy(schema.etfConstituents.dataDate)
      .orderBy(desc(schema.etfConstituents.dataDate))
      .limit(1)
      .catch(() => []);
    const latestDate = dateRows[0]?.dataDate ?? "";
    const rows = latestDate
      ? await db
          .select()
          .from(schema.etfConstituents)
          .where(
            and(
              eq(schema.etfConstituents.etfCode, code),
              eq(schema.etfConstituents.dataDate, latestDate),
            ),
          )
          .catch(() => [])
      : [];
    if (rows.length === 0) {
      funds.push({
        code,
        covered: false,
        reason: "成分股快照尚無資料（待每月成分股更新抓取）",
        issuer,
        source: "",
        dataDate: "",
        constituentCount: 0,
        totalWeight: 0,
      });
      continue;
    }
    const map = new Map<string, Holding>();
    for (const r of rows) {
      const prev = map.get(r.constituentCode);
      if (prev) prev.weight += r.weight;
      else
        map.set(r.constituentCode, {
          code: r.constituentCode,
          name: r.constituentName,
          weight: r.weight,
        });
    }
    holdings.set(code, map);
    funds.push({
      code,
      covered: true,
      reason: "",
      issuer,
      source: rows[0]?.source || `${issuer}官網`,
      dataDate: latestDate,
      constituentCount: map.size,
      totalWeight: round2([...map.values()].reduce((s, h) => s + h.weight, 0)),
    });
  }
  const pairs: EtfCompareOverlap["pairs"] = [];
  for (let i = 0; i < codes.length; i++) {
    for (let j = i + 1; j < codes.length; j++) {
      const a = codes[i] ?? "";
      const b = codes[j] ?? "";
      const ha = holdings.get(a);
      const hb = holdings.get(b);
      if (!ha || !hb) {
        pairs.push({
          a,
          b,
          covered: false,
          commonCount: 0,
          overlapPct: null,
          commonWeightA: null,
          commonWeightB: null,
          topCommon: [],
        });
        continue;
      }
      const common: Array<{
        code: string;
        name: string;
        weightA: number;
        weightB: number;
      }> = [];
      for (const [cc, va] of ha) {
        const vb = hb.get(cc);
        if (!vb) continue;
        common.push({
          code: cc,
          name: va.name || vb.name,
          weightA: round2(va.weight),
          weightB: round2(vb.weight),
        });
      }
      common.sort(
        (x, y) => Math.min(y.weightA, y.weightB) - Math.min(x.weightA, x.weightB),
      );
      pairs.push({
        a,
        b,
        covered: true,
        commonCount: common.length,
        overlapPct: round2(
          common.reduce((s, c) => s + Math.min(c.weightA, c.weightB), 0),
        ),
        commonWeightA: round2(common.reduce((s, c) => s + c.weightA, 0)),
        commonWeightB: round2(common.reduce((s, c) => s + c.weightB, 0)),
        topCommon: common.slice(0, 10),
      });
    }
  }
  return {
    coveredCodes: ETF_ISSUERS.map((e) => e.etfCode),
    funds,
    pairs,
  };
}

// ---------------------------------------------------------------------------
// 證交所官方資料三批＋歷史回補 (added 2026-12-12, user request:
// 「三批都做，再加月營收排行」＋「歷史資料背景慢慢下載、之後離線用」).
//
// Batch 1 估值： TWSE OpenAPI BWIBBU_ALL (latest) / www BWIBBU_d?date=
//   (history) — PE / dividend yield / PB, listed ordinary shares
//   only (ETFs are not in BWIBBU; the boards say so).
// Batch 2 融資融券： www MI_MARGN?date= for both the latest session
//   and history. The OpenAPI MI_MARGN snapshot carries no date field,
//   so anchoring it to the BWIBBU session date could stamp yesterday's
//   file with today's date when BWIBBU publishes first; the dated
//   endpoint's payload date is verified before anything is stored.
// Batch 3 月營收： OpenAPI t187ap05_L (latest month only; TWSE
//   publishes no dated historical endpoint for it, so history
//   accumulates one stored month at a time from now on).
// Daily bars: watchlist STOCK_DAY monthly reports first, then the
//   whole-market MI_INDEX daily report by date (OHLCV for every
//   listed code in one request per session).
//
// Everything lands in twse_* tables (migration 0034). Stored
// (date, code) rows are final exchange data: historical inserts
// ignore conflicts and a stored historical session is never
// refetched; the newest session is the one exception — syncLatestTwse
// revalidates it (dated payload, date-verified) and upserts any
// changed rows, so a correct file that arrives after an earlier
// stale/mis-stamped snapshot overwrites it instead of being dropped
// on the (date, code) unique key. Read paths
// (getTwseBoards / getFocusTwseExtras / fetchListedFocusBars with
// ctx) serve the store first and only pull the newest OpenAPI
// snapshot when the store is behind; if TWSE is unreachable the
// stored rows are served with their date labels (offline use).
// backfillTwseHistory (interval cron) walks backwards in small
// throttled steps — a few watchlist stock-months and a few market
// dates per run, ~1.2s between requests — so the exchange is
// never burst. Progress (stored sessions/months, earliest–latest,
// codes, cursor, target) is returned to the UI. Missing stored
// data is shown as missing; nothing is fabricated. Listed market
// only in this batch; TPEx （上櫃） is explicitly not covered.
// ---------------------------------------------------------------------------

const TWSE_HISTORY_TARGET_FROM = "2023-01-01";
const TWSE_BWIBBU_DAY_URL = (yyyymmdd: string) =>
  `https://www.twse.com.tw/rwd/zh/afterTrading/BWIBBU_d?date=${yyyymmdd}&selectType=ALL&response=json`;

async function twseTableStats(
  ctx: Ctx,
  table:
    | typeof schema.twseValuationDaily
    | typeof schema.twseMarginDaily
    | typeof schema.twseDailyBars,
): Promise<{
  sessions: number;
  earliest: string | null;
  latest: string | null;
  rows: number;
  latestCodes: number;
}> {
  const db = ctx.db<typeof schema>();
  const agg = await db
    .select({
      sessions: sql<number>`count(distinct ${table.date})`,
      earliest: sql<string | null>`min(${table.date})`,
      latest: sql<string | null>`max(${table.date})`,
      rows: sql<number>`count(*)`,
    })
    .from(table);
  const a = agg[0];
  let latestCodes = 0;
  if (a?.latest) {
    const c = await db
      .select({ n: sql<number>`count(*)` })
      .from(table)
      .where(eq(table.date, a.latest));
    latestCodes = c[0]?.n ?? 0;
  }
  return {
    sessions: a?.sessions ?? 0,
    earliest: a?.earliest ?? null,
    latest: a?.latest ?? null,
    rows: a?.rows ?? 0,
    latestCodes,
  };
}

const twseDatasetProgressOut = z.object({
  label: z.string(),
  sessions: z.number(),
  earliest: z.string().nullable(),
  latest: z.string().nullable(),
  rows: z.number(),
  latestCodes: z.number(),
  targetFrom: z.string(),
  cursor: z.string(),
  note: z.string(),
});

export const twseProgressOut = z.object({
  valuation: twseDatasetProgressOut,
  margin: twseDatasetProgressOut,
  revenue: twseDatasetProgressOut,
  bars: twseDatasetProgressOut,
  watchlistBarsNote: z.string(),
  targetFrom: z.string(),
});

type TwseProgress = z.infer<typeof twseProgressOut>;

async function loadTwseProgress(ctx: Ctx): Promise<TwseProgress> {
  const db = ctx.db<typeof schema>();
  const [valuation, margin, bars, states, revAgg] = await Promise.all([
    twseTableStats(ctx, schema.twseValuationDaily),
    twseTableStats(ctx, schema.twseMarginDaily),
    twseTableStats(ctx, schema.twseDailyBars),
    db.select().from(schema.twseBackfillState),
    db
      .select({
        sessions: sql<number>`count(distinct ${schema.twseRevenueMonthly.yearMonth})`,
        earliest: sql<string | null>`min(${schema.twseRevenueMonthly.yearMonth})`,
        latest: sql<string | null>`max(${schema.twseRevenueMonthly.yearMonth})`,
        rows: sql<number>`count(*)`,
      })
      .from(schema.twseRevenueMonthly)
      // Boards progress tracks the listed dataset; OTC revenue
      // rows (基本面三圖） share the table but stay out of the boards.
      .where(eq(schema.twseRevenueMonthly.market, "listed")),
  ]);
  const stateByKey = new Map(states.map((s) => [s.key, s]));
  const rev = revAgg[0];
  let revLatestCodes = 0;
  if (rev?.latest) {
    const c = await db
      .select({ n: sql<number>`count(*)` })
      .from(schema.twseRevenueMonthly)
      .where(
        and(
          eq(schema.twseRevenueMonthly.yearMonth, rev.latest),
          eq(schema.twseRevenueMonthly.market, "listed"),
        ),
      );
    revLatestCodes = c[0]?.n ?? 0;
  }
  const marketState = stateByKey.get("market");
  const watchState = stateByKey.get("bars_watchlist");
  return {
    valuation: {
      label: "估值（本益比／殖利率／股價淨值比）",
      ...valuation,
      targetFrom: TWSE_HISTORY_TARGET_FROM,
      cursor: marketState?.cursor ?? "",
      note: "證交所 BWIBBU，上市普通股（不含 ETF）",
    },
    margin: {
      label: "融資融券",
      ...margin,
      targetFrom: TWSE_HISTORY_TARGET_FROM,
      cursor: marketState?.cursor ?? "",
      note: "證交所 MI_MARGN，上市（含 ETF）",
    },
    revenue: {
      label: "月營收",
      sessions: rev?.sessions ?? 0,
      earliest: rev?.earliest ?? null,
      latest: rev?.latest ?? null,
      rows: rev?.rows ?? 0,
      latestCodes: revLatestCodes,
      targetFrom: "",
      cursor: "",
      note: "證交所 t187ap05_L（最新一月）＋公開資訊觀測站彙總表近三年歷史回補，存本站不重抓",
    },
    bars: {
      label: "上市日線（OHLCV）",
      ...bars,
      targetFrom: TWSE_HISTORY_TARGET_FROM,
      cursor: marketState?.cursor ?? "",
      note: "證交所 STOCK_DAY（觀察名單優先）＋ MI_INDEX（全市場）",
    },
    watchlistBarsNote:
      watchState?.note ??
      "觀察名單日線回補尚未開始；背景排程啟動後先補觀察名單，再補全市場。",
    targetFrom: TWSE_HISTORY_TARGET_FROM,
  };
}

async function setBackfillState(
  ctx: Ctx,
  key: string,
  cursor: string,
  note: string,
): Promise<void> {
  const db = ctx.db<typeof schema>();
  await db
    .insert(schema.twseBackfillState)
    .values({
      key,
      cursor,
      targetFrom: TWSE_HISTORY_TARGET_FROM,
      note,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: schema.twseBackfillState.key,
      set: { cursor, note, updatedAt: new Date() },
    });
}

function parseBwibbuDay(
  payload: { stat?: string; data?: string[][] },
  iso: string,
): ValuationInsert[] {
  if (payload.stat !== "OK" || !payload.data) return [];
  const out: ValuationInsert[] = [];
  for (const r of payload.data) {
    const code = (r[0] ?? "").trim();
    if (!code) continue;
    out.push({
      date: iso,
      code,
      name: (r[1] ?? "").trim(),
      close: parseNum(r[2]),
      dividendYield: parseNum(r[3]),
      pe: parseNum(r[5]),
      pb: parseNum(r[6]),
    });
  }
  return out;
}

const MOPS_REVENUE_URL = (market: FundMarket, rocYear: number, month: number) =>
  `https://mopsov.twse.com.tw/nas/t21/${market === "listed" ? "sii" : "otc"}/t21sc03_${rocYear}_${month}_0.html`;
const MOPS_INCOME_URL = "https://mopsov.twse.com.tw/mops/web/ajax_t163sb04";

async function fetchMopsText(
  url: string,
  opts: { encoding: "big5" | "utf-8"; form?: Record<string, string> },
): Promise<string> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60000);
  try {
    const res = await fetch(url, {
      method: opts.form ? "POST" : "GET",
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
        ...(opts.form
          ? { "Content-Type": "application/x-www-form-urlencoded" }
          : {}),
      },
      body: opts.form ? new URLSearchParams(opts.form).toString() : undefined,
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
    const buf = await res.arrayBuffer();
    return new TextDecoder(opts.encoding).decode(buf);
  } catch (err) {
    throw new Error(describeFetchError(err));
  } finally {
    clearTimeout(timer);
  }
}

/** Extract table rows as plain-text cell arrays from a MOPS HTML
 *  page. Cells keep their published text (commas, "--", "-");
 *  numeric conversion is parseNum's job at insert-build time. */
function mopsTableRows(html: string): string[][] {
  const rows: string[][] = [];
  const rowRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowRe.exec(html)) !== null) {
    const cells: string[] = [];
    const cellRe = /<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi;
    let cellMatch: RegExpExecArray | null;
    const rowHtml = rowMatch[1] ?? "";
    while ((cellMatch = cellRe.exec(rowHtml)) !== null) {
      const text = (cellMatch[1] ?? "")
        .replace(/<[^>]*>/g, " ")
        .replace(/&nbsp;/gi, " ")
        .replace(/&amp;/gi, "&")
        .replace(/&lt;/gi, "<")
        .replace(/&gt;/gi, ">")
        .replace(/\s+/g, " ")
        .trim();
      cells.push(text);
    }
    if (cells.length > 0) rows.push(cells);
  }
  return rows;
}

const FUND_CODE_RE = /^[0-9]{4}[A-Z]?$/;

/** Parse one MOPS monthly-revenue summary page （本國公司）. The page
 *  groups companies under 產業別 section rows; columns are 公司代號／
 *  公司名稱／當月營收／上月營收／去年當月營收／上月比較增減(%)／
 *  去年同月增減(%)／當月累計營收／去年累計營收／前期比較增減(%)／
 *  備註， amounts in NT$ thousand. The title must name the requested
 *  ROC year/month or the page is rejected whole — a wrong-period
 *  page must never be stamped with the requested month. */
function parseMopsRevenuePage(
  html: string,
  period: FundPeriod,
): RevenueInsert[] {
  const rocYear = period.year - 1911;
  if (!html.includes(`${rocYear}年${period.month}月份`)) {
    throw new Error(
      `MOPS 月營收頁標題不符（預期 ${rocYear}年${period.month}月份），整頁捨棄`,
    );
  }
  const yearMonth = period.label;
  const inserts: RevenueInsert[] = [];
  let industry = "";
  for (const cells of mopsTableRows(html)) {
    const first = cells[0] ?? "";
    if (first.startsWith("產業別：")) {
      industry = first.slice("產業別：".length).trim();
      continue;
    }
    if (!FUND_CODE_RE.test(first) || cells.length < 10) continue;
    inserts.push({
      yearMonth,
      code: first,
      market: period.market,
      name: cells[1] ?? "",
      industry,
      revenueThousand: parseNum(cells[2]),
      momPct: parseNum(cells[5]),
      yoyPct: parseNum(cells[6]),
      cumRevenueThousand: parseNum(cells[7]),
      cumYoyPct: parseNum(cells[9]),
      // The nas page's 出表日期 is its regeneration date, not the
      // period's original publication date — leave blank rather
      // than stamp a misleading date. OpenAPI rows keep theirs.
      reportDate: "",
    });
  }
  return inserts;
}

/** Industry variant from an income-table header signature, matched
 *  against the OpenAPI variant field sets (verified 2026-12-24):
 *  ci carries 營業毛利（毛損）淨額； fh carries 保險負債準備淨變動；
 *  basi 利息以外淨損益； bd 收益／支出及費用； ins 營業收入 without
 *  毛利； mim 收入／支出. Unknown headers return null and their
 *  rows are skipped, never guessed into a variant. */
function incomeVariantOfHeader(header: string[]): IncomeVariant | null {
  // Header cells carry line breaks (公司\n代號） that text extraction
  // turns into spaces — compare whitespace-free.
  const flat = header.map((h) => h.replace(/\s/g, ""));
  const has = (name: string) => flat.includes(name);
  if (has("營業毛利（毛損）淨額")) return "ci";
  // fh header changed in 2026 (IFRS 17): 保險負債準備淨變動 became
  // 保險其他營業成本 — match either, or the 利息以外淨收益+淨收益 pair
  // no other variant carries.
  if (
    has("保險負債準備淨變動") ||
    has("保險其他營業成本") ||
    (has("利息以外淨收益") && has("淨收益"))
  )
    return "fh";
  if (has("利息以外淨損益")) return "basi";
  if (has("收益") && has("支出及費用")) return "bd";
  // ins header also changed in 2026: 營業收入/營業成本 became
  // 保險服務結果/財務結果 (and its EPS column dropped the （元）).
  if ((has("營業收入") && has("營業成本")) || has("保險服務結果"))
    return "ins";
  if (has("收入") && has("支出")) return "mim";
  return null;
}

/** Parse one MOPS 綜合損益表 summary page (ajax_t163sb04): all six
 *  industry variants as header blocks on one page. Only the fields
 *  the store keeps are read — 營業收入 (ci/ins), 營業毛利（毛損）淨額
 *  (ci), 基本每股盈餘（元） (every variant) — cumulative YTD, NT$
 *  thousand, exactly the OpenAPI semantics. The title must name
 *  the requested market and quarter. */
function parseMopsIncomePage(
  html: string,
  period: FundPeriod,
): IncomeInsert[] {
  const quarterWord = ["第一季", "第二季", "第三季", "第四季"][
    period.quarter - 1
  ];
  const marketWord = period.market === "listed" ? "上市公司" : "上櫃公司";
  if (!html.includes(marketWord) || !quarterWord || !html.includes(quarterWord)) {
    throw new Error(
      `MOPS 綜合損益表頁標題不符（預期 ${marketWord}${quarterWord}），整頁捨棄`,
    );
  }
  const inserts: IncomeInsert[] = [];
  let header: string[] | null = null;
  let variant: IncomeVariant | null = null;
  for (const cells of mopsTableRows(html)) {
    const first = cells[0] ?? "";
    if (first.replace(/\s/g, "") === "公司代號") {
      header = cells.map((c) => c.replace(/\s/g, ""));
      variant = incomeVariantOfHeader(header);
      continue;
    }
    if (!header || !variant || !FUND_CODE_RE.test(first)) continue;
    if (cells.length < header.length) continue;
    const col = (name: string): number | null => {
      const idx = header?.indexOf(name) ?? -1;
      return idx >= 0 ? parseNum(cells[idx]) : null;
    };
    inserts.push({
      year: period.year,
      quarter: period.quarter,
      code: first,
      name: cells[1] ?? "",
      market: period.market,
      industryType: variant,
      revenueThousand: col("營業收入"),
      grossProfitThousand: col("營業毛利（毛損）淨額"),
      epsCum: col("基本每股盈餘（元）") ?? col("基本每股盈餘"),
      reportDate: "",
    });
  }
  return inserts;
}

async function fundMarkerPut(
  ctx: Ctx,
  key: string,
  dataset: string,
  payload: unknown,
  source: string,
  dataDate: string,
  ttlMs: number | null,
): Promise<void> {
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
}

/** One throttled MOPS history-backfill step: fetch at most
 *  maxPeriods missing period pages (newest first, income before
 *  revenue so single-quarter EPS derives as early as possible;
 *  3 concurrent fetches, serialized writes), insert-missing only,
 *  mark each validated
 *  period done forever. Failures stop nothing else: the period gets
 *  a 12h attempt marker and the step moves on; the cron retries.
 *  Also syncs the latest OpenAPI snapshots first when forceSync, so
 *  a manual full run lands history and latest in one call. */
export async function backfillFundamentalsHistoryStep(
  ctx: Ctx,
  opts: { maxPeriods: number; force?: boolean },
): Promise<{
  ok: boolean;
  message: string;
  fetchedPeriods: string[];
  insertedRows: number;
  failures: string[];
  progress: FundBackfillProgress;
}> {
  const db = ctx.db<typeof schema>();
  const { missingPeriods } = await fundBackfillProgress(ctx);
  // Newest first within each kind; income before revenue.
  const ordered = [...missingPeriods].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "income" ? -1 : 1;
    return b.label.localeCompare(a.label) || a.market.localeCompare(b.market);
  });

  // Attempt markers (12h) keep the 15-minute cron from retrying a
  // failing / not-yet-published period every run. A manual force
  // run ignores them; done markers are never ignored.
  let attemptKeys = new Set<string>();
  if (!opts.force && ordered.length > 0) {
    const rows = await db
      .select({
        key: schema.downloadCache.key,
        expiresAt: schema.downloadCache.expiresAt,
      })
      .from(schema.downloadCache)
      .where(
        inArray(
          schema.downloadCache.key,
          ordered.map((p) => `${p.key}:attempt`),
        ),
      );
    const now = Date.now();
    attemptKeys = new Set(
      rows
        .filter((r) => r.expiresAt != null && r.expiresAt.getTime() > now)
        .map((r) => r.key),
    );
  }

  const fetchedPeriods: string[] = [];
  const failures: string[] = [];
  let insertedRows = 0;
  const queue = ordered
    .filter((period) => !attemptKeys.has(`${period.key}:attempt`))
    .slice(0, Math.max(0, opts.maxPeriods));
  const attempts = queue.length;

  // Fetch+parse up to 3 period pages concurrently (a full ~96-period
  // window must fit one action run), but serialize the DB writes
  // through one chain so SQLite never sees concurrent writers.
  // Each worker pauses ~500ms between its own requests.
  let insertChain: Promise<void> = Promise.resolve();
  const enqueueWrite = (write: () => Promise<void>): Promise<void> => {
    const run = insertChain.then(write, write);
    insertChain = run.catch(() => undefined);
    return run;
  };

  const processPeriod = async (period: FundPeriod): Promise<void> => {
    const periodName = `${period.market === "listed" ? "上市" : "上櫃"}${period.kind === "revenue" ? "月營收" : "綜合損益表"} ${period.label}`;
    try {
      let parsedCount = 0;
      let write: () => Promise<number>;
      if (period.kind === "revenue") {
        const html = await fetchMopsText(
          MOPS_REVENUE_URL(period.market, period.year - 1911, period.month),
          { encoding: "big5" },
        );
        const inserts = parseMopsRevenuePage(html, period);
        parsedCount = inserts.length;
        if (parsedCount < fundPeriodThreshold(period) * 0.6) {
          throw new Error(`解析僅 ${parsedCount} 家，疑似不完整頁面，未入庫`);
        }
        write = () => insertChunked(ctx, schema.twseRevenueMonthly, inserts);
      } else {
        const html = await fetchMopsText(MOPS_INCOME_URL, {
          encoding: "utf-8",
          form: {
            encodeURIComponent: "1",
            step: "1",
            firstin: "1",
            off: "1",
            isQuery: "Y",
            TYPEK: period.market === "listed" ? "sii" : "otc",
            year: String(period.year - 1911),
            season: String(period.quarter).padStart(2, "0"),
          },
        });
        const inserts = parseMopsIncomePage(html, period);
        parsedCount = inserts.length;
        if (parsedCount < fundPeriodThreshold(period) * 0.6) {
          throw new Error(`解析僅 ${parsedCount} 家，疑似不完整頁面，未入庫`);
        }
        write = () => insertChunked(ctx, schema.fundIncomeQuarterly, inserts);
      }
      await enqueueWrite(async () => {
        const inserted = await write();
        insertedRows += inserted;
        fetchedPeriods.push(periodName);
        await fundMarkerPut(
          ctx,
          period.key,
          period.kind === "revenue"
            ? "mops_revenue_monthly"
            : "mops_income_quarterly",
          { parsed: parsedCount, inserted },
          period.kind === "revenue"
            ? "公開資訊觀測站每月營業收入彙總表 t21sc03"
            : "公開資訊觀測站綜合損益表彙總表 t163sb04",
          period.label,
          null,
        );
      });
    } catch (err) {
      failures.push(
        `${periodName}（${err instanceof Error ? err.message : String(err)}）`,
      );
      await enqueueWrite(() =>
        fundMarkerPut(
          ctx,
          `${period.key}:attempt`,
          "mops_fundamentals_attempt",
          { error: err instanceof Error ? err.message : String(err) },
          "公開資訊觀測站彙總表",
          period.label,
          12 * 60 * 60 * 1000,
        ).catch(() => undefined),
      );
    }
  };

  let queueIdx = 0;
  const worker = async (): Promise<void> => {
    while (queueIdx < queue.length) {
      const period = queue[queueIdx];
      queueIdx += 1;
      if (!period) continue;
      await processPeriod(period);
      if (queueIdx < queue.length) await twseSleep(500);
    }
  };
  await Promise.all([worker(), worker(), worker()]);

  const { progress } = await fundBackfillProgress(ctx);
  await setBackfillState(
    ctx,
    "fundamentals",
    progress.complete ? "done" : `${progress.missing.length}`,
    progress.note,
  ).catch(() => undefined);
  return {
    ok: failures.length === 0,
    message:
      fetchedPeriods.length > 0
        ? `MOPS 基本面歷史回補：抓 ${fetchedPeriods.length} 期（新增 ${insertedRows} 列）${failures.length > 0 ? `，失敗 ${failures.length} 期下次續補` : ""}。${progress.note}`
        : progress.complete
          ? progress.note
          : attempts === 0 && opts.maxPeriods === 0
            ? progress.note
            : `MOPS 基本面歷史回補本次未抓新期${failures.length > 0 ? `（失敗：${failures.join("、")}）` : "（待補期別在 12 小時重試間隔內）"}。${progress.note}`,
    fetchedPeriods,
    insertedRows,
    failures,
    progress,
  };
}

// --- Background backfill -----------------------------------------------------

/** One throttled backfill step. Watchlist STOCK_DAY months first
 *  (priority per user instruction), then whole-market dates
 *  (BWIBBU_d + MI_MARGN + MI_INDEX for the same session). Stored
 *  sessions are skipped without a request; holidays (empty
 *  reports) advance the cursor; network failures stop the step
 *  without advancing, so the date is retried next run. */
export async function backfillTwseHistoryStep(
  ctx: Ctx,
  opts: { maxWatchlistMonths: number; maxMarketDates: number; forceSync: boolean },
): Promise<{
  ok: boolean;
  message: string;
  syncNotes: string[];
  watchlistFetched: number;
  watchlistInserted: number;
  marketDatesDone: string[];
  marketInserted: number;
  progress: TwseProgress;
}> {
  const db = ctx.db<typeof schema>();
  const sync = await syncLatestTwse(ctx, opts.forceSync);
  // 基本面三圖 store （上櫃月營收＋上市/上櫃綜合損益表） accumulates
  // on the same background cadence; its notes join the sync notes.
  const fundSync = await syncFundamentals(ctx, opts.forceSync);
  sync.notes.push(...fundSync.notes);
  // 近三年基本面歷史 (2026-12-24): a few MOPS summary-table periods
  // per run on the same cadence — done periods are never refetched,
  // so once the window is complete this is two count queries and no
  // requests, until the window rolls and a new month/quarter opens.
  const fundBackfill = await backfillFundamentalsHistoryStep(ctx, {
    maxPeriods: 4,
  }).catch((err: unknown) => ({
    ok: false,
    message: `MOPS 基本面歷史回補失敗，下次排程續補（${err instanceof Error ? err.message : String(err)}）`,
    fetchedPeriods: [] as string[],
    insertedRows: 0,
    failures: [] as string[],
    progress: null,
  }));
  if (fundBackfill.fetchedPeriods.length > 0 || !fundBackfill.ok) {
    sync.notes.push(fundBackfill.message);
  }
  const notes: string[] = [];
  let watchlistFetched = 0;
  let watchlistInserted = 0;
  const marketDatesDone: string[] = [];
  let marketInserted = 0;

  // Phase A: watchlist STOCK_DAY months, newest month first.
  const listedWatchlist = WATCHLIST_STOCKS.filter(
    (s) => !OTC_SYMBOLS.has(s.symbol),
  ).map((s) => s.symbol);
  const today = taipeiNowParts().today;
  const months: string[] = [];
  {
    const d = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
    while (d.toISOString().slice(0, 10) >= TWSE_HISTORY_TARGET_FROM) {
      months.push(d.toISOString().slice(0, 7).replace("-", ""));
      d.setUTCMonth(d.getUTCMonth() - 1);
    }
  }
  const pairs: Array<{ month: string; code: string }> = [];
  for (const month of months) {
    for (const code of listedWatchlist) pairs.push({ month, code });
  }
  const watchStateRows = await db
    .select()
    .from(schema.twseBackfillState)
    .where(eq(schema.twseBackfillState.key, "bars_watchlist"))
    .limit(1);
  let pairIdx = Number.parseInt(watchStateRows[0]?.cursor ?? "0", 10);
  if (!Number.isFinite(pairIdx) || pairIdx < 0) pairIdx = 0;
  if (pairIdx < pairs.length && opts.maxWatchlistMonths > 0) {
    // Which (code, month) already hold a complete month of bars
    // (>= STOCK_DAY_MONTH_MIN_SESSIONS sessions, or marked
    // confirmed-short) — those are never refetched, so a reset
    // sweep also skips genuinely short months instead of
    // refetching them once per sweep.
    const monthStats = await loadStockDayMonthStats(ctx, listedWatchlist);
    let fetchedThisRun = 0;
    while (pairIdx < pairs.length && fetchedThisRun < opts.maxWatchlistMonths) {
      const pair = pairs[pairIdx];
      pairIdx += 1;
      if (!pair) continue;
      if (
        await monthIsComplete(ctx, pair.code, pair.month, {
          stats: monthStats,
        })
      ) {
        continue; // already stored — no request
      }
      // Sequential cursor pacing unchanged (no semaphore, 1200ms
      // between months); fetchStockDayMonth adds the one retry
      // (400ms apart) the other two paths always had, so a single
      // network jitter no longer pauses the whole sweep. A non-OK
      // stat still counts as fetched and the cursor moves past
      // the pair, exactly as before; only a thrown failure on
      // both attempts pauses without losing the place.
      const result = await fetchStockDayMonth(pair.code, pair.month, {
        ctx,
        retries: 1,
        timeoutMs: 20000,
        useSlot: false,
        store: "full",
      });
      if (result.errorKind === "thrown") {
        pairIdx -= 1;
        notes.push(
          `觀察名單日線回補暫停於 ${pair.code} ${pair.month}（${result.errorMessage ?? ""}），下次排程續補`,
        );
        break;
      }
      fetchedThisRun += 1;
      watchlistFetched += 1;
      watchlistInserted += result.inserted;
      await twseSleep(1200);
    }
    const done = pairIdx >= pairs.length;
    const nextPair = pairs[Math.min(pairIdx, pairs.length - 1)];
    await setBackfillState(
      ctx,
      "bars_watchlist",
      String(pairIdx),
      done
        ? `觀察名單 ${listedWatchlist.length} 檔上市日線已回補至 ${TWSE_HISTORY_TARGET_FROM}（STOCK_DAY 逐月）；上櫃 ${OTC_SYMBOLS.size} 檔無證交所日線來源，未納入。`
        : `觀察名單日線回補中：已處理 ${pairIdx}/${pairs.length} 個股-月份，下一個 ${nextPair?.code ?? ""} ${nextPair?.month ?? ""}，目標回補至 ${TWSE_HISTORY_TARGET_FROM}。`,
    );
  }

  // Phase B: whole-market dates walking backwards.
  const marketStateRows = await db
    .select()
    .from(schema.twseBackfillState)
    .where(eq(schema.twseBackfillState.key, "market"))
    .limit(1);
  let cursor = marketStateRows[0]?.cursor ?? "";
  if (!cursor) {
    const startBase = sync.valuationDate ?? prevWeekdayIso(today);
    cursor =
      isoWeekday(startBase) === 0 || isoWeekday(startBase) === 6
        ? prevWeekdayIso(startBase)
        : startBase;
  }
  if (cursor !== "done" && opts.maxMarketDates > 0) {
    const [valDates, marDates, barDates] = await Promise.all([
      db
        .select({ date: schema.twseValuationDaily.date })
        .from(schema.twseValuationDaily)
        .groupBy(schema.twseValuationDaily.date),
      db
        .select({ date: schema.twseMarginDaily.date })
        .from(schema.twseMarginDaily)
        .groupBy(schema.twseMarginDaily.date),
      db
        .select({ date: schema.twseDailyBars.date })
        .from(schema.twseDailyBars)
        .groupBy(schema.twseDailyBars.date),
    ]);
    const hasVal = new Set(valDates.map((r) => r.date));
    const hasMar = new Set(marDates.map((r) => r.date));
    const hasBar = new Set(barDates.map((r) => r.date));
    // A bars date stored only for the watchlist (phase A) is not a
    // whole-market date; require a broad code count to skip.
    const barCounts = await db
      .select({
        date: schema.twseDailyBars.date,
        n: sql<number>`count(*)`,
      })
      .from(schema.twseDailyBars)
      .groupBy(schema.twseDailyBars.date);
    const broadBarDates = new Set(
      barCounts.filter((r) => r.n >= 500).map((r) => r.date),
    );
    let doneThisRun = 0;
    while (doneThisRun < opts.maxMarketDates && cursor >= TWSE_HISTORY_TARGET_FROM) {
      const iso = cursor;
      const yyyymmdd = iso.replaceAll("-", "");
      try {
        if (!hasVal.has(iso)) {
          const payload = (await fetchJson(
            TWSE_BWIBBU_DAY_URL(yyyymmdd),
            30000,
          )) as Parameters<typeof parseBwibbuDay>[0];
          marketInserted += await insertChunked(
            ctx,
            schema.twseValuationDaily,
            parseBwibbuDay(payload, iso),
          );
          await twseSleep(1200);
        }
        if (!hasMar.has(iso)) {
          const payload = (await fetchJson(
            TWSE_MI_MARGN_DAY_URL(yyyymmdd),
            30000,
          )) as Parameters<typeof parseMarginDay>[0];
          marketInserted += await insertChunked(
            ctx,
            schema.twseMarginDaily,
            parseMarginDay(payload, iso),
          );
          await twseSleep(1200);
        }
        if (!broadBarDates.has(iso)) {
          const payload = (await fetchJson(
            MI_INDEX_DAY_URL(yyyymmdd),
            30000,
          )) as Parameters<typeof parseMiIndexDay>[0];
          marketInserted += await insertChunked(
            ctx,
            schema.twseDailyBars,
            parseMiIndexDay(payload, iso),
          );
          await twseSleep(1200);
        }
      } catch (err) {
        notes.push(
          `全市場歷史回補暫停於 ${iso}（${err instanceof Error ? err.message : String(err)}），下次排程續補`,
        );
        break;
      }
      marketDatesDone.push(iso);
      doneThisRun += 1;
      cursor = prevWeekdayIso(iso);
    }
    const finished = cursor < TWSE_HISTORY_TARGET_FROM;
    await setBackfillState(
      ctx,
      "market",
      finished ? "done" : cursor,
      finished
        ? `全市場估值／融資融券／日線已回補至 ${TWSE_HISTORY_TARGET_FROM}。`
        : `全市場歷史回補中：下一個待補交易日 ${cursor}，目標回補至 ${TWSE_HISTORY_TARGET_FROM}（已存交易日不重抓）。`,
    );
    void hasBar;
  }

  const progress = await loadTwseProgress(ctx);
  return {
    ok: true,
    message:
      notes.join("；") ||
      `回補完成一步：觀察名單日線抓 ${watchlistFetched} 個股-月份（新增 ${watchlistInserted} 列），全市場日期 ${marketDatesDone.length} 天（新增 ${marketInserted} 列）。`,
    syncNotes: sync.notes,
    watchlistFetched,
    watchlistInserted,
    marketDatesDone,
    marketInserted,
    progress,
  };
}

// --- Boards + focus extras ---------------------------------------------------

const twseValuationRowOut = z.object({
  code: z.string(),
  name: z.string(),
  close: z.number().nullable(),
  pe: z.number().nullable(),
  dividendYield: z.number().nullable(),
  pb: z.number().nullable(),
});

const twseMarginRowOut = z.object({
  code: z.string(),
  name: z.string(),
  marginBalance: z.number().nullable(),
  marginDelta: z.number().nullable(),
  shortBalance: z.number().nullable(),
  shortDelta: z.number().nullable(),
  shortMarginRatioPct: z.number().nullable(),
});

const twseRevenueRowOut = z.object({
  code: z.string(),
  name: z.string(),
  industry: z.string(),
  revenueYi: z.number().nullable(),
  momPct: z.number().nullable(),
  yoyPct: z.number().nullable(),
  cumRevenueYi: z.number().nullable(),
  cumYoyPct: z.number().nullable(),
});

export const twseBoardsResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  syncNotes: z.array(z.string()),
  valuationDate: z.string().nullable(),
  valuationUniverse: z.number(),
  lowPe: z.array(twseValuationRowOut),
  highYield: z.array(twseValuationRowOut),
  marginDate: z.string().nullable(),
  marginUniverse: z.number(),
  marginUp: z.array(twseMarginRowOut),
  marginDown: z.array(twseMarginRowOut),
  revenueYearMonth: z.string().nullable(),
  revenueReportDate: z.string().nullable(),
  revenueUniverse: z.number(),
  revenueTop: z.array(twseRevenueRowOut),
  progress: twseProgressOut,
});

export type TwseBoards = z.infer<typeof twseBoardsResponse>;

export async function loadTwseBoards(ctx: Ctx): Promise<TwseBoards> {
  const db = ctx.db<typeof schema>();
  const sync = await syncLatestTwse(ctx);

  const valAgg = await db
    .select({ latest: sql<string | null>`max(${schema.twseValuationDaily.date})` })
    .from(schema.twseValuationDaily);
  const valuationDate = valAgg[0]?.latest ?? null;
  const valRows = valuationDate
    ? await db
        .select()
        .from(schema.twseValuationDaily)
        .where(eq(schema.twseValuationDaily.date, valuationDate))
    : [];
  const toValOut = (r: (typeof valRows)[number]) => ({
    code: r.code,
    name: r.name,
    close: r.close,
    pe: r.pe,
    dividendYield: r.dividendYield,
    pb: r.pb,
  });
  const lowPe = valRows
    .filter((r) => r.pe != null && r.pe > 0)
    .sort((a, b) => (a.pe ?? 0) - (b.pe ?? 0))
    .slice(0, 10)
    .map(toValOut);
  const highYield = valRows
    .filter((r) => r.dividendYield != null && r.dividendYield > 0)
    .sort((a, b) => (b.dividendYield ?? 0) - (a.dividendYield ?? 0))
    .slice(0, 10)
    .map(toValOut);

  const marAgg = await db
    .select({ latest: sql<string | null>`max(${schema.twseMarginDaily.date})` })
    .from(schema.twseMarginDaily);
  const marginDate = marAgg[0]?.latest ?? null;
  const marRows = marginDate
    ? await db
        .select()
        .from(schema.twseMarginDaily)
        .where(eq(schema.twseMarginDaily.date, marginDate))
    : [];
  const toMarOut = (r: (typeof marRows)[number]) => ({
    code: r.code,
    name: r.name,
    marginBalance: r.marginBalance,
    marginDelta:
      r.marginBalance != null && r.marginPrevBalance != null
        ? r.marginBalance - r.marginPrevBalance
        : null,
    shortBalance: r.shortBalance,
    shortDelta:
      r.shortBalance != null && r.shortPrevBalance != null
        ? r.shortBalance - r.shortPrevBalance
        : null,
    shortMarginRatioPct:
      r.shortBalance != null && r.marginBalance != null && r.marginBalance > 0
        ? Math.round((r.shortBalance / r.marginBalance) * 10000) / 100
        : null,
  });
  const marOut = marRows.map(toMarOut);
  const marginUp = marOut
    .filter((r) => (r.marginDelta ?? 0) > 0)
    .sort((a, b) => (b.marginDelta ?? 0) - (a.marginDelta ?? 0))
    .slice(0, 10);
  const marginDown = marOut
    .filter((r) => (r.marginDelta ?? 0) < 0)
    .sort((a, b) => (a.marginDelta ?? 0) - (b.marginDelta ?? 0))
    .slice(0, 10);

  const revAgg = await db
    .select({
      latest: sql<string | null>`max(${schema.twseRevenueMonthly.yearMonth})`,
    })
    .from(schema.twseRevenueMonthly)
    // 月營收年增排行 is the listed board; OTC revenue rows share
    // the table for the 基本面三圖 and must not enter this ranking.
    .where(eq(schema.twseRevenueMonthly.market, "listed"));
  const revenueYearMonth = revAgg[0]?.latest ?? null;
  const revRows = revenueYearMonth
    ? await db
        .select()
        .from(schema.twseRevenueMonthly)
        .where(
          and(
            eq(schema.twseRevenueMonthly.yearMonth, revenueYearMonth),
            eq(schema.twseRevenueMonthly.market, "listed"),
          ),
        )
    : [];
  const revenueTop = revRows
    .filter((r) => r.yoyPct != null)
    .sort((a, b) => (b.yoyPct ?? 0) - (a.yoyPct ?? 0))
    .slice(0, 10)
    .map((r) => ({
      code: r.code,
      name: r.name,
      industry: r.industry,
      revenueYi:
        r.revenueThousand != null
          ? Math.round((r.revenueThousand / 100000) * 100) / 100
          : null,
      momPct: r.momPct != null ? Math.round(r.momPct * 100) / 100 : null,
      yoyPct: r.yoyPct != null ? Math.round(r.yoyPct * 100) / 100 : null,
      cumRevenueYi:
        r.cumRevenueThousand != null
          ? Math.round((r.cumRevenueThousand / 100000) * 100) / 100
          : null,
      cumYoyPct:
        r.cumYoyPct != null ? Math.round(r.cumYoyPct * 100) / 100 : null,
    }));

  const progress = await loadTwseProgress(ctx);
  const ok = valuationDate != null || marginDate != null || revenueYearMonth != null;
  return {
    ok,
    message: ok
      ? "證交所估值／融資融券／月營收排行已載入（讀本站資料庫，最新快照自動同步）"
      : "證交所資料尚未同步進資料庫，且目前連不上證交所；請稍後重新載入，背景排程也會自動補上。",
    syncNotes: sync.notes,
    valuationDate,
    valuationUniverse: valRows.length,
    lowPe,
    highYield,
    marginDate,
    marginUniverse: marRows.length,
    marginUp,
    marginDown,
    revenueYearMonth,
    revenueReportDate: revRows[0]?.reportDate || null,
    revenueUniverse: revRows.length,
    revenueTop,
    progress,
  };
}

// ---------------------------------------------------------------------------
// 選股篩選流程 (added 2026-12-13, 排行頁事實榜旁）: four fact screens
// over the SAME stores the 事實榜 reads — 價值 (BWIBBU low PE + high
// yield), 成長 (t187ap05_L revenue YoY + cumulative EPS positive),
// 品質 (cumulative gross margin + derived ROE stability), 主題掃描
// (sector rotation category + three-party money flow). Each screen
// states its entry thresholds and exclusions on the card; the loader
// returns the qualifying total plus the top candidates with their
// key numbers, source and data date. Candidate lists only — no
// buy/sell advice, no buy points, no target prices, no forecasts.
//
// Honest-data notes baked into the thresholds:
// - EPS 年增 compares cumulative EPS with the same quarter last
//   year, both stored (history backfilled from MOPS summary
//   tables, 2026-12-24); the 成長 screen still gates on cumulative
//   EPS > 0 and shows the YoY as a metric, never presenting the
//   cumulative level itself as growth.
// - There is no balance-sheet ROE source on this site, so 品質 uses
//   推估 ROE = 股價淨值比 ÷ 本益比 (PB/PE = EPS ÷ 每股淨值， same
//   BWIBBU date) and checks it at three stored valuation dates
//   (latest / ~60 / ~120 sessions back) for the 穩定 leg. Labeled
//   推估 everywhere it appears.
// - 毛利率 is the cumulative year-to-date figure （營業毛利淨額 ÷
//   營業收入， ci variant only) because single-quarter derivation
//   needs the previous quarter stored; labeled 累計毛利率.
// ---------------------------------------------------------------------------

const screenCandidateOut = z.object({
  code: z.string(),
  name: z.string(),
  market: z.enum(["listed", "otc"]),
  // Key numbers as labeled display strings, formatted with the same
  // decimals the 事實榜 uses for the same fields.
  metrics: z.array(z.object({ label: z.string(), value: z.string() })),
  inWatchlist: z.boolean(),
  added: z.boolean(),
});

const screenSectionOut = z.object({
  key: z.enum(["value", "growth", "quality", "theme"]),
  total: z.number(),
  universe: z.number(),
  universeNote: z.string(),
  sourceNote: z.string(),
  dataDate: z.string().nullable(),
  candidates: z.array(screenCandidateOut),
  emptyNote: z.string(),
});

export const stockScreensResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  syncNotes: z.array(z.string()),
  // The value-screen thresholds actually applied (after range
  // validation / default fallback), so the card can state them.
  valueThresholds: z.object({
    maxPE: z.number(),
    minYield: z.number(),
    maxPB: z.number(),
  }),
  sections: z.array(screenSectionOut),
  additions: z.array(
    z.object({
      code: z.string(),
      name: z.string(),
      market: z.string(),
      sourceScreen: z.string(),
      addedDate: z.string(),
    }),
  ),
});

export type StockScreens = z.infer<typeof stockScreensResponse>;

const SCREEN_TOP_N = 10;

// Value-screen thresholds, user-adjustable from the card. Defaults
// are the original fixed screen; out-of-range input falls back to
// the default for that leg instead of erroring.
const VALUE_THRESHOLD_DEFAULTS = { maxPE: 12, minYield: 5, maxPB: 2 };
type ValueThresholds = typeof VALUE_THRESHOLD_DEFAULTS;

function sanitizeValueThresholds(
  input: Partial<ValueThresholds> | undefined,
): ValueThresholds {
  const pick = (
    v: number | undefined,
    fallback: number,
    ok: (n: number) => boolean,
  ) => (v != null && Number.isFinite(v) && ok(v) ? v : fallback);
  return {
    maxPE: pick(input?.maxPE, VALUE_THRESHOLD_DEFAULTS.maxPE, (n) => n > 0 && n <= 100),
    minYield: pick(input?.minYield, VALUE_THRESHOLD_DEFAULTS.minYield, (n) => n >= 0 && n <= 100),
    maxPB: pick(input?.maxPB, VALUE_THRESHOLD_DEFAULTS.maxPB, (n) => n > 0 && n <= 20),
  };
}

export async function loadWatchlistAdditions(ctx: Ctx) {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.watchlistAdditions)
    .orderBy(asc(schema.watchlistAdditions.addedAt));
  return rows.map((r) => ({
    code: r.code,
    name: r.name,
    market: r.market,
    sourceScreen: r.sourceScreen,
    addedDate: tzDateIso(r.addedAt.getTime() / 1000, "Asia/Taipei"),
  }));
}

export async function loadStockScreens(
  ctx: Ctx,
  thresholdInput?: Partial<ValueThresholds>,
): Promise<StockScreens> {
  const valueThresholds = sanitizeValueThresholds(thresholdInput);
  const db = ctx.db<typeof schema>();
  const sync = await syncLatestTwse(ctx);
  const fundSync = await syncFundamentals(ctx);
  const syncNotes = [...sync.notes, ...fundSync.notes];
  const additions = await loadWatchlistAdditions(ctx);
  const addedCodes = new Set(additions.map((a) => a.code));
  const coreCodes = new Set<string>(WATCHLIST_STOCKS.map((s) => s.symbol));
  const flags = (code: string) => ({
    inWatchlist: coreCodes.has(code),
    added: addedCodes.has(code),
  });

  // Latest valuation snapshot (same rows as 低本益比／高殖利率榜）.
  const valAgg = await db
    .select({ latest: sql<string | null>`max(${schema.twseValuationDaily.date})` })
    .from(schema.twseValuationDaily);
  const valuationDate = valAgg[0]?.latest ?? null;
  const valRows = valuationDate
    ? await db
        .select()
        .from(schema.twseValuationDaily)
        .where(eq(schema.twseValuationDaily.date, valuationDate))
    : [];
  const valByCode = new Map(valRows.map((r) => [r.code, r]));

  // Derived-ROE stability samples: latest / ~60 / ~120 stored
  // valuation sessions back (only dates actually stored).
  const valDates = await db
    .select({ date: schema.twseValuationDaily.date })
    .from(schema.twseValuationDaily)
    .groupBy(schema.twseValuationDaily.date)
    .orderBy(desc(schema.twseValuationDaily.date));
  const sampleDates = [0, 60, 120]
    .map((i) => valDates[i]?.date)
    .filter((d): d is string => d != null);
  const roeByCodeDate = new Map<string, number>();
  if (sampleDates.length > 1) {
    const histRows = await db
      .select()
      .from(schema.twseValuationDaily)
      .where(inArray(schema.twseValuationDaily.date, sampleDates));
    for (const r of histRows) {
      if (r.pe != null && r.pe > 0 && r.pb != null) {
        roeByCodeDate.set(`${r.code}:${r.date}`, (r.pb / r.pe) * 100);
      }
    }
  }

  // Latest listed monthly revenue (same rows as 月營收年增榜）.
  const revAgg = await db
    .select({
      latest: sql<string | null>`max(${schema.twseRevenueMonthly.yearMonth})`,
    })
    .from(schema.twseRevenueMonthly)
    .where(eq(schema.twseRevenueMonthly.market, "listed"));
  const revenueYearMonth = revAgg[0]?.latest ?? null;
  const revRows = revenueYearMonth
    ? await db
        .select()
        .from(schema.twseRevenueMonthly)
        .where(
          and(
            eq(schema.twseRevenueMonthly.yearMonth, revenueYearMonth),
            eq(schema.twseRevenueMonthly.market, "listed"),
          ),
        )
    : [];

  // Latest stored income quarter, listed rows (all industry
  // variants for EPS; ci only carries gross profit).
  const incAgg = await db
    .select({
      year: sql<number | null>`max(${schema.fundIncomeQuarterly.year})`,
    })
    .from(schema.fundIncomeQuarterly)
    .where(eq(schema.fundIncomeQuarterly.market, "listed"));
  const incYear = incAgg[0]?.year ?? null;
  let incQuarter: number | null = null;
  if (incYear != null) {
    const qAgg = await db
      .select({
        quarter: sql<number | null>`max(${schema.fundIncomeQuarterly.quarter})`,
      })
      .from(schema.fundIncomeQuarterly)
      .where(
        and(
          eq(schema.fundIncomeQuarterly.market, "listed"),
          eq(schema.fundIncomeQuarterly.year, incYear),
        ),
      );
    incQuarter = qAgg[0]?.quarter ?? null;
  }
  const incRows =
    incYear != null && incQuarter != null
      ? await db
          .select()
          .from(schema.fundIncomeQuarterly)
          .where(
            and(
              eq(schema.fundIncomeQuarterly.market, "listed"),
              eq(schema.fundIncomeQuarterly.year, incYear),
              eq(schema.fundIncomeQuarterly.quarter, incQuarter),
            ),
          )
      : [];
  const incByCode = new Map(incRows.map((r) => [r.code, r]));
  // Same quarter last year, for cumulative-EPS YoY (history
  // backfilled from MOPS; missing rows simply yield no YoY).
  const incPrevYearRows =
    incYear != null && incQuarter != null
      ? await db
          .select()
          .from(schema.fundIncomeQuarterly)
          .where(
            and(
              eq(schema.fundIncomeQuarterly.market, "listed"),
              eq(schema.fundIncomeQuarterly.year, incYear - 1),
              eq(schema.fundIncomeQuarterly.quarter, incQuarter),
            ),
          )
      : [];
  const incPrevYearByCode = new Map(incPrevYearRows.map((r) => [r.code, r]));
  const incLabel =
    incYear != null && incQuarter != null
      ? `${String(incYear).slice(2)}Q${incQuarter}`
      : null;
  const incReportDate = incRows.find((r) => r.reportDate)?.reportDate || null;

  const fmt2 = (v: number) => v.toFixed(2);
  const fmt1 = (v: number) => v.toFixed(1);

  // --- 價值篩選： 0 < 本益比 ≤ maxPE、殖利率 ≥ minYield、
  //     股價淨值比 ≤ maxPB（門檻可由使用者調整，預設 12／5%／2） ---
  const valueAll = valRows
    .filter(
      (r) =>
        r.pe != null &&
        r.pe > 0 &&
        r.pe <= valueThresholds.maxPE &&
        r.dividendYield != null &&
        r.dividendYield >= valueThresholds.minYield &&
        r.pb != null &&
        r.pb <= valueThresholds.maxPB,
    )
    .sort((a, b) => (b.dividendYield ?? 0) - (a.dividendYield ?? 0));
  const valueSection: StockScreens["sections"][number] = {
    key: "value",
    total: valueAll.length,
    universe: valRows.length,
    universeNote: `上市普通股共 ${valRows.length} 檔（ETF 不在 BWIBBU 內，不入篩）`,
    sourceNote: "資料來源：證交所 BWIBBU 個股本益比、殖利率及股價淨值比（與事實榜低本益比／高殖利率同一批數字）",
    dataDate: valuationDate,
    candidates: valueAll.slice(0, SCREEN_TOP_N).map((r) => ({
      code: r.code,
      name: r.name,
      market: "listed" as const,
      metrics: [
        { label: "本益比", value: r.pe != null ? fmt2(r.pe) : "—" },
        {
          label: "殖利率",
          value: r.dividendYield != null ? `${fmt2(r.dividendYield)}%` : "—",
        },
        { label: "股價淨值比", value: r.pb != null ? fmt2(r.pb) : "—" },
      ],
      ...flags(r.code),
    })),
    emptyNote: valuationDate
      ? "目前沒有同時符合三項門檻的上市普通股（這是篩選結果，不是資料缺漏）。"
      : "庫裡尚無估值資料，背景同步中，缺資料。",
  };

  // --- 成長篩選： 月營收年增 ≥ 50%、累計年增 ≥ 30%、當月營收 ≥ 1 億、
  //     最新累計 EPS > 0；累計 EPS 年增（對去年同季）列為指標 ---
  const growthAll = revRows
    .filter((r) => {
      const inc = incByCode.get(r.code);
      return (
        r.yoyPct != null &&
        r.yoyPct >= 50 &&
        r.cumYoyPct != null &&
        r.cumYoyPct >= 30 &&
        r.revenueThousand != null &&
        r.revenueThousand >= 100_000 &&
        inc?.epsCum != null &&
        inc.epsCum > 0
      );
    })
    .sort((a, b) => (b.cumYoyPct ?? 0) - (a.cumYoyPct ?? 0));
  const growthSection: StockScreens["sections"][number] = {
    key: "growth",
    total: growthAll.length,
    universe: revRows.length,
    universeNote: `上市共 ${revRows.length} 檔月營收（每月 10 日前公告）`,
    sourceNote: `資料來源：證交所 t187ap05_L 上市公司月營收（資料年月 ${revenueYearMonth ?? "—"}，與事實榜月營收年增同一批數字）；累計 EPS 為證交所 t187ap06_L 綜合損益表 ${incLabel ?? "最新一季"} 累計值${incReportDate ? `（出表日期 ${incReportDate}）` : ""}，年增對去年同季累計 EPS（公開資訊觀測站彙總表歷史回補，存本站資料庫）`,
    dataDate: revenueYearMonth,
    candidates: growthAll.slice(0, SCREEN_TOP_N).map((r) => {
      const inc = incByCode.get(r.code);
      return {
        code: r.code,
        name: r.name,
        market: "listed" as const,
        metrics: [
          { label: "月營收年增", value: r.yoyPct != null ? `${fmt1(r.yoyPct)}%` : "—" },
          {
            label: "累計年增",
            value: r.cumYoyPct != null ? `${fmt1(r.cumYoyPct)}%` : "—",
          },
          {
            label: "當月營收",
            value:
              r.revenueThousand != null
                ? `${(r.revenueThousand / 100000).toLocaleString("en-US", { maximumFractionDigits: 2 })} 億`
                : "—",
          },
          {
            label: `累計 EPS（${incLabel ?? "最新季"}）`,
            value: inc?.epsCum != null ? `${fmt2(inc.epsCum)} 元` : "—",
          },
          {
            label: "累計 EPS 年增",
            value: (() => {
              const prev = incPrevYearByCode.get(r.code)?.epsCum;
              if (inc?.epsCum == null || prev == null || prev === 0) {
                return "—（去年同季缺資料）";
              }
              const yoy = ((inc.epsCum - prev) / Math.abs(prev)) * 100;
              return `${yoy >= 0 ? "+" : ""}${fmt1(yoy)}%（去年同季 ${fmt2(prev)} 元）`;
            })(),
          },
        ],
        ...flags(r.code),
      };
    }),
    emptyNote: revenueYearMonth
      ? "目前沒有同時符合門檻的上市個股（這是篩選結果，不是資料缺漏）。"
      : "庫裡尚無月營收資料，背景同步中，缺資料。",
  };

  // --- 品質篩選： 累計毛利率 30%～95%、推估 ROE ≥ 15% 且三個取樣日
  //     皆 ≥ 10%、累計 EPS > 0、累計營收 ≥ 1 億（一般業 ci） ---
  const qualityAll = incRows
    .filter((r) => {
      if (r.industryType !== "ci") return false;
      if (r.revenueThousand == null || r.revenueThousand < 100_000) return false;
      if (r.grossProfitThousand == null) return false;
      const gm = (r.grossProfitThousand / r.revenueThousand) * 100;
      if (gm < 30 || gm >= 95) return false;
      if (r.epsCum == null || r.epsCum <= 0) return false;
      const roes = sampleDates
        .map((d) => roeByCodeDate.get(`${r.code}:${d}`))
        .filter((v): v is number => v != null);
      if (roes.length < sampleDates.length) return false;
      const latestRoe = roes[0];
      if (latestRoe == null || latestRoe < 15) return false;
      return roes.every((v) => v >= 10);
    })
    .map((r) => ({
      row: r,
      gm:
        r.revenueThousand != null && r.grossProfitThousand != null
          ? (r.grossProfitThousand / r.revenueThousand) * 100
          : 0,
      roes: sampleDates
        .map((d) => roeByCodeDate.get(`${r.code}:${d}`))
        .filter((v): v is number => v != null),
    }))
    .sort((a, b) => b.gm - a.gm);
  const qualitySection: StockScreens["sections"][number] = {
    key: "quality",
    total: qualityAll.length,
    universe: incRows.filter((r) => r.industryType === "ci").length,
    universeNote: `上市一般業共 ${incRows.filter((r) => r.industryType === "ci").length} 檔（金融業綜合損益表無營業毛利欄位，不入篩）`,
    sourceNote: `資料來源：證交所 t187ap06_L_ci 綜合損益表 ${incLabel ?? "最新一季"} 累計營業毛利與營業收入${incReportDate ? `（出表日期 ${incReportDate}）` : ""}；推估 ROE＝股價淨值比÷本益比（證交所 BWIBBU，取樣日 ${sampleDates.join("、") || "—"}）`,
    dataDate: valuationDate,
    candidates: qualityAll.slice(0, SCREEN_TOP_N).map(({ row: r, gm, roes }) => ({
      code: r.code,
      name: r.name,
      market: "listed" as const,
      metrics: [
        { label: `累計毛利率（${incLabel ?? "最新季"}）`, value: `${fmt1(gm)}%` },
        {
          label: "推估 ROE（最新）",
          value: roes[0] != null ? `${fmt1(roes[0])}%` : "—",
        },
        {
          label: "推估 ROE 三取樣日最低",
          value: roes.length ? `${fmt1(Math.min(...roes))}%` : "—",
        },
        {
          label: `累計 EPS（${incLabel ?? "最新季"}）`,
          value: r.epsCum != null ? `${fmt2(r.epsCum)} 元` : "—",
        },
      ],
      ...flags(r.code),
    })),
    emptyNote:
      incRows.length > 0
        ? "目前沒有同時符合門檻的上市一般業個股（這是篩選結果，不是資料缺漏）。"
        : "庫裡尚無季報資料，背景同步中，缺資料。",
  };

  // --- 主題掃描： 板塊強勢／轉強、非複合指數、近 5 日三大法人淨流入
  //     > 0，依淨流入取前 3 個板塊，候選為各板塊成交金額前 4 名成分股 ---
  const sector = await sectorRotationData(ctx).catch(() => null);
  const themeSectors = (sector?.ok ? sector.sectors : [])
    .filter(
      (s) =>
        !s.composite &&
        (s.category === "strong" || s.category === "turningUp") &&
        s.total5dYi != null &&
        s.total5dYi > 0,
    )
    .sort((a, b) => (b.total5dYi ?? 0) - (a.total5dYi ?? 0));
  const themeSeen = new Set<string>();
  const themeCandidates: StockScreens["sections"][number]["candidates"] = [];
  for (const s of themeSectors.slice(0, 3)) {
    for (const c of s.topConstituents.slice(0, 4)) {
      if (themeSeen.has(c.code)) continue;
      themeSeen.add(c.code);
      themeCandidates.push({
        code: c.code,
        name: c.name.replace(/\*$/, ""),
        market: valByCode.has(c.code) ? ("listed" as const) : ("otc" as const),
        metrics: [
          {
            label: "所屬板塊",
            value: `${s.name}（${s.category === "strong" ? "強勢" : "轉強"}）`,
          },
          {
            label: "板塊近5日法人淨流入",
            value: s.total5dYi != null ? `+${fmt2(s.total5dYi)} 億` : "—",
          },
          {
            label: "板塊相對強弱 RS20",
            value: s.rs20 != null ? `${fmt1(s.rs20)} 個百分點` : "—",
          },
          {
            label: "最新日成交金額",
            value: `${c.valueYi.toLocaleString("en-US", { maximumFractionDigits: 2 })} 億`,
          },
        ],
        ...flags(c.code),
      });
    }
  }
  const themeSection: StockScreens["sections"][number] = {
    key: "theme",
    total: themeSectors.length,
    universe: sector?.ok ? sector.sectors.filter((s) => !s.composite).length : 0,
    universeNote: sector?.ok
      ? `非複合板塊共 ${sector.sectors.filter((s) => !s.composite).length} 個，其中 ${themeSectors.length} 個同時符合強勢／轉強與近 5 日淨流入為正；下表取淨流入前 3 個板塊`
      : "板塊資料暫時無法取得",
    sourceNote:
      "資料來源：板塊頁同一套板塊輪動與資金流向分布（證交所／櫃買中心法人日報買賣超股數 × 收盤價換算億元）；成分股依官方產業分類，候選為各板塊最新日成交金額前 4 名",
    dataDate: sector?.ok ? sector.tradeDate : null,
    candidates: themeCandidates,
    emptyNote: sector?.ok
      ? "目前沒有同時符合強勢／轉強與近 5 日法人淨流入為正的板塊（這是掃描結果，不是資料缺漏）。"
      : "板塊資料暫時無法取得，請稍後重新整理。",
  };

  const ok = valuationDate != null || revenueYearMonth != null || sector?.ok === true;
  return {
    ok,
    message: ok
      ? "選股篩選已依事實榜同一批資料計算"
      : "篩選資料尚未同步進資料庫，且目前連不上資料來源；請稍後重新載入。",
    syncNotes,
    valueThresholds,
    sections: [valueSection, growthSection, qualitySection, themeSection],
    additions,
  };
}
