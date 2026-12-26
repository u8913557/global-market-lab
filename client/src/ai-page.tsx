import { ACCOUNT_1_SHORT, ACCOUNT_2_SHORT } from "./account-labels";
// AI研判 page (added 2026-12-15): 到價提醒 / AI 五因子跡象 /
// 每日 AI 綜合研判 / 自我檢討預測帳本， one functional group at a
// time (user's standing UI preference). All figures come from the
// server actions with their dates and sources; 資料不足 is shown
// as-is, never filled. 跡象與研判 are observations, 非投資建議.
// The broker-API block at the bottom is a placeholder only: no
// connection, no credentials, read-only by design if ever built,
// and any future order would need per-order confirmation.

import { useMemo, useState } from "react";
import {
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { actionFields } from "./action-fields";
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";

const FIELDS = actionFields<typeof Actions>();
import { WATCHLIST } from "./data";
import { ScrollHint, chgCls, fmtInt, fmtPct, fmtPrice } from "./shared";

type Signals = ApiResponse<typeof api, "getAiSignals">;
type SignalRow = Signals["rows"][number];
type Alerts = ApiResponse<typeof api, "getPriceAlerts">;
type AlertRow = Alerts["alerts"][number];
type Judgments = ApiResponse<typeof api, "getAiJudgments">;
type Ledger = ApiResponse<typeof api, "getAiLedger">;

type AiTab = "signals" | "alerts" | "judgment" | "ledger";
type Phase = "pre" | "post" | "weekly";

const DIR_LABEL: Record<SignalRow["direction"], string> = {
  up: "偏多跡象",
  down: "偏空跡象",
  flat: "中性",
  insufficient: "資料不足",
};

function dirTagClass(d: SignalRow["direction"]): string {
  return d === "up"
    ? "tag bad"
    : d === "down"
      ? "tag good"
      : d === "flat"
        ? "tag mid"
        : "tag";
}

function fmtOrDash(v: number | null | undefined): string {
  return v == null ? "資料不足" : fmtPrice(v);
}

// A null hit rate means nothing has been graded yet (target day
// not closed / follow-through sessions still ahead) — say so
// instead of a bare dash that reads like a malfunction.
function fmtHitRate(v: number | null | undefined): string {
  return v == null ? "待評分" : `${v}%`;
}

function FactorBar({
  label,
  score,
  weight,
}: {
  label: string;
  score: number | null;
  weight: number;
}) {
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "76px 1fr 64px",
        alignItems: "center",
        gap: 8,
        fontSize: 12.5,
      }}
    >
      <span style={{ color: "var(--dim)" }}>
        {label}
        <span style={{ opacity: 0.7 }}> {weight}%</span>
      </span>
      <span
        aria-hidden="true"
        style={{
          height: 8,
          borderRadius: 4,
          background: "var(--surface-2)",
          border: "1px solid var(--line-soft)",
          overflow: "hidden",
          display: "block",
        }}
      >
        {score != null && (
          <span
            style={{
              display: "block",
              height: "100%",
              width: `${Math.max(0, Math.min(100, score))}%`,
              background:
                score >= 58
                  ? "var(--up)"
                  : score <= 42
                    ? "var(--down)"
                    : "var(--gold)",
            }}
          />
        )}
      </span>
      <span className="num" style={{ textAlign: "right" }}>
        {score == null ? "資料不足" : score.toFixed(1)}
      </span>
    </div>
  );
}

