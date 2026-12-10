// 成績 page module (eight prediction methods, scored separately).
// Split out of pages.tsx; pages.tsx re-exports.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import {
HoldingsTable,
InfoTip,
OutcomeTag,
ProbBar,
VotesTable,
XRow,
arrow,
chgCls,
fmtInt,
fmtPct,
fmtPrice,
fmtSigned
} from "./shared";
import { MANTRAS, MANTRA_NOTES, SNAPSHOT_HOLDINGS, WATCHLIST } from "./data";
import { SnapshotsSection, type ScoreMethod } from "./snapshots";
import { ScenarioBlocks } from "./scenario";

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

function dirText(direction: string): string {
  return direction === "up"
    ? "偏漲"
    : direction === "down"
      ? "偏跌"
      : direction === "flat"
        ? "持平"
        : "—";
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
          b.date.localeCompare(a.date) || (a.kind === "final" ? -1 : 1),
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
        {dirText(latest.direction)}・上漲機率{" "}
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
// The 成績 page is ONE hub for all eight methods: a sticky view switch
// （鎖定 / 回測 / 比較） drives every method card, so each method
// renders its lock table exactly once and its backtest exactly once.
// The 比較 view replaces the old 10-row comparison table with one
// summary row per method; every method card also carries the same
// one-line score summary under its title in the other views. Locks
// and backtests are still scored per method and never combined.

type HubView = "lock" | "backtest" | "compare";

/** 定案 lock record tally for one track (graded rows only;
 *  data-quality-flagged rows never count). */
function finalLockStat(locks: LockRowLike[]): {
  graded: number;
  right: number;
} {
  const finals = locks.filter(
    (l) => l.kind === "final" && l.outcome != null && !l.dataQuality,
  );
  return {
    graded: finals.length,
    right: finals.filter((l) => l.outcome === "right").length,
  };
}

function ScoreLine({ children }: { children: ReactNode }) {
  return <p className="score-line">{children}</p>;
}

// --- 八法共用：參數面板（手動調整＋自動優化） ------------------------------
// One panel per method section, all fed by the single getMethodParams
// query. Parameters steer future trials / locks / backtest replays
// only; the optimizer (runParamOptimization, also scheduled weekly)
// is guarded by the 20 graded locked days rule and walk-forward
// validation, and large moves wait here as pending proposals.

type MethodParamsData = ApiResponse<typeof api, "getMethodParams">;
type MethodParamsEntry = MethodParamsData["methods"][number];

const PARAM_SOURCE_LABEL: Record<string, string> = {
  manual: "手動調整",
  auto: "自動套用",
  pending: "待確認提案",
  approve: "核准套用",
  reject: "駁回提案",
};

function paramDiffLines(
  entry: MethodParamsEntry,
  from: Record<string, number>,
  to: Record<string, number>,
): string[] {
  return entry.defs
    .filter((d) => (from[d.key] ?? d.def) !== (to[d.key] ?? d.def))
    .map(
      (d) =>
        `${d.label}：${(from[d.key] ?? d.def).toFixed(d.decimals)} → ${(to[d.key] ?? d.def).toFixed(d.decimals)}`,
    );
}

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
  const optimize = useMutation({
    mutationFn: async () => await api.runParamOptimization({}),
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
  const busy = save.isPending || optimize.isPending || resolve.isPending;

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
      <h3>參數與自動優化</h3>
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
                {paramDiffLines(entry, entry.current, entry.pending.params).map(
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
            <button
              type="button"
              className="refresh-btn"
              disabled={busy}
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
          <p className="sub">
            自動優化每週一早上執行一次：先以歷史回測做格點搜尋找命中率最高的參數組合，再用
            walk-forward 驗證把關（前段選參、後段驗證，候補參數必須在驗證段贏過現行參數才採用，避免過度擬合）；變動幅度大時列為待確認提案、不自動套用，小幅調整自動套用並留紀錄。參數只影響之後的試算、鎖定與回測，既有鎖定紀錄與成績不重算。
          </p>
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
                    const diffs = paramDiffLines(entry, l.before, l.after);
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

// --- 方法 1：大盤預測模型 -------------------------------------------------

function ModelScores({
  ledger,
  preview,
  view,
}: {
  ledger: Ledger | undefined;
  preview: Preview | undefined;
  view: HubView;
}) {
  const boards = useQuery({
    queryKey: ["stock-boards"],
    queryFn: () => api.getStockBoards({}),
  });
  const bt = preview?.backtest ?? null;

  const m1Lock = finalLockStat(ledger?.predictions ?? []);
  return (
    <section className="card" id="method-1" aria-label="大盤預測模型成績">
      <h2>方法 1・大盤預測模型</h2>
      <p className="sub">
        只預測下一個交易日的加權指數方向與上漲機率（機率 ≥55% 記偏漲、≤45%
        記偏跌、其餘記持平）。實際鎖定紀錄與歷史回測分開呈現、分開計算，不合計；
        兩邊都附對照組（固定猜漲、沿用前一日方向）一起比。
      </p>
      <ScoreLine>
        <span>
          鎖定（定案）：{m1Lock.graded > 0 ? `命中 ${m1Lock.right}/${m1Lock.graded} 筆` : "尚無已驗收紀錄"}
        </span>
        <span>
          回測：{bt ? `三向命中率 ${bt.threeWayRate ?? "—"}%（近 ${bt.days} 日）` : "載入中"}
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
        footerNote="對照組以同一批鎖定紀錄的實際漲跌計算（±0.3% 內記持平）：固定猜漲＝每天都猜漲；沿用前一日方向＝拿前一筆鎖定日的實際方向當今天的方向。這一區只算實際鎖定成績，與回測不相加。"
      />
      </>
      )}

      {view === "backtest" && (
      <>
      <h3 style={{ marginTop: 20 }}>歷史回測（近 60 個交易日・技術訊號子模型）</h3>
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
            持平判定帶 ±0.3% 為本站自訂規則（參考站未公布其容忍幅度）。
            籌碼、夜盤與國際指數訊號沒有歷史序列，回測僅含技術子模型，已如實標示；
            回測成績不併入上方實際鎖定紀錄。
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

      <h3 style={{ marginTop: 20 }}>個股模型榜驗證（連漲／連空・相對大盤）</h3>
      {boards.isPending ? (
        <p style={{ fontSize: 14 }}>個股驗證資料計算中…</p>
      ) : !boards.data?.ok || !boards.data.validation ? (
        <p style={{ fontSize: 14 }}>
          {boards.data?.message ?? "個股驗證資料暫時無法取得。"}
        </p>
      ) : (
        <>
          <div className="stat-grid">
            <div className="stat">
              <div className="v num">
                {boards.data.validation.upHitRate != null
                  ? `${boards.data.validation.upHitRate}%`
                  : "—"}
              </div>
              <div className="l">
                連漲榜・次日贏過大盤（{boards.data.validation.upSamples} 檔次）
              </div>
            </div>
            <div className="stat">
              <div className="v num">
                {boards.data.validation.downHitRate != null
                  ? `${boards.data.validation.downHitRate}%`
                  : "—"}
              </div>
              <div className="l">
                連空榜・次日輸給大盤（{boards.data.validation.downSamples} 檔次）
              </div>
            </div>
            <div className="stat">
              <div className="v num">
                {fmtPct(boards.data.validation.upAvgExcess)}
              </div>
              <div className="l">連漲榜・平均次日相對漲跌</div>
            </div>
            <div className="stat">
              <div className="v num">
                {fmtPct(boards.data.validation.downAvgExcess)}
              </div>
              <div className="l">連空榜・平均次日相對漲跌</div>
            </div>
          </div>
          <p className="sub">
            驗證方法：以個股模型榜同一套規則回放最近{" "}
            {boards.data.validation.evalDays}{" "}
            個交易日，每日榜單（相對機率排序前段，連漲／連空各前 20
            名）看次一交易日相對加權指數的表現；樣本為檔次合計。
            這是歷史回放，與上方大盤模型的實際鎖定紀錄分開計算；
            個股層級不做每日定案／初估鎖定，榜單每日依最新收盤重算（排行頁）。
          </p>
        </>
      )}
      </>
      )}
      <MethodParamsPanel method="gp" />
    </section>
  );
}

// --- 方法 2・口訣歷史回測（1999 至今・日線近似） ---------------------------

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
  }, [query.data, refresh]);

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
      <h2 style={{ fontSize: 19 }}>口訣歷史回測（長歷史）</h2>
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
          <p className="sub" style={{ marginTop: 10 }}>
            命中率＝方向對 ÷（方向對＋方向錯），未明確判定不列入分母（與上方即時統計同一慣例）；
            判讀門檻：命中率 ≥55% 記「偏有效」、≤45% 記「偏無效」，其間記「未分高下」（判定次數未滿 20 次記「樣本不足」）。
          </p>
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
        回測結果與上方自 2026-11-26 起的即時觀察紀錄分開計算、永不合計；歷史有效不代表未來有效。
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

// --- 方法 2：口訣預測（自今日頁移入） -------------------------------------

function MantraScores({
  ledger,
  view,
}: {
  ledger: Ledger | undefined;
  view: HubView;
}) {
  const days = ledger?.days ?? [];
  const [selectedDate, setSelectedDate] = useState<string>("");
  const [tab, setTab] = useState<"daily" | "stats" | "backtest">("daily");
  // The hub's view switch steers this section too: 回測 view opens
  // the backtest tab, 鎖定 view returns to the daily judgments.
  useEffect(() => {
    if (view === "backtest") setTab("backtest");
    else if (view === "lock") setTab("daily");
  }, [view]);
  const [showMantras, setShowMantras] = useState(false);
  const effectiveDate = selectedDate || days[0]?.date || "2026-11-27";
  const selectedDay = days.find((d) => d.date === effectiveDate) ?? null;
  const latestDay = days[0] ?? null;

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
        <h2>方法 2・口訣預測</h2>
        <p className="sub">
          以八條口訣對照當日盤勢做情境判斷、收盤後驗收；這裡只計預測準不準，買賣執行在「模擬交易」頁的口訣策略帳本。
          與方法 1（大盤預測模型）分開呈現、各自計分。
        </p>
        <ScoreLine>
          <span>
            每日判定（{days.length} 日）：方向對 {formalRight}・方向錯 {formalWrong}・未明確判定 {formalUnclear}
          </span>
          <span>
            口訣策略帳本（模擬交易頁）：{pf ? `總值 NT$${fmtInt(pf.totalAssets)}` : "載入中"}
          </span>
        </ScoreLine>
        <div className="note-box" style={{ marginTop: 0, marginBottom: 14 }}>
          <b>最新一筆判斷</b>：口訣無盤前預測——本方法在盤中（09:05／12:10／13:20）依當日盤勢判斷、收盤後驗收，沒有開盤前鎖定的預測。
          {latestDay ? (
            <>
              最新判斷為上一交易日 {latestDay.date} 的收盤驗收：加權指數收{" "}
              {fmtPrice(latestDay.close ?? 0)}（{fmtPct(latestDay.changePct)}），當日判定{" "}
              {dayOutcome(latestDay) === "right"
                ? "方向對"
                : dayOutcome(latestDay) === "wrong"
                  ? "方向錯"
                  : "未明確判定"}
              （詳見下方「每日判斷」分頁）。
            </>
          ) : (
            "目前尚無每日紀錄。"
          )}
        </div>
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
        <h3>歷史日期</h3>
        <p className="sub">選日期查看該日的口訣情境判斷、收盤回顧與驗證紀錄</p>
        <div className="datebar">
          <input
            type="date"
            aria-label="選擇日期"
            value={effectiveDate}
            min="2026-11-26"
            onChange={(e) => setSelectedDate(e.target.value)}
          />
          {days.map((d) => (
            <button
              key={d.date}
              type="button"
              className={`date-chip ${d.date === effectiveDate ? "on" : ""}`}
              onClick={() => setSelectedDate(d.date)}
            >
              {d.date.slice(5).replace("-", "/")}
            </button>
          ))}
        </div>
        <p className="sub" style={{ margin: 0 }}>
          目前有紀錄的日期：{days.map((d) => d.date).join("、") || "尚無"}；
          之後每個交易日由排程新增。
        </p>

        <h3 style={{ marginTop: 18 }}>情境判斷・{effectiveDate}</h3>
        <p className="sub">口訣情境對照（觀察用，非操作建議）</p>
        {selectedDay ? (
          <>
            {selectedDay.matched ? <ScenarioBlocks text={selectedDay.matched} /> : <p className="sub">尚無情境判斷。</p>}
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
            <p className="sub" style={{ marginTop: 8 }}>
              觀察自 2026-11-26 開始，目前累積 {days.length}{" "}
              日，樣本不足以計算有意義的勝率；累積約 20 個交易日後再做初步判讀。
            </p>
          </>
        ) : (
          <p style={{ fontSize: 14 }}>
            {effectiveDate} 尚無每日紀錄（目前有紀錄的是{" "}
            {days.map((d) => d.date).join("、")}）。
          </p>
        )}

        <h3 style={{ marginTop: 18 }}>
          收盤回顧・{effectiveDate.slice(5).replace("-", "/")}
        </h3>
        {selectedDay ? (
          <>
            <p style={{ margin: "6px 0", fontSize: 14 }}>
              加權指數收 {fmtPrice(selectedDay.close ?? 0)} 點，
              {selectedDay.changePoints != null &&
              selectedDay.changePoints >= 0
                ? "上漲"
                : "下跌"}{" "}
              {fmtPrice(Math.abs(selectedDay.changePoints ?? 0))} 點（
              {fmtPct(selectedDay.changePct)}），開{" "}
              {fmtPrice(selectedDay.open ?? 0)}、高{" "}
              {fmtPrice(selectedDay.high ?? 0)}、低{" "}
              {fmtPrice(selectedDay.low ?? 0)}，昨收{" "}
              {fmtPrice(selectedDay.prevClose ?? 0)}。
            </p>
            <p style={{ margin: "6px 0", fontSize: 14 }}>
              <b>對答案（收盤驗收）：</b>
              {selectedDay.verdict}
            </p>
            <p style={{ margin: "6px 0", fontSize: 14 }}>
              當日模擬交易 {selectedDay.trades.filter((t) => t.mantra !== "").length}{" "}
              筆（口訣觸發）。
            </p>
            <p className="sub" style={{ margin: "2px 0 0" }}>
              收盤驗收規則：01
              賣出假設以「收盤漲幅 ÷
              盤中最大漲幅」判定——不到一半為方向對、守住八成以上為方向錯、之間為未明確判定；07／03
              橫盤以收盤是否守住 ±0.3% 帶判定。沒有訊號就是不交易。
            </p>
          </>
        ) : (
          <p style={{ fontSize: 14 }}>{effectiveDate} 尚無收盤紀錄。</p>
        )}
        <h3 style={{ marginTop: 18 }}>口訣驗證紀錄</h3>
        <p className="sub">每日情境對照與收盤判定・僅供事後驗證</p>
        <div className="stat-grid mantra-verification-stats">
          <div className="stat">
            <div className="v num">{days.length}</div>
            <div className="l">觀察天數</div>
          </div>
          <div className="stat">
            <div className="v num">
              {(ledger?.mantraStats ?? []).reduce((s, x) => s + x.appear, 0)}
            </div>
            <div className="l">訊號次數</div>
          </div>
          <div className="stat">
            <div className="v num">{formalRight}</div>
            <div className="l">方向對</div>
          </div>
          <div className="stat">
            <div className="v num">{formalWrong}</div>
            <div className="l">方向錯</div>
          </div>
          <div className="stat">
            <div className="v num">{formalUnclear}</div>
            <div className="l">未明確判定</div>
          </div>
        </div>
        <p className="sub" style={{ margin: "2px 0 8px" }}>
          正式判定不含 05 弱訊號。
        </p>
        {days.map((d) => (
          <XRow
            key={d.id}
            head={
              <>
                <span className="mantra-verification-day">
                  <b>{d.date}</b>
                  {d.close != null && <span className="num">收 {fmtPrice(d.close)} 點</span>}
                  {d.changePct != null && <span className={`num ${chgCls(d.changePct)}`}>{fmtPct(d.changePct)}</span>}
                </span>
                <OutcomeTag outcome={dayOutcome(d)} />
              </>
            }
          >
            {d.matched && <ScenarioBlocks text={d.matched} />}
            <div className="report-scenario-verdict">
              <h4>收盤驗收</h4>
              <p>{d.verdict || "尚無驗收紀錄。"}</p>
            </div>
          </XRow>
        ))}
        </>
        )}

        {tab === "stats" && (
        <>
        <h3>八條口訣・出現與判定統計</h3>
        <p className="sub">
          逐日累計每條口訣的出現次數與方向對／錯／未明確判定・觀察自 2026-11-26
          起，目前 {days.length} 天；整體總計見「每日判斷」分頁的口訣驗證紀錄。
        </p>
        <p className="sub" style={{ margin: "2px 0 4px" }}>
          本週模擬交易 {mantraTrades.length}{" "}
          筆。正式情境判定共 {formalRight + formalWrong + formalUnclear}{" "}
          次（01、04、07／03）；05 於 11/27
          盤中出現偏陰弱訊號，未執行交易、結果未明確判定，不列入上述正式判定計數。
        </p>
        <div className="note-box" style={{ margin: "10px 0 14px" }}>
          <b>樣本門檻：</b>每條口訣約出現 <b>5–10 次</b>才可初步判讀勝率，
          <b>20 次以上</b>
          較有信心。目前每條最多僅出現 {maxAppear}{" "}
          次，<b>樣本不足，不計算勝率</b>
          ——勝率欄一律顯示「—」，僅呈現逐日紀錄與累計次數；待次數達門檻後，勝率會自動顯示。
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
          <span className="r">勝率</span>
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
                    出現 {appear}・對 {right}・錯 {wrong}・未判定 {unclear}・勝率{" "}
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
          <span>走勢點由左至右：{days.slice().reverse().map((d) => d.date.slice(5).replace("-", "/")).join("、")}</span>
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
        <MethodParamsPanel method="mantra" />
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
}: {
  ledger: Ledger | undefined;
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
          口訣策略・完整帳本{" "}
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
            {pf.era >= 2 ? (
              <p className="kv" style={{ margin: "4px 0" }}>
                重新開局（{pf.openDate}）：現金 NT$1,000,000、持股
                0，開局總值 NT$1,000,000。目前較開局{" "}
                <b className={chgCls(pf.totalAssets - pf.openingTotal)}>
                  {fmtSigned(pf.totalAssets - pf.openingTotal)}（
                  {fmtPct(
                    ((pf.totalAssets - pf.openingTotal) / pf.openingTotal) *
                      100,
                  )}
                  ）
                </b>
                。交易全由口訣觸發（費用 0、整張買賣）；2026-11-26
                的舊帳本已封存，見下方封存紀錄。
              </p>
            ) : (
              <p className="kv" style={{ margin: "4px 0" }}>
                開局（2026-11-26）：現金 NT$1,000,000 ＋ 16 檔各 1
                張，開局總值 NT${fmtInt(pf.openingTotal)}。目前較開局{" "}
                <b className={chgCls(pf.totalAssets - pf.openingTotal)}>
                  {fmtSigned(pf.totalAssets - pf.openingTotal)}（
                  {pf.openingTotal > 0
                    ? fmtPct(
                        ((pf.totalAssets - pf.openingTotal) /
                          pf.openingTotal) *
                          100,
                      )
                    : "—"}
                  ）
                </b>
                ，尚無任何口訣觸發交易時，全數來自持股漲跌。
              </p>
            )}

            <h4 className="sim-h">
              {pf.era >= 2 ? "模擬持股" : "模擬持股（16 檔）"}
            </h4>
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

            <h4 className="sim-h">
              自選股（候選 {PICK_CODES.length} 檔・最多同時持有 10 檔）
            </h4>
            <table className="mini">
              <thead>
                <tr>
                  <th>代號</th>
                  <th>名稱</th>
                  <th className="r">最新價</th>
                  <th className="r">漲跌幅</th>
                  <th className="r">持有股數</th>
                  <th className="hide-m">狀態</th>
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
            )}
            <XRow head={<span>開局起始持有（2026-11-26・{openingTrades.length} 筆）</span>}>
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
                開局起始持有不扣現金，金額合計 NT$
                {fmtInt(
                  openingTrades.reduce((s, t) => s + t.amount, 0),
                )}
                。
              </p>
            </XRow>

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
                  。2026-12-10
                  起新帳本以現金 NT$1,000,000、零持股重新開局；本封存紀錄不刪除、不重算。
                </p>
                <h4 className="sim-h">封存時持股</h4>
                {pf.archive.positions.length > 0 ? (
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
                ) : (
                  <p className="kv" style={{ margin: "4px 0" }}>
                    封存時無持股。
                  </p>
                )}
                <h4 className="sim-h">封存交易紀錄</h4>
                {pf.archive.trades.length > 0 ? (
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

            <div className="note-box">
              <b>規則說明：</b>
              目標是股票總市值＋現金最大化。16
              檔核心持股各至少保留 1
              張，賣出只賣超過 1
              張的部分；自選股最多 5
              檔，換股須先賣掉整檔；整張買賣、不買零股；不當沖，當日買進不能當日賣出（伺服器端強制）。交易點只有日盤三個（開盤
              09:05、盤中約 12:10、尾盤約
              13:20），盤後與夜盤訊號只作隔日依據。手續費
              0、做多 only。所有買賣由助手依總值最大化決定並記錄，不設手動買賣表單。
            </div>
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

// --- 方法 3／四／五共用：回測與鎖定紀錄 -----------------------------------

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
  // Data-quality-flagged rows stay in the table as records but are
  // removed from every statistic below (hit rate and both control
  // groups), exactly as if the invalid lock had never been scored.
  const excluded = rows.filter((l) => l.dataQuality).length;
  const asc = rows
    .filter((l) => !l.dataQuality)
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date));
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
    const prevCls = i > 0 ? actualClass(asc[i - 1]?.actualChangePct ?? null) : null;
    if (prevCls != null) {
      prevTotal += 1;
      if (prevCls === cls) prevHits += 1;
    }
  });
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
              {rows.map((p) => {
                // Stored outcome wins; before it is written, fall back
                // to the live post-close comparison (display only —
                // the stats above never see these values).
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
                  <td>{dirText(p.direction)}</td>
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

// --- 方法 3：技術指標投票 ---------------------------------------------------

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
        方法 3・技術指標投票
        <InfoTip text="八個指標投票：KD、RSI、MACD、均線（MA5／MA20）、布林通道五個技術指標，加上三個國際指標——美股大盤（S&P 500／那斯達克／道瓊平均漲跌）、日經 225、韓國 KOSPI——各自依公開規則給出隔日方向訊號，多數決決定方向；上漲機率＝50%＋淨票數×5 個百分點，再套同一套門檻（≥55% 偏漲、≤45% 偏跌、其餘持平）。技術指標以加權指數收盤序列計算（證交所 FMTQIK）；FMTQIK 只有收盤價，KD 的 RSV 以近 9 日收盤區間近似，如實標示。國際指標用目標日之前最近一個該市場交易日的漲跌：超過 +0.3% 投偏漲、低於 −0.3% 投偏跌、其餘中性；美股為隔夜收盤，日韓開盤雖早於台股，但鎖定時點（21:30／07:30）當日盤尚未收，用前一交易日收盤；資料過時（逾 6 天）或未取得時該票自動中性並在數值欄標示。" />
      </h2>
      <p className="sub">
        八指標投票（五技術＋三國際），多數決決定方向；與專注頁共用同一套指標投票渲染與規則。
      </p>
      <ScoreLine>
        <span>
          鎖定（定案）：{lockStat.graded > 0 ? `命中 ${lockStat.right}/${lockStat.graded} 筆` : "尚無已驗收紀錄"}
        </span>
        <span>
          回測：{bt ? `三向命中率 ${bt.threeWayRate ?? "—"}%（近 ${bt.days} 日）` : "載入中"}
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
            {dirText(t.direction)}・上漲機率 {t.probability.toFixed(1)}%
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
      <h3>歷史回測（近 60 個交易日）</h3>
      <MethodBacktestBlock
        bt={bt}
        note="回測以同一套八指標投票規則逐日回放（技術指標只用當日以前的收盤計算；國際票用目標日之前最近一個該市場交易日）；對照組用同樣的三向規則（±0.3% 內記持平）評分。回測與實際鎖定紀錄分開計算，不合計。"
      />
      </>
      )}
      <MethodParamsPanel method="tech" />
    </section>
  );
}

