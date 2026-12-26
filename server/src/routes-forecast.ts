import {
  defineAction,
  type ActionsModule,
  z,
} from "./runtime";
import {
  lockPredictionResponse,
  recordPredictionResponse,
} from "./focus-market";
import * as schema from "./schema";
import {
  and,
  desc,
  eq,
  isNull,
  sql,
} from "drizzle-orm";
import { computeMethodTrials } from "./market-method-trials";
import { computePredictionPreview } from "./market-prediction-preview";
import {
  computeWeeklyExpectation,
  stockWeeklyData,
  taiexWeeklyData,
} from "./market-weekly-outlook";
import { fetchIndexHistory } from "./market-index-history";
import { loadSharedMarketSnapshot } from "./market-market-snapshot";
import {
  addDaysIso,
  buildWeeks,
  computeIndicatorSeries,
  emdDecompose,
  fmtNum,
  fmtSignedPct,
  gradeOutcome,
  gradeOutcomeBand,
  stockWeeklyResponse,
  type MethodTrials,
  type WeeklyComputation,
  weeklyWindowLabel,
} from "./shared-prediction-engine";
import {
  FLAT_BAND,
  METHOD_PARAM_DEFS,
  callOf,
  loadMethodParams,
  methodParamLogOut,
  paramsFingerprint,
  parseParamsJson,
  sanitizeMethodParams,
} from "./shared-model-params";
import {
  taipeiNowParts,
} from "./shared-market-runtime";
import {
  historyFreshnessError,
} from "./market-runtime";
import {
  canLock,
  nextSessionDate,
} from "./trading-calendar";
import {
  computeAndStoreMantraBacktest,
  computeLstmForecast,
  flagStaleResponse,
  loadMantraBacktest,
  lockMethodsResponse,
  lockWeeklyResponse,
  mantraBacktestResponse,
  methodForecastsResponse,
  methodLockOut,
  predictionSnapshotDetailResponse,
  predictionSnapshotsResponse,
  refreshMantraBacktestResponse,
  savePredictionSnapshot,
  snapshotIndexSeries,
  weeklyExpectationResponse,
  weeklyLockOut,
} from "./prediction-engine";
import {
  LOCKED_DAYS_GUARD,
  countLockedDays,
  logMethodParamChange,
  methodParamWriteResponse,
  methodParamsEntryOut,
  methodParamsResponse,
  optimizeResponse,
  optimizeResultOut,
  paramMoveSize,
  patchMethodParamsRow,
  patchMethodParamsWithLog,
  searchArimaParams,
  searchBbandsParams,
  searchGpParams,
  searchHhtParams,
  searchMantraParams,
  searchTechParams,
  searchWeeklyParams,
  type OptSearchResult,
} from "./model-params";
import {
  METHOD_KEYS,
  type MethodKey,
} from "./strategy-registry";

let mantraBacktestInFlight = false;

