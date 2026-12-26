// 回測 page shell (the backtest lab) — the tool tabs. Each tool
// lives in its own module (strategy-single / -grid / -walkforward /
// -compare / -orders / -seasonality) over the shared controls in
// strategy-shared.tsx. The 燈號回放 / 台股燈號回放 tabs
// (signal-replay.tsx, added 2026-12-10 for Phase 1b / Phase 3) are
// the tabs that are not strategy template tools: they validate the
// signal-light rules v1 on the US pool and on the Taiwan watchlist
// pool respectively. Split out of the old 策略 page on 2026-12-01:
// backtests are one-shot historical experiments — they never write
// to the 模擬交易 accounts, and the accounts never feed back here.
//
// 2026-12-11 收斂： the four page-head explainer cards （回測是什麼／
// 交易規則／獎勵函數／定時執行排程） fold into one collapsed card so
// the tools sit above the fold, and the settings the four tools used
// to copy （標的／資金／手續費／零股與還原價／真實模式／獎勵權重）
// live once in the shell's 共用設定 card, shared by all four tools.
//
// 2026-12-12 功能分類按鈕切換 (same pattern as 今日／持股／觀察名單／
// 板塊／行事曆／成績／日報）: the nine tool tabs group into five
// functional groups — 回測工具 (single/grid/Walk-Forward/compare,
// the four sharing 共用設定）, 訂單部位 (orders/positions), 季節性，
// 燈號回放 (US + Taiwan replays) and 說明規則 (the four explainer
// folds). The sticky toolbar under the top bar holds the group
// buttons, the 範本 selector (hidden in 回測比較， which always
// shows all templates) and the current group's own tab switch, so
// the nine tabs stay a within-group switch and never
// fight the group buttons. One group shows at a time (default
// 回測工具）; a tool mounts on first visit only (its queries load
// then, not on page open) and stays mounted hidden afterwards, so
// form state, run results and the query cache survive switching —
// grouping changes presentation only, never numbers or content.
//
// 2026-12-14 回測比較 group (strategy-archive.tsx): templates run
// one by one over the shared date-range presets; every
// explicitly-run single backtest and strategy-comparison row
// archives automatically, and this group lists the archive with
// a 12-template × 6-period （近 1/3/5/10/20 年 + 完整歷史）
// progress matrix plus side-by-side comparison.
//
// 2026-12-14 參數說明： an in-place guide card under 共用設定
// (ParamGuideCard) explains every parameter layer — shared
// settings, date ranges, the 12 templates' defaults, stop overlay,
// portfolio-only options, and each tool's own controls — so the
// meaning of a field and what changing it affects sits next to the
// controls instead of scattered across the tools and 說明規則.
// Text and default annotations only; no numbers or logic change.
//
// 2026-12-14 回測工具排版順序： within the tools group the blocks
// run 範本選擇＋工具分頁 (sticky toolbar) → 性質標示 → 共用設定 →
// 參數說明 → 工具設定／執行 → 結果區. ParamGuideCard collapses to
// one row between the two input cards (it used to sit fully
// expanded there, splitting 共用設定 from the tool and pushing
// 執行／結果 a long scroll down); its folds reorder per active
// tool. Order and fold state only — no numbers, defaults, logic
// or stored data change.
//
// 2026-12-14 性質標示： each group carries a nature tag + one-line
// note under the toolbar so the groups' kinds read at a glance —
// 回測工具 executes, 回測比較 archives results, 訂單部位 holds the
// paper orders / end-of-run position snapshots those runs produced,
// while 季節性 is historical month statistics, not a strategy
// backtest (no template params, no orders/positions, no archive
// rows). Labels only; no numbers or calibers change.
//
// 2026-12-14 回測比較固定看全部： the page-level 範本 selector is
// hidden in the archive group, whose matrix and side-by-side
// comparison always show all 12 templates. A template locked in
// another group stays locked there and reappears on return; it
// simply has no control or status line in 回測比較. The archive
// list keeps its own clearly scoped 存檔範本 filter.
//
// 2026-12-16 轉折通道分段明細 group (channel-tracking.tsx): the
// history half of the channel strategy's 預設建議（預測）, split by
// user decision 「改成拆開放」 the same day — the live half
// （預設建議頭條、現在這一段） sits in the 作戰室 as
// 「轉折通道即時追蹤」; this page keeps P&L vs buy-and-hold 0050,
// per-segment detail and the index/channel chart, all from the
// existing signal + sim ledger via getChannelTracking. Template
// selector hidden here too (the channel is not a backtest
// template); default landing group stays 回測工具.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { qk } from "./query-keys";
import {
  DIRECTION_DOWN_THRESHOLD,
  DIRECTION_UP_THRESHOLD,
} from "../../server/src/shared/constants";
import {
DEFAULT_SHARED_SETTINGS,
RewardExplainerCard,
STRATEGIES,
STRATEGY_GROUPS,
SharedSettingsCard,
TradingRulesCard,
type AppliedParams,
type SharedBacktestSettings,
type StrategyKey,
} from "./strategy-shared";
import { SingleBacktest } from "./strategy-single";
import { GridSearch } from "./strategy-grid";
import { WalkForward } from "./strategy-walkforward";
import { StrategyComparison } from "./strategy-compare";
import { OrderBookTab, PositionsTab, StrategyScheduleCard } from "./strategy-orders";
import { SeasonalityTab } from "./strategy-seasonality";
import { SignalLightReplay, TwSignalLightReplay } from "./signal-replay";
import { BacktestArchiveTab } from "./strategy-archive";
import { ChannelSegmentsTab } from "./channel-tracking";
import { GroupBar, ScrollHint } from "./shared";

