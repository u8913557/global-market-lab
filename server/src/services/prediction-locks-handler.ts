// services/prediction-locks-handler — 胖 handler 下沉（P2）：
// 自架扁平 routes 的 handler 本體逐字搬移至此，route 只留
// description + request schema 引用 + 一行委派（action 名與順序不變）。
import { type Ctx } from "../runtime";
import {
  z,
} from "../runtime";
import {
  lockPredictionResponse,
} from "../focus-market";
import * as schema from "../schema";
import {
  eq,
  isNull,
  sql,
} from "drizzle-orm";
import {
  computeMethodTrials,
} from "../market-method-trials";
import {
  computePredictionPreview,
} from "../market-prediction-preview";
import {
  computeWeeklyExpectation,
} from "../market-weekly-outlook";
import {
  fetchIndexHistory,
} from "../market-index-history";
import {
  loadSharedMarketSnapshot,
} from "../market-market-snapshot";
import {
  addDaysIso,
  buildWeeks,
  computeIndicatorSeries,
  emdDecompose,
  fmtNum,
  fmtSignedPct,
  gradeOutcome,
  gradeOutcomeBand,
  weeklyWindowLabel,
} from "../shared-prediction-engine";
import {
  FLAT_BAND,
  callOf,
  loadMethodParams,
} from "../shared-model-params";
import {
  taipeiNowParts,
} from "../shared-market-runtime";
import {
  historyFreshnessError,
} from "../market-runtime";
import {
  canLock,
  nextSessionDate,
} from "../trading-calendar";
import {
  computeLstmForecast,
  lockMethodsResponse,
  lockWeeklyResponse,
  savePredictionSnapshot,
  snapshotIndexSeries,
} from "../prediction-engine";

export const lockMethodPredictionsRequest = z.object({
      kind: z.enum(["preliminary", "final"]).default("final"),
      scheduledTargetDate: z.iso.date().optional(),
      methods: z.array(z.enum(["tech","arima","hht","bbands","lstm"])).optional(),
    });

export async function handleLockMethodPredictions(ctx: Ctx, args: z.infer<typeof lockMethodPredictionsRequest>): Promise<z.infer<typeof lockMethodsResponse>> {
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
    }

export const lockPredictionRequest = z.object({
      kind: z.enum(["preliminary", "final"]).default("final"),
      scheduledTargetDate: z.iso.date().optional(),
    });

export async function handleLockPrediction(ctx: Ctx, args: z.infer<typeof lockPredictionRequest>): Promise<z.infer<typeof lockPredictionResponse>> {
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
    }

export const lockWeeklyPredictionRequest = z.object({});

export async function handleLockWeeklyPrediction(ctx: Ctx, _args: z.infer<typeof lockWeeklyPredictionRequest>): Promise<z.infer<typeof lockWeeklyResponse>> {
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
    }