// --- 方法 4：ARIMAX 統計基準 ------------------------------------------------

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
        方法 4・ARIMAX 統計基準
        <InfoTip text="在 ARIMA 之外加入外生變數：對加權指數收盤差分序列配適 ARIMAX(p,1,q)（p、q 在 0–2 間以 AIC 選階、迭代條件最小平方法估計），外生變數是目標日開盤前已知、且統計上領先台股的兩個國際訊號——美股大盤（S&P 500／那斯達克／道瓊）平均漲跌與日韓大盤（KOSPI／日經 225）平均漲跌，各取目標日之前最近一個交易日；係數由歷史資料配適估計（美股／日韓每漲 1% 對台股隔日點數的平均影響），不是人工設定。預測隔日收盤；上漲機率＝Φ（預測漲幅／殘差 σ）（常態假設），再套同一套門檻（≥55% 偏漲、≤45% 偏跌、其餘持平）。定位是統計基準：複雜方法要先贏過它才有意義。國際指數來源暫時無回應時，本次配適退回 ARIMA 單變量並在模型階數欄如實標示。" />
      </h2>
      <p className="sub">
        ARIMA 加美股／日韓外生變數的統計基準；複雜方法要先贏過它才有意義。
      </p>
      <ScoreLine>
        <span>
          鎖定（定案）：{lockStat.graded > 0 ? `命中 ${lockStat.right}/${lockStat.graded} 筆` : "尚無已驗收紀錄"}
        </span>
        <span>
          回測：{bt ? `三向命中率 ${bt.threeWayRate ?? "—"}%（近 ${bt.days} 日）` : "載入中"}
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
            {dirText(a.direction)}・上漲機率 {a.probability.toFixed(1)}%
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
      <h3>歷史回測（近 60 個交易日）</h3>
      <MethodBacktestBlock
        bt={bt}
        note="回測逐日以當日以前的收盤重新配適 ARIMAX（滾動視窗 160 日；外生變數只用目標日之前已收盤的美股／日韓交易日）再預測次日；對照組用同樣的三向規則（±0.3% 內記持平）評分。回測與實際鎖定紀錄分開計算，不合計。"
      />
      </>
      )}
      <MethodParamsPanel method="arima" />
    </section>
  );
}

