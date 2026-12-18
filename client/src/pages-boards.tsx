// 市場頁排行組 module (boards / facts / quotes / ETF browser + the
// shared BoardGuide). 2026-12-16 整併：排行＋板塊合併為市場頁，
// 本檔提供 BoardsContent（六組內容）與 BoardGuide，市場頁的
// 九組按鈕列在 market.tsx；個股模型榜驗證自成績頁移入連漲／
// 連空組下方（它驗證的正是這兩張榜）。
//
// 2026-12-12 功能分類按鈕切換 (same pattern as 今日／持股／觀察名單／
// 板塊／行事曆／成績／日報／回測／模擬交易）: the six tabs （連漲榜／
// 連空榜／事實榜／因子選股／行情／ETF) move out of the card into the
// sticky category button bar under the top bar, so it stays
// reachable while scrolling and scrolls horizontally on phones.
// Group contents are unchanged — each tab keeps its own second
// switch layer （市場／檢視／排行／類別 etc.) and the collapsed
// 榜單與篩選說明 card stays resident below. A tab mounts on first
// visit only and stays mounted hidden afterwards, so switching
// back neither refetches nor loses the inner switch state;
// 連漲／連空 share one StrengthBoardContent instance (mode flips)
// exactly as before, keeping their 市場／檢視 choices across the
// up/down switch. Grouping changes presentation only, never
// numbers or content.
import {
Fragment,
useEffect,
useMemo,
useRef,
useState,
type ReactNode,
} from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import {
FavStar,
MoverRow,
PageLink,
UsLightTag,
WeeklyForecastCell,
XRow,
arrow,
chgCls,
fmtInt,
fmtPct,
fmtPrice,
fmtSigned,
fmtUsdValue,
fmtYiSigned2,
type Mover
} from "./shared";
import { WATCHLIST } from "./data";
import { lazy, Suspense } from "react";
const FactorScreenerContent = lazy(() =>
  import("./factors").then((m) => ({ default: m.FactorScreenerContent })),
);
const StockScreensSection = lazy(() =>
  import("./stock-screens").then((m) => ({ default: m.StockScreensSection })),
);

type Ledger = ApiResponse<typeof api, "getLedger">;
type FavProps = { favs: Set<string>; toggleFav: (code: string) => void };

/** A switch row with a small visible group label, so the two switch
 *  layers on this page （市場 vs 榜單／排序／類別） are distinguishable
 *  at a glance instead of looking identical. */
export function LabeledSeg({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
      <span className="seg-lab" aria-hidden="true">
        {label}
      </span>
      <div>{children}</div>
    </div>
  );
}

