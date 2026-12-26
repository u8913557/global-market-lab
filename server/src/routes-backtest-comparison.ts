import {
  defineAction,
  type ActionsModule,
} from "./runtime";
import {
  comparisonResponse,
} from "./backtest-model";
import {
  handleRunStrategyComparison,
  runStrategyComparisonRequest,
} from "./services/strategy-comparison-handler";


export const routesBacktestComparison = {
  runStrategyComparison: defineAction({
    description:
      "Runs the phase-4 strategy comparison: every strategy-library template (or a chosen subset) over one symbol (TAIEX t00 or one of the watchlist stocks) and one period, each with its default parameters — signal strategies with the stop-loss/take-profit overlay at its defaults （停損 8% / 停利 15%), DCA monthly NT$10,000, ETF rotation over the default five-ETF basket, rebalancing at 0050 60% / 00679B 40% monthly, dividend reinvestment only when the symbol has calendar dividend records (its row reports inapplicability otherwise). Returns one row per strategy with total return, Sharpe, max drawdown, win rate, trade count, the same-period buy-and-hold benchmark return and the FinRL-style reward score, all computed live through the same core engine. Layer 4: each strategy that actually ran also records all of its orders into the strategy order book and replaces its strategy_positions rows with the run's end holdings. Paper research — no trading advice. Unless archive:false is passed, every template row that ran is also archived into strategy_backtest_archives (with the rangeKey period label, e.g. 10y/20y) for the 回測比較 page; the response reports archivedCount.",
    request: runStrategyComparisonRequest,
    response: comparisonResponse,
    async handler(ctx, args) {
      return handleRunStrategyComparison(ctx, args);
    },
  }),
} satisfies ActionsModule;
