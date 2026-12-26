import {
  type Ctx,
  z,
} from "./runtime";
import { DIRECTION_DOWN_THRESHOLD, DIRECTION_UP_THRESHOLD } from "./shared/constants";
import {
  type MethodKey,
} from "./strategy-registry";
import * as schema from "./schema";
import {
  METHOD_PARAM_DEFS,
  callOfP,
  defaultMethodParams,
  methodParamDefOut,
  methodParamLogOut,
  techProbability,
  type MethodParams,
  type TechSubParams,
} from "./shared-model-params";
import {
  and,
  eq,
  isNotNull,
  isNull,
} from "drizzle-orm";
import {
  ensurePortfolioState,
} from "./shared-market-runtime";
import {
  INDEX_HISTORY_MIN_MONTH_COVERAGE,
  INTL_VOTE_BAND,
  bandClass,
  bbandsCallFor,
  buildExogByIndex,
  buildWeeks,
  computeIndicatorSeries,
  computeMantraBacktest,
  fitArima,
  gradeOutcome,
  gradeOutcomeBand,
  hhtAnalyze,
  intlVotes,
  techCallOf,
  techVotes,
  type IndicatorSet,
  type MantraBacktestRow,
  weeklyExpectation,
} from "./shared-prediction-engine";
import { fetchIndexHistory } from "./market-index-history";
import { fetchIndexOhlcHistory } from "./market-weekly-outlook";
import { loadSharedMarketSnapshot } from "./market-market-snapshot";

type MethodParamsPatch = Partial<{
  params: string;
  pendingParams: string | null;
  pendingNote: string;
  pendingAt: Date | null;
  lastRunNote: string;
  lastRunAt: Date | null;
}>;

/** Upsert the method_params row for one method (creating it from the
 *  defaults on first write) and apply the given field patch. One
 *  statement claiming the method primary key — no select-then-write
 *  window in which a concurrent first write could collide (there is
 *  no db.transaction in this runtime; single-statement upserts on a
 *  unique key are the atomic unit). */
export async function patchMethodParamsRow(
  ctx: Ctx,
  method: MethodKey,
  patch: MethodParamsPatch,
): Promise<void> {
  const db = ctx.db<typeof schema>();
  const now = new Date();
  await db
    .insert(schema.methodParams)
    .values({
      method,
      params: JSON.stringify(defaultMethodParams(method)),
      pendingParams: null,
      pendingNote: "",
      pendingAt: null,
      lastRunNote: "",
      lastRunAt: null,
      ...patch,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: schema.methodParams.method,
      set: { ...patch, updatedAt: now },
    });
}

export async function logMethodParamChange(
  ctx: Ctx,
  method: MethodKey,
  source: "manual" | "auto" | "pending" | "approve" | "reject",
  before: MethodParams,
  after: MethodParams,
  note: string,
): Promise<void> {
  const db = ctx.db<typeof schema>();
  await db
    .insert(schema.methodParamLog)
    .values({
      method,
      source,
      before: JSON.stringify(before),
      after: JSON.stringify(after),
      note,
    })
    // 防重（migration 0053）：patchMethodParamsWithLog 重試時，
    // 若第一筆其實已落地，第二筆命中唯一鍵衝突直接跳過，
    // 視為成功、不觸發補償。
    .onConflictDoNothing({
      target: [
        schema.methodParamLog.method,
        schema.methodParamLog.source,
        schema.methodParamLog.before,
        schema.methodParamLog.after,
        schema.methodParamLog.note,
      ],
    });
}

/** Patch method_params AND write its change-log row as one unit
 *  (no db.transaction available): the patch lands first, then the
 *  log insert is retried once; if the log still cannot be written,
 *  the patch is compensated back to `revertPatch` (the pre-change
 *  field values the caller captured) so the parameter change and
 *  its log row never diverge silently, and the failure is thrown
 *  for the caller to surface. If even the compensation fails, the
 *  thrown message says so explicitly — the params then hold the
 *  new values without a log row and a manual re-save is needed to
 *  leave a record. A log insert that actually landed but reported
 *  an error hits the (method, source, before, after, note) unique
 *  index on the retry and is skipped via onConflictDoNothing
 *  (migration 0053), so no duplicate row is written. */
