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
// the nine tabs stay a within-group switch and never fight the group buttons. One group shows at a time (default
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
import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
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

type BacktestTab =
  | "single"
  | "grid"
  | "wf"
  | "compare"
  | "archive"
  | "orders"
  | "positions"
  | "seasonality"
  | "lights"
  | "twlights";

const TABS: Array<{ key: BacktestTab; label: string }> = [
  { key: "single", label: "單一回測" },
  { key: "grid", label: "網格搜尋" },
  { key: "wf", label: "Walk-Forward" },
  { key: "compare", label: "策略比較" },
  { key: "archive", label: "回測比較" },
  { key: "orders", label: "訂單簿" },
  { key: "positions", label: "回測部位" },
  { key: "seasonality", label: "季節性" },
  { key: "lights", label: "燈號回放" },
  { key: "twlights", label: "台股燈號回放" },
];

/** Tabs that run on the shell's shared settings. */
const SHARED_TABS = new Set<BacktestTab>(["single", "grid", "wf", "compare"]);

type BacktestGroup =
  | "tools"
  | "archive"
  | "orders"
  | "seasonality"
  | "lights"
  | "guide";

const GROUPS: Array<{ key: BacktestGroup; label: string; tabs: BacktestTab[] }> = [
  { key: "tools", label: "回測工具", tabs: ["single", "grid", "wf", "compare"] },
  { key: "archive", label: "回測比較", tabs: ["archive"] },
  { key: "orders", label: "訂單部位", tabs: ["orders", "positions"] },
  { key: "seasonality", label: "季節性", tabs: ["seasonality"] },
  { key: "lights", label: "燈號回放", tabs: ["lights", "twlights"] },
  { key: "guide", label: "說明規則", tabs: [] },
];

export function BacktestPage() {
  const queryClient = useQueryClient();
  // Selected functional group (see GROUPS); each group remembers
  // the tab last open in it, so returning to a group lands where
  // the reader left it.
  const [group, setGroup] = useState<BacktestGroup>("tools");
  const [tabByGroup, setTabByGroup] = useState<
    Partial<Record<BacktestGroup, BacktestTab>>
  >({ tools: "single", archive: "archive", orders: "orders", seasonality: "seasonality", lights: "lights" });
  const groupTabs = GROUPS.find((g) => g.key === group)?.tabs ?? [];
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
    if (t === "orders") void queryClient.invalidateQueries({ queryKey: ["strategyOrders"] });
    if (t === "positions") void queryClient.invalidateQueries({ queryKey: ["strategyPositions"] });
    if (t === "archive") void queryClient.invalidateQueries({ queryKey: ["backtestArchive"] });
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
      if (t === "orders") void queryClient.invalidateQueries({ queryKey: ["strategyOrders"] });
      if (t === "positions") void queryClient.invalidateQueries({ queryKey: ["strategyPositions"] });
      if (t === "archive") void queryClient.invalidateQueries({ queryKey: ["backtestArchive"] });
    }
  };
  // 回測比較 matrix one-tap runs execute in place inside
  // BacktestArchiveTab (current shared settings + template
  // defaults on the TAIEX, archived on finish; completed cells
  // re-test the same way) — no jump to the tools.
  const openArchive = () => {
    setGroup("archive");
    markVisited("archive");
    void queryClient.invalidateQueries({ queryKey: ["backtestArchive"] });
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
        <nav className="backtest-groupbar" aria-label="回測頁分類">
          {GROUPS.map((g) => (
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
        {(group !== "archive" || groupTabs.length > 1) && (
          <div className="backtest-controls">
            {group !== "archive" && (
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
            )}
          </div>
        )}
      </div>
      {group !== "archive" && lockedLabel && (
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
