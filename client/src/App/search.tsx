// App/search — P3 自 App.tsx 拆出（原檔改為 barrel，
// import 路徑不變）；本檔內容為原檔逐字搬移，行為不變。
import { useMemo, useState } from "react";
import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api";
import { WATCHLIST } from "../data";
import type { PageKey } from "../data";
import { STALE, qk } from "../query-keys";

// Bottom-nav line icons: one consistent stroke set (24px grid,
// currentColor) keyed by page, replacing the old geometric glyphs
// （市場 used to read as a hamburger menu).
export function PageIcon({ pageKey }: { pageKey: PageKey }) {
  const paths: Record<PageKey, ReactNode> = {
    today: (
      <>
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
      </>
    ),
    holdings: (
      <>
        <rect x="3" y="6" width="18" height="13" rx="2" />
        <path d="M3 10h18" />
        <circle cx="16.5" cy="14.5" r="1" fill="currentColor" stroke="none" />
      </>
    ),
    watchlist: (
      <>
        <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12z" />
        <circle cx="12" cy="12" r="3" />
      </>
    ),
    market: <path d="M5 20v-9M10 20V5M15 20v-7M20 20V8M3 20h18" />,
    calendar: (
      <>
        <rect x="3" y="5" width="18" height="16" rx="2" />
        <path d="M3 10h18M8 3v4M16 3v4" />
        <circle cx="8" cy="15" r="1" fill="currentColor" stroke="none" />
        <circle cx="12" cy="15" r="1" fill="currentColor" stroke="none" />
        <circle cx="16" cy="15" r="1" fill="currentColor" stroke="none" />
      </>
    ),
    scores: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M8.5 12.5l2.5 2.5 5-5.5" />
      </>
    ),
    report: (
      <>
        <path d="M7 3h7l5 5v13H7z" />
        <path d="M14 3v5h5M10 13h5M10 17h5" />
      </>
    ),
    backtest: (
      <>
        <path d="M4 4v16h16" />
        <path d="M7 15l4-5 3 3 5-6" />
      </>
    ),
    sim: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M10 8.5l6 3.5-6 3.5z" />
      </>
    ),
    ai: (
      <>
        <rect x="7" y="7" width="10" height="10" rx="2" />
        <rect x="10.5" y="10.5" width="3" height="3" />
        <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
      </>
    ),
    warroom: (
      <>
        <circle cx="12" cy="12" r="9" />
        <circle cx="12" cy="12" r="4.5" />
        <path d="M12 12L18.5 5.5" />
        <circle cx="12" cy="12" r="1" fill="currentColor" stroke="none" />
      </>
    ),
    settings: (
      <>
        <circle cx="12" cy="12" r="3" />
        <path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M19.1 4.9L17 7M7 17l-2.1 2.1" />
      </>
    ),
  };
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {paths[pageKey]}
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Global search — covers the watchlist, all listed ETFs and
// every listed / OTC code (via the same whole-market tables the 行情
// and ETF views use). A hit routes to its page: watchlist → 觀察名單
// with that stock's 深入區 expanded, ETF → 市場頁的 ETF 組， any
// other stock → 市場頁的行情組.
// ---------------------------------------------------------------------------

export type SearchItem = {
  code: string;
  name: string;
  kind: "watch" | "etf" | "listed" | "otc";
};

const SEARCH_KIND_LABEL: Record<SearchItem["kind"], string> = {
  watch: "觀察名單",
  etf: "ETF",
  listed: "上市",
  otc: "上櫃",
};

export function GlobalSearch({
  onPick,
}: {
  onPick: (item: SearchItem) => void;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  // Mobile: the search box stays collapsed behind a magnifier toggle so the
  // top bar keeps a single row; tapping the toggle expands it.
  const [expanded, setExpanded] = useState(false);
  const kw = query.trim().toLowerCase();
  const listed = useQuery({
    queryKey: qk.marketTable("listed"),
    queryFn: () => api.getMarketTable({ market: "listed" }),
    enabled: kw.length > 0,
    staleTime: STALE.intraday,
  });
  const otc = useQuery({
    queryKey: qk.marketTable("otc"),
    queryFn: () => api.getMarketTable({ market: "otc" }),
    enabled: kw.length > 0,
    staleTime: STALE.intraday,
  });

  const items = useMemo<SearchItem[]>(() => {
    if (!kw) return [];
    const match = (code: string, name: string) =>
      code.toLowerCase().includes(kw) || name.toLowerCase().includes(kw);
    const out: SearchItem[] = [];
    const seen = new Set<string>();
    for (const w of WATCHLIST) {
      if (match(w.code, w.name)) {
        out.push({ code: w.code, name: w.name, kind: "watch" });
        seen.add(w.code);
      }
    }
    const pushRows = (
      rows: Array<{ code: string; name: string }> | undefined,
      market: "listed" | "otc",
    ) => {
      for (const r of rows ?? []) {
        if (out.length >= 12) return;
        if (seen.has(r.code) || !match(r.code, r.name)) continue;
        seen.add(r.code);
        out.push({
          code: r.code,
          name: r.name,
          kind:
            market === "listed" && r.code.startsWith("00") ? "etf" : market,
        });
      }
    };
    pushRows(listed.data?.rows, "listed");
    pushRows(otc.data?.rows, "otc");
    return out.slice(0, 12);
  }, [kw, listed.data, otc.data]);

  const pick = (item: SearchItem) => {
    setOpen(false);
    setExpanded(false);
    setQuery("");
    onPick(item);
  };
  const loading = listed.isPending || otc.isPending;

  return (
    <div className={`search-wrap${expanded ? " open" : ""}`}>
      <button
        type="button"
        className="search-toggle"
        aria-label={expanded ? "收合搜尋" : "開啟搜尋"}
        aria-expanded={expanded}
        onClick={() => setExpanded((e) => !e)}
      >
        <svg
          viewBox="0 0 24 24"
          width="20"
          height="20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          aria-hidden="true"
          focusable="false"
        >
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.8-3.8" />
        </svg>
      </button>
      <form
        className="searchbox"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          const first = items[0];
          if (first) pick(first);
        }}
      >
        <input
          type="search"
          inputMode="search"
          placeholder="搜尋代號或名稱"
          aria-label="全站搜尋股票代號或名稱"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => window.setTimeout(() => setOpen(false), 150)}
        />
        <button type="submit">搜尋</button>
      </form>
      {open && kw && (
        <div className="search-results" role="listbox" aria-label="搜尋結果">
          {items.length === 0 ? (
            <p className="search-empty">
              {loading
                ? "搜尋中…（載入全市場代號表）"
                : "查無符合的股票，請確認代號或名稱。"}
            </p>
          ) : (
            items.map((it) => (
              <button
                key={`${it.kind}-${it.code}`}
                type="button"
                className="search-item"
                role="option"
                aria-selected="false"
                aria-label={`${it.code} ${it.name}（${SEARCH_KIND_LABEL[it.kind]}）`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(it);
                }}
              >
                <span className="num">{it.code}</span>
                <span>{it.name}</span>
                <span className="tag">{SEARCH_KIND_LABEL[it.kind]}</span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}