function SignalCard({ row }: { row: SignalRow }) {
  const [open, setOpen] = useState(false);
  return (
    <article
      style={{
        border: "1px solid var(--border)",
        borderRadius: "var(--radius-sm)",
        background: "var(--surface)",
        padding: "12px 14px",
      }}
    >
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: "4px 10px",
          alignItems: "baseline",
        }}
      >
        <strong>
          {row.symbol} {row.name}
        </strong>
        {row.isHolding && <span className="tag ok">持有 {fmtInt(row.shares)} 股</span>}
        <span className={dirTagClass(row.direction)}>
          {DIR_LABEL[row.direction]}
        </span>
        <span style={{ marginLeft: "auto", textAlign: "right" }}>
          <span className="num" style={{ fontSize: 18 }}>
            {row.composite == null ? "資料不足" : row.composite.toFixed(1)}
          </span>
          <span style={{ color: "var(--dim)", fontSize: 12 }}>
            {" "}
            個股綜合分數（0–100）・信心{" "}
            {row.confidence == null ? "—" : `${row.confidence.toFixed(1)}%`}
          </span>
        </span>
      </div>
      <p style={{ margin: "4px 0 8px", fontSize: 13, color: "var(--dim)" }}>
        現價 {fmtOrDash(row.price)}
        {row.changePct != null && (
          <span className={chgCls(row.changePct)}> {fmtPct(row.changePct)}</span>
        )}
        （{row.priceDate ?? "日期未取得"}）
        {row.avgCost != null && <>・平均成本 {fmtPrice(row.avgCost)}（{ACCOUNT_1_SHORT}已含買進手續費、{ACCOUNT_2_SHORT}為截圖均價，不再另外加計）</>}
        ・支撐 {fmtOrDash(row.support)}・壓力 {fmtOrDash(row.resistance)}
        ・停損參考 {fmtOrDash(row.stopRef)}
      </p>
      <div style={{ display: "grid", gap: 4 }}>
        {row.factors.map((f) => (
          <FactorBar key={f.key} label={f.label} score={f.score} weight={f.weight} />
        ))}
      </div>
      <p style={{ margin: "8px 0 0", fontSize: 12.5, color: "var(--dim)" }}>
        預期區間 {fmtOrDash(row.expectedLow)} – {fmtOrDash(row.expectedHigh)}
        ・失效條件：{row.invalidation}
      </p>
      {row.missing.length > 0 && (
        <p style={{ margin: "4px 0 0", fontSize: 12.5, color: "var(--warn-text)" }}>
          資料不足：{row.missing.join("；")}（不計入個股綜合分數 0–100，信心度已下修）
        </p>
      )}
      <button
        type="button"
        className="refresh-btn"
        style={{ marginTop: 8 }}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? "收起因子依據" : "因子依據與來源"}
      </button>
      {open && (
        <div style={{ marginTop: 8, display: "grid", gap: 8, fontSize: 13 }}>
          {row.factors.map((f) => (
            <div key={f.key}>
              <strong>
                {f.label}（權重 {f.weight}%）：
                {f.score == null ? "資料不足" : f.score.toFixed(1)}
              </strong>
              {f.evidence.map((e) => (
                <p key={e} style={{ margin: "2px 0", color: "var(--ink-2)" }}>
                  {e}
                </p>
              ))}
              <p style={{ margin: "2px 0", color: "var(--dim)", fontSize: 12 }}>
                來源：{f.source}
              </p>
            </div>
          ))}
        </div>
      )}
    </article>
  );
}

