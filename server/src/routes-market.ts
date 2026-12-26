import {
  defineAction,
  type ActionsModule,
  z,
} from "./runtime";
import {
  ledgerResponse,
  loadLedger,
  loadMarketPredictions,
  predictionOut,
  type Ledger,
} from "./market-runtime";
import {
  answerAskQuestion,
  askQuestionResponse,
  consensusResponse,
  loadConsensus,
  type AskOut,
  type ConsensusOut,
} from "./portfolio-insights";
import {
  QUOTE_SOURCE_LABEL,
  dlGet,
  dlParse,
  doRefreshMarket,
  judgeQuoteFreshness,
  latestQuoteBySymbol,
  loadMarket,
  loadQuoteHealth,
  makeQuoteHealth,
  marketOut,
  quoteOut,
  round2,
  taipeiClockOf,
  taipeiNowParts,
} from "./shared-market-runtime";
import {
  dataStatusResponse,
  diagnoseQuoteResponse,
  refreshMarketResponse,
  refreshQuoteResponse,
  sharedMarketResponse,
} from "./focus-market";
import { computePredictionPreview } from "./market-prediction-preview";
import { computeUsMarket } from "./market-us-market";
import { doRefreshQuote } from "./market-quote-refresh";
import {
  loadSharedMarketSnapshot,
  type SharedFuturesLeg,
  type SharedMarketSnapshot,
} from "./market-market-snapshot";
import { usWeeklyData } from "./market-weekly-outlook";
import {
  refreshBatchResponse,
  warmMarketResponse,
} from "./shared-focus-market";
import {
  doRefreshDataBatch,
  doWarmMarketData,
} from "./backtest-model";
import * as schema from "./schema";
import {
  desc,
} from "drizzle-orm";
import {
  intlCache,
  loadIntlSnapshot,
  type UsMarketOut,
  usMarketResponse,
} from "./shared-international";
import {
  loadMethodParams,
  predictionPreviewResponse,
  type PredictionPreview,
} from "./shared-model-params";
import {
  computePreOpenEstimate,
  fetchUsWatchStocks,
  preOpenEstimateResponse,
  type PreOpenEstimateOut,
  usWatchlistResponse,
} from "./international";
import {
  usWeeklyResponse,
} from "./shared-prediction-engine";
import {
  DEFAULT_US_FACTOR_WEIGHTS,
  computeUsBoards,
  computeUsFactorScreener,
  computeUsSectors,
  type UsBoardsOut,
  type UsFactorScreenerOut,
  type UsSectorsOut,
  usBoardsResponse,
  usFactorScreenerResponse,
  usFactorWeightsIn,
  usSectorsResponse,
} from "./market-boards";

