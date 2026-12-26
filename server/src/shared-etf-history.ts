import {
  type Ctx,
  z,
} from "./runtime";
import {
  fetchListedDay,
  fetchOtcDay,
  fieldIndex,
  loadBoardSnapshot,
  saveBoardSnapshot,
} from "./shared-market-boards";
import {
  MI_INDEX_DAY_URL,
  STOCK_DAY_ALL_URL,
  TPEX_QUOTES_URL,
  dlGet,
  dlPut,
  fetchJson,
  latestCompletedSession,
  latestIndexQuoteRow,
  parseNum,
  rocToIso,
  taipeiNowParts,
} from "./shared-market-runtime";
import {
  marketTableCache,
  type MarketTableOut,
} from "./shared-simulation-engine";
import * as schema from "./schema";
import {
  eq,
  inArray,
  sql,
} from "drizzle-orm";

// ---------------------------------------------------------------------------
// ETF 卡片列表 (added 2026-12-21, user request: ETF 分類＋卡片頁,
// modeled on the 存股 App max ETF list the user compared against).
// Scope is listed + OTC ETFs (the reference app's 370; verified
// 2026-12-21: 289 listed in t187ap47_L + 118 OTC in the TPEx
// daily table = 407 before future-listing/no-close exclusions).
// TPEx publishes no historical ex-dividend aggregate and no ETF
// basics file, so OTC cards carry no yield / monthly tag and say
// so per-field instead of being excluded wholesale; their scale
// uses MIS-disclosed units (below).
//
// Per card: category tags (etf-categories.ts — 基金類型 + code
// suffix + name/index keywords + actual dividend cadence; funds
// matching nothing stay 未歸類）, latest close/change/volume from
// the TWSE closing table (OTC: TPEx dated daily table), estimated
// scale (units outstanding × close), and derived series:
//   * 區間含息總報酬 — 當日／近1月／近3月／近6月／近1年 total
//     return with distributions added back simply (no
//     reinvestment), bases aligned on weekly sampled closes;
//     funds listed inside a window report since-listing with
//     the actual day count, never annualized or padded. OTC
//     totals are price-only (no dividend history) and labeled
//     未含息. 年報酬 (price-only) is kept alongside for sorting
//     history and labeled 未含息 wherever shown.
//   * 折溢價 — issuer estimated NAV / premium % / previous NAV
//     from 證交所 MIS all_etf.txt (listed + OTC, ~366 of 407
//     funds disclosed; the rest are null per-field), overlaid
//     fresh on the daily snapshot at read time.
//   * 週KD(9) — stochastic K/D over the weekly sampled closes
//     (close-only approximation, same convention as the focus
//     page KD; the page labels it 收盤近似）.
//   * 殖利率 — trailing-12-month actual cash distributions from
//     TWSE TWT49U （除權除息計算結果表， one range fetch) divided
//     by the latest close. This is the reliable official source
//     the old browser lacked (BWIBBU covers stocks only); funds
//     listed under a year show the actual partial sum, labeled
//     未年化， and funds with no distribution in 12 months show
//     近12月無配息 instead of a fabricated yield.
// Sampled-date closes and the dividend history are cached in
// board_snapshots per date, so the first compute (~53 weekly
// dates + listing dates for young funds) is the only expensive
// one; the boards background batch pre-computes it daily and the
// finished payload is served from its snapshot while it belongs
// to the latest session.
// ---------------------------------------------------------------------------

const etfRangeReturn = z.object({
  key: z.enum(["day", "m1", "m3", "m6", "y1"]),
  // 含息總報酬 (simple add-back, see computeEtfCards) and the
  // price-only return over the same window; null when the fund
  // has no usable base close for the window.
  totalReturnPct: z.number().nullable(),
  priceReturnPct: z.number().nullable(),
  // Cash distributions per unit with ex-date inside the window
  // (split-restated). 0 with divKnown=false means unknown, not
  // zero — the total then equals the price return and the page
  // labels it 未含息.
  divSum: z.number(),
  baseDate: z.string(),
  days: z.number().nullable(),
  // full = base at/before the window start; listing = fund
  // listed inside the window, base is its listing-day close;
  // sample = earliest sampled close inside the window;
  // none = no base.
  basis: z.enum(["full", "listing", "sample", "none"]),
});

export const etfCardsResponse = z.object({
  ok: z.boolean(),
  // Payload shape version; the snapshot guard recomputes when a
  // stored payload predates the current shape.
  payloadVersion: z.number(),
  message: z.string(),
  tradeDate: z.string(),
  basicsDate: z.string(),
  computedAt: z.string(),
  total: z.number(),
  listedCount: z.number(),
  otcCount: z.number(),
  // 折溢價 coverage from 證交所 MIS all_etf.txt: how many rows
  // carry an issuer estimated NAV, and the modal disclosure
  // date among them (pre-open only some issuers have posted
  // today; per-row timestamps carry the exact disclosure time;
  // "" when the feed was unreachable).
  premiumCovered: z.number(),
  premiumDate: z.string(),
  counts: z.array(z.object({ category: z.string(), count: z.number() })),
  unclassified: z.number(),
  rows: z.array(
    z.object({
      code: z.string(),
      name: z.string(),
      market: z.enum(["listed", "otc"]),
      tags: z.array(z.string()),
      close: z.number(),
      change: z.number(),
      changePct: z.number(),
      volumeLots: z.number(),
      valueYi: z.number(),
      traded: z.boolean(),
      scaleYi: z.number().nullable(),
      listingDate: z.string(),
      listedDays: z.number().nullable(),
      yearReturnPct: z.number().nullable(),
      yearReturnDays: z.number().nullable(),
      yearBaseDate: z.string(),
      yearBaseKind: z.enum(["year", "listing", "sample", "none"]),
      weeklyK: z.number().nullable(),
      weeklyD: z.number().nullable(),
      spark: z.array(z.number()),
      yieldPct: z.number().nullable(),
      yieldBasis: z.enum(["ttm", "partial", "none"]),
      divSum12m: z.number(),
      divCount12m: z.number(),
      freqLabel: z.string(),
      // 區間含息總報酬：當日／近1月／近3月／近6月／近1年.
      ranges: z.array(etfRangeReturn),
      // True when TWT49U dividend history covers this fund
      // (listed ETFs with the history fetched); OTC funds and a
      // failed history fetch are false and their range totals
      // are price-only, labeled 未含息 on the page.
      divKnown: z.boolean(),
      // 預估折溢價 (證交所 MIS all_etf.txt, issuer estimated NAV):
      // premiumPct = (price / estNav − 1) × 100 as disclosed;
      // null when the feed has no row for this fund.
      premiumPct: z.number().nullable(),
      estNav: z.number().nullable(),
      prevNav: z.number().nullable(),
      premiumDate: z.string(),
      premiumTime: z.string(),
    }),
  ),
});
export type EtfCards = z.infer<typeof etfCardsResponse>;

export function isoDiffDays(fromIso: string, toIso: string): number {
  return Math.round(
    (new Date(`${toIso}T00:00:00`).getTime() -
      new Date(`${fromIso}T00:00:00`).getTime()) /
      86400000,
  );
}

export type EtfClosesSnap = { resolvedDate: string; closes: Record<string, number> };

/** ETF closes for one calendar date (MI_INDEX whole-market table,
 *  ETF rows only), cached per date in board_snapshots. A
 *  non-trading date resolves backward to the previous session
 *  (weekly samples) — the resolved date travels with the data so
 *  base dates are never mislabeled. Returns null when the source
 *  cannot supply the date at all. */
