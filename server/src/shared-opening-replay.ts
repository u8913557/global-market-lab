import {
  z,
} from "./runtime";
import { ACCOUNT_1_LABEL, ACCOUNT_2_LABEL } from "./account-labels";
import {
  cachedDownload,
  dlGet,
  dlIsFresh,
  dlParse,
  dlPut,
  fetchJson,
  parseNum,
} from "./shared-market-runtime";
import {
  fieldIndex,
} from "./shared-market-boards";

// ---------------------------------------------------------------------------
// 股息現金流 (added 2026-12-25, user request 第一批＋第二批一起做；
// 同日後續改定兩帳戶分開計：帳號一／帳號二／合計三個檢視一次算好回傳，前端切換即時重算
// 顯示、預設合計；另加進階資料（第三方）區塊).
//
// Core numbers are official-first and never mixed across certainty
// levels:
//   * 已公告 (announced): ex-date + per-unit amount + payment date
//     from TWSE ETF e添富 配息清單 (listed ETFs), TWSE TWT48U / TPEx
//     除權除息預告表 (ex-date + amount), MOPS 投信收益分配公告
//     (parsed ex/pay/amount, accumulated store), or the user's own
//     distribution-notice records (pending payment). Amounts are
//     gross （稅前毛額）: per-unit × the selected account's current
//     shares, except notice records which keep the notice's own
//     gross for the account the notice names (a notice with no
//     account named counts as the combined figure; the split views
//     then convert by per-unit × that account's current shares and
//     say so in the basis line).
//   * 已公告金額・發放日待公告 (announced_pending_pay): amount is
//     official but no official payment date was found (mainly OTC
//     bond ETFs / stocks, which have no e添富 list); the payment
//     MONTH is estimated from that symbol's historical ex→pay lag
//     and labelled as such — never presented as a fixed date.
//   * 待公告 (pending_amount): official ex-date exists but the
//     amount column is still blank; the amount shown is a history
//     estimate (median of the last up-to-4 actual per-unit amounts)
//     and is totalled with the estimates, never with announced.
//   * 依歷史推估 (estimated): projected future slots from the
//     trailing-12-month ex-date rhythm (+12 months, plus sequential
//     median-gap slots), amount = median of last up-to-4 actuals,
//     payment month = projected ex-date + historical lag. These
//     are planning estimates only; the page keeps them in a
//     separate total and a separate bar segment.
// History (frequency, trailing-12-month actuals, last-3-calendar-
// years totals / single max-min-median): TWSE TWT49U 除權除息計算
// 結果表 for listed names (息 rows only, split-restated via
// corporate_actions), Yahoo Finance dividend events as the stated
// fallback for OTC bond ETFs and for 2884 (whose TWT49U rows mix
// stock-dividend value into 權值+息值， so the cash part cannot be
// split from the official table alone). Funds with no distribution
// record show 無配息紀錄， never a fabricated 0 yield; years before
// listing show 未成立/成立不足， never 0.
// 進階資料（第三方）: MoneyDJ ETF 報酬分析 Beta (1y/3y) and a
// Goodinfo 填息 attempt, clearly labelled third-party, fetched
// date shown, definitions opaque / reference only. Third-party
// values NEVER overwrite official announced amounts; a blocked or
// failed fetch surfaces as 缺漏 in that block only.
// ---------------------------------------------------------------------------

const divCashflowEventOut = z.object({
  symbol: z.string(),
  name: z.string(),
  status: z.enum([
    "announced",
    "announced_pending_pay",
    "pending_amount",
    "estimated",
  ]),
  exDate: z.string().nullable(),
  exMonthEst: z.string(),
  payDate: z.string().nullable(),
  payMonth: z.string(),
  payMonthEstimated: z.boolean(),
  perUnit: z.number().nullable(),
  perUnitEstimated: z.boolean(),
  shares: z.number(),
  amount: z.number().nullable(),
  source: z.string(),
  updatedAt: z.string(),
  basis: z.string(),
});

