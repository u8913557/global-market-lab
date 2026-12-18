// 成績 page module (six prediction methods, scored separately).
// Split out of pages.tsx; pages.tsx re-exports.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import {
GroupBar,
HoldingsTable,
InfoTip,
OutcomeTag,
ProbBar,
VotesTable,
XRow,
arrow,
chgCls,
dirLabel,
fmtInt,
fmtMd,
fmtPct,
fmtPrice,
fmtSigned,
paramDiffLines,
useGroupScroll
} from "./shared";
import { MANTRAS, MANTRA_NOTES, SNAPSHOT_HOLDINGS, WATCHLIST } from "./data";
import { SCORE_METHOD_LABELS, SnapshotsSection, type ScoreMethod } from "./snapshots";
import { ConsensusSection } from "./consensus";
import { SignalReplaySummaryCard } from "./signal-replay";

type Ledger = ApiResponse<typeof api, "getLedger">;
type Preview = ApiResponse<typeof api, "getPredictionPreview">;

// 投票（含國際指標票）／ARIMAX 統計基準／LSTM 深度學習）
// ---------------------------------------------------------------------------

type DayRow = Ledger["days"][number];
type QuoteRow = Ledger["quotes"][number];
type Methods = ApiResponse<typeof api, "getMethodForecasts">;
type Weekly = ApiResponse<typeof api, "getWeeklyExpectation">;

// Mantra free-pick candidate pool (rule change 2026-12-10):
// derived from the CURRENT watchlist minus the 16 core holdings
// — the watchlist is variable, so this is computed, never a
// fixed candidate list; when the watchlist gains or loses a
// name, the pool follows. At most 10 may be held at once.
const CORE_CODE_SET = new Set(SNAPSHOT_HOLDINGS.map((h) => h.code));
const PICK_CODES = WATCHLIST.filter((w) => !CORE_CODE_SET.has(w.code)).map(
  (w) => w.code,
);