type BacktestTab =
  | "channel"
  | "archive"
  | "single"
  | "grid"
  | "wf"
  | "compare"
  | "orders"
  | "positions"
  | "seasonality"
  | "lights"
  | "twlights";

const TABS: Array<{ key: BacktestTab; label: string }> = [
  { key: "channel", label: "轉折通道分段明細" },
  { key: "archive", label: "回測比較" },
  { key: "single", label: "單一回測" },
  { key: "grid", label: "網格搜尋" },
  { key: "wf", label: "Walk-Forward" },
  { key: "compare", label: "回測結果比較" },
  { key: "orders", label: "訂單簿" },
  { key: "positions", label: "回測部位" },
  { key: "seasonality", label: "季節性" },
  { key: "lights", label: "燈號回放" },
  { key: "twlights", label: "台股燈號回放" },
];

/** Tabs that run on the shell's shared settings. */
const SHARED_TABS = new Set<BacktestTab>(["single", "grid", "wf", "compare"]);

type BacktestGroup =
  | "channel"
  | "tools"
  | "archive"
  | "orders"
  | "seasonality"
  | "lights"
  | "guide";

const GROUPS: Array<{
  key: BacktestGroup;
  label: string;
  tabs: BacktestTab[];
  /** Nature tag shown under the toolbar (see header note). */
  nature: string;
  natureClass: string;
  note: string;
}> = [
  {
    key: "channel",
    label: "轉折通道分段明細",
    tabs: ["channel"],
    nature: "歷史分段・損益對照",
    natureClass: "tag ok",
    note: "轉折通道（0050／00631L）歷史每段明細、策略對買進持有 0050 的損益對照與通道走勢圖；即時的預設建議與下一步觸發條件在作戰室「轉折通道即時追蹤」。訊號自 2026-12-21 起為五 k 投票版（之前單一 k=3，歷史段不重算），數字來自通道訊號與模擬帳本。",
  },
  {
    key: "tools",
    label: "回測工具",
    tabs: ["single", "grid", "wf", "compare"],
    nature: "策略回測・執行",
    natureClass: "tag ok",
    note: "選範本與期間執行歷史實驗。單一回測、回測結果比較的結果自動存檔到「回測比較」；紙上訂單與期末部位在「訂單部位」。不寫入真實或模擬帳戶。",
  },
  {
    key: "archive",
    label: "回測比較",
    tabs: ["archive"],
    nature: "策略回測・結果存檔",
    natureClass: "tag ok",
    note: "已執行回測的結果存檔，可並排比較範本與期間；本頁固定顯示全部 12 個範本。不是即時部位，也不代表帳戶持有。",
  },
  {
    key: "orders",
    label: "訂單部位",
    tabs: ["orders", "positions"],
    nature: "策略回測・結果明細",
    natureClass: "tag ok",
    note: "回測產生的紙上訂單與期末部位快照——回測跑完就結束，不延續、不寫入任何帳戶，與今日持有、模擬交易分開計算。",
  },
  {
    key: "seasonality",
    label: "季節性",
    tabs: ["seasonality"],
    nature: "歷史統計・不是策略回測",
    natureClass: "tag mid",
    note: "按標的、完整年度算的月份報酬統計，沒有策略範本參數；不產生訂單或部位，也不寫入「回測比較」存檔。最佳月份組合是樣本內最優，不是策略回測績效。",
  },
  {
    key: "lights",
    label: "燈號回放",
    tabs: ["lights", "twlights"],
    nature: "訊號驗證・歷史回放",
    natureClass: "tag",
    note: "驗證燈號規則的歷史方向與期望值，不是策略範本回測。",
  },
  {
    key: "guide",
    label: "說明規則",
    tabs: [],
    nature: "說明・規則口徑",
    natureClass: "tag",
    note: "回測規則與口徑說明，不執行、不產生結果。",
  },
];

