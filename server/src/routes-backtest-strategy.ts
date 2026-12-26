import {
  defineAction,
  type ActionsModule,
} from "./runtime";
import {
  strategyBacktestResponse,
} from "./backtest-model";
import {
  handleRunStrategyBacktest,
  runStrategyBacktestRequest,
} from "./services/strategy-backtest-handler";


export const routesBacktestStrategy = {
  runStrategyBacktest: defineAction({
    description:
      "Runs one strategy-library template （雙均線交叉 / MACD 趨勢 / 動能 / 方法 1・大盤預測模型（交易版） / RSI 超買超賣 / 方法 8・布林帶均值回歸 / 均值回歸 / 定期定額 / ETF 輪動 / 再平衡 / 股息再投入 / 買進持有, with the stop-loss/take-profit exit overlay attachable to any signal strategy) over one symbol — the TAIEX index (symbol t00, full history from 1999) or one of the watchlist stocks; the two portfolio strategies run over a basket instead (rotation default 0050/0056/00878/00919/006208, rebalance default 0050 60% / 00679B 40%) — through the vectorbt-style core engine (server/src/engine.ts): indicator-factory columns, crossed_above/crossed_below signal columns, portfolio simulation (long-only all-in/all-out from signals, whole 1,000-share lots for stocks, fractional units for the index, signals computed on the close and executed at the next session's open, fee rate default 0; DCA and dividend reinvestment buy fractional odd lots on their schedules; stops execute intraday at the stop/take price), and portfolio.stats()-equivalent performance metrics against the buy-and-hold benchmark on the same symbol, period and starting cash (for portfolios: the same basket bought and held). Dividend reinvestment uses only the calendar's own ex-dividend records and reports their coverage honestly. Returns the window's price series, indicator overlays, trades, both equity curves and both stat blocks. Layer 4: the run's executions are also recorded into the strategy order book and its end positions replace the strategy's rows in strategy_positions (paper records only; the response figures are computed exactly as before, and it never touches the mantra ledger, prediction locks, daily records or schedules). Paper simulation only — no trading advice. Also returns the FinRL-style multi-objective reward breakdown for the run (annualized return − drawdown/volatility/turnover penalties − real-mode cost ratio + dividend cash-flow bonus, with adjustable weights; an evaluation score only — no existing figure changes). Long-period runs: pass from/to spanning 近 10 年 or 近 20 年 (the TAIEX index history reaches back to 1999; listed stocks and baskets load the backfilled daily bars (STOCK_DAY stored from 2023-01-01, 0050 from 2017-01; 00679B Yahoo Finance bars from its 2017-01-17 listing; other OTC symbols only ~66 sessions) plus 400 days of warmup, and the actual run window converges to the available data, reported in runFrom/runTo — so ETF 輪動's longest genuine span is about 3.9 years and 再平衡 genuinely spans 近 1 / 3 / 5 年 but not 近 10 / 20 年 (00679B listed in 2017)). Unless archive:false is passed, a finished run is also archived into strategy_backtest_archives (template, rangeKey period label, requested and actual dates, annualized/total return, max drawdown, Sharpe, win rate, trade count, benchmark figures, parameter/configuration notes) for the 回測比較 page; the response reports archiveId/archiveNote.",
    request: runStrategyBacktestRequest,
    response: strategyBacktestResponse,
    async handler(ctx, args) {
      return handleRunStrategyBacktest(ctx, args);
    },
  }),
} satisfies ActionsModule;
