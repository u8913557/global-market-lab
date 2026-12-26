// strategy-shared — barrel（P3 拆分）：實作在 ./strategy-shared/ 子模組，
// 對外 export 名稱與拆分前逐一相同，呼叫端 import 路徑不變。
export { fmtWan, fmtWanSigned, FIELDS, STRATEGIES, STRATEGY_GROUPS, SIGNAL_STRATEGY_KEYS, MULTI_STRATEGY_KEYS, STOP_FIELDS, PARAM_FIELDS, paramFieldsFor, DEFAULT_PARAMS, DEFAULT_BASKET, DEFAULT_WEIGHTS, StrategySelect, BasketPicker, WeightsEditor, OTC_CODES, isoOf, yearsAgoIso, rangeNote } from "./strategy-shared/catalog";
export type { Backtest, RunArgs, RobResult, RobArgs, Stats, StrategyKey, RangeKey, WeightRow } from "./strategy-shared/catalog";
export { NAVY, GOLD, ACCENT, GREY, GRID, DIM, UP, DOWN, linePath, OVERLAY_COLORS, PriceChart, OscChart, EquityChart, DrawdownChart } from "./strategy-shared/charts";
export { ratio, rate, StatsTable, chgText, RulesToggles, ORDER_STATUS_LABEL, ORDER_REASON_LABEL, RealModeControls, CostSummaryBoxes } from "./strategy-shared/controls";
export type { StratCosts, StratOrder, SettlementRule } from "./strategy-shared/controls";
export { DEFAULT_REWARD_WEIGHTS, REWARD_WEIGHT_FIELDS, rewardArgsOf, RewardWeightsControls, pts, RewardBreakdown, RewardExplainerCard, OrdersTable, TickTable, TradingRulesCard } from "./strategy-shared/reward-orders";
export type { Reward, RewardWeightsState, TradingRules } from "./strategy-shared/reward-orders";
export { SORT_OPTIONS, PARAM_SHORT, GRID_DEFAULT_SPECS, ALL_SYMBOLS, DEFAULT_SHARED_SETTINGS, sharedArgsOf, SharedSettingsCard, DateRangeControls, rangeDates, AnchorChips, StaleResultCard, useLockedResult, ResultStateCards } from "./strategy-shared/grid-settings";
export type { AppliedParams, GridResult, GridArgs, GridRow, SortKey, SpecState, SharedBacktestSettings } from "./strategy-shared/grid-settings";
