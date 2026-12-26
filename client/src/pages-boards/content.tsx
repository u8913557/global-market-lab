// pages-boards/content — P3 自 pages-boards.tsx 拆出（原檔改為 barrel，
// import 路徑不變）；本檔內容為原檔逐字搬移，行為不變。
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api";
import { fmtPct } from "../shared";
import { lazy, Suspense } from "react";
import { qk } from "../query-keys";
import { FactsContent } from "./facts";
import type { FavProps, Ledger } from "./guide";
import { EtfBrowser, QuotesContent } from "./quotes-etf";
import { StrengthBoardContent } from "./strength";

const FactorScreenerContent = lazy(() =>
  import("../factors").then((m) => ({ default: m.FactorScreenerContent })),
);
const StockScreensSection = lazy(() =>
  import("../stock-screens").then((m) => ({ default: m.StockScreensSection })),
);

// ---------------------------------------------------------------------------
// 排行（合併頁：連漲榜／連空榜／事實榜／因子選股／行情／ETF 六個分頁 + 共用說明）—
// 行情 (the old 行情 page) and the ETF browser are tabs here now, and
// the shared 榜單與篩選說明 closes the page.
// ---------------------------------------------------------------------------

const BOARD_TABS = [
  { key: "up", label: "連漲榜" },
  { key: "down", label: "連空榜" },
  { key: "facts", label: "事實榜" },
  { key: "factors", label: "因子選股" },
  { key: "quotes", label: "行情" },
  { key: "etf", label: "ETF" },
] as const;

export type BoardTabKey = (typeof BOARD_TABS)[number]["key"];

const BOARD_TITLES: Record<BoardTabKey, string> = {
  up: "連漲榜",
  down: "連空榜",
  facts: "事實榜",
  factors: "因子選股",
  quotes: "行情",
  etf: "ETF 瀏覽器",
};

/** Mount unit per tab: 連漲／連空 are one StrengthBoardContent
 *  whose mode flips, so they share a unit (and its 市場／檢視
 *  state) instead of mounting two instances. */
type BoardUnit = "strength" | "facts" | "factors" | "quotes" | "etf";

const unitOf = (t: BoardTabKey): BoardUnit =>
  t === "up" || t === "down" ? "strength" : t;

// --- 個股模型榜驗證（獨立區塊，非方法成績） -------------------------------
// Moved out of the 方法1 card (2026-12-11), then from 成績頁 to
// here (2026-12-16 整併）: it validates the 連漲／連空榜， not any
// of the eight prediction methods.
function StockBoardValidation() {
  const boards = useQuery({
    queryKey: qk.stockBoards(),
    queryFn: () => api.getStockBoards({}),
  });
  return (
    <section className="card" aria-label="個股模型榜驗證">
      <h2>個股模型榜驗證（連漲／連空・相對大盤）</h2>
      <p className="sub">本頁連漲／連空榜的歷史回放驗證，不屬於八種預測方法任何一法的成績。</p>
      {boards.isPending ? (
        <p style={{ fontSize: 14 }}>個股驗證資料計算中…</p>
      ) : !boards.data?.ok || !boards.data.validation ? (
        <p style={{ fontSize: 14 }}>
          {boards.data?.message ?? "個股驗證資料暫時無法取得。"}
        </p>
      ) : (
        <>
          <div className="stat-grid">
            <div className="stat">
              <div className="v num">
                {boards.data.validation.upHitRate != null
                  ? `${boards.data.validation.upHitRate}%`
                  : "—"}
              </div>
              <div className="l">
                連漲榜・次日贏過大盤（{boards.data.validation.upSamples} 檔次）
              </div>
            </div>
            <div className="stat">
              <div className="v num">
                {boards.data.validation.downHitRate != null
                  ? `${boards.data.validation.downHitRate}%`
                  : "—"}
              </div>
              <div className="l">
                連空榜・次日輸給大盤（{boards.data.validation.downSamples} 檔次）
              </div>
            </div>
            <div className="stat">
              <div className="v num">
                {fmtPct(boards.data.validation.upAvgExcess)}
              </div>
              <div className="l">連漲榜・平均次日相對漲跌</div>
            </div>
            <div className="stat">
              <div className="v num">
                {fmtPct(boards.data.validation.downAvgExcess)}
              </div>
              <div className="l">連空榜・平均次日相對漲跌</div>
            </div>
          </div>
          <p className="sub">
            驗證方法：以個股模型榜同一套規則回放最近{" "}
            {boards.data.validation.evalDays}{" "}
            個交易日，每日榜單（相對機率排序前段，連漲／連空各前 20
            名）看次一交易日相對加權指數的表現；樣本為檔次合計。
            這是歷史回放；個股層級不做每日定案／初估鎖定，榜單每日依最新收盤重算（市場頁）。
          </p>
        </>
      )}
    </section>
  );
}

