import {
  type Ctx,
  z,
} from "./runtime";
import * as schema from "./schema";
import {
  NAME_BY_SYMBOL,
  OTC_SYMBOLS,
  cachedDownload,
  fetchJson,
  parseNum,
  rocToIso,
  round2,
  taipeiNowParts,
} from "./shared-market-runtime";
import {
  INCOME_VARIANT_LABEL,
  fundBackfillProgress,
  insertChunked,
  isoAddDays,
  isoWeekday,
  prevWeekdayIso,
  syncFundamentals,
  syncLatestTwse,
  type IncomeVariant,
} from "./shared-etf-history";
import {
  and,
  asc,
  desc,
  eq,
  gte,
  sql,
} from "drizzle-orm";
import {
  INDUSTRY_TO_SECTOR,
  loadCompanyRows,
  type FocusBar,
} from "./shared-focus-market";

export const focusTwseExtrasResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  symbol: z.string(),
  name: z.string(),
  market: z.enum(["listed", "otc"]),
  valuation: z
    .object({
      date: z.string(),
      pe: z.number().nullable(),
      dividendYield: z.number().nullable(),
      pb: z.number().nullable(),
      storedDays: z.number(),
      earliest: z.string().nullable(),
    })
    .nullable(),
  valuationNote: z.string(),
  margin: z
    .object({
      date: z.string(),
      marginBalance: z.number().nullable(),
      marginDelta: z.number().nullable(),
      shortBalance: z.number().nullable(),
      shortDelta: z.number().nullable(),
      shortMarginRatioPct: z.number().nullable(),
      storedDays: z.number(),
      earliest: z.string().nullable(),
    })
    .nullable(),
  marginNote: z.string(),
  revenue: z
    .object({
      yearMonth: z.string(),
      revenueYi: z.number().nullable(),
      momPct: z.number().nullable(),
      yoyPct: z.number().nullable(),
      cumRevenueYi: z.number().nullable(),
      cumYoyPct: z.number().nullable(),
      reportDate: z.string(),
      storedMonths: z.number(),
    })
    .nullable(),
  revenueNote: z.string(),
});

export type FocusTwseExtras = z.infer<typeof focusTwseExtrasResponse>;