// --- 方法 5：LSTM 深度學習（AI 序列預測） -----------------------------------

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
        方法 5・LSTM 深度學習（AI 序列預測）
        <InfoTip text="以 AI 做序列學習式判讀：輸入與 LSTM 相同的序列特徵——近 30 個交易日的加權指數收盤、漲跌幅、KD、RSI、MACD、MA5／MA20，加上最新法人（外資＋投信）買賣超、融資餘額變化、台指期夜盤與國際指數（美股三大指數隔夜漲跌、韓國 KOSPI 與日經 225 最新漲跌），由 AI 推估隔日上漲機率，套同一套門檻（≥55% 偏漲、≤45% 偏跌、其餘持平）。本站執行環境不做本機神經網路權重訓練，預測於每日鎖定時由 AI 產生，方法限制如實標示；也不做歷史回測（AI 無法回放過去），只累積實際鎖定紀錄驗收。" />
      </h2>
      <p className="sub">
        AI 序列預測，於每日鎖定時產生；不做歷史回測，只累積鎖定紀錄驗收。
      </p>
      <ScoreLine>
        <span>
          鎖定（定案）：{lockStat.graded > 0 ? `命中 ${lockStat.right}/${lockStat.graded} 筆` : "尚無已驗收紀錄"}
        </span>
        <span>回測：無（AI 無法回放過去）</span>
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
            {dirText(l.direction)}・上漲機率{" "}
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
      <MethodParamsPanel method="lstm" />
    </section>
  );
}

