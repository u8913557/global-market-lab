// pages-scores/lock-shared — P3 自 pages-scores.tsx 拆出（原檔改為 barrel，
// import 路徑不變）；本檔內容為原檔逐字搬移，行為不變。
import { useState } from "react";
import { OutcomeTag, chgCls, dirLabel, fmtPct, fmtPrice } from "../shared";
import { liveVerify, lockStats, rateText } from "./foundation";
import type { IndexQuoteLike, Methods, Weekly } from "./foundation";

// --- 方法3／4／5共用：回測與鎖定紀錄 -----------------------------------

export function MethodBacktestBlock({
  bt,
  note,
  recentLabel = "最近 20 天回測（由新到舊）",
}: {
  bt: Methods["techBacktest"];
  note: string;
  recentLabel?: string;
}) {
  if (!bt) {
    return <p style={{ fontSize: 14 }}>回測資料載入中或暫時無法取得（—／待更新）。</p>;
  }
  return (
    <>
      <div className="stat-grid">
        <div className="stat">
          <div className="v num">{bt.threeWayRate != null ? `${bt.threeWayRate}%` : "—"}</div>
          <div className="l">三向命中率（{bt.threeWayHits}/{bt.days}）</div>
        </div>
        <div className="stat">
          <div className="v num">{bt.binaryRate != null ? `${bt.binaryRate}%` : "—"}</div>
          <div className="l">二元命中率（{bt.binaryHits}/{bt.binaryTotal}）</div>
        </div>
        <div className="stat">
          <div className="v num">{bt.controlUpRate != null ? `${bt.controlUpRate}%` : "—"}</div>
          <div className="l">對照組・固定猜漲</div>
        </div>
        <div className="stat">
          <div className="v num">{bt.controlPrevRate != null ? `${bt.controlPrevRate}%` : "—"}</div>
          <div className="l">對照組・沿用前一日方向</div>
        </div>
      </div>
      <p className="sub" style={{ margin: "10px 0 2px" }}>
        {recentLabel}
      </p>
      <OutcomeStrip items={bt.last20} />
      <p className="sub" style={{ marginTop: 8 }}>{note}</p>
    </>
  );
}

/** Structural shape shared by every track's locked rows (gp model
 *  predictions and method_predictions alike), so one component renders
 *  all of them: kind toggle, accuracy stats with the two control
 *  groups, and the graded table. */
export type LockRowLike = {
  id: number;
  date: string;
  kind: "final" | "preliminary";
  probability: number | null;
  direction: string;
  basis: string;
  actualClose: number | null;
  actualChangePct: number | null;
  outcome: "right" | "wrong" | "unclear" | null;
  // Data-quality flag (method tracks only): a flagged row is a
  // preserved record of an invalid lock — shown in the table with a
  // 資料異常 tag, but excluded from every tally and never graded.
  dataQuality?: string | null;
};

/** Weekly lock row (方法6): no kind / probability / actualClose /
 *  dataQuality - targetWeekEnd + expectedPct instead (verified
 *  against getWeeklyExpectation). */
type WeeklyLockRow = Weekly["locks"][number];

/** Shared lock-record table (table + OutcomeTag / liveVerify rows
 *  only; stat grids, basis and footer notes stay with the caller).
 *  columns="daily": target date / probability / direction / actual
 *  close / actual change / outcome, with the live post-close
 *  fallback and the data-quality tag. columns="weekly": target
 *  Friday / expected weekly change / direction / actual weekly
 *  change / outcome (no probability or close column, no live
 *  fallback). Row order is exactly the order passed in. */
