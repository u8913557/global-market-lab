import {
  defineAction,
  z,
  type ActionsModule,
} from "./runtime";
import {
  BASKET_HISTORY_NOTE,
  GRID_LIMIT,
  GRID_SORT_LABELS,
  MULTI_STRATEGIES,
  PARAM_RANGES,
  PARAM_STEPS,
  ROBUSTNESS_LIMIT,
  WF_WINDOW_LIMIT,
  configFromArgs,
  costsToOut,
  expandStrategyGrid,
  flatParamsArg,
  gridMetricValue,
  gridParamsArg,
  gridSortBySchema,
  loadBasket,
  ordersFromLegs,
  ordersFromRealOrders,
  ordersFromTrades,
  paramLabelsFor,
  paramsFromFlatArgs,
  paramsKeyOf,
  paramsUsedOf,
  r2num,
  realModeOf,
  recordStrategyRun,
  rewardFillsFromMulti,
  rewardFillsFromSim,
  rewardForRun,
  rewardWeightsArg,
  rewardWeightsFromArgs,
  robustnessResponse,
  runMultiWindow,
  runWindowBacktest,
  simDividendsOf,
  sliceBars,
  statsToOut,
  strategyConfigArg,
  strategyEnum,
  type BasketLoad,
  type GridExpansion,
  type GridSortBy,
  type RobustnessOut,
  type WalkForwardOut,
  walkForwardResponse,
} from "./backtest-model";
import {
  DEFAULT_STRATEGY_PARAMS,
  barsFromRows,
  type Bars,
  type CostSummary,
  type DividendRecord,
  type MultiSimResult,
  type PerfStats,
  type SimResult,
  type StrategyId,
  type StrategyParams,
} from "./engine";
import {
  NAME_BY_SYMBOL,
  WATCHLIST_STOCKS,
} from "./shared-market-runtime";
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

