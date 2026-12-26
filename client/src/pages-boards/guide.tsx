// pages-boards/guide — P3 自 pages-boards.tsx 拆出（原檔改為 barrel，
// import 路徑不變）；本檔內容為原檔逐字搬移，行為不變。
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { api } from "../api";
import type { ApiResponse } from "../api";
import { PageLink } from "../shared";
import { DIRECTION_DOWN_THRESHOLD, DIRECTION_UP_THRESHOLD } from "../../../server/src/shared/constants";

export type Ledger = ApiResponse<typeof api, "getLedger">;
export type FavProps = { favs: Set<string>; toggleFav: (code: string) => void };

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
        ±5）調整；權重自訂並公開，與大盤模型同一套方法。{`次日上漲機率 ≥${DIRECTION_UP_THRESHOLD}% 記偏漲、≤${DIRECTION_DOWN_THRESHOLD}% 記偏跌、其餘持平`}。機率是模型估計，不是保證。
      </p>
      <h3 style={{ marginTop: 16 }}>美股版（連漲／連空／排行／因子選股）</h3>
      <p style={{ fontSize: 14 }}>
        連漲榜／連空榜與事實榜的市場切換都有「美股」：範圍是觀察名單的 14 檔美股，
        資料為 Yahoo Finance 日線（美元）。連漲／連空用同一套個股模型（近 40
        日上漲比例＋5 日動能＋月線乖離，門檻 {`${DIRECTION_UP_THRESHOLD}／${DIRECTION_DOWN_THRESHOLD}`}），驗證基準改用 S&P
        500（^GSPC）。事實榜美股版只做漲幅／跌幅／成交量／成交金額（＝成交量
        × 收盤價，美元）／一年新高／新低；連買／連賣與融資沒有美股法人與融資資料來源，不做。
        每行附訊號燈（與觀察名單同一套燈號引擎）與方法6・下週預測（週期望值）為附加欄。
        因子選股美股版是縮減版：只做動能／波動／技術面三個家族（Yahoo
        日線與本站指標工廠計算），價值／品質／成長／新聞情緒沒有美股來源，不做。
      </p>
      <h3 style={{ marginTop: 16 }}>ETF 卡片列表（分類／年報酬／週KD／殖利率）</h3>
      <p style={{ fontSize: 14 }}>
        範圍為上市＋上櫃 ETF；上櫃 ETF 櫃買中心無歷史除息彙總與 ETF 基本資料，殖利率/月配息標籤/規模逐欄標示無資料，分類依代號尾碼與名稱判定。
        分類標籤為多標籤（一檔可同時屬多類）：主動式與槓桿反向依證交所 ETF
        基本資料（t187ap47_L）的基金類型判定、代號尾碼（A/D 主動式、L/R
        槓桿反向、B 債券）交叉確認；高股息／美股型／市值型／債券／海外／主題依基金名稱與追蹤指數名稱關鍵字歸類，名稱看不出來的檔在程式內有人工對照表維護；
        月配息不看名稱，依證交所除權除息計算結果表（TWT49U）的實際除息間隔判定（近
        12 個月至少 3 次、間隔中位數 ≤ 40 天且最近一次在 50 天內）。
        全部標籤都不符合的檔列「未歸類」（含新上市待歸類），不硬塞分類。
        年報酬為價格報酬（未含配息）：以約 52 週前的週取樣收盤（證交所
        MI_INDEX 每週取樣一日）為基準；上市未滿一年者改列上市以來報酬並標示天數，不年化灌水。
        週KD(9) 以週取樣收盤計算（收盤近似，與專注頁 KD 同一口徑）。
        殖利率為近 12 個月實際配息合計 ÷ 最新收盤價（TWT49U
        逐次除息金額加總；證交所殖利率彙總 BWIBBU 僅含個股、不含 ETF，
        故不用該表）；上市未滿一年者為實際合計、未年化，卡上會標示；
        近 12 個月無配息者直接標示，不給假殖利率。
        價值排序未提供：ETF 無可靠估值口徑（折溢價需逐檔淨值、官方無彙總來源），
        不以他欄冒充。規模為估算值：發行單位數（t187ap47_L）× 最新收盤價。
      </p>
      <h3 style={{ marginTop: 16 }}>長期篩選（ETF）</h3>
      <p style={{ fontSize: 14 }}>
        篩選想法：先看流動性（近 20 日平均成交金額，金額大代表買賣容易）、再看規模與期間漲跌、最大跌幅
        （回檔時跌多深）。規模為估算值：發行單位數（證交所 ETF 基本資料）× 最新收盤價；
        殖利率口徑見上方「ETF 卡片列表」一節；
        折溢價需逐檔淨值，官方無彙總來源，不在 ETF 瀏覽器列出，不以他欄冒充。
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
