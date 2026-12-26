import {
  type Ctx,
  z,
} from "./runtime";
import {
  cacheGet,
  cacheSet,
  tzDateIso,
} from "./shared-international";
import {
  NAME_BY_SYMBOL,
  OTC_SYMBOLS,
  cachedDownload,
  dlGet,
  dlIsFresh,
  dlParse,
  dlPut,
  parseNum,
  round2,
  taipeiNowParts,
} from "./shared-market-runtime";
import {
  addDaysIso,
} from "./shared-prediction-engine";
import * as schema from "./schema";
import {
  fetchEtfBasics,
} from "./shared-market-boards";
import {
  deriveIncomeQuarters,
  fetchCompanyProfiles,
  fetchMisEtfNav,
  loadFocusFundamentals,
  type CompanyProfile,
  type MisEtfNavRow,
} from "./shared-fundamentals";
import { askAnswerNumbersOk } from "./market-ai-analysis";
import { fetchYahooDailySeries } from "./market-yahoo-series";
import { fetchYearBars } from "./market-daily-bars";
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
} from "drizzle-orm";
import {
  INCOME_VARIANT_LABEL,
  marketTableData,
  syncFundamentals,
  syncLatestTwse,
  type IncomeVariant,
} from "./shared-etf-history";

// --- ETF 專屬區塊 (focus page, added 2026-12-14) --------------------------
// User request: ETF 深入區不放月營收／基本面空卡，改放 ETF 才有
// 的七個區塊 — 成分股明細、配息紀錄、淨值與折溢價、績效表現、
// 費用率、追蹤誤差、基金規模變化。Sources, 證交所 first:
//   成分股: stored etf_constituents snapshots (issuer official
//     sites, monthly refresh; 00713 元大 / 00929 復華 added
//     2026-12-14 so all 16 watchlist ETFs are covered), industry
//     from the official company tables (fetchCompanyProfiles).
//   配息: Yahoo Finance chart events=div history (證交所無歷次
//     配息彙總來源） merged with upcoming calendar ex-dividend
//     forecasts; amounts are Yahoo's split-adjusted figures.
//   淨值與折溢價: current estimate from 證交所 MIS all_etf.txt
//     (單位數／預估淨值／折溢價／前日淨值，盤中約 15 秒更新）;
//     daily NAV + premium history from 證交所 ETF e添富
//     ajaxEtfInfoChart (fundPric, ~3 years; listed ETFs only —
//     OTC bond ETFs have no e添富 history, stated as 缺資料）.
//   績效: Yahoo adjclose (含息還原） 1/3/5 年報酬；對照基準 —
//     00646 ^GSPC / 00662・009800 ^NDX are the actual tracking
//     indices on Yahoo, Taiwan equity ETFs compare against
//     加權指數 ^TWII labelled 對照基準（非追蹤指數，custom TW
//     indices have no Yahoo series), bond ETFs have no benchmark
//     series and say so. Index name from t187ap47_L.
//   費用率: no 證交所/Yahoo aggregate source exists (probed
//     2026-12-14: t187ap47_L has no fee fields, e添富 etfInfo
//     has none, Yahoo quoteSummary needs auth, issuer constituent
//     endpoints carry none) — the card states 缺資料 and where
//     the contractual tiers / realised expense ratio live
//     （公開說明書／投信投顧公會）, never a substitute number.
//   追蹤誤差: approximation from daily return differences
//     (ETF adjclose vs benchmark close), annualised stdev,
//     labelled 近似 — formal tracking error needs NAV vs index.
//   規模: MIS units × 前日淨值 (current estimate) + e添富月規模
//     series (last 12 months, listed only).

export const focusEtfDetailResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  symbol: z.string(),
  name: z.string(),
  isEtf: z.boolean(),
  basics: z.object({
    indexName: z.string(),
    fundType: z.string(),
    listingDate: z.string(),
    note: z.string(),
  }),
  constituents: z.object({
    dataDate: z.string().nullable(),
    source: z.string(),
    count: z.number(),
    top10Weight: z.number().nullable(),
    top: z.array(
      z.object({
        code: z.string(),
        name: z.string(),
        weight: z.number(),
        industry: z.string(),
      }),
    ),
    industries: z.array(
      z.object({ name: z.string(), weight: z.number() }),
    ),
    note: z.string(),
  }),
  dividends: z.object({
    rows: z.array(
      z.object({
        date: z.string(),
        amountPerShare: z.number().nullable(),
        upcoming: z.boolean(),
      }),
    ),
    totalCount: z.number(),
    trailing12mCash: z.number().nullable(),
    trailing12mCount: z.number(),
    trailingYieldPct: z.number().nullable(),
    frequencyLabel: z.string(),
    note: z.string(),
  }),
  nav: z.object({
    current: z
      .object({
        date: z.string(),
        time: z.string(),
        price: z.number().nullable(),
        estNav: z.number().nullable(),
        premiumPct: z.number().nullable(),
        prevNav: z.number().nullable(),
        units: z.number().nullable(),
        unitsDelta: z.number().nullable(),
      })
      .nullable(),
    history: z.array(
      z.object({
        date: z.string(),
        nav: z.number(),
        premiumPct: z.number().nullable(),
      }),
    ),
    premiumAvg1y: z.number().nullable(),
    premiumMax1y: z.number().nullable(),
    premiumMin1y: z.number().nullable(),
    note: z.string(),
  }),
  performance: z.object({
    indexName: z.string(),
    benchmarkLabel: z.string(),
    isTrackingIndex: z.boolean(),
    periods: z.array(
      z.object({
        label: z.string(),
        years: z.number(),
        fromDate: z.string(),
        toDate: z.string(),
        actualYears: z.number(),
        etfReturnPct: z.number().nullable(),
        annualizedPct: z.number().nullable(),
        benchmarkReturnPct: z.number().nullable(),
        diffPct: z.number().nullable(),
      }),
    ),
    note: z.string(),
  }),
  fees: z.object({
    managementFeePct: z.number().nullable(),
    custodyFeePct: z.number().nullable(),
    totalExpensePct: z.number().nullable(),
    note: z.string(),
  }),
  tracking: z.object({
    benchmarkLabel: z.string(),
    isTrackingIndex: z.boolean(),
    difference1yPct: z.number().nullable(),
    errorAnnualizedPct: z.number().nullable(),
    windowDays: z.number(),
    note: z.string(),
  }),
  scale: z.object({
    currentYi: z.number().nullable(),
    units: z.number().nullable(),
    unitsDelta: z.number().nullable(),
    unitsDeltaPct: z.number().nullable(),
    monthly: z.array(
      z.object({ label: z.string(), scaleYi: z.number() }),
    ),
    monthlyChangePct: z.number().nullable(),
    note: z.string(),
  }),
});

export type FocusEtfDetail = z.infer<typeof focusEtfDetailResponse>;

type EtfNavPoint = { date: string; nav: number; premiumPct: number | null };

const etfNavHistoryCache = new Map<
  string,
  { at: number; points: EtfNavPoint[] }
>();

/** Daily NAV + premium history from 證交所 ETF e添富
 *  (ajaxEtfInfoChart type=fundPric; netPrice + atmps premium %).
 *  The endpoint caps history at ~3 years and covers listed ETFs
 *  only. Cached 6 h per symbol; failures return [] so the card
 *  states the gap. */
async function fetchEtfNavHistory(symbol: string): Promise<EtfNavPoint[]> {
  const cached = cacheGet(etfNavHistoryCache, symbol);
  if (cached && Date.now() - cached.at < 6 * 60 * 60 * 1000) {
    return cached.points;
  }
  // Stored points (2026-12-23 入庫）: serve inside the 6 h check
  // window; when due, download only the tail from the last stored
  // date and merge — the 3-year history never re-downloads whole.
  const storedRow = await dlGet(`etf-nav-history:${symbol}`);
  const storedPoints = dlParse<EtfNavPoint[]>(storedRow) ?? [];
  if (storedPoints.length > 0 && dlIsFresh(storedRow)) {
    cacheSet(
      etfNavHistoryCache,
      symbol,
      { at: Date.now(), points: storedPoints },
      200,
    );
    return storedPoints;
  }
  const today = taipeiNowParts().today;
  const lastStored = storedPoints[storedPoints.length - 1]?.date;
  const start = lastStored ?? addDaysIso(today, -365 * 3 - 30);
  const slash = (iso: string) => iso.replaceAll("-", "/");
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 25000);
  try {
    const res = await fetch(
      "https://www.twse.com.tw/zh/ETFortune/ajaxEtfInfoChart",
      {
        method: "POST",
        headers: {
          "User-Agent": "Mozilla/5.0",
          "Content-Type": "application/x-www-form-urlencoded",
          Referer: `https://www.twse.com.tw/zh/ETFortune/etfInfo?id=${symbol}`,
          "X-Requested-With": "XMLHttpRequest",
        },
        body: new URLSearchParams({
          id: symbol,
          startDate: slash(start),
          endDate: slash(today),
          type: "fundPric",
        }).toString(),
        signal: ctrl.signal,
      },
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as {
      netPrice?: Array<{ date?: string; count?: number }>;
      atmps?: Array<{ date?: string; count?: number }>;
    };
    const premiumByDate = new Map<string, number>();
    for (const p of body.atmps ?? []) {
      if (p.date && typeof p.count === "number") {
        premiumByDate.set(p.date.replaceAll("/", "-"), p.count);
      }
    }
    const points: EtfNavPoint[] = [];
    for (const p of body.netPrice ?? []) {
      if (!p.date || typeof p.count !== "number" || !(p.count > 0)) continue;
      const date = p.date.replaceAll("/", "-");
      points.push({
        date,
        nav: p.count,
        premiumPct: premiumByDate.get(date) ?? null,
      });
    }
    const mergedByDate = new Map<string, EtfNavPoint>();
    for (const pt of storedPoints) mergedByDate.set(pt.date, pt);
    for (const pt of points) mergedByDate.set(pt.date, pt);
    const floor = addDaysIso(today, -365 * 3 - 30);
    const merged = [...mergedByDate.values()]
      .filter((pt) => pt.date >= floor)
      .sort((a, b) => a.date.localeCompare(b.date));
    if (merged.length > 0) {
      cacheSet(etfNavHistoryCache, symbol, { at: Date.now(), points: merged }, 200);
      await dlPut(
        `etf-nav-history:${symbol}`,
        "etf_nav_history",
        merged,
        "證交所 ETF e添富",
        merged[merged.length - 1]?.date ?? null,
        6 * 60 * 60 * 1000,
      );
    }
    return merged;
  } catch {
    return cached?.points ?? storedPoints;
  } finally {
    clearTimeout(timer);
  }
}

const etfScaleMonthlyCache = new Map<
  string,
  {
    at: number;
    monthly: Array<{ label: string; scaleYi: number }>;
    currentYi: number | null;
    dataDate: string;
  }
>();

/** Monthly fund scale （億元， last 12 complete months) + current
 *  資產規模 from the 證交所 e添富 etfInfo page's embedded
 *  chartData.totalMonthAv. Month labels in the payload are bare
 *  English month names; years are reconstructed by anchoring the
 *  last point to the month before the page's 資料日期 and only
 *  accepted when the label matches. Listed ETFs only. */
type EtfScaleMonthly = {
  monthly: Array<{ label: string; scaleYi: number }>;
  currentYi: number | null;
  dataDate: string;
};

/** Stored-first wrapper (2026-12-23 入庫）: the parsed scale
 *  payload lives in download_cache with a 6 h check window. */
async function fetchEtfScaleMonthly(
  symbol: string,
): Promise<EtfScaleMonthly> {
  const cached = cacheGet(etfScaleMonthlyCache, symbol);
  if (cached && Date.now() - cached.at < 6 * 60 * 60 * 1000) return cached;
  try {
    const { value } = await cachedDownload<EtfScaleMonthly>(
      `etf-scale-monthly:${symbol}`,
      "etf_scale_monthly",
      "證交所 ETF e添富",
      6 * 60 * 60 * 1000,
      async () => {
        const out = await fetchEtfScaleMonthlyUncached(symbol);
        if (out.monthly.length === 0 && out.currentYi == null) {
          throw new Error("e添富規模資料未取得");
        }
        return out;
      },
      (v) => v.dataDate || null,
    );
    cacheSet(etfScaleMonthlyCache, symbol, { at: Date.now(), ...value }, 200);
    return value;
  } catch {
    return cached ?? { monthly: [], currentYi: null, dataDate: "" };
  }
}

