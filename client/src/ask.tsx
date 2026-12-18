// 問一問 — natural-language Q&A card on the Today page (added
// 2026-12-12). One input + submit, suggested-question chips, and the
// session's Q&A history below (kept in page state only — reopening
// the page starts fresh; follow-ups send the earlier turns so
// 「那帳號二呢」 resolves server-side). Answers come from the
// askQuestion action, which gathers facts through the same loaders
// as the holdings / dividend / consensus / focus / calendar pages
// and rewrites them in plain Traditional Chinese; each answer shows
// its category, data date and sources, with the exact fact lines
// under 「依據與來源」 for reconciliation. No buy/sell advice, no
// price prediction — the server enforces both.

import { useRef, useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { FIELDS } from "./fields.generated";
import { api, type ApiResponse } from "./api";
import { InfoTip } from "./shared";


type AskResult = ApiResponse<typeof api, "askQuestion">;
type AskTurn = { question: string; result: AskResult };

const SUGGESTIONS = [
  "我的 0050 現在賺多少？",
  "00919 今年配了多少息？",
  "今天八法共識是什麼？",
  "2330 支撐壓力在哪？",
  "這個月有哪些除息？",
  "方法 4 最近命中率多少？",
] as const;

export function AskCard() {
  const [input, setInput] = useState("");
  const [inputError, setInputError] = useState<string | null>(null);
  const [turns, setTurns] = useState<AskTurn[]>([]);
  const latestRef = useRef<HTMLDivElement | null>(null);

  const ask = useMutation({
    mutationFn: (question: string) =>
      api.askQuestion({
        question,
        history: turns.slice(-6).map((t) => ({
          question: t.question,
          answer: t.result.answer,
        })),
      }),
    onSuccess: (result, question) => {
      setTurns((prev) => [...prev, { question, result }]);
      setInput("");
      setInputError(null);
      // Bring the fresh answer into view once it renders.
      requestAnimationFrame(() => {
        latestRef.current?.scrollIntoView({
          behavior: "smooth",
          block: "nearest",
        });
      });
    },
    onError: (error) => {
      setInputError(
        error instanceof Error
          ? `回答失敗：${error.message}。問題還在輸入框裡，可以再送出一次。`
          : "回答失敗，請再送出一次。",
      );
    },
  });

  const submit = (raw: string) => {
    const question = raw.trim();
    if (!question) {
      setInputError("請先輸入問題，例如「我的 0050 現在賺多少？」");
      return;
    }
    if (ask.isPending) return;
    setInputError(null);
    ask.mutate(question);
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    submit(input);
  };

  return (
    <section className="card ask-card" aria-label="問一問">
      <h2>
        問一問
        <InfoTip text="用中文問持股損益與市值、個股股價／支撐壓力／燈號／基本面、大盤走勢、股息入帳、八法共識與命中率、行事曆除息與法說會。回答的數字全部來自這個 Space 既有的資料（持股總覽、股息入帳紀錄、成績頁鎖定紀錄、觀察名單深入區、行事曆等），附資料日期與來源，展開「依據與來源」可逐項對帳；查不到的資料會明說查不到，不會猜。不給個人化買賣建議或買點，不預測個股未來股價；八法方向只轉述已鎖定的結果。問答紀錄只保留在本次開啟的頁面，重新開啟會清空。" />
      </h2>
      <p className="sub">
        查持股、股息、共識、支撐壓力與行事曆——數字附日期與來源，查不到就明說。
      </p>
      <form className="ask-form" onSubmit={onSubmit}>
        <label className="ask-input-wrap">
          <span className="ask-input-label">你的問題</span>
          <input
            {...FIELDS.askQuestion.question}
            className="ask-input"
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="例如：我的 0050 現在賺多少？"
            aria-label="你的問題"
            autoComplete="off"
            disabled={ask.isPending}
          />
        </label>
        <button
          type="submit"
          className="ask-submit"
          disabled={ask.isPending}
        >
          {ask.isPending ? "查詢中…" : "送出"}
        </button>
      </form>
      {inputError && (
        <p className="ask-error" role="alert">
          {inputError}
        </p>
      )}
      <div className="ask-chips" role="group" aria-label="建議問題">
        {SUGGESTIONS.map((s) => (
          <button
            key={s}
            type="button"
            className="ask-chip"
            disabled={ask.isPending}
            onClick={() => submit(s)}
          >
            {s}
          </button>
        ))}
      </div>

      {turns.length > 0 && (
        <div className="ask-history" aria-label="本次問答紀錄">
          {turns.map((turn, i) => (
            <div
              key={i}
              className="ask-turn"
              ref={i === turns.length - 1 ? latestRef : undefined}
            >
              <p className="ask-q">
                <span className="ask-q-label">問</span>
                {turn.question}
              </p>
              <div className="ask-a">
                <p className="ask-meta">
                  <span className="ask-cat">{turn.result.categoryLabel}</span>
                  {turn.result.dataDate && (
                    <span>資料日期 {turn.result.dataDate}</span>
                  )}
                  {turn.result.sources.length > 0 && (
                    <span>
                      來源：
                      {turn.result.sources.map((s) => s.label).join("、")}
                    </span>
                  )}
                  {!turn.result.aiOk &&
                    turn.result.category !== "unsupported" && (
                      <span>AI 整理暫時無法使用，以下為資料原文整理</span>
                    )}
                </p>
                {turn.result.answer.split(/\n{2,}/).map((para, j) => (
                  <p key={j} className="ask-answer">
                    {para.split("\n").map((line, k) => (
                      <span key={k}>
                        {k > 0 && <br />}
                        {line}
                      </span>
                    ))}
                  </p>
                ))}
                {turn.result.facts.length > 0 && (
                  <details className="ask-facts">
                    <summary>依據與來源（逐項對帳）</summary>
                    <ul>
                      {turn.result.facts.map((fact, j) => (
                        <li key={j}>{fact}</li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            </div>
          ))}
          <button
            type="button"
            className="refresh-btn ask-clear"
            onClick={() => setTurns([])}
            disabled={ask.isPending}
          >
            清除本次問答紀錄
          </button>
        </div>
      )}
      {ask.isPending && (
        <p className="ask-pending" role="status">
          查詢資料並整理回答中…（取數與 AI 整理需要一點時間）
        </p>
      )}
    </section>
  );
}