export async function loadFocusTwseExtras(
  ctx: Ctx,
  symbol: string,
): Promise<FocusTwseExtras> {
  const db = ctx.db<typeof schema>();
  const name = NAME_BY_SYMBOL.get(symbol) ?? symbol;
  const market: "listed" | "otc" = OTC_SYMBOLS.has(symbol) ? "otc" : "listed";
  await syncLatestTwse(ctx);
  // OTC monthly revenue lives in the fundamentals sync; keep the
  // extras card's revenue line current for 上櫃 names too (and the
  // income-industry lookup below needs the 財報 store populated).
  await syncFundamentals(ctx);

  const [valRows, marRows, revRows] = await Promise.all([
    db
      .select()
      .from(schema.twseValuationDaily)
      .where(eq(schema.twseValuationDaily.code, symbol))
      .orderBy(desc(schema.twseValuationDaily.date))
      .limit(1),
    db
      .select()
      .from(schema.twseMarginDaily)
      .where(eq(schema.twseMarginDaily.code, symbol))
      .orderBy(desc(schema.twseMarginDaily.date))
      .limit(1),
    db
      .select()
      .from(schema.twseRevenueMonthly)
      .where(eq(schema.twseRevenueMonthly.code, symbol))
      .orderBy(desc(schema.twseRevenueMonthly.yearMonth))
      .limit(1),
  ]);
  const [valCount, marCount, revCount] = await Promise.all([
    db
      .select({
        n: sql<number>`count(*)`,
        earliest: sql<string | null>`min(${schema.twseValuationDaily.date})`,
      })
      .from(schema.twseValuationDaily)
      .where(eq(schema.twseValuationDaily.code, symbol)),
    db
      .select({
        n: sql<number>`count(*)`,
        earliest: sql<string | null>`min(${schema.twseMarginDaily.date})`,
      })
      .from(schema.twseMarginDaily)
      .where(eq(schema.twseMarginDaily.code, symbol)),
    db
      .select({ n: sql<number>`count(*)` })
      .from(schema.twseRevenueMonthly)
      .where(eq(schema.twseRevenueMonthly.code, symbol)),
  ]);

  const isEtf = /^00/.test(symbol);
  const val = valRows[0];
  const mar = marRows[0];
  const rev = revRows[0];
  // Financial holding companies / banks DO appear in the monthly-
  // revenue table （金融保險業， verified 2884/2881 in t187ap05_L and
  // the MOPS summary, 2026-12-24) on a net-revenue basis — if the
  // row is missing it is a backfill/listing gap, and the note says
  // the basis instead of claiming exclusion.
  let revenueIndustryNote = "";
  if (!rev && !isEtf) {
    const inc = await db
      .select({ industryType: schema.fundIncomeQuarterly.industryType })
      .from(schema.fundIncomeQuarterly)
      .where(eq(schema.fundIncomeQuarterly.code, symbol))
      .orderBy(
        desc(schema.fundIncomeQuarterly.year),
        desc(schema.fundIncomeQuarterly.quarter),
      )
      .limit(1);
    const t = inc[0]?.industryType;
    if (t === "fh" || t === "basi") {
      revenueIndustryNote = `${INCOME_VARIANT_LABEL[t]}月營收為淨收益口徑，庫裡尚無此檔資料（歷史回補中），月營收缺資料。`;
    }
  }
  return {
    ok: true,
    message: "證交所估值／融資融券／月營收已載入",
    symbol,
    name,
    market,
    valuation: val
      ? {
          date: val.date,
          pe: val.pe,
          dividendYield: val.dividendYield,
          pb: val.pb,
          storedDays: valCount[0]?.n ?? 0,
          earliest: valCount[0]?.earliest ?? null,
        }
      : null,
    valuationNote: val
      ? "資料來源：證交所 BWIBBU（上市普通股）"
      : market === "otc"
        ? "上櫃標的未納入本批（櫃買中心資料待驗證雲端連線後再做），估值缺資料。"
        : isEtf
          ? "證交所 BWIBBU 只含上市普通股，ETF 不在內，估值缺資料（不以他欄冒充）。"
          : "庫裡尚無此檔估值資料（背景回補中或來源暫時無法取得），缺資料。",
    margin: mar
      ? {
          date: mar.date,
          marginBalance: mar.marginBalance,
          marginDelta:
            mar.marginBalance != null && mar.marginPrevBalance != null
              ? mar.marginBalance - mar.marginPrevBalance
              : null,
          shortBalance: mar.shortBalance,
          shortDelta:
            mar.shortBalance != null && mar.shortPrevBalance != null
              ? mar.shortBalance - mar.shortPrevBalance
              : null,
          shortMarginRatioPct:
            mar.shortBalance != null &&
            mar.marginBalance != null &&
            mar.marginBalance > 0
              ? Math.round((mar.shortBalance / mar.marginBalance) * 10000) / 100
              : null,
          storedDays: marCount[0]?.n ?? 0,
          earliest: marCount[0]?.earliest ?? null,
        }
      : null,
    marginNote: mar
      ? "資料來源：證交所 MI_MARGN 信用交易統計（單位：張）"
      : market === "otc"
        ? "上櫃標的未納入本批（櫃買中心資料待驗證雲端連線後再做），融資融券缺資料。"
        : "庫裡尚無此檔融資融券資料（背景回補中或此檔無信用交易），缺資料。",
    revenue: rev
      ? {
          yearMonth: rev.yearMonth,
          revenueYi:
            rev.revenueThousand != null
              ? Math.round((rev.revenueThousand / 100000) * 100) / 100
              : null,
          momPct: rev.momPct != null ? Math.round(rev.momPct * 100) / 100 : null,
          yoyPct: rev.yoyPct != null ? Math.round(rev.yoyPct * 100) / 100 : null,
          cumRevenueYi:
            rev.cumRevenueThousand != null
              ? Math.round((rev.cumRevenueThousand / 100000) * 100) / 100
              : null,
          cumYoyPct:
            rev.cumYoyPct != null ? Math.round(rev.cumYoyPct * 100) / 100 : null,
          reportDate: rev.reportDate,
          storedMonths: revCount[0]?.n ?? 0,
        }
      : null,
    revenueNote: rev
      ? rev.market === "otc"
        ? "資料來源：櫃買中心 mopsfin_t187ap05_O 月營收（每月 10 日前公告）"
        : "資料來源：證交所 t187ap05_L 月營收（每月 10 日前公告）"
      : isEtf
        ? "ETF 無月營收（月營收為上市／上櫃公司營收），缺資料。"
        : revenueIndustryNote ||
          "庫裡尚無此檔月營收資料（背景同步中），缺資料。",
  };
}

