// 行事曆 page module. Split out of pages.tsx; pages.tsx re-exports.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { REAL_HOLDINGS_1, REAL_HOLDINGS_2, US_WATCHLIST, WATCHLIST } from "./data";
import { EarningsPreviewSection } from "./earnings-preview";
import {
  ImpactFrameworkSection,
  type ImpactRelation,
} from "./impact-framework";

type CalEvent = ApiResponse<typeof api, "getCalendar">["events"][number];

// US watchlist tickers: their events jump to the 觀察名單 page's US
// block (US tickers are not in the 專注 page's scope).
const US_CODES = new Set(US_WATCHLIST.map((w) => w.code));

// The user's real holdings across both broker accounts — the
// 「只看持股」 filter keeps only events whose symbol is held.
const HELD_CODES = new Set([
  ...Object.keys(REAL_HOLDINGS_1),
  ...Object.keys(REAL_HOLDINGS_2),
]);

// Watchlist codes: only these have an 觀察名單深入區 (with the
// 財報短評 card) to jump to from a published preview.
const WATCHLIST_CODES = new Set(WATCHLIST.map((w) => w.code));

// 影響框架 priority: events tied to a holding or a watchlist
// name （台股 or 美股）, and market-wide events with no single
// symbol, show the full framework and sort first inside their
// date group; every other event still carries the framework,
// compactly. The card always names its related symbol.
function impactRelation(e: CalEvent): ImpactRelation {
  if (!e.symbol) return "market";
  if (HELD_CODES.has(e.symbol)) return "held";
  if (WATCHLIST_CODES.has(e.symbol)) return "watchlist";
  if (US_CODES.has(e.symbol)) return "us";
  return "other";
}

const IMPACT_RANK: Record<ImpactRelation, number> = {
  held: 0,
  watchlist: 1,
  us: 2,
  market: 3,
  other: 4,
};

// 財報前瞻 mounts inside a 台股 財報/法說會 event card: ordinary
// shares only (ETFs have no 季報； US earnings have no 基本面三圖
// or 深入區 and keep their summary-only treatment). Same event
// predicate as the server loader.
function isEarningsPreviewEvent(e: CalEvent): boolean {
  return Boolean(
    e.symbol &&
      /^\d/.test(e.symbol) &&
      !e.symbol.startsWith("00") &&
      (e.kind === "conference" ||
        e.title.includes("財報") ||
        e.title.includes("法說")),
  );
}

// Display category: US watchlist earnings dates are stored as
// kind=company rows; on this page they form their own 美股財報
// category so they no longer mix with 台股公司事件.
function calCategory(e: CalEvent): string {
  if (e.kind === "company" && e.symbol && US_CODES.has(e.symbol))
    return "earnings";
  return e.kind;
}

const CAL_KINDS = [
  { key: "all", label: "全部" },
  { key: "exdiv", label: "除權息" },
  { key: "conference", label: "法說會" },
  { key: "earnings", label: "美股財報" },
  { key: "intl", label: "國際事件" },
  { key: "domestic", label: "國內市場" },
  { key: "announce", label: "公告" },
  { key: "company", label: "公司事件" },
  { key: "personal", label: "私人行程" },
] as const;

const CAL_KIND_LABEL: Record<string, string> = {
  exdiv: "除權息",
  conference: "法說會",
  earnings: "美股財報",
  intl: "國際事件",
  domestic: "國內市場",
  announce: "公告",
  company: "公司事件",
  personal: "私人行程",
};

function calWeekday(iso: string): string {
  const d = new Date(`${iso}T00:00:00`);
  const names = ["日", "一", "二", "三", "四", "五", "六"];
  return names[d.getDay()] ?? "";
}

function calDateLabel(e: CalEvent): string {
  const base = `${e.date.slice(5).replace("-", "/")}（${calWeekday(e.date)}）`;
  return e.endDate && e.endDate !== e.date
    ? `${base} – ${e.endDate.slice(5).replace("-", "/")}（${calWeekday(e.endDate)}）`
    : base;
}

function addDaysIso(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00`);
  d.setDate(d.getDate() + n);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${dd}`;
}

// Bare "14:30" labels are Taipei times (法說會）; compound labels
// already name both zones and stay as stored.
function fmtTimeLabel(label: string): string {
  const t = label.trim();
  return /^\d{1,2}:\d{2}$/.test(t) ? `${t}（台北時間）` : label;
}

