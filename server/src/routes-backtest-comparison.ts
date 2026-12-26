import {
  defineAction,
  z,
  type ActionsModule,
} from "./runtime";
import {
  DEFAULT_ROTATION_BASKET,
  LIBRARY_ORDER,
  SIGNAL_STRATEGIES,
  STRATEGY_GROUPS,
  backtestConfigNote,
  backtestRangeKeyArg,
  comparisonResponse,
  configFromArgs,
  costsToOut,
  loadBasket,
  ordersFromLegs,
  ordersFromRealOrders,
  ordersFromTrades,
  realModeOf,
  recordBacktestArchive,
  recordStrategyRun,
  rewardFillsFromMulti,
  rewardFillsFromSim,
  rewardForRun,
  rewardWeightsArg,
  rewardWeightsFromArgs,
  runMultiWindow,
  runWindowBacktest,
  simDividendsOf,
  statsToOut,
  strategyEnum,
  type BacktestArchiveInput,
  type BasketLoad,
  type ComparisonOut,
  type RewardCalc,
} from "./backtest-model";
import {
  DEFAULT_STRATEGY_PARAMS,
  barsFromRows,
  computeStats,
  simulateBuyHold,
  simulateDca,
  simulateDividendReinvest,
  type Bars,
  type CostSummary,
  type DividendRecord,
  type PerfStats,
  type SimTrade,
  type StrategyId,
  type StrategyParams,
} from "./engine";
import { NAME_BY_SYMBOL } from "./shared-market-runtime";
import {
  STRATEGY_LABELS,
  loadStrategyBars,
} from "./market-strategy-bars";
import {
  ensureCorporateActions,
  loadDividendRecords,
  tickKindOf,
  type StrategyBarsResult,
} from "./shared-backtest-model";
import { indicatorFactory } from "./shared-prediction-engine";