// --- 基本面三圖 (focus page, added 2026-12-12) ------------------------------
// 近三年月營收走勢 (1–12 月 × 近三年）, 近三年毛利率走勢 (single-
// quarter gross margin), 近三年 EPS 走勢 (single-quarter EPS).
// Listed + OTC both covered; ETFs have no 財報/月營收 and return
// explicit 缺資料 notes. Income-statement amounts are cumulative
// YTD as published, so single-quarter figures subtract the
// previous quarter of the same year (Q1 cumulative is already
// single-quarter); when the previous quarter is not stored yet
// the single-quarter point is null — cumulative numbers are never
// drawn as single-quarter. History accumulates via
// syncFundamentals; only stored periods are returned.

export const focusFundamentalsResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  symbol: z.string(),
  name: z.string(),
  market: z.enum(["listed", "otc"]),
  isEtf: z.boolean(),
  revenue: z.object({
    years: z.array(z.number()),
    points: z.array(
      z.object({
        year: z.number(),
        month: z.number(),
        revenueYi: z.number().nullable(),
        yoyPct: z.number().nullable(),
      }),
    ),
    latestYearMonth: z.string().nullable(),
    compareMonth: z.number().nullable(),
    compare: z.array(
      z.object({ year: z.number(), revenueYi: z.number().nullable() }),
    ),
    storedMonths: z.number(),
    earliestYearMonth: z.string().nullable(),
    reportDate: z.string(),
    sourceNote: z.string(),
    missingNote: z.string(),
    // Financial-industry revenue is a net-revenue figure, not
    // comparable to general-industry 營業收入 — stated on the card.
    financialNote: z.string(),
  }),
  // 近三年歷史回補 coverage (MOPS summary tables into the local
  // store); complete=false while the background backfill is still
  // filling periods, so the cards can say so instead of looking
  // like the company has no history.
  history: z.object({
    complete: z.boolean(),
    revenueDonePeriods: z.number(),
    revenueTargetPeriods: z.number(),
    incomeDonePeriods: z.number(),
    incomeTargetPeriods: z.number(),
    note: z.string(),
  }),
  income: z.object({
    industryType: z.string(),
    industryLabel: z.string(),
    quarters: z.array(
      z.object({
        year: z.number(),
        quarter: z.number(),
        label: z.string(),
        grossMarginPct: z.number().nullable(),
        epsSingle: z.number().nullable(),
        epsCum: z.number().nullable(),
      }),
    ),
    latestLabel: z.string().nullable(),
    latestYear: z.number().nullable(),
    latestQuarter: z.number().nullable(),
    latestGrossMarginPct: z.number().nullable(),
    latestEpsSingle: z.number().nullable(),
    latestEpsCum: z.number().nullable(),
    latestCumGrossMarginPct: z.number().nullable(),
    grossMarginHigh: z.number().nullable(),
    grossMarginLow: z.number().nullable(),
    epsHigh: z.number().nullable(),
    epsLow: z.number().nullable(),
    storedQuarters: z.number(),
    earliestLabel: z.string().nullable(),
    reportDate: z.string(),
    sourceNote: z.string(),
    grossMarginNote: z.string(),
    epsNote: z.string(),
  }),
});

export type FocusFundamentals = z.infer<typeof focusFundamentalsResponse>;

type IncomeRow = typeof schema.fundIncomeQuarterly.$inferSelect;

/** Single-quarter derivation shared by the 基本面三圖 and the
 *  同業比較 card: published 綜合損益表 amounts are cumulative
 *  year-to-date, so a single quarter is this quarter's cumulative
 *  minus the previous quarter's cumulative of the same year (Q1
 *  cumulative is already single-quarter). When the previous
 *  quarter is not stored the single-quarter figure is null —
 *  cumulative numbers are never presented as single-quarter. */