// Display-only trimming of boilerplate that repeats on nearly every
// row: the US earnings estimate caveat moves to one category-level
// note above the list, and the auto ex-dividend rows' source
// parenthetical / disclaimer sentence is covered by the per-group
// source line. Stored event text is never changed.
function displayDetail(e: CalEvent): string {
  let d = e.detail.trim();
  if (!d) return "";
  if (calCategory(e) === "earnings") {
    d = d
      .replace(/日期為[^。]*。/g, "")
      .replace(/本日為[^。]*。/g, "")
      .replace(/；\s*$/, "。")
      .trim();
  }
  if (e.kind === "exdiv") {
    if (d === "股利金額以發行公司於公開資訊觀測站的公告為準。") return "";
    d = d
      .replace(/（證交所除權除息預告表）/g, "")
      .replace(/（櫃買中心除權除息預告表）/g, "")
      .trim();
  }
  return d;
}

// One source line per date group: each distinct source once, linked
// to its original page when the group carries a URL for it.
function groupSourceLine(list: CalEvent[]): ReactNode {
  const bySource = new Map<string, string | null>();
  for (const e of list) {
    if (!bySource.has(e.source)) bySource.set(e.source, e.sourceUrl);
    else if (!bySource.get(e.source) && e.sourceUrl)
      bySource.set(e.source, e.sourceUrl);
  }
  const parts: ReactNode[] = [];
  [...bySource.entries()].forEach(([source, url], i) => {
    if (i > 0) parts.push(<span key={`sep-${i}`}>、</span>);
    parts.push(
      url ? (
        <a
          key={source}
          href={url}
          target="_blank"
          rel="noreferrer"
          style={{ color: "var(--accent)" }}
        >
          {source}
        </a>
      ) : (
        <span key={source}>{source}</span>
      ),
    );
  });
  return (
    <p className="div-note" style={{ margin: "2px 0 0" }}>
      來源：{parts}
    </p>
  );
}