/** One 參數說明 fold: a tappable heading plus term/meaning rows. */
function GuideFold({
  title,
  note,
  open,
  items,
}: {
  title: string;
  note: string;
  open?: boolean;
  items: Array<[string, ReactNode]>;
}) {
  return (
    <details className="bt-fold" open={open}>
      <summary>
        {title}
        <span className="bt-fold-note">{note}</span>
      </summary>
      <div className="bt-fold-body">
        <dl className="param-guide-list">
          {items.map(([term, desc]) => (
            <div key={term}>
              <dt>{term}</dt>
              <dd>{desc}</dd>
            </div>
          ))}
        </dl>
      </div>
    </details>
  );
}

/**
 * 參數說明 card, rendered between 共用設定 and the current tool's
 * own settings card in the 回測工具 group (2026-12-14 排版順序：
 * 範本選擇＋工具分頁 → 共用設定 → 參數說明 → 工具設定／執行 →
 * 結果）. The card collapses to one tappable row so the input flow
 * （共用設定 → 工具參數／期間／執行 → 結果） is never split by the
 * full guide; expanded, its nine folds reorder per active tool
 * (GUIDE_ORDER) with the most relevant fold first and pre-opened,
 * so the explanation sits next to the inputs it explains.
 * Defaults quoted here mirror DEFAULT_SHARED_SETTINGS /
 * DEFAULT_PARAMS / DEFAULT_BASKET / DEFAULT_WEIGHTS in
 * strategy-shared.tsx and each tool's own initial state — keep
 * them in sync when a default changes.
 */
/** Fold order per tool: the current tool's own explanation first,
 *  then the layers that tool's inputs use most （範本參數／停損／
 *  日期／資料長度／共用設定）, the other tools' folds last. */
const GUIDE_ORDER: Record<"single" | "grid" | "wf" | "compare", string[]> = {
  single: ["templates", "stop", "portfolio", "dates", "data", "shared", "grid", "wf", "compare"],
  grid: ["grid", "templates", "dates", "data", "shared", "stop", "portfolio", "wf", "compare"],
  wf: ["wf", "templates", "dates", "data", "shared", "stop", "portfolio", "grid", "compare"],
  compare: ["compare", "templates", "stop", "dates", "data", "shared", "portfolio", "grid", "wf"],
};