export async function patchMethodParamsWithLog(
  ctx: Ctx,
  method: MethodKey,
  patch: MethodParamsPatch,
  revertPatch: MethodParamsPatch,
  log: {
    source: "manual" | "auto" | "pending" | "approve" | "reject";
    before: MethodParams;
    after: MethodParams;
    note: string;
  },
): Promise<void> {
  await patchMethodParamsRow(ctx, method, patch);
  try {
    await logMethodParamChange(
      ctx,
      method,
      log.source,
      log.before,
      log.after,
      log.note,
    );
  } catch (firstErr) {
    try {
      await logMethodParamChange(
        ctx,
        method,
        log.source,
        log.before,
        log.after,
        log.note,
      );
    } catch {
      const logMsg =
        firstErr instanceof Error ? firstErr.message : String(firstErr);
      try {
        await patchMethodParamsRow(ctx, method, revertPatch);
      } catch (revertErr) {
        throw new Error(
          `${METHOD_PARAM_DEFS[method].label}參數已寫入，但參數變更紀錄寫入失敗（${logMsg}），且回復原參數亦失敗（${revertErr instanceof Error ? revertErr.message : String(revertErr)}）：目前參數為新值但無變更紀錄，請重新儲存一次參數以補紀錄。`,
        );
      }
      throw new Error(
        `${METHOD_PARAM_DEFS[method].label}參數變更紀錄寫入失敗（${logMsg}），參數已回復為變更前的值，本次調整未生效，請再試一次。`,
      );
    }
  }
}

/** Graded locked evidence per method, in trading days: distinct
 *  graded final-lock dates for the daily tracks, graded mantra
 *  record days for 方法2， and graded weekly locks × 5 sessions for
 *  方法6. The optimizer's 20-day guard reads this. */
export async function countLockedDays(
  ctx: Ctx,
): Promise<Record<MethodKey, number>> {
  const db = ctx.db<typeof schema>();
  const gpRows = await db
    .select()
    .from(schema.marketPredictions)
    .where(
      and(
        eq(schema.marketPredictions.kind, "final"),
        isNotNull(schema.marketPredictions.outcome),
      ),
    );
  const mpRows = await db
    .select()
    .from(schema.methodPredictions)
    .where(
      and(
        eq(schema.methodPredictions.kind, "final"),
        isNotNull(schema.methodPredictions.outcome),
        isNull(schema.methodPredictions.dataQuality),
      ),
    );
  // 方法2 counts graded record days of the CURRENT era only — the
  // 20-day optimizer guard must not be satisfied by another era's
  // history.
  const mantraState = await ensurePortfolioState(ctx);
  const mantraRows = await db
    .select()
    .from(schema.mantraStats)
    .where(eq(schema.mantraStats.era, mantraState.era));
  const weeklyRows = await db
    .select()
    .from(schema.weeklyPredictions)
    .where(isNotNull(schema.weeklyPredictions.outcome));
  const mpCount = (m: string) =>
    new Set(mpRows.filter((r) => r.method === m).map((r) => r.date)).size;
  return {
    gp: new Set(gpRows.map((r) => r.date)).size,
    mantra: new Set(mantraRows.map((r) => r.date)).size,
    tech: mpCount("tech"),
    arima: mpCount("arima"),
    lstm: mpCount("lstm"),
    weekly: weeklyRows.length * 5,
    hht: mpCount("hht"),
    bbands: mpCount("bbands"),
  };
}

export const LOCKED_DAYS_GUARD = 20;

/** Normalized parameter distance: per-parameter travel as a share of
 *  its allowed range. A move is "large" (needs the user's approval)
 *  when any single parameter travels >= 25% of its range or the
 *  summed travel reaches 0.5. */
export function paramMoveSize(
  method: MethodKey,
  a: MethodParams,
  b: MethodParams,
): { total: number; maxSingle: number; large: boolean } {
  let total = 0;
  let maxSingle = 0;
  for (const d of METHOD_PARAM_DEFS[method].defs) {
    const dist =
      Math.abs((a[d.key] ?? d.def) - (b[d.key] ?? d.def)) / (d.max - d.min);
    total += dist;
    if (dist > maxSingle) maxSingle = dist;
  }
  return { total, maxSingle, large: maxSingle >= 0.25 || total >= 0.5 };
}

// --- Optimizer scoring -----------------------------------------------------

type ProbSample = {
  date: string;
  probability: number;
  actualChangePct: number;
};

/** Binary (directional-call) + three-way hit rates of a probability
 *  sample set under explicit call thresholds. The actual side keeps
 *  the shared ±0.3% grading band (gradeOutcome), exactly like the
 *  locked-record grading. */
function scoreProbSamples(
  samples: ProbSample[],
  upThreshold: number,
  downThreshold: number,
): { binaryRate: number | null; binaryTotal: number; threeRate: number | null } {
  let binHits = 0;
  let binTotal = 0;
  let threeHits = 0;
  for (const s of samples) {
    const call = callOfP(s.probability, upThreshold, downThreshold);
    if (gradeOutcome(call, s.actualChangePct) === "right") threeHits += 1;
    if (call !== "flat") {
      binTotal += 1;
      if (
        (call === "up" && s.actualChangePct > 0) ||
        (call === "down" && s.actualChangePct < 0)
      ) {
        binHits += 1;
      }
    }
  }
  const rate = (h: number, t: number) =>
    t > 0 ? Math.round((h / t) * 1000) / 10 : null;
  return {
    binaryRate: rate(binHits, binTotal),
    binaryTotal: binTotal,
    threeRate: rate(threeHits, samples.length),
  };
}