async function fetchEtfScaleMonthlyUncached(
  symbol: string,
): Promise<EtfScaleMonthly> {
  const cached = cacheGet(etfScaleMonthlyCache, symbol);
  const empty = { monthly: [], currentYi: null, dataDate: "" };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 25000);
  try {
    const res = await fetch(
      `https://www.twse.com.tw/zh/ETFortune/etfInfo?id=${symbol}`,
      { headers: { "User-Agent": "Mozilla/5.0" }, signal: ctrl.signal },
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const html = await res.text();
    const dataDate =
      /資料日期[:：]?\s*(\d{4}-\d{2}-\d{2})/.exec(html)?.[1] ?? "";
    const currentYiRaw = parseNum(
      /資產規模\(億元\)\s*([0-9,]+(?:\.[0-9]+)?)/.exec(html)?.[1],
    );
    const currentYi =
      currentYiRaw != null && currentYiRaw > 0 ? currentYiRaw : null;
    const rawMonthly =
      /"totalMonthAv":(\[.*?\])/.exec(html)?.[1] ?? "[]";
    const parsed = JSON.parse(rawMonthly) as Array<{
      count?: number;
      date?: string;
    }>;
    const monthNames = [
      "Jan", "Feb", "Mar", "Apr", "May", "Jun",
      "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    const monthly: Array<{ label: string; scaleYi: number }> = [];
    if (dataDate && parsed.length > 0) {
      // Anchor: last point = month before 資料日期's month.
      let year = Number(dataDate.slice(0, 4));
      let month = Number(dataDate.slice(5, 7)) - 1;
      if (month === 0) {
        month = 12;
        year -= 1;
      }
      const lastLabel = parsed[parsed.length - 1]?.date ?? "";
      if (monthNames[month - 1] === lastLabel) {
        const labels: string[] = [];
        let y = year;
        let m = month;
        for (let i = 0; i < parsed.length; i++) {
          labels.unshift(`${y}/${String(m).padStart(2, "0")}`);
          m -= 1;
          if (m === 0) {
            m = 12;
            y -= 1;
          }
        }
        parsed.forEach((p, i) => {
          if (typeof p.count === "number" && p.count > 0) {
            monthly.push({
              label: labels[i] ?? p.date ?? "",
              scaleYi: round2(p.count),
            });
          }
        });
      }
    }
    const out = { monthly, currentYi, dataDate };
    if (monthly.length > 0 || currentYi != null) {
      cacheSet(etfScaleMonthlyCache, symbol, { at: Date.now(), ...out }, 200);
    }
    return out;
  } catch {
    return cached ?? empty;
  } finally {
    clearTimeout(timer);
  }
}

/** Return % of a dated series over the last `years`, anchored to
 *  the latest point; when history is shorter, the return covers
 *  the whole available span and actualYears says so. */
function seriesReturn(
  dates: string[],
  values: Array<number | null>,
  years: number,
): {
  fromDate: string;
  toDate: string;
  actualYears: number;
  returnPct: number;
} | null {
  let endIdx = -1;
  for (let i = dates.length - 1; i >= 0; i--) {
    const v = values[i];
    if (v != null && v > 0) {
      endIdx = i;
      break;
    }
  }
  if (endIdx < 0) return null;
  const endDate = dates[endIdx] ?? "";
  const endValue = values[endIdx] ?? 0;
  const targetFrom = addDaysIso(endDate, -Math.round(years * 365.25));
  let startIdx = -1;
  for (let i = 0; i <= endIdx; i++) {
    const v = values[i];
    if (v == null || !(v > 0)) continue;
    if ((dates[i] ?? "") >= targetFrom) {
      startIdx = i;
      break;
    }
    startIdx = i; // last point before the window, refined below
  }
  if (startIdx < 0 || startIdx >= endIdx) return null;
  // Prefer the first point inside the window when one exists.
  for (let i = startIdx; i <= endIdx; i++) {
    const v = values[i];
    if (v != null && v > 0 && (dates[i] ?? "") >= targetFrom) {
      startIdx = i;
      break;
    }
  }
  const fromDate = dates[startIdx] ?? "";
  const startValue = values[startIdx] ?? 0;
  if (!(startValue > 0) || !fromDate) return null;
  const days =
    (Date.parse(`${endDate}T00:00:00Z`) -
      Date.parse(`${fromDate}T00:00:00Z`)) /
    86400000;
  return {
    fromDate,
    toDate: endDate,
    actualYears: round2(days / 365.25),
    returnPct: round2((endValue / startValue - 1) * 100),
  };
}

/** Benchmark mapping for ETF performance / tracking cards. Only
 *  00646 / 00662 / 009800 track an index Yahoo carries (^GSPC /
 *  ^NDX, USD price return — the TWD ETF return also carries FX,
 *  stated on the card); Taiwan equity ETFs compare against
 *  加權指數 ^TWII as a labelled 對照基準， not their custom
 *  tracking index; bond ETFs have no usable benchmark series. */
const ETF_BENCHMARKS: Record<
  string,
  { ticker: string; label: string; isTrackingIndex: boolean }
> = {
  "00646": { ticker: "^GSPC", label: "標普500指數（^GSPC）", isTrackingIndex: true },
  "00662": { ticker: "^NDX", label: "NASDAQ-100 指數（^NDX）", isTrackingIndex: true },
  "009800": { ticker: "^NDX", label: "NASDAQ-100 指數（^NDX）", isTrackingIndex: true },
};
const TW_EQUITY_ETF_BENCHMARK = {
  ticker: "^TWII",
  label: "加權指數（^TWII，對照基準）",
  isTrackingIndex: false,
};
const BOND_ETFS = new Set(["00679B", "00687B", "00937B"]);

export async function loadFocusEtfDetail(
  ctx: Ctx,
  symbol: string,
): Promise<FocusEtfDetail> {
  const db = ctx.db<typeof schema>();
  const name = NAME_BY_SYMBOL.get(symbol) ?? symbol;
  const isEtf = /^00/.test(symbol);
  const today = taipeiNowParts().today;
  const emptyNote = "ETF 專屬區塊只在 ETF 深入區顯示。";
  if (!isEtf) {
    return {
      ok: true,
      message: emptyNote,
      symbol,
      name,
      isEtf: false,
      basics: { indexName: "", fundType: "", listingDate: "", note: emptyNote },
      constituents: {
        dataDate: null, source: "", count: 0, top10Weight: null,
        top: [], industries: [], note: emptyNote,
      },
      dividends: {
        rows: [], totalCount: 0, trailing12mCash: null,
        trailing12mCount: 0, trailingYieldPct: null,
        frequencyLabel: "", note: emptyNote,
      },
      nav: {
        current: null, history: [], premiumAvg1y: null,
        premiumMax1y: null, premiumMin1y: null, note: emptyNote,
      },
      performance: {
        indexName: "", benchmarkLabel: "", isTrackingIndex: false,
        periods: [], note: emptyNote,
      },
      fees: {
        managementFeePct: null, custodyFeePct: null,
        totalExpensePct: null, note: emptyNote,
      },
      tracking: {
        benchmarkLabel: "", isTrackingIndex: false,
        difference1yPct: null, errorAnnualizedPct: null,
        windowDays: 0, note: emptyNote,
      },
      scale: {
        currentYi: null, units: null, unitsDelta: null,
        unitsDeltaPct: null, monthly: [], monthlyChangePct: null,
        note: emptyNote,
      },
    };
  }

  const isOtc = OTC_SYMBOLS.has(symbol);
  const benchmark =
    ETF_BENCHMARKS[symbol] ??
    (BOND_ETFS.has(symbol) ? null : TW_EQUITY_ETF_BENCHMARK);
  const yahooTicker = `${symbol}${isOtc ? ".TWO" : ".TW"}`;

  const [
    basics,
    misNav,
    navHistory,
    scaleMonthly,
    etfSeries,
    benchSeries,
    constRows,
    calRows,
    profiles,
  ] = await Promise.all([
    fetchEtfBasics().catch(() => null),
    fetchMisEtfNav().catch(() => new Map<string, MisEtfNavRow>()),
    isOtc ? Promise.resolve([] as EtfNavPoint[]) : fetchEtfNavHistory(symbol),
    isOtc
      ? Promise.resolve({ monthly: [], currentYi: null, dataDate: "" })
      : fetchEtfScaleMonthly(symbol),
    fetchYahooDailySeries(yahooTicker, "Asia/Taipei"),
    benchmark
      ? fetchYahooDailySeries(
          benchmark.ticker,
          benchmark.isTrackingIndex ? "America/New_York" : "Asia/Taipei",
        )
      : Promise.resolve(null),
    // Only the newest snapshot is read below, so resolve its
    // dataDate in SQL first instead of pulling every stored
    // snapshot for this ETF (snapshots accumulate monthly and
    // old ones are never deleted).
    (async () => {
      const dateRows = await db
        .select({ dataDate: schema.etfConstituents.dataDate })
        .from(schema.etfConstituents)
        .where(eq(schema.etfConstituents.etfCode, symbol))
        .groupBy(schema.etfConstituents.dataDate)
        .orderBy(desc(schema.etfConstituents.dataDate))
        .limit(1);
      const latestDate = dateRows[0]?.dataDate;
      if (!latestDate) return [];
      return db
        .select()
        .from(schema.etfConstituents)
        .where(
          and(
            eq(schema.etfConstituents.etfCode, symbol),
            eq(schema.etfConstituents.dataDate, latestDate),
          ),
        )
        .orderBy(desc(schema.etfConstituents.dataDate), asc(schema.etfConstituents.id));
    })(),
    db
      .select()
      .from(schema.calendarEvents)
      .where(eq(schema.calendarEvents.symbol, symbol))
      .orderBy(asc(schema.calendarEvents.date)),
    fetchCompanyProfiles().catch(
      () => new Map<string, CompanyProfile>(),
    ),
  ]);

  const detail = basics?.details.get(symbol) ?? null;
  const indexName = detail?.indexName ?? "";
  const current = misNav.get(symbol) ?? null;

  // --- 成分股明細 ---
  const constDate = constRows[0]?.dataDate ?? null;
  const latestConst = constDate
    ? constRows
        .filter((r) => r.dataDate === constDate)
        .sort((a, b) => b.weight - a.weight)
    : [];
  const industryOf = (code: string): string => {
    const listed = profiles.get(`listed:${code}`);
    if (listed) return listed.industryName;
    const otc = profiles.get(`otc:${code}`);
    if (otc) return otc.industryName;
    if (/^\d{4,6}[A-Z]?$/.test(code)) return "台股（產業別查不到）";
    if (/^UST-|^\d/.test(code) || code.length > 8) return "債券";
    return "海外股票";
  };
  const industryWeights = new Map<string, number>();
  for (const r of latestConst) {
    const ind = industryOf(r.constituentCode);
    industryWeights.set(ind, (industryWeights.get(ind) ?? 0) + r.weight);
  }
  const industries = [...industryWeights.entries()]
    .map(([indName, weight]) => ({ name: indName, weight: round2(weight) }))
    .sort((a, b) => b.weight - a.weight);
  const top10 = latestConst.slice(0, 10);

  // --- 配息紀錄 ---
  const divByDate = new Map<
    string,
    { date: string; amountPerShare: number | null; upcoming: boolean }
  >();
  for (const d of etfSeries.dividends) {
    divByDate.set(d.date, {
      date: d.date,
      amountPerShare: round2(d.amount * 1000) / 1000,
      upcoming: d.date > today,
    });
  }
  for (const r of calRows) {
    if (r.kind !== "exdiv" || r.date <= today) continue;
    if (r.title.includes("發放")) continue;
    if (!r.title.includes("除息") && !r.title.includes("除權息")) continue;
    if (divByDate.has(r.date)) continue;
    const mm = r.detail.match(/NT\$\s*([0-9]+(?:\.[0-9]+)?)/);
    const parsed = mm?.[1] ? Number.parseFloat(mm[1]) : null;
    divByDate.set(r.date, {
      date: r.date,
      amountPerShare:
        parsed != null && Number.isFinite(parsed) && parsed > 0
          ? parsed
          : null,
      upcoming: true,
    });
  }
  const allDivs = [...divByDate.values()].sort((a, b) =>
    b.date.localeCompare(a.date),
  );
  const pastDivs = allDivs.filter((d) => !d.upcoming);
  const yearAgo = addDaysIso(today, -365);
  const trailing = pastDivs.filter(
    (d) => d.date > yearAgo && d.amountPerShare != null,
  );
  const trailing12mCash =
    trailing.length > 0
      ? round2(trailing.reduce((s, d) => s + (d.amountPerShare ?? 0), 0))
      : null;
  const latestPrice =
    current?.price ??
    [...etfSeries.close].reverse().find((v) => v != null && v > 0) ??
    null;
  const trailingYieldPct =
    trailing12mCash != null && latestPrice != null && latestPrice > 0
      ? round2((trailing12mCash / latestPrice) * 100)
      : null;
  const frequencyLabel =
    trailing.length >= 10
      ? "月配（近 12 個月除息次數推算）"
      : trailing.length >= 3
        ? "季配（近 12 個月除息次數推算）"
        : trailing.length === 2
          ? "半年配（近 12 個月除息次數推算）"
          : trailing.length === 1
            ? "年配（近 12 個月除息次數推算）"
            : "近 12 個月無除息紀錄";

  // --- 淨值與折溢價 ---
  const premium1y = navHistory
    .filter((p) => p.date > yearAgo && p.premiumPct != null)
    .map((p) => p.premiumPct ?? 0);
  const premiumAvg1y =
    premium1y.length > 0
      ? round2(premium1y.reduce((s, v) => s + v, 0) / premium1y.length)
      : null;

  // --- 績效 + 追蹤誤差 ---
  const periods = [1, 3, 5].map((years) => {
    const etfRet = seriesReturn(etfSeries.dates, etfSeries.adjClose, years);
    const benchRet = benchSeries
      ? seriesReturn(benchSeries.dates, benchSeries.close, years)
      : null;
    return {
      label: `近 ${years} 年`,
      years,
      fromDate: etfRet?.fromDate ?? "",
      toDate: etfRet?.toDate ?? "",
      actualYears: etfRet?.actualYears ?? 0,
      etfReturnPct: etfRet?.returnPct ?? null,
      annualizedPct:
        etfRet && etfRet.actualYears >= 0.5
          ? round2(
              (Math.pow(1 + etfRet.returnPct / 100, 1 / etfRet.actualYears) -
                1) *
                100,
            )
          : null,
      benchmarkReturnPct: benchRet?.returnPct ?? null,
      diffPct:
        etfRet && benchRet
          ? round2(etfRet.returnPct - benchRet.returnPct)
          : null,
    };
  });
  // Daily return differences over the last year (aligned by date;
  // US benchmark dates lag one session, matched by nearest prior
  // benchmark date via the shared date key when present).
  let trackingError: number | null = null;
  let trackingWindowDays = 0;
  if (benchSeries) {
    const benchByDate = new Map<string, number>();
    benchSeries.dates.forEach((d, i) => {
      const v = benchSeries.close[i];
      if (v != null && v > 0) benchByDate.set(d, v);
    });
    const diffs: number[] = [];
    // US benchmarks: a Taiwan trading day reflects the previous US
    // session, so the benchmark return is the last US session
    // strictly before the ETF date (same-date alignment would
    // fabricate a huge tracking error from the timezone lag).
    const benchDates = benchSeries.dates.filter(
      (d) => (benchByDate.get(d) ?? 0) > 0,
    );
    for (let i = 1; i < etfSeries.dates.length; i++) {
      const date = etfSeries.dates[i] ?? "";
      if (date <= yearAgo) continue;
      const prevDate = etfSeries.dates[i - 1] ?? "";
      const adj = etfSeries.adjClose[i];
      const adjPrev = etfSeries.adjClose[i - 1];
      let bench: number | undefined;
      let benchPrev: number | undefined;
      if (benchmark?.isTrackingIndex) {
        let idx = benchDates.length - 1;
        while (idx >= 0 && (benchDates[idx] ?? "") >= date) idx--;
        if (idx >= 1) {
          bench = benchByDate.get(benchDates[idx] ?? "");
          benchPrev = benchByDate.get(benchDates[idx - 1] ?? "");
        }
      } else {
        bench = benchByDate.get(date);
        benchPrev = benchByDate.get(prevDate);
      }
      if (
        adj == null || adjPrev == null || !(adjPrev > 0) ||
        bench == null || benchPrev == null || !(benchPrev > 0)
      ) {
        continue;
      }
      diffs.push(adj / adjPrev - 1 - (bench / benchPrev - 1));
    }
    trackingWindowDays = diffs.length;
    if (diffs.length >= 60) {
      const mean = diffs.reduce((s, v) => s + v, 0) / diffs.length;
      const variance =
        diffs.reduce((s, v) => s + (v - mean) ** 2, 0) / (diffs.length - 1);
      trackingError = round2(Math.sqrt(variance) * Math.sqrt(252) * 100);
    }
  }
  const diff1y = periods[0]?.diffPct ?? null;

  // --- 基金規模 ---
  const units = current?.units ?? detail?.units ?? null;
  const scaleFromUnits =
    units != null && current?.prevNav != null
      ? round2((units * current.prevNav) / 1e8)
      : null;
  const currentScaleYi = scaleMonthly.currentYi ?? scaleFromUnits;
  const monthly = scaleMonthly.monthly;
  const lastScaleYi = monthly[monthly.length - 1]?.scaleYi;
  const prevScaleYi = monthly[monthly.length - 2]?.scaleYi;
  const monthlyChangePct =
    lastScaleYi != null && prevScaleYi != null && prevScaleYi > 0
      ? round2((lastScaleYi / prevScaleYi - 1) * 100)
      : null;

  return {
    ok: true,
    message: "ETF 專屬區塊資料已載入",
    symbol,
    name,
    isEtf: true,
    basics: {
      indexName,
      fundType: detail?.fundType ?? "",
      listingDate: detail?.listingDate ?? "",
      note: detail
        ? `追蹤指數與上市日期來源：證交所 t187ap47_L 上市 ETF 基本資料彙總表（出表日期 ${basics?.tradeDate ?? "—"}）。`
        : "證交所 t187ap47_L 為上市 ETF 基本資料彙總表，上櫃 ETF 未涵蓋，追蹤指數名稱與上市日期缺資料。",
    },
    constituents: {
      dataDate: constDate,
      source: latestConst[0]?.source || "",
      count: latestConst.length,
      top10Weight:
        top10.length > 0
          ? round2(top10.reduce((s, r) => s + r.weight, 0))
          : null,
      top: top10.map((r) => ({
        code: r.constituentCode,
        name: r.constituentName,
        weight: round2(r.weight),
        industry: industryOf(r.constituentCode),
      })),
      industries,
      note:
        latestConst.length === 0
          ? "本站尚無這檔 ETF 的成分股快照（每月排程更新觀察名單 ETF 成分股，也可至持股頁按「更新成分股」），成分股缺資料。"
          : `成分股來源：${latestConst[0]?.source || "投信官網"}（資料日期 ${constDate}，本站每月更新快照）；權重為投信公布占基金淨資產比例。產業別依證交所／櫃買中心公司基本資料產業別歸類台股成分，海外股票與債券無官方產業別、另列一類。`,
    },
    dividends: {
      rows: allDivs.slice(0, 12),
      totalCount: allDivs.length,
      trailing12mCash,
      trailing12mCount: trailing.length,
      trailingYieldPct,
      frequencyLabel,
      note:
        allDivs.length === 0
          ? "Yahoo Finance 股利事件與行事曆除權息預告皆無這檔 ETF 的配息紀錄，配息缺資料。"
          : "歷次除息來源：Yahoo Finance chart 股利事件（證交所無歷次配息彙總來源；金額為 Yahoo 分割還原後數字，分割前的公告金額與此不同），未來日期為行事曆除權息預告（證交所／櫃買中心）。殖利率為推算值：近 12 個月已除息合計 ÷ 最新價，證交所無 ETF 官方殖利率彙總。",
    },
    nav: {
      current: current
        ? {
            date: current.date,
            time: current.time,
            price: current.price,
            estNav: current.estNav,
            premiumPct: current.premiumPct,
            prevNav: current.prevNav,
            units: current.units,
            unitsDelta: current.unitsDelta,
          }
        : null,
      history: navHistory,
      premiumAvg1y,
      premiumMax1y:
        premium1y.length > 0 ? round2(Math.max(...premium1y)) : null,
      premiumMin1y:
        premium1y.length > 0 ? round2(Math.min(...premium1y)) : null,
      note: isOtc
        ? "即時預估淨值與折溢價來源：證交所 MIS ETF 淨值揭露（投信盤中估算，非正式淨值）；證交所 e添富淨值走勢僅涵蓋上市 ETF，上櫃 ETF 歷史淨值缺資料。"
        : navHistory.length === 0
          ? "即時預估淨值與折溢價來源：證交所 MIS ETF 淨值揭露（投信盤中估算，非正式淨值）；證交所 e添富歷史淨值暫時無法取得，淨值走勢缺資料。"
          : "即時預估淨值與折溢價來源：證交所 MIS ETF 淨值揭露（投信盤中估算，非正式淨值）；淨值走勢與歷史折溢價來源：證交所 ETF e添富每日淨值（近三年）。折溢價＝（市價÷淨值−1）×100%，正值溢價、負值折價。",
    },
    performance: {
      indexName,
      benchmarkLabel: benchmark?.label ?? "",
      isTrackingIndex: benchmark?.isTrackingIndex ?? false,
      periods,
      note:
        etfSeries.dates.length === 0
          ? "Yahoo Finance 日線暫時無法取得，績效缺資料。"
          : benchmark == null
            ? "ETF 報酬為 Yahoo Finance 還原收盤（含配息再投資與分割調整，分割接縫已依整數倍率還原）；債券 ETF 追蹤指數無 Yahoo 歷史序列，與指數的差距缺資料，不以其他指數冒充。"
            : benchmark.isTrackingIndex
              ? `ETF 報酬為 Yahoo Finance 還原收盤（含配息再投資與分割調整，台幣計價）；追蹤指數報酬為 ${benchmark.label} 價格報酬（美元計價、未含息），兩者差距含匯率與配息口徑差異，不是純追蹤差距。歷史不足的期間以實際涵蓋年數標示。`
              : `ETF 報酬為 Yahoo Finance 還原收盤（含配息再投資與分割調整，分割接縫已依整數倍率還原）；追蹤指數${indexName ? `「${indexName}」` : ""}無 Yahoo 歷史序列，對照基準改用加權指數價格報酬（未含息），差距僅供對照、不是與追蹤指數的差距。歷史不足的期間以實際涵蓋年數標示。`,
    },
    fees: {
      managementFeePct: null,
      custodyFeePct: null,
      totalExpensePct: null,
      note: "證交所與 Yahoo Finance 皆無 ETF 經理費／保管費／總費用率彙總來源，本站缺資料，不以他欄冒充。約定費率（含規模級距）見各投信公開說明書「受益人應負擔費用」，實際已發生費用率見投信投顧公會「各項費用比率」；費用由基金資產負擔、已反映在淨值裡。",
    },
    tracking: {
      benchmarkLabel: benchmark?.label ?? "",
      isTrackingIndex: benchmark?.isTrackingIndex ?? false,
      difference1yPct: diff1y,
      errorAnnualizedPct: trackingError,
      windowDays: trackingWindowDays,
      note:
        benchmark == null
          ? "債券 ETF 追蹤指數無 Yahoo 歷史序列，追蹤誤差缺資料，不以其他指數冒充。"
          : trackingError == null
            ? `與${benchmark.label}可對齊的交易日不足（${trackingWindowDays} 日），追蹤誤差缺資料。`
            : `近似值：近一年 ETF 還原收盤（含息）與${benchmark.label}價格報酬的日報酬差異年化標準差（${trackingWindowDays} 個交易日）。正式追蹤誤差以基金淨值對追蹤指數計算，本站無逐日指數淨值序列，此為市價口徑近似${benchmark.isTrackingIndex ? "，且含匯率與配息口徑差異" : "，對照基準非追蹤指數"}。`,
    },
    scale: {
      currentYi: currentScaleYi,
      units,
      unitsDelta: current?.unitsDelta ?? null,
      unitsDeltaPct:
        current?.unitsDelta != null && units != null && units > 0
          ? round2((current.unitsDelta / units) * 10000) / 100
          : null,
      monthly,
      monthlyChangePct,
      note: isOtc
        ? "規模估算：已發行單位數 × 前日淨值（證交所 MIS ETF 淨值揭露）；單位數增減為較前一日的淨申購／買回。證交所 e添富月規模僅涵蓋上市 ETF，上櫃 ETF 規模變化歷史缺資料。"
        : monthly.length === 0
          ? "規模估算：已發行單位數 × 前日淨值（證交所 MIS ETF 淨值揭露）；單位數增減為較前一日的淨申購／買回。證交所 e添富月規模暫時無法取得，規模變化歷史缺資料。"
          : `目前規模來源：證交所 e添富資產規模${scaleMonthly.dataDate ? `（資料日期 ${scaleMonthly.dataDate}）` : ""}；月規模為 e添富近 12 個完整月份。單位數與增減來源：證交所 MIS ETF 淨值揭露，增減為較前一日的淨申購／買回。`,
    },
  };
}

// --- 同業比較 (focus page, added 2026-12-13) ------------------------------
// Peer comparison card in the 觀察名單深入區, shown only for a
// selected Taiwan ordinary share (ETFs never mount it client-side
// and return isEtf here as a belt-and-braces guard; US tickers have
// no 深入區 at all). Peers: 3–6 companies from the SAME market
// （上市/上櫃 never mixed), chosen business-model first — a curated
// subgroup per watchlist stock (晶圓代工/封測, IC 設計, 電子代工,
// 金控, 貨櫃航運, 散熱, 電源, 記憶體, 網通設備…) — with the
// official 證交所/櫃買產業別 shown per row; a watchlist stock
// without a curated subgroup falls back to same-industry,
// same-market companies ranked by market-cap closeness. Curated
// peers are validated at read time against the official company
// basic-data tables (t187ap03_L / mopsfin_t187ap03_O): a peer that
// is missing or has moved market is dropped and the card says so,
// then same-industry names fill back up to three when available.
// Peers are ordered by market-cap closeness to the target.
//
// Metrics reuse the existing loaders/store, nothing new is
// fetched except the company profiles (industry + shares
// outstanding, 12 h cache, the same endpoints fetchIndustryMap
// already reads): PE / PB / cash dividend yield from the BWIBBU
// store (listed ordinary shares only — OTC rows stay blank with
// the reason), latest monthly revenue + YoY from the revenue
// store (t187ap05_L / mopsfin_t187ap05_O), single-quarter gross
// margin / EPS for the last 12 stored quarters from the income
// store via deriveIncomeQuarters (the 基本面三圖 derivation —
// cumulative minus previous cumulative, null when the previous
// quarter is not stored, never cumulative-as-single), and market
// cap = shares outstanding × latest close (marketTableData's
// STOCK_DAY_ALL / TPEx daily-close table, Yahoo daily bars as the
// fallback when a code is missing there). Every metric carries
// its source and data date; a missing cell stays null with a
// reason, never zero-filled or guessed. Statistics (max / Q3 /
// median / Q1 / min, linear-interpolation quartiles, target +
// peers, missing values excluded) are computed for the comparable
// metrics only — revenue and market cap are listed without
// statistics, per the request. No buy/sell advice anywhere.

const peerStatOut = z.object({
  count: z.number(),
  max: z.number().nullable(),
  q3: z.number().nullable(),
  median: z.number().nullable(),
  q1: z.number().nullable(),
  min: z.number().nullable(),
});

const peerQuarterOut = z.object({
  year: z.number(),
  quarter: z.number(),
  label: z.string(),
  grossMarginPct: z.number().nullable(),
  grossMarginMissingReason: z.string(),
  epsSingle: z.number().nullable(),
  epsMissingReason: z.string(),
  reportDate: z.string(),
});

const peerRowOut = z.object({
  code: z.string(),
  name: z.string(),
  industryCode: z.string(),
  industryName: z.string(),
  isTarget: z.boolean(),
  pe: z.number().nullable(),
  peMissingReason: z.string(),
  pb: z.number().nullable(),
  pbMissingReason: z.string(),
  dividendYield: z.number().nullable(),
  dividendYieldMissingReason: z.string(),
  valuationDate: z.string(),
  revenueYi: z.number().nullable(),
  revenueYoyPct: z.number().nullable(),
  revenueYearMonth: z.string(),
  revenueReportDate: z.string(),
  revenueMissingReason: z.string(),
  marketCapYi: z.number().nullable(),
  close: z.number().nullable(),
  closeDate: z.string(),
  closeSource: z.string(),
  shares: z.number().nullable(),
  sharesDate: z.string(),
  marketCapMissingReason: z.string(),
  quarters: z.array(peerQuarterOut),
});

export const focusPeerComparisonResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  symbol: z.string(),
  name: z.string(),
  market: z.enum(["listed", "otc"]),
  isEtf: z.boolean(),
  industryCode: z.string(),
  industryName: z.string(),
  peerGroupLabel: z.string(),
  selectionNote: z.string(),
  quarters: z.array(
    z.object({
      year: z.number(),
      quarter: z.number(),
      label: z.string(),
    }),
  ),
  rows: z.array(peerRowOut),
  stats: z.object({
    pe: peerStatOut,
    pb: peerStatOut,
    dividendYield: peerStatOut,
    revenueYoyPct: peerStatOut,
    grossMarginByQuarter: z.array(
      z.object({ label: z.string(), stat: peerStatOut }),
    ),
    epsByQuarter: z.array(
      z.object({ label: z.string(), stat: peerStatOut }),
    ),
  }),
  sources: z.object({
    valuation: z.string(),
    revenue: z.string(),
    income: z.string(),
    marketCap: z.string(),
    industry: z.string(),
  }),
});