export async function etfClosesForDate(
  ctx: Ctx,
  targetIso: string,
  market: "listed" | "otc" = "listed",
): Promise<EtfClosesSnap | null> {
  const cacheKey =
    market === "listed"
      ? `etf_closes:${targetIso}`
      : `etf_closes_otc:${targetIso}`;
  const snap = await loadBoardSnapshot<EtfClosesSnap>(ctx, cacheKey);
  if (snap && snap.payload && Object.keys(snap.payload.closes).length > 0) {
    return snap.payload;
  }
  for (let back = 0; back <= 6; back++) {
    const iso = isoAddDays(targetIso, -back);
    const dow = new Date(`${iso}T00:00:00`).getDay();
    if (dow === 0 || dow === 6) continue;
    const stocks =
      market === "listed"
        ? (await fetchListedDay(iso).catch(() => null))?.stocks
        : await fetchOtcDay(iso).catch(() => null);
    if (!stocks || stocks.size < 100) continue;
    const closes: Record<string, number> = {};
    for (const [code, st] of stocks) {
      if (code.startsWith("00")) closes[code] = st.close;
    }
    if (Object.keys(closes).length === 0) continue;
    const payload: EtfClosesSnap = { resolvedDate: iso, closes };
    await saveBoardSnapshot(ctx, cacheKey, iso, payload);
    return payload;
  }
  return null;
}

/** Run async jobs with bounded concurrency (TWSE politeness:
 *  the first ETF-card compute needs ~90 sampled dates). */
export async function mapPool<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length) as R[];
  let next = 0;
  async function worker(): Promise<void> {
    while (next < items.length) {
      const i = next;
      next += 1;
      const item = items[i] as T;
      out[i] = await fn(item);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => worker()),
  );
  return out;
}

type EtfDivHistory = {
  from: string;
  to: string;
  events: Record<string, Array<{ date: string; cash: number }>>;
};

/** Trailing ex-dividend history for listed ETFs from TWSE
 *  TWT49U （除權除息計算結果表） — one range request covering
 *  ~13 months, cached in board_snapshots keyed by its end date.
 *  權值+息值 for an ETF is the cash distribution per unit. */
export async function etfDividendHistory(
  ctx: Ctx,
  tradeDate: string,
): Promise<EtfDivHistory | null> {
  const snap = await loadBoardSnapshot<EtfDivHistory>(
    ctx,
    "etf_div_history",
  );
  if (
    snap &&
    snap.payload &&
    snap.payload.to >= tradeDate &&
    Object.keys(snap.payload.events).length > 0
  ) {
    return snap.payload;
  }
  // Tail-only refresh (2026-12-23 入庫）: with a stored history,
  // download only from a week before its end date and merge.
  const windowFrom = isoAddDays(tradeDate, -400);
  const from =
    snap?.payload && Object.keys(snap.payload.events).length > 0
      ? isoAddDays(snap.payload.to, -7)
      : windowFrom;
  const url =
    "https://www.twse.com.tw/rwd/zh/exRight/TWT49U" +
    `?startDate=${from.replace(/-/g, "")}&endDate=${tradeDate.replace(/-/g, "")}&response=json`;
  const data = (await fetchJson(url, 60000).catch(() => null)) as {
    stat?: string;
    fields?: string[];
    data?: string[][];
  } | null;
  if (!data || data.stat !== "OK" || !Array.isArray(data.data)) {
    return snap?.payload ?? null;
  }
  const dateCol = fieldIndex(data.fields, "資料日期");
  const codeCol = fieldIndex(data.fields, "股票代號");
  const cashCol = fieldIndex(data.fields, "權值+息值");
  if (dateCol < 0 || codeCol < 0 || cashCol < 0) return null;
  const events: EtfDivHistory["events"] = {};
  for (const r of data.data) {
    const code = (r[codeCol] ?? "").trim();
    if (!code.startsWith("00")) continue;
    // 資料日期 is ROC text: 115年12月02日.
    const m = /^(\d+)年(\d+)月(\d+)日$/.exec((r[dateCol] ?? "").trim());
    if (!m) continue;
    const iso = `${Number(m[1]) + 1911}-${String(Number(m[2])).padStart(2, "0")}-${String(Number(m[3])).padStart(2, "0")}`;
    const cash = parseNum(r[cashCol]);
    if (cash == null || cash <= 0) continue;
    (events[code] ??= []).push({ date: iso, cash });
  }
  // Merge with the stored history, dedupe by date+cash, prune
  // outside the trailing window.
  if (snap?.payload) {
    for (const [code, list] of Object.entries(snap.payload.events)) {
      const seen = new Set(
        (events[code] ?? []).map((e) => `${e.date}|${e.cash}`),
      );
      for (const e of list) {
        if (e.date < windowFrom) continue;
        if (!seen.has(`${e.date}|${e.cash}`)) {
          (events[code] ??= []).push(e);
        }
      }
    }
  }
  for (const list of Object.values(events)) {
    list.sort((a, b) => a.date.localeCompare(b.date));
  }
  if (Object.keys(events).length === 0) return snap?.payload ?? null;
  const payload: EtfDivHistory = { from: windowFrom, to: tradeDate, events };
  await saveBoardSnapshot(ctx, "etf_div_history", tradeDate, payload);
  return payload;
}

/** Weekly stochastic KD(9,3,3) over sampled weekly closes —
 *  close-only RSV, K/D smoothed 1/3 from a 50 seed (the same
 *  convention as computeIndicatorSeries). Null under 9 points. */
export function weeklyKd(closes: number[]): { k: number; d: number } | null {
  if (closes.length < 9) return null;
  let k = 50;
  let d = 50;
  for (let i = 8; i < closes.length; i++) {
    const win = closes.slice(i - 8, i + 1);
    const hi = Math.max(...win);
    const lo = Math.min(...win);
    const cur = closes[i] ?? lo;
    const rsv = hi > lo ? ((cur - lo) / (hi - lo)) * 100 : 50;
    k = (2 / 3) * k + (1 / 3) * rsv;
    d = (2 / 3) * d + (1 / 3) * k;
  }
  return { k: Math.round(k * 10) / 10, d: Math.round(d * 10) / 10 };
}

export const etfCardsInflight: { current: Promise<EtfCards> | null } = { current: null };

