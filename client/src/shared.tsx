import { ACCOUNT_1_LABEL } from "./account-labels";
import {
Fragment,
useCallback,
useEffect,
useLayoutEffect,
useRef,
useState,
type ReactNode,
type RefObject,
} from "react";
import {
keepPreviousData,
useMutation,
useQuery,
useQueryClient,
} from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";

export function fmtInt(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}

export function fmtSigned(n: number): string {
  return (n > 0 ? "+" : n < 0 ? "−" : "") + fmtInt(Math.abs(n));
}

export function fmtPct(v: number | null | undefined, digits = 2): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toFixed(digits) + "%";
}

/** Signed percent that always carries a sign — zero renders "+0.00%",
 *  unlike fmtPct. Mirrors the server-side fmtSignedPct in actions.ts. */
export function fmtSignedPct(n: number, digits = 2): string {
  return (n >= 0 ? "+" : "−") + Math.abs(n).toFixed(digits) + "%";
}

/** Percentage-point difference: "+1.2 pp" / "−1.2 pp", zero unsigned
 *  (same zero convention as fmtPct). */
export function fmtPp(n: number, digits = 1): string {
  return (n > 0 ? "+" : n < 0 ? "−" : "") + Math.abs(n).toFixed(digits) + " pp";
}

export function fmtPrice(n: number): string {
  return n.toLocaleString("en-US", {
    minimumFractionDigits: n % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  });
}

export interface FmtYiOptions {
  /** Fraction digits when no tier matches (defaults 0 / 2). */
  minDigits?: number;
  maxDigits?: number;
  /** Prefix "+" / "−" (U+2212) and format the magnitude; zero stays
   *  unsigned. Without it a negative keeps Intl's ASCII hyphen. */
  signed?: boolean;
  /** Unit suffix, spacing included exactly as written. */
  unit?: "" | "億" | " 億" | " 億元";
  /** Thousands separators (default true). False with fixed digits
   *  formats through toFixed, so no separators ever appear. */
  grouping?: boolean;
  /** Magnitude tiers: the first tier whose atLeast |v| reaches wins
   *  (checked largest-first regardless of the order given); below
   *  every tier, minDigits/maxDigits apply. A tier's grouping
   *  overrides the top-level one — the tiered legacy form grouped
   *  only its top tier and used toFixed below it, and the two
   *  round differently at boundaries like 9.95 (toFixed rounds the
   *  exact binary value, Intl the shortest decimal form). */
  tiers?: ReadonlyArray<{
    atLeast: number;
    minDigits: number;
    maxDigits: number;
    grouping?: boolean;
  }>;
}

/** NT$ 億 amount, one implementation for what used to be six
 *  per-page fmtYi copies whose decimals, sign, unit spacing and
 *  grouping all differed (refactor item 14). The named wrappers
 *  below pin each surface's exact legacy behaviour — callers pick
 *  by wrapper, not by re-deriving options — and this generic form
 *  stays for a genuinely new combination. null renders "—";
 *  surfaces that never pass null keep their own null handling. */
export function fmtYi(v: number | null, opts: FmtYiOptions = {}): string {
  if (v == null) return "—";
  const tier = opts.tiers
    ? [...opts.tiers]
        .sort((a, b) => b.atLeast - a.atLeast)
        .find((t) => Math.abs(v) >= t.atLeast)
    : undefined;
  const minDigits = tier?.minDigits ?? opts.minDigits ?? 0;
  const maxDigits = tier?.maxDigits ?? opts.maxDigits ?? 2;
  const grouping = tier?.grouping ?? opts.grouping;
  const magnitude = opts.signed ? Math.abs(v) : v;
  const body =
    grouping === false && minDigits === maxDigits
      ? magnitude.toFixed(minDigits)
      : magnitude.toLocaleString("en-US", {
          minimumFractionDigits: minDigits,
          maximumFractionDigits: maxDigits,
          ...(grouping === false ? { useGrouping: false } : {}),
        });
  const sign = opts.signed ? (v > 0 ? "+" : v < 0 ? "−" : "") : "";
  return sign + body + (opts.unit ?? "");
}

/** 法人買超金額 board: signed, always 2 decimals, no thousands
 *  separators, no unit (the caller appends " 億"). */
export function fmtYiSigned2(v: number | null): string {
  return fmtYi(v, {
    signed: true,
    minDigits: 2,
    maxDigits: 2,
    grouping: false,
  });
}

/** 板塊資金流向： signed, always 1 decimal, grouped, no unit (the
 *  caller appends "億元" / "（億元）"). */
export function fmtYiSigned1(v: number | null): string {
  return fmtYi(v, { signed: true, minDigits: 1, maxDigits: 1 });
}

/** 同業比較營收／市值： unsigned, 0–2 decimals (0 once |v| reaches
 *  10000), grouped, " 億" included. */
export function fmtYiMax2(v: number | null): string {
  return fmtYi(v, {
    minDigits: 0,
    maxDigits: 2,
    unit: " 億",
    tiers: [{ atLeast: 10000, minDigits: 0, maxDigits: 0 }],
  });
}

/** 財報前瞻月營收： unsigned, always 2 decimals, grouped,
 *  " 億元" included. */
export function fmtYiFixed2Yuan(v: number | null): string {
  return fmtYi(v, { minDigits: 2, maxDigits: 2, unit: " 億元" });
}

/** 基本面三圖月營收： unsigned, three magnitude tiers (≥100 → 0
 *  decimals grouped, ≥1 → 1, below → 2, the lower two through
 *  toFixed as before), "億" with no space included. */
export function fmtYiTiered(v: number | null): string {
  return fmtYi(v, {
    minDigits: 2,
    maxDigits: 2,
    unit: "億",
    grouping: false,
    tiers: [
      { atLeast: 100, minDigits: 0, maxDigits: 0, grouping: true },
      { atLeast: 1, minDigits: 1, maxDigits: 1 },
    ],
  });
}

/** ETF 基金規模： unsigned, at most 1 decimal (not always 1),
 *  grouped, " 億" included. */
export function fmtYiMax1(v: number | null): string {
  return fmtYi(v, { minDigits: 0, maxDigits: 1, unit: " 億" });
}

/** ISO date "YYYY-MM-DD" → "MM/DD" for compact date labels. */
export function fmtMd(iso: string): string {
  return iso.slice(5).replace("-", "/");
}

/** True when `d` falls inside the TWSE continuous-session window
 *  in Asia/Taipei: Monday–Friday, 09:00–13:30. Exchange holidays
 *  are not modelled — a poll inside the window on a holiday just
 *  re-reads the last session's values, which is harmless. Drives
 *  the 持股／觀察名單 auto-refresh and its "盤中自動更新" label. */
export function isTwMarketOpen(d: Date): boolean {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Taipei",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const wd = get("weekday");
  if (wd === "Sat" || wd === "Sun") return false;
  const minutes = Number(get("hour")) * 60 + Number(get("minute"));
  return minutes >= 9 * 60 && minutes <= 13 * 60 + 30;
}

export function chgCls(v: number | null | undefined): string {
  if (v == null || v === 0) return "flat";
  return v > 0 ? "up" : "down";
}

export function arrow(v: number | null | undefined): string {
  if (v == null || v === 0) return "";
  return v > 0 ? "▲ " : "▼ ";
}

/** Direction label shared by every prediction surface: long (default)
 *  偏漲／偏跌／持平, short 漲／跌／盤整; an unknown direction renders
 *  "—" in both styles. */
