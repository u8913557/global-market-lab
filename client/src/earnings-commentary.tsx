// 財報短評 (added 2026-12-13): post-earnings commentary card in
// the 觀察名單深入區, right after the 基本面三圖 (ordinary shares
// only — ETFs have no 季報 and never mount this card; US tickers
// have no 深入區). When the latest published quarter has no
// commentary yet the card prompts 「財報已公布，可產生短評」
// (naming a passed 行事曆 法說會/財報 event when the calendar
// holds one); generation happens only on the user's button
// press, never automatically. The server writes ≤300 字 in three
// sections （變了什麼 / 與預期差在哪 / 接下來看什麼） from the
// 基本面三圖 facts via the same inference + number-check
// mechanism as 問一問, stores it, and this card shows the newest
// commentary with its generation date, sources and fact lines,
// plus history. After generating, the card prompts checking the
// 論點評分卡 and refreshes the 同業比較 card only when the
// server reports the numbers actually changed. No buy/sell
// advice, buy points, target prices, or price predictions.

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { STALE, qk } from "./query-keys";

type Card = ApiResponse<typeof api, "getEarningsCommentary">;
type Commentary = NonNullable<Card["latest"]>;

function fmtGeneratedAt(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-TW", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function CommentaryBody({ c }: { c: Commentary }) {
  const sections: Array<{ label: string; text: string }> = [
    { label: "變了什麼", text: c.changed },
    { label: "與預期差在哪", text: c.vsExpectation },
    { label: "接下來看什麼", text: c.watchNext },
  ];
  return (
    <div>
      {sections.map((s) => (
        <p key={s.label} style={{ fontSize: 14, lineHeight: 1.65, margin: "6px 0" }}>
          <b>{s.label}：</b>
          {s.text}
        </p>
      ))}
      <p className="sub" style={{ margin: "6px 0 0" }}>
        {c.label} 財報短評・產生於 {fmtGeneratedAt(c.createdAt)}
        {c.reportDate ? `・財報出表日期 ${c.reportDate}` : ""}
        {c.dataDate ? `・資料日期 ${c.dataDate}` : ""}
        {c.sources.length > 0
          ? `・來源：${c.sources.map((s) => s.label).join("、")}`
          : ""}
        {c.aiOk ? "" : "・AI 整理暫時無法使用或未通過數字核對，以上為事實原文整理"}
      </p>
      {c.facts.length > 0 && (
        <details style={{ marginTop: 6 }}>
          <summary
            style={{ fontSize: 12.5, color: "var(--dim)", cursor: "pointer" }}
          >
            依據與來源（逐項對帳）
          </summary>
          <ul className="plain" style={{ marginTop: 6 }}>
            {c.facts.map((fact, i) => (
              <li key={i} style={{ fontSize: 12.5, lineHeight: 1.6 }}>
                {fact}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

export function EarningsCommentaryCard({ symbol }: { symbol: string }) {
  const isEtf = symbol.startsWith("00");
  const queryClient = useQueryClient();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [showThesisPrompt, setShowThesisPrompt] = useState(false);

  const query = useQuery({
    queryKey: qk.focusEarningsCommentary(symbol),
    queryFn: () => api.getEarningsCommentary({ symbol }),
    staleTime: STALE.intraday,
    enabled: !isEtf,
  });

  const generate = useMutation({
    mutationFn: async () => await api.generateEarningsCommentary({ symbol }),
    onError: (err) => {
      setError(
        err instanceof Error
          ? `短評產生失敗：${err.message}。可以再按一次。`
          : "短評產生失敗，請再按一次。",
      );
    },
    onSuccess: (res) => {
      if (!res.ok || !res.commentary) {
        setError(res.message);
        return;
      }
      setError("");
      setNotice(
        res.refreshPeer
          ? `${res.message}數字有變，同業比較卡已刷新。`
          : `${res.message}數字與上一則相同，同業比較卡不需刷新。`,
      );
      setShowThesisPrompt(res.thesisPrompt);
      queryClient.invalidateQueries({
        queryKey: qk.focusEarningsCommentary(symbol),
      });
      if (res.refreshPeer) {
        queryClient.invalidateQueries({
          queryKey: qk.focusPeerComparison(symbol),
        });
      }
    },
  });

  // ETF（0050、0056、00878、00919 等）是基金、沒有季報：整張卡
  // 不顯示（伺服器端亦回 isEtf 擋下）。
  if (isEtf) return null;
  const d = query.data;
  const history = (d?.history ?? []).slice(1);

  return (
    <section
      className="card"
      aria-label="財報短評"
      id={`earnings-commentary-card-${symbol}`}
    >
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: "4px 10px",
          alignItems: "baseline",
        }}
      >
        <h3 style={{ margin: 0 }}>財報短評</h3>
        {d?.latestLabel && (
          <span style={{ fontSize: 12, color: "var(--dim)" }}>
            最新季別 {d.latestLabel}
            {d.reportDate ? `・出表日期 ${d.reportDate}` : ""}
          </span>
        )}
        <span style={{ flex: 1 }} />
        {d?.canGenerate && (
          <button
            type="button"
            className="refresh-btn"
            disabled={generate.isPending}
            onClick={() => {
              setError("");
              setNotice("");
              generate.mutate();
            }}
          >
            {generate.isPending
              ? "產生中…"
              : d.latest
                ? "重新產生短評"
                : "產生短評"}
          </button>
        )}
      </div>

      {query.isPending ? (
        <p style={{ fontSize: 14 }}>財報短評載入中…（讀本站資料庫）</p>
      ) : !d ? (
        <p style={{ fontSize: 14 }}>
          財報短評暫時無法取得，請稍後重新整理。
          <button
            type="button"
            className="refresh-btn"
            style={{ marginLeft: 8 }}
            onClick={() => void query.refetch()}
          >
            重新載入
          </button>
        </p>
      ) : (
        <>
          <p className="sub" style={{ marginTop: 6 }}>
            季報公布後，依最新一季數字（單季毛利率、單季 EPS、月營收與年增率，與上季及去年同期比較）寫
            300 字以內短評；數字與基本面三圖同一份資料，附日期與來源，查不到明說查不到。不寫買賣建議、買點、目標價，不預測股價。
          </p>

          {d.promptText && (
            <p
              role="status"
              style={{
                background: "var(--soft)",
                borderRadius: 8,
                padding: "10px 12px",
                fontSize: 14,
                lineHeight: 1.6,
                margin: "8px 0",
              }}
            >
              {d.promptText}
              {d.canGenerate ? "按「產生短評」才會產生，不會自動產生。" : ""}
            </p>
          )}

          {generate.isPending && (
            <p style={{ fontSize: 14 }} role="status">
              整理最新一季數字並產生短評中…（取數與 AI 整理需要一點時間）
            </p>
          )}
          {error && (
            <p style={{ color: "var(--up)", fontSize: 13.5 }} role="alert">
              {error}
            </p>
          )}
          {notice && (
            <p style={{ fontSize: 13.5, lineHeight: 1.6 }} role="status">
              {notice}
            </p>
          )}
          {showThesisPrompt && (
            <p
              style={{
                background: "var(--soft)",
                borderRadius: 8,
                padding: "10px 12px",
                fontSize: 14,
                lineHeight: 1.6,
                margin: "8px 0",
              }}
              role="status"
            >
              短評已產生。請去看下方論點卡的評分卡（原始預期／目前狀態／趨勢）是否需要更新。
              <button
                type="button"
                className="refresh-btn"
                style={{ marginLeft: 8 }}
                onClick={() => {
                  document
                    .getElementById(`thesis-card-${symbol}`)
                    ?.scrollIntoView({ behavior: "smooth", block: "start" });
                }}
              >
                前往論點卡
              </button>
            </p>
          )}

          {d.latest ? (
            <CommentaryBody c={d.latest} />
          ) : (
            <p style={{ fontSize: 14, lineHeight: 1.65 }}>
              {d.canGenerate
                ? `尚無短評。最新一季 ${d.latestLabel} 數字已進本站資料庫，按「產生短評」依這一季數字寫一則。`
                : "尚無短評，且最新一季財報數字查不到（本站資料庫尚無此檔財報），有數字進庫後才能產生。"}
            </p>
          )}

          {history.length > 0 && (
            <details style={{ marginTop: 10 }}>
              <summary
                style={{ fontSize: 13, color: "var(--dim)", cursor: "pointer" }}
              >
                歷史短評（{history.length} 則）
              </summary>
              <div style={{ marginTop: 6 }}>
                {history.map((c) => (
                  <div
                    key={c.id}
                    style={{
                      borderTop: "1px solid var(--border)",
                      paddingTop: 8,
                      marginTop: 8,
                    }}
                  >
                    <CommentaryBody c={c} />
                  </div>
                ))}
              </div>
            </details>
          )}
        </>
      )}
    </section>
  );
}