export const routesBacktestComparison = {
  runStrategyComparison: defineAction({
    description:
      "Runs the phase-4 strategy comparison: every strategy-library template (or a chosen subset) over one symbol (TAIEX t00 or one of the watchlist stocks) and one period, each with its default parameters — signal strategies with the stop-loss/take-profit overlay at its defaults （停損 8% / 停利 15%), DCA monthly NT$10,000, ETF rotation over the default five-ETF basket, rebalancing at 0050 60% / 00679B 40% monthly, dividend reinvestment only when the symbol has calendar dividend records (its row reports inapplicability otherwise). Returns one row per strategy with total return, Sharpe, max drawdown, win rate, trade count, the same-period buy-and-hold benchmark return and the FinRL-style reward score, all computed live through the same core engine. Layer 4: each strategy that actually ran also records all of its orders into the strategy order book and replaces its strategy_positions rows with the run's end holdings. Paper research — no trading advice. Unless archive:false is passed, every template row that ran is also archived into strategy_backtest_archives (with the rangeKey period label, e.g. 10y/20y) for the 回測比較 page; the response reports archivedCount.",
    request: z.object({
      symbol: z.string().min(1).max(10),
      strategies: z.array(strategyEnum).min(1).max(12).optional(),
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      initCash: z.number().min(1000).max(1000000000000).optional(),
      feePct: z.number().min(0).max(1).optional(),
      realMode: z.boolean().optional(),
      feeDiscount: z.number().min(0).max(1).optional(),
      slippageBps: z.number().min(0).max(1000).optional(),
      volumeLimitPct: z.number().min(0.01).max(100).optional(),
      settlementRule: z.enum(["loose", "strict"]).optional(),
      ...rewardWeightsArg,
      rangeKey: backtestRangeKeyArg,
      archive: z.boolean().optional(),
    }),
    response: comparisonResponse,
    async handler(ctx, args): Promise<ComparisonOut> {
      const startedAt = Date.now();
      const fail = (message: string): ComparisonOut => ({
        ok: false,
        message,
        symbol: args.symbol,
        name:
          args.symbol === "t00"
            ? "加權指數"
            : (NAME_BY_SYMBOL.get(args.symbol) ?? args.symbol),
        isIndex: args.symbol === "t00",
        runFrom: null,
        runTo: null,
        sessions: 0,
        elapsedMs: Date.now() - startedAt,
        archivedCount: 0,
        rows: [],
      });
      if (args.symbol !== "t00" && !NAME_BY_SYMBOL.has(args.symbol)) {
        return fail("不支援的標的代號，請選擇加權指數或觀察名單。");
      }
      if (args.from > args.to) {
        return fail("起始日期不可晚於結束日期。");
      }
      const wanted = new Set(
        (args.strategies ?? LIBRARY_ORDER) as StrategyId[],
      );
      const order = LIBRARY_ORDER.filter((s) => wanted.has(s));
      const initCash = args.initCash ?? 1000000;
      const feeRate = (args.feePct ?? 0) / 100;
      const params: StrategyParams = { ...DEFAULT_STRATEGY_PARAMS };

      let loaded: StrategyBarsResult;
      try {
        await ensureCorporateActions(ctx);
        loaded = await loadStrategyBars(ctx, args.symbol, args.from, args.to);
      } catch {
        return fail("歷史資料暫時無法取得，請稍後再試。");
      }
      const allRows = loaded.rows;
      let runStart = -1;
      let runEnd = -1;
      allRows.forEach((r, i) => {
        if (runStart < 0 && r.date >= args.from) runStart = i;
        if (r.date <= args.to) runEnd = i;
      });
      if (runStart < 0 || runEnd < runStart) {
        return fail(
          `所選區間（${args.from} 至 ${args.to}）沒有可用交易日資料；此標的的資料範圍為 ${allRows[0]?.date ?? "—"} 至 ${allRows[allRows.length - 1]?.date ?? "—"}。`,
        );
      }
      const sessions = runEnd - runStart + 1;
      if (sessions < 20) {
        return fail(
          `區間內僅 ${sessions} 個交易日，不足以比較（至少需要 20 個交易日）。`,
        );
      }
      const uptoBars: Bars = barsFromRows(allRows.slice(0, runEnd + 1));
      const winBars: Bars = barsFromRows(allRows.slice(runStart, runEnd + 1));
      const seriesKey = `${args.symbol}|${allRows[0]?.date ?? ""}|${allRows[runEnd]?.date ?? ""}|${runEnd + 1}`;
      const cmpConfig = configFromArgs({
        realMode: args.realMode,
        feeDiscount: args.feeDiscount,
        slippageBps: args.slippageBps,
        volumeLimitPct: args.volumeLimitPct,
        settlementRule: args.settlementRule,
      });
      const opts = {
        initCash,
        lotSize: loaded.isIndex ? 0 : 1000,
        feeRate,
        tickKind: tickKindOf(args.symbol),
        realMode: realModeOf(cmpConfig),
      };
      const bench = simulateBuyHold(winBars, opts);

      // Reward layer: weights + the main symbol's calendar
      // dividend records (loaded once; basket members load lazily
      // through the cache below).
      const cmpRewardWeights = rewardWeightsFromArgs(args);
      const cmpSymbolRecords = new Map<string, DividendRecord[]>();
      if (!loaded.isIndex) {
        const cov = await loadDividendRecords(ctx, args.symbol);
        if (cov.records.length > 0) {
          cmpSymbolRecords.set(args.symbol, cov.records);
        }
      }
      const cmpBasketRecordsCache = new Map<
        string,
        Map<string, DividendRecord[]>
      >();
      const getBasketRecords = async (
        symbols: string[],
      ): Promise<Map<string, DividendRecord[]>> => {
        const key = symbols.join(",");
        const hit = cmpBasketRecordsCache.get(key);
        if (hit) return hit;
        const map = new Map<string, DividendRecord[]>();
        for (const s of symbols) {
          const cov = await loadDividendRecords(ctx, s);
          if (cov.records.length > 0) map.set(s, cov.records);
        }
        cmpBasketRecordsCache.set(key, map);
        return map;
      };
      const rewardScoreOf = (r: RewardCalc | null): number | null =>
        r == null ? null : Math.round(r.score * 10000) / 100;
      const winFrom = winBars.dates[0] ?? "";
      const winTo = winBars.dates[winBars.dates.length - 1] ?? "";

      const rows: ComparisonOut["rows"] = [];
      // 回測存檔： collect one archive input per template row that
      // ran; written after the loop (source "compare").
      const archiveInputs: BacktestArchiveInput[] = [];
      const rowFromStats = (
        strategy: StrategyId,
        stats: PerfStats,
        tradeCount: number,
        paramsNote: string,
        costs: CostSummary | null = null,
        rewardScore: number | null = null,
        meta?: {
          symbol: string;
          symbolName: string;
          runFrom: string;
          runTo: string;
          sessions: number;
        },
      ): ComparisonOut["rows"][number] => {
        const out = statsToOut(stats);
        if (args.archive !== false) {
          archiveInputs.push({
            strategy,
            symbol: meta?.symbol ?? args.symbol,
            symbolName: meta?.symbolName ?? loaded.name,
            source: "compare",
            rangeKey: args.rangeKey ?? "custom",
            requestedFrom: args.from,
            requestedTo: args.to,
            runFrom: meta?.runFrom ?? winFrom,
            runTo: meta?.runTo ?? winTo,
            sessions: meta?.sessions ?? sessions,
            paramsNote,
            configNote: backtestConfigNote({
              initCash,
              feePct: args.feePct ?? 0,
              config: cmpConfig,
            }),
            initCash,
            stats,
            tradeCount,
            rewardScore,
          });
        }
        return {
          strategy,
          label: STRATEGY_LABELS[strategy],
          group: STRATEGY_GROUPS[strategy],
          ok: true,
          message: "",
          paramsNote,
          totalReturnPct: out.totalReturnPct,
          annualReturnPct: out.annualReturnPct,
          sharpe: out.sharpe,
          maxDrawdownPct: out.maxDrawdownPct,
          winRatePct: out.winRatePct,
          tradeCount,
          benchmarkReturnPct: out.benchmarkReturnPct,
          costs: costsToOut(costs),
          rewardScore,
        };
      };
      const failedRow = (
        strategy: StrategyId,
        message: string,
        paramsNote = "",
      ): ComparisonOut["rows"][number] => ({
        strategy,
        label: STRATEGY_LABELS[strategy],
        group: STRATEGY_GROUPS[strategy],
        ok: false,
        message,
        paramsNote,
        totalReturnPct: null,
        annualReturnPct: null,
        sharpe: null,
        maxDrawdownPct: null,
        winRatePct: null,
        tradeCount: 0,
        benchmarkReturnPct: null,
        costs: null,
        rewardScore: null,
      });

      // Basket data for the portfolio strategies, loaded at most
      // once per distinct basket.
      const basketCache = new Map<string, BasketLoad | null>();
      const getBasket = async (
        symbols: string[],
      ): Promise<BasketLoad | null> => {
        const key = symbols.join(",");
        if (basketCache.has(key)) return basketCache.get(key) ?? null;
        let loadedBasket: BasketLoad | null = null;
        try {
          loadedBasket = await loadBasket(ctx, symbols, args.from, args.to);
        } catch {
          loadedBasket = null;
        }
        basketCache.set(key, loadedBasket);
        return loadedBasket;
      };
      const defaultConfig = cmpConfig;

      for (const strategy of order) {
        try {
          if (SIGNAL_STRATEGIES.has(strategy)) {
            const { stats, costs, sim, equity } = runWindowBacktest({
              factory: indicatorFactory,
              seriesKey,
              uptoBars,
              winBars,
              runStart,
              strategy,
              params,
              opts,
              config: { stopEnabled: true, dcaFreq: "monthly" },
            });
            rows.push(
              rowFromStats(
                strategy,
                stats,
                stats.totalTrades,
                `預設參數・停損 ${params.stopLossPct}%／停利 ${params.takeProfitPct}%`,
                costs,
                rewardScoreOf(
                  rewardForRun({
                    stats,
                    equity,
                    initCash,
                    realMode: cmpConfig.realMode,
                    costs,
                    fills: rewardFillsFromSim(sim, args.symbol),
                    recordsBySymbol: cmpSymbolRecords,
                    from: winFrom,
                    to: winTo,
                    weights: cmpRewardWeights,
                  }),
                ),
              ),
            );
            // Layer 4: record this strategy's orders + positions.
            await recordStrategyRun(ctx, {
              strategy,
              source: "compare",
              runSymbol: args.symbol,
              runFrom: winBars.dates[0] ?? null,
              runTo: winBars.dates[winBars.dates.length - 1] ?? null,
              paramsNote: `預設參數・停損 ${params.stopLossPct}%／停利 ${params.takeProfitPct}%`,
              orders: cmpConfig.realMode
                ? ordersFromRealOrders(sim.orders, args.symbol)
                : ordersFromTrades({
                    trades: sim.trades,
                    blocked: sim.blocked,
                    feeRate,
                    dates: winBars.dates,
                    defaultSymbol: args.symbol,
                    scheduled: false,
                  }),
            });
          } else if (strategy === "buyhold") {
            const benchTrade: SimTrade | null =
              bench.trades[0] != null
                ? {
                    ...bench.trades[0],
                    exitIndex: winBars.dates.length - 1,
                    exitDate: winBars.dates[winBars.dates.length - 1] ?? "",
                    exitPrice: winBars.close[winBars.close.length - 1] ?? 0,
                    open: false,
                  }
                : null;
            const stats = computeStats({
              dates: winBars.dates,
              equity: bench.equity,
              initCash,
              closedTrades: benchTrade ? [benchTrade] : [],
              benchmarkEquity: bench.equity,
            });
            rows.push(
              rowFromStats(
                strategy,
                stats,
                1,
                "無參數・期初買進持有到期末（對照基準）",
                bench.costs,
                rewardScoreOf(
                  rewardForRun({
                    stats,
                    equity: bench.equity,
                    initCash,
                    realMode: cmpConfig.realMode,
                    costs: bench.costs,
                    fills: rewardFillsFromSim(bench, args.symbol),
                    recordsBySymbol: cmpSymbolRecords,
                    from: winFrom,
                    to: winTo,
                    weights: cmpRewardWeights,
                  }),
                ),
              ),
            );
            // Layer 4: record the buy-and-hold run (bench itself).
            await recordStrategyRun(ctx, {
              strategy,
              source: "compare",
              runSymbol: args.symbol,
              runFrom: winBars.dates[0] ?? null,
              runTo: winBars.dates[winBars.dates.length - 1] ?? null,
              paramsNote: "無參數・期初買進持有到期末（對照基準）",
              orders: cmpConfig.realMode
                ? ordersFromRealOrders(bench.orders, args.symbol)
                : ordersFromTrades({
                    trades: bench.trades,
                    blocked: bench.blocked,
                    feeRate,
                    dates: winBars.dates,
                    defaultSymbol: args.symbol,
                    scheduled: true,
                  }),
            });
          } else if (strategy === "dca") {
            const sim = simulateDca(winBars, {
              ...opts,
              amount: params.dcaAmount,
              freq: "monthly",
            });
            const stats = computeStats({
              dates: winBars.dates,
              equity: sim.equity,
              initCash,
              closedTrades: [],
              benchmarkEquity: bench.equity,
            });
            rows.push(
              rowFromStats(
                strategy,
                stats,
                sim.purchaseCount,
                `預設參數・每月第一個交易日買進 NT$${params.dcaAmount.toLocaleString("en-US")}`,
                sim.costs,
                rewardScoreOf(
                  rewardForRun({
                    stats,
                    equity: sim.equity,
                    initCash,
                    realMode: cmpConfig.realMode,
                    costs: sim.costs,
                    fills: rewardFillsFromSim(sim, args.symbol),
                    recordsBySymbol: cmpSymbolRecords,
                    from: winFrom,
                    to: winTo,
                    weights: cmpRewardWeights,
                  }),
                ),
              ),
            );
            // Layer 4: record the DCA run's scheduled purchases.
            await recordStrategyRun(ctx, {
              strategy,
              source: "compare",
              runSymbol: args.symbol,
              runFrom: winBars.dates[0] ?? null,
              runTo: winBars.dates[winBars.dates.length - 1] ?? null,
              paramsNote: `預設參數・每月第一個交易日買進 NT$${params.dcaAmount.toLocaleString("en-US")}`,
              orders: cmpConfig.realMode
                ? ordersFromRealOrders(sim.orders, args.symbol)
                : ordersFromTrades({
                    trades: sim.trades,
                    blocked: sim.blocked,
                    feeRate,
                    dates: winBars.dates,
                    defaultSymbol: args.symbol,
                    scheduled: true,
                  }),
            });
          } else if (strategy === "dividend") {
            const coverage = await loadDividendRecords(ctx, args.symbol);
            if (coverage.records.length === 0) {
              rows.push(
                failedRow(
                  strategy,
                  "行事曆中沒有此標的附金額的除息紀錄，不適用。",
                ),
              );
            } else {
              const winFrom = winBars.dates[0] ?? "";
              const winTo = winBars.dates[winBars.dates.length - 1] ?? "";
              const inWindow = coverage.records.filter(
                (r) => r.date >= winFrom && r.date <= winTo,
              );
              // The dividend model needs split-only prices: the main
              // series is fully adjusted (cash dividends subtracted),
              // which would double-count the reinvested cash.
              const splitLoaded = await loadStrategyBars(
                ctx,
                args.symbol,
                args.from,
                args.to,
                "splitOnly",
              );
              const divWinBars = barsFromRows(
                splitLoaded.rows.slice(runStart, runEnd + 1),
              );
              const sim = simulateDividendReinvest(divWinBars, inWindow, opts);
              const stats = computeStats({
                dates: winBars.dates,
                equity: sim.equity,
                initCash,
                closedTrades: [],
                benchmarkEquity: bench.equity,
              });
              rows.push(
                rowFromStats(
                  strategy,
                  stats,
                  sim.trades.length,
                  inWindow.length === 0
                    ? `無參數・行事曆配息紀錄 ${coverage.records.length} 筆（${coverage.from} 至 ${coverage.to}），本次區間內 0 筆，結果同買進持有`
                    : `無參數・行事曆配息紀錄區間內 ${inWindow.length} 筆（涵蓋 ${coverage.from} 至 ${coverage.to}）`,
                  sim.costs,
                  rewardScoreOf(
                    rewardForRun({
                      stats,
                      equity: sim.equity,
                      initCash,
                      realMode: cmpConfig.realMode,
                      costs: sim.costs,
                      fills: rewardFillsFromSim(sim, args.symbol),
                      recordsBySymbol: cmpSymbolRecords,
                      from: winFrom,
                      to: winTo,
                      weights: cmpRewardWeights,
                      simTotalDividends: simDividendsOf(sim),
                    }),
                  ),
                ),
              );
              // Layer 4: record the dividend run.
              await recordStrategyRun(ctx, {
                strategy,
                source: "compare",
                runSymbol: args.symbol,
                runFrom: winBars.dates[0] ?? null,
                runTo: winBars.dates[winBars.dates.length - 1] ?? null,
                paramsNote:
                  inWindow.length === 0
                    ? `無參數・行事曆配息紀錄 ${coverage.records.length} 筆（${coverage.from} 至 ${coverage.to}），本次區間內 0 筆，結果同買進持有`
                    : `無參數・行事曆配息紀錄區間內 ${inWindow.length} 筆（涵蓋 ${coverage.from} 至 ${coverage.to}）`,
                orders: cmpConfig.realMode
                  ? ordersFromRealOrders(sim.orders, args.symbol)
                  : ordersFromTrades({
                      trades: sim.trades,
                      blocked: sim.blocked,
                      feeRate,
                      dates: divWinBars.dates,
                      defaultSymbol: args.symbol,
                      scheduled: true,
                    }),
              });
            }
          } else {
            // rotation / rebalance over their default baskets.
            const symbols =
              strategy === "rotation"
                ? DEFAULT_ROTATION_BASKET
                : defaultConfig.weights.map((w) => w.symbol);
            const basket = await getBasket(symbols);
            if (!basket || basket.axis.length < 20) {
              rows.push(
                failedRow(strategy, "組合標的的歷史資料不足，本次未跑出結果。"),
              );
            } else {
              const { stats, sim } = runMultiWindow({
                basket,
                axisDates: basket.axis,
                strategy,
                params,
                config: defaultConfig,
                opts: {
                  initCash,
                  lotSize: 1000,
                  feeRate,
                  realMode: realModeOf(cmpConfig),
                },
              });
              const basketRecords = await getBasketRecords(symbols);
              rows.push(
                rowFromStats(
                  strategy,
                  stats,
                  strategy === "rotation" ? sim.trades.length : sim.legs.length,
                  strategy === "rotation"
                    ? `預設參數・組合 ${DEFAULT_ROTATION_BASKET.join("、")}・回看 ${params.rotationPeriod} 日`
                    : "預設參數・權重 0050 60%／00679B 40%・每月再平衡",
                  sim.costs,
                  rewardScoreOf(
                    rewardForRun({
                      stats,
                      equity: sim.equity,
                      initCash,
                      realMode: cmpConfig.realMode,
                      costs: sim.costs,
                      fills: rewardFillsFromMulti(sim),
                      recordsBySymbol: basketRecords,
                      from: basket.axis[0] ?? "",
                      to: basket.axis[basket.axis.length - 1] ?? "",
                      weights: cmpRewardWeights,
                    }),
                  ),
                  {
                    symbol: "basket",
                    symbolName:
                      strategy === "rotation"
                        ? `ETF 輪動組合（${symbols.join("、")}）`
                        : `再平衡組合（${defaultConfig.weights.map((w) => `${w.symbol} ${w.weightPct}%`).join("、")}）`,
                    runFrom: basket.axis[0] ?? "",
                    runTo: basket.axis[basket.axis.length - 1] ?? "",
                    sessions: basket.axis.length,
                  },
                ),
              );
              // Layer 4: record the portfolio strategy's run.
              await recordStrategyRun(ctx, {
                strategy,
                source: "compare",
                runSymbol: "basket",
                runFrom: basket.axis[0] ?? null,
                runTo: basket.axis[basket.axis.length - 1] ?? null,
                paramsNote:
                  strategy === "rotation"
                    ? `預設參數・組合 ${DEFAULT_ROTATION_BASKET.join("、")}・回看 ${params.rotationPeriod} 日`
                    : "預設參數・權重 0050 60%／00679B 40%・每月再平衡",
                orders: cmpConfig.realMode
                  ? ordersFromRealOrders(sim.orders, "basket")
                  : ordersFromLegs(sim.legs, feeRate),
              });
            }
          }
        } catch {
          rows.push(failedRow(strategy, "計算時發生問題，本次未跑出結果。"));
        }
      }

      let archivedCount = 0;
      for (const input of archiveInputs) {
        if ((await recordBacktestArchive(ctx, input)) != null) {
          archivedCount += 1;
        }
      }

      return {
        ok: true,
        message: "",
        symbol: args.symbol,
        name: loaded.name,
        isIndex: loaded.isIndex,
        runFrom: winBars.dates[0] ?? null,
        runTo: winBars.dates[winBars.dates.length - 1] ?? null,
        sessions,
        elapsedMs: Date.now() - startedAt,
        archivedCount,
        rows,
      };
    },
  }),
} satisfies ActionsModule;
