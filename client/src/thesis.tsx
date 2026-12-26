import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { chgCls, fmtMd, fmtPct } from "./shared";
import { actionFields } from "./action-fields";
import type { Actions } from "../../server/src/actions";
import { STALE, qk } from "./query-keys";

const FIELDS = actionFields<typeof Actions>();

// 論點卡 (added 2026-12-13): 觀察名單深入區、同業比較卡之後。
// 論點是使用者自己的判斷——空狀態只給引導，請使用者輸入一句話
// 論點與一條失效條件，支柱以後再補；AI 草稿只填進編輯器、
// 使用者確認按儲存才寫入資料庫。ETF 顯示策略論點版本（配息
// 穩定性／成分股變化／殖利率），不顯示公司營運支柱；美股沒有
// 深入區、不掛載。追蹤指標沿用上方卡片同一批查詢快取（證交所
// 估值・月營收、基本面三圖、同業比較），不重算；催化劑連動
// 行事曆事件（法說／除權息／公司事件）與法定申報期限，事件
// 過後提示回來新增更新紀錄。卡片底部有模擬交易建議區：支柱
// 多數符合預期且失效條件未觸發時寫「模擬交易時建議買」，任一
// 支柱落後或失效條件已觸發（編輯器勾選標記）時寫「模擬交易時
// 建議賣」，附一句依據（哪條支柱／哪個失效條件、支柱條數、
// 來源與評分卡日期），建議隨評分卡更新並存歷史可看；尚無
// 論點／支柱／多數未符合預期時不給建議、只寫原因。這不是
// 用來真實交易的建議；卡片其他地方不寫真實持股買賣建議、
// 不寫買點、不寫目標價，ETF 策略論點版同樣只寫模擬交易建議。

type ThesisData = ApiResponse<typeof api, "getFocusThesis">;
type Trend = "on_track" | "lagging" | "watching";
type Impact = "strengthen" | "weaken" | "neutral";
type Confidence = "high" | "medium" | "low";

const TREND_LABEL: Record<Trend, string> = {
  on_track: "符合預期",
  lagging: "落後",
  watching: "待觀察",
};
const TREND_TAG: Record<Trend, string> = {
  on_track: "tag ok",
  lagging: "tag bad",
  watching: "tag mid",
};
const IMPACT_LABEL: Record<Impact, string> = {
  strengthen: "加強",
  weaken: "削弱",
  neutral: "中性",
};
const IMPACT_TAG: Record<Impact, string> = {
  strengthen: "tag ok",
  weaken: "tag bad",
  neutral: "tag mid",
};
const CONFIDENCE_LABEL: Record<Confidence, string> = {
  high: "信心：高",
  medium: "信心：中",
  low: "信心：低",
};

const STOCK_METRICS: Array<{ key: string; label: string }> = [
  { key: "revenue_yoy", label: "月營收年增率" },
  { key: "gross_margin", label: "單季毛利率" },
  { key: "eps", label: "單季 EPS" },
  { key: "dividend_yield", label: "殖利率" },
  { key: "pe", label: "本益比" },
  { key: "peer_pe_median", label: "同業本益比中位數" },
];
const ETF_METRICS: Array<{ key: string; label: string }> = [
  { key: "etf_dividend_stability", label: "配息穩定性" },
  { key: "etf_constituents", label: "成分股變化" },
  { key: "etf_yield", label: "近 12 個月配息殖利率（推算）" },
];

type PillarForm = {
  id: number | null;
  // Client-generated pillar identity, created once with the
  // form entry and round-tripped on save so a blind re-send
  // (id still null) upserts instead of duplicating the pillar.
  // Null only for a stored row that predates client keys; the
  // server keeps/generates its key on save and the refetch
  // brings it back.
  clientKey: string | null;
  title: string;
  expectation: string;
  currentStatus: string;
  trend: Trend;
};

type ThesisForm = {
  statement: string;
  keyAssumptions: string;
  invalidation: string;
  invalidationTriggered: boolean;
  invalidationTriggeredDate: string;
  catalysts: string;
  confidence: Confidence;
  lastReviewedDate: string;
  nextReviewDate: string;
  pillars: PillarForm[];
  ranges: Record<string, string>;
};

const emptyPillar = (): PillarForm => ({
  id: null,
  clientKey: crypto.randomUUID(),
  title: "",
  expectation: "",
  currentStatus: "",
  trend: "watching",
});

function formFromData(d: ThesisData): ThesisForm {
  const ranges: Record<string, string> = {};
  for (const r of d.ranges) ranges[r.metricKey] = r.rangeText;
  return {
    statement: d.thesis?.statement ?? "",
    keyAssumptions: d.thesis?.keyAssumptions ?? "",
    invalidation: d.thesis?.invalidation ?? "",
    invalidationTriggered: d.thesis?.invalidationTriggered ?? false,
    invalidationTriggeredDate: d.thesis?.invalidationTriggeredDate ?? "",
    catalysts: d.thesis?.catalysts ?? "",
    confidence: d.thesis?.confidence ?? "medium",
    lastReviewedDate: d.thesis?.lastReviewedDate ?? "",
    nextReviewDate: d.thesis?.nextReviewDate ?? "",
    pillars: d.pillars.map((p) => ({
      id: p.id,
      clientKey: p.clientKey,
      title: p.title,
      expectation: p.expectation,
      currentStatus: p.currentStatus,
      trend: p.trend,
    })),
    ranges,
  };
}

const inputStyle: React.CSSProperties = {
  border: "1px solid var(--border)",
  borderRadius: 6,
  padding: "7px 10px",
  fontSize: 14,
  background: "var(--surface)",
  color: "var(--text)",
  minHeight: 44,
  fontFamily: "inherit",
  width: "100%",
  boxSizing: "border-box",
};
const labelStyle: React.CSSProperties = {
  display: "block",
  fontSize: 13,
  fontWeight: 700,
  margin: "12px 0 4px",
};
const hintStyle: React.CSSProperties = {
  fontSize: 12,
  color: "var(--dim)",
  margin: "2px 0 0",
  lineHeight: 1.55,
};