export type OptSearchResult = {
  candidate: MethodParams;
  // Selection-segment score of the candidate (binary hit rate, %).
  selectRate: number | null;
  // Validation-segment binary rates: candidate vs current params.
  validCandRate: number | null;
  validCurrRate: number | null;
  // Directional samples behind the validation rates.
  validCandTotal: number;
  validCurrTotal: number;
  // Extra evidence line for the log note (e.g. three-way rates).
  detail: string;
};

const WF_SPLIT = 0.6;

function splitSamples<T>(samples: T[]): { a: T[]; b: T[] } {
  const cut = Math.max(1, Math.floor(samples.length * WF_SPLIT));
  return { a: samples.slice(0, cut), b: samples.slice(cut) };
}

/** 方法1 search: grid over (baseWindow × momWeight × devWeight) on
 *  ~14 months of FMTQIK history; the call thresholds are tuned in a
 *  second stage over the same selection segment. Adjustment caps
 *  stay at the current values (they bind rarely and searching them
 *  too would multiply the grid). */
export async function searchGpParams(
  current: MethodParams,
): Promise<OptSearchResult | null> {
  const history = await fetchIndexHistory(14);
  if (history.length < 180) return null;
  const sub = (p: MethodParams): TechSubParams => ({
    baseWindow: p.baseWindow ?? 100,
    momWeight: p.momWeight ?? 1.5,
    momCap: p.momCap ?? 6,
    devWeight: p.devWeight ?? 1,
    devCap: p.devCap ?? 5,
  });
  const probsFor = (p: MethodParams): ProbSample[] => {
    const out: ProbSample[] = [];
    for (let i = 130; i < history.length; i++) {
      const day = history[i];
      if (!day) continue;
      out.push({
        date: day.date,
        probability: techProbability(history, i - 1, sub(p)),
        actualChangePct: day.changePct,
      });
    }
    return out;
  };
  const thresholdPairs: Array<[number, number]> = [
    [current.upThreshold ?? DIRECTION_UP_THRESHOLD, current.downThreshold ?? DIRECTION_DOWN_THRESHOLD],
    [55, 45],
    [58, 42],
    [52, 48],
  ];
  const seenPairs = new Set<string>();
  const pairs = thresholdPairs.filter(([u, d]) => {
    const k = `${u}/${d}`;
    if (seenPairs.has(k)) return false;
    seenPairs.add(k);
    return true;
  });
  let best: {
    params: MethodParams;
    aBin: number;
    aThree: number;
    dist: number;
  } | null = null;
  for (const baseWindow of [60, 100, 140]) {
    for (const momWeight of [1.0, 1.5, 2.0]) {
      for (const devWeight of [0.5, 1.0, 1.5]) {
        const combo: MethodParams = {
          ...current,
          baseWindow,
          momWeight,
          devWeight,
        };
        const { a } = splitSamples(probsFor(combo));
        for (const [u, d] of pairs) {
          const s = scoreProbSamples(a, u, d);
          if (s.binaryRate == null) continue;
          const full: MethodParams = { ...combo, upThreshold: u, downThreshold: d };
          const dist = paramMoveSize("gp", current, full).total;
          const better =
            best == null ||
            s.binaryRate > best.aBin ||
            (s.binaryRate === best.aBin &&
              (s.threeRate ?? 0) > best.aThree) ||
            (s.binaryRate === best.aBin &&
              (s.threeRate ?? 0) === best.aThree &&
              dist < best.dist);
          if (better) {
            best = {
              params: full,
              aBin: s.binaryRate,
              aThree: s.threeRate ?? 0,
              dist,
            };
          }
        }
      }
    }
  }
  if (!best) return null;
  const candB = scoreProbSamples(
    splitSamples(probsFor(best.params)).b,
    best.params.upThreshold ?? DIRECTION_UP_THRESHOLD,
    best.params.downThreshold ?? DIRECTION_DOWN_THRESHOLD,
  );
  const currB = scoreProbSamples(
    splitSamples(probsFor(current)).b,
    current.upThreshold ?? DIRECTION_UP_THRESHOLD,
    current.downThreshold ?? DIRECTION_DOWN_THRESHOLD,
  );
  return {
    candidate: best.params,
    selectRate: best.aBin,
    validCandRate: candB.binaryRate,
    validCurrRate: currB.binaryRate,
    validCandTotal: candB.binaryTotal,
    validCurrTotal: currB.binaryTotal,
    detail: `選參段三向命中率 ${best.aThree}%`,
  };
}

/** 方法3 search: grid over (ppPerVote × RSI pair × intlBand) on the
 *  7-month history with the same indicator series and international
 *  votes the live trial uses; thresholds tuned in stage two. The
 *  Bollinger %B threshold stays at its current value. */
