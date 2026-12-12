// 問一問 — natural-language Q&A card on the Today page (added
// 2026-12-12; shell in c62, full content in c79, item 19). Same frame
// as the Space version — input, six suggested-question chips and the
// Q&A history area — but the submit is disabled until the askQuestion
// action lands: no fake answers, no buy/sell advice, no price
// prediction.

import { useState, type FormEvent } from "react";
import { InfoTip } from "./shared";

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

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
  };

  return (
    <section className="card ask-card" aria-label="問一問">
      <h2>
        問一問
        <InfoTip text="用中文問持股損益與市值、個股股價／支撐壓力／燈號／基本面、大盤走勢、股息入帳、八法共識與命中率、行事曆除息與法說會。回答的數字全部來自本系統既有的資料（持股總覽、股息入帳紀錄、成績頁鎖定紀錄、觀察名單深入區、行事曆等），附資料日期與來源，展開「依據與來源」可逐項對帳；查不到的資料會明說查不到，不會猜。不給個人化買賣建議或買點，不預測個股未來股價；八法方向只轉述已鎖定的結果。問答紀錄只保留在本次開啟的頁面，重新開啟會清空。" />
      </h2>
      <p className="sub">
        查持股、股息、共識、支撐壓力與行事曆——數字附日期與來源，查不到就明說。
      </p>
      <form className="ask-form" onSubmit={onSubmit}>
        <label className="ask-input-wrap">
          <span className="ask-input-label">你的問題</span>
          <input
            className="ask-input"
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="例如：我的 0050 現在賺多少？"
            aria-label="你的問題"
            autoComplete="off"
            disabled
          />
        </label>
        <button
          type="submit"
          className="ask-submit"
          disabled
          title="問答功能將在第 19 項上線"
        >
          送出
        </button>
      </form>
      <p className="ask-pending" role="status">
        問答功能準備中——將在第 19 項上線後回答。
      </p>
      <div className="ask-chips" role="group" aria-label="建議問題">
        {SUGGESTIONS.map((s) => (
          <button
            key={s}
            type="button"
            className="ask-chip"
            onClick={() => setInput(s)}
          >
            {s}
          </button>
        ))}
      </div>
    </section>
  );
}