export async function marketTableData(
  ctx: Ctx,
  market: "listed" | "otc",
): Promise<MarketTableOut> {
  const completed = latestCompletedSession(
    await latestIndexQuoteRow(ctx).catch(() => null),
    taipeiNowParts(),
  );
  const reusable = (tradeDate: string, at: number): boolean =>
    (completed != null && tradeDate !== "" && tradeDate >= completed) ||
    Date.now() - at < 10 * 60 * 1000;
  const cached = marketTableCache.get(market);
  if (cached && cached.rows.length > 0 && reusable(cached.tradeDate, cached.at)) {
    return {
      ok: true,
      message: `${cached.message}（沿用本地快取・資料日期 ${cached.tradeDate || "待更新"}）`,
      tradeDate: cached.tradeDate,
      rows: cached.rows,
    };
  }
  // Durable copy next: after a server restart the stored table is
  // served instead of re-downloading the identical closing file.
  const snap = await loadBoardSnapshot<MarketTableOut>(
    ctx,
    `market_table:${market}`,
  );
  if (
    snap &&
    snap.payload.ok &&
    snap.payload.rows.length > 0 &&
    reusable(snap.payload.tradeDate, snap.computedAt)
  ) {
    marketTableCache.set(market, {
      at: snap.computedAt,
      tradeDate: snap.payload.tradeDate,
      message: snap.payload.message,
      rows: snap.payload.rows,
    });
    return {
      ok: true,
      message: `${snap.payload.message}（沿用資料庫快取・資料日期 ${snap.payload.tradeDate || "待更新"}）`,
      tradeDate: snap.payload.tradeDate,
      rows: snap.payload.rows,
    };
  }
  try {
    if (market === "listed") {
      const rows = (await fetchJson(STOCK_DAY_ALL_URL, 25000)) as Array<
        Record<string, string>
      >;
      const first = rows[0];
      const parsed = rows
        .map((r) => {
          const close = parseNum(r.ClosingPrice) ?? 0;
          const change = parseNum(r.Change) ?? 0;
          const prev = close - change;
          return {
            code: r.Code ?? "",
            name: r.Name ?? "",
            open: parseNum(r.OpeningPrice),
            high: parseNum(r.HighestPrice),
            low: parseNum(r.LowestPrice),
            close,
            change,
            changePct:
              prev > 0 ? Math.round((change / prev) * 10000) / 100 : 0,
            volume: parseNum(r.TradeVolume) ?? 0,
            value: parseNum(r.TradeValue) ?? 0,
          };
        })
        .filter((r) => r.code && r.close > 0 && r.volume > 0);
      const listedResult: MarketTableOut = {
        ok: true,
        message: "上市行情已取得",
        tradeDate: first?.Date ? rocToIso(first.Date) : "",
        rows: parsed,
      };
      if (parsed.length > 0 && listedResult.tradeDate) {
        marketTableCache.set(market, {
          at: Date.now(),
          tradeDate: listedResult.tradeDate,
          message: listedResult.message,
          rows: parsed,
        });
        await saveBoardSnapshot(
          ctx,
          "market_table:listed",
          listedResult.tradeDate,
          listedResult,
        );
      }
      return listedResult;
    }
    const rows = (await fetchJson(TPEX_QUOTES_URL, 30000)) as Array<
      Record<string, string>
    >;
    const first = rows[0];
    const parsed = rows
      .map((r) => {
        const close = parseNum(r.Close) ?? 0;
        const change = parseNum(r.Change) ?? 0;
        const prev = close - change;
        return {
          code: r.SecuritiesCompanyCode ?? "",
          name: r.CompanyName ?? "",
          open: parseNum(r.Open),
          high: parseNum(r.High),
          low: parseNum(r.Low),
          close,
          change,
          changePct:
            prev > 0 ? Math.round((change / prev) * 10000) / 100 : 0,
          volume: parseNum(r.TradingShares) ?? 0,
          value: parseNum(r.TransactionAmount) ?? 0,
        };
      })
      .filter(
        (r) =>
          r.code && r.close > 0 && r.volume > 0 && !/[購售]/.test(r.name),
      );
    const otcResult: MarketTableOut = {
      ok: true,
      message: "櫃買行情已取得",
      tradeDate: first?.Date ? rocToIso(first.Date) : "",
      rows: parsed,
    };
    if (parsed.length > 0 && otcResult.tradeDate) {
      marketTableCache.set(market, {
        at: Date.now(),
        tradeDate: otcResult.tradeDate,
        message: otcResult.message,
        rows: parsed,
      });
      await saveBoardSnapshot(
        ctx,
        "market_table:otc",
        otcResult.tradeDate,
        otcResult,
      );
    }
    return otcResult;
  } catch (err) {
    return {
      ok: false,
      message: `行情取得失敗：${err instanceof Error ? err.message : String(err)}`,
      tradeDate: "",
      rows: [],
    };
  }
}
const TWSE_BWIBBU_ALL_URL =
  "https://openapi.twse.com.tw/v1/exchangeReport/BWIBBU_ALL";
const TWSE_REVENUE_URL =
  "https://openapi.twse.com.tw/v1/opendata/t187ap05_L";
// 基本面三圖 (added 2026-12-12): OTC monthly revenue + 綜合損益表
// for both markets. OpenAPI carries only the latest month/quarter
// (syncFundamentals, called by the backfill cron and the focus
// fundamentals read); 近三年 history backfills from the MOPS
// summary tables via backfillFundamentalsHistoryStep below
// (2026-12-24 — the mopsov host serves them; mops.twse.com.tw
// itself blocks cloud IPs). Stored periods only, nothing
// fabricated.
const TPEX_REVENUE_URL =
  "https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap05_O";
const INCOME_VARIANTS = ["ci", "basi", "bd", "fh", "ins", "mim"] as const;
export type IncomeVariant = (typeof INCOME_VARIANTS)[number];
export const INCOME_VARIANT_LABEL: Record<IncomeVariant, string> = {
  ci: "一般業",
  basi: "銀行業",
  bd: "證券期貨業",
  fh: "金控業",
  ins: "保險業",
  mim: "異業",
};
const TWSE_INCOME_URL = (v: IncomeVariant) =>
  `https://openapi.twse.com.tw/v1/opendata/t187ap06_L_${v}`;
const TPEX_INCOME_URL = (v: IncomeVariant) =>
  `https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap06_O_${v}`;
export const TWSE_MI_MARGN_DAY_URL = (yyyymmdd: string) =>
  `https://www.twse.com.tw/rwd/zh/marginTrading/MI_MARGN?date=${yyyymmdd}&selectType=ALL&response=json`;

export type ValuationInsert = typeof schema.twseValuationDaily.$inferInsert;
type MarginInsert = typeof schema.twseMarginDaily.$inferInsert;
export type RevenueInsert = typeof schema.twseRevenueMonthly.$inferInsert;
export type DailyBarInsert = typeof schema.twseDailyBars.$inferInsert;
export type IncomeInsert = typeof schema.fundIncomeQuarterly.$inferInsert;

export function twseSleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export function isoAddDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function isoWeekday(iso: string): number {
  return new Date(`${iso}T00:00:00Z`).getUTCDay();
}

/** Previous weekday (Mon–Fri) strictly before iso; holidays are
 *  discovered by the fetch itself (empty report) and skipped. */
export function prevWeekdayIso(iso: string): string {
  let d = isoAddDays(iso, -1);
  while (isoWeekday(d) === 0 || isoWeekday(d) === 6) d = isoAddDays(d, -1);
  return d;
}

export async function insertChunked<T extends Record<string, unknown>>(
  ctx: Ctx,
  table:
    | typeof schema.twseValuationDaily
    | typeof schema.twseMarginDaily
    | typeof schema.twseRevenueMonthly
    | typeof schema.twseDailyBars
    | typeof schema.fundIncomeQuarterly,
  rows: T[],
): Promise<number> {
  if (rows.length === 0) return 0;
  const db = ctx.db<typeof schema>();
  let inserted = 0;
  for (let i = 0; i < rows.length; i += 200) {
    const chunk = rows.slice(i, i + 200);
    const res = await db
      .insert(table)
      .values(chunk as never[])
      .onConflictDoNothing()
      .returning({ id: table.id });
    inserted += res.length;
  }
  return inserted;
}

// --- Parsers ---------------------------------------------------------------

