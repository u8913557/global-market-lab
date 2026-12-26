// pages-scores/params — P3 自 pages-scores.tsx 拆出（原檔改為 barrel，
// import 路徑不變）；本檔內容為原檔逐字搬移，行為不變。
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { paramDiffLines } from "../shared";
import { SCORE_METHOD_LABELS } from "../snapshots";
import type { ScoreMethod } from "../snapshots";
import { STALE, qk } from "../query-keys";
import { DIRECTION_DOWN_THRESHOLD, DIRECTION_UP_THRESHOLD, HIT_RATE_EFFECTIVE_THRESHOLD, HIT_RATE_INEFFECTIVE_THRESHOLD } from "../../../server/src/shared/constants";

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
    queryKey: qk.methodParams(),
    queryFn: () => api.getMethodParams({}),
    staleTime: STALE.realtime,
  });
  const entry = q.data?.methods.find((m) => m.method === method) ?? null;
  const [draftText, setDraftText] = useState<Record<string, string> | null>(
    null,
  );
  const [msg, setMsg] = useState("");
  const [showLog, setShowLog] = useState(false);

  const invalidateAll = () => {
    void queryClient.invalidateQueries({ queryKey: qk.methodParams() });
    void queryClient.invalidateQueries({ queryKey: qk.methodForecasts() });
    void queryClient.invalidateQueries({ queryKey: qk.weeklyExpectation() });
    void queryClient.invalidateQueries({ queryKey: qk.mantraBacktest() });
    void queryClient.invalidateQueries({ queryKey: qk.predictionPreview() });
    void queryClient.invalidateQueries({ queryKey: qk.ledger() });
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

function goToParams(method: ScoreMethod) {
  window.dispatchEvent(
    new CustomEvent("scores-params-select", { detail: method }),
  );
}

/** One-line stand-in for the params panel on each method card. */
export function ParamsLink({ method }: { method: ScoreMethod }) {
  const q = useQuery({
    queryKey: qk.methodParams(),
    queryFn: () => api.getMethodParams({}),
    staleTime: STALE.realtime,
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

export function ParamsHub({
  method,
}: {
  method: ScoreMethod | null;
}) {
  const queryClient = useQueryClient();
  const [msg, setMsg] = useState("");
  const q = useQuery({
    queryKey: qk.methodParams(),
    queryFn: () => api.getMethodParams({}),
    staleTime: STALE.realtime,
  });
  const optimize = useMutation({
    mutationFn: async () => await api.runParamOptimization({}),
    onSuccess: (result) => {
      setMsg(result.message);
      void queryClient.invalidateQueries({ queryKey: qk.methodParams() });
      void queryClient.invalidateQueries({ queryKey: qk.methodForecasts() });
      void queryClient.invalidateQueries({ queryKey: qk.weeklyExpectation() });
      void queryClient.invalidateQueries({ queryKey: qk.mantraBacktest() });
      void queryClient.invalidateQueries({ queryKey: qk.predictionPreview() });
      void queryClient.invalidateQueries({ queryKey: qk.ledger() });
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
export function ScoringRules() {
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
            {`上漲機率 ≥${DIRECTION_UP_THRESHOLD}% 記偏漲、≤${DIRECTION_DOWN_THRESHOLD}% 記偏跌、其餘記持平`}（方法6以期望週漲幅對照持平帶，預設 ±0.3%）。驗收時實際漲跌在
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
            次可初步判讀、20 次以上較有信心；{`長歷史回測命中率 ≥${HIT_RATE_EFFECTIVE_THRESHOLD}% 記「偏有效」、≤${HIT_RATE_INEFFECTIVE_THRESHOLD}% 記「偏無效」`}，其間記「未分高下」（判定次數未滿 20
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
