import {
  defineAction,
  type ActionsModule,
  z,
} from "./runtime";
import {
  BACKTEST_RANGE_LABELS,
  BASKET_HISTORY_NOTE,
  DEFAULT_ROTATION_BASKET,
  GRID_LIMIT,
  GRID_SORT_LABELS,
  LIBRARY_ORDER,
  MULTI_STRATEGIES,
  ORDER_SOURCE_LABELS,
  PARAM_RANGES,
  PARAM_STEPS,
  ROBUSTNESS_LIMIT,
  SIGNAL_STRATEGIES,
  STRATEGY_GROUPS,
  WF_WINDOW_LIMIT,
  backtestArchiveResponse,
  backtestConfigNote,
  backtestRangeKeyArg,
  comparisonResponse,
  configFromArgs,
  corpActionOut,
  costsToOut,
  ddTopEvents,
  deleteBacktestArchiveResponse,
  expandGridParam,
  expandStrategyGrid,
  flatParamsArg,
  gridMetricValue,
  gridParamsArg,
  gridSearchResponse,
  gridSortBySchema,
  loadBasket,
  loadBasketCoverage,
  orderToOut,
  ordersFromLegs,
  ordersFromRealOrders,
  ordersFromTrades,
  paramLabelsFor,
  paramsFromFlatArgs,
  paramsKeyOf,
  paramsUsedOf,
  prewarmOtcGridBars,
  r2num,
  realModeOf,
  recordBacktestArchive,
  recordStrategyRun,
  rewardFillsFromMulti,
  rewardFillsFromSim,
  rewardForRun,
  rewardToOut,
  rewardWeightsArg,
  rewardWeightsFromArgs,
  robustnessResponse,
  runMultiWindow,
  runWindowBacktest,
  simDividendsOf,
  sliceBars,
  statsToOut,
  strategyBacktestResponse,
  strategyConfigArg,
  strategyEnum,
  strategyOrdersResponse,
  strategyPositionsResponse,
  strategyScheduleResponse,
  type BacktestArchiveInput,
  type BacktestRangeKey,
  type BasketLoad,
  type ComparisonOut,
  type GridExpansion,
  type GridSearchOut,
  type GridSortBy,
  type OrderSource,
  type RewardCalc,
  type RobustnessOut,
  type StrategyBacktestOut,
  type WalkForwardOut,
  walkForwardResponse,
  weightsMapOf,
} from "./backtest-model";
import {
  DEFAULT_STRATEGY_PARAMS,
  barsFromRows,
  buildStrategySignals,
  computeDrawdowns,
  computeStats,
  simulateBasketBuyHold,
  simulateBuyHold,
  simulateDca,
  simulateDividendReinvest,
  simulateFromSignals,
  type Bars,
  type CostSummary,
  type DividendRecord,
  type MultiSimResult,
  type PerfStats,
  type RealModeOptions,
  type SimOptions,
  type SimResult,
  type SimTrade,
  type StrategyId,
  type StrategyParams,
} from "./engine";
import {
  NAME_BY_SYMBOL,
  WATCHLIST_STOCKS,
  latestQuoteBySymbol,
  taipeiNowParts,
} from "./shared-market-runtime";
import { STRATEGY_LABELS, loadStrategyBars } from "./market-strategy-bars";
import {
  ensureCorporateActions,
  getCorporateActions,
  loadDividendRecords,
  tickKindOf,
  type StrategyBarsResult,
} from "./shared-backtest-model";
import {
  indicatorFactory,
} from "./shared-prediction-engine";
import * as schema from "./schema";
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  lte,
  type SQL,
} from "drizzle-orm";
import {
  STRATEGY_ORDER_RETENTION,
} from "./strategy-persistence";
import {
  isSession,
} from "./trading-calendar";

// PR#4 除息覆蓋揭露（純揭露，不改任何計算）：一般單檔回測（還原價、
// 非指數）與組合回測（ETF 輪動／再平衡）也回報行事曆除息紀錄的
// 覆蓋範圍，讓還原價報酬的資料邊界看得見。股息再投入策略維持原有
// 專屬揭露，不走這裡。
type DividendCoverageEntry = {
  symbol: string;
  coverage: Awaited<ReturnType<typeof loadDividendRecords>>;
};

function dividendCoverageDisclosure(
  entries: DividendCoverageEntry[],
  winFrom: string,
  winTo: string,
): StrategyBacktestOut["dividendCoverage"] {
  const all = entries.flatMap((e) => e.coverage.records);
  const inWindow = all.filter((r) => r.date >= winFrom && r.date <= winTo);
  const afterWindow = all.filter((r) => r.date > winTo);
  const missing = entries.filter((e) => e.coverage.records.length === 0);
  const froms = entries
    .map((e) => e.coverage.from)
    .filter((d): d is string => d != null)
    .sort();
  const tos = entries
    .map((e) => e.coverage.to)
    .filter((d): d is string => d != null)
    .sort();
  const isPortfolio = entries.length > 1;
  let note: string;
  if (all.length === 0) {
    note = isPortfolio
      ? `行事曆中查無組合成分標的的除息紀錄（附金額者，共 ${missing.length} 檔查無：${missing.map((e) => e.symbol).join("、")}），本次回測價格未經除息還原。`
      : "行事曆中查無此標的的除息紀錄（附金額者），本次回測價格未經除息還原。";
  } else {
    note =
      `配息資料來源：行事曆除息事件（使用者確認紀錄＋證交所／櫃買中心除權除息預告表），合計涵蓋 ${froms[0]} 至 ${tos[tos.length - 1]} 共 ${all.length} 筆；本次區間內 ${inWindow.length} 筆。` +
      (isPortfolio && missing.length > 0
        ? `其中 ${missing.length} 檔成分標的查無除息紀錄（附金額者：${missing.map((e) => e.symbol).join("、")}），該等標的價格未經除息還原。`
        : "") +
      "本次回測不發放現金股利，報酬以還原價計算（除息日前價格依配息金額還原）；涵蓋期間以外的歷史配息不在資料內、未納入還原，數字不是完整的歷史總報酬。" +
      (afterWindow.length > 0
        ? `另有 ${afterWindow.length} 筆除息預告在區間結束（${winTo}）之後，未計入本次區間。`
        : "");
  }
  return {
    recordsTotal: all.length,
    recordsInWindow: inWindow.length,
    coverageFrom: froms[0] ?? null,
    coverageTo: tos[tos.length - 1] ?? null,
    // 純揭露：本次回測不發放現金股利，實發總額恆為 0。
    totalDividends: 0,
    note,
  };
}

// 揭露載入失敗不擋回測結果：查不到就回 null（與未揭露相同呈現）。
async function loadDividendCoverageDisclosure(
  ctx: Parameters<typeof loadDividendRecords>[0],
  symbols: string[],
  winFrom: string,
  winTo: string,
): Promise<StrategyBacktestOut["dividendCoverage"]> {
  try {
    const entries: DividendCoverageEntry[] = [];
    for (const symbol of symbols) {
      entries.push({ symbol, coverage: await loadDividendRecords(ctx, symbol) });
    }
    return dividendCoverageDisclosure(entries, winFrom, winTo);
  } catch {
    return null;
  }
}