export const routesBacktestWalkforward = {
  runWalkForward: defineAction({
    description:
      "Runs a walk-forward validation for one strategy-library template over ONE symbol (TAIEX t00 or one of the watchlist stocks) — or, for the two portfolio strategies （ETF 輪動 / 再平衡）, over the configured basket: the requested range is cut into consecutive windows of trainDays training sessions + testDays test sessions, rolling forward by stepDays. In each window the best parameter combination is picked on the TRAIN slice only (same parameter-grid format, 1,000-combination cap and sort metrics as runGridSearch; the stop overlay's parameters join the grid when enabled), then that combination is run untouched on the following TEST slice. At most 60 windows per run; above the cap it refuses with a message. Returns every window (dates, winning parameters, test-slice total return / Sharpe / max drawdown / closed trades), the out-of-sample summary (stitched test-period total return, mean per-window return, the mean FinRL-style reward score across test windows, profitable-window share, and parameter stability — the most frequent winning combination and its count) and the stitched out-of-sample equity curve. Same engine and data pipelines as runStrategyBacktest. Layer 4: only the most-stable (most frequent winning) parameter combination is re-run over the full range and recorded into the strategy order book / positions; per-window orders stay unrecorded. Paper research, no trading advice.",
    request: z.object({
      symbol: z.string().min(1).max(10),
      strategy: strategyEnum,
      params: gridParamsArg,
      ...strategyConfigArg,
      ...rewardWeightsArg,
      sortBy: gridSortBySchema.optional(),
      trainDays: z.number().int().min(60).max(1500).optional(),
      testDays: z.number().int().min(10).max(500).optional(),
      stepDays: z.number().int().min(10).max(500).optional(),
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      initCash: z.number().min(1000).max(1000000000000).optional(),
      feePct: z.number().min(0).max(1).optional(),
    }),
    response: walkForwardResponse,
    async handler(ctx, args): Promise<WalkForwardOut> {
      const startedAt = Date.now();
      const strategy = args.strategy as StrategyId;
      const sortBy = (args.sortBy ?? "totalReturn") as GridSortBy;
      const trainDays = args.trainDays ?? 252;
      const testDays = args.testDays ?? 63;
      const stepDays = args.stepDays ?? 63;
      const fail = (message: string, combosPerWindow = 0): WalkForwardOut => ({
        ok: false,
        message,
        symbol: args.symbol,
        name:
          args.symbol === "t00"
            ? "加權指數"
            : (NAME_BY_SYMBOL.get(args.symbol) ?? args.symbol),
        isIndex: args.symbol === "t00",
        strategy,
        strategyLabel: STRATEGY_LABELS[strategy],
        sortBy,
        sortLabel: GRID_SORT_LABELS[sortBy],
        historyNote: "",
        dataFrom: null,
        dataTo: null,
        runFrom: null,
        runTo: null,
        trainDays,
        testDays,
        stepDays,
        windowLimit: WF_WINDOW_LIMIT,
        combosPerWindow,
        elapsedMs: Date.now() - startedAt,
        windows: [],
        summary: null,
        oosDates: [],
        oosEquity: [],
      });

      const config = configFromArgs(args);
      const isMulti = MULTI_STRATEGIES.has(strategy);
      if (!isMulti && args.symbol !== "t00" && !NAME_BY_SYMBOL.has(args.symbol)) {
        return fail("不支援的標的代號，請選擇加權指數或觀察名單。");
      }
      if (args.from > args.to) {
        return fail("起始日期不可晚於結束日期。");
      }

      const grid = expandStrategyGrid(strategy, args.params, config.stopEnabled);
      if ("error" in grid) return fail(grid.error);
      const { expansions, combos } = grid;
      if (combos.length > GRID_LIMIT) {
        return fail(
          `每個窗口的參數組合共 ${combos.length.toLocaleString("en-US")} 組，超過單次上限 ${GRID_LIMIT.toLocaleString("en-US")} 組，請縮小參數範圍或加大步進後再試。`,
          combos.length,
        );
      }

      const initCash = args.initCash ?? 1000000;
      const feeRate = (args.feePct ?? 0) / 100;
      await ensureCorporateActions(ctx);

      // --- Portfolio strategies: windows roll over the basket axis.
      if (isMulti) {
        const basketSymbols =
          strategy === "rotation"
            ? [...new Set(config.basket)]
            : [...new Set(config.weights.map((w) => w.symbol))];
        for (const s of basketSymbols) {
          if (!NAME_BY_SYMBOL.has(s)) {
            return fail(
              `組合標的「${s}」不在 ${WATCHLIST_STOCKS.length} 檔觀察名單內，請重新勾選成分標的。`,
              combos.length,
            );
          }
        }
        if (basketSymbols.length < 2) {
          return fail("組合策略至少需要 2 檔成分標的。", combos.length);
        }
        let basket: BasketLoad;
        try {
          basket = await loadBasket(
            ctx,
            basketSymbols,
            args.from,
            args.to,
            config.useAdjusted ? "full" : "none",
          );
        } catch {
          return fail("歷史資料暫時無法取得，請稍後再試。", combos.length);
        }
        const axis = basket.axis;
        const totalSessions = axis.length;
        const basketName =
          strategy === "rotation"
            ? `ETF 輪動組合（${basketSymbols.join("、")}）`
            : `再平衡組合（${config.weights.map((w) => `${w.symbol} ${w.weightPct}%`).join("、")}）`;
        const multiFail = (message: string): WalkForwardOut => ({
          ...fail(message, combos.length),
          name: basketName,
          isIndex: false,
          symbol: "basket",
          historyNote:
            BASKET_HISTORY_NOTE,
          dataFrom: basket.dataFrom,
          dataTo: basket.dataTo,
          runFrom: axis[0] ?? null,
          runTo: axis[axis.length - 1] ?? null,
        });
        if (totalSessions < trainDays + testDays) {
          return multiFail(
            `區間內共 ${totalSessions} 個交易日，不足以容納一個完整窗口（訓練 ${trainDays} 日＋測試 ${testDays} 日＝${trainDays + testDays} 日）；組合標的的歷史較短（ETF 輪動成分已回補至 2023 年起、再平衡成分 0050／00679B 自 2017 年起、其他櫃買成分約 66 個交易日），請縮短訓練／測試期後再試。`,
          );
        }
        const starts: number[] = [];
        for (let s = 0; s + trainDays < totalSessions; s += stepDays) {
          const testLen = Math.min(testDays, totalSessions - (s + trainDays));
          if (testLen < 10) break;
          starts.push(s);
        }
        if (starts.length === 0) {
          return multiFail("依目前的訓練／測試／步進設定切不出任何窗口，請調整參數。");
        }
        if (starts.length > WF_WINDOW_LIMIT) {
          return fail(
            `依目前設定共切出 ${starts.length} 個窗口，超過單次上限 ${WF_WINDOW_LIMIT} 個；請加大滾動步進、拉長測試期或縮短日期範圍後再試。`,
            combos.length,
          );
        }
        const opts = {
          initCash,
          lotSize: 1000,
          feeRate,
          realMode: realModeOf(config),
        };
        const windows: WalkForwardOut["windows"] = [];
        const oosDates: string[] = [];
        const oosEquity: number[] = [];
        let chain = initCash;
        const winCounts = new Map<
          string,
          { count: number; params: StrategyParams }
        >();
        let returnSum = 0;
        let profitable = 0;
        // Reward layer: member dividend records (loaded once) and
        // the per-test-window reward scores for the OOS summary.
        const wfRewardWeights = rewardWeightsFromArgs(args);
        const wfBasketRecords = new Map<string, DividendRecord[]>();
        for (const s of basketSymbols) {
          const cov = await loadDividendRecords(ctx, s);
          if (cov.records.length > 0) wfBasketRecords.set(s, cov.records);
        }
        const rewardOfMulti = (
          run: { stats: PerfStats; equity: Float64Array; sim: MultiSimResult },
          dates: string[],
        ): number | null => {
          const r = rewardForRun({
            stats: run.stats,
            equity: run.equity,
            initCash,
            realMode: config.realMode,
            costs: run.sim.costs,
            fills: rewardFillsFromMulti(run.sim),
            recordsBySymbol: wfBasketRecords,
            from: dates[0] ?? "",
            to: dates[dates.length - 1] ?? "",
            weights: wfRewardWeights,
          });
          return r == null ? null : Math.round(r.score * 10000) / 100;
        };
        let rewardSum = 0;
        let rewardCount = 0;
        for (let w = 0; w < starts.length; w++) {
          const s = starts[w] ?? 0;
          const trainDates = axis.slice(s, s + trainDays);
          const testDates = axis.slice(
            s + trainDays,
            Math.min(s + trainDays + testDays, totalSessions),
          );
          let bestParams: StrategyParams = combos[0] ?? {
            ...DEFAULT_STRATEGY_PARAMS,
          };
          let bestMetric: number | null = null;
          let bestTrainReturn = 0;
          for (const params of combos) {
            const trainRun = runMultiWindow({
              basket,
              axisDates: trainDates,
              strategy,
              params,
              config,
              opts,
            });
            const stats = trainRun.stats;
            const metric =
              sortBy === "reward"
                ? rewardOfMulti(trainRun, trainDates)
                : gridMetricValue(stats, sortBy);
            if (bestMetric == null || (metric != null && metric > bestMetric)) {
              bestMetric = metric;
              bestParams = params;
              bestTrainReturn = stats.totalReturnPct;
            }
          }
          const test = runMultiWindow({
            basket,
            axisDates: testDates,
            strategy,
            params: bestParams,
            config,
            opts,
          });
          const ts = test.stats;
          const testReward = rewardOfMulti(test, testDates);
          if (testReward != null) {
            rewardSum += testReward;
            rewardCount += 1;
          }
          windows.push({
            index: w + 1,
            trainFrom: trainDates[0] ?? "",
            trainTo: trainDates[trainDates.length - 1] ?? "",
            testFrom: testDates[0] ?? "",
            testTo: testDates[testDates.length - 1] ?? "",
            bestParams: paramsUsedOf(expansions, bestParams),
            trainReturnPct: r2num(bestTrainReturn),
            testReturnPct: r2num(ts.totalReturnPct),
            testSharpe:
              ts.sharpe == null || !Number.isFinite(ts.sharpe)
                ? null
                : Math.round(ts.sharpe * 10000) / 10000,
            testMaxDrawdownPct: r2num(ts.maxDrawdownPct),
            testTrades: ts.totalTrades,
            costs: costsToOut(test.sim.costs),
          });
          returnSum += ts.totalReturnPct;
          if (ts.totalReturnPct > 0) profitable += 1;
          const key = paramsKeyOf(expansions, bestParams);
          const prev = winCounts.get(key);
          winCounts.set(key, {
            count: (prev?.count ?? 0) + 1,
            params: bestParams,
          });
          for (let i = 0; i < testDates.length; i++) {
            const v = test.equity[i] ?? initCash;
            oosDates.push(testDates[i] ?? "");
            oosEquity.push(Math.round(chain * (v / initCash) * 100) / 100);
          }
          chain = oosEquity[oosEquity.length - 1] ?? chain;
        }
        let stable: { count: number; params: StrategyParams } | null = null;
        for (const entry of winCounts.values()) {
          if (!stable || entry.count > stable.count) stable = entry;
        }
        const windowCount = windows.length;
        // Layer 4: record ONLY the most-stable combination's
        // orders, re-run over the full requested range.
        if (stable) {
          try {
            const { sim } = runMultiWindow({
              basket,
              axisDates: axis,
              strategy,
              params: stable.params,
              config,
              opts,
            });
            await recordStrategyRun(ctx, {
              strategy,
              source: "walk_forward",
              runSymbol: "basket",
              runFrom: axis[0] ?? null,
              runTo: axis[axis.length - 1] ?? null,
              paramsNote: `最常勝出組合（${stable.count}/${windowCount} 窗口）：${paramsUsedOf(expansions, stable.params)
                .map((p) => `${p.label} ${p.value}`)
                .join("、")}`,
              orders: config.realMode
                ? ordersFromRealOrders(sim.orders, "basket")
                : ordersFromLegs(sim.legs, feeRate),
            });
          } catch {
            // Recording must never change the WF response.
          }
        }
        return {
          ok: true,
          message: "",
          symbol: "basket",
          name: basketName,
          isIndex: false,
          strategy,
          strategyLabel: STRATEGY_LABELS[strategy],
          sortBy,
          sortLabel: GRID_SORT_LABELS[sortBy],
          historyNote:
            BASKET_HISTORY_NOTE,
          dataFrom: basket.dataFrom,
          dataTo: basket.dataTo,
          runFrom: axis[0] ?? null,
          runTo: axis[axis.length - 1] ?? null,
          trainDays,
          testDays,
          stepDays,
          windowLimit: WF_WINDOW_LIMIT,
          combosPerWindow: combos.length,
          elapsedMs: Date.now() - startedAt,
          windows,
          summary:
            windowCount > 0 && stable
              ? {
                  windowCount,
                  oosTotalReturnPct: r2num((chain / initCash - 1) * 100),
                  avgWindowReturnPct: r2num(returnSum / windowCount),
                  avgRewardScore:
                    rewardCount > 0
                      ? r2num(rewardSum / rewardCount)
                      : null,
                  profitableWindowPct: r2num(
                    (profitable / windowCount) * 100,
                  ),
                  stableParams: paramsUsedOf(expansions, stable.params),
                  stableParamsLabel: paramsUsedOf(expansions, stable.params)
                    .map((p) => `${p.label} ${p.value}`)
                    .join("、"),
                  stableCount: stable.count,
                }
              : null,
          oosDates,
          oosEquity,
        };
      }

      let loaded: StrategyBarsResult;
      try {
        loaded = await loadStrategyBars(
          ctx,
          args.symbol,
          args.from,
          args.to,
          !config.useAdjusted
            ? "none"
            : strategy === "dividend"
              ? "splitOnly"
              : "full",
        );
      } catch {
        return fail("歷史資料暫時無法取得，請稍後再試。", combos.length);
      }
      const allRows = loaded.rows;
      const dataFrom = allRows[0]?.date ?? null;
      const dataTo = allRows[allRows.length - 1]?.date ?? null;
      let runStart = -1;
      let runEnd = -1;
      allRows.forEach((r, i) => {
        if (runStart < 0 && r.date >= args.from) runStart = i;
        if (r.date <= args.to) runEnd = i;
      });
      if (runStart < 0 || runEnd < runStart) {
        return {
          ...fail(
            `所選區間（${args.from} 至 ${args.to}）沒有可用交易日資料；此標的的資料範圍為 ${dataFrom ?? "—"} 至 ${dataTo ?? "—"}。`,
            combos.length,
          ),
          historyNote: loaded.historyNote,
          dataFrom,
          dataTo,
        };
      }
      const totalSessions = runEnd - runStart + 1;
      if (totalSessions < trainDays + testDays) {
        return {
          ...fail(
            `區間內共 ${totalSessions} 個交易日，不足以容納一個完整窗口（訓練 ${trainDays} 日＋測試 ${testDays} 日＝${trainDays + testDays} 日）；請拉長日期範圍或縮短訓練／測試期。`,
            combos.length,
          ),
          historyNote: loaded.historyNote,
          dataFrom,
          dataTo,
        };
      }
      // Window starts, in run-window coordinates: window w covers
      // train [s, s+trainDays) and test [s+trainDays, s+trainDays+
      // testDays), the last window's test slice clipped at the range
      // end. A window needs at least 10 test sessions to count.
      const starts: number[] = [];
      for (let s = 0; s + trainDays < totalSessions; s += stepDays) {
        const testLen = Math.min(testDays, totalSessions - (s + trainDays));
        if (testLen < 10) break;
        starts.push(s);
      }
      if (starts.length === 0) {
        return {
          ...fail("依目前的訓練／測試／步進設定切不出任何窗口，請調整參數。", combos.length),
          historyNote: loaded.historyNote,
          dataFrom,
          dataTo,
        };
      }
      if (starts.length > WF_WINDOW_LIMIT) {
        return fail(
          `依目前設定共切出 ${starts.length} 個窗口，超過單次上限 ${WF_WINDOW_LIMIT} 個；請加大滾動步進、拉長測試期或縮短日期範圍後再試。`,
          combos.length,
        );
      }

      const uptoRows = allRows.slice(0, runEnd + 1);
      const uptoBars: Bars = barsFromRows(uptoRows);
      const seriesKey = `${args.symbol}|${uptoRows[0]?.date ?? ""}|${uptoRows[uptoRows.length - 1]?.date ?? ""}|${uptoRows.length}`;
      const opts = {
        initCash,
        lotSize: loaded.isIndex ? 0 : 1000,
        feeRate,
        allowOddLot: config.allowOddLot,
        tickKind: tickKindOf(args.symbol),
        realMode: realModeOf(config),
      };
      let wfDividends: DividendRecord[] | undefined;
      if (strategy === "dividend") {
        const coverage = await loadDividendRecords(ctx, args.symbol);
        if (coverage.records.length === 0) {
          return {
            ...fail(
              `${loaded.name}（${args.symbol}）在行事曆中沒有任何附金額的除息紀錄，股息再投入不適用。`,
              combos.length,
            ),
            historyNote: loaded.historyNote,
            dataFrom,
            dataTo,
          };
        }
        wfDividends = coverage.records;
      }

      const windows: WalkForwardOut["windows"] = [];
      const oosDates: string[] = [];
      const oosEquity: number[] = [];
      let chain = initCash;
      const winCounts = new Map<
        string,
        { count: number; params: StrategyParams }
      >();
      let returnSum = 0;
      let profitable = 0;
      // Reward layer: the symbol's calendar dividend records
      // (loaded once; the index has none) and the per-test-window
      // reward scores for the OOS summary's average.
      const wfRewardWeights = rewardWeightsFromArgs(args);
      const wfRewardRecords = new Map<string, DividendRecord[]>();
      if (!loaded.isIndex) {
        const cov = await loadDividendRecords(ctx, args.symbol);
        if (cov.records.length > 0) {
          wfRewardRecords.set(args.symbol, cov.records);
        }
      }
      const rewardOfWindow = (
        run: {
          stats: PerfStats;
          equity: Float64Array;
          costs: CostSummary | null;
          sim: SimResult;
        },
        bars: Bars,
      ): number | null => {
        const r = rewardForRun({
          stats: run.stats,
          equity: run.equity,
          initCash,
          realMode: config.realMode,
          costs: run.costs,
          fills: rewardFillsFromSim(run.sim, args.symbol),
          recordsBySymbol: wfRewardRecords,
          from: bars.dates[0] ?? "",
          to: bars.dates[bars.dates.length - 1] ?? "",
          weights: wfRewardWeights,
          simTotalDividends: simDividendsOf(run.sim),
        });
        return r == null ? null : Math.round(r.score * 10000) / 100;
      };
      let rewardSum = 0;
      let rewardCount = 0;

      for (let w = 0; w < starts.length; w++) {
        const s = starts[w] ?? 0;
        const trainAbsStart = runStart + s;
        const trainAbsEnd = trainAbsStart + trainDays;
        const testAbsEnd = Math.min(trainAbsEnd + testDays, runEnd + 1);
        const trainBars = sliceBars(uptoBars, trainAbsStart, trainAbsEnd);
        const testBars = sliceBars(uptoBars, trainAbsEnd, testAbsEnd);

        // In-sample selection: best combination on the train slice.
        let bestParams: StrategyParams = combos[0] ?? {
          ...DEFAULT_STRATEGY_PARAMS,
        };
        let bestMetric: number | null = null;
        let bestTrainReturn = 0;
        for (const params of combos) {
          const trainRun = runWindowBacktest({
            factory: indicatorFactory,
            seriesKey,
            uptoBars,
            winBars: trainBars,
            runStart: trainAbsStart,
            strategy,
            params,
            opts,
            config: {
              stopEnabled: config.stopEnabled,
              dcaFreq: config.dcaFreq,
            },
            dividends: wfDividends,
          });
          const stats = trainRun.stats;
          const metric =
            sortBy === "reward"
              ? rewardOfWindow(trainRun, trainBars)
              : gridMetricValue(stats, sortBy);
          if (
            bestMetric == null ||
            (metric != null && metric > bestMetric)
          ) {
            bestMetric = metric;
            bestParams = params;
            bestTrainReturn = stats.totalReturnPct;
          }
        }

        // Out-of-sample: the winning combination on the test slice.
        const test = runWindowBacktest({
          factory: indicatorFactory,
          seriesKey,
          uptoBars,
          winBars: testBars,
          runStart: trainAbsEnd,
          strategy,
          params: bestParams,
          opts,
          config: {
            stopEnabled: config.stopEnabled,
            dcaFreq: config.dcaFreq,
          },
          dividends: wfDividends,
        });
        const ts = test.stats;
        const testReward = rewardOfWindow(test, testBars);
        if (testReward != null) {
          rewardSum += testReward;
          rewardCount += 1;
        }
        windows.push({
          index: w + 1,
          trainFrom: trainBars.dates[0] ?? "",
          trainTo: trainBars.dates[trainBars.dates.length - 1] ?? "",
          testFrom: testBars.dates[0] ?? "",
          testTo: testBars.dates[testBars.dates.length - 1] ?? "",
          bestParams: paramsUsedOf(expansions, bestParams),
          trainReturnPct: r2num(bestTrainReturn),
          testReturnPct: r2num(ts.totalReturnPct),
          testSharpe:
            ts.sharpe == null || !Number.isFinite(ts.sharpe)
              ? null
              : Math.round(ts.sharpe * 10000) / 10000,
          testMaxDrawdownPct: r2num(ts.maxDrawdownPct),
          testTrades: ts.totalTrades,
          costs: costsToOut(test.costs),
        });
        returnSum += ts.totalReturnPct;
        if (ts.totalReturnPct > 0) profitable += 1;
        const key = paramsKeyOf(expansions, bestParams);
        const prev = winCounts.get(key);
        winCounts.set(key, {
          count: (prev?.count ?? 0) + 1,
          params: bestParams,
        });
        // Stitch the test slice onto the out-of-sample curve.
        for (let i = 0; i < testBars.dates.length; i++) {
          const v = test.equity[i] ?? initCash;
          oosDates.push(testBars.dates[i] ?? "");
          oosEquity.push(Math.round(chain * (v / initCash) * 100) / 100);
        }
        chain = oosEquity[oosEquity.length - 1] ?? chain;
      }

      let stable: { count: number; params: StrategyParams } | null = null;
      for (const entry of winCounts.values()) {
        if (!stable || entry.count > stable.count) stable = entry;
      }
      const windowCount = windows.length;
      const summary: WalkForwardOut["summary"] =
        windowCount > 0 && stable
          ? {
              windowCount,
              oosTotalReturnPct: r2num((chain / initCash - 1) * 100),
              avgWindowReturnPct: r2num(returnSum / windowCount),
              avgRewardScore:
                rewardCount > 0 ? r2num(rewardSum / rewardCount) : null,
              profitableWindowPct: r2num((profitable / windowCount) * 100),
              stableParams: paramsUsedOf(expansions, stable.params),
              stableParamsLabel: paramsUsedOf(expansions, stable.params)
                .map((p) => `${p.label} ${p.value}`)
                .join("、"),
              stableCount: stable.count,
            }
          : null;

      // Layer 4: record ONLY the most-stable combination's orders,
      // re-run over the full requested range through the same
      // engine path (per-window orders stay unrecorded).
      if (stable) {
        try {
          const fullBars = sliceBars(uptoBars, runStart, runEnd + 1);
          const { sim } = runWindowBacktest({
            factory: indicatorFactory,
            seriesKey,
            uptoBars,
            winBars: fullBars,
            runStart,
            strategy,
            params: stable.params,
            opts,
            config: {
              stopEnabled: config.stopEnabled,
              dcaFreq: config.dcaFreq,
            },
            dividends: wfDividends,
          });
          await recordStrategyRun(ctx, {
            strategy,
            source: "walk_forward",
            runSymbol: args.symbol,
            runFrom: fullBars.dates[0] ?? null,
            runTo: fullBars.dates[fullBars.dates.length - 1] ?? null,
            paramsNote: `最常勝出組合（${stable.count}/${windowCount} 窗口）：${paramsUsedOf(expansions, stable.params)
              .map((p) => `${p.label} ${p.value}`)
              .join("、")}`,
            orders: config.realMode
              ? ordersFromRealOrders(sim.orders, args.symbol)
              : ordersFromTrades({
                  trades: sim.trades,
                  blocked: sim.blocked,
                  feeRate,
                  dates: fullBars.dates,
                  defaultSymbol: args.symbol,
                  scheduled:
                    strategy === "buyhold" ||
                    strategy === "dca" ||
                    strategy === "dividend",
                }),
          });
        } catch {
          // Recording must never change the WF response.
        }
      }

      return {
        ok: true,
        message: "",
        symbol: args.symbol,
        name: loaded.name,
        isIndex: loaded.isIndex,
        strategy,
        strategyLabel: STRATEGY_LABELS[strategy],
        sortBy,
        sortLabel: GRID_SORT_LABELS[sortBy],
        historyNote: loaded.historyNote,
        dataFrom,
        dataTo,
        runFrom: allRows[runStart]?.date ?? null,
        runTo: allRows[runEnd]?.date ?? null,
        trainDays,
        testDays,
        stepDays,
        windowLimit: WF_WINDOW_LIMIT,
        combosPerWindow: combos.length,
        elapsedMs: Date.now() - startedAt,
        windows,
        summary,
        oosDates,
        oosEquity,
      };
    },
  }),
  runRobustnessCheck: defineAction({
    description:
      "Runs a robustness (sensitivity) check for one single-symbol strategy template over one symbol: starting from the given parameter set, every parameter of the strategy (plus the stop overlay's two parameters when the overlay is enabled) is varied by ±1 and ±2 grid steps (steps default to the grid search's step definitions and may be overridden per parameter; values are clamped to the same allowed ranges as the single backtest), and the full cross product of neighbouring combinations is re-run through the same engine over the same range as a single backtest. Returns the base combination's stats, every neighbouring combination with its full stat row, the performance range (total return and Sharpe: best / worst / median), the share of neighbours with a positive return, the largest deviation from the base return, and a plain-language sensitivity conclusion. The portfolio strategies （ETF 輪動 / 再平衡） are not supported here — sweep their lookback in the grid search instead. Read-only paper research, no trading advice.",
    request: z.object({
      symbol: z.string().min(1).max(10),
      strategy: strategyEnum,
      ...flatParamsArg,
      stopEnabled: z.boolean().optional(),
      dcaFreq: z.enum(["monthly", "weekly"]).optional(),
      allowOddLot: z.boolean().optional(),
      useAdjusted: z.boolean().optional(),
      realMode: z.boolean().optional(),
      feeDiscount: z.number().min(0).max(1).optional(),
      slippageBps: z.number().min(0).max(1000).optional(),
      volumeLimitPct: z.number().min(0.01).max(100).optional(),
      settlementRule: z.enum(["loose", "strict"]).optional(),
      steps: z
        .object({
          fastPeriod: z.number().positive().max(100).optional(),
          slowPeriod: z.number().positive().max(100).optional(),
          rsiPeriod: z.number().positive().max(100).optional(),
          rsiEntry: z.number().positive().max(100).optional(),
          rsiExit: z.number().positive().max(100).optional(),
          macdFast: z.number().positive().max(100).optional(),
          macdSlow: z.number().positive().max(100).optional(),
          macdSignal: z.number().positive().max(100).optional(),
          bbPeriod: z.number().positive().max(100).optional(),
          bbMult: z.number().positive().max(4).optional(),
          dcaAmount: z.number().positive().max(1000000).optional(),
          momentumPeriod: z.number().positive().max(100).optional(),
          mrPeriod: z.number().positive().max(100).optional(),
          mrThreshold: z.number().positive().max(20).optional(),
          stopLossPct: z.number().positive().max(20).optional(),
          takeProfitPct: z.number().positive().max(50).optional(),
          rotationPeriod: z.number().positive().max(100).optional(),
          gpEntry: z.number().positive().max(100).optional(),
          gpExit: z.number().positive().max(100).optional(),
        })
        .optional(),
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      initCash: z.number().min(1000).max(1000000000000).optional(),
      feePct: z.number().min(0).max(1).optional(),
    }),
    response: robustnessResponse,
    async handler(ctx, args): Promise<RobustnessOut> {
      const startedAt = Date.now();
      const strategy = args.strategy as StrategyId;
      const baseParams: StrategyParams = paramsFromFlatArgs(args);
      const stopEnabled = args.stopEnabled ?? false;
      const fail = (message: string): RobustnessOut => ({
        ok: false,
        message,
        symbol: args.symbol,
        name:
          args.symbol === "t00"
            ? "加權指數"
            : (NAME_BY_SYMBOL.get(args.symbol) ?? args.symbol),
        isIndex: args.symbol === "t00",
        strategy,
        strategyLabel: STRATEGY_LABELS[strategy],
        historyNote: "",
        dataFrom: null,
        dataTo: null,
        runFrom: null,
        runTo: null,
        sessions: 0,
        elapsedMs: Date.now() - startedAt,
        baseParams: paramLabelsFor(strategy, stopEnabled).map((p) => ({
          key: p.key,
          label: p.label,
          value: baseParams[p.key],
        })),
        base: null,
        rows: [],
        summary: null,
        conclusion: "",
      });

      if (MULTI_STRATEGIES.has(strategy)) {
        return fail(
          `${STRATEGY_LABELS[strategy]}是組合型策略，鄰近參數穩健性檢查不適用；請改用網格搜尋掃描回看期間，觀察績效隨參數變化的幅度。`,
        );
      }
      if (args.symbol !== "t00" && !NAME_BY_SYMBOL.has(args.symbol)) {
        return fail("不支援的標的代號，請選擇加權指數或觀察名單。");
      }
      if (args.from > args.to) {
        return fail("起始日期不可晚於結束日期。");
      }
      const labels = paramLabelsFor(strategy, stopEnabled);
      if (labels.length === 0) {
        return fail(
          `${STRATEGY_LABELS[strategy]}沒有可調參數，無法做鄰近參數穩健性檢查。`,
        );
      }

      // Neighbour values per parameter: base ± 1 and ± 2 steps,
      // clamped to the parameter's allowed range, deduplicated.
      type NeighbourDim = {
        key: keyof StrategyParams;
        label: string;
        values: number[];
      };
      const dims: NeighbourDim[] = [];
      for (const p of labels) {
        const range = PARAM_RANGES[p.key];
        const step = args.steps?.[p.key] ?? PARAM_STEPS[p.key];
        const round = (v: number): number =>
          range.integer ? Math.round(v) : Math.round(v * 10000) / 10000;
        const base = baseParams[p.key];
        const seen = new Set<number>();
        const values: number[] = [];
        for (const k of [-2, -1, 0, 1, 2]) {
          const v = round(base + k * step);
          if (v < range.min || v > range.max || seen.has(v)) continue;
          seen.add(v);
          values.push(v);
        }
        if (!seen.has(round(base))) values.push(round(base));
        values.sort((a, b) => a - b);
        dims.push({ key: p.key, label: p.label, values });
      }
      let combos: StrategyParams[] = [{ ...baseParams }];
      for (const dim of dims) {
        const next: StrategyParams[] = [];
        for (const c of combos) {
          for (const v of dim.values) next.push({ ...c, [dim.key]: v });
        }
        combos = next;
      }
      if (combos.length > ROBUSTNESS_LIMIT) {
        return fail(
          `鄰近參數組合共 ${combos.length} 組，超過單次上限 ${ROBUSTNESS_LIMIT} 組，請縮小步進後再試。`,
        );
      }

      let loaded: StrategyBarsResult;
      try {
        await ensureCorporateActions(ctx);
        loaded = await loadStrategyBars(
          ctx,
          args.symbol,
          args.from,
          args.to,
          args.useAdjusted === false
            ? "none"
            : strategy === "dividend"
              ? "splitOnly"
              : "full",
        );
      } catch {
        return fail("歷史資料暫時無法取得，請稍後再試。");
      }
      const allRows = loaded.rows;
      const dataFrom = allRows[0]?.date ?? null;
      const dataTo = allRows[allRows.length - 1]?.date ?? null;
      let runStart = -1;
      let runEnd = -1;
      allRows.forEach((r, i) => {
        if (runStart < 0 && r.date >= args.from) runStart = i;
        if (r.date <= args.to) runEnd = i;
      });
      if (runStart < 0 || runEnd < runStart) {
        return {
          ...fail(
            `所選區間（${args.from} 至 ${args.to}）沒有可用交易日資料；此標的的資料範圍為 ${dataFrom ?? "—"} 至 ${dataTo ?? "—"}。`,
          ),
          historyNote: loaded.historyNote,
          dataFrom,
          dataTo,
        };
      }
      const sessions = runEnd - runStart + 1;
      if (sessions < 20) {
        return {
          ...fail(
            `區間內僅 ${sessions} 個交易日，不足以計算指標與績效（至少需要 20 個交易日）。`,
          ),
          historyNote: loaded.historyNote,
          dataFrom,
          dataTo,
        };
      }
      const uptoRows = allRows.slice(0, runEnd + 1);
      const uptoBars: Bars = barsFromRows(uptoRows);
      const winBars: Bars = barsFromRows(allRows.slice(runStart, runEnd + 1));
      const seriesKey = `${args.symbol}|${uptoRows[0]?.date ?? ""}|${uptoRows[uptoRows.length - 1]?.date ?? ""}|${uptoRows.length}`;
      const initCash = args.initCash ?? 1000000;
      const opts = {
        initCash,
        lotSize: loaded.isIndex ? 0 : 1000,
        feeRate: (args.feePct ?? 0) / 100,
        allowOddLot: args.allowOddLot ?? false,
        tickKind: tickKindOf(args.symbol),
        realMode: args.realMode
          ? {
              feeDiscount: args.feeDiscount ?? 0.6,
              slippageBps: args.slippageBps ?? 5,
              volumeLimitPct: args.volumeLimitPct ?? 2.5,
              settlementRule: args.settlementRule ?? "loose",
            }
          : null,
      };
      const expansions: GridExpansion[] = dims.map((d) => ({
        key: d.key,
        label: d.label,
        values: d.values,
        swept: true,
      }));
      const baseKey = paramsKeyOf(expansions, baseParams);

      const rows: RobustnessOut["rows"] = [];
      let baseStats: PerfStats | null = null;
      for (const params of combos) {
        const { stats } = runWindowBacktest({
          factory: indicatorFactory,
          seriesKey,
          uptoBars,
          winBars,
          runStart,
          strategy,
          params,
          opts,
          config: {
            stopEnabled,
            dcaFreq: args.dcaFreq ?? "monthly",
          },
        });
        const isBase = paramsKeyOf(expansions, params) === baseKey;
        if (isBase) baseStats = stats;
        const out = statsToOut(stats);
        rows.push({
          params: paramsUsedOf(expansions, params),
          isBase,
          totalReturnPct: out.totalReturnPct,
          sharpe: out.sharpe,
          maxDrawdownPct: out.maxDrawdownPct,
          profitFactor: out.profitFactor,
          winRatePct: out.winRatePct,
          totalTrades: out.totalTrades,
        });
      }
      // Neighbour table: base first, then by total return descending.
      rows.sort((a, b) =>
        a.isBase === b.isBase
          ? b.totalReturnPct - a.totalReturnPct
          : a.isBase
            ? -1
            : 1,
      );

      const median = (xs: number[]): number => {
        if (xs.length === 0) return 0;
        const mid = Math.floor(xs.length / 2);
        return xs.length % 2 === 1
          ? (xs[mid] ?? 0)
          : ((xs[mid - 1] ?? 0) + (xs[mid] ?? 0)) / 2;
      };
      const returns = rows.map((r) => r.totalReturnPct).sort((a, b) => a - b);
      const sharpes = rows
        .map((r) => r.sharpe)
        .filter((v): v is number => v != null)
        .sort((a, b) => a - b);
      const baseOut = baseStats ? statsToOut(baseStats) : null;
      const baseReturn = baseOut?.totalReturnPct ?? 0;
      const maxDeviationPp =
        rows.length > 0
          ? Math.max(
              ...rows.map((r) => Math.abs(r.totalReturnPct - baseReturn)),
            )
          : 0;
      const profitableShare =
        rows.length > 0
          ? (rows.filter((r) => r.totalReturnPct > 0).length / rows.length) *
            100
          : 0;
      const summary: RobustnessOut["summary"] = {
        combos: rows.length,
        returnBest: returns[returns.length - 1] ?? 0,
        returnWorst: returns[0] ?? 0,
        returnMedian: median(returns),
        sharpeBest:
          sharpes.length > 0 ? (sharpes[sharpes.length - 1] ?? null) : null,
        sharpeWorst: sharpes.length > 0 ? (sharpes[0] ?? null) : null,
        sharpeMedian: sharpes.length > 0 ? median(sharpes) : null,
        profitableSharePct: r2num(profitableShare),
        maxDeviationPp: r2num(maxDeviationPp),
      };
      const spread =
        (returns[returns.length - 1] ?? 0) - (returns[0] ?? 0);
      const verdict =
        rows.length <= 1
          ? "此參數組合沒有可比較的鄰近組合。"
          : maxDeviationPp <= 5
            ? "鄰近參數的績效與基準組合接近，參數小幅變動對結果影響有限。"
            : maxDeviationPp <= 15
              ? "鄰近參數的績效有一定幅度的變化，選參數時需留意敏感度。"
              : "鄰近參數的績效變化幅度大，此組參數對小幅變動敏感，歷史最佳值可能帶有過度擬合風險。";
      const conclusion =
        rows.length <= 1
          ? verdict
          : `基準參數總報酬率 ${baseReturn.toFixed(2)}%；鄰近 ${rows.length} 組參數的總報酬率介於 ${(returns[0] ?? 0).toFixed(2)}% 至 ${(returns[returns.length - 1] ?? 0).toFixed(2)}%（中位數 ${median(returns).toFixed(2)}%，全距 ${spread.toFixed(2)} 個百分點），與基準的最大偏離 ${maxDeviationPp.toFixed(2)} 個百分點，${profitableShare.toFixed(1)}% 的鄰近組合維持正報酬。${verdict}`;

      return {
        ok: true,
        message: "",
        symbol: args.symbol,
        name: loaded.name,
        isIndex: loaded.isIndex,
        strategy,
        strategyLabel: STRATEGY_LABELS[strategy],
        historyNote: loaded.historyNote,
        dataFrom,
        dataTo,
        runFrom: winBars.dates[0] ?? null,
        runTo: winBars.dates[winBars.dates.length - 1] ?? null,
        sessions,
        elapsedMs: Date.now() - startedAt,
        baseParams: paramsUsedOf(expansions, baseParams),
        base: baseOut
          ? {
              totalReturnPct: baseOut.totalReturnPct,
              sharpe: baseOut.sharpe,
              maxDrawdownPct: baseOut.maxDrawdownPct,
              profitFactor: baseOut.profitFactor,
              winRatePct: baseOut.winRatePct,
              totalTrades: baseOut.totalTrades,
            }
          : null,
        rows,
        summary,
        conclusion,
      };
    },
  }),
} satisfies ActionsModule;
