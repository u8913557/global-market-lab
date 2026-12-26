// 問一問 — natural-language Q&A card on the Today page (added
// 2026-12-12). One input + submit, suggested-question chips, and the
// session's Q&A history below (kept in page state only — reopening
// the page starts fresh; follow-ups send the earlier turns so
// 「那帳號二呢」 resolves server-side). Answers come from the
// askQuestion action, which gathers facts through the same loaders
// as the holdings / dividend / consensus / focus / calendar pages
// and rewrites them in plain Traditional Chinese. Answer layout
// (2026-12-23): conclusion first, details itemised, data date +
// sources once in the footer; the general 八法共識 answer renders
// the server's structured block (verdict + vote summary card,
// per-method list, excluded/weekly aside) instead of prose. The
// exact fact lines stay under 「依據與來源」 for reconciliation.
// No buy/sell advice, no price prediction — the server enforces both.

import { useRef, useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { actionFields } from "./action-fields";
import { api, type ApiResponse } from "./api";
import type { Actions } from "../../server/src/actions";
import { InfoTip } from "./shared";

const FIELDS = actionFields<typeof Actions>();

type AskResult = ApiResponse<typeof api, "askQuestion">;
type AskTurn = { question: string; result: AskResult };

type ConsensusBlock = NonNullable<AskResult["consensus"]>;

const DIR_TEXT: Record<string, string> = {
  up: "偏漲",
  down: "偏跌",
  flat: "持平",
};
const DIR_CLASS: Record<string, string> = {
  up: "up",
  down: "down",
  flat: "flat",
};

// 與 shared fmtSignedPct 同名異義已改名：零不帶正號（shared 版零為 +0.00%）。
function fmtSignedPctZeroUnsigned(v: number): string {
  return `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(2)}%`;
}

// 八法共識 structured answer: verdict + vote/consensus summary card,
// per-method direction list, excluded methods + weekly aside.
function ConsensusAnswer({ block }: { block: ConsensusBlock }) {
  const dir = block.direction;
  const counts = { up: 0, down: 0, flat: 0, none: 0 };
  for (const v of block.votes) {
    if (v.direction) counts[v.direction] += 1;
    else counts.none += 1;
  }
  const segments = (
    [
      ["up", counts.up],
      ["flat", counts.flat],
      ["down", counts.down],
      ["none", counts.none],
    ] as const
  ).filter(([, n]) => n > 0);
  return (
    <div className="ask-cons">
      <div className="ask-cons-head">
        <div className="ask-cons-verdict-wrap">
          <p className="ask-cons-kicker">
            結論 · 目標日 {block.date} · {block.kindLabel}
          </p>
          <p className="ask-cons-verdict">
            {block.tied || !dir ? (
              <>八法共識票數並列，沒有共識方向</>
            ) : (
              <>
                八法共識
                <strong className={DIR_CLASS[dir]}>{DIR_TEXT[dir]}</strong>
              </>
            )}
          </p>
          <p className="ask-cons-note">
            {block.voterCount} 種日頻方法投票，不是盤中即時判斷。
          </p>
        </div>
        <dl className="ask-cons-stats">
          <div>
            <dt>共識票數</dt>
            <dd>
              {block.consensusCount}/{block.voterCount} 票
            </dd>
          </div>
          <div>
            <dt>共識度</dt>
            <dd>{block.consensusPct.toFixed(1)}%</dd>
          </div>
          <div>
            <dt>漲／平／跌</dt>
            <dd>
              {counts.up}／{counts.flat}／{counts.down}
            </dd>
          </div>
        </dl>
      </div>
      <div
        className="ask-cons-bar"
        role="img"
        aria-label={`投票分佈：偏漲 ${counts.up} 票、持平 ${counts.flat} 票、偏跌 ${counts.down} 票${counts.none > 0 ? `、未鎖定 ${counts.none} 票` : ""}`}
      >
        {segments.map(([key, n]) => (
          <span
            key={key}
            className={`ask-cons-seg ${key}`}
            style={{ flexGrow: n }}
          />
        ))}
      </div>

      <h3 className="ask-cons-h">各法方向</h3>
      <ul className="ask-cons-votes">
        {block.votes.map((v) => (
          <li key={v.label} className="ask-cons-vote">
            <span className="ask-cons-vote-label">{v.label}</span>
            <span
              className={`ask-dir-pill ${v.direction ? DIR_CLASS[v.direction] : "flat"}`}
            >
              {v.direction ? DIR_TEXT[v.direction] : "未鎖定"}
            </span>
            <span className="ask-cons-vote-prob">
              {v.probability != null
                ? `上漲機率 ${v.probability.toFixed(1)}%`
                : "—"}
            </span>
          </li>
        ))}
      </ul>

      <div className="ask-cons-aside">
        <h3 className="ask-cons-h">未納入日共識</h3>
        <ul>
          <li>
            <b>方法2・口訣</b>
            盤中情境文字，沒有單一盤前鎖定方向，不納入投票。
          </li>
          <li>
            <b>方法6・週期望值</b>
            週頻，另列不併入。
            {block.weekly && (
              <>
                本週預測（目標週至 {block.weekly.targetWeekEnd}）：
                {block.weekly.rows
                  .map(
                    (r) =>
                      `近 ${r.windowDays} 日窗口${DIR_TEXT[r.direction] ?? r.direction}（期望週漲幅 ${fmtSignedPctZeroUnsigned(r.expectedPct)}）`,
                  )
                  .join("；")}
                。
              </>
            )}
          </li>
        </ul>
      </div>

      {block.gradedNote && <p className="ask-cons-foot-note">{block.gradedNote}</p>}
      {block.historyNote && (
        <p className="ask-cons-foot-note">{block.historyNote}</p>
      )}
    </div>
  );
}

// Generic answer body: conclusion first (lead), detail lines as a
// list, the rest short paragraphs. Handles the AI format (conclusion
// line + 「・」 items, with or without blank lines between) and the
// deterministic draft (one fact per line). A trailing 資料日期/來源
// paragraph is dropped — the footer shows it once.
function AnswerBody({ answer }: { answer: string }) {
  const paras = answer
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  const last = paras[paras.length - 1];
  if (
    paras.length > 1 &&
    last &&
    last.startsWith("資料日期") &&
    last.includes("來源")
  ) {
    paras.pop();
  }
  type Seg = { kind: "lead" | "para" | "list"; lines: string[] };
  const segs: Seg[] = [];
  const push = (kind: Seg["kind"], line: string) => {
    const prev = segs[segs.length - 1];
    if (prev && prev.kind === kind) prev.lines.push(line);
    else segs.push({ kind, lines: [line] });
  };
  paras.forEach((para, pi) => {
    const lines = para.split("\n").map((l) => l.trim()).filter(Boolean);
    lines.forEach((line, li) => {
      const bullet = /^[・\-•]/.test(line);
      if (bullet) {
        push("list", line.replace(/^[・\-•]\s*/, ""));
      } else if (pi === 0 && li === 0) {
        push("lead", line);
      } else if (paras.length === 1 && lines.length > 2) {
        // Deterministic draft: one fact per line after the lead.
        push("list", line);
      } else {
        push("para", line);
      }
    });
  });
  return (
    <div className="ask-body">
      {segs.map((seg, i) =>
        seg.kind === "list" ? (
          <ul key={i} className="ask-list">
            {seg.lines.map((line, j) => (
              <li key={j}>{line}</li>
            ))}
          </ul>
        ) : (
          <p key={i} className={seg.kind === "lead" ? "ask-lead" : "ask-answer"}>
            {seg.lines.map((line, k) => (
              <span key={k}>
                {k > 0 && <br />}
                {line}
              </span>
            ))}
          </p>
        ),
      )}
    </div>
  );
}

const SUGGESTIONS = [
  "我的 0050 現在賺多少？",
  "00919 今年配了多少息？",
  "今天八法共識是什麼？",
  "2330 支撐壓力在哪？",
  "這個月有哪些除息？",
  "方法 4 最近命中率多少？",
] as const;

export function AskCard() {
  // Collapsed to one line by default so the Today page's first
  // screen shows market figures, not the Q&A form; expanding keeps
  // the session history, collapsing never clears it.
  const [open, setOpen] = useState(false);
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
      setInputError("請先輸入問題，再送出。");
      return;
    }
    setOpen(true);
    if (ask.isPending) return;
    setInputError(null);
    ask.mutate(question);
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    submit(input);
  };

  if (!open) {
    return (
      <section className="card ask-card ask-card-collapsed" aria-label="問一問">
        <button
          type="button"
          className="ask-open"
          aria-expanded={false}
          aria-label="問一問：查持股、股息、共識、支撐壓力與行事曆，展開提問"
          onClick={() => setOpen(true)}
        >
          <span className="ask-open-title">問一問</span>
          <span className="ask-open-hint">
            查持股、股息、共識與行事曆
            {turns.length > 0 ? `・本次已問 ${turns.length} 題` : ""}
          </span>
          <span className="ask-open-go" aria-hidden="true">
            展開 ›
          </span>
        </button>
      </section>
    );
  }

  return (
    <section className="card ask-card" aria-label="問一問">
      <div className="ask-head">
        <h2>
          問一問
          <InfoTip text="用中文問持股損益與市值、個股股價／支撐壓力／燈號／基本面、大盤走勢、股息入帳、八法共識與命中率、行事曆除息與法說會。回答的數字全部來自這個 Space 既有的資料（持股總覽、股息入帳紀錄、成績頁鎖定紀錄、觀察名單深入區、行事曆等），附資料日期與來源，展開「依據與來源」可逐項對帳；查不到的資料會明說查不到，不會猜。不給個人化買賣建議或買點，不預測個股未來股價；八法方向只轉述已鎖定的結果。問答紀錄只保留在本次開啟的頁面，重新開啟會清空。" />
        </h2>
        <button
          type="button"
          className="ask-collapse"
          aria-expanded={true}
          onClick={() => setOpen(false)}
        >
          收合
        </button>
      </div>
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
            placeholder="輸入你的問題…"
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
                  {!turn.result.aiOk &&
                    !turn.result.consensus &&
                    turn.result.category !== "unsupported" && (
                      <span>AI 整理暫時無法使用，以下為資料原文整理</span>
                    )}
                </p>
                {turn.result.consensus ? (
                  <ConsensusAnswer block={turn.result.consensus} />
                ) : (
                  <AnswerBody answer={turn.result.answer} />
                )}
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
                {(turn.result.dataDate || turn.result.sources.length > 0) && (
                  <p className="ask-foot">
                    {turn.result.dataDate && (
                      <span>資料日期 {turn.result.dataDate}</span>
                    )}
                    {turn.result.sources.length > 0 && (
                      <span>
                        來源：
                        {turn.result.sources.map((src) => src.label).join("、")}
                      </span>
                    )}
                  </p>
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
