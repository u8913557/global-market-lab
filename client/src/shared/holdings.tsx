// shared/holdings — P3 自 shared.tsx 拆出（原檔改為 barrel，
// import 路徑不變）；本檔內容為原檔逐字搬移，行為不變。
import { ACCOUNT_1_LABEL } from "../account-labels";
import type { ReactNode } from "react";
import { arrow, chgCls, dirLabel, fmtInt, fmtMd, fmtPct, fmtPrice, fmtSigned } from "./format";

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
};

// ---------------------------------------------------------------------------
// Per-stock weekly forecast — 方法6・週期望值 applied to a single
// stock (its own closes grouped into Friday-close weeks; the mean
// weekly change over the 60- / 120-session windows is next week's
// expected change, called under the ±0.3% flat band). Computed live
// server-side by getStockWeeklyExpectations; a window whose history
// covers fewer than 4 weekly changes arrives as nulls and renders
// 資料不足. Shared by the 觀察名單 table and the real-holdings
// tables; the same stock shows the same forecast in both broker
// accounts because only its price history feeds the calculation.
// ---------------------------------------------------------------------------

export type WeeklyWindowForecast = {
  windowDays: number;
  label: string;
  weeksUsed: number;
  expectedPct: number | null;
  direction: "up" | "down" | "flat" | null;
};

export type StockWeeklyForecast = {
  symbol: string;
  asOf: string | null;
  windows: WeeklyWindowForecast[];
};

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
          基準日 {fmtMd(date)}（美東）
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