export function LockTable(
  props:
    | {
        columns: "daily";
        locks: LockRowLike[];
        indexQuote?: IndexQuoteLike | null;
      }
    | { columns: "weekly"; locks: WeeklyLockRow[] },
) {
  if (props.columns === "weekly") {
    const { locks } = props;
    return (
      <table className="mini">
        <thead>
          <tr>
            <th>目標週五</th>
            <th className="r">期望週漲幅</th>
            <th>方向</th>
            <th className="r">實際週漲幅</th>
            <th>結果</th>
          </tr>
        </thead>
        <tbody>
          {locks.map((p) => (
            <tr key={p.id}>
              <td className="num">{p.targetWeekEnd}</td>
              <td className={`r num ${chgCls(p.expectedPct)}`}>
                {fmtPct(p.expectedPct)}
              </td>
              <td>{dirLabel(p.direction)}</td>
              <td className={`r num ${chgCls(p.actualChangePct)}`}>
                {fmtPct(p.actualChangePct)}
              </td>
              <td>
                {p.outcome ? (
                  <OutcomeTag outcome={p.outcome} />
                ) : (
                  "—"
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }
  const { locks, indexQuote } = props;
  return (
    <table className="mini">
      <thead>
        <tr>
          <th>目標日</th>
          <th className="r">機率</th>
          <th>方向</th>
          <th className="r">實際收盤</th>
          <th className="r">實際漲跌</th>
          <th>結果</th>
        </tr>
      </thead>
      <tbody>
        {locks.map((p) => {
          // Stored outcome wins; before it is written, fall back
          // to the live post-close comparison (display only —
          // the tallies never see these values).
          const live = liveVerify(p, indexQuote);
          const actualClose = p.actualClose ?? live?.actualClose ?? null;
          const actualPct =
            p.actualChangePct ?? live?.actualChangePct ?? null;
          return (
          <tr key={p.id}>
            <td className="num">{p.date}</td>
            <td className="r num">
              {p.probability != null ? `${p.probability.toFixed(1)}%` : "—"}
            </td>
            <td>{dirLabel(p.direction)}</td>
            <td className="r num">
              {actualClose != null ? fmtPrice(actualClose) : "—"}
            </td>
            <td className={`r num ${chgCls(actualPct)}`}>
              {fmtPct(actualPct)}
            </td>
            <td>
              {p.dataQuality ? (
                <span
                  className="tag mid"
                  title="鎖定時輸入資料異常（過舊序列），本列不驗收、不計入命中率"
                >
                  資料異常・不計入
                </span>
              ) : p.outcome ? (
                <OutcomeTag outcome={p.outcome} />
              ) : live ? (
                <>
                  <OutcomeTag outcome={live.outcome} />{" "}
                  <span
                    className="tag"
                    title="以即時指數收盤對照的結果，尚未寫入紀錄；命中率只計已寫入的列"
                  >
                    即時・未寫入
                  </span>
                </>
              ) : (
                "—"
              )}
            </td>
          </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function MethodLockScores({
  locks,
  emptyText,
  showBasis = true,
  footerNote,
  indexQuote,
}: {
  locks: LockRowLike[];
  emptyText: string;
  showBasis?: boolean;
  footerNote?: string;
  indexQuote?: IndexQuoteLike | null;
}) {
  const finalCount = locks.filter((l) => l.kind === "final").length;
  const prelimCount = locks.filter((l) => l.kind === "preliminary").length;
  const [kindSel, setKindSel] = useState<"final" | "preliminary" | null>(null);
  // Default to the side that actually has rows (preliminary-only data
  // used to open on an empty final tab and look like "no records").
  const kind: "final" | "preliminary" =
    kindSel ??
    (finalCount > 0 ? "final" : prelimCount > 0 ? "preliminary" : "final");
  const rows = locks.filter((l) => l.kind === kind);
  // Scope = the selected kind tab (all its rows, graded or not);
  // lockStats then removes data-quality-flagged rows from every
  // statistic (they stay in the table as records) and tallies the
  // hit rate plus both control groups in ascending date order.
  const { graded, right, actualKnown, upHits, prevHits, prevTotal, excluded } =
    lockStats(rows);
  return (
    <>
      <div className="seg" role="group" aria-label="定案或初估">
        <button
          type="button"
          className={kind === "final" ? "on" : ""}
          onClick={() => setKindSel("final")}
        >
          定案（07:30 鎖定）
        </button>
        <button
          type="button"
          className={kind === "preliminary" ? "on" : ""}
          onClick={() => setKindSel("preliminary")}
        >
          初估（21:30）
        </button>
      </div>
      {rows.length === 0 ? (
        <p style={{ fontSize: 14 }}>
          {kind === "final" && prelimCount > 0
            ? `定案尚未鎖定，現有初估 ${prelimCount} 筆——切換上方「初估（21:30）」分頁即可查看；定案於目標日 07:30 鎖定。`
            : emptyText}
        </p>
      ) : (
        <>
          <div className="stat-grid">
            <div className="stat">
              <div className="v num">{rows.length}</div>
              <div className="l">鎖定筆數</div>
            </div>
            <div className="stat">
              <div className="v num">{rateText(right, graded)}</div>
              <div className="l">命中率（已驗收 {graded} 筆）</div>
            </div>
            <div className="stat">
              <div className="v num">{rateText(upHits, actualKnown)}</div>
              <div className="l">對照組・固定猜漲</div>
            </div>
            <div className="stat">
              <div className="v num">{rateText(prevHits, prevTotal)}</div>
              <div className="l">對照組・沿用前一日方向</div>
            </div>
          </div>
          {excluded > 0 && (
            <p className="sub" style={{ margin: "2px 0 8px" }}>
              其中 {excluded}{" "}
              筆因資料品質異常（鎖定時誤用過舊資料）標註排除，不計入命中率與對照組；原始紀錄保留於下表。
            </p>
          )}
          <LockTable locks={rows} indexQuote={indexQuote} columns="daily" />
          {showBasis && (
            <p className="sub" style={{ marginTop: 6 }}>
              鎖定當下另存依據：{rows[0]?.basis || "—"}
            </p>
          )}
          {footerNote && (
            <p className="sub" style={{ marginTop: 6 }}>
              {footerNote}
            </p>
          )}
        </>
      )}
    </>
  );
}

/** Backtest outcome strip (newest first) + legend, shared by all tracks. */
export function OutcomeStrip({
  items,
}: {
  items: Array<{ date: string; outcome: "right" | "wrong" | "unclear" }>;
}) {
  return (
    <>
      <div className="strip">
        {items
          .slice()
          .reverse()
          .map((d) => (
            <span
              key={d.date}
              className={`sq ${d.outcome}`}
              title={`${d.date}：${d.outcome === "right" ? "方向對" : d.outcome === "wrong" ? "方向錯" : "未明確判定"}`}
            />
          ))}
      </div>
      <div className="legend">
        <span>
          <span className="sq right" />
          方向對
        </span>
        <span>
          <span className="sq wrong" />
          方向錯
        </span>
        <span>
          <span className="sq unclear" />
          未明確判定
        </span>
      </div>
    </>
  );
}