export type FocusPeerComparison = z.infer<typeof focusPeerComparisonResponse>;
type PeerStat = z.infer<typeof peerStatOut>;

/** Max / Q3 / median / Q1 / min over the non-null values.
 *  Quartiles use linear interpolation between closest ranks
 *  (the Excel QUARTILE.INC / numpy-default definition), stated
 *  on the card; the median is used, never the mean. */
function peerStats(values: Array<number | null>): PeerStat {
  const sorted = values
    .filter((v): v is number => v != null && Number.isFinite(v))
    .sort((a, b) => a - b);
  if (sorted.length === 0) {
    return { count: 0, max: null, q3: null, median: null, q1: null, min: null };
  }
  const quantile = (p: number): number => {
    const pos = (sorted.length - 1) * p;
    const lo = Math.floor(pos);
    const hi = Math.ceil(pos);
    const loVal = sorted[lo] ?? sorted[sorted.length - 1] ?? 0;
    const hiVal = sorted[hi] ?? loVal;
    return round2(loVal + (hiVal - loVal) * (pos - lo));
  };
  return {
    count: sorted.length,
    max: round2(sorted[sorted.length - 1] ?? 0),
    q3: quantile(0.75),
    median: quantile(0.5),
    q1: quantile(0.25),
    min: round2(sorted[0] ?? 0),
  };
}

/** Curated business-model peer subgroups for the watchlist's
 *  ordinary shares (verified 2026-12-13 against the official
 *  company tables: every peer below is in the same market as its
 *  target — e.g. 雙鴻 3324 / 頎邦 6147 / 欣銓 3264 / 威剛 3260 /
 *  新普 6121 are OTC and therefore never appear in a listed
 *  group). Three precise peers beat six padded ones; the card
 *  states the subgroup and shows each row's official industry. */
const PEER_GROUPS: Record<string, { label: string; peers: string[] }> = {
  "1101": { label: "水泥", peers: ["1102", "1104", "1103", "1110"] },
  "2884": {
    label: "金融控股",
    peers: ["2886", "2885", "2880", "2892", "2881"],
  },
  "2330": {
    label: "半導體製造（晶圓代工與封測）",
    peers: ["2303", "6770", "3711"],
  },
  "2454": { label: "IC 設計", peers: ["3443", "2379", "3034", "3661"] },
  "2317": {
    label: "電子代工（EMS）",
    peers: ["2382", "3231", "4938", "2356"],
  },
  "2382": {
    label: "電子代工與伺服器",
    peers: ["6669", "3231", "2317", "2356"],
  },
  "3231": {
    label: "電子代工（EMS）",
    peers: ["2382", "6669", "2317", "2356", "2324"],
  },
  "2303": {
    label: "半導體製造（晶圓代工與封測）",
    peers: ["2330", "6770", "3711"],
  },
  "2603": { label: "貨櫃航運與航運", peers: ["2615", "2609", "2606"] },
  "2881": {
    label: "金融控股",
    peers: ["2882", "2891", "2885", "2886", "2884"],
  },
  "2412": { label: "電信與網通", peers: ["3045", "4904", "3704"] },
  "6669": {
    label: "伺服器與電子代工",
    peers: ["2382", "3231", "2357", "2356"],
  },
  "3017": { label: "散熱", peers: ["3653", "2421", "6230"] },
  "2308": { label: "電源與電子零組件", peers: ["2301", "6282", "6412"] },
  "3711": {
    label: "半導體封測",
    peers: ["2449", "6239", "2441", "8150"],
  },
  "2408": { label: "記憶體", peers: ["2344", "2337", "6770"] },
  "7805": {
    label: "網通設備與數位雲端（上櫃）",
    peers: ["6245", "6263", "3558", "8099"],
  },
};

