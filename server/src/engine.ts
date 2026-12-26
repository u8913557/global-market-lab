// ---------------------------------------------------------------------------
// 策略研究引擎・核心 (strategy research core engine) — barrel（P2 拆分）
//
// 實作依既有分段拆到 server/src/engine/ 九個子模組：
//   foundation（Bars/守門/格式化）→ indicators（指標工廠）→
//   signal-lights（燈號）→ patterns（型態掃描）→ sr-vol（支撐壓力/ATR）→
//   market-rules（交叉/tick/漲跌停/日曆）→ simulation（單標的模擬/real-mode）→
//   portfolio-sims（DCA/股息/多資產）→ metrics-templates（績效/範本/估值）
// 相依方向單向、無循環；本檔只 re-export 原 engine.ts 的公開 API
// （107 個名稱不變），呼叫端 import 路徑不變。子模組內部 helper
// （finiteOr、pivotIndices、limitBlock 等）只在 engine/ 內互用、
// 不經 barrel 暴露。設計背景見 foundation.ts 檔頭。
// ---------------------------------------------------------------------------

export { type Bars, forwardFillFinite, barsFromRows } from "./engine/foundation";
export { smaSeries, emaSeries, rsiSeries, returnsSeries, type MacdSeries, macdSeries, type BbandsSeries, bbandsSeries, type StochSeries, stochSeries, IndicatorFactory } from "./engine/indicators";
export { type SignalRuleCandidateKey, type SignalRuleKey, type SignalRuleCandidate, SIGNAL_RULE_CANDIDATES, signalRuleCandidate, avoidConfirmationPassed, SIGNAL_LIGHT_THRESHOLDS, type SignalLightKind, type SignalCondition, type SignalConditionGroup, type SignalIndicators, type SignalLightResult, type SignalIndicatorSeries, computeSignalIndicators, computeSignalLight, signalLightAt } from "./engine/signal-lights";
export { type PatternCategory, type PatternKind, type PatternHit, type PatternScanResult, scanPatterns } from "./engine/patterns";
export { SR_VOL_THRESHOLDS, type SrVolCategory, type SrVolKind, type SrLevel, type SrLevelWithDistance, type SrVolHit, type SrVolResult, type AtrSemantics, atrColumn, atrLast, scanSrVol } from "./engine/sr-vol";
export { crossedAbove, crossedBelow, type TickKind, type TickBand, TICK_TABLE_STOCK, TICK_TABLE_ETF, tickSizeFor, isValidTickPrice, roundToTickPrice, limitUpPrice, limitDownPrice, isTradingDay, nextTradingDay, prevTradingDay, countTradingDays, type BlockedSignal } from "./engine/market-rules";
export { type SimOptions, type RealModeOptions, settlementRuleOf, type SimOrder, type CostSummary, taxRateForKind, EXECUTION_THRESHOLDS, realCommission, realTax, slippageFraction, type FillResult, computeFill, OrderBook, fillNote, type SimTrade, type SimResult, simulateFromSignals, simulateBuyHold } from "./engine/simulation";
export { type DcaResult, simulateDca, type DividendRecord, type DividendEvent, type DividendResult, simulateDividendReinvest, type BasketSeries, type PortfolioLeg, type MultiSimResult, simulateBasketBuyHold, simulateRotation, simulateRebalance } from "./engine/portfolio-sims";
export { type PerfStats, computeStats, type DrawdownEvent, type DrawdownAnalysis, computeDrawdowns, type StrategyId, type StrategyParams, type ValuedPosition, valuePositions, channelVoteTarget, crossCheckBasePrice, DEFAULT_STRATEGY_PARAMS, type OverlaySeries, type StrategySignals, buildStrategySignals } from "./engine/metrics-templates";