export function dirLabel(
  direction: string,
  style: "long" | "short" = "long",
): string {
  if (style === "short") {
    return direction === "up"
      ? "漲"
      : direction === "down"
        ? "跌"
        : direction === "flat"
          ? "盤整"
          : "—";
  }
  return direction === "up"
    ? "偏漲"
    : direction === "down"
      ? "偏跌"
      : direction === "flat"
        ? "持平"
        : "—";
}

export function footnote(text: string) {
  return (
    <p className="sub" style={{ margin: "8px 0 0", fontSize: 11, lineHeight: 1.55 }}>
      {text}
    </p>
  );
}

/** Group-switch scroll alignment for pages that scroll on the
 *  window （持股／觀察名單／成績／模擬交易）: if the sticky group bar is
 *  already stuck to the top (the reader scrolled deep into the
 *  previous group), align the new group's top under the bar
 *  instead of leaving the viewport stranded mid-page; near the
 *  top, leave the scroll untouched so resident content above the
 *  bar stays in view. Returns the align callback only — callers
 *  keep their own setGroup / onSelectGroup / setVisited. */
export function useGroupScroll(
  barRef: RefObject<HTMLElement | null>,
): () => void {
  return () => {
    const bar = barRef.current;
    if (!bar) return;
    const stickyTop = Number.parseFloat(getComputedStyle(bar).top) || 0;
    const target =
      bar.getBoundingClientRect().top + window.scrollY - stickyTop;
    if (window.scrollY > target) window.scrollTo({ top: target });
  };
}

/** Group-switch scroll alignment for pages that scroll inside a
 *  container instead of the window （行事曆： the SDK root container).
 *  Deliberately separate from useGroupScroll: the sticky toolbar's
 *  own rect is useless once stuck (its top is pinned at
 *  stickyTop), so its natural position is derived from the title
 *  card above it (previousElementSibling, which never sticks),
 *  and the scroll runs on the nearest scrollable ancestor in its
 *  coordinates, with a +4px tolerance so a near-aligned list is
 *  left alone. That tolerance is calendar-only — do not fold it
 *  into the window variant. */
export function useScrollableGroupScroll(
  barRef: RefObject<HTMLElement | null>,
): () => void {
  return () => {
    const bar = barRef.current;
    if (!bar) return;
    const stickyTop = Number.parseFloat(getComputedStyle(bar).top) || 0;
    const prev = bar.previousElementSibling;
    if (!prev) return;
    let scroller: HTMLElement | null = bar.parentElement;
    while (scroller) {
      const oy = getComputedStyle(scroller).overflowY;
      if (
        (oy === "auto" || oy === "scroll") &&
        scroller.scrollHeight > scroller.clientHeight
      )
        break;
      scroller = scroller.parentElement;
    }
    if (!scroller) return;
    const target =
      prev.getBoundingClientRect().bottom -
      scroller.getBoundingClientRect().top +
      scroller.scrollTop -
      stickyTop;
    if (scroller.scrollTop > target + 4)
      scroller.scrollTo({ top: target });
  };
}

/** Edge state for a horizontally scrolling row: which ends still
 *  hide content. Drives the gradient + chevron hints shared by the
 *  group bars and other scrollable control rows (same treatment as
 *  the bottom nav, so a cut-off pill never reads as the last one). */
function useScrollEdges() {
  const scrollRef = useRef<HTMLElement | null>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const updateEdges = useCallback(() => {
    const c = scrollRef.current;
    if (!c) return;
    const next = {
      left: c.scrollLeft > 4,
      right: c.scrollLeft + c.clientWidth < c.scrollWidth - 4,
    };
    setEdges((prev) =>
      prev.left === next.left && prev.right === next.right ? prev : next,
    );
  }, []);
  useEffect(() => {
    updateEdges();
    window.addEventListener("resize", updateEdges);
    return () => window.removeEventListener("resize", updateEdges);
  }, [updateEdges]);
  const scrollByPage = (dir: 1 | -1) => {
    const c = scrollRef.current;
    if (!c) return;
    c.scrollBy({ left: dir * Math.max(180, c.clientWidth * 0.7), behavior: "smooth" });
  };
  return { scrollRef, edges, updateEdges, scrollByPage };
}

function ScrollEdgeHints({
  edges,
  label,
  onScrollByPage,
}: {
  edges: { left: boolean; right: boolean };
  label: string;
  onScrollByPage: (dir: 1 | -1) => void;
}) {
  return (
    <>
      {edges.left && (
        <button
          type="button"
          className="scroll-more left"
          aria-label={`顯示前面的${label}`}
          onClick={() => onScrollByPage(-1)}
        >
          <span aria-hidden="true">‹</span>
        </button>
      )}
      {edges.right && (
        <button
          type="button"
          className="scroll-more right"
          aria-label={`顯示更多${label}`}
          onClick={() => onScrollByPage(1)}
        >
          <span aria-hidden="true">›</span>
        </button>
      )}
    </>
  );
}

/** Gradient + chevron hints for a horizontally scrolling control
 *  row that is not a GroupBar （日報日期列、回測工具列、成績常駐控制列、
 *  AI研判／作戰室分類列）. The wrapper owns the scrolling; the child
 *  row keeps its own layout at its natural width. */