export const routesBacktest = {

  runStrategyBacktest: defineAction({
    description:
      "Runs one strategy-library template （雙均線交叉 / MACD 趨勢 / 動能 / 方法 1・大盤預測模型（交易版） / RSI 超買超賣 / 方法 8・布林帶均值回歸 / 均值回歸 / 定期定額 / ETF 輪動 / 再平衡 / 股息再投入 / 買進持有, with the stop-loss/take-profit exit overlay attachable to any signal strategy) over one symbol — the TAIEX index (symbol t00, full history from 1999) or one of the watchlist stocks; the two portfolio strategies run over a basket instead (rotation default 0050/0056/00878/00919/006208, rebalance default 0050 60% / 00679B 40%) — through the vectorbt-style core engine (server/src/engine.ts): indicator-factory columns, crossed_above/crossed_below signal columns, portfolio simulation (long-only all-in/all-out from signals, whole 1,000-share lots for stocks, fractional units for the index, signals computed on the close and executed at the next session's open, fee rate default 0; DCA and dividend reinvestment buy fractional odd lots on their schedules; stops execute intraday at the stop/take price), and portfolio.stats()-equivalent performance metrics against the buy-and-hold benchmark on the same symbol, period and starting cash (for portfolios: the same basket bought and held). Dividend reinvestment uses only the calendar's own ex-dividend records and reports their coverage honestly. Returns the window's price series, indicator overlays, trades, both equity curves and both stat blocks. Layer 4: the run's executions are also recorded into the strategy order book and its end positions replace the strategy's rows in strategy_positions (paper records only; the response figures are computed exactly as before, and it never touches the mantra ledger, prediction locks, daily records or schedules). Paper simulation only — no trading advice. Also returns the FinRL-style multi-objective reward breakdown for the run (annualized return − drawdown/volatility/turnover penalties − real-mode cost ratio + dividend cash-flow bonus, with adjustable weights; an evaluation score only — no existing figure changes). Long-period runs: pass from/to spanning 近 10 年 or 近 20 年 (the TAIEX index history reaches back to 1999; listed stocks and baskets load the backfilled daily bars (STOCK_DAY stored from 2023-01-01, 0050 from 2017-01; 00679B Yahoo Finance bars from its 2017-01-17 listing; other OTC symbols only ~66 sessions) plus 400 days of warmup, and the actual run window converges to the available data, reported in runFrom/runTo — so ETF 輪動's longest genuine span is about 3.9 years and 再平衡 genuinely spans 近 1 / 3 / 5 年 but not 近 10 / 20 年 (00679B listed in 2017)). Unless archive:false is passed, a finished run is also archived into strategy_backtest_archives (template, rangeKey period label, requested and actual dates, annualized/total return, max drawdown, Sharpe, win rate, trade count, benchmark figures, parameter/configuration notes) for the 回測比較 page; the response reports archiveId/archiveNote.",
    request: z.object({
      symbol: z.string().min(1).max(10),
      strategy: strategyEnum,
      ...flatParamsArg,
      ...strategyConfigArg,
      ...rewardWeightsArg,
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      initCash: z.number().min(1000).max(1000000000000).optional(),
      feePct: z.number().min(0).max(1).optional(),
      // 回測存檔： period preset label for the archive row, and
      // archive:false for automatic / drill-in re-runs that must
      // not write an archive row. Default: archive the run.
      rangeKey: backtestRangeKeyArg,
      archive: z.boolean().optional(),
    }),
    response: strategyBacktestResponse,
    async handler(ctx, args): Promise<StrategyBacktestOut> {
      const strategy = args.strategy as StrategyId;
      const params: StrategyParams = paramsFromFlatArgs(args);
      const config = configFromArgs(args);
      const initCash = args.initCash ?? 1000000;
      const feeRate = (args.feePct ?? 0) / 100;
      const paramsUsed = paramLabelsFor(strategy, config.stopEnabled).map(
        (p) => ({
          key: p.key,
          label: p.label,
          value: params[p.key],
        }),
      );
      // 回測存檔 inputs shared by both success branches below.
      const archiveRangeKey: BacktestRangeKey = args.rangeKey ?? "custom";
      const shouldArchive = args.archive !== false;
      const archiveConfigNote = backtestConfigNote({
        initCash,
        feePct: args.feePct ?? 0,
        config,
      });
      const archiveParamsNote = (extra: string[]): string =>
        [
          paramsUsed.map((x) => `${x.label} ${x.value}`).join("、"),
          ...extra,
        ]
          .filter((x) => x !== "")
          .join("・") || "無參數";
      const fail = (message: string): StrategyBacktestOut => ({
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
        paramsUsed,
        historyNote: "",
        dataFrom: null,
        dataTo: null,
        runFrom: null,
        runTo: null,
        sessions: 0,
        dates: [],
        opens: [],
        highs: [],
        lows: [],
        closes: [],
        overlays: [],
        equity: [],
        benchmarkEquity: [],
        drawdown: [],
        drawdownEvents: [],
        drawdownSummary: null,
        trades: [],
        portfolioTrades: [],
        dividendEvents: [],
        dividendCoverage: null,
        totalInvested: null,
        investedReturnPct: null,
        corporateActions: [],
        priceAdjusted: false,
        oddLotAllowed: config.allowOddLot,
        realMode: config.realMode,
        orders: [],
        costs: null,
        blockedSignals: [],
        stats: null,
        benchmarkStats: null,
        reward: null,
        archiveId: null,
        archiveNote: "",
      });

      if (args.from > args.to) {
        return fail("起始日期不可晚於結束日期。");
      }
      await ensureCorporateActions(ctx);

      // --- Portfolio strategies (ETF rotation / rebalancing): the
      // symbol argument is replaced by the basket configuration. ---
      if (MULTI_STRATEGIES.has(strategy)) {
        const basketSymbols =
          strategy === "rotation"
            ? [...new Set(config.basket)]
            : [...new Set(config.weights.map((w) => w.symbol))];
        for (const s of basketSymbols) {
          if (!NAME_BY_SYMBOL.has(s)) {
            return fail(
              `組合標的「${s}」不在 ${WATCHLIST_STOCKS.length} 檔觀察名單內，請重新勾選成分標的。`,
            );
          }
        }
        if (basketSymbols.length < 2) {
          return fail("組合策略至少需要 2 檔成分標的。");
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
          return fail("歷史資料暫時無法取得，請稍後再試。");
        }
        const axis = basket.axis;
        if (axis.length < 20) {
          return {
            ...fail(
              `區間內僅 ${axis.length} 個交易日，不足以計算績效（至少需要 20 個交易日）。成分標的的資料範圍為 ${basket.dataFrom ?? "—"} 至 ${basket.dataTo ?? "—"}。`,
            ),
            dataFrom: basket.dataFrom,
            dataTo: basket.dataTo,
            dividendCoverage: config.useAdjusted
              ? await loadDividendCoverageDisclosure(
                  ctx,
                  basketSymbols,
                  args.from,
                  args.to,
                )
              : null,
          };
        }
        const opts = {
          initCash,
          lotSize: 1000,
          feeRate,
          realMode: realModeOf(config),
        };
        const { stats, sim } = runMultiWindow({
          basket,
          axisDates: axis,
          strategy,
          params,
          config,
          opts,
        });
        const bench = simulateBasketBuyHold(
          basket.series,
          axis,
          strategy === "rotation" ? null : weightsMapOf(config.weights),
          opts,
        );
        const benchStats = computeStats({
          dates: axis,
          equity: bench.equity,
          initCash,
          closedTrades: [],
          benchmarkEquity: bench.equity,
        });
        const dd = computeDrawdowns({ dates: axis, equity: sim.equity, initCash });
        // Price series for the chart: an equal-weight price index of
        // the basket members (each member's close rebased to 100 at
        // its first axis session, then averaged) — a real computed
        // series from the members' closes, labeled as such.
        const alignedCloses = basket.series.map((s) => {
          const byDate = new Map(s.bars.dates.map((d, i) => [d, s.bars.close[i] ?? NaN]));
          let first = NaN;
          const col = axis.map((d) => {
            const c = byDate.get(d);
            if (c != null && Number.isFinite(c)) {
              if (!Number.isFinite(first)) first = c;
              return first > 0 ? (c / first) * 100 : NaN;
            }
            return NaN;
          });
          // Forward-fill gaps so the average is defined every session.
          let last = NaN;
          return col.map((v) => {
            if (Number.isFinite(v)) last = v;
            return last;
          });
        });
        const basketIndex = axis.map((_, j) => {
          const vals = alignedCloses
            .map((c) => c[j] ?? NaN)
            .filter((v) => Number.isFinite(v));
          return vals.length > 0
            ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 100) /
                100
            : 0;
        });
        const colE = (arr: Float64Array): number[] =>
          Array.from(arr, (v) => Math.round(v * 100) / 100);
        const basketName =
          strategy === "rotation"
            ? `ETF 輪動組合（${basketSymbols.join("、")}）`
            : `再平衡組合（${config.weights.map((w) => `${w.symbol} ${w.weightPct}%`).join("、")}）`;
        // Layer 4: record this run's orders + end positions.
        // archive:false (automatic first run / drill-in re-runs)
        // records nothing, exactly like the archive row.
        const ledgerSaved =
          !shouldArchive ||
          (await recordStrategyRun(ctx, {
            strategy,
            source: "single",
            runSymbol: "basket",
          runFrom: axis[0] ?? null,
          runTo: axis[axis.length - 1] ?? null,
          paramsNote: paramsUsed
            .map((p) => `${p.label} ${p.value}`)
            .join("、"),
            orders: config.realMode
              ? ordersFromRealOrders(sim.orders, "basket")
              : ordersFromLegs(sim.legs, feeRate),
          }));
        // Reward layer: score this basket run from its own legs /
        // order log plus each member's calendar dividend records.
        const basketRecords = new Map<string, DividendRecord[]>();
        const basketCoverages: DividendCoverageEntry[] = [];
        for (const s of basketSymbols) {
          const cov = await loadDividendRecords(ctx, s);
          basketCoverages.push({ symbol: s, coverage: cov });
          if (cov.records.length > 0) basketRecords.set(s, cov.records);
        }
        const basketReward = rewardForRun({
          stats,
          equity: sim.equity,
          initCash,
          realMode: config.realMode,
          costs: sim.costs,
          fills: rewardFillsFromMulti(sim),
          recordsBySymbol: basketRecords,
          from: axis[0] ?? "",
          to: axis[axis.length - 1] ?? "",
          weights: rewardWeightsFromArgs(args),
        });
        const basketArchiveId = shouldArchive
          ? await recordBacktestArchive(ctx, {
              strategy,
              symbol: "basket",
              symbolName: basketName,
              source: "single",
              rangeKey: archiveRangeKey,
              requestedFrom: args.from,
              requestedTo: args.to,
              runFrom: axis[0] ?? "",
              runTo: axis[axis.length - 1] ?? "",
              sessions: axis.length,
              paramsNote: archiveParamsNote([
                strategy === "rotation"
                  ? `成分 ${basketSymbols.join("、")}`
                  : `權重 ${config.weights.map((w) => `${w.symbol} ${w.weightPct}%`).join("、")}・${config.rebalanceFreq === "quarterly" ? "每季" : "每月"}再平衡`,
              ]),
              configNote: archiveConfigNote,
              initCash,
              stats,
              benchmarkTotalReturnPct: benchStats.totalReturnPct,
              benchmarkAnnualReturnPct: benchStats.annualReturnPct,
              tradeCount:
                strategy === "rotation"
                  ? sim.trades.length
                  : sim.legs.length,
              rewardScore: basketReward
                ? Math.round(basketReward.score * 10000) / 100
                : null,
            })
          : null;
        return {
          ok: true,
          message: "",
          symbol: "basket",
          name: basketName,
          isIndex: false,
          strategy,
          strategyLabel: STRATEGY_LABELS[strategy],
          paramsUsed,
          historyNote:
            BASKET_HISTORY_NOTE,
          dataFrom: basket.dataFrom,
          dataTo: basket.dataTo,
          runFrom: axis[0] ?? null,
          runTo: axis[axis.length - 1] ?? null,
          sessions: axis.length,
          dates: axis,
          opens: basketIndex,
          highs: basketIndex,
          lows: basketIndex,
          closes: basketIndex,
          overlays: [],
          equity: colE(sim.equity),
          benchmarkEquity: colE(bench.equity),
          drawdown: colE(dd.series),
          drawdownEvents: ddTopEvents(dd.events),
          drawdownSummary: {
            maxDrawdownPct: r2num(dd.maxDrawdownPct),
            longestUnderwaterDays: dd.longestUnderwaterDays,
            underwaterPct: r2num(dd.underwaterPct),
            eventCount: dd.events.length,
          },
          trades: sim.trades.map((t) => ({
            entryIndex: t.entryIndex,
            entryDate: t.entryDate,
            entryPrice: Math.round(t.entryPrice * 100) / 100,
            exitIndex: t.exitIndex,
            exitDate: t.exitDate,
            exitPrice:
              t.exitPrice == null
                ? null
                : Math.round(t.exitPrice * 100) / 100,
            shares: Math.round(t.shares * 10000) / 10000,
            pnl: t.pnl == null ? null : Math.round(t.pnl * 100) / 100,
            returnPct:
              t.returnPct == null
                ? null
                : Math.round(t.returnPct * 100) / 100,
            open: t.open,
            symbol: t.symbol ?? null,
            exitReason: t.exitReason ?? null,
          })),
          portfolioTrades: sim.legs.map((l) => ({
            date: l.date,
            symbol: l.symbol,
            name: basket.names.get(l.symbol) ?? l.symbol,
            side: l.side,
            shares: Math.round(l.shares * 10000) / 10000,
            price: Math.round(l.price * 100) / 100,
            amount: Math.round(l.amount * 100) / 100,
            reason: l.reason,
          })),
          dividendEvents: [],
          dividendCoverage: config.useAdjusted
            ? dividendCoverageDisclosure(
                basketCoverages,
                axis[0] ?? "",
                axis[axis.length - 1] ?? "",
              )
            : null,
          totalInvested: null,
          investedReturnPct: null,
          corporateActions: [],
          priceAdjusted: config.useAdjusted,
          oddLotAllowed: config.allowOddLot,
          realMode: config.realMode,
          orders: sim.orders.map(orderToOut),
          costs: costsToOut(sim.costs),
          blockedSignals: [],
          stats: statsToOut(stats),
          benchmarkStats: statsToOut(benchStats),
          reward: rewardToOut(basketReward),
          archiveId: basketArchiveId,
          archiveNote: !shouldArchive
            ? "本次為自動試算，未存檔；按「執行回測」即自動存到回測比較。"
            : basketArchiveId != null
              ? `已自動存檔到回測比較（存檔 #${basketArchiveId}）。`
              : "存檔失敗，本次結果未記到回測比較，請稍後重新執行。",
          ledgerWarning: ledgerSaved
            ? undefined
            : "策略帳本寫入失敗；本次回測數字仍可查看。",
        };
      }

      if (args.symbol !== "t00" && !NAME_BY_SYMBOL.has(args.symbol)) {
        return fail("不支援的標的代號，請選擇加權指數或觀察名單。");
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
        return fail("歷史資料暫時無法取得，請稍後再試。");
      }
      const allRows = loaded.rows;
      const dataFrom = allRows[0]?.date ?? null;
      const dataTo = allRows[allRows.length - 1]?.date ?? null;

      // Run window: first bar on/after `from` through last bar
      // on/before `to`. Indicators are computed over every bar up to
      // the window's end (warmup included), signals are sliced to
      // the window, and the portfolio starts flat at the window open.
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
          dividendCoverage:
            config.useAdjusted && !loaded.isIndex && strategy !== "dividend"
              ? await loadDividendCoverageDisclosure(
                  ctx,
                  [args.symbol],
                  args.from,
                  args.to,
                )
              : null,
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
          dividendCoverage:
            config.useAdjusted && !loaded.isIndex && strategy !== "dividend"
              ? await loadDividendCoverageDisclosure(
                  ctx,
                  [args.symbol],
                  args.from,
                  args.to,
                )
              : null,
        };
      }

      const uptoRows = allRows.slice(0, runEnd + 1);
      const uptoBars: Bars = barsFromRows(uptoRows);
      const winRows = allRows.slice(runStart, runEnd + 1);
      const winBars: Bars = barsFromRows(winRows);
      const seriesKey = `${args.symbol}|${uptoRows[0]?.date ?? ""}|${uptoRows[uptoRows.length - 1]?.date ?? ""}|${uptoRows.length}`;
      const opts = {
        initCash,
        lotSize: loaded.isIndex ? 0 : 1000,
        feeRate,
        allowOddLot: config.allowOddLot,
        tickKind: tickKindOf(args.symbol),
        realMode: realModeOf(config),
      };
      const bench = simulateBuyHold(winBars, opts);

      // Dividend reinvestment is enabled only for symbols that have
      // dividend records in the calendar; the coverage is reported
      // with the result either way.
      let dividendCoverage: StrategyBacktestOut["dividendCoverage"] = null;
      let divSim: ReturnType<typeof simulateDividendReinvest> | null = null;
      if (strategy === "dividend") {
        const coverage = await loadDividendRecords(ctx, args.symbol);
        const winFrom = winBars.dates[0] ?? "";
        const winTo = winBars.dates[winBars.dates.length - 1] ?? "";
        const inWindow = coverage.records.filter(
          (r) => r.date >= winFrom && r.date <= winTo,
        );
        if (coverage.records.length === 0) {
          return {
            ...fail(
              `${loaded.name}（${args.symbol}）在行事曆中沒有任何附金額的除息紀錄，股息再投入不適用。行事曆的配息資料涵蓋使用者確認的除息紀錄與證交所／櫃買中心除權除息預告表，涵蓋期間以外的配息不在資料內，本策略不會以推測金額計算。`,
            ),
            historyNote: loaded.historyNote,
            dataFrom,
            dataTo,
            dividendCoverage: {
              recordsTotal: 0,
              recordsInWindow: 0,
              coverageFrom: null,
              coverageTo: null,
              totalDividends: 0,
              note: "行事曆中查無此標的的除息紀錄（附金額者）。",
            },
          };
        }
        divSim = simulateDividendReinvest(winBars, inWindow, opts);
        dividendCoverage = {
          recordsTotal: coverage.records.length,
          recordsInWindow: inWindow.length,
          coverageFrom: coverage.from,
          coverageTo: coverage.to,
          totalDividends: Math.round(divSim.totalDividends * 100) / 100,
          note:
            inWindow.length === 0
              ? `行事曆共有 ${coverage.records.length} 筆此標的的除息紀錄（${coverage.from} 至 ${coverage.to}），但都不在本次回測區間內，本次結果與買進持有相同。行事曆涵蓋期間以外的歷史配息不在資料內，未納入計算。`
              : `配息資料來源：行事曆除息事件（使用者確認紀錄＋證交所／櫃買中心除權除息預告表），涵蓋 ${coverage.from} 至 ${coverage.to} 共 ${coverage.records.length} 筆；本次區間內 ${inWindow.length} 筆。涵蓋期間以外的歷史配息不在資料內，未納入計算，數字不是完整的歷史總報酬。`,
        };
      } else if (config.useAdjusted && !loaded.isIndex) {
        // PR#4：一般策略（還原價、非指數）同樣揭露配息覆蓋，純揭露
        // 不發放現金股利、不改計算。
        dividendCoverage = await loadDividendCoverageDisclosure(
          ctx,
          [args.symbol],
          winBars.dates[0] ?? "",
          winBars.dates[winBars.dates.length - 1] ?? "",
        );
      }

      let dcaSim: ReturnType<typeof simulateDca> | null = null;
      const signals = SIGNAL_STRATEGIES.has(strategy)
        ? buildStrategySignals(
            indicatorFactory,
            seriesKey,
            uptoBars,
            strategy,
            params,
          )
        : { entries: new Uint8Array(0), exits: new Uint8Array(0), overlays: [] };
      let sim: SimResult;
      if (strategy === "buyhold") {
        sim = bench;
      } else if (strategy === "dca") {
        dcaSim = simulateDca(winBars, {
          ...opts,
          amount: params.dcaAmount,
          freq: config.dcaFreq,
        });
        sim = dcaSim;
      } else if (strategy === "dividend" && divSim) {
        sim = divSim;
      } else {
        const simOpts: SimOptions = {
          ...opts,
          firstPrevClose:
            runStart > 0 ? (allRows[runStart - 1]?.close ?? undefined) : undefined,
          ...(config.stopEnabled
            ? {
                stopLossPct: params.stopLossPct,
                takeProfitPct: params.takeProfitPct,
              }
            : {}),
        };
        sim = simulateFromSignals(
          winBars,
          signals.entries.slice(runStart),
          signals.exits.slice(runStart),
          simOpts,
        );
      }
      const closedTrades = sim.trades.filter((t) => !t.open);
      const stats = computeStats({
        dates: winBars.dates,
        equity: sim.equity,
        initCash,
        closedTrades,
        benchmarkEquity: bench.equity,
      });
      // Benchmark trade statistics treat the holding as liquidated
      // at the final close (that is what its end value means).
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
      const benchStats = computeStats({
        dates: winBars.dates,
        equity: bench.equity,
        initCash,
        closedTrades: benchTrade ? [benchTrade] : [],
      });
      const dd = computeDrawdowns({
        dates: winBars.dates,
        equity: sim.equity,
        initCash,
      });

      const col = (arr: Float64Array): number[] =>
        Array.from(arr, (v) => Math.round(v * 100) / 100);
      const colNullable = (arr: Float64Array): Array<number | null> =>
        Array.from(arr, (v) =>
          Number.isFinite(v) ? Math.round(v * 100) / 100 : null,
        );
      const corpActions = loaded.isIndex
        ? []
        : await getCorporateActions(ctx, args.symbol);

      // Layer 4: record this run's orders + end positions.
      // archive:false (automatic first run / drill-in re-runs)
      // records nothing, exactly like the archive row.
      const ledgerSaved =
        !shouldArchive ||
        (await recordStrategyRun(ctx, {
          strategy,
          source: "single",
          runSymbol: args.symbol,
        runFrom: winBars.dates[0] ?? null,
        runTo: winBars.dates[winBars.dates.length - 1] ?? null,
        paramsNote: paramsUsed.map((p) => `${p.label} ${p.value}`).join("、"),
          orders: config.realMode
            ? ordersFromRealOrders(sim.orders, args.symbol)
            : ordersFromTrades({
                trades: sim.trades,
                blocked: sim.blocked,
                feeRate,
                dates: winBars.dates,
                defaultSymbol: args.symbol,
                scheduled:
                  strategy === "buyhold" ||
                  strategy === "dca" ||
                  strategy === "dividend",
              }),
        }));

      // Reward layer: score this run from its own trades / order
      // log plus the calendar's dividend records for the symbol
      // (the index has none — its cash-flow term is 0). For the
      // dividend-reinvestment strategy the simulation's own
      // credited total is authoritative.
      const rewardRecords = new Map<string, DividendRecord[]>();
      if (!loaded.isIndex && strategy !== "dividend") {
        const cov = await loadDividendRecords(ctx, args.symbol);
        if (cov.records.length > 0) {
          rewardRecords.set(args.symbol, cov.records);
        }
      }
      const runReward = rewardForRun({
        stats,
        equity: sim.equity,
        initCash,
        realMode: config.realMode,
        costs: sim.costs,
        fills: rewardFillsFromSim(sim, args.symbol),
        recordsBySymbol: rewardRecords,
        from: winBars.dates[0] ?? "",
        to: winBars.dates[winBars.dates.length - 1] ?? "",
        weights: rewardWeightsFromArgs(args),
        simTotalDividends: divSim ? divSim.totalDividends : null,
      });

      const archiveId = shouldArchive
        ? await recordBacktestArchive(ctx, {
            strategy,
            symbol: args.symbol,
            symbolName: loaded.name,
            source: "single",
            rangeKey: archiveRangeKey,
            requestedFrom: args.from,
            requestedTo: args.to,
            runFrom: winBars.dates[0] ?? "",
            runTo: winBars.dates[winBars.dates.length - 1] ?? "",
            sessions,
            paramsNote: archiveParamsNote([
              ...(strategy === "dca"
                ? [config.dcaFreq === "weekly" ? "每週買進" : "每月買進"]
                : []),
              ...(config.stopEnabled && SIGNAL_STRATEGIES.has(strategy)
                ? ["含停損停利"]
                : []),
            ]),
            configNote: archiveConfigNote,
            initCash,
            stats,
            benchmarkTotalReturnPct: benchStats.totalReturnPct,
            benchmarkAnnualReturnPct: benchStats.annualReturnPct,
            tradeCount:
              strategy === "dca"
                ? sim.trades.length
                : strategy === "dividend"
                  ? sim.trades.length
                  : stats.totalTrades,
            rewardScore: runReward
              ? Math.round(runReward.score * 10000) / 100
              : null,
          })
        : null;

      return {
        ok: true,
        message: "",
        symbol: args.symbol,
        name: loaded.name,
        isIndex: loaded.isIndex,
        strategy,
        strategyLabel: STRATEGY_LABELS[strategy],
        paramsUsed,
        historyNote: loaded.historyNote,
        dataFrom,
        dataTo,
        runFrom: winBars.dates[0] ?? null,
        runTo: winBars.dates[winBars.dates.length - 1] ?? null,
        sessions,
        dates: winBars.dates,
        opens: col(winBars.open),
        highs: col(winBars.high),
        lows: col(winBars.low),
        closes: col(winBars.close),
        overlays: signals.overlays.map((o) => ({
          key: o.key,
          label: o.label,
          panel: o.panel,
          values: colNullable(o.values.slice(runStart)),
        })),
        equity: col(sim.equity),
        benchmarkEquity: col(bench.equity),
        drawdown: col(dd.series),
        drawdownEvents: ddTopEvents(dd.events),
        drawdownSummary: {
          maxDrawdownPct: r2num(dd.maxDrawdownPct),
          longestUnderwaterDays: dd.longestUnderwaterDays,
          underwaterPct: r2num(dd.underwaterPct),
          eventCount: dd.events.length,
        },
        trades: sim.trades.map((t) => ({
          entryIndex: t.entryIndex,
          entryDate: t.entryDate,
          entryPrice: Math.round(t.entryPrice * 100) / 100,
          exitIndex: t.exitIndex,
          exitDate: t.exitDate,
          exitPrice:
            t.exitPrice == null
              ? null
              : Math.round(t.exitPrice * 100) / 100,
          shares: Math.round(t.shares * 10000) / 10000,
          pnl:
            t.pnl == null ? null : Math.round(t.pnl * 100) / 100,
          returnPct:
            t.returnPct == null
              ? null
              : Math.round(t.returnPct * 100) / 100,
          open: t.open,
          symbol: t.symbol ?? null,
          exitReason:
            t.exitReason === "stop_loss"
              ? "停損"
              : t.exitReason === "take_profit"
                ? "停利"
                : null,
        })),
        portfolioTrades: [],
        dividendEvents:
          divSim?.events.map((e) => ({
            date: e.date,
            amountPerShare: e.amountPerShare,
            sharesHeld: Math.round(e.sharesHeld * 10000) / 10000,
            cashAmount: Math.round(e.cashAmount * 100) / 100,
            reinvestDate: e.reinvestDate,
            reinvestPrice:
              e.reinvestPrice == null
                ? null
                : Math.round(e.reinvestPrice * 100) / 100,
            reinvestShares: Math.round(e.reinvestShares * 10000) / 10000,
          })) ?? [],
        dividendCoverage,
        totalInvested: dcaSim
          ? Math.round(dcaSim.totalInvested * 100) / 100
          : null,
        investedReturnPct:
          dcaSim && dcaSim.totalInvested > 0
            ? Math.round(
                (((sim.equity[sim.equity.length - 1] ?? initCash) -
                  (initCash - dcaSim.totalInvested)) /
                  dcaSim.totalInvested -
                  1) *
                  10000,
              ) / 100
            : null,
        corporateActions: corpActions.map(corpActionOut),
        priceAdjusted:
          config.useAdjusted &&
          corpActions.some(
            (a) =>
              a.actionDate <= (dataTo ?? "") &&
              (strategy === "dividend" ? a.kind === "split" : true),
          ),
        oddLotAllowed: config.allowOddLot,
        realMode: config.realMode,
        orders: sim.orders.map(orderToOut),
        costs: costsToOut(sim.costs),
        blockedSignals: sim.blocked.map((b) => ({
          signalDate: b.signalDate,
          executeDate: b.executeDate,
          side: b.side,
          reason: b.reason,
          limitPrice: Math.round(b.limitPrice * 100) / 100,
          signalClose: Math.round(b.signalClose * 100) / 100,
        })),
        stats: statsToOut(stats),
        benchmarkStats: statsToOut(benchStats),
        reward: rewardToOut(runReward),
        archiveId,
        archiveNote: !shouldArchive
          ? "本次為自動試算，未存檔；按「執行回測」即自動存到回測比較。"
          : archiveId != null
            ? `已自動存檔到回測比較（存檔 #${archiveId}）。`
            : "存檔失敗，本次結果未記到回測比較，請稍後重新執行。",
        ledgerWarning: ledgerSaved
          ? undefined
          : "策略帳本寫入失敗；本次回測數字仍可查看。",
      };
    },
  }),

  runGridSearch: defineAction({
    description:
      "Runs a parameter grid search with multi-symbol broadcasting over the full strategy library （雙均線交叉 / RSI / MACD / 布林帶均值回歸 / 買進持有 / 定期定額 / 動能 / 均值回歸 / ETF 輪動 / 再平衡 / 股息再投入 / 大盤預測模型（技術子模型）; the stop-loss/take-profit overlay's two parameters join the grid when the overlay is enabled): one strategy template is run over the cross product of the given symbols (TAIEX t00 and/or any of the watchlist stocks) and the given parameter grid — each parameter is either fixed at one value or swept over min/max/step. For the two portfolio strategies the symbols are the basket and each combination runs once over the whole basket. Every combination goes through the same core engine as runStrategyBacktest (indicator factory, signal columns, portfolio simulation, portfolio stats) on the same data pipelines and caches. A single run is capped at 1,000 combinations; above the cap it refuses with a message asking to narrow the grid. Rows come back sorted by the chosen metric （總報酬率 default, Sharpe, 獲利因子， 最大回撤 where the smallest drawdown ranks first, or the FinRL-style reward score), each with its full stat block and its reward score. With exactly one symbol and exactly two swept parameters it also returns a heatmap matrix of the sort metric. Layer 4: only the best-ranked combination is re-run once and recorded into the strategy order book / positions; all other combinations stay unrecorded. Paper research only, no trading advice.",
    request: z.object({
      symbols: z.array(z.string().min(1).max(10)).min(1).max(22),
      strategy: strategyEnum,
      params: gridParamsArg,
      ...strategyConfigArg,
      ...rewardWeightsArg,
      sortBy: gridSortBySchema.optional(),
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      initCash: z.number().min(1000).max(1000000000000).optional(),
      feePct: z.number().min(0).max(1).optional(),
    }),
    response: gridSearchResponse,
    async handler(ctx, args): Promise<GridSearchOut> {
      const startedAt = Date.now();
      const strategy = args.strategy as StrategyId;
      const config = configFromArgs(args);
      const sortBy = (args.sortBy ?? "totalReturn") as GridSortBy;
      const fail = (message: string, totalCombos = 0): GridSearchOut => ({
        ok: false,
        message,
        strategy,
        strategyLabel: STRATEGY_LABELS[strategy],
        sortBy,
        sortLabel: GRID_SORT_LABELS[sortBy],
        limit: GRID_LIMIT,
        totalCombos,
        combosRun: 0,
        elapsedMs: Date.now() - startedAt,
        rows: [],
        heatmap: null,
        skipped: [],
      });

      const symbols = [...new Set(args.symbols)];
      for (const s of symbols) {
        if (s !== "t00" && !NAME_BY_SYMBOL.has(s)) {
          return fail(
            `不支援的標的代號「${s}」，請選擇加權指數或 ${WATCHLIST_STOCKS.length} 檔觀察名單。`,
          );
        }
      }
      if (args.from > args.to) {
        return fail("起始日期不可晚於結束日期。");
      }
      const isMulti = MULTI_STRATEGIES.has(strategy);
      if (isMulti) {
        if (symbols.includes("t00")) {
          return fail("組合策略的成分不可包含加權指數，請勾選個股／ETF。");
        }
        if (symbols.length < 2) {
          return fail("組合策略至少需要 2 檔成分標的。");
        }
        if (strategy === "rebalance") {
          config.weights = config.weights.filter((w) =>
            symbols.includes(w.symbol),
          );
          if (config.weights.length < 2) {
            return fail(
              "再平衡的權重設定需涵蓋至少 2 檔已勾選的成分標的，請在單一回測頁籤設定權重或調整勾選。",
            );
          }
        }
      }

      // Expand the parameter grid (the strategy's own parameters,
      // plus the stop overlay's when enabled; a parameter with no
      // spec stays at its template default).
      type Expansion = {
        key: keyof StrategyParams;
        label: string;
        values: number[];
        swept: boolean;
      };
      const expansions: Expansion[] = [];
      let paramCombos = 1;
      for (const p of paramLabelsFor(strategy, config.stopEnabled)) {
        const spec = args.params?.[p.key];
        const exp = expandGridParam(p.key, p.label, spec);
        if ("error" in exp) return fail(exp.error);
        expansions.push({
          key: p.key,
          label: p.label,
          values: exp.values,
          swept: spec?.mode === "sweep",
        });
        paramCombos *= exp.values.length;
      }
      const totalCombos = paramCombos * (isMulti ? 1 : symbols.length);
      if (totalCombos > GRID_LIMIT) {
        return fail(
          `本次組合共 ${totalCombos.toLocaleString("en-US")} 組（${isMulti ? "組合" : `標的 ${symbols.length} 個`} × 參數 ${paramCombos.toLocaleString("en-US")} 組），超過單次上限 ${GRID_LIMIT.toLocaleString("en-US")} 組，請縮小參數範圍、加大步進或減少標的後再試。`,
          totalCombos,
        );
      }

      // Cartesian product of the parameter values over the defaults.
      let combos: StrategyParams[] = [{ ...DEFAULT_STRATEGY_PARAMS }];
      for (const exp of expansions) {
        const next: StrategyParams[] = [];
        for (const c of combos) {
          for (const v of exp.values) next.push({ ...c, [exp.key]: v });
        }
        combos = next;
      }

      const initCash = args.initCash ?? 1000000;
      const feeRate = (args.feePct ?? 0) / 100;
      await ensureCorporateActions(ctx);

      // The OTC symbols share one slow per-day table scan; warm
      // their bar cache once, together, before the pool starts.
      await prewarmOtcGridBars(ctx, symbols);

      type RawRow = {
        symbol: string;
        name: string;
        isIndex: boolean;
        paramsUsed: Array<{ key: string; label: string; value: number }>;
        /** Layer 4: the full parameter set, kept so the best row
         *  can be re-run once for the order book. */
        params: StrategyParams;
        runFrom: string;
        runTo: string;
        sessions: number;
        stats: PerfStats;
        costs: CostSummary | null;
        /** Reward score in percentage points (null when the run
         *  is too short to annualize). */
        rewardScore: number | null;
        metric: number | null;
      };
      // Layer 4: per-symbol bar context for the best-row re-run.
      type GridSymbolCtx = {
        uptoBars: Bars;
        winBars: Bars;
        runStart: number;
        seriesKey: string;
        dividends?: DividendRecord[];
      };
      const gridSymbolCtx = new Map<string, GridSymbolCtx>();
      let gridBasketCtx: {
        basket: BasketLoad;
        opts: {
          initCash: number;
          lotSize: number;
          feeRate: number;
          realMode: RealModeOptions | null;
        };
      } | null = null;
      // Symbols are processed through a small pool (at most 4 at a
      // time): the per-symbol data loads are independent network
      // waits — the OTC history scan in particular is slow on a cold
      // cache — so broadcasting over many symbols must overlap them
      // instead of stacking them serially. Results are assembled
      // back in input order afterwards.
      type SymbolPart = {
        rows: RawRow[];
        skipped: GridSearchOut["skipped"][number] | null;
      };
      const parts: Array<SymbolPart | undefined> = symbols.map(() => undefined);

      const runSymbol = async (idx: number): Promise<void> => {
        const symbol = symbols[idx] ?? "";
        const part: SymbolPart = { rows: [], skipped: null };
        parts[idx] = part;
        const name =
          symbol === "t00"
            ? "加權指數"
            : (NAME_BY_SYMBOL.get(symbol) ?? symbol);
        let loaded: StrategyBarsResult;
        try {
          loaded = await loadStrategyBars(
            ctx,
            symbol,
            args.from,
            args.to,
            !config.useAdjusted
              ? "none"
              : strategy === "dividend"
                ? "splitOnly"
                : "full",
          );
        } catch {
          part.skipped = {
            symbol,
            name,
            message: "歷史資料暫時無法取得，本次略過。",
          };
          return;
        }
        const allRows = loaded.rows;
        let runStart = -1;
        let runEnd = -1;
        allRows.forEach((r, i) => {
          if (runStart < 0 && r.date >= args.from) runStart = i;
          if (r.date <= args.to) runEnd = i;
        });
        if (runStart < 0 || runEnd < runStart) {
          part.skipped = {
            symbol,
            name: loaded.name,
            message: `所選區間沒有可用交易日資料（資料範圍 ${allRows[0]?.date ?? "—"} 至 ${allRows[allRows.length - 1]?.date ?? "—"}），本次略過。`,
          };
          return;
        }
        const sessions = runEnd - runStart + 1;
        if (sessions < 20) {
          part.skipped = {
            symbol,
            name: loaded.name,
            message: `區間內僅 ${sessions} 個交易日，不足以計算指標與績效（至少需要 20 個），本次略過。`,
          };
          return;
        }
        const uptoRows = allRows.slice(0, runEnd + 1);
        const uptoBars: Bars = barsFromRows(uptoRows);
        const winBars: Bars = barsFromRows(allRows.slice(runStart, runEnd + 1));
        const seriesKey = `${symbol}|${uptoRows[0]?.date ?? ""}|${uptoRows[uptoRows.length - 1]?.date ?? ""}|${uptoRows.length}`;
        const opts = {
          initCash,
          lotSize: loaded.isIndex ? 0 : 1000,
          feeRate,
          allowOddLot: config.allowOddLot,
          tickKind: tickKindOf(symbol),
          realMode: realModeOf(config),
        };
        let dividends: DividendRecord[] | undefined;
        // The symbol's calendar dividend records also feed every
        // combination's reward cash-flow term (loaded once here).
        const rewardRecords = new Map<string, DividendRecord[]>();
        {
          const coverage = await loadDividendRecords(ctx, symbol);
          if (coverage.records.length > 0) {
            rewardRecords.set(symbol, coverage.records);
          }
          if (strategy === "dividend") {
            if (coverage.records.length === 0) {
              part.skipped = {
                symbol,
                name: loaded.name,
                message:
                  "行事曆中沒有附金額的除息紀錄，股息再投入不適用，本次略過。",
              };
              return;
            }
            dividends = coverage.records;
          }
        }
        gridSymbolCtx.set(symbol, {
          uptoBars,
          winBars,
          runStart,
          seriesKey,
          dividends,
        });
        const rewardWeights = rewardWeightsFromArgs(args);
        for (const params of combos) {
          const run = runWindowBacktest({
            factory: indicatorFactory,
            seriesKey,
            uptoBars,
            winBars,
            runStart,
            strategy,
            params,
            opts,
            config: {
              stopEnabled: config.stopEnabled,
              dcaFreq: config.dcaFreq,
            },
            dividends,
          });
          const { stats, costs } = run;
          const reward = rewardForRun({
            stats,
            equity: run.equity,
            initCash,
            realMode: config.realMode,
            costs,
            fills: rewardFillsFromSim(run.sim, symbol),
            recordsBySymbol: rewardRecords,
            from: winBars.dates[0] ?? "",
            to: winBars.dates[winBars.dates.length - 1] ?? "",
            weights: rewardWeights,
            simTotalDividends: simDividendsOf(run.sim),
          });
          const rewardScore =
            reward == null
              ? null
              : Math.round(reward.score * 10000) / 100;
          part.rows.push({
            symbol,
            name: loaded.name,
            isIndex: loaded.isIndex,
            paramsUsed: expansions.map((e) => ({
              key: e.key,
              label: e.label,
              value: params[e.key],
            })),
            params,
            runFrom: winBars.dates[0] ?? "",
            runTo: winBars.dates[winBars.dates.length - 1] ?? "",
            sessions,
            stats,
            costs,
            rewardScore,
            metric:
              sortBy === "reward"
                ? rewardScore
                : gridMetricValue(stats, sortBy),
          });
        }
      };

      // Portfolio strategies: the symbols form one basket and every
      // combination runs once over the whole basket.
      const basketRows: RawRow[] = [];
      const basketSkipped: GridSearchOut["skipped"] = [];
      if (isMulti) {
        try {
          const basket = await loadBasket(
            ctx,
            symbols,
            args.from,
            args.to,
            config.useAdjusted ? "full" : "none",
          );
          if (basket.axis.length < 20) {
            basketSkipped.push({
              symbol: "basket",
              name: "組合",
              message: `區間內僅 ${basket.axis.length} 個交易日，不足以計算績效（至少需要 20 個）。`,
            });
          } else {
            const opts = {
              initCash,
              lotSize: 1000,
              feeRate,
              realMode: realModeOf(config),
            };
            gridBasketCtx = { basket, opts };
            const basketName =
              strategy === "rotation"
                ? `ETF 輪動組合（${symbols.join("、")}）`
                : `再平衡組合（${config.weights.map((w) => `${w.symbol} ${w.weightPct}%`).join("、")}）`;
            const basketRewardRecords = new Map<string, DividendRecord[]>();
            for (const s of symbols) {
              const cov = await loadDividendRecords(ctx, s);
              if (cov.records.length > 0) {
                basketRewardRecords.set(s, cov.records);
              }
            }
            const rewardWeights = rewardWeightsFromArgs(args);
            for (const params of combos) {
              const { stats, sim } = runMultiWindow({
                basket,
                axisDates: basket.axis,
                strategy,
                params,
                config,
                opts,
              });
              const reward = rewardForRun({
                stats,
                equity: sim.equity,
                initCash,
                realMode: config.realMode,
                costs: sim.costs,
                fills: rewardFillsFromMulti(sim),
                recordsBySymbol: basketRewardRecords,
                from: basket.axis[0] ?? "",
                to: basket.axis[basket.axis.length - 1] ?? "",
                weights: rewardWeights,
              });
              const rewardScore =
                reward == null
                  ? null
                  : Math.round(reward.score * 10000) / 100;
              basketRows.push({
                symbol: "basket",
                name: basketName,
                isIndex: false,
                paramsUsed: expansions.map((e) => ({
                  key: e.key,
                  label: e.label,
                  value: params[e.key],
                })),
                params,
                runFrom: basket.axis[0] ?? "",
                runTo: basket.axis[basket.axis.length - 1] ?? "",
                sessions: basket.axis.length,
                stats,
                costs: sim.costs,
                rewardScore,
                metric:
                  sortBy === "reward"
                    ? rewardScore
                    : gridMetricValue(stats, sortBy),
              });
            }
          }
        } catch {
          basketSkipped.push({
            symbol: "basket",
            name: "組合",
            message: "歷史資料暫時無法取得，本次略過。",
          });
        }
      }

      let poolCursor = 0;
      const poolWorkers = isMulti
        ? []
        : Array.from({ length: Math.min(4, symbols.length) }, async () => {
            while (true) {
              const idx = poolCursor;
              poolCursor += 1;
              if (idx >= symbols.length) return;
              await runSymbol(idx);
            }
          });
      await Promise.all(poolWorkers);

      const rawRows: RawRow[] = [...basketRows];
      const skipped: GridSearchOut["skipped"] = [...basketSkipped];
      for (const part of parts) {
        if (!part) continue;
        rawRows.push(...part.rows);
        if (part.skipped) skipped.push(part.skipped);
      }

      if (rawRows.length === 0) {
        return {
          ...fail(
            "所有標的都無法取得足夠資料，本次沒有跑出任何組合。",
            totalCombos,
          ),
          skipped,
        };
      }

      // Rank by the chosen metric, best first; missing metrics last.
      rawRows.sort((a, b) => {
        if (a.metric == null && b.metric == null) return 0;
        if (a.metric == null) return 1;
        if (b.metric == null) return -1;
        return b.metric - a.metric;
      });

      // Layer 4: record ONLY the best combination's orders — the
      // winning row is re-run once through the same engine path so
      // its executions land in the order book (every other
      // combination stays unrecorded, keeping the book bounded).
      const bestRow = rawRows[0];
      if (bestRow) {
        try {
          if (isMulti && gridBasketCtx) {
            const { sim } = runMultiWindow({
              basket: gridBasketCtx.basket,
              axisDates: gridBasketCtx.basket.axis,
              strategy,
              params: bestRow.params,
              config,
              opts: gridBasketCtx.opts,
            });
            await recordStrategyRun(ctx, {
              strategy,
              source: "grid",
              runSymbol: "basket",
              runFrom: bestRow.runFrom,
              runTo: bestRow.runTo,
              paramsNote: bestRow.paramsUsed
                .map((p) => `${p.label} ${p.value}`)
                .join("、"),
              orders: config.realMode
                ? ordersFromRealOrders(sim.orders, "basket")
                : ordersFromLegs(sim.legs, feeRate),
            });
          } else if (!isMulti) {
            const sctx = gridSymbolCtx.get(bestRow.symbol);
            if (sctx) {
              const { sim } = runWindowBacktest({
                factory: indicatorFactory,
                seriesKey: sctx.seriesKey,
                uptoBars: sctx.uptoBars,
                winBars: sctx.winBars,
                runStart: sctx.runStart,
                strategy,
                params: bestRow.params,
                opts: {
                  initCash,
                  lotSize: bestRow.isIndex ? 0 : 1000,
                  feeRate,
                  allowOddLot: config.allowOddLot,
                  tickKind: tickKindOf(bestRow.symbol),
                  realMode: realModeOf(config),
                },
                config: {
                  stopEnabled: config.stopEnabled,
                  dcaFreq: config.dcaFreq,
                },
                dividends: sctx.dividends,
              });
              await recordStrategyRun(ctx, {
                strategy,
                source: "grid",
                runSymbol: bestRow.symbol,
                runFrom: bestRow.runFrom,
                runTo: bestRow.runTo,
                paramsNote: bestRow.paramsUsed
                  .map((p) => `${p.label} ${p.value}`)
                  .join("、"),
                orders: config.realMode
                  ? ordersFromRealOrders(sim.orders, bestRow.symbol)
                  : ordersFromTrades({
                      trades: sim.trades,
                      blocked: sim.blocked,
                      feeRate,
                      dates: sctx.winBars.dates,
                      defaultSymbol: bestRow.symbol,
                      scheduled:
                        strategy === "buyhold" ||
                        strategy === "dca" ||
                        strategy === "dividend",
                    }),
              });
            }
          }
        } catch {
          // The grid response itself is already computed; the
          // order-book recording must never change it.
        }
      }

      // Heatmap: one target (single symbol, or one basket) + exactly
      // two swept parameters.
      let heatmap: GridSearchOut["heatmap"] = null;
      const swept = expansions.filter((e) => e.swept);
      const yExp = swept[0];
      const xExp = swept[1];
      if ((isMulti || symbols.length === 1) && swept.length === 2 && yExp && xExp) {
        const cellOf = (row: RawRow): number | null => {
          if (sortBy === "reward") return row.rewardScore;
          const out = statsToOut(row.stats);
          const v =
            sortBy === "totalReturn"
              ? out.totalReturnPct
              : sortBy === "sharpe"
                ? out.sharpe
                : sortBy === "profitFactor"
                  ? out.profitFactor
                  : out.maxDrawdownPct;
          return v != null && Number.isFinite(v) ? v : null;
        };
        const cells = yExp.values.map((yv) =>
          xExp.values.map((xv) => {
            const row = rawRows.find((r) => {
              const pv = new Map(r.paramsUsed.map((p) => [p.key, p.value]));
              return pv.get(yExp.key) === yv && pv.get(xExp.key) === xv;
            });
            return row ? cellOf(row) : null;
          }),
        );
        heatmap = {
          xKey: xExp.key,
          xLabel: xExp.label,
          yKey: yExp.key,
          yLabel: yExp.label,
          xValues: xExp.values,
          yValues: yExp.values,
          cells,
        };
      }

      return {
        ok: true,
        message: "",
        strategy,
        strategyLabel: STRATEGY_LABELS[strategy],
        sortBy,
        sortLabel: GRID_SORT_LABELS[sortBy],
        limit: GRID_LIMIT,
        totalCombos,
        combosRun: rawRows.length,
        elapsedMs: Date.now() - startedAt,
        rows: rawRows.map((r) => ({
          symbol: r.symbol,
          name: r.name,
          isIndex: r.isIndex,
          params: r.paramsUsed,
          runFrom: r.runFrom,
          runTo: r.runTo,
          sessions: r.sessions,
          stats: statsToOut(r.stats),
          costs: costsToOut(r.costs),
          rewardScore: r.rewardScore,
        })),
        heatmap,
        skipped,
      };
    },
  }),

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

  getBacktestArchive: defineAction({
    description:
      "Returns the backtest archive (strategy_backtest_archives) behind the 回測比較 page: one row per explicitly-run template backtest （單一回測 one template at a time — e.g. 近 10 年 / 近 20 年 runs — and each 策略比較 row), newest first, with template, period label (rangeKey), requested and actual run dates, sessions, parameter/configuration notes, and headline metrics (annualized and total return, benchmark annualized/total return, max drawdown, Sharpe/Sortino/Calmar, win rate, trade count, profit factor, reward score, end value). Also returns basketCoverage: the default ETF 輪動 / 再平衡 baskets' member data spans from the backfilled daily-bar store (rotation members back to 2023-01-01; rebalance members 0050 from 2017-01 and 00679B from its 2017-01-17 listing), the limiting member, and the longest period each basket can genuinely complete — the matrix labels it and disables one-tap runs whose period starts before the limiting member's data (再平衡 近 10 / 20 年 stay 資料不足). Optional filters: strategy template, rangeKey period, symbol. Paper research records only.",
    request: z.object({
      strategy: z.string().min(1).max(20).optional(),
      rangeKey: backtestRangeKeyArg,
      symbol: z.string().min(1).max(10).optional(),
      limit: z.number().int().min(1).max(1000).optional(),
    }),
    response: backtestArchiveResponse,
    async handler(
      ctx,
      args,
    ): Promise<z.infer<typeof backtestArchiveResponse>> {
      const db = ctx.db<typeof schema>();
      const totalRows = await db
        .select({ id: schema.strategyBacktestArchives.id })
        .from(schema.strategyBacktestArchives);
      const conds: SQL[] = [];
      if (args.strategy) {
        conds.push(eq(schema.strategyBacktestArchives.strategy, args.strategy));
      }
      if (args.rangeKey) {
        conds.push(eq(schema.strategyBacktestArchives.rangeKey, args.rangeKey));
      }
      if (args.symbol) {
        conds.push(eq(schema.strategyBacktestArchives.symbol, args.symbol));
      }
      const where = conds.length > 0 ? and(...conds) : undefined;
      const rows = await db
        .select()
        .from(schema.strategyBacktestArchives)
        .where(where)
        .orderBy(desc(schema.strategyBacktestArchives.id))
        .limit(args.limit ?? 500);
      return {
        total: totalRows.length,
        rows: rows.map((r) => ({
          id: r.id,
          strategy: r.strategy,
          strategyLabel:
            STRATEGY_LABELS[r.strategy as StrategyId] ?? r.strategyLabel,
          symbol: r.symbol,
          symbolName: r.symbolName,
          source: r.source,
          sourceLabel: r.source === "compare" ? "策略比較" : "單一回測",
          rangeKey: r.rangeKey,
          rangeLabel:
            BACKTEST_RANGE_LABELS[r.rangeKey as BacktestRangeKey] ??
            r.rangeLabel,
          requestedFrom: r.requestedFrom,
          requestedTo: r.requestedTo,
          runFrom: r.runFrom,
          runTo: r.runTo,
          sessions: r.sessions,
          periodDays: r.periodDays,
          paramsNote: r.paramsNote,
          configNote: r.configNote,
          initCash: r.initCash,
          startValue: r.startValue,
          endValue: r.endValue,
          totalReturnPct: r.totalReturnPct,
          annualReturnPct: r.annualReturnPct,
          benchmarkTotalReturnPct: r.benchmarkTotalReturnPct,
          benchmarkAnnualReturnPct: r.benchmarkAnnualReturnPct,
          maxDrawdownPct: r.maxDrawdownPct,
          maxDrawdownDays: r.maxDrawdownDays,
          sharpe: r.sharpe,
          sortino: r.sortino,
          calmar: r.calmar,
          winRatePct: r.winRatePct,
          tradeCount: r.tradeCount,
          profitFactor: r.profitFactor,
          bestTradePct: r.bestTradePct,
          worstTradePct: r.worstTradePct,
          rewardScore: r.rewardScore,
          createdAt: r.createdAt.toISOString(),
        })),
        basketCoverage: await loadBasketCoverage(ctx),
      };
    },
  }),

  deleteBacktestArchive: defineAction({
    description:
      "Deletes backtest archive rows by id (the 回測比較 page's per-row / selected-rows delete). Only removes archive records; backtest orders, positions and every other track are untouched. Returns how many rows were deleted.",
    request: z.object({
      ids: z.array(z.number().int().positive()).min(1).max(100),
    }),
    response: deleteBacktestArchiveResponse,
    async handler(
      ctx,
      args,
    ): Promise<z.infer<typeof deleteBacktestArchiveResponse>> {
      const db = ctx.db<typeof schema>();
      const existing = await db
        .select({ id: schema.strategyBacktestArchives.id })
        .from(schema.strategyBacktestArchives)
        .where(inArray(schema.strategyBacktestArchives.id, args.ids));
      if (existing.length === 0) {
        return { ok: false, deleted: 0, message: "找不到要刪除的存檔紀錄。" };
      }
      await db
        .delete(schema.strategyBacktestArchives)
        .where(inArray(schema.strategyBacktestArchives.id, args.ids));
      ctx.invalidateQueries();
      return {
        ok: true,
        deleted: existing.length,
        message: `已刪除 ${existing.length} 筆回測存檔。`,
      };
    },
  }),

  getStrategyOrders: defineAction({
    description:
      "Returns the layer-4 strategy order book (strategy_orders): executions recorded by the four strategy research tools — single backtests and strategy comparisons record all orders, grid search records only the best combination's, walk-forward only the most-stable combination's re-run over the full range. The book keeps the newest 1,000 orders (older ones are deleted on write; the response reports the retention limit and both the book total and the filtered match count). Optional filters: strategy template, symbol, status (filled/partial/unfilled/pending) and an order-date range. Newest first. Paper-simulation records only — separate from the mantra paper ledger and from any real holdings.",
    request: z.object({
      strategy: z.string().min(1).max(20).optional(),
      symbol: z.string().min(1).max(10).optional(),
      status: z
        .enum(["filled", "partial", "unfilled", "pending"])
        .optional(),
      from: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
      to: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
      limit: z.number().int().min(1).max(500).optional(),
    }),
    response: strategyOrdersResponse,
    async handler(ctx, args): Promise<z.infer<typeof strategyOrdersResponse>> {
      const db = ctx.db<typeof schema>();
      const totalRows = await db
        .select({ id: schema.strategyOrders.id })
        .from(schema.strategyOrders);
      const conds: SQL[] = [];
      if (args.strategy) {
        conds.push(eq(schema.strategyOrders.strategy, args.strategy));
      }
      if (args.symbol) {
        conds.push(eq(schema.strategyOrders.symbol, args.symbol));
      }
      if (args.status) {
        conds.push(eq(schema.strategyOrders.status, args.status));
      }
      if (args.from) {
        conds.push(gte(schema.strategyOrders.orderDate, args.from));
      }
      if (args.to) {
        conds.push(lte(schema.strategyOrders.orderDate, args.to));
      }
      const where = conds.length > 0 ? and(...conds) : undefined;
      const matchedRows = await db
        .select({ id: schema.strategyOrders.id })
        .from(schema.strategyOrders)
        .where(where);
      const rows = await db
        .select()
        .from(schema.strategyOrders)
        .where(where)
        .orderBy(desc(schema.strategyOrders.id))
        .limit(args.limit ?? 200);
      return {
        total: totalRows.length,
        matched: matchedRows.length,
        retentionLimit: STRATEGY_ORDER_RETENTION,
        orders: rows.map((r) => ({
          id: r.id,
          strategy: r.strategy,
          // Canonical label wins over the stored one, so rows
          // recorded under an older template name read uniformly.
          strategyLabel:
            STRATEGY_LABELS[r.strategy as StrategyId] ?? r.strategyLabel,
          symbol: r.symbol,
          symbolName: r.symbolName,
          side: r.side,
          status: r.status,
          reason: r.reason,
          orderedShares: r.orderedShares,
          filledShares: r.filledShares,
          orderDate: r.orderDate,
          fillDate: r.fillDate,
          price: r.price,
          amount: r.amount,
          commission: r.commission,
          tax: r.tax,
          slippageCost: r.slippageCost,
          source: r.source,
          sourceLabel:
            ORDER_SOURCE_LABELS[r.source as OrderSource] ?? r.source,
          note: r.note,
          createdAt: r.createdAt.toISOString(),
        })),
      };
    },
  }),

  getStrategyPositions: defineAction({
    description:
      "Returns layer-4 paper positions: for every strategy template that has recorded a run (strategy_latest_runs header: source tool, target, range, parameter note, order count, update time), the holdings its latest recorded run ended with (strategy_positions: symbol, shares, average cost including buy fees — the backtest's own cost basis). Latest price, market value and unrealized P/L are computed at read time from the newest cached TWSE MIS quotes (quote_snapshots, t00 included); a symbol without a cached quote reports null price fields (shown as 待更新 on the page), never an invented price. These are paper-simulation positions only — never mixed with the user's real brokerage holdings or the mantra simulation ledger.",
    request: z.object({}),
    response: strategyPositionsResponse,
    async handler(
      ctx,
    ): Promise<z.infer<typeof strategyPositionsResponse>> {
      const db = ctx.db<typeof schema>();
      const runRows = await db
        .select()
        .from(schema.strategyLatestRuns)
        .orderBy(desc(schema.strategyLatestRuns.updatedAt));
      const posRows = await db
        .select()
        .from(schema.strategyPositions)
        .orderBy(
          asc(schema.strategyPositions.strategy),
          asc(schema.strategyPositions.symbol),
        );
      const quotes = await latestQuoteBySymbol(ctx);
      const r2 = (v: number): number => Math.round(v * 100) / 100;
      return {
        runs: runRows.map((r) => ({
          strategy: r.strategy,
          strategyLabel:
            STRATEGY_LABELS[r.strategy as StrategyId] ?? r.strategyLabel,
          source: r.source,
          sourceLabel:
            ORDER_SOURCE_LABELS[r.source as OrderSource] ?? r.source,
          runSymbol: r.runSymbol,
          runFrom: r.runFrom,
          runTo: r.runTo,
          paramsNote: r.paramsNote,
          orderCount: r.orderCount,
          updatedAt: r.updatedAt.toISOString(),
        })),
        positions: posRows.map((p) => {
          const q = quotes.get(p.symbol);
          const latest = q?.latest ?? null;
          const mv = latest != null ? r2(latest * p.shares) : null;
          const cost = p.shares * p.avgCost;
          const pnl = mv != null ? r2(mv - cost) : null;
          return {
            strategy: p.strategy,
            strategyLabel:
              STRATEGY_LABELS[p.strategy as StrategyId] ?? p.strategyLabel,
            symbol: p.symbol,
            symbolName: p.symbolName,
            shares: p.shares,
            avgCost: p.avgCost,
            latestPrice: latest,
            quoteDate: q?.tradeDate ?? null,
            marketValue: mv,
            unrealizedPnl: pnl,
            unrealizedPct:
              pnl != null && cost > 0
                ? Math.round((pnl / cost) * 10000) / 100
                : null,
            source: p.source,
            sourceLabel:
              ORDER_SOURCE_LABELS[p.source as OrderSource] ?? p.source,
          };
        }),
      };
    },
  }),

  getStrategySchedule: defineAction({
    description:
      "Returns the strategy engine's scheduled executions and their next run dates, computed from the trading calendar (the index_history table's actual TAIEX sessions): 定期定額 monthly purchases and ETF 輪動 monthly switches and 再平衡 monthly adjustments all execute at the first trading day of a month, and quarterly rebalancing at the first trading day of Jan/Apr/Jul/Oct. When the target month has no recorded sessions yet, the date is projected as that month's first weekday and flagged estimated (exchange holidays are not yet known for it). Read-only; the mantra simulation's 09:05/12:10/13:20 checkpoints are a separate track and are not part of this schedule.",
    request: z.object({}),
    response: strategyScheduleResponse,
    async handler(
      ctx,
    ): Promise<z.infer<typeof strategyScheduleResponse>> {
      const db = ctx.db<typeof schema>();
      const calRows = await db
        .select({ date: schema.indexHistory.date })
        .from(schema.indexHistory)
        .orderBy(asc(schema.indexHistory.date));
      const calendar = calRows.map((r) => r.date);
      const today = taipeiNowParts().today;
      const firstTradingDayOf = (
        ym: string,
      ): { date: string; estimated: boolean } => {
        const actual = calendar.find((d) => d.startsWith(ym));
        if (actual) return { date: actual, estimated: false };
        const [y = 2026, m = 1] = ym.split("-").map(Number);
        for (let day = 1; day <= 28; day++) {
          // Jan 1 is a fixed exchange holiday every year — never
          // project it as a trading day.
          if (m === 1 && day === 1) continue;
          const d = new Date(Date.UTC(y, m - 1, day));
          if (isSession(d.toISOString().slice(0,10))) {
            return {
              date: `${ym}-${String(day).padStart(2, "0")}`,
              estimated: true,
            };
          }
        }
        return { date: `${ym}-01`, estimated: true };
      };
      const nextMonthly = (): { date: string; estimated: boolean } => {
        const [ty = 2026, tm = 1] = today.split("-").map(Number);
        for (let k = 0; k < 14; k++) {
          const total = tm - 1 + k;
          const ym = `${ty + Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}`;
          const fd = firstTradingDayOf(ym);
          if (fd.date >= today) return fd;
        }
        return firstTradingDayOf(today.slice(0, 7));
      };
      const nextQuarterly = (): { date: string; estimated: boolean } => {
        const [ty = 2026, tm = 1] = today.split("-").map(Number);
        for (let k = 0; k < 14; k++) {
          const total = tm - 1 + k;
          const month = (total % 12) + 1;
          if (![1, 4, 7, 10].includes(month)) continue;
          const ym = `${ty + Math.floor(total / 12)}-${String(month).padStart(2, "0")}`;
          const fd = firstTradingDayOf(ym);
          if (fd.date >= today) return fd;
        }
        return firstTradingDayOf(today.slice(0, 7));
      };
      const monthly = nextMonthly();
      const quarterly = nextQuarterly();
      return {
        today,
        lastSession: calendar[calendar.length - 1] ?? null,
        schedules: [
          {
            key: "dca_monthly",
            label: "定期定額（每月）",
            rule: "每月第一個交易日開盤，以固定金額買進（定期定額策略的排程買進）",
            nextDate: monthly.date,
            estimated: monthly.estimated,
          },
          {
            key: "rotation_monthly",
            label: "ETF 輪動（每月）",
            rule: "每月底評比成分 ETF 過去回看期間報酬，次一交易日（次月第一個交易日）開盤換股",
            nextDate: monthly.date,
            estimated: monthly.estimated,
          },
          {
            key: "rebalance_monthly",
            label: "再平衡（每月）",
            rule: "每月第一個交易日開盤，把各標的調回目標權重",
            nextDate: monthly.date,
            estimated: monthly.estimated,
          },
          {
            key: "rebalance_quarterly",
            label: "再平衡（每季）",
            rule: "每季第一個交易日（1／4／7／10 月）開盤，把各標的調回目標權重",
            nextDate: quarterly.date,
            estimated: quarterly.estimated,
          },
        ],
      };
    },
  }),
} satisfies ActionsModule;
