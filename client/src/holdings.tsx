// 持股 page — split out of pages-personal.tsx (refactor item 19,
// 2026-12-15), logic verbatim: the real-holdings overview (both
// broker accounts, same totals, same change sorting; rows click
// through to that stock's 深入區 on the merged 觀察名單 page), the
// 總市值走勢 / 損益貢獻分解 cards, the manual-trade form and the
// 股息入帳紀錄 card below the overview. The 觀察名單 page lives in
// watchlist.tsx; the shared quote status line (QuoteBar) lives in
// shared.tsx. pages-personal.tsx is now only a re-export shell.

import {
useMemo,
useRef,
useState,
type ReactNode,
} from "react";
import {
keepPreviousData,
useMutation,
useQuery,
useQueryClient,
} from "@tanstack/react-query";
import { FIELDS } from "./fields.generated";
import { api, type ApiResponse } from "./api";
import { DividendRecordsCard } from "./dividends";
import { HoldingsHealthCard } from "./holdings-health";
import {
REAL_HOLDINGS_1,
REAL_HOLDINGS_2,
REAL_TOTAL_COST_1,
REAL_TOTAL_COST_2,
SNAPSHOT_HOLDINGS,
applyTrade,
} from "./data";
import {
GroupBar,
HoldingsTable,
InfoTip,
QuoteBar,
type StockWeeklyForecast,
chgCls,
fmtInt,
fmtMd,
fmtPct,
fmtPrice,
fmtSigned,
useGroupScroll,
} from "./shared";
import { fmtWan, fmtWanSigned } from "./strategy-shared";


type Ledger = ApiResponse<typeof api, "getLedger">;
type Quote = Ledger["quotes"][number];
type RealTrade = ApiResponse<typeof api, "getRealTrades">["trades"][number];

/** Self-hosted synced checkpoint position (personal-sync): the
 *  server's getRealTrades response carries the current synced
 *  positions alongside the manual trades. When a synced row
 *  exists for an account/symbol it IS the current position
 *  (shares / averageCost / buy fees); the screenshot base +
 *  manual-trade timeline only fills symbols with no synced row. */
type SyncedPosition = ApiResponse<
  typeof api,
  "getRealTrades"
>["positions"][number];

async function readSyncedHoldings(): Promise<SyncedPosition[]> {
  const response = await fetch("/sync/personal");
  if (response.status === 403 || response.status === 404) return [];
  if (!response.ok) throw new Error("無法讀取同步持股");
  return (await response.json()).holdings;
}

/** Position timelines (shared by the holdings table, the
 *  總市值走勢 chart and the 損益貢獻分解 drawdown): the user's
 *  manually entered trades are sorted ONCE per account/symbol and
 *  replayed over the broker-screenshot base position — buys add
 *  shares and re-weight the average cost; sells remove shares at
 *  the running average (an oversell flattens the position) —
 *  recording the position state after each trade. The position on
 *  any date is then the last state dated on/before it (the base
 *  state, dated "", applies before the first trade), found by
 *  binary search instead of re-filtering and re-sorting the trade
 *  list for every day × account × symbol. Each step goes through
 *  the shared applyTrade (server/src/real-holdings.ts, the same
 *  helper the server's adjustPosition loops over), so the timeline
 *  figures always agree with the server's per-call adjustment. */
type PositionState = { date: string; shares: number; cost: number };

type AccountTimeline = {
  account: string;
  /** Symbol iteration order: screenshot base keys first, then
   *  manual-trade-only symbols in first-appearance order — the
   *  same order the old per-day rebuild iterated, so daily
   *  summation order (and the exact totals) is unchanged. */
  symbols: string[];
  statesBySymbol: Map<string, PositionState[]>;
};

const HOLDINGS_ACCOUNTS: Array<{
  account: string;
  base: Record<string, { shares: number; avgCost: number }>;
}> = [
  { account: "帳號一", base: REAL_HOLDINGS_1 },
  { account: "帳號二", base: REAL_HOLDINGS_2 },
];

function buildPositionTimelines(trades: RealTrade[]): AccountTimeline[] {
  return HOLDINGS_ACCOUNTS.map(({ account, base }) => {
    const accountTrades = trades.filter((t) => t.account === account);
    const symbols = [
      ...new Set([
        ...Object.keys(base),
        ...accountTrades.map((t) => t.symbol),
      ]),
    ];
    const statesBySymbol = new Map<string, PositionState[]>();
    for (const sym of symbols) {
      const basePos = base[sym];
      const baseShares = basePos?.shares ?? 0;
      let state = {
        shares: baseShares,
        cost: baseShares * (basePos?.avgCost ?? 0),
      };
      const states: PositionState[] = [{ date: "", ...state }];
      const sorted = accountTrades
        .filter((t) => t.symbol === sym)
        .slice()
        .sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
      for (const t of sorted) {
        state = applyTrade(state, t);
        states.push({ date: t.date, ...state });
      }
      statesBySymbol.set(sym, states);
    }
    return { account, symbols, statesBySymbol };
  });
}

function stateToPosition(
  state: PositionState | undefined,
): { shares: number; avgCost: number } {
  if (!state) return { shares: 0, avgCost: 0 };
  return {
    shares: state.shares,
    avgCost: state.shares > 0 ? state.cost / state.shares : 0,
  };
}

/** Position held on `date`: base plus every trade dated on/before
 *  it. A symbol the timeline does not know is a zero position. */
function positionOn(
  timeline: AccountTimeline | undefined,
  symbol: string,
  date: string,
): { shares: number; avgCost: number } {
  const states = timeline?.statesBySymbol.get(symbol);
  if (!states || states.length === 0) return { shares: 0, avgCost: 0 };
  // Last state with state.date <= date; states[0] is the base
  // state dated "", so a match always exists.
  let lo = 0;
  let hi = states.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if ((states[mid]?.date ?? "") <= date) lo = mid;
    else hi = mid - 1;
  }
  return stateToPosition(states[lo]);
}

/** Current position: base plus all recorded trades. */
function latestPosition(
  timeline: AccountTimeline | undefined,
  symbol: string,
): { shares: number; avgCost: number } {
  const states = timeline?.statesBySymbol.get(symbol);
  return stateToPosition(states?.[states.length - 1]);
}

// ---------------------------------------------------------------------------
// One broker account's holdings rows + totals — the single
// implementation behind both the 帳號一 and 帳號二 blocks
// (extracted 2026-12-15, refactor item 19). Each account keeps
// its OWN shares/average costs and subtotal; nothing sums across
// accounts. Market value and per-stock unrealized P/L come from
// the live quote, so they move with the live prices.
//
// `base` is an ORDERED code list （帳號一： SNAPSHOT_HOLDINGS order;
// 帳號二： Object.keys(REAL_HOLDINGS_2) — the orders the two
// blocks always iterated), not the base map: Object.keys(
// REAL_HOLDINGS_1) would sort integer-like 1101/2884 first and
// change row + summation order. The caller computes
// `extraSymbols` (manual-trade-only symbols) because the accounts
// exclude their base sets differently （帳號一 vs SNAPSHOT_HOLDINGS,
// 帳號二 vs REAL_HOLDINGS_2). Name/cat fallbacks are the old
// blocks' own: base rows code/"" （帳號二 verbatim; 帳號一 base codes
// always resolve in the snapshot list), extra rows the trade's
// recorded name then code, cat 手動新增 （帳號二 verbatim; a 帳號一
// extra is never in the snapshot list, so the same chain gave
// the old 帳號一 name/cat).
//
// Total cost is the per-row sum (Σ shares × avgCost, trades-
// adjusted) so the headline agrees with the rows — except
// `fullCostWhenNoTrades` （帳號二's REAL_TOTAL_COST_2), used
// while that account has no manual trades, exactly as before.
// Partial totals sum only the quoted stocks and say so
// (mvNote/pnlNote/totalRowLabel); partial P/L is against those
// stocks' own cost sum, never the full cost.
// ---------------------------------------------------------------------------

type AccountHoldingRow = {
  code: string;
  name: string;
  cat: string;
  close: number | null;
  chg: number | null;
  /** The price's own timestamp, shown when the quote is from an
   *  earlier session than the index quote (the server returns
   *  the newest non-null price, never a blank). */
  quoteDate: string;
  quoteTime: string;
  shares: number;
  avgCost: number;
  cost: number;
  mv: number | null;
  pnl: number | null;
  pnlPct: number | null;
};

type AccountHoldings = {
  rows: AccountHoldingRow[];
  fullCost: number;
  quotedCount: number;
  missingCount: number;
  allQuoted: boolean;
  totalMV: number | null;
  quotedCost: number;
  totalPnl: number | null;
  totalPnlPct: number | null;
  /** 缺報價文案 under 總市值 / 未實現損益， and the 合計 footer label. */
  mvNote: string;
  pnlNote: string;
  totalRowLabel: string;
};