export function WeeklyForecastCell({
  entry,
  loading,
  small,
  inline,
}: {
  entry?: StockWeeklyForecast | null;
  loading?: boolean;
  /** Quieter type for the two window lines — used by the
   *  觀察名單 page only (user request 2026-12-11); every other
   *  page keeps the default size. */
  small?: boolean;
  /** Lay the two windows side by side on one line instead of
   *  stacking them — the phone holdings rows, where the forecast
   *  is a single labelled line under each stock. */
  inline?: boolean;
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
    <div
      style={
        inline
          ? { display: "flex", flexWrap: "wrap", gap: "1px 14px" }
          : { display: "flex", flexDirection: "column", gap: 1 }
      }
    >
      {entry.windows.map((w) => {
        const short =
          w.windowDays === 60
            ? "3個月"
            : w.windowDays === 120
              ? "6個月"
              : `${w.windowDays}日`;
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
        const dirText = dirLabel(w.direction);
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
  phoneFooter,
  onPick,
  weeklyBySymbol,
  weeklyLoading,
  weeklyDupCodes,
}: {
  mode: "real" | "sim";
  rows: HoldingRow[];
  priceLabel: string;
  footer?: ReactNode;
  /** Phone-width counterpart of the table footer (the totals
   *  row), rendered under the stacked per-stock rows. Callers
   *  that pass a table `footer` pass this too, so the totals
   *  stay visible when the table gives way to rows. */
  phoneFooter?: ReactNode;
  /** When given, each row's code/name becomes a button that opens
   *  that stock (the 持股 page routes it to the 觀察名單 深入區). */
  onPick?: (code: string) => void;
  /** When given, a 下週預測 column (per-stock 方法6・週期望值)
   *  is appended. Only the real-holdings tables pass this; the
   *  simulation tables render exactly as before without it. */
  weeklyBySymbol?: Map<string, StockWeeklyForecast>;
  weeklyLoading?: boolean;
  /** Codes whose full weekly forecast is already shown in an
   *  earlier table on the same page (the same code held in both
   *  broker accounts): their cell shows a one-line "same as
   *  above" note instead of repeating both forecast windows. */
  weeklyDupCodes?: Set<string>;
}) {
  const real = mode === "real";
  // Wide screens get the aligned table (its own horizontal scroll
  // wrapper + min-width, so headers like 未實現損益／下週預測 never
  // wrap character-by-character and the navy band stays one line
  // tall). At phone / narrow-tablet width the nine-column table
  // cannot fit without crushing, so each holding becomes a stacked
  // row instead (.hold-rows) — same pattern as the 觀察名單 cards.
  return (
    <>
    <div className="hold-scroll">
    <table
      className={`hold hold-table ${real ? "hold-real" : "hold-sim"}${
        weeklyBySymbol ? " hold-weekly" : ""
      }`}
    >
      <thead className={real ? "band-real" : "band-sim"}>
        <tr>
          <th>代號／名稱</th>
          {real && <th className="hide-m">類別</th>}
          <th className="r">{real ? "股數" : "成本"}</th>
          {real && <th className="r hide-m">平均成本</th>}
          <th className="r">{priceLabel}</th>
          {real && <th className="r">漲跌幅</th>}
          {!real && <th className="r hide-m">股數</th>}
          <th className={real ? "r" : "r hide-m"}>市值</th>
          <th className="r">未實現損益</th>
          {weeklyBySymbol && <th className="r">下週預測</th>}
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
            {weeklyBySymbol && (
              <td className="r">
                {weeklyDupCodes?.has(h.code) ? (
                  <span
                    style={{
                      fontSize: 12.5,
                      color: "var(--dim)",
                      whiteSpace: "nowrap",
                    }}
                  >
                    同{ACCOUNT_1_LABEL}・見上表
                  </span>
                ) : (
                  <WeeklyForecastCell
                    entry={weeklyBySymbol.get(h.code)}
                    loading={weeklyLoading}
                  />
                )}
              </td>
            )}
          </tr>
        ))}
      </tbody>
      {footer}
    </table>
    </div>
    <div className={`hold-rows ${real ? "hold-rows-real" : "hold-rows-sim"}`}>
      {rows.map((h) => (
        <div className="hold-row" key={h.code}>
          <div className="hold-row-head">
            {onPick ? (
              <button
                type="button"
                className="stock-link hold-row-name"
                aria-label={`${h.code} ${h.name}・在觀察名單深入區開啟`}
                onClick={() => onPick(h.code)}
              >
                <span className="num hold-code">{h.code}</span>
                <span className="hold-stock-name">{h.name}</span>
              </button>
            ) : (
              <span className="hold-row-name">
                <span className="num hold-code">{h.code}</span>
                <span className="hold-stock-name">{h.name}</span>
              </span>
            )}
            <span className="hold-row-price">
              <span className="hold-price-lab">{priceLabel}</span>
              <span className="num hold-price">
                {h.price != null ? fmtPrice(h.price) : "—"}
              </span>
              {real && (
                <span className={`num ${chgCls(h.chg)}`}>
                  {arrow(h.chg)}
                  {fmtPct(h.chg ?? null)}
                </span>
              )}
              {h.priceNote ? (
                <span className="hold-price-note">{h.priceNote}</span>
              ) : null}
            </span>
          </div>
          <div className="hold-row-grid">
            <div>
              <span className="hold-lab">{real ? "股數" : "成本"}</span>
              <span className="num">
                {real ? fmtInt(h.shares) : fmtPrice(h.avgCost)}
              </span>
            </div>
            <div>
              <span className="hold-lab">
                {real ? "平均成本" : "股數"}
              </span>
              <span className="num">
                {real ? fmtPrice(h.avgCost) : fmtInt(h.shares)}
              </span>
            </div>
            <div>
              <span className="hold-lab">市值</span>
              <span className="num">
                {h.mv != null ? fmtInt(h.mv) : "—"}
              </span>
            </div>
            <div>
              <span className="hold-lab">未實現損益</span>
              {h.pnl != null ? (
                <>
                  <span className={`num ${chgCls(h.pnl)}`}>
                    {fmtSigned(h.pnl)}
                  </span>
                  <span className={`hold-pnl-pct ${chgCls(h.pnl)}`}>
                    {fmtPct(h.pnlPct)}
                  </span>
                </>
              ) : (
                <span className="num">—</span>
              )}
            </div>
          </div>
          {weeklyBySymbol && (
            <div className="hold-row-weekly">
              <span className="hold-lab">下週預測</span>
              {weeklyDupCodes?.has(h.code) ? (
                <span className="hold-weekly-dup">
                  同{ACCOUNT_1_LABEL}・見上方
                </span>
              ) : (
                <WeeklyForecastCell
                  entry={weeklyBySymbol.get(h.code)}
                  loading={weeklyLoading}
                  small
                  inline
                />
              )}
            </div>
          )}
        </div>
      ))}
      {phoneFooter}
    </div>
    </>
  );
}