function parseBwibbuAll(rows: Array<Record<string, string>>): {
  date: string | null;
  inserts: ValuationInsert[];
} {
  let date: string | null = null;
  const inserts: ValuationInsert[] = [];
  for (const r of rows) {
    const code = (r["Code"] ?? "").trim();
    if (!code) continue;
    const iso = r["Date"] ? rocToIso(r["Date"].trim()) : "";
    if (iso && !date) date = iso;
    inserts.push({
      date: iso || date || "",
      code,
      name: (r["Name"] ?? "").trim(),
      close: null,
      pe: parseNum(r["PEratio"]),
      dividendYield: parseNum(r["DividendYield"]),
      pb: parseNum(r["PBratio"]),
    });
  }
  return { date, inserts: inserts.filter((i) => i.date) };
}

/** Verify a dated TWSE payload really belongs to the requested
 *  session before stamping every row with `iso`: if TWSE (or a
 *  cache/proxy layer) answers a not-yet-published date with the
 *  nearest available day's table, the rows would be stored under
 *  the wrong date and the (date, code) unique key would then block
 *  the correct day's data. The live responses carry the session
 *  date twice — top-level `date` as Gregorian YYYYMMDD and the
 *  table title as an ROC date ("115年12月11日 …") — so check both,
 *  tolerating ROC/ISO variants of the date field. A payload whose
 *  date cannot be verified at all is rejected the same way. */
function verifyTwsePayloadDate(
  payload: { date?: string | number },
  tableTitle: string | undefined,
  iso: string,
  label: string,
): boolean {
  const toIsoDate = (year: number, month: number, day: number): string =>
    month >= 1 && month <= 12 && day >= 1 && day <= 31
      ? `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`
      : "";
  const payloadDates: Array<{ raw: string; iso: string }> = [];
  const rawDate = String(payload.date ?? "").trim();
  if (rawDate) {
    let parsed = "";
    const gregorian = /^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})$/.exec(rawDate);
    const roc = /^(\d{2,3})[-\/](\d{1,2})[-\/](\d{1,2})$/.exec(rawDate);
    if (gregorian) {
      parsed = toIsoDate(
        Number(gregorian[1]),
        Number(gregorian[2]),
        Number(gregorian[3]),
      );
    } else if (roc) {
      parsed = toIsoDate(
        Number(roc[1]) + 1911,
        Number(roc[2]),
        Number(roc[3]),
      );
    } else if (/^\d{8}$/.test(rawDate)) {
      parsed = toIsoDate(
        Number(rawDate.slice(0, 4)),
        Number(rawDate.slice(4, 6)),
        Number(rawDate.slice(6, 8)),
      );
    } else if (/^\d{7}$/.test(rawDate)) {
      parsed = rocToIso(rawDate);
    }
    if (parsed) payloadDates.push({ raw: rawDate, iso: parsed });
  }
  const titleDate = /(\d{2,3})年(\d{1,2})月(\d{1,2})日/.exec(
    tableTitle ?? "",
  );
  if (titleDate) {
    const parsed = toIsoDate(
      Number(titleDate[1]) + 1911,
      Number(titleDate[2]),
      Number(titleDate[3]),
    );
    if (parsed) payloadDates.push({ raw: titleDate[0], iso: parsed });
  }
  const mismatch = payloadDates.find((d) => d.iso !== iso);
  if (mismatch || payloadDates.length === 0) {
    console.warn(
      `[${label}] requested ${iso} but payload date is ${
        mismatch ? `${mismatch.iso} (raw: ${mismatch.raw})` : "unverifiable"
      }; discarding the table instead of stamping it ${iso}`,
    );
    return false;
  }
  return true;
}

export function parseMarginDay(
  payload: {
    stat?: string;
    date?: string | number;
    tables?: Array<{ title?: string; fields?: string[]; data?: string[][] }>;
  },
  iso: string,
): MarginInsert[] {
  if (payload.stat !== "OK") return [];
  const table = (payload.tables ?? []).find(
    (t) => t.fields?.[0] === "代號" && (t.data?.length ?? 0) > 0,
  );
  if (!table?.data) return [];
  if (!verifyTwsePayloadDate(payload, table.title, iso, "parseMarginDay")) {
    return [];
  }
  const out: MarginInsert[] = [];
  for (const r of table.data) {
    const code = (r[0] ?? "").trim();
    if (!code) continue;
    out.push({
      date: iso,
      code,
      name: (r[1] ?? "").trim(),
      marginBuy: parseNum(r[2]),
      marginSell: parseNum(r[3]),
      marginCashRepay: parseNum(r[4]),
      marginPrevBalance: parseNum(r[5]),
      marginBalance: parseNum(r[6]),
      marginLimit: parseNum(r[7]),
      shortBuy: parseNum(r[8]),
      shortSell: parseNum(r[9]),
      shortStockRepay: parseNum(r[10]),
      shortPrevBalance: parseNum(r[11]),
      shortBalance: parseNum(r[12]),
      shortLimit: parseNum(r[13]),
      offsetLots: parseNum(r[14]),
    });
  }
  return out;
}

function parseRevenueAll(
  rows: Array<Record<string, string>>,
  market: "listed" | "otc" = "listed",
): {
  yearMonth: string | null;
  inserts: RevenueInsert[];
} {
  let yearMonth: string | null = null;
  const inserts: RevenueInsert[] = [];
  for (const r of rows) {
    const code = (r["公司代號"] ?? "").trim();
    const ymRaw = (r["資料年月"] ?? "").trim();
    if (!code || ymRaw.length !== 5) continue;
    const ym = `${Number(ymRaw.slice(0, 3)) + 1911}-${ymRaw.slice(3, 5)}`;
    if (!yearMonth) yearMonth = ym;
    inserts.push({
      yearMonth: ym,
      code,
      market,
      name: (r["公司名稱"] ?? "").trim(),
      industry: (r["產業別"] ?? "").trim(),
      revenueThousand: parseNum(r["營業收入-當月營收"]),
      momPct: parseNum(r["營業收入-上月比較增減(%)"]),
      yoyPct: parseNum(r["營業收入-去年同月增減(%)"]),
      cumRevenueThousand: parseNum(r["累計營業收入-當月累計營收"]),
      cumYoyPct: parseNum(r["累計營業收入-前期比較增減(%)"]),
      reportDate: r["出表日期"] ? rocToIso(r["出表日期"].trim()) : "",
    });
  }
  return { yearMonth, inserts };
}

/** 綜合損益表 one industry variant. Listed files use Chinese keys
 *  （公司代號/年度/季別/出表日期）; OTC files mostly use English keys
 *  (SecuritiesCompanyCode/Year/Season/Date) with a few variants
 *  mixed — read both. Amounts are cumulative YTD （年初至該季底）
 *  in NT$ thousand; only ci carries 營業毛利（毛損）淨額. */