export async function searchTechParams(
  current: MethodParams,
): Promise<OptSearchResult | null> {
  const market = await loadSharedMarketSnapshot();
  const history = market.indexHistory;
  if (history.length < 110) return null;
  const closes = history.map((h) => h.close);
  const series = computeIndicatorSeries(closes);
  const intl = market.intl;
  type Row = {
    date: string;
    actualChangePct: number;
    set: IndicatorSet;
    targetDate: string;
    asOf: string;
  };
  const rows: Row[] = [];
  for (let i = 45; i < history.length; i++) {
    const set = series.sets[i - 1];
    const day = history[i];
    const prevDay = history[i - 1];
    if (!set || !day || !prevDay) continue;
    rows.push({
      date: day.date,
      actualChangePct: day.changePct,
      set,
      targetDate: day.date,
      asOf: prevDay.date,
    });
  }
  if (rows.length < 60) return null;
  const probsFor = (p: MethodParams): ProbSample[] =>
    rows.map((r) => ({
      date: r.date,
      probability: techCallOf(
        [
          ...techVotes(r.set, p),
          ...intlVotes(intl, r.targetDate, r.asOf, p.intlBand ?? INTL_VOTE_BAND),
        ],
        p.ppPerVote ?? 5,
      ).probability,
      actualChangePct: r.actualChangePct,
    }));
  const thresholdPairs: Array<[number, number]> = [
    [current.upThreshold ?? DIRECTION_UP_THRESHOLD, current.downThreshold ?? DIRECTION_DOWN_THRESHOLD],
    [55, 45],
    [58, 42],
    [52, 48],
  ];
  const seenPairs = new Set<string>();
  const pairs = thresholdPairs.filter(([u, d]) => {
    const k = `${u}/${d}`;
    if (seenPairs.has(k)) return false;
    seenPairs.add(k);
    return true;
  });
  const rsiPairs: Array<[number, number]> = [
    [55, 45],
    [60, 40],
    [52, 48],
  ];
  let best: {
    params: MethodParams;
    aBin: number;
    aThree: number;
    dist: number;
  } | null = null;
  for (const ppPerVote of [3, 5, 7]) {
    for (const [rsiUp, rsiDown] of rsiPairs) {
      for (const intlBand of [0.2, 0.3, 0.5]) {
        const combo: MethodParams = { ...current, ppPerVote, rsiUp, rsiDown, intlBand };
        const { a } = splitSamples(probsFor(combo));
        for (const [u, d] of pairs) {
          const s = scoreProbSamples(a, u, d);
          if (s.binaryRate == null) continue;
          const full: MethodParams = { ...combo, upThreshold: u, downThreshold: d };
          const dist = paramMoveSize("tech", current, full).total;
          const better =
            best == null ||
            s.binaryRate > best.aBin ||
            (s.binaryRate === best.aBin && (s.threeRate ?? 0) > best.aThree) ||
            (s.binaryRate === best.aBin &&
              (s.threeRate ?? 0) === best.aThree &&
              dist < best.dist);
          if (better) {
            best = { params: full, aBin: s.binaryRate, aThree: s.threeRate ?? 0, dist };
          }
        }
      }
    }
  }
  if (!best) return null;
  const candB = scoreProbSamples(
    splitSamples(probsFor(best.params)).b,
    best.params.upThreshold ?? DIRECTION_UP_THRESHOLD,
    best.params.downThreshold ?? DIRECTION_DOWN_THRESHOLD,
  );
  const currB = scoreProbSamples(
    splitSamples(probsFor(current)).b,
    current.upThreshold ?? DIRECTION_UP_THRESHOLD,
    current.downThreshold ?? DIRECTION_DOWN_THRESHOLD,
  );
  return {
    candidate: best.params,
    selectRate: best.aBin,
    validCandRate: candB.binaryRate,
    validCurrRate: currB.binaryRate,
    validCandTotal: candB.binaryTotal,
    validCurrTotal: currB.binaryTotal,
    detail: `選參段三向命中率 ${best.aThree}%`,
  };
}

/** 方法4 search: grid over the (p, q) order caps, refitting on a
 *  rolling 160-session window over the last ~44 sessions — the same
 *  replay shape as the track's own backtest. fitWindow is excluded
 *  (see the method's parameter note). */