function dayOutcome(day: DayRow): "right" | "wrong" | "unclear" {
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

type IndexQuoteLike = NonNullable<Ledger["indexQuote"]>;

// Today's date in Asia/Taipei as YYYY-MM-DD — the same yardstick the
// Today page's verification badge uses.
function taipeiTodayIso(): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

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
function liveVerify(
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

function rateText(hits: number, total: number): string {
  return total > 0 ? `${((hits / total) * 100).toFixed(1)}%` : "—";
}

// Next weekday (Mon–Fri) after an ISO date — the lock target a forecast
// computed from that day's close points at.
function nextWeekdayIso(iso: string): string {
  const [y = 1970, m = 1, d = 1] = iso.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  do {
    date.setUTCDate(date.getUTCDate() + 1);
  } while (date.getUTCDay() === 0 || date.getUTCDay() === 6);
  const yy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(date.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

function kindLabel(kind: "final" | "preliminary"): string {
  return kind === "final" ? "定案・07:30 鎖定" : "初估・21:30 鎖定";
}

// --- 最新一筆預測（鎖定型方法共用：目標日＋初估／定案標示） ----------------

/** The newest locked prediction of a track (latest target date; the
 *  final lock wins over the preliminary for the same date), shown with
 *  its target date and lock status so the newest call is visible even
 *  when the lock table below defaults to the other kind's tab. */
function LatestLockZone({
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
      <div
        className={`pred-dir ${latest.direction === "up" ? "up" : latest.direction === "down" ? "down" : ""}`}
        style={{ fontSize: 22, margin: "4px 0 0" }}
      >
        {dirLabel(latest.direction)}・上漲機率{" "}
        {latest.probability != null
          ? `${latest.probability.toFixed(1)}%`
          : "—"}
      </div>
      {latest.probability != null && (
        <ProbBar probability={latest.probability} direction={latest.direction} />
      )}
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

type HubView = "lock" | "backtest" | "compare";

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
function lockStats(rows: readonly LockStatsRow[]): LockStats {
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
function finalLockStat(locks: LockRowLike[]): {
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

function ScoreLine({ children }: { children: ReactNode }) {
  return <p className="score-line">{children}</p>;
}

// --- 八法共用：參數面板（手動調整＋自動優化） ------------------------------
// One panel instance at a time inside ParamsHub (below), fed by the
// single getMethodParams query; method cards link to it via ParamsLink.
// Parameters steer future trials / locks / backtest replays
// only; the optimizer (runParamOptimization, also scheduled weekly)
// is guarded by the 20 graded locked days rule and walk-forward
// validation, and large moves wait here as pending proposals.

const PARAM_SOURCE_LABEL: Record<string, string> = {
  manual: "手動調整",
  auto: "自動套用",
  pending: "待確認提案",
  approve: "核准套用",
  reject: "駁回提案",
};

function MethodParamsPanel({ method }: { method: ScoreMethod }) {
  const queryClient = useQueryClient();
  const q = useQuery({
    queryKey: ["method-params"],
    queryFn: () => api.getMethodParams({}),
    staleTime: 60 * 1000,
  });
  const entry = q.data?.methods.find((m) => m.method === method) ?? null;
  const [draftText, setDraftText] = useState<Record<string, string> | null>(
    null,
  );
  const [msg, setMsg] = useState("");
  const [showLog, setShowLog] = useState(false);

  const invalidateAll = () => {
    void queryClient.invalidateQueries({ queryKey: ["method-params"] });
    void queryClient.invalidateQueries({ queryKey: ["method-forecasts"] });
    void queryClient.invalidateQueries({ queryKey: ["weekly-expectation"] });
    void queryClient.invalidateQueries({ queryKey: ["mantra-backtest"] });
    void queryClient.invalidateQueries({ queryKey: ["prediction-preview"] });
    void queryClient.invalidateQueries({ queryKey: ["ledger"] });
  };
  const fail = (error: unknown) =>
    setMsg(error instanceof Error ? error.message : "操作失敗，請稍後再試。");

  const save = useMutation({
    mutationFn: async (params: Record<string, number>) =>
      await api.updateMethodParams({ method, params }),
    onSuccess: (result) => {
      setMsg(result.message);
      setDraftText(null);
      invalidateAll();
    },
    onError: fail,
  });
  const resolve = useMutation({
    mutationFn: async (approve: boolean) =>
      await api.resolveMethodParamPending({ method, approve }),
    onSuccess: (result) => {
      setMsg(result.message);
      invalidateAll();
    },
    onError: fail,
  });
  const busy = save.isPending || resolve.isPending;

  const onSave = () => {
    if (!entry) return;
    const params: Record<string, number> = {};
    for (const d of entry.defs) {
      const text = draftText?.[d.key] ?? String(entry.current[d.key] ?? d.def);
      const v = Number(text);
      if (text.trim() === "" || !Number.isFinite(v)) {
        setMsg(`「${d.label}」不是有效數字，請修正後再儲存。`);
        return;
      }
      params[d.key] = v;
    }
    save.mutate(params);
  };
  const onReset = () => {
    if (!entry) return;
    const params: Record<string, number> = {};
    for (const d of entry.defs) params[d.key] = d.def;
    save.mutate(params);
  };

  return (
    <div className="params-panel">
      <h3>{SCORE_METHOD_LABELS[method]}</h3>
      {q.isPending || !entry ? (
        <p className="sub">參數載入中…</p>
      ) : (
        <>
          <p className="sub">{entry.note}</p>
          <p className="sub">
            自動優化：鎖定資料 <b>{entry.lockedDays}</b> / 20 個交易日
            {entry.guardMet
              ? "（已達自動調整門檻）"
              : "（未達 20 日，自動優化不會調整本方法；手動調整不受限）"}
            {entry.lastRunAt
              ? `；最近檢查 ${entry.lastRunAt.slice(0, 10)}`
              : "；尚未執行過自動優化"}
          </p>
          {entry.lastRunNote && (
            <p className="sub">最近檢查結果：{entry.lastRunNote}</p>
          )}
          {entry.pending && (
            <div className="note-box params-pending">
              <b>待確認的自動調整</b>
              {entry.pending.createdAt
                ? `（${entry.pending.createdAt.slice(0, 10)} 產生）`
                : ""}
              ：{entry.pending.note}
              <ul>
                {paramDiffLines(entry.defs, entry.current, entry.pending.params).map(
                  (line) => (
                    <li key={line}>{line}</li>
                  ),
                )}
              </ul>
              <div className="params-btnrow">
                <button
                  type="button"
                  className="refresh-btn"
                  disabled={busy}
                  onClick={() => resolve.mutate(true)}
                >
                  套用提案
                </button>
                <button
                  type="button"
                  className="refresh-btn"
                  disabled={busy}
                  onClick={() => resolve.mutate(false)}
                >
                  駁回提案
                </button>
              </div>
            </div>
          )}
          <div className="strat-grid">
            {entry.defs.map((d) => (
              <label className="strat-field" key={d.key}>
                <span>{d.label}</span>
                <input
                  type="number"
                  min={d.min}
                  max={d.max}
                  step={d.step}
                  value={
                    draftText?.[d.key] ??
                    String(entry.current[d.key] ?? d.def)
                  }
                  aria-label={d.label}
                  onChange={(e) =>
                    setDraftText((prev) => ({
                      ...(prev ?? {}),
                      [d.key]: e.target.value,
                    }))
                  }
                />
                <span className="param-hint">
                  預設 {d.def}・範圍 {d.min}–{d.max}
                </span>
              </label>
            ))}
          </div>
          <div className="params-btnrow">
            <button
              type="button"
              className="refresh-btn"
              disabled={busy}
              onClick={onSave}
            >
              {save.isPending ? "儲存中…" : "儲存參數"}
            </button>
            <button
              type="button"
              className="refresh-btn"
              disabled={busy}
              onClick={onReset}
            >
              恢復預設
            </button>
            {msg && (
              <span style={{ fontSize: 13 }} role="status">
                {msg}
              </span>
            )}
          </div>
          {entry.log.length > 0 && (
            <>
              <button
                type="button"
                className="params-logtoggle"
                aria-expanded={showLog}
                onClick={() => setShowLog((s) => !s)}
              >
                調整紀錄（最近 {entry.log.length} 筆）{showLog ? "▴" : "▾"}
              </button>
              {showLog && (
                <ul className="params-log">
                  {entry.log.map((l) => {
                    const diffs = paramDiffLines(entry.defs, l.before, l.after);
                    return (
                      <li key={l.id}>
                        <b>{l.createdAt.slice(0, 10)}</b>・
                        {PARAM_SOURCE_LABEL[l.source] ?? l.source}
                        {diffs.length > 0 ? `：${diffs.join("；")}` : ""}
                        <span className="log-note">{l.note}</span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}

// --- 參數區（全頁一處）＋計分規則（頁尾收合） ------------------------------
// 2026-12-11 layout pass: the eight method cards used to each carry a
// full copy of the params panel (and the page-wide 執行自動優化 button
// eight times). Now each card keeps a one-line ParamsLink and the single
// panel lives in ParamsHub below the cards; the shared scoring rules
// （分開計分、門檻、對照組、自動優化把關） live once in the collapsed
// ScoringRules at the page foot instead of being restated per card.

const PARAM_METHOD_ORDER: ScoreMethod[] = [
  "gp",
  "mantra",
  "tech",
  "arima",
  "lstm",
  "weekly",
  "hht",
  "bbands",
];

function goToParams(method: ScoreMethod) {
  window.dispatchEvent(
    new CustomEvent("scores-params-select", { detail: method }),
  );
}

/** One-line stand-in for the params panel on each method card. */
function ParamsLink({ method }: { method: ScoreMethod }) {
  const q = useQuery({
    queryKey: ["method-params"],
    queryFn: () => api.getMethodParams({}),
    staleTime: 60 * 1000,
  });
  const entry = q.data?.methods.find((m) => m.method === method) ?? null;
  return (
    <p className="params-link">
      <span>
        參數與自動優化
        {entry
          ? `：鎖定資料 ${entry.lockedDays}／20 日${entry.pending ? "・有待確認提案" : ""}`
          : ""}
      </span>
      <button
        type="button"
        className="params-link-btn"
        onClick={() => goToParams(method)}
      >
        前往參數區 →
      </button>
    </p>
  );
}

function ParamsHub({
  method,
}: {
  method: ScoreMethod | null;
}) {
  const queryClient = useQueryClient();
  const [msg, setMsg] = useState("");
  const q = useQuery({
    queryKey: ["method-params"],
    queryFn: () => api.getMethodParams({}),
    staleTime: 60 * 1000,
  });
  const optimize = useMutation({
    mutationFn: async () => await api.runParamOptimization({}),
    onSuccess: (result) => {
      setMsg(result.message);
      void queryClient.invalidateQueries({ queryKey: ["method-params"] });
      void queryClient.invalidateQueries({ queryKey: ["method-forecasts"] });
      void queryClient.invalidateQueries({ queryKey: ["weekly-expectation"] });
      void queryClient.invalidateQueries({ queryKey: ["mantra-backtest"] });
      void queryClient.invalidateQueries({ queryKey: ["prediction-preview"] });
      void queryClient.invalidateQueries({ queryKey: ["ledger"] });
    },
    onError: (error) =>
      setMsg(error instanceof Error ? error.message : "操作失敗，請稍後再試。"),
  });
  const pendingMethods = (q.data?.methods ?? []).filter((m) => m.pending);
  const otherPending = pendingMethods.filter((m) => m.method !== method);
  return (
    <section className="card" id="scores-params" aria-label="參數與自動優化">
      <h2>參數與自動優化</h2>
      <p className="sub">
        跟著上方的方法選擇顯示；參數只影響之後的試算、鎖定與回測，既有鎖定紀錄與成績不重算。
      </p>
      {method ? (
        <MethodParamsPanel key={method} method={method} />
      ) : (
        <p style={{ fontSize: 14 }}>
          目前選「全部方法」。在上方選一個方法，這裡就顯示該方法的參數與自動優化。
        </p>
      )}
      {otherPending.length > 0 && (
        <p className="sub" style={{ margin: "8px 0 6px" }}>
          其他方法有待確認提案：
          {otherPending.map((m) => m.label).join("、")}
          （在上方切換到該方法即可套用或駁回）
        </p>
      )}
      <div className="params-btnrow">
        <button
          type="button"
          className="refresh-btn"
          disabled={optimize.isPending}
          onClick={() => optimize.mutate()}
        >
          {optimize.isPending
            ? "自動優化執行中…（需回測各方法，請稍候）"
            : "執行自動優化（全部方法）"}
        </button>
        {msg && (
          <span style={{ fontSize: 13 }} role="status">
            {msg}
          </span>
        )}
      </div>
    </section>
  );
}

/** Shared scoring rules, once, collapsed at the page foot. */
function ScoringRules() {
  const [open, setOpen] = useState(false);
  return (
    <section className="card" aria-label="計分規則">
      <h2 style={{ margin: 0 }}>
        <button
          type="button"
          className="rules-toggle"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          計分規則
          <span className="rules-toggle-note">
            分開計分・方向門檻・對照組・自動優化把關
          </span>
          <span aria-hidden="true">{open ? "▴" : "▾"}</span>
        </button>
      </h2>
      {open && (
        <div className="rules-body">
          <h3>分開計分</h3>
          <p>
            八種方法各自計分、互不合計；每種方法的實際鎖定紀錄與歷史回測也分開呈現、分開計算，不相加。本頁的歷史回測是方向命中率回放（看預測方向對不對），與「回測」頁的交易績效回測（報酬／回撤／夏普）是不同的東西。方法6為週頻（每週五鎖定下週方向），與七種日頻方法分開看，兩個窗口（3
            個月／6 個月）也分開計分。
          </p>
          <h3>方向門檻與驗收</h3>
          <p>
            上漲機率 ≥55% 記偏漲、≤45%
            記偏跌、其餘記持平（方法6以期望週漲幅對照持平帶，預設 ±0.3%）。驗收時實際漲跌在
            ±0.3%
            內記持平（本站自訂規則，參考站未公布其容忍幅度）；預測與實際同向記方向對、反向記方向錯、任一邊持平記未明確判定。三向命中率＝方向對÷全部天數；二元命中率只計有明確方向的日子。命中率＝方向對÷（方向對＋方向錯）時未明確判定不列入分母（口訣統計與長歷史回測採此慣例，表內有標示）。
          </p>
          <h3>對照組</h3>
          <p>
            鎖定與回測都附對照組，用同一批紀錄、同樣的三向規則評分：固定猜漲＝每天都猜漲；沿用前一日方向＝拿前一交易日的實際方向當今天的方向（方法6為沿用前一週方向）；方法1回測另有基準率對照（以前
            100 日上漲比例固定給方向）。複雜方法要先贏過對照組才有意義。
          </p>
          <h3>樣本與判讀</h3>
          <p>
            樣本累積到可判讀的量之後再下結論：口訣每條約出現 5–10
            次可初步判讀、20 次以上較有信心；長歷史回測命中率 ≥55%
            記「偏有效」、≤45% 記「偏無效」，其間記「未分高下」（判定次數未滿 20
            次記「樣本不足」）。
          </p>
          <h3>參數與自動優化把關</h3>
          <p>
            自動優化每週一早上執行一次：先以歷史回測做格點搜尋找命中率最高的參數組合，再用
            walk-forward
            驗證把關（前段選參、後段驗證，候補參數必須在驗證段贏過現行參數才採用，避免過度擬合）；變動幅度大時列為待確認提案、不自動套用，小幅調整自動套用並留紀錄。鎖定資料未達
            20 個交易日的方法，自動優化不會調整（手動調整不受限）。
          </p>
        </div>
      )}
    </section>
  );
}

// --- 方法1：大盤預測模型 -------------------------------------------------

function ModelScores({
  ledger,
  preview,
  view,
}: {
  ledger: Ledger | undefined;
  preview: Preview | undefined;
  view: HubView;
}) {
  const bt = preview?.backtest ?? null;

  const m1Lock = finalLockStat(ledger?.predictions ?? []);
  return (
    <section className="card" id="method-1" aria-label="大盤預測模型成績">
      <h2>方法1・大盤預測模型</h2>
      <p className="sub">
        只預測下一個交易日的加權指數方向與上漲機率；鎖定與回測兩邊都附對照組（固定猜漲、沿用前一日方向）一起比。
      </p>
      <ScoreLine>
        <span>
          鎖定（定案）：{m1Lock.graded > 0 ? `命中 ${m1Lock.right}/${m1Lock.graded} 筆` : "尚無已驗收紀錄"}
        </span>
      </ScoreLine>

      {view === "lock" && (
      <>
      {(ledger?.predictions ?? []).length > 0 ? (
        <LatestLockZone
          locks={ledger?.predictions ?? []}
          indexQuote={ledger?.indexQuote ?? null}
        />
      ) : (
        <div className="note-box" style={{ marginTop: 0, marginBottom: 14 }}>
          <b>最新一筆預測</b>：
          {preview?.asOf
            ? `目標日 ${nextWeekdayIso(preview.asOf)} 的初估尚未鎖定（預定前一交易日 21:30 鎖定、目標日 07:30 定案）。目前沒有任何已鎖定的預測，下方只有歷史回測。`
            : "目前尚無任何鎖定紀錄，下一個交易日的初估尚未鎖定；下方只有歷史回測。"}
        </div>
      )}

      <h3>實際鎖定紀錄（鎖定預測 vs 實際收盤）</h3>
      <MethodLockScores
        locks={ledger?.predictions ?? []}
        indexQuote={ledger?.indexQuote ?? null}
        emptyText="尚無鎖定紀錄。每日 21:30 初估、07:30 定案自動鎖定後，這裡會逐日列出：日期、鎖定機率、偏漲／偏跌／持平、實際收盤與漲跌、猜對／未猜對，並用同一批紀錄算對照組（固定猜漲、沿用前一日方向）的命中率。"
        showBasis={false}
        footerNote="對照組以同一批鎖定紀錄的實際漲跌計算（±0.3% 內記持平）：固定猜漲＝每天都猜漲；沿用前一日方向＝拿前一筆鎖定日的實際方向當今天的方向。"
      />
      </>
      )}

      {view === "backtest" && (
      <>
      <h3 style={{ marginTop: 20 }}>歷史回測・方向命中率回放（近 60 個交易日・技術訊號子模型）</h3>
      {!bt ? (
        <p style={{ fontSize: 14 }}>
          {preview?.ok === false
            ? preview.message
            : "回測資料載入中或暫時無法取得。"}
        </p>
      ) : (
        <>
          <div className="stat-grid">
            <div className="stat">
              <div className="v num">{bt.threeWayRate != null ? `${bt.threeWayRate}%` : "—"}</div>
              <div className="l">模型・三向命中率（{bt.threeWayHits}/{bt.days}）</div>
            </div>
            <div className="stat">
              <div className="v num">{bt.binaryRate != null ? `${bt.binaryRate}%` : "—"}</div>
              <div className="l">模型・二元命中率（{bt.binaryHits}/{bt.binaryTotal}）</div>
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
          <p className="sub">
            對照組用同樣的三向規則（±0.3% 內記持平）評分：固定猜漲＝60
            日每天都猜漲；沿用前一日方向＝拿前一交易日的實際方向當今天的方向。
            另有基準率對照（以前 100 日上漲比例固定給方向）：{" "}
            {bt.controlBaseRate != null ? `${bt.controlBaseRate}%` : "—"}。
            籌碼、夜盤與國際指數訊號沒有歷史序列，回測僅含技術子模型，已如實標示。
          </p>
          <p className="sub" style={{ margin: "10px 0 2px" }}>
            最近 20 天回測（由新到舊）
          </p>
          <OutcomeStrip items={bt.last20} />
          <h3 style={{ marginTop: 18 }}>猜錯檢討</h3>
          {bt.wrongList.length === 0 ? (
            <p style={{ fontSize: 14 }}>近 60 日回測沒有猜錯紀錄。</p>
          ) : (
            <table className="mini">
              <thead>
                <tr>
                  <th>日期</th>
                  <th className="r">當時機率</th>
                  <th className="r">實際漲跌</th>
                </tr>
              </thead>
              <tbody>
                {bt.wrongList.map((w) => (
                  <tr key={w.date}>
                    <td className="num">{w.date}</td>
                    <td className="r num">{w.probability.toFixed(1)}%</td>
                    <td className={`r num ${chgCls(w.actualChangePct)}`}>
                      {fmtPct(w.actualChangePct)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}

      </>
      )}
      <ParamsLink method="gp" />
    </section>
  );
}

// --- 方法2・口訣歷史回測（1999 至今・日線近似） ---------------------------

type MantraBacktest = ApiResponse<typeof api, "getMantraBacktest">;
type MantraBacktestRow = NonNullable<MantraBacktest["snapshot"]>["rows"][number];

function btVerdict(row: MantraBacktestRow): { label: string; cls: string } {
  const judged = row.right + row.wrong;
  if (judged < 20 || row.hitRate == null) {
    return { label: "樣本不足", cls: "sample-badge" };
  }
  if (row.hitRate >= 55) return { label: "偏有效", cls: "sample-badge good" };
  if (row.hitRate <= 45) return { label: "偏無效", cls: "sample-badge" };
  return { label: "未分高下", cls: "sample-badge ok" };
}

function MantraBacktestSection() {
  const queryClient = useQueryClient();
  const [actionMessage, setActionMessage] = useState("");
  const query = useQuery({
    queryKey: ["mantra-backtest"],
    queryFn: () => api.getMantraBacktest({}),
    staleTime: 5 * 60 * 1000,
  });
  const paramsQ = useQuery({
    queryKey: ["method-params"],
    queryFn: () => api.getMethodParams({}),
    staleTime: 60 * 1000,
  });
  const mantraEntry =
    paramsQ.data?.methods.find((m) => m.method === "mantra") ?? null;
  const refresh = useMutation({
    mutationFn: async () => await api.refreshMantraBacktest({}),
    onSuccess: (result) => {
      setActionMessage(result.message);
      void queryClient.invalidateQueries({ queryKey: ["mantra-backtest"] });
    },
    onError: (error) => {
      setActionMessage(
        error instanceof Error ? error.message : "回測計算失敗，請稍後再試。",
      );
    },
  });
  const autoRef = useRef(false);
  useEffect(() => {
    if (
      !autoRef.current &&
      query.data &&
      query.data.snapshot == null &&
      !refresh.isPending
    ) {
      autoRef.current = true;
      refresh.mutate();
    }
  }, [query.data, refresh.isPending]);

  const snap = query.data?.snapshot ?? null;
  const computing = refresh.isPending;
  const totalAppear = snap?.rows.reduce((s, r) => s + r.appear, 0) ?? 0;
  const judgedRows = (snap?.rows ?? []).filter((r) => r.right + r.wrong >= 20);
  const bestRow = judgedRows.reduce<MantraBacktestRow | null>(
    (best, r) => (best == null || (r.hitRate ?? 0) > (best.hitRate ?? 0) ? r : best),
    null,
  );
  const worstRow = judgedRows.reduce<MantraBacktestRow | null>(
    (worst, r) =>
      worst == null || (r.hitRate ?? 100) < (worst.hitRate ?? 100) ? r : worst,
    null,
  );

  return (
    <section className="card" aria-label="口訣歷史回測">
      <h2 style={{ fontSize: 19 }}>口訣歷史回測・方向命中率回放（長歷史）</h2>
      <p className="sub">
        把八條口訣的規則逐日套用到交易所公布的加權指數每日開高低收，統計每條口訣的出現次數與方向對／錯／未明確判定。
        資料來源：台灣證券交易所「發行量加權股價指數歷史資料」，自 1999-01-05（交易所提供之下限）起。
      </p>
      {query.isPending ? (
        <p style={{ fontSize: 14 }}>回測結果載入中…</p>
      ) : snap ? (
        <>
          <div className="stat-grid">
            <div className="stat">
              <div className="v num">{fmtInt(snap.sessions)}</div>
              <div className="l">回測交易日</div>
            </div>
            <div className="stat">
              <div className="v num">{fmtInt(totalAppear)}</div>
              <div className="l">訊號總次數</div>
            </div>
            <div className="stat">
              <div className="v num">
                {bestRow ? `${bestRow.mantra}・${bestRow.hitRate}%` : "—"}
              </div>
              <div className="l">命中率最高</div>
            </div>
            <div className="stat">
              <div className="v num">
                {worstRow ? `${worstRow.mantra}・${worstRow.hitRate}%` : "—"}
              </div>
              <div className="l">命中率最低</div>
            </div>
          </div>
          <p className="sub" style={{ margin: "2px 0 10px" }}>
            回測期間 {snap.fromDate} 至 {snap.toDate}・月份資料覆蓋{" "}
            {snap.monthsLoaded}/{snap.monthsRequested}・計算時間{" "}
            {snap.computedAt.slice(0, 10)}
          </p>
          <table className="mini">
            <thead>
              <tr>
                <th>口訣</th>
                <th className="r hide-m">出現</th>
                <th className="r hide-m">對</th>
                <th className="r hide-m">錯</th>
                <th className="r hide-m">未判定</th>
                <th className="r">命中率</th>
                <th>判讀</th>
              </tr>
            </thead>
            <tbody>
              {snap.rows.map((r) => {
                const verdict = btVerdict(r);
                return (
                  <tr key={r.mantra}>
                    <td>
                      <span className="wr-no">{r.mantra}</span>　
                      <b>{r.text}</b>
                      <span className="div-note">回測規則：{r.rule}</span>
                      <span className="wr-counts-m">
                        出現 {fmtInt(r.appear)}・對 {fmtInt(r.right)}・錯{" "}
                        {fmtInt(r.wrong)}・未判定 {fmtInt(r.unclear)}
                      </span>
                    </td>
                    <td className="r num hide-m">{fmtInt(r.appear)}</td>
                    <td className="r num hide-m">{fmtInt(r.right)}</td>
                    <td className="r num hide-m">{fmtInt(r.wrong)}</td>
                    <td className="r num hide-m">{fmtInt(r.unclear)}</td>
                    <td className="r num">
                      {r.hitRate != null ? `${r.hitRate}%` : "—"}
                    </td>
                    <td>
                      <span className={verdict.cls}>{verdict.label}</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </>
      ) : (
        <p style={{ fontSize: 14 }}>
          {computing
            ? "回測計算中…（逐月抓取 1999 年至今的指數日線，再逐日套用八條口訣，需要一些時間）"
            : "回測尚未計算（—／待更新）。"}
        </p>
      )}
      <div className="note-box" style={{ marginTop: 12 }}>
        <b>資料與限制：</b>
        口訣在即時觀察中用的是盤中 09:05、12:10、13:20
        的實際價位，這些歷史盤中快照沒有公開來源，因此回測改用每日開高低收近似：09:05→開盤價、下午盤勢→當日收盤漲跌、13:20→收盤價、沖高／跳水→當日最高／最低價，門檻用本方法的參數（本快照：大漲／大跌
        ±{snap?.paramsUsed?.bigMove ?? 1}%、橫盤 ±{snap?.paramsUsed?.flatBand ?? 0.3}%）。每條口訣的實際套用規則列在上表各列。
        歷史有效不代表未來有效。
      </div>
      {snap?.paramsUsed &&
        mantraEntry &&
        (snap.paramsUsed.bigMove !== (mantraEntry.current.bigMove ?? 1) ||
          snap.paramsUsed.flatBand !== (mantraEntry.current.flatBand ?? 0.3)) && (
          <div className="note-box" style={{ marginTop: 12 }}>
            <b>參數已變更：</b>此回測快照以大漲／大跌門檻{" "}
            {snap.paramsUsed.bigMove}%、橫盤帶 ±{snap.paramsUsed.flatBand}%
            計算，目前參數為 {mantraEntry.current.bigMove ?? 1}%／±
            {mantraEntry.current.flatBand ?? 0.3}
            %。按下方「重新計算回測」以目前參數更新快照。
          </div>
        )}
      <div style={{ marginTop: 12, display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <button
          type="button"
          className="refresh-btn"
          disabled={computing}
          onClick={() => refresh.mutate()}
        >
          {computing ? "計算中…" : snap ? "重新計算回測" : "開始計算回測"}
        </button>
        {actionMessage && (
          <span style={{ fontSize: 13 }} role="status">
            {actionMessage}
          </span>
        )}
      </div>
    </section>
  );
}

// --- 方法2：口訣預測（自今日頁移入） -------------------------------------

/** One day's expanded detail for 方法2: 情境判斷 steps + 收盤回顧，
 *  shown inside that day's row (the three formerly separate sections
 *  repeated the same day three times; 2026-12-11 layout pass). */
function MantraDayDetail({ day }: { day: DayRow }) {
  // 缺值不畫成 0 元：區間位置只在收／高／低三者齊全且高 > 低時才算。
  const rangePos =
    day.close != null && day.high != null && day.low != null && day.high > day.low
      ? Math.min(
          100,
          Math.max(0, ((day.close - day.low) / (day.high - day.low)) * 100),
        )
      : null;
  const steps = day.matched
    .split("；")
    .map((seg) => seg.trim())
    .filter((seg) => seg !== "");
  return (
    <div className="m2-rec-body">
      <div className="m2-rec-field">
        <div className="m2-rec-lab">情境判斷（觀察用，非操作建議）</div>
        <ol className="m2-steps">
          {steps.map((seg, i) => {
            const when = seg.includes("12:10")
              ? "12:10"
              : seg.includes("13:20")
                ? "13:20"
                : seg.includes("09:05")
                  ? "09:05"
                  : seg.startsWith("盤前")
                    ? "盤前"
                    : seg.startsWith("盤間")
                      ? "盤中"
                      : seg.startsWith("開盤")
                        ? "開盤"
                        : seg.startsWith("尾盤")
                          ? "尾盤"
                          : null;
            return (
              <li className="m2-step" key={i}>
                <span className="m2-step-no" aria-hidden="true">
                  {i + 1}
                </span>
                <span className="m2-step-body">
                  {when && <span className="m2-step-when">{when}</span>}
                  {seg}
                </span>
              </li>
            );
          })}
        </ol>
      </div>
      <div className="m2-rec-field">
        <div className="m2-rec-lab">收盤回顧</div>
        <div className="m2-close">
          <span className="m2-close-lab">加權指數收盤</span>
          <span className="m2-close-val num">
            {day.close != null ? fmtPrice(day.close) : "—"}
          </span>
          <span className={`m2-close-chg num ${chgCls(day.changePct)}`}>
            {arrow(day.changePct)}
            {day.changePoints != null && day.changePoints >= 0
              ? "+"
              : day.changePoints != null
                ? "−"
                : ""}
            {fmtPrice(Math.abs(day.changePoints ?? 0))} 點（
            {fmtPct(day.changePct)}）
          </span>
          <span className="m2-close-trades">
            當日模擬交易{" "}
            <b>{day.trades.filter((t) => t.mantra !== "").length} 筆</b>
            （口訣觸發）
          </span>
        </div>
        <div className="m2-ohlc">
          <div className="m2-ohlc-item">
            <div className="l">開盤</div>
            <div className="v num">
              {day.open != null ? fmtPrice(day.open) : "—"}
            </div>
          </div>
          <div className="m2-ohlc-item">
            <div className="l">最高</div>
            <div className="v num up">
              {day.high != null ? fmtPrice(day.high) : "—"}
            </div>
          </div>
          <div className="m2-ohlc-item">
            <div className="l">最低</div>
            <div className="v num down">
              {day.low != null ? fmtPrice(day.low) : "—"}
            </div>
          </div>
          <div className="m2-ohlc-item">
            <div className="l">昨收</div>
            <div className="v num">
              {day.prevClose != null ? fmtPrice(day.prevClose) : "—"}
            </div>
          </div>
        </div>
        {rangePos != null && day.low != null && day.high != null && (
          <div className="m2-range" aria-hidden="true">
            <div className="m2-range-track">
              <span
                className="m2-range-fill"
                style={{ left: "0%", width: "100%" }}
              />
              <span
                className="m2-range-close"
                style={{ left: `${rangePos}%` }}
              />
            </div>
            <div className="m2-range-labs">
              <span>低 {fmtPrice(day.low)}</span>
              <span>收盤在當日區間的位置</span>
              <span>高 {fmtPrice(day.high)}</span>
            </div>
          </div>
        )}
        <div className="m2-verdict">
          <div className="m2-verdict-head">
            <span className="m2-verdict-lab">對答案（收盤驗收）</span>
            <OutcomeTag outcome={dayOutcome(day)} />
          </div>
          <p>{day.verdict}</p>
        </div>
      </div>
    </div>
  );
}

function MantraScores({
  ledger,
  view,
}: {
  ledger: Ledger | undefined;
  view: HubView;
}) {
  const days = ledger?.days ?? [];
  const [tab, setTab] = useState<"daily" | "stats" | "backtest">("daily");
  // The hub's view switch steers this section too: 回測 view opens
  // the backtest tab, 鎖定 view returns to the daily judgments.
  useEffect(() => {
    if (view === "backtest") setTab("backtest");
    else if (view === "lock") setTab("daily");
  }, [view]);
  const [showMantras, setShowMantras] = useState(false);

  const pf = ledger?.portfolio ?? null;
  const mantraTrades = (pf?.trades ?? []).filter((t) => t.mantra !== "");

  const statsByMantra = useMemo(() => {
    const map = new Map(
      (ledger?.mantraStats ?? []).map((s) => [s.mantra, s]),
    );
    return map;
  }, [ledger]);
  const formalStats = (ledger?.mantraStats ?? []).filter(
    (s) => s.mantra !== "05",
  );
  const formalRight = formalStats.reduce((s, x) => s + x.right, 0);
  const formalWrong = formalStats.reduce((s, x) => s + x.wrong, 0);
  const formalUnclear = formalStats.reduce((s, x) => s + x.unclear, 0);
  const maxAppear = Math.max(
    0,
    ...(ledger?.mantraStats ?? []).map((s) => s.appear),
  );

  return (
    <>
      <section className="card" id="method-2" aria-label="口訣預測">
        <h2>方法2・口訣預測</h2>
        <p className="sub">
          以八條口訣對照當日盤勢做情境判斷、收盤後驗收；這裡只計預測準不準，買賣執行在「模擬交易」頁的口訣策略帳本。
        </p>
        <ScoreLine>
          <span>
            每日判定（{days.length} 日，不含 05 弱訊號）：方向對 {formalRight}・方向錯 {formalWrong}・未明確判定 {formalUnclear}
          </span>
        </ScoreLine>
        <p className="sub" style={{ marginTop: 0 }}>
          口訣無盤前預測：盤中（09:05／12:10／13:20）依當日盤勢判斷、收盤後驗收；最新一日在下方「每日判斷」第一列。
        </p>
        <div className="seg segwrap" role="group" aria-label="口訣預測分頁">
          <button
            type="button"
            className={tab === "daily" ? "on" : ""}
            aria-pressed={tab === "daily"}
            onClick={() => setTab("daily")}
          >
            每日判斷
          </button>
          <button
            type="button"
            className={tab === "stats" ? "on" : ""}
            aria-pressed={tab === "stats"}
            onClick={() => setTab("stats")}
          >
            口訣統計
          </button>
          <button
            type="button"
            className={tab === "backtest" ? "on" : ""}
            aria-pressed={tab === "backtest"}
            onClick={() => setTab("backtest")}
          >
            歷史回測
          </button>
        </div>

        {tab === "daily" && (
        <>
        <div className="m2-summary" role="group" aria-label="每日判斷總計">
          <div className="m2-summary-item">
            <div className="v num">{days.length}</div>
            <div className="l">觀察天數</div>
          </div>
          <div className="m2-summary-item">
            <div className="v num">
              {(ledger?.mantraStats ?? []).reduce((s, x) => s + x.appear, 0)}
            </div>
            <div className="l">訊號次數</div>
          </div>
          <div className="m2-summary-item is-right">
            <div className="v num">{formalRight}</div>
            <div className="l">方向對</div>
          </div>
          <div className="m2-summary-item is-wrong">
            <div className="v num">{formalWrong}</div>
            <div className="l">方向錯</div>
          </div>
          <div className="m2-summary-item">
            <div className="v num">{formalUnclear}</div>
            <div className="l">未明確判定</div>
          </div>
        </div>
        <p className="m2-progress-note">
          觀察自 2026-11-26 起累積 {days.length}{" "}
          日，正式判定不含 05 弱訊號；之後每個交易日由排程新增。點任一日展開當日的情境判斷與收盤回顧。
        </p>
        <div className="m2-stripbar">
          <span className="m2-strip-lab">近 20 日驗證</span>
          <div className="strip" aria-label="近二十日驗證紀錄">
            {Array.from({ length: 20 }).map((_, i) => {
              const d = days[i];
              return (
                <span
                  key={i}
                  className={`sq ${d ? dayOutcome(d) : ""}`}
                  title={
                    d
                      ? `${d.date}：${dayOutcome(d) === "right" ? "方向對" : dayOutcome(d) === "wrong" ? "方向錯" : "未明確判定"}`
                      : "尚無紀錄"
                  }
                />
              );
            })}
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
            <span>
              <span className="sq" />
              尚無紀錄
            </span>
          </div>
        </div>
        {days.length === 0 ? (
          <p style={{ fontSize: 14 }}>尚無每日紀錄。</p>
        ) : (
          <div className="m2-records">
            {days.map((d, i) => (
              <XRow
                key={d.id}
                defaultOpen={i === 0}
                head={
                  <>
                    <span className="m2-rec-date">
                      <span className="d">{fmtMd(d.date)}</span>
                      <span className="y">{d.date.slice(0, 4)}</span>
                    </span>
                    <span className="m2-rec-main">
                      {d.matched.split("；")[0]}
                      <span className="m2-rec-sub">
                        收 {fmtPrice(d.close ?? 0)}・
                        {d.trades.filter((t) => t.mantra !== "").length}{" "}
                        筆口訣交易
                      </span>
                    </span>
                    <span className="m2-rec-right">
                      <span className={`p num ${chgCls(d.changePct)}`}>
                        {fmtPct(d.changePct)}
                      </span>
                      <OutcomeTag outcome={dayOutcome(d)} />
                    </span>
                  </>
                }
              >
                <MantraDayDetail day={d} />
              </XRow>
            ))}
          </div>
        )}
        <p className="m2-rule">
          收盤驗收規則：01 賣出假設以「收盤漲幅 ÷
          盤中最大漲幅」判定——不到一半為方向對、守住八成以上為方向錯、之間為未明確判定；07／03
          橫盤以收盤是否守住 ±0.3% 帶判定。沒有訊號就是不交易。
        </p>
        </>
        )}

        {tab === "stats" && (
        <>
        <h3>八條口訣・出現與判定統計</h3>
        <p className="sub">
          逐日累計每條口訣的出現次數與方向對／錯／未明確判定・觀察自 2026-11-26
          起，目前 {days.length} 天；整體總計見「每日判斷」分頁。
        </p>
        <p className="sub" style={{ margin: "2px 0 4px" }}>
          本週模擬交易 {mantraTrades.length}{" "}
          筆。正式情境判定共 {formalRight + formalWrong + formalUnclear}{" "}
          次（01、04、07／03）；05 於 11/27
          盤中出現偏陰弱訊號，未執行交易、結果未明確判定，不列入上述正式判定計數。
        </p>
        <div className="note-box" style={{ margin: "10px 0 14px" }}>
          <b>樣本門檻：</b>每條口訣約出現 <b>5–10 次</b>才可初步判讀命中率，
          <b>20 次以上</b>
          較有信心。目前每條最多僅出現 {maxAppear}{" "}
          次，<b>樣本不足，不計算命中率</b>
          ——命中率欄一律顯示「—」，僅呈現逐日紀錄與累計次數；待次數達門檻後，命中率會自動顯示。
          <div className="wr-progress" aria-hidden="true">
            <i style={{ width: `${Math.min(100, (maxAppear / 5) * 100)}%` }} />
          </div>
          <span style={{ fontSize: 12 }}>
            出現最多的口訣目前 {maxAppear} 次／初步判讀門檻 5 次
          </span>
        </div>
        <div className="wr-head" aria-hidden="true">
          <span>口訣</span>
          <span>內容</span>
          <span className="r">出現</span>
          <span className="r">對</span>
          <span className="r">錯</span>
          <span className="r">未判定</span>
          <span className="r">命中率</span>
          <span>逐日走勢</span>
          <span>樣本狀態</span>
        </div>
        <div>
          {MANTRAS.map((m) => {
            const s = statsByMantra.get(m.no);
            const appear = s?.appear ?? 0;
            const right = s?.right ?? 0;
            const wrong = s?.wrong ?? 0;
            const unclear = s?.unclear ?? 0;
            const judged = right + wrong;
            const rate =
              appear >= 5 && judged > 0
                ? `${((right / judged) * 100).toFixed(1)}%`
                : "—";
            const badge =
              appear >= 20 ? (
                <span className="sample-badge good">樣本充足（20+）</span>
              ) : appear >= 5 ? (
                <span className="sample-badge ok">可初步判讀（5+）</span>
              ) : (
                <span className="sample-badge">樣本不足（&lt;5）</span>
              );
            return (
              <div className="wr-row" key={m.no}>
                <span className="wr-no">{m.no}</span>
                <span className="wr-txt">
                  {m.txt}
                  <small>{MANTRA_NOTES[m.no] ?? ""}</small>
                  <span className="wr-counts-m">
                    出現 {appear}・對 {right}・錯 {wrong}・未判定 {unclear}・命中率{" "}
                    {rate}
                  </span>
                </span>
                <span className="wr-c r num">{appear}</span>
                <span className="wr-c r num">{right}</span>
                <span className="wr-c r num">{wrong}</span>
                <span className="wr-c r num">{unclear}</span>
                <span className="wr-rate r num">{rate}</span>
                <span>
                  <span className="wr-dots">
                    {days
                      .slice()
                      .reverse()
                      .map((d) => {
                        const hit = s?.days.find((x) => x.date === d.date);
                        return (
                          <span
                            key={d.date}
                            className={`wr-dot ${hit ? hit.outcome : ""}`}
                            title={`${d.date}${hit ? `：${hit.outcome === "right" ? "方向對" : hit.outcome === "wrong" ? "方向錯" : "未明確判定"}` : "：未出現"}`}
                          />
                        );
                      })}
                  </span>
                </span>
                <span className="wr-sample">{badge}</span>
              </div>
            );
          })}
        </div>
        <div className="legend" style={{ marginTop: 10 }}>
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
          <span>
            <span className="sq" />
            未出現
          </span>
          <span>走勢點由左至右：{days.slice().reverse().map((d) => fmtMd(d.date)).join("、")}</span>
        </div>
        {/* The mantra texts already appear in the stats table above;
            the full-text grid is an appendix, collapsed by default. */}
        <h3 style={{ marginTop: 20 }}>
          <button
            type="button"
            aria-expanded={showMantras}
            onClick={() => setShowMantras((s) => !s)}
            style={{
              background: "none",
              border: "none",
              cursor: "pointer",
              font: "inherit",
              color: "inherit",
              padding: 0,
              minHeight: 32,
            }}
          >
            附錄・八大口訣全文 {showMantras ? "▴" : "▾"}
          </button>
        </h3>
        {showMantras && (
          <>
            <p className="sub">短線觀察口訣・字面推演僅供事後驗證，不構成操作建議</p>
            <div className="mantra-grid">
              {MANTRAS.map((m) => (
                <div className="mantra" key={m.no}>
                  <div className="no">口訣 {m.no}</div>
                  <div className="txt">{m.txt}</div>
                </div>
              ))}
            </div>
            <div className="note-box">
              判定門檻：大漲／大跌＝相對昨日收盤 ±1% 以上；橫盤＝±0.3%
              以內。每日於盤前、盤中（12:10）與收盤三個階段對照情境，收盤後記錄方向對／方向錯／未明確判定；模擬交易僅在
              09:05、12:10、13:20 三個時點依訊號執行。
            </div>
          </>
        )}
        </>
        )}
        <ParamsLink method="mantra" />
      </section>

      {tab === "backtest" && <MantraBacktestSection />}
    </>
  );
}

// The 口訣策略 account's full ledger — moved to the 模擬交易 page in
// the 2026-12-01 three-layer restructure (the prediction scoring
// above stays here; the account itself lives with the other
// per-strategy paper accounts). Same data, same history: the mantra
// portfolio opened 2026-11-26, untouched by the move.
export function MantraLedgerDetail({
  ledger,
  archiveCurve,
}: {
  ledger: Ledger | undefined;
  /** Archive equity curve, rendered inside the single archive
   *  section below (the sim page owns the curve component). */
  archiveCurve?: ReactNode;
}) {
  const days = ledger?.days ?? [];
  const latestDay = days[0] ?? null;
  const quotesBySymbol = useMemo(() => {
    const map = new Map<string, QuoteRow>();
    for (const q of ledger?.quotes ?? []) map.set(q.symbol, q);
    return map;
  }, [ledger]);
  const pf = ledger?.portfolio ?? null;
  const mantraTrades = (pf?.trades ?? []).filter((t) => t.mantra !== "");
  const openingTrades = (pf?.trades ?? []).filter((t) =>
    (t.note ?? "").includes("開局"),
  );
  return (
      <section className="card" aria-label="口訣策略帳本">
        <h2 style={{ fontSize: 19 }}>
          方法 2・口訣策略・完整帳本{" "}
          <span className="mode-badge sim">模擬交易・紙上帳本</span>
        </h2>
        <p className="sub">
          口訣預測的執行面（成績在「成績」頁方法 2）・帳本資料時間：
          {latestDay?.date ?? "2026-11-27"} 收盤・持股價格隨即時行情更新，市值與總值即時重算
        </p>
        {pf ? (
          <>
            <div className="sim-grid">
              <div className="pf-box">
                <div className="lab">組合總值</div>
                <div className="val num">{fmtInt(pf.totalAssets)}</div>
              </div>
              <div className="pf-box">
                <div className="lab">現金</div>
                <div className="val num">{fmtInt(pf.cash)}</div>
              </div>
              <div className="pf-box">
                <div className="lab">持股市值</div>
                <div className="val num">{fmtInt(pf.positionsValue)}</div>
              </div>
              <div className="pf-box">
                <div className="lab">未實現損益</div>
                <div className={`val num ${chgCls(pf.unrealizedPnl)}`}>
                  {fmtSigned(pf.unrealizedPnl)}
                </div>
              </div>
              <div className="pf-box">
                <div className="lab">已實現損益</div>
                <div className="val num">{fmtSigned(pf.realizedPnl)}</div>
              </div>
              <div className="pf-box">
                <div className="lab">口訣交易筆數</div>
                <div className="val num">{mantraTrades.length}</div>
              </div>
            </div>
            {(() => {
              // Self-hosted getLedger portfolio carries no
              // staleSymbols/quotedCount; derive them from the
              // positions' latestPrice (null = no usable quote).
              const stale = pf.positions.filter((p) => p.latestPrice == null);
              if (stale.length === 0) return null;
              return (
                <p className="kv" style={{ margin: "4px 0" }}>
                  部分報價過期：{stale.map((p) => p.symbol).join("、")}
                  無最新報價（無報價者以平均成本、舊價者以最後報價計入市值與總值，未實現損益可能失真）；已取得最新報價{" "}
                  {pf.positions.length - stale.length} 檔。
                </p>
              );
            })()}
            <p className="kv" style={{ margin: "4px 0" }}>
              開局（{pf.openDate}）：現金 NT$1,000,000、持股
              0。交易全由口訣觸發（費用 0、整張買賣）。
            </p>

            <h4 className="sim-h">
              模擬持股
            </h4>
            <div className="tbl-scroll">
            <HoldingsTable
              mode="sim"
              priceLabel="最新價"
              rows={pf.positions.map((p) => ({
                code: p.symbol,
                name: p.name,
                shares: p.shares,
                avgCost: p.avgCost,
                price: p.latestPrice,
                mv: p.marketValue,
                pnl: p.unrealizedPnl,
                pnlPct: p.unrealizedPct,
              }))}
            />
            </div>

            <h4 className="sim-h">
              自選股（候選 {PICK_CODES.length} 檔・最多同時持有 10 檔）
            </h4>
            <div className="tbl-scroll">
            <table className="mini">
              <thead>
                <tr>
                  <th>代號</th>
                  <th>名稱</th>
                  <th className="r">最新價</th>
                  <th className="r">漲跌幅</th>
                  <th className="r">持有股數</th>
                  <th>狀態</th>
                </tr>
              </thead>
              <tbody>
                {PICK_CODES.map((code) => {
                  const q = quotesBySymbol.get(code);
                  const pos = pf.positions.find((p) => p.symbol === code);
                  return (
                    <tr key={code}>
                      <td className="num">{code}</td>
                      <td>{q?.name ?? code}</td>
                      <td className="r num">
                        {q?.latest != null ? fmtPrice(q.latest) : "—"}
                      </td>
                      <td className={`r num ${chgCls(q?.changePct)}`}>
                        {arrow(q?.changePct)}
                        {fmtPct(q?.changePct ?? null)}
                      </td>
                      <td className="r num">{fmtInt(pos?.shares ?? 0)}</td>
                      <td className="hide-m">
                        {(pos?.shares ?? 0) > 0 ? "持有中" : "觀察中"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            </div>

            <h4 className="sim-h">交易紀錄</h4>
            <p className="kv" style={{ margin: "4px 0" }}>
              口訣觸發交易：<b>{mantraTrades.length} 筆</b>
              。檢查點（09:05／12:10／13:20）無訊號就不交易
              {openingTrades.length > 0 && (
                <>
                  ；帳本另有開局起始持有 {openingTrades.length}{" "}
                  筆，不扣現金
                </>
              )}
              。
            </p>
            {mantraTrades.length > 0 && (
              <div className="tbl-scroll">
              <table className="mini">
                <thead>
                  <tr>
                    <th>日期</th>
                    <th>代號</th>
                    <th>方向</th>
                    <th className="r">股數</th>
                    <th className="r">價格</th>
                    <th>口訣</th>
                  </tr>
                </thead>
                <tbody>
                  {mantraTrades.map((t) => (
                    <tr key={t.id}>
                      <td>{t.date}</td>
                      <td className="num">{t.symbol}</td>
                      <td>{t.side === "buy" ? "買進" : "賣出"}</td>
                      <td className="r num">{fmtInt(t.shares)}</td>
                      <td className="r num">{fmtPrice(t.price)}</td>
                      <td>{t.mantra || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            )}
            {openingTrades.length > 0 && (
            <XRow head={<span>開局起始持有（{openingTrades[0]?.date}・{openingTrades.length} 筆）</span>}>
              <table className="mini">
                <thead>
                  <tr>
                    <th>日期</th>
                    <th>代號</th>
                    <th>名稱</th>
                    <th className="r">股數</th>
                    <th className="r">價格</th>
                    <th className="r">金額</th>
                  </tr>
                </thead>
                <tbody>
                  {openingTrades.map((t) => (
                    <tr key={t.id}>
                      <td>{t.date}</td>
                      <td className="num">{t.symbol}</td>
                      <td>{t.name}</td>
                      <td className="r num">{fmtInt(t.shares)}</td>
                      <td className="r num">{fmtPrice(t.price)}</td>
                      <td className="r num">{fmtInt(t.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="sub" style={{ marginTop: 6 }}>
                開局起始持有不扣現金，金額合計 NT$736,790。
              </p>
            </XRow>
            )}

            {pf.archive && (
              <XRow
                head={
                  <span>
                    封存紀錄・舊口訣帳戶（{pf.archive.startDate} –{" "}
                    {pf.archive.endDate}・{pf.archive.trades.length} 筆交易）
                  </span>
                }
              >
                <p className="kv" style={{ margin: "4px 0" }}>
                  舊帳本於 {pf.archive.endDate} 封存：開局（
                  {pf.archive.startDate}）現金 NT$
                  {fmtInt(pf.archive.startingCash)} ＋ 16 檔各 1
                  張，開局總值 NT${fmtInt(pf.archive.openingTotal)}；封存時現金
                  NT${fmtInt(pf.archive.finalCash)}、持股市值 NT$
                  {fmtInt(pf.archive.finalPositionsValue)}、總值 NT$
                  {fmtInt(pf.archive.finalTotalAssets)}，較開局{" "}
                  <b className={chgCls(pf.archive.returnPct)}>
                    {fmtPct(pf.archive.returnPct)}
                  </b>
                  。封存紀錄不刪除、不重算。
                </p>
                {archiveCurve}
                <h4 className="sim-h">封存時持股</h4>
                {pf.archive.positions.length > 0 ? (
                  <div className="tbl-scroll">
                  <table className="mini">
                    <thead>
                      <tr>
                        <th>代號</th>
                        <th>名稱</th>
                        <th className="r">股數</th>
                        <th className="r">平均成本</th>
                        <th className="r">成本合計</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pf.archive.positions.map((p) => (
                        <tr key={p.symbol}>
                          <td className="num">{p.symbol}</td>
                          <td>{p.name}</td>
                          <td className="r num">{fmtInt(p.shares)}</td>
                          <td className="r num">{fmtPrice(p.avgCost)}</td>
                          <td className="r num">
                            {fmtInt(p.shares * p.avgCost)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  </div>
                ) : (
                  <p className="kv" style={{ margin: "4px 0" }}>
                    封存時無持股。
                  </p>
                )}
                <h4 className="sim-h">封存交易紀錄</h4>
                {pf.archive.trades.length > 0 ? (
                  <div className="tbl-scroll">
                  <table className="mini">
                    <thead>
                      <tr>
                        <th>日期</th>
                        <th>代號</th>
                        <th>方向</th>
                        <th className="r">股數</th>
                        <th className="r">價格</th>
                        <th>口訣</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pf.archive.trades.map((t) => (
                        <tr key={t.id}>
                          <td>{t.date}</td>
                          <td className="num">{t.symbol}</td>
                          <td>{t.side === "buy" ? "買進" : "賣出"}</td>
                          <td className="r num">{fmtInt(t.shares)}</td>
                          <td className="r num">{fmtPrice(t.price)}</td>
                          <td>
                            {t.mantra ||
                              ((t.note ?? "").includes("開局")
                                ? "開局起始持有"
                                : "—")}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  </div>
                ) : (
                  <p className="kv" style={{ margin: "4px 0" }}>
                    舊帳本沒有交易紀錄。
                  </p>
                )}
              </XRow>
            )}

            {(ledger?.improvedMantras ?? []).length > 0 && (
              <>
                <h4 className="sim-h">改良口訣（累積數據後歸納）</h4>
                {(ledger?.improvedMantras ?? []).map((m) => (
                  <p key={m.id} style={{ fontSize: 13.5 }}>
                    {m.text}
                    {m.note ? (
                      <span className="src" style={{ display: "block", fontSize: 11.5, color: "var(--grey-2)" }}>
                        {m.note}
                      </span>
                    ) : null}
                  </p>
                ))}
              </>
            )}

            <details className="bt-fold" style={{ marginTop: 14 }}>
              <summary>
                規則說明
                <span className="bt-fold-note">核心保留・自選池・檢查點・費用</span>
              </summary>
              <div className="bt-fold-body">
              <p className="sub" style={{ margin: 0 }}>
              目標是股票總市值＋現金最大化。16
              檔核心建立部位後每檔至少保留 1
              張，賣出只賣超過 1
              張的部分；自選股池子為觀察名單（16
              檔核心以外都是候選，含
              ETF；觀察名單增減時池子跟著變），同時持有最多 10
              檔，換股須先賣掉整檔空出名額；整張買賣、不買零股；不當沖，當日買進不能當日賣出（伺服器端強制）。交易點只有日盤三個（開盤
              09:05、盤中約 12:10、尾盤約
              13:20），盤後與夜盤訊號只作隔日依據。手續費
              0、做多 only。所有買賣由助手依總值最大化決定並記錄，不設手動買賣表單。
              </p>
              </div>
            </details>
            <p className="sub" style={{ marginTop: 8 }}>
              模擬僅供觀察口訣效益，絕非投資建議。
            </p>
          </>
        ) : (
          <p style={{ fontSize: 14 }}>帳本載入中…</p>
        )}
      </section>
  );
}

// --- 方法3／4／5共用：回測與鎖定紀錄 -----------------------------------

function MethodBacktestBlock({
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
type LockRowLike = {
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
function LockTable(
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

function MethodLockScores({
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
function OutcomeStrip({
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

// --- 方法3：技術指標投票 ---------------------------------------------------

function TechScores({
  methods,
  view,
  indexQuote,
}: {
  methods: Methods | undefined;
  view: HubView;
  indexQuote?: IndexQuoteLike | null;
}) {
  const t = methods?.tech ?? null;
  const locks = (methods?.locks ?? []).filter((l) => l.method === "tech");
  const lockStat = finalLockStat(locks);
  const bt = methods?.techBacktest ?? null;
  return (
    <section className="card" id="method-3" aria-label="技術指標投票成績">
      <h2>
        方法3・技術指標投票
        <InfoTip text="八個指標投票：KD、RSI、MACD、均線（MA5／MA20）、布林通道五個技術指標，加上三個國際指標——美股大盤（S&P 500／那斯達克／道瓊平均漲跌）、日經 225、韓國 KOSPI——各自依公開規則給出隔日方向訊號，多數決決定方向；上漲機率＝50%＋淨票數×5 個百分點。技術指標以加權指數收盤序列計算（證交所 FMTQIK）；FMTQIK 只有收盤價，KD 的 RSV 以近 9 日收盤區間近似，如實標示。國際指標用目標日之前最近一個該市場交易日的漲跌：超過 +0.3% 投偏漲、低於 −0.3% 投偏跌、其餘中性；美股為隔夜收盤，日韓開盤雖早於台股，但鎖定時點（21:30／07:30）當日盤尚未收，用前一交易日收盤；資料過時（逾 6 天）或未取得時該票自動中性並在數值欄標示。" />
      </h2>
      <p className="sub">
        八指標投票（五技術＋三國際），多數決決定方向；與深入區共用同一套指標投票渲染與規則。
      </p>
      <ScoreLine>
        <span>
          鎖定（定案）：{lockStat.graded > 0 ? `命中 ${lockStat.right}/${lockStat.graded} 筆` : "尚無已驗收紀錄"}
        </span>
      </ScoreLine>
      {view === "lock" && (
      <>
      <h3>
        最新一筆預測・試算
        {methods?.asOf
          ? `（目標日 ${nextWeekdayIso(methods.asOf)}・以 ${methods.asOf} 收盤即時計算，尚未鎖定）`
          : ""}
      </h3>
      {t ? (
        <>
          <div
            className={`pred-dir ${t.direction === "up" ? "up" : t.direction === "down" ? "down" : ""}`}
          >
            {dirLabel(t.direction)}・上漲機率 {t.probability.toFixed(1)}%
          </div>
          <ProbBar probability={t.probability} direction={t.direction} />
          <VotesTable votes={t.votes} />
          <p className="kv" style={{ marginTop: 6 }}>
            投票結果：偏漲 <b>{t.upVotes}</b> 票・偏跌 <b>{t.downVotes}</b> 票・中性{" "}
            <b>{t.flatVotes}</b> 票 → 機率 {t.probability.toFixed(1)}%
          </p>
        </>
      ) : (
        <p style={{ fontSize: 14 }}>
          {methods?.ok === false
            ? methods.message
            : "技術指標試算載入中或待更新（—／待更新）。"}
        </p>
      )}
      <h3 style={{ marginTop: 20 }}>實際鎖定紀錄（鎖定預測 vs 實際收盤）</h3>
      <LatestLockZone locks={locks} indexQuote={indexQuote} />
      <MethodLockScores
        locks={locks}
        indexQuote={indexQuote}
        emptyText="尚無技術指標投票的鎖定紀錄。每日 21:30 初估、07:30 定案自動鎖定後，這裡會逐日列出並以實際收盤驗收。"
      />
      </>
      )}
      {view === "backtest" && (
      <>
      <h3>歷史回測・方向命中率回放（近 60 個交易日）</h3>
      <MethodBacktestBlock
        bt={bt}
        note="回測以同一套八指標投票規則逐日回放（技術指標只用當日以前的收盤計算；國際票用目標日之前最近一個該市場交易日）。"
      />
      </>
      )}
      <ParamsLink method="tech" />
    </section>
  );
}

// --- 方法4：ARIMAX 統計基準 ------------------------------------------------

function ArimaScores({
  methods,
  view,
  indexQuote,
}: {
  methods: Methods | undefined;
  view: HubView;
  indexQuote?: IndexQuoteLike | null;
}) {
  const a = methods?.arima ?? null;
  const locks = (methods?.locks ?? []).filter((l) => l.method === "arima");
  const lockStat = finalLockStat(locks);
  const bt = methods?.arimaBacktest ?? null;
  return (
    <section className="card" id="method-4" aria-label="ARIMAX 統計基準成績">
      <h2>
        方法4・ARIMAX 統計基準
        <InfoTip text="在 ARIMA 之外加入外生變數：對加權指數收盤差分序列配適 ARIMAX(p,1,q)（p、q 在 0–2 間以 AIC 選階、迭代條件最小平方法估計），外生變數是目標日開盤前已知、且統計上領先台股的兩個國際訊號——美股大盤（S&P 500／那斯達克／道瓊）平均漲跌與日韓大盤（KOSPI／日經 225）平均漲跌，各取目標日之前最近一個交易日；係數由歷史資料配適估計（美股／日韓每漲 1% 對台股隔日點數的平均影響），不是人工設定。預測隔日收盤；上漲機率＝Φ（預測漲幅／殘差 σ）（常態假設）。定位是統計基準：複雜方法要先贏過它才有意義。國際指數來源暫時無回應時，本次配適退回 ARIMA 單變量並在模型階數欄如實標示。" />
      </h2>
      <p className="sub">
        ARIMA 加美股／日韓外生變數的統計基準；複雜方法要先贏過它才有意義。
      </p>
      <ScoreLine>
        <span>
          鎖定（定案）：{lockStat.graded > 0 ? `命中 ${lockStat.right}/${lockStat.graded} 筆` : "尚無已驗收紀錄"}
        </span>
      </ScoreLine>
      {view === "lock" && (
      <>
      <h3>
        最新一筆預測・試算
        {methods?.asOf
          ? `（目標日 ${nextWeekdayIso(methods.asOf)}・以 ${methods.asOf} 收盤即時計算，尚未鎖定）`
          : ""}
      </h3>
      {a ? (
        <>
          <div
            className={`pred-dir ${a.direction === "up" ? "up" : a.direction === "down" ? "down" : ""}`}
          >
            {dirLabel(a.direction)}・上漲機率 {a.probability.toFixed(1)}%
          </div>
          <ProbBar probability={a.probability} direction={a.direction} />
          <table className="mini">
            <tbody>
              <tr>
                <td>模型階數（AIC 選階）</td>
                <td className="num">{a.order}</td>
              </tr>
              <tr>
                <td>預測次日收盤</td>
                <td className="num">
                  {fmtPrice(a.forecastClose)}（{fmtPct(a.forecastChangePct)}）
                </td>
              </tr>
              <tr>
                <td>殘差 σ（單日波動）</td>
                <td className="num">{a.sigmaPct.toFixed(2)}%</td>
              </tr>
              {a.exog ? (
                <>
                  <tr>
                    <td>外生變數・美股大盤平均漲跌</td>
                    <td className="num">
                      {fmtPct(a.exog.usMean)}（係數 {a.exog.usBeta.toFixed(2)}）
                    </td>
                  </tr>
                  <tr>
                    <td>外生變數・日韓大盤平均漲跌</td>
                    <td className="num">
                      {fmtPct(a.exog.asiaMean)}（係數 {a.exog.asiaBeta.toFixed(2)}）
                    </td>
                  </tr>
                </>
              ) : (
                <tr>
                  <td>外生變數（美股／日韓）</td>
                  <td>未取得，本次以 ARIMA 單變量配適</td>
                </tr>
              )}
            </tbody>
          </table>
          <p className="sub" style={{ marginTop: 6 }}>
            係數單位：外生變數每變動 1 個百分點，對預測隔日漲跌點數的影響（由配適估計，可正可負）。
            ARIMAX 對指數這種接近隨機漫步的序列，預測漲幅通常仍小於 σ，機率多落在持平帶——這是它的基準本色，不是故障。
          </p>
        </>
      ) : (
        <p style={{ fontSize: 14 }}>
          {methods?.ok === false
            ? methods.message
            : "ARIMAX 試算載入中或待更新（—／待更新）。"}
        </p>
      )}
      <h3 style={{ marginTop: 20 }}>實際鎖定紀錄（鎖定預測 vs 實際收盤）</h3>
      <LatestLockZone locks={locks} indexQuote={indexQuote} />
      <MethodLockScores
        locks={locks}
        indexQuote={indexQuote}
        emptyText="尚無 ARIMAX 的鎖定紀錄。每日 21:30 初估、07:30 定案自動鎖定後，這裡會逐日列出並以實際收盤驗收。"
      />
      </>
      )}
      {view === "backtest" && (
      <>
      <h3>歷史回測・方向命中率回放（近 60 個交易日）</h3>
      <MethodBacktestBlock
        bt={bt}
        note="回測逐日以當日以前的收盤重新配適 ARIMAX（滾動視窗 160 日；外生變數只用目標日之前已收盤的美股／日韓交易日）再預測次日。"
      />
      </>
      )}
      <ParamsLink method="arima" />
    </section>
  );
}

// --- 方法5：LSTM 深度學習（AI 序列預測） -----------------------------------

function LstmScores({
  methods,
  view,
  indexQuote,
}: {
  methods: Methods | undefined;
  view: HubView;
  indexQuote?: IndexQuoteLike | null;
}) {
  const l = methods?.lstm ?? null;
  const locks = (methods?.locks ?? []).filter((x) => x.method === "lstm");
  const lockStat = finalLockStat(locks);
  return (
    <section className="card" id="method-5" aria-label="LSTM 深度學習成績">
      <h2>
        方法5・LSTM 深度學習（AI 序列預測）
        <InfoTip text="以 AI 做序列學習式判讀：輸入與 LSTM 相同的序列特徵——近 30 個交易日的加權指數收盤、漲跌幅、KD、RSI、MACD、MA5／MA20，加上最新法人（外資＋投信）買賣超、融資餘額變化、台指期夜盤與國際指數（美股三大指數隔夜漲跌、韓國 KOSPI 與日經 225 最新漲跌），由 AI 推估隔日上漲機率。本站執行環境不做本機神經網路權重訓練，預測於每日鎖定時由 AI 產生，方法限制如實標示；也不做歷史回測（AI 無法回放過去），只累積實際鎖定紀錄驗收。" />
      </h2>
      <p className="sub">
        AI 序列預測，於每日鎖定時產生；不做歷史回測，只累積鎖定紀錄驗收。
      </p>
      <ScoreLine>
        <span>
          鎖定（定案）：{lockStat.graded > 0 ? `命中 ${lockStat.right}/${lockStat.graded} 筆` : "尚無已驗收紀錄"}
        </span>
      </ScoreLine>
      {view === "backtest" ? (
        <p style={{ fontSize: 14 }}>
          本方法不做歷史回測（AI 無法回放過去），只累積實際鎖定紀錄驗收——切換到「鎖定」視圖查看。
        </p>
      ) : (
      <>
      <h3>最新一筆預測・最新鎖定</h3>
      {l ? (
        <>
          <p className="kv">
            目標日 {l.targetDate}（{l.kind === "final" ? "定案・07:30 鎖定" : "初估・21:30 鎖定"}）：
          </p>
          <div
            className={`pred-dir ${l.direction === "up" ? "up" : l.direction === "down" ? "down" : ""}`}
          >
            {dirLabel(l.direction)}・上漲機率{" "}
            {l.probability != null ? `${l.probability.toFixed(1)}%` : "—"}
          </div>
          {l.probability != null && (
            <ProbBar probability={l.probability} direction={l.direction} />
          )}
        </>
      ) : (
        <p style={{ fontSize: 14 }}>
          尚無 AI 鎖定預測（—／待更新）。每日 21:30 初估、07:30 定案鎖定時，AI 會讀取最新序列與籌碼資料產生預測並鎖定於此。
        </p>
      )}
      <h3 style={{ marginTop: 20 }}>實際鎖定紀錄（鎖定預測 vs 實際收盤）</h3>
      <MethodLockScores
        locks={locks}
        indexQuote={indexQuote}
        emptyText="尚無 LSTM 的鎖定紀錄。每日鎖定後，這裡會逐日列出並以實際收盤驗收，累積本方法的準確率。"
        showBasis={false}
      />
      </>
      )}
      <ParamsLink method="lstm" />
    </section>
  );
}

// --- 方法6：週期望值預測 ---------------------------------------------------
// The weekly track: the mean weekly change over the trailing 3
// months (≈60 sessions) or 6 months (≈120 sessions) is the expected
// value for next week; the two windows are shown and scored
// separately. Locked every Friday after the close for the following
// week, graded the Friday after. Direction uses the shared ±0.3%
// flat band; there is no probability — the expectation itself is
// the forecast, so no ProbBar here.

function WeeklyScores({
  weekly,
  view,
}: {
  weekly: Weekly | undefined;
  view: HubView;
}) {
  const [winSel, setWinSel] = useState<number | null>(null);
  const windows = weekly?.windows ?? [];
  const sel = winSel ?? windows[0]?.windowDays ?? 60;
  const win = windows.find((w) => w.windowDays === sel) ?? null;
  const locks = (weekly?.locks ?? []).filter(
    (l) => l.windowDays === sel,
  );
  // Weekly scope stays exactly as before: window + graded only.
  // Weekly rows carry no kind / dataQuality field (verified against
  // getWeeklyExpectation), so lockStats' data-quality exclusion is a
  // no-op here and no final-only filter is applied — the weekly hit
  // rate cannot change from sharing the loop.
  const tally = (days: number) => {
    const { graded, right } = lockStats(
      (weekly?.locks ?? []).filter(
        (l) => l.windowDays === days && l.outcome != null,
      ),
    );
    return { graded, right };
  };
  const selTally = tally(sel);
  const band = weekly?.flatBand ?? 0.3;
  const lockText = (t: { graded: number; right: number }) =>
    t.graded > 0 ? `命中 ${t.right}/${t.graded} 筆` : "尚無已驗收紀錄";
  return (
    <section className="card" id="method-6" aria-label="週期望值預測成績">
      <h2>
        方法6・週期望值預測
        <InfoTip text="唯一週頻方法：用過去一段時間的平均週漲幅當下週的期望值。窗口長度與持平帶寬是本方法的參數，可在頁尾參數區調整（預設過去 3 個月約 60 個交易日、過去 6 個月約 120 個交易日）：期望值高於持平帶偏漲、低於負持平帶偏跌、其餘持平。每週五收盤後鎖定下週方向，次週五收盤後以該週實際漲幅（週末收盤 vs 前一週末收盤）驗收。資料為證交所 FMTQIK 加權指數日線；本方法沒有機率，期望週漲幅本身就是預測。" />
      </h2>
      <p className="sub">
        兩個窗口（預設過去 3 個月／6 個月）的平均週漲幅當期望值，專猜下週加權指數漲跌。
      </p>
      <ScoreLine>
        <span>
          鎖定：
          {windows.length > 0
            ? windows
                .map((w) => `${w.label} ${lockText(tally(w.windowDays))}`)
                .join("・")
            : "載入中"}
        </span>
      </ScoreLine>
      <div className="seg" role="group" aria-label="期望值窗口">
        {windows.map((w) => (
          <button
            key={w.windowDays}
            type="button"
            className={sel === w.windowDays ? "on" : ""}
            aria-pressed={sel === w.windowDays}
            onClick={() => setWinSel(w.windowDays)}
          >
            {w.label}（{w.windowDays} 日）
          </button>
        ))}
      </div>
      {view === "lock" && (
        <>
          <h3>
            最新一筆預測・試算
            {weekly?.asOf && weekly?.targetWeekEnd
              ? `（目標週五 ${weekly.targetWeekEnd}・以 ${weekly.asOf} 收盤計算，尚未鎖定；結果存快照，最新交易日與參數沒變不重算；每週五收盤後鎖定）`
              : ""}
          </h3>
          {win && win.expectedPct != null && win.direction != null ? (
            <>
              <div
                className={`pred-dir ${win.direction === "up" ? "up" : win.direction === "down" ? "down" : ""}`}
              >
                {dirLabel(win.direction)}・期望週漲幅 {fmtPct(win.expectedPct)}
              </div>
              <table className="mini">
                <tbody>
                  <tr>
                    <td>窗口</td>
                    <td className="num">
                      {win.label}（近 {win.windowDays} 個交易日）
                    </td>
                  </tr>
                  <tr>
                    <td>平均週漲幅（期望值）</td>
                    <td className="num">
                      {fmtPct(win.expectedPct)}（{win.weeksUsed} 週平均）
                    </td>
                  </tr>
                  <tr>
                    <td>下週方向（±{band}% 持平帶）</td>
                    <td>{dirLabel(win.direction)}</td>
                  </tr>
                </tbody>
              </table>
            </>
          ) : (
            <p style={{ fontSize: 14 }}>
              {weekly?.ok === false
                ? weekly.message
                : "週期望值試算載入中或待更新（—／待更新）。"}
            </p>
          )}
          <h3 style={{ marginTop: 20 }}>實際鎖定紀錄（鎖定預測 vs 實際週漲幅）</h3>
          {locks.length === 0 ? (
            <p style={{ fontSize: 14 }}>
              尚無週期望值預測的鎖定紀錄。每週五收盤後自動鎖定下週方向（兩窗口各一筆），次週五收盤後於下一次鎖定時驗收。
            </p>
          ) : (
            <>
              <div className="stat-grid">
                <div className="stat">
                  <div className="v num">{locks.length}</div>
                  <div className="l">鎖定筆數（本窗口）</div>
                </div>
                <div className="stat">
                  <div className="v num">
                    {rateText(selTally.right, selTally.graded)}
                  </div>
                  <div className="l">
                    三向命中率（已驗收 {selTally.graded} 筆）
                  </div>
                </div>
              </div>
              <LockTable locks={locks} columns="weekly" />
              <p className="sub" style={{ marginTop: 6 }}>
                鎖定當下另存依據：{locks[0]?.basis || "—"}
              </p>
            </>
          )}
        </>
      )}
      {view === "backtest" && (
        <>
          <h3>歷史回測・方向命中率回放（週頻・{win?.label ?? ""}窗口）</h3>
          <MethodBacktestBlock
            bt={win?.backtest ?? null}
            recentLabel="最近 20 週回測（由新到舊）"
            note={`回測以同一規則逐週回放：每週五收盤後以當時可得的過去 ${sel} 個交易日算平均週漲幅、猜次週方向，再與次週實際週漲幅對照（±${band}% 內記持平）；對照組為固定猜漲與沿用前一週方向。統計格的筆數單位是「週」。`}
          />
        </>
      )}
      <ParamsLink method="weekly" />
    </section>
  );
}

// --- 八種方法比較（每方法1行摘要） -------------------------------------
// One row per method, with its lock tally and its backtest figure
// side by side; on phones each row becomes a card (compare-table CSS).

// --- 方法7：HHT 週期預測（EMD＋希爾伯特轉換） ------------------------------

function HhtScores({
  methods,
  view,
  indexQuote,
}: {
  methods: Methods | undefined;
  view: HubView;
  indexQuote?: IndexQuoteLike | null;
}) {
  const h = methods?.hht ?? null;
  const locks = (methods?.locks ?? []).filter((l) => l.method === "hht");
  const lockStat = finalLockStat(locks);
  const bt = methods?.hhtBacktest ?? null;
  return (
    <section className="card" id="method-7" aria-label="HHT 週期預測成績">
      <h2>
        方法7・HHT 週期預測
        <InfoTip text="希爾伯特-黃轉換（Hilbert-Huang Transform）：先以經驗模態分解（EMD）把加權指數收盤序列拆成數個本質模態函數（IMF，每個對應一個時間尺度的波動）與一條長期趨勢殘差，再對每個 IMF 做希爾伯特轉換，取瞬時相位、瞬時頻率與振幅——由瞬時頻率得到各分量的週期（天），由相位速度方向判斷該分量目前往上還是往下。各分量以變異數（能量）占比加權，加上趨勢分量的 10 日斜率，合成 −1～+1 的方向分數，再線性映射為上漲機率。EMD 的篩分用三次樣條包絡、SD<0.25 停止；希爾伯特轉換以 FFT 解析訊號計算。全部是確定性的古典訊號處理，沒有 AI 參與。" />
      </h2>
      <p className="sub">
        把指數拆成不同時間尺度的波動與長期趨勢，看目前站在哪個週期的哪個位置。
      </p>
      <ScoreLine>
        <span>
          鎖定（定案）：{lockStat.graded > 0 ? `命中 ${lockStat.right}/${lockStat.graded} 筆` : "尚無已驗收紀錄"}
        </span>
      </ScoreLine>
      {view === "lock" && (
      <>
      <h3>
        最新一筆預測・試算
        {methods?.asOf
          ? `（目標日 ${nextWeekdayIso(methods.asOf)}・以 ${methods.asOf} 收盤即時計算，尚未鎖定）`
          : ""}
      </h3>
      {h ? (
        <>
          <div
            className={`pred-dir ${h.direction === "up" ? "up" : h.direction === "down" ? "down" : ""}`}
          >
            {dirLabel(h.direction)}・上漲機率 {h.probability.toFixed(1)}%
          </div>
          <ProbBar probability={h.probability} direction={h.direction} />
          <table className="mini">
            <tbody>
              <tr>
                <td>主導週期（能量最大的 IMF）</td>
                <td className="num">
                  {h.dominantPeriod != null ? `約 ${h.dominantPeriod} 個交易日` : "—"}
                </td>
              </tr>
              <tr>
                <td>方向分數（能量加權，−1～+1）</td>
                <td className="num">
                  {h.score >= 0 ? "+" : ""}
                  {h.score.toFixed(2)}
                </td>
              </tr>
              <tr>
                <td>分解分量</td>
                <td className="num">{h.imfCount} 個 IMF＋長期趨勢</td>
              </tr>
            </tbody>
          </table>
          <table className="mini" style={{ marginTop: 10 }}>
            <thead>
              <tr>
                <th>分量</th>
                <th>週期（交易日）</th>
                <th>能量占比</th>
                <th>方向貢獻</th>
                <th>方向</th>
              </tr>
            </thead>
            <tbody>
              {h.components.map((c) => (
                <tr key={c.name}>
                  <td>{c.name}</td>
                  <td className="num">
                    {c.periodDays != null ? `約 ${c.periodDays}` : "—"}
                  </td>
                  <td className="num">{c.energyShare.toFixed(1)}%</td>
                  <td className="num">
                    {c.contribution >= 0 ? "+" : ""}
                    {c.contribution.toFixed(2)}
                  </td>
                  <td>
                    <span
                      className={
                        c.signal === "up"
                          ? "up-t"
                          : c.signal === "down"
                            ? "down-t"
                            : "flat-t"
                      }
                    >
                      {c.signal === "up" ? "上行" : c.signal === "down" ? "下行" : "轉折"}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="sub" style={{ marginTop: 6 }}>
            方向貢獻是該分量目前的相位速度方向（+1 垂直向上、−1 垂直向下、0
            在波峰／波谷轉折）；能量占比是該分量在分解窗口內的變異數占比，加權合計即方向分數。
          </p>
        </>
      ) : (
        <p style={{ fontSize: 14 }}>
          {methods?.ok === false
            ? methods.message
            : "HHT 試算載入中或待更新（—／待更新）。"}
        </p>
      )}
      <h3 style={{ marginTop: 20 }}>實際鎖定紀錄（鎖定預測 vs 實際收盤）</h3>
      <LatestLockZone locks={locks} indexQuote={indexQuote} />
      <MethodLockScores
        locks={locks}
        indexQuote={indexQuote}
        emptyText="尚無 HHT 的鎖定紀錄。每日 21:30 初估、07:30 定案自動鎖定後，這裡會逐日列出並以實際收盤驗收。"
      />
      </>
      )}
      {view === "backtest" && (
      <>
      <h3>歷史回測・方向命中率回放（近 60 個交易日）</h3>
      <MethodBacktestBlock
        bt={bt}
        note="回測逐日只用當日以前的收盤做 EMD 分解與希爾伯特轉換（窗口 160 日）再預測次日。"
      />
      </>
      )}
      <ParamsLink method="hht" />
    </section>
  );
}

// --- 方法8：布林帶均值回歸（與模擬交易布林帶帳戶同一套規則） ------------

function BbandsScores({
  methods,
  view,
  indexQuote,
}: {
  methods: Methods | undefined;
  view: HubView;
  indexQuote?: IndexQuoteLike | null;
}) {
  const b = methods?.bbands ?? null;
  const locks = (methods?.locks ?? []).filter((l) => l.method === "bbands");
  const lockStat = finalLockStat(locks);
  const bt = methods?.bbandsBacktest ?? null;
  return (
    <section className="card" id="method-8" aria-label="布林帶均值回歸成績">
      <h2>
        方法8・布林帶均值回歸
        <InfoTip text="與模擬交易的布林帶帳戶同一套規則：以加權指數收盤計算布林帶（預設 20 日均線 ±2σ，母體標準差）。收盤下穿下軌＝超賣、預期反彈，記偏漲；上穿上軌＝超買、預期拉回，記偏跌；未穿越＝無訊號，記持平（上漲機率 50%）。穿越日的機率依收盤超出軌道的距離（以 σ 為單位）縮放：20 個百分點起跳、每多 1σ 加 10 點、最多 ±30 點。穿越是稀有事件：大多數日子本方法都給持平，二元命中率只計有穿越的日子。" />
      </h2>
      <p className="sub">
        指數衝出布林帶軌道時，押它回到均值：下穿下軌偏漲、上穿上軌偏跌，沒穿越就持平。
      </p>
      <ScoreLine>
        <span>
          鎖定（定案）：{lockStat.graded > 0 ? `命中 ${lockStat.right}/${lockStat.graded} 筆` : "尚無已驗收紀錄"}
        </span>
      </ScoreLine>
      {view === "lock" && (
      <>
      <h3>
        最新一筆預測・試算
        {methods?.asOf
          ? `（目標日 ${nextWeekdayIso(methods.asOf)}・以 ${methods.asOf} 收盤即時計算，尚未鎖定）`
          : ""}
      </h3>
      {b ? (
        <>
          <div
            className={`pred-dir ${b.direction === "up" ? "up" : b.direction === "down" ? "down" : ""}`}
          >
            {dirLabel(b.direction)}・上漲機率 {b.probability.toFixed(1)}%
          </div>
          <ProbBar probability={b.probability} direction={b.direction} />
          <table className="mini">
            <tbody>
              <tr>
                <td>穿越狀態</td>
                <td className="num">
                  {b.cross === "down"
                    ? "下穿下軌（超賣・預期反彈）"
                    : b.cross === "up"
                      ? "上穿上軌（超買・預期拉回）"
                      : "未穿越（無訊號）"}
                </td>
              </tr>
              <tr>
                <td>收盤／中線（{b.period} 日均線）</td>
                <td className="num">
                  {fmtPrice(b.close)}／{fmtPrice(b.mid)}
                </td>
              </tr>
              <tr>
                <td>上軌／下軌（±{b.mult}σ）</td>
                <td className="num">
                  {fmtPrice(b.upper)}／{fmtPrice(b.lower)}
                </td>
              </tr>
              <tr>
                <td>%B（收盤在帶內的相對位置）</td>
                <td className="num">{b.pctB.toFixed(2)}</td>
              </tr>
            </tbody>
          </table>
        </>
      ) : (
        <p style={{ fontSize: 14 }}>
          {methods?.ok === false
            ? methods.message
            : "布林帶試算載入中或待更新（—／待更新）。"}
        </p>
      )}
      <h3 style={{ marginTop: 20 }}>實際鎖定紀錄（鎖定預測 vs 實際收盤）</h3>
      <LatestLockZone locks={locks} indexQuote={indexQuote} />
      <MethodLockScores
        locks={locks}
        indexQuote={indexQuote}
        emptyText="尚無布林帶的鎖定紀錄。每日 21:30 初估、07:30 定案自動鎖定後，這裡會逐日列出並以實際收盤驗收（與其他方法同一套鎖定排程）。"
      />
      </>
      )}
      {view === "backtest" && (
      <>
      <h3>歷史回測・方向命中率回放（近 60 個交易日）</h3>
      <MethodBacktestBlock
        bt={bt}
        note="回測逐日只用當日以前的收盤計算布林帶：前一日收盤穿越軌道才是當日的方向訊號，未穿越記持平。穿越日稀少，二元命中率的樣本會比其他方法少。"
      />
      </>
      )}
      <ParamsLink method="bbands" />
    </section>
  );
}

function CompareSummary({
  ledger,
  preview,
  methods,
  methodsError,
  weekly,
}: {
  ledger: Ledger | undefined;
  preview: Preview | undefined;
  methods: Methods | undefined;
  methodsError: boolean;
  weekly: Weekly | undefined;
}) {
  const bt = preview?.backtest ?? null;
  const days = ledger?.days ?? [];
  const formalStats = (ledger?.mantraStats ?? []).filter(
    (s) => s.mantra !== "05",
  );
  const fr = formalStats.reduce((s, x) => s + x.right, 0);
  const fw = formalStats.reduce((s, x) => s + x.wrong, 0);
  const fu = formalStats.reduce((s, x) => s + x.unclear, 0);
  const m1Lock = finalLockStat(ledger?.predictions ?? []);
  const bestControl =
    bt != null
      ? Math.max(
          bt.controlUpRate ?? 0,
          bt.controlPrevRate ?? 0,
          bt.controlBaseRate ?? 0,
        )
      : null;
  const methodBestControl = (b: Methods["techBacktest"]) =>
    b != null ? Math.max(b.controlUpRate ?? 0, b.controlPrevRate ?? 0) : null;
  const techBt = methods?.techBacktest ?? null;
  const arimaBt = methods?.arimaBacktest ?? null;
  const techLock = finalLockStat(
    (methods?.locks ?? []).filter((l) => l.method === "tech"),
  );
  const arimaLock = finalLockStat(
    (methods?.locks ?? []).filter((l) => l.method === "arima"),
  );
  const lstmLock = finalLockStat(
    (methods?.locks ?? []).filter((l) => l.method === "lstm"),
  );
  const mantraBt = useQuery({
    queryKey: ["mantra-backtest"],
    queryFn: () => api.getMantraBacktest({}),
    staleTime: 5 * 60 * 1000,
  });
  const mantraSnap = mantraBt.data?.snapshot ?? null;
  const mantraJudged = (mantraSnap?.rows ?? []).filter(
    (r) => r.right + r.wrong >= 20 && r.hitRate != null,
  );
  const mantraBest = mantraJudged.reduce<MantraBacktestRow | null>(
    (b, r) => (b == null || (r.hitRate ?? 0) > (b.hitRate ?? 0) ? r : b),
    null,
  );
  const mantraWorst = mantraJudged.reduce<MantraBacktestRow | null>(
    (w, r) => (w == null || (r.hitRate ?? 100) < (w.hitRate ?? 100) ? r : w),
    null,
  );
  const lockText = (s: { graded: number; right: number }) =>
    s.graded > 0 ? `命中 ${s.right}／${s.graded} 筆` : "尚無鎖定紀錄";
  const btText = (
    b: Methods["techBacktest"],
  ) =>
    b
      ? `三向命中率 ${b.threeWayRate ?? "—"}%（對照組較強者 ${methodBestControl(b) ?? "—"}%）`
      : methodsError
        ? "回測載入失敗"
        : "回測載入中";

  const rows: Array<{
    name: string;
    lock: string;
    backtest: string;
    status: string;
  }> = [
    {
      name: "方法1・大盤預測模型",
      lock: lockText(m1Lock),
      backtest: bt
        ? `三向命中率 ${bt.threeWayRate ?? "—"}%（對照組較強者 ${bestControl ?? "—"}%）`
        : "回測載入中",
      status: "回測僅含技術子模型",
    },
    {
      name: "方法2・口訣預測",
      lock: `每日判定 ${days.length} 日（不含 05 弱訊號）：對 ${fr}・錯 ${fw}・未明確判定 ${fu}`,
      backtest:
        mantraSnap && mantraBest && mantraWorst
          ? `命中率最高 ${mantraBest.mantra} 號 ${mantraBest.hitRate}%・最低 ${mantraWorst.mantra} 號 ${mantraWorst.hitRate}%（${fmtInt(mantraSnap.sessions)} 個交易日）`
          : "回測待更新（見方法2）",
      status: ledger?.portfolio
        ? `口訣策略帳本總值 ${fmtInt(ledger.portfolio.totalAssets)}（${ledger.portfolio.openDate} 開局 ${fmtInt(ledger.portfolio.openingTotal)}，帳本在模擬交易頁）`
        : "口訣策略帳本載入中",
    },
    {
      name: "方法3・技術指標投票",
      lock: lockText(techLock),
      backtest: btText(techBt),
      status: "八指標多數決（五技術＋三國際）；回測不代表實際成績",
    },
    {
      name: "方法4・ARIMAX 統計基準",
      lock: lockText(arimaLock),
      backtest: btText(arimaBt),
      status: "指數自身歷史＋美股／日韓外生變數；基準本色多為持平",
    },
    {
      name: "方法5・LSTM 深度學習",
      lock: lockText(lstmLock),
      backtest: "無歷史回測",
      status: "AI 序列預測；只累積鎖定紀錄",
    },
    {
      name: "方法6・週期望值預測",
      lock: (() => {
        const t = (days: number) => {
          // Same weekly scope as WeeklyScores.tally: window + graded
          // only (weekly rows have no kind / dataQuality to filter).
          const { graded, right } = lockStats(
            (weekly?.locks ?? []).filter(
              (l) => l.windowDays === days && l.outcome != null,
            ),
          );
          return graded > 0
            ? `命中 ${right}／${graded} 筆`
            : "尚無鎖定紀錄";
        };
        const wins = weekly?.windows ?? [];
        return wins.length > 0
          ? wins.map((w) => `${w.label} ${t(w.windowDays)}`).join("・")
          : "尚無鎖定紀錄";
      })(),
      backtest: (() => {
        const wins = weekly?.windows ?? [];
        return weekly && wins.length > 0
          ? wins
              .map(
                (w) =>
                  `${w.label} 三向 ${w.backtest?.threeWayRate ?? "—"}%`,
              )
              .join("・")
          : "回測載入中";
      })(),
      status: "週頻：每週五鎖定下週方向",
    },
    {
      name: "方法7・HHT 週期預測",
      lock: lockText(
        finalLockStat(
          (methods?.locks ?? []).filter((l) => l.method === "hht"),
        ),
      ),
      backtest: btText(methods?.hhtBacktest ?? null),
      status: "EMD＋希爾伯特轉換的週期方向合成",
    },
    {
      name: "方法8・布林帶均值回歸",
      lock: lockText(
        finalLockStat(
          (methods?.locks ?? []).filter((l) => l.method === "bbands"),
        ),
      ),
      backtest: btText(methods?.bbandsBacktest ?? null),
      status: "與模擬交易布林帶帳戶同規則（20 日、2σ）；穿越日稀少，多數日子持平",
    },
  ];

  return (
    <section className="card" aria-label="八種方法比較">
      <h2>八種方法比較</h2>
      <p className="sub">
        每一方法1行，鎖定成績與回測成績並排；方法6為週頻，與七種日頻方法分開看。
      </p>
      <table className="mini compare-table">
        <thead>
          <tr>
            <th>方法</th>
            <th>鎖定成績（定案）</th>
            <th>回測成績</th>
            <th>狀態</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.name}>
              <td className="compare-name">
                <b>{r.name}</b>
              </td>
              <td data-label="鎖定成績（定案）">{r.lock}</td>
              <td data-label="回測成績">{r.backtest}</td>
              <td data-label="狀態">{r.status}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

// --- 成績頁功能分類（按鈕切換，與今日／持股／觀察名單／板塊／行事曆頁
// 同一做法）：一次只顯示選中那組的區塊，避免資訊塊一直往下長。
// 分組只改變呈現方式——每個區塊的內容、數字與資料來源不變，各組
// 資料切換到該組時才載入（沿用現有 action 與快取）。頁尾計分規則
// 維持收合、不參與切換；上方的方法選擇器常駐，參數區與鎖定快照
// 跟著方法選擇走，連動不變。
//   方法成績：八張方法卡（鎖定／回測視圖）與八種方法比較表，
//     底部另有燈號回放近 1 年摘要卡（完整回放在回測頁）與鎖定
//     快照摺疊區（點一筆展開單筆 payload 明細）
//   八法共識：八法共識區
//   參數優化：參數與自動優化區
// 2026-12-16 整併：個股驗證移至市場頁連漲／連空榜組（它驗證的
// 是那兩張榜）；燈號回放組摘要化；鎖定快照組收進方法成績。
const SCORE_GROUPS = [
  { key: "methods", label: "方法成績" },
  { key: "consensus", label: "八法共識" },
  { key: "params", label: "參數優化" },
] as const;
type ScoreGroupKey = (typeof SCORE_GROUPS)[number]["key"];

/** 鎖定快照收進方法成績組 (2026-12-16 整併）: collapsed by
 *  default so its query only runs once expanded; inside, the
 *  locked-record rows expand one by one to the single payload. */
function SnapshotsFold({
  methodFilter,
}: {
  methodFilter: ScoreMethod | null;
}) {
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <section className="card" aria-label="鎖定快照">
        <h2 style={{ fontSize: 19 }}>鎖定快照</h2>
        <p className="sub">
          每次鎖定預測的完整輸入快照，跟著上方「方法」選單篩選；展開後點任一筆看單筆
          payload 明細。
        </p>
        <button
          type="button"
          className="refresh-btn"
          aria-expanded={false}
          onClick={() => setOpen(true)}
        >
          展開鎖定快照 ▾
        </button>
      </section>
    );
  }
  return (
    <>
      <SnapshotsSection methodFilter={methodFilter} />
      <p style={{ marginTop: 8 }}>
        <button
          type="button"
          className="refresh-btn"
          aria-expanded={true}
          onClick={() => setOpen(false)}
        >
          收合鎖定快照 ▴
        </button>
      </p>
    </>
  );
}

export function ScoresPage({
  ledger,
  preview,
  onGoBacktestLights,
}: {
  ledger: Ledger | undefined;
  preview: Preview | undefined;
  /** Jump to the 回測 page's 燈號回放 group (full replay). */
  onGoBacktestLights: () => void;
}) {
  // Selected functional group (see SCORE_GROUPS). Starts on 方法成績
  // every time the page opens; switching only changes which blocks
  // render — data comes from the same actions/cache, fetched when
  // the group is first opened.
  const [group, setGroup] = useState<ScoreGroupKey>("methods");
  const groupBarRef = useRef<HTMLDivElement | null>(null);
  const alignToBar = useGroupScroll(groupBarRef);
  const selectGroup = (key: ScoreGroupKey) => {
    setGroup(key);
    alignToBar();
  };
  const [view, setView] = useState<HubView>("lock");
  // Method filter （方法下拉選單）: defaults to 方法1 (gp) so the
  // page opens on one method's detail; "all" shows every method's
  // sections; picking one method shows only that method's 成績／
  // 試算／回測／鎖定紀錄 (the 比較 summary is cross-method, so with
  // a single method selected it falls back to that method's 鎖定
  // view and the 比較 button is disabled with a hint).
  const [methodSel, setMethodSel] = useState<string>("method-1");
  const showAll = methodSel === "all";
  const effView: HubView =
    !showAll && view === "compare" ? "lock" : view;
  const selMethod: ScoreMethod | null =
    methodSel === "method-1"
      ? "gp"
      : methodSel === "method-2"
        ? "mantra"
        : methodSel === "method-3"
          ? "tech"
          : methodSel === "method-4"
            ? "arima"
            : methodSel === "method-5"
              ? "lstm"
              : methodSel === "method-6"
                ? "weekly"
                : methodSel === "method-7"
                  ? "hht"
                  : methodSel === "method-8"
                    ? "bbands"
                    : null;
  // 方法3/4/5/7/8 與比較表的資料（getMethodForecasts）與方法6
  // 的資料（getWeeklyExpectation）只在方法成績組、且選中的方法
  // 用得到時才載入；同一 query key／快取，之後切換不重複抓取。
  const methods = useQuery({
    queryKey: ["method-forecasts"],
    queryFn: () => api.getMethodForecasts({}),
    staleTime: 5 * 60 * 1000,
    enabled:
      group === "methods" &&
      (showAll ||
        methodSel === "method-3" ||
        methodSel === "method-4" ||
        methodSel === "method-5" ||
        methodSel === "method-7" ||
        methodSel === "method-8"),
  });
  const weekly = useQuery({
    queryKey: ["weekly-expectation"],
    queryFn: () => api.getWeeklyExpectation({}),
    staleTime: 5 * 60 * 1000,
    enabled: group === "methods" && (showAll || methodSel === "method-6"),
  });
  // A method card's 「前往參數區」 link selects that method at the
  // page level (the params hub follows this selection), switches to
  // the 參數優化 group, then scrolls to the params section.
  useEffect(() => {
    const onSelect = (e: Event) => {
      const detail = (e as CustomEvent<ScoreMethod>).detail;
      const idx = PARAM_METHOD_ORDER.indexOf(detail);
      if (idx < 0) return;
      setMethodSel(`method-${idx + 1}`);
      setGroup("params");
      window.setTimeout(() => {
        document
          .getElementById("scores-params")
          ?.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 60);
    };
    window.addEventListener("scores-params-select", onSelect);
    return () => window.removeEventListener("scores-params-select", onSelect);
  }, []);
  const goMethod = (id: string) => {
    if (id === "consensus") {
      setGroup("consensus");
    } else {
      setGroup("methods");
      if (view === "compare") setView("lock");
    }
    window.setTimeout(() => {
      document
        .getElementById(id)
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 60);
  };
  // 鎖定／回測／比較視圖只作用在方法成績組；從其他組按下時先切回
  // 方法成績組，讓切換的結果看得見。
  const selectView = (v: HubView) => {
    setView(v);
    setGroup("methods");
  };
  return (
    <div className="wrap">
      {/* Functional group switcher + resident controls: sticky under
          the top bar so they stay reachable while scrolling; the
          category button row scrolls horizontally on phones. The
          method selector below the buttons never switches — the
          參數優化 group and the 鎖定快照 fold follow its selection. */}
      <div className="scores-toolbar" ref={groupBarRef}>
        <GroupBar
          groups={SCORE_GROUPS}
          value={group}
          onSelect={selectGroup}
          ariaLabel="成績頁分類"
          className="scores-groupbar"
        />
        <div className="scores-controls">
        <label
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 8,
            fontSize: 13.5,
            fontWeight: 700,
          }}
        >
          方法
          <select
            className="strat-select"
            aria-label="選擇預測方法"
            value={methodSel}
            onChange={(e) => setMethodSel(e.target.value)}
          >
            <option value="all">全部方法</option>
            {(
              [
                ["method-1", "gp"],
                ["method-2", "mantra"],
                ["method-3", "tech"],
                ["method-4", "arima"],
                ["method-5", "lstm"],
                ["method-6", "weekly"],
                ["method-7", "hht"],
                ["method-8", "bbands"],
              ] as const
            ).map(([value, key]) => (
              <option value={value} key={value}>
                {SCORE_METHOD_LABELS[key]}
              </option>
            ))}
          </select>
        </label>
        <div className="seg" role="group" aria-label="預測中樞視圖">
          <button
            type="button"
            className={effView === "lock" ? "on" : ""}
            aria-pressed={effView === "lock"}
            onClick={() => selectView("lock")}
          >
            鎖定
          </button>
          <button
            type="button"
            className={effView === "backtest" ? "on" : ""}
            aria-pressed={effView === "backtest"}
            onClick={() => selectView("backtest")}
          >
            回測
          </button>
          <button
            type="button"
            className={view === "compare" && showAll ? "on" : ""}
            aria-pressed={view === "compare" && showAll}
            disabled={!showAll}
            title={showAll ? undefined : "選全部方法可比較"}
            onClick={() => selectView("compare")}
          >
            比較
          </button>
        </div>
        {!showAll && <span className="compare-hint">選全部方法可比較</span>}
        {showAll && (
          <button
            type="button"
            className="anchor-chip"
            onClick={() => goMethod("consensus")}
          >
            八法共識
          </button>
        )}
        {showAll &&
          (
            [
              ["method-1", "方法1"],
              ["method-2", "方法2"],
              ["method-3", "方法3"],
              ["method-4", "方法4"],
              ["method-5", "方法5"],
              ["method-6", "方法6"],
              ["method-7", "方法7"],
              ["method-8", "方法8"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className="anchor-chip"
              onClick={() => goMethod(id)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {group === "consensus" && <ConsensusSection />}
      {group === "methods" &&
        (view === "compare" && showAll ? (
          <CompareSummary
            ledger={ledger}
            preview={preview}
            methods={methods.data}
            methodsError={methods.isError}
            weekly={weekly.data}
          />
        ) : (
          <>
            {(showAll || methodSel === "method-1") && (
              <ModelScores ledger={ledger} preview={preview} view={effView} />
            )}
            {(showAll || methodSel === "method-2") && (
              <MantraScores ledger={ledger} view={effView} />
            )}
            {(showAll || methodSel === "method-3") && (
              <TechScores
                methods={methods.data}
                view={effView}
                indexQuote={ledger?.indexQuote ?? null}
              />
            )}
            {(showAll || methodSel === "method-4") && (
              <ArimaScores
                methods={methods.data}
                view={effView}
                indexQuote={ledger?.indexQuote ?? null}
              />
            )}
            {(showAll || methodSel === "method-5") && (
              <LstmScores
                methods={methods.data}
                view={effView}
                indexQuote={ledger?.indexQuote ?? null}
              />
            )}
            {(showAll || methodSel === "method-6") && (
              <WeeklyScores weekly={weekly.data} view={effView} />
            )}
            {(showAll || methodSel === "method-7") && (
              <HhtScores
                methods={methods.data}
                view={effView}
                indexQuote={ledger?.indexQuote ?? null}
              />
            )}
            {(showAll || methodSel === "method-8") && (
              <BbandsScores
                methods={methods.data}
                view={effView}
                indexQuote={ledger?.indexQuote ?? null}
              />
            )}
          </>
        ))}
      {group === "methods" && (
        <>
          <SignalReplaySummaryCard onGoFull={onGoBacktestLights} />
          <SnapshotsFold methodFilter={selMethod} />
        </>
      )}
      {group === "params" && <ParamsHub method={selMethod} />}
      <ScoringRules />
    </div>
  );
}