function parseIncomeAll(
  rows: Array<Record<string, string>>,
  market: "listed" | "otc",
  industryType: IncomeVariant,
): { year: number | null; quarter: number | null; inserts: IncomeInsert[] } {
  let year: number | null = null;
  let quarter: number | null = null;
  const inserts: IncomeInsert[] = [];
  for (const r of rows) {
    const code = (r["公司代號"] ?? r["SecuritiesCompanyCode"] ?? "").trim();
    const rocYear = parseNum(r["年度"] ?? r["Year"]);
    const q = parseNum(r["季別"] ?? r["Season"]);
    if (!code || rocYear == null || q == null || q < 1 || q > 4) continue;
    const y = Math.round(rocYear) + 1911;
    if (year == null) {
      year = y;
      quarter = Math.round(q);
    }
    const reportRaw = (r["出表日期"] ?? r["Date"] ?? "").trim();
    inserts.push({
      year: y,
      quarter: Math.round(q),
      code,
      name: (r["公司名稱"] ?? r["CompanyName"] ?? "").trim(),
      market,
      industryType,
      revenueThousand: parseNum(r["營業收入"]),
      grossProfitThousand: parseNum(r["營業毛利（毛損）淨額"]),
      epsCum: parseNum(r["基本每股盈餘（元）"]),
      reportDate: reportRaw ? rocToIso(reportRaw) : "",
    });
  }
  return { year, quarter, inserts };
}

export function parseMiIndexDay(
  payload: {
    stat?: string;
    date?: string | number;
    tables?: Array<{ title?: string; fields?: string[]; data?: string[][] }>;
  },
  iso: string,
): DailyBarInsert[] {
  if (payload.stat !== "OK") return [];
  const table = (payload.tables ?? []).find(
    (t) =>
      t.fields?.[0] === "證券代號" &&
      t.fields.includes("收盤價") &&
      (t.data?.length ?? 0) > 0,
  );
  if (!table?.data) return [];
  if (!verifyTwsePayloadDate(payload, table.title, iso, "parseMiIndexDay")) {
    return [];
  }
  const out: DailyBarInsert[] = [];
  for (const r of table.data) {
    const code = (r[0] ?? "").trim();
    const close = parseNum(r[8]);
    if (!code || close == null || close <= 0) continue;
    const signRaw = (r[9] ?? "").replace(/<[^>]*>/g, "").trim();
    const changeAbs = parseNum(r[10]);
    out.push({
      date: iso,
      code,
      name: (r[1] ?? "").trim(),
      volumeShares: parseNum(r[2]),
      trades: parseNum(r[3]),
      value: parseNum(r[4]),
      open: parseNum(r[5]),
      high: parseNum(r[6]),
      low: parseNum(r[7]),
      close,
      changePoints:
        changeAbs == null ? null : signRaw === "-" ? -changeAbs : changeAbs,
      source: "MI_INDEX",
    });
  }
  return out;
}

// --- Latest snapshot sync ----------------------------------------------------

const twseSyncAttemptAt = new Map<string, number>();

function syncDue(key: string, ttlMs: number, force: boolean): boolean {
  if (force) return true;
  const last = twseSyncAttemptAt.get(key) ?? 0;
  return Date.now() - last >= ttlMs;
}

/** Record a sync attempt in memory and in download_cache so a
 *  server restart does not immediately re-download the same
 *  latest snapshot (2026-12-23 入庫）. */
function markSyncAttempt(key: string): void {
  twseSyncAttemptAt.set(key, Date.now());
  void dlPut(
    `sync-attempt:${key}`,
    "sync_state",
    { at: Date.now() },
    "本地同步狀態",
    taipeiNowParts().today,
    7 * 24 * 60 * 60 * 1000,
  );
}

/** Hydrate in-memory sync stamps from the durable markers. */
async function hydrateSyncAttempts(keys: string[]): Promise<void> {
  await Promise.all(
    keys.map(async (key) => {
      const row = await dlGet(`sync-attempt:${key}`);
      if (!row) return;
      const at = row.fetchedAt.getTime();
      if (at > (twseSyncAttemptAt.get(key) ?? 0)) {
        twseSyncAttemptAt.set(key, at);
      }
    }),
  );
}

/** Upsert one date-verified margin session over whatever is stored
 *  for that date. Only new or changed rows are written, so a
 *  revalidation that finds the stored session already correct is a
 *  no-op, while a correct file arriving after a stale snapshot was
 *  stamped with this date overwrites it instead of being silently
 *  dropped on the (date, code) unique key. */
async function upsertMarginSession(
  ctx: Ctx,
  inserts: MarginInsert[],
): Promise<{ inserted: number; updated: number }> {
  const first = inserts[0];
  if (!first) return { inserted: 0, updated: 0 };
  const db = ctx.db<typeof schema>();
  const existing = await db
    .select()
    .from(schema.twseMarginDaily)
    .where(eq(schema.twseMarginDaily.date, first.date));
  const byCode = new Map(existing.map((r) => [r.code, r]));
  const fields = [
    "name",
    "marginBuy",
    "marginSell",
    "marginCashRepay",
    "marginPrevBalance",
    "marginBalance",
    "marginLimit",
    "shortBuy",
    "shortSell",
    "shortStockRepay",
    "shortPrevBalance",
    "shortBalance",
    "shortLimit",
    "offsetLots",
  ] as const;
  const changed: MarginInsert[] = [];
  let inserted = 0;
  let updated = 0;
  for (const row of inserts) {
    const prev = byCode.get(row.code);
    if (!prev) {
      changed.push(row);
      inserted += 1;
    } else if (fields.some((f) => (prev[f] ?? null) !== (row[f] ?? null))) {
      changed.push(row);
      updated += 1;
    }
  }
  for (let i = 0; i < changed.length; i += 200) {
    await db
      .insert(schema.twseMarginDaily)
      .values(changed.slice(i, i + 200))
      .onConflictDoUpdate({
        target: [schema.twseMarginDaily.date, schema.twseMarginDaily.code],
        set: {
          name: sql`excluded.name`,
          marginBuy: sql`excluded.margin_buy`,
          marginSell: sql`excluded.margin_sell`,
          marginCashRepay: sql`excluded.margin_cash_repay`,
          marginPrevBalance: sql`excluded.margin_prev_balance`,
          marginBalance: sql`excluded.margin_balance`,
          marginLimit: sql`excluded.margin_limit`,
          shortBuy: sql`excluded.short_buy`,
          shortSell: sql`excluded.short_sell`,
          shortStockRepay: sql`excluded.short_stock_repay`,
          shortPrevBalance: sql`excluded.short_prev_balance`,
          shortBalance: sql`excluded.short_balance`,
          shortLimit: sql`excluded.short_limit`,
          offsetLots: sql`excluded.offset_lots`,
          fetchedAt: new Date(),
        },
      });
  }
  return { inserted, updated };
}

/** Same latest-session upsert for whole-market daily bars. The
 *  stored row's `source` is not compared: a watchlist STOCK_DAY row
 *  with identical OHLCV is left as-is, but a differing row (e.g. a
 *  stale file previously stamped with this date) is overwritten by
 *  the date-verified MI_INDEX values, and codes missing from a
 *  partial (watchlist-only) stored session are filled in. */