export function deriveIncomeQuarters(incRows: IncomeRow[]): Array<{
  year: number;
  quarter: number;
  label: string;
  grossMarginPct: number | null;
  epsSingle: number | null;
  epsCum: number | null;
}> {
  const byYearQuarter = new Map(
    incRows.map((r) => [`${r.year}Q${r.quarter}`, r]),
  );
  const singleOf = (
    row: IncomeRow,
    pick: (r: IncomeRow) => number | null,
  ): number | null => {
    const cum = pick(row);
    if (cum == null) return null;
    if (row.quarter === 1) return cum;
    const prev = byYearQuarter.get(`${row.year}Q${row.quarter - 1}`);
    const prevCum = prev ? pick(prev) : null;
    return prevCum == null ? null : cum - prevCum;
  };
  return incRows.map((r) => {
    const revSingle = singleOf(r, (x) => x.revenueThousand);
    const grossSingle = singleOf(r, (x) => x.grossProfitThousand);
    const epsSingleRaw = singleOf(r, (x) => x.epsCum);
    return {
      year: r.year,
      quarter: r.quarter,
      label: `${String(r.year).slice(2)}Q${r.quarter}`,
      grossMarginPct:
        revSingle != null && grossSingle != null && revSingle !== 0
          ? round2((grossSingle / revSingle) * 100)
          : null,
      epsSingle: epsSingleRaw != null ? round2(epsSingleRaw) : null,
      epsCum: r.epsCum != null ? round2(r.epsCum) : null,
    };
  });
}

