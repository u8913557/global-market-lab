// shared/prediction — P3 自 shared.tsx 拆出（原檔改為 barrel，
// import 路徑不變）；本檔內容為原檔逐字搬移，行為不變。
import { useLayoutEffect, useRef, useState } from "react";
import { DIRECTION_DOWN_THRESHOLD, DIRECTION_UP_THRESHOLD } from "../../../server/src/shared/constants";
import { dirLabel } from "./format";

/** Shared up-probability bar with the 45% / 55% call thresholds. */
export function ProbBar({
  probability,
  direction,
}: {
  probability: number;
  direction: string;
}) {
  return (
    <>
      <div
        className="prob-bar"
        role="img"
        aria-label={`上漲機率 ${probability.toFixed(1)}%，${DIRECTION_DOWN_THRESHOLD}% 以下偏跌、${DIRECTION_UP_THRESHOLD}% 以上偏漲`}
      >
        <div
          className={`prob-fill ${direction === "up" ? "up" : direction === "down" ? "down" : ""}`}
          style={{
            width: `${Math.min(100, Math.max(0, probability))}%`,
          }}
        />
        <div
          className="prob-mark"
          style={{ left: `${DIRECTION_DOWN_THRESHOLD}%` }}
        />
        <div
          className="prob-mark"
          style={{ left: `${DIRECTION_UP_THRESHOLD}%` }}
        />
      </div>
      <div className="prob-scale">
        <span>0%</span>
        <span>{DIRECTION_DOWN_THRESHOLD}% 偏跌門檻</span>
        <span>{DIRECTION_UP_THRESHOLD}% 偏漲門檻</span>
        <span>100%</span>
      </div>
    </>
  );
}

/** 八法預測的共用呈現（P3 收斂）：方向標籤＋上漲機率＋ProbBar
 *  原本在今日 hero、成績頁各法最新預測、深入區個股模型、
 *  日報今日預測表四處各寫一份。四種 variant 對應四處原有
 *  版式（class／style／文字逐字不變），判讀與數字不在此計算，
 *  只呈現傳入的 direction／probability；probability 為 null
 *  時顯示 — 且不畫 ProbBar（cell 版顯示灰色 —）。共識票數
 *  chips（短標籤）與週期望值（期望週漲幅）版式不同，不在此列。 */
export function MethodCallHead({
  direction,
  probability,
  variant = "pred-dir",
  style,
}: {
  direction: string;
  probability: number | null | undefined;
  variant?: "pred-dir" | "hero" | "cell";
  style?: React.CSSProperties;
}) {
  const dirCls =
    direction === "up" ? "up" : direction === "down" ? "down" : "";
  const probText =
    probability != null ? `${probability.toFixed(1)}%` : "—";
  if (variant === "cell") {
    return probability != null ? (
      <span
        className={`num ${dirCls || "flat"}`}
        style={{ fontWeight: 900 }}
      >
        {dirLabel(direction)}・{probText}
      </span>
    ) : (
      <span style={{ color: "var(--dim)" }}>—</span>
    );
  }
  if (variant === "hero") {
    return (
      <>
        <div className="big" style={{ margin: "2px 0 4px" }}>
          <span className={dirCls}>{dirLabel(direction)}</span>
          ・上漲機率 {probText}
        </div>
        {probability != null && (
          <ProbBar probability={probability} direction={direction} />
        )}
      </>
    );
  }
  return (
    <>
      <div className={`pred-dir ${dirCls}`} style={style}>
        {dirLabel(direction)}・上漲機率 {probText}
      </div>
      {probability != null && (
        <ProbBar probability={probability} direction={direction} />
      )}
    </>
  );
}

export function OutcomeTag({ outcome }: { outcome: string }) {
  if (outcome === "right")
    return <span className="tag ok">方向對</span>;
  if (outcome === "wrong") return <span className="tag bad">方向錯</span>;
  return <span className="tag mid">未明確判定</span>;
}

/** ⓘ tooltip carrying a card's source / methodology note, so cards no
 *  longer repeat a .sub source paragraph under every heading. The
 *  bubble is clamped inside the viewport on open: headings sit near
 *  the left edge on phones, where a right-aligned 320px bubble would
 *  otherwise spill off-screen. */
export function InfoTip({ text, label }: { text: string; label?: string }) {
  const [open, setOpen] = useState(false);
  const [offset, setOffset] = useState(0);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const tipRef = useRef<HTMLSpanElement | null>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const btn = buttonRef.current;
      const tip = tipRef.current;
      if (!btn || !tip) return;
      const btnRect = btn.getBoundingClientRect();
      const width = tip.offsetWidth;
      const margin = 12;
      const desired = Math.min(
        Math.max(btnRect.right - width, margin),
        Math.max(margin, window.innerWidth - width - margin),
      );
      setOffset(desired - btnRect.left);
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open, text]);
  return (
    <span className="info-tip">
      <button
        type="button"
        ref={buttonRef}
        aria-label={label ?? "資料來源與說明"}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        onBlur={() => window.setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === "Escape") setOpen(false);
        }}
      >
        i
      </button>
      {open && (
        <span
          className="tip-body"
          role="note"
          ref={tipRef}
          style={{ left: offset }}
        >
          {text}
        </span>
      )}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Technical-indicator votes — ONE rendering shared by 成績 方法3
// (the TAIEX eight-vote table) and the 深入區 (per-stock five-vote
// table). Same rows, same signal wording everywhere.
// ---------------------------------------------------------------------------

export type VoteRow = {
  name: string;
  value: string;
  signal: "up" | "down" | "flat";
};

export function VotesTable({ votes }: { votes: VoteRow[] }) {
  return (
    <table className="mini">
      <thead>
        <tr>
          <th>指標</th>
          <th>數值</th>
          <th>訊號</th>
        </tr>
      </thead>
      <tbody>
        {votes.map((v) => (
          <tr key={v.name}>
            <td>{v.name}</td>
            <td className="num">{v.value}</td>
            <td
              className={
                v.signal === "up" ? "up" : v.signal === "down" ? "down" : ""
              }
              style={{ fontWeight: 700 }}
            >
              {v.signal === "up" ? "偏漲" : v.signal === "down" ? "偏跌" : "中性"}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
