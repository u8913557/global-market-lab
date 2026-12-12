import { Fragment, useEffect, useState, type ReactNode } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";

export function useStockQuotes() {
  return useQuery({
    queryKey: ["holding-quotes"],
    queryFn: () => api.getHoldingQuotes({}),
  }).data;
}

export function fmtInt(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}

/** Stored labels drifted over time （方法一 vs 方法 1 vs 方法1）;
 *  normalize to 方法N so the same method reads the same everywhere. */
function normalizeMethodLabel(label: string): string {
  const cn: Record<string, string> = {
    一: "1", 二: "2", 三: "3", 四: "4",
    五: "5", 六: "6", 七: "7", 八: "8",
  };
  return label.replace(/方法\s*([一二三四五六七八0-9])/, (_m, d: string) =>
    `方法${cn[d] ?? d}`,
  );
}
export function fmtSigned(n: number): string {
  return (n > 0 ? "+" : n < 0 ? "−" : "") + fmtInt(Math.abs(n));
}

export function fmtPct(v: number | null | undefined, digits = 2): string {
  if (v == null) return "—";
  return (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toFixed(digits) + "%";
}

export function fmtPrice(n: number): string {
  return n.toLocaleString("en-US", {
    minimumFractionDigits: n % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  });
}

/** True when `d` falls inside the TWSE continuous-session window
 *  in Asia/Taipei: Monday–Friday, 09:00–13:30. Exchange holidays
 *  are not modelled — a poll inside the window on a holiday just
 *  re-reads the last session's values, which is harmless. Drives
 *  the 持股／觀察名單 auto-refresh and its "盤中自動更新" label. */
export function isTwMarketOpen(d: Date): boolean {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Taipei",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const wd = get("weekday");
  if (wd === "Sat" || wd === "Sun") return false;
  const minutes = Number(get("hour")) * 60 + Number(get("minute"));
  return minutes >= 9 * 60 && minutes <= 13 * 60 + 30;
}

export function chgCls(v: number | null | undefined): string {
  if (v == null || v === 0) return "flat";
  return v > 0 ? "up" : "down";
}

export function arrow(v: number | null | undefined): string {
  if (v == null || v === 0) return "";
  return v > 0 ? "▲ " : "▼ ";
}

/** Text-style link button that routes to another page of the app —
 *  used wherever a removed/duplicated block is replaced by a pointer
 *  to its one authoritative home. */
export function PageLink({
  label,
  onClick,
}: {
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      style={{
        background: "none",
        border: "none",
        color: "var(--accent)",
        cursor: "pointer",
        fontSize: 13.5,
        padding: 0,
        minHeight: 32,
        fontFamily: "inherit",
        fontWeight: 700,
        textAlign: "left",
      }}
    >
      {label}
    </button>
  );
}

/** Expandable row (ported interaction from the old dashboard). */
export function XRow({
  head,
  children,
  defaultOpen = false,
}: {
  head: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="xrow">
      <button
        className="xhead"
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {head}
        <span className="chev">{open ? "▴" : "▾"}</span>
      </button>
      {open && <div className="xbody">{children}</div>}
    </div>
  );
}

export type Mover = {
  code: string;
  name: string;
  close: number;
  change: number;
  changePct: number;
};

/** Favorites, stored on this device only. */
export function useFavorites(): {
  favs: Set<string>;
  toggle: (code: string) => void;
} {
  const [favs, setFavs] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem("taigu-favorites");
      return new Set(raw ? (JSON.parse(raw) as string[]) : []);
    } catch {
      return new Set();
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem("taigu-favorites", JSON.stringify([...favs]));
    } catch {
      // storage unavailable; favorites just won't persist
    }
  }, [favs]);
  const toggle = (code: string) =>
    setFavs((prev) => {
      const next = new Set(prev);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });
  return { favs, toggle };
}

export function FavStar({
  code,
  favs,
  toggle,
}: {
  code: string;
  favs: Set<string>;
  toggle: (code: string) => void;
}) {
  const on = favs.has(code);
  return (
    <button
      type="button"
      aria-label={on ? `將 ${code} 移出最愛` : `將 ${code} 加入最愛`}
      aria-pressed={on}
      onClick={(e) => {
        e.stopPropagation();
        toggle(code);
      }}
      style={{
        background: "none",
        border: "none",
        cursor: "pointer",
        fontSize: 17,
        lineHeight: 1,
        color: on ? "#e8b13c" : "#b7c1cb",
        minHeight: 32,
        minWidth: 32,
        flex: "none",
      }}
    >
      {on ? "★" : "☆"}
    </button>
  );
}