function useAccountHoldings(
  base: readonly string[],
  account: string,
  extraSymbols: readonly string[],
  opts: {
    timeline: AccountTimeline | undefined;
    quotesBySymbol: Map<string, Quote>;
    realTrades: RealTrade[];
    /** True when the index quote is live （即時價 vs 最新價 wording). */
    live: boolean;
    /** Stated total cost used while the account has no manual
     *  trades and no synced checkpoint positions. */
    fullCostWhenNoTrades?: number;
    /** Synced checkpoint positions for this account (self-hosted). */
    synced?: SyncedPosition[];
  },
): AccountHoldings {
  const { timeline, quotesBySymbol, realTrades, live, fullCostWhenNoTrades, synced } =
    opts;
  return useMemo(() => {
    const syncedFor = (code: string) =>
      synced?.find((row) => row.code === code);
    const rowFor = (code: string, extra: boolean): AccountHoldingRow => {
      const snap = SNAPSHOT_HOLDINGS.find((h) => h.code === code);
      const q = quotesBySymbol.get(code);
      const syncedRow = syncedFor(code);
      const adj = syncedRow
        ? { shares: syncedRow.shares, avgCost: syncedRow.averageCost }
        : latestPosition(timeline, code);
      const cost =
        adj.shares * adj.avgCost +
        (syncedRow ? syncedRow.buyFeeCents / 100 : 0);
      const mv = q?.latest != null ? adj.shares * q.latest : null;
      const pnl = mv != null ? mv - cost : null;
      return {
        code,
        name: extra
          ? (syncedRow?.name ||
            snap?.name ||
            realTrades.find((t) => t.symbol === code && t.name)?.name ||
            code)
          : (snap?.name ?? code),
        cat: extra ? (snap?.cat ?? "手動新增") : (snap?.cat ?? ""),
        close: q?.latest ?? null,
        chg: q?.changePct ?? null,
        quoteDate: q?.tradeDate ?? "",
        quoteTime: q?.tradeTime ?? "",
        shares: adj.shares,
        avgCost: adj.avgCost,
        cost,
        mv,
        pnl,
        pnlPct: pnl != null && cost > 0 ? (pnl / cost) * 100 : null,
      };
    };
    // A synced zero-share row is a closed position: hide it. Rows
    // with no synced record keep showing (screenshot base rows).
    const rows = [
      ...base.map((code) => rowFor(code, false)),
      ...extraSymbols.map((code) => rowFor(code, true)),
    ].filter((row) => row.shares > 0 || !syncedFor(row.code));
    const hasTrades =
      realTrades.some((t) => t.account === account) ||
      (synced?.some((row) => row.checkpoint) ?? false);
    const fullCost =
      fullCostWhenNoTrades != null && !hasTrades
        ? fullCostWhenNoTrades
        : rows.reduce((s, h) => s + h.cost, 0);
    const quotedCount = rows.filter((h) => h.mv != null).length;
    const missingCount = rows.length - quotedCount;
    const allQuoted = missingCount === 0;
    const totalMV =
      quotedCount > 0 ? rows.reduce((s, h) => s + (h.mv ?? 0), 0) : null;
    const quotedCost = rows.reduce(
      (s, h) => s + (h.mv != null ? h.cost : 0),
      0,
    );
    const totalPnl =
      totalMV != null
        ? totalMV - (allQuoted ? fullCost : quotedCost)
        : null;
    const totalPnlDenom = allQuoted ? fullCost : quotedCost;
    const totalPnlPct =
      totalPnl != null && totalPnlDenom > 0
        ? (totalPnl / totalPnlDenom) * 100
        : null;
    const mvNote = allQuoted
      ? `${rows.length} 檔股數 × ${live ? "即時價" : "最新價"}加總`
      : totalMV != null
        ? `已取得 ${quotedCount}/${rows.length} 檔加總・缺 ${missingCount} 檔未計入`
        : `行情待更新（已取得 ${quotedCount}/${rows.length} 檔）`;
    const pnlNote = allQuoted
      ? `總市值 − 總成本 NT$${fmtInt(fullCost)}・${fmtPct(totalPnlPct)}`
      : totalPnl != null
        ? `已取得 ${quotedCount} 檔市值 − 其成本 NT$${fmtInt(quotedCost)}・${fmtPct(totalPnlPct)}（缺 ${missingCount} 檔未計入）`
        : `總市值 − 總成本 NT$${fmtInt(fullCost)}・${fmtPct(totalPnlPct)}`;
    const totalRowLabel = allQuoted
      ? "合計・" + account + "（" + rows.length + " 檔）"
      : `合計・${account}（已取得 ${quotedCount}/${rows.length} 檔）`;
    return {
      rows,
      fullCost,
      quotedCount,
      missingCount,
      allQuoted,
      totalMV,
      quotedCost,
      totalPnl,
      totalPnlPct,
      mvNote,
      pnlNote,
      totalRowLabel,
    };
  }, [
    base,
    account,
    extraSymbols,
    timeline,
    quotesBySymbol,
    realTrades,
    live,
    fullCostWhenNoTrades,
    synced,
  ]);
}

/** Ordered base code lists for useAccountHoldings (module-level so
 *  the hook's memo deps stay stable): 帳號一 in SNAPSHOT_HOLDINGS
 *  order, 帳號二 in Object.keys(REAL_HOLDINGS_2) order — the
 *  iteration orders the two account blocks always used. */
const TW_BASE_CODES: readonly string[] = SNAPSHOT_HOLDINGS.map((h) => h.code);
const KGI_BASE_CODES: readonly string[] = Object.keys(REAL_HOLDINGS_2);

// ---------------------------------------------------------------------------
// 總市值走勢 — daily total market value of the real holdings, drawn
// from the stored quote snapshots (getHoldingsValueHistory): each
// trade date contributes its LAST recorded quote per symbol, priced
// against the shares held on that date (broker-screenshot base —
// 帳號一 from the 2026-11-18 position record, 帳號二 from 2026-12-01 —
// plus the manual trades recorded up to that date). Dates before a
// symbol's snapshot window are filled server-side with Yahoo
// historical daily closes, and the recorded positions are priced
// over that whole span, so the curve reaches back to the earliest
// date the historical closes cover (about a year); the pre-snapshot
// segment is a backcast of the recorded positions at historical
// closes, not a recorded daily value. A date enters a series only
// when EVERY symbol held that day has a recorded price: missing
// days are omitted, never interpolated or carried forward. The
// combined series needs both accounts present on the same date.
// Today's point is the day's latest snapshot so far and moves with
// the live quotes. The same card also draws the unrealised P/L
// trend: each day's P/L = that day's total market value − that
// day's total cost, where the day's cost is the same day's
// positions valued at their per-date average costs (screenshot
// base plus manual trades up to that date — the holdings
// overview's unrealised P/L basis). A day whose cost cannot be
// rebuilt on that same complete-price basis stays out of the P/L
// series too; nothing is filled in.
// ---------------------------------------------------------------------------

type ValuePoint = { date: string; total: number; cost: number | null };

/** Shared daily holdings series for the 總市值走勢 chart and the
 *  損益貢獻分解 drawdown — one query (same key as before, so the
 *  two cards still share one fetch) and one computation over the
 *  position timelines, instead of each card re-deriving every
 *  day's positions on its own. `combinedPnl` is the drawdown's
 *  basis: the same complete days as `combined`, with total/cost
 *  accumulated account-by-account in the order the drawdown card
 *  originally summed them, so its figures are unchanged. */
function useHoldingsDailySeries(trades: RealTrade[], positions: SyncedPosition[] = []) {
  const symbols = useMemo(() => {
    const set = new Set<string>([
      ...Object.keys(REAL_HOLDINGS_1),
      ...Object.keys(REAL_HOLDINGS_2),
      ...positions.map((pos) => pos.code),
    ]);
    for (const t of trades) set.add(t.symbol);
    return [...set];
  }, [trades, positions]);
  const histQ = useQuery({
    queryKey: ["holdings-value-history", symbols.join(",")],
    queryFn: () => api.getHoldingsValueHistory({ symbols }),
    staleTime: 5 * 60 * 1000,
    placeholderData: keepPreviousData,
    refetchInterval: 15 * 60 * 1000,
  });
  const timelines = useMemo(
    () => buildPositionTimelines(trades),
    [trades],
  );

  const series = useMemo(() => {
    // Positions held in one account on one date: the screenshot base
    // positions are priced over the whole price span (including
    // the historical-close backfill before the position record's
    // own start date — a backcast of the recorded positions); the
    // account's manual trades apply from their own dates onward.
    // Each entry also carries the position's cost that day
    // (shares × the per-date average cost from the timeline),
    // the same basis the holdings overview uses for unrealised
    // P/L, so a day's P/L point is total − cost.
    const positionsOn = (
      timeline: AccountTimeline | undefined,
      date: string,
    ): Map<string, { shares: number; cost: number | null }> => {
      const account = timeline?.account ?? "";
      const syncedRows = positions.filter((pos) => pos.account === account);
      const map = new Map<string, { shares: number; cost: number | null }>();
      if (syncedRows.length === 0) {
        for (const sym of timeline?.symbols ?? []) {
          const adj = positionOn(timeline, sym, date);
          if (adj.shares > 0)
            map.set(sym, {
              shares: adj.shares,
              cost: adj.shares * adj.avgCost,
            });
        }
        return map;
      }
      // Synced account: start from the current synced position and
      // unwind manual trades recorded AFTER the date, newest
      // first. Reversing a buy subtracts shares and price x shares
      // from cost (exact); reversing a sell restores shares at the
      // running average (sells never change the average). If the
      // position is flat when a sell must be reversed, or the
      // symbol has no synced row, that day's cost is unknowable
      // and stays null (the day leaves the P/L series only).
      const syms = new Set<string>([
        ...syncedRows.map((pos) => pos.code),
        ...trades.filter((tr) => tr.account === account).map((tr) => tr.symbol),
      ]);
      for (const sym of syms) {
        const base = syncedRows.find((pos) => pos.code === sym);
        let shares = base?.shares ?? 0;
        let cost = shares * (base?.averageCost ?? 0);
        let costKnown = base != null;
        const later = trades
          .filter((tr) => tr.account === account && tr.symbol === sym && tr.date > date)
          .sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
        for (const tr of later) {
          if (tr.side === "buy") {
            shares -= tr.shares;
            if (costKnown) cost -= tr.shares * tr.price;
          } else {
            if (shares > 0 && costKnown) cost += tr.shares * (cost / shares);
            else if (shares === 0) costKnown = false;
            shares += tr.shares;
          }
        }
        if (shares > 0)
          map.set(sym, { shares, cost: costKnown ? cost : null });
      }
      return map;
    };
    // A day point only when every held symbol has a recorded price
    // that day — otherwise the day is left out of the series
    // entirely (its cost is not carried into the P/L series
    // either; nothing is interpolated or carried forward).
    const dayPoint = (
      positions: Map<string, { shares: number; cost: number | null }>,
      closes: Record<string, number>,
      date: string,
    ): ValuePoint | null => {
      if (positions.size === 0) return null;
      let total = 0;
      let cost: number | null = 0;
      for (const [sym, pos] of positions) {
        const px = closes[sym];
        if (px == null) return null;
        total += pos.shares * px;
        if (pos.cost == null) cost = null;
        else if (cost != null) cost += pos.cost;
      }
      return { date, total, cost };
    };
    const tw: ValuePoint[] = [];
    const kgi: ValuePoint[] = [];
    const combined: ValuePoint[] = [];
    const combinedPnl: Array<{ date: string; pnl: number }> = [];
    for (const d of histQ.data?.days ?? []) {
      const twPositions = positionsOn(timelines[0], d.date);
      const twPoint = dayPoint(twPositions, d.closes, d.date);
      if (twPoint != null) tw.push(twPoint);
      const kgiPositions = positionsOn(timelines[1], d.date);
      const kgiPoint = dayPoint(kgiPositions, d.closes, d.date);
      if (kgiPoint != null) kgi.push(kgiPoint);
      if (twPoint != null && kgiPoint != null) {
        combined.push({
          date: d.date,
          total: twPoint.total + kgiPoint.total,
          cost:
            twPoint.cost != null && kgiPoint.cost != null
              ? twPoint.cost + kgiPoint.cost
              : null,
        });
        // Drawdown basis, summed in the original account-by-
        // account order (帳號一 rows, then 帳號二 rows). Both points
        // are complete here, so every held symbol has a price.
        let total = 0;
        let cost: number | null = 0;
        for (const positions of [twPositions, kgiPositions]) {
          for (const [sym, pos] of positions) {
            const px = d.closes[sym];
            if (px == null) continue;
            total += pos.shares * px;
            if (pos.cost == null) cost = null;
            else if (cost != null) cost += pos.cost;
          }
        }
        if (cost != null)
          combinedPnl.push({ date: d.date, pnl: total - cost });
      }
    }
    return { tw, kgi, combined, combinedPnl };
  }, [histQ.data, timelines, positions, trades]);

  return { histQ, series };
}