async function upsertBarsSession(
  ctx: Ctx,
  inserts: DailyBarInsert[],
): Promise<{ inserted: number; updated: number }> {
  const first = inserts[0];
  if (!first) return { inserted: 0, updated: 0 };
  const db = ctx.db<typeof schema>();
  const existing = await db
    .select()
    .from(schema.twseDailyBars)
    .where(eq(schema.twseDailyBars.date, first.date));
  const byCode = new Map(existing.map((r) => [r.code, r]));
  const fields = [
    "name",
    "open",
    "high",
    "low",
    "close",
    "changePoints",
    "volumeShares",
    "value",
    "trades",
  ] as const;
  const changed: DailyBarInsert[] = [];
  let inserted = 0;
  let updated = 0;
  for (const row of inserts) {
    const prev = byCode.get(row.code);
    if (!prev) {
      changed.push(row);
      inserted += 1;
    } else if (fields.some((f) => (prev[f] ?? null) !== (row[f] ?? null))) {
      changed.push(row);
      updated += 1;
    }
  }
  for (let i = 0; i < changed.length; i += 200) {
    await db
      .insert(schema.twseDailyBars)
      .values(changed.slice(i, i + 200))
      .onConflictDoUpdate({
        target: [schema.twseDailyBars.date, schema.twseDailyBars.code],
        set: {
          name: sql`excluded.name`,
          open: sql`excluded.open`,
          high: sql`excluded.high`,
          low: sql`excluded.low`,
          close: sql`excluded.close`,
          changePoints: sql`excluded.change_points`,
          volumeShares: sql`excluded.volume_shares`,
          value: sql`excluded.value`,
          trades: sql`excluded.trades`,
          source: sql`excluded.source`,
          fetchedAt: new Date(),
        },
      });
  }
  return { inserted, updated };
}

/** Pull the newest OpenAPI snapshots into the store when it is
 *  behind. Best-effort: failures leave the stored rows in place
 *  (offline serving) and are reported in the returned notes. */
export async function syncLatestTwse(
  ctx: Ctx,
  force = false,
): Promise<{ notes: string[]; valuationDate: string | null }> {
  const notes: string[] = [];
  const db = ctx.db<typeof schema>();
  const today = taipeiNowParts().today;
  await hydrateSyncAttempts(["valuation", "margin", "bars", "revenue"]);

  // Valuation first: its Date field anchors the newest session the
  // margin/bars syncs below target. The anchor only picks which
  // dated file to request — each payload's own date is verified
  // before storing, so a file that has not rolled over to the
  // anchored session yet is never stamped with that session's date.
  let valuationDate: string | null = null;
  {
    const agg = await db
      .select({ latest: sql<string | null>`max(${schema.twseValuationDaily.date})` })
      .from(schema.twseValuationDaily);
    valuationDate = agg[0]?.latest ?? null;
    if (
      (!valuationDate || valuationDate < today) &&
      syncDue("valuation", 20 * 60 * 1000, force)
    ) {
      markSyncAttempt("valuation");
      try {
        const rows = (await fetchJson(TWSE_BWIBBU_ALL_URL, 30000)) as Array<
          Record<string, string>
        >;
        const parsed = parseBwibbuAll(rows);
        if (parsed.date && parsed.inserts.length > 0) {
          const n = await insertChunked(
            ctx,
            schema.twseValuationDaily,
            parsed.inserts,
          );
          // The anchor never moves backwards: a stale BWIBBU
          // snapshot must not re-target margin/bars at an older
          // session than the one already stored.
          if (!valuationDate || parsed.date > valuationDate) {
            valuationDate = parsed.date;
          }
          if (n > 0) notes.push(`估值已同步 ${parsed.date}（新增 ${n} 檔）`);
        }
      } catch (err) {
        notes.push(
          `估值最新快照同步失敗，沿用庫存資料（${err instanceof Error ? err.message : String(err)}）`,
        );
      }
    }
  }

  // Margin for the anchored session, from the dated MI_MARGN
  // endpoint (the OpenAPI snapshot has no date field and could
  // still be yesterday's file after BWIBBU has rolled over).
  // parseMarginDay verifies the payload date, so a not-yet-published
  // session stores nothing and is retried on a later sync instead
  // of being permanently stamped with yesterday's numbers. When
  // the stored latest already is the anchored session, the session
  // is still revalidated (bounded to two weeks after it, or on
  // force) and upserted, so the correct file overwrites any stale
  // snapshot stored under that date rather than colliding with it.
  if (valuationDate && syncDue("margin", 20 * 60 * 1000, force)) {
    const agg = await db
      .select({ latest: sql<string | null>`max(${schema.twseMarginDaily.date})` })
      .from(schema.twseMarginDaily);
    const latest = agg[0]?.latest ?? null;
    const behind = !latest || latest < valuationDate;
    if (
      latest == null ||
      (latest <= valuationDate &&
        (behind || force || valuationDate >= isoAddDays(today, -14)))
    ) {
      markSyncAttempt("margin");
      try {
        const payload = (await fetchJson(
          TWSE_MI_MARGN_DAY_URL(valuationDate.replaceAll("-", "")),
          30000,
        )) as Parameters<typeof parseMarginDay>[0];
        const inserts = parseMarginDay(payload, valuationDate);
        if (inserts.length === 0) {
          if (behind) {
            notes.push(
              `融資融券 ${valuationDate} 尚未取得（可能尚未公布），沿用庫存資料，下次同步再試`,
            );
          }
        } else {
          const { inserted, updated } = await upsertMarginSession(
            ctx,
            inserts,
          );
          if (inserted > 0 || updated > 0) {
            const parts = [
              inserted > 0 ? `新增 ${inserted} 檔` : "",
              updated > 0 ? `更新 ${updated} 檔` : "",
            ].filter(Boolean);
            notes.push(
              `融資融券已同步 ${valuationDate}（${parts.join("，")}）`,
            );
          }
        }
      } catch (err) {
        notes.push(
          `融資融券最新快照同步失敗，沿用庫存資料（${err instanceof Error ? err.message : String(err)}）`,
        );
      }
    }
  }

  // Whole-market daily bars for the anchored session (MI_INDEX).
  // Same anchoring rules as margin above: parseMiIndexDay verifies
  // the payload date, an unpublished session stores nothing, and
  // the stored latest session is revalidated/upserted so a late
  // correct file overwrites a stale snapshot (or fills in codes
  // missing from a watchlist-only stored session) instead of being
  // dropped on the unique key.
  if (valuationDate && syncDue("bars", 20 * 60 * 1000, force)) {
    const agg = await db
      .select({ latest: sql<string | null>`max(${schema.twseDailyBars.date})` })
      .from(schema.twseDailyBars);
    const latest = agg[0]?.latest ?? null;
    const behind = !latest || latest < valuationDate;
    if (
      latest == null ||
      (latest <= valuationDate &&
        (behind || force || valuationDate >= isoAddDays(today, -14)))
    ) {
      markSyncAttempt("bars");
      try {
        const payload = (await fetchJson(
          MI_INDEX_DAY_URL(valuationDate.replaceAll("-", "")),
          30000,
        )) as Parameters<typeof parseMiIndexDay>[0];
        const inserts = parseMiIndexDay(payload, valuationDate);
        if (inserts.length === 0) {
          if (behind) {
            notes.push(
              `上市日線 ${valuationDate} 尚未取得（可能尚未公布），沿用庫存資料，下次同步再試`,
            );
          }
        } else {
          const { inserted, updated } = await upsertBarsSession(ctx, inserts);
          if (inserted > 0 || updated > 0) {
            const parts = [
              inserted > 0 ? `新增 ${inserted} 檔` : "",
              updated > 0 ? `更新 ${updated} 檔` : "",
            ].filter(Boolean);
            notes.push(`上市日線已同步 ${valuationDate}（${parts.join("，")}）`);
          }
        }
      } catch (err) {
        notes.push(
          `上市日線最新同步失敗，沿用庫存資料（${err instanceof Error ? err.message : String(err)}）`,
        );
      }
    }
  }

  // Monthly revenue (latest month only; checked a few times a day
  // so the new month lands soon after companies announce).
  if (syncDue("revenue", 6 * 60 * 60 * 1000, force)) {
    markSyncAttempt("revenue");
    try {
      const rows = (await fetchJson(TWSE_REVENUE_URL, 30000)) as Array<
        Record<string, string>
      >;
      const parsed = parseRevenueAll(rows);
      if (parsed.yearMonth && parsed.inserts.length > 0) {
        const n = await insertChunked(
          ctx,
          schema.twseRevenueMonthly,
          parsed.inserts,
        );
        if (n > 0) {
          notes.push(`月營收已同步 ${parsed.yearMonth}（新增 ${n} 檔）`);
        }
      }
    } catch (err) {
      notes.push(
        `月營收同步失敗，沿用庫存資料（${err instanceof Error ? err.message : String(err)}）`,
      );
    }
  }

  return { notes, valuationDate };
}