export function ScrollHint({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  const { scrollRef, edges, updateEdges, scrollByPage } = useScrollEdges();
  useEffect(updateEdges);
  return (
    <div className={`scroll-hint-shell${className ? ` ${className}` : ""}`}>
      <div
        className="scroll-hint-scroll"
        ref={(el) => {
          scrollRef.current = el;
        }}
        onScroll={updateEdges}
      >
        {children}
      </div>
      <ScrollEdgeHints edges={edges} label={label} onScrollByPage={scrollByPage} />
    </div>
  );
}

/** The group-switch button row shared by the grouped pages. Only
 *  the button row itself is shared: each page keeps its own
 *  toolbar wrapper, className (sticky offset / styling) and any
 *  resident controls beside the row. `barRef` is for pages whose
 *  sticky element is the row itself （持股／觀察名單）; pages whose
 *  toolbar wrapper sticks （成績／模擬交易／行事曆） ref the wrapper
 *  and leave it unset. When the row overflows (phones), gradient +
 *  chevron hints mark the end that still hides groups, and the
 *  selected group is scrolled into view. */
export function GroupBar<K extends string>({
  groups,
  value,
  onSelect,
  ariaLabel,
  className,
  barRef,
}: {
  groups: ReadonlyArray<{ key: K; label: string }>;
  value: string;
  onSelect: (key: K) => void;
  ariaLabel: string;
  className?: string;
  barRef?: RefObject<HTMLElement | null>;
}) {
  const { scrollRef, edges, updateEdges, scrollByPage } = useScrollEdges();
  useLayoutEffect(() => {
    const c = scrollRef.current;
    const active = c?.querySelector<HTMLElement>("[aria-pressed='true']");
    if (c && active) {
      const left = active.offsetLeft;
      const right = left + active.offsetWidth;
      if (left < c.scrollLeft + 4) c.scrollTo({ left: Math.max(0, left - 8) });
      else if (right > c.scrollLeft + c.clientWidth - 4)
        c.scrollTo({ left: right - c.clientWidth + 8 });
    }
    updateEdges();
  }, [value, groups, scrollRef, updateEdges]);
  return (
    <div
      className={`groupbar-shell${className ? ` ${className}` : ""}`}
      ref={(el) => {
        if (barRef) barRef.current = el;
      }}
    >
      <nav
        className="groupbar-scroll"
        aria-label={ariaLabel}
        ref={(el) => {
          scrollRef.current = el;
        }}
        onScroll={updateEdges}
      >
        {groups.map((g) => (
          <button
            key={g.key}
            type="button"
            className={value === g.key ? "on" : ""}
            aria-pressed={value === g.key}
            onClick={() => onSelect(g.key)}
          >
            {g.label}
          </button>
        ))}
      </nav>
      <ScrollEdgeHints
        edges={edges}
        label={ariaLabel}
        onScrollByPage={scrollByPage}
      />
    </div>
  );
}

export type ParamDef = {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  def: number;
  decimals: number;
};

/** One「標籤：舊值 → 新值」line per parameter whose value changed
 *  between `from` and `to` (missing keys fall back to the default).
 *  Shared by the 成績頁 method params panel and the 模擬交易 account
 *  params panel; each panel renders the lines its own way. */
export function paramDiffLines(
  defs: ParamDef[],
  from: Record<string, number>,
  to: Record<string, number>,
): string[] {
  return defs
    .filter((d) => (from[d.key] ?? d.def) !== (to[d.key] ?? d.def))
    .map(
      (d) =>
        `${d.label}：${(from[d.key] ?? d.def).toFixed(d.decimals)} → ${(to[d.key] ?? d.def).toFixed(d.decimals)}`,
    );
}

/** Text-style link button that routes to another page of the app —
 *  used wherever a removed/duplicated block is replaced by a pointer
 *  to its one authoritative home. */
export function PageLink({
  label,
  onClick,
}: {
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      style={{
        background: "none",
        border: "none",
        color: "var(--accent)",
        cursor: "pointer",
        fontSize: 13.5,
        padding: 0,
        minHeight: 44,
        fontFamily: "inherit",
        fontWeight: 700,
        textAlign: "left",
      }}
    >
      {label}
    </button>
  );
}

/** Expandable row (ported interaction from the old dashboard). */
export function XRow({
  head,
  children,
  defaultOpen = false,
  "aria-label": ariaLabel,
}: {
  head: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
  "aria-label"?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="xrow">
      <button
        className="xhead"
        type="button"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={() => setOpen((o) => !o)}
      >
        {head}
        <span className="chev">{open ? "▴" : "▾"}</span>
      </button>
      {open && <div className="xbody">{children}</div>}
    </div>
  );
}

export type Mover = {
  code: string;
  name: string;
  close: number;
  change: number;
  changePct: number;
};

/** Favorites, stored on this device only. */
export function useFavorites(): {
  favs: Set<string>;
  toggle: (code: string) => void;
} {
  const [favs, setFavs] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem("taigu-favorites");
      return new Set(raw ? (JSON.parse(raw) as string[]) : []);
    } catch {
      return new Set();
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem("taigu-favorites", JSON.stringify([...favs]));
    } catch {
      // storage unavailable; favorites just won't persist
    }
  }, [favs]);
  const toggle = (code: string) =>
    setFavs((prev) => {
      const next = new Set(prev);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });
  return { favs, toggle };
}

export function FavStar({
  code,
  favs,
  toggle,
}: {
  code: string;
  favs: Set<string>;
  toggle: (code: string) => void;
}) {
  const on = favs.has(code);
  return (
    <button
      type="button"
      aria-label={on ? `將 ${code} 移出最愛` : `將 ${code} 加入最愛`}
      aria-pressed={on}
      onClick={(e) => {
        e.stopPropagation();
        toggle(code);
      }}
      style={{
        background: "none",
        border: "none",
        cursor: "pointer",
        fontSize: 17,
        lineHeight: 1,
        color: on ? "#e8b13c" : "#b7c1cb",
        minHeight: 44,
        minWidth: 32,
        flex: "none",
      }}
    >
      {on ? "★" : "☆"}
    </button>
  );
}

/** One ranked mover row with expandable detail + favorite star. */
export function MoverRow({
  m,
  rank,
  mode,
  indexPct,
  favs,
  toggleFav,
}: {
  m: Mover;
  rank: number;
  mode: "up" | "down";
  indexPct?: number | null;
  favs: Set<string>;
  toggleFav: (code: string) => void;
}) {
  const rel = indexPct != null ? m.changePct - indexPct : null;
  return (
    <XRow
      head={
        <>
          <span className={`rank-no ${mode === "up" ? "hot" : "cold"}`}>
            {rank}
          </span>
          <span>
            <span className="stk-name">{m.name}</span>{" "}
            <span className="stk-code">{m.code}</span>
          </span>
          <span className="stk-right">
            <span className="p num">{fmtPrice(m.close)}</span>
            <br />
            <span className={`c num ${chgCls(m.changePct)}`}>
              {arrow(m.changePct)}
              {fmtPct(m.changePct)}
            </span>
          </span>
          <FavStar code={m.code} favs={favs} toggle={toggleFav} />
        </>
      }
    >
      <table className="mini">
        <tbody>
          <tr>
            <th>漲跌</th>
            <td className={`r num ${chgCls(m.change)}`}>
              {fmtSigned(m.change)}
            </td>
            <th>漲跌幅</th>
            <td className={`r num ${chgCls(m.changePct)}`}>
              {fmtPct(m.changePct)}
            </td>
          </tr>
          {rel != null && (
            <tr>
              <th>相對大盤</th>
              <td className={`r num ${chgCls(rel)}`} colSpan={3}>
                {fmtPct(rel)}（個股漲跌幅 − 加權指數漲跌幅）
              </td>
            </tr>
          )}
        </tbody>
      </table>
      <p className="sub" style={{ marginTop: 6 }}>
        資料為最近完成交易日的官方收盤行情（證交所／櫃買中心公開資料）。
      </p>
    </XRow>
  );
}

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
        aria-label={`上漲機率 ${probability.toFixed(1)}%，45% 以下偏跌、55% 以上偏漲`}
      >
        <div
          className={`prob-fill ${direction === "up" ? "up" : direction === "down" ? "down" : ""}`}
          style={{
            width: `${Math.min(100, Math.max(0, probability))}%`,
          }}
        />
        <div className="prob-mark" style={{ left: "45%" }} />
        <div className="prob-mark" style={{ left: "55%" }} />
      </div>
      <div className="prob-scale">
        <span>0%</span>
        <span>45% 偏跌門檻</span>
        <span>55% 偏漲門檻</span>
        <span>100%</span>
      </div>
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

// ---------------------------------------------------------------------------
// Holdings table — ONE skeleton shared by the real brokerage holdings
// (mode="real", navy band) and the mantra simulation portfolio
// (mode="sim", gold band). The two never share rows or totals; the
// mode only changes the header band, the badge and which cost column
// is shown, so the two portfolios cannot be mistaken for each other.
// ---------------------------------------------------------------------------

export type HoldingRow = {
  code: string;
  name: string;
  cat?: string;
  shares: number;
  avgCost: number;
  price: number | null;
  /** Optional small label under the price — e.g. the data time of
   *  a stale (previous-session) price, so it is never mistaken for
   *  a live quote. */
  priceNote?: string | null;
  chg?: number | null;
  mv: number | null;
  pnl: number | null;
  pnlPct: number | null;
};

// ---------------------------------------------------------------------------
// Per-stock weekly forecast — 方法6・週期望值 applied to a single
// stock (its own closes grouped into Friday-close weeks; the mean
// weekly change over the 60- / 120-session windows is next week's
// expected change, called under the ±0.3% flat band). Computed live
// server-side by getStockWeeklyExpectations; a window whose history
// covers fewer than 4 weekly changes arrives as nulls and renders
// 資料不足. Shared by the 觀察名單 table and the real-holdings
// tables; the same stock shows the same forecast in both broker
// accounts because only its price history feeds the calculation.
// ---------------------------------------------------------------------------

export type WeeklyWindowForecast = {
  windowDays: number;
  label: string;
  weeksUsed: number;
  expectedPct: number | null;
  direction: "up" | "down" | "flat" | null;
};

