/** A cached price stays visible, but never value mixed trading dates together. */
export function valuationDay(dates: Iterable<string | undefined>) {
  let latest = "";
  for (const day of dates) if (day && day > latest) latest = day;
  return latest;
}
export function sameSession(day: string | undefined, reference: string) {
  return !!day && day === reference;
}

export type ValuationCoverage = {
  /** 估值基準日（最新報價日）；無任何報價時 ""。 */
  day: string;
  /** 基準日當日有報價的檔數。 */
  priced: number;
  /** 總檔數。 */
  total: number;
  /** 是否每檔都在基準日有報價（完整估值）。 */
  complete: boolean;
  /** 缺基準日報價的代號（缺價或只有舊報價）。 */
  missing: string[];
};

/** 依每檔報價日期判定估值完整性：缺價保留部分數字、標不完整，
 *  不以舊交易日價格補齊。 */
export function valuationCoverage(
  rows: readonly { code: string; quoteDate?: string }[],
): ValuationCoverage {
  const day = valuationDay(rows.map((r) => r.quoteDate));
  const missing = rows
    .filter((r) => !sameSession(r.quoteDate, day))
    .map((r) => r.code);
  return {
    day,
    priced: rows.length - missing.length,
    total: rows.length,
    complete: rows.length > 0 && missing.length === 0,
    missing,
  };
}

export type ValuationInputRow = {
  code: string;
  shares: number;
  /** 成本合計（股數 × 已含手續費均價），呼叫端算好傳入，
   *  本函式不另加計手續費。 */
  cost: number;
  price: number | null;
  quoteDate?: string;
};

export type ValuationTotals = ValuationCoverage & {
  /** 完整市值：僅 complete（或空帳戶 0）時有值，否則 null 不可得。 */
  totalMarketValue: number | null;
  /** 基準日當日已報價部分市值（部分數字，僅供對照）；
   *  無任何基準日報價且非空時 null。 */
  quotedMarketValue: number | null;
  /** 全部持股成本合計（或 opts.totalCost 覆寫值）。 */
  totalCost: number;
  /** 基準日已報價部分的成本合計。 */
  quotedCost: number;
  /** 未實現損益：僅 complete 時有值。 */
  unrealizedPnl: number | null;
  unrealizedPct: number | null;
};

/**
 * 持股估值合計的唯一共用算法（持股頁／日報 getHoldingsTotals／
 * 問一問／股息現金流共用，不得各自重算）：
 * - 估值基準日 = opts.day（合併多帳戶時由呼叫端傳全域最新報價日，
 *   確保兩帳戶同一基準）或本組最新報價日。
 * - 只有基準日當日有報價的檔位計入市值；舊報價只標日期、
 *   列入 missing，不混合不同交易日冒充完整市值。
 * - 任一檔缺基準日報價 → totalMarketValue / unrealizedPnl 為
 *   null（不可得），quotedMarketValue 保留已取得部分數字。
 * - 空帳戶（無持股）視為完整、合計 0，不阻擋其他帳戶合併。
 * - 成本以傳入 cost（均價已含手續費）為準，不重複加計。
 */
export function valuationTotals(
  rows: readonly ValuationInputRow[],
  opts: { day?: string; totalCost?: number } = {},
): ValuationTotals {
  const held = rows.filter((r) => r.shares > 0);
  const day = opts.day ?? valuationDay(held.map((r) => r.quoteDate));
  const pricedRows = held.filter(
    (r) => r.price != null && sameSession(r.quoteDate, day),
  );
  const missing = held
    .filter((r) => !(r.price != null && sameSession(r.quoteDate, day)))
    .map((r) => r.code);
  const complete = missing.length === 0;
  const quotedMarketValue =
    held.length === 0
      ? 0
      : pricedRows.length > 0
        ? pricedRows.reduce((s, r) => s + r.shares * (r.price ?? 0), 0)
        : null;
  const totalCost =
    opts.totalCost ?? held.reduce((s, r) => s + r.cost, 0);
  const quotedCost = pricedRows.reduce((s, r) => s + r.cost, 0);
  const totalMarketValue = complete ? quotedMarketValue : null;
  const unrealizedPnl =
    totalMarketValue != null ? totalMarketValue - totalCost : null;
  return {
    day,
    priced: pricedRows.length,
    total: held.length,
    complete,
    missing,
    totalMarketValue,
    quotedMarketValue,
    totalCost,
    quotedCost,
    unrealizedPnl,
    unrealizedPct:
      unrealizedPnl != null && totalCost > 0
        ? (unrealizedPnl / totalCost) * 100
        : null,
  };
}