export async function loadFocusPeerComparison(
  ctx: Ctx,
  symbol: string,
): Promise<FocusPeerComparison> {
  const db = ctx.db<typeof schema>();
  const name = NAME_BY_SYMBOL.get(symbol) ?? symbol;
  const market: "listed" | "otc" = OTC_SYMBOLS.has(symbol)
    ? "otc"
    : "listed";
  const isEtf = /^00/.test(symbol);
  const emptyStats = {
    pe: peerStats([]),
    pb: peerStats([]),
    dividendYield: peerStats([]),
    revenueYoyPct: peerStats([]),
    grossMarginByQuarter: [],
    epsByQuarter: [],
  };
  const baseSources = {
    valuation:
      market === "otc"
        ? "本益比／股價淨值比／現金殖利率：證交所 BWIBBU 只含上市普通股，上櫃標的無此表，留空不補造。"
        : "本益比／股價淨值比／現金殖利率：證交所 BWIBBU（上市普通股），讀本站資料庫最新一期。",
    revenue:
      market === "otc"
        ? "月營收：櫃買中心 mopsfin_t187ap05_O，讀本站資料庫最新一月。"
        : "月營收：證交所 t187ap05_L，讀本站資料庫最新一月。",
    income:
      market === "otc"
        ? "單季毛利率／EPS：櫃買中心 mopsfin_t187ap06_O 綜合損益表，本季累計減上季累計推導（與基本面三圖同一口徑）。"
        : "單季毛利率／EPS：證交所 t187ap06_L 綜合損益表，本季累計減上季累計推導（與基本面三圖同一口徑）。",
    marketCap:
      "市值：已發行普通股數（公司基本資料 t187ap03）× 最新收盤價，單位億元。",
    industry:
      market === "otc"
        ? "產業別與股數：櫃買中心 mopsfin_t187ap03_O 公司基本資料。"
        : "產業別與股數：證交所 t187ap03_L 公司基本資料。",
  };
  if (isEtf) {
    return {
      ok: true,
      message: "ETF 不做同業比較",
      symbol,
      name,
      market,
      isEtf: true,
      industryCode: "",
      industryName: "",
      peerGroupLabel: "",
      selectionNote:
        "ETF 為受益憑證，沒有公司營運數據，本益比不適用，不顯示同業比較。",
      quarters: [],
      rows: [],
      stats: emptyStats,
      sources: baseSources,
    };
  }

  await syncLatestTwse(ctx);
  await syncFundamentals(ctx);

  const profiles = await fetchCompanyProfiles();
  const targetProfile = profiles.get(`${market}:${symbol}`);
  if (!targetProfile) {
    return {
      ok: false,
      message: "公司基本資料暫時無法取得，同業比較缺資料。",
      symbol,
      name,
      market,
      isEtf: false,
      industryCode: "",
      industryName: "",
      peerGroupLabel: "",
      selectionNote:
        "證交所／櫃買中心公司基本資料（產業別與股數）暫時抓不到，無法確認同業與市值，留空不猜。",
      quarters: [],
      rows: [],
      stats: emptyStats,
      sources: baseSources,
    };
  }

  // Latest closes for market caps and scale ranking, from the
  // existing whole-market daily-close loader (cached); a code
  // missing there falls back to Yahoo daily bars per code below.
  const table = await marketTableData(ctx, market).catch(() => null);
  const closeByCode = new Map<
    string,
    { close: number; date: string; source: string }
  >();
  if (table && table.rows.length > 0) {
    const source =
      market === "otc"
        ? "櫃買中心每日收盤行情"
        : "證交所 STOCK_DAY_ALL 每日收盤行情";
    for (const r of table.rows) {
      if (r.close > 0) {
        closeByCode.set(r.code, {
          close: r.close,
          date: table.tradeDate,
          source,
        });
      }
    }
  }
  const capOf = (p: CompanyProfile): number | null => {
    const c = closeByCode.get(p.code);
    if (!c || p.shares == null || p.shares <= 0) return null;
    return (p.shares * c.close) / 1e8;
  };
  const targetCap = capOf(targetProfile);
  const capDistance = (p: CompanyProfile): number => {
    const cap = capOf(p);
    if (cap == null || targetCap == null || cap <= 0 || targetCap <= 0) {
      return Number.POSITIVE_INFINITY;
    }
    return Math.abs(Math.log(cap / targetCap));
  };

  // Peer selection: curated business-model subgroup first,
  // validated against the official tables (same market only);
  // same-industry fill only when validation drops the group
  // below three, and as the whole rule when no subgroup exists.
  const curated = PEER_GROUPS[symbol];
  const dropped: string[] = [];
  let peerProfiles: CompanyProfile[] = [];
  if (curated) {
    for (const code of curated.peers) {
      const p = profiles.get(`${market}:${code}`);
      if (p && code !== symbol && !/^00/.test(code)) peerProfiles.push(p);
      else dropped.push(code);
    }
  }
  const sameIndustry = [...profiles.values()]
    .filter(
      (p) =>
        p.market === market &&
        p.code !== symbol &&
        !/^00/.test(p.code) &&
        p.industryCode === targetProfile.industryCode &&
        !peerProfiles.some((q) => q.code === p.code),
    )
    .sort((a, b) => capDistance(a) - capDistance(b));
  let filled = 0;
  if (!curated) {
    peerProfiles = sameIndustry.slice(0, 5);
  } else if (peerProfiles.length < 3) {
    const fill = sameIndustry.slice(0, 3 - peerProfiles.length);
    filled = fill.length;
    peerProfiles = [...peerProfiles, ...fill];
  }
  peerProfiles = peerProfiles
    .slice(0, 6)
    .sort((a, b) => capDistance(a) - capDistance(b));

  const peerGroupLabel = curated
    ? curated.label
    : `${targetProfile.industryName}同產業`;
  const marketLabel = market === "otc" ? "上櫃" : "上市";
  const selectionNote = [
    curated
      ? `同業以業務模式相近為先（${curated.label}），同為${marketLabel}、不跨上市／上櫃混比，依市值接近程度排序；官方產業別逐檔標示於公司名下方。`
      : `同業為同一證交所產業分類（${targetProfile.industryName}）、同為${marketLabel}，依市值接近程度取 ${peerProfiles.length} 家。`,
    dropped.length > 0
      ? `原訂同業 ${dropped.join("、")} 在${marketLabel}公司基本資料中查不到（可能已下市或換市場），未列入。`
      : "",
    filled > 0
      ? `同業不足 3 家，另以同產業、市值最接近的 ${filled} 家補足並同表標示產業別。`
      : "",
    peerProfiles.length < 3
      ? `同市場可比同業只有 ${peerProfiles.length} 家，寧可少列、不硬湊。`
      : "",
  ]
    .filter(Boolean)
    .join("");

  const codes = [symbol, ...peerProfiles.map((p) => p.code)];
  const profileByCode = new Map<string, CompanyProfile>([
    [symbol, targetProfile],
    ...peerProfiles.map((p) => [p.code, p] as const),
  ]);

  // Yahoo fallback closes for codes the exchange table missed
  // （證交所優先、Yahoo 備援；來源逐檔標示）.
  await Promise.all(
    codes
      .filter((code) => !closeByCode.has(code))
      .map(async (code) => {
        try {
          const bars = await fetchYearBars(
            `${code}${market === "otc" ? ".TWO" : ".TW"}`,
            "Asia/Taipei",
          );
          const last = bars[bars.length - 1];
          if (last && last.close > 0) {
            closeByCode.set(code, {
              close: last.close,
              date: last.date,
              source: "Yahoo Finance 日線（備援）",
            });
          }
        } catch {
          // stays missing; the cell shows the reason
        }
      }),
  );

  const [valuationRows, revenueRows, incomeRowsByCode] = await Promise.all([
    Promise.all(
      codes.map(async (code) => {
        if (market === "otc") return undefined;
        const rows = await db
          .select()
          .from(schema.twseValuationDaily)
          .where(eq(schema.twseValuationDaily.code, code))
          .orderBy(desc(schema.twseValuationDaily.date))
          .limit(1);
        return rows[0];
      }),
    ),
    Promise.all(
      codes.map(async (code) => {
        const rows = await db
          .select()
          .from(schema.twseRevenueMonthly)
          .where(
            and(
              eq(schema.twseRevenueMonthly.code, code),
              eq(schema.twseRevenueMonthly.market, market),
            ),
          )
          .orderBy(desc(schema.twseRevenueMonthly.yearMonth))
          .limit(1);
        return rows[0];
      }),
    ),
    Promise.all(
      codes.map(async (code) => {
        return db
          .select()
          .from(schema.fundIncomeQuarterly)
          .where(
            and(
              eq(schema.fundIncomeQuarterly.code, code),
              eq(schema.fundIncomeQuarterly.market, market),
            ),
          )
          .orderBy(
            asc(schema.fundIncomeQuarterly.year),
            asc(schema.fundIncomeQuarterly.quarter),
          );
      }),
    ),
  ]);

  // Quarter axis: the union of stored quarters across the group,
  // last 12 (近三年）; each row aligns to it with per-cell reasons.
  const quarterKeys = new Map<string, { year: number; quarter: number }>();
  for (const rows of incomeRowsByCode) {
    for (const r of rows) {
      quarterKeys.set(`${r.year}Q${r.quarter}`, {
        year: r.year,
        quarter: r.quarter,
      });
    }
  }
  const quarterAxis = [...quarterKeys.values()]
    .sort((a, b) => a.year - b.year || a.quarter - b.quarter)
    .slice(-12)
    .map((q) => ({
      ...q,
      label: `${String(q.year).slice(2)}Q${q.quarter}`,
    }));

  const rows: FocusPeerComparison["rows"] = codes.map((code, i) => {
    const profile = profileByCode.get(code) ?? targetProfile;
    const val = valuationRows[i];
    const rev = revenueRows[i];
    const incRows = incomeRowsByCode[i] ?? [];
    const derived = new Map(
      deriveIncomeQuarters(incRows).map((q) => [`${q.year}Q${q.quarter}`, q]),
    );
    const rawByQuarter = new Map(
      incRows.map((r) => [`${r.year}Q${r.quarter}`, r]),
    );
    const closeInfo = closeByCode.get(code);
    const marketCapYi =
      closeInfo && profile.shares != null && profile.shares > 0
        ? round2((profile.shares * closeInfo.close) / 1e8)
        : null;

    const valuationMissing =
      market === "otc"
        ? "上櫃無 BWIBBU 估值表"
        : "庫裡尚無估值資料";
    const quarters = quarterAxis.map((q) => {
      const key = `${q.year}Q${q.quarter}`;
      const raw = rawByQuarter.get(key);
      const d = derived.get(key);
      const industryType = raw?.industryType ?? "";
      const variantLabel =
        industryType in INCOME_VARIANT_LABEL
          ? INCOME_VARIANT_LABEL[industryType as IncomeVariant]
          : "";
      const grossMarginMissingReason =
        d?.grossMarginPct != null
          ? ""
          : !raw
            ? "庫裡尚無此季財報"
            : industryType !== "ci"
              ? `${variantLabel}無毛利欄位`
              : "缺上季累計，單季待回補";
      const epsMissingReason =
        d?.epsSingle != null
          ? ""
          : !raw
            ? "庫裡尚無此季財報"
            : raw.epsCum == null
              ? "財報未公布 EPS"
              : "缺上季累計，單季待回補";
      return {
        year: q.year,
        quarter: q.quarter,
        label: q.label,
        grossMarginPct: d?.grossMarginPct ?? null,
        grossMarginMissingReason,
        epsSingle: d?.epsSingle ?? null,
        epsMissingReason,
        reportDate: raw?.reportDate ?? "",
      };
    });

    // 金控/銀行業 are in the monthly-revenue table （金融保險業， net-
    // revenue basis); a missing row is a backfill/listing gap.
    const latestInc = incRows[incRows.length - 1];
    const revenueMissingReason = rev
      ? rev.revenueThousand == null
        ? "月營收表未公布營收"
        : ""
      : latestInc?.industryType === "fh" ||
          latestInc?.industryType === "basi"
        ? `${INCOME_VARIANT_LABEL[latestInc.industryType as IncomeVariant]}月營收（淨收益口徑）尚待回補`
        : "庫裡尚無月營收資料";

    return {
      code,
      name: profile.name,
      industryCode: profile.industryCode,
      industryName: profile.industryName,
      isTarget: code === symbol,
      pe: val?.pe != null ? round2(val.pe) : null,
      peMissingReason:
        val?.pe != null
          ? ""
          : val
            ? "證交所未公布（虧損股無本益比）"
            : valuationMissing,
      pb: val?.pb != null ? round2(val.pb) : null,
      pbMissingReason: val?.pb != null ? "" : val ? "證交所未公布" : valuationMissing,
      dividendYield:
        val?.dividendYield != null ? round2(val.dividendYield) : null,
      dividendYieldMissingReason:
        val?.dividendYield != null
          ? ""
          : val
            ? "證交所未公布"
            : valuationMissing,
      valuationDate: val?.date ?? "",
      revenueYi:
        rev?.revenueThousand != null
          ? round2(rev.revenueThousand / 100000)
          : null,
      revenueYoyPct: rev?.yoyPct != null ? round2(rev.yoyPct) : null,
      revenueYearMonth: rev?.yearMonth ?? "",
      revenueReportDate: rev?.reportDate ?? "",
      revenueMissingReason,
      marketCapYi,
      close: closeInfo?.close ?? null,
      closeDate: closeInfo?.date ?? "",
      closeSource: closeInfo?.source ?? "",
      shares: profile.shares,
      sharesDate: profile.reportDate,
      marketCapMissingReason:
        marketCapYi != null
          ? ""
          : profile.shares == null
            ? "公司基本資料無股數"
            : "收盤價暫時抓不到",
      quarters,
    };
  });

  const latestValuationDate =
    rows.map((r) => r.valuationDate).filter(Boolean).sort().at(-1) ?? "";
  const latestRevenueMonth =
    rows.map((r) => r.revenueYearMonth).filter(Boolean).sort().at(-1) ?? "";
  const latestQuarterLabel = quarterAxis.at(-1)?.label ?? "";
  const latestCloseDate =
    rows.map((r) => r.closeDate).filter(Boolean).sort().at(-1) ?? "";

  return {
    ok: true,
    message: "同業比較資料已載入",
    symbol,
    name: targetProfile.name,
    market,
    isEtf: false,
    industryCode: targetProfile.industryCode,
    industryName: targetProfile.industryName,
    peerGroupLabel,
    selectionNote,
    quarters: quarterAxis,
    rows,
    stats: {
      pe: peerStats(rows.map((r) => r.pe)),
      pb: peerStats(rows.map((r) => r.pb)),
      dividendYield: peerStats(rows.map((r) => r.dividendYield)),
      revenueYoyPct: peerStats(rows.map((r) => r.revenueYoyPct)),
      grossMarginByQuarter: quarterAxis.map((q, qi) => ({
        label: q.label,
        stat: peerStats(rows.map((r) => r.quarters[qi]?.grossMarginPct ?? null)),
      })),
      epsByQuarter: quarterAxis.map((q, qi) => ({
        label: q.label,
        stat: peerStats(rows.map((r) => r.quarters[qi]?.epsSingle ?? null)),
      })),
    },
    sources: {
      valuation:
        market === "otc"
          ? baseSources.valuation
          : `本益比／股價淨值比／現金殖利率：證交所 BWIBBU（上市普通股）${latestValuationDate ? `，資料日期 ${latestValuationDate}` : ""}，讀本站資料庫。`,
      revenue: `${baseSources.revenue.replace(/。$/, "")}${latestRevenueMonth ? `，資料年月 ${latestRevenueMonth}` : ""}；出表日期逐檔標示於營收下方。`,
      income: `${baseSources.income.replace(/。$/, "")}${latestQuarterLabel ? `，最新季別 ${latestQuarterLabel}` : ""}；本站已存 ${quarterAxis.length} 季（最新一季官方 OpenAPI＋公開資訊觀測站彙總表歷史回補，近三年最多 12 季）。`,
      marketCap: `市值：已發行普通股數（公司基本資料 t187ap03${targetProfile.reportDate ? `，出表日期 ${targetProfile.reportDate}` : ""}）× 最新收盤價${latestCloseDate ? `（${latestCloseDate}）` : ""}，單位億元；收盤價來源逐檔標示於市值下方。`,
      industry: baseSources.industry,
    },
  };
}

// --- 論點追蹤 (focus page, added 2026-12-13) ------------------------------
// 論點 card in the 觀察名單深入區, after the 同業比較 card (ETFs
// get the 策略論點 version — 配息穩定性 / 成分股變化 / 殖利率
// pillars instead of company-operation pillars; US tickers have
// no 深入區 and never call this). The thesis is the user's own
// judgement: rows exist only when the user saves them, an AI
// draft (draftThesisPillars) is returned unsaved for the user to
// edit and confirm. The only advice wording anywhere on the card
// is the 模擬交易建議 at its bottom — 模擬交易時建議買 when the
// pillars are majority 符合預期 and the invalidation condition
// is untriggered, 模擬交易時建議賣 when any pillar is 落後 or
// the invalidation condition is marked triggered, and no
// recommendation at all otherwise (no thesis / no pillars /
// majority not yet 符合預期）. It is derived deterministically
// from the scorecard, stored with date + basis in
// thesis_sim_recommendations for history, and is explicitly not
// advice for real holdings; no buy points or target prices.
// Linked metrics reuse the existing
// loaders client-side (getFocusTwseExtras / getFocusFundamentals /
// getFocusPeerComparison share their query caches with the cards
// above); this loader adds what those do not carry — the thesis
// rows themselves, catalyst events from the 行事曆 store
// (calendar_events for this symbol: 法說會 / 除權息 / 公司事件，
// upcoming plus the last 7 days so a just-passed event prompts an
// update), the statutory 月營收 / 財報申報期限 as dated
// catalysts, and for ETFs the 配息紀錄 (corporate_actions cash
// dividends accumulated from the calendar, merged with upcoming
// ex-dividend forecasts) and 成分股變化 (newest vs previous
// etf_constituents snapshot). Every number carries its source
// and data date; gaps stay null with a reason.

const thesisPillarOut = z.object({
  id: z.number(),
  // Client-generated pillar identity, round-tripped on save so a
  // blind re-send upserts instead of duplicating (migration 0051).
  clientKey: z.string().nullable(),
  title: z.string(),
  expectation: z.string(),
  currentStatus: z.string(),
  trend: z.enum(["on_track", "lagging", "watching"]),
});

const thesisUpdateOut = z.object({
  id: z.number(),
  pillarId: z.number().nullable(),
  pillarTitle: z.string(),
  date: z.string(),
  note: z.string(),
  impact: z.enum(["strengthen", "weaken", "neutral"]),
});

const thesisCatalystOut = z.object({
  id: z.number(),
  date: z.string(),
  endDate: z.string().nullable(),
  timeLabel: z.string(),
  title: z.string(),
  detail: z.string(),
  kind: z.string(),
  kindLabel: z.string(),
  source: z.string(),
  passed: z.boolean(),
});