export function BoardsContent({
  ledger,
  favs,
  toggleFav,
  tab,
  focusCode,
  focusMarket,
  etfFocusCode,
  etfJump = 0,
  onGoDetail,
}: {
  ledger: Ledger | undefined;
  tab: BoardTabKey;
  focusCode?: string;
  focusMarket?: "listed" | "otc";
  etfFocusCode?: string;
  /** Incremented by the market page footer's BoardGuide shortcut. */
  etfJump?: number;
  onGoDetail?: (code: string) => void;
} & FavProps) {
  // A tab mounts on first visit only, then stays mounted hidden,
  // so switching back neither refetches nor loses the inner
  // switch state. The initial tab may come from an external jump
  // （行情／ETF), not always 連漲榜.
  const [visited, setVisited] = useState<ReadonlySet<BoardUnit>>(
    () => new Set<BoardUnit>([unitOf(tab)]),
  );
  useEffect(() => {
    const unit = unitOf(tab);
    setVisited((v) => (v.has(unit) ? v : new Set(v).add(unit)));
  }, [tab]);
  const activeUnit = unitOf(tab);
  return (
    <>
      <section className="card">
        <h2>{BOARD_TITLES[tab]}</h2>
        {visited.has("strength") && (
          <div
            style={{
              display: activeUnit === "strength" ? undefined : "none",
            }}
          >
            <StrengthBoardContent
              ledger={ledger}
              mode={tab === "down" ? "down" : "up"}
              favs={favs}
              toggleFav={toggleFav}
            />
          </div>
        )}
        {visited.has("facts") && (
          <div
            style={{ display: activeUnit === "facts" ? undefined : "none" }}
          >
            <FactsContent ledger={ledger} favs={favs} toggleFav={toggleFav} />
          </div>
        )}
        {visited.has("factors") && (
          <div
            style={{
              display: activeUnit === "factors" ? undefined : "none",
            }}
          >
            <Suspense fallback={<p className="sub">因子選股載入中…</p>}>
              <FactorScreenerContent />
            </Suspense>
          </div>
        )}
        {visited.has("quotes") && (
          <div
            style={{ display: activeUnit === "quotes" ? undefined : "none" }}
          >
            <QuotesContent
              favs={favs}
              toggleFav={toggleFav}
              focusCode={focusCode}
              focusMarket={focusMarket}
              onGoDetail={onGoDetail}
            />
          </div>
        )}
        {visited.has("etf") && (
          <div style={{ display: activeUnit === "etf" ? undefined : "none" }}>
            <EtfBrowser
              favs={favs}
              toggleFav={toggleFav}
              focusCode={etfFocusCode}
              jumpToScreen={etfJump}
              onGoDetail={onGoDetail}
            />
          </div>
        )}
      </section>
      {/* 個股模型榜驗證 (moved from 成績頁 2026-12-16): it validates
          the 連漲／連空榜 above, so it sits under those two groups
          only — same getStockBoards query/cache as the boards. */}
      {activeUnit === "strength" && <StockBoardValidation />}
      {/* 選股篩選流程 (2026-12-13): four fact screens beside the
          事實榜 — shown with the facts tab only, each screen its
          own card below the board. */}
      {tab === "facts" && (
        <Suspense
          fallback={
            <section className="card" aria-label="選股篩選流程載入中">
              <p style={{ fontSize: 14 }}>選股篩選流程載入中…</p>
            </section>
          }
        >
          <StockScreensSection />
        </Suspense>
      )}
    </>
  );
}
