// pages-scores/foundation — P3 自 pages-scores.tsx 拆出（原檔改為 barrel，
// import 路徑不變）；本檔內容為原檔逐字搬移，行為不變。
import type { ReactNode } from "react";
import { api } from "../api";
import type { ApiResponse } from "../api";
import { MethodCallHead, fmtPct, fmtPrice } from "../shared";
import { SNAPSHOT_HOLDINGS, WATCHLIST } from "../data";
import { taipeiTodayIso } from "../../../server/src/shared/taipei-date";
import type { LockRowLike } from "./lock-shared";

export type Ledger = ApiResponse<typeof api, "getLedger">;
export type Preview = ApiResponse<typeof api, "getPredictionPreview">;

// 投票（含國際指標票）／ARIMAX 統計基準／LSTM 深度學習）
// ---------------------------------------------------------------------------

export type DayRow = Ledger["days"][number];
export type QuoteRow = Ledger["quotes"][number];
export type Methods = ApiResponse<typeof api, "getMethodForecasts">;
export type Weekly = ApiResponse<typeof api, "getWeeklyExpectation">;

// Mantra free-pick candidate pool (rule change 2026-12-10):
// derived from the CURRENT watchlist minus the 16 core holdings
// — the watchlist is variable, so this is computed, never a
// fixed candidate list; when the watchlist gains or loses a
// name, the pool follows. At most 10 may be held at once.
const CORE_CODE_SET = new Set(SNAPSHOT_HOLDINGS.map((h) => h.code));
export const PICK_CODES = WATCHLIST.filter((w) => !CORE_CODE_SET.has(w.code)).map(
  (w) => w.code,
);

export function dayOutcome(day: DayRow): "right" | "wrong" | "unclear" {
  if (day.verdict.includes("方向錯")) return "wrong";
  if (day.verdict.includes("方向對")) return "right";
  return "unclear";
}

// Actual direction class under the same ±0.3% flat band the model uses.
function actualClass(pct: number | null): "up" | "down" | "flat" | null {
  if (pct == null) return null;
  if (pct > 0.3) return "up";
  if (pct < -0.3) return "down";
  return "flat";
}

export type IndexQuoteLike = NonNullable<Ledger["indexQuote"]>;


/** Live post-close verification — the SAME rule as the Today page's
 *  今日已驗證 badge. A lock's stored outcome is only written when the
 *  next lock run executes (21:30 / 07:30), so between the close and
 *  that run this page used to say 尚未驗收 while the Today page
 *  already showed the result. Once the target session has closed,
 *  grade the locked direction against the live index quote's closing
 *  change (±0.3% flat band; flat on either side = unclear) and show
 *  it marked 尚未寫入紀錄. Display only: every hit-rate tally keeps
 *  counting stored rows only. Returns null when the stored outcome
 *  already exists, the row is data-quality flagged, or the target
 *  session has not closed yet. */
export function liveVerify(
  row: LockRowLike,
  idx: IndexQuoteLike | null | undefined,
): {
  outcome: "right" | "wrong" | "unclear";
  actualClose: number | null;
  actualChangePct: number;
} | null {
  if (row.outcome != null || row.dataQuality) return null;
  if (
    row.direction !== "up" &&
    row.direction !== "down" &&
    row.direction !== "flat"
  )
    return null;
  if (!idx || idx.changePct == null) return null;
  if (row.date !== idx.tradeDate) return null;
  if (!(idx.tradeDate < taipeiTodayIso() || idx.tradeTime >= "13:30"))
    return null;
  const actual = actualClass(idx.changePct);
  if (actual == null) return null;
  return {
    outcome:
      row.direction === actual
        ? "right"
        : row.direction === "flat" || actual === "flat"
          ? "unclear"
          : "wrong",
    actualClose: idx.latest,
    actualChangePct: idx.changePct,
  };
}

function outcomeText(outcome: "right" | "wrong" | "unclear"): string {
  return outcome === "right"
    ? "方向對"
    : outcome === "wrong"
      ? "方向錯"
      : "未明確判定";
}

export function rateText(hits: number, total: number): string {
  return total > 0 ? `${((hits / total) * 100).toFixed(1)}%` : "—";
}

// Lock target dates come from the shared TWSE session calendar
// (nextSessionDate, imported above) so holiday targets match the
// server locks exactly.

function kindLabel(kind: "final" | "preliminary"): string {
  return kind === "final" ? "定案・07:30 鎖定" : "初估・21:30 鎖定";
}

// --- 最新一筆預測（鎖定型方法共用：目標日＋初估／定案標示） ----------------

/** The newest locked prediction of a track (latest target date; the
 *  final lock wins over the preliminary for the same date), shown with
 *  its target date and lock status so the newest call is visible even
 *  when the lock table below defaults to the other kind's tab. */