export async function searchArimaParams(
  current: MethodParams,
): Promise<OptSearchResult | null> {
  const market = await loadSharedMarketSnapshot();
  const history = market.indexHistory;
  if (history.length < 130) return null;
  const closes = history.map((h) => h.close);
  const intl = market.intl;
  const exogByIndex = buildExogByIndex(intl, history);
  const combos: Array<{ maxP: number; maxQ: number }> = [
    { maxP: 2, maxQ: 2 },
    { maxP: 3, maxQ: 2 },
    { maxP: 2, maxQ: 3 },
    { maxP: 3, maxQ: 3 },
    { maxP: 1, maxQ: 1 },
    { maxP: 4, maxQ: 2 },
  ];
  const probsFor = (maxP: number, maxQ: number): ProbSample[] => {
    const out: ProbSample[] = [];
    for (let i = history.length - 44; i < history.length; i++) {
      const day = history[i];
      if (!day || i < 40) continue;
      const start = Math.max(0, i - 160);
      const fit = fitArima(
        closes.slice(start, i),
        exogByIndex.slice(start, i),
        exogByIndex[i] ?? null,
        { maxP, maxQ, maxDiffs: 250 },
      );
      if (!fit) continue;
      out.push({
        date: day.date,
        probability: fit.probability,
        actualChangePct: day.changePct,
      });
    }
    return out;
  };
  let best: {
    params: MethodParams;
    aBin: number;
    aThree: number;
    dist: number;
  } | null = null;
  for (const c of combos) {
    const { a } = splitSamples(probsFor(c.maxP, c.maxQ));
    const s = scoreProbSamples(a, 55, 45);
    if (s.binaryRate == null) continue;
    const full: MethodParams = { ...current, maxP: c.maxP, maxQ: c.maxQ };
    const dist = paramMoveSize("arima", current, full).total;
    const better =
      best == null ||
      s.binaryRate > best.aBin ||
      (s.binaryRate === best.aBin && (s.threeRate ?? 0) > best.aThree) ||
      (s.binaryRate === best.aBin &&
        (s.threeRate ?? 0) === best.aThree &&
        dist < best.dist);
    if (better) {
      best = { params: full, aBin: s.binaryRate, aThree: s.threeRate ?? 0, dist };
    }
  }
  if (!best) return null;
  const candSamples = probsFor(best.params.maxP ?? 2, best.params.maxQ ?? 2);
  const currSamples = probsFor(current.maxP ?? 2, current.maxQ ?? 2);
  const candB = scoreProbSamples(splitSamples(candSamples).b, 55, 45);
  const currB = scoreProbSamples(splitSamples(currSamples).b, 55, 45);
  return {
    candidate: best.params,
    selectRate: best.aBin,
    validCandRate: candB.binaryRate,
    validCurrRate: currB.binaryRate,
    validCandTotal: candB.binaryTotal,
    validCurrTotal: currB.binaryTotal,
    detail: `選參段三向命中率 ${best.aThree}%`,
  };
}

/** 方法6 search: grid over (windowA × windowB × flatBand); a combo
 *  is scored by the mean of its two windows' hit rates, each window
 *  replayed week by week exactly like the live computation. */
export async function searchWeeklyParams(
  current: MethodParams,
): Promise<OptSearchResult | null> {
  const history = await fetchIndexHistory(14);
  if (history.length < 220) return null;
  const weeks = buildWeeks(history);
  const lastWeek = weeks[weeks.length - 1];
  const asOf = history[history.length - 1]?.date ?? "";
  if (!lastWeek) return null;
  type DirSample = {
    date: string;
    direction: "up" | "down" | "flat";
    actualChangePct: number;
  };
  const samplesFor = (windowDays: number, band: number): DirSample[] => {
    const out: DirSample[] = [];
    for (let k = 0; k + 1 < weeks.length; k++) {
      const wk = weeks[k];
      const next = weeks[k + 1];
      if (!wk || !next || next.changePct == null) continue;
      if (next === lastWeek && asOf < next.friday) continue;
      const e = weeklyExpectation(weeks, wk.lastIndex, windowDays);
      if (!e) continue;
      out.push({
        date: next.lastDate,
        direction: bandClass(e.expectedPct, band),
        actualChangePct: next.changePct,
      });
    }
    return out;
  };
  const scoreDir = (
    samples: DirSample[],
    band: number,
  ): { binaryRate: number | null; binaryTotal: number; threeRate: number | null } => {
    let binHits = 0;
    let binTotal = 0;
    let threeHits = 0;
    for (const s of samples) {
      if (gradeOutcomeBand(s.direction, s.actualChangePct, band) === "right") {
        threeHits += 1;
      }
      if (s.direction !== "flat") {
        binTotal += 1;
        if (
          (s.direction === "up" && s.actualChangePct > 0) ||
          (s.direction === "down" && s.actualChangePct < 0)
        ) {
          binHits += 1;
        }
      }
    }
    const rate = (h: number, t: number) =>
      t > 0 ? Math.round((h / t) * 1000) / 10 : null;
    return {
      binaryRate: rate(binHits, binTotal),
      binaryTotal: binTotal,
      threeRate: rate(threeHits, samples.length),
    };
  };
  // Mean of the two windows' binary rates on one segment; null when
  // either window has no directional samples there.
  const comboScore = (
    p: MethodParams,
    seg: "a" | "b",
  ): { bin: number; three: number; total: number } | null => {
    const band = p.flatBand ?? 0.3;
    const parts: Array<{ bin: number; three: number; total: number }> = [];
    for (const w of [p.windowA ?? 60, p.windowB ?? 120]) {
      const segSamples = splitSamples(samplesFor(w, band))[seg];
      const s = scoreDir(segSamples, band);
      if (s.binaryRate == null || s.threeRate == null) return null;
      parts.push({ bin: s.binaryRate, three: s.threeRate, total: s.binaryTotal });
    }
    const first = parts[0];
    const second = parts[1];
    if (!first || !second) return null;
    return {
      bin: Math.round(((first.bin + second.bin) / 2) * 10) / 10,
      three: Math.round(((first.three + second.three) / 2) * 10) / 10,
      total: first.total + second.total,
    };
  };
  let best: {
    params: MethodParams;
    aBin: number;
    aThree: number;
    dist: number;
  } | null = null;
  for (const windowA of [40, 60, 90]) {
    for (const windowB of [90, 120, 180]) {
      if (windowA >= windowB) continue;
      for (const flatBand of [0.2, 0.3, 0.45]) {
        const combo: MethodParams = { ...current, windowA, windowB, flatBand };
        const s = comboScore(combo, "a");
        if (!s) continue;
        const dist = paramMoveSize("weekly", current, combo).total;
        const better =
          best == null ||
          s.bin > best.aBin ||
          (s.bin === best.aBin && s.three > best.aThree) ||
          (s.bin === best.aBin && s.three === best.aThree && dist < best.dist);
        if (better) {
          best = { params: combo, aBin: s.bin, aThree: s.three, dist };
        }
      }
    }
  }
  if (!best) return null;
  const candB = comboScore(best.params, "b");
  const currB = comboScore(current, "b");
  if (!candB || !currB) return null;
  return {
    candidate: best.params,
    selectRate: best.aBin,
    validCandRate: candB.bin,
    validCurrRate: currB.bin,
    validCandTotal: candB.total,
    validCurrTotal: currB.total,
    detail: `選參段三向命中率（兩窗口平均）${best.aThree}%`,
  };
}