function ParamGuideCard({ tab }: { tab: BacktestTab }) {
  const order =
    (GUIDE_ORDER as Partial<Record<BacktestTab, string[]>>)[tab] ??
    GUIDE_ORDER.single;
  const first = order[0];
  const folds: Record<string, ReactNode> = {
    shared: (
      <GuideFold
        key="shared"
        open={first === "shared"}
        title="共用設定"
        note="四個工具共用，改一次全部套用"
        items={[
          [
            "標的",
            <>
              預設<b>加權指數</b>，可改觀察名單個股。組合策略（ETF
              輪動／再平衡）以成分標的為準，不看這個欄位；網格搜尋在自己的卡片多選標的。
            </>,
          ],
          [
            "起始資金",
            <>
              預設 <b>1,000,000 元</b>。影響可買股數與期末金額；報酬率本身大致不受金額大小影響（整股取整時略有差異）。
            </>,
          ],
          [
            "手續費率",
            <>
              預設 <b>0%</b>。真實模式關閉時，報酬是未計成本的毛報酬；把費率調高，淨報酬隨交易次數下降。
            </>,
          ],
          [
            "允許零股買進",
            <>
              預設<b>關</b>：以整股買進，1 張＝1,000
              股，資金不足一張就不買。開啟後可買零股（整數股），資金利用率較高。
            </>,
          ],
          [
            "使用還原價",
            <>
              預設<b>開</b>：價格已還原除權息，長期報酬不被配息跳空低估。關閉則用未還原收盤價。
            </>,
          ],
          [
            "真實模式",
            <>
              預設<b>關</b>（在共用設定的折疊區）。開啟後報酬變為計入成本的淨報酬，並附成本彙總與逐筆訂單；同時出現四個欄位：手續費折扣預設{" "}
              <b>0.6</b>（6 折）、滑價預設 <b>5 bps</b>、成交量佔比上限預設{" "}
              <b>2.5%</b>、交割規則預設<b>寬鬆</b>（可切嚴格 T+2）。
            </>,
          ],
          [
            "獎勵函數權重",
            <>
              預設回撤 <b>1</b>／波動 <b>0.5</b>／成本 <b>1</b>／換手{" "}
              <b>0.5</b>／現金流 <b>1</b>。只影響獎勵分數的算法（排序指標選獎勵分數時才影響排名），不影響報酬本身；公式見「說明規則」。
            </>,
          ],
        ]}
      />
    ),
    dates: (
      <GuideFold
        key="dates"
        open={first === "dates"}
        title="日期範圍"
        note="四個工具各自獨立"
        items={[
          [
            "預設期間",
            <>
              單一回測／網格搜尋／回測結果比較預設<b>近 1 年</b>；Walk-Forward
              預設<b>近 5 年</b>（訓練＋測試窗口需要較長歷史）。
            </>,
          ],
          [
            "可選期間",
            <>
              近 1／3／5／10／20 年、完整歷史（自 <b>1999-01-05</b>{" "}
              起）、自訂起訖日。期間越長，結果越能代表跨多空的表現，但早期市場結構與現在不同。
            </>,
          ],
        ]}
      />
    ),
    templates: (
      <GuideFold
        key="templates"
        open={first === "templates"}
        title="12 個範本與預設參數"
        note="趨勢／震盪／資產配置／基準四類"
        items={[
          [
            "趨勢類",
            <>
              雙均線交叉（快 <b>10</b>／慢 <b>50</b> 日）、MACD 趨勢（快{" "}
              <b>12</b>／慢 <b>26</b>／訊號 <b>9</b> 日）、動能（回看{" "}
              <b>20</b> 日）、方法 1 大盤預測模型（進場機率 ≥<b>{DIRECTION_UP_THRESHOLD}%</b>
              ／出場 ≤<b>{DIRECTION_DOWN_THRESHOLD}%</b>）。期間越短反應越快、交易越頻繁；越長越遲鈍、訊號越少。
            </>,
          ],
          [
            "震盪類",
            <>
              RSI 超買超賣（期間 <b>14</b>／進場下穿 <b>30</b>／出場上穿{" "}
              <b>70</b>）、方法 8 布林帶均值回歸（期間 <b>20</b>／倍數{" "}
              <b>2σ</b>）、均值回歸（均線 <b>20</b> 日／偏離 <b>5%</b>
              ）。門檻越極端，進場越挑、次數越少。
            </>,
          ],
          [
            "資產配置類",
            <>
              定期定額（每次 <b>10,000 元</b>）、ETF 輪動（回看 <b>60</b>{" "}
              日）、再平衡、股息再投入。後兩者沒有數字參數，選項見下一組「組合策略專屬選項」。
            </>,
          ],
          [
            "基準類",
            <>
              買進持有：期初買進、持有到期末，沒有參數，是所有策略的對照基準——跑不贏它，策略就沒有加值。
            </>,
          ],
        ]}
      />
    ),
    stop: (
      <GuideFold
        key="stop"
        open={first === "stop"}
        title="停損停利"
        note="只適用 7 個訊號策略"
        items={[
          [
            "適用範本",
            <>
              雙均線、RSI、MACD、布林帶、動能、均值回歸、方法 1
              共 7 個訊號策略可加掛；資產配置與基準類不適用。
            </>,
          ],
          [
            "預設值",
            <>
              預設<b>關</b>；開啟後停損 <b>8%</b>／停利 <b>15%</b>
              ，以盤中高低點觸發、於停損／停利價執行。回測結果比較會對訊號策略強制套用
              8%／15%，比較時要記得這一點。
            </>,
          ],
        ]}
      />
    ),
    portfolio: (
      <GuideFold
        key="portfolio"
        open={first === "portfolio"}
        title="組合策略專屬選項"
        note="定期定額／ETF 輪動／再平衡"
        items={[
          [
            "定期定額頻率",
            <>
              每月／每週，預設<b>每月</b>第一個交易日買進固定金額，持有不賣出；頻率越高，每次金額不變下總投入越多。
            </>,
          ],
          [
            "ETF 輪動成分",
            <>
              預設 <b>0050、0056、00878、00919、006208</b>
              ；每月底評比過去 N 日（預設 60 日）報酬，持有最強一檔，下個月底再評比換股。
            </>,
          ],
          [
            "再平衡權重與頻率",
            <>
              目標權重預設 <b>0050 60%／00679B 40%</b>，可 2–5
              檔、合計須為 100%；頻率每月／每季，預設<b>每月</b>把各標的調回目標權重。
            </>,
          ],
        ]}
      />
    ),
    grid: (
      <GuideFold
        key="grid"
        open={first === "grid"}
        title="網格搜尋專屬"
        note="窮舉參數組合找最佳"
        items={[
          [
            "標的多選",
            <>
              預設僅<b>加權指數</b>，可多選；組合策略至少 2
              檔且不可含加權指數。
            </>,
          ],
          [
            "掃描／固定",
            <>
              每個參數可切「掃描（最小值／最大值／步進）」或「固定（固定值）」；掃描會窮舉該範圍內所有組合，範圍越大、步進越小，組合數越多。
            </>,
          ],
          [
            "排序指標與上限",
            <>
              5 種：總報酬率／Sharpe／獲利因子／最大回撤越小越好／獎勵分數；單次上限{" "}
              <b>1,000 組</b>。單一標的且恰好掃描兩個參數時，結果另外附熱力圖。最佳組合是樣本內最優，慎防過度配適。
            </>,
          ],
        ]}
      />
    ),
    wf: (
      <GuideFold
        key="wf"
        open={first === "wf"}
        title="Walk-Forward 專屬"
        note="訓練期選參數、測試期看成績"
        items={[
          [
            "窗口長度",
            <>
              訓練期預設 <b>252</b> 個交易日（限 60–1,500）、測試期預設{" "}
              <b>63</b> 日（限 10–500）、滾動步進預設 <b>63</b> 日（限
              10–500）；窗口上限 60 個、每窗口參數組合上限 1,000 組。
            </>,
          ],
          [
            "怎麼判讀",
            <>
              每個窗口在訓練期依排序指標挑最佳參數，再跑測試期；成績只看樣本外（測試期），比網格搜尋的最佳組合更能反映參數是否穩健。
            </>,
          ],
        ]}
      />
    ),
    compare: (
      <GuideFold
        key="compare"
        open={first === "compare"}
        title="回測結果比較專屬"
        note="同標的同期間跑全部範本"
        items={[
          [
            "勾選範本",
            <>
              預設勾選全部 <b>12 個範本</b>
              （可逐個增減），全部用各範本預設參數跑同一標的、同一期間；訊號策略強制套用停損
              8%／停利 15%。
            </>,
          ],
          [
            "排序與鑽入",
            <>
              結果可依 9
              個指標排序（總報酬／年化／Sharpe／最大回撤／命中率／交易次數／基準報酬／超額報酬／獎勵分數），點任一列可鑽進單一回測看完整結果；執行後每列自動存檔到「回測比較」。
            </>,
          ],
        ]}
      />
    ),
    data: (
      <GuideFold
        key="data"
        open={first === "data"}
        title="資料長度與穩健性檢查"
        note="長期間回測的實際區間"
        items={[
          [
            "資料長度限制",
            <>
              加權指數自 1999
              年起完整日線，可完整跑 10／20 年；上市個股已回補日線自
              2023 年起（0050 自 2017 年起）、00679B 自 2017-01-17
              掛牌日起、其他櫃買債券 ETF 約近 66
              個交易日。再平衡（0050 60%／00679B 40%）可完整跑近
              1／3／5 年，10／20 年因 00679B 2017
              年才掛牌仍會收斂。選超出資料範圍的期間時，實際區間會自動收斂，存檔同時記所選期間與實際起訖日——看結果先確認實際區間。
            </>,
          ],
          [
            "檢查鄰近參數穩健性",
            <>
              單一回測專屬：以目前參數為基準，每個參數取 ±1、±2
              步進的鄰近值重跑，看成績是否只在單一點好。買進持有、股息再投入無參數、組合策略不做此檢查。
            </>,
          ],
        ]}
      />
    ),
  };
  return (
    <section className="card param-guide-card" aria-label="回測參數說明">
      <details className="bt-fold param-guide-root">
        <summary>
          參數說明
          <span className="bt-fold-note">
            點開看預設值與影響；依目前工具排序
          </span>
        </summary>
        <div className="bt-fold-body">
          <p className="sub">
            每個參數是什麼意思、預設值是多少、改了會影響什麼，按層次列在下面；只說明，不改任何預設值與計算。
          </p>
          {order.map((k) => folds[k])}
        </div>
      </details>
    </section>
  );
}