export type StockWeeklyForecast = {
  symbol: string;
  asOf: string | null;
  windows: WeeklyWindowForecast[];
};

export type UsLight =
  | "buy"
  | "watch"
  | "avoid"
  | "bottom_watch"
  | "insufficient";

export const US_LIGHT_LABEL: Record<UsLight, string> = {
  buy: "買進",
  watch: "觀望",
  avoid: "避開",
  bottom_watch: "抄底觀察",
  insufficient: "資料不足",
};

/** Tag classes for a signal light — the same mapping the 觀察名單
 *  page's SignalLightCell uses, so a light looks identical wherever
 *  it appears （排行 / 板塊）. */
export function usLightTagClass(light: string): string {
  if (light === "buy") return "tag good";
  if (light === "avoid") return "tag bad";
  if (light === "watch") return "tag mid";
  return "tag";
}

/** Compact read-only signal-light tag with its basis date （美東） —
 *  the 附加欄 form used by the 排行 and 板塊 pages; the expandable
 *  per-condition breakdown lives on the 觀察名單 page. The pill and
 *  the basis date sit on one line, matching the 觀察名單 page's
 *  SignalLightCell layout (user request 2026-12-11). */
export function UsLightTag({
  light,
  date,
}: {
  light: string;
  date?: string | null;
}) {
  return (
    <span
      style={{
        display: "inline-flex",
        flexDirection: "row",
        gap: 6,
        alignItems: "center",
      }}
    >
      <span className={usLightTagClass(light)}>
        {US_LIGHT_LABEL[light as UsLight] ?? light}
      </span>
      {date ? (
        <span
          style={{ fontSize: 10, color: "var(--dim)", whiteSpace: "nowrap" }}
        >
          基準日 {fmtMd(date)}（美東）
        </span>
      ) : null}
    </span>
  );
}

/** USD traded-value formatting for the US boards ($30.1B / $850.5M). */
export function fmtUsdValue(v: number | null | undefined): string {
  if (v == null) return "—";
  if (Math.abs(v) >= 1e9) return `$${(v / 1e9).toFixed(1)}B`;
  if (Math.abs(v) >= 1e6) return `$${(v / 1e6).toFixed(1)}M`;
  return `$${fmtInt(v)}`;
}

export function WeeklyForecastCell({
  entry,
  loading,
  small,
  inline,
}: {
  entry?: StockWeeklyForecast | null;
  loading?: boolean;
  /** Quieter type for the two window lines — used by the
   *  觀察名單 page only (user request 2026-12-11); every other
   *  page keeps the default size. */
  small?: boolean;
  /** Lay the two windows side by side on one line instead of
   *  stacking them — the phone holdings rows, where the forecast
   *  is a single labelled line under each stock. */
  inline?: boolean;
}) {
  const lineSize = small ? 11 : 12.5;
  if (!entry) {
    return (
      <span style={{ fontSize: lineSize, color: "var(--dim)" }}>
        {loading ? "計算中…" : "—"}
      </span>
    );
  }
  return (
    <div
      style={
        inline
          ? { display: "flex", flexWrap: "wrap", gap: "1px 14px" }
          : { display: "flex", flexDirection: "column", gap: 1 }
      }
    >
      {entry.windows.map((w) => {
        const short =
          w.windowDays === 60
            ? "3個月"
            : w.windowDays === 120
              ? "6個月"
              : `${w.windowDays}日`;
        if (w.expectedPct == null || w.direction == null) {
          return (
            <span
              key={w.windowDays}
              style={{ fontSize: lineSize, color: "var(--dim)", whiteSpace: "nowrap" }}
            >
              {short}・資料不足
            </span>
          );
        }
        const dirText = dirLabel(w.direction);
        const cls =
          w.direction === "up" ? "up" : w.direction === "down" ? "down" : "flat";
        return (
          <span
            key={w.windowDays}
            style={{ fontSize: lineSize, whiteSpace: "nowrap" }}
          >
            <span style={{ color: "var(--dim)" }}>{short}・</span>
            <span className={cls} style={{ fontWeight: 700 }}>
              {dirText}
            </span>{" "}
            <span className={`num ${cls}`}>{fmtPct(w.expectedPct)}</span>
          </span>
        );
      })}
    </div>
  );
}

