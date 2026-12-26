import {
  defineAction,
  type ActionsModule,
} from "./runtime";
import {
  gridSearchResponse,
} from "./backtest-model";
import {
  handleRunGridSearch,
  runGridSearchRequest,
} from "./services/strategy-grid-handler";


export const routesBacktestGrid = {
  runGridSearch: defineAction({
    description:
      "Runs a parameter grid search with multi-symbol broadcasting over the full strategy library （雙均線交叉 / RSI / MACD / 布林帶均值回歸 / 買進持有 / 定期定額 / 動能 / 均值回歸 / ETF 輪動 / 再平衡 / 股息再投入 / 大盤預測模型（技術子模型）; the stop-loss/take-profit overlay's two parameters join the grid when the overlay is enabled): one strategy template is run over the cross product of the given symbols (TAIEX t00 and/or any of the watchlist stocks) and the given parameter grid — each parameter is either fixed at one value or swept over min/max/step. For the two portfolio strategies the symbols are the basket and each combination runs once over the whole basket. Every combination goes through the same core engine as runStrategyBacktest (indicator factory, signal columns, portfolio simulation, portfolio stats) on the same data pipelines and caches. A single run is capped at 1,000 combinations; above the cap it refuses with a message asking to narrow the grid. Rows come back sorted by the chosen metric （總報酬率 default, Sharpe, 獲利因子， 最大回撤 where the smallest drawdown ranks first, or the FinRL-style reward score), each with its full stat block and its reward score. With exactly one symbol and exactly two swept parameters it also returns a heatmap matrix of the sort metric. Layer 4: only the best-ranked combination is re-run once and recorded into the strategy order book / positions; all other combinations stay unrecorded. Paper research only, no trading advice.",
    request: runGridSearchRequest,
    response: gridSearchResponse,
    async handler(ctx, args) {
      return handleRunGridSearch(ctx, args);
    },
  }),
} satisfies ActionsModule;