export function LatestLockZone({
  locks,
  indexQuote,
}: {
  locks: LockRowLike[];
  indexQuote?: IndexQuoteLike | null;
}) {
  const latest =
    locks
      .slice()
      .sort(
        (a, b) =>
          b.date.localeCompare(a.date) ||
          (a.kind === b.kind ? 0 : a.kind === "final" ? -1 : 1) ||
          (b.probability ?? -1) - (a.probability ?? -1) ||
          b.id - a.id,
      )[0] ?? null;
  if (!latest) return null;
  const live = liveVerify(latest, indexQuote);
  return (
    <div className="note-box" style={{ marginTop: 0, marginBottom: 14 }}>
      <b>最新一筆預測</b>：目標日 <b>{latest.date}</b>・{kindLabel(latest.kind)}
      <MethodCallHead
        direction={latest.direction}
        probability={latest.probability}
        style={{ fontSize: 22, margin: "4px 0 0" }}
      />
      <p className="sub" style={{ margin: "4px 0 0" }}>
        {latest.dataQuality
          ? "本筆鎖定時誤用過舊的輸入資料，已標註為資料品質異常：不進行驗收、不計入命中率，原始紀錄保留於下方表格。"
          : latest.outcome
          ? `已驗收：實際收盤 ${latest.actualClose != null ? fmtPrice(latest.actualClose) : "—"}（${fmtPct(latest.actualChangePct)}），結果 ${outcomeText(latest.outcome)}。`
          : live
            ? `即時驗收（尚未寫入紀錄）：實際收盤 ${live.actualClose != null ? fmtPrice(live.actualClose) : "—"}（${fmtPct(live.actualChangePct)}），結果 ${outcomeText(live.outcome)}。正式驗收於下一次鎖定執行時寫入；命中率只計已寫入的紀錄。`
            : "尚未驗收：目標日收盤後自動對照實際收盤。"}
      </p>
    </div>
  );
}

// --- Prediction Hub -------------------------------------------------------
// The 成績 page is ONE hub for all eight methods: a view switch
// （鎖定 / 回測 / 比較） drives every method card, so each method
// renders its lock table exactly once and its backtest exactly once.
// The 比較 view shows one summary row per method (lock + backtest);
// each method card's ScoreLine carries only its lock tally — backtest
// figures appear in the 回測 view and the 比較 table, not repeated on
// the card. Locks and backtests are scored per method, never combined
// (the shared rules are stated once in ScoringRules at the page foot).

export type HubView = "lock" | "backtest" | "compare";

/** Minimal row shape the shared tally loop needs. Daily lock rows
 *  (LockRowLike) satisfy it directly; weekly lock rows
 *  (getWeeklyExpectation locks) satisfy it too — verified server-side
 *  they carry targetWeekEnd / expectedPct and NO kind or dataQuality
 *  field, so nothing here may assume either exists. */
type LockStatsRow = {
  date?: string;
  targetWeekEnd?: string;
  actualChangePct: number | null;
  outcome: "right" | "wrong" | "unclear" | null;
  dataQuality?: string | null;
};

type LockStats = {
  graded: number;
  right: number;
  actualKnown: number;
  upHits: number;
  prevHits: number;
  prevTotal: number;
  excluded: number;
};

/** Shared lock tally loop for all eight methods. The CALLER decides
 *  the scope by pre-filtering (finalLockStat: final + graded only;
 *  MethodLockScores: the selected kind tab; WeeklyScores: one window
 *  + graded only) — this loop never re-filters by kind or window, so
 *  each call site keeps its exact previous 口徑. Within the given
 *  rows: data-quality-flagged rows count only into `excluded` and
 *  are removed from every other figure; graded/right count stored
 *  outcomes; the two control groups （固定猜漲 / 沿用前一日方向）
 *  run over rows whose actual change is known, in ascending date
 *  order (the prev-direction control depends on that ordering). */
export function lockStats(rows: readonly LockStatsRow[]): LockStats {
  const excluded = rows.filter((l) => l.dataQuality).length;
  const asc = rows
    .filter((l) => !l.dataQuality)
    .slice()
    .sort((a, b) =>
      (a.date ?? a.targetWeekEnd ?? "").localeCompare(
        b.date ?? b.targetWeekEnd ?? "",
      ),
    );
  let graded = 0;
  let right = 0;
  let actualKnown = 0;
  let upHits = 0;
  let prevHits = 0;
  let prevTotal = 0;
  asc.forEach((p, i) => {
    if (p.outcome != null) {
      graded += 1;
      if (p.outcome === "right") right += 1;
    }
    const cls = actualClass(p.actualChangePct);
    if (cls == null) return;
    actualKnown += 1;
    if (cls === "up") upHits += 1;
    const prevCls =
      i > 0 ? actualClass(asc[i - 1]?.actualChangePct ?? null) : null;
    if (prevCls != null) {
      prevTotal += 1;
      if (prevCls === cls) prevHits += 1;
    }
  });
  return { graded, right, actualKnown, upHits, prevHits, prevTotal, excluded };
}

/** 定案 lock record tally for one track (graded rows only;
 *  data-quality-flagged rows never count). Scope is filtered here,
 *  before the shared loop — unlike MethodLockScores, which tallies
 *  whichever kind tab is selected. */
export function finalLockStat(locks: LockRowLike[]): {
  graded: number;
  right: number;
} {
  const { graded, right } = lockStats(
    locks.filter(
      (l) => l.kind === "final" && l.outcome != null && !l.dataQuality,
    ),
  );
  return { graded, right };
}

export function ScoreLine({ children }: { children: ReactNode }) {
  return <p className="score-line">{children}</p>;
}