export function BacktestPage({
  openLightsPending = false,
  onOpenLightsConsumed,
  openChannelPending = false,
  onOpenChannelConsumed,
}: {
  /** Pending 「看完整回放」 intent from the 成績 page summary card:
   *  land on the 燈號回放 group whenever this page mounts. */
  openLightsPending?: boolean;
  onOpenLightsConsumed?: () => void;
  /** Pending 「看每段明細與損益對照」 intent from the 作戰室
   *  「轉折通道即時追蹤」 group: land on 轉折通道分段明細. */
  openChannelPending?: boolean;
  onOpenChannelConsumed?: () => void;
} = {}) {
  const queryClient = useQueryClient();
  // Selected functional group (see GROUPS); each group remembers
  // the tab last open in it, so returning to a group lands where
  // the reader left it.
  const [group, setGroup] = useState<BacktestGroup>("tools");
  const [tabByGroup, setTabByGroup] = useState<
    Partial<Record<BacktestGroup, BacktestTab>>
  >({
    channel: "channel",
    tools: "single",
    archive: "archive",
    orders: "orders",
    seasonality: "seasonality",
    lights: "lights",
  });
  const currentGroup = GROUPS.find((g) => g.key === group);
  const groupTabs = currentGroup?.tabs ?? [];
  const tab: BacktestTab | null =
    groupTabs.length > 0 ? (tabByGroup[group] ?? groupTabs[0] ?? null) : null;
  // Tools mount on first visit only, then stay mounted hidden:
  // their data loads when their group/tab is first opened, and
  // switching back neither refetches nor loses state/results.
  const [visited, setVisited] = useState<ReadonlySet<BacktestTab>>(
    () => new Set<BacktestTab>(["single"]),
  );
  const [guideVisited, setGuideVisited] = useState(false);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const alignToToolbar = () => {
    // If the toolbar is already stuck to the top (the reader
    // scrolled deep into the previous group), align the new
    // group's top under it instead of leaving the viewport
    // stranded mid-page; near the top, leave the scroll untouched.
    const bar = toolbarRef.current;
    if (!bar) return;
    const stickyTop = Number.parseFloat(getComputedStyle(bar).top) || 0;
    const target =
      bar.getBoundingClientRect().top + window.scrollY - stickyTop;
    if (window.scrollY > target) window.scrollTo({ top: target });
  };
  const markVisited = (t: BacktestTab) =>
    setVisited((v) => (v.has(t) ? v : new Set(v).add(t)));
  useEffect(() => {
    if (!openLightsPending) return;
    setGroup("lights");
    markVisited(tabByGroup.lights ?? "lights");
    onOpenLightsConsumed?.();
    // tabByGroup read once per pending intent; re-running on its
    // changes would yank the reader back to 燈號回放.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openLightsPending]);
  useEffect(() => {
    if (!openChannelPending) return;
    setGroup("channel");
    markVisited("channel");
    onOpenChannelConsumed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openChannelPending]);
  const [applied, setApplied] = useState<AppliedParams | null>(null);
  const [shared, setShared] =
    useState<SharedBacktestSettings>(DEFAULT_SHARED_SETTINGS);
  // Page-level 範本 dropdown: the selected template spans the
  // template tools on this page — each receives it as
  // `lockedStrategy` and locks / filters its own strategy control
  // and results to that template (single backtest, grid search,
  // walk-forward, comparison selection + rows, order book,
  // positions). Picking a template also primes the single-backtest
  // tab with that template (default symbol t00, default params)
  // but stays on the current tab so the tool in view updates in
  // place; 全部範本 (null) unlocks every tool and shows all
  // templates again. 回測比較 always shows all templates, so its
  // group hides this selector and the locked status entirely
  // (the selection itself is preserved for the other groups).
  // Seasonality has no strategy template dimension (it is
  // symbol-based), so the filter does not apply there either.
  const [tplSel, setTplSel] = useState<string>("all");
  const lockedStrategy: StrategyKey | null =
    tplSel === "all" ? null : (tplSel as StrategyKey);
  const lockedLabel =
    lockedStrategy != null
      ? (STRATEGIES.find((s) => s.key === lockedStrategy)?.label ??
        lockedStrategy)
      : null;
  const pickTemplate = (v: string) => {
    setTplSel(v);
    if (v === "all") return;
    setShared((s) => ({ ...s, symbol: "t00" }));
    setApplied({
      symbol: "t00",
      strategy: v as StrategyKey,
      params: {},
      nonce: Date.now(),
    });
  };
  const switchTab = (t: BacktestTab) => {
    setTabByGroup((m) => ({ ...m, [group]: t }));
    markVisited(t);
    if (t === "orders") void queryClient.invalidateQueries({ queryKey: qk.strategyOrders() });
    if (t === "positions") void queryClient.invalidateQueries({ queryKey: qk.strategyPositions() });
    if (t === "archive") void queryClient.invalidateQueries({ queryKey: qk.backtestArchive() });
  };
  const selectGroup = (g: BacktestGroup) => {
    setGroup(g);
    alignToToolbar();
    if (g === "guide") {
      setGuideVisited(true);
      return;
    }
    const tabs = GROUPS.find((x) => x.key === g)?.tabs ?? [];
    const t = tabByGroup[g] ?? tabs[0];
    if (t) {
      markVisited(t);
      if (t === "orders") void queryClient.invalidateQueries({ queryKey: qk.strategyOrders() });
      if (t === "positions") void queryClient.invalidateQueries({ queryKey: qk.strategyPositions() });
      if (t === "archive") void queryClient.invalidateQueries({ queryKey: qk.backtestArchive() });
    }
  };
  // 回測比較 matrix one-tap runs execute in place inside
  // BacktestArchiveTab (current shared settings + template
  // defaults on the TAIEX, archived on finish; completed cells
  // re-test the same way) — no jump to the tools.
  const openArchive = () => {
    setGroup("archive");
    markVisited("archive");
    void queryClient.invalidateQueries({ queryKey: qk.backtestArchive() });
    alignToToolbar();
  };
  const goSingle = () => {
    setGroup("tools");
    setTabByGroup((m) => ({ ...m, tools: "single" }));
    markVisited("single");
    alignToToolbar();
  };
  // 「套用最佳參數」(grid) / a row drill-in (comparison): the shared
  // settings follow the applied configuration, then the single
  // backtest loads the strategy / params and runs immediately.
  const applyToSingle = (a: Omit<AppliedParams, "nonce">) => {
    setShared((s) => ({
      ...s,
      symbol: a.symbol,
      allowOddLot: a.allowOddLot ?? s.allowOddLot,
      useAdjusted: a.useAdjusted ?? s.useAdjusted,
      realMode: a.realMode ?? s.realMode,
      feeDiscount: a.feeDiscount ?? s.feeDiscount,
      slippageBps: a.slippageBps ?? s.slippageBps,
      volumeLimitPct: a.volumeLimitPct ?? s.volumeLimitPct,
      settlementRule: a.settlementRule ?? s.settlementRule,
      reward: a.reward ?? s.reward,
    }));
    setApplied({ ...a, nonce: Date.now() });
    setGroup("tools");
    setTabByGroup((m) => ({ ...m, tools: "single" }));
    markVisited("single");
  };
  return (
    <div className="wrap">
      <div className="backtest-toolbar" ref={toolbarRef}>
        {/* Functional group switcher: sticky under the top bar so
            it stays reachable while scrolling; horizontally
            scrollable on phones. The 範本 selector (except in
            回測比較， fixed to all templates) and the current
            group's tab switch stay resident under it. */}
        <GroupBar
          groups={GROUPS}
          value={group}
          onSelect={selectGroup}
          ariaLabel="回測頁分類"
          className="backtest-groupbar"
        />
        {((group !== "archive" && group !== "channel") || groupTabs.length > 1) && (
          <div className="backtest-controls">
            {group !== "archive" && group !== "channel" && (
              <label
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 8,
                  fontSize: 13.5,
                  fontWeight: 700,
                }}
              >
                範本
                <select
                  className="strat-select"
                  aria-label="選擇回測範本"
                  value={tplSel}
                  onChange={(e) => pickTemplate(e.target.value)}
                >
                  <option value="all">全部範本</option>
                  {STRATEGY_GROUPS.map((g) => (
                    <optgroup key={g} label={g}>
                      {STRATEGIES.filter((s) => s.group === g).map((s) => (
                        <option key={s.key} value={s.key}>
                          {s.label}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </label>
            )}
            {groupTabs.length > 1 && (
              <ScrollHint label="回測工具" className="backtest-tabs-hint">
              <div
                className="seg seg-scroll"
                role="tablist"
                aria-label="回測工具"
                style={{ marginBottom: 0 }}
              >
                {TABS.filter((t) => groupTabs.includes(t.key)).map((t) => (
                  <button
                    key={t.key}
                    type="button"
                    role="tab"
                    aria-selected={tab === t.key}
                    className={tab === t.key ? "on" : ""}
                    onClick={() => switchTab(t.key)}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
              </ScrollHint>
            )}
          </div>
        )}
      </div>
      {currentGroup && (
        <p
          className="backtest-nature"
          role="note"
          aria-label={`${currentGroup.label}性質：${currentGroup.nature}`}
        >
          <span className={currentGroup.natureClass}>{currentGroup.nature}</span>
          <span>{currentGroup.note}</span>
        </p>
      )}
      {group !== "archive" && group !== "channel" && lockedLabel && (
        <p className="sub" role="status" style={{ margin: "0 2px 12px" }}>
          已鎖定範本：<b>{lockedLabel}</b>
          ——各工具只顯示這個範本，選「全部範本」解除。季節性、燈號回放與回測比較不受範本過濾影響（回測比較固定顯示全部範本）。
        </p>
      )}
      {tab != null && SHARED_TABS.has(tab) && (
        <SharedSettingsCard
          value={shared}
          onChange={setShared}
          showSymbol={tab !== "grid"}
          showRules={tab !== "compare"}
        />
      )}
      {tab != null && SHARED_TABS.has(tab) && <ParamGuideCard tab={tab} />}
      {visited.has("channel") && (
        <div style={{ display: tab === "channel" ? undefined : "none" }}>
          <ChannelSegmentsTab />
        </div>
      )}
      {visited.has("single") && (
        <div style={{ display: tab === "single" ? undefined : "none" }}>
        <SingleBacktest
          applied={applied}
          lockedStrategy={lockedStrategy}
          shared={shared}
          onOpenArchive={openArchive}
        />
        </div>
      )}
      {visited.has("grid") && (
        <div style={{ display: tab === "grid" ? undefined : "none" }}>
        <GridSearch
          lockedStrategy={lockedStrategy}
          shared={shared}
          onApply={applyToSingle}
        />
        </div>
      )}
      {visited.has("wf") && (
        <div style={{ display: tab === "wf" ? undefined : "none" }}>
        <WalkForward lockedStrategy={lockedStrategy} shared={shared} />
        </div>
      )}
      {visited.has("compare") && (
        <div style={{ display: tab === "compare" ? undefined : "none" }}>
        <StrategyComparison
          lockedStrategy={lockedStrategy}
          shared={shared}
          onDrill={applyToSingle}
        />
        </div>
      )}
      {visited.has("archive") && (
        <div style={{ display: tab === "archive" ? undefined : "none" }}>
        <BacktestArchiveTab shared={shared} onGoSingle={goSingle} />
        </div>
      )}
      {visited.has("orders") && (
        <div style={{ display: tab === "orders" ? undefined : "none" }}>
        <OrderBookTab lockedStrategy={lockedStrategy} />
        </div>
      )}
      {visited.has("positions") && (
        <div style={{ display: tab === "positions" ? undefined : "none" }}>
        <PositionsTab lockedStrategy={lockedStrategy} />
        </div>
      )}
      {visited.has("seasonality") && (
        <div style={{ display: tab === "seasonality" ? undefined : "none" }}>
        <SeasonalityTab />
        </div>
      )}
      {visited.has("lights") && (
        <div style={{ display: tab === "lights" ? undefined : "none" }}>
        <SignalLightReplay />
        </div>
      )}
      {visited.has("twlights") && (
        <div style={{ display: tab === "twlights" ? undefined : "none" }}>
        <TwSignalLightReplay />
        </div>
      )}
      {guideVisited && (
        <div style={{ display: group === "guide" ? undefined : "none" }}>
        <section className="card" aria-label="回測說明與規則">
          <details className="bt-fold">
            <summary>
              回測・歷史實驗室
              <span className="bt-fold-note">
                先選範本與標的、選期間，跑一次看報酬、回撤、命中率
              </span>
            </summary>
            <div className="bt-fold-body">
              <p className="sub" style={{ marginBottom: 0 }}>
                回測是<b>事前實驗</b>：用歷史驗一個策略行不行，跑完歸檔成一筆紀錄就結束——
                <b>不產生持續的部位，也不寫進任何帳戶</b>。覺得可以，再到「模擬交易」頁開一本帳，
                用未來的真實走勢繼續跑。預測準不準看「成績」頁；三邊的數字分開計算、永不混算。
              </p>
            </div>
          </details>
          <details className="bt-fold">
            <summary>
              交易規則
              <span className="bt-fold-note">漲跌停、升降單位、整股／零股、還原價、真實模式</span>
            </summary>
            <div className="bt-fold-body">
              <TradingRulesCard embedded />
            </div>
          </details>
          <details className="bt-fold">
            <summary>
              獎勵函數
              <span className="bt-fold-note">FinRL 風格多目標評分，公式與權重</span>
            </summary>
            <div className="bt-fold-body">
              <RewardExplainerCard embedded />
            </div>
          </details>
          <details className="bt-fold">
            <summary>
              定時執行排程
              <span className="bt-fold-note">策略引擎的定期執行與下一次日期</span>
            </summary>
            <div className="bt-fold-body">
              <StrategyScheduleCard embedded />
            </div>
          </details>
        </section>
        </div>
      )}
    </div>
  );
}