// --- 方法 6：週期望值預測 ---------------------------------------------------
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
  const tally = (days: number) => {
    const rows = (weekly?.locks ?? []).filter(
      (l) => l.windowDays === days && l.outcome != null,
    );
    return {
      graded: rows.length,
      right: rows.filter((r) => r.outcome === "right").length,
    };
  };
  const selTally = tally(sel);
  const band = weekly?.flatBand ?? 0.3;
  const lockText = (t: { graded: number; right: number }) =>
    t.graded > 0 ? `命中 ${t.right}/${t.graded} 筆` : "尚無已驗收紀錄";
  return (
    <section className="card" id="method-6" aria-label="週期望值預測成績">
      <h2>
        方法 6・週期望值預測
        <InfoTip text="唯一週頻方法：用過去一段時間的平均週漲幅當下週的期望值。兩個窗口分開計算、分開計分——窗口長度與持平帶寬是本方法的參數，可在下方參數面板調整（預設過去 3 個月約 60 個交易日、過去 6 個月約 120 個交易日，持平帶 ±0.3%）：期望值高於持平帶偏漲、低於負持平帶偏跌、其餘持平。每週五收盤後鎖定下週方向，次週五收盤後以該週實際漲幅（週末收盤 vs 前一週末收盤）驗收。資料為證交所 FMTQIK 加權指數日線；本方法沒有機率，期望週漲幅本身就是預測。" />
      </h2>
      <p className="sub">
        兩個窗口（預設過去 3 個月／6 個月）的平均週漲幅當期望值，專猜下週加權指數漲跌；兩窗口分開計分。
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
        <span>
          回測：
          {windows.length > 0
            ? windows
                .map(
                  (w) =>
                    `${w.label} ${
                      w.backtest
                        ? `三向命中率 ${w.backtest.threeWayRate ?? "—"}%（${w.backtest.days} 週）`
                        : "—"
                    }`,
                )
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
              ? `（目標週五 ${weekly.targetWeekEnd}・以 ${weekly.asOf} 收盤即時計算，尚未鎖定；每週五收盤後鎖定）`
              : ""}
          </h3>
          {win && win.expectedPct != null && win.direction != null ? (
            <>
              <div
                className={`pred-dir ${win.direction === "up" ? "up" : win.direction === "down" ? "down" : ""}`}
              >
                {dirText(win.direction)}・期望週漲幅 {fmtPct(win.expectedPct)}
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
                    <td>{dirText(win.direction)}</td>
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
                      <td>{dirText(p.direction)}</td>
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
              <p className="sub" style={{ marginTop: 6 }}>
                鎖定當下另存依據：{locks[0]?.basis || "—"}
              </p>
            </>
          )}
        </>
      )}
      {view === "backtest" && (
        <>
          <h3>歷史回測（週頻回放・{win?.label ?? ""}窗口）</h3>
          <MethodBacktestBlock
            bt={win?.backtest ?? null}
            recentLabel="最近 20 週回測（由新到舊）"
            note={`回測以同一規則逐週回放：每週五收盤後以當時可得的過去 ${sel} 個交易日算平均週漲幅、猜次週方向，再與次週實際週漲幅對照（±${band}% 內記持平）；對照組為固定猜漲與沿用前一週方向。統計格的筆數單位是「週」。回測與實際鎖定紀錄分開計算，不合計；兩窗口也分開計分。`}
          />
        </>
      )}
      <MethodParamsPanel method="weekly" />
    </section>
  );
}

