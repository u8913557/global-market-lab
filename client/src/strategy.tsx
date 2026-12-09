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
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  RewardExplainerCard,
  STRATEGIES,
  STRATEGY_GROUPS,
  TradingRulesCard,
  type AppliedParams,
  type StrategyKey,
} from "./strategy-shared";
import { SingleBacktest } from "./strategy-single";
import { GridSearch } from "./strategy-grid";
import { WalkForward } from "./strategy-walkforward";
import { StrategyComparison } from "./strategy-compare";
import { OrderBookTab, PositionsTab, StrategyScheduleCard } from "./strategy-orders";
import { SeasonalityTab } from "./strategy-seasonality";
import { SignalLightReplay, TwSignalLightReplay } from "./signal-replay";

export function BacktestPage() {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<
    "single" | "grid" | "wf" | "compare" | "orders" | "positions" | "seasonality" | "lights" | "twlights"
  >("single");
  const [applied, setApplied] = useState<AppliedParams | null>(null);
  // Page-level 範本 dropdown: the selected template spans EVERY
  // tool on this page — each tool receives it as `lockedStrategy`
  // and locks / filters its own strategy control and results to
  // that template (single backtest, grid search, walk-forward,
  // comparison selection + rows, order book, positions). Picking a
  // template also primes the single-backtest tab with that template
  // (default symbol t00, default params) but stays on the current
  // tab so the tool in view updates in place; 全部範本 (null)
  // unlocks every tool and shows all templates again. Seasonality
  // has no strategy template dimension (it is symbol-based), so it
  // is the one tab the filter does not apply to.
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
    setApplied({
      symbol: "t00",
      strategy: v as StrategyKey,
      params: {},
      nonce: Date.now(),
    });
  };
  const switchTab = (t: typeof tab) => {
    setTab(t);
    if (t === "orders") void queryClient.invalidateQueries({ queryKey: ["strategyOrders"] });
    if (t === "positions") void queryClient.invalidateQueries({ queryKey: ["strategyPositions"] });
  };
  return (
    <div className="wrap">
      <section className="card" aria-label="回測是什麼">
        <h2>回測・歷史實驗室</h2>
        <p className="sub" style={{ marginBottom: 0 }}>
          先選策略模板（12
          種），再選標的、選期間，跑一次就得到報酬、回撤、勝率。回測是<b>事前實驗</b>：用歷史驗一個策略行不行，跑完歸檔成一筆紀錄就結束——<b>不產生持續的部位，也不寫進任何帳戶</b>。覺得可以，再到「模擬交易」頁開一本帳，用未來的真實走勢繼續跑。預測準不準看「成績」頁；三邊的數字分開計算、永不混算。
        </p>
      </section>
      <TradingRulesCard />
      <RewardExplainerCard />
      <StrategyScheduleCard />
      <div className="subnav">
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
      <div
        className="seg"
        role="tablist"
        aria-label="回測工具"
        style={{ marginBottom: 0 }}
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === "single"}
          className={tab === "single" ? "on" : ""}
          onClick={() => switchTab("single")}
        >
          單一回測
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "grid"}
          className={tab === "grid" ? "on" : ""}
          onClick={() => switchTab("grid")}
        >
          網格搜尋
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "wf"}
          className={tab === "wf" ? "on" : ""}
          onClick={() => switchTab("wf")}
        >
          Walk-Forward
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "compare"}
          className={tab === "compare" ? "on" : ""}
          onClick={() => switchTab("compare")}
        >
          策略比較
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "orders"}
          className={tab === "orders" ? "on" : ""}
          onClick={() => switchTab("orders")}
        >
          訂單簿
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "positions"}
          className={tab === "positions" ? "on" : ""}
          onClick={() => switchTab("positions")}
        >
          回測部位
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "seasonality"}
          className={tab === "seasonality" ? "on" : ""}
          onClick={() => switchTab("seasonality")}
        >
          季節性
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "lights"}
          className={tab === "lights" ? "on" : ""}
          onClick={() => switchTab("lights")}
        >
          燈號回放
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "twlights"}
          className={tab === "twlights" ? "on" : ""}
          onClick={() => switchTab("twlights")}
        >
          台股燈號回放
        </button>
      </div>
      </div>
      {lockedLabel && (
        <p className="sub" role="status" style={{ margin: "0 2px 12px" }}>
          已鎖定範本：<b>{lockedLabel}</b>
          ——本頁各回測工具（單一回測、網格搜尋、Walk-Forward、策略比較、訂單簿、回測部位）都只顯示這個範本的內容，各工具的策略選單已鎖定；選「全部範本」即可解除鎖定、顯示全部。季節性分析以標的為單位、沒有範本維度，不受此過濾影響；燈號回放與台股燈號回放驗證的是燈號規則 v1（美股／台股觀察名單池），也不受範本過濾影響。
        </p>
      )}
      <div style={{ display: tab === "single" ? undefined : "none" }}>
        <SingleBacktest applied={applied} lockedStrategy={lockedStrategy} />
      </div>
      <div style={{ display: tab === "grid" ? undefined : "none" }}>
        <GridSearch
          lockedStrategy={lockedStrategy}
          onApply={(a) => {
            setApplied({ ...a, nonce: Date.now() });
            setTab("single");
          }}
        />
      </div>
      <div style={{ display: tab === "wf" ? undefined : "none" }}>
        <WalkForward lockedStrategy={lockedStrategy} />
      </div>
      <div style={{ display: tab === "compare" ? undefined : "none" }}>
        <StrategyComparison
          lockedStrategy={lockedStrategy}
          onDrill={(a) => {
            setApplied({ ...a, nonce: Date.now() });
            setTab("single");
          }}
        />
      </div>
      <div style={{ display: tab === "orders" ? undefined : "none" }}>
        <OrderBookTab lockedStrategy={lockedStrategy} />
      </div>
      <div style={{ display: tab === "positions" ? undefined : "none" }}>
        <PositionsTab lockedStrategy={lockedStrategy} />
      </div>
      <div style={{ display: tab === "seasonality" ? undefined : "none" }}>
        <SeasonalityTab />
      </div>
      <div style={{ display: tab === "lights" ? undefined : "none" }}>
        <SignalLightReplay />
      </div>
      <div style={{ display: tab === "twlights" ? undefined : "none" }}>
        <TwSignalLightReplay />
      </div>
    </div>
  );
}