export const focusThesisResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  symbol: z.string(),
  name: z.string(),
  isEtf: z.boolean(),
  today: z.string(),
  thesis: z
    .object({
      id: z.number(),
      statement: z.string(),
      keyAssumptions: z.string(),
      invalidation: z.string(),
      invalidationTriggered: z.boolean(),
      invalidationTriggeredDate: z.string().nullable(),
      catalysts: z.string(),
      confidence: z.enum(["high", "medium", "low"]),
      lastReviewedDate: z.string().nullable(),
      nextReviewDate: z.string().nullable(),
      createdAt: z.string(),
      updatedAt: z.string(),
    })
    .nullable(),
  pillars: z.array(thesisPillarOut),
  updates: z.array(thesisUpdateOut),
  ranges: z.array(
    z.object({ metricKey: z.string(), rangeText: z.string() }),
  ),
  catalysts: z.array(thesisCatalystOut),
  deadlines: z.array(
    z.object({ date: z.string(), label: z.string(), note: z.string() }),
  ),
  // 模擬交易建議 (card bottom): status buy/sell carries the exact
  // label 模擬交易時建議買 / 模擬交易時建議賣 plus its basis and
  // the date that recommendation was first stored; status none
  // carries the reason no recommendation is given yet.
  simRecommendation: z.object({
    status: z.enum(["buy", "sell", "none"]),
    label: z.string(),
    basis: z.string(),
    date: z.string().nullable(),
    reason: z.string(),
  }),
  simHistory: z.array(
    z.object({
      id: z.number(),
      date: z.string(),
      recommendation: z.enum(["buy", "sell"]),
      label: z.string(),
      basis: z.string(),
    }),
  ),
  etf: z
    .object({
      dividends: z.array(
        z.object({
          date: z.string(),
          amountPerShare: z.number().nullable(),
          upcoming: z.boolean(),
          source: z.string(),
        }),
      ),
      dividendNote: z.string(),
      trailing12mCash: z.number().nullable(),
      trailing12mCount: z.number(),
      recordFrom: z.string().nullable(),
      latestClose: z.number().nullable(),
      latestCloseDate: z.string(),
      trailingYieldPct: z.number().nullable(),
      yieldNote: z.string(),
      constituents: z.object({
        dataDate: z.string().nullable(),
        prevDataDate: z.string().nullable(),
        source: z.string(),
        count: z.number(),
        top: z.array(
          z.object({
            code: z.string(),
            name: z.string(),
            weight: z.number(),
          }),
        ),
        addedCount: z.number().nullable(),
        removedCount: z.number().nullable(),
        biggestChanges: z.array(
          z.object({
            code: z.string(),
            name: z.string(),
            fromWeight: z.number(),
            toWeight: z.number(),
          }),
        ),
        note: z.string(),
      }),
    })
    .nullable(),
});

export type FocusThesis = z.infer<typeof focusThesisResponse>;

const THESIS_CATALYST_KIND_LABEL: Record<string, string> = {
  exdiv: "除權息",
  conference: "法說會",
  company: "公司事件",
  announce: "公告",
  domestic: "國內市場",
  intl: "國際事件",
};

/** Statutory disclosure deadlines as dated catalysts: 月營收
 *  每月 10 日前公告；季報申報期限 Q1 5/15、Q2 8/14、Q3 11/14、
 *  年報 3/31（證交所／櫃買中心申報規定）. The next one of each
 *  from today (Asia/Taipei); ETFs have no 月營收／財報，so only
 *  the calendar events apply to them. */
function thesisDeadlines(
  today: string,
  isEtf: boolean,
): Array<{ date: string; label: string; note: string }> {
  if (isEtf) return [];
  const out: Array<{ date: string; label: string; note: string }> = [];
  const [y = 2026, m = 1] = today.split("-").map(Number);
  // Next monthly-revenue deadline: the 10th of this month if not
  // yet passed, else the 10th of next month. The revenue month
  // being reported is the month before the deadline month.
  const revDeadline =
    today <= `${y}-${String(m).padStart(2, "0")}-10`
      ? { y, m }
      : m === 12
        ? { y: y + 1, m: 1 }
        : { y, m: m + 1 };
  const revMonth =
    revDeadline.m === 1
      ? { y: revDeadline.y - 1, m: 12 }
      : { y: revDeadline.y, m: revDeadline.m - 1 };
  out.push({
    date: `${revDeadline.y}-${String(revDeadline.m).padStart(2, "0")}-10`,
    label: `月營收公布期限（${revMonth.y} 年 ${revMonth.m} 月營收）`,
    note: "上市／上櫃公司每月 10 日前公告上月營收（法定申報期限，實際公告日以公司公告為準）",
  });
  const quarters: Array<{ md: string; label: string }> = [
    { md: "03-31", label: "年報申報期限（前一年度）" },
    { md: "05-15", label: "第一季財報申報期限" },
    { md: "08-14", label: "第二季財報申報期限" },
    { md: "11-14", label: "第三季財報申報期限" },
  ];
  const nextQ =
    quarters.find((q) => today <= `${y}-${q.md}`) ??
    (quarters[0] ? { md: quarters[0].md, label: quarters[0].label } : null);
  if (nextQ) {
    const qYear = today <= `${y}-${nextQ.md}` ? y : y + 1;
    out.push({
      date: `${qYear}-${nextQ.md}`,
      label: nextQ.label,
      note: "季報／年報法定申報期限（實際公告日以公司公告為準，法說會日期見行事曆事件）",
    });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

const SIM_RECOMMENDATION_LABEL = {
  buy: "模擬交易時建議買",
  sell: "模擬交易時建議賣",
} as const;

type SimThesisInput = {
  id: number;
  symbol: string;
  invalidation: string;
  invalidationTriggered: boolean | number;
  invalidationTriggeredDate: string | null;
  lastReviewedDate: string | null;
  updatedAt: Date;
};
type SimPillarInput = {
  title: string;
  currentStatus: string;
  trend: "on_track" | "lagging" | "watching";
};
type SimComputed = {
  status: "buy" | "sell" | "none";
  label: string;
  basis: string;
  reason: string;
  pillarTotal: number;
  onTrackCount: number;
  laggingCount: number;
  watchingCount: number;
  invalidationTriggered: boolean;
};

function clipSimText(text: string, max: number): string {
  const t = text.trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

/** Deterministic 模擬交易建議 from the scorecard only: sell when
 *  the invalidation condition is marked triggered or any pillar
 *  is 落後； buy when pillars are majority 符合預期 and the
 *  invalidation condition is untriggered; otherwise none (no
 *  thesis, no pillars, or majority not yet 符合預期） with the
 *  reason stated. The basis names the driving pillar or the
 *  invalidation condition and carries the pillar counts with
 *  their source （論點評分卡） and scorecard date. */
function computeSimRecommendation(
  isEtf: boolean,
  thesis: SimThesisInput | null,
  pillars: SimPillarInput[],
): SimComputed {
  const title = isEtf ? "策略論點" : "論點";
  const onTrack = pillars.filter((p) => p.trend === "on_track");
  const lagging = pillars.filter((p) => p.trend === "lagging");
  const watching = pillars.filter((p) => p.trend === "watching");
  const counts = {
    pillarTotal: pillars.length,
    onTrackCount: onTrack.length,
    laggingCount: lagging.length,
    watchingCount: watching.length,
  };
  const triggered =
    thesis != null &&
    (thesis.invalidationTriggered === true ||
      thesis.invalidationTriggered === 1);
  if (!thesis) {
    return {
      status: "none",
      label: "",
      basis: "",
      reason: `尚無模擬交易建議：這檔還沒有${title}。先建立一句話論點、失效條件與支柱評分卡，建議會依評分卡狀態產生。`,
      ...counts,
      invalidationTriggered: false,
    };
  }
  const scorecardDate =
    thesis.lastReviewedDate ??
    tzDateIso(thesis.updatedAt.getTime() / 1000, "Asia/Taipei");
  const sourceText = `來源：${title}評分卡，${
    thesis.lastReviewedDate
      ? `最後檢視 ${scorecardDate}`
      : `論點更新 ${scorecardDate}`
  }`;
  const countsText = `支柱共 ${counts.pillarTotal} 條，符合預期 ${counts.onTrackCount} 條、落後 ${counts.laggingCount} 條、待觀察 ${counts.watchingCount} 條`;
  if (triggered) {
    return {
      status: "sell",
      label: SIM_RECOMMENDATION_LABEL.sell,
      basis: `失效條件「${clipSimText(thesis.invalidation, 120)}」已觸發（${
        thesis.invalidationTriggeredDate
          ? `觸發日期 ${thesis.invalidationTriggeredDate}，`
          : ""
      }使用者於${title}編輯標記）；${countsText}（${sourceText}）。`,
      reason: "",
      ...counts,
      invalidationTriggered: true,
    };
  }
  const firstLagging = lagging[0];
  if (firstLagging) {
    return {
      status: "sell",
      label: SIM_RECOMMENDATION_LABEL.sell,
      basis: `支柱「${firstLagging.title}」趨勢落後${
        firstLagging.currentStatus.trim()
          ? `（目前狀態：${clipSimText(firstLagging.currentStatus, 80)}）`
          : ""
      }${lagging.length > 1 ? `，另有 ${lagging.length - 1} 條支柱落後` : ""}；${countsText}（${sourceText}）。`,
      reason: "",
      ...counts,
      invalidationTriggered: false,
    };
  }
  if (pillars.length === 0) {
    return {
      status: "none",
      label: "",
      basis: "",
      reason: `尚無模擬交易建議：${title}尚無支柱。點「編輯論點」補上支柱並標趨勢（符合預期／落後／待觀察），建議會依評分卡狀態產生。`,
      ...counts,
      invalidationTriggered: false,
    };
  }
  if (onTrack.length * 2 > pillars.length) {
    return {
      status: "buy",
      label: SIM_RECOMMENDATION_LABEL.buy,
      basis: `支柱多數符合預期（${onTrack.map((p) => p.title).join("、")}），且失效條件未觸發；${countsText}（${sourceText}）。`,
      reason: "",
      ...counts,
      invalidationTriggered: false,
    };
  }
  return {
    status: "none",
    label: "",
    basis: "",
    reason: `尚無模擬交易建議：${countsText}，支柱尚未多數符合預期，且失效條件未觸發（${sourceText}）。`,
    ...counts,
    invalidationTriggered: false,
  };
}

/** Compute the current 模擬交易建議 and append it to
 *  thesis_sim_recommendations when it (or its basis) changed
 *  since the newest stored row, so the card can show history.
 *  Called on thesis save (scorecard update) and on read (first
 *  read backfills theses that predate the table; identical
 *  repeats never re-store). */
export async function recordSimRecommendation(
  ctx: Ctx,
  isEtf: boolean,
  thesis: SimThesisInput | null,
  pillars: SimPillarInput[],
): Promise<{
  current: FocusThesis["simRecommendation"];
  history: FocusThesis["simHistory"];
}> {
  const computed = computeSimRecommendation(isEtf, thesis, pillars);
  if (!thesis) {
    return {
      current: {
        status: computed.status,
        label: computed.label,
        basis: computed.basis,
        date: null,
        reason: computed.reason,
      },
      history: [],
    };
  }
  const db = ctx.db<typeof schema>();
  const loadHistory = () =>
    db
      .select()
      .from(schema.thesisSimRecommendations)
      .where(eq(schema.thesisSimRecommendations.thesisId, thesis.id))
      .orderBy(
        desc(schema.thesisSimRecommendations.date),
        desc(schema.thesisSimRecommendations.id),
      )
      .limit(30);
  let rows = await loadHistory();
  let currentDate: string | null = null;
  if (computed.status !== "none") {
    const latest = rows[0] ?? null;
    if (
      latest &&
      latest.recommendation === computed.status &&
      latest.basis === computed.basis
    ) {
      currentDate = latest.date;
    } else {
      const today = taipeiNowParts().today;
      // Unique index (thesis_id, date, recommendation, basis) +
      // onConflictDoNothing: a concurrent caller (read path vs
      // save path) that computed the same recommendation today
      // cannot double-insert; the re-read below sees its row.
      await db
        .insert(schema.thesisSimRecommendations)
        .values({
          thesisId: thesis.id,
          symbol: thesis.symbol,
          date: today,
          recommendation: computed.status,
          basis: computed.basis,
          pillarTotal: computed.pillarTotal,
          onTrackCount: computed.onTrackCount,
          laggingCount: computed.laggingCount,
          watchingCount: computed.watchingCount,
          invalidationTriggered: computed.invalidationTriggered ? 1 : 0,
          createdAt: new Date(),
        })
        .onConflictDoNothing();
      currentDate = today;
      rows = await loadHistory();
    }
  }
  return {
    current: {
      status: computed.status,
      label: computed.label,
      basis: computed.basis,
      date: currentDate,
      reason: computed.reason,
    },
    history: rows.map((r) => ({
      id: r.id,
      date: r.date,
      recommendation: r.recommendation,
      label: SIM_RECOMMENDATION_LABEL[r.recommendation],
      basis: r.basis,
    })),
  };
}

export async function loadFocusThesis(
  ctx: Ctx,
  symbol: string,
): Promise<FocusThesis> {
  const db = ctx.db<typeof schema>();
  const name = NAME_BY_SYMBOL.get(symbol) ?? symbol;
  const isEtf = /^00/.test(symbol);
  const today = taipeiNowParts().today;

  const thesisRows = await db
    .select()
    .from(schema.theses)
    .where(
      and(
        eq(schema.theses.symbol, symbol),
        isNull(schema.theses.deletedAt),
      ),
    )
    .limit(1);
  const thesis = thesisRows[0] ?? null;

  const [pillarRows, updateRows, rangeRows] = thesis
    ? await Promise.all([
        db
          .select()
          .from(schema.thesisPillars)
          .where(eq(schema.thesisPillars.thesisId, thesis.id))
          .orderBy(
            asc(schema.thesisPillars.sortOrder),
            asc(schema.thesisPillars.id),
          ),
        db
          .select()
          .from(schema.thesisUpdates)
          .where(eq(schema.thesisUpdates.thesisId, thesis.id))
          .orderBy(
            desc(schema.thesisUpdates.date),
            desc(schema.thesisUpdates.id),
          ),
        db
          .select()
          .from(schema.thesisMetricRanges)
          .where(eq(schema.thesisMetricRanges.thesisId, thesis.id)),
      ])
    : [[], [], []];
  const pillarTitleById = new Map(pillarRows.map((p) => [p.id, p.title]));

  // Catalysts from the 行事曆 store: this symbol's events, upcoming
  // plus those that ended within the last 7 days (the calendar's
  // retention window) so a just-passed 法說／除權息 prompts an
  // update entry. Market-wide events stay on the 行事曆 page.
  const calRows = await db
    .select()
    .from(schema.calendarEvents)
    .where(eq(schema.calendarEvents.symbol, symbol))
    .orderBy(asc(schema.calendarEvents.date), asc(schema.calendarEvents.id));
  const catalysts = calRows
    .filter((r) => (r.endDate ?? r.date) >= addDaysIso(today, -7))
    .map((r) => ({
      id: r.id,
      date: r.date,
      endDate: r.endDate,
      timeLabel: r.timeLabel,
      title: r.title,
      detail: r.detail,
      kind: r.kind,
      kindLabel: THESIS_CATALYST_KIND_LABEL[r.kind] ?? r.kind,
      source: r.source,
      passed: (r.endDate ?? r.date) < today,
    }));

  let etf: FocusThesis["etf"] = null;
  if (isEtf) {
    // 配息紀錄： past cash dividends accumulated in
    // corporate_actions (from the calendar's ex-dividend records)
    // merged with upcoming calendar ex-dividend forecasts; the
    // same date never counts twice.
    const [corpRows, closeRows, constRows] = await Promise.all([
      db
        .select()
        .from(schema.corporateActions)
        .where(
          and(
            eq(schema.corporateActions.symbol, symbol),
            eq(schema.corporateActions.kind, "cash_dividend"),
          ),
        )
        .orderBy(asc(schema.corporateActions.actionDate)),
      db
        .select()
        .from(schema.twseDailyBars)
        .where(eq(schema.twseDailyBars.code, symbol))
        .orderBy(desc(schema.twseDailyBars.date))
        .limit(1),
      // Only the newest snapshot and the one before it are
      // compared below, so resolve those two dataDates in SQL
      // first instead of pulling every stored snapshot for this
      // ETF (snapshots accumulate monthly and old ones are
      // never deleted).
      (async () => {
        const dateRows = await db
          .select({ dataDate: schema.etfConstituents.dataDate })
          .from(schema.etfConstituents)
          .where(eq(schema.etfConstituents.etfCode, symbol))
          .groupBy(schema.etfConstituents.dataDate)
          .orderBy(desc(schema.etfConstituents.dataDate))
          .limit(2);
        if (dateRows.length === 0) return [];
        return db
          .select()
          .from(schema.etfConstituents)
          .where(
            and(
              eq(schema.etfConstituents.etfCode, symbol),
              inArray(
                schema.etfConstituents.dataDate,
                dateRows.map((r) => r.dataDate),
              ),
            ),
          )
          .orderBy(desc(schema.etfConstituents.dataDate), asc(schema.etfConstituents.id));
      })(),
    ]);
    const divByDate = new Map<
      string,
      {
        date: string;
        amountPerShare: number | null;
        upcoming: boolean;
        source: string;
      }
    >();
    for (const r of corpRows) {
      if (r.cashAmount == null || r.cashAmount <= 0) continue;
      divByDate.set(r.actionDate, {
        date: r.actionDate,
        amountPerShare: r.cashAmount,
        upcoming: r.actionDate > today,
        source: r.source || "行事曆除權息紀錄（本站累積）",
      });
    }
    for (const r of calRows) {
      if (r.kind !== "exdiv" || divByDate.has(r.date)) continue;
      if (r.title.includes("發放")) continue;
      if (!r.title.includes("除息") && !r.title.includes("除權息")) continue;
      // An announced ex-dividend date whose amount is not yet
      // published still lists, with the amount left null.
      const mm = r.detail.match(/NT\$\s*([0-9]+(?:\.[0-9]+)?)/);
      const parsed = mm?.[1] ? Number.parseFloat(mm[1]) : null;
      const amount =
        parsed != null && Number.isFinite(parsed) && parsed > 0
          ? parsed
          : null;
      divByDate.set(r.date, {
        date: r.date,
        amountPerShare: amount,
        upcoming: r.date > today,
        source: r.source || "證交所／櫃買中心除權息預告（行事曆）",
      });
    }
    const dividends = [...divByDate.values()].sort((a, b) =>
      b.date.localeCompare(a.date),
    );
    const pastDivs = dividends.filter((d) => !d.upcoming);
    const recordFrom =
      pastDivs.length > 0
        ? (pastDivs[pastDivs.length - 1]?.date ?? null)
        : null;
    const yearAgo = addDaysIso(today, -365);
    const trailing = pastDivs.filter(
      (d) => d.date > yearAgo && d.amountPerShare != null,
    );
    const trailing12mCash =
      trailing.length > 0
        ? round2(
            trailing.reduce((s, d) => s + (d.amountPerShare ?? 0), 0),
          )
        : null;
    const latestClose = closeRows[0]?.close ?? null;
    const latestCloseDate = closeRows[0]?.date ?? "";
    const trailingYieldPct =
      trailing12mCash != null && latestClose != null && latestClose > 0
        ? round2((trailing12mCash / latestClose) * 100)
        : null;
    const coversFullYear = recordFrom != null && recordFrom <= yearAgo;

    // 成分股變化： newest snapshot vs the previous stored one.
    const dates = [...new Set(constRows.map((r) => r.dataDate))].sort(
      (a, b) => b.localeCompare(a),
    );
    const latestDate = dates[0] ?? null;
    const prevDate = dates[1] ?? null;
    const latestRows = latestDate
      ? constRows.filter((r) => r.dataDate === latestDate)
      : [];
    const prevRows = prevDate
      ? constRows.filter((r) => r.dataDate === prevDate)
      : [];
    const prevByCode = new Map(prevRows.map((r) => [r.constituentCode, r]));
    const latestCodes = new Set(latestRows.map((r) => r.constituentCode));
    const changes = prevDate
      ? latestRows
          .filter((r) => prevByCode.has(r.constituentCode))
          .map((r) => ({
            code: r.constituentCode,
            name: r.constituentName,
            fromWeight: prevByCode.get(r.constituentCode)?.weight ?? 0,
            toWeight: r.weight,
          }))
          .filter((c) => Math.abs(c.toWeight - c.fromWeight) >= 0.01)
          .sort(
            (a, b) =>
              Math.abs(b.toWeight - b.fromWeight) -
              Math.abs(a.toWeight - a.fromWeight),
          )
          .slice(0, 3)
      : [];

    etf = {
      dividends: dividends.slice(0, 12),
      dividendNote:
        dividends.length === 0
          ? "本站尚無這檔 ETF 的除息紀錄（行事曆除權息預告與本站累積紀錄皆無），配息缺資料。"
          : `除息紀錄來源：行事曆除權息預告（證交所／櫃買中心）與本站累積的 corporate_actions 紀錄${recordFrom ? `，本站紀錄自 ${recordFrom} 起` : ""}；未來日期為已宣告預告。`,
      trailing12mCash,
      trailing12mCount: trailing.length,
      recordFrom,
      latestClose,
      latestCloseDate,
      trailingYieldPct,
      yieldNote:
        trailingYieldPct == null
          ? "近 12 個月除息或最新收盤價缺資料，殖利率無法推算（證交所 BWIBBU 殖利率表只含上市普通股，ETF 無官方彙總值，不以他欄冒充）。"
          : `推算值：近 12 個月已除息合計 ${trailing12mCash} 元 ÷ 最新收盤 ${latestClose} 元（${latestCloseDate}，證交所日線本站庫存）。證交所 BWIBBU 只含上市普通股，ETF 無官方殖利率彙總，此為本站依除息紀錄推算${coversFullYear ? "" : `；本站除息紀錄自 ${recordFrom} 起、未滿 12 個月，推算值會低估，僅供對照`}。`,
      constituents: {
        dataDate: latestDate,
        prevDataDate: prevDate,
        source: latestRows[0]?.source || "",
        count: latestRows.length,
        top: [...latestRows]
          .sort((a, b) => b.weight - a.weight)
          .slice(0, 5)
          .map((r) => ({
            code: r.constituentCode,
            name: r.constituentName,
            weight: r.weight,
          })),
        addedCount: prevDate
          ? latestRows.filter((r) => !prevByCode.has(r.constituentCode))
              .length
          : null,
        removedCount: prevDate
          ? prevRows.filter((r) => !latestCodes.has(r.constituentCode))
              .length
          : null,
        biggestChanges: changes,
        note:
          latestDate == null
            ? "本站尚無這檔 ETF 的成分股快照（每月排程更新觀察名單 16 檔 ETF），成分股缺資料。"
            : prevDate == null
              ? `成分股快照僅一期（${latestDate}），變化需下一期快照累積後才算得出來。`
              : `成分股快照 ${prevDate} → ${latestDate} 兩期對照（來源：${latestRows[0]?.source || "投信官網"}，持股健檢每月更新）。`,
      },
    };
  }

  const sim = await recordSimRecommendation(ctx, isEtf, thesis, pillarRows);

  return {
    ok: true,
    message: thesis ? "論點已載入" : "尚無論點",
    symbol,
    name,
    isEtf,
    today,
    thesis: thesis
      ? {
          id: thesis.id,
          statement: thesis.statement,
          keyAssumptions: thesis.keyAssumptions,
          invalidation: thesis.invalidation,
          invalidationTriggered: thesis.invalidationTriggered === 1,
          invalidationTriggeredDate: thesis.invalidationTriggeredDate,
          catalysts: thesis.catalysts,
          confidence: thesis.confidence,
          lastReviewedDate: thesis.lastReviewedDate,
          nextReviewDate: thesis.nextReviewDate,
          createdAt: thesis.createdAt.toISOString(),
          updatedAt: thesis.updatedAt.toISOString(),
        }
      : null,
    pillars: pillarRows.map((p) => ({
      id: p.id,
      clientKey: p.clientKey,
      title: p.title,
      expectation: p.expectation,
      currentStatus: p.currentStatus,
      trend: p.trend,
    })),
    updates: updateRows.map((u) => ({
      id: u.id,
      pillarId: u.pillarId,
      pillarTitle:
        u.pillarId != null ? (pillarTitleById.get(u.pillarId) ?? "") : "",
      date: u.date,
      note: u.note,
      impact: u.impact,
    })),
    ranges: rangeRows.map((r) => ({
      metricKey: r.metricKey,
      rangeText: r.rangeText,
    })),
    catalysts,
    deadlines: thesisDeadlines(today, isEtf),
    simRecommendation: sim.current,
    simHistory: sim.history,
    etf,
  };
}

export const thesisWriteResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
});

export const thesisDateField = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "日期格式需為 YYYY-MM-DD")
  .nullable();

