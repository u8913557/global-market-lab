import {
  defineAction,
  type ActionsModule,
} from "./runtime";
import {
  robustnessResponse,
  walkForwardResponse,
} from "./backtest-model";
import {
  handleRunWalkForward,
  runWalkForwardRequest,
  handleRunRobustnessCheck,
  runRobustnessCheckRequest,
} from "./services/strategy-walkforward-handler";


export const routesBacktestWalkforward = {
  runWalkForward: defineAction({
    description:
      "Runs a walk-forward validation for one strategy-library template over ONE symbol (TAIEX t00 or one of the watchlist stocks) — or, for the two portfolio strategies （ETF 輪動 / 再平衡）, over the configured basket: the requested range is cut into consecutive windows of trainDays training sessions + testDays test sessions, rolling forward by stepDays. In each window the best parameter combination is picked on the TRAIN slice only (same parameter-grid format, 1,000-combination cap and sort metrics as runGridSearch; the stop overlay's parameters join the grid when enabled), then that combination is run untouched on the following TEST slice. At most 60 windows per run; above the cap it refuses with a message. Returns every window (dates, winning parameters, test-slice total return / Sharpe / max drawdown / closed trades), the out-of-sample summary (stitched test-period total return, mean per-window return, the mean FinRL-style reward score across test windows, profitable-window share, and parameter stability — the most frequent winning combination and its count) and the stitched out-of-sample equity curve. Same engine and data pipelines as runStrategyBacktest. Layer 4: only the most-stable (most frequent winning) parameter combination is re-run over the full range and recorded into the strategy order book / positions; per-window orders stay unrecorded. Paper research, no trading advice.",
    request: runWalkForwardRequest,
    response: walkForwardResponse,
    async handler(ctx, args) {
      return handleRunWalkForward(ctx, args);
    },
  }),
  runRobustnessCheck: defineAction({
    description:
      "Runs a robustness (sensitivity) check for one single-symbol strategy template over one symbol: starting from the given parameter set, every parameter of the strategy (plus the stop overlay's two parameters when the overlay is enabled) is varied by ±1 and ±2 grid steps (steps default to the grid search's step definitions and may be overridden per parameter; values are clamped to the same allowed ranges as the single backtest), and the full cross product of neighbouring combinations is re-run through the same engine over the same range as a single backtest. Returns the base combination's stats, every neighbouring combination with its full stat row, the performance range (total return and Sharpe: best / worst / median), the share of neighbours with a positive return, the largest deviation from the base return, and a plain-language sensitivity conclusion. The portfolio strategies （ETF 輪動 / 再平衡） are not supported here — sweep their lookback in the grid search instead. Read-only paper research, no trading advice.",
    request: runRobustnessCheckRequest,
    response: robustnessResponse,
    async handler(ctx, args) {
      return handleRunRobustnessCheck(ctx, args);
    },
  }),
} satisfies ActionsModule;