export function BoardGuide({
  onGoShortScreen,
  openPending = false,
  onOpenConsumed,
}: {
  onGoShortScreen: () => void;
  /** Pending 「看模型說明」 intent from App: while true, expand and
   *  scroll here as soon as this guide is mounted, then report
   *  consumption so the intent is cleared. */
  openPending?: boolean;
  onOpenConsumed?: () => void;
}) {
  // Collapsed by default: the full definitions live here exactly
  // once, and each board above keeps only a one-line pointer. The
  // 深入區's 「看模型說明」 link records a pending intent in App
  // (passed down as openPending) so following it lands on the
  // expanded guide whenever this page mounts — no fixed delay and
  // no one-shot event for a not-yet-mounted listener to miss. The
  // manual 展開／收合 button below is unaffected.
  const [open, setOpen] = useState(false);
  const sectionRef = useRef<HTMLElement | null>(null);
  // Latest consumption callback without making it an effect
  // dependency: App passes an inline closure, and re-running the
  // effect on its identity change would cancel the pending frame.
  const onOpenConsumedRef = useRef(onOpenConsumed);
  onOpenConsumedRef.current = onOpenConsumed;
  useEffect(() => {
    if (!openPending) return;
    setOpen(true);
    // Expand, then keep the guide aligned while the board above it
    // is still loading: that content grows after mount and would
    // push the guide far below wherever a single scroll landed.
    // Re-aim on every layout resize of the page container until
    // the layout has been stable for a few seconds (or a generous
    // cap), and stop at once if the reader touches, wheels or
    // keys — their scroll wins. The intent is reported consumed
    // when aiming stops, so clearing it in App cannot cancel the
    // aiming session halfway.
    const section = sectionRef.current;
    let stopped = false;
    let stableTimer: number | undefined;
    let capTimer: number | undefined;
    const stop = (consume: boolean) => {
      if (stopped) return;
      stopped = true;
      observer.disconnect();
      window.clearTimeout(stableTimer);
      window.clearTimeout(capTimer);
      window.removeEventListener("touchstart", cancel);
      window.removeEventListener("pointerdown", cancel);
      window.removeEventListener("wheel", cancel);
      window.removeEventListener("keydown", cancel);
      if (consume) onOpenConsumedRef.current?.();
    };
    const cancel = () => stop(true);
    const scheduleStop = () => {
      window.clearTimeout(stableTimer);
      stableTimer = window.setTimeout(cancel, 3000);
    };
    const observer = new ResizeObserver(() => {
      if (stopped) return;
      section?.scrollIntoView({ behavior: "auto" });
      scheduleStop();
    });
    if (section?.parentElement) observer.observe(section.parentElement);
    window.addEventListener("touchstart", cancel, { passive: true });
    window.addEventListener("pointerdown", cancel);
    window.addEventListener("wheel", cancel, { passive: true });
    window.addEventListener("keydown", cancel);
    // First scroll after the expansion has painted (next frame,
    // not a guessed delay).
    const raf = window.requestAnimationFrame(() => {
      if (stopped) return;
      section?.scrollIntoView({ behavior: "smooth" });
      scheduleStop();
    });
    capTimer = window.setTimeout(cancel, 15000);
    return () => {
      window.cancelAnimationFrame(raf);
      // Unmounting mid-aim does not consume the intent: if this
      // guide mounts again with it still pending, it re-runs.
      stop(false);
    };
  }, [openPending]);
  return (
    <section
      className="card"
      id="board-guide"
      aria-label="榜單與篩選說明"
      ref={sectionRef}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 10,
          flexWrap: "wrap",
        }}
      >
        <h2 style={{ margin: 0 }}>榜單與篩選說明</h2>
        <button
          type="button"
          className="refresh-btn"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? "收合說明 ▴" : "展開說明 ▾"}
        </button>
      </div>
      <p className="sub">
        各榜與篩選的定義集中在這一節；名單由公開資料即時計算，只整理事實與公開方法，不是推薦。
      </p>
      {open && (
        <>
      <p className="sub">
        名單來源為公開資料（證交所／櫃買中心每日行情、法人買賣超、ETF
        基本資料）；這裡只整理事實與公開的篩選方法，不保證會漲；
        投資前請衡量自己的資金與風險。
      </p>
      <h3>三個榜怎麼看</h3>
      <ul className="plain">
        <li>
          <b>連漲榜</b>：連續上漲且次日上漲機率最高的個股模型榜（本站自訂模型，方法見下方），不代表一定上漲。
        </li>
        <li>
          <b>連空榜</b>：連續下跌且機率最低的提醒榜，給持有者留意風險用，不是放空建議。
        </li>
        <li>
          <b>事實榜</b>：純事實排行（漲跌幅、成交量、成交金額、法人連買連賣、法人買超金額、融資增減、低本益比、高殖利率、月營收年增、一年新高新低），不做任何預測。估值榜（低本益比／高殖利率）用證交所 BWIBBU、僅上市普通股（ETF 不在 BWIBBU 內）；融資增減用證交所 MI_MARGN（上市增加／減少各前 10 名，上櫃維持櫃買中心融資大增榜）；月營收年增用證交所 t187ap05_L（資料年月與出表日期標在榜上）。三榜資料存本站資料庫、歷史背景回補，進度顯示在榜下方。法人買超金額榜以證交所 T86（上市）與櫃買中心三大法人買賣明細（上櫃）最新已公布交易日的外資＋投信買賣超股數 × 當日收盤價換算億元，合併排前 10 名；T86 為盤後公布，榜上會標明資料日期。事實榜下方另有選股篩選流程四張卡（價值／成長／品質／主題掃描），用同一批事實數據與板塊資金流向，門檻與排除條件寫在各卡上，只產候選名單、不寫買賣建議；候選可加入觀察名單，加入後去論點卡建立論點。
        </li>
      </ul>
      <h3 style={{ marginTop: 16 }}>個股模型（連漲／連空／明日偏漲 ETF 共用）</h3>
      <p style={{ fontSize: 14 }}>
        模型：個股近 40 日上漲比例為基礎機率，5 日動能（每 +1% 加 1.5
        點、上限 ±6）與月線乖離（每 +1% 加 1 點、上限
        ±5）調整；權重自訂並公開，與大盤模型同一套方法。次日上漲機率 ≥55%
        記偏漲、≤45% 記偏跌、其餘持平。機率是模型估計，不是保證。
      </p>
      <h3 style={{ marginTop: 16 }}>美股版（連漲／連空／排行／因子選股）</h3>
      <p style={{ fontSize: 14 }}>
        連漲榜／連空榜與事實榜的市場切換都有「美股」：範圍是觀察名單的 14 檔美股，
        資料為 Yahoo Finance 日線（美元）。連漲／連空用同一套個股模型（近 40
        日上漲比例＋5 日動能＋月線乖離，門檻 55／45），驗證基準改用 S&P
        500（^GSPC）。事實榜美股版只做漲幅／跌幅／成交量／成交金額（＝成交量
        × 收盤價，美元）／一年新高／新低；連買／連賣與融資沒有美股法人與融資資料來源，不做。
        每行附訊號燈（與觀察名單同一套燈號引擎）與方法6・下週預測（週期望值）為附加欄。
        因子選股美股版是縮減版：只做動能／波動／技術面三個家族（Yahoo
        日線與本站指標工廠計算），價值／品質／成長／新聞情緒沒有美股來源，不做。
      </p>
      <h3 style={{ marginTop: 16 }}>長期篩選（ETF）</h3>
      <p style={{ fontSize: 14 }}>
        篩選想法：先看流動性（近 20 日平均成交金額，金額大代表買賣容易）、再看規模與期間漲跌、最大跌幅
        （回檔時跌多深）。規模為估算值：發行單位數（證交所 ETF 基本資料）× 最新收盤價；
        ETF 殖利率方面，證交所殖利率彙總僅含個股、不含 ETF，官方無 ETF 殖利率彙總來源，故不列該欄；
        折溢價需逐檔淨值，官方同樣無彙總來源，也不在 ETF 瀏覽器列出，不以他欄冒充。
        篩選結果在上方 ETF 分頁的「長期篩選」。
      </p>
      <h3 style={{ marginTop: 16 }}>短期篩選（個股・四項條件）</h3>
      <ul className="plain">
        <li>外資或投信連續買超 ≥ 3 天</li>
        <li>股價站上月線（20 日均線）與季線（60 日均線）</li>
        <li>近 20 日平均成交金額 ≥ 5,000 萬元</li>
        <li>股價 ≥ 10 元</li>
      </ul>
      <p style={{ fontSize: 14 }}>
        資料來源：證交所 T86／櫃買法人日報與每日行情。條件本身只是觀察起點，勝率仍在驗證中，不要當成買進保證。
      </p>
      <p style={{ marginTop: 6 }}>
        <PageLink label="看短期篩選結果 → ETF 分頁" onClick={onGoShortScreen} />
      </p>
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// 連漲榜 / 連空榜（相對強弱訊號試算）
// ---------------------------------------------------------------------------

type BoardRowData = ApiResponse<typeof api, "getStockBoards">["up"][number];

function BoardRow({
  r,
  rank,
  mode,
  indexPct,
  favs,
  toggleFav,
}: {
  r: BoardRowData;
  rank: number;
  mode: "up" | "down";
  indexPct?: number | null;
} & FavProps) {
  const streak = mode === "up" ? r.streakUp : r.streakDown;
  return (
    <XRow
      head={
        <>
          <span className={`rank-no ${mode === "up" ? "hot" : "cold"}`}>
            {rank}
          </span>
          <span>
            <span className="stk-name">{r.name}</span>{" "}
            <span className="stk-code">
              {r.code}・{r.market === "listed" ? "上市" : "上櫃"}
            </span>
          </span>
          <span className="stk-right">
            <span className="p num">{fmtPrice(r.close)}</span>
            <br />
            <span className={`c num ${chgCls(r.changePct)}`}>
              {arrow(r.changePct)}
              {fmtPct(r.changePct)}
            </span>
          </span>
          <FavStar code={r.code} favs={favs} toggle={toggleFav} />
        </>
      }
    >
      <table className="mini">
        <tbody>
          <tr>
            <th>次日上漲機率（模型）</th>
            <td className="r num">
              <b>{r.probability.toFixed(1)}%</b>
            </td>
            <th>{mode === "up" ? "連續上漲" : "連續下跌"}</th>
            <td className="r num">{streak} 天</td>
          </tr>
          {indexPct != null && (
            <tr>
              <th>相對大盤</th>
              <td className={`r num ${chgCls(r.changePct - indexPct)}`} colSpan={3}>
                {fmtPct(r.changePct - indexPct)}
                （個股漲跌幅 − 加權指數漲跌幅）
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </XRow>
  );
}

type UsBoardsData = ApiResponse<typeof api, "getUsBoards">;
type UsStreakRowData = UsBoardsData["up"][number];
type UsFactRowData = UsBoardsData["facts"][number];

function UsBoardRow({
  r,
  rank,
  mode,
  benchmarkPct,
}: {
  r: UsStreakRowData;
  rank: number;
  mode: "up" | "down";
  benchmarkPct?: number | null;
}) {
  const streak = mode === "up" ? r.streakUp : r.streakDown;
  return (
    <XRow
      head={
        <>
          <span className={`rank-no ${mode === "up" ? "hot" : "cold"}`}>
            {rank}
          </span>
          <span>
            <span className="stk-name">{r.name}</span>{" "}
            <span className="stk-code">{r.symbol}・美股</span>
          </span>
          <span className="stk-right">
            <span className="p num">{fmtPrice(r.close)}</span>
            <br />
            <span className={`c num ${chgCls(r.changePct)}`}>
              {arrow(r.changePct)}
              {fmtPct(r.changePct)}
            </span>
          </span>
        </>
      }
    >
      <table className="mini">
        <tbody>
          <tr>
            <th>次日上漲機率（模型）</th>
            <td className="r num">
              <b>{r.probability.toFixed(1)}%</b>
            </td>
            <th>{mode === "up" ? "連續上漲" : "連續下跌"}</th>
            <td className="r num">{streak} 天</td>
          </tr>
          {benchmarkPct != null && (
            <tr>
              <th>相對 S&P 500</th>
              <td
                className={`r num ${chgCls(r.changePct - benchmarkPct)}`}
                colSpan={3}
              >
                {fmtPct(r.changePct - benchmarkPct)}
                （個股漲跌幅 − S&P 500 漲跌幅）
              </td>
            </tr>
          )}
          <tr>
            <th>訊號燈</th>
            <td className="r">
              <UsLightTag light={r.light} date={r.lightDate} />
            </td>
            <th>下週預測（方法6）</th>
            <td className="r">
              <WeeklyForecastCell entry={r.weekly} small />
            </td>
          </tr>
        </tbody>
      </table>
    </XRow>
  );
}

function UsStrengthContent({ mode }: { mode: "up" | "down" }) {
  const [tab, setTab] = useState<"signal" | "progress">("signal");
  const query = useQuery({
    queryKey: ["us-boards"],
    queryFn: () => api.getUsBoards({}),
  });
  const boards = query.data;
  const rows = boards?.ok ? (mode === "up" ? boards.up : boards.down) : [];
  const v = boards?.validation ?? null;

  return (
    <>
      <p className="sub">
        {mode === "up"
          ? "美股 14 檔中連續上漲 ≥ 2 天者，依同一套模型估計的次日上漲機率排序；機率高不代表一定上漲"
          : "美股 14 檔中連續下跌 ≥ 2 天者，依模型次日上漲機率由低到高排序，提醒持有者留意，非放空建議"}
      </p>
      <LabeledSeg label="檢視">
        <div className="seg" role="group" aria-label="榜單分頁">
          <button
            type="button"
            className={tab === "signal" ? "on" : ""}
            onClick={() => setTab("signal")}
          >
            {mode === "up" ? "連漲模型榜" : "連空模型榜"}
          </button>
          <button
            type="button"
            className={tab === "progress" ? "on" : ""}
            onClick={() => setTab("progress")}
          >
            驗證進度
          </button>
        </div>
      </LabeledSeg>
      {tab === "progress" ? (
        query.isPending ? (
          <p style={{ fontSize: 14 }}>驗證資料計算中…</p>
        ) : !boards?.ok || !v ? (
          <p style={{ fontSize: 14 }}>
            {boards?.message ?? "驗證資料暫時無法取得。"}
          </p>
        ) : (
          <>
            <p style={{ fontSize: 14 }}>
              以同一套規則回放最近 {v.evalDays} 個交易日：每日收盤後選出當時的{" "}
              {mode === "up" ? "連漲榜" : "連空榜"}（14 檔美股全體），看次一交易日
              {mode === "up"
                ? "漲跌幅是否贏過 S&P 500"
                : "漲跌幅是否輸給 S&P 500"}
              。
            </p>
            <div className="stat-grid">
              <div className="stat">
                <div className="v num">
                  {mode === "up" ? v.upSamples : v.downSamples}
                </div>
                <div className="l">驗證樣本（檔次）</div>
              </div>
              <div className="stat">
                <div className="v num">
                  {(mode === "up" ? v.upHitRate : v.downHitRate) != null
                    ? `${mode === "up" ? v.upHitRate : v.downHitRate}%`
                    : "—"}
                </div>
                <div className="l">
                  {mode === "up" ? "次日贏過 S&P 500 比例" : "次日輸給 S&P 500 比例"}
                </div>
              </div>
              <div className="stat">
                <div className="v num">
                  {(mode === "up" ? v.upAvgExcess : v.downAvgExcess) != null
                    ? fmtPct(mode === "up" ? v.upAvgExcess : v.downAvgExcess)
                    : "—"}
                </div>
                <div className="l">平均次日相對 S&P 500 漲跌</div>
              </div>
              <div className="stat">
                <div className="v num">{v.evalDays}</div>
                <div className="l">回放交易日</div>
              </div>
            </div>
            <p className="sub">
              樣本為「榜上個股 × 次日」的檔次合計；相對大盤以 S&P 500（^GSPC）同日漲跌幅為基準。
              美股只有 14 檔，樣本數遠小於台股全市場榜，命中率波動大，只供對照。這是歷史回放驗證，不是未來保證。
            </p>
          </>
        )
      ) : query.isPending ? (
        <p style={{ fontSize: 14 }}>
          模型榜計算中…（抓取 14 檔美股近一年日線，首次計算較久）
        </p>
      ) : !boards?.ok ? (
        <p style={{ fontSize: 14 }}>
          {boards?.message ?? "模型榜暫時無法取得，請稍後重新整理。"}
        </p>
      ) : (
        <>
          <p className="sub">
            資料日期：{boards.tradeDate}（美東）・以近 {boards.sessionsUsed}{" "}
            個交易日日線計算（Yahoo Finance 日線，美元）・共 {rows.length} 檔入榜
          </p>
          {rows.length === 0 ? (
            <p style={{ fontSize: 14 }}>
              目前 14 檔美股中沒有連續{mode === "up" ? "上漲" : "下跌"} ≥ 2
              天且資料足夠的個股。
            </p>
          ) : (
            <>
              {rows.map((r, i) => (
                <UsBoardRow
                  key={r.symbol}
                  r={r}
                  rank={i + 1}
                  mode={mode}
                  benchmarkPct={boards.benchmarkChangePct}
                />
              ))}
              <p className="sub" style={{ marginTop: 8 }}>
                模型方法見本頁下方「榜單與篩選說明」；機率是模型估計，不是保證。燈號逐條條件見觀察名單頁。
              </p>
            </>
          )}
        </>
      )}
    </>
  );
}

function StrengthBoardContent({
  ledger,
  mode,
  favs,
  toggleFav,
}: {
  ledger: Ledger | undefined;
  mode: "up" | "down";
} & FavProps) {
  const [tab, setTab] = useState<"signal" | "progress">("signal");
  const query = useQuery({
    queryKey: ["stock-boards"],
    queryFn: () => api.getStockBoards({}),
    staleTime: 5 * 60 * 1000,
    placeholderData: keepPreviousData,
  });
  const boards = query.data;
  const rows = boards?.ok ? (mode === "up" ? boards.up : boards.down) : [];
  const v = boards?.validation ?? null;
  const indexPct = ledger?.indexQuote?.changePct ?? null;
  const [bmkt, setBmkt] = useState<"tw" | "us">("tw");
  const marketSeg = (
    <LabeledSeg label="市場">
      <div className="seg" role="group" aria-label="市場切換">
        <button
          type="button"
          className={bmkt === "tw" ? "on" : ""}
          aria-pressed={bmkt === "tw"}
          onClick={() => setBmkt("tw")}
        >
          台股
        </button>
        <button
          type="button"
          className={bmkt === "us" ? "on" : ""}
          aria-pressed={bmkt === "us"}
          onClick={() => setBmkt("us")}
        >
          美股
        </button>
      </div>
    </LabeledSeg>
  );
  if (bmkt === "us") {
    return (
      <>
        {marketSeg}
        <UsStrengthContent mode={mode} />
      </>
    );
  }

  return (
    <>
      {marketSeg}
      <p className="sub">
        {mode === "up"
          ? "連續上漲 ≥ 2 天的個股，依本站模型估計的次日上漲機率排序；機率高不代表一定上漲"
          : "連續下跌 ≥ 2 天的個股，依模型次日上漲機率由低到高排序，提醒持有者留意，非放空建議"}
      </p>
        <LabeledSeg label="檢視">
          <div className="seg" role="group" aria-label="榜單分頁">
            <button
              type="button"
              className={tab === "signal" ? "on" : ""}
              onClick={() => setTab("signal")}
            >
              {mode === "up" ? "連漲模型榜" : "連空模型榜"}
            </button>
            <button
              type="button"
              className={tab === "progress" ? "on" : ""}
              onClick={() => setTab("progress")}
            >
              驗證進度
            </button>
          </div>
        </LabeledSeg>
        {tab === "progress" ? (
          query.isPending ? (
            <p style={{ fontSize: 14 }}>驗證資料計算中…</p>
          ) : !boards?.ok || !v ? (
            <p style={{ fontSize: 14 }}>
              {boards?.message ?? "驗證資料暫時無法取得。"}
            </p>
          ) : (
            <>
              <p style={{ fontSize: 14 }}>
                以同一套規則回放最近 {v.evalDays} 個交易日：每日收盤後選出當時的{" "}
                {mode === "up" ? "連漲榜" : "連空榜"}前 20 名，看次一交易日
                {mode === "up"
                  ? "漲跌幅是否贏過加權指數"
                  : "漲跌幅是否輸給加權指數"}
                。
              </p>
              <div className="stat-grid">
                <div className="stat">
                  <div className="v num">
                    {mode === "up" ? v.upSamples : v.downSamples}
                  </div>
                  <div className="l">驗證樣本（檔次）</div>
                </div>
                <div className="stat">
                  <div className="v num">
                    {(mode === "up" ? v.upHitRate : v.downHitRate) != null
                      ? `${mode === "up" ? v.upHitRate : v.downHitRate}%`
                      : "—"}
                  </div>
                  <div className="l">
                    {mode === "up" ? "次日贏過大盤比例" : "次日輸給大盤比例"}
                  </div>
                </div>
                <div className="stat">
                  <div className="v num">
                    {(mode === "up" ? v.upAvgExcess : v.downAvgExcess) != null
                      ? fmtPct(mode === "up" ? v.upAvgExcess : v.downAvgExcess)
                      : "—"}
                  </div>
                  <div className="l">平均次日相對大盤漲跌</div>
                </div>
                <div className="stat">
                  <div className="v num">{v.evalDays}</div>
                  <div className="l">回放交易日</div>
                </div>
              </div>
              <p className="sub">
                樣本為「榜上個股 × 次日」的檔次合計；相對大盤以加權指數同日漲跌幅為基準
                （上櫃個股亦同）。這是歷史回放驗證，不是未來保證；實際每日榜單自上線日起逐日累積。
              </p>
            </>
          )
        ) : query.isPending ? (
          <p style={{ fontSize: 14 }}>
            模型榜計算中…（彙整近 66 個交易日全市場逐檔行情，首次計算較久）
          </p>
        ) : !boards?.ok ? (
          <p style={{ fontSize: 14 }}>
            {boards?.message ?? "模型榜暫時無法取得，請稍後重新整理。"}
          </p>
        ) : (
          <>
            <p className="sub">
              資料日期：{boards.tradeDate}・以近 {boards.sessionsUsed}{" "}
              個交易日全市場逐檔收盤計算（證交所 MI_INDEX／櫃買中心每日收盤行情）・共{" "}
              {rows.length} 檔入榜
            </p>
            {rows.length === 0 ? (
              <p style={{ fontSize: 14 }}>
                目前沒有連續{mode === "up" ? "上漲" : "下跌"} ≥ 2
                天且資料足夠的個股。
              </p>
            ) : (
              <>
                {rows.map((r, i) => (
                  <BoardRow
                    key={`${r.market}-${r.code}`}
                    r={r}
                    rank={i + 1}
                    mode={mode}
                    indexPct={indexPct}
                    favs={favs}
                    toggleFav={toggleFav}
                  />
                ))}
                <p className="sub" style={{ marginTop: 8 }}>
                  模型方法見本頁下方「榜單與篩選說明」；機率是模型估計，不是保證。
                </p>
              </>
            )}
          </>
        )}
    </>
  );
}

// ---------------------------------------------------------------------------
// 排行（純事實榜）
// ---------------------------------------------------------------------------

const FACT_TABS = [
  { key: "up", label: "漲幅" },
  { key: "down", label: "跌幅" },
  { key: "volume", label: "成交量" },
  { key: "value", label: "成交金額" },
  { key: "netbuy", label: "連買" },
  { key: "netsell", label: "連賣" },
  { key: "buyamt", label: "法人買超金額" },
  { key: "margin", label: "融資增減" },
  { key: "lowpe", label: "低本益比" },
  { key: "yield", label: "高殖利率" },
  { key: "revenue", label: "月營收年增" },
  { key: "high52", label: "創一年新高" },
  { key: "low52", label: "創一年新低" },
] as const;

type InstRowData = ApiResponse<typeof api, "getInstBoards">["netBuy"][number];
type InstBuyRowData = ApiResponse<typeof api, "getInstBoards">["topBuy"][number];
type MarginRowData = ApiResponse<typeof api, "getInstBoards">["marginUp"][number];

type YearRowData = ApiResponse<typeof api, "getYearBoards">["highs"][number];

function UsFactRow({
  r,
  rank,
  tab,
}: {
  r: UsFactRowData;
  rank: number;
  tab: string;
}) {
  const headMetric =
    tab === "volume"
      ? r.volume != null
        ? `${fmtInt(r.volume)} 股`
        : "—"
      : tab === "value"
        ? fmtUsdValue(r.valueUsd)
        : fmtPrice(r.close);
  const rankCls =
    tab === "down" || tab === "low52"
      ? "cold"
      : tab === "volume" || tab === "value"
        ? ""
        : "hot";
  return (
    <XRow
      head={
        <>
          <span className={`rank-no ${rankCls}`}>{rank}</span>
          <span>
            <span className="stk-name">{r.name}</span>{" "}
            <span className="stk-code">{r.symbol}・美股</span>
          </span>
          <span className="stk-right">
            <span className="p num">{headMetric}</span>
            <br />
            <span className={`c num ${chgCls(r.changePct)}`}>
              {arrow(r.changePct)}
              {fmtPct(r.changePct)}
            </span>
          </span>
        </>
      }
    >
      <table className="mini">
        <tbody>
          <tr>
            <th>一年最高／最低</th>
            <td className="r num" colSpan={3}>
              {r.yearHigh != null ? fmtPrice(r.yearHigh) : "—"}／
              {r.yearLow != null ? fmtPrice(r.yearLow) : "—"}
              {r.isYearHigh ? (
                <span className="tag bad" style={{ marginLeft: 6 }}>
                  收盤創一年新高
                </span>
              ) : null}
              {r.isYearLow ? (
                <span className="tag good" style={{ marginLeft: 6 }}>
                  收盤創一年新低
                </span>
              ) : null}
            </td>
          </tr>
          <tr>
            <th>訊號燈</th>
            <td className="r">
              <UsLightTag light={r.light} date={r.lightDate} />
            </td>
            <th>下週預測（方法6）</th>
            <td className="r">
              <WeeklyForecastCell entry={r.weekly} small />
            </td>
          </tr>
        </tbody>
      </table>
    </XRow>
  );
}

function UsFactsContent({ tab }: { tab: string }) {
  const query = useQuery({
    queryKey: ["us-boards"],
    queryFn: () => api.getUsBoards({}),
  });
  const data = query.data;
  if (query.isPending) {
    return (
      <p style={{ fontSize: 14 }}>
        美股排行計算中…（抓取 14 檔美股近一年日線，首次計算較久）
      </p>
    );
  }
  if (!data?.ok) {
    return (
      <p style={{ fontSize: 14 }}>
        {data?.message ?? "美股排行暫時無法取得，請稍後重新整理。"}
      </p>
    );
  }
  const facts = data.facts;
  const rows =
    tab === "up"
      ? [...facts].sort((a, b) => b.changePct - a.changePct)
      : tab === "down"
        ? [...facts].sort((a, b) => a.changePct - b.changePct)
        : tab === "volume"
          ? [...facts].sort((a, b) => (b.volume ?? -1) - (a.volume ?? -1))
          : tab === "value"
            ? [...facts].sort((a, b) => (b.valueUsd ?? -1) - (a.valueUsd ?? -1))
            : tab === "high52"
              ? facts.filter((f) => f.isYearHigh)
              : facts.filter((f) => f.isYearLow);
  const isYearTab = tab === "high52" || tab === "low52";
  return (
    <>
      <p className="sub">
        資料日期：{data.tradeDate}（美東）・美股 14 檔（Yahoo Finance
        日線，美元）・共 {rows.length} 檔
        {isYearTab
          ? `・逐檔比對近一年（約 ${facts[0]?.sessions ?? 0} 個交易日）每日最高／最低價`
          : ""}
        ・連買／連賣與融資沒有美股法人與融資資料，不提供
      </p>
      {rows.length === 0 ? (
        <p style={{ fontSize: 14 }}>
          14 檔美股中，目前沒有收盤
          {tab === "high52" ? "創一年新高" : "創一年新低"}
          的個股（這是比對結果，不是資料缺漏）。
        </p>
      ) : (
        <>
          {rows.map((r, i) => (
            <UsFactRow key={r.symbol} r={r} rank={i + 1} tab={tab} />
          ))}
          <p className="sub" style={{ marginTop: 8 }}>
            成交金額＝成交量 × 收盤價（美元）；燈號逐條條件見觀察名單頁。
          </p>
        </>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// 證交所官方資料榜 (added 2026-12-12): 估值榜（低本益比／高殖利率，
// BWIBBU 上市普通股，不含 ETF）、融資增減排行（MI_MARGN 增加／減少
// 各前 10 名）、月營收年增排行（t187ap05_L）。資料讀本站資料庫
// （getTwseBoards；最新快照自動同步、歷史背景回補），每榜註明
// 資料來源（證交所）與資料日期；回補進度一併顯示。上市限定，
// 上櫃／美股不提供（櫃買中心待驗證雲端連線）。
// ---------------------------------------------------------------------------

type TwseBoardsData = ApiResponse<typeof api, "getTwseBoards">;

function TwseProgressBlock({ progress }: { progress: TwseBoardsData["progress"] }) {
  const line = (
    d: TwseBoardsData["progress"]["valuation"],
    unit: string,
  ): string => {
    if (d.sessions === 0) return `${d.label}：庫裡尚無資料，背景回補中`;
    const range =
      d.earliest && d.latest && d.earliest !== d.latest
        ? `${d.earliest} ～ ${d.latest}`
        : (d.latest ?? "");
    return `${d.label}：已存 ${d.sessions} ${unit}（${range}，最新一期 ${d.latestCodes} 檔）`;
  };
  return (
    <div
      style={{
        border: "1px solid var(--border)",
        borderRadius: 6,
        padding: "8px 10px",
        marginTop: 12,
      }}
      aria-label="證交所歷史資料回補進度"
    >
      <h3 style={{ fontSize: 15, margin: "2px 0 6px" }}>歷史資料回補進度</h3>
      <ul className="plain" style={{ fontSize: 13.5, margin: 0 }}>
        <li>{line(progress.valuation, "個交易日")}</li>
        <li>{line(progress.margin, "個交易日")}</li>
        <li>{line(progress.bars, "個交易日")}</li>
        <li>{line(progress.revenue, "個月")}</li>
      </ul>
      <p className="sub" style={{ margin: "6px 0 0" }}>
        {progress.watchlistBarsNote}
        背景排程每 15 分鐘慢慢回補（先觀察名單日線，再全市場估值／融資融券／日線，目標回補至{" "}
        {progress.targetFrom}；分批節流、已存交易日不重抓），存進資料庫後頁面直接讀庫、離線可用；庫裡沒存到的顯示缺資料，不補造。月營收官方只給最新一月，自本站開始逐月累積。
      </p>
    </div>
  );
}

function TwseBoardsContent({
  tab,
  favs,
  toggleFav,
}: { tab: string } & FavProps) {
  const query = useQuery({
    queryKey: ["twse-boards"],
    queryFn: () => api.getTwseBoards({}),
    staleTime: 5 * 60 * 1000,
    placeholderData: keepPreviousData,
  });
  const data = query.data;
  if (query.isPending) {
    return (
      <p style={{ fontSize: 14 }}>
        證交所資料載入中…（讀本站資料庫，最新快照同步中）
      </p>
    );
  }
  if (!data?.ok) {
    return (
      <>
        <p style={{ fontSize: 14 }}>
          {data?.message ?? "證交所資料暫時無法取得，請稍後重新整理。"}
        </p>
        {data ? <TwseProgressBlock progress={data.progress} /> : null}
      </>
    );
  }
  const syncNote =
    data.syncNotes.length > 0 ? (
      <p className="sub">{data.syncNotes.join("；")}</p>
    ) : null;

  if (tab === "lowpe" || tab === "yield") {
    const rows = tab === "lowpe" ? data.lowPe : data.highYield;
    return (
      <>
        {syncNote}
        <p className="sub">
          {tab === "lowpe" ? "低本益比前 10 名" : "高殖利率前 10 名"}・資料日期：
          {data.valuationDate ?? "—"}・資料來源：證交所 BWIBBU
          個股日本益比、殖利率及股價淨值比・僅上市普通股（共{" "}
          {data.valuationUniverse} 檔，ETF 不在 BWIBBU 內，不入榜）
          {tab === "lowpe"
            ? "・本益比為正才入榜（虧損股證交所不公布本益比）"
            : ""}
        </p>
        {rows.length === 0 ? (
          <p style={{ fontSize: 14 }}>庫裡尚無估值資料，背景同步中，缺資料。</p>
        ) : (
          rows.map((r, i) => (
            <XRow
              key={r.code}
              head={
                <>
                  <span className="rank-no hot">{i + 1}</span>
                  <span>
                    <span className="stk-name">{r.name}</span>{" "}
                    <span className="stk-code">{r.code}・上市</span>
                  </span>
                  <span className="stk-right">
                    <span className="p num">
                      {tab === "lowpe"
                        ? `本益比 ${r.pe != null ? r.pe.toFixed(2) : "—"}`
                        : `殖利率 ${r.dividendYield != null ? `${r.dividendYield.toFixed(2)}%` : "—"}`}
                    </span>
                    <br />
                    <span className="c num">
                      {tab === "lowpe"
                        ? `殖利率 ${r.dividendYield != null ? `${r.dividendYield.toFixed(2)}%` : "—"}`
                        : `本益比 ${r.pe != null ? r.pe.toFixed(2) : "—"}`}
                    </span>
                  </span>
                  <FavStar code={r.code} favs={favs} toggle={toggleFav} />
                </>
              }
            >
              <table className="mini">
                <tbody>
                  <tr>
                    <th>本益比</th>
                    <td className="r num">
                      {r.pe != null ? r.pe.toFixed(2) : "—（證交所未公布）"}
                    </td>
                    <th>殖利率</th>
                    <td className="r num">
                      {r.dividendYield != null
                        ? `${r.dividendYield.toFixed(2)}%`
                        : "—"}
                    </td>
                  </tr>
                  <tr>
                    <th>股價淨值比</th>
                    <td className="r num">
                      {r.pb != null ? r.pb.toFixed(2) : "—"}
                    </td>
                    <th>資料日期</th>
                    <td className="r num">{data.valuationDate ?? "—"}</td>
                  </tr>
                </tbody>
              </table>
            </XRow>
          ))
        )}
        <p className="sub" style={{ marginTop: 8 }}>
          低本益比／高殖利率是事實排行，不是買進訊號；殖利率為證交所公布值（依股利年度計算），不代表未來配息。
        </p>
        <TwseProgressBlock progress={data.progress} />
      </>
    );
  }

  if (tab === "margin") {
    const section = (
      title: string,
      rows: TwseBoardsData["marginUp"],
      emptyText: string,
    ) => (
      <>
        <h3 style={{ fontSize: 15, margin: "12px 0 6px" }}>{title}</h3>
        {rows.length === 0 ? (
          <p style={{ fontSize: 14 }}>{emptyText}</p>
        ) : (
          rows.map((r, i) => (
            <XRow
              key={`${title}-${r.code}`}
              head={
                <>
                  <span
                    className={`rank-no ${(r.marginDelta ?? 0) > 0 ? "hot" : "cold"}`}
                  >
                    {i + 1}
                  </span>
                  <span>
                    <span className="stk-name">{r.name}</span>{" "}
                    <span className="stk-code">{r.code}・上市</span>
                  </span>
                  <span className="stk-right">
                    <span className={`p num ${chgCls(r.marginDelta)}`}>
                      {r.marginDelta != null
                        ? `${fmtSigned(r.marginDelta)} 張`
                        : "—"}
                    </span>
                    <br />
                    <span className="c num">
                      融資餘額{" "}
                      {r.marginBalance != null
                        ? `${fmtInt(r.marginBalance)} 張`
                        : "—"}
                    </span>
                  </span>
                  <FavStar code={r.code} favs={favs} toggle={toggleFav} />
                </>
              }
            >
              <table className="mini">
                <tbody>
                  <tr>
                    <th>融資餘額</th>
                    <td className="r num">
                      {r.marginBalance != null
                        ? `${fmtInt(r.marginBalance)} 張`
                        : "—"}
                    </td>
                    <th>較前日增減</th>
                    <td className={`r num ${chgCls(r.marginDelta)}`}>
                      {r.marginDelta != null
                        ? `${fmtSigned(r.marginDelta)} 張`
                        : "—"}
                    </td>
                  </tr>
                  <tr>
                    <th>融券餘額</th>
                    <td className="r num">
                      {r.shortBalance != null
                        ? `${fmtInt(r.shortBalance)} 張`
                        : "—"}
                    </td>
                    <th>券資比</th>
                    <td className="r num">
                      {r.shortMarginRatioPct != null
                        ? `${r.shortMarginRatioPct.toFixed(2)}%`
                        : "—"}
                    </td>
                  </tr>
                </tbody>
              </table>
            </XRow>
          ))
        )}
      </>
    );
    return (
      <>
        {syncNote}
        <p className="sub">
          融資增減排行・資料日期：{data.marginDate ?? "—"}・資料來源：證交所
          MI_MARGN 信用交易統計（上市共 {data.marginUniverse}{" "}
          檔，含 ETF）・增減＝今日餘額 − 前日餘額（張）
        </p>
        {section(
          "融資增加最多前 10 名",
          data.marginUp,
          "本日沒有融資餘額增加的上市個股，或庫裡尚無融資資料（缺資料）。",
        )}
        {section(
          "融資減少最多前 10 名",
          data.marginDown,
          "本日沒有融資餘額減少的上市個股，或庫裡尚無融資資料（缺資料）。",
        )}
        <p className="sub" style={{ marginTop: 8 }}>
          融資增加代表散戶槓桿部位上升、減少代表去槓桿，是事實統計，不是買賣訊號。券資比＝融券餘額 ÷
          融資餘額。
        </p>
        <TwseProgressBlock progress={data.progress} />
      </>
    );
  }

  // tab === "revenue"
  return (
    <>
      {syncNote}
      <p className="sub">
        月營收年增排行・資料年月：{data.revenueYearMonth ?? "—"}
        {data.revenueReportDate ? `（出表日期 ${data.revenueReportDate}）` : ""}
        ・資料來源：證交所 t187ap05_L 上市公司月營收（共 {data.revenueUniverse}{" "}
        檔；每月 10 日前公告）・年增率最高前 10 名
      </p>
      {data.revenueTop.length === 0 ? (
        <p style={{ fontSize: 14 }}>庫裡尚無月營收資料，背景同步中，缺資料。</p>
      ) : (
        data.revenueTop.map((r, i) => (
          <XRow
            key={r.code}
            head={
              <>
                <span className="rank-no hot">{i + 1}</span>
                <span>
                  <span className="stk-name">{r.name}</span>{" "}
                  <span className="stk-code">
                    {r.code}・上市{r.industry ? `・${r.industry}` : ""}
                  </span>
                </span>
                <span className="stk-right">
                  <span className={`p num ${chgCls(r.yoyPct)}`}>
                    年增 {fmtPct(r.yoyPct, 1)}
                  </span>
                  <br />
                  <span className="c num">
                    月營收{" "}
                    {r.revenueYi != null
                      ? `${r.revenueYi.toLocaleString("en-US", { maximumFractionDigits: 2 })} 億`
                      : "—"}
                  </span>
                </span>
                <FavStar code={r.code} favs={favs} toggle={toggleFav} />
              </>
            }
          >
            <table className="mini">
              <tbody>
                <tr>
                  <th>當月營收</th>
                  <td className="r num">
                    {r.revenueYi != null
                      ? `${r.revenueYi.toLocaleString("en-US", { maximumFractionDigits: 2 })} 億元`
                      : "—"}
                  </td>
                  <th>年增率</th>
                  <td className={`r num ${chgCls(r.yoyPct)}`}>
                    {fmtPct(r.yoyPct, 1)}
                  </td>
                </tr>
                <tr>
                  <th>月增率</th>
                  <td className={`r num ${chgCls(r.momPct)}`}>
                    {fmtPct(r.momPct, 1)}
                  </td>
                  <th>累計年增</th>
                  <td className={`r num ${chgCls(r.cumYoyPct)}`}>
                    {fmtPct(r.cumYoyPct, 1)}
                  </td>
                </tr>
                <tr>
                  <th>累計營收</th>
                  <td className="r num" colSpan={3}>
                    {r.cumRevenueYi != null
                      ? `${r.cumRevenueYi.toLocaleString("en-US", { maximumFractionDigits: 2 })} 億元`
                      : "—"}
                    （資料年月 {data.revenueYearMonth ?? "—"}）
                  </td>
                </tr>
              </tbody>
            </table>
          </XRow>
        ))
      )}
      <p className="sub" style={{ marginTop: 8 }}>
        年增率受去年同月基期影響（建案入帳、一次性收入等會讓年增率特別高），請併看月增率與累計年增；是事實排行，不是買進訊號。
      </p>
      <TwseProgressBlock progress={data.progress} />
    </>
  );
}

function FactsContent({
  ledger,
  favs,
  toggleFav,
}: { ledger: Ledger | undefined } & FavProps) {
  const [tab, setTab] = useState<string>("up");
  const [mkt, setMkt] = useState<"listed" | "otc" | "us">("listed");
  const market = ledger?.market ?? null;
  const side = market && mkt !== "us" ? market[mkt] : null;
  // 證交所官方資料榜（估值／融資增減／月營收）: listed only in this
  // batch — OTC shows a note, US hides the tabs. The OTC 融資 tab
  // keeps the existing TPEx margin board via getInstBoards.
  const isTwseOnlyTab =
    tab === "lowpe" || tab === "yield" || tab === "revenue";
  const isTwseBoardTab = isTwseOnlyTab || (tab === "margin" && mkt === "listed");
  const isInstTab =
    tab === "netbuy" ||
    tab === "netsell" ||
    tab === "buyamt" ||
    (tab === "margin" && mkt === "otc");
  const isYearTab = tab === "high52" || tab === "low52";
  const isUsHiddenTab =
    isInstTab || tab === "margin" || isTwseOnlyTab;
  // The US market has no 連買/連賣/融資/估值/月營收 boards (no
  // institutional, margin, BWIBBU or MOPS revenue source): those
  // tabs are hidden in US mode, and a tab left over from a Taiwan
  // market falls back to 漲幅.
  useEffect(() => {
    if (mkt === "us" && isUsHiddenTab) setTab("up");
  }, [mkt, isUsHiddenTab]);
  const visibleTabs =
    mkt === "us"
      ? FACT_TABS.filter(
          (t) =>
            t.key !== "netbuy" &&
            t.key !== "netsell" &&
            t.key !== "buyamt" &&
            t.key !== "margin" &&
            t.key !== "lowpe" &&
            t.key !== "yield" &&
            t.key !== "revenue",
        )
      : FACT_TABS;
  const inst = useQuery({
    queryKey: ["inst-boards"],
    queryFn: () => api.getInstBoards({}),
    enabled: isInstTab,
    staleTime: 5 * 60 * 1000,
    placeholderData: keepPreviousData,
  });
  const year = useQuery({
    queryKey: ["year-boards"],
    queryFn: () => api.getYearBoards({}),
    enabled: isYearTab,
    staleTime: 5 * 60 * 1000,
    placeholderData: keepPreviousData,
  });
  const rows: Mover[] =
    side == null
      ? []
      : tab === "up"
        ? side.up
        : tab === "down"
          ? side.down
          : tab === "volume"
            ? side.volumeTop
            : tab === "value"
              ? side.valueTop
              : [];
  const instRows: InstRowData[] = inst.data?.ok
    ? (tab === "netbuy" ? inst.data.netBuy : inst.data.netSell).filter(
        (r) => r.market === mkt,
      )
    : [];
  const marginRows: MarginRowData[] = inst.data?.ok
    ? inst.data.marginUp.filter((r) => r.market === mkt)
    : [];
  // 今日法人買超金額排行 is a whole-market (listed + OTC combined)
  // ranking — it does not follow the listed/OTC market switch.
  const buyAmtRows: InstBuyRowData[] = inst.data?.ok ? inst.data.topBuy : [];
  const yearRows: YearRowData[] = year.data?.ok
    ? tab === "high52"
      ? year.data.highs
      : year.data.lows
    : [];

  return (
    <>
      <p className="sub">純事實排行，不做預測・點個股可展開明細</p>
        <LabeledSeg label="市場">
          <div className="seg" role="group" aria-label="市場切換">
            <button
              type="button"
              className={mkt === "listed" ? "on" : ""}
              disabled={tab === "buyamt"}
              title={tab === "buyamt" ? "法人買超金額榜為上市＋上櫃合併排名，不分市場" : undefined}
              onClick={() => setMkt("listed")}
            >
              上市
            </button>
            <button
              type="button"
              className={mkt === "otc" ? "on" : ""}
              disabled={tab === "buyamt"}
              title={tab === "buyamt" ? "法人買超金額榜為上市＋上櫃合併排名，不分市場" : undefined}
              onClick={() => setMkt("otc")}
            >
              上櫃
            </button>
            <button
              type="button"
              className={mkt === "us" ? "on" : ""}
              onClick={() => setMkt("us")}
            >
              美股
            </button>
          </div>
        </LabeledSeg>
        <LabeledSeg label="榜單">
          <div className="seg segwrap" role="group" aria-label="排行分頁">
            {visibleTabs.map((t) => (
              <button
                key={t.key}
                type="button"
                className={tab === t.key ? "on" : ""}
                onClick={() => setTab(t.key)}
              >
                {t.label}
              </button>
            ))}
          </div>
        </LabeledSeg>
        {tab === "buyamt" && mkt !== "us" && (
          <p className="sub" style={{ marginTop: 0 }}>
            法人買超金額榜為上市＋上櫃合併排名，市場切換不適用於本榜。
          </p>
        )}
        {mkt === "us" ? (
          <UsFactsContent tab={tab} />
        ) : isTwseBoardTab ? (
          mkt === "otc" ? (
            <p style={{ fontSize: 14 }}>
              估值／月營收榜本批先做上市（證交所 BWIBBU／t187ap05_L）；上櫃（櫃買中心）等驗證過雲端連線再做，先不提供。{" "}
              <PageLink
                label="切換到上市查看 →"
                onClick={() => setMkt("listed")}
              />
            </p>
          ) : (
            <TwseBoardsContent tab={tab} favs={favs} toggleFav={toggleFav} />
          )
        ) : isInstTab ? (
          inst.isPending ? (
            <p style={{ fontSize: 14 }}>
              法人與融資資料計算中…（彙整近 8 個交易日法人日報與融資餘額）
            </p>
          ) : !inst.data?.ok ? (
            <p style={{ fontSize: 14 }}>
              {inst.data?.message ?? "資料暫時無法取得，請稍後重新整理。"}
            </p>
          ) : tab === "buyamt" ? (
            <>
              <p className="sub">
                今日法人買超金額排行・資料日期：{inst.data.instDate || "—"}
                （盤後公布，未公布時為最近一個已公布交易日）・顯示前{" "}
                {buyAmtRows.length} 名（上限 10）・口徑與來源見下方「榜單與篩選說明」
              </p>
              {buyAmtRows.length === 0 ? (
                <p style={{ fontSize: 14 }}>
                  此交易日沒有外資＋投信合計買超金額為正的個股，或法人資料尚未公布。
                </p>
              ) : (
                <>
                {buyAmtRows.map((r, i) => (
                  <XRow
                    key={`${r.market}-${r.code}`}
                    head={
                      <>
                        <span className="rank-no hot">{i + 1}</span>
                        <span>
                          <span className="stk-name">{r.name}</span>{" "}
                          <span className="stk-code">
                            {r.code}・{r.market === "listed" ? "上市" : "上櫃"}
                          </span>
                        </span>
                        <span className="stk-right">
                          <span className="p num up">{fmtYiSigned2(r.totalYi)} 億</span>
                          <br />
                          <span className={`c num ${chgCls(r.changePct)}`}>
                            {arrow(r.changePct)}
                            {fmtPct(r.changePct)}
                          </span>
                        </span>
                        <FavStar code={r.code} favs={favs} toggle={toggleFav} />
                      </>
                    }
                  >
                    <table className="mini">
                      <tbody>
                        <tr>
                          <th>外資買超</th>
                          <td className={`r num ${chgCls(r.foreignYi)}`}>
                            {fmtYiSigned2(r.foreignYi)} 億
                          </td>
                          <th>投信買超</th>
                          <td className={`r num ${chgCls(r.trustYi)}`}>
                            {fmtYiSigned2(r.trustYi)} 億
                          </td>
                        </tr>
                        <tr>
                          <th>合計買超</th>
                          <td className="r num">
                            <b>{fmtYiSigned2(r.totalYi)} 億</b>
                          </td>
                          <th>今日漲跌幅</th>
                          <td className={`r num ${chgCls(r.changePct)}`}>
                            {fmtPct(r.changePct)}
                          </td>
                        </tr>
                        <tr>
                          <th>收盤價</th>
                          <td className="r num">{fmtPrice(r.close)}</td>
                          <th>資料日期</th>
                          <td className="r num">{inst.data.instDate}</td>
                        </tr>
                      </tbody>
                    </table>
                  </XRow>
                ))}
                <p className="sub" style={{ marginTop: 8 }}>
                  金額為買賣超股數 × 當日收盤價的換算值（交易所日報公布的是股數）；
                  外資或投信單方為負數代表該方當日賣超，合計仍為買超才入榜。
                </p>
                </>
              )}
            </>
          ) : tab === "margin" ? (
            <>
              <p className="sub">
                資料日期：{inst.data.tradeDate}・{mkt === "listed" ? "上市" : "櫃買"}
                融資餘額單日增加最多（張）・來源：
                {mkt === "listed" ? "證交所 MI_MARGN 信用交易統計" : "櫃買中心融資融券餘額表"}
                ・顯示 {Math.min(12, marginRows.length)} 檔（上限 12）
              </p>
              {marginRows.length === 0 ? (
                <p style={{ fontSize: 14 }}>本日此市場沒有融資餘額增加的個股。</p>
              ) : (
                <>
                {marginRows.slice(0, 12).map((r, i) => (
                  <XRow
                    key={r.code}
                    head={
                      <>
                        <span className="rank-no hot">{i + 1}</span>
                        <span>
                          <span className="stk-name">{r.name}</span>{" "}
                          <span className="stk-code">{r.code}</span>
                        </span>
                        <span className="stk-right">
                          <span className="p num up">
                            +{fmtInt(r.deltaLots)} 張
                          </span>
                          <br />
                          <span className="c num">
                            餘額 {fmtInt(r.todayLots)} 張
                          </span>
                        </span>
                        <FavStar code={r.code} favs={favs} toggle={toggleFav} />
                      </>
                    }
                  >
                    <p className="sub" style={{ margin: 0 }}>
                      前一交易日餘額 {fmtInt(r.todayLots - r.deltaLots)} 張 →{" "}
                      {inst.data.tradeDate} 最新餘額 {fmtInt(r.todayLots)} 張。
                    </p>
                  </XRow>
                ))}
                <p className="sub" style={{ marginTop: 8 }}>
                  融資增加代表散戶槓桿部位上升，是事實統計，不是買賣訊號。
                </p>
                </>
              )}
            </>
          ) : (
            <>
              <p className="sub">
                資料：近 {inst.data.daysUsed} 個交易日・
                {mkt === "listed" ? "證交所 T86 三大法人買賣超日報" : "櫃買中心三大法人買賣明細"}
                ・口徑＝外資（含自營商）＋投信買賣超股數・顯示{" "}
                {Math.min(15, instRows.length)} 檔（上限 15）
              </p>
              {instRows.length === 0 ? (
                <p style={{ fontSize: 14 }}>
                  此市場目前沒有連續{tab === "netbuy" ? "買超" : "賣超"} ≥ 2
                  天的個股。
                </p>
              ) : (
                instRows.slice(0, 15).map((r, i) => (
                  <XRow
                    key={r.code}
                    head={
                      <>
                        <span
                          className={`rank-no ${tab === "netbuy" ? "hot" : "cold"}`}
                        >
                          {i + 1}
                        </span>
                        <span>
                          <span className="stk-name">{r.name}</span>{" "}
                          <span className="stk-code">{r.code}</span>
                        </span>
                        <span className="stk-right">
                          <span className="p num">
                            連{tab === "netbuy" ? "買" : "賣"} {r.streak} 天
                          </span>
                          <br />
                          <span
                            className={`c num ${chgCls(r.totalNetLots)}`}
                          >
                            合計 {fmtSigned(r.totalNetLots)} 張
                          </span>
                        </span>
                        <FavStar code={r.code} favs={favs} toggle={toggleFav} />
                      </>
                    }
                  >
                    <table className="mini">
                      <tbody>
                        <tr>
                          <th>連續{tab === "netbuy" ? "買超" : "賣超"}天數</th>
                          <td className="r num">{r.streak} 天</td>
                          <th>期間合計</th>
                          <td className={`r num ${chgCls(r.totalNetLots)}`}>
                            {fmtSigned(r.totalNetLots)} 張
                          </td>
                        </tr>
                        <tr>
                          <th>最新一日</th>
                          <td
                            className={`r num ${chgCls(r.latestNetLots)}`}
                            colSpan={3}
                          >
                            {fmtSigned(r.latestNetLots)} 張（外資＋投信）
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </XRow>
                ))
              )}
            </>
          )
        ) : isYearTab ? (
          mkt === "otc" ? (
            <p style={{ fontSize: 14 }}>
              一年新高／新低需要逐檔一年歷史行情；櫃買中心未提供可用的逐檔歷史來源，
              本榜先覆蓋上市候選股。{" "}
              <PageLink
                label="切換到上市查看 →"
                onClick={() => setMkt("listed")}
              />
            </p>
          ) : year.isPending ? (
            <p style={{ fontSize: 14 }}>
              一年高低比對中…（逐檔抓取近 12 個月每日行情，首次較久）
            </p>
          ) : !year.data?.ok ? (
            <p style={{ fontSize: 14 }}>
              {year.data?.message ?? "資料暫時無法取得，請稍後重新整理。"}
            </p>
          ) : (
            <>
              <p className="sub">
                資料日期：{year.data.tradeDate}・覆蓋範圍：全市場上市股中當日
                成交金額／漲幅／跌幅前段共 {year.data.coverage}{" "}
                檔候選股（非全市場逐檔掃描），逐檔比對近一年（約 250
                個交易日）每日最高／最低價；
                上市未滿一年的個股以上市以來高低比對（明細附比對天數）・入榜{" "}
                {yearRows.length} 檔
              </p>
              {yearRows.length === 0 ? (
                <p style={{ fontSize: 14 }}>
                  上述 {year.data.coverage} 檔候選股中，目前沒有收盤
                  {tab === "high52" ? "創一年新高" : "創一年新低"}
                  的個股（這是比對結果，不是資料缺漏；候選範圍外不在本榜比對內）。
                </p>
              ) : (
                yearRows.map((r, i) => (
                  <XRow
                    key={r.code}
                    head={
                      <>
                        <span
                          className={`rank-no ${tab === "high52" ? "hot" : "cold"}`}
                        >
                          {i + 1}
                        </span>
                        <span>
                          <span className="stk-name">{r.name}</span>{" "}
                          <span className="stk-code">{r.code}</span>
                        </span>
                        <span className="stk-right">
                          <span className="p num">{fmtPrice(r.close)}</span>
                          <br />
                          <span className="c num">
                            {tab === "high52" ? "一年高" : "一年低"}{" "}
                            {fmtPrice(
                              (tab === "high52" ? r.yearHigh : r.yearLow) ?? 0,
                            )}
                          </span>
                        </span>
                        <FavStar code={r.code} favs={favs} toggle={toggleFav} />
                      </>
                    }
                  >
                    <p className="sub" style={{ margin: 0 }}>
                      {tab === "high52"
                        ? "收盤不低於此前一年最高價"
                        : "收盤不高於此前一年最低價"}
                      ・比對 {r.sessions} 個交易日（證交所個股日成交資訊）。
                    </p>
                  </XRow>
                ))
              )}
            </>
          )
        ) : !side ? (
          <p style={{ fontSize: 14 }}>全市場資料尚未取得，請回今日頁重新整理。</p>
        ) : (
          <>
            <p className="sub">
              資料日期：{market?.tradeDate}・{mkt === "listed" ? "上市" : "櫃買"}共{" "}
              {side.count} 檔有成交（證交所／櫃買中心公開收盤資料）・顯示前{" "}
              {rows.length} 檔
            </p>
            {rows.map((m, i) => (
              <MoverRow
                key={m.code}
                m={m}
                rank={i + 1}
                mode={tab === "down" ? "down" : "up"}
                favs={favs}
                toggleFav={toggleFav}
              />
            ))}
          </>
        )}
    </>
  );
}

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
    queryKey: ["stock-boards"],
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

// ---------------------------------------------------------------------------
// 行情（全市場行情表）— a tab of the 排行 page since the consolidation
// ---------------------------------------------------------------------------

type TableRow = ApiResponse<typeof api, "getMarketTable">["rows"][number];

/** Unified search behavior across the four search entries (top-bar
 *  global search, 行情 code filter, ETF code filter): an exact
 *  watchlist-code match always offers the same jump — open that
 *  stock's 深入區 on the merged 觀察名單 page — instead of each entry
 *  behaving differently. */
function WatchJumpLink({
  q,
  onGoDetail,
}: {
  q: string;
  onGoDetail?: (code: string) => void;
}) {
  if (!onGoDetail) return null;
  const hit = WATCHLIST.find((w) => w.code === q.trim());
  if (!hit) return null;
  return (
    <p style={{ margin: "0 0 8px" }}>
      <PageLink
        label={`${hit.code} ${hit.name} 是觀察名單股 → 在觀察名單深入區開啟`}
        onClick={() => onGoDetail(hit.code)}
      />
    </p>
  );
}

function QuotesContent({
  favs,
  toggleFav,
  focusCode,
  focusMarket,
  onGoDetail,
}: FavProps & {
  focusCode?: string;
  focusMarket?: "listed" | "otc";
  onGoDetail?: (code: string) => void;
}) {
  const [mkt, setMkt] = useState<"listed" | "otc">("listed");
  const [q, setQ] = useState("");
  const [expanded, setExpanded] = useState<string>("");
  useEffect(() => {
    if (focusCode) setQ(focusCode);
    if (focusMarket) setMkt(focusMarket);
  }, [focusCode, focusMarket]);
  const [sortKey, setSortKey] = useState<"changePct" | "close" | "volume" | "value">("value");
  const query = useQuery({
    queryKey: ["market-table", mkt],
    queryFn: () => api.getMarketTable({ market: mkt }),
    staleTime: 5 * 60 * 1000,
    placeholderData: keepPreviousData,
  });
  const favRows = useMemo(
    () => (query.data?.rows ?? []).filter((r) => favs.has(r.code)),
    [query.data, favs],
  );
  const { rows, filteredCount } = useMemo(() => {
    const all = query.data?.rows ?? [];
    const kw = q.trim().toLowerCase();
    const filtered = kw
      ? all.filter(
          (r) =>
            r.code.toLowerCase().includes(kw) || r.name.toLowerCase().includes(kw),
        )
      : all;
    return {
      rows: filtered
        .slice()
        .sort((a, b) => b[sortKey] - a[sortKey])
        .slice(0, 200),
      filteredCount: filtered.length,
    };
  }, [query.data, q, sortKey]);

  return (
    <>
        <p className="sub">
          全市場行情表・資料來源：證交所／櫃買中心公開收盤資料
          {query.data?.tradeDate ? `（${query.data.tradeDate}）` : ""}
          ・點任一檔可展開開盤、最高、最低明細
        </p>
        {favRows.length > 0 && (
          <div
            style={{
              border: "1px solid var(--border)",
              borderRadius: 6,
              padding: "8px 10px",
              marginBottom: 12,
            }}
          >
            <h3 style={{ fontSize: 15, margin: "2px 0 6px" }}>
              我的最愛（{mkt === "listed" ? "上市" : "上櫃"}・{favRows.length} 檔）
            </h3>
            {favRows.map((r) => (
              <div
                key={r.code}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  padding: "3px 0",
                  fontSize: 14,
                }}
              >
                <span style={{ flex: 1 }}>
                  <span className="num">{r.code}</span>　{r.name}
                </span>
                <span className="num">{fmtPrice(r.close)}</span>
                <span className={`num ${chgCls(r.changePct)}`}>
                  {arrow(r.changePct)}
                  {fmtPct(r.changePct)}
                </span>
                <FavStar code={r.code} favs={favs} toggle={toggleFav} />
              </div>
            ))}
            <p className="sub" style={{ margin: "4px 0 0" }}>
              最愛存在本機，切換上市／上櫃會顯示該市場的最愛。
            </p>
          </div>
        )}
        <LabeledSeg label="市場">
          <div className="seg" role="group" aria-label="市場切換">
            <button
              type="button"
              className={mkt === "listed" ? "on" : ""}
              onClick={() => setMkt("listed")}
            >
              上市
            </button>
            <button
              type="button"
              className={mkt === "otc" ? "on" : ""}
              onClick={() => setMkt("otc")}
            >
              上櫃
            </button>
          </div>
        </LabeledSeg>
        <LabeledSeg label="排序">
          <div className="seg" role="group" aria-label="排序方式">
            {(
              [
                ["value", "成交金額"],
                ["volume", "成交量"],
                ["changePct", "漲跌幅"],
                ["close", "價格"],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                className={sortKey === k ? "on" : ""}
                onClick={() => setSortKey(k)}
              >
                {label}
              </button>
            ))}
          </div>
        </LabeledSeg>
        <div style={{ margin: "4px 0 10px" }}>
          <input
            type="search"
            aria-label="篩選股票代號或名稱"
            placeholder="輸入代號或名稱篩選"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            style={{
              width: "100%",
              border: "1px solid var(--border)",
              borderRadius: 4,
              padding: "8px 10px",
              fontSize: 14,
              minHeight: 38,
            }}
          />
        </div>
        <WatchJumpLink q={q} onGoDetail={onGoDetail} />
        {query.isPending ? (
          <div aria-label="載入中">
            {Array.from({ length: 8 }).map((_, i) => (
              <div
                key={i}
                style={{
                  height: 18,
                  borderRadius: 3,
                  background: "#dde3ea",
                  margin: "12px 0",
                  width: `${92 - i * 5}%`,
                }}
              />
            ))}
          </div>
        ) : query.data && !query.data.ok ? (
          <p style={{ fontSize: 14 }}>{query.data.message}，請稍後再試。</p>
        ) : (
          <>
            <p className="search-note">
              {q.trim()
                ? `符合「${q.trim()}」共 ${filteredCount} 檔・顯示 ${rows.length} 檔`
                : `共 ${query.data?.rows.length ?? 0} 檔有成交，依${
                    sortKey === "value"
                      ? "成交金額"
                      : sortKey === "volume"
                        ? "成交量"
                        : sortKey === "changePct"
                          ? "漲跌幅"
                          : "價格"
                  }排序・顯示前 ${rows.length} 檔（上限 200）`}
            </p>
            <div className="mkt-scroll">
            <table className="hold mkt">
              <thead>
                <tr>
                  <th>代號／名稱</th>
                  <th className="r">價格</th>
                  <th className="r">漲跌幅</th>
                  <th className="r hide-m">成交金額</th>
                  <th className="r hide-m">成交量（股）</th>
                  <th aria-label="最愛" />
                </tr>
              </thead>
              <tbody>
                {rows.map((r: TableRow) => (
                  <Fragment key={r.code}>
                    <tr>
                      <td>
                        <button
                          type="button"
                          aria-expanded={expanded === r.code}
                          aria-label={`展開 ${r.code} ${r.name} 開高低明細`}
                          onClick={() =>
                            setExpanded((cur) => (cur === r.code ? "" : r.code))
                          }
                          style={{
                            background: "none",
                            border: "none",
                            padding: 0,
                            font: "inherit",
                            color: "inherit",
                            cursor: "pointer",
                            textAlign: "left",
                            minHeight: 32,
                          }}
                        >
                          <span className="num">{r.code}</span>　{r.name}{" "}
                          <span aria-hidden="true">
                            {expanded === r.code ? "▴" : "▾"}
                          </span>
                        </button>
                      </td>
                      <td className="r num">{fmtPrice(r.close)}</td>
                      <td className={`r num ${chgCls(r.changePct)}`}>
                        {arrow(r.changePct)}
                        {fmtPct(r.changePct)}
                      </td>
                      <td className="r num hide-m">{fmtInt(r.value)}</td>
                      <td className="r num hide-m">{fmtInt(r.volume)}</td>
                      <td>
                        <FavStar code={r.code} favs={favs} toggle={toggleFav} />
                      </td>
                    </tr>
                    {expanded === r.code && (
                      <tr>
                        <td colSpan={6} style={{ background: "var(--surface-2, #f4f6f8)" }}>
                          <table className="mini" style={{ margin: 0 }}>
                            <tbody>
                              <tr>
                                <th>開盤</th>
                                <td className="r num">
                                  {r.open != null ? fmtPrice(r.open) : "—"}
                                </td>
                                <th>最高</th>
                                <td className="r num">
                                  {r.high != null ? fmtPrice(r.high) : "—"}
                                </td>
                                <th>最低</th>
                                <td className="r num">
                                  {r.low != null ? fmtPrice(r.low) : "—"}
                                </td>
                              </tr>
                              <tr>
                                <th>昨收</th>
                                <td className="r num">
                                  {fmtPrice(r.close - r.change)}
                                </td>
                                <th>漲跌</th>
                                <td className={`r num ${chgCls(r.change)}`}>
                                  {fmtSigned(r.change)}
                                </td>
                                <th>成交金額</th>
                                <td className="r num">{fmtInt(r.value)}</td>
                              </tr>
                            </tbody>
                          </table>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
            </div>
            <div className="mkt-cards">
              {rows.map((r: TableRow) => (
                <div className="mkt-card" key={r.code}>
                  <div className="mkt-card-head">
                    <button
                      type="button"
                      className="mkt-card-name"
                      aria-expanded={expanded === r.code}
                      aria-label={`展開 ${r.code} ${r.name} 開高低明細`}
                      onClick={() =>
                        setExpanded((cur) => (cur === r.code ? "" : r.code))
                      }
                    >
                      <span className="num">{r.code}</span>　{r.name}{" "}
                      <span aria-hidden="true">
                        {expanded === r.code ? "▴" : "▾"}
                      </span>
                    </button>
                    <FavStar code={r.code} favs={favs} toggle={toggleFav} />
                  </div>
                  <div className="mkt-card-main">
                    <span className="num mkt-card-price">{fmtPrice(r.close)}</span>
                    <span className={`num ${chgCls(r.changePct)}`}>
                      {arrow(r.changePct)}
                      {fmtPct(r.changePct)}
                    </span>
                    <span className={`num ${chgCls(r.change)}`}>
                      {fmtSigned(r.change)}
                    </span>
                  </div>
                  <div className="mkt-card-sub">
                    <div>
                      <span className="mkt-lab">成交金額</span>
                      <span className="num">{fmtInt(r.value)}</span>
                    </div>
                    <div>
                      <span className="mkt-lab">成交量（股）</span>
                      <span className="num">{fmtInt(r.volume)}</span>
                    </div>
                  </div>
                  {expanded === r.code && (
                    <div className="mkt-card-detail">
                      <div>
                        <span className="mkt-lab">開盤</span>
                        <span className="num">
                          {r.open != null ? fmtPrice(r.open) : "—"}
                        </span>
                      </div>
                      <div>
                        <span className="mkt-lab">最高</span>
                        <span className="num">
                          {r.high != null ? fmtPrice(r.high) : "—"}
                        </span>
                      </div>
                      <div>
                        <span className="mkt-lab">最低</span>
                        <span className="num">
                          {r.low != null ? fmtPrice(r.low) : "—"}
                        </span>
                      </div>
                      <div>
                        <span className="mkt-lab">昨收</span>
                        <span className="num">
                          {fmtPrice(r.close - r.change)}
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </>
        )}
    </>
  );
}


const ETF_CATEGORIES = [
  "全部",
  "市值型",
  "高股息",
  "債券",
  "海外",
  "主題",
  "槓桿反向",
] as const;

// Category from the fund's own name (the exchanges publish no
// category field in the quote feeds); keyword rules are disclosed
// here and applied in order.
function etfCategory(name: string): string {
  if (/債|公債|公司債|投等債|金融債|美債/.test(name)) return "債券";
  if (/正2|反1|反向|槓桿/.test(name)) return "槓桿反向";
  if (/高股息|高息|優利|股息/.test(name)) return "高股息";
  if (
    /S&P|NASDAQ|那斯達克|道瓊|美國|日本|日經|印度|越南|中國|A50|韓國|KOSPI|全球|歐洲|新興|MSCI|富時|標普|費城|羅素/.test(
      name,
    )
  )
    return "海外";
  if (
    /半導體|電動車|5G|AI|科技|生技|綠能|ESG|永續|智能|機器人|資安|雲端|未來|特選|動能|成長|收益/.test(
      name,
    )
  )
    return "主題";
  return "市值型";
}

type BeginnerData = ApiResponse<typeof api, "getBeginnerLists">;

/** The ETF browser's 長期篩選 tab: the old 新手 page's long-term ETF
 *  table plus its short-term stock screen results — one home for both
 *  screens; the logic itself is explained once in BoardGuide. */
function LongScreenContent({
  beginner,
  favs,
  toggleFav,
}: {
  beginner: { data: BeginnerData | undefined; isPending: boolean };
} & FavProps) {
  const data = beginner.data;
  return (
    <>
      <h3 style={{ marginTop: 6 }}>長期：分散持有的大型 ETF</h3>
      <p className="sub">
        篩選邏輯見本頁下方「榜單與篩選說明」・名單由公開資料即時計算
      </p>
      {beginner.isPending ? (
        <p style={{ fontSize: 14 }}>
          名單計算中…（彙整近 66 個交易日全市場行情）
        </p>
      ) : !data?.ok ? (
        <p style={{ fontSize: 14 }}>
          {data?.message ?? "名單暫時無法取得，請稍後重新整理。"}
        </p>
      ) : (
        <>
          <p className="search-note">
            資料日期：{data.tradeDate}・依近 20 日平均成交金額排序前{" "}
            {data.longEtfs.length} 檔・漲跌與最大跌幅以近{" "}
            {data.longEtfs[0]?.retSessions ?? 60} 個交易日計算
          </p>
          <table className="hold">
            <thead>
              <tr>
                <th>代號／名稱</th>
                <th className="r">價格</th>
                <th className="r">期間漲跌</th>
                <th className="r hide-m">最大跌幅</th>
                <th className="r hide-m">規模（估算）</th>
                <th className="r hide-m">20 日均成交金額</th>
                <th aria-label="最愛" />
              </tr>
            </thead>
            <tbody>
              {data.longEtfs.map((r) => (
                <tr key={r.code}>
                  <td>
                    <span className="num">{r.code}</span>　{r.name}
                  </td>
                  <td className="r num">{fmtPrice(r.close)}</td>
                  <td className={`r num ${chgCls(r.retPct)}`}>
                    {fmtPct(r.retPct)}
                  </td>
                  <td className="r num down">{fmtPct(r.maxDrawdownPct)}</td>
                  <td className="r num hide-m">
                    {r.scaleYi != null ? `${fmtInt(r.scaleYi)} 億` : "—"}
                  </td>
                  <td className="r num hide-m">
                    {r.avgValueYi.toFixed(1)} 億
                  </td>
                  <td>
                    <FavStar code={r.code} favs={favs} toggle={toggleFav} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      <h3 id="short-screen" style={{ marginTop: 22 }}>
        短期篩選結果（個股）
      </h3>
      <p className="sub">
        符合四項公開條件的個股・條件內容與資料來源見下方「榜單與篩選說明」
      </p>
      {beginner.isPending ? (
        <p style={{ fontSize: 14 }}>篩選名單計算中…</p>
      ) : !data?.ok ? null : data.shortPicks.length === 0 ? (
        <p style={{ fontSize: 14 }}>
          目前沒有同時符合四項條件的個股（{data.tradeDate}
          ）；條件不變，名單隨每日資料更新。
        </p>
      ) : (
        <>
          <p className="search-note">
            {data.tradeDate} 符合四項條件共 {data.shortPicks.length} 檔
          </p>
          {data.shortPicks.map((r) => (
            <XRow
              key={`${r.market}-${r.code}`}
              head={
                <>
                  <span>
                    <span className="stk-name">{r.name}</span>{" "}
                    <span className="stk-code">
                      {r.code}・{r.market === "listed" ? "上市" : "上櫃"}
                    </span>
                  </span>
                  <span className="stk-right">
                    <span className="p num">{fmtPrice(r.close)}</span>
                    <br />
                    <span className={`c num ${chgCls(r.changePct)}`}>
                      {arrow(r.changePct)}
                      {fmtPct(r.changePct)}
                    </span>
                  </span>
                  <FavStar code={r.code} favs={favs} toggle={toggleFav} />
                </>
              }
            >
              <table className="mini">
                <tbody>
                  <tr>
                    <th>法人連買</th>
                    <td className="r num">{r.streak} 天</td>
                    <th>20 日均成交金額</th>
                    <td className="r num">{r.avgValueYi.toFixed(2)} 億</td>
                  </tr>
                  <tr>
                    <th>月線（20 日均）</th>
                    <td className="r num">{fmtPrice(r.ma20)}</td>
                    <th>季線（60 日均）</th>
                    <td className="r num">{fmtPrice(r.ma60)}</td>
                  </tr>
                </tbody>
              </table>
            </XRow>
          ))}
        </>
      )}
    </>
  );
}

function EtfBrowser({
  favs,
  toggleFav,
  focusCode,
  jumpToScreen,
  onGoDetail,
}: FavProps & {
  focusCode?: string;
  jumpToScreen?: number;
  onGoDetail?: (code: string) => void;
}) {
  const [tab, setTab] = useState<"all" | "bullish" | "long">("all");
  const [cat, setCat] = useState<string>("全部");
  const [q, setQ] = useState("");
  useEffect(() => {
    if (focusCode) {
      setQ(focusCode);
      setTab("all");
    }
  }, [focusCode]);
  useEffect(() => {
    if (jumpToScreen && jumpToScreen > 0) {
      setTab("long");
      const t = window.setTimeout(() => {
        document
          .getElementById("short-screen")
          ?.scrollIntoView({ behavior: "smooth" });
      }, 350);
      return () => window.clearTimeout(t);
    }
  }, [jumpToScreen]);
  const query = useQuery({
    queryKey: ["market-table", "listed"],
    queryFn: () => api.getMarketTable({ market: "listed" }),
    staleTime: 5 * 60 * 1000,
    placeholderData: keepPreviousData,
  });
  const etfData = useQuery({
    queryKey: ["etf-data"],
    queryFn: () => api.getEtfData({}),
    staleTime: 5 * 60 * 1000,
    placeholderData: keepPreviousData,
  });
  const boards = useQuery({
    queryKey: ["stock-boards"],
    queryFn: () => api.getStockBoards({}),
    enabled: tab === "bullish",
    staleTime: 5 * 60 * 1000,
    placeholderData: keepPreviousData,
  });
  // The merged long-term screen: the old 新手 page's long-term ETF
  // table and short-term stock screen, both from getBeginnerLists.
  const beginner = useQuery({
    queryKey: ["beginner-lists"],
    queryFn: () => api.getBeginnerLists({}),
    enabled: tab === "long",
    staleTime: 5 * 60 * 1000,
    placeholderData: keepPreviousData,
  });
  const unitsByCode = useMemo(() => {
    const map = new Map(
      (etfData.data?.rows ?? []).map((r) => [r.code, r.units] as const),
    );
    return map;
  }, [etfData.data]);
  const etfs = useMemo(() => {
    const all = (query.data?.rows ?? []).filter((r) => r.code.startsWith("00"));
    const kw = q.trim().toLowerCase();
    const filtered = all.filter((r) => {
      if (cat !== "全部" && etfCategory(r.name) !== cat) return false;
      if (
        kw &&
        !(
          r.code.toLowerCase().includes(kw) ||
          r.name.toLowerCase().includes(kw)
        )
      )
        return false;
      return true;
    });
    return filtered.slice().sort((a, b) => b.value - a.value).slice(0, 100);
  }, [query.data, q, cat]);

  return (
    <>
        <p className="sub">
          上市 ETF 瀏覽器・價格來源：證交所公開收盤資料
          {query.data?.tradeDate ? `（${query.data.tradeDate}）` : ""}
          ・發行單位數來源：證交所 ETF 基本資料
          {etfData.data?.tradeDate ? `（${etfData.data.tradeDate}）` : ""}
        </p>
        <LabeledSeg label="分頁">
          <div className="seg" role="group" aria-label="ETF 分頁">
            <button
              type="button"
              className={tab === "all" ? "on" : ""}
              onClick={() => setTab("all")}
            >
              全部
            </button>
            <button
              type="button"
              className={tab === "bullish" ? "on" : ""}
              onClick={() => setTab("bullish")}
            >
              明日偏漲
            </button>
            <button
              type="button"
              className={tab === "long" ? "on" : ""}
              onClick={() => setTab("long")}
            >
              長期篩選
            </button>
          </div>
        </LabeledSeg>
        {tab === "bullish" ? (
          boards.isPending ? (
            <p style={{ fontSize: 14 }}>
              模型計算中…（彙整近 66 個交易日全市場行情）
            </p>
          ) : !boards.data?.ok ? (
            <p style={{ fontSize: 14 }}>
              {boards.data?.message ?? "模型資料暫時無法取得。"}
            </p>
          ) : boards.data.etfBullish.length === 0 ? (
            <p style={{ fontSize: 14 }}>
              目前沒有次日上漲機率 ≥ 55% 的上市 ETF（
              {boards.data.tradeDate} 模型計算）。
            </p>
          ) : (
            <>
              <p className="sub">
                {boards.data.tradeDate}{" "}
                模型計算：次日上漲機率 ≥ 55% 的上市 ETF（模型方法見本頁下方
                「榜單與篩選說明」，機率是估計不是保證）
              </p>
              {boards.data.etfBullish.map((r, i) => (
                <BoardRow
                  key={r.code}
                  r={r}
                  rank={i + 1}
                  mode="up"
                  favs={favs}
                  toggleFav={toggleFav}
                />
              ))}
            </>
          )
        ) : tab === "long" ? (
          <LongScreenContent
            beginner={beginner}
            favs={favs}
            toggleFav={toggleFav}
          />
        ) : (
          <>
            <LabeledSeg label="類別">
              <div
                className="seg segwrap"
                role="group"
                aria-label="ETF 類別篩選"
                style={{ marginTop: 2 }}
              >
                {ETF_CATEGORIES.map((c) => (
                  <button
                    key={c}
                    type="button"
                    className={cat === c ? "on" : ""}
                    aria-pressed={cat === c}
                    onClick={() => setCat(c)}
                  >
                    {c}
                  </button>
                ))}
              </div>
            </LabeledSeg>
            <div style={{ margin: "4px 0 10px" }}>
              <input
                type="search"
                aria-label="篩選 ETF 代號或名稱"
                placeholder="輸入代號或名稱篩選"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                style={{
                  width: "100%",
                  border: "1px solid var(--border)",
                  borderRadius: 4,
                  padding: "8px 10px",
                  fontSize: 14,
                  minHeight: 38,
                }}
              />
            </div>
            <WatchJumpLink q={q} onGoDetail={onGoDetail} />
            {query.isPending ? (
              <p style={{ fontSize: 14 }}>載入中…</p>
            ) : (
              <>
                <p className="search-note">
                  依成交金額排序顯示 {etfs.length} 檔（上限 100）・類別依基金名稱關鍵字歸類
                  （交易所行情來源無類別欄位）・規模為估算值（發行單位數 × 收盤價）；
                  殖利率與折溢價不列的原因見下方「榜單與篩選說明」
                </p>
                <table className="hold">
                  <thead>
                    <tr>
                      <th>代號／名稱</th>
                      <th className="hide-m">類別</th>
                      <th className="r">價格</th>
                      <th className="r">漲跌幅</th>
                      <th className="r">規模（估算）</th>
                      <th className="r hide-m">成交金額</th>
                      <th aria-label="最愛" />
                    </tr>
                  </thead>
                  <tbody>
                    {etfs.map((r) => {
                      const units = unitsByCode.get(r.code);
                      return (
                        <tr key={r.code}>
                          <td>
                            <span className="num">{r.code}</span>　{r.name}
                          </td>
                          <td className="hide-m">{etfCategory(r.name)}</td>
                          <td className="r num">{fmtPrice(r.close)}</td>
                          <td className={`r num ${chgCls(r.changePct)}`}>
                            {arrow(r.changePct)}
                            {fmtPct(r.changePct)}
                          </td>
                          <td className="r num">
                            {units != null
                              ? `${fmtInt((units * r.close) / 1e8)} 億`
                              : "—"}
                          </td>
                          <td className="r num hide-m">{fmtInt(r.value)}</td>
                          <td>
                            <FavStar code={r.code} favs={favs} toggle={toggleFav} />
                          </td>
                        </tr>
                      );
                    })}
                    {etfs.length === 0 && (
                      <tr>
                        <td colSpan={7} style={{ color: "var(--dim)" }}>
                          此類別目前沒有符合的 ETF。
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </>
            )}
          </>
        )}
    </>
  );
}

// ---------------------------------------------------------------------------
// 成績（八種方法分開呈現、各自計分：大盤預測模型／口訣預測／技術指標