export const routesMarket = {
  getLedger: defineAction({
    description:
      "Returns the full state of 我的台股 Live: the mantra paper portfolio (cash, positions with live marks, trade history, realized/unrealized P/L), the daily records (TAIEX OHLC + change, matched mantra scenario, closing verdict, that day's actual trades), per-mantra outcome stats, the latest cached quotes for the 21 tradable stocks and the TAIEX index, the latest whole-market snapshot (sector indices + listed/OTC top movers), and the independent prediction track's rows (empty until the prediction model's rules land).",
    request: z.object({}),
    response: ledgerResponse,
    async handler(ctx): Promise<Ledger> {
      return loadLedger(ctx);
    },
  }),

  getConsensusAnalysis: defineAction({
    description:
      "Returns the 八法共識 analysis for the 成績 page, aggregated live from stored locks only (no backtest rerun): a data inventory of all eight methods (source table, first/last lock date, lock rows, graded final days, included or excluded with reason — 方法2 口訣 is intraday scenario text with no single pre-open locked direction and 方法6 is weekly, so the daily consensus votes with 方法1/3/4/5/7/8 final locks); the latest lock day's per-method directions and consensus share labelled 初估 21:30 or 定案 07:30; consensus-strength statistics over graded final days grouped by voter count and strength （全體一致/少一票/六成以上/分歧） with samples, right/wrong/unclear, three-way hit rate and mean actual change (groups under 20 samples flagged 樣本不足）; a per-day timeline (latest 30 lock days) with each method's direction, consensus share, actual change and outcome; per-regime （多頭/空頭/盤整 by prior-session close vs its 20-session mean, ±1% bias) hit rates per method; and 方法6's latest weekly call on its own. Scoring reuses the shared ±0.3% flat band. Read-only; no trading advice.",
    request: z.object({}),
    response: consensusResponse,
    async handler(ctx): Promise<ConsensusOut> {
      return loadConsensus(ctx);
    },
  }),


  askQuestion: defineAction({
    description:
      "Answers one natural-language question from the Today page's 問一問 card in Traditional Chinese: the backend classifies it （持股／個股／大盤／股息／共識／行事曆， or unsupported), gathers facts only through the same loaders behind the existing actions （持股總覽口徑 with the synced-checkpoint positions （帳號一／帳號二） plus manual trades and loadHoldingsValueHistory, loadDividendReceipts, loadFocusDetail/loadFocusTwseExtras/loadFocusFundamentals, buildTwSignalLights, loadConsensus, loadIndexChart, loadCalendar), then rewrites those facts in plain language with ctx.inference — the same model call the AI 日報 uses. Every number in the answer must already appear in the gathered facts (checked server-side; on mismatch or AI failure the deterministic fact draft is returned), each answer carries its data date and sources (shown once, in the answer footer) plus the fact lines for reconciliation; the general 八法共識 answer additionally returns a structured consensus block (conclusion, vote count/share, per-method directions with probabilities, 方法6 weekly rows, history/graded notes) rendered conclusion-first instead of as prose, missing data is answered as 查不到， and it never gives personalised buy/sell advice, buy points, or individual-stock price predictions — only the eight methods' already-locked directions. Optional history (the session's earlier Q&A) lets follow-ups like 那帳號二呢 resolve. Read-only.",
    request: z.object({
      question: z.string().trim().min(1).max(500),
      history: z
        .array(
          z.object({
            question: z.string().trim().min(1).max(500),
            answer: z.string().max(2500),
          }),
        )
        .max(6)
        .default([]),
    }),
    response: askQuestionResponse,
    async handler(ctx, args): Promise<AskOut> {
      return answerAskQuestion(ctx, args.question, args.history);
    },
  }),

  getHoldingQuotes: defineAction({
    description: "Reads cached stock and index quotes for the holdings page.",
    request: z.object({}),
    response: z.object({ quotes: z.array(quoteOut), indexQuote: quoteOut.nullable() }),
    async handler(ctx) {
      const quotes = await latestQuoteBySymbol(ctx);
      const indexQuote = quotes.get("t00") ?? null;
      quotes.delete("t00");
      quotes.delete("o00");
      return { quotes: [...quotes.values()], indexQuote };
    },
  }),

  getTodayMarket: defineAction({
    description: "Reads the cached Taiwan indices and market snapshot for the Today page.",
    request: z.object({}),
    response: z.object({
      indexQuote: quoteOut.nullable(),
      otcIndexQuote: quoteOut.nullable(),
      market: marketOut.nullable(),
      predictions: z.array(predictionOut),
    }),
    async handler(ctx) {
      const quotes = await latestQuoteBySymbol(ctx);
      return {
        indexQuote: quotes.get("t00") ?? null,
        otcIndexQuote: quotes.get("o00") ?? null,
        market: await loadMarket(ctx),
        predictions: await loadMarketPredictions(ctx),
      };
    },
  }),

  refreshQuote: defineAction({
    description:
      "Refreshes watchlist + TAIEX/OTC index quotes with a fixed source order — TWSE MIS first (small sequential batches of 6 channels, retry with backoff on fast failures like 502/ECONNRESET, a timed-out batch stays partial instead of killing the refresh), Yahoo Finance second when MIS fails or its anchor quote (fresher of t00/0050) is stale for the current session. Freshness is judged session-aware: intraday (weekday 09:00–13:35) a quote dated before today or lagging the Taipei clock by more than 5 minutes is stale; pre-open/weekend previous closes and today's post-close close are not stale, and a post-close previous close served by a responding source reads as a suspected exchange holiday. Rows older than the stored row never overwrite it, except a same-session MIS official row replacing a Yahoo row stamped up to 15 minutes later. 昨收基準校驗：same-session adoption prefers MIS over Yahoo unless Yahoo is >15 minutes newer (frozen MIS batch), and index prevClose (t00/o00, no ex-div adjustment) is cross-checked against the prior session's close — locally stored final close, adjudicated by the official TWSE FMTQIK prior close for TAIEX; a mismatched baseline (e.g. Yahoo ^TWII previousClose stuck at an older session, 2026-12-23: 38,437.40 vs official 38,667.49) is corrected before writing and named in the message, and local reuse refuses a stored row whose baseline fails the check so page-open refresh self-heals it. Every attempt records last success source/time, consecutive failures + reason and the stale verdict in quote_refresh_state, returned as quoteHealth; ok:false means the adopted quote is stale or missing (the message names the source, trade date/time and reason) and no judgment or simulated trade may use it. Local reuse: when the stored quotes already hold the latest completed session's final close and judge fresh, they are returned without refetching unless force is set — the manual 更新行情 button passes force, automatic page-open refreshes do not.",
    request: z.object({ force: z.boolean().optional() }),
    response: refreshQuoteResponse,
    async handler(ctx, args): Promise<z.infer<typeof refreshQuoteResponse>> {
      const result = await doRefreshQuote(ctx, { force: args.force });
      // Invalidate even on failure: the health verdict / stale
      // label changed and the page must show it, while the prices
      // themselves stay the last stored rows.
      ctx.invalidateQueries();
      return result;
    },
  }),

  diagnoseQuoteRefresh: defineAction({
    description:
      "Read-only diagnostic for the quote freshness gate; never writes quote rows or refresh state and never trades. mode=replay judges a supplied quote (tradeDate/tradeTime/source) at a supplied Taipei moment (atTaipei, e.g. 2026-12-22T09:05) and reports source, trade date/time, stale verdict + reason, session state, and whether judgment/simulated trading would be allowed — for replaying recorded stale-quote incidents. mode=simulate runs the real refresh pipeline dry (no writes) with optional simulated outages: simulateTwseFailure forces the Yahoo Finance fallback leg, simulateYahooFailure additionally forces the fallback to fail, so both the fallback adoption and the both-sources-down missing-data verdict can be verified without touching stored data.",
    request: z.object({
      mode: z.enum(["replay", "simulate"]),
      atTaipei: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/)
        .optional(),
      tradeDate: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
      tradeTime: z
        .string()
        .regex(/^\d{1,2}:\d{2}(:\d{2})?$/)
        .optional(),
      source: z.enum(["twse_mis", "yahoo"]).optional(),
      simulateTwseFailure: z.boolean().optional(),
      simulateYahooFailure: z.boolean().optional(),
    }),
    response: diagnoseQuoteResponse,
    async handler(
      ctx,
      args,
    ): Promise<z.infer<typeof diagnoseQuoteResponse>> {
      if (args.mode === "replay") {
        const atMs = args.atTaipei
          ? Date.parse(
              `${args.atTaipei}${args.atTaipei.length === 16 ? ":00" : ""}+08:00`,
            )
          : Date.now();
        const clock = taipeiClockOf(atMs);
        const source = args.source ?? "twse_mis";
        const quote =
          args.tradeDate != null
            ? {
                tradeDate: args.tradeDate,
                tradeTime: args.tradeTime ?? "13:30:00",
              }
            : null;
        const freshness = judgeQuoteFreshness(quote, clock);
        const wouldAllow =
          !freshness.stale &&
          quote != null &&
          quote.tradeDate === clock.today &&
          (freshness.sessionState === "intraday" ||
            freshness.sessionState === "post_close");
        const health = makeQuoteHealth({
          anchor: quote
            ? {
                source,
                tradeDate: quote.tradeDate,
                tradeTime: quote.tradeTime,
                fetchedAt: new Date(atMs).toISOString(),
              }
            : null,
          freshness,
          consecutiveFailures: freshness.stale ? 1 : 0,
          lastFailureReason: freshness.reason,
          lastAttemptAt: new Date(atMs).toISOString(),
          lastSuccessAt: freshness.stale
            ? null
            : new Date(atMs).toISOString(),
          lastSuccessSource: freshness.stale ? null : source,
        });
        return {
          ok: !freshness.stale,
          message: `回放 ${args.atTaipei ?? "現在"}（台北）：報價 ${quote ? `${quote.tradeDate} ${quote.tradeTime}` : "無"}（${QUOTE_SOURCE_LABEL[source]}），${freshness.sessionLabel}，${freshness.stale ? `過期：${freshness.reason}` : "未過期"}；${wouldAllow ? "可判讀／模擬交易" : "不產生訊號判讀、不執行模擬交易"}。`,
          mode: "replay" as const,
          source,
          sourceLabel: QUOTE_SOURCE_LABEL[source],
          tradeDate: quote?.tradeDate ?? null,
          tradeTime: quote?.tradeTime ?? null,
          stale: freshness.stale,
          staleReason: freshness.reason,
          sessionState: freshness.sessionState,
          sessionLabel: freshness.sessionLabel,
          wouldAllowJudgmentOrTrade: wouldAllow,
          quoteHealth: health,
        };
      }
      const result = await doRefreshQuote(ctx, {
        force: true,
        dryRun: true,
        simulateTwseFailure: args.simulateTwseFailure,
        simulateYahooFailure: args.simulateYahooFailure,
      });
      const health = result.quoteHealth;
      const wouldAllow =
        !health.stale &&
        health.tradeDate === taipeiNowParts().today &&
        (health.sessionState === "intraday" ||
          health.sessionState === "post_close");
      return {
        ok: result.ok,
        message: result.message,
        mode: "simulate" as const,
        source: health.source,
        sourceLabel: health.sourceLabel,
        tradeDate: health.tradeDate,
        tradeTime: health.tradeTime,
        stale: health.stale,
        staleReason: health.staleReason,
        sessionState: health.sessionState,
        sessionLabel: health.sessionLabel,
        wouldAllowJudgmentOrTrade: wouldAllow,
        quoteHealth: health,
      };
    },
  }),

  refreshMarketData: defineAction({
    description:
      "Fetches whole-market data from public exchange sources — TWSE OpenAPI STOCK_DAY_ALL (all listed stocks) and MI_INDEX (all sector indices), plus TPEx OpenAPI daily quotes (all OTC stocks) — computes the listed/OTC top-10 gainers and losers and the sector strength table, caches the snapshot, and returns it. Figures are the latest completed session's official closes. Local reuse: the snapshot is a once-a-day closing dataset, so when the stored snapshot already is the latest completed session (or was fetched within the last 30 minutes) it is returned without refetching unless force is set — the manual 更新行情 button passes force, automatic page-open refreshes do not.",
    request: z.object({ force: z.boolean().optional() }),
    response: refreshMarketResponse,
    async handler(ctx, args): Promise<z.infer<typeof refreshMarketResponse>> {
      const result = await doRefreshMarket(ctx, { force: args.force });
      if (result.market) ctx.invalidateQueries();
      return result;
    },
  }),

  warmMarketData: defineAction({
    description:
      "Background warmup （背景預熱）: sequentially refreshes the durable snapshots (TWSE MIS quotes, the whole-market snapshot, the calendar) and then pre-computes the heavy read paths into their server caches — the 66-session full-market history and stock boards, institutional/margin data, the index prediction trial, the method 3/4 trials, sector rotation and the international indices — so pages opened afterwards read warm data instead of computing on open. Run by the weekday 14:10 artifact-action cron; each step is isolated and reported with its own ok/message/duration, and no prediction lock, grading or ledger logic runs here.",
    request: z.object({}),
    response: warmMarketResponse,
    async handler(ctx): Promise<z.infer<typeof warmMarketResponse>> {
      const result = await doWarmMarketData(ctx);
      ctx.invalidateQueries();
      return result;
    },
  }),

  refreshDataBatch: defineAction({
    description:
      "Runs one classified batch of the scheduled background refresh (user request 2026-12-11: downloaded data is stored in the database and refreshed in the background in batches). batch=quotes: TWSE MIS quotes for the watchlist + TAIEX (local reuse makes off-hours runs no-ops). batch=closing: the whole-market closing snapshot + the calendar (both skip when the stored copy already is the latest completed session), then the TAIEX + Taiwan-stock weekly-expectation snapshots pre-computed from the day's closes, and the 轉折通道 paper account's daily-close signal computation + adjustment at the session close toward the previous session's target multiple (rebalance legs carry a fixed 5 bps slippage vs the close, recorded separately from commission) plus locking that session's signal (direction, target multiple, rule version and five-k vote count, k=3 reference bounds/S, trigger prices) into sim_channel_signal_locks — same-day only from 2026-12-14 go-live, never backfilled; the 2026-12-21 lock written under k=3 before the five-k vote decision stays frozen, vote locks start 2026-12-22. batch=boards: the durable history store increment (only sessions not yet stored are downloaded; stored sessions are final and never refetched) plus the board snapshots （模型榜／法人榜／一年新高低／新手名單／板塊輪動）, the listed/OTC market tables, the listed+OTC ETF card snapshot (category tags, year return, weekly KD, trailing-12-month distribution yield), the 三大法人資金雷達 session store increment (T86 + TPEx 3insti constituent rows, missing sessions only), and a second-chance weekly-expectation snapshot step — every step serves/skips when its stored copy is already current, so post-close data that cannot change is never re-downloaded or overwritten. batch=intl: the international indices plus the US weekly-expectation snapshot. Run by the data-batch-* artifact-action crons; each step is isolated and reported with its own ok/message/duration.",
    request: z.object({
      batch: z.enum(["quotes", "closing", "boards", "intl"]),
    }),
    response: refreshBatchResponse,
    async handler(ctx, args): Promise<z.infer<typeof refreshBatchResponse>> {
      const result = await doRefreshDataBatch(ctx, args.batch);
      if (result.ok) ctx.invalidateQueries();
      return result;
    },
  }),

  getDataStatus: defineAction({
    description:
      "Returns the per-section data freshness shown on the Today page: when the quote snapshots were last fetched (and their exchange trade date), when the whole-market snapshot was last fetched (and its session date), when the calendar rows were last written, and when the international-index cache was last filled — the durable intl_snapshots row if present, else this server process's in-memory cache (null until the first fetch) — plus the durable cache status: the history store's session count and newest session, the board snapshots' last computation, and the weekly-expectation snapshots' last computation with each scope's as-of date. Read-only; never triggers a fetch.",
    request: z.object({}),
    response: dataStatusResponse,
    async handler(ctx): Promise<z.infer<typeof dataStatusResponse>> {
      const db = ctx.db<typeof schema>();
      const quoteRows = await db
        .select()
        .from(schema.quoteSnapshots)
        .orderBy(desc(schema.quoteSnapshots.id))
        .limit(1);
      const quoteRow = quoteRows[0];
      const market = await loadMarket(ctx);
      const calRows = await db
        .select()
        .from(schema.calendarEvents)
        .orderBy(desc(schema.calendarEvents.updatedAt))
        .limit(1);
      const calRow = calRows[0];
      const intlSnap = await loadIntlSnapshot(ctx).catch(() => null);
      const intlMem = intlCache.current
        ? new Date(intlCache.current.at).toISOString()
        : null;
      const intlDb = intlSnap ? intlSnap.fetchedAt : null;
      const intlFetchedAt =
        intlDb && (!intlMem || intlDb > intlMem) ? intlDb : intlMem;
      const histRows = await db
        .select({ date: schema.historySessions.date })
        .from(schema.historySessions)
        .orderBy(desc(schema.historySessions.date));
      const boardRows = await db
        .select()
        .from(schema.boardSnapshots)
        .orderBy(desc(schema.boardSnapshots.computedAt))
        .limit(1);
      const boardRow = boardRows[0];
      const weeklyRows = await db
        .select()
        .from(schema.weeklyExpectationSnapshots);
      const weeklyByScope = new Map(weeklyRows.map((r) => [r.scope, r]));
      let weeklyComputedAt: string | null = null;
      for (const r of weeklyRows) {
        const iso = r.computedAt.toISOString();
        if (!weeklyComputedAt || iso > weeklyComputedAt) {
          weeklyComputedAt = iso;
        }
      }
      return {
        quote: {
          fetchedAt: quoteRow ? quoteRow.fetchedAt.toISOString() : null,
          tradeDate: quoteRow ? quoteRow.tradeDate : null,
          health: await loadQuoteHealth(ctx),
        },
        market: {
          fetchedAt: market ? market.fetchedAt : null,
          tradeDate: market ? market.tradeDate : null,
        },
        calendar: {
          updatedAt: calRow ? calRow.updatedAt.toISOString() : null,
        },
        intl: {
          fetchedAt: intlFetchedAt,
        },
        history: {
          sessions: histRows.length,
          latestDate: histRows[0]?.date ?? null,
        },
        boards: {
          computedAt: boardRow ? boardRow.computedAt.toISOString() : null,
          tradeDate: boardRow ? boardRow.tradeDate : null,
        },
        weekly: {
          computedAt: weeklyComputedAt,
          taiexAsOf: weeklyByScope.get("taiex")?.asOf || null,
          twAsOf: weeklyByScope.get("tw_stocks")?.asOf || null,
          usAsOf: weeklyByScope.get("us_stocks")?.asOf || null,
        },
        sharedMarket: await (async () => {
          const row = await dlGet("shared-market:latest");
          const snap = dlParse<SharedMarketSnapshot>(row);
          return {
            snapshotAt: snap?.snapshotAt ?? null,
            indexAsOf: snap?.indexAsOf ?? null,
            txNightLabel: snap?.tx?.night?.label ?? null,
            txNightStale: snap?.tx?.night?.stale ?? null,
          };
        })(),
      };
    },
  }),

  getSharedMarketSnapshot: defineAction({
    description:
      "Returns the one shared market snapshot every module reads （加權指數最新收盤、台指期/台積電期貨日夜盤與對照結算、三大法人/融資/P-C籌碼、國際指數最新收盤、美元兌台幣，含快照時間、夜盤節次/過期判定與可用門檻）: 日報、作戰室、方法1、開盤前預估、AI研判與國際指數卡 all derive from this same stored copy (60-second window), so their figures cannot disagree. Pass force:true to rebuild it now (forced intl tail + live night legs). Read-only apart from the snapshot store.",
    request: z.object({ force: z.boolean().optional() }),
    response: sharedMarketResponse,
    async handler(
      _ctx,
      args,
    ): Promise<z.infer<typeof sharedMarketResponse>> {
      const m = await loadSharedMarketSnapshot({
        force: args.force ?? false,
      });
      const lastIndex = m.indexHistory[m.indexHistory.length - 1];
      const legOut = (leg: SharedFuturesLeg) => ({
        month: leg.night?.month || leg.month,
        reportDate: leg.reportDate,
        dayLast: leg.day?.last ?? null,
        daySettle: leg.day?.settle ?? null,
        nightLast: leg.night?.last ?? null,
        nightChangePct:
          leg.night?.changePct != null
            ? round2(leg.night.changePct)
            : null,
        nightLabel: leg.night?.label ?? null,
        nightStale: leg.night?.stale ?? null,
      });
      return {
        snapshotAt: m.snapshotAt,
        fingerprint: m.fingerprint,
        indexAsOf: m.indexAsOf,
        indexClose: lastIndex?.close ?? null,
        indexChangePct: lastIndex?.changePct ?? null,
        tx: {
          ...legOut(m.tx),
          nightBase: m.tx.night?.base ?? null,
          nightUsable: m.tx.nightUsable,
          nightSource: m.tx.night?.source ?? null,
          nightQuoteTime: m.tx.night?.quoteTime ?? null,
          nightNote: m.tx.nightNote,
          settledLabel: m.tx.nightSettled?.label ?? null,
          settledLast: m.tx.nightSettled?.last ?? null,
        },
        tsmc: legOut(m.tsmc),
        chips: {
          date: m.chips.date,
          foreignYi:
            m.chips.foreignYi != null ? round2(m.chips.foreignYi) : null,
          trustYi:
            m.chips.trustYi != null ? round2(m.chips.trustYi) : null,
          dealerYi:
            m.chips.dealerYi != null ? round2(m.chips.dealerYi) : null,
          foreignTrustYi:
            m.chips.foreignTrustYi != null
              ? round2(m.chips.foreignTrustYi)
              : null,
          marginDeltaLots: m.chips.marginDeltaLots,
          putCallOiRatio: m.chips.putCallOiRatio,
        },
        intl: m.intl.flatMap((d) => {
          const day = d.days[d.days.length - 1];
          return day
            ? [
                {
                  key: d.def.key,
                  name: d.def.name,
                  date: day.date,
                  close: day.close,
                  changePct: day.changePct,
                },
              ]
            : [];
        }),
        usdTwd: m.usdTwd,
        errors: m.errors,
      };
    },
  }),

  getPredictionPreview: defineAction({
    description:
      "Computes the independent index-prediction model's current trial calculation from public signals (TWSE index history, institutional investors, margin balance, TAIFEX put/call ratio, TX night session, and international indices — US majors overnight and KOSPI/Nikkei 225 via Yahoo Finance): next-session up-probability, direction call (>=55% 偏漲 / <=45% 偏跌 / otherwise 持平）, the per-signal breakdown with our disclosed weights, and a 60-session backtest of the technical sub-model with the two control groups and the wrong-call review list. This is a live trial calculation, NOT a locked preliminary/final record — locked records live in market_predictions via recordPrediction.",
    request: z.object({}),
    response: predictionPreviewResponse,
    async handler(ctx): Promise<PredictionPreview> {
      try {
        const allParams = await loadMethodParams(ctx);
        return await computePredictionPreview(allParams.gp);
      } catch (err) {
        return {
          ok: false,
          message: `試算失敗：${err instanceof Error ? err.message : String(err)}`,
          asOf: null,
          probability: null,
          direction: null,
          signals: [],
          marketStats: null,
          backtest: null,
        };
      }
    },
  }),

  getUsMarket: defineAction({
    description:
      "Returns the international index reference block: the latest session (date, close, change %) of the US majors (S&P 500, Nasdaq Composite, Dow Jones), the display-only Philadelphia Semiconductor Index (費城半導體) and VIX volatility index (VIX 恐慌指數, ^VIX; both flagged displayOnly — shown for reference but never counted in any prediction average or signal; VIX also feeds the separate getPreOpenEstimate vote and reports no TAIEX correlation, since it rises when fear rises), and of KOSPI and Nikkei 225 — which open before the TAIEX — from Yahoo Finance daily bars, each with a session status judged in the exchange's own timezone (prev_close = 上一交易日收盤, intraday = 盤中暫值, closed_today = 當日收盤), plus each index's correlation with the TAIEX session it precedes (US -> next TAIEX session; KOSPI/Nikkei -> same-date TAIEX session): Pearson r and same-direction share over up to 120 paired sessions computed against the TWSE FMTQIK history. Index-level only, no single stocks. The three US majors' and the Asia pair's figures feed the prediction model's 美股隔夜 / 日韓早盤 signals. Unavailable sources return ok=false with an empty list, never invented numbers.",
    request: z.object({}),
    response: usMarketResponse,
    async handler(ctx): Promise<UsMarketOut> {
      try {
        return await computeUsMarket(ctx);
      } catch {
        return { ok: false, message: "國際指數暫時無法取得。", indices: [] };
      }
    },
  }),

  getPreOpenEstimate: defineAction({
    description:
      "今日台股開盤前預估: a standalone lightweight pre-open vote card (independent of 方法1–8 — never feeds their signals, the 21:30/07:30 locks, or any stored row). Five votes: 台指夜盤漲跌計 2 票 （權重加倍， the same leg as the 作戰室即時面板： Yahoo Taiwan 台指期近一 WTX& live night quote primary (unofficial tw.stock.yahoo.com tick endpoint, user-approved 2026-12-22; day-session-stamped quotes rejected), TAIFEX MIS 盤後 backup, DailyMarketReportFut 盤後 row as settled fallback, change vs the previous trading day's day-session settlement, quote timestamp and fallback reasons stated; a stale night quote — a newer night session exists but no live source has it — votes 無訊號 with the reason stated instead of voting on the old session), 納斯達克 / 道瓊 / VIX 變化各計 1 票 (Yahoo Finance daily bars, the same fetch as getUsMarket; VIX is ^VIX). 夜盤/納斯達克/道瓊上漲為偏多票、下跌為偏空票；VIX 上升為偏空票（恐慌升溫）、下降為偏多票；平盤不計票. 偏多票多 = 偏多，開盤偏向開高；偏空票多 = 偏空，開盤偏向開低；票數相同 = 中性. Returns each factor's value, date, change %, vote and source plus the tally and update time; if any factor cannot be fetched it is named in missingFactors with its reason and conclusion is null — no partial-ballot conclusion. Pass force:true （更新預估 button) to bypass the international indices' 10-minute cache. Read-only.",
    request: z.object({ force: z.boolean().optional() }),
    response: preOpenEstimateResponse,
    async handler(_ctx, args): Promise<PreOpenEstimateOut> {
      return computePreOpenEstimate(args.force ?? false);
    },
  }),

  getUsWatchlist: defineAction({
    description:
      "Returns the latest session (date, close in USD, change %, session status judged in America/New_York: prev_close = 上一交易日收盤 / intraday = 盤中暫值 / closed_today = 當日收盤） for the 14 display-only US watchlist names (NVDA / GOOGL / QCOM / MSFT / AAPL / AMZN / META / TSLA / AMD / AVGO / TSM / BIIB / FTNT / QQQ) from Yahoo Finance daily bars — the same source as the international indices. Quote display only: these tickers are not part of the Taiwan watchlist or tradable universe and never enter the mantra ledger, the sim accounts, focus mode or any strategy scope. Unavailable sources return ok=false with an empty list, never invented numbers.",
    request: z.object({}),
    response: usWatchlistResponse,
    async handler(): Promise<z.infer<typeof usWatchlistResponse>> {
      try {
        const stocks = await fetchUsWatchStocks();
        return {
          ok: stocks.length > 0,
          message:
            stocks.length > 0
              ? "美股觀察名單已更新"
              : "美股報價來源暫時無回應，請稍後再試。",
          stocks,
        };
      } catch {
        return { ok: false, message: "美股報價暫時無法取得。", stocks: [] };
      }
    },
  }),

  getUsWeeklyExpectations: defineAction({
    description:
      "Returns 方法6・週期望值預測 applied per stock for the 14 display-only US watchlist names (the 美股觀察 block on the 觀察名單 page): each ticker's own Yahoo Finance daily closes (the same source as its quotes; the chart API is asked for range=1y so the long window is covered) are grouped into Friday-close weeks and, for the method's two windows (60 sessions ≈ 3 months and 120 sessions ≈ 6 months by default), the mean weekly change is that stock's expected change for next week, called 偏漲/偏跌/持平 under the method's flat band (±0.3% by default) — the same rule, windows and band as the TAIEX and Taiwan-stock weekly tracks, with no locking and no grading. Results are durably snapshotted (weekly_expectation_snapshots, scope us_stocks): when the stored snapshot's parameters match and every ticker's newest completed-session date (today's intraday bar before 16:00 ET excluded, the signal lights' rule) still equals the stored as_of, the stored payload is served with no recompute; a newer US session or a parameter change recomputes once and overwrites it, and the daily intl background batch pre-computes it after the US close. A ticker whose fetched history yields fewer than 4 weekly changes in a window honestly reports null expectedPct （資料不足） for that window.",
    request: z.object({}),
    response: usWeeklyResponse,
    async handler(ctx): Promise<z.infer<typeof usWeeklyResponse>> {
      const allParams = await loadMethodParams(ctx);
      return usWeeklyData(ctx, allParams.weekly);
    },
  }),

  getUsBoards: defineAction({
    description:
      "Returns the 美股 boards for the 排行 page (added 2026-12-10): for the 14 display-only US watchlist tickers — the factual rankings inputs (latest completed-session close and change % from the Yahoo Finance 1-year daily bars — today's intraday bar before 16:00 ET is excluded throughout, the signal lights' rule, so tradeDate/sessionsUsed/benchmark all sit on the last completed session; latest-bar volume in shares and traded value = volume × close in USD from the 1-year daily bars; 52-week high/low flags from the latest close vs the prior year's highest high / lowest low over the same bars), each row carrying its signal light (same engine as getSignalLights, computed from the bars in hand) and its 方法6 weekly-expectation windows (same computation as getUsWeeklyExpectations) as extra columns; plus the 連漲/連空 model boards — the SAME disclosed per-stock model as the Taiwan boards (own 40-session up-day base rate + 5-day momentum and 20-day-mean deviation adjustments, streaks from daily closes) ranked over the 14 tickers — and a validation block replaying that rule over the last ~20 sessions against the S&P 500 (^GSPC) instead of the TAIEX. 連買/連賣 and 融資 boards are NOT computed: the US has no institutional-investor or margin data source on this site. Computed live from Yahoo Finance 1-year daily bars, cached in memory 10 minutes; nothing is stored.",
    request: z.object({}),
    response: usBoardsResponse,
    async handler(ctx): Promise<UsBoardsOut> {
      try {
        return await computeUsBoards(ctx);
      } catch (err) {
        return {
          ok: false,
          message: `美股排行計算失敗：${err instanceof Error ? err.message : String(err)}`,
          tradeDate: "",
          sessionsUsed: 0,
          benchmarkChangePct: null,
          facts: [],
          up: [],
          down: [],
          validation: null,
        };
      }
    },
  }),

  getUsSectors: defineAction({
    description:
      "Returns the 美股 sector rotation for the 板塊 page (added 2026-12-10, hybrid design): the 11 GICS sector SPDR ETFs (XLK 科技 / XLV 醫療 / XLF 金融 / XLE 能源 / XLB 原物料 / XLI 工業 / XLU 公用 / XLP 必需消費 / XLY 非必需消費 / XLRE 房地產 / XLC 通訊服務） as the skeleton — each ETF's 1/5/20-session returns from Yahoo Finance daily bars, relative strength vs the S&P 500, and the SAME rotation category rule as the Taiwan sector page （強勢/轉強/轉弱/弱勢 from the 5- and 20-session RS signs) — with the 13 individual stocks of the 14-ticker US watchlist mapped into their sectors (XLK: NVDA/QCOM/AMD/AVGO/TSM/MSFT/AAPL/FTNT; XLC: GOOGL/META; XLY: AMZN/TSLA; XLV: BIIB; QQQ, the Nasdaq-100 ETF, spans sectors and is not mapped to a single one), each member listed under its sector with its latest completed-session change %, signal light and 方法6 weekly expectation (today's intraday bar before 16:00 ET is excluded throughout — benchmark, ETFs and members alike — the signal lights' rule). The ETFs are display-only (never in the watchlist, sim trading or mantra scope). No 資金流向 section: the US has no institutional-investor flow source on this site. Computed live, cached in memory 10 minutes; nothing is stored.",
    request: z.object({}),
    response: usSectorsResponse,
    async handler(ctx): Promise<UsSectorsOut> {
      try {
        return await computeUsSectors(ctx);
      } catch (err) {
        return {
          ok: false,
          message: `美股板塊計算失敗：${err instanceof Error ? err.message : String(err)}`,
          tradeDate: "",
          benchmark: { chg1d: null, chg5d: null, chg20d: null },
          counts: { strong: 0, turningUp: 0, turningDown: 0, weak: 0 },
          sectors: [],
        };
      }
    },
  }),

  getUsFactorScreener: defineAction({
    description:
      "Runs the reduced US factor Pipeline over the 14 display-only US watchlist tickers (added 2026-12-10): only the three families Yahoo Finance daily bars can honestly feed — 動能 (20/60/120-session returns), 波動 (Wilder ATR-14 as % of close and annualized 20-session historical volatility, both scored so lower volatility ranks higher) and 技術面 (RSI-14 and MACD 12/26/9 from computeIndicatorSeries — the same indicator factory as the focus page — plus close vs MA20/MA60). 價值/品質/成長/新聞情緒 are NOT computed (no US fundamentals or announcement-sentiment source on this site). Each component is percentile-ranked across the 14 tickers, family scores average their components, and the composite is the caller-weighted mean over the families available per stock (defaults 34/33/33), renormalized — the same scoring discipline as the Taiwan screener. Completed sessions only: today's intraday bar before 16:00 ET is excluded (the signal lights' rule), so dataDate/asOfDate sit on the last completed session. Read-only research: writes nothing, no trading advice.",
    request: z.object({
      weights: usFactorWeightsIn.optional(),
    }),
    response: usFactorScreenerResponse,
    async handler(_ctx, args): Promise<UsFactorScreenerOut> {
      const weights = args.weights ?? DEFAULT_US_FACTOR_WEIGHTS;
      try {
        return await computeUsFactorScreener(weights);
      } catch (err) {
        return {
          ok: false,
          message: `美股因子 Pipeline 計算失敗：${err instanceof Error ? err.message : String(err)}`,
          asOfDate: "",
          weightsUsed: weights,
          rows: [],
        };
      }
    },
  }),
} satisfies ActionsModule;