const divCashflowHoldingOut = z.object({
  symbol: z.string(),
  name: z.string(),
  // shares is the selected account view's share count;
  // sharesAccount1/sharesAccount2 always carry the two accounts' split.
  shares: z.number(),
  sharesAccount1: z.number(),
  sharesAccount2: z.number(),
  price: z.number().nullable(),
  priceDate: z.string(),
  marketValue: z.number().nullable(),
  mvSharePct: z.number().nullable(),
  freqLabel: z.string(),
  count12m: z.number(),
  perUnit12m: z.number(),
  amount12m: z.number(),
  rate12mPct: z.number().nullable(),
  contribSharePct: z.number().nullable(),
  historySource: z.string(),
  listingDate: z.string(),
  historyNote: z.string(),
  years: z.array(
    z.object({
      year: z.number(),
      totalPerUnit: z.number().nullable(),
      // totalPerUnit converted at the selected account's current
      // shares (gross); null exactly when totalPerUnit is null.
      amount: z.number().nullable(),
      count: z.number(),
      note: z.string(),
    }),
  ),
  singleCount: z.number(),
  singleMax: z.number().nullable(),
  singleMin: z.number().nullable(),
  singleMedian: z.number().nullable(),
});

// One account view of the cashflow: every figure (calendar month
// totals and detail rows, countdown, market-value / contribution
// shares, trailing-12-month and last-3-years conversions) is
// computed from that account's shares only. combined = account1 + account2.
const divCashflowViewOut = z.object({
  account: z.enum(["combined", "account1", "account2"]),
  label: z.string(),
  totalMarketValue: z.number().nullable(),
  totalAmount12m: z.number(),
  months: z.array(
    z.object({
      month: z.string(),
      label: z.string(),
      announced: z.number(),
      pendingPay: z.number(),
      estimated: z.number(),
      events: z.array(divCashflowEventOut),
    }),
  ),
  countdown: z.array(
    divCashflowEventOut.extend({
      daysToEx: z.number().nullable(),
      daysToPay: z.number().nullable(),
    }),
  ),
  holdings: z.array(divCashflowHoldingOut),
  notes: z.array(z.string()),
});

export const dividendCashflowResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  today: z.string(),
  generatedAt: z.string(),
  windowStartMonth: z.string(),
  windowEndMonth: z.string(),
  views: z.object({
    combined: divCashflowViewOut,
    account1: divCashflowViewOut,
    account2: divCashflowViewOut,
  }),
  advanced: z.object({
    moneydj: z.object({
      status: z.string(),
      fetchedAt: z.string(),
      rows: z.array(
        z.object({
          symbol: z.string(),
          name: z.string(),
          beta1y: z.number().nullable(),
          beta3y: z.number().nullable(),
          note: z.string(),
        }),
      ),
    }),
    goodinfo: z.object({
      status: z.string(),
      fetchedAt: z.string(),
      rows: z.array(
        z.object({
          symbol: z.string(),
          name: z.string(),
          fillRatePct: z.number().nullable(),
          fillDays: z.number().nullable(),
          note: z.string(),
        }),
      ),
    }),
  }),
  sourceStatuses: z.array(
    z.object({
      label: z.string(),
      status: z.string(),
      updatedAt: z.string(),
    }),
  ),
});

export type DivCashflowOut = z.infer<typeof dividendCashflowResponse>;
export type DivCashEvent = z.infer<typeof divCashflowEventOut>;
export type DivCashflowView = z.infer<typeof divCashflowViewOut>;
export type DivAccountKey = DivCashflowView["account"];