export function CalendarPage({
  onAutoRefreshCalendar,
  calendarRefreshMessage,
  onGoStock,
  onGoUsStock,
  onGoDetail,
}: {
  // Manual refresh lives on the top bar's 更新資料 button (which
  // refreshes quotes and the calendar together); this page only
  // asks for the one-off auto-refresh when it opens with no auto
  // events yet, and shows the refresh failure message, if any.
  onAutoRefreshCalendar: () => void;
  calendarRefreshMessage: string | null;
  onGoStock: (code: string) => void;
  onGoUsStock: (symbol: string) => void;
  // Jump to a watchlist stock's 觀察名單深入區 (the published
  // 財報前瞻 prompts to its 財報短評 card there).
  onGoDetail: (code: string) => void;
}) {
  const [kind, setKind] = useState<string>("all");
  const [heldOnly, setHeldOnly] = useState(false);
  const [search, setSearch] = useState("");
  const [showPast, setShowPast] = useState(false);
  const [showNotes, setShowNotes] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  // Category switcher (same pattern as 今日／持股／觀察名單／板塊）:
  // the sticky toolbar stays reachable while scrolling the long
  // event list; switching only changes which category's events
  // show — filtering logic and content are unchanged.
  const selectKind = (key: string) => {
    setKind(key);
    // If the toolbar is already stuck to the top (the user scrolled
    // deep into the previous category), align the new list's top
    // under it instead of leaving the viewport stranded mid-page;
    // near the top, leave the scroll untouched. The toolbar's own
    // rect is useless once stuck (its top is pinned at stickyTop),
    // so derive its natural position from the title card above it,
    // which never sticks. Self-hosted scrolls the window (Space
    // walks up to its SDK scroll container instead).
    const bar = toolbarRef.current;
    if (!bar) return;
    const stickyTop = Number.parseFloat(getComputedStyle(bar).top) || 0;
    const prev = bar.previousElementSibling;
    if (!prev) return;
    const target =
      prev.getBoundingClientRect().bottom + window.scrollY - stickyTop;
    if (window.scrollY > target + 4) window.scrollTo({ top: target });
  };
  const query = useQuery({
    queryKey: ["calendar"],
    queryFn: () => api.getCalendar({}),
  });
  const refreshedOnce = useRef(false);
  useEffect(() => {
    if (refreshedOnce.current) return;
    if (query.data && query.data.autoCount === 0) {
      refreshedOnce.current = true;
      onAutoRefreshCalendar();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query.data]);

  const todayIso = useMemo(() => {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, "0");
    const d = String(now.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }, []);

  const events = query.data?.events ?? [];
  const catCount = (key: string) =>
    key === "all"
      ? events.length
      : events.filter((e) => calCategory(e) === key).length;

  const q = search.trim().toLowerCase();
  const filtered = events.filter((e) => {
    if (kind !== "all" && calCategory(e) !== kind) return false;
    if (heldOnly && !(e.symbol && HELD_CODES.has(e.symbol))) return false;
    if (
      q &&
      !`${e.title} ${e.detail} ${e.symbol ?? ""} ${e.name ?? ""}`
        .toLowerCase()
        .includes(q)
    )
      return false;
    return true;
  });

  // Multi-day events are listed under every day of their span, so an
  // event is still findable on its last day, not only its first.
  const groups = useMemo(() => {
    const map = new Map<string, CalEvent[]>();
    const push = (date: string, e: CalEvent) => {
      const list = map.get(date) ?? [];
      list.push(e);
      map.set(date, list);
    };
    for (const e of filtered) {
      push(e.date, e);
      if (e.endDate && e.endDate > e.date) {
        const span = Math.round(
          (new Date(`${e.endDate}T00:00:00`).getTime() -
            new Date(`${e.date}T00:00:00`).getTime()) /
            86400000,
        );
        for (let i = 1; i <= Math.min(span, 14); i++)
          push(addDaysIso(e.date, i), e);
      }
    }
    return [...map.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filtered]);

  // Retention rule: past events are kept 7 days for looking back,
  // then deleted on refresh (server-side). The collapsed section
  // only ever shows that window, even if an older row is still in
  // the payload between refreshes.
  const keepFromIso = addDaysIso(todayIso, -7);
  const pastGroups = groups.filter(
    ([date]) => date < todayIso && date >= keepFromIso,
  );
  const upcomingGroups = groups.filter(([date]) => date >= todayIso);
  const pastCount = filtered.filter((e) => {
    const lastDay = e.endDate ?? e.date;
    return lastDay < todayIso && lastDay >= keepFromIso;
  }).length;
  const hasEarnings = filtered.some((e) => calCategory(e) === "earnings");
  const dateCount = new Set(events.map((e) => e.date)).size;

  const scrollToToday = () => {
    const root = listRef.current;
    if (!root) return;
    const target =
      root.querySelector(`[data-cal-date="${todayIso}"]`) ??
      root.querySelector("[data-cal-upcoming]");
    target?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const renderGroup = ([date, list]: [string, CalEvent[]], upcoming: boolean) => (
    <div
      key={date}
      data-cal-date={date}
      data-cal-upcoming={upcoming ? "1" : undefined}
      style={{ marginBottom: 14 }}
    >
      <h3
        style={{
          fontSize: 15,
          margin: "10px 0 2px",
          color: "var(--navy-2)",
        }}
      >
        {date.slice(5).replace("-", "/")}（{calWeekday(date)}）
        {date === todayIso ? (
          <span className="tag ok" style={{ marginLeft: 8 }}>
            今天
          </span>
        ) : date < todayIso ? (
          <span className="tag mid" style={{ marginLeft: 8 }}>
            已過
          </span>
        ) : null}
      </h3>
      <ul className="plain">
        {[...list]
          .sort(
            (a, b) =>
              IMPACT_RANK[impactRelation(a)] -
              IMPACT_RANK[impactRelation(b)],
          )
          .map((e) => {
          const detail = displayDetail(e);
          const multiDay = Boolean(e.endDate && e.endDate !== e.date);
          return (
            <li key={`${date}-${e.id}`}>
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  gap: "4px 8px",
                  alignItems: "baseline",
                }}
              >
                <span style={{ fontWeight: 700 }}>{e.title}</span>
                <span className="tag">
                  {CAL_KIND_LABEL[calCategory(e)] ?? e.kind}
                </span>
                {multiDay && date === e.date ? (
                  <span className="stk-code">{calDateLabel(e)}</span>
                ) : null}
                {multiDay && date !== e.date ? (
                  <span className="tag mid">區間 {calDateLabel(e)}</span>
                ) : null}
                {e.timeLabel ? (
                  <span className="tag ok">{fmtTimeLabel(e.timeLabel)}</span>
                ) : null}
                {e.symbol ? (
                  <button
                    type="button"
                    onClick={() =>
                      US_CODES.has(e.symbol ?? "")
                        ? onGoUsStock(e.symbol ?? "")
                        : onGoStock(e.symbol ?? "")
                    }
                    aria-label={
                      US_CODES.has(e.symbol)
                        ? `前往觀察名單美股區塊查看 ${e.symbol} ${e.name ?? ""}`
                        : `查看 ${e.symbol} ${e.name ?? ""} 行情`
                    }
                    style={{
                      background: "none",
                      border: "none",
                      color: "var(--accent)",
                      cursor: "pointer",
                      fontSize: 12.5,
                      padding: 0,
                      minHeight: 28,
                      fontFamily: "inherit",
                      fontWeight: 700,
                    }}
                  >
                    看行情 →
                  </button>
                ) : null}
              </div>
              {detail ? <span className="div-note">{detail}</span> : null}
              {isEarningsPreviewEvent(e) && date === e.date && e.symbol ? (
                <EarningsPreviewSection
                  symbol={e.symbol}
                  displayName={e.name ?? undefined}
                  variant="calendar"
                  onGoDetail={
                    WATCHLIST_CODES.has(e.symbol)
                      ? () => onGoDetail(e.symbol ?? "")
                      : undefined
                  }
                />
              ) : null}
              {/* 影響框架 (Space 2026-12-13): one section per card.
                  項目 5 財報前瞻 mounts its EarningsPreviewSection
                  directly above this line; that mount is not this
                  item's — see notes. */}
              <ImpactFrameworkSection
                event={e}
                relation={impactRelation(e)}
                priority={impactRelation(e) !== "other"}
                past={(e.endDate ?? e.date) < todayIso}
                hasPreview={
                  isEarningsPreviewEvent(e) && date === e.date
                }
                onGoDetail={
                  e.symbol && WATCHLIST_CODES.has(e.symbol)
                    ? () => onGoDetail(e.symbol ?? "")
                    : undefined
                }
              />
            </li>
          );
        })}
      </ul>
      {groupSourceLine(list)}
    </div>
  );

  return (
    <div className="wrap">
      <section className="card">
        <h2>行事曆</h2>
        <p className="sub" style={{ marginBottom: 0 }}>
          除權息、法說會、國際事件與市場行程・共 {events.length} 筆、跨{" "}
          {dateCount} 個日期
          {query.data?.fetchedAt
            ? `・自動資料更新於 ${query.data.fetchedAt.slice(0, 10)}`
            : ""}
        </p>
      </section>
      {/* Category switcher: sticky under the top bar so it stays
          reachable while scrolling the event list; horizontally
          scrollable on phones. 「只看持股」、keyword search,
          回到今天 stay resident in the same toolbar; refreshing is
          the top bar's 更新資料 button. One category's events show
          at a time; default 全部. */}
      <div className="calendar-toolbar" ref={toolbarRef}>
        <nav className="calendar-groupbar" aria-label="事件類型篩選">
          {CAL_KINDS.map((k) => (
            <button
              key={k.key}
              type="button"
              className={kind === k.key ? "on" : ""}
              aria-pressed={kind === k.key}
              onClick={() => selectKind(k.key)}
            >
              {k.label} {catCount(k.key)}
            </button>
          ))}
        </nav>
        <div className="calendar-controls">
          <button
            type="button"
            className="refresh-btn"
            aria-pressed={heldOnly}
            onClick={() => setHeldOnly((v) => !v)}
            style={
              heldOnly
                ? {
                    background: "var(--accent-soft)",
                    borderColor: "var(--accent)",
                    color: "var(--accent)",
                    fontWeight: 700,
                  }
                : undefined
            }
          >
            只看持股
          </button>
          <input
            type="search"
            aria-label="搜尋行事曆事件"
            placeholder="搜尋代號、名稱或關鍵字"
            value={search}
            onChange={(ev) => setSearch(ev.target.value)}
            style={{
              flex: "1 1 180px",
              minWidth: 140,
              minHeight: 38,
              padding: "6px 10px",
              border: "1px solid var(--border)",
              borderRadius: 8,
              background: "var(--surface)",
              color: "var(--text)",
              fontSize: 14,
              fontFamily: "inherit",
            }}
          />
          <button
            type="button"
            className="refresh-btn"
            onClick={scrollToToday}
          >
            回到今天
          </button>
        </div>
      </div>
      <section className="card">
        {calendarRefreshMessage && (
          <p className="sub" role="status">
            {calendarRefreshMessage}
          </p>
        )}
        {query.isPending ? (
          <p style={{ fontSize: 14 }}>載入中…</p>
        ) : events.length === 0 ? (
          <p style={{ fontSize: 14 }}>
            目前沒有事件紀錄。點上方「更新資料」可重新向證交所、櫃買中心與公開資訊觀測站抓取最新公告。
          </p>
        ) : filtered.length === 0 ? (
          <p style={{ fontSize: 14 }}>
            沒有符合目前篩選的事件。調整分類、關閉「只看持股」或清除搜尋再試。
          </p>
        ) : (
          <div ref={listRef}>
            {hasEarnings ? (
              <p className="sub" style={{ marginBottom: 6 }}>
                美股財報日為財報日曆預估（公司尚未正式公告），日期以美東為準，實際時間以公司公告為準。
              </p>
            ) : null}
            {pastGroups.length > 0 ? (
              <div style={{ marginBottom: 6 }}>
                <button
                  type="button"
                  className="refresh-btn"
                  aria-expanded={showPast}
                  onClick={() => setShowPast((v) => !v)}
                >
                  {showPast ? "收合" : "展開"}已過事件（近 7 天，{pastCount}{" "}筆）
                </button>
                {showPast ? pastGroups.map((g) => renderGroup(g, false)) : null}
              </div>
            ) : null}
            {upcomingGroups.map((g) => renderGroup(g, true))}
          </div>
        )}
        <div style={{ marginTop: 10 }}>
          <button
            type="button"
            className="refresh-btn"
            aria-expanded={showNotes}
            onClick={() => setShowNotes((v) => !v)}
          >
            {showNotes ? "收合" : "展開"}資料來源與說明
          </button>
          {showNotes ? (
            <p className="sub" style={{ marginTop: 8 }}>
              資料來源：除權息為證交所／櫃買中心除權除息預告表；法說會為公開資訊觀測站重大訊息公告（日期、時間、地點取自公告本文）；
              國際事件依聯準會、BLS、歐洲央行與日本銀行公布的會議／發布行事曆（美國時間為美東，另註台北時間）；
              配息發放日與 00919 公告時點為使用者確認事項。美股事件：13 檔個股的財報日為財報日曆預估（QQQ 為 Nasdaq-100 ETF，沒有財報日）（手動查核寫入，標明來源與美東日期，
              另註台北時間對照，公司尚未正式公告者以公告為準）；除息日為 Yahoo Finance chart events
              公布之已宣告股利事件（美東日期）。美股事件的「看行情」前往觀察名單頁的美股區塊（美股沒有深入區）。
              過期事件保留 7 天供回看，超過 7 天於刷新時刪除（全部類別適用）。
              台股法說會／財報事件卡內有財報前瞻（上次財報數字、近期月營收走勢、這次要看的重點指標，數字與深入區基本面三圖同一份資料；本站沒有法人預期資料，明說沒有），
              觀察名單深入區同一檔顯示同一份前瞻；事件日期過後前瞻變成已公布狀態（法說會標示法說會已舉行，不宣稱新一季財報已公布），提示去看深入區的財報短評卡。
              每個事件卡內另有影響框架：依事件類型寫可能影響的維度（法說會／財報看營收、毛利率、EPS 與展望；除權息看配息與殖利率；月營收公布看營收走勢；股東會看法案與配息；國際與國內市場事件看評價與產業供需），
              方向只寫上行、下行或雙向其中之一（多數事件結果未定，標雙向；配息發放日現金入帳已公告，標上行），不寫漲跌幅、目標價，不預測股價，也不寫買賣建議。
              卡上標明關聯標的；持股、觀察名單（含美股）與全市場事件優先顯示完整框架並排在同日前面，其他事件顯示精簡版。
              影響框架與財報前瞻分工：前瞻講數字與重點指標，框架講影響方向與觀察點，不重複前瞻內容。
              事件結束後，框架區下方加事件後回顧：實際結果以本站已存資料為準（配息金額照事件公告寫；本站未存的明說未存、以來源公告或深入區財報短評卡為準），
              與事前框架逐項對照，並提示去更新論點卡評分卡（觀察名單標的附前往深入區按鈕；美股與非觀察名單沒有論點卡，明說）。
              事件如有異動，以各來源最新公告為準。
            </p>
          ) : null}
        </div>
      </section>
    </div>
  );
}
