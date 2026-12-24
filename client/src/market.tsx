// 市場頁 (2026-12-16 方案二整併）: the former 排行 page (six
// groups) and 板塊 page (three groups) merge into one page with
// functional groups behind one sticky button bar. The most
// used groups （連漲榜／事實榜／台股板塊） sit first so they are
// visible without scrolling the bar on a phone. Merging is
// navigation only: each group keeps its content, numbers and data
// source, and queries still run per group on first open
// (getStockBoards family vs getSectorRotation family never load
// together on first paint). A family mounts on first visit and
// stays mounted hidden afterwards, so switching back neither
// refetches nor loses inner switch state. The two former page
// footers （榜單與篩選說明 BoardGuide + 板塊說明 SectorGuide) are
// consolidated at this page's foot, both collapsed by default.
import { useEffect, useRef, useState } from "react";
import type { ApiResponse } from "./api";
import type { api } from "./api";
import { BoardGuide, BoardsContent, type BoardTabKey } from "./pages-boards";
import { SectorGuide, SectorsContent, type SectorGroupKey } from "./sectors";
import { TaiexMarketContent } from "./taiex-market";
import { InstRadarContent } from "./inst-radar";

type Ledger = ApiResponse<typeof api, "getLedger">;

export const MARKET_GROUPS = [
  { key: "taiex", label: "大盤" },
  { key: "up", label: "連漲榜" },
  { key: "facts", label: "事實榜" },
  { key: "twSectors", label: "台股板塊" },
  { key: "down", label: "連空榜" },
  { key: "factors", label: "因子選股" },
  { key: "quotes", label: "行情" },
  { key: "etf", label: "ETF" },
  { key: "flow", label: "資金流向" },
  { key: "radar", label: "資金雷達" },
  { key: "usSectors", label: "美股板塊" },
] as const;

export type MarketGroupKey = (typeof MARKET_GROUPS)[number]["key"];

const SECTOR_GROUP_OF: Partial<Record<MarketGroupKey, SectorGroupKey>> = {
  twSectors: "tw",
  flow: "flow",
  usSectors: "us",
};

export function MarketPage({
  ledger,
  favs,
  toggleFav,
  group,
  onGroupChange,
  focusCode,
  focusMarket,
  etfFocusCode,
  onGoDetail,
  guideOpenPending = false,
  onGuideOpenConsumed,
}: {
  ledger: Ledger | undefined;
  favs: Set<string>;
  toggleFav: (code: string) => void;
  group: MarketGroupKey;
  onGroupChange: (group: MarketGroupKey) => void;
  focusCode?: string;
  focusMarket?: "listed" | "otc";
  etfFocusCode?: string;
  onGoDetail?: (code: string) => void;
  /** Pending 「看模型說明」 intent from App, forwarded to
   *  BoardGuide; see BoardGuide's openPending. */
  guideOpenPending?: boolean;
  onGuideOpenConsumed?: () => void;
}) {
  const [etfJump, setEtfJump] = useState(0);
  const sectorGroup = SECTOR_GROUP_OF[group];
  // 大盤 (2026-12-21) is a third family beside boards/sectors:
  // 加權分時主圖 + W/M 型態回放驗證. 資金雷達 (2026-12-23) is a
  // fourth family: 三大法人四象限泡泡圖 over 30 thematic sectors.
  const family =
    group === "taiex"
      ? "taiex"
      : group === "radar"
        ? "radar"
        : sectorGroup
          ? "sectors"
          : "boards";
  // Families mount on first visit only (see header note); the
  // initial group may come from an external jump （行情／ETF／
  // 台股板塊）, not always 連漲榜.
  const [visited, setVisited] = useState<ReadonlySet<string>>(
    () => new Set([family]),
  );
  useEffect(() => {
    setVisited((v) => (v.has(family) ? v : new Set(v).add(family)));
  }, [family]);
  const groupBarRef = useRef<HTMLElement | null>(null);
  const selectGroup = (key: MarketGroupKey) => {
    onGroupChange(key);
    // If the button bar is already stuck to the top (the reader
    // scrolled deep into the previous group), align the new
    // group's top under it instead of leaving the viewport
    // stranded mid-page; near the top, leave the scroll untouched.
    const bar = groupBarRef.current;
    if (!bar) return;
    const stickyTop = Number.parseFloat(getComputedStyle(bar).top) || 0;
    const target =
      bar.getBoundingClientRect().top + window.scrollY - stickyTop;
    if (window.scrollY > target) window.scrollTo({ top: target });
  };
  // Last board tab shown, so the hidden BoardsContent keeps its
  // tab (and visited units) while a sector group is showing.
  const [lastBoardTab, setLastBoardTab] = useState<BoardTabKey>(
    family === "boards" ? (group as BoardTabKey) : "up",
  );
  useEffect(() => {
    if (family === "boards") setLastBoardTab(group as BoardTabKey);
  }, [group, family]);
  const [lastSectorGroup, setLastSectorGroup] =
    useState<SectorGroupKey>("tw");
  useEffect(() => {
    if (sectorGroup) setLastSectorGroup(sectorGroup);
  }, [sectorGroup]);

  return (
    <div className="wrap">
      {/* Functional group switcher: sticky under the top bar so it
          stays reachable while scrolling; horizontally scrollable
          on phones. The consolidated guides below never switch. */}
      <nav
        className="boards-groupbar"
        aria-label="市場頁分類"
        ref={groupBarRef}
      >
        {MARKET_GROUPS.map((g) => (
          <button
            key={g.key}
            type="button"
            className={group === g.key ? "on" : ""}
            aria-pressed={group === g.key}
            onClick={() => selectGroup(g.key)}
          >
            {g.label}
          </button>
        ))}
      </nav>
      {visited.has("taiex") && (
        <div style={{ display: family === "taiex" ? undefined : "none" }}>
          <TaiexMarketContent />
        </div>
      )}
      {visited.has("boards") && (
        <div style={{ display: family === "boards" ? undefined : "none" }}>
          <BoardsContent
            ledger={ledger}
            favs={favs}
            toggleFav={toggleFav}
            tab={family === "boards" ? (group as BoardTabKey) : lastBoardTab}
            focusCode={focusCode}
            focusMarket={focusMarket}
            etfFocusCode={etfFocusCode}
            etfJump={etfJump}
            onGoDetail={onGoDetail}
          />
        </div>
      )}
      {visited.has("radar") && (
        <div style={{ display: family === "radar" ? undefined : "none" }}>
          <InstRadarContent />
        </div>
      )}
      {visited.has("sectors") && (
        <div style={{ display: family === "sectors" ? undefined : "none" }}>
          <SectorsContent group={sectorGroup ?? lastSectorGroup} />
        </div>
      )}
      {/* Consolidated page footer: the former 排行 guide and 板塊
          guide, both collapsed, in one place. */}
      <BoardGuide
        onGoShortScreen={() => {
          selectGroup("etf");
          setEtfJump((n) => n + 1);
        }}
        openPending={guideOpenPending}
        onOpenConsumed={onGuideOpenConsumed}
      />
      <SectorGuide />
    </div>
  );
}
