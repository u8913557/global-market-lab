// shared/snapshot — P3 自 shared.tsx 拆出（原檔改為 barrel，
// import 路徑不變）；本檔內容為原檔逐字搬移，行為不變。
import { Fragment, useState } from "react";
import { api } from "../api";
import type { ApiResponse } from "../api";
import { chgCls, dirLabel, fmtPct, isTwMarketOpen } from "./format";
import { MethodCallHead, OutcomeTag } from "./prediction";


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
    `${dirLabel(v.direction)}${v.probability != null ? ` ${v.probability.toFixed(1)}%` : ""}`;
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
                    <MethodCallHead
                      direction={p.direction}
                      probability={p.probability}
                      variant="cell"
                    />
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

function quoteAgeLabel(iso: string | null, nowMs: number): string {
  if (!iso) return "尚無更新紀錄";
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "尚無更新紀錄";
  const mins = Math.max(0, Math.floor((nowMs - t) / 60_000));
  if (mins < 1) return "剛剛更新";
  if (mins < 60) return `${mins} 分鐘前更新`;
  return `${Math.floor(mins / 60)} 小時前更新`;
}

export type QuoteHealth = ApiResponse<typeof api, "getLedger">["quoteHealth"];

/** One-line quote provenance: source, exchange trade date/time,
 *  session state, and the stale verdict with its reason (plus
 *  consecutive refresh failures / partial-source notes). Shared
 *  by the Today dateline and the 持股 / 觀察名單 quote bar so a
 *  stale or fallback quote is labelled identically everywhere. */
export function quoteHealthLabel(health: QuoteHealth): string {
  const stamp =
    health.tradeDate != null
      ? `${health.tradeDate} ${health.tradeTime ?? ""}`.trim()
      : "無報價";
  const verdict = health.stale
    ? `過期：${health.staleReason ?? "來源未更新"}`
    : "未過期";
  const failures =
    health.consecutiveFailures > 0
      ? `・連續刷新失敗 ${health.consecutiveFailures} 次`
      : "";
  const note =
    !health.stale && health.lastFailureReason
      ? `・${health.lastFailureReason}`
      : "";
  return `報價來源：${health.sourceLabel}・${stamp}・${health.sessionLabel}・${verdict}${failures}${note}`;
}

// The quote status line atop the 持股 / 觀察名單 pages: the quote
// provenance line (source / trade time / stale verdict, see
// quoteHealthLabel), when the displayed prices were last fetched
// (relative label), and the in-session auto-refresh note. No
// 更新行情 button here — the top bar's is the only one. A stale
// verdict renders in the warning colour with role="alert" so an
// old price is never mistaken for a live one.
export function QuoteBar({
  quoteFetchedAt,
  nowMs,
  health,
}: {
  quoteFetchedAt: string | null;
  nowMs: number;
  health?: QuoteHealth | null;
}) {
  const marketOpen = isTwMarketOpen(new Date(nowMs));
  return (
    <p className="sub" style={{ margin: "0 0 12px" }}>
      {health ? (
        <span
          role={health.stale ? "alert" : undefined}
          style={
            health.stale
              ? { color: "var(--warn-text)", fontWeight: 700 }
              : undefined
          }
        >
          {quoteHealthLabel(health)}・
        </span>
      ) : null}
      {quoteAgeLabel(quoteFetchedAt, nowMs)}
      {marketOpen ? "・盤中每 60 秒自動更新" : ""}
    </p>
  );
}