/** 基本面三圖 store sync: OTC monthly revenue （櫃買中心
 *  mopsfin_t187ap05_O) and 綜合損益表 for both markets (six
 *  industry variants each). OpenAPI serves only the latest
 *  month/quarter, so each sync stores whatever period is current
 *  and history accumulates period by period; stored rows are
 *  never rewritten (onConflictDoNothing), and late filers of the
 *  current quarter are picked up by later syncs. Throttled by
 *  in-memory attempt stamps plus the newest stored fetched_at, so
 *  read paths stay offline-fast; failures leave stored rows in
 *  place and are reported in notes. */
export async function syncFundamentals(
  ctx: Ctx,
  force = false,
): Promise<{ notes: string[] }> {
  const notes: string[] = [];
  const db = ctx.db<typeof schema>();
  await hydrateSyncAttempts(["fund-revenue-otc", "fund-income"]);

  // OTC monthly revenue (checked a few times a day, like listed).
  if (syncDue("fund-revenue-otc", 6 * 60 * 60 * 1000, force)) {
    const agg = await db
      .select({
        latestFetch: sql<number | null>`max(${schema.twseRevenueMonthly.fetchedAt})`,
      })
      .from(schema.twseRevenueMonthly)
      .where(eq(schema.twseRevenueMonthly.market, "otc"));
    const lastFetch = agg[0]?.latestFetch ?? null;
    if (force || lastFetch == null || Date.now() - lastFetch >= 6 * 60 * 60 * 1000) {
      markSyncAttempt("fund-revenue-otc");
      try {
        const rows = (await fetchJson(TPEX_REVENUE_URL, 30000)) as Array<
          Record<string, string>
        >;
        const parsed = parseRevenueAll(rows, "otc");
        if (parsed.yearMonth && parsed.inserts.length > 0) {
          const n = await insertChunked(
            ctx,
            schema.twseRevenueMonthly,
            parsed.inserts,
          );
          if (n > 0) {
            notes.push(`上櫃月營收已同步 ${parsed.yearMonth}（新增 ${n} 檔）`);
          }
        }
      } catch (err) {
        notes.push(
          `上櫃月營收同步失敗，沿用庫存資料（${err instanceof Error ? err.message : String(err)}）`,
        );
      }
    }
  }

  // 綜合損益表， both markets × six variants. Quarterly data, but
  // during filing season companies appear progressively, so check
  // twice a day.
  if (syncDue("fund-income", 12 * 60 * 60 * 1000, force)) {
    const agg = await db
      .select({
        latestFetch: sql<number | null>`max(${schema.fundIncomeQuarterly.fetchedAt})`,
      })
      .from(schema.fundIncomeQuarterly);
    const lastFetch = agg[0]?.latestFetch ?? null;
    if (force || lastFetch == null || Date.now() - lastFetch >= 12 * 60 * 60 * 1000) {
      markSyncAttempt("fund-income");
      let inserted = 0;
      let period = "";
      const failures: string[] = [];
      for (const market of ["listed", "otc"] as const) {
        for (const variant of INCOME_VARIANTS) {
          try {
            const rows = (await fetchJson(
              market === "listed"
                ? TWSE_INCOME_URL(variant)
                : TPEX_INCOME_URL(variant),
              30000,
            )) as Array<Record<string, string>>;
            const parsed = parseIncomeAll(rows, market, variant);
            if (parsed.year != null && parsed.quarter != null) {
              period = `${parsed.year}Q${parsed.quarter}`;
            }
            inserted += await insertChunked(
              ctx,
              schema.fundIncomeQuarterly,
              parsed.inserts,
            );
          } catch (err) {
            failures.push(
              `${market === "listed" ? "上市" : "上櫃"}${INCOME_VARIANT_LABEL[variant]}（${err instanceof Error ? err.message : String(err)}）`,
            );
          }
          await twseSleep(300);
        }
      }
      if (inserted > 0) {
        notes.push(`綜合損益表已同步 ${period}（新增 ${inserted} 檔）`);
      }
      if (failures.length > 0) {
        notes.push(`綜合損益表部分同步失敗，沿用庫存資料：${failures.join("、")}`);
      }
    }
  }

  return { notes };
}

// --- 基本面歷史回補： MOPS 彙總表 (added 2026-12-24, user request:
// 「接進我的台股」觀察名單個股近三年營收 EPS，證交所 OpenAPI＋MOPS
// 回補存本地庫不重複下載，ETF 排除，金融股注意）.
//
// The OpenAPI files above carry only the latest month/quarter, so
// before this the 基本面三圖 held exactly one stored period per
// code. History comes from the 公開資訊觀測站 (MOPS) summary tables,
// one whole-market page per period:
//   月營收： GET mopsov.twse.com.tw/nas/t21/{sii|otc}/
//     t21sc03_{rocYear}_{month}_0.html (Big5, 本國公司； foreign-
//     company _1 file not fetched — no watchlist name is in it).
//     The mops.twse.com.tw host answers cloud IPs with a security
//     page (verified 2026-12-12 and again 2026-12-24); the mopsov
//     host serves the same tables and is what is fetched here.
//   綜合損益表： POST mopsov.twse.com.tw/mops/web/ajax_t163sb04
//     TYPEK=sii|otc, year=ROC, season=01..04. One page carries all
//     six industry variants as separate header blocks; amounts are
//     cumulative YTD （仟元） exactly like the OpenAPI files, so rows
//     land in the same tables with the same semantics and single-
//     quarter figures keep deriving at read time.
// Financial-industry variants （金控 fh / 銀行 basi / 證券期貨 bd /
// 保險 ins / 異業 mim) have no 營業毛利 column — gross margin stays
// null with the existing note; EPS （基本每股盈餘） is present in
// every variant. Financial holding companies DO appear in the
// monthly-revenue table （金融保險業）, so their revenue chart is
// real stored data, just volatile (net-revenue basis).
// ETFs never appear in either table and are excluded from the
// coverage targets; the read path already returns 缺資料 for them.
//
// No re-download: a period is done when its download_cache marker
// exists (written only after a validated page was inserted) or the
// store already holds a broad whole-market row count for it (the
// OpenAPI latest snapshot) — done periods are never refetched.
// Failed / not-yet-published periods get a 12h attempt marker so
// the 15-minute cron does not hammer MOPS, then retry. Inserts are
// onConflictDoNothing: stored rows are never rewritten.

export type FundMarket = "listed" | "otc";

export interface FundPeriod {
  kind: "revenue" | "income";
  market: FundMarket;
  year: number;
  // Revenue month 1–12; 0 for income periods.
  month: number;
  // Income quarter 1–4; 0 for revenue periods.
  quarter: number;
  label: string;
  key: string;
}