// --- 財報短評 (focus page, added 2026-12-13) ------------------------------
// 財報短評 card in the 觀察名單深入區, right after the 基本面三圖
// (ordinary shares only — ETFs have no 季報 and never mount the
// card; US tickers have no 深入區). After a quarter is published
// the card prompts 「財報已公布，可產生短評」 (latest stored
// quarter has no commentary yet, or its numbers changed since the
// last one; a passed 行事曆 財報/法說 event for the symbol is
// named in the prompt when the calendar holds one) and the user
// presses the button — nothing is generated automatically. The
// commentary is ≤300 字 in three sections （變了什麼 /
// 與預期差在哪 / 接下來看什麼）, written by ctx.inference — the
// same mechanism as 問一問 — over facts gathered ONLY from the
// 基本面三圖 loader (loadFocusFundamentals: single-quarter gross
// margin / EPS derived cumulative-minus-previous-cumulative,
// null when the previous quarter is not stored; latest monthly
// revenue + YoY; previous-quarter / year-ago-quarter /
// previous-month comparisons when those periods are stored) and
// the 行事曆 store. Every number in the text must already appear
// in the facts (askAnswerNumbersOk, shared with 問一問）; on
// mismatch, advice-like wording, over-length, or AI failure the
// deterministic fact draft is stored instead. The Space holds no
// analyst-consensus （法人預期） data, so 與預期差在哪 says so
// plainly instead of inventing an expectation. Stored in
// earnings_commentaries with the fact lines, sources and a
// numbers snapshot; the card shows the newest plus history.
// After generating, the client prompts the user to check the
// 論點 card's 評分卡 and refreshes the 同業比較 card only when
// the numbers snapshot actually changed. No buy/sell advice, no
// buy points, no target prices, no price predictions.

const earningsCommentaryOut = z.object({
  id: z.number(),
  year: z.number(),
  quarter: z.number(),
  label: z.string(),
  changed: z.string(),
  vsExpectation: z.string(),
  watchNext: z.string(),
  facts: z.array(z.string()),
  sources: z.array(
    z.object({ label: z.string(), date: z.string().nullable() }),
  ),
  dataDate: z.string().nullable(),
  reportDate: z.string(),
  aiOk: z.boolean(),
  createdAt: z.string(),
});

type EarningsCommentaryOut = z.infer<typeof earningsCommentaryOut>;

export const earningsCommentaryCardResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  symbol: z.string(),
  name: z.string(),
  isEtf: z.boolean(),
  today: z.string(),
  latestYear: z.number().nullable(),
  latestQuarter: z.number().nullable(),
  latestLabel: z.string().nullable(),
  reportDate: z.string(),
  canGenerate: z.boolean(),
  needsCommentary: z.boolean(),
  promptText: z.string(),
  calendarEvent: z
    .object({
      date: z.string(),
      title: z.string(),
      kindLabel: z.string(),
      passed: z.boolean(),
      source: z.string(),
    })
    .nullable(),
  latest: earningsCommentaryOut.nullable(),
  history: z.array(earningsCommentaryOut),
});

export type EarningsCommentaryCard = z.infer<typeof earningsCommentaryCardResponse>;

export const earningsCommentaryGenerateResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  commentary: earningsCommentaryOut.nullable(),
  // True when the numbers behind this commentary differ from the
  // previous one (or it is the first) — the client then refreshes
  // the 同業比較 card; unchanged numbers leave it alone.
  refreshPeer: z.boolean(),
  // True after a successful generation: the client prompts the
  // user to check whether the 論點評分卡 needs updating.
  thesisPrompt: z.boolean(),
});

type EarningsSnapshot = {
  year: number | null;
  quarter: number | null;
  grossMarginPct: number | null;
  epsSingle: number | null;
  epsCum: number | null;
  cumGrossMarginPct: number | null;
  reportDate: string;
  revenueYearMonth: string | null;
  revenueYi: number | null;
  revenueYoyPct: number | null;
};

/** Quarter-scoped part of the snapshot: decides whether the
 *  latest published quarter still needs a commentary. Monthly
 *  revenue moving on its own does not re-prompt. */
function earningsQuarterKey(s: EarningsSnapshot): string {
  return JSON.stringify([
    s.year,
    s.quarter,
    s.grossMarginPct,
    s.epsSingle,
    s.epsCum,
    s.cumGrossMarginPct,
    s.reportDate,
  ]);
}

type EarningsFacts = {
  facts: string[];
  sources: Array<{ label: string; date: string | null }>;
  dataDate: string | null;
  snapshot: EarningsSnapshot;
  latestYear: number | null;
  latestQuarter: number | null;
  latestLabel: string | null;
  reportDate: string;
  calendarEvent: EarningsCommentaryCard["calendarEvent"];
  draft: { changed: string; vsExpectation: string; watchNext: string };
};

