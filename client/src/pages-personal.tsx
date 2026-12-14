// 持股 / 觀察名單 pages — split out of the Today page (2026-12-03)
// because 今日 had grown too long. The real-holdings overview moved
// here verbatim (both broker accounts, same totals, same change
// sorting; rows click through to that stock's 深入區 on the merged
// 觀察名單 page). The watchlist page lists the same 21
// 觀察股 (16 real holdings + 5 picks) with live quotes, the same
// 漲跌幅 sorting, and — since the 2026-12-12 merge with the old
// 專注 page — the per-stock 深入區 below the summary, shown only
// after a Taiwan stock is selected. Today keeps
// only the overview content （大盤、國際指數、大盤預測、近期大事、
// 公告、板塊強弱、日報摘要）. The 股息入帳紀錄 card sits on the
// 持股 page below the real-holdings overview (moved off Today
// 2026-12-03, with the holdings it belongs to).

import {
Fragment,
Suspense,
useEffect,
useMemo,
useRef,
useState,
type MouseEvent as ReactMouseEvent,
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

import { KIND_INFO as PATTERN_KIND_INFO, PatternDefsDisclosure } from "./pattern-scan";
import { KIND_LABEL as SR_VOL_KIND_LABEL, SrVolDefsDisclosure } from "./sr-vol-scan";
import { DividendRecordsCard } from "./dividends";
import { WatchlistAdditionsSection } from "./stock-screens";
import { HoldingsHealthCard } from "./holdings-health";
import {
REAL_HOLDINGS_1,
REAL_HOLDINGS_2,
REAL_TOTAL_COST_1,
REAL_TOTAL_COST_2,
SNAPSHOT_HOLDINGS,
US_WATCHLIST,
WATCHLIST,
} from "./data";
import {
HoldingsTable,
INTL_STATUS_LABEL,
InfoTip,
WeeklyForecastCell,
XRow,
arrow,
chgCls,
fmtInt,
fmtPct,
fmtPrice,
fmtSigned,
isTwMarketOpen,
useStockQuotes,
} from "./shared";
import type { StockWeeklyForecast, WeeklyWindowView } from "./shared";

type Ledger = ApiResponse<typeof api, "getLedger">;
type Quote = Ledger["quotes"][number];
type RealTrade = ApiResponse<typeof api, "getRealTrades">["trades"][number];

// 方法 6・個股週期望值 (per-stock weekly expectation): one shared
// query per code set, cached by the sorted codes. The server
// computes each stock's own weekly expectation from its close
// history (same rule as the index-level 方法 6）; the page only
// renders it. A missing entry (not loaded yet, or the code was not
// requested) renders as —; a window with too few weekly changes
// renders as 資料不足 inside the cell.
function useStockWeekly(codes: string[]) {
  const key = useMemo(() => [...new Set(codes)].sort().join(","), [codes]);
  const q = useQuery({
    queryKey: ["stock-weekly", key],
    queryFn: () =>
      api.getStockWeeklyExpectations({ codes: [...new Set(codes)] }),
    staleTime: 5 * 60 * 1000,
    placeholderData: keepPreviousData,
    enabled: codes.length > 0,
  });
  const byCode = useMemo(() => {
    const m = new Map<string, WeeklyWindowView[]>();
    for (const s of q.data?.stocks ?? []) m.set(s.code, s.windows);
    return m;
  }, [q.data]);
  return { byCode, isError: q.isError };
}
type SyncedHolding = {
  account: string; code: string; name: string; shares: number; averageCost: number;
  revision: string; checkpoint: boolean; buyFeeCents: number;
};

async function readSyncedHoldings(): Promise<SyncedHolding[]> {
  const response = await fetch("/sync/personal");
  if (response.status === 403 || response.status === 404) return [];
  if (!response.ok) throw new Error("無法讀取同步持股");
  return (await response.json()).holdings;
}

/** Apply the user's manually entered trades on top of a
 *  opening portfolio position: buys add shares and re-weight the
 *  average cost; sells remove shares at the running average (an
 *  oversell flattens the position). Trades apply in date order. */
function adjustPosition(
  shares0: number,
  avg0: number,
  trades: RealTrade[],
): { shares: number; avgCost: number } {
  let shares = shares0;
  let cost = shares0 * avg0;
  const sorted = trades
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  for (const t of sorted) {
    if (t.side === "buy") {
      cost += t.shares * t.price;
      shares += t.shares;
    } else {
      const avg = shares > 0 ? cost / shares : 0;
      const sold = Math.min(t.shares, shares);
      cost -= sold * avg;
      shares -= sold;
      if (shares <= 0) {
        shares = 0;
        cost = 0;
      }
    }
  }
  return { shares, avgCost: shares > 0 ? cost / shares : 0 };
}

// ---------------------------------------------------------------------------
// 總市值走勢 — daily total market value of the real holdings, drawn
// from the stored quote snapshots (getHoldingsValueHistory): each
// trade date contributes its LAST recorded quote per symbol, priced
// against the shares held on that date. The self-hosted positions
// come from the server-side synced snapshot (current shares per
// account); shares on a past date are reconstructed by unwinding
// the manual trades recorded after that date (a later buy means
// fewer shares held then, a later sell means more). Dates before a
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
// positions valued at their per-date average costs (synced
// positions unwound by the manual trades after that date — the
// holdings overview's unrealised P/L basis). A day whose cost
// cannot be rebuilt on that same complete-price basis stays out
// of the P/L series too; nothing is filled in.
// ---------------------------------------------------------------------------

type ValuePoint = { date: string; total: number; cost: number | null };

type SyncedPosition = ApiResponse<
  typeof api,
  "getRealTrades"
>["positions"][number];

function HoldingsValueChart({
  trades,
  positions,
}: {
  trades: RealTrade[];
  positions: SyncedPosition[];
}) {
  const [view, setView] = useState<"combined" | "a1" | "a2">("combined");
  const [metric, setMetric] = useState<"value" | "pnl">("value");
  const symbols = useMemo(() => {
    const set = new Set<string>([
      ...positions.map((p) => p.code),
      ...trades.map((t) => t.symbol),
    ]);
    return [...set];
  }, [positions, trades]);
  const histQ = useQuery({
    queryKey: ["holdings-value-history", symbols.join(",")],
    queryFn: () => api.getHoldingsValueHistory({ symbols }),
    staleTime: 5 * 60 * 1000,
    placeholderData: keepPreviousData,
    refetchInterval: 15 * 60 * 1000,
    enabled: symbols.length > 0,
  });

  const series = useMemo(() => {
    // Positions held in one account on one date, with that day's
    // cost: start from the current synced position and unwind the
    // account's manual trades recorded AFTER that date, newest
    // first. Reversing a buy subtracts its shares and its
    // price × shares from the cost (exact); reversing a sell adds
    // its shares back at the running average — sells never change
    // the average, so the average just after the sell (restored
    // by first reversing every later trade) is the average the
    // sell itself used. If the position is flat when a sell must
    // be reversed, or the symbol has no current synced position,
    // that day's average is unknowable and the cost stays null.
    // Each entry also carries the position's cost that day
    // (shares × the per-date average cost), the same basis the
    // holdings overview uses for unrealised P/L, so a day's P/L
    // point is total − cost. The position is priced over the
    // whole price span — including the Yahoo historical-close
    // backfill before the position record's own start date
    // （帳號一 from 2026-11-18, 帳號二 from 2026-12-01, the same
    // dates Space uses) — so the pre-record segment is a backcast
    // of the recorded positions at historical closes, not a
    // recorded daily value. A symbol with no current shares still
    // counts when a later sell proves shares were held then, so
    // the symbol set covers current positions plus every traded
    // symbol.
    const positionsOn = (
      account: string,
      date: string,
    ): Map<string, { shares: number; cost: number | null }> => {
      const map = new Map<string, { shares: number; cost: number | null }>();
      const syms = new Set<string>([
        ...positions
          .filter((p) => p.account === account)
          .map((p) => p.code),
        ...trades
          .filter((t) => t.account === account)
          .map((t) => t.symbol),
      ]);
      for (const sym of syms) {
        const base = positions.find(
          (p) => p.account === account && p.code === sym,
        );
        let shares = base?.shares ?? 0;
        let cost = shares * (base?.averageCost ?? 0);
        let costKnown = base != null;
        const later = trades
          .filter(
            (t) =>
              t.account === account && t.symbol === sym && t.date > date,
          )
          .sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
        for (const t of later) {
          if (t.side === "buy") {
            shares -= t.shares;
            if (costKnown) cost -= t.shares * t.price;
          } else {
            // Sell: restore at the running average just after the
            // sell (sells never change the average).
            if (shares > 0 && costKnown) {
              cost += t.shares * (cost / shares);
            } else if (shares === 0) {
              costKnown = false;
            }
            shares += t.shares;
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
    // either; nothing is interpolated or carried forward). A day
    // whose cost cannot be rebuilt on that same complete-price
    // basis stays out of the P/L series too.
    const dayPoint = (
      positions: Map<string, { shares: number; cost: number | null }>,
      closes: Record<string, number>,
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
      return { date: "", total, cost };
    };
    const a1: ValuePoint[] = [];
    const a2: ValuePoint[] = [];
    const combined: ValuePoint[] = [];
    for (const d of histQ.data?.days ?? []) {
      const a1Point = dayPoint(positionsOn("帳號一", d.date), d.closes);
      if (a1Point != null) a1.push({ ...a1Point, date: d.date });
      const a2Point = dayPoint(positionsOn("帳號二", d.date), d.closes);
      if (a2Point != null) a2.push({ ...a2Point, date: d.date });
      if (a1Point != null && a2Point != null)
        combined.push({
          date: d.date,
          total: a1Point.total + a2Point.total,
          cost:
            a1Point.cost != null && a2Point.cost != null
              ? a1Point.cost + a2Point.cost
              : null,
        });
    }
    return { a1, a2, combined };
  }, [histQ.data, positions, trades]);

  const rawPoints =
    view === "combined"
      ? series.combined
      : view === "a1"
        ? series.a1
        : series.a2;
  const viewLabel =
    view === "combined" ? "合併合計" : view === "a1" ? "帳號一" : "帳號二";
  const isPnl = metric === "pnl";
  // A day whose cost cannot be rebuilt stays out of the P/L
  // series (the value series keeps it — its market value is
  // known, only its cost is not).
  const points = isPnl
    ? rawPoints.filter((p) => p.cost != null)
    : rawPoints;
  const metricLabel = isPnl ? "未實現損益" : "總市值";
  const valueOf = (p: ValuePoint) =>
    isPnl ? p.total - (p.cost ?? 0) : p.total;
  const fmtVal = (v: number) => (isPnl ? fmtSigned(v) : fmtInt(v));

  const fmtWan = (v: number) => `${fmtInt(Math.round(v / 10000))} 萬`;
  const fmtWanSigned = (v: number) =>
    `${fmtSigned(Math.round(v / 10000))} 萬`;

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
            高 {isPnl ? fmtWanSigned(max) : fmtWan(max)}
          </text>
          <text x={padL} y={y(min) + 13} fontSize={11} fill="var(--dim)">
            低 {isPnl ? fmtWanSigned(min) : fmtWan(min)}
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
          <p style={{ margin: 0 }}>
            {first?.date} → {last?.date}・共 {points.length} 個紀錄日
          </p>
          <p
            style={{
              margin: 0,
              display: "flex",
              flexWrap: "wrap",
              gap: "4px 14px",
            }}
          >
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
        <InfoTip text="以系統保存的每日報價快照計算：每個交易日取當日最後一筆快照價格，乘上當日股數——券商截圖部位（帳號一自 2026-11-18、帳號二自 2026-12-01 的部位紀錄起算）以該日以前的手動買賣紀錄還原。快照開始之前的日期改用 Yahoo 歷史收盤價，股數以同一份部位紀錄回推計算，所以曲線能往前延伸到歷史收盤價涵蓋的最早日期（約一年）；那段是回推值，不是當日實際紀錄的市值。某日只要有一檔持股缺當日價格，該日就不列入，不補值、不推估；今日的點是當日最新一筆快照，盤中會隨行情變動。合併合計只計兩帳戶同日都有價格的日子。切換到未實現損益時，每個紀錄日的損益＝當日總市值 − 當日總成本，當日成本以當日各檔股數 × 當日平均成本（同樣的部位重建方式）逐檔加總，與持股總覽的未實現損益同一口徑；零線以上為賺、以下為虧，成本無法完整重建的日子同樣不列入、不補值。" />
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
          className={view === "a1" ? "on" : ""}
          aria-pressed={view === "a1"}
          onClick={() => setView("a1")}
        >
          帳號一
        </button>
        <button
          type="button"
          className={view === "a2" ? "on" : ""}
          aria-pressed={view === "a2"}
          onClick={() => setView("a2")}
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
// diverging horizontal bars. The two accounts are combined here (a
// code held in both is summed; each leg keeps its own account's
// average cost) — this card is the one place the two accounts' P/L
// is added together, and it says so. Rows without a live price have
// no current P/L: they stay out and are counted, never estimated.
// The 附帶 concentration summary (top-3 share) and the P/L trend's
// maximum drawdown from its peak come from the same numbers: the
// drawdown replays the combined daily P/L series on the exact basis
// of the 總市值走勢 card above — a day counts only when both
// accounts have a complete set of recorded prices that day AND the
// day's cost can be rebuilt (a fully-sold position, or a broken
// average-cost chain after unwinding the manual trades, leaves the
// day out); nothing is filled in. Cost here is shares × average
// cost with no fees, the same basis as the trend card (the overview
// blocks' per-stock P/L additionally carries buy fees). Facts only
// — no buy/sell advice.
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
  // Same query key + symbols as HoldingsValueChart, so React
  // Query shares one fetch with the trend card above.
  const symbols = useMemo(() => {
    const set = new Set<string>([
      ...positions.map((p) => p.code),
      ...trades.map((t) => t.symbol),
    ]);
    return [...set];
  }, [positions, trades]);
  const histQ = useQuery({
    queryKey: ["holdings-value-history", symbols.join(",")],
    queryFn: () => api.getHoldingsValueHistory({ symbols }),
    staleTime: 5 * 60 * 1000,
    placeholderData: keepPreviousData,
    refetchInterval: 15 * 60 * 1000,
    enabled: symbols.length > 0,
  });
  const drawdown = useMemo(() => {
    // Same position reconstruction as HoldingsValueChart's
    // positionsOn: start from the current synced position and
    // unwind the manual trades recorded AFTER that date, newest
    // first. A day's cost is unknowable when the position is flat
    // while a sell must be reversed, or the symbol has no current
    // synced position — such a day stays out of the P/L series.
    const positionsOn = (
      account: string,
      date: string,
    ): Map<string, { shares: number; cost: number | null }> => {
      const map = new Map<string, { shares: number; cost: number | null }>();
      const syms = new Set<string>([
        ...positions
          .filter((p) => p.account === account)
          .map((p) => p.code),
        ...trades
          .filter((t) => t.account === account)
          .map((t) => t.symbol),
      ]);
      for (const sym of syms) {
        const base = positions.find(
          (p) => p.account === account && p.code === sym,
        );
        let shares = base?.shares ?? 0;
        let cost = shares * (base?.averageCost ?? 0);
        let costKnown = base != null;
        const later = trades
          .filter(
            (t) =>
              t.account === account && t.symbol === sym && t.date > date,
          )
          .sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
        for (const t of later) {
          if (t.side === "buy") {
            shares -= t.shares;
            if (costKnown) cost -= t.shares * t.price;
          } else {
            if (shares > 0 && costKnown) {
              cost += t.shares * (cost / shares);
            } else if (shares === 0) {
              costKnown = false;
            }
            shares += t.shares;
          }
        }
        if (shares > 0)
          map.set(sym, { shares, cost: costKnown ? cost : null });
      }
      return map;
    };
    const dayPnl = (
      pos: Map<string, { shares: number; cost: number | null }>,
      closes: Record<string, number>,
    ): number | null => {
      if (pos.size === 0) return null;
      let total = 0;
      let cost = 0;
      for (const [sym, p] of pos) {
        const px = closes[sym];
        if (px == null || p.cost == null) return null;
        total += p.shares * px;
        cost += p.cost;
      }
      return total - cost;
    };
    const pts: Array<{ date: string; pnl: number }> = [];
    for (const d of histQ.data?.days ?? []) {
      const a1 = dayPnl(positionsOn("帳號一", d.date), d.closes);
      const a2 = dayPnl(positionsOn("帳號二", d.date), d.closes);
      if (a1 == null || a2 == null) continue;
      pts.push({ date: d.date, pnl: a1 + a2 });
    }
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
  }, [histQ.data, positions, trades]);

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
        <InfoTip text="以目前（當日）未實現損益為基準：逐檔未實現損益＝目前市值 − 成本（股數 × 平均成本，手動買賣紀錄已調整，不含手續費，與上方走勢卡的損益序列同一口徑；總覽逐檔損益另含買進手續費）。帳號一與帳號二兩帳戶在此合併計算——同代號在兩帳戶都有持股時，兩邊損益相加（各用各帳戶自己的平均成本），這是本頁唯一把兩帳戶損益加總的地方，總覽區塊仍分開列示。佔總損益比重＝該檔損益 ÷ 全部持股未實現損益合計；總損益為正時，賺錢檔比重為正、賠錢檔為負，單檔比重可能超過 100%（其餘檔在虧損）。橫條以金額絕對值最大的那一檔為滿格比例，中線為零。集中度的「前 3 檔」是損益最大的 3 檔。最大回檔取自上方走勢的合併未實現損益序列：每個紀錄日的損益減去到當日為止的歷史高點，最深的一段即最大回檔；某日任一帳戶缺價、或當日成本無法重建（已全數賣出、均價鏈斷裂）就不列入、不補值。缺即時價的持股沒有目前損益，不列入本表也不計入合計，檔數另行標示。只呈現事實，不提供買賣建議。" />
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
                天（需兩帳戶同日都有完整報價、且當日成本能重建才列入），尚無法計算。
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

type UsStock = ApiResponse<typeof api, "getUsWatchlist">["stocks"][number];

type SignalStock = ApiResponse<typeof api, "getSignalLights">["stocks"][number];
type SignalHistoryStock =
  ApiResponse<typeof api, "getSignalLightHistory">["stocks"][number];

const SIGNAL_LIGHT_LABEL: Record<SignalStock["light"], string> = {
  buy: "買進",
  watch: "觀望",
  avoid: "避開",
  bottom_watch: "抄底觀察",
  insufficient: "資料不足",
};

/** Rule-version label of a stored/computed light (v1/v2 不混算）. */
function signalRuleLabel(
  ruleVersion: string | null | undefined,
  candidateKey: string | null | undefined,
): string {
  if (ruleVersion !== "v2") return "v1";
  const name =
    candidateKey === "v2a"
      ? "候選 A"
      : candidateKey === "v2b"
        ? "候選 B"
        : candidateKey === "v2c"
          ? "候選 C"
          : "";
  return name ? `v2・${name}` : "v2";
}

function signalTagClass(light: SignalStock["light"]): string {
  if (light === "buy") return "tag good";
  if (light === "avoid") return "tag bad";
  if (light === "watch") return "tag mid";
  return "tag";
}

/** The 燈號 cell: the light itself (a toggle button) with its basis
 *  date beside it on the same row, side by side and centre-aligned
 *  （美東日期 for the US block; the Taiwan trading day for the TW
 *  block, Phase 3; laid out in a row 2026-12-11 per user request —
 *  the date used to sit underneath the pill). 資料不足 renders as
 *  plain text — there is nothing to expand. */
function SignalLightCell({
  entry,
  loading,
  expanded,
  onToggle,
  market = "us",
}: {
  entry?: SignalStock | null;
  loading?: boolean;
  expanded: boolean;
  onToggle: () => void;
  market?: "us" | "tw";
}) {
  if (!entry) {
    return (
      <span style={{ fontSize: 12.5, color: "var(--dim)" }}>
        {loading ? "計算中…" : "—"}
      </span>
    );
  }
  if (entry.light === "insufficient") {
    return (
      <span
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 6,
          fontSize: 12.5,
          color: "var(--dim)",
          whiteSpace: "nowrap",
        }}
      >
        資料不足
        {entry.date ? (
          <span style={{ fontSize: 10 }}>
            基準日 {entry.date.slice(5).replace("-", "/")}
          </span>
        ) : null}
      </span>
    );
  }
  return (
    <span style={{ display: "inline-flex", flexDirection: "row", gap: 6, alignItems: "center" }}>
      <button
        type="button"
        className={`${signalTagClass(entry.light)} wl-light-btn`}
        style={{ cursor: "pointer", fontFamily: "inherit" }}
        aria-expanded={expanded}
        aria-label={`${entry.symbol} 燈號${SIGNAL_LIGHT_LABEL[entry.light]}，${expanded ? "收合" : "展開"}條件明細`}
        onClick={onToggle}
      >
        {SIGNAL_LIGHT_LABEL[entry.light]} {expanded ? "▴" : "▾"}
      </button>
      {entry.date ? (
        <span style={{ fontSize: 10, color: "var(--dim)", whiteSpace: "nowrap" }}>
          基準日 {entry.date.slice(5).replace("-", "/")}
          {market === "us" ? "（美東）" : ""}
        </span>
      ) : null}
    </span>
  );
}

/** Stored 燈號 history for one stock (added 2026-12-13): the daily
 *  lights the writers archived in signal_lights, oldest first,
 *  with flip events between consecutive stored sessions and any
 *  coverage dates where this stock has no stored row (named, not
 *  hidden). Read-only — getSignalLightHistory never recomputes. */
function SignalLightHistoryBlock({
  history,
  missingDates,
  loading,
}: {
  history?: SignalHistoryStock | null;
  missingDates?: string[];
  loading?: boolean;
}) {
  const entries = history?.entries ?? [];
  const flips = history?.flips ?? [];
  return (
    <div
      style={{
        marginTop: 10,
        paddingTop: 8,
        borderTop: "1px solid var(--border)",
      }}
    >
      <div style={{ fontWeight: 700 }}>
        燈號歷史（已存紀錄）
        {history?.latestLight ? (
          <span style={{ fontWeight: 400, color: "var(--dim)" }}>
            ：目前「{SIGNAL_LIGHT_LABEL[history.latestLight]}」（
            {signalRuleLabel(
              history.latestRuleVersion,
              history.latestCandidateKey,
            )}
            ）已持續 {history.runDays} 個已存交易日（最新基準日{" "}
            {history.latestDate ?? "—"}），期間翻燈 {flips.length}{" "}
            次；逐日標規則版本，v1／v2 不混算、持續天數不跨版本。
          </span>
        ) : null}
      </div>
      {loading && entries.length === 0 ? (
        <p style={{ margin: "2px 0 0", color: "var(--dim)", fontSize: 12.5 }}>
          歷史讀取中…
        </p>
      ) : entries.length === 0 ? (
        <p style={{ margin: "2px 0 0", color: "var(--dim)", fontSize: 12.5 }}>
          尚無已存歷史——燈號自每日收盤後逐日累積，存了才看得到，不回推造數。
        </p>
      ) : (
        <>
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: 6,
              marginTop: 6,
            }}
            aria-label="逐日已存燈號"
          >
            {entries.map((e) => (
              <span
                key={e.date}
                className={signalTagClass(e.light)}
                title={`${e.date} ${SIGNAL_LIGHT_LABEL[e.light]}・規則 ${signalRuleLabel(e.ruleVersion, e.candidateKey)}${e.close != null ? `・收盤 ${e.close}` : ""}`}
                style={{ fontSize: 11 }}
              >
                {e.date.slice(5).replace("-", "/")}{" "}
                {SIGNAL_LIGHT_LABEL[e.light]}
                <span style={{ opacity: 0.75 }}>
                  {" "}
                  {signalRuleLabel(e.ruleVersion, e.candidateKey)}
                </span>
              </span>
            ))}
          </div>
          <p style={{ margin: "6px 0 0", fontSize: 12.5 }}>
            {flips.length === 0
              ? "已存期間內未翻燈。"
              : `翻燈：${flips
                  .map(
                    (f) =>
                      `${f.date.slice(5).replace("-", "/")} ${SIGNAL_LIGHT_LABEL[f.from]}→${SIGNAL_LIGHT_LABEL[f.to]}${f.versionChanged ? `（規則 ${f.fromRuleVersion}→${f.toRuleVersion} 切換）` : ""}`,
                  )
                  .join("；")}。`}
          </p>
        </>
      )}
      {missingDates && missingDates.length > 0 ? (
        <p
          style={{
            margin: "4px 0 0",
            color: "var(--warn-text)",
            fontSize: 12.5,
          }}
        >
          缺存：{missingDates.join("、")}
          （該日無已存燈號，歷史只列已存紀錄、不補造；翻燈以相鄰已存紀錄判定）
        </p>
      ) : null}
    </div>
  );
}


/** One-line stored-history coverage summary under a watchlist
 *  card's subtitle: how many daily lights are archived and which
 *  dates are still partial (missing symbols named in each stock's
 *  expanded detail). Renders nothing until history loads. */
function SignalCoverageLine({
  data,
}: {
  data?: ApiResponse<typeof api, "getSignalLightHistory">;
}) {
  if (!data || data.totalRows === 0) return null;
  const partial = data.coverage.filter((c) => c.missing.length > 0);
  return (
    <p className="sub" style={{ marginTop: -4 }} role="status">
      燈號歷史已存 {data.totalRows} 筆（{data.firstDate ?? "—"} ～{" "}
      {data.lastDate ?? "—"}，共 {data.poolTotal} 檔）；
      {partial.length === 0
        ? "各已存日期皆齊全。"
        : `缺口：${partial
            .map((c) => `${c.date} 缺 ${c.missing.length} 檔`)
            .join("、")}（缺哪幾檔見各檔燈號展開明細，不補造）。`}
      點燈號看逐日歷史與翻燈。
      {data.ruleState.decided
        ? data.ruleState.ruleVersion === "v2"
          ? data.ruleState.pending
            ? `日常燈號已判定採用 v2，自 ${data.ruleState.effectiveFrom} 起生效。`
            : `日常燈號目前為${data.ruleState.activeLabel}。`
          : "日常燈號維持規則 v1。"
        : ""}
    </p>
  );
}

/** 燈號 query status line (added 2026-12-13, 燈號資料出不來修復）:
 *  a failed live-lights query used to render as a silent "—" in
 *  every cell. Now the failure (or the server's stored-light
 *  fallback notice) is stated under the coverage line with a
 *  retry button; the 15-minute refetch also keeps trying. */
function SignalStatusLine({
  marketLabel,
  data,
  isError,
  isFetching,
  onRetry,
}: {
  marketLabel: string;
  data?: ApiResponse<typeof api, "getTwSignalLights">;
  isError: boolean;
  isFetching: boolean;
  onRetry: () => void;
}) {
  const notice =
    isError && !data
      ? `${marketLabel}燈號暫時無法取得（即時日線查詢失敗）；已存燈號歷史見上方覆蓋摘要。`
      : data && !data.ok
        ? data.message
        : data && data.message.includes("暫時無法取得")
          ? data.message
          : null;
  if (!notice) return null;
  return (
    <p className="sub" style={{ marginTop: -4 }} role="status">
      {notice}{" "}
      <button
        type="button"
        className="refresh-btn"
        aria-label={`重新取得${marketLabel}燈號`}
        disabled={isFetching}
        onClick={onRetry}
      >
        {isFetching ? "取得中…" : "重試"}
      </button>
    </p>
  );
}

/** Expanded 燈號 detail: the indicator snapshot plus every
 *  condition group's pass/fail, in evaluation order. */
function SignalLightDetail({
  entry,
  market = "us",
  history,
  missingDates,
  historyLoading,
}: {
  entry: SignalStock;
  market?: "us" | "tw";
  history?: SignalHistoryStock | null;
  missingDates?: string[];
  historyLoading?: boolean;
}) {
  const ind = entry.indicators;
  return (
    <div style={{ textAlign: "left", fontSize: 13, lineHeight: 1.7 }}>
      <p style={{ margin: "0 0 6px" }}>
        規則版本：
        <b>{signalRuleLabel(entry.ruleVersion, entry.candidateKey)}</b>
        {entry.ruleVersion === "v2"
          ? "（避開另加跌勢延續確認；抄底觀察仍是觀察旗標）"
          : "（v2 候選未採用或尚未生效時維持 v1）"}
      </p>
      {ind ? (
        <p style={{ margin: "0 0 6px" }}>
          指標快照（基準日 {entry.date ?? "—"}
          {market === "us" ? "・美東" : ""}）：收盤 {ind.close.toFixed(2)}／
          MA20 {ind.ma20.toFixed(2)}／MA60 {ind.ma60.toFixed(2)}／
          MA20 5 日斜率 {ind.ma20Slope5 >= 0 ? "+" : ""}{ind.ma20Slope5.toFixed(1)}%／
          RSI {ind.rsi.toFixed(1)}／DIF {ind.dif.toFixed(2)}／DEA {ind.dea.toFixed(2)}／
          %b {ind.pctB.toFixed(2)}／K {ind.k.toFixed(1)}／D {ind.d.toFixed(1)}／
          20 日報酬 {ind.ret20 >= 0 ? "+" : ""}{ind.ret20.toFixed(1)}%／
          60 日高點回落 {ind.dd60.toFixed(1)}%
          {ind.ret5 != null && ind.prior20LowClose != null ? (
            <>
              ／近 5 日報酬 {ind.ret5 >= 0 ? "+" : ""}
              {ind.ret5.toFixed(1)}%／前 20 日收盤低點{" "}
              {ind.prior20LowClose.toFixed(2)}
              {ind.isNew20Low ? "（收盤已跌破）" : ""}
            </>
          ) : null}
        </p>
      ) : null}
      {entry.groups.map((g) => (
        <div key={g.light} style={{ marginBottom: 8 }}>
          <div style={{ fontWeight: 700 }}>
            {g.label}：{g.matched ? "符合" : "不符合"}
            {g.light === "bottom_watch" ? (
              <span style={{ fontWeight: 400, color: "var(--warn-text)" }}>
                （觀察旗標，不是買進訊號）
              </span>
            ) : null}
          </div>
          <div style={{ color: "var(--dim)", fontSize: 12.5 }}>{g.rule}</div>
          {g.conditions.length > 0 ? (
            <ul style={{ margin: "2px 0 0", paddingLeft: 18 }}>
              {g.conditions.map((c) => (
                <li key={c.key}>
                  <span className={c.passed ? "down" : "up"} style={{ fontWeight: 700 }}>
                    {c.passed ? "✓ 成立" : "✗ 不成立"}
                  </span>{" "}
                  {c.label}
                  <span style={{ color: "var(--dim)" }}>（{c.detail}）</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ))}
      <SignalLightHistoryBlock
        history={history}
        missingDates={missingDates}
        loading={historyLoading}
      />
      <p style={{ margin: "8px 0 0", color: "var(--dim)", fontSize: 12.5 }}>
        判定順序：抄底觀察 → 避開 → 買進，先符合先贏，其餘為觀望。
        {market === "us"
          ? "燈號每天美股收盤後計算一次，當天不變"
          : "燈號每天台股收盤後計算一次（14:05 更新），當天不變"}
        ；此為趨勢狀態描述，不是買賣建議。
      </p>
    </div>
  );
}

// "2026-12-03T02:42:35.423Z" -> "12/3 10:42"（Asia/Taipei).
function quoteAgeLabel(iso: string | null, nowMs: number): string {
  if (!iso) return "尚無更新紀錄";
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "尚無更新紀錄";
  const mins = Math.max(0, Math.floor((nowMs - t) / 60_000));
  if (mins < 1) return "剛剛更新";
  if (mins < 60) return `${mins} 分鐘前更新`;
  return `${Math.floor(mins / 60)} 小時前更新`;
}

// Quote freshness for the holdings and watchlist pages: the
// relative label only — the absolute timestamp used to sit beside
// it saying the same thing.
function QuoteBar({
  quoteFetchedAt,
  nowMs,
}: {
  quoteFetchedAt: string | null;
  nowMs: number;
}) {
  const marketOpen = isTwMarketOpen(new Date(nowMs));
  return (
    <p className="sub" style={{ margin: "0 0 12px" }}>
      {quoteAgeLabel(quoteFetchedAt, nowMs)}
      {marketOpen ? "・盤中每 60 秒自動更新" : ""}
    </p>
  );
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

function StockTradesCard({ trades }: { trades: RealTrade[] }) {
  const queryClient = useQueryClient();
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei",
  }).format(new Date());
  const round2 = (value: number) => Math.round(value * 100) / 100;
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
  const gross = Math.max(0, round2((Number(tShares) || 0) * (Number(tPrice) || 0)));
  const fee = Number(tFee);
  const displayedGross = Math.round(gross);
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
      if (!r.ok) { setTError(r.message); return; }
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

  return (
    <section className="card" aria-label="股票交易">
      <h2>股票交易</h2>
      <h3>記錄買進／賣出</h3>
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
        {accountSelect(tAccount, setTAccount, "帳戶（交易）")}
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
          <span>備註（可空）</span>
          <input
            {...FIELDS.addRealTrade.note}
            value={tNote}
            onChange={(e) => setTNote(e.target.value)}
          />
        </label>
      </div>
      <label className="mf-field">手續費（元，留白為 0）
        <input type="number" min="0" step="0.01" placeholder="0"
          value={tFee} onChange={event => setTFee(event.target.value)} />
      </label>
      <p className="mf-computed">
        成交 NT${fmtInt(displayedGross)}・手續費 NT${fmtPrice(fee)}・
        {tSide === "buy" ? "應付" : "淨收入"} NT${fmtPrice(displayedGross + (tSide === "buy" ? fee : -fee))}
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
      <div style={{ marginTop: 20 }}>
        <XRow head={<>我的交易紀錄（{trades.length} 筆）</>} defaultOpen>
          {trades.length === 0 ? (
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
                    <td className="num">{fmtPrice(Math.round(t.amount) + (t.side === "buy" ? 1 : -1) * t.feeCents / 100)}</td>
                    <td className="num">{t.realizedPnl == null ? "—" : fmtPrice(t.realizedPnl)}</td>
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
        </XRow>
      </div>
    </section>
  );
}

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
  const holdingQuotes = useStockQuotes();
  const pricedQuotes = holdingQuotes?.quotes ?? ledger?.quotes;
  const quotesBySymbol = useMemo(() => {
    const map = new Map<string, Quote>();
    for (const q of pricedQuotes ?? []) map.set(q.symbol, q);
    return map;
  }, [pricedQuotes]);

  // Selected functional group (see HOLDINGS_GROUPS). Starts on
  // the first group every time the page opens; switching only
  // changes which blocks render — data comes from the same
  // actions/cache, fetched when a group is first opened.
  const [group, setGroup] = useState<HoldingsGroupKey>("detail");
  const groupBarRef = useRef<HTMLElement | null>(null);
  const selectGroup = (key: HoldingsGroupKey) => {
    setGroup(key);
    // Same scroll handling as the Today page: if the button bar
    // is already stuck to the top (the user scrolled deep into
    // the previous group), align the new group's top under the
    // bar; near the top, leave the scroll untouched so the
    // resident totals stay in view.
    const bar = groupBarRef.current;
    if (!bar) return;
    const stickyTop = Number.parseFloat(getComputedStyle(bar).top) || 0;
    const target =
      bar.getBoundingClientRect().top + window.scrollY - stickyTop;
    if (window.scrollY > target) window.scrollTo({ top: target });
  };
  // The user's manually entered real trades (股票交易 card below):
  // applied on top of the screenshot positions, per account.
  const tradesQ = useQuery({
    queryKey: ["real-trades"],
    queryFn: () => api.getRealTrades({}),
    staleTime: 60 * 1000,
    refetchInterval: 30_000,
  });
  const realTrades = tradesQ.data?.trades ?? [];
  const syncedHoldings = tradesQ.data?.positions ?? [];
  const syncedFor = (account: string, code: string) =>
    syncedHoldings.find(row => row.account === account && row.code === code);
  const positionFor = (account: string, code: string, shares: number, cost: number) => {
    const synced = syncedFor(account, code);
    return synced
      ? { shares: synced.shares, avgCost: synced.averageCost, fees: synced.buyFeeCents / 100 }
      : { ...adjustPosition(shares, cost, tradesFor(account, code)), fees: 0 };
  };
  const tradesFor = (account: string, symbol: string) =>
    realTrades.filter((t) => t.account === account && t.symbol === symbol);

  const idx = holdingQuotes?.indexQuote ?? ledger?.indexQuote ?? null;
  const live = idx != null;
  const index = {
    tradeDate: idx?.tradeDate ?? "",
    tradeTime: idx?.tradeTime ?? "",
  };

  // Real holdings: the user's own brokerage positions (shares +
  // average cost from configured opening positions). Market
  // value and per-stock unrealized P/L are computed from the live
  // quote on every render, so they move with the live prices. This
  // is separate from the mantra simulation ledger on the 成績 page.
  const holdingsBase = SNAPSHOT_HOLDINGS.map((h) => {
    const q = quotesBySymbol.get(h.code);
    const real = REAL_HOLDINGS_1[h.code];
    const adj = positionFor("帳號一", h.code,
      real?.shares ?? 0,
      real?.avgCost ?? 0,
    );
    const shares = adj.shares;
    const avgCost = adj.avgCost;
    const cost = shares * avgCost + adj.fees;
    const mv = q?.latest != null ? shares * q.latest : null;
    const pnl = mv != null ? mv - cost : null;
    const pnlPct = pnl != null && cost > 0 ? (pnl / cost) * 100 : null;
    return {
      ...h,
      close: q?.latest ?? null,
      chg: q?.changePct ?? null,
      // The price's own data timestamp, shown on the row when the
      // quote is from an earlier session than the index quote (the
      // server now returns the newest non-null price, so a missing
      // live price surfaces as the last real price + its time,
      // never as a blank).
      quoteDate: q?.tradeDate ?? "",
      quoteTime: q?.tradeTime ?? "",
      shares,
      avgCost,
      cost,
      mv,
      pnl,
      pnlPct,
    };
  });
  // Symbols that exist only through manual trades (not in the
  // screenshot list) join the table as their own rows.
  const extraTwSymbols = [
    ...new Set(
      [...realTrades, ...syncedHoldings.filter(row => row.checkpoint).map(row => ({ ...row, symbol: row.code }))]
        .filter((t) => t.account === "帳號一")
        .map((t) => t.symbol),
    ),
  ].filter((sym) => !SNAPSHOT_HOLDINGS.some((h) => h.code === sym));
  const extraTwRows = extraTwSymbols.map((sym) => {
    const q = quotesBySymbol.get(sym);
    const adj = positionFor("帳號一", sym, 0, 0);
    const cost = adj.shares * adj.avgCost + adj.fees;
    const mv = q?.latest != null ? adj.shares * q.latest : null;
    const pnl = mv != null ? mv - cost : null;
    return {
      code: sym,
      name:
        syncedFor("帳號一", sym)?.name || (realTrades.find((t) => t.symbol === sym && t.name)?.name ?? sym),
      cat: "手動新增",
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
  });
  const holdings = [...holdingsBase, ...extraTwRows].filter(row => row.shares > 0 || !syncedFor("帳號一", row.code));
  // When manual trades exist for this account, the position costs
  // are the trades-adjusted sums; otherwise the opening portfolio's
  // authoritative total cost stands.
  const twHasTrades = realTrades.some((t) => t.account === "帳號一") ||
    syncedHoldings.some(row => row.account === "帳號一" && row.checkpoint);
  const twFullCost = twHasTrades
    ? holdings.reduce((s, h) => s + h.cost, 0)
    : REAL_TOTAL_COST_1;
  const quotedCount = holdings.filter((h) => h.mv != null).length;
  const missingCount = holdings.length - quotedCount;
  const allQuoted = missingCount === 0;
  // Partial totals: sum the stocks that DO have a price and say so.
  // The old all-or-nothing gate blanked the whole block whenever a
  // single quote flickered out. P/L for a partial set is computed
  // against those same stocks' own cost sum — never against the
  // full REAL_TOTAL_COST_1, which would silently mix missing stocks'
  // cost into the figure.
  const totalMV =
    quotedCount > 0
      ? holdings.reduce((s, h) => s + (h.mv ?? 0), 0)
      : null;
  const quotedCost = holdings.reduce(
    (s, h) => s + (h.mv != null ? h.cost : 0),
    0,
  );
  // Headline unrealized P/L uses the opening portfolio's
  // authoritative total cost (see REAL_TOTAL_COST_1 in data.ts) when
  // all 16 are quoted; a partial set uses its own cost sum.
  const totalPnl =
    totalMV != null
      ? totalMV - (allQuoted ? twFullCost : quotedCost)
      : null;
  const pnlCost = allQuoted ? twFullCost : quotedCost;
  const totalPnlPct = totalPnl != null && pnlCost > 0 ? (totalPnl / pnlCost) * 100 : null;

  // Value account 2 positions separately.
  // main account — live quote × its OWN shares and average cost —
  // but kept as a fully separate block: its rows, subtotal and P/L
  // never enter the 帳號一 totals above, and the two accounts'
  // average costs for the same code (0056 / 00687B / 00878 /
  // 00919 are held in both) are never blended.
  const account2Base = Object.entries(REAL_HOLDINGS_2).map(
    ([code, real]) => {
      const snap = SNAPSHOT_HOLDINGS.find((h) => h.code === code);
      const q = quotesBySymbol.get(code);
      const adj = positionFor("帳號二", code,
        real.shares,
        real.avgCost,
      );
      const cost = adj.shares * adj.avgCost + adj.fees;
      const mv = q?.latest != null ? adj.shares * q.latest : null;
      const pnl = mv != null ? mv - cost : null;
      const pnlPct = pnl != null && cost > 0 ? (pnl / cost) * 100 : null;
      return {
        code,
        name: snap?.name ?? code,
        cat: snap?.cat ?? "",
        shares: adj.shares,
        avgCost: adj.avgCost,
        cost,
        close: q?.latest ?? null,
        chg: q?.changePct ?? null,
        quoteDate: q?.tradeDate ?? "",
        quoteTime: q?.tradeTime ?? "",
        mv,
        pnl,
        pnlPct,
      };
    },
  );
  const extraAccount2Symbols = [
    ...new Set(
      [...realTrades, ...syncedHoldings.filter(row => row.checkpoint).map(row => ({ ...row, symbol: row.code }))]
        .filter((t) => t.account === "帳號二")
        .map((t) => t.symbol),
    ),
  ].filter((sym) => !(sym in REAL_HOLDINGS_2));
  const account2Holdings = [
    ...account2Base,
    ...extraAccount2Symbols.map((sym) => {
      const snap = SNAPSHOT_HOLDINGS.find((h) => h.code === sym);
      const q = quotesBySymbol.get(sym);
      const adj = positionFor("帳號二", sym, 0, 0);
    const cost = adj.shares * adj.avgCost + adj.fees;
      const mv = q?.latest != null ? adj.shares * q.latest : null;
      const pnl = mv != null ? mv - cost : null;
      return {
        code: sym,
        name:
          syncedFor("帳號二", sym)?.name ||
          (snap?.name ??
          realTrades.find((t) => t.symbol === sym && t.name)?.name ??
          sym),
        cat: snap?.cat ?? "手動新增",
        shares: adj.shares,
        avgCost: adj.avgCost,
        cost,
        close: q?.latest ?? null,
        chg: q?.changePct ?? null,
        quoteDate: q?.tradeDate ?? "",
        quoteTime: q?.tradeTime ?? "",
        mv,
        pnl,
        pnlPct: pnl != null && cost > 0 ? (pnl / cost) * 100 : null,
      };
    }),
  ].filter(row => row.shares > 0 || !syncedFor("帳號二", row.code));
  const account2HasTrades = realTrades.some((t) => t.account === "帳號二") ||
    syncedHoldings.some(row => row.account === "帳號二" && row.checkpoint);
  const account2FullCost = account2HasTrades
    ? account2Holdings.reduce((s, h) => s + h.cost, 0)
    : REAL_TOTAL_COST_2;
  const account2QuotedCount = account2Holdings.filter((h) => h.mv != null).length;
  const account2MissingCount = account2Holdings.length - account2QuotedCount;
  const account2AllQuoted = account2MissingCount === 0;
  const account2TotalMV =
    account2QuotedCount > 0
      ? account2Holdings.reduce((s, h) => s + (h.mv ?? 0), 0)
      : null;
  const account2QuotedCost = account2Holdings.reduce(
    (s, h) => s + (h.mv != null ? h.cost : 0),
    0,
  );
  const account2TotalPnl =
    account2TotalMV != null
      ? account2TotalMV - (account2AllQuoted ? account2FullCost : account2QuotedCost)
      : null;
  const account2PnlCost = account2AllQuoted ? account2FullCost : account2QuotedCost;
  const account2TotalPnlPct = account2TotalPnl != null && account2PnlCost > 0 ? (account2TotalPnl / account2PnlCost) * 100 : null;

  // 損益貢獻分解 (added 2026-12-11): per-stock unrealised P/L
  // across BOTH accounts combined for the decomposition card
  // below — a code held in both accounts is summed (each leg
  // keeps its own account's average cost, as computed above).
  // The card's basis is shares × average cost with no fees (the
  // same basis as the 總市值走勢 card's P/L series), so each
  // leg's P/L here is market value − shares × average cost —
  // the overview rows' own P/L additionally carries buy fees.
  // Rows without a live price have no current P/L: counted in
  // contribMissing and left out, never estimated. Zero-share
  // rows are no longer positions and are skipped entirely.
  const contribMap = new Map<string, PnlContribRow>();
  let contribMissing = 0;
  const addContrib = (h: {
    code: string;
    name: string;
    shares: number;
    avgCost: number;
    mv: number | null;
    quoteDate: string;
  }) => {
    if (h.shares <= 0) return;
    if (h.mv == null) {
      contribMissing += 1;
      return;
    }
    const cost = h.shares * h.avgCost;
    const pnl = h.mv - cost;
    const cur = contribMap.get(h.code);
    if (cur) {
      cur.pnl += pnl;
      cur.cost += cost;
      cur.mv += h.mv;
      cur.shares += h.shares;
      if (h.quoteDate > cur.quoteDate) cur.quoteDate = h.quoteDate;
    } else {
      contribMap.set(h.code, {
        code: h.code,
        name: h.name,
        pnl,
        cost,
        mv: h.mv,
        shares: h.shares,
        quoteDate: h.quoteDate,
      });
    }
  };
  for (const h of holdings) addContrib(h);
  for (const h of account2Holdings) addContrib(h);
  const contribRows = [...contribMap.values()];

  // 方法 6・個股週期望值：兩帳戶持股各用自己的收盤價歷史算下週
  // 方向（3個月／6個月窗口，±0.3% 持平帶；即時試算）。同一檔在
  // 兩帳戶方向相同（只看股價歷史），但兩表各顯示各的。
  const weeklyCodes = useMemo(() => {
    const set = new Set<string>();
    for (const h of holdings) set.add(h.code);
    for (const h of account2Holdings) set.add(h.code);
    return [...set].sort();
  }, [holdings, account2Holdings]);
  const weekly = useStockWeekly(weeklyCodes);

  async function publishOpeningPositions() {
    const rows = [
      ...holdings.filter(row => row.code in REAL_HOLDINGS_1)
        .map(row => ({ ...row, account: "帳號一" })),
      ...account2Holdings.filter(row => row.code in REAL_HOLDINGS_2)
        .map(row => ({ ...row, account: "帳號二" })),
    ];
    const existing = await readSyncedHoldings();
    const changes = rows.filter(row => !existing.some(item =>
      item.account === row.account && item.code === row.code && item.checkpoint,
    )).map(row => ({
      account: row.account, code: row.code, name: row.name, shares: row.shares,
      averageCost: row.avgCost, revision: existing.find(item =>
        item.account === row.account && item.code === row.code,
      )?.revision ?? null,
    }));
    if (!changes.length) return;
    const response = await fetch("/sync/personal", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ holdings: changes, dividends: [], deletedDividends: [] }),
    });
    if (!response.ok) throw new Error("同步失敗，請確認已設定 APP_PASSWORD，並重新整理後再試。");
    await tradesQ.refetch();
  }
  const publishPositions = useMutation({ mutationFn: publishOpeningPositions });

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
  const visibleAccount2Holdings =
    holdSort === "default"
      ? account2Holdings
      : account2Holdings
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
      {/* Holdings overview by account. */}
      {tradesQ.isError && <p className="note-box" role="alert">{tradesQ.data
        ? "交易紀錄更新失敗，目前顯示上次載入的持股。": "無法讀取交易紀錄，以下數字不含手動交易及同步持股。"}</p>}
      <section className="card" id="holdings" aria-label="我的持有總覽">
        {(Object.keys(REAL_HOLDINGS_1).length > 0 || Object.keys(REAL_HOLDINGS_2).length > 0) && (
          <div>
            <button type="button" className="btn" disabled={publishPositions.isPending || tradesQ.isPending}
              onClick={() => publishPositions.mutate()}>
              將既有期初持股加入手機同步
            </button>
            {publishPositions.isError && <span role="alert">{publishPositions.error.message}</span>}
            {publishPositions.isSuccess && <span role="status">已檢查並加入可同步的持股。</span>}
          </div>
        )}
        <h2>
          我的持有總覽{" "}
          <span className="mode-badge real">持有・券商部位</span>
          <InfoTip text="各帳戶的持股與交易分開記錄，行情隨報價更新。" />
        </h2>
        <p className="sub">
          下週預測為方法 6週期望值（各股自己的週漲幅歷史，3個月／6個月窗口，±0.3% 持平帶；即時試算不鎖定）
        </p>
        <h3 style={{ marginTop: 12 }}>
          帳號一・{holdings.length} 檔
        </h3>
        <div className="hero" style={{ margin: "10px 0 14px" }}>
          <div className="hero-grid">
            <div>
              <div className="lab">帳號一總市值（元）</div>
              <div className="big">
                {totalMV != null ? fmtInt(totalMV) : "—"}
              </div>
              <div className="note">
                {allQuoted
                  ? `${holdings.length} 檔股數 × ${live ? "即時價" : "最新價"}加總`
                  : totalMV != null
                    ? `已取得 ${quotedCount}/${holdings.length} 檔加總・缺 ${missingCount} 檔未計入`
                    : `行情待更新（已取得 ${quotedCount}/${holdings.length} 檔）`}
              </div>
            </div>
            <div>
              <div className="lab">帳號一未實現損益（元）</div>
              <div className="big">
                <span className={chgCls(totalPnl)}>
                  {totalPnl != null ? fmtSigned(totalPnl) : "—"}
                </span>
              </div>
              <div className="note">
                {allQuoted
                  ? `總市值 − 含手續費總成本 NT$${fmtInt(twFullCost)}・${fmtPct(totalPnlPct)}`
                  : totalPnl != null
                    ? `已報價部位損益率 ${fmtPct(totalPnlPct)}（缺 ${missingCount} 檔未計入）`
                    : `含手續費總成本 NT$${fmtInt(twFullCost)}`}
                {!allQuoted && totalPnl != null && (
                  <div>{`含手續費總成本 NT$${fmtInt(twFullCost)}`}</div>
                )}
              </div>
            </div>
            <div>
              <div className="lab">帳號一總成本（元）</div>
              <div className="big">{fmtInt(twFullCost)}</div>
              <div className="note">
                {holdings.length} 檔・各檔成本逐檔加總（含買進手續費）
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
            帳號二・{account2Holdings.length} 檔{" "}
            <span className="mode-badge real">持有・第二帳戶</span>
          </h3>
          <div className="sim-grid" style={{ margin: "10px 0 14px" }}>
            <div className="pf-box">
              <div className="lab">帳號二總市值（元）</div>
              <div className="val num">
                {account2TotalMV != null ? fmtInt(account2TotalMV) : "—"}
              </div>
              <div className="note">
                {account2AllQuoted
                  ? `${account2Holdings.length} 檔股數 × ${live ? "即時價" : "最新價"}加總`
                  : account2TotalMV != null
                    ? `已取得 ${account2QuotedCount}/${account2Holdings.length} 檔加總・缺 ${account2MissingCount} 檔未計入`
                    : `行情待更新（已取得 ${account2QuotedCount}/${account2Holdings.length} 檔）`}
              </div>
            </div>
            <div className="pf-box">
              <div className="lab">帳號二未實現損益（元）</div>
              <div className={`val num ${chgCls(account2TotalPnl)}`}>
                {account2TotalPnl != null ? fmtSigned(account2TotalPnl) : "—"}
              </div>
              <div className="note">
                {account2AllQuoted
                  ? `總市值 − 總成本 NT$${fmtInt(account2FullCost)}・${fmtPct(account2TotalPnlPct)}`
                  : account2TotalPnl != null
                    ? `已取得 ${account2QuotedCount} 檔市值 − 其成本 NT$${fmtInt(account2QuotedCost)}・${fmtPct(account2TotalPnlPct)}（缺 ${account2MissingCount} 檔未計入）`
                    : `總市值 − 總成本 NT$${fmtInt(account2FullCost)}・${fmtPct(account2TotalPnlPct)}`}
              </div>
            </div>
            <div className="pf-box">
              <div className="lab">帳號二總成本（含買進手續費）</div>
              <div className="val num">{fmtInt(account2FullCost)}</div>
              <div className="note">
                {account2Holdings.length} 檔・各檔股數 × 各自平均成本逐檔加總
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Functional group switcher: sticky under the top bar so it
          stays reachable while scrolling; horizontally scrollable
          on phones. The 我的持有總覽 totals above it never switch. */}
      <nav
        className="holdings-groupbar"
        aria-label="持股頁分類"
        ref={groupBarRef}
      >
        {HOLDINGS_GROUPS.map((g) => (
          <button
            key={g.key}
            type="button"
            className={group === g.key ? "on" : ""}
            aria-pressed={group === g.key}
            onClick={() => selectGroup(g.key)}
          >
            {g.label}
          </button>
        ))}
      </nav>

      {group === "detail" && (
      <section className="card" aria-label="逐檔明細">
        <h2>逐檔明細</h2>
        <h3 style={{ marginTop: 12 }}>
          帳號一・{holdings.length} 檔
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
            帳號二跟隨同一排序
          </span>
        </div>
        <HoldingsTable
          mode="real"
          onPick={onGoDetail}
          priceLabel={live ? "最新價" : "收盤價"}
          showWeekly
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
                ? `${h.quoteDate.slice(5).replace("-", "/")} ${h.quoteTime.slice(0, 5)}・上一筆`
                : null,
            chg: h.chg,
            weekly: weekly.byCode.get(h.code),
            mv: h.mv,
            pnl: h.pnl,
            pnlPct: h.pnlPct,
          }))}
          footer={
            <tfoot>
              <tr>
                <td>
                  {allQuoted
                    ? "合計・帳號一（" + holdings.length + " 檔）"
                    : `合計・帳號一（已取得 ${quotedCount}/${holdings.length} 檔）`}
                </td>
                <td className="hide-m">—</td>
                <td className="r">—</td>
                <td className="r hide-m">—</td>
                <td className="r">—</td>
                <td className="r hide-m">—</td>
                <td className="r">—</td>
                <td className="r num">
                  {totalMV != null ? fmtInt(totalMV) : "—"}
                </td>
                <td className={`r num ${chgCls(totalPnl)}`}>
                  {totalPnl != null ? fmtSigned(totalPnl) : "—"}
                </td>
              </tr>
            </tfoot>
          }
        />
        <div
          style={{
            marginTop: 26,
            paddingTop: 18,
            borderTop: "2px solid var(--border)",
          }}
        >
          <h3>
            帳號二・{account2Holdings.length} 檔{" "}
            <span className="mode-badge real">持有・第二帳戶</span>
          </h3>
          <p className="sub">
            股數與平均成本是帳號二自己的數字，與帳號一分開記、不併入帳號一的總覽與成本；同一代號在兩帳戶的平均成本各自保留、不合併；下方合計只計這{" "}
            {account2Holdings.length} 檔，為本帳戶小計。
          </p>
          <HoldingsTable
            mode="real"
            onPick={onGoDetail}
            priceLabel={live ? "最新價" : "收盤價"}
            showWeekly
            weeklyDupCodes={new Set(holdings.map((h) => h.code))}
            rows={visibleAccount2Holdings.map((h) => ({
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
                  ? `${h.quoteDate.slice(5).replace("-", "/")} ${h.quoteTime.slice(0, 5)}・上一筆`
                  : null,
              chg: h.chg,
              weekly: weekly.byCode.get(h.code),
              mv: h.mv,
              pnl: h.pnl,
              pnlPct: h.pnlPct,
            }))}
            footer={
              <tfoot>
                <tr>
                  <td>
                    {account2AllQuoted
                      ? "合計・帳號二（" + account2Holdings.length + " 檔）"
                      : `合計・帳號二（已取得 ${account2QuotedCount}/${account2Holdings.length} 檔）`}
                  </td>
                  <td className="hide-m">—</td>
                  <td className="r">—</td>
                  <td className="r hide-m">—</td>
                  <td className="r">—</td>
                  <td className="r hide-m">—</td>
                  <td className="r">—</td>
                  <td className="r num">
                    {account2TotalMV != null ? fmtInt(account2TotalMV) : "—"}
                  </td>
                  <td className={`r num ${chgCls(account2TotalPnl)}`}>
                    {account2TotalPnl != null ? fmtSigned(account2TotalPnl) : "—"}
                  </td>
                </tr>
              </tfoot>
            }
          />
          {weekly.isError ? (
            <p className="sub" style={{ marginTop: 8 }}>
              下週預測暫時無法取得，稍後會自動再試。
            </p>
          ) : null}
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
        account1TotalMV={totalMV}
        account2TotalMV={account2TotalMV}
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
      {/* Manual entry — the user's own quick forms (dividend
          quick-add + real buy/sell trades) and the trade list. */}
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

// ---------------------------------------------------------------------------
// 觀察名單 page — the Taiwan watchlist (size derived from
// WATCHLIST.length, never a fixed count)
// ---------------------------------------------------------------------------

type AnnoTagItem = {
  label: string;
  group: "pattern" | "divergence" | "volume" | "volatility" | "sr";
  date: string;
};

/** Fixed display order of the 標注 groups (user request
 *  2026-12-11): 型態 → 背離 → 量價異常 → 波動提醒 → 支撐壓力. */
const ANNO_GROUP_ORDER: Array<{
  key: AnnoTagItem["group"];
  label: string;
}> = [
  { key: "pattern", label: "型態" },
  { key: "divergence", label: "背離" },
  { key: "volume", label: "量價異常" },
  { key: "volatility", label: "波動提醒" },
  { key: "sr", label: "支撐壓力" },
];

/** Nearest 支撐／壓力 prices, shown inline to the right of the
 *  current price on the same line (moved out of the 標注
 *  支撐壓力 group 2026-12-11 per user request — no separate
 *  line, not part of the annotation grouping). Clicking toggles
 *  that stock's 深入區 below the summary, where the same levels
 *  are drawn on the K 線圖. Renders nothing when the scan has no
 *  levels. */
function SrLevelsInline({
  support,
  resistance,
  code,
  name,
  selected,
  onGoDetail,
}: {
  support: number | null;
  resistance: number | null;
  code: string;
  name: string;
  selected?: boolean;
  onGoDetail: (code: string) => void;
}) {
  if (support == null && resistance == null) return null;
  return (
    <button
      type="button"
      className="anno-levels"
      aria-label={`${code} ${name}・支撐 ${support != null ? fmtPrice(support) : "無"}・壓力 ${resistance != null ? fmtPrice(resistance) : "無"}・${selected ? "收起深入區" : "在下方深入區看 K 線圖標注"}`}
      onClick={() => onGoDetail(code)}
    >
      {support != null ? `支撐 ${fmtPrice(support)}` : ""}
      {support != null && resistance != null ? "・" : ""}
      {resistance != null ? `壓力 ${fmtPrice(resistance)}` : ""}
    </button>
  );
}

/** The 標注 cell (added 2026-12-11, next to the 燈號 column):
 *  this stock's current facts from the two daily scans — 型態／
 *  背離／量價異常 tags from getPatternScan, 波動提醒 tags and
 *  跌破支撐／突破壓力 tags from getSrVolScan. Tags are grouped
 *  by category in the fixed order above, one labelled line per
 *  group (grouped 2026-12-11 per user request — not all mixed
 *  together). The nearest 支撐／壓力 prices are NOT here: they
 *  sit to the right of the current price (SrLevelsInline).
 *  Every tag is a button toggling that stock's 深入區 below the
 *  summary, where the stock's K 線圖 draws the same facts as
 *  chart annotations. Facts only — no buy/sell advice, no new
 *  judgment. */
function AnnoTagsCell({
  items,
  loading,
  code,
  name,
  selected,
  onGoDetail,
}: {
  items: AnnoTagItem[];
  loading: boolean;
  code: string;
  name: string;
  selected?: boolean;
  onGoDetail: (code: string) => void;
}) {
  if (items.length === 0) {
    return (
      <span className="anno-empty">{loading ? "掃描中…" : "—"}</span>
    );
  }
  const tagCls = (g: AnnoTagItem["group"]) =>
    g === "divergence"
      ? "tag mid"
      : g === "volatility" || g === "sr"
        ? "tag ok"
        : "tag";
  return (
    <span className="anno-cell">
      {ANNO_GROUP_ORDER.map(({ key, label }) => {
        const gItems = items.filter((it) => it.group === key);
        if (gItems.length === 0) return null;
        return (
          <span key={key} className="anno-group">
            <span className="anno-glabel" aria-hidden="true">
              {label}
            </span>
            <span className="anno-tags">
              {gItems.map((it) => (
                <button
                  key={`${it.group}-${it.label}-${it.date}`}
                  type="button"
                  className={tagCls(it.group)}
                  style={{ cursor: "pointer", fontFamily: "inherit" }}
                  aria-label={`${code} ${name}・${label}・${it.label}（${it.date.slice(5).replace("-", "/")}）・${selected ? "收起深入區" : "在下方深入區看 K 線圖標注"}`}
                  onClick={() => onGoDetail(code)}
                >
                  {it.label}
                </button>
              ))}
            </span>
          </span>
        );
      })}
    </span>
  );
}

// 觀察名單 page functional groups (2026-12-12, same treatment as
// the Today / 持股 pages): the summary blocks below the resident
// quote bar are split into two groups behind a sticky button bar
// so the page no longer grows block after block. One group shows
// at a time (default: the first, 台股摘要）; the 深入區 below the
// summary is NOT part of either group — switching groups never
// closes or reopens it. Grouping is presentation only — every
// block keeps its content, numbers and data source, and each
// group's queries only run once that group is opened (same
// actions, same query keys / cache).
//   台股摘要：台股觀察名單摘要表＋型態／支撐壓力定義說明（摺疊，
//             收在台股組底部）
//   美股摘要：美股觀察摘要表（14 檔，沒有深入區）
const WATCHLIST_GROUPS = [
  { key: "tw", label: "台股摘要" },
  { key: "us", label: "美股摘要" },
] as const;
export type WatchlistGroupKey = (typeof WATCHLIST_GROUPS)[number]["key"];

export function WatchlistPage({
  ledger,
  refreshing,
  quoteFetchedAt,
  nowMs,
  group,
  onSelectGroup,
  selectedCode,
  detailScrollNonce,
  onToggleDetail,
  onCloseDetail,
  detail,
}: {
  ledger: Ledger | undefined;
  refreshing: boolean;
  /** When the quote snapshots were last fetched (data-status). */
  quoteFetchedAt: string | null;
  /** Ticking clock from App, for the 上次更新 relative label. */
  nowMs: number;
  /** Selected summary group (see WATCHLIST_GROUPS). Owned by App
   *  so external jumps land on the right group: a designated
   *  Taiwan stock （搜尋／持股／排行） opens 台股摘要 with its 深入區
   *  expanded; the calendar's US event jump opens 美股摘要； opening
   *  from the nav resets to 台股摘要. */
  group: WatchlistGroupKey;
  onSelectGroup: (group: WatchlistGroupKey) => void;
  /** The Taiwan stock whose 深入區 is expanded below the summary,
   *  or null for summary-only. The page always opens null (App
   *  owns the state and never seeds it from focus_state); only a
   *  click here or an external jump carrying a stock sets it. */
  selectedCode: string | null;
  /** Bumped on every selection so re-selecting the already-open
   *  stock from elsewhere still scrolls to the 深入區. */
  detailScrollNonce: number;
  /** Row / tag / support-resistance click: select, or collapse
   *  when that stock is already selected. */
  onToggleDetail: (code: string) => void;
  onCloseDetail: () => void;
  /** The 深入區 cards (lazy FocusDetail from App), rendered only
   *  while a stock is selected — its data loads after selection,
   *  never on page open. */
  detail: ReactNode;
}) {
  const summaryRef = useRef<HTMLElement>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  const scrollBehavior = (): ScrollBehavior =>
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ? "auto"
      : "smooth";
  // Summary ↔ 深入區 is a very long page on a phone (33 Taiwan
  // cards + 14 US cards): a smooth scroll over that distance
  // takes seconds, so long jumps land instantly and only short
  // ones glide.
  const scrollToEl = (el: HTMLElement | null) => {
    if (!el) return;
    const distance = Math.abs(el.getBoundingClientRect().top);
    el.scrollIntoView({
      behavior:
        distance > window.innerHeight * 2 ? "auto" : scrollBehavior(),
      block: "start",
    });
  };
  const groupBarRef = useRef<HTMLElement | null>(null);
  const selectGroup = (key: WatchlistGroupKey) => {
    onSelectGroup(key);
    // Same scroll handling as the Today / 持股 pages: if the
    // button bar is already stuck to the top (the user scrolled
    // deep into the previous group), align the new group's top
    // under the bar; near the top, leave the scroll untouched.
    // Switching groups never touches the 深入區 selection below.
    const bar = groupBarRef.current;
    if (!bar) return;
    const stickyTop = Number.parseFloat(getComputedStyle(bar).top) || 0;
    const target =
      bar.getBoundingClientRect().top + window.scrollY - stickyTop;
    if (window.scrollY > target) window.scrollTo({ top: target });
  };
  // 回到摘要 always lands on the Taiwan summary (where the
  // selected row lives): from the 美股摘要 group, switch back
  // first, then scroll once the Taiwan table has rendered (the
  // delayed re-aim covers its async rows settling, same as the
  // scroll-to-detail effect below).
  const backToSummary = () => {
    if (group !== "tw") {
      onSelectGroup("tw");
      const scroll = () => scrollToEl(summaryRef.current);
      window.requestAnimationFrame(scroll);
      window.setTimeout(scroll, 350);
      return;
    }
    scrollToEl(summaryRef.current);
  };
  const closeDetail = () => {
    onCloseDetail();
    backToSummary();
  };
  // Selecting a stock (here or via an external jump) reveals the
  // 深入區 below the summary and scrolls to it. The second,
  // delayed scroll re-targets after the summary's async rows
  // (標注 tags, US quotes) settle and shift the detail's position
  // on a first visit; on an already-loaded page it is a no-op
  // re-aim at the same spot.
  useEffect(() => {
    if (!selectedCode) return;
    const scroll = () => scrollToEl(detailRef.current);
    const raf = window.requestAnimationFrame(scroll);
    const timer = window.setTimeout(scroll, 350);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
    // scrollToEl is a stable local helper; the selection and
    // its nonce are the real triggers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedCode, detailScrollNonce]);
  // Whole-row click toggles the detail; clicks on inner buttons
  // (name, 支撐壓力, 標注 tags, 燈號 toggle) keep their own
  // handlers and must not toggle a second time via bubbling.
  const rowClick =
    (code: string) =>
    (e: ReactMouseEvent<HTMLElement>) => {
      if ((e.target as HTMLElement).closest("button")) return;
      onToggleDetail(code);
    };
  const selectedName =
    WATCHLIST.find((w) => w.code === selectedCode)?.name ?? "";

  const quotesBySymbol = useMemo(() => {
    const map = new Map<string, Quote>();
    for (const q of ledger?.quotes ?? []) map.set(q.symbol, q);
    return map;
  }, [ledger]);

  // US watchlist quotes (display only): Yahoo Finance daily bars via
  // getUsWatchlist, USD. Kept on its own query — never merged into
  // the Taiwan quotes above. Refetches every 15 minutes while the
  // page is open, like the international-indices card.
  const usQuery = useQuery({
    queryKey: ["usWatchlist"],
    queryFn: () => api.getUsWatchlist({}),
    // 美股摘要 group only: fetched when that group is first
    // opened, then reused from cache (same key as before).
    enabled: group === "us",
    // 美股摘要 group only: fetched when that group is first
    // opened, then reused from cache (same key as before).
    staleTime: 5 * 60 * 1000,
    placeholderData: keepPreviousData,
    refetchInterval: 15 * 60 * 1000,
  });
  const usBySymbol = useMemo(() => {
    const map = new Map<string, UsStock>();
    for (const s of usQuery.data?.stocks ?? []) map.set(s.symbol, s);
    return map;
  }, [usQuery.data]);

  // Per-stock weekly forecasts （方法6・週期望值 on each stock's own
  // closes) for the 下週預測 column. Self-hosted server still
  // takes the code list (Space switched this action to a no-arg
  // whole-market scan); the rows render the same entry shape.
  const weeklyCodes = useMemo(() => WATCHLIST.map((w) => w.code), []);
  const weeklyQ = useQuery({
    queryKey: ["stockWeeklyExpectations"],
    queryFn: () => api.getStockWeeklyExpectations({ codes: weeklyCodes }),
    // 台股摘要 group (the default): runs on open as before and
    // pauses while the 美股摘要 group shows.
    enabled: group === "tw",
    staleTime: 5 * 60 * 1000,
    placeholderData: keepPreviousData,
    // Refetch while any window is still 資料不足, then stop.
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
    for (const s of weeklyQ.data?.stocks ?? [])
      map.set(s.code, {
        symbol: s.code,
        asOf: weeklyQ.data?.asOf ?? null,
        windows: s.windows,
      });
    return map;
  }, [weeklyQ.data]);

  // Same weekly forecasts for the 11 US names, from their own
  // Yahoo Finance daily closes (getUsWeeklyExpectations) — the
  // 美股觀察 table's 下週預測 column.
  const usWeeklyQ = useQuery({
    queryKey: ["usWeeklyExpectations"],
    queryFn: () => api.getUsWeeklyExpectations({}),
    enabled: group === "us",
    staleTime: 5 * 60 * 1000,
    placeholderData: keepPreviousData,
    refetchInterval: 15 * 60 * 1000,
  });
  const usWeeklyBySymbol = useMemo(() => {
    const map = new Map<string, StockWeeklyForecast>();
    for (const s of usWeeklyQ.data?.stocks ?? []) map.set(s.symbol, s);
    return map;
  }, [usWeeklyQ.data]);

  // Signal lights （燈號 Phase 1): the 燈號引擎's light for each US
  // ticker, computed server-side from completed US sessions only.
  // Its own query, like the US quotes; the expanded symbol shows
  // the per-condition pass/fail detail.
  const signalQ = useQuery({
    queryKey: ["signalLights"],
    queryFn: () => api.getSignalLights({}),
    enabled: group === "us",
    staleTime: 5 * 60 * 1000,
    placeholderData: keepPreviousData,
    refetchInterval: 15 * 60 * 1000,
  });
  const signalBySymbol = useMemo(() => {
    const map = new Map<string, SignalStock>();
    for (const s of signalQ.data?.stocks ?? []) map.set(s.symbol, s);
    return map;
  }, [signalQ.data]);
  const [expandedLight, setExpandedLight] = useState<string | null>(null);

  // Stored 燈號 history (added 2026-12-13): read-only
  // getSignalLightHistory over signal_lights — per-stock daily
  // lights, flips and coverage gaps shown in the expanded detail.
  const usHistoryQ = useQuery({
    queryKey: ["signalLightHistory", "US"],
    queryFn: () => api.getSignalLightHistory({ market: "US" }),
    enabled: group === "us",
    staleTime: 5 * 60 * 1000,
    placeholderData: keepPreviousData,
  });
  const usHistoryBySymbol = useMemo(() => {
    const map = new Map<string, SignalHistoryStock>();
    for (const s of usHistoryQ.data?.stocks ?? []) map.set(s.symbol, s);
    return map;
  }, [usHistoryQ.data]);
  const usMissingBySymbol = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const c of usHistoryQ.data?.coverage ?? []) {
      for (const sym of c.missing) {
        const arr = map.get(sym) ?? [];
        arr.push(c.date);
        map.set(sym, arr);
      }
    }
    for (const arr of map.values()) arr.sort();
    return map;
  }, [usHistoryQ.data]);


  // Taiwan signal lights （燈號 Phase 3): the same engine's light
  // for each watchlist stock, computed server-side from
  // completed Taiwan sessions only (getTwSignalLights). Its own
  // query and its own expansion state — the TW rows never share
  // entries with the US block above.
  const twSignalQ = useQuery({
    queryKey: ["twSignalLights"],
    queryFn: () => api.getTwSignalLights({}),
    enabled: group === "tw",
    staleTime: 5 * 60 * 1000,
    placeholderData: keepPreviousData,
    refetchInterval: 15 * 60 * 1000,
  });
  const twSignalBySymbol = useMemo(() => {
    const map = new Map<string, SignalStock>();
    for (const s of twSignalQ.data?.stocks ?? []) map.set(s.symbol, s);
    return map;
  }, [twSignalQ.data]);
  const [expandedTwLight, setExpandedTwLight] = useState<string | null>(null);

  // Taiwan stored 燈號 history — same read-only query, market TW.
  const twHistoryQ = useQuery({
    queryKey: ["signalLightHistory", "TW"],
    queryFn: () => api.getSignalLightHistory({ market: "TW" }),
    enabled: group === "tw",
    staleTime: 5 * 60 * 1000,
    placeholderData: keepPreviousData,
  });
  const twHistoryBySymbol = useMemo(() => {
    const map = new Map<string, SignalHistoryStock>();
    for (const s of twHistoryQ.data?.stocks ?? []) map.set(s.symbol, s);
    return map;
  }, [twHistoryQ.data]);
  const twMissingBySymbol = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const c of twHistoryQ.data?.coverage ?? []) {
      for (const sym of c.missing) {
        const arr = map.get(sym) ?? [];
        arr.push(c.date);
        map.set(sym, arr);
      }
    }
    for (const arr of map.values()) arr.sort();
    return map;
  }, [twHistoryQ.data]);


  // 標注 (added 2026-12-11): per-stock tags from the same two
  // daily scans — identical query keys, so React Query shares
  // one fetch with the definitions disclosures at the bottom of
  // this card (and with the 深入區's chart annotations below,
  // which read the same facts). Neither scan has a list section
  // of its own anymore (型態與背離 removed 2026-12-11; 支撐壓力
  // 與波動提醒's per-item list and per-stock levels table
  // removed 2026-12-11): this column and the focus chart are
  // their only surfaces.
  const patternScanQ = useQuery({
    queryKey: ["patternScan"],
    queryFn: () => api.getPatternScan({}),
    staleTime: 5 * 60 * 1000,
    placeholderData: keepPreviousData,
    refetchInterval: 15 * 60 * 1000,
  });
  const srVolScanQ = useQuery({
    queryKey: ["srVolScan"],
    queryFn: () => api.getSrVolScan({}),
    staleTime: 5 * 60 * 1000,
    placeholderData: keepPreviousData,
    refetchInterval: 15 * 60 * 1000,
  });
  const annoBySymbol = useMemo(() => {
    const map = new Map<string, AnnoTagItem[]>();
    const push = (symbol: string, item: AnnoTagItem) => {
      const arr = map.get(symbol) ?? [];
      arr.push(item);
      map.set(symbol, arr);
    };
    for (const s of patternScanQ.data?.signals ?? []) {
      push(s.symbol, {
        label: PATTERN_KIND_INFO[s.kind]?.label ?? s.kind,
        group:
          s.category === "divergence"
            ? "divergence"
            : s.category === "volume"
              ? "volume"
              : "pattern",
        date: s.date,
      });
    }
    for (const s of srVolScanQ.data?.signals ?? []) {
      push(s.symbol, {
        label: SR_VOL_KIND_LABEL[s.kind] ?? s.kind,
        group: s.category === "sr" ? "sr" : "volatility",
        date: s.date,
      });
    }
    return map;
  }, [patternScanQ.data, srVolScanQ.data]);
  const srLevelsBySymbol = useMemo(() => {
    const map = new Map<
      string,
      { support: number | null; resistance: number | null }
    >();
    for (const s of srVolScanQ.data?.stocks ?? []) {
      map.set(s.symbol, {
        support: s.support?.price ?? null,
        resistance: s.resistance?.price ?? null,
      });
    }
    return map;
  }, [srVolScanQ.data]);
  const annoLoading =
    (patternScanQ.isLoading && patternScanQ.data == null) ||
    (srVolScanQ.isLoading && srVolScanQ.data == null);

  const idx = ledger?.indexQuote ?? null;
  const live = idx != null;
  const indexTradeDate = idx?.tradeDate ?? "";

  // One row per watchlist stock: live price /
  // change from the same MIS quotes the rest of the site uses; a
  // missing quote shows — with the row kept (never a frozen snapshot
  // value). isHeld marks the 16 real holdings (either broker
  // account); the other 16 are 觀察 only, exactly as the 深入區
  // labels them.
  const rows = WATCHLIST.map((w) => {
    const q = quotesBySymbol.get(w.code);
    const snap = SNAPSHOT_HOLDINGS.find((h) => h.code === w.code);
    return {
      code: w.code,
      name: w.name,
      cat: snap?.cat ?? w.cat ?? "個股",
      price: q?.latest ?? null,
      chg: q?.changePct ?? null,
      priceNote:
        q?.latest != null &&
        q.tradeDate !== "" &&
        indexTradeDate !== "" &&
        q.tradeDate < indexTradeDate
          ? `${q.tradeDate.slice(5).replace("-", "/")} ${q.tradeTime.slice(0, 5)}・上一筆`
          : null,
      isHeld:
        REAL_HOLDINGS_1[w.code] != null || REAL_HOLDINGS_2[w.code] != null,
    };
  });

  // Same sorting control as the 持股 tables: default watchlist
  // order, or by daily change high→low / low→high.
  const [sort, setSort] = useState<"default" | "desc" | "asc">("default");
  const visible =
    sort === "default"
      ? rows
      : rows
          .slice()
          .sort((a, b) =>
            sort === "desc"
              ? (b.chg ?? -Infinity) - (a.chg ?? -Infinity)
              : (a.chg ?? Infinity) - (b.chg ?? Infinity),
          );

  // US rows: the 11 names always render (a missing quote shows —
  // with the row kept, same rule as the Taiwan table); the page's
  // 漲跌幅 sort applies to this block too.
  const usRows = US_WATCHLIST.map((w) => {
    const q = usBySymbol.get(w.code);
    return {
      code: w.code,
      name: w.name,
      cat: w.cat,
      price: q?.close ?? null,
      chg: q?.changePct ?? null,
      date: q?.date ?? "",
      statusLabel: q ? INTL_STATUS_LABEL[q.status] : null,
    };
  });
  const usVisible =
    sort === "default"
      ? usRows
      : usRows
          .slice()
          .sort((a, b) =>
            sort === "desc"
              ? (b.chg ?? -Infinity) - (a.chg ?? -Infinity)
              : (a.chg ?? Infinity) - (b.chg ?? Infinity),
          );
  const usLoading = usQuery.isLoading && usQuery.data == null;
  const usMissing = !usLoading && (usQuery.data?.stocks.length ?? 0) === 0;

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
        {/* Functional group switcher: sticky under the top bar so
            it stays reachable while scrolling; horizontally
            scrollable on phones. The quote bar above it and the
            深入區 below the summary never switch. */}
        <nav
          className="watchlist-groupbar"
          aria-label="觀察名單分類"
          ref={groupBarRef}
        >
          {WATCHLIST_GROUPS.map((g) => (
            <button
              key={g.key}
              type="button"
              className={group === g.key ? "on" : ""}
              aria-pressed={group === g.key}
              onClick={() => selectGroup(g.key)}
            >
              {g.label}
            </button>
          ))}
        </nav>
        {/* The 漲跌幅 sort applies to both summary groups, so it
            sits resident under the group bar instead of inside
            the Taiwan card's head. */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            flexWrap: "wrap",
            marginBottom: 12,
          }}
        >
          <div
            className="seg segwrap compact wl-sort"
            role="group"
            aria-label="觀察名單排序"
            style={{ marginBottom: 0 }}
          >
            <button
              type="button"
              className={sort === "default" ? "on" : ""}
              aria-pressed={sort === "default"}
              onClick={() => setSort("default")}
            >
              預設順序
            </button>
            <button
              type="button"
              className={sort === "desc" ? "on" : ""}
              aria-pressed={sort === "desc"}
              onClick={() => setSort("desc")}
            >
              漲跌幅 高→低
            </button>
            <button
              type="button"
              className={sort === "asc" ? "on" : ""}
              aria-pressed={sort === "asc"}
              onClick={() => setSort("asc")}
            >
              漲跌幅 低→高
            </button>
          </div>
          <span className="sub" style={{ margin: 0 }}>
            美股觀察跟隨同一排序
          </span>
        </div>
        {group === "tw" && (
        <section
          className="card wl-section"
          id="watchlist-summary"
          ref={summaryRef}
          aria-label="觀察名單"
        >
          <div className="wl-head">
          <h2>
            觀察名單{" "}
            <span className="mode-badge real">{WATCHLIST.length} 檔觀察股</span>
            <InfoTip text={`${WATCHLIST.length} 檔觀察股：${SNAPSHOT_HOLDINGS.length} 檔持有（帳號一＋帳號二兩帳戶，明細見持股頁）加上 ${WATCHLIST.length - SNAPSHOT_HOLDINGS.length} 檔自選觀察股（${WATCHLIST.filter((w) => !SNAPSHOT_HOLDINGS.some((h) => h.code === w.code)).map((w) => w.name).join("、")}，未持有真實部位）。觀察名單主要用於看行情與研究；口訣模擬帳戶的自選股池子即為觀察名單（${SNAPSHOT_HOLDINGS.length} 檔核心以外任選最多 10 檔，含 ETF；名單增減時池子跟著變），其餘模擬交易的可交易範圍維持原 21 檔。最新價與漲跌幅為證交所即時行情，隨行情更新；點任一檔（整列、標籤或支撐壓力價位）在本頁下方展開該檔深入區深度追蹤，再點一次收起；開啟本頁只顯示摘要、不自動展開，全站搜尋、持股與排行頁帶著指定標的跳轉過來則直接展開該檔深入區。下週預測欄是方法6・週期望值套用到個股：各股用自己的收盤價組成週線，過去 3 個月／6 個月的平均週漲幅為下週期望值，±0.3% 判偏漲／偏跌／持平，不鎖定；結果存入資料庫快照，最新交易日與窗口參數沒變時直接用存好的、不重算，收盤後由背景批次算好；樣本不足的窗口顯示「資料不足」。燈號欄與美股同一套燈號引擎 v1（日線來源：上市標的證交所 STOCK_DAY 官方日線，上櫃標的 Yahoo Finance）：每天台股收盤後計算一次（14:05 更新），當天不變，基準日為台股交易日；點燈號可展開逐條條件。抄底觀察是觀察旗標，不是買進訊號。標注欄是同一批每日掃描（型態與背離、支撐壓力與波動提醒）在該檔的目前結果：型態／背離／波動小標籤，點任一標籤展開下方深入區，在該檔 K 線圖上看同樣的標注畫在圖上；最近支撐、壓力價位列在最新價右邊同一行，同樣可點展開深入區；只標示事實，不提供買賣建議。`} />
          </h2>
          </div>
          <p className="sub wl-sub">
            {SNAPSHOT_HOLDINGS.length} 檔持有＋
            {WATCHLIST.length - SNAPSHOT_HOLDINGS.length}{" "}
            檔自選觀察股・最新價與漲跌幅隨即時行情更新・點台股列在下方展開深入區（再點一次收起），美股只有摘要；下週預測、燈號、標注的算法說明見標題旁 ⓘ。
          </p>
          <SignalCoverageLine data={twHistoryQ.data} />
          <SignalStatusLine
            marketLabel="台股"
            data={twSignalQ.data}
            isError={twSignalQ.isError}
            isFetching={twSignalQ.isFetching}
            onRetry={() => void twSignalQ.refetch()}
          />
          <div className="mkt-scroll">
          <table className="hold wl-table">
            <thead className="band-real">
              <tr>
                <th>代號／名稱</th>
                <th className="r">{live ? "最新價" : "收盤價"}</th>
                <th className="r">漲跌幅</th>
                <th className="r">下週預測（週期望值）</th>
                <th className="r">燈號</th>
                <th className="r wl-anno-h">標注</th>
                <th className="r">狀態</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((r) => {
                const sig = twSignalBySymbol.get(r.code);
                const expanded = expandedTwLight === r.code;
                const selected = selectedCode === r.code;
                return (
                <Fragment key={r.code}>
                <tr
                  className={`wl-clickable${selected ? " wl-selected" : ""}`}
                  onClick={rowClick(r.code)}
                >
                  <td className="wl-stock-cell">
                    <button
                      type="button"
                      className="stock-link wl-stock"
                      aria-pressed={selected}
                      aria-label={`${r.code} ${r.name}・${selected ? "收起深入區" : "在下方展開深入區"}`}
                      onClick={() => onToggleDetail(r.code)}
                    >
                      <span className="num wl-stock-code">{r.code}</span>
                      <span className="wl-stock-name">{r.name}</span>
                      <span className="wl-cat wl-stock-cat">{r.cat}</span>
                    </button>
                    {selected ? (
                      <span className="tag ok wl-selected-tag">深入區</span>
                    ) : null}
                  </td>
                  <td className="r num wl-price">
                    <span className="wl-price-line">
                      <span>{r.price != null ? fmtPrice(r.price) : "—"}</span>
                      <SrLevelsInline
                        support={srLevelsBySymbol.get(r.code)?.support ?? null}
                        resistance={srLevelsBySymbol.get(r.code)?.resistance ?? null}
                        code={r.code}
                        name={r.name}
                        selected={selected}
                        onGoDetail={onToggleDetail}
                      />
                    </span>
                    {r.priceNote ? (
                      <span
                        style={{
                          display: "block",
                          fontSize: 10.5,
                          fontWeight: 400,
                        }}
                      >
                        {r.priceNote}
                      </span>
                    ) : null}
                  </td>
                  <td className={`r num wl-chg ${chgCls(r.chg)}`}>
                    {arrow(r.chg)}
                    {fmtPct(r.chg ?? null)}
                  </td>
                  <td className="r">
                    <WeeklyForecastCell
                      entry={weeklyBySymbol.get(r.code)}
                      loading={weeklyQ.isLoading}
                      small
                    />
                  </td>
                  <td className="r">
                    <SignalLightCell
                      entry={sig}
                      loading={twSignalQ.isLoading}
                      expanded={expanded}
                      market="tw"
                      onToggle={() =>
                        setExpandedTwLight(expanded ? null : r.code)
                      }
                    />
                  </td>
                  <td className="r wl-anno-c">
                    <AnnoTagsCell
                      items={annoBySymbol.get(r.code) ?? []}
                      loading={annoLoading}
                      code={r.code}
                      name={r.name}
                      selected={selected}
                      onGoDetail={onToggleDetail}
                    />
                  </td>
                  <td className="r">
                    {r.isHeld ? (
                      <span className="tag ok">持有</span>
                    ) : (
                      <span className="tag mid">觀察</span>
                    )}
                  </td>
                </tr>
                {expanded && sig && sig.light !== "insufficient" ? (
                  <tr className="wl-detail">
                    <td colSpan={7}>
                      <SignalLightDetail
                        entry={sig}
                        market="tw"
                        history={twHistoryBySymbol.get(r.code) ?? null}
                        missingDates={twMissingBySymbol.get(r.code) ?? []}
                        historyLoading={twHistoryQ.isLoading}
                      />
                    </td>
                  </tr>
                ) : null}
                </Fragment>
                );
              })}
            </tbody>
          </table>
          </div>
          {/* Phone width: the seven-column table (with the 下週預測
              column) cannot fit the card without crushing the name /
              漲跌幅 text mid-token, so each stock becomes a stacked
              card instead — same pattern as the 排行 page's market
              table (.mkt-cards). */}
          <div className="mkt-cards wl-cards">
            {visible.map((r) => {
              const sig = twSignalBySymbol.get(r.code);
              const expanded = expandedTwLight === r.code;
              const selected = selectedCode === r.code;
              return (
              <div
                className={`mkt-card wl-clickable${selected ? " wl-selected" : ""}`}
                key={r.code}
                onClick={rowClick(r.code)}
              >
                <div className="mkt-card-head">
                  <button
                    type="button"
                    className="mkt-card-name wl-stock"
                    aria-pressed={selected}
                    aria-label={`${r.code} ${r.name}・${selected ? "收起深入區" : "在下方展開深入區"}`}
                    onClick={() => onToggleDetail(r.code)}
                  >
                    <span className="num wl-stock-code">{r.code}</span>
                    <span className="wl-stock-name">{r.name}</span>
                    <span className="wl-cat wl-stock-cat">{r.cat}</span>
                  </button>
                  {selected ? (
                    <span className="tag ok">深入區</span>
                  ) : null}
                  {r.isHeld ? (
                    <span className="tag ok">持有</span>
                  ) : (
                    <span className="tag mid">觀察</span>
                  )}
                </div>
                <div className="mkt-card-main">
                  <span className="num mkt-card-price">
                    {r.price != null ? fmtPrice(r.price) : "—"}
                  </span>
                  <SrLevelsInline
                    support={srLevelsBySymbol.get(r.code)?.support ?? null}
                    resistance={srLevelsBySymbol.get(r.code)?.resistance ?? null}
                    code={r.code}
                    name={r.name}
                    selected={selected}
                    onGoDetail={onToggleDetail}
                  />
                  <span className={`num ${chgCls(r.chg)}`}>
                    {arrow(r.chg)}
                    {fmtPct(r.chg ?? null)}
                  </span>
                  {r.priceNote ? (
                    <span style={{ fontSize: 10.5, color: "var(--dim)" }}>
                      {r.priceNote}
                    </span>
                  ) : null}
                </div>
                <div className="mkt-card-sub">
                  <div>
                    <span className="mkt-lab">下週預測（週期望值）</span>
                    <WeeklyForecastCell
                      entry={weeklyBySymbol.get(r.code)}
                      loading={weeklyQ.isLoading}
                      small
                    />
                  </div>
                  <div>
                    <span className="mkt-lab">燈號</span>
                    <SignalLightCell
                      entry={sig}
                      loading={twSignalQ.isLoading}
                      expanded={expanded}
                      market="tw"
                      onToggle={() =>
                        setExpandedTwLight(expanded ? null : r.code)
                      }
                    />
                  </div>
                  <div className="wl-anno-wrap">
                    <AnnoTagsCell
                      items={annoBySymbol.get(r.code) ?? []}
                      loading={annoLoading}
                      code={r.code}
                      name={r.name}
                      selected={selected}
                      onGoDetail={onToggleDetail}
                    />
                  </div>
                </div>
                {expanded && sig && sig.light !== "insufficient" ? (
                  <SignalLightDetail
                        entry={sig}
                        market="tw"
                        history={twHistoryBySymbol.get(r.code) ?? null}
                        missingDates={twMissingBySymbol.get(r.code) ?? []}
                        historyLoading={twHistoryQ.isLoading}
                      />
                ) : null}
              </div>
              );
            })}
          </div>
          {/* 型態／背離／量價異常的 17 種定義說明 (added
              2026-12-11; collapsed 2026-12-11 per user request):
              the scan's per-item results live in each row's 標注
              column above (and on the 深入區 chart below), so the
              standalone list section that used to sit below this
              card is gone; only the definitions stay, folded into
              this disclosure at the bottom of the stock block. */}
          <PatternDefsDisclosure />
          {/* 支撐壓力與波動提醒的 7 種定義與門檻說明 (added
              2026-12-11; collapsed 2026-12-11 per user request):
              the scan's per-item results live in each row's
              標注 column above and each stock's nearest
              support / resistance sits to the right of its
              price on the same line (and in the 深入區), so the
              standalone list section + levels table that used
              to sit below this card are gone; only the
              definitions stay, folded into this disclosure at
              the bottom of the stock block. */}
          <SrVolDefsDisclosure />
        </section>
        )}

        {/* US watchlist (added 2026-12-08; BIIB / FTNT added
            2026-12-09; QQQ added 2026-12-14): 14 US-listed names — Yahoo Finance daily
            bars in USD, the same source as the international
            indices. Not part of the Taiwan watchlist: no 深入區
            click-through (US rows never expand a detail), no
            mantra / sim / strategy scope. The
            燈號 column (Phase 1, 2026-12-09) is the signal-light
            engine's per-stock light; the Taiwan table above has
            its own 燈號 column since Phase 3 (2026-12-10). */}
        {group === "us" && (
        <section className="card wl-section" id="us-watchlist" aria-label="美股觀察名單">
          <div className="wl-head">
          <h2>
            美股觀察{" "}
            <span className="mode-badge real">{US_WATCHLIST.length} 檔・美元計價</span>
            <InfoTip text="${US_WATCHLIST.length} 檔美股觀察股：NVIDIA 輝達、Alphabet（Google）、高通 Qualcomm、微軟 Microsoft、蘋果 Apple、亞馬遜 Amazon、Meta、特斯拉 Tesla、超微 AMD、博通 Broadcom、台積電 ADR（2026-12-08 加入），百健 Biogen、飛塔 Fortinet（2026-12-09 加入），以及 Invesco QQQ（Nasdaq-100 ETF，2026-12-14 加入）。報價來源 Yahoo Finance 日線（與國際指數同一來源），價格為美元；狀態依美東時間判斷（上一交易日收盤／盤中暫值／當日收盤）。下週預測欄與台股同一套方法6・週期望值：各股用自己的 Yahoo 日線收盤組成週線，過去 3 個月／6 個月的平均週漲幅為下週期望值，±0.3% 判偏漲／偏跌／持平，不鎖定；結果存入資料庫快照，美股最新交易日與窗口參數沒變時直接用存好的、不重算，每天早上由背景批次在美股收盤後算好；樣本不足的窗口顯示「資料不足」。燈號欄是燈號引擎 v1（與台股共用同一套規則，只用日線 OHLCV 與 MA／RSI／MACD／布林帶／KD 指標）：每天美股收盤後計算一次、當天不變，基準日為美東日期；點燈號可展開逐條條件。抄底觀察是觀察旗標，不是買進訊號。僅供觀察，不進模擬交易與口訣組合，也沒有深入區（點美股列不展開）；台股觀察名單不變（口訣自選池即觀察名單扣除 ${SNAPSHOT_HOLDINGS.length} 檔核心，其餘模擬交易維持 21 檔）。頁面開啟時每 15 分鐘自動更新。" />
          </h2>
          </div>
          <p className="sub wl-sub">
            美股 {US_WATCHLIST.length} 檔・最新價為美元・資料日期與狀態依美東時間標示；下週預測、燈號的算法說明見標題旁 ⓘ。台股表的標注欄（型態／支撐壓力掃描）只涵蓋台股，美股不列。
          </p>
          <SignalCoverageLine data={usHistoryQ.data} />
          <SignalStatusLine
            marketLabel="美股"
            data={signalQ.data}
            isError={signalQ.isError}
            isFetching={signalQ.isFetching}
            onRetry={() => void signalQ.refetch()}
          />
          {usLoading ? (
            <p style={{ fontSize: 14 }}>美股報價載入中…</p>
          ) : (
            <>
            <div className="mkt-scroll">
            <table className="hold wl-table wl-table-us">
              <thead className="band-real">
                <tr>
                  <th>代號／名稱</th>
                  <th className="r">最新價（US$）</th>
                  <th className="r">漲跌幅</th>
                  <th className="r">下週預測（週期望值）</th>
                  <th className="r">燈號</th>
                  <th className="r">狀態</th>
                </tr>
              </thead>
              <tbody>
                {usVisible.map((r) => {
                  const sig = signalBySymbol.get(r.code);
                  const expanded = expandedLight === r.code;
                  return (
                  <Fragment key={r.code}>
                  <tr>
                    <td className="wl-stock-cell">
                      <span className="wl-stock">
                        <span className="num wl-stock-code">{r.code}</span>
                        <span className="wl-stock-name">{r.name}</span>
                        <span className="wl-cat wl-stock-cat">{r.cat}</span>
                      </span>
                    </td>
                    <td className="r num wl-price">
                      {r.price != null ? fmtPrice(r.price) : "—"}
                    </td>
                    <td className={`r num ${chgCls(r.chg)}`}>
                      {arrow(r.chg)}
                      {fmtPct(r.chg ?? null)}
                    </td>
                    <td className="r">
                      <WeeklyForecastCell
                        entry={usWeeklyBySymbol.get(r.code)}
                        loading={usWeeklyQ.isLoading}
                        small
                      />
                    </td>
                    <td className="r">
                      <SignalLightCell
                        entry={sig}
                        loading={signalQ.isLoading}
                        expanded={expanded}
                        onToggle={() =>
                          setExpandedLight(expanded ? null : r.code)
                        }
                      />
                    </td>
                    <td className="r">
                      {r.statusLabel ? (
                        <span className="tag mid">{r.statusLabel}</span>
                      ) : (
                        "—"
                      )}
                      {r.date ? (
                        <span
                          style={{
                            display: "block",
                            fontSize: 10.5,
                            fontWeight: 400,
                          }}
                        >
                          {r.date.slice(5).replace("-", "/")}
                        </span>
                      ) : null}
                    </td>
                  </tr>
                  {expanded && sig && sig.light !== "insufficient" ? (
                    <tr className="wl-detail">
                      <td colSpan={6}>
                        <SignalLightDetail
                        entry={sig}
                        history={usHistoryBySymbol.get(r.code) ?? null}
                        missingDates={usMissingBySymbol.get(r.code) ?? []}
                        historyLoading={usHistoryQ.isLoading}
                      />
                      </td>
                    </tr>
                  ) : null}
                  </Fragment>
                  );
                })}
              </tbody>
            </table>
            </div>
            {/* Phone width: stacked cards, same pattern as the
                Taiwan table above. */}
            <div className="mkt-cards wl-cards">
              {usVisible.map((r) => {
                const sig = signalBySymbol.get(r.code);
                const expanded = expandedLight === r.code;
                return (
                <div className="mkt-card" key={r.code}>
                  <div className="mkt-card-head">
                    <span className="wl-stock" style={{ flex: 1 }}>
                      <span className="num wl-stock-code">{r.code}</span>
                      <span className="wl-stock-name">{r.name}</span>
                      <span className="wl-cat wl-stock-cat">{r.cat}</span>
                    </span>
                    {r.statusLabel ? (
                      <span className="tag mid">{r.statusLabel}</span>
                    ) : null}
                  </div>
                  <div className="mkt-card-main">
                    <span className="num mkt-card-price">
                      {r.price != null ? fmtPrice(r.price) : "—"}
                    </span>
                    <span className={`num ${chgCls(r.chg)}`}>
                      {arrow(r.chg)}
                      {fmtPct(r.chg ?? null)}
                    </span>
                    {r.date ? (
                      <span style={{ fontSize: 10.5, color: "var(--dim)" }}>
                        資料日期 {r.date.slice(5).replace("-", "/")}
                      </span>
                    ) : null}
                  </div>
                  <div className="mkt-card-sub">
                    <div>
                      <span className="mkt-lab">下週預測（週期望值）</span>
                      <WeeklyForecastCell
                        entry={usWeeklyBySymbol.get(r.code)}
                        loading={usWeeklyQ.isLoading}
                        small
                      />
                    </div>
                    <div>
                      <span className="mkt-lab">燈號</span>
                      <SignalLightCell
                        entry={sig}
                        loading={signalQ.isLoading}
                        expanded={expanded}
                        onToggle={() =>
                          setExpandedLight(expanded ? null : r.code)
                        }
                      />
                    </div>
                  </div>
                  {expanded && sig && sig.light !== "insufficient" ? (
                    <SignalLightDetail
                        entry={sig}
                        history={usHistoryBySymbol.get(r.code) ?? null}
                        missingDates={usMissingBySymbol.get(r.code) ?? []}
                        historyLoading={usHistoryQ.isLoading}
                      />
                  ) : null}
                </div>
                );
              })}
            </div>
            </>
          )}
          {usMissing ? (
            <p className="sub" style={{ marginTop: 8 }}>
              美股報價暫時無法取得（Yahoo Finance 無回應），稍後會自動再試。
            </p>
          ) : null}
        </section>
        )}
      </div>

      {/* 篩選加入的觀察股 (2026-12-13): candidates added from the
          排行頁選股篩選； renders nothing until the first candidate
          is added. */}
      <WatchlistAdditionsSection />

      {/* 深入區 (merged from the old 專注 page, 2026-12-12): below
          whichever summary group is showing (it belongs to
          neither group, so switching 台股摘要／美股摘要 never
          closes it), rendered only after a Taiwan stock is
          selected —
          opening the page shows the summary alone and loads no
          detail data. The header stays sticky while scrolling the
          detail so 回到摘要 / 收起 are always in reach; the lazy
          detail chunk suspends inside this zone only, never
          blanking the summary above. */}
      {selectedCode && (
        <div
          className="wl-detail-zone"
          id="watchlist-detail"
          ref={detailRef}
          aria-label={`${selectedCode} ${selectedName} 深入區`}
        >
          <div className="wl-detail-head">
            <button
              type="button"
              className="wl-detail-back"
              onClick={backToSummary}
            >
              ↑ 回到摘要
            </button>
            <span className="wl-detail-title">
              深入區・<span className="num">{selectedCode}</span>{" "}
              {selectedName}
            </span>
            <button
              type="button"
              className="refresh-btn"
              aria-label="收起深入區"
              onClick={closeDetail}
            >
              收起 ✕
            </button>
          </div>
          <Suspense
            fallback={
              <section className="card" aria-label="深入區載入中">
                <p style={{ fontSize: 14 }}>
                  深入區載入中…（{selectedCode} {selectedName}）
                </p>
              </section>
            }
          >
            {detail}
          </Suspense>
        </div>
      )}
    </div>
  );
}