/** 方法2 search: grid over (bigMove × flatBand) on the full
 *  1999→now OHLC history; the score is the mantras' aggregate hit
 *  rate (right / (right + wrong) over mantras with >= 30 judged
 *  appearances in the segment). The history is split chronologically
 *  at 60% — the same walk-forward shape as the other tracks. */
/** 方法8 search: grid over (period × mult) on the last ~120
 *  sessions of FMTQIK closes; each session's call is the band cross
 *  at the previous close (bbandsCallFor — the same function the live
 *  trial uses). Cross days are rare by design, so most samples are
 *  flat 50% calls and the binary totals stay small — the shared
 *  walk-forward guard (validation segment needs >= 10 directional
 *  samples) simply leaves the parameters unchanged until enough
 *  cross days accumulate. Call thresholds stay at the current
 *  values: a cross day's probability (70–80 / 20–30) clears any
 *  in-range threshold pair, so tuning them would change nothing. */
export async function searchBbandsParams(
  current: MethodParams,
): Promise<OptSearchResult | null> {
  const history = (await loadSharedMarketSnapshot()).indexHistory;
  if (history.length < 120) return null;
  const closes = history.map((h) => h.close);
  const samplesFor = (period: number, mult: number): ProbSample[] => {
    const out: ProbSample[] = [];
    for (let i = history.length - 120; i < history.length; i++) {
      const day = history[i];
      if (!day || i < period + 1) continue;
      const call = bbandsCallFor(closes.slice(0, i), period, mult);
      if (!call) continue;
      out.push({
        date: day.date,
        probability: call.probability,
        actualChangePct: day.changePct,
      });
    }
    return out;
  };
  const up = current.upThreshold ?? DIRECTION_UP_THRESHOLD;
  const down = current.downThreshold ?? DIRECTION_DOWN_THRESHOLD;
  const configs: Array<{ period: number; mult: number }> = [
    { period: 15, mult: 1.75 },
    { period: 15, mult: 2 },
    { period: 20, mult: 1.75 },
    { period: 20, mult: 2 },
    { period: 20, mult: 2.25 },
    { period: 25, mult: 2 },
    { period: 25, mult: 2.25 },
    { period: 30, mult: 2.5 },
    {
      period: Math.round(current.period ?? 20),
      mult: current.mult ?? 2,
    },
  ];
  let best: {
    params: MethodParams;
    aBin: number;
    aThree: number;
    dist: number;
  } | null = null;
  for (const cfg of configs) {
    const samples = samplesFor(cfg.period, cfg.mult);
    if (samples.length < 40) continue;
    const s = scoreProbSamples(splitSamples(samples).a, up, down);
    if (s.binaryRate == null) continue;
    const full: MethodParams = { ...current, period: cfg.period, mult: cfg.mult };
    const dist = paramMoveSize("bbands", current, full).total;
    const better =
      best == null ||
      s.binaryRate > best.aBin ||
      (s.binaryRate === best.aBin && (s.threeRate ?? 0) > best.aThree) ||
      (s.binaryRate === best.aBin &&
        (s.threeRate ?? 0) === best.aThree &&
        dist < best.dist);
    if (better) {
      best = {
        params: full,
        aBin: s.binaryRate,
        aThree: s.threeRate ?? 0,
        dist,
      };
    }
  }
  if (!best) return null;
  const candB = scoreProbSamples(
    splitSamples(
      samplesFor(
        Math.round(best.params.period ?? 20),
        best.params.mult ?? 2,
      ),
    ).b,
    up,
    down,
  );
  const currB = scoreProbSamples(
    splitSamples(
      samplesFor(Math.round(current.period ?? 20), current.mult ?? 2),
    ).b,
    up,
    down,
  );
  return {
    candidate: best.params,
    selectRate: best.aBin,
    validCandRate: candB.binaryRate,
    validCurrRate: currB.binaryRate,
    validCandTotal: candB.binaryTotal,
    validCurrTotal: currB.binaryTotal,
    detail: `選參段三向命中率 ${best.aThree}%（穿越日稀少，方向樣本累積較慢）`,
  };
}

