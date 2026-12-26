import {
  defineAction,
  z,
  type ActionsModule,
} from "./runtime";
import {
  BASKET_HISTORY_NOTE,
  MULTI_STRATEGIES,
  SIGNAL_STRATEGIES,
  backtestConfigNote,
  backtestRangeKeyArg,
  configFromArgs,
  corpActionOut,
  costsToOut,
  ddTopEvents,
  flatParamsArg,
  loadBasket,
  orderToOut,
  ordersFromLegs,
  ordersFromRealOrders,
  ordersFromTrades,
  paramLabelsFor,
  paramsFromFlatArgs,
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
  runMultiWindow,
  statsToOut,
  strategyBacktestResponse,
  strategyConfigArg,
  strategyEnum,
  type BacktestRangeKey,
  type BasketLoad,
  type StrategyBacktestOut,
  weightsMapOf,
} from "./backtest-model";
import {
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
  type DividendRecord,
  type SimOptions,
  type SimResult,
  type SimTrade,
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
  getCorporateActions,
  loadDividendRecords,
  tickKindOf,
  type StrategyBarsResult,
} from "./shared-backtest-model";
import { indicatorFactory } from "./shared-prediction-engine";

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
  failedCount = 0,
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
  if (failedCount > 0) {
    note =
      entries.length === 0
        ? `${failedCount} 檔除息紀錄查詢失敗，覆蓋資訊無法揭露；本次回測價格的除息還原範圍不明。`
        : note + `${failedCount} 檔除息紀錄查詢失敗，覆蓋資訊可能不完整。`;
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

// 揭露載入失敗不擋回測結果：逐檔容錯、失敗檔數寫進揭露 note，
// 不因一檔查詢失敗就整份揭露消失。指數成分（t00/o00）沒有除息
// 紀錄，排除在揭露之外；全部是指數時回 null（不揭露）。
async function loadDividendCoverageDisclosure(
  ctx: Parameters<typeof loadDividendRecords>[0],
  symbols: string[],
  winFrom: string,
  winTo: string,
): Promise<StrategyBacktestOut["dividendCoverage"]> {
  const covered = symbols.filter((s) => s !== "t00" && s !== "o00");
  if (covered.length === 0) return null;
  const entries: DividendCoverageEntry[] = [];
  let failedCount = 0;
  for (const symbol of covered) {
    try {
      entries.push({ symbol, coverage: await loadDividendRecords(ctx, symbol) });
    } catch {
      failedCount += 1;
    }
  }
  return dividendCoverageDisclosure(entries, winFrom, winTo, failedCount);
}

export const routesBacktestStrategy = {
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
        let basketRecordFailures = 0;
        for (const s of basketSymbols) {
          try {
            const cov = await loadDividendRecords(ctx, s);
            // Reuse these loaded records for the coverage
            // disclosure below instead of querying a second time;
            // index members (t00/o00) have no ex-dividend records
            // and stay out of the disclosure.
            if (s !== "t00" && s !== "o00") {
              basketCoverages.push({ symbol: s, coverage: cov });
            }
            if (cov.records.length > 0) basketRecords.set(s, cov.records);
          } catch {
            // Records feed the reward layer and the coverage
            // disclosure only; a failed lookup degrades those, it
            // must not fail the backtest itself.
            basketRecordFailures += 1;
          }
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
          dividendCoverage:
            config.useAdjusted &&
            basketSymbols.some((s) => s !== "t00" && s !== "o00")
              ? dividendCoverageDisclosure(
                  basketCoverages,
                  axis[0] ?? "",
                  axis[axis.length - 1] ?? "",
                  basketRecordFailures,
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
} satisfies ActionsModule;