// --- 方法 7：HHT 週期預測（EMD＋希爾伯特轉換） ------------------------------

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
        方法 7・HHT 週期預測
        <InfoTip text="希爾伯特-黃轉換（Hilbert-Huang Transform）：先以經驗模態分解（EMD）把加權指數收盤序列拆成數個本質模態函數（IMF，每個對應一個時間尺度的波動）與一條長期趨勢殘差，再對每個 IMF 做希爾伯特轉換，取瞬時相位、瞬時頻率與振幅——由瞬時頻率得到各分量的週期（天），由相位速度方向判斷該分量目前往上還是往下。各分量以變異數（能量）占比加權，加上趨勢分量的 10 日斜率，合成 −1～+1 的方向分數，再線性映射為上漲機率，套全站共同門檻（≥55% 偏漲、≤45% 偏跌、其餘持平；驗收 ±0.3% 持平帶）。EMD 的篩分用三次樣條包絡、SD<0.25 停止；希爾伯特轉換以 FFT 解析訊號計算。全部是確定性的古典訊號處理，沒有 AI 參與。" />
      </h2>
      <p className="sub">
        把指數拆成不同時間尺度的波動與長期趨勢，看目前站在哪個週期的哪個位置。
      </p>
      <ScoreLine>
        <span>
          鎖定（定案）：{lockStat.graded > 0 ? `命中 ${lockStat.right}/${lockStat.graded} 筆` : "尚無已驗收紀錄"}
        </span>
        <span>
          回測：{bt ? `三向命中率 ${bt.threeWayRate ?? "—"}%（近 ${bt.days} 日）` : "載入中"}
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
            {dirText(h.direction)}・上漲機率 {h.probability.toFixed(1)}%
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
      <h3>歷史回測（近 60 個交易日）</h3>
      <MethodBacktestBlock
        bt={bt}
        note="回測逐日只用當日以前的收盤做 EMD 分解與希爾伯特轉換（窗口 160 日）再預測次日；對照組用同樣的三向規則（±0.3% 內記持平）評分。回測與實際鎖定紀錄分開計算，不合計。"
      />
      </>
      )}
      <MethodParamsPanel method="hht" />
    </section>
  );
}