/** 方法7 search: EMD scores are computed once per (windowDays ×
 *  maxImfs) configuration over the last ~90 sessions (the expensive
 *  part), then the probability scale and call thresholds are tuned
 *  cheaply over those cached scores. */
export async function searchHhtParams(
  current: MethodParams,
): Promise<OptSearchResult | null> {
  const history = (await loadSharedMarketSnapshot()).indexHistory;
  if (history.length < 200) return null;
  const closes = history.map((h) => h.close);
  type ScoreSample = {
    date: string;
    score: number;
    actualChangePct: number;
  };
  const cache = new Map<string, ScoreSample[]>();
  const scoresFor = (windowDays: number, maxImfs: number): ScoreSample[] => {
    const key = `${windowDays}|${maxImfs}`;
    const hit = cache.get(key);
    if (hit) return hit;
    const out: ScoreSample[] = [];
    for (let i = history.length - 90; i < history.length; i++) {
      const day = history[i];
      if (!day || i < 60) continue;
      const res = hhtAnalyze(closes.slice(0, i), {
        windowDays,
        maxImfs,
        probScale: 1,
      });
      if (!res) continue;
      out.push({
        date: day.date,
        score: res.score,
        actualChangePct: day.changePct,
      });
    }
    cache.set(key, out);
    return out;
  };
  const toSamples = (scores: ScoreSample[], scale: number): ProbSample[] =>
    scores.map((s) => ({
      date: s.date,
      probability: Math.max(5, Math.min(95, 50 + s.score * scale)),
      actualChangePct: s.actualChangePct,
    }));
  const configs: Array<{ windowDays: number; maxImfs: number }> = [
    { windowDays: 140, maxImfs: 5 },
    { windowDays: 140, maxImfs: 6 },
    { windowDays: 160, maxImfs: 5 },
    { windowDays: 160, maxImfs: 6 },
    { windowDays: 200, maxImfs: 6 },
    {
      windowDays: current.windowDays ?? 160,
      maxImfs: current.maxImfs ?? 6,
    },
  ];
  const thresholdPairs: Array<[number, number]> = [
    [current.upThreshold ?? DIRECTION_UP_THRESHOLD, current.downThreshold ?? DIRECTION_DOWN_THRESHOLD],
    [55, 45],
    [58, 42],
    [52, 48],
  ];
  const seenPairs = new Set<string>();
  const pairs = thresholdPairs.filter(([u, d]) => {
    const k = `${u}/${d}`;
    if (seenPairs.has(k)) return false;
    seenPairs.add(k);
    return true;
  });
  let best: {
    params: MethodParams;
    aBin: number;
    aThree: number;
    dist: number;
  } | null = null;
  for (const cfg of configs) {
    const scores = scoresFor(cfg.windowDays, cfg.maxImfs);
    if (scores.length < 40) continue;
    for (const scale of [20, 30, 40]) {
      const { a } = splitSamples(toSamples(scores, scale));
      for (const [u, d] of pairs) {
        const s = scoreProbSamples(a, u, d);
        if (s.binaryRate == null) continue;
        const full: MethodParams = {
          ...current,
          windowDays: cfg.windowDays,
          maxImfs: cfg.maxImfs,
          probScale: scale,
          upThreshold: u,
          downThreshold: d,
        };
        const dist = paramMoveSize("hht", current, full).total;
        const better =
          best == null ||
          s.binaryRate > best.aBin ||
          (s.binaryRate === best.aBin && (s.threeRate ?? 0) > best.aThree) ||
          (s.binaryRate === best.aBin &&
            (s.threeRate ?? 0) === best.aThree &&
            dist < best.dist);
        if (better) {
          best = {
            params: full,
            aBin: s.binaryRate,
            aThree: s.threeRate ?? 0,
            dist,
          };
        }
      }
    }
  }
  if (!best) return null;
  const candScores = scoresFor(
    best.params.windowDays ?? 160,
    best.params.maxImfs ?? 6,
  );
  const currScores = scoresFor(
    current.windowDays ?? 160,
    current.maxImfs ?? 6,
  );
  const candB = scoreProbSamples(
    splitSamples(toSamples(candScores, best.params.probScale ?? 30)).b,
    best.params.upThreshold ?? DIRECTION_UP_THRESHOLD,
    best.params.downThreshold ?? DIRECTION_DOWN_THRESHOLD,
  );
  const currB = scoreProbSamples(
    splitSamples(toSamples(currScores, current.probScale ?? 30)).b,
    current.upThreshold ?? DIRECTION_UP_THRESHOLD,
    current.downThreshold ?? DIRECTION_DOWN_THRESHOLD,
  );
  return {
    candidate: best.params,
    selectRate: best.aBin,
    validCandRate: candB.binaryRate,
    validCurrRate: currB.binaryRate,
    validCandTotal: candB.binaryTotal,
    validCurrTotal: currB.binaryTotal,
    detail: `選參段三向命中率 ${best.aThree}%`,
  };
}