async function buildEarningsFacts(
  ctx: Ctx,
  symbol: string,
): Promise<EarningsFacts> {
  const db = ctx.db<typeof schema>();
  const name = NAME_BY_SYMBOL.get(symbol) ?? symbol;
  const today = taipeiNowParts().today;
  const fund = await loadFocusFundamentals(ctx, symbol);
  const inc = fund.income;
  const rev = fund.revenue;

  const fmtGm = (v: number) => `${v.toFixed(1)}%`;
  const fmtEps = (v: number) => `${v.toFixed(2)} 元`;
  const fmtRevenueYi = (v: number) =>
    `${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} 億元`;
  const fmtYoy = (v: number) =>
    `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(1)}%`;

  const quarters = inc.quarters;
  const latestQ = quarters[quarters.length - 1] ?? null;
  const quarterAt = (year: number, quarter: number) =>
    quarters.find((q) => q.year === year && q.quarter === quarter) ?? null;
  const prevQ = latestQ
    ? latestQ.quarter === 1
      ? quarterAt(latestQ.year - 1, 4)
      : quarterAt(latestQ.year, latestQ.quarter - 1)
    : null;
  const yoyQ = latestQ ? quarterAt(latestQ.year - 1, latestQ.quarter) : null;

  const revPoints = [...rev.points].sort(
    (a, b) => a.year - b.year || a.month - b.month,
  );
  const latestRev = revPoints[revPoints.length - 1] ?? null;
  const revAt = (year: number, month: number) =>
    revPoints.find((p) => p.year === year && p.month === month) ?? null;
  const prevRev = latestRev
    ? latestRev.month === 1
      ? revAt(latestRev.year - 1, 12)
      : revAt(latestRev.year, latestRev.month - 1)
    : null;
  const yoyRev = latestRev ? revAt(latestRev.year - 1, latestRev.month) : null;

  // 財報事件 from the 行事曆 store: this symbol's 法說會 / 財報
  // events (the calendar retains passed events for 7 days). The
  // most recent passed one wins; otherwise the next upcoming.
  const calRows = await db
    .select()
    .from(schema.calendarEvents)
    .where(eq(schema.calendarEvents.symbol, symbol))
    .orderBy(asc(schema.calendarEvents.date), asc(schema.calendarEvents.id));
  const earningsEvents = calRows.filter(
    (r) =>
      r.kind === "conference" ||
      r.title.includes("財報") ||
      r.title.includes("法說"),
  );
  const passedEvents = earningsEvents.filter(
    (r) => (r.endDate ?? r.date) < today,
  );
  const upcomingEvents = earningsEvents.filter(
    (r) => (r.endDate ?? r.date) >= today,
  );
  const calPick =
    passedEvents[passedEvents.length - 1] ?? upcomingEvents[0] ?? null;
  const calendarEvent = calPick
    ? {
        date: calPick.date,
        title: calPick.title,
        kindLabel:
          THESIS_CATALYST_KIND_LABEL[calPick.kind] ?? calPick.kind,
        passed: (calPick.endDate ?? calPick.date) < today,
        source: calPick.source,
      }
    : null;

  const facts: string[] = [];
  const sources: EarningsFacts["sources"] = [];

  if (latestQ) {
    facts.push(
      `${name}（${symbol}）最新財報季別 ${latestQ.label}（${latestQ.year} 年第 ${latestQ.quarter} 季），綜合損益表出表日期 ${inc.reportDate || "查不到"}。${inc.sourceNote}。`,
    );
    sources.push({
      label: inc.sourceNote.replace(/^資料來源：/, ""),
      date: inc.reportDate || null,
    });
    // 單季毛利率 + 上季 / 去年同期比較 (stored periods only).
    if (latestQ.grossMarginPct != null) {
      const parts = [`${latestQ.label} 單季毛利率 ${fmtGm(latestQ.grossMarginPct)}`];
      parts.push(
        prevQ?.grossMarginPct != null
          ? `上季（${prevQ.label}）${fmtGm(prevQ.grossMarginPct)}`
          : "上季單季毛利率查不到（本站尚未存入）",
      );
      parts.push(
        yoyQ?.grossMarginPct != null
          ? `去年同期（${yoyQ.label}）${fmtGm(yoyQ.grossMarginPct)}`
          : "去年同期單季毛利率查不到（本站尚未存入）",
      );
      facts.push(`${parts.join("；")}。`);
    } else {
      facts.push(
        `${latestQ.label} 單季毛利率查不到：${inc.grossMarginNote || "單季數值待累積。"}${inc.latestCumGrossMarginPct != null ? `累計毛利率（年初至該季底）${fmtGm(inc.latestCumGrossMarginPct)}，僅供對照、不是單季毛利率。` : ""}`,
      );
    }
    // 單季 EPS + 上季 / 去年同期比較，累計另行標示.
    if (latestQ.epsSingle != null) {
      const parts = [`${latestQ.label} 單季 EPS ${fmtEps(latestQ.epsSingle)}`];
      parts.push(
        prevQ?.epsSingle != null
          ? `上季（${prevQ.label}）${fmtEps(prevQ.epsSingle)}`
          : "上季單季 EPS 查不到（本站尚未存入）",
      );
      parts.push(
        yoyQ?.epsSingle != null
          ? `去年同期（${yoyQ.label}）${fmtEps(yoyQ.epsSingle)}`
          : "去年同期單季 EPS 查不到（本站尚未存入）",
      );
      if (latestQ.epsCum != null) {
        parts.push(`累計 EPS（年初至該季底）${fmtEps(latestQ.epsCum)}`);
      }
      facts.push(`${parts.join("；")}。`);
    } else {
      facts.push(
        `${latestQ.label} 單季 EPS 查不到：${inc.epsNote || "單季數值待累積。"}${latestQ.epsCum != null ? `累計 EPS（年初至該季底）${fmtEps(latestQ.epsCum)}，僅供對照、不是單季 EPS。` : ""}`,
      );
    }
  } else {
    facts.push(
      `${name}（${symbol}）財報查不到：${inc.epsNote || "庫裡尚無此檔財報資料（背景同步中），缺資料。"}`,
    );
  }

  if (latestRev && rev.latestYearMonth) {
    const parts = [
      `最新月營收 ${rev.latestYearMonth}：${latestRev.revenueYi != null ? fmtRevenueYi(latestRev.revenueYi) : "查不到"}，年增率 ${latestRev.yoyPct != null ? fmtYoy(latestRev.yoyPct) : "查不到"}（官方公布值）`,
    ];
    parts.push(
      prevRev?.revenueYi != null
        ? `上月（${prevRev.year}-${String(prevRev.month).padStart(2, "0")}）${fmtRevenueYi(prevRev.revenueYi)}`
        : "上月營收查不到（本站尚未存入）",
    );
    parts.push(
      yoyRev?.revenueYi != null
        ? `去年同月（${yoyRev.year}-${String(yoyRev.month).padStart(2, "0")}）${fmtRevenueYi(yoyRev.revenueYi)}`
        : "去年同月營收查不到（本站尚未存入）",
    );
    facts.push(
      `${parts.join("；")}。${rev.sourceNote}，出表日期 ${rev.reportDate || "查不到"}。`,
    );
    sources.push({
      label: rev.sourceNote.replace(/^資料來源：/, ""),
      date: rev.reportDate || rev.latestYearMonth,
    });
  } else {
    facts.push(`月營收查不到：${rev.missingNote || "庫裡尚無此檔月營收資料，缺資料。"}`);
  }

  facts.push(
    "法人預期（市場共識）查不到：本站沒有法人預期資料，無法判斷實際數字與市場預期的差距，不猜。",
  );
  if (calendarEvent) {
    facts.push(
      `行事曆財報事件：${calendarEvent.date} ${calendarEvent.title}（${calendarEvent.kindLabel}，${calendarEvent.passed ? "已舉行" : "即將舉行"}，來源：${calendarEvent.source || "行事曆"}）。`,
    );
    sources.push({
      label: `行事曆（${calendarEvent.kindLabel}）`,
      date: calendarEvent.date,
    });
  }
  facts.push(
    `本站已存財報 ${inc.storedQuarters} 季、月營收 ${rev.storedMonths} 個月（近三年歷史由公開資訊觀測站彙總表回補），未存入的期間一律查不到。`,
  );

  const snapshot: EarningsSnapshot = {
    year: latestQ?.year ?? null,
    quarter: latestQ?.quarter ?? null,
    grossMarginPct: latestQ?.grossMarginPct ?? null,
    epsSingle: latestQ?.epsSingle ?? null,
    epsCum: latestQ?.epsCum ?? null,
    cumGrossMarginPct: inc.latestCumGrossMarginPct,
    reportDate: inc.reportDate,
    revenueYearMonth: rev.latestYearMonth,
    revenueYi: latestRev?.revenueYi ?? null,
    revenueYoyPct: latestRev?.yoyPct ?? null,
  };
  const dataDate =
    [inc.reportDate, rev.reportDate].filter(Boolean).sort().pop() ?? null;

  // Deterministic draft: the same facts, plainly worded. Used
  // when the AI rewrite is unavailable or fails a check, so the
  // stored commentary always reconciles with the 基本面三圖.
  const changedParts: string[] = [];
  if (latestQ) {
    changedParts.push(`最新一季為 ${latestQ.label}`);
    changedParts.push(
      latestQ.grossMarginPct != null
        ? `單季毛利率 ${fmtGm(latestQ.grossMarginPct)}${prevQ?.grossMarginPct != null ? `（上季 ${fmtGm(prevQ.grossMarginPct)}）` : ""}`
        : `單季毛利率查不到${inc.latestCumGrossMarginPct != null ? `，累計毛利率 ${fmtGm(inc.latestCumGrossMarginPct)} 僅供對照` : ""}`,
    );
    changedParts.push(
      latestQ.epsSingle != null
        ? `單季 EPS ${fmtEps(latestQ.epsSingle)}${prevQ?.epsSingle != null ? `（上季 ${fmtEps(prevQ.epsSingle)}）` : ""}`
        : `單季 EPS 查不到${latestQ.epsCum != null ? `，累計 EPS ${fmtEps(latestQ.epsCum)} 僅供對照` : ""}`,
    );
  }
  if (latestRev && rev.latestYearMonth) {
    changedParts.push(
      `${rev.latestYearMonth} 月營收 ${latestRev.revenueYi != null ? fmtRevenueYi(latestRev.revenueYi) : "查不到"}、年增率 ${latestRev.yoyPct != null ? fmtYoy(latestRev.yoyPct) : "查不到"}`,
    );
  }
  const draft = {
    changed: `${changedParts.join("；")}。`,
    vsExpectation:
      "法人預期查不到，本站沒有市場共識資料，無法判斷與預期的差距；能對照的只有官方公布的月營收年增率與已存入的上季、去年同期數字，未存入的期間待歷史回補後才能比較。",
    watchNext: `接下來看下一季單季毛利率與單季 EPS、月營收年增率是否延續${calendarEvent && !calendarEvent.passed ? `，以及 ${calendarEvent.date} 的${calendarEvent.kindLabel}` : "，以及行事曆上的法說會與財報申報期限"}。`,
  };

  return {
    facts,
    sources,
    dataDate,
    snapshot,
    latestYear: latestQ?.year ?? null,
    latestQuarter: latestQ?.quarter ?? null,
    latestLabel: latestQ?.label ?? null,
    reportDate: inc.reportDate,
    calendarEvent,
    draft,
  };
}

function earningsRowToOut(
  row: typeof schema.earningsCommentaries.$inferSelect,
): EarningsCommentaryOut {
  const parseArr = <T,>(json: string): T[] => {
    try {
      const v: unknown = JSON.parse(json);
      return Array.isArray(v) ? (v as T[]) : [];
    } catch {
      return [];
    }
  };
  return {
    id: row.id,
    year: row.year,
    quarter: row.quarter,
    label: row.label,
    changed: row.changed,
    vsExpectation: row.vsExpectation,
    watchNext: row.watchNext,
    facts: parseArr<string>(row.factsJson),
    sources: parseArr<{ label: string; date: string | null }>(
      row.sourcesJson,
    ),
    dataDate: row.dataDate,
    reportDate: row.reportDate,
    aiOk: row.aiOk === 1,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function loadEarningsCommentaryCard(
  ctx: Ctx,
  symbol: string,
): Promise<EarningsCommentaryCard> {
  const db = ctx.db<typeof schema>();
  const name = NAME_BY_SYMBOL.get(symbol) ?? symbol;
  const isEtf = /^00/.test(symbol);
  const today = taipeiNowParts().today;
  if (isEtf) {
    return {
      ok: true,
      message: "ETF 為基金，沒有季報，不顯示財報短評。",
      symbol,
      name,
      isEtf,
      today,
      latestYear: null,
      latestQuarter: null,
      latestLabel: null,
      reportDate: "",
      canGenerate: false,
      needsCommentary: false,
      promptText: "",
      calendarEvent: null,
      latest: null,
      history: [],
    };
  }
  const [built, rows] = await Promise.all([
    buildEarningsFacts(ctx, symbol),
    db
      .select()
      .from(schema.earningsCommentaries)
      .where(eq(schema.earningsCommentaries.symbol, symbol))
      .orderBy(
        desc(schema.earningsCommentaries.createdAt),
        desc(schema.earningsCommentaries.id),
      )
      .limit(20),
  ]);
  const history = rows.map(earningsRowToOut);
  const latest = history[0] ?? null;
  const canGenerate = built.latestLabel != null;
  // Prompt when the latest published quarter has no commentary
  // yet, or its numbers changed since the newest commentary.
  let needsCommentary = false;
  if (canGenerate) {
    if (!latest) {
      needsCommentary = true;
    } else {
      let prevSnapshot: EarningsSnapshot | null = null;
      try {
        prevSnapshot = JSON.parse(
          rows[0]?.snapshotJson ?? "{}",
        ) as EarningsSnapshot;
      } catch {
        prevSnapshot = null;
      }
      needsCommentary =
        !prevSnapshot ||
        earningsQuarterKey(prevSnapshot) !==
          earningsQuarterKey(built.snapshot);
    }
  }
  const cal = built.calendarEvent;
  const promptText = needsCommentary
    ? `財報已公布，可產生短評（最新季別 ${built.latestLabel}${built.reportDate ? `，出表日期 ${built.reportDate}` : ""}${cal?.passed ? `；行事曆財報事件 ${cal.date} ${cal.title} 已舉行` : ""}）。`
    : !canGenerate && cal?.passed
      ? `行事曆財報事件已舉行（${cal.date} ${cal.title}），但財報數字尚未進本站資料庫，最新一季數字查不到。`
      : "";
  return {
    ok: true,
    message: latest ? "財報短評已載入" : "尚無財報短評",
    symbol,
    name,
    isEtf,
    today,
    latestYear: built.latestYear,
    latestQuarter: built.latestQuarter,
    latestLabel: built.latestLabel,
    reportDate: built.reportDate,
    canGenerate,
    needsCommentary,
    promptText,
    calendarEvent: cal,
    latest,
    history,
  };
}

export async function generateEarningsCommentary(
  ctx: Ctx,
  symbol: string,
): Promise<z.infer<typeof earningsCommentaryGenerateResponse>> {
  const db = ctx.db<typeof schema>();
  const name = NAME_BY_SYMBOL.get(symbol) ?? symbol;
  if (/^00/.test(symbol)) {
    return {
      ok: false,
      message: "ETF 為基金，沒有季報，不產生財報短評。",
      commentary: null,
      refreshPeer: false,
      thesisPrompt: false,
    };
  }
  const built = await buildEarningsFacts(ctx, symbol);
  if (built.latestYear == null || built.latestQuarter == null || !built.latestLabel) {
    return {
      ok: false,
      message:
        "查不到最新一季財報數字（本站資料庫尚無此檔財報），無法產生短評，不猜數字。",
      commentary: null,
      refreshPeer: false,
      thesisPrompt: false,
    };
  }

  let sections = built.draft;
  let aiOk = false;
  try {
    const prompt = `你是「我的台股」Space 的財報短評助手。根據下方「事實」，為${name}（${symbol}）最新一季財報寫一則短評，全程繁體中文，三段合計不超過 280 字（每段約 60 到 90 字）：
- changed（變了什麼）：最新一季單季毛利率、單季 EPS、最新月營收與年增率，以及與上季、去年同期的比較；事實說查不到的就明說查不到，累計數字要標明是累計、僅供對照。
- vsExpectation（與預期差在哪）：事實說法人預期查不到時，就明說查不到、無法判斷與市場預期的差距，只能對照官方公布的年增率與已存入的比較數字。
- watchNext（接下來看什麼）：只寫事實裡有的後續觀察點（下一季單季毛利率與 EPS、月營收年增率、行事曆法說會或申報期限），不要編新的事件。

鐵則：
1. 數字一律照抄事實裡的寫法，不得四捨五入、不得換算單位、不得新增事實裡沒有的數字、日期或事件。
2. 查不到就明說查不到，不要猜、不要用其他數字代替。
3. 不寫買賣建議、不寫買點賣點、不寫目標價、不預測股價。
4. 不要提及你是 AI 模型、不要解釋推理過程。

事實：
${built.facts.map((f, i) => `${i + 1}. ${f}`).join("\n")}`;
    const result = await ctx.inference.complete(prompt, {
      schema: z.object({
        changed: z.string().min(1).max(180),
        vsExpectation: z.string().min(1).max(180),
        watchNext: z.string().min(1).max(180),
      }),
    });
    const candidate = {
      changed: result.changed.trim(),
      vsExpectation: result.vsExpectation.trim(),
      watchNext: result.watchNext.trim(),
    };
    const joined = `${candidate.changed}\n${candidate.vsExpectation}\n${candidate.watchNext}`;
    const totalChars =
      candidate.changed.length +
      candidate.vsExpectation.length +
      candidate.watchNext.length;
    const adviceLike =
      /建議(買|賣|加碼|減碼)|買進|賣出|加碼|減碼|目標價|買點|賣點|停損|停利|股價將|上漲至|下跌至|值得買/.test(
        joined,
      );
    if (
      candidate.changed &&
      candidate.vsExpectation &&
      candidate.watchNext &&
      totalChars <= 300 &&
      !adviceLike &&
      askAnswerNumbersOk(joined, `${built.facts.join("\n")}\n${name}\n${symbol}`)
    ) {
      sections = candidate;
      aiOk = true;
    }
  } catch {
    // AI unavailable: the deterministic fact draft below is the
    // commentary — same numbers, plainer wording.
    aiOk = false;
  }

  const prevRows = await db
    .select()
    .from(schema.earningsCommentaries)
    .where(eq(schema.earningsCommentaries.symbol, symbol))
    .orderBy(
      desc(schema.earningsCommentaries.createdAt),
      desc(schema.earningsCommentaries.id),
    )
    .limit(1);
  const snapshotJson = JSON.stringify(built.snapshot);
  const refreshPeer =
    !prevRows[0] || prevRows[0].snapshotJson !== snapshotJson;

  const inserted = await db
    .insert(schema.earningsCommentaries)
    .values({
      symbol,
      year: built.latestYear,
      quarter: built.latestQuarter,
      label: built.latestLabel,
      changed: sections.changed,
      vsExpectation: sections.vsExpectation,
      watchNext: sections.watchNext,
      factsJson: JSON.stringify(built.facts),
      sourcesJson: JSON.stringify(built.sources),
      snapshotJson,
      dataDate: built.dataDate,
      reportDate: built.reportDate,
      aiOk: aiOk ? 1 : 0,
    })
    .returning();
  const row = inserted[0];
  if (!row) {
    return {
      ok: false,
      message: "短評儲存失敗，請再試一次。",
      commentary: null,
      refreshPeer: false,
      thesisPrompt: false,
    };
  }
  return {
    ok: true,
    message: aiOk
      ? `${built.latestLabel} 財報短評已產生並儲存。`
      : `${built.latestLabel} 財報短評已儲存（AI 整理暫時無法使用或未通過數字核對，以下為事實原文整理）。`,
    commentary: earningsRowToOut(row),
    refreshPeer,
    thesisPrompt: true,
  };
}

// --- 財報前瞻 (added 2026-12-13) -----------------------------------------
// 財報前瞻 for one Taiwan ordinary share, shown in two places from
// this one loader so both always carry the same preview: inside
// the 行事曆 event card of a 財報/法說會 event (kind=conference, or
// a title naming 財報/法說 — the same predicate the 財報短評 card
// uses), and in the 觀察名單深入區 between the 基本面三圖 and the
// 財報短評 card. Before the event it lays out what to watch: 上次財報
// 數字 (latest stored quarter's single-quarter gross margin / EPS
// and latest monthly revenue + YoY, straight from
// loadFocusFundamentals — the 基本面三圖 loader, so the numbers
// match those charts exactly; single-quarter figures stay null
// with the reason when the previous quarter is not stored, and
// cumulative figures are labeled 對照 only), 近期月營收走勢 (the
// last six stored months, only stored periods), and 這次要看的重
// 點指標 (deterministic watch items naming what to observe and
// the stored comparison values — never a predicted result). The
// Space holds no analyst-consensus （法人預期） data, so that line
// says so plainly instead of inventing a number. After the event
// date passes (the calendar retains it 7 days) the preview flips
// to 已公布： it prompts the user to the 深入區 財報短評 card and
// writes no conclusion of its own before a commentary exists.
// When the calendar holds no 財報/法說會 event for the symbol
// (the usual case for watchlist names between conferences), the
// 深入區 card frames the same preview by the next statutory
// 財報申報期限 (thesisDeadlines) and says the calendar has no
// event yet; the moment a conference is announced the calendar
// event takes over on both surfaces. ETFs have no 季報 and return
// status none (the client does not mount the card); US tickers
// have no 基本面三圖 or 深入區 and never call this. No buy/sell
// advice, buy points, target prices, or price predictions —
// 模擬交易建議 lives only on the 論點 card.

export const earningsPreviewResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  symbol: z.string(),
  name: z.string(),
  isEtf: z.boolean(),
  today: z.string(),
  status: z.enum(["upcoming", "published", "none"]),
  event: z
    .object({
      date: z.string(),
      endDate: z.string().nullable(),
      title: z.string(),
      kindLabel: z.string(),
      timeLabel: z.string(),
      source: z.string(),
      sourceUrl: z.string().nullable(),
      // True when the date is the next statutory 財報申報期限
      // because the calendar holds no 財報/法說會 event yet.
      isStatutory: z.boolean(),
    })
    .nullable(),
  daysUntil: z.number().nullable(),
  lastQuarter: z
    .object({
      label: z.string(),
      year: z.number(),
      quarter: z.number(),
      reportDate: z.string(),
      industryLabel: z.string(),
      grossMarginPct: z.number().nullable(),
      cumGrossMarginPct: z.number().nullable(),
      grossMarginNote: z.string(),
      prevLabel: z.string().nullable(),
      prevGrossMarginPct: z.number().nullable(),
      yoyLabel: z.string().nullable(),
      yoyGrossMarginPct: z.number().nullable(),
      epsSingle: z.number().nullable(),
      epsCum: z.number().nullable(),
      epsNote: z.string(),
      prevEpsSingle: z.number().nullable(),
      yoyEpsSingle: z.number().nullable(),
    })
    .nullable(),
  incomeSourceNote: z.string(),
  incomeMissingNote: z.string(),
  revenue: z.object({
    latestYearMonth: z.string().nullable(),
    latestYi: z.number().nullable(),
    latestYoyPct: z.number().nullable(),
    reportDate: z.string(),
    storedMonths: z.number(),
    trend: z.array(
      z.object({
        yearMonth: z.string(),
        revenueYi: z.number().nullable(),
        yoyPct: z.number().nullable(),
      }),
    ),
    missingNote: z.string(),
    sourceNote: z.string(),
  }),
  watchItems: z.array(z.string()),
  analystExpectationNote: z.string(),
  commentaryExists: z.boolean(),
  commentaryLabel: z.string().nullable(),
  publishedNote: z.string(),
});

