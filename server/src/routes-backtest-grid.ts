import {
  defineAction,
  z,
  type ActionsModule,
} from "./runtime";
import {
  GRID_LIMIT,
  GRID_SORT_LABELS,
  MULTI_STRATEGIES,
  configFromArgs,
  costsToOut,
  expandGridParam,
  gridMetricValue,
  gridParamsArg,
  gridSearchResponse,
  gridSortBySchema,
  loadBasket,
  ordersFromLegs,
  ordersFromRealOrders,
  ordersFromTrades,
  paramLabelsFor,
  prewarmOtcGridBars,
  realModeOf,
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
  strategyConfigArg,
  strategyEnum,
  type BasketLoad,
  type GridSearchOut,
  type GridSortBy,
} from "./backtest-model";
import {
  DEFAULT_STRATEGY_PARAMS,
  barsFromRows,
  type Bars,
  type CostSummary,
  type DividendRecord,
  type PerfStats,
  type RealModeOptions,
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

export const routesBacktestGrid = {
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
} satisfies ActionsModule;