// The three account views （兩帳戶分開計， 2026-12-25 改定；預設合計
// 沿用先前直接看合計的習慣）. sharesLabel is the wording every
// basis/note line uses for that view's share count.
export const DIV_ACCOUNTS: Array<{
  key: DivAccountKey;
  label: string;
  sharesLabel: string;
}> = [
  { key: "combined", label: "合計（兩帳戶）", sharesLabel: "目前合計股數" },
  {
    key: "account1",
    label: ACCOUNT_1_LABEL,
    sharesLabel: `目前${ACCOUNT_1_LABEL}股數`,
  },
  {
    key: "account2",
    label: ACCOUNT_2_LABEL,
    sharesLabel: `目前${ACCOUNT_2_LABEL}股數`,
  },
];

export function divMonthKey(iso: string): string {
  return iso.slice(0, 7);
}

export function divAddMonths(monthKey: string, delta: number): string {
  const [y = 1970, m = 1] = monthKey.split("-").map(Number);
  const total = y * 12 + (m - 1) + delta;
  const yy = Math.floor(total / 12);
  const mm = (total % 12) + 1;
  return `${yy}-${String(mm).padStart(2, "0")}`;
}

export function divAddMonthsToIso(iso: string, delta: number): string {
  const [y = 1970, m = 1, d = 1] = iso.split("-").map(Number);
  const total = y * 12 + (m - 1) + delta;
  const yy = Math.floor(total / 12);
  const mm = (total % 12) + 1;
  const lastDay = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
  const dd = Math.min(d, lastDay);
  return `${yy}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
}

export function divMedian(nums: number[]): number | null {
  if (nums.length === 0) return null;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? null;
  const a = sorted[mid - 1];
  const b = sorted[mid];
  return a != null && b != null ? (a + b) / 2 : null;
}

export function divDaysBetween(fromIso: string, toIso: string): number {
  return Math.round(
    (Date.parse(`${toIso}T00:00:00Z`) - Date.parse(`${fromIso}T00:00:00Z`)) /
      86400000,
  );
}

function divRocTextToIso(raw: string): string {
  const m = /(\d{2,3})年(\d{1,2})月(\d{1,2})日/.exec(raw);
  if (!m) return "";
  return `${Number(m[1]) + 1911}-${String(Number(m[2])).padStart(2, "0")}-${String(Number(m[3])).padStart(2, "0")}`;
}

export async function divFetchText(
  url: string,
  timeoutMs = 25000,
): Promise<{ status: number; text: string }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        "Accept-Language": "zh-TW,zh;q=0.9",
      },
      signal: ctrl.signal,
    });
    return { status: res.status, text: await res.text() };
  } finally {
    clearTimeout(timer);
  }
}

export type DivAnnouncedRow = {
  exDate: string;
  payDate: string;
  perUnit: number | null;
};

/** TWSE ETF e添富 配息清單 for one listed ETF: ex-date / payment
 *  date / per-unit amount for the current announcement year.
 *  Rows accumulate in download_cache (merged by ex-date, never
 *  dropped when the announcement year rolls over), checked at
 *  most every 12 hours; a fetch failure serves the stored rows. */
export async function loadEtffortuneDividends(symbol: string): Promise<{
  rows: DivAnnouncedRow[];
  fetchedAt: string;
  error: string;
}> {
  const key = `divcash:etffortune:${symbol}`;
  const storedRow = await dlGet(key);
  const stored = dlParse<{ rows: DivAnnouncedRow[]; fetchedAt: string }>(
    storedRow,
  );
  if (stored && dlIsFresh(storedRow)) {
    return { rows: stored.rows, fetchedAt: stored.fetchedAt, error: "" };
  }
  try {
    const { status, text } = await divFetchText(
      `https://www.twse.com.tw/zh/ETFortune/dividendList?stkNo=${symbol}`,
    );
    if (status !== 200) throw new Error(`HTTP ${status}`);
    const rows: DivAnnouncedRow[] = [];
    for (const tr of text.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
      const cells = [...(tr[1] ?? "").matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map(
        (c) =>
          (c[1] ?? "")
            .replace(/<[^>]+>/g, " ")
            .replace(/\s+/g, " ")
            .trim(),
      );
      if (cells[0] !== symbol) continue;
      const exDate = divRocTextToIso(cells[2] ?? "");
      const payDate = divRocTextToIso(cells[4] ?? "");
      const perUnit = parseNum(cells[5]);
      if (!exDate) continue;
      rows.push({ exDate, payDate, perUnit });
    }
    const merged = new Map<string, DivAnnouncedRow>();
    for (const r of stored?.rows ?? []) merged.set(r.exDate, r);
    for (const r of rows) merged.set(r.exDate, r);
    const out = [...merged.values()].sort((a, b) =>
      a.exDate.localeCompare(b.exDate),
    );
    const fetchedAt = new Date().toISOString();
    await dlPut(
      key,
      "dividend_announced",
      { rows: out, fetchedAt },
      "證交所 ETF e添富配息清單",
      out[out.length - 1]?.exDate ?? null,
      12 * 60 * 60 * 1000,
    );
    return { rows: out, fetchedAt, error: "" };
  } catch (err) {
    return {
      rows: stored?.rows ?? [],
      fetchedAt: stored?.fetchedAt ?? "",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export type DivHistoryEvent = { date: string; perUnit: number };

/** Trailing dividend history for the holdings from TWSE TWT49U
 *  （除權除息計算結果表， 息 rows only). One range fetch covering
 *  the last three calendar years, parsed down to the holdings and
 *  stored in download_cache with a 12-hour check window. */
export async function loadTwt49uHistory(
  symbols: string[],
  today: string,
): Promise<{
  events: Record<string, DivHistoryEvent[]>;
  fetchedAt: string;
  error: string;
}> {
  const fromYear = Number(today.slice(0, 4)) - 2;
  const from = `${fromYear}-01-01`;
  try {
    const { value, fetchedAt } = await cachedDownload<{
      from: string;
      to: string;
      events: Record<string, DivHistoryEvent[]>;
    }>(
      "divcash:twt49u-history",
      "dividend_history",
      "證交所 TWT49U 除權除息計算結果表",
      12 * 60 * 60 * 1000,
      async () => {
        const url =
          "https://www.twse.com.tw/rwd/zh/exRight/TWT49U" +
          `?startDate=${from.replace(/-/g, "")}&endDate=${today.replace(/-/g, "")}&response=json`;
        const data = (await fetchJson(url, 60000)) as {
          stat?: string;
          fields?: string[];
          data?: string[][];
        };
        if (data.stat !== "OK" || !Array.isArray(data.data)) {
          throw new Error("TWT49U 未回傳資料");
        }
        const dateCol = fieldIndex(data.fields, "資料日期");
        const codeCol = fieldIndex(data.fields, "股票代號");
        const cashCol = fieldIndex(data.fields, "權值+息值");
        const typeCol = fieldIndex(data.fields, "權/息");
        const wanted = new Set(symbols);
        const events: Record<string, DivHistoryEvent[]> = {};
        for (const r of data.data) {
          const code = (r[codeCol] ?? "").trim();
          if (!wanted.has(code)) continue;
          // 權 / 權息 rows mix stock-dividend value into
          // 權值+息值； only pure 息 rows are cash per unit.
          if ((r[typeCol] ?? "").trim() !== "息") continue;
          const iso = divRocTextToIso(r[dateCol] ?? "");
          const cash = parseNum(r[cashCol]);
          if (!iso || cash == null || cash <= 0) continue;
          (events[code] ??= []).push({ date: iso, perUnit: cash });
        }
        for (const list of Object.values(events)) {
          list.sort((a, b) => a.date.localeCompare(b.date));
        }
        return { from, to: today, events };
      },
    );
    // A stored payload from an earlier window still serves; the
    // 12-hour check window refreshes the tail regularly.
    return {
      events: value.events,
      fetchedAt: new Date(fetchedAt).toISOString(),
      error: "",
    };
  } catch (err) {
    return {
      events: {},
      fetchedAt: "",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