export const routesForecast = {

  // 觸發方式：代理寫入（獨立預測軌道紀錄/更正，UI 無表單）。UI 未呼叫（P1 盤點，見 docs/action-triggers.md）。
  recordPrediction: defineAction({
    description:
      "Records (or replaces) one row of the INDEPENDENT index-prediction track for a (date, kind): kind is preliminary （初估， locked 21:30 the prior trading day) or final （定案， locked 07:30 before the open, includes the TX futures night session). Stores the model's up-probability, direction call and stated basis, plus — once known — the actual close, actual change percent and backtest outcome. This track is separate from the mantra simulation and never reads its daily records.",
    request: z.object({
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      kind: z.enum(["preliminary", "final"]).default("final"),
      probability: z.number().min(0).max(100).nullable().optional(),
      direction: z.string().max(16).default(""),
      basis: z.string().max(4000).default(""),
      actualClose: z.number().positive().nullable().optional(),
      actualChangePct: z.number().nullable().optional(),
      outcome: z.enum(["right", "wrong", "unclear"]).nullable().optional(),
      note: z.string().max(2000).nullable().optional(),
    }),
    response: recordPredictionResponse,
    async handler(
      ctx,
      args,
    ): Promise<z.infer<typeof recordPredictionResponse>> {
      const db = ctx.db<typeof schema>();
      const now = new Date();
      const values = {
        kind: args.kind,
        probability: args.probability ?? null,
        direction: args.direction,
        basis: args.basis,
        actualClose: args.actualClose ?? null,
        actualChangePct: args.actualChangePct ?? null,
        outcome: args.outcome ?? null,
        note: args.note ?? null,
        updatedAt: now,
      };
      const upserted = await db
        .insert(schema.marketPredictions)
        .values({ date: args.date, ...values })
        .onConflictDoUpdate({
          target: [schema.marketPredictions.date, schema.marketPredictions.kind],
          set: values,
          setWhere: sql.raw("market_predictions.kind <> 'final' OR market_predictions.probability IS NULL"),
        })
        .returning({ id: schema.marketPredictions.id });
      const row = upserted[0];
      if (!row) {
        const saved = db.select().from(schema.marketPredictions).where(and(eq(schema.marketPredictions.date,args.date),eq(schema.marketPredictions.kind,args.kind))).get();
        if (saved) return {ok:true as const,id:saved.id};
        throw new Error("Prediction unavailable");
      }
      const id = row.id;
      ctx.invalidateQueries();
      return { ok: true as const, id };
    },
  }),

  // 觸發方式：排程（managedCronJobs: gp-prediction-preliminary-lock/final-lock，21:30 預鎖/07:30 終鎖）。UI 未呼叫（P1 盤點，見 docs/action-triggers.md）。
  lockPrediction: defineAction({
    description:
      "Daily lock for the INDEPENDENT index-prediction model （方法1， the gp-style track): first grades every still-ungraded market_predictions row whose target session now has an actual close in the TWSE FMTQIK history (same ±0.3% flat band and right/wrong/unclear rules as the other tracks), then computes the model's current forecast from the latest completed close (computePredictionPreview — the same disclosed signal weights, including the TAIFEX night session for the 07:30 final) and upserts the market_predictions row for the next weekday session under the given kind (preliminary = 21:30 lock, final = 07:30 lock). Refuses to lock when the computed target date is already in the past (stale preview). Idempotent per (date, kind): re-running replaces that row. This replaces the old agent-cron flow (getPredictionPreview + recordPrediction by hand) that missed the 2026-11-30 preliminary because the goal-owned agent cron was only created on 2026-11-28 and never ran before that target's lock window.",
    request: z.object({
      kind: z.enum(["preliminary", "final"]).default("final"),
      scheduledTargetDate: z.iso.date().optional(),
    }),
    response: lockPredictionResponse,
    async handler(
      ctx,
      args,
    ): Promise<z.infer<typeof lockPredictionResponse>> {
      const db = ctx.db<typeof schema>();
      const history = (await loadSharedMarketSnapshot()).indexHistory;
      const last = history[history.length - 1];
      if (!last || history.length < 30) {
        return {
          ok: false,
          message: "大盤歷史資料不足或來源暫時無回應，本次未鎖定。",
          targetDate: "",
          graded: 0,
          locked: false,
        };
      }
      const byDate = new Map(history.map((h) => [h.date, h]));

      // 1) Grade ungraded locks whose target session has closed.
      let graded = 0;
      const pending = await db
        .select()
        .from(schema.marketPredictions)
        .where(isNull(schema.marketPredictions.outcome));
      const now = new Date();
      for (const row of pending) {
        const actual = byDate.get(row.date);
        if (!actual) continue;
        const call =
          row.direction === "up" || row.direction === "down"
            ? row.direction
            : "flat";
        await db
          .update(schema.marketPredictions)
          .set({
            actualClose: actual.close,
            actualChangePct: actual.changePct,
            outcome: gradeOutcome(call, actual.changePct),
            updatedAt: now,
          })
          .where(eq(schema.marketPredictions.id, row.id));
        graded += 1;
      }

      // 2) Lock the model's current forecast for the next weekday.
      const allParams = await loadMethodParams(ctx);
      const preview = await computePredictionPreview(allParams.gp, history);
      if (
        !preview.ok ||
        preview.probability == null ||
        preview.direction == null ||
        !preview.asOf
      ) {
        return {
          ok: false,
          message: preview.message || "模型試算未取得，本次未鎖定。",
          targetDate: "",
          graded,
          locked: false,
        };
      }
      const todayTaipei = taipeiNowParts().today;
      // Freshness gates (aligned with the other locks): refuse when
      // the stored history itself is stale, and when the preview was
      // computed from anything but the latest close.
      const staleHistory = historyFreshnessError(last.date, todayTaipei);
      if (staleHistory) {
        return {
          ok: false,
          message: staleHistory,
          targetDate: "",
          graded,
          locked: false,
        };
      }
      if (preview.asOf !== last.date) {
        return {
          ok: false,
          message: `預覽基準日 ${preview.asOf} 與最新收盤 ${last.date} 不一致，本次未鎖定（待更新）。`,
          targetDate: "",
          graded,
          locked: false,
        };
      }
      const targetDate = nextSessionDate(preview.asOf);
      if (!canLock(targetDate, args.kind, taipeiNowParts(), args.scheduledTargetDate) || targetDate < todayTaipei) {
        return {
          ok: false,
          message: "目標日或鎖定時段不符，未寫入。",
          targetDate,
          graded,
          locked: false,
        };
      }
      const basis = preview.signals
        .map(
          (s) =>
            `${s.name} ${s.value}（${s.adjustment >= 0 ? "+" : ""}${s.adjustment.toFixed(1)}）`,
        )
        .join("；");
      const values = {
        kind: args.kind,
        probability: preview.probability,
        direction: preview.direction,
        basis,
        actualClose: null,
        actualChangePct: null,
        outcome: null,
        note: null,
        updatedAt: now,
      };
      const saved = await db
        .insert(schema.marketPredictions)
        .values({ date: targetDate, ...values })
        .onConflictDoUpdate({
          target: [schema.marketPredictions.date, schema.marketPredictions.kind],
          set: values,
          setWhere: sql.raw("market_predictions.kind <> 'final' OR market_predictions.probability IS NULL"),
        }).returning({id:schema.marketPredictions.id});
      if (!saved.length) return {ok:true,locked:false,targetDate,graded,message:"已保留原定案。"};
      // Lock-time input snapshot: every signal's raw value and
      // adjustment, the parameters in force, and the index series
      // the technical sub-model read — stored with the result so
      // this lock can be replayed later.
      await savePredictionSnapshot(ctx, {
        method: "gp",
        targetDate,
        kind: args.kind,
        asOf: preview.asOf ?? "",
        probability: preview.probability,
        direction: preview.direction ?? "",
        payload: {
          params: allParams.gp ?? {},
          signals: preview.signals,
          indexSeries: snapshotIndexSeries(
            history.filter((h) => h.date <= (preview.asOf ?? "")),
          ),
        },
      });
      ctx.invalidateQueries();
      return {
        ok: true,
        message: `已鎖定 ${targetDate}（${args.kind === "final" ? "定案" : "初估"}）：上漲機率 ${preview.probability.toFixed(1)}%・${preview.direction === "up" ? "偏漲" : preview.direction === "down" ? "偏跌" : "持平"}；本次驗收 ${graded} 筆。`,
        targetDate,
        graded,
        locked: true,
      };
    },
  }),

  getMethodForecasts: defineAction({
    description:
      "Returns the three added comparison tracks for the 成績 page: （三） 技術指標投票 — KD/RSI/MACD/MA/Bollinger votes from the TAIEX close series (TWSE FMTQIK) plus three international votes (US majors mean change, Nikkei 225, KOSPI; ±0.3% band, latest foreign session preceding the target session), the majority-vote next-session call under the shared >=55% / <=45% rule, and a 60-session backtest; （四） ARIMAX 統計基準 — an ARIMAX(p,1,q) fit on TAIEX closes with the US majors' and KOSPI/Nikkei mean changes as exogenous regressors (plain-ARIMA fallback only when the international source is down), its forecast, sigma, exogenous coefficients, implied up-probability and a 60-session backtest; （五） LSTM 深度學習 — the latest AI sequence forecast locked by lockMethodPredictions (no live trial: the AI runs at lock time). Also returns every locked record in method_predictions (all methods and kinds, newest first) with grading outcomes. All figures are computed live from TWSE/TAIFEX public data; unavailable data returns null fields, never invented numbers.",
    request: z.object({}),
    response: methodForecastsResponse,
    async handler(
      ctx,
    ): Promise<z.infer<typeof methodForecastsResponse>> {
      const db = ctx.db<typeof schema>();
      let trials: MethodTrials = {
        asOf: null,
        tech: null,
        arima: null,
        hht: null,
        bbands: null,
        techBacktest: null,
        arimaBacktest: null,
        hhtBacktest: null,
        bbandsBacktest: null,
      };
      let ok = true;
      let message = "各方法試算完成";
      try {
        const allParams = await loadMethodParams(ctx);
        trials = await computeMethodTrials(
          allParams.tech,
          allParams.arima,
          allParams.hht,
          allParams.bbands,
        );
        if (trials.tech == null && trials.arima == null) {
          ok = false;
          message = "大盤歷史資料不足或來源暫時無回應，技術投票與 ARIMAX 待更新。";
        }
      } catch (err) {
        ok = false;
        message = `方法試算失敗：${err instanceof Error ? err.message : String(err)}`;
      }
      const lockRows = await db
        .select()
        .from(schema.methodPredictions)
        .orderBy(desc(schema.methodPredictions.date));
      const locks: z.infer<typeof methodLockOut>[] = lockRows.map((r) => ({
        id: r.id,
        date: r.date,
        method: r.method,
        kind: r.kind,
        probability: r.probability,
        direction: r.direction,
        basis: r.basis,
        detail: r.detail,
        actualClose: r.actualClose,
        actualChangePct: r.actualChangePct,
        outcome: r.outcome,
        dataQuality: r.dataQuality ?? null,
      }));
      const lstmRow =
        locks.find((l) => l.method === "lstm" && l.kind === "final") ??
        locks.find((l) => l.method === "lstm") ??
        null;
      return {
        ok,
        message,
        asOf: trials.asOf,
        tech: trials.tech,
        arima: trials.arima,
        hht: trials.hht,
        bbands: trials.bbands,
        lstm: lstmRow
          ? {
              probability: lstmRow.probability,
              direction: lstmRow.direction,
              basis: lstmRow.basis,
              targetDate: lstmRow.date,
              kind: lstmRow.kind,
            }
          : null,
        techBacktest: trials.techBacktest,
        arimaBacktest: trials.arimaBacktest,
        hhtBacktest: trials.hhtBacktest,
        bbandsBacktest: trials.bbandsBacktest,
        locks,
      };
    },
  }),

  // 觸發方式：排程（managedCronJobs: method-prediction-preliminary-lock/final-lock）。UI 未呼叫（P1 盤點，見 docs/action-triggers.md）。
  lockMethodPredictions: defineAction({
    description:
      "Daily lock for the three added comparison tracks （技術指標投票 / ARIMAX / LSTM): first grades every still-ungraded method_predictions row whose target session now has an actual close in the TWSE FMTQIK history (same ±0.3% flat band and right/wrong/unclear rules as the other tracks), then computes fresh forecasts for the next weekday session from the latest completed close and upserts one row per method for the given kind (preliminary = 21:30 lock, final = 07:30 lock). The tech track votes with 5 TAIEX technical indicators plus 3 international index votes (US majors mean, Nikkei, KOSPI); the arima track is ARIMAX with the US and KOSPI/Nikkei mean changes as exogenous regressors. The LSTM row is an AI sequence forecast produced by ctx.inference over the last 30 sessions of index/indicator data plus institutional flow, margin change and the TX night session; if the AI call fails, the tech and arima rows still lock and lstm is simply absent from lockedMethods. Idempotent per (date, method, kind): re-running replaces that row. Two freshness gates protect the lock (added after the 2026-12-01 preliminary incident, where the trials' own history fetch silently lost a month and stale numbers locked under a fresh target): the run refuses entirely when its latest completed session is more than 14 calendar days before today (Asia/Taipei), and the tech/arima trials only lock when their own asOf equals this run's latest session — on mismatch those two tracks stay unlocked （待更新） while grading and the LSTM lock proceed. Rows flagged with data_quality (see flagStaleMethodLocks) are never graded and never overwritten by a re-lock.",
    request: z.object({
      kind: z.enum(["preliminary", "final"]).default("final"),
      scheduledTargetDate: z.iso.date().optional(),
      methods: z.array(z.enum(["tech","arima","hht","bbands","lstm"])).optional(),
    }),
    response: lockMethodsResponse,
    async handler(
      ctx,
      args,
    ): Promise<z.infer<typeof lockMethodsResponse>> {
      const db = ctx.db<typeof schema>();
      const history = (await loadSharedMarketSnapshot()).indexHistory;
      const last = history[history.length - 1];
      if (!last || history.length < 40) {
        return {
          ok: false,
          message: "大盤歷史資料不足或來源暫時無回應，本次未鎖定。",
          targetDate: "",
          graded: 0,
          lockedMethods: [],
        };
      }
      const byDate = new Map(history.map((h) => [h.date, h]));

      // Wall-clock freshness gate: the latest completed session must
      // be plausibly recent against TODAY (Asia/Taipei), not merely
      // self-consistent. 14 calendar days covers the longest regular
      // market closure (Lunar New Year plus weekends); a series
      // truncated a month back fails here instead of locking
      // silently.
      const todayTaipei = taipeiNowParts().today;
      const staleHistory = historyFreshnessError(last.date, todayTaipei);
      if (staleHistory) {
        return {
          ok: false,
          message: staleHistory,
          targetDate: "",
          graded: 0,
          lockedMethods: [],
        };
      }

      // 1) Grade ungraded locks whose target session has closed.
      let graded = 0;
      const pending = await db
        .select()
        .from(schema.methodPredictions)
        .where(isNull(schema.methodPredictions.outcome));
      const now = new Date();
      for (const row of pending) {
        // Data-quality-flagged rows are preserved records of invalid
        // locks; they are never graded and never enter any tally.
        if (row.dataQuality) continue;
        const actual = byDate.get(row.date);
        if (!actual) continue;
        const call =
          row.direction === "up" || row.direction === "down"
            ? row.direction
            : "flat";
        await db
          .update(schema.methodPredictions)
          .set({
            actualClose: actual.close,
            actualChangePct: actual.changePct,
            outcome: gradeOutcome(call, actual.changePct),
            updatedAt: now,
          })
          .where(eq(schema.methodPredictions.id, row.id));
        graded += 1;
      }

      // 2) Lock fresh forecasts for the next weekday session.
      const targetDate = nextSessionDate(last.date);
      if (!canLock(targetDate,args.kind,taipeiNowParts(),args.scheduledTargetDate) || targetDate < todayTaipei) {
        return {
          ok: false,
          message: "目標日或鎖定時段不符，未寫入。",
          targetDate,
          graded,
          lockedMethods: [],
        };
      }
      const allParams = await loadMethodParams(ctx);
      const trials = await computeMethodTrials(
        allParams.tech,
        allParams.arima,
        allParams.hht,
        allParams.bbands,
        history,
      ).catch(() => null);
      // Cross-check: the tech/arima trials carry their own asOf from
      // an independent history fetch, and they may only lock when
      // that asOf IS this run's latest completed session. In the
      // 2026-11-30 preliminary incident the trials' fetch lost the
      // November FMTQIK table, so their asOf was 2026-10-30 while
      // this run's history ended 2026-11-30 — and the stale trials
      // were locked under the fresh target date (the international
      // votes were also selected against the stale asOf, which made
      // the intl staleness guard pass silently). On mismatch the two
      // tracks stay unlocked (shown as 待更新） instead of locking
      // numbers computed from old data.
      const trialsFresh = trials != null && trials.asOf === last.date;
      const lockedMethods: string[] = [];
      const upsert = async (values: {
        method: "tech" | "arima" | "lstm" | "hht" | "bbands";
        probability: number;
        direction: string;
        basis: string;
        detail: string;
        // The lock-time input snapshot payload for this method
        // (built by the caller from the same values the forecast
        // was computed from); stored right after the lock row.
        snapshotPayload?: Record<string, unknown>;
      }) => {
        if (args.methods && !args.methods.includes(values.method)) return;
        const { snapshotPayload, ...rowValues } = values;
        const existing = await db
          .select()
          .from(schema.methodPredictions)
          .where(eq(schema.methodPredictions.date, targetDate));
        const row = existing.find(
          (r) => r.method === values.method && r.kind === args.kind,
        );
        if (row?.dataQuality) {
          // A data-quality-flagged row is a preserved record of an
          // invalid lock; a re-lock never overwrites it. This
          // pre-check stays on purpose: a plain onConflictDoUpdate
          // would wash the flagged row away.
          return;
        }
        if (!canLock(targetDate, args.kind, taipeiNowParts(), args.scheduledTargetDate)) return;
        const saved = await db
          .insert(schema.methodPredictions)
          .values({
            date: targetDate,
            kind: args.kind,
            ...rowValues,
          })
          .onConflictDoUpdate({
            target: [
              schema.methodPredictions.date,
              schema.methodPredictions.method,
              schema.methodPredictions.kind,
            ],
            set: {
              probability: rowValues.probability,
              direction: rowValues.direction,
              basis: rowValues.basis,
              detail: rowValues.detail,
              updatedAt: now,
            },
            setWhere: sql.raw("method_predictions.data_quality IS NULL AND (method_predictions.kind <> 'final' OR method_predictions.probability IS NULL)"),
          }).returning({id:schema.methodPredictions.id});
        if (!saved.length) return;
        if (snapshotPayload) {
          await savePredictionSnapshot(ctx, {
            method: values.method,
            targetDate,
            kind: args.kind,
            asOf: last.date,
            probability: values.probability,
            direction: values.direction,
            payload: snapshotPayload,
          });
        }
        lockedMethods.push(values.method);
      };

      // Raw indicator set behind the tech votes, recomputed from
      // this run's own history — identical inputs, since trialsFresh
      // guarantees the trials' asOf is this history's last session.
      const snapRound = (v: number | null | undefined) =>
        v == null || !Number.isFinite(v)
          ? null
          : Math.round(v * 10000) / 10000;
      const techLastSet = trialsFresh
        ? computeIndicatorSeries(history.map((h) => h.close)).sets.at(-1)
        : undefined;

      if (trialsFresh && trials?.tech) {
        const t = trials.tech;
        await upsert({
          method: "tech",
          probability: t.probability,
          direction: t.direction,
          basis: `八指標投票（五技術＋美股／日經／KOSPI 三國際）：偏漲 ${t.upVotes} 票、偏跌 ${t.downVotes} 票、中性 ${t.flatVotes} 票（每淨票 ±${allParams.tech.ppPerVote ?? 5} 個百分點）`,
          detail: JSON.stringify({ votes: t.votes }),
          snapshotPayload: {
            params: allParams.tech,
            votes: t.votes,
            indicators: techLastSet
              ? {
                  k: snapRound(techLastSet.k),
                  d: snapRound(techLastSet.d),
                  rsi: snapRound(techLastSet.rsi),
                  dif: snapRound(techLastSet.dif),
                  dea: snapRound(techLastSet.dea),
                  hist: snapRound(techLastSet.hist),
                  ma5: snapRound(techLastSet.ma5),
                  ma20: snapRound(techLastSet.ma20),
                  pctB: snapRound(techLastSet.pctB),
                }
              : null,
            indexSeries: snapshotIndexSeries(history),
          },
        });
      }
      if (trialsFresh && trials?.arima) {
        const a = trials.arima;
        await upsert({
          method: "arima",
          probability: a.probability,
          direction: a.direction,
          basis:
            `${a.order}（AIC 選階）預測次日收盤 ${fmtNum(a.forecastClose, 2)}（${a.forecastChangePct >= 0 ? "+" : ""}${a.forecastChangePct.toFixed(2)}%），殘差 σ ${a.sigmaPct.toFixed(2)}%，機率＝Φ（預測漲幅／σ）` +
            (a.exog
              ? `；外生變數：美股平均 ${fmtSignedPct(a.exog.usMean)}（係數 ${a.exog.usBeta.toFixed(2)}）、日韓平均 ${fmtSignedPct(a.exog.asiaMean)}（係數 ${a.exog.asiaBeta.toFixed(2)}）`
              : "；國際指數未取得，本次以 ARIMA 單變量配適"),
          detail: JSON.stringify({
            order: a.order,
            forecastClose: a.forecastClose,
            forecastChangePct: a.forecastChangePct,
            sigmaPct: a.sigmaPct,
            exog: a.exog,
          }),
          snapshotPayload: {
            params: allParams.arima,
            order: a.order,
            forecastClose: a.forecastClose,
            forecastChangePct: a.forecastChangePct,
            sigmaPct: a.sigmaPct,
            exog: a.exog,
            indexSeries: snapshotIndexSeries(history),
          },
        });
      }
      if (trialsFresh && trials?.hht) {
        const h = trials.hht;
        const top = h.components
          .filter((c) => c.name !== "長期趨勢")
          .sort((a, b) => b.energyShare - a.energyShare)
          .slice(0, 2)
          .map(
            (c) =>
              `${c.name}（週期 ${c.periodDays != null ? `約 ${c.periodDays} 日` : "—"}、能量 ${c.energyShare}%、方向 ${c.contribution >= 0 ? "+" : ""}${c.contribution}）`,
          )
          .join("、");
        await upsert({
          method: "hht",
          probability: h.probability,
          direction: h.direction,
          basis: `EMD 分解 ${h.imfCount} 個 IMF＋長期趨勢，能量加權方向分數 ${h.score >= 0 ? "+" : ""}${h.score}，主導週期 ${h.dominantPeriod != null ? `約 ${h.dominantPeriod} 日` : "—"}；主要分量：${top}`,
          detail: JSON.stringify({
            dominantPeriod: h.dominantPeriod,
            imfCount: h.imfCount,
            score: h.score,
            components: h.components,
          }),
          snapshotPayload: (() => {
            // The full EMD decomposition behind this lock, rerun on
            // this run's own history with the same window / IMF cap
            // the trial used (deterministic — the same series the
            // trial decomposed, since trialsFresh pins the asOf).
            const winDays = allParams.hht.windowDays ?? 160;
            const maxImfs = allParams.hht.maxImfs ?? 6;
            const win = history.slice(-winDays);
            const { imfs, residue } = emdDecompose(
              win.map((x) => x.close),
              maxImfs,
            );
            const r2arr = (arr: number[]) =>
              arr.map((v) => Math.round(v * 100) / 100);
            return {
              params: allParams.hht,
              score: h.score,
              dominantPeriod: h.dominantPeriod,
              components: h.components,
              windowSeries: win.map((x) => ({
                date: x.date,
                close: x.close,
              })),
              imfs: imfs.map(r2arr),
              residue: r2arr(residue),
            };
          })(),
        });
      }
      if (trialsFresh && trials?.bbands) {
        const b = trials.bbands;
        await upsert({
          method: "bbands",
          probability: b.probability,
          direction: b.direction,
          basis: `布林帶（${b.period} 日、${b.mult}σ，母體標準差）：${last.date} 收盤 ${fmtNum(b.close, 2)}、上軌 ${fmtNum(b.upper, 2)}、中線 ${fmtNum(b.mid, 2)}、下軌 ${fmtNum(b.lower, 2)}、%B ${b.pctB.toFixed(2)}，${b.cross === "down" ? "收盤下穿下軌（前一日收盤仍在下軌之上）——超賣均值回歸，預期反彈" : b.cross === "up" ? "收盤上穿上軌（前一日收盤仍在上軌之下）——超買均值回歸，預期拉回" : "未穿越軌道，無訊號（持平）"}`,
          detail: JSON.stringify({
            period: b.period,
            mult: b.mult,
            close: b.close,
            mid: b.mid,
            upper: b.upper,
            lower: b.lower,
            pctB: b.pctB,
            cross: b.cross,
          }),
          snapshotPayload: {
            params: allParams.bbands,
            close: b.close,
            mid: b.mid,
            upper: b.upper,
            lower: b.lower,
            pctB: b.pctB,
            cross: b.cross,
            indexSeries: snapshotIndexSeries(history),
          },
        });
      }
      try {
        const lstm = args.methods && !args.methods.includes("lstm") ? null : await computeLstmForecast(
          ctx,
          history,
          allParams.lstm.windowDays ?? 30,
        );
        if (lstm) {
          await upsert({
            method: "lstm",
            probability: lstm.probability,
            direction: callOf(lstm.probability),
            basis: lstm.rationale,
            detail: lstm.detail,
            snapshotPayload: {
              params: { windowDays: allParams.lstm.windowDays ?? 30 },
              series: lstm.seriesRows,
              foreignTrustYi: lstm.chips.foreignTrustYi,
              marginDeltaLots: lstm.chips.marginDeltaLots,
              nightPct: lstm.chips.nightPct,
              intl: lstm.chips.intl,
              rationale: lstm.rationale,
            },
          });
        }
      } catch {
        // AI unavailable this run: tech/arima locks stand; the lstm
        // track simply has no row for this kind/date (shown as 待更新）.
      }

      ctx.invalidateQueries();
      const staleNote =
        trials != null && !trialsFresh
          ? `方法3／4試算基準日 ${trials.asOf ?? "未取得"} 與最新收盤 ${last.date} 不一致，本次未鎖定（待更新）。`
          : "";
      return {
        ok: lockedMethods.length > 0,
        message:
          (lockedMethods.length > 0
            ? `已鎖定 ${targetDate}（${args.kind === "final" ? "定案" : "初估"}）：${lockedMethods.join("、")}；本次驗收 ${graded} 筆。`
            : "本次沒有任何方法成功鎖定（來源或 AI 暫時無回應）。") +
          staleNote,
        targetDate,
        graded,
        lockedMethods,
      };
    },
  }),

  getWeeklyExpectation: defineAction({
    description:
      "Returns 方法6・週期望值預測 for the 成績 page: for each trailing window (the method's two window-length parameters, 60 sessions ≈ 3 months and 120 sessions ≈ 6 months by default) the mean weekly change of the TAIEX (TWSE FMTQIK history, 14 months) as the expected change for next week, the up/down/flat call under the method's flat-band parameter (±0.3% by default), a weekly backtest replaying the same rule over history (binary + three-way hit rates with the fixed-up and previous-week control groups), and every locked record in weekly_predictions (both windows, newest first) with grading outcomes. The two windows are computed and scored separately. The computation is durably snapshotted (weekly_expectation_snapshots, scope taiex): when the stored snapshot's as_of covers the latest completed session and its stored parameter fingerprint matches, the stored result is served with no download and no recompute; a newer session or a parameter change recomputes once and overwrites it, and the weekday closing background batch pre-computes it after the close. Unavailable data returns null fields, never invented numbers.",
    request: z.object({}),
    response: weeklyExpectationResponse,
    async handler(ctx): Promise<z.infer<typeof weeklyExpectationResponse>> {
      const db = ctx.db<typeof schema>();
      const allParams = await loadMethodParams(ctx);
      let comp: WeeklyComputation = {
        asOf: null,
        targetWeekEnd: null,
        flatBand: allParams.weekly.flatBand ?? FLAT_BAND,
        windows: [],
      };
      let ok = true;
      let message = "週期望值試算完成";
      try {
        comp = await taiexWeeklyData(ctx, allParams.weekly);
        if (comp.windows.length === 0) {
          ok = false;
          message = "大盤歷史資料不足或來源暫時無回應，週期望值待更新。";
        }
      } catch (err) {
        ok = false;
        message = `週期望值試算失敗：${err instanceof Error ? err.message : String(err)}`;
      }
      const lockRows = await db
        .select()
        .from(schema.weeklyPredictions)
        .orderBy(desc(schema.weeklyPredictions.targetWeekEnd));
      const locks: z.infer<typeof weeklyLockOut>[] = lockRows.map((r) => ({
        id: r.id,
        targetWeekEnd: r.targetWeekEnd,
        windowDays: r.windowDays,
        expectedPct: r.expectedPct,
        direction: r.direction,
        basis: r.basis,
        flatBand: r.flatBand,
        actualChangePct: r.actualChangePct,
        outcome: r.outcome,
      }));
      return {
        ok,
        message,
        asOf: comp.asOf,
        targetWeekEnd: comp.targetWeekEnd,
        flatBand: comp.flatBand,
        windows: comp.windows,
        locks,
      };
    },
  }),

  getStockWeeklyExpectations: defineAction({
    description:
      "Returns 方法6・週期望值預測 applied per stock for the watchlist stocks (the 觀察名單 and 持股 pages): each stock's own daily closes are grouped into Friday-close weeks and, for the method's two windows (60 sessions ≈ 3 months and 120 sessions ≈ 6 months by default), the mean weekly change is that stock's expected change for next week, called 偏漲/偏跌/持平 under the method's flat band (±0.3% by default) — the same rule, windows and band as the TAIEX weekly track, with no locking and no grading, and it never writes to weekly_predictions. Closes come from a whole-market daily-table scan reaching about 132 sessions back (TWSE MI_INDEX + TPEx daily tables, one fetch per day for all stocks); the scan keeps partial progress across calls under a per-call time budget, so a window whose covered history yields fewer than 4 weekly changes honestly reports null expectedPct （資料不足） instead of a fabricated number. Completed results are durably snapshotted (weekly_expectation_snapshots, scope tw_stocks): when the stored snapshot's as_of covers the latest session and its stored parameter fingerprint matches, the stored payload is served with no scan and no recompute; a newer session or a parameter change recomputes once and overwrites it, and the weekday closing / boards background batches pre-compute it after the close.",
    request: z.object({}),
    response: stockWeeklyResponse,
    async handler(ctx): Promise<z.infer<typeof stockWeeklyResponse>> {
      const allParams = await loadMethodParams(ctx);
      return stockWeeklyData(ctx, allParams.weekly);
    },
  }),

  // 觸發方式：排程（managedCronJobs: weekly-expectation-lock，週五收盤後）。UI 未呼叫（P1 盤點，見 docs/action-triggers.md）。
  lockWeeklyPrediction: defineAction({
    description:
      "Weekly lock for 方法6・週期望值預測 (runs Fridays after the close): first grades every still-ungraded weekly_predictions row whose target week has ended — the week's actual change is its last session close vs the prior week's last session close from the TWSE FMTQIK history, graded with each row's lock-time flat-band snapshot (right/wrong/unclear; legacy rows without a snapshot fall back to the current band and are marked in basis) — then locks next week's call, snapshotting the current flat band into each new row, for both windows (60 and 120 sessions) as rows keyed by the target week's Friday. Refuses to lock when the latest completed session's week has not ended yet (Taipei today before that week's Friday) or when the history is more than 14 calendar days stale. Idempotent per (targetWeekEnd, windowDays): re-running replaces that row. Never touches the seven daily methods, their locks, or any other table.",
    request: z.object({}),
    response: lockWeeklyResponse,
    async handler(ctx): Promise<z.infer<typeof lockWeeklyResponse>> {
      const db = ctx.db<typeof schema>();
      const history = await fetchIndexHistory(14);
      const last = history[history.length - 1];
      if (!last || history.length < 130) {
        return {
          ok: false,
          message: "大盤歷史資料不足或來源暫時無回應，本次未鎖定。",
          targetWeekEnd: "",
          graded: 0,
          lockedWindows: [],
        };
      }
      const todayTaipei = taipeiNowParts().today;
      const staleHistory = historyFreshnessError(last.date, todayTaipei);
      if (staleHistory) {
        return {
          ok: false,
          message: staleHistory,
          targetWeekEnd: "",
          graded: 0,
          lockedWindows: [],
        };
      }
      const weeks = buildWeeks(history);
      const lastWeek = weeks[weeks.length - 1];
      if (!lastWeek) {
        return {
          ok: false,
          message: "大盤歷史資料不足，本次未鎖定。",
          targetWeekEnd: "",
          graded: 0,
          lockedWindows: [],
        };
      }
      const byFriday = new Map(weeks.map((w) => [w.friday, w]));
      const now = new Date();
      const allParams = await loadMethodParams(ctx);
      const weeklyBand = allParams.weekly.flatBand ?? FLAT_BAND;

      // 1) Grade ungraded locks whose target week has fully ended:
      // the target week's Friday must be on or before the latest
      // completed week's Friday, and its actual change must exist.
      // Grading uses each row's LOCK-TIME flat-band snapshot
      // (flat_band, written when the call was locked), so a later
      // parameter change never flips a locked week's outcome.
      // Legacy rows locked before the snapshot existed (flat_band
      // null) fall back to the current band and are marked as such
      // in basis.
      let graded = 0;
      const pending = await db
        .select()
        .from(schema.weeklyPredictions)
        .where(isNull(schema.weeklyPredictions.outcome));
      for (const row of pending) {
        if (row.targetWeekEnd > lastWeek.friday) continue;
        const wk = byFriday.get(row.targetWeekEnd);
        if (!wk || wk.changePct == null) continue;
        const call =
          row.direction === "up" || row.direction === "down"
            ? row.direction
            : "flat";
        const gradeBand = row.flatBand ?? weeklyBand;
        const legacyNote =
          row.flatBand == null && !row.basis.includes("未存快照")
            ? `（驗收持平帶 ±${weeklyBand}%：鎖定時未存快照，以驗收當下參數判定）`
            : "";
        await db
          .update(schema.weeklyPredictions)
          .set({
            actualChangePct: wk.changePct,
            outcome: gradeOutcomeBand(call, wk.changePct, gradeBand),
            ...(legacyNote ? { basis: `${row.basis}${legacyNote}` } : {}),
            updatedAt: now,
          })
          .where(eq(schema.weeklyPredictions.id, row.id));
        graded += 1;
      }

      // 2) Lock next week's call — only once the latest session's
      // week has ended (the Friday lock runs after Friday's close;
      // a mid-week run must not lock a half-finished week).
      if (todayTaipei < lastWeek.friday) {
        return {
          ok: true,
          message: `本週尚未結束（最新交易日 ${last.date}），不鎖定下週預測；本次驗收 ${graded} 筆。`,
          targetWeekEnd: "",
          graded,
          lockedWindows: [],
        };
      }
      const comp = await computeWeeklyExpectation(
        allParams.weekly,
        history,
      ).catch(() => null);
      const targetWeekEnd = addDaysIso(lastWeek.friday, 7);
      if (!comp || comp.asOf !== last.date || comp.windows.length === 0) {
        return {
          ok: false,
          message: "週期望值試算未完成，本次未鎖定。",
          targetWeekEnd,
          graded,
          lockedWindows: [],
        };
      }
      const lockedWindows: number[] = [];
      for (const w of comp.windows) {
        if (w.expectedPct == null || w.direction == null) continue;
        const basis = `${w.label}（近 ${w.windowDays} 個交易日・${w.weeksUsed} 週）平均週漲幅 ${w.expectedPct >= 0 ? "+" : ""}${w.expectedPct.toFixed(2)}% → ${w.direction === "up" ? "偏漲" : w.direction === "down" ? "偏跌" : "持平"}（±${weeklyBand}% 持平帶）`;
        // Upsert on the (target_week_end, window_days) unique
        // index; the set excludes the grading fields
        // (actualChangePct / outcome) so a re-lock never erases a
        // graded week. flatBand snapshots the band this call was
        // made under; on re-lock it refreshes only while the row
        // is still ungraded, so a graded row keeps the band its
        // outcome was judged with.
        await db
          .insert(schema.weeklyPredictions)
          .values({
            targetWeekEnd,
            windowDays: w.windowDays,
            expectedPct: w.expectedPct,
            direction: w.direction,
            basis,
            flatBand: weeklyBand,
          })
          .onConflictDoUpdate({
            target: [
              schema.weeklyPredictions.targetWeekEnd,
              schema.weeklyPredictions.windowDays,
            ],
            set: {
              expectedPct: w.expectedPct,
              direction: w.direction,
              basis,
              flatBand: sql`case when ${schema.weeklyPredictions.outcome} is null then ${weeklyBand} else ${schema.weeklyPredictions.flatBand} end`,
              updatedAt: now,
            },
          });
        // Lock-time input snapshot: the week-end closes and weekly
        // changes inside this window — the exact series the mean
        // weekly change was averaged over.
        const endIndex = history.length - 1;
        const startIndex = endIndex - w.windowDays + 1;
        await savePredictionSnapshot(ctx, {
          method: "weekly",
          targetDate: targetWeekEnd,
          kind: "",
          windowDays: w.windowDays,
          asOf: last.date,
          probability: w.expectedPct,
          direction: w.direction,
          payload: {
            params: allParams.weekly,
            windowDays: w.windowDays,
            weeksUsed: w.weeksUsed,
            expectedPct: w.expectedPct,
            weeklySeries: weeks
              .filter(
                (wk) => wk.lastIndex >= startIndex && wk.lastIndex <= endIndex,
              )
              .map((wk) => ({
                friday: wk.friday,
                lastDate: wk.lastDate,
                close: wk.close,
                changePct: wk.changePct,
              })),
          },
        });
        lockedWindows.push(w.windowDays);
      }
      return {
        ok: lockedWindows.length > 0,
        message:
          lockedWindows.length > 0
            ? `已鎖定下週（目標週五 ${targetWeekEnd}）：${lockedWindows.map((d) => weeklyWindowLabel(d)).join("、")}窗口；本次驗收 ${graded} 筆。`
            : "本次沒有任何窗口成功鎖定（資料不足）。",
        targetWeekEnd,
        graded,
        lockedWindows,
      };
    },
  }),

  getPredictionSnapshots: defineAction({
    description:
      "Returns the lock-time input snapshots' summaries for the 成績 page's 快照 section: one row per stored snapshot (method, target date, lock kind, weekly window, input as-of date, the locked probability/direction and the payload's byte size), newest target first. Snapshots exist only for locks made since the snapshot feature landed — earlier locks keep their summary rows only and are never backfilled. Payloads are fetched one at a time via getPredictionSnapshot. Read-only.",
    request: z.object({
      method: z
        .enum(["gp", "mantra", "tech", "arima", "lstm", "hht", "weekly", "bbands"])
        .nullable()
        .optional(),
      limit: z.number().int().min(1).max(200).default(60),
    }),
    response: predictionSnapshotsResponse,
    async handler(
      ctx,
      args,
    ): Promise<z.infer<typeof predictionSnapshotsResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.predictionSnapshots)
        .where(
          args.method
            ? eq(schema.predictionSnapshots.method, args.method)
            : undefined,
        )
        .orderBy(
          desc(schema.predictionSnapshots.targetDate),
          desc(schema.predictionSnapshots.id),
        )
        .limit(args.limit);
      return {
        ok: true,
        snapshots: rows.map((r) => ({
          id: r.id,
          method: r.method,
          targetDate: r.targetDate,
          kind: r.kind,
          // Stored -1 is the "no window" sentinel (see
          // savePredictionSnapshot); the API keeps presenting null.
          windowDays: r.windowDays === -1 ? null : r.windowDays,
          asOf: r.asOf,
          probability: r.probability,
          direction: r.direction,
          payloadBytes: new TextEncoder().encode(r.payload).length,
          createdAt: r.createdAt.toISOString(),
        })),
      };
    },
  }),

  getPredictionSnapshot: defineAction({
    description:
      "Returns one lock-time input snapshot in full, including its JSON payload (the complete inputs stored at lock time: per-method series, votes, signals, exogenous values or IMF components, plus the parameters in force). Returns snapshot=null for an unknown id. Read-only.",
    request: z.object({ id: z.number().int().positive() }),
    response: predictionSnapshotDetailResponse,
    async handler(
      ctx,
      args,
    ): Promise<z.infer<typeof predictionSnapshotDetailResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.predictionSnapshots)
        .where(eq(schema.predictionSnapshots.id, args.id))
        .limit(1);
      const r = rows[0];
      return {
        ok: true,
        snapshot: r
          ? {
              id: r.id,
              method: r.method,
              targetDate: r.targetDate,
              kind: r.kind,
              windowDays: r.windowDays === -1 ? null : r.windowDays,
              asOf: r.asOf,
              probability: r.probability,
              direction: r.direction,
              payload: r.payload,
              createdAt: r.createdAt.toISOString(),
            }
          : null,
      };
    },
  }),

  getMethodParams: defineAction({
    description:
      "Returns the 成績 page's parameter panels for all six prediction methods: each method's parameter definitions (label, allowed range, step, default), its currently active values (stored in method_params, defaults when never changed), any pending optimizer proposal awaiting approval, the graded locked-days count behind the optimizer's 20-day guard, the latest optimizer run note, and the method's recent parameter-change log (manual edits, auto-applied optimizations, proposals, approvals, rejections). Read-only.",
    request: z.object({}),
    response: methodParamsResponse,
    async handler(ctx): Promise<z.infer<typeof methodParamsResponse>> {
      const db = ctx.db<typeof schema>();
      const all = await loadMethodParams(ctx);
      const locked = await countLockedDays(ctx);
      const rows = await db.select().from(schema.methodParams);
      const logRows = await db
        .select()
        .from(schema.methodParamLog)
        .orderBy(desc(schema.methodParamLog.id))
        .limit(120);
      const methods: z.infer<typeof methodParamsEntryOut>[] = METHOD_KEYS.map(
        (m) => {
          const def = METHOD_PARAM_DEFS[m];
          const row = rows.find((r) => r.method === m);
          const pendingRaw = row
            ? parseParamsJson(row.pendingParams)
            : null;
          const pending =
            row?.pendingParams && pendingRaw
              ? {
                  params: sanitizeMethodParams(m, pendingRaw),
                  note: row.pendingNote,
                  createdAt: row.pendingAt
                    ? row.pendingAt.toISOString()
                    : "",
                }
              : null;
          const log: z.infer<typeof methodParamLogOut>[] = logRows
            .filter((l) => l.method === m)
            .slice(0, 8)
            .map((l) => ({
              id: l.id,
              source: l.source,
              note: l.note,
              before: sanitizeMethodParams(m, parseParamsJson(l.before)),
              after: sanitizeMethodParams(m, parseParamsJson(l.after)),
              createdAt: l.createdAt.toISOString(),
            }));
          return {
            method: m,
            label: def.label,
            note: def.note,
            defs: def.defs,
            current: all[m],
            pending,
            lockedDays: locked[m],
            guardMet: locked[m] >= LOCKED_DAYS_GUARD,
            lastRunNote: row?.lastRunNote ?? "",
            lastRunAt: row?.lastRunAt
              ? row.lastRunAt.toISOString()
              : null,
            log,
          };
        },
      );
      return { ok: true, message: "參數已載入", methods };
    },
  }),

  updateMethodParams: defineAction({
    description:
      "Manually sets one prediction method's parameters from the 成績 page panel. Values are validated against the method's declared ranges and snapped to its steps server-side (the same sanitize the reader uses); unknown keys are dropped. Saving clears any pending optimizer proposal for that method (the manual values supersede it) and writes a 'manual' row to the parameter-change log. Only future trials, locks and backtest replays use the new values — stored prediction records and grades are never rewritten.",
    request: z.object({
      method: z.enum(["gp", "mantra", "tech", "arima", "lstm", "weekly", "hht", "bbands"]),
      params: z.record(z.string(), z.number()),
    }),
    response: methodParamWriteResponse,
    async handler(
      ctx,
      args,
    ): Promise<z.infer<typeof methodParamWriteResponse>> {
      const method = args.method as MethodKey;
      const db = ctx.db<typeof schema>();
      const all = await loadMethodParams(ctx);
      const before = all[method];
      const next = sanitizeMethodParams(method, args.params);
      // Capture the pre-change pending fields so a failed log
      // write can compensate the patch back exactly (see
      // patchMethodParamsWithLog).
      const beforeRows = await db
        .select()
        .from(schema.methodParams)
        .where(eq(schema.methodParams.method, method))
        .limit(1);
      const beforeRow = beforeRows[0];
      await patchMethodParamsWithLog(
        ctx,
        method,
        {
          params: JSON.stringify(next),
          pendingParams: null,
          pendingNote: "",
          pendingAt: null,
        },
        {
          params: JSON.stringify(before),
          pendingParams: beforeRow?.pendingParams ?? null,
          pendingNote: beforeRow?.pendingNote ?? "",
          pendingAt: beforeRow?.pendingAt ?? null,
        },
        {
          source: "manual",
          before,
          after: next,
          note: "成績頁手動調整參數",
        },
      );
      ctx.invalidateQueries();
      return {
        ok: true,
        message: `${METHOD_PARAM_DEFS[method].label}參數已儲存，之後的試算、鎖定與回測會改用新參數（既有紀錄不重算）。`,
      };
    },
  }),

  resolveMethodParamPending: defineAction({
    description:
      "Approves or rejects a pending optimizer proposal for one method. Approving writes the proposed parameters as the active set (logged as 'approve'); rejecting discards the proposal and keeps the current parameters (logged as 'reject'). Either way the pending proposal is cleared.",
    request: z.object({
      method: z.enum(["gp", "mantra", "tech", "arima", "lstm", "weekly", "hht", "bbands"]),
      approve: z.boolean(),
    }),
    response: methodParamWriteResponse,
    async handler(
      ctx,
      args,
    ): Promise<z.infer<typeof methodParamWriteResponse>> {
      const method = args.method as MethodKey;
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.methodParams)
        .where(eq(schema.methodParams.method, method))
        .limit(1);
      const row = rows[0];
      const pendingRaw = row ? parseParamsJson(row.pendingParams) : null;
      if (!row?.pendingParams || !pendingRaw) {
        return { ok: false, message: "目前沒有待確認的自動調整提案。" };
      }
      const proposal = sanitizeMethodParams(method, pendingRaw);
      const all = await loadMethodParams(ctx);
      const before = all[method];
      if (args.approve) {
        // Patch + log as one unit: if the log cannot be written
        // the patch (including the cleared pending proposal) is
        // compensated back, so the proposal stays approvable
        // instead of vanishing without a record.
        await patchMethodParamsWithLog(
          ctx,
          method,
          {
            params: JSON.stringify(proposal),
            pendingParams: null,
            pendingNote: "",
            pendingAt: null,
          },
          {
            params: JSON.stringify(before),
            pendingParams: row.pendingParams,
            pendingNote: row.pendingNote,
            pendingAt: row.pendingAt,
          },
          {
            source: "approve",
            before,
            after: proposal,
            note: row.pendingNote || "核准自動優化提案",
          },
        );
        ctx.invalidateQueries();
        return {
          ok: true,
          message: `${METHOD_PARAM_DEFS[method].label}已套用待確認的參數調整。`,
        };
      }
      await patchMethodParamsWithLog(
        ctx,
        method,
        {
          pendingParams: null,
          pendingNote: "",
          pendingAt: null,
        },
        {
          pendingParams: row.pendingParams,
          pendingNote: row.pendingNote,
          pendingAt: row.pendingAt,
        },
        {
          source: "reject",
          before,
          after: proposal,
          note: row.pendingNote || "駁回自動優化提案",
        },
      );
      ctx.invalidateQueries();
      return {
        ok: true,
        message: `${METHOD_PARAM_DEFS[method].label}的待確認提案已駁回，參數維持不變。`,
      };
    },
  }),

  runParamOptimization: defineAction({
    description:
      "Runs the parameter auto-optimizer for the six prediction methods (also scheduled weekly). For each replayable method it grid-searches parameter combinations on historical replays, choosing on the first 60% of the window and requiring the winner to beat the CURRENT parameters on the remaining 40% (walk-forward validation against overfitting). Guards: a method with fewer than 20 graded locked trading days is never changed; a winning move that is large (any parameter travelling >= 25% of its range, or summed normalized distance >= 0.5) is stored as a pending proposal for the user to approve on the 成績 page, while a small validated move applies immediately — both are written to the parameter-change log with the walk-forward evidence. 方法5 (LSTM / AI) cannot be replayed and is always reported as skipped (manual tuning only). Returns one status line per method; every run also refreshes each method's last-run note shown on its panel.",
    request: z.object({}),
    response: optimizeResponse,
    async handler(ctx): Promise<z.infer<typeof optimizeResponse>> {
      const all = await loadMethodParams(ctx);
      const locked = await countLockedDays(ctx);
      const now = new Date();
      const results: z.infer<typeof optimizeResultOut>[] = [];
      const fmtRate = (v: number | null) => (v == null ? "—" : `${v}%`);
      for (const method of METHOD_KEYS) {
        const label = METHOD_PARAM_DEFS[method].label;
        const current = all[method];
        let status: z.infer<typeof optimizeResultOut>["status"] = "nochange";
        let note = "";
        if (method === "lstm") {
          status = "skipped";
          note =
            "AI 序列預測無法回放歷史回測，自動優化不適用；參數僅支援手動調整。";
        } else if (locked[method] < LOCKED_DAYS_GUARD) {
          status = "insufficient";
          note = `鎖定資料 ${locked[method]}/${LOCKED_DAYS_GUARD} 個交易日，未達門檻，本次不調整參數（手動調整不受此限）。`;
        } else {
          let search: OptSearchResult | null = null;
          try {
            if (method === "gp") search = await searchGpParams(current);
            else if (method === "tech") search = await searchTechParams(current);
            else if (method === "arima") search = await searchArimaParams(current);
            else if (method === "weekly") search = await searchWeeklyParams(current);
            else if (method === "mantra") search = await searchMantraParams(ctx, current);
            else if (method === "hht") search = await searchHhtParams(current);
            else if (method === "bbands") search = await searchBbandsParams(current);
          } catch {
            search = null;
          }
          if (!search) {
            status = "nochange";
            note = "歷史資料不足或來源暫時無回應，本次未搜尋參數。";
          } else if (
            search.validCandRate == null ||
            search.validCurrRate == null ||
            search.validCandTotal < 10
          ) {
            status = "nochange";
            note = `walk-forward 驗證段的方向樣本不足（候補 ${search.validCandTotal} 筆），本次不調整。`;
          } else if (search.validCandRate <= search.validCurrRate) {
            status = "nochange";
            note = `walk-forward 驗證未通過：候補參數在驗證段二元命中率 ${fmtRate(search.validCandRate)}（${search.validCandTotal} 筆）未優於現行 ${fmtRate(search.validCurrRate)}（${search.validCurrTotal} 筆），維持現行參數（選參段候補 ${fmtRate(search.selectRate)}；${search.detail}）。`;
          } else {
            const evidence = `walk-forward 驗證通過：選參段候補二元命中率 ${fmtRate(search.selectRate)}；驗證段候補 ${fmtRate(search.validCandRate)}（${search.validCandTotal} 筆）優於現行 ${fmtRate(search.validCurrRate)}（${search.validCurrTotal} 筆）；${search.detail}。`;
            const move = paramMoveSize(method, current, search.candidate);
            const sameParams =
              paramsFingerprint(current) ===
              paramsFingerprint(search.candidate);
            if (sameParams) {
              status = "nochange";
              note = `現行參數已是回測最佳組合，無需調整（${evidence}）`;
            } else if (move.large) {
              status = "pending";
              note = `${evidence}變動幅度較大（正規化距離 ${move.total.toFixed(2)}），已列為待確認提案，未自動套用。`;
              await patchMethodParamsRow(ctx, method, {
                pendingParams: JSON.stringify(search.candidate),
                pendingNote: note,
                pendingAt: now,
              });
              await logMethodParamChange(
                ctx,
                method,
                "pending",
                current,
                search.candidate,
                note,
              );
            } else {
              status = "applied";
              note = `${evidence}變動幅度小，已自動套用並留紀錄。`;
              await patchMethodParamsRow(ctx, method, {
                params: JSON.stringify(search.candidate),
                pendingParams: null,
                pendingNote: "",
                pendingAt: null,
              });
              await logMethodParamChange(
                ctx,
                method,
                "auto",
                current,
                search.candidate,
                note,
              );
            }
          }
        }
        await patchMethodParamsRow(ctx, method, {
          lastRunNote: note,
          lastRunAt: now,
        });
        results.push({ method, status, note: `${label}：${note}` });
      }
      ctx.invalidateQueries();
      const changed = results.filter(
        (r) => r.status === "applied" || r.status === "pending",
      ).length;
      return {
        ok: true,
        message:
          changed > 0
            ? `自動優化完成：${changed} 種方法有參數調整（見各方法面板）。`
            : "自動優化完成：本次沒有參數被調整（原因見各方法面板的最新檢查結果）。",
        results,
      };
    },
  }),

  // 觸發方式：one-shot（2026-12-01 預鎖事故資料品質修復）。UI 未呼叫（P1 盤點，見 docs/action-triggers.md）。
  flagStaleMethodLocks: defineAction({
    description:
      "One-time data-quality repair for the 2026-12-01 preliminary incident: the tech and arima preliminary rows for target 2026-12-01 were locked from a TAIEX series truncated at 2026-10-30 (the November FMTQIK table failed inside the trials' parallel fetch) plus that date's international closes, while the same run's own history and the LSTM row were correct. This action flags exactly those rows — matched by date, kind and method, plus stored evidence of the stale input: the tech row's detail cites the 2026-10-30 international closes verbatim, and the arima row's implied base close (forecastClose / (1 + forecastChangePct)) sits ~10% above the actual 2026-11-30 close in index_history, which no fresh lock can do (a fresh ARIMAX forecast anchors on the latest close). Flagged rows get data_quality='stale_input' and an annotation appended to the basis; they keep their original probability / direction / detail verbatim, are never graded, never overwritten by a re-lock, and are excluded from every hit-rate tally on the 成績 page. Idempotent: rows already flagged (or no longer matching the evidence) are left untouched.",
    request: z.object({}),
    response: flagStaleResponse,
    async handler(ctx): Promise<z.infer<typeof flagStaleResponse>> {
      const db = ctx.db<typeof schema>();
      const candidates = await db
        .select()
        .from(schema.methodPredictions)
        .where(eq(schema.methodPredictions.date, "2026-12-01"));
      // The actual latest close before the target session, from the
      // durable index cache — the anchor every fresh lock must use.
      const anchorRows = await db
        .select()
        .from(schema.indexHistory)
        .where(eq(schema.indexHistory.date, "2026-11-30"));
      const anchorClose = anchorRows[0]?.close ?? null;
      const now = new Date();
      let flagged = 0;
      for (const row of candidates) {
        if (
          row.kind !== "preliminary" ||
          (row.method !== "tech" && row.method !== "arima") ||
          row.dataQuality != null ||
          row.outcome != null
        ) {
          continue;
        }
        let staleEvidence = row.detail.includes("2026-10-30");
        if (!staleEvidence && anchorClose != null) {
          try {
            const d = JSON.parse(row.detail) as {
              forecastClose?: number;
              forecastChangePct?: number;
            };
            if (
              typeof d.forecastClose === "number" &&
              typeof d.forecastChangePct === "number" &&
              d.forecastChangePct > -100
            ) {
              const impliedBase =
                d.forecastClose / (1 + d.forecastChangePct / 100);
              staleEvidence =
                Math.abs(impliedBase - anchorClose) / anchorClose > 0.02;
            }
          } catch {
            staleEvidence = false;
          }
        }
        if (!staleEvidence) continue;
        await db
          .update(schema.methodPredictions)
          .set({
            dataQuality: "stale_input",
            basis:
              row.basis +
              "【資料品質異常：本列鎖定時誤用截斷至 2026-10-30 的舊加權序列與當日國際收盤，已標註排除、不驗收、不計入命中率；原始紀錄保留】",
            updatedAt: now,
          })
          .where(eq(schema.methodPredictions.id, row.id));
        flagged += 1;
      }
      if (flagged > 0) ctx.invalidateQueries();
      return {
        ok: true,
        message:
          flagged > 0
            ? `已標註 ${flagged} 筆資料品質異常（2026-12-01 初估・方法3／4）：不驗收、不計入命中率，原始紀錄保留。`
            : "沒有符合條件的未標註列（已標註或證據不符），未做任何變更。",
        flagged,
      };
    },
  }),

  getMantraBacktest: defineAction({
    description:
      "Returns the latest stored 方法2 mantra historical backtest snapshot: the 8 mantras replayed over the TWSE TAIEX daily OHLC history (1999-01-05, the exchange's floor, to the latest completed session), with per-mantra appearances and right / wrong / unclear counts plus hit rate, the exact daily-OHLC approximation rule used per mantra, and the covered range / session count / month coverage. Returns snapshot=null until refreshMantraBacktest has run; never fabricates numbers.",
    request: z.object({}),
    response: mantraBacktestResponse,
    handler: async (
      ctx,
    ): Promise<z.infer<typeof mantraBacktestResponse>> =>
      loadMantraBacktest(ctx),
  }),

  refreshMantraBacktest: defineAction({
    description:
      "Recomputes the 方法2 mantra historical backtest from scratch: fetches the TWSE 發行量加權股價指數歷史資料 monthly tables (daily index open/high/low/close) from 1999-01 through the current month, replays the 8 mantras' disclosed daily-OHLC approximation rules day by day (09:05 -> open, afternoon -> close move, 13:20 -> close, surges/plunges -> high/low; the big-move and sideways thresholds are the method's current parameters, ±1% / ±0.3% by default, and the parameters used are stored in the snapshot), and stores the aggregate counts as a new snapshot row read by getMantraBacktest. Takes a while (300+ monthly fetches); refuses to store anything when fewer than 100 sessions come back.",
    request: z.object({}),
    response: refreshMantraBacktestResponse,
    async handler(
      ctx,
    ): Promise<z.infer<typeof refreshMantraBacktestResponse>> {
      if (mantraBacktestInFlight) {
        return {
          ok: false,
          message: "回測計算已在進行中，請稍候再讀取結果。",
          fromDate: null,
          toDate: null,
          sessions: 0,
        };
      }
      mantraBacktestInFlight = true;
      try {
        const result = await computeAndStoreMantraBacktest(ctx);
        if (result.ok) ctx.invalidateQueries();
        return result;
      } finally {
        mantraBacktestInFlight = false;
      }
    },
  }),
} satisfies ActionsModule;