function SignalsTab() {
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<"all" | "holding" | "up" | "down">(
    "all",
  );
  const [msg, setMsg] = useState("");
  const q = useQuery({
    queryKey: ["ai-signals"],
    queryFn: () => api.getAiSignals({}),
    staleTime: 5 * 60 * 1000,
  });
  const refresh = useMutation({
    mutationFn: () => api.getAiSignals({ force: true }),
    onSuccess: (data) => {
      queryClient.setQueryData(["ai-signals"], data);
      setMsg(data.message);
    },
    onError: (e) => setMsg(`重新計算失敗：${e.message}`),
  });
  const rows = useMemo(() => {
    const all = q.data?.rows ?? [];
    if (filter === "holding") return all.filter((r) => r.isHolding);
    if (filter === "up") return all.filter((r) => r.direction === "up");
    if (filter === "down") return all.filter((r) => r.direction === "down");
    return all;
  }, [q.data, filter]);
  return (
    <section className="card" aria-label="AI 五因子跡象">
      <h2>AI 買賣點跡象（五因子）</h2>
      <p className="sub">
        趨勢動能／估值基本面／市場狀態／波動風險／新聞情境，權重{" "}
        {q.data
          ? `${q.data.model.weights.trend}／${q.data.model.weights.valuation}／${q.data.model.weights.market}／${q.data.model.weights.volatility}／${q.data.model.weights.news}`
          : "—"}
        ；偏多門檻 ≥{q.data?.model.upThreshold ?? "—"}、偏空 ≤
        {q.data?.model.downThreshold ?? "—"}（模型 v{q.data?.model.version ?? "—"}）。
        每檔的個股綜合分數為 0–100（與作戰室加權指數綜合方向評分 −100～+100 不同對象、不同尺度），含觀察名單相對排名；資料不足的因子不計入並降低信心度，不以估算填補。跡象為觀察標籤，非投資建議。
      </p>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 10,
          alignItems: "center",
        }}
      >
        <div className="seg segwrap compact" role="group" aria-label="跡象篩選">
          {(
            [
              ["all", "全部"],
              ["holding", "持股"],
              ["up", "偏多跡象"],
              ["down", "偏空跡象"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={filter === key ? "on" : ""}
              aria-pressed={filter === key}
              onClick={() => setFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="refresh-btn"
          disabled={refresh.isPending}
          onClick={() => refresh.mutate()}
        >
          {refresh.isPending ? "計算中…" : "重新計算"}
        </button>
        {q.data && (
          <span style={{ fontSize: 12.5, color: "var(--dim)" }}>
            基準日 {q.data.asOf}・市場狀態分數{" "}
            {q.data.marketScore == null
              ? "資料不足"
              : q.data.marketScore.toFixed(1)}
          </span>
        )}
      </div>
      {msg && <p style={{ fontSize: 13 }}>{msg}</p>}
      {q.isPending && <p className="sub">五因子計算中（抓取證交所日線與估值）…</p>}
      {q.isError && (
        <p role="alert">跡象載入失敗：{q.error.message}。請稍後重新計算。</p>
      )}
      {q.data && (
        <>
          <details style={{ margin: "8px 0" }}>
            <summary style={{ cursor: "pointer", fontSize: 13 }}>
              市場狀態依據（大盤／美股／費半／夜盤）
            </summary>
            <ul style={{ margin: "6px 0", paddingLeft: 18, fontSize: 13 }}>
              {q.data.marketEvidence.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
            <p style={{ fontSize: 12, color: "var(--dim)", margin: 0 }}>
              來源：{q.data.sources.join("、")}
            </p>
          </details>
          <div style={{ display: "grid", gap: 10 }}>
            {rows.map((r) => (
              <SignalCard key={r.symbol} row={r} />
            ))}
            {rows.length === 0 && <p className="sub">此篩選目前沒有標的。</p>}
          </div>
        </>
      )}
    </section>
  );
}

function AlertsTab() {
  const queryClient = useQueryClient();
  const [msg, setMsg] = useState("");
  const [symbol, setSymbol] = useState(WATCHLIST[0]?.code ?? "0050");
  const [direction, setDirection] = useState<"below" | "above">("below");
  const [price, setPrice] = useState("");
  const [label, setLabel] = useState("");
  const [refSymbol, setRefSymbol] = useState("2330");
  const q = useQuery({
    queryKey: ["price-alerts"],
    queryFn: () => api.getPriceAlerts({}),
  });
  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: ["price-alerts"] });
  const check = useMutation({
    mutationFn: () => api.checkPriceAlerts({ force: true, notify: true }),
    onSuccess: (d) => {
      setMsg(
        `${d.message}（檢查 ${d.checked} 則，報價日期 ${d.quoteDate ?? "未取得"}，證交所 MIS）`,
      );
      invalidate();
    },
    onError: (e) => setMsg(`檢查失敗：${e.message}`),
  });
  const add = useMutation({
    mutationFn: () =>
      api.addPriceAlert({
        symbol,
        direction,
        targetPrice: Number(price),
        label: label.trim() || undefined,
      }),
    onSuccess: (d) => {
      setMsg(d.message);
      setPrice("");
      setLabel("");
      invalidate();
    },
    onError: (e) => setMsg(`新增失敗：${e.message}`),
  });
  const addRef = useMutation({
    mutationFn: () => api.addReferenceAlerts({ symbol: refSymbol }),
    onSuccess: (d) => {
      setMsg(d.message);
      invalidate();
    },
    onError: (e) => setMsg(`建立失敗：${e.message}`),
  });
  const update = useMutation({
    mutationFn: (args: { id: number; enabled?: boolean }) =>
      api.updatePriceAlert(args),
    onSuccess: () => invalidate(),
    onError: (e) => setMsg(`更新失敗：${e.message}`),
  });
  const del = useMutation({
    mutationFn: (id: number) => api.deletePriceAlert({ id }),
    onSuccess: (d) => {
      setMsg(d.message);
      invalidate();
    },
    onError: (e) => setMsg(`刪除失敗：${e.message}`),
  });
  const rearm = useMutation({
    mutationFn: (id: number) => api.rearmPriceAlert({ id }),
    onSuccess: (d) => {
      setMsg(d.message);
      invalidate();
    },
    onError: (e) => setMsg(`重新啟用失敗：${e.message}`),
  });
  const grouped = useMemo(() => {
    const map = new Map<string, AlertRow[]>();
    for (const a of q.data?.alerts ?? []) {
      const list = map.get(a.symbol) ?? [];
      list.push(a);
      map.set(a.symbol, list);
    }
    return [...map.entries()];
  }, [q.data]);
  const submitAdd = () => {
    const v = Number(price);
    if (!Number.isFinite(v) || v <= 0) {
      setMsg("請輸入有效的提醒價（大於 0 的數字）。");
      return;
    }
    add.mutate();
  };
  return (
    <section className="card" aria-label="到價提醒">
      <h2>到價提醒</h2>
      <p className="sub">
        持股預設四段：成本 -10% 警戒、-20% 風險、漲回成本、+15%
        獲利檢視（{ACCOUNT_1_SHORT}平均成本已含買進手續費、{ACCOUNT_2_SHORT}為截圖均價，皆不再另外加計；成本變動時提醒價跟著調整）。
        盤中每 15 分鐘自動檢查證交所 MIS
        報價，觸發才主動通知，同一觸發不重複通知；價格回到區間內 0.5%
        後自動重新啟用。建立時已達價的提醒先標記已觸發，不補發通知。
      </p>
      <div
        style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}
      >
        <button
          type="button"
          className="refresh-btn"
          disabled={check.isPending}
          onClick={() => check.mutate()}
        >
          {check.isPending ? "檢查中…" : "立即檢查"}
        </button>
        {q.data && (
          <span style={{ fontSize: 12.5, color: "var(--dim)" }}>
            報價日期 {q.data.quoteDate ?? "未取得"}・上次檢查{" "}
            {q.data.lastCheckedAt
              ? new Date(q.data.lastCheckedAt).toLocaleString("zh-TW", {
                  timeZone: "Asia/Taipei",
                })
              : "尚未檢查"}
          </span>
        )}
      </div>
      {msg && (
        <p style={{ fontSize: 13 }} role="status">
          {msg}
        </p>
      )}
      {q.isPending && <p className="sub">提醒載入中…</p>}
      {q.isError && <p role="alert">提醒載入失敗：{q.error.message}</p>}

      {q.data && q.data.events.length > 0 && (
        <>
          <h3 style={{ marginTop: 14 }}>最近觸發</h3>
          <ul style={{ margin: "4px 0", paddingLeft: 18, fontSize: 13 }}>
            {q.data.events.slice(0, 10).map((e) => (
              <li key={e.id}>
                {e.message}
                {e.notified ? "（已主動通知）" : "（通知未送出，紀錄保留）"}
              </li>
            ))}
          </ul>
        </>
      )}

      <h3 style={{ marginTop: 14 }}>新增自訂提醒</h3>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 8,
          alignItems: "end",
        }}
      >
        <label style={{ fontSize: 13 }}>
          股票
          <select
            aria-label="提醒股票"
            value={symbol}
            onChange={(e) => setSymbol(e.target.value)}
            style={{ display: "block", marginTop: 2 }}
          >
            {WATCHLIST.map((s) => (
              <option key={s.code} value={s.code}>
                {s.code} {s.name}
              </option>
            ))}
          </select>
        </label>
        <div className="seg compact" role="group" aria-label="提醒方向">
          <button
            type="button"
            className={direction === "below" ? "on" : ""}
            aria-pressed={direction === "below"}
            onClick={() => setDirection("below")}
          >
            跌到
          </button>
          <button
            type="button"
            className={direction === "above" ? "on" : ""}
            aria-pressed={direction === "above"}
            onClick={() => setDirection("above")}
          >
            漲到
          </button>
        </div>
        <label style={{ fontSize: 13 }}>
          提醒價
          <input
            {...FIELDS.addPriceAlert.targetPrice}
            aria-label="提醒價"
            inputMode="decimal"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            placeholder="例：72.5"
            style={{ display: "block", marginTop: 2, width: 110 }}
          />
        </label>
        <label style={{ fontSize: 13 }}>
          標籤（選填）
          <input
            {...FIELDS.addPriceAlert.label}
            aria-label="提醒標籤"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="例：停損檢視"
            style={{ display: "block", marginTop: 2, width: 130 }}
          />
        </label>
        <button
          type="button"
          className="refresh-btn"
          disabled={add.isPending}
          onClick={submitAdd}
        >
          新增提醒
        </button>
      </div>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 8,
          alignItems: "end",
          marginTop: 10,
        }}
      >
        <label style={{ fontSize: 13 }}>
          自選股預設四段（以最新報價為基準價）
          <select
            aria-label="基準價提醒股票"
            value={refSymbol}
            onChange={(e) => setRefSymbol(e.target.value)}
            style={{ display: "block", marginTop: 2 }}
          >
            {WATCHLIST.map((s) => (
              <option key={s.code} value={s.code}>
                {s.code} {s.name}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="refresh-btn"
          disabled={addRef.isPending}
          onClick={() => addRef.mutate()}
        >
          建立基準價四段
        </button>
      </div>

      <h3 style={{ marginTop: 16 }}>提醒清單（{q.data?.alerts.length ?? 0} 段）</h3>
      {grouped.map(([sym, alerts]) => {
        const first = alerts[0];
        return (
          <div key={sym} style={{ marginBottom: 12 }}>
            <p style={{ margin: "8px 0 4px", fontWeight: 700, fontSize: 14 }}>
              {sym} {first?.name}
              {first && first.shares > 0 && (
                <span style={{ fontWeight: 400, color: "var(--dim)", fontSize: 12.5 }}>
                  {" "}
                  持有 {fmtInt(first.shares)} 股・平均成本{" "}
                  {first.avgCost != null ? fmtPrice(first.avgCost) : "—"}（{ACCOUNT_1_SHORT}已含買進手續費、{ACCOUNT_2_SHORT}截圖均價）
                </span>
              )}
              <span style={{ fontWeight: 400, color: "var(--dim)", fontSize: 12.5 }}>
                {" "}
                現價 {first?.currentPrice != null ? fmtPrice(first.currentPrice) : "資料不足"}
                （{first?.priceDate ?? "日期未取得"}）
              </span>
            </p>
            <div className="tbl-scroll">
              <table className="mini">
                <thead>
                  <tr>
                    <th>提醒</th>
                    <th className="r">提醒價</th>
                    <th className="r">距離</th>
                    <th>狀態</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {alerts.map((a) => (
                    <tr key={a.id} style={{ opacity: a.enabled ? 1 : 0.5 }}>
                      <td>
                        {a.direction === "below" ? "跌到" : "漲到"}・{a.label}
                        {a.kind === "reference_pct" && a.referencePrice != null && (
                          <span style={{ color: "var(--dim)" }}>
                            （基準 {fmtPrice(a.referencePrice)}）
                          </span>
                        )}
                      </td>
                      <td className="r num">{fmtOrDash(a.targetPrice)}</td>
                      <td className="r num">{fmtPct(a.distancePct, 1)}</td>
                      <td>
                        {!a.enabled ? (
                          <span className="tag">已停用</span>
                        ) : a.state === "triggered" ? (
                          <span className="tag mid">已觸發</span>
                        ) : (
                          <span className="tag ok">監控中</span>
                        )}
                      </td>
                      <td>
                        <span style={{ display: "inline-flex", gap: 6, flexWrap: "wrap" }}>
                          <button
                            type="button"
                            className="refresh-btn"
                            aria-label={`${a.enabled ? "停用" : "啟用"} ${sym} ${a.label}`}
                            onClick={() =>
                              update.mutate({ id: a.id, enabled: !a.enabled })
                            }
                          >
                            {a.enabled ? "停用" : "啟用"}
                          </button>
                          {a.state === "triggered" && (
                            <button
                              type="button"
                              className="refresh-btn"
                              aria-label={`重新啟用 ${sym} ${a.label}`}
                              onClick={() => rearm.mutate(a.id)}
                            >
                              重新啟用
                            </button>
                          )}
                          <button
                            type="button"
                            className="refresh-btn"
                            aria-label={`刪除 ${sym} ${a.label}`}
                            onClick={() => del.mutate(a.id)}
                          >
                            刪除
                          </button>
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        );
      })}
    </section>
  );
}

const PHASE_LABEL: Record<Phase, string> = {
  pre: "盤前研判",
  post: "盤後復盤",
  weekly: "週五準確率週報",
};

function JudgmentTab() {
  const queryClient = useQueryClient();
  const [phase, setPhase] = useState<Phase>("pre");
  const [msg, setMsg] = useState("");
  const q = useQuery({
    queryKey: ["ai-judgments", phase],
    queryFn: () => api.getAiJudgments({ phase }),
  });
  const generate = useMutation({
    mutationFn: () => api.generateAiJudgment({ phase, notify: false }),
    onSuccess: (d) => {
      setMsg(d.message);
      queryClient.invalidateQueries({ queryKey: ["ai-judgments"] });
      queryClient.invalidateQueries({ queryKey: ["ai-ledger"] });
    },
    onError: (e) => setMsg(`研判產生失敗：${e.message}`),
  });
  const toggleNotify = useMutation({
    mutationFn: (enabled: boolean) => api.setAiJudgmentNotify({ enabled }),
    onSuccess: (d) => {
      setMsg(d.message);
      queryClient.invalidateQueries({ queryKey: ["ai-judgments"] });
    },
    onError: (e) => setMsg(`通知設定失敗：${e.message}`),
  });
  const sel: Judgments["selected"] = q.data?.selected ?? null;
  const watch = sel
    ? sel.payload.watchLevels.filter(
        (r) => r.isHolding || r.direction === "up" || r.direction === "down",
      )
    : [];
  return (
    <section className="card" aria-label="每日 AI 綜合研判">
      <h2>每日 AI 綜合研判</h2>
      <p className="sub">
        排程自動運作並主動通知：平日 08:00 盤前研判（同時把逐檔預測寫入不可修改的預測帳本）、15:00
        盤後復盤（評分當日預測）、週五 15:30
        準確率週報。研判涵蓋加權／櫃買、美股、費半、美元兌台幣、台指期夜盤與觀察名單重大訊息，數字皆註明日期與來源，查不到就明說。非投資建議。
      </p>
      <div
        style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}
      >
        <div className="seg segwrap compact" role="group" aria-label="研判階段">
          {(Object.keys(PHASE_LABEL) as Phase[]).map((p) => (
            <button
              key={p}
              type="button"
              className={phase === p ? "on" : ""}
              aria-pressed={phase === p}
              onClick={() => setPhase(p)}
            >
              {PHASE_LABEL[p]}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="refresh-btn"
          disabled={generate.isPending}
          onClick={() => generate.mutate()}
        >
          {generate.isPending ? "產生中…" : `立即產生${PHASE_LABEL[phase]}`}
        </button>
        {q.data && (
          <label style={{ fontSize: 13, display: "inline-flex", gap: 6, alignItems: "center" }}>
            <input
              type="checkbox"
              aria-label="研判主動通知"
              checked={q.data.model.judgmentNotify}
              onChange={(e) => toggleNotify.mutate(e.target.checked)}
            />
            研判主動通知
          </label>
        )}
      </div>
      {msg && (
        <p style={{ fontSize: 13 }} role="status">
          {msg}
        </p>
      )}
      {q.isPending && <p className="sub">研判載入中…</p>}
      {q.isError && <p role="alert">研判載入失敗：{q.error.message}</p>}
      {q.data && !sel && <p className="sub">{q.data.message}</p>}
      {sel && (
        <>
          <h3 style={{ marginTop: 12 }}>
            {sel.date} {PHASE_LABEL[sel.phase]}：{sel.headline}
          </h3>
          <p style={{ fontSize: 12.5, color: "var(--dim)", margin: "2px 0" }}>
            產生時間{" "}
            {new Date(sel.generatedAt).toLocaleString("zh-TW", {
              timeZone: "Asia/Taipei",
            })}
            ・{sel.aiOk ? "AI 總結（數字已核對）" : "事實稿（AI 未通過核對）"}
            {sel.payload.aiNote ? `・${sel.payload.aiNote}` : ""}
          </p>
          <div className="tiles">
            {sel.payload.tiles.map((t) => (
              <div className="tile" key={t.key}>
                <div className="lab">{t.label}</div>
                <div className="val num">
                  {t.value == null ? "查不到" : fmtPrice(t.value)}
                </div>
                <div className="note">
                  <span className={chgCls(t.changePct)}>{fmtPct(t.changePct)}</span>
                  <br />
                  {t.date || "日期未取得"}・{t.source}
                  {t.note ? (
                    <>
                      <br />
                      {t.note}
                    </>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
          {sel.summary.split("\n").filter(Boolean).map((para, i) => (
            <p key={i} style={{ fontSize: 14.5, margin: "8px 0" }}>
              {para}
            </p>
          ))}
          {sel.payload.ledgerNote && (
            <p style={{ fontSize: 13, color: "var(--dim)" }}>
              預測帳本：{sel.payload.ledgerNote}
            </p>
          )}
          {sel.payload.alertEvents.length > 0 && (
            <>
              <h3 style={{ marginTop: 14 }}>今日到價提醒觸發</h3>
              <ul style={{ margin: "4px 0", paddingLeft: 18, fontSize: 13 }}>
                {sel.payload.alertEvents.map((e) => (
                  <li key={e.id}>{e.message}</li>
                ))}
              </ul>
            </>
          )}
          <h3 style={{ marginTop: 14 }}>
            今日觀察價位（持股與偏多／偏空跡象，基準日 {sel.payload.signalsAsOf}）
          </h3>
          <div className="tbl-scroll">
            <table className="mini">
              <thead>
                <tr>
                  <th>股票</th>
                  <th>跡象</th>
                  <th className="r">綜合</th>
                  <th className="r">信心</th>
                  <th className="r">支撐</th>
                  <th className="r">壓力</th>
                  <th className="r">停損參考</th>
                </tr>
              </thead>
              <tbody>
                {watch.map((r) => (
                  <tr key={r.symbol}>
                    <td>
                      {r.symbol} {r.name}
                      {r.isHolding ? "（持有）" : ""}
                    </td>
                    <td>
                      <span className={dirTagClass(r.direction)}>
                        {DIR_LABEL[r.direction]}
                      </span>
                    </td>
                    <td className="r num">
                      {r.composite == null ? "資料不足" : r.composite.toFixed(1)}
                    </td>
                    <td className="r num">
                      {r.confidence == null ? "—" : `${r.confidence.toFixed(1)}%`}
                    </td>
                    <td className="r num">{fmtOrDash(r.support)}</td>
                    <td className="r num">{fmtOrDash(r.resistance)}</td>
                    <td className="r num">{fmtOrDash(r.stopRef)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <h3 style={{ marginTop: 14 }}>觀察名單重大訊息</h3>
          {sel.payload.news.length === 0 ? (
            <p className="sub">最新一期重大訊息中無觀察名單相關公告，或抓取失敗（查不到）。</p>
          ) : (
            <ul style={{ margin: "4px 0", paddingLeft: 18, fontSize: 13 }}>
              {sel.payload.news.map((n, i) => (
                <li key={`${n.code}-${i}`}>
                  [{n.code} {n.name}] {n.subject}（{n.date}，公開資訊觀測站）
                </li>
              ))}
            </ul>
          )}
          <details style={{ marginTop: 10 }}>
            <summary style={{ cursor: "pointer", fontSize: 13 }}>
              研判事實依據與來源
            </summary>
            <ul style={{ margin: "6px 0", paddingLeft: 18, fontSize: 13 }}>
              {sel.payload.facts.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
            <p style={{ fontSize: 12, color: "var(--dim)" }}>
              來源：{sel.payload.sources.join("、")}
            </p>
          </details>
        </>
      )}
      {q.data && q.data.list.length > 0 && (
        <p style={{ fontSize: 12.5, color: "var(--dim)", marginTop: 12 }}>
          歷史研判：
          {q.data.list
            .slice(0, 12)
            .map((r) => `${r.date} ${PHASE_LABEL[r.phase]}`)
            .join("、")}
        </p>
      )}
    </section>
  );
}

function outcomeTag(o: Ledger["rows"][number]["outcome"]) {
  if (o === "hit") return <span className="tag good">命中</span>;
  if (o === "miss") return <span className="tag bad">未命中</span>;
  if (o === "flat_actual") return <span className="tag mid">幅度不足</span>;
  return <span className="tag">待評分</span>;
}

function LedgerTab() {
  const queryClient = useQueryClient();
  const [msg, setMsg] = useState("");
  const q = useQuery({
    queryKey: ["ai-ledger"],
    queryFn: () => api.getAiLedger({}),
  });
  const grade = useMutation({
    mutationFn: () => api.gradeAiPredictions({}),
    onSuccess: (d) => {
      setMsg(d.message);
      queryClient.invalidateQueries({ queryKey: ["ai-ledger"] });
    },
    onError: (e) => setMsg(`評分失敗：${e.message}`),
  });
  const decide = useMutation({
    mutationFn: (args: { id: number; approve: boolean }) =>
      api.decideAiProposal(args),
    onSuccess: (d) => {
      setMsg(d.message);
      queryClient.invalidateQueries({ queryKey: ["ai-ledger"] });
      queryClient.invalidateQueries({ queryKey: ["ai-signals"] });
    },
    onError: (e) => setMsg(`提案處理失敗：${e.message}`),
  });
  const stats = q.data?.stats;
  const pending = (q.data?.proposals ?? []).filter(
    (p) => p.status === "pending",
  );
  return (
    <section className="card" aria-label="自我檢討預測帳本">
      <h2>自我檢討：預測帳本</h2>
      <p className="sub">
        盤前逐檔寫入方向、預期區間、關鍵價位、五因子分數、信心度與失效條件，寫入後不可修改；盤後以收盤評分（方向命中需幅度
        &gt;0.3%，另計區間命中），並追蹤 T+1／T+5。系統性偏差才提出調整提案，經你核准才套用（模型目前
        v{q.data?.model.version ?? "—"}）。
      </p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
        <button
          type="button"
          className="refresh-btn"
          disabled={grade.isPending}
          onClick={() => grade.mutate()}
        >
          {grade.isPending ? "評分中…" : "立即評分"}
        </button>
        {q.data && (
          <span style={{ fontSize: 12.5, color: "var(--dim)" }}>{q.data.message}</span>
        )}
      </div>
      {msg && (
        <p style={{ fontSize: 13 }} role="status">
          {msg}
        </p>
      )}
      {q.isPending && <p className="sub">帳本載入中…</p>}
      {q.isError && <p role="alert">帳本載入失敗：{q.error.message}</p>}
      {stats && (
        <>
          {stats.pendingNote && (
            <p
              role="status"
              style={{
                border: "1px solid var(--warn-border)",
                background: "var(--warn-bg)",
                color: "var(--warn-text)",
                borderRadius: "var(--radius-sm)",
                padding: "10px 12px",
                margin: "12px 0 4px",
                fontSize: 13.5,
                lineHeight: 1.6,
              }}
            >
              {stats.pendingNote}
            </p>
          )}
          <div className="stat-grid">
            <div className="stat">
              <div className="v num">{fmtHitRate(stats.hitRate)}</div>
              <div className="l">方向命中率（已評分 {stats.graded}）</div>
            </div>
            <div className="stat">
              <div className="v num">{fmtHitRate(stats.rolling20.hitRate)}</div>
              <div className="l">近 20 日命中率（{stats.rolling20.sessions} 日）</div>
            </div>
            <div className="stat">
              <div className="v num">{fmtHitRate(stats.rangeHitRate)}</div>
              <div className="l">預期區間命中率（{stats.rangeGraded}）</div>
            </div>
            <div className="stat">
              <div className="v num">{fmtHitRate(stats.t5HitRate)}</div>
              <div className="l">T+5 方向命中率</div>
            </div>
          </div>
          <p style={{ fontSize: 13, color: "var(--dim)" }}>
            命中 {stats.hit}・未命中 {stats.miss}・幅度不足（≤0.3%，不計入命中率分母）{" "}
            {stats.flatActual}・T+1 命中率 {fmtHitRate(stats.t1HitRate)}・近 60 日{" "}
            {fmtHitRate(stats.rolling60.hitRate)}（{stats.rolling60.sessions} 日）
          </p>
          <h3 style={{ marginTop: 12 }}>信心度校準</h3>
          <div className="tbl-scroll">
            <table className="mini">
              <thead>
                <tr>
                  <th>信心區間</th>
                  <th className="r">筆數</th>
                  <th className="r">平均信心</th>
                  <th className="r">實際命中率</th>
                </tr>
              </thead>
              <tbody>
                {stats.calibration.map((c) => (
                  <tr key={c.bucket}>
                    <td>{c.bucket}</td>
                    <td className="r num">{c.n}</td>
                    <td className="r num">
                      {c.avgConfidence == null ? "—" : `${c.avgConfidence}%`}
                    </td>
                    <td className="r num">{fmtHitRate(c.hitRate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p style={{ fontSize: 13, color: "var(--dim)" }}>
            依方向：
            {stats.byDirection
              .map(
                (d) =>
                  `${d.direction === "up" ? "偏多" : d.direction === "down" ? "偏空" : "中性"} ${d.n} 筆、命中率 ${fmtHitRate(d.hitRate)}`,
              )
              .join("；")}
          </p>
        </>
      )}
      {pending.length > 0 && (
        <>
          <h3 style={{ marginTop: 14 }}>待核准的調整提案（系統性偏差）</h3>
          {pending.map((p) => (
            <div
              key={p.id}
              style={{
                border: "1px solid var(--warn-border)",
                background: "var(--warn-bg)",
                borderRadius: "var(--radius-sm)",
                padding: "10px 12px",
                marginBottom: 8,
              }}
            >
              <strong>{p.title}</strong>
              <p style={{ margin: "4px 0", fontSize: 13 }}>{p.evidence}</p>
              <p style={{ margin: "4px 0", fontSize: 13 }}>
                {p.fromValue} → {p.toValue}
              </p>
              <span style={{ display: "inline-flex", gap: 8 }}>
                <button
                  type="button"
                  className="refresh-btn"
                  aria-label={`核准提案 ${p.title}`}
                  disabled={decide.isPending}
                  onClick={() => decide.mutate({ id: p.id, approve: true })}
                >
                  核准套用
                </button>
                <button
                  type="button"
                  className="refresh-btn"
                  aria-label={`否決提案 ${p.title}`}
                  disabled={decide.isPending}
                  onClick={() => decide.mutate({ id: p.id, approve: false })}
                >
                  否決
                </button>
              </span>
            </div>
          ))}
        </>
      )}
      {q.data && q.data.rows.length > 0 && (
        <>
          <h3 style={{ marginTop: 14 }}>最近預測（不可修改）</h3>
          <div className="tbl-scroll">
            <table className="mini">
              <thead>
                <tr>
                  <th>目標日</th>
                  <th>股票</th>
                  <th>方向</th>
                  <th className="r">信心</th>
                  <th className="r">預期區間</th>
                  <th className="r">實際</th>
                  <th>結果</th>
                  <th className="r">T+1</th>
                  <th className="r">T+5</th>
                </tr>
              </thead>
              <tbody>
                {q.data.rows.slice(0, 100).map((r) => (
                  <tr key={r.id}>
                    <td>{r.targetDate}</td>
                    <td>
                      {r.symbol} {r.name}
                    </td>
                    <td>
                      {r.direction === "up"
                        ? "偏多"
                        : r.direction === "down"
                          ? "偏空"
                          : "中性"}
                    </td>
                    <td className="r num">{r.confidence.toFixed(1)}%</td>
                    <td className="r num">
                      {r.expectedLow == null || r.expectedHigh == null
                        ? "資料不足"
                        : `${fmtPrice(r.expectedLow)}–${fmtPrice(r.expectedHigh)}`}
                    </td>
                    <td className="r num">
                      {r.actualClose == null
                        ? "待收盤"
                        : `${fmtPrice(r.actualClose)}（${fmtPct(r.actualChangePct)}）`}
                    </td>
                    <td>
                      {outcomeTag(r.outcome)}
                      {r.rangeHit != null && (
                        <span style={{ fontSize: 11.5, color: "var(--dim)" }}>
                          {" "}
                          區間{r.rangeHit ? "命中" : "未中"}
                        </span>
                      )}
                    </td>
                    <td className="r num">{fmtPct(r.t1ChangePct, 1)}</td>
                    <td className="r num">{fmtPct(r.t5ChangePct, 1)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

function BrokerApiPlaceholder() {
  return (
    <section className="card" aria-label="券商 API（預留）">
      <h2>券商 API（預留接口）</h2>
      <p className="sub" style={{ marginBottom: 0 }}>
        此區塊先預留位置，尚未串接任何券商，也不會收集帳號、密碼或憑證。
        未來若串接，第一階段僅唯讀（持股／成交回報查詢），不自動下單；
        任何下單都必須逐筆經你確認才送出。目前持股與成本維持現行設計（{ACCOUNT_1_SHORT}平均成本已含買進手續費、{ACCOUNT_2_SHORT}為截圖均價，皆不再另外加計），
        行情與基本面資料來自證交所／櫃買中心官方 OpenAPI 與即時資訊。
      </p>
      <p style={{ fontSize: 13, color: "var(--dim)", margin: "8px 0 0" }}>
        連線狀態：<span className="tag mid">未連線（佔位）</span>
      </p>
    </section>
  );
}

export function AiPage() {
  const [tab, setTab] = useState<AiTab>("signals");
  return (
    <div className="wrap">
      <ScrollHint label="AI研判分類" className="page-seg-hint">
      <div
        className="seg segwrap"
        role="group"
        aria-label="AI研判分類"
        style={{ marginBottom: 0 }}
      >
        {(
          [
            ["signals", "五因子跡象"],
            ["alerts", "到價提醒"],
            ["judgment", "每日研判"],
            ["ledger", "預測帳本"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            className={tab === key ? "on" : ""}
            aria-pressed={tab === key}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </div>
      </ScrollHint>
      {tab === "signals" && <SignalsTab />}
      {tab === "alerts" && <AlertsTab />}
      {tab === "judgment" && <JudgmentTab />}
      {tab === "ledger" && <LedgerTab />}
      <BrokerApiPlaceholder />
      <p className="disclaimer" style={{ marginTop: 16 }}>
        非投資建議：五因子跡象、每日研判與預測帳本是依公開資料（證交所／櫃買中心官方
        OpenAPI 與即時資訊、期交所、公開資訊觀測站、Yahoo Finance
        國際指數與匯率）計算的觀察紀錄，數字皆註明日期與來源，查不到就明說，不以估算填補。
        到價提醒僅通知價格到達你自設的水準，不構成買賣建議；所有交易決策由你自行判斷。
      </p>
    </div>
  );
}