function HoldingsValueChart({
  trades,
  positions,
}: {
  trades: RealTrade[];
  positions: SyncedPosition[];
}) {
  const [view, setView] = useState<"combined" | "tw" | "kgi">("combined");
  const [metric, setMetric] = useState<"value" | "pnl">("value");
  const { histQ, series } = useHoldingsDailySeries(trades, positions);

  const rawPoints =
    view === "combined"
      ? series.combined
      : view === "tw"
        ? series.tw
        : series.kgi;
  const viewLabel =
    view === "combined"
      ? "合併合計"
      : view === "tw"
        ? "帳號一"
        : "帳號二";
  const isPnl = metric === "pnl";
  // A day whose cost cannot be rebuilt stays out of the P/L
  // series (its market value is known, only its cost is not).
  const points = isPnl
    ? rawPoints.filter((pt) => pt.cost != null)
    : rawPoints;
  const metricLabel = isPnl ? "未實現損益" : "總市值";
  const valueOf = (p: ValuePoint) =>
    isPnl ? p.total - (p.cost ?? 0) : p.total;
  const fmtVal = (v: number) => (isPnl ? fmtSigned(v) : fmtInt(v));

  let chart: ReactNode = null;
  if (histQ.isPending) {
    chart = <p className="sub">{metricLabel}走勢載入中…</p>;
  } else if (points.length === 0) {
    chart = (
      <p className="sub" style={{ margin: 0 }}>
        {viewLabel}目前還沒有完整的每日{metricLabel}紀錄：
        {isPnl
          ? "某日所有持股都有報價快照、且當日成本能完整重建才會列入"
          : "某日所有持股都有報價快照才會列入"}
        ，目前 0 個紀錄日，隨每日行情更新逐日累積。
      </p>
    );
  } else if (points.length === 1) {
    const only = points[0];
    chart = (
      <p className="sub" style={{ margin: 0 }}>
        {viewLabel}目前只有 1 個紀錄日（{only?.date}，{metricLabel}{" "}
        {fmtVal(only != null ? valueOf(only) : 0)} 元），累積到 2
        個交易日後就會畫出走勢線。
      </p>
    );
  } else {
    const w = 640;
    const h = 206;
    const padL = 6;
    const padR = 6;
    const padT = 14;
    const padB = 56;
    const values = points.map(valueOf);
    const rawMin = Math.min(...values);
    const rawMax = Math.max(...values);
    // The P/L curve is framed around the zero line: the domain
    // always includes 0, so above zero reads as profit and below
    // zero as loss.
    const min = isPnl ? Math.min(0, rawMin) : rawMin;
    const max = isPnl ? Math.max(0, rawMax) : rawMax;
    const span = max - min || 1;
    const x = (i: number) =>
      padL + (i / (points.length - 1)) * (w - padL - padR);
    const y = (v: number) =>
      h - padB - ((v - min) / span) * (h - padT - padB);
    const line = points
      .map((_p, i) => `${x(i).toFixed(1)},${y(values[i] ?? 0).toFixed(1)}`)
      .join(" ");
    const baseY = isPnl ? y(0) : h - padB;
    const area = `${padL},${baseY.toFixed(1)} ${line} ${(w - padR).toFixed(1)},${baseY.toFixed(1)}`;
    const first = points[0];
    const last = points[points.length - 1];
    const firstVal = first != null ? valueOf(first) : 0;
    const lastVal = last != null ? valueOf(last) : 0;
    // Month starts on the x axis: the first point of each month in
    // the series gets a month label (12月、1月…) below the date row,
    // and a faint vertical divider separates months after the first.
    const monthStarts = points
      .map((p, i) => ({ p, i }))
      .filter(
        ({ p, i }) =>
          i === 0 || p.date.slice(0, 7) !== points[i - 1]?.date.slice(0, 7),
      );
    const monthLabel = (date: string) =>
      `${Number(date.slice(5, 7))}月`;
    const change = lastVal - firstVal;
    const changePct =
      !isPnl && first != null && first.total > 0
        ? (change / first.total) * 100
        : null;
    // P/L line segments split at each zero crossing (linearly
    // interpolated) so the above-zero part draws in the gain
    // colour and the below-zero part in the loss colour; each
    // segment's area closes onto the zero line.
    type PnlSeg = { pts: string; xs: number[]; up: boolean };
    const pnlSegs: PnlSeg[] = [];
    if (isPnl) {
      let cur: { xy: string[]; xs: number[]; up: boolean } | null = null;
      const flush = () => {
        if (cur != null && cur.xy.length > 1)
          pnlSegs.push({ pts: cur.xy.join(" "), xs: cur.xs, up: cur.up });
      };
      for (let i = 0; i < points.length; i++) {
        const v = values[i] ?? 0;
        const xy = `${x(i).toFixed(1)},${y(v).toFixed(1)}`;
        if (i === 0) {
          cur = { xy: [xy], xs: [x(i)], up: v >= 0 };
          continue;
        }
        const pv = values[i - 1] ?? 0;
        if ((pv >= 0) === (v >= 0)) {
          cur?.xy.push(xy);
          cur?.xs.push(x(i));
        } else {
          const t = Math.abs(pv) / (Math.abs(pv) + Math.abs(v));
          const cx = x(i - 1) + t * (x(i) - x(i - 1));
          const cxy = `${cx.toFixed(1)},${y(0).toFixed(1)}`;
          cur?.xy.push(cxy);
          cur?.xs.push(cx);
          flush();
          cur = { xy: [cxy, xy], xs: [cx, x(i)], up: v >= 0 };
        }
      }
      flush();
    }
    chart = (
      <div>
        <svg
          viewBox={`0 0 ${w} ${h}`}
          style={{ width: "100%", height: "auto", display: "block" }}
          role="img"
          aria-label={`${viewLabel}${metricLabel}走勢：${first?.date ?? ""} ${fmtVal(firstVal)} 元至 ${last?.date ?? ""} ${fmtVal(lastVal)} 元`}
        >
          {isPnl ? (
            pnlSegs.map((s, si) => (
              <polygon
                key={`pnl-area-${si}`}
                points={`${(s.xs[0] ?? padL).toFixed(1)},${y(0).toFixed(1)} ${s.pts} ${(s.xs[s.xs.length - 1] ?? w - padR).toFixed(1)},${y(0).toFixed(1)}`}
                fill={s.up ? "var(--up)" : "var(--down)"}
                opacity={0.1}
              />
            ))
          ) : (
            <polygon points={area} fill="var(--accent)" opacity={0.08} />
          )}
          {!(isPnl && max === 0) && (
            <line
              x1={padL}
              y1={y(max)}
              x2={w - padR}
              y2={y(max)}
              stroke="var(--border)"
              strokeDasharray="3 4"
            />
          )}
          {!(isPnl && min === 0) && (
            <line
              x1={padL}
              y1={y(min)}
              x2={w - padR}
              y2={y(min)}
              stroke="var(--border)"
              strokeDasharray="3 4"
            />
          )}
          {isPnl && (
            <line
              x1={padL}
              y1={y(0)}
              x2={w - padR}
              y2={y(0)}
              stroke="var(--dim)"
              strokeWidth="1.2"
            />
          )}
          {monthStarts
            .filter(({ i }) => i > 0)
            .map(({ p, i }) => (
              <line
                key={`month-div-${p.date}`}
                x1={x(i)}
                y1={padT}
                x2={x(i)}
                y2={h - padB}
                stroke="var(--border)"
                strokeDasharray="2 4"
                opacity={0.7}
              />
            ))}
          <text x={padL} y={y(max) - 4} fontSize={11} fill="var(--dim)">
            高 {isPnl ? fmtWanSigned(max) : fmtWan(max, { rounding: "math" })}
          </text>
          <text x={padL} y={y(min) + 13} fontSize={11} fill="var(--dim)">
            低 {isPnl ? fmtWanSigned(min) : fmtWan(min, { rounding: "math" })}
          </text>
          {isPnl && min < 0 && max > 0 && (
            <text x={padL} y={y(0) - 4} fontSize={11} fill="var(--dim)">
              0
            </text>
          )}
          {isPnl ? (
            pnlSegs.map((s, si) => (
              <polyline
                key={`pnl-line-${si}`}
                points={s.pts}
                fill="none"
                stroke={s.up ? "var(--up)" : "var(--down)"}
                strokeWidth="2"
                strokeLinejoin="round"
              />
            ))
          ) : (
            <polyline
              points={line}
              fill="none"
              stroke="var(--accent)"
              strokeWidth="2"
              strokeLinejoin="round"
            />
          )}
          {points.map((p, i) => (
            <circle
              key={p.date}
              cx={x(i)}
              cy={y(values[i] ?? 0)}
              r={i === points.length - 1 ? 3.5 : 2}
              fill={
                isPnl
                  ? (values[i] ?? 0) >= 0
                    ? "var(--up)"
                    : "var(--down)"
                  : "var(--accent)"
              }
            />
          ))}
          <text
            x={w - padR}
            y={y(lastVal) - 7}
            fontSize={12}
            fontWeight={600}
            fill="var(--text)"
            textAnchor="end"
          >
            {fmtVal(lastVal)}
          </text>
          <text x={padL} y={h - 22} fontSize={11} fill="var(--dim)">
            {first?.date}
          </text>
          <text
            x={w - padR}
            y={h - 22}
            fontSize={11}
            fill="var(--dim)"
            textAnchor="end"
          >
            {last?.date}
          </text>
          {monthStarts.map(({ p, i }) => (
            <text
              key={`month-${p.date}`}
              x={x(i)}
              y={h - 6}
              fontSize={11}
              fontWeight={600}
              fill="var(--dim)"
              textAnchor={
                i === 0
                  ? "start"
                  : i === points.length - 1
                    ? "end"
                    : "middle"
              }
            >
              {monthLabel(p.date)}
            </text>
          ))}
        </svg>
        <div
          className="sub"
          style={{
            margin: "8px 0 0",
            display: "flex",
            flexDirection: "column",
            gap: "6px",
            lineHeight: 1.7,
          }}
        >
          <p
            style={{
              margin: 0,
              display: "flex",
              flexWrap: "wrap",
              gap: "4px 14px",
            }}
          >
            <span>
              {first?.date} → {last?.date}・共 {points.length} 個紀錄日
            </span>
            <span>
              {first?.date} {metricLabel} {fmtVal(firstVal)}
            </span>
            <span>
              → {last?.date} {metricLabel} {fmtVal(lastVal)}
            </span>
            <span>
              區間變化{" "}
              <span className={chgCls(change)}>
                {fmtSigned(change)}
                {!isPnl && <>（{fmtPct(changePct)}）</>}
              </span>
            </span>
          </p>
        </div>
      </div>
    );
  }

  return (
    <section className="card" aria-label="總市值走勢">
      <h2>
        總市值走勢{" "}
        <InfoTip text="以系統保存的每日報價快照計算：每個交易日取當日最後一筆快照價格，乘上當日股數——券商截圖部位（帳號一 2026-11-18、帳號二 2026-12-01 的部位紀錄）疊加該日以前的手動買賣紀錄調整。快照開始之前的日期改用歷史收盤價（上市標的證交所 STOCK_DAY 官方收盤，上櫃標的 Yahoo Finance），股數以同一份部位紀錄回推計算，所以曲線能往前延伸到歷史收盤價涵蓋的最早日期（約一年）；那段是回推值，不是當日實際紀錄的市值。某日只要有一檔持股缺當日價格，該日就不列入，不補值、不推估；今日的點是當日最新一筆快照，盤中會隨行情變動。合併合計只計兩帳戶同日都有價格的日子。切換到未實現損益時，每個紀錄日的損益＝當日總市值 − 當日總成本，當日成本以當日各檔股數 × 當日平均成本（同樣的部位重建方式）逐檔加總，與持股總覽的未實現損益同一口徑；零線以上為賺、以下為虧，成本無法完整重建的日子同樣不列入、不補值。" />
      </h2>
      <div
        className="seg segwrap compact"
        role="group"
        aria-label="走勢指標"
        style={{ margin: "10px 0 0" }}
      >
        <button
          type="button"
          className={metric === "value" ? "on" : ""}
          aria-pressed={metric === "value"}
          onClick={() => setMetric("value")}
        >
          總市值
        </button>
        <button
          type="button"
          className={metric === "pnl" ? "on" : ""}
          aria-pressed={metric === "pnl"}
          onClick={() => setMetric("pnl")}
        >
          未實現損益
        </button>
      </div>
      <div
        className="seg segwrap compact"
        role="group"
        aria-label="總市值走勢範圍"
        style={{ margin: "8px 0 12px" }}
      >
        <button
          type="button"
          className={view === "combined" ? "on" : ""}
          aria-pressed={view === "combined"}
          onClick={() => setView("combined")}
        >
          合併合計
        </button>
        <button
          type="button"
          className={view === "tw" ? "on" : ""}
          aria-pressed={view === "tw"}
          onClick={() => setView("tw")}
        >
          帳號一
        </button>
        <button
          type="button"
          className={view === "kgi" ? "on" : ""}
          aria-pressed={view === "kgi"}
          onClick={() => setView("kgi")}
        >
          帳號二
        </button>
      </div>
      {chart}
    </section>
  );
}