export async function loadFocusFundamentals(
  ctx: Ctx,
  symbol: string,
): Promise<FocusFundamentals> {
  const db = ctx.db<typeof schema>();
  const name = NAME_BY_SYMBOL.get(symbol) ?? symbol;
  const market: "listed" | "otc" = OTC_SYMBOLS.has(symbol) ? "otc" : "listed";
  const isEtf = /^00/.test(symbol);
  const revenueSource =
    market === "otc"
      ? "資料來源：櫃買中心 mopsfin_t187ap05_O 月營收（最新一月）＋公開資訊觀測站每月營業收入彙總表（近三年歷史回補，存本站資料庫）"
      : "資料來源：證交所 t187ap05_L 月營收（最新一月）＋公開資訊觀測站每月營業收入彙總表（近三年歷史回補，存本站資料庫）";
  const etfNote =
    "ETF 為受益憑證，沒有公司財報與月營收，基本面資料缺資料（不以成分股或他欄冒充）。";

  if (!isEtf) {
    // Keep the store current on read (throttled inside); failures
    // leave stored rows in place.
    await syncLatestTwse(ctx);
    await syncFundamentals(ctx);
  }

  const [revRows, incRows] = isEtf
    ? [[], []]
    : await Promise.all([
        db
          .select()
          .from(schema.twseRevenueMonthly)
          .where(eq(schema.twseRevenueMonthly.code, symbol))
          .orderBy(asc(schema.twseRevenueMonthly.yearMonth)),
        db
          .select()
          .from(schema.fundIncomeQuarterly)
          .where(eq(schema.fundIncomeQuarterly.code, symbol))
          .orderBy(
            asc(schema.fundIncomeQuarterly.year),
            asc(schema.fundIncomeQuarterly.quarter),
          ),
      ]);

  // --- Monthly revenue: last three years ending at the latest
  // stored month (current Taipei year before anything is stored).
  const latestRev = revRows[revRows.length - 1];
  const latestYear = latestRev
    ? Number(latestRev.yearMonth.slice(0, 4))
    : Number(taipeiNowParts().today.slice(0, 4));
  const years = [latestYear - 2, latestYear - 1, latestYear];
  const revPoints = revRows
    .filter((r) => years.includes(Number(r.yearMonth.slice(0, 4))))
    .map((r) => ({
      year: Number(r.yearMonth.slice(0, 4)),
      month: Number(r.yearMonth.slice(5, 7)),
      revenueYi:
        r.revenueThousand != null ? round2(r.revenueThousand / 100000) : null,
      yoyPct: r.yoyPct != null ? round2(r.yoyPct) : null,
    }));
  const compareMonth = latestRev
    ? Number(latestRev.yearMonth.slice(5, 7))
    : null;
  const compare = years.map((y) => ({
    year: y,
    revenueYi:
      revPoints.find((p) => p.year === y && p.month === compareMonth)
        ?.revenueYi ?? null,
  }));

  // --- Income statement: derive single-quarter figures from the
  // cumulative published amounts (deriveIncomeQuarters, shared
  // with the 同業比較 card), then keep the last 12 quarters.
  const allQuarters = deriveIncomeQuarters(incRows);
  const quarters = allQuarters.slice(-12);
  const latestInc = incRows[incRows.length - 1];
  const latestQ = quarters[quarters.length - 1];
  const industryType = latestInc?.industryType ?? "";
  const industryLabel =
    industryType in INCOME_VARIANT_LABEL
      ? INCOME_VARIANT_LABEL[industryType as IncomeVariant]
      : "";
  const incomeSource = latestInc
    ? market === "otc"
      ? `資料來源：櫃買中心 mopsfin_t187ap06_O_${industryType} 綜合損益表（${industryLabel}，最新一季）＋公開資訊觀測站綜合損益表彙總表（近三年歷史回補，存本站資料庫）`
      : `資料來源：證交所 t187ap06_L_${industryType} 綜合損益表（${industryLabel}，最新一季）＋公開資訊觀測站綜合損益表彙總表（近三年歷史回補，存本站資料庫）`
    : market === "otc"
      ? "資料來源：櫃買中心 mopsfin_t187ap06_O 綜合損益表＋公開資訊觀測站綜合損益表彙總表（歷史回補）"
      : "資料來源：證交所 t187ap06_L 綜合損益表＋公開資訊觀測站綜合損益表彙總表（歷史回補）";
  const margins = quarters
    .map((q) => q.grossMarginPct)
    .filter((v): v is number => v != null);
  const epsSingles = quarters
    .map((q) => q.epsSingle)
    .filter((v): v is number => v != null);
  const latestCumGrossMarginPct =
    latestInc?.revenueThousand != null &&
    latestInc.grossProfitThousand != null &&
    latestInc.revenueThousand !== 0
      ? round2(
          (latestInc.grossProfitThousand / latestInc.revenueThousand) * 100,
        )
      : null;

  const historyProgress = isEtf
    ? null
    : (await fundBackfillProgress(ctx).catch(() => null))?.progress ?? null;

  return {
    ok: true,
    message: "基本面三圖資料已載入",
    symbol,
    name,
    market,
    isEtf,
    history: {
      complete: historyProgress?.complete ?? isEtf,
      revenueDonePeriods: historyProgress?.revenueDonePeriods ?? 0,
      revenueTargetPeriods: historyProgress?.revenueTargetPeriods ?? 0,
      incomeDonePeriods: historyProgress?.incomeDonePeriods ?? 0,
      incomeTargetPeriods: historyProgress?.incomeTargetPeriods ?? 0,
      note: isEtf ? etfNote : (historyProgress?.note ?? ""),
    },
    revenue: {
      years,
      points: revPoints,
      latestYearMonth: latestRev?.yearMonth ?? null,
      compareMonth,
      compare,
      storedMonths: revRows.length,
      earliestYearMonth: revRows[0]?.yearMonth ?? null,
      reportDate: latestRev?.reportDate ?? "",
      sourceNote: revenueSource,
      missingNote: isEtf
        ? etfNote
        : revRows.length === 0
          ? "庫裡尚無此檔月營收資料（近三年歷史回補中，或上市櫃未滿該期間），缺資料。"
          : "",
      financialNote:
        !isEtf && industryType !== "" && industryType !== "ci"
          ? `${industryLabel}月營收為淨收益口徑（金融保險業列入月營收彙總表），波動較大、可能為負，與一般業營業收入不可直接比較；毛利率無此欄位、EPS 照常顯示。`
          : "",
    },
    income: {
      industryType,
      industryLabel,
      quarters,
      latestLabel: latestQ?.label ?? null,
      latestYear: latestInc?.year ?? null,
      latestQuarter: latestInc?.quarter ?? null,
      latestGrossMarginPct: latestQ?.grossMarginPct ?? null,
      latestEpsSingle: latestQ?.epsSingle ?? null,
      latestEpsCum: latestQ?.epsCum ?? null,
      latestCumGrossMarginPct,
      grossMarginHigh: margins.length ? Math.max(...margins) : null,
      grossMarginLow: margins.length ? Math.min(...margins) : null,
      epsHigh: epsSingles.length ? Math.max(...epsSingles) : null,
      epsLow: epsSingles.length ? Math.min(...epsSingles) : null,
      storedQuarters: incRows.length,
      earliestLabel: allQuarters[0]?.label ?? null,
      reportDate: latestInc?.reportDate ?? "",
      sourceNote: incomeSource,
      grossMarginNote: isEtf
        ? etfNote
        : incRows.length === 0
          ? "庫裡尚無此檔財報資料（近三年歷史回補中），缺資料。"
          : industryType !== "ci"
            ? `${industryLabel}綜合損益表無營業毛利欄位，毛利率缺資料（EPS 圖照常顯示）。`
            : margins.length === 0
              ? "單季毛利率需以本季累計減上季累計計算，上一季財報尚未回補進本站，暫缺單季數值（不以累計毛利率冒充單季）。"
              : "",
      epsNote: isEtf
        ? etfNote
        : incRows.length === 0
          ? "庫裡尚無此檔財報資料（近三年歷史回補中），缺資料。"
          : epsSingles.length === 0
            ? "單季 EPS 需以本季累計減上季累計計算，上一季財報尚未回補進本站，暫缺單季數值（不以累計 EPS 冒充單季）。"
            : "",
    },
  };
}