/** One ranked mover row with expandable detail + favorite star. */
export function MoverRow({
  m,
  rank,
  mode,
  indexPct,
  favs,
  toggleFav,
}: {
  m: Mover;
  rank: number;
  mode: "up" | "down";
  indexPct?: number | null;
  favs: Set<string>;
  toggleFav: (code: string) => void;
}) {
  const rel = indexPct != null ? m.changePct - indexPct : null;
  return (
    <XRow
      head={
        <>
          <span className={`rank-no ${mode === "up" ? "hot" : "cold"}`}>
            {rank}
          </span>
          <span>
            <span className="stk-name">{m.name}</span>{" "}
            <span className="stk-code">{m.code}</span>
          </span>
          <span className="stk-right">
            <span className="p num">{fmtPrice(m.close)}</span>
            <br />
            <span className={`c num ${chgCls(m.changePct)}`}>
              {arrow(m.changePct)}
              {fmtPct(m.changePct)}
            </span>
          </span>
          <FavStar code={m.code} favs={favs} toggle={toggleFav} />
        </>
      }
    >
      <table className="mini">
        <tbody>
          <tr>
            <th>漲跌</th>
            <td className={`r num ${chgCls(m.change)}`}>
              {fmtSigned(m.change)}
            </td>
            <th>漲跌幅</th>
            <td className={`r num ${chgCls(m.changePct)}`}>
              {fmtPct(m.changePct)}
            </td>
          </tr>
          {rel != null && (
            <tr>
              <th>相對大盤</th>
              <td className={`r num ${chgCls(rel)}`} colSpan={3}>
                {fmtPct(rel)}（個股漲跌幅 − 加權指數漲跌幅）
              </td>
            </tr>
          )}
        </tbody>
      </table>
      <p className="sub" style={{ marginTop: 6 }}>
        資料為最近完成交易日的官方收盤行情（證交所／櫃買中心公開資料）。
      </p>
    </XRow>
  );
}

/** Shared up-probability bar with the 45% / 55% call thresholds. */
export function ProbBar({
  probability,
  direction,
}: {
  probability: number;
  direction: string;
}) {
  return (
    <>
      <div
        className="prob-bar"
        role="img"
        aria-label={`上漲機率 ${probability.toFixed(1)}%，45% 以下偏跌、55% 以上偏漲`}
      >
        <div
          className={`prob-fill ${direction === "up" ? "up" : direction === "down" ? "down" : ""}`}
          style={{
            width: `${Math.min(100, Math.max(0, probability))}%`,
          }}
        />
        <div className="prob-mark" style={{ left: "45%" }} />
        <div className="prob-mark" style={{ left: "55%" }} />
      </div>
      <div className="prob-scale">
        <span>0%</span>
        <span>45% 偏跌門檻</span>
        <span>55% 偏漲門檻</span>
        <span>100%</span>
      </div>
    </>
  );
}

export function OutcomeTag({ outcome }: { outcome: string }) {
  if (outcome === "right")
    return <span className="tag ok">方向對</span>;
  if (outcome === "wrong") return <span className="tag bad">方向錯</span>;
  return <span className="tag mid">未明確判定</span>;
}

/** ⓘ tooltip carrying a card's source / methodology note, so cards no
 *  longer repeat a .sub source paragraph under every heading. */