export function ThesisCard({
  symbol,
  onGoCalendar,
}: {
  symbol: string;
  onGoCalendar?: () => void;
}) {
  const queryClient = useQueryClient();
  const isEtf = symbol.startsWith("00");
  const metrics = isEtf ? ETF_METRICS : STOCK_METRICS;

  const query = useQuery({
    queryKey: qk.focusThesis(symbol),
    queryFn: () => api.getFocusThesis({ symbol }),
    staleTime: STALE.realtime,
  });
  // Linked metrics reuse the cards above (same query keys, shared
  // cache — nothing recomputed or refetched twice).
  const extrasQ = useQuery({
    queryKey: qk.focusTwseExtras(symbol),
    queryFn: () => api.getFocusTwseExtras({ symbol }),
    staleTime: STALE.intraday,
    enabled: !isEtf,
  });
  const fundQ = useQuery({
    queryKey: qk.focusFundamentals(symbol),
    queryFn: () => api.getFocusFundamentals({ symbol }),
    staleTime: STALE.intraday,
    enabled: !isEtf,
  });
  const peerQ = useQuery({
    queryKey: qk.focusPeerComparison(symbol),
    queryFn: () => api.getFocusPeerComparison({ symbol }),
    staleTime: STALE.intraday,
    enabled: !isEtf,
  });

  const d = query.data;
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<ThesisForm | null>(null);
  const [formError, setFormError] = useState("");
  const [draftNote, setDraftNote] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [updateDate, setUpdateDate] = useState("");
  const [updateNote, setUpdateNote] = useState("");
  const [updatePillarId, setUpdatePillarId] = useState<string>("");
  const [updateImpact, setUpdateImpact] = useState<Impact>("neutral");
  const [updateError, setUpdateError] = useState("");

  useEffect(() => {
    setEditing(false);
    setForm(null);
    setFormError("");
    setDraftNote("");
    setConfirmDelete(false);
    setUpdateNote("");
    setUpdatePillarId("");
    setUpdateImpact("neutral");
    setUpdateError("");
  }, [symbol]);
  useEffect(() => {
    if (d?.today && !updateDate) setUpdateDate(d.today);
  }, [d?.today, updateDate]);

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: qk.focusThesis(symbol) });

  const saveMut = useMutation({
    mutationFn: async (f: ThesisForm) =>
      await api.saveThesis({
        symbol,
        statement: f.statement.trim(),
        keyAssumptions: f.keyAssumptions.trim(),
        invalidation: f.invalidation.trim(),
        invalidationTriggered: f.invalidationTriggered,
        invalidationTriggeredDate: f.invalidationTriggered
          ? f.invalidationTriggeredDate || d?.today || null
          : null,
        catalysts: f.catalysts.trim(),
        confidence: f.confidence,
        lastReviewedDate: f.lastReviewedDate || null,
        nextReviewDate: f.nextReviewDate || null,
        pillars: f.pillars
          .filter(
            (p) =>
              p.title.trim() ||
              p.expectation.trim() ||
              p.currentStatus.trim(),
          )
          .map((p) => ({
            id: p.id,
            clientKey: p.clientKey,
            title: p.title.trim(),
            expectation: p.expectation.trim(),
            currentStatus: p.currentStatus.trim(),
            trend: p.trend,
          })),
        ranges: metrics.map((m) => ({
          metricKey: m.key,
          rangeText: (f.ranges[m.key] ?? "").trim(),
        })),
      }),
    onError: (err) =>
      setFormError(
        err instanceof Error ? err.message : "論點儲存失敗，請再試一次。",
      ),
    onSuccess: (res) => {
      if (!res.ok) {
        setFormError(res.message);
        return;
      }
      setFormError("");
      setDraftNote("");
      setEditing(false);
      void invalidate();
    },
  });

  const deleteMut = useMutation({
    mutationFn: async () => await api.deleteThesis({ symbol }),
    onError: (err) =>
      setFormError(
        err instanceof Error ? err.message : "論點刪除失敗，請再試一次。",
      ),
    onSuccess: (res) => {
      if (!res.ok) {
        setFormError(res.message);
        return;
      }
      setConfirmDelete(false);
      setEditing(false);
      void invalidate();
    },
  });

  const draftMut = useMutation({
    mutationFn: async (f: ThesisForm) =>
      await api.draftThesisPillars({
        symbol,
        statement: f.statement.trim(),
        invalidation: f.invalidation.trim(),
      }),
    onError: (err) =>
      setDraftNote(
        err instanceof Error
          ? err.message
          : "AI 草稿暫時無法產生，請手動填寫支柱。",
      ),
    onSuccess: (res) => {
      setDraftNote(res.message);
      if (!res.ok || !form) return;
      setForm({
        ...form,
        pillars: res.pillars.map((p) => ({
          id: null,
          clientKey: crypto.randomUUID(),
          title: p.title,
          expectation: p.expectation,
          currentStatus: "",
          trend: "watching" as Trend,
        })),
        keyAssumptions: form.keyAssumptions.trim()
          ? form.keyAssumptions
          : res.keyAssumptions,
        catalysts: form.catalysts.trim() ? form.catalysts : res.catalysts,
      });
    },
  });

  const addUpdateMut = useMutation({
    mutationFn: async () =>
      await api.addThesisUpdate({
        symbol,
        date: updateDate,
        note: updateNote.trim(),
        pillarId: updatePillarId ? Number(updatePillarId) : null,
        impact: updateImpact,
      }),
    onError: (err) =>
      setUpdateError(
        err instanceof Error ? err.message : "更新紀錄新增失敗，請再試一次。",
      ),
    onSuccess: (res) => {
      if (!res.ok) {
        setUpdateError(res.message);
        return;
      }
      setUpdateError("");
      setUpdateNote("");
      void invalidate();
    },
  });

  const deleteUpdateMut = useMutation({
    mutationFn: async (id: number) => await api.deleteThesisUpdate({ id }),
    onError: (err) =>
      setUpdateError(
        err instanceof Error ? err.message : "更新紀錄刪除失敗，請再試一次。",
      ),
    onSuccess: () => void invalidate(),
  });

  const startEdit = () => {
    if (!d) return;
    setForm(formFromData(d));
    setFormError("");
    setDraftNote("");
    setEditing(true);
  };

  const save = () => {
    if (!form) return;
    if (!form.statement.trim()) {
      setFormError("請先輸入一句話論點——這是你自己的判斷，AI 不會替你編。");
      return;
    }
    if (!form.invalidation.trim()) {
      setFormError(
        "請輸入一條失效條件，具體到可以驗證（例如某個指標連續幾期低於某個水準）。",
      );
      return;
    }
    const badPillar = form.pillars.some(
      (p) =>
        !p.title.trim() && (p.expectation.trim() || p.currentStatus.trim()),
    );
    if (badPillar) {
      setFormError("有支柱填了預期或狀態卻沒有標題，請補上標題或清空該列。");
      return;
    }
    setFormError("");
    saveMut.mutate(form);
  };

  const requestDraft = () => {
    if (!form) return;
    if (!form.statement.trim()) {
      setFormError("請先寫下一句話論點，AI 只能整理你寫的話。");
      return;
    }
    if (!form.invalidation.trim()) {
      setFormError("請先寫下失效條件，AI 只能整理你寫的話。");
      return;
    }
    setFormError("");
    draftMut.mutate(form);
  };

  // ---- Linked metric values (facts only, source + date each) ----
  const metricValue = (
    key: string,
  ): { value: string; sub: string; cls?: string } => {
    if (isEtf) {
      const etf = d?.etf;
      if (!etf) return { value: "—", sub: "資料載入中" };
      if (key === "etf_dividend_stability") {
        if (etf.dividends.length === 0)
          return { value: "—", sub: etf.dividendNote };
        const next = etf.dividends.find((x) => x.upcoming);
        const last = etf.dividends.find((x) => !x.upcoming);
        const parts: string[] = [
          `近 12 個月除息 ${etf.trailing12mCount} 次`,
        ];
        if (last)
          parts.push(
            `最近 ${last.date} 除息 ${last.amountPerShare != null ? `${last.amountPerShare} 元` : "金額未公告"}`,
          );
        if (next)
          parts.push(
            `即將 ${next.date} 除息 ${next.amountPerShare != null ? `${next.amountPerShare} 元` : "金額未公告"}`,
          );
        return { value: parts.join("・"), sub: etf.dividendNote };
      }
      if (key === "etf_constituents") {
        const c = etf.constituents;
        if (c.dataDate == null) return { value: "—", sub: c.note };
        const topText = c.top
          .map((t) => `${t.name} ${t.weight.toFixed(2)}%`)
          .join("、");
        const changeText =
          c.addedCount != null && c.removedCount != null
            ? `・與 ${c.prevDataDate} 相比新增 ${c.addedCount} 檔、移除 ${c.removedCount} 檔${c.biggestChanges.length > 0 ? `，權重變化最大：${c.biggestChanges.map((x) => `${x.name} ${x.fromWeight.toFixed(2)}%→${x.toWeight.toFixed(2)}%`).join("、")}` : ""}`
            : "";
        return {
          value: `${c.count} 檔成分（${c.dataDate}）前五大：${topText}${changeText}`,
          sub: c.note,
        };
      }
      return {
        value:
          etf.trailingYieldPct != null
            ? `${etf.trailingYieldPct.toFixed(2)}%`
            : "—",
        sub: etf.yieldNote,
      };
    }
    const extras = extrasQ.data;
    const fund = fundQ.data;
    const peer = peerQ.data;
    switch (key) {
      case "revenue_yoy":
        return extras?.revenue
          ? {
              value: fmtPct(extras.revenue.yoyPct, 1),
              cls: chgCls(extras.revenue.yoyPct),
              sub: `${extras.revenue.yearMonth} 月營收${extras.revenue.reportDate ? `・出表 ${extras.revenue.reportDate}` : ""}・${extras.revenueNote}`,
            }
          : {
              value: "—",
              sub: extras ? extras.revenueNote : "資料載入中（讀本站資料庫）",
            };
      case "gross_margin":
        return fund?.income.latestGrossMarginPct != null
          ? {
              value: `${fund.income.latestGrossMarginPct.toFixed(1)}%`,
              sub: `${fund.income.latestLabel ?? ""} 單季・出表 ${fund.income.reportDate}・${fund.income.sourceNote}`,
            }
          : {
              value: "—",
              sub: fund
                ? fund.income.grossMarginNote || "單季毛利率缺資料。"
                : "資料載入中（讀本站資料庫）",
            };
      case "eps":
        return fund?.income.latestEpsSingle != null
          ? {
              value: `${fund.income.latestEpsSingle.toFixed(2)} 元`,
              sub: `${fund.income.latestLabel ?? ""} 單季・出表 ${fund.income.reportDate}・${fund.income.sourceNote}`,
            }
          : {
              value: "—",
              sub: fund
                ? fund.income.epsNote || "單季 EPS 缺資料。"
                : "資料載入中（讀本站資料庫）",
            };
      case "dividend_yield":
        return extras?.valuation?.dividendYield != null
          ? {
              value: `${extras.valuation.dividendYield.toFixed(2)}%`,
              sub: `${extras.valuation.date}・${extras.valuationNote}`,
            }
          : {
              value: "—",
              sub: extras
                ? extras.valuation
                  ? `證交所未公布（${extras.valuation.date}・${extras.valuationNote}）`
                  : extras.valuationNote
                : "資料載入中（讀本站資料庫）",
            };
      case "pe":
        return extras?.valuation?.pe != null
          ? {
              value: extras.valuation.pe.toFixed(2),
              sub: `${extras.valuation.date}・${extras.valuationNote}`,
            }
          : {
              value: "—",
              sub: extras
                ? extras.valuation
                  ? `證交所未公布（${extras.valuation.date}・${extras.valuationNote}）`
                  : extras.valuationNote
                : "資料載入中（讀本站資料庫）",
            };
      case "peer_pe_median": {
        const median = peer?.stats.pe.median ?? null;
        const targetRow = peer?.rows.find((r) => r.isTarget);
        return median != null
          ? {
              value: median.toFixed(2),
              sub: `${peer?.peerGroupLabel ?? "同業"} ${peer?.stats.pe.count ?? 0} 家（含目標公司）・估值日期 ${targetRow?.valuationDate ?? ""}・見上方同業比較卡`,
            }
          : {
              value: "—",
              sub: peer
                ? "同業本益比無有值資料（見上方同業比較卡）。"
                : "資料載入中（讀本站資料庫）",
            };
      }
      default:
        return { value: "—", sub: "" };
    }
  };

  const rangeOf = (key: string): string =>
    d?.ranges.find((r) => r.metricKey === key)?.rangeText ?? "";

  const title = isEtf ? "策略論點" : "論點";
  const thesis = d?.thesis ?? null;
  const reviewDue =
    thesis?.nextReviewDate != null &&
    d != null &&
    thesis.nextReviewDate <= d.today;

  return (
    <section className="card" aria-label={title} id={`thesis-card-${symbol}`}>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: "4px 10px",
          alignItems: "baseline",
        }}
      >
        <h3 style={{ margin: 0 }}>{title}</h3>
        {thesis && (
          <span
            className={
              thesis.confidence === "high"
                ? "tag ok"
                : thesis.confidence === "medium"
                  ? "tag mid"
                  : "tag"
            }
          >
            {CONFIDENCE_LABEL[thesis.confidence]}
          </span>
        )}
        {thesis?.lastReviewedDate && (
          <span style={{ fontSize: 12, color: "var(--dim)" }}>
            最後檢視 {thesis.lastReviewedDate}
          </span>
        )}
        {thesis?.nextReviewDate && (
          <span
            className={reviewDue ? "tag bad" : undefined}
            style={
              reviewDue
                ? undefined
                : { fontSize: 12, color: "var(--dim)" }
            }
          >
            下次檢視 {thesis.nextReviewDate}
            {reviewDue ? "（已到檢視日）" : ""}
          </span>
        )}
        <span style={{ flex: 1 }} />
        {d && !editing && (
          <button type="button" className="refresh-btn" onClick={startEdit}>
            {thesis ? "編輯論點" : "建立論點"}
          </button>
        )}
        {thesis && !editing && !confirmDelete && (
          <button
            type="button"
            className="refresh-btn"
            onClick={() => setConfirmDelete(true)}
          >
            刪除論點
          </button>
        )}
      </div>

      {query.isPending ? (
        <p style={{ fontSize: 14 }}>論點資料載入中…（讀本站資料庫）</p>
      ) : !d ? (
        <p style={{ fontSize: 14 }}>
          論點資料暫時無法取得，請稍後重新整理。
          <button
            type="button"
            className="refresh-btn"
            style={{ marginLeft: 8 }}
            onClick={() => void query.refetch()}
          >
            重新載入
          </button>
        </p>
      ) : editing && form ? (
        <div aria-label={`${title}編輯`}>
          <p className="sub" style={{ marginTop: 6 }}>
            {isEtf
              ? "策略論點記錄你持有這檔 ETF 的理由：支柱圍繞配息穩定性、成分股變化、殖利率，不寫公司營運支柱。"
              : "論點是你自己的判斷，AI 不會替你編。先寫一句話論點與一條失效條件就能儲存，支柱、假設與催化劑以後再補。"}
          </p>

          <label style={labelStyle} htmlFor={`thesis-statement-${symbol}`}>
            一句話論點（必填）
          </label>
          <textarea
            id={`thesis-statement-${symbol}`}
            style={{ ...inputStyle, minHeight: 56 }}
            rows={2}
            {...FIELDS.saveThesis.statement}
            value={form.statement}
            onChange={(e) => setForm({ ...form, statement: e.target.value })}
            placeholder={
              isEtf
                ? "例如：用這檔 ETF 取得穩定的配息現金流，成分股分散、不押單一公司"
                : "例如：AI 伺服器需求帶動營收成長，毛利率守在目前水準"
            }
          />

          <label style={labelStyle} htmlFor={`thesis-invalidation-${symbol}`}>
            失效條件（必填，具體到可以驗證）
          </label>
          <textarea
            id={`thesis-invalidation-${symbol}`}
            style={{ ...inputStyle, minHeight: 56 }}
            rows={2}
            {...FIELDS.saveThesis.invalidation}
            value={form.invalidation}
            onChange={(e) =>
              setForm({ ...form, invalidation: e.target.value })
            }
            placeholder={
              isEtf
                ? "例如：連續兩期配息金額較去年同期減少三成以上，或前三大成分股權重合計超過五成"
                : "例如：月營收年增率連續三個月轉負，或單季毛利率跌破五成"
            }
          />
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: "8px 14px",
              alignItems: "center",
              marginTop: 10,
            }}
          >
            <label
              htmlFor={`thesis-invalidation-triggered-${symbol}`}
              style={{
                display: "flex",
                gap: 8,
                alignItems: "center",
                fontSize: 14,
                fontWeight: 700,
                minHeight: 44,
              }}
            >
              <input
                id={`thesis-invalidation-triggered-${symbol}`}
                type="checkbox"
                checked={form.invalidationTriggered}
                onChange={(e) =>
                  setForm({
                    ...form,
                    invalidationTriggered: e.target.checked,
                    invalidationTriggeredDate: e.target.checked
                      ? form.invalidationTriggeredDate || d.today
                      : "",
                  })
                }
              />
              失效條件已觸發
            </label>
            {form.invalidationTriggered && (
              <span
                style={{ display: "flex", gap: 8, alignItems: "center" }}
              >
                <label
                  htmlFor={`thesis-invalidation-triggered-date-${symbol}`}
                  style={{ fontSize: 13, fontWeight: 700 }}
                >
                  觸發日期
                </label>
                <input
                  id={`thesis-invalidation-triggered-date-${symbol}`}
                  type="date"
                  style={{ ...inputStyle, width: "auto" }}
                  value={form.invalidationTriggeredDate}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      invalidationTriggeredDate: e.target.value,
                    })
                  }
                />
              </span>
            )}
          </div>
          <p style={hintStyle}>
            失效條件是否觸發由你判斷標記，系統不會自己推論；勾選後儲存，卡片底部的模擬交易建議會依失效條件已觸發判定為賣。取消勾選即回到未觸發。
          </p>

          <div style={{ marginTop: 12 }}>
            <button
              type="button"
              className="refresh-btn"
              disabled={draftMut.isPending}
              onClick={requestDraft}
            >
              {draftMut.isPending
                ? "AI 整理草稿中…"
                : "請 AI 依我的論點整理支柱草稿"}
            </button>
            <p style={hintStyle}>
              AI 只整理你上面寫的話成支柱草稿，草稿填進下方欄位、不會直接儲存；你檢查修改後按「儲存論點」才寫入。
            </p>
            {draftNote && (
              <p style={{ fontSize: 13, margin: "6px 0 0" }} role="status">
                {draftNote}
              </p>
            )}
          </div>

          <h4 className="sim-h" style={{ marginTop: 16 }}>
            支柱（3 到 5 條，可先留空以後再補）
          </h4>
          {form.pillars.map((p, i) => (
            <fieldset
              key={p.id ?? `new-${i}`}
              style={{
                border: "1px solid var(--border)",
                borderRadius: 8,
                padding: "10px 12px",
                margin: "0 0 10px",
              }}
            >
              <legend style={{ fontSize: 13, fontWeight: 700, padding: "0 4px" }}>
                支柱 {i + 1}
              </legend>
              <label
                style={{ ...labelStyle, marginTop: 2 }}
                htmlFor={`thesis-pillar-title-${symbol}-${i}`}
              >
                支柱標題
              </label>
              <input
                id={`thesis-pillar-title-${symbol}-${i}`}
                style={inputStyle}
                {...FIELDS.saveThesis.pillars.title}
                value={p.title}
                onChange={(e) => {
                  const pillars = [...form.pillars];
                  pillars[i] = { ...p, title: e.target.value };
                  setForm({ ...form, pillars });
                }}
                placeholder={
                  isEtf
                    ? "例如：配息穩定性"
                    : "例如：營收成長"
                }
              />
              <label
                style={labelStyle}
                htmlFor={`thesis-pillar-expectation-${symbol}-${i}`}
              >
                原始預期
              </label>
              <textarea
                id={`thesis-pillar-expectation-${symbol}-${i}`}
                style={{ ...inputStyle, minHeight: 44 }}
                rows={2}
                {...FIELDS.saveThesis.pillars.expectation}
                value={p.expectation}
                onChange={(e) => {
                  const pillars = [...form.pillars];
                  pillars[i] = { ...p, expectation: e.target.value };
                  setForm({ ...form, pillars });
                }}
                placeholder="建立論點時你預期會看到什麼（寫成之後能拿事實對照的樣子）"
              />
              <label
                style={labelStyle}
                htmlFor={`thesis-pillar-status-${symbol}-${i}`}
              >
                目前狀態
              </label>
              <textarea
                id={`thesis-pillar-status-${symbol}-${i}`}
                style={{ ...inputStyle, minHeight: 44 }}
                rows={2}
                {...FIELDS.saveThesis.pillars.currentStatus}
                value={p.currentStatus}
                onChange={(e) => {
                  const pillars = [...form.pillars];
                  pillars[i] = { ...p, currentStatus: e.target.value };
                  setForm({ ...form, pillars });
                }}
                placeholder="最近一次檢視時，這條支柱的實際狀況"
              />
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  gap: 8,
                  alignItems: "center",
                  marginTop: 10,
                }}
              >
                <label
                  htmlFor={`thesis-pillar-trend-${symbol}-${i}`}
                  style={{ fontSize: 13, fontWeight: 700 }}
                >
                  趨勢
                </label>
                <select
                  id={`thesis-pillar-trend-${symbol}-${i}`}
                  style={{ ...inputStyle, width: "auto" }}
                  value={p.trend}
                  onChange={(e) => {
                    const pillars = [...form.pillars];
                    pillars[i] = { ...p, trend: e.target.value as Trend };
                    setForm({ ...form, pillars });
                  }}
                >
                  <option value="on_track">符合預期</option>
                  <option value="lagging">落後</option>
                  <option value="watching">待觀察</option>
                </select>
                <button
                  type="button"
                  className="refresh-btn"
                  aria-label={`移除支柱 ${i + 1}${p.title ? `（${p.title}）` : ""}`}
                  onClick={() =>
                    setForm({
                      ...form,
                      pillars: form.pillars.filter((_, j) => j !== i),
                    })
                  }
                >
                  移除這條支柱
                </button>
              </div>
            </fieldset>
          ))}
          {form.pillars.length < 5 && (
            <button
              type="button"
              className="refresh-btn"
              onClick={() =>
                setForm({ ...form, pillars: [...form.pillars, emptyPillar()] })
              }
            >
              新增一條支柱
            </button>
          )}

          <label style={labelStyle} htmlFor={`thesis-assumptions-${symbol}`}>
            關鍵假設
          </label>
          <textarea
            id={`thesis-assumptions-${symbol}`}
            style={{ ...inputStyle, minHeight: 56 }}
            rows={2}
            {...FIELDS.saveThesis.keyAssumptions}
            value={form.keyAssumptions}
            onChange={(e) =>
              setForm({ ...form, keyAssumptions: e.target.value })
            }
            placeholder="這個論點成立的前提是什麼（假設變了，論點就要重看）"
          />

          <label style={labelStyle} htmlFor={`thesis-catalysts-${symbol}`}>
            催化劑（你的筆記；行事曆事件在下方自動連動）
          </label>
          <textarea
            id={`thesis-catalysts-${symbol}`}
            style={{ ...inputStyle, minHeight: 56 }}
            rows={2}
            {...FIELDS.saveThesis.catalysts}
            value={form.catalysts}
            onChange={(e) => setForm({ ...form, catalysts: e.target.value })}
            placeholder={
              isEtf
                ? "例如：下次除息公告、成分股定期調整"
                : "例如：下季法說會、月營收公布、財報季"
            }
          />

          <h4 className="sim-h" style={{ marginTop: 16 }}>
            追蹤指標的觀察區間（你自己定的範圍，可留空）
          </h4>
          {metrics.map((m) => (
            <div key={m.key}>
              <label
                style={labelStyle}
                htmlFor={`thesis-range-${symbol}-${m.key}`}
              >
                {m.label}・觀察區間
              </label>
              <input
                id={`thesis-range-${symbol}-${m.key}`}
                style={inputStyle}
                {...FIELDS.saveThesis.ranges.rangeText}
                value={form.ranges[m.key] ?? ""}
                onChange={(e) =>
                  setForm({
                    ...form,
                    ranges: { ...form.ranges, [m.key]: e.target.value },
                  })
                }
                placeholder="例如：年增率維持正成長"
              />
            </div>
          ))}

          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: "10px 18px",
              marginTop: 14,
            }}
          >
            <div>
              <label
                style={{ ...labelStyle, marginTop: 0 }}
                htmlFor={`thesis-confidence-${symbol}`}
              >
                信心
              </label>
              <select
                id={`thesis-confidence-${symbol}`}
                style={{ ...inputStyle, width: "auto" }}
                value={form.confidence}
                onChange={(e) =>
                  setForm({
                    ...form,
                    confidence: e.target.value as Confidence,
                  })
                }
              >
                <option value="high">高</option>
                <option value="medium">中</option>
                <option value="low">低</option>
              </select>
            </div>
            <div>
              <label
                style={{ ...labelStyle, marginTop: 0 }}
                htmlFor={`thesis-last-review-${symbol}`}
              >
                最後檢視日
              </label>
              <input
                id={`thesis-last-review-${symbol}`}
                type="date"
                style={{ ...inputStyle, width: "auto" }}
                value={form.lastReviewedDate}
                onChange={(e) =>
                  setForm({ ...form, lastReviewedDate: e.target.value })
                }
              />
            </div>
            <div>
              <label
                style={{ ...labelStyle, marginTop: 0 }}
                htmlFor={`thesis-next-review-${symbol}`}
              >
                下次檢視日
              </label>
              <input
                id={`thesis-next-review-${symbol}`}
                type="date"
                style={{ ...inputStyle, width: "auto" }}
                value={form.nextReviewDate}
                onChange={(e) =>
                  setForm({ ...form, nextReviewDate: e.target.value })
                }
              />
            </div>
          </div>

          {formError && (
            <p
              style={{ color: "var(--up)", fontSize: 13, margin: "10px 0 0" }}
              role="alert"
            >
              {formError}
            </p>
          )}
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: 8,
              marginTop: 14,
            }}
          >
            <button
              type="button"
              className="refresh-btn"
              disabled={saveMut.isPending}
              onClick={save}
            >
              {saveMut.isPending ? "儲存中…" : "儲存論點"}
            </button>
            <button
              type="button"
              className="refresh-btn"
              disabled={saveMut.isPending}
              onClick={() => {
                setEditing(false);
                setFormError("");
                setDraftNote("");
              }}
            >
              取消
            </button>
          </div>
        </div>
      ) : (
        <>
          {confirmDelete && thesis && (
            <div
              style={{
                border: "1px solid var(--border)",
                borderRadius: 8,
                padding: "10px 12px",
                margin: "10px 0",
              }}
              role="alert"
            >
              <p style={{ fontSize: 14, margin: "0 0 8px" }}>
                確定要刪除這檔的{title}嗎？支柱、評分卡、更新紀錄與模擬交易建議歷史會一併刪除，無法復原。
              </p>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="refresh-btn"
                  disabled={deleteMut.isPending}
                  onClick={() => deleteMut.mutate()}
                >
                  {deleteMut.isPending ? "刪除中…" : "確定刪除"}
                </button>
                <button
                  type="button"
                  className="refresh-btn"
                  onClick={() => setConfirmDelete(false)}
                >
                  取消
                </button>
              </div>
            </div>
          )}
          {formError && (
            <p
              style={{ color: "var(--up)", fontSize: 13, margin: "8px 0 0" }}
              role="alert"
            >
              {formError}
            </p>
          )}

          {!thesis ? (
            <div style={{ marginTop: 8 }}>
              <p style={{ fontSize: 14, lineHeight: 1.7, margin: "0 0 6px" }}>
                這檔還沒有{title}。{title}是你自己的判斷，AI 不會替你編——
                先輸入一句話論點與一條具體到可以驗證的失效條件就能建立，
                {isEtf
                  ? "支柱（配息穩定性、成分股變化、殖利率）以後再補。"
                  : "3 到 5 條支柱以後再補。"}
              </p>
              <p style={{ fontSize: 13, color: "var(--dim)", lineHeight: 1.65, margin: 0 }}>
                建立後，這張卡會把你的支柱做成評分卡（原始預期／目前狀態／趨勢），
                追蹤指標與催化劑事件在下方自動連動既有資料，事件過後回來新增更新紀錄對照；
                卡片底部會依評分卡狀態給模擬交易建議（這不是用來真實交易的建議）。
              </p>
            </div>
          ) : (
            <div style={{ marginTop: 8 }}>
              <p
                style={{
                  fontSize: 16,
                  fontWeight: 700,
                  lineHeight: 1.6,
                  margin: "0 0 8px",
                }}
              >
                {thesis.statement}
              </p>
              {thesis.keyAssumptions && (
                <p className="kv" style={{ margin: "2px 0 6px" }}>
                  <b>關鍵假設</b>：{thesis.keyAssumptions}
                </p>
              )}
              <p className="kv" style={{ margin: "2px 0 6px" }}>
                <b>失效條件</b>：{thesis.invalidation}{" "}
                {thesis.invalidationTriggered ? (
                  <span className="tag bad">
                    已觸發
                    {thesis.invalidationTriggeredDate
                      ? `（${thesis.invalidationTriggeredDate}）`
                      : ""}
                  </span>
                ) : (
                  <span className="tag ok">未觸發</span>
                )}
              </p>
              {thesis.catalysts && (
                <p className="kv" style={{ margin: "2px 0 6px" }}>
                  <b>催化劑筆記</b>：{thesis.catalysts}
                </p>
              )}

              <h4 className="sim-h" style={{ marginTop: 14 }}>
                支柱評分卡
              </h4>
              {d.pillars.length === 0 ? (
                <p style={{ fontSize: 13.5 }}>
                  尚無支柱。點「編輯論點」補上 3 到 5 條支柱
                  {isEtf ? "（配息穩定性、成分股變化、殖利率）" : ""}
                  ，評分卡會逐條對照原始預期與目前狀態。
                </p>
              ) : (
                <div className="tbl-scroll">
                  <table className="mini" style={{ fontSize: 13, width: "100%" }}>
                    <thead>
                      <tr>
                        <th>支柱</th>
                        <th>原始預期</th>
                        <th>目前狀態</th>
                        <th>趨勢</th>
                      </tr>
                    </thead>
                    <tbody>
                      {d.pillars.map((p) => (
                        <tr key={p.id}>
                          <td style={{ minWidth: 110 }}>
                            <b>{p.title}</b>
                          </td>
                          <td>{p.expectation || "—"}</td>
                          <td>{p.currentStatus || "—"}</td>
                          <td style={{ whiteSpace: "nowrap" }}>
                            <span className={TREND_TAG[p.trend]}>
                              {TREND_LABEL[p.trend]}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          <h4 className="sim-h" style={{ marginTop: 16 }}>
            追蹤指標（連動既有資料）
          </h4>
          <div className="tbl-scroll">
            <table className="mini" style={{ fontSize: 13, width: "100%" }}>
              <thead>
                <tr>
                  <th>指標</th>
                  <th>目前值</th>
                  <th>我的觀察區間</th>
                </tr>
              </thead>
              <tbody>
                {metrics.map((m) => {
                  const v = metricValue(m.key);
                  const range = rangeOf(m.key);
                  return (
                    <tr key={m.key}>
                      <td style={{ whiteSpace: "nowrap" }}>
                        <b>{m.label}</b>
                      </td>
                      <td>
                        <span className={`num ${v.cls ?? ""}`}>{v.value}</span>
                        <span
                          style={{
                            display: "block",
                            fontSize: 10.5,
                            color: "var(--dim)",
                            lineHeight: 1.5,
                          }}
                        >
                          {v.sub}
                        </span>
                      </td>
                      <td>{range || "—（編輯論點時填寫）"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {isEtf && d.etf && d.etf.dividends.length > 0 && (
            <p className="sub" style={{ margin: "8px 0 0", lineHeight: 1.65 }}>
              除息紀錄：
              {d.etf.dividends
                .map(
                  (x) =>
                    `${x.date}${x.upcoming ? "（即將除息）" : ""} ${x.amountPerShare != null ? `${x.amountPerShare} 元` : "金額未公告"}`,
                )
                .join("・")}
            </p>
          )}

          <h4 className="sim-h" style={{ marginTop: 16 }}>
            催化劑事件（連動行事曆）
            {onGoCalendar && (
              <button
                type="button"
                className="refresh-btn"
                style={{ marginLeft: 10 }}
                onClick={onGoCalendar}
              >
                前往行事曆頁
              </button>
            )}
          </h4>
          {d.catalysts.length === 0 && d.deadlines.length === 0 ? (
            <p style={{ fontSize: 13.5 }}>
              行事曆目前沒有這檔的法說會或除權息事件；有新的公告時會出現在這裡。
            </p>
          ) : (
            <ul className="plain">
              {d.catalysts.map((e) => (
                <li key={e.id}>
                  <span className="ev-date">
                    {fmtMd(e.date)}
                  </span>
                  <span className="tag" style={{ marginRight: 6 }}>
                    {e.kindLabel}
                  </span>
                  {e.title}
                  {e.timeLabel ? `・${e.timeLabel}` : ""}
                  {e.detail ? (
                    <span className="div-note">{e.detail}</span>
                  ) : null}
                  <span
                    style={{
                      display: "block",
                      fontSize: 11,
                      color: "var(--dim)",
                    }}
                  >
                    {e.date}
                    {e.endDate && e.endDate !== e.date
                      ? ` 至 ${e.endDate}`
                      : ""}
                    ・來源：{e.source || "行事曆"}
                    {e.passed ? "・已結束" : ""}
                  </span>
                  {e.passed && thesis && (
                    <button
                      type="button"
                      className="refresh-btn"
                      style={{ marginTop: 4 }}
                      aria-label={`為 ${e.title} 新增更新紀錄`}
                      onClick={() => {
                        setUpdateDate(e.date);
                        setUpdateError("");
                        document
                          .getElementById(`thesis-update-note-${symbol}`)
                          ?.focus();
                      }}
                    >
                      事件已過，新增更新紀錄對照
                    </button>
                  )}
                </li>
              ))}
              {d.deadlines.map((dl) => (
                <li key={`${dl.date}-${dl.label}`}>
                  <span className="ev-date">
                    {fmtMd(dl.date)}
                  </span>
                  <span className="tag" style={{ marginRight: 6 }}>
                    申報期限
                  </span>
                  {dl.label}
                  <span
                    style={{
                      display: "block",
                      fontSize: 11,
                      color: "var(--dim)",
                    }}
                  >
                    {dl.date}・{dl.note}
                  </span>
                </li>
              ))}
            </ul>
          )}

          {thesis && (
            <>
              <h4 className="sim-h" style={{ marginTop: 16 }}>
                更新紀錄
              </h4>
              {d.updates.length === 0 ? (
                <p style={{ fontSize: 13.5 }}>
                  尚無更新紀錄。催化劑事件過後、或看到加強／削弱論點的證據時，在下方記一筆——反面證據與正面證據同樣記錄。
                </p>
              ) : (
                <ul className="plain">
                  {d.updates.map((u) => (
                    <li key={u.id}>
                      <span className="ev-date">
                        {fmtMd(u.date)}
                      </span>
                      <span className={IMPACT_TAG[u.impact]} style={{ marginRight: 6 }}>
                        {IMPACT_LABEL[u.impact]}
                      </span>
                      {u.pillarTitle ? (
                        <span className="tag" style={{ marginRight: 6 }}>
                          {u.pillarTitle}
                        </span>
                      ) : null}
                      {u.note}
                      <span
                        style={{
                          display: "block",
                          fontSize: 11,
                          color: "var(--dim)",
                        }}
                      >
                        {u.date}
                        {u.pillarTitle
                          ? `・影響支柱：${u.pillarTitle}`
                          : "・影響整體論點"}
                      </span>
                      <button
                        type="button"
                        className="refresh-btn"
                        style={{ marginTop: 4 }}
                        aria-label={`刪除 ${u.date} 的更新紀錄`}
                        disabled={deleteUpdateMut.isPending}
                        onClick={() => deleteUpdateMut.mutate(u.id)}
                      >
                        刪除這筆紀錄
                      </button>
                    </li>
                  ))}
                </ul>
              )}

              <div
                style={{
                  border: "1px solid var(--border)",
                  borderRadius: 8,
                  padding: "10px 12px",
                  marginTop: 12,
                }}
              >
                <p style={{ fontSize: 13.5, fontWeight: 700, margin: "0 0 4px" }}>
                  新增更新紀錄
                </p>
                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    gap: "10px 14px",
                  }}
                >
                  <div>
                    <label
                      style={{ ...labelStyle, marginTop: 6 }}
                      htmlFor={`thesis-update-date-${symbol}`}
                    >
                      日期
                    </label>
                    <input
                      id={`thesis-update-date-${symbol}`}
                      type="date"
                      style={{ ...inputStyle, width: "auto" }}
                      value={updateDate}
                      onChange={(e) => setUpdateDate(e.target.value)}
                    />
                  </div>
                  <div>
                    <label
                      style={{ ...labelStyle, marginTop: 6 }}
                      htmlFor={`thesis-update-pillar-${symbol}`}
                    >
                      影響哪條支柱
                    </label>
                    <select
                      id={`thesis-update-pillar-${symbol}`}
                      style={{ ...inputStyle, width: "auto" }}
                      value={updatePillarId}
                      onChange={(e) => setUpdatePillarId(e.target.value)}
                    >
                      <option value="">整體論點</option>
                      {d.pillars.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.title}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label
                      style={{ ...labelStyle, marginTop: 6 }}
                      htmlFor={`thesis-update-impact-${symbol}`}
                    >
                      對論點的影響
                    </label>
                    <select
                      id={`thesis-update-impact-${symbol}`}
                      style={{ ...inputStyle, width: "auto" }}
                      value={updateImpact}
                      onChange={(e) =>
                        setUpdateImpact(e.target.value as Impact)
                      }
                    >
                      <option value="strengthen">加強</option>
                      <option value="weaken">削弱</option>
                      <option value="neutral">中性</option>
                    </select>
                  </div>
                </div>
                <label
                  style={labelStyle}
                  htmlFor={`thesis-update-note-${symbol}`}
                >
                  發生了什麼
                </label>
                <textarea
                  id={`thesis-update-note-${symbol}`}
                  style={{ ...inputStyle, minHeight: 52 }}
                  rows={2}
                  {...FIELDS.addThesisUpdate.note}
                  value={updateNote}
                  onChange={(e) => setUpdateNote(e.target.value)}
                  placeholder="例如：11 月營收年增率公布，數字與支柱預期的對照結果"
                />
                {updateError && (
                  <p
                    style={{
                      color: "var(--up)",
                      fontSize: 13,
                      margin: "8px 0 0",
                    }}
                    role="alert"
                  >
                    {updateError}
                  </p>
                )}
                <button
                  type="button"
                  className="refresh-btn"
                  style={{ marginTop: 10 }}
                  disabled={addUpdateMut.isPending}
                  onClick={() => {
                    if (!updateDate) {
                      setUpdateError("請選擇日期。");
                      return;
                    }
                    if (!updateNote.trim()) {
                      setUpdateError("請寫下發生了什麼。");
                      return;
                    }
                    setUpdateError("");
                    addUpdateMut.mutate();
                  }}
                >
                  {addUpdateMut.isPending ? "新增中…" : "新增紀錄"}
                </button>
              </div>
            </>
          )}

          <div
            aria-label="模擬交易建議"
            style={{
              borderTop: "1px solid var(--border)",
              marginTop: 16,
              paddingTop: 2,
            }}
          >
            <h4 className="sim-h" style={{ marginTop: 12 }}>
              模擬交易建議
            </h4>
            {d.simRecommendation.status !== "none" ? (
              <>
                <p
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    gap: "4px 10px",
                    alignItems: "baseline",
                    margin: "0 0 6px",
                  }}
                >
                  <span
                    className={
                      d.simRecommendation.status === "buy" ? "up" : "down"
                    }
                    style={{ fontSize: 18, fontWeight: 800 }}
                  >
                    {d.simRecommendation.label}
                  </span>
                  {d.simRecommendation.date && (
                    <span style={{ fontSize: 12, color: "var(--dim)" }}>
                      建議日期 {d.simRecommendation.date}
                    </span>
                  )}
                </p>
                <p style={{ fontSize: 13.5, lineHeight: 1.65, margin: 0 }}>
                  依據：{d.simRecommendation.basis}
                </p>
              </>
            ) : (
              <p style={{ fontSize: 13.5, lineHeight: 1.65, margin: 0 }}>
                {d.simRecommendation.reason}
              </p>
            )}
            <p
              className="sub"
              style={{ margin: "8px 0 0", fontSize: 11.5, lineHeight: 1.6 }}
            >
              判定規則：支柱多數符合預期且失效條件未觸發才給買的模擬建議；任一支柱落後或失效條件已觸發則給賣的模擬建議。建議隨評分卡更新而更新並存入歷史。這不是用來真實交易的建議，不寫買點與目標價。
            </p>
            {d.simHistory.length > 0 && (
              <details style={{ marginTop: 10 }}>
                <summary
                  style={{
                    fontSize: 13.5,
                    fontWeight: 700,
                    cursor: "pointer",
                    minHeight: 44,
                  }}
                >
                  歷史建議（{d.simHistory.length} 筆
                  {d.simRecommendation.status !== "none"
                    ? "，含目前這筆"
                    : ""}
                  ）
                </summary>
                <ul className="plain">
                  {d.simHistory.map((h) => (
                    <li key={h.id}>
                      <span className="ev-date">
                        {fmtMd(h.date)}
                      </span>
                      <span
                        className={
                          h.recommendation === "buy" ? "up" : "down"
                        }
                        style={{ fontWeight: 700 }}
                      >
                        {h.label}
                      </span>
                      <span
                        style={{
                          display: "block",
                          fontSize: 12,
                          color: "var(--dim)",
                          lineHeight: 1.6,
                        }}
                      >
                        {h.date}・依據：{h.basis}
                      </span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>

          <p
            className="sub"
            style={{ margin: "12px 0 0", fontSize: 11, lineHeight: 1.6 }}
          >
            {title}
            是你自己的判斷紀錄，只做事實對照；上方模擬交易建議僅供模擬交易參考，不是真實持股的買賣建議。
            {isEtf
              ? "配息與成分股數字來源與日期標示於各列；殖利率為本站依除息紀錄推算，證交所無 ETF 官方彙總值。"
              : "追蹤指標沿用上方估值・月營收、基本面三圖與同業比較卡同一批資料，每個數字標來源與資料日期。"}
            催化劑事件來自行事曆頁同一份事件資料
            {isEtf ? "" : "，月營收與財報日期為法定申報期限"}。
          </p>
        </>
      )}
    </section>
  );
}