export type MisEtfNavRow = {
  date: string;
  time: string;
  price: number | null;
  estNav: number | null;
  premiumPct: number | null;
  prevNav: number | null;
  units: number | null;
  unitsDelta: number | null;
};

let misEtfNavCache: { at: number; map: Map<string, MisEtfNavRow> } | null =
  null;

/** 證交所 MIS ETF 發行單位變動及淨值揭露 (all_etf.txt): every
 *  listed + OTC ETF's units outstanding, unit change vs the
 *  previous day, last price, issuer estimated NAV, premium % and
 *  previous-day NAV. Cached 60 s (the feed updates ~15 s
 *  intraday; the card shows the feed's own date/time). */
export async function fetchMisEtfNav(): Promise<Map<string, MisEtfNavRow>> {
  if (misEtfNavCache && Date.now() - misEtfNavCache.at < 60 * 1000) {
    return misEtfNavCache.map;
  }
  const { value: body } = await cachedDownload(
    "mis-etf-nav:latest",
    "etf_nav",
    "證交所 MIS all_etf",
    60 * 1000,
    async () =>
      (await fetchJson(
        "https://mis.twse.com.tw/stock/data/all_etf.txt",
        20000,
      )) as {
        a1?: Array<{ msgArray?: Array<Record<string, string | number>> }>;
      },
  );
  const map = new Map<string, MisEtfNavRow>();
  const numOf = (v: string | number | undefined): number | null => {
    if (v == null) return null;
    // Some issuers send units as "5,177,645,000" — strip commas
    // before parsing or parseFloat stops at the first comma.
    const n =
      typeof v === "number" ? v : Number.parseFloat(v.replaceAll(",", ""));
    return Number.isFinite(n) ? n : null;
  };
  for (const group of body.a1 ?? []) {
    for (const r of group.msgArray ?? []) {
      const code = String(r["a"] ?? "").trim();
      if (!code) continue;
      const rawDate = String(r["i"] ?? "").trim();
      map.set(code, {
        date:
          rawDate.length === 8
            ? `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}`
            : rawDate,
        time: String(r["j"] ?? "").trim(),
        price: numOf(r["e"]),
        estNav: numOf(r["f"]),
        premiumPct: numOf(r["g"]),
        prevNav: numOf(r["h"]),
        units: numOf(r["c"]),
        unitsDelta: numOf(r["d"]),
      });
    }
  }
  if (map.size > 0) misEtfNavCache = { at: Date.now(), map };
  return map.size > 0 ? map : (misEtfNavCache?.map ?? map);
}

export type YahooDailySeries = {
  dates: string[];
  close: Array<number | null>;
  adjClose: Array<number | null>;
  dividends: Array<{ date: string; amount: number }>;
};

export const yahooDailyCache = new Map<
  string,
  { at: number; series: YahooDailySeries }
>();

export type CompanyProfile = {
  code: string;
  name: string;
  market: "listed" | "otc";
  industryCode: string;
  industryName: string;
  shares: number | null;
  reportDate: string;
};

const PEER_INDUSTRY_LABEL: Record<string, string> = {
  ...INDUSTRY_TO_SECTOR,
  "32": "文化創意",
  "33": "農業科技",
  "91": "存託憑證",
};

let companyProfileCache: {
  at: number;
  map: Map<string, CompanyProfile>;
} | null = null;

/** Official company basic data for both markets (industry code,
 *  short name, shares outstanding) from the same t187ap03 tables
 *  fetchIndustryMap reads for sector rotation. Cached 12 h; a
 *  failed fetch keeps the previous cache, and with no cache at
 *  all the caller reports the gap instead of guessing peers. */