export function InfoTip({ text, label }: { text: string; label?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="info-tip">
      <button
        type="button"
        aria-label={label ?? "資料來源與說明"}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        onBlur={() => window.setTimeout(() => setOpen(false), 150)}
      >
        i
      </button>
      {open && (
        <span className="tip-body" role="note">
          {text}
        </span>
      )}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Technical-indicator votes — ONE rendering shared by 成績 方法 3
// (the TAIEX eight-vote table) and the 深入區 (per-stock five-vote
// table). Same rows, same signal wording everywhere.
// ---------------------------------------------------------------------------

export type VoteRow = {
  name: string;
  value: string;
  signal: "up" | "down" | "flat";
};

export function VotesTable({ votes }: { votes: VoteRow[] }) {
  return (
    <table className="mini">
      <thead>
        <tr>
          <th>指標</th>
          <th>數值</th>
          <th>訊號</th>
        </tr>
      </thead>
      <tbody>
        {votes.map((v) => (
          <tr key={v.name}>
            <td>{v.name}</td>
            <td className="num">{v.value}</td>
            <td
              className={
                v.signal === "up" ? "up" : v.signal === "down" ? "down" : ""
              }
              style={{ fontWeight: 700 }}
            >
              {v.signal === "up" ? "偏漲" : v.signal === "down" ? "偏跌" : "中性"}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// ---------------------------------------------------------------------------
// Holdings table — ONE skeleton shared by the real brokerage holdings
// (mode="real", navy band) and the mantra simulation portfolio
// (mode="sim", gold band). The two never share rows or totals; the
// mode only changes the header band, the badge and which cost column
// is shown, so the two portfolios cannot be mistaken for each other.
// ---------------------------------------------------------------------------

export type HoldingRow = {
  code: string;
  name: string;
  cat?: string;
  shares: number;
  avgCost: number;
  price: number | null;
  /** Optional small label under the price — e.g. the data time of
   *  a stale (previous-session) price, so it is never mistaken for
   *  a live quote. */
  priceNote?: string | null;
  chg?: number | null;
  mv: number | null;
  pnl: number | null;
  pnlPct: number | null;
  /** 方法 6・個股週期望值 (per-stock weekly expectation): one entry
   *  per trailing window, in the same order as the server returns
   *  them. Absent when the column is not shown. */
  weekly?: WeeklyWindowView[];
};

// --- 方法 6・個股週期望值 (per-stock weekly expectation, added 2026-12-09) ---
// One cell of the weekly call for a single stock: one line per
// trailing window (3 個月 / 6 個月 by default), each showing the
// direction word and the expected weekly change. A window whose
// expectation is null (too few weekly changes) shows 資料不足 when
// every window is null, otherwise just that line.

export type WeeklyWindowView = {
  windowDays: number;
  expectedPct: number | null;
  direction: "up" | "down" | "flat" | null;
};

function shortWeeklyLabel(windowDays: number): string {
  if (windowDays === 60) return "3個月";
  if (windowDays === 120) return "6個月";
  return `${windowDays}日`;
}

function weeklyDirLabel(direction: "up" | "down" | "flat"): string {
  return direction === "up" ? "偏漲" : direction === "down" ? "偏跌" : "持平";
}

export function WeeklyExpectCell({
  windows,
  small,
}: {
  windows?: WeeklyWindowView[] | null;
  /** Quieter type for the two window lines — used by the
   *  觀察名單 page only (user request 2026-12-11); every other
   *  page keeps the default size. */
  small?: boolean;
}) {
  const lineSize = small ? 11 : 13;
  if (!windows || windows.length === 0) return <>—</>;
  if (windows.every((w) => w.expectedPct == null)) {
    return <span style={{ fontSize: small ? 11 : 12 }}>資料不足</span>;
  }
  return (
    <span className="num" style={{ fontSize: lineSize, lineHeight: 1.55 }}>
      {windows.map((w) => (
        <span
          key={w.windowDays}
          style={{ display: "block", whiteSpace: "nowrap" }}
        >
          {shortWeeklyLabel(w.windowDays)}{" "}
          {w.direction ? weeklyDirLabel(w.direction) : "—"}{" "}
          <span className={chgCls(w.expectedPct)}>
            {w.expectedPct != null ? fmtPct(w.expectedPct) : "—"}
          </span>
        </span>
      ))}
    </span>
  );
}

// ---------------------------------------------------------------------------
// US boards / sectors shared bits (added 2026-12-10) — the signal-light
// tag and the entry-shaped 方法6 cell the 排行 / 板塊 pages render
// next to each US row. The entry shape is the server's stockWeeklyOut
// ({ symbol, asOf, windows }); its windows match WeeklyWindowView,
// so the same cell renders both shapes. The expandable per-condition
// light breakdown lives on the 觀察名單 page.
// ---------------------------------------------------------------------------

export type UsLight =
  | "buy"
  | "watch"
  | "avoid"
  | "bottom_watch"
  | "insufficient";

export const US_LIGHT_LABEL: Record<UsLight, string> = {
  buy: "買進",
  watch: "觀望",
  avoid: "避開",
  bottom_watch: "抄底觀察",
  insufficient: "資料不足",
};

/** Tag classes for a signal light — the same mapping the 觀察名單
 *  page's SignalLightCell uses, so a light looks identical wherever
 *  it appears （排行 / 板塊）. */
export function usLightTagClass(light: string): string {
  if (light === "buy") return "tag good";
  if (light === "avoid") return "tag bad";
  if (light === "watch") return "tag mid";
  return "tag";
}

/** Compact read-only signal-light tag with its basis date （美東） —
 *  the 附加欄 form used by the 排行 and 板塊 pages; the expandable
 *  per-condition breakdown lives on the 觀察名單 page. The pill and
 *  the basis date sit on one line, matching the 觀察名單 page's
 *  SignalLightCell layout (user request 2026-12-11). */
export function UsLightTag({
  light,
  date,
}: {
  light: string;
  date?: string | null;
}) {
  return (
    <span
      style={{
        display: "inline-flex",
        flexDirection: "row",
        gap: 6,
        alignItems: "center",
      }}
    >
      <span className={usLightTagClass(light)}>
        {US_LIGHT_LABEL[light as UsLight] ?? light}
      </span>
      {date ? (
        <span
          style={{ fontSize: 10, color: "var(--dim)", whiteSpace: "nowrap" }}
        >
          基準日 {date.slice(5).replace("-", "/")}（美東）
        </span>
      ) : null}
    </span>
  );
}

/** USD traded-value formatting for the US boards ($30.1B / $850.5M). */
export function fmtUsdValue(v: number | null | undefined): string {
  if (v == null) return "—";
  if (Math.abs(v) >= 1e9) return `$${(v / 1e9).toFixed(1)}B`;
  if (Math.abs(v) >= 1e6) return `$${(v / 1e6).toFixed(1)}M`;
  return `$${fmtInt(v)}`;
}

export type StockWeeklyForecast = {
  symbol?: string;
  asOf?: string | null;
  windows: WeeklyWindowView[];
};

/** 方法6・下週預測 cell for one US row, from the server's
 *  per-stock weekly entry (null windows render 資料不足 per line). */
export function WeeklyForecastCell({
  entry,
  loading,
  small,
}: {
  entry?: StockWeeklyForecast | null;
  loading?: boolean;
  /** Quieter 11px type for the two window lines — used by the
   *  排行 and 板塊 pages; every other page keeps the default size. */
  small?: boolean;
}) {
  const lineSize = small ? 11 : 12.5;
  if (!entry) {
    return (
      <span style={{ fontSize: lineSize, color: "var(--dim)" }}>
        {loading ? "計算中…" : "—"}
      </span>
    );
  }
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 1 }}>
      {entry.windows.map((w) => {
        const short = shortWeeklyLabel(w.windowDays);
        if (w.expectedPct == null || w.direction == null) {
          return (
            <span
              key={w.windowDays}
              style={{ fontSize: lineSize, color: "var(--dim)", whiteSpace: "nowrap" }}
            >
              {short}・資料不足
            </span>
          );
        }
        const dirText = weeklyDirLabel(w.direction);
        const cls =
          w.direction === "up" ? "up" : w.direction === "down" ? "down" : "flat";
        return (
          <span
            key={w.windowDays}
            style={{ fontSize: lineSize, whiteSpace: "nowrap" }}
          >
            <span style={{ color: "var(--dim)" }}>{short}・</span>
            <span className={cls} style={{ fontWeight: 700 }}>
              {dirText}
            </span>{" "}
            <span className={`num ${cls}`}>{fmtPct(w.expectedPct)}</span>
          </span>
        );
      })}
    </div>
  );
}

export function HoldingsTable({
  mode,
  rows,
  priceLabel,
  footer,
  onPick,
  showWeekly,
  weeklyDupCodes,
}: {
  mode: "real" | "sim";
  rows: HoldingRow[];
  priceLabel: string;
  footer?: ReactNode;
  /** When given, each row's code/name becomes a button that opens
   *  that stock (the 持股 page routes it to the 觀察名單 深入區). */
  onPick?: (code: string) => void;
  /** 方法 6・個股週期望值 column (real mode only): when true, each
   *  row renders its `weekly` windows in an extra 下週預測 column
   *  after 漲跌幅. Callers that pass this must also add one matching
   *  cell to their `footer`. */
  showWeekly?: boolean;
  /** Codes whose full weekly forecast is already shown in an
   *  earlier table on the same page (the same code held in both
   *  accounts): their cell shows a one-line "same as above" note
   *  instead of repeating both forecast windows. */
  weeklyDupCodes?: Set<string>;
}) {
  const real = mode === "real";
  return (
    <table className="hold">
      <thead className={real ? "band-real" : "band-sim"}>
        <tr>
          <th>代號／名稱</th>
          {real && <th className="hide-m">類別</th>}
          <th className="r">{real ? "股數" : "成本"}</th>
          {real && <th className="r hide-m">平均成本</th>}
          <th className="r">{priceLabel}</th>
          {real && <th className="r">漲跌幅</th>}
          {real && showWeekly && <th className="r">下週預測</th>}
          {!real && <th className="r hide-m">股數</th>}
          <th className={real ? "r" : "r hide-m"}>市值</th>
          <th className="r">未實現損益</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((h) => (
          <tr key={h.code}>
            <td>
              {onPick ? (
                <button
                  type="button"
                  className="stock-link"
                  aria-label={`${h.code} ${h.name}・在觀察名單深入區開啟`}
                  onClick={() => onPick(h.code)}
                >
                  <span className="num">{h.code}</span>　{h.name}
                </button>
              ) : (
                <>
                  <span className="num">{h.code}</span>　{h.name}
                </>
              )}
            </td>
            {real && <td className="hide-m">{h.cat ?? ""}</td>}
            <td className="r num">
              {real ? fmtInt(h.shares) : fmtPrice(h.avgCost)}
            </td>
            {real && (
              <td className="r num hide-m">{fmtPrice(h.avgCost)}</td>
            )}
            <td className="r num">
              {h.price != null ? fmtPrice(h.price) : "—"}
              {h.priceNote ? (
                <span
                  style={{ display: "block", fontSize: 11.5, fontWeight: 400 }}
                >
                  {h.priceNote}
                </span>
              ) : null}
            </td>
            {real && (
              <td className={`r num ${chgCls(h.chg)}`}>
                {arrow(h.chg)}
                {fmtPct(h.chg ?? null)}
              </td>
            )}
            {real && showWeekly && (
              <td className="r">
                {weeklyDupCodes?.has(h.code) ? (
                  <span
                    style={{
                      fontSize: 12.5,
                      color: "var(--dim)",
                      whiteSpace: "nowrap",
                    }}
                  >
                    同帳號一・見上表
                  </span>
                ) : (
                  <WeeklyExpectCell windows={h.weekly} />
                )}
              </td>
            )}
            {!real && <td className="r num hide-m">{fmtInt(h.shares)}</td>}
            <td className={real ? "r num" : "r num hide-m"}>
              {h.mv != null ? fmtInt(h.mv) : "—"}
            </td>
            <td className={`r num ${chgCls(h.pnl)}`}>
              {h.pnl != null ? (
                <>
                  {fmtSigned(h.pnl)}
                  <span
                    style={{ display: "block", fontSize: 11.5, fontWeight: 400 }}
                  >
                    {fmtPct(h.pnlPct)}
                  </span>
                </>
              ) : (
                "—"
              )}
            </td>
          </tr>
        ))}
      </tbody>
      {footer}
    </table>
  );
}

// ---------------------------------------------------------------------------
// International indices — the live card on the 今日 page
// (getUsMarket data). The 日報 page no longer renders this card: it
// showed the same numbers as 今日， so the report now carries
// only a one-line direction summary of its stored snapshot plus a
// pointer to 今日 (see report.tsx). The `snapshot` prop remains for
// read-only rendering of stored rows when a caller needs it.
// Each group (美股 / 日韓） carries ONE labeled data date:
// the group's rows must share it; when they don't, the header says so
// instead of silently mixing dates.
// ---------------------------------------------------------------------------

export type IntlRow = {
  name: string;
  group: "us" | "asia";
  date: string;
  close: number;
  changePct: number;
  /** Live rows only: display-only indices (費城半導體) are shown
   *  for reference but never counted in a prediction average. */
  displayOnly?: boolean;
  /** Live rows only: session status of the bar, judged server-side
   *  in the exchange's own timezone. Snapshot rows omit it. */
  status?: "prev_close" | "intraday" | "closed_today" | null;
  corr?: number | null;
  sameDirRate?: number | null;
  corrSamples?: number;
};

export const INTL_STATUS_LABEL: Record<
  "prev_close" | "intraday" | "closed_today",
  string
> = {
  prev_close: "上一交易日收盤",
  intraday: "盤中暫值",
  closed_today: "當日收盤",
};

// One status label for a group when its rows agree; null when the
// rows carry no status (stored snapshots) — mixed statuses are
// labeled per row instead.
function groupStatusLabel(rows: IntlRow[]): string | null {
  const statuses = [
    ...new Set(rows.map((r) => r.status).filter((s) => s != null)),
  ];
  if (statuses.length === 0) return null;
  if (statuses.length === 1) {
    const only = statuses[0];
    return only ? INTL_STATUS_LABEL[only] : null;
  }
  return "各指數狀態不同（見各列）";
}

const INTL_GROUPS: Array<{ key: "us" | "asia"; title: string; hint: string }> = [
  {
    key: "us",
    title: "美股隔夜",
    hint: "台灣時間凌晨收盤，直接影響台股開盤氣氛",
  },
  {
    key: "asia",
    title: "日韓早盤",
    hint: "08:00（台北時間）開盤，比台股早一小時，開盤前先行指標",
  },
];

function groupDateLabel(rows: IntlRow[]): string {
  const dates = [...new Set(rows.map((r) => r.date))];
  return dates.length === 1 ? (dates[0] ?? "") : "各指數日期不同（見各列）";
}

export function IntlIndicesCard({
  onGoScores,
  preview,
  snapshot,
}: {
  onGoScores?: () => void;
  preview?: ApiResponse<typeof api, "getPredictionPreview"> | undefined;
  /** Stored snapshot rows (daily report). When given, the card is a
   *  read-only rendering of those rows — no live query, no signals. */
  snapshot?: IntlRow[];
}) {
  const live = useQuery({
    queryKey: ["usMarket"],
    queryFn: () => api.getUsMarket({}),
    staleTime: 5 * 60 * 1000,
    // Keep the previous indices on screen during a refetch; the new
    // payload swaps in when it lands instead of blanking the card.
    placeholderData: keepPreviousData,
    // Keep an open page current: JP/KR sessions run while the user
    // may be looking at the card, so refetch every 15 minutes (the
    // 更新行情 button also invalidates this query).
    refetchInterval: 15 * 60 * 1000,
    enabled: snapshot == null,
  });
  const indices: IntlRow[] =
    snapshot ??
    (live.data?.indices ?? []).map((i) => ({
      name: i.name,
      group: i.group,
      date: i.date,
      close: i.close,
      changePct: i.changePct,
      displayOnly: i.displayOnly,
      status: i.status,
      corr: i.corr,
      sameDirRate: i.sameDirRate,
      corrSamples: i.corrSamples,
    }));
  const intlSignals = (preview?.signals ?? []).filter(
    (s) => s.name.includes("美股隔夜") || s.name.includes("日韓早盤"),
  );
  const loading = snapshot == null && live.isLoading;
  // Correlation with TAIEX is stated once, in the InfoTip, instead of
  // repeating an r / same-direction line under every index row.
  const corrSummary = indices
    .filter((i) => i.corr != null)
    .map(
      (i) =>
        `${i.name} r=${i.corr?.toFixed(2)}・同向 ${i.sameDirRate ?? "—"}%`,
    )
    .join("；");
  return (
    <section className="card" aria-label="國際指數">
      <h3>
        國際指數
        <InfoTip
          text={`美股大盤與日韓大盤指數（Yahoo Finance 日線）。與台股的連動以近 120 個配對交易日計算（美股配對次一台股交易日、日韓配對同日台股）${corrSummary ? `：${corrSummary}` : ""}。費城半導體僅供參考，不計入預測模型的美股平均。卡內美股與日韓各標示單一資料日期與狀態（上一交易日收盤／盤中暫值／當日收盤，依各交易所當地時間判斷）；頁面開啟時每 15 分鐘自動更新，也可用上方「更新行情」立即刷新。`}
        />
      </h3>
      {loading ? (
        <p style={{ fontSize: 14 }}>國際指數載入中…</p>
      ) : indices.length === 0 ? (
        <p style={{ fontSize: 14 }}>
          國際指數暫時無法取得，稍後會自動再試。
        </p>
      ) : (
        INTL_GROUPS.map((g) => {
          const rows = indices.filter((i) => i.group === g.key);
          if (rows.length === 0) return null;
          const statusLabel = groupStatusLabel(rows);
          const mixedStatus = statusLabel === "各指數狀態不同（見各列）";
          return (
            <div key={g.key} style={{ marginBottom: 10 }}>
              <div className="kv" style={{ marginBottom: 2 }}>
                <b>{g.title}</b>
                <span style={{ color: "var(--dim)", fontSize: 12.5 }}>
                  {" "}
                  — {g.hint}・資料日期：{groupDateLabel(rows)}
                  {statusLabel ? `・${statusLabel}` : ""}
                </span>
              </div>
              <table className="mini">
                <tbody>
                  {rows.map((i) => (
                    <tr key={i.name}>
                      <td>
                        <span className="stk-name">{i.name}</span>
                        {i.displayOnly ? (
                          <span className="div-note">僅供參考</span>
                        ) : null}
                        {mixedStatus && i.status ? (
                          <span className="div-note">
                            {i.date}・{INTL_STATUS_LABEL[i.status]}
                          </span>
                        ) : null}
                      </td>
                      <td className="r">
                        <span className="num">{fmtPrice(i.close)}</span>
                        <br />
                        <span className={`num ${chgCls(i.changePct)}`}>
                          {arrow(i.changePct)}
                          {fmtPct(i.changePct)}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        })
      )}
      {snapshot == null && intlSignals.length > 0 && (
        <p className="sub" style={{ marginTop: 8 }}>
          目前大盤預測試算的國際訊號貢獻：
          {intlSignals.map((s) => (
            <span key={s.name}>
              {" "}
              {s.name.split("（")[0]}
              <span
                className={`num ${s.adjustment > 0 ? "up" : s.adjustment < 0 ? "down" : ""}`}
              >
                {s.adjustment > 0 ? "+" : s.adjustment < 0 ? "−" : ""}
                {Math.abs(s.adjustment).toFixed(1)} 點
              </span>
              ；
            </span>
          ))}
        </p>
      )}
      {onGoScores && (
        <p style={{ marginTop: 6 }}>
          <PageLink
            label="這兩組指數已納入大盤預測模型（美股隔夜／日韓早盤訊號）→ 成績頁看鎖定紀錄"
            onClick={onGoScores}
          />
        </p>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Prediction snapshot — the read-only rendering of one day's five
// method calls + the previous session's verification, used by the
// 日報 page from its stored payload. The live hub lives on 成績；
// this component never recomputes anything.
// ---------------------------------------------------------------------------

export type PredictionSnapshotRow = {
  label: string;
  direction: string;
  probability: number | null;
  status: string;
  basis?: string;
};

export type VerifySnapshotRow = {
  label: string;
  direction: string;
  probability: number | null;
  actualChangePct: number | null;
  outcome: "right" | "wrong" | "unclear" | null;
};

function snapDirLabel(direction: string): string {
  return direction === "up"
    ? "偏漲"
    : direction === "down"
      ? "偏跌"
      : direction === "flat"
        ? "持平"
        : "—";
}

export function PredictionSnapshot({
  targetDate,
  predictions,
  yesterday,
  yesterdayDate,
}: {
  targetDate: string;
  predictions: PredictionSnapshotRow[];
  yesterday: VerifySnapshotRow[];
  yesterdayDate?: string;
}) {
  const [showBasis, setShowBasis] = useState(false);
  const hasBasis = predictions.some((p) => p.basis);
  // Yesterday: one row per method — 初估 and 定案 of the same method
  // used to be separate rows repeating the full method name and the
  // actual change. Group them; the 定案 outcome is the headline,
  // the 初估 outcome only shows when it differs.
  type VerifyGroup = {
    label: string;
    prelim: VerifySnapshotRow | null;
    final: VerifySnapshotRow | null;
    other: VerifySnapshotRow[];
  };
  const groups: VerifyGroup[] = [];
  for (const v of yesterday) {
    const kind = /（定案）/.test(v.label)
      ? "final"
      : /（初估）/.test(v.label)
        ? "prelim"
        : "other";
    const label = normalizeMethodLabel(
      v.label.replace(/（(?:定案|初估)）\s*$/, ""),
    );
    let g = groups.find((x) => x.label === label);
    if (!g) {
      g = { label, prelim: null, final: null, other: [] };
      groups.push(g);
    }
    if (kind === "final" && !g.final) g.final = v;
    else if (kind === "prelim" && !g.prelim) g.prelim = v;
    else g.other.push(v);
  }
  groups.sort((a, b) => {
    const n = (label: string) =>
      Number(/方法(\d)/.exec(label)?.[1] ?? 99);
    return n(a.label) - n(b.label);
  });
  const callText = (v: VerifySnapshotRow) =>
    `${snapDirLabel(v.direction)}${v.probability != null ? ` ${v.probability.toFixed(1)}%` : ""}`;
  const callCls = (v: VerifySnapshotRow) =>
    `num ${v.direction === "up" ? "up" : v.direction === "down" ? "down" : "flat"}`;
  return (
    <>
      <section className="card report-anchor" id="report-predictions" aria-label="今日預測">
        <h3>今日預測・各方法</h3>
        <p className="sub">
          目標日 {targetDate}・本日報收錄 {predictions.length} 種方法・定案於開盤前
          07:30 鎖定（成績頁為即時中樞，本區為產生當下的唯讀快照）
        </p>
        <table className="hold">
          <thead>
            <tr>
              <th>方法</th>
              <th>看法</th>
              <th className="hide-m">狀態</th>
            </tr>
          </thead>
          <tbody>
            {predictions.map((p) => (
              <Fragment key={p.label}>
                <tr>
                  <td>
                    <span className="stk-name">
                      {normalizeMethodLabel(p.label)}
                    </span>
                    <span className="lead-note only-m">{p.status}</span>
                  </td>
                  <td>
                    {p.probability != null ? (
                      <span
                        className={`num ${p.direction === "up" ? "up" : p.direction === "down" ? "down" : "flat"}`}
                        style={{ fontWeight: 900 }}
                      >
                        {snapDirLabel(p.direction)}・{p.probability.toFixed(1)}%
                      </span>
                    ) : (
                      <span style={{ color: "var(--dim)" }}>—</span>
                    )}
                  </td>
                  <td className="hide-m">
                    <span className="tag">{p.status}</span>
                  </td>
                </tr>
                {showBasis && p.basis && (
                  <tr key={`${p.label}-basis`} className="basis-row">
                    <td colSpan={3}>
                      <span className="basis-lab">依據</span>
                      {p.basis}
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
        {hasBasis && (
          <button
            type="button"
            className="report-toggle"
            aria-expanded={showBasis}
            onClick={() => setShowBasis((o) => !o)}
          >
            {showBasis ? "收合各方法依據 ▴" : "展開各方法依據 ▾"}
          </button>
        )}
      </section>

      <section className="card report-anchor" id="report-yesterday" aria-label="昨日驗收">
        <h3>昨日驗收</h3>
        <p className="sub">
          目標日 {yesterdayDate ?? "—"}・每法一列（初估／定案併列）・±0.3%
          為持平帶
        </p>
        {groups.length === 0 ? (
          <p style={{ fontSize: 14 }}>
            尚無已驗收的鎖定紀錄；第一個目標日收盤後，這裡會出現驗收結果。
          </p>
        ) : (
          <table className="hold">
            <thead>
              <tr>
                <th>方法</th>
                <th>預測</th>
                <th className="r">實際漲跌</th>
                <th className="r">驗收</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => {
                const main = g.final ?? g.prelim ?? g.other[0];
                if (!main) return null;
                const prelimDiffers =
                  g.prelim != null &&
                  g.final != null &&
                  g.prelim.outcome !== g.final.outcome;
                return (
                  <tr key={g.label}>
                    <td>{g.label}</td>
                    <td>
                      {g.prelim && g.final ? (
                        <>
                          <span className={callCls(g.prelim)} style={{ fontWeight: 700 }}>
                            初估 {callText(g.prelim)}
                          </span>
                          <span className="lead-note">
                            定案{" "}
                            <span className={callCls(g.final)} style={{ fontWeight: 700 }}>
                              {callText(g.final)}
                            </span>
                          </span>
                        </>
                      ) : (
                        <span className={callCls(main)} style={{ fontWeight: 700 }}>
                          {g.final ? "定案 " : g.prelim ? "初估 " : ""}
                          {callText(main)}
                        </span>
                      )}
                      {g.other.map((v, i) => (
                        <span key={i} className="lead-note">
                          <span className={callCls(v)}>{callText(v)}</span>
                        </span>
                      ))}
                    </td>
                    <td className={`r num ${chgCls(main.actualChangePct)}`}>
                      {fmtPct(main.actualChangePct)}
                    </td>
                    <td className="r">
                      {main.outcome ? (
                        <OutcomeTag outcome={main.outcome} />
                      ) : (
                        "—"
                      )}
                      {prelimDiffers && g.prelim?.outcome && (
                        <span className="lead-note">
                          初估 <OutcomeTag outcome={g.prelim.outcome} />
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}
/** Placeholder body for pages whose feature list has not landed yet. */
export function PendingPage({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="wrap">
      <section className="card">
        <h2>{title}</h2>
        <p className="sub">頁面結構已建立，功能清單陸續補上</p>
        {children ?? (
          <p style={{ fontSize: 14 }}>
            本頁的完整功能清單尚待補充，目前先保留頁面與導覽切換，不放任何未經確認的內容或數字。
          </p>
        )}
      </section>
    </div>
  );
}