type BollingerAccount = ApiResponse<typeof api, "getSimAccounts">["accounts"][number];
type BollingerRun = ApiResponse<typeof api, "getStrategyPositions">["runs"][number];

function bollingerRunText(run: BollingerRun | undefined, loading: boolean) {
  if (loading) return "載入中";
  if (!run) return "尚無保存的回測紀錄";
  return `${run.runSymbol}・${run.runFrom} ～ ${run.runTo}・${run.orderCount} 筆委託`;
}

function CompareSummary({
  ledger,
  preview,
  methods,
  weekly,
  bollinger,
  bollingerRun,
  bollingerLoading,
}: {
  ledger: Ledger | undefined;
  preview: Preview | undefined;
  methods: Methods | undefined;
  weekly: Weekly | undefined;
  bollinger: BollingerAccount | undefined;
  bollingerRun: BollingerRun | undefined;
  bollingerLoading: boolean;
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
      : "回測載入中";

  const rows: Array<{
    name: string;
    lock: string;
    backtest: string;
    status: string;
  }> = [
    {
      name: "方法 1・大盤預測模型",
      lock: lockText(m1Lock),
      backtest: bt
        ? `三向命中率 ${bt.threeWayRate ?? "—"}%（對照組較強者 ${bestControl ?? "—"}%）`
        : "回測載入中",
      status: "回測僅含技術子模型；鎖定與回測分開計算",
    },
    {
      name: "方法 2・口訣預測",
      lock: `每日判定 ${days.length} 日：對 ${fr}・錯 ${fw}・未明確判定 ${fu}`,
      backtest:
        mantraSnap && mantraBest && mantraWorst
          ? `命中率最高 ${mantraBest.mantra} 號 ${mantraBest.hitRate}%・最低 ${mantraWorst.mantra} 號 ${mantraWorst.hitRate}%（${fmtInt(mantraSnap.sessions)} 個交易日）`
          : "回測待更新（見方法 2）",
      status: ledger?.portfolio
        ? `口訣策略帳本總值 ${fmtInt(ledger.portfolio.totalAssets)}（開局總值已移除，帳本在模擬交易頁）；樣本不足，不計算勝率`
        : "口訣策略帳本載入中",
    },
    {
      name: "方法 3・技術指標投票",
      lock: lockText(techLock),
      backtest: btText(techBt),
      status: "八指標多數決（五技術＋三國際）；回測不代表實際成績",
    },
    {
      name: "方法 4・ARIMAX 統計基準",
      lock: lockText(arimaLock),
      backtest: btText(arimaBt),
      status: "指數自身歷史＋美股／日韓外生變數；基準本色多為持平",
    },
    {
      name: "方法 5・LSTM 深度學習",
      lock: lockText(lstmLock),
      backtest: "無歷史回測",
      status: "AI 序列預測；只累積鎖定紀錄",
    },
    {
      name: "方法 6・週期望值預測",
      lock: (() => {
        const t = (days: number) => {
          const rows = (weekly?.locks ?? []).filter(
            (l) => l.windowDays === days && l.outcome != null,
          );
          return rows.length > 0
            ? `命中 ${rows.filter((r) => r.outcome === "right").length}／${rows.length} 筆`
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
      status: "週頻：每週五鎖定下週方向；兩窗口分開計分，不與日頻方法合計",
    },
    {
      name: "方法 7・HHT 週期預測",
      lock: lockText(
        finalLockStat(
          (methods?.locks ?? []).filter((l) => l.method === "hht"),
        ),
      ),
      backtest: btText(methods?.hhtBacktest ?? null),
      status: "EMD＋希爾伯特轉換的週期方向合成；與其他方法分開計分",
    },
    {
      name: "布林通道策略（方法8・布林帶均值回歸）",
      lock: "不適用（條件交易）",
      backtest: bollingerRunText(bollingerRun, bollingerLoading),
      status: bollinger
        ? `0050 模擬報酬 ${fmtPct(bollinger.returnSinceStartPct)}・${bollinger.tradeCount} 筆交易`
        : "模擬帳戶依上下軌穿越訊號交易 0050",
    },
  ];

  return (
    <section className="card" aria-label="八種方法比較">
      <h2>八種方法比較</h2>
      <p className="sub">
        各方法分開呈現。方法 6按週評估；方法 8看策略回測紀錄和模擬報酬。
      </p>
      <table className="mini">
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
              <td>
                <b>{r.name}</b>
              </td>
              <td>{r.lock}</td>
              <td>{r.backtest}</td>
              <td>{r.status}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export function ScoresPage({
  ledger,
  preview,
  onGoBacktest,
  onGoSim,
}: {
  ledger: Ledger | undefined;
  preview: Preview | undefined;
  onGoBacktest: () => void;
  onGoSim: () => void;
}) {
  const methods = useQuery({
    queryKey: ["method-forecasts"],
    queryFn: () => api.getMethodForecasts({}),
    staleTime: 5 * 60 * 1000,
  });
  const weekly = useQuery({
    queryKey: ["weekly-expectation"],
    queryFn: () => api.getWeeklyExpectation({}),
    staleTime: 5 * 60 * 1000,
  });
  const [view, setView] = useState<HubView>("lock");
  // Method filter （方法下拉選單）: "all" shows every method's
  // sections; picking one method shows only that method's 成績／
  // 試算／回測／鎖定紀錄. Defaults to 方法 1 so the page opens
  // with a single method instead of all seven expanded.
  const [methodSel, setMethodSel] = useState<string>("method-1");
  const showAll = methodSel === "all";
  const showBollinger = showAll || methodSel === "method-8";
  const bollingerSim = useQuery({
    queryKey: ["sim-accounts"],
    queryFn: () => api.getSimAccounts({}),
    enabled: showBollinger,
    staleTime: 60_000,
    select: (data) => data.accounts.find((account) => account.key === "bbands"),
  });
  const bollingerRuns = useQuery({
    queryKey: ["strategyPositions"],
    queryFn: () => api.getStrategyPositions({}),
    enabled: showBollinger,
    staleTime: 60_000,
    select: (data) => data.runs.find((run) => run.strategy === "bbands"),
  });
  const effView: HubView =
    !showAll && view === "compare" ? "lock" : view;
  const goMethod = (id: string) => {
    if (view === "compare") setView("lock");
    window.setTimeout(() => {
      document
        .getElementById(id)
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 60);
  };

  return (
    <div className="wrap">
      <div className="subnav">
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
            <option value="method-1">方法 1・大盤預測模型</option>
            <option value="method-2">方法 2・口訣預測</option>
            <option value="method-3">方法 3・技術指標投票</option>
            <option value="method-4">方法 4・ARIMAX 統計基準</option>
            <option value="method-5">方法 5・LSTM 深度學習</option>
            <option value="method-6">方法 6・週期望值預測</option>
            <option value="method-7">方法 7・HHT 週期預測</option>
            <option value="method-8">布林通道策略（方法8・布林帶均值回歸）</option>
          </select>
        </label>
        <div className="seg" role="group" aria-label="預測中樞視圖">
          <button
            type="button"
            className={effView === "lock" ? "on" : ""}
            aria-pressed={effView === "lock"}
            onClick={() => setView("lock")}
          >
            {methodSel === "method-8" ? "模擬成績" : "鎖定"}
          </button>
          <button
            type="button"
            className={effView === "backtest" ? "on" : ""}
            aria-pressed={effView === "backtest"}
            onClick={() => setView("backtest")}
          >
            回測
          </button>
          {showAll && (
            <button
              type="button"
              className={view === "compare" ? "on" : ""}
              aria-pressed={view === "compare"}
              onClick={() => setView("compare")}
            >
              比較
            </button>
          )}
        </div>
        {showAll &&
          (
            [
              ["method-1", "方法 1"],
              ["method-2", "方法 2"],
              ["method-3", "方法 3"],
              ["method-4", "方法 4"],
              ["method-5", "方法 5"],
              ["method-6", "方法 6"],
              ["method-7", "方法 7"],
              ["method-8", "方法 8"],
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
      {view === "compare" && showAll ? (
        <CompareSummary
          ledger={ledger}
          preview={preview}
          methods={methods.data}
          weekly={weekly.data}
          bollinger={bollingerSim.data}
          bollingerRun={bollingerRuns.data}
          bollingerLoading={bollingerRuns.isPending}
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
          {showBollinger && (
            <section id="method-8" className="card">
              <h2>布林通道策略（方法8・布林帶均值回歸）</h2>
              <p className="sub">模擬帳戶以 0050 執行，價格下穿下軌時買進，上穿上軌時賣出。策略依價格條件產生交易訊號。</p>
              {effView === "backtest" ? (
                <>
                  <p>{bollingerRunText(bollingerRuns.data, bollingerRuns.isPending)}</p>
                  <button type="button" className="refresh-btn" onClick={onGoBacktest}>前往回測</button>
                </>
              ) : (
                <>
                  <p>{bollingerSim.data
                    ? `自 ${bollingerSim.data.startDate} 開局・報酬 ${fmtPct(bollingerSim.data.returnSinceStartPct)}・最大回撤 ${fmtPct(bollingerSim.data.maxDrawdownPct)}・${bollingerSim.data.tradeCount} 筆交易`
                    : bollingerSim.isPending ? "模擬帳本載入中…" : "尚無可讀取的模擬帳本。"}</p>
                  <button type="button" className="refresh-btn" onClick={onGoSim}>前往模擬交易</button>
                </>
              )}
              <MethodParamsPanel method="bbands" />
            </section>
          )}
        </>
      )}
      {methodSel !== "method-8" && <SnapshotsSection
        methodFilter={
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
                          : null
        }
      />}
    </div>
  );
}