export function HoldingsTable({
  mode,
  rows,
  priceLabel,
  footer,
  phoneFooter,
  onPick,
  weeklyBySymbol,
  weeklyLoading,
  weeklyDupCodes,
}: {
  mode: "real" | "sim";
  rows: HoldingRow[];
  priceLabel: string;
  footer?: ReactNode;
  /** Phone-width counterpart of the table footer (the totals
   *  row), rendered under the stacked per-stock rows. Callers
   *  that pass a table `footer` pass this too, so the totals
   *  stay visible when the table gives way to rows. */
  phoneFooter?: ReactNode;
  /** When given, each row's code/name becomes a button that opens
   *  that stock (the 持股 page routes it to the 觀察名單 深入區). */
  onPick?: (code: string) => void;
  /** When given, a 下週預測 column (per-stock 方法6・週期望值)
   *  is appended. Only the real-holdings tables pass this; the
   *  simulation tables render exactly as before without it. */
  weeklyBySymbol?: Map<string, StockWeeklyForecast>;
  weeklyLoading?: boolean;
  /** Codes whose full weekly forecast is already shown in an
   *  earlier table on the same page (the same code held in both
   *  broker accounts): their cell shows a one-line "same as
   *  above" note instead of repeating both forecast windows. */
  weeklyDupCodes?: Set<string>;
}) {
  const real = mode === "real";
  // Wide screens get the aligned table (its own horizontal scroll
  // wrapper + min-width, so headers like 未實現損益／下週預測 never
  // wrap character-by-character and the navy band stays one line
  // tall). At phone / narrow-tablet width the nine-column table
  // cannot fit without crushing, so each holding becomes a stacked
  // row instead (.hold-rows) — same pattern as the 觀察名單 cards.
  return (
    <>
    <div className="hold-scroll">
    <table
      className={`hold hold-table ${real ? "hold-real" : "hold-sim"}${
        weeklyBySymbol ? " hold-weekly" : ""
      }`}
    >
      <thead className={real ? "band-real" : "band-sim"}>
        <tr>
          <th>代號／名稱</th>
          {real && <th className="hide-m">類別</th>}
          <th className="r">{real ? "股數" : "成本"}</th>
          {real && <th className="r hide-m">平均成本</th>}
          <th className="r">{priceLabel}</th>
          {real && <th className="r">漲跌幅</th>}
          {!real && <th className="r hide-m">股數</th>}
          <th className={real ? "r" : "r hide-m"}>市值</th>
          <th className="r">未實現損益</th>
          {weeklyBySymbol && <th className="r">下週預測</th>}
        </tr>
      </thead>
      <tbody>
        {rows.map((h) => (
          <tr key={h.code}>
            <td>
              {onPick ? (
                <button
                  type="button"
                  className="stock-link"
                  aria-label={`${h.code} ${h.name}・在觀察名單深入區開啟`}
                  onClick={() => onPick(h.code)}
                >
                  <span className="num">{h.code}</span>　{h.name}
                </button>
              ) : (
                <>
                  <span className="num">{h.code}</span>　{h.name}
                </>
              )}
            </td>
            {real && <td className="hide-m">{h.cat ?? ""}</td>}
            <td className="r num">
              {real ? fmtInt(h.shares) : fmtPrice(h.avgCost)}
            </td>
            {real && (
              <td className="r num hide-m">{fmtPrice(h.avgCost)}</td>
            )}
            <td className="r num">
              {h.price != null ? fmtPrice(h.price) : "—"}
              {h.priceNote ? (
                <span
                  style={{ display: "block", fontSize: 11.5, fontWeight: 400 }}
                >
                  {h.priceNote}
                </span>
              ) : null}
            </td>
            {real && (
              <td className={`r num ${chgCls(h.chg)}`}>
                {arrow(h.chg)}
                {fmtPct(h.chg ?? null)}
              </td>
            )}
            {!real && <td className="r num hide-m">{fmtInt(h.shares)}</td>}
            <td className={real ? "r num" : "r num hide-m"}>
              {h.mv != null ? fmtInt(h.mv) : "—"}
            </td>
            <td className={`r num ${chgCls(h.pnl)}`}>
              {h.pnl != null ? (
                <>
                  {fmtSigned(h.pnl)}
                  <span
                    style={{ display: "block", fontSize: 11.5, fontWeight: 400 }}
                  >
                    {fmtPct(h.pnlPct)}
                  </span>
                </>
              ) : (
                "—"
              )}
            </td>
            {weeklyBySymbol && (
              <td className="r">
                {weeklyDupCodes?.has(h.code) ? (
                  <span
                    style={{
                      fontSize: 12.5,
                      color: "var(--dim)",
                      whiteSpace: "nowrap",
                    }}
                  >
                    同{ACCOUNT_1_LABEL}・見上表
                  </span>
                ) : (
                  <WeeklyForecastCell
                    entry={weeklyBySymbol.get(h.code)}
                    loading={weeklyLoading}
                  />
                )}
              </td>
            )}
          </tr>
        ))}
      </tbody>
      {footer}
    </table>
    </div>
    <div className={`hold-rows ${real ? "hold-rows-real" : "hold-rows-sim"}`}>
      {rows.map((h) => (
        <div className="hold-row" key={h.code}>
          <div className="hold-row-head">
            {onPick ? (
              <button
                type="button"
                className="stock-link hold-row-name"
                aria-label={`${h.code} ${h.name}・在觀察名單深入區開啟`}
                onClick={() => onPick(h.code)}
              >
                <span className="num hold-code">{h.code}</span>
                <span className="hold-stock-name">{h.name}</span>
              </button>
            ) : (
              <span className="hold-row-name">
                <span className="num hold-code">{h.code}</span>
                <span className="hold-stock-name">{h.name}</span>
              </span>
            )}
            <span className="hold-row-price">
              <span className="hold-price-lab">{priceLabel}</span>
              <span className="num hold-price">
                {h.price != null ? fmtPrice(h.price) : "—"}
              </span>
              {real && (
                <span className={`num ${chgCls(h.chg)}`}>
                  {arrow(h.chg)}
                  {fmtPct(h.chg ?? null)}
                </span>
              )}
              {h.priceNote ? (
                <span className="hold-price-note">{h.priceNote}</span>
              ) : null}
            </span>
          </div>
          <div className="hold-row-grid">
            <div>
              <span className="hold-lab">{real ? "股數" : "成本"}</span>
              <span className="num">
                {real ? fmtInt(h.shares) : fmtPrice(h.avgCost)}
              </span>
            </div>
            <div>
              <span className="hold-lab">
                {real ? "平均成本" : "股數"}
              </span>
              <span className="num">
                {real ? fmtPrice(h.avgCost) : fmtInt(h.shares)}
              </span>
            </div>
            <div>
              <span className="hold-lab">市值</span>
              <span className="num">
                {h.mv != null ? fmtInt(h.mv) : "—"}
              </span>
            </div>
            <div>
              <span className="hold-lab">未實現損益</span>
              {h.pnl != null ? (
                <>
                  <span className={`num ${chgCls(h.pnl)}`}>
                    {fmtSigned(h.pnl)}
                  </span>
                  <span className={`hold-pnl-pct ${chgCls(h.pnl)}`}>
                    {fmtPct(h.pnlPct)}
                  </span>
                </>
              ) : (
                <span className="num">—</span>
              )}
            </div>
          </div>
          {weeklyBySymbol && (
            <div className="hold-row-weekly">
              <span className="hold-lab">下週預測</span>
              {weeklyDupCodes?.has(h.code) ? (
                <span className="hold-weekly-dup">
                  同{ACCOUNT_1_LABEL}・見上方
                </span>
              ) : (
                <WeeklyForecastCell
                  entry={weeklyBySymbol.get(h.code)}
                  loading={weeklyLoading}
                  small
                  inline
                />
              )}
            </div>
          )}
        </div>
      ))}
      {phoneFooter}
    </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// International indices — the live card on the 今日 page
// (getUsMarket data). The 日報 page no longer renders this card: it
// showed the same numbers as 今日， so the report now carries
// only a one-line direction summary of its stored snapshot plus a
// pointer to 今日 (see report.tsx). The `snapshot` prop remains for
// read-only rendering of stored rows when a caller needs it.
// Each group (美股 / 日韓） carries ONE labeled data date:
// the group's rows must share it; when they don't, the header says so
// instead of silently mixing dates.
// ---------------------------------------------------------------------------

export type IntlRow = {
  /** Server index key (spx / ixic / dji / sox / vix / kospi /
   *  nikkei); stored snapshot rows omit it. */
  key?: string;
  name: string;
  group: "us" | "asia";
  date: string;
  close: number;
  changePct: number;
  /** Live rows only: display-only indices (費城半導體 / VIX) are shown
   *  for reference but never counted in a prediction average. */
  displayOnly?: boolean;
  /** Live rows only: session status of the bar, judged server-side
   *  in the exchange's own timezone. Snapshot rows omit it. */
  status?: "prev_close" | "intraday" | "closed_today" | null;
  corr?: number | null;
  sameDirRate?: number | null;
  corrSamples?: number;
};

export const INTL_STATUS_LABEL: Record<
  "prev_close" | "intraday" | "closed_today",
  string
> = {
  prev_close: "上一交易日收盤",
  intraday: "盤中暫值",
  closed_today: "當日收盤",
};

// One status label for a group when its rows agree; null when the
// rows carry no status (stored snapshots) — mixed statuses are
// labeled per row instead.
function groupStatusLabel(rows: IntlRow[]): string | null {
  const statuses = [
    ...new Set(rows.map((r) => r.status).filter((s) => s != null)),
  ];
  if (statuses.length === 0) return null;
  if (statuses.length === 1) {
    const only = statuses[0];
    return only ? INTL_STATUS_LABEL[only] : null;
  }
  return "各指數狀態不同（見各列）";
}

const INTL_GROUPS: Array<{ key: "us" | "asia"; title: string; hint: string }> = [
  {
    key: "us",
    title: "美股隔夜",
    hint: "台灣時間凌晨收盤，直接影響台股開盤氣氛",
  },
  {
    key: "asia",
    title: "日韓早盤",
    hint: "08:00（台北時間）開盤，比台股早一小時，開盤前先行指標",
  },
];

function groupDateLabel(rows: IntlRow[]): string {
  const dates = [...new Set(rows.map((r) => r.date))];
  return dates.length === 1 ? (dates[0] ?? "") : "各指數日期不同（見各列）";
}

/** Signed contribution points, e.g. "+2.5 點" / "−1.8 點" / "0.0 點". */
function fmtSignedPoints(v: number): string {
  return `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(1)} 點`;
}

export function IntlIndicesCard({
  onGoScores,
  preview,
  snapshot,
}: {
  onGoScores?: () => void;
  preview?: ApiResponse<typeof api, "getPredictionPreview"> | undefined;
  /** Stored snapshot rows (daily report). When given, the card is a
   *  read-only rendering of those rows — no live query, no signals. */
  snapshot?: IntlRow[];
}) {
  const live = useQuery({
    queryKey: ["usMarket"],
    queryFn: () => api.getUsMarket({}),
    staleTime: 60 * 1000,
    // Keep the previous indices on screen during a refetch; the new
    // payload swaps in when it lands instead of blanking the card.
    placeholderData: keepPreviousData,
    // Shared-snapshot consumer: same 2-minute cadence as the
    // war-room panel / pre-open card (the 更新行情 button also
    // invalidates this query).
    refetchInterval: 120 * 1000,
    enabled: snapshot == null,
  });
  const indices: IntlRow[] =
    snapshot ??
    (live.data?.indices ?? []).map((i) => ({
      key: i.key,
      name: i.name,
      group: i.group,
      date: i.date,
      close: i.close,
      changePct: i.changePct,
      displayOnly: i.displayOnly,
      status: i.status,
      corr: i.corr,
      sameDirRate: i.sameDirRate,
      corrSamples: i.corrSamples,
    }));
  const intlSignals = (preview?.signals ?? []).filter(
    (s) => s.name.includes("美股隔夜") || s.name.includes("日韓早盤"),
  );
  const intlSignalTotal =
    Math.round(
      intlSignals.reduce((sum, s) => sum + s.adjustment, 0) * 10,
    ) / 10;
  const loading = snapshot == null && live.isLoading;
  // Correlation with TAIEX is stated once, in the InfoTip, instead of
  // repeating an r / same-direction line under every index row.
  const corrSummary = indices
    .filter((i) => i.corr != null)
    .map(
      (i) =>
        `${i.name} r=${i.corr?.toFixed(2)}・同向 ${i.sameDirRate ?? "—"}%`,
    )
    .join("；");
  return (
    <section className="card" aria-label="國際指數">
      <h3>
        國際指數
        <InfoTip
          text={`美股大盤與日韓大盤指數（Yahoo Finance 日線）。與台股的連動以近 120 個配對交易日計算（美股配對次一台股交易日、日韓配對同日台股）${corrSummary ? `：${corrSummary}` : ""}。費城半導體與 VIX 恐慌指數僅供參考，不計入預測模型的美股平均（VIX 上升代表恐慌升溫，另用於開盤前預估卡投票；其與台股方向相反，不列連動統計）。卡內美股與日韓各標示單一資料日期與狀態（上一交易日收盤／盤中暫值／當日收盤，依各交易所當地時間判斷）；頁面開啟時每 15 分鐘自動更新，也可用上方「更新行情」立即刷新。`}
        />
      </h3>
      {loading ? (
        <p style={{ fontSize: 14 }}>國際指數載入中…</p>
      ) : indices.length === 0 ? (
        <p style={{ fontSize: 14 }}>
          國際指數暫時無法取得，稍後會自動再試。
        </p>
      ) : (
        INTL_GROUPS.map((g) => {
          const rows = indices.filter((i) => i.group === g.key);
          if (rows.length === 0) return null;
          const statusLabel = groupStatusLabel(rows);
          const mixedStatus = statusLabel === "各指數狀態不同（見各列）";
          return (
            <div key={g.key} style={{ marginBottom: 10 }}>
              <div className="kv" style={{ marginBottom: 2 }}>
                <b>{g.title}</b>
                <span style={{ color: "var(--dim)", fontSize: 12.5 }}>
                  {" "}
                  — {g.hint}・資料日期：{groupDateLabel(rows)}
                  {statusLabel ? `・${statusLabel}` : ""}
                </span>
              </div>
              <table className="mini">
                <tbody>
                  {rows.map((i) => (
                    <tr key={i.name}>
                      <td>
                        <span className="stk-name">{i.name}</span>
                        {mixedStatus && i.status ? (
                          <span className="div-note">
                            {i.date}・{INTL_STATUS_LABEL[i.status]}
                          </span>
                        ) : null}
                        {i.key === "vix" ? (
                          <span className="div-note">
                            上升＝恐慌升溫・僅顯示，不計入預測平均
                          </span>
                        ) : null}
                      </td>
                      <td className="r">
                        <span className="num">{fmtPrice(i.close)}</span>
                        <br />
                        <span className={`num ${chgCls(i.changePct)}`}>
                          {arrow(i.changePct)}
                          {fmtPct(i.changePct)}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        })
      )}
      {snapshot == null && intlSignals.length > 0 && (
        <div className="intl-signal" aria-label="國際訊號貢獻">
          <div className="intl-signal-head">
            <span className="intl-signal-title">
              國際訊號貢獻
              <span className="intl-signal-note">大盤預測試算</span>
            </span>
            {intlSignals.length > 1 && (
              <span className="intl-signal-total">
                合計
                <span className={`num ${chgCls(intlSignalTotal)}`}>
                  {arrow(intlSignalTotal)}
                  {fmtSignedPoints(intlSignalTotal)}
                </span>
              </span>
            )}
          </div>
          <div
            className="intl-signal-grid"
            style={
              intlSignals.length === 1
                ? { gridTemplateColumns: "1fr" }
                : undefined
            }
          >
            {intlSignals.map((s) => {
              // A zero adjustment from missing/stale data is not a
              // neutral signal — say 未計入 instead of "0.0 點".
              const missing = s.value.includes("未取得");
              const [label = s.name, detail] = s.name.split("（");
              return (
                <div
                  key={s.name}
                  className={`intl-signal-cell ${missing ? "flat" : chgCls(s.adjustment)}`}
                >
                  <div className="intl-signal-label">{label}</div>
                  {missing ? (
                    <div className="intl-signal-value flat">未計入</div>
                  ) : (
                    <div
                      className={`intl-signal-value num ${chgCls(s.adjustment)}`}
                    >
                      {arrow(s.adjustment)}
                      {fmtSignedPoints(s.adjustment)}
                    </div>
                  )}
                  <div className="intl-signal-bar" aria-hidden="true">
                    <i
                      style={{
                        // Both bars share one scale (the larger cap,
                        // 5 points) so lengths compare honestly.
                        width: `${missing ? 0 : Math.min(Math.abs(s.adjustment) / 5, 1) * 100}%`,
                      }}
                    />
                  </div>
                  {detail && (
                    <div className="intl-signal-detail">
                      {detail.replace(/）$/, "")}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
      {onGoScores && (
        <p style={{ marginTop: 10 }}>
          <PageLink
            label="這兩組指數已納入大盤預測模型（美股隔夜／日韓早盤訊號）→ 成績頁看鎖定紀錄"
            onClick={onGoScores}
          />
        </p>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// 今日台股開盤前預估 — the standalone pre-open vote card on the
// 今日 page's 預測 group (getPreOpenEstimate). Five votes: 台指夜盤
// 計 2 票，納斯達克 / 道瓊 / VIX 各計 1 票 (VIX 上升為偏空票）.
// Independent of 方法1–8: it never feeds their signals or locks.
// A missing factor is named and no conclusion is drawn. The card
// refetches every 15 minutes while open (so it is fresh before the
// open) and 更新預估 forces a server refetch past the intl cache.
// ---------------------------------------------------------------------------

type PreOpenEstimate = ApiResponse<typeof api, "getPreOpenEstimate">;
type PreOpenFactor = PreOpenEstimate["factors"][number];

function fmtTaipeiDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "待更新";
  const parts = new Intl.DateTimeFormat("zh-TW", {
    timeZone: "Asia/Taipei",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const get = (t: string) => parts.find((x) => x.type === t)?.value ?? "";
  return `${get("month")}/${get("day")} ${get("hour")}:${get("minute")}`;
}

function preOpenFactorText(f: PreOpenFactor): string {
  if (f.vote == null || f.changePct == null) return `${f.label}無訊號`;
  const dir =
    f.key === "vix"
      ? f.changePct > 0
        ? "上升、恐慌升溫"
        : f.changePct < 0
          ? "下降、恐慌降溫"
          : "平盤"
      : f.changePct > 0
        ? "上漲"
        : f.changePct < 0
          ? "下跌"
          : "平盤";
  return `${f.label}${dir} ${fmtPct(f.changePct)}`;
}

export function PreOpenEstimateCard() {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ["preOpenEstimate"],
    queryFn: () => api.getPreOpenEstimate({}),
    // Same cadence as the war-room panel: both read the one
    // shared market snapshot, so their night legs stay in step.
    staleTime: 60 * 1000,
    placeholderData: keepPreviousData,
    refetchInterval: 120 * 1000,
  });
  const refresh = useMutation({
    mutationFn: () => api.getPreOpenEstimate({ force: true }),
    onSuccess: (data) => {
      queryClient.setQueryData(["preOpenEstimate"], data);
      // The forced fetch also refreshed the shared intl cache, so
      // the 國際指數 card (incl. VIX) can pick the same numbers up.
      void queryClient.invalidateQueries({ queryKey: ["usMarket"] });
    },
  });
  const data = query.data;
  const busy = query.isFetching || refresh.isPending;
  const conclusionWord =
    data?.conclusion === "bull"
      ? "偏多"
      : data?.conclusion === "bear"
        ? "偏空"
        : data?.conclusion === "neutral"
          ? "中性"
          : null;
  const conclusionSub =
    data?.conclusion === "bull"
      ? "開盤偏向開高"
      : data?.conclusion === "bear"
        ? "開盤偏向開低"
        : data?.conclusion === "neutral"
          ? "票數相同、開盤方向不明"
          : null;
  return (
    <section className="card" aria-label="今日台股開盤前預估">
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "6px 14px",
        }}
      >
        <h3 style={{ margin: 0 }}>今日台股開盤前預估</h3>
        <button
          type="button"
          className="refresh-btn"
          aria-label="更新預估"
          disabled={busy}
          onClick={() => refresh.mutate()}
        >
          {refresh.isPending ? "更新中…" : "↻ 更新預估"}
        </button>
      </div>
      {query.isLoading ? (
        <p style={{ fontSize: 14, marginTop: 8 }}>開盤前預估載入中…</p>
      ) : !data ? (
        <p style={{ fontSize: 14, marginTop: 8 }}>
          開盤前預估暫時無法取得，請按「更新預估」再試。
        </p>
      ) : (
        <>
          {conclusionWord ? (
            <div className="preopen-big" style={{ marginTop: 6 }}>
              <span
                className={
                  data.conclusion === "bull"
                    ? "up"
                    : data.conclusion === "bear"
                      ? "down"
                      : "flat"
                }
              >
                {conclusionWord}
              </span>
              <span className="sub-label">{conclusionSub}</span>
            </div>
          ) : (
            <div className="preopen-big flat" style={{ marginTop: 6 }}>
              資料不足，暫不判斷
            </div>
          )}
          <p className="sub" style={{ margin: "4px 0 0" }}>
            {data.conclusion
              ? `偏多 ${data.bullVotes} 票・偏空 ${data.bearVotes} 票（共 ${data.totalVotes} 票）`
              : `缺因子：${data.missingFactors.join("、")}，不以剩餘因子硬湊結論`}
          </p>
          <div className="preopen-factors">
            {data.factors.map((f) => (
              <div key={f.key}>
                <span
                  className={`preopen-pill ${f.vote ?? "missing"}`}
                >
                  <span>
                    {f.vote != null && f.changePct != null && f.changePct !== 0
                      ? arrow(f.changePct)
                      : ""}
                    {preOpenFactorText(f)}
                  </span>
                  <span className="vote-tag">
                    {f.vote === "bull"
                      ? `偏多票 ×${f.weight}`
                      : f.vote === "bear"
                        ? `偏空票 ×${f.weight}`
                        : f.vote === "flat"
                          ? "平盤不計票"
                          : "無訊號"}
                  </span>
                </span>
                <p className="preopen-meta">
                  {f.vote == null
                    ? (f.missingReason ?? "資料未取得")
                    : `${f.valueLabel} ${f.value != null ? fmtPrice(f.value) : "—"}・${f.detail ?? `資料日期 ${f.date ?? "—"}`}`}
                  ・{f.source}
                </p>
              </div>
            ))}
          </div>
          <p className="sub" style={{ marginTop: 10 }}>
            判斷方式：台指夜盤權重加倍，納斯達克、道瓊、VIX
            變化各計一票。共 5 票：台指夜盤漲跌計 2
            票，納斯達克、道瓊、VIX 各計 1
            票；VIX 上升為偏空票（恐慌升溫）、下降為偏多票。共用市場快照{" "}
            {fmtTaipeiDateTime(data.snapshotAt ?? data.updatedAt)}
            （台北時間，與作戰室／日報／方法1同一份），每個交易日開盤前自動更新。此卡為獨立的輕量開盤指標，不進入八法方法
            1–8 的訊號計算。
          </p>
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Prediction snapshot — the read-only rendering of one day's five
// method calls + the previous session's verification, used by the
// 日報 page from its stored payload. The live hub lives on 成績；
// this component never recomputes anything.
// ---------------------------------------------------------------------------

export type PredictionSnapshotRow = {
  label: string;
  direction: string;
  probability: number | null;
  status: string;
  basis?: string;
};

export type VerifySnapshotRow = {
  label: string;
  direction: string;
  probability: number | null;
  actualChangePct: number | null;
  outcome: "right" | "wrong" | "unclear" | null;
};

/** Stored labels drifted over time （方法一 vs 方法 1 vs 方法1）;
 *  normalize to 方法N so the same method reads the same everywhere. */
function normalizeMethodLabel(label: string): string {
  const cn: Record<string, string> = {
    一: "1", 二: "2", 三: "3", 四: "4",
    五: "5", 六: "6", 七: "7", 八: "8",
  };
  return label.replace(/方法\s*([一二三四五六七八0-9])/, (_m, d: string) =>
    `方法${cn[d] ?? d}`,
  );
}

export function PredictionSnapshot({
  targetDate,
  predictions,
  yesterday,
  yesterdayDate,
}: {
  targetDate: string;
  predictions: PredictionSnapshotRow[];
  yesterday: VerifySnapshotRow[];
  yesterdayDate?: string;
}) {
  const [showBasis, setShowBasis] = useState(false);
  const hasBasis = predictions.some((p) => p.basis);
  // Yesterday: one row per method — 初估 and 定案 of the same method
  // used to be separate rows repeating the full method name and the
  // actual change. Group them; the 定案 outcome is the headline,
  // the 初估 outcome only shows when it differs.
  type VerifyGroup = {
    label: string;
    prelim: VerifySnapshotRow | null;
    final: VerifySnapshotRow | null;
    other: VerifySnapshotRow[];
  };
  const groups: VerifyGroup[] = [];
  for (const v of yesterday) {
    const kind = /（定案）/.test(v.label)
      ? "final"
      : /（初估）/.test(v.label)
        ? "prelim"
        : "other";
    const label = normalizeMethodLabel(
      v.label.replace(/（(?:定案|初估)）\s*$/, ""),
    );
    let g = groups.find((x) => x.label === label);
    if (!g) {
      g = { label, prelim: null, final: null, other: [] };
      groups.push(g);
    }
    if (kind === "final" && !g.final) g.final = v;
    else if (kind === "prelim" && !g.prelim) g.prelim = v;
    else g.other.push(v);
  }
  groups.sort((a, b) => {
    const n = (label: string) =>
      Number(/方法(\d)/.exec(label)?.[1] ?? 99);
    return n(a.label) - n(b.label);
  });
  const callText = (v: VerifySnapshotRow) =>
    `${dirLabel(v.direction)}${v.probability != null ? ` ${v.probability.toFixed(1)}%` : ""}`;
  const callCls = (v: VerifySnapshotRow) =>
    `num ${v.direction === "up" ? "up" : v.direction === "down" ? "down" : "flat"}`;
  return (
    <>
      <section className="card report-anchor" id="report-predictions" aria-label="今日預測">
        <h3>今日預測・各方法</h3>
        <p className="sub">
          目標日 {targetDate}・本日報收錄 {predictions.length} 種方法・定案於開盤前
          07:30 鎖定（成績頁為即時中樞，本區為產生當下的唯讀快照）
        </p>
        <table className="hold">
          <thead>
            <tr>
              <th>方法</th>
              <th>看法</th>
              <th className="hide-m">狀態</th>
            </tr>
          </thead>
          <tbody>
            {predictions.map((p) => (
              <Fragment key={p.label}>
                <tr>
                  <td>
                    <span className="stk-name">
                      {normalizeMethodLabel(p.label)}
                    </span>
                    <span className="lead-note only-m">{p.status}</span>
                  </td>
                  <td>
                    {p.probability != null ? (
                      <span
                        className={`num ${p.direction === "up" ? "up" : p.direction === "down" ? "down" : "flat"}`}
                        style={{ fontWeight: 900 }}
                      >
                        {dirLabel(p.direction)}・{p.probability.toFixed(1)}%
                      </span>
                    ) : (
                      <span style={{ color: "var(--dim)" }}>—</span>
                    )}
                  </td>
                  <td className="hide-m">
                    <span className="tag">{p.status}</span>
                  </td>
                </tr>
                {showBasis && p.basis && (
                  <tr key={`${p.label}-basis`} className="basis-row">
                    <td colSpan={3}>
                      <span className="basis-lab">依據</span>
                      {p.basis}
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
        {hasBasis && (
          <button
            type="button"
            className="report-toggle"
            aria-expanded={showBasis}
            onClick={() => setShowBasis((o) => !o)}
          >
            {showBasis ? "收合各方法依據 ▴" : "展開各方法依據 ▾"}
          </button>
        )}
      </section>

      <section className="card report-anchor" id="report-yesterday" aria-label="昨日驗收">
        <h3>昨日驗收</h3>
        <p className="sub">
          目標日 {yesterdayDate ?? "—"}・每法一列（初估／定案併列）・±0.3%
          為持平帶
        </p>
        {groups.length === 0 ? (
          <p style={{ fontSize: 14 }}>
            尚無已驗收的鎖定紀錄；第一個目標日收盤後，這裡會出現驗收結果。
          </p>
        ) : (
          <table className="hold">
            <thead>
              <tr>
                <th>方法</th>
                <th>預測</th>
                <th className="r">實際漲跌</th>
                <th className="r">驗收</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => {
                const main = g.final ?? g.prelim ?? g.other[0];
                if (!main) return null;
                const prelimDiffers =
                  g.prelim != null &&
                  g.final != null &&
                  g.prelim.outcome !== g.final.outcome;
                return (
                  <tr key={g.label}>
                    <td>{g.label}</td>
                    <td>
                      {g.prelim && g.final ? (
                        <>
                          <span className={callCls(g.prelim)} style={{ fontWeight: 700 }}>
                            初估 {callText(g.prelim)}
                          </span>
                          <span className="lead-note">
                            定案{" "}
                            <span className={callCls(g.final)} style={{ fontWeight: 700 }}>
                              {callText(g.final)}
                            </span>
                          </span>
                        </>
                      ) : (
                        <span className={callCls(main)} style={{ fontWeight: 700 }}>
                          {g.final ? "定案 " : g.prelim ? "初估 " : ""}
                          {callText(main)}
                        </span>
                      )}
                      {g.other.map((v, i) => (
                        <span key={i} className="lead-note">
                          <span className={callCls(v)}>{callText(v)}</span>
                        </span>
                      ))}
                    </td>
                    <td className={`r num ${chgCls(main.actualChangePct)}`}>
                      {fmtPct(main.actualChangePct)}
                    </td>
                    <td className="r">
                      {main.outcome ? (
                        <OutcomeTag outcome={main.outcome} />
                      ) : (
                        "—"
                      )}
                      {prelimDiffers && g.prelim?.outcome && (
                        <span className="lead-note">
                          初估 <OutcomeTag outcome={g.prelim.outcome} />
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}

/** Placeholder body for pages whose feature list has not landed yet. */
export function PendingPage({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="wrap">
      <section className="card">
        <h2>{title}</h2>
        <p className="sub">頁面結構已建立，功能清單陸續補上</p>
        {children ?? (
          <p style={{ fontSize: 14 }}>
            本頁的完整功能清單尚待補充，目前先保留頁面與導覽切換，不放任何未經確認的內容或數字。
          </p>
        )}
      </section>
    </div>
  );
}

function quoteAgeLabel(iso: string | null, nowMs: number): string {
  if (!iso) return "尚無更新紀錄";
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "尚無更新紀錄";
  const mins = Math.max(0, Math.floor((nowMs - t) / 60_000));
  if (mins < 1) return "剛剛更新";
  if (mins < 60) return `${mins} 分鐘前更新`;
  return `${Math.floor(mins / 60)} 小時前更新`;
}

export type QuoteHealth = ApiResponse<typeof api, "getLedger">["quoteHealth"];

/** One-line quote provenance: source, exchange trade date/time,
 *  session state, and the stale verdict with its reason (plus
 *  consecutive refresh failures / partial-source notes). Shared
 *  by the Today dateline and the 持股 / 觀察名單 quote bar so a
 *  stale or fallback quote is labelled identically everywhere. */
export function quoteHealthLabel(health: QuoteHealth): string {
  const stamp =
    health.tradeDate != null
      ? `${health.tradeDate} ${health.tradeTime ?? ""}`.trim()
      : "無報價";
  const verdict = health.stale
    ? `過期：${health.staleReason ?? "來源未更新"}`
    : "未過期";
  const failures =
    health.consecutiveFailures > 0
      ? `・連續刷新失敗 ${health.consecutiveFailures} 次`
      : "";
  const note =
    !health.stale && health.lastFailureReason
      ? `・${health.lastFailureReason}`
      : "";
  return `報價來源：${health.sourceLabel}・${stamp}・${health.sessionLabel}・${verdict}${failures}${note}`;
}

// The quote status line atop the 持股 / 觀察名單 pages: the quote
// provenance line (source / trade time / stale verdict, see
// quoteHealthLabel), when the displayed prices were last fetched
// (relative label), and the in-session auto-refresh note. No
// 更新行情 button here — the top bar's is the only one. A stale
// verdict renders in the warning colour with role="alert" so an
// old price is never mistaken for a live one.
export function QuoteBar({
  quoteFetchedAt,
  nowMs,
  health,
}: {
  quoteFetchedAt: string | null;
  nowMs: number;
  health?: QuoteHealth | null;
}) {
  const marketOpen = isTwMarketOpen(new Date(nowMs));
  return (
    <p className="sub" style={{ margin: "0 0 12px" }}>
      {health ? (
        <span
          role={health.stale ? "alert" : undefined}
          style={
            health.stale
              ? { color: "var(--warn-text)", fontWeight: 700 }
              : undefined
          }
        >
          {quoteHealthLabel(health)}・
        </span>
      ) : null}
      {quoteAgeLabel(quoteFetchedAt, nowMs)}
      {marketOpen ? "・盤中每 60 秒自動更新" : ""}
    </p>
  );
}