/** Periods the 近三年 charts need, computed from Taipei today:
 *  revenue from January of (year−2) through last month (the chart
 *  draws three calendar years; a not-yet-published last month is
 *  attempted, throttled, and fills when MOPS publishes it), income
 *  from Q1 of (year−3) through the latest quarter whose filing
 *  deadline has passed for every industry variant （金控 is the
 *  slowest: Q1 5/30, Q2 8/31, Q3 11/29, Q4 3/31) — one extra year
 *  so the last 12 quarters all have a previous quarter to derive
 *  single-quarter EPS/margin from. */
function desiredFundPeriods(today: string): {
  revenue: FundPeriod[];
  income: FundPeriod[];
} {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const revenue: FundPeriod[] = [];
  for (const market of ["listed", "otc"] as const) {
    let y = year - 2;
    let m = 1;
    // End at last month (this month's revenue is not announced yet).
    const endY = month === 1 ? year - 1 : year;
    const endM = month === 1 ? 12 : month - 1;
    while (y < endY || (y === endY && m <= endM)) {
      const ym = `${y}-${String(m).padStart(2, "0")}`;
      revenue.push({
        kind: "revenue",
        market,
        year: y,
        month: m,
        quarter: 0,
        label: ym,
        key: `mops-rev:${market}:${ym}`,
      });
      m += 1;
      if (m > 12) {
        m = 1;
        y += 1;
      }
    }
  }
  // Latest quarter complete for all variants by filing deadline.
  let endYear = year;
  let endQuarter: number;
  if (month === 12) endQuarter = 3;
  else if (month >= 9) endQuarter = 2;
  else if (month >= 6) endQuarter = 1;
  else if (month >= 4) {
    endYear = year - 1;
    endQuarter = 4;
  } else {
    endYear = year - 1;
    endQuarter = 3;
  }
  const income: FundPeriod[] = [];
  for (const market of ["listed", "otc"] as const) {
    let y = year - 3;
    let q = 1;
    while (y < endYear || (y === endYear && q <= endQuarter)) {
      income.push({
        kind: "income",
        market,
        year: y,
        month: 0,
        quarter: q,
        label: `${y}Q${q}`,
        key: `mops-inc:${market}:${y}Q${q}`,
      });
      q += 1;
      if (q > 4) {
        q = 1;
        y += 1;
      }
    }
  }
  return { revenue, income };
}

/** Broad-coverage thresholds: a stored period with at least this
 *  many company rows is a whole-market snapshot (OpenAPI latest or
 *  a previous MOPS page) and is never refetched. Domestic-company
 *  tables run ~950 listed / ~830 OTC revenue rows and ~1,080 /
 *  ~850 income rows; thresholds sit well below that and well above
 *  any partial filing-season trickle. */
export function fundPeriodThreshold(p: FundPeriod): number {
  if (p.kind === "revenue") return p.market === "listed" ? 800 : 650;
  return p.market === "listed" ? 900 : 650;
}

export interface FundBackfillProgress {
  revenueTargetPeriods: number;
  revenueDonePeriods: number;
  incomeTargetPeriods: number;
  incomeDonePeriods: number;
  missing: string[];
  complete: boolean;
  note: string;
}

/** Which desired periods are already done (marker or broad stored
 *  coverage) and which still need a MOPS page. Read-only. */
export async function fundBackfillProgress(
  ctx: Ctx,
): Promise<{ progress: FundBackfillProgress; missingPeriods: FundPeriod[] }> {
  const db = ctx.db<typeof schema>();
  const today = taipeiNowParts().today;
  const desired = desiredFundPeriods(today);
  const all = [...desired.income, ...desired.revenue];

  const [markers, revCounts, incCounts] = await Promise.all([
    db
      .select({ key: schema.downloadCache.key })
      .from(schema.downloadCache)
      .where(
        inArray(
          schema.downloadCache.key,
          all.map((p) => p.key),
        ),
      ),
    db
      .select({
        yearMonth: schema.twseRevenueMonthly.yearMonth,
        market: schema.twseRevenueMonthly.market,
        n: sql<number>`count(*)`,
      })
      .from(schema.twseRevenueMonthly)
      .groupBy(schema.twseRevenueMonthly.yearMonth, schema.twseRevenueMonthly.market),
    db
      .select({
        year: schema.fundIncomeQuarterly.year,
        quarter: schema.fundIncomeQuarterly.quarter,
        market: schema.fundIncomeQuarterly.market,
        industryType: schema.fundIncomeQuarterly.industryType,
        n: sql<number>`count(*)`,
      })
      .from(schema.fundIncomeQuarterly)
      .groupBy(
        schema.fundIncomeQuarterly.year,
        schema.fundIncomeQuarterly.quarter,
        schema.fundIncomeQuarterly.market,
        schema.fundIncomeQuarterly.industryType,
      ),
  ]);
  const markerKeys = new Set(markers.map((m) => m.key));
  const revCount = new Map(
    revCounts.map((r) => [`${r.market}:${r.yearMonth}`, r.n]),
  );
  const incCount = new Map<string, number>();
  const incVariantCount = new Map<string, number>();
  for (const r of incCounts) {
    const periodKey = `${r.market}:${r.year}Q${r.quarter}`;
    incCount.set(periodKey, (incCount.get(periodKey) ?? 0) + r.n);
    incVariantCount.set(`${periodKey}:${r.industryType}`, r.n);
  }
  const isDone = (p: FundPeriod): boolean => {
    const n =
      p.kind === "revenue"
        ? (revCount.get(`${p.market}:${p.label}`) ?? 0)
        : (incCount.get(`${p.market}:${p.label}`) ?? 0);
    if (p.kind === "income" && n > 0) {
      // A whole industry block missing means the page parse skipped
      // it (e.g. the 2026 fh/ins header changes) — not done, even
      // with a marker; the refetch inserts only the missing rows.
      const v = (variant: string) =>
        incVariantCount.get(`${p.market}:${p.label}:${variant}`) ?? 0;
      if (v("ci") < 400) return false;
      if (p.market === "listed" && (v("fh") < 5 || v("ins") < 3)) return false;
    }
    return markerKeys.has(p.key) || n >= fundPeriodThreshold(p);
  };
  const missingPeriods = all.filter((p) => !isDone(p));
  const revDone = desired.revenue.filter(isDone).length;
  const incDone = desired.income.filter(isDone).length;
  const complete = missingPeriods.length === 0;
  const note = complete
    ? `近三年基本面歷史已回補完成：月營收 ${revDone}/${desired.revenue.length} 期（上市＋上櫃）、綜合損益表 ${incDone}/${desired.income.length} 期，存本站資料庫不重抓；最新一期由證交所／櫃買 OpenAPI 增量同步。`
    : `近三年基本面歷史回補中：月營收 ${revDone}/${desired.revenue.length} 期、綜合損益表 ${incDone}/${desired.income.length} 期（上市＋上櫃，MOPS 彙總表逐期補，存本站不重抓）；圖上只畫已存期間。`;
  return {
    progress: {
      revenueTargetPeriods: desired.revenue.length,
      revenueDonePeriods: revDone,
      incomeTargetPeriods: desired.income.length,
      incomeDonePeriods: incDone,
      missing: missingPeriods.map(
        (p) => `${p.market === "listed" ? "上市" : "上櫃"}${p.kind === "revenue" ? "月營收" : "損益表"} ${p.label}`,
      ),
      complete,
      note,
    },
    missingPeriods,
  };
}
