// shared/ui — P3 自 shared.tsx 拆出（原檔改為 barrel，
// import 路徑不變）；本檔內容為原檔逐字搬移，行為不變。
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import { FAVORITES_KEY, readPersistedJson, writePersistedJson } from "../persist";
import { arrow, chgCls, fmtPct, fmtPrice, fmtSigned } from "./format";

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
      const parsed = readPersistedJson(FAVORITES_KEY);
      return new Set(parsed == null ? [] : (parsed as string[]));
    } catch {
      return new Set();
    }
  });
  useEffect(() => {
    // storage unavailable; favorites just won't persist
    writePersistedJson(FAVORITES_KEY, [...favs]);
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