export async function searchMantraParams(
  ctx: Ctx,
  current: MethodParams,
): Promise<OptSearchResult | null> {
  const { days, monthsLoaded, monthsRequested } =
    await fetchIndexOhlcHistory(ctx);
  if (days.length < 500) return null;
  // Refuse to search on a holed series: below the coverage floor
  // the caller reports insufficient history and keeps the current
  // parameters, instead of proposing from partial data.
  if (
    monthsRequested > 0 &&
    monthsLoaded / monthsRequested < INDEX_HISTORY_MIN_MONTH_COVERAGE
  ) {
    return null;
  }
  const cut = Math.floor(days.length * WF_SPLIT);
  const segA = days.slice(0, cut);
  // Segment B keeps a 25-session lead-in so the 20-day lookback
  // rules (mantra 08) grade the same way they do in the full replay.
  const segB = days.slice(Math.max(0, cut - 25));
  const aggregate = (
    rows: MantraBacktestRow[],
  ): { rate: number | null; judged: number } => {
    let right = 0;
    let wrong = 0;
    for (const r of rows) {
      if (r.right + r.wrong < 30) continue;
      right += r.right;
      wrong += r.wrong;
    }
    return {
      rate:
        right + wrong > 0
          ? Math.round((right / (right + wrong)) * 1000) / 10
          : null,
      judged: right + wrong,
    };
  };
  let best: {
    params: MethodParams;
    aRate: number;
    dist: number;
  } | null = null;
  for (const bigMove of [0.8, 1.0, 1.25]) {
    for (const flatBand of [0.2, 0.3, 0.4]) {
      const combo: MethodParams = { ...current, bigMove, flatBand };
      const s = aggregate(computeMantraBacktest(segA, bigMove, flatBand));
      if (s.rate == null) continue;
      const dist = paramMoveSize("mantra", current, combo).total;
      const better =
        best == null || s.rate > best.aRate || (s.rate === best.aRate && dist < best.dist);
      if (better) best = { params: combo, aRate: s.rate, dist };
    }
  }
  if (!best) return null;
  const candB = aggregate(
    computeMantraBacktest(segB, best.params.bigMove ?? 1, best.params.flatBand ?? 0.3),
  );
  const currB = aggregate(
    computeMantraBacktest(segB, current.bigMove ?? 1, current.flatBand ?? 0.3),
  );
  return {
    candidate: best.params,
    selectRate: best.aRate,
    validCandRate: candB.rate,
    validCurrRate: currB.rate,
    validCandTotal: candB.judged,
    validCurrTotal: currB.judged,
    detail: "口訣以八條合計命中率（對／（對＋錯），單條判定未滿 30 次不計）比較",
  };
}

export const methodParamsEntryOut = z.object({
  method: z.string(),
  label: z.string(),
  note: z.string(),
  defs: z.array(methodParamDefOut),
  current: z.record(z.string(), z.number()),
  pending: z
    .object({
      params: z.record(z.string(), z.number()),
      note: z.string(),
      createdAt: z.string(),
    })
    .nullable(),
  lockedDays: z.number(),
  guardMet: z.boolean(),
  lastRunNote: z.string(),
  lastRunAt: z.string().nullable(),
  log: z.array(methodParamLogOut),
});

export const methodParamsResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  methods: z.array(methodParamsEntryOut),
});

export const methodParamWriteResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
});

export const optimizeResultOut = z.object({
  method: z.string(),
  status: z.enum(["applied", "pending", "nochange", "insufficient", "skipped"]),
  note: z.string(),
});

export const optimizeResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  results: z.array(optimizeResultOut),
});
