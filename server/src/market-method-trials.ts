import {
  callOf,
  callOfP,
  paramsFingerprint,
  type IndexDay,
  type MethodParams,
} from "./shared-model-params";
import { DIRECTION_DOWN_THRESHOLD, DIRECTION_UP_THRESHOLD } from "./shared/constants";
import {
  INTL_VOTE_BAND,
  bbandsCallFor,
  buildExogByIndex,
  buildMethodBacktest,
  computeIndicatorSeries,
  fitArima,
  hhtAnalyze,
  intlGroupMeanBefore,
  intlVotes,
  methodCache,
  techCallOf,
  techVotes,
  type MethodTrials,
} from "./shared-prediction-engine";
import { loadSharedMarketSnapshot, sharedMarketStateKey } from "./market-market-snapshot";
import { PREVIEW_CACHE_MS } from "./market-prediction-preview";
import { nextSessionDate } from "./trading-calendar";

export async function computeMethodTrials(
  techP?: MethodParams,
  arimaP?: MethodParams,
  hhtP?: MethodParams,
  bbandsP?: MethodParams,
  historyArg?: IndexDay[],
): Promise<MethodTrials> {
  const techUp = techP?.upThreshold ?? DIRECTION_UP_THRESHOLD;
  const techDown = techP?.downThreshold ?? DIRECTION_DOWN_THRESHOLD;
  const arimaOpts = {
    maxP: arimaP?.maxP ?? 2,
    maxQ: arimaP?.maxQ ?? 2,
    maxDiffs: arimaP?.fitWindow ?? 250,
  };
  const hhtOpts = {
    windowDays: hhtP?.windowDays ?? 160,
    maxImfs: hhtP?.maxImfs ?? 6,
    probScale: hhtP?.probScale ?? 30,
  };
  const hhtUp = hhtP?.upThreshold ?? DIRECTION_UP_THRESHOLD;
  const hhtDown = hhtP?.downThreshold ?? DIRECTION_DOWN_THRESHOLD;
  const bbPeriod = Math.round(bbandsP?.period ?? 20);
  const bbMult = bbandsP?.mult ?? 2;
  const bbUp = bbandsP?.upThreshold ?? DIRECTION_UP_THRESHOLD;
  const bbDown = bbandsP?.downThreshold ?? DIRECTION_DOWN_THRESHOLD;
  const cacheKey = `${techP ? paramsFingerprint(techP) : "default"}|${arimaP ? paramsFingerprint(arimaP) : "default"}|${hhtP ? paramsFingerprint(hhtP) : "default"}|${bbandsP ? paramsFingerprint(bbandsP) : "default"}`;
  // Optional caller-supplied history (the method lock shares its
  // one pull). The returned asOf is computed HERE from the history
  // actually used — the lock handler's trialsFresh cross-check
  // compares it against its own last date and stays an independent
  // gate, never a tautology.
  const market = await loadSharedMarketSnapshot();
  const history = historyArg ?? market.indexHistory;
  const asOf = history[history.length - 1]?.date ?? null;
  // Fingerprint in the key: a new intl session invalidates the
  // 30-minute trial cache instead of voting on yesterday's close
  // beside a fresh 國際指數 card.
  const trialsKey = `${cacheKey}|${sharedMarketStateKey(market)}`;
  if (
    methodCache.current &&
    asOf != null &&
    methodCache.current.asOf === asOf &&
    methodCache.current.key === trialsKey &&
    Date.now() - methodCache.current.at < PREVIEW_CACHE_MS
  ) {
    return methodCache.current.value;
  }
  const empty: MethodTrials = {
    asOf,
    tech: null,
    arima: null,
    hht: null,
    bbands: null,
    techBacktest: null,
    arimaBacktest: null,
    hhtBacktest: null,
    bbandsBacktest: null,
  };
  if (history.length < 60 || asOf == null) return empty;
  const closes = history.map((h) => h.close);
  const series = computeIndicatorSeries(closes);
  // International indices feed both added tracks (tech votes +
  // ARIMAX exogenous inputs). An empty fetch degrades gracefully:
  // the intl votes turn flat and the fit falls back to plain ARIMA.
  const intl = market.intl;
  const targetDate = nextSessionDate(asOf);
  const exogByIndex = buildExogByIndex(intl, history);
  // The target (next) session's exogenous pair: the latest foreign
  // sessions preceding it — the same values the live intl votes use.
  const targetExog: [number, number] | null = (() => {
    const us = intlGroupMeanBefore(intl, "us", targetDate);
    const asia = intlGroupMeanBefore(intl, "asia", targetDate);
    if (!us || !asia) return null;
    return [
      Math.round(us.mean * 100) / 100,
      Math.round(asia.mean * 100) / 100,
    ];
  })();

  // Tech trial + backtest (5 technical votes + 3 international votes).
  let tech: MethodTrials["tech"] = null;
  const lastSet = series.sets[series.sets.length - 1];
  if (lastSet) {
    const votes = [
      ...techVotes(lastSet, techP),
      ...intlVotes(intl, targetDate, asOf, techP?.intlBand ?? INTL_VOTE_BAND),
    ];
    const call = techCallOf(votes, techP?.ppPerVote ?? 5);
    tech = {
      probability: call.probability,
      direction: callOfP(call.probability, techUp, techDown),
      upVotes: call.upVotes,
      downVotes: call.downVotes,
      flatVotes: call.flatVotes,
      votes,
    };
  }
  const techSamples: Array<{
    date: string;
    probability: number;
    actualChangePct: number;
    prevChangePct: number | null;
  }> = [];
  for (let i = 45; i < history.length; i++) {
    const set = series.sets[i - 1];
    const day = history[i];
    const prevDay = history[i - 1];
    if (!set || !day || !prevDay) continue;
    const call = techCallOf(
      [
        ...techVotes(set, techP),
        ...intlVotes(intl, day.date, prevDay.date, techP?.intlBand ?? INTL_VOTE_BAND),
      ],
      techP?.ppPerVote ?? 5,
    );
    techSamples.push({
      date: day.date,
      probability: call.probability,
      actualChangePct: day.changePct,
      prevChangePct: prevDay.changePct,
    });
  }
  const techBacktest =
    techSamples.length > 0
      ? buildMethodBacktest(techSamples.slice(-60), techUp, techDown)
      : null;

  // ARIMAX trial + backtest (refit per session on a trailing window;
  // each session's forecast uses only the foreign sessions that
  // preceded it).
  let arima: MethodTrials["arima"] = null;
  const fitNow = fitArima(closes, exogByIndex, targetExog, arimaOpts);
  if (fitNow) {
    arima = {
      probability: fitNow.probability,
      direction: callOf(fitNow.probability),
      order: fitNow.exog
        ? `ARIMAX(${fitNow.p},1,${fitNow.q})`
        : `ARIMA(${fitNow.p},1,${fitNow.q})`,
      forecastClose: fitNow.forecastClose,
      forecastChangePct: fitNow.forecastChangePct,
      sigmaPct: fitNow.sigmaPct,
      exog: fitNow.exog,
    };
  }
  const arimaSamples: Array<{
    date: string;
    probability: number;
    actualChangePct: number;
    prevChangePct: number | null;
  }> = [];
  for (let i = history.length - 60; i < history.length; i++) {
    const day = history[i];
    if (!day || i < 40) continue;
    const start = Math.max(0, i - 160);
    const fit = fitArima(
      closes.slice(start, i),
      exogByIndex.slice(start, i),
      exogByIndex[i] ?? null,
      arimaOpts,
    );
    if (!fit) continue;
    arimaSamples.push({
      date: day.date,
      probability: fit.probability,
      actualChangePct: day.changePct,
      prevChangePct: history[i - 1]?.changePct ?? null,
    });
  }
  const arimaBacktest =
    arimaSamples.length > 0 ? buildMethodBacktest(arimaSamples) : null;

  // HHT trial + backtest (EMD + Hilbert per session on the trailing
  // window; each backtest session decomposes only the closes that
  // precede it).
  let hht: MethodTrials["hht"] = null;
  const hhtNow = hhtAnalyze(closes, hhtOpts);
  if (hhtNow) {
    hht = {
      probability: hhtNow.probability,
      direction: callOfP(hhtNow.probability, hhtUp, hhtDown),
      dominantPeriod: hhtNow.dominantPeriod,
      imfCount: hhtNow.components.length - 1,
      score: hhtNow.score,
      components: hhtNow.components,
    };
  }
  const hhtSamples: Array<{
    date: string;
    probability: number;
    actualChangePct: number;
    prevChangePct: number | null;
  }> = [];
  for (let i = history.length - 60; i < history.length; i++) {
    const day = history[i];
    if (!day || i < 60) continue;
    const res = hhtAnalyze(closes.slice(0, i), hhtOpts);
    if (!res) continue;
    hhtSamples.push({
      date: day.date,
      probability: res.probability,
      actualChangePct: day.changePct,
      prevChangePct: history[i - 1]?.changePct ?? null,
    });
  }
  const hhtBacktest =
    hhtSamples.length > 0
      ? buildMethodBacktest(hhtSamples, hhtUp, hhtDown)
      : null;

  // Bollinger mean-reversion trial + backtest (bands on the closes
  // preceding each session only; a cross at session i-1's close is
  // the call for session i — the same timing as the sim account's
  // prev/now cross check).
  let bbands: MethodTrials["bbands"] = null;
  const bbNow = bbandsCallFor(closes, bbPeriod, bbMult);
  if (bbNow) {
    bbands = {
      probability: bbNow.probability,
      direction: callOfP(bbNow.probability, bbUp, bbDown),
      cross: bbNow.cross,
      close: bbNow.close,
      mid: bbNow.mid,
      upper: bbNow.upper,
      lower: bbNow.lower,
      pctB: bbNow.pctB,
      period: bbPeriod,
      mult: bbMult,
    };
  }
  const bbSamples: Array<{
    date: string;
    probability: number;
    actualChangePct: number;
    prevChangePct: number | null;
  }> = [];
  for (let i = history.length - 60; i < history.length; i++) {
    const day = history[i];
    if (!day || i < bbPeriod + 1) continue;
    const call = bbandsCallFor(closes.slice(0, i), bbPeriod, bbMult);
    if (!call) continue;
    bbSamples.push({
      date: day.date,
      probability: call.probability,
      actualChangePct: day.changePct,
      prevChangePct: history[i - 1]?.changePct ?? null,
    });
  }
  const bbandsBacktest =
    bbSamples.length > 0 ? buildMethodBacktest(bbSamples, bbUp, bbDown) : null;

  const value: MethodTrials = {
    asOf,
    tech,
    arima,
    hht,
    bbands,
    techBacktest,
    arimaBacktest,
    hhtBacktest,
    bbandsBacktest,
  };
  methodCache.current = { asOf, at: Date.now(), key: trialsKey, value };
  return value;
}