// ---------------------------------------------------------------------------
// 損益貢獻分解 (added 2026-12-11) — per-stock decomposition of the
// CURRENT unrealised P/L: every held stock's unrealised P/L amount
// and its share of the total, sorted winners first, drawn as
// diverging horizontal bars. The two broker accounts are combined
// here (a code held in both is summed; each account's leg uses its
// own average cost, exactly as the overview blocks compute it) —
// this card is the one place the two accounts' P/L is added
// together, and it says so. Rows without a live price have no
// current P/L: they stay out and are counted, never estimated.
// The 附帶 concentration summary (top-3 share) and the P/L trend's
// maximum drawdown from its peak come from the same numbers: the
// drawdown replays the combined daily P/L series on the exact
// basis of the 總市值走勢 card above (a date counts only when
// both accounts have a complete set of recorded prices that day;
// nothing is filled in). Facts only — no buy/sell advice.
// ---------------------------------------------------------------------------

type PnlContribRow = {
  code: string;
  name: string;
  pnl: number;
  cost: number;
  mv: number;
  shares: number;
  // Latest quote date behind mv (the 持股健檢 card states it).
  quoteDate: string;
};

function PnlContributionCard({
  rows,
  missingCount,
  trades,
  positions,
  onGoDetail,
}: {
  rows: PnlContribRow[];
  missingCount: number;
  trades: RealTrade[];
  positions: SyncedPosition[];
  onGoDetail: (code: string) => void;
}) {
  // Drawdown basis from the shared daily series (same query key
  // as HoldingsValueChart, so React Query shares one fetch with
  // the trend card; the per-day positions come from the shared
  // position timelines, not a second inline rebuild).
  const { series } = useHoldingsDailySeries(trades, positions);
  const drawdown = useMemo(() => {
    const pts = series.combinedPnl;
    if (pts.length < 2) return null;
    let peak = pts[0]?.pnl ?? 0;
    let peakDate = pts[0]?.date ?? "";
    let worst: {
      amount: number;
      peakDate: string;
      peak: number;
      troughDate: string;
      trough: number;
    } | null = null;
    for (const p of pts) {
      if (p.pnl > peak) {
        peak = p.pnl;
        peakDate = p.date;
      }
      const dd = p.pnl - peak;
      if (worst == null || dd < worst.amount) {
        worst = {
          amount: dd,
          peakDate,
          peak,
          troughDate: p.date,
          trough: p.pnl,
        };
      }
    }
    return { points: pts.length, worst };
  }, [series.combinedPnl]);

  const sorted = rows.slice().sort((a, b) => b.pnl - a.pnl);
  const total = sorted.reduce((s, r) => s + r.pnl, 0);
  const gains = sorted.filter((r) => r.pnl > 0);
  const losses = sorted.filter((r) => r.pnl < 0);
  const gainSum = gains.reduce((s, r) => s + r.pnl, 0);
  const lossSum = losses.reduce((s, r) => s + r.pnl, 0);
  const top3 = sorted.slice(0, 3);
  const top3Sum = top3.reduce((s, r) => s + r.pnl, 0);
  const top3Share = total !== 0 ? (top3Sum / total) * 100 : null;
  const maxAbs = sorted.reduce((m, r) => Math.max(m, Math.abs(r.pnl)), 0);
  const shareOf = (r: PnlContribRow) =>
    total !== 0 ? (r.pnl / total) * 100 : null;

  return (
    <section className="card" aria-label="損益貢獻分解">
      <h2>
        損益貢獻分解{" "}
        <InfoTip text="以目前（當日）未實現損益為基準：逐檔未實現損益＝目前市值 − 成本（股數 × 平均成本，手動買賣紀錄已調整），與上方持有總覽同一口徑。帳號一與帳號二兩帳戶在此合併計算——同代號在兩帳戶都有持股時，兩邊損益相加（各用各帳戶自己的平均成本），這是本頁唯一把兩帳戶損益加總的地方，總覽區塊仍分開列示。佔總損益比重＝該檔損益 ÷ 全部持股未實現損益合計；總損益為正時，賺錢檔比重為正、賠錢檔為負，單檔比重可能超過 100%（其餘檔在虧損）。橫條以金額絕對值最大的那一檔為滿格比例，中線為零。集中度的「前 3 檔」是損益最大的 3 檔。最大回檔取自「走勢」組的合併未實現損益序列：每個紀錄日的損益減去到當日為止的歷史高點，最深的一段即最大回檔；某日任一帳戶缺價就不列入、不補值。缺即時價的持股沒有目前損益，不列入本表也不計入合計，檔數另行標示。只呈現事實，不提供買賣建議。" />
      </h2>
      <p className="sub">
        兩帳戶合併・依未實現損益由大到小排序（賺的在前、賠的在後）・點股票前往觀察名單深入區
      </p>
      {sorted.length === 0 ? (
        <p className="sub" style={{ margin: 0 }}>
          目前沒有可計算損益的持股（尚無即時價），有報價後會逐檔列出。
        </p>
      ) : (
        <>
          <div className="pf-summary">
            <div className="pf-box">
              <div className="lab">總未實現損益（元・兩帳戶合併）</div>
              <div className={`val num ${chgCls(total)}`}>
                {fmtSigned(total)}
              </div>
              <div className="note">
                {sorted.length} 檔有報價持股逐檔加總
                {missingCount > 0 ? `・缺價 ${missingCount} 檔未計入` : ""}
              </div>
            </div>
            <div className="pf-box">
              <div className="lab">賺錢檔合計（元）</div>
              <div className={`val num ${chgCls(gainSum)}`}>
                {gains.length > 0 ? fmtSigned(gainSum) : "—"}
              </div>
              <div className="note">{gains.length} 檔未實現獲利</div>
            </div>
            <div className="pf-box">
              <div className="lab">賠錢檔合計（元）</div>
              <div className={`val num ${chgCls(lossSum)}`}>
                {losses.length > 0 ? fmtSigned(lossSum) : "—"}
              </div>
              <div className="note">{losses.length} 檔未實現虧損</div>
            </div>
            <div className="pf-box">
              <div className="lab">前 3 檔貢獻佔比</div>
              <div className="val num">
                {top3Share != null ? fmtPct(top3Share) : "—"}
              </div>
              <div className="note">
                {top3.map((r) => r.name).join("、")}合計{" "}
                {fmtSigned(top3Sum)} 元
              </div>
            </div>
          </div>
          <div className="note-box">
            {drawdown == null ? (
              <>
                損益趨勢自高點最大回檔：紀錄日不足 2
                天（需兩帳戶同日都有完整報價才列入），尚無法計算。
              </>
            ) : drawdown.worst == null || drawdown.worst.amount >= 0 ? (
              <>
                損益趨勢自高點最大回檔：共 {drawdown.points}{" "}
                個紀錄日，期間損益未曾自高點回落（最大回檔 0 元）。
              </>
            ) : (
              <>
                損益趨勢自高點最大回檔：{drawdown.worst.peakDate} 高點{" "}
                {fmtSigned(drawdown.worst.peak)} 元 →{" "}
                {drawdown.worst.troughDate}{" "}
                {fmtSigned(drawdown.worst.trough)} 元，回檔{" "}
                <b>{fmtSigned(drawdown.worst.amount)} 元</b>
                {drawdown.worst.peak > 0
                  ? `（${fmtPct((drawdown.worst.amount / drawdown.worst.peak) * 100)}）`
                  : ""}
                ・共 {drawdown.points} 個紀錄日
              </>
            )}
          </div>
          <div className="pnlc-head" aria-hidden="true">
            <span>股票</span>
            <span>損益分布（左：虧損・右：獲利）</span>
            <span className="r">未實現損益（元）</span>
            <span className="r">佔總損益</span>
          </div>
          <div className="pnlc-list">
            {sorted.map((r) => {
              const share = shareOf(r);
              const w =
                maxAbs > 0 ? (Math.abs(r.pnl) / maxAbs) * 50 : 0;
              return (
                <div className="pnlc-row" key={r.code}>
                  <button
                    type="button"
                    className="pnlc-name"
                    aria-label={`${r.code} ${r.name}・未實現損益 ${fmtSigned(r.pnl)} 元・在觀察名單深入區開啟`}
                    onClick={() => onGoDetail(r.code)}
                  >
                    <span className="pnlc-code num">{r.code}</span>
                    {r.name}
                  </button>
                  <div
                    className="pnlc-track"
                    role="img"
                    aria-label={`${r.name} 未實現損益 ${fmtSigned(r.pnl)} 元`}
                  >
                    {r.pnl !== 0 ? (
                      <span
                        className={`pnlc-bar ${r.pnl > 0 ? "gain" : "loss"}`}
                        style={{ width: `${w}%` }}
                      />
                    ) : null}
                  </div>
                  <span className={`pnlc-amt num ${chgCls(r.pnl)}`}>
                    {fmtSigned(r.pnl)}
                  </span>
                  <span className="pnlc-share">
                    {share != null ? fmtPct(share) : "—"}
                  </span>
                </div>
              );
            })}
          </div>
          {missingCount > 0 ? (
            <p className="sub" style={{ marginTop: 8 }}>
              缺即時價 {missingCount}{" "}
              檔沒有目前損益，未列入本表與合計，待行情更新後自動補上。
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// 持股 page — the user's real brokerage holdings （帳號一 + 帳號二）
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// 股票交易・手動輸入 — the user's own buy/sell trade form (split out
// of the combined ManualInputCard 2026-12-09, following the
// self-hosted separation): trades are written through addRealTrade,
// adjust the holdings overview above, and are listed here with
// delete. The dividend quick-entry form that used to sit beside it
// moved into the DividendRecordsCard in dividends.tsx, next to the
// records it writes to.
// ---------------------------------------------------------------------------

function StockTradesCard({ trades }: { trades: RealTrade[] }) {
  const queryClient = useQueryClient();
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei",
  }).format(new Date());
  const round2 = (v: number) => Math.round(v * 100) / 100;

  const [tAccount, setTAccount] = useState("帳號一");
  const [tSymbol, setTSymbol] = useState("");
  const [tName, setTName] = useState("");
  const [tSide, setTSide] = useState<"buy" | "sell">("buy");
  const [tShares, setTShares] = useState("");
  const [tPrice, setTPrice] = useState("");
  const [tFee, setTFee] = useState("");
  const [tDate, setTDate] = useState(today);
  const [tNote, setTNote] = useState("");
  const [tError, setTError] = useState("");
  const [tMsg, setTMsg] = useState("");
  const [confirmDelId, setConfirmDelId] = useState<number | null>(null);
  const [tradesListOpen, setTradesListOpen] = useState(true);
  const fee = Number(tFee);
  const displayedGross = Math.round(
    Math.max(0, round2((Number(tShares) || 0) * (Number(tPrice) || 0))),
  );
  const tradeMut = useMutation({
    mutationFn: async () =>
      await api.addRealTrade({
        date: tDate,
        account: tAccount,
        symbol: tSymbol.trim(),
        name: tName.trim(),
        side: tSide,
        shares: Number(tShares),
        price: Number(tPrice),
        feeCents: tFee === "" ? undefined : Math.round(fee * 100),
        note: tNote.trim() ? tNote.trim() : null,
      }),
    onSuccess: (r) => {
      if (!r.ok) {
        setTError(r.message);
        return;
      }
      queryClient.invalidateQueries({ queryKey: ["real-trades"] });
      setTMsg(r.message);
      setTError("");
      setTSymbol("");
      setTName("");
      setTShares("");
      setTPrice("");
      setTFee("");
      setTNote("");
    },
    onError: () => setTError("新增失敗，請檢查各欄位內容後再試一次。"),
  });
  const delMut = useMutation({
    mutationFn: async (id: number) => await api.deleteRealTrade({ id }),
    onSuccess: (r) => {
      if (!r.ok) setTError(r.message);
      queryClient.invalidateQueries({ queryKey: ["real-trades"] });
      setConfirmDelId(null);
    },
    onError: () => setConfirmDelId(null),
  });
  function submitTrade() {
    if (!tSymbol.trim()) return setTError("請填代號（例如 0050）。");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(tDate)) return setTError("請選擇交易日期。");
    if (!(Number(tShares) > 0) || !Number.isInteger(Number(tShares)))
      return setTError("「股數」請填正整數。");
    if (!(Number(tPrice) > 0)) return setTError("「價格」需大於 0。");
    setTError("");
    setTMsg("");
    tradeMut.mutate();
  }

  const accountSelect = (
    value: string,
    onChange: (v: string) => void,
    label: string,
  ) => (
    <label className="mf-field">
      <span>{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label={label}
      >
        <option value="帳號一">帳號一</option>
        <option value="帳號二">帳號二</option>
      </select>
    </label>
  );

  return (
    <section className="card" aria-label="買進／賣出交易">
      <h2>
        買進／賣出交易{" "}
        <span className="mode-badge real">持有・自行記錄</span>
        <InfoTip text="你自己輸入的買進／賣出交易——寫入交易紀錄並即時調整上方持股總覽：買進增加股數並重算加權平均成本，賣出按當時平均成本扣股數；調整疊加在券商截圖部位之上、依帳戶分開套用。手續費可填（留白為 0），買進計入成本、賣出自淨收入扣除。股息入帳請用「股息」組股息入帳紀錄卡內的快速新增或完整表單。" />
      </h2>
      <div className="seg segwrap compact" role="group" aria-label="買賣別">
        <button
          type="button"
          className={tSide === "buy" ? "on" : ""}
          aria-pressed={tSide === "buy"}
          onClick={() => setTSide("buy")}
        >
          買進
        </button>
        <button
          type="button"
          className={tSide === "sell" ? "on" : ""}
          aria-pressed={tSide === "sell"}
          onClick={() => setTSide("sell")}
        >
          賣出
        </button>
      </div>
      <div className="mf-grid" style={{ marginTop: 10 }}>
        {accountSelect(tAccount, setTAccount, "帳戶")}
        <label className="mf-field">
          <span>代號</span>
          <input
            {...FIELDS.addRealTrade.symbol}
            value={tSymbol}
            onChange={(e) => setTSymbol(e.target.value)}
            placeholder="0050"
          />
        </label>
        <label className="mf-field">
          <span>名稱（可空）</span>
          <input
            {...FIELDS.addRealTrade.name}
            value={tName}
            onChange={(e) => setTName(e.target.value)}
          />
        </label>
        <label className="mf-field">
          <span>股數</span>
          <input
            inputMode="numeric"
            {...FIELDS.addRealTrade.shares}
            value={tShares}
            onChange={(e) => setTShares(e.target.value)}
          />
        </label>
        <label className="mf-field">
          <span>價格（元）</span>
          <input
            inputMode="decimal"
            {...FIELDS.addRealTrade.price}
            value={tPrice}
            onChange={(e) => setTPrice(e.target.value)}
          />
        </label>
        <label className="mf-field">
          <span>日期</span>
          <input
            {...FIELDS.addRealTrade.date}
            type="date"
            value={tDate}
            onChange={(e) => setTDate(e.target.value)}
          />
        </label>
        <label className="mf-field">
          <span>手續費（元，留白為 0）</span>
          <input
            type="number"
            min="0"
            step="0.01"
            placeholder="0"
            value={tFee}
            onChange={(e) => setTFee(e.target.value)}
          />
        </label>
        <label className="mf-field">
          <span>備註（可空）</span>
          <input
            {...FIELDS.addRealTrade.note}
            value={tNote}
            onChange={(e) => setTNote(e.target.value)}
          />
        </label>
      </div>
      <p className="mf-computed">
        成交 NT${fmtInt(displayedGross)}・手續費 NT${fmtPrice(fee)}・
        {tSide === "buy" ? "應付" : "淨收入"} NT$
        {fmtPrice(displayedGross + (tSide === "buy" ? fee : -fee))}
      </p>
      {tError && (
        <p className="sub" style={{ color: "var(--down)" }}>
          {tError}
        </p>
      )}
      {tMsg && <p className="sub">{tMsg}</p>}
      <button
        type="button"
        className="refresh-btn"
        onClick={submitTrade}
        disabled={tradeMut.isPending || !Number.isFinite(fee) || fee < 0}
      >
        {tradeMut.isPending ? "記錄中…" : "記錄這筆交易"}
      </button>
      <button
        type="button"
        aria-expanded={tradesListOpen}
        aria-label={`我的交易紀錄（${trades.length} 筆），${tradesListOpen ? "收合" : "展開"}`}
        onClick={() => setTradesListOpen((v) => !v)}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          width: "100%",
          background: "none",
          border: "none",
          cursor: "pointer",
          padding: "4px 0",
          marginTop: 16,
          fontFamily: "var(--serif)",
          fontSize: 16.5,
          fontWeight: 700,
          color: "var(--text)",
          textAlign: "left",
          minHeight: 36,
        }}
      >
        <span>
          我的交易紀錄
          <span style={{ fontFamily: "var(--sans)", fontSize: 13, fontWeight: 400, color: "var(--dim)", marginLeft: 8 }}>
            {trades.length} 筆
          </span>
        </span>
        <span aria-hidden="true" style={{ marginLeft: "auto", fontSize: 13, color: "var(--dim)", fontFamily: "var(--sans)", fontWeight: 400 }}>
          {tradesListOpen ? "▴ 收合" : "▾ 展開"}
        </span>
      </button>
      {!tradesListOpen ? null : trades.length === 0 ? (
        <p className="sub">
          尚無自行記錄的交易。用上方表單記錄買進／賣出後，會列在這裡並調整持股總覽。
        </p>
      ) : (
        <table className="mini">
          <thead>
            <tr>
              <th>日期</th>
              <th>帳戶</th>
              <th>代號</th>
              <th>買賣</th>
              <th>股數</th>
              <th>價格</th>
              <th>成交金額</th>
              <th>手續費</th>
              <th>應付／淨收入</th>
              <th>已實現損益</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {trades.map((t) => (
              <tr key={t.id}>
                <td>{t.date}</td>
                <td>{t.account}</td>
                <td>
                  {t.symbol}
                  {t.name ? ` ${t.name}` : ""}
                </td>
                <td>
                  <span className={t.side === "buy" ? "up-t" : "down-t"}>
                    {t.side === "buy" ? "買進" : "賣出"}
                  </span>
                </td>
                <td className="num">{fmtInt(t.shares)}</td>
                <td className="num">{fmtPrice(t.price)}</td>
                <td className="num">{fmtInt(t.amount)}</td>
                <td className="num">{fmtPrice(t.feeCents / 100)}</td>
                <td className="num">
                  {fmtPrice(
                    Math.round(t.amount) +
                      ((t.side === "buy" ? 1 : -1) * t.feeCents) / 100,
                  )}
                </td>
                <td className="num">
                  {t.realizedPnl == null ? "—" : fmtPrice(t.realizedPnl)}
                </td>
                <td>
                  {confirmDelId === t.id ? (
                    <>
                      <button
                        type="button"
                        className="refresh-btn"
                        onClick={() => delMut.mutate(t.id)}
                        disabled={delMut.isPending}
                      >
                        確認刪除
                      </button>{" "}
                      <button
                        type="button"
                        className="refresh-btn"
                        onClick={() => setConfirmDelId(null)}
                      >
                        取消
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="refresh-btn"
                      onClick={() => setConfirmDelId(t.id)}
                      aria-label={`刪除 ${t.date} ${t.symbol} 交易紀錄`}
                    >
                      刪除
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

// 持股 page functional groups (2026-12-12, same treatment as the
// Today page): the page's blocks below the resident totals are
// split into five groups behind a sticky button bar so the page
// no longer grows block after block. One group shows at a time
// (default: the first, 明細）; the 我的持有總覽 totals （兩帳戶各自的
// 總市值／未實現損益／總成本） stay above the bar and never switch.
// Grouping is presentation only — every block keeps its content,
// numbers and data source, and each group's queries only run once
// that group is opened (same actions, same query keys / cache).
//   明細：帳號一＋帳號二逐檔明細表（含排序）
//   走勢：總市值走勢
//   分析：持股健檢、損益貢獻分解
//   交易：買進／賣出交易（含我的交易紀錄）
//   股息：股息入帳紀錄
const HOLDINGS_GROUPS = [
  { key: "detail", label: "明細" },
  { key: "trend", label: "走勢" },
  { key: "analysis", label: "分析" },
  { key: "trades", label: "交易" },
  { key: "dividends", label: "股息" },
] as const;
type HoldingsGroupKey = (typeof HOLDINGS_GROUPS)[number]["key"];

export function HoldingsPage({
  ledger,
  refreshing,
  quoteFetchedAt,
  nowMs,
  onGoDetail,
}: {
  ledger: Ledger | undefined;
  /** True while a manual quote refresh is in flight: values stay on
   *  screen under a dim, exactly as the section behaved on Today. */
  refreshing: boolean;
  /** When the quote snapshots were last fetched (data-status). */
  quoteFetchedAt: string | null;
  /** Ticking clock from App, for the 上次更新 relative label. */
  nowMs: number;
  onGoDetail: (code: string) => void;
}) {
  const quotesBySymbol = useMemo(() => {
    const map = new Map<string, Quote>();
    for (const q of ledger?.quotes ?? []) map.set(q.symbol, q);
    return map;
  }, [ledger]);

  // Selected functional group (see HOLDINGS_GROUPS). Starts on
  // the first group every time the page opens; switching only
  // changes which blocks render — data comes from the same
  // actions/cache, fetched when a group is first opened.
  const [group, setGroup] = useState<HoldingsGroupKey>("detail");
  const groupBarRef = useRef<HTMLElement | null>(null);
  const alignToBar = useGroupScroll(groupBarRef);
  const selectGroup = (key: HoldingsGroupKey) => {
    setGroup(key);
    // Same scroll handling as the Today page (useGroupScroll):
    // align under the stuck bar, leave near-top scroll untouched
    // so the resident totals stay in view.
    alignToBar();
  };

  // The user's manually entered real trades （手動輸入 card below):
  // applied on top of the screenshot positions, per account.
  const tradesQ = useQuery({
    queryKey: ["real-trades"],
    queryFn: () => api.getRealTrades({}),
    staleTime: 60 * 1000,
    refetchInterval: 30_000,
  });
  // On failure realTrades falls back to [] (or the last good fetch),
  // which would silently drop manual trades from holdings/P&L — the
  // holdings card shows a role="alert" banner when tradesQ.isError.
  const realTrades = tradesQ.data?.trades ?? [];
  const syncedHoldings = tradesQ.data?.positions ?? [];
  const syncedForAccount = (account: string) =>
    syncedHoldings.filter((row) => row.account === account);

  // Per-stock weekly forecasts （方法6・週期望值 on each stock's own
  // closes) for the 下週預測 column in both account tables. Same
  // query key as the 觀察名單 page, so the two pages share one
  // fetch. The forecast depends only on the stock's price history,
  // so the same code shows the same call in both accounts.
  const weeklyQ = useQuery({
    queryKey: ["stockWeeklyExpectations"],
    queryFn: () => api.getStockWeeklyExpectations({}),
    staleTime: 5 * 60 * 1000,
    placeholderData: keepPreviousData,
    // 下週預測 lives in the 明細 group (the default), so this runs
    // on open as before and pauses while another group shows.
    enabled: group === "detail",
    // The server scan converges across calls: while any window is
    // still 資料不足， keep refetching so an open page fills in on
    // its own; once every window has a value, stop.
    refetchInterval: (query) => {
      const d = query.state.data;
      const complete =
        d != null &&
        d.stocks.length > 0 &&
        d.stocks.every((s) =>
          s.windows.every((w) => w.expectedPct != null),
        );
      return complete ? false : 30_000;
    },
  });
  const weeklyBySymbol = useMemo(() => {
    const map = new Map<string, StockWeeklyForecast>();
    for (const s of weeklyQ.data?.stocks ?? []) map.set(s.symbol, s);
    return map;
  }, [weeklyQ.data]);
  // Current positions from the shared timelines (trades sorted
  // and replayed once per account/symbol), instead of filtering
  // and re-sorting the trade list for every table row on every
  // render. Same base positions and trade order, so the figures
  // are identical.
  const timelines = useMemo(
    () => buildPositionTimelines(realTrades),
    [realTrades],
  );
  const twTimeline = timelines[0];
  const kgiTimeline = timelines[1];

  const idx = ledger?.indexQuote ?? null;
  const live = idx != null;
  const index = {
    tradeDate: idx?.tradeDate ?? "",
    tradeTime: idx?.tradeTime ?? "",
  };

  // Real holdings: the user's own brokerage positions (shares +
  // average cost from the 2026-11-18 broker screenshot), via the
  // shared useAccountHoldings — market value and per-stock
  // unrealized P/L computed from the live quote on every render,
  // so they move with the live prices. Separate from the mantra
  // simulation ledger on the 成績 page. Symbols that exist only
  // through manual trades (not in the screenshot list) join the
  // table as their own rows.
  const extraTwSymbols = useMemo(
    () =>
      [
        ...new Set([
          ...realTrades
            .filter((t) => t.account === "帳號一")
            .map((t) => t.symbol),
          ...syncedHoldings
            .filter((row) => row.account === "帳號一" && row.checkpoint)
            .map((row) => row.code),
        ]),
      ].filter((sym) => !SNAPSHOT_HOLDINGS.some((h) => h.code === sym)),
    [realTrades, syncedHoldings],
  );
  const {
    rows: holdings,
    fullCost: twFullCost,
    totalMV,
    totalPnl,
    mvNote,
    pnlNote,
    totalRowLabel,
  } = useAccountHoldings(TW_BASE_CODES, "帳號一", extraTwSymbols, {
    timeline: twTimeline,
    quotesBySymbol,
    realTrades,
    live,
    fullCostWhenNoTrades: REAL_TOTAL_COST_1,
    synced: syncedForAccount("帳號一"),
  });

  // 帳號二 account (second broker): the user's other four real
  // positions (2026-12-01 screenshot), computed by the same hook
  // — live quote × its OWN shares and average cost — but kept as
  // a fully separate block: its rows, subtotal and P/L never
  // enter the 帳號一 totals above, and the two accounts'
  // average costs for the same code (0056 / 00687B / 00878 /
  // 00919 are held in both) are never blended. While it has no
  // manual trades its full cost is the stated REAL_TOTAL_COST_2
  // constant (fullCostWhenNoTrades), as before.
  const extraKgiSymbols = useMemo(
    () =>
      [
        ...new Set([
          ...realTrades
            .filter((t) => t.account === "帳號二")
            .map((t) => t.symbol),
          ...syncedHoldings
            .filter((row) => row.account === "帳號二" && row.checkpoint)
            .map((row) => row.code),
        ]),
      ].filter((sym) => !(sym in REAL_HOLDINGS_2)),
    [realTrades, syncedHoldings],
  );
  const {
    rows: kgiHoldings,
    fullCost: kgiFullCost,
    totalMV: kgiTotalMV,
    totalPnl: kgiTotalPnl,
    mvNote: kgiMvNote,
    pnlNote: kgiPnlNote,
    totalRowLabel: kgiTotalRowLabel,
  } = useAccountHoldings(KGI_BASE_CODES, "帳號二", extraKgiSymbols, {
    timeline: kgiTimeline,
    quotesBySymbol,
    realTrades,
    live,
    fullCostWhenNoTrades: REAL_TOTAL_COST_2,
    synced: syncedForAccount("帳號二"),
  });

  // 損益貢獻分解 (added 2026-12-11): per-stock unrealised P/L
  // across BOTH accounts combined for the decomposition card
  // below — a code held in both accounts is summed (each leg
  // keeps its own account's average cost, as computed above).
  // Rows without a live price have no current P/L: counted in
  // contribMissing and left out, never estimated. Zero-share
  // rows are no longer positions and are skipped entirely.
  const contribMap = new Map<string, PnlContribRow>();
  let contribMissing = 0;
  const addContrib = (h: {
    code: string;
    name: string;
    shares: number;
    cost: number;
    mv: number | null;
    pnl: number | null;
    quoteDate: string;
  }) => {
    if (h.shares <= 0) return;
    if (h.pnl == null || h.mv == null) {
      contribMissing += 1;
      return;
    }
    const cur = contribMap.get(h.code);
    if (cur) {
      cur.pnl += h.pnl;
      cur.cost += h.cost;
      cur.mv += h.mv;
      cur.shares += h.shares;
      if (h.quoteDate > cur.quoteDate) cur.quoteDate = h.quoteDate;
    } else {
      contribMap.set(h.code, {
        code: h.code,
        name: h.name,
        pnl: h.pnl,
        cost: h.cost,
        mv: h.mv,
        shares: h.shares,
        quoteDate: h.quoteDate,
      });
    }
  };
  for (const h of holdings) addContrib(h);
  for (const h of kgiHoldings) addContrib(h);
  const contribRows = [...contribMap.values()];

  // Publish configured opening positions into the synced store
  // (self-hosted personal sync) for symbols not yet checkpointed.
  async function publishOpeningPositions() {
    const rows = [
      ...holdings
        .filter((row) => row.code in REAL_HOLDINGS_1)
        .map((row) => ({ ...row, account: "帳號一" })),
      ...kgiHoldings
        .filter((row) => row.code in REAL_HOLDINGS_2)
        .map((row) => ({ ...row, account: "帳號二" })),
    ];
    const existing = await readSyncedHoldings();
    const changes = rows
      .filter(
        (row) =>
          !existing.some(
            (item) =>
              item.account === row.account &&
              item.code === row.code &&
              item.checkpoint,
          ),
      )
      .map((row) => ({
        account: row.account,
        code: row.code,
        name: row.name,
        shares: row.shares,
        averageCost: row.avgCost,
        revision:
          existing.find(
            (item) => item.account === row.account && item.code === row.code,
          )?.revision ?? null,
      }));
    if (!changes.length) return;
    const response = await fetch("/sync/personal", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        holdings: changes,
        dividends: [],
        deletedDividends: [],
      }),
    });
    if (!response.ok)
      throw new Error("同步失敗，請確認已設定 APP_PASSWORD，並重新整理後再試。");
    await tradesQ.refetch();
  }
  const publishPositions = useMutation({
    mutationFn: publishOpeningPositions,
  });

  const heldChgs = holdings
    .map((h) => h.chg)
    .filter((c): c is number => c != null);
  const heldUp = heldChgs.filter((c) => c > 0).length;
  const heldDown = heldChgs.filter((c) => c < 0).length;
  const heldAvg =
    heldChgs.length > 0
      ? heldChgs.reduce((s, c) => s + c, 0) / heldChgs.length
      : null;
  const heldBest = holdings.reduce<(typeof holdings)[number] | null>(
    (best, h) =>
      h.chg != null && (best == null || (best.chg ?? -Infinity) < h.chg)
        ? h
        : best,
    null,
  );
  const heldWorst = holdings.reduce<(typeof holdings)[number] | null>(
    (worst, h) =>
      h.chg != null && (worst == null || (worst.chg ?? Infinity) > h.chg)
        ? h
        : worst,
    null,
  );

  // The holdings table itself sorts by daily change (the old
  // 漲幅／跌幅 Top 10 cards were just this table re-sorted twice).
  const [holdSort, setHoldSort] = useState<"default" | "desc" | "asc">(
    "default",
  );
  const visibleHoldings =
    holdSort === "default"
      ? holdings
      : holdings
          .slice()
          .sort((a, b) =>
            holdSort === "desc"
              ? (b.chg ?? -Infinity) - (a.chg ?? -Infinity)
              : (a.chg ?? Infinity) - (b.chg ?? Infinity),
          );
  // The 帳號二 block follows the same sort choice as the main table.
  const visibleKgiHoldings =
    holdSort === "default"
      ? kgiHoldings
      : kgiHoldings
          .slice()
          .sort((a, b) =>
            holdSort === "desc"
              ? (b.chg ?? -Infinity) - (a.chg ?? -Infinity)
              : (a.chg ?? Infinity) - (b.chg ?? Infinity),
          );

  return (
    <div className="wrap">
      <div
        aria-busy={refreshing}
        style={
          refreshing
            ? { opacity: 0.72, transition: "opacity .2s" }
            : { transition: "opacity .2s" }
        }
      >
      <QuoteBar quoteFetchedAt={quoteFetchedAt} nowMs={nowMs} />
      {/* Real portfolio — the user's own brokerage holdings,
          two accounts in one card on the 持股 page (moved off the
          Today page 2026-12-03), each with its own block and
          subtotal: 帳號一 16 stocks (shares / average cost
          from the 2026-11-18 broker screenshot) and 帳號二
          4 stocks (2026-12-01 screenshot). Market value and
          unrealized P/L computed from live quotes per account;
          the accounts are never summed together here. Separate
          from the simulation ledger. */}
      <section className="card" id="holdings" aria-label="我的持有總覽">
        {(Object.keys(REAL_HOLDINGS_1).length > 0 ||
          Object.keys(REAL_HOLDINGS_2).length > 0) && (
          <div>
            <button
              type="button"
              className="btn"
              disabled={publishPositions.isPending || tradesQ.isPending}
              onClick={() => publishPositions.mutate()}
            >
              將既有期初持股加入手機同步
            </button>
            {publishPositions.isError && (
              <span role="alert">{publishPositions.error.message}</span>
            )}
            {publishPositions.isSuccess && (
              <span role="status">已檢查並加入可同步的持股。</span>
            )}
          </div>
        )}
        {tradesQ.isError && (
          <p className="disclaimer" role="alert">
            {tradesQ.data
              ? "⚠️ 手動交易紀錄更新失敗：以下持股、總損益與走勢圖顯示的是上次成功取得的手動買賣紀錄，可能不是最新。"
              : "⚠️ 手動交易紀錄載入失敗（未含手動交易紀錄）：以下持股、總損益與走勢圖只依券商截圖部位計算，未含你手動輸入的買賣紀錄，損益數字可能不正確。"}{" "}
            <button
              type="button"
              className="refresh-btn"
              aria-label="重新載入手動交易紀錄"
              disabled={tradesQ.isFetching}
              onClick={() => void tradesQ.refetch()}
            >
              {tradesQ.isFetching ? "重新載入中…" : "重新載入"}
            </button>
          </p>
        )}
        <h2>
          我的持有總覽{" "}
          <span className="mode-badge real">持有・券商部位</span>
          <InfoTip text="兩個券商帳戶分開列、各自計算：帳號一（主帳戶）16 檔，股數與平均成本來自 2026-11-18 券商截圖；帳號二 4 檔，股數與平均成本來自 2026-12-01 截圖，合計列在本卡下方、逐檔明細在下方「明細」組。兩帳戶的股數、平均成本與合計互不併入（同一代號在兩帳戶的平均成本不同，各自計算）；股息合計則依你的指示兩帳戶合併，見「股息」組的股息入帳紀錄卡。市值與未實現損益以即時行情逐檔計算、隨行情更新。帳號一個別成本＝股數 × 平均成本；總成本為各檔個別成本逐筆加總，總未實現損益以此逐筆加總成本計算，與逐檔損益加總一致；若有缺價，總計改以已取得檔數加總並標示未計入檔數，該檔損益以其個別成本計算。與模擬交易頁的口訣策略帳本（16 檔各 1 張）分開計算，不混在一起。「下週預測」欄是方法6・週期望值套用到個股：各股用自己的收盤價組成週線（週五收盤），過去 3 個月（60 個交易日）與 6 個月（120 個交易日）的平均週漲幅即下週期望值，以 ±0.3% 持平帶判偏漲／偏跌／持平；不鎖定也不計分，結果存入資料庫快照——最新交易日與窗口參數沒變時直接用存好的、不重算，收盤後由背景批次算好；週漲幅樣本少於 4 個的窗口顯示「資料不足」。只看股價歷史，所以同一代號在帳號一與帳號二兩帳戶的預測相同。" />
        </h2>
        <h3 style={{ marginTop: 12 }}>
          帳號一（主帳戶）・{holdings.length} 檔
        </h3>
        <div className="hero" style={{ margin: "10px 0 14px" }}>
          <div className="hero-grid">
            <div>
              <div className="lab">帳號一總市值（元）</div>
              <div className="big">
                {totalMV != null ? fmtInt(totalMV) : "—"}
              </div>
              <div className="note">{mvNote}</div>
            </div>
            <div>
              <div className="lab">帳號一未實現損益（元）</div>
              <div className="big">
                <span className={chgCls(totalPnl)}>
                  {totalPnl != null ? fmtSigned(totalPnl) : "—"}
                </span>
              </div>
              <div className="note">{pnlNote}</div>
            </div>
            <div>
              <div className="lab">帳號一總成本（元）</div>
              <div className="big">{fmtInt(twFullCost)}</div>
              <div className="note">
                {holdings.length} 檔・各檔股數 × 各自平均成本逐檔加總
              </div>
            </div>
            <div>
              <div className="lab">今日最強持股（帳號一）</div>
              <div className="big" style={{ fontSize: 20 }}>
                {heldBest ? `${heldBest.name} ${fmtPct(heldBest.chg)}` : "—"}
              </div>
              <div className="note">
                今日上漲 {heldChgs.length ? heldUp : "—"} 檔・下跌{" "}
                {heldChgs.length ? heldDown : "—"} 檔・{heldChgs.length} 檔平均{" "}
                {fmtPct(heldAvg)}
                {heldWorst
                  ? `・最弱 ${heldWorst.name} ${fmtPct(heldWorst.chg)}`
                  : ""}
              </div>
            </div>
          </div>
        </div>
        <div
          style={{
            marginTop: 26,
            paddingTop: 18,
            borderTop: "2px solid var(--border)",
          }}
        >
          <h3>
            帳號二帳戶・{kgiHoldings.length} 檔{" "}
            <span className="mode-badge real">持有・第二帳戶</span>
          </h3>
          <div className="sim-grid" style={{ margin: "10px 0 14px" }}>
            <div className="pf-box">
              <div className="lab">帳號二總市值（元）</div>
              <div className="val num">
                {kgiTotalMV != null ? fmtInt(kgiTotalMV) : "—"}
              </div>
              <div className="note">{kgiMvNote}</div>
            </div>
            <div className="pf-box">
              <div className="lab">帳號二未實現損益（元）</div>
              <div className={`val num ${chgCls(kgiTotalPnl)}`}>
                {kgiTotalPnl != null ? fmtSigned(kgiTotalPnl) : "—"}
              </div>
              <div className="note">{kgiPnlNote}</div>
            </div>
            <div className="pf-box">
              <div className="lab">帳號二總成本（元）</div>
              <div className="val num">{fmtInt(kgiFullCost)}</div>
              <div className="note">
                {kgiHoldings.length} 檔・各檔股數 × 各自平均成本逐檔加總
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Functional group switcher: sticky under the top bar so it
          stays reachable while scrolling; horizontally scrollable
          on phones. The 我的持有總覽 totals above it never switch. */}
      <GroupBar
        groups={HOLDINGS_GROUPS}
        value={group}
        onSelect={selectGroup}
        ariaLabel="持股頁分類"
        className="holdings-groupbar"
        barRef={groupBarRef}
      />

      {group === "detail" && (
      <section className="card" aria-label="逐檔明細">
        <h2>逐檔明細</h2>
        <h3 style={{ marginTop: 12 }}>
          帳號一（主帳戶）・{holdings.length} 檔
        </h3>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            flexWrap: "wrap",
          }}
        >
          <div className="seg segwrap compact" role="group" aria-label="持股排序">
            <button
              type="button"
              className={holdSort === "default" ? "on" : ""}
              aria-pressed={holdSort === "default"}
              onClick={() => setHoldSort("default")}
            >
              預設順序
            </button>
            <button
              type="button"
              className={holdSort === "desc" ? "on" : ""}
              aria-pressed={holdSort === "desc"}
              onClick={() => setHoldSort("desc")}
            >
              漲跌幅 高→低
            </button>
            <button
              type="button"
              className={holdSort === "asc" ? "on" : ""}
              aria-pressed={holdSort === "asc"}
              onClick={() => setHoldSort("asc")}
            >
              漲跌幅 低→高
            </button>
          </div>
          <span className="sub" style={{ margin: 0 }}>
            帳號二帳戶跟隨同一排序
          </span>
        </div>
        <HoldingsTable
          mode="real"
          onPick={onGoDetail}
          priceLabel={live ? "最新價" : "收盤價"}
          weeklyBySymbol={weeklyBySymbol}
          weeklyLoading={weeklyQ.isLoading}
          rows={visibleHoldings.map((h) => ({
            code: h.code,
            name: h.name,
            cat: h.cat,
            shares: h.shares,
            avgCost: h.avgCost,
            price: h.close,
            // When this row's price is from an earlier session
            // than the index quote, label it with its own data
            // time instead of letting it pass as a live price.
            priceNote:
              h.close != null &&
              h.quoteDate !== "" &&
              index.tradeDate !== "" &&
              h.quoteDate < index.tradeDate
                ? `${fmtMd(h.quoteDate)} ${h.quoteTime.slice(0, 5)}・上一筆`
                : null,
            chg: h.chg,
            mv: h.mv,
            pnl: h.pnl,
            pnlPct: h.pnlPct,
          }))}
          footer={
            <tfoot>
              <tr>
                <td>{totalRowLabel}</td>
                <td className="hide-m"></td>
                <td className="r"></td>
                <td className="r hide-m"></td>
                <td className="r"></td>
                <td className="r hide-m"></td>
                <td className="r num">
                  {totalMV != null ? fmtInt(totalMV) : "—"}
                </td>
                <td className={`r num ${chgCls(totalPnl)}`}>
                  {totalPnl != null ? fmtSigned(totalPnl) : "—"}
                </td>
                <td className="r"></td>
              </tr>
            </tfoot>
          }
        />

        {/* 帳號二 — the second broker account, its own block
            inside the same overview card. Shares / average costs
            from the user's 2026-12-01 screenshot; market value
            and P/L from the same live quotes, but every figure
            here is this account's alone — nothing is added into
            the 帳號一 totals above. */}
        <div
          style={{
            marginTop: 26,
            paddingTop: 18,
            borderTop: "2px solid var(--border)",
          }}
        >
          <h3>
            帳號二帳戶・{kgiHoldings.length} 檔{" "}
            <span className="mode-badge real">持有・第二帳戶</span>
          </h3>
          <p className="sub">
            股數與平均成本來自 2026-12-01
            截圖，是帳號二帳戶自己的數字，與帳號一分開記、不併入帳號一的總覽與成本；同一代號在兩帳戶的平均成本各自保留、不合併；下方合計只計這{" "}
            {kgiHoldings.length} 檔，為本帳戶小計。
          </p>
          <HoldingsTable
            mode="real"
            onPick={onGoDetail}
            priceLabel={live ? "最新價" : "收盤價"}
            weeklyBySymbol={weeklyBySymbol}
            weeklyLoading={weeklyQ.isLoading}
            weeklyDupCodes={new Set(holdings.map((h) => h.code))}
            rows={visibleKgiHoldings.map((h) => ({
              code: h.code,
              name: h.name,
              cat: h.cat,
              shares: h.shares,
              avgCost: h.avgCost,
              price: h.close,
              priceNote:
                h.close != null &&
                h.quoteDate !== "" &&
                index.tradeDate !== "" &&
                h.quoteDate < index.tradeDate
                  ? `${fmtMd(h.quoteDate)} ${h.quoteTime.slice(0, 5)}・上一筆`
                  : null,
              chg: h.chg,
              mv: h.mv,
              pnl: h.pnl,
              pnlPct: h.pnlPct,
            }))}
            footer={
              <tfoot>
                <tr>
                  <td>{kgiTotalRowLabel}</td>
                  <td className="hide-m"></td>
                  <td className="r"></td>
                  <td className="r hide-m"></td>
                  <td className="r"></td>
                  <td className="r hide-m"></td>
                  <td className="r num">
                    {kgiTotalMV != null ? fmtInt(kgiTotalMV) : "—"}
                  </td>
                  <td className={`r num ${chgCls(kgiTotalPnl)}`}>
                    {kgiTotalPnl != null ? fmtSigned(kgiTotalPnl) : "—"}
                  </td>
                  <td className="r"></td>
                </tr>
              </tfoot>
            }
          />
        </div>
      </section>
      )}

      {group === "trend" && (
      <>
      {/* Daily total-market-value trend of the real holdings,
          reconstructed from the stored quote snapshots (see
          HoldingsValueChart above): combined by default, with
          per-account views. Days without a complete set of
          recorded quotes are omitted, never filled in. */}
      <HoldingsValueChart trades={realTrades} positions={syncedHoldings} />
      </>
      )}

      {group === "analysis" && (
      <>
      {/* 持股健檢 — concentration, category mix and ETF overlap
          over both accounts combined, on the overview's own
          market values (contribRows), so totals reconcile. */}
      <HoldingsHealthCard
        rows={contribRows}
        missingCount={contribMissing}
        twTotalMV={totalMV}
        kgiTotalMV={kgiTotalMV}
        onGoDetail={onGoDetail}
      />

      {/* 損益貢獻分解 — per-stock decomposition of the current
          unrealised P/L (both accounts combined), with the
          top-3 concentration share and the P/L trend's maximum
          drawdown from its peak. */}
      <PnlContributionCard
        rows={contribRows}
        missingCount={contribMissing}
        trades={realTrades}
        positions={syncedHoldings}
        onGoDetail={onGoDetail}
      />
      </>
      )}

      {group === "trades" && (
      <>
      {/* Manual entry — the user's own buy/sell trade form and
          trade list (the dividend quick-add form lives in the
          DividendRecordsCard below, in dividends.tsx). */}
      <StockTradesCard trades={realTrades} />
      </>
      )}

      {group === "dividends" && (
      <>
      {/* Real dividend receipts — the user's own distribution
          notices, recorded verbatim (see dividends.tsx). Lives on
          the 持股 page below the real-holdings overview it belongs
          to (moved off the Today page 2026-12-03); the calendar's
          ex-dividend forecasts stay on the 行事曆 page and are
          never mixed into these totals. */}
      <DividendRecordsCard />
      </>
      )}
      </div>
    </div>
  );
}