export type EarningsPreview = z.infer<typeof earningsPreviewResponse>;

export async function loadEarningsPreview(
  ctx: Ctx,
  symbol: string,
): Promise<EarningsPreview> {
  const db = ctx.db<typeof schema>();
  const name = NAME_BY_SYMBOL.get(symbol) ?? symbol;
  const isEtf = /^00/.test(symbol);
  const today = taipeiNowParts().today;
  const analystExpectationNote =
    "法人預期：本站沒有法人預期（市場共識）資料，沒有數字可寫，不猜；公布後只能與上次、去年同期及月營收年增率對照。";
  const emptyRevenue = {
    latestYearMonth: null,
    latestYi: null,
    latestYoyPct: null,
    reportDate: "",
    storedMonths: 0,
    trend: [],
    missingNote: "",
    sourceNote: "",
  };
  if (isEtf) {
    return {
      ok: true,
      message: "ETF 為基金，沒有季報，不顯示財報前瞻。",
      symbol,
      name,
      isEtf,
      today,
      status: "none",
      event: null,
      daysUntil: null,
      lastQuarter: null,
      incomeSourceNote: "",
      incomeMissingNote: "",
      revenue: emptyRevenue,
      watchItems: [],
      analystExpectationNote,
      commentaryExists: false,
      commentaryLabel: null,
      publishedNote: "",
    };
  }

  const [fund, calRows, commentaryRows] = await Promise.all([
    loadFocusFundamentals(ctx, symbol),
    db
      .select()
      .from(schema.calendarEvents)
      .where(eq(schema.calendarEvents.symbol, symbol))
      .orderBy(asc(schema.calendarEvents.date), asc(schema.calendarEvents.id)),
    db
      .select()
      .from(schema.earningsCommentaries)
      .where(eq(schema.earningsCommentaries.symbol, symbol))
      .orderBy(
        desc(schema.earningsCommentaries.createdAt),
        desc(schema.earningsCommentaries.id),
      )
      .limit(1),
  ]);
  const inc = fund.income;
  const rev = fund.revenue;

  // 財報事件 from the 行事曆 store — same predicate as the
  // 財報短評 card. Next upcoming wins; otherwise the most recent
  // passed one (retained 7 days) drives the 已公布 state;
  // otherwise the next statutory 財報申報期限 frames the preview.
  const earningsEvents = calRows.filter(
    (r) =>
      r.kind === "conference" ||
      r.title.includes("財報") ||
      r.title.includes("法說"),
  );
  const upcomingEvent =
    earningsEvents.find((r) => (r.endDate ?? r.date) >= today) ?? null;
  const passedEvents = earningsEvents.filter(
    (r) => (r.endDate ?? r.date) < today,
  );
  const passedEvent = passedEvents[passedEvents.length - 1] ?? null;

  let status: EarningsPreview["status"] = "upcoming";
  let event: EarningsPreview["event"] = null;
  if (upcomingEvent) {
    event = {
      date: upcomingEvent.date,
      endDate: upcomingEvent.endDate,
      title: upcomingEvent.title,
      kindLabel:
        THESIS_CATALYST_KIND_LABEL[upcomingEvent.kind] ?? upcomingEvent.kind,
      timeLabel: upcomingEvent.timeLabel,
      source: upcomingEvent.source,
      sourceUrl: upcomingEvent.sourceUrl,
      isStatutory: false,
    };
  } else if (passedEvent) {
    status = "published";
    event = {
      date: passedEvent.date,
      endDate: passedEvent.endDate,
      title: passedEvent.title,
      kindLabel:
        THESIS_CATALYST_KIND_LABEL[passedEvent.kind] ?? passedEvent.kind,
      timeLabel: passedEvent.timeLabel,
      source: passedEvent.source,
      sourceUrl: passedEvent.sourceUrl,
      isStatutory: false,
    };
  } else {
    const deadline = thesisDeadlines(today, false).find(
      (d) => d.label.includes("財報申報期限") || d.label.includes("年報申報期限"),
    );
    if (deadline) {
      event = {
        date: deadline.date,
        endDate: null,
        title: deadline.label,
        kindLabel: "財報申報期限",
        timeLabel: "",
        source: "證交所／櫃買中心申報規定（法定申報期限）",
        sourceUrl: null,
        isStatutory: true,
      };
    }
  }
  const daysUntil = event
    ? Math.round(
        (new Date(`${event.date}T00:00:00`).getTime() -
          new Date(`${today}T00:00:00`).getTime()) /
          86400000,
      )
    : null;

  const quarters = inc.quarters;
  const latestQ = quarters[quarters.length - 1] ?? null;
  const quarterAt = (year: number, quarter: number) =>
    quarters.find((q) => q.year === year && q.quarter === quarter) ?? null;
  const prevQ = latestQ
    ? latestQ.quarter === 1
      ? quarterAt(latestQ.year - 1, 4)
      : quarterAt(latestQ.year, latestQ.quarter - 1)
    : null;
  const yoyQ = latestQ ? quarterAt(latestQ.year - 1, latestQ.quarter) : null;

  const revPoints = [...rev.points].sort(
    (a, b) => a.year - b.year || a.month - b.month,
  );
  const latestRev = revPoints[revPoints.length - 1] ?? null;
  const trend = revPoints.slice(-6).map((p) => ({
    yearMonth: `${p.year}-${String(p.month).padStart(2, "0")}`,
    revenueYi: p.revenueYi,
    yoyPct: p.yoyPct,
  }));

  const fmtGm = (v: number) => `${v.toFixed(1)}%`;
  const fmtEps = (v: number) => `${v.toFixed(2)} 元`;
  const fmtYoy = (v: number) =>
    `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(1)}%`;

  // 這次要看的重點指標: what to observe, with the stored
  // comparison values named — no predicted result, no advice.
  const watchItems: string[] = [];
  if (status === "upcoming") {
    const isFinancial = inc.industryType !== "" && inc.industryType !== "ci";
    if (isFinancial) {
      watchItems.push(
        `毛利率：${inc.industryLabel}綜合損益表無營業毛利欄位，這次不看毛利率，改看單季 EPS 與法說會說明。`,
      );
    } else if (latestQ?.grossMarginPct != null) {
      watchItems.push(
        `單季毛利率：上次 ${latestQ.label} 為 ${fmtGm(latestQ.grossMarginPct)}${prevQ?.grossMarginPct != null ? `（上季 ${prevQ.label} ${fmtGm(prevQ.grossMarginPct)}）` : ""}${yoyQ?.grossMarginPct != null ? `（去年同期 ${yoyQ.label} ${fmtGm(yoyQ.grossMarginPct)}）` : ""}；這次看單季毛利率落在什麼水準、與上次及去年同期的差距。`,
      );
    } else {
      watchItems.push(
        `單季毛利率：上次${latestQ ? ` ${latestQ.label} ` : ""}單季數字查不到${inc.latestCumGrossMarginPct != null ? `（累計毛利率 ${fmtGm(inc.latestCumGrossMarginPct)} 僅供對照、不是單季）` : ""}；這次看財報公布後單季毛利率是否補齊、落在什麼水準。`,
      );
    }
    if (latestQ?.epsSingle != null) {
      watchItems.push(
        `單季 EPS：上次 ${latestQ.label} 為 ${fmtEps(latestQ.epsSingle)}${prevQ?.epsSingle != null ? `（上季 ${prevQ.label} ${fmtEps(prevQ.epsSingle)}）` : ""}${yoyQ?.epsSingle != null ? `（去年同期 ${yoyQ.label} ${fmtEps(yoyQ.epsSingle)}）` : ""}；這次看單季 EPS 與上次及去年同期的差距，累計 EPS 另行標示、不與單季混比。`,
      );
    } else {
      watchItems.push(
        `單季 EPS：上次${latestQ ? ` ${latestQ.label} ` : ""}單季數字查不到${latestQ?.epsCum != null ? `（累計 EPS ${fmtEps(latestQ.epsCum)} 僅供對照、不是單季）` : ""}；這次看財報公布後單季 EPS 是否補齊、落在什麼水準。`,
      );
    }
    if (latestRev && rev.latestYearMonth) {
      watchItems.push(
        `月營收年增率：最新 ${rev.latestYearMonth} 年增率 ${latestRev.yoyPct != null ? fmtYoy(latestRev.yoyPct) : "查不到"}；這次看財報季涵蓋月份的營收年增率方向是否延續、與最新月份的差距。`,
      );
    } else {
      watchItems.push(
        `月營收：${rev.missingNote || "庫裡尚無此檔月營收資料，缺資料。"}`,
      );
    }
    if (event?.isStatutory) {
      watchItems.push(
        "公布時點：實際公告日以公司公告為準；法說會日期公布後會出現在行事曆，前瞻會改以該事件為準。",
      );
    } else if (event?.kindLabel === "法說會") {
      watchItems.push(
        "法說會說明：看公司對營運與展望的說明內容，與上述數字對照（以公司公告與簡報為準）。",
      );
    } else if (event) {
      watchItems.push(
        "公布內容：看財報公布的單季毛利率、單季 EPS 與月營收年增率，與上次及去年同期對照。",
      );
    }
  }

  const commentaryRow = commentaryRows[0] ?? null;
  const commentaryExists = Boolean(
    commentaryRow &&
      latestQ &&
      commentaryRow.year === latestQ.year &&
      commentaryRow.quarter === latestQ.quarter,
  );
  // A 法說會 having been held does not by itself mean a new
  // quarter's 財報 was published that day, so the passed state
  // names the event for what it is; only a 財報 event itself is
  // called 已公布.
  const publishedNote =
    status === "published" && event
      ? event.kindLabel === "法說會"
        ? commentaryExists
          ? `法說會已舉行（${event.date} ${event.title}）。法說會舉行不代表新一季財報已公布；最新一季 ${latestQ?.label ?? ""} 的財報短評已產生，去深入區的財報短評卡看。`
          : `法說會已舉行（${event.date} ${event.title}）。法說會舉行不代表新一季財報已公布；去深入區的財報短評卡看${latestQ ? `最新一季 ${latestQ.label}${inc.reportDate ? `（出表日期 ${inc.reportDate}）` : ""}的短評` : "財報短評"}，短評產生前，這裡不先寫結論。`
        : commentaryExists
          ? `財報已公布（${event.date} ${event.title}）。最新一季 ${latestQ?.label ?? ""} 的財報短評已產生，去深入區的財報短評卡看。`
          : `財報已公布（${event.date} ${event.title}）。去深入區的財報短評卡看${latestQ ? `（最新一季 ${latestQ.label}${inc.reportDate ? `，出表日期 ${inc.reportDate}` : ""}）` : ""}；短評產生前，這裡不先寫結論。`
      : "";

  return {
    ok: true,
    message:
      status === "published"
        ? event?.kindLabel === "法說會"
          ? "法說會已舉行"
          : "財報已公布"
        : "財報前瞻已載入",
    symbol,
    name,
    isEtf,
    today,
    status,
    event,
    daysUntil,
    lastQuarter: latestQ
      ? {
          label: latestQ.label,
          year: latestQ.year,
          quarter: latestQ.quarter,
          reportDate: inc.reportDate,
          industryLabel: inc.industryLabel,
          grossMarginPct: latestQ.grossMarginPct,
          cumGrossMarginPct: inc.latestCumGrossMarginPct,
          grossMarginNote: inc.grossMarginNote,
          prevLabel: prevQ?.label ?? null,
          prevGrossMarginPct: prevQ?.grossMarginPct ?? null,
          yoyLabel: yoyQ?.label ?? null,
          yoyGrossMarginPct: yoyQ?.grossMarginPct ?? null,
          epsSingle: latestQ.epsSingle,
          epsCum: latestQ.epsCum,
          epsNote: inc.epsNote,
          prevEpsSingle: prevQ?.epsSingle ?? null,
          yoyEpsSingle: yoyQ?.epsSingle ?? null,
        }
      : null,
    incomeSourceNote: inc.sourceNote,
    incomeMissingNote: latestQ ? "" : inc.epsNote,
    revenue: {
      latestYearMonth: rev.latestYearMonth,
      latestYi: latestRev?.revenueYi ?? null,
      latestYoyPct: latestRev?.yoyPct ?? null,
      reportDate: rev.reportDate,
      storedMonths: rev.storedMonths,
      trend,
      missingNote: rev.missingNote,
      sourceNote: rev.sourceNote,
    },
    watchItems,
    analystExpectationNote,
    commentaryExists,
    commentaryLabel: commentaryRow?.label ?? null,
    publishedNote,
  };
}