export async function fetchCompanyProfiles(): Promise<Map<string, CompanyProfile>> {
  if (
    companyProfileCache &&
    Date.now() - companyProfileCache.at < 12 * 60 * 60 * 1000
  ) {
    return companyProfileCache.map;
  }
  const map = new Map<string, CompanyProfile>();
  try {
    const rows = await loadCompanyRows("listed");
    for (const r of rows) {
      const code = (r["公司代號"] ?? "").trim();
      if (!code) continue;
      const industryCode = (r["產業別"] ?? "").trim();
      map.set(`listed:${code}`, {
        code,
        name: (r["公司簡稱"] ?? r["公司名稱"] ?? code).trim(),
        market: "listed",
        industryCode,
        industryName:
          PEER_INDUSTRY_LABEL[industryCode] ?? `產業別 ${industryCode}`,
        shares: parseNum(r["已發行普通股數或TDR原股發行股數"]),
        reportDate: r["出表日期"] ? rocToIso(r["出表日期"].trim()) : "",
      });
    }
  } catch {
    // listed company table unavailable; OTC may still come through
  }
  try {
    const rows = await loadCompanyRows("otc");
    for (const r of rows) {
      const code = (r.SecuritiesCompanyCode ?? "").trim();
      if (!code) continue;
      const industryCode = (r.SecuritiesIndustryCode ?? "").trim();
      map.set(`otc:${code}`, {
        code,
        name: (r.CompanyAbbreviation ?? r.CompanyName ?? code).trim(),
        market: "otc",
        industryCode,
        industryName:
          PEER_INDUSTRY_LABEL[industryCode] ?? `產業別 ${industryCode}`,
        shares: parseNum(r.IssueShares),
        reportDate: r.Date ? rocToIso(r.Date.trim()) : "",
      });
    }
  } catch {
    // OTC company table unavailable
  }
  if (map.size > 0) {
    companyProfileCache = { at: Date.now(), map };
    return map;
  }
  return companyProfileCache?.map ?? map;
}

/** Stored daily bars for one listed code (offline read for the
 *  focus K-line): returns bars only when the store covers the
 *  requested window through the latest completed session;
 *  otherwise null and the caller fetches STOCK_DAY live (and
 *  stores what it fetched). */
export async function loadStoredDailyBars(
  ctx: Ctx,
  symbol: string,
  latestIso: string,
  minLastDate?: string,
): Promise<FocusBar[] | null> {
  try {
    const db = ctx.db<typeof schema>();
    const fromIso = isoAddDays(latestIso, -460);
    const rows = await db
      .select()
      .from(schema.twseDailyBars)
      .where(
        and(
          eq(schema.twseDailyBars.code, symbol),
          gte(schema.twseDailyBars.date, fromIso),
        ),
      )
      .orderBy(asc(schema.twseDailyBars.date));
    if (rows.length < 200) return null;
    const last = rows[rows.length - 1];
    if (!last) return null;
    // Latest completed session ≈ latestIso on a weekday after the
    // close, else the previous weekday (holidays make this an
    // approximation; a mismatch just falls back to the live fetch).
    const expected =
      isoWeekday(latestIso) === 0 || isoWeekday(latestIso) === 6
        ? prevWeekdayIso(latestIso)
        : latestIso;
    if (minLastDate) {
      // Strict floor for the 燈號/掃描 consumers: stored bars
      // serve only once they cover the latest completed
      // session; before that the caller fetches live.
      if (last.date < minLastDate) return null;
    } else if (last.date < prevWeekdayIso(expected)) {
      return null;
    }
    return rows.map((r) => ({
      date: r.date,
      open: r.open,
      high: r.high,
      low: r.low,
      close: r.close,
      changePct: null,
      volumeLots:
        r.volumeShares != null ? Math.round(r.volumeShares / 1000) : null,
      volumeShares: r.volumeShares,
    }));
  } catch {
    return null;
  }
}

export async function storeFetchedDailyBars(
  ctx: Ctx,
  symbol: string,
  bars: FocusBar[],
): Promise<void> {
  try {
    await insertChunked(
      ctx,
      schema.twseDailyBars,
      bars.map((b) => ({
        date: b.date,
        code: symbol,
        name: NAME_BY_SYMBOL.get(symbol) ?? symbol,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        volumeShares: b.volumeShares ?? null,
        source: "STOCK_DAY",
      })),
    );
  } catch {
    // Best-effort store; the live bars are served regardless.
  }
}
